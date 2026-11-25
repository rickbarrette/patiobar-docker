# Changelog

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
