/**
 * The stdin lines the session message queue sent out: rows the CLI itself
 * reported taking, rows put back while their line's fate is unknown, and the
 * uuid each removed row went out in (so a Retry goes out under the same one).
 * Same store and write chain as the rest of the queue (session-queue-store.ts);
 * callers import it from session-message-queue.ts.
 */

import { randomUUID } from 'node:crypto';
import { noteLineCarries } from '../providers/batch-uuid.js';
import { log } from '../logging/index.js';
import { CANCELLED_UNRUN_REASON, fateOf, isPhoneMessageId, isTriggerFireMessageId, noteDelivered, relayedAtOf, setFate, STOP_PARKED_REASON } from './relay-fates.js';

/** Parks a cancelled line sets its rows aside under (a Stop's, or a cancel that was no Stop): kept, never removed with the line. */
const setAsideByCancel = (reason: string | undefined): boolean => reason === STOP_PARKED_REASON || reason === CANCELLED_UNRUN_REASON;
import { compareEnqueueOrder, getStore, mutateStore, type QueuedMessage, type QueueStore } from './session-queue-store.js';
import { carriesNotice, markNoticeDelivering } from './sessions/instruction-notice-flight.js';
import { noteQueueExit } from './session-queue-exits.js';
import { handedBack, parkRow, queuedAgain } from './queue-held-spans.js';
import { keepDelivered } from './pods/sessions-back.js';

/**
 * Remove rows the CLI itself reported taking (or a Stop cancelling), whatever
 * their state: a row put back to pending while its delivery was unconfirmed
 * must not be delivered again once the CLI says it has it. `ran: false` (a
 * cancelled line): a resend of the row is a new line, not this one again.
 * `keepParked`: cancelled rows with no composer to go back to. In the same write each leaves a parked
 * copy in its place, a line of its own; if the CLI takes the cancelled line after all, that copy is
 * its row again (repairCancelledTaken, by `cancelledLine`).
 */
