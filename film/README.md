# The preview film

One minute, 1080p60. The studio shots are rendered frame by frame from `web/film.html`. The two sections with a tag in the corner are recordings of the real page: "Screen capture, real time" shows the character creator, and "Live capture, unscripted" is a real Gemini Live conversation.

| Shot | Line |
|---|---|
| Asleep, then waking | (silence) |
| First words | Oh. Is this me? Talking? |
| | Give me a second. I've been clay for quite a while. |
| Close on the mouth | So that's what a mouth is for. |
| The 68 controls | Sixty-eight ways to move a face. I'm trying all of them. |
| Four hairstyles and twelve other heads, on the beat | (music) |
| Live page: a hand pulls his nose | (music) |
| Back in the studio, he looks at it | Ask me something. Anything. I'll be listening. |
| Live page: a typed question | Unscripted answer |
| Back in the studio | That answer was live. Nobody wrote it. This line, somebody did. |
| Pulling away to the whole shelf | Anyway. Please don't put me back on the shelf. |

## Rebuild

This was made on one Mac and has not been packaged for others. It needs macOS (for the Avenir Next font), Chrome, FFmpeg, [uv](https://docs.astral.sh/uv/), a local VoiceStudio server for the voice, and [Cinetic](https://github.com/Leonxlnx/cinetic) cloned to `vendor/cinetic`. `film.py` also needs `numpy`, `opencv-python` and `skia-python`. Run everything from the repository root.

1. `python film/voice.py <voice_id>` records the lines.
2. `uv run --no-project --python 3.12 --with torch --with torchaudio --with numpy --with cmudict film/phones.py more/*.wav` times every sound in them. The lines alone are too short to learn the sounds from, so add a few minutes of other voices, each a mono `.wav` with its words in a `.txt` of the same name.
3. `cd web && npx vite --port 5190 --strictPort`, in another terminal.
4. `uv run --with playwright --with numpy film/capture.py nose` records the hand on the nose and saves the head it leaves behind. The studio shots go on with that head.
5. `uv run --with playwright film/record.py film` renders the studio shots.
6. `uv run --with playwright --with numpy film/capture.py talk-1 "How do you like your new hair?"` records a live answer. It needs `GEMINI_API_KEY` in `.env`. Every take differs, so check `LIVE`, `LIVE_FROM` and `LIVE_LEN` in `film.py`.
7. `python film/film.py` writes `out/film/gnm-live-face.mp4`.

The score is synthesised in `film.py`; it uses no recordings.

## Optional effects for the changes of look

Import [looks.flac](looks.flac) at frame 0 of the **finished edit**, at unity gain.
It is a separate stereo effects track at 48 kHz, including the silent space for
the 9.3 s live insert (3,597 frames total at 60 fps). Mute it for the original
mix. Neither the film build nor the browser loads it automatically.

| Frame (from 0) | Seconds | Action and sound |
|---:|---:|---|
| 1170 | 19.50 | Bob, a short brush |
| 1209 | 20.15 | Bun, two tight twists |
| 1248 | 20.80 | Afro, a soft puff |
| 1287 | 21.45 | Long waves, a trailing second brush |
| 1326 | 22.10 | First new head, a dry clay tap |
| 1560 | 26.00 | Custom head, a heavier press |

These are the `LOOKS` cuts in `web/src/film.ts`. A second, softer grain follows
about 95 ms later, at the low point of the scale bounce. The score carries the
intervening heads.
All effects are original filtered noise and short grains, with no recordings
or music. Check the wordless interval again if changing the narration or edit.

To audition with an existing stereo premix, run this from the repository root.
Summed peaks can exceed 0 dBFS. Keep the result in floating point and remeasure
loudness before applying the gain and limiter from `film.py` for delivery.

```sh
ffmpeg -n -i out/film/mix.wav -i film/looks.flac \
  -filter_complex 'amix=inputs=2:duration=first:normalize=0' \
  -c:a pcm_f32le out/film/mix-with-looks.wav
```
