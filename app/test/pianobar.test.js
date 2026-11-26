'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {Pianobar, parseLine, parseStationListItem, parseSongListItem, parseTime, parseEventFields, tag} = require('../lib/pianobar');
const {Announcer} = require('../lib/announcer');

const quiet = {info() {}, warn() {}, error() {}};

test('splits tagged output, including several messages on one line', () => {
    assert.deepStrictEqual(parseLine('\x1b[2K' + tag('I') + 'Login... ' + tag('N') + 'Ok.'),
        [{type: 'I', text: 'Login...'}, {type: 'N', text: 'Ok.'}]);
    assert.deepStrictEqual(parseLine('no tags here'), []);
});

test('parses station lists, song lists, times and events', () => {
    assert.deepStrictEqual(parseStationListItem(' 2) q   Shop Rock Radio'), {index: 2, name: 'Shop Rock Radio', isQuickMix: false});
    assert.deepStrictEqual(parseStationListItem(' 1)  Q  QuickMix'), {index: 1, name: 'QuickMix', isQuickMix: true});
    assert.deepStrictEqual(parseSongListItem(' 0|~|AC/DC|~|Rock & Roll #1|~|03:20'), {index: 0, artist: 'AC/DC', title: 'Rock & Roll #1', duration: '03:20'});
    assert.deepStrictEqual(parseTime('01:02/03:45'), {elapsed: 62, total: 225});
    assert.deepStrictEqual(parseEventFields('title=a=b\nartist=X\n'), {title: 'a=b', artist: 'X'});
});

function fakeChild(pb) {
    const sent = [];
    pb.child = {stdin: {write: (k) => sent.push(k)}};
    pb.state.running = true;
    return sent;
}

test('answers "Select station" with the index of the wanted station', () => {
    const pb = new Pianobar({configDir: '/tmp', log: quiet});
    const sent = fakeChild(pb);
    pb.selectStation('Southern Rock Radio');
    pb.onOutput([' 0)     Outlaw Country Radio', ' 1)  Q  QuickMix', ' 2) q   Southern Rock Radio']
        .map((s) => tag('L') + s).join('\n') + '\n' + tag('Q') + 'Select station: ');
    assert.deepStrictEqual(sent, ['s', '2\n']);
});

test('at startup without a station it picks the first non-QuickMix one', () => {
    const pb = new Pianobar({configDir: '/tmp', log: quiet});
    const sent = fakeChild(pb);
    pb.onOutput(tag('L') + ' 0)  Q  QuickMix\n' + tag('L') + ' 1)     Rock\n' + tag('Q') + 'Select station: ');
    assert.deepStrictEqual(sent, ['1\n']);
});

test('explain captures the explanation line', async () => {
    const pb = new Pianobar({configDir: '/tmp', log: quiet});
    fakeChild(pb);
    const p = pb.explain();
    pb.onOutput(tag('I') + 'Receiving explanation... ' + tag('N') + 'Ok.\n' + tag('I') + "We're playing this track because it rocks.\n");
    assert.strictEqual(await p, "We're playing this track because it rocks.");
});

test('songstart and love events update the song', () => {
    const pb = new Pianobar({configDir: '/tmp', log: quiet});
    fakeChild(pb);
    pb.onEvent('songstart', {title: 'T', artist: 'A', album: 'L', stationName: 'S', songDuration: '200', stationCount: '2', station0: 'S', station1: 'Z'});
    assert.strictEqual(pb.state.song.title, 'T');
    assert.deepStrictEqual(pb.state.stations, ['S', 'Z']);
    assert.ok(pb.playing);
    pb.onEvent('songlove', {title: 'T', artist: 'A'});
    assert.strictEqual(pb.state.song.rating, 1);
});

