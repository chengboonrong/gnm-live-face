import GUI from 'three/examples/jsm/libs/lil-gui.module.min.js';
import { loadFace, type Face } from './face';
import { createStage } from './stage';

function addPanel(face: Face) {
  const gui = new GUI({ title: 'Face controls' });
  const settings = {
    look: 'clay' as 'clay' | 'porcelain',
    reset: () => gui.reset(),
    gazeYaw: 0, gazePitch: 0, headYaw: 0, headPitch: 0, headRoll: 0,
  };
  gui.add(settings, 'look', { Clay: 'clay', Porcelain: 'porcelain' })
    .name('Material').onChange(look => face.setLook(look));
  gui.add(settings, 'reset').name('Reset all');

  const pose = gui.addFolder('Pose');
  pose.add(settings, 'gazeYaw', -0.6, 0.6, 0.01).name('Gaze yaw');
  pose.add(settings, 'gazePitch', -0.4, 0.4, 0.01).name('Gaze pitch');
  pose.add(settings, 'headYaw', -0.8, 0.8, 0.01).name('Head yaw');
  pose.add(settings, 'headPitch', -0.5, 0.5, 0.01).name('Head pitch');
  pose.add(settings, 'headRoll', -0.5, 0.5, 0.01).name('Head roll');
  pose.onChange(() => {
    face.setGaze(settings.gazeYaw, settings.gazePitch);
    face.setHead(settings.headYaw, settings.headPitch, settings.headRoll);
  });

  const groups = [
    ['Brow', /brow/], ['Cheek', /^cheek/], ['Eyes', /eyes|lid/], ['Jaw', /^jaw/],
    ['Lip / mouth', /lip|mouth/], ['Tongue', /^tongue/], ['Other', /.*/],
  ] as const;
  const weights = face.getWeights();
  const folders = groups.map(([title]) => gui.addFolder(title).close());
  for (const name of face.names) {
    const index = groups.findIndex(([, pattern]) => pattern.test(name));
    folders[index].add(weights, name, 0, 1, 0.01)
      .onChange(value => face.setWeights({ [name]: value }));
  }
  if (innerWidth < 760) gui.close();
}

async function main() {
  const stage = createStage(document.querySelector('canvas')!);
  const face = await loadFace('/gnm_head.glb');
  stage.scene.add(face.root);
  addPanel(face);
  document.querySelector('[role=status]')!.remove();
  stage.run();
}

main().catch(error => {
  document.querySelector('[role=status]')!.textContent = 'Could not start viewer. Check WebGL and the head file.';
  console.error(error);
});
