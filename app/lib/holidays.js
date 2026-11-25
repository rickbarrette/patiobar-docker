'use strict';
// US holidays a shop might close for, with the dates they're observed on (a Saturday holiday
// is observed Friday, a Sunday one Monday, like federal holidays).

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

// nth weekday (0 = Sunday) of a month; n = -1 for the last one
function nthWeekday(year, month, weekday, n) {
    if (n > 0) {
        const first = new Date(year, month, 1);
        const offset = (weekday - first.getDay() + 7) % 7;
        return new Date(year, month, 1 + offset + (n - 1) * 7);
    }
    const last = new Date(year, month + 1, 0);
    const offset = (last.getDay() - weekday + 7) % 7;
    return new Date(year, month, last.getDate() - offset);
}

function observed(date) {
    const d = new Date(date);
    if (d.getDay() === 6) d.setDate(d.getDate() - 1);
    else if (d.getDay() === 0) d.setDate(d.getDate() + 1);
    return d;
}

const HOLIDAYS = [
    {id: 'newyear', name: "New Year's Day", date: (y) => observed(new Date(y, 0, 1))},
    {id: 'mlk', name: 'Martin Luther King Jr. Day', date: (y) => nthWeekday(y, 0, 1, 3)},
    {id: 'presidents', name: "Presidents' Day", date: (y) => nthWeekday(y, 1, 1, 3)},
    {id: 'memorial', name: 'Memorial Day', date: (y) => nthWeekday(y, 4, 1, -1)},
    {id: 'juneteenth', name: 'Juneteenth', date: (y) => observed(new Date(y, 5, 19))},
    {id: 'independence', name: 'Independence Day', date: (y) => observed(new Date(y, 6, 4))},
    {id: 'labor', name: 'Labor Day', date: (y) => nthWeekday(y, 8, 1, 1)},
    {id: 'columbus', name: 'Columbus Day', date: (y) => nthWeekday(y, 9, 1, 2)},
    {id: 'veterans', name: 'Veterans Day', date: (y) => observed(new Date(y, 10, 11))},
    {id: 'thanksgiving', name: 'Thanksgiving', date: (y) => nthWeekday(y, 10, 4, 4)},
    {id: 'dayafterthanksgiving', name: 'Day after Thanksgiving', date: (y) => {
        const d = nthWeekday(y, 10, 4, 4);
        d.setDate(d.getDate() + 1);
        return d;
    }},
    {id: 'christmaseve', name: 'Christmas Eve', date: (y) => new Date(y, 11, 24)},
    {id: 'christmas', name: 'Christmas Day', date: (y) => observed(new Date(y, 11, 25))},
    {id: 'newyearseve', name: "New Year's Eve", date: (y) => new Date(y, 11, 31)}
];

const DEFAULT_SKIP = ['newyear', 'memorial', 'independence', 'labor', 'thanksgiving', 'dayafterthanksgiving', 'christmas'];

// [{id, name, date: 'YYYY-MM-DD'}] for a year
function holidaysFor(year) {
    return HOLIDAYS.map((h) => ({id: h.id, name: h.name, date: ymd(h.date(year))}));
}

// The holiday name if `date` (YYYY-MM-DD) is one the shop skips, else null.
// Checks next year too, since New Year's Day can be observed on Dec 31.
function holidayOn(date, skip, extra = []) {
    if (extra.includes(date)) return 'Day off';
    const year = parseInt(date.slice(0, 4), 10);
    for (const h of holidaysFor(year).concat(holidaysFor(year + 1))) {
        if (h.date === date && skip.includes(h.id)) return h.name;
    }
    return null;
}

module.exports = {holidaysFor, holidayOn, HOLIDAYS, DEFAULT_SKIP, ymd};
