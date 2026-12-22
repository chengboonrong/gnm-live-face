// What the face does with the words, at the moment they are heard: every clause has its feeling, every
// phrase its posture, and the syllables the voice leans on get a nod or a lift of the brows.

import type { Life } from './life';
import type { Heard } from './lipsync/audio';
import type { HeardPhone } from './lipsync/follow';
import { CLEAR, moodOf, type Feeling, type Mood } from './mood';

const EARLY = 0.16;  // s; faces move before the word they belong to
const ON_BEAT = 0.05; // s; a nod takes a moment to get down
const LULL = 0.45;   // s without a sound that make the next word a new start
const LINGER = 1.4;  // s a feeling stays after the last word

const ENDS = /[^\p{L}\p{N}']$/u; // punctuation after a word
const STOPS = /[.!?…][^\p{L}\p{N}]*$/u;
// Words nobody leans on, words that turn the head from side to side, and words that ask for more.
const LIGHT = /^(an?|the|and|or|but|if|so|of|to|in|on|at|by|for|with|from|as|than|that|this|is|am|are|was|were|be|been|it|its|it's|i|i'm|i'd|i've|i'll|he|she|we|they|you|me|my|your|his|her|our|their|them|us|do|does|did|have|has|had|will|would|can|could|should|just|there|there's|like|when|while|what|who|how)$/;
const DENIAL = /^(no|not|never|nothing|nobody|none|cannot|neither|nor|\w+n't)$/;
const STRONG = /^(very|really|whole|every\w*|all|always|only|too|such|most|absolutely|truly|finally|first|huge|tiny|enormous|so|wonder\w*|love\w*|yes|oh|wow|great|suddenly|exactly|completely|entirely)$/;

/** For a sentence that gives nothing away: it is still glad to be talking. */
const PLAIN: Feeling[] = [
  { mood: 'curious', intensity: 0.65 }, { mood: 'amused', intensity: 0.6 }, { mood: 'delighted', intensity: 0.5 }, { mood: 'wry', intensity: 0.5 },
];

export interface Performer {
  /** How the model itself says it feels about what it says next. Its words may still say otherwise for a clause. */
  feel(mood: Mood, intensity: number): void;
  /** What the user has said so far. */
  listen(text: string): void;
  /** Call every frame, before life.update(). */
  update(heard: Heard): void;
}

export function createPerformer(life: Pick<Life, 'setMood' | 'act'>, random = Math.random): Performer {
  let now = 0;
  let word = -1, leant = -1;          // the last word begun, and the last one leant on
  let start = 0;                      // the first word of the clause
  let sound = -Infinity;              // when a sound was last heard
  let nodded = -Infinity, raised = -Infinity, answered = -Infinity;
  let base: Feeling | undefined, shown: Mood = 'neutral';
  let coming: Feeling | undefined, from = 0; // the model's next feeling, for the words from there on
  let known = 0;                      // how many words there are so far, heard or not
  let hushed = true;                  // the pause after the last sound has been marked
  let until = 0;                      // a feeling holds until then without words

  function show(mood: Mood, intensity: number) {
    shown = mood;
    life.setMood(mood, intensity);
  }

  /** The clause from `start`, as far as it is known. A question colours all of its sentence. */
  function read(script: readonly string[]) {
    const clause: string[] = [];
    for (let i = start; i < script.length; i++) {
      clause.push(script[i]);
      if (ENDS.test(script[i]) && (clause.length > 2 || STOPS.test(script[i]))) break;
    }
    const end = script.slice(start).find(w => STOPS.test(w)) ?? '';
    return moodOf(clause.join(' ') + (end.includes('?') ? '?' : ''));
  }

  function begin(i: number, script: readonly string[]) {
    const before = script[i - 1] ?? '', lull = now - sound > LULL;
    sound = Math.max(sound, now); // it is on its way
    until = 0;
    const fresh = lull || STOPS.test(before), phrase = fresh || (ENDS.test(before) && i - start > 2) || i - start > 8;
    if (phrase) {
      start = i;
      life.act('shift', fresh ? 1 : 0.7);
      if (fresh) life.act('breathe', 0.7 + 0.3 * random());
      if (random() < (fresh ? 0.35 : 0.15)) life.act('away');
    }
    let feeling = read(script);
    if (base && feeling && feeling.intensity < CLEAR) feeling = undefined; // the model knows better than a hint
    if (feeling && (phrase || feeling.mood !== shown)) show(feeling.mood, feeling.intensity);
    else if (fresh && !feeling) {
      const { mood, intensity } = base ?? PLAIN[Math.floor(random() * PLAIN.length)];
      show(mood, intensity);
    }
  }

  function lean(q: HeardPhone, script: readonly string[]) {
    const text = script[q.word] ?? '', plain = text.toLowerCase().replace(/[^\p{L}']/gu, '');
    if (/\?/.test(text)) return life.act('ask');
    if (DENIAL.test(plain)) return life.act('shake', 0.6 + 0.4 * random());
    const strong = STRONG.test(plain);
    if (!strong && LIGHT.test(plain)) return;
    // Louder is more, and so is the last word before a stop.
    const strength = Math.max(0.3, Math.min(1.2, 0.5 + (ENDS.test(text) ? 0.2 : 0) + (strong ? 0.35 : 0) + (q.amp - 1) * 0.9));
    if (now - nodded > 0.5 && (strength > 0.7 || random() < 0.7)) {
      nodded = now;
      life.act(random() < 0.65 ? 'nod' : random() < 0.6 ? 'lean' : 'tilt', strength);
    }
    if (now - raised > (strong ? 0.6 : 1.3) && strength > 0.55) {
      raised = now;
      life.act(random() < 0.65 ? 'brows' : random() < 0.6 ? 'brow' : 'narrow', strength);
    }
  }

  return {
    feel(mood, intensity) {
      coming = { mood, intensity };
      from = known;
    },
    listen(text) {
      if (now - answered < 1.5 || now - sound < LULL) return; // the last of these words come while the head is answering
      answered = now;
      life.act(random() < 0.7 ? 'nod' : 'brows', 0.5 + 0.4 * random());
      const feeling = moodOf(text.split(/(?<=[.!?…])\s+/).at(-1)!) ?? { mood: 'curious' as Mood, intensity: 0.5 };
      show(feeling.mood, feeling.intensity * 0.7);
      until = now + 2.5;
    },
    update({ now: at, phones, script }) {
      now = at;
      known = script.length;
      if (coming && (word >= from - 1 || now - sound > LULL)) { // the words before it have been said
        base = coming;
        coming = undefined;
        until = now + 6; // its own words take a while
        show(base.mood, base.intensity);
      }
      for (const q of phones) {
        if (q.t0 > now + EARLY) break;
        if (q.word > word) {
          word = q.word;
          begin(word, script);
        }
        if (q.stress && q.word > leant && q.t0 <= now + ON_BEAT) {
          leant = q.word;
          lean(q, script);
        }
        if (q.t0 <= now && q.t1 > sound) {
          sound = Math.min(now, q.t1);
          hushed = false;
        }
      }
      if (!hushed && now - sound > 0.1) { // people blink where they pause
        hushed = true;
        if (random() < 0.7) life.act('blink');
      }
      if (now - sound > LINGER && now > until) {
        base = undefined;
        if (shown !== 'neutral') show('neutral', 1);
      }
    },
  };
}
