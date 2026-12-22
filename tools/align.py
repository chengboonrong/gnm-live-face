"""Time every sound in recordings of one or many voices, given the words. bake_voice.py needs this.

    uv run --no-project --python 3.12 --with torch --with torchaudio --with numpy --with cmudict \
        tools/align.py out/voices/*.wav

Each argument is a recording: <name>.wav (mono) and <name>.txt (what is said in it, in English).
Writes <name>.json, in seconds: [{w: word, p: sound, t0, t1, s: [start of each of its three stages]}].
Give it everything there is, of all voices together: it learns the sounds from all of it, and then a
minute of one voice is enough. From that minute alone, more borders end up far off.

wav2vec2 knows which word is where, but not when a sound starts: it is 50-120 ms off. So it only says
where to look, and a model of the sounds, three stages each, is fitted to the spectrum and moves the
borders, nine times over (Viterbi training).
"""
import json
import re
import sys
import wave
from concurrent.futures import ProcessPoolExecutor

import cmudict
import numpy as np
import torch
import torchaudio
from torchaudio.functional import forced_align, merge_tokens

HOP, RATE = 80, 16000  # 5 ms
STAGES = 3
# How many of its features a frame is judged by, and Gaussians per stage, in each round. How the spectrum
# changes helps to find a sound but puts its borders late, 7 ms on average: the last rounds do without.
ROUNDS = ((39, 1), (39, 1), (39, 2), (39, 4), (39, 6), (39, 8), (13, 8), (13, 8), (13, 8))
SLACK = 0.3  # s a word may be away from where wav2vec2 puts it
CMU = cmudict.dict()
SAY = {  # what CMUdict lacks, and words that are often said short
    "thumbprint": ["TH AH M P R IH N T"], "sunbeams": ["S AH N B IY M Z"], "faraway": ["F AA R AX W EY"],
    "a": ["AX", "EY"], "the": ["DH AX", "DH IY"], "to": ["T UW", "T AX"], "and": ["AE N D", "AX N D", "AX N", "AE N"],
}


def ways(word):
    """The ways to say a word, at most four. AX is the unstressed "uh"."""
    if word in SAY:
        return [way.split() for way in SAY[word]]
    found = [["AX" if p == "AH0" else p.rstrip("012") for p in way] for way in CMU.get(word, [])]
    return [way for i, way in enumerate(found) if way not in found[:i]][:4]


