/**
 * `session-act`: what a person did to a session through the companion while it led the session's host
 * (providers/session-act-core.ts). The act is done on the host already; this Mac does its own half once:
 *
 *   interrupt     the turn is over there. Here the session waits for his next word, and what he lined
 *                 up for the turn's end is set aside, as his Stop does online (session-lifecycle.ts
 *                 interruptSession). Nothing is interrupted again: another turn may run by now
 *   spoke         his next words went in through the companion after it: that wait is over
 *   queue-remove  his message leaves this queue unsent, and an id that is not here yet is never taken
 *   queue-edit    his message goes out in its new words, also one that reaches this queue only later
 *
 * Until the host hears that a record was taken it writes nothing of this Mac's into that session, so
 * the old words cannot pass this. Idempotent by the act's id and the row. Logs name ids only.
 */
import { log } from '../../logging/index.js';
import { RefusedWrite } from './patch-check.js';
import type { V2Context, V2Record } from './apply-v2.js';

/** A row in the runner's hands is let go within moments (its write was refused by the host): waited for this long. */
const ROW_BUSY_MS = 10_000;
/** The person's own act, by the door it came through. */
const HIM = { by: 'human', door: 'companion' } as const;

export async function applySessionAct(ctx: V2Context, record: V2Record): Promise<void> {
  const { act, sid, actId, requestedAt, rowId, text } = record as { act?: unknown; sid?: unknown; actId?: unknown; requestedAt?: unknown; rowId?: unknown; text?: unknown };
  if (typeof sid !== 'string' || !sid || typeof actId !== 'string' || !actId || typeof requestedAt !== 'string') {
    throw new RefusedWrite('a change made to a session while your Mac was away could not be read');
  }
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  let done: boolean;
  if (!(await getSessionByClaudeId(sid))) done = false;
  else if (act === 'interrupt') done = await noteInterrupt(sid, actId, requestedAt);
  else if (act === 'spoke') {
    const { personStopNow, endPersonStop } = await import('../sessions/person-stop.js');
    done = (await personStopNow(sid))?.id === actId && await endPersonStop(sid, 'the person spoke to it through the companion');
  } else if (act === 'queue-remove' && typeof rowId === 'string') done = await removeRow(sid, rowId);
  else if (act === 'queue-edit' && typeof rowId === 'string' && typeof text === 'string') done = await editRow(sid, rowId, text);
  else throw new RefusedWrite('a change made to a session while your Mac was away could not be read');
  if (done) ctx.result.replayed++; else ctx.result.skipped++;
  log.session.info('offline handover: what a person did to a session through the companion', {
    host: ctx.hostKey, sessionId: sid, act, actId, ...(typeof rowId === 'string' ? { messageId: rowId } : {}), done, seq: record.seq, opId: record.opId,
  });
}

async function noteInterrupt(sid: string, actId: string, requestedAt: string): Promise<boolean> {
  const { keepPersonStopMadeAway } = await import('../sessions/person-stop.js');
  if (!(await keepPersonStopMadeAway(sid, { id: actId, at: requestedAt }))) return false;
  await (await import('../sessions/queue-after-turn.js')).setAsideAfterTurnHolds(sid, true);
  return true;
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
    if (Date.now() >= until) throw new Error('the message is in a delivery now; taken again with the next drain');
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function removeRow(sid: string, messageId: string): Promise<boolean> {
  const { settleAbsentMessage } = await import('../session-message-queue.js');
  const { discardQueued } = await import('../sessions/host-queue-rows.js');
  return onRowAtRest(sid, messageId, () => discardQueued(sid, messageId, HIM), async () => {
    // A relay of it may still be on its way to this queue (a frame a sleeping Mac reads as it wakes).
    const r = await settleAbsentMessage(sid, messageId, { remove: true });
    return r === 'row' ? r : r === 'kept';
  });
}

async function editRow(sid: string, messageId: string, text: string): Promise<boolean> {
  const { settleAbsentMessage } = await import('../session-message-queue.js');
  const { editQueued } = await import('../sessions/queued-change.js');
  return onRowAtRest(sid, messageId, () => editQueued(sid, messageId, text, HIM), async () => {
    const r = await settleAbsentMessage(sid, messageId, { text });
    if (r === 'row') return r;
    // It can never go in the new words any more: said, never lost silently.
    if (r === 'removed' || r === 'unknown') throw new RefusedWrite('a queued message you edited while your Mac was away was not in its queue any more, so the new words were not sent');
    // 'kept': on its way here, or the companion sent the new words itself. Taken before: it ran. Given back: the companion sends it.
    return r === 'kept';
  });
}
