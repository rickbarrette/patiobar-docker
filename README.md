# Patiobar

The shop radio: Pandora through a HiFiBerry Amp2 on a Raspberry Pi, with a phone-friendly web remote, and the
factory whistle that marks the start and end of the work day.

- **Music**: [pianobar](https://github.com/PromyLOPh/pianobar) plays Pandora; the web remote is our fork of
  [Patiobar](https://github.com/topkecleon/Patiobar) (MIT, see [app/LICENSE](app/LICENSE)), kept in [app/](app/).
- **Whistle**: Mon–Fri at 09:00, 12:00, 12:30 and 17:00 Eastern it pauses the music, turns the amp up, plays
  [sounds/whistle.wav](sounds/whistle.wav), puts the volume back and resumes.
- **Deployment**: one Docker image (`barrettefab/patiobar`), run as a Portainer stack with Traefik in front, so a
  dead SD card means: flash, set up the host, deploy the stack.

Host: `ubuntu@radio`, 192.168.0.2 on the shop network. Web remote: <http://radio/> or <http://192.168.0.2/>.

## Rebuilding the Pi

### 1. Flash and boot

Flash Ubuntu Server (64-bit) for Raspberry Pi with Raspberry Pi Imager: host name `radio`, user `ubuntu`, SSH
enabled. Give it 192.168.0.2 (DHCP reservation on the router, or a static address in netplan).

### 2. Turn on the HiFiBerry Amp2

Edit the boot config (`/boot/firmware/config.txt` on Ubuntu; `/boot/config.txt` on older Raspberry Pi OS):

```ini
# Remove (or comment out) the onboard audio:
#dtparam=audio=on

# Keep HDMI from registering a sound card:
dtoverlay=vc4-kms-v3d,noaudio

# Amp2 on kernel 6.1.77 or newer (check with: uname -r).
# On older kernels use dtoverlay=hifiberry-dacplus instead.
dtoverlay=hifiberry-dacplus-std
```

Reboot, then check that the Amp2 is the first card (card 0) and has the `Digital` volume control:

```sh
aplay -l                 # card 0: sndrpihifiberry [snd_rpi_hifiberry_dacplus] ...
amixer -c 0 sget Digital
```

Nothing else is needed on the host: no `asound.conf`, pianobar, node or cron. The container brings its own.

If the card doesn't show up: add `dtdebug=1` to config.txt, reboot and read `dmesg`. If it shows up as a card
other than 0, set `ALSA_CARD` (below) to its number or name.

### 3. Install Docker and the Portainer agent

```sh
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu

sudo docker run -d -p 9001:9001 --name portainer_agent --restart=always \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /var/lib/docker/volumes:/var/lib/docker/volumes \
  portainer/agent:latest
```

In Portainer: **Environments → Add environment → Docker Standalone → Agent**, address `192.168.0.2:9001`.

### 4. Deploy the stack

In Portainer, on the radio environment: **Stacks → Add stack → Repository**:

- Repository URL: `https://gitea.rickbarrette.org/ricky/patiobar`, reference `refs/heads/master`
- Compose path: `docker-compose.yml`
- Environment variables: at least `PANDORA_USER` and `PANDORA_PASSWORD` (see below)

Deploy. Traefik answers on port 80 and the music starts on its own.

Without Portainer, the same thing from a checkout on the Pi: `cp .env.example .env`, fill it in,
`docker compose up -d`.

## Settings

Set these as the stack's environment variables in Portainer (or in `.env`). Only the first two are required.

| Variable | Default | |
|---|---|---|
| `PANDORA_USER` | | Pandora account email |
| `PANDORA_PASSWORD` | | Pandora password |
| `PANDORA_STATION` | none | Station to start on: the number at the end of the station's pandora.com URL |
| `AUTOSTART` | `true` | Start the music when the container starts |
| `TZ` | `America/New_York` | Time zone for the whistle schedule (handles daylight saving) |
| `WHISTLE_ENABLED` | `true` | Run the whistle schedule |
| `WHISTLE_SCHEDULE` | `0 9,12,17 * * 1-5;30 12 * * 1-5` | Cron expressions separated by `;` |
| `WHISTLE_VOLUME` | `90%` | Amp level while the whistle plays |
| `PATIOBAR_TAG` | `latest` | Image version to run, e.g. `2026.11.0` |
| `ALSA_CARD` | `0` | Sound card number or name, if the Amp2 isn't card 0 (add it to the compose file's `environment`) |
| `INACTIVITY_MINUTES` | `30` | Stop the music after this long without a new song (left paused); `0` = never (add to `environment`) |

The station list and pianobar's state live in the `pianobar` volume, so they survive redeploys.

## Using it

- **Web remote**: play/pause, skip, love/ban, volume (drives the amp), stations; the ☰ menu starts/stops
  pianobar and has **Blow whistle**.
- **Whistle by hand**: `docker exec patiobar whistle`. It runs one at a time and always puts the volume back, even if playback fails.
- **Logs**: Portainer's container logs, or `docker logs -f patiobar`. They show the whistle schedule at
  start and a line for every whistle.
- **Traefik dashboard**: <http://192.168.0.2:8080/> (no login; it's only reachable on the shop network).

## Updating

Portainer: open the stack and **Pull and redeploy** (tick *Re-pull image*). Or on the Pi:
`docker compose pull && docker compose up -d`.

## Development

```
app/                 Patiobar fork: index.js (web server), patiobar.sh (pianobar control), eventcmd.sh, views/
docker/entrypoint.sh writes the ALSA and pianobar config from the environment, schedules the whistle, starts node
docker/whistle       the whistle
sounds/whistle.wav   the whistle sound (any format ALSA's plug can convert)
```

How it fits together: node (`index.js`) serves the remote on port 3000 and starts and stops pianobar through
`patiobar.sh`. Commands go to pianobar through the fifo `/run/patiobar/ctl`; pianobar reports each new song
back through `eventcmd.sh`, which POSTs to the server. ALSA is set up with `dmix`, so the whistle can play
while a paused pianobar still holds the card open.

Build and try it locally (no sound card needed to start it; audio fails without one):

```sh
docker build -t patiobar:dev .
docker run --rm -p 3000:3000 -e PANDORA_USER=... -e PANDORA_PASSWORD=... patiobar:dev
```

Release:

1. Bump [VERSION](VERSION) (`YYYY.MM.N`) and add a section to [CHANGELOG.md](CHANGELOG.md).
2. Commit, `git tag <version>`, push the branch and the tag.
3. `./publish.sh` builds arm64, arm/v7 and amd64 and pushes `barrettefab/patiobar:<version>` and `:latest`.
