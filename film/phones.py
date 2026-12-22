"""Time every sound of the narration, for the lips in web/src/film.ts. Run it after film/voice.py.

    uv run --no-project --python 3.12 --with torch --with torchaudio --with numpy --with cmudict film/phones.py [recording.wav ...]

tools/align.py does the timing. It learns the sounds from what it hears and half a minute is little, so give it
some recordings of other voices too, each with its .txt.
Writes web/public/film/phones.json: {script: [word], phones: [{p, t0, t1, amp, word, stress, open?}]}.
"""
import json
import re
import sys
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, "tools")
import align  # noqa: E402

DIR, WORK = Path("web/public/film"), Path("out/film/lines")
BEFORE, AFTER = 0.25, 0.35  # s kept around each line
align.SAY |= {  # the voice is British, CMUdict is not
    "ask": ["AA S K"], "answer": ["AA N S AX"], "for": ["F AO", "F AX"], "been": ["B IY N", "B IH N"], "of": ["AX V", "AO V"],
    "what": ["W AO T", "W AX T"], "was": ["W AX Z", "W AO Z"],
}


def stressed(word, sounds):
    """Which of these sounds the word leans on, going by CMUdict."""
    vowels = [i for i, p in enumerate(sounds) if p[0] in "AEIOU"]
    says = [p[-1] for p in align.CMU[word][0] if p[-1].isdigit()]
    return vowels[min(says.index("1") if "1" in says else 0, len(vowels) - 1)]


def main(others):
    with wave.open(str(DIR / "voice.wav")) as w:
        rate, x = w.getframerate(), np.frombuffer(w.readframes(-1), "<i2")
    lines = json.loads((DIR / "voice.json").read_text())["lines"]
    text = [line["text"].replace("-", " ") for line in lines]
    # One recording without the long gaps, and where each piece of it came from.
    pieces = [x[int((line["t0"] - BEFORE) * rate):int((line["t1"] + AFTER) * rate)] for line in lines]
    begins = np.cumsum([0, *map(len, pieces)]) / rate
    WORK.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(f"{WORK}.wav", "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(np.concatenate(pieces).tobytes())
    WORK.with_suffix(".txt").write_text("\n".join(text))
    align.main([f"{WORK}.wav", *others])

    script, words = " ".join(text).split(), {}
    for q in json.loads(WORK.with_suffix(".json").read_text()):
        words.setdefault(q["w"], []).append(q)
    assert list(words) == list(range(len(script))), "a word is missing"
    n = rate // 50  # 20 ms
    level = 10 * np.log10(np.convolve((x / 32768.0) ** 2, np.ones(n) / n, "same")[::rate // 200] + 1e-9)  # dB, every 5 ms
    phones = []
    for i, sounds in words.items():
        lean = stressed(re.sub(r"[^a-z']", "", script[i].lower()), [q["p"] for q in sounds])
        for k, q in enumerate(sounds):
            piece = np.searchsorted(begins, q["t0"], "right") - 1
            t0, t1, let_go = (t - begins[piece] + lines[piece]["t0"] - BEFORE for t in (q["t0"], q["t1"], q["s"][1]))
            phones.append({"p": q["p"], "t0": t0, "t1": t1, "amp": 1, "word": i, "stress": k == lean, "open": let_go})
    vowels = [q for q in phones if q["p"][0] in "AEIOU"]
    loud = [level[int(q["t0"] * 200):int(q["t1"] * 200) + 1].max() for q in vowels]
    for q, db in zip(vowels, loud):  # louder is wider
        q["amp"] = round(float(np.clip(1 + (db - np.median(loud)) / 24, 0.7, 1.25)), 2)
    # Only lips let go of a closure. A hum lets go into a vowel, but not into silence or another closure.
    for q, then in zip(phones, [*phones[1:], None]):
        if q["p"] not in "PBM" or (q["p"] == "M" and not (then and then["t0"] - q["t1"] < 0.02 and then["p"][0] in "AEIOULRWY")):
            del q["open"]
        for key in {"t0", "t1", "open"} & q.keys():
            q[key] = round(float(q[key]), 3)
    assert all(a["t0"] < a["t1"] <= b["t0"] + 1e-6 for a, b in zip(phones, phones[1:])), "sounds overlap"
    (DIR / "phones.json").write_text(json.dumps({"script": script, "phones": phones}))
    print(len(phones), "sounds in", len(script), "words")


if __name__ == "__main__":
    main(sys.argv[1:])
