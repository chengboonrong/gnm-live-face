// Shapes the face by hand: take hold of it anywhere and pull. A slider moves the point that is held along a
// straight line, so what the pointer asks for is a small least-squares problem over all sliders ("direct
// manipulation blendshapes", Lewis and Anjyo 2010).
import * as THREE from 'three';
import type { Face } from './face';
import type { Offsets, Shaper } from './shape';
import type { Stage } from './stage';

export interface Sculptor {
  /** Off, the pointer only turns the view. */
  enabled: boolean;
}

/** A point on the face: the corners of its triangle, counted through all parts, and their shares in it. */
export interface Spot { corners: number[]; shares: number[]; part: THREE.SkinnedMesh; start: number; depth: number }

/** Where an x y z starts that is not zero: most morphs move only a part of the face. */
function touched(by: ArrayLike<number>) {
  const which: number[] = [];
  for (let i = 0; i < by.length; i += 3) if (by[i] || by[i + 1] || by[i + 2]) which.push(i);
  return which;
}

/** Finds the spot under the pointer, on the face as it is now: turned, talking, blinking. `aim` takes a point of the
 *  world to its distance from the pointer on the screen, times its depth, which it puts in w. */
export function createPicker(parts: readonly THREE.SkinnedMesh[]) {
  let end = 0;
  const pieces = parts.map(part => {
    const { index, attributes: { position, skinIndex, skinWeight }, morphAttributes } = part.geometry, start = end;
    end += position.count;
    return {
      part, start, count: position.count, rest: position.array, triangles: index!.array, bones: skinIndex.array, weights: skinWeight.array,
      morphs: (morphAttributes.position ?? []).map(({ array: by }) => ({ by, which: touched(by) })),
      now: new Float32Array(position.array.length), seen: new Float32Array(position.array.length),
    };
  });
  const { skeleton } = parts[0], matrices = skeleton.bones.map(() => new THREE.Matrix4());

  return (aim: THREE.Matrix4): Spot | undefined => {
    skeleton.bones.forEach((bone, j) => matrices[j].multiplyMatrices(aim, bone.matrixWorld).multiply(skeleton.boneInverses[j]));
    const m = matrices.map(({ elements }) => elements);
    let found: Spot | undefined;
    for (const { part, start, count, rest, triangles, bones, weights, morphs, now, seen } of pieces) {
      now.set(rest);
      part.morphTargetInfluences?.forEach((w, m) => {
        if (!w) return;
        const { by, which } = morphs[m];
        for (let k = 0; k < which.length; k++) {
          const i = which[k];
          now[i] += w * by[i]; now[i + 1] += w * by[i + 1]; now[i + 2] += w * by[i + 2];
        }
      });
      for (let v = 0, i = 0; v < count; v++, i += 3) {
        let x = 0, y = 0, z = 0;
        for (let k = 4 * v; k < 4 * v + 4; k++) {
          const w = weights[k];
          if (!w) continue;
          const e = m[bones[k]], px = now[i], py = now[i + 1], pz = now[i + 2];
          x += w * (e[0] * px + e[4] * py + e[8] * pz + e[12]);
          y += w * (e[1] * px + e[5] * py + e[9] * pz + e[13]);
          z += w * (e[3] * px + e[7] * py + e[11] * pz + e[15]);
        }
        seen[i] = x; seen[i + 1] = y; seen[i + 2] = z;
      }
      // The pointer is at 0, 0: inside a triangle that faces us, it is to the left of all three sides.
      for (let t = 0; t < triangles.length; t += 3) {
        const a = 3 * triangles[t], b = 3 * triangles[t + 1], c = 3 * triangles[t + 2];
        const ab = seen[a] * seen[b + 1] - seen[a + 1] * seen[b];
        if (ab < 0) continue;
        const bc = seen[b] * seen[c + 1] - seen[b + 1] * seen[c];
        if (bc < 0) continue;
        const ca = seen[c] * seen[a + 1] - seen[c + 1] * seen[a], all = ab + bc + ca;
        if (ca < 0 || !all) continue;
        const depth = (bc * seen[a + 2] + ca * seen[b + 2] + ab * seen[c + 2]) / all;
        if (depth > 0 && !(depth >= found?.depth!)) {
          found = { corners: [a / 3 + start, b / 3 + start, c / 3 + start], shares: [bc / all, ca / all, ab / all], part, start, depth };
        }
      }
    }
    return found;
  };
}

