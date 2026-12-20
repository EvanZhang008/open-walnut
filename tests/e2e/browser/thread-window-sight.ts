/**
 * The view a Threads window watch starts from (thread-list-every-press-stays.spec.ts watchWindow): the key
 * he is about to press wholly in the list's view, and a card other than the one he presses in sight
 * beside it, so "nothing he looks at moves" has something to look at besides the card itself.
 *
 * Scrolling the key alone into view left that to the card's height: at 390 px the card he follows up on
 * is taller than the list's 339 px view (his words wrap in the field beside Acknowledge, and since
 * 2026-12-20 a head with no line keeps that line's 20 px room), Send stood flush with the view's bottom
 * edge, the card below 16 px under it and the card above out of sight (CI 2026-12-20: `tracked` 0, red).
 * The card below is brought in first (he reads the card's foot and sees the next head under it), else
 * the card above, each by the least scroll that keeps the key whole. Pure: rects in the window's px.
 */
export interface Span { top: number; bottom: number }

/** How much of a neighbour counts as seen: enough to read a head line and to wheel over it. */
export const NEIGHBOUR_SEEN_PX = 24;

/** px of `r` inside `view`. */
export const seenOf = (r: Span, view: Span): number => Math.max(0, Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top));

/**
 * The scroll (added to the list's scrollTop; positive moves the content up) that leaves `key` whole in
 * `view` and `below` (else `above`) in sight by NEIGHBOUR_SEEN_PX, or all of it when it is shorter.
 * 0 when that holds already; null when no scroll can show both (a card taller than the view and its
 * neighbour together): the case cannot be walked as written, and says so.
 */
export function sightScroll(view: Span, key: Span, below?: Span | null, above?: Span | null): number | null {
  const whole = (d: number) => key.top - d >= view.top && key.bottom - d <= view.bottom;
  const need = (r: Span) => Math.min(NEIGHBOUR_SEEN_PX, r.bottom - r.top);
  const shown = (r: Span | null | undefined) => !!r && seenOf(r, view) >= need(r);
  if (whole(0) && (shown(below) || shown(above))) return 0;
  const tries: number[] = [];
  // The least scroll down that brings `need` of the card below over the view's bottom edge.
  if (below) tries.push(Math.max(0, below.top + need(below) - view.bottom));
  // The least scroll up that brings `need` of the card above under the view's top edge.
  if (above) tries.push(Math.min(0, above.bottom - need(above) - view.top));
  for (const d of tries) if (whole(d)) return d;
  return null;
}
