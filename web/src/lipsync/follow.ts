// Follows a speaker through words we already know. The live transcript arrives before its
// sound (0.3 s at the least, 1.4 s typically), so the question is never which sound this is, only how
// far along the voice has got: a left-to-right Viterbi search over the coming mouth sounds, each in
// three stages, scored on sixteen loudness bands. The model is fitted by tools/bake_voice.py.

import type { Phone } from './phones';

export interface VoiceModel {
  /** Band limits in Hz. */
  edges: number[];
  /** Turns the bands and their changes into the few directions that tell sounds apart. */
  white: number[][];
  quiet: number[];
  /** Per sound: what each of its stages sounds like, and how long it lasts. */
  sounds: Record<string, { mean: number[][]; sec: number[] }>;
}
/** `word` is an index into script; `stress` marks the vowel the word leans on. */
export interface HeardPhone extends Phone { word: number; stress: boolean }

export const ENDS = /[^\p{L}\p{N}']$/u; // punctuation after a word

/** When a line is over, a mouth takes its time to close: the mixer follows it with this time constant (s) then. */
export const CLOSING = 0.05;
/** No sound is near, and the last word heard has a stop after it. A voice that is cut off falls silent in the middle of a line. */
export function lineOver(phones: readonly HeardPhone[], script: readonly string[], t: number): boolean {
  const last = phones.filter(q => q.t1 < t).at(-1);
  return !!last && ENDS.test(script[last.word]) && !phones.some(q => q.t0 < t + 0.12 && q.t1 > t - 0.02);
}

export const HOP = 0.005;   // s of sound per step
const SPANS = [4, 10];      // steps either side for the change in each band; as in bake_voice.py
const REACH = SPANS[1];
const TRUST = 0.3;          // steps overlap and are not independent, so each counts for less
const PAUSE = -0.7;         // log cost of pausing, or not, between two words
const PAUSE_SEC = 0.3;
const WINDOW = 120;         // places on the road kept either side of the best guess: about ten words
const MEMORY = 4;           // s of the past kept, for loudspeakers that play late

/** Turns consecutive blocks of sound, HOP long, into band loudness (dB below the recent peak). */
export class Ear {
  private readonly hop: number;
  private readonly bins: number[];
  private readonly window: Float64Array;
  private readonly wave: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private peak = -25;
  /** dB of the whole block below the recent peak. */
  loudness = -60;

  constructor(rate: number, hop: number, edges: readonly number[]) {
    this.hop = hop;
    let size = 1024;
    while (size < 4 * hop) size *= 2;
    this.bins = edges.map(hz => Math.min(size / 2, Math.ceil(hz * size / rate)));
    this.window = Float64Array.from({ length: 4 * hop }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * i / (2 * hop)));
    this.wave = new Float64Array(4 * hop);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
  }

  hear(block: ArrayLike<number>): number[] {
    const { hop, bins, wave, re, im } = this;
    wave.copyWithin(0, hop);
    wave.set(block, 3 * hop);
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < wave.length; i++) re[i] = wave[i] * this.window[i];
    fft(re, im);
    let total = 0;
    const power = bins.slice(1).map((end, b) => {
      let sum = 0;
      for (let k = bins[b]; k < end; k++) sum += re[k] * re[k] + im[k] * im[k];
      total += sum /= wave.length;
      return sum;
    });
    const db = 10 * Math.log10(total + 1e-9);
    this.peak = Math.max(db, this.peak - 0.015, -35);
    this.loudness = db - this.peak;
    return power.map(p => Math.max(10 * Math.log10(p + 1e-9) - this.peak, -60));
  }
}

const turns = new Map<number, Float64Array>(); // cosines and sines per size
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  let turn = turns.get(n);
  if (!turn) {
    turns.set(n, turn = new Float64Array(n));
    for (let k = 0; k < n / 2; k++) { turn[2 * k] = Math.cos(2 * Math.PI * k / n); turn[2 * k + 1] = -Math.sin(2 * Math.PI * k / n); }
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const x = re[i]; re[i] = re[j]; re[j] = x; } // the input is real: im is all zero here
  }
  for (let half = 1, step = n / 2; half < n; half *= 2, step /= 2) {
    for (let k = 0; k < half; k++) {
      const c = turn[2 * k * step], s = turn[2 * k * step + 1];
      for (let a = k; a < n; a += 2 * half) {
        const b = a + half, x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y;
        re[a] += x; im[a] += y;
      }
    }
  }
}

