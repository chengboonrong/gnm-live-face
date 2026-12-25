// Finds 729 points of a head in a photo with Google's landmark model. The steps are those of the official Python code
// (vendor/gnm/gnm/prediction/predictors): look at the whole photo, then at a square around the points until that square
// stays where it is, then once more for the answer. Running the model is up to the caller: worker.ts.

/** Four bytes per pixel, as in ImageData. */
export interface Pixels { data: ArrayLike<number>; width: number; height: number }
export interface Box { left: number; top: number; width: number; height: number }
export interface Square { left: number; top: number; size: number }
/** The model: a crop of SIZE x SIZE x 3 bytes in, points in pixels of the crop and their variances out. */
export type Look = (crop: Uint8Array) => Promise<{ points: Float32Array; variances: Float32Array }>;

export const SIZE = 448;

// The official code counts in 32-bit floats, and here the last bit matters: the outermost points are the least certain
// ones, and they make the next square. One grey level in 1% of the pixels ends as 7 px at some points.
const f = Math.fround;

/** The square around a box, `more` larger. */
export function around(box: Box, more: number): Square {
  const side = Math.max(box.width, box.height), size = f(side * f(1 + more));
  const start = (at: number, long: number) => f(f(f(f(at + long / 2) - side / 2) + side / 2) - size / 2);
  return { left: start(box.left, box.width), top: start(box.top, box.height), size };
}

/** How much two boxes have in common, 0..1. */
export function overlap(a: Box, b: Box): number {
  const wide = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const high = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  const both = Math.max(wide, 0) * Math.max(high, 0);
  return both / (a.width * a.height + b.width * b.height - both);
}

/** Cuts a square out of the photo at the size of the model, to the bit as the official code does with OpenCV: whole
 *  numbers are the middles of pixels, the four nearest are mixed, and outside the photo it is black. A large square is
 *  taken from a smaller photo with two pixels per pixel of the crop, each the mean of what it covers. */
export function crop({ data, width, height }: Pixels, { left, top, size }: Square): Uint8Array {
  const out = new Uint8ClampedArray(SIZE * SIZE * 3), near = new Uint8ClampedArray(12); // these round halves to even, as OpenCV
  const scale = f(SIZE / size), by = Math.max(1, 0.5 / scale), wide = Math.round(width / by), high = Math.round(height / by);
  const step = 1 / scale / by, x0 = f(step * f(left * scale)), y0 = f(step * f(top * scale));
  const mean = (i: number, j: number, n: number) => {
    let r = 0, g = 0, b = 0;
    if (i >= 0 && j >= 0 && i < wide && j < high) {
      const x1 = i * by, x2 = Math.min(x1 + by, width), y1 = j * by, y2 = Math.min(y1 + by, height), all = (x2 - x1) * (y2 - y1);
      for (let q = Math.floor(y1); q < y2; q++) {
        const tall = (Math.min(q + 1, y2) - Math.max(q, y1)) / all;
        for (let p = Math.floor(x1), at = 4 * (q * width + p); p < x2; p++, at += 4) {
          const share = tall * (Math.min(p + 1, x2) - Math.max(p, x1));
          r += share * data[at]; g += share * data[at + 1]; b += share * data[at + 2];
        }
      }
    }
    near[n] = r; near[n + 1] = g; near[n + 2] = b;
  };
  const mix = (a: number, b: number, t: number) => f(a + t * f(b - a));
  for (let v = 0, o = 0; v < SIZE; v++) {
    const y = f(v * f(step) + y0), j = Math.floor(y);
    for (let u = 0; u < SIZE; u++) {
      const x = f(u * f(step) + x0), i = Math.floor(x);
      mean(i, j, 0); mean(i + 1, j, 3); mean(i, j + 1, 6); mean(i + 1, j + 1, 9);
      for (let c = 0; c < 3; c++) out[o++] = mix(mix(near[c], near[c + 3], x - i), mix(near[c + 6], near[c + 9], x - i), y - j);
    }
  }
  return new Uint8Array(out.buffer);
}

/** The box around the points. Undefined when they are no face: one is not a number, all are in one place, or none of
 *  them is near the photo. */
export function bounds(points: Float32Array, sigma: Float32Array, photo: Pixels): Box | undefined {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    left = Math.min(left, points[i]); right = Math.max(right, points[i]);
    top = Math.min(top, points[i + 1]); bottom = Math.max(bottom, points[i + 1]);
  }
  const box = { left, top, width: f(right - left), height: f(bottom - top) };
  const fits = box.width >= 1 && box.height >= 1 && left < photo.width && top < photo.height && right > 0 && bottom > 0;
  return fits && Number.isFinite(box.width + box.height) && !sigma.some(Number.isNaN) ? box : undefined;
}

/** It is no face when the points are less certain than this, on average, as a share of the size of the head. The official
 *  code has no such limit and finds a head in every picture. Good photos have 0.003 to 0.009, blurred, dark or half
 *  covered faces up to 0.018; upside down it starts at 0.035, and flowers, owls and landscapes at 0.08. */
const UNSURE = 0.025;

/** Points and sigmas in pixels of the photo. */
export async function trace(photo: Pixels, look: Look): Promise<{ points: Float32Array; sigma: Float32Array } | undefined> {
  const at = async (square: Square) => {
    const { points, variances } = await look(crop(photo, square)), step = f(square.size / SIZE);
    return {
      points: points.map((p, i) => f(p * step) + (i % 2 ? square.top : square.left)),
      sigma: variances.map(v => Math.sqrt(Math.max(v, 0)) * step),
    };
  };
  let square = around({ left: 0, top: 0, width: photo.width, height: photo.height }, 0), before: Box | undefined;
  for (let pass = 0; pass < 3; pass++) {
    const seen = await at(square), box = bounds(seen.points, seen.sigma, photo);
    if (!box) return undefined;
    square = around(box, 0.2);
    if (before && overlap(before, box) >= 0.95) break;
    before = box;
  }
  const last = await at(square), box = bounds(last.points, last.sigma, photo);
  const unsure = last.sigma.reduce((a, b) => a + b, 0) / last.sigma.length;
  return box && unsure < UNSURE * Math.max(box.width, box.height) ? last : undefined;
}
