'use strict';
// Optional log file in the data volume, for debugging a radio that stopped or a Pi that hung.
// Everything logged goes to /data/logs/patiobar.log, plus a "pulse" line every few minutes with memory, load,
// temperature and power, so the file shows what the Pi was doing before it froze. When the file is full
// it rolls over to patiobar.log.1 (then .2, .3), so it never takes more than about 4 × maxBytes.

const fs = require('fs');
const os = require('os');
const path = require('path');

const read = (file) => {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (e) {
        return null;
    }
};

// MemAvailable / swap from /proc/meminfo (the host's numbers, even in a container), in MB
function memInfo(raw = read('/proc/meminfo')) {
    if (!raw) return null;
    const kb = (key) => {
        const m = raw.match(new RegExp('^' + key + ':\\s+(\\d+)', 'm'));
        return m ? parseInt(m[1], 10) : null;
    };
    const mb = (v) => (v === null ? null : Math.round(v / 1024));
    const swapTotal = kb('SwapTotal');
    const swapFree = kb('SwapFree');
    return {
        totalMb: mb(kb('MemTotal')),
        availableMb: mb(kb('MemAvailable')),
        swapUsedMb: swapTotal === null || swapFree === null ? null : mb(swapTotal - swapFree)
    };
}

function pulseLine({throttled} = {}) {
    const m = memInfo();
    const t = parseInt(read('/sys/class/thermal/thermal_zone0/temp') || '', 10);
    const parts = [
        m ? 'mem available ' + m.availableMb + '/' + m.totalMb + ' MB' : 'mem ?',
        m && m.swapUsedMb !== null ? 'swap used ' + m.swapUsedMb + ' MB' : null,
        'patiobar ' + Math.round(process.memoryUsage().rss / 1048576) + ' MB',
        'load ' + os.loadavg().map((n) => n.toFixed(2)).join(' '),
        Number.isFinite(t) ? 'temp ' + (Math.round(t / 100) / 10) + 'C' : null,
        throttled ? 'power ' + throttled.raw + (throttled.now.length ? ' (' + throttled.now.join(', ') + ')' : '') : null
    ];
    return 'pulse: ' + parts.filter(Boolean).join(', ');
}

class FileLog {
    constructor({dir, maxBytes = 1024 * 1024, keep = 3, pulseMinutes = 5, getThrottled = () => null} = {}) {
        this.dir = dir;
        this.file = path.join(dir, 'patiobar.log');
        this.maxBytes = maxBytes;
        this.keep = keep;
        this.pulseMs = pulseMinutes * 60000;
        this.getThrottled = getThrottled;
        this.fd = null;
        this.size = 0;
        this.timer = null;
        this.error = null;
    }

    get enabled() {
        return this.fd !== null;
    }

    enable() {
        if (this.enabled) return;
        try {
            fs.mkdirSync(this.dir, {recursive: true});
            this.open();
            this.error = null;
        } catch (err) {
            this.error = err.message;
            return;
        }
        this.write('info', ['--- log file started (Patiobar pid ' + process.pid + ', system up ' + Math.round(os.uptime() / 60) + ' min) ---']);
        this.pulse();
        this.timer = setInterval(() => this.pulse(), this.pulseMs);
        this.timer.unref();
    }

    disable() {
        if (!this.enabled) return;
        this.write('info', ['--- log file stopped ---']);
        clearInterval(this.timer);
        this.timer = null;
        fs.closeSync(this.fd);
        this.fd = null;
    }

    open() {
        this.fd = fs.openSync(this.file, 'a');
        this.size = fs.fstatSync(this.fd).size;
    }

    rotate() {
        fs.closeSync(this.fd);
        for (let i = this.keep - 1; i >= 1; i--) {
            if (fs.existsSync(this.file + '.' + i)) fs.renameSync(this.file + '.' + i, this.file + '.' + (i + 1));
        }
        fs.renameSync(this.file, this.file + '.1');
        this.open();
    }

    pulse() {
        let throttled = null;
        try {
            throttled = this.getThrottled();
        } catch (e) { /* not a Pi */ }
        // Flushed to the SD card right away: after a hang and a power cycle, the last pulse is the clue
        this.write('info', [pulseLine({throttled})], true);
    }

    // sync: flush to disk now (warnings, errors and pulses), so a power cycle doesn't lose them
    write(level, parts, sync = level !== 'info') {
        if (!this.enabled) return;
        const msg = parts.map((p) => (p instanceof Error ? (p.stack || p.message) : String(p))).join(' ');
        const line = new Date().toISOString() + ' ' + level.toUpperCase().padEnd(5) + ' ' + msg + '\n';
        try {
            if (this.size + line.length > this.maxBytes && this.size > 0) this.rotate();
            fs.writeSync(this.fd, line);
            this.size += Buffer.byteLength(line);
            if (sync) fs.fsyncSync(this.fd);
        } catch (err) {
            // Full or read-only SD card: stop instead of failing every log call
            this.error = err.message;
            try {
                fs.closeSync(this.fd);
            } catch (e) { /* already closed */ }
            this.fd = null;
            clearInterval(this.timer);
        }
    }

    // Wraps a {info, warn, error} logger so everything it logs also goes to the file when enabled
    wrap(log) {
        const out = {};
        for (const level of ['info', 'warn', 'error']) {
            out[level] = (...parts) => {
                this.write(level, parts);
                log[level](...parts);
            };
        }
        return out;
    }

    // Oldest first, for downloading
    files() {
        const list = [];
        for (let i = this.keep; i >= 1; i--) list.push(this.file + '.' + i);
        list.push(this.file);
        return list.filter((f) => fs.existsSync(f));
    }

    totalBytes() {
        return this.files().reduce((n, f) => n + fs.statSync(f).size, 0);
    }

    clear() {
        const was = this.enabled;
        this.disable();
        for (const f of this.files()) fs.unlinkSync(f);
        if (was) this.enable();
    }
}

module.exports = {FileLog, memInfo, pulseLine};
