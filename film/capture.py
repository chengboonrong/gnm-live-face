"""Record the real page: the actual tab, in real time, with the head that the film's own ends up with.

Needs the dev server on port 5190; to talk, also GEMINI_API_KEY in .env (read by the server only).
    uv run --with playwright --with numpy film/capture.py nose                       # a hand pulls its nose
    uv run --with playwright --with numpy film/capture.py talk-<take> "question"     # a live answer
Writes out/film/<name>.webm and .json: what happened when, in seconds of the recording, and for a talk `lead`, how
much its sound is behind its picture.
`nose` also writes web/public/film/nosed.json, the head it leaves behind, for film.ts and for the talk.
"""
import asyncio, base64, json, math, os, subprocess, sys, time
from pathlib import Path
import numpy as np
from playwright.async_api import async_playwright

OUT, HIM, NOSED = Path("out/film"), Path("web/src/film-him.json"), Path("web/public/film/nosed.json")
BEAT = 0.65  # s, as in film.ts
# Tap whatever the page sends to the speakers, so picture and sound keep the page's own sync.
TAP = """
const connect = AudioNode.prototype.connect;
AudioNode.prototype.connect = function (to, ...rest) {
  if (to instanceof AudioDestinationNode) {
    const ctx = to.context;
    ctx.tap ??= window.audioTap = ctx.createMediaStreamDestination();
    connect.call(this, ctx.tap);
  }
  return connect.call(this, to, ...rest);
};
window.shareTab = async () => {
  window.tab = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 60, width: 1920, height: 1080 }, preferCurrentTab: true });
};
window.record = () => {
  const mix = new AudioContext(), out = mix.createMediaStreamDestination();
  const silence = new ConstantSourceNode(mix, { offset: 0 }); // without any sound the recorder never starts
  silence.connect(out); silence.start();
  // The page reaches the speakers only after the model talks; join the tap when it appears.
  const wait = setInterval(() => { if (window.audioTap) { clearInterval(wait); mix.createMediaStreamSource(window.audioTap.stream).connect(out); } }, 10);
  const rec = new MediaRecorder(new MediaStream([...window.tab.getVideoTracks(), ...out.stream.getAudioTracks()]),
    { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 30e6, audioBitsPerSecond: 192e3 });
  const chunks = [], log = window.log = [];
  let t0; rec.onstart = () => { t0 = performance.now(); };
  window.clock = () => (performance.now() - t0) / 1000;
  const note = () => log.push({ t: Math.round(clock() * 1000) / 1000, state: document.querySelector('#state').value,
    lines: [...document.querySelectorAll('#transcript p')].map(p => p.textContent) });
  new MutationObserver(note).observe(document.querySelector('#talk'), { childList: true, subtree: true, characterData: true, attributes: true });
  window.frames60 = 0; const count = () => { window.frames60++; requestAnimationFrame(count); }; count();
  rec.ondataavailable = e => chunks.push(e.data);
  window.finish = () => new Promise(done => { rec.onstop = async () => {
    const url = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(new Blob(chunks)); });
    done(url.slice(url.indexOf(',') + 1)); }; rec.stop(); });
  rec.start();
};
// The tap does not wait for the loudspeaker, so the lips must not either.
window.unspoken = () => {
  const slider = document.querySelector('#delay'); slider.step = 'any';
  slider.value = -(window.audioTap?.context.outputLatency ?? 0);
  return Number(slider.value);
};
// A clapperboard: the picture goes black, and if the page has a voice it clicks at that moment. Returns when, by clock().
window.clap = async times => {
  const ctx = window.audioTap?.context, board = document.body.appendChild(document.createElement('div')), when = [];
  const frame = () => new Promise(requestAnimationFrame);
  board.style = 'position: fixed; inset: 0; z-index: 99; background: #000; display: none';
  for (let i = 0; i < times; i++) {
    if (ctx) {
      const at = ctx.currentTime + 0.25, click = new AudioBufferSourceNode(ctx, { buffer: new AudioBuffer({ length: 480, sampleRate: 48000 }) });
      click.buffer.getChannelData(0).fill(0.9);
      click.connect(ctx.tap); click.start(at);
      while (ctx.currentTime < at) await frame();
    } else await frame();
    board.style.display = 'block'; when.push(clock()); await new Promise(r => setTimeout(r, 120)); board.style.display = 'none';
    await new Promise(r => setTimeout(r, 180 + 37 * i));
  }
  board.remove();
  return when;
};
// The recorder does not see the mouse, so the page draws one.
window.pointer = () => {
  const hand = document.body.appendChild(document.createElement('div'));
  hand.style = 'position: fixed; left: 0; top: 0; z-index: 98; pointer-events: none; filter: drop-shadow(0 1px 2px #0006)';
  const draw = inside => `<svg width="44" height="44" viewBox="0 0 34 34" fill="#fff" stroke="#1b1816" stroke-width="1.6" stroke-linejoin="round">${inside}</svg>`;
  const arrow = draw('<path fill="#1b1816" stroke="#fff" d="M3 2v21l5-4.6 3.4 7.6 3.7-1.7-3.3-7.4H19z"/>');
  const fist = up => draw(`<rect x="6.5" y="${13 + up}" width="21" height="${14 - up}" rx="6.5"/>` +
    [0, 1, 2, 3].map(i => `<rect x="${7 + 5 * i}" y="${[10, 8.5, 8.5, 10][i] - up}" width="5.2" height="${9 + up}" rx="2.6"/>`).join('') +
    '<rect x="4" y="16" width="5.6" height="8.5" rx="2.8"/>');
  let held = false, at = [0, 0];
  const show = () => {
    const over = document.elementFromPoint(...at), face = over?.tagName === 'CANVAS';
    hand.innerHTML = face ? fist(held ? 0 : 5) : arrow;
    hand.style.transform = `translate(${at[0] - (face ? 22 : 4)}px, ${at[1] - (face ? 19 : 3)}px)`;
  };
  for (const [name, now] of [['pointermove'], ['pointerdown', true], ['pointerup', false]])
    addEventListener(name, e => { held = now ?? held; at = [e.clientX, e.clientY]; show(); }, true);
};
"""


