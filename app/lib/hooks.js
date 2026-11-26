'use strict';
// Webhooks for Home Assistant and other automation: small, forgiving endpoints under /hook.
//
//   GET  /hook/music            "ON" or "OFF" (a Home Assistant RESTful switch reads this as-is)
//   POST /hook/music            body ON, OFF or TOGGLE
//   GET  /hook/state            JSON for a REST sensor
//   POST /hook/music-on         optional station (name or id)
//   POST /hook/music-off | pause | resume | toggle | next | whistle
//   POST /hook/volume           body 0-100
//   POST /hook/station          body station name or id; starts the radio if it's off
//   POST /hook/announce         body text, or {"text", "chime", "volume"}
//
// Bodies can be plain text, JSON or a form, and parameters can also go in the query string.
// When a token is configured, send it as "Authorization: Bearer <token>", an X-Patiobar-Token
// header, or ?token=<token>.

const crypto = require('crypto');
const express = require('express');

function hookError(status, message) {
    const err = new Error(message);
    err.status = status;
    return err;
}

function sameSecret(a, b) {
    const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
    return crypto.timingSafeEqual(h(a), h(b));
}

function tokenFrom(req) {
    const auth = req.get('authorization') || '';
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m) return m[1].trim();
    return req.get('x-patiobar-token') || (req.query && req.query.token) || null;
}

// Merge the query string and body into one object. A plain-text body becomes {value}.
function inputOf(req) {
    const input = {...req.query};
    delete input.token;
    const body = typeof req.body === 'string' ? req.body.trim() : '';
    if (!body) return input;
    const type = req.get('content-type') || '';
    if (body.startsWith('{')) {
        try {
            return {...input, ...JSON.parse(body)};
        } catch (e) {
            throw hookError(400, 'Bad JSON');
        }
    }
    // curl -d and some clients label any body a form; only parse it as one if it looks like one
    if (type.includes('application/x-www-form-urlencoded') && /^[\w.-]+=/.test(body)) {
        return {...input, ...Object.fromEntries(new URLSearchParams(body))};
    }
    return {...input, value: body};
}

const first = (input, ...keys) => {
    for (const k of keys) {
        if (input[k] !== undefined && input[k] !== null && String(input[k]).trim() !== '') return input[k];
    }
    return undefined;
};

const bool = (v) => (v === undefined ? undefined : !/^(false|0|no|off)$/i.test(String(v)));

/**
 * deps: {
 *   token,                     // shared secret, or empty for no check
 *   noiseLocked,               // true: refuse whistle/announce (admin password set, no token)
 *   state(),                   // {running, paused, starting, station, song, volume, announcing}
 *   musicOn(station?), musicOff(), pause(), resume(), next(),
 *   setVolume(n), playStation(nameOrId), whistle(), announce(text, {chime, volume}), log
 * }
 */
function hooksRouter(deps) {
    const router = express.Router();
    const log = deps.log || console;
    const isOn = () => {
        const s = deps.state();
        return !!(s.running && !s.paused);
    };
    // Announcements take longer than Home Assistant waits; answer now and let them run.
    const background = (name, fn) => {
        Promise.resolve().then(fn).catch((err) => log.warn('Hook ' + name + ': ' + err.message));
    };

    // Any body, typed or not: Home Assistant's RESTful switch sends ON / OFF with no Content-Type
    router.use(express.text({type: () => true, limit: '10kb'}));
    router.use((req, res, next) => {
        if (deps.token && !sameSecret(tokenFrom(req) || '', deps.token)) {
            return res.status(401).json({error: 'Bad or missing token'});
        }
        next();
    });

    router.get('/music', (req, res) => res.type('text/plain').send(isOn() ? 'ON' : 'OFF'));

    router.get('/state', (req, res) => {
        const s = deps.state();
        const song = s.song || {};
        res.json({
            state: !s.running ? 'off' : s.paused ? 'paused' : 'playing',
            music: isOn() ? 'ON' : 'OFF',
            station: s.station ? s.station.name : null,
            title: song.title || null,
            artist: song.artist || null,
            album: song.album || null,
            art: song.coverArt || null,
            volume: s.volume,
            announcing: s.announcing || null
        });
    });

    const actions = {
        'music-on': async (input) => {
            const station = first(input, 'station', 'value');
            if (station !== undefined) await deps.playStation(String(station));
            else await deps.musicOn();
        },
        'music-off': () => deps.musicOff(),
        pause: () => deps.state().running && deps.pause(),
        resume: () => deps.musicOn(),
        toggle: () => (isOn() ? deps.musicOff() : deps.musicOn()),
        next: () => {
            if (!deps.state().running) throw hookError(409, 'The radio is off');
            deps.next();
        },
        music: async (input) => {
            const want = String(first(input, 'state', 'value') || '').toUpperCase();
            if (want === 'ON') return actions['music-on']({station: input.station});
            if (want === 'OFF') return deps.musicOff();
            if (want === 'TOGGLE') return actions.toggle();
            throw hookError(400, 'Send ON, OFF or TOGGLE');
        },
        volume: async (input) => {
            const v = Number(first(input, 'volume', 'value'));
            if (!Number.isFinite(v) || v < 0 || v > 100) throw hookError(400, 'Send a volume from 0 to 100');
            return {volume: await deps.setVolume(v)};
        },
        station: async (input) => {
            const station = first(input, 'station', 'value');
            if (station === undefined) throw hookError(400, 'Send a station name or id');
            await deps.playStation(String(station));
        },
        whistle: () => {
            background('whistle', deps.whistle);
            return {queued: true};
        },
        announce: (input) => {
            const text = String(first(input, 'text', 'message', 'value') || '').trim();
            if (!text) throw hookError(400, 'Send the text to announce');
            if (text.length > 500) throw hookError(400, 'Keep it under 500 characters');
            const volume = first(input, 'volume');
            const opts = {chime: bool(first(input, 'chime')), volume: volume === undefined ? undefined : Number(volume)};
            background('announce', () => deps.announce(text, opts));
            return {queued: true};
        }
    };

    router.post('/:action', async (req, res) => {
        const action = actions[req.params.action];
        if (!action) throw hookError(404, 'Unknown hook: ' + req.params.action);
        if (deps.noiseLocked && (req.params.action === 'whistle' || req.params.action === 'announce')) {
            throw hookError(403, 'Set WEBHOOK_TOKEN to use this hook: the admin password locks it otherwise');
        }
        const input = inputOf(req);
        log.info('Hook: ' + req.params.action + (req.ip ? ' from ' + req.ip : ''));
        const extra = await action(input);
        res.status(extra && extra.queued ? 202 : 200).json({ok: true, music: isOn() ? 'ON' : 'OFF', ...(extra || {})});
    });

    router.use((req, res) => res.status(404).json({error: 'Not found'}));
    // eslint-disable-next-line no-unused-vars
    router.use((err, req, res, next) => {
        const status = err.status || 500;
        if (status >= 500) log.error('Hook ' + req.method + ' ' + req.originalUrl + ': ' + err.message);
        res.status(status).json({error: err.message});
    });
    return router;
}

module.exports = {hooksRouter, inputOf, tokenFrom};
