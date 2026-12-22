import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { expect, test, vi } from 'vitest';
import { loadFace } from './face';

test('drives the six GNM meshes and both eye bones from the baked GLB', async () => {
  const { readFileSync } = await vi.importActual<{ readFileSync(path: string): Uint8Array }>('node:fs');
  // Replace only URL transport. parseAsync calls the real GLTFLoader.parse.
  using loader = vi.spyOn(GLTFLoader.prototype, 'loadAsync')
    .mockImplementation(function (this: GLTFLoader, url) {
      return this.parseAsync(new Uint8Array(readFileSync(url)).buffer, '');
    });
  const face = await loadFace('public/gnm_head.glb');
  expect(face.names).toHaveLength(68);
  const meshes: THREE.SkinnedMesh[] = [];
  face.root.traverse(node => {
    if (node instanceof THREE.SkinnedMesh) meshes.push(node);
  });
  expect(meshes).toHaveLength(6);
  face.names.forEach((name, i) => expect(meshes[0].morphTargetDictionary![name]).toBe(i));
  face.setWeights({ jaw_drop: 1 });
  for (const mesh of meshes) {
    const index = mesh.morphTargetDictionary!.jaw_drop;
    expect(mesh.morphTargetInfluences![index]).toBe(1);
  }
  face.setWeights({ tongue_out: 2, lip_pucker_l: -1 });
  expect(face.getWeights()).toMatchObject({ jaw_drop: 1, tongue_out: 1, lip_pucker_l: 0 });
  expect(() => face.setWeights({ missing: 1 })).toThrow(/missing/);
  expect(() => face.setWeights({ jaw_drop: 0.2, missing: 1 })).toThrow(/missing/);
  expect(face.getWeights().jaw_drop).toBe(1); // nothing applied when any key is unknown
  face.setWeights({ jaw_drop: undefined });
  expect(face.getWeights().jaw_drop).toBe(1); // undefined leaves it unchanged

  const eyes = ['left_eye', 'right_eye'].map(name => meshes[0].skeleton.getBoneByName(name)!);
  const before = eyes.map(eye => eye.quaternion.clone());
  face.setGaze(1, -1);
  eyes.forEach((eye, i) => {
    expect(eye.quaternion.equals(before[i])).toBe(false);
    expect(eye.rotation.y).toBe(0.6);
    expect(eye.rotation.x).toBe(0.4); // pitch -1 clamps to -0.4 (down), stored negated
  });
  // Direction convention, checked on the eye's +Z forward axis in world space.
  const forward = () => new THREE.Vector3(0, 0, 1).applyQuaternion(eyes[0].getWorldQuaternion(new THREE.Quaternion()));
  face.setGaze(0, 0.3);
  face.root.updateMatrixWorld(true);
  expect(forward().y).toBeGreaterThan(0.2); // positive pitch looks up
  face.setGaze(0.3, 0);
  face.root.updateMatrixWorld(true);
  expect(forward().x).toBeGreaterThan(0.2); // positive yaw turns to the face's own left (+X)

  face.setGaze(NaN, Infinity);
  face.setHead(NaN, 0, NaN);
  const head = meshes[0].skeleton.getBoneByName('head')!;
  for (const bone of [...eyes, head]) expect(bone.quaternion.toArray().every(Number.isFinite)).toBe(true);

  const skin = meshes.find(mesh => (mesh.material as THREE.Material).name === 'skin')!;
  face.setLook('porcelain');
  expect(skin.material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  face.setLook('clay');
  expect(skin.material).toBeInstanceOf(THREE.MeshStandardMaterial);
  expect(skin.material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
});
