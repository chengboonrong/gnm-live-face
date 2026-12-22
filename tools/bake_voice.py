"""Fit what each sound is like in each voice, for web/src/lipsync/follow.ts, and cut the voices' samples.

    python tools/bake_voice.py out/voices/*.wav       (needs numpy, and ffmpeg for the samples)

Each argument is a recording, 48 kHz mono, already timed by tools/align.py together with all the others:
<voice>_<part>.wav and .json, where <voice> is its service and its name there, e.g. gemini-Kore or
gpt-vesper. Writes web/src/lipsync/voices/<voice>.json for every voice, and from the part called S,
the sample line in web/src/voices.ts, web/public/voices/<voice>.mp3.

Give it all voices at once: a sound is first fitted on all of them, then moved toward the single
voice, as far as there is enough of it. A new voice needs about a minute, reading a text that has
every sound in it, and the sample line. To see how well it does, keep some recordings of each voice
back (time them with the rest, but leave them out here) and compare what follow.ts makes of them.

The model: sixteen loudness bands and how they are changing, turned to the few directions that tell
the sounds apart, with one mean for each of the three stages of a sound.
"""
import json
import os
import re
import subprocess
import sys
import wave
from collections import defaultdict

import numpy as np

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web")
BANDS, SPANS, KEEP = 16, (4, 10), 24  # SPANS as in follow.ts
HOP, SIZE = 240, 1024                 # 5 ms, and the transform that follow.ts uses at 48 kHz
PRIOR = 80                            # frames (5 ms) of a stage that count as much as all other voices together
mel = lambda hz: 1127 * np.log(1 + hz / 700)
EDGES = np.round(700 * (np.exp(np.linspace(mel(100), mel(9000), BANDS + 1) / 1127) - 1)).astype(int).tolist()


