// The scripted film performance. Every frame is a pure function of its index
// (fixed 1/60 s step, seeded life), so film/record.py can render it offline.
// Opened in a browser it plays in real time: click the picture to start.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { CLAY, type Character } from './character';
import { loadFace, type Face } from './face';
import { createHair } from './hair';
import HIM from './film-him.json';
import { createLife, type Act, type LifeState } from './life';
import type { HeardPhone } from './lipsync/follow';
import { samplePhones } from './lipsync/phones';
import { Mixer } from './mixer';
import type { Mood } from './mood';
import { createPerformer } from './perform';
import { loadShaper } from './shape';

type V3 = [number, number, number];
/** `shift` slides the picture left and up, in pixels, to make room for type. */
interface Shot { t: number; from: V3; to: V3; at: V3; atTo?: V3; shift?: [number, number]; shiftTo?: [number, number] }

const FPS = 60, FOV = 28;
const LIP_CORNER = 5157; // the vertex of the skin where the closed lips end, on his left
const LIP_LEAD = 0.02; // s; lips read as in sync when they are a hair early, never late

/** Seconds of studio time. film.py gets them together with the trace. */
const beat = (n: number) => 18.2 + 0.65 * n; // counted from where the music lands on "68 of 68"
const CUES = {
  comb: beat(-8), sweep: 16.62, land: beat(0), combEnd: 18.6,
  hair: beat(2), heads: beat(6), own: beat(12),
  page: beat(14), nose: beat(20), // the page itself is shown between these two
  live: 35.9, // the live take is cut in here; it takes no studio time
  leave: 41.4, shelf: 43.9, wake: 45.5, title: 46.8,
};

// After "I'm trying all of them" every one of the 68 channels really does take a turn.
const SWEEP = { spread: 1.45, pulse: 0.3, peak: 0.75 };

// Clay, hair and eyes as in the menus of the live page.
const TERRACOTTA = '#c16c49', RED = '#8f4a36', BUFF = '#d09a72', PORCELAIN = '#d3bba3', STONEWARE = '#948b80', UMBER = '#70432f', COAL = '#40352f';
const BROWN = '#4a2c20', CHESTNUT = '#6b3d26', COPPER = '#964a26', BLOND = '#c0a06c', GREY = '#8f8a83';
const wearing = (hair: string, color: string, more: Partial<Character> = {}, skin = TERRACOTTA, eyes = '#1c120d'): Character =>
  ({ ...CLAY, hair, ...more, colors: { skin, hair: color, eyes } });
const HEADS = [
  wearing('long_straight', BROWN, { base: 'f1', brows: 'soft' }, UMBER, '#754622'),
  wearing('quiff', COPPER, { base: 'm1', brows: 'straight' }, PORCELAIN, '#7c6838'),
  wearing('long_waves', GREY, { base: 'f2', brows: 'arched' }, COAL, '#a86a24'),
  wearing('afro', BROWN, { base: 'm2', brows: 'full' }, RED, '#754622'),
  wearing('bun', BROWN, { base: 'f3', brows: 'soft' }, BUFF, '#7c6838'),
  wearing('side_part', BROWN, { base: 'm3', brows: 'straight' }, STONEWARE, '#4a7391'),
  wearing('lob', CHESTNUT, { base: 'f4', brows: 'arched' }, PORCELAIN, '#4a7391'),
  wearing('buzz', GREY, { base: 'm4', brows: 'full' }, COAL, '#a86a24'),
  wearing('pixie', BLOND, { base: 'f5', brows: 'soft' }, BUFF, '#7c6838'),
  wearing('curls', COPPER, { base: 'm5', brows: 'straight' }, PORCELAIN, '#4f7350'),
  wearing('bob', BROWN, { base: 'f6', brows: 'arched' }, UMBER, '#754622'),
  wearing('crop', '#1d1a18', { base: 'm6', brows: 'full' }, TERRACOTTA, '#4f7350'),
];
const LOOKS: [number, Character][] = [
  [0, CLAY],
  ...[wearing('bob', BROWN), wearing('bun', BLOND), wearing('afro', BROWN), wearing('long_waves', COPPER)].map((c, i): [number, Character] => [beat(2 + i), c]),
  ...HEADS.map((c, i): [number, Character] => [beat(6 + i / 2), c]),
  [CUES.own, HIM], // and at CUES.page what film/capture.py has made of his nose
];

