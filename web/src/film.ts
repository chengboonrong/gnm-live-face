// The scripted film performance. Every frame is a pure function of its index
// (fixed 1/60 s step, seeded life), so film/record.py can render it offline.
// Opened in a browser it plays in real time: click the picture to start.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { loadFace, type Face } from './face';
import { createLife, type LifeState, type Mood } from './life';
import { samplePhones, type Phone } from './lipsync/phones';
import { Mixer } from './mixer';

type V3 = [number, number, number];
interface Shot { t: number; from: V3; to: V3; at: V3; atTo?: V3; fov: number }

const FPS = 60;
const LIP_LEAD = 0.02; // s; lips read as in sync when they are a hair early, never late
const SETTLED = 31.4; // the last camera move ends as he says "shelf"; film.py puts one under him
const LIVE_CUT = 22.9; // seconds; the live capture is edited in here

// After "I'm trying all of them" every one of the 68 channels really does take a turn.
const SWEEP = { from: 16.62, spread: 1.45, pulse: 0.3, peak: 0.75 };

// Metres. The face looks along +Z; eyes are near y 0.29, mouth near y 0.22.
const SHOTS: Shot[] = [
  { t: 0, from: [0.30, 0.30, 0.62], to: [0.22, 0.29, 0.56], at: [0, 0.262, 0.02], fov: 28 },
  { t: 3.9, from: [0.05, 0.28, 0.36], to: [0.03, 0.28, 0.34], at: [0, 0.272, 0.06], fov: 28 },
  { t: 6.5, from: [-0.26, 0.27, 0.72], to: [-0.20, 0.27, 0.68], at: [0, 0.262, 0.02], fov: 28 },
  { t: 10.5, from: [0.13, 0.225, 0.25], to: [0.10, 0.225, 0.24], at: [0, 0.226, 0.07], fov: 28 },
  { t: 13.0, from: [0.10, 0.28, 0.78], to: [0.16, 0.28, 0.74], at: [0.12, 0.255, 0.02], fov: 28 },
  { t: 18.6, from: [0.02, 0.28, 0.72], to: [0.01, 0.28, 0.62], at: [0, 0.268, 0.03], fov: 28 },
  { t: LIVE_CUT, from: [0.24, 0.28, 0.66], to: [0.19, 0.28, 0.62], at: [0, 0.268, 0.02], fov: 28 },
  { t: 28.4, from: [0.0, 0.28, 0.62], to: [0.0, 0.27, 1.08], at: [0, 0.262, 0.03], atTo: [0, 0.236, 0.03], fov: 28 },
];
const MOODS: [number, Mood, number][] = [
  [0, 'neutral', 1], [2.85, 'surprised', 1], [4.1, 'curious', 1], [7.9, 'amused', 0.8], [10.5, 'amused', 0.7],
  [13.0, 'curious', 0.8], [15.3, 'amused', 0.7], [18.6, 'curious', 0.7], [LIVE_CUT, 'neutral', 1],
  [25.8, 'amused', 1], [28.6, 'curious', 1], [31.8, 'neutral', 1],
];

/** Last entry at or before t. Lists start at 0 and are sorted. */
function current<T>(list: readonly T[], t: number, start: (x: T) => number): T {
  let found = list[0];
  for (const x of list) if (start(x) <= t + 1e-6) found = x;
  return found;
}
const ease = (x: number) => { const u = Math.max(0, Math.min(1, x)); return u * u * (3 - 2 * u); };

