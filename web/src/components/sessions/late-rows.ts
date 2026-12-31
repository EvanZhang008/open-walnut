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

/** One who is told of a box's rows (`watchRows`). `fresh`: told once of the rows as they are, as a new observer would be. */
interface RowsWatch { changed: (entries: ResizeObserverEntry[]) => void; gone: boolean; fresh: boolean }

/** The watch of a box's rows that everyone of the box shares. */
interface BoxRows { watches: Set<RowsWatch>; end: () => void; rewatchBox: () => void; boxWas: string | null }

const boxRows = new WeakMap<HTMLElement, BoxRows>();

/**
 * Tells `changed` when a row of `box` comes or changes size, or the room the box keeps over and under its
 * rows does, and once of the rows as they are, at the next layout. `gone`: also when one only goes (a
 * commit's own hold hears of that by itself). Returns the end.
 *
 * Everyone watching one box shares one observer of each kind: the reader anchor watches its chat for as
 * long as it is drawn, and while it loads the hold of a kept place and the end pin watch it too. Three
 * observers of the same rows had the browser call three callbacks a frame, each with its own microtask
 * checkpoint, and observe every row that came three times (2026-12-30: some 90 calls more in each open
 * of a chat at its end).
 */
export function watchRows(box: HTMLElement, changed: (entries: ResizeObserverEntry[]) => void, gone = false): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const me: RowsWatch = { changed, gone, fresh: true };
  let shared = boxRows.get(box);
  if (shared) shared.rewatchBox();
  else boxRows.set(box, shared = watchBoxRows(box));
  shared.watches.add(me);
  const of = shared;
  return () => {
    if (!of.watches.delete(me) || of.watches.size > 0) return;
    of.end();
    if (boxRows.get(box) === of) boxRows.delete(box);
  };
}

/** The box's size as its observer tells it (none told: news), against which an entry for it alone is the box watched anew. */
const boxSize = (e: ResizeObserverEntry): string | null => (e.contentRect ? `${e.contentRect.width}x${e.contentRect.height}` : null);

function watchBoxRows(box: HTMLElement): BoxRows {
  const shared: BoxRows = { watches: new Set(), end: () => {}, rewatchBox: () => {}, boxWas: null };
  // The box watched anew is always told of, at the next layout: who joins hears of the rows as they are,
  // and who hears of rows that went hears of it.
  let rewatched = false;
  const rewatchBox = () => { rewatched = true; sizes.unobserve(box); sizes.observe(box); };
  const sizes = new ResizeObserver((entries) => {
    const all = entries ?? [];
    const own = all.find((e) => e.target === box);
    const size = own ? boxSize(own) : null;
    const boxNews = !!own && (size === null || size !== shared.boxWas);
    if (own) shared.boxWas = size;
    // The box told of because it was watched anew is news only to who asked for it: the others get what
    // else there is, as from an observer of their own (the reader anchor lets a telling of nothing but rows
    // the layer release has out go by).
    const others = rewatched && own && !boxNews ? all.filter((e) => e !== own) : all;
    rewatched = false;
    for (const w of [...shared.watches]) {
      // Ended by one told before it.
      if (!shared.watches.has(w)) continue;
      const news = w.gone || w.fresh ? all : others;
      w.fresh = false;
      if (news === all || news.length > 0) w.changed(news);
    }
  });
  const rows = typeof MutationObserver === 'undefined' ? null : new MutationObserver((records) => {
    let left = false;
    for (const r of records) {
      for (const n of r.removedNodes) if (n instanceof Element) { unwatch(n); left = true; }
      for (const n of r.addedNodes) if (n instanceof Element) watch(n);
    }
    // A row that went has no size to tell of.
    if (left && [...shared.watches].some((w) => w.gone)) rewatchBox();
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
  shared.rewatchBox = rewatchBox;
  shared.end = () => { sizes.disconnect(); rows?.disconnect(); };
  return shared;
}
