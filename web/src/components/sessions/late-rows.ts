/**
 * What the two holds of a chat's place while it loads share: a reader's row (useReadingPlace.ts) and
 * the chat's end (load-bottom-pin.ts). A frame callback alone puts the box back one frame after the rows
 * that moved it were painted; told here, it is back in the frame that draws them.
 */

/** A page that drew no frame for this long (a hidden tab, one long task) showed the reader nothing: that
 *  time is none of a hold's. A hidden tab loads no picture and draws no row on its way in, so all of it
 *  came once the page was shown and the hold was over (2026-12-30: 246 px off, for good). */
export const NO_FRAME_MS = 1_000;

/**
 * Tells `changed` when a row of `el` comes, goes or changes size, or the room `el` keeps over and under
 * its rows does (its own padding: the header over the chat got a line shorter, 17 px): after the frame's
 * layout, before its paint, so what it reads costs no layout of its own (asked at the end of each commit
 * instead, the same reads took 3 to 9 ms a commit). Returns the end of it.
 */
export function whenRowsChange(el: HTMLElement, changed: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const sizes = new ResizeObserver(changed);
  const rows = typeof MutationObserver === 'undefined' ? null : new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.removedNodes) if (n instanceof Element) sizes.unobserve(n);
      for (const n of r.addedNodes) if (n instanceof Element) sizes.observe(n);
    }
    // A row that went has no size to tell of: one watched anew is always told.
    const any = el.firstElementChild;
    if (any) { sizes.unobserve(any); sizes.observe(any); }
  });
  sizes.observe(el);
  for (const row of el.children) sizes.observe(row);
  rows?.observe(el, { childList: true });
  return () => { sizes.disconnect(); rows?.disconnect(); };
}
