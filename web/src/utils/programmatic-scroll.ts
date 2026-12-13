/**
 * Which scrolls the page itself makes, as against the person's own.
 *
 * Code that moves a scroll box (a locate, a scroll anchor, a fold keeping its row) calls
 * `markProgrammaticScroll()` right before it writes, and a listener that must tell the person's
 * scroll from those (a held locate lets go on the person's: locate-hold-in-view.ts) asks
 * `isProgrammaticScroll()` when the scroll event arrives. Scroll events come a frame after the write,
 * so a mark stays open for a short while; a smooth scroll sends events for its whole run and marks
 * its whole run. Page-wide on purpose: it only has to tell "something of ours moved this" from
 * "nothing of ours did", so a scrollbar drag, keyboard scroll or assistive-tech scroll reads as the
 * person's.
 */

/** An instant write: its scroll event comes next frame, later on a busy main thread. */
const INSTANT_MS = 250;

/** A smooth scroll: events for its whole run, which grows with the distance. */
export const SMOOTH_SCROLL_MS = 1000;

let openUntil = 0;
let marks = 0;

/** The page is about to move a scroll box itself; `ms` is how long its scroll events may come. */
export function markProgrammaticScroll(ms: number = INSTANT_MS): void {
  marks++;
  openUntil = Math.max(openUntil, performance.now() + ms);
}

/**
 * How many scrolls the page has made itself so far: the same count at two reads means none of ours
 * moved a box between them (useScrollAnchor enginePull: a move then was the engine's own).
 */
export function programmaticScrollCount(): number {
  return marks;
}

/** A scroll event now follows a scroll the page made itself (false: the person's). */
export function isProgrammaticScroll(): boolean {
  return performance.now() < openUntil;
}
