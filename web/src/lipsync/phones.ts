// The mouth over time, from sounds whose timing is known: follow.ts finds it live, film/phones.py
// measures it for the film. Sounds are CMUdict's, plus AX for the unstressed "uh".
// Neighbouring sounds share the mouth: every sound pulls the lips, the jaw and the tongue toward
// its own target with a strength that fades around it, and the weighted average wins (Cohen &
// Massaro's dominance model). Closures are not averaged: on p/b/m the lips meet and on f/v the
// lower lip reaches the teeth, every time.

export interface Phone {
  p: string; t0: number; t1: number;
  /** How far the jaw goes for it; 1 is usual, more when it is said louder. */
  amp: number;
  /** When a p or b lets go, if that was heard; the rest of it is only breath. */
  open?: number;
}
type Shape = Record<string, number>;
interface Spec { shape: Shape; to?: Shape; lips: number; jaw: number; tongue: number; reach: number }

const lr = (ch: string) => (w: number): Shape => ({ [`${ch}_l`]: w, [`${ch}_r`]: w });
const smile = lr('lip_corner_puller'), wide = lr('dimpler'), up = lr('upper_lip_raiser'), low = lr('lower_lip_depressor');
const pucker = lr('lip_pucker'), tight = lr('lip_tightener'), press = lr('lip_pressor');
const flare = (top: number, bottom: number): Shape =>
  ({ lip_funneler_lb: bottom, lip_funneler_lt: top, lip_funneler_rb: bottom, lip_funneler_rt: top });
const jaw = (w: number): Shape => ({ jaw_drop: w });

// Tuned by eye on renders of this head. upper_lip_raiser and lower_lip_depressor show the teeth that
// make ee, s and t readable; lip_stretcher is not used, it drags the corners down into a grimace.
const AA = { ...jaw(0.62), ...up(0.14), tongue_down: 0.7 };
const AO = { ...jaw(0.55), ...pucker(0.5), ...tight(0.3), ...flare(0.2, 0.1), tongue_down: 0.6 };
const EH = { ...jaw(0.4), ...smile(0.16), ...wide(0.15), ...up(0.2), ...low(0.05), tongue_down: 0.2 };
const IH = { ...jaw(0.22), ...smile(0.2), ...wide(0.15), ...up(0.24), ...low(0.12) };
const IY = { ...jaw(0.11), ...smile(0.36), ...wide(0.35), ...up(0.22), ...low(0.28) };
const UW = { ...jaw(0.3), ...pucker(1), ...tight(1), lips_toward: 0.06 };
const SHUT = { ...jaw(0), ...press(0.7), ...tight(0.2) };
const BITE = { ...jaw(0.07), lip_suck_lb: 0.8, lip_suck_rb: 0.8, ...up(0.32) };

/** `lips`, `jaw` and `tongue` say how much the sound cares; `reach` how early and late it is felt. */
const spec = (shape: Shape, lips = 1, jaw = 1, tongue = 0.5, more: Partial<Spec> = {}): Spec =>
  ({ shape, lips, jaw, tongue, reach: 0.03, ...more });
const TIP = spec({ ...jaw(0.13), ...up(0.22), ...low(0.2), ...wide(0.1), tongue_up: 0.5 }, 0.35, 0.8, 1.5);
const BACK = spec({ ...jaw(0.24), ...up(0.16), ...low(0.06) }, 0.2, 0.4, 0.3);
const HISS = spec({ ...jaw(0.03), ...up(0.26), ...low(0.36), ...smile(0.1), ...wide(0.2) }, 0.9, 2, 1);
const HUSH = spec({ ...jaw(0.05), ...flare(0.6, 0.5), ...pucker(0.35) }, 1.6, 2, 1, { reach: 0.04 });
const DENTAL = spec({ ...jaw(0.18), ...up(0.2), ...low(0.12), tongue_out: 0.3 }, 0.6, 1, 2);
const LABIAL = spec(SHUT, 0.1), TEETH = spec(BITE, 0.1);

