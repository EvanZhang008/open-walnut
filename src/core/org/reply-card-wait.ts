/**
 * How long a turn's end may hold its card lines before it writes them (reply-card-held.ts). One leaf,
 * no imports, so the web's live card (web/src/components/org/card-stream-model.ts) waits by the very
 * numbers the server holds with, never a second guess of them (review round 2, L2).
 */

/** A decision's exact-words read: the call's hard cap on every channel (card-whole.ts re-exports it). */
export const WHOLE_CAP_MS = 8_000;
/** The turn's end waits this moment for the Stop check still running, for the lines it read. */
export const CHECK_WAIT_MS = 800;
/** By when a turn's card lines are written at the latest, counted from its end: that wait, the Done check's (done-has-result.ts DONE_TURN_WAIT_MS, under one cap), then a decision's own read. */
export const TURN_CARDS_WRITTEN_MS = CHECK_WAIT_MS + 2 * WHOLE_CAP_MS;
