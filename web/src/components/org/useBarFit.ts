/**
 * How a list's bar row lays out its keys and the sweep's count (thread-list-bar-model.ts barFit), read
 * from the row as it is drawn: its width, the count key's own width, the keys' width, and the room a
 * Clear all that may come takes. Read again whenever one of them changes size or a part of the row
 * comes or goes.
 */
import { createContext, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { CLEAR_ALL_WORD } from './stay-words';
import { barFit, type BarFit } from './thread-list-bar-model';

/** The row draws its keys tight (barFit `tight` or `stacked`): a key of the row adds the standard's btn-tight. */
export const BarKeysTight = createContext(false);

/** In a tight row, as thread-list-bar.css draws it: the room between the count and the keys, and between two keys (px). */
const COUNT_GAP = 6;
const KEY_GAP = 4;

/** Clear all's room in the keys while it is not there: the key drawn unseen (ThreadListBar.tsx). */
export const CLEAR_ROOM = 'data-clear-room';

/** A tight key's sides and border (buttons.css .btn-sm.btn-tight: 2 x 4 px, and 2 x 1 px). */
const TIGHT_SIDES = 10;

/**
 * Its width before it was ever drawn: its words in the keys' font with a tight key's sides, to the
 * pixel (barFit's 1 px of slack takes a part of one). More than it takes would keep a row stacked that
 * one line holds (2026-12-20, QA at 390 on a copy of his data: 4 px over, a row 1 px short of one line).
 */
function clearEstimate(like: HTMLElement | null): number {
  const ctx = like ? document.createElement('canvas').getContext('2d') : null;
  if (!like || !ctx) return 64;
  const cs = getComputedStyle(like);
  ctx.font = cs.font || `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const spacing = (parseFloat(cs.letterSpacing) || 0) * CLEAR_ALL_WORD.length;
  return Math.ceil(ctx.measureText(CLEAR_ALL_WORD).width + spacing) + TIGHT_SIDES;
}

/**
 * WebKit keeps the count's line as it was broken before its row changed width or layout (measured
 * 2026-12-20, narrowing past the phone width, where the line's 48 px strut comes: the count left under an
 * empty first line, 84 px for 48, until something laid it out again): its lines are broken again, without
 * hiding it, so a key in it keeps its focus.
 */
function rebreak(row: HTMLElement | null): void {
  const top = row?.querySelector<HTMLElement>(':scope > .thread-sweep .thread-sweep-top');
  if (!top) return;
  top.style.flexWrap = 'nowrap';
  void top.offsetWidth;
  top.style.removeProperty('flex-wrap');
}

/**
 * The row's layout. `many`: three keys or more, counting a Clear all that may come; `mayCome`: one may
 * come; `clearOn`: it is there now. A document that draws nothing (a unit test's) keeps `line`.
 */
export function useBarFit(rowRef: RefObject<HTMLElement | null>, many: boolean, mayCome: boolean, clearOn: boolean): BarFit {
  const [fit, setFit] = useState<BarFit>('line');
  const now = useRef<BarFit>('line');
  // The room the row counts for Clear all: what the drawn tight key took, else its estimate before it was
  // ever drawn. The same whether the key is there or not, so its coming and going reads the same need.
  const clearDrawn = useRef(0);
  const readNow = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const el = rowRef.current;
    const set = (next: BarFit) => { now.current = next; setFit(next); };
    readNow.current = null;
    if (!many || !el || typeof getComputedStyle !== 'function' || typeof ResizeObserver === 'undefined' || typeof requestAnimationFrame === 'undefined') { set('line'); return; }
    const ro = new ResizeObserver(() => later());
    let watched: Element[] = [];
    let width = -1;
    const read = () => {
      const keys = el.querySelector<HTMLElement>(':scope > .thread-list-bar-keys');
      const count = el.querySelector<HTMLElement>(':scope > .thread-sweep [data-testid="thread-sweep-key"]');
      const decisions = el.querySelector<HTMLElement>(':scope > .thread-sweep [data-testid="thread-sweep-decisions"]');
      // Watch what is drawn now: the count key and the decisions key come and go with what the sweep says.
      const parts = [el, keys, count, decisions].filter((p): p is HTMLElement => !!p);
      if (parts.some((p, i) => p !== watched[i]) || parts.length !== watched.length) { ro.disconnect(); for (const p of parts) ro.observe(p); watched = parts; }
      // A key in a passing state (Organize while it runs) never lays the row out again once it is laid out.
      if (now.current !== 'line' && keys?.querySelector('[aria-busy="true"]')) return;
      // The key, or its room while it is not there (drawn unseen, the same width).
      const clear = keys?.querySelector<HTMLElement>(`[data-testid="thread-list-clear"], [${CLEAR_ROOM}]`) ?? null;
      // The key as drawn last, tight: its words never change there, and a read of it drawn otherwise heals at the next.
      if (clear && now.current !== 'line' && clear.classList.contains('btn-tight')) clearDrawn.current = clear.offsetWidth + KEY_GAP;
      const reserve = !(mayCome || clear) ? 0 : clearDrawn.current || clearEstimate(keys?.querySelector<HTMLElement>('.btn:not([data-clear-room])') ?? null) + KEY_GAP;
      const cs = getComputedStyle(el);
      const row = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (row !== width) { width = row; rebreak(el); }
      const others = (keys?.offsetWidth ?? 0) - (clear ? clear.offsetWidth + KEY_GAP : 0);
      // The count's side holds its widest key: the decisions key goes under the count where both do not fit (thread-sweep.css).
      const side = Math.max(count?.offsetWidth ?? 0, decisions?.offsetWidth ?? 0);
      set(barFit({ many, row, count: side, keys: others, reserve, gap: COUNT_GAP }, now.current));
    };
    // A change of size is read in the next frame: a layout set from inside the observer's own callback
    // would change the sizes it watches in the same round (the browser's "loop completed" error).
    let frame = 0;
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(later);
    mo?.observe(el, { childList: true, subtree: true });
    readNow.current = read;
    read();
    return () => { ro.disconnect(); mo?.disconnect(); cancelAnimationFrame(frame); readNow.current = null; };
  }, [rowRef, many, mayCome, clearOn]);
  useLayoutEffect(() => {
    rebreak(rowRef.current);
    // A row that just went tight is read again before it is painted: one with no room for both stacks in
    // the same frame, never showing a squeezed count first.
    if (fit === 'tight') readNow.current?.();
  }, [rowRef, fit]);
  return fit;
}
