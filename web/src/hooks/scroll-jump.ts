/**
 * A scroll that is his own act, done for him (a focus asked for by id, a group he opened, a card he
 * sent, a conversation opened at his message): every scroll keeper above the element is told first
 * (SCROLL_JUMP_EVENT), so it takes the jump as his and never undoes it (useScrollAnchor). The one
 * way the Threads list's code scrolls on his behalf (tests/web/scroll-jump-guard.test.ts).
 *
 * Whether his input ends what a jump brought into view is one rule (stepJump), asked by the keeper's
 * hold and by a writer that aligns its element again while the pane settles (untilHisInput,
 * thread-focus.ts): the input that ends one ends the other (2026-12-09 review: a focus aligning again
 * after he moved onto another card put the hold back on the card he left).
 */
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { SCROLL_HOLD_EVENT, SCROLL_INPUT_EVENTS, SCROLL_JUMP_EVENT, SCROLL_RELAID_EVENT, stepJump, type HoldAsked, type JumpHold } from './scroll-anchor';

/**
 * Scroll `el` into view as `how` says, the keepers above it told first. A jump that scrolls nothing
 * (jumpStays) tells no one: a glide in flight plays on and the row held stays held (2026-12-09 review:
 * a card already in view, brought "nearest", snapped the rows' glide to its end and took the hold).
 * Returns whether the keepers were told.
 */
export function jumpTo(el: Element, how: ScrollIntoViewOptions): boolean {
  const told = !jumpStays(el, how);
  if (told) tellKeepers(el);
  el.scrollIntoView?.(how);
  if (told && how.block === 'nearest' && how.behavior !== 'smooth') clearOfPins(el);
  return told;
}

/**
 * The rest of a "nearest" jump. Chromium leaves an element that is whole inside the box where it is and reads no
 * scroll-margin of it, so one under a card's pinned last rows stayed there (2026-12-25: his Reply opened its field
 * behind the card's own). Only the way still missing, and none for one taller than the room between the pins.
 */
function clearOfPins(el: Element): void {
  const box = scrollerOf(el);
  if (!box || jumpStays(el, { block: 'nearest' })) return;
  const { over, under } = pastPins(el, box);
  if (over > 0 && under > 0) return;
  box.scrollTop += under > 0 ? under : -over;
}

/** How far `el`, with its scroll-margin, reaches over the top (`over`) and under the end (`under`) of what `box` shows of its rows: 0 or less, it does not. */
function pastPins(el: Element, box: Element): { over: number; under: number } {
  const top = box.getBoundingClientRect().top + (box.clientTop || 0);
  const pads = getComputedStyle(box), room = getComputedStyle(el), r = el.getBoundingClientRect();
  return {
    over: top + (parseFloat(pads.scrollPaddingTop) || 0) - r.top + (parseFloat(room.scrollMarginTop) || 0),
    under: r.bottom + (parseFloat(room.scrollMarginBottom) || 0) - (top + box.clientHeight - (parseFloat(pads.scrollPaddingBottom) || 0)),
  };
}

/**
 * `el`, `was` px tall a moment ago, grew at its end with no press of his (words he dictates wrap to a new line): whole in sight
 * again only where it was whole in sight before it grew. Scrolled away from it he reads something else, and no word that comes
 * may take him back (2026-12-30: each new line of a dictated Reply did, 128 and then 226 px).
 */
export function followGrown(el: Element, was: number): boolean {
  const box = scrollerOf(el), grew = el.getBoundingClientRect().height - was;
  if (grew <= 0 || !box) return false;
  const { over, under } = pastPins(el, box);
  return under > 0 && over <= 1 && under - grew <= 1 && jumpTo(el, { block: 'nearest' });
}

/**
 * The two things a writer outside the keeper can tell the keepers of a box. They are kept apart:
 *
 * - tellKeepers: a scroll of his own follows (jumpTo). Each keeper above `el` lets go of the place it
 *   read and picks again at the scroll that comes next.
 * - tellKeepersMoved: the layout under the rows of the box `el` changed with no scroll and nothing of
 *   the rows drawn, so no keeper can see it (the Threads view search's row coming or going: on Threads
 *   only the row takes over the view's top padding, and the cards move inside the box). The keeper of
 *   `el` reads the place it holds again from the layout as it is now and goes on holding from there, at
 *   once: nothing is let go, written or taken as his scroll. Without it the keeper's next keep, whatever
 *   starts it, pulls the list back to a place read before that change (2026-12-11: Threads only after a
 *   search hit, every card 81 px up once the field closed). Telling it the jump's notice instead left
 *   it holding nothing until his next scroll, so a card growing above the one he read moved it (the
 *   2026-12-11 review). Sent only where the rows really moved inside the box, after any write.
 */
