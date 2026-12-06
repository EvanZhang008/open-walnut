/**
 * The close motion's own scroll writes, in one place (leave-motion-run.ts closeUp, dropHolds). A copy
 * placed out of the flow (PLACED_ATTR) is drawn inside the box it scrolls with: every write here moves
 * each such copy of that box back by what the scroll moved, so every copy keeps where it is drawn
 * (2026-12-06 review: a second close's write dragged the first close's fading copy 479 px). A copy
 * on a surface, or in another box, is not touched.
 */
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { scrollBoxOf } from '@/utils/open-at-newest';

/** A copy placed out of the flow at its own spot, where it fades (closeUp). */
export const PLACED_ATTR = 'data-copy-placed';

/** The box's scroll at `to`; every copy placed in it moved by what the scroll moved since `from`, so it stays where it is drawn. */
export function writeScroll(b: HTMLElement, to: number, from = b.scrollTop): void {
  if (Math.abs(b.scrollTop - to) >= 0.5) { markProgrammaticScroll(); b.scrollTop = to; }
  const moved = b.scrollTop - from;
  if (Math.abs(moved) < 0.01) return;
  for (const c of Array.from(b.querySelectorAll<HTMLElement>(`[${PLACED_ATTR}]`))) {
    if (scrollBoxOf(c) === b) c.style.top = `${parseFloat(c.style.top) + moved}px`;
  }
}

/**
 * What a kept close left of a pixel (its keeper's part of a pixel, dropped at its end, moves the rows
 * up by it) is taken back by the scroll, in whole pixels, the rest carried to the next kept close in
 * the box: each ends within half a pixel, and ten in a row add nothing (2026-12-06 review: 0.94 px
 * a close, adding up). His own scroll, or a close that let the rows glide, starts it afresh.
 */
const drift = new WeakMap<HTMLElement, number>();
export function takeFraction(b: HTMLElement, part: number): void {
  const d = (drift.get(b) ?? 0) + part;
  const st = b.scrollTop;
  const k = Math.round(d);
  if (k !== 0 && st - k >= 0) writeScroll(b, st - k);
  drift.set(b, d - (st - b.scrollTop));
}
export const forgetDrift = (b: HTMLElement): void => { drift.delete(b); };
