# Development without a Pandora account or sound card

`fake-pandora.js` stands in for Pandora's API so the whole radio runs on any PC: real pianobar,
the real server and the real web remote. Songs are short test tones (`audio/`), streamed at
real-time speed; sound goes nowhere (libao's null driver).

```sh
docker build -t patiobar:dev .
docker run --rm -p 3000:3000 -e FAKE_PANDORA=true patiobar:dev
# open http://localhost:3000
```

The fake account (test@example.com / test) has a few stations, a QuickMix, search, genres,
seeds, thumbs, "why this song" and "up next", so every screen can be tried. Stations you
create live until the container stops.

What it can't test: real Pandora behaviour and errors, the sound card, the volume control
(amixer needs a card), and playing the whistle or announcements (aplay needs a card;
speech synthesis itself does run).

Unit tests: `cd app && npm test` (Node 20 or newer).

`fake-pandora.crt`/`.key` are a self-signed certificate for 127.0.0.1, used only by the fake.
