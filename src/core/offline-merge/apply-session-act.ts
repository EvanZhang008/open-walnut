/**
 * `session-act`: what was done to a session through the companion while it led the session's host
 * (providers/session-act-core.ts). The act is done on the host already; this Mac does its own half once:
 *
 *   interrupt     the turn is over there. Here the session waits for his next word, and what he lined
 *                 up for the turn's end is set aside, as his Stop does online (session-lifecycle.ts
 *                 interruptSession). Nothing is interrupted again: another turn may run by now
 *   spoke         his next words went in through the companion after it: that wait is over
 *   queue-remove  a queued message leaves this queue unsent, and an id that is not here yet is never taken
 *   queue-edit    it goes out in its new words, also one that reaches this queue only later
 * A queue change is recorded as whoever made it (`by`, as the companion names its caller): the person, an agent, or
 * not known from an older companion. Only the person's reaches a message of theirs (sessions/person-row-guard.ts).
 *
 * Until the host hears that a record was taken it writes nothing of this Mac's into that session, so
 * the old words cannot pass this. So a change of a queued message is never given up: while its row is
 * in a delivery, or the queue cannot be written, the record waits apart (WaitsApart untilDone), and past
 * its tries a row at rest is set aside, out of the runner's hands, where the next try makes the change.
 * A row in a delivery is left there however long that takes (a big attachment's upload): the runner holds
 * its old words and does not read the row again, so only the host's hold, which ends with this record, stops them.
 * Idempotent by the act's id and the row. Logs name ids only.
 */
import { log } from '../../logging/index.js';
import { CHANGE_WAITS_REASON } from '../relay-fates.js';
import { askerFrom, UNKNOWN_ASKER } from '../sessions/end-cause.js';
import { PersonWordsKeptError, type RowCaller } from '../sessions/person-row-guard.js';
import { RefusedWrite, WaitsApart } from './patch-check.js';
import type { V2Context, V2Record } from './apply-v2.js';

/** A row in the runner's hands is let go within moments (its write was refused by the host): waited for this long, then the records behind it go on. */
const ROW_BUSY_MS = 2_000;

export async function applySessionAct(ctx: V2Context, record: V2Record): Promise<void> {
  const { act, sid, actId, requestedAt, rowId, text, by } = record as { act?: unknown; sid?: unknown; actId?: unknown; requestedAt?: unknown; rowId?: unknown; text?: unknown; by?: unknown };
  if (typeof sid !== 'string' || !sid || typeof actId !== 'string' || !actId || typeof requestedAt !== 'string') {
    throw new RefusedWrite('a change made to a session while your Mac was away could not be read');
  }
  const caller: RowCaller = { by: askerFrom(by), door: 'companion' };
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  let done: boolean;
  if (!(await getSessionByClaudeId(sid))) done = false;
  else if (act === 'interrupt') done = await noteInterrupt(sid, actId, requestedAt);
  else if (act === 'spoke') {
    const { personStopNow, endPersonStop } = await import('../sessions/person-stop.js');
    done = (await personStopNow(sid))?.id === actId && await endPersonStop(sid, 'the person spoke to it through the companion');
  } else if (act === 'queue-remove' && typeof rowId === 'string') done = await onQueue(sid, rowId, () => removeRow(sid, rowId, caller));
  else if (act === 'queue-edit' && typeof rowId === 'string' && typeof text === 'string') done = await onQueue(sid, rowId, () => editRow(sid, rowId, text, caller));
  else throw new RefusedWrite('a change made to a session while your Mac was away could not be read');
  if (done) ctx.result.replayed++; else ctx.result.skipped++;
  log.session.info('offline handover: what was done to a session through the companion', {
    host: ctx.hostKey, sessionId: sid, act, actId, ...(typeof rowId === 'string' ? { messageId: rowId, by: caller.by } : {}), done, seq: record.seq, opId: record.opId,
  });
}

async function noteInterrupt(sid: string, actId: string, requestedAt: string): Promise<boolean> {
  const { keepPersonStopMadeAway } = await import('../sessions/person-stop.js');
  if (!(await keepPersonStopMadeAway(sid, { id: actId, at: requestedAt }))) return false;
  await (await import('../sessions/queue-after-turn.js')).setAsideAfterTurnHolds(sid, true);
  return true;
}

