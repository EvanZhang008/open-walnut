/**
 * What he is reading stays where it stands as his Clear all folds the greyed cards and messages
 * (threads_ack_clear; 2026-12-23, QA: he stood at the end of a long greyed answer with the next one in view,
 * and the fold took both 2200 px up and out of sight). The list's own keeper holds the part he pressed in, which is
 * the greyed one that goes: it is told to hold the first thing in view that this clear leaves as it is.
 */
import { holdInBox, scrollerOf } from '@/hooks/scroll-jump';
import { CARD_ROWS } from './leave-motion-parts';
import { bringUnderBar, listBarOf, shownUnderBar } from './thread-focus';

/** In the Time view one he answered or read before folds with this clear too, though no press of his greys it any more (ThreadTimeList.tsx useKept). */
const GREYED = '[data-ack-stay], [data-ack-stay-box], .thread-time-item.is-greyed';
/** Every message of a card, one with no Acknowledge too. */
const MESSAGES = '[data-testid="org-thread-entry"]';

/** A thread's card, or an item of the Time view. */
const ROWS = `${CARD_ROWS}, .thread-time-item`;

/** The first card or item of `list` with its top in view, or message with any of it in view, that is not greyed. */
function firstLeftInView(list: Element, leaving: ReadonlySet<string>): Element | undefined {
  const view = list.getBoundingClientRect();
  return [...list.querySelectorAll<HTMLElement>(`${ROWS}, ${MESSAGES}`)].find((el) => {
    if (el.closest(GREYED) || leaving.has(el.closest<HTMLElement>(CARD_ROWS)?.dataset.threadId ?? '')) return false;
    const { top, bottom, height } = el.getBoundingClientRect();
    return height > 0 && (el.matches(ROWS) ? top >= view.top : bottom > view.top) && top < view.bottom;
  });
}

/** Just before his Clear all is drawn. `from`: the key he pressed; `leaving`: the cards it lets go. */
export function holdPastClear(from: Element | undefined, leaving: ReadonlySet<string>): void {
  const list = from && scrollerOf(from);
  // An item of the Time view stays, as its line, where he pressed, its head in view below the bar. The one before it, when it
  // stays as it is, holds for both: a line stands closer under a line, and all above would come down by that much.
  const line = list && from.closest<HTMLElement>('.thread-time-item');
  const root = line?.closest('.org-threads'), bar = root && listBarOf(root);
  const top = list ? (bar ?? list).getBoundingClientRect()[bar ? 'bottom' : 'top'] : 0;
  const before = line?.previousElementSibling;
  const stays = line && line.getBoundingClientRect().top >= top
    ? (before && !before.matches(GREYED) && !leaving.has((before as HTMLElement).dataset.threadId ?? '') && before.getBoundingClientRect().bottom > top ? before : line)
    : list ? firstLeftInView(list, leaving) : undefined;
  if (list && stays) holdInBox(list, { el: stays });
  if (stays || !from) return;
  // Nothing in view stays (one taller than the view): in the Time view its line stands where it was, and is what he sees next.
  // One that stays a card (his words still in it, its task at work) moves only when none of it is in sight.
  const pressed = line ?? from.closest<HTMLElement>(CARD_ROWS);
  const threads = pressed?.closest('.org-threads.is-by-time');
  if (pressed && threads) requestAnimationFrame(() => {
    const row = pressed.isConnected ? pressed : [...threads.querySelectorAll<HTMLElement>(CARD_ROWS)].find((el) => el.dataset.threadId === pressed.dataset.threadId);
    if (row && !shownUnderBar(threads, row)[row.matches('.is-line, .org-thread-folded') ? 'top' : 'any']) bringUnderBar(threads, row);
  });
}
