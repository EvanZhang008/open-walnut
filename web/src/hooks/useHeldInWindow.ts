/**
 * What a scroll box shows stays where it stands in the window as a notice comes or goes above the box
 * (threads_keys_below; 2026-12-23, "this page must be static": "This session's process is not running" came
 * over the list and pushed every card 50 px down). The notice takes its room from the box's top, so the box
 * scrolls by as much, before the frame is painted. The box's own keeper (useScrollAnchor.ts) does it: it holds a row
 * by its place in the box, so it is told that place moved; with nothing held (the very top) the box scrolls here. Only a top that moved by what the height gave: a pane that moved or
 * was sized as a whole is no notice.
 *
 * Hidden and shown again (an ancestor `display: none`, a pane kept alive), the box stands where it stood:
 * WebKit, the Mac app's engine, brings a scroller that holds a CSS size container back at its top, and a list
 * of cards holds several (tests/web/scroller-size-container.test.ts). Always on.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { holdInBox, tellKeeperOf } from './scroll-jump';

/** How far the box scrolls for its new place: what its top moved, when its end stayed. 0: leave it. Pure. */
export function heldShift(was: { top: number; height: number; width: number }, now: { top: number; height: number; width: number }): number {
  const moved = now.top - was.top;
  const endStayed = Math.abs(moved + now.height - was.height) < 1;
  return was.height > 0 && now.height > 0 && was.width === now.width && endStayed && Math.abs(moved) >= 0.5 ? moved : 0;
}

export function useHeldInWindow(boxRef: RefObject<HTMLElement | null>, notices: boolean): void {
  const on = useRef(notices);
  on.current = notices;
  const held = useRef<{ box: HTMLElement; stop: () => void } | null>(null);
  // The box may be another one after any commit (useThreadsHold.ts boxRef).
  useEffect(() => {
    const box = boxRef.current;
    if (held.current?.box === box) return;
    held.current?.stop();
    held.current = null;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const scrollTo = (top: number) => { markProgrammaticScroll(box); box.scrollTop = top; };
    let was = box.getBoundingClientRect(), place = box.scrollTop, hidden = was.height === 0;
    // The engine's own scroll as it shows the box again is no place of his: read only while it is known shown.
    const onScroll = () => { if (!hidden) place = box.scrollTop; };
    const ro = new ResizeObserver(() => {
      const now = box.getBoundingClientRect(), by = on.current ? heldShift(was, now) : 0, back = hidden && now.height > 0;
      was = now;
      hidden = now.height === 0;
      if (back && Math.abs(box.scrollTop - place) >= 1) scrollTo(place);
      if (!by || holdInBox(box, { by })) return;
      tellKeeperOf(box);
      scrollTo(box.scrollTop + by);
    });
    box.addEventListener('scroll', onScroll, { passive: true });
    // Its border box: the room the list's keeper keeps in this box is a padding, written inside an observer's
    // delivery (useScrollAnchor.ts), and it changes the content box alone.
    ro.observe(box, { box: 'border-box' });
    held.current = { box, stop: () => { ro.disconnect(); box.removeEventListener('scroll', onScroll); } };
  });
  useEffect(() => () => { held.current?.stop(); held.current = null; }, []);
}
