// Lip-sync driver for any Web Audio node, e.g. the Gemini Live remote stream. When the
// words are known ahead of their sound (say()), it follows the voice through them. Without
// words it falls back to HeadAudio (MIT, AudioWorklet, MFCC -> Oculus visemes).

import { HeadAudio } from '@met4citizen/headaudio/dist/headaudio.min.mjs';
import workletUrl from '@met4citizen/headaudio/dist/headworklet.min.mjs?url';
import modelUrl from '@met4citizen/headaudio/dist/model-en-mixed.bin?url';
import blocksUrl from './blocks-worklet.js?url&no-inline';
import { Ear, Follower } from './follow';
import { samplePhones } from './phones';
import { openByLevel, VISEMES, visemesToGnm, type VisemeValues } from './visemes';
import model from './voice-model.json';
import { wordSounds } from './words';

export interface AudioLipsync {
  readonly node: AudioNode;        // connect your speech source here (mono, no output)
  readonly values: VisemeValues;   // current viseme values, updated by update()
  /** How open the voice sounds, 0 (shut or silent) to 1, in step with `values`. */
  readonly level: number;
  /**
   * How far the mouth runs behind the input: 50 ms to hear how a sound changes, the rest
   * to be sure which one it is. HeadAudio alone needs about 120 ms.
   * Delay the audible path by latencySec - ctx.outputLatency so lips and sound meet.
   */
  readonly latencySec: number;
  update(dtMs: number): void;
  /** Words about to be heard, in pieces as the transcript delivers them. */
  say(text: string): void;
  /** The reply is over; its unheard words are dropped when the next one starts. */
  finish(): void;
  /** GNM weights for the mouth right now, written into `out`. */
  mouth(out: Record<string, number>): void;
  /** Drop the held viseme and any words still to come, e.g. when playback is cut off. */
  reset(): void;
  close(): void;
}

// HeadAudio picks plausible shapes but misses most lip closures on synthetic voices, so
// the size of the opening follows the sound instead. Above 500 Hz a voice drops by
// 15 dB or more while the lips are shut, even when m, b and p keep humming underneath.
const RANGE_DB = 15;     // from shut to fully open
const HEADROOM_DB = 5;   // "fully open" starts this far under the recent peak
const FLOOR_DB = -58;    // quieter than this is silence, whatever the recent peak
const PEAK_FALL = 4;     // dB per second the recent peak forgets

function openness(db: number, peak: number): number {
  return Math.max(0, Math.min(1, (db - Math.max(peak - HEADROOM_DB - RANGE_DB, FLOOR_DB)) / RANGE_DB));
}

export async function createAudioLipsync(ctx: BaseAudioContext, options?: Record<string, unknown>): Promise<AudioLipsync> {
  const [dict] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}words.txt`).then(r => r.ok ? r.text() : '').catch(() => ''),
    ctx.audioWorklet.addModule(workletUrl),
    ctx.audioWorklet.addModule(blocksUrl),
  ]);
  const node = new HeadAudio(ctx, options); // upstream defaults: 120 ms hold, 100 ms ramp
  await node.loadModel(modelUrl);
  const latencySec = 0.15, smoothing = 0.02; // the second is added by the mixer
  const input = new GainNode(ctx);
  const body = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 500 });
  const meter = new AnalyserNode(ctx, { fftSize: 512 });
  // Lines the meter up with the visemes, less the mixer's smoothing.
  const wait = new DelayNode(ctx, { delayTime: latencySec - smoothing });
  input.connect(new DelayNode(ctx, { delayTime: latencySec - 0.12 })).connect(node);
  input.connect(body).connect(wait).connect(meter);
  const blocks = new AudioWorkletNode(ctx, 'blocks', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
  input.connect(blocks);
  const ear = new Ear(ctx.sampleRate, Math.round(ctx.sampleRate / 100));
  const words = new Follower(model, word => wordSounds(dict, word));
  blocks.port.onmessage = ({ data }) => {
    const bands = ear.hear(data.block);
    words.hop(bands, ear.loudness, data.end);
  };
  const wave = new Float32Array(meter.fftSize);
  let level = 0, peak = -30;
  const values: VisemeValues = {};
  for (const v of VISEMES) values[v] = 0;
  node.onvalue = (key: string, value: number) => {
    const name = key.slice('viseme_'.length) as keyof VisemeValues;
    if (name in values) values[name] = value;
  };
  return {
    node: input, values, latencySec,
    get level() { return level; },
    update(dtMs) {
      node.update(dtMs);
      meter.getFloatTimeDomainData(wave);
      let sum = 0;
      for (const x of wave) sum += x * x;
      const db = 10 * Math.log10(sum / wave.length + 1e-10);
      peak = Math.max(db, peak - PEAK_FALL * dtMs / 1000, -45);
      level = openness(db, peak);
    },
    say(text) { words.say(text); },
    finish() { words.finish(); },
    mouth(out) {
      visemesToGnm(words.lost ? values : {}, out);
      if (words.lost) openByLevel(out, level);
      else samplePhones(words.phones(), ctx.currentTime - latencySec + smoothing, out);
    },
    reset() {
      words.reset();
      node.visemeActive = -1;
      node.update(1000); // one long step runs every ramp down to 0
      level = 0;
    },
    close() {
      input.disconnect();
      node.disconnect();
      node.port.close();
      blocks.port.close();
    },
  };
}
