/**
 * A click on the title of a thread that was merged into this card shows what came from it: his messages
 * and their answers stand on this very card, so they come into view here, marked a moment as a card asked
 * for is (thread-focus.ts). Opening the thread by its id would open the card he is on a second time, for a
 * merged thread's id names the thread it went into (2026-12-25, a walk of the page).
 */
import { CARD_HEAD, FOCUS_MARK_MS, bringUnderBar } from './thread-focus';

/** On a box of the card whose messages came with a merge: the threads they were in (fromThreads). */
export const FROM_THREAD = 'data-merged-from';
/** The threads the messages of these boxes came from by a merge, as that attribute's words. Pure. */
export const fromThreads = (boxes: ReadonlyArray<{ messages: ReadonlyArray<{ mergedFrom?: string }> }>): string | undefined =>
  [...new Set(boxes.flatMap((b) => b.messages.flatMap((m) => m.mergedFrom ?? [])))].join(' ') || undefined;
const GAP = 8;
let unmark: (() => void) | null = null;

/** Shown and marked on the card `from` is on; false: nothing on that card came from the thread, so the click opens it as any link does. */
export function showMergedHere(threadId: string, from: Element | null): boolean {
  const card = from?.closest<HTMLElement>('[data-testid=org-thread]');
  const boxes = card ? [...card.querySelectorAll<HTMLElement>(`[${FROM_THREAD}~="${CSS.escape(threadId)}"]`)].filter((el) => el.getClientRects().length > 0) : [];
  if (!card || !boxes.length) return false;
  unmark?.();
  // Below the card's head, which stays pinned over its messages (under the list's bar row, where one is pinned).
  const head = card.querySelector(CARD_HEAD);
  const over = head ? (parseFloat(getComputedStyle(head).top) || 0) + head.getBoundingClientRect().height + GAP : GAP;
  bringUnderBar(card, boxes[0]!, over);
  for (const el of boxes) el.classList.add('is-focused');
  const end = window.setTimeout(() => unmark?.(), FOCUS_MARK_MS);
  unmark = () => {
    window.clearTimeout(end);
    for (const el of boxes) { el.classList.remove('is-focused'); el.style.scrollMarginTop = ''; }
    unmark = null;
  };
  return true;
}
