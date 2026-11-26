'use strict';
// A stand-in for Pandora's JSON API, so pianobar and Patiobar can be run and tested without a
// Pandora account. Only for development: the container starts it when FAKE_PANDORA=true.
//
// pianobar talks to it over plain HTTP (port 80) and HTTPS (port 443) on 127.0.0.1, like it does
// to tuner.pandora.com. Songs are short test tones, streamed at real-time speed so playback takes
// as long as it would with a sound card. Log in with test@example.com / test.

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const {encrypt, decrypt} = require('../app/lib/pandora');

const USER = process.env.FAKE_PANDORA_USER || 'test@example.com';
const PASSWORD = process.env.FAKE_PANDORA_PASSWORD || 'test';
const AUDIO_DIR = path.join(__dirname, 'audio');
const ENCRYPT_KEY = '6#26FRL$ZWD';
const DECRYPT_KEY = 'R=U!LH$O2B#';

let nextId = 1000;
const id = () => String(nextId++);

const catalog = {
    artists: ['Lynyrd Skynyrd', 'ZZ Top', 'The Allman Brothers Band', 'Creedence Clearwater Revival', 'AC/DC'],
    songs: [
        ['Sweet Home Alabama', 'Lynyrd Skynyrd', 'Second Helping'],
        ['La Grange', 'ZZ Top', 'Tres Hombres'],
        ['Midnight Rider', 'The Allman Brothers Band', 'Idlewild South'],
        ['Fortunate Son', 'Creedence Clearwater Revival', 'Willy and the Poor Boys'],
        ['Highway to Hell', 'AC/DC', 'Highway to Hell'],
        ['Rock & Roll #1', 'Test Band', 'Edge Cases']
    ],
    genres: [
        {category: 'Rock', stations: ['Classic Rock', 'Southern Rock', 'Hard Rock']},
        {category: 'Country', stations: ['Outlaw Country', "Today's Country"]}
    ]
};

function makeStation(name, seeds = []) {
    const stationId = id();
    return {
        stationId,
        stationToken: stationId,
        stationName: name,
        isQuickMix: false,
        isShared: false,
        allowDelete: true,
        allowRename: true,
        allowAddMusic: true,
        seeds: seeds.map((s) => Object.assign({seedId: id()}, s)),
        feedback: []
    };
}

const quickMix = Object.assign(makeStation('QuickMix'), {isQuickMix: true, allowDelete: false, allowRename: false});
const stations = [
    quickMix,
    makeStation('Shop Rock Radio', [{kind: 'artist', artistName: 'ZZ Top'}]),
    makeStation('Southern Rock Radio', [{kind: 'artist', artistName: 'Lynyrd Skynyrd'}, {kind: 'song', songName: 'Midnight Rider', artistName: 'The Allman Brothers Band'}]),
    makeStation('Outlaw Country Radio', [{kind: 'genre', genreName: 'Outlaw Country'}])
];
quickMix.quickMixStationIds = [stations[1].stationId, stations[2].stationId];
const tracks = new Map(); // trackToken -> song

function stationJson(s) {
    const out = {
        stationId: s.stationId,
        stationToken: s.stationToken,
        stationName: s.stationName,
        isQuickMix: s.isQuickMix,
        isShared: s.isShared,
        allowDelete: s.allowDelete,
        allowRename: s.allowRename,
        allowAddMusic: s.allowAddMusic,
        artUrl: ''
    };
    if (s.isQuickMix) out.quickMixStationIds = s.quickMixStationIds;
    return out;
}

function findStation(token) {
    const s = stations.find((st) => st.stationToken === token || st.stationId === token);
    if (!s) throw {code: 1006};
    return s;
}

