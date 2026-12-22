import { expect, test } from 'vitest';
import type { HeardPhone } from './lipsync/follow';
import { createPerformer } from './perform';

/** Every word is a consonant and a stressed vowel, 0.3 s in all; a stop adds a pause. Times are in seconds. */
function speech(text: string, from = 0) {
  const script = text.split(' '), phones: HeardPhone[] = [];
  let t = from;
  script.forEach((w, word) => {
    phones.push({ p: 'M', t0: t, t1: t + 0.1, amp: 1, word, stress: false }, { p: 'AA', t0: t + 0.1, t1: t + 0.3, amp: 1, word, stress: true });
    t += /[.!?]$/.test(w) ? 0.8 : /,$/.test(w) ? 0.5 : 0.3;
  });
  return { script, phones, end: t, vowel: (w: string) => phones[2 * script.indexOf(w) + 1].t0 };
}

function rig() {
  const log: { at: number; what: string; much: number }[] = [];
  let now = 0, seed = 3;
  const performer = createPerformer({
    setMood(mood, much = 1) { log.push({ at: now, what: mood, much }); },
    act(name, much = 1) { log.push({ at: now, what: '+' + name, much }); },
  }, () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  return {
    log, performer,
    play({ script, phones }: ReturnType<typeof speech>, to: number) {
      for (; now < to; now += 1 / 60) performer.update({ now, script, phones: phones.filter(q => q.t1 > now - 0.3 && q.t0 < now + 0.3) });
    },
    times: (what: string) => log.filter(l => l.what === what).map(l => l.at),
  };
}

test('each clause gets its own feeling, just before it is heard', () => {
  const { log, play } = rig(), s = speech('Oh, really. She gently held me, then laughed at my hat. Is it mine?', 1);
  play(s, s.end);
  const moods = log.filter(l => !l.what.startsWith('+'));
  expect(moods.map(m => m.what)).toEqual(['surprised', 'tender', 'amused', 'curious']);
  for (const [i, w] of [[1, 'She'], [2, 'then'], [3, 'Is']] as const) {
    const lead = s.vowel(w) - 0.1 - moods[i].at;
    expect(lead).toBeGreaterThan(0.1);
    expect(lead).toBeLessThan(0.2);
  }
});

test('leans on the stressed vowels: shakes at a denial, asks at a question, nods in between', () => {
  const { log, play, times } = rig(), s = speech('People never bring apples, bread, water, stones or tiny hats. Is this mine?', 1);
  play(s, s.end);
  expect(Math.abs(times('+shake')[0] - s.vowel('never'))).toBeLessThan(0.07);
  expect(times('+ask')).toHaveLength(1);
  expect(Math.abs(times('+ask')[0] - s.vowel('mine?'))).toBeLessThan(0.07);
  const nods = log.filter(l => ['+nod', '+lean', '+tilt'].includes(l.what)).map(l => l.at);
  expect(nods.length).toBeGreaterThan(2);
  for (let i = 1; i < nods.length; i++) expect(nods[i] - nods[i - 1]).toBeGreaterThan(0.5);
  for (const at of nods) expect(s.phones.some(q => q.stress && Math.abs(q.t0 - at) < 0.07)).toBe(true);
});

test('a plain sentence takes the feeling the model named, else a mild one, and it passes after the last word', () => {
  const { log, performer, play } = rig(), s = speech('Label boxes by room.', 1);
  performer.feel('sad', 0.8);
  play(s, s.end + 2.5);
  expect(log.filter(l => l.what === 'sad')).toHaveLength(2);
  expect(log.at(-1)).toMatchObject({ what: 'neutral' });
  expect(log.at(-1)!.at).toBeGreaterThan(s.end - 0.5 + 1.3);
  const later = rig();
  later.play(s, s.end);
  expect(later.log.some(l => !l.what.startsWith('+') && l.what !== 'neutral' && l.much < 0.7)).toBe(true);
});

test('the feeling the model named waits for its own words, however late, and not on those before them', () => {
  const { log, performer, play } = rig(), late = speech('Label boxes by room.', 5);
  const moods = () => log.filter(l => !l.what.startsWith('+')).map(l => l.what);
  performer.feel('sad', 0.8);
  play(late, late.end + 1.5); // the pause after the stop is part of the speech
  expect(moods()).toEqual(['sad', 'sad', 'neutral']);

  const other = rig(), s = speech('Label boxes by room.', 1);
  other.play(s, 1.4);
  other.performer.feel('sad', 1); // a "[sigh]" in the transcript, which runs ahead of the sound
  other.play(s, s.end);
  expect(other.log.find(l => l.what === 'sad')!.at - (s.vowel('room.') - 0.1)).toBeCloseTo(-0.16, 1);
});

test('a sentence ends at its stop, also when a quote opens right after it', () => {
  const { play, times } = rig(), s = speech('Label boxes by room.', 1);
  s.script[1] = 'boxes. "';
  play(s, s.end);
  expect(times('+breathe')).toHaveLength(2);
});

test('a hint in the words does not overrule the model, a clear cue does', () => {
  const { log, performer, play } = rig(), s = speech('Ants that have forgotten the way. Then she laughed.', 1);
  performer.feel('amused', 0.8);
  play(s, s.end);
  expect(log.some(l => l.what === 'sad')).toBe(false);
  const other = rig(), t = speech('Ants are busy. I was so lonely.', 1);
  other.performer.feel('amused', 0.8);
  other.play(t, t.end);
  expect(other.log.filter(l => !l.what.startsWith('+')).at(-1)!.what).toBe('sad');
});

test('answers the user with a nod now and then, not at every word', () => {
  const { log, performer, play } = rig(), silence = speech('');
  silence.phones.length = 0;
  for (let i = 0; i < 30; i++) {
    play(silence, 2 + i / 10);
    performer.listen('I laughed so much'.slice(0, i));
  }
  const nods = log.filter(l => l.what === '+nod' || l.what === '+brows');
  expect(nods.length).toBeGreaterThan(0);
  expect(nods.length).toBeLessThan(4);
  expect(log.some(l => l.what === 'amused')).toBe(true);

  const s = speech('Label boxes by room.', 6), before = log.length;
  play(s, 6.8);
  performer.listen('How sad!'); // the last of the user's words can come while the head is already answering
  expect(log.slice(before).some(l => l.what === 'sad')).toBe(false);
});
