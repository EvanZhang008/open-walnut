/**
 * Old layer surfaces a WebKit session column keeps for rows that are off the view.
 *
 * WebKit (the Mac app's WKWebView, Safari) composites every code block and wide table of a reply
 * (a sticky header, a sideways scroller), and keeps the surfaces of those layers after the rows
 * leave the view: held by the app process, no longer by the GPU process, until the layers are torn
 * down. Taking the content of such rows out of the layout for one frame makes WebKit build their
 * layers again, which drops the old surfaces. Each row keeps its height while its content is out,
 * so nothing moves: not the rows on screen, not the scroll position, not the scrollbar; the rows
 * are more than OFFSCREEN_MARGIN_PX off the view, so the reader never sees them go.
 *
 * Three moments leave such surfaces, each measured in the Mac app's engine (graphics-leak rounds 4
 * and 6, two columns of 20 long replies at 1512x900):
 *   - replies streaming in: the rows that scroll away keep theirs (19 surfaces, 60 MB after 12
 *     replies; 0 to 3 with a pass after each reply);
 *   - the column's width changing (the window, the task panel, a column opening beside it): every
 *     code block off the view leaves one more, whether or not it is ever drawn again (six task
 *     panel toggles: 762 surfaces, 1.15 GB; 81, 149 MB after one pass over the rows off the view);
 *   - the rows first drawn: a column opened on a long session paints rows above the view as the
 *     render window steps up, and keeps their surfaces (4.1 GB of GPU surfaces for two columns;
 *     1.0 GB after one pass).
 * So a pass runs 1.5 s after a reply settles (rows above the view, each once, while the reader is
 * at the live end), 1.5 s after the rows are drawn, drawn again (the column moved, or shown again)
 * or change while nothing streams (rows off the view, above and below), and 0.4 s after the width
 * stops changing (every row off the view, above and below, wherever the reader is).
 * Rows go out in batches, each for one frame; a scroll while a batch is out puts it back at once.
 * While a press is being served (utils/press-served.ts) no batch goes out, and the reader's place
 * after one comes back is held by the next step, in its turn.
 * Cost, measured: 10 to 19 ms to measure and mark 16 rows, 6 to 19 ms to put them back.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isMacDesktopWebKit } from '@/utils/webkit-engine';
import { LAYER_RELEASE_ATTR as RELEASE_ATTR, noteLayerReleaseWrite, passageOut } from '@/utils/layer-release-mark';
import { isTimelineRow, selectionInside } from './timeline-rows';
import { KEPT_ATTR } from '@/utils/kept-element';
import { holdsWheelScrolled, watchWheelScrolls } from '@/utils/wheel-scrolled';
import { experimentalOn, useExperimental } from '@/hooks/useExperimental';
import { pressOrSwitchHeld, pressServing, whenPressServed } from '@/utils/press-served';
import { TEST_HOOKS } from '@/utils/test-hooks';

/** The row's own height while its content is out. */
const RELEASE_HEIGHT_VAR = '--layer-release-h';
/** After a reply settles, or the rows change: the absorption pass and the window's trim run first. */
const SETTLE_DELAY_MS = 1500;
/** After the width stops changing (a window drag resizes it many times). */
const RESIZE_QUIET_MS = 400;
/** A row this far off the view is never painted on screen. */
const OFFSCREEN_MARGIN_PX = 200;
/** The empty animation that starts each time a history enters the page's drawing (globals.css). */
export const DRAWN_ANIMATION = 'session-history-drawn';
/** What a box's passes are doing, for the browser specs (TEST_HOOKS builds only). */
export interface LayerReleaseState {
  /** A pass has rows to take out still, or out now. */
  running: boolean;
  /** A pass is planned: its timer is set, or it waits for a press to be served. */
  due: boolean;
  /** A 'drawn' pass is owed (it is asked again when the pass running ends, or at the next scroll). */
  owed: boolean;
}
const testStates = new WeakMap<HTMLElement, () => LayerReleaseState>();
/** What the passes of `box` are doing (TEST_HOOKS builds; null where none watch it: off Mac desktop WebKit). */
export function layerReleaseState(box: HTMLElement): LayerReleaseState | null {
  return testStates.get(box)?.() ?? null;
}
/**
 * The browser specs' handle (TEST_HOOKS builds only): the passes' delays, and for a box on Mac desktop
 * WebKit whether a pass runs, is planned or is owed (null elsewhere: no pass runs there). A spec waits
 * on this state, not on a silence window guessed from outside (tests/e2e/browser/fullscreen-reading-place.ts).
 */
