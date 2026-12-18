/**
 * Where the focus goes when a line of the sweep's bar leaves with the key he pressed in it
 * (ThreadSweepBar.tsx: the Undo of "Acknowledged n older cards", the Dismiss of a line): the key
 * that left would drop it to the page, where no key of his does anything. The rule is
 * thread-sweep-page-model.ts lineLeftFocus (the older line's key, else the count key, else the first
 * card); this places it once the bar has drawn what the press brought, and only while the focus is
 * still nowhere: a focus he moved himself meanwhile stays where he put it.
 */
import { useEffect, useState, type RefObject } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { lineLeftTarget } from './thread-sweep-frame';
import { LINE_BACK_MS } from './thread-sweep-page-model';

/**
 * The call for "a line of `bar` left with his press". `olderBack`: the press brought older cards
 * back, so their line is on its way and is waited for (LINE_BACK_MS at most).
 */
export function useThreadSweepLineLeft(bar: RefObject<HTMLElement | null>): (olderBack?: boolean) => void {
  // The line that left and until when the older line is waited for; null when the focus is placed.
  const [left, setLeft] = useState<{ until: number } | null>(null);
  // After every draw of the bar while one is open: the line that takes the focus may have come with it.
  useEffect(() => {
    if (!left) return undefined;
    const place = (wait: boolean): boolean => {
      const el = bar.current;
      if (!el) return true;
      const active = el.ownerDocument.activeElement;
      if (active && active !== el.ownerDocument.body) return true;
      const to = lineLeftTarget(el, wait);
      // A key of the bar is in view already; a card out of view is brought to it.
      to?.focus({ preventScroll: el.contains(to) });
      return !wait || !!to;
    };
    const ms = left.until - performance.now();
    if (place(ms > 0)) { setLeft(null); return undefined; }
    const timer = window.setTimeout(() => { place(false); setLeft(null); }, ms);
    return () => window.clearTimeout(timer);
  });
  return useLeanCallback((olderBack = false) => setLeft({ until: performance.now() + (olderBack ? LINE_BACK_MS : 0) }), []);
}
