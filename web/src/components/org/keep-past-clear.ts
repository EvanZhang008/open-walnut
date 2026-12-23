/**
 * What he is reading stays where it stands as his Clear all folds the greyed cards and messages above it
 * (threads_ack_clear; 2026-12-23, QA: he stood at the end of a long greyed answer with the next one in view,
 * and the fold took both 2200 px up and out of sight). The list's own keeper holds the row he reads, which is
 * the greyed one that goes: here it is the first row in view that this clear leaves as it is.
 */
import { keepAt, scrollerOf } from '@/hooks/scroll-jump';
import { CARD_ROWS } from './leave-motion-parts';

const GREYED = '[data-ack-stay], [data-ack-stay-box]';
/** Every message of a card, one with no Acknowledge too. */
const MESSAGES = '[data-testid="org-thread-entry"]';

/** The first message or card of `list` that starts in view and is not greyed. */
function firstLeftInView(list: Element, leaving: ReadonlySet<string>): Element | undefined {
  const view = list.getBoundingClientRect();
  return [...list.querySelectorAll<HTMLElement>(`${CARD_ROWS}, ${MESSAGES}`)].find((el) => {
    if (el.closest(GREYED) || leaving.has(el.closest<HTMLElement>(CARD_ROWS)?.dataset.threadId ?? '')) return false;
    const { top, height } = el.getBoundingClientRect();
    return height > 0 && top >= view.top && top < view.bottom;
  });
}

/** Runs `clear` (its state set) with what he reads past it kept in place. `from`: the key he pressed; `leaving`: the cards it lets go. */
export function clearInPlace(from: Element | undefined, leaving: ReadonlySet<string>, clear: () => void): void {
  const list = from && scrollerOf(from);
  const row = list ? firstLeftInView(list, leaving) : undefined;
  const top = row?.getBoundingClientRect().top;
  clear();
  // React draws a press's state in the microtask it queued just now: this one runs after it, before the frame is painted.
  queueMicrotask(() => {
    if (row?.isConnected && top !== undefined) keepAt(row, top);
  });
}
