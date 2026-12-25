import * as THREE from 'three';
import { expect, test, vi } from 'vitest';
import { PERSON } from '../character';
import { readFace } from '../face.fixture';
import { createShaper } from '../shape';
import { fit, readFitData, type View } from './fit';
import points from './points.json';

const { readFileSync } = await vi.importActual<{ readFileSync(path: string): Uint8Array<ArrayBuffer> }>('node:fs');
const bytes = (name: string) => new Uint8Array(readFileSync(`public/${name}`)).buffer;
const glb = bytes('gnm_head.glb'), catalog = JSON.parse(new TextDecoder().decode(bytes('faces.json'))), faces = bytes('faces.bin'), people = bytes('person.bin');
const data = readFitData(glb, catalog, people), face = await readFace(), shaper = createShaper(face, catalog, faces, async () => people);
await shaper.set(PERSON, {}, []); // from here on they are loaded
const nothing = Object.fromEntries(face.names.map(name => [name, 0])), [skin, eye] = face.parts.map(p => p.geometry.getAttribute('position'));
const inFront = Array.from({ length: skin.count }, (_, v) => v).filter(v => skin.getZ(v) > 0.06 && skin.getY(v) > 0.185 && skin.getY(v) < 0.36); // of the clay head

/** How far from the average along each direction. */
type Head = { person: number[] };
const somebody = (seed: number) => ({ person: data.modes.map((_, i) => 1.4 * Math.sin(seed * (i + 1) ** 2)) }), average = { person: data.modes.map(() => 0) };
const put = ({ person }: Head) => void shaper.set(PERSON, {}, person);
/** Where the page's own head has the points: with this shape, and doing this. */
function wear(head: Head, doing: Record<string, number> = {}) {
  put(head);
  face.setWeights({ ...nothing, ...doing });
  face.root.updateMatrixWorld(true);
  return points.rows.map(row => {
    let part = 0;
    for (let count; row >= (count = face.parts[part].geometry.getAttribute('position').count); part++) row -= count;
    return face.parts[part].getVertexPosition(row, new THREE.Vector3());
  });
}
const project = (at: THREE.Vector3[], { rotation: r, translation: t, focal }: { rotation: number[]; translation: number[]; focal: number }) => at.flatMap(p => {
  const [x, y, z] = [0, 3, 6].map((c, i) => r[c] * p.x + r[c + 1] * p.y + r[c + 2] * p.z + t[i]);
  return [focal * x / z + 240, focal * y / z + 320];
});
/** A photo of it, 480 x 640, with errors of a pixel or two that are the same every time. */
function photo(head: Head, { yaw = 0, roll = 0, doing = {} as Record<string, number>, noise = 0, shift = undefined as number[] | undefined } = {}) {
  const turn = new THREE.Matrix4().makeRotationX(Math.PI).multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.08, yaw, roll))), e = turn.elements;
  const camera = { rotation: [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]], translation: [0, 0, 0], focal: 800 };
  const middle = new THREE.Vector3(0, 0.27, 0.05).applyMatrix4(turn);
  camera.translation = [-middle.x, -middle.y, 0.5 - middle.z];
  const at = wear(head, doing).map((p, k) => (shift ? p.addScaledVector(new THREE.Vector3().fromArray(shift, 3 * k), catalog.scale) : p));
  const found = project(at, camera).map((x, i) => x + noise * Math.sin(12.9898 * i) * 2);
  return { points: found, sigma: found.slice(0, 729).fill(1.5), width: 480, height: 640, ...camera } satisfies View;
}
const degrees = (a: number[], b: number[]) => THREE.MathUtils.radToDeg(Math.acos(Math.min(1, (a.reduce((s, x, i) => s + x * b[i], 0) - 1) / 2)));
const middle = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
/** The average distance between two heads on the front of the face, in mm. */
function apart(a: Head, b: Head) {
  const [p, q] = [a, b].map(head => {
    put(head);
    const front = inFront.map(v => new THREE.Vector3().fromBufferAttribute(skin, v));
    const mean = front.reduce((s, x) => s.add(x), new THREE.Vector3()).divideScalar(front.length);
    return front.map(x => x.sub(mean));
  });
  return 1000 * p.reduce((s, x, i) => s + x.distanceTo(q[i]), 0) / p.length;
}

