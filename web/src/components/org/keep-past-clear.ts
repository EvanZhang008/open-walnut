/**
 * What he is reading stays where it stands as his Clear all folds the greyed cards and messages
 * (threads_ack_clear; 2026-12-23, QA: he stood at the end of a long greyed answer with the next one in view,
 * and the fold took both 2200 px up and out of sight). The list's own keeper holds the part he pressed in, which is
 * the greyed one that goes: it is told to hold the first thing in view that this clear leaves as it is.
 */
import { holdInBox, scrollerOf } from '@/hooks/scroll-jump';
import { CARD_ROWS } from './leave-motion-parts';

/** In the Time view one he answered or read before folds with this clear too, though no press of his greys it any more (ThreadTimeList.tsx useKept). */
const GREYED = '[data-ack-stay], [data-ack-stay-box], .thread-time-item.is-greyed';
/** Every message of a card, one with no Acknowledge too. */
const MESSAGES = '[data-testid="org-thread-entry"]';

/** The first card of `list` with its top in view, or message with any of it in view, that is not greyed. */
function firstLeftInView(list: Element, leaving: ReadonlySet<string>): Element | undefined {
  const view = list.getBoundingClientRect();
  return [...list.querySelectorAll<HTMLElement>(`${CARD_ROWS}, ${MESSAGES}`)].find((el) => {
    if (el.closest(GREYED) || leaving.has(el.closest<HTMLElement>(CARD_ROWS)?.dataset.threadId ?? '')) return false;
    const { top, bottom, height } = el.getBoundingClientRect();
    return height > 0 && (el.matches(CARD_ROWS) ? top >= view.top : bottom > view.top) && top < view.bottom;
  });
}

/** Just before his Clear all is drawn. `from`: the key he pressed; `leaving`: the cards it lets go. */
export function holdPastClear(from: Element | undefined, leaving: ReadonlySet<string>): void {
  const list = from && scrollerOf(from);
  const stays = list ? firstLeftInView(list, leaving) : undefined;
  if (list && stays) holdInBox(list, { el: stays });
}
