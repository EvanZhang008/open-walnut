/**
 * A list that scrolls under a still pointer never searches the whole page (web/src/utils/truncation-peek.ts).
 * Chromium sends pointerover each time the row under a pointer that does not move changes. Each one
 * asked whether an overlay shows, a querySelectorAll over the whole page, for a row that was gone a
 * frame later (2026-12-30: 581 of the 761 ms of script in 3 s of scrolling Home's task list on a page
 * of 24,700 nodes). Any page-wide search on this path fails here, whatever function makes it: every
 * search method of the document, <html> and <body> is counted.
 * What a person sees stays: the row the list stops on opens after the same rest, a row the pointer
 * moves to opens after its own, and neither opens over a menu.
 */
import { parseHTML } from 'linkedom';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => ({ rows: [] as string[] }));
vi.mock('../../web/src/utils/truncation-peek-row', async (original) => ({
  ...(await original<typeof import('../../web/src/utils/truncation-peek-row')>()),
  // What the top layer would show; the real one is walked in tests/e2e/browser/truncation-peek.spec.ts.
  expandRow: (row: Element) => { opened.rows.push(row.id); return [[row, 'data-peek-expanded']]; },
}));

const ROWS = 40;
const html = `<!doctype html><html><body>
  <div data-peek-zone="" id="list">${Array.from({ length: ROWS }, (_, i) => `
    <div data-peek-row="" data-task-id="t${i}" id="row-${i}"><span class="cut" id="text-${i}">Invented task ${i} with a title its column cuts off</span></div>`).join('')}
  </div>
  <div role="menu" id="menu" hidden=""></div>
</body></html>`;

const g = globalThis as Record<string, unknown>;
const saved: Record<string, unknown> = {};
let doc: Document;
let win: Window & typeof globalThis;
let under: Element | null = null;
let menuShows = false;
/** Every search of the whole page, by the method that made it. */
const searches: string[] = [];
const SEARCH = ['querySelector', 'querySelectorAll', 'getElementsByClassName', 'getElementsByTagName', 'getElementsByTagNameNS', 'getElementsByName', 'evaluate', 'createTreeWalker', 'createNodeIterator'];

const el = (id: string) => doc.getElementById(id)!;
function send(type: string, target: Element, x = 40, y = 20): void {
  const e = new win.Event(type, { bubbles: true });
  for (const [k, v] of Object.entries({ clientX: x, clientY: y, buttons: 0, pointerType: 'mouse' })) Object.defineProperty(e, k, { value: v });
  target.dispatchEvent(e);
}
/** The pointer moves onto row `i` from elsewhere. */
function moveTo(i: number): void {
  send('pointermove', el(`text-${i}`), 400, 20);
  under = el(`text-${i}`);
  send('pointerover', under);
  send('pointermove', under);
}
/** A wheel's frame: the list scrolls and row `i` comes under the pointer, which has not moved. */
function scrollTo(i: number): void {
  send('wheel', under!);
  send('scroll', el('list'));
  under = el(`text-${i}`);
  send('pointerover', under);
}

beforeAll(async () => {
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
  for (const root of [doc, doc.documentElement, doc.body] as unknown as Array<Record<string, unknown>>) {
    for (const name of SEARCH) {
      const real = root[name];
      if (typeof real !== 'function') continue;
      Object.defineProperty(root, name, { configurable: true, value: (...args: unknown[]) => { searches.push(`${name}(${String(args[0])})`); return real.apply(root, args); } });
    }
  }
  vi.useFakeTimers();
  const { installTruncationPeek } = await import('../../web/src/utils/truncation-peek');
  installTruncationPeek();
});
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

describe('a list scrolled under a still pointer', () => {
  it('searches the whole page not once, however many rows pass under the pointer', () => {
    moveTo(0);
    searches.length = 0;
    for (let i = 1; i < ROWS; i++) { vi.advanceTimersByTime(40); scrollTo(i); }
    expect(searches, `${ROWS - 1} rows passed under a pointer that did not move`).toEqual([]);
    expect(opened.rows, 'no row opens while the list moves').toEqual([]);
  });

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

  it('opens nothing while a menu shows, nor once a menu that showed as it came has gone', () => {
    menuShows = true;
    moveTo(3);
    vi.advanceTimersByTime(60);
    menuShows = false;
    vi.advanceTimersByTime(2_000);
    expect(opened.rows).toEqual([]);
  });
});
