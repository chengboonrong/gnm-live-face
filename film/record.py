"""Render web/film.html offline, frame by frame, with alpha.

    cd web && npx vite --port 5190 --strictPort      # in another terminal
    uv run --with playwright film/record.py stills 1.5 4.5 ...   # PNG checks
    uv run --with playwright film/record.py film                 # out/film/studio.mov + trace.json
"""
import asyncio, base64, json, os, subprocess, sys
from pathlib import Path
from playwright.async_api import async_playwright

URL, OUT, WORKERS = f"http://localhost:{os.environ.get('PORT', 5190)}/film.html?record", Path("out/film"), 3


async def open_page(browser):
    page = await browser.new_page()
    page.on("pageerror", lambda e: print("PAGE ERROR", e))
    await page.goto(URL)
    await page.wait_for_function("window.film", timeout=60_000)
    return page


async def segment(browser, index, first, last):
    """Each worker steps through the skipped frames without drawing, so state matches."""
    page = await open_page(browser)
    path = OUT / f"part{index}.mov"
    enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "image2pipe", "-c:v", "png", "-r", "60", "-i", "-",
        "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", "-alpha_bits", "16",
        "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", str(path)], stdin=subprocess.PIPE)
    for n in range(first, last):
        data = base64.b64decode(await page.evaluate("n => film.png(n)", n))
        await asyncio.to_thread(enc.stdin.write, data)
    enc.stdin.close()
    assert await asyncio.to_thread(enc.wait) == 0, "ffmpeg failed"
    trace = await page.evaluate("film.trace.map((w, i) => [w, film.pose[i], film.corner[i]])")
    await page.close()
    return path, trace


async def main():
    OUT.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="chrome", args=["--use-angle=metal", "--enable-gpu"])
        if sys.argv[1] == "stills":
            page = await open_page(browser)
            print(await page.evaluate("(()=>{const g=document.createElement('canvas').getContext('webgl');return g.getParameter(g.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)})()"))
            for t in sorted(map(float, sys.argv[2:])):
                (OUT / f"still-{t:05.2f}.png").write_bytes(base64.b64decode(await page.evaluate("n => film.png(n)", round(t * 60))))
            return
        page = await open_page(browser)
        meta = await page.evaluate("({frames: film.frames, fps: film.fps, cues: film.cues, names: film.names})")
        await page.close()
        edges = [round(meta["frames"] * i / WORKERS) for i in range(WORKERS + 1)]
        parts = await asyncio.gather(*(segment(browser, i, a, b) for i, (a, b) in enumerate(zip(edges, edges[1:]))))
        # Workers replay the same steps, so a shared prefix that differs means the page is not deterministic.
        full = parts[-1][1]
        for _, trace in parts:
            assert trace == full[:len(trace)], "workers disagree: the performance is not deterministic"
        (OUT / "list.txt").write_text("".join(f"file '{path.name}'\n" for path, _ in parts))
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-i", str(OUT / "list.txt"), "-i", "web/public/film/voice.wav",
            "-map", "0:v", "-map", "1:a", "-c", "copy", str(OUT / "studio.mov")], check=True)
        for path, _ in parts:
            path.unlink()
        (OUT / "trace.json").write_text(json.dumps({**meta, "weights": [w for w, _, _ in full], "corner": [c for _, _, c in full if c]}))


asyncio.run(main())
