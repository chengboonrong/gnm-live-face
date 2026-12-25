import { expect, test } from 'vitest';
import { around, crop, overlap, SIZE, trace, type Look, type Pixels } from './landmarks';

/** A picture with one grey value per pixel. */
function picture(width: number, height: number, grey: (x: number, y: number) => number): Pixels {
  const data = new Uint8ClampedArray(4 * width * height);
  for (let i = 0; i < width * height; i++) data.fill(grey(i % width, Math.floor(i / width)), 4 * i, 4 * i + 3);
  return { data, width, height };
}

/** A dark photo whose "head" is a white patch: x 300 to 419, y 100 to 249. */
const photo = picture(600, 400, (x, y) => (x >= 300 && x < 420 && y >= 100 && y < 250 ? 255 : 0));

/** Stands in for the model: 27 x 27 points over all that is white in the crop, each with a sigma of 2 pixels of the crop. */
const patch: Look = async crop => {
  let left = SIZE, top = SIZE, right = 0, bottom = 0;
  for (let i = 0; i < SIZE * SIZE; i++) if (crop[3 * i] > 127) {
    left = Math.min(left, i % SIZE); right = Math.max(right, i % SIZE);
    top = Math.min(top, Math.floor(i / SIZE)); bottom = Math.max(bottom, Math.floor(i / SIZE));
  }
  const at = (i: number) => (i % 2 ? top + (bottom - top) * Math.floor(i / 54) / 26 : left + (right - left) * (i % 54 / 2) / 26);
  return { points: Float32Array.from({ length: 1458 }, (_, i) => at(i)), variances: new Float32Array(729).fill(4) };
};
/** Counts the looks, and may change what comes out. */
function watch(change: (out: Awaited<ReturnType<Look>>, look: number) => void = () => {}) {
  const seen = { looks: 0, look: (async crop => {
    const out = await patch(crop);
    change(out, seen.looks++);
    return out;
  }) as Look };
  return seen;
}

test('the square around a box has the middle of the box and its longer side, and the first one holds the whole photo', () => {
  const square = around({ left: 100, top: 50, width: 200, height: 100 }, 0.2);
  [[square.size, 240], [square.left, 80], [square.top, -20]].forEach(([is, want]) => expect(is).toBeCloseTo(want, 3));
  expect(around({ left: 0, top: 0, width: 384, height: 480 }, 0)).toEqual({ left: -48, top: 0, size: 480 });
});

test('two boxes overlap by what they share', () => {
  const box = { left: 10, top: 10, width: 20, height: 10 };
  expect(overlap(box, box)).toBe(1);
  expect(overlap(box, { ...box, left: 20 })).toBeCloseTo(1 / 3);
  expect(overlap(box, { ...box, left: 30, top: 20 })).toBe(0);
});

test('a crop takes whole numbers for the middles of pixels, mixes neighbours, and is black outside', () => {
  const steps = picture(500, 500, (x, y) => x % 100 + y % 100);
  const grey = (left: number, top: number, u: number, v: number) => crop(steps, { left, top, size: SIZE })[3 * (v * SIZE + u)];
  expect([grey(0, 0, 0, 0), grey(0, 0, 7, 30), grey(20, 10, 7, 30)]).toEqual([0, 37, 67]);
  expect([grey(0.25, 0, 40, 0), grey(0, 0.75, 40, 0)]).toEqual([40, 41]);
  expect([grey(0.5, 0, 40, 0), grey(0.5, 0, 41, 0)]).toEqual([40, 42]); // 40.5 and 41.5: OpenCV rounds halves to the even number
  expect([grey(-10, 0, 9, 50), grey(-10, 0, 10, 50), grey(-10.5, 0, 10, 50)]).toEqual([0, 50, 25]);
  expect([grey(60, 0, 439, 50), grey(60, 0, 440, 50)]).toEqual([149, 0]);
});

test('a crop from a large square is the mean of what it covers, not every fourth pixel', () => {
  const stripes = picture(4 * SIZE, 4 * SIZE, x => (x % 4 ? 0 : 255));
  expect(crop(stripes, { left: 0, top: 0, size: 4 * SIZE }).every(v => v === 128)).toBe(true); // means of 2 x 2: 127.5, 0, 127.5, 0
  expect(crop(stripes, { left: 2, top: 0, size: 4 * SIZE })[0]).toBe(0);
});

test('points and sigmas come out in pixels of the photo, seen from close by', async () => {
  const found = (await trace(photo, patch))!;
  const xs = found.points.filter((_, i) => i % 2 === 0), ys = found.points.filter((_, i) => i % 2 === 1);
  [[Math.min(...xs), 300], [Math.max(...xs), 419], [Math.min(...ys), 100], [Math.max(...ys), 249]]
    .forEach(([is, want]) => expect(Math.abs(is - want)).toBeLessThan(0.7));
  expect(found.sigma[0]).toBeCloseTo(2 * 1.2 * 149 / SIZE, 1); // the last square is 1.2 times as large as the head
});

test('it stops when the square stays where it is, and after three looks anyway; one more for the answer', async () => {
  const calm = watch();
  await trace(photo, calm.look);
  expect(calm.looks).toBe(3);
  const restless = watch((out, look) => { for (let i = 0; i < 1458; i += 2) out.points[i] += look % 2 ? 60 : 0; });
  await trace(photo, restless.look);
  expect(restless.looks).toBe(4);
});

test('no face: all in one place, not a number, off the photo, or too unsure', async () => {
  const none = async (change: Parameters<typeof watch>[0]) => {
    const seen = watch(change);
    expect(await trace(photo, seen.look)).toBeUndefined();
    return seen.looks;
  };
  expect(await none(out => out.points.fill(200))).toBe(1);
  expect(await none(out => { out.points[8] = NaN; })).toBe(1);
  expect(await none(out => { out.variances[8] = NaN; })).toBe(1);
  expect(await none(out => { out.points.forEach((_, i, all) => { all[i] -= 1000; }); })).toBe(1);
  expect(await none((out, look) => { if (look === 2) out.points[8] = NaN; })).toBe(3); // only in the last look
  expect(await none(out => out.variances.fill(20 ** 2))).toBe(3); // 5% of the head
  expect(await trace(photo, watch(out => out.variances.fill(8 ** 2)).look)).toBeDefined(); // 2%
});
