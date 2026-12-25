// What the character creator decides without the page: the steps back and forth, what goes with a sex,
// and what a believable head is.

import { clean, PERSON, type Character, type Own } from './character';
import type { HairStyle } from './hair';
import type { Base, Slider } from './shape';
import type { Service, VoiceOption } from './voices';

export type Sex = 'female' | 'male';
/** A style without a sex suits both. */
type Style = HairStyle & { sex?: Sex };
export interface Parts {
  bases: readonly Base[]; sliders: readonly Slider[];
  hair: readonly Style[]; brows: readonly Style[];
  voices: Readonly<Record<Service, readonly VoiceOption[]>>;
}

/** Also if the sliders come in another order. */
export function alike(a: unknown, b: unknown) {
  const flat = (x: unknown) => JSON.stringify(x, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
  return flat(a) === flat(b);
}

const GESTURE = 600; // ms; changes of the same thing that follow each other this quickly are one step

/** Steps back and forth. A held key or a double click is one step: such changes come with the same `what`. */
export function createHistory<T>(first: T) {
  const steps = [first];
  let at = 0, last = '', time = 0;
  return {
    get now() { return steps[at]; },
    get canUndo() { return at > 0; },
    get canRedo() { return at < steps.length - 1; },
    add(step: T, what = '', now = performance.now()) {
      const same = !!what && what === last && now - time < GESTURE;
      if (same) at--;
      const news = !alike(step, steps[at]);
      if (news || same) steps.length = at + 1; // what changes nothing leaves the steps ahead alone
      if (news) at = steps.push(step) - 1;
      last = news ? what : '';
      time = now;
    },
    undo() {
      last = '';
      return steps[at = Math.max(0, at - 1)];
    },
    redo() {
      last = '';
      return steps[at = Math.min(steps.length - 1, at + 1)];
    },
  };
}

/** With some sliders moved. One in the middle is left out. */
export function withShape(c: Character, moved: Readonly<Record<string, number>>): Character {
  return { ...c, shape: Object.fromEntries(Object.entries({ ...c.shape, ...moved }).filter(([, v]) => v)) };
}

/** Chosen by the user, so it stays when the sex changes. */
export const withOwn = (c: Character, part: Own): Own[] => [...(c.own ?? []).filter(p => p !== part), part];

/** The first head of this sex, or still the one from photos, with hair, brows and voices to match, except for those the user has chosen. */
export function withSex(c: Character, sex: Sex, parts: Parts): Character {
  const first = (part: Own, all: readonly { id: string; sex?: string }[], now: string) => c.own?.includes(part) ? now
    : (all.find(x => x.sex === sex) ?? all.find(x => x.id !== 'none'))?.id ?? now;
  return {
    ...c,
    base: (c.base !== PERSON && parts.bases.find(b => b.sex === sex)?.id) || c.base,
    hair: first('hair', parts.hair, c.hair), brows: first('brows', parts.brows, c.brows),
    voice: { gemini: first('gemini', parts.voices.gemini, c.voice.gemini), gpt: first('gpt', parts.voices.gpt, c.voice.gpt) },
  };
}

/** The head that came out of photos. A new one starts without sliders, also those that were moved while it was made: they were for
 *  the head before. And photos only tell the shape, so it gets brows if it has none and nobody wanted that. */
export function withPhotos(c: Character, person: readonly number[], isNew: boolean, brows: Parts['brows']): Character {
  const bare = c.brows === 'none' && !c.own?.includes('brows');
  return clean({
    ...c, base: PERSON, person,
    ...isNew && { shape: {}, brows: (bare && brows.find(b => b.id !== 'none' && !b.sex)?.id) || c.brows },
  });
}

/** `goes` names the hair and the eyes that go with a clay. */
export const CLAYS = [
  { label: 'Terracotta', color: '#c16c49', goes: ['Black, Dark brown, Chestnut, Blond', 'Dark, Brown, Amber, Green'] },
  { label: 'Red clay', color: '#8f4a36', goes: ['Black, Dark brown', 'Dark, Brown, Amber'] },
  { label: 'Buff', color: '#d09a72', goes: ['Black, Dark brown, Chestnut, Copper, Blond', 'Brown, Hazel, Green, Blue'] },
  { label: 'Porcelain', color: '#d3bba3', goes: ['Black, Dark brown, Chestnut, Copper, Blond', 'Brown, Hazel, Green, Blue, Grey'] },
  { label: 'Stoneware', color: '#948b80', goes: ['Black, Dark brown, Grey, White', 'Dark, Blue, Grey'] },
  { label: 'Umber', color: '#70432f', goes: ['Black, Dark brown, Grey', 'Dark, Brown, Amber'] },
  { label: 'Black clay', color: '#40352f', goes: ['Black, Grey, White', 'Dark, Amber, Green'] },
];
export const HAIRS = [
  { label: 'Black', color: '#1d1a18' }, { label: 'Dark brown', color: '#4a2c20' }, { label: 'Chestnut', color: '#6b3d26' },
  { label: 'Copper', color: '#964a26' }, { label: 'Blond', color: '#c0a06c' }, { label: 'Grey', color: '#8f8a83' },
  { label: 'White', color: '#e6dfd2' },
];
export const EYES = [
  { label: 'Dark', color: '#1c120d' }, { label: 'Brown', color: '#754622' }, { label: 'Amber', color: '#a86a24' },
  { label: 'Hazel', color: '#7c6838' }, { label: 'Green', color: '#4f7350' }, { label: 'Blue', color: '#4a7391' },
  { label: 'Grey', color: '#7b868a' },
];

/** Another head of this sex: a base, a little of everything on top, and hair and colours that go together. The voice stays. */
export function randomCharacter(c: Character, sex: Sex, parts: Parts, random = Math.random): Character {
  const pick = <T>(all: readonly T[]): T | undefined => all[Math.floor(random() * all.length)];
  const color = (all: typeof HAIRS, names: string) => pick(all.filter(x => names.split(', ').includes(x.label)))!.color;
  const mild = () => Math.round(50 * ((random() + random() + random()) / 1.5 - 1)) / 100; // a bell, from -0.5 to 0.5
  const suits = (style: Style) => (style.sex ?? sex) === sex;
  const clay = pick(CLAYS)!;
  return withShape({
    ...c,
    base: pick(parts.bases.filter(b => b.sex === sex))?.id ?? c.base,
    shape: {},
    hair: pick(parts.hair.filter(h => suits(h) && (h.id !== 'none' || sex === 'male')))?.id ?? 'none',
    brows: pick(parts.brows.filter(b => suits(b) && b.id !== 'none'))?.id ?? 'none',
    colors: { skin: clay.color, hair: color(HAIRS, clay.goes[0]), eyes: color(EYES, clay.goes[1]) },
    own: c.own?.filter(part => part !== 'hair' && part !== 'brows'), // chance chose these
  }, Object.fromEntries(parts.sliders.map(s => [s.id, mild()])));
}