interface Place { state: number; sound: number } // state 0 is a pause, and belongs to no sound (-1)
interface Step { t: number; loud: number; lo: number; from: Int32Array; best: number; restingFrom: number }

export class Follower {
  /** The words so far, each with the punctuation written after it. */
  readonly script: string[] = [];
  private readonly road: Place[] = [{ state: 0, sound: -1 }]; // starts with a pause, and each word ends with one
  private readonly sounds: { p: string; word: number; stress: boolean }[] = [];
  private readonly score = [0];
  private best = 0;
  private lo = 0;
  private word = { text: '', road: 1, sounds: 0 }; // the one the transcript may still be in the middle of
  private readonly steps: Step[] = [];
  private readonly heard: { bands: number[]; loudness: number }[] = [];
  private now = 0;
  private done = false;
  private restingFrom = -Infinity;

  private readonly model: VoiceModel;
  private readonly lookup: (word: string) => string[];
  private readonly first: Record<string, number> = {}; // sound -> its first state
  private readonly means: number[][];
  private readonly stay: number[];
  private readonly go: number[];
  private readonly fit: Float64Array;

  constructor(model: VoiceModel, lookup: (word: string) => string[]) {
    this.model = model;
    this.lookup = lookup;
    this.means = [model.quiet];
    const secs = [PAUSE_SEC];
    for (const p in model.sounds) {
      this.first[p] = this.means.length;
      this.means.push(...model.sounds[p].mean);
      secs.push(...model.sounds[p].sec);
    }
    const leave = secs.map(sec => HOP / Math.max(sec, 1.4 * HOP));
    this.stay = leave.map(p => Math.log(1 - p));
    this.go = leave.map(Math.log);
    this.fit = new Float64Array(secs.length);
  }

