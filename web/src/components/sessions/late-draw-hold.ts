/**
 * What a chat draws after its rows never moves the line a reader reads.
 *
 * Some of a chat is drawn late: the read that brings each reply as written, and the transcript's
 * lines no chat draws (written-replies.tsx), answers after the rows are on screen, seconds after on
 * a long transcript. What it draws stands beside and inside rows already drawn, so everything under
 * it moves down. For a reader at the chat's end nothing is lost (the end is followed). For a reader
 * further up, the box kept its scroll offset and their line went down by whatever landed above it
 * (2026-12-12: 68 px, and up to 704 px, after "Load earlier turns": two rows above the one read got
 * their hidden lines 0.5 to 3.1 s after the older rows were in). The box has `overflow-anchor: none`
 * and WebKit anchors nothing anyway, so the place is held by hand, as the window's steps hold theirs
 * (reader-row.ts).
 *
 * Held: the line in the middle of the box. What lands above it moves the rows above it up and
 * leaves it and everything under it still; what lands under it moves only what is under it. So
 * whatever lands in view, less than half of the view moves, and what lands out of view moves
 * nothing. (The line at the top is the wrong one to hold: these lines land near the top of the
 * view after "Load earlier turns", and holding the top pushed the whole view under them down.)
 *
 * A row is no anchor for this: the late lines stand INSIDE the row they belong to, above its words,
 * so the row's own top stays while its words move; a short row is such a row too. So the place is a
 * line of text: the first element at the middle that holds no block of its own (a paragraph, a list
 * item, a button of a fold), with the next few after it, each remembered by its row, tag and words
 * for when the commit draws it again as another element (a reply drawn as written is).
 *
 * Called after the component's last layout effect that scrolls the box: it puts the line back where
 * the reader saw it, whatever the commit did before it, so it never adds to another's scroll.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { endLayerRelease } from './release-offscreen-layers';

/** How many lines a place remembers: the first still drawn after the commit puts it back. */
const MARKS = 4;
/** A row of the chat: the nearest one names where a line drawn again is looked for. */
const ROW = '[data-message-id], [data-msg-index], [data-turn-fold-index]';
const ROW_KEYS = ['data-message-id', 'data-msg-index', 'data-turn-fold-index'] as const;

interface Mark {
  el: Element;
  /** Its top under the box's top edge when the place was read. */
  top: number;
  /** Its row (attribute and value), tag, words and which of the row's elements with that tag and
   *  those words it is: how it is found when it was drawn again. No words: never looked for. */
  row: { key: string; value: string } | null;
  tag: string;
  words: string;
  nth: number;
}
export interface LatePlace { marks: Mark[] }

/** Laid out in the rows' own flow: an element stuck to an edge or laid over the rows keeps its own place. */
const inFlow = (style: CSSStyleDeclaration): boolean => style.position !== 'sticky' && style.position !== 'fixed' && style.position !== 'absolute';
/** A line of text: no child of it is a block, so nothing can be drawn inside it above its words. */
const isLine = (el: Element): boolean => {
  for (const child of el.children) {
    const display = getComputedStyle(child).display;
    if (display !== 'none' && !display.startsWith('inline')) return false;
  }
  return true;
};
/** The elements of `row` with a tag and words, in order. */
const alike = (row: Element, tag: string, words: string): Element[] => [...row.getElementsByTagName(tag)].filter((el) => el.textContent === words);
const rowKeyOf = (row: Element): Mark['row'] => {
  for (const key of ROW_KEYS) {
    const value = row.getAttribute(key);
    if (value !== null) return { key, value };
  }
  return null;
};
/**
 * Where an element stands. One that draws no box of its own (`display: contents`: the wrapper of a
 * live row) stands where its children do; `boxless` says so, and null that nothing of it is drawn.
 */
