import { useCallback, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';

/** How long a row that just moved ignores pointer clicks. */
export const SHIFT_GUARD_MS = 450;

/**
 * A row's top and bottom where layout placed it: its offsets summed up the offsetParent chain,
 * which no scroll and no transform changes. Never its painted box (getBoundingClientRect): a
 * hover lift of 1px under the pointer read as both edges moving once rounded, so the next click
 * on that toast was dropped (2026-12-09, notice-full-text.spec.ts: Details after Copy).
 * The rows a guard watches must be placed by layout, never by a transform (a virtualized list
 * that translates its rows, a FLIP move): offsets do not see a transform, so such a move would
 * never read as one and its click would go through.
 */
export function rowEdges(row: Element): [number, number] {
  const el = row as HTMLElement;
  let top = 0;
  for (let at: HTMLElement | null = el; at; at = at.offsetParent as HTMLElement | null) top += at.offsetTop;
  return [top, top + el.offsetHeight];
}

/**
 * Rows that slide under a still pointer (an answered toast leaves and the next
 * one moves up into its place) ignore pointer clicks for SHIFT_GUARD_MS after
 * they move, so a second click meant for the row that left never answers the
 * one that took its place. So does a row that appears while the pointer is over
 * the list (a new ask pushed in under it) or just after a click there (an ask
 * unfolding where the answered one was). The pointer counts as there while it is
 * over the list (a move, a press, or the list arriving under a still pointer) and
 * for SHIFT_GUARD_MS after a press in it. A row that stays put, a row that moves or
 * appears while the pointer is away from the list (still or moving elsewhere), and
 * a key press (a click with no pointer) answer at once: a click that comes from
 * elsewhere is aimed at where the row is now. Holding a row that moved with the
 * pointer away dropped the click on an older Undo toast that moved down when the
 * newer one left by mod+z, so that Undo did nothing (2026-12-18,
 * keyboard-triage.spec.ts).
 *
 * A pointer moving elsewhere on the page holds nothing. Counting it as on its way
 * to the list held the rows the person's own action brought (the bell's Errors
 * view, its cards filled in just after the pointer moved to the rail), and the
 * first click on Fix with agent was dropped (2026-12-19,
 * notification-fix-button.spec.ts). The trade-off left: a pointer already on its
 * way to the list when a row moves there is not held, so it can land on the row
 * that took the place it aimed at; its click answers the row it lands on.
 */
export function useShiftClickGuard(rowSelector: string): {
  ref: (root: HTMLElement | null) => void;
  onClickCapture: (e: ReactMouseEvent) => void;
} {
  const movedAt = useRef(new WeakMap<Element, number>());
  const stop = useRef<(() => void) | null>(null);

  const ref = useCallback((root: HTMLElement | null) => {
    stop.current?.();
    stop.current = null;
    if (!root) return;
    // Each row's edges where layout put it (rowEdges): no scroll moves them, while a list that
    // shrinks toward its anchored edge (a bottom-anchored stack whose lower row left) still does,
    // as the root's own top moves with the row. A row moved when both its edges did; one that
    // only grew or shrank (its note opened) stayed put. A transform never moves them: the toast's
    // entrance, its hover lift and a press are drawn, not placed.
    const edges = new WeakMap<Element, [number, number]>();
    // Rows observed now: one that left is let go, so a long-lived list holds only what it shows.
    const observed = new Set<Element>();
    let lastDown = Number.NEGATIVE_INFINITY;
    let inside = false;
    const down = () => { lastDown = performance.now(); inside = true; };
    // pointerover too: a pointer resting still where the list later shows (or where it was when
    // the root was attached again) sends no move, only the over that the list arriving under it brings.
    const over = () => { inside = true; };
    const out = () => { inside = false; };
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => read()) : null;
    // A guarded row says so (its choices dim for the moment), so an ignored click never reads as a miss.
    const timers = new Map<Element, number>();
    function guard(row: Element, now: number): void {
      movedAt.current.set(row, now);
      row.setAttribute('data-settling', '');
      window.clearTimeout(timers.get(row));
      // Only the newest mark's timer takes it off (a root attached again marks rows of its own).
      timers.set(row, window.setTimeout(() => {
        if (movedAt.current.get(row) === now) row.removeAttribute('data-settling');
        timers.delete(row);
      }, SHIFT_GUARD_MS));
    }
    function read(): void {
      const now = performance.now();
      // The pointer is where a click meant for another row would land on this one.
      const pointerThere = inside || now - lastDown < SHIFT_GUARD_MS;
      const rows = new Set(root!.querySelectorAll(rowSelector));
      for (const row of observed) if (!rows.has(row)) { resize?.unobserve(row); observed.delete(row); }
      for (const row of rows) {
        const [top, bottom] = rowEdges(row);
        const was = edges.get(row);
        if (was === undefined) {
          resize?.observe(row);
          observed.add(row);
          if (pointerThere) guard(row, now);
        } else if (pointerThere && was[0] !== top && was[1] !== bottom) guard(row, now);
        edges.set(row, [top, bottom]);
      }
    }
    read();
    const mutations = typeof MutationObserver === 'function' ? new MutationObserver(read) : null;
    mutations?.observe(root, { childList: true, subtree: true });
    resize?.observe(root);
    root.addEventListener('pointerdown', down, true);
    root.addEventListener('pointermove', over, true);
    root.addEventListener('pointerover', over, true);
    root.addEventListener('pointerleave', out);
    stop.current = () => {
      mutations?.disconnect(); resize?.disconnect();
      // A row still settling keeps its mark until its own timer ends it: the click check reads
      // movedAt, which outlives this root, so a mark taken off here left a row that looked ready
      // and ignored the click (the toaster's root is attached again when its corner moves).
      root.removeEventListener('pointerdown', down, true);
      root.removeEventListener('pointermove', over, true);
      root.removeEventListener('pointerover', over, true);
      root.removeEventListener('pointerleave', out);
    };
  }, [rowSelector]);

  const onClickCapture = useCallback((e: ReactMouseEvent) => {
    if (e.detail === 0) return;
    const row = (e.target as Element | null)?.closest?.(rowSelector);
    const at = row ? movedAt.current.get(row) : undefined;
    if (at === undefined || performance.now() - at >= SHIFT_GUARD_MS) return;
    e.preventDefault();
    e.stopPropagation();
  }, [rowSelector]);

  return { ref, onClickCapture };
}
