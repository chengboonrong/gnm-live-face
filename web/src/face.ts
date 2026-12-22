import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

type Look = 'clay' | 'porcelain';

export interface Face {
  readonly root: THREE.Object3D;
  readonly names: readonly string[];
  /** Skin, eyes, teeth and tongue, in the order of the file; the material's name says which. They share one skeleton. */
  readonly parts: readonly THREE.SkinnedMesh[];
  setWeights(w: Partial<Record<string, number>>): void;
  getWeights(): Record<string, number>;
  /** Positive yaw turns toward the face's own left (viewer's right); positive pitch looks up. */
  setGaze(yawRad: number, pitchRad: number): void;
  /** Same yaw/pitch convention as setGaze; positive roll tilts the top of the head to its own right. */
  setHead(yawRad: number, pitchRad: number, rollRad: number): void;
  setLook(look: Look): void;
  /** #rrggbb, for the clay look. */
  setColors(colors: { skin?: string; eyes?: string }): void;
  /** How much further these morphs have to go on a head of this shape; weights are given and read as before. */
  stretch(by: Partial<Record<string, number>>): void;
  /** Held, the head keeps still; let go, it finds its way back to what setHead asks for. */
  hold(on: boolean): void;
  /** Draws a ring on the skin around this point, or takes it away. In metres and at rest: as the shape has it, before morphs and turns. */
  mark(at?: THREE.Vector3, radius?: number): void;
}

