/**
 * What the reader of a session chat is looking at, as something that can be found again after the
 * rows changed (reader-anchor.ts holds it; the why is there):
 *   - the line of text at the middle of what the box shows, with the next few after it, each found again by
 *     its row, tag, words and place among those;
 *   - the first rows in view, for when none of those lines is drawn any more;
 *   - after a press on a control, that control and what it stands in; after Enter in a field of a
 *     block that draws what the field sends (SENDS_INTO_ATTR, `sendsInto`), that block.
 * Only reads the page: `readerPlaceIn` says the place, `placeShift` how far it stands from where
 * it stood.
 */
import { keysOfElement } from './fold-reader-hold';

/** How many lines, and rows, a place remembers: the first still drawn puts it back. */
const LINES = 4;
const ROWS = 4;
/** How many elements around a pressed one are remembered with it. */
const AROUND = 8;
/** A row of the chat that says which row it is. Never `data-msg-index`: an older page shifts every index. */
const KEYED = '[data-message-id], [data-row-keys]';
/** What a press acts on; a plain element that takes presses shows the pointer cursor (`pressable`). */
const CONTROL = 'button, a[href], summary, label, input, select, textarea, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="menuitem"], [role="link"]';

/**
 * A block that draws what a field inside it sends, above that field (a chat thread card's Reply: his
 * words go between the card's words and the field's row). Enter in the field holds the block's top,
 * not the field's: holding the field moved the whole card up by his words (2026-12-13: about 140 px).
 */
export const SENDS_INTO_ATTR = 'data-sends-into';

export interface Mark {
  el: Element;
  /** Its top under the box's top edge. */
  top: number;
  /** Its row, and the row's keys (fold-reader-hold.ts keysOfElement): where it is looked for when drawn again. */
  row: HTMLElement | null;
  keys: string[];
  /** The row itself: found again by its keys alone. */
  whole: boolean;
  /** A line: found again as the `nth` element of its row with this tag and these words.
   *  No words (a rule, a picture): never looked for. */
  tag: string;
  words: string;
  nth: number;
}
export interface ReaderPlace {
  /** The lines from the middle on, or the control pressed and what it stands in; first to last. */
  lines: Mark[];
  /** The first rows in view: used when none of the lines is drawn any more. */
  rows: Mark[];
  /** Where the box was scrolled when the tops were true, and how tall its rows were in all. */
  scrollTop: number;
  scrollHeight: number;
  /** How far the reader scrolled since the place was read. */
  moved: number;
}

/** Laid out in the rows' own flow: an element stuck to an edge or laid over the rows keeps its own place. */
export const inFlow = (style: CSSStyleDeclaration): boolean => style.position !== 'sticky' && style.position !== 'fixed' && style.position !== 'absolute';
/** A line of text: no child of it is a block, so nothing can be drawn inside it above its words. */
export const isLine = (el: Element): boolean => {
  for (const child of el.children) {
    const display = getComputedStyle(child).display;
    if (display !== 'none' && !display.startsWith('inline')) return false;
  }
  return true;
};
/** The elements of `row` with a tag and words, in order. */
export const alike = (row: Element, tag: string, words: string): Element[] => [...row.getElementsByTagName(tag)].filter((el) => el.textContent === words);
/** The row of the chat an element is in (or is). */
const rowOf = (box: HTMLElement, el: Element): HTMLElement | null => {
  const row = el.closest<HTMLElement>(KEYED);
  return row && row !== box && box.contains(row) ? row : null;
};

/**
 * Where an element stands. One that draws no box of its own (`display: contents`: the wrapper of a
 * live row) stands where its children do; `boxless` says so, and null that nothing of it is drawn.
 */
