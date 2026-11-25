'use strict';
// Interrupts the music to play something: pauses pianobar if it's playing, sets the volume,
// plays the sounds (whistle, chime, speech), then puts the volume back and resumes.
// One at a time; later ones wait their turn.

class Announcer {
    constructor({audio, pianobar, log = console, pauseDelayMs = 700}) {
        this.audio = audio;
        this.pianobar = pianobar;
        this.log = log;
        this.pauseDelayMs = pauseDelayMs;
        this.queue = Promise.resolve();
        this.current = null;
        this.listeners = new Set();
    }

    onChange(fn) {
        this.listeners.add(fn);
    }

    setCurrent(label) {
        this.current = label;
        for (const fn of this.listeners) fn(label);
    }

    // steps: [{file}] or [{say: 'text'}], volume: percent or null to leave it
    interrupt(label, steps, volume) {
        const job = this.queue.then(() => this.run(label, steps, volume));
        this.queue = job.catch(() => {});
        return job;
    }

    async run(label, steps, volume) {
        this.setCurrent(label);
        const temp = [];
        let before = null;
        let wasPlaying = false;
        try {
            // Make speech first, so the music isn't paused while piper thinks
            const files = [];
            for (const step of steps) {
                if (step.say) {
                    const file = await this.audio.synthesize(step.say);
                    temp.push(file);
                    files.push(file);
                } else {
                    files.push(step.file);
                }
            }
            wasPlaying = this.pianobar.playing;
            if (wasPlaying) {
                this.pianobar.pause();
                await new Promise((r) => setTimeout(r, this.pauseDelayMs));
            }
            try {
                before = await this.audio.getVolume();
            } catch (err) {
                this.log.warn('Could not read volume: ' + err.message);
            }
            if (volume !== null && volume !== undefined) {
                await this.audio.setVolume(volume).catch((err) => this.log.warn('Could not set volume: ' + err.message));
            }
            this.log.info(label + ': playing');
            for (const file of files) await this.audio.play(file);
        } finally {
            if (before !== null) {
                await this.audio.setVolume(before).catch((err) => this.log.warn('Could not restore volume: ' + err.message));
            }
            if (wasPlaying) this.pianobar.resume();
            for (const file of temp) require('fs').unlink(file, () => {});
            this.setCurrent(null);
        }
    }
}

module.exports = {Announcer};