function stationFromMusic(token) {
    if (/^\d+$/.test(token)) {
        // A shared station's id (pianobar's "j")
        const orig = stations.find((s) => s.stationId === token);
        return {name: (orig ? orig.stationName : 'Shared Station ' + token.slice(-4)), seed: {kind: 'artist', artistName: 'Shared'}, shared: true};
    }
    const [kind, index] = [token[0], parseInt(token.slice(1), 10)];
    if (kind === 'R') {
        const name = catalog.artists[index];
        return {name: name + ' Radio', seed: {kind: 'artist', artistName: name}};
    }
    if (kind === 'S') {
        const [song, artist] = catalog.songs[index];
        return {name: song + ' Radio', seed: {kind: 'song', songName: song, artistName: artist}};
    }
    if (kind === 'G') {
        const name = catalog.genres.flatMap((c) => c.stations)[index];
        return {name: name, seed: {kind: 'genre', genreName: name}};
    }
    throw {code: 0, message: 'bad musicToken ' + token};
}

const audioFiles = fs.readdirSync(AUDIO_DIR).filter((f) => f.endsWith('.mp3')).sort();
let songCounter = 0;

function playlist(station, host) {
    const items = [];
    for (let i = 0; i < 4; i++) {
        const [songName, artistName, albumName] = catalog.songs[songCounter % catalog.songs.length];
        const audio = audioFiles[songCounter % audioFiles.length];
        songCounter++;
        const trackToken = id();
        const pick = station.isQuickMix
            ? findStation(station.quickMixStationIds[songCounter % station.quickMixStationIds.length])
            : station;
        tracks.set(trackToken, {songName, artistName, stationId: pick.stationId});
        items.push({
            artistName, albumName, songName, trackToken,
            stationId: pick.stationId,
            albumArtUrl: '',
            songDetailUrl: 'https://www.pandora.com/fake/' + trackToken,
            songRating: 0,
            trackGain: '0.0',
            trackLength: 20,
            audioUrlMap: {
                highQuality: {encoding: 'mp3', bitrate: '32', audioUrl: 'http://' + host + '/audio/' + audio},
                mediumQuality: {encoding: 'mp3', bitrate: '32', audioUrl: 'http://' + host + '/audio/' + audio},
                lowQuality: {encoding: 'mp3', bitrate: '32', audioUrl: 'http://' + host + '/audio/' + audio}
            }
        });
    }
    return {items};
}

const settings = {explicit: false};

const MODES = [
    {modeId: 0, modeName: 'My Station', modeDescription: 'Plays music you\'ll love, based on your thumbs.', isAlgorithmicMode: true},
    {modeId: 1, modeName: 'Crowd Faves', modeDescription: 'Plays the songs other listeners thumb up most.', isAlgorithmicMode: true},
    {modeId: 2, modeName: 'Deep Cuts', modeDescription: 'Plays lesser-known songs from the station\'s artists.', isAlgorithmicMode: true},
    {modeId: 3, modeName: 'Discovery', modeDescription: 'Plays more artists you don\'t usually hear.', isAlgorithmicMode: true},
    {modeId: 4, modeName: 'Newly Released', modeDescription: 'Plays the latest releases.', isAlgorithmicMode: true},
    {modeId: 5, modeName: 'Artist Only', modeDescription: 'Plays only this station\'s artist.', isTakeoverMode: true}
];
function stationById(stationId) {
    const s = stations.find((st) => st.stationId === stationId);
    if (!s) throw {code: 1006, message: 'Station not found'};
    return s;
}
function modesJson(s) {
    const current = s.modeId || 0;
    return {currentModeId: current, availableModes: MODES.map((m) => Object.assign({}, m, {active: m.modeId === current}))};
}

