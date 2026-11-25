/* jshint esversion:8, node: true */

'use strict';

// add timestamps in front of log messages
require('console-stamp')(console, {
    metadata: function () {
        return ('[' + process.memoryUsage().rss + ']');
    },
    colors: {
        stamp: 'yellow',
        label: 'white',
        metadata: 'green'
    }
});

const
    express = require('express'),
    app = express(),
    server = require('http').createServer(app),
    io = require('socket.io')(server),
    fs = require('fs'),
    path = require('path'),
    child_process = require('child_process'),

    inactivityThreshold = parseInt(process.env.INACTIVITY_MINUTES || '30', 10), // 0 = never stop
    listenPort = parseInt(process.env.PORT || '3000', 10),
    runtimeDir = process.env.RUNTIME_DIR || '/run/patiobar',
    fifo = process.env.PIANOBAR_FIFO || path.join(runtimeDir, 'ctl'),
    mixerControl = process.env.MIXER_CONTROL || 'Digital',

    patiobarCtl = path.join(__dirname, 'patiobar.sh'),
    whistleCmd = process.env.WHISTLE_COMMAND || '/usr/local/bin/whistle',
    stationList = path.join(process.env.HOME, '.config/pianobar/stationList'),
    currentSongFile = path.join(runtimeDir, 'currentSong'),
    pausePlayTouchFile = path.join(runtimeDir, 'pause'),

    pianobarOffImageURL = '',
    songTemplate = Object.freeze({
        artist: '', title: '', album: '',
        coverArt: pianobarOffImageURL, rating: '',
        stationName: '', songStationName: '', isplaying: false, isrunning: false
    });

let inactivity = 0;
let currentVolume = readVolume();
let newVolume = currentVolume;

app.use(express.static(path.join(__dirname, 'views')));

function isPianobarPlaying() {
    return !fs.existsSync(pausePlayTouchFile);
}

// patiobar.sh status-pianobar exits non-zero when pianobar is running
function isPianobarRunning(notify = true) {
    const pb_status = child_process.spawnSync(patiobarCtl, ['status-pianobar']);
    const result = pb_status.status !== 0;
    if (!result && notify) {
        notifyStopped();
    }
    return result;
}

function readCurrentSong() {
    if (fs.existsSync(currentSongFile)) {
        const a = fs.readFileSync(currentSongFile).toString().split(',,,');
        if (a[0] === 'PIANOBAR_STOPPED') {
            return Object.assign({}, songTemplate);
        }
        return {
            artist: a[0],
            title: a[1],
            album: a[2],
            coverArt: a[3],
            rating: a[4],
            stationName: a[5],
            songStationName: a[6],
            isplaying: isPianobarPlaying(),
            isrunning: isPianobarRunning()
        };
    }
    console.error('No current song file');
    return Object.assign({}, songTemplate);
}

function clearFIFO() {
    try {
        child_process.spawnSync('dd', ['if=' + fifo, 'iflag=nonblock', 'of=/dev/null']);
    } catch (err) {
        console.error('EAGAIN type errors happen often (resource not available): ' + err.message);
    }
}

// Hardware volume of the sound card, in percent (amixer -M: the scale people hear)
function readVolume() {
    try {
        const out = child_process.execFileSync('amixer', ['-M', 'sget', mixerControl]).toString();
        const match = out.match(/\[(\d+)%\]/);
        if (match) return parseInt(match[1], 10);
    } catch (err) {
        console.error('Could not read volume of mixer control "' + mixerControl + '": ' + err.message);
    }
    return 0;
}

function volume(action) {
    switch (action) {
        case 'up':
            if (newVolume < 100) newVolume++;
            break;
        case 'down':
            if (newVolume > 0) newVolume--;
            break;
        case 'get':
            return {'volume': currentVolume};
        default: {
            const parsed = parseInt(action, 10);
            if (isNaN(parsed)) {
                console.error('error parsing new volume: ' + action);
            } else {
                newVolume = Math.max(0, Math.min(100, parsed));
            }
        }
    }
    return {'volume': newVolume};
}

