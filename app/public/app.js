// Patiobar web remote. Plain JavaScript, no build step.

const $ = (sel, root = document) => root.querySelector(sel);
// Times show in the shop's time zone, wherever the phone is
const tz = () => (state && state.timeZone) || undefined;
const timeOf = (d) => d.toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit', timeZone: tz()});
const dateOf = (d, opts) => d.toLocaleDateString(undefined, Object.assign({timeZone: tz()}, opts));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ACTIONS = {
    whistle: {label: 'Whistle', icon: 'bell'},
    announce: {label: 'Announcement', icon: 'megaphone-fill'},
    'music-on': {label: 'Music on', icon: 'play-fill'},
    'music-off': {label: 'Music off', icon: 'power'}
};

let state = null;
let time = null;
let connected = false;
let admin = {required: false, unlocked: true};
let view = 'playing';
const local = {
    search: null,       // {q, results, busy}
    history: null,
    schedule: null,     // {settings, holidays, upcoming, dirty}
    upcoming: null,     // up next songs
    explain: null,
    pandora: null,      // Pandora account settings {explicitFilter}
    mode: null,         // {stationId, name} of the current station's mode
    admin: null,        // Admin screen status
    whistle: null,      // which whistle sound plays {custom, name, seconds, uploadedAt}
    adminProblems: false,
    nettest: null,
    changelog: null
};

// ------------------------------------------------------------------ api

// body: an object (sent as JSON) or a File (sent as is, e.g. an uploaded sound)
async function api(method, path, body, retried) {
    const file = typeof Blob !== 'undefined' && body instanceof Blob;
    const headers = body === undefined ? {} : file
        ? {'Content-Type': body.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(body.name || '')}
        : {'Content-Type': 'application/json'};
    const res = await fetch('/api' + path, {
        method,
        headers,
        body: body === undefined ? undefined : file ? body : JSON.stringify(body)
    });
    let data = null;
    try {
        data = await res.json();
    } catch (e) { /* empty */ }
    // Locked: ask for the admin password, then try once more
    if (res.status === 401 && data && data.locked && !retried) {
        setAdmin({required: true, unlocked: false});
        if (await unlock()) return api(method, path, body, true);
        const err = new Error('Locked');
        err.quiet = true;
        throw err;
    }
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data;
}

// ------------------------------------------------------------------ admin password

const isLocked = () => admin.required && !admin.unlocked;

function setAdmin(a) {
    const changed = a.required !== admin.required || a.unlocked !== admin.unlocked;
    admin = a;
    document.body.classList.toggle('is-locked', isLocked());
    const btn = $('#lock');
    btn.hidden = !admin.required;
    btn.innerHTML = `<i class="bi bi-${isLocked() ? 'lock-fill' : 'unlock-fill'}"></i>`;
    btn.setAttribute('aria-label', isLocked() ? 'Unlock admin controls' : 'Lock admin controls');
    if (changed && state) render();
}

function refreshAdmin() {
    fetch('/api/admin').then((r) => r.json()).then(setAdmin).catch(() => {});
}

let unlocking = null;
// Shows the password prompt; resolves true once unlocked, false if closed
function unlock() {
    if (unlocking) return unlocking;
    const d = $('#unlock');
    $('#unlock-body').innerHTML = `<div class="sheet-head"><h3><i class="bi bi-lock-fill me-1"></i> Admin password</h3>
        <button class="btn btn-sm btn-outline-light" data-act="unlock-close" aria-label="Close"><i class="bi bi-x-lg"></i></button></div>
        <form class="sheet-content" data-form="unlock">
            <p class="small mb-2" style="color:#9fb3c4">Settings, announcements, stations and thumbs are locked. Unlocking keeps this phone unlocked until you lock it again.</p>
            <input type="password" class="form-control mb-2" name="password" autocomplete="current-password" placeholder="Password" required>
            <div class="small mb-2 text-danger" id="unlock-err"></div>
            <div class="d-grid"><button class="btn btn-accent">Unlock</button></div>
        </form>`;
    unlocking = new Promise((resolve) => {
        const done = (ok) => {
            d.removeEventListener('close', onClose);
            unlocking = null;
            resolve(ok);
        };
        const onClose = () => done(isLocked() === false);
        d.addEventListener('close', onClose);
    });
    d.showModal();
    setTimeout(() => d.querySelector('input').focus(), 50);
    return unlocking;
}

async function submitUnlock(form) {
    const button = form.querySelector('button');
    button.disabled = true;
    try {
        const res = await fetch('/api/admin/login', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({password: new FormData(form).get('password')})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            $('#unlock-err').textContent = data.error || 'Could not unlock';
            form.querySelector('input').select();
            return;
        }
        setAdmin(data);
        toast('Unlocked');
        $('#unlock').close();
    } finally {
        button.disabled = false;
    }
}

async function lockAgain() {
    const res = await fetch('/api/admin/logout', {method: 'POST'});
    setAdmin(await res.json());
    toast('Locked');
}

function toast(message, isError = false) {
    const el = document.createElement('div');
    el.className = 'toast-msg' + (isError ? ' err' : '');
    el.textContent = message;
    $('#toasts').append(el);
    setTimeout(() => el.remove(), isError ? 5000 : 2500);
}

// Run an action from a button, showing errors; disables the button meanwhile
async function act(button, fn, okMessage) {
    if (button) button.disabled = true;
    try {
        const result = await fn();
        if (okMessage) toast(okMessage);
        return result;
    } catch (err) {
        if (!err.quiet) toast(err.message, true);
        return undefined;
    } finally {
        if (button) button.disabled = false;
    }
}

// ------------------------------------------------------------------ live updates

// Default transports: start with plain HTTP and upgrade to a WebSocket when it gets through, so the remote
// also works behind proxies and port forwards that don't pass WebSockets
const socket = io();
socket.on('connect', () => { connected = true; renderStatus(); refreshAdmin(); });
socket.on('disconnect', () => { connected = false; renderStatus(); });
socket.on('connect_error', () => { connected = false; renderStatus(); });
socket.on('state', (s) => {
    const first = !state;
    const songChanged = first || JSON.stringify(state.player.song) !== JSON.stringify(s.player.song);
    state = s;
    time = s.time;
    if (songChanged) {
        local.upcoming = null;
        local.explain = null;
    }
    renderStatus();
    // History and Schedule load their own data; redraw them only once live state first arrives
    if (first || view === 'playing' || view === 'stations' || view === 'announce') render();
});
socket.on('time', (t) => {
    time = t;
    renderProgress();
});
socket.on('history-update', (item) => {
    const h = local.history && local.history.find((x) => x.at === item.at);
    if (h) {
        Object.assign(h, item);
        if (view === 'history') render();
    }
});
socket.on('history', (items) => {
    if (local.history) {
        local.history = items.concat(local.history).slice(0, 200);
        if (view === 'history') render();
    }
});

function renderStatus() {
    const el = $('#status');
    if (!connected) {
        el.innerHTML = '<span class="dot off"></span>' + (state ? 'Offline' : 'Connecting...');
        return;
    }
    if (!state) return;
    const p = state.player;
    let text = 'Off';
    if (state.announcing) text = state.announcing + '...';
    else if (p.starting) text = 'Starting...';
    else if (p.running && p.paused) text = 'Paused';
    else if (p.running) text = p.station ? p.station.name : 'On';
    el.innerHTML = '<span class="dot' + (p.running ? '' : ' off') + '"></span>' + esc(text);
}

// ------------------------------------------------------------------ views

function render() {
    document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === view));
    $('#gear').classList.toggle('active', view === 'admin');
    const el = $('#view');
    if (!state) {
        el.innerHTML = '<div class="empty"><i class="bi bi-arrow-repeat spin"></i> Connecting...</div>';
        return;
    }
    // Don't redraw under someone typing or dragging
    const focused = document.activeElement;
    if (focused && el.contains(focused) && focused.matches('input[type=text], input[type=search], textarea, input[type=time], input[type=range]')) {
        if (view === 'playing') renderProgress();
        return;
    }
    el.innerHTML = VIEWS[view]();
    if (view === 'playing') renderProgress();
}

const VIEWS = {playing: viewPlaying, stations: viewStations, history: viewHistory, schedule: viewSchedule, announce: viewAnnounce, admin: viewAdmin};

