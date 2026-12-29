/**
 * What a scroll box shows stays where it stands in the window as a notice comes or goes above the box
 * (threads_keys_below; the cards must not move when a notice appears: on 2026-12-23 "This session's process
 * is not running" came over the list and pushed every card 50 px down). The notice takes its room from the box's top, so the box
 * scrolls by as much, before the frame is painted. The box's own keeper (useScrollAnchor.ts) does it: it holds a row
 * by its place in the box, so it is told that place moved; with nothing held (the very top) the box scrolls here. Only a top that moved by what the height gave: a pane that moved or
 * was sized as a whole is no notice.
 *
 * A move of the box is paid once. The hold pays after layout (its observer), so a writer that places
 * the list by a row's place in the window inside the commit that moved the box (a layout effect: the
 * end of a search, threads-search-place.ts) would read the row before the hold has scrolled, and pay
 * for the same move itself. It has the hold pay first (payWindowShift: the observer's own step, run
 * now), then reads the row where it stands: what the hold paid is not paid again, and what the hold
 * could not pay (the list's keeper stood down for a close in motion) is left for the writer
 * (2026-12-24: the hits' head line left above the list as a search ended, the search put the list back
 * for it and the hold then scrolled it again, and the list stood 32 px lower after every search).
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

/** The hold of each box, as the step that pays for a move of it (useHeldInWindow registers its own; a test may give one). */
const holds = new WeakMap<Element, () => void>();

/** `box` is held from now on: `pay` scrolls it for a move of the box not paid yet. The return ends it. */
export function holdPays(box: Element, pay: () => void): () => void {
  holds.set(box, pay);
  return () => { if (holds.get(box) === pay) holds.delete(box); };
}

/**
 * The hold of `box` pays now for a move of the box it has not paid yet, as its observer would after
 * layout (which then finds nothing left to pay). Nothing holds the box in the window: nothing happens.
 */
export const payWindowShift = (box: Element): void => holds.get(box)?.();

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
    // The one step that pays for a move: run by the observer, and by whoever places the list before it runs.
    const pay = () => {
      const now = box.getBoundingClientRect(), by = on.current ? heldShift(was, now) : 0, back = hidden && now.height > 0;
      was = now;
      hidden = now.height === 0;
      if (back && Math.abs(box.scrollTop - place) >= 1) scrollTo(place);
      if (!by || holdInBox(box, { by })) return;
      tellKeeperOf(box);
      scrollTo(box.scrollTop + by);
    };
    const ro = new ResizeObserver(pay);
    const paid = holdPays(box, pay);
    box.addEventListener('scroll', onScroll, { passive: true });
    // Its border box: the room the list's keeper keeps in this box is a padding, written inside an observer's
    // delivery (useScrollAnchor.ts), and it changes the content box alone.
    ro.observe(box, { box: 'border-box' });
    held.current = { box, stop: () => { ro.disconnect(); box.removeEventListener('scroll', onScroll); paid(); } };
  });
  useEffect(() => () => { held.current?.stop(); held.current = null; }, []);
}