export function standing(el: Element): { top: number; bottom: number; boxless: boolean } | null {
  const r = el.getBoundingClientRect();
  if (r.height > 0) return { top: r.top, bottom: r.bottom, boxless: false };
  if (r.width > 0 || r.top !== 0 || getComputedStyle(el).display !== 'contents') return null;
  let top = Infinity;
  let bottom = -Infinity;
  for (const child of el.children) {
    const at = standing(child);
    if (at) { top = Math.min(top, at.top); bottom = Math.max(bottom, at.bottom); }
  }
  return bottom > top ? { top, bottom, boxless: true } : null;
}
/** The first child that reaches under `y`: the rows above it are never measured one by one. */
export function firstUnder(children: HTMLCollection, y: number): number {
  let lo = 0;
  let hi = children.length;
  while (lo < hi) {
    // A child with nothing drawn says nothing of where it is: the next drawn one after it answers.
    let mid = (lo + hi) >> 1;
    let at = standing(children[mid]!);
    while (!at && mid + 1 < hi) at = standing(children[++mid]!);
    if (!at || at.bottom > y) hi = (lo + hi) >> 1;
    else lo = mid + 1;
  }
  return lo;
}

/** A line of text, by its element and by what finds it again. */
function lineMark(box: HTMLElement, el: Element, top: number): Mark {
  const row = rowOf(box, el);
  const words = el.textContent ?? '';
  return { el, top, row, keys: row ? keysOfElement(row) : [], whole: false, tag: el.tagName, words, nth: row && words ? alike(row, el.tagName, words).indexOf(el) : -1 };
}
/** An element by itself alone (a row with keys: by those too). Its words are never read: it may hold a whole tool output. */
function ownMark(el: Element, top: number): Mark {
  const keys = el instanceof HTMLElement && el.matches(KEYED) ? keysOfElement(el) : [];
  return { el, top, row: null, keys, whole: keys.length > 0, tag: el.tagName, words: '', nth: -1 };
}

/**
 * The control a press on `target` acts on, when it scrolls with the rows: null for plain text, and
 * for a control stuck to an edge (a code block's header while its block is cut by the top): its
 * place on screen says nothing of where the rows are.
 */
export function pressable(box: HTMLElement, target: Element): Element | null {
  let el = target.closest(CONTROL);
  if (!el && getComputedStyle(target).cursor === 'pointer') {
    // The pointer cursor is inherited: the outermost element under the box that shows it set it.
    el = target;
    for (let p = el.parentElement; p && p !== box && getComputedStyle(p).cursor === 'pointer'; p = p.parentElement) el = p;
  }
  if (!el || el === box || !box.contains(el)) return null;
  for (let p: Element | null = el; p && p !== box; p = p.parentElement) {
    const position = getComputedStyle(p).position;
    if (position === 'sticky' || position === 'fixed') return null;
  }
  return el;
}

/**
 * The part of the box the reader sees rows in, top and bottom on the page: the box less what lies
 * over its edges, which its padding clears (the header's glass and the strip under it: a thread's
 * card there can cover a third of the box, and the middle of the box is then the top of what shows).
 */
export function roomOf(box: HTMLElement, edge: DOMRect = box.getBoundingClientRect()): { top: number; bottom: number } {
  const style = getComputedStyle(box);
  const top = edge.top + (parseFloat(style.paddingTop) || 0);
  const bottom = edge.bottom - (parseFloat(style.paddingBottom) || 0);
  return bottom > top ? { top, bottom } : { top: edge.top, bottom: edge.bottom };
}

/**
 * The reader's place in `box`: the lines from the middle of what it shows on (`roomOf`; after a
 * press: `pressed`, with the elements it stands in up to its row), and the first rows in view.
 * Null when nothing is drawn there. `sends`: `pressed` is the block a send draws into (`sendsInto`),
 * sent from a field in view: held by its top wherever that top is.
 */
