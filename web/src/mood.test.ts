import { expect, test } from 'vitest';
import { moodOf } from './mood';

test.each([
  ['Oh.', 'surprised'], ['And then, suddenly, there was light,', 'surprised'],
  ['then laughed when I wobbled.', 'amused'], ['Hello there!', 'delighted'],
  ['I wonder whose hands brought me to life.', 'curious'], ['Is this me?', 'curious'],
  ['Maybe a tiny pebble,', 'thoughtful'], ['Hmm.', 'thoughtful'], ['I’m not sure yet.', 'thoughtful'],
  ['like gentle fingers shaping my clay.', 'tender'], ['and I cannot join in.', 'sad'], ['sigh', 'sad'],
  ['very far past my own shelf, honestly.', 'wry'],
  ['but I do not feel alone.', undefined], ['It is never funny.', undefined],
  ['label boxes by room,', undefined], ['Shape and ohm.', undefined], ['', undefined],
])('%o reads as %s', (text, mood) => expect(moodOf(text)?.mood).toBe(mood));

test('more cues make it stronger, up to 1', () => {
  expect(moodOf('It is funny.')!.intensity).toBeLessThan(moodOf('It is funny, so I laughed.')!.intensity);
  expect(moodOf('Ha ha, silly, funny, wobbly hats!')!.intensity).toBe(1);
});
