/**
 * Send a queued line now, and say what it waits on: one path for the person and the agent.
 *
 * A message the host did not take in time stays queued and goes out again on a clock
 * (claude-code-session.ts armSlowHostRetry). The web bubble shows the reason, the next
 * try and a Send now (2026-10-29). A message one task sent another waits the same way,
 * so its sender reads the same facts (request_get, the task_send outcome) and can send
 * it now (message_send_now), through the very path the bubble's button takes.
 */
import { bus, EventNames } from '../event-bus.js';
import { findQueuedMessage, unparkMessage } from '../session-message-queue.js';
import { log } from '../../logging/index.js';
import { PERSON_STOP_REASON } from '../relay-fates.js';

export interface DeliveryWait {
  /** queued: in line, nothing holds it; waiting: the host did not take it in time, sent
   *  again on a clock; parked: set aside (a stop, a refusal), it goes only on a person's Retry;
   *  turn_failed: delivered, but the turn that took it failed: read again in the next clean one. */
  state: 'queued' | 'waiting' | 'parked' | 'turn_failed';
  messageId: string;
  sessionId: string;
  reason?: string;
  /** When Walnut sends it again by itself (ISO). */
  retryAt?: string;
  /** turn_failed: when that turn ended (ISO). */
  failedAt?: string;
}

async function runner() {
  return (await import('../../providers/claude-code-session.js')).sessionRunner;
}

/** The session's own slow-host clock: every row queued now waits behind it. Null when none runs. */
export async function sessionDeliveryWait(sessionId: string): Promise<{ reason: string; retryAt?: string } | null> {
  return (await runner()).deliveryWait(sessionId);
}

/** Why a parked row waits, as its reader is told: a stop's names who stopped the session (stopped-queue-words.ts). */
async function parkReasonOf(row: { sessionId: string; status: string; parkedReason?: string; parkedAt?: string }): Promise<{ reason?: string }> {
  const [shown] = await (await import('./stopped-queue-words.js')).withStopWords([row], row.sessionId);
  return shown?.parkedReason ? { reason: shown.parkedReason } : {};
}

/** Where one queued row stands, wherever its queue moved; null once it left (delivered, or deleted). */
export async function deliveryWaitOf(messageId: string): Promise<DeliveryWait | null> {
  const row = await findQueuedMessage(messageId);
  if (!row) return null;
  const { sessionId } = row;
  // Held for a cold session's next wake (cold-hold.ts): it waits, and says until when at the latest.
  const { isColdHold, isPersonStopHold, waitsForNextSession, heldViewOf } = await import('./cold-hold.js');
  const { isEditHold } = await import('./edit-hold.js');
  // In a session a person stopped (person-stop.ts): it goes in with their next message.
  if (isPersonStopHold(row)) return { state: 'waiting', messageId, sessionId, reason: row.parkedReason ?? PERSON_STOP_REASON };
  // Its task changes to a new session now: it goes there by itself.
  // Or a person changes its words now (edit-hold.ts).
  if (waitsForNextSession(row) || isEditHold(row)) return { state: 'waiting', messageId, sessionId, reason: row.parkedReason! };
  if (isColdHold(row)) {
    const shown = await heldViewOf(sessionId, messageId);
    return { state: 'waiting', messageId, sessionId, reason: shown?.heldReason ?? row.parkedReason ?? '', ...(shown?.heldRetryAt ? { retryAt: shown.heldRetryAt } : {}) };
  }
  // Waiting for its session's folder, which Walnut is making again (folder-wait.ts): it goes by itself.
  const { presentFolderWait } = await import('./folder-wait.js');
  const coming = presentFolderWait(row);
  if (coming.heldReason) return { state: 'waiting', messageId, sessionId, reason: coming.heldReason };
  if (row.status === 'parked') return { state: 'parked', messageId, sessionId, ...await parkReasonOf(row) };
  const r = await runner();
  // The row's own note, else the session's clock: while it runs, every pending row goes
  // out with its next try (a row taken by a try that failed again can lose its note).
  const held = r.deliveryWait(sessionId, messageId) ?? (row.status === 'pending' ? r.deliveryWait(sessionId) : null);
  return held
    ? { state: 'waiting', messageId, sessionId, reason: held.reason, ...(held.retryAt ? { retryAt: held.retryAt } : {}) }
    : { state: 'queued', messageId, sessionId };
}