export function readerPlaceIn(box: HTMLElement, pressed?: Element | null, sends = false): ReaderPlace | null {
  const edge = box.getBoundingClientRect();
  if (edge.height <= 0) return null;
  const lines: Mark[] = [];
  const rows: Mark[] = [];
  /** `from` on, the children of `scope` that reach under `under`: lines into `lines`, or (`whole`) rows with keys into `rows`. */
  const visit = (scope: Element, from: number, under: number, whole: boolean): void => {
    const into = whole ? rows : lines;
    const max = whole ? ROWS : LINES;
    for (let i = from; i < scope.children.length && into.length < max; i++) {
      const child = scope.children[i]!;
      const where = standing(child);
      if (!where || where.bottom <= under) continue;
      if (where.top >= edge.bottom) return;
      if (where.boxless) { visit(child, 0, under, whole); continue; }
      if (!inFlow(getComputedStyle(child))) continue;
      if (whole) {
        if (child.matches(KEYED)) rows.push(ownMark(child, where.top - edge.top));
        else visit(child, 0, under, true);
        continue;
      }
      if (isLine(child)) { lines.push(lineMark(box, child, where.top - edge.top)); continue; }
      const had = lines.length;
      visit(child, 0, under, false);
      // Nothing in it could be held (its parts are laid over it): the element itself, by its top.
      if (lines.length === had) lines.push(ownMark(child, where.top - edge.top));
    }
  };
  const at = pressed && pressed !== box && pressed.isConnected && box.contains(pressed) ? standing(pressed) : null;
  // Only while its top is in view: one that starts above the view (a message taller than the box,
  // centred by a jump) would be held by a top nobody sees, and what lands under that top, above
  // the view, would move every line the reader does see.
  // Not so the block a send draws into, sent from a field in view (`sends`): what the send draws
  // lands above that field, in view, and the middle line can stand under it (2026-12-13, the user's long chat: a card
  // 769 px tall, its top 188 px above the view; his words moved the whole card up by their 140 px).
  if (pressed && at && (sends || at.top >= edge.top - 1) && at.top < edge.bottom) {
    // The control pressed, then what it stands in, out to its row: what the press opens is drawn
    // under it, so their tops stay where they are when the control itself is drawn again.
    lines.push(isLine(pressed) ? lineMark(box, pressed, at.top - edge.top) : ownMark(pressed, at.top - edge.top));
    for (let p = pressed.parentElement; p && p !== box && lines.length < AROUND; p = p.parentElement) {
      const where = standing(p);
      if (where && !where.boxless) lines.push(ownMark(p, where.top - edge.top));
    }
  } else {
    // The box's own children are the chat's rows, in order down the page: thousands on a long chat.
    const room = roomOf(box, edge);
    const middle = (room.top + room.bottom) / 2;
    visit(box, firstUnder(box.children, middle), middle, false);
  }
  visit(box, firstUnder(box.children, edge.top), edge.top, true);
  if (lines.length + rows.length === 0) return null;
  return { lines, rows, scrollTop: box.scrollTop, scrollHeight: box.scrollHeight, moved: 0 };
}

/** The block a send typed in `field` draws into (SENDS_INTO_ATTR), or null: a field typed in only. */
export function sendsInto(field: Element): Element | null {
  return field.matches('textarea, input, [contenteditable="true"], [contenteditable=""]') ? field.closest(`[${SENDS_INTO_ATTR}]`) : null;
}

/** The rows of the chat that wear one of `keys`. */
const rowsWearing = (keys: readonly string[]): string => keys.flatMap((k) => {
  const worn = [`[data-row-keys~="${CSS.escape(k)}"]`];
  if (k.startsWith('m:')) worn.push(`[data-message-id="${CSS.escape(k.slice(2))}"]`);
  return worn;
}).join(', ');

/**
 * A remembered element as it is drawn now: itself, or what is drawn in its place: in its row the
 * element with its tag and words, the same one in order (a table says "yes" in many cells); when
 * the row itself was drawn again, the row that wears one of its keys, and of a row drawn twice (a
 * block and its saved twin, a thread's copy) the copy nearer to where the mark stood. The whole
 * chat is searched only then, and by the keys: a streamed reply draws its lines again on every word.
 */
