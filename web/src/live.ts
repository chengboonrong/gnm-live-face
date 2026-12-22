import { loadFace } from './face';
import { createLife, type Mood } from './life';
import { samplePhones } from './lipsync/phones';
import { visemesToGnm } from './lipsync/visemes';
import { Mixer } from './mixer';
import { createStage } from './stage';
import { startVoice, type VoiceSession, type VoiceState } from './voice';

const toggle = document.querySelector<HTMLButtonElement>('#toggle')!;
const mute = document.querySelector<HTMLButtonElement>('#mute')!;
const textOnly = document.querySelector<HTMLInputElement>('#text-only')!;
const state = document.querySelector<HTMLOutputElement>('#state')!;
const error = document.querySelector<HTMLOutputElement>('#error')!;
const transcript = document.querySelector<HTMLElement>('#transcript')!;
const form = document.querySelector('form')!;
const input = form.querySelector('input')!;
const send = form.querySelector('button')!;

const partial = new Map<string, HTMLElement>();
function caption(source: 'user' | 'model', text: string, final: boolean) {
  const line = partial.get(source) ?? document.createElement('p');
  if (!line.isConnected) transcript.append(line);
  line.textContent = (source === 'user' ? 'You · ' : 'Clay · ') + text;
  if (!text) line.remove();
  if (final) partial.delete(source);
  else partial.set(source, line);
  transcript.scrollTop = transcript.scrollHeight;
}

async function main() {
  const stage = createStage(document.querySelector('canvas')!);
  const face = await loadFace('/gnm_head.glb');
  stage.scene.add(face.root);
  face.root.rotation.y = Math.atan2(0.33, 0.62 - 0.028); // face the stage's camera without twisting the neck
  const mixer = new Mixer(face);
  const lips = samplePhones([], 0, visemesToGnm({}, {})); // every channel either driver uses, at rest
  mixer.setLayer('lips', lips, 0.02);
  const life = createLife(face, mixer);
  let session: VoiceSession | undefined;
  let ctx: AudioContext | undefined;
  let muted = false;

  let phase: VoiceState = 'idle';
  let mood: Mood = 'neutral';
  function show() { state.value = mood === 'neutral' ? phase : `${phase} · ${mood}`; }
  function setMood(next: Mood, intensity = 1) {
    mood = next;
    life.setMood(next, intensity);
    show();
  }

  function onState(next: VoiceState) {
    const idle = next === 'idle';
    phase = next;
    life.setState(next === 'connecting' ? 'idle' : next);
    show();
    toggle.textContent = idle ? 'Start' : 'Stop';
    textOnly.disabled = !idle;
    input.disabled = send.disabled = idle || next === 'connecting';
    mute.disabled = idle || textOnly.checked;
    if (idle) {
      setMood('neutral');
      muted = false;
      mute.textContent = 'Mute';
      session = undefined;
      void ctx?.close();
      ctx = undefined;
    }
  }

  toggle.onclick = async () => {
    if (session) return session.stop();
    error.value = '';
    partial.clear();
    transcript.replaceChildren();
    try {
      ctx = new AudioContext();
      session = await startVoice(ctx, {
        onState,
        onTranscript: caption,
        onMood: setMood,
        onInterrupted() {
          for (const ch in lips) lips[ch] = 0;
          mixer.update(1); // Snap the lips layer shut before the next render.
        },
        onError(message) { error.value = message; },
      }, { mic: !textOnly.checked });
    } catch {
      onState('idle');
      error.value = 'Could not start browser audio.';
    }
  };
  mute.onclick = () => {
    muted = !muted;
    session?.setMuted(muted);
    mute.textContent = muted ? 'Unmute' : 'Mute';
  };
  form.onsubmit = event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!session || !text) return;
    session.sendText(text);
    caption('user', text, true);
    input.value = '';
    input.focus();
  };
  window.addEventListener('pagehide', () => void session?.stop());
  stage.run(dt => {
    session?.update(dt * 1000);
    if (session) session.mouth(lips);
    else for (const ch in lips) lips[ch] = 0;
    life.update(dt, Math.min(1, lips.jaw_drop * 2));
    mixer.update(dt);
  });
  onState('idle');
  toggle.disabled = false;
}

main().catch(() => {
  state.value = 'Unavailable';
  error.value = 'Could not load the head.';
});
