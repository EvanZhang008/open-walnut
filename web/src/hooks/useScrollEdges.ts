/**
 * Whether a scrolling box holds more above or below what shows, kept current on scroll and whenever
 * its content changes size: a pinned head or footer fades the rows on that side, so a row cut under
 * it reads as "more here", not as the end (2026-12-11, a design review: a VP's full panel cut a row
 * under its pinned footer with no cue).
 *
 * Returns a ref callback for the box and the two flags.
 */
import { useEffect, useRef, useState } from 'react';

export interface ScrollEdges { above: boolean; below: boolean }

export function useScrollEdges(): [(el: HTMLElement | null) => void, ScrollEdges] {
  const [edges, setEdges] = useState<ScrollEdges>({ above: false, below: false });
  const [box, setBox] = useState<HTMLElement | null>(null);
  const frame = useRef(0);
  useEffect(() => {
    if (!box) return;
    const measure = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        const above = box.scrollTop > 0;
        const below = box.scrollTop + box.clientHeight < box.scrollHeight - 1;
        setEdges((e) => (e.above === above && e.below === below ? e : { above, below }));
      });
    };
    measure();
    box.addEventListener('scroll', measure, { passive: true });
    // The box's own size and each child's: a list that loads or grows changes what is left below.
    const sizes = new ResizeObserver(measure);
    sizes.observe(box);
    for (const child of Array.from(box.children)) sizes.observe(child);
    const added = new MutationObserver(() => { for (const child of Array.from(box.children)) sizes.observe(child); measure(); });
    added.observe(box, { childList: true });
    return () => {
      cancelAnimationFrame(frame.current);
      box.removeEventListener('scroll', measure);
      sizes.disconnect();
      added.disconnect();
    };
  }, [box]);
  // A state setter is stable: it is the ref callback itself.
  return [setBox, edges];
}
