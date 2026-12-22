"""Phone timings for the film's lip sync, measured on the audio itself.

VoiceStudio's character timings only locate whole words (letters are spread evenly
inside them), which is too coarse for lips. This aligns the known text to the
waveform with wav2vec2, groups letters into phones, and snaps lip closures to the
moment the sound is actually shut off.

    uv run --no-project --python 3.12 --with torch --with torchaudio --with numpy film/phones.py
Writes web/public/film/phones.json: [{p, t0, t1, amp}], sorted. Run after film/voice.py.
"""
import json, re, wave
from pathlib import Path
import numpy as np
import torch, torchaudio
from torchaudio.functional import forced_align, merge_tokens

DIR, SR = Path("web/public/film"), 16000
# letters:phones, British pronunciation. "+" splits a letter group between phones; "-" is silent.
SAY = {k: [tuple(g.split(":")) for g in v.split()] for k, v in {
    "oh": "oh:AH+UW", "is": "i:IH s:Z", "this": "th:DH i:IH s:S", "me": "m:M e:IY", "talking": "t:T al:AO k:K i:IH ng:NG",
    "give": "g:G i:IH ve:V", "a": "a:AH", "second": "s:S e:EH c:K o:AH n:N d:D", "i've": "i':AA+IH ve:V", "been": "b:B ee:IY n:N",
    "clay": "c:K l:L ay:EH+IY", "for": "f:F or:AO", "quite": "qu:K+W i:AA+IH te:T", "while": "wh:W i:AA+IH le:L", "so": "s:S o:AH+UW",
    "that's": "th:DH a:AE t':T s:S", "what": "wh:W a:AO t:T", "mouth": "m:M ou:AA+UW th:TH", "sixty": "s:S i:IH x:K+S t:T y:IY",
    "eight": "eigh:EH+IY t:T", "ways": "w:W ay:EH+IY s:Z", "to": "t:T o:UW", "move": "m:M o:UW ve:V", "face": "f:F a:EH+IY ce:S",
    "i'm": "i':AA+IH m:M", "trying": "t:T r:R y:AA+IH i:IH ng:NG", "all": "a:AO ll:L", "of": "o:AO f:V", "them": "th:DH e:EH m:M",
    "ask": "a:AA s:S k:K", "something": "s:S o:AH me:M th:TH i:IH ng:NG", "anything": "a:EH n:N y:IY th:TH i:IH ng:NG",
    "i'll": "i':AA+IH ll:L", "be": "b:B e:IY", "listening": "l:L i:IH s:S te:- n:N i:IH ng:NG", "that": "th:DH a:AE t:T",
    "answer": "a:AA n:N sw:S er:AH", "was": "w:W a:AO s:Z", "live": "l:L i:AA+IH ve:V", "nobody": "n:N o:AH+UW b:B o:AO d:D y:IY",
    "wrote": "wr:R o:AH+UW te:T", "it": "i:IH t:T", "line": "l:L i:AA+IH ne:N", "somebody": "s:S o:AH me:M b:B o:AO d:D y:IY",
    "did": "d:D i:IH d:D", "anyway": "a:EH n:N y:IY w:W ay:EH+IY", "please": "p:P l:L ea:IY se:Z", "don't": "d:D o:AH+UW n':N t:T",
    "put": "p:P u:UH t:T", "back": "b:B a:AE ck:K", "on": "o:AO n:N", "the": "th:DH e:AH", "shelf": "sh:SH e:EH l:L f:F",
}.items()}
VOWELS = {"AH", "UW", "IH", "IY", "AO", "EH", "AA", "AE", "UH"}
HOP = 80  # 5 ms


