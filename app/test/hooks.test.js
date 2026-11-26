'use strict';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const {hooksRouter} = require('../lib/hooks');

function fakeRadio(token = '', noiseLocked = false) {
    const calls = [];
    const s = {running: false, paused: false, station: null, song: null, volume: 50, announcing: null};
    const deps = {
        token,
        noiseLocked,
        state: () => s,
        musicOn: () => { calls.push('on'); s.running = true; s.paused = false; },
        musicOff: () => { calls.push('off'); s.running = false; },
        pause: () => { calls.push('pause'); s.paused = true; },
        resume: () => { calls.push('resume'); s.paused = false; },
        next: () => calls.push('next'),
        setVolume: (v) => { calls.push('volume ' + v); s.volume = v; return v; },
        playStation: (name) => {
            if (name === 'Nope') { const e = new Error('No station'); e.status = 404; throw e; }
            calls.push('station ' + name); s.running = true; s.station = {name};
        },
        whistle: async () => calls.push('whistle'),
        announce: async (text, opts) => calls.push('say ' + text + ' ' + JSON.stringify(opts)),
        log: {info() {}, warn() {}, error() {}}
    };
    const app = express();
    app.use('/hook', hooksRouter(deps));
    return {app, calls, s};
}

async function withServer(app, fn) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
        await fn((path, opts = {}) => fetch(base + path, opts));
    } finally {
        server.close();
    }
}

const post = (body, type = 'text/plain', headers = {}) => ({method: 'POST', body, headers: {'content-type': type, ...headers}});
const tick = () => new Promise((r) => setImmediate(r));

test('RESTful-switch style ON/OFF', async () => {
    const {app, calls} = fakeRadio();
    await withServer(app, async (req) => {
        assert.strictEqual(await (await req('/hook/music')).text(), 'OFF');
        let r = await req('/hook/music', post('ON'));
        assert.strictEqual(r.status, 200);
        assert.strictEqual((await r.json()).music, 'ON');
        assert.strictEqual(await (await req('/hook/music')).text(), 'ON');
        await req('/hook/music', post('{"state":"off"}', 'application/json'));
        assert.strictEqual(await (await req('/hook/music')).text(), 'OFF');
        await req('/hook/music', post('TOGGLE', 'application/x-www-form-urlencoded')); // curl -d
        r = await req('/hook/music', post('maybe'));
        assert.strictEqual(r.status, 400);
        // Home Assistant's RESTful switch sends its body with no Content-Type at all
        r = await req('/hook/music', {method: 'POST', body: new TextEncoder().encode('OFF')});
        assert.strictEqual(r.status, 200);
        assert.strictEqual((await r.json()).music, 'OFF');
    });
    assert.deepStrictEqual(calls, ['on', 'off', 'on', 'off']);
});

test('paused counts as off, and toggle starts it again', async () => {
    const {app, calls, s} = fakeRadio();
    await withServer(app, async (req) => {
        await req('/hook/music-on', post(''));
        await req('/hook/pause', post(''));
        assert.strictEqual(s.paused, true);
        assert.strictEqual(await (await req('/hook/music')).text(), 'OFF');
        const st = await (await req('/hook/state')).json();
        assert.strictEqual(st.state, 'paused');
        await req('/hook/toggle', post(''));
        assert.strictEqual(await (await req('/hook/music')).text(), 'ON');
    });
    assert.deepStrictEqual(calls, ['on', 'pause', 'on']);
});

test('stations, volume and next take text, JSON, form or query input', async () => {
    const {app, calls} = fakeRadio();
    await withServer(app, async (req) => {
        assert.strictEqual((await req('/hook/next', post(''))).status, 409); // radio off
        await req('/hook/music-on?station=Shop%20Rock', post(''));
        await req('/hook/station', post('Classic Country'));
        await req('/hook/volume', post('{"volume": 70}', 'application/json'));
        await req('/hook/volume', post('volume=40', 'application/x-www-form-urlencoded'));
        assert.strictEqual((await req('/hook/volume', post('loud'))).status, 400);
        assert.strictEqual((await req('/hook/station', post('Nope'))).status, 404);
        assert.strictEqual((await req('/hook/station', post(''))).status, 400);
        assert.strictEqual((await req('/hook/explode', post(''))).status, 404);
        await req('/hook/next', post(''));
    });
    assert.deepStrictEqual(calls, ['station Shop Rock', 'station Classic Country', 'volume 70', 'volume 40', 'next']);
});

test('announcements and the whistle answer right away', async () => {
    const {app, calls} = fakeRadio();
    await withServer(app, async (req) => {
        let r = await req('/hook/announce', post('Lunch is here'));
        assert.strictEqual(r.status, 202);
        r = await req('/hook/announce', post('{"text":"Truck is ready","chime":false,"volume":60}', 'application/json'));
        assert.strictEqual(r.status, 202);
        assert.strictEqual((await req('/hook/announce', post(''))).status, 400);
        assert.strictEqual((await req('/hook/whistle', post(''))).status, 202);
        await tick();
    });
    assert.deepStrictEqual(calls, [
        'say Lunch is here {}',
        'say Truck is ready {"chime":false,"volume":60}',
        'whistle'
    ]);
});

test('token is required when set, in any of the three places', async () => {
    const {app, calls} = fakeRadio('s3cret');
    await withServer(app, async (req) => {
        assert.strictEqual((await req('/hook/music')).status, 401);
        assert.strictEqual((await req('/hook/music-on', post('', 'text/plain', {authorization: 'Bearer nope'}))).status, 401);
        assert.strictEqual((await req('/hook/music-on', post('', 'text/plain', {authorization: 'Bearer s3cret'}))).status, 200);
        assert.strictEqual((await req('/hook/music-off', post('', 'text/plain', {'x-patiobar-token': 's3cret'}))).status, 200);
        assert.strictEqual(await (await req('/hook/music?token=s3cret')).text(), 'OFF');
    });
    assert.deepStrictEqual(calls, ['on', 'off']);
});

test('with an admin password but no token, the whistle and announcements are refused', async () => {
    const {app, calls} = fakeRadio('', true);
    await withServer(app, async (req) => {
        assert.strictEqual((await req('/hook/whistle', post(''))).status, 403);
        assert.strictEqual((await req('/hook/announce', post('Hi'))).status, 403);
        assert.strictEqual((await req('/hook/music', post('ON'))).status, 200);
        await tick();
    });
    assert.deepStrictEqual(calls, ['on']);
});
