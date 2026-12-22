import { expect, test, vi } from 'vitest';
import { PHONE_CHANNELS } from './phones';
import { buildTimeline, sampleTimeline, type Alignment } from './text';
import { LIP_CHANNELS, openByLevel, RECIPES, VISEMES, visemesToGnm, type VisemeValues } from './visemes';

// Morph names straight from the glb JSON chunk (no three.js needed).
function glbMorphNames(): string[] {
  const buf = readFileSync('public/gnm_head.glb');
  const len = new DataView(buf.buffer, buf.byteOffset).getUint32(12, true);
  const json = JSON.parse(text(buf.subarray(20, 20 + len)));
  return json.meshes[0].extras.targetNames;
}

const { readFileSync } = await vi.importActual<{ readFileSync(path: string): Uint8Array }>('node:fs');
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const clip = JSON.parse(text(readFileSync('public/test/speech.alignment.json'))) as { alignment: Alignment };

test('every recipe channel is a real GNM morph and values stay in 0..1', () => {
  const names = new Set(glbMorphNames());
  for (const ch of LIP_CHANNELS) expect(names.has(ch), ch).toBe(true);
  for (const name of VISEMES) {
    const out = visemesToGnm({ [name]: 1 }, {});
    for (const ch of LIP_CHANNELS) expect(out[ch]).toBeGreaterThanOrEqual(0), expect(out[ch]).toBeLessThanOrEqual(1);
  }
  expect(RECIPES.sil).toEqual({});
  for (const ch of LIP_CHANNELS) expect(PHONE_CHANNELS).toContain(ch); // audio.ts clears these when it switches to visemes
});

test('closures seal the jaw even while a vowel is still fading out', () => {
  const out = visemesToGnm({ PP: 1, aa: 0.5 }, {});
  expect(out.jaw_drop).toBe(0);
  expect(out.lip_pressor_l).toBeGreaterThan(0.3);
  expect(RECIPES.PP).not.toHaveProperty('chin_raiser_t'); // measured: opens the lip seam
  expect(visemesToGnm({ aa: 1 }, {}).jaw_drop).toBeGreaterThan(0.5);
  const ff = visemesToGnm({ FF: 1 }, {});
  expect(ff.lip_suck_lb).toBeGreaterThan(0.4); // lower lip tucked under the teeth
  expect(ff.jaw_drop).toBeLessThan(0.05);
});

test('overlapping visemes never stack past one full viseme', () => {
  const out = visemesToGnm({ aa: 1, O: 1 }, {});
  expect(out.jaw_drop).toBeCloseTo((RECIPES.aa.jaw_drop + RECIPES.O.jaw_drop) / 2);
});

test('text timeline: sorted, inside word spans, and closes the lips on p/b/m', () => {
  const tl = buildTimeline(clip.alignment);
  expect(tl.length).toBeGreaterThan(50);
  for (let i = 1; i < tl.length; i++) expect(tl[i].t0).toBeGreaterThanOrEqual(tl[i - 1].t0);

  // Every bilabial letter that starts a word should read as PP at its timestamp.
  const a = clip.alignment;
  const checks: string[] = [];
  let hits = 0;
  for (let i = 0; i < a.characters.length; i++) {
    const c = a.characters[i].toLowerCase();
    const wordStart = i === 0 || !/[a-z']/i.test(a.characters[i - 1]);
    if (!wordStart || !'pbm'.includes(c)) continue;
    const t = (a.character_start_times_seconds[i] + a.character_end_times_seconds[i]) / 2;
    const v: VisemeValues = {};
    sampleTimeline(tl, t, v);
    checks.push(`${c}@${t.toFixed(2)}=${(v.PP ?? 0).toFixed(2)}`);
    if ((v.PP ?? 0) > 0.5) hits++;
  }
  expect(checks.length).toBeGreaterThanOrEqual(8); // Peter picked bunch Bob My moved boxes maple maybe…
  expect(hits / checks.length, checks.join(' ')).toBeGreaterThanOrEqual(0.9);

  const silent: VisemeValues = {};
  sampleTimeline(tl, -1, silent);
  expect(Object.values(silent).every(x => x === 0)).toBe(true);
});

test('alignment arrays of different length are rejected', () => {
  expect(() => buildTimeline({ characters: ['a'], character_start_times_seconds: [], character_end_times_seconds: [0] }))
    .toThrow(/length/);
});

test('numbers stay inside their word span and keep the timeline sorted', () => {
  // "in 2024 people": letters 80 ms, spaces 10 ms (review repro).
  const chars = [...'in 2024 people'];
  const start: number[] = [], end: number[] = [];
  let t = 0;
  for (const c of chars) { start.push(t); t += c === ' ' ? 0.01 : 0.08; end.push(t); }
  const tl = buildTimeline({ characters: chars, character_start_times_seconds: start, character_end_times_seconds: end });
  for (let i = 1; i < tl.length; i++) expect(tl[i].t0).toBeGreaterThanOrEqual(tl[i - 1].t0);
  const numEnd = end[6]; // last digit of 2024
  const numberEntries = tl.filter(e => e.t0 >= start[3] && e.t0 < numEnd);
  expect(Math.max(...numberEntries.map(e => e.t1))).toBeLessThanOrEqual(numEnd + 1e-9);
});

test('negative or NaN viseme input cannot push channels outside 0..1', () => {
  const out = visemesToGnm({ PP: -0.5, aa: 1, FF: NaN }, {});
  for (const ch of LIP_CHANNELS) expect(out[ch]).toBeGreaterThanOrEqual(0), expect(out[ch]).toBeLessThanOrEqual(1);
  expect(out.jaw_drop).toBeLessThanOrEqual(RECIPES.aa.jaw_drop);
});

test('the sound sets how far an audio-driven mouth opens', () => {
  const loud = openByLevel(visemesToGnm({ aa: 1 }, {}), 1);
  const soft = openByLevel(visemesToGnm({ aa: 1 }, {}), 0.4);
  expect(loud.jaw_drop).toBeGreaterThan(0.5);
  expect(soft.jaw_drop).toBeLessThan(loud.jaw_drop);
  // A dip in the voice shuts the lips whatever shape the model is holding.
  const shut = openByLevel(visemesToGnm({ aa: 0.5, O: 0.5 }, {}), 0);
  for (const ch of LIP_CHANNELS) expect(shut[ch]).toBe(0);
  expect(openByLevel(visemesToGnm({ aa: 1 }, {}), NaN).jaw_drop).toBe(0);
});