test('a failed login is noted so pianobar is not restarted in a loop', () => {
    const pb = new Pianobar({configDir: '/tmp', log: quiet});
    fakeChild(pb);
    pb.onOutput(tag('I') + 'Login... ' + tag('N') + 'Error: Wrong email address or password.\n');
    assert.ok(pb.loginFailed);
    assert.strictEqual(pb.state.error, 'Wrong email address or password.');
});

test('the announcer pauses, raises the volume, then restores both', async () => {
    const calls = [];
    const audio = {
        vol: 40,
        getVolume: async () => audio.vol,
        setVolume: async (v) => { calls.push('vol ' + v); audio.vol = v; },
        play: async (f) => { calls.push('play ' + f); },
        synthesize: async (t) => '/tmp/' + t
    };
    const pianobar = {playing: true, pause: () => calls.push('pause'), resume: () => calls.push('resume')};
    const a = new Announcer({audio, pianobar, log: quiet, pauseDelayMs: 0});
    await a.interrupt('Test', [{file: 'chime'}, {say: 'hi'}], 90);
    assert.deepStrictEqual(calls, ['pause', 'vol 90', 'play chime', 'play /tmp/hi', 'vol 40', 'resume']);
});

test('the announcer restores even when playback fails, and runs jobs one at a time', async () => {
    const calls = [];
    const audio = {
        getVolume: async () => 50,
        setVolume: async (v) => { calls.push('vol ' + v); },
        play: async (f) => { calls.push('play ' + f); if (f === 'bad') throw new Error('no card'); },
        synthesize: async () => ''
    };
    const pianobar = {playing: false, pause() {}, resume() {}};
    const a = new Announcer({audio, pianobar, log: quiet, pauseDelayMs: 0});
    const first = a.interrupt('A', [{file: 'bad'}], 80);
    const second = a.interrupt('B', [{file: 'ok'}], 70);
    await assert.rejects(first, /no card/);
    await second;
    assert.deepStrictEqual(calls, ['vol 80', 'play bad', 'vol 50', 'vol 70', 'play ok', 'vol 50']);
});

test('rating a finished song walks pianobar\'s history prompts', async () => {
    const p = new Pianobar({configDir: '/tmp', log: {info() {}, warn() {}, error() {}}});
    const sent = [];
    p.child = {stdin: {write: (k) => sent.push(k)}};
    const out = (text) => p.onOutput(text);
    const history = '‹L›  0|~|ZZ Top|~|La Grange|~|03:51\n‹L›  1|~|AC/DC|~|Back in Black|~|04:15\n‹Q› Select song: ';

    const found = p.rateFromHistory({artist: 'AC/DC', title: 'Back in Black'}, 'ban');
    out(history);
    out('‹Q› What to do with this song? ');
    assert.strictEqual(await found, true);
    assert.deepStrictEqual(sent, ['h', '1\n', '-']);

    // Not in pianobar's history: cancel, and leave no stale prompt behind
    sent.length = 0;
    const missing = p.rateFromHistory({artist: 'Nobody', title: 'Nothing'}, 'love');
    out(history);
    assert.strictEqual(await missing, false);
    assert.deepStrictEqual(sent, ['h', '\n']);
    assert.strictEqual(p.prompts.length, 0);
});

test('songfinish after a skip is reported; a song that played out isn\'t', () => {
    const p = new Pianobar({configDir: '/tmp', log: {info() {}, warn() {}, error() {}}});
    p.child = {stdin: {write() {}}};
    const skipped = [];
    p.on('skipped', (s) => skipped.push(s));
    p.onEvent('songfinish', {title: 'La Grange', artist: 'ZZ Top', songPlayed: '231', songDuration: '231'});
    p.next();
    p.onEvent('songfinish', {title: 'Tush', artist: 'ZZ Top', songPlayed: '40', songDuration: '135'});
    p.onEvent('songfinish', {title: 'Legs', artist: 'ZZ Top', songPlayed: '10', songDuration: '270'}); // station change, no skip
    assert.deepStrictEqual(skipped, [{title: 'Tush', artist: 'ZZ Top', played: 40}]);
});
