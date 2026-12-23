/**
 * What a scroll box shows stays where it stands in the window as a notice comes or goes above the box
 * (threads_keys_below; 2026-12-23, "this page must be static": "This session's process is not running" came
 * over the list and pushed every card 50 px down). The notice takes its room from the box's top, so the box
 * scrolls by as much, before the frame is painted. The box's own keeper (useScrollAnchor.ts) holds a row by its
 * place in the box, which did not change. Only a top that moved by what the height gave: a pane that moved or
 * was sized as a whole is no notice.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { shiftBy } from './scroll-jump';

/** How far the box scrolls for its new place: what its top moved, when its end stayed. 0: leave it. Pure. */
export function heldShift(was: { top: number; height: number; width: number }, now: { top: number; height: number; width: number }): number {
  const moved = now.top - was.top;
  const endStayed = Math.abs(moved + now.height - was.height) < 1;
  return was.height > 0 && now.height > 0 && was.width === now.width && endStayed && Math.abs(moved) >= 0.5 ? moved : 0;
}

export function useHeldInWindow(boxRef: RefObject<HTMLElement | null>, on: boolean): void {
  const held = useRef<{ box: HTMLElement; stop: () => void } | null>(null);
  // The box may be another one after any commit (useThreadsHold.ts boxRef).
  useEffect(() => {
    const box = on ? boxRef.current : null;
    if (held.current?.box === box) return;
    held.current?.stop();
    held.current = null;
    if (!box || typeof ResizeObserver === 'undefined') return;
    let was = box.getBoundingClientRect();
    const ro = new ResizeObserver(() => {
      const now = box.getBoundingClientRect(), by = heldShift(was, now);
      was = now;
      if (by) shiftBy(box, by);
    });
    ro.observe(box);
    held.current = { box, stop: () => ro.disconnect() };
  });
  useEffect(() => () => { held.current?.stop(); held.current = null; }, []);
}
