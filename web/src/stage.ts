// Shared scene: renderer, framed camera, studio lights, orbit controls, FPS readout.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export interface Stage {
  scene: THREE.Scene;
  /** Start the render loop; onFrame gets the frame delta in seconds before each render. */
  run(onFrame?: (dtSec: number) => void): void;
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
    camera.setViewOffset(width, height, panel / 2, 0, width, height);
  }
  resize();
  window.addEventListener('resize', resize);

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
    scene,
    run(onFrame) {
      const fps = document.querySelector('#fps');
      let start = performance.now();
      let last = start;
      let frames = 0;
      renderer.setAnimationLoop(time => {
        onFrame?.((time - last) / 1000);
        last = time;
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
