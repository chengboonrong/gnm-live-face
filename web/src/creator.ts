// The Character side of the panel. It is built from the catalogs, so whatever heads, sliders, styles and voices
// there are simply appear. Keeps the character, its history, the controls and the head in step.

import { clean, CLAY, decode, encode, PERSON, saveCharacter, type Character } from './character';
import { alike, CLAYS, createHistory, EYES, HAIRS, randomCharacter, withOwn, withPhotos, withSex, withShape, type Parts, type Sex } from './creator-logic';
import type { Face } from './face';
import { BROWS, HAIR, type Hair } from './hair';
import type { Answer, Question, Shot } from './photo/worker';
import { createSculptor } from './sculpt';
import type { Shaper, Slider } from './shape';
import type { Stage } from './stage';
import { VOICES, type Service, type VoiceOption } from './voices';

export interface Creator {
  readonly character: Character;
  /** Shows the last part shown, or goes to this one. */
  open(part?: string): void;
  close(): void;
  /** While a session runs, its voice stays as it is. */
  setTalking(talking: boolean): void;
}

const MIDDLE = 0.05;   // a slider dragged this close to the middle is in the middle
const DOUBLE = 500;    // ms between the two presses of a double click
const SEEN = 'sculpt-hint';
const SAVED = 'Saved in this browser. A code takes it to another one.';
const MANY = 12;       // photos: more would not make the head any better, only slower

type Tags = HTMLElementTagNameMap;
function el<K extends keyof Tags>(tag: K, props?: Partial<Tags[K]>, ...inside: (Node | string)[]): Tags[K] {
  const node = document.createElement(tag);
  Object.assign(node, props).append(...inside);
  return node;
}
const button = (props: Partial<HTMLButtonElement>, ...inside: (Node | string)[]) => el('button', { type: 'button', ...props }, ...inside);
/** One of the drawings in live.html. */
function icon(name: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.innerHTML = `<use href="#${name}" />`;
  svg.ariaHidden = 'true';
  return svg;
}
const percent = (x: number) => Math.round(Math.abs(100 * x));

/** Makes the buttons in `list` tabs for what their aria-controls name. Returns what selects one. `again`: it was selected already. */
export function tabs(list: HTMLElement, shown: (tab: HTMLElement, again: boolean) => void) {
  const all = () => [...list.querySelectorAll<HTMLElement>('[role=tab]')];
  function select(tab: HTMLElement) {
    const again = tab.ariaSelected === 'true';
    for (const t of all()) {
      t.ariaSelected = String(t === tab);
      t.tabIndex = t === tab ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')!)!.hidden = t !== tab;
    }
    tab.scrollIntoView({ block: 'nearest', inline: 'center' });
    shown(tab, again);
  }
  list.addEventListener('click', event => {
    const tab = (event.target as Element).closest<HTMLElement>('[role=tab]');
    if (tab) select(tab);
  });
  list.addEventListener('keydown', event => {
    const them = all(), at = them.indexOf(event.target as HTMLElement);
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: -1 }[event.key];
    if (at < 0 || to === undefined || event.altKey || event.ctrlKey || event.metaKey) return; // with those it is the browser's
    event.preventDefault();
    const tab = them.at(to % them.length)!;
    tab.focus();
    select(tab);
  });
  return select;
}

