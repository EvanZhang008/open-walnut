/**
 * Rows that pass under the pointer never cost a search of the whole page (web/src/utils/truncation-peek.ts).
 * Chromium sends pointerover each time the row under the pointer changes, a list scrolling under it
 * included. Each one asked whether an overlay shows, a querySelectorAll over the whole page, for a row that
 * was gone a frame later (2026-12-30: 581 of the 761 ms of script in 3 s of scrolling Home's task list on a
 * page of 24,700 nodes). The question is asked once, right before a row opens.
 * Any such search on this path fails here, whatever function makes it: one from the document or from any
 * element the list is in (<html>, <body>, the app's root) is counted, and so is one of the whole list.
 * What a person sees stays: a row opens after the same rest, none opens over a menu, and a row already open
 * closes when the list scrolls or the pointer goes to another row under a menu.
 */
import { parseHTML } from 'linkedom';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => ({ rows: [] as string[] }));
vi.mock('../../web/src/utils/truncation-peek-row', async (original) => ({
  ...(await original<typeof import('../../web/src/utils/truncation-peek-row')>()),
  // What the top layer would show; the real one is walked in tests/e2e/browser/truncation-peek.spec.ts.
  expandRow: (row: Element) => { opened.rows.push(row.id); row.setAttribute('data-peek-expanded', ''); return [[row, 'data-peek-expanded']]; },
}));

const ROWS = 40;
const html = `<!doctype html><html><body>
  <div id="root"><div data-peek-zone="" id="list">${Array.from({ length: ROWS }, (_, i) => `
    <div data-peek-row="" data-task-id="t${i}" id="row-${i}"><span class="cut" id="text-${i}">Invented task ${i} with a title its column cuts off</span></div>`).join('')}
  </div></div>
  <div role="menu" id="menu" hidden=""></div>
</body></html>`;

const g = globalThis as Record<string, unknown>;
const saved: Record<string, unknown> = {};
let doc: Document;
let win: Window & typeof globalThis;
let under: Element | null = null;
let menuShows = false;
/** Every search of the page or of a box that holds the list, by the method that made it. */
const searches: string[] = [];
const SEARCH = ['querySelector', 'querySelectorAll', 'getElementsByClassName', 'getElementsByTagName', 'getElementsByTagNameNS', 'getElementsByName', 'evaluate', 'createTreeWalker', 'createNodeIterator'];

const el = (id: string) => doc.getElementById(id)!;
function send(type: string, target: Element, x = 40, y = 20): void {
  const e = new win.Event(type, { bubbles: true });
  for (const [k, v] of Object.entries({ clientX: x, clientY: y, buttons: 0, pointerType: 'mouse' })) Object.defineProperty(e, k, { value: v });
  target.dispatchEvent(e);
}
const isOpen = (i: number) => el(`row-${i}`).hasAttribute('data-peek-expanded');
/** The pointer moves onto row `i` from elsewhere. */
function moveTo(i: number): void {
  send('pointermove', el(`text-${i}`), 400, 20);
  under = el(`text-${i}`);
  send('pointerover', under);
  send('pointermove', under);
}
/** A wheel's frame: the list scrolls and row `i` comes under the pointer, which is at `x` (40: it has not moved). */
function scrollTo(i: number, x = 40): void {
  send('wheel', under!, x);
  send('scroll', el('list'));
  under = el(`text-${i}`);
  send('pointerover', under, x);
  if (x !== 40) send('pointermove', under, x);
}