test('a person comes back, turned as they were, and doing the same with the same side', () => {
  const truth = somebody(1), doing = { lip_corner_puller_l: 0.7, lip_corner_puller_r: 0.1, eyes_closed_r: 0.6, jaw_drop: 0.2 };
  const shot = photo(truth, { yaw: 0.35, roll: -0.15, doing }), solved = fit(data, [shot]), { views: [view], person } = solved;
  expect(degrees(view.rotation, shot.rotation)).toBeLessThan(1);
  expect(Math.abs(view.focal / shot.focal - 1)).toBeLessThan(0.05);
  expect(apart(average, truth)).toBeGreaterThan(2);
  expect(apart({ person }, truth)).toBeLessThan(0.7);
  for (const [name, w] of Object.entries(doing)) expect(Math.abs(view.expression[name] - w), name).toBeLessThan(0.15);
  expect(view.expression.eyes_closed_l).toBeLessThan(0.1);
  // And the page's head, wearing all that, lies on the photo.
  const there = project(wear({ person }, view.expression), view);
  expect(middle(data.used.map(k => Math.hypot(there[2 * k] - shot.points[2 * k], there[2 * k + 1] - shot.points[2 * k + 1])))).toBeLessThan(1);
});

test('the eyes of a person turn around their middle', () => {
  const off = () => { // of the joint, from the middle of the eyeball
    face.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromBufferAttribute(eye as THREE.BufferAttribute).getCenter(new THREE.Vector3());
    return box.sub(face.parts[0].skeleton.getBoneByName('left_eye')!.getWorldPosition(new THREE.Vector3()));
  };
  shaper.set('clay', {});
  const clay = off();
  put(somebody(2));
  expect(off().distanceTo(clay)).toBeLessThan(1e-4);
});

test('what a face does in the photo does not end up in its shape', () => {
  const who = somebody(3), doing = { lip_corner_puller_l: 0.8, lip_corner_puller_r: 0.8, cheek_raiser_l: 0.4, cheek_raiser_r: 0.4, jaw_drop: 0.4, outer_brow_raiser_l: 0.7, outer_brow_raiser_r: 0.7 };
  expect(apart(fit(data, [photo(who)]), fit(data, [photo(who, { doing })]))).toBeLessThan(0.8); // 1.7 if the solver knows no expressions
});

test('points far off do not pull the head along, and eyeballs, teeth and tongue are not looked at', () => {
  const clean = photo(somebody(4), { noise: 1 }), wrong = { ...clean, points: clean.points.slice(), sigma: clean.sigma.slice() };
  for (let k = 0; k < 729; k++) {
    if (!data.used.includes(k)) { wrong.points[2 * k] = wrong.points[2 * k + 1] = 0; wrong.sigma[k] = 0.1; } else if (k % 15 === 0) wrong.points[2 * k] += 80;
  }
  expect(apart(fit(data, [clean]), fit(data, [wrong]))).toBeLessThan(0.2);
});

test('a photo from the side adds what the front cannot tell', () => {
  const off = [2, 4, 7].map(seed => {
    const truth = somebody(seed), shots = [0, -0.9].map(yaw => photo(truth, { yaw, noise: 1 }));
    return [shots.slice(0, 1), shots].map(some => apart(fit(data, some), truth));
  });
  expect(off[0][1] + off[1][1] + off[2][1]).toBeLessThan(0.8 * (off[0][0] + off[1][0] + off[2][0]));
});

test('points that are always put beside their place do no harm when that is known', () => {
  const truth = somebody(5), shift = new Array<number>(2187).fill(0), off = (solved: { person: number[] }) => solved.person[2] - truth.person[2];
  data.used.forEach((k, i) => { for (let c = 0; c < 3; c++) shift[3 * k + c] = Math.round(data.modes[2][3 * i + c] / catalog.scale); }); // as if everybody had more of the third direction
  const shot = photo(truth, { shift });
  expect(Math.abs(off(fit(readFitData(glb, catalog, people, shift), [shot])))).toBeLessThan(0.4);
  expect(off(fit(data, [shot]))).toBeGreaterThan(0.6);
});

test('with nothing to go by it is the average head, the same every time', () => {
  const shot = photo(somebody(6), { yaw: 0.2 });
  shot.sigma.fill(1000);
  const solved = fit(data, [shot]), { person, views: [{ expression }] } = solved;
  expect(Math.max(...person.map(Math.abs))).toBeLessThan(0.1);
  expect(Math.max(...Object.values(expression))).toBeLessThan(0.05);
  expect(fit(data, [shot])).toEqual(solved);
});
