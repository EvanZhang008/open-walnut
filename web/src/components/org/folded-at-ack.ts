/**
 * What he acknowledged is one line at once, a message of a card (thread-box-line.tsx) and a whole card
 * (thread-fold.tsx) alike. What stands under it keeps its place as far as the list can scroll by the room
 * given up, so the next thing he reads is where it was. At the list's start
 * there is nothing to scroll by, and what is under it moves up.
 */
import { useLayoutEffect, useRef } from 'react';
import { keepAt, scrollerOf } from '@/hooks/scroll-jump';

/** The first thing drawn under `el` in its list. */
function under(el: Element): Element | null {
  const list = scrollerOf(el);
  for (let at: Element | null = el; at && at !== list; at = at.parentElement) {
    for (let next = at.nextElementSibling; next; next = next.nextElementSibling) if (next.getBoundingClientRect().height > 0) return next;
  }
  return null;
}

/**
 * Whether what he acknowledges stays open in its stay: read once, at his press (`now`: words of his in it not sent
 * yet). Then nothing folds, so nothing scrolls either (2026-12-23, QA: 325 px on a card, 24 px on a message).
 */
export function useOpenAtPress(on: boolean, now: () => boolean): boolean {
  const press = useRef({ on: false, open: false });
  if (press.current.on !== on) press.current = { on, open: on && now() };
  return press.current.open;
}

/**
 * Keeps what is under the thing `on` folds where it is. Its place is read in the render that folds it, while the
 * page still shows it whole, so his press draws the line at once: read after a first draw, every press drew the
 * card twice (2026-12-23, tests/web/threads-pane-press-draws.test.ts). `mark` is in what folds, or is it.
 */
export function useKeptUnder(on: boolean, mark: { current: HTMLElement | null }): void {
  const drawn = useRef(on);
  const keep = useRef<{ el: Element; top: number } | null>(null);
  if (on && !drawn.current && !keep.current) {
    const li = mark.current?.closest('li'), el = li ? under(li) : null;
    keep.current = el && { el, top: el.getBoundingClientRect().top };
  }
  useLayoutEffect(() => {
    drawn.current = on;
    const k = keep.current;
    keep.current = null;
    if (on && k?.el.isConnected) keepAt(k.el, k.top);
  }, [on]);
}