/** A change of a queued message, never given up; then its session's queue goes again, which the host held until now. */
async function onQueue(sid: string, messageId: string, make: () => Promise<boolean>): Promise<boolean> {
  let done: boolean;
  try {
    done = await make();
  } catch (err) {
    if (err instanceof RefusedWrite) throw err;
    // Someone else's change of the person's words: never made, and the message goes as they wrote it.
    if (err instanceof PersonWordsKeptError) {
      await backInLine(sid, messageId);
      (await import('../../providers/claude-code-session.js')).sessionRunner.sendHeldAgain(sid);
      throw new RefusedWrite(err.message);
    }
    throw new WaitsApart(err instanceof Error ? err.message : String(err), { untilDone: () => setAside(sid, messageId) });
  }
  (await import('../../providers/claude-code-session.js')).sessionRunner.sendHeldAgain(sid);
  return done;
}

/** A row set aside while its change was tried (setAside) goes again. */
async function backInLine(sid: string, messageId: string): Promise<void> {
  const { getQueue, unparkMessage } = await import('../session-message-queue.js');
  if ((await getQueue(sid)).some((m) => m.id === messageId && m.status === 'parked' && m.parkedReason === CHANGE_WAITS_REASON)) await unparkMessage(sid, messageId);
}

async function setAside(sid: string, messageId: string): Promise<void> {
  const { getQueue, parkIfQueued } = await import('../session-message-queue.js');
  await parkIfQueued((await getQueue(sid)).filter((m) => m.id === messageId && m.status !== 'processing'), CHANGE_WAITS_REASON);
}

/** "you edited", "an agent edited", or "edited" when it is not known who did. */
const whoDid = (caller: RowCaller): string => (caller.by === 'human' ? 'you ' : caller.by === UNKNOWN_ASKER ? '' : 'an agent ');

/** The task's session changed and took the message along: this change does not reach it there. */
function movedAway(what: string, caller: RowCaller): RefusedWrite {
  return new RefusedWrite(`a queued message ${whoDid(caller)}${what} while your Mac was away had gone on with its task to a new session, so it was not ${what} there and goes in as it was`);
}

/**
 * Make `change` on the row once the runner has let go of it. The runner may take it between a look and
 * the queue's own write, which then answers false: the row is looked for again, and while one is there
 * the record is never done with. `absent`: what no row means, or 'row' when one came meanwhile.
 */
async function onRowAtRest(sid: string, messageId: string, change: () => Promise<boolean>, absent: () => Promise<boolean | 'row'>): Promise<boolean> {
  const { getQueue } = await import('../session-message-queue.js');
  const until = Date.now() + ROW_BUSY_MS;
  for (;;) {
    const row = (await getQueue(sid)).find((m) => m.id === messageId);
    if (!row) {
      const settled = await absent();
      if (settled !== 'row') return settled;
    } else if (row.status !== 'processing' && await change()) return true;
    if (Date.now() >= until) throw new Error('the message is in a delivery now; its change waits for it');
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function removeRow(sid: string, messageId: string, caller: RowCaller): Promise<boolean> {
  const { settleAbsentMessage } = await import('../session-message-queue.js');
  const { discardQueued } = await import('../sessions/host-queue-rows.js');
  // Settled also once its row is gone: a delivery that still had it never puts it back.
  const discard = async () => await discardQueued(sid, messageId, caller) && await settleAbsentMessage(sid, messageId, { remove: true }) !== 'row';
  return onRowAtRest(sid, messageId, discard, async () => {
    // A relay of it may still be on its way to this queue (a frame a sleeping Mac reads as it wakes).
    const r = await settleAbsentMessage(sid, messageId, { remove: true });
    if (r === 'moved') throw movedAway('removed', caller);
    return r === 'row' ? r : r === 'kept';
  });
}

async function editRow(sid: string, messageId: string, text: string, caller: RowCaller): Promise<boolean> {
  const { settleAbsentMessage } = await import('../session-message-queue.js');
  const { editQueued } = await import('../sessions/queued-change.js');
  const edit = async () => {
    if (!(await editQueued(sid, messageId, text, caller))) return false;
    // In its new words it is in line again.
    await backInLine(sid, messageId);
    return true;
  };
  return onRowAtRest(sid, messageId, edit, async () => {
    const r = await settleAbsentMessage(sid, messageId, { text, ...(caller.by === 'human' ? {} : { by: caller.by }) });
    if (r === 'row') return r;
    if (r === 'moved') throw movedAway('edited', caller);
    // It can never go in the new words any more: said, never lost silently.
    if (r === 'removed' || r === 'unknown') throw new RefusedWrite(`a queued message ${whoDid(caller)}edited while your Mac was away was not in its queue any more, so the new words were not sent`);
    // 'kept': on its way here, or the companion sent the new words itself. Taken before: it ran. Given back: the companion sends it.
    return r === 'kept';
  });
}
