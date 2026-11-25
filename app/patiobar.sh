#!/bin/bash
# Starts, stops and controls pianobar. Used by the web server (index.js) and the whistle.
#
# Exit status of status-pianobar is inverted for index.js: 1 = running, 0 = stopped.
# "playing" exits 0 when pianobar is running and not paused.

RUNTIME_DIR=${RUNTIME_DIR:-/run/patiobar}
FIFO=${PIANOBAR_FIFO:-$RUNTIME_DIR/ctl}
CURRENT_SONG=$RUNTIME_DIR/currentSong
PAUSE_FILE=$RUNTIME_DIR/pause

running() { pidof pianobar > /dev/null; }

mark_stopped() { echo 'PIANOBAR_STOPPED,,,,' > "$CURRENT_SONG"; }

# Writing to the fifo blocks until pianobar reads it, so give up after a few seconds
send() {
  running || return 1
  timeout 5 bash -c 'printf %s "$1" > "$2"' _ "$1" "$FIFO"
}

case "$1" in
  start)
    running && exit 0
    rm -f "$PAUSE_FILE"
    cd ~ && setsid pianobar < /dev/null > /dev/null 2>&1 &
    exit 0
    ;;
  stop-pianobar)
    running || { mark_stopped; exit 0; }
    echo quitting pianobar
    send q
    for _ in 1 2 3 4 5; do running || break; sleep 1; done
    running && echo killing pianobar && pkill -x pianobar
    rm -f "$PAUSE_FILE"
    mark_stopped
    exit 0
    ;;
  status-pianobar)
    running && exit 1
    mark_stopped
    exit 0
    ;;
  playing)
    running && [ ! -e "$PAUSE_FILE" ]
    ;;
  pause)
    send S && touch "$PAUSE_FILE"
    ;;
  resume)
    send P && rm -f "$PAUSE_FILE"
    ;;
  *)
    echo "Usage: $0 {start|stop-pianobar|status-pianobar|playing|pause|resume}" >&2
    exit 3
    ;;
esac