async def glide(page, path, seconds):
    """The mouse goes along path(0) ... path(1), at 60 steps a second."""
    begin = time.monotonic()
    while (u := (time.monotonic() - begin) / seconds) < 1:
        await page.mouse.move(*path(u))
        await asyncio.sleep(1 / 120)
    await page.mouse.move(*path(1))


def curve(a, b, bend=0.0):
    """From a to b with a soft start and end, swinging out to one side as an arm does."""
    def path(u):
        k = u * u * (3 - 2 * u)
        side = bend * math.sin(math.pi * k)
        return a[0] + (b[0] - a[0]) * k - side * (b[1] - a[1]), a[1] + (b[1] - a[1]) * k + side * (b[0] - a[0])
    return path


async def nose(page):
    await page.click("#character-tab")
    await page.wait_for_timeout(1000)
    await page.evaluate("pointer()")
    button = await page.locator(".parts button", has_text="Nose").bounding_box()
    button = button["x"] + button["width"] / 2, button["y"] + button["height"] / 2
    rest = button[0] - 40, button[1] + 190
    await page.mouse.move(*rest)
    await page.evaluate("record()")
    await page.wait_for_timeout(700)
    at, start = {"begin": await page.evaluate("clock()")}, time.monotonic()

    async def until(beats, name):
        await asyncio.sleep(max(0, start + beats * BEAT - time.monotonic()))
        at[name] = await page.evaluate("clock()")

    await glide(page, curve(rest, button, 0.12), 0.8 * BEAT)
    await until(1, "click")
    await page.mouse.down(); await page.mouse.up()
    tip = 650, 400
    await glide(page, curve(button, tip, -0.12), 1.6 * BEAT)
    await until(3, "grab")
    await page.mouse.down()
    at_hand = tip
    for way, seconds in [((78, 40), 0.5), ((66, -52), 0.38), ((84, 34), 0.32)]:  # out and down, up, and down again
        far = tip[0] + way[0], tip[1] + way[1]
        await glide(page, curve(at_hand, far, 0.05), seconds)
        at_hand = far
    await until(5, "let_go")
    await page.mouse.up()
    await page.wait_for_timeout(1500)
    return at


