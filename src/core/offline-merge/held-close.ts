/**
 * A session's close of its own task that its host held whole while this Mac was away (MAC_DRAINS
 * `held-close`; the host's side: providers/offline-host-core.ts holdOwnClose). 2026-12-08: a
 * session held its `usage_watch` on its host for the Mac and, ten seconds later, closed its task
 * with a result; the cloud companion took the close and completed the task at once, on data that
 * holds no ships and no watches, and nothing checked it when the Mac came back.
 *
 * The drain takes the record in its host's seq order, so whatever that session did earlier on its
 * host (a held usage_watch or trigger_create, a request, a note write) is applied first. Then:
 *   gone      the task no longer exists: not applied, the session is told (as a queued write); a
 *             task store that does not answer is no "gone": the record is tried again
 *   names     the task the call names (a start of an id) resolved here as the route resolves it:
 *             another task or several, and the close is refused, its session told
 *   closed    the task is complete already (a person closed it meanwhile): run as online, where a
 *             close of a complete task keeps the reviewer's score, writes no report and reopens
 *             nothing (task-v1.ts); a toggle, which would reopen it, is dropped and logged
 *   his       the person wrote to the task in a way this close does not stand against
 *             (sessions/person-delivery.ts closeStands): not run, its session told
 *   ships     what the session shipped while this Mac was away is recorded first (catchUpShips):
 *             a ship is recorded only by the session runner reading the stream (usage-watch
 *             session-hook.ts), which may read it after this drain or not at all. Not known (yet):
 *             the close waits apart (ShipsUnknown), the records after it drain on, and past its
 *             tries it is not run and only its session is told
 *   run       the real op, as that session, under the call's own id, with no `replayed` mark:
 *             every check of the online close gate (sessions/owed-to-user.ts admitSessionClose:
 *             unanswered requests, own work still running, what the user is
 *             owed). A refusal is the caller's, told to that session (it wakes); a
 *             success ends the task's sessions as an online close does
 * The task a held close names is read by the one rule the host and the companion read it by
 * (ops/close-call.ts).
 */
import { log } from '../../logging/index.js';
import type { OfflineRecord } from '../../providers/offline-host-core.js';
import type { executeOp as ExecuteOp } from '../../ops/index.js';
import { CLOSE_OPS, closesOfCall } from '../../ops/close-call.js';
import { RefusedWrite } from './patch-check.js';
import { catchUpShips } from './held-close-ships.js';
import { closeStands, whyCloseFell } from '../sessions/person-delivery.js';
import { turnEndUnder } from './phase-under-turn-end.js';

/** The drains kind. */
export const HELD_CLOSE_KIND = 'held-close';
/** The ops a held close record replays: the close ops but the bulk ones (a bulk call's own row is held as its single op). */
export const HELD_CLOSE_OPS: ReadonlySet<string> = new Set(CLOSE_OPS.filter((op) => !op.endsWith('_bulk')));

type OpRecord = Extract<OfflineRecord, { kind: 'op' }>;

/** A held close: an `op` record the host marked held, of a close op, naming the task it closes. */
export function isHeldClose(record: OfflineRecord): record is OpRecord & { held: true } {
  return record.kind === 'op' && record.held === true && HELD_CLOSE_OPS.has(record.op);
}

/** The task as the held call names it (its id, or the start of one), read as the executor reads the call. */
function namedRef(record: OpRecord): string {
  return closesOfCall(record.op, record.args)?.rows[0]?.ref ?? '';
}

/** The task a held close completes: the one its host named (`closes`), else the one its call names. */
export function heldCloseTask(record: OpRecord): string {
  if (typeof record.closes === 'string' && record.closes) return record.closes;
  return namedRef(record);
}

export interface HeldCloseCtx {
  host: string;
  /** The drain's host clock offset (ms to add to a host time). */
  offset: number;
  /** The executor context: the caller, its host and origin, the call id. */
  ctx: NonNullable<Parameters<typeof ExecuteOp>[2]>;
  result: { replayed: number; skipped: number };
  unapplied: Array<{ callerSid: string; op: string; taskId: string; reason: string }>;
}

/** Whether a task lookup's error says the reference names no task (src/lib/id-ref.ts words), not that the read failed. */
async function refStatus(err: unknown): Promise<400 | 404 | 409 | null> {
  const { idRefErrorStatus } = await import('../../lib/id-ref.js');
  return err instanceof Error ? idRefErrorStatus(err.message) : null;
}

