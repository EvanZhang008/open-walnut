/**
 * How long a turn's end may hold its card lines before it writes them (reply-card-held.ts). One leaf,
 * no imports, so the web's live card (web/src/components/org/card-stream-model.ts) waits by the very
 * numbers the server holds with, never a second guess of them (review round 2, L2).
 */

/** The turn's end waits this moment for the Stop check still running, for the lines it read. */
export const CHECK_WAIT_MS = 800;
/** By when a turn's card lines are written at the latest, counted from its end: that wait, then its write behind an earlier turn's, on a slow machine. */
export const TURN_CARDS_WRITTEN_MS = CHECK_WAIT_MS + 16_000;
