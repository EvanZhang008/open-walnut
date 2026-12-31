/** The decision's own words, fitted by themselves at one level (actions/top-give-way.ts). */
export const DECISION_WORDS_BLOCK = '.org-thread-decision-words';

/**
 * The blocks of a card's words that give way in the top of a chat, one list for both readers: the
 * room's fit (SessionActionStrip floorWords keeps each one's floor of lines) and the fade with "Show
 * all" (TopThread useClippedWords marks a block with more below its end). A block in one and not the
 * other was drawn cut with no fade and no way named to read it (review round 2, S2: the entries list
 * and the reply box). Ratchet: tests/web/top-word-blocks.test.ts.
 */
export const TOP_WORD_BLOCKS = [
  '.org-thread-summary', '.org-thread-entries', '.org-thread-desc', '.org-thread-unread', '.org-thread-conversation', '.ask-card-detail', DECISION_WORDS_BLOCK,
] as const;

/** The list as one selector list. */
export const TOP_WORD_BLOCKS_SELECTOR = TOP_WORD_BLOCKS.join(', ');

/** What he answers with, held at the end of a card that is one scroller (top-thread.css data-one). */
const HELD_ROWS = '.org-thread-box-choices, .ask-card-answer, .org-thread-ask, .org-thread-follow, .org-thread-actions';

/**
 * In the least room the whole card is one scroller and its blocks stand at their full height, so no block says it is cut: do any of
 * its words end under the row held at the card's end, as it opens? The same answer wherever he scrolled it.
 */
export function wordsUnderHeldRow(top: HTMLElement): boolean {
  const card = top.closest('.session-top[data-one]') && top.querySelector<HTMLElement>('.top-thread-list > .org-thread');
  if (!card || card.scrollHeight - card.clientHeight <= 1) return false;
  const held = [...card.querySelectorAll<HTMLElement>(HELD_ROWS)].filter((r) => r.getClientRects().length && getComputedStyle(r).position === 'sticky');
  const end = Math.min(card.getBoundingClientRect().bottom, ...held.map((r) => r.getBoundingClientRect().top));
  return [...card.querySelectorAll<HTMLElement>(TOP_WORD_BLOCKS_SELECTOR)].some((b) => b.getClientRects().length > 0 && !!b.textContent?.trim()
    && !held.some((r) => b.contains(r)) && b.getBoundingClientRect().bottom + card.scrollTop > end + 1);
}
