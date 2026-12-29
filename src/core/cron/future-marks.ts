/**
 * Marks of the past that lie in the future: a job's state says when something happened, so a time
 * later than now is wrong, whoever wrote it (a process whose clock was moved, a host whose clock ran
 * ahead before it was set). Kept, it freezes what compares against it: a check older than `lastCheck` is
 * ignored, a notice already told "then" is not told again (2026-12-28: 93 triggers stopped recording
 * their checks, and would have told nobody of a run of failures, for five days).
 *
 * Asked at every read of the store. By the field's name, so a new `...AtMs` or `...SinceMs` is covered
 * without a word here; NEXT_MARKS names the ones that are plans, not marks.
 */
import type { CronJobState } from './types.js';

/** A host's clock may run this far ahead of ours before its times count as wrong. */
export const FUTURE_MARK_SLACK_MS = 10 * 60_000;
/** Times that are meant to be ahead of now. */
export const NEXT_MARKS: ReadonlySet<string> = new Set(['nextRunAtMs']);
const PAST_MARK = /(?:At|Since)Ms$/;

type Bag = Record<string, unknown>;

/** `at` is later than now by more than a clock's slack: no moment something happened at. */
export function aheadOfNow(at: unknown, nowMs: number): boolean {
  return typeof at === 'number' && at > nowMs + FUTURE_MARK_SLACK_MS;
}

/**
 * Sets every mark of the past later than now to now; true when it changed something. Set, not removed: a clock
 * moved BACK makes true times look ahead, and then what they say (it ran, it was told, it is paused since) stays.
 * Left alone: the logs (their rows age out; what reads a mark from one asks aheadOfNow first), and `fireRetry.lastTryAtMs`, whose reader ignores a later one.
 */
export function clampFutureMarks(state: CronJobState, nowMs: number): boolean {
  const ahead = (v: unknown): boolean => aheadOfNow(v, nowMs);
  let changed = false;
  const bag = state as unknown as Bag;
  for (const [key, value] of Object.entries(bag)) {
    if (ahead(value) && PAST_MARK.test(key) && !NEXT_MARKS.has(key)) { bag[key] = nowMs; changed = true; }
  }
  // The latest check goes instead: at "now" it would still shut out one that ran a moment ago and is on its way.
  if (ahead(state.lastCheck?.atMs)) { delete state.lastCheck; changed = true; }
  for (const [id, at] of Object.entries(state.dueFired ?? {})) {
    if (ahead(at)) { state.dueFired![id] = nowMs; changed = true; }
  }
  return changed;
}