/** What one slider can do for the point that is held: how far it takes it on the screen at 1, in pixels, what that costs,
 *  and how far the slider can still go. `rank` says who goes first: 0 moves this very point and belongs to its group, 1 too but
 *  only moves a place close by, 2 moves the point and belongs to another group. */
export interface Pull { x: number; y: number; price: number; low: number; high: number; rank: number }

/** The slider changes that bring the held point x, y pixels further, as few and as local as will do. The answer depends
 *  on where the pointer is and not on how it got there. `step` is a pull that is worth following, in pixels. */
export function solve(pulls: readonly Pull[], x: number, y: number, step: number): number[] {
  const by = pulls.map(() => 0);
  let left = 1;
  for (const rank of [0, 1, 2]) { // each does what the ones before cannot
    const more = follow(pulls, pulls.map(pull => pull.rank === rank), x * left, y * left, step);
    more.by.forEach((w, i) => { by[i] += w; });
    left *= 1 - more.share;
  }
  return by;
}

function follow(pulls: readonly Pull[], use: boolean[], x: number, y: number, step: number) {
  // How close they get at any price. To ask for more would only bring in some that hardly help.
  const closest = (x: number, y: number) => {
    const missing = descend(pulls, use, x, y, false);
    return { x: x - missing.x, y: y - missing.y };
  };
  // If they hardly get anywhere on the first step, or mostly move aside, they stay out of it.
  const far = Math.hypot(x, y) || 1, all = closest(x, y), first = closest(x / far * step, y / far * step);
  const share = THREE.MathUtils.smoothstep((first.x * x + first.y * y) / (far * step), 0.12, 0.36);
  // The price leaves a bit undone; asked for once more, a slider also reaches its end.
  const { x: right, y: up } = descend(pulls, use, all.x * share, all.y * share, true);
  return { by: descend(pulls, use, all.x * share + right, all.y * share + up, true).by, share };
}

// Least squares: one slider after the other takes what it can of what is still missing (x, y), until nothing changes.
function descend(pulls: readonly Pull[], use: boolean[], x: number, y: number, priced: boolean) {
  const by = pulls.map(() => 0);
  for (let round = 0, step = 1; round < 1000 && step > 1e-4; round++) {
    step = 0;
    pulls.forEach((pull, i) => {
      if (!use[i]) return;
      const long = Math.hypot(pull.x, pull.y), price = priced ? pull.price * Math.max(0.5, Math.hypot(x, y)) : 0;
      const want = pull.x * x + pull.y * y + long * long * by[i];
      // The quarter pixel lets sliders that do the same share the work, so that one never takes over from another in a jump.
      const next = THREE.MathUtils.clamp(Math.sign(want) * Math.max(0, Math.abs(want) - price) / (long * (long + 0.25)), pull.low, pull.high);
      const change = next - by[i];
      by[i] = next;
      x -= pull.x * change;
      y -= pull.y * change;
      step = Math.max(step, Math.abs(change));
    });
  }
  return { by, x, y };
}

export interface Strength { most: number; mean: number }
/** How far a slider at 1 moves the vertex it moves most, and the whole head on average, in metres. */
export function strengthOf({ by }: Offsets, { vertices, scale }: { vertices: number; scale: number }): Strength {
  let most = 0, sum = 0;
  for (let k = 0; k < by.length; k += 3) {
    const square = by[k] ** 2 + by[k + 1] ** 2 + by[k + 2] ** 2;
    most = Math.max(most, square);
    sum += square;
  }
  return { most: Math.sqrt(most) * scale, mean: Math.sqrt(sum / vertices) * scale };
}

