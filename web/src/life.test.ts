import { expect, test, vi } from 'vitest';
import type { Face } from './face';
import { createLife, type LifeState, type Mood } from './life';
import { visemesToGnm } from './lipsync/visemes';
import { Mixer } from './mixer';

const { readFileSync } = await vi.importActual<{ readFileSync(path: string): Uint8Array }>('node:fs');
const glb = readFileSync('public/gnm_head.glb');
const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
const names: string[] = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))).meshes[0].extras.targetNames;

const moods: Mood[] = ['neutral', 'curious', 'amused', 'surprised'];
const states: LifeState[] = ['idle', 'listening', 'thinking', 'speaking'];

function rig(seed = 42) {
  const head = [0, 0, 0], gaze = [0, 0];
  const weights: Record<string, number> = {};
  const face = {
    names,
    setHead(y: number, p: number, r: number) { head[0] = y; head[1] = p; head[2] = r; },
    setGaze(y: number, p: number) { gaze[0] = y; gaze[1] = p; },
    setWeights(w: Record<string, number>) { Object.assign(weights, w); },
  } as unknown as Face;
  const mixer = new Mixer(face);
  const life = createLife(face, mixer, () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  function step(dt = 1 / 60, level = 0) {
    life.update(dt, level);
    mixer.update(dt);
  }
  return { life, mixer, step, pose: { weights, head, gaze } };
}

test('seeded replay matches frame for frame with varied deltas and transitions', () => {
  const a = rig(), b = rig();
  for (let i = 0; i < 1200; i++) {
    for (const r of [a, b]) {
      if (i % 120 === 0) {
        r.life.setMood(moods[(i / 120) % 4], 0.8);
        r.life.setState(states[(i / 120) % 4]);
      }
      r.step(1 / (40 + i % 50), (i % 17) / 16);
    }
    expect(a.pose).toEqual(b.pose);
  }
});

test.each(moods)('%s blinks fully and releases in 150–200 ms, including double blinks', mood => {
  const { life, step, pose: { weights: w } } = rig();
  life.setMood(mood);
  let start = 0, previous = 0, doubles = 0, count = 0, peak = 0;
  for (let i = 1; i <= 180 * 60; i++) {
    step();
    if (w.eyes_closed_l > 0) {
      if (!start) start = i;
      peak = Math.max(peak, w.eyes_closed_l);
      if (w.eyes_closed_l === 1) {
        expect(w.eyes_closed_r).toBe(1);
        for (const ch in w) if (/^(eyes_look|lid_tightener|upper_lid)/.test(ch)) expect(w[ch]).toBe(0);
      }
    } else if (start) {
      expect(peak).toBe(1);
      expect((i - start) / 60).toBeGreaterThanOrEqual(0.15);
      expect((i - start) / 60).toBeLessThanOrEqual(0.2);
      const interval = (start - previous) / 60;
      if (interval < 2) {
        expect(interval).toBeGreaterThan(0.25);
        expect(interval).toBeLessThan(0.5);
        doubles++;
      } else expect(interval).toBeLessThanOrEqual(6);
      count++;
      previous = start;
      start = peak = 0;
    }
  }
  expect(count).toBeGreaterThan(30);
  expect(doubles).toBeGreaterThan(0);
  expect(doubles).toBeLessThan(count / 3);
});

test('all life channels exist in the GLB and leave jaw and lip closure to the lips layer', () => {
  const { life, mixer, step, pose: { weights } } = rig();
  for (const mood of moods) {
    life.setMood(mood);
    for (let i = 0; i < 90; i++) step();
    for (const ch in weights) {
      expect(names).toContain(ch);
      expect(ch).toMatch(/^(eyes_|.*brow_raiser_|upper_lid_raiser_|lid_tightener_|cheek_raiser_|lip_corner_puller_)/);
    }
    expect(weights).not.toHaveProperty('jaw_drop');
  }
  const lips = visemesToGnm({ PP: 1, aa: 0.5 }, {});
  mixer.setLayer('lips', lips, 0);
  life.setMood('amused');
  for (let i = 0; i < 90; i++) step();
  expect(weights.lip_corner_puller_l).toBeGreaterThan(0.2);
  life.setState('speaking');
  for (let i = 0; i < 10; i++) step();
  expect(weights.lip_corner_puller_l).toBeGreaterThan(0.2); // the smile survives speech; the seal below still holds
  expect(weights.lid_tightener_l).toBeGreaterThan(0);
  expect(weights.jaw_drop).toBe(0);
  expect(weights.lip_pressor_l).toBe(lips.lip_pressor_l);
});

test('mood strength and head tilt ease both ways and speech beats only follow speaking', () => {
  const { life, step, pose: { head, weights } } = rig();
  life.setMood('curious', 0.5);
  step();
  expect(weights.inner_brow_raiser_l).toBeGreaterThan(0);
  expect(weights.inner_brow_raiser_l).toBeLessThan(0.02);
  for (let i = 0; i < 90; i++) step();
  expect(weights.inner_brow_raiser_l).toBeCloseTo(0.155);
  expect(head[2]).toBeGreaterThan(0.04);
  life.setMood('neutral');
  step();
  expect(weights.inner_brow_raiser_l).toBeGreaterThan(0.13);
  for (let i = 0; i < 90; i++) step();
  expect(weights.inner_brow_raiser_l).toBeCloseTo(0);

  const quiet = rig(), loud = rig();
  for (let i = 0; i < 60; i++) { quiet.step(); loud.step(1 / 60, 1); }
  expect(quiet.pose.head).toEqual(loud.pose.head);
  quiet.life.setState('speaking');
  loud.life.setState('speaking');
  for (let i = 0; i < 60; i++) { quiet.step(); loud.step(1 / 60, 1); }
  expect(quiet.pose.head[1] - loud.pose.head[1]).toBeGreaterThan(0.03);
});

test('head and gaze stay bounded for ten minutes and lid directions match the eye bones', () => {
  const { life, step, pose: { head, gaze, weights: w } } = rig();
  let maxHead = 0, maxYaw = 0, maxPitch = 0, error = 0;
  for (let i = 0; i < 600 * 60; i++) {
    if (i % 480 === 0) life.setState(states[(i / 480) % 4]);
    if (i % 300 === 0) life.setMood(moods[(i / 300) % 4]);
    step(1 / 60, (i % 23) / 22);
    maxHead = Math.max(maxHead, ...head.map(Math.abs));
    maxYaw = Math.max(maxYaw, Math.abs(gaze[0]));
    maxPitch = Math.max(maxPitch, Math.abs(gaze[1]));
    const open = 1 - w.eyes_closed_l;
    for (const side of ['l', 'r']) {
      const x = w['eyes_look_left_' + side] - w['eyes_look_right_' + side];
      const y = w['eyes_look_up_' + side] - w['eyes_look_down_' + side];
      error = Math.max(error, Math.abs(x * 0.6 - gaze[0] * open), Math.abs(y * 0.4 - gaze[1] * open));
    }
  }
  expect(maxHead).toBeLessThan(0.15);
  expect(maxYaw).toBeLessThan(0.26);
  expect(maxPitch).toBeLessThan(0.2);
  expect(maxYaw).toBeGreaterThan(0.1);
  expect(error).toBeLessThan(1e-12);
});

test('bad deltas do not advance the pose and a long gap advances only one 30 Hz frame', () => {
  const a = rig(), b = rig();
  for (const r of [a, b]) {
    r.life.setState('speaking');
    r.life.setMood('curious');
    r.step();
  }
  for (const dt of [0, NaN, -1, Infinity]) {
    a.step(dt, 1);
    expect(a.pose).toEqual(b.pose);
  }
  a.step(3600, NaN);
  b.step(1 / 30);
  expect(a.pose).toEqual(b.pose);
  for (let i = 0; i < 300; i++) { a.step(); b.step(); }
  expect(a.pose).toEqual(b.pose);
});
