/**
 * A session chat as the reader anchor's unit tests see it (reader-anchor.test.ts,
 * reader-anchor-place.test.ts): a box of rows of paragraphs with a layout of its own, the page's
 * observers and frames run by hand, and a clock the test moves.
 */
import { parseHTML } from 'linkedom';
import { LIVE_ROW_CLASS } from '../../web/src/components/sessions/reader-anchor';

export const RELEASE = 'data-layer-release';
export const LINE = 100;

export interface Chat {
  box: HTMLElement;
  rows: HTMLElement[];
  lines: HTMLElement[][];
  /** Px drawn late into each row, above its lines. */
  above: number[];
  /** `edge`: where the box's top stands on the screen (a strip over the box pushes it down). */
  state: { scrollTop: number; writes: number; view: number; width: number; edge: number };
  /** The reader's own scroll: the box moves, then the page tells of it. */
  scrollBy(px: number): void;
  /** The row drawn again as another element that wears the same id, its lines moved into it. */
  redrawRow(i: number): void;
  /** What lies over the box's top gets this tall: the box's top padding, which every row starts under. */
  cover(px: number): void;
  /** An older row drawn in above every row (a window step, a reach back), with these lines. */
  prepend(words: string[]): HTMLElement;
}

export const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 500, width: 500, x: 0, y: top, toJSON() {} }) as DOMRect;

/**
 * A chat box 800 px tall at the top of the page: rows of paragraphs 100 px tall each, and above
 * each row's paragraphs `above[i]` px of what was drawn into it late. A row out of the layout for a
 * frame (the layer release) keeps the height it went out with. The box scrolls no further than its end.
 */
export function chat(paragraphs: string[][], scrollTop: number): Chat {
  const box = document.createElement('div');
  const state = { scrollTop, writes: 0, view: 800, width: 500, edge: 0 };
  const above = paragraphs.map(() => 0);
  const rows: HTMLElement[] = [];
  const lines: HTMLElement[][] = [];
  const heightOf = (i: number) => {
    const pinned = rows[i]!.hasAttribute(RELEASE) ? /--layer-release-h:\s*([\d.]+)px/.exec(rows[i]!.getAttribute('style') ?? '') : null;
    return pinned ? Number(pinned[1]) : above[i]! + lines[i]!.length * LINE;
  };
  /** The box's top padding (`cover`): part of what scrolls, before the first row. */
  const pad = () => Number(box.getAttribute('data-pad-top') ?? 0);
  const full = () => pad() + rows.reduce((sum, _r, k) => sum + heightOf(k), 0);
  // The browser's own clamp: read like the real property, never past the end.
  const top = () => Math.max(0, Math.min(state.scrollTop, full() - state.view));
  const topOf = (i: number) => state.edge + pad() + rows.slice(0, i).reduce((sum, _r, k) => sum + heightOf(k), 0) - top();
  const rowRect = (row: HTMLElement) => () => (row.isConnected ? rect(topOf(rows.indexOf(row)), heightOf(rows.indexOf(row))) : rect(0, 0));
  const addLine = (i: number, words: string): HTMLElement => {
    const p = document.createElement('p');
    p.textContent = words;
    p.getBoundingClientRect = () => {
      // Its row as the chat has it now: rows drawn in above (`prepend`) move every row down one.
      const r = lines.findIndex((ls) => ls.includes(p));
      if (r < 0 || !p.isConnected) return rect(0, 0);
      const at = lines[r]!.indexOf(p);
      return rect(topOf(r) + above[r]! + at * LINE, rows[r]!.hasAttribute(RELEASE) ? 0 : LINE);
    };
    lines[i]!.push(p);
    rows[i]!.appendChild(p);
    return p;
  };
  paragraphs.forEach((words, i) => {
    const row = document.createElement('div');
    row.setAttribute('data-message-id', `m${i}`);
    row.getBoundingClientRect = rowRect(row);
    rows.push(row);
    lines.push([]);
    for (const w of words) addLine(i, w);
    box.appendChild(row);
  });
  box.getBoundingClientRect = () => rect(state.edge, state.view);
  Object.defineProperty(box, 'scrollHeight', { get: full });
  Object.defineProperty(box, 'clientHeight', { get: () => state.view });
  Object.defineProperty(box, 'clientWidth', { get: () => state.width });
  Object.defineProperty(box, 'scrollTop', { get: top, set: (v: number) => { state.scrollTop = v; state.scrollTop = top(); state.writes++; } });
  document.body.appendChild(box);
  return {
    box, rows, lines, above, state,
    scrollBy(px) { state.scrollTop = top() + px; state.scrollTop = top(); box.dispatchEvent(new window.Event('scroll')); },
    cover(px) { box.setAttribute('data-pad-top', String(px)); },
    prepend(words) {
      const row = document.createElement('div');
      row.setAttribute('data-message-id', `older${rows.length}`);
      row.getBoundingClientRect = rowRect(row);
      rows.unshift(row);
      lines.unshift([]);
      above.unshift(0);
      box.insertBefore(row, box.firstChild);
      for (const w of words) addLine(0, w);
      return row;
    },
    redrawRow(i) {
      const old = rows[i]!;
      const row = document.createElement('div');
      for (const name of old.getAttributeNames()) row.setAttribute(name, old.getAttribute(name)!);
      row.getBoundingClientRect = rowRect(row);
      rows[i] = row;
      old.replaceWith(row);
      for (const p of lines[i]!) row.appendChild(p);
    },
  };
}