// Set up while the file is collected: a module imported cold inside a beforeAll races the hook's time limit on a
// loaded host (tests/web/before-all-cold-import-ratchet.test.ts).
{
  const parsed = parseHTML(html);
  win = parsed.window as unknown as Window & typeof globalThis;
  doc = parsed.document as unknown as Document;
  for (const k of ['window', 'document', 'Element', 'HTMLElement', 'Node', 'MutationObserver', 'getComputedStyle']) saved[k] = g[k];
  g.window = win;
  g.document = doc;
  for (const k of ['Element', 'HTMLElement', 'Node']) g[k] = (win as unknown as Record<string, unknown>)[k];
  g.MutationObserver = class { observe(): void {} disconnect(): void {} };
  g.getComputedStyle = (e: Element) => ({
    textOverflow: e.classList.contains('cut') ? 'ellipsis' : 'clip', webkitLineClamp: 'none', visibility: 'visible', display: 'block',
    opacity: '1', whiteSpace: 'nowrap', overflowX: 'visible', overflowY: 'visible', position: e.id === 'menu' ? 'fixed' : 'static',
  });
  for (const s of Array.from(doc.querySelectorAll('.cut'))) {
    Object.defineProperty(s, 'clientWidth', { value: 100 });
    Object.defineProperty(s, 'scrollWidth', { value: 300 });
    Object.defineProperty(s, 'getClientRects', { value: () => [{}] });
  }
  Object.defineProperty(el('menu'), 'getClientRects', { value: () => (menuShows ? [{}] : []) });
  const proto = (win as unknown as { HTMLElement: { prototype: Element } }).HTMLElement.prototype;
  const matches = proto.matches;
  Object.defineProperty(proto, 'matches', { configurable: true, value(this: Element, sel: string) {
    if (sel === ':hover') return !!under && this.contains(under);
    if (sel.includes(':popover-open')) return false;
    return matches.call(this, sel);
  } });
  (doc as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => under;
  // Counted where each method is defined, so a search from any element is seen; one made inside another is the same search.
  let inside = false;
  for (const name of SEARCH) {
    const owners = new Set<object>();
    for (const from of [doc, el('list')]) for (let o: object | null = from; o; o = Object.getPrototypeOf(o) as object | null) if (Object.hasOwn(o, name)) { owners.add(o); break; }
    for (const owner of owners) {
      const real = (owner as Record<string, (...args: unknown[]) => unknown>)[name]!;
      Object.defineProperty(owner, name, { configurable: true, writable: true, value(this: Node, ...args: unknown[]) {
        // These name what they search in an argument.
        const from = (name === 'evaluate' ? args[1] : name.startsWith('create') ? args[0] : this) as Node;
        if (!inside && (from === doc || from.contains(el('list')))) searches.push(`${name}(${String(args[0])})`);
        const outer = inside;
        inside = true;
        try { return real.apply(this, args); } finally { inside = outer; }
      } });
    }
  }
  vi.useFakeTimers();
  const { installTruncationPeek } = await import('../../web/src/utils/truncation-peek');
  installTruncationPeek();
}
afterAll(() => { vi.useRealTimers(); for (const [k, v] of Object.entries(saved)) g[k] = v; });
beforeEach(() => {
  menuShows = false;
  // Off every row, and long enough for whatever was open or owed to end.
  send('pointermove', doc.body, 900, 700);
  under = doc.body;
  send('pointerover', doc.body, 900, 700);
  vi.advanceTimersByTime(1_000);
  opened.rows.length = 0;
  searches.length = 0;
});

describe('rows that pass under the pointer', () => {
  it('the count sees a search from any box the list is in, not one of a single row', () => {
    for (const root of [doc, doc.documentElement, doc.body, el('root')]) root.querySelectorAll('[role="menu"]');
    expect(searches.length).toBe(4);
    el('row-0').querySelectorAll('*');
    expect(searches.length).toBe(4);
  });

  it.each([
    ['a list scrolled under a still pointer', (i: number) => scrollTo(i)],
    ['a list scrolled while the hand drifts a pixel a row', (i: number) => scrollTo(i, 40 + i)],
    ['a pointer swept across the rows', (i: number) => moveTo(i)],
  ])('%s searches the page not once', (_what, pass) => {
    moveTo(0);
    for (let i = 1; i < ROWS; i++) { vi.advanceTimersByTime(40); pass(i); }
    expect(searches, `${ROWS - 1} rows passed under the pointer`).toEqual([]);
    expect(opened.rows, 'no row opens on the way').toEqual([]);
  });
});

describe('a list scrolled under a still pointer', () => {
  it('opens the row it stops on 140 ms after that row came under the pointer, asking once for a menu', () => {
    moveTo(0);
    vi.advanceTimersByTime(40);
    scrollTo(5);
    searches.length = 0;
    vi.advanceTimersByTime(139);
    expect(opened.rows).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(opened.rows).toEqual(['row-5']);
    expect(searches.length, 'the one look right before it opens').toBe(1);
  });

  it('opens it 300 ms after the last scroll when the list went on within that row', () => {
    moveTo(0);
    vi.advanceTimersByTime(40);
    scrollTo(5);
    vi.advanceTimersByTime(40);
    send('scroll', el('list'));
    vi.advanceTimersByTime(299);
    expect(opened.rows).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(opened.rows).toEqual(['row-5']);
  });

  it('opens nothing while a menu shows, on the row it stops on', () => {
    moveTo(0);
    vi.advanceTimersByTime(40);
    menuShows = true;
    scrollTo(5);
    vi.advanceTimersByTime(2_000);
    expect(opened.rows, 'the row came under the pointer and rested').toEqual([]);
    send('scroll', el('list'));
    vi.advanceTimersByTime(2_000);
    expect(opened.rows, 'nor after a scroll within that row').toEqual([]);
  });

  it('opens it when the menu that showed as the list stopped has gone before it opens', () => {
    moveTo(0);
    vi.advanceTimersByTime(40);
    menuShows = true;
    scrollTo(5);
    vi.advanceTimersByTime(60);
    menuShows = false;
    vi.advanceTimersByTime(80);
    expect(opened.rows).toEqual(['row-5']);
  });
});

describe('a pointer that moves onto a row', () => {
  it('opens it after 140 ms', () => {
    moveTo(3);
    vi.advanceTimersByTime(139);
    expect(opened.rows).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(opened.rows).toEqual(['row-3']);
  });

  it('opens nothing while a menu shows', () => {
    menuShows = true;
    moveTo(3);
    vi.advanceTimersByTime(2_000);
    expect(opened.rows).toEqual([]);
  });

  it('opens it when the menu that showed as the pointer came has gone before it opens', () => {
    menuShows = true;
    moveTo(3);
    vi.advanceTimersByTime(60);
    menuShows = false;
    vi.advanceTimersByTime(80);
    expect(opened.rows).toEqual(['row-3']);
  });
});

describe('a row already open when a menu opens', () => {
  beforeEach(() => {
    moveTo(3);
    vi.advanceTimersByTime(140);
    expect(isOpen(3)).toBe(true);
    menuShows = true;
  });

  it('closes as the list scrolls, and no row opens after it', () => {
    send('scroll', el('list'));
    expect(isOpen(3)).toBe(false);
    scrollTo(4);
    vi.advanceTimersByTime(2_000);
    expect(opened.rows).toEqual(['row-3']);
  });

  it('closes when the pointer moves to another row, which stays closed', () => {
    moveTo(4);
    vi.advanceTimersByTime(220);
    expect(isOpen(3)).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(opened.rows).toEqual(['row-3']);
  });

  it('closes at the second row of a pointer that moves on', () => {
    moveTo(4);
    vi.advanceTimersByTime(40);
    moveTo(5);
    expect(isOpen(3)).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(opened.rows).toEqual(['row-3']);
  });
});
