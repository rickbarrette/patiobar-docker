'use strict';
// Small JSON files in the data volume (settings, play history), written atomically.

const fs = require('fs');
const path = require('path');
const {DEFAULT_SKIP} = require('./holidays');

const WEEKDAYS = [1, 2, 3, 4, 5];

function defaultSettings() {
    const whistle = (id, time) => ({id, enabled: true, time, days: WEEKDAYS, action: 'whistle', text: '', skipHolidays: true});
    return {
        schedule: [
            whistle('w0900', '09:00'),
            whistle('w1200', '12:00'),
            whistle('w1230', '12:30'),
            whistle('w1700', '17:00'),
            {id: 'm-on', enabled: false, time: '08:50', days: WEEKDAYS, action: 'music-on', text: '', skipHolidays: true},
            {id: 'm-off', enabled: false, time: '17:05', days: WEEKDAYS, action: 'music-off', text: '', skipHolidays: true}
        ],
        holidays: {skip: DEFAULT_SKIP.slice(), extra: []},
        whistle: {volume: 90},
        announce: {volume: 80, chime: true, presets: ['Customer at the front desk', 'Phone call, line one']},
        player: {
            autostart: true, autoStopPausedMinutes: 30, lastStationId: null,
            startupStationId: null,     // null: the station that played last
            startupVolume: null,        // null: the volume it was left at; else 0-100
            lastVolume: null,           // the volume last set from the remote or Home Assistant
            audioQuality: process.env.PANDORA_AUDIO_QUALITY || 'high',
            volumeLevelling: true,      // pianobar gain_mul 1 (Pandora's per-song gain) or 0
            stationSort: 'pandora',     // or 'name'
            network: 'normal'           // or 'unreliable': bigger buffer, more retries
        },
        debug: {logFile: false}         // keep a log file in the data volume (lib/filelog.js)
    };
}

function readJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        if (err.code !== 'ENOENT') console.error('Could not read ' + file + ': ' + err.message);
        return fallback;
    }
}

function writeJson(file, data) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ACTIONS = ['whistle', 'announce', 'music-on', 'music-off'];
const clampPct = (v, d) => (Number.isFinite(+v) ? Math.max(0, Math.min(100, Math.round(+v))) : d);

// Checks settings sent from the UI; throws a readable error, returns a clean copy
function validateSettings(input, defaults = defaultSettings()) {
    const s = JSON.parse(JSON.stringify(input || {}));
    const out = defaultSettings();
    if (!Array.isArray(s.schedule)) throw new Error('schedule must be a list');
    out.schedule = s.schedule.map((e, i) => {
        if (!TIME.test(e.time || '')) throw new Error('Schedule entry ' + (i + 1) + ': time must be HH:MM');
        if (!ACTIONS.includes(e.action)) throw new Error('Schedule entry ' + (i + 1) + ': unknown action');
        const days = Array.isArray(e.days) ? [...new Set(e.days.map(Number).filter((d) => d >= 0 && d <= 6))].sort() : [];
        if (e.action === 'announce' && !String(e.text || '').trim()) throw new Error('Schedule entry ' + (i + 1) + ': announcement needs text');
        return {
            id: String(e.id || ('e' + Date.now() + i)).slice(0, 40),
            enabled: e.enabled !== false,
            time: e.time,
            days,
            action: e.action,
            text: String(e.text || '').slice(0, 500),
            skipHolidays: e.skipHolidays !== false
        };
    });
    const h = s.holidays || {};
    out.holidays.skip = Array.isArray(h.skip) ? h.skip.map(String) : defaults.holidays.skip;
    out.holidays.extra = Array.isArray(h.extra) ? [...new Set(h.extra.filter((d) => DATE.test(d)))].sort() : [];
    out.whistle.volume = clampPct((s.whistle || {}).volume, defaults.whistle.volume);
    const a = s.announce || {};
    out.announce.volume = clampPct(a.volume, defaults.announce.volume);
    out.announce.chime = a.chime !== false;
    out.announce.presets = Array.isArray(a.presets) ? a.presets.map((p) => String(p).trim().slice(0, 200)).filter(Boolean).slice(0, 30) : [];
    const p = s.player || {};
    out.player.autostart = p.autostart !== false;
    out.player.autoStopPausedMinutes = Number.isFinite(+p.autoStopPausedMinutes) ? Math.max(0, Math.round(+p.autoStopPausedMinutes)) : 30;
    out.player.lastStationId = p.lastStationId ? String(p.lastStationId) : null;
    out.player.startupStationId = p.startupStationId ? String(p.startupStationId) : null;
    const pctOrNull = (v) => (v === null || v === undefined || v === '' || v === 'last' || !Number.isFinite(+v) ? null : clampPct(v, null));
    out.player.startupVolume = pctOrNull(p.startupVolume);
    out.player.lastVolume = pctOrNull(p.lastVolume);
    const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);
    out.player.audioQuality = pick(p.audioQuality, ['low', 'medium', 'high'], defaults.player.audioQuality);
    out.player.volumeLevelling = p.volumeLevelling !== false;
    out.player.stationSort = pick(p.stationSort, ['pandora', 'name'], 'pandora');
    out.player.network = pick(p.network, ['normal', 'unreliable'], 'normal');
    out.debug.logFile = (s.debug || {}).logFile === true;
    return out;
}

class Store {
    constructor(dir) {
        this.dir = dir;
        this.settingsFile = path.join(dir, 'settings.json');
        this.historyFile = path.join(dir, 'history.json');
        const saved = readJson(this.settingsFile, null);
        this.settings = saved ? validateSettings(Object.assign(defaultSettings(), saved)) : defaultSettings();
        this.history = readJson(this.historyFile, []);
    }

    saveSettings(next) {
        this.settings = validateSettings(next);
        writeJson(this.settingsFile, this.settings);
        return this.settings;
    }

    updatePlayer(changes) {
        const player = Object.assign({}, this.settings.player, changes);
        if (JSON.stringify(player) === JSON.stringify(this.settings.player)) return;
        this.saveSettings(Object.assign({}, this.settings, {player}));
    }

    addHistory(entry, max = 200) {
        this.history.unshift(entry);
        this.history.length = Math.min(this.history.length, max);
        writeJson(this.historyFile, this.history);
    }

    markSkipped(title, artist, played) {
        const item = this.history.slice(0, 3).find((h) => h.title === title && h.artist === artist);
        if (!item) return null;
        item.skipped = true;
        item.played = played;
        writeJson(this.historyFile, this.history);
        return item;
    }

    rateHistory(title, artist, rating) {
        const item = this.history.find((h) => h.title === title && h.artist === artist);
        if (!item) return;
        item.rating = rating;
        writeJson(this.historyFile, this.history);
    }
}

module.exports = {Store, defaultSettings, validateSettings};
