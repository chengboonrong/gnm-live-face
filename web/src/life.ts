// Everything on the face except speech: moods, passing movements, posture, blinks and gaze.
// Moods and posture ride on springs, so they start fast, overshoot a little and settle.

import type { Face } from './face';
import type { Mixer } from './mixer';
import type { Mood } from './mood';

export type LifeState = 'idle' | 'listening' | 'thinking' | 'speaking';
export type Act = keyof typeof ACTS | 'blink' | 'shift' | 'away';
export interface Life {
  setMood(mood: Mood, intensity?: number): void;
  setState(state: LifeState): void;
  /** A passing movement, now. */
  act(name: Act, strength?: number): void;
  /** `mouth` is what speech asks of the mouth right now; the mood gives way to it. */
  update(dtSec: number, mouth?: Readonly<Record<string, number>>): void;
}

type Pose = Record<string, number>; // morph weights; yaw, pitch and roll turn the head, in radians
const TURNS = ['yaw', 'pitch', 'roll'] as const;

const lr = (ch: string) => (w: number): Pose => ({ [`${ch}_l`]: w, [`${ch}_r`]: w });
const inner = lr('inner_brow_raiser'), outer = lr('outer_brow_raiser'), frown = lr('brow_lowerer');
const wide = lr('upper_lid_raiser'), squint = lr('lid_tightener'), cheek = lr('cheek_raiser');
const smile = lr('lip_corner_puller'), sag = lr('lip_corner_depressor'), press = lr('lip_pressor');
const up = lr('upper_lip_raiser'), low = lr('lower_lip_depressor');

// Tuned by eye on renders. The brows have no hair to show where they are, so they go further than a
// person's would; the morphs are linear, and a weight over 1 is only a larger movement.
const FACES: Record<Mood, Pose> = {
  neutral: { ...smile(0.16), ...cheek(0.15), ...outer(0.25), ...inner(0.15) },
  curious: {
    outer_brow_raiser_l: 1.4, inner_brow_raiser_l: 0.8, outer_brow_raiser_r: 0.35, inner_brow_raiser_r: 0.3,
    upper_lid_raiser_l: 0.35, upper_lid_raiser_r: 0.2, lip_corner_puller_l: 0.18, yaw: 0.05, pitch: 0.02, roll: 0.13,
  },
  amused: {
    lip_corner_puller_l: 0.72, lip_corner_puller_r: 0.55, cheek_raiser_l: 0.9, cheek_raiser_r: 0.7,
    lid_tightener_l: 0.45, lid_tightener_r: 0.35, outer_brow_raiser_l: 0.6, outer_brow_raiser_r: 0.3,
    yaw: -0.04, pitch: 0.03, roll: -0.07,
  },
  delighted: {
    ...smile(0.95), ...cheek(1.2), ...squint(0.35), ...inner(1), ...outer(1.1), ...low(0.25), ...up(0.15),
    jaw_drop: 0.16, pitch: 0.07, roll: 0.03,
  },
  surprised: { ...inner(1.6), ...outer(1.7), ...wide(1), jaw_drop: 0.22, pitch: 0.08 },
  thoughtful: {
    brow_lowerer_l: 0.9, brow_lowerer_r: 0.5, inner_brow_raiser_r: 0.5, outer_brow_raiser_r: 0.5,
    lid_tightener_l: 0.3, lid_tightener_r: 0.2, mouth_left: 0.3, ...press(0.5), yaw: 0.1, pitch: 0.04, roll: -0.07,
  },
  tender: { ...inner(1.2), ...outer(0.1), ...smile(0.5), ...cheek(0.6), ...squint(0.25), yaw: -0.04, pitch: -0.05, roll: 0.13 },
  sad: { ...inner(1.6), ...frown(0.35), ...smile(0.12), ...sag(0.3), ...squint(0.15), yaw: -0.04, pitch: -0.05, roll: 0.12 },
  wry: {
    outer_brow_raiser_l: 1.7, inner_brow_raiser_l: 0.7, outer_brow_raiser_r: 0.2, brow_lowerer_r: 0.3,
    lid_tightener_l: 0.15, lid_tightener_r: 0.3, cheek_raiser_l: 0.9, cheek_raiser_r: 0.4,
    lip_corner_puller_l: 0.85, lip_corner_puller_r: 0.3, dimpler_r: 0.3, yaw: 0.12, pitch: 0.03, roll: -0.09,
  },
};
// On top of the mood.
const STATES: Record<LifeState, Pose> = {
  idle: {}, speaking: {},
  listening: { ...inner(0.35), ...outer(0.3), ...smile(0.12), pitch: -0.025, roll: 0.05 },
  thinking: { ...frown(0.45), ...squint(0.2), ...press(0.4), mouth_left: 0.22, yaw: 0.09, pitch: 0.05, roll: -0.04 },
};
/** Rise, hold and fall in seconds; `hz` makes it swing. */
const ACTS = {
  nod: { t: [0.12, 0.03, 0.3], pose: { pitch: -0.085 } },
  yes: { t: [0.1, 0.6, 0.3], hz: 1.9, pose: { pitch: -0.065 } },
  shake: { t: [0.12, 0.45, 0.25], hz: 1.8, pose: { yaw: 0.1 } },
  laugh: { t: [0.1, 0.45, 0.35], hz: 4, pose: { pitch: 0.03, ...cheek(0.4), ...squint(0.25) } },
  lean: { t: [0.15, 0.06, 0.42], pose: { yaw: 0.075, pitch: -0.045, roll: 0.03 } },
  tilt: { t: [0.22, 0.3, 0.5], pose: { roll: 0.1, pitch: -0.015 } },
  brows: { t: [0.11, 0.12, 0.4], pose: { ...inner(0.9), ...outer(1.1) } },
  brow: { t: [0.12, 0.2, 0.45], pose: { outer_brow_raiser_l: 1.3, inner_brow_raiser_l: 0.7, roll: 0.025 } },
  wide: { t: [0.09, 0.3, 0.5], pose: { ...inner(1), ...outer(1.2), ...wide(0.9), pitch: 0.05 } },
  narrow: { t: [0.16, 0.3, 0.45], pose: { ...squint(0.5), ...frown(0.7), pitch: -0.03 } },
  flash: { t: [0.18, 0.35, 0.6], pose: { ...smile(0.45), ...cheek(0.7), ...outer(0.5) } },
  ask: { t: [0.2, 0.5, 0.6], pose: { ...inner(0.9), ...outer(1.1), roll: 0.08, pitch: 0.03 } },
  breathe: { t: [0.2, 0.05, 0.45], pose: { ...inner(0.35), ...outer(0.45), jaw_drop: 0.07, pitch: 0.035 } },
} satisfies Record<string, { t: [number, number, number]; hz?: number; pose: Pose }>;
/** What a mood does as it arrives. */
const ARRIVAL: Partial<Record<Mood, Act>> = { surprised: 'wide', amused: 'laugh', delighted: 'flash', thoughtful: 'away', curious: 'brow' };

