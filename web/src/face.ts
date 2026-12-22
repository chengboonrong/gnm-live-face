import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

type Look = 'clay' | 'porcelain';

export interface Face {
  readonly root: THREE.Object3D;
  readonly names: readonly string[];
  setWeights(w: Partial<Record<string, number>>): void;
  getWeights(): Record<string, number>;
  /** Positive yaw turns toward the face's own left (viewer's right); positive pitch looks up. */
  setGaze(yawRad: number, pitchRad: number): void;
  /** Same yaw/pitch convention as setGaze; positive roll tilts the top of the head to its own right. */
  setHead(yawRad: number, pitchRad: number, rollRad: number): void;
  setLook(look: Look): void;
}

function materialFor(name: string, look: Look) {
  const clay = look === 'clay';
  switch (name) {
    case 'left_eye':
    case 'right_eye':
      return new THREE.MeshStandardMaterial({
        name, color: clay ? 0xe3ae89 : 0xf2f2ed, vertexColors: true, roughness: 0.22,
      });
    // Vertex shade dims diffuse only; keep highlights low so back teeth do not sparkle.
    case 'upper_teeth_and_gums':
    case 'lower_teeth_and_gums':
      return new THREE.MeshPhysicalMaterial({
        name, color: clay ? 0xd69874 : 0xe0dacf, vertexColors: true, roughness: 0.45, specularIntensity: 0.1,
      });
    case 'tongue':
      return new THREE.MeshPhysicalMaterial({
        name, color: clay ? 0x934837 : 0xc79b95, vertexColors: true, roughness: 0.58, specularIntensity: 0.1,
      });
    case 'skin':
      return clay
        ? new THREE.MeshStandardMaterial({ name, color: 0xc16c49, vertexColors: true, roughness: 0.94 })
        : new THREE.MeshPhysicalMaterial({
            name, color: 0xfaf9f5, vertexColors: true, roughness: 0.32, clearcoat: 0.85, clearcoatRoughness: 0.18,
          });
    default:
      throw new Error(`Unknown face material: ${name}`);
  }
}

// A single dark inlay on the +Z cap moves with the skinned eye.
function addIris(geometry: THREE.BufferGeometry) {
  geometry.computeBoundingBox();
  const center = geometry.boundingBox!.getCenter(new THREE.Vector3());
  const position = geometry.getAttribute('position');
  const colors = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; i++) {
    const r = Math.hypot(position.getX(i) - center.x, position.getY(i) - center.y);
    const shade = position.getZ(i) > center.z && r < 0.006 ? 0.09 : 1;
    colors.setXYZ(i, shade, shade, shade);
  }
  geometry.setAttribute('color', colors);
}

// Nothing else blocks light inside the mouth, so bake the falloff per vertex:
// skin darkens with its depth behind the outer face, teeth and tongue with
// their distance back from the front teeth. Rest pose, metres.
function addMouthShade(geometry: THREE.BufferGeometry, skin: boolean) {
  const position = geometry.getAttribute('position');
  const cell = (v: number) => Math.round(v / 0.002);
  const inMouth = (i: number) => Math.abs(position.getX(i)) < 0.045
    && position.getY(i) > 0.2 && position.getY(i) < 0.262 && position.getZ(i) > 0; // z > 0 leaves out the nape
  const front = new Map<string, number>();
  if (skin) for (let i = 0; i < position.count; i++) {
    if (!inMouth(i)) continue;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const id = `${cell(position.getX(i)) + dx},${cell(position.getY(i)) + dy}`;
      front.set(id, Math.max(front.get(id) ?? -1, position.getZ(i)));
    }
  }
  const colors = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; i++) {
    let dark = 0;
    if (!skin) dark = THREE.MathUtils.smoothstep(0.122 - position.getZ(i), 0, 0.032);
    // Skin this high and this far forward is the base of the nose, not the mouth.
    else if (inMouth(i) && !(position.getY(i) > 0.254 && position.getZ(i) > 0.12)) {
      const surface = front.get(`${cell(position.getX(i))},${cell(position.getY(i))}`)!;
      dark = THREE.MathUtils.smoothstep(surface - position.getZ(i), 0.005, 0.02);
    }
    const shade = 1 - 0.93 * dark;
    colors.setXYZ(i, shade, shade, shade);
  }
  geometry.setAttribute('color', colors);
}

// One bad frame (e.g. 0/0 in smoothing) must not blank the whole face.
const finite = (x: number) => (Number.isFinite(x) ? x : 0);

export async function loadFace(url: string): Promise<Face> {
  const { scene: root } = await new GLTFLoader().loadAsync(url);
  const meshes: THREE.SkinnedMesh[] = [];
  root.traverse(node => {
    if (node instanceof THREE.SkinnedMesh) meshes.push(node);
  });

  const { skeleton } = meshes[0];
  const dictionary = meshes[0].morphTargetDictionary!;
  const names = Object.keys(dictionary).sort((a, b) => dictionary[a] - dictionary[b]);
  const influences = meshes.map(mesh => mesh.morphTargetInfluences!);
  const head = skeleton.getBoneByName('head')!;
  const eyes = [skeleton.getBoneByName('left_eye')!, skeleton.getBoneByName('right_eye')!];
  const parts = meshes.map(mesh => {
    const { name } = mesh.material as THREE.Material;
    if (name.endsWith('_eye')) addIris(mesh.geometry);
    else addMouthShade(mesh.geometry, name === 'skin');
    return { mesh, clay: materialFor(name, 'clay'), porcelain: materialFor(name, 'porcelain') };
  });

  function setLook(look: Look) {
    for (const part of parts) part.mesh.material = part[look];
  }
  setLook('clay');

  return {
    root,
    names,
    setLook,
    // Called every frame by the mixer: no allocation, validate all keys before writing any,
    // undefined = leave unchanged, NaN = 0.
    setWeights(w) {
      for (const name in w) {
        if (!Object.hasOwn(dictionary, name)) throw new Error(`Unknown morph: ${name}`);
      }
      for (const name in w) {
        const value = w[name];
        if (value === undefined) continue;
        const weight = THREE.MathUtils.clamp(value || 0, 0, 1);
        const index = dictionary[name];
        for (const target of influences) target[index] = weight;
      }
    },
    getWeights() {
      return Object.fromEntries(names.map((name, i) => [name, influences[0][i]]));
    },
    setGaze(yawRad, pitchRad) {
      const yaw = THREE.MathUtils.clamp(finite(yawRad), -0.6, 0.6);
      const pitch = THREE.MathUtils.clamp(finite(pitchRad), -0.4, 0.4);
      // three.js +X rotation tips a +Z-facing object down, so negate for "positive = up".
      for (const eye of eyes) eye.rotation.set(-pitch, yaw, 0, 'YXZ');
    },
    setHead(yawRad, pitchRad, rollRad) {
      head.rotation.set(-finite(pitchRad), finite(yawRad), finite(rollRad), 'YXZ');
    },
  };
}
