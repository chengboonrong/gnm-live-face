import * as THREE from 'three';
import { expect, test } from 'vitest';
import { PERSON } from './character';
import { readFace } from './face.fixture';
import ways from './photo/person.json' with { type: 'json' };
import { createShaper, type Catalog } from './shape';

const scale = 1e-5, vertices = 17821, eye = 12466; // the first vertex of the left eye
/** Two bases and two sliders in the format of tools/bake_faces.py. */
function made() {
  const sliders = [
    { which: [10, 11, eye], by: [100, 0, 0, 0, 200, 0, 0, 0, -300] },
    { which: [11, 500], by: [0, 50, 0, 7, 8, 9] },
  ];
  const data = new ArrayBuffer(12 * vertices + sliders.reduce((sum, s) => sum + 8 * s.which.length, 0));
  new Int16Array(data, 6 * vertices, 3 * vertices).fill(40); // the second base: everything 0.4 mm along x, y and z
  let at = 12 * vertices;
  const places = sliders.map(({ which, by }) => {
    const start = at;
    new Uint16Array(data, start, which.length).set(which);
    new Int16Array(data, start + 2 * which.length, by.length).set(by);
    at += 8 * which.length;
    return { at: start, count: which.length };
  });
  const text = { label: '', low: '', high: '', group: 'Eyes' }, still = Array(12).fill(0);
  const catalog: Catalog = {
    vertices, scale,
    bases: [
      { id: 'clay', label: '', sex: 'any', at: 0, joints: still, lids: [0, 0] },
      { id: 'other', label: '', sex: 'any', at: 6 * vertices, joints: Array(12).fill(0.0004), lids: [0.1, 0.05] },
    ],
    sliders: [
      { id: 'eyes', ...text, ...places[0], joints: [0, 0, 0, 0, 0, 0, 0, 0, -0.003, 0, 0, -0.003], lids: [0.2, 0.2] },
      { id: 'brow', ...text, ...places[1], joints: still, lids: [-0.1, 0] },
    ],
  };
  return { catalog, data };
}

test('a shape is the sum of its offsets, on the skin, the eyes and the joints', async () => {
  const face = await readFace(), { catalog, data } = made(), shaper = createShaper(face, catalog, data);
  const [skin, left] = face.parts.map(p => p.geometry.attributes.position), { bones } = face.parts[0].skeleton;
  const at = (v: number) => [skin.getX(v), skin.getY(v), skin.getZ(v)];
  const clay = { ten: at(10), eleven: at(11), eye: left.getZ(0), joints: bones.map(b => b.getWorldPosition(new THREE.Vector3())) };
  let told = 0;
  shaper.onChange(() => { told++; });
  shaper.set('other', { eyes: 0.5, brow: -1, nobody: 1 });
  expect(told).toBe(1);
  expect(at(10)[0] - clay.ten[0]).toBeCloseTo(0.0004 + 0.5 * 0.001, 6);
  expect(at(11)[1] - clay.eleven[1]).toBeCloseTo(0.0004 + 0.5 * 0.002 - 0.0005, 6);
  expect(left.getZ(0) - clay.eye).toBeCloseTo(0.0004 - 0.5 * 0.003, 6);

  // The joints went along, and with nothing turned they leave every vertex where it is.
  face.root.updateMatrixWorld(true);
  const moved = bones.map((b, j) => b.getWorldPosition(new THREE.Vector3()).sub(clay.joints[j]));
  expect(moved[1].distanceTo(new THREE.Vector3(0.0004, 0.0004, 0.0004))).toBeLessThan(1e-7);
  expect(moved[2].distanceTo(new THREE.Vector3(0.0004, 0.0004, 0.0004 - 0.0015))).toBeLessThan(1e-7);
  const { boneInverses } = face.parts[0].skeleton;
  bones.forEach((b, j) => {
    const { elements } = new THREE.Matrix4().multiplyMatrices(b.matrixWorld, boneInverses[j]);
    new THREE.Matrix4().elements.forEach((e, k) => expect(elements[k]).toBeCloseTo(e, 6));
  });
});

test('computes the normals that three.js would', async () => {
  const face = await readFace(), { catalog, data } = made();
  createShaper(face, catalog, data).set('clay', { eyes: 1, brow: 1 });
  for (const { geometry } of face.parts) {
    const { array } = geometry.attributes.normal, other = geometry.clone();
    other.computeVertexNormals();
    let worst = 0;
    other.attributes.normal.array.forEach((x, i) => { worst = Math.max(worst, Math.abs(x - array[i])); });
    expect(worst).toBeLessThan(1e-4);
  }
});

