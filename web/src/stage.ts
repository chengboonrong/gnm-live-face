// Shared scene: renderer, framed camera, studio lights, orbit controls, FPS readout.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export interface Stage {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  renderer: THREE.WebGLRenderer;
  /** Moves the camera to where this group of sliders (or 'Hair') shows best; no group is the view it started with, and
   *  further away if the hair is high. */
  focus(group?: string): void;
  /** Start the render loop; onFrame gets the frame delta in seconds before each render. */
  run(onFrame?: (dtSec: number) => void): void;
}

// Where a group shows best: degrees around the face and up, what to look at and how much of the head has to fit in,
// in metres and as the face sees it.
interface View { yaw: number; pitch: number; at: [number, number, number]; width: number; height: number }
const VIEWS: Record<string, View> = {
  Face: { yaw: 0, pitch: 2, at: [0, 0.285, 0.03], width: 0.22, height: 0.28 },
  Hair: { yaw: 35, pitch: 16, at: [0, 0.312, 0.01], width: 0.3, height: 0.33 },
  Brows: { yaw: 0, pitch: 0, at: [0, 0.313, 0.1], width: 0.15, height: 0.1 },
  Eyes: { yaw: 0, pitch: 0, at: [0, 0.303, 0.1], width: 0.125, height: 0.08 },
  Nose: { yaw: 38, pitch: 0, at: [0, 0.275, 0.115], width: 0.1, height: 0.095 },
  Mouth: { yaw: 0, pitch: 0, at: [0, 0.236, 0.11], width: 0.1, height: 0.09 },
  Ears: { yaw: 90, pitch: 2, at: [0.08, 0.275, 0.017], width: 0.1, height: 0.1 },
};
const MOVE = 550; // ms

/** What to look at for this group and from how far, both in the world, so that it fills the part of the window that nothing
 *  covers: the camera's view offset is half of what does. `side` is 1 for the face's own left and -1 for its right. */
export function place(group: string, side: number, camera: THREE.PerspectiveCamera, face: THREE.Object3D) {
  const { yaw, pitch, at: [x, y, z], width, height } = VIEWS[group], { fullWidth, fullHeight, offsetX, offsetY } = camera.view!;
  const high = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / fullHeight; // of a pixel, at a distance of 1
  const distance = Math.max(width / high / (fullWidth - 2 * Math.abs(offsetX)), height / high / (fullHeight - 2 * Math.abs(offsetY)));
  const offset = new THREE.Vector3().setFromSphericalCoords(distance, THREE.MathUtils.degToRad(90 - pitch), THREE.MathUtils.degToRad(side * yaw));
  return { target: face.localToWorld(new THREE.Vector3(side * x, y, z)), offset: offset.applyQuaternion(face.getWorldQuaternion(new THREE.Quaternion())) };
}

export function createStage(canvas: HTMLCanvasElement, panelWidth = 340): Stage {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.01, 5);
  camera.position.set(0.33, 0.30, 0.62);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.26, 0.028);
  controls.enableDamping = true;
  controls.minDistance = 0.18;
  controls.maxDistance = 1.8;

  function resize() {
    const { innerWidth: width, innerHeight: height } = window;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(width, height);
    // Leave the panel clear while keeping a full-window orbit surface.
    const panel = width >= 760 ? panelWidth : 0;
    const aspect = (width - panel) / height;
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(0.25 * Math.max(1, 0.92 / aspect)));
    camera.setViewOffset(width, height, panel / 2, camera.view?.offsetY ?? 0, width, height); // the page may have lifted the picture
  }
  resize();
  window.addEventListener('resize', resize);

  const first = { target: controls.target.clone(), offset: camera.position.clone().sub(controls.target) };
  /** The view it started with, with as much room above the hair as the bald head has. */
  function whole() {
    let top = 0;
    scene.traverse(part => {
      if (!(part instanceof THREE.SkinnedMesh)) return;
      const { array } = part.geometry.getAttribute('position');
      for (let i = 1; i < array.length; i += 3) top = Math.max(top, array[i]);
    });
    const more = Math.max(0, top - 0.408), target = first.target.clone();
    target.y += more / 2;
    return { target, offset: first.offset.clone().multiplyScalar(1 + more / 0.34) }; // 0.34 m fit into the window
  }
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  let move: ((ms: number) => void) | undefined;
  controls.addEventListener('start', () => { move = undefined; });

  function focus(group?: string) {
    controls.saveState(); // A view that is still turning stops here.
    controls.reset();
    const target = controls.target.clone(), from = new THREE.Spherical().setFromVector3(camera.position.clone().sub(target));
    const face = scene.getObjectByName('neck')?.parent ?? scene; // the neck does not turn with the head
    // From the side on which we are already; from the front, where the light comes from.
    const side = face.worldToLocal(camera.position.clone()).x > 0.05 ? 1 : -1, all = whole();
    const began = performance.now();

    move = now => {
      const to = group && group in VIEWS ? place(group, side, camera, face) : all; // each time: the page may be moving the picture
      const done = calm.matches ? 1 : 1 - Math.max(0, 1 - (now - began) / MOVE) ** 3, end = new THREE.Spherical().setFromVector3(to.offset);
      const turn = THREE.MathUtils.euclideanModulo(end.theta - from.theta + Math.PI, 2 * Math.PI) - Math.PI; // the short way round
      controls.target.lerpVectors(target, to.target, done);
      camera.position.setFromSphericalCoords(
        THREE.MathUtils.lerp(from.radius, end.radius, done), THREE.MathUtils.lerp(from.phi, end.phi, done), from.theta + turn * done,
      ).add(controls.target);
      if (now - began > MOVE) move = undefined;
    };
  }

  const room = new RoomEnvironment();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  scene.environmentIntensity = 0.42;
  pmrem.dispose();
  room.dispose();

  function light(color: number, intensity: number, x: number, y: number, z: number) {
    const source = new THREE.DirectionalLight(color, intensity);
    source.position.set(x, y, z);
    scene.add(source);
  }
  light(0xffecd9, 2.1, -3, 4, 4);
  light(0xe3efff, 0.65, 4, 2, 2);
  light(0xfff1dc, 2.8, 2, 3, -4);

  return {
    scene, camera, controls, renderer,
    focus,
    run(onFrame) {
      const fps = document.querySelector('#fps');
      let start = performance.now();
      let last = start;
      let frames = 0;
      renderer.setAnimationLoop(time => {
        onFrame?.((time - last) / 1000);
        last = time;
        if (controls.enabled) move?.(performance.now());
        else move = undefined; // someone has hold of the face
        controls.update();
        renderer.render(scene, camera);
        frames++;
        if (fps && time - start >= 1000) {
          fps.textContent = Math.round(frames * 1000 / (time - start)) + ' FPS';
          start = time;
          frames = 0;
        }
      });
    },
  };
}
