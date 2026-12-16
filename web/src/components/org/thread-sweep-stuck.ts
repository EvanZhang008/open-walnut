/**
 * Whether the list's bar row (ThreadListBar.tsx: the sweep's count, the list's keys) has cards scrolled
 * under it: the row stays at the top of the list's scroller, and only while it has left its own place
 * in the list does it draw an edge at its bottom (styles/thread-list-bar.css reads SWEEP_STUCK).
 * Written on the element itself, one read a frame while the list scrolls, so a scroll draws nothing
 * of React again. A ref that holds no element (a row that does not stay at the top) is watched by nothing.
 */
import { useEffect, type RefObject } from 'react';
import { frameLater } from '@/utils/frame-later';
import { scrollBoxOf } from '@/utils/open-at-newest';

/** On the bar while cards are scrolled under it. */
export const SWEEP_STUCK = 'data-stuck';

export function useBarStuck(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const bar = ref.current;
    const list = bar?.parentElement;
    const box = bar && typeof getComputedStyle === 'function' ? scrollBoxOf(bar) : null;
    if (!bar || !list || !box) return undefined;
    // The bar's own place: the first row of its list, under the list's top padding.
    const pad = parseFloat(getComputedStyle(list).paddingTop) || 0;
    const read = () => {
      const stuck = bar.getBoundingClientRect().top - (list.getBoundingClientRect().top + list.clientTop + pad) > 0.5;
      if (bar.hasAttribute(SWEEP_STUCK) !== stuck) bar.toggleAttribute(SWEEP_STUCK, stuck);
    };
    const later = frameLater(read);
    read();
    box.addEventListener('scroll', later, { passive: true });
    return () => { box.removeEventListener('scroll', later); later.cancel(); bar.removeAttribute(SWEEP_STUCK); };
  }, [ref]);
}