function setVolume() {
    if (newVolume === currentVolume) return;
    currentVolume = newVolume;
    try {
        child_process.execFileSync('amixer', ['-q', '-M', 'sset', mixerControl, currentVolume + '%']);
        console.info('volume set to ' + currentVolume + '%');
    } catch (err) {
        console.error('Could not set volume: ' + err.message);
    }
}

function PidoraCTL(action) {
    // Opening a fifo for writing blocks until pianobar reads it, so only write while it runs
    if (!isPianobarRunning(false)) {
        console.warn('pianobar is not running; ignoring command ' + JSON.stringify(action));
        return;
    }
    fs.open(fifo, 'w', function (error, fd) {
        if (error) {
            console.error('Error opening fifo: ' + error);
            return;
        }
        const buf = Buffer.from(action);
        fs.write(fd, buf, 0, buf.length, null, function (error, written) {
            fs.close(fd, function (err) {
                if (err) console.error('Error closing fifo: ' + err);
            });
            if (error) {
                console.error('Error writing to fifo: ' + error);
            } else if (written === buf.length) {
                console.info(action.trim() + ' has been written successfully!');
            } else {
                console.error('Error: Only wrote ' + written + ' out of ' + buf.length + ' bytes to fifo.');
            }
        });
    });
    // pianobar has no pause/play events, so track it here (the whistle does the same)
    switch (action) {
        case 'S':
            fs.closeSync(fs.openSync(pausePlayTouchFile, 'a'));
            break;
        case 'P':
            fs.unlink(pausePlayTouchFile, () => {});
            break;
    }
}

function ProcessCTL(action) {
    switch (action) {
        case 'start':
            if (isPianobarRunning()) {
                console.info('Pianobar is already running');
                return;
            }
            console.info('Starting Pianobar');
            io.emit('start', Object.assign({}, songTemplate, {
                title: 'pianobar is starting...',
                artist: ' '
            }));
            try {
                fs.unlink(pausePlayTouchFile, () => {});
                const pb_start = child_process.spawnSync(patiobarCtl, ['start']);
                if (pb_start.status !== 0) { // noinspection ExceptionCaughtLocallyJS
                    throw pb_start.error || new Error('patiobar.sh start exited ' + pb_start.status);
                }
            } catch (err) {
                console.error(err);
            }
            break;

        case 'stop':
            io.emit('stop', songTemplate);
            if (!isPianobarRunning()) {
                console.info('Pianobar is not running, so no need to stop');
                return;
            }
            console.info('Stopping Pianobar');
            try {
                const pb_stop = child_process.spawnSync(patiobarCtl, ['stop-pianobar']);
                if (pb_stop.status !== 0) { // noinspection ExceptionCaughtLocallyJS
                    throw pb_stop.error || new Error('patiobar.sh stop-pianobar exited ' + pb_stop.status);
                }
            } catch (err) {
                console.error(err);
                return;
            }
            notifyStopped();
            break;

        case 'whistle':
            console.info('Blowing the whistle');
            child_process.execFile(whistleCmd, function (err, stdout, stderr) {
                if (stdout) console.info(stdout.trim());
                if (err) console.error('whistle failed: ' + (stderr || err.message).trim());
                refresh();
            });
            break;

        // try to inform clients when patiobar is shutting down
        case 'patiobar-stopping':
            io.emit('stop', songTemplate);
            console.info('Stopping Patiobar');
            break;

        default:
            console.warn('Unrecognized process action: ' + action);
            break;
    }
}

function readStations() {
    if (fs.existsSync(stationList)) {
        return {'stations': fs.readFileSync(stationList).toString().split('\n')};
    }
    console.error('cannot find: ' + stationList);
    return '';
}

let socketlist = [];

function removeSocket(socket, user_id) {
    if (socketlist.includes(socket)) {
        socketlist.splice(socketlist.indexOf(socket), 1);
    } else {
        console.warn('Socket was not in active list when disconnecting: ', user_id);
    }
}

