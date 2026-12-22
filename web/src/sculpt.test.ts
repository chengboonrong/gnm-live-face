import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { readFace } from './face.fixture';
import { createGrip, createPicker, solve, type Pull } from './sculpt';
import type { Offsets } from './shape';

const pull = (x: number, y: number, price = 0.2 * Math.hypot(x, y), more: Partial<Pull> = {}): Pull => ({ x, y, price, low: -1, high: 1, rank: 0, ...more });
/** Where the point ends up. */
const ends = (pulls: Pull[], by: number[]) => [by.reduce((s, w, i) => s + w * pulls[i].x, 0), by.reduce((s, w, i) => s + w * pulls[i].y, 0)];
const STEP = 10;

describe('solve', () => {
  test('the held point follows the pointer', () => {
    const pulls = [pull(20, 3), pull(-4, 25), pull(10, 10)];
    for (const [x, y] of [[8, -5], [-12, 9], [1, 0], [15, 18]]) {
      const [right, up] = ends(pulls, solve(pulls, x, y, STEP));
      expect(Math.hypot(right - x, up - y)).toBeLessThan(0.5);
    }
    expect(solve(pulls, 0, 0, STEP)).toEqual([0, 0, 0]);
  });

  test('uses the cheap slider, and another only when that one is at its end', () => {
    const pulls = [pull(0, 20), pull(0, 20, 12)];
    const [cheap, dear] = solve(pulls, 0, 12, STEP);
    expect(cheap).toBeGreaterThan(0.5);
    expect(Math.abs(dear)).toBeLessThan(0.05);
    const far = solve(pulls, 0, 32, STEP);
    expect(far[0]).toBe(1);
    expect(Math.abs(ends(pulls, far)[1] - 32)).toBeLessThan(1);
    for (const w of solve(pulls, 0, 500, STEP)) { // to the end, and never beyond
      expect(w).toBeGreaterThan(0.99);
      expect(w).toBeLessThanOrEqual(1);
    }
    expect(solve([pull(0, 20, 4, { low: -1.4, high: 0.6 })], 0, 500, STEP)[0]).toBeCloseTo(0.6, 2); // it stood at 0.4
  });

  test('leaves alone what cannot follow', () => {
    expect(solve([pull(0, 20), pull(1, 25)], 15, 0, STEP)).toEqual([0, 0]);
    // The half that can be followed is, as if the rest had not been asked for.
    const [up] = solve([pull(0, 20)], 12, 12, STEP);
    expect(up * 20).toBeCloseTo(12, 0);
  });

  test('a slider of the next rank helps only where the first cannot follow', () => {
    const pulls = [pull(0, 20), pull(18, 2, 3.6, { rank: 1 })];
    expect(solve(pulls, 1, 14, STEP)[1]).toBe(0);
    const aside = solve(pulls, 14, 0, STEP);
    expect(aside[0]).toBe(0);
    expect(aside[1]).toBeCloseTo(14 / 18, 1);
  });

  test('never jumps: a pixel of the pointer is a small step for the face', () => {
    // Sliders at odd angles that run out one after the other, seen while the pointer goes around and outwards.
    const pulls = [pull(20, 4), pull(16, 9, 7), pull(-6, 14, 6), pull(3, 22, 12), pull(-11, 5, 5, { rank: 1 }), pull(9, -13, 9)];
    let last = solve(pulls, 0, 0, STEP), x = 0, y = 0;
    for (let k = 1; k < 900; k++) {
      const a = k / 40, r = k / 15, dx = r * Math.cos(a) - x, dy = r * Math.sin(a) - y, by = solve(pulls, x += dx, y += dy, STEP);
      const moved = by.reduce((sum, w, i) => sum + Math.abs(w - last[i]) * Math.hypot(pulls[i].x, pulls[i].y), 0);
      expect(moved / Math.hypot(dx, dy)).toBeLessThan(6);
      last = by;
    }
  });
});

