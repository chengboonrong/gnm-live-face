// From the points found in photos of a person to the head that looks most like them, and for every photo the pose
// and what the face was doing. Plain least squares: everything that may move is moved at once, a few times over,
// each time as if the camera were linear. The head may be any mixture of the ways in which people differ
// (tools/bake_photo.py).
import type { Catalog } from '../shape';
import points from './points.json' with { type: 'json' };

export interface View { points: ArrayLike<number>; sigma: ArrayLike<number>; width: number; height: number }
export interface Solved {
  person: number[];                // how far from the average head along each direction in person.bin, in standard deviations
  views: {
    /** Head to camera: X_cam = R * X_head + t. Camera: x right, y down, z forward, metres; pixel = focal * X / Z + width / 2 (height / 2). */
    rotation: number[];            // 9 numbers, row by row
    translation: number[];         // 3
    focal: number;                 // pixels
    expression: Record<string, number>; // morph name -> 0..1, what the face was doing in the photo
    rms: number;                   // pixels, over the points that were used
  }[];
}
export type FitData = ReturnType<typeof readFitData>;

// What everything counts. Chosen on made-up people whose heads are known, and on the sample pictures. None of it
// is delicate: half or twice as much moved the average result by a tenth of a millimetre at most.
const WORTH = 0.15;     // of a point: neighbours err together, so all of them are worth less than their number
const MISFIT = 0.0006;  // metres: no mixture of the directions comes nearer to a real head
const STRAY = 3;        // sigmas from where on a point is believed less and less
const AWAY = 0.5;       // metres from the camera, as for selfies and webcams
const SPREAD = { away: 0.5, neck: 0.25, doing: 0.3, head: 1.2 }; // how far from what is likely: e to the power of this, radians, weight, standard deviations of real heads
const STILL = 1.5;      // a face rather does nothing than a little of everything
const CENTRE = [0, 0.27, 0.07]; // the head turns around its middle here: so turns and shifts do not get mixed up

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const cross = (a: ArrayLike<number>, b: ArrayLike<number>) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: number[]) => { const long = Math.hypot(...a); return a.map(x => x / long); };
/** Of 3 x 3 numbers, row by row. */
const times = (a: number[], b: number[]) => a.map((_, i) => { const c = i % 3, r = i - c; return a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6]; });
/** A turn around v, by its length in radians. */
function turning(v: ArrayLike<number>) {
  const [x, y, z] = [v[0], v[1], v[2]], a = Math.hypot(x, y, z) || 1e-9, s = Math.sin(a) / a, c = (1 - Math.cos(a)) / (a * a);
  return [1 - c * (y * y + z * z), c * x * y - s * z, c * x * z + s * y, c * x * y + s * z, 1 - c * (x * x + z * z), c * y * z - s * x, c * x * z - s * y, c * y * z + s * x, 1 - c * (x * x + y * y)];
}
/** `from`, moved along each of `ways` by its amount. */
function moved(from: Float64Array, ways: readonly ArrayLike<number>[], by: ArrayLike<number>) {
  const out = from.slice();
  ways.forEach((way, j) => { const w = by[j]; if (w) for (let i = 0; i < out.length; i++) out[i] += w * way[i]; });
  return out;
}

/** What the solver needs of the head: where the points on its skin are, and how people and morphs move them. `shift` is how far
 *  from there whoever finds the points puts them on the average head: x y z for each of the 729, in units of `scale`. */
