/**
 * A row the reader opens while following the chat's end shows what it opened.
 *
 * Opening a fold at the end grows the transcript BELOW the view: nothing follows
 * that growth (the follower leaves a reader's own click alone, so a row opened
 * mid-read never moves the page), and with the composer lying over the box the
 * opened body stood under it. The reader clicked and saw nothing open
 * (2026-12-07: the last count of the engine's bookkeeping lines in a chat).
 *
 * So for that one case, a click while following the end, the box scrolls just
 * far enough for the opened row to stand in the room: its bottom edge in view,
 * its own line never above the room's top (a body taller than the room starts
 * at the top and reads on downward, as a `block: 'nearest'` jump would put it). Away from the end nothing moves: the body
 * opens under the line the reader clicked, as before.
 *
 * That a click opened something is read from the store every row disclosure keeps its state in
 * (row-disclosure.ts `rowsOpened`, given here as `opened`), never from how the control is marked up. It was read from the
 * button's `aria-expanded`, and what opened by any other control stayed under the composer
 * (2026-12-08: "Show diff (N lines)" in an Edit card, a button that is gone once it opened;
 * "Walnut added N" under a message, which opens notes beside its own line; a details block,
 * whose summary is no button; "Show" on a folded permission card, whose state is true while
 * it is shut). A new control that opens a row in place needs nothing here.
 */

import { chatRoom, type Edges } from '@/utils/chat-room';
import { READER_SCROLL_EVENT } from './phone-session-layer';

/** The least space kept under an opened row, where the box's own scroll padding keeps less. */
export const OPENED_ROW_UNDER_PX = 8;

/** How far down the box scrolls so an opened row stands in the room. 0: it already does. */
export function openedRowRevealBy(row: Edges, room: Edges): number {
  const under = row.bottom - room.bottom;
  if (under <= 0) return 0;
  return Math.max(0, Math.min(under, row.top - room.top));
}

/** A row that holds what its own line opens: a tool card, the plan card, a step row. */
const ROW = '.chat-tool-block, .session-plan-card, .tool-run-row';

/** What a click was on, read before anything opened. */
interface Clicked {
  control: Element;
  /** The row of its own the control stands in, if any. */
  row: Element | null;
  /** What the control stands in, innermost first, up to the chat box, and how tall each was. */
  around: { el: Element; height: number }[];
}

function clicked(control: Element, box: Element): Clicked {
  // A details block is the row of its own summary only: a line inside an open one opens in its own place.
  const row = control.matches('summary') ? control.closest('details') : control.closest(ROW);
  const around: Clicked['around'] = [];
  if (!row) for (let el = control.parentElement; el && el !== box; el = el.parentElement) around.push({ el, height: el.getBoundingClientRect().height });
  return { control, row, around };
}

/**
 * Where what the click opened stands now: the control's own row; else the innermost thing around
 * the control that grew, from the control's line down (what opened may stand beside that line,
 * and the line clicked is what must not leave the room; a control that is gone since: from that
 * thing's top). Null: nothing grew yet, or the row was drawn again as another element.
 */
function openedEdges(at: Clicked): Edges | null {
  if (at.row) return at.row.isConnected ? at.row.getBoundingClientRect() : null;
  for (const { el, height } of at.around) {
    if (!el.isConnected) continue;
    const now = el.getBoundingClientRect();
    if (now.height <= height + 0.5) continue;
    const line = at.control.isConnected ? at.control.getBoundingClientRect().top : now.top;
    return { top: Math.min(Math.max(line, now.top), now.bottom), bottom: now.bottom };
  }
  return null;
}

/**
 * Watches a transcript box for what the reader opens in a row (a click, or Enter
 * and Space on the control, which arrive as a click) and brings it into the room.
 * `following`: the reader is at the chat's end. It is asked at the click only,
 * before the row has grown: a row closed and opened again inside one frame gets
 * the scroll event of the close (the box clamped) after it has regrown, which
 * reads as the reader having left the end. The reader's own move away after the
 * click (a wheel up, a finger, a key, a press) ends what the click started; a
 * wheel still rolling down at the end (a trackpad's momentum) does not.
 * `nearEndPx`: how far from the end the box still counts as at it. `opened`: a
 * mark that changes when a disclosure of this chat's rows opens (row-disclosure.ts
 * `rowsOpened` of its session). `onReveal`: the box was scrolled by `by`. Returns
 * the cleanup.
 */
