import { expect, test } from 'vitest';
import { PHONE_CHANNELS, samplePhones, type Phone } from './phones';

const line = (...list: [string, number, number][]): Phone[] => list.map(([p, t0, t1]) => ({ p, t0, t1, amp: 1 }));
// "mama fee" with sounds as short as real speech has them
const word = line(['M', 0.5, 0.55], ['AA', 0.55, 0.62], ['M', 0.62, 0.66], ['AA', 0.66, 0.74], ['F', 0.74, 0.8], ['IY', 0.8, 0.95]);
const at = (t: number) => samplePhones(word, t, {});

test('closures always close, even between open vowels', () => {
  for (const t of [0.5, 0.53, 0.55, 0.62, 0.64, 0.66]) {
    expect(at(t).jaw_drop).toBeCloseTo(0, 6);
    expect(at(t).lip_pressor_l).toBeCloseTo(0.7, 6);
  }
  expect(at(0.77).lip_suck_lb).toBeCloseTo(0.8, 6);
});

test('the mouth opens for the vowel between them and rests in silence', () => {
  expect(at(0.7).jaw_drop).toBeGreaterThan(0.25);
  for (const ch of PHONE_CHANNELS) for (const t of [0, 1.4]) expect(at(t)[ch]).toBeLessThan(0.01);
});

test('a sound that opens lets go before it ends, and a diphthong slides', () => {
  const [p, ay] = line(['P', 0.5, 0.62], ['AY', 0.62, 0.9]);
  const pie = [{ ...p, open: 0.55 }, ay];
  expect(samplePhones(pie, 0.54, {}).lip_pressor_l).toBeCloseTo(0.7, 6);
  expect(samplePhones(pie, 0.61, {}).lip_pressor_l).toBeLessThan(0.1);
  expect(samplePhones(pie, 0.68, {}).jaw_drop).toBeGreaterThan(samplePhones(pie, 0.88, {}).jaw_drop + 0.2);
  expect(samplePhones(pie, 0.88, {}).lip_corner_puller_l).toBeGreaterThan(0.2);
});

test('rounding starts before the sound does', () => {
  const two = line(['T', 0.5, 0.55], ['UW', 0.55, 0.7]);
  expect(samplePhones(two, 0.52, {}).lip_pucker_l).toBeGreaterThan(0.3);
});

test('motion is continuous at 60 fps', () => {
  let last = { ...at(0) };
  for (let f = 1; f < 90; f++) {
    const now = { ...at(f / 60) };
    for (const ch of PHONE_CHANNELS) expect(Math.abs(now[ch] - last[ch])).toBeLessThan(0.4);
    last = now;
  }
});

test('an unknown phone is an error', () => {
  expect(() => samplePhones(line(['??', 0, 1]), 0.5, {})).toThrow(/\?\?/);
});
