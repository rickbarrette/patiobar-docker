"""Synthesize an old factory steam whistle from scratch: 48 kHz mono 16-bit WAV. Standard library only.

Usage: python3 dev/make-whistle.py sounds/whistle.wav [chime|single]

  chime   three pipes sounding a low minor chord, like the big chime whistles on old mills (default)
  single  one deep pipe

Steam whistles scoop up in pitch as the pressure builds, hiss with escaping steam, and sag as the valve closes.
"""
import math
import random
import struct
import sys
import wave

SR = 48000
DUR = 3.4
random.seed(1916)

STYLES = {
    # (pipe frequency in Hz, level)
    'chime': [(261.6, 1.0), (311.1, 0.85), (392.0, 0.7)],  # C4, E-flat 4, G4
    'single': [(233.1, 1.0)],                             # B-flat 3
}


def envelope(t):
    # valve opens, steam builds to full, holds, then the valve closes
    if t < 0.35:
        return (t / 0.35) ** 1.5
    if t < 2.9:
        return 1.0 - 0.06 * math.sin(math.pi * (t - 0.35) / 2.55)
    if t < DUR:
        return (1 - (t - 2.9) / (DUR - 2.9)) ** 1.8
    return 0.0


def pitch(t):
    # scoop up from about a semitone and a half flat, slight waver, sag at the end
    rise = 1 - 0.09 * math.exp(-t / 0.22)
    sag = 1 - 0.04 * max(0.0, (t - 2.9) / (DUR - 2.9)) ** 1.5
    return rise * sag * (1 + 0.004 * math.sin(2 * math.pi * 4.3 * t))


class Bandpass:
    # RBJ biquad band-pass (constant 0 dB peak gain)
    def __init__(self, f, q):
        w = 2 * math.pi * f / SR
        alpha = math.sin(w) / (2 * q)
        a0 = 1 + alpha
        self.c = (alpha / a0, 0.0, -alpha / a0, -2 * math.cos(w) / a0, (1 - alpha) / a0)
        self.x1 = self.x2 = self.y1 = self.y2 = 0.0

    def __call__(self, x0):
        b0, b1, b2, a1, a2 = self.c
        y0 = b0 * x0 + b1 * self.x1 + b2 * self.x2 - a1 * self.y1 - a2 * self.y2
        self.x2, self.x1, self.y2, self.y1 = self.x1, x0, self.y1, y0
        return y0


def main(out, style='chime'):
    pipes = STYLES[style]
    phases = [0.0] * len(pipes)
    breath = [Bandpass(f, 4) for f, _ in pipes]
    hiss = Bandpass(3500, 0.7)
    samples = []
    for i in range(int(SR * DUR)):
        t = i / SR
        p = pitch(t)
        env = envelope(t)
        s = 0.0
        for k, (f, level) in enumerate(pipes):
            phases[k] += 2 * math.pi * f * p * (1 + 0.0015 * k) / SR  # pipes slightly apart, so they beat
            ph = phases[k]
            # a whistle pipe: strong fundamental, weaker harmonics, plus steam rushing through it
            tone = math.sin(ph) + 0.35 * math.sin(2 * ph + 0.3) + 0.18 * math.sin(3 * ph + 0.9) + 0.08 * math.sin(4 * ph)
            s += level * (tone + 0.9 * breath[k](random.uniform(-1, 1)))
        # escaping steam: hiss that leads the tone in and trails it out
        steam = 0.5 * hiss(random.uniform(-1, 1)) * min(1.0, t / 0.08) * (0.6 + 0.4 * env) * (1 if t < DUR - 0.05 else 0)
        samples.append(env * s / len(pipes) + steam * (0.4 + 0.6 * (1 - env)) * 0.35)
    # short fade in and out so it never clicks
    for i in range(480):
        samples[i] *= i / 480
        samples[-1 - i] *= i / 480
    peak = max(abs(s) for s in samples)
    scale = 0.9 * 32767 / peak
    with wave.open(out, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(b''.join(struct.pack('<h', int(s * scale)) for s in samples))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else 'chime')