function banners() {
    const p = state.player;
    let html = '';
    if (state.announcing) html += `<div class="banner live"><i class="bi bi-megaphone-fill"></i><div>${esc(state.announcing)} playing...</div></div>`;
    if (state.pandoraError) html += `<div class="banner err"><i class="bi bi-exclamation-triangle-fill"></i><div>Pandora: ${esc(state.pandoraError)}</div></div>`;
    else if (p.error) html += `<div class="banner err"><i class="bi bi-exclamation-triangle-fill"></i><div>${esc(p.error)}</div></div>`;
    return html;
}

function lockBanner(text) {
    if (!isLocked()) return '';
    return `<div class="banner info"><i class="bi bi-lock-fill"></i><div class="flex-grow-1">${esc(text)}</div>
        <button class="btn btn-sm btn-accent" data-act="unlock">Unlock</button></div>`;
}

function fmt(seconds) {
    if (!Number.isFinite(seconds)) return '--:--';
    const s = Math.max(0, Math.floor(seconds));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function viewPlaying() {
    const p = state.player;
    const song = p.song;
    const on = p.running;
    const art = song && song.coverArt
        ? `<img src="${esc(song.coverArt)}" alt="">`
        : `<i class="bi bi-${on ? 'music-note-beamed' : 'boombox-fill'}"></i>`;
    let info;
    if (song) {
        info = `<div class="song-title">${esc(song.title)}</div>
            <div class="song-sub">${esc(song.artist)}${song.album ? ' &middot; ' + esc(song.album) : ''}</div>
            <div class="song-station"><i class="bi bi-broadcast"></i> ${esc(song.stationName || (p.station && p.station.name) || '')}</div>`;
    } else if (on) {
        info = `<div class="song-title">${esc(p.message || 'Starting...')}</div><div class="song-sub">Tuning in</div>`;
    } else {
        info = '<div class="song-title">The radio is off</div><div class="song-sub">Press play to start</div>';
    }
    const dis = song ? '' : 'disabled';
    const rating = song ? song.rating : 0;
    const vol = state.volume;
    return `${banners()}
    <div class="art">${art}</div>
    ${info}
    <div class="progress-wrap" ${song ? '' : 'hidden'}>
        <div class="progress"><div id="prog" class="progress-bar" style="width:0"></div></div>
        <div class="times"><span id="t-el">0:00</span><span id="t-tot">0:00</span></div>
    </div>
    <div class="controls">
        <button class="ctl" data-act="player" data-arg="ban" data-admin ${dis} aria-label="Never play this"><i class="bi bi-hand-thumbs-down-fill"></i></button>
        <button class="ctl" data-act="player" data-arg="tired" data-admin ${dis} aria-label="Tired of this song"><i class="bi bi-moon-stars"></i></button>
        <button class="ctl big" data-act="player" data-arg="toggle" aria-label="${on && !p.paused ? 'Pause' : 'Play'}"><i class="bi bi-${on && !p.paused && !p.starting ? 'pause-fill' : 'play-fill'}"></i></button>
        <button class="ctl" data-act="player" data-arg="next" ${on ? '' : 'disabled'} aria-label="Skip"><i class="bi bi-skip-forward-fill"></i></button>
        <button class="ctl ${rating === 1 ? 'loved' : ''}" data-act="player" data-arg="love" data-admin ${dis} aria-label="Love"><i class="bi bi-hand-thumbs-up-fill"></i></button>
    </div>
    <div class="volume">
        <i class="bi bi-volume-down-fill"></i>
        <input type="range" id="volume" min="0" max="100" step="1" value="${vol ?? 0}" ${vol === null ? 'disabled' : ''} aria-label="Volume">
        <i class="bi bi-volume-up-fill"></i><span class="pct" id="vol-pct">${vol === null ? '?' : vol + '%'}</span>
    </div>
    <h2 class="section">This song</h2>
    <div class="chips">
        <button class="chip" data-act="explain" ${dis}><i class="bi bi-question-circle"></i>Why this song?</button>
        <button class="chip" data-act="upcoming" ${on ? '' : 'disabled'}><i class="bi bi-list-ol"></i>Up next</button>
        <button class="chip" data-act="create-from" data-arg="song" data-admin ${dis}><i class="bi bi-plus-lg"></i>Station from song</button>
        <button class="chip" data-act="create-from" data-arg="artist" data-admin ${dis}><i class="bi bi-plus-lg"></i>Station from artist</button>
        <button class="chip" data-act="player" data-arg="bookmark-song" data-admin ${dis}><i class="bi bi-bookmark"></i>Bookmark</button>
        ${song && song.detailUrl ? `<a class="chip text-decoration-none" href="${esc(song.detailUrl)}" target="_blank" rel="noopener"><i class="bi bi-box-arrow-up-right"></i>On Pandora</a>` : ''}
    </div>
    ${local.explain ? `<div class="banner info mt-3"><i class="bi bi-stars"></i><div>${esc(local.explain)}</div></div>` : ''}
    ${local.upcoming ? `<h2 class="section">Up next</h2><div class="list">${local.upcoming.length ? local.upcoming.map((s) => `
        <div class="row-item"><div class="grow"><div class="name">${esc(s.title)}</div><div class="meta">${esc(s.artist)}</div></div><span class="meta">${esc(s.duration)}</span></div>`).join('') : '<div class="empty">Nothing queued yet</div>'}</div>` : ''}
    <h2 class="section">Radio</h2>
    <div class="chips">
        <button class="chip" data-act="player" data-arg="${on ? 'stop' : 'start'}"><i class="bi bi-power"></i>${on ? 'Turn off' : 'Turn on'}</button>
        ${modeChip()}
        <button class="chip" data-act="whistle" data-admin><i class="bi bi-bell"></i>Blow whistle</button>
    </div>
    <p class="text-center mt-4 small" style="color:#5d7589">Patiobar ${esc(state.version)}</p>`;
}

// Current station's mode, fetched when the station changes
function modeChip() {
    const st = state.player.station;
    const station = st && state.stations.find((x) => x.id === st.id);
    if (!station || station.isQuickMix) return '';
    if (!local.mode || local.mode.stationId !== station.id) {
        local.mode = {stationId: station.id, name: null};
        api('GET', '/stations/' + encodeURIComponent(station.id) + '/modes').then((r) => {
            const m = r.modes.find((x) => x.active);
            if (local.mode.stationId === station.id) local.mode.name = m ? m.name : null;
            if (view === 'playing') render();
        }).catch(() => {});
    }
    return `<button class="chip" data-act="modes" data-arg="${esc(station.id)}"><i class="bi bi-sliders"></i>${esc(local.mode.name || 'Station mode')}</button>`;
}

async function modesSheet(id) {
    const st = state.stations.find((x) => x.id === id);
    openSheet((st ? st.name : 'Station') + ': mode', '<div class="empty"><i class="bi bi-arrow-repeat spin"></i></div>');
    const r = await act(null, () => api('GET', '/stations/' + encodeURIComponent(id) + '/modes'));
    if (!r) return closeSheet();
    openSheet((st ? st.name : 'Station') + ': mode', `<p class="small" style="color:#9fb3c4">Pandora's listening modes for this station. Picking one starts it right away.</p>
        <div class="list">${r.modes.map((m) => `
        <div class="row-item tap ${m.active ? 'current' : ''}" data-act="mode-set" data-arg="${esc(String(m.id))}" data-station="${esc(id)}">
            <div class="grow"><div class="name">${esc(m.name)}</div><div class="meta wrap">${esc(m.description)}</div></div>
            ${m.active ? '<i class="bi bi-check-lg" style="color:var(--accent)"></i>' : ''}</div>`).join('') || '<div class="empty">Pandora has no modes for this station</div>'}</div>`);
}

function renderProgress() {
    const bar = $('#prog');
    if (!bar || !time) return;
    const pct = time.total ? Math.min(100, (time.elapsed / time.total) * 100) : 0;
    bar.style.width = pct + '%';
    $('#t-el').textContent = fmt(time.elapsed);
    $('#t-tot').textContent = fmt(time.total);
}

function viewStations() {
    const current = state.player.station && state.player.station.id;
    const s = local.search;
    let results = '';
    if (s && s.busy) results = '<div class="empty"><i class="bi bi-arrow-repeat spin"></i> Searching...</div>';
    else if (s && s.results) {
        const r = s.results;
        const group = (title, items, line) => items.length ? `<h2 class="section">${title}</h2><div class="list">${items.map(line).join('')}</div>` : '';
        const row = (token, name, meta) => `<div class="row-item"><div class="grow"><div class="name">${esc(name)}</div>${meta ? `<div class="meta">${esc(meta)}</div>` : ''}</div>
            <button class="btn btn-sm btn-accent" data-act="create" data-admin data-arg="${esc(token)}" data-name="${esc(name)}">Create</button></div>`;
        results = group('Artists', r.artists.slice(0, 8), (a) => row(a.token, a.name, ''))
            + group('Songs', r.songs.slice(0, 8), (x) => row(x.token, x.name, x.artist))
            + group('Genre stations', r.genres.slice(0, 8), (g) => row(g.token, g.name, 'Genre'));
        if (!r.artists.length && !r.songs.length && !r.genres.length) results = '<div class="empty">No matches</div>';
        results += '<div class="text-center mt-2"><button class="btn btn-link btn-sm" data-act="search-clear">Close search</button></div>';
    }
    const list = state.stations.filter((st) => !st.isQuickMix);
    const quickMix = state.stations.find((st) => st.isQuickMix);
    const stationRow = (st) => `
        <div class="row-item tap ${st.id === current ? 'current' : ''}" data-act="play-station" data-arg="${esc(st.id)}">
            <div class="thumb">${st.art ? `<img class="thumb" src="${esc(st.art)}" alt="">` : `<i class="bi bi-${st.isQuickMix ? 'shuffle' : 'broadcast'}"></i>`}</div>
            <div class="grow"><div class="name">${esc(st.name)}</div>
                <div class="meta">${st.id === current ? 'Playing now' : st.isQuickMix ? 'Shuffles the stations marked below' : st.inQuickMix ? 'In shuffle' : ''}</div></div>
            ${st.isQuickMix ? '' : `<button class="icon" data-act="station-menu" data-arg="${esc(st.id)}" aria-label="Station options"><i class="bi bi-three-dots-vertical"></i></button>`}
        </div>`;
    return `${banners()}
    <form class="d-flex gap-2" data-form="search">
        <input type="search" class="form-control" name="q" placeholder="New station: artist, song or genre" value="${esc(s ? s.q : '')}" autocomplete="off">
        <button class="btn btn-accent" aria-label="Search"><i class="bi bi-search"></i></button>
    </form>
    <div class="chips mt-2"><button class="chip" data-act="genres"><i class="bi bi-music-note-beamed"></i>Browse genres</button>
        <button class="chip" data-act="shared-open" data-admin><i class="bi bi-link-45deg"></i>Add from link</button>
        <button class="chip" data-act="refresh-stations"><i class="bi bi-arrow-repeat"></i>Refresh</button></div>
    ${results}
    <h2 class="section">Your stations (${list.length})</h2>
    <div class="list">${quickMix ? stationRow(quickMix) : ''}${list.map(stationRow).join('') || '<div class="empty">No stations yet: search above to create one</div>'}</div>`;
}

function viewHistory() {
    if (!local.history) {
        api('GET', '/history').then((h) => {
            local.history = h;
            if (view === 'history') render();
        }).catch((e) => toast(e.message, true));
        return '<div class="empty"><i class="bi bi-arrow-repeat spin"></i></div>';
    }
    if (!local.history.length) return '<div class="empty">No songs played yet</div>';
    const icon = {1: '<i class="bi bi-hand-thumbs-up-fill text-success"></i>', 2: '<i class="bi bi-hand-thumbs-down-fill text-danger"></i>', 3: '<i class="bi bi-moon-stars"></i>'};
    // pianobar can rate the last 20 finished songs since it started (not the one playing: use the main controls)
    const p = state.player;
    let rateLeft = 20;
    let lastDay = '';
    let html = '';
    for (const [i, h] of local.history.entries()) {
        const isCurrent = i === 0 && p.song && h.title === p.song.title && h.artist === p.song.artist;
        const rateable = !!p.startedAt && h.at >= p.startedAt && !isCurrent && rateLeft-- > 0;
        const d = new Date(h.at);
        const day = dateOf(d, {weekday: 'long', month: 'short', day: 'numeric'});
        if (day !== lastDay) {
            if (lastDay) html += '</div>';
            html += `<h2 class="section">${esc(day)}</h2><div class="list">`;
            lastDay = day;
        }
        html += `<div class="row-item">
            ${h.coverArt ? `<img class="thumb" src="${esc(h.coverArt)}" alt="" loading="lazy">` : '<div class="thumb"><i class="bi bi-music-note-beamed"></i></div>'}
            <div class="grow"><div class="name">${esc(h.title)}</div><div class="meta">${h.skipped ? `<span class="skipped" title="Skipped after ${fmt(h.played || 0)}"><i class="bi bi-skip-forward-fill"></i> Skipped</span> &middot; ` : ''}${esc(h.artist)} &middot; ${esc(h.station)}</div></div>
            <div class="text-end"><div class="meta">${timeOf(d)}</div>${icon[h.rating] || ''}</div>
            ${rateable ? `<button class="icon" data-act="history-rate-open" data-arg="${esc(h.at)}" data-admin aria-label="Rate this song"><i class="bi bi-hand-thumbs-up"></i></button>` : ''}
            ${h.detailUrl ? `<a class="icon btn" href="${esc(h.detailUrl)}" target="_blank" rel="noopener" aria-label="Open on Pandora"><i class="bi bi-box-arrow-up-right"></i></a>` : ''}
        </div>`;
    }
    return html + '</div>';
}

function select(setting, value, options) {
    return `<select class="form-select form-select-sm" style="width:auto" data-setting="${setting}">${options.map(([v, label]) =>
        `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
}

function loadPandoraSettings() {
    api('GET', '/pandora/settings').then((r) => {
        local.pandora = r;
        if (view === 'schedule' || view === 'admin') render();
    }).catch(() => {});
}

function loadSchedule(force) {
    if (local.schedule && !force) return;
    api('GET', '/settings').then((data) => {
        local.schedule = Object.assign(data, {dirty: false});
        if (view === 'schedule' || view === 'admin') render();
    }).catch((e) => toast(e.message, true));
}

function loadWhistle() {
    api('GET', '/whistle/sound/info').then((info) => {
        local.whistle = info;
        if (view === 'schedule') render();
    }).catch((e) => toast(e.message, true));
}

function whistleSection(settings) {
    const w = local.whistle;
    if (!w) loadWhistle();
    const detail = !w ? '' : w.custom
        ? 'Uploaded' + (w.uploadedAt ? ' ' + new Date(w.uploadedAt).toLocaleDateString() : '') + (w.seconds ? ' · ' + w.seconds + ' s' : '')
        : 'Built in';
    return `<h2 class="section">Whistle</h2>
    <div class="list"><div class="row-item"><i class="bi bi-bell"></i>
        <div class="grow"><div class="name">${esc(!w ? '…' : w.custom ? w.name : 'Factory chime whistle')}</div><div class="meta">${esc(detail)}</div></div>
        <button class="icon" data-act="whistle-preview" aria-label="Listen on this device"><i class="bi bi-${whistlePreview && !whistlePreview.paused ? 'stop-fill' : 'play-fill'}"></i></button></div></div>
    <div class="chips mt-2">
        <button class="chip" data-act="whistle-upload" data-admin><i class="bi bi-upload"></i>Upload a sound</button>
        ${w && w.custom ? '<button class="chip" data-act="whistle-reset" data-admin><i class="bi bi-arrow-counterclockwise"></i>Use the built-in whistle</button>' : ''}
    </div>
    <input type="file" id="whistle-file" accept=".wav,.mp3,audio/wav,audio/x-wav,audio/mpeg" hidden>
    <p class="small mt-2" style="color:#5d7589">WAV or MP3, up to 30 seconds. ▶ plays it on this device; Test whistle plays it over the speakers.</p>
    <div class="volume"><i class="bi bi-volume-up"></i><input type="range" min="0" max="100" value="${settings.whistle.volume}" data-setting="whistle.volume" aria-label="Whistle volume"><span class="pct">${settings.whistle.volume}%</span></div>`;
}

let whistlePreview = null;

function viewSchedule() {
    if (!local.schedule) {
        loadSchedule();
        return '<div class="empty"><i class="bi bi-arrow-repeat spin"></i></div>';
    }
    const {settings, holidays, upcoming, timeZone} = local.schedule;
    const entries = settings.schedule.map((e, i) => ({e, i})).sort((a, b) => a.e.time.localeCompare(b.e.time));
    const thisYear = new Date().getFullYear();
    const today = new Date().toISOString().slice(0, 10);
    const nextHolidays = holidays.filter((h) => h.date >= today).slice(0, 14);
    return `
    ${lockBanner('Changing the schedule needs the admin password.')}
    ${local.schedule.dirty ? `<div class="banner live"><i class="bi bi-pencil"></i><div class="flex-grow-1">Unsaved changes</div>
        <button class="btn btn-sm btn-accent" data-act="schedule-save">Save</button>
        <button class="btn btn-sm btn-outline-light" data-act="schedule-revert">Undo</button></div>` : ''}
    <h2 class="section">Coming up</h2>
    <div class="list">${upcoming.length ? upcoming.map((u) => {
        const d = new Date(u.at);
        const a = ACTIONS[u.entry.action];
        return `<div class="row-item"><i class="bi bi-${a.icon}"></i><div class="grow"><div class="name">${esc(a.label)}${u.entry.text ? ': ' + esc(u.entry.text) : ''}</div></div>
            <span class="meta">${esc(dateOf(d, {weekday: 'short'}))} ${esc(timeOf(d))}</span></div>`;
    }).join('') : '<div class="empty">Nothing scheduled</div>'}</div>

    <h2 class="section">Schedule <span style="text-transform:none">(${esc(timeZone.replace(/_/g, ' '))} time)</span></h2>
    <div class="list">${entries.map(({e, i}) => `
        <div class="row-item flex-wrap">
            <div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" data-sched="enabled" data-i="${i}" ${e.enabled ? 'checked' : ''} aria-label="Enabled"></div>
            <input type="time" class="form-control form-control-sm" style="width:9em" value="${esc(e.time)}" data-sched="time" data-i="${i}">
            <select class="form-select form-select-sm" style="width:auto" data-sched="action" data-i="${i}">
                ${Object.entries(ACTIONS).map(([k, a]) => `<option value="${k}" ${k === e.action ? 'selected' : ''}>${a.label}</option>`).join('')}
            </select>
            <button class="icon ms-auto" data-act="sched-delete" data-arg="${i}" aria-label="Delete"><i class="bi bi-trash"></i></button>
            <div class="w-100 d-flex align-items-center gap-2 flex-wrap">
                <div class="days">${DAYS.map((d, n) => `<button type="button" class="${e.days.includes(n) ? 'on' : ''}" data-act="sched-day" data-arg="${i}" data-day="${n}" aria-label="${DAY_NAMES[n]}">${d}</button>`).join('')}</div>
                <label class="small d-flex align-items-center gap-1" style="color:#8fa4b5"><input type="checkbox" data-sched="skipHolidays" data-i="${i}" ${e.skipHolidays ? 'checked' : ''}> skip holidays</label>
            </div>
            ${e.action === 'announce' ? `<input type="text" class="form-control form-control-sm" placeholder="What to say" value="${esc(e.text)}" data-sched="text" data-i="${i}">` : ''}
        </div>`).join('')}
    </div>
    <div class="chips mt-2"><button class="chip" data-act="sched-add"><i class="bi bi-plus-lg"></i>Add</button>
        <button class="chip" data-act="whistle" data-admin><i class="bi bi-bell"></i>Test whistle</button></div>

    ${whistleSection(settings)}

    <h2 class="section">Holidays: no schedule on</h2>
    <div class="list">${nextHolidays.map((h) => `
        <label class="row-item"><input class="form-check-input m-0" type="checkbox" data-holiday="${esc(h.id)}" ${settings.holidays.skip.includes(h.id) ? 'checked' : ''}>
            <div class="grow"><div class="name">${esc(h.name)}</div></div>
            <span class="meta">${esc(new Date(h.date + 'T12:00').toLocaleDateString(undefined, {weekday: 'short', month: 'short', day: 'numeric', year: h.date.startsWith(thisYear) ? undefined : 'numeric'}))}</span></label>`).join('')}
    </div>
    <h2 class="section">Other days off</h2>
    <div class="list">${settings.holidays.extra.map((d) => `
        <div class="row-item"><div class="grow">${esc(new Date(d + 'T12:00').toLocaleDateString(undefined, {weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'}))}</div>
        <button class="icon" data-act="extra-delete" data-arg="${esc(d)}" aria-label="Remove"><i class="bi bi-x-lg"></i></button></div>`).join('') || '<div class="empty">None</div>'}
    </div>
    <form class="d-flex gap-2 mt-2" data-form="extra-day"><input type="date" class="form-control" name="date" required><button class="btn btn-outline-light">Add day off</button></form>

    ${local.schedule.dirty ? '<div class="d-grid mt-3"><button class="btn btn-accent" data-act="schedule-save">Save changes</button></div>' : ''}`;
}

function viewAnnounce() {
    const a = local.schedule ? local.schedule.settings.announce : null;
    if (!a) loadSchedule();
    const presets = a ? a.presets : [];
    return `${banners()}
    ${lockBanner('Announcements need the admin password.')}
    ${state.canSpeak ? '' : '<div class="banner err"><i class="bi bi-exclamation-triangle-fill"></i><div>Text-to-speech is not installed in this image.</div></div>'}
    <form data-form="announce">
        <textarea class="form-control" name="text" rows="3" maxlength="500" placeholder="Type what to say over the speakers" required></textarea>
        <div class="d-flex align-items-center gap-3 mt-2">
            <label class="d-flex align-items-center gap-1"><input type="checkbox" name="chime" ${!a || a.chime ? 'checked' : ''}> Chime first</label>
            <button class="btn btn-accent ms-auto px-4" ${state.announcing ? 'disabled' : ''}><i class="bi bi-megaphone-fill"></i> Announce</button>
        </div>
    </form>
    <h2 class="section">Quick announcements</h2>
    <div class="list">${presets.map((p, i) => `
        <div class="row-item"><div class="grow tap" data-act="announce-preset" data-arg="${i}"><div class="name">${esc(p)}</div></div>
            <button class="icon" data-act="announce-preset" data-arg="${i}" aria-label="Say it"><i class="bi bi-megaphone"></i></button>
            <button class="icon" data-act="preset-delete" data-arg="${i}" aria-label="Remove"><i class="bi bi-x-lg"></i></button></div>`).join('') || '<div class="empty">Save phrases you use often</div>'}
    </div>
    <form class="d-flex gap-2 mt-2" data-form="preset"><input type="text" class="form-control" name="text" placeholder="Add a quick announcement" maxlength="200" required><button class="btn btn-outline-light"><i class="bi bi-plus-lg"></i></button></form>
    ${a ? `<h2 class="section">Announcement volume</h2>
    <div class="volume"><i class="bi bi-megaphone"></i><input type="range" min="0" max="100" value="${a.volume}" data-setting="announce.volume" data-autosave="1"><span class="pct">${a.volume}%</span></div>` : ''}
    <h2 class="section">Whistle</h2>
    <div class="chips"><button class="chip" data-act="whistle" data-admin><i class="bi bi-bell"></i>Blow whistle now</button></div>
    <p class="small mt-3" style="color:#5d7589">The music pauses while announcements play and resumes after.</p>`;
}

// ------------------------------------------------------------------ admin screen

const fmtBytes = (n) => n === null || n === undefined ? '?' : n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.round(n / 1e3) + ' kB';
function fmtDuration(sec) {
    if (sec === null || sec === undefined) return '?';
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m` : Math.round(sec) + 's';
}
const ago = (iso) => iso ? fmtDuration((Date.now() - new Date(iso)) / 1000) + ' ago' : 'never';
const kv = (k, v, cls = '') => `<div class="row-item"><div class="grow">${k}</div><div class="meta text-end ${cls}" style="white-space:normal">${v}</div></div>`;

function loadAdmin() {
    if (isLocked()) return;
    // Plain fetch: when locked, show the Unlock banner instead of popping up the password prompt
    fetch('/api/admin/status').then(async (res) => {
        if (res.status === 401) return setAdmin({required: true, unlocked: false});
        if (!res.ok) return;
        local.admin = await res.json();
        if (view === 'admin') render();
    }).catch(() => {});
    if (!local.changelog) {
        fetch('/api/admin/changelog').then((r) => r.text()).then((t) => {
            local.changelog = t;
            if (view === 'admin') render();
        }).catch(() => {});
    }
}
setInterval(() => { if (view === 'admin' && !document.hidden) loadAdmin(); }, 10000);

// Just enough Markdown for CHANGELOG.md: headings, bullets (with wrapped lines), bold, code, paragraphs
function markdown(md) {
    const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
    const blocks = [];
    let cur = null;
    for (const line of md.split('\n')) {
        if (/^#{1,3} /.test(line)) { cur = null; blocks.push({h: line.replace(/^#+ /, '')}); continue; }
        if (/^- /.test(line)) { cur = {li: line.slice(2)}; blocks.push(cur); continue; }
        if (!line.trim()) { cur = null; continue; }
        if (cur) { cur.li ? cur.li += ' ' + line.trim() : cur.p += ' ' + line.trim(); continue; }
        cur = {p: line.trim()};
        blocks.push(cur);
    }
    // One <details> per release, the newest open
    let html = '';
    let open = false;
    let first = true;
    let inList = false;
    const closeList = () => { if (inList) { html += '</ul>'; inList = false; } };
    for (const b of blocks) {
        if (b.h !== undefined) {
            closeList();
            if (b.h === 'Changelog') continue;
            if (open) html += '</div></details>';
            html += `<details class="release" ${first ? 'open' : ''}><summary>${inline(b.h)}</summary><div class="release-body">`;
            open = true;
            first = false;
        } else if (b.li !== undefined) {
            if (!inList) { html += '<ul>'; inList = true; }
            html += `<li>${inline(b.li)}</li>`;
        } else {
            closeList();
            html += `<p>${inline(b.p)}</p>`;
        }
    }
    closeList();
    if (open) html += '</div></details>';
    return html;
}

function viewAdmin() {
    if (isLocked()) {
        return `<div class="banner info"><i class="bi bi-lock-fill"></i><div class="flex-grow-1">The Admin screen needs the admin password.</div>
            <button class="btn btn-sm btn-accent" data-act="unlock">Unlock</button></div>`;
    }
    if (!local.schedule) loadSchedule();
    if (!local.admin) {
        loadAdmin();
        return '<div class="empty"><i class="bi bi-arrow-repeat spin"></i></div>';
    }
    const a = local.admin;
    const h = a.health;
    const v = a.versions || {};
    const pd = a.pandora;
    const pl = a.player;

    // Pi health: warnings first
    const warn = [];
    if (h.throttled && h.throttled.now.length) warn.push(`<b>Right now:</b> ${esc(h.throttled.now.join(', '))}. ${h.throttled.now.includes('under-voltage') ? 'Use the official power supply: low voltage causes audio dropouts and SD card corruption.' : ''}`);
    else if (h.throttled && h.throttled.sinceBoot.length) warn.push(`Since the Pi started: ${esc(h.throttled.sinceBoot.join(', '))}. ${h.throttled.sinceBoot.includes('under-voltage') ? 'Check the power supply.' : ''}`);
    if (h.temperatureC !== null && h.temperatureC >= 75) warn.push(`The Pi is hot (${h.temperatureC} °C). It slows down at 80 °C.`);
    if (!h.soundCard) warn.push('No sound card found: check /dev/snd is passed to the container and the HiFiBerry overlay is on.');
    if (h.disk && h.disk.freeBytes < 200e6) warn.push('The SD card is almost full (' + fmtBytes(h.disk.freeBytes) + ' free).');
    if (pd.lastError && (!pd.lastOk || pd.lastError.at > pd.lastOk.at)) warn.push(`Pandora's last answer was an error: ${esc(pd.lastError.message)}`);

    const power = !h.throttled ? '<span class="meta">not reported</span>' : h.throttled.now.length ? `<span class="text-danger">${esc(h.throttled.now.join(', '))}</span>`
        : h.throttled.sinceBoot.length ? `<span class="text-warning">OK now; ${esc(h.throttled.sinceBoot.join(', '))} since boot</span>` : '<span class="text-success">OK</span>';
    const temp = h.temperatureC === null ? '?' : `<span class="${h.temperatureC >= 75 ? 'text-danger' : h.temperatureC >= 65 ? 'text-warning' : ''}">${h.temperatureC} °C</span>`;
    const problemsOnly = local.adminProblems;
    const logs = a.logs.filter((l) => !problemsOnly || l.level !== 'info').slice(-50).reverse();
    const nt = local.nettest;

    return `${warn.length ? `<div class="banner err"><i class="bi bi-exclamation-triangle-fill"></i><div>${warn.join('<br>')}</div></div>` : '<div class="banner info"><i class="bi bi-check-circle-fill text-success"></i><div>No problems found.</div></div>'}
    ${local.schedule ? `<h2 class="section">Settings</h2>${radioSettings(local.schedule.settings)}
        ${local.schedule.dirty ? '<div class="d-grid mt-3"><button class="btn btn-accent" data-act="schedule-save">Save changes</button></div>' : ''}` : ''}

    <h2 class="section">Status</h2>
    <div class="list">
        ${kv('Music', pl.running ? 'Playing for ' + fmtDuration((Date.now() - new Date(pl.startedAt)) / 1000) : 'Off' + (pl.error ? ': ' + esc(pl.error) : ''))}
        ${kv('Patiobar running for', fmtDuration(h.uptime.app))}
        ${kv('Pi running for', fmtDuration(h.uptime.system))}
        ${kv('Songs / skips since start', `${pl.songs} / ${pl.skips}`)}
        ${kv('pianobar starts / crashes', `${pl.starts} / <span class="${pl.crashes ? 'text-warning' : ''}">${pl.crashes}</span>`)}
        ${kv('Warnings / errors logged', `${a.logCounts.warn} / <span class="${a.logCounts.error ? 'text-danger' : ''}">${a.logCounts.error}</span>`)}
    </div>

    <h2 class="section">Network</h2>
    <div class="list">
        ${kv('Pandora', pd.fake ? 'Fake (testing)' : esc(new URL(pd.endpoint).hostname))}
        ${kv('Last good answer', pd.lastOk ? ago(pd.lastOk.at) + ' (' + pd.lastOk.ms + ' ms)' : 'none yet')}
        ${kv('Average response', pd.avgMs === null ? '?' : pd.avgMs + ' ms', pd.avgMs > 2000 ? 'text-warning' : '')}
        ${kv('API calls / errors', `${pd.calls} / <span class="${pd.errors ? 'text-warning' : ''}">${pd.errors}</span>`)}
        ${pd.lastError ? kv('Last error', `${esc(pd.lastError.message)}<br>${ago(pd.lastError.at)}`, 'text-warning') : ''}
        ${h.traffic ? kv('Data in / out since start', `${fmtBytes(h.traffic.rxBytes)} / ${fmtBytes(h.traffic.txBytes)}`) : ''}
        ${h.wifi ? kv('Wi-Fi (' + esc(h.wifi.iface) + ')', `${h.wifi.signalDbm} dBm`, h.wifi.signalDbm < -70 ? 'text-warning' : '') : ''}
    </div>
    <div class="d-grid mt-2"><button class="btn btn-outline-light" data-act="nettest"><i class="bi bi-speedometer2"></i> Test connection</button></div>
    ${nt ? `<div class="list mt-2">${nt.steps.map((st) => kv(`<i class="bi bi-${st.ok ? 'check-circle-fill text-success' : 'x-circle-fill text-danger'}"></i> ${esc(st.name)}`,
        `${st.ms} ms${st.detail ? '<br>' + esc(st.detail) : ''}`, st.ok ? (st.ms > 1500 ? 'text-warning' : '') : 'text-danger')).join('')}</div>` : ''}

    <h2 class="section">Pi</h2>
    <div class="list">
        ${v.hardware ? kv('Hardware', esc(v.hardware)) : ''}
        ${kv('Power', power)}
        ${kv('Temperature', temp)}
        ${kv('Load (1 / 5 / 15 min)', h.load.join(' / ') + ` <span class="meta">(${h.cpus} cores)</span>`)}
        ${kv('Memory free', fmtBytes(h.memory.freeBytes) + ' of ' + fmtBytes(h.memory.totalBytes) + `<br>Patiobar uses ${fmtBytes(h.memory.appBytes)}`)}
        ${h.disk ? kv('SD card free', fmtBytes(h.disk.freeBytes) + ' of ' + fmtBytes(h.disk.totalBytes)) : ''}
        ${kv('Sound card', h.soundCard ? esc(h.soundCard) : '<span class="text-danger">none found</span>')}
    </div>

    <h2 class="section">Versions</h2>
    <div class="list">
        ${kv('Patiobar', esc(v.patiobar || state.version))}
        ${kv('pianobar', esc(v.pianobar || '?'))}
        ${kv('Text-to-speech', v.piper ? 'Piper ' + esc(v.piper) + (v.voice ? '<br>' + esc(v.voice) : '') : '?')}
        ${kv('Node.js', esc(v.node || '?'))}
        ${kv('System', esc(v.os || '?') + '<br>Linux ' + esc(v.kernel || '?') + ' (' + esc(v.arch || '?') + ')')}
        ${kv('Admin password / webhook token', (a.security.adminPassword ? 'set' : '<span class="text-warning">not set</span>') + ' / ' + (a.security.webhookToken ? 'set' : 'not set'))}
    </div>

    <h2 class="section d-flex align-items-center">Recent log
        <label class="ms-auto d-flex align-items-center gap-1" style="text-transform:none;letter-spacing:0"><input type="checkbox" class="form-check-input m-0" data-act="log-filter" ${problemsOnly ? 'checked' : ''}> Problems only</label></h2>
    ${a.logFile && (a.logFile.enabled || a.logFile.bytes) ? `<div class="d-flex gap-2 mb-2 align-items-center flex-wrap">
        <a class="btn btn-sm btn-outline-light" href="/api/admin/logfile" download><i class="bi bi-download"></i> Download log file (${fmtBytes(a.logFile.bytes)})</a>
        <button class="btn btn-sm btn-outline-danger" data-act="logfile-clear"><i class="bi bi-trash"></i> Clear</button>
        ${a.logFile.enabled ? '' : '<span class="meta">Log file is off</span>'}</div>` : ''}
    ${a.logFile && a.logFile.error ? `<div class="banner err mb-2"><i class="bi bi-exclamation-triangle-fill"></i><div>Log file: ${esc(a.logFile.error)}</div></div>` : ''}
    <div class="list log">${logs.map((l) => `<div class="log-line ${l.level}"><span class="log-time">${timeOf(new Date(l.at))}</span> ${esc(l.msg)}</div>`).join('') || '<div class="empty">Nothing logged</div>'}</div>

    <h2 class="section">Changelog</h2>
    <div class="changelog">${local.changelog ? markdown(local.changelog) : '<div class="empty"><i class="bi bi-arrow-repeat spin"></i></div>'}</div>`;
}

function radioSettings(settings) {
    return `<div class="list">
        <label class="row-item"><div class="grow">Start the music when the Pi starts</div>
            <div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" data-setting="player.autostart" ${settings.player.autostart ? 'checked' : ''}></div></label>
        <div class="row-item stack"><div class="grow">Start-up station<div class="meta wrap">When the Pi starts and when the schedule turns the music on</div></div>
            ${select('player.startupStationId', settings.player.startupStationId || '',
                [['', 'Last played']].concat(state.stations.map((s) => [s.id, s.name])))}</div>
        <div class="row-item"><div class="grow">Start-up volume<div class="meta wrap">${settings.player.startupVolume === null ? 'Goes back to the last volume set when the Pi starts' : 'Set when the Pi starts and when the schedule turns the music on'}</div></div>
            ${select('player.startupVolume', settings.player.startupVolume === null ? '' : String(settings.player.startupVolume),
                [['', 'Last used']].concat(Array.from({length: 20}, (_, i) => [String((i + 1) * 5), (i + 1) * 5 + '%'])))}</div>
        <div class="row-item"><div class="grow">Turn off after paused for (minutes, 0 = never)</div>
            <input type="number" min="0" max="1440" class="form-control form-control-sm" style="width:5.5em" value="${settings.player.autoStopPausedMinutes}" data-setting="player.autoStopPausedMinutes"></div>
        <label class="row-item"><div class="grow">Block explicit songs<div class="meta wrap">Pandora's filter, for every device on this account. Saves right away.</div></div>
            <div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" data-pandora="explicitFilter"
                ${local.pandora && local.pandora.explicitFilter ? 'checked' : ''} ${local.pandora ? '' : 'disabled'}></div></label>
        <div class="row-item"><div class="grow">Sound quality</div>
            ${select('player.audioQuality', settings.player.audioQuality, [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']])}</div>
        <label class="row-item"><div class="grow">Even out loud and quiet songs<div class="meta wrap">Uses Pandora's loudness data for each song</div></div>
            <div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" data-setting="player.volumeLevelling" ${settings.player.volumeLevelling ? 'checked' : ''}></div></label>
        <div class="row-item"><div class="grow">Internet connection<div class="meta wrap">Unreliable: buffers more and retries longer before giving up</div></div>
            ${select('player.network', settings.player.network, [['normal', 'Normal'], ['unreliable', 'Unreliable']])}</div>
        <div class="row-item"><div class="grow">Station order</div>
            ${select('player.stationSort', settings.player.stationSort, [['pandora', 'Pandora\'s'], ['name', 'A to Z']])}</div>
        <label class="row-item"><div class="grow">Keep a log file<div class="meta wrap">For debugging: saves the log in the data volume, with memory, load and power every 5 minutes, so it survives a restart or a hung Pi. Up to about 4 MB.</div></div>
            <div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" data-setting="debug.logFile" ${settings.debug.logFile ? 'checked' : ''}></div></label>
    </div>
    <p class="small mt-2" style="color:#5d7589">Saving a new sound quality, evening-out or connection setting restarts the music for a few seconds.</p>`;
}

// ------------------------------------------------------------------ sheets (dialogs)

function openSheet(title, html) {
    $('#sheet-body').innerHTML = `<div class="sheet-head"><h3>${esc(title)}</h3><button class="btn btn-sm btn-outline-light" data-act="sheet-close" aria-label="Close"><i class="bi bi-x-lg"></i></button></div>
        <div class="sheet-content">${html}</div>`;
    const d = $('#sheet');
    if (!d.open) d.showModal();
}

function closeSheet() {
    $('#sheet').close();
}

$('#sheet').addEventListener('click', (e) => {
    if (e.target.id === 'sheet') closeSheet(); // backdrop
});
$('#unlock').addEventListener('click', (e) => {
    if (e.target.id === 'unlock') $('#unlock').close();
});

async function stationSheet(id) {
    const st = state.stations.find((s) => s.id === id);
    if (!st) return;
    openSheet(st.name, '<div class="empty"><i class="bi bi-arrow-repeat spin"></i></div>');
    const details = await act(null, () => api('GET', '/stations/' + encodeURIComponent(id) + '/details'));
    renderStationSheet(st, details);
}

function renderStationSheet(st, details) {
    const seedIcon = {artist: 'person-fill', song: 'music-note-beamed', genre: 'broadcast'};
    const d = details || {seeds: [], thumbsUp: [], thumbsDown: []};
    const thumbs = (items, up) => items.length ? items.map((f) => `
        <div class="row-item"><i class="bi bi-hand-thumbs-${up ? 'up' : 'down'}-fill ${up ? 'text-success' : 'text-danger'}"></i>
            <div class="grow"><div class="name">${esc(f.name)}</div><div class="meta">${esc(f.artist)}</div></div>
            ${st.isShared ? '' : `<button class="icon" data-act="feedback-delete" data-admin data-arg="${esc(f.id)}" data-station="${esc(st.id)}" aria-label="Remove thumb"><i class="bi bi-x-lg"></i></button>`}</div>`).join('')
        : '<div class="empty">None</div>';
    openSheet(st.name, `
    <div class="d-flex gap-2 flex-wrap">
        <button class="btn btn-accent" data-act="play-station" data-arg="${esc(st.id)}"><i class="bi bi-play-fill"></i> Play</button>
        ${st.allowRename ? `<button class="btn btn-outline-light" data-act="station-rename" data-admin data-arg="${esc(st.id)}"><i class="bi bi-pencil"></i> Rename</button>` : ''}
        ${st.isQuickMix ? '' : `<button class="btn btn-outline-light" data-act="modes" data-arg="${esc(st.id)}"><i class="bi bi-sliders"></i> Mode</button>`}
        ${st.allowDelete ? `<button class="btn btn-outline-danger" data-act="station-delete" data-admin data-arg="${esc(st.id)}"><i class="bi bi-trash"></i> Delete</button>` : ''}
    </div>
    ${st.isShared ? `<div class="banner info mt-3"><i class="bi bi-people-fill"></i><div class="flex-grow-1">Someone shared this station with you. Make it your own copy to change what it's built from or remove thumbs.</div>
        <button class="btn btn-sm btn-accent" data-act="station-own" data-admin data-arg="${esc(st.id)}">Make it my own</button></div>` : ''}
    <label class="d-flex align-items-center gap-2 mt-3"><input type="checkbox" class="form-check-input m-0" data-quickmix="${esc(st.id)}" ${st.inQuickMix ? 'checked' : ''}> Include in shuffle (QuickMix)</label>
    <h2 class="section">Built from</h2>
    <div class="list">${d.seeds.map((s) => `
        <div class="row-item"><i class="bi bi-${seedIcon[s.kind] || 'music-note'}"></i>
            <div class="grow"><div class="name">${esc(s.name)}</div>${s.artist ? `<div class="meta">${esc(s.artist)}</div>` : ''}</div>
            ${d.seeds.length > 1 && !st.isShared ? `<button class="icon" data-act="seed-delete" data-admin data-arg="${esc(s.id)}" data-station="${esc(st.id)}" aria-label="Remove"><i class="bi bi-x-lg"></i></button>` : ''}</div>`).join('') || '<div class="empty">None</div>'}
    </div>
    ${st.allowAddMusic && !st.isShared ? `<form class="d-flex gap-2 mt-2" data-form="seed-search" data-station="${esc(st.id)}">
        <input type="search" class="form-control" name="q" placeholder="Add an artist or song" required autocomplete="off"><button class="btn btn-outline-light"><i class="bi bi-search"></i></button></form>
        <div id="seed-results"></div>` : ''}
    <h2 class="section">Thumbs up</h2><div class="list">${thumbs(d.thumbsUp, true)}</div>
    <h2 class="section">Thumbs down</h2><div class="list">${thumbs(d.thumbsDown, false)}</div>`);
}

async function genresSheet() {
    openSheet('Genre stations', '<div class="empty"><i class="bi bi-arrow-repeat spin"></i></div>');
    const genres = await act(null, () => api('GET', '/genres'));
    if (!genres) return closeSheet();
    openSheet('Genre stations', genres.map((c) => `
        <details class="mb-2"><summary class="py-2 fw-semibold">${esc(c.name)} <span class="meta">(${c.stations.length})</span></summary>
        <div class="list">${c.stations.map((g) => `<div class="row-item"><div class="grow"><div class="name">${esc(g.name)}</div></div>
            <button class="btn btn-sm btn-accent" data-act="create" data-admin data-arg="${esc(g.token)}" data-name="${esc(g.name)}">Create</button></div>`).join('')}</div></details>`).join(''));
}

// ------------------------------------------------------------------ settings editing

function editSettings(fn) {
    fn(local.schedule.settings);
    local.schedule.dirty = true;
    render();
}

async function saveSettings(button, quiet) {
    const result = await act(button, () => api('PUT', '/settings', local.schedule.settings), quiet ? null : 'Saved');
    if (result) {
        Object.assign(local.schedule, result, {dirty: false});
        render();
    }
    return result;
}

function setPath(obj, path, value) {
    const keys = path.split('.');
    const last = keys.pop();
    keys.reduce((o, k) => o[k], obj)[last] = value;
}

// ------------------------------------------------------------------ events

const RATE = {love: 1, ban: 2, tired: 3};
const handlers = {
    'modes': (b, id) => modesSheet(id),
    'nettest': async (b) => {
        b.innerHTML = '<i class="bi bi-arrow-repeat spin"></i> Testing...';
        const r = await act(b, () => api('POST', '/admin/nettest'));
        if (r) local.nettest = r;
        loadAdmin();
        render();
    },
    'logfile-clear': async (b) => {
        if (!confirm('Delete the saved log file?')) return;
        if (await act(b, () => api('DELETE', '/admin/logfile'), 'Cleared')) loadAdmin();
    },
    'log-filter': (b) => {
        local.adminProblems = b.checked;
        render();
    },
    'mode-set': async (b, modeId) => {
        const id = b.dataset.station;
        const r = await act(null, () => api('PUT', '/stations/' + encodeURIComponent(id) + '/mode', {modeId: Number(modeId)}));
        if (!r) return;
        const m = r.modes.find((x) => x.active);
        toast('Mode: ' + (m ? m.name : 'changed'));
        if (local.mode && local.mode.stationId === id) local.mode.name = m ? m.name : null;
        closeSheet();
        render();
    },
    'station-own': async (b, id) => {
        const r = await act(b, () => api('POST', '/stations/' + encodeURIComponent(id) + '/own'), 'It\'s your own station now');
        if (!r) return;
        // The new copy has a new id: wait for the updated station list, then show it
        for (let i = 0; i < 20 && !state.stations.some((x) => x.id === r.id); i++) await new Promise((ok) => setTimeout(ok, 150));
        stationSheet(r.id);
    },
    'shared-open': () => {
        openSheet('Add a shared station', `<form data-form="shared">
            <p class="small" style="color:#9fb3c4">Paste a Pandora station link someone shared (from Share → Copy link), or the long number at the end of it.</p>
            <input type="text" class="form-control mb-2" name="link" placeholder="https://www.pandora.com/station/play/..." required inputmode="url">
            <div class="d-grid"><button class="btn btn-accent">Add station</button></div></form>`);
        setTimeout(() => $('#sheet input').focus(), 50);
    },
    'history-rate-open': (b, at) => {
        const h = local.history.find((x) => x.at === at);
        if (!h) return;
        openSheet(h.title, `<div class="meta mb-3">${esc(h.artist)} &middot; ${esc(h.station)}</div>
            <div class="d-grid gap-2">
                <button class="btn btn-outline-light" data-act="history-rate" data-arg="love" data-at="${esc(at)}"><i class="bi bi-hand-thumbs-up-fill text-success"></i> Thumbs up</button>
                <button class="btn btn-outline-light" data-act="history-rate" data-arg="ban" data-at="${esc(at)}"><i class="bi bi-hand-thumbs-down-fill text-danger"></i> Thumbs down (never play it on this station)</button>
                <button class="btn btn-outline-light" data-act="history-rate" data-arg="tired" data-at="${esc(at)}"><i class="bi bi-moon-stars"></i> Tired of it (not for a month)</button>
            </div>`);
    },
    'history-rate': async (b, action) => {
        const at = b.dataset.at;
        const ok = await act(b, () => api('POST', '/history/rate', {at, action}), {love: 'Thumbs up', ban: 'Thumbs down', tired: 'Won\'t play for a month'}[action]);
        if (!ok) return;
        const h = local.history.find((x) => x.at === at);
        if (h) h.rating = RATE[action];
        closeSheet();
        render();
    },
    'unlock': () => unlock(),
    'unlock-close': () => $('#unlock').close(),
    'lock': () => (isLocked() ? unlock() : lockAgain()),
    'player': (b, arg) => act(b, () => api('POST', '/player/' + arg), arg === 'bookmark-song' ? 'Bookmarked' : null),
    'whistle': (b) => act(b, () => api('POST', '/whistle')),
    'whistle-preview': () => {
        if (whistlePreview && !whistlePreview.paused) {
            whistlePreview.pause();
        } else {
            whistlePreview = new Audio('/api/whistle/sound?t=' + Date.now());
            whistlePreview.addEventListener('ended', render);
            whistlePreview.play().catch((e) => toast('Could not play it here: ' + e.message, true));
        }
        render();
    },
    'whistle-upload': () => $('#whistle-file').click(),
    'whistle-reset': (b) => act(b, () => api('DELETE', '/whistle/sound'), 'Using the built-in whistle')
        .then((info) => { if (info) { local.whistle = info; render(); } }),
    'explain': async (b) => {
        local.explain = 'Asking Pandora...';
        render();
        const r = await act(b, () => api('GET', '/explain'));
        local.explain = r ? (r.text || 'Pandora didn\'t say') : null;
        render();
    },
    'upcoming': async (b) => {
        const r = await act(b, () => api('GET', '/upcoming'));
        if (r) {
            local.upcoming = r.songs;
            render();
        }
    },
    'create-from': (b, arg) => act(b, () => api('POST', '/stations', {fromCurrent: arg}), 'Creating station from this ' + arg + '...'),
    'play-station': async (b, arg, e) => {
        if (e.target.closest('[data-act="station-menu"]')) return;
        closeSheet();
        await act(null, () => api('POST', '/stations/' + encodeURIComponent(arg) + '/play'));
        location.hash = '#playing';
    },
    'station-menu': (b, arg) => stationSheet(arg),
    'genres': () => genresSheet(),
    'refresh-stations': (b) => act(b, () => api('POST', '/stations/refresh'), 'Stations refreshed'),
    'search-clear': () => {
        local.search = null;
        render();
    },
    'create': async (b, arg) => {
        const name = b.dataset.name;
        if (!confirm('Create a station from "' + name + '" and play it?')) return;
        const r = await act(b, () => api('POST', '/stations', {musicToken: arg}), 'Created ' + name);
        if (r) {
            local.search = null;
            closeSheet();
            location.hash = '#playing';
        }
    },
    'station-rename': async (b, arg) => {
        const st = state.stations.find((s) => s.id === arg);
        const name = prompt('New name for the station', st ? st.name : '');
        if (!name || !name.trim()) return;
        if (await act(b, () => api('PATCH', '/stations/' + encodeURIComponent(arg), {name: name.trim()}), 'Renamed')) closeSheet();
    },
    'station-delete': async (b, arg) => {
        const st = state.stations.find((s) => s.id === arg);
        if (!confirm('Delete "' + (st ? st.name : 'this station') + '" from your Pandora account? This can\'t be undone.')) return;
        if (await act(b, () => api('DELETE', '/stations/' + encodeURIComponent(arg)), 'Deleted')) closeSheet();
    },
    'seed-delete': async (b, arg) => {
        if (!confirm('Remove this from the station?')) return;
        if (await act(b, () => api('DELETE', '/seeds/' + encodeURIComponent(arg)))) stationSheet(b.dataset.station);
    },
    'feedback-delete': async (b, arg) => {
        if (await act(b, () => api('DELETE', '/feedback/' + encodeURIComponent(arg)), 'Thumb removed')) stationSheet(b.dataset.station);
    },
    'add-seed': async (b, arg) => {
        const id = b.dataset.station;
        const details = await act(b, () => api('POST', '/stations/' + encodeURIComponent(id) + '/seeds', {musicToken: arg}), 'Added ' + b.dataset.name);
        if (details) renderStationSheet(state.stations.find((s) => s.id === id), details);
    },
    'sheet-close': () => closeSheet(),
    'sched-day': (b, arg) => editSettings((s) => {
        const e = s.schedule[+arg];
        const day = +b.dataset.day;
        e.days = e.days.includes(day) ? e.days.filter((d) => d !== day) : e.days.concat(day).sort();
    }),
    'sched-delete': (b, arg) => editSettings((s) => s.schedule.splice(+arg, 1)),
    'sched-add': () => editSettings((s) => s.schedule.push({id: 'e' + Date.now(), enabled: true, time: '12:00', days: [1, 2, 3, 4, 5], action: 'whistle', text: '', skipHolidays: true})),
    'schedule-save': async (b) => {
        if (await saveSettings(b) && view === 'admin') loadAdmin();
    },
    'schedule-revert': () => {
        local.schedule = null;
        render();
    },
    'extra-delete': (b, arg) => editSettings((s) => { s.holidays.extra = s.holidays.extra.filter((d) => d !== arg); }),
    'announce-preset': (b, arg) => {
        const text = local.schedule.settings.announce.presets[+arg];
        const chime = $('[data-form="announce"] [name="chime"]');
        act(b, () => api('POST', '/announce', {text, chime: chime ? chime.checked : true}));
    },
    'preset-delete': async (b, arg) => {
        local.schedule.settings.announce.presets.splice(+arg, 1);
        await saveSettings(b, true);
    }
};

document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = handlers[el.dataset.act];
    if (!fn) return;
    e.preventDefault();
    fn(el, el.dataset.arg, e);
});

document.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-form]');
    if (!form) return;
    e.preventDefault();
    const data = new FormData(form);
    const button = form.querySelector('button');
    switch (form.dataset.form) {
        case 'unlock':
            await submitUnlock(form);
            break;
        case 'shared': {
            const r = await act(button, () => api('POST', '/stations', {shared: String(data.get('link')).trim()}));
            if (r) {
                toast('Added ' + r.name);
                closeSheet();
            }
            break;
        }
        case 'search': {
            const q = String(data.get('q')).trim();
            if (!q) return;
            local.search = {q, busy: true};
            form.querySelector('input').blur();
            render();
            const results = await act(null, () => api('GET', '/search?q=' + encodeURIComponent(q)));
            local.search = results ? {q, results} : null;
            render();
            break;
        }
        case 'seed-search': {
            const q = String(data.get('q')).trim();
            const id = form.dataset.station;
            const r = await act(button, () => api('GET', '/search?q=' + encodeURIComponent(q)));
            if (!r) return;
            const items = r.artists.slice(0, 5).map((a) => ({token: a.token, name: a.name, meta: 'Artist'}))
                .concat(r.songs.slice(0, 5).map((s) => ({token: s.token, name: s.name, meta: s.artist})));
            $('#seed-results').innerHTML = '<div class="list mt-2">' + (items.map((it) => `<div class="row-item"><div class="grow"><div class="name">${esc(it.name)}</div><div class="meta">${esc(it.meta)}</div></div>
                <button class="btn btn-sm btn-accent" data-act="add-seed" data-admin data-arg="${esc(it.token)}" data-name="${esc(it.name)}" data-station="${esc(id)}">Add</button></div>`).join('') || '<div class="empty">No matches</div>') + '</div>';
            break;
        }
        case 'announce': {
            const text = String(data.get('text')).trim();
            if (!text) return;
            const ok = await act(button, () => api('POST', '/announce', {text, chime: data.get('chime') === 'on'}));
            if (ok) form.reset();
            break;
        }
        case 'preset': {
            const text = String(data.get('text')).trim();
            if (!text || !local.schedule) return;
            local.schedule.settings.announce.presets.push(text);
            await saveSettings(button, true);
            break;
        }
        case 'extra-day': {
            const date = String(data.get('date'));
            if (!date) return;
            editSettings((s) => { if (!s.holidays.extra.includes(date)) s.holidays.extra.push(date); });
            break;
        }
        default:
            break;
    }
});

