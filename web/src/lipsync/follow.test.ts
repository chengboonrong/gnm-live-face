import { expect, test } from 'vitest';
import { Ear, Follower, HOP, lineOver, type VoiceModel } from './follow';
import model from './voices/gemini-Algieba.json';
import { PHONE_CHANNELS, samplePhones } from './phones';
import { wordSounds } from './words';

// A toy voice: each sound lights up one band, the same in all three of its stages.
const NAMES = ['AA', 'S', 'M', 'IY'];
const QUIET = NAMES.length, BANDS = QUIET + 1;
const one = (k: number) => Array.from({ length: BANDS }, (_, i) => (i === k ? 9 : 0));
const toy: VoiceModel = {
  edges: [],
  white: Array.from({ length: BANDS }, (_, r) => Array.from({ length: 3 * BANDS }, (_, c) => (r === c ? 1 : 0))), // changes are ignored
  quiet: one(QUIET),
  sounds: Object.fromEntries(NAMES.map((p, k) => [p, { mean: [one(k), one(k), one(k)], sec: [0.02, 0.04, 0.02] }])),
};
const WORDS: Record<string, string[]> = { ma: ['M', 'AA1'], see: ['S', 'IY1'], seem: ['S', 'IY1', 'M'], hm: [] };

function rig() {
  const f = new Follower(toy, w => WORDS[w] ?? []);
  let t = 0;
  function hear(p: string, sec: number, loudness = -7) {
    const bands = one(p ? NAMES.indexOf(p) : QUIET);
    for (let i = 0; i < Math.round(sec / HOP); i++) f.hop(bands, loudness, t += HOP);
  }
  return { f, hear, now: () => t, order: (at = t) => f.phones(at).map(q => q.p).join(' ') };
}

test('times each sound of the known words, and pauses only where the voice does', () => {
  const { f, hear } = rig();
  f.say('Ma see');
  hear('', 0.5); hear('M', 0.1); hear('AA', 0.3); hear('', 0.2); hear('S', 0.08); hear('IY', 0.08); hear('', 0.2);
  const want = [['M', 0.5, 0.6], ['AA', 0.6, 0.9], ['S', 1.1, 1.18], ['IY', 1.18, 1.26]] as const;
  const got = f.phones(0.8); // asked late, as for a loudspeaker that plays late
  expect(got.map(q => q.p)).toEqual(want.map(w => w[0]));
  want.forEach(([, t0, t1], i) => {
    expect(Math.abs(got[i].t0 - t0)).toBeLessThan(0.02);
    expect(Math.abs(got[i].t1 - t1)).toBeLessThan(0.02);
  });
  expect(got.map(q => q.word)).toEqual([0, 0, 1, 1]);
  expect(got.map(q => q.stress)).toEqual([false, true, false, true]);
});

test('knows the coming sounds before they are heard, up to the next stop', () => {
  const { f, hear, now, order } = rig();
  f.say('ma see. ma');
  hear('', 0.3); hear('M', 0.1);
  expect(order()).toBe('M AA S IY');
  expect(f.phones(now()).at(-1)!.t0).toBeGreaterThan(now());
  expect(f.script).toEqual(['ma', 'see.', 'ma']);
});

test('opens each sound by its own loudness, not by the next one', () => {
  const { f, hear, order } = rig();
  f.say('see ma');
  hear('', 0.2, -60); hear('S', 0.08, -20); hear('IY', 0.08, -20); hear('M', 0.08, 0); hear('AA', 0.12, 0); hear('', 0.1, -60);
  expect(order(0.4)).toBe('S IY M AA');
  expect(f.phones(0.4).map(q => q.amp.toFixed(2))).toEqual(['0.70', '0.70', '1.25', '1.25']);
});

test('lips let go of a closure when it opens, and stay shut before silence', () => {
  const { f, hear, now } = rig();
  f.say('ma seem');
  hear('', 0.2); hear('M', 0.1); hear('AA', 0.1); hear('S', 0.1); hear('IY', 0.1); hear('M', 0.1); hear('', 0.3);
  const [first] = f.phones(0.3);
  expect(first.open).toBeGreaterThanOrEqual(first.t0);
  expect(first.open).toBeLessThan(first.t1);
  const last = f.phones(now() - 0.3).at(-1)!;
  expect(last.p).toBe('M');
  expect(last.open).toBeUndefined();
});

test('keeps a number whole, and the punctuation with the word before it', () => {
  const asked: string[] = [];
  const f = new Follower(toy, w => { asked.push(w); return ['AA']; });
  f.say('It’s 3.5, or 1,000. So…done');
  expect(asked).toEqual(["it's", '3.5', 'or', '1,000', 'so', 'done']);
  expect(f.script).toEqual(["It's", '3.5,', 'or', '1,000.', 'So…', 'done']);
});

