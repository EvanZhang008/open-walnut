/**
 * The close motion's own scroll writes, in one place (leave-motion-run.ts closeUp, dropHolds). A copy
 * placed out of the flow (PLACED_ATTR) is drawn inside the box it scrolls with: every write here moves
 * each such copy of that box back by what the scroll moved, so every copy keeps where it is drawn
 * (2026-12-06 review: a second close's write dragged the first close's fading copy 479 px). A copy
 * on a surface, or in another box, is not touched. And the scroll keeper's release waits in a box
 * while a copy holds in it (stayBox, SCROLL_STAY_ATTR), never for good (healStay).
 */
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { SCROLL_REPICK_EVENT, SCROLL_STAY_ATTR, shrunkCopyTop } from '@/hooks/scroll-anchor';
import { COPY_ROWS } from './leave-motion-parts';

/** A copy placed out of the flow at its own spot, where it fades (closeUp). */
export const PLACED_ATTR = 'data-copy-placed';

/** The box's scroll at `to`; every copy placed in it moved by what the scroll moved since `from`, so it stays where it is drawn. */
export function writeScroll(b: HTMLElement, to: number, from = b.scrollTop): void {
  if (Math.abs(b.scrollTop - to) >= 0.5) { markProgrammaticScroll(b); b.scrollTop = to; }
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

/** A leave's release waits in a box while any copy holds in it (SCROLL_STAY_ATTR, counted): the box, or null. */
const stays = new WeakMap<HTMLElement, number>();
export function stayBox(box: HTMLElement | null): HTMLElement | null {
  if (!box) return null;
  const n = stays.get(box) ?? 0;
  if (n === 0) box.setAttribute(SCROLL_STAY_ATTR, '');
  stays.set(box, n + 1);
  return box;
}
export function unstayBox(box: HTMLElement): void {
  const n = stays.get(box) ?? 0;
  if (n === 0) return;
  if (n > 1) { stays.set(box, n - 1); return; }
  letStayGo(box);
}
/** No copy left in the box: a count an end never took back goes too, so the release never waits for good. */
export function healStay(box: HTMLElement | null): void {
  if (box && stays.has(box) && !box.querySelector(COPY_ROWS)) letStayGo(box);
}
/**
 * The count gone, the mark goes a frame on and the release runs: a copy handed to the next list
 * (leave-motion.ts handoff, then take) is counted again by then, so no release runs in between.
 */
function letStayGo(box: HTMLElement): void {
  stays.delete(box);
  requestAnimationFrame(() => {
    if (stays.has(box)) return;
    box.removeAttribute(SCROLL_STAY_ATTR);
    box.dispatchEvent(new Event(SCROLL_REPICK_EVENT));
  });
}

/** Where a card stood as its stay began: the box that scrolls it, its top in that box's view (px) and its height. */
export interface LineFrom { box: HTMLElement; top: number; height: number }

/**
 * From `b` up, the first box that scrolls now: a box that scrollBoxOf names may hold all it has and never
 * scroll (the retired request view's .org-requests in the side panel's body clipped sideways with overflow-x
 * hidden until 2026-12-17, which made its overflow-y auto; it clips now, and is no scroll box).
 */
function scrollingBox(b: HTMLElement): HTMLElement {
  for (let p: HTMLElement | null = b; p; p = scrollBoxOf(p)) if (p.scrollHeight > p.clientHeight + 1) return p;
  return b;
}

/** Where `el` stands in the view of the box that scrolls it, from `b` (the motion's box) up. */
export function lineFrom(b: HTMLElement, el: HTMLElement): LineFrom {
  return lineIn(scrollingBox(b), el);
}

/** Where `el` stands in `box`'s own view: never another box's (review r2 N1). */
function lineIn(box: HTMLElement, el: HTMLElement): LineFrom {
  const r = el.getBoundingClientRect();
  return { box, top: r.top - box.getBoundingClientRect().top - box.clientTop, height: r.height };
}

/**
 * A copy that shrank to its one line (leave-motion-stay.ts holdInStay) in a box no scroll keeper holds
 * (the retired request view's old cards: the keeper did not take the put back): the line is kept in the
 * box's view by the keeper's own rule (shrunkCopyTop, from where the card stood, `was`), its top where
 * the card's was, or its bottom where the card ended when the view cut the card's top (2026-12-12, round
 * 17 finding B: at 800 and 390 px the line sat above the view, which showed the next section). Once, at
 * the shrink: his own scroll after it is his, nothing brings the line back over it.
 */
export function holdShrunkLine(el: HTMLElement, was: LineFrom): void {
  const b = was.box;
  // Read in the box it stood in, the one written below, even when the shrink took that box's own
  // overflow away (a walk up from it would measure against an outer box: review r2 N1).
  const now = lineIn(b, el);
  if (now.top >= -0.5 && now.top + now.height <= b.clientHeight + 0.5) return;
  const at = shrunkCopyTop(was.top, was.height, now.height, b.clientHeight);
  writeScroll(b, Math.max(0, b.scrollTop + now.top - at));
}

/**
 * A put back told to the box (leave-motion.ts putBackTold), `taken` by its scroll keeper or not: each
 * copy that shrank to its line since (`shrunk`) is held in view here where no keeper took it
 * (holdShrunkLine), and its shrink is forgotten either way.
 */
export function holdShrunkLines(gs: readonly { state: string; shrunk: LineFrom | null; wrap: HTMLElement | null; el: HTMLElement }[], taken: boolean): void {
  for (const g of gs) { if (!taken && g.state === 'stay' && g.shrunk) holdShrunkLine(g.wrap ?? g.el, g.shrunk); g.shrunk = null; }
}
