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
 * never by itself and never under his pointer. Written on the element before paint.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useLetGoOnInput } from './let-go-input';

export function useBarHeightHold(ref: RefObject<HTMLElement | null>, greyed: boolean): void {
  const [held, setHeld] = useState(false);
  const on = greyed || held;
  // The row's height as its last draw with no hold left it, and the floor of the stretch (0: none).
  const before = useRef(0);
  const floor = useRef(0);
  useLayoutEffect(() => {
    if (greyed && !held) setHeld(true);
    const el = ref.current;
    if (!el) return;
    if (!on) {
      floor.current = 0;
      if (el.style.minHeight) el.style.minHeight = '';
      before.current = el.offsetHeight;
      return;
    }
    el.style.minHeight = '';
    floor.current = Math.max(floor.current || before.current, el.offsetHeight);
    // A document with no layout (a unit test's) draws no height: nothing to keep.
    if (floor.current > 0) el.style.minHeight = `${floor.current}px`;
  });
  useLetGoOnInput(held && !greyed, () => setHeld(false));
}
