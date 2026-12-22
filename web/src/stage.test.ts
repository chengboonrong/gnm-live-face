import * as THREE from 'three';
import { expect, test } from 'vitest';
import { place } from './stage';

// Where well-known places are on the head, in metres.
const seen: Record<string, [number, number, number][]> = {
  Face: [[0, 0.4, 0], [0, 0.19, 0.12], [0.08, 0.28, 0], [-0.08, 0.28, 0]],
  Brows: [[0.05, 0.32, 0.1], [-0.05, 0.32, 0.1]],
  Eyes: [[0.046, 0.303, 0.1], [-0.046, 0.303, 0.1]],
  Nose: [[0, 0.268, 0.147], [0, 0.305, 0.12]],
  Mouth: [[0.027, 0.236, 0.12], [-0.027, 0.236, 0.12]],
  Ears: [[0.085, 0.31, -0.005], [0.08, 0.25, 0.012]],
};
const windows = {
  desktop: { width: 1440, height: 900, right: 340, below: 0 },
  phone: { width: 390, height: 844, right: 0, below: 440 }, // the panel lies over the lower half
};

for (const [name, { width, height, right, below }] of Object.entries(windows)) test(`every group fills the free part of a ${name}`, () => {
  const camera = new THREE.PerspectiveCamera(28 * (name === 'phone' ? 1.9 : 1), width / height, 0.01, 5), face = new THREE.Object3D();
  camera.setViewOffset(width, height, right / 2, below / 2, width, height);
  face.rotation.y = 0.5; // it looks at the camera that the page starts with
  face.updateMatrixWorld();
  for (const [group, places] of Object.entries(seen)) {
    const { target, offset } = place(group, 1, camera, face);
    camera.position.copy(target).add(offset);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    const pixel = (p: THREE.Vector3) => {
      const { x, y } = p.clone().project(camera);
      return [(x + 1) / 2 * width, (1 - y) / 2 * height];
    };
    const [x, y] = pixel(target), free = [width - right, height - below];
    expect(x).toBeCloseTo(free[0] / 2, 3); // in the middle of what is free
    expect(y).toBeCloseTo(free[1] / 2, 3);
    const spots = places.map(p => pixel(face.localToWorld(new THREE.Vector3(...p))));
    for (const spot of spots) spot.forEach((v, i) => {
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(free[i]);
    });
    const size = [0, 1].map(i => (Math.max(...spots.map(s => s[i])) - Math.min(...spots.map(s => s[i]))) / free[i]);
    expect(Math.max(...size), group).toBeGreaterThan(0.35); // and close
  }
});

test('looks at the ear on the side that was asked for', () => {
  const camera = new THREE.PerspectiveCamera(28, 1.6, 0.01, 5), face = new THREE.Object3D();
  camera.setViewOffset(1440, 900, 0, 0, 1440, 900);
  for (const side of [1, -1]) {
    const { target, offset } = place('Ears', side, camera, face);
    expect(Math.sign(target.x)).toBe(side);
    expect(offset.x * side).toBeGreaterThan(0.1);
  }
});