if (TEST_HOOKS && typeof window !== 'undefined') {
  (window as unknown as { __walnutLayerRelease?: unknown }).__walnutLayerRelease = {
    settleMs: SETTLE_DELAY_MS,
    resizeMs: RESIZE_QUIET_MS,
    state: layerReleaseState,
  };
}
/** Rows one batch takes out together, for one frame. */
const MAX_ROWS_PER_PASS = 16;

export interface RowEdges { top: number; bottom: number; height: number }

/**
 * Which rows to release, given each row's edges and the view's top edge (all in the same
 * coordinates): rows with a box of their own, wholly above the view by more than the margin,
 * the nearest `limit` of them. A row with no box (display:contents, a zero-height card layer
 * whose cards sit on screen) is never one.
 */
export function rowsToRelease(rows: readonly RowEdges[], viewTop: number, limit: number = MAX_ROWS_PER_PASS): number[] {
  const above = viewTop - OFFSCREEN_MARGIN_PX;
  const picked: number[] = [];
  rows.forEach((r, i) => { if (r.height >= 1 && r.bottom < above) picked.push(i); });
  return picked.slice(-limit);
}

/** The rows with a box of their own wholly off the view, above or below, by more than the margin. */
export function rowsOffView(rows: readonly RowEdges[], view: { top: number; bottom: number }): number[] {
  const picked: number[] = [];
  rows.forEach((r, i) => {
    if (r.height >= 1 && (r.bottom < view.top - OFFSCREEN_MARGIN_PX || r.top > view.bottom + OFFSCREEN_MARGIN_PX)) picked.push(i);
  });
  return picked;
}

/**
 * A row left as it is: it holds the keyboard focus or the selection (taking its content out would
 * move the focus to the page or drop the selection), a rich HTML block (its frame reports its
 * height, and a frame taken out of the layout could report a wrong one), a whole thread card (its
 * parts measure themselves as in a Threads list, where nothing is taken out), or a box inside it the
 * reader scrolled by wheel (a tool's output, a long code block; watched only with the experiment
 * stable_chat_scrollers): WebKit keeps the scrolling node of such a box when its content goes out,
 * with its layers, for good (utils/wheel-scrolled.ts), so taking the row out would leave behind
 * the very surfaces this pass drops.
 */
export function keepsRowAsIs(row: HTMLElement): boolean {
  if (typeof document === 'undefined') return true;
  const active = document.activeElement;
  if (active && active !== document.body && row.contains(active)) return true;
  if (selectionInside(row)) return true;
  if (experimentalOn('stable_chat_scrollers') && holdsWheelScrolled(row)) return true;
  return !!row.querySelector('iframe, .thread-ref-card');
}

