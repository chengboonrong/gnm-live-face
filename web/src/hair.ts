// Hair and eyebrows, modelled in the same clay. tools/bake_hair.py makes the shapes, on the rest head;
// here they are tied to the skin, so that they fit every other head and follow its brows.
import * as THREE from 'three';
import type { Face } from './face';

/** `sex` is a hint for whom to offer a style first; everybody can wear all of them. */
export interface HairStyle { id: string; label: string; sex?: 'female' | 'male' }
export const HAIR: HairStyle[] = [
  { id: 'none', label: 'Bald' },
  { id: 'side_part', label: 'Side part', sex: 'male' },
  { id: 'quiff', label: 'Quiff', sex: 'male' },
  { id: 'crop', label: 'Crop', sex: 'male' },
  { id: 'buzz', label: 'Buzz cut', sex: 'male' },
  { id: 'curls', label: 'Short curls' },
  { id: 'afro', label: 'Afro' },
  { id: 'lob', label: 'Shoulder waves', sex: 'female' },
  { id: 'bob', label: 'Bob', sex: 'female' },
  { id: 'pixie', label: 'Pixie', sex: 'female' },
  { id: 'long_straight', label: 'Long straight', sex: 'female' },
  { id: 'long_waves', label: 'Long waves', sex: 'female' },
  { id: 'ponytail', label: 'Ponytail', sex: 'female' },
  { id: 'bun', label: 'Top bun', sex: 'female' },
  { id: 'braids', label: 'Two braids', sex: 'female' },
];
export const BROWS: HairStyle[] = [
  { id: 'none', label: 'None' },
  { id: 'soft', label: 'Soft', sex: 'female' },
  { id: 'arched', label: 'Arched', sex: 'female' },
  { id: 'straight', label: 'Straight' },
  { id: 'full', label: 'Full', sex: 'male' },
];

export interface Hair {
  /** Resolves when it is on the head. An unknown style is none. */
  setStyle(id: string): Promise<void>;
  setBrows(id: string): Promise<void>;
  setColor(hex: string): void;
  /** After the head has changed its shape. */
  refit(): void;
}

const { smoothstep, clamp } = THREE.MathUtils;
const UNIT = 4e-5, MID = [0, 0.31, 0.02]; // as in bake_hair.py

/** Reads what pack() in bake_hair.py wrote: grids of points around each lock, as differences along it. */
export function unpack(data: ArrayBuffer) {
  const shorts = new Int16Array(data, 0, data.byteLength >> 1), [groups, count, onFace] = shorts;
  const grids = Array.from({ length: groups }, (_, g) => shorts.subarray(3 + 3 * g, 6 + 3 * g));
  const n = grids.reduce((sum, [locks, rings, sides]) => sum + locks * rings * sides, 0);
  let at = 3 + 3 * groups;
  const take = (length: number) => shorts.subarray(at, at += length);
  const metres = (x: number, i: number) => x * UNIT + MID[i % 3];
  const nodes = Uint16Array.from(take(count)), near = Float32Array.from(take(3 * count), metres);
  const corners = take(onFace && 3 * n), shares = take(onFace && 3 * n), steps = take(3 * n);
  const shade = new Uint8Array(data, 2 * at), whole = new Int32Array(3 * n), index: number[] = [];
  let v = 0;
  for (const [locks, rings, sides] of grids) for (let l = 0; l < locks; l++) for (let r = 0; r < rings; r++) for (let s = 0; s < sides; s++, v++) {
    for (let k = 0; k < 3; k++) {
      const i = 3 * v + k, ring = 3 * sides;
      whole[i] = steps[k * n + v] + (r > 1 ? 2 * whole[i - ring] - whole[i - 2 * ring] : r ? whole[i - ring] : s ? whole[i - 3] : 0);
    }
    if (!r) continue;
    shade[v] += shade[v - sides];
    const next = s + 1 < sides ? v + 1 : v + 1 - sides;
    // The points of the ring before are complete, those of this one are not yet: look at them later.
    index.push(v - sides, v, next - sides, next - sides, v, next);
  }
  // Shade 0 is what nobody can see, deep inside other locks. More than half of all points can go like that.
  const seen: number[] = [];
  for (let i = 0; i < index.length; i += 6) {
    if (shade[index[i]] || shade[index[i + 1]] || shade[index[i + 2]] || shade[index[i + 5]]) for (let k = i; k < i + 6; k++) seen.push(index[k]);
  }
  const used = Uint32Array.from(new Set(seen)).sort(), place = new Uint32Array(n);
  used.forEach((i, j) => { place[i] = j; });
  const of = (i: number) => 3 * used[i / 3 | 0] + i % 3;
  return {
    nodes, near, index: seen.map(i => place[i]), skin: shade.subarray(n),
    rest: Float32Array.from({ length: 3 * used.length }, (_, i) => metres(whole[of(i)], i)),
    color: Float32Array.from({ length: 3 * used.length }, (_, i) => shade[used[i / 3 | 0]] / 255),
    /** What lies on the face hangs on the three corners of the triangle below it. */
    ties: onFace ? {
      which: Uint16Array.from({ length: 4 * n }, (_, i) => (i % 4 < 3 ? corners[(i % 4) * n + (i >> 2)] : 0)),
      weight: Float32Array.from({ length: 4 * n }, (_, i) => (i % 4 < 3 ? shares[(i % 4) * n + (i >> 2)] / 1000 : 0)),
    } : undefined,
  };
}

