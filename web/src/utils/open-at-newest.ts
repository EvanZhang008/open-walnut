/**
 * A conversation opens at its newest message (2026-12-01: a thread's conversation opened at its
 * first message, and the newest one, the one he opened it for, was below the fold). One helper for
 * every place that opens a list of a thread's messages (tests/web/open-at-newest-guard.test.ts):
 *
 *  - a list with its own scroll area (the card above the chat, the letter reader's conversation)
 *    starts scrolled to its end;
 *  - a list that unfolds inline (a card's Conversation in the Threads view, Threads only, a task
 *    row's card, a node's rail) brings its last message into view by scrolling the box around it
 *    down just enough, never up, so nothing above the card he opened moves under him.
 *
 * Only on open: a message that arrives while he reads older ones never moves him (the Threads list
 * keeps the card he reads where it is, useThreadsHold.ts; the letter reader says "New reply").
 */
import { useLayoutEffect, type RefObject } from 'react';

/** The nearest box above `el` that scrolls vertically (the rail's or the session pane's body). */
export function scrollBoxOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === 'auto' || y === 'scroll') return p;
  }
  return null;
}

/** A box that scrolls by itself and has more than it shows. */
const scrollsItself = (el: HTMLElement): boolean => {
  const y = getComputedStyle(el).overflowY;
  return (y === 'auto' || y === 'scroll') && el.scrollHeight > el.clientHeight + 1;
};

/** Put a box that scrolls by itself at its end. */
export function scrollToEnd(el: HTMLElement): void {
  el.scrollTop = el.scrollHeight;
}

/**
 * Show `list`'s newest message: its own scroll at its end, or, inline, the box around it scrolled
 * down just until the last item's bottom is in view (never up). Returns whether anything moved.
 */
export function openAtNewest(list: HTMLElement | null): boolean {
  if (!list) return false;
  if (scrollsItself(list)) { const was = list.scrollTop; scrollToEnd(list); return list.scrollTop !== was; }
  const last = list.lastElementChild as HTMLElement | null;
  const box = scrollBoxOf(list);
  if (!last || !box) return false;
  const need = last.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
  if (need <= 0) return false;
  box.scrollTop += need;
  return true;
}

/**
 * Open at the newest each time `open` turns true: before the first paint of the opened list, and
 * again a frame later once its text has laid out (a message's rich text grows after its first layout).
 */
export function useOpenAtNewest(ref: RefObject<HTMLElement | null>, open: boolean): void {
  useLayoutEffect(() => {
    if (!open) return;
    openAtNewest(ref.current);
    const id = requestAnimationFrame(() => openAtNewest(ref.current));
    return () => cancelAnimationFrame(id);
  }, [open, ref]);
}