/**
 * The reader's place before rows go out, and how to put it back once they return (a row laid out
 * again can come back a few pixels off, a table gaining its scrollbar): the distance from the live
 * end while the reader follows it, else the top of the first row on screen. Never under a
 * selection, and only when it moved.
 *
 * The row's top is held in the box, never in the window: the box itself can move on the page
 * between the frame that takes the rows out and the one that puts them back, and only a move of
 * the row inside the box is the reader's. Held in the window, a pass that took its rows while Home
 * was away (moved far up off the window, utils/home-away.ts) and put them back after it showed
 * scrolled the box by that whole distance, to its end (2026-12-12, WebKit: row 361 at -1201 came
 * back as row 377 at -1259, the box's bottom).
 *
 * Only while the box keeps its size: a box that changed size since is the line anchor's
 * (useLineAnchor), which brings the rows back before it measures and keeps the line read, never
 * a row's top. Put back across the change, that row's top undid it: a row that rewrapped above the
 * line moved the line by the rewrap (2026-12-13, CI WebKit: 264 px, a window made narrower while a
 * batch was out).
 *
 * `wrote` hears what a hold scrolled the box by: no move of the reader, so the holds that tell a
 * reader's scroll by the box's place do not take it for one (2026-12-13, WebKit, the user's chat
 * copy: a hold's 24 px in the narrow column of the Files window read as the reader scrolling
 * there, the line kept for the width the chat left was let go, and the chat came back 653 px off).
 */
function holdPlace(box: HTMLElement, follows: boolean, wrote: (by: number) => void): () => void {
  const place = holdPlaceInSize(box, follows, wrote);
  const w = box.clientWidth;
  const h = box.clientHeight;
  return () => { if (box.clientWidth === w && box.clientHeight === h) place(); };
}

/** holdPlace's place while the box keeps its size. */
function holdPlaceInSize(box: HTMLElement, follows: boolean, wrote: (by: number) => void): () => void {
  if (follows) {
    const fromBottom = box.scrollHeight - box.scrollTop - box.clientHeight;
    return () => {
      if (selectionInside(box)) return;
      const target = box.scrollHeight - box.clientHeight - fromBottom;
      if (Math.abs(box.scrollTop - target) > 0.5) box.scrollTop = target;
    };
  }
  const viewTop = box.getBoundingClientRect().top;
  // A row with a box of its own (as the rows a pass takes), never a sticky part of the box drawn
  // above the rows (the thread map, the contents), which sits at the same place in the box however
  // the rows move, nor a row drawn with no box (display: contents), whose rect is all zeros wherever
  // the box is.
  const anchor = Array.from(box.children).find((el): el is HTMLElement => {
    if (!isTimelineRow(el)) return false;
    const r = el.getBoundingClientRect();
    return r.height >= 1 && r.bottom > viewTop;
  });
  if (!anchor) return () => {};
  const was = anchor.getBoundingClientRect().top - viewTop;
  return () => {
    if (selectionInside(box) || !box.contains(anchor)) return;
    const moved = anchor.getBoundingClientRect().top - box.getBoundingClientRect().top - was;
    if (Math.abs(moved) <= 0.5) return;
    const before = box.scrollTop;
    box.scrollTop += moved;
    wrote(box.scrollTop - before);
  };
}

export interface FrameClock { request(cb: () => void): number; cancel(id: number): void }
const browserFrames: FrameClock = {
  request: (cb) => requestAnimationFrame(cb),
  cancel: (id) => cancelAnimationFrame(id),
};
export interface ReleasePass { cancel(): void; readonly running: boolean }
/** The pass that has rows of a box out of the layout now: how it puts them back at once. */
const rowsOut = new WeakMap<HTMLElement, () => void>();
/**
 * Puts back, now, the rows a pass has out of `box`, and ends that pass as a scroll does (no scroll
 * written; the rows it never took are left for the next pass). For whoever is about to measure the
 * box's rows and scroll it: a row that is out keeps the height it went out with, whatever was drawn
 * into it since, and takes its real height a frame later, after the place was put back without it
 * (late-draw-hold.ts, 2026-12-12: hidden lines drawn into rows that were out moved the line read by
 * 64 and 128 px, one WebKit run in seven). A place a pass still owes (its rows came back while a
 * press was served) outlives this: such a caller measures from after the rows came back, so what the
 * owed hold puts back is not in its own.
 */
export function endLayerRelease(box: HTMLElement): void {
  rowsOut.get(box)?.();
}
/**
 * A passage's box for a move to it (a jump, a landing, a card opening): a row a pass has out reads
 * no rect, which read as a passage gone (the move landed on its row, or said the passage could not
 * be found), so the pass puts its rows back first. Null with no range.
 */