def features(x):
    """Cepstra of 15 ms windows and how they change: 39 numbers every 5 ms. Also the loudness."""
    win, bins, bands = 240, 512, 26
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(x, win // 2), win)[::HOP] * np.hamming(win)
    power = np.abs(np.fft.rfft(frames, bins, axis=1)) ** 2
    mel = lambda hz: 1127 * np.log(1 + hz / 700)
    edges = 700 * (np.exp(np.linspace(mel(80), mel(7800), bands + 2) / 1127) - 1)
    hz = np.fft.rfftfreq(bins, 1 / RATE)
    bank = [np.clip(np.minimum((hz - a) / (b - a), (c - hz) / (c - b)), 0, None) for a, b, c in zip(edges, edges[1:], edges[2:])]
    cosines = np.cos(np.pi / bands * (np.arange(bands) + 0.5)[:, None] * np.arange(13)) * np.sqrt(2 / bands)
    cepstra = np.log(power @ np.stack(bank, 1) + 1e-7) @ cosines
    loud = np.log(power.sum(1) + 1e-7)
    talk = cepstra[loud > np.quantile(loud, 0.97) - 8]
    cepstra = (cepstra - talk.mean(0)) / talk.std(0)

    def change(z, n=3):
        p = np.pad(z, ((n, n), (0, 0)), "edge")
        return sum(i * (p[n + i:len(z) + n + i] - p[n - i:len(z) + n - i]) for i in range(1, n + 1)) / (2 * sum(i * i for i in range(1, n + 1)))

    first = change(cepstra)
    return np.concatenate([cepstra, first * 3, change(first) * 6], 1).astype(np.float32), loud


def rough(x, words, model, labels):
    """[(start, end, how sure)] of every word, from wav2vec2, read 20 s at a time with a second either side."""
    parts, part = [], RATE * 20
    with torch.inference_mode():
        for a in range(0, len(x), part):
            start, end = max(0, a - RATE), min(len(x), a + part + RATE)
            letters = torch.log_softmax(model(torch.tensor(x[start:end].copy())[None])[0], -1)[0]
            skip = round((a - start) / 320)
            parts.append(letters[skip:skip + round((min(len(x), a + part) - a) / 320)])
    ids = [labels.index(c) for c in "|".join(words).upper()]
    path, score = forced_align(torch.cat(parts)[None], torch.tensor([ids]), blank=0)
    spans, k, out = merge_tokens(path[0], score[0].exp()), 0, []
    for w in words:
        own = spans[k:k + len(w)]
        k += len(w) + 1
        out.append((own[0].start * 0.02, own[-1].end * 0.02, float(np.mean([s.score for s in own]))))
    return out


class Road:
    """The states a recording runs through: the words' sounds in stages, and a pause anywhere between words."""

    def __init__(self, words, index):
        self.emit, self.word, self.sound = [], [], []  # per state: its stage in the model, its word, its sound
        self.pause, self.first, self.last, self.owner = [], [], [], []  # the last three are per way of saying a word
        for i, w in enumerate(words):
            self.pause.append(self._add(0, i, -1))
            for way in ways(w):
                self.first.append(len(self.emit))
                self.owner.append(i)
                for p in way:
                    sound = len(self.emit)
                    for k in range(STAGES):
                        self.last_state = self._add(index[p, k], i, sound)
                self.last.append(self.last_state)
        self.pause.append(self._add(0, len(words), -1))
        for name in ("emit", "word", "sound", "pause", "first", "last", "owner"):
            setattr(self, name, np.array(getattr(self, name)))
        self.inner = np.ones(len(self.emit), bool)  # reached from the state before it
        self.inner[self.first] = self.inner[self.pause] = False
        self.exits = np.full((len(words), 4), len(self.emit))  # last state of each way; the number past the end is a dead end
        for i in range(len(words)):
            own = self.last[self.owner == i]
            self.exits[i, :len(own)] = own

    def _add(self, emit, word, sound):
        self.emit.append(emit)
        self.word.append(word)
        self.sound.append(sound)
        return len(self.emit) - 1

    def travel(self, fit, stay):
        """The best state for every frame. fit[t, state] and stay[state] are log-likelihood and probability."""
        frames, states = fit.shape
        go, remain, here = np.log(1 - stay), np.log(stay), np.arange(states)
        score = np.full(states, -1e18)
        score[self.pause[0]] = 0
        score[self.first[self.owner == 0]] = 0
        score += fit[0]
        back = np.zeros((frames, states), np.int32)
        rows, leave = np.arange(len(self.exits)), np.full(states + 1, -1e18)
        for t in range(1, frames):
            leave[:states] = score + go
            way = leave[self.exits].argmax(1)
            done, by = leave[self.exits][rows, way], self.exits[rows, way]  # the best end of each word
            new, source = score + remain, here.copy()
            step = np.concatenate([[-1e18], leave[:states - 1]])
            m = self.inner & (step > new)
            new[m], source[m] = step[m], here[m] - 1
            after = self.pause[1:]
            m = done > new[after]
            new[after[m]], source[after[m]] = done[m], by[m]
            enter, origin = leave[self.pause[:-1]], self.pause[:-1].copy()  # from the pause, or straight from the last word
            m = np.concatenate([[False], done[:-1] > enter[1:]])
            enter[m], origin[m] = done[:-1][m[1:]], by[:-1][m[1:]]
            c = enter[self.owner]
            m = c > new[self.first]
            new[self.first[m]], source[self.first[m]] = c[m], origin[self.owner][m]
            score, back[t] = new + fit[t], source
        ends = np.concatenate([[self.pause[-1]], self.last[self.owner == len(self.exits) - 1]])
        state, path = ends[np.argmax(score[ends])], np.empty(frames, np.int32)
        for t in range(frames - 1, -1, -1):
            path[t] = state
            state = back[t, state]
        return path


def fit_stages(x, y, count, mixes):
    """A few Gaussians for every stage of every sound, held near the average where there is little to learn from."""
    mean, spread, random, out = x.mean(0), x.var(0), np.random.default_rng(0), []
    for i in range(count):
        z = x[y == i]
        k = min(mixes if i else mixes * 3, max(1, len(z) // 60))
        if len(z) < 8:
            z = np.concatenate([z, np.repeat(mean[None], 8 - len(z), 0)])
        m = z[random.choice(len(z), k, False)] if k > 1 else z.mean(0)[None]
        v, w = np.repeat(z.var(0)[None], k, 0) + 0.05 * spread, np.full(k, 1 / k)
        for _ in range(6 if k > 1 else 1):
            p = -0.5 * (((z[:, None] - m) ** 2 / v).sum(2) + np.log(v).sum(1)) + np.log(w)
            r = np.exp(p - p.max(1, keepdims=True))
            r /= r.sum(1, keepdims=True)
            n = r.sum(0) + 1e-3
            m, v, w = (r.T @ z) / n[:, None], (r.T @ z ** 2) / n[:, None] - ((r.T @ z) / n[:, None]) ** 2, n / n.sum()
            v = (np.maximum(v, 0) * n[:, None] + 5 * spread) / (n[:, None] + 10) + 0.03 * spread
        out.append((m, v, np.log(w)))
    return out


def judge(x, stages):
    """How well each frame fits each stage. Frames overlap, so each counts for a third."""
    out = np.empty((len(x), len(stages)), np.float32)
    for i, (m, v, w) in enumerate(stages):
        away = x ** 2 @ (1 / v).T - 2 * x @ (m / v).T + (m ** 2 / v).sum(1)
        p = -0.5 * (away + np.log(v).sum(1)) + w
        top = p.max(1, keepdims=True)
        out[:, i] = (top + np.log(np.exp(p - top).sum(1, keepdims=True)))[:, 0]
    return 0.35 * out


def settle(road, x, near, stages, stay):
    """The best road through one recording: a state for every frame. near[t, word]: can it be that word?"""
    return road.travel(np.where(near[:, road.word] | (road.sound < 0), judge(x, stages)[:, road.emit], -1e9), stay[road.emit])


def main(names):
    names = [name.removesuffix(".wav") for name in names]
    bundle = torchaudio.pipelines.WAV2VEC2_ASR_BASE_960H  # downloads 360 MB the first time
    model, labels = bundle.get_model().eval(), bundle.get_labels()
    takes = {}
    for name in names:
        words = [w.strip("'") for w in re.findall(r"[a-z']+", open(name + ".txt").read().lower().replace("’", "'"))]
        unknown = sorted({w for w in words if w and not ways(w)})
        if unknown:
            print(name, "leaves out, as CMUdict does not know them (add them to SAY):", *unknown)
        words = [w for w in words if w and w not in unknown]
        w = wave.open(name + ".wav")
        assert w.getnchannels() == 1 and w.getsampwidth() == 2, "mono, 16-bit"
        x = torch.tensor(np.frombuffer(w.readframes(-1), "<i2").astype(np.float32) / 32768)
        x = torchaudio.functional.resample(x, w.getframerate(), RATE).numpy()
        takes[name] = (words, *features(x), rough(x, words, model, labels))

    stages = [None] + [(p, k) for p in sorted({p for t in takes.values() for w in t[0] for way in ways(w) for p in way}) for k in range(STAGES)]
    index = {stage: i for i, stage in enumerate(stages)}
    roads, owner = {name: Road(t[0], index) for name, t in takes.items()}, {}
    for name, (words, x, loud, where) in takes.items():  # to begin with, a word's sounds share its rough span evenly
        y, quiet = np.full(len(x), -1), loud < np.quantile(loud, 0.97) - 9
        y[quiet] = 0
        for i, (w, (a, b, _)) in enumerate(zip(words, where)):
            line = np.array([index[p, k] for p in ways(w)[0] for k in range(STAGES)])
            f0, f1 = int(a * 200) - 4, int(min(where[i + 1][0] if i + 1 < len(where) else b + 0.2, b + 0.12) * 200) - 4
            while f1 > f0 + 4 * len(line) // STAGES and quiet[min(f1, len(quiet) - 1)]:
                f1 -= 1
            span = np.arange(max(f0, 0), min(max(f1, f0 + len(line)), len(x)))
            y[span] = line[np.minimum(np.arange(len(span)) * len(line) // max(1, len(span)), len(line) - 1)]
        owner[name] = y

    near, paths = {}, {}
    for name, (words, x, _, where) in takes.items():
        t, near[name] = np.arange(len(x)) * 0.005, np.zeros((len(x), len(words) + 1), bool)
        for i, (a, b, sure) in enumerate(where):
            slack = SLACK + (0.25 if sure < 0.6 else 0)
            end = max(b, where[i + 1][0] if i + 1 < len(where) and where[i + 1][0] - b < 0.35 else b + 0.25)
            near[name][(t >= a - slack) & (t <= end + slack), i] = True
    with ProcessPoolExecutor() as pool:
        for count, mixes in ROUNDS:
            known = {name: y >= 0 for name, y in owner.items()}
            y = np.concatenate([owner[name][k] for name, k in known.items()])
            fitted = fit_stages(np.concatenate([takes[name][1][k, :count] for name, k in known.items()]), y, len(stages), mixes)
            visits = np.zeros(len(stages))
            for own in owner.values():
                starts = own[np.nonzero(np.diff(own, prepend=-9))[0]]
                visits += np.bincount(starts[starts >= 0], minlength=len(stages))
            stay = np.clip(1 - visits / np.maximum(np.bincount(y, minlength=len(stages)), 1), 0.3, 0.98)
            stay[0] = 0.97
            jobs = {name: pool.submit(settle, roads[name], takes[name][1][:, :count], near[name], fitted, stay) for name in names}
            for name, job in jobs.items():
                paths[name] = job.result()
                owner[name] = roads[name].emit[paths[name]]

    for name, path in paths.items():
        road, out = roads[name], []
        for t, state in enumerate(path):
            if road.sound[state] < 0:
                continue
            if t == 0 or road.sound[path[t - 1]] != road.sound[state]:
                out.append({"w": int(road.word[state]), "p": stages[road.emit[state]][0], "t0": t, "t1": t, "s": []})
            if t == 0 or path[t - 1] != state:
                out[-1]["s"].append(round(t * 0.005, 3))
            out[-1]["t1"] = t + 1
        for q in out:
            q["t0"], q["t1"] = round(q["t0"] * 0.005, 3), round(q["t1"] * 0.005, 3)
        with open(name + ".json", "w") as f:
            json.dump(out, f)
        print(f"{name}.json: {len(out)} sounds in {len(takes[name][0])} words")


if __name__ == "__main__":
    main(sys.argv[1:])
