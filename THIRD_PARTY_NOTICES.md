# Third-party notices

The MIT licence in `LICENSE` covers this project's own code. These parts belong to others.

## In this repository

### GNM Head: `web/public/gnm_head.glb`, `web/public/faces.json`, `faces.bin`, `person.bin`, `faces/` and `hair/`, and the `.json` files in `web/src/photo/`
Google LLC, Apache License 2.0 (`LICENSES/Apache-2.0.txt`). Source: [google/gnm](https://github.com/google/gnm), model data [google/gnm-v4](https://huggingface.co/google/gnm-v4), and for the head shapes [google/gnm-v3](https://huggingface.co/google/gnm-v3).
Modified: `tools/bake_glb.py` converts the OpenXR head to glTF with 68 morph targets and a four-joint skin. Pose correctives are left out. `tools/bake_faces.py` makes other head shapes and sliders from the statistics in version 3, `tools/bake_photo.py` the ways in which people differ, and `tools/bake_hair.py` models hair and eyebrows on the head's surface. The small pictures in `faces/` and `hair/` show the results.
This project is not affiliated with or endorsed by Google.

### Test clip: `web/public/test/speech.wav`
Synthetic speech made with [OmniVoice](https://github.com/k2-fsa/OmniVoice), whose pre-trained weights are licensed CC BY-NC. Treat this clip, and the narration in the preview film, as non-commercial only. Only the lip-sync and expression check pages use the clip.

### lipsync-en: `web/src/vendor/lipsync-en.mjs`
From [TalkingHead](https://github.com/met4citizen/TalkingHead), commit 0d408f3.

```
MIT License

Copyright (c) 2023-2024 Mika Suominen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### CMU Pronouncing Dictionary: `web/public/words.txt`
Modified: `tools/bake_words.py` keeps the first pronunciation of each word and rewrites its sounds in a compact code.

```
Copyright (C) 1993-2015 Carnegie Mellon University. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
   The contents of this file are deemed to be source code.

2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in
   the documentation and/or other materials provided with the
   distribution.

This work was supported in part by funding from the Defense Advanced
Research Projects Agency, the Office of Naval Research and the National
Science Foundation of the United States of America, and by member
companies of the Carnegie Mellon Sphinx Speech Consortium. We acknowledge
the contributions of many volunteers to the expansion and improvement of
this dictionary.

THIS SOFTWARE IS PROVIDED BY CARNEGIE MELLON UNIVERSITY ``AS IS'' AND
ANY EXPRESSED OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO,
THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL CARNEGIE MELLON UNIVERSITY
NOR ITS EMPLOYEES BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Installed by npm

- [three.js](https://github.com/mrdoob/three.js), MIT
- [HeadAudio](https://github.com/met4citizen/HeadAudio), MIT, including its `model-en-mixed` lip-sync model
- [LiteRT.js](https://github.com/google-ai-edge/LiteRT), Google LLC, Apache License 2.0

## Loaded by the page with the first photo

- [GLR](https://huggingface.co/google/glr-v4), the landmark model `glr_head_small` v4.0, Google LLC, Apache License 2.0, unmodified. `web/src/photo/landmarks.ts` takes the same steps as the official Python code in [google/gnm](https://github.com/google/gnm).

## Used to make the film, not included

- [Cinetic](https://github.com/Leonxlnx/cinetic), MIT
- wav2vec 2.0 `WAV2VEC2_ASR_BASE_960H` through torchaudio
- Live conversation: Google Gemini Live, voice Algieba, under Google's API terms

## The voices

All voices are AI-generated. `web/public/voices/` holds one short sample of each: preset voices of Google's Gemini API and of OpenAI's GPT-Live, saying a sentence written for this project. They are published under the terms of those services, not under the MIT licence of the code. `web/src/lipsync/voices/` holds average loudness figures measured from the same voices, and no audio.