function materialFor(name: string, look: Look) {
  const clay = look === 'clay';
  switch (name) {
    case 'left_eye':
    case 'right_eye':
      return new THREE.MeshStandardMaterial({
        name, color: clay ? 0xe3ae89 : 0xf2f2ed, roughness: 0.22,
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

// Where the iris is: x and y from the middle of the eye, 1 at its rim. Kept from the head at rest, so the iris stays
// with an eye that turns, moves or gets bigger. There is one at the back of the ball too, where nobody sees it.
function addIris(geometry: THREE.BufferGeometry) {
  geometry.computeBoundingBox();
  const center = geometry.boundingBox!.getCenter(new THREE.Vector3());
  const position = geometry.getAttribute('position');
  const iris = new THREE.BufferAttribute(new Float32Array(position.count * 2), 2);
  for (let i = 0; i < position.count; i++) iris.setXY(i, (position.getX(i) - center.x) / 0.006, (position.getY(i) - center.y) / 0.006);
  geometry.setAttribute('iris', iris);
}

// The iris, and the ring where the sculptor takes hold, are drawn in the shader and by where a vertex was before
// morphs and bones moved it: so they lie on the surface whatever the face does.
function drawIris(material: THREE.Material, color: THREE.IUniform<THREE.Color>) {
  material.onBeforeCompile = shader => {
    shader.uniforms.irisColor = color;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 iris;\nvarying vec2 vIris;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvIris = iris;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 irisColor;\nvarying vec2 vIris;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float r = length(vIris);
        vec3 dark = 0.09 * diffuse; // The inlay it woke up with: no iris is darker, and the darkest looks just like it.
        vec3 tint = max(irisColor * (0.65 - 0.25 * vIris.y), dark); // the lid keeps light from the upper half
        vec3 pupil = dark * min(1.0, luminance(dark) / luminance(tint));
        tint = mix(tint, pupil, 0.6 * smoothstep(0.72, 0.94, r));
        tint = mix(pupil, tint, smoothstep(0.36, 0.44, r));
        diffuseColor.rgb = mix(tint, diffuse, clamp((r - 0.917) / 0.166, 0.0, 1.0));`);
  };
}
function drawRing(material: THREE.Material, ring: THREE.IUniform<THREE.Vector4>) {
  material.onBeforeCompile = shader => {
    shader.uniforms.ring = ring;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec4 ring; // its middle and radius\nvarying vec3 vRest;')
      .replace('#include <opaque_fragment>', `
        if (ring.w > 0.0) {
          float off = distance(vRest, ring.xyz) - ring.w;
          // Pale on dark clay and dark on pale clay.
          vec3 ink = luminance(diffuseColor.rgb) < 0.4 ? mix(outgoingLight, vec3(1.0, 0.92, 0.84), 0.5) : 0.3 * outgoingLight;
          outgoingLight = mix(ink, outgoingLight, smoothstep(0.6, 1.6, abs(off) / fwidth(off)));
        }
        #include <opaque_fragment>`);
  };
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
  const asked = names.map(() => 0), further = names.map(() => 1);
  const head = skeleton.getBoneByName('head')!;
  const eyes = [skeleton.getBoneByName('left_eye')!, skeleton.getBoneByName('right_eye')!];
  const ring = { value: new THREE.Vector4() }, irisColor = { value: new THREE.Color(0) };
  const parts = meshes.map(mesh => {
    const { name } = mesh.material as THREE.Material, eye = name.endsWith('_eye');
    if (eye) addIris(mesh.geometry);
    else addMouthShade(mesh.geometry, name === 'skin');
    const looks = { clay: materialFor(name, 'clay'), porcelain: materialFor(name, 'porcelain') };
    for (const material of Object.values(looks)) {
      if (eye) drawIris(material, irisColor);
      else if (name === 'skin') drawRing(material, ring);
    }
    return { mesh, ...looks };
  });

  function setLook(look: Look) {
    for (const part of parts) part.mesh.material = part[look];
  }
  setLook('clay');

  function write(index: number) {
    for (const target of influences) target[index] = asked[index] * further[index];
  }

  const turn = new THREE.Quaternion(), heldAt = new THREE.Quaternion(), angles = new THREE.Euler();
  let held = false, letGo = -Infinity;

  return {
    root,
    names,
    parts: meshes,
    setLook,
    setColors({ skin, eyes }) {
      if (skin) parts.find(p => p.clay.name === 'skin')!.clay.color.set(skin);
      if (eyes) irisColor.value.set(eyes);
    },
    stretch(by) {
      for (const name in by) {
        further[dictionary[name]] = by[name]!;
        write(dictionary[name]);
      }
    },
    mark(at, radius = 0) {
      ring.value.set(at?.x ?? 0, at?.y ?? 0, at?.z ?? 0, radius);
    },
    // Called every frame by the mixer: no allocation, validate all keys before writing any,
    // undefined = leave unchanged, NaN = 0. Over 1 only moves further: the morphs are linear.
    setWeights(w) {
      for (const name in w) {
        if (!Object.hasOwn(dictionary, name)) throw new Error(`Unknown morph: ${name}`);
      }
      for (const name in w) {
        const value = w[name];
        if (value === undefined) continue;
        const index = dictionary[name];
        asked[index] = THREE.MathUtils.clamp(value || 0, 0, 2);
        write(index);
      }
    },
    getWeights() {
      return Object.fromEntries(names.map((name, i) => [name, asked[i]]));
    },
    setGaze(yawRad, pitchRad) {
      const yaw = THREE.MathUtils.clamp(finite(yawRad), -0.6, 0.6);
      const pitch = THREE.MathUtils.clamp(finite(pitchRad), -0.4, 0.4);
      // three.js +X rotation tips a +Z-facing object down, so negate for "positive = up".
      for (const eye of eyes) eye.rotation.set(-pitch, yaw, 0, 'YXZ');
    },
    setHead(yawRad, pitchRad, rollRad) {
      if (held) return;
      turn.setFromEuler(angles.set(-finite(pitchRad), finite(yawRad), finite(rollRad), 'YXZ'));
      head.quaternion.slerpQuaternions(heldAt, turn, THREE.MathUtils.smoothstep(performance.now() - letGo, 0, 500));
    },
    hold(on) {
      if (held && !on) letGo = performance.now();
      held = on;
      heldAt.copy(head.quaternion);
    },
  };
}
