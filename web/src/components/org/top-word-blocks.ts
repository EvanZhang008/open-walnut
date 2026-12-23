/**
 * The blocks of a card's words that give way in the top of a chat, one list for both readers: the
 * room's fit (SessionActionStrip floorWords keeps each one's floor of lines) and the fade with "Show
 * all" (TopThread useClippedWords marks a block with more below its end). A block in one and not the
 * other was drawn cut with no fade and no way named to read it (review round 2, S2: the entries list
 * and the reply box). Ratchet: tests/web/top-word-blocks.test.ts.
 */
export const TOP_WORD_BLOCKS = [
  '.org-thread-summary', '.org-thread-entries', '.org-thread-desc', '.org-thread-unread', '.org-thread-conversation', '.ask-card-detail', '.org-thread-decision-words',
] as const;

/** The list as one selector list. */
export const TOP_WORD_BLOCKS_SELECTOR = TOP_WORD_BLOCKS.join(', ');
