'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {FileLog, memInfo} = require('../lib/filelog');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'filelog-'));

test('writes nothing until enabled, then logs with a start line and a pulse', () => {
    const dir = path.join(tmp(), 'logs');
    const f = new FileLog({dir});
    const seen = [];
    const log = f.wrap({info: (m) => seen.push(m), warn: (m) => seen.push(m), error: (m) => seen.push(m)});
    log.info('before');
    assert.ok(!fs.existsSync(f.file));
    f.enable();
    log.warn('something odd');
    log.error(new Error('boom'));
    f.disable();
    log.info('after');
    const text = fs.readFileSync(f.file, 'utf8');
    assert.match(text, /log file started/);
    assert.match(text, /INFO  pulse: mem /);
    assert.match(text, /WARN  something odd/);
    assert.match(text, /ERROR Error: boom/);
    assert.match(text, /log file stopped/);
    assert.doesNotMatch(text, /before|after/);
    assert.deepStrictEqual(seen, ['before', 'something odd', seen[2], 'after']); // console still gets everything
});

test('rolls over when full and keeps a limited number of old files', () => {
    const dir = tmp();
    const f = new FileLog({dir, maxBytes: 400, keep: 2});
    f.enable();
    for (let i = 0; i < 40; i++) f.write('info', ['line ' + i + ' ' + 'x'.repeat(40)]);
    const files = f.files().map((p) => path.basename(p));
    assert.deepStrictEqual(files, ['patiobar.log.2', 'patiobar.log.1', 'patiobar.log']);
    for (const p of f.files()) assert.ok(fs.statSync(p).size <= 400);
    assert.match(fs.readFileSync(f.file, 'utf8'), /line 39/);
    f.clear();
    assert.deepStrictEqual(f.files().map((p) => path.basename(p)), ['patiobar.log']); // still on, fresh file
    f.disable();
});

test('memInfo reads available memory and swap', () => {
    const m = memInfo('MemTotal:  944000 kB\nMemFree: 50000 kB\nMemAvailable:  204800 kB\nSwapTotal: 102400 kB\nSwapFree: 51200 kB\n');
    assert.deepStrictEqual(m, {totalMb: 922, availableMb: 200, swapUsedMb: 50});
});
