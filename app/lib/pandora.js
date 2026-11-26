'use strict';
// Minimal client for Pandora's JSON API (the "tuner" API pianobar uses), for managing stations.
// Playback stays with pianobar. Docs: https://6xq.net/pandora-apidoc/json/
//
// Requests are Blowfish-encrypted; Node needs --openssl-legacy-provider for bf-ecb.

const crypto = require('crypto');

const PARTNER = {
    username: 'android',
    password: 'AC7IBG09A3DTSYM4R41UJWL07VLN8JI7',
    deviceModel: 'android-generic',
    version: '5',
    encryptKey: '6#26FRL$ZWD',
    decryptKey: 'R=U!LH$O2B#'
};
const ENDPOINT = 'https://tuner.pandora.com/services/json/';

function encrypt(text, key = PARTNER.encryptKey) {
    const data = Buffer.from(text, 'utf8');
    const padded = Buffer.alloc(Math.ceil(data.length / 8) * 8);
    data.copy(padded);
    const cipher = crypto.createCipheriv('bf-ecb', Buffer.from(key), null);
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(padded), cipher.final()]).toString('hex');
}

function decrypt(hex, key = PARTNER.decryptKey) {
    const decipher = crypto.createDecipheriv('bf-ecb', Buffer.from(key), null);
    decipher.setAutoPadding(false);
    return Buffer.concat([decipher.update(Buffer.from(hex, 'hex')), decipher.final()]);
}

class PandoraError extends Error {
    constructor(message, code) {
        super(message);
        this.code = code;
    }
}

// Pandora error codes worth a readable message
const ERRORS = {
    1001: 'Pandora session expired',
    1002: 'Wrong Pandora email or password',
    1006: 'Station not found',
    1039: 'Too many stations: Pandora allows 100',
    1003: 'Pandora listener not authorized (subscription?)',
    13: 'Pandora is not available in this country'
};

// "https://www.pandora.com/station/play/4140887226046488946", "sh4140887226046488946" or the bare number
function sharedStationId(text) {
    const m = String(text).match(/(?:^|[^\d])(?:sh)?(\d{6,25})(?:[^\d]|$)/);
    return m ? m[1] : null;
}

function modesOf(r) {
    const current = r.currentModeId;
    return {
        current,
        modes: (r.availableModes || []).map((m) => ({
            id: m.modeId,
            name: m.modeName,
            description: m.modeDescription || '',
            active: m.modeId === current || !!m.active,
            takeover: !!m.isTakeoverMode
        }))
    };
}

class Pandora {
    constructor({username, password, endpoint = ENDPOINT, fetchImpl = fetch, now = () => Date.now(), onCall = null}) {
        this.endpoint = endpoint;
        this.onCall = onCall; // ({method, ok, ms, error}) after each API call, for the Admin screen
        this.username = username;
        this.password = password;
        this.fetch = fetchImpl;
        this.now = now;
        this.session = null;
        this.loggingIn = null;
    }

    async post(method, body, {encrypted = true, auth = true} = {}) {
        const params = new URLSearchParams({method});
        if (auth && this.session) {
            params.set('partner_id', this.session.partnerId);
            params.set('auth_token', this.session.userAuthToken || this.session.partnerAuthToken);
            if (this.session.userId) params.set('user_id', this.session.userId);
        }
        const json = JSON.stringify(body);
        const response = await this.fetch(this.endpoint + '?' + params, {
            method: 'POST',
            headers: {'Content-Type': 'text/plain'},
            body: encrypted ? encrypt(json) : json
        });
        if (!response.ok) throw new PandoraError('Pandora HTTP ' + response.status);
        const reply = await response.json();
        if (reply.stat !== 'ok') {
            throw new PandoraError(ERRORS[reply.code] || reply.message || 'Pandora error ' + reply.code, reply.code);
        }
        return reply.result;
    }

    syncTime() {
        return this.session.syncTime + Math.floor((this.now() - this.session.syncedAt) / 1000);
    }

    async login() {
        const partner = await this.post('auth.partnerLogin', {
            username: PARTNER.username,
            password: PARTNER.password,
            deviceModel: PARTNER.deviceModel,
            version: PARTNER.version
        }, {encrypted: false, auth: false});
        // syncTime is encrypted; the first 4 bytes are junk
        const syncTime = parseInt(decrypt(partner.syncTime).subarray(4).toString('utf8').replace(/\0+$/, ''), 10);
        this.session = {
            partnerId: partner.partnerId,
            partnerAuthToken: partner.partnerAuthToken,
            syncTime,
            syncedAt: this.now()
        };
        const user = await this.post('auth.userLogin', {
            loginType: 'user',
            username: this.username,
            password: this.password,
            partnerAuthToken: partner.partnerAuthToken,
            syncTime: this.syncTime()
        });
        this.session.userAuthToken = user.userAuthToken;
        this.session.userId = user.userId;
    }

    async ensureLogin() {
        if (this.session && this.session.userAuthToken) return;
        if (!this.loggingIn) {
            this.loggingIn = this.login().finally(() => { this.loggingIn = null; });
        }
        await this.loggingIn;
    }

