// M3 check page: plays the VoiceStudio test clip and drives the face from either
// the text timestamps or HeadAudio. ?t=SECONDS freezes the text driver at a time
// (for screenshots). After an audio-mode run it reports HeadAudio's measured lag
// against the timestamp ground truth.
import { loadFace } from './face';
import { createAudioLipsync } from './lipsync/audio';
import { buildTimeline, sampleTimeline, type Alignment } from './lipsync/text';
import { VISEMES, visemesToGnm, type VisemeValues } from './lipsync/visemes';
import { Mixer } from './mixer';
import { createStage } from './stage';

const CLIP = '/test/speech';
const status = document.querySelector<HTMLElement>('#status')!;
const readout = document.querySelector<HTMLElement>('#viseme')!;

function dominant(v: VisemeValues) {
  let best = 'sil';
  let max = 0.05;
  for (const name of VISEMES) if ((v[name] ?? 0) > max) { max = v[name]!; best = name; }
  return best;
}

/** Lag (s) that best aligns `late` onto `ref`, both sampled every `dt` s. */
function bestLag(ref: number[], late: number[], dt: number, maxLagSec = 0.3) {
  let best = 0;
  let bestScore = -Infinity;
  for (let k = 0; k * dt <= maxLagSec; k++) {
    let score = 0;
    for (let i = 0; i + k < late.length && i < ref.length; i++) score += ref[i] * late[i + k];
    if (score > bestScore) { bestScore = score; best = k; }
  }
  return best * dt;
}

/** Of the text track's closure peaks (p/b/m/f/v), how many HeadAudio also closed for (±80 ms). */
function closureHits(ref: number[], late: number[], lag: number, win = 8) {
  let hit = 0;
  let total = 0;
  for (let i = 1; i + 1 < ref.length; i++) {
    if (ref[i] < 0.8 || ref[i] < ref[i - 1] || ref[i] < ref[i + 1] || ref[i] === ref[i - 1]) continue;
    total++;
    let max = 0;
    for (let j = i + lag - win; j <= i + lag + win; j++) max = Math.max(max, late[j] ?? 0);
    if (max > 0.3) hit++;
  }
  return { hit, total };
}

async function main() {
  const stage = createStage(document.querySelector('canvas')!, 0);
  const face = await loadFace('/gnm_head.glb');
  stage.scene.add(face.root);
  face.setHead(0, 0.05, 0);

  const alignment: Alignment = (await (await fetch(`${CLIP}.alignment.json`)).json()).alignment;
  const timeline = buildTimeline(alignment);
  const ctx = new AudioContext();
  const buffer = await ctx.decodeAudioData(await (await fetch(`${CLIP}.wav`)).arrayBuffer());
  // ?ha=holdMs,rampMs tunes HeadAudio; only finite values are passed (undefined would NaN it).
  const [hold, ramp] = (new URLSearchParams(location.search).get('ha') ?? '').split(',').map(Number);
  const haOptions: Record<string, number> = {};
  if (Number.isFinite(hold)) haOptions.visemeMinMs = hold;
  if (Number.isFinite(ramp)) haOptions.visemeRampMs = ramp;
  const audioLips = await createAudioLipsync(ctx, haOptions);

  const mixer = new Mixer(face);
  const textValues: VisemeValues = {};
  const lips: Record<string, number> = {};
  visemesToGnm({}, lips);
  mixer.setLayer('lips', lips, 0.03);

  const tParam = Number(new URLSearchParams(location.search).get('t') ?? NaN);
  const frozen = Number.isFinite(tParam) ? String(tParam) : null;
  let mode: 'idle' | 'text' | 'audio' = 'idle';
  let startAt = 0;
  let delay = 0;
  const trace = { dt: 1 / 100, text: [] as number[], audio: [] as number[] };
  let nextSample = 0;

  document.querySelectorAll<HTMLButtonElement>('button[data-mode]').forEach(button => {
    button.onclick = async () => {
      await ctx.resume();
      mode = button.dataset.mode as 'text' | 'audio';
      const src = new AudioBufferSourceNode(ctx, { buffer });
      // Audio mode: HeadAudio hears the raw signal; the speaker hears it delayed
      // by HeadAudio's latency so lips and sound line up.
      delay = mode === 'audio' ? Math.max(0, audioLips.latencySec - (ctx.outputLatency || 0)) : 0;
      const out = new DelayNode(ctx, { delayTime: delay, maxDelayTime: 1 });
      src.connect(out).connect(ctx.destination);
      if (mode === 'audio') src.connect(audioLips.node);
      trace.text.length = trace.audio.length = 0;
      nextSample = 0;
      startAt = ctx.currentTime + 0.05;
      src.start(startAt);
      status.textContent = `Playing (${mode})…`;
      src.onended = () => {
        if (mode === 'audio') {
          const lag = bestLag(trace.text, trace.audio, trace.dt);
          const { hit, total } = closureHits(trace.text, trace.audio, Math.round(lag / trace.dt));
          status.textContent = `HeadAudio lag vs timestamps: ${Math.round(lag * 1000)} ms ` +
            `(compensated: ${Math.round(delay * 1000)} ms). Closures caught: ${hit}/${total}`;
        } else status.textContent = 'Done.';
        mode = 'idle';
      };
    };
  });

  stage.run(dt => {
    let v: VisemeValues = textValues;
    if (frozen !== null) sampleTimeline(timeline, Number(frozen), textValues);
    else if (mode === 'idle') sampleTimeline(timeline, -1, textValues);
    else {
      // Source time of the sample being heard right now.
      const heard = ctx.currentTime - startAt - delay - (ctx.outputLatency || 0);
      sampleTimeline(timeline, heard, textValues);
      if (mode === 'audio') {
        audioLips.update(dt * 1000);
        v = audioLips.values;
        // Closure curves on the raw source clock (no delay) for the lag measurement.
        const raw = ctx.currentTime - startAt;
        while (nextSample <= raw) {
          const ref: VisemeValues = {};
          sampleTimeline(timeline, nextSample, ref);
          trace.text.push((ref.PP ?? 0) + (ref.FF ?? 0));
          trace.audio.push((v.PP ?? 0) + (v.FF ?? 0));
          nextSample += trace.dt;
        }
      }
    }
    visemesToGnm(v, lips);
    mixer.update(frozen !== null ? 1 : dt);
    readout.textContent = dominant(v);
  });
  status.textContent = frozen !== null ? `Frozen at t=${frozen}s` : 'Ready.';
}

main().catch(error => {
  status.textContent = 'Could not start: ' + error.message;
  console.error(error);
});
