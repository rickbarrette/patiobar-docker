'use strict';
// Patiobar server: the web remote and API for the shop radio.

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const {Server} = require('socket.io');

const {Pianobar, parseEventFields} = require('./lib/pianobar');
const {Pandora, sharedStationId} = require('./lib/pandora');
const {Audio, run} = require('./lib/audio');
const {Sounds} = require('./lib/sounds');
const {Announcer} = require('./lib/announcer');
const {Scheduler, upcoming} = require('./lib/scheduler');
const {Store} = require('./lib/store');
const {holidaysFor} = require('./lib/holidays');
const diag = require('./lib/diagnostics');
const {hooksRouter} = require('./lib/hooks');
const {Admin} = require('./lib/admin');
const {FileLog} = require('./lib/filelog');

const env = process.env;
const stamp = () => new Date().toLocaleString('sv-SE').replace(' ', 'T');
// Everything logged is also kept (last 200 lines) for the Admin screen
// and, when turned on in Admin, written to a log file in the data volume
const logBuffer = new diag.LogBuffer();
const fileLog = new FileLog({dir: path.join(env.DATA_DIR || '/data', 'logs'), getThrottled: () => diag.throttled()});
const log = logBuffer.wrap(fileLog.wrap({
    info: (...a) => console.log(stamp(), ...a),
    warn: (...a) => console.warn(stamp(), 'WARN', ...a),
    error: (...a) => console.error(stamp(), 'ERROR', ...a)
}));
const callStats = new diag.CallStats();
const stats = {songs: 0, skips: 0, starts: 0, crashes: 0};
let versionInfo = null;

const fake = env.FAKE_PANDORA === 'true';
const config = {
    port: parseInt(env.PORT || '3000', 10),
    dataDir: env.DATA_DIR || '/data',
    user: fake ? (env.PANDORA_USER || 'test@example.com') : env.PANDORA_USER,
    password: fake ? (env.PANDORA_PASSWORD || 'test') : env.PANDORA_PASSWORD,
    quality: env.PANDORA_AUDIO_QUALITY || 'high',
    defaultStation: env.PANDORA_STATION || null,
    whistleSound: env.WHISTLE_SOUND || path.join(__dirname, 'sounds/whistle.wav'),
    webhookToken: env.WEBHOOK_TOKEN || '',
    adminPassword: env.ADMIN_PASSWORD || '',
    chimeSound: env.CHIME_SOUND || path.join(__dirname, 'sounds/chime.wav'),
    version: (() => {
        try {
            return fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim();
        } catch (e) {
            return 'dev';
        }
    })()
};
if (!config.user || !config.password) {
    log.error('Set PANDORA_USER and PANDORA_PASSWORD');
    process.exit(1);
}

const store = new Store(config.dataDir);
if (store.settings.debug.logFile) fileLog.enable();
const admin = new Admin({password: config.adminPassword, token: config.webhookToken, dataDir: config.dataDir, log});
const pandora = new Pandora({
    username: config.user,
    password: config.password,
    endpoint: fake ? 'http://127.0.0.1/services/json/' : undefined,
    onCall: (c) => callStats.record(c)
});
const configHome = env.XDG_CONFIG_HOME || path.join(env.HOME, '.config');
const pianobar = new Pianobar({
    configDir: path.join(configHome, 'pianobar'),
    eventCommand: path.join(__dirname, 'bin/eventcmd.sh'),
    extraConfig: fake ? {
        rpc_host: '127.0.0.1',
        rpc_tls_port: '443',
        ca_bundle: env.FAKE_PANDORA_CA || '/dev-tools/fake-pandora.crt'
    } : {},
    log
});
const audio = new Audio({mixer: env.MIXER_CONTROL || 'Digital', piper: env.PIPER_BIN, voice: env.PIPER_VOICE, log});
const announcer = new Announcer({audio, pianobar, log});
const sounds = new Sounds({dataDir: config.dataDir, builtInWhistle: config.whistleSound, run, log});

// ---------------------------------------------------------------- state

let stations = [];          // from the Pandora API
let pandoraError = null;
let volume = null;
let pausedSince = null;
let pendingCreate = null;   // station ids before a "create from this song", to find the new one

// Remember the volume for the next start; written a few seconds after the slider stops moving
let volumeSaveTimer = null;
function rememberVolume(v) {
    clearTimeout(volumeSaveTimer);
    volumeSaveTimer = setTimeout(() => store.updatePlayer({lastVolume: v}), 3000);
}

