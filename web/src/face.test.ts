import * as THREE from 'three';
import { expect, test, vi } from 'vitest';
import { readFace } from './face.fixture';

test('drives the six GNM meshes and both eye bones from the baked GLB', async () => {
  const face = await readFace();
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
  face.setWeights({ tongue_out: 3, lip_pucker_l: -1 });
  expect(face.getWeights()).toMatchObject({ jaw_drop: 1, tongue_out: 2, lip_pucker_l: 0 });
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

test('stretches morphs for another shape without telling whoever sets them', async () => {
  const face = await readFace(), { morphTargetDictionary, morphTargetInfluences } = face.parts[0];
  const real = () => morphTargetInfluences![morphTargetDictionary!.eyes_closed_l];
  face.setWeights({ eyes_closed_l: 0.5 });
  face.stretch({ eyes_closed_l: 1.2 });
  expect(real()).toBeCloseTo(0.6, 6); // at once, not only from the next frame on
  expect(face.getWeights().eyes_closed_l).toBe(0.5);
  face.setWeights({ eyes_closed_l: 1 });
  expect(real()).toBeCloseTo(1.2, 6);
  expect(face.getWeights().eyes_closed_l).toBe(1);
});

test('keeps the head still while it is held, and eases back when it is let go', async () => {
  const face = await readFace(), { quaternion } = face.parts[0].skeleton.getBoneByName('head')!;
  using clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
  const turned = (yaw: number) => quaternion.angleTo(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0)));
  face.setHead(0.2, 0, 0);
  expect(turned(0.2)).toBeCloseTo(0, 6);
  face.hold(true);
  face.setHead(-0.3, 0, 0);
  expect(turned(0.2)).toBeCloseTo(0, 6);
  face.hold(false);
  face.setHead(-0.3, 0, 0);
  expect(turned(0.2)).toBeCloseTo(0, 6); // no jump
  clock.mockReturnValue(1250);
  face.setHead(-0.3, 0, 0);
  expect(turned(-0.05)).toBeCloseTo(0, 6); // half way
  clock.mockReturnValue(1500);
  face.setHead(-0.3, 0, 0);
  expect(turned(-0.3)).toBeCloseTo(0, 6);
});

test('knows where the iris is: 12 mm across, in the middle of each eye', async () => {
  const face = await readFace();
  for (const name of ['left_eye', 'right_eye']) {
    const { geometry } = face.parts.find(p => (p.material as THREE.Material).name === name)!, { position, iris } = geometry.attributes;
    const { x, y } = new THREE.Box3().setFromBufferAttribute(position as THREE.BufferAttribute).getCenter(new THREE.Vector3());
    // All along the edges: what is drawn between two vertices is between their places on the iris.
    const at = (of: typeof iris, k: number, s: number) => new THREE.Vector2().fromBufferAttribute(of as THREE.BufferAttribute, geometry.index!.getX(k))
      .lerp(new THREE.Vector2().fromBufferAttribute(of as THREE.BufferAttribute, geometry.index!.getX(k % 3 < 2 ? k + 1 : k - 2)), s);
    let inside = 0, wrong = 0;
    for (let k = 0; k < geometry.index!.count; k++) for (let s = 0; s < 1; s += 0.1) {
      const off = at(position, k, s).distanceTo(new THREE.Vector2(x, y)) / 0.006, is = at(iris, k, s).length();
      if (off < 0.99) inside++;
      if (off < 0.99 ? is >= 1 : off > 1.01 && is < 1) wrong++;
    }
    expect(inside).toBeGreaterThan(1000);
    expect(wrong).toBe(0);
  }
});