export function createCreator(root: HTMLElement, saved: Character, { stage, turned, face, hair, shaper, service, play, stop }: {
  stage: Stage; face: Face; hair: Hair;
  /** The user has turned the view already, so it stays. */
  turned: boolean;
  /** Missing if the heads could not be loaded. */
  shaper?: Shaper;
  /** Whose voices there are to choose from. */
  service(): Service;
  /** Lets the head say a sample. `ended` is always called, with false if there was nothing to hear. */
  play(voice: VoiceOption, ended: (heard: boolean) => void): void;
  stop(): void;
}): Creator {
  const parts: Parts = {
    bases: shaper?.catalog.bases ?? [], sliders: shaper?.catalog.sliders ?? [], hair: HAIR, brows: BROWS, voices: VOICES,
  };
  const history = createHistory(saved);
  let now = saved, before = saved; // before: when the panel was opened
  let back = false; // Compare is held, and shows it
  let sex: Sex | undefined;
  let talking = false, playing: VoiceOption | undefined;
  const controls: ((c: Character) => void)[] = []; // each shows its own part of the character

  let worn: Partial<Character> = {};
  const lost = { base: el('output', { className: 'note wrong' }), hair: el('output', { className: 'note wrong' }), brows: el('output', { className: 'note wrong' }) };
  async function dress(which: 'hair' | 'brows', id: string) {
    if (id === worn[which]) return;
    lost[which].value = '';
    try {
      await (which === 'hair' ? hair.setStyle(id) : hair.setBrows(id));
      if (which === 'hair' && !turned && !back) view(); // it makes room for the hair
    } catch {
      if (id === worn[which]) lost[which].value = 'This style could not be loaded, so the last one stays.';
    }
  }
  /** Puts a character on the head: only what is new, because a style has to be loaded and a shape computed. */
  function wear(c: Character) {
    if (c.base !== worn.base || c.shape !== worn.shape || c.person !== worn.person) {
      lost.base.value = '';
      shaper?.set(c.base, c.shape, c.person)?.catch(() => {
        lost.base.value = 'The head from photos could not be loaded. Choose it again to try once more.';
        worn = { ...worn, base: '' };
      });
    }
    void dress('hair', c.hair);
    void dress('brows', c.brows);
    hair.setColor(c.colors.hair);
    face.setColors(c.colors);
    worn = c;
  }

  const sexOf = (c: Character) => parts.bases.find(b => b.id === c.base)?.sex;
  function show() {
    wear(back ? before : now);
    const its = sexOf(now), at = document.activeElement as HTMLElement;
    if (its !== 'any') sex = its ?? sex;
    for (const control of controls) control(now);
    // What had the focus keeps it if it was moved. If it is gone, the part takes it.
    if (root.contains(at)) (at.checkVisibility?.({ visibilityProperty: true }) === false ? tabOf.get(part) : at)?.focus({ preventScroll: true });
  }
  /** One more step; changes of the same `what` in quick succession are one. `false` while a gesture goes on. */
  function change(next: Character, what?: string | false) {
    now = next;
    if (what !== false) {
      history.add(now, what);
      saveCharacter(now);
    }
    show();
  }
  function step(way: 'undo' | 'redo') {
    if (!(way === 'undo' ? history.canUndo : history.canRedo)) return;
    now = history[way]();
    saveCharacter(now);
    show();
  }

  // The parts, each a tab with its pane.
  const list = el('div', { className: 'parts', role: 'tablist', ariaLabel: 'Parts of the character' });
  const tabOf = new Map<string, HTMLElement>();
  let part = '';
  function add(name: string, focus: string | undefined, ...inside: Node[]) {
    const id = `part-${tabOf.size}`;
    const tab = button({ id, role: 'tab' }, name), pane = el('div', { id: `${id}-pane`, className: 'pane', role: 'tabpanel' }, ...inside);
    tab.setAttribute('aria-controls', pane.id);
    pane.setAttribute('aria-labelledby', id);
    tab.dataset.focus = focus ?? '';
    tabOf.set(name, tab);
    list.append(tab);
    return pane;
  }
  let follows = true, aim = ''; // the camera follows the parts, except under a hand that is pulling
  stage.controls.addEventListener('start', () => { turned = true; });
  /** Looks at a group, at the whole head (''), or once more at the same. */
  function view(group = aim) {
    turned = false;
    aim = group;
    stage.focus(group || undefined);
  }
  const select = tabs(list, tab => {
    part = tab.textContent!;
    if (follows) view(tab.dataset.focus);
  });

  /** Pictures to choose from. Without its picture, one shows its name instead. */
  function pictures(name: 'base' | 'hair' | 'brows', legend: string, all: readonly { id: string; label: string; sex?: string }[], url: string) {
    return el('fieldset', { className: 'pictures' }, el('legend', { className: name === 'base' ? 'unseen' : '' }, legend), ...all.map(({ id, label, sex: its }) => {
      const input = el('input', { type: 'radio', name, value: id });
      input.onchange = () => change({ ...now, [name]: id, ...name !== 'base' && { own: withOwn(now, name) } }, name);
      const image = el('img', { src: `${import.meta.env.BASE_URL}${url}${id}.webp`, alt: '', loading: 'lazy', draggable: false });
      image.onerror = () => image.remove();
      const tile = el('label', {}, input, image, el('span', {}, label));
      controls.push(c => {
        input.checked = c[name] === id;
        if (name === 'base') tile.hidden = !!sex && its !== 'any' && its !== sex;
      });
      return tile;
    }));
  }

  const sliders = new Map<string, HTMLInputElement>();
  function slider({ id, label, low, high }: Pick<Slider, 'id' | 'label' | 'low' | 'high'>) {
    const input = el('input', { type: 'range', id: `slider-${id}`, min: '-1', max: '1', step: '0.01' });
    let gesture = 0, pressed = -Infinity, dragged = false, waits = false;
    const move = (to: number, on = false) => change(withShape(now, { [id]: to }), !on && `${id} ${gesture}`);
    const taken = () => dragged && Math.abs(input.valueAsNumber) < MIDDLE ? 0 : input.valueAsNumber;
    input.onpointerdown = event => {
      if (event.timeStamp - pressed > DOUBLE) gesture++;
      pressed = event.timeStamp;
      dragged = true;
      waits = event.pointerType !== 'mouse';
    };
    // A finger that lands here moves the slider at once, but it may only want to scroll: then the press is cancelled.
    // So its first move waits for a second one, or for the end of a tap.
    input.onpointercancel = () => { input.value = String(now.shape[id] ?? 0); };
    input.onkeydown = () => { dragged = false; }; // the arrow keys have to be able to leave the middle
    input.oninput = () => {
      if (!waits) move(taken(), true);
      waits = false;
    };
    input.onchange = () => move(taken());
    input.ondblclick = () => move(0);
    const name = el('label', {}, label), value = el('span', { className: 'value', ariaHidden: 'true' }); // the slider says it itself
    name.htmlFor = input.id;
    const reset = button({ className: 'icon', ariaLabel: `Reset ${label.toLowerCase()}`, title: 'Reset', onclick: () => { input.focus(); move(0); } }, icon('reset'));
    const row = el('div', { className: 'slider' }, name, value, el('span', { className: 'track' }, input), reset, el('small', {}, low), el('small', {}, high));
    controls.push(c => {
      const v = c.shape[id] ?? 0, n = percent(v);
      input.value = String(v);
      input.ariaValueText = n ? `${n} ${v < 0 ? low : high}` : 'Middle';
      value.textContent = n ? (v < 0 ? '−' : '+') + n : '0';
      reset.style.visibility = n ? '' : 'hidden';
      row.style.setProperty('--at', String((v + 1) / 2));
    });
    sliders.set(id, input);
    return row;
  }

  // The head from photos. They are looked at in this tab, and all that the character keeps is how far the head is from the average one.
  const taken = new Map<string, Shot[]>(), none: Shot[] = []; // by `person`: so they go along with the steps back and forth
  const shotsOf = (c: Character) => taken.get(String(c.person)) ?? none;
  function photos() {
    const files = el('input', { type: 'file', accept: 'image/*', multiple: true });
    const from = button({}), bar = el('progress', { ariaLabel: 'Looking at the photos' }), shown = el('fieldset', { className: 'shots', ariaLabel: 'Photos' });
    const news = el('output', { className: 'note' }), strength = slider({ id: 'strength', label: 'Strength', low: 'Average face', high: 'Caricature' });
    let worker: Worker | undefined, isNew = true, drawn: Shot[] | undefined;
    const say = (text: string, wrong = false) => {
      if (news.value !== text) news.value = text; // or a screen reader says it with every step of the download
      news.classList.toggle('wrong', wrong);
    };
    const pick = (other: boolean) => {
      isNew = other;
      files.value = ''; // or the same file twice would be no news
      files.click();
    };
    const end = () => {
      worker?.terminate();
      worker = undefined;
    };
    function look(all: (File | Shot)[]) {
      const asked = all.slice(0, MANY), { vertices, scale } = shaper!.catalog;
      const mine = worker = new Worker(new URL('./photo/worker.ts', import.meta.url), { type: 'module' });
      mine.onmessage = ({ data }: MessageEvent<Answer>) => {
        if (worker !== mine) return; // it was cancelled, and this was on its way
        if ('doing' in data) {
          bar.value = data.share;
          return say(data.doing === 'load' ? 'Loading the face finder, only this once…' : 'Looking at the photos…');
        }
        end();
        if ('failed' in data) {
          show();
          return say(data.failed === 'load' ? 'The face finder could not be loaded. Check the connection and try again.' : 'This browser could not look at the photos.', true);
        }
        const good = data.shots.filter(s => typeof s === 'object'), known = asked.filter(p => !(p instanceof File)).length;
        if (data.person && (good.length > known || known === asked.length)) { // a new one is of use, or one was taken away
          if (sculptor?.enabled) { // lets go of what is being pulled: that was the head before
            sculptor.enabled = false;
            sculptor.enabled = true;
          }
          const next = withPhotos(now, data.person, isNew, BROWS);
          taken.set(String(next.person), good);
          change(next);
        } else show();
        const wrong = data.shots.flatMap((s, i) => {
          if (typeof s === 'object') return [];
          const { name } = asked[i] as File;
          return s === 'no face' ? `No face found in ${name}.` : `This browser cannot open ${name}. As a JPEG it would work.`;
        });
        if (wrong.length) say(wrong.join(' '), true);
      };
      mine.onerror = () => {
        end();
        show();
        say('This browser could not look at the photos.', true);
      };
      mine.postMessage({ photos: asked, vertices, scale } satisfies Question);
      bar.removeAttribute('value');
      say('Looking at the photos…');
      from.focus({ preventScroll: true }); // what was pressed may be gone afterwards
      show();
    }
    files.onchange = () => look([...isNew ? [] : shotsOf(now), ...files.files!]);
    from.onclick = () => {
      if (!worker) return pick(true);
      end();
      show();
    };
    controls.push(c => {
      const shots = shotsOf(c), on = c.base === PERSON, busy = String(!!worker);
      if (from.dataset.busy !== busy) from.replaceChildren(...worker ? ['Cancel'] : [icon('photo'), 'From photos…']);
      from.dataset.busy = busy;
      bar.hidden = !worker;
      strength.hidden = !on;
      shown.hidden = !on || !shots.length;
      shown.disabled = !!worker;
      if (!worker) say(!on ? 'A front view is enough, a side view helps. Photos never leave this browser. The first time loads about 45 MB.'
        : shots.length > 1 ? `Made from ${shots.length} photos.` : shots.length ? 'Made from one photo. A side view brings it closer.' : 'Photos are not kept, only this head.');
      if (shots === drawn) return;
      drawn = shots;
      shown.replaceChildren(...shots.map((shot, i) => {
        const picture = el('img', { src: shot.picture, alt: '' });
        return shots.length < 2 ? picture : button({ ariaLabel: `Remove photo ${i + 1}`, title: 'Remove', onclick: () => {
          isNew = false;
          look(shots.filter(s => s !== shot));
        } }, picture, icon('remove'));
      }), ...shots.length < MANY ? [button({ ariaLabel: 'Add photos of the same person', title: 'Add photos of the same person', onclick: () => pick(false) }, icon('add'))] : []);
    });
    return el('fieldset', { className: 'photos' }, el('legend', { className: 'unseen' }, 'From photos'), from, bar, shown, news, strength);
  }
  /** The tile that brings that head back, with the face from the first photo while there is one. */
  function personTile() {
    const input = el('input', { type: 'radio', name: 'base', value: PERSON, onclick: () => change({ ...now, base: PERSON }, 'base') });
    const image = el('img', { alt: '' }), tile = el('label', {}, input, el('span', {}, 'From photos'));
    controls.push(c => {
      const picture = shotsOf(c)[0]?.picture;
      tile.hidden = !c.person;
      input.checked = c.base === PERSON;
      if (!picture) image.remove();
      else if (image.src !== picture || !image.isConnected) {
        image.src = picture;
        input.after(image);
      }
    });
    return tile;
  }

  function colors(which: keyof Character['colors'], legend: string, all: readonly { label: string; color: string }[]) {
    const set = (color: string, what: string | false = which) => change({ ...now, colors: { ...now.colors, [which]: color } }, what);
    const name = el('span', { className: 'value', ariaHidden: 'true' }), free = el('input', { type: 'color', ariaLabel: `Another colour: ${legend.toLowerCase()}` });
    free.oninput = () => set(free.value, false);
    free.onchange = () => set(free.value);
    const other = el('label', { title: 'Another colour' }, free, el('span', { ariaHidden: 'true' }, '+'));
    controls.push(c => {
      const color = c.colors[which], known = all.find(x => x.color === color);
      name.textContent = known?.label ?? 'Your own';
      free.value = color;
      other.classList.toggle('used', !known);
      other.style.setProperty('--color', color);
    });
    return el('fieldset', { className: 'colors' }, el('legend', {}, legend), name, ...all.map(({ label, color }) => {
      const input = el('input', { type: 'radio', name: `color-${which}`, value: color, title: label, ariaLabel: label });
      input.style.setProperty('--color', color);
      input.onchange = () => set(color);
      controls.push(c => { input.checked = c.colors[which] === color; });
      return input;
    }), other);
  }

  const voiceNote = el('output', { className: 'note' });
  function listen(voice: VoiceOption) {
    if (playing === voice) return stop();
    playing = voice;
    voiceNote.value = '';
    play(voice, heard => {
      if (playing === voice) playing = undefined;
      show();
      if (!heard) voiceNote.value = `${voice.label} cannot be heard right now.`;
    });
    show();
  }
  function voices(from: Service) {
    const of = (which: Sex, legend: string) => el('fieldset', { className: 'voices' }, el('legend', {}, legend),
      ...VOICES[from].filter(v => v.sex === which).map(voice => {
        const input = el('input', { type: 'radio', name: `voice-${from}`, value: voice.id });
        input.onchange = () => change({ ...now, voice: { ...now.voice, [from]: voice.id }, own: withOwn(now, from) }, 'voice');
        const hear = button({ className: 'icon', onclick: () => listen(voice) });
        controls.push(c => {
          const on = playing === voice;
          input.checked = c.voice[from] === voice.id;
          hear.disabled = talking;
          if (hear.dataset.on === String(on)) return;
          hear.dataset.on = String(on);
          hear.ariaLabel = hear.title = on ? 'Stop' : `Hear ${voice.label}`;
          hear.replaceChildren(icon(on ? 'stop' : 'play'));
        });
        return el('div', {}, el('label', {}, input, voice.label, el('small', {}, voice.about)), ...voice.sample ? [hear] : []);
      }));
    const all = { female: of('female', 'Female'), male: of('male', 'Male') }, both = el('div', {}, all.female, all.male);
    controls.push(() => {
      both.hidden = service() !== from;
      if (sex && both.firstChild !== all[sex]) both.prepend(all[sex]); // the ones that fit come first
    });
    return both;
  }

  // The whole character: where to start from, and how to take it along.
  const note = el('output', { className: 'note' }, SAVED);
  function tell(text: string, wrong = false) {
    note.value = text;
    note.classList.toggle('wrong', wrong);
    if (text !== SAVED) note.scrollIntoView({ block: 'nearest' });
  }
  const copy = button({}, 'Copy code'), paste = button({}, 'Paste code'), reset = button({}, 'Reset');
  const code = el('input', { type: 'text', ariaLabel: 'Code', placeholder: 'Paste a code here', autocomplete: 'off', spellcheck: false });
  const cancel = button({}, 'Cancel');
  const codes = el('div', { className: 'row' }, copy, paste, reset);
  function enter(on: boolean) {
    codes.replaceChildren(...on ? [code, cancel] : [copy, paste, reset]);
    code.value = '';
    tell(SAVED);
    (on ? code : paste).focus();
    note.scrollIntoView({ block: 'nearest' }); // it stands below, and it may have something to say
  }
  function use() {
    const c = decode(code.value);
    if (!c) {
      code.select(); // so that the next one takes its place
      return tell('This code does not work. Nothing has changed.', true);
    }
    change(c);
    enter(false);
    tell('Here is the head from the code.');
  }
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(encode(now));
      tell('Copied. Paste it wherever you want to keep it.');
    } catch { // not allowed, or a page without https
      enter(true);
      code.value = encode(now);
      code.select();
      tell('The browser does not let the page copy. Copy it from here.');
    }
  };
  paste.onclick = () => enter(true);
  cancel.onclick = () => enter(false);
  code.onpaste = () => setTimeout(use); // when the text has arrived
  code.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault(); // or it would press the button that gets the focus
      use();
    }
    if (event.key === 'Escape') enter(false);
  };
  reset.onclick = () => change(clean(CLAY));
  controls.push(() => { if (note.value !== SAVED) tell(SAVED); }); // a screen reader would say it again

  const choice = el('fieldset', { className: 'choice' }, el('legend', { className: 'unseen' }, 'Sex'), ...(['female', 'male'] as const).map(which => {
    const input = el('input', { type: 'radio', name: 'sex', value: which });
    // Not onchange: on the clay head one of them can be chosen already, and is still to bring its head.
    input.onclick = () => {
      if (sexOf(now) === which) return;
      sex = which; // the head from photos does not tell
      change(withSex(now, which, parts), 'sex');
    };
    controls.push(() => { input.checked = sex === which; });
    return el('label', {}, input, el('span', {}, which === 'female' ? 'Female' : 'Male'));
  }));
  /** For a head without a sex, the one of the voice that it keeps. */
  const random = button({ onclick: () => change(randomCharacter(now, sex
    ?? VOICES[service()].find(v => v.id === now.voice[service()])?.sex ?? 'female', parts)) }, 'Random');

  const undo = button({ className: 'icon', ariaLabel: 'Undo', title: 'Undo', ariaKeyShortcuts: 'Meta+Z Control+Z', onclick: () => step('undo') }, icon('undo'));
  const redo = button({ className: 'icon', ariaLabel: 'Redo', title: 'Redo', ariaKeyShortcuts: 'Meta+Shift+Z Control+Shift+Z', onclick: () => step('redo') }, icon('redo'));
  const compare = button({ ariaPressed: 'false', title: 'Hold to see the head as it was when you came here' }, 'Compare');
  const look = (on: boolean) => {
    if (on && compare.ariaDisabled === 'true') return;
    if (on === back) return;
    back = on;
    compare.ariaPressed = String(on);
    show();
  };
  compare.onpointerdown = event => {
    if (compare.ariaDisabled === 'true') return;
    compare.setPointerCapture(event.pointerId);
    look(true);
  };
  compare.onlostpointercapture = compare.onkeyup = compare.onblur = () => look(false);
  compare.onkeydown = event => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    look(true);
  };
  compare.oncontextmenu = event => event.preventDefault(); // a long press on a phone
  controls.push(() => { // not `disabled`: the button that is being pressed would lose the focus
    undo.ariaDisabled = String(!history.canUndo);
    redo.ariaDisabled = String(!history.canRedo);
    compare.ariaDisabled = String(alike(now, before));
  });
  document.addEventListener('keydown', event => {
    if (root.hidden || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z' || event.target === code) return;
    event.preventDefault();
    step(event.shiftKey ? 'redo' : 'undo');
  });

  const heads = pictures('base', 'Heads', parts.bases, 'faces/');
  heads.firstChild!.after(personTile());
  const panes = [
    add('Head', undefined, ...shaper ? [el('div', { className: 'row' }, choice, random), photos(), lost.base, heads]
      : [el('p', { className: 'wrong' }, 'The heads could not be loaded, so this one keeps its shape. Everything else works. Reload the page to try again.')],
    codes, note),
    ...[...new Set(parts.sliders.map(s => s.group))].map(group => {
      const all = parts.sliders.filter(s => s.group === group);
      const middle = button({ className: 'quiet' }, `Reset ${group.toLowerCase()}`);
      middle.onclick = () => {
        sliders.get(all[0].id)!.focus({ preventScroll: true }); // the button goes away
        change(withShape(now, Object.fromEntries(all.map(s => [s.id, 0]))));
      };
      controls.push(c => { middle.style.visibility = all.some(s => c.shape[s.id]) ? '' : 'hidden'; });
      return add(group, group, ...all.map(slider), middle);
    }),
    add('Hair', 'Hair', lost.hair, pictures('hair', 'Hairstyle', HAIR, 'hair/'), lost.brows, pictures('brows', 'Eyebrows', BROWS, 'hair/brows-')),
    add('Colours', undefined, colors('skin', 'Clay', CLAYS), colors('hair', 'Hair', HAIRS), colors('eyes', 'Eyes', EYES)),
    add('Voice', undefined, voiceNote, voices('gemini'), voices('gpt'), el('p', { className: 'note' }, 'All voices are AI-generated.')),
  ];
  root.replaceChildren(list, ...panes, el('div', { className: 'tools' }, undo, redo, compare));

  // Sculpting by hand.
  const hint = document.querySelector<HTMLElement>('#hint')!, label = document.querySelector<HTMLElement>('#region')!;
  let region: string | undefined, pulling = false;
  /** Opens the sliders of the region that is being pulled, at the one that moves along. */
  function follow(shape: Readonly<Record<string, number>>) {
    const tab = tabOf.get(region ?? '');
    if (tab && region !== part) {
      follows = false;
      select(tab);
      follows = true;
    }
    const moved = parts.sliders.find(s => s.group === region && (shape[s.id] ?? 0) !== (now.shape[s.id] ?? 0));
    if (moved) sliders.get(moved.id)!.closest('.slider')!.scrollIntoView({ block: 'nearest' });
  }
  const sculptor = shaper && createSculptor(stage, face, shaper, {
    get: () => now,
    change(shape, done) {
      if (!pulling) follow(shape);
      pulling = !done;
      change(withShape(now, shape), done ? undefined : false);
      if (!done) return;
      hint.hidden = true;
      try { localStorage.setItem(SEEN, 'yes'); } catch { /* as in saveCharacter */ }
    },
    hover(group) {
      region = group;
      label.textContent = group ?? '';
      label.hidden = !group;
      for (const [name, tab] of tabOf) tab.classList.toggle('near', name === group);
    },
  });
  for (const type of ['pointerdown', 'pointermove'] as const) window.addEventListener(type, event => {
    label.style.translate = `${event.clientX}px ${event.clientY}px`;
  }, true);

  show();
  return {
    get character() { return now; },
    open(name) {
      before = now;
      if (sculptor) sculptor.enabled = true;
      hint.hidden = !sculptor || !!localStorage.getItem(SEEN);
      const tab = tabOf.get(name ?? part) ?? tabOf.get('Head')!;
      select(tab);
      if (name) tab.focus();
      show();
    },
    close() {
      if (sculptor) sculptor.enabled = false;
      hint.hidden = label.hidden = true;
      stop();
      view('');
    },
    setTalking(on) {
      if (on === talking) return;
      talking = on;
      voiceNote.value = on ? 'From the next Start. This talk keeps its voice.' : '';
      show();
    },
  };
}
