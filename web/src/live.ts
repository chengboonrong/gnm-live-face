import { loadCharacter } from './character';
import { createCreator, tabs, type Creator } from './creator';
import { loadFace } from './face';
import { createHair } from './hair';
import { createLife } from './life';
import { samplePhones } from './lipsync/phones';
import { Mixer } from './mixer';
import type { Mood } from './mood';
import { createPerformer, type Performer } from './perform';
import { playSample, type Sample } from './sample';
import { loadShaper } from './shape';
import { createStage } from './stage';
import { startVoice, type VoiceSession, type VoiceState } from './voice';
import { startGptVoice } from './voice-gpt';
import { VOICES, type Service, type VoiceOption } from './voices';

const toggle = document.querySelector<HTMLButtonElement>('#toggle')!;
const mute = document.querySelector<HTMLButtonElement>('#mute')!;
const textOnly = document.querySelector<HTMLInputElement>('#text-only')!;
const provider = document.querySelector<HTMLSelectElement>('#provider')!;
const voiceName = document.querySelector<HTMLButtonElement>('#voice')!;
const delay = document.querySelector<HTMLInputElement>('#delay')!;
const delayValue = document.querySelector<HTMLOutputElement>('#delay-value')!;
const state = document.querySelector<HTMLOutputElement>('#state')!;
const error = document.querySelector<HTMLOutputElement>('#error')!;
const transcript = document.querySelector<HTMLElement>('#transcript')!;
const form = document.querySelector('form')!;
const input = form.querySelector('input')!;
const send = form.querySelector('button')!;
const panel = document.querySelector<HTMLElement>('.panel')!;
const talkTab = document.querySelector<HTMLElement>('#talk-tab')!;
const characterTab = document.querySelector<HTMLElement>('#character-tab')!;
const character = document.querySelector<HTMLElement>('#character')!;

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
  const saved = loadCharacter();
  let creator: Creator | undefined; // once the heads are there, or known to be missing
  const mode = tabs(document.querySelector('.tabs')!, (tab, again) => {
    if (again) return;
    if (tab === characterTab) creator?.open();
    else creator?.close();
    showVoice();
  });
  const service = () => provider.value as Service;
  /** The chosen one. A service that does not know it takes its own. */
  const voice = () => VOICES[service()].find(v => v.id === (creator?.character ?? saved).voice[service()]);
  let used: VoiceOption | undefined; // by the session that is running
  function showVoice() {
    const its = voice();
    const about = document.createElement('small');
    about.textContent = used && its !== used ? 'next Start' : its?.about ?? '';
    voiceName.replaceChildren(its?.label ?? 'Default', ' ', about);
  }
  showVoice();

  const face = await loadFace('/gnm_head.glb');
  stage.scene.add(face.root);
  face.root.rotation.y = Math.atan2(0.33, 0.62 - 0.028); // face the stage's camera without twisting the neck
  face.setColors(saved.colors); // the shape and the hair follow
  const mixer = new Mixer(face);
  const mouth = samplePhones([], 0, {}); // every channel, at rest

  // Under the sculptor's hands the head keeps still. The eyes make up for it: they look where they would have looked.
  let still = 0, yawKept = 0, pitchKept = 0;
  const life = createLife({
    ...face,
    setHead(yaw, pitch, roll) {
      yawKept = still * yaw;
      pitchKept = still * pitch;
      face.setHead(yaw - yawKept, pitch - pitchKept, (1 - still) * roll);
    },
    setGaze(yaw, pitch) { face.setGaze(yaw + yawKept, pitch + pitchKept); },
  }, mixer);

  let session: VoiceSession | undefined;
  let sample: Sample | undefined;
  let stopSample = () => {};
  let performer: Performer | undefined;
  let ctx: AudioContext | undefined;
  let muted = false;

  let phase: VoiceState = 'idle';
  let mood: Mood = 'neutral';
  function show() { state.value = mood === 'neutral' ? phase : `${phase}\n${mood}`; }
  function setMood(next: Mood, intensity = 1) {
    mood = next;
    life.setMood(next, intensity);
    show();
  }
  /** The head reacts to what the user says or types, but not in the middle of its own words. */
  function hear(text: string) {
    if (phase !== 'speaking') performer?.listen(text);
  }
  function showDelay() {
    delayValue.value = `${Number(delay.value) < 0 ? '−' : '+'}${Math.abs(Number(delay.value)).toFixed(2)} s`;
    delay.ariaValueText = delayValue.value;
  }

  function onState(next: VoiceState) {
    const idle = next === 'idle';
    phase = next;
    show();
    toggle.textContent = idle ? 'Start' : 'Stop';
    const gpt = provider.value === 'gpt'; // speech only
    provider.disabled = !idle;
    textOnly.disabled = !idle || gpt;
    if (gpt) textOnly.checked = false;
    form.hidden = gpt;
    input.disabled = send.disabled = idle || next === 'connecting';
    mute.disabled = idle || textOnly.checked;
    talkTab.classList.toggle('live', !idle);
    talkTab.title = idle ? '' : 'A talk is going on';
    creator?.setTalking(!idle);
    if (idle) {
      setMood('neutral');
      muted = false;
      mute.textContent = 'Mute';
      session = used = undefined;
      showVoice();
      void ctx?.close();
      ctx = undefined;
    }
  }

  /** A sample drives the head just as a session does. `ended` gets false if there was nothing to hear. */
  async function play(option: VoiceOption, ended: (heard: boolean) => void) {
    stopSample();
    let own: AudioContext | undefined, mine: Sample | undefined, over = false;
    function end(heard = true) {
      if (over) return;
      over = true;
      sample = undefined;
      void own?.close();
      setMood('neutral');
      ended(heard);
    }
    stopSample = () => {
      if (!over) mine?.stop();
      end();
    };
    try {
      own = new AudioContext();
      mine = await playSample(own, option, () => end(!!mine));
      if (over) return mine?.stop(); // it was stopped before it began
      if (!mine) return end(false);
      performer = createPerformer({ setMood, act: life.act });
      sample = mine;
    } catch {
      end(false);
    }
  }

  toggle.onclick = async () => {
    if (session) return session.stop();
    stopSample();
    error.value = '';
    partial.clear();
    transcript.replaceChildren();
    try {
      ctx = new AudioContext();
      const play = performer = createPerformer({ setMood, act: life.act });
      const start = provider.value === 'gpt' ? startGptVoice : startVoice;
      used = voice();
      session = await start(ctx, {
        onState,
        onTranscript(source, text, final) {
          caption(source, text, final);
          if (source === 'user') hear(text);
        },
        onMood: play.feel,
        onInterrupted() { life.act('brows'); },
        onError(message) { error.value = message; },
      }, { mic: !textOnly.checked, voice: used });
    } catch {
      onState('idle');
      error.value = 'Could not start browser audio.';
    }
  };
  provider.onchange = () => onState('idle');
  voiceName.onclick = () => {
    mode(characterTab);
    creator?.open('Voice');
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
    hear(text);
    input.value = '';
    input.focus();
  };
  delay.value = localStorage.getItem('lip-delay') ?? '0';
  delay.oninput = () => {
    localStorage.setItem('lip-delay', delay.value);
    showDelay();
  };
  showDelay();
  window.addEventListener('pagehide', () => void session?.stop());

  // On a phone the panel lies over the picture, and the head moves up into what is left of it.
  const narrow = matchMedia('(max-width: 759px)'), calm = matchMedia('(prefers-reduced-motion: reduce)');
  let covered = 0, lift: number | undefined;
  const measure = () => { covered = narrow.matches ? panel.offsetHeight : 0; };
  measure();
  new ResizeObserver(measure).observe(panel);
  narrow.onchange = measure;
  function raise(dt: number) {
    const { camera } = stage, { innerWidth: width, innerHeight: height } = window;
    lift = lift === undefined || calm.matches ? covered / 2 : lift + (covered / 2 - lift) * (1 - Math.exp(-dt / 0.12));
    if (Math.abs(lift - camera.view!.offsetY) > 0.2) camera.setViewOffset(width, height, camera.view!.offsetX, lift, width, height);
  }

  let turned = false;
  stage.controls.addEventListener('start', () => { turned = true; });
  stage.run(dt => {
    raise(dt);
    still += (Number(!character.hidden && !session && !sample) - still) * (1 - Math.exp(-dt / 0.3));
    const speaker = session ?? sample;
    speaker?.update(dt * 1000);
    const lips = speaker?.lips;
    let talking = false;
    if (lips) {
      lips.extraSec = Number(delay.value);
      mixer.setLayer('lips', mouth, lips.mouth(mouth));
      const heard = lips.heard();
      talking = heard.phones.length > 0; // the loudspeaker can still be playing when the reply is over
      performer!.update(heard);
    } else for (const ch in mouth) mouth[ch] = 0;
    life.setState(talking ? 'speaking' : phase === 'connecting' ? 'idle' : phase);
    life.update(dt, mouth);
    mixer.update(dt);
  });
  onState('idle');
  toggle.disabled = false;

  // The head is there; what makes it somebody follows.
  const hair = createHair(face), shaper = await loadShaper(face).catch(() => undefined);
  shaper?.onChange(hair.refit);
  creator = createCreator(character, saved, { stage, turned, face, hair, shaper, service, play, stop: () => stopSample() });
  voiceName.disabled = false;
  if (session) creator.setTalking(true);
  if (!character.hidden) creator.open();
}

main().catch(() => {
  state.value = 'Unavailable';
  error.value = 'Could not load the head.';
});
