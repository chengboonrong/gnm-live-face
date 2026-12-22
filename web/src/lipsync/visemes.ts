// 15 Oculus visemes -> GNM OpenXR (FACS-named) morph recipes.
// Both lip-sync drivers (HeadAudio from audio, lipsync-en from text timestamps)
// produce Oculus viseme values in 0..1; this turns them into GNM weights.

export const VISEMES = [
  'sil', 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'I', 'O', 'U',
] as const;
export type Viseme = (typeof VISEMES)[number];
export type VisemeValues = Partial<Record<Viseme, number>>;

// Symmetric helper: lr('lip_pucker', 0.7) -> { lip_pucker_l: 0.7, lip_pucker_r: 0.7 }
const lr = (base: string, v: number) => ({ [`${base}_l`]: v, [`${base}_r`]: v });
const funnel = (v: number) => ({
  lip_funneler_lt: v, lip_funneler_rt: v, lip_funneler_lb: v, lip_funneler_rb: v,
});

// ponytail: hand-tuned first pass against the clay viewer; retune by eye on the
// 12 s test clip (lipsync.html). Values are per unit viseme weight.
export const RECIPES: Record<Viseme, Record<string, number>> = {
  sil: {},
  // No chin_raiser_t here: on this mesh it lifts the upper lip and shows teeth through the seal.
  PP: { ...lr('lip_pressor', 0.7), ...lr('lip_tightener', 0.25) },
  FF: { lip_suck_lb: 0.6, lip_suck_rb: 0.6, ...lr('upper_lip_raiser', 0.25), jaw_drop: 0.08 },
  TH: { jaw_drop: 0.15, tongue_out: 0.35, tongue_up: 0.2 },
  DD: { jaw_drop: 0.2, tongue_up: 0.6, ...lr('lip_stretcher', 0.15) },
  kk: { jaw_drop: 0.25, ...lr('lip_stretcher', 0.2) },
  CH: { ...funnel(0.5), ...lr('lip_pucker', 0.2), jaw_drop: 0.15 },
  SS: { jaw_drop: 0.08, ...lr('lip_stretcher', 0.35), tongue_up: 0.3 },
  nn: { jaw_drop: 0.18, tongue_up: 0.7 },
  RR: { ...funnel(0.35), ...lr('lip_pucker', 0.25), jaw_drop: 0.15 },
  aa: { jaw_drop: 0.6, ...lr('lower_lip_depressor', 0.2) },
  E: { jaw_drop: 0.35, ...lr('lip_stretcher', 0.35), ...lr('lip_corner_puller', 0.15) },
  I: { jaw_drop: 0.2, ...lr('lip_stretcher', 0.45), ...lr('lip_corner_puller', 0.25) },
  O: { jaw_drop: 0.45, ...funnel(0.6), ...lr('lip_pucker', 0.2) },
  U: { jaw_drop: 0.15, ...lr('lip_pucker', 0.7), ...funnel(0.3) },
};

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
