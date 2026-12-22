// Text-timestamp lip-sync driver: per-character timings (ElevenLabs-style
// `alignment`, as VoiceStudio returns) -> word spans -> Oculus visemes via the
// vendored TalkingHead lipsync-en rules -> a timeline sampled every frame.

import { LipsyncEn } from '../vendor/lipsync-en.mjs';
import { VISEMES, type Viseme, type VisemeValues } from './visemes';

export interface Alignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}
export interface TimelineEntry { viseme: Viseme; t0: number; t1: number }

const RAMP = 0.06; // s; rise before / fall after each viseme (coarticulation overlap)
const PEAK: Partial<Record<Viseme, number>> = { PP: 1, FF: 1 }; // closures must fully close
const DEFAULT_PEAK = 0.85;

const lipsync = new LipsyncEn();
const isWordChar = (c: string) => /[\p{L}\p{N}']/u.test(c);

export function buildTimeline(a: Alignment): TimelineEntry[] {
  const n = a.characters.length;
  if (a.character_start_times_seconds.length !== n || a.character_end_times_seconds.length !== n) {
    throw new Error('alignment arrays differ in length');
  }
  const out: TimelineEntry[] = [];
  for (let i = 0; i < n;) {
    if (!isWordChar(a.characters[i])) { i++; continue; }
    let j = i;
    while (j < n && isWordChar(a.characters[j])) j++;
    const word = a.characters.slice(i, j).join('');
    const start = a.character_start_times_seconds[i];
    const end = a.character_end_times_seconds[j - 1];
    const v = lipsync.wordsToVisemes(lipsync.preProcessText(word));
    // Span = end of the last viseme, not sum(durations): lipsync-en also advances time
    // for rule-less characters (e.g. the spaces in a spelled-out number).
    const last = v.visemes.length - 1;
    const units = last >= 0 ? v.times[last] + v.durations[last] : 0;
    if (units > 0 && end > start) {
      const k = (end - start) / units;
      v.visemes.forEach((viseme: string, idx: number) => {
        if (!(VISEMES as readonly string[]).includes(viseme)) return;
        const t0 = start + v.times[idx] * k;
        out.push({ viseme: viseme as Viseme, t0, t1: t0 + v.durations[idx] * k });
      });
    }
    i = j;
  }
  return out.sort((x, y) => x.t0 - y.t0); // sampleTimeline's early break relies on this
}

/** Viseme values at time t (seconds), written into `out` (reused every frame). */
export function sampleTimeline(tl: readonly TimelineEntry[], t: number, out: VisemeValues): VisemeValues {
  for (const name of VISEMES) out[name] = 0;
  for (const e of tl) {
    if (e.t0 - RAMP > t) break; // sorted by t0
    if (e.t1 + RAMP < t) continue;
    const env = t < e.t0 ? (t - (e.t0 - RAMP)) / RAMP : t > e.t1 ? ((e.t1 + RAMP) - t) / RAMP : 1;
    const w = env * (PEAK[e.viseme] ?? DEFAULT_PEAK);
    out[e.viseme] = Math.max(out[e.viseme] ?? 0, w);
  }
  return out;
}
