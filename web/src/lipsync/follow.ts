// Follows a speaker through words we already know. The live transcript arrives before its
// sound (0.3 s at the least, 1.4 s typically), so the question is never which sound this is, only how
// far along the voice has got: a left-to-right Viterbi search over the coming mouth sounds,
// scored on eight loudness bands. The model is fitted by tools/bake_voice.py.

import type { Phone } from './phones';

export interface VoiceModel {
  white: number[][];
  quiet: number[];
  sounds: Record<string, { mean: number[]; sec: number }>;
}

const EDGES = [100, 400, 800, 1300, 2000, 3000, 4500, 6500, 10000];
const SPAN = 4;         // frames either side for the change in each band; as in bake_voice.py
const TRUST = 0.45;     // frames overlap and sounds are not independent, so each counts for less
const PAUSE = -0.5;     // log cost of pausing, or not, between two words
const PAUSE_SEC = 0.3;
const BEHIND = 60;      // sounds kept either side of the best guess
const AHEAD = 60;

/** Turns consecutive 10 ms blocks of sound into band loudness (dB below the recent peak). */
export class Ear {
  private readonly rate: number;
  private readonly hop: number;
  private readonly size: number;
  private readonly window: Float64Array;
  private readonly wave: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private peak = -25;
  /** dB of the whole block below the recent peak. */
  loudness = -60;

  constructor(rate: number, hop: number) {
    this.rate = rate;
    this.hop = hop;
    this.size = 1024;
    while (this.size < 2 * hop) this.size *= 2;
    this.window = Float64Array.from({ length: 2 * hop }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * i / hop));
    this.wave = new Float64Array(2 * hop);
    this.re = new Float64Array(this.size);
    this.im = new Float64Array(this.size);
  }

  hear(block: ArrayLike<number>): number[] {
    const { hop, wave, re, im, size } = this;
    wave.copyWithin(0, hop);
    wave.set(block, hop);
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < 2 * hop; i++) re[i] = wave[i] * this.window[i];
    fft(re, im);
    let total = 0;
    const power = EDGES.slice(1).map((hi, b) => {
      let sum = 0;
      for (let k = Math.ceil(EDGES[b] * size / this.rate); k * this.rate / size < hi && k <= size / 2; k++) {
        sum += re[k] * re[k] + im[k] * im[k];
      }
      total += sum /= 2 * hop;
      return sum;
    });
    const db = 10 * Math.log10(total + 1e-9);
    this.peak = Math.max(db, this.peak - 0.03, -35);
    this.loudness = db - this.peak;
    return power.map(p => Math.max(10 * Math.log10(p + 1e-9) - this.peak, -60));
  }
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]]; // the input is real: im is all zero here
  }
  for (let half = 1; half < n; half *= 2) {
    for (let k = 0; k < half; k++) {
      const c = Math.cos(Math.PI * k / half), s = -Math.sin(Math.PI * k / half);
      for (let a = k; a < n; a += 2 * half) {
        const b = a + half, x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y;
        re[a] += x; im[a] += y;
      }
    }
  }
}

interface Visit { at: number; from: number; loud: number; before?: Visit }

export class Follower {
  // The road ahead: '' is a pause. It starts with one, and each word ends with one.
  private road = [''];
  private score = [0];
  private visit: (Visit | undefined)[] = [{ at: 0, from: -1, loud: -60 }];
  private word = { text: '', at: 1 };
  private heard: { bands: number[]; loudness: number }[] = [];
  private now = 0;
  private done = false;

  private readonly model: VoiceModel;
  private readonly lookup: (word: string) => string[];

  constructor(model: VoiceModel, lookup: (word: string) => string[]) {
    this.model = model;
    this.lookup = lookup;
  }