export function watchOpenedRows(el: HTMLElement, opts: { following: () => boolean; nearEndPx: number; opened: () => number; onReveal?: (by: number) => void }): () => void {
  let serial = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const onClick = (e: MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    // Any click may open a row (a card's second line is a plain span that toggles it): the
    // control when there is one, else what was clicked. What tells is the mark below.
    const control = target?.closest('button, summary, [role="button"]') ?? target;
    // A menu's button opens a layer over the page, not a row in it; a line that
    // is open already is being closed, or the click was for something on it.
    if (!control || !el.contains(control) || control.hasAttribute('aria-haspopup') || control.getAttribute('aria-expanded') === 'true') return;
    // A reader opens a line they can see. A click sent to a line outside the box
    // (a script's, a test's) opens it there and moves nothing, as the growth of
    // rows above the view never has.
    const line = control.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (line.bottom <= box.top || line.top >= box.bottom) return;
    if (!opts.following()) return;
    const mine = ++serial;
    const at = clicked(control, el);
    const before = opts.opened();
    const reveal = () => {
      if (mine !== serial) return;
      // The click opened something: the rows' store says so, or the control itself does (one
      // outside the rows' store that says it is open). Shut again since: nothing to show.
      const says = control.isConnected ? control.getAttribute('aria-expanded') : null;
      if (says === 'false' || (opts.opened() === before && says !== 'true')) return;
      const row = openedEdges(at);
      if (!row) return;
      const by = openedRowRevealBy(row, chatRoom(el, OPENED_ROW_UNDER_PX));
      if (by < 1) return;
      el.scrollTop += by;
      // A row taller than the room: its line is at the top and the end is far
      // below. The reader is reading it, not following: say so here, as their
      // own move, instead of leaving it to whether the scroll event of this
      // write passes the timeline's quiet window and its echo guard (which
      // would pull the view to the end, away from the line they opened).
      if (el.scrollHeight - el.scrollTop - el.clientHeight > opts.nearEndPx) {
        telling = true;
        try { el.dispatchEvent(new Event(READER_SCROLL_EVENT)); } finally { telling = false; }
      }
      opts.onReveal?.(by);
    };
    // This listener hears the click on its way down (capture), before any handler
    // of the app's, so the row opens after it: look once it has drawn, and twice
    // more for a body that lays out late (markdown, a diff). All inside the half
    // second in which a scroll still counts as the reader's own.
    for (const ms of [0, 120, 300]) {
      const t = setTimeout(() => { timers.delete(t); requestAnimationFrame(reveal); }, ms);
      timers.add(t);
    }
  };
  // Each of these comes before the click it may lead to, never after it.
  const end = () => { serial++; };
  // Someone moved the reader on purpose and told the box (the find bar going to its match, a
  // jump): the box is theirs, and what a click started before gives way, as a kept place's hold
  // does (useReadingPlace.ts). The store's mark is the whole chat's, so a row the find opens
  // within a click's looks read as that click's: its look then scrolled the box by everything
  // that grew around the line clicked and took the match the find had just shown out of view
  // (2026-12-18, session-find-whole-cases.ts "every kind of card", 1214 px). Not this watcher's
  // own tell above.
  let telling = false;
  const onMoved = () => { if (!telling) end(); };
  el.addEventListener(READER_SCROLL_EVENT, onMoved);
  const onWheel = (e: WheelEvent) => { if (e.deltaY < 0) end(); };
  const moves = ['touchmove', 'keydown', 'pointerdown'] as const;
  el.addEventListener('wheel', onWheel, { passive: true });
  for (const name of moves) el.addEventListener(name, end, { passive: true });
  // On the way down: the app's own click handler does not always sit higher up the page. With
  // something of the chat drawn through a portal into the box, React listens on the box too, and
  // a listener here on the way up ran after it: the line read as open already, a close, and
  // nothing was brought into view (2026-12-14, the user's chat with a thread's card over it:
  // the last hidden line opened 424 px under the composer and the chat stayed where it was).
  el.addEventListener('click', onClick, { passive: true, capture: true });
  return () => {
    serial++;
    el.removeEventListener('wheel', onWheel);
    for (const name of moves) el.removeEventListener(name, end);
    el.removeEventListener('click', onClick, { capture: true });
    el.removeEventListener(READER_SCROLL_EVENT, onMoved);
    timers.forEach(clearTimeout);
    timers.clear();
  };
}