async def talk(page, questions):
    await page.check("#text-only")
    await page.click("#toggle")
    await page.wait_for_function("document.querySelector('#state').value.startsWith('listening')", timeout=30_000)
    await page.evaluate("record()")
    await page.wait_for_timeout(800)
    for q in questions:
        await page.locator("form input").press_sequentially(q, delay=38)
        await page.keyboard.press("Enter")
        await page.wait_for_function("document.querySelector('#state').value.startsWith('speaking')", timeout=20_000)
        print(f"lips moved by {await page.evaluate('unspoken()') * 1000:.0f} ms")
        await page.wait_for_function("document.querySelector('#state').value.startsWith('listening')", timeout=40_000)
        await page.wait_for_timeout(1200)
    return {}


def raw(path, *how):
    return subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), *how, "-"], capture_output=True, check=True).stdout


def seen(path, after):
    """When the recording goes black."""
    times = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "frame=pts_time", "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True).stdout
    times = np.array([float(line.strip(",")) for line in times.split()])
    small = np.frombuffer(raw(path, "-vf", "scale=16:9", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo"), np.uint8).reshape(-1, 144).mean(1)
    dark = (small < 40) & (times[:len(small)] > after)
    return times[:len(small)][dark & ~np.roll(dark, 1)]


def heard(path, after):
    """When it clicks."""
    sound = np.abs(np.frombuffer(raw(path, "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", "48000", "-f", "f32le"), np.float32))
    loud = np.flatnonzero((sound > 0.3) & (np.arange(len(sound)) > after * 48000)) / 48000
    return loud[np.diff(loud, prepend=-1) > 0.1]


def behind(what, late, early):
    assert len(late) == len(early) >= 5, f"{what}: {len(late)} for {len(early)}"
    print(f"{what}, ms:", (1000 * (late - early)).round().astype(int))
    return round(float(np.mean(late - early)), 4)


async def main(name, questions):
    him = json.loads((NOSED if questions else HIM).read_text())
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu", "--auto-accept-this-tab-capture",
            "--autoplay-policy=no-user-gesture-required"])
        page = await browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1.5)
        page.on("pageerror", lambda e: print("PAGE ERROR", e))
        await page.add_init_script(TAP + f"localStorage.setItem('sculpt-hint', 'yes'); localStorage.setItem('character', {json.dumps(json.dumps(him))});")
        await page.goto(f"http://localhost:{os.environ.get('PORT', 5190)}/live.html")
        await page.wait_for_function("!document.querySelector('#toggle').disabled")
        await page.wait_for_selector(".parts", state="attached")
        await page.evaluate("shareTab()")
        at = await (talk(page, questions) if questions else nose(page))
        fps, end = await page.evaluate("[frames60 / clock(), clock()]")
        claps = np.array(await page.evaluate("clap(6)"))
        error, left = await page.evaluate("[document.querySelector('#error').value, localStorage.getItem('character')]")
        data, log = await page.evaluate("finish()"), await page.evaluate("log")
        await browser.close()
    path, new = OUT / f"{name}.webm", OUT / f"{name}.new"  # an earlier take is only replaced by a good one
    new.write_bytes(base64.b64decode(data))
    black = seen(new, end)
    late = behind("picture behind the page's clock", black, claps)
    at = {what: round(t + late, 4) for what, t in at.items()}
    log = [{**e, "t": round(e["t"] + late, 3)} for e in log]
    if questions:
        at["lead"] = behind("sound behind picture", heard(new, end), black)
    else:
        NOSED.write_text(left)
        print("left with", json.loads(left)["shape"])
    new.replace(path)
    path.with_suffix(".json").write_text(json.dumps({**at, "log": log}, indent=1))
    print(f"page {fps:.0f} fps; error: {error!r}; {at}")
    last = None
    for e in log:
        if e["state"] != last:
            print(f"{e['t']:6.2f} {e['state']!r}")
            last = e["state"]
    print("\n".join(log[-1]["lines"]) if log else "")


asyncio.run(main(sys.argv[1], sys.argv[2:]))