  /** The next piece of the transcript. A word may be split across pieces; "1,000" and "3.5" are words. */
  say(text: string): void {
    if (this.done) this.reset();
    for (const [i, bit] of text.toLowerCase().replace(/’/g, "'").split(/((?:(?<!\p{N})[.,]|[.,](?!\p{N})|[^\p{L}\p{N}'.,])+)/u).entries()) {
      if (i % 2) { this.word = { text: '', at: this.road.length }; continue; }
      if (!bit) continue;
      const { at } = this.word;
      let whole = bit;
      if (this.word.text && this.best() < at) { // Finish the word the last piece broke off in.
        whole = this.word.text + bit;
        this.road.length = this.score.length = this.visit.length = at;
      }
      const sounds = this.lookup(whole).filter(p => p in this.model.sounds);
      this.word = { text: whole, at: this.road.length };
      if (!sounds.length) continue;
      for (const p of [...sounds, '']) {
        this.road.push(p);
        this.score.push(-Infinity);
        this.visit.push(undefined);
      }
    }
  }

  /** The reply is over: whatever is left of its words will not be heard once the next one starts. */
  finish(): void { this.done = true; }

  /** Forget the words, not the sound. */
  reset(): void {
    this.road = [''];
    this.score = [0];
    this.visit = [{ at: this.now, from: -1, loud: -60 }];
    this.word = { text: '', at: 1 };
    this.done = false;
  }

  private best(): number {
    let best = 0;
    for (let i = 1; i < this.score.length; i++) if (this.score[i] > this.score[best]) best = i;
    return best;
  }

  /** One block's bands. `end` is when the block ended, in seconds on any steady clock. */
  hop(bands: number[], loudness: number, end: number, sec = 0.01): void {
    this.heard.push({ bands, loudness });
    if (this.heard.length <= 2 * SPAN) return;
    const [first, mid, last] = [this.heard[0], this.heard[SPAN], this.heard[2 * SPAN]];
    this.heard.shift();
    const loud = mid.loudness;
    const raw = [...mid.bands, ...last.bands.map((v, i) => v - first.bands[i])];
    const white = this.model.white.map(row => row.reduce((sum, w, i) => sum + w * raw[i], 0));
    const at = this.now = end - (1 + SPAN) * sec; // the middle of the frame being judged
    const fit = new Map<string, number>();
    const { road, score, visit } = this;
    const best = this.best();
    const lo = Math.max(0, best - BEHIND), hi = Math.min(road.length - 1, best + AHEAD);
    for (let i = 0; i < lo; i++) { score[i] = -Infinity; visit[i] = undefined; }
    let top = -Infinity;
    for (let i = hi; i >= lo; i--) { // backwards, so i-1 and i-2 still hold the previous frame
      const p = road[i];
      let away = fit.get(p);
      if (away === undefined) {
        const mean = p ? this.model.sounds[p].mean : this.model.quiet;
        away = white.reduce((sum, v, k) => sum + (v - mean[k]) ** 2, 0) / 2 * TRUST;
        fit.set(p, away);
      }
      let value = score[i] + Math.log(1 - this.leave(i, sec)), from = i;
      const step = (j: number, cost: number) => {
        const v = score[j] + Math.log(this.leave(j, sec)) + cost;
        if (v > value) { value = v; from = j; }
      };
      if (i > 0) step(i - 1, p ? 0 : PAUSE);
      if (i > 1 && !road[i - 1]) step(i - 2, PAUSE);
      // A copy: the state left behind lives on as a losing guess and must not change this history.
      if (from !== i) visit[i] = { at: at - sec / 2, from, loud, before: visit[from] ? { ...visit[from]! } : undefined };
      else if (visit[i]) visit[i]!.loud = Math.max(visit[i]!.loud, loud);
      score[i] = value - away;
      top = Math.max(top, score[i]);
    }
    for (let i = lo; i <= hi; i++) score[i] -= top;
  }

  private leave(i: number, sec: number): number {
    const p = this.road[i];
    return sec / Math.max(p ? this.model.sounds[p].sec : PAUSE_SEC, 2.5 * sec);
  }

  /** Out of words: the caller needs another driver for whatever sounds next. */
  get lost(): boolean {
    const i = this.best();
    return i === this.road.length - 1 && (i === 0 || this.now - this.visit[i]!.at > PAUSE_SEC);
  }

  /** The sounds around now: the last few as heard, and the next few at their usual length. */
  phones(): Phone[] {
    const out: Phone[] = [];
    let i = this.best();
    let end = Math.max(this.now, this.visit[i]!.at + (this.road[i] ? this.model.sounds[this.road[i]].sec : 0));
    let t1 = end;
    for (let v = this.visit[i], j = i; v && t1 > this.now - 0.4; j = v.from, v = v.before) {
      const p = this.road[j];
      if (p) out.unshift({ p, t0: v.at, t1, amp: amp(v.loud) });
      t1 = v.at;
      if (v.from < 0) break;
    }
    if (!this.road[i]) return out; // a pause ends when it is heard to end
    while (++i < this.road.length && this.road[i] && end < this.now + 0.3) {
      const { sec } = this.model.sounds[this.road[i]];
      out.push({ p: this.road[i], t0: end, t1: end += sec, amp: 1 });
    }
    return out;
  }
}

/** Louder sounds open wider, as film/phones.py does it. */
const amp = (db: number) => Math.max(0.7, Math.min(1.25, 1 + (db + 7) / 24));
