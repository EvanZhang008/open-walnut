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
 *
 * It never fights the person: a scroll that neither the locate nor the page's own anchoring made
 * (a scrollbar drag, keyboard scrolling with focus outside the panel, assistive tech: none of them
 * send the pointer, key, wheel or touch events that end the hold in TodoPanel) ends the hold too.
 */
import { isProgrammaticScroll, markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { heldRowShift } from './locate-hold';

/** A scroll at rest: no scroll event for this long (a smooth scroll sends one every frame). */
const SCROLL_REST_MS = 120;

const ROW = '[data-task-id], [data-fold-task-id]';

/** The node is a task row or holds one: a change of the rows is a change of where the held row sits. */
function touchesRow(n: Node): boolean {
  return n.nodeType === 1 && ((n as Element).matches(ROW) || (n as Element).querySelector(ROW) !== null);
}

/**
 * Watches `box` (the panel's scroll box) for the held task (`heldId`, null: no hold); returns the stop.
 * `endHold` is called on a scroll the person made (no mark from programmatic-scroll.ts).
 */
export function keepHeldRowInView(box: HTMLElement, heldId: () => string | null, endHold: () => void): () => void {
  let frame = 0;
  let rest: ReturnType<typeof setTimeout> | undefined;
  // The held row's element, looked for again only when it left the page or the held task changed.
  let held: { id: string; el: HTMLElement } | null = null;
  const check = () => {
    frame = 0;
    const id = heldId();
    if (!id) { held = null; return; }
    if (!held || held.id !== id || !held.el.isConnected || held.el.getClientRects().length === 0) {
      const el = heldRow(box, id);
      held = el ? { id, el } : null;
    }
    if (held) showInScrollers(held.el, box);
  };
  const soon = () => { if (!frame && heldId()) frame = requestAnimationFrame(check); };
  const atRest = () => {
    if (!heldId()) return;
    clearTimeout(rest);
    rest = setTimeout(soon, SCROLL_REST_MS);
  };
  // Only rows coming or going move the held row (a text or icon change inside a row does not).
  const rows = new MutationObserver((records) => {
    if (records.some((r) => [...r.addedNodes, ...r.removedNodes].some(touchesRow))) soon();
  });
  rows.observe(box, { childList: true, subtree: true });
  const onScroll = () => {
    if (!heldId()) return;
    if (!isProgrammaticScroll()) {
      // The person's scroll: they steer from here, so nothing snaps the list back.
      clearTimeout(rest);
      endHold();
      return;
    }
    atRest();
  };
  // Scroll events do not bubble: a capture listener on the box hears the inner lists too.
  box.addEventListener('scroll', onScroll, { capture: true, passive: true });
  return () => {
    rows.disconnect();
    box.removeEventListener('scroll', onScroll, { capture: true });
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
    if (shift !== 0) { markProgrammaticScroll(s); s.scrollTop += shift; }
  }
}