// Metres. The face looks along +Z; eyes are near y 0.29, mouth near y 0.22.
const SHOTS: Shot[] = [
  { t: 0, from: [0.30, 0.30, 0.62], to: [0.22, 0.29, 0.56], at: [0, 0.262, 0.02] },
  { t: 3.9, from: [0.05, 0.28, 0.36], to: [0.03, 0.28, 0.34], at: [0, 0.272, 0.06] },
  { t: 6.5, from: [-0.26, 0.27, 0.72], to: [-0.20, 0.27, 0.68], at: [0, 0.262, 0.02] },
  { t: 10.5, from: [0.13, 0.225, 0.25], to: [0.10, 0.225, 0.24], at: [0, 0.226, 0.07] },
  { t: CUES.comb, from: [0.10, 0.28, 0.78], to: [0.16, 0.28, 0.74], at: [0.12, 0.255, 0.02] },
  { t: CUES.combEnd, from: [-0.16, 0.285, 0.84], to: [0.14, 0.285, 0.82], at: [0, 0.284, 0.02], shift: [330, 0] },
  { t: CUES.own, from: [0.27, 0.28, 0.74], to: [0.24, 0.28, 0.70], at: [0, 0.284, 0.02], shift: [330, 0] },
  { t: CUES.nose, from: [0.17, 0.275, 0.60], to: [0.05, 0.285, 0.70], at: [0, 0.277, 0.03] },
  { t: CUES.live, from: [0.25, 0.285, 0.72], to: [0.20, 0.285, 0.68], at: [0, 0.279, 0.02], shift: [300, 0] },
  { t: CUES.leave, from: [0, 0.285, 0.70], to: [0, 0.27, 2.9], at: [0, 0.279, 0.03], atTo: [0, 0.27, 0.03], shiftTo: [0, -178] },
];
const MOODS: [number, Mood, number][] = [
  [0, 'neutral', 1], [2.85, 'surprised', 1], [4.3, 'curious', 1], [6.7, 'wry', 0.8], [7.9, 'amused', 0.8],
  [13.0, 'curious', 0.8], [15.2, 'amused', 0.7],
  [18.6, 'neutral', 1], [19.6, 'surprised', 0.9], [20.95, 'curious', 0.9], [22.1, 'delighted', 0.8], [26.05, 'wry', 1],
  [CUES.nose, 'neutral', 1], [32.05, 'curious', 0.8],
  [CUES.live, 'neutral', 1], [36.5, 'amused', 0.9], [38.75, 'wry', 1],
  [CUES.leave, 'neutral', 1], [41.95, 'tender', 0.9], [42.75, 'sad', 0.9], [45.6, 'surprised', 0.6], [46.75, 'neutral', 1], [47.6, 'wry', 0.8],
];
const ACTS: [number, Act, number][] = [[19.62, 'wide', 0.8], [20.9, 'tilt', 1], [26.1, 'flash', 1], [31.32, 'brows', 0.8], [31.95, 'blink', 1], [47.55, 'blink', 1]];
/** Where the eyes go instead of the lens: from, to, left, up, and inwards for his own nose. */
const GLANCES: [number, number, number, number, number][] = [
  [19.74, 20.12, 0, 0.34, 0], [21.6, 21.95, 0.1, 0.3, 0],
  [31.35, 31.9, 0, -0.16, 0.42],
  [45.75, 46.15, 0.55, 0, 0], [46.2, 46.6, -0.55, 0, 0],
];

/** Last entry at or before t. Lists start at 0 and are sorted. */
function current<T>(list: readonly T[], t: number, start: (x: T) => number): T {
  let found = list[0];
  for (const x of list) if (start(x) <= t + 1e-6) found = x;
  return found;
}
const ease = (x: number) => { const u = Math.max(0, Math.min(1, x)); return u * u * (3 - 2 * u); };
const seeded = (seed: number) => () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;

/** The lowest point of the bust. */
const foot = (face: Face) => {
  const at = face.parts[0].geometry.getAttribute('position');
  let low = Infinity;
  for (let i = 0; i < at.count; i++) low = Math.min(low, at.getY(i));
  return low;
};

/** A head that can become any other, with a life of its own. Life assumes the camera is straight ahead;
 *  `turn` is the way from there to where the head and the eyes should really go. */
