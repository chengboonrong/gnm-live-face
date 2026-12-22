// Phone-timed lip sync for recorded lines (film/phones.py measures the timings).
// Neighbouring sounds share the mouth: every phone pulls each articulator toward
// its own target with a strength that fades around it, and the weighted average
// wins (Cohen & Massaro's dominance model). Lip closures are not averaged: on
// p/b/m the lips meet and on f/v the lower lip reaches the teeth, every time.

export interface Phone { p: string; t0: number; t1: number; amp: number }
type Shape = Record<string, number>;
interface Spec { shape: Shape; lips: number; jaw: number }

const lr = (ch: string, w: number): Shape => ({ [`${ch}_l`]: w, [`${ch}_r`]: w });
const funnel = (w: number): Shape =>
  ({ lip_funneler_lb: w, lip_funneler_lt: w, lip_funneler_rb: w, lip_funneler_rt: w });
const spec = (lips: number, jaw: number, shape: Shape): Spec => ({ lips, jaw, shape });

const TIP = spec(0.15, 0.6, { jaw_drop: 0.15, tongue_up: 0.6 });
const BACK = spec(0.1, 0.35, { jaw_drop: 0.2 });
const HISS = spec(0.5, 1.2, { jaw_drop: 0.06, ...lr('lip_stretcher', 0.25), tongue_up: 0.3 });
const DENTAL = spec(0.4, 0.8, { jaw_drop: 0.15, tongue_out: 0.35, tongue_up: 0.15 });
const SHUT: Shape = { ...lr('lip_pressor', 0.7), ...lr('lip_tightener', 0.25), jaw_drop: 0 };
const BITE: Shape = { lip_suck_lb: 0.6, lip_suck_rb: 0.6, ...lr('upper_lip_raiser', 0.25), jaw_drop: 0.07 };

// On this head lip_pucker makes the round shapes; lip_funneler mostly turns the lips out and bares the teeth.
const SPECS: Record<string, Spec> = {
  AA: spec(1, 1, { jaw_drop: 0.62, ...lr('lower_lip_depressor', 0.15) }),
  AE: spec(1, 1, { jaw_drop: 0.56, ...lr('lip_stretcher', 0.25), ...lr('upper_lip_raiser', 0.1) }),
  AH: spec(0.8, 1, { jaw_drop: 0.36 }),
  AO: spec(1.2, 1, { jaw_drop: 0.54, ...lr('lip_pucker', 0.65), ...funnel(0.12) }),
  EH: spec(1, 1, { jaw_drop: 0.45, ...lr('lip_stretcher', 0.25) }),
  IH: spec(0.8, 0.9, { jaw_drop: 0.25, ...lr('lip_stretcher', 0.25) }),
  IY: spec(1, 1, { jaw_drop: 0.16, ...lr('lip_stretcher', 0.45), ...lr('lip_corner_puller', 0.12) }),
  UH: spec(1.1, 1, { jaw_drop: 0.27, ...lr('lip_pucker', 0.65), ...funnel(0.08) }),
  UW: spec(1.4, 1, { jaw_drop: 0.21, ...lr('lip_pucker', 1), ...funnel(0.08) }),
  W: spec(1.6, 1, { jaw_drop: 0.14, ...lr('lip_pucker', 1) }),
  R: spec(0.9, 0.8, { jaw_drop: 0.17, ...lr('lip_pucker', 0.55), ...funnel(0.12) }),
  SH: spec(1.4, 1.2, { jaw_drop: 0.12, ...lr('lip_pucker', 0.4), ...funnel(0.4) }),
  S: HISS, Z: HISS, TH: DENTAL, DH: DENTAL,
  T: TIP, D: TIP, N: TIP, L: TIP, K: BACK, G: BACK, NG: BACK,
  P: spec(0.1, 1, SHUT), B: spec(0.1, 1, SHUT), M: spec(0.1, 1, SHUT),
  F: spec(0.1, 1, BITE), V: spec(0.1, 1, BITE),
};

export const PHONE_CHANNELS: readonly string[] =
  [...new Set(Object.values(SPECS).flatMap(s => Object.keys(s.shape)))];

const FADE = 0.048;  // s; how far a sound's pull reaches either side of it
const REST = 0.06;   // a constant pull toward the closed, relaxed mouth
const CLOSE = 0.042; // s; lips travelling into and out of a closure

const smooth = (x: number) => { const u = Math.max(0, Math.min(1, x)); return u * u * (3 - 2 * u); };

/** GNM weights for the mouth at time t, written into `out` (reused every frame). */
export function samplePhones(phones: readonly Phone[], t: number, out: Shape): Shape {
  for (const ch of PHONE_CHANNELS) out[ch] = 0;
  let lips = REST, jaw = REST, shut = 0, bite = 0;
  for (const { p, t0, t1, amp } of phones) {
    const s = SPECS[p];
    if (!s) throw new Error(`Unknown phone: ${p}`);
    const away = Math.max(t0 - t, t - t1, 0);
    if (away > 4 * FADE) continue;
    const pull = Math.exp(-((away / FADE) ** 2));
    lips += pull * s.lips;
    jaw += pull * s.jaw;
    for (const ch in s.shape) {
      out[ch] += ch === 'jaw_drop' ? pull * s.jaw * s.shape[ch] * amp : pull * s.lips * s.shape[ch];
    }
    const hold = smooth(1 - away / CLOSE);
    if (s.shape === SHUT) shut = Math.max(shut, hold);
    if (s.shape === BITE) bite = Math.max(bite, hold);
  }
  for (const ch of PHONE_CHANNELS) {
    const free = out[ch] / (ch === 'jaw_drop' ? jaw : lips);
    const bitten = free + ((BITE[ch] ?? 0) - free) * bite;
    out[ch] = bitten + ((SHUT[ch] ?? 0) - bitten) * shut;
  }
  return out;
}