export function readFitData(glb: ArrayBuffer, { vertices, scale }: Pick<Catalog, 'vertices' | 'scale'>, person: ArrayBuffer, shift?: ArrayLike<number>) {
  const length = new DataView(glb).getUint32(12, true), file = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, length)));
  const view = (i: number, type: number, count: number): Uint8Array | Uint16Array | Float32Array =>
    new (type === 5121 ? Uint8Array : type === 5123 ? Uint16Array : Float32Array)(glb, 28 + length + (file.bufferViews[i].byteOffset ?? 0), count);
  const read = (i: number) => {
    const { count, type, componentType, bufferView, sparse } = file.accessors[i], width = type === 'VEC4' ? 4 : 3;
    if (bufferView !== undefined) return view(bufferView, componentType, count * width);
    const all = new Float32Array(count * width); // a morph only lists what it moves
    if (sparse) {
      const which = view(sparse.indices.bufferView, sparse.indices.componentType, sparse.count), by = view(sparse.values.bufferView, 5126, sparse.count * width);
      for (let k = 0; k < by.length; k++) all[width * which[k / width | 0] + k % width] = by[k];
    }
    return all;
  };
  const [skin] = file.meshes[0].primitives, position = read(skin.attributes.POSITION), joints = read(skin.attributes.JOINTS_0), weights = read(skin.attributes.WEIGHTS_0);
  const count = position.length / 3, neck = new Float64Array(count); // how much of a vertex stays behind with the neck when the head turns on it
  for (let i = 0; i < weights.length; i++) if (joints[i] === 0) neck[i / 4 | 0] += weights[i];

  // Eyeballs, teeth and tongue are left out: the model is two to four times further off with them than it says.
  const used = points.rows.map((_, k) => k).filter(k => points.rows[k] < count), rows = used.map(k => points.rows[k]);
  const here = (all: ArrayLike<number>) => Float64Array.from({ length: 3 * rows.length }, (_, i) => all[3 * rows[i / 3 | 0] + i % 3]);
  const names = file.meshes[0].extras.targetNames as string[], morphs = names.map((_, j) => j).filter(j => !/^(eyes_look|tongue)/.test(names[j]));
  const people = Array.from({ length: person.byteLength / (6 * vertices) }, (_, i) => here(new Int16Array(person, 6 * vertices * i, 3 * vertices)).map(x => x * scale));
  const [average, ...modes] = people, rest = here(position); // the average, then the directions
  return {
    used, neck: Float64Array.from(rows, v => neck[v]), names: morphs.map(j => names[j]), doing: morphs.map(j => here(read(skin.targets[j].POSITION))),
    average: average.map((x, i) => rest[i] + x + (shift ? shift[3 * used[i / 3 | 0] + i % 3] * scale : 0)), modes,
    joint: [0, 1, 2].map(c => file.nodes[0].translation[c] + file.nodes[1].translation[c] as number), // where the head turns on the neck
  };
}

/** The x between low and high that makes x'Hx / 2 - g'x least. Of H only the lower half is looked at, row i from start[i] on:
 *  before that it is 0, which saves most of the work with many photos. What wants to go past an end is held there. */
