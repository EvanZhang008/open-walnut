/**
 * What is being read stays where it stands as Clear all folds the greyed cards and messages
 * (threads_ack_clear): when the end of a long greyed answer and the next one are both in view,
 * the fold would otherwise move both out of sight. The list's own keeper holds the part that was pressed in, which is
 * the greyed one that goes: it is told to hold the first thing in view that this clear leaves as it is.
 */
import { holdInBox, keepAt, placeInList, scrollerOf } from '@/hooks/scroll-jump';
import { CARD_ROWS } from './leave-motion-parts';
import { DONE_OPEN } from './ack-stay-release';
import { barEndOf, bringUnderBar, shownUnderBar } from './thread-focus';

/** In the Time view one answered or read before folds with this clear too, though no press greys it any more (ThreadTimeList.tsx keptOf). */
const GREYED = `[data-ack-stay], [data-ack-stay-box], .thread-time-item.is-greyed, [${DONE_OPEN}]`;
/** Every message of a card, one with no Acknowledge too. */
const MESSAGES = '[data-testid="org-thread-entry"]';

/** A head cut by the bar this much is still read (px): over its name there is the item's own edge. */
const CUT = 16;

/** A Request's own parts: the user's words in it, and each message to the user a clear leaves whole. Held by its top, a Request taller than the view would move the part being read when an answer above that part folds. */
const PARTS = '.org-request-top, [data-testid="org-request-response"]:not([data-read])';
/** What the clear key stands on: a thread's card, or an item of the Time view. */
export const CLEAR_ROWS = `${CARD_ROWS}, .thread-time-item`;

/** The first card or item of `list` with its top in view, or message with any of it in view, that is not greyed. A Request is held by its parts. */
function firstLeftInView(list: Element, leaving: ReadonlySet<string>): Element | undefined {
  const view = list.getBoundingClientRect();
  return [...list.querySelectorAll<HTMLElement>(`${CLEAR_ROWS}, ${MESSAGES}, ${PARTS}`)].find((el) => {
    if (el.closest(GREYED) || leaving.has(el.closest<HTMLElement>(CARD_ROWS)?.dataset.threadId ?? '')) return false;
    const { top, bottom, height } = el.getBoundingClientRect();
    if (!height || top >= view.bottom) return false;
    if (el.matches(CLEAR_ROWS)) return top >= view.top;
    // A Request whose name is pinned has its top out of sight behind the heads, and a part of it is in view below that name.
    const name = el.closest('.is-request')?.querySelector('.org-request-title')?.getBoundingClientRect();
    if (el.matches('.is-request')) return top >= view.top && (!name || name.top - top < 4);
    return bottom > Math.max(view.top, name?.bottom ?? view.top);
  });
}

/** Just before Clear all is drawn. `from`: the pressed key; `leaving`: the cards it lets go. */
export function holdPastClear(from: Element | undefined, leaving: ReadonlySet<string>): void {
  const list = from && scrollerOf(from);
  // An item or a card of the Time view stays, as its line, where the press was, its head in view below the bar, so that a card's name
  // does not come down to its foot and take the one above with it. The one before it, when it
  // stays as it is, holds for both: a line stands closer under a line, and all above would come down by that much.
  const line = list && from.closest<HTMLElement>(`.thread-time-item, .is-by-time :is(${CARD_ROWS})`);
  const root = line?.closest('.org-threads');
  const top = list ? (root && barEndOf(root)) ?? list.getBoundingClientRect().top : 0;
  const before = line?.previousElementSibling;
  const stays = line && line.getBoundingClientRect().top >= top - CUT
    ? (before && !before.matches(GREYED) && !leaving.has((before as HTMLElement).dataset.threadId ?? '') && before.getBoundingClientRect().bottom > top ? before : line)
    : list ? firstLeftInView(list, leaving) : undefined;
  if (list && stays) holdInBox(list, { el: stays });
  // In the Time view it stands to the pixel, whatever folds above the view in the same draw and the next.
  if (line && (stays === line || stays === before)) {
    const el = stays as HTMLElement, was = el.getBoundingClientRect().top, at = placeInList(el, el === line ? Math.max(was, top) : was), id = el.dataset.threadId ?? '';
    requestAnimationFrame(() => { const now = el.isConnected ? el : root?.querySelector(`:is(${CARD_ROWS})[data-thread-id="${CSS.escape(id)}"]`); if (now) keepAt(now, at); });
  }
  if (stays || !from) return;
  // Nothing in view stays (one taller than the view): in the Time view its line stands where it was, and is what shows next.
  // One that stays a card (the user's words still in it, its task at work) moves only when none of it is in sight.
  const pressed = line ?? from.closest<HTMLElement>(CARD_ROWS);
  const threads = pressed?.closest('.org-threads.is-by-time');
  if (pressed && threads) requestAnimationFrame(() => {
    const row = pressed.isConnected ? pressed : [...threads.querySelectorAll<HTMLElement>(CARD_ROWS)].find((el) => el.dataset.threadId === pressed.dataset.threadId);
    if (row && !shownUnderBar(threads, row)[row.matches('.is-line, .org-thread-folded') ? 'top' : 'any']) bringUnderBar(threads, row);
  });
}
