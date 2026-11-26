# Patiobar: the shop radio. Pandora (pianobar) with a web remote, schedule, whistle and spoken
# announcements. Built for the Raspberry Pi (arm64 / arm/v7) and PCs (amd64) by publish.sh.

# Piper text-to-speech: prebuilt binary + a US English voice, per architecture
FROM debian:trixie-slim AS piper
ARG TARGETARCH
ARG PIPER_RELEASE=2023.11.14-2
# en_US-ljspeech: trained on the public-domain LJ Speech dataset (the lessac voices are research-only)
ARG PIPER_VOICE=en/en_US/ljspeech/medium/en_US-ljspeech-medium
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN set -eux; \
    case "$TARGETARCH" in amd64) arch=x86_64 ;; arm64) arch=aarch64 ;; arm) arch=armv7l ;; *) echo "no piper for $TARGETARCH"; exit 1 ;; esac; \
    curl -fsSL "https://github.com/rhasspy/piper/releases/download/$PIPER_RELEASE/piper_linux_$arch.tar.gz" | tar -xz -C /opt; \
    curl -fsSL -o /opt/piper/voice.onnx "https://huggingface.co/rhasspy/piper-voices/resolve/main/$PIPER_VOICE.onnx"; \
    curl -fsSL -o /opt/piper/voice.onnx.json "https://huggingface.co/rhasspy/piper-voices/resolve/main/$PIPER_VOICE.onnx.json"

# Debian's own Node.js (20.x): the official node images have no 32-bit ARM build on trixie.
# openssl-provider-legacy supplies Blowfish for the Pandora API; mpg123 converts uploaded MP3 whistles to WAV.
FROM debian:trixie-slim
ARG PIPER_RELEASE=2023.11.14-2
RUN apt-get update \
    && apt-get install -y --no-install-recommends nodejs npm openssl-provider-legacy \
       pianobar alsa-utils mpg123 ca-certificates curl tini tzdata \
    && rm -rf /var/lib/apt/lists/*
COPY --from=piper /opt/piper /opt/piper

ENV NODE_ENV=production \
    NODE_OPTIONS=--openssl-legacy-provider \
    TZ=America/New_York \
    PORT=3000 \
    DATA_DIR=/data \
    XDG_CONFIG_HOME=/data/config \
    MIXER_CONTROL=Digital \
    ALSA_CARD=0 \
    PIPER_BIN=/opt/piper/piper \
    PIPER_VOICE=/opt/piper/voice.onnx \
    PIPER_RELEASE=$PIPER_RELEASE \
    PIPER_VOICE_NAME=en_US-ljspeech-medium

WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY app/ ./
COPY sounds/ ./sounds/
COPY dev/ /dev-tools/
COPY docker/entrypoint.sh /usr/local/bin/entrypoint
COPY VERSION CHANGELOG.md LICENSE ./
RUN ln -s /app/bin/whistle /usr/local/bin/whistle && ln -s /app/bin/announce /usr/local/bin/announce

# Settings, play history, station list and pianobar's state survive container rebuilds
VOLUME /data
EXPOSE 3000
# Tolerant on purpose: Traefik stops routing to an unhealthy container, and speech synthesis can stall a Pi
# for a while, so it takes about 2.5 minutes of failures to mark it unhealthy
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=5 \
  CMD curl -sf -o /dev/null "http://127.0.0.1:${PORT}/api/state" || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint"]