test('comes back to exactly the clay head, also from an unknown base', async () => {
  const face = await readFace(), { catalog, data } = made(), shaper = createShaper(face, catalog, data);
  const { bones, boneInverses } = face.parts[0].skeleton;
  const state = () => [
    ...face.parts.flatMap(p => [...p.geometry.attributes.position.array, ...p.geometry.attributes.normal.array]),
    ...bones.flatMap(b => b.position.toArray()), ...boneInverses.flatMap(m => m.toArray()),
  ];
  const clay = state(), changed = () => state().filter((x, i) => x !== clay[i]).length; // counted: to print them all takes minutes
  shaper.set('other', { eyes: 1, brow: -0.3 });
  expect(changed()).toBeGreaterThan(0);
  shaper.set('clay', { eyes: 0, nobody: 1 });
  expect(changed()).toBe(0);
  shaper.set('other', { eyes: 1 });
  shaper.set('nobody', {});
  expect(changed()).toBe(0);
});

test('a blink closes taller eyes too, and nobody has to know', async () => {
  const face = await readFace(), { catalog, data } = made(), shaper = createShaper(face, catalog, data);
  const { morphTargetDictionary: names, morphTargetInfluences: real } = face.parts[0];
  shaper.set('other', { eyes: 1, brow: 1 });
  face.setWeights({ eyes_closed_l: 1, eyes_closed_r: 0.5 });
  expect(real![names!.eyes_closed_l]).toBeCloseTo(1 + 0.1 + 0.2 - 0.1, 6);
  expect(real![names!.eyes_closed_r]).toBeCloseTo(0.5 * (1 + 0.05 + 0.2), 6);
  expect(face.getWeights()).toMatchObject({ eyes_closed_l: 1, eyes_closed_r: 0.5 });
  shaper.set('clay', {});
  expect(real![names!.eyes_closed_l]).toBe(1);
});

/** person.bin with an average head that has everything 10 units along x, y and z; people differ in vertex 10: first along x, then along y. */
function madeOfPeople() {
  const all = new Int16Array(3 * vertices * ways.length).fill(10, 0, 3 * vertices);
  all[3 * vertices + 30] = all[6 * vertices + 31] = 100;
  return all.buffer;
}

test('the head from photos is the average one, and so much of each way in which people differ', async () => {
  const face = await readFace(), { catalog, data } = made(), skin = face.parts[0].geometry.attributes.position, { bones } = face.parts[0].skeleton;
  let asked = 0;
  const shaper = createShaper(face, catalog, data, async () => {
    if (!asked++) throw new Error('no connection');
    return madeOfPeople();
  });
  const clay = [skin.getX(10), skin.getY(10)], neck = bones[0].position.y, off = () => [skin.getX(10), skin.getY(10)].map((x, i) => Math.round((x - clay[i]) / scale));
  shaper.set('other', {});
  await expect(shaper.set(PERSON, {}, [1])).rejects.toThrow('no connection');
  const before = shaper.set(PERSON, {}, [1, 2]), last = shaper.set(PERSON, { eyes: 0.5 }, [1, -2]);
  expect(off()).toEqual([40, 40]); // as it was, until they are there
  await Promise.all([before, last]);
  expect([asked, ...off()]).toEqual([2, 10 + 100 + 50, 10 - 200]);
  // From now on at once.
  expect(shaper.set(PERSON, { strength: 0.5 }, [1, -2])).toBeUndefined();
  expect(off()).toEqual([10 + 150, 10 - 300]);
  expect(bones[0].position.y - neck).toBeCloseTo(ways[0].joints[1] + 1.5 * (ways[1].joints[1] - 2 * ways[2].joints[1]), 6);
  shaper.set(PERSON, { strength: -1 }, [1, -2]);
  expect(off()).toEqual([10, 10]);
  shaper.set(PERSON, {}); // nobody knows who
  expect(off()).toEqual([0, 0]);
});

test('a head that is chosen while the one from photos is loading stays', async () => {
  const face = await readFace(), { catalog, data } = made(), skin = face.parts[0].geometry.attributes.position, clay = skin.getX(10);
  const shaper = createShaper(face, catalog, data, async () => madeOfPeople()), late = shaper.set(PERSON, {}, [1]);
  shaper.set('other', {});
  await late;
  expect(skin.getX(10) - clay).toBeCloseTo(0.0004, 6);
});

test('refuses the shapes of another head', async () => {
  const face = await readFace(), { catalog, data } = made();
  expect(() => createShaper(face, { ...catalog, vertices: vertices - 1 }, data)).toThrow(/another head/);
  await expect(createShaper(face, catalog, data, async () => new ArrayBuffer(600)).set(PERSON, {}, [1])).rejects.toThrow(/another head/); // a page that says "not found"
});
