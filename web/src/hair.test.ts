import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { loadFace, type Face } from './face';
import { BROWS, createHair, HAIR, type Hair } from './hair';

// The real head and the real styles; only the way they are loaded is replaced.
vi.setConfig({ testTimeout: 60_000 }); // half a second at rest, but not while the machine is busy
let face: Face, hair: Hair, skin: THREE.BufferAttribute, rest: Float32Array;
beforeAll(async () => {
  const { readFileSync } = await vi.importActual<{ readFileSync(path: string): Uint8Array<ArrayBuffer> }>('node:fs');
  vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(function (this: GLTFLoader, url) {
    return this.parseAsync(new Uint8Array(readFileSync(url)).buffer, '');
  });
  vi.stubGlobal('fetch', async (url: string) => new Response(readFileSync(`public${url}`)));
  face = await loadFace('public/gnm_head.glb');
  hair = createHair(face);
  skin = face.parts[0].geometry.getAttribute('position') as THREE.BufferAttribute;
  rest = Float32Array.from(skin.array);
});
afterEach(() => { skin.array.set(rest); });

const worn = (name: 'hair' | 'brows') =>
  face.parts[0].parent!.children.find(m => m instanceof THREE.SkinnedMesh && (m.material as THREE.Material).name === name) as THREE.SkinnedMesh | undefined;
/** The skin point nearest to every 40th point that is close to the skin. */
function roots(points: ArrayLike<number>, close: number) {
  const found: [point: number, skin: number][] = [];
  for (let i = 0; i < points.length; i += 120) {
    let best = close * close, at = -1;
    for (let j = 0; j < rest.length; j += 3) {
      const x = points[i] - rest[j], y = points[i + 1] - rest[j + 1], z = points[i + 2] - rest[j + 2], d = x * x + y * y + z * z;
      if (d < best) { best = d; at = j; }
    }
    if (at >= 0) found.push([i, at]);
  }
  return found;
}

test.each([...HAIR.map(s => ['hair', s.id] as const), ...BROWS.map(s => ['brows', s.id] as const)].filter(([, id]) => id !== 'none'))('%s %s sits on every head', async (slot, id) => {
  await (slot === 'hair' ? hair.setStyle : hair.setBrows)(id);
  const { geometry } = worn(slot)!, now = geometry.getAttribute('position').array, before = Float32Array.from(now), index = geometry.index!;
  expect(index.count / 3).toBeLessThan(60000);
  expect(Math.max(...new Set(index.array))).toBeLessThan(now.length / 3);
  expect(now.every(Number.isFinite)).toBe(true);

  // A wider, longer head: what is close to the skin goes with it.
  for (let i = 0; i < rest.length; i += 3) skin.setXYZ(i / 3, rest[i] * 1.12, rest[i + 1] * 1.05 + 0.01, rest[i + 2] - 0.02);
  hair.refit();
  const near = roots(before, 0.004);
  expect(near.length).toBeGreaterThan(10);
  const slip = near.map(([i, j]) => Math.hypot(...[0, 1, 2].map(k => now[i + k] - before[i + k] - skin.array[j + k] + rest[j + k])));
  expect(Math.max(...slip)).toBeLessThan(0.0025);

  skin.array.set(rest);
  hair.refit();
  expect(now.every((x, i) => x === before[i])).toBe(true);
});

test('brows move with the skin of an expression', async () => {
  await hair.setBrows('full');
  const brows = worn('brows')!, a = new THREE.Vector3(), b = new THREE.Vector3(), points = brows.geometry.getAttribute('position').array;
  const near = roots(points, 0.006), was = near.map(([i]) => brows.getVertexPosition(i / 3, new THREE.Vector3()));
  face.setWeights({ brow_lowerer_l: 2, inner_brow_raiser_r: 1.5 });
  brows.onBeforeRender(...[] as unknown as Parameters<typeof brows.onBeforeRender>);
  let most = 0;
  near.forEach(([i, j], k) => {
    const moved = brows.getVertexPosition(i / 3, a).sub(was[k]), below = face.parts[0].getVertexPosition(j / 3, b).sub(new THREE.Vector3().fromArray(rest, j));
    expect(moved.distanceTo(below)).toBeLessThan(0.001);
    most = Math.max(most, moved.length());
  });
  expect(most).toBeGreaterThan(0.004);
  face.setWeights({ brow_lowerer_l: 0, inner_brow_raiser_r: 0 });
});

test('the last click wins, and a bald head gets its own shading back', async () => {
  const tint = face.parts[0].geometry.getAttribute('color').array;
  await Promise.all([hair.setStyle('none'), hair.setBrows('none')]);
  const own = Float32Array.from(tint);
  await hair.setStyle('bob');
  expect(tint.every((x, i) => x === own[i])).toBe(false);
  await Promise.all([hair.setStyle('afro'), hair.setStyle('none')]);
  expect(worn('hair')).toBeUndefined();
  expect(tint.every((x, i) => x === own[i])).toBe(true);
});

test('only the last click can fail', async () => {
  const read = fetch;
  vi.stubGlobal('fetch', async (url: string) => { if (url.includes('afro')) throw new Error('offline'); return read(url); });
  await Promise.all([hair.setStyle('afro'), hair.setStyle('bob')]);
  await expect(hair.setStyle('afro')).rejects.toThrow('offline');
  expect(worn('hair')).toBeDefined(); // still the bob
  vi.stubGlobal('fetch', read);
});
