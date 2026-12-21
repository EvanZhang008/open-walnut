/**
 * The bar row of a list that greys keeps its height while his presses stand (ThreadListBar.tsx). What
 * the sweep says under its count changes with his press: 2026-12-20, a short list at 1440 x 1000, "2
 * older cards not marked" took a third line and "1 older card not marked" did not, so the row went 95 to
 * 72 px after his Acknowledge and, in a list that cannot scroll, every card under it moved 23 px up
 * (tests/e2e/browser/thread-clear-all-top.spec.ts, the short list). His rule: a card he acknowledged
 * greys in place and nothing jumps.
 *
 * From the first greyed card of a stretch the row draws no shorter than the tallest it stood since just
 * before it; that floor goes at his next input in a Threads list once nothing is greyed any more
 * (let-go-input.ts: the end of a press, a key, the wheel), so what is below moves at his own action,
 * never by itself and never under his pointer. Written on the element before paint. A row whose width
 * changes (his window or pane resized) drops its floor and takes none until his next press changes what
 * is greyed: its lines are laid out anew, the move is his resize's, and a floor from another width (or
 * from a frame of the row settling at the new one) would hold a height the row no longer has (2026-12-20,
 * thread-list-bar-short-pane.spec.ts: after a Clear all at 900 px the 1256 px row stayed stacked-tall
 * and was no longer kept at the top; at 359 px it held 224 px where the stacked row settles at 192).
 *
 * One bar per list: OrgThreads keys it by the list's node, so another node's bar starts with no floor.
 * With no hold the row's height is read only when the row is laid out anew (a ResizeObserver), never at
 * every draw.
 */
import { useLayoutEffect, useReducer, useRef, useState, type RefObject } from 'react';
import { useLetGoOnInput } from './let-go-input';

// The row's size to the fraction (offsetHeight rounds: a floor of 95 under a row of 94.6 px grew it, and
// the list's scroll moved 1 px at his Acknowledge, thread-clear-all-top-boxes.spec.ts).
const sizeOf = (el: HTMLElement): { w: number; h: number } => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height }; };

/** `greyed`: how many cards of the list are greyed now (its Clear all's count; 0: none). */
export function useBarHeightHold(ref: RefObject<HTMLElement | null>, greyed: number): void {
  const [held, setHeld] = useState(false);
  // A draw asked for by the observer: it writes nothing itself (resize-observer-writes-ratchet.test.ts).
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const on = greyed > 0 || held;
  // The row's height as it was last laid out with no floor, and the floor of the stretch with the
  // width it was taken at (h 0: none).
  const before = useRef(0);
  const floor = useRef({ h: 0, w: 0 });
  // The greyed count his resize came at: no floor until a press changes it (null: none).
  const resizedAt = useRef<number | null>(null);
  const greyedNow = useRef(greyed);
  // The row the observer watches (the row is not drawn at times: ThreadListBar's 'none').
  const watched = useRef<{ el: HTMLElement; ro: ResizeObserver } | null>(null);
  useLayoutEffect(() => {
    greyedNow.current = greyed;
    if (greyed > 0 && !held) setHeld(true);
    const el = ref.current;
    if (watched.current?.el !== el) {
      watched.current?.ro.disconnect();
      watched.current = null;
      if (el && !el.style.minHeight) before.current = sizeOf(el).h;
      if (el && typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => {
          const now = sizeOf(el);
          // Another width: the floor goes at the next draw, and with nothing greyed the hold too.
          if (floor.current.h > 0 && Math.abs(now.w - floor.current.w) > 0.5) {
            floor.current = { h: 0, w: 0 };
            resizedAt.current = greyedNow.current;
            if (greyedNow.current === 0) setHeld(false);
            redraw();
            return;
          }
          if (!el.style.minHeight) before.current = now.h;
        });
        ro.observe(el);
        watched.current = { el, ro };
      }
    }
    if (resizedAt.current !== null && resizedAt.current !== greyed) resizedAt.current = null;
    if (!on || resizedAt.current !== null) {
      floor.current = { h: 0, w: 0 };
      if (!on) resizedAt.current = null;
      // The hold ends: the row as it stands now is the next stretch's base (it may have grown past its
      // floor meanwhile, and taking the floor off then resizes nothing for the observer to see).
      if (el?.style.minHeight) { el.style.minHeight = ''; before.current = sizeOf(el).h; }
      return;
    }
    if (!el) return;
    el.style.minHeight = '';
    const now = sizeOf(el);
    const h = Math.max(floor.current.h || before.current, now.h);
    floor.current = { h, w: floor.current.h ? floor.current.w : now.w };
    // A document with no layout draws no height: nothing to keep.
    if (h > 0) el.style.minHeight = `${h}px`;
  });
  useLayoutEffect(() => () => { watched.current?.ro.disconnect(); watched.current = null; }, []);
  useLetGoOnInput(held && greyed === 0, () => setHeld(false));
}
