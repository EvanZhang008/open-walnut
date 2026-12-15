/**
 * What changed in a scroll box since its keeper last held its rows (useScrollAnchor.ts), judged as it
 * comes against the row that keep held: only a change at or above that row can move it. A row after
 * it in the box's order drawn again, or a row added or taken past the row after it, is laid out below
 * it; and with no row held at the very top, no change can move what the keeper holds (the box stays
 * at its top, where nothing is held). Nothing here reads the layout: the records and the order of the
 * nodes only. The row after the held one is the keeper's too: it tells a held row that moved in the
 * list by it (scroll-anchor-rows.ts stillInOrder), so a row added or taken between them, or that row
 * taken, is a change to keep for.
 *
 * It holds while the box's order is the order its rows are laid out in, top to bottom: no
 * column-reverse and no `order` across rows (tests/web/scroll-anchor-order-ratchet.test.ts reads
 * every stylesheet's rules for these boxes and rows), and no rule set on a later node that moves an
 * earlier one (a `:has()` of a later node restyling an earlier one: the same test lists each, none
 * moving a row).
 *
 * Why: the keeper corrected on every commit of its owner, and the read it made there laid the whole
 * page out inside the commit, before the frame did (2026-12-14, WebKit, Home at the user's page
 * weight: a task:updated push landing as he pressed for Org redrew the home list and read its scroll,
 * twice in one switch). A commit that changed nothing that can move the row held has nothing to put
 * back, so the keeper skips its keep there.
 */
import { isTypingField } from '@/utils/focus-unless-typing';
import { SCROLLING_KEYS } from './scroll-anchor';

export interface RowChanges {
  /** Whether a change since the last keep may have moved the row held then. */
  moved(): boolean;
  /** A keep ran: what changed before it is held from here. `top`: it held no row, at the very top. */
  kept(top: boolean): void;
  /** Something no record shows may have moved the rows (a jump the page made): the next look says so. */
  stir(): void;
  stop(): void;
}

/** The row a keep held, and the row after it then (null: the last). */
export interface HeldRow { el: Element; next: Element | null }

/** Null where there is no MutationObserver: the keeper then keeps on every commit, as before. */
export function watchRowChanges(box: HTMLElement, held: () => HeldRow | null): RowChanges | null {
  if (typeof MutationObserver === 'undefined') return null;
  // Until the first keep, anything may have moved.
  let moved = true;
  let top = false;
  // After `a` in the box's order, not inside it.
  const after = (a: Node, n: Node) => {
    const at = a.compareDocumentPosition(n);
    return !!(at & Node.DOCUMENT_POSITION_FOLLOWING) && !(at & (Node.DOCUMENT_POSITION_CONTAINED_BY | Node.DOCUMENT_POSITION_DISCONNECTED));
  };
  // `a` itself, inside it, or after it.
  const from = (a: Node, n: Node) => n === a || (a.compareDocumentPosition(n) & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_DISCONNECTED)) === Node.DOCUMENT_POSITION_FOLLOWING;
  const movesHeld = (r: MutationRecord): boolean => {
    const h = held();
    if (!h) return !top;
    const { el, next } = h;
    // What changes in a node after the row held is laid out below it.
    if (r.type !== 'childList') return !after(el, r.target);
    // The row after it gone (taken, or drawn anew): it is no longer the one to tell a move by.
    if (next && !next.isConnected) return true;
    // Nodes added or taken: past the row after the held one (in it, or after what holds it). With
    // none after it, only strictly after the held row and what holds it: a row added right after
    // it is its next one now.
    const at = r.previousSibling;
    if (next) {
      if (from(next, r.target)) return false;
      return !(at?.isConnected && (at === next || at.contains(next) || after(next, at)));
    }
    if (after(el, r.target)) return false;
    return !(at?.isConnected && after(el, at));
  };
  const note = (records: MutationRecord[]) => { if (!moved && records.some(movesHeld)) moved = true; };
  const changes = new MutationObserver(note);
  changes.observe(box, { subtree: true, childList: true, attributes: true, characterData: true });
  return {
    moved: () => { note(changes.takeRecords()); return moved; },
    kept: (atTop) => { changes.takeRecords(); moved = false; top = atTop; },
    stir: () => { moved = true; },
    stop: () => { changes.disconnect(); },
  };
}

