'use strict';
// What the Admin screen shows to diagnose problems: versions, uptime, Pi health (temperature, under-voltage),
// network counters, recent log lines, and a timed test of each step of reaching Pandora.

const {execFile} = require('child_process');
const dns = require('dns').promises;
const fs = require('fs');
const os = require('os');

const read = (file) => {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (e) {
        return null;
    }
};

// Keeps the last lines logged, for the Admin screen
class LogBuffer {
    constructor(max = 200) {
        this.max = max;
        this.lines = [];
        this.counts = {warn: 0, error: 0};
    }

    add(level, parts) {
        const msg = parts.map((p) => (p instanceof Error ? p.message : String(p))).join(' ');
        this.lines.push({at: new Date().toISOString(), level, msg});
        if (this.lines.length > this.max) this.lines.shift();
        if (this.counts[level] !== undefined) this.counts[level]++;
    }

    // Wraps a {info, warn, error} logger so everything it logs is kept too
    wrap(log) {
        const out = {};
        for (const level of ['info', 'warn', 'error']) {
            out[level] = (...parts) => {
                this.add(level, parts);
                log[level](...parts);
            };
        }
        return out;
    }
}

// Pandora call statistics, fed by Pandora's onCall hook
class CallStats {
    constructor() {
        this.calls = 0;
        this.errors = 0;
        this.recentMs = [];
        this.lastOk = null;
        this.lastError = null;
    }

    record({method, ok, ms, error}) {
        this.calls++;
        this.recentMs.push(ms);
        if (this.recentMs.length > 20) this.recentMs.shift();
        const at = new Date().toISOString();
        if (ok) this.lastOk = {at, method, ms};
        else {
            this.errors++;
            this.lastError = {at, method, message: error};
        }
    }

    toJSON() {
        const avg = this.recentMs.length ? Math.round(this.recentMs.reduce((a, b) => a + b, 0) / this.recentMs.length) : null;
        return {calls: this.calls, errors: this.errors, avgMs: avg, lastOk: this.lastOk, lastError: this.lastError};
    }
}

function run(cmd, args) {
    return new Promise((resolve) => {
        execFile(cmd, args, {timeout: 3000}, (err, stdout) => resolve(err ? null : String(stdout).trim()));
    });
}

// Versions don't change while running: look them up once
async function versions({appVersion}) {
    const debian = (read('/etc/debian_version') || '').trim();
    const pianobar = await run('dpkg-query', ['-W', '-f=${Version}', 'pianobar']);
    const model = (read('/proc/device-tree/model') || '').replace(/\0/g, '').trim();
    return {
        patiobar: appVersion,
        pianobar: pianobar || null,
        node: process.versions.node,
        piper: process.env.PIPER_RELEASE || null,
        voice: process.env.PIPER_VOICE_NAME || null,
        os: debian ? 'Debian ' + debian : os.type(),
        kernel: os.release(),
        arch: process.arch,
        hardware: model || null
    };
}

// Raspberry Pi firmware flags (same as `vcgencmd get_throttled`)
const THROTTLE_BITS = {
    0: 'under-voltage', 1: 'CPU speed capped', 2: 'throttled', 3: 'temperature limit',
    16: 'under-voltage', 17: 'CPU speed capped', 18: 'throttled', 19: 'temperature limit'
};
function throttled() {
    return decodeThrottled(read('/sys/devices/platform/soc/soc:firmware/get_throttled'));
}

function decodeThrottled(raw) {
    if (raw === null || raw === undefined) return null;
    const value = parseInt(String(raw).trim(), 16);
    if (!Number.isFinite(value)) return null;
    const now = new Set();
    const since = new Set();
    for (const [bit, name] of Object.entries(THROTTLE_BITS)) {
        if (value & (1 << bit)) (bit < 16 ? now : since).add(name);
    }
    return {raw: '0x' + value.toString(16), now: [...now], sinceBoot: [...since]};
}

function temperature() {
    const raw = read('/sys/class/thermal/thermal_zone0/temp');
    const v = raw ? parseInt(raw, 10) : NaN;
    return Number.isFinite(v) ? Math.round(v / 100) / 10 : null;
}

