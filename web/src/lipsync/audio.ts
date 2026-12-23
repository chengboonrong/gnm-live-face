// Plays a voice and moves the lips with it, for any Web Audio node, e.g. a live remote stream.
// When the words are known ahead of their sound (say()), it follows the voice through them. Without
// words it falls back to HeadAudio (MIT, AudioWorklet, MFCC -> Oculus visemes).

import { HeadAudio } from '@met4citizen/headaudio/dist/headaudio.min.mjs';
import workletUrl from '@met4citizen/headaudio/dist/headworklet.min.mjs?url';
import modelUrl from '@met4citizen/headaudio/dist/model-en-mixed.bin?url';
import blocksUrl from './blocks-worklet.js?url&no-inline';
import { CLOSING, Ear, Follower, HOP, lineOver, type HeardPhone, type VoiceModel } from './follow';
import { samplePhones } from './phones';
import { openByLevel, VISEMES, visemesToGnm, type VisemeValues } from './visemes';
import { wordSounds } from './words';

/** What is being heard. */
export interface Heard {
  now: number;                 // s, on the clock of the sounds
  phones: HeardPhone[];        // the sounds around now
  script: readonly string[];   // the words so far, each with the punctuation after it
}

export interface AudioLipsync {
  readonly node: AudioNode;        // connect your speech source here (mono, no output)
  readonly values: VisemeValues;   // current viseme values, updated by update()
  /** How open the voice sounds, 0 (shut or silent) to 1, in step with the lips. */
  readonly level: number;
  /** How long ago what is being heard now went into `node`. */
  readonly lagSec: number;
  /** How much later the loudspeaker plays than the browser believes; the lips wait for it. */
  extraSec: number;
  /** Lets the voice be heard. It starts out silent. */
  play(): void;
  /** Cuts the voice off, mid-word if need be, and forgets the words still to come. */
  silence(): void;
  update(dtMs: number): void;
  /** Words about to be heard, in pieces as the transcript delivers them. */
  say(text: string): void;
  /** The reply is over; its unheard words are dropped when the next one starts. */
  finish(): void;
  /** GNM weights for the mouth right now, written into `out`. Returns the time constant (s) for the mixer to follow them with. */
  mouth(out: Record<string, number>): number;
  heard(): Heard;
  close(): void;
}

// 60 ms to hear how a sound changes, the rest to be sure which one it is. The voice is held
// back this long, unless the loudspeaker does it already: AirPlay and Bluetooth take 0.2-2 s, and
// the lips have to wait for them.
const LOOK_AHEAD = 0.15;
const HEAD_AUDIO = 0.12; // s; how far HeadAudio runs behind its input
const SMOOTHING = 0.015; // s; added by the mixer
const DRAWING = 0.02;    // s; from here to the screen
const LONGEST = 4;       // s; no loudspeaker is later than this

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

const algieba = () => import('./voices/gemini-Algieba.json').then(m => m.default as VoiceModel);

/** `model` is fitted to one speaker (tools/bake_voice.py); another voice's still works, less well. */
export async function createAudioLipsync(ctx: AudioContext, model: VoiceModel | Promise<VoiceModel> = algieba()): Promise<AudioLipsync> {
  const [voice, dict] = await Promise.all([
    model,
    fetch(`${import.meta.env.BASE_URL}words.txt`).then(r => r.ok ? r.text() : '').catch(() => ''),
    ctx.audioWorklet.addModule(workletUrl),
    ctx.audioWorklet.addModule(blocksUrl),
  ]);
  const node = new HeadAudio(ctx); // upstream defaults: 120 ms hold, 100 ms ramp
  await node.loadModel(modelUrl);
  const input = new GainNode(ctx);
  const body = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 500 });
  const meter = new AnalyserNode(ctx, { fftSize: 512 });
  // These two hold the sound back so that the meter and HeadAudio report what is heard now.
  const toMeter = new DelayNode(ctx, { maxDelayTime: LONGEST }), toHead = new DelayNode(ctx, { maxDelayTime: LONGEST });
  input.connect(toHead).connect(node);
  input.connect(body).connect(toMeter).connect(meter);
  const blocks = new AudioWorkletNode(ctx, 'blocks', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
  input.connect(blocks);
  const ear = new Ear(ctx.sampleRate, Math.round(ctx.sampleRate * HOP), voice.edges);
  const words = new Follower(voice, word => wordSounds(dict, word));
  blocks.port.onmessage = ({ data }) => {
    const bands = ear.hear(data.block);
    words.hop(bands, ear.loudness, data.end);
  };

  let held: DelayNode | undefined; // on the way to the loudspeaker
  let mute = { from: -Infinity, to: Infinity }; // input that nobody hears
  let extraSec = 0;
  const speaker = () => Math.max(0, Math.min((ctx.outputLatency || 0) + extraSec, LONGEST - LOOK_AHEAD)); // changes with the output device
  const hold = () => Math.max(0, LOOK_AHEAD - speaker());
  const lag = () => (held?.delayTime.value ?? hold()) + speaker();
  const time = () => ctx.currentTime - lag() + SMOOTHING + DRAWING;

  const wave = new Float32Array(meter.fftSize);
  let level = 0, peak = -30;
  const values: VisemeValues = {};
  for (const v of VISEMES) values[v] = 0;
  node.onvalue = (key: string, value: number) => {
    const name = key.slice('viseme_'.length) as keyof VisemeValues;
    if (name in values) values[name] = value;
  };
  return {
    node: input, values,
    get level() { return level; },
    get lagSec() { return lag(); },
    get extraSec() { return extraSec; },
    set extraSec(sec) { extraSec = Number.isFinite(sec) ? sec : 0; },
    play() {
      if (held) return;
      mute.to = ctx.currentTime;
      held = new DelayNode(ctx, { delayTime: hold() });
      input.connect(held).connect(ctx.destination);
    },
    silence() {
      if (!held) return;
      mute = { from: ctx.currentTime - held.delayTime.value, to: Infinity };
      // A new one next time: a DelayNode keeps the sound it holds.
      input.disconnect(held);
      held.disconnect();
      held = undefined;
      words.skip();
      node.visemeActive = -1;
      node.update(1000); // one long step runs every ramp down to 0
    },
    update(dtMs) {
      // A faster loudspeaker was plugged in: hold the voice back again, which repeats a bit of it once.
      // ponytail: after a change to a slower one it stays held back until the next play(); the lips allow for that.
      if (held && lag() < LOOK_AHEAD - 0.02) held.delayTime.value = hold();
      toMeter.delayTime.value = lag() - SMOOTHING;
      toHead.delayTime.value = Math.max(0, lag() - HEAD_AUDIO);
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
      const t = time(), muted = t > mute.from && t < mute.to, guess = !muted && words.lost(t);
      const phones = muted || guess ? [] : words.phones(t);
      samplePhones(phones, t, out); // sets every channel, also those of the guess
      if (guess) openByLevel(visemesToGnm(values, out), level);
      return lineOver(phones, words.script, t) ? CLOSING : SMOOTHING;
    },
    heard() {
      const now = time();
      return { now, phones: now > mute.from && now < mute.to ? [] : words.phones(now), script: words.script };
    },
    close() {
      held?.disconnect();
      input.disconnect();
      node.disconnect();
      node.port.close();
      blocks.port.close();
    },
  };
}
