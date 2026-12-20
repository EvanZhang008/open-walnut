/**
 * When the Threads sweep brings its card back into view (useThreadSweep.ts look), found out of it.
 *
 * The pull-back is for the list moving the card with no scroll of his: cards drawn or resized above it
 * as the list fills (seen in Linux WebKit beside a chat), or the list's own keeper writing the scroll
 * to hold its rows (useScrollAnchor.ts, which marks each write: utils/programmatic-scroll.ts). Any
 * other scroll of the card's box since the card was last on screen is his, whatever made it (a script,
 * a click's own scroll into view, find in page, a scrollbar drag, an assistive scroll, the engine
 * clamping a list that got shorter): the card stays where that scroll left it. 2026-12-20, QA: a scroll
 * to a box deep in the list that was no wheel or key of his, and the pull-back, fought, the list
 * jumping between them for seconds and ending 2569 px from where he pressed.
 */
import { programmaticScrollsIn } from '@/utils/programmatic-scroll';

/** The card's box as last read: its scroll and the page's own scrolls of it so far. */
export interface BoxSeen {
  top: number;
  marks: number;
}

/**
 * Whether the card found out of view is brought back: never seen on screen yet (the landing's jump
 * still brings it), the box where it stood then (only the layout moved the card), or moved only by
 * scrolls the page marked as its own since. Pure.
 */
export function sweepPullsBack(seen: BoxSeen | null, now: BoxSeen): boolean {
  if (!seen) return true;
  if (Math.abs(now.top - seen.top) <= 1) return true;
  return now.marks !== seen.marks;
}

/**
 * The box that scrolls the card: the nearest one above it styled to scroll, whether or not it has a
 * range yet (a list still filling has none, and a box picked by its range then is the wrong one once
 * it fills), else the page's own. Read once per card the sweep holds.
 */
export function sweepBoxOf(el: Element): Element {
  const win = el.ownerDocument.defaultView ?? window;
  for (let n = el.parentElement; n; n = n.parentElement) {
    if (/auto|scroll/.test(win.getComputedStyle(n).overflowY)) return n;
  }
  return el.ownerDocument.scrollingElement ?? el.ownerDocument.documentElement;
}

/** The box as it is now. */
export const boxSeen = (box: Element): BoxSeen => ({ top: box.scrollTop, marks: programmaticScrollsIn(box) });