// At power-up and when the schedule turns the music on: the volume chosen in Admin, else where it was left
async function applyStartupVolume({atBoot}) {
    const p = store.settings.player;
    const target = p.startupVolume !== null ? p.startupVolume : atBoot ? p.lastVolume : null;
    if (target === null || target === volume) return;
    try {
        volume = await audio.setVolume(target);
        log.info('Volume set to ' + volume + '% (' + (p.startupVolume !== null ? 'start-up volume' : 'last used') + ')');
        broadcast();
    } catch (err) {
        log.warn('Could not set the start-up volume: ' + err.message);
    }
}

function currentStation() {
    const name = pianobar.state.station;
    const s = stations.find((st) => st.name === name);
    return name ? {id: s ? s.id : null, name} : null;
}

// QuickMix first, then Pandora's order or by name
function sortedStations() {
    const list = stations.slice();
    if (store.settings.player.stationSort === 'name') {
        list.sort((a, b) => a.name.localeCompare(b.name, undefined, {sensitivity: 'base', numeric: true}));
    }
    return list.sort((a, b) => (b.isQuickMix ? 1 : 0) - (a.isQuickMix ? 1 : 0));
}

function snapshot() {
    const quickMix = stations.find((s) => s.isQuickMix);
    const p = pianobar.state;
    return {
        version: config.version,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        player: {
            running: p.running,
            starting: p.starting,
            paused: p.paused,
            song: p.song,
            station: currentStation(),
            startedAt: p.running ? pianobar.startedAt : null,
            error: p.error,
            message: p.message
        },
        time: p.time,
        volume,
        stations: sortedStations().map((s) => ({
            id: s.id,
            name: s.name,
            art: s.art,
            isQuickMix: s.isQuickMix,
            inQuickMix: !!quickMix && quickMix.quickMixIds.includes(s.id),
            allowDelete: s.allowDelete,
            allowRename: s.allowRename,
            allowAddMusic: s.allowAddMusic,
            isShared: s.isShared
        })),
        pandoraError,
        announcing: announcer.current,
        canSpeak: audio.canSpeak
    };
}

// ---------------------------------------------------------------- web server

const app = express();
const server = http.createServer(app);
const io = new Server(server);

let broadcastTimer = null;
function broadcast() {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
        broadcastTimer = null;
        io.emit('state', snapshot());
    }, 150);
}

pianobar.on('state', () => {
    pausedSince = pianobar.state.running && pianobar.state.paused ? (pausedSince || Date.now()) : null;
    broadcast();
});
pianobar.on('time', (time) => io.volatile.emit('time', time));
announcer.onChange(broadcast);

pianobar.on('song', (song) => {
    const station = currentStation();
    store.addHistory({
        at: new Date().toISOString(),
        title: song.title,
        artist: song.artist,
        album: song.album,
        coverArt: song.coverArt,
        station: song.stationName || (station && station.name) || '',
        detailUrl: song.detailUrl,
        rating: song.rating
    });
    if (station && station.id) store.updatePlayer({lastStationId: station.id});
    io.emit('history', store.history.slice(0, 1));
});

pianobar.on('feedback', (name, fields) => {
    store.rateHistory(fields.title, fields.artist, name === 'songlove' ? 1 : name === 'songban' ? 2 : 3);
});

pianobar.on('song', () => { stats.songs++; });
pianobar.on('exit', ({unexpected}) => { if (unexpected) stats.crashes++; });

pianobar.on('skipped', ({title, artist, played}) => {
    stats.skips++;
    const item = store.markSkipped(title, artist, played);
    if (item) io.emit('history-update', item);
});

pianobar.on('stations', async (name) => {
    await refreshStations();
    if (name === 'stationcreate' && pendingCreate) {
        const created = stations.find((s) => !pendingCreate.has(s.id));
        pendingCreate = null;
        if (created) playStation(created.id);
    }
});

// Restart pianobar if it dies on its own (network trouble), but not in a loop or after a bad login
let restarts = [];
pianobar.on('exit', ({unexpected, loginFailed}) => {
    if (!unexpected || loginFailed) return;
    restarts = restarts.filter((t) => Date.now() - t < 10 * 60 * 1000);
    if (restarts.length >= 5) {
        log.error('pianobar keeps stopping; not restarting it again');
        return;
    }
    restarts.push(Date.now());
    setTimeout(() => {
        if (!pianobar.state.running) tryStart();
    }, 10000);
});

