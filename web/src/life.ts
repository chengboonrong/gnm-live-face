import type { Face } from './face';
import type { Mixer } from './mixer';

export type Mood = 'neutral' | 'curious' | 'amused' | 'surprised';
export type LifeState = 'idle' | 'listening' | 'thinking' | 'speaking';
export interface Life {
  setMood(mood: Mood, intensity?: number): void;
  setState(state: LifeState): void;
  update(dtSec: number, speechLevel?: number): void;
}

const unit = (x: number) => Math.max(0, Math.min(1, x || 0));
function smooth(x: number) {
  const t = unit(x);
  return t * t * (3 - 2 * t);
}

/** Assumes the resting face points toward the camera. Call before mixer.update(). */
export function createLife(face: Face, mixer: Mixer, random = Math.random): Life {
  const between = (lo: number, hi: number) => lo + (hi - lo) * random();
  const pose = {
    inner_brow_raiser_l: 0, inner_brow_raiser_r: 0,
    outer_brow_raiser_l: 0, outer_brow_raiser_r: 0,
    upper_lid_raiser_l: 0, upper_lid_raiser_r: 0,
    lid_tightener_l: 0, lid_tightener_r: 0,
    cheek_raiser_l: 0, cheek_raiser_r: 0,
    lip_corner_puller_l: 0, lip_corner_puller_r: 0,
    eyes_closed_l: 0, eyes_closed_r: 0,
    eyes_look_left_l: 0, eyes_look_left_r: 0,
    eyes_look_right_l: 0, eyes_look_right_r: 0,
    eyes_look_up_l: 0, eyes_look_up_r: 0,
    eyes_look_down_l: 0, eyes_look_down_r: 0,
  };
  // Ease before mixing so a blink can fully override even a changing expression.
  mixer.setLayer('life', pose, 0);
  let mood: Mood = 'neutral';
  let intensity = 1;
  let state: LifeState = 'idle';
  let curious = 0, amused = 0, surprised = 0, listening = 0, thinking = 0;
  let time = 0, energy = 0, beat = 0;
  let nod = -between(2, 4);
  let blink = -between(2.1, 5.9);
  let second = false;

  function updateBlink(dt: number) {
    blink += dt;
    if (blink >= 0.18) {
      second = !second && random() < 0.12;
      blink -= second ? between(0.32, 0.45) : between(2.1, 5.9);
    }
    // The 36 ms hold guarantees a fully shut frame even at 30 Hz.
    return smooth(blink / 0.06) * smooth((0.18 - blink) / 0.084);
  }

  let gazeYaw = 0, gazePitch = 0, targetYaw = 0, targetPitch = 0;
  let shiftIn = between(0.7, 1.5);
  let away = false;
  function updateGaze(dt: number, yaw: number, pitch: number) {
    shiftIn -= dt;
    if (shiftIn <= 0) {
      away = !away && random() < (state === 'listening' ? 0.04 : state === 'thinking' ? 0.38 : 0.16);
      if (away) {
        targetYaw = (random() < 0.5 ? -1 : 1) * between(0.10, 0.19);
        targetPitch = between(-0.09, 0.08);
        shiftIn = between(0.42, 0.85);
      } else {
        targetYaw = between(-0.033, 0.033);
        targetPitch = between(-0.021, 0.021);
        shiftIn = between(0.8, 1.9) + listening * 0.6;
      }
    }
    const a = 1 - Math.exp(-dt / 0.055);
    gazeYaw += (targetYaw * (1 - 0.5 * listening) - gazeYaw) * a;
    gazePitch += (targetPitch * (1 - 0.5 * listening) - gazePitch) * a;
    // Counter the head drift. In the GLB both look_left lid deltas point +X.
    const x = gazeYaw - yaw, y = gazePitch - pitch;
    face.setGaze(x, y);
    const open = 1 - pose.eyes_closed_l;
    pose.eyes_look_left_l = pose.eyes_look_left_r = open * unit(x / 0.6);
    pose.eyes_look_right_l = pose.eyes_look_right_r = open * unit(-x / 0.6);
    pose.eyes_look_up_l = pose.eyes_look_up_r = open * unit(y / 0.4);
    pose.eyes_look_down_l = pose.eyes_look_down_r = open * unit(-y / 0.4);
  }

  return {
    setMood(next, amount = 1) {
      mood = next;
      intensity = unit(amount);
    },
    setState(next) { state = next; },
    update(dtSec, speechLevel = 0) {
      if (!Number.isFinite(dtSec) || dtSec <= 0) return;
      const dt = Math.min(dtSec, 1 / 30);
      time += dt;
      const a = 1 - Math.exp(-dt / 0.26);
      curious += ((mood === 'curious' ? intensity : 0) - curious) * a;
      amused += ((mood === 'amused' ? intensity : 0) - amused) * a;
      surprised += ((mood === 'surprised' ? intensity : 0) - surprised) * a;
      listening += (Number(state === 'listening') - listening) * a;
      thinking += (Number(state === 'thinking') - thinking) * a;

      const closed = updateBlink(dt);
      pose.eyes_closed_l = pose.eyes_closed_r = closed;
      pose.upper_lid_raiser_l = pose.upper_lid_raiser_r = (1 - closed) * (0.75 * surprised + 0.09 * curious);
      pose.lid_tightener_l = pose.lid_tightener_r = (1 - closed) * (0.29 * amused + 0.1 * thinking);
      const brow = 0.85 * surprised + 0.1 * listening;
      pose.inner_brow_raiser_l = pose.inner_brow_raiser_r = brow + 0.31 * curious;
      pose.outer_brow_raiser_l = brow + 0.47 * curious;
      pose.outer_brow_raiser_r = brow + 0.26 * curious;
      // Measured on the mesh: p/b/m still seal with this much smile on top.
      pose.lip_corner_puller_l = pose.lip_corner_puller_r = 0.45 * amused;
      pose.cheek_raiser_l = pose.cheek_raiser_r = 0.32 * amused;

      // Finish an underway nod even if the speaker changes mid-gesture.
      if (state === 'listening' || nod >= 0) nod += dt;
      if (nod >= 0.92) nod = -between(3.2, 7);
      const dip = smooth(nod / 0.36) * smooth((0.92 - nod) / 0.56);
      const level = state === 'speaking' ? unit(speechLevel) : 0;
      energy += (level - energy) * (1 - Math.exp(-dt / 0.08));
      beat += (energy - beat) * (1 - Math.exp(-dt / 0.13));

      const yaw = 0.022 * Math.sin(time * 0.83) + 0.038 * thinking;
      const pitch = 0.015 * Math.sin(time * 1.52) + 0.022 * curious + 0.031 * surprised
        - 0.018 * listening - 0.064 * dip - 0.043 * beat;
      const roll = 0.012 * Math.sin(time * 0.67) + 0.088 * curious - 0.032 * thinking;
      face.setHead(yaw, pitch, roll);
      updateGaze(dt, yaw, pitch);
    },
  };
}
