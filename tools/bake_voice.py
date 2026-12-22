"""Fit what each mouth sound looks like in the live voice, for web/src/lipsync/follow.ts.

    python tools/bake_voice.py out/lips/a out/lips/b ... > web/src/lipsync/voice-model.json

Each argument is a recording of the voice: <name>.wav (48 kHz mono) and <name>.json, its
sounds as film/phones.py times them. Eight loudness bands and how they are changing, whitened
by how much they vary within one sound, with one mean per sound.
"""
import json
import sys
import wave

import numpy as np

EDGES = [100, 400, 800, 1300, 2000, 3000, 4500, 6500, 10000]
SPAN = 4  # frames either side for the change; the same in follow.ts
HOP = 480


def bands(path):
    """As Ear in follow.ts: frame i is centred on i * 10 ms."""
    w = wave.open(path + ".wav")
    assert w.getframerate() == 48000 and w.getnchannels() == 1
    x = np.concatenate([np.zeros(HOP), np.frombuffer(w.readframes(-1), "<i2") / 32768])
    n = 2 * HOP
    frames = np.lib.stride_tricks.sliding_window_view(x, n)[::HOP] * np.hanning(n + 1)[:n]
    power = np.abs(np.fft.rfft(frames, 1024, axis=1)) ** 2 / n
    f = np.fft.rfftfreq(1024, 1 / 48000)
    b = np.stack([power[:, (f >= lo) & (f < hi)].sum(1) for lo, hi in zip(EDGES, EDGES[1:])], 1)
    peak, peaks = -25.0, []
    for v in 10 * np.log10(b.sum(1) + 1e-9):
        peak = max(v, peak - 0.03, -35)
        peaks.append(peak)
    b = np.maximum(10 * np.log10(b + 1e-9) - np.array(peaks)[:, None], -60)
    p = np.pad(b, ((SPAN, SPAN), (0, 0)), "edge")
    return np.concatenate([b, p[2 * SPAN:] - p[:-2 * SPAN]], 1)


xs, ys, lengths = [], [], {}
for name in sys.argv[1:]:
    x, phones = bands(name), json.load(open(name + ".json"))
    y = np.full(len(x), "", object)
    for r in phones:
        y[int(np.ceil(r["t0"] * 100)):int(np.ceil(r["t1"] * 100))] = r["p"]
        lengths.setdefault(r["p"], []).append(r["t1"] - r["t0"])
    xs.append(x)
    ys.append(y)
x, y = np.concatenate(xs), np.concatenate(ys)
within, means = np.zeros((x.shape[1],) * 2), {}
for p in sorted(set(y)):
    z = x[y == p]
    means[p] = (z.sum(0) + 4 * x.mean(0)) / (len(z) + 4)
    within += (z - means[p]).T @ (z - means[p])
white = np.linalg.cholesky(np.linalg.inv(within / len(x) + 8 * np.eye(len(within))))
quiet = means.pop("")
json.dump({
    "white": np.round(white.T, 4).tolist(),
    "quiet": np.round(quiet @ white, 3).tolist(),
    "sounds": {p: {"mean": np.round(m @ white, 3).tolist(), "sec": round(float(np.mean(lengths[p])), 3)}
               for p, m in means.items()},
}, sys.stdout)
print(len(x), "frames,", len(means), "sounds", file=sys.stderr)
