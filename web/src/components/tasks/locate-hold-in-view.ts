/**
 * A held locate keeps its row in view while the board around it still draws (locate-hold.ts).
 *
 * The locate scrolls once, to where the row is drawn at that moment. On a board that is still
 * filling (a page just opened, a session list arriving, a turn ending) rows keep landing above the
 * row after that scroll was aimed, and the box's scroll anchor (useScrollAnchor) holds nothing while
 * the box sits at its top: 2026-11-30, locate-keeps-task-shown "a turn that ends after the locate":
 * Find on Home ran while Home was still empty, Needs you grew by 492 px a frame after the scroll was
 * aimed, and the selected row stayed some 440 px below the view for good. So while the hold is on (the
 * person has not touched the panel), every change of the rows in the box and every scroll that
 * comes to rest checks the held row, and puts it back where a locate puts it once it is out of view.
 * Nothing runs while no hold is on.
 */
import { heldRowShift } from './locate-hold';

/** A scroll at rest: no scroll event for this long (a smooth scroll sends one every frame). */
const SCROLL_REST_MS = 120;

/** Watches `box` (the panel's scroll box) for the held task (`heldId`, null: no hold); returns the stop. */
export function keepHeldRowInView(box: HTMLElement, heldId: () => string | null): () => void {
  let frame = 0;
  let rest: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    frame = 0;
    const id = heldId();
    const row = id ? heldRow(box, id) : null;
    if (row) showInScrollers(row, box);
  };
  const soon = () => { if (!frame && heldId()) frame = requestAnimationFrame(check); };
  const atRest = () => {
    if (!heldId()) return;
    clearTimeout(rest);
    rest = setTimeout(soon, SCROLL_REST_MS);
  };
  const rows = new MutationObserver(soon);
  rows.observe(box, { childList: true, subtree: true });
  // Scroll events do not bubble: a capture listener on the box hears the inner lists too.
  box.addEventListener('scroll', atRest, { capture: true, passive: true });
  return () => {
    rows.disconnect();
    box.removeEventListener('scroll', atRest, { capture: true });
    cancelAnimationFrame(frame);
    clearTimeout(rest);
  };
}

/** The held task's drawn row: the selected one when it is drawn twice (a tier card and a list row). */
function heldRow(box: HTMLElement, id: string): HTMLElement | null {
  const key = window.CSS.escape(id);
  const drawn = [...box.querySelectorAll<HTMLElement>(`[data-task-id="${key}"], [data-fold-task-id="${key}"]`)]
    .filter((el) => el.getClientRects().length > 0);
  return drawn.find((el) => el.matches('.task-focused, .todo-pinned-card-active')) ?? drawn[0] ?? null;
}

/** Every scroller from the row up to the box shows it (an inner list first, then the box). */
function showInScrollers(row: HTMLElement, box: HTMLElement): void {
  const covered = parseFloat(getComputedStyle(row).scrollMarginTop) || 0;
  for (let s = row.parentElement; s && box.contains(s); s = s.parentElement) {
    const cs = getComputedStyle(s);
    if (!/(auto|scroll)/.test(cs.overflowY) || s.scrollHeight <= s.clientHeight) continue;
    const r = row.getBoundingClientRect();
    const b = s.getBoundingClientRect();
    const shift = heldRowShift(
      { top: r.top - b.top, bottom: r.bottom - b.top },
      { height: s.clientHeight, covered, padBottom: parseFloat(cs.scrollPaddingBottom) || 0 },
    );
    if (shift !== 0) s.scrollTop += shift;
  }
}