def bands(x):
    """As Ear and Follower.hop in follow.ts: frame i is centred on i * 5 ms."""
    n = 4 * HOP
    x = np.concatenate([np.zeros(n // 2), x, np.zeros(n)])
    frames = np.lib.stride_tricks.sliding_window_view(x, n)[::HOP] * np.hanning(n + 1)[:n]
    power = np.abs(np.fft.rfft(frames, SIZE, axis=1)) ** 2 / n
    f = np.fft.rfftfreq(SIZE, 1 / 48000)
    b = np.stack([power[:, (f >= lo) & (f < hi)].sum(1) for lo, hi in zip(EDGES, EDGES[1:])], 1)
    peak, peaks = -25.0, []
    for v in 10 * np.log10(b.sum(1) + 1e-9):
        peak = max(v, peak - 0.015, -35)
        peaks.append(peak)
    b = np.maximum(10 * np.log10(b + 1e-9) - np.array(peaks)[:, None], -60)
    out = [b]
    for s in SPANS:
        p = np.pad(b, ((s, s), (0, 0)), "edge")
        out.append(p[2 * s:] - p[:-2 * s])
    return np.concatenate(out, 1)


def read(path):
    """A timed recording: features, the stage each frame belongs to ("" is a pause), and [(stage, seconds)]."""
    w = wave.open(path + ".wav")
    assert w.getframerate() == 48000 and w.getnchannels() == 1 and w.getsampwidth() == 2, path
    x = bands(np.frombuffer(w.readframes(-1), "<i2") / 32768)
    y, lengths = np.full(len(x), "", object), []
    for r in json.load(open(path + ".json")):
        stages = r["s"] + [r["t1"]]
        for k, (a, b) in enumerate(zip(stages, stages[1:])):
            y[round(a * 200):round(b * 200)] = f"{r['p']} {k}"
            lengths.append((f"{r['p']} {k}", b - a))
    return x, y.astype(str), lengths


def average(takes, labels, prior, lead):
    """Mean features and length of every stage. `prior` = the same of other voices, worth `lead` frames."""
    mean, sec = np.empty((len(labels), takes[0][0].shape[1])), np.empty(len(labels))
    lengths = defaultdict(list)
    for stage, s in (q for t in takes for q in t[2]):
        lengths[stage].append(s)
    for i, p in enumerate(labels):
        z = np.concatenate([x[y == p] for x, y, _ in takes])
        mean[i] = (z.sum(0) + lead * prior[0][i]) / (len(z) + lead)
        sec[i] = (sum(lengths[p]) + 4 * prior[1][i]) / (len(lengths[p]) + 4)
    return mean, sec


def fit(voices):
    """{voice: [what read() returned]} -> {voice: model as in follow.ts}"""
    takes = [t for own in voices.values() for t in own]
    x, y = np.concatenate([t[0] for t in takes]), np.concatenate([t[1] for t in takes])
    labels, count = np.unique(y, return_counts=True)
    everyone = average(takes, labels, (np.tile(x.mean(0), (len(labels), 1)), np.full(len(labels), 0.03)), 6)
    away = x - everyone[0][np.searchsorted(labels, y)]
    white = np.linalg.cholesky(np.linalg.inv(away.T @ away / len(x) + 6 * np.eye(x.shape[1])))
    between = (everyone[0] - x.mean(0)) @ white
    _, turn = np.linalg.eigh((between * count[:, None]).T @ between)
    white = white @ turn[:, ::-1][:, :KEEP]
    models = {}
    for voice, own in voices.items():
        mean, sec = average(own, labels, everyone, PRIOR)
        stage = {p: (np.round(m, 2).tolist(), round(float(s), 3)) for p, m, s in zip(labels, mean @ white, sec)}
        models[voice] = {
            "edges": EDGES,
            "white": np.round(white.T, 4).tolist(),
            "quiet": stage[""][0],
            "sounds": {p: {"mean": [stage[f"{p} {k}"][0] for k in range(3)], "sec": [stage[f"{p} {k}"][1] for k in range(3)]}
                       for p in sorted({p.split()[0] for p in labels if p})},
        }
    return models


def cut(path, out):
    """The sample line as a small mp3: some silence around it, no clicks, and as loud as the others."""
    timed = json.load(open(path + ".json"))
    start, end = max(0, timed[0]["t0"] - 0.1), timed[-1]["t1"] + 0.3
    ffmpeg = ["ffmpeg", "-hide_banner", "-nostats", "-y", "-ss", str(start), "-to", str(end), "-i", path + ".wav", "-af"]
    fades = f"afade=in:d=0.03,afade=out:st={end - start - 0.15}:d=0.15"
    heard = subprocess.run([*ffmpeg, fades + ",ebur128", "-f", "null", "-"], capture_output=True, text=True, check=True).stderr
    louder = -20 - float(re.findall(r"I:\s+(-?[\d.]+) LUFS", heard)[-1])
    subprocess.run([*ffmpeg, f"{fades},volume={louder}dB,alimiter=limit=0.89:level=0", "-ac", "1", "-b:a", "64k", out],
                   capture_output=True, check=True)


def check():
    """The features are those of follow.ts (same tone as in follow.test.ts), and each voice keeps its own way of saying
    a sound, but gets the average one for what it never said."""
    tone = bands(0.2 * np.sin(2 * np.pi * 1000 * np.arange(4800) / 48000))[8]
    own = next(i for i, hz in enumerate(EDGES) if hz > 1000) - 1
    assert tone[:BANDS].argmax() == own and tone[own] > -3 and tone[own + 4] < -40
    x, stages = np.random.default_rng(0).normal(size=(4000, 48)), np.array(["", "AA 0", "AA 1", "AA 2"])
    y = stages[np.arange(4000) // 100 % 4]
    says = lambda much: [(x + much * (y == "AA 1")[:, None], y, [])]  # how far its AA is from the other stages
    got = fit({"high": says(8), "low": says(2), "silent": [(x[:100], y[:100], [])]})
    far = [np.linalg.norm(np.subtract(*got[v]["sounds"]["AA"]["mean"][:2])) for v in ("low", "silent", "high")]
    assert np.allclose(np.array(far) / far[1], (0.4, 1, 1.6), atol=0.1), far


def main(names):
    check()
    names = [n.removesuffix(".wav") for n in names]
    voices = defaultdict(list)
    for name in names:
        voices[os.path.basename(name).split("_")[0]].append(read(name))
    for folder in ("src/lipsync/voices", "public/voices"):
        os.makedirs(f"{WEB}/{folder}", exist_ok=True)
    for voice, model in fit(voices).items():
        with open(f"{WEB}/src/lipsync/voices/{voice}.json", "w") as f:
            json.dump(model, f, separators=(",", ":"))
        print(voice, sum(len(t[2]) // 3 for t in voices[voice]), "sounds")
    for name in names:
        if name.endswith("_S"):
            cut(name, f"{WEB}/public/voices/{os.path.basename(name)[:-2]}.mp3")


if __name__ == "__main__":
    main(sys.argv[1:])
