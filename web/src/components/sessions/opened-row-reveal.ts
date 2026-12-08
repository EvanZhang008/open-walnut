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
 */

import { READER_SCROLL_EVENT } from './phone-session-layer';

/** The least space kept under an opened row, where the box's own scroll padding keeps less. */
export const OPENED_ROW_UNDER_PX = 8;

/** A top and a bottom edge, in viewport pixels. */
export interface Edges { top: number; bottom: number }

/** How far down the box scrolls so an opened row stands in the room. 0: it already does. */
export function openedRowRevealBy(row: Edges, room: Edges): number {
  const under = row.bottom - room.bottom;
  if (under <= 0) return 0;
  return Math.max(0, Math.min(under, row.top - room.top));
}

/**
 * The room the rows are read in: the box less what lies over it. The styles
 * already say what that is, as the box's scroll padding (chat-reading.css: clear
 * of the header the history scrolls under and of a strip floating below it;
 * session-scroll-glass.css: clear of the composer when the box runs on under
 * it), which is where a `block: 'nearest'` jump to a row stops too.
 */
export function chatRoom(el: HTMLElement): Edges {
  const box = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const px = (v: string) => parseFloat(v) || 0;
  return { top: box.top + px(cs.scrollPaddingTop), bottom: box.bottom - Math.max(px(cs.scrollPaddingBottom), OPENED_ROW_UNDER_PX) };
}

/** The row a disclosure button opens: its tool card, the plan card or the step row around it, else what holds the button. */
function rowOf(button: Element): Element | null {
  return button.closest('.chat-tool-block, .session-plan-card, .tool-run-row') ?? button.parentElement;
}

/**
 * Watches a transcript box for rows the reader opens (a click, or Enter and
 * Space on the row, which arrive as a click) and brings each into the room.
 * `following`: the reader is at the chat's end. It is asked at the click only,
 * before the row has grown: a row closed and opened again inside one frame gets
 * the scroll event of the close (the box clamped) after it has regrown, which
 * reads as the reader having left the end. The reader's own move away after the
 * click (a wheel up, a finger, a key, a press) ends what the click started; a
 * wheel still rolling down at the end (a trackpad's momentum) does not.
 * `nearEndPx`: how far from the end the box still counts as at it. `onReveal`:
 * the box was scrolled by `by`. Returns the cleanup.
 */
export function watchOpenedRows(el: HTMLElement, opts: { following: () => boolean; nearEndPx: number; onReveal?: (by: number) => void }): () => void {
  let serial = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const onClick = (e: MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const button = target?.closest('button[aria-expanded]');
    // A menu's button opens a layer over the page, not a row in it; a row that
    // is open already is being closed, or the click was for something on its line.
    if (!button || !el.contains(button) || button.hasAttribute('aria-haspopup') || button.getAttribute('aria-expanded') !== 'false') return;
    // A reader opens a line they can see. A click sent to a line outside the box
    // (a script's, a test's) opens it there and moves nothing, as the growth of
    // rows above the view never has.
    const line = button.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    if (line.bottom <= box.top || line.top >= box.bottom) return;
    if (!opts.following()) return;
    const mine = ++serial;
    const reveal = () => {
      if (mine !== serial || !button.isConnected || button.getAttribute('aria-expanded') !== 'true') return;
      const row = rowOf(button);
      if (!row) return;
      const by = openedRowRevealBy(row.getBoundingClientRect(), chatRoom(el));
      if (by < 1) return;
      el.scrollTop += by;
      // A row taller than the room: its line is at the top and the end is far
      // below. The reader is reading it, not following: say so here, as their
      // own move, instead of leaving it to whether the scroll event of this
      // write passes the timeline's quiet window and its echo guard (which
      // would pull the view to the end, away from the line they opened).
      if (el.scrollHeight - el.scrollTop - el.clientHeight > opts.nearEndPx) el.dispatchEvent(new Event(READER_SCROLL_EVENT));
      opts.onReveal?.(by);
    };
    // This listener runs before the app's own click handler (which sits higher
    // up the page), so the row opens after it: look once it has drawn, and twice
    // more for a body that lays out late (markdown, a diff). All inside the half
    // second in which a scroll still counts as the reader's own.
    for (const ms of [0, 120, 300]) {
      const t = setTimeout(() => { timers.delete(t); requestAnimationFrame(reveal); }, ms);
      timers.add(t);
    }
  };
  // Each of these comes before the click it may lead to, never after it.
  const end = () => { serial++; };
  const onWheel = (e: WheelEvent) => { if (e.deltaY < 0) end(); };
  const moves = ['touchmove', 'keydown', 'pointerdown'] as const;
  el.addEventListener('wheel', onWheel, { passive: true });
  for (const name of moves) el.addEventListener(name, end, { passive: true });
  el.addEventListener('click', onClick, { passive: true });
  return () => {
    serial++;
    el.removeEventListener('wheel', onWheel);
    for (const name of moves) el.removeEventListener(name, end);
    el.removeEventListener('click', onClick);
    timers.forEach(clearTimeout);
    timers.clear();
  };
}
