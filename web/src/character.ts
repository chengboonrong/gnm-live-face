// Everything about the character that the user can choose. It is kept in the browser, and small
// enough to be passed on as a code.

export interface Character {
  base: string;                    // a head in faces.json, or PERSON
  shape: Record<string, number>;   // slider -> -1..1; a missing one is 0
  hair: string;                    // a style in hair.ts, or 'none'
  brows: string;                   // a style in hair.ts, or 'none'
  colors: { skin: string; hair: string; eyes: string }; // #rrggbb
  voice: { gemini: string; gpt: string };               // ids in voices.ts
  /** What the user has chosen. The rest goes with the sex when that changes. */
  own?: Own[];
  /** The head from photos: how far from the average one, along each way in which people differ (person.bin), in standard
   *  deviations. It stays while another base is worn. */
  person?: number[];
}
/** The base that `person` describes. */
export const PERSON = 'person';
const OWN = ['hair', 'brows', 'gemini', 'gpt'] as const;
export type Own = typeof OWN[number];

/** As it woke up. */
export const CLAY: Character = {
  base: 'clay', shape: {}, hair: 'none', brows: 'none',
  colors: { skin: '#c16c49', hair: '#4a2c20', eyes: '#1c120d' },
  voice: { gemini: 'Algieba', gpt: 'vesper' },
};

const fields = (x: unknown) => (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
const id = (x: unknown, or: string) => (typeof x === 'string' && /^[\w-]{1,40}$/.test(x) ? x : or);
/** To a hundredth: less than anybody can see, and it keeps the codes short. */
const amount = (x: number) => Math.round(100 * Math.max(-1, Math.min(1, x))) / 100;
const color = (x: unknown, or: string) => (typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x) ? x.toLowerCase() : or);

const person = (x: unknown) => (Array.isArray(x) && x.length > 0 && x.length < 100 && x.every(Number.isFinite)
  ? x.map((v: number) => Math.round(100 * Math.max(-6, Math.min(6, v))) / 100) : undefined);

/** Codes and storage can hold anything; what does not fit becomes the default. */
export function clean(data: unknown): Character {
  const c = fields(data), colors = fields(c.colors), voice = fields(c.voice), who = person(c.person);
  return {
    base: c.base === PERSON && !who ? CLAY.base : id(c.base, CLAY.base),
    shape: Object.fromEntries(Object.entries(fields(c.shape))
      .filter((e): e is [string, number] => /^[a-z][a-z0-9_]{0,39}$/.test(e[0]) && typeof e[1] === 'number' && Number.isFinite(e[1]))
      .map(([k, v]) => [k, amount(v)]).filter(([, v]) => v)),
    hair: id(c.hair, CLAY.hair),
    brows: id(c.brows, CLAY.brows),
    colors: { skin: color(colors.skin, CLAY.colors.skin), hair: color(colors.hair, CLAY.colors.hair), eyes: color(colors.eyes, CLAY.colors.eyes) },
    voice: { gemini: id(voice.gemini, CLAY.voice.gemini), gpt: id(voice.gpt, CLAY.voice.gpt) },
    own: OWN.filter(part => Array.isArray(c.own) && c.own.includes(part)),
    ...who && { person: who },
  };
}

/** A short text that holds the whole character. */
export const encode = (c: Character) => btoa(JSON.stringify(clean(c))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** Nothing if it is not one. A chat or a mail may have broken it into lines. */
export function decode(code: string): Character | undefined {
  try {
    const data: unknown = JSON.parse(atob(code.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/')));
    return typeof fields(data).base === 'string' ? clean(data) : undefined;
  } catch { return undefined; }
}

const KEY = 'character';
export function loadCharacter(): Character {
  try { return clean(JSON.parse(localStorage.getItem(KEY) ?? '{}')); } catch { return clean({}); }
}
/** Without storage (full, or forbidden) the character lasts as long as the page. */
export function saveCharacter(c: Character) {
  try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* See above. */ }
}