/** A row's paragraphs drawn again as new elements (a reply drawn as written), with the same words unless given. */
export function drawAgain(c: Chat, i: number, words: string[] = c.lines[i]!.map((p) => p.textContent ?? '')): void {
  for (const p of c.lines[i]!.splice(0)) p.remove();
  for (const w of words) {
    const p = document.createElement('p');
    p.textContent = w;
    p.getBoundingClientRect = () => {
      const at = c.lines[i]!.indexOf(p);
      return at < 0 || !p.isConnected ? rect(0, 0) : rect(c.rows[i]!.getBoundingClientRect().top + c.above[i]! + at * LINE, LINE);
    };
    c.lines[i]!.push(p);
    c.rows[i]!.appendChild(p);
  }
}

/** A wrapper that draws no box of its own: the wrapper of a live row, by its class (the anchor
 *  tells it so) and by its style (`data-no-box`: what reading a place asks, reader-place.ts). */
export function noBox(): HTMLElement {
  const el = document.createElement('div');
  el.classList.add(LIVE_ROW_CLASS);
  el.setAttribute('data-no-box', '');
  el.getBoundingClientRect = () => ({ ...rect(0, 0), right: 0, width: 0 }) as DOMRect;
  return el;
}

export const six = (i: number) => Array.from({ length: 6 }, (_l, n) => `row ${i} line ${n}`);
/** Six rows of 600 px, the reader at 1500: the middle (400) is on row 3's second line. */
export const sixRows = () => chat([0, 1, 2, 3, 4, 5].map(six), 1500);

interface SizeObserver { cb: (entries: Array<{ target: Element }>) => void; targets: Set<Element>; boxes: Map<Element, string> }
interface RowObserver { cb: (records: Array<{ type: 'childList'; addedNodes: Element[]; removedNodes: Element[] }>) => void; targets: Set<Element> }

/** The page's observers, frames and clock, run by hand. */
export const page = {
  sizeObservers: [] as SizeObserver[],
  rowObservers: [] as RowObserver[],
  frames: new Map<number, () => void>(),
  frameIds: 0,
  /** What `performance.now()` answers (the test's beforeEach points it here). */
  clock: 10_000,
  /** The rows that changed size, told to whoever watches them (after layout, before the frame is drawn). */
  resized(...els: Element[]) {
    for (const o of page.sizeObservers) {
      const entries = els.filter((el) => o.targets.has(el)).map((target) => ({ target }));
      if (entries.length > 0) o.cb(entries);
    }
  },
  /** A box whose padding alone changed its size (its content box the same): told to whoever watches its border box. */
  paddingChanged(el: Element) {
    for (const o of page.sizeObservers) if (o.boxes.get(el) === 'border-box') o.cb([{ target: el }]);
  },
  /** A box whose content box alone changed (its scroll bar came or went, its border box the same): told
   *  to whoever watches its content box. `resized` is a change of both boxes. */
  contentChanged(el: Element) {
    for (const o of page.sizeObservers) if (o.boxes.get(el) === 'content-box') o.cb([{ target: el }]);
  },
  /** Rows that came to or left `parent`, told to whoever watches its children. */
  changed(parent: Element, addedNodes: Element[], removedNodes: Element[] = []) {
    for (const o of page.rowObservers) if (o.targets.has(parent)) o.cb([{ type: 'childList', addedNodes, removedNodes }]);
  },
  watched: (el: Element) => page.sizeObservers.some((o) => o.targets.has(el)),
  frame() {
    const due = [...page.frames.values()];
    page.frames.clear();
    for (const cb of due) cb();
  },
  reset() {
    document.body.innerHTML = '';
    page.sizeObservers.length = 0;
    page.rowObservers.length = 0;
    page.frames.clear();
    page.clock = 10_000;
  },
};

/** The page's globals: a document, every element a block in the rows' own flow unless it says otherwise, and the observers above. */
export function installPage(): void {
  const dom = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true,
    // `data-no-box`: no box of its own; `data-position`: stuck or laid over; `data-pointer`: takes presses (inherited, as the cursor is);
    // `data-pad-top`, `data-pad-bottom`: its padding (the bottom one is not part of this model's layout).
    getComputedStyle: (el: Element) => ({
      display: el.hasAttribute('data-no-box') ? 'contents' : 'block',
      position: el.getAttribute('data-position') ?? 'static',
      cursor: el.closest('[data-pointer]') ? 'pointer' : 'auto',
      paddingTop: `${el.getAttribute('data-pad-top') ?? 0}px`,
      paddingBottom: `${el.getAttribute('data-pad-bottom') ?? 0}px`,
    }),
    CSS: { escape: (s: string) => s },
    ResizeObserver: class {
      private me: SizeObserver;
      constructor(cb: SizeObserver['cb']) { this.me = { cb, targets: new Set(), boxes: new Map() }; page.sizeObservers.push(this.me); }
      observe(el: Element, opts?: { box?: string }) { this.me.targets.add(el); this.me.boxes.set(el, opts?.box ?? 'content-box'); }
      unobserve(el: Element) { this.me.targets.delete(el); this.me.boxes.delete(el); }
      disconnect() { this.me.targets.clear(); this.me.boxes.clear(); }
    },
    MutationObserver: class {
      private me: RowObserver;
      constructor(cb: RowObserver['cb']) { this.me = { cb, targets: new Set() }; page.rowObservers.push(this.me); }
      observe(el: Element) { this.me.targets.add(el); }
      disconnect() { this.me.targets.clear(); }
    },
    requestAnimationFrame: (cb: () => void) => { page.frames.set(++page.frameIds, cb); return page.frameIds; },
    cancelAnimationFrame: (id: number) => { page.frames.delete(id); },
  });
  Object.assign(document, { getSelection: () => null });
}
