/**
 * Whether a text cut to its lines (a line clamp, a max height) hides some of itself: the one
 * measure behind every "show the rest" toggle on a card, the ask card's More (actions/AskCard.tsx)
 * and a thread card's Expand (org/thread-card-text.tsx).
 *
 * It measures again when the box changes size and when its words change, never on every render.
 * While the hover peek (utils/truncation-peek-row.ts) holds the text open, its height says nothing
 * of the cut, so the answer stays as it was and nothing under the pointer moves. A box not drawn
 * now (display: none) says nothing of it either: it keeps what it measured while drawn (cutOf).
 */
import { useLayoutEffect, useState, type RefObject } from 'react';

const PEEK_OPEN = '[data-peek-open], [data-peek-expanded], [data-peek-down]';

/** What useCutOff reads of a box: whether it is drawn (its rects) and its heights. */
export type CutBox = Pick<HTMLElement, 'scrollHeight' | 'clientHeight' | 'getClientRects'>;

/**
 * Whether any of `boxes` hides some of its words. A box that is not drawn (display: none) counts
 * what it measured the last time it was drawn (`last`, false before), never "nothing hidden": the
 * toggle it decides is a row of its card, and the top of a chat hides the card's why at its short
 * levels (SessionActionStrip ROOM_LEVELS), so dropping the toggle there gave the card the room to
 * stand at a taller level, which drew the why, cut, and brought the toggle back: the top flipped
 * between two levels every few frames (2026-12-15, measured at 1280 x 800, a decision of a task
 * below). Pure but for `last`, which it keeps.
 */
export function cutOf<B extends CutBox>(boxes: readonly B[], slack: number, last: WeakMap<B, boolean>): boolean {
  let any = false;
  for (const b of boxes) {
    let cut: boolean;
    if (notDrawn(b)) cut = last.get(b) ?? false;
    else { cut = b.scrollHeight > b.clientHeight + slack; last.set(b, cut); }
    if (cut) any = true;
  }
  return any;
}

/**
 * Only a box that really is not drawn: it has no rects AND reads 0 high (display: none reads
 * both). A box that measures cut is drawn, whatever its rects say, and a DOM with no layout
 * (a test DOM, no getClientRects) is read by its heights alone: the first version called
 * getClientRects unconditionally and threw there, taking the whole card down (2026-12-15).
 */
function notDrawn(b: CutBox): boolean {
  if (typeof b.getClientRects !== 'function') return false;
  return b.getClientRects().length === 0 && b.scrollHeight === 0 && b.clientHeight === 0;
}

export function useCutOff(root: RefObject<HTMLElement | null>, { parts, whole, slack = 1 }: {
  /** The cut texts inside `root`; absent, `root` itself. */
  parts?: string;
  /** Shown whole now: nothing to measure. */
  whole: boolean;
  /** Pixels a box may overflow by and still count as whole (a descender, a rounding). */
  slack?: number;
}): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || whole) return;
    const boxes = () => (parts ? [...el.querySelectorAll<HTMLElement>(parts)] : [el]);
    const last = new WeakMap<HTMLElement, boolean>();
    const measure = () => {
      if (el.closest(PEEK_OPEN) || el.querySelector(PEEK_OPEN)) return;
      setCut(cutOf(boxes(), slack, last));
    };
    measure();
    const resized = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    for (const b of boxes()) resized?.observe(b);
    const changed = typeof MutationObserver !== 'undefined' ? new MutationObserver(() => {
      resized?.disconnect();
      for (const b of boxes()) resized?.observe(b);
      measure();
    }) : null;
    changed?.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { resized?.disconnect(); changed?.disconnect(); };
  }, [root, parts, whole, slack]);
  return cut;
}
