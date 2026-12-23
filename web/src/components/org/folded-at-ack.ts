/**
 * What he acknowledged is one line at once, a message of a card (thread-box-line.tsx) and a whole card
 * (thread-fold.tsx) alike. What stands under it keeps its place as far as the list can scroll by the room
 * given up, so the next thing he reads is where it was. At the list's start
 * there is nothing to scroll by, and what is under it moves up.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { keepAt, scrollerOf } from '@/hooks/scroll-jump';

/** The first thing drawn under `el` in its list. */
function under(el: Element): Element | null {
  const list = scrollerOf(el);
  for (let at: Element | null = el; at && at !== list; at = at.parentElement) {
    for (let next = at.nextElementSibling; next; next = next.nextElementSibling) if (next.getBoundingClientRect().height > 0) return next;
  }
  return null;
}

/** `on`, drawn once its place was read: before paint, so he sees the line and nothing between. `mark` is in what folds, or is it. */
export function useFoldedAtAck(on: boolean, mark: { current: HTMLElement | null }): boolean {
  const [folded, setFolded] = useState(on);
  const keep = useRef<{ el: Element; top: number } | null>(null);
  useLayoutEffect(() => {
    if (on === folded) return;
    const li = on ? mark.current?.closest('li') : null;
    const el = li ? under(li) : null;
    keep.current = el ? { el, top: el.getBoundingClientRect().top } : null;
    setFolded(on);
  }, [on, folded, mark]);
  useLayoutEffect(() => {
    const k = keep.current;
    keep.current = null;
    if (k?.el.isConnected) keepAt(k.el, k.top);
  }, [folded]);
  return folded;
}
