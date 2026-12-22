// 15 Oculus visemes -> GNM OpenXR (FACS-named) morph weights, for the drivers that only know visemes:
// HeadAudio (sound without words) and lipsync-en (text timestamps). Values are 0..1.

import { shapeOf } from './phones';

export const VISEMES = [
  'sil', 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'I', 'O', 'U',
] as const;
export type Viseme = (typeof VISEMES)[number];
export type VisemeValues = Partial<Record<Viseme, number>>;

/** The sound each one stands for, in the names of phones.ts. */
export const SOUND: Record<Exclude<Viseme, 'sil'>, string> = {
  PP: 'P', FF: 'F', TH: 'TH', DD: 'D', kk: 'K', CH: 'CH', SS: 'S', nn: 'N', RR: 'R',
  aa: 'AA', E: 'EH', I: 'IH', O: 'OW', U: 'UW',
};
export const RECIPES = Object.fromEntries(VISEMES.map(v => [v, v === 'sil' ? {} : shapeOf(SOUND[v])])) as Record<Viseme, Record<string, number>>;

/** Every GNM channel any recipe touches; the lips layer owns exactly these. */
export const LIP_CHANNELS: readonly string[] = [...new Set(Object.values(RECIPES).flatMap(Object.keys))];

/**
 * Blend viseme values into GNM weights, writing into `out` (reused every frame).
 * Coarticulation can leave several visemes active at once; when their total
 * exceeds 1 they are normalized so overlaps never stack past one full viseme.
 * Closures (PP, FF) also suppress jaw opening so lips can actually meet.
 */
export function visemesToGnm(v: VisemeValues, out: Record<string, number>): Record<string, number> {
  for (const ch of LIP_CHANNELS) out[ch] = 0;
  let total = 0;
  for (const name of VISEMES) total += v[name] ?? 0;
  const scale = total > 1 ? 1 / total : 1;
  for (const name of VISEMES) {
    const w = (v[name] ?? 0) * scale;
    if (!w) continue;
    const recipe = RECIPES[name];
    for (const ch in recipe) out[ch] += recipe[ch] * w;
  }
  const c = (v.PP ?? 0) + 0.7 * (v.FF ?? 0); // unscaled: a full PP always seals
  const closure = c > 0 ? Math.min(1, c) : 0; // also NaN -> 0
  out.jaw_drop *= 1 - closure;
  for (const ch of LIP_CHANNELS) out[ch] = Math.min(1, Math.max(0, out[ch] || 0));
  return out;
}

/**
 * Let the loudness of the voice (0..1) set how far the mouth opens. Used with
 * audio-driven visemes, whose shapes are a guess but whose timing must look right.
 */
export function openByLevel(out: Record<string, number>, level: number): Record<string, number> {
  const open = Math.max(0, Math.min(1, level || 0));
  const near = Math.min(1, open * 2.5); // shapes fade only as the lips actually meet
  const shape = out.jaw_drop;
  for (const ch of LIP_CHANNELS) out[ch] *= near;
  out.jaw_drop = open * (0.3 + 0.45 * shape);
  return out;
}
