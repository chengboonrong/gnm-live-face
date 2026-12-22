// Lets the head say a few recorded words in one of the voices, with lips, without a session.
import { createAudioLipsync, type AudioLipsync } from './lipsync/audio';
import type { VoiceOption } from './voices';

export interface Sample {
  readonly lips: AudioLipsync;
  /** Call every frame, as for a voice session. */
  update(dtMs: number): void;
  stop(): void;
}

/** `ended` is called once, when it is over or was stopped. */
export async function playSample(ctx: AudioContext, voice: VoiceOption, ended: () => void): Promise<Sample | undefined> {
  const sound = Promise.all([download(ctx, voice.sample?.url), ctx.resume()]).then(([buffer]) => buffer, () => undefined);
  const lips = await createAudioLipsync(ctx, voice.model()).catch(() => undefined);
  const buffer = await sound;
  let over = false;
  function finish() {
    if (over) return;
    over = true;
    lips?.close();
    ended();
  }
  if (!lips || !buffer) return void finish();

  lips.say(voice.sample!.text);
  lips.finish();
  lips.play();
  const source = new AudioBufferSourceNode(ctx, { buffer });
  source.connect(lips.node);
  source.onended = () => setTimeout(finish, lips.lagSec * 1000); // the loudspeaker is that far behind
  source.start();
  return {
    lips,
    update(dtMs) { lips.update(dtMs); },
    stop() {
      source.stop();
      finish();
    },
  };
}

async function download(ctx: AudioContext, url = '') {
  const response = await fetch(import.meta.env.BASE_URL + url);
  if (!response.ok) throw new Error();
  return ctx.decodeAudioData(await response.arrayBuffer());
}
