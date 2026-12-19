/**
 * A card's sticky actions row never covers a field he is using (2026-12-19, QA at 1440 and 390: with a
 * reply field low in a card taller than its list, the card's stuck row, "Acknowledge n replies" with
 * its tools (org-threads.css), lay over the field's Send, so a click on Send hit the row). Scroll
 * padding keeps a field the keyboard reaches above the row, but a click on the part of a field still in
 * sight scrolls nothing, and a field that grows as he types grows under the row.
 *
 * So when a reply field of a thread card takes the focus, and while he types in it, its whole box
 * (its words and its Send: ReplyComposer) is scrolled just above any row of that card stuck over it.
 * Only the card's own list moves, by exactly the overlap and a small gap, told to the list's keepers
 * as a scroll of his own (tellKeepers) and marked as the page's (markProgrammaticScroll), as the
 * boxes' Load earlier does. A field inside the stuck row itself (a task-below card's answer row) is
 * the row: never moved for it. Outside a thread card, or with no row stuck over it: nothing.
 */
import { scrollerOf, tellKeepers } from '@/hooks/scroll-jump';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';

/** The card's rows that stick at the list's bottom edge (org-threads.css: those holding "Acknowledge n replies"). */
const STICKY_ROWS = ':is(.org-thread-actions, .ask-card-answer):has(.org-thread-ack-all)';
/** Room kept between the field's bottom and the stuck row's top. */
const GAP = 8;

/** How far `field` lies under a row of its card stuck over it, in px (0: clear). Reads layout. */
export function stuckOverlap(field: Element): number {
  const card = field.closest('.org-thread');
  // Cheap when the card has no such row: the common case, every keystroke.
  if (!card?.querySelector('.org-thread-ack-all')) return 0;
  const r = field.getBoundingClientRect();
  let over = 0;
  for (const row of Array.from(card.querySelectorAll<HTMLElement>(STICKY_ROWS))) {
    if (row.contains(field) || getComputedStyle(row).position !== 'sticky') continue;
    const q = row.getBoundingClientRect();
    if (q.top < r.bottom && q.bottom > r.top) over = Math.max(over, r.bottom - q.top);
  }
  return over;
}

/** Scroll `field`'s list so the field is clear of its card's stuck row; nothing when it is clear already. */
export function clearOfStuckRow(field: HTMLElement | null): void {
  if (!field) return;
  const over = stuckOverlap(field);
  if (over <= 0) return;
  const box = scrollerOf(field);
  if (box) { tellKeepers(box); markProgrammaticScroll(box); box.scrollTop += over + GAP; }
}