function solve(h: Float64Array, g: Float64Array, start: Int32Array, low: Float64Array, high: Float64Array) {
  const n = g.length, held = new Int8Array(n); // -1 at its low end, 1 at its high one
  let x = g;
  for (let round = 0, same = false; round < 12 && !same; round++) {
    // What is held becomes an equation of its own, and moves to the right side of the others.
    const l = h.slice(), end = (i: number) => (held[i] < 0 ? low[i] : high[i]);
    x = g.slice();
    for (let i = 0; i < n; i++) for (let j = start[i]; j <= i; j++) if (held[i] || held[j]) {
      if (!held[i]) x[i] -= h[i * n + j] * end(j); else if (!held[j]) x[j] -= h[i * n + j] * end(i);
      l[i * n + j] = +(i === j);
    }
    held.forEach((is, i) => { if (is) x[i] = end(i); });
    for (let i = 0; i < n; i++) { // Cholesky, and on the way down the first half of solving
      for (let j = start[i]; j <= i; j++) {
        let s = l[i * n + j];
        for (let k = Math.max(start[i], start[j]); k < j; k++) s -= l[i * n + k] * l[j * n + k];
        l[i * n + j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / l[j * n + j];
      }
      for (let k = start[i]; k < i; k++) x[i] -= l[i * n + k] * x[k];
      x[i] /= l[i * n + i];
    }
    for (let i = n - 1; i >= 0; i--) { x[i] /= l[i * n + i]; for (let k = start[i]; k < i; k++) x[k] -= l[i * n + k] * x[i]; }
    // Hold what has gone too far, and let go of what wants back.
    const pull = g.slice();
    for (let i = 0; i < n; i++) for (let j = start[i]; j <= i; j++) { pull[i] -= h[i * n + j] * x[j]; if (j < i) pull[j] -= h[i * n + j] * x[i]; }
    same = true;
    held.forEach((is, i) => {
      const next = is ? (pull[i] * is > 0 ? is : 0) : x[i] < low[i] ? -1 : x[i] > high[i] ? 1 : 0;
      if (next !== is) { held[i] = next; same = false; }
    });
  }
  return x.map((v, i) => Math.min(high[i], Math.max(low[i], v)));
}

/** One photo. `size` is the log of pixels per metre in the middle of the head, `near` that of 1 / its distance, `shift` metres across the picture. */
interface State { turn: number[]; shift: number[]; size: number; near: number; neck: number[]; doing: Float64Array }
const FACE = 10; // of these numbers come before `doing`

/** A first pose, as if there were no perspective: how the average head has to be turned, shifted and sized. */
function firstPose({ used, neck, average, doing }: FitData, { points: found, sigma, width, height }: View): State {
  const h = new Float64Array(16), g = [new Float64Array(4), new Float64Array(4)], wide = new Float64Array(4).fill(Infinity);
  used.forEach((at, k) => {
    const p = [0, 1, 2].map(c => average[3 * k + c] - CENTRE[c]).concat(1), w = (1 - neck[k]) / (1 + sigma[at] ** 2);
    for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) h[4 * i + j] += w * p[i] * p[j]; for (let c = 0; c < 2; c++) g[c][i] += w * p[i] * found[2 * at + c]; }
  });
  const [a, b] = g.map(r => [...solve(h, r, new Int32Array(4), wide.map(x => -x), wide)]), size = Math.sqrt(Math.hypot(a[0], a[1], a[2]) * Math.hypot(b[0], b[1], b[2]));
  // Two directions of one length: their sum and difference are at right angles, whatever is wrong with them.
  const x = unit(a.slice(0, 3)), y = unit(b.slice(0, 3)), sum = unit(x.map((e, c) => e + y[c])), rest = unit(x.map((e, c) => e - y[c]));
  const right = unit(sum.map((e, c) => e + rest[c])), down = unit(sum.map((e, c) => e - rest[c]));
  return { turn: [...right, ...down, ...cross(right, down)], shift: [(a[3] - width / 2) / size, (b[3] - height / 2) / size], size: Math.log(size), near: -Math.log(AWAY), neck: [0, 0, 0], doing: new Float64Array(doing.length) };
}

/** Moves everything at once a step closer to the points: pose, camera, neck and face of every photo, and how far (`gone`) the head has
 *  moved from `body` along each of `ways`. Gives what was left over in each photo before, in pixels. */
