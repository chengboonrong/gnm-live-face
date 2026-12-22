import { expect, test, vi } from 'vitest';
import type { Face } from './face';
import { createLife, type Act, type LifeState } from './life';
import { samplePhones } from './lipsync/phones';
import { Mixer } from './mixer';
import { MOODS } from './mood';

const { readFileSync } = await vi.importActual<{ readFileSync(path: string): Uint8Array }>('node:fs');
const glb = readFileSync('public/gnm_head.glb');
const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
const names: string[] = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))).meshes[0].extras.targetNames;

const acts: Act[] = ['nod', 'shake', 'brows', 'laugh', 'ask', 'shift', 'away', 'blink', 'breathe'];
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
  function step(dt = 1 / 60, mouth?: Record<string, number>) {
    life.update(dt, mouth);
    mixer.update(dt);
  }
  return { life, mixer, step, pose: { weights, head, gaze } };
}

test('seeded replay matches frame for frame with varied deltas and transitions', () => {
  const a = rig(), b = rig();
  for (let i = 0; i < 1200; i++) {
    for (const r of [a, b]) {
      if (i % 120 === 0) {
        r.life.setMood(MOODS[(i / 120) % MOODS.length], 0.8);
        r.life.setState(states[(i / 120) % 4]);
      }
      if (i % 50 === 0) r.life.act(acts[(i / 50) % acts.length], 0.7);
      r.step(1 / (40 + i % 50), { jaw_drop: (i % 17) / 32 });
    }
    expect(a.pose).toEqual(b.pose);
  }
});

test.each(MOODS)('%s blinks fully and releases in 150–200 ms, including double blinks', mood => {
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
      if (interval < 1.5) {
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

test('every channel exists in the GLB, and speech owns the mouth while there is any', () => {
  const { life, step, pose: { weights } } = rig();
  life.setMood('delighted');
  life.setState('speaking');
  for (let i = 0; i < 60; i++) step();
  for (const ch in weights) expect(names).toContain(ch);
  expect(weights.jaw_drop).toBeGreaterThan(0.05); // silent, a delighted face opens its mouth
  const smile = weights.lip_corner_puller_l;
  expect(smile).toBeGreaterThan(0.6);

  const say = (p: string) => {
    const mouth = samplePhones([{ p, t0: 0, t1: 1, amp: 1 }], 0.5, {});
    for (let i = 0; i < 30; i++) step(1 / 60, mouth);
    return weights; // of life alone: the lips are not in this mixer
  };
  expect(say('AA').jaw_drop).toBeLessThan(0.01);
  expect(weights.lower_lip_depressor_l).toBeLessThan(0.01);
  expect(weights.lip_corner_puller_l).toBeGreaterThan(0.4); // the smile stays on
  expect(say('UW').lip_corner_puller_l).toBeLessThan(0.25); // but not across round lips
  expect(say('M').lip_corner_puller_l).toBeLessThan(0.55);
});

test('a feeling arrives within half a second, turns the head, and leaves again', () => {
  const { life, step, pose: { head, weights } } = rig();
  const brow = () => Math.max(weights.outer_brow_raiser_l, weights.outer_brow_raiser_r); // either side: it is mirrored at random
  for (let i = 0; i < 60; i++) step();
  const rest = brow();
  life.setState('speaking'); // no shifts of posture of its own
  life.setMood('curious');
  step();
  expect(brow()).toBeLessThan(rest + 0.2);
  for (let i = 0; i < 30; i++) step();
  expect(brow()).toBeGreaterThan(rest + 0.8);
  for (let i = 0; i < 30; i++) step();
  expect(Math.abs(head[2])).toBeGreaterThan(0.06);
  life.setMood('neutral');
  for (let i = 0; i < 90; i++) step();
  expect(brow()).toBeCloseTo(rest, 1);
});

test('a nod goes down and comes back up, on time', () => {
  const still = rig(), nods = rig();
  for (const r of [still, nods]) { r.life.setState('speaking'); r.step(); }
  nods.life.act('nod');
  const down = Array.from({ length: 40 }, () => {
    still.step(); nods.step();
    return still.pose.head[1] - nods.pose.head[1];
  });
  expect(Math.max(...down)).toBeGreaterThan(0.07);
  expect(Math.abs(down.indexOf(Math.max(...down)) / 60 - 0.13)).toBeLessThan(0.04);
  expect(down.at(-1)).toBeCloseTo(0);
});

test('head and gaze stay bounded for ten minutes and lid directions match the eye bones', () => {
  const { life, step, pose: { head, gaze, weights: w } } = rig();
  let maxHead = 0, maxYaw = 0, maxPitch = 0, error = 0;
  for (let i = 0; i < 600 * 60; i++) {
    if (i % 480 === 0) life.setState(states[(i / 480) % 4]);
    if (i % 300 === 0) life.setMood(MOODS[(i / 300) % MOODS.length]);
    if (i % 40 === 0) life.act(acts[(i / 40) % acts.length]);
    step(1 / 60, { jaw_drop: (i % 23) / 44 });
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
  expect(maxHead).toBeLessThan(0.4);
  expect(maxYaw).toBeLessThan(0.6); // as far as the eyes and lids go
  expect(maxPitch).toBeLessThan(0.4);
  expect(maxYaw).toBeGreaterThan(0.15);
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
    a.step(dt, { jaw_drop: 1 });
    expect(a.pose).toEqual(b.pose);
  }
  a.step(3600, { jaw_drop: NaN });
  b.step(1 / 30);
  expect(a.pose).toEqual(b.pose);
  for (let i = 0; i < 300; i++) { a.step(); b.step(); }
  expect(a.pose).toEqual(b.pose);
});
