# Patiobar: Pandora (pianobar) with a web remote, plus the shop's factory whistle.
# Built for the Raspberry Pi (arm64 / arm/v7) and PCs (amd64) by publish.sh.
FROM node:22-alpine

RUN apk add --no-cache pianobar alsa-utils bash curl tini supercronic tzdata util-linux-misc

ENV TZ=America/New_York \
    PORT=3000 \
    RUNTIME_DIR=/run/patiobar \
    PIANOBAR_FIFO=/run/patiobar/ctl \
    MIXER_CONTROL=Digital \
    ALSA_CARD=0

WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY app/ ./
COPY sounds/ ./sounds/
COPY docker/libao.conf /etc/libao.conf
COPY docker/entrypoint.sh /usr/local/bin/entrypoint
COPY docker/whistle /usr/local/bin/whistle
COPY VERSION ./

# Station list and pianobar state survive container rebuilds
VOLUME /root/.config/pianobar
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/" || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/entrypoint"]