export async function removeTaken(sessionId: string, ids: string[], opts?: { ran?: boolean; rows?: QueuedMessage[]; preserveParked?: boolean; confirmedCancelled?: boolean; keepParked?: { ids: ReadonlySet<string>; reason: string } }): Promise<QueuedMessage[]> {
  if (ids.length === 0) return [];
  const idSet = new Set(ids);
  const ran = opts?.ran !== false;
  const found = await mutateStore((s) => {
    const queue = s.queues[sessionId];
    if (!queue) return false;
    const matches = (m: QueuedMessage) => idSet.has(m.id)
      && !(m.status === 'parked' && (!ran && setAsideByCancel(m.parkedReason) || opts?.preserveParked))
      && (!opts?.rows || opts.rows.some((r) => r.id === m.id && r.lineUuid === m.lineUuid));
    if (!ran && opts?.confirmedCancelled) {
      for (const m of queue) {
        if (m.status !== 'parked' || !setAsideByCancel(m.parkedReason) || !idSet.has(m.id)
          || opts?.rows && !opts.rows.some((r) => r.id === m.id && r.lineUuid === m.lineUuid)) continue;
        // The CLI cancelled this UUID; an explicit Retry must be a new line.
        m.lineUuid = randomUUID();
        m.lineTries = 0;
        delete m.lineTracked;
        delete m.lineInDoubt;
        delete m.lineAt;
      }
    }
    const gone = queue.filter(matches);
    const keep = !ran ? opts?.keepParked : undefined;
    const parkedAt = new Date().toISOString();
    s.queues[sessionId] = queue.flatMap((m) => {
      if (!matches(m)) return [m];
      if (!keep?.ids.has(m.id)) return [];
      const copy: QueuedMessage = { ...m, ...(m.lineUuid ? { cancelledLine: m.lineUuid } : {}), lineUuid: randomUUID(), lineTries: 0 };
      delete copy.lineTracked;
      delete copy.lineInDoubt;
      delete copy.lineAt;
      parkRow(copy, keep.reason, parkedAt);
      return [copy];
    });
    for (const m of gone) {
      // A row the CLI took that was no longer in its hands (put back while its line's fate was
      // unknown): its read is this (session-queue-exits.ts), never "left the queue unsent".
      if (ran && m.status !== 'processing') noteQueueExit(m.id, 'read', { via: 'cli' });
      // A cancelled line never ran: sending its text again is a new line.
      if (ran) noteSettledLine(s, m);
      else {
        // Capture only an exact registered line, atomically with its removal.
        if (m.lineUuid && opts?.rows?.some((r) => r.id === m.id && r.lineUuid === m.lineUuid)) {
          const sessions = s.cancelled ??= {};
          const lines = sessions[sessionId] ??= {};
          const snapshot = lines[m.lineUuid] ??= { rows: [] };
          if (!snapshot.rows.some((r) => r.id === m.id)) snapshot.rows.push({ ...m });
          if (keep?.ids.has(m.id)) (snapshot.copied ??= []).push(m.id);
        }
        // A person's words go back to their composer: this copy is given up, as by a Discard.
        if (!keep?.ids.has(m.id) && (fateOf(s, m.id) || isPhoneMessageId(m.id))) setFate(s, m.id, 'removed', Date.now(), m.sentBy === 'person' ? 'discarded' : undefined);
      }
    }
    if (ran) noteDelivered(s, gone);
    // Inside the lock: no other line gets a notice until this one is recorded as told.
    if (ran && gone.some((m) => carriesNotice(m.message))) markNoticeDelivering(sessionId);
    if (s.queues[sessionId].length === 0) delete s.queues[sessionId];
    if (gone.length === 0) return false;
    return gone;
  }, !ran, !ran);
  if (found === false) return [];
  // The engine switch's carried conversation rode a cancelled row the session never read: the next send carries it (as deleteMessage does).
  if (!ran) for (const m of found) {
    if (opts?.keepParked?.ids.has(m.id)) continue;
    const { switchContextIn, keepSwitchContext } = await import('./sessions/engine-switch-io.js');
    const carried = switchContextIn(m.message);
    if (carried) await keepSwitchContext(sessionId, carried);
  }
  if (ran) keepDelivered(sessionId, found);
  log.session.debug('taken messages removed from queue', { sessionId, count: found.length });
  // A cancelled fire was never read: a trigger's prompt only it carried is said whole again.
  if (!ran) for (const m of found) if (isTriggerFireMessageId(m.id)) await (await import('./routines/trigger-fire-text.js')).forgetFireRow(sessionId, m.id);
  if (!ran) await (await import('./hints/standing-lines.js')).forgetStandingLines(sessionId);
  // Nor was a refused card line it told whole read (org/reply-card-again.ts).
  if (!ran) (await import('./org/reply-card-again.js')).forgetRefusalsTold(sessionId);
  // The CLI took a line led by the instruction notice: the session has now been told its lines.
  const messages = ran ? found.map((m) => m.message) : [];
  if (messages.some(carriesNotice)) {
    const { noteInstructionNoticeDelivered } = await import('./sessions/instruction-notice.js');
    await noteInstructionNoticeDelivered(sessionId, messages);
  }
  return found;
}

/**
 * These waiting rows take the place they had when they were first queued: before what was written since.
 * Their delivery is still measured from when they were queued now (queuedAgain).
 */
export async function placeAsFirstQueued(sessionId: string, rows: ReadonlyArray<Pick<QueuedMessage, 'id' | 'enqueuedAt' | 'seq'>>): Promise<void> {
  const at = new Map(rows.map((r) => [r.id, r]));
  await mutateStore((s) => {
    const queue = s.queues[sessionId];
    if (!queue?.some((m) => at.has(m.id))) return false;
    for (const m of queue) {
      const r = at.get(m.id);
      if (!r) continue;
      // Asked twice, the second finds the row in its place already and adds nothing.
      queuedAgain(m, Date.parse(m.enqueuedAt), r);
    }
    queue.sort(compareEnqueueOrder);
    return true;
  });
}

/** Sessions with durable cancellation evidence; no history scan or delivery. */
export async function cancelledSessionIds(): Promise<string[]> {
  return Object.keys((await getStore()).cancelled ?? {});
}

/** Read cancelled rows without making them pending or starting delivery. */
export async function cancelledRows(sessionId: string, uuid?: string): Promise<QueuedMessage[]> {
  const lines = (await getStore()).cancelled?.[sessionId];
  const rows = uuid ? lines?.[uuid]?.rows ?? [] : Object.values(lines ?? {}).flatMap((line) => line.rows);
  return rows.map((r) => ({ ...r }));
}

