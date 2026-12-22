// Gives the head another shape: one of the base heads, and the sliders on top of it. The numbers
// come from tools/bake_faces.py. Everything is linear, so a shape is a sum of offsets.

import * as THREE from 'three';
import type { Face } from './face';

export interface Base { id: string; label: string; sex: 'female' | 'male' | 'any'; at: number; joints: number[]; lids: [number, number] }
export interface Slider { id: string; label: string; group: string; low: string; high: string; at: number; count: number; joints: number[]; lids: [number, number] }
export interface Catalog {
  /** Of all parts together, in the order of the .glb. */
  vertices: number;
  /** Metres per unit in faces.bin. */
  scale: number;
  /** `at` is the byte where x y z of every vertex start. */
  bases: Base[];
  /** At 1. `at` is the byte where `count` vertex numbers start, then their x y z. `joints` is x y z for neck, head and
   *  both eyes, in metres; `lids` is how much taller the eyes get, left and right, as a share of the clay head's. */
  sliders: Slider[];
}

/** The vertices that a slider moves, counted through all parts, and x y z for each at 1, in units of catalog.scale. */
export interface Offsets { which: Uint16Array; by: Int16Array }

export interface Shaper {
  readonly catalog: Catalog;
  /** Of catalog.sliders, in the same order. */
  readonly offsets: readonly Offsets[];
  /** Cheap enough for every step of a drag. An unknown base is the clay head; unknown sliders do nothing. */
  set(base: string, shape: Readonly<Record<string, number>>): void;
  /** For what sits on the skin. */
  onChange(listener: () => void): void;
}

export async function loadShaper(face: Face): Promise<Shaper> {
  const get = async (name: string) => {
    const response = await fetch(import.meta.env.BASE_URL + name);
    if (!response.ok) throw new Error(`Could not load ${name}`);
    return response;
  };
  const [catalog, data] = await Promise.all([
    get('faces.json').then(r => r.json() as Promise<Catalog>), get('faces.bin').then(r => r.arrayBuffer()),
  ]);
  return createShaper(face, catalog, data);
}

// Weighted by area, as in tools/bake_glb.py. three.js does the same through objects, which takes several times as long.
function vertexNormals(p: Float32Array, triangles: Uint32Array, n: Float32Array) {
  n.fill(0);
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t], b = triangles[t + 1], c = triangles[t + 2];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    n[a] += x; n[a + 1] += y; n[a + 2] += z;
    n[b] += x; n[b + 1] += y; n[b + 2] += z;
    n[c] += x; n[c + 1] += y; n[c + 2] += z;
  }
  for (let i = 0; i < n.length; i += 3) {
    const long = 1 / (Math.sqrt(n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2]) || 1);
    n[i] *= long; n[i + 1] *= long; n[i + 2] *= long;
  }
}

export function createShaper(face: Face, catalog: Catalog, data: ArrayBuffer): Shaper {
  // All parts in one row, as in faces.bin.
  const length = catalog.vertices * 3;
  const geometries = face.parts.map(part => part.geometry);
  const starts: number[] = [];
  let end = 0;
  for (const g of geometries) {
    starts.push(end);
    end += 3 * g.getAttribute('position').count;
  }
  if (end !== length) throw new Error('faces.bin belongs to another head');
  const row = (name: string) => {
    const all = new Float32Array(length);
    geometries.forEach((g, i) => all.set(g.getAttribute(name).array, starts[i]));
    return all;
  };
  const clay = { position: row('position'), normal: row('normal') };
  const now = { position: new Float32Array(length), normal: new Float32Array(length) };
  const triangles = Uint32Array.from(geometries.flatMap((g, i) => Array.from(g.index!.array, v => starts[i] + 3 * v)));

  const bases = catalog.bases.map(b => {
    const by = new Int16Array(data, b.at, length);
    return { ...b, by, clay: by.every(x => x === 0) };
  });
  const offsets = catalog.sliders.map(s => (
    { which: new Uint16Array(data, s.at, s.count), by: new Int16Array(data, s.at + 2 * s.count, 3 * s.count) }));

  const { skeleton } = face.parts[0];
  const bones = skeleton.bones.map((bone, j) => ({
    bone, parent: skeleton.bones.indexOf(bone.parent as THREE.Bone), position: bone.position.clone(),
    inverse: skeleton.boneInverses[j].clone(), moved: new THREE.Vector3(),
  }));
  const still = new THREE.Vector3(), v = new THREE.Vector3();
  // three.js works this out from every vertex, morphs and all. No head reaches further, whatever its shape and however it turns.
  for (const part of face.parts) part.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.2, 0), 0.4);
  const listeners: (() => void)[] = [];

  function set(id: string, shape: Readonly<Record<string, number>>) {
    const base = bases.find(b => b.id === id) ?? bases[0], { by: offset } = base;
    const { position, normal } = now, { scale } = catalog;
    let same = base.clay, [left, right] = base.lids;
    for (let i = 0; i < length; i++) position[i] = clay.position[i] + offset[i] * scale;
    bones.forEach(({ moved }, j) => moved.fromArray(base.joints, 3 * j));
    catalog.sliders.forEach((slider, n) => {
      const w = shape[slider.id];
      if (!w) return;
      same = false;
      const { which, by } = offsets[n], unit = w * scale;
      for (let i = 0, k = 0; i < which.length; i++) {
        const at = 3 * which[i];
        position[at] += unit * by[k++];
        position[at + 1] += unit * by[k++];
        position[at + 2] += unit * by[k++];
      }
      bones.forEach(({ moved }, j) => moved.addScaledVector(v.fromArray(slider.joints, 3 * j), w));
      left += w * slider.lids[0];
      right += w * slider.lids[1];
    });
    face.stretch({ eyes_closed_l: 1 + left, eyes_closed_r: 1 + right }); // lids that stand further apart still meet

    if (same) normal.set(clay.normal); // to the last bit
    else vertexNormals(position, triangles, normal);
    geometries.forEach((g, i) => {
      for (const name of ['position', 'normal'] as const) {
        const attribute = g.getAttribute(name) as THREE.BufferAttribute;
        attribute.copyArray(now[name].subarray(starts[i], starts[i] + 3 * attribute.count));
        attribute.needsUpdate = true;
      }
      g.boundingBox = g.boundingSphere = null;
    });
    bones.forEach(({ bone, parent, position, inverse, moved }, j) => {
      bone.position.copy(position).add(moved).sub(bones[parent]?.moved ?? still);
      const { elements } = skeleton.boneInverses[j].copy(inverse); // the bones of the head at rest have no turns
      elements[12] -= moved.x; elements[13] -= moved.y; elements[14] -= moved.z;
    });
    for (const listener of listeners) listener();
  }

  return { catalog, offsets, set, onChange(listener) { listeners.push(listener); } };
}