/** How much of a feeling is left once it has settled. Surprise does not last. */
const SETTLED: Partial<Record<Mood, number>> = { surprised: 0.35 };

function mirrored(pose: Pose): Pose {
  return Object.fromEntries(Object.entries(pose).map(([ch, w]) => ch === 'yaw' || ch === 'roll' ? [ch, -w]
    : [ch.replace(/_(l|r|left|right)$/, (_, side) => '_' + { l: 'r', r: 'l', left: 'right', right: 'left' }[side as 'l']), w]));
}
const MORPHS = [...new Set([...Object.values(FACES), ...Object.values(STATES), ...Object.values(ACTS).map(a => a.pose)]
  .flatMap(pose => [...Object.keys(pose), ...Object.keys(mirrored(pose))]))].filter(ch => !TURNS.includes(ch as 'yaw'));

const unit = (x: number) => Math.max(0, Math.min(1, x || 0));
function smooth(x: number) {
  const t = unit(x);
  return t * t * (3 - 2 * t);
}

/** Assumes the resting face points toward the camera. Call update() before mixer.update(). */
export function createLife(face: Face, mixer: Mixer, random = Math.random): Life {
  const between = (lo: number, hi: number) => lo + (hi - lo) * random();
  const side = () => (random() < 0.5 ? -1 : 1);
  const pose: Pose = Object.fromEntries([...MORPHS, 'eyes_closed_l', 'eyes_closed_r',
    ...['left', 'right', 'up', 'down'].flatMap(way => [`eyes_look_${way}_l`, `eyes_look_${way}_r`])].map(ch => [ch, 0]));
  mixer.setLayer('life', pose, 0); // Already smooth, and a blink has to override it at once.

  const at: Pose = {}, speed: Pose = {}, extra: Pose = {};
  for (const ch of [...MORPHS, ...TURNS]) at[ch] = speed[ch] = extra[ch] = 0;
  let mood: Mood = 'neutral', feeling = FACES.neutral, intensity = 1, felt = 0;
  let state: LifeState = 'idle';
  let time = 0, busy = 0, beat = 0;
  let nodIn = between(2, 4), shiftIn = between(1.5, 3);
  let posture = { yaw: 0, pitch: 0, roll: 0 };
  let acts: { t: readonly number[]; hz?: number; pose: Pose; strength: number; age: number }[] = [];

  function spring(ch: string, target: number, hz: number, damping: number, dt: number) {
    const w = 2 * Math.PI * hz;
    speed[ch] += (w * w * (target - at[ch]) - 2 * damping * w * speed[ch]) * dt;
    at[ch] += speed[ch] * dt;
  }

  let blink = -between(1.5, 4.5), blinked = 0; // seconds into a blink, or until the next one
  let second = false;
  function updateBlink(dt: number) {
    blink += dt;
    if (blink >= 0.18) {
      second = !second && random() < 0.12;
      blink -= second ? between(0.32, 0.45) : between(1.8, 5.4);
      blinked = time;
    }
    // The 36 ms hold guarantees a fully shut frame even at 30 Hz.
    return smooth(blink / 0.06) * smooth((0.18 - blink) / 0.084);
  }

  let gazeYaw = 0, gazePitch = 0, targetYaw = 0, targetPitch = 0;
  let glanceIn = between(0.7, 1.5);
  let away = false;
  function glance(yaw: number, pitch: number, sec: number) {
    away = Math.abs(yaw) > 0.05;
    targetYaw = yaw;
    targetPitch = pitch;
    glanceIn = sec;
  }
  function lookAway() {
    // People look up or down to find a word, and straight past you when they are only resting their eyes.
    const finding = state === 'thinking' || mood === 'thoughtful';
    glance(side() * between(0.13, 0.26), finding ? between(0.07, 0.17) : between(-0.12, 0.07), between(0.45, finding ? 1.3 : 0.9));
  }
  function updateGaze(dt: number, yaw: number, pitch: number, closed: number) {
    glanceIn -= dt;
    if (glanceIn <= 0) {
      if (!away && random() < { idle: 0.3, listening: 0.05, thinking: 0.75, speaking: 0.13 }[state]) lookAway();
      else glance(between(-0.035, 0.035), between(-0.022, 0.022), between(0.5, 1.7));
    }
    const a = 1 - Math.exp(-dt / 0.03); // A glance is over in a tenth of a second.
    gazeYaw += (targetYaw - gazeYaw) * a;
    gazePitch += (targetPitch - gazePitch) * a;
    // Counter the head's movement. In the GLB both look_left lid deltas point +X.
    const x = gazeYaw - yaw, y = gazePitch - pitch, open = 1 - closed;
    face.setGaze(x, y);
    pose.eyes_look_left_l = pose.eyes_look_left_r = open * unit(x / 0.6);
    pose.eyes_look_right_l = pose.eyes_look_right_r = open * unit(-x / 0.6);
    pose.eyes_look_up_l = pose.eyes_look_up_r = open * unit(y / 0.4);
    pose.eyes_look_down_l = pose.eyes_look_down_r = open * unit(-y / 0.4);
  }

  function act(name: Act, strength = 1) {
    if (name === 'away') return lookAway();
    if (name === 'blink') {
      if (blink < -0.2 && time - blinked > 0.7) blink = 0;
    } else if (name === 'shift') {
      const amount = unit(strength), way = posture.yaw * (random() < 0.8 ? -1 : 1) < 0 ? -1 : 1; // mostly to the other side
      posture = { yaw: way * between(0.02, 0.1) * amount, pitch: between(-0.035, 0.03) * amount, roll: between(-0.06, 0.06) * amount };
      shiftIn = between(2.5, 5.5);
    } else {
      const move: { t: readonly number[]; hz?: number; pose: Pose } = ACTS[name];
      acts.push({ ...move, pose: random() < 0.5 ? move.pose : mirrored(move.pose), strength, age: 0 });
    }
  }

  return {
    act,
    setMood(next, amount = 1) {
      const level = unit(amount);
      if (next === mood && level === intensity) return;
      intensity = level;
      if (next === mood) return;
      mood = next;
      felt = 0;
      feeling = random() < 0.5 ? FACES[next] : mirrored(FACES[next]);
      const arrival = ARRIVAL[next];
      if (arrival) act(arrival, level);
    },
    setState(next) {
      if (next === state) return;
      state = next;
      if (next === 'thinking') lookAway();
      if (next === 'listening') glance(0, 0, 1);
    },
    update(dtSec, mouth = {}) {
      if (!Number.isFinite(dtSec) || dtSec <= 0) return;
      const dt = Math.min(dtSec, 1 / 30);
      time += dt;
      felt += dt;

      // Finish an underway nod even if the speaker changes mid-gesture.
      if (state === 'listening' && (nodIn -= dt) <= 0) {
        act(random() < 0.6 ? 'nod' : 'yes', between(0.6, 1));
        nodIn = between(2.6, 5.5);
      }
      if (state !== 'speaking' && (shiftIn -= dt) <= 0) act('shift', state === 'idle' ? 1 : 0.6);

      for (const ch in extra) extra[ch] = 0;
      acts = acts.filter(move => (move.age += dt) < move.t[0] + move.t[1] + move.t[2]);
      for (const { t: [rise, hold, fall], hz, pose: way, strength, age } of acts) {
        const w = strength * smooth(age / rise) * smooth((rise + hold + fall - age) / fall) * (hz ? Math.sin(2 * Math.PI * hz * age) : 1);
        for (const ch in way) extra[ch] += w * way[ch];
      }

      // Speech owns the mouth. A smile stays on through it, but gives way to round lips and to closures.
      let use = 0;
      for (const ch in mouth) use = Math.max(use, unit(mouth[ch] * 5));
      busy += (use - busy) * (1 - Math.exp(-dt / (use > busy ? 0.05 : 0.25)));
      const round = unit(Math.max(mouth.lip_pucker_l || 0, mouth.lip_funneler_lt || 0)), shut = unit(mouth.lip_pressor_l / 0.7);
      const corners = (1 - 0.3 * busy) * (1 - 0.8 * round) * (1 - 0.35 * shut);
      const closed = updateBlink(dt);

      // Feelings peak as they arrive, then settle, and are never quite still.
      const left = SETTLED[mood] ?? 0.75;
      const strength = intensity * (left + (1 - left) * Math.exp(-felt / 1.4));
      const more = STATES[state];
      MORPHS.forEach((ch, i) => {
        const target = (feeling[ch] ?? 0) * strength * (1 + 0.09 * Math.sin(time * 1.9 + i)) + (more[ch] ?? 0);
        spring(ch, target, target > at[ch] ? 2.3 : 1.4, 0.8, dt);
        const kept = ch.startsWith('upper_lid') || ch.startsWith('lid_') ? 1 - closed
          : ch.startsWith('lip_corner') || ch.startsWith('dimpler') ? corners
          : /^(jaw|mouth|lip_|upper_lip|lower_lip)/.test(ch) ? (1 - busy) * (1 - shut) : 1;
        pose[ch] = Math.max(0, at[ch] + extra[ch]) * kept;
      });
      pose.eyes_closed_l = pose.eyes_closed_r = closed;

      beat += (unit((mouth.jaw_drop || 0) * 2) - beat) * (1 - Math.exp(-dt / 0.12)); // the head follows the syllables a little
      const drift = { yaw: 0.016 * Math.sin(time * 0.83), pitch: 0.012 * Math.sin(time * 1.52) - 0.03 * beat, roll: 0.012 * Math.sin(time * 0.67) };
      const follow = { yaw: 0.3 * targetYaw, pitch: 0.3 * targetPitch, roll: 0 }; // it also goes some of the way with the eyes
      for (const ch of TURNS) spring(ch, (feeling[ch] ?? 0) * strength + (more[ch] ?? 0) + posture[ch] + follow[ch], 1.2, 0.75, dt);
      const [yaw, pitch, roll] = TURNS.map(ch => at[ch] + extra[ch] + drift[ch]);
      face.setHead(yaw, pitch, roll);
      updateGaze(dt, yaw, pitch, closed);
    },
  };
}
