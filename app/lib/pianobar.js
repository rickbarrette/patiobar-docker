'use strict';
// Runs pianobar as a child process: writes its config, sends it keys on stdin, and reads its
// output (tagged with format_msg_* so it can be parsed) and its events (via eventcmd.sh).

const {spawn} = require('child_process');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');

// Prefixes pianobar puts on each kind of message (format_msg_*). Unusual characters so song
// titles can't be mistaken for them.
const TAGS = {none: 'N', info: 'I', nowplaying: 'P', time: 'T', err: 'E', question: 'Q', list: 'L'};
const tag = (letter) => '‹' + letter + '› '; // ‹I›
const TAG_SPLIT = /‹([NIPTEQL])› /;
const LIST_SEP = '|~|';

// "‹I› Login... ‹N› Ok." -> [{type: 'I', text: 'Login...'}, {type: 'N', text: 'Ok.'}]
function parseLine(line) {
    const parts = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(TAG_SPLIT);
    const out = [];
    for (let i = 1; i < parts.length; i += 2) {
        out.push({type: parts[i], text: parts[i + 1].trim()});
    }
    return out;
}

// " 2) q   Shop Rock Radio" -> {index: 2, name: 'Shop Rock Radio', quickMix: false}
function parseStationListItem(text) {
    const m = text.match(/^\s*(\d+)\) (.{3}) (.*)$/);
    return m ? {index: parseInt(m[1], 10), name: m[3], isQuickMix: m[2].includes('Q')} : null;
}

// " 0|~|ZZ Top|~|La Grange|~|03:51" -> {index, artist, title, duration}
function parseSongListItem(text) {
    const parts = text.split(LIST_SEP);
    if (parts.length < 4) return null;
    return {index: parseInt(parts[0], 10), artist: parts[1], title: parts[2], duration: parts[3]};
}

// How many finished songs pianobar remembers (and so can still be rated)
const HISTORY = 20;

// "01:02/03:45" -> {elapsed: 62, total: 225}
function parseTime(text) {
    const m = text.match(/(\d+):(\d+)\/(\d+):(\d+)/);
    if (!m) return null;
    return {elapsed: m[1] * 60 + +m[2], total: m[3] * 60 + +m[4]};
}

// pianobar's event_command gets key=value lines on stdin
function parseEventFields(body) {
    const fields = {};
    for (const line of String(body).split('\n')) {
        const i = line.indexOf('=');
        if (i > 0) fields[line.slice(0, i)] = line.slice(i + 1);
    }
    return fields;
}

class Pianobar extends EventEmitter {
    constructor({bin = 'pianobar', configDir, eventCommand, extraConfig = {}, log = console}) {
        super();
        this.bin = bin;
        this.configDir = configDir;
        this.eventCommand = eventCommand;
        this.extraConfig = extraConfig;
        this.log = log;
        this.child = null;
        this.buffer = '';
        this.lastList = [];
        this.prompts = [];      // expected questions and how to answer them
        this.captures = [];     // pending output captures (explain, upcoming)
        this.wantStation = null;
        this.stopping = false;
        this.restarts = [];
        this.state = {
            running: false,
            starting: false,
            paused: false,
            station: null,
            song: null,
            time: null,
            stations: [],
            error: null,
            message: null
        };
    }

    update(changes) {
        Object.assign(this.state, changes);
        this.emit('state', this.state);
    }

    get playing() {
        return this.state.running && !this.state.paused && !!this.state.song;
    }

    writeConfig({user, password, quality = 'high', stationId, gainMul, bufferSeconds, maxRetry, timeoutSeconds}) {
        fs.mkdirSync(this.configDir, {recursive: true});
        const lines = {
            user,
            password,
            audio_quality: quality,
            gain_mul: gainMul,
            buffer_seconds: bufferSeconds,
            max_retry: maxRetry,
            timeout: timeoutSeconds,
            history: HISTORY,
            event_command: this.eventCommand,
            format_time: '%e/%t',
            format_list_song: ['%i', '%a', '%t', '%d'].join(LIST_SEP),
            autostart_station: stationId || null
        };
        for (const [key, letter] of Object.entries(TAGS)) lines['format_msg_' + key] = tag(letter) + '%s';
        Object.assign(lines, this.extraConfig);
        const text = Object.entries(lines)
            .filter(([, v]) => v !== null && v !== undefined && v !== '')
            .map(([k, v]) => k + ' = ' + v).join('\n') + '\n';
        const file = path.join(this.configDir, 'config');
        fs.writeFileSync(file, text, {mode: 0o600});
    }

