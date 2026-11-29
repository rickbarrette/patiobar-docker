# Changelog

## Unreleased

- **Start-up station** (Admin → Settings): the station to play when the Pi starts and when the schedule turns the
  music on. **Last played** keeps the old behaviour.
- **Start-up volume**: a fixed level applied at the same times, or **Last used**. The remote now remembers the last
  volume set (from the remote or Home Assistant) and restores it when the Pi starts, since a reboot resets the card.
- **Keep a log file** (Admin → Settings, off by default): everything logged goes to `/data/logs/patiobar.log`, plus
  a pulse line every 5 minutes with free memory, swap, load, temperature and power flags. Warnings, errors and
  pulses are flushed to the SD card right away, so they survive a hung Pi and a power cycle. It rolls over at 1 MB and
  keeps 3 old files. Download or clear it from the Recent log section. Crashes are now logged with their stack.

## 2026.11.9

- **Fixed**: the Home Assistant switch said "Failed to turn on/off". Its RESTful switch sends `ON`/`OFF` with no
  content type, and `/hook` ignored untyped bodies. They're read as text now. The package in
  `homeassistant/patiobar.yaml` also sends `Content-Type: text/plain`, so it works with older radios too.

## 2026.11.8

- **Upload your own whistle** on the Schedule tab: WAV or MP3, up to 30 seconds (MP3s are converted with mpg123,
  now in the image). It's kept in the data volume; **Use the built-in whistle** goes back. ▶ plays the current
  whistle on your phone first. Uploading needs the admin password.
- **New announcement voice**: `en_US-ljspeech-medium` replaces `en_US-lessac-medium`, whose training data is
  licensed for research only. LJ Speech is public domain.
- **New whistle sound**: an old factory chime whistle (three pipes in a low chord, with steam), synthesized from
  scratch by `dev/make-whistle.py`, because the old recording's source and license were unknown.
- **Health check is more tolerant** (10 s timeout, 5 failures in a row): a busy Pi, for example while it speaks
  an announcement, could fail three quick checks, and Traefik then answered 404 until the container recovered.
- **Published on GitHub** (github.com/rickbarrette/patiobar-docker) under the MIT license, with credits for the
  projects it builds on in the README.
- **HTTPS is optional**: `docker-compose.yml` is plain HTTP again and needs only the Pandora variables. HTTPS moved
  to `docker-compose.https.yml`: point the Portainer stack's compose path at it to keep HTTPS.

## 2026.11.7

- **HTTPS**: the remote is served at a real name on your domain (`RADIO_HOST`) with a Let's Encrypt certificate
  that Traefik gets through a DNS challenge at Name.com. Plain HTTP redirects there, except `/hook` and `/api`,
  which keep answering on HTTP for Home Assistant and scripts. The stack needs four new variables; see the README.
- **Fixed**: the Admin screen said "No sound card found" while the music played. Docker hides `/proc/asound`
  inside containers, so the screen now asks ALSA (`aplay -l`) the same way the startup check does.

## 2026.11.6

- **Admin screen** (⚙ in the top bar, behind the admin password): the radio settings, plus what you need to
  diagnose problems. That covers how long the Pi, Patiobar and the music have been running; Pi temperature and
  power warnings (under-voltage causes dropouts); Pandora response times, errors and data used; a **Test
  connection** button that times each step of reaching Pandora; versions of everything; the recent log; and
  this changelog.
- **Block explicit songs**: Pandora's explicit content filter as a switch on the Admin screen. It's an account
  setting, so it applies to every device on the account.
- **Rate earlier songs**: thumbs up/down or tired on songs in the History tab that finished since the radio last
  started (pianobar remembers the last 20).
- **Station modes**: Pandora's My Station, Crowd Faves, Deep Cuts, Discovery, Newly Released, Artist Only and the
  like, from a chip on the Playing screen or a station's sheet. Takes effect right away. Open to everyone, like
  switching stations.
- **Add a shared station** from a Pandora station link (Stations → Add from link). Shared stations can be turned
  into your own copy (Make it my own, or by renaming), which editing what they're built from needs.
- **Skipped songs** are marked in the History tab.
- **No sound card, no music**: if the container starts without a sound card, the music won't start (with a
  message saying what to check) instead of pianobar racing through songs it can't play.
