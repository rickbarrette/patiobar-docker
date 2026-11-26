'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {Admin, COOKIE} = require('../lib/admin');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pb-admin-'));
const req = ({cookie, auth, from = '172.18.0.3'} = {}) => ({
    socket: {remoteAddress: from},
    headers: cookie ? {cookie} : {},
    get: (h) => (h.toLowerCase() === 'authorization' ? auth : undefined)
});
const cookieOf = (setCookie) => setCookie.split(';')[0];
const quiet = {warn() {}};

test('no password: everything is unlocked', () => {
    const a = new Admin({dataDir: dir()});
    assert.strictEqual(a.required, false);
    assert.strictEqual(a.isUnlocked(req()), true);
    assert.strictEqual(a.login('anything'), null);
});

test('the right password gives a cookie that unlocks; a wrong one doesn\'t', () => {
    const a = new Admin({password: 'hunter2', dataDir: dir(), log: quiet});
    assert.strictEqual(a.isUnlocked(req()), false);
    assert.throws(() => a.assert(req()), (e) => e.status === 401 && e.locked);
    assert.throws(() => a.login('nope'), (e) => e.status === 401 && e.message === 'Wrong password');
    const set = a.login('hunter2');
    assert.match(set, new RegExp('^' + COOKIE + '=\\d+\\..+; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000$'));
    assert.strictEqual(a.isUnlocked(req({cookie: 'other=1; ' + cookieOf(set)})), true);
    assert.strictEqual(a.isUnlocked(req({cookie: cookieOf(set).replace(/.$/, 'x')})), false); // tampered
    assert.strictEqual(a.isUnlocked(req({cookie: COOKIE + '=123.abc'})), false);
});

test('changing the password logs everyone out; restarting doesn\'t', () => {
    const d = dir();
    const cookie = cookieOf(new Admin({password: 'one', dataDir: d, log: quiet}).login('one'));
    assert.strictEqual(new Admin({password: 'one', dataDir: d, log: quiet}).isUnlocked(req({cookie})), true);
    assert.strictEqual(new Admin({password: 'two', dataDir: d, log: quiet}).isUnlocked(req({cookie})), false);
});

test('cookies expire after a year', () => {
    let t = Date.UTC(2026, 0, 1);
    const a = new Admin({password: 'pw', dataDir: dir(), now: () => t, log: quiet});
    const cookie = cookieOf(a.login('pw'));
    t += 364 * 86400000;
    assert.strictEqual(a.isUnlocked(req({cookie})), true);
    t += 2 * 86400000;
    assert.strictEqual(a.isUnlocked(req({cookie})), false);
});

test('five wrong tries make you wait 30 seconds', () => {
    let t = 1000000;
    const a = new Admin({password: 'pw', dataDir: dir(), now: () => t, log: quiet});
    for (let i = 0; i < 5; i++) assert.throws(() => a.login('bad'), (e) => e.status === 401);
    assert.throws(() => a.login('pw'), (e) => e.status === 429 && /Wait 30 seconds/.test(e.message));
    t += 31000;
    assert.ok(a.login('pw'));
    assert.throws(() => a.login('bad'), (e) => e.status === 401); // counter reset by the success
});

test('the container itself and the webhook token get through without a cookie', () => {
    const a = new Admin({password: 'pw', token: 'tok', dataDir: dir(), log: quiet});
    assert.strictEqual(a.isUnlocked(req({from: '127.0.0.1'})), true);
    assert.strictEqual(a.isUnlocked(req({from: '::ffff:127.0.0.1'})), true);
    assert.strictEqual(a.isUnlocked(req({auth: 'Bearer tok'})), true);
    assert.strictEqual(a.isUnlocked(req({auth: 'Bearer nope'})), false);
    assert.strictEqual(new Admin({password: 'pw', dataDir: dir(), log: quiet}).isUnlocked(req({auth: 'Bearer '})), false);
});