/** Repair only the durable cancellation snapshot (or a still-present exact row), never a RAM claim. */
export async function repairCancelledTaken(sessionId: string, rows: QueuedMessage[], answered: boolean, _cancelledDelete: boolean, opts?: { pending?: boolean }): Promise<void> {
  const restored = await mutateStore((s) => {
    const queue = s.queues[sessionId] ?? [];
    const lines = s.cancelled?.[sessionId];
    const taken = new Set<string>();
    for (const requested of rows) {
      const snapshot = requested.lineUuid ? lines?.[requested.lineUuid] : undefined;
      const saved = snapshot?.rows.find((r) => r.id === requested.id && r.lineUuid === requested.lineUuid);
      let current = queue.find((m) => m.id === requested.id);
      // Its words stayed queued as a parked copy (removeTaken keepParked). The CLI has the line after all: an
      // untouched copy is that line's row again. Once he withdrew, edited or sent the copy, or when the line never
      // ran, the copy is what counts: the original brought back would run words he gave up, or run them twice.
      if (snapshot?.copied?.includes(requested.id)) {
        // Judged once: the line's next word finds the row as this one leaves it.
        snapshot.copied = snapshot.copied.filter((id) => id !== requested.id);
        const untouched = saved && current && !opts?.pending && current.status !== 'processing'
          && current.cancelledLine === requested.lineUuid && current.message === saved.message;
        if (!untouched) {
          snapshot.rows = snapshot.rows.filter((r) => r.id !== requested.id);
          if (!snapshot.rows.length) delete lines![requested.lineUuid!];
          continue;
        }
        queue[queue.indexOf(current!)] = current = { ...saved! };
      }
      // A reused id with another line belongs to its new delivery, not this cancellation.
      if (current && current.lineUuid !== requested.lineUuid) continue;
      const captured = saved ?? current;
      if (!captured) continue;
      if (answered) {
        if (current) {
          queue.splice(queue.indexOf(current), 1);
          // The CLI answered it: the delivery ledger's `read` (session-queue-exits.ts).
          noteQueueExit(current.id, 'read', { via: 'cli' });
        }
        noteSettledLine(s, captured);
      } else if (opts?.pending) {
        // A dead holder never answered it: pending under its own uuid, in doubt, so the delivery asks again.
        const row = current ?? { ...captured };
        if (row.status !== 'parked') { row.status = 'pending'; handedBack(row); if (row.lineUuid) row.lineInDoubt = true; }
        // In its enqueue place: an older line goes out before rows sent after it.
        if (!current) { const at = queue.findIndex((q) => compareEnqueueOrder(row, q) < 0); queue.splice(at < 0 ? queue.length : at, 0, row); }
      } else {
        if (!current) queue.push({ ...captured, status: 'processing' });
        else current.status = 'processing';
        if (captured.lineUuid) taken.add(captured.lineUuid);
      }
      // The exact cancelled row may say removed; the CLI's taken word outranks it.
      if (isPhoneMessageId(captured.id) || fateOf(s, captured.id)) setFate(s, captured.id, 'taken');
      if (snapshot) {
        snapshot.rows = snapshot.rows.filter((r) => r.id !== captured.id);
        if (!snapshot.rows.length) delete lines![requested.lineUuid!];
      }
    }
    if (queue.length) s.queues[sessionId] = queue;
    else delete s.queues[sessionId];
    if (lines && !Object.keys(lines).length) delete s.cancelled![sessionId];
    if (s.cancelled && !Object.keys(s.cancelled).length) delete s.cancelled;
    return [...taken].map((uuid) => ({ uuid, rows: queue.filter((r) => r.status === 'processing' && r.lineUuid === uuid) }));
  }, true, true);
  for (const line of restored) noteLineCarries(sessionId, line.uuid, line.rows);
}

/**
 * Undo a markProcessing whose line was never written (a delivery held back
 * before the write): the rows are pending again exactly as before, so their
 * next delivery is a first one, not a resend the daemon must be asked about.
 */
