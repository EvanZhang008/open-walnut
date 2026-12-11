/**
 * The page's own monotonic clock (ms since the page opened; 2026-12-11). Two moments that both happen
 * on this page, a threads read leaving it and a card's live words reaching it, are ordered on this
 * clock, never on serverNow(): that estimate is reset by every host-status frame and carries its
 * delivery delay, so under load it swings by hundreds of ms, more than the gap between his send and
 * the session's first words (card-live-hold.ts). Read it in a handler, a timer or at a request's
 * start, never at render or in a useMemo.
 */
export const pageNow = (): number => performance.now();

/**
 * Whether page-clock moment `at` (null: none) is strictly after `since`. A tie is not after: the two
 * instants cannot be told apart, so the page asks one more read rather than guess.
 */
export const isAfter = (at: number | null, since: number): boolean => at !== null && at > since;