const methods = {
    'auth.partnerLogin': () => {
        const sync = Buffer.concat([Buffer.from('junk'), Buffer.from(String(Math.floor(Date.now() / 1000)))]);
        return {
            partnerId: '42',
            partnerAuthToken: 'partner-token',
            syncTime: encrypt(sync.toString('latin1'), DECRYPT_KEY),
            stationSkipLimit: 6
        };
    },
    'auth.userLogin': (b) => {
        if (b.username !== USER || b.password !== PASSWORD) throw {code: 1002, message: 'Invalid login'};
        return {userAuthToken: 'user-token', userId: '7', username: USER, canListen: true};
    },
    'user.getSettings': () => ({username: USER, isExplicitContentFilterEnabled: settings.explicit, isProfilePrivate: false}),
    'user.changeSettings': (b) => {
        if (b.currentUsername !== USER || b.currentPassword !== PASSWORD) throw {code: 1002, message: 'Invalid login'};
        if (typeof b.isExplicitContentFilterEnabled === 'boolean') settings.explicit = b.isExplicitContentFilterEnabled;
        return {};
    },
    'station.transformSharedStation': (b) => {
        const s = findStation(b.stationToken);
        if (!s.isShared) throw {code: 0, message: 'not a shared station'};
        // Your own copy gets a new id, like Pandora's
        const own = makeStation(s.stationName, s.seeds.map(({seedId, ...rest}) => rest));
        stations.splice(stations.indexOf(s), 1, own);
        return stationJson(own);
    },
    'interactiveradio.v1.getAvailableModesSimple': (b) => modesJson(stationById(b.stationId)),
    'interactiveradio.v1.setAndGetAvailableModes': (b) => {
        const s = stationById(b.stationId);
        if (!MODES.some((m) => m.modeId === b.modeId)) throw {code: 0, message: 'bad modeId'};
        s.modeId = b.modeId;
        return modesJson(s);
    },
    'user.getStationList': () => ({stations: stations.map(stationJson)}),
    'station.getPlaylist': (b, host) => playlist(findStation(b.stationToken), host),
    'station.addFeedback': (b) => {
        const t = tracks.get(b.trackToken) || {};
        const s = findStation(b.stationToken);
        const fb = {feedbackId: id(), songName: t.songName, artistName: t.artistName, isPositive: !!b.isPositive};
        s.feedback.push(fb);
        return fb;
    },
    'station.deleteFeedback': (b) => {
        for (const s of stations) s.feedback = s.feedback.filter((f) => f.feedbackId !== b.feedbackId);
        return {};
    },
    'user.sleepSong': () => ({}),
    'bookmark.addSongBookmark': () => ({}),
    'bookmark.addArtistBookmark': () => ({}),
    'track.explainTrack': () => ({
        explanations: [{focusTraitName: 'rock roots'}, {focusTraitName: 'electric rock instrumentation'},
            {focusTraitName: 'a twelve-bar blues form'}, {focusTraitName: 'many other similarities identified in the Music Genome Project'}]
    }),
    'music.search': (b) => {
        const q = String(b.searchText || '').toLowerCase();
        return {
            artists: catalog.artists.map((a, i) => ({artistName: a, musicToken: 'R' + i, score: 100}))
                .filter((a) => a.artistName.toLowerCase().includes(q)),
            songs: catalog.songs.map(([s, a], i) => ({songName: s, artistName: a, musicToken: 'S' + i, score: 90}))
                .filter((s) => (s.songName + ' ' + s.artistName).toLowerCase().includes(q)),
            genreStations: catalog.genres.flatMap((c) => c.stations).map((g, i) => ({stationName: g, musicToken: 'G' + i, score: 80}))
                .filter((g) => g.stationName.toLowerCase().includes(q))
        };
    },
    'station.createStation': (b) => {
        let made;
        if (b.musicToken) {
            made = stationFromMusic(b.musicToken);
        } else {
            const t = tracks.get(b.trackToken);
            if (!t) throw {code: 0, message: 'unknown trackToken'};
            made = b.musicType === 'artist'
                ? {name: t.artistName + ' Radio', seed: {kind: 'artist', artistName: t.artistName}}
                : {name: t.songName + ' Radio', seed: {kind: 'song', songName: t.songName, artistName: t.artistName}};
        }
        const s = makeStation(made.name, [made.seed]);
        s.isShared = !!made.shared;
        stations.push(s);
        return stationJson(s);
    },
    'station.deleteStation': (b) => {
        const s = findStation(b.stationToken);
        stations.splice(stations.indexOf(s), 1);
        quickMix.quickMixStationIds = quickMix.quickMixStationIds.filter((x) => x !== s.stationId);
        return {};
    },
    'station.renameStation': (b) => {
        const s = findStation(b.stationToken);
        s.stationName = b.stationName;
        return stationJson(s);
    },
    'station.getGenreStations': () => {
        let i = 0;
        return {
            categories: catalog.genres.map((c) => ({
                categoryName: c.category,
                stations: c.stations.map((name) => ({stationName: name, stationToken: 'G' + (i++)}))
            }))
        };
    },
    'station.getStation': (b) => {
        const s = findStation(b.stationToken);
        const by = (kind) => s.seeds.filter((x) => x.kind === kind).map((x) => Object.assign({}, x));
        return Object.assign(stationJson(s), {
            music: {artists: by('artist'), songs: by('song'), genres: by('genre')},
            feedback: {
                thumbsUp: s.feedback.filter((f) => f.isPositive),
                thumbsDown: s.feedback.filter((f) => !f.isPositive)
            }
        });
    },
    'station.addMusic': (b) => {
        const s = findStation(b.stationToken);
        const seed = Object.assign({seedId: id()}, stationFromMusic(b.musicToken).seed);
        s.seeds.push(seed);
        return seed;
    },
    'station.deleteMusic': (b) => {
        for (const s of stations) s.seeds = s.seeds.filter((x) => x.seedId !== b.seedId);
        return {};
    },
    'user.setQuickMix': (b) => {
        quickMix.quickMixStationIds = b.quickMixStationIds;
        return {};
    }
};