export function tellKeepers(el: Element): void {
  // The event of the element's own window: one made in another realm (a test's DOM, a frame) cannot be dispatched on it.
  const Ev = el.ownerDocument?.defaultView?.Event ?? Event;
  el.dispatchEvent(new Ev(SCROLL_JUMP_EVENT, { bubbles: true }));
}

/**
 * tellKeepers for a writer that scrolls one box itself (its scrollTop, scrollTo): only the keeper of
 * `box` is told, as no box above it moves.
 */
export function tellKeeperOf(box: Element): void {
  const Ev = box.ownerDocument?.defaultView?.Event ?? Event;
  box.dispatchEvent(new Ev(SCROLL_JUMP_EVENT));
}

/** See tellKeepers: `box`'s own keeper reads its place again where the rows stand now. */
export function tellKeepersMoved(box: Element): void {
  const Ev = box.ownerDocument?.defaultView?.Event ?? Event;
  box.dispatchEvent(new Ev(SCROLL_RELAID_EVENT));
}

/**
 * Asks `box`'s own keeper to hold `el` where it stands now (what is drawn next leaves it there), or the place
 * it holds `by` px higher in the box (the box's top came down that much in the window). The keeper does it: it
 * alone knows the room it made and what the engine's clamp took. False: it holds nothing now, or there is none.
 */
export function holdInBox(box: Element, what: HoldAsked): boolean {
  const Ev = box.ownerDocument?.defaultView?.CustomEvent ?? CustomEvent;
  return !box.dispatchEvent(new Ev(SCROLL_HOLD_EVENT, { cancelable: true, detail: what }));
}

/** The nearest box above `el` with a vertical range to scroll, or null. */
export function scrollerOf(el: Element): HTMLElement | null {
  for (let n = el.parentElement; n; n = n.parentElement) {
    if (n.scrollHeight - n.clientHeight > 0.5 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
  }
  return null;
}

/**
 * Whether scrolling `el` into view as `how` says leaves its box where it stands: block 'nearest' with
 * all of it in view, 'start' (the default) with its top where the box would put it already or the box
 * unable to scroll that way (its scroll-margin and the box's scroll-padding counted, as the engine
 * counts them). Any other block, or no box with a range, counts as a scroll: the keepers are told.
 */
export function jumpStays(el: Element, how: ScrollIntoViewOptions): boolean {
  const box = scrollerOf(el);
  if (!box) return false;
  const { over, under } = pastPins(el, box);
  const block = how.block ?? 'start';
  if (block === 'nearest') return over <= 0.5 && under <= 0.5;
  if (block !== 'start') return false;
  const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop - over));
  return Math.abs(to - box.scrollTop) < 0.5;
}

/** One input event as stepJump reads it: its type, and the pointer's place (null with none). */
export function jumpInput(e: Event): { type: string; x: number | null; y: number | null } {
  const m = e as MouseEvent;
  return { type: e.type, x: typeof m.clientX === 'number' ? m.clientX : null, y: typeof m.clientY === 'number' ? m.clientY : null };
}

/** The keeper's hold of what a jump brings into view: no pointer place yet, and the rows drawn right before and after it (followRedrawn finds it again by them). */
export function jumpHoldOf(box: Element, rows: string, el: Element): JumpHold & { prev: Element | null; next: Element | null } {
  const list = Array.from(box.querySelectorAll(rows));
  const i = list.indexOf(el);
  return { el, x: null, y: null, prev: i > 0 ? list[i - 1]! : null, next: i >= 0 ? list[i + 1] ?? null : null };
}

/**
 * Calls `end` at his first input that ends a jump's hold, by the keeper's own rule (stepJump over the
 * keeper's SCROLL_INPUT_EVENTS: a wheel, a key, a press, a touch, a pointer moved off where it rests).
 * `restart` forgets where the pointer rests, as the keeper does at a jump to a new element: called at
 * the writer's first jump, both read the pointer's place from the same move. `stop` detaches. `end`
 * is handed the input, and answers true when it ends nothing yet: the next one is asked of it again.
 */
export function untilHisInput(end: (e: Event) => unknown): { restart: () => void; stop: () => void } {
  let j: JumpHold<null> | null = { el: null, x: null, y: null };
  const stop = () => { for (const t of SCROLL_INPUT_EVENTS) window.removeEventListener(t, on, true); };
  const on = (e: Event) => {
    j = stepJump(j, jumpInput(e));
    if (j) return;
    if (end(e) === true) j = { el: null, x: null, y: null }; else stop();
  };
  for (const t of SCROLL_INPUT_EVENTS) window.addEventListener(t, on, { capture: true, passive: true });
  return { restart: () => { if (j) j = { el: null, x: null, y: null }; }, stop };
}

/** The inputs that scroll a list, and the keys among them. */
const HIS_SCROLL_EVENTS = ['wheel', 'touchmove', 'keydown'] as const;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);