/** The four nodes nearest to each point, with weights that fade to nothing where a fifth would take over. */
export function tie(points: Float32Array, nodes: Float32Array) {
  const n = points.length / 3, which = new Uint16Array(4 * n), weight = new Float32Array(4 * n);
  const near = new Uint16Array(5), far = new Float32Array(5);
  for (let i = 0; i < n; i++) {
    far.fill(Infinity);
    for (let j = 0; j < nodes.length; j += 3) {
      const x = points[3 * i] - nodes[j], y = points[3 * i + 1] - nodes[j + 1], z = points[3 * i + 2] - nodes[j + 2], d = x * x + y * y + z * z;
      if (d >= far[4]) continue;
      let k = 4;
      for (; k && far[k - 1] > d; k--) { far[k] = far[k - 1]; near[k] = near[k - 1]; }
      far[k] = d; near[k] = j / 3;
    }
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += weight[4 * i + k] = (1 - Math.sqrt(far[k] / far[4])) ** 2 + 1e-9;
    for (let k = 0; k < 4; k++) { weight[4 * i + k] /= sum; which[4 * i + k] = near[k]; }
  }
  return { which, weight };
}

/** Every point gets `plus` and the mean of `from` at its four places. */
function carry(from: ArrayLike<number>, places: ArrayLike<number>, weight: Float32Array, to: Float32Array, plus?: Float32Array) {
  for (let i = 0, q = 0; i < to.length; i += 3, q += 4) {
    let x = 0, y = 0, z = 0;
    for (let k = q; k < q + 4; k++) {
      const v = 3 * places[k], w = weight[k];
      x += w * from[v]; y += w * from[v + 1]; z += w * from[v + 2];
    }
    if (plus) { x += plus[i]; y += plus[i + 1]; z += plus[i + 2]; }
    to[i] = x; to[i + 1] = y; to[i + 2] = z;
  }
  return to;
}

async function load(name: string) {
  const response = await fetch(`${import.meta.env.BASE_URL}hair/${name}.bin`);
  if (!response.ok) throw new Error(`Could not load the style ${name}`);
  return new Response(response.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

function clay(name: string) {
  const material = new THREE.MeshStandardMaterial({ name, vertexColors: true, roughness: 0.88 });
  // The grooves are dark in the vertex colours; highlights must not fill them again.
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>',
      'reflectedLight.directSpecular *= vColor.r; reflectedLight.indirectSpecular *= vColor.r;');
  };
  return material;
}

