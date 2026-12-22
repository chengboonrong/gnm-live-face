# The preview film

46 seconds, 1080p60. The studio shots are rendered frame by frame from `web/film.html`. The section labelled "Live capture, unscripted" is a real Gemini Live session.

| Shot | Line |
|---|---|
| Asleep, then waking | (silence) |
| First words | Oh. Is this me? Talking? |
| | Give me a second. I've been clay for quite a while. |
| Close on the mouth | So that's what a mouth is for. |
| The 68 controls | Sixty-eight ways to move a face. I'm trying all of them. |
| | Ask me something. Anything. I'll be listening. |
| Live page | Unscripted answer |
| Back in the studio | That answer was live. Nobody wrote it. This line, somebody did. |
| Pulling away | Anyway. Please don't put me back on the shelf. |

## Rebuild

This was made on one Mac and has not been packaged for others. It needs macOS (for the Avenir Next font), Chrome, FFmpeg, [uv](https://docs.astral.sh/uv/), a local VoiceStudio server for the voice, and [Cinetic](https://github.com/Leonxlnx/cinetic) cloned to `vendor/cinetic`. `film.py` also needs `numpy`, `opencv-python` and `skia-python`. Run everything from the repository root.

1. `python film/voice.py <voice_id>` records the lines.
2. `uv run --no-project --python 3.12 --with torch --with torchaudio --with numpy film/phones.py` times every sound in them. New words need a pronunciation in `SAY`.
3. `cd web && npx vite --port 5190 --strictPort`, in another terminal.
4. `uv run --with playwright film/record.py film` renders the studio shots.
5. `uv run --with playwright film/capture_live.py 3 "What's the first thing you want to see?"` records a live answer. Every take differs, so check `LIVE_FROM` and `LIVE_LEN` in `film.py`.
6. `python film/film.py` writes `out/film/gnm-live-face.mp4`.

The score is synthesised in `film.py`; it uses no recordings.