export async function unmarkUnwritten(messages: QueuedMessage[]): Promise<void> {
  if (messages.length === 0) return;
  await mutateStore((s) => {
    for (const m of messages) {
      const row = s.queues[m.sessionId]?.find((q) => q.id === m.id);
      if (row?.status !== 'processing') continue;
      row.status = 'pending';
      const relayedAt = relayedAtOf(m.id);
      if (relayedAt !== undefined) row.relayedAt = relayedAt;
      const tries = (row.lineTries ?? 1) - 1;
      if (tries > 0) { row.lineTries = tries; continue; }
      delete row.lineTries;
      delete row.lineUuid;
      delete row.lineTracked;
      // Fresh again: the next line it goes in sets its place anew.
      delete row.lineAt;
    }
  });
}

/**
 * Put rows still in the queue back to pending, and nothing else: unlike
 * revertToPending it never re-inserts a missing row, because a row whose line
 * may be in a CLI is missing exactly when the CLI said it took it (removeTaken).
 * The rows are marked `lineInDoubt`: only a resend under their uuid delivers them.
 */
export async function revertIfQueued(messages: QueuedMessage[]): Promise<void> {
  if (messages.length === 0) return;
  await mutateStore((s) => {
    for (const m of messages) {
      const row = s.queues[m.sessionId]?.find((q) => q.id === m.id);
      if (row?.status !== 'processing') continue;
      row.status = 'pending';
      handedBack(row);
      if (row.lineUuid) row.lineInDoubt = true;
    }
  });
}

/**
 * A CLI took these rows' line and stopped before answering it (line-answer-v1):
 * the rows still in the queue go back to pending ONCE, under a new uuid (the
 * CLI skips a uuid its transcript already holds, and acks it `completed`
 * without running it), so the next delivery sends them again as a first send.
 * A row already sent again this way is left as it is and returned in
 * `exhausted`, for the caller to park and tell the sender. Never re-inserts a
 * missing row (the CLI's word removed it).
 */
export async function requeueUnanswered(messages: QueuedMessage[], uuid?: string): Promise<{ resent: QueuedMessage[]; exhausted: QueuedMessage[] }> {
  if (messages.length === 0) return { resent: [], exhausted: [] };
  return mutateStore((s) => {
    const resent: QueuedMessage[] = [];
    const exhausted: QueuedMessage[] = [];
    // One line in, one line out: the rows of the line keep going together.
    const fresh = randomUUID();
    for (const m of messages) {
      const row = s.queues[m.sessionId]?.find((q) => q.id === m.id);
      if (!row || row.status === 'parked') continue;
      // A row that went out in another line since (a Retry) is not this line's any more.
      if (uuid && row.lineUuid && row.lineUuid !== uuid) continue;
      if (row.unansweredResent) { exhausted.push({ ...row }); continue; }
      row.status = 'pending';
      row.lineUuid = fresh;
      row.lineTries = 0;
      row.unansweredResent = true;
      handedBack(row);
      delete row.lineTracked;
      delete row.lineInDoubt;
      resent.push({ ...row });
    }
    return { resent, exhausted };
  });
}

// ── Lines that settled ──
//
// A row leaves the queue once its line ran. If the user (or the phone) sends
// it again, the new row must go out under the SAME uuid so the CLI skips it.
// Kept in the queue file, so a Retry after a server restart still finds it.
// Bounded: the file is read and written whole on every queue change, and a
// Retry follows its failure closely.

const MAX_SETTLED_LINES = 256;

export function noteSettledLine(s: QueueStore, m: QueuedMessage): void {
  if (!m.lineUuid) return;
  const settled = s.settled ?? (s.settled = {});
  delete settled[m.id];
  settled[m.id] = m.lineUuid;
  const ids = Object.keys(settled);
  for (let i = 0; i < ids.length - MAX_SETTLED_LINES; i++) delete settled[ids[i]];
}

/** The uuid of the line a removed row went out in. */
export async function settledLineUuid(messageId: string): Promise<string | undefined> {
  return (await getStore()).settled?.[messageId];
}

/**
 * A row with this id already went out as a line (it left its queue written). Only a check that
 * it was delivered: a caller that sends such a row again reads settledLineUuid and asks
 * resendAlreadyRan first (sessions/resend-already-ran.ts).
 */
export async function wentOutAsLine(messageId: string): Promise<boolean> {
  return !!(await getStore()).settled?.[messageId];
}