/** A box as his scroll reads it: what stands in it, and whether it has anywhere to scroll to. */
type ScrolledBox = Pick<Element, 'contains' | 'scrollHeight' | 'clientHeight'>;

/**
 * Whether an input scrolls the list in `box` by his own hand: a wheel up or down or a finger's move
 * over the box (`over`: the input's target; another column's scroll is not this list's), or a key
 * that scrolls, pressed on the page itself or in the box (never in a field, a menu or another
 * column). Only a box that has somewhere to scroll to: a wheel over a list still being read moves
 * nothing. A press or a move of the pointer over the box scrolls nothing (2026-12-30: a press on the list's
 * bar as it was drawn read as a scroll, and the place kept across a reload was given up). Pure.
 */
export function isHisScrollOf(box: ScrolledBox | null, e: { type: string; key?: string; deltaY?: number }, over: Element | null): boolean {
  if (!box || box.scrollHeight <= box.clientHeight || !(HIS_SCROLL_EVENTS as readonly string[]).includes(e.type)) return false;
  if (e.type === 'keydown') return SCROLL_KEYS.has(e.key ?? '') && (!over || over.tagName === 'BODY' || box.contains(over));
  if (e.type === 'wheel' && !e.deltaY) return false;
  return !!over && box.contains(over);
}

/**
 * Until he scrolls the list in `box()` by himself (isHisScrollOf). For a place still to be taken once
 * a list is drawn (thread-cards-tree.tsx): a scroll of his own before that is where he reads, and
 * nothing is written under it. Narrower than untilHisInput: a pointer's move or a press scrolls
 * nothing. `end` runs once; `stop` ends the watch.
 */
export function untilHisScroll(box: () => Element | null, end: () => void): { stop: () => void } {
  if (typeof window === 'undefined') return { stop: () => {} };
  const stop = () => { for (const t of HIS_SCROLL_EVENTS) window.removeEventListener(t, on, true); };
  const on = (e: Event) => {
    if (!isHisScrollOf(box(), e as KeyboardEvent & WheelEvent, e.target instanceof Element ? e.target : null)) return;
    stop();
    end();
  };
  for (const t of HIS_SCROLL_EVENTS) window.addEventListener(t, on, { capture: true, passive: true });
  return { stop };
}

/** Where something showed before a change above it (keepAt; `end`: its end), and where the list it is in stood then. */
export interface Place { top: number; list: Element | null; listTop: number; end?: true }

/** The place of `el` as it is now, or `top` in its stead. */
export function placeInList(el: Element, top = el.getBoundingClientRect().top): Place {
  const list = scrollerOf(el);
  return { top, list, listTop: list?.getBoundingClientRect().top ?? 0 };
}
/** The place of the end of `el`: null while it is not on the screen of its list. A few px under the edge count as on it: a row pinned over that end hides them. */
export function endInList(el: Element): Place | null {
  const { bottom } = el.getBoundingClientRect(), at = placeInList(el, bottom), view = at.list?.getBoundingClientRect();
  return view && bottom > view.top && bottom <= view.bottom + 8 ? { ...at, end: true } : null;
}

/**
 * Scroll the list `el` is in so `el` stands where `was` says again (its place before what is above it in the list
 * changed its height). What moved the list itself, a notice that came, went or got shorter over it, is not made up for
 * here: useHeldInWindow.ts scrolls the list by it before the paint, and by both the card he read went the notice's
 * height the other way and stayed there (2026-12-24, 35 px at 1440 px, 17 px at 390 px). That hold is not asked to pay
 * first (payWindowShift): a notice drawn earlier in the same frame is not paid for yet as `was` is read.
 * `most`: how far the list may go up for it, read before it does. The browser keeps a scroll in whole pixels: held to `most`, it
 * is rounded down, never past it (2026-12-26: 0.2 px of an unread message went off the top).
 */
export function keepAt(el: Element, was: Place, most?: (box: HTMLElement) => number): void {
  const box = scrollerOf(el);
  const moved = box && box === was.list ? box.getBoundingClientRect().top - was.listTop : 0;
  const way = box ? el.getBoundingClientRect()[was.end ? 'bottom' : 'top'] - moved - was.top : 0;
  const cap = box && way > 0 && most ? most(box) : way;
  const drift = box && cap < way ? Math.floor(box.scrollTop + cap) - box.scrollTop : way;
  if (!box || Math.abs(drift) < 0.5) return;
  // The room a keeper made over the rows goes as it lets go, and at the very top of the list no scroll of its own gives that back.
  const edge = () => el.getBoundingClientRect()[was.end ? 'bottom' : 'top'], stood = edge();
  tellKeepers(box);
  markProgrammaticScroll(box);
  box.scrollTop += drift + edge() - stood;
}
