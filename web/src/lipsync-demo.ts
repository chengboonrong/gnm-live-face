// The live chat's face on a recorded clip, so it can be seen without a key or a microphone.
import { loadFace } from './face';
import { createLife } from './life';
import { createAudioLipsync } from './lipsync/audio';
import { samplePhones } from './lipsync/phones';
import type { Alignment } from './lipsync/text';
import { Mixer } from './mixer';
import { createPerformer } from './perform';
import { createStage } from './stage';

const CLIP = '/test/speech';
const status = document.querySelector<HTMLElement>('#status')!;
const readout = document.querySelector<HTMLElement>('#sound')!;

async function main() {
  const stage = createStage(document.querySelector('canvas')!, 0);
  const face = await loadFace('/gnm_head.glb');
  stage.scene.add(face.root);
  face.root.rotation.y = Math.atan2(0.33, 0.62 - 0.028); // face the stage's camera without twisting the neck
  const mixer = new Mixer(face);
  const mouth = samplePhones([], 0, {});
  const life = createLife(face, mixer), performer = createPerformer(life);

  const { characters } = ((await (await fetch(`${CLIP}.alignment.json`)).json()) as { alignment: Alignment }).alignment;
  const ctx = new AudioContext();
  const buffer = await ctx.decodeAudioData(await (await fetch(`${CLIP}.wav`)).arrayBuffer());
  const lips = await createAudioLipsync(ctx);
  let source: AudioBufferSourceNode | undefined;

  document.querySelectorAll<HTMLButtonElement>('button[data-mode]').forEach(button => {
    button.disabled = false;
    button.onclick = async () => {
      await ctx.resume();
      if (source) {
        source.onended = null;
        source.stop();
        lips.silence();
      }
      lips.play();
      // In a live chat the words come ahead of their sound. Without them the lips have only the sound to go by.
      if (button.dataset.mode === 'words') lips.say(characters.join(''));
      source = new AudioBufferSourceNode(ctx, { buffer });
      source.connect(lips.node);
      source.onended = () => {
        source = undefined;
        lips.finish();
        status.textContent = 'Done.';
      };
      source.start();
      status.textContent = 'Playing…';
    };
  });

  stage.run(dt => {
    lips.update(dt * 1000);
    mixer.setLayer('lips', mouth, lips.mouth(mouth));
    const heard = lips.heard();
    performer.update(heard);
    life.setState(heard.phones.length || lips.level > 0 ? 'speaking' : 'idle');
    life.update(dt, mouth);
    mixer.update(dt);
    readout.textContent = heard.phones.find(q => q.t0 <= heard.now && heard.now < q.t1)?.p ?? '–';
  });
  status.textContent = 'Ready.';
}

main().catch(error => {
  status.textContent = 'Could not start: ' + error.message;
  console.error(error);
});
