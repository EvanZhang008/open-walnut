/**
 * Where the field for his next sentence stands on the lighter card once he answered a question in his own words: in the line under that
 * question, between its time and the word "Acknowledged". He sees where to write, and the card grows by nothing: a row of its own, which it
 * has from his first word on, came in over what he reads below. Read from the line as it is drawn, never a number: a time with its date is longer.
 */
import { useLayoutEffect, type RefObject } from 'react';
import { frameLater } from '@/utils/frame-later';
import { insideAwayHome } from '@/utils/home-away';

const LINES = ':is(.org-thread-entry-meta, .org-request-foot):not(.is-own)';
/** Between the field and what stands beside it. */
const GAP = 8;
/** The least of the field: narrower (a phone, a time with its date) it says nothing of a place to write, and it stands over the time then. */
const LEAST = 96;
/** Node.DOCUMENT_POSITION_FOLLOWING. */
const FOLLOWS = 4;

/** The widest free part of a line from `left` to `right` beside the parts `taken`. Pure. */
export function freeIn(left: number, right: number, taken: ReadonlyArray<{ left: number; right: number }>): { left: number; right: number } {
  let at = left, best = { left, right: left };
  for (const t of [...[...taken].sort((a, b) => a.left - b.left).map((x) => ({ left: x.left - GAP, right: x.right + GAP })), { left: right, right }]) {
    if (t.left - at > best.right - best.left) best = { left: at, right: t.left };
    at = Math.max(at, t.right);
  }
  return best;
}

/** What is drawn in the line `row`, each part with its own words or keys. */
const partsOf = (row: Element): DOMRect[] => [...row.querySelectorAll('*')]
  .filter((e) => (e.matches('button, svg') || [...e.childNodes].some((n) => n.nodeType === 3 && !!n.textContent?.trim())) && !insideAwayHome(e) && getComputedStyle(e).visibility !== 'hidden')
  .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 1 && r.height > 1);

/** Whether `field` stands ready in that line, in sight: he writes on there, so there it stays as its own row comes. */
export const seated = (field: HTMLElement): boolean => (field.closest('[data-seated]')?.getBoundingClientRect().height ?? 0) > 2;

/** Seats the row of his field `own` in that line while it stands `ready`. `at`: the question a Request's field stands under, where another waits: its row is drawn there. */
export function useReadySeat(own: RefObject<HTMLElement | null>, ready: boolean, at: string | null = null): void {
  useLayoutEffect(() => {
    const el = own.current, host = el?.parentElement;
    if (!ready || !el || !host) return undefined;
    // Of a Request's row, the line over it: the last one of all was another question's, and he wrote there on that one.
    const over = (r: Element) => !el.matches('.is-own') || !!(r.compareDocumentPosition(el) & FOLLOWS);
    const line = (): HTMLElement | undefined => [...host.querySelectorAll<HTMLElement>(LINES)].filter((r) => r.getBoundingClientRect().height > 0 && !el.contains(r) && over(r)).at(-1);
    const seat = () => {
      const row = line(), from = host.getBoundingClientRect();
      if (!row) return;
      const r = row.getBoundingClientRect(), parts = partsOf(row), beside = parts[0] ?? r, between = freeIn(r.left, r.right, parts);
      const free = between.right - between.left < LEAST ? { ...between, left: r.left } : between;
      // The field itself stands level with the time beside it: by its row or by the line, which both keep room of their own, it lay on the options' frame.
      const box = el.querySelector('.wn-input')?.getBoundingClientRect();
      el.style.setProperty('--ready-left', `${free.left - from.left - host.clientLeft}px`);
      el.style.setProperty('--ready-top', `${(beside.top + beside.bottom) / 2 - from.top - host.clientTop}px`);
      el.style.setProperty('--ready-width', `${free.right - free.left}px`);
      if (box && box.height > 0) el.style.setProperty('--ready-mid', `${(box.top + box.bottom) / 2 - el.getBoundingClientRect().top}px`);
      el.toggleAttribute('data-seated', true);
      row.toggleAttribute('data-seats-field', true);
    };
    seat();
    // The word at the end of that line, its Undo and the card's width change while the field stands there.
    const later = frameLater(seat), sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later), said = typeof MutationObserver === 'undefined' ? null : new MutationObserver(seat), row = line();
    sized?.observe(host);
    if (row) said?.observe(row, { childList: true, subtree: true, characterData: true });
    return () => { later.cancel(); sized?.disconnect(); said?.disconnect(); el.removeAttribute('data-seated'); for (const r of host.querySelectorAll('[data-seats-field]')) r.removeAttribute('data-seats-field'); };
  }, [own, ready, at]);
}
