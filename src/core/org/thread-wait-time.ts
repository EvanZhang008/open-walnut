/**
 * A session's waiting is a snooze (2026-12-24, the user: wait and snooze are the same, a session and a
 * person both use it, and when it runs out the session is told to look again). So a thread a session leaves
 * waiting (pending) always has a time: the one it gave (thread_update `snooze`, a card line's `until`), the
 * one that still runs, or WAIT_HOURS from now. At that time the session is woken (thread-snooze-wake.ts), so
 * nothing waits with nobody to look at it.
 *
 * Asked by the store for every write that is a session's own word (threads-store.ts: a thread_create or
 * thread_update of its own, a card line, a line of its status answer), whatever door it came through. Not a
 * wait of the session's: a write of Walnut's own that sets a thread aside, one that waits while another task
 * asks him, one folded under a new decision, one whose work the node says goes on (ackPlaced). A thread that
 * waits since before this rule has no time until its next such write, so no crowd of sessions wakes at once.
 */
import { snoozeDueAt } from './thread-snooze-times.js';
import type { OrgThread, ThreadPatch, ThreadWriter } from './threads-model.js';

/** How long a wait lasts that was given no time. */
export const WAIT_HOURS = 4;
const WAIT_MS = WAIT_HOURS * 60 * 60_000;

/** The time `t`'s snooze still has to run at `nowMs`, or null: none, over, or ended by news. Pure. */
export function waitRuns(t: OrgThread, nowMs: number): string | null {
  const due = snoozeDueAt(t);
  return due !== null && !t.snoozed!.ended && due > nowMs ? t.snoozed!.until : null;
}

/**
 * `t` as a session's write at `at` leaves it (`was`: before the write). Waiting, it has a time. Back at work after a
 * wait, that wait is over, else his page reads Snoozed while the work goes on. Itself when neither. Pure.
 */
export function withWaitTime(t: OrgThread, by: ThreadWriter, at: string, was?: OrgThread): OrgThread {
  if (!by.startsWith('task:') || t.closed || t.movedTo || t.mergedInto) return t;
  if (was?.state === 'pending' && t.state === 'working' && t.snoozed?.by === by && t.snoozed.at === was.snoozed?.at) {
    const { snoozed: _over, ...atWork } = t;
    return atWork;
  }
  if (t.state !== 'pending') return t;
  if (t.askOwner || t.foldedUnder || t.ackPlaced?.to === 'working' || waitRuns(t, Date.parse(at))) return t;
  return { ...t, snoozed: { until: new Date(Date.parse(at) + WAIT_MS).toISOString(), at, by } };
}

/** What the call that left `t` waiting with no time is answered (`patch`: what it asked), or none. Pure. */
export function waitNote(t: OrgThread, patch: Pick<ThreadPatch, 'snooze'>, by: ThreadWriter): string | undefined {
  if (patch.snooze?.trim() || !by.startsWith('task:') || t.state !== 'pending' || t.closed || t.snoozed?.by !== by || t.snoozed.at !== t.updatedAt) return undefined;
  return `No time given: you are woken in ${WAIT_HOURS} h (${t.snoozed.until}) to look at it again. Give snooze ("2d") to choose the time.`;
}
