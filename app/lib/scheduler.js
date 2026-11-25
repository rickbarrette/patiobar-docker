'use strict';
// Runs scheduled actions (whistle, announcements, music on/off) at their times, in the
// container's time zone (TZ), skipping the shop's holidays.

const {holidayOn, ymd} = require('./holidays');

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d) => pad(d.getHours()) + ':' + pad(d.getMinutes());

// Entries due at this minute
function dueEntries(settings, date) {
    const time = hhmm(date);
    const day = date.getDay();
    const holiday = holidayOn(ymd(date), settings.holidays.skip, settings.holidays.extra);
    return settings.schedule.filter((e) => e.enabled && e.time === time && e.days.includes(day) &&
        !(holiday && e.skipHolidays !== false));
}

// The next `count` runs from `from`, for showing in the UI
function upcoming(settings, from, count = 5, days = 14) {
    const out = [];
    const d = new Date(from);
    d.setSeconds(0, 0);
    d.setMinutes(d.getMinutes() + 1);
    const entries = settings.schedule.filter((e) => e.enabled).sort((a, b) => a.time.localeCompare(b.time));
    for (let i = 0; i < days && out.length < count; i++) {
        const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
        const holiday = holidayOn(ymd(day), settings.holidays.skip, settings.holidays.extra);
        for (const e of entries) {
            const [h, m] = e.time.split(':').map(Number);
            const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
            if (at < d || !e.days.includes(at.getDay())) continue;
            if (holiday && e.skipHolidays !== false) continue;
            out.push({at: at.toISOString(), entry: e});
            if (out.length >= count) break;
        }
    }
    return out;
}

class Scheduler {
    constructor({getSettings, run, log = console, now = () => new Date()}) {
        this.getSettings = getSettings;
        this.run = run;
        this.log = log;
        this.now = now;
        this.lastMinute = null;
        this.timer = null;
    }

    start() {
        const next = () => {
            const now = this.now();
            this.timer = setTimeout(() => {
                this.tick();
                next();
            }, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
        };
        next();
    }

    stop() {
        clearTimeout(this.timer);
    }

    tick(date = this.now()) {
        const minute = ymd(date) + ' ' + hhmm(date);
        if (minute === this.lastMinute) return;
        this.lastMinute = minute;
        for (const entry of dueEntries(this.getSettings(), date)) {
            this.log.info('Schedule ' + entry.time + ': ' + entry.action);
            Promise.resolve(this.run(entry)).catch((err) => this.log.error('Scheduled ' + entry.action + ' failed: ' + err.message));
        }
    }
}

module.exports = {Scheduler, dueEntries, upcoming};