export function passageRectBack(box: HTMLElement, range: Range | null | undefined): DOMRect | null {
  if (!range) return null;
  if (passageOut(range)) endLayerRelease(box);
  return range.getBoundingClientRect();
}
/** A pass has rows of `box` out of the layout now. */
export function layerReleaseOut(box: HTMLElement): boolean {
  return rowsOut.has(box);
}
/** How a pass ended: `left` holds the rows it never took out (a scroll or cancel ended it early). */
export type PassEnd = (left: readonly HTMLElement[]) => void;

/**
 * Takes the content of `rows` out of the layout, `batch` rows at a time, one frame each (a batch due
 * while a press is being served waits for it), and puts it back, holding the reader's place (while
 * a press is being served, at the next step); `taken` hears each batch as it goes out. A row that came
 * within the margin of the view, or that the reader now holds (keepsRowAsIs), is left as it is.
 * A scroll while a batch is out (the reader, or a follow of the live end) puts it back at once
 * without touching the scroll, and ends the pass; so does cancel(). `ended` hears the rows it left.
 */
export function releaseRows(
  box: HTMLElement, rows: readonly HTMLElement[], follows: () => boolean,
  taken: (rows: readonly HTMLElement[]) => void = () => {},
  frames: FrameClock = browserFrames, batch: number = MAX_ROWS_PER_PASS,
  ended: PassEnd = () => {},
  wrote: (by: number) => void = () => {},
): ReleasePass {
  let held: HTMLElement[] = [];
  let next = 0;
  let frame = 0;
  let done = false;
  let restore: (() => void) | null = null;
  // The reader's place after a batch came back while a press was being served: held by the next
  // step, in its turn, unless anyone scrolled the box first.
  let placeOwed: (() => void) | null = null;
  // Puts the batch out back; what holds the reader's place since it went out. Only the frame it was
  // planned for, or the next step with no scroll since, holds it: after anyone else scrolled,
  // writing it would undo their scroll.
  const putBack = (): (() => void) | null => {
    if (held.length === 0) return null;
    const rowsBack = held;
    for (const row of held) {
      noteLayerReleaseWrite(row);
      row.removeAttribute(RELEASE_ATTR);
      row.style.removeProperty(RELEASE_HEIGHT_VAR);
    }
    held = [];
    rowsOut.delete(box);
    const place = restore;
    restore = null;
    // A kept box (experiment stable_chat_scrollers) whose rows left with their history is the next
    // session's now: its place is not this pass's to put back. Any other box is as before.
    return place && (() => { if (!box.hasAttribute(KEPT_ATTR) || rowsBack.some((row) => row.isConnected && box.contains(row))) place(); });
  };
  const finish = (holdingPlace: boolean) => {
    if (done) return;
    done = true;
    frames.cancel(frame);
    // The batch out now went out, so it counts as done; the rows after it were never taken.
    const left = rows.slice(next);
    // A place still owed: its batch is back already, so nothing is out.
    const place = putBack() ?? placeOwed;
    placeOwed = null;
    if (holdingPlace) place?.();
    box.removeEventListener('scroll', onScroll);
    ended(left);
  };
  function onScroll() { placeOwed = null; if (held.length > 0) finish(false); }
  // A step reads the rows' boxes to take a batch out, or to hold a place owed: one due while a press
  // is being served waits for it and runs in its turn (press-served.ts).
  const waitKey = {};
  const served = (then: () => void): boolean => {
    if (!pressServing()) return true;
    whenPressServed('layer release', waitKey, () => { if (!done) then(); });
    return false;
  };
  // A batch out comes back in its own frame, whatever holds: one kept out past a press stayed out as
  // the page pressed for showed (home-hidden-keeps-place.spec.ts, Home shown again). Holding the
  // reader's place reads every box, so while a press is being served the next step holds it.
  const back = () => {
    if (done) return;
    const place = putBack();
    if (place && pressServing()) placeOwed = place;
    else place?.();
    frame = frames.request(step);
  };
  const step = () => {
    if (done || !served(step)) return;
    // The place owed, then the next batch a frame later, as after `back`: the scroll event of the
    // place's write comes first, with no batch out for it to end.
    if (placeOwed) {
      const owed = placeOwed;
      placeOwed = null;
      owed();
      frame = frames.request(step);
      return;
    }
    const chunk = rows.slice(next, next + batch);
    next += chunk.length;
    if (chunk.length === 0) { finish(true); return; }
    // Read every edge first, then write: one layout for the batch.
    const view = box.getBoundingClientRect();
    const edges = chunk.map((row) => row.getBoundingClientRect());
    const offView = new Set(rowsOffView(edges, view));
    const out = chunk.filter((row, i) => offView.has(i) && row.isConnected && !keepsRowAsIs(row));
    if (out.length === 0) { frame = frames.request(step); return; }
    restore = holdPlace(box, follows(), wrote);
    for (const row of out) {
      noteLayerReleaseWrite(row);
      row.style.setProperty(RELEASE_HEIGHT_VAR, `${edges[chunk.indexOf(row)]!.height}px`);
    }
    for (const row of out) row.setAttribute(RELEASE_ATTR, '');
    held = out;
    rowsOut.set(box, () => finish(false));
    taken(out);
    // One frame drawn without their content takes their layers down; the next puts it back.
    frame = frames.request(() => { frame = frames.request(back); });
  };
  box.addEventListener('scroll', onScroll, { passive: true });
  step();
  // A cancel while a press or a switch holds (a reply starting, the history going in a switch's
  // commit) puts the rows back without holding the place: holding it reads every box (holdPlace).
  return { cancel: () => finish(!pressOrSwitchHeld()), get running() { return !done; } };
}

