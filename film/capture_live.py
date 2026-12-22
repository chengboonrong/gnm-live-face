"""Record a real Gemini Live conversation on web/live.html: the actual tab, in real time.

Needs the dev server on port 5190 and GEMINI_API_KEY in .env (read by the server only).
    uv run --with playwright film/capture_live.py <take name> "question" ["question" ...]
Writes out/film/live-<take>.webm and .json (state, mood and transcript times).
"""
import asyncio, base64, json, sys, time
from pathlib import Path
from playwright.async_api import async_playwright

OUT = Path("out/film")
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
  // The page reaches the speakers only after the model talks; join the tap when it appears.
  const wait = setInterval(() => { if (window.audioTap) { clearInterval(wait); mix.createMediaStreamSource(window.audioTap.stream).connect(out); } }, 10);
  const rec = window.rec = new MediaRecorder(new MediaStream([...window.tab.getVideoTracks(), ...out.stream.getAudioTracks()]),
    { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 30e6, audioBitsPerSecond: 192e3 });
  const chunks = [], log = window.log = [];
  let t0; rec.onstart = () => { t0 = performance.now(); };
  const note = () => log.push({ t: Math.round(performance.now() - t0) / 1000, state: document.querySelector('#state').value,
    lines: [...document.querySelectorAll('#transcript p')].map(p => p.textContent) });
  new MutationObserver(note).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  window.frames60 = 0; const count = () => { window.frames60++; requestAnimationFrame(count); }; count();
  rec.ondataavailable = e => chunks.push(e.data);
  window.finish = () => new Promise(done => { rec.onstop = async () => {
    const url = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(new Blob(chunks)); });
    done(url.slice(url.indexOf(',') + 1)); }; rec.stop(); });
  rec.start();
};
"""


async def main(take, questions):
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu", "--auto-accept-this-tab-capture",
            "--autoplay-policy=no-user-gesture-required"])
        page = await browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1.5)
        page.on("pageerror", lambda e: print("PAGE ERROR", e))
        await page.add_init_script(TAP)
        await page.goto("http://localhost:5190/live.html")
        await page.wait_for_function("!document.querySelector('#toggle').disabled")
        await page.evaluate("shareTab()")
        await page.check("#text-only")
        await page.click("#toggle")
        await page.wait_for_function("document.querySelector('#state').value.startsWith('listening')", timeout=30_000)
        await page.evaluate("record()")
        begin = time.monotonic()
        await page.wait_for_timeout(800)
        for q in questions:
            await page.locator("form input").press_sequentially(q, delay=38)
            await page.keyboard.press("Enter")
            await page.wait_for_function("document.querySelector('#state').value.startsWith('speaking')", timeout=20_000)
            await page.wait_for_function("document.querySelector('#state').value.startsWith('listening')", timeout=40_000)
            await page.wait_for_timeout(1200)
        fps = await page.evaluate("frames60") / (time.monotonic() - begin)
        error = await page.evaluate("document.querySelector('#error').value")
        data = await page.evaluate("finish()")
        log = await page.evaluate("log")
        await page.click("#toggle")
        await page.wait_for_function("document.querySelector('#state').value.startsWith('idle')")
        await browser.close()
    (OUT / f"live-{take}.webm").write_bytes(base64.b64decode(data))
    (OUT / f"live-{take}.json").write_text(json.dumps(log, indent=1))
    print(f"page {fps:.0f} fps; error: {error!r}")
    last = None
    for e in log:
        if e["state"] != last:
            print(f"{e['t']:6.2f} {e['state']}")
            last = e["state"]
    print("\n".join(log[-1]["lines"]))


asyncio.run(main(sys.argv[1], sys.argv[2:]))
