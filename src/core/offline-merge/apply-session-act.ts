/**
 * `session-act`: what a person did to a session through the companion while it led the session's host
 * (providers/session-act-core.ts). The act is done on the host already; this Mac does its own half once:
 *
 *   interrupt     the turn is over there. Here the session waits for his next word, and what he lined
 *                 up for the turn's end is set aside, as his Stop does online (session-lifecycle.ts
 *                 interruptSession). Nothing is interrupted again: another turn may run by now
 *   spoke         his next words went in through the companion after it: that wait is over
 *   queue-remove  his message leaves this queue unsent, and an id that is not here yet is never taken
 *   queue-edit    his message goes out in its new words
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
  const { act, sid, actId, requestedAt, messageId, text } = record as { act?: unknown; sid?: unknown; actId?: unknown; requestedAt?: unknown; messageId?: unknown; text?: unknown };
  if (typeof sid !== 'string' || !sid || typeof actId !== 'string' || !actId || typeof requestedAt !== 'string') {
    throw new RefusedWrite('a change made to a session while your Mac was away could not be read');
  }
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  let done: boolean;
  if (!(await getSessionByClaudeId(sid))) done = false;
  else if (act === 'interrupt') done = await noteInterrupt(sid, actId, requestedAt);
  else if (act === 'spoke') {
    const { personStopNow, endPersonStop } = await import('../sessions/person-stop.js');
    done = (await personStopNow(sid))?.id === actId && await endPersonStop(sid, 'the person spoke to it while this Mac was away');
  } else if (act === 'queue-remove' && typeof messageId === 'string') done = await removeRow(sid, messageId);
  else if (act === 'queue-edit' && typeof messageId === 'string' && typeof text === 'string') done = await editRow(sid, messageId, text);
  else throw new RefusedWrite('a change made to a session while your Mac was away could not be read');
  if (done) ctx.result.replayed++; else ctx.result.skipped++;
  log.session.info('offline handover: what a person did to a session while this Mac was away', {
    host: ctx.hostKey, sessionId: sid, act, actId, ...(typeof messageId === 'string' ? { messageId } : {}), done, seq: record.seq, opId: record.opId,
  });
}

async function noteInterrupt(sid: string, actId: string, requestedAt: string): Promise<boolean> {
  const { keepPersonStopMadeAway } = await import('../sessions/person-stop.js');
  if (!(await keepPersonStopMadeAway(sid, { id: actId, at: requestedAt }))) return false;
  await (await import('../sessions/queue-after-turn.js')).setAsideAfterTurnHolds(sid, true);
  return true;
}

/** The row once the runner has let go of it; null when the queue has none. */
async function rowAtRest(sid: string, messageId: string): Promise<{ status: string } | null> {
  const { getQueue } = await import('../session-message-queue.js');
  const until = Date.now() + ROW_BUSY_MS;
  for (;;) {
    const row = (await getQueue(sid)).find((m) => m.id === messageId);
    if (!row) return null;
    if (row.status !== 'processing') return row;
    if (Date.now() >= until) throw new Error('the message is in a delivery now; taken again with the next drain');
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function removeRow(sid: string, messageId: string): Promise<boolean> {
  // A relay of it may still be on its way to this queue (a frame a sleeping Mac reads as it wakes).
  if (!(await rowAtRest(sid, messageId))) return (await import('../session-message-queue.js')).refuseRemovedMessage(sid, messageId);
  return (await import('../sessions/host-queue-rows.js')).discardQueued(sid, messageId, HIM);
}

async function editRow(sid: string, messageId: string, text: string): Promise<boolean> {
  if (!(await rowAtRest(sid, messageId))) {
    // His new words went in through the companion, or the message had left the queue before: said, never lost silently.
    if (await (await import('../session-message-queue.js')).takenOnce(messageId)) return false;
    throw new RefusedWrite('a queued message you edited while your Mac was away was not in its queue any more, so the new words were not sent');
  }
  return (await import('../sessions/queued-change.js')).editQueued(sid, messageId, text, HIM);
}
