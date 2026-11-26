'use strict';
// One shared admin password (ADMIN_PASSWORD). Unlocking a phone gives it a signed cookie that lasts a year.
// The signing key mixes a random secret kept in the data volume with the password, so changing the
// password logs every phone out. No password set = nothing is locked.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const COOKIE = 'patiobar_admin';
const MAX_AGE_DAYS = 365;
const MAX_TRIES = 5;          // wrong passwords in a row before it makes you wait
const WAIT_MS = 30 * 1000;

const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('base64url');
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const sameText = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

function lockedError(message = 'Unlock with the admin password first') {
    const err = new Error(message);
    err.status = 401;
    err.locked = true;
    return err;
}

function cookiesOf(req) {
    const out = {};
    for (const part of (req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
}

const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

class Admin {
    constructor({password = '', token = '', dataDir, now = () => Date.now(), log = console} = {}) {
        this.password = password;
        this.token = token;       // the webhook token also unlocks /api, for other systems on the network
        this.now = now;
        this.failures = 0;
        this.lastFailure = 0;
        if (password) this.key = hmac(this.secret(dataDir, log), 'key:' + password);
    }

    get required() { return !!this.password; }

    secret(dataDir, log) {
        const file = path.join(dataDir, 'admin-secret');
        try {
            const s = fs.readFileSync(file, 'utf8').trim();
            if (s.length >= 32) return s;
        } catch (e) { /* first run */ }
        const s = crypto.randomBytes(32).toString('hex');
        try {
            fs.mkdirSync(dataDir, {recursive: true});
            fs.writeFileSync(file, s + '\n', {mode: 0o600});
        } catch (err) {
            log.warn('Could not save the admin secret (phones will need to unlock again after a restart): ' + err.message);
        }
        return s;
    }

    sign(issued) { return issued + '.' + hmac(this.key, 'admin:' + issued); }

    validCookie(value) {
        if (!value) return false;
        const [issued, sig] = String(value).split('.');
        if (!/^\d+$/.test(issued) || !sig) return false;
        if (this.now() - Number(issued) > MAX_AGE_DAYS * 86400000) return false;
        return sameText(this.sign(issued), value);
    }

    isUnlocked(req) {
        if (!this.required || isLocal(req)) return true;
        const auth = (req.get && req.get('authorization')) || '';
        const m = auth.match(/^Bearer\s+(.+)$/i);
        if (this.token && m && sameText(m[1].trim(), this.token)) return true;
        return this.validCookie(cookiesOf(req)[COOKIE]);
    }

    // Throws a 401 the app answers with a password prompt
    assert(req) {
        if (!this.isUnlocked(req)) throw lockedError();
    }

    middleware() {
        return (req, res, next) => (this.isUnlocked(req) ? next() : next(lockedError()));
    }

    // Returns the Set-Cookie header value, or throws
    login(password) {
        if (!this.required) return null;
        const t = this.now();
        if (this.failures >= MAX_TRIES && t - this.lastFailure < WAIT_MS) {
            const err = new Error('Too many wrong tries. Wait ' + Math.ceil((WAIT_MS - (t - this.lastFailure)) / 1000) + ' seconds.');
            err.status = 429;
            throw err;
        }
        if (!sameText(String(password || ''), this.password)) {
            this.failures++;
            this.lastFailure = t;
            throw lockedError('Wrong password');
        }
        this.failures = 0;
        return COOKIE + '=' + this.sign(String(t)) + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + MAX_AGE_DAYS * 86400;
    }

    logoutCookie() {
        return COOKIE + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0';
    }
}

module.exports = {Admin, COOKIE, lockedError};
