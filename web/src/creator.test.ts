import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clean, CLAY } from './character';
import { createCreator, tabs } from './creator';
import type { Face } from './face';
import type { Hair } from './hair';
import type { Stage } from './stage';

type Listener = (event: Record<string, unknown>) => void;

class FakeElement {
  tagName: string;
  id = '';
  className = '';
  role = '';
  type = '';
  name = '';
  value = '';
  hidden = false;
  disabled = false;
  checked = false;
  tabIndex = 0;
  ariaSelected: string | null = null;
  ariaDisabled: string | null = null;
  ariaPressed: string | null = null;
  ariaLabel: string | null = null;
  ariaHidden: string | null = null;
  ariaKeyShortcuts: string | null = null;
  ariaValueText: string | null = null;
  title = '';
  htmlFor = '';
  innerHTML = '';
  dataset: Record<string, string> = {};
  style = { visibility: '', translate: '', setProperty: vi.fn() };
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  focused = false;
  capturedPointer: number | null = null;
  private text = '';
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Listener[]>();

  onclick?: (event: unknown) => void;
  onchange?: (event: unknown) => void;
  oninput?: (event: unknown) => void;
  onkeydown?: (event: Record<string, unknown>) => void;
  onkeyup?: (event: Record<string, unknown>) => void;
  onblur?: (event: Record<string, unknown>) => void;
  onpointerdown?: (event: Record<string, unknown>) => void;
  onlostpointercapture?: (event: Record<string, unknown>) => void;
  oncontextmenu?: (event: Record<string, unknown>) => void;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get textContent() {
    return this.text + this.children.map(c => c.textContent).join('');
  }
  set textContent(v: string) {
    this.text = v;
    this.children = [];
  }
  get firstChild() { return this.children[0] ?? null; }
  get isConnected() { return true; }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  classList = {
    toggle: vi.fn(),
  };
  append(...nodes: (FakeElement | string)[]) {
    for (const n of nodes) {
      if (typeof n === 'string') this.text += n;
      else { n.parent = this; this.children.push(n); }
    }
  }
  prepend(...nodes: FakeElement[]) {
    for (const n of nodes.reverse()) { n.parent = this; this.children.unshift(n); }
  }
  after(...nodes: FakeElement[]) {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) {
      for (const n of nodes) n.parent = this.parent;
      this.parent.children.splice(i + 1, 0, ...nodes);
    }
  }
  replaceChildren(...nodes: (FakeElement | string)[]) {
    this.text = '';
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter(c => c !== this);
    this.parent = null;
  }
  contains(node: FakeElement | null): boolean {
    if (!node) return false;
    return node === this || this.children.some(c => c.contains(node));
  }
  focus() {
    this.focused = true;
    (globalThis.document as unknown as { activeElement: FakeElement | null }).activeElement = this;
  }
  scrollIntoView() {}
  setPointerCapture(id: number) { this.capturedPointer = id; }
  closest(selector: string): FakeElement | null {
    if (selector === '[role=tab]' && this.role === 'tab') return this;
    return this.parent?.closest(selector) ?? null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeElement) => {
      for (const c of n.children) {
        if (selector === '[role=tab]' && c.role === 'tab') out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  addEventListener(type: string, fn: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatch(type: string, event: Record<string, unknown>) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
}

let byId: Map<string, FakeElement>;
let storage: Map<string, string>;

beforeEach(() => {
  byId = new Map();
  storage = new Map();
  const hint = new FakeElement('p');
  const region = new FakeElement('span');
  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string) {
      const el = new FakeElement(tag);
      return new Proxy(el, {
        set(target, prop, val) {
          (target as unknown as Record<PropertyKey, unknown>)[prop] = val;
          if (prop === 'id' && typeof val === 'string' && val) byId.set(val, target);
          return true;
        },
      });
    },
    createElementNS(_ns: string, tag: string) { return new FakeElement(tag); },
    getElementById(id: string) { return byId.get(id) ?? null; },
    querySelector(sel: string) {
      if (sel === '#hint') return hint;
      if (sel === '#region') return region;
      return null;
    },
    addEventListener: vi.fn(),
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((k: string) => storage.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => { storage.set(k, v); }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('tabs keyboard navigation moves selection, roving tabindex, and focus across arrows, Home, and End', () => {
  const list = document.createElement('div') as unknown as FakeElement;
  const makeTab = (id: string, paneId: string) => {
    const tab = document.createElement('button') as unknown as FakeElement;
    tab.id = id;
    tab.role = 'tab';
    tab.setAttribute('aria-controls', paneId);
    const pane = document.createElement('div') as unknown as FakeElement;
    pane.id = paneId;
    list.append(tab);
    return { tab, pane };
  };
  const a = makeTab('t-a', 'p-a');
  const b = makeTab('t-b', 'p-b');
  const c = makeTab('t-c', 'p-c');
  const shown = vi.fn();
  const select = tabs(list as unknown as HTMLElement, shown);
  select(a.tab as unknown as HTMLElement);

  expect([a.tab.tabIndex, b.tab.tabIndex, c.tab.tabIndex]).toEqual([0, -1, -1]);
  expect([a.pane.hidden, b.pane.hidden, c.pane.hidden]).toEqual([false, true, true]);

  const key = (target: FakeElement, keyName: string, extra: Record<string, unknown> = {}) => {
    const preventDefault = vi.fn();
    list.dispatch('keydown', { target, key: keyName, preventDefault, ...extra });
    return preventDefault;
  };

  expect(key(a.tab, 'ArrowRight')).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(b.tab);
  expect([a.tab.ariaSelected, b.tab.ariaSelected, c.tab.ariaSelected]).toEqual(['false', 'true', 'false']);
  expect([a.tab.tabIndex, b.tab.tabIndex, c.tab.tabIndex]).toEqual([-1, 0, -1]);

  expect(key(b.tab, 'End')).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(c.tab);
  expect(c.pane.hidden).toBe(false);

  expect(key(c.tab, 'ArrowRight')).toHaveBeenCalledOnce(); // wraps to first
  expect(document.activeElement).toBe(a.tab);

  expect(key(a.tab, 'ArrowLeft')).toHaveBeenCalledOnce(); // wraps to last
  expect(document.activeElement).toBe(c.tab);

  expect(key(c.tab, 'Home')).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(a.tab);

  // Modifier keys and non-tab targets are ignored
  expect(key(a.tab, 'ArrowRight', { metaKey: true })).not.toHaveBeenCalled();
  expect(key(list, 'ArrowRight')).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(a.tab);
});

test('Compare starts unpressed, ignores activation while aria-disabled, and prevents Space scroll', () => {
  const root = document.createElement('div') as unknown as FakeElement;
  const setColors = vi.fn();
  const face = { setColors } as unknown as Face;
  const hair = { setStyle: vi.fn(async () => {}), setBrows: vi.fn(async () => {}), setColor: vi.fn(), refit: vi.fn() } as unknown as Hair;
  const stage = { controls: { addEventListener: vi.fn() }, focus: vi.fn() } as unknown as Stage;

  const creator = createCreator(root as unknown as HTMLElement, clean(CLAY), {
    stage, turned: false, face, hair, service: () => 'gemini', play: vi.fn(), stop: vi.fn(),
  });
  creator.open();

  const tools = root.children.at(-1)!;
  const [undo, redo, compare] = tools.children;

  // Initial state: disabled toolbar actions, compare explicitly aria-pressed="false"
  expect(undo.ariaDisabled).toBe('true');
  expect(redo.ariaDisabled).toBe('true');
  expect(compare.ariaDisabled).toBe('true');
  expect(compare.ariaPressed).toBe('false');

  // Disabled Compare ignores Space, Enter, and pointerdown (and Space prevents default scrolling)
  const preventSpace = vi.fn();
  compare.onkeydown?.({ key: ' ', preventDefault: preventSpace });
  expect(preventSpace).toHaveBeenCalledOnce();
  expect(compare.ariaPressed).toBe('false');

  compare.onpointerdown?.({ pointerId: 1 });
  expect(compare.capturedPointer).toBeNull();
  expect(compare.ariaPressed).toBe('false');

  // Disabled Undo/Redo are clean no-ops without storage or face writes
  setColors.mockClear();
  vi.mocked(localStorage.setItem).mockClear();
  undo.onclick?.({});
  redo.onclick?.({});
  expect(setColors).not.toHaveBeenCalled();
  expect(localStorage.setItem).not.toHaveBeenCalled();

  // Trigger a character change via Random button in Hair/Colours/or a colour radio
  const colorsPane = root.children.find(c => c.id === 'part-2-pane')!; // Head, Hair, Colours when no shaper
  const redClay = colorsPane.children[0].children.find(c => c.type === 'radio' && c.value === '#8f4a36')!;
  redClay.onchange?.({});
  expect(compare.ariaDisabled).toBe('false');
  expect(undo.ariaDisabled).toBe('false');

  // Enabled Compare toggles ariaPressed on Space/pointerdown and clears on release
  const preventEnabledSpace = vi.fn();
  compare.onkeydown?.({ key: ' ', preventDefault: preventEnabledSpace });
  expect(preventEnabledSpace).toHaveBeenCalledOnce();
  expect(compare.ariaPressed).toBe('true');
  compare.onkeyup?.({});
  expect(compare.ariaPressed).toBe('false');

  compare.onpointerdown?.({ pointerId: 7 });
  expect(compare.capturedPointer).toBe(7);
  expect(compare.ariaPressed).toBe('true');
  compare.onlostpointercapture?.({});
  expect(compare.ariaPressed).toBe('false');
});