async function refreshStations() {
    try {
        stations = await pandora.stations();
        pandoraError = null;
    } catch (err) {
        pandoraError = err.message;
        log.warn('Pandora: ' + err.message);
    }
    broadcast();
}

const NO_STATIONS = 'Your Pandora account has no stations yet. Create one on the Stations tab.';
const NO_SOUND_CARD = 'No sound card found, so the music won\'t start. Check the amp is connected and /dev/snd is passed to the container, then restart the container.';
// Set by the entrypoint. Without a card pianobar would race through songs; the fake Pandora plays silently.
const noSoundCard = env.NO_SOUND_CARD === 'true' && !fake;

function startPlayer(stationId) {
    if (noSoundCard) {
        pianobar.update({error: NO_SOUND_CARD});
        throw httpError(409, NO_SOUND_CARD);
    }
    const loaded = !pandoraError; // if the list couldn't load, trust the ids we have
    if (loaded && stations.length === 0) {
        pianobar.update({error: NO_STATIONS}); // pianobar crashes with no stations
        throw httpError(409, NO_STATIONS);
    }
    const ok = (id) => id && (!loaded || stations.some((s) => s.id === id));
    // A saved station may have been deleted, or come from another account
    const id = [stationId, store.settings.player.lastStationId, config.defaultStation].find(ok) || null;
    const station = stations.find((s) => s.id === id);
    pianobar.wantStation = station ? station.name : null;
    stats.starts++;
    pianobar.start({user: config.user, password: config.password, stationId: id, ...playerConfig()});
}

// pianobar settings from the Admin screen
function playerConfig(player = store.settings.player) {
    const shaky = player.network === 'unreliable';
    return {
        quality: player.audioQuality,
        gainMul: player.volumeLevelling ? 1 : 0,
        bufferSeconds: shaky ? 20 : 5,
        maxRetry: shaky ? 8 : 3,
        timeoutSeconds: shaky ? 60 : 30
    };
}

// For the schedule, auto-start and crash recovery: log instead of throwing
function tryStart(stationId) {
    try {
        startPlayer(stationId);
    } catch (err) {
        log.warn('Not starting pianobar: ' + err.message);
    }
}

async function restartPlayer(stationId) {
    await pianobar.stop();
    startPlayer(stationId);
}

async function playStation(id) {
    const station = stations.find((s) => s.id === id);
    if (!station) throw httpError(404, 'No such station');
    store.updatePlayer({lastStationId: id});
    if (!pianobar.state.running) {
        startPlayer(id);
    } else if (pianobar.state.stations.includes(station.name)) {
        pianobar.selectStation(station.name);
    } else {
        await restartPlayer(id); // pianobar doesn't know this station yet
    }
}

// After changing stations through the API, pianobar's list is stale: restart it on a station
async function afterStationChange(playId) {
    await refreshStations();
    if (!pianobar.state.running && !playId) return;
    const current = currentStation();
    const keep = current && stations.some((s) => s.id === current.id) ? current.id : null;
    const id = playId || keep || (stations.find((s) => !s.isQuickMix) || {}).id;
    if (id) store.updatePlayer({lastStationId: id});
    await restartPlayer(id);
}

function whistle() {
    return announcer.interrupt('Whistle', [{file: sounds.whistleFile()}], store.settings.whistle.volume);
}

function announce(text, {chime, volume: vol} = {}) {
    const a = store.settings.announce;
    const steps = [];
    if (chime === undefined ? a.chime : chime) steps.push({file: config.chimeSound});
    steps.push({say: text});
    return announcer.interrupt('Announcement', steps, vol === undefined || vol === null ? a.volume : vol);
}

async function musicOn() {
    if (!pianobar.state.running) {
        await applyStartupVolume({atBoot: false});
        startPlayer(store.settings.player.startupStationId);
    } else if (pianobar.state.paused) pianobar.resume();
}

const scheduler = new Scheduler({
    getSettings: () => store.settings,
    log,
    run: (entry) => {
        switch (entry.action) {
            case 'whistle': return whistle();
            case 'announce': return announce(entry.text);
            case 'music-on': return musicOn();
            case 'music-off': return pianobar.stop();
            default: return null;
        }
    }
});