const SPECS: Record<string, Spec> = {
  AA: spec(AA),
  AE: spec({ ...jaw(0.5), ...smile(0.2), ...wide(0.2), ...up(0.22), tongue_down: 0.3 }),
  AH: spec({ ...jaw(0.42), ...up(0.12), tongue_down: 0.4 }, 0.8),
  AX: spec({ ...jaw(0.24), ...up(0.12), tongue_down: 0.2 }, 0.4, 0.6),
  AO: spec(AO, 1.2),
  AW: spec(AA, 1.2, 1, 0.5, { to: { ...UW, ...jaw(0.32) } }),
  AY: spec(AA, 1, 1, 0.5, { to: IY }),
  EH: spec(EH),
  ER: spec({ ...jaw(0.24), ...pucker(0.45), ...flare(0.25, 0.2) }, 1.1),
  EY: spec(EH, 1, 1, 0.5, { to: IY }),
  IH: spec(IH, 0.8, 0.9),
  IY: spec(IY),
  OW: spec({ ...jaw(0.44), ...pucker(0.75), ...tight(0.5), ...flare(0.2, 0.1), tongue_down: 0.3 }, 1.4, 1, 0.5, { to: UW, reach: 0.04 }),
  OY: spec(AO, 1.2, 1, 0.5, { to: IY }),
  UH: spec({ ...jaw(0.28), ...pucker(0.65), ...tight(0.3), ...flare(0.1, 0.05) }, 1.1),
  UW: spec(UW, 1.6, 1, 0.5, { reach: 0.045 }),
  W: spec({ ...UW, ...jaw(0.2), lips_toward: 0.05 }, 1.8, 1.2, 0.5, { reach: 0.045 }),
  Y: spec(IY, 0.7, 1),
  R: spec({ ...jaw(0.15), ...pucker(0.5), ...flare(0.28, 0.22) }, 1.1, 0.8, 0.5, { reach: 0.035 }),
  L: spec({ ...jaw(0.26), ...up(0.2), ...low(0.08), tongue_up: 1, tongue_out: 0.2 }, 0.35, 0.7, 2),
  T: TIP, D: TIP, N: TIP, K: BACK, G: BACK, NG: BACK, HH: spec(jaw(0.25), 0.05, 0.1, 0),
  S: HISS, Z: HISS, SH: HUSH, ZH: HUSH, CH: HUSH, JH: HUSH, TH: DENTAL, DH: DENTAL,
  P: LABIAL, B: LABIAL, M: LABIAL, F: TEETH, V: TEETH,
};
export const shapeOf = (p: string): Readonly<Shape> => SPECS[p].shape;
export const PHONE_CHANNELS: readonly string[] =
  [...new Set(Object.values(SPECS).flatMap(s => Object.keys({ ...s.shape, ...s.to })))];
const PART = Object.fromEntries(PHONE_CHANNELS.map(ch =>
  [ch, ch === 'jaw_drop' ? 'jaw' : ch.startsWith('tongue') ? 'tongue' : 'lips'] as const));

const REST = 0.06;  // a constant pull toward the closed, relaxed mouth
const CLOSE = 0.05; // s; lips travelling into and out of a closure

const smooth = (x: number) => { const u = Math.max(0, Math.min(1, x)); return u * u * (3 - 2 * u); };

/** GNM weights for the mouth at time t, written into `out` (reused every frame). */
export function samplePhones(phones: readonly Phone[], t: number, out: Shape): Shape {
  for (const ch of PHONE_CHANNELS) out[ch] = 0;
  const total = { lips: REST, jaw: REST, tongue: REST };
  let shut = 0, bite = 0;
  for (const { p, t0, t1, amp, open = t1 } of phones) {
    const s = SPECS[p];
    if (!s) throw new Error(`Unknown phone: ${p}`);
    const away = Math.max(t0 - t, t - t1, 0);
    if (away > 4 * s.reach) continue;
    const pull = Math.exp(-((away / s.reach) ** 2));
    const slid = s.to ? smooth(((t - t0) / (t1 - t0) - 0.25) / 0.6) : 0;
    total.lips += pull * s.lips;
    total.jaw += pull * s.jaw;
    total.tongue += pull * s.tongue;
    for (const ch in s.shape) {
      out[ch] += pull * s[PART[ch]] * s.shape[ch] * (1 - slid) * (ch === 'jaw_drop' ? amp : 1);
    }
    if (slid) for (const ch in s.to) out[ch] += pull * s[PART[ch]] * s.to[ch] * slid * (ch === 'jaw_drop' ? amp : 1);
    if (s.shape === SHUT) shut = Math.max(shut, smooth(1 - Math.max(t0 - t, t - open, 0) / CLOSE));
    if (s.shape === BITE) bite = Math.max(bite, smooth(1 - away / CLOSE));
  }
  for (const ch of PHONE_CHANNELS) {
    const free = out[ch] / total[PART[ch]];
    const bitten = free + ((BITE[ch as keyof typeof BITE] ?? 0) - free) * bite;
    out[ch] = bitten + ((SHUT[ch as keyof typeof SHUT] ?? 0) - bitten) * shut;
  }
  return out;
}
