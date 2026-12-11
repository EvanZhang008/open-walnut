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
import { SCROLL_INPUT_EVENTS, SCROLL_JUMP_EVENT, stepJump, type JumpHold } from './scroll-anchor';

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
  return told;
}

/**
 * Tells every keeper of `el`'s box, as a jump does, that the list stands where he is owed from here:
 * each lets go of the place it read before and reads it again at its next keep. For a writer that puts
 * the list in place itself, and for a change of the box under the list that draws nothing of it (the
 * Threads view search's row coming or going: on Threads only the row takes over the view's top
 * padding). Without it the keeper's next keep, whatever starts it, pulls the list back to a place read
 * before that change (2026-12-11: Threads only after a search hit, every card 81 px up once the field
 * closed, the view's padding come back after the list's keeper had marked a card inside the open field).
 */
export function tellKeepers(el: Element): void {
  // The event of the element's own window: one made in another realm (a test's DOM, a frame) cannot be dispatched on it.
  const Ev = el.ownerDocument?.defaultView?.Event ?? Event;
  el.dispatchEvent(new Ev(SCROLL_JUMP_EVENT, { bubbles: true }));
}

/** The nearest box above `el` with a vertical range to scroll, or null. */
function scrollerOf(el: Element): HTMLElement | null {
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
  // The top of the box's view, and where a row's top stands once scrolled to (its scroll-padding).
  const top = box.getBoundingClientRect().top + (box.clientTop || 0);
  const edge = top + (parseFloat(getComputedStyle(box).scrollPaddingTop) || 0);
  const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
  const r = el.getBoundingClientRect();
  const block = how.block ?? 'start';
  if (block === 'nearest') return r.top - margin >= edge - 0.5 && r.bottom <= top + box.clientHeight + 0.5;
  if (block !== 'start') return false;
  const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + r.top - margin - edge));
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
 * the writer's first jump, both read the pointer's place from the same move. `stop` detaches.
 */
export function untilHisInput(end: () => void): { restart: () => void; stop: () => void } {
  let j: JumpHold<null> | null = { el: null, x: null, y: null };
  const stop = () => { for (const t of SCROLL_INPUT_EVENTS) window.removeEventListener(t, on, true); };
  const on = (e: Event) => {
    j = stepJump(j, jumpInput(e));
    if (!j) { stop(); end(); }
  };
  for (const t of SCROLL_INPUT_EVENTS) window.addEventListener(t, on, { capture: true, passive: true });
  return { restart: () => { if (j) j = { el: null, x: null, y: null }; }, stop };
}