function step({ used, neck, joint, doing }: FitData, views: readonly View[], states: State[], body: Float64Array, ways: Float64Array[], gone: Float64Array) {
  const own = FACE + doing.length, shared = views.length * own, size = shared + ways.length, head = moved(body, ways, gone);
  const h = new Float64Array(size * size), g = new Float64Array(size), start = new Int32Array(size);
  const low = new Float64Array(size).fill(-Infinity), high = new Float64Array(size).fill(Infinity);
  const likely = (i: number, now: number, spread: number) => { h[i * size + i] += 1 / spread ** 2; g[i] -= now / spread ** 2; };
  const rms = views.map(({ points: found, sigma, width, height }, v) => {
    const s = states[v], first = v * own, r = s.turn, both = times(r, turning(s.neck)), bent = both.map((x, c) => x - r[c]);
    const p = moved(head, doing, s.doing), zoom = Math.exp(s.size), near = Math.exp(s.near);
    const du = new Float64Array(own + ways.length), dv = new Float64Array(du.length), place = Int32Array.from(du, (_, c) => (c < own ? first : shared - own) + c);
    let sum = 0;
    used.forEach((at, k) => {
      // Where the camera sees the point: turned around the middle of the head, and on the neck around the joint.
      const i = 3 * k, b = neck[k], x = p[i] - CENTRE[0], y = p[i + 1] - CENTRE[1], z = p[i + 2] - CENTRE[2], jx = p[i] - joint[0], jy = p[i + 1] - joint[1], jz = p[i + 2] - joint[2];
      const seen = (c: number) => r[c] * x + r[c + 1] * y + r[c + 2] * z + b * (bent[c] * jx + bent[c + 1] * jy + bent[c + 2] * jz), X = seen(0), Y = seen(3), Z = seen(6);
      const close = 1 / Math.max(0.2, 1 + near * Z), scale = zoom * close, a = scale * (X + s.shift[0]), e = scale * (Y + s.shift[1]), az = -a * near * close, ez = -e * near * close;
      const eu = found[2 * at] - width / 2 - a, ev = found[2 * at + 1] - height / 2 - e, off = eu * eu + ev * ev, sigma2 = sigma[at] ** 2 + (MISFIT * zoom) ** 2;
      const w = WORTH / sigma2 / (1 + off / sigma2 / STRAY ** 2) ** 2;
      sum += off;
      // How each number moves it in the picture.
      const move = (c: number, x: number, y: number, z: number) => { du[c] = scale * x + az * z; dv[c] = scale * y + ez * z; };
      move(0, 0, -Z, Y); move(1, Z, 0, -X); move(2, -Y, X, 0); move(3, 1, 0, 0); move(4, 0, 1, 0);
      du[5] = a; dv[5] = e; du[6] = az * Z; dv[6] = ez * Z;
      if (b) {
        const arm = [0, 3, 6].map(c => both[c] * jx + both[c + 1] * jy + both[c + 2] * jz);
        for (let c = 0; c < 3; c++) { const d = cross([r[c], r[c + 3], r[c + 6]], arm); move(7 + c, b * d[0], b * d[1], b * d[2]); }
      } else for (let c = 7; c < 10; c++) du[c] = dv[c] = 0;
      const m = b ? r.map((x, c) => x + b * bent[c]) : r, ux = scale * m[0] + az * m[6], uy = scale * m[1] + az * m[7], uz = scale * m[2] + az * m[8];
      const vx = scale * m[3] + ez * m[6], vy = scale * m[4] + ez * m[7], vz = scale * m[5] + ez * m[8];
      for (let c = FACE; c < du.length; c++) {
        const d = c < own ? doing[c - FACE] : ways[c - own];
        du[c] = ux * d[i] + uy * d[i + 1] + uz * d[i + 2]; dv[c] = vx * d[i] + vy * d[i + 1] + vz * d[i + 2];
      }
      for (let c = 0; c < du.length; c++) {
        const wu = w * du[c], wv = w * dv[c], line = place[c] * size;
        if (!wu && !wv) continue;
        g[place[c]] += wu * eu + wv * ev;
        for (let e = 0; e <= c; e++) h[line + place[e]] += wu * du[e] + wv * dv[e];
      }
    });
    start.fill(first, first, first + own);
    likely(first + 6, s.near + Math.log(AWAY), SPREAD.away);
    s.neck.forEach((x, c) => likely(first + 7 + c, x, SPREAD.neck));
    s.doing.forEach((x, j) => { const i = first + FACE + j; likely(i, x, SPREAD.doing); g[i] -= STILL; low[i] = -x; high[i] = 1 - x; });
    return Math.sqrt(sum / used.length);
  });
  gone.forEach((x, j) => likely(shared + j, x, SPREAD.head));

  const by = solve(h, g, start, low, high), most = (x: number) => Math.max(-0.5, Math.min(0.5, x));
  states.forEach((s, v) => {
    const d = by.subarray(v * own, (v + 1) * own);
    s.turn = times(turning(d), s.turn);
    s.shift = s.shift.map((x, c) => x + d[3 + c]); s.size += most(d[5]); s.near += most(d[6]);
    s.neck = s.neck.map((x, c) => x + d[7 + c]); s.doing = s.doing.map((x, j) => x + d[FACE + j]);
  });
  gone.forEach((x, j) => { gone[j] = x + by[shared + j]; });
  return rms;
}

/** One or more photos of the same person. */
export function fit(data: FitData, views: readonly View[]): Solved {
  const { names, average, modes } = data, states = views.map(view => firstPose(data, view)), person = new Float64Array(modes.length);
  let rms: number[] = [];
  for (let i = 0; i < 8; i++) rms = step(data, views, states, average, modes, person);
  return {
    person: [...person],
    views: states.map(({ turn, shift, size, near, doing }, v) => ({
      rotation: turn,
      translation: [...shift, Math.exp(-near)].map((x, c) => x - dot(CENTRE, turn.slice(3 * c, 3 * c + 3))),
      focal: Math.exp(size - near),
      expression: Object.fromEntries(names.map((name, j) => [name, doing[j]])),
      rms: rms[v],
    })),
  };
}
