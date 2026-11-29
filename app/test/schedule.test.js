'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {holidaysFor, holidayOn} = require('../lib/holidays');
const {dueEntries, upcoming, Scheduler} = require('../lib/scheduler');
const {defaultSettings, validateSettings} = require('../lib/store');

const byId = (year) => Object.fromEntries(holidaysFor(year).map((h) => [h.id, h.date]));

test('holiday dates, including observed weekends', () => {
    const h26 = byId(2026);
    assert.strictEqual(h26.thanksgiving, '2026-11-26');
    assert.strictEqual(h26.dayafterthanksgiving, '2026-11-27');
    assert.strictEqual(h26.memorial, '2026-05-25');
    assert.strictEqual(h26.labor, '2026-09-07');
    assert.strictEqual(h26.independence, '2026-07-03'); // July 4 2026 is a Saturday
    assert.strictEqual(byId(2027).christmas, '2027-12-24'); // Saturday -> Friday
    assert.strictEqual(byId(2028).newyear, '2027-12-31'); // Jan 1 2028 is a Saturday
    assert.strictEqual(byId(2023).newyear, '2023-01-02'); // Sunday -> Monday
});

test('holidayOn honours the skip list, extra days and next year\'s New Year', () => {
    assert.strictEqual(holidayOn('2026-11-26', ['thanksgiving']), 'Thanksgiving');
    assert.strictEqual(holidayOn('2026-11-26', []), null);
    assert.strictEqual(holidayOn('2026-12-24', [], ['2026-12-24']), 'Day off');
    assert.strictEqual(holidayOn('2027-12-31', ['newyear']), "New Year's Day");
});

const at = (y, m, d, h, min) => new Date(y, m - 1, d, h, min);

test('default whistle times are due on weekdays only, not on holidays', () => {
    const s = defaultSettings();
    assert.deepStrictEqual(dueEntries(s, at(2026, 11, 25, 9, 0)).map((e) => e.action), ['whistle']); // Wednesday
    assert.deepStrictEqual(dueEntries(s, at(2026, 11, 25, 12, 30)).map((e) => e.time), ['12:30']);
    assert.deepStrictEqual(dueEntries(s, at(2026, 11, 25, 9, 1)), []);
    assert.deepStrictEqual(dueEntries(s, at(2026, 11, 28, 9, 0)), []); // Saturday
    assert.deepStrictEqual(dueEntries(s, at(2026, 11, 26, 9, 0)), []); // Thanksgiving
    assert.deepStrictEqual(dueEntries(s, at(2026, 11, 25, 8, 50)), []); // music-on is disabled by default
});

test('an entry can run on holidays', () => {
    const s = defaultSettings();
    s.schedule[0].skipHolidays = false;
    assert.strictEqual(dueEntries(s, at(2026, 11, 26, 9, 0)).length, 1);
});

test('upcoming lists the next runs in order, skipping holidays', () => {
    const next = upcoming(defaultSettings(), at(2026, 11, 25, 16, 0), 3);
    assert.deepStrictEqual(next.map((n) => new Date(n.at).getDate() + ' ' + n.entry.time), ['25 17:00', '30 09:00', '30 12:00']);
});

test('the scheduler runs each due entry once per minute', () => {
    const ran = [];
    const s = new Scheduler({getSettings: defaultSettings, run: (e) => ran.push(e.time), log: {info() {}, error() {}}});
    s.tick(at(2026, 11, 25, 12, 0));
    s.tick(at(2026, 11, 25, 12, 0));
    s.tick(at(2026, 11, 25, 12, 30));
    assert.deepStrictEqual(ran, ['12:00', '12:30']);
});

test('settings validation rejects bad input with a readable message', () => {
    const s = defaultSettings();
    s.schedule[0].time = '9am';
    assert.throws(() => validateSettings(s), /time must be HH:MM/);
    const t = defaultSettings();
    t.schedule.push({time: '10:00', days: [1], action: 'announce', text: ' '});
    assert.throws(() => validateSettings(t), /needs text/);
    const u = defaultSettings();
    u.whistle.volume = 250;
    u.holidays.extra = ['2026-12-24', 'nope', '2026-12-24'];
    const clean = validateSettings(u);
    assert.strictEqual(clean.whistle.volume, 100);
    assert.deepStrictEqual(clean.holidays.extra, ['2026-12-24']);
});

test('radio settings: defaults, allowed values and fallbacks', () => {
    const d = defaultSettings();
    assert.strictEqual(d.player.volumeLevelling, true);
    assert.strictEqual(d.player.stationSort, 'pandora');
    assert.strictEqual(d.player.network, 'normal');
    const ok = validateSettings({...d, player: {...d.player, audioQuality: 'low', volumeLevelling: false, stationSort: 'name', network: 'unreliable'}});
    assert.deepStrictEqual([ok.player.audioQuality, ok.player.volumeLevelling, ok.player.stationSort, ok.player.network], ['low', false, 'name', 'unreliable']);
    const bad = validateSettings({...d, player: {...d.player, audioQuality: 'ultra', stationSort: 'random', network: 'fast'}});
    assert.deepStrictEqual([bad.player.audioQuality, bad.player.stationSort, bad.player.network], [d.player.audioQuality, 'pandora', 'normal']);
    // Settings saved before these existed load with the defaults
    const old = validateSettings({...d, player: {autostart: true, autoStopPausedMinutes: 30, lastStationId: null}});
    assert.strictEqual(old.player.volumeLevelling, true);
});

test('start-up station, start-up volume and log file settings', () => {
    const d = defaultSettings();
    assert.strictEqual(d.player.startupStationId, null);
    assert.strictEqual(d.player.startupVolume, null);
    assert.strictEqual(d.debug.logFile, false);
    // What the remote's selects send: strings, '' meaning "last"
    const ok = validateSettings({...d, player: {...d.player, startupStationId: '123', startupVolume: '45', lastVolume: 60}, debug: {logFile: true}});
    assert.strictEqual(ok.player.startupStationId, '123');
    assert.strictEqual(ok.player.startupVolume, 45);
    assert.strictEqual(ok.player.lastVolume, 60);
    assert.strictEqual(ok.debug.logFile, true);
    const last = validateSettings({...d, player: {...d.player, startupStationId: '', startupVolume: ''}});
    assert.strictEqual(last.player.startupStationId, null);
    assert.strictEqual(last.player.startupVolume, null);
    assert.strictEqual(validateSettings({...d, player: {...d.player, startupVolume: 250}}).player.startupVolume, 100);
    assert.strictEqual(validateSettings({...d, player: {...d.player, startupVolume: 'loud'}}).player.startupVolume, null);
    // Settings saved by an older version have no debug section
    const {debug, ...older} = d;
    assert.strictEqual(validateSettings(older).debug.logFile, false);
});