/** Which rows a pass takes: see the header. 'settled' takes each row once. */
type PassKind = 'settled' | 'drawn' | 'resized';

/**
 * On Mac desktop WebKit: release the rows off the view after a reply settles, after the rows
 * are drawn or change while nothing streams, and after the box's width changes (see the header). A
 * row released by a 'settled' pass is not taken again by one until the reader leaves the live end or
 * the width changes, so the pass after each reply never repeats the rows near the view.
 */
export function useReleaseOffscreenLayers(
  containerRef: RefObject<HTMLElement | null>,
  isStreaming: boolean,
  isAtBottom: RefObject<boolean>,
  /** A pass's hold scrolled the box by this much to keep the reader's row where it was (holdPlace). */
  onHeld?: (by: number) => void,
): void {
  const heldBy = useRef(onHeld);
  heldBy.current = onHeld;
  const wasStreaming = useRef(isStreaming);
  const streaming = useRef(isStreaming);
  streaming.current = isStreaming;
  const released = useRef(new WeakSet<HTMLElement>());
  /** The width changed since the last 'resized' pass: the next pass takes every row off the view. */
  const resized = useRef(false);
  const pass = useRef<ReleasePass | null>(null);
  const seenBox = useRef<HTMLElement | null>(null);
  /** The rows drawn again since the last 'drawn' pass (their content changed), or null for every row. */
  const redrawn = useRef<WeakSet<HTMLElement> | null>(null);
  /** A 'drawn' pass is owed: asked while hidden or while another pass ran, or one ended early. */
  const drawnOwed = useRef(false);
  /** Asks for a 'drawn' pass once the rows and the scroll are quiet (set by the watchers' effect). */
  const askDrawn = useRef<() => void>(() => {});
  // The history's box can be drawn anew while this hook stays (a session opened in a column): the
  // watchers follow the box itself, not the ref.
  const [shownBox, setShownBox] = useState<HTMLElement | null>(null);
  // Experiment stable_chat_scrollers: the boxes the reader scrolls by wheel are watched, and a pass
  // leaves the rows holding them in place (keepsRowAsIs). Off, nothing is watched: every row goes.
  const keepWheeled = useExperimental('stable_chat_scrollers');
  useLayoutEffect(() => {
    if (!isMacDesktopWebKit()) return; // nothing to watch elsewhere: no render of its own either
    if (keepWheeled) watchWheelScrolls();
    if (containerRef.current !== shownBox) setShownBox(containerRef.current);
  });
  const run = useRef<(kind: PassKind) => void>(() => {});
  /** One wait for a press per kind of pass asked. */
  const pressKeys = useRef<Record<PassKind, object>>({ settled: {}, drawn: {}, resized: {} });
  /** The kinds of pass waiting for a press to be served (the browser specs' state only). */
  const pressWaits = useRef(new Set<PassKind>());
  run.current = (asked) => {
    const box = containerRef.current;
    if (!box || !isMacDesktopWebKit()) return;
    // Hidden: nothing is drawn now; the rows' own changes wait for the window to show again.
    if (document.hidden) { if (asked === 'drawn') drawnOwed.current = true; return; }
    // Its plan reads every row's box: a press being served first (press-served.ts).
    // A reply that started meanwhile has the 'settled' pass after it, as when its timer is cleared.
    if (pressServing()) {
      pressWaits.current.add(asked);
      whenPressServed('layer release', pressKeys.current[asked], () => { pressWaits.current.delete(asked); if (!streaming.current) run.current(asked); });
      return;
    }
    const kind: PassKind = resized.current ? 'resized' : asked;
    // One pass at a time: a pass already running covers a 'settled' ask, a 'drawn' one runs after
    // it; a width change starts over, every row again.
    if (pass.current?.running && kind !== 'resized') { if (kind === 'drawn') drawnOwed.current = true; return; }
    if (kind === 'drawn') drawnOwed.current = false;
    if (kind === 'settled' && !isAtBottom.current) { released.current = new WeakSet(); return; }
    if (kind === 'resized') { resized.current = false; released.current = new WeakSet(); }
    // A 'drawn' pass takes the rows drawn again since the last one, released before or not: WebKit
    // painted their new content, off the view too.
    const fresh = kind === 'drawn' ? redrawn.current : null;
    if (kind === 'drawn') redrawn.current = new WeakSet();
    const rows = Array.from(box.children).filter((el): el is HTMLElement => isTimelineRow(el)
      && (kind !== 'settled' || !released.current.has(el)) && (!fresh || fresh.has(el)));
    const view = box.getBoundingClientRect();
    // Read every edge first: one layout to plan the pass.
    const edges = rows.map((row) => row.getBoundingClientRect());
    const picked = kind === 'settled' ? rowsToRelease(edges, view.top, Infinity) : rowsOffView(edges, view);
    if (picked.length === 0) return;
    // Above the view, the nearest rows first: a pass a scroll ends early has done the ones that matter most.
    const order = kind === 'settled' ? [...picked].reverse() : picked;
    const chosen = order.map((i) => rows[i]!);
    pass.current?.cancel();
    // A row counts as released once it really went out: a pass a scroll ended leaves the rest for the next.
    const set = released.current;
    // Rows a 'resized' or 'drawn' pass never reached are owed a 'drawn' pass once the reader stops
    // scrolling (a 'settled' pass leaves them unmarked, so its next one takes them). Each retry takes
    // only the rows left, so the passes after one width change are bounded.
    const ended: PassEnd = (left) => {
      if (kind !== 'settled' && left.length > 0) {
        const owed = redrawn.current;
        if (owed) for (const row of left) owed.add(row);
        drawnOwed.current = true;
      }
      if (drawnOwed.current) askDrawn.current();
    };
    pass.current = releaseRows(box, chosen, () => isAtBottom.current === true,
      (out) => { for (const row of out) set.add(row); }, undefined, undefined, ended, (by) => heldBy.current?.(by));
  };

  useEffect(() => {
    const box = shownBox;
    if (!box || !isMacDesktopWebKit()) return;
    const onScroll = () => {
      if (!isAtBottom.current) released.current = new WeakSet();
      // An owed pass waits until the reader stops scrolling.
      if (drawnOwed.current && !pass.current?.running) drawn();
    };
    box.addEventListener('scroll', onScroll, { passive: true });
    let resizeTimer = 0;
    let drawnTimer = 0;
    // The width only: a taller or shorter box (the composer growing) lays no row out again.
    let width = -1;
    const widthWatch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      const w = Math.round(entries[entries.length - 1]!.contentRect.width);
      if (width >= 0 && w !== width) {
        resized.current = true;
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => { resizeTimer = 0; if (!streaming.current) run.current('resized'); }, RESIZE_QUIET_MS);
      }
      width = w;
    });
    widthWatch?.observe(box);
    // Rows drawn, cut, replaced or drawn again while nothing streams: the first draw of a session, a
    // trim, a history read again on open (a reply streaming in has the 'settled' pass instead).
    const drawn = () => {
      if (streaming.current) return;
      window.clearTimeout(drawnTimer);
      drawnTimer = window.setTimeout(() => { drawnTimer = 0; if (!streaming.current) run.current('drawn'); }, SETTLE_DELAY_MS);
    };
    const drawnAll = () => { redrawn.current = null; drawn(); };
    askDrawn.current = drawn;
    const rowOf = (n: Node | null): HTMLElement | null => {
      while (n && n.parentNode !== box) n = n.parentNode;
      return n instanceof HTMLElement ? n : null;
    };
    const rowWatch = typeof MutationObserver === 'undefined' ? null : new MutationObserver((records) => {
      if (streaming.current) return;
      const rows = redrawn.current;
      if (rows) {
        for (const r of records) {
          if (r.target === box) r.addedNodes.forEach((n) => { if (n instanceof HTMLElement) rows.add(n); });
          else { const row = rowOf(r.target); if (row) rows.add(row); }
        }
      }
      drawn();
    });
    rowWatch?.observe(box, { childList: true, subtree: true });
    // The rows already drawn when a box first shows (this effect also runs on each stream change,
    // and a reply that settles has its own pass).
    if (seenBox.current !== box) { seenBox.current = box; drawnAll(); }
    // Drawn again with the same rows: its column moved among the others, or it was shown again.
    const onDrawnAgain = (e: AnimationEvent) => { if (e.target === box && e.animationName === DRAWN_ANIMATION) drawnAll(); };
    box.addEventListener('animationstart', onDrawnAgain);
    // A width change while the window was hidden runs once it shows again.
    const onShown = () => {
      if (document.hidden || streaming.current) return;
      if (resized.current) run.current('resized');
      else if (drawnOwed.current) drawn();
    };
    document.addEventListener('visibilitychange', onShown);
    if (TEST_HOOKS) {
      testStates.set(box, () => ({
        running: pass.current?.running === true,
        due: resizeTimer !== 0 || drawnTimer !== 0 || pressWaits.current.size > 0,
        owed: drawnOwed.current,
      }));
    }
    return () => {
      if (TEST_HOOKS) testStates.delete(box);
      box.removeEventListener('scroll', onScroll);
      widthWatch?.disconnect();
      rowWatch?.disconnect();
      box.removeEventListener('animationstart', onDrawnAgain);
      document.removeEventListener('visibilitychange', onShown);
      window.clearTimeout(resizeTimer);
      window.clearTimeout(drawnTimer);
      askDrawn.current = () => {};
    };
  }, [shownBox, isAtBottom, isStreaming]);

  // A reply starting: a pass still going would lay the history out on the stream's first frames.
  useEffect(() => { if (isStreaming) pass.current?.cancel(); }, [isStreaming]);

  useEffect(() => {
    const settled = wasStreaming.current && !isStreaming;
    wasStreaming.current = isStreaming;
    if (!settled || !isMacDesktopWebKit()) return;
    const timer = window.setTimeout(() => run.current('settled'), SETTLE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [isStreaming]);

  // A pass in flight when the history goes puts its rows back.
  useEffect(() => () => pass.current?.cancel(), []);
}
