'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {Sounds, parseWav, isMp3} = require('../lib/sounds');

const quiet = {info() {}, warn() {}, error() {}};
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sounds-test-'));

// A silent PCM WAV of the given length
function wav({seconds = 1, rate = 8000, channels = 1, bits = 16, format = 1} = {}) {
    const byteRate = rate * channels * bits / 8;
    const data = Buffer.alloc(Math.round(seconds * byteRate));
    const head = Buffer.alloc(44);
    head.write('RIFF', 0, 'latin1');
    head.writeUInt32LE(36 + data.length, 4);
    head.write('WAVE', 8, 'latin1');
    head.write('fmt ', 12, 'latin1');
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(format, 20);
    head.writeUInt16LE(channels, 22);
    head.writeUInt32LE(rate, 24);
    head.writeUInt32LE(byteRate, 28);
    head.writeUInt16LE(channels * bits / 8, 32);
    head.writeUInt16LE(bits, 34);
    head.write('data', 36, 'latin1');
    head.writeUInt32LE(data.length, 40);
    return Buffer.concat([head, data]);
}

function sounds(d = dir(), run = async () => { throw new Error('no mpg123 here'); }) {
    return new Sounds({dataDir: d, builtInWhistle: '/built-in/whistle.wav', run, log: quiet});
}

test('parseWav reads the length and format', () => {
    const info = parseWav(wav({seconds: 2.5, rate: 8000, channels: 2}));
    assert.strictEqual(info.seconds, 2.5);
    assert.strictEqual(info.channels, 2);
    assert.strictEqual(info.bits, 16);
});

test('parseWav refuses what aplay cannot play', () => {
    assert.throws(() => parseWav(Buffer.from('not a sound at all')), /Not a WAV/);
    assert.throws(() => parseWav(wav({format: 2})), /compressed/);
    assert.throws(() => parseWav(wav({channels: 6})), /mono or stereo/);
    assert.throws(() => parseWav(wav().subarray(0, 30)), /incomplete/);
});

test('isMp3 spots ID3 tags and bare MP3 frames', () => {
    assert.ok(isMp3(Buffer.from('ID3\u0004\u0000')));
    assert.ok(isMp3(Buffer.from([0xff, 0xfb, 0x90, 0x00])));
    assert.ok(!isMp3(wav()));
});

test('the built-in whistle plays until a sound is uploaded, and again after removing it', async () => {
    const s = sounds();
    assert.strictEqual(s.whistleFile(), '/built-in/whistle.wav');
    assert.strictEqual(s.whistleInfo().custom, false);

    const info = await s.saveWhistle(wav({seconds: 3}), 'Mill whistle.wav');
    assert.deepStrictEqual([info.custom, info.name, info.seconds], [true, 'Mill whistle.wav', 3]);
    assert.notStrictEqual(s.whistleFile(), '/built-in/whistle.wav');
    assert.ok(fs.readFileSync(s.whistleFile()).equals(wav({seconds: 3})));

    assert.strictEqual(s.removeWhistle().custom, false);
    assert.strictEqual(s.whistleFile(), '/built-in/whistle.wav');
});

test('uploads that are too long, too short, empty or not sound are refused with a 400', async () => {
    const s = sounds();
    const refused = async (buf, re) => {
        await assert.rejects(s.saveWhistle(buf, 'x'), (err) => err.status === 400 && re.test(err.message));
    };
    await refused(wav({seconds: 31}), /30 seconds/);
    await refused(wav({seconds: 0.1}), /too short/);
    await refused(Buffer.alloc(0), /empty/);
    await refused(Buffer.from('%PDF-1.7 not a sound'), /WAV or MP3/);
    assert.strictEqual(s.whistleInfo().custom, false);
});

test('MP3 uploads are converted to WAV with mpg123', async () => {
    const calls = [];
    const s = sounds(dir(), async (cmd, args) => {
        calls.push(cmd);
        fs.writeFileSync(args[args.indexOf('-w') + 1], wav({seconds: 2}));
    });
    const info = await s.saveWhistle(Buffer.from('ID3\u0004\u0000 fake mp3'), 'steam.mp3');
    assert.deepStrictEqual(calls, ['mpg123']);
    assert.deepStrictEqual([info.custom, info.seconds], [true, 2]);
});

test('an MP3 that mpg123 cannot read is refused with a 400', async () => {
    const s = sounds();
    await assert.rejects(s.saveWhistle(Buffer.from('ID3 broken'), 'bad.mp3'), (err) => err.status === 400 && /MP3/.test(err.message));
});
