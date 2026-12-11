/**
 * How long, and how many, messages that can wait are held before they go on their own: one place for
 * both holds, so they read the same (2026-12-11, the user on notes held up to 21 hours: "can we make
 * it fifteen minutes ... or ten messages": at most 15 minutes, or until 10 wait, whichever comes first).
 *  - the cold hold (cold-hold.ts): rows held for a cold session's next wake;
 *  - quiet notes (quiet-notes.ts: a session's task_send wake=false note, a script's no-reply note):
 *    held for the target's next message, they go on their own by QUIET_NOTE_BATCH
 *    (held-notices-store.ts batchDue, held-notices-sweep.ts deliverDueQuietNotes).
 * A leaf module (no imports), so the held-notices store reads it without a cycle.
 */

/**
 * The longest a message waits for a cold session's next wake, and the quiet lap's max hold. Picked at
 * first from the 11-08..15 week (report/sim_buffer.py over both hosts' wakes): held messages reach
 * their max hold far more often than something else wakes the session first, so the saving grows
 * with the hold: about $165 a week at 30 min, $290 at 60, $430 at 2 h; it was 60 minutes. A task's
 * own trigger fire or wait clock is never held (2026-11-18: a 20:00 timer reached its session an hour
 * late). The user's words of 2026-12-11 set it to 15 minutes: more wakes, accepted, for news that
 * never waits an hour.
 */
export const COLD_HOLD_MAX_MS = 15 * 60_000;

/** A cold session's held rows all go once this many are held (2026-12-11, the user: or 10 messages). */
export const COLD_HOLD_MAX_COUNT = 10;

/**
 * When the quiet notes held for one target go on their own, all of them in one message: once the
 * oldest waited `afterMs`, or `count` of them wait (every sender together), whichever comes first.
 * The same numbers as the cold hold. Walnut's own notices and a sender's tells never count and never
 * go alone; a batched notice (org/thread-below-notice.ts) keeps its own rule.
 */
export const QUIET_NOTE_BATCH: Readonly<{ afterMs: number; count: number }> = Object.freeze({
  afterMs: COLD_HOLD_MAX_MS,
  count: COLD_HOLD_MAX_COUNT,
});
