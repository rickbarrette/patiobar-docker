#!/bin/bash
# Container start: sets up ALSA and libao for the sound card, then runs the Patiobar server,
# which runs pianobar, the schedule and announcements.
set -euo pipefail

mkdir -p "$DATA_DIR"

# ALSA: share the card (dmix) so the whistle and announcements can play while pianobar holds it
# open, and convert any format (plug). Mount your own /etc/asound.conf to replace this.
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
    pcm "hw:${ALSA_CARD},0"
    rate 44100
    format S16_LE
    channels 2
  }
}
ctl.!default {
  type hw
  card ${ALSA_CARD}
}
ALSA
fi

printf 'default_driver=%s\nquiet\n' "${LIBAO_DRIVER:-alsa}" > /etc/libao.conf

if ! aplay -l 2>/dev/null | grep -q '^card'; then
  # Without a card pianobar fails every song and races on to the next, burning through Pandora's songs,
  # so the server won't start the music (the fake Pandora below plays silently and is fine)
  echo "WARNING: no sound card found. Is /dev/snd passed to the container and the HiFiBerry overlay loaded?" >&2
  export NO_SOUND_CARD=true
fi

# Development: a fake Pandora on 127.0.0.1 and silent audio (see dev/README.md)
if [ "${FAKE_PANDORA:-false}" = "true" ]; then
  printf 'default_driver=null\nquiet\n' > /etc/libao.conf
  node /dev-tools/fake-pandora.js &
  sleep 1
fi

cd /app
exec node index.js
