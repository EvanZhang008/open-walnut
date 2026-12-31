/**
 * How long, and how many, messages that can wait are held before they go on their own: one place for
 * both holds, so they read the same: at most 15 minutes, or until 10 wait, whichever comes first.
 *  - the cold hold (cold-hold.ts): rows held for a cold session's next wake;
 *  - quiet notes (quiet-notes.ts: a session's task_send wake=false note, a script's no-reply note):
 *    held for the target's next message, they go on their own by QUIET_NOTE_BATCH
 *    (held-notices-store.ts batchDue, held-notices-sweep.ts deliverDueQuietNotes).
 * A leaf module (no imports), so the held-notices store reads it without a cycle.
 */

/**
 * The longest a message waits for a cold session's next wake, and the quiet lap's max hold. Held
 * messages reach their max hold far more often than something else wakes the session first, so a
 * longer hold saves more wakes but delivers news later. 15 minutes accepts more wakes so that news
 * arrives soon. A task's own trigger fire or wait clock is never held: a timer must reach its
 * session on time.
 */
export const COLD_HOLD_MAX_MS = 15 * 60_000;

/**
 * The holds' lap (cold-hold.ts), and how far ahead of a hold's end it sends. 15 minutes is the most a
 * message waits, so a lap sends what would reach it before the lap after next: a lap that only took
 * what was already due would deliver notes up to a lap late, and later still when a server restart
 * loses a lap.
 */
export const HOLD_LAP_MS = 60_000;
export const HOLD_EARLY_MS = 2 * HOLD_LAP_MS;
/** The first lap this long after it is armed (a restart kept what waits, and its clock ran on meanwhile). */
export const HOLD_FIRST_LAP_MS = 30_000;
/** A lap that left something due behind (its cap of session starts) is followed by the next this soon. */
export const HOLD_CAPPED_LAP_MS = 15_000;

/** A cold session's held rows all go once this many are held. */
export const COLD_HOLD_MAX_COUNT = 10;

/**
 * When the quiet notes held for one target go on their own, all of them in one message: once the
 * oldest waited `afterMs`, or `count` of them wait (every sender together), whichever comes first.
 * The same numbers as the cold hold. Walnut's own notices and a sender's tells never count and never
 * go alone; a batched notice (org/direction-notice.ts) keeps its own rule.
 */
export const QUIET_NOTE_BATCH: Readonly<{ afterMs: number; count: number }> = Object.freeze({
  afterMs: COLD_HOLD_MAX_MS,
  count: COLD_HOLD_MAX_COUNT,
});

/**
 * COLD_HOLD_MAX_MS decides only when a held thing goes. What a wait sets off besides has its own
 * 60-minute base, so a shorter hold does not shorten it:
 *  - TELL_AFTER_BASE_MS: a note's sender is told it is not delivered yet once it waited its reason's
 *    `tellAfter` times this (held-notices-sweep.ts QUIET_WAITS, waitOn, park, the failing look), a
 *    tell no live session took is tried again this long after, and the tell names it;
 *  - RIDER_DROP_AFTER_MS: Walnut's own notices held for a session whose task is complete are dropped
 *    once they waited this long (held-notices-sweep.ts dropRidersOfComplete).
 */
export const TELL_AFTER_BASE_MS = 60 * 60_000;
export const RIDER_DROP_AFTER_MS = 60 * 60_000;
