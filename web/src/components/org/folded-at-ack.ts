/**
 * What he acknowledged is one line at once, a message of a card (thread-box-line.tsx) and a whole card
 * (thread-fold.tsx) alike. What stands under it keeps its place while it is in his view, as far as the list can
 * scroll by the room given up, so the next thing he reads is where it was. At the list's start there is nothing
 * to scroll by, and what is under it moves up.
 * With nothing under it in his view (a long answer acknowledged before its end) the line itself is what he keeps:
 * where its top stood, or at the top of his view when that was scrolled away. Held by a place out of his view, the
 * list ran up to its start and the line, its Undo with it, ended below the view (2026-12-23, QA on a phone).
 */
import { useLayoutEffect, useRef } from 'react';
import { keepAt, scrollerOf } from '@/hooks/scroll-jump';
import { viewOf } from '@/utils/clip-ancestors';
import { pinnedOf } from './keys-below';

/** The first thing drawn under `el` in its list. */
function under(el: Element): Element | null {
  const list = scrollerOf(el);
  for (let at: Element | null = el; at && at !== list; at = at.parentElement) {
    for (let next = at.nextElementSibling; next; next = next.nextElementSibling) if (next.getBoundingClientRect().height > 0) return next;
  }
  return null;
}

/** What to keep where, as `li` folds: what is under it, or with that out of his view the line `li` becomes (`el` null). */
function placeOf(li: HTMLElement): { el: Element | null; top: number } {
  const card = li.closest<HTMLElement>('.org-thread'), view = viewOf(li), own = card !== li;
  // Over a message its card's name and last rows stay pinned; a card takes its own away with it.
  const { head, foot } = card && own ? pinnedOf(card) : { head: 0, foot: Infinity };
  const el = under(li), top = el?.getBoundingClientRect().top ?? Infinity;
  if (el && top < Math.min(view.bottom, foot)) return { el, top };
  const over = view.top + (card ? parseFloat(getComputedStyle(card).getPropertyValue('--head-top')) || 0 : 0) + head;
  return { el: null, top: Math.max(over, li.getBoundingClientRect().top) };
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
 * Keeps what is under the thing `on` folds where it is, or its line (placeOf). Its place is read in the render that folds it, while the
 * page still shows it whole, so his press draws the line at once: read after a first draw, every press drew the
 * card twice (2026-12-23, tests/web/threads-pane-press-draws.test.ts). `mark` is in what folds, or is it.
 */
export function useKeptUnder(on: boolean, mark: { current: HTMLElement | null }): void {
  const drawn = useRef(on);
  const keep = useRef<ReturnType<typeof placeOf> | null>(null);
  if (on && !drawn.current && !keep.current) {
    const li = mark.current?.closest('li');
    keep.current = li ? placeOf(li) : null;
  }
  useLayoutEffect(() => {
    drawn.current = on;
    const k = keep.current;
    keep.current = null;
    // The line is a row of its own, drawn in this render.
    const el = k && (k.el ?? mark.current?.closest('li'));
    if (on && el?.isConnected) keepAt(el, k!.top);
  }, [on]);
}