io.on('connection', function (socket) {
    const user_id = socket.request.connection.remoteAddress + ':' + socket.request.connection.remotePort + ' | ' + socket.id;
    socket.user_id = user_id;

    socketlist.push(socket);
    console.info('A user connected', user_id);

    socket.emit('start', readCurrentSong());
    socket.emit('stations', readStations());
    socket.emit('volume', volume('get'));

    socket.on('disconnect', function () {
        console.info('User disconnected (client closed)', user_id);
        removeSocket(socket, user_id);
    });

    socket.on('process', function (data) {
        console.info('User request:', data, user_id);
        ProcessCTL(data.action);
    });

    socket.on('query', function (data) {
        console.info('User request:', data, user_id);
        switch (data.query) {
            case 'currentSong':
            case 'currentStation':
                socket.emit('query', readCurrentSong());
                break;
            case 'allStations':
                socket.emit('query', readStations());
                break;
            case 'volume':
                socket.emit('volume', volume('get'));
                break;
            default:
                console.warn('Unknown request');
                break;
        }
    });

    socket.on('action', function (data) {
        console.info('User request:', data, user_id);
        const action = data.action.substring(0, 1);
        // rebroadcast changes so all clients know the action was taken
        io.emit('action', {action: action});
        switch (action) {
            case '(':
                io.emit('volume', volume('down'));
                return;
            case ')':
                io.emit('volume', volume('up'));
                return;
            case 'v':
                io.emit('volume', volume(data.action.substring(1)));
                return;
        }
        PidoraCTL(action);
    });

    socket.on('changeStation', function (data) {
        console.info('User request:', data, user_id);
        if (!isPianobarRunning()) {
            ProcessCTL('start');
        }
        PidoraCTL('s' + data.stationId + '\n');
        refresh();
    });
});

app.get('/inactivity', function (request, response) {
    response.send('Inactivity: ' + inactivity + '/' + inactivityThreshold + ' minutes.\n');
});

app.get('/refresh', function (request, response) {
    refresh();
    response.send('refreshed clients\n');
});

// triggered by eventcmd.sh when a song starts
app.post('/start', function (request, response) {
    const q = request.query;
    io.emit('stations', readStations());
    io.emit('start', {
        artist: q.artist,
        title: q.title,
        album: q.album,
        coverArt: q.coverArt,
        rating: q.rating,
        stationName: q.stationName,
        songStationName: q.songStationName,
        isplaying: isPianobarPlaying(),
        isrunning: isPianobarRunning()
    });
    inactivity = 0;
    response.send(q);
});

app.post('/lovehate', function (request, response) {
    inactivity = 0;
    io.emit('lovehate', {rating: request.query.rating});
    response.send(request.query);
});

function notifyStopped() {
    fs.writeFile(currentSongFile, 'PIANOBAR_STOPPED,,,,', function (err) {
        if (err) console.error(err);
    });
}

function refresh() {
    const isRunning = isPianobarRunning(false);
    if (isRunning) inactivity = 0;
    io.emit(isRunning ? 'start' : 'stop', readCurrentSong());
    io.emit('stations', readStations());
    io.emit('volume', volume('get'));
}

// Stop pianobar after a stretch with no new songs (e.g. left paused), so it isn't streaming to nobody
function inactivityTracker() {
    if (inactivityThreshold <= 0) return;
    inactivity = Math.min(inactivity + 1, 1000000);
    if (inactivity >= inactivityThreshold && inactivity <= inactivityThreshold + 2) { // try to stop 3 times
        ProcessCTL('stop');
    }
}

function shutdown() {
    ProcessCTL('patiobar-stopping');
    io.close();
    server.close();
    process.exit(0);
}

setInterval(setVolume, 500); // twice a second
setInterval(inactivityTracker, 1000 * 60); // once a minute

['SIGINT', 'SIGTERM'].forEach((signal) => process.on(signal, shutdown));
process.on('SIGHUP', function () {
    console.info('Connected clients: ' + socketlist.length);
    socketlist.forEach((socket) => console.info(' status: ', socket.user_id, socket.connected));
});

server.listen(listenPort, function () {
    console.info('Patiobar listening on port ' + listenPort + ' (volume ' + currentVolume + '%)');
});