// Stop the stream after it's been left paused for a while
setInterval(() => {
    const limit = store.settings.player.autoStopPausedMinutes;
    if (limit > 0 && pausedSince && Date.now() - pausedSince >= limit * 60000 && !announcer.current) {
        log.info('Paused for ' + limit + ' minutes: stopping pianobar');
        pianobar.stop();
    }
}, 60000);

function httpError(status, message) {
    const err = new Error(message);
    err.status = status;
    return err;
}

const api = express.Router();
api.use(express.json({limit: '100kb'}));

api.get('/state', (req, res) => res.json(snapshot()));

// Admin password: these change settings, stations or the Pandora account, or make noise
const locked = admin.middleware();
const LOCKED_PLAYER = new Set(['love', 'ban', 'tired', 'bookmark-song', 'bookmark-artist']);

api.get('/admin', (req, res) => res.json({required: admin.required, unlocked: admin.isUnlocked(req)}));

api.post('/admin/login', (req, res) => {
    const cookie = admin.login(req.body.password);
    if (cookie) res.set('Set-Cookie', cookie);
    log.info('Admin unlocked' + (req.get('user-agent') ? ' (' + req.get('user-agent').slice(0, 80) + ')' : ''));
    res.json({required: admin.required, unlocked: true});
});

// Admin screen: diagnostics and the changelog
api.get('/admin/status', locked, async (req, res) => {
    res.json({
        versions: versionInfo,
        health: await diag.health({dataDir: config.dataDir}),
        pandora: Object.assign(callStats.toJSON(), {endpoint: pandora.endpoint, fake}),
        player: Object.assign({}, stats, {running: pianobar.state.running, startedAt: pianobar.state.running ? pianobar.startedAt : null, error: pianobar.state.error}),
        security: {adminPassword: admin.required, webhookToken: !!config.webhookToken},
        logs: logBuffer.lines.slice(-80),
        logFile: {enabled: fileLog.enabled, bytes: fileLog.totalBytes(), error: fileLog.error},
        logCounts: logBuffer.counts,
        now: new Date().toISOString()
    });
});

// The log file (and the older ones it rolled over to), oldest first
api.get('/admin/logfile', locked, (req, res) => {
    const files = fileLog.files();
    if (!files.length) throw httpError(404, 'No log file yet. Turn on "Keep a log file" first.');
    res.set('Content-Type', 'text/plain; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="patiobar-' + new Date().toISOString().slice(0, 10) + '.log"');
    res.send(files.map((f) => fs.readFileSync(f, 'utf8')).join(''));
});

api.delete('/admin/logfile', locked, (req, res) => {
    fileLog.clear();
    log.info('Log file cleared');
    res.json({ok: true});
});

api.post('/admin/nettest', locked, async (req, res) => {
    const result = await diag.netTest({
        endpoint: pandora.endpoint,
        apiCall: async () => (await pandora.stations()).length
    });
    log.info('Connection test: ' + result.steps.map((s) => s.name + ' ' + (s.ok ? s.ms + ' ms' : 'FAILED (' + s.detail + ')')).join(', '));
    res.json(result);
});

api.get('/admin/changelog', (req, res) => {
    const file = [path.join(__dirname, 'CHANGELOG.md'), path.join(__dirname, '..', 'CHANGELOG.md')].find((f) => fs.existsSync(f));
    res.type('text/plain').send(file ? fs.readFileSync(file, 'utf8') : 'No changelog in this build.');
});

api.post('/admin/logout', (req, res) => {
    res.set('Set-Cookie', admin.logoutCookie());
    res.json({required: admin.required, unlocked: !admin.required});
});

api.post('/player/:action', async (req, res) => {
    const p = pianobar;
    const needRunning = () => {
        if (!p.state.running) throw httpError(409, 'The radio is off');
    };
    if (LOCKED_PLAYER.has(req.params.action)) admin.assert(req);
    switch (req.params.action) {
        case 'start': if (!p.state.running) startPlayer(); break;
        case 'stop': await p.stop(); break;
        case 'pause': needRunning(); p.pause(); break;
        case 'resume': needRunning(); p.resume(); break;
        case 'toggle':
            if (!p.state.running) startPlayer();
            else p.togglePause();
            break;
        case 'next': needRunning(); p.next(); break;
        case 'love': needRunning(); p.love(); break;
        case 'ban': needRunning(); p.ban(); break;
        case 'tired': needRunning(); p.tired(); break;
        case 'bookmark-song': needRunning(); p.bookmark('song'); break;
        case 'bookmark-artist': needRunning(); p.bookmark('artist'); break;
        default: throw httpError(404, 'Unknown action');
    }
    res.json({ok: true});
});

