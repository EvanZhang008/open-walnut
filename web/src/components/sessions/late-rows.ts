/**
 * The one watch of a chat's rows as they change after they were drawn, for what keeps the reader still:
 * the reader anchor (reader-anchor.ts), and while the chat loads the hold of a kept place
 * (useReadingPlace.ts) and of its end (load-bottom-pin.ts). It is told after the frame's layout and
 * before its paint: a frame callback alone puts the box back one frame after the change was painted, and
 * a read at the end of each commit laid the page out for it (3 to 9 ms a commit, 2026-12-30).
 */

/** A page that drew no frame for this long (a hidden tab, one long task) showed the reader nothing: that
 *  time is none of a hold's. A hidden tab loads no picture and draws no row on its way in, so all of it
 *  came once the page was shown and the hold was over (2026-12-30: 246 px off, for good). */
export const NO_FRAME_MS = 1_000;

/**
 * The class of a live row's wrapper (SessionChatHistory.tsx), which draws no box of its own
 * (globals.css: `display: contents`): the rows in it are watched, not it. Told by its class, never
 * by its style: a row added under the chat is looked at right after the commit that added it, and
 * asking its style there has the browser work out the style of all that commit changed, before the
 * frame does (2026-12-14, WebKit: a forced layout in a page switch for each row added).
 * tests/web/live-row-wrapper.test.ts holds this name, the chat's wrapper and the stylesheet's rule
 * for it to one source.
 */
export const LIVE_ROW_CLASS = 'session-live-row';

/**
 * Tells `changed` when a row of `box` comes or changes size, or the room the box keeps over and under its
 * rows does. `gone`: also when one only goes (a commit's own hold hears of that by itself). Returns the end.
 */
export function watchRows(box: HTMLElement, changed: (entries: ResizeObserverEntry[]) => void, gone = false): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const sizes = new ResizeObserver(changed);
  const rows = typeof MutationObserver === 'undefined' ? null : new MutationObserver((records) => {
    let left = false;
    for (const r of records) {
      for (const n of r.removedNodes) if (n instanceof Element) { unwatch(n); left = true; }
      for (const n of r.addedNodes) if (n instanceof Element) watch(n);
    }
    // A row that went has no size to tell of: the box watched anew is always told of.
    if (gone && left) { sizes.unobserve(box); sizes.observe(box); }
  });
  /** Watch a row's size; a live row's wrapper, with no box of its own, is watched by its children,
   *  those it has and those it gets. */
  const watch = (el: Element) => {
    if (el.classList.contains(LIVE_ROW_CLASS)) {
      rows?.observe(el, { childList: true });
      for (const child of el.children) watch(child);
    } else {
      // Its border box: a row whose own padding changes moves what is under it, with no content box
      // changed (2026-12-28: 240 px, tests/e2e/browser/chat-still-while-reading.spec.ts).
      sizes.observe(el, { box: 'border-box' });
    }
  };
  /** A row that left the chat is let go of, with what a wrapper was watched by: an observer keeps its targets. */
  const unwatch = (el: Element) => {
    if (el.classList.contains(LIVE_ROW_CLASS)) for (const child of el.children) unwatch(child);
    else sizes.unobserve(el);
  };
  rows?.observe(box, { childList: true });
  for (const row of box.children) watch(row);
  // The box's own room: what lies over its top (the header, the strip under it: its padding)
  // gets taller when a thread's card loads, and every row moves down with no row changing size
  // (this can come well after the first draw, as after a reload).
  sizes.observe(box);
  return () => { sizes.disconnect(); rows?.disconnect(); };
}
