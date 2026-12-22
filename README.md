# gnm-live-face

A face for live voice AI. A clay head, built on Google's [GNM Head](https://github.com/google/gnm), talks with you through Gemini Live in the browser: lips that follow the words, moods it picks for itself, and eyes that blink and wander while it listens.

[![The live page: the clay head answering a typed question](docs/preview.jpg)](https://github.com/chengboonrong/gnm-live-face/releases/download/v0.1.0/gnm-live-face.mp4)

**[Watch the 46-second film](https://github.com/chengboonrong/gnm-live-face/releases/download/v0.1.0/gnm-live-face.mp4)**, which includes an unscripted live conversation.

## Run it

You need Node 22.12 or newer, Chrome, and your own [Gemini API key](https://aistudio.google.com/apikey). Use of the API may be billed to you.

```sh
cp .env.example .env      # put your key in it
cd web
npm install
npm run dev
```

Open <http://localhost:5173/live.html> and press **Start**. Tick **Start without microphone** to type instead of talk. You can interrupt it while it speaks. If it ever hears itself through your loudspeakers, wear headphones.

The other pages need no key:

| Page | What it shows |
|---|---|
| `/` | The head and all 68 expression controls |
| `/alive.html` | Moods, blinking and gaze |
| `/lipsync.html` | Lip sync on a recorded clip |

## Your key

The key stays in the local dev server, which hands the page a token that expires after two hours. That endpoint only answers requests from the same machine. `npm run build` does not include it, so a hosted copy needs its own token service with sign-in and rate limits.

## How the lips work

Gemini sends the transcript before the sound: 0.3 s ahead at the least, about 1.4 s typically. So the page already knows the words, and only has to work out how far the voice has got.

1. A pronouncing dictionary turns each word into mouth sounds (`web/src/lipsync/words.ts`).
2. Every 10 ms, a search over the coming sounds matches them to the audio's loudness in eight bands (`follow.ts`).
3. Neighbouring sounds blend into each other, except that p, b and m always close the lips (`phones.ts`).

When there is no text to follow, [HeadAudio](https://github.com/met4citizen/HeadAudio) guesses from the sound alone.

Measured on the longest of three recordings kept out of the fitting, as correlation with offline phoneme alignment:

| | From sound alone | Following the words |
|---|---|---|
| Jaw | 0.25 | 0.80 |
| Rounding | 0.30 | 0.83 |
| Width | 0.19 | 0.79 |

## Limits

- English only.
- Lips are approximate. Across those three recordings, about 26 of 30 p, b and m sounds closed the mouth.
- The timing model is fitted to one Gemini voice, Algieba. For another voice, refit it with `tools/bake_voice.py`.
- The audio plays 0.15 s late, so that lips and sound meet.
- Tested in Chrome on one Mac, typed and by microphone, including interruptions and loudspeakers. Other browsers and very long sessions are untested.

## Develop

```sh
cd web
npm test
npx tsc --noEmit
```

`tools/bake_glb.py` rebuilds the head from Google's data, and `tools/bake_words.py` rebuilds the dictionary. [film/README.md](film/README.md) covers the preview film.

## Licence

The code is [MIT](LICENSE). The head model is Apache 2.0, and the test clip is for non-commercial use only. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