api.get('/explain', async (req, res) => {
    if (!pianobar.state.song) throw httpError(409, 'Nothing is playing');
    res.json({text: await pianobar.explain()});
});

api.get('/upcoming', async (req, res) => {
    if (!pianobar.state.running) throw httpError(409, 'The radio is off');
    res.json({songs: await pianobar.upcoming()});
});

api.put('/volume', async (req, res) => {
    const v = Number(req.body.volume);
    if (!Number.isFinite(v)) throw httpError(400, 'volume must be a number');
    volume = await audio.setVolume(v);
    rememberVolume(volume);
    broadcast();
    res.json({volume});
});

api.post('/stations/refresh', async (req, res) => {
    await refreshStations();
    res.json(snapshot().stations);
});

api.post('/stations/:id/play', async (req, res) => {
    await playStation(req.params.id);
    res.json({ok: true});
});

api.post('/stations', locked, async (req, res) => {
    const {musicToken, fromCurrent, shared} = req.body;
    if (shared) {
        const id = sharedStationId(shared);
        if (!id) throw httpError(400, 'Paste a Pandora station link, or the long number from one');
        const station = await pandora.createStation(id);
        log.info('Added shared station ' + station.name);
        await afterStationChange(station.id);
        return res.json(station);
    }
    if (fromCurrent) {
        if (!pianobar.state.song) throw httpError(409, 'Nothing is playing');
        pendingCreate = new Set(stations.map((s) => s.id));
        pianobar.createFromCurrent(fromCurrent === 'artist' ? 'artist' : 'song');
        return res.json({ok: true});
    }
    if (!musicToken) throw httpError(400, 'musicToken is required');
    const station = await pandora.createStation(String(musicToken));
    await afterStationChange(station.id);
    res.json(station);
});

function stationById(id) {
    const s = stations.find((st) => st.id === id);
    if (!s) throw httpError(404, 'No such station');
    return s;
}

// Shared stations become your own copy before they're changed (pianobar does the same)
async function ownStation(s) {
    if (!s.isShared) return s;
    const own = await pandora.transformShared(s.token);
    log.info('Made shared station ' + s.name + ' your own');
    await refreshStations();
    return stations.find((st) => st.id === own.id) || Object.assign({}, s, own, {isShared: false});
}

api.post('/stations/:id/own', locked, async (req, res) => {
    const own = await ownStation(stationById(req.params.id));
    const current = currentStation();
    if (pianobar.state.running && current && current.name === own.name) await afterStationChange(own.id);
    res.json({id: own.id, name: own.name});
});

api.get('/stations/:id/modes', async (req, res) => {
    const s = stationById(req.params.id);
    if (s.isQuickMix) throw httpError(409, 'QuickMix has no modes');
    res.json(await pandora.stationModes(s.id));
});

// Open to everyone, like switching stations. Restarts the current station so the new mode plays now.
api.put('/stations/:id/mode', async (req, res) => {
    const s = stationById(req.params.id);
    if (s.isQuickMix) throw httpError(409, 'QuickMix has no modes');
    if (!Number.isFinite(Number(req.body.modeId))) throw httpError(400, 'modeId is required');
    const result = await pandora.setStationMode(s.id, req.body.modeId);
    const mode = result.modes.find((m) => m.active);
    log.info('Station ' + s.name + ': mode ' + (mode ? mode.name : req.body.modeId));
    const current = currentStation();
    if (pianobar.state.running && current && current.id === s.id) await restartPlayer(s.id);
    res.json(result);
});

api.patch('/stations/:id', locked, async (req, res) => {
    const s = await ownStation(stationById(req.params.id));
    const name = String(req.body.name || '').trim();
    if (!name) throw httpError(400, 'Name is required');
    await pandora.renameStation(s.token, name.slice(0, 100));
    await afterStationChange();
    res.json({ok: true});
});

api.delete('/stations/:id', locked, async (req, res) => {
    const s = stationById(req.params.id);
    await pandora.deleteStation(s.token);
    if (store.settings.player.lastStationId === s.id) store.updatePlayer({lastStationId: null});
    if (store.settings.player.startupStationId === s.id) store.updatePlayer({startupStationId: null});
    await afterStationChange();
    res.json({ok: true});
});