/**
 * `unavailable`: the row is kept by the host that runs the session, and that host could not be asked
 * (its link is down, or it did not answer in time, when it may still have sent it). Nothing was done
 * here: a caller never queues the words again on this server for it (host-queue-rows.ts).
 */
export type SendNowResult = { sent: true; sessionId: string } | { sent: false; why: 'gone' | 'parked' | 'unavailable'; reason?: string };

/**
 * Re-drain the queue the row sits in, now. Never a second copy: a row no longer queued
 * (it went in, or was deleted) sends nothing. A parked row (a person's Stop, a refusal)
 * is put back in line only for a person (`unpark`, the bubble's Retry); an agent's send
 * now leaves it parked, since that park was told to the asker and may be the user's call.
 */
export async function sendQueuedNow(input: {
  messageId: string; sessionId?: string; taskId?: string; message?: string; source: string;
  /** Someone pressed it. Without it the client repeats itself (a lost answer, a reconnect): a parked row stays, and so does a person's Stop. */
  unpark?: boolean;
  /** Walnut's own release of a row held for the turn's end: nobody pressed it now, so it never ends a person's Stop. */
  atTurnEnd?: true;
  /** Stop the running turn first, so the row goes out in a fresh one (a person's "Send now" while the session works). */
  interrupt?: boolean;
  /** The send ends its task's wait (a hold's release of a reply: QueuedMessage.sentAs). */
  endsWait?: boolean;
}): Promise<SendNowResult> {
  const row = await findQueuedMessage(input.messageId);
  if (!row && input.sessionId) {
    // Not here: a row the host that runs the session keeps (parked there) is sent there, its own
    // row, never a copy here, also when the host cannot be asked (host-queue-rows.ts). Null: no host
    // has the session (or an older one), so it is gone.
    const { sendNowOnHost } = await import('./host-queue-rows.js');
    const onHost = await sendNowOnHost(input.sessionId, input.messageId, input.source, input.unpark === true);
    if (onHost) return onHost;
  }
  if (!row || (input.sessionId && row.sessionId !== input.sessionId)) return { sent: false, why: 'gone' };
  // A row held for a cold session's next wake goes now, every held row of its session with it, in
  // one line, for anyone's Send now (cold-hold.ts). In a session a person stopped only a person's Send
  // now is the word it waits for (person-stop.ts); an agent's leaves the row held and says why.
  const { isColdHold, isPersonStopHold, releaseColdHolds } = await import('./cold-hold.js');
  const { personStopHolds } = await import('./person-stop.js');
  if (await personStopHolds(row.sessionId, input.unpark && !input.atTurnEnd ? input.source : 'auto-resend')) return { sent: false, why: 'parked', reason: PERSON_STOP_REASON };
  // Released already (the sweep, another send) counts too: the row is in line, this only asks for the drain.
  const cold = isColdHold(row) || isPersonStopHold(row) ? await releaseColdHolds(row.sessionId, 'send now') : null;
  if (cold) {
    bus.emit(EventNames.SESSION_SEND, {
      sessionId: row.sessionId, taskId: input.taskId, message: input.message || row.message,
      ...(input.interrupt ? { interrupt: true } : {}), ...(cold.endsWait ? { endsWait: true } : {}), rows: [{ id: row.id }],
    }, ['session-runner'], { source: input.source });
    return { sent: true, sessionId: row.sessionId };
  }
  if (row.status === 'parked' && !input.unpark) return { sent: false, why: 'parked', ...await parkReasonOf(row) };
  const unparked = row.status === 'parked' ? await unparkMessage(row.sessionId, row.id) : false;
  log.web.info('send now: re-draining the queued row (no duplicate enqueue)', {
    sessionId: row.sessionId, messageId: row.id, unparked, source: input.source,
  });
  // SESSION_SEND → session-runner → handleSend → processNext, which takes whatever is
  // pending. No SESSION_MESSAGE_QUEUED: the row already exists under this id.
  bus.emit(EventNames.SESSION_SEND, {
    sessionId: row.sessionId, taskId: input.taskId, message: input.message || row.message,
    ...(input.interrupt ? { interrupt: true } : {}), ...(input.endsWait ? { endsWait: true } : {}),
    ...(input.atTurnEnd ? { atTurnEnd: true } : {}), rows: [{ id: row.id }],
  }, ['session-runner'], { source: input.source });
  return { sent: true, sessionId: row.sessionId };
}