async function cast(random: () => number) {
  const face = await loadFace('/gnm_head.glb'), hair = createHair(face), shaper = await loadShaper(face);
  shaper.onChange(hair.refit);
  const turn = { yaw: 0, pitch: 0, roll: 0, eyeYaw: 0, eyePitch: 0 };
  const directed: Face = {
    ...face,
    setHead: (y, p, r) => face.setHead(y + turn.yaw, p + turn.pitch, r + turn.roll),
    setGaze: (y, p) => face.setGaze(y + turn.eyeYaw, p + turn.eyePitch),
  };
  const mixer = new Mixer(face), life = createLife(directed, mixer, random);
  const asleep = { eyes_closed_l: 1, eyes_closed_r: 1 };
  mixer.setLayer('asleep', asleep, 0);
  // Life moves the lids for its own small glances only; this layer follows the turn to the lens.
  const lids = Object.fromEntries(['left', 'right', 'up', 'down'].flatMap(d => [[`eyes_look_${d}_l`, 0], [`eyes_look_${d}_r`, 0]]));
  mixer.setLayer('lids', lids, 0);
  const clays = new Map<THREE.MeshStandardMaterial, THREE.Color>();
  return {
    face, mixer, life, turn, asleep,
    async wear(c: Character) {
      shaper.set(c.base, c.shape);
      face.setColors(c.colors);
      hair.setColor(c.colors.hair);
      await Promise.all([hair.setStyle(c.hair), hair.setBrows(c.brows)]);
      clays.clear();
      face.root.traverse(o => {
        if (!(o instanceof THREE.Mesh) || !(o.material instanceof THREE.MeshStandardMaterial)) return;
        o.castShadow = o.receiveShadow = true;
        o.onBeforeShadow = o.onBeforeRender as () => void; // the brows take their expression there, and the shadow is drawn first
        clays.set(o.material, o.material.color.clone());
      });
    },
    /** How much of the light reaches it. */
    light(k: number) {
      face.root.visible = k > 0;
      clays.forEach((color, clay) => { clay.color.copy(color).multiplyScalar(k); clay.envMapIntensity = k; });
    },
    update(mouth?: Record<string, number>) {
      const open = 1 - face.getWeights().eyes_closed_l; // last frame's blink is close enough
      const look = { left: turn.eyeYaw / 0.6, right: -turn.eyeYaw / 0.6, up: turn.eyePitch / 0.4, down: -turn.eyePitch / 0.4 };
      for (const [d, v] of Object.entries(look)) lids[`eyes_look_${d}_l`] = lids[`eyes_look_${d}_r`] = open * Math.max(0, Math.min(1, v));
      life.update(1 / FPS, mouth);
      mixer.update(1 / FPS);
    },
  };
}

