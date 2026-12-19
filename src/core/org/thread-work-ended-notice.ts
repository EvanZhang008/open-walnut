/**
 * The notice of a thread whose work ended (experiment `threads_work_ended_tell`, the rule in
 * thread-work-ended.ts): its own notice, sent by the first pass of the thread reminder that finds
 * the end (thread-recheck.ts runThreadRecheck), alone on that pass, never a line inside the overdue note. One line per
 * ended work (thread-recheck.ts endedLine: which thread, what ended, what to do), then the ending
 * every thread note has (THREADS_WRITE_END). An overdue line never stands in for it: a thread that
 * also owes him an answer is told of the end with that answer first (the line's `owed` form), and
 * the overdue note of the same pass leaves that thread out. Pure.
 */
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { THREADS_WRITE_END } from '../../lib/turn-end-marker.js';

/** The notice's outcome (sessions/wake-policy.ts NOTICE_WAKES): its own, so nothing reads it as the overdue note. */
export const WORK_ENDED_OUTCOME = 'thread-work-ended';

/** The body: the lines as given, one per ended work, then the shared ending. Pure. */
export function workEndedBody(lines: readonly string[]): string {
  return [...lines, THREADS_WRITE_END].join('\n');
}

/** The notice as it goes in: a notification under the threads' own sender, as the overdue note is. Pure. */
export function workEndedMessage(lines: readonly string[]): string {
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: threads', outcome: WORK_ENDED_OUTCOME, note: lines.length > 1 ? 'the work of threads ended' : 'the work of a thread ended' },
    body: workEndedBody(lines),
  });
}
