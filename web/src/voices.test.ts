import { expect, test, vi } from 'vitest';
import { CLAY } from './character';
import { shapeOf } from './lipsync/phones';
import { VOICES } from './voices';

const { readFileSync } = await vi.importActual<{ readFileSync(path: string): Uint8Array }>('node:fs');
const all = Object.values(VOICES).flat();

test('six women and six men in each service, and the usual voice among them', () => {
  for (const service of ['gemini', 'gpt'] as const) {
    const list = VOICES[service];
    expect(list.filter(v => v.sex === 'female')).toHaveLength(6);
    expect(list.filter(v => v.sex === 'male')).toHaveLength(6);
    expect(list.map(v => v.id)).toContain(CLAY.voice[service]);
  }
  expect(new Set(all.map(v => v.id)).size).toBe(24);
});

test.each(all.map(v => [v.label, v] as const))('%s has a lip model that knows every sound, and a small sample', async (_, voice) => {
  const { edges, white, quiet, sounds } = await voice.model();
  const size = white.length;
  expect(white.every(row => row.length === 3 * (edges.length - 1))).toBe(true); // the bands and their two changes
  expect(Object.keys(sounds)).toHaveLength(40);
  for (const [p, { mean, sec }] of Object.entries(sounds)) {
    expect(shapeOf(p), p).toBeDefined();
    expect(mean.map(m => m.length)).toEqual([size, size, size]);
    expect(sec.every(s => s > 0 && s < 0.4), `${p} ${sec}`).toBe(true);
  }
  const numbers = [...white, quiet, ...Object.values(sounds).flatMap(s => s.mean)].flat();
  expect(numbers.every(Number.isFinite)).toBe(true);
  expect(readFileSync('public/' + voice.sample!.url).length).toBeLessThan(60_000);
});

test('no two voices share a lip model', async () => {
  const models = await Promise.all(all.map(async v => JSON.stringify((await v.model()).sounds)));
  expect(new Set(models).size).toBe(24);
});
