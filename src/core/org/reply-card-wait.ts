/**
 * How long a turn's end may hold its card lines before it writes them (reply-card-held.ts): the
 * Stop check's moment, then a decision line's write it waits for. One leaf, no imports, so the web's
 * live card (web/src/components/org/card-stream-model.ts) waits by the very numbers the server holds
 * with, never a second guess of them (review round 2, L2).
 */

/** A decision's whole-card read: the call's hard cap on every channel (card-whole.ts re-exports it). */
export const WHOLE_CAP_MS = 8_000;
/** The turn's end waits this moment for the Stop check still running. */
export const CHECK_WAIT_MS = 800;
/** And this long more while that check writes a decision line (its whole-card read, twice at most). */
export const STOP_WRITE_WAIT_MS = 2 * WHOLE_CAP_MS;
/**
 * By when a turn's card lines are written at the latest, counted from its end: the two waits above,
 * then the writes of the lines themselves, which may make one whole-card read of their own.
 */
export const TURN_CARDS_WRITTEN_MS = CHECK_WAIT_MS + STOP_WRITE_WAIT_MS + WHOLE_CAP_MS;