test('joins a word split between two pieces, but not across a space', () => {
  const { f, hear, order } = rig();
  f.say('see'); f.say('m ma');
  hear('', 0.2); hear('S', 0.08); hear('IY', 0.08); hear('M', 0.16); hear('AA', 0.08); hear('', 0.1);
  expect(order(0.4)).toBe('S IY M M AA');
  expect(f.script).toEqual(['seem', 'ma']);
  f.skip();
  f.say('see'); f.say(' ma');
  hear('', 0.7); hear('S', 0.1); hear('IY', 0.1); hear('M', 0.1);
  expect(order()).toBe('S IY M AA');
});

test('is lost without words, soon after the last one, and drops unheard words with the next reply', () => {
  const { f, hear, now, order } = rig();
  expect(f.lost(0)).toBe(true);
  f.say('hm'); // nothing to follow in it
  hear('S', 0.1);
  expect(f.lost(now())).toBe(true);
  f.say(' ma ma');
  hear('', 0.2); hear('M', 0.1); hear('AA', 0.1); hear('', 1);
  expect(f.lost(now())).toBe(false); // one "ma" is still to come
  f.finish();                        // but it never does
  f.say('see');
  hear('S', 0.1); hear('IY', 0.1);
  expect(order()).toBe('S IY');
  hear('', 0.2);
  expect(f.lost(now())).toBe(false);
  hear('', 0.3);
  expect(f.lost(now())).toBe(true);
  expect(f.lost(now() - 0.4)).toBe(false); // a late loudspeaker is still playing it
});

test('a sound without words keeps its other driver until it is heard, even if words have come since', () => {
  const { f, hear, now } = rig();
  hear('AA', 1);
  const laugh = now() - 0.2;
  f.say('ma ma');
  hear('', 0.2);
  expect(f.lost(laugh)).toBe(true);
  expect(f.lost(now())).toBe(false);
  hear('M', 0.1); hear('AA', 0.1); hear('', 0.1);
  f.skip(); // interrupted
  hear('', 0.1);
  expect(f.lost(laugh)).toBe(true);
  expect(f.lost(now() - 0.3)).toBe(false);
});

test('a line is over at a stop, not while it is spoken, between words or where the voice is cut off', () => {
  const { f, hear, now } = rig();
  const over = (at = now() - 0.1) => lineOver(f.phones(at), f.script, at);
  f.say('ma see. ma see ma.');
  hear('', 0.3);
  expect(over()).toBe(false); // nothing was said yet
  hear('M', 0.1); hear('AA', 0.2); hear('S', 0.1); hear('IY', 0.2);
  for (let at = 0.3; at < now() - 0.05; at += 0.01) expect(over(at)).toBe(false);
  hear('', 0.3);
  expect(over()).toBe(true);
  hear('M', 0.08);
  expect(over()).toBe(false); // it comes 20 ms later, and the lips have to be shut for it in time
  hear('AA', 0.2); hear('', 0.3);
  expect(over()).toBe(false); // cut off: "see ma." was still to come
});

test('stays in range and quick over a long reply', () => {
  const { f, hear, now } = rig();
  for (let i = 0; i < 300; i++) f.say(' ma see');
  for (let i = 0; i < 300; i++) { hear('M', 0.08); hear('AA', 0.08); hear('S', 0.08); hear('IY', 0.08); }
  const out = samplePhones(f.phones(now() - 0.13), now() - 0.13, {});
  for (const ch of PHONE_CHANNELS) expect(out[ch]).toBeGreaterThanOrEqual(0);
  expect(f.phones(now()).length).toBeLessThan(15);
  expect(f.phones(now())[0].word).toBeGreaterThan(590); // it has kept up
});

test('hears a tone in its own band, the same at any sample rate', () => {
  const band = model.edges.findIndex(hz => hz > 1000) - 1;
  for (const rate of [44100, 48000, 96000]) {
    const hop = Math.round(rate * HOP), ear = new Ear(rate, hop, model.edges);
    let bands: number[] = [];
    for (let b = 0; b < 8; b++) {
      bands = ear.hear(Float32Array.from({ length: hop }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 1000 * (b * hop + i) / rate)));
    }
    expect(bands.indexOf(Math.max(...bands))).toBe(band);
    expect(bands[band]).toBeGreaterThan(-3);
    expect(bands[band + 4]).toBeLessThan(-40);
  }
});

test('spells words out: dictionary first, then numbers, then spelling rules', () => {
  const dict = "\ntwo t'U\nforty f'orty\nit's 'its\n";
  expect(wordSounds(dict, "it's")).toEqual(['IH1', 'T', 'S']);
  expect(wordSounds(dict, '42')).toEqual(['F', 'AO1', 'R', 'T', 'IY', 'T', 'UW1']);
  expect(wordSounds(dict, "'forty'")).toEqual(wordSounds(dict, 'forty'));
  for (const w of ['zorblat', 'mama', '7', 'über', "'", '你好', 'f', '']) {
    const sounds = wordSounds(dict, w);
    expect(sounds.every(p => p.replace('1', '') in model.sounds)).toBe(true);
    if (/^[a-z7]/.test(w)) expect(sounds.length).toBeGreaterThan(0);
  }
});