async function main() {
  const canvas = document.querySelector('canvas')!;
  const status = document.querySelector<HTMLElement>('#status')!;
  const params = new URLSearchParams(location.search);
  const voice: { duration: number; lines: { t0: number; t1: number }[] } =
    await (await fetch('/film/voice.json')).json();
  const phones: Phone[] = await (await fetch('/film/phones.json')).json();
  const frames = Math.round(voice.duration * FPS);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(1920, 1080, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 16 / 9, 0.01, 5);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const light = (color: number, position: V3) => {
    const l = new THREE.DirectionalLight(color, 0);
    l.position.set(...position);
    l.target.position.set(0, 0.25, 0);
    scene.add(l, l.target);
    return l;
  };
  const key = light(0xffe6cc, [-1.15, 1.0, 0.85]);
  const fill = light(0xcfdcff, [1.2, 0.3, 0.8]);
  const rim = light(0xffd9ae, [0.9, 0.7, -1.0]);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  Object.assign(key.shadow.camera, { left: -0.22, right: 0.22, top: 0.22, bottom: -0.28, near: 0.5, far: 3 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.0012;
  key.shadow.radius = 5;

  const face = await loadFace('/gnm_head.glb');
  if (params.get('look') === 'porcelain') face.setLook('porcelain');
  face.root.traverse(o => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true; });
  scene.add(face.root);

  // Life assumes the camera is straight ahead. The film moves it, so add the
  // turn of the head and the angle to the lens on top of what life asks for.
  const turn = { yaw: 0, pitch: 0, roll: 0, eyeYaw: 0, eyePitch: 0 };
  const directed: Face = {
    ...face,
    setHead: (y, p, r) => face.setHead(y + turn.yaw, p + turn.pitch, r + turn.roll),
    setGaze: (y, p) => face.setGaze(y + turn.eyeYaw, p + turn.eyePitch),
  };
  const mixer = new Mixer(face);
  const lips = samplePhones(phones, -1, {});
  const asleep = { eyes_closed_l: 1, eyes_closed_r: 1 };
  mixer.setLayer('lips', lips, 0); // already smooth; more smoothing would only make it late
  mixer.setLayer('asleep', asleep, 0);
  // Life moves the lids for its own small glances only; this layer follows the turn to the lens.
  const lids = Object.fromEntries(['left', 'right', 'up', 'down'].flatMap(d => [[`eyes_look_${d}_l`, 0], [`eyes_look_${d}_r`, 0]]));
  mixer.setLayer('lids', lids, 0);
  const sweep: Record<string, number> = Object.fromEntries(face.names.map(n => [n, 0]));
  mixer.setLayer('sweep', sweep, 0);
  // Pulled both ways at once the lips collapse through the teeth, so keep these two apart
  // (and small: a full pull shows a tooth through the corner).
  const sweepOrder = ['mouth_right', ...face.names.filter(n => n !== 'mouth_right')];
  let seed = 7;
  const life = createLife(directed, mixer, () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32);
  const trace: number[][] = [];
  const pose: number[][] = []; // everything else that moves, for the determinism check
  const bones = ['head', 'left_eye', 'right_eye'].map(n => face.root.getObjectByName(n)!);
  let frame = -1;

  function step() {
    frame++;
    const t = frame / FPS;

    // Wake up: lights first, then the lids in two tries, then the head comes up.
    const lit = ease((t - 0.35) / 1.7);
    rim.intensity = 4.2 * ease((t - 0.05) / 0.9);
    rim.position.x = 0.9 + 0.9 * (1 - ease(t / 1.6));
    key.intensity = 2.7 * lit;
    fill.intensity = 0.22 * lit;
    scene.environmentIntensity = 0.16 * lit;
    const wake = 0.35 * ease((t - 1.75) / 0.25) * (1 - ease((t - 2.05) / 0.15)) + ease((t - 2.4) / 0.32);
    asleep.eyes_closed_l = asleep.eyes_closed_r = 1 - Math.min(1, wake);
    const drowsy = 1 - ease((t - 1.9) / 1.15);

    const shot = current(SHOTS, t, s => s.t);
    const next = SHOTS[SHOTS.indexOf(shot) + 1]?.t ?? SETTLED;
    const k = ease((t - shot.t) / (next - shot.t));
    camera.fov = shot.fov;
    camera.position.set(...shot.from).lerp(new THREE.Vector3(...shot.to), k);
    camera.lookAt(new THREE.Vector3(...shot.at).lerp(new THREE.Vector3(...(shot.atTo ?? shot.at)), k));
    camera.updateProjectionMatrix();

    // The head goes a third of the way to the lens and the eyes finish the turn.
    const lensYaw = Math.atan2(camera.position.x, camera.position.z - 0.06);
    const lensPitch = Math.atan2(camera.position.y - 0.285, Math.hypot(camera.position.x, camera.position.z - 0.06));
    turn.yaw = lensYaw * 0.35 * (1 - drowsy);
    turn.pitch = -0.2 * drowsy;
    turn.roll = 0.05 * drowsy;
    turn.eyeYaw = lensYaw - turn.yaw;
    turn.eyePitch = lensPitch - turn.pitch * (1 - drowsy);

    sweepOrder.forEach((name, i) => {
      const x = (t - SWEEP.from - SWEEP.spread * i / sweepOrder.length) / SWEEP.pulse;
      sweep[name] = x > 0 && x < 1 ? (name.startsWith('mouth_') ? 0.4 : SWEEP.peak) * Math.sin(Math.PI * x) ** 2 : 0;
    });
    // The tongue needs an open jaw; shut, it cuts through the lower lip.
    const slot = (name: string) => SWEEP.from + SWEEP.spread * sweepOrder.indexOf(name) / sweepOrder.length;
    const open = ease((t - slot('upper_lid_raiser_l')) / 0.14) * (1 - ease((t - slot('tongue_down') - 0.18) / 0.16));
    sweep.jaw_drop = Math.max(sweep.jaw_drop, 0.55 * open);
    const lidsOpen = 1 - face.getWeights().eyes_closed_l; // last frame's blink is close enough
    const look = { left: turn.eyeYaw / 0.6, right: -turn.eyeYaw / 0.6, up: turn.eyePitch / 0.4, down: -turn.eyePitch / 0.4 };
    for (const [d, v] of Object.entries(look)) lids[`eyes_look_${d}_l`] = lids[`eyes_look_${d}_r`] = lidsOpen * Math.max(0, Math.min(1, v));
    const [, mood, intensity] = current(MOODS, t, m => m[0]);
    life.setMood(mood, intensity);
    const speaking = voice.lines.some(l => t >= l.t0 - 0.05 && t <= l.t1 + 0.1);
    const state: LifeState = speaking ? 'speaking' : t > 21 && t < LIVE_CUT ? 'listening' : 'idle';
    life.setState(state);
    samplePhones(phones, t + LIP_LEAD, lips);
    // A smile stretches the corners and would flatten every round vowel; give way while the lips are round.
    lips.lip_corner_puller_l = lips.lip_corner_puller_r -= 0.45 * lips.lip_pucker_l;
    life.update(1 / FPS, Math.min(1, lips.jaw_drop * 2));
    mixer.update(1 / FPS);
    const weights = face.getWeights();
    pose[frame] = [...bones.flatMap(b => b.quaternion.toArray()), ...camera.position.toArray(), ...camera.quaternion.toArray(), key.intensity, rim.intensity, rim.position.x];
    trace[frame] = face.names.map(n => Math.round(weights[n] * 1000) / 1000);
  }

  /** Steps forward to frame n (never back) and draws it. */
  function seek(n: number) {
    if (n < frame) throw new Error(`Cannot step back from ${frame} to ${n}`);
    while (frame < n) step();
    renderer.render(scene, camera);
  }
  async function png(n: number): Promise<string> {
    seek(n);
    const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/png'));
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }
  Object.assign(window, { film: { frames, fps: FPS, liveCut: LIVE_CUT, names: face.names, face, trace, pose, seek, png } });
  status.textContent = 'Click the picture to play.';
  if (!params.has('record')) seek(Math.min(frames - 1, Math.max(0, Math.round(Number(params.get('t') ?? 0) * FPS) || 0)));

  canvas.onclick = async () => {
    canvas.onclick = null;
    const audio = new Audio('/film/voice.wav');
    audio.currentTime = Math.max(0, frame) / FPS;
    await audio.play();
    renderer.setAnimationLoop(() => seek(Math.max(frame, Math.min(frames - 1, Math.floor(audio.currentTime * FPS)))));
  };
}

main().catch(error => {
  document.querySelector('#status')!.textContent = 'Could not start: ' + error.message;
  console.error(error);
});
