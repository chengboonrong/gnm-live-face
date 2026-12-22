"""The finished film: studio footage, live capture, type, the 68-channel comb and the score.

    source .envrc && python film/film.py                  # out/film/gnm-live-face.mp4
    source .envrc && python film/film.py 14.2 33.5        # stills at studio times, out/film/still-*.png
Inputs: studio.mov and trace.json (record.py), live-3.webm (capture_live.py), voice.wav/json (voice.py).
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
CUT, COMB_END, LIVE_AT, AFTER, SHELF, END = 13.0, 18.6, 22.9, 28.4, 31.15, 36.2  # studio seconds
LIVE, LIVE_FROM, LIVE_LEN = OUT / "live-3.webm", 1.2, 9.9
LIVE_LEAD = 0.035  # s; the recorder adds this much delay to the sound, measured as lips against words on three takes
BEAT, HIT = 0.65, 18.2  # eight beats from the cut to the landing
SWEEP, SPREAD = 16.62, 1.45  # must match SWEEP in web/src/film.ts
LEFT, PITCH, BASE, TALL, LIP_Y = 911, 14, 373, 250, 386  # comb geometry; BASE is the lip line's height at the cut
CREAM, CLAY = (255, 238, 218), (193, 108, 73)

trace = json.loads((OUT / "trace.json").read_text())
names, weights = trace["names"], np.array(trace["weights"])
voice = json.loads(Path("web/public/film/voice.json").read_text())
order = ["mouth_right"] + [n for n in names if n != "mouth_right"]  # same order as film.ts
turn = {n: SWEEP + SPREAD * i / len(order) for i, n in enumerate(order)}
RIGHT = LEFT + PITCH * (len(names) - 1)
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
SIDE, SIDE_Y = 1480, 560  # right of the head after the live take
PHRASES = [(said("Sixty-eight") - 0.05, said("to move") - 0.03, line_patch("Sixty-eight ways"), MID, TYPE_Y),
           (said("to move") - 0.03, said("I'm trying") - 0.06, line_patch("to move a face."), MID, TYPE_Y),
           (said("I'm trying") - 0.06, SWEEP + 0.02, line_patch("I'm trying all of them."), MID, TYPE_Y),
           (said("Nobody") - 0.05, said("This line") - 0.04, line_patch("Nobody wrote it.", 76), SIDE, SIDE_Y),
           (said("This line") - 0.04, 28.1, line_patch("This line, somebody did.", 68), SIDE, SIDE_Y)]
TITLE, SUB = line_patch("gnm-live-face", 104), line_patch("GNM Head  +  Gemini Live  +  three.js", 34)
TAG = face_font(30)


def background():
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    glow = np.exp(-(((xx - 620) / 900) ** 2 + ((yy - 470) / 640) ** 2))[..., None]
    base = np.array([17, 13, 11], np.float32) + glow * np.array([27, 16, 10], np.float32)
    noise = np.random.default_rng(1).normal(0, 0.7, (H, W, 1))  # breaks up banding
    return np.dstack([np.clip(base + noise, 0, 255), np.full((H, W), 255)]).astype(np.uint8)


def comb(c, t, w):
    grow = ease((t - CUT) / 0.38)
    c.drawRect(skia.Rect.MakeLTRB(620, BASE - 1.5, W + (RIGHT + 12 - W) * grow, BASE + 1.5), paint(CREAM, 0.85 - 0.5 * grow))
    for i, name in enumerate(names):
        up = ease((t - CUT - 0.05 - 0.0075 * i) / 0.22)
        if up <= 0:
            continue
        v, x = float(w[i]), LEFT + PITCH * i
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


TITLE_AT = 32.3


def arrive(plate, line, age, x, y):
    patch, width, pad, size = line
    return fx.over(plate, fx.rack(patch, age * FPS / 11 + 0.02, shift=(0, 16), sigma=5), (round(x - width / 2 - pad), y - pad - size))


def words(plate, t):
    for start, end, line, x, y in PHRASES:
        if start <= t < end:
            plate = arrive(plate, line, t - start, x, y)
    if t >= TITLE_AT:
        plate = arrive(plate, TITLE, t - TITLE_AT, 1390, 520)
    if t >= TITLE_AT + 0.35:
        plate = arrive(plate, SUB, t - TITLE_AT - 0.35, 1390, 600)
    if SWEEP + 0.02 <= t < COMB_END - 1e-6:
        done = sum(t >= turn[n] + 0.12 for n in names)
        c, digits = canvas_on(plate), BIG.measureText("0")
        tail = " of 68"
        x = MID - (2 * digits + BIG.measureText(tail)) / 2
        for k, ch in enumerate(f"{done:>2}"):  # fixed digit cells: the counter must not jitter
            c.drawString(ch, x + digits * k + (digits - BIG.measureText(ch)) / 2, TYPE_Y, BIG, paint(CREAM))
        c.drawString(tail, x + 2 * digits, TYPE_Y, BIG, paint(CREAM, 0.55 + 0.45 * ease((t - HIT) / 0.15)))
    return plate


def slide(t):
    """Sideways move of the footage, making room for type beside the head."""
    if LIVE_AT <= t < AFTER - 1e-6:
        return -300
    x = min(1.0, max(0.0, (t - 31.5) / 0.95))
    return round(-340 * x * x * x * (x * (6 * x - 15) + 10))


def shelf(c, t, w, foot):
    """The line comes back as the shelf under the bust, and the comb stands on it."""
    k = ease((t - SHELF) / 0.5)
    if k <= 0:
        return
    y = min(foot, H + 20) + 1
    c.drawRect(skia.Rect.MakeLTRB(W * (1 - k), y - 1.5, W, y + 1.5), paint(CREAM, 0.75))
    for i in range(len(names)):
        up = ease((t - TITLE_AT - 0.1 - 0.008 * i) / 0.25)
        if up > 0:
            v, x = float(w[i]), 965 + 12.6 * i
            color = [a + (b - a) * min(1, v * 1.5) for a, b in zip(CLAY, CREAM)]
            c.drawRoundRect(skia.Rect.MakeLTRB(x - 3, y - 5 - 8 * up - 170 * v, x + 3, y - 5), 3, 3, paint(color, up))


def compose(n, head, ground):
    t = n / FPS
    dx = slide(t)
    if dx:
        head = np.concatenate([head[:, -dx:], np.zeros((H, -dx, 4), np.uint8)], axis=1)
    plate = ground.copy()
    if CUT - 1e-6 <= t < COMB_END - 1e-6:
        comb(canvas_on(plate), t, weights[n])  # behind the head, so the line comes out from the face
    if t >= SHELF:
        solid = np.flatnonzero(head[..., 3].max(axis=1) > 128)
        shelf(canvas_on(plate), t, weights[n], H + 20 if solid[-1] == H - 1 else int(solid[-1]))
    a = head[..., 3:].astype(np.uint16)
    premul = np.dstack([((head[..., :3] * a + 127) // 255).astype(np.uint8), head[..., 3]])
    plate = fx.over(plate, np.ascontiguousarray(premul))
    k = (t - (CUT - 0.36)) / 0.33
    if k > 0 and t < CUT - 1e-6:  # the closed lips keep going: corner of the mouth to the edge of frame
        y = LIP_Y + (BASE - LIP_Y) * min(1, max(0, (t - 12.6) / 0.35))
        tip = 1204 + (W - 1204) * min(1, k) ** 2.2
        c = canvas_on(plate)
        c.drawRect(skia.Rect.MakeLTRB(1204, y - 5, tip, y + 5), paint(CREAM, 0.35, 7))
        c.drawRect(skia.Rect.MakeLTRB(1204, y - 1.5, tip, y + 1.5), paint(CREAM, 0.85))
    return words(plate, t)


def label(plate, age):
    """The live take is shown exactly as recorded, with only this tag on top."""
    text, k = "Live capture, unscripted", ease(age / 0.3)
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
    # Listening: thin out and leave the question hanging.
    for at, m, pan in [(19.5, 69, -.2), (20.8, 66, .2), (21.9, 64, 0)]:
        note(at, m, 0.07, pan, 0.8)
    # After the live take the music waits for the joke.
    turn_at = said("This line")
    for b in range(5):
        put(pot(), turn_at + b * BEAT, 0.24 if b % 2 == 0 else 0.13)
        note(turn_at + (b + 0.5) * BEAT, [62, 69, 74, 69, 66][b], 0.08, 0.25 * (-1) ** b)
    for at, m, pan in [(29.3, 62, -.2), (30.3, 69, .2)]:
        note(at, m, 0.07, pan, 0.8)
    # Set down on the shelf, then home.
    put(pot(92, 0.5), SHELF + 0.36, 0.42, -0.1)
    put(pot(62, 1.8), TITLE_AT, 0.45)
    for d, (m, pan) in enumerate([(50, 0), (57, -.2), (62, .2), (69, -.3), (74, .3), (78, -.15), (86, .4)]):
        note(TITLE_AT + 0.07 * d, m, 0.13, pan, 1.0)
    for i in range(0, len(names), 4):  # the comb standing up again
        put(struck(midi(scale[8 + i // 4]), 0.5, life=0.14), TITLE_AT + 0.15 + 0.008 * i, 0.04, i / 34 - 0.9)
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
    # The recorder starts sound some 40 ms after picture; raw PCM would lose that gap.
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(LIVE), "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    live = np.frombuffer(raw, np.float32)
    start = round((LIVE_FROM + LIVE_LEAD) * SR)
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
        "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "15", "-threads", "3",
        *COLOR, "-video_track_timescale", "15360", str(path)], stdin=subprocess.PIPE)
    if kind == "live":  # the recorder's frame times wobble, so put them on the film's 60 fps grid
        for i, f in enumerate(frames(LIVE, 0, first + count, "rgba", f"fps={FPS}")):
            if i >= first:
                enc.stdin.write(label(f.copy(), (i - first) / FPS).tobytes())
    else:
        ground = background()
        for i, head in enumerate(heads(first, count)):
            n = first + i
            if abs(n - round(CUT * FPS)) <= 3:  # picture and trace must change shot on the same frame
                assert (head[100:300, 1500:1700, 3].max() == 0) == (n >= round(CUT * FPS)), f"footage is off at frame {n}"
            enc.stdin.write(compose(n, head, ground).tobytes())
    enc.stdin.close()
    assert enc.wait() == 0
    return path


def main():
    if len(sys.argv) > 1:
        ground = background()
        for t in map(float, sys.argv[1:]):
            n = round(t * FPS)
            skia.Image.fromarray(compose(n, next(heads(n, 1)), ground), colorType=skia.kRGBA_8888_ColorType).save(str(OUT / f"still-{t:05.2f}.png"))
        return
    f = lambda t: round(t * FPS)
    a, b, c = f(LIVE_AT), f(END), f(CUT)
    spans = [("studio", 0, c), ("studio", c, a - c), ("live", f(LIVE_FROM), f(LIVE_LEN)), ("studio", a, b - a)]
    jobs = [(*s, OUT / f"part{i}.mp4") for i, s in enumerate(spans)]
    with ProcessPoolExecutor(5) as pool:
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