// A face of a few points: the tip of the nose, a place above it, both cheeks, the chin, both wings of the nose, a place
// beside one, and the ears.
const TIP = 0, ABOVE = 1, CHEEK = 2, OTHER = 3, CHIN = 4, WING = 5, OTHER_WING = 6, BESIDE = 7, EAR = 8, OTHER_EAR = 9;
const points = [0, 0.27, 0.14, 0, 0.285, 0.13, 0.05, 0.25, 0.09, -0.05, 0.25, 0.09, 0, 0.2, 0.12, 0.015, 0.27, 0.12, -0.015, 0.27, 0.12, 0.025, 0.27, 0.11, 0.09, 0.28, 0, -0.09, 0.28, 0];
const slider = (id: string, group: string, moves: Record<number, [number, number, number]>) => ({
  id, group, which: Uint16Array.from(Object.keys(moves), Number), by: Int16Array.from(Object.values(moves).flat()),
});
const sliders = [ // in 0.1 mm
  slider('tip_up', 'Nose', { [TIP]: [0, 60, 0], [ABOVE]: [0, 5, 0] }),
  slider('tip_out', 'Nose', { [TIP]: [0, 0, 60] }),
  slider('wide', 'Nose', { [WING]: [40, 0, 0], [OTHER_WING]: [-40, 0, 0], [BESIDE]: [5, 0, 0] }),
  slider('ears_out', 'Ears', { [EAR]: [40, 0, 0], [OTHER_EAR]: [-40, 0, 0] }),
  slider('cheeks', 'Face', { [CHEEK]: [50, 0, 10], [OTHER]: [-50, 0, 10] }),
  slider('chin', 'Face', { [CHIN]: [0, -70, 0] }),
  slider('long', 'Face', { [TIP]: [0, -30, 0], [ABOVE]: [0, -1, 0], [CHEEK]: [0, -50, 0], [OTHER]: [0, -50, 0], [CHIN]: [0, -90, 0] }),
];
const gripAt = createGrip(
  [{ geometry: new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3)) } as THREE.SkinnedMesh],
  { catalog: { vertices: 100, scale: 1e-4, bases: [], sliders } as never, offsets: sliders as Offsets[] },
);
/** Holds a point as seen from this many degrees around the head, 2 px to the millimetre. */
function hold(point: number, yaw = 0) {
  const depth = 0.7, camera = new THREE.PerspectiveCamera(), at = new THREE.Vector3().fromArray(points, 3 * point), a = yaw * Math.PI / 180;
  camera.position.set(Math.sin(a), 0, Math.cos(a)).multiplyScalar(depth).add(at);
  camera.lookAt(at);
  camera.updateMatrixWorld();
  const aim = new THREE.Matrix4().makeScale(2000 * depth, 2000 * depth, 1).multiply(new THREE.Matrix4().set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, -1, 0)).multiply(camera.matrixWorldInverse);
  const spot = { corners: [point, point, point], shares: [1, 0, 0], part: undefined as never, start: 0, depth };
  return gripAt(spot, aim, new THREE.Quaternion(), 2000);
}
const offered = (grip: ReturnType<typeof hold>) => grip?.sliders.map(s => s.id).sort();

describe('grip', () => {
  test('a place belongs to the slider made for it, and only its group takes part', () => {
    expect(hold(TIP)?.group).toBe('Nose');
    expect(offered(hold(TIP))).toEqual(['tip_up']); // not 'long', which moves it too, and not the one that goes straight at the viewer
    expect(hold(CHIN)?.group).toBe('Face');
    expect(offered(hold(CHIN))).toContain('chin');
  });

  test('from the side the same gesture changes depth', () => {
    const grip = hold(TIP, 90)!, out = grip.sliders.find(s => s.id === 'tip_out')!;
    expect(offered(grip)).toEqual(['tip_out', 'tip_up']);
    expect(out.x).toBeCloseTo(-12, 1); // 6 mm, to the left of the picture
    expect(out.y).toBeCloseTo(0, 1);
  });

  test('a slider that hardly moves the place is held where it is strong, close by', () => {
    const [up] = hold(ABOVE)!.sliders;
    expect(up).toMatchObject({ id: 'tip_up', rank: 1 });
    expect(up.y).toBeCloseTo(12, 1); // what it does to the tip
    const [wide] = hold(BESIDE)!.sliders;
    expect(wide).toMatchObject({ id: 'wide', rank: 1 });
    expect(wide.x).toBeCloseTo(8, 1); // the wing on this side, not the other
    expect(hold(TIP)!.sliders.some(s => s.id === 'wide')).toBe(false); // from the middle both are as close
  });

  test('gives nothing where nothing can be pulled', () => {
    expect(hold(EAR)?.group).toBe('Ears');
    expect(hold(EAR, 90)).toBeUndefined(); // from the side it would only come straight at the viewer
  });

  test('both halves of the face are pulled outwards by the same slider', () => {
    const [left, right] = [hold(CHEEK)!, hold(OTHER)!].map(g => g.sliders.find(s => s.id === 'cheeks')!);
    expect(left.x).toBeCloseTo(10, 1);
    expect(right.x).toBeCloseTo(-left.x, 6);
    expect(right.price).toBeCloseTo(left.price, 6);
  });
});

test('finds the same spot as the raycaster of three.js, on a head that turns, blinks and talks', async () => {
  const face = await readFace(), pick = createPicker(face.parts), camera = new THREE.PerspectiveCamera(28, 1, 0.01, 5);
  face.root.rotation.y = 0.5;
  face.setHead(0.2, -0.1, 0.05);
  face.setGaze(0.3, 0.1);
  face.setWeights({ jaw_drop: 0.7, eyes_closed_l: 0.4, lip_pucker_l: 0.5 });
  face.root.updateMatrixWorld(true);
  camera.position.set(0.3, 0.3, 0.65);
  camera.lookAt(0, 0.27, 0.03);
  camera.updateMatrixWorld();
  for (const part of face.parts) part.computeBoundingSphere();
  const ray = new THREE.Raycaster(), names: string[] = [];
  for (const [x, y] of [[0.02, 0.03], [-0.2, 0.17], [0.2, -0.1], [0, -0.22], [0.9, 0.9]]) {
    ray.setFromCamera(new THREE.Vector2(x, y), camera);
    const [hit] = ray.intersectObjects([...face.parts], false);
    const aim = new THREE.Matrix4().makeTranslation(-x, -y, 0).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse), spot = pick(aim);
    expect(face.parts.indexOf(spot?.part!)).toBe(face.parts.indexOf(hit?.object as THREE.SkinnedMesh)); // -1 beside the face
    if (!hit) continue;
    names.push((spot!.part.material as THREE.Material).name);
    expect(spot!.corners.map(c => c - spot!.start)).toEqual([hit.face!.a, hit.face!.b, hit.face!.c]);
    hit.barycoord!.toArray().forEach((share, i) => expect(spot!.shares[i]).toBeCloseTo(share, 3));
  }
  expect(names.length).toBe(4);
});
