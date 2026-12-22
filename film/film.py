"""The finished film: studio footage, the real page, type, the 68-channel comb and the score.

    source .envrc && python film/film.py                  # out/film/gnm-live-face.mp4
    source .envrc && python film/film.py 14.2 33.5        # stills at studio times, out/film/still-*.png
Inputs: studio.mov and trace.json (record.py), nose and talk-*.webm/json (capture.py), voice.wav/json (voice.py).
Bars are the real per-frame morph weights; every note of the score is synthesised here.
"""
import json, re, subprocess, sys, wave
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import numpy as np
import skia

sys.path.insert(0, "vendor/cinetic/skills/cinetic-studio/scripts")
import fx  # noqa: E402

OUT, FPS, W, H, SR = Path("out/film"), 60, 1920, 1080, 48000
LIVE, LIVE_FROM, LIVE_LEN = OUT / "talk-1.webm", 0.95, 9.3
BEAT = 0.65
LEFT, PITCH, TALL = 911, 14, 250  # comb geometry
CREAM, CLAY = (255, 238, 218), (193, 108, 73)

trace = json.loads((OUT / "trace.json").read_text())
cue = trace["cues"]  # studio seconds, from web/src/film.ts
CUT, SWEEP, SPREAD, HIT, COMB_END, LIVE_AT, SHELF, TITLE_AT, END = *(cue[k] for k in "comb sweep spread land combEnd live shelf title".split()), trace["frames"] / FPS
nose = json.loads((OUT / "nose.json").read_text())
names, weights, corner = trace["names"], np.array(trace["weights"]), trace["corner"]
voice = json.loads(Path("web/public/film/voice.json").read_text())
order = ["mouth_right"] + [n for n in names if n != "mouth_right"]  # same order as film.ts
turn = {n: SWEEP + SPREAD * i / len(order) for i, n in enumerate(order)}
beat = lambda n: HIT + n * BEAT  # as in film.ts
RIGHT = LEFT + PITCH * (len(names) - 1)
BASE = corner[-1][1]  # the comb stands where the lip line is at the cut
GROUPS = [("cheeks", "cheek_"), ("eyes", "eyes_"), ("jaw", "jaw_"), ("lips", "lip"), ("nose", "nose_"), ("tongue", "tongue_")]


def said(phrase):
    """When the voice starts a phrase."""
    a = voice["alignment"]
    return a["character_start_times_seconds"]["".join(a["characters"]).index(phrase)]