api.get('/stations/:id/details', async (req, res) => {
    res.json(await pandora.stationDetails(stationById(req.params.id).token));
});

api.post('/stations/:id/seeds', locked, async (req, res) => {
    const s = await ownStation(stationById(req.params.id));
    if (!req.body.musicToken) throw httpError(400, 'musicToken is required');
    await pandora.addMusic(s.token, String(req.body.musicToken));
    res.json(await pandora.stationDetails(s.token));
});

api.delete('/seeds/:id', locked, async (req, res) => {
    await pandora.deleteSeed(req.params.id);
    res.json({ok: true});
});

api.delete('/feedback/:id', locked, async (req, res) => {
    await pandora.deleteFeedback(req.params.id);
    res.json({ok: true});
});

api.put('/quickmix', locked, async (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(String) : null;
    if (!ids) throw httpError(400, 'ids must be a list');
    await pandora.setQuickMix(ids);
    await refreshStations();
    res.json({ok: true});
});

// Pandora account settings (the explicit filter applies to every device on the account)
api.get('/pandora/settings', async (req, res) => res.json(await pandora.getSettings()));

api.put('/pandora/settings', locked, async (req, res) => {
    if (typeof req.body.explicitFilter !== 'boolean') throw httpError(400, 'explicitFilter must be true or false');
    const result = await pandora.setExplicitFilter(req.body.explicitFilter);
    log.info('Explicit content filter ' + (result.explicitFilter ? 'on' : 'off'));
    res.json(result);
});

// Rate a song that already finished: pianobar remembers the last 20 since it started
api.post('/history/rate', locked, async (req, res) => {
    const action = String(req.body.action || '');
    if (!['love', 'ban', 'tired'].includes(action)) throw httpError(400, 'action must be love, ban or tired');
    const item = store.history.find((h) => h.at === req.body.at);
    if (!item) throw httpError(404, 'That song isn\'t in the history');
    if (!pianobar.state.running) throw httpError(409, 'Turn the radio on to rate earlier songs');
    const ok = await pianobar.rateFromHistory(item, action);
    if (!ok) throw httpError(409, 'Pandora only remembers the last 20 songs since the radio started');
    res.json({ok: true});
});

api.get('/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw httpError(400, 'Search for something');
    res.json(await pandora.search(q));
});

api.get('/genres', async (req, res) => res.json(await pandora.genres()));

api.get('/history', (req, res) => res.json(store.history));

api.get('/settings', (req, res) => {
    const year = new Date().getFullYear();
    res.json({
        settings: store.settings,
        holidays: holidaysFor(year).concat(holidaysFor(year + 1)),
        upcoming: upcoming(store.settings, new Date(), 8),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        now: new Date().toISOString()
    });
});

api.put('/settings', locked, async (req, res) => {
    const before = JSON.stringify(playerConfig());
    const sortBefore = store.settings.player.stationSort;
    // These change as the radio plays: the copy the remote sends back may be stale
    const body = Object.assign({}, req.body);
    body.player = Object.assign({}, body.player, {
        lastStationId: store.settings.player.lastStationId,
        lastVolume: store.settings.player.lastVolume
    });
    try {
        store.saveSettings(body);
    } catch (err) {
        throw httpError(400, err.message);
    }
    if (JSON.stringify(playerConfig()) !== before && pianobar.state.running) {
        log.info('Radio settings changed: restarting pianobar');
        const current = currentStation();
        await restartPlayer(current && current.id);
    }
    if (store.settings.player.stationSort !== sortBefore) broadcast();
    if (store.settings.debug.logFile !== fileLog.enabled) {
        if (store.settings.debug.logFile) {
            fileLog.enable();
            log.info('Log file turned on');
        } else {
            log.info('Log file turned off');
            fileLog.disable();
        }
    }
    res.json({settings: store.settings, upcoming: upcoming(store.settings, new Date(), 8)});
});

api.post('/whistle', locked, async (req, res) => {
    await whistle();
    res.json({ok: true});
});

