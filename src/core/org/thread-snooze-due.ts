/** When a snooze on a thread needs something done, read by the times kept in memory (thread-snooze-times.ts) and the rule of the times (thread-wait-time.ts). Pure. */
import { movedAway, type OrgThread } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';
import { newsSince } from './thread-view.js';

/** A wake recorded as on its way and not confirmed (a failed send, a restart before it) is tried again after this. */
export const SNOOZE_RETRY_MS = 10 * 60_000;

/** When there is something to do for the snooze on `t` (ms), or null: none set, ended early, or dealt with. Pure. */
export function snoozeDueAt(t: OrgThread): number | null {
  const s = t.snoozed;
  if (!s || t.closed || movedAway(t) || mergedAway(t) || newsSince(t, s.at)) return null;
  const until = Date.parse(s.until);
  if (!Number.isFinite(until)) return null;
  if (!s.ended) return until;
  return s.ended.pending ? Math.max(until, Date.parse(s.ended.at) + SNOOZE_RETRY_MS) : null;
}