/**
 * Replay one held close (see the top). Throws what the drain takes as the record's outcome: a
 * RefusedWrite for the server's own refusal (lettered as refused, its session told); ShipsUnknown,
 * a WaitsApart, when what it shipped cannot be read (yet): it waits apart while the records after it
 * drain on, and past its tries is not run and only its session is told, no letter; any other error
 * for a try again (a task store or a route that did not answer), given up past the drain's tries.
 */
export async function replayHeldClose(record: OpRecord, c: HeldCloseCtx): Promise<void> {
  const taskId = heldCloseTask(record);
  const { getTask, updateTaskRaw } = await import('../task-manager.js');
  let task: Awaited<ReturnType<typeof getTask>> | null = null;
  try {
    task = taskId ? await getTask(taskId) : null;
  } catch (err) {
    // Only "no task has that id" is gone; a store that did not answer is tried again.
    if ((await refStatus(err)) === null) throw err;
  }
  if (!task) {
    c.result.skipped++;
    log.session.warn('offline handover: a held close skipped, its task is gone', { host: c.host, op: record.op, taskId, callerSid: record.callerSid });
    c.unapplied.push({ callerSid: record.callerSid, op: record.op, taskId, reason: 'the task no longer exists' });
    return;
  }
  // The call's own reference, as the route resolves it here: the task its host held it for, or a refusal.
  const ref = namedRef(record);
  if (ref && ref !== task.id) {
    let named: { id: string } | null = null;
    try {
      named = await getTask(ref);
    } catch (err) {
      if ((await refStatus(err)) === null) throw err;
      throw new RefusedWrite(`${err instanceof Error ? err.message : String(err)} Nothing was closed: complete task ${task.id} again with its whole id.`);
    }
    if (named.id !== task.id) {
      throw new RefusedWrite(`"${ref}" names task ${named.id} on the Walnut server, not this session's own task ${task.id} that its host held the close for. Nothing was closed: complete task ${task.id} again with its whole id.`);
    }
  }
  const toggle = closesOfCall(record.op, record.args)?.rows[0]?.toggle === true;
  if (task.phase === 'COMPLETE' && toggle) {
    // Online, a toggle of a complete task reopens it: the close is over, nothing to run or keep.
    c.result.skipped++;
    log.session.info('offline handover: a held toggle of a task already complete is dropped', { host: c.host, taskId: task.id, callerSid: record.callerSid, seq: record.seq });
    return;
  }
  // He wrote to the task after it (or before it, into a program's run that is his since): his message drained first.
  if (!closeStands(task, record.at + c.offset, false)) {
    c.result.skipped++;
    log.session.info('offline handover: a held close skipped, the person wrote to the task', { host: c.host, op: record.op, taskId: task.id, callerSid: record.callerSid, seq: record.seq });
    c.unapplied.push({ callerSid: record.callerSid, op: record.op, taskId: task.id, reason: whyCloseFell(task, record.at + c.offset) });
    return;
  }
  // A task already complete passes the gate as online (admitSessionClose): nothing shipped matters then.
  if (task.phase !== 'COMPLETE') {
    await catchUpShips({ sid: record.callerSid, taskId: task.id, untilHostMs: record.at, offsetMs: c.offset, ...(typeof record.since === 'number' ? { sinceMs: record.since } : {}), host: c.host });
  }
  const [{ executeOp }, { replayFailure }] = await Promise.all([import('../../ops/index.js'), import('./patch-check.js')]);
  // Under the call's own id (offline-handover.ts recordCall): a retry of the same call meets this run.
  const { callId, ...ctx } = c.ctx;
  const r = await executeOp(record.op, record.args, { ...ctx, ...(callId ? { callId } : {}) });
  if (!r.ok) throw replayFailure(r);
  // Its phase counts from when the session asked, as every replayed write's does (task-field-times.ts):
  // what the user wrote or did after it stands (sessions/person-delivery.ts). A turn's end that came after it still does too.
  if (task.phase !== 'COMPLETE') {
    const at = record.at + c.offset;
    const turn_end = turnEndUnder(task.turn_end, at) ?? undefined;
    await updateTaskRaw(task.id, (cur) => (cur.phase === 'COMPLETE' ? { field_at: { ...(cur.field_at ?? {}), phase: new Date(at).toISOString() }, ...(turn_end ? { turn_end } : {}) } : null))
      .catch((err) => log.session.warn('offline handover: a held close keeps the time it ran', { host: c.host, taskId: task.id, error: err instanceof Error ? err.message : String(err) }));
  }
  c.result.replayed++;
  log.session.info('offline handover: a held close was run as its session', { host: c.host, op: record.op, taskId: task.id, callerSid: record.callerSid, seq: record.seq, ...(task.phase === 'COMPLETE' ? { alreadyComplete: true } : {}) });
}
