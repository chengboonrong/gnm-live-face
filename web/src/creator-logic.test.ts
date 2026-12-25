import { expect, test } from 'vitest';
import { clean, CLAY, PERSON, type Character } from './character';
import { CLAYS, createHistory, EYES, HAIRS, randomCharacter, withOwn, withPhotos, withSex, withShape, type Parts } from './creator-logic';

const base = (id: string, sex: 'female' | 'male' | 'any') => ({ id, label: id, sex, at: 0, joints: [], lids: [0, 0] as [number, number] });
const voice = (id: string, sex: 'female' | 'male') => ({ id, label: id, sex, about: '', model: () => Promise.reject() });
const parts: Parts = {
  bases: [base('clay', 'any'), base('f1', 'female'), base('f2', 'female'), base('m1', 'male'), base('m2', 'male')],
  sliders: ['width', 'chin', 'nose'].map(id => ({ id, label: id, group: 'Face', low: '', high: '', at: 0, count: 0, joints: [], lids: [0, 0] })),
  hair: [{ id: 'none', label: '' }, { id: 'curls', label: '' }, { id: 'bob', label: '', sex: 'female' }, { id: 'crop', label: '', sex: 'male' }],
  brows: [{ id: 'none', label: '' }, { id: 'soft', label: '' }, { id: 'full', label: '', sex: 'male' }],
  voices: { gemini: [voice('Kore', 'female'), voice('Algieba', 'male')], gpt: [voice('halo', 'female'), voice('vesper', 'male')] },
};
const clay = clean(CLAY);

test('undo and redo walk the steps, and a new step forgets those ahead', () => {
  const h = createHistory('a');
  h.add('b'); h.add('c');
  expect([h.undo(), h.undo(), h.undo()]).toEqual(['b', 'a', 'a']);
  expect([h.canUndo, h.canRedo, h.redo()]).toEqual([false, true, 'b']);
  h.add('d');
  expect([h.now, h.canRedo, h.undo(), h.undo()]).toEqual(['d', false, 'b', 'a']);
});

test('one gesture is one step: a held key, a double click', () => {
  const h = createHistory(0);
  for (let i = 1; i <= 50; i++) h.add(i, 'width', 33 * i);
  expect([h.now, h.undo()]).toEqual([50, 0]);
  h.redo();
  h.add(60, 'width', 1700); // after a redo it is something new
  h.add(61, 'chin', 1710);
  h.add(62, 'chin', 2400);
  expect([h.undo(), h.undo(), h.undo(), h.undo()]).toEqual([61, 60, 50, 0]);
});

test('a double click on a slider that was in the middle leaves no step, and none before it is lost', () => {
  const h = createHistory(0);
  h.add(5, 'chin', 0);
  h.add(7, 'width', 1000); h.add(5, 'width', 1200); // the click moved it, the double click put it back
  h.add(8, 'width', 1300);
  expect([h.undo(), h.undo(), h.canUndo]).toEqual([5, 0, false]);
});

test('what changes nothing is no step, and leaves those ahead alone', () => {
  const h = createHistory('a');
  h.add('b');
  h.undo();
  h.add('a', 'a click on a slider that did not move it');
  expect([h.canUndo, h.canRedo, h.redo()]).toEqual([false, true, 'b']);
});

test('sliders in another order are no step either', () => {
  const at = (shape: Record<string, number>) => ({ ...CLAY, shape });
  const h = createHistory(at({ a: 0.5, b: 0.3 }));
  h.add(at({ a: 0.5 }));
  h.undo();
  h.add(at({ b: 0.3, a: 0.5 })); // a pull that Escape took back, after one of them had been in the middle
  expect([h.canUndo, h.canRedo]).toEqual([false, true]);
  h.add(at({ b: 0.5, a: 0.3 }));
  expect([h.canUndo, h.canRedo]).toEqual([true, false]);
});

test('a slider in the middle is left out', () => {
  expect(withShape({ ...clay, shape: { a: 0.5, b: 0.2 } }, { b: 0, c: -1 }).shape).toEqual({ a: 0.5, c: -1 });
});

test('the other sex brings a head, hair, brows and voices of its own', () => {
  const her = withSex(clay, 'female', parts);
  expect(her).toMatchObject({ base: 'f1', hair: 'bob', brows: 'soft', voice: { gemini: 'Kore', gpt: 'halo' }, colors: clay.colors });
  expect(withSex(her, 'male', parts)).toMatchObject({ base: 'm1', hair: 'crop', brows: 'full', voice: { gemini: 'Algieba', gpt: 'vesper' } });
});

