import { expect, test } from 'vitest';
import type { Face } from './face';
import { Mixer } from './mixer';

function fakeFace() {
  const w: Record<string, number> = {};
  const face = {
    names: ['jaw_drop', 'brow_lowerer_l'],
    setWeights(x: Record<string, number>) {
      for (const k in x) w[k] = Math.min(1, Math.max(0, x[k]));
    },
  } as unknown as Face;
  return { face, w };
}

test('layers smooth toward their targets, sum, and clamp', () => {
  const { face, w } = fakeFace();
  const mixer = new Mixer(face);
  const lips = { jaw_drop: 1 };
  mixer.setLayer('lips', lips, 0.03);
  mixer.update(0.03);
  expect(w.jaw_drop).toBeCloseTo(1 - Math.exp(-1), 5); // one time constant
  for (let i = 0; i < 20; i++) mixer.update(1 / 60);
  expect(w.jaw_drop).toBeGreaterThan(0.99);

  lips.jaw_drop = 0; // caller mutates its target in place
  for (let i = 0; i < 30; i++) mixer.update(1 / 60);
  expect(w.jaw_drop).toBeLessThan(0.01);

  mixer.setLayer('a', { brow_lowerer_l: 0.7 }, 0);
  mixer.setLayer('b', { brow_lowerer_l: 0.7 }, 0);
  mixer.update(1 / 60);
  expect(w.brow_lowerer_l).toBe(1);
});

test('unknown channels and bad dt are rejected or harmless', () => {
  const { face, w } = fakeFace();
  const mixer = new Mixer(face);
  expect(() => mixer.setLayer('x', { jaw_drop: 0.5, nope: 1 }, 0.1)).toThrow(/nope/);
  mixer.update(1);
  expect(w.jaw_drop).toBeUndefined(); // a rejected layer leaves no channels behind
  mixer.setLayer('lips', { jaw_drop: 1 }, 0.03);
  mixer.update(-5);
  mixer.update(NaN);
  const lips = { jaw_drop: NaN };
  mixer.setLayer('lips', lips, 0.03);
  mixer.update(1 / 60);
  lips.jaw_drop = 1;
  mixer.update(1);
  expect(Number.isFinite(w.jaw_drop)).toBe(true);
});
