'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {LogBuffer, CallStats, decodeThrottled, health, parseAplay} = require('../lib/diagnostics');

test('the log buffer keeps the last lines and counts problems, and still logs', () => {
    const printed = [];
    const buf = new LogBuffer(3);
    const log = buf.wrap({info: (...a) => printed.push(a.join(' ')), warn: () => {}, error: () => {}});
    log.info('one');
    log.warn('two', new Error('boom'));
    log.error('three');
    log.info('four');
    assert.deepStrictEqual(buf.lines.map((l) => [l.level, l.msg]), [['warn', 'two boom'], ['error', 'three'], ['info', 'four']]);
    assert.deepStrictEqual(buf.counts, {warn: 1, error: 1});
    assert.deepStrictEqual(printed, ['one', 'four']);
});

test('Pandora call stats: average of recent calls, last good answer and last error', () => {
    const s = new CallStats();
    s.record({method: 'a', ok: true, ms: 100});
    s.record({method: 'b', ok: false, ms: 300, error: 'Network error'});
    const j = s.toJSON();
    assert.strictEqual(j.calls, 2);
    assert.strictEqual(j.errors, 1);
    assert.strictEqual(j.avgMs, 200);
    assert.strictEqual(j.lastOk.method, 'a');
    assert.strictEqual(j.lastError.message, 'Network error');
});

test('Raspberry Pi power flags (vcgencmd get_throttled)', () => {
    assert.deepStrictEqual(decodeThrottled('0x0\n'), {raw: '0x0', now: [], sinceBoot: []});
    assert.deepStrictEqual(decodeThrottled('50005'), {raw: '0x50005', now: ['under-voltage', 'throttled'], sinceBoot: ['under-voltage', 'throttled']});
    assert.deepStrictEqual(decodeThrottled('0x50000').now, []);
    assert.strictEqual(decodeThrottled(null), null);
});

test('health reads what this machine has without throwing', async () => {
    const h = await health({dataDir: '/tmp'});
    assert.ok(h.uptime.app >= 0);
    assert.ok(h.memory.totalBytes > 0);
    assert.ok(h.disk === null || h.disk.totalBytes > 0);
});

test('parseAplay names the first card, or null when there is none', () => {
    const out = '**** List of PLAYBACK Hardware Devices ****\n' +
        'card 0: sndrpihifiberry [snd_rpi_hifiberry_dacplus], device 0: HiFiBerry DAC+ HiFi pcm512x-hifi-0 [HiFiBerry DAC+ HiFi pcm512x-hifi-0]\n' +
        '  Subdevices: 1/1\n  Subdevice #0: subdevice #0\n';
    assert.equal(parseAplay(out), 'HiFiBerry DAC+ HiFi pcm512x-hifi-0');
    assert.equal(parseAplay('aplay: device_list:274: no soundcards found...'), null);
    assert.equal(parseAplay(null), null);
});