/** A slider costs what it does to the head on average, more so if most of what it does cannot be seen at the held point.
 *  `seen` is how far it takes that point, in pixels, and `pixels` how many make a metre there. */
export function priceOf(seen: number, { most, mean }: Strength, pixels: number) {
  return 0.2 * seen + 0.7 * mean * pixels * Math.max(1, 0.5 * most * pixels / seen) ** 2;
}

/** The sliders that can do something for a spot: `x` and `y` are how far each at 1 takes it on the screen, in pixels, and `w` how much
 *  further away that is, as a share of its distance. */
export interface Grip { group: string; step: number; sliders: { id: string; x: number; y: number; w: number; price: number; rank: number }[] }

const NEAR = 0.03; // m
/** A slider is only used if a pixel gained is worth its price. */
const worth = ({ x, y, price }: { x: number; y: number; price: number }) => price < 0.8 * Math.hypot(x, y);

/** `aim` is that of the picker, `turn` the turn of the head and `pixels` what a metre is on the screen, at the spot.
 *  Gives nothing where nothing can be pulled: on the shoulders, or the side of the skull seen from the side. */
export function createGrip(parts: readonly THREE.SkinnedMesh[], { catalog, offsets }: Pick<Shaper, 'catalog' | 'offsets'>) {
  const strengths = offsets.map(o => strengthOf(o, catalog)), v = new THREE.Vector3();
  const places = Float32Array.from(parts.flatMap(({ geometry }) => Array.from(geometry.attributes.position.array)));

  /** What a slider at 1 does to the spot, in metres. */
  const effectAt = ({ corners, shares }: Spot, { which, by }: Offsets) => corners.reduce((sum, corner, c) => {
    const at = 3 * which.indexOf(corner);
    return at < 0 ? sum : sum.addScaledVector(v.fromArray(by, at), shares[c] * catalog.scale);
  }, new THREE.Vector3());

  /** What it does close by, where that shows most. The face is symmetric: what is as close on both sides does not go sideways. */
  function effectNear({ corners, shares }: Spot, { which, by }: Offsets, { elements: e }: THREE.Matrix4) {
    const { x, y, z } = corners.reduce((sum, corner, c) => sum.addScaledVector(v.fromArray(places, 3 * corner), shares[c]), new THREE.Vector3());
    const effect = new THREE.Vector3();
    let best = 0;
    for (let k = 0; k < by.length; k += 3) {
      const i = 3 * which[k / 3], off = (places[i + 1] - y) ** 2 + (places[i + 2] - z) ** 2;
      const close = 1 - Math.sqrt((places[i] - x) ** 2 + off) / NEAR;
      if (close <= 0) continue;
      const other = Math.max(0, 1 - Math.sqrt((places[i] + x) ** 2 + off) / NEAR);
      const right = by[k] * (close - other) / (close + other), up = by[k + 1], out = by[k + 2];
      const score = close * ((e[0] * right + e[4] * up + e[8] * out) ** 2 + (e[1] * right + e[5] * up + e[9] * out) ** 2);
      if (score > best) effect.set(right, up, out), best = score;
    }
    return effect.multiplyScalar(catalog.scale);
  }

  return (spot: Spot, aim: THREE.Matrix4, turn: THREE.Quaternion, pixels: number): Grip | undefined => {
    const effects = offsets.map(o => effectAt(spot, o)), view = new THREE.Matrix4().makeRotationFromQuaternion(turn).premultiply(aim);
    // It belongs to the group of the slider that is made for this place: it moves the spot, and little else. If that group
    // cannot do anything from this side, the next one may.
    const local = effects.map((effect, i) => (effect.length() > 0.0003 ? Math.min(effect.length(), 0.001) / strengths[i].mean : 0));
    const groups = new Set([...local.keys()].filter(i => local[i]).sort((a, b) => local[b] - local[a]).map(i => catalog.sliders[i].group));
    for (const group of groups) {
      const sliders = catalog.sliders.map(({ id, group: region }, i) => {
        const own = region === group;
        const see = (effect: THREE.Vector3, rank: number) => {
          const { x, y, w } = new THREE.Vector4(...effect, 0).applyMatrix4(view).divideScalar(spot.depth);
          return { id, x, y, w, rank, price: priceOf(Math.hypot(x, y), strengths[i], pixels) * (own ? 1 : 2) };
        };
        const here = see(effects[i], own ? 0 : 2);
        return !own || worth(here) ? here : see(effectNear(spot, offsets[i], view), 1);
      }).filter(worth);
      if (sliders.some(({ rank }) => rank < 2)) return { group, step: 0.003 * pixels, sliders };
    }
  };
}

