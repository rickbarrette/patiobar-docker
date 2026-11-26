'use strict';
// The whistle sound: the built-in one, or one uploaded in the web remote and kept in the data volume.
// Uploads can be WAV or MP3; MP3s are converted to WAV once (mpg123), so playback is always aplay.

const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_SECONDS = 30;
const MIN_SECONDS = 0.2;
const PCM = 1;
const FLOAT = 3;
const EXTENSIBLE = 0xfffe;

function badSound(message) {
    const err = new Error(message);
    err.status = 400;
    return err;
}

// What aplay needs to know about a WAV file, or an error saying why it can't be played
function parseWav(buf) {
    if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') {
        throw badSound('Not a WAV file');
    }
    let fmt = null;
    let dataBytes = null;
    for (let at = 12; at + 8 <= buf.length;) {
        const id = buf.toString('latin1', at, at + 4);
        const size = buf.readUInt32LE(at + 4);
        if (id === 'fmt ' && at + 24 <= buf.length) {
            fmt = {
                format: buf.readUInt16LE(at + 8),
                channels: buf.readUInt16LE(at + 10),
                rate: buf.readUInt32LE(at + 12),
                byteRate: buf.readUInt32LE(at + 16),
                bits: buf.readUInt16LE(at + 22)
            };
        } else if (id === 'data') {
            dataBytes = Math.min(size, buf.length - at - 8);
            break;
        }
        at += 8 + size + (size % 2);
    }
    if (!fmt || dataBytes === null) throw badSound('That WAV file is incomplete');
    if (![PCM, FLOAT, EXTENSIBLE].includes(fmt.format)) {
        throw badSound('That WAV file is compressed; save it as plain (PCM) WAV or MP3');
    }
    if (fmt.channels < 1 || fmt.channels > 2) throw badSound('Use a mono or stereo sound');
    if (![8, 16, 24, 32].includes(fmt.bits) || !fmt.rate || !fmt.byteRate) throw badSound('That WAV file is not supported');
    return {channels: fmt.channels, rate: fmt.rate, bits: fmt.bits, seconds: dataBytes / fmt.byteRate};
}

function isMp3(buf) {
    if (buf.length < 3) return false;
    if (buf.toString('latin1', 0, 3) === 'ID3') return true;
    return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

class Sounds {
    constructor({dataDir, builtInWhistle, run, log = console}) {
        this.builtInWhistle = builtInWhistle;
        this.customFile = path.join(dataDir, 'whistle-custom.wav');
        this.metaFile = path.join(dataDir, 'whistle-custom.json');
        this.run = run;
        this.log = log;
    }

    get hasCustomWhistle() {
        return fs.existsSync(this.customFile);
    }

    // The file the whistle plays
    whistleFile() {
        return this.hasCustomWhistle ? this.customFile : this.builtInWhistle;
    }

    whistleInfo() {
        if (!this.hasCustomWhistle) return {custom: false, name: null, seconds: null, uploadedAt: null};
        let meta = {};
        try {
            meta = JSON.parse(fs.readFileSync(this.metaFile, 'utf8'));
        } catch (e) { /* the sound still plays without its name */ }
        return {custom: true, name: meta.name || 'Uploaded sound', seconds: meta.seconds || null, uploadedAt: meta.uploadedAt || null};
    }

    // Checks and stores an uploaded sound; returns whistleInfo()
    async saveWhistle(buf, name) {
        if (!buf || !buf.length) throw badSound('The file is empty');
        if (buf.length > MAX_BYTES) throw badSound('Keep it under 10 MB');
        let wav = buf;
        if (!buf.toString('latin1', 0, 4).startsWith('RIFF')) {
            if (!isMp3(buf)) throw badSound('Use a WAV or MP3 file');
            wav = await this.mp3ToWav(buf);
        }
        const info = parseWav(wav);
        if (info.seconds < MIN_SECONDS) throw badSound('That sound is too short');
        if (info.seconds > MAX_SECONDS) throw badSound('Keep it under ' + MAX_SECONDS + ' seconds (the music pauses while it plays)');
        const cleanName = String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 100) || 'Uploaded sound';
        const meta = {name: cleanName, seconds: Math.round(info.seconds * 10) / 10, uploadedAt: new Date().toISOString()};
        fs.writeFileSync(this.customFile + '.tmp', wav);
        fs.renameSync(this.customFile + '.tmp', this.customFile);
        fs.writeFileSync(this.metaFile, JSON.stringify(meta, null, 2));
        this.log.info('Whistle: custom sound "' + cleanName + '" (' + meta.seconds + ' s)');
        return this.whistleInfo();
    }

    removeWhistle() {
        for (const file of [this.customFile, this.metaFile]) fs.rmSync(file, {force: true});
        this.log.info('Whistle: back to the built-in sound');
        return this.whistleInfo();
    }

    async mp3ToWav(buf) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-'));
        try {
            const mp3 = path.join(dir, 'in.mp3');
            const wav = path.join(dir, 'out.wav');
            fs.writeFileSync(mp3, buf);
            try {
                await this.run('mpg123', ['-q', '-w', wav, mp3], {timeout: 60000});
            } catch (err) {
                throw badSound('Could not read that MP3 file');
            }
            if (!fs.existsSync(wav)) throw badSound('Could not read that MP3 file');
            return fs.readFileSync(wav);
        } finally {
            fs.rmSync(dir, {recursive: true, force: true});
        }
    }
}

module.exports = {Sounds, parseWav, isMp3, MAX_BYTES, MAX_SECONDS};
