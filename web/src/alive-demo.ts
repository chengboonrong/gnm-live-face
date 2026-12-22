import { loadFace } from './face';
import { createLife, type LifeState, type Mood } from './life';
import { buildTimeline, sampleTimeline, type Alignment } from './lipsync/text';
import { visemesToGnm, type VisemeValues } from './lipsync/visemes';
import { Mixer } from './mixer';
import { createStage } from './stage';

const status = document.querySelector<HTMLElement>('#status')!;
const play = document.querySelector<HTMLButtonElement>('#play')!;
const moods = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-mood]'));
const states = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-state]'));

async function main() {
  const stage = createStage(document.querySelector('canvas')!, 280);
  const face = await loadFace('/gnm_head.glb');
  // Face the stage's initial camera without twisting the neck.
  face.root.rotation.y = Math.atan2(0.33, 0.62 - 0.028);
  stage.scene.add(face.root);
  const alignment: Alignment = (await (await fetch('/test/speech.alignment.json')).json()).alignment;
  const timeline = buildTimeline(alignment);
  const audio = new Audio('/test/speech.wav');
  const mixer = new Mixer(face);
  const values: VisemeValues = {};
  const lips = visemesToGnm({}, {});
  mixer.setLayer('lips', lips, 0.03);

  const params = new URLSearchParams(location.search);
  const t = Number(params.get('t') ?? NaN);
  const frames = Math.round(t * 60);
  let frozen = Number.isSafeInteger(frames) && t >= 0;
  let seed = 42;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
  const life = createLife(face, mixer, frozen ? random : undefined);
  let mood = (moods.find(b => b.dataset.mood === params.get('mood'))?.dataset.mood ?? 'neutral') as Mood;
  let state = (states.find(b => b.dataset.state === params.get('state'))?.dataset.state ?? 'idle') as LifeState;
  let playing = false;
  let previewTime = 0;
  const previewLength = timeline.at(-1)!.t1 + 1;

  function select() {
    life.setMood(mood);
    life.setState(state);
    for (const b of moods) b.setAttribute('aria-pressed', String(mood === b.dataset.mood));
    for (const b of states) b.setAttribute('aria-pressed', String(state === b.dataset.state));
    status.textContent = frozen ? `Frozen at t=${t}s` : playing ? 'Playing test clip…'
      : state === 'speaking' ? 'Silent speech preview' : 'Ready.';
    play.disabled = playing;
  }

  function step(dt: number) {
    if (state === 'speaking' && !playing) previewTime = (previewTime + dt) % previewLength;
    const clipTime = playing ? audio.currentTime : state === 'speaking' ? previewTime : -1;
    sampleTimeline(timeline, clipTime, values);
    visemesToGnm(values, lips);
    // Use the timestamp track's articulation as a repeatable speech envelope.
    life.update(dt, Math.min(1, lips.jaw_drop * 2));
    mixer.update(dt);
  }

  select();
  if (frozen) {
    for (let frame = 1; frame <= frames; frame++) {
      step(1 / 60);
      if (frame % 3600 === 0) await new Promise(requestAnimationFrame);
    }
  }

  for (const b of moods) b.onclick = () => {
    frozen = false;
    mood = b.dataset.mood as Mood;
    select();
  };
  for (const b of states) b.onclick = () => {
    frozen = false;
    state = b.dataset.state as LifeState;
    previewTime = 0;
    if (playing) {
      audio.onended = null;
      audio.pause();
      playing = false;
    }
    select();
  };
  play.onclick = async () => {
    const previous = state;
    frozen = false;
    playing = true;
    state = 'speaking';
    select();
    audio.currentTime = 0;
    const finish = () => {
      playing = false;
      state = previous;
      select();
    };
    audio.onended = finish;
    try {
      await audio.play();
    } catch {
      if (audio.onended !== finish) return;
      finish();
      status.textContent = 'Could not play the test clip.';
    }
  };
  stage.run(dt => {
    if (!frozen && dt > 0) step(Math.min(dt, 1 / 30));
  });
}

main().catch(error => {
  status.textContent = 'Could not start: ' + error.message;
  console.error(error);
});