- **More radio settings** on the Admin screen: sound quality (moved from `PANDORA_AUDIO_QUALITY`, which is now
  only the starting value), evening out loud and quiet songs, an unreliable-internet mode (bigger buffer, more
  retries, longer network timeout), and station order (Pandora's or A to Z, with QuickMix first). Changing sound quality, evening-out or
  the connection setting restarts the music for a few seconds.
- These are admin-locked like the other settings, station changes and thumbs.

## 2026.11.5

- **The remote connects behind proxies and port forwards that don't pass WebSockets.** It used to sit on
  "Connecting..." forever. It now starts with plain HTTP and upgrades when it can, and the top bar shows
  "Connecting..." / "Offline" while it has no connection.
- **No more crash when the Pandora account has no stations.** The radio says so ("create one on the Stations
  tab") instead of pianobar aborting.
- **A saved station that no longer exists is ignored** (deleted, or from another account) instead of being
  handed to pianobar.
- `docker-compose.test.yml` (a local test stack on port 3000) is git-ignored.

## 2026.11.4

- **Admin password** (`ADMIN_PASSWORD`): locks the schedule and settings, announcements and the whistle, station
  editing, shuffle, and thumbs, tired and bookmarks. Play, pause, skip, on/off, switching stations and volume
  stay open. Tapping a locked control asks for the password once, and then that phone stays unlocked for a year
  (the lock icon in the top bar locks it again). Changing the password logs every phone out. The schedule, the
  container's own `whistle`/`announce` commands and Home Assistant are unaffected. With a password set, the
  whistle and announce webhooks need `WEBHOOK_TOKEN`, which also unlocks `/api` for other systems.

## 2026.11.3

- **Home Assistant webhooks** under `/hook`: music on/off/toggle (in the plain `ON`/`OFF` form a RESTful switch
  expects), pause, resume, next, station by name, volume, whistle, announcements, and a state endpoint for a
  sensor. Optional `WEBHOOK_TOKEN` secret. A ready-made Home Assistant package is in `homeassistant/patiobar.yaml`.

## 2026.11.2

(2026.11.1 was tagged but never published: its base image had no 32-bit Raspberry Pi build. 2026.11.2 is
the same release on plain Debian with Debian's Node.js 20, so it runs on 32-bit Pi OSes too.)

A new web remote that installs on a phone, with station management, a schedule you edit in the app, and spoken
announcements.

- **Stations**: create a station by searching for an artist, song or genre, from Pandora's genre list, or from
  the song or artist playing now. Rename and delete stations, see and edit what each one is built from, remove
  thumbs up/down, and choose which stations the shuffle (QuickMix) plays.
- **Now playing**: song progress, "why this song?", up next, tired of this song, bookmark, and a link to the
  song on Pandora.
- **History**: every song played, grouped by day, with its thumbs.
- **Schedule tab**: the whistle, music on/off and announcements at any times and days, skipping the holidays the
  shop takes off (pick from the US list or add your own days). Shows what's coming up. Replaces the
  `WHISTLE_*` and `AUTOSTART` environment variables.
- **Announcements**: type a message and the Pi speaks it over the speakers (offline, with a chime first), or tap
  a saved quick phrase. Also `docker exec patiobar announce "..."` and `POST /api/announce`.
- **Phone app (PWA)**: add to home screen for a full-screen app with its own icon.
- The radio remembers the last station played and restarts pianobar by itself if it stops unexpectedly.
- Built on Debian (for the text-to-speech voice) with current Express and socket.io; the old AngularJS front end
  is gone.
- Settings and history live in a new `data` volume; the old `pianobar` volume is no longer used (it only held the
  station list, which is now fetched from Pandora).

## 2026.11.0

First containerized release, so the radio can be redeployed in minutes after an SD card failure.

- Runs as a Docker image (`barrettefab/patiobar`) for the Raspberry Pi, deployed as a Portainer stack with Traefik in front.
- Pandora login and starting station come from environment variables; nothing secret is stored in the repo.
- The factory whistle runs inside the container on a schedule (Mon–Fri 9:00, 12:00, 12:30, 17:00 Eastern by default): it pauses the music, plays the whistle loud, restores the volume and resumes.
- "Blow whistle" in the web menu sounds it on demand; the reboot/shutdown items are gone (a container can't reboot the Pi).
- Volume slider drives the HiFiBerry Amp2's `Digital` control and starts at the amp's current level instead of resetting to 25%.
- The music starts by itself when the container starts (`AUTOSTART`).
- Patiobar ([topkecleon/Patiobar](https://github.com/topkecleon/Patiobar)) is now vendored in `app/` and maintained here.
- Fixes: song titles with `&`, `#` or `?` no longer break the now-playing display; song updates work before any browser has connected.
