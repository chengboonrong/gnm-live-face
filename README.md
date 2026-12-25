# gnm-live-face

A face for live voice AI. A clay head, built on Google's [GNM Head](https://github.com/google/gnm), talks with you through Gemini Live or OpenAI's GPT-Live in the browser: lips that follow the words, a face that means them, and eyes that blink and wander while it listens.

[![The live page: a clay head with a white quiff answering a typed question](docs/preview.jpg)](https://github.com/chengboonrong/gnm-live-face/releases/download/v0.2.0/gnm-live-face.mp4)

**[Watch the one-minute film](https://github.com/chengboonrong/gnm-live-face/releases/download/v0.2.0/gnm-live-face.mp4)**, which includes an unscripted live conversation.

## Run it

You need Node 22.12 or newer, Chrome, and your own [Gemini API key](https://aistudio.google.com/apikey), [OpenAI API key](https://platform.openai.com/api-keys), or both. Use of either API may be billed to you.

```sh
cp .env.example .env      # put your key or keys in it
cd web
npm install
npm run dev
```

Open <http://localhost:5173/live.html>, choose a voice, and press **Start**. Tick **Start without microphone** to type instead of talk. You can interrupt it while it speaks. If it ever hears itself through your loudspeakers, wear headphones.

| | Gemini Live (default) | GPT-Live 1.2 |
|---|---|---|
| Voices | six female, six male | six female, six male |
| You can | talk or type | talk |
| Moods | the model picks its own, and its words refine them | read from its words by simple rules |
| Price | see Google's pricing | $0.05 per minute in December 2026 |

The other pages need no key:

| Page | What it shows |
|---|---|
| `/` | The head and all 68 expression controls |
| `/lipsync.html` | The whole face, speaking a recorded clip |
| `/alive.html` | Moods, blinking and gaze |

## Make your own head

![Twelve clay heads made with the character creator](docs/characters.jpg)

Open the **Character** tab of the live page.

- Start from one of six female and six male heads, or from the clay one it was before.
- Or start from photos. One from the front is enough, a side view brings it closer, and everything below works on top. The photos never leave your browser; the first time, it loads about 45 MB, most of it Google's landmark model from Hugging Face. Use photos of yourself, or of people who agree to it.
- 38 sliders shape the face, brows, eyes, nose, mouth and ears. Or take hold of the face and pull: it follows your hand, and the sliders move along.
- 14 hairstyles and 4 kinds of eyebrows, in the same clay. Colours for the clay, the hair and the eyes.
- 24 voices. Press play and the head says a sentence in that voice, without a key.
- Undo, compare with before, roll a random head, or copy a code that brings yours back in another browser.

It all stays in your browser. The code holds the settings and nothing else: the shape of a head from photos, but no photo.

## Your key

Keys stay in the local dev server. For Gemini it hands the page a token that expires after two hours; for GPT-Live it sets up the call itself and passes on only the connection details. It only answers requests from the same machine. `npm run build` does not include it, so a hosted copy needs its own token service with sign-in and rate limits.

## How the lips work

Both services send the transcript before the sound: 0.3 s ahead at the least, and typically 1.4 s for Gemini and 0.6 s for GPT-Live. So the page already knows the words, and only has to work out how far the voice has got.

1. A pronouncing dictionary turns each word into its sounds, and says which vowel is stressed (`web/src/lipsync/words.ts`).
2. Every 5 ms, a search over the coming sounds matches them to the audio in sixteen frequency bands (`follow.ts`).
3. Each sound pulls the lips, the jaw and the tongue toward its own shape, and neighbours blend. Only p, b, m, f and v never blend: those always close or bite (`phones.ts`).
4. The mouth shows what you are hearing, not what the page is playing. AirPlay and Bluetooth can be half a second late, and the lips wait for them (`audio.ts`). If yours is later than it tells the browser, move the **Lip delay** slider until they meet.

When there is no text to follow, [HeadAudio](https://github.com/met4citizen/HeadAudio) guesses from the sound alone.

Every voice makes its sounds a little differently, so each has its own model of them. Measured on recordings that were kept out of the fitting, against offline alignment (`tools/align.py`):

| | Gemini Live, 12 voices | GPT-Live, 12 voices |
|---|---|---|
| The right sound is on the lips | 88-93% of the time | 87-95% |
| Sounds start on time, nine out of ten within | 18-26 ms | 20-32 ms |
| p, b and m that close the mouth | 173 of 177 | 183 of 194 |

Most of these voices were reading aloud. In free talk, expect about 88%. The alignment itself is typically 7 ms off, judged by eye.

## How the face works

- **Moods.** Nine of them, chosen clause by clause: "she pressed it gently, then laughed when I wobbled" goes from tender to amused. Simple rules read them from the words (`web/src/mood.ts`). Gemini also names a mood for each reply, and then only a clear word overrules it.
- **Speech.** Stressed words get a nod or a lift of the brows, "never" a shake of the head, and a question raised brows (`perform.ts`). Everything happens as the word is heard.
- **The rest.** Blinks where it pauses, glances away while it looks for words, small shifts of the head, nods while you talk (`life.ts`).

## How the heads are made

- **Shapes.** The heads and the sliders come from GNM's own statistics of real faces (`tools/bake_faces.py`). A slider is the most likely change of a real face that moves one measure, such as the width of the nose, and leaves the others alone.
- **Pulling.** A small least-squares search finds the few sliders that bring the point you hold to your pointer (`web/src/sculpt.ts`), after [Lewis and Anjyo's direct manipulation of blendshapes](https://doi.org/10.1109/MCG.2010.41).
- **Photos.** Google's landmark model finds 729 points in each photo, in a worker, so the head goes on talking (`web/src/photo/worker.ts`). Least squares then finds the one head that fits all photos, together with the camera, the pose and the expression in each (`fit.ts`). It can be any mixture of the 25 ways in which GNM's people differ most (`tools/bake_photo.py`). On 100 made-up people, the face was 2.3 mm off on average from one front view and 1.9 mm from five photos. The clay head is 3.4 mm off.
- **Hair.** Every lock is a curve on the scalp with clay swept along it (`tools/bake_hair.py`). It hangs on the nearest points of the skin, so it fits every head, and the brows move with the face (`web/src/hair.ts`).

## Limits

- English only.
- Photos give the shape only: hair, brows and colours are up to you. The numbers above come from made-up people, so expect less from photos of real ones.
- With several sliders at their very ends, an eyeball or the teeth can touch the skin.
- Moods come from single words, so irony and context can fool them.
- The services have more voices than the 24 here. To add one, record about a minute of it, time it with `tools/align.py`, fit it with `tools/bake_voice.py`, and list it in `web/src/voices.ts`.
- The voice plays 0.15 s late, so that lips and sound meet, unless the loudspeaker is later than that anyway.
- Tested in Chrome on one Mac, typed and by microphone. Very long sessions are untested, and so are other browsers, except that photos also work in Firefox and in Safari's engine.

## Develop

```sh
cd web
npm test
npx tsc --noEmit
```

The tools rebuild what the page loads, and say at the top what they need: `tools/bake_glb.py` the head from Google's data, `bake_faces.py` the other heads and the sliders, `bake_photo.py` what a head from photos is made of, `bake_hair.py` the hair and brows, `bake_voice.py` the voices, and `bake_words.py` the dictionary. `web/look.html` takes the small pictures in the menus. [film/README.md](film/README.md) covers the preview film.

## Licence

The code is [MIT](LICENSE). The head model is Apache 2.0, and the test clip is for non-commercial use only. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
