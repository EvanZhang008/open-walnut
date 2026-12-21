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
 * On open, and while the opened list still grows for a moment after it (a picture loading): a
 * message that arrives while he reads older ones never moves him (the Threads list keeps the card
 * he reads where it is, useThreadsHold.ts; the letter reader says "New reply"). The letter reader's
 * pane keeps following its end for as long as he stays there (useThreadPane.ts): a reader's pane,
 * not an opened list, so it keeps its own follower and uses scrollToEnd from here.
 */
import { useLayoutEffect, type RefObject } from 'react';
import { jumpTo } from '@/hooks/scroll-jump';
import { READER_HOLD_INPUTS } from '@/utils/reader-hold-input';

/** The nearest box above `el` that scrolls vertically (the rail's or the session pane's body). */
export function scrollBoxOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === 'auto' || y === 'scroll') return p;
  }
  return null;
}

/**
 * How much of the top of a scrolling box a header drawn over it covers: its `scroll-padding-top`
 * (a see-through header the box scrolls under says so there, threads-only.css), else 0.
 */
export function coveredTop(box: HTMLElement): number {
  const px = parseFloat(getComputedStyle(box).scrollPaddingTop);
  return Number.isFinite(px) && px > 0 ? px : 0;
}

/** A box that scrolls by itself (its own overflow), whether or not it has more than it shows yet. */
const ownsScroll = (el: HTMLElement): boolean => {
  const y = getComputedStyle(el).overflowY;
  return y === 'auto' || y === 'scroll';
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
  if (ownsScroll(list) && list.scrollHeight > list.clientHeight + 1) { const was = list.scrollTop; scrollToEnd(list); return list.scrollTop !== was; }
  const last = list.lastElementChild as HTMLElement | null;
  const box = scrollBoxOf(list);
  if (!last || !box) return false;
  const need = last.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
  if (need <= 0) return false;
  box.scrollTop += need;
  return true;
}

/** How long a list just opened keeps its newest message in view while its content still grows (pictures, late rows). */
export const OPEN_SETTLE_MS = 3_000;

/**
 * Open `list` at its newest, and keep it there while what it shows still grows right after the open
 * (a picture that loads, a row that arrives), for at most `ms`. It stops the moment he moves the box
 * himself (a wheel, a touch, a key, a press in it, or a scroll up that was not this helper's), so a
 * reader who scrolled up is never moved. Returns the stop.
 */
export function keepAtNewest(list: HTMLElement, ms: number = OPEN_SETTLE_MS): () => void {
  openAtNewest(list);
  // The boxes it may move: its own scroll, and the one around it.
  const boxes = [ownsScroll(list) ? list : null, scrollBoxOf(list)].filter((b): b is HTMLElement => !!b);
  if (!boxes.length || typeof ResizeObserver === 'undefined') return () => {};
  const set = new Map(boxes.map((b) => [b, b.scrollTop]));
  let stopped = false;
  const again = () => { if (stopped) return; openAtNewest(list); for (const b of boxes) set.set(b, b.scrollTop); };
  const ro = new ResizeObserver(again);
  ro.observe(list);
  for (const c of Array.from(list.children)) ro.observe(c);
  // A row that arrives late is watched too.
  const mo = new MutationObserver((changes) => {
    for (const ch of changes) for (const n of Array.from(ch.addedNodes)) if (n instanceof Element) ro.observe(n);
    again();
  });
  mo.observe(list, { childList: true });
  const byHim = () => stop();
  // A scroll that went up from where this helper put it is his (keys, the scrollbar, find in page).
  const onScroll = (e: Event) => {
    const b = e.currentTarget as HTMLElement;
    if (b.scrollTop < (set.get(b) ?? 0) - 1) stop(); else set.set(b, b.scrollTop);
  };
  for (const b of boxes) {
    for (const type of READER_HOLD_INPUTS) b.addEventListener(type, byHim, { passive: true });
    b.addEventListener('scroll', onScroll, { passive: true });
  }
  const frame = requestAnimationFrame(again);
  const timer = setTimeout(() => stop(), ms);
  function stop() {
    if (stopped) return;
    stopped = true;
    ro.disconnect();
    mo.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    for (const b of boxes) {
      for (const type of READER_HOLD_INPUTS) b.removeEventListener(type, byHim);
      b.removeEventListener('scroll', onScroll);
    }
  }
  return stop;
}

/**
 * Open at the newest each time `open` turns true, before the first paint of the opened list, and keep it there while it settles (keepAtNewest).
 * `at`: the id of a message he asked to open it at (a card's You asked line, org/thread-reply-card.tsx):
 * that message is brought into view instead, the least scroll that shows it.
 */
export function useOpenAtNewest(ref: RefObject<HTMLElement | null>, open: boolean, at?: string | null): void {
  useLayoutEffect(() => {
    const list = ref.current;
    if (!open || !list) return;
    const target = at ? list.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(at)}"]`) : null;
    // His ask, up or down: the list's keeper takes it as his (jumpTo).
    if (target) { jumpTo(target, { block: 'nearest' }); return; }
    return keepAtNewest(list);
  }, [open, ref, at]);
}