def bands(x):
    """Level in dB every 5 ms: voice body (0.8-4 kHz, gone while lips are shut), hiss (4.5 kHz up), everything."""
    n = 320
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(x, n // 2), n)[::HOP] * np.hanning(n)
    p, f = np.abs(np.fft.rfft(frames, axis=1)) ** 2, np.fft.rfftfreq(n, 1 / SR)
    db = lambda lo, hi: 10 * np.log10(p[:, (f >= lo) & (f < hi)].sum(1) + 1e-7)
    return db(800, 4000), db(4500, 8000), db(80, 8000)


def align(x, line, model, labels):
    a = max(0.0, line["t0"] - 0.3)
    seg = torch.tensor(x[int(a * SR):int((line["t1"] + 0.5) * SR)].copy())[None]
    with torch.inference_mode():
        em = torch.log_softmax(model(seg)[0], -1)
    words = re.findall(r"[a-z']+", line["text"].lower().replace("-", " "))
    ids = [labels.index(c) for c in "|".join(words).upper()]
    path, score = forced_align(em, torch.tensor([ids]), blank=0)
    spans, step = merge_tokens(path[0], score[0].exp()), seg.shape[1] / SR / em.shape[1]
    k, out = 0, []
    for w in words:
        letters = spans[k:k + len(w)]
        k += len(w) + 1
        assert "".join(g for g, _ in SAY[w]) == w, w
        j, word = 0, []
        for group, phones in SAY[w]:
            own = letters[j:j + len(group)]
            j += len(group)
            if phones != "-":
                word.append([a + own[0].start * step, a + own[-1].end * step, phones.split("+")])
        out.append(word)
    return out, float(np.mean([s.score for s in spans]))


def timeline(path, lines):
    """Phones for lines ({text, t0, t1}) spoken in a mono WAV."""
    with wave.open(str(path)) as w:
        x = np.frombuffer(w.readframes(-1), "<i2").astype(np.float32) / 32768
        x = torchaudio.functional.resample(torch.tensor(x.copy()), w.getframerate(), SR).numpy()
    body, _, level = bands(x)
    at = lambda t: int(round(t * SR / HOP))
    loud = level > level.max() - 38
    bundle = torchaudio.pipelines.WAV2VEC2_ASR_BASE_960H
    model, labels = bundle.get_model().eval(), bundle.get_labels()
    result = []
    for line in lines:
        words, score = align(x, line, model, labels)
        print(f"{score:.2f} {line['text']}")
        assert score > 0.85, "poor alignment"
        flat = [g for w in words for g in w]
        # A letter fires near the start of its sound, so a sound lasts until the next letter fires.
        for i, g in enumerate(flat):
            limit = flat[i + 1][0] if i + 1 < len(flat) else g[1] + 0.4
            end = at(g[1])
            while end < at(limit) and loud[end:end + 5].any():  # stop early when the voice stops
                end += 1
            g.append(max(g[1], end * HOP / SR))
        for i, (t0, _, phones, t1) in enumerate(flat):
            if phones[0] in "PBM":
                lo, hi = at(t0 - 0.07), at(t0 + 0.05)
                shut = lo + int(np.argmin(np.convolve(body, np.ones(5) / 5, "same")[lo:hi]))
                floor = body[shut] + 6
                s = e = shut
                while s > lo and body[s - 1] < floor: s -= 1
                while e < at(t0 + 0.1) and body[e + 1] < floor: e += 1
                t0, t1 = s * HOP / SR, max(e * HOP / SR, s * HOP / SR + 0.04)
                if phones[0] != "M":  # a silent run-up belongs to the pause, not to the closure
                    t0 = max(t0, t1 - 0.09)
                if i > 0 and flat[i - 1][3] > t0:
                    t0 = max(t0, result[-1]["t0"] + 0.02)
                    t1 = max(t1, t0 + 0.04)
                    result[-1]["t1"] = t0
                if i + 1 < len(flat):
                    flat[i + 1][0] = max(min(flat[i + 1][0], t1 + 0.02), t1)
                    flat[i + 1][3] = max(flat[i + 1][3], flat[i + 1][0] + 0.02)
            cut = np.linspace(t0, t1, len(phones) + 1)
            for p, s, e in zip(phones, cut, cut[1:]):
                result.append({"p": p, "t0": s, "t1": e, "amp": 1.0})
    vowels = [r for r in result if r["p"] in VOWELS]
    peak = {id(r): level[at(r["t0"]):at(r["t1"]) + 1].max() for r in vowels}
    mid = np.median(list(peak.values()))
    for r in vowels:  # stressed vowels open wider
        r["amp"] = float(np.clip(1 + (peak[id(r)] - mid) / 24, 0.7, 1.25))
    for a, b in zip(result, result[1:]):
        assert a["t0"] <= b["t0"] + 1e-6 and a["t1"] > a["t0"], (a, b)
    return [{**r, "t0": round(r["t0"], 3), "t1": round(r["t1"], 3), "amp": round(r["amp"], 2)} for r in result]


def main():
    phones = timeline(DIR / "voice.wav", json.loads((DIR / "voice.json").read_text())["lines"])
    (DIR / "phones.json").write_text(json.dumps(phones))
    print(len(phones), "phones")


if __name__ == "__main__":
    main()
