/**
 * The time a queued row was held where no delivery could take it, kept on the
 * row so its delivery wait leaves it out (providers/delivery-latency.ts).
 *
 * 2026-11-12, the send.resume health alarm at 6,926 s: a message to a task that
 * was moving to clouddev waited, parked under MOVE_HELD_REASON, from 15:12 to
 * 17:07 while four deploys cut the move short and it then failed; the resume
 * that delivered it took one second. A parked row is never delivered by itself
 * (a move, the end of a running turn, start recovery, a Stop, a dead letter
 * waiting for Retry), and a row a move takes out of the queue is in no queue at
 * all: neither wait is the delivery path's.
 *
 * Not left out: a start-recovery hold (START_RECOVERY_HELD_REASON). Its rows wait
 * for Walnut to start the session again after a start died, which is the resume
 * path's own retry.
 *
 * Every park goes through parkRow (a row parked again keeps its earlier hold),
 * every way a row leaves `parked` goes through leaveParked/leftParked, and a row
 * a move takes out of the queue is stamped `takenAt` and closed by closeTaken
 * when it is put back (tests/core/queue-held-spans-guard.test.ts holds both).
 * A row whose delivery was measured can come back to the queue: its CLI ended
 * before reading or answering it, a Stop set it aside, its pod's machine was lost.
 * It keeps its first `enqueuedAt`, which is its place in the queue. The time up to
 * then is no wait for its next delivery: the first one measured its part, and after
 * that the row was with the CLI. handedBack records it at the moment the CLI let go,
 * so a resume that is slow after that still counts, and only for a row noteMeasured
 * saw: one whose write failed goes on counting. That note is in memory: after a
 * restart such a row counts in full, which can ring the alarm but never hides a
 * slow send. A row made again elsewhere (queuedAgain) is known to have been delivered.
 *
 * The spans ride the queue file, so a hold across a restart is kept. Older
 * Walnut versions ignore the field.
 */

import type { QueuedMessage } from './session-queue-store.js';
import { START_RECOVERY_HELD_REASON } from './relay-fates.js';
import { folderWaitMark } from './sessions/folder-wait.js';

/** `again`: no hold, but the time up to when a row that was delivered before came back to the queue. */
export interface HeldSpan { start: number; end: number; again?: true }

/** The most spans a row keeps (newest last): a row is held a handful of times at most. */
export const HELD_SPANS_MAX = 16;

type Holdable = Pick<QueuedMessage, 'heldSpans'>;

function withSpan(spans: HeldSpan[] | undefined, start: number, end: number, again?: true): HeldSpan[] | undefined {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) return spans;
  const out = [...(spans ?? []), { start, end, ...(again ? { again } : {}) }];
  return out.length > HELD_SPANS_MAX ? out.slice(-HELD_SPANS_MAX) : out;
}

/** Record that `row` was held from `start` to `end` (ms), in place. */
export function addHeldSpan(row: Holdable, start: number, end: number, again?: true): void {
  const next = withSpan(row.heldSpans, start, end, again);
  if (next) row.heldSpans = next;
}

/** The most rows remembered as measured (oldest go first): a row comes back soon after, or never. */
const MEASURED_MAX = 2_000;
/** Row id to its `enqueuedAt`: the same id queued anew is another row, not measured yet. */
const measured = new Map<string, string>();

/** The delivery of these rows was measured (claude-code-session.ts logDeliveryLatency). */
export function noteMeasured(rows: ReadonlyArray<Pick<QueuedMessage, 'id' | 'enqueuedAt'>>): void {
  for (const r of rows) { measured.delete(r.id); measured.set(r.id, r.enqueuedAt); }
  for (const id of measured.keys()) {
    if (measured.size <= MEASURED_MAX) break;
    measured.delete(id);
  }
}

/** `row` is not with a CLI any more from `now`, in place: if its delivery was measured, the next one starts here. */
export function handedBack(row: Holdable & Pick<QueuedMessage, 'id' | 'enqueuedAt'>, now: number = Date.now()): void {
  const was = measured.get(row.id);
  measured.delete(row.id);
  if (was === row.enqueuedAt) addHeldSpan(row, Date.parse(row.enqueuedAt), now, true);
}

/**
 * `row` was delivered once and is queued again at `now`, in place: its next delivery is measured from
 * here. `first`: the place it takes, that of its first queueing (a row made for it now has a later one).
 */
export function queuedAgain(row: Holdable & Pick<QueuedMessage, 'id' | 'enqueuedAt' | 'seq'>, now: number = Date.now(), first?: Pick<QueuedMessage, 'enqueuedAt' | 'seq'>): void {
  if (first) {
    row.enqueuedAt = first.enqueuedAt;
    if (first.seq === undefined) delete row.seq;
    else row.seq = first.seq;
  }
  // The delivery measured before was the other row's: a slow one from here on counts.
  measured.delete(row.id);
  addHeldSpan(row, Date.parse(row.enqueuedAt), now, true);
}

/** Record the time `row` has been parked so far, unless its hold is the resume path's own. */
function recordParked(row: QueuedMessage, now: number): void {
  if (!row.parkedAt || row.parkedReason === START_RECOVERY_HELD_REASON) return;
  addHeldSpan(row, Date.parse(row.parkedAt), now);
}

/**
 * Park `row` under `reason` at `at`, in place. A row parked already keeps its earlier hold. A park on
 * a gone folder marks the row as one Walnut sends by itself once the folder is back
 * (sessions/folder-wait.ts); any other park drops that mark.
 */
export function parkRow(row: QueuedMessage, reason: string, at: string = new Date().toISOString()): void {
  if (row.status === 'parked') recordParked(row, Date.parse(at));
  else handedBack(row, Date.parse(at));
  row.status = 'parked';
  row.parkedAt = at;
  row.parkedReason = reason;
  if (folderWaitMark(reason)) row.folderWait = true;
  else delete row.folderWait;
}

/** A parked row becomes deliverable: its parked time is recorded and the park fields go, in place. */
export function leaveParked(row: QueuedMessage, now: number = Date.now()): void {
  recordParked(row, now);
  delete row.parkedAt;
  delete row.parkedReason;
  // What an agent-wait park waited on (QueuedMessage.waitsFor) goes with the park.
  delete row.waitsFor;
  // So does what a cold hold kept of its send (QueuedMessage.coldSend), the verdict's code, and the
  // gone folder's mark (sessions/folder-wait.ts).
  delete row.coldSend;
  delete row.parkedCode;
  delete row.folderWait;
}

/** The same as leaveParked, on a copy. */
export function leftParked<T extends QueuedMessage>(row: T, now: number = Date.now()): T {
  const copy = { ...row };
  leaveParked(copy, now);
  return copy;
}

/** A row a move takes out of its queue: from now it waits outside any queue. */
export function stampTaken(row: QueuedMessage, now: number = Date.now()): void {
  if (row.takenAt === undefined) row.takenAt = now;
}

/** A taken row goes back into a queue: the time out of it is recorded (on a copy). */
export function closeTaken<T extends QueuedMessage>(row: T, now: number = Date.now()): T {
  if (row.takenAt === undefined) return row;
  const { takenAt, ...rest } = row;
  const copy = rest as T;
  addHeldSpan(copy, takenAt, now);
  return copy;
}
