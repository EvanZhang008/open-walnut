/**
 * A table wider than its message scrolls sideways in its own box, and the edge with more past it fades (2026-12-26: at
 * 390 px the last column was cut with nothing to say so): the choice strips' own cue (utils/strip-edges.ts, drawn by
 * choice-controls.css). A message's words are HTML the page did not build, so its tables are told here, by one watch for
 * a card's boxes.
 */
import { useEffect, type RefObject } from 'react';
import { frameLater } from '@/utils/frame-later';
import { markStripMore } from '@/utils/strip-edges';

export function useTableEdges(ground: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ground.current;
    if (!el || typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const seen = new Set<HTMLElement>();
    const told = frameLater(() => seen.forEach(markStripMore));
    const size = new ResizeObserver(told);
    const watch = (): void => {
      const here = new Set(el.querySelectorAll<HTMLElement>('.markdown-body table'));
      for (const t of seen) if (!here.has(t)) { size.unobserve(t); seen.delete(t); }
      for (const t of here) if (!seen.has(t)) { seen.add(t); size.observe(t); }
    };
    const scrolled = (e: Event): void => { if (seen.has(e.target as HTMLElement)) markStripMore(e.target as HTMLElement); };
    watch();
    const more = new MutationObserver(watch);
    more.observe(el, { childList: true, subtree: true });
    el.addEventListener('scroll', scrolled, { capture: true, passive: true });
    return () => { told.cancel(); size.disconnect(); more.disconnect(); el.removeEventListener('scroll', scrolled, true); };
  }, [ground]);
}
