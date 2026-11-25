'use strict';
// The sound card: hardware volume (amixer), playing files (aplay) and speech (piper).

const {execFile, spawn} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function run(cmd, args, {input, timeout = 60000} = {}) {
    return new Promise((resolve, reject) => {
        const child = execFile(cmd, args, {timeout, maxBuffer: 1024 * 1024}, (err, stdout, stderr) => {
            if (err) {
                err.message = cmd + ': ' + ((stderr || '').trim() || err.message);
                return reject(err);
            }
            resolve(stdout);
        });
        if (input !== undefined) {
            child.stdin.end(input);
        }
    });
}

class Audio {
    constructor({mixer = 'Digital', piper = '/opt/piper/piper', voice = '/opt/piper/voice.onnx', log = console} = {}) {
        this.mixer = mixer;
        this.piper = piper;
        this.voice = voice;
        this.log = log;
    }

    // Volume in percent on the scale people hear (amixer -M)
    async getVolume() {
        const out = await run('amixer', ['-M', 'sget', this.mixer]);
        const m = out.match(/\[(\d+)%\]/);
        if (!m) throw new Error('No volume on mixer control ' + this.mixer);
        return parseInt(m[1], 10);
    }

    async setVolume(percent) {
        const value = Math.max(0, Math.min(100, Math.round(percent)));
        await run('amixer', ['-q', '-M', 'sset', this.mixer, value + '%']);
        return value;
    }

    play(file) {
        return run('aplay', ['-q', file], {timeout: 10 * 60 * 1000});
    }

    get canSpeak() {
        return fs.existsSync(this.piper) && fs.existsSync(this.voice);
    }

    // Text to a WAV file; the caller deletes it
    async synthesize(text) {
        if (!this.canSpeak) throw new Error('Text-to-speech (piper) is not installed');
        const file = path.join(os.tmpdir(), 'announce-' + process.pid + '-' + Date.now() + '.wav');
        await run(this.piper, ['--model', this.voice, '--output_file', file, '--quiet'], {input: text, timeout: 120000});
        return file;
    }
}

module.exports = {Audio, run};