// The whistle sound: which one plays, the file itself (to preview on a phone), and uploading your own
api.get('/whistle/sound', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.type('audio/wav').sendFile(sounds.whistleFile());
});
api.get('/whistle/sound/info', (req, res) => res.json(sounds.whistleInfo()));
api.put('/whistle/sound', locked, express.raw({type: () => true, limit: '10mb'}), async (req, res) => {
    let name = req.get('X-Filename') || '';
    try {
        name = decodeURIComponent(name);
    } catch (e) { /* keep it as sent */ }
    res.json(await sounds.saveWhistle(req.body, name));
});
api.delete('/whistle/sound', locked, (req, res) => res.json(sounds.removeWhistle()));

api.post('/announce', locked, async (req, res) => {
    const text = String(req.body.text || '').trim();
    if (!text) throw httpError(400, 'Type something to announce');
    if (text.length > 500) throw httpError(400, 'Keep it under 500 characters');
    await announce(text, {chime: req.body.chime, volume: req.body.volume});
    res.json({ok: true});
});

api.use((req, res) => res.status(404).json({error: 'Not found'}));
// eslint-disable-next-line no-unused-vars
api.use((err, req, res, next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) log.error(req.method + ' ' + req.originalUrl + ': ' + err.message);
    const message = err.type === 'entity.too.large' ? 'That file is too big' : err.message;
    res.status(status).json({error: message, ...(err.locked ? {locked: true} : {})});
});

app.use('/api', api);

// Webhooks for Home Assistant (see lib/hooks.js)
app.use('/hook', hooksRouter({
    token: config.webhookToken,
    // With an admin password but no token, anyone could whistle or announce through /hook
    noiseLocked: admin.required && !config.webhookToken,
    state: () => ({...pianobar.state, station: currentStation(), volume, announcing: announcer.current}),
    musicOn,
    musicOff: () => pianobar.stop(),
    pause: () => pianobar.pause(),
    resume: () => pianobar.resume(),
    next: () => pianobar.next(),
    setVolume: async (v) => {
        volume = await audio.setVolume(v);
        rememberVolume(volume);
        broadcast();
        return volume;
    },
    playStation: (nameOrId) => {
        const want = nameOrId.trim().toLowerCase();
        const s = stations.find((st) => st.id === nameOrId.trim()) ||
            stations.find((st) => st.name.toLowerCase() === want) ||
            stations.find((st) => st.name.toLowerCase().includes(want));
        if (!s) throw httpError(404, 'No station matches ' + JSON.stringify(nameOrId));
        return playStation(s.id);
    },
    whistle,
    announce,
    log
}));

// pianobar's events, from eventcmd.sh on this machine only
app.post('/event/:name', express.text({type: '*/*', limit: '100kb'}), (req, res) => {
    const from = req.socket.remoteAddress;
    if (from !== '127.0.0.1' && from !== '::1' && from !== '::ffff:127.0.0.1') return res.status(403).end();
    pianobar.onEvent(req.params.name, parseEventFields(req.body || ''));
    res.end();
});

app.get('/sw.js', (req, res, next) => {
    res.set('Cache-Control', 'no-cache');
    next();
});
app.use(express.static(path.join(__dirname, 'public'), {index: 'index.html'}));

io.on('connection', (socket) => {
    socket.emit('state', snapshot());
});

// ---------------------------------------------------------------- start

async function main() {
    diag.versions({appVersion: config.version}).then((v) => { versionInfo = v; });
    try {
        volume = await audio.getVolume();
    } catch (err) {
        log.warn('Sound card: ' + err.message);
    }
    if (volume !== null) await applyStartupVolume({atBoot: true});
    server.listen(config.port, () => log.info('Patiobar ' + config.version + ' on port ' + config.port +
        (fake ? ' (fake Pandora)' : '') + (config.webhookToken ? ', webhook token set' : '') + (admin.required ? ', admin password set' : '') + ', time zone ' + Intl.DateTimeFormat().resolvedOptions().timeZone));
    await refreshStations();
    if (store.settings.player.autostart) tryStart(store.settings.player.startupStationId);
    scheduler.start();
}

// Crashes go to the log (and the log file) before the process ends; Docker restarts it
process.on('uncaughtException', (err) => {
    log.error('Crashed: ' + (err.stack || err.message));
    process.exit(1);
});
process.on('unhandledRejection', (err) => {
    log.error('Crashed (unhandled promise rejection): ' + ((err && err.stack) || err));
    process.exit(1);
});

async function shutdown() {
    log.info('Shutting down');
    scheduler.stop();
    await pianobar.stop();
    io.close();
    process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

main();