export function createHair(face: Face): Hair {
  const [skin] = face.parts, now = skin.geometry.getAttribute('position').array;
  const tint = skin.geometry.getAttribute('color'), own = Float32Array.from(tint.array);

  // The bust is hollow and open below, and its inside is not drawn: what lies on its back would be seen through it.
  // Only up to where no expression moves the skin, because this copy knows nothing about them.
  const bust = new THREE.BufferGeometry(), corners = skin.geometry.getIndex()!.array;
  bust.setIndex(Array.from(corners).filter((_, i) => [0, 1, 2].every(k => now[3 * corners[i - i % 3 + k] + 1] < 0.14)));
  for (const name of ['position', 'skinIndex', 'skinWeight']) bust.setAttribute(name, skin.geometry.getAttribute(name));
  const inside = new THREE.SkinnedMesh(bust, new THREE.MeshBasicMaterial({ side: THREE.BackSide, colorWrite: false }));
  inside.frustumCulled = false;
  inside.renderOrder = -1; // before all that it hides
  inside.bind(skin.skeleton, skin.bindMatrix);
  skin.parent!.add(inside);

  /** Hair or brows: one of the files in public/hair at a time. */
  function slot(styles: HairStyle[], prefix: string, material: THREE.Material) {
    let wanted = '', mesh: THREE.SkinnedMesh | undefined;
    const it = {
      shade: undefined as Uint8Array | undefined, // what it leaves of the light on the skin
      fit() {},
      async set(id: string) {
        wanted = id;
        let made: ReturnType<typeof build> | undefined;
        if (id !== 'none' && styles.some(s => s.id === id)) {
          const data = await load(prefix + id).catch(error => { if (wanted === id) throw error; });
          if (wanted !== id) return; // somebody was faster
          made = build(data!, material);
        }
        mesh?.removeFromParent();
        mesh?.geometry.dispose();
        mesh = made?.mesh;
        if (mesh) skin.parent!.add(mesh);
        it.shade = made?.shade;
        it.fit = made?.fit ?? (() => {});
        for (let i = 0; i < tint.array.length; i++) tint.array[i] = own[i] * slots.reduce((light, s) => light * (s.shade ? s.shade[i / 3 | 0] / 255 : 1), 1);
        tint.needsUpdate = true;
      },
    };
    return it;
  }

  function build(data: ArrayBuffer, material: THREE.Material) {
    const { nodes, near, rest, color, index, skin: shade, ties } = unpack(data), { which, weight } = ties ?? tie(rest, near);
    const geometry = new THREE.BufferGeometry(), n = rest.length / 3, places = Uint16Array.from(which, j => nodes[j]);
    const position = new THREE.BufferAttribute(new Float32Array(3 * n), 3), above = carry(near, which, weight, new Float32Array(3 * n));
    above.forEach((x, i) => { above[i] = rest[i] - x; });
    // ponytail: the normals stay those of the rest head, a few degrees off on the widest one.
    geometry.setAttribute('position', new THREE.BufferAttribute(rest, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    geometry.setAttribute('position', position);
    geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));

    // It turns like the skin below it. But what hangs free swings with the head, and long hair stays behind more and
    // more down to where it lies on the shoulders, or they would cut into it.
    const bones = skin.geometry.getAttribute('skinWeight'), skinIndex = new Uint8Array(4 * n), skinWeight = new Float32Array(4 * n);
    let low = Infinity;
    for (let i = 1; i < rest.length; i += 3) low = Math.min(low, rest[i]);
    const stays = 1 - smoothstep(low, 0.1, 0.16);
    for (let i = 0; i < n; i++) {
      const j = 4 * i, y = rest[3 * i + 1], k = 3 * which[j];
      let head = 0;
      for (let q = j; q < j + 4; q++) head += weight[q] * bones.getY(places[q]);
      const away = Math.hypot(rest[3 * i] - near[k], y - near[k + 1], rest[3 * i + 2] - near[k + 2]);
      const free = Math.max(smoothstep(away, 0.01, 0.025), low < 0.2 ? 1 - smoothstep(y, 0.205, 0.225) : 0);
      head += free * (1 - stays * clamp((0.215 - y) / 0.065, 0, 1) - head);
      skinIndex[j + 1] = 1; skinWeight[j] = 1 - head; skinWeight[j + 1] = head;
    }
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));

    // Brows borrow the morphs that move the skin below them, those of less than 0.1 mm left out.
    const morphs = ties ? skin.geometry.morphAttributes.position!.flatMap((m, i) =>
      nodes.some(v => Math.hypot(m.getX(v), m.getY(v), m.getZ(v)) > 1e-4) ? { m, i } : []) : [];
    if (ties) {
      geometry.morphTargetsRelative = true;
      geometry.morphAttributes.position = morphs.map(({ m }) => new THREE.BufferAttribute(carry(m.array, places, weight, new Float32Array(3 * n)), 3));
    }
    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.bind(skin.skeleton, skin.bindMatrix);
    if (ties) mesh.onBeforeRender = () => morphs.forEach(({ i }, k) => { mesh.morphTargetInfluences![k] = skin.morphTargetInfluences![i]; });

    const fit = () => { carry(now, places, weight, position.array as Float32Array, above); position.needsUpdate = true; };
    fit();
    return { mesh, shade, fit };
  }

  const materials = [clay('hair'), clay('brows')];
  const slots = [slot(HAIR, '', materials[0]), slot(BROWS, 'brows-', materials[1])];
  const setColor = (hex: string) => {
    const color = new THREE.Color(hex);
    color.multiplyScalar(Math.min(1, 0.6 / Math.max(color.r, color.g, color.b))); // the lights would burn out white hair
    materials[0].color.copy(color);
    materials[1].color.copy(color).multiplyScalar(0.8);
  };
  setColor('#4a2c20');
  return { setStyle: slots[0].set, setBrows: slots[1].set, setColor, refit() { for (const s of slots) s.fit(); } };
}