const SLIP = 8; // A finger moves this far before it means it; a second one may still be on its way.

interface Drag {
  step: number;
  /** The pointer where the point was taken, then where it is. */
  from: PointerEvent; last: PointerEvent;
  sliders: (Grip['sliders'][number] & { start: number })[];
  before: Readonly<Record<string, number>>; now: Record<string, number>;
  /** A finger that may only be resting; and whether anything changed. */
  still: boolean; moved: boolean;
}

export function createSculptor(stage: Stage, face: Face, shaper: Shaper, host: {
  /** What the head looks like now. */
  get(): { base: string; shape: Readonly<Record<string, number>> };
  /** The new slider values, at every step of a drag; `done` when it is let go. */
  change(shape: Record<string, number>, done: boolean): void;
  /** The group of sliders under the pointer, or nothing. */
  hover?(group: string | undefined): void;
}): Sculptor {
  const { camera, controls } = stage, canvas = stage.renderer.domElement;
  const pick = createPicker(face.parts), gripAt = createGrip(face.parts, shaper);
  const head = face.parts[0].skeleton.getBoneByName('head')!;
  let enabled = false, passing = false;
  let spot: Spot | undefined, grip: Grip | undefined, hovering: PointerEvent | undefined, drag: Drag | undefined;

  const pixelsPerMetre = (depth: number) => camera.projectionMatrix.elements[5] * canvas.clientHeight / 2 / depth;
  /** Takes a point of the world to its distance from the pointer on the screen, times its depth. */
  function aimAt(event: PointerEvent) {
    const { left, top, width, height } = canvas.getBoundingClientRect();
    camera.updateMatrixWorld();
    return new THREE.Matrix4().makeScale(width / 2, height / 2, 1)
      .multiply(new THREE.Matrix4().makeTranslation(1 - 2 * (event.clientX - left) / width, 2 * (event.clientY - top) / height - 1, 0))
      .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
  }

  function mark() {
    if (!spot) return face.mark();
    const { part, corners, shares, start, depth } = spot, { geometry } = part;
    if (part !== face.parts[0]) { // An eye is held as a whole: the ring goes around it.
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      const { center, radius } = geometry.boundingSphere!;
      return face.mark(center, 1.3 * radius);
    }
    const at = corners.reduce((sum, corner, c) => sum.addScaledVector(new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, corner - start), shares[c]), new THREE.Vector3());
    face.mark(at, (drag ? 9 : 13) / pixelsPerMetre(depth));
  }
  shaper.onChange(mark);

  // Hair in front of the face is in the way. Brows are not: they lie on it.
  let hair: { mesh: THREE.Object3D; pick: ReturnType<typeof createPicker> } | undefined;
  function covered(aim: THREE.Matrix4, depth: number) {
    const mesh = face.parts[0].parent!.children.find(o => ((o as THREE.Mesh).material as THREE.Material)?.name === 'hair') as THREE.SkinnedMesh | undefined;
    if (mesh !== hair?.mesh) hair = mesh && { mesh, pick: createPicker([mesh]) };
    return (hair?.pick(aim)?.depth ?? Infinity) < depth;
  }

  /** Looks for the face under the pointer; no pointer, no face. */
  function feel(event?: PointerEvent) {
    const before = grip?.group;
    spot = grip = undefined;
    if (event) {
      const aim = aimAt(event);
      spot = pick(aim);
      if (spot && !covered(aim, spot.depth)) grip = gripAt(spot, aim, head.getWorldQuaternion(new THREE.Quaternion()), pixelsPerMetre(spot.depth));
      if (!grip) spot = undefined;
    }
    mark();
    canvas.style.cursor = grip ? 'grab' : '';
    if (grip?.group !== before) host.hover?.(grip?.group);
  }

  function take(event: PointerEvent) {
    if (!enabled || passing) return;
    if (!event.isPrimary) { // Two fingers are for the view, the first one too.
      if (!drag) return;
      const { last } = drag;
      letGo();
      passing = true;
      canvas.dispatchEvent(new PointerEvent('pointerdown', last));
      passing = false;
      return;
    }
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey) return;
    letGo(); // a finger on the screen while the mouse pulls
    feel(event);
    if (!grip) return;
    const { shape } = host.get();
    drag = { from: event, last: event, step: grip.step, sliders: grip.sliders.map(s => ({ ...s, start: shape[s.id] ?? 0 })), before: shape, now: { ...shape }, still: event.pointerType === 'touch', moved: false };
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = 'grabbing';
    controls.saveState(); // A view that is still turning stops here.
    controls.reset();
    controls.enabled = false;
    face.hold(true);
    mark();
  }

  function pull(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.from.pointerId) return;
    drag.last = event;
    if (drag.still) {
      if (Math.hypot(event.clientX - drag.from.clientX, event.clientY - drag.from.clientY) < SLIP) return;
      drag.still = false;
      drag.from = event;
    }
    const { from, sliders, now } = drag, right = event.clientX - from.clientX, up = from.clientY - event.clientY;
    const by = solve(sliders.map(({ x, y, w, price, rank, start }) => (
      { x: x - right * w, y: y - up * w, price, rank, low: -1 - start, high: 1 - start })), right, up, drag.step);
    if (!drag.moved && !by.some(Boolean)) return;
    sliders.forEach(({ id, start }, i) => {
      if (by[i] || id in now) now[id] = Math.round((start + by[i]) * 1000) / 1000;
    });
    drag.moved = true;
    host.change({ ...now }, false);
  }

  function letGo(keep = true) {
    if (!drag) return;
    const { moved, now, before, from } = drag;
    drag = undefined;
    controls.enabled = true;
    face.hold(false);
    if (canvas.hasPointerCapture(from.pointerId)) canvas.releasePointerCapture(from.pointerId);
    if (!keep) for (const id in now) now[id] = before[id] ?? 0;
    if (moved) host.change(now, true);
  }

  canvas.addEventListener('pointerdown', take, true); // before OrbitControls
  canvas.addEventListener('pointermove', event => {
    // A mouse can be let go where nobody tells us, as in a menu.
    if (event.pointerId === drag?.from.pointerId && event.pointerType === 'mouse' && !event.buttons) letGo();
    if (drag) return pull(event);
    hovering = enabled && !event.buttons && event.pointerType !== 'touch' ? event : undefined;
    feel(hovering);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(type, event => {
    if (event.pointerId !== drag?.from.pointerId) return;
    letGo();
    feel(event.pointerType === 'touch' ? undefined : event);
  });
  canvas.addEventListener('pointerleave', () => {
    if (!drag) feel(hovering = undefined);
  });
  controls.addEventListener('change', () => {
    if (hovering && !drag) feel(hovering);
  });
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !drag) return;
    event.stopImmediatePropagation();
    letGo(false);
    feel();
  }, true);

  return {
    get enabled() { return enabled; },
    set enabled(on) {
      enabled = on;
      if (on) return;
      letGo();
      feel(hovering = undefined);
    },
  };
}