/** How long after a scroll of the box (by wheel, touch or key, or with no input) a commit of the owner still keeps. */
export const SCROLL_INPUT_MS = 200;
/** The keys that scroll a box; in a text field, only those that move its caret by lines or pages (SCROLLING_KEYS). */
const SCROLL_KEYS: ReadonlySet<string> = new Set([...SCROLLING_KEYS, ' ']);
/** The input that moves the box's offset: a wheel, a finger that moves (a tap moves nothing). */
const SCROLL_EVENTS = ['wheel', 'touchmove'] as const;
/** The native controls that take Space for themselves (press, tick, open) instead of scrolling. */
const SPACE_TAKEN = ['button', 'summary', 'select', ...['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color', 'image'].map((type) => `input[type="${type}"]`)].join(', ');
/** ...and the arrows, Home and End (pick a value); a closed select and a slider take the paging keys too. */
const ARROWS_TAKEN = 'select, input[type="radio"], input[type="range"]';
const PAGING_TAKEN = 'select, input[type="range"]';

/**
 * Whether a key from the focused element can scroll the box: one inside it (or from the page itself,
 * whose keys scroll the box last scrolled) that its native control does not take, in a text field
 * only the caret's lines and pages. A widget of the page's own that takes a key cancels it
 * (preventDefault), and that is looked at by the commit (`recent`): a commit before a later handler
 * cancels it (one flushed inside a handler) sees it not cancelled, and keeps.
 */
function keyScrolls(box: HTMLElement, e: KeyboardEvent): boolean {
  if (!SCROLL_KEYS.has(e.key)) return false;
  const at = e.target instanceof Element ? e.target : null;
  if (!at || at === document.body || at === document.documentElement) return true;
  if (at.matches(e.key === ' ' ? SPACE_TAKEN : e.key === 'PageUp' || e.key === 'PageDown' ? PAGING_TAKEN : ARROWS_TAKEN)) return false;
  if (!box.contains(at)) return false;
  return !isTypingField(at) || SCROLLING_KEYS.has(e.key);
}

/**
 * A scroll moves the box before its scroll event picks the row afresh: by wheel, touch or key, and
 * with scrolling off the main thread its offset can land a frame or two after the input; or with no
 * input at all (a fling's momentum after the finger lifts, a scrollbar dragged, a smooth scroll),
 * its scroll events coming a frame after each move. A commit that soon after such input, or after a
 * scroll event of the box that is not its keeper's own correction (the keeper `mark`s those), keeps
 * (`recent`), as every commit did before. No record shows it. A tap, a typed key and a key a control
 * takes for itself (Space on a button, an arrow a handler cancelled) mark nothing: that press's commit
 * stays free of a keep.
 */
export function watchScrollInput(box: HTMLElement): { recent(): boolean; mark(): void; stop(): void } {
  let at = -Infinity;
  // The last key that can scroll the box, its cancel looked at by the commit; one before it that no
  // handler cancelled is in `at`.
  let key: { at: number; e: KeyboardEvent } | null = null;
  const mark = () => { at = performance.now(); };
  const input = (e: Event) => {
    if (e.type !== 'keydown') { mark(); return; }
    if (!keyScrolls(box, e as KeyboardEvent)) return;
    if (key && !key.e.defaultPrevented) at = Math.max(at, key.at);
    key = { at: performance.now(), e: e as KeyboardEvent };
  };
  for (const t of SCROLL_EVENTS) box.addEventListener(t, input, { passive: true });
  window.addEventListener('keydown', input, { capture: true, passive: true });
  return {
    recent: () => {
      const now = performance.now();
      // A key past its time goes (and with it the row it was pressed on).
      if (key && now - key.at >= SCROLL_INPUT_MS) key = null;
      return now - at < SCROLL_INPUT_MS || (!!key && !key.e.defaultPrevented);
    },
    mark,
    stop: () => {
      for (const t of SCROLL_EVENTS) box.removeEventListener(t, input);
      window.removeEventListener('keydown', input, true);
    },
  };
}
