#!/bin/bash
# Container start: writes the ALSA and pianobar config from the environment, schedules the
# whistle, optionally starts the music, then runs the Patiobar web server.
set -euo pipefail

: "${PANDORA_USER:?Set PANDORA_USER to your Pandora account email}"
: "${PANDORA_PASSWORD:?Set PANDORA_PASSWORD to your Pandora password}"

RUNTIME_DIR=${RUNTIME_DIR:-/run/patiobar}
PIANOBAR_FIFO=${PIANOBAR_FIFO:-$RUNTIME_DIR/ctl}
CONFIG_DIR=$HOME/.config/pianobar

mkdir -p "$RUNTIME_DIR" "$CONFIG_DIR"
[ -p "$PIANOBAR_FIFO" ] || mkfifo "$PIANOBAR_FIFO"
rm -f "$RUNTIME_DIR/pause"
echo 'PIANOBAR_STOPPED,,,,' > "$RUNTIME_DIR/currentSong"

# ALSA: share the card (dmix) so the whistle can play while pianobar holds it open, and convert
# any format (plug), e.g. the mono whistle. Mount your own /etc/asound.conf to replace this.
if [ ! -s /etc/asound.conf ]; then
  cat > /etc/asound.conf <<ALSA
pcm.!default {
  type plug
  slave.pcm "shared"
}
pcm.shared {
  type dmix
  ipc_key 1024
  ipc_perm 0666
  slave {
    pcm "hw:${ALSA_CARD:-0},0"
    rate 44100
    format S16_LE
    channels 2
  }
}
ctl.!default {
  type hw
  card ${ALSA_CARD:-0}
}
ALSA
fi

if ! aplay -l 2>/dev/null | grep -q '^card'; then
  echo "WARNING: no sound card found. Is /dev/snd passed to the container and the HiFiBerry overlay loaded?" >&2
fi

# pianobar reads this on every start, so it always matches the environment
{
  echo "user = $PANDORA_USER"
  echo "password = $PANDORA_PASSWORD"
  echo "audio_quality = ${PANDORA_AUDIO_QUALITY:-high}"
  [ -n "${PANDORA_STATION:-}" ] && echo "autostart_station = $PANDORA_STATION"
  echo "event_command = /app/eventcmd.sh"
  echo "fifo = $PIANOBAR_FIFO"
} > "$CONFIG_DIR/config"
chmod 600 "$CONFIG_DIR/config"

# Whistle schedule: cron expressions separated by ";" in the container's time zone (TZ)
if [ "${WHISTLE_ENABLED:-true}" = "true" ]; then
  : > /etc/patiobar-crontab
  IFS=';' read -ra schedules <<< "${WHISTLE_SCHEDULE:-0 9,12,17 * * 1-5;30 12 * * 1-5}"
  for schedule in "${schedules[@]}"; do
    schedule=$(echo "$schedule" | xargs)
    [ -n "$schedule" ] && echo "$schedule /usr/local/bin/whistle" >> /etc/patiobar-crontab
  done
  echo "Whistle schedule (${TZ:-UTC}):"; sed 's/^/  /' /etc/patiobar-crontab
  supercronic -quiet /etc/patiobar-crontab &
fi

if [ "${AUTOSTART:-true}" = "true" ]; then
  (sleep 3 && /app/patiobar.sh start) &
fi

cd /app
exec node index.js
