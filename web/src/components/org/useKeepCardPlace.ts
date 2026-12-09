/**
 * A thread page of the new Threads screen (OrgRequestView.tsx) keeps the card he is using where it
 * stands when the page's Sub-threads list, above its requests, gains a row while his press stays (the
 * sub-thread his card's Branch out made joins it: 2026-12-09 review, the new row pushed the card he
 * used down a line). The page's box scrolls by what the card moved, so the row comes in above his
 * place. Only then: every other change of the page is left to the page. A page shorter than its box
 * gets the room below it needs to scroll that far (a min-height on the page), let go when the stay ends.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { anchorDrift, ANCHOR_SLOP_PX } from '@/hooks/scroll-anchor';
import { scrollBoxOf } from '@/utils/open-at-newest';

/** A card of the page: a reply card or a decision. */
const CARDS = '[data-testid=org-request-card], [data-testid=org-request-decision]';

/** The card he is using: the one holding the focus, else the one whose Branch out line shows (its box is hidden once sent, the focus gone). */
export function cardInUse(root: HTMLElement | null, doc: Pick<Document, 'activeElement'> = document): HTMLElement | null {
  if (!root) return null;
  const active = doc.activeElement;
  const focused = active && root.contains(active) ? active.closest<HTMLElement>(CARDS) : null;
  return focused ?? root.querySelector<HTMLElement>('[data-testid=org-request-branch-sent]')?.closest<HTMLElement>(CARDS) ?? null;
}

interface Mark { el: HTMLElement; top: number; scrollTop: number; rows: number; page: string }

/** `rows`: the page's Sub-threads count; `page`: the thread it shows; `holding`: his press stays. */
export function useKeepCardPlace(rootRef: RefObject<HTMLElement | null>, page: string, rows: number, holding: boolean): void {
  const mark = useRef<Mark | null>(null);
  // The page given room below it so it could scroll far enough: let go with the stay, or on another page.
  const room = useRef<string | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    // No press stays: nothing to keep, nothing measured.
    if (room.current !== null && (!holding || room.current !== page)) { if (root) root.style.minHeight = ''; room.current = null; }
    if (!holding) { mark.current = null; return; }
    const was = mark.current;
    const box = root ? scrollBoxOf(root) : null;
    if (root && box && was && was.page === page && rows > was.rows && was.el.isConnected) {
      const top = was.el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      // How far the row above pushed his card (a scroll of his since the mark taken out).
      const drift = anchorDrift(was, top, box.scrollTop);
      if (drift > ANCHOR_SLOP_PX) {
        const to = box.scrollTop + drift;
        const short = to - (box.scrollHeight - box.clientHeight);
        if (short > 0) { root.style.minHeight = `${root.getBoundingClientRect().height + short}px`; room.current = page; }
        // The keeper of this page's box: the row joined above his card, which stays where he had it.
        box.scrollTop = to;
      }
    }
    const el = cardInUse(root);
    mark.current = box && el ? { el, top: el.getBoundingClientRect().top - box.getBoundingClientRect().top, scrollTop: box.scrollTop, rows, page } : null;
  });
}
