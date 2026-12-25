import { expect, test } from 'vitest';
import { clean, CLAY, decode, encode, PERSON, type Character } from './character';

const mine: Character = {
  base: 'f3', shape: { face_width: -0.42, nose_2: 1 }, hair: 'bob', brows: 'soft',
  colors: { skin: '#eadfce', hair: '#b4582a', eyes: '#4f7350' }, voice: { gemini: 'Kore', gpt: 'halo' }, own: ['hair', 'gpt'],
};

test('a code brings back the same character, also when a chat broke it into lines', () => {
  const code = encode(mine);
  expect(code).toMatch(/^[\w-]+$/);
  expect(decode(code)).toEqual(mine);
  expect(decode(` ${code.replace(/.{40}/g, '$&\n')} `)).toEqual(mine);
});

test('a code is short: hundredths are enough and the middle is left out', () => {
  const shape = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`some_slider_${i}`, i % 2 ? 0 : i / 97]));
  expect(decode(encode({ ...mine, shape }))!.shape).toEqual(Object.fromEntries(
    Object.entries(shape).filter(([, v]) => v).map(([k, v]) => [k, Math.round(v * 100) / 100])));
  expect(encode({ ...mine, shape }).length).toBeLessThan(900);
});

test.each(['', 'hello', 'test', '🙂', btoa('123'), btoa('null'), btoa('{}'), btoa('[]'), btoa('{"base":7}'), encode(mine).slice(0, 80)])(
  '%j is not a character', code => expect(decode(code)).toBeUndefined());

test('the head from photos goes along, also under another one', () => {
  const person = Array.from({ length: 25 }, (_, i) => Math.sin(i) * 3), short = person.map(x => Math.round(100 * x) / 100);
  const c = decode(encode({ ...mine, base: PERSON, person }))!;
  expect(c).toEqual({ ...mine, base: PERSON, person: short });
  expect(decode(encode({ ...c, base: 'f3' }))).toEqual({ ...mine, person: short });
  expect(encode({ ...mine, base: PERSON, person }).length).toBeLessThan(700);
  expect(clean({ base: PERSON, person: [99, -99] }).person).toEqual([6, -6]);
});

test.each([undefined, [], 'abc', [1, '2'], [1, null], [NaN], new Array(100).fill(0)])('without numbers that make a head, as in %j, it is the clay one', person => {
  expect(clean({ base: PERSON, person })).toEqual(clean({}));
  expect(clean({ base: 'f3', person })).toEqual(clean({ base: 'f3' }));
});

test('what does not fit becomes the default', () => {
  expect(clean('nonsense')).toEqual({ ...CLAY, own: [] });
  const c = clean({
    base: '../../etc', hair: 7, brows: 'arched', shape: { ok: 3, 'not ok': 1, bad: 'x', worse: NaN, none: 0 },
    colors: { skin: 'red', hair: '#ABCDEF' }, voice: { gemini: '<b>' }, own: ['hair', 'nose'],
  });
  expect(c).toEqual({
    ...CLAY, brows: 'arched', shape: { ok: 1 }, colors: { ...CLAY.colors, hair: '#abcdef' }, own: ['hair'],
  });
});
