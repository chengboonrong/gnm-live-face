// English words -> the mouth sounds of phones.ts. CMUdict (public/words.txt, made by
// tools/bake_words.py) knows most words; lipsync-en's spelling rules cover the rest.

import { LipsyncEn } from '../vendor/lipsync-en.mjs';

const CODE: Record<string, string> = { // the letters bake_words.py writes
  a: 'AA', A: 'AE', u: 'AH', o: 'AO', e: 'EH', i: 'IH', I: 'IY', v: 'UH', U: 'UW', w: 'W', r: 'R', c: 'SH',
  s: 'S', z: 'Z', t: 'TH', d: 'DH', T: 'T', D: 'D', n: 'N', l: 'L', k: 'K', g: 'G', G: 'NG', p: 'P', b: 'B',
  m: 'M', f: 'F', V: 'V',
};
const RULE: Record<string, string> = {
  PP: 'P', FF: 'F', TH: 'TH', DD: 'D', kk: 'K', CH: 'SH', SS: 'S', nn: 'N', RR: 'R',
  aa: 'AA', E: 'EH', I: 'IH', O: 'AO', U: 'UW',
};
const rules = new LipsyncEn();

/** `dict` is the text of words.txt; empty works too, on the rules alone. */
export function wordSounds(dict: string, word: string): string[] {
  const at = dict.indexOf(`\n${word} `);
  if (at >= 0) return [...dict.slice(at + word.length + 2, dict.indexOf('\n', at + 1))].map(c => CODE[c]);
  const bare = word.replace(/^'+|'+$/g, ''); // quoted, not 'til or dogs', which are listed
  if (bare !== word) return wordSounds(dict, bare);
  const plain: string[] = rules.preProcessText(word).toLowerCase().match(/[a-z']+/g) ?? [];
  if (plain.length > 1 || (plain[0] && plain[0] !== word)) return plain.flatMap(w => wordSounds(dict, w)); // "42", "cafés"
  return plain.flatMap(w => rules.wordsToVisemes(w.toUpperCase()).visemes as string[]).flatMap(v => RULE[v] ?? []);
}