function drawnNow(box: HTMLElement, m: Mark, edge: number): Element | null {
  if (m.el.isConnected && box.contains(m.el)) return m.el;
  const line = !m.whole && m.nth >= 0 && m.words !== '';
  if (!m.whole && !line) return null;
  if (line && m.row?.isConnected && box.contains(m.row)) {
    const el = alike(m.row, m.tag, m.words)[m.nth];
    if (el && standing(el)) return el;
  }
  if (m.keys.length === 0) return null;
  let found: Element | null = null;
  let off = Infinity;
  for (const row of box.querySelectorAll<HTMLElement>(rowsWearing(m.keys))) {
    if (row === m.row) continue;
    const el = m.whole ? row : alike(row, m.tag, m.words)[m.nth];
    const at = el ? standing(el) : null;
    if (!el || !at) continue;
    const by = Math.abs(at.top - edge - m.top);
    if (by < off) { found = el; off = by; }
  }
  return found;
}

/**
 * How far `box` must scroll for the place to stand where it stood: by the first remembered line
 * still drawn, else the first remembered row. `mark` and `el`: which one, and the element it is
 * drawn as now. Null when none of them is drawn any more.
 */
export function placeShift(box: HTMLElement, place: ReaderPlace): { by: number; mark: Mark; el: Element } | null {
  const edge = box.getBoundingClientRect().top;
  for (const mark of [...place.lines, ...place.rows]) {
    const el = drawnNow(box, mark, edge);
    const at = el ? standing(el) : null;
    if (el && at) return { by: at.top - edge - mark.top, mark, el };
  }
  return null;
}

/** The place stands: `mark` is drawn as `el` now, and the marks before it, drawn no more, are let go of. */
export function keepFrom(box: HTMLElement, place: ReaderPlace, mark: Mark, el: Element): void {
  if (mark.el !== el) {
    mark.el = el;
    if (!mark.whole) mark.row = rowOf(box, el);
  }
  const line = place.lines.indexOf(mark);
  if (line >= 0) place.lines.splice(0, line);
  else { place.lines.length = 0; place.rows.splice(0, place.rows.indexOf(mark)); }
}

/**
 * A line of the place as it is kept past the page's own life (reading-place.ts): no element, and its words as a short
 * sum of them, so no text of a chat is written beside it.
 */
export interface KeptLine { keys: string[]; tag: string; said: string; nth: number; top: number }

const KEPT_KEYS = 2;

/** A short sum of an element's words. */
function saidIn(el: Element): string {
  const words = el.textContent ?? '';
  let sum = 0x811c9dc5;
  for (let i = 0; i < words.length; i++) sum = Math.imul(sum ^ words.charCodeAt(i), 0x01000193);
  return `${words.length}.${(sum >>> 0).toString(36)}`;
}

/** The lines the reader looks at in `box`, as they are kept: those a row with a key can be asked for again. */
export function linesToKeep(box: HTMLElement): KeptLine[] {
  const lines = readerPlaceIn(box)?.lines ?? [];
  return lines.filter((m) => m.nth >= 0 && m.keys.length > 0)
    // A run of many calls wears a key for each: the first say which row it is.
    .map((m) => ({ keys: m.keys.slice(0, KEPT_KEYS), tag: m.tag, said: saidIn(m.el), nth: m.nth, top: Math.round(m.top * 10) / 10 }));
}

/** What each kept line is drawn as, once found: asked for again every frame while a place is held. */
const drawnLines = new WeakMap<KeptLine, Element>();

/** Where a kept line stands in `box` now, or null while it is not drawn. */
export function keptLineAt(box: HTMLElement, line: KeptLine): { top: number; bottom: number } | null {
  const was = drawnLines.get(line);
  if (was?.isConnected && box.contains(was)) { const at = standing(was); if (at) return at; }
  const length = Number.parseInt(line.said, 10);
  for (const row of box.querySelectorAll<HTMLElement>(rowsWearing(line.keys))) {
    // By their length first: a line not drawn yet is looked for every frame, among all of its row's.
    const el = [...row.getElementsByTagName(line.tag)].filter((e) => (e.textContent ?? '').length === length && saidIn(e) === line.said)[line.nth];
    const at = el ? standing(el) : null;
    if (el && at) { drawnLines.set(line, el); return at; }
  }
  return null;
}
