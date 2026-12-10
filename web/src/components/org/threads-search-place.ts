/**
 * Where a Threads list stands for its search (useThreadsViewSearch.ts): the first card in its view and
 * that card's place on screen, read as the search starts covering the list, and the one write that
 * puts the list back there as it ends (2026-12-10, QA: closing the search with Esc left a scrolled
 * list 56 to 81 px from where it stood, a scroll position saved and written back as a number while the
 * field's row came and went above the list).
 *
 * The place is the card, not the number: a scroll position means another place once the box above the
 * list changed height or the list's own room moved, the card on screen is what he sees.
 */
import { THREAD_CARD_ROWS, threadRowKey } from './useThreadsHold';

export interface ListPlace {
  /** The first card in view (its thread in its group), null when the list draws none. */
  key: string | null;
  /** That card's top on screen (viewport y) when the place was read. */
  y: number;
  /** The box's scroll then: the place of a list with no card. */
  scrollTop: number;
}

/** Where `scroller`'s list stands now. */
export function placeOf(scroller: HTMLElement): ListPlace {
  const edge = scroller.getBoundingClientRect().top;
  for (const card of Array.from(scroller.querySelectorAll(THREAD_CARD_ROWS))) {
    const r = card.getBoundingClientRect();
    if (r.height > 0 && r.bottom > edge) return { key: threadRowKey(card), y: r.top, scrollTop: scroller.scrollTop };
  }
  return { key: null, y: 0, scrollTop: scroller.scrollTop };
}

function cardOf(scroller: HTMLElement, key: string): Element | null {
  for (const card of Array.from(scroller.querySelectorAll(THREAD_CARD_ROWS))) {
    if (threadRowKey(card) === key && card.getClientRects().length > 0) return card;
  }
  return null;
}

/** Puts the list back at `place`: its card at the same y on screen (a card gone since: the scroll it had). */
export function restorePlace(scroller: HTMLElement, place: ListPlace): void {
  const card = place.key ? cardOf(scroller, place.key) : null;
  const to = card ? scroller.scrollTop + card.getBoundingClientRect().top - place.y : place.scrollTop;
  if (Math.abs(to - scroller.scrollTop) >= 0.5) scroller.scrollTop = to;
}
