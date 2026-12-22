import { expect, test } from 'vitest';
import { Ear, Follower, type VoiceModel } from './follow';
import model from './voice-model.json';
import { PHONE_CHANNELS, samplePhones } from './phones';
import { wordSounds } from './words';

// A toy voice: each sound lights up one band, and loudness does not change within a sound.
const NAMES = ['AA', 'S', 'M', 'IY'];
const one = (k: number) => Array.from({ length: 16 }, (_, i) => (i === k ? 5 : 0));
const toy: VoiceModel = {
  white: Array.from({ length: 16 }, (_, r) => Array.from({ length: 16 }, (_, c) => (r === c && c < 8 ? 1 : 0))),
  quiet: one(7),
  sounds: Object.fromEntries(NAMES.map((p, k) => [p, { mean: one(k), sec: 0.08 }])),
};
const WORDS: Record<string, string[]> = { ma: ['M', 'AA'], see: ['S', 'IY'], seem: ['S', 'IY', 'M'], hm: [] };

function rig() {
  const f = new Follower(toy, w => WORDS[w] ?? []);
  let t = 0;
  return {
    f,
    now: () => t,
    hear(p: string, sec: number, loudness = -7) {
      const bands = one(p ? NAMES.indexOf(p) : 7).slice(0, 8);
      for (let i = 0; i < Math.round(sec * 100); i++) f.hop(bands, loudness, t += 0.01);
    },
    order: () => f.phones().map(q => q.p).join(' '),
  };
}

test('times each sound of the known words, and pauses only where the voice does', () => {
  const { f, hear } = rig();
  f.say('Ma see');
  hear('', 0.5); hear('M', 0.1); hear('AA', 0.7); hear('', 0.2); hear('S', 0.08); hear('IY', 0.08); hear('', 0.04);
  const got = f.phones().map(({ p, t0, t1 }) => [p, t0, t1] as const);
  const want = [['AA', 0.6, 1.3], ['S', 1.5, 1.58], ['IY', 1.58, 1.66]] as const;
  expect(got.map(g => g[0])).toEqual(want.map(w => w[0]));
  want.forEach(([, t0, t1], i) => {
    expect(Math.abs(got[i][1] - t0)).toBeLessThan(0.02);
    expect(Math.abs(got[i][2] - t1)).toBeLessThan(0.02);
  });
});

test('knows the coming sounds before they are heard', () => {
  const { f, hear, order } = rig();
  f.say('ma');
  hear('', 0.3); hear('M', 0.1);
  expect(order()).toBe('M AA');
});

test('opens each sound by its own loudness, not by the next one', () => {
  const { f, hear } = rig();
  f.say('see ma');
  hear('', 0.2, -60); hear('S', 0.08, -20); hear('IY', 0.08, -20); hear('M', 0.08, 0); hear('AA', 0.12, 0);
  expect(f.phones().map(q => [q.p, q.amp.toFixed(2)])).toEqual([['S', '0.70'], ['IY', '0.70'], ['M', '1.25'], ['AA', '1.25']]);
});

test('keeps a number whole, and drops the full stop after it', () => {
  const asked: string[] = [];
  const f = new Follower(toy, w => { asked.push(w); return ['AA']; });
  f.say('It’s 3.5, or 1,000. So…done');
  expect(asked).toEqual(["it's", '3.5', 'or', '1,000', 'so', 'done']);
});

test('joins a word split between two pieces, but not across a space', () => {
  const { f, hear, order } = rig();
  f.say('see'); f.say('m ma');
  hear('', 0.2); hear('S', 0.08); hear('IY', 0.08); hear('M', 0.08); hear('M', 0.06); hear('AA', 0.08);
  expect(order()).toBe('S IY M M AA');
  f.reset();
  f.say('see'); f.say(' ma');
  hear('', 0.7); hear('S', 0.1);
  expect(order().startsWith('S IY')).toBe(true);
  hear('IY', 0.1); hear('M', 0.1);
  expect(order()).toBe('S IY M AA');
});

test('is lost without words, soon after the last one, and drops unheard words with the next reply', () => {
  const { f, hear, order } = rig();
  expect(f.lost).toBe(true);
  f.say('hm');
  expect(f.lost).toBe(true); // nothing to follow in it
  f.say(' ma ma');
  expect(f.lost).toBe(false);
  hear('', 0.2); hear('M', 0.1); hear('AA', 0.1); hear('', 1);
  f.finish(); // one "ma" was never spoken
  f.say('see');
  hear('S', 0.1); hear('IY', 0.1);
  expect(order()).toBe('S IY');
  hear('', 0.2);
  expect(f.lost).toBe(false);
  hear('', 0.4);
  expect(f.lost).toBe(true);
});

test('stays in range and quick over a long reply', () => {
  const { f, hear, now } = rig();
  for (let i = 0; i < 300; i++) f.say(' ma see');
  for (let i = 0; i < 300; i++) { hear('M', 0.08); hear('AA', 0.08); hear('S', 0.08); hear('IY', 0.08); }
  const out = samplePhones(f.phones(), now() - 0.13, {});
  for (const ch of PHONE_CHANNELS) expect(out[ch]).toBeGreaterThanOrEqual(0);
  expect(f.phones().length).toBeLessThan(15);
});

test('hears a tone in its own band, the same at any sample rate', () => {
  for (const rate of [44100, 48000, 96000]) {
    const hop = rate / 100, ear = new Ear(rate, hop);
    let bands: number[] = [];
    for (let b = 0; b < 5; b++) {
      bands = ear.hear(Float32Array.from({ length: hop }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 1000 * (b * hop + i) / rate)));
    }
    expect(bands.indexOf(Math.max(...bands))).toBe(2); // 800-1300 Hz
    expect(bands[2]).toBeGreaterThan(-3);
    expect(bands[6]).toBeLessThan(-40);
  }
});

test('spells words out: dictionary first, then numbers, then spelling rules', () => {
  const dict = "\ntwo TU\nforty forTI\nit's iTs\n";
  expect(wordSounds(dict, "it's")).toEqual(['IH', 'T', 'S']);
  expect(wordSounds(dict, '42')).toEqual(['F', 'AO', 'R', 'T', 'IY', 'T', 'UW']);
  expect(wordSounds(dict, "'forty'")).toEqual(wordSounds(dict, 'forty'));
  for (const w of ['zorblat', 'mama', '7', 'über', "'", '你好', 'f', '']) {
    const sounds = wordSounds(dict, w);
    expect(sounds.every(p => p in model.sounds)).toBe(true);
    if (/^[a-z7]/.test(w)) expect(sounds.length).toBeGreaterThan(0);
  }
});