def ease(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3


def face_font(size, weight=skia.FontStyle.kMedium_Weight):
    style = skia.FontStyle(weight, skia.FontStyle.kNormal_Width, skia.FontStyle.kUpright_Slant)
    tf = skia.FontMgr().matchFamilyStyle("Avenir Next", style)
    assert tf and tf.getFamilyName() == "Avenir Next"
    font = skia.Font(tf, size)
    font.setSubpixel(True)
    font.setEdging(skia.Font.Edging.kAntiAlias)
    return font


def paint(color, alpha=1.0, blur=0):
    p = skia.Paint(AntiAlias=True, Color=skia.Color(*(int(c) for c in color), int(255 * alpha)))
    if blur:
        p.setMaskFilter(skia.MaskFilter.MakeBlur(skia.kNormal_BlurStyle, blur))
    return p


def canvas_on(array):
    return skia.Canvas(array, colorType=skia.kRGBA_8888_ColorType, alphaType=skia.kPremul_AlphaType)


def line_patch(text, size=88):
    """One line as a premultiplied patch padded for the focus move; returns patch and its ink width."""
    font, pad = face_font(size), 60
    width = font.measureText(text)
    patch = np.zeros((size * 2 + pad, int(width) + 2 * pad, 4), np.uint8)
    canvas_on(patch).drawString(text, pad, pad + size, font, paint(CREAM))
    return patch, width, pad, size


BIG, SMALL = face_font(88), face_font(27)
MID, TYPE_Y = LEFT + PITCH * 33.5, 650
SIDE, SIDE_Y = 1435, 560  # right of the head and the widest hair
PHRASES = [(cue["hair"], cue["heads"], line_patch("Fourteen hairstyles."), SIDE, SIDE_Y),
           (cue["heads"], cue["own"], line_patch("Thirteen heads."), SIDE, SIDE_Y),
           (cue["own"], cue["page"], line_patch("Or make your own."), SIDE, SIDE_Y),
           (said("Sixty-eight") - 0.05, said("to move") - 0.03, line_patch("Sixty-eight ways"), MID, TYPE_Y),
           (said("to move") - 0.03, said("I'm trying") - 0.06, line_patch("to move a face."), MID, TYPE_Y),
           (said("I'm trying") - 0.06, SWEEP + 0.02, line_patch("I'm trying all of them."), MID, TYPE_Y),
           (said("Nobody") - 0.05, said("This line") - 0.04, line_patch("Nobody wrote it.", 76), SIDE, SIDE_Y),
           (said("This line") - 0.04, cue["leave"] - 0.3, line_patch("This line, somebody did.", 68), SIDE, SIDE_Y)]
TITLE, SUB = line_patch("gnm-live-face", 104), line_patch("GNM Head  +  Gemini Live or GPT-Live  +  three.js", 34)
TAG = face_font(30)


def background(x=620, y=470, wide=900):
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    glow = np.exp(-(((xx - x) / wide) ** 2 + ((yy - y) / 640) ** 2))[..., None]
    base = np.array([17, 13, 11], np.float32) + glow * np.array([27, 16, 10], np.float32)
    noise = np.random.default_rng(1).normal(0, 0.7, (H, W, 1))  # breaks up banding
    return np.dstack([np.clip(base + noise, 0, 255), np.full((H, W), 255)]).astype(np.uint8)


GROUNDS = lambda: (background(), background(W / 2, 740, 1300))


def comb(c, t, w):
    grow = ease((t - CUT) / 0.38)
    c.drawRect(skia.Rect.MakeLTRB(620, BASE - 1.5, W + (RIGHT + 12 - W) * grow, BASE + 1.5), paint(CREAM, 0.85 - 0.5 * grow))
    for i, name in enumerate(names):
        up = ease((t - CUT - 0.05 - 0.0075 * i) / 0.22)
        if up <= 0:
            continue
        v, x = min(1.25, float(w[i])), LEFT + PITCH * i  # a feeling can go over 1
        top = BASE - 5 - 9 * up - TALL * v
        color = [a + (b - a) * min(1, v * 1.5) for a, b in zip(CLAY, CREAM)]
        if v > 0.05:
            c.drawRoundRect(skia.Rect.MakeLTRB(x - 5, top, x + 5, BASE - 5), 5, 5, paint(CLAY, min(0.6, v), 11))
        c.drawRoundRect(skia.Rect.MakeLTRB(x - 3.5, top, x + 3.5, BASE - 5), 3.5, 3.5, paint(color, up))
    for label, prefix in GROUPS:
        ids = [i for i, n in enumerate(names) if n.startswith(prefix) and not n.startswith("lip_corner")]
        x = LEFT + PITCH * (ids[0] + ids[-1]) / 2
        live = min(1, 1.6 * max(w[i] for i in ids))
        shown = ease((t - CUT - 0.35) / 0.4)
        c.drawString(label, x - SMALL.measureText(label) / 2, BASE + 44, SMALL, paint(CREAM, shown * (0.42 + 0.58 * live)))


def arrive(plate, line, age, x, y):
    patch, width, pad, size = line
    return fx.over(plate, fx.rack(patch, age * FPS / 11 + 0.02, shift=(0, 16), sigma=5), (round(x - width / 2 - pad), y - pad - size))


def words(plate, t):
    for start, end, line, x, y in PHRASES:
        if start <= t < end:
            plate = arrive(plate, line, t - start, x, y)
    if t >= TITLE_AT:
        plate = arrive(plate, TITLE, t - TITLE_AT, W / 2, 330)
    if t >= TITLE_AT + 0.35:
        plate = arrive(plate, SUB, t - TITLE_AT - 0.35, W / 2, 410)
    if SWEEP + 0.02 <= t < COMB_END - 1e-6:
        done = sum(t >= turn[n] + 0.12 for n in names)
        c, digits = canvas_on(plate), BIG.measureText("0")
        tail = " of 68"
        x = MID - (2 * digits + BIG.measureText(tail)) / 2
        for k, ch in enumerate(f"{done:>2}"):  # fixed digit cells: the counter must not jitter
            c.drawString(ch, x + digits * k + (digits - BIG.measureText(ch)) / 2, TYPE_Y, BIG, paint(CREAM))
        c.drawString(tail, x + 2 * digits, TYPE_Y, BIG, paint(CREAM, 0.55 + 0.45 * ease((t - HIT) / 0.15)))
    return plate


def compose(n, head, grounds):
    """`grounds` is the background with its light behind him, and with its light behind the whole shelf."""
    t = n / FPS
    k = ease((t - SHELF) / 1.5)
    plate = grounds[0].copy() if k == 0 else grounds[1].copy() if k == 1 else (grounds[0] * (1 - k) + grounds[1] * k).astype(np.uint8)
    if CUT - 1e-6 <= t < COMB_END - 1e-6:
        comb(canvas_on(plate), t, weights[n])  # behind the head, so the line comes out from the face
    if t > SHELF:  # the line comes back as the shelf that he is standing on
        foot = int(np.flatnonzero(head[..., 3].max(axis=1) > 128)[-1])
        y = min(H + 20, foot + 1 if foot < H - 1 else H + 20)
        canvas_on(plate).drawRect(skia.Rect.MakeLTRB(W * (1 - ease((t - SHELF) / 0.7)), y - 1.5, W, y + 1.5), paint(CREAM, 0.75))
    a = head[..., 3:].astype(np.uint16)
    premul = np.dstack([((head[..., :3] * a + 127) // 255).astype(np.uint8), head[..., 3]])
    plate = fx.over(plate, np.ascontiguousarray(premul))
    k = (t - (CUT - 0.36)) / 0.33
    if k > 0 and t < CUT - 1e-6:  # the closed lips keep going: corner of the mouth to the edge of frame
        x, y = corner[n]
        tip = x + (W - x) * min(1, k) ** 2.2
        c = canvas_on(plate)
        c.drawRect(skia.Rect.MakeLTRB(x, y - 5, tip, y + 5), paint(CREAM, 0.35, 7))
        c.drawRect(skia.Rect.MakeLTRB(x, y - 1.5, tip, y + 1.5), paint(CREAM, 0.85))
    return words(plate, t)


def label(plate, age, text):
    """The page is shown exactly as recorded, with only this tag on top."""
    k = ease(age / 0.3)
    c, y = canvas_on(plate), H - 74
    c.drawRoundRect(skia.Rect.MakeLTRB(44, y - 40, 44 + 76 + TAG.measureText(text), y + 20), 30, 30, paint((30, 24, 20), 0.92 * k))
    c.drawCircle(76, y - 10, 8, paint((230, 80, 60), k))
    c.drawString(text, 98, y, TAG, paint(CREAM, k))
    return plate


# --- score: struck clay, all synthesised ---------------------------------------------------------
def struck(freq, seconds, ratios=(1, 3.93, 9.2), decay=(1, .28, .1), level=(1, .32, .12), life=0.5):
    """Marimba-like bar: tuned partials with their own decays and a soft mallet attack."""
    t = np.arange(int(seconds * SR)) / SR
    y = sum(a * np.sin(2 * np.pi * freq * r * t) * np.exp(-t / (life * d)) for r, d, a in zip(ratios, decay, level) if freq * r < 18000)
    return y * np.minimum(1, t / 0.002)


def pot(freq=74, seconds=0.9):
    """Hand on a clay pot: a falling air tone plus a short slap."""
    t = np.arange(int(seconds * SR)) / SR
    phase = 2 * np.pi * np.cumsum(freq * (1 + 0.9 * np.exp(-t / 0.028))) / SR
    slap = np.random.default_rng(3).normal(size=len(t)) * np.exp(-t / 0.006) * 0.12
    return (np.sin(phase) * np.exp(-t / 0.2) + slap) * np.minimum(1, t / 0.0015)


def rubber(bends):
    """Clay being pulled: a hum that climbs with the stretch, from (second, midi note) to (second, midi note)."""
    t = np.arange(int(bends[-1][0] * SR)) / SR
    pitch = np.convolve(np.interp(t, *zip(*bends)), np.ones(4800) / 4800, "same")
    pitch[:2400], pitch[-2400:] = pitch[2400], pitch[-2401]
    phase = 2 * np.pi * np.cumsum(440 * 2 ** ((pitch - 69) / 12) * (1 + 0.007 * np.sin(2 * np.pi * 6 * t))) / SR
    return sum(a * np.sin(k * phase) for k, a in ((1, 1), (2, .35), (3, .12))) * np.minimum(1, t / 0.05) * np.minimum(1, (t[-1] - t) / 0.03)


def boing(freq=220, seconds=0.9):
    """And let go."""
    t = np.arange(int(seconds * SR)) / SR
    phase = 2 * np.pi * np.cumsum(freq * (1 + 0.3 * np.exp(-t / 0.17) * np.cos(2 * np.pi * 9 * t))) / SR
    return (np.sin(phase) + 0.3 * np.sin(2 * phase)) * np.exp(-t / 0.22) * np.minimum(1, t / 0.003)


def score():
    """Music over the studio timeline; the live take gets none."""
    n = int(END * SR)
    dry = np.zeros((n + 3 * SR, 2))

    def put(y, at, gain, pan=0.0):
        s = round(at * SR)
        angle = (pan + 1) * np.pi / 4
        dry[s:s + len(y)] += y[:, None] * gain * np.array([np.cos(angle), np.sin(angle)]) * 1.414

    midi = lambda m: 440 * 2 ** ((m - 69) / 12)
    note = lambda at, m, gain=0.085, pan=0.0, life=0.5: put(struck(midi(m), 3.2 * life, life=life), at, gain, pan)

    # Waking: a hand on the clay as the light comes up, then the eyes.
    put(pot(58, 1.6), 0.12, 0.34)
    put(pot(66, 1.2), 1.42, 0.22)
    for at, m, pan in [(0.77, 50, -.2), (2.07, 57, .1), (2.45, 74, .3), (2.62, 81, -.3)]:
        note(at, m, 0.11, pan, 0.9)
    # First words, first joke: a few loose notes, then a pulse once it finds its feet.
    for at, m, pan in [(3.9, 62, -.2), (5.85, 69, .2), (6.5, 66, 0)]:
        note(at, m, 0.08, pan, 0.8)
    for b in range(-10, 0):
        at = CUT + b * BEAT
        put(pot(), at, 0.20 if b % 2 == 0 else 0.11)
        if b % 2 == 0:
            note(at + BEAT * 0.5, [62, 69, 66, 74, 69][(b + 10) // 2], 0.07, 0.25 * (-1) ** (b // 2))
    # The line drawn from the lips: a short breath that lands on the cut.
    k = int(0.36 * SR)
    air = np.convolve(np.random.default_rng(5).normal(size=k), np.ones(24) / 24, "same") * np.linspace(0, 1, k) ** 3
    put(air, CUT - 0.36, 0.22, 0.4)
    for b in range(5):
        put(pot(), CUT + b * BEAT, 0.30 if b % 2 == 0 else 0.17)
        put(pot(148, 0.4), CUT + (b + 0.5) * BEAT, 0.07, 0.35)
    for at, m in [(0, 62), (0.5, 69), (1, 74), (1.75, 69), (2.5, 66), (3, 69), (3.5, 74), (4.25, 76)]:
        note(CUT + at * BEAT, m, 0.085, 0.25 if m > 70 else -0.2)
    # One note per channel, at the moment and place its bar jumps.
    scale = [50 + 12 * o + s for o in range(5) for s in (0, 2, 4, 7, 9)]
    for i, name in enumerate(order):
        pitch = scale[4 + round(i / (len(order) - 1) * 20)]
        put(struck(midi(pitch), 0.7, life=0.16), turn[name] + 0.07, 0.10 + 0.06 * i / len(order), names.index(name) / 33.5 * 0.8 - 0.8)
    put(pot(62, 1.4), HIT, 0.5)
    for m, pan in [(50, 0), (62, -.3), (69, .3), (78, -.15), (86, .4)]:
        note(HIT, m, 0.13, pan, 0.9)
    # Every hairstyle and every head lands on a note, over a pulse that goes on through the page.
    for b in range(2, 20):
        put(pot(), beat(b), (0.30 if b % 2 == 0 else 0.17) * (1 if b < 14 else 0.7))
        put(pot(148, 0.4), beat(b + 0.5), 0.07, 0.35)
    for b, m in zip(range(2, 6), (62, 66, 69, 74)):
        note(beat(b), m, 0.11, 0.3 * (-1) ** b, 0.7)
    for i in range(12):
        note(beat(6 + i / 2), scale[5 + i + i // 6], 0.09, 0.45 * (-1) ** i, 0.35)
    put(pot(62, 1.4), cue["own"], 0.42)
    for m, pan in [(50, 0), (62, -.3), (66, .3), (69, -.15), (74, .4)]:
        note(cue["own"], m, 0.12, pan, 0.9)
    # On the page: a click, a hand on the clay, the stretch and the release, when they really happened.
    page = lambda name: cue["page"] + nose[name] - nose["begin"]
    put(struck(1480, 0.15, life=0.05), page("click"), 0.12, 0.5)
    put(pot(92, 0.5), page("grab"), 0.36)
    held = page("let_go") - page("grab")
    put(rubber([(0, 50), (0.42 * held, 60), (0.72 * held, 55), (held, 64)]), page("grab"), 0.1)
    put(boing(), page("let_go"), 0.2)
    put(pot(110, 0.6), cue["nose"] + 0.2, 0.3, -0.1)  # he looks at it
    # Listening: thin out and leave the question hanging.
    ask = said("Ask me")
    for at, m, pan in [(0.3, 69, -.2), (1.6, 66, .2), (2.7, 64, 0)]:
        note(ask + at, m, 0.07, pan, 0.8)
    # After the live take the music waits for the joke.
    turn_at = said("This line")
    for b in range(5):
        put(pot(), turn_at + b * BEAT, 0.24 if b % 2 == 0 else 0.13)
        note(turn_at + (b + 0.5) * BEAT, [62, 69, 74, 69, 66][b], 0.08, 0.25 * (-1) ** b)
    for at, m, pan in [(said("Anyway") + 0.3, 62, -.2), (said("Anyway") + 1.3, 69, .2)]:
        note(at, m, 0.07, pan, 0.8)
    # Set down on the shelf; the light finds the others in pairs, they open their eyes, and he looks both ways.
    put(pot(92, 0.5), SHELF + 0.42, 0.42, -0.1)
    for pair in range(4):
        for side in (-1, 1):
            far = side * (pair + 1) / 4.5
            note(SHELF + 0.5 + 0.2 * pair, (62, 66, 69, 74)[pair] + (0 if side < 0 else 12), 0.05, far, 0.5)
            put(struck(midi((86, 83, 90, 88)[pair] - (0 if side < 0 else 5)), 0.6, life=0.16), cue["wake"] + 0.16 + 0.11 * pair + 0.05 * side, 0.06, far)
    put(pot(148, 0.4), cue["wake"] + 0.25, 0.14, -0.5)
    put(pot(148, 0.4), cue["wake"] + 0.7, 0.14, 0.5)
    put(pot(62, 1.8), TITLE_AT, 0.45)
    for d, (m, pan) in enumerate([(50, 0), (57, -.2), (62, .2), (69, -.3), (74, .3), (78, -.15), (86, .4)]):
        note(TITLE_AT + 0.07 * d, m, 0.13, pan, 1.0)
    # Small warm room.
    rng, m = np.random.default_rng(9), int(0.9 * SR)
    tail = rng.normal(size=(m, 2)) * np.exp(-np.arange(m) / (0.2 * SR))[:, None]
    spec = np.fft.rfft(tail, axis=0) * (1 / (1 + (np.fft.rfftfreq(m, 1 / SR) / 2600) ** 2))[:, None]
    tail = np.fft.irfft(spec, m, axis=0)
    tail /= np.sqrt((tail ** 2).sum(0))
    size = len(dry) + m
    wet = np.fft.irfft(np.fft.rfft(dry, size, axis=0) * np.fft.rfft(tail, size, axis=0), size, axis=0)[:len(dry)]
    return (dry + 0.22 * wet)[:n]


def save(path, y):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(y, -1, 1) * 32767).astype("<i2").tobytes())


def mix(path):
    with wave.open("web/public/film/voice.wav") as w:
        v = np.frombuffer(w.readframes(-1), "<i2").astype(np.float64) / 32768
    env = np.convolve(np.abs(v), np.ones(4800) / 4800, "same")
    duck = 1 - 0.45 * np.convolve(np.clip(env / 0.05, 0, 1), np.ones(7200) / 7200, "same")
    music = score() * duck[:, None] * 0.8
    cut = round(LIVE_AT * SR)
    out = int(0.35 * SR)  # the last note dies before the live take
    music[cut - out:cut] *= np.linspace(1, 0, out)[:, None] ** 0.7
    music[cut:cut + SR // 100] *= np.linspace(0, 1, SR // 100)[:, None]
    studio = music + v[:, None] * 0.95
    # The recorder starts sound some time after picture; raw PCM would lose that gap.
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(LIVE), "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    live = np.frombuffer(raw, np.float32)
    start = round((LIVE_FROM + json.loads(LIVE.with_suffix(".json").read_text())["lead"]) * SR)
    live = live[start:start + round(LIVE_LEN * SR)]
    assert len(live) == round(LIVE_LEN * SR), "live take too short"
    voiced = lambda x: np.sqrt((x[np.abs(x) > 0.02] ** 2).mean())
    live = live * voiced(v) * 0.95 / voiced(live)
    y = np.concatenate([studio[:cut], np.repeat(live[:, None], 2, 1), studio[cut:]])
    fade = int(0.6 * SR)
    y[-fade:] *= np.linspace(1, 0, fade)[:, None]
    save(path, y / max(1, np.abs(y).max() / 0.95))


def loudness(path):
    """Integrated LUFS. One fixed gain keeps the dynamics; loudnorm rides the level on a clip this short."""
    log = subprocess.run(["ffmpeg", "-i", str(path), "-af", "ebur128", "-f", "null", "-"], capture_output=True, text=True, check=True).stderr
    return float(re.findall(r"I:\s+(-?[\d.]+) LUFS", log)[-1])


COLOR = ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"]


def frames(source, first, count, pix, extra):
    """Raw frames, exactly as numbered in the source: no duplicates, no drops."""
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-ss", f"{max(0, first - 0.5) / FPS:.6f}", "-i", str(source), "-frames:v", str(count),
        "-vf", extra, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", pix, "-"], stdout=subprocess.PIPE)
    for _ in range(count):
        raw = p.stdout.read(W * H * 4)
        assert len(raw) == W * H * 4, f"{source} ended early"
        yield np.frombuffer(raw, np.uint8).reshape(H, W, 4)
    p.stdout.close()
    assert p.wait() == 0


def heads(first, count):
    return frames(OUT / "studio.mov", first, count, "rgba", "scale=in_color_matrix=bt709:in_range=tv")


def part(job):
    """One contiguous piece of the film, encoded with settings that join without re-encoding."""
    kind, first, count, path = job
    enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-threads", "3",
        *COLOR, "-video_track_timescale", "15360", str(path)], stdin=subprocess.PIPE)
    if kind != "studio":  # the recorder's frame times wobble, so put them on the film's 60 fps grid
        source, tag = {"live": (LIVE, "Live capture, unscripted"), "page": (OUT / "nose.webm", "Screen capture, real time")}[kind]
        for i, f in enumerate(frames(source, 0, first + count, "rgba", f"fps={FPS}")):
            if i >= first:
                enc.stdin.write(label(f.copy(), (i - first) / FPS, tag).tobytes())
    else:
        grounds = GROUNDS()
        for i, head in enumerate(heads(first, count)):
            n = first + i
            if abs(n - round(CUT * FPS)) <= 3:  # picture and trace must change shot on the same frame
                assert (head[100:300, 1500:1700, 3].max() == 0) == (n >= round(CUT * FPS)), f"footage is off at frame {n}"
            enc.stdin.write(compose(n, head, grounds).tobytes())
    enc.stdin.close()
    assert enc.wait() == 0
    return path


def main():
    if len(sys.argv) > 1:
        grounds = GROUNDS()
        for t in map(float, sys.argv[1:]):
            n = round(t * FPS)
            skia.Image.fromarray(compose(n, next(heads(n, 1)), grounds), colorType=skia.kRGBA_8888_ColorType).save(str(OUT / f"still-{t:05.2f}.png"))
        return
    f = lambda t: round(t * FPS)
    c, p, q, a, b = f(CUT), f(cue["page"]), f(cue["nose"]), f(LIVE_AT), f(END)
    spans = [("studio", 0, c), ("studio", c, p - c), ("page", f(nose["begin"]), q - p), ("studio", q, a - q), ("live", f(LIVE_FROM), f(LIVE_LEN)), ("studio", a, b - a)]
    jobs = [(*s, OUT / f"part{i}.mp4") for i, s in enumerate(spans)]
    with ProcessPoolExecutor(7) as pool:
        sound = pool.submit(mix, OUT / "mix.wav")
        paths = list(pool.map(part, jobs))
        sound.result()
    (OUT / "list.txt").write_text("".join(f"file '{p.name}'\n" for p in paths))
    gain = -15 - loudness(OUT / "mix.wav")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-i", str(OUT / "list.txt"), "-i", str(OUT / "mix.wav"), "-map", "0:v", "-map", "1:a",
        "-c:v", "copy", "-af", f"volume={gain:.2f}dB,alimiter=limit=0.82:level=0:latency=1", "-c:a", "aac", "-b:a", "256k",
        "-movflags", "+faststart", str(OUT / "gnm-live-face.mp4")], check=True)
    for p in [*paths, OUT / "list.txt"]:
        p.unlink()
    print(f"{sum(s[2] for s in spans)} frames, gain {gain:+.1f} dB")


if __name__ == "__main__":
    main()