// Bytes in and out of the container since it started (every interface except loopback)
function traffic() {
    const raw = read('/proc/net/dev');
    if (!raw) return null;
    let rx = 0;
    let tx = 0;
    for (const line of raw.split('\n').slice(2)) {
        const m = line.trim().match(/^([^:]+):\s*(.*)$/);
        if (!m || m[1] === 'lo') continue;
        const f = m[2].split(/\s+/).map(Number);
        rx += f[0] || 0;
        tx += f[8] || 0;
    }
    return {rxBytes: rx, txBytes: tx};
}

// Wi-Fi signal, only visible when the container shares the host's network
function wifi() {
    const raw = read('/proc/net/wireless');
    if (!raw) return null;
    const line = raw.split('\n').slice(2).find((l) => l.trim());
    if (!line) return null;
    const m = line.trim().match(/^([^:]+):\s*\S+\s+([\d.]+)\.?\s+(-?[\d.]+)/);
    return m ? {iface: m[1], quality: parseFloat(m[2]), signalDbm: parseFloat(m[3])} : null;
}

// First card in `aplay -l` output, e.g. "card 0: sndrpihifiberry [snd_rpi_hifiberry_dacplus], device 0:
// HiFiBerry DAC+ HiFi pcm512x-hifi-0 [...]" → "HiFiBerry DAC+ HiFi pcm512x-hifi-0"
function parseAplay(out) {
    const m = (out || '').match(/^card \d+: [^\[]*\[([^\]]*)\], device \d+: ([^\[\n]*)/m);
    return m ? (m[2].trim() || m[1].trim()) : null;
}

// Docker masks /proc/asound inside containers, so ask ALSA through /dev/snd (the same check the entrypoint
// makes); /proc is only the fallback when running outside Docker without aplay
async function soundCard() {
    const card = parseAplay(await run('aplay', ['-l']));
    if (card) return card;
    const raw = read('/proc/asound/cards');
    if (!raw || /no soundcards/i.test(raw)) return null;
    const m = raw.match(/^\s*\d+\s+\[[^\]]*\]:\s*(.+)$/m);
    return m ? m[1].trim() : null;
}

function disk(dir) {
    try {
        const s = fs.statfsSync(dir);
        return {freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize};
    } catch (e) {
        return null;
    }
}

async function health({dataDir}) {
    return {
        uptime: {system: Math.round(os.uptime()), app: Math.round(process.uptime())},
        load: os.loadavg().map((n) => Math.round(n * 100) / 100),
        cpus: os.cpus().length,
        memory: {freeBytes: os.freemem(), totalBytes: os.totalmem(), appBytes: process.memoryUsage().rss},
        temperatureC: temperature(),
        throttled: throttled(),
        disk: disk(dataDir),
        traffic: traffic(),
        wifi: wifi(),
        soundCard: await soundCard()
    };
}

// Time each step of reaching Pandora: name lookup, an HTTPS round trip, then a real API call
async function netTest({endpoint, apiCall}) {
    const url = new URL(endpoint);
    const steps = [];
    const step = async (name, fn) => {
        const t0 = Date.now();
        try {
            const detail = await fn();
            steps.push({name, ok: true, ms: Date.now() - t0, detail: detail || null});
        } catch (err) {
            steps.push({name, ok: false, ms: Date.now() - t0, detail: err.cause ? err.cause.code || err.cause.message : err.message});
        }
    };
    await step('Look up ' + url.hostname, async () => {
        const r = await dns.lookup(url.hostname);
        return r.address;
    });
    await step('Connect to Pandora (HTTPS)', async () => {
        const res = await fetch(endpoint, {method: 'POST', body: '', signal: AbortSignal.timeout(10000)});
        return res.status < 500 ? 'reachable' : 'HTTP ' + res.status;
    });
    await step('Pandora API (station list)', async () => {
        const n = await apiCall();
        return n + ' stations';
    });
    return {at: new Date().toISOString(), steps};
}

module.exports = {LogBuffer, CallStats, versions, health, netTest, throttled, decodeThrottled, parseAplay};