test('the head from photos stays when a sex is chosen, and comes back after another head', () => {
  const me = withPhotos(clay, [1.234, -0.5], true, parts.brows), him = withSex(me, 'male', parts);
  expect(him).toMatchObject({ base: PERSON, person: [1.23, -0.5], hair: 'crop', brows: 'full', voice: { gemini: 'Algieba', gpt: 'vesper' } });
  expect(randomCharacter(him, 'male', parts)).toMatchObject({ base: expect.stringMatching(/^m/), person: [1.23, -0.5] });
});

test('a new head from photos starts without sliders, and gets brows unless nobody wants any', () => {
  const some = { ...clay, shape: { nose: 1 } };
  expect(withPhotos(some, [1], true, parts.brows)).toMatchObject({ shape: {}, brows: 'soft', hair: 'none' });
  expect(withPhotos({ ...some, brows: 'full' }, [1], true, parts.brows).brows).toBe('full');
  expect(withPhotos({ ...some, own: ['brows'] }, [1], true, parts.brows).brows).toBe('none');
  expect(withPhotos(some, [1], false, parts.brows)).toMatchObject({ shape: { nose: 1 }, brows: 'none' }); // one more photo of the same person
});

test('but keeps what the user has chosen, and the shape they made', () => {
  const mine: Character = { ...clay, hair: 'curls', voice: { gemini: 'Kore', gpt: 'halo' }, shape: { nose: 1 } };
  const chosen = { ...mine, own: withOwn({ ...mine, own: withOwn(mine, 'hair') }, 'gemini') };
  expect(withSex(chosen, 'male', parts)).toMatchObject({
    base: 'm1', hair: 'curls', brows: 'full', voice: { gemini: 'Kore', gpt: 'vesper' }, shape: { nose: 1 },
  });
  expect(withSex({ ...clay, hair: 'none', own: ['hair'] }, 'female', parts).hair).toBe('none'); // bald on purpose
});

test('a random head keeps the sex and the voice, stays moderate, and its colours go together', () => {
  let seed = 7;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const mine: Character = { ...clay, voice: { gemini: 'Puck', gpt: 'pearl' }, own: ['hair', 'gemini'] };
  const seen = new Set<string>(), values: number[] = [];
  for (let i = 0; i < 400; i++) for (const sex of ['female', 'male'] as const) {
    const c = randomCharacter(mine, sex, parts, random);
    expect(c.base).toMatch(sex === 'female' ? /^f/ : /^m/);
    expect(c.voice).toEqual(mine.voice);
    expect(c.own).toEqual(['gemini']);
    expect(c.brows).not.toBe('none');
    expect([c.hair, c.brows]).not.toContain(sex === 'female' ? 'crop' : 'bob');
    if (sex === 'female') expect([c.hair, c.brows]).not.toContain('none');
    const skin = CLAYS.find(x => x.color === c.colors.skin)!;
    expect(skin.goes[0]).toContain(HAIRS.find(x => x.color === c.colors.hair)!.label);
    expect(skin.goes[1]).toContain(EYES.find(x => x.color === c.colors.eyes)!.label);
    expect(clean(c)).toEqual(c); // nothing that a code would lose
    values.push(...Object.values(c.shape));
    seen.add(c.base).add(c.hair);
  }
  expect(Math.max(...values.map(Math.abs))).toBeLessThanOrEqual(0.5);
  expect(values.filter(v => Math.abs(v) < 0.25).length / values.length).toBeGreaterThan(0.75);
  expect([...seen].sort()).toEqual(['bob', 'crop', 'curls', 'f1', 'f2', 'm1', 'm2', 'none']);
});

test('without the heads, chance still finds hair and colours', () => {
  const c = randomCharacter(clay, 'female', { ...parts, bases: [], sliders: [] });
  expect(c).toMatchObject({ base: 'clay', shape: {} });
  expect(c.hair).not.toBe('none');
});

test('every clay names hair and eyes that exist', () => {
  for (const { goes } of CLAYS) {
    for (const name of goes[0].split(', ')) expect(HAIRS.map(x => x.label)).toContain(name);
    for (const name of goes[1].split(', ')) expect(EYES.map(x => x.label)).toContain(name);
  }
});
