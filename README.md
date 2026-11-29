# Patiobar

The shop radio: Pandora through a HiFiBerry Amp2 on a Raspberry Pi, run from a phone app, plus the factory
whistle that marks the work day and spoken announcements over the speakers.

- **Music**: [pianobar](https://github.com/PromyLOPh/pianobar) plays Pandora. The web remote started as a fork of
  [Patiobar](https://github.com/topkecleon/Patiobar) and has since been rewritten, in [app/](app/) (see
  [Credits](#credits)).
- **Stations**: create them (search an artist, song or genre, or from what's playing), rename, delete, edit what
  they're built from and their thumbs, and pick which go in the shuffle (QuickMix).
- **Schedule**: the whistle (Mon–Fri 09:00, 12:00, 12:30, 17:00 Eastern by default), music on/off and
  announcements at set times, skipping the holidays the shop takes off. Edited in the app.
- **Announcements**: type something and the Pi says it (offline text-to-speech), with a chime; saved quick phrases.
  The music pauses and resumes around it, like the whistle.
- **Phone app**: add it to the home screen (see [Using it](#using-it)).
- **Deployment**: one Docker image (`barrettefab/patiobar`), run as a Portainer stack with Traefik in front, so a
  dead SD card means: flash, set up the host, deploy the stack.

Web remote: `http://<pi-address>/` (or the Pi's host name), or over [HTTPS](#https) when that's set up. Below,
`<pi-address>` is the Pi's fixed address on your network.

<p>
  <img src="docs/screenshots/01-playing.png" width="200" alt="Playing">
  <img src="docs/screenshots/03-stations.png" width="200" alt="Stations">
  <img src="docs/screenshots/06-schedule.png" width="200" alt="Schedule">
  <img src="docs/screenshots/08-admin.png" width="200" alt="Admin settings">
</p>

More in [docs/screenshots](docs/screenshots/): this song, station options, history and announcements.

## Rebuilding the Pi

### 1. Flash and boot

Flash Ubuntu Server (64-bit) for Raspberry Pi with Raspberry Pi Imager: pick a host name (e.g. `radio`), user
`ubuntu`, SSH enabled. Give it a fixed address (DHCP reservation on the router, or a static address in netplan).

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

In Portainer: **Environments → Add environment → Docker Standalone → Agent**, address `<pi-address>:9001`.

### 4. Deploy the stack

In Portainer, on the radio environment: **Stacks → Add stack → Repository**:

- Repository URL: `https://github.com/rickbarrette/patiobar-docker`, reference `refs/heads/master`
- Compose path: `docker-compose.yml` (plain HTTP), or `docker-compose.https.yml` for [HTTPS](#https)
- Environment variables: at least `PANDORA_USER` and `PANDORA_PASSWORD` (see below), plus the HTTPS ones if you
  use that file

Deploy. Traefik answers on port 80 (and 443 with HTTPS) and the music starts on its own.

Without Portainer, the same thing from a checkout on the Pi: `cp .env.example .env`, fill it in,
`docker compose up -d`.

## Settings

The stack's environment variables (Portainer, or `.env`) hold only what the app can't:

| Variable | Default | |
|---|---|---|
| `PANDORA_USER` | | Pandora account email (required) |
| `PANDORA_PASSWORD` | | Pandora password (required) |
| `PANDORA_STATION` | first station | Station for the very first start: the number at the end of its pandora.com URL. After that the radio remembers the last station played, or plays the **Start-up station** picked on the Admin screen. |
| `TZ` | `America/New_York` | Time zone for the schedule (handles daylight saving) |
| `ADMIN_PASSWORD` | none | Locks settings, announcements, stations and thumbs behind a password ([Admin password](#admin-password)). Blank = nothing locked. |
| `WEBHOOK_TOKEN` | none | Secret that [Home Assistant](#home-assistant) must send to `/hook`. Blank = no check. |
| `PATIOBAR_TAG` | `latest` | Image version to run, e.g. `2026.11.4` |

Rarely needed (add to the compose file's `environment`): `ALSA_CARD` (default `0`; the Amp2's card number or name
if it isn't card 0), `MIXER_CONTROL` (default `Digital`, the Amp2's volume control),
`PANDORA_AUDIO_QUALITY` (`high`, `medium` or `low`: only the starting value, after that it's set in the app).

Everything else is in the app: the **Schedule** tab (times, days, holidays, the whistle's sound and volume), the **Admin**
screen (⚙ in the top bar: auto-start, start-up station and volume, turning off after being left paused, blocking
explicit songs, sound quality, evening out loud and quiet songs, an unreliable-internet mode, station order, and a
log file for debugging) and the **Announce** tab (quick phrases, chime, volume). It's saved in the `data`
volume with the play history and pianobar's state, so it survives redeploys and image updates.

## Using it

- **Install it on a phone**: open <http://radio/> (with [HTTPS](#https) set up, it redirects to the HTTPS name) and
  - iPhone (Safari): Share → *Add to Home Screen*. It opens full screen like an app.
  - Android (Chrome): ⋮ → *Install app* over HTTPS. Over plain HTTP, *Add to Home screen* only makes a shortcut.
- **Playing**: play/pause, skip, thumbs up/down, tired of it (not for a month), volume (drives the amp), why this
  song, up next, bookmark, start a station from this song or artist, turn the radio on/off, blow the whistle, and
  the station's **mode**: Pandora's My Station, Crowd Faves, Deep Cuts, Discovery, Newly Released, Artist Only and
  so on (the list depends on the station). Picking a mode starts it right away, and anyone can change it, like
  switching stations.
- **Stations**: tap to play; ⋮ for rename, delete, shuffle, and what the station is built from (add or remove
  artists and songs, remove thumbs). Search at the top to create one, browse Pandora's genre stations, or
  **Add from link** to paste a station someone shared with you. A shared station plays as-is; **Make it my own**
  (or renaming it) turns it into your own copy so you can edit what it's built from.
- **History**: every song played, by day, with its thumbs and a link to Pandora. Songs that finished since the
  radio last started (the last 20) have a 👍 button to thumb them up or down or mark them tired. Songs someone
  skipped are marked *Skipped*, so you can see what the shop doesn't like.
- **Start-up station and volume** (Admin screen): what plays, and how loud, when the Pi starts and when the
  schedule turns the music on. **Last played** and **Last used** (the defaults) pick up where it left off; the
  radio remembers the last volume set from the remote or Home Assistant, since a reboot resets the sound card.
- **Block explicit songs** (Admin screen) is Pandora's own filter: it applies to every device using this
  Pandora account, and kicks in from the next batch of songs Pandora sends (within a few songs).
- **Schedule**: what runs when; changes take effect when you press *Save*.
- **Whistle sound** (Schedule tab): ▶ plays the current whistle on your phone, **Test whistle** over the
  speakers. **Upload a sound** to use your own (WAV or MP3, up to 30 seconds and 10 MB; MP3s are converted to WAV).
  It's kept in the `data` volume, so it survives updates; **Use the built-in whistle** goes back.
- **Announce**: type and press *Announce*, or tap a quick phrase.
- **From a shell**: `docker exec patiobar whistle`, `docker exec patiobar announce "Customer at the front desk"`.
- **API**: the app uses a small JSON API at `/api` (e.g. `POST /api/announce` with `{"text": "..."}`,
  `POST /api/whistle`). For automation, use the [webhooks](#home-assistant) instead.
- **Admin screen** (⚙ in the top bar): settings, and what you need when something's wrong. It shows warnings
  first (under-voltage, overheating, no sound card, SD card nearly full, Pandora errors), then how long
  everything's been up, songs, skips and pianobar crashes, Pandora response times and errors, data used, a
  **Test connection** button (timing the name lookup, the connection and a real Pandora request), Pi
  temperature, power, load, memory and SD card space, every version, the last 50 log lines, and the changelog.
- **Logs**: Portainer's container logs, or `docker logs -f patiobar`: one line per scheduled action, station change
  and error. Those are lost when the container is recreated, so for a problem that's hard to catch (the radio
  stopping, the Pi freezing) turn on **Keep a log file** on the Admin screen. It writes the log to
  `/data/logs/patiobar.log` with a line every 5 minutes giving free memory, swap, load, temperature and power, and
  saves warnings, errors and those lines to the SD card right away, so they survive a hung Pi and a power cycle. It
  rolls over at 1 MB and keeps 3 old files (about 4 MB in all); download or clear it from the Admin screen's
  Recent log section.
- **Traefik dashboard**: `http://<pi-address>:8080/`. It has no login, so never forward port 8080 from the
  internet.

## Admin password

Set `ADMIN_PASSWORD` in the stack to stop everyone else from changing things. Anyone can still:
- play, pause and skip
- turn the radio on or off
- switch between existing stations
- change the volume
- see the history and the schedule

These need the password:
- the schedule and settings
- announcements, the whistle, and uploading a whistle sound
- creating, renaming and deleting stations, and editing what they're built from
- shuffle (QuickMix)
- thumbs up/down, "tired of this song" and bookmarks (these change your Pandora account)

Locked controls show a small 🔒. Tapping one asks for the password once, and then that phone stays unlocked for
a year. Use the lock icon in the top bar to lock it again, for example on a phone you're lending out. Changing
`ADMIN_PASSWORD` and redeploying locks every phone. After 5 wrong tries the app makes you wait 30 seconds
before it accepts another.

The schedule and `docker exec patiobar whistle` / `announce` aren't affected. Home Assistant isn't either: the
music hooks stay open, and the whistle and announce hooks need `WEBHOOK_TOKEN` once an admin password is set.
Other systems calling `/api` (e.g. announcing from Redmine) send `Authorization: Bearer <WEBHOOK_TOKEN>`.

Over plain HTTP the password crosses the shop Wi-Fi unencrypted. That's enough to keep coworkers from fiddling,
but it isn't real security. With [HTTPS](#https) the remote's password and cookie are encrypted; `/hook` and `/api`
still answer on plain HTTP for Home Assistant and scripts, so a `WEBHOOK_TOKEN` sent there is not.

## Home Assistant

The radio has webhooks under `/hook` for Home Assistant (or anything that can send an HTTP request):

| Request | Body | Does |
|---|---|---|
| `GET /hook/music` | | `ON` (playing) or `OFF` (stopped or paused), as plain text |
| `POST /hook/music` | `ON`, `OFF` or `TOGGLE` | Start (or resume) / stop the music |
| `POST /hook/music-on` | optional station | Start or resume; with a station, play that one |
| `POST /hook/music-off`, `/pause`, `/resume`, `/toggle`, `/next` | | What they say |
| `POST /hook/station` | station name, part of a name, or id | Play that station (starts the radio if it's off) |
| `POST /hook/volume` | `0`-`100` | Set the amp volume |
| `POST /hook/whistle` | | Blow the whistle |
| `POST /hook/announce` | text, or `{"text": "...", "chime": false, "volume": 70}` | Speak it |
| `GET /hook/state` | | JSON: `state` (`playing`/`paused`/`off`), `station`, `title`, `artist`, `album`, `art`, `volume`, `announcing` |

Bodies can be plain text, JSON or a form (`station=Classic Rock`), or go in the query string. The whistle and
announcements answer at once (`202`) and play in the background, so Home Assistant isn't left waiting. Each call
is logged as `Hook: <name>`.

**Token**: set `WEBHOOK_TOKEN` in the stack (any long random string, e.g. `openssl rand -hex 24`) and send it as
`Authorization: Bearer <token>` (or an `X-Patiobar-Token` header, or `?token=`). Without it, anyone on the shop
network can control the radio. With an [admin password](#admin-password) set, the whistle and announce hooks
only work with a token.

**Setup**: copy [homeassistant/patiobar.yaml](homeassistant/patiobar.yaml) into Home Assistant's `packages`
folder (the file says how) and restart Home Assistant. You get:

- `switch.shop_radio`: music on/off, for dashboards, automations and voice ("turn on the shop radio")
- `sensor.shop_radio`: playing / paused / off, with the station and song as attributes
- `rest_command.shop_radio_station`, `shop_radio_volume`, `shop_radio_next`, `shop_whistle`, `shop_announce`

For example, music on when the shop alarm is disarmed:

```yaml
automation:
  - alias: Shop radio on when the alarm is disarmed
    triggers:
      - trigger: state
        entity_id: alarm_control_panel.shop
        to: disarmed
    actions:
      - action: switch.turn_on
        target: {entity_id: switch.shop_radio}
      - action: rest_command.shop_announce
        data: {message: "Good morning"}
```

Quick test from any computer: `curl -H "Authorization: Bearer <token>" -d ON http://<pi-address>/hook/music`.

## HTTPS

Optional. Android only installs a real app (and Chrome only allows the offline cache) over HTTPS. No certificate
authority signs a bare `radio` or `radio.lan`, so the remote lives at a real name on your own domain. To set it up,
use `docker-compose.https.yml` as the stack's compose path instead of `docker-compose.yml`. It runs the same
services, so keep the stack's name and the play history and settings carry over.

1. At the DNS host, add a **public** A record: `radio.<your domain>` → the Pi's private address. It's useless
   from the internet, but every device on your network (and on a VPN that routes to it) resolves it with no
   router changes.
2. Traefik gets a Let's Encrypt certificate through a **DNS challenge**: it proves you own the domain by writing a
   TXT record through the DNS host's API, so the Pi is never opened to the internet. It renews on its own, and
   the certificate is kept in the `letsencrypt` volume.
3. Set the stack variables: `RADIO_HOST` (the name), `ACME_EMAIL` (Let's Encrypt's expiry notices),
   `NAMECOM_USERNAME` and `NAMECOM_API_TOKEN` (name.com: Account → Security → API Token Management; the
   production token, not the test one). For another DNS host, change `dnschallenge.provider` in
   docker-compose.https.yml and its variables (see Traefik's list of DNS providers).

Plain HTTP on any name redirects to `https://<RADIO_HOST>/`, except `/hook` and `/api`, which keep answering on
HTTP so Home Assistant and scripts don't need to change.

If the name doesn't resolve on the shop network, the router is probably blocking public names that point at private
addresses ("DNS rebind protection"): allow that domain, or add a local DNS entry for the name. If the certificate
doesn't arrive, the reason is in the Traefik log (`docker logs` on the traefik container). Until it arrives, browsers
get Traefik's self-signed fallback certificate.

## Updating

Portainer: open the stack and **Pull and redeploy** (tick *Re-pull image*). Or on the Pi:
`docker compose pull && docker compose up -d`.

## Development

```
app/index.js         web server + API: runs pianobar, the schedule and announcements
app/lib/             pandora.js (Pandora API for stations), pianobar.js (runs and parses pianobar),
                     announcer.js, audio.js, sounds.js (built-in or uploaded whistle), scheduler.js,
                     holidays.js, store.js
app/public/          the web app (plain JavaScript, Bootstrap; PWA manifest + service worker)
app/bin/             eventcmd.sh (pianobar events -> server), whistle, announce
app/test/            unit tests: cd app && npm test
docker/entrypoint.sh sets up ALSA (dmix, so announcements can play while pianobar holds the card) and libao
dev/                 a fake Pandora for running everything without an account or sound card
sounds/              whistle.wav (made by dev/make-whistle.py), chime.wav: the built-in sounds
```

How it fits together: the server starts pianobar and talks to it over stdin/stdout (its messages are tagged
with `format_msg_*` so they can be parsed); pianobar reports songs and changes through `eventcmd.sh`. Station
management goes straight to Pandora's JSON API (`lib/pandora.js`); pianobar is restarted on the right station
when its list goes stale. Speech is [Piper](https://github.com/rhasspy/piper) with the `en_US-ljspeech-medium`
voice, baked into the image.

Try it on a PC with the fake Pandora (see [dev/README.md](dev/README.md)):

```sh
docker build -t patiobar:dev .
docker run --rm -p 3000:3000 -e FAKE_PANDORA=true patiobar:dev
```

Release:

1. Bump [VERSION](VERSION) (`YYYY.MM.N`) and add a section to [CHANGELOG.md](CHANGELOG.md).
2. Commit, `git tag <version>`, push the branch and the tag.
3. `./publish.sh` runs the unit tests, builds arm64, arm/v7 and amd64, and pushes `barrettefab/patiobar:<version>`
   and `:latest`.

## Credits

Patiobar is built on these projects; thank you to their authors.

| Project | Used for | License |
|---|---|---|
| [Patiobar](https://github.com/topkecleon/Patiobar) by Kyle Johnson | Where the web remote in `app/` began | MIT ([app/LICENSE](app/LICENSE)) |
| [pianobar](https://github.com/PromyLOPh/pianobar) by Lars-Dominik Braun and contributors | Plays Pandora (Debian package in the image) | MIT |
| [Pandora JSON API documentation](https://6xq.net/pandora-apidoc/json/) from the pianobar project | How `app/lib/pandora.js` talks to Pandora for stations | |
| [Piper](https://github.com/rhasspy/piper) by Michael Hansen | Offline text-to-speech (prebuilt release in the image) | MIT |
| [espeak-ng](https://github.com/rhasspy/espeak-ng) (bundled with Piper) | Turns text into phonemes for Piper | GPL-3.0; source at the link |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) (bundled with Piper) | Runs the voice model | MIT |
| [`en_US-ljspeech-medium` voice](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/ljspeech/medium), trained on the [LJ Speech dataset](https://keithito.com/LJ-Speech-Dataset/) by Keith Ito | The announcement voice | Public domain dataset |
| [Express](https://expressjs.com/) and [Socket.IO](https://socket.io/) | Web server and live updates | MIT |
| [Bootstrap](https://getbootstrap.com/) and [Bootstrap Icons](https://icons.getbootstrap.com/) | The web app's styling and icons (`app/public/vendor/`) | MIT |
| [Traefik](https://traefik.io/traefik/) | Reverse proxy and HTTPS certificates in the stack | MIT |
| [mpg123](https://www.mpg123.de/) | Converts uploaded MP3 whistles to WAV (Debian package in the image) | LGPL-2.1 |
| [Debian](https://www.debian.org/) and [Node.js](https://nodejs.org/) | The image's base system and runtime | Various free licenses |

The whistle and chime sounds were synthesized for this project ([dev/make-whistle.py](dev/make-whistle.py) makes
the whistle).

Patiobar is not affiliated with or endorsed by Pandora Media. It needs your own Pandora account, and it uses
Pandora's unofficial API the way pianobar does, so a change on Pandora's side can break it.

## License

[MIT](LICENSE). The web remote's original Patiobar code keeps its own MIT notice in [app/LICENSE](app/LICENSE).
