/**
 * Which scrolls the page itself makes, as against the person's own.
 *
 * Code that moves a scroll box (a locate, a scroll anchor, a fold keeping its row) calls
 * `markProgrammaticScroll(box)` right before it writes, and a listener that must tell the person's
 * scroll from those (a held locate lets go on the person's: locate-hold-in-view.ts) asks
 * `isProgrammaticScroll()` when the scroll event arrives. Scroll events come a frame after the write,
 * so a mark stays open for a short while; a smooth scroll sends events for its whole run and marks
 * its whole run. That answer is page-wide on purpose: it only has to tell "something of ours moved
 * this" from "nothing of ours did", so a scrollbar drag, keyboard scroll or assistive-tech scroll
 * reads as the person's.
 *
 * The mark names the box it scrolls. A scroll keeper (useScrollAnchor.ts) keeps on its next commit
 * after a scroll the page made, and a scroll of another box moves no row in its own: what it holds is
 * a row's place in its own box and its own box's offset. Counted page-wide, the home list's own
 * correction of its scroll made the keeper of every list drawn inside it (a pinned tier's) read its
 * scroll in the next commit, and that read laid the whole page out there (2026-12-19, a task:updated
 * push on Home: tests/e2e/browser/home-task-push-reads.ts). So a keeper counts the scrolls of its box
 * and of the boxes inside it (`programmaticScrollsIn`), which may move a row it holds in one of them.
 * A caller whose scroll may move several boxes (a scrollIntoView of a row moves every box around the
 * row) marks with the element they are all around, the row: the mark counts for each of them.
 */

/** An instant write: its scroll event comes next frame, later on a busy main thread. */
const INSTANT_MS = 250;

/** A smooth scroll: events for its whole run, which grows with the distance. */
export const SMOOTH_SCROLL_MS = 1000;

let openUntil = 0;
let marks = 0;
/** Per element, the scrolls made of it and of the boxes inside it. */
const within = new WeakMap<Element, number>();

/**
 * The page is about to move the scroll box `box` itself, or every box around `box` (a scrollIntoView
 * of it); `ms` is how long its scroll events may come.
 */
export function markProgrammaticScroll(box: Element, ms: number = INSTANT_MS): void {
  marks++;
  // Its own count and that of every element around it: no layout is read, only the tree.
  for (let at: Element | null = box; at; at = at.parentElement) within.set(at, (within.get(at) ?? 0) + 1);
  openUntil = Math.max(openUntil, performance.now() + ms);
}

/**
 * How many scrolls the page has made itself so far: the same count at two reads means none of ours
 * moved a box between them (useScrollAnchor enginePull: a move then was the engine's own).
 */
export function programmaticScrollCount(): number {
  return marks;
}

/**
 * How many scrolls the page has made itself so far of `box` or of a box inside it: the same count
 * at two reads means none of ours can have moved a row in `box` between them.
 */
export function programmaticScrollsIn(box: Element): number {
  return within.get(box) ?? 0;
}

/** A scroll event now follows a scroll the page made itself (false: the person's). */
export function isProgrammaticScroll(): boolean {
  return performance.now() < openUntil;
}