  /** The next piece of the transcript. A word may be split across pieces; "1,000" and "3.5" are words. */
  say(text: string): void {
    if (this.done) this.skip();
    for (const [i, bit] of text.replace(/’/g, "'").split(/((?:(?<!\p{N})[.,]|[.,](?!\p{N})|[^\p{L}\p{N}'.,])+)/u).entries()) {
      if (!bit) continue;
      if (i % 2) {
        if (this.script.length) this.script[this.script.length - 1] += bit.trim();
        this.word = { text: '', road: this.road.length, sounds: this.sounds.length };
        continue;
      }
      let whole = bit;
      if (this.word.text && this.best < this.word.road) { // Finish the word the last piece broke off in.
        whole = this.word.text + bit;
        if (this.road.length > this.word.road) this.script.pop();
        this.road.length = this.score.length = this.word.road;
        this.sounds.length = this.word.sounds;
      }
      this.word = { text: whole, road: this.road.length, sounds: this.sounds.length };
      const sounds = this.lookup(whole.toLowerCase()).map(p => ({ p: p.replace('1', ''), stress: p.endsWith('1') }))
        .filter(({ p }) => p in this.first);
      if (!sounds.length) continue;
      for (const q of sounds) {
        for (let k = 0; k < this.model.sounds[q.p].mean.length; k++) this.place(this.first[q.p] + k, this.sounds.length);
        this.sounds.push({ ...q, word: this.script.length });
      }
      this.place(0, -1);
      this.script.push(whole);
    }
  }

  private place(state: number, sound: number): void {
    this.road.push({ state, sound });
    this.score.push(-Infinity);
  }

  /** The reply is over: whatever is left of its words will not be heard once the next one starts. */
  finish(): void { this.done = true; }

  /** Give up on the words not heard yet. */
  skip(): void {
    this.done = false;
    this.score.fill(-Infinity, this.lo);
    this.place(0, -1);
    this.lo = this.best = this.road.length - 1;
    this.score[this.best] = 0;
    this.word = { text: '', road: this.road.length, sounds: this.sounds.length };
    this.restingFrom = this.now;
  }

  /** One block's bands. `end` is when the block ended, in seconds on any steady clock. */
  hop(bands: number[], loudness: number, end: number): void {
    const { heard, road, score, fit, stay, go } = this;
    heard.push({ bands, loudness });
    if (heard.length <= 2 * REACH) return;
    const mid = heard[REACH];
    const raw = [mid.bands, ...SPANS.map(s => heard[REACH + s].bands.map((v, i) => v - heard[REACH - s].bands[i]))].flat();
    heard.shift();
    const white = this.model.white.map(row => { let sum = 0; for (let i = 0; i < row.length; i++) sum += row[i] * raw[i]; return sum; });
    fit.fill(NaN);
    const judge = (state: number) => {
      if (Number.isNaN(fit[state])) {
        const mean = this.means[state];
        let away = 0;
        for (let i = 0; i < mean.length; i++) away += (white[i] - mean[i]) ** 2;
        fit[state] = -away / 2 * TRUST;
      }
      return fit[state];
    };
    const lo = Math.max(0, this.best - WINDOW), hi = Math.min(road.length - 1, this.best + WINDOW);
    score.fill(-Infinity, this.lo, Math.max(this.lo, lo));
    this.lo = lo;
    const from = new Int32Array(hi - lo + 1);
    let top = -Infinity, best = lo;
    for (let i = hi; i >= lo; i--) { // backwards, so i-1 and i-2 still hold the previous step
      const { state } = road[i];
      let value = score[i] + stay[state], source = i;
      if (i > lo) {
        const v = score[i - 1] + go[road[i - 1].state] + (state ? 0 : PAUSE);
        if (v > value) { value = v; source = i - 1; }
      }
      if (i > lo + 1 && !road[i - 1].state) { // straight into the next word
        const v = score[i - 2] + go[road[i - 2].state] + PAUSE;
        if (v > value) { value = v; source = i - 2; }
      }
      from[i - lo] = source;
      score[i] = value === -Infinity ? value : value + judge(state);
      if (score[i] > top) { top = score[i]; best = i; }
    }
    for (let i = lo; i <= hi; i++) score[i] -= top;
    this.best = best;
    this.now = end - (2 + REACH) * HOP; // the middle of the sound being judged
    if (best < road.length - 1) this.restingFrom = Infinity;
    else if (this.restingFrom === Infinity) this.restingFrom = this.now;
    this.steps.push({ t: this.now, loud: mid.loudness, lo, from, best, restingFrom: this.restingFrom });
    if (this.steps.length > MEMORY / HOP) this.steps.shift();
  }

  /** Out of words at time t: the caller needs another driver for whatever sounds then. */
  lost(t: number): boolean {
    let i = this.steps.length - 1;
    while (i > 0 && this.steps[i].t > t) i--;
    return t - (this.steps[i]?.restingFrom ?? -Infinity) > PAUSE_SEC;
  }

  /** The sounds around time t: as heard, and past what has been heard, at their usual length. */
  phones(t: number): HeardPhone[] {
    const out: HeardPhone[] = [];
    const { model, road, sounds, steps, now } = this;
    let i = this.best, last = -1;
    for (let s = steps.length - 1; s >= 0 && steps[s].t > t - 0.3; s--) {
      const step = steps[s];
      if (i < step.lo || i >= step.lo + step.from.length) i = step.best; // words were skipped here
      const { state, sound } = road[i];
      if (sound >= 0) {
        const at = step.t - HOP / 2;
        if (sound !== last) out.unshift({ ...sounds[sound], t0: at, t1: at + HOP, amp: step.loud });
        out[0].t0 = at;
        out[0].amp = Math.max(out[0].amp, step.loud);
        if (state > this.first[out[0].p]) out[0].open = at; // the first stage is the closure
      }
      last = sound;
      i = step.from[i - step.lo];
    }
    for (const q of out) q.amp = opening(q.amp);

    // What comes next, unless there is a pause: that ends when it is heard to end.
    let next = road[this.best].sound;
    if (next >= 0) {
      const usual = (p: string) => model.sounds[p].sec.reduce((a, b) => a + b);
      let end = now;
      const current = out.at(-1);
      if (current) {
        current.open ??= Math.max(now, current.t0 + model.sounds[current.p].sec[0]);
        end = current.t1 = Math.max(current.t1, current.t0 + usual(current.p));
      }
      while (++next < sounds.length && end < t + 0.3) {
        const { p, word } = sounds[next];
        if (word !== sounds[next - 1].word && ENDS.test(this.script[word - 1])) break;
        out.push({ ...sounds[next], t0: end, open: end + model.sounds[p].sec[0], t1: end += usual(p), amp: 1 });
      }
    }
    // Only lips let go of a closure. A hum lets go into a vowel, but not into silence or another closure.
    out.forEach((q, k) => {
      const then = out[k + 1];
      if (!/^[PBM]$/.test(q.p) || (q.p === 'M' && !(then?.t0 - q.t1 < 0.02 && /^([AEIOU]|[LRWY]$)/.test(then.p)))) delete q.open;
    });
    return out;
  }
}

/** Louder sounds open wider, as film/phones.py does it. */
const opening = (db: number) => Math.max(0.7, Math.min(1.25, 1 + (db + 7) / 24));
