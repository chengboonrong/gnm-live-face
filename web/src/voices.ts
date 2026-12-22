// The voices to choose from. Each has its own lip model, because the lips follow the words by
// what this voice makes of each sound (tools/bake_voice.py), and a sample the head can speak.
import type { VoiceModel } from './lipsync/follow';

export type Service = 'gemini' | 'gpt';
export interface VoiceOption {
  /** The service's own name for it. */
  id: string;
  label: string;
  sex: 'female' | 'male';
  about: string;
  model(): Promise<VoiceModel>;
  /** A few seconds of it, and the words it says there. The url is relative to BASE_URL. */
  sample?: { url: string; text: string };
}

const voice = (service: Service, sex: VoiceOption['sex'], id: string, about: string): VoiceOption => ({
  id, label: id[0].toUpperCase() + id.slice(1), sex, about,
  model: () => import(`./lipsync/voices/${service}-${id}.json`).then(m => m.default),
  sample: { url: `voices/${service}-${id}.mp3`, text: 'Hello. I just woke up, and this is my voice. What should we talk about?' },
});

export const VOICES: Record<Service, VoiceOption[]> = {
  gemini: [
    voice('gemini', 'female', 'Kore', 'Firm'),
    voice('gemini', 'female', 'Aoede', 'Breezy'),
    voice('gemini', 'female', 'Leda', 'Youthful'),
    voice('gemini', 'female', 'Sulafat', 'Warm'),
    voice('gemini', 'female', 'Gacrux', 'Mature'),
    voice('gemini', 'female', 'Vindemiatrix', 'Gentle'),
    voice('gemini', 'male', 'Algieba', 'Smooth'),
    voice('gemini', 'male', 'Puck', 'Upbeat'),
    voice('gemini', 'male', 'Charon', 'Informative'),
    voice('gemini', 'male', 'Fenrir', 'Excitable'),
    voice('gemini', 'male', 'Enceladus', 'Breathy'),
    voice('gemini', 'male', 'Algenib', 'Gravelly'),
  ],
  gpt: [
    voice('gpt', 'female', 'halo', 'British'),
    voice('gpt', 'female', 'gleam', 'North American'),
    voice('gpt', 'female', 'willow', 'Irish'),
    voice('gpt', 'female', 'pearl', 'Australian'),
    voice('gpt', 'female', 'aabha', 'Indian'),
    voice('gpt', 'female', 'delta', 'Southern U.S.'),
    voice('gpt', 'male', 'vesper', 'British'),
    voice('gpt', 'male', 'meridian', 'North American'),
    voice('gpt', 'male', 'stone', 'Irish'),
    voice('gpt', 'male', 'ripple', 'Australian'),
    voice('gpt', 'male', 'beacon', 'Filipino'),
    voice('gpt', 'male', 'cinder', 'Southern U.S.'),
  ],
};