    // An authenticated call; logs in first, and once more if the session expired
    async call(method, body = {}) {
        const t0 = Date.now();
        try {
            const result = await this.callOnce(method, body);
            if (this.onCall) this.onCall({method, ok: true, ms: Date.now() - t0});
            return result;
        } catch (err) {
            if (this.onCall) this.onCall({method, ok: false, ms: Date.now() - t0, error: err.message});
            throw err;
        }
    }

    async callOnce(method, body) {
        await this.ensureLogin();
        const send = () => this.post(method, Object.assign({}, body, {
            userAuthToken: this.session.userAuthToken,
            syncTime: this.syncTime()
        }));
        try {
            return await send();
        } catch (err) {
            if (err.code !== 1001) throw err;
            this.session = null;
            await this.ensureLogin();
            return send();
        }
    }

    async stations() {
        const result = await this.call('user.getStationList', {includeStationArtUrl: true});
        return result.stations.map((s) => ({
            id: s.stationId,
            token: s.stationToken,
            name: s.stationName,
            art: s.artUrl || '',
            isQuickMix: !!s.isQuickMix,
            quickMixIds: s.quickMixStationIds || [],
            allowDelete: s.allowDelete !== false,
            allowRename: s.allowRename !== false,
            allowAddMusic: s.allowAddMusic !== false,
            isShared: !!s.isShared
        }));
    }

    // A station someone shared has to become your own copy before you can change it
    async transformShared(stationToken) {
        const s = await this.call('station.transformSharedStation', {stationToken});
        return {id: s.stationId, token: s.stationToken, name: s.stationName};
    }

    // Station modes (My Station, Crowd Faves, Deep Cuts, Discovery, ...): what pianobar's "=" menu offers
    async stationModes(stationId) {
        return modesOf(await this.call('interactiveradio.v1.getAvailableModesSimple', {stationId}));
    }

    async setStationMode(stationId, modeId) {
        return modesOf(await this.call('interactiveradio.v1.setAndGetAvailableModes', {stationId, modeId: Number(modeId)}));
    }

    async search(text) {
        const r = await this.call('music.search', {
            searchText: text,
            includeNearMatches: true,
            includeGenreStations: true
        });
        return {
            artists: (r.artists || []).map((a) => ({token: a.musicToken, name: a.artistName, score: a.score})),
            songs: (r.songs || []).map((s) => ({token: s.musicToken, name: s.songName, artist: s.artistName, score: s.score})),
            genres: (r.genreStations || []).map((g) => ({token: g.musicToken, name: g.stationName, score: g.score}))
        };
    }

    async createStation(musicToken) {
        const s = await this.call('station.createStation', {musicToken});
        return {id: s.stationId, token: s.stationToken, name: s.stationName};
    }

    deleteStation(stationToken) {
        return this.call('station.deleteStation', {stationToken});
    }

    renameStation(stationToken, stationName) {
        return this.call('station.renameStation', {stationToken, stationName});
    }

    // Account settings (pianobar's "$"): only the explicit content filter is used
    async getSettings() {
        const r = await this.call('user.getSettings');
        return {explicitFilter: !!r.isExplicitContentFilterEnabled};
    }

    async setExplicitFilter(on) {
        await this.call('user.changeSettings', {
            currentUsername: this.username,
            currentPassword: this.password,
            isExplicitContentFilterEnabled: !!on
        });
        return this.getSettings();
    }

    async genres() {
        const r = await this.call('station.getGenreStations');
        return (r.categories || []).map((c) => ({
            name: c.categoryName,
            stations: (c.stations || []).map((s) => ({token: s.stationToken, name: s.stationName}))
        }));
    }

    // Seeds (what the station is built from) and thumbs up/down
    async stationDetails(stationToken) {
        const s = await this.call('station.getStation', {stationToken, includeExtendedAttributes: true});
        const music = s.music || {};
        const feedback = s.feedback || {};
        const seed = (kind) => (m) => ({
            id: m.seedId,
            kind,
            name: m.songName || m.artistName || m.genreName || m.stationName,
            artist: m.songName ? m.artistName : ''
        });
        const thumb = (f) => ({id: f.feedbackId, name: f.songName, artist: f.artistName, positive: !!f.isPositive});
        return {
            seeds: [].concat(
                (music.artists || []).map(seed('artist')),
                (music.songs || []).map(seed('song')),
                (music.genres || []).map(seed('genre'))),
            thumbsUp: (feedback.thumbsUp || []).map(thumb),
            thumbsDown: (feedback.thumbsDown || []).map(thumb)
        };
    }

    addMusic(stationToken, musicToken) {
        return this.call('station.addMusic', {stationToken, musicToken});
    }

    deleteSeed(seedId) {
        return this.call('station.deleteMusic', {seedId});
    }

    deleteFeedback(feedbackId) {
        return this.call('station.deleteFeedback', {feedbackId});
    }

    setQuickMix(stationIds) {
        return this.call('user.setQuickMix', {quickMixStationIds: stationIds});
    }
}

module.exports = {Pandora, PandoraError, encrypt, decrypt, sharedStationId};