async function main() {
  const canvas = document.querySelector('canvas')!;
  const status = document.querySelector<HTMLElement>('#status')!;
  const params = new URLSearchParams(location.search);
  const voice: { duration: number; lines: { t0: number; t1: number }[] } = await (await fetch('/film/voice.json')).json();
  const { script, phones }: { script: string[]; phones: HeardPhone[] } = await (await fetch('/film/phones.json')).json();
  const nosed: Character = await (await fetch('/film/nosed.json')).json();
  const looks: typeof LOOKS = [...LOOKS, [CUES.page, nosed]];
  const frames = Math.round(voice.duration * FPS);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(1920, 1080, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 0.01, 5);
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
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.0012;
  key.shadow.radius = 5;
  /** The shadows are sharpest when they only have to cover one head. */
  const cover = (side: number, down: number) => {
    Object.assign(key.shadow.camera, { left: -side, right: side, top: 0.24, bottom: -down, near: 0.5, far: 3 });
    key.shadow.camera.updateProjectionMatrix();
  };
  cover(0.24, 0.28);

  const him = await cast(seeded(63)), { face, mixer, life, turn, asleep } = him;
  scene.add(face.root);
  const performer = createPerformer({ setMood() {}, act: life.act }, seeded(11)); // the feelings are in MOODS
  const lips = samplePhones(phones, -1, {});
  const sweep: Record<string, number> = Object.fromEntries(face.names.map(n => [n, 0]));
  mixer.setLayer('sweep', sweep, 0);
  // Pulled both ways at once the lips collapse through the teeth, so keep these two apart
  // (and small: a full pull shows a tooth through the corner).
  const sweepOrder = ['mouth_right', ...face.names.filter(n => n !== 'mouth_right')];

  // The others on the shelf, in pairs outwards from him.
  const others = await Promise.all([2, 3, 6, 9, 0, 1, 4, 11].map(async (head, i) => {
    const other = await cast(seeded(100 + i)), side = i % 2 ? 1 : -1, away = 1 + (i >> 1);
    await other.wear(HEADS[head]);
    other.face.root.position.set(side * away * 0.285, foot(face) - foot(other.face), 0);
    other.light(0);
    scene.add(other.face.root);
    return { ...other, side, away };
  }));

  const trace: number[][] = [];
  const pose: number[][] = []; // everything else that moves, for the determinism check
  const corner: number[][] = []; // LIP_CORNER in the picture, in pixels, up to the cut: film.py draws a line on from there
  const bones = ['head', 'left_eye', 'right_eye'].map(n => face.root.getObjectByName(n)!);
  const skin = face.parts[0], spot = new THREE.Vector3();
  let frame = -1, worn: Character | undefined;

  function step() {
    frame++;
    const t = frame / FPS, now = (cue: number) => Math.round(cue * FPS) === frame;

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

    const shot = current(SHOTS, t, s => s.t), next = SHOTS[SHOTS.indexOf(shot) + 1]?.t;
    // The last move starts slowly, with the foot of the bust just out of sight, and gives the rest away on "shelf".
    const k = next ? ease((t - shot.t) / (next - shot.t)) : 0.11 * ease((t - shot.t) / 2.5) + 0.89 * ease((t - CUES.shelf) / 1.9);
    camera.position.set(...shot.from).lerp(new THREE.Vector3(...shot.to), k);
    camera.lookAt(new THREE.Vector3(...shot.at).lerp(new THREE.Vector3(...(shot.atTo ?? shot.at)), k));
    const [x0, y0] = shot.shift ?? [0, 0], [x1, y1] = shot.shiftTo ?? [x0, y0];
    camera.setViewOffset(1920, 1080, x0 + (x1 - x0) * k, y0 + (y1 - y0) * k, 1920, 1080);
    if (now(CUES.leave)) cover(1.15, 0.45);

    // The head goes a third of the way to the lens and the eyes finish the turn.
    const lensYaw = Math.atan2(camera.position.x, camera.position.z - 0.06);
    const lensPitch = Math.atan2(camera.position.y - 0.285, Math.hypot(camera.position.x, camera.position.z - 0.06));
    turn.yaw = lensYaw * 0.35 * (1 - drowsy);
    turn.pitch = -0.2 * drowsy;
    turn.roll = 0.05 * drowsy;
    // Every new head is seen from both sides.
    if (t >= CUES.heads && t < CUES.own) turn.yaw += 0.5 * Math.sin(Math.PI * (t - CUES.heads) / (CUES.own - CUES.heads) * 2);
    turn.eyeYaw = lensYaw - turn.yaw;
    turn.eyePitch = lensPitch - turn.pitch * (1 - drowsy);
    let cross = 0;
    for (const [from, to, left, up, inwards] of GLANCES) {
      const w = ease((t - from) / 0.09) * (1 - ease((t - to) / 0.09));
      turn.eyeYaw += w * left;
      turn.eyePitch += w * up;
      turn.yaw += 0.35 * w * left;
      cross += w * inwards;
    }

    sweepOrder.forEach((name, i) => {
      const x = (t - CUES.sweep - SWEEP.spread * i / sweepOrder.length) / SWEEP.pulse;
      sweep[name] = x > 0 && x < 1 ? (name.startsWith('mouth_') ? 0.4 : SWEEP.peak) * Math.sin(Math.PI * x) ** 2 : 0;
    });
    // The tongue needs an open jaw; shut, it cuts through the lower lip.
    const slot = (name: string) => CUES.sweep + SWEEP.spread * sweepOrder.indexOf(name) / sweepOrder.length;
    const open = ease((t - slot('upper_lid_raiser_l')) / 0.14) * (1 - ease((t - slot('tongue_down') - 0.18) / 0.16));
    sweep.jaw_drop = Math.max(sweep.jaw_drop, 0.55 * open);

    const [, mood, intensity] = current(MOODS, t, m => m[0]);
    life.setMood(mood, intensity);
    for (const [at, act, strength] of ACTS) if (now(at)) life.act(act, strength);
    const speaking = voice.lines.some(l => t >= l.t0 - 0.05 && t <= l.t1 + 0.1);
    const state: LifeState = speaking ? 'speaking' : t > 34.5 && t < CUES.live ? 'listening' : 'idle';
    life.setState(state);
    const heard = t + LIP_LEAD;
    performer.update({ now: heard, phones: phones.filter(q => q.t1 > heard - 1 && q.t0 < heard + 1), script });
    samplePhones(phones, heard, lips);
    // It is smooth already, and more would only make it late. But when a line is over, a mouth takes its time to close.
    const pause = !phones.some(q => q.t0 < heard + 0.12 && q.t1 > heard - 0.02);
    mixer.setLayer('lips', lips, pause ? 0.05 : 0);
    him.update(lips);
    bones[1].rotateY(-cross);
    bones[2].rotateY(cross);

    // Each new look lands with a little bounce.
    const [since] = current(looks, t, l => l[0]), age = t - since;
    face.root.scale.setScalar(1 + (since && since < CUES.page ? 0.03 * Math.exp(-age / 0.07) * Math.cos(28 * age) : 0));

    if (t >= CUES.leave) for (const { side, away, ...other } of others) {
      other.light(ease((t - CUES.shelf - 0.45 - 0.2 * away) / 0.3));
      const awake = ease((t - CUES.wake - 0.11 * away - 0.05 * side) / 0.22), front = ease((t - CUES.title - 0.05 * away) / 0.4);
      other.asleep.eyes_closed_l = other.asleep.eyes_closed_r = 1 - awake;
      const aside = -side * (0.55 - 0.05 * away) * awake * (1 - front); // to him, then to us
      const lens = front * Math.atan2(camera.position.x - other.face.root.position.x, camera.position.z - 0.06);
      Object.assign(other.turn, { yaw: aside + 0.35 * lens, pitch: -0.16 * (1 - awake), roll: 0.04 * side * (1 - awake), eyeYaw: 0.5 * aside + 0.65 * lens });
      if (now(CUES.title + 0.75)) other.life.act('blink');
      other.update();
    }
    if (t < CUES.comb - 1e-6) { // later on his shape depends on which frames were drawn
      camera.updateMatrixWorld();
      face.root.updateMatrixWorld(true);
      skin.localToWorld(skin.getVertexPosition(LIP_CORNER, spot)).project(camera);
      corner[frame] = [960 + 960 * spot.x, 540 - 540 * spot.y].map(v => Math.round(v * 10) / 10);
    }
    const weights = face.getWeights();
    pose[frame] = [...bones.flatMap(b => b.quaternion.toArray()), ...camera.position.toArray(), ...camera.quaternion.toArray(), key.intensity, rim.intensity, rim.position.x];
    trace[frame] = face.names.map(n => Math.round(weights[n] * 1000) / 1000);
  }

  /** Steps forward to frame n (never back) and draws it. */
  async function seek(n: number) {
    if (n < frame) throw new Error(`Cannot step back from ${frame} to ${n}`);
    while (frame < n) step();
    const [, look] = current(looks, frame / FPS, l => l[0]);
    if (look !== worn) await him.wear(worn = look);
    renderer.render(scene, camera);
  }
  async function png(n: number): Promise<string> {
    await seek(n);
    const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/png'));
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }
  Object.assign(window, { film: { frames, fps: FPS, cues: { ...CUES, spread: SWEEP.spread }, names: face.names, face, trace, pose, corner, seek, png } });
  status.textContent = 'Click the picture to play.';
  if (!params.has('record')) await seek(Math.min(frames - 1, Math.max(0, Math.round(Number(params.get('t') ?? 0) * FPS) || 0)));

  canvas.onclick = async () => {
    canvas.onclick = null;
    const audio = new Audio('/film/voice.wav');
    audio.currentTime = Math.max(0, frame) / FPS;
    await audio.play();
    const play = async () => {
      await seek(Math.max(frame, Math.min(frames - 1, Math.floor(audio.currentTime * FPS))));
      requestAnimationFrame(play);
    };
    play();
  };
}

main().catch(error => {
  document.querySelector('#status')!.textContent = 'Could not start: ' + error.message;
  console.error(error);
});
