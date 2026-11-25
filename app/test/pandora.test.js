'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {Pandora, encrypt, decrypt} = require('../lib/pandora');

test('blowfish round trip pads with zeros to 8 bytes', () => {
    const hex = encrypt('{"a":1}', 'key');
    assert.strictEqual(hex.length, 16);
    assert.strictEqual(decrypt(hex, 'key').toString().replace(/\0+$/, ''), '{"a":1}');
});

function fakeFetch(handlers, calls) {
    return async (url, opts) => {
        const method = new URL(url).searchParams.get('method');
        calls.push({method, url, body: opts.body});
        const result = handlers[method](opts.body);
        return {ok: true, json: async () => result};
    };
}

test('logs in, decrypts syncTime and signs calls', async () => {
    const calls = [];
    const sync = encrypt('abcd1700000000', 'R=U!LH$O2B#');
    let now = 5000;
    const p = new Pandora({
        username: 'u', password: 'p', now: () => now,
        fetchImpl: fakeFetch({
            'auth.partnerLogin': () => ({stat: 'ok', result: {partnerId: '1', partnerAuthToken: 'pt', syncTime: sync}}),
            'auth.userLogin': () => ({stat: 'ok', result: {userAuthToken: 'ut', userId: '9'}}),
            'user.getStationList': () => ({stat: 'ok', result: {stations: [{stationId: '1', stationToken: 't1', stationName: 'Rock'}]}})
        }, calls)
    });
    now = 7000;
    const stations = await p.stations();
    assert.deepStrictEqual(stations.map((s) => s.name), ['Rock']);
    assert.strictEqual(p.session.syncTime, 1700000000);
    const last = calls[calls.length - 1];
    assert.match(last.url, /auth_token=ut/);
    assert.match(last.url, /user_id=9/);
    const body = JSON.parse(decrypt(last.body, '6#26FRL$ZWD').toString().replace(/\0+$/, ''));
    assert.strictEqual(body.userAuthToken, 'ut');
    assert.strictEqual(body.syncTime, 1700000000); // 2 s elapsed since sync, but logged in at 7000
});

test('maps wrong password to a readable error', async () => {
    const p = new Pandora({
        username: 'u', password: 'p',
        fetchImpl: fakeFetch({
            'auth.partnerLogin': () => ({stat: 'ok', result: {partnerId: '1', partnerAuthToken: 'pt', syncTime: encrypt('abcd1', 'R=U!LH$O2B#')}}),
            'auth.userLogin': () => ({stat: 'fail', code: 1002, message: 'INVALID_LOGIN'})
        }, [])
    });
    await assert.rejects(p.stations(), /Wrong Pandora email or password/);
});

test('logs in again when the session expires', async () => {
    let lists = 0;
    let logins = 0;
    const p = new Pandora({
        username: 'u', password: 'p',
        fetchImpl: fakeFetch({
            'auth.partnerLogin': () => ({stat: 'ok', result: {partnerId: '1', partnerAuthToken: 'pt', syncTime: encrypt('abcd1', 'R=U!LH$O2B#')}}),
            'auth.userLogin': () => { logins++; return {stat: 'ok', result: {userAuthToken: 'ut' + logins, userId: '9'}}; },
            'user.getStationList': () => (++lists === 1 ? {stat: 'fail', code: 1001} : {stat: 'ok', result: {stations: []}})
        }, [])
    });
    assert.deepStrictEqual(await p.stations(), []);
    assert.strictEqual(logins, 2);
});
