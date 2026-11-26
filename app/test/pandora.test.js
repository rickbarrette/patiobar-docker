'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {Pandora, encrypt, decrypt, sharedStationId} = require('../lib/pandora');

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

test('shared station links: the URL, "sh" ids and bare numbers', () => {
    assert.strictEqual(sharedStationId('https://www.pandora.com/station/play/4140887226046488946'), '4140887226046488946');
    assert.strictEqual(sharedStationId('https://www.pandora.com/station/play/4140887226046488946?shared=1'), '4140887226046488946');
    assert.strictEqual(sharedStationId('sh4140887226046488946'), '4140887226046488946');
    assert.strictEqual(sharedStationId(' 4140887226046488946 '), '4140887226046488946');
    assert.strictEqual(sharedStationId('https://www.pandora.com/artist/zz-top'), null);
    assert.strictEqual(sharedStationId('12345'), null);
});

test('explicit filter: reads the setting and changes it with the account login', async () => {
    const calls = [];
    const sync = encrypt('abcd1700000000', 'R=U!LH$O2B#');
    let explicit = false;
    const p = new Pandora({
        username: 'u@example.com', password: 'pw',
        fetchImpl: fakeFetch({
            'auth.partnerLogin': () => ({stat: 'ok', result: {partnerId: '1', partnerAuthToken: 'pt', syncTime: sync}}),
            'auth.userLogin': () => ({stat: 'ok', result: {userAuthToken: 'ut', userId: '9'}}),
            'user.getSettings': () => ({stat: 'ok', result: {isExplicitContentFilterEnabled: explicit}}),
            'user.changeSettings': () => { explicit = true; return {stat: 'ok', result: {}}; }
        }, calls)
    });
    assert.deepStrictEqual(await p.getSettings(), {explicitFilter: false});
    assert.deepStrictEqual(await p.setExplicitFilter(true), {explicitFilter: true});
    const change = calls.find((c) => c.method === 'user.changeSettings');
    const body = JSON.parse(decrypt(change.body, '6#26FRL$ZWD').toString().replace(/\0+$/, ''));
    assert.strictEqual(body.currentUsername, 'u@example.com');
    assert.strictEqual(body.currentPassword, 'pw');
    assert.strictEqual(body.isExplicitContentFilterEnabled, true);
});

test('station modes: reads and sets them with pianobar\'s calls', async () => {
    const calls = [];
    const sync = encrypt('abcd1700000000', 'R=U!LH$O2B#');
    let current = 0;
    const modes = () => ({stat: 'ok', result: {currentModeId: current, availableModes: [
        {modeId: 0, modeName: 'My Station', modeDescription: 'Yours'},
        {modeId: 5, modeName: 'Artist Only', modeDescription: 'One artist', isTakeoverMode: true}]}});
    const p = new Pandora({
        username: 'u', password: 'p',
        fetchImpl: fakeFetch({
            'auth.partnerLogin': () => ({stat: 'ok', result: {partnerId: '1', partnerAuthToken: 'pt', syncTime: sync}}),
            'auth.userLogin': () => ({stat: 'ok', result: {userAuthToken: 'ut', userId: '9'}}),
            'interactiveradio.v1.getAvailableModesSimple': modes,
            'interactiveradio.v1.setAndGetAvailableModes': () => { current = 5; return modes(); },
            'station.transformSharedStation': () => ({stat: 'ok', result: {stationId: '22', stationToken: 't22', stationName: 'Mine'}})
        }, calls)
    });
    const got = await p.stationModes('123');
    assert.deepStrictEqual(got.modes.map((m) => [m.id, m.name, m.active, m.takeover]), [[0, 'My Station', true, false], [5, 'Artist Only', false, true]]);
    const set = await p.setStationMode('123', '5');
    assert.strictEqual(set.modes.find((m) => m.active).name, 'Artist Only');
    const body = (method) => JSON.parse(decrypt(calls.find((c) => c.method === method).body, '6#26FRL$ZWD').toString().replace(/\0+$/, ''));
    assert.strictEqual(body('interactiveradio.v1.setAndGetAvailableModes').stationId, '123');
    assert.strictEqual(body('interactiveradio.v1.setAndGetAvailableModes').modeId, 5);
    assert.deepStrictEqual(await p.transformShared('t1'), {id: '22', token: 't22', name: 'Mine'});
});