function parseBody(method, raw) {
    if (method === 'auth.partnerLogin') return JSON.parse(raw);
    return JSON.parse(decrypt(raw, ENCRYPT_KEY).toString('utf8').replace(/\0+$/, ''));
}

// Stream a file at roughly its bitrate, so a song takes as long as it would on a real speaker
function streamAudio(file, res) {
    const data = fs.readFileSync(file);
    const bytesPerTick = Math.ceil(32000 / 8 / 4); // 32 kbit/s, 4 ticks a second
    res.writeHead(200, {'Content-Type': 'audio/mpeg', 'Content-Length': data.length});
    let offset = 0;
    const timer = setInterval(() => {
        if (res.destroyed) return clearInterval(timer);
        res.write(data.subarray(offset, offset + bytesPerTick));
        offset += bytesPerTick;
        if (offset >= data.length) {
            clearInterval(timer);
            res.end();
        }
    }, 250);
}

function handler(req, res) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/audio/')) {
        const file = path.join(AUDIO_DIR, path.basename(url.pathname));
        if (!fs.existsSync(file)) {
            res.writeHead(404);
            return res.end();
        }
        return streamAudio(file, res);
    }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
        const method = url.searchParams.get('method');
        let reply;
        try {
            const fn = methods[method];
            if (!fn) throw {code: 0, message: 'fake Pandora has no ' + method};
            reply = {stat: 'ok', result: fn(parseBody(method, raw), '127.0.0.1')};
            console.log('[fake-pandora]', method);
        } catch (err) {
            console.log('[fake-pandora]', method, 'failed:', err.message || err.code);
            reply = {stat: 'fail', code: err.code || 0, message: err.message || 'error'};
        }
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify(reply));
    });
}

const httpPort = parseInt(process.env.FAKE_PANDORA_HTTP_PORT || '80', 10);
const httpsPort = parseInt(process.env.FAKE_PANDORA_HTTPS_PORT || '443', 10);
http.createServer(handler).listen(httpPort, '127.0.0.1');
https.createServer({
    key: fs.readFileSync(path.join(__dirname, 'fake-pandora.key')),
    cert: fs.readFileSync(path.join(__dirname, 'fake-pandora.crt'))
}, handler).listen(httpsPort, '127.0.0.1', () => {
    console.log('[fake-pandora] listening on 127.0.0.1:' + httpPort + ' and :' + httpsPort + ' (login ' + USER + ')');
});
