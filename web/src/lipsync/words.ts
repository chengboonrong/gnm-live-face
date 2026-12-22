// English words -> the sounds of phones.ts, with a 1 after the stressed vowel: "wonder" is
// W AH1 N D ER. CMUdict (public/words.txt, made by tools/bake_words.py) knows most words;
// lipsync-en's spelling rules cover the rest.

import { LipsyncEn } from '../vendor/lipsync-en.mjs';
import { SOUND } from './visemes';

const CODE: Record<string, string> = { // the letters bake_words.py writes
  a: 'AA', A: 'AE', u: 'AH', x: 'AX', o: 'AO', H: 'AW', I: 'AY', e: 'EH', R: 'ER', E: 'EY', i: 'IH', y: 'IY',
  O: 'OW', Y: 'OY', v: 'UH', U: 'UW', b: 'B', C: 'CH', d: 'D', q: 'DH', f: 'F', g: 'G', h: 'HH', j: 'JH',
  k: 'K', l: 'L', m: 'M', n: 'N', N: 'NG', p: 'P', r: 'R', s: 'S', S: 'SH', t: 'T', T: 'TH', V: 'V', w: 'W',
  J: 'Y', z: 'Z', Z: 'ZH',
};
const rules = new LipsyncEn();

/** `dict` is the text of words.txt; empty works too, on the rules alone. */
export function wordSounds(dict: string, word: string): string[] {
  const at = dict.indexOf(`\n${word} `);
  if (at >= 0) {
    const letters = dict.slice(at + word.length + 2, dict.indexOf('\n', at + 1));
    return Array.from(letters.matchAll(/('?)(.)/g), ([, stress, c]) => CODE[c] + (stress && '1'));
  }
  const bare = word.replace(/^'+|'+$/g, ''); // quoted, not 'til or dogs', which are listed
  if (bare !== word) return wordSounds(dict, bare);
  const plain: string[] = rules.preProcessText(word).toLowerCase().match(/[a-z']+/g) ?? [];
  if (plain.length > 1 || (plain[0] && plain[0] !== word)) return plain.flatMap(w => wordSounds(dict, w)); // "42", "cafés"
  const sounds = plain.flatMap(w => rules.wordsToVisemes(w.toUpperCase()).visemes as string[]).flatMap(v => SOUND[v as 'aa'] ?? []);
  const vowel = sounds.findIndex(p => /^[AEIOU]/.test(p));
  if (vowel >= 0) sounds[vowel] += '1'; // most English words lean on the first
  return sounds;
}