    start(config) {
        if (this.child) return;
        this.writeConfig(config);
        this.stopping = false;
        this.loginFailed = false;
        this.prompts = [];
        this.startedAt = new Date().toISOString();
        this.update({running: true, starting: true, paused: false, song: null, time: null, error: null, message: 'Starting...'});
        this.log.info('Starting pianobar');
        const child = spawn(this.bin, [], {
            cwd: process.env.HOME,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: process.env
        });
        this.child = child;
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => this.onOutput(chunk));
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => this.log.warn('pianobar: ' + chunk.trim()));
        child.stdin.on('error', () => {});
        child.on('error', (err) => this.log.error('pianobar failed to start: ' + err.message));
        child.on('exit', (code, signal) => this.onExit(child, code, signal));
    }

    onExit(child, code, signal) {
        if (this.child !== child) return;
        this.child = null;
        this.flushCaptures();
        const unexpected = !this.stopping;
        this.log.info('pianobar exited (' + (signal || code) + ')');
        this.update({
            running: false, starting: false, paused: false, song: null, time: null,
            message: null,
            error: unexpected ? (this.state.error || 'pianobar stopped unexpectedly') : null
        });
        this.emit('exit', {unexpected, loginFailed: this.loginFailed});
    }

    stop() {
        const child = this.child;
        if (!child) return Promise.resolve();
        this.stopping = true;
        return new Promise((resolve) => {
            const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
            child.once('exit', () => {
                clearTimeout(timer);
                resolve();
            });
            this.send('q');
            setTimeout(() => { if (this.child === child) child.kill('SIGTERM'); }, 2000);
        });
    }

    send(keys) {
        if (!this.child) return false;
        this.child.stdin.write(keys);
        return true;
    }

    // Send keys, expecting pianobar to ask a question that matches `question`; answer it with `answer`
    // (a string, or a function of the question and the list printed before it).
    ask(keys, question, answer) {
        if (!this.child) return false;
        this.prompts.push({question, answer, at: Date.now()});
        return this.send(keys);
    }

    pause() {
        if (!this.child) return;
        this.send('S');
        this.update({paused: true});
    }

    resume() {
        if (!this.child) return;
        this.send('P');
        this.update({paused: false});
    }

    togglePause() {
        if (this.state.paused) this.resume(); else this.pause();
    }

    next() {
        this.skipAt = Date.now(); // so songfinish can tell a skip from a song that played out
        this.send('n');
    }
    love() { this.send('+'); }
    ban() { this.send('-'); }
    tired() { this.send('t'); }
    bookmark(kind) { this.ask('b', /Bookmark/, kind === 'artist' ? 'a' : 's'); }
    createFromCurrent(kind) { this.ask('v', /Create station from/, kind === 'artist' ? 'a' : 's'); }

    // Thumbs up/down or tired on a song that already finished, through pianobar's history ("h").
    // Resolves false if pianobar doesn't remember the song (played before it started, or too long ago).
    rateFromHistory({artist, title}, action) {
        const key = {love: '+', ban: '-', tired: 't'}[action];
        if (!this.child || !key) return Promise.resolve(false);
        return new Promise((resolve) => {
            const what = {question: /What to do with this song/, answer: key, at: Date.now()};
            const select = {
                question: /Select song/,
                at: Date.now(),
                answer: (q, list) => {
                    const song = list.map(parseSongListItem).find((s) => s && s.artist === artist && s.title === title);
                    clearTimeout(timer);
                    if (!song) {
                        this.prompts = this.prompts.filter((p) => p !== what);
                        resolve(false);
                        return '\n'; // cancels
                    }
                    resolve(true);
                    return song.index + '\n';
                }
            };
            // No question comes when the history is empty ("No history yet.")
            const timer = setTimeout(() => {
                this.prompts = this.prompts.filter((p) => p !== select && p !== what);
                resolve(false);
            }, 5000);
            this.prompts.push(select, what);
            this.send('h');
        });
    }

    // Switch station by name, using pianobar's own station list
    selectStation(name) {
        if (!this.child) return false;
        return this.ask('s', /Select station/, (q, list) => {
            const match = list.map(parseStationListItem).find((s) => s && s.name === name);
            if (!match) {
                this.log.warn('Station not in pianobar\'s list: ' + name);
                return '\n';
            }
            return match.index + '\n';
        });
    }

    // Send keys and collect output until done(segment, collected) returns true (or a timeout)
    capture(keys, done, timeoutMs = 8000) {
        return new Promise((resolve) => {
            if (!this.child) return resolve(null);
            const entry = {done, collected: [], resolve};
            entry.timer = setTimeout(() => {
                this.captures = this.captures.filter((c) => c !== entry);
                resolve(entry.collected);
            }, timeoutMs);
            this.captures.push(entry);
            this.send(keys);
        });
    }

    flushCaptures() {
        for (const c of this.captures) {
            clearTimeout(c.timer);
            c.resolve(c.collected);
        }
        this.captures = [];
    }

    async explain() {
        const out = await this.capture('e', (seg) => (seg.type === 'I' && !seg.text.endsWith('...')) || seg.type === 'E' || /^Error/.test(seg.text));
        const hit = (out || []).find((seg) => (seg.type === 'I' && !seg.text.endsWith('...')) || seg.type === 'E' || /^Error/.test(seg.text));
        return hit ? hit.text : null;
    }

    async upcoming() {
        // The list has no end marker, so collect for a moment
        const out = await this.capture('u', (seg) => seg.type === 'I' && /No songs/.test(seg.text), 700);
        return (out || []).filter((seg) => seg.type === 'L').map((seg) => parseSongListItem(seg.text)).filter(Boolean);
    }

    onOutput(chunk) {
        this.buffer += chunk;
        const lines = this.buffer.split(/[\r\n]/);
        this.buffer = lines.pop();
        // A question has no newline after it: handle it while it waits for an answer
        if (TAG_SPLIT.test(this.buffer) && this.buffer.includes(tag(TAGS.question).trim())) {
            lines.push(this.buffer);
            this.buffer = '';
        }
        for (const line of lines) {
            for (const seg of parseLine(line)) this.onSegment(seg);
        }
    }

    onSegment(seg) {
        for (const c of [...this.captures]) {
            c.collected.push(seg);
            if (c.done(seg, c.collected)) {
                clearTimeout(c.timer);
                this.captures = this.captures.filter((x) => x !== c);
                c.resolve(c.collected);
            }
        }
        switch (seg.type) {
            case 'T': {
                const time = parseTime(seg.text);
                if (time) {
                    this.state.time = time;
                    this.emit('time', time);
                }
                return;
            }
            case 'L':
                this.lastList.push(seg.text);
                return;
            case 'Q':
                this.onQuestion(seg.text);
                this.lastList = [];
                return;
            case 'E':
                this.log.warn('pianobar: ' + seg.text);
                this.update({error: seg.text});
                return;
            case 'N':
                if (/^Error/.test(seg.text)) {
                    this.log.warn('pianobar: ' + seg.text);
                    if (this.state.message === 'Login...') this.loginFailed = true;
                    this.update({error: seg.text.replace(/^Error:\s*/, '')});
                }
                return;
            case 'I':
                this.update({message: seg.text});
                return;
            default:
                return;
        }
    }

    onQuestion(text) {
        const list = this.lastList;
        const i = this.prompts.findIndex((p) => p.question.test(text));
        let reply;
        if (i >= 0) {
            const prompt = this.prompts.splice(i, 1)[0];
            reply = typeof prompt.answer === 'function' ? prompt.answer(text, list) : prompt.answer;
        } else if (/Select station/.test(text)) {
            // Asked at startup when autostart_station is unset or gone: pick the wanted station or the first
            const stations = list.map(parseStationListItem).filter(Boolean);
            const pick = stations.find((s) => s.name === this.wantStation) || stations.find((s) => !s.isQuickMix) || stations[0];
            reply = pick ? pick.index + '\n' : '\n';
        } else {
            this.log.warn('pianobar asked an unexpected question: ' + text);
            reply = '\n';
        }
        this.send(reply);
    }

    // Called with pianobar's events (from eventcmd.sh)
    onEvent(name, fields) {
        const stations = [];
        const count = parseInt(fields.stationCount || '0', 10);
        for (let i = 0; i < count; i++) {
            if (fields['station' + i] !== undefined) stations.push(fields['station' + i]);
        }
        if (stations.length) this.state.stations = stations;

        switch (name) {
            case 'songstart': {
                const song = {
                    title: fields.title || '',
                    artist: fields.artist || '',
                    album: fields.album || '',
                    coverArt: fields.coverArt || '',
                    rating: parseInt(fields.rating || '0', 10),
                    detailUrl: fields.detailUrl || '',
                    duration: parseInt(fields.songDuration || '0', 10),
                    stationName: fields.songStationName || fields.stationName || ''
                };
                this.update({
                    starting: false, paused: false, song, station: fields.stationName || null,
                    time: {elapsed: 0, total: song.duration}, error: null, message: null
                });
                this.emit('song', song, fields);
                break;
            }
            case 'songlove':
            case 'songban':
            case 'songshelf':
                if (this.state.song && fields.title === this.state.song.title && fields.artist === this.state.song.artist) {
                    const rating = name === 'songlove' ? 1 : name === 'songban' ? 2 : 3;
                    this.update({song: Object.assign({}, this.state.song, {rating})});
                }
                this.emit('feedback', name, fields);
                break;
            case 'songfinish': {
                const played = parseInt(fields.songPlayed || '0', 10);
                const duration = parseInt(fields.songDuration || '0', 10);
                const skipped = !!this.skipAt && Date.now() - this.skipAt < 15000 && duration > 0 && played < duration - 2;
                this.skipAt = null;
                if (skipped) this.emit('skipped', {title: fields.title, artist: fields.artist, played});
                break;
            }
            case 'usergetstations':
            case 'stationcreate':
            case 'stationdelete':
            case 'stationrename':
                this.update({});
                this.emit('stations', name, fields);
                break;
            case 'userlogin':
                if (fields.pRet !== '1') {
                    this.loginFailed = true;
                    this.update({error: fields.pRetStr || 'Pandora login failed'});
                }
                break;
            default:
                break;
        }
        if (fields.pRet && fields.pRet !== '1' && name !== 'userlogin') {
            this.update({error: fields.pRetStr || ('pianobar ' + name + ' failed')});
        }
    }
}

module.exports = {Pianobar, parseLine, parseStationListItem, parseSongListItem, parseTime, parseEventFields, tag};
