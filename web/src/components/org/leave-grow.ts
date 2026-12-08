/**
 * While a close holds the box, its scroll keeper stands down (SCROLL_HELD_ATTR, holdBox), so a card
 * above what he reads that changes its height (a live card streaming words) would move what he reads.
 * 2026-12-08, thread-close-keeps-copies (j): a card above grew 100 px while a copy faded, and the card
 * under his pointer went down 106 px. Until the one fade (2026-12-07) the copy's 3 s hold came before
 * the close held the box, and the keeper took such a change; now the close holds the box from the press.
 * So the close takes it by the scroll, as the keeper does at rest, and every copy placed in the box
 * keeps where it is drawn (writeScroll). Only a height a card's own content changed counts: the close
 * moves cards by transforms and its copies are out of the flow; a card holding a copy (an answer
 * leaving it) or one it hides or shows (0 px on either side) changes by the close's own doing, and so
 * does a keeper's part of a pixel (under MIN_PX).
 */
import { CARD_ROWS, LEAVING_ATTR, readAt } from './leave-motion-parts';
import { writeScroll } from './leave-scroll';

/** A change of a card's height under this is the close's own (a keeper's part of a pixel), never his content's. */
const MIN_PX = 1;

export interface HeightChange { el: Element; was: number; now: number }

/**
 * What the scroll takes so `ref` keeps its place: the height changes of the cards before it, each
 * counted once (a card inside a changed card is in its height), none with no `ref`. Pure.
 */
export function growthAbove(changes: readonly HeightChange[], ref: Element | null): number {
  if (!ref) return 0;
  let by = 0;
  for (const c of changes) {
    if (c.was <= 0 || c.now <= 0 || Math.abs(c.now - c.was) < MIN_PX) continue;
    if (c.el === ref || c.el.contains(ref) || ref.contains(c.el)) continue;
    if (changes.some((o) => o !== c && o.el.contains(c.el))) continue;
    if (c.el.compareDocumentPosition(ref) & Node.DOCUMENT_POSITION_FOLLOWING) by += c.now - c.was;
  }
  return by;
}

/**
 * The card he reads in `root`: the one under his resting pointer or holding a focus he reads by
 * (readAt); else, scrolled away from the top, the first card whose top is in the box's view; else
 * none (at the very top he looks at the start of the list, and nothing is held there).
 */
export function cardRead(root: HTMLElement, box: HTMLElement, cards: readonly HTMLElement[]): Element | null {
  const at = readAt(root)?.closest(CARD_ROWS);
  if (at && !at.closest(`[${LEAVING_ATTR}]`)) return at;
  if (box.scrollTop <= 0) return null;
  const top = box.getBoundingClientRect().top;
  return cards.find((c) => c.getBoundingClientRect().top >= top) ?? null;
}

/**
 * While the close holds `box`: the cards of `root` (`cards()`) watched, a change of one above the card
 * he reads taken by the scroll. That card is read as the watch starts and again only once he moves the
 * pointer: a still pointer over a list that just changed rests on another card, not the one he read
 * (the scroll keeper's rule too: useScrollAnchor). The stop.
 */
export function keepPlaceAgainstGrowth(box: HTMLElement, root: HTMLElement, cards: () => HTMLElement[]): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const heights = new Map<Element, number>();
  let read: Element | null = cardRead(root, box, cards());
  let moved = false;
  const onMove = () => { moved = true; };
  const ro = new ResizeObserver((entries) => {
    const changes: HeightChange[] = [];
    for (const e of entries) {
      const now = e.borderBoxSize?.[0]?.blockSize ?? e.target.getBoundingClientRect().height;
      const was = heights.get(e.target);
      heights.set(e.target, now);
      if (was !== undefined && !e.target.querySelector(`[${LEAVING_ATTR}]`)) changes.push({ el: e.target, was, now });
    }
    if (!changes.length) return;
    if (moved || !read?.isConnected || read.closest(`[${LEAVING_ATTR}]`)) { read = cardRead(root, box, cards()); moved = false; }
    const by = growthAbove(changes, read);
    if (Math.abs(by) >= 0.5) writeScroll(box, box.scrollTop + by);
  });
  // Each card's first callback only records its height.
  for (const c of cards()) ro.observe(c);
  document.addEventListener('pointermove', onMove, { capture: true, passive: true });
  return () => { ro.disconnect(); document.removeEventListener('pointermove', onMove, true); };
}
