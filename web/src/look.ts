// A page that draws the menu pictures: tools/bake_faces.py and tools/bake_hair.py ask it for one character after another.
import { clean } from './character';
import { loadFace } from './face';
import { createHair } from './hair';
import { loadShaper } from './shape';
import { createStage } from './stage';

const stage = createStage(document.querySelector('canvas')!, 0);
const face = await loadFace('/gnm_head.glb');
stage.scene.add(face.root);
const shaper = await loadShaper(face), hair = createHair(face);
shaper.onChange(hair.refit);

Object.assign(window, { look: {
  face, shaper, hair, stage,
  /** Puts a character on the head; `weights` are morphs, `head` is yaw, pitch and roll in radians. */
  async set(data: unknown, weights: Record<string, number> = {}, head = [0, 0, 0]) {
    const c = clean(data);
    await shaper.set(c.base, c.shape, c.person);
    face.setColors(c.colors);
    hair.setColor(c.colors.hair);
    await Promise.all([hair.setStyle(c.hair), hair.setBrows(c.brows)]);
    face.setWeights({ ...Object.fromEntries(face.names.map(n => [n, 0])), ...weights });
    face.setHead(head[0], head[1], head[2]);
  },
  /** Degrees around the head and up, metres away, and the height to look at. */
  shot(yaw = 25, pitch = 4, distance = 0.72, height = 0.265) {
    const { camera, scene, renderer } = stage, a = yaw * Math.PI / 180, b = pitch * Math.PI / 180;
    camera.position.set(Math.sin(a) * Math.cos(b) * distance, height + Math.sin(b) * distance, 0.02 + Math.cos(a) * Math.cos(b) * distance);
    camera.lookAt(0, height, 0.02);
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  },
} });
