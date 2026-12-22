"""Voice track for the film: VoiceStudio lines -> one WAV plus shifted character timings.

Run from the repo root with VoiceStudio open:
    source .envrc && python film/voice.py <voice_id>
Writes web/public/film/voice.wav and web/public/film/voice.json (both regenerable).
"""
import base64, hashlib, json, re, subprocess, sys, urllib.request, wave
from pathlib import Path
import numpy as np

API = "http://127.0.0.1:3900/elevenlabs/v1/text-to-speech/{}/with-timestamps"
RATE, SEED, OUT = 48000, 42, Path("web/public/film")
# (start second in the studio timeline, text, pause added after each sentence but the last)
LINES = [
    (3.0, "Oh. Is this me? Talking?", [0.75, 0.45]),
    (6.8, "Give me a second. I've been clay for quite a while.", [0.55]),
    (10.8, "So that's what a mouth is for.", []),
    (13.4, "Sixty-eight ways to move a face. I'm trying all of them.", [0.45]),
    # Hairstyles, heads and the page itself pass without a word.
    (32.1, "Ask me something. Anything. I'll be listening.", [0.35, 0.35]),
    # The live capture is cut in at 35.9; the studio timeline simply continues.
    (36.5, "That answer was live. Nobody wrote it. This line, somebody did.", [0.3, 0.6]),
    (41.9, "Anyway. Please don't put me back on the shelf.", [0.45]),
]
DURATION = 50.65


def speak(voice, text):
    body = json.dumps({"text": text, "language_code": "en", "seed": SEED}).encode()
    cache = Path("out/film/tts") / (hashlib.sha256(voice.encode() + body).hexdigest()[:16] + ".json")
    if not cache.exists():  # retiming the film must not re-synthesise the lines
        req = urllib.request.Request(API.format(voice), body, {"Content-Type": "application/json"})
        data = urllib.request.urlopen(req, timeout=120).read()
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_bytes(data)
    reply = json.loads(cache.read_bytes())
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", "-", "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"],
                         input=base64.b64decode(reply["audio_base64"]), capture_output=True, check=True).stdout
    return np.frombuffer(pcm, np.float32), reply["alignment"]


def quietest(x, lo, hi, win=0.02):
    """Centre of the quietest 20 ms between two times, so a cut never lands in a word."""
    n = int(win * RATE)
    starts = np.arange(int(lo * RATE), max(int(lo * RATE) + 1, int(hi * RATE) - n), n // 4)
    rms = [float(np.sqrt((x[s:s + n] ** 2).mean())) for s in starts]
    i = int(np.argmin(rms))
    return (starts[i] + n // 2) / RATE, rms[i]


def main(voice):
    track = np.zeros(int(DURATION * RATE), np.float32)
    chars, starts, ends, lines = [], [], [], []
    for at, text, pauses in LINES:
        x, a = speak(voice, text)
        c, s, e = a["characters"], a["character_start_times_seconds"], a["character_end_times_seconds"]
        assert "".join(c) == text, f"alignment text differs: {''.join(c)!r}"
        stops = [m.start() for m in re.finditer(r"[.?!] ", text)]
        assert len(stops) == len(pauses), text
        cuts = [0.0]
        for i in stops:
            cut, rms = quietest(x, s[i - 1], s[i + 2] + 0.08)
            print(f"  cut {text[:i + 1]!r} at {cut:.2f}s rms {rms:.4f}")
            cuts.append(cut)
        cuts.append(len(x) / RATE)
        offset, begin = at, len(chars)
        for k, (lo, hi) in enumerate(zip(cuts, cuts[1:])):
            seg = x[int(lo * RATE):int(hi * RATE)].copy()
            fade = np.linspace(0, 1, int(0.008 * RATE), dtype=np.float32)
            seg[:len(fade)] *= fade
            seg[-len(fade):] *= fade[::-1]
            p = int((offset + lo) * RATE)
            track[p:p + len(seg)] += seg
            for i, ch in enumerate(c):
                first, last = (0 if k == 0 else stops[k - 1] + 1), (stops[k] if k < len(stops) else len(c) - 1)
                if first <= i <= last:
                    chars.append(ch)
                    starts.append(max(s[i], lo) + offset)
                    ends.append(min(max(e[i], lo), hi) + offset)
            if k < len(pauses):
                offset += pauses[k]
        chars.append(" "); starts.append(ends[-1]); ends.append(ends[-1])
        lines.append({"text": text, "t0": round(starts[begin], 3), "t1": round(ends[-1], 3)})
        print(f"{lines[-1]['t0']:6.2f}-{lines[-1]['t1']:6.2f} {text}")
    for a, b in zip(lines, lines[1:]):
        assert a["t1"] < b["t0"], f"overlap: {a} {b}"
    assert np.all(np.diff(starts) >= -1e-6), "timings not monotonic"
    track *= 0.8 / np.abs(track).max()
    OUT.mkdir(parents=True, exist_ok=True)
    with wave.open(str(OUT / "voice.wav"), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE)
        w.writeframes((track * 32767).astype("<i2").tobytes())
    (OUT / "voice.json").write_text(json.dumps({"duration": DURATION, "lines": lines, "alignment": {
        "characters": chars, "character_start_times_seconds": starts, "character_end_times_seconds": ends}}))


main(sys.argv[1])