function standing(el: Element): { top: number; bottom: number; boxless: boolean } | null {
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
/** The first child that reaches under `y`: the rows above the middle are never measured one by one. */
function firstUnder(children: HTMLCollection, y: number): number {
  let lo = 0;
  let hi = children.length;
  while (lo < hi) {
    // A child with nothing drawn says nothing of where it is: the next drawn one after it answers.
    let mid = (lo + hi) >> 1;
    let at = standing(children[mid]!);
    while (!at && mid + 1 < hi) at = standing(children[++mid]!);
    if (!at) hi = (lo + hi) >> 1;
    else if (at.bottom > y) hi = (lo + hi) >> 1;
    else lo = mid + 1;
  }
  return lo;
}

/** The reader's place in `box`: null when nothing is drawn at or under its middle. */
export function latePlaceIn(box: HTMLElement): LatePlace | null {
  const edge = box.getBoundingClientRect();
  const middle = edge.top + edge.height / 2;
  const marks: Mark[] = [];
  const mark = (el: Element, top: number) => {
    const row = el.closest(ROW);
    const words = el.textContent ?? '';
    marks.push({ el, top: top - edge.top, row: row && rowKeyOf(row), tag: el.tagName, words, nth: row && words ? alike(row, el.tagName, words).indexOf(el) : 0 });
  };
  const visit = (scope: Element, from = 0): void => {
    for (let i = from; i < scope.children.length && marks.length < MARKS; i++) {
      const child = scope.children[i]!;
      const at = standing(child);
      if (!at || at.bottom <= middle) continue;
      if (at.boxless) { visit(child); continue; }
      if (!inFlow(getComputedStyle(child))) continue;
      if (isLine(child)) { mark(child, at.top); continue; }
      const had = marks.length;
      visit(child);
      // Nothing in it could be held (its parts are laid over it): the element itself, by its top.
      if (marks.length === had) mark(child, at.top);
    }
  };
  // The box's own children are the chat's rows, in order down the page: thousands on a long chat.
  visit(box, firstUnder(box.children, middle));
  return marks.length ? { marks } : null;
}

/**
 * A remembered line as it is drawn now: itself, or the element of its row that has its tag and
 * words, the same one in order (a table says "yes" in many cells); of a row drawn twice (a thread's
 * copy of it), the copy nearer to where the line stood.
 */
function drawnNow(box: HTMLElement, m: Mark, edge: number): Element | null {
  if (m.el.isConnected && box.contains(m.el)) return m.el;
  if (!m.row || !m.words || m.nth < 0) return null;
  let found: Element | null = null;
  let off = Infinity;
  for (const row of box.querySelectorAll(`[${m.row.key}="${CSS.escape(m.row.value)}"]`)) {
    const el = alike(row, m.tag, m.words)[m.nth];
    if (!el) continue;
    const by = Math.abs(el.getBoundingClientRect().top - edge - m.top);
    if (by < off) { found = el; off = by; }
  }
  return found;
}

/**
 * How far `box` must scroll for the place to stand where it stood: by the first remembered line
 * still drawn. 0 when it stands, or none of them is drawn any more (nothing is known then: an
 * element around them would say "it stands" while the words in it moved).
 */
export function lateShift(box: HTMLElement, place: LatePlace): number {
  const edge = box.getBoundingClientRect().top;
  for (const m of place.marks) {
    const el = drawnNow(box, m, edge);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.height <= 0) continue;
    return r.top - edge - m.top;
  }
  return 0;
}

/**
 * Holds the reader's place across each commit that draws `drawn` anew (an object that changes when
 * what is drawn late changes: the chat's written replies). `reading`: the reader is somewhere to be
 * held (they left the chat's end, and nothing else lands the box in this commit), asked when the
 * place is read and again when it is put back. `onPut`: the box was scrolled by `by` to put it back.
 *
 * Call it after the component's last layout effect that scrolls the box (see the top of this file).
 */
export function useLateDrawHold(boxRef: RefObject<HTMLElement | null>, drawn: unknown, reading: () => boolean, onPut?: (by: number) => void): void {
  const committed = useRef(drawn);
  // Read in this render, from the DOM the reader still sees, for this render's commit only: a
  // render that never commits leaves nothing behind.
  const box = boxRef.current;
  const place = drawn !== committed.current && box && reading() ? latePlaceIn(box) : null;
  useLayoutEffect(() => {
    committed.current = drawn;
    const el = boxRef.current;
    if (!place || !el || !reading()) return;
    // Rows WebKit's layer release has out for this frame keep the height they went out with: what
    // was just drawn into them would take its room a frame later, after this. They come back first.
    endLayerRelease(el);
    const by = lateShift(el, place);
    if (Math.abs(by) < 0.5) return;
    el.scrollTop += by;
    onPut?.(by);
  });
}