document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'whistle-file') {
        const file = t.files && t.files[0];
        t.value = '';
        if (!file) return;
        toast('Uploading ' + file.name + '…');
        act(null, () => api('PUT', '/whistle/sound', file), 'New whistle sound saved')
            .then((info) => { if (info) { local.whistle = info; render(); } });
        return;
    }
    if (t.id === 'volume') {
        act(null, () => api('PUT', '/volume', {volume: +t.value}));
        return;
    }
    if (t.dataset.quickmix) {
        const ids = state.stations.filter((s) => !s.isQuickMix && (s.id === t.dataset.quickmix ? t.checked : s.inQuickMix)).map((s) => s.id);
        act(t, () => api('PUT', '/quickmix', {ids}), t.checked ? 'Added to shuffle' : 'Removed from shuffle')
            .then((ok) => { if (ok === undefined) t.checked = !t.checked; });
        return;
    }
    if (t.dataset.pandora === 'explicitFilter') {
        const on = t.checked;
        act(t, () => api('PUT', '/pandora/settings', {explicitFilter: on}), on ? 'Explicit songs blocked' : 'Explicit songs allowed')
            .then((r) => {
                if (r) local.pandora = r;
                else t.checked = !on;
            });
        return;
    }
    if (!local.schedule) return;
    if (t.dataset.sched) {
        const i = +t.dataset.i;
        const key = t.dataset.sched;
        editSettings((s) => { s.schedule[i][key] = t.type === 'checkbox' ? t.checked : t.value; });
    } else if (t.dataset.holiday) {
        editSettings((s) => {
            const skip = new Set(s.holidays.skip);
            if (t.checked) skip.add(t.dataset.holiday); else skip.delete(t.dataset.holiday);
            s.holidays.skip = [...skip];
        });
    } else if (t.dataset.setting) {
        const value = t.type === 'checkbox' ? t.checked : t.tagName === 'SELECT' ? t.value : +t.value;
        if (t.dataset.autosave) {
            setPath(local.schedule.settings, t.dataset.setting, value);
            saveSettings(null, true);
        } else {
            editSettings((s) => setPath(s, t.dataset.setting, value));
        }
    }
});

document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.type !== 'range') return;
    const pct = t.id === 'volume' ? $('#vol-pct') : t.parentElement.querySelector('.pct');
    if (pct) pct.textContent = t.value + '%';
});

// ------------------------------------------------------------------ routing

function route() {
    const next = (location.hash || '#playing').slice(1);
    view = VIEWS[next] ? next : 'playing';
    if (view === 'history') local.history = null; // reload on visit
    if (view === 'schedule' && local.schedule && !local.schedule.dirty) loadSchedule(true);
    if (view === 'schedule' || view === 'admin') loadPandoraSettings();
    if (view === 'admin') loadAdmin();
    window.scrollTo(0, 0);
    render();
}

window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => {
    if (local.schedule && local.schedule.dirty) e.preventDefault();
});
route();
renderStatus();

if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
}
