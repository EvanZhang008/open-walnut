/**
 * Persistent message queue for Claude Code session chat.
 *
 * Messages are persisted to disk so they survive server restarts.
 * Uses atomic writes (temp file + rename) via writeJsonFile.
 *
 * Message lifecycle:
 *   enqueue()        → status: 'pending'     (on disk, editable)
 *   markProcessing() → status: 'processing'  (on disk, locked)
 *   removeProcessed()→ removed from disk      (now in JSONL history)
 *   parkMessages()   → status: 'parked'      (on disk, tried again on a growing clock: sessions/delivery-retry.ts)
 *
 * ## Why 'parked' exists (the dead-letter state)
 *
 * A pending row is retried forever: on every server boot (startup recovery) and
 * on every daemon reconnect. That is right for a transient failure (host asleep,
 * ssh down) and catastrophic for a permanent one. If a message targets a session
 * whose cwd has been deleted, each boot/reconnect runs the same doomed cycle
 * (redeliver → cwd pre-flight aborts the spawn → revert to pending) and publishes
 * error notifications for that session every time. Without a parked state, every
 * deploy would fill the Errors rail with the same old failure.
 *
 * Parking ends that loop AT THE SOURCE: the row stays on disk and visible, and no
 * boot or reconnect picks it up again. A person's Retry (unparkMessage) puts it back
 * in line, or deleteMessage discards it. Because no message may be lost to an error
 * that can pass, sessions/delivery-retry.ts also puts back, on a clock that grows to
 * once an hour, every park a retry can fix: not a Stop's, not a hold's, not one only
 * a person can fix (a deleted folder or session record, too large).
 */

import { dictationEventFields, type SentDictation } from './stt/dictation-ids.js';
import { asSentEdited, asSentOf } from './sessions/as-sent.js';
import { noteRecentHumanMessage } from './recent-task-touch.js';
import { log } from '../logging/index.js';
import { lineUuidFor, noteLineCarries, splitBatchAtUuid } from '../providers/batch-uuid.js';
import { noteLinesTaken } from '../providers/lines-taken-since.js';
import {
  givenUpByPerson, fateOf, noteReworded, rewordedTo, settleAbsent, isPhoneMessageId, isTriggerFireMessageId, heldForNextSession, noteDelivered, setFate, retakeIn, withdrawIn, MOVE_HELD_REASON, PERSON_STOP_REASON, STOP_PARKED_REASON,
  type RelayFate, type WithdrawState,
  goesAlone,
  noteRelayedHandOut,
  offeredNow,
} from './relay-fates.js';
import { handedBack, parkRow } from './queue-held-spans.js';
import {
  compareEnqueueOrder, generateId, getStore, mutateStore, nextEnqueueSeq, QueueNotStoredError, readQueueFileFresh, resetCache,
  type QueuedMessage, type QueueStore,
} from './session-queue-store.js';
import { FileLockTimeoutError } from '../utils/file-lock.js';
import { noteSettledLine, settledLineUuid } from './session-queue-lines.js';
import { staleTriggerText } from './routines/trigger-stale.js';
import type { PendingInstructionNotice } from './sessions/instruction-notice.js';
import { carriesNotice, markNoticeDelivering } from './sessions/instruction-notice-flight.js';
import { AUTOMATED_SEND_SOURCE, PERSON_SEND_SOURCES, TEST_RUN_SEND_SOURCE, isPersonSendSource, queueSentBy, releasedRowSource, sendSourceOf, sentByPerson } from './sessions/send-sent-by.js';
import { standInSourceOf } from './sessions/stand-in-client.js';
import { frameAsWalnut, frameForSource, frameLooseText, sentFramed, wordsReadAsPerson } from './sessions/send-frame.js';
import { rewordingOf } from './sessions/person-row-guard.js';
import { composeLine, inLineOrder, personRowsFirst } from './sessions/person-words-first.js';
import { spokenStop } from './sessions/person-stop.js';
import { notePersonRow } from './sessions/ack-on-person-rows.js';
import { ambientTestRun } from './test-run.js';
import { dropRepeatedHintBlocks, foldTidyIntoThreads, hintBlocksIn } from './hints/hint-format.js';
import { noteUserActivity } from './self-update/idle-gate.js';
import { endQuietTurn, isHeldNotesRowId, isKeptQuietRowId, isQuietRowId, isRidingQuietRowId, noteQuietTurnDelivery, noteSessionSend as noteQuietTurnSend, quietTurnRow } from './sessions/quiet-turn.js';
import { aiOnlyEnvelopes, hasAiOnly, withoutAiOnly } from '../lib/ai-only-envelope.js';
import { forgetBriefsTold } from './sessions/app-brief.js';
import { becomesCommand, rewordedRow, type RowEdit, type RowEditor } from './sessions/queue-edit-frame.js';
import { assertDemoAdmission, demoAdmissionClosed, DemoAdmissionClosedError } from './sessions/demo-admission.js';
import { noteTaskInput } from './sessions/task-input-clock.js';
import { recordQueuedRow } from './sessions/delivery-ledger.js';
import { unsentEventRow, wakeKeyOfRowId } from './sessions/event-rows.js';
import { switchHeldReason, switchingFrom } from './sessions/switch-flight.js';
import { setAsideEdited } from './sessions/edit-hold.js';
import { isSwitchStop, overtakenByStop } from './sessions/switch-stop.js';
import { noteQueueExit, type ExitNote } from './session-queue-exits.js';

// ── Types and store (session-queue-store.ts) ──

export type { MessageStatus, QueuedMessage } from './session-queue-store.js';
export { QueueNotStoredError, resetCache } from './session-queue-store.js';
// The dead-letter API and the identity move (session-queue-park.ts), re-exported: callers know one module.
export {
  MAX_PENDING_AGE_MS, parkIfQueued, parkMessages, parkStalePending, unparkMessage, unparkAgentWaitRows, unparkRowsAhead, hasRowsRidingAhead, sessionsWithAgentWaitRows, type ParkCause,
  START_RECOVERY_HELD_REASON, holdForStartRecovery, startRecoveryHeld, sessionsWithStartRecoveryHeld, settleStartRecoveryHeld, removeStartRecoveryRows,
  migrateSessionQueue, rollbackSessionQueueMigration, type SessionQueueMigration,
} from './session-queue-park.js';
import { holdForPersonStop } from './session-queue-park.js';
import { keepDelivered } from './pods/sessions-back.js';
// The lines that went out (session-queue-lines.ts): rows the CLI took, rows put back unconfirmed.
export { placeAsFirstQueued, removeTaken, requeueUnanswered, revertIfQueued, settledLineUuid, unmarkUnwritten } from './session-queue-lines.js';

// ── Public API ──

/**
 * Load the queue from disk into memory. Call once at startup.
 * Resets any 'processing' messages back to 'pending' (crash recovery), and puts back the rows a
 * host hand left on the way (session-queue-transit.ts). A row
 * keeps its `lineUuid` and `lineTries`, so its next delivery goes out alone
 * under the same uuid and asks the daemon first: a line a live CLI already holds
 * is not written to it again.
 */
export async function loadQueue(): Promise<void> {
  resetCache(); // force re-read from disk
  const changed = await mutateStore((s) => {
    let dirty = false;
    for (const [, msgs] of Object.entries(s.queues)) {
      for (const msg of msgs) {
        if (msg.status === 'processing') {
          msg.status = 'pending';
          // The server died mid-delivery: the line may be in a CLI (QueuedMessage.lineInDoubt).
          if (msg.lineUuid) msg.lineInDoubt = true;
          dirty = true;
        }
      }
    }
    return dirty;
  });
  if (changed) {
    log.session.info('reset processing messages to pending after restart');
  }
  // Lines an earlier server was handing to a host when it died are queued here again (a switch's
  // rows wait for the switch resume, engine-switch-watch.ts): session-queue-transit.ts.
  const { settleStrandedTransits } = await import('./session-queue-transit.js');
  await settleStrandedTransits().catch(() => 0);
  // Rows an enqueue put in the spool when the queue write failed (session-queue-spool.ts).
  const { drainQueueSpool, spoolMayHoldRows, watchQueueSpool } = await import('./session-queue-spool.js');
  if (spoolMayHoldRows()) await drainQueueSpool().catch(() => 0);
  // Another process's spool (the `walnut start` CLI's, whose own clock died with it) is merged too.
  watchQueueSpool();
}

/**
 * Enqueue a message for a session. Persists immediately.
 * Returns the queued message (with generated ID).
 *
 * `opts.id` — caller-supplied stable message id (e.g. the cloud relay's
 * `qm-mobile-*`). IDEMPOTENT: if a row with this id is already queued for the
 * session, that row is returned unchanged instead of enqueuing a duplicate.
 * This is the exactly-once anchor for phone sends: a bridge-relay replay (the
 * daemon died after the primary enqueued but before the ack reached the
 * phone, so the phone retried) collapses onto the original row, and queue
 * redelivery after a daemon respawn delivers it once.
 */
/**
 * Told the session of every row this queue stores anew (session-channel/leader-boot.ts installs it
 * on a leader while any host runs its sessions: a host's fact may name only its own session's rows,
 * handed-sessions.ts linesNotOthers). Null elsewhere: nothing is called.
 */
let rowLedger: ((sessionId: string, id: string) => void) | null = null
export function setQueuedRowLedger(fn: ((sessionId: string, id: string) => void) | null): void {
  rowLedger = fn
}

export async function enqueueMessage(
  sessionId: string,
  message: string,
  opts?: { id?: string; userUuid?: string; stopFence?: string | null; relayTaken?: boolean; sentAt?: number; lineUuid?: string;
    /** With relayTaken: the text was made from his words (a letter's reply, a Board choice), never replaced by them (sessions/relayed-row.ts). */
    relayComposed?: boolean;
    /** With stopFence: the session its sender sent to, when the task has another by now (a switch or a move). */
    sentTo?: string;
    /** With lineUuid: the row's place in that line (QueuedMessage.lineAt), as the leader sent it. */
    lineAt?: number; closesPrompt?: boolean; sentBy?: 'person' | 'agent'; recentText?: string; heldReason?: string;
    /** The stand-in a row had where it was queued first (QueuedMessage.standIn), for a row that crosses between a leader and a host: such a row comes with no source. */
    standIn?: string;
    /** When its words were given (epoch ms), for a row stored later than that: it goes before what was queued since. */
    queuedAt?: number;
    /** What a hold's release sends it as (QueuedMessage.sentAs). */
    sentAs?: QueuedMessage['sentAs'];
    /** A person's send: its dictations (QueuedMessage.dictation). */
    dictation?: SentDictation;
    /** A person's send as he sent it (QueuedMessage.asSent). */
    asSent?: string;
    /** With heldReason: the readiness kind the row waits on (QueuedMessage.waitsFor). */
    waitsFor?: string;
    /** With heldReason: a cold hold's send (QueuedMessage.coldSend). */
    coldSend?: { source: string; endsWait?: true };
    /**
     * With `id`: this queue takes the id once, ever (within the fates' horizon, relay-fates.ts):
     * its 'taken' fate is written with its row, and a later enqueue of the id, after the row ran or
     * went, queues nothing. A host's queue takes its leader's rows so, and a resend is a no-op.
     */
    onceById?: boolean;
    /** Who sent it and its task, for the delivery ledger only (sessions/delivery-ledger.ts recordQueuedRow). */
    source?: string; taskId?: string;
    /** The send's step clock: the store's parts are marked on it (session-queue-store.ts mutateStore). */
    clock?: Pick<import('../lib/step-clock.js').StepClock, 'mark'> },
): Promise<QueuedMessage> {
  // A stopping Demo queues nothing more (sessions/demo-admission.ts); checked again inside the write.
  assertDemoAdmission();
  if (opts?.id?.startsWith('qm-inbox-') && !opts.id.startsWith('qm-inbox-ai-')) {
    const { validateInboxMessageBoundary } = await import('./human-inbox/item-execution.js');
    await validateInboxMessageBoundary(sessionId, opts.id);
  }
  const { sessionStops, SessionStopSupersededError } = await import('./sessions/session-stop.js');
  // Neither waits for the session's stop to be confirmed: a row that stop sets aside is never sent by itself
  // (stopped-start-line.ts), and a row of a session its task is leaving goes on with the task (switch-flight.ts).
  const waitsForNoStop = opts?.heldReason === STOP_PARKED_REASON || heldForNextSession(opts?.heldReason) || switchingFrom(sessionId) !== undefined;
  const stopFence = waitsForNoStop ? (await sessionStops.lastStop(sessionId))?.id ?? null : await sessionStops.fence(sessionId);
  if (opts?.stopFence !== undefined && await sentBeforeStop(opts.stopFence, opts.sentTo ?? sessionId, sessionId)) {
    throw new SessionStopSupersededError('Message predates the latest stop; send a new message to continue');
  }
  // A resend of a message that already went out (a Retry, the phone's same-id
  // resend) keeps that line's uuid: the CLI then skips it if it already ran it.
  const inherited = opts?.lineUuid ?? (opts?.id ? await settledLineUuid(opts.id) : undefined);
  // Which stand-in sent it, from the send's own source (a row handed over names the one it had).
  const standIn = standInSourceOf(opts?.standIn) ?? standInSourceOf(opts?.source);
  const msg: QueuedMessage = {
    id: opts?.id ?? generateId(),
    ...(stopFence ? { stopFence } : {}),
    sessionId,
    message,
    status: opts?.heldReason ? 'parked' : 'pending',
    ...(opts?.heldReason ? { parkedAt: new Date().toISOString(), parkedReason: opts.heldReason, ...(opts.waitsFor ? { waitsFor: opts.waitsFor } : {}), ...(opts.coldSend ? { coldSend: opts.coldSend } : {}) } : {}),
    enqueuedAt: new Date(Math.min(opts?.queuedAt || Infinity, Date.now())).toISOString(),
    seq: nextEnqueueSeq(),
    // Additive: absent ⇒ the key never lands on the row, so an old-shaped row and
    // a new-shaped one are byte-identical on disk.
    ...(opts?.userUuid ? { userUuid: opts.userUuid } : {}),
    ...(opts?.relayTaken ? { relayedAt: opts.sentAt ?? 0 } : offeredNow(opts?.id) ? { relayedAt: 0, offered: true as const } : {}),
    ...(inherited ? { lineUuid: inherited, lineTries: 1 } : {}),
    ...(inherited && typeof opts?.lineAt === 'number' ? { lineAt: opts.lineAt } : {}),
    ...(opts?.closesPrompt ? { closesPrompt: true as const } : {}),
    ...(spokenStop(sessionId) ? { endsStop: spokenStop(sessionId) } : {}),
    ...(opts?.sentBy ? { sentBy: opts.sentBy } : {}),
    ...(standIn ? { standIn } : {}),
    ...(opts?.sentAs && opts.sentBy === 'agent' && !standIn ? { sentAs: opts.sentAs } : {}),
    ...(opts?.dictation?.ids.length ? { dictation: opts.dictation } : {}),
    ...(opts?.asSent !== undefined && opts.sentBy === 'person' ? { asSent: opts.asSent } : {}),
  };
  // Every row is on disk (synced) before its sender hears "queued", so that no restart or
  // crash can lose a message. A row held only in the cache and flushed a moment later would be
  // lost by a crash in that moment, though its sender had been told it was
  // queued. A failed write is tried again; then the row goes to the spool (session-queue-spool.ts),
  // or, for a row whose fate goes with it (relayed, once-only), its sender is told
  // (QueueNotStoredError) and sends again.
  let reworded: string | undefined;
  const write = (s: QueueStore): EnqueueOutcome => {
    if (demoAdmissionClosed()) return { queueDepth: 0, existing: null, refused: true };
    // Read at the write itself: a switch or a move may have begun since the send looked. Held, the row
    // goes with the task, and neither this session's CLI nor its stop takes it (session-stop.ts park).
    if (msg.status === 'pending' && switchingFrom(sessionId) !== undefined) parkRow(msg, switchHeldReason(sessionId));
    if (!s.queues[sessionId]) {
      s.queues[sessionId] = [];
    }
    // Taken once already, and no longer queued: it ran (or went), never a second time.
    if (opts?.onceById && opts.id && fateOf(s, opts.id) === 'taken' && !s.queues[sessionId].some((m) => m.id === opts.id)) {
      return { queueDepth: s.queues[sessionId].length, existing: null, ranAlready: true };
    }
    // A trigger fire's or a phone's row that left before it ran, and any row a person gave up (their Discard, or
    // a Stop that put the words back in their composer): a replay of it is not queued again. Words reach a
    // host's queue by two roads (the companion, and the Mac once it wakes): the later copy must not bring them
    // back. A row that waits for a Retry is parked, not removed.
    // So does a relayed one whose Discard was read after the relay's own look at its fate (daemon-connection.ts).
    if ((opts?.onceById || opts?.relayTaken) && opts.id && (isTriggerFireMessageId(opts.id) || isPhoneMessageId(opts.id) ? fateOf(s, opts.id) === 'removed' : givenUpByPerson(s, opts.id)) && !s.queues[sessionId].some((m) => m.id === opts.id)) {
      return { queueDepth: s.queues[sessionId].length, existing: null, ranAlready: true };
    }
    // A phone message the companion relayed, a row taken once: its fate is written with its row.
    if ((opts?.relayTaken || opts?.onceById) && opts.id) setFate(s, opts.id, 'taken');
    if (opts?.id) {
      const existing = s.queues[sessionId].find((m) => m.id === opts.id);
      if (existing) return { queueDepth: s.queues[sessionId].length, existing };
      // An automated wake whose subject has a row still unsent here (a send that raced its look, or
      // a host's own queue holding the row its leader handed it): that row, never a copy beside it.
      const wake = wakeKeyOfRowId(opts.id);
      const same = wake ? unsentEventRow(s.queues[sessionId], wake) : undefined;
      if (same) return { queueDepth: s.queues[sessionId].length, existing: same };
    }
    // This row's own earlier try landed (its write threw after the rename): not a second copy.
    if (s.queues[sessionId].some((m) => m.id === msg.id)) return { queueDepth: s.queues[sessionId].length, existing: null };
    // It was edited through the companion before it came: it goes in the new words, as their editor's, never the old.
    // What was made from his words (a letter's reply, a Board choice) was made from the new ones, and stays whole.
    const edited = opts?.relayTaken && !opts.relayComposed && opts.id ? rewordedTo(s, opts.id) : undefined;
    const as = edited && rewordingOf(msg, edited.by);
    if (edited && as) {
      reworded = edited.text;
      msg.message = rewordedRow(message, edited.text, { typed: msg.sentBy === 'person', ...as });
    }
    const after = opts?.queuedAt ? s.queues[sessionId].findIndex((m) => compareEnqueueOrder(msg, m) < 0) : -1;
    if (after < 0) s.queues[sessionId].push(msg);
    else s.queues[sessionId].splice(after, 0, msg);
    return { queueDepth: s.queues[sessionId].length, existing: null };
  };
  const spool = await import('./session-queue-spool.js');
  // A resend of an id the spool holds is that row.
  if (opts?.id && spool.spoolMayHoldRows()) {
    const spooled = await spool.spooledRow(opts.id);
    if (spooled?.sessionId === sessionId) return spooled;
  }
  const outcome = await storeRow(sessionId, msg, write, !(opts?.relayTaken || opts?.onceById), opts?.clock);
  if (outcome.refused) throw new DemoAdmissionClosedError();
  if (outcome.ranAlready) {
    log.session.info('message enqueue skipped: this queue took the id once already', { sessionId, messageId: msg.id });
    ranAlreadyRows.add(msg);
    return msg;
  }
  if (outcome.existing) {
    log.session.info('message enqueue deduped by id (already queued)', {
      sessionId, messageId: outcome.existing.id, queueDepth: outcome.queueDepth,
    });
    return outcome.existing;
  }
  if (msg.sentBy === 'person' && !inherited) noteRecentHumanMessage(sessionId, reworded ?? opts?.recentText ?? message, msg.enqueuedAt);
  if (rowLedger) try { rowLedger(sessionId, msg.id) } catch { /* the ledger logs its own failures */ }
  // Every row stored anew is a step of the delivery ledger here, whichever path queued it (a raw
  // enqueue emits no SESSION_MESSAGE_QUEUED: 2026-11-24 audit, a person's words had no row).
  void recordQueuedRow({ id: msg.id, sessionId, ...(opts?.source ? { source: opts.source } : {}), ...(opts?.taskId ? { taskId: opts.taskId } : {}), ...(msg.sentBy ? { sentBy: msg.sentBy } : {}) });
  log.session.info('message enqueued', { sessionId, messageId: msg.id, queueDepth: outcome.queueDepth });
  // A write that works takes what an earlier failed one left in the spool.
  if (!outcome.spooled && spool.spoolMayHoldRows()) void spool.drainQueueSpool().catch(() => 0);
  await carryOnIfReplaced(sessionId);
  return msg;
}

/**
 * Whether a message its sender sent to `sentTo` under the stop `sent` is from before a stop that ends it
 * (switch-stop.ts): one of the session it was sent to, or, when the task has another session by now, one a
 * person asked of that one.
 */
async function sentBeforeStop(sent: string | null, sentTo: string, sessionId: string): Promise<boolean> {
  const { sessionStops } = await import('./sessions/session-stop.js');
  if (overtakenByStop(await sessionStops.lastStop(sentTo), sent)) return true;
  if (sentTo === sessionId) return false;
  const here = await sessionStops.lastStop(sessionId);
  return !!here && !isSwitchStop(here);
}

/**
 * A switch or a move that ended while this row was on its way took the session's rows before it: the row goes
 * to the task's session now (engine-switch.ts carryIfReplaced). Never throws.
 */
async function carryOnIfReplaced(sessionId: string): Promise<void> {
  try {
    const { getSessionByClaudeId } = await import('./session-tracker.js');
    const { isSupersededSession } = await import('./sessions/engine-switch-marker.js');
    if (isSupersededSession(await getSessionByClaudeId(sessionId))) await (await import('./sessions/engine-switch.js')).carryIfReplaced(sessionId);
  } catch (err) {
    log.session.warn('message enqueue: a replaced session\'s row could not be carried on', { sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Rows enqueueMessage returned without storing: an `onceById` id this queue took once already (sendMessageToSession). */
const ranAlreadyRows = new WeakSet<QueuedMessage>();
/** Whether a send's row is such a one: its id was taken before, so this send stored nothing. */
export function tookIdBefore(row: QueuedMessage): boolean { return ranAlreadyRows.has(row); }

type EnqueueOutcome = { queueDepth: number; existing: QueuedMessage | null; refused?: true; ranAlready?: true; spooled?: true };

/** Tries of the queue write before the spool: a lock timeout already waited minutes, so it goes there at once. */
const ENQUEUE_RETRY_MS = [100, 500];

/**
 * Write `msg` with `write` (strict, synced), trying a failed write again. A write that reached
 * the disk and then threw counts as written (the file is read back for the row, so its sender
 * never sends a second copy). Still not written: into the spool when `spoolable`, else
 * QueueNotStoredError.
 */
async function storeRow(sessionId: string, msg: QueuedMessage, write: (s: QueueStore) => EnqueueOutcome, spoolable: boolean, clock?: Pick<import('../lib/step-clock.js').StepClock, 'mark'>): Promise<EnqueueOutcome> {
  let last: unknown;
  for (let attempt = 0; ; attempt++) {
    try {
      return await mutateStore(write, true, true, true, clock);
    } catch (err) {
      last = err;
      // Read back: a row that is there was written. A read that fails says nothing (the next try,
      // which skips a row already there, finds out), never "absent".
      const onDisk = await readQueueFileFresh({ readErrors: 'throw' }).then((s) => s.queues[sessionId]?.some((m) => m.id === msg.id), () => false);
      if (onDisk) return { queueDepth: 0, existing: null };
      if (err instanceof FileLockTimeoutError || attempt >= ENQUEUE_RETRY_MS.length) break;
      await new Promise((r) => setTimeout(r, ENQUEUE_RETRY_MS[attempt]));
    }
  }
  if (spoolable) {
    // The gate the write itself checks: a stopping Demo spools nothing.
    if (demoAdmissionClosed()) throw new DemoAdmissionClosedError();
    try {
      const { spoolRow } = await import('./session-queue-spool.js');
      await spoolRow(msg);
      return { queueDepth: 0, existing: null, spooled: true };
    } catch (err) {
      log.session.error('session message queue: the row could not be spooled either', { sessionId, messageId: msg.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  throw new QueueNotStoredError(last);
}

/**
 * Enqueue `message` until it is stored, however long the disk fails: for a line Walnut itself
 * carries whose start already happened (an ACP session spawned for it), where throwing would
 * lose the line or start the session twice. Each try is enqueueMessage's own (retries, spool).
 */
export async function enqueueUntilStored(sessionId: string, message: string, opts?: Parameters<typeof enqueueMessage>[2]): Promise<QueuedMessage> {
  // One id for every try: a try whose write landed unseen is the same row, never a second one.
  const once = { ...opts, id: opts?.id ?? generateId() };
  for (let wait = 1_000; ; wait = Math.min(wait * 2, 60_000)) {
    try {
      return await enqueueMessage(sessionId, message, once);
    } catch (err) {
      if (!(err instanceof QueueNotStoredError)) throw err;
      log.session.warn('a line Walnut carries could not be stored yet; trying again', { sessionId, waitMs: wait, error: err.message });
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

// Who sent a row (QueuedMessage.sentBy), and the sources a person types into.
export { PERSON_SEND_SOURCES, queueSentBy } from './sessions/send-sent-by.js';

/**
 * Enqueue a message AND notify session-runner + UI in one call.
 * This is the preferred entry point for sending messages to sessions.
 * Callers should use this instead of manually emitting SESSION_SEND + SESSION_MESSAGE_QUEUED.
 *
 * @param opts.source - identifies who sent the message (e.g. 'ui', 'agent', 'phase-hook')
 * @param opts.taskId - optional task ID associated with the session
 * @param opts.mode - optional permission mode override for the session
 * @param opts.interrupt - if true, interrupt the current turn before sending
 * @param opts.enqueueMessage - if provided, enqueue this text (may include image refs);
 *   the original `message` is used for bus events (UI display). Defaults to `message`.
 * @param opts.messageId - caller-supplied stable id (cloud relay `qm-mobile-*`).
 *   Idempotent: a duplicate id collapses onto the already-queued row (see
 *   enqueueMessage) so bridge replays / phone retries can't double-deliver.
 * @param opts.userUuid - pre-assigned v4 uuid for the CLI's user line (see
 *   QueuedMessage.userUuid). Optional; absent changes nothing.
 */
/**
 * With the org off (Settings → Org), Walnut's own background turns never reach Main or a VP
 * (org/org-enabled.ts ORG_OFF_BLOCKED_SOURCES). A backstop: each such path has its own gate.
 * Cheap while the org is on, which is almost always.
 */
async function refuseOrgDeliveryWhileOff(sessionId: string, source: string | undefined, taskId: string | undefined): Promise<void> {
  const { orgEnabledCached, isOrgEnabled, isOrgNode, ORG_OFF_BLOCKED_SOURCES, OrgOffError } = await import('./org/org-enabled.js');
  if (!source || !ORG_OFF_BLOCKED_SOURCES.has(source) || orgEnabledCached() || await isOrgEnabled()) return;
  const { getSessionByClaudeId } = await import('./session-tracker.js');
  const id = taskId ?? (await getSessionByClaudeId(sessionId).catch(() => null))?.taskId;
  if (!id) return;
  const { getTask } = await import('./task-manager.js');
  const task = await getTask(id).catch(() => null);
  if (!isOrgNode(task)) return;
  log.session.info('org off: background turn not sent to an org node', { sessionId, taskId: id, source });
  throw new OrgOffError();
}

export async function sendMessageToSession(
  sessionId: string,
  message: string,
  opts?: {
    source?: string;
    taskId?: string;
    mode?: string;
    interrupt?: boolean;
    enqueueMessage?: string;
    messageId?: string;
    userUuid?: string;
    stopFence?: string | null;
    /** A phone message relayed by the companion (DaemonConnection): its fate goes with its row. */
    relayTaken?: boolean;
    /** With relayTaken: `message` was made from his words, never replaced by them (sessions/relayed-row.ts). */
    relayComposed?: boolean;
    /**
     * With `messageId`: this queue takes the id once, ever (enqueueMessage `onceById`). A send of an id it took
     * already stores nothing and tells no one (no session send, no queued row in the panel); `onStored` is still
     * called, since what it sent is durable (it ran, or is queued). A trigger fire under the leader switch's takeover.
     */
    onceById?: boolean;
    /** A resend of a line that already went out keeps its uuid (see QueuedMessage.lineUuid). */
    lineUuid?: string;
    /** Answers a pending permission prompt although no person typed it (a leader answering its worker's question). */
    closesPrompt?: boolean;
    /** What a waiting task waited for (SessionSendEvent.endsWait). */
    endsWait?: boolean;
    /** When it was sent, for one that waited for this server (SessionSendEvent.sentAt). */
    sentAt?: number;
    /** The text already went through the hint pipeline (hints/hint-send.ts prepareHintedSend): enqueued as it is. */
    hinted?: boolean;
    /** A person's own words, when `message` holds more than them (a block the companion composed into a relayed send). */
    words?: string;
    /** The send's step clock (lib/step-clock.ts): its slow line names which part of the enqueue held it. */
    clock?: import('../lib/step-clock.js').StepClock;
    /** Asked right before the row is stored: false drops the send (SendNoLongerWantedError). */
    stillWanted?: () => boolean;
    /** A person's send: the recordings dictated into it and the box's text (stt/dictation-ids.ts), kept on its row. */
    dictation?: SentDictation;
    /**
     * Told the moment the row is on disk (or met the same id already queued), before anything else
     * this send waits for: the send is durable from here. A scheduled routine marks its run sent
     * here (cron/sent-run.ts). Every row is stored strictly (enqueueMessage): a disk failure throws
     * instead of leaving the row in the cache for a later flush, which a kill would lose. Never called for
     * a notice that rides the next message (held-notices.ts holds it). Called, never awaited; a throw is only logged.
     */
    onStored?: (msg: QueuedMessage) => void;
    /** Line it up for after the running turn instead of writing it into the live CLI: it can be edited or withdrawn until then (sessions/queue-after-turn.ts). */
    afterTurn?: boolean;
    /**
     * The stand-in that wrote these words, when the send itself runs after that stand-in's request
     * ended and so names another source (a thread reply: org/thread-reply.ts): the row keeps it
     * (QueuedMessage.standIn), and a hold's release sends it as that stand-in's.
     */
    standIn?: string;
    /**
     * Why this notice must start a turn although its kind asks nothing (sessions/wake-policy.ts):
     * e.g. a lead's team note that names a task waiting on it (org/lead-waits.ts). Without it, a
     * message of notices that ask nothing is held for the session's next message.
     */
    wakeReason?: string;
    /**
     * Store the line as it is, with none of Walnut's notes in front of it and no held row put back in
     * line with it (they wait for the next message): a quiet turn's line (held-notices-sweep.ts), which
     * a rider would turn into a line that is not its row alone.
     */
    bare?: boolean;
  },
): Promise<QueuedMessage> {
  // A stopping Demo takes no send, a timer's wake or retry included, before any side effect (sessions/demo-admission.ts).
  assertDemoAdmission();
  // A person's source from a browser under automation or a test run goes on as an agent's (sessions/stand-in-client.ts).
  if (opts?.source && sendSourceOf(opts.source) !== opts.source) opts = { ...opts, source: sendSourceOf(opts.source) };
  // A person's own words: they are using Walnut, so a live update waits (idle-gate.ts).
  if (queueSentBy(opts?.source) === 'person') noteUserActivity();
  // A send of anything but the quiet turn's own ends that quiet turn now, before any reader of
  // this send's edges asks (sessions/quiet-turn.ts).
  noteQuietTurnSend(sessionId, opts?.source);
  const { bus, EventNames } = await import('./event-bus.js');
  // A session an engine switch replaced never takes a message: it goes to the
  // task's active session (sessions/engine-switch.ts).
  const { activeSessionFor, movingFrom } = await import('./sessions/engine-switch.js');
  const sentTo = sessionId;
  // A person types in the new session's own chat as it starts: theirs waits for it, so the chat stays where they are.
  sessionId = await activeSessionFor(sessionId, { ...(opts?.messageId ? { messageId: opts.messageId } : {}), wait: isPersonSendSource(opts?.source) });
  const { getSessionByClaudeId } = await import('./session-tracker.js');
  const areaRecord = await getSessionByClaudeId(sessionId);
  opts?.clock?.mark('enqueue.record');
  // Something went into the task's session: a stop after it is news to its lead (sessions/task-input-clock.ts).
  // Taken back, with the lead traffic stamp below, when the send then stores nothing (dropMarks).
  const unnoteInput = noteTaskInput(areaRecord?.taskId ?? opts?.taskId);
  let unnoteTraffic = (): void => {};
  /**
   * A send that stores nothing leaves none of the marks that say it went in. Kept as they are: the
   * person's activity (they did use Walnut) and the end of a quiet turn (sessions/quiet-turn.ts: its
   * unsent row is already taken back; the next idle turn end schedules another).
   */
  const dropMarks = (): void => { unnoteTraffic(); unnoteInput(); };
  // Every throw from here until the row is stored (a refusal below, a note that failed, a gate
  // the deadline shut) takes the marks back; one after it keeps them, the row went in.
  let stored = false;
  try {
    // A person stopped this session: only a person's words start work in it (sessions/person-stop.ts).
    // Theirs end that here, before any note or row of this send is decided; any other is held below.
    const { GO_ON_SOURCES, personStopHolds } = await import('./sessions/person-stop.js');
    const personStop = await personStopHolds(sessionId, opts?.source, areaRecord ?? null);
    if (personStop && GO_ON_SOURCES.has(opts?.source ?? '')) {
      log.session.info('person stop: a send that only says go on is not made', { sessionId, source: opts?.source, stoppedAt: personStop.at });
      throw new SendNoLongerWantedError();
    }
    // The router's wake passes only inside router/wake.ts's own grant, into a router session.
    const { assertAreaDelivery } = await import('./router/delivery-scope.js');
    const scopedArea = assertAreaDelivery(areaRecord, sessionId, opts?.source, opts?.messageId);
    await refuseOrgDeliveryWhileOff(sessionId, opts?.source, opts?.taskId);
    // Its task is moving to another host or changing its engine: the row is held here and goes with the task.
    // Or a leader switch holds it (stopped in the data home, its records not yet in place): the switch releases it.
    const { heldBySwitch } = await import('./sessions/switch-hold.js');
    const heldForMove = movingFrom({ sessionId }) ? switchHeldReason(sessionId) : heldBySwitch(areaRecord) ? MOVE_HELD_REASON : undefined;
    // A message lined up for after the running turn waits in the queue, parked, until that turn ends.
    const { AFTER_TURN_REASON, holdsForRunningTurn, noteAfterTurnHold } = await import('./sessions/queue-after-turn.js');
    // The user's own words from the console (a chat line, a card reply) never wait for a turn's end:
    // the session reads them at its next step. A card reply can change or stop the work in progress,
    // so holding it through a long turn lets the session continue on outdated instructions. A wait
    // the user asks for comes from the phone's send (source mobile, afterTurn), and is kept.
    // Its answer to an open prompt, and a move's hold, are another matter: the row goes with those.
    const heldForStop = personStop && !heldForMove ? PERSON_STOP_REASON : undefined;
    const heldForTurn = !heldForMove && !heldForStop && opts?.afterTurn === true && opts?.interrupt !== true && opts?.source !== 'ui' && await holdsForRunningTurn(sessionId)
      ? AFTER_TURN_REASON : undefined;
    // A task that moved since its session was told rides a place note on this
    // message, in the same row, so it never costs a turn (sessions/place-notice.ts).
    opts?.clock?.mark('enqueue.holds');
    const { pendingPlaceNotice } = await import('./sessions/place-notice.js');
    const place = scopedArea ? null : await pendingPlaceNotice(sessionId);
    // A restart that killed the session's process rides the same way, on
    // whichever message reaches it first (sessions/restart-notice.ts).
    const { pendingRestartNotice } = await import('./sessions/restart-notice.js');
    const restart = await pendingRestartNotice(sessionId);
    // A session Walnut moved out of a folder that was gone hears so the same way (sessions/folder-gone.ts).
    const { pendingFolderMovedNotice } = await import('./sessions/folder-gone.js');
    const folderMoved = await pendingFolderMovedNotice(sessionId);
    // An engine switch with no message ran no turn: the context it carried leads this message (sessions/engine-switch-io.ts).
    const { pendingSwitchContext } = await import('./sessions/engine-switch-io.js');
    const switchContext = scopedArea ? null : await pendingSwitchContext(sessionId);
    // One task's message to another is stamped first, so a lead's team note never repeats what this
    // message tells it (org/lead-traffic.ts).
    const { noteQueuedMessage } = await import('./org/lead-traffic.js');
    if (!scopedArea) unnoteTraffic = await noteQueuedMessage(sessionId, opts?.enqueueMessage ?? message);
    // The main agent's org update rides the same way: one folded note, never a turn (org/org-store.ts).
    const { pendingOrgDigest } = await import('./org/org-store.js');
    const digest = scopedArea ? null : await pendingOrgDigest(sessionId);
    // A status change of a task it asked something rides the same way (sessions/status-push.ts).
    const { pendingLiveStatusNote } = await import('./sessions/status-push.js');
    const statusNote = scopedArea ? null : await pendingLiveStatusNote(sessionId);
    // Every message is escaped, and a turn nobody typed still carries the message
    // hints a human send would (hints/hint-send.ts), unless its sender composed them.
    const { prepareQueuedHintedSend } = await import('./hints/hint-send.js');
    const rawBody = opts?.enqueueMessage ?? message;
    // What a plugin App shows (an editor, a test run) rides the same way: what
    // changed since this session last read it, never a turn (sessions/app-state.ts).
    const { pendingAppState } = await import('./sessions/app-state.js');
    const appState = scopedArea ? null : await pendingAppState(sessionId, rawBody);
    // A peer's message into a waiting task says the wait comes back (task-wait-resume.ts).
    const { waitNoteFor } = await import('./task-wait-resume.js');
    const waitNote = await waitNoteFor(sessionId, opts?.source, opts?.endsWait === true);
    // A lead that handed its project over hears so on every message that still reaches it (org/retired-lead.ts).
    const { pendingRetiredLeadNote } = await import('./org/retired-lead.js');
    const retiredNote = scopedArea ? null : await pendingRetiredLeadNote(sessionId, rawBody);
    // A background notice that waited for this message rides in front of it (sessions/held-notices.ts).
    const { pendingHeldNotices } = await import('./sessions/held-notices.js');
    const heldNotes = scopedArea ? null : await pendingHeldNotices(sessionId);
    // An answer given for the user that was taken back, which its task has not heard yet (sessions/ask-withdraw.ts).
    const { pendingWithdrawnNote } = await import('./sessions/ask-withdraw.js');
    const withdrawn = await pendingWithdrawnNote(sessionId);
    // Whatever a person did not type is framed here, so the transcript says who sent it (sessions/send-frame.ts).
    opts?.clock?.mark('enqueue.notes');
    const framedBody = opts?.hinted && sentFramed(message, rawBody) ? rawBody : frameForSource(rawBody, opts?.source);
    const outputMode = opts?.hinted ? null : await prepareQueuedHintedSend(sessionId, opts?.source, framedBody, opts?.clock);
    const composed = outputMode?.enqueueText ?? framedBody;
    // Every line of a person's words says which app it came from (sessions/sent-from.ts), whichever path sent it.
    const body = sentByPerson(opts?.source) && !scopedArea
      ? await (await import('./hints/hint-send.js')).withSentFromNet(composed) : composed;
    // A slash command must start its line or the CLI no longer reads it as one: Walnut's notes wait
    // for the next message (each is told only when the row holds it, below).
    const slashCommand = body.trimStart().startsWith('/');
    // A line that goes as it is, with no note of Walnut's in front of it (a slash command, or a quiet
    // turn's line, opts.bare): those notes, and the held rows a send puts back in line, wait for the next message.
    const bare = slashCommand || opts?.bare === true;
    // App state leads: an App's AI-only brief counts only at the head of a line (lib/ai-only-envelope.ts).
    // Every word of Walnut's notes sits inside an envelope: loose words in front of the body read as the
    // person's (sessions/send-frame.ts frameLooseText). A note with nothing loose is unchanged.
    const rider = (t: string | null | undefined): string | undefined => (t ? frameLooseText(t) : undefined);
    // A person's words, and a stand-in's (a browser under automation, a test run: an agent's now, still a message to act on):
    // never held for later (below).
    const personWords = PERSON_SEND_SOURCES.has(opts?.source ?? '') || opts?.source === AUTOMATED_SEND_SOURCE || opts?.source === TEST_RUN_SEND_SOURCE
      || queueSentBy(opts?.source) === 'person';
    // His own words lead his line: the row's sentBy 'person' (sentByPerson), the one test the line's
    // order, the brake and a task's start read. A browser under automation is an agent acting.
    const hisWords = sentByPerson(opts?.source);
    // Walnut's notices about other things. On a person's message they go AFTER his words, never in
    // front (sessions/person-words-first.ts: 2026-12-03, a status notice in front of his words twice
    // read as the whole line, and the lead answered only the agent-ack line).
    // The App state notes ("Background, not a request") among them.
    // A fixed sentence of a note this conversation already holds rides as its short form (hints/standing-lines.ts).
    const ridingNotes = [digest, statusNote, heldNotes] as Array<{ text: string } | null | undefined>;
    const standing = scopedArea || !ridingNotes.some((n) => n?.text) ? null : await import('./hints/standing-lines.js').then((m) => m.standingFor(sessionId));
    if (standing) for (const note of ridingNotes) if (note?.text) note.text = standing.swap(note.text);
    const notes = [appState?.notes, place?.text, folderMoved?.text, restart?.text, digest?.text, statusNote?.text, heldNotes?.text, withdrawn?.text, waitNote, retiredNote].map(rider).filter(Boolean) as string[];
    // What leads every line, his too: an App's AI-only briefs (an AI-only flag counts only at a line's
    // head, so the brief stays hidden from every reader) and the conversation an engine switch carried
    // (history before the message, not a notice).
    const leads = [appState?.briefs, switchContext?.text].map(rider) as (string | undefined)[];
    const enqueueText = bare ? body : composeLine({ appState: leads[0], notes, switchContext: leads[1], body, personFirst: hisWords });
    /** Mark told each note `carrier` (stored as row `rowId`) holds; App state and held notices it does not are put back. */
    const tellCarried = async (carrier: string, rowId?: string, unread = false): Promise<void> => {
      // Each note as the row holds it (framed where it had loose words).
      const holds = (t: string): boolean => !!t && carrier.includes(rider(t)!);
      // A place note leads a line that carries no person's words, and follows his words in one that does.
      if (place?.text && (hisWords ? holds(place.text) : carrier.startsWith(rider(place.text)!))) await place.markTold();
      if (digest && holds(digest.text)) await digest.markTold();
      if (restart && holds(restart.text)) await restart.markTold();
      if (folderMoved && holds(folderMoved.text)) await folderMoved.markTold();
      if (switchContext && holds(switchContext.text)) await switchContext.markTold();
      // '': its notices told nothing this session was not given already (sessions/notice-content-once.ts).
      if (statusNote && carrier && (statusNote.text === '' || holds(statusNote.text))) statusNote.markTold();
      // A parked row is not read yet: a later message may enter the turn first and must not go short on its word.
      if (standing && carrier && !unread) await standing.told(carrier);
      if (withdrawn && holds(withdrawn.text)) await withdrawn.markTold();
      if (appState) {
        // Its briefs lead the line and its notes may follow his words: told when the row holds both.
        if ((!appState.briefs || holds(appState.briefs)) && (!appState.notes || holds(appState.notes))) appState.markTold();
        else appState.release();
      }
      if (heldNotes) {
        // Off the file once the row that carries them is stored (held-notices.ts): never awaited.
        // '': as the status note's above.
        if (carrier && (heldNotes.text === '' || holds(heldNotes.text))) heldNotes.markTold(rowId);
        else heldNotes.release();
      }
    };
    // Nothing but notices that ask nothing: never written to the CLI on its own, not even into a running
    // turn (a line that reaches the CLI as its turn ends starts a turn of its own: 2026-11-16, three
    // waiting / stopped notices into the Walnut VP 1 to 5 s after its last words, each an agent-ack
    // turn). It is held and rides in front of the session's next message (sessions/wake-policy.ts);
    // Walnut's other notes and hints wait, as they are, for that message.
    const { rowRides, holdRidingNotice } = await import('./sessions/wake-policy.js');
    // A person's words (personWords, above) are never held for later: not as a riding notice, not
    // for a cold session's next wake.
    // While its task changes its session, such a notice waits there too and goes on to the new one (held-notices-sweep.ts whereNow).
    if (!opts?.wakeReason && !opts?.interrupt && (!heldForMove || movingFrom({ sessionId })) && !heldForTurn && !personWords && rowRides(framedBody)) {
      await tellCarried('');
      if (opts?.stillWanted && !opts.stillWanted()) throw new SendNoLongerWantedError();
      stored = true;
      // Held in memory now and written to the held-notices file behind it, never awaited.
      void holdRidingNotice(sessionId, framedBody);
      log.session.info('notice rides the next message: it asks nothing', { sessionId, source: opts?.source });
      const now = new Date();
      return { id: opts?.messageId ?? `rides-${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`, sessionId, message: framedBody, status: 'pending', enqueuedAt: now.toISOString(), seq: 0 };
    }
    // Cache-aware delivery (sessions/cold-hold.ts): a message that can wait, to a session gone cold, is
    // held for its next wake. Any other send first puts the held ones back in line in front of it, so
    // they go out with it in one line.
    const coldHold = await import('./sessions/cold-hold.js');
    const { waitsWhenCold } = await import('./sessions/wake-policy.js');
    const mayWait = !opts?.wakeReason && !opts?.interrupt && !opts?.closesPrompt && !heldForMove && !heldForStop && !heldForTurn && !scopedArea
      && !slashCommand && !personWords
      && !opts?.messageId?.startsWith('qm-inbox-') && !opts?.messageId?.startsWith('qm-route-') && waitsWhenCold(framedBody, opts?.source);
    // The hold takes at most COLD_HOLD_MAX_COUNT rows: the one that would be the last goes now, the others in front of it.
    const heldCold = mayWait && await coldHold.sessionIsCold(sessionId) && !(await coldHold.holdIsFull(sessionId)) ? coldHold.COLD_HOLD_REASON : undefined;
    // Not in front of a slash command (it must start its line), nor for a move or a running turn's
    // hold: those rows wait for the next line that goes, or the sweep sends them.
    const released = heldCold || heldForMove || heldForStop || heldForTurn || bare ? null : await coldHold.releaseColdHolds(sessionId, 'a message that goes now');
    opts?.clock?.mark('enqueue.cold');
    let msg: QueuedMessage;
    try {
      if (opts?.stillWanted && !opts.stillWanted()) throw new SendNoLongerWantedError();
      msg = await enqueueMessage(sessionId, enqueueText, {
        // A person's words this queue filed (prepareQueuedHintedSend): the row takes the id they were filed under (hint-send.ts rowId).
        id: opts?.messageId ?? outputMode?.rowId,
        recentText: message,
        ...(opts?.stopFence !== undefined ? { stopFence: opts.stopFence, sentTo } : {}),
        ...(opts?.userUuid ? { userUuid: opts.userUuid } : {}),
        ...(opts?.relayTaken ? { relayTaken: true, ...(opts.relayComposed ? { relayComposed: true } : {}), ...(opts.sentAt !== undefined ? { sentAt: opts.sentAt } : {}) } : {}),
        ...(opts?.onceById && opts.messageId ? { onceById: true } : {}),
        ...(opts?.lineUuid ? { lineUuid: opts.lineUuid } : {}),
        ...(opts?.closesPrompt || isPersonSendSource(opts?.source) ? { closesPrompt: true } : {}),
        ...(queueSentBy(opts?.source) ? { sentBy: queueSentBy(opts?.source) } : {}),
        ...(opts?.source ? { sentAs: { source: opts.source, ...(opts.endsWait ? { endsWait: true as const } : {}) } } : {}),
        ...(opts?.dictation && hisWords ? { dictation: opts.dictation } : {}),
        // His words before anything of Walnut's goes around them, whichever way he sent them (sessions/as-sent.ts).
        ...(hisWords ? { asSent: asSentOf(opts?.words ?? message, opts?.enqueueMessage ?? message) } : {}),
        ...(heldForMove || heldForTurn ? { heldReason: heldForMove ?? heldForTurn } : {}),
        ...(heldCold || heldForStop ? { heldReason: heldForStop ?? heldCold, coldSend: { source: opts?.source ?? 'unknown', ...(opts?.endsWait ? { endsWait: true as const } : {}) } } : {}),
        ...(opts?.source ? { source: opts.source } : {}), ...(opts?.taskId ? { taskId: opts.taskId } : {}),
        ...(opts?.standIn ? { standIn: opts.standIn } : {}),
        ...(opts?.clock ? { clock: opts.clock } : {}),
      });
    } catch (err) {
      appState?.release();
      heldNotes?.release();
      // Held rows this send put back in line go out on their own.
      if (released?.count) coldHold.sendReleased(sessionId, released);
      throw err;
    }
    opts?.clock?.mark('enqueue.store');
    if (ranAlreadyRows.has(msg)) {
      // Taken once already (it ran, or went): nothing is stored and nothing is told; the notes this send would have carried wait.
      await tellCarried('');
      if (released?.count) coldHold.sendReleased(sessionId, released);
      dropMarks();
      stored = true;
      if (opts?.onStored) {
        try { opts.onStored(msg); } catch (err) { log.session.warn('onStored hook threw', { sessionId, messageId: msg.id, error: err instanceof Error ? err.message : String(err) }); }
      }
      return msg;
    }
    stored = true;
    if (opts?.onStored) {
      try { opts.onStored(msg); } catch (err) { log.session.warn('onStored hook threw', { sessionId, messageId: msg.id, error: err instanceof Error ? err.message : String(err) }); }
    }
    // His words: the turn that takes this row may not end on the agent-ack line alone (sessions/ack-on-person.ts).
    if (msg.sentBy === 'person') notePersonRow(msg.id, message);
    const source = opts?.source ?? 'unknown';
    // An ask into a lead's team from outside it (the user, the main agent, another team) is the
    // lead's to know: its next team note lists it (org/team-asks.ts). Fire and forget.
    // A test run's words are never the user's (test-run.ts): read now, while the request is surely open.
    if (!scopedArea && ambientTestRun() === undefined) {
      void import('./org/team-asks.js').then((m) => m.noteTeamAsk(sessionId, message, rawBody, opts?.source, msg.id)).catch(() => {});
    }
    // A repeat collapsed onto the row already queued: only the row that holds the note counts.
    await tellCarried(msg.message, msg.id, msg.status === 'parked');
    if (outputMode && msg.message.includes(outputMode.enqueueText)) await outputMode.commit(undefined, { unread: msg.status === 'parked' });

    // Ask Walnut drift repair — AWAITED before SESSION_SEND is emitted, because
    // the record profile is consumed exactly when this send triggers a cold
    // --resume (resolveResumeArgs); a fire-and-forget would lose that race and
    // ship the stale persona one more spawn. Cheap by construction: an ordinary
    // session pays one indexed record read and early-returns; only a real
    // Ask-Walnut session rebuilds, at most once per TTL. Never fails a send —
    // the helper catches everything internally.
    try {
      const { refreshWalnutSessionProfile } = await import('./sessions/personal-ai-lane.js');
      await refreshWalnutSessionProfile(sessionId);
    } catch { /* stale persona until next attempt */ }
    opts?.clock?.mark('enqueue.told');

    // Again at the edge itself: a quiet turn begun while this send was on its way is no longer quiet
    // when any reader of this edge asks.
    noteQuietTurnSend(sessionId, opts?.source);
    // A repeat collapsed onto a row already queued is no hold of this call.
    const holdsRow = heldForTurn !== undefined && msg.status === 'parked' && msg.parkedReason === heldForTurn;
    if (holdsRow) noteAfterTurnHold(sessionId);
    const holdsStop = heldForStop !== undefined && coldHold.isPersonStopHold(msg);
    const holdsCold = holdsStop || (heldCold !== undefined && coldHold.isColdHold(msg));
    const heldShown = holdsCold || coldHold.waitsForNextSession(msg) ? await coldHold.heldViewOf(sessionId, msg.id) : undefined;
    if (holdsCold) {
      coldHold.noteColdHold(sessionId);
      log.session.info(holdsStop ? 'person stop: message held until a person speaks to the session' : 'cold hold: message held for the session\'s next wake', { sessionId, messageId: msg.id, source });
    }
    // A row held here is a step of its own in the delivery ledger (sessions/delivery-ledger.ts), so a wait
    // of up to the hold's max (15 minutes) reads as held, and why, not as queued (2026-11-23 audit).
    if (holdsCold || holdsRow) {
      const why = holdsStop ? 'held: a person stopped the session, and it goes in with their next message' : holdsCold ? `held for the session's next wake (it is cold), at the latest ${heldShown?.heldRetryAt ?? 'within 15 minutes'}` : 'held for the end of the running turn';
      void import('./sessions/delivery-ledger.js').then((l) => l.recordDelivery({ step: 'parked', id: msg.id, sessionId, why, via: 'wait' })).catch(() => {});
    }

    // Tell session-runner to process the queued message (a row held for a move, for the turn's end or
    // for a cold session's next wake waits for it). Held rows that went back in line in front of it and
    // end the task's wait (a watcher's news) end it with this send.
    if (!heldForMove && !heldForNextSession(msg.parkedReason) && !holdsRow && !holdsCold && !demoAdmissionClosed()) bus.emit(EventNames.SESSION_SEND, {
    sessionId,
    taskId: opts?.taskId,
    message,
    mode: opts?.mode,
    interrupt: opts?.interrupt || undefined,
    ...(opts?.endsWait || released?.endsWait ? { endsWait: true } : {}),
    ...(opts?.sentAt !== undefined ? { sentAt: opts.sentAt } : {}),
    rows: [{ id: msg.id }],
  }, ['session-runner'], { source });
    // A session its host runs and judges keeps its holds there: the held row goes to the host now,
    // whose own queue-after-turn and cold hold release it (sessions/handed-holds.ts). After the emit:
    // a held row starts no send here, and nothing of this reaches a host before a send that goes.
    if (holdsRow || holdsCold) {
      const { handHeldRowsToHost } = await import('./sessions/handed-holds.js');
      handHeldRowsToHost(sessionId);
    }

    // Tell UI so the message appears immediately in the session panel. A quiet turn's row is Walnut's
    // own upkeep, not a message: the panel shows its note instead, and its history row says what it was.
    // A kept quiet row carries someone's words: shown like any Walnut notice, so a Stop's Retry reaches it.
    if (!isQuietRowId(msg.id) || isKeptQuietRowId(msg.id)) bus.emit(EventNames.SESSION_MESSAGE_QUEUED, {
      sessionId,
      messageId: msg.id,
      message,
      source,
      ledgered: true,
      ...(msg.sentBy ? { sentBy: msg.sentBy } : {}),
      // An agent's row as stored: a peer's note is enveloped only here (`message`
      // is its bare text), and the panel shows and folds the card it will become.
      ...(msg.sentBy === 'agent' && msg.message !== message ? { queuedText: msg.message } : {}),
      ...(msg.sentBy !== 'agent' && msg.message !== message ? { rowText: msg.message } : {}),
      // His own words where `message` is Walnut's text around them (an answer to a letter, a Board choice): what his bubble shows.
      ...(opts?.words !== undefined && msg.asSent !== undefined ? { asSent: msg.asSent } : {}),
      // The send's user line: the proof the row is that send's when its answer is lost (web api/session-send.ts).
      ...(msg.userUuid ? { userUuid: msg.userUuid } : {}),
      enqueuedAt: msg.enqueuedAt,
      ...(holdsRow ? { afterTurn: true as const } : {}),
      // Voice Accuracy pairs the box's text with these recordings exactly (stt/learn-from-sends.ts). From
      // the row: a resend that collapses onto it, hours later, names them too.
      ...dictationEventFields(msg.dictation),
      ...(heldShown?.heldReason ? { heldReason: heldShown.heldReason, ...(heldShown.heldRetryAt ? { heldRetryAt: heldShown.heldRetryAt } : {}) } : {}),
    }, ['main-ai'], { source });

    return msg;
  } catch (err) {
    if (!stored) dropMarks();
    throw err;
  }
}

/** A send whose `stillWanted` said no before its row was stored: nothing was queued. */
export class SendNoLongerWantedError extends Error {
  constructor() { super('send no longer wanted'); this.name = 'SendNoLongerWantedError'; }
}

/**
 * The revoked host a session runs on, or null (session-channel/revoked-reach.ts `send`): its queue then
 * hands out only a person's own lines; every other row is parked with why (a peer's, a routine's, a
 * recovery's), so nothing automated reaches a host the person revoked. Read only while a ban stands.
 */
async function revokedHostOfSession(sessionId: string): Promise<string | null> {
  const { anyHostRevoked, revokedAs } = await import('./session-channel/revoked-hosts.js');
  if (!anyHostRevoked()) return null;
  // A session's host is read from its row once a minute at most, not on every hand-out (R2-N4).
  const kept = sessionHostSeen.get(sessionId);
  const fresh = !!kept && Date.now() - kept.at < SESSION_HOST_TTL_MS;
  const host = fresh ? kept!.host : (await import('./session-db.js')).sessionJudgeInStore(sessionId)?.host ?? null;
  if (!fresh) sessionHostSeen.set(sessionId, { host, at: Date.now() });
  if (sessionHostSeen.size > 2_000) sessionHostSeen.clear();
  return host && revokedAs(host) ? host : null;
}
const SESSION_HOST_TTL_MS = 60_000;
const sessionHostSeen = new Map<string, { host: string | null; at: number }>();

/** Park every pending row of `queue` a person did not type, on revoked host `host` (revokedHostOfSession). */
function parkAutomatedOnRevoked(queue: QueuedMessage[], host: string | null): void {
  if (!host) return;
  for (const m of queue) {
    if (m.status === 'pending' && m.sentBy !== 'person') parkRow(m, `Not sent: the host ${host} is revoked; only your own messages reach a session already running there. Allow the host again, then Retry.`);
  }
}

/**
 * A session a person stopped (sessions/person-stop.ts) is handed nothing, whoever asks: a person's
 * word ends the stop before its row comes here. The last gate, and the one a new way of waking a
 * session meets without knowing of it.
 */
async function personStopped(sessionId: string): Promise<boolean> {
  return !!(await (await import('./sessions/person-stop.js')).personStopNow(sessionId));
}
function parkForPersonStop(queue: QueuedMessage[]): boolean {
  const waiting = queue.filter((m) => m.status === 'pending');
  for (const m of waiting) holdForPersonStop(m);
  return waiting.length > 0;
}
/**
 * After a hand-out held rows: true when the person spoke between its look at the stop and its write,
 * so their own words may be among them. What it held is back in line then, and the hand-out runs again.
 */
async function spokeMeanwhile(sessionId: string): Promise<boolean> {
  const { noteColdHold, releaseColdHolds } = await import('./sessions/cold-hold.js');
  noteColdHold(sessionId);
  if (await personStopped(sessionId)) return false;
  await releaseColdHolds(sessionId, 'the person spoke meanwhile');
  return true;
}

/**
 * Mark the next deliverable run of 'pending' messages for a session as 'processing'.
 * Returns the messages that were marked (the batch to send to Claude).
 * Returns empty array if no pending messages.
 *
 * A row carrying a pre-assigned `userUuid` (a question's head row) is never
 * batched: at the head it goes alone, otherwise the run stops before it
 * (splitBatchAtUuid), so every line carries at most one uuid. Nor is a row another
 * road may have carried to the session already (relay-fates.ts goesAlone). A uuid row is
 * still delivered while a turn runs: holding it in Walnut's queue hid the user's
 * message from the CLI until the turn ended (2026-10-23, 8 minutes).
 *
 * The batch is one stdin line. Rows that already went out in a line (they carry
 * its `lineUuid`) go out again alone and together, under that uuid; fresh rows
 * never join them. Fresh rows get their line's uuid here, in the same write
 * that marks them, so a crash right after can never send them under another.
 * `tracked`: the CLI they go to reports its queue (QueuedMessage.lineTracked).
 *
 * A quiet turn's row (sessions/quiet-turn.ts, Walnut's idle compaction) goes out
 * only as the live quiet turn's own row, to a CLI between turns (`midTurn` false),
 * with nothing else waiting. Otherwise it is dropped here, in the same write: a
 * stale `/compact` never runs in front of, beside or inside anyone's turn. A kept quiet row of
 * Walnut's tells only (isRidingQuietRowId) past its quiet turn is never taken alone: it waits for
 * the next row and goes in line with it. So does a kept row of held notes (isHeldNotesRowId) past its
 * quiet turn (its cap, a restart, a retry after it) while its task is held for the user
 * (sessions/held-for-user.ts): alone it would be a normal turn, which moves that task on his board.
 */
export async function markProcessing(
  sessionId: string,
  stopFence?: string | null,
  opts?: { tracked?: boolean; midTurn?: boolean },
): Promise<QueuedMessage[]> {
  // A stopping Demo hands no row to a live write or a cold --resume: the rows stay pending (sessions/demo-admission.ts).
  if (demoAdmissionClosed()) return [];
  const revokedOn = await revokedHostOfSession(sessionId);
  const stoppedByPerson = await personStopped(sessionId);
  let heldNow = false;
  // A session spawned before its default instructions changed learns the changed
  // lines on the first line frozen for it (sessions/instruction-notice.ts). Read before the lock, and
  // only when a fresh row waits to be frozen.
  const routing = await pendingTaskRouting(sessionId);
  const liveQuietRow = quietTurnRow(sessionId);
  const heldNotesWait = await heldNotesRowWaits(sessionId, liveQuietRow);
  const dropped: string[] = [];
  const pending = await mutateStore((s) => {
    if (demoAdmissionClosed()) return [];
    // As in markNextProcessing: nothing goes out to a session a switch is replacing.
    if (switchingFrom(sessionId)) return [];
    const queue = s.queues[sessionId];
    if (!queue) return [];
    for (let i = queue.length - 1; i >= 0; i--) {
      const m = queue[i]!;
      // A quiet row that carries someone's words is never dropped: past its quiet turn it is a normal row.
      if (m.status !== 'pending' || !isQuietRowId(m.id) || isKeptQuietRowId(m.id)) continue;
      const others = queue.some((o) => o !== m && (o.status === 'pending' || o.status === 'processing'));
      if (m.id === liveQuietRow && !others && !opts?.midTurn) continue;
      queue.splice(i, 1);
      dropped.push(m.id);
    }
    if (queue.length === 0) { delete s.queues[sessionId]; return []; }
    parkAutomatedOnRevoked(queue, revokedOn);
    if (stoppedByPerson) heldNow = parkForPersonStop(queue);
    setAsideEdited(queue);
    if (stopFence !== undefined) {
      for (const message of queue) {
        if (message.status !== 'pending' || (message.stopFence ?? null) === stopFence) continue;
        parkRow(message, STOP_PARKED_REASON);
      }
    }
    const pendingRows = queue.filter((m) => m.status === 'pending');
    // Walnut's tells to the session past their quiet turn (quiet-turn.ts isRidingQuietRowId: rows
    // written before 2026-12-09) never go alone: they wait, kept, and ride the next row (a restart's drain included).
    // A held-notes row past its quiet turn, its task held for the user, waits the same way (in doubt
    // too: only when nothing else waits, so it never holds up a row behind it).
    const waits = (m: QueuedMessage) => m.id !== liveQuietRow && ((isRidingQuietRowId(m.id) && isFreshRow(m)) || (heldNotesWait && isHeldNotesRowId(m.id)));
    if (pendingRows.length && pendingRows.every(waits)) return [];
    // Before a row that goes alone they wait on: nothing rides in its line.
    const next = pendingRows.find((m) => !waits(m));
    const line = next && goesAlone(next) ? pendingRows.filter((m) => !waits(m)) : pendingRows;
    const head = line[0];
    if (!head) return [];
    const run: QueuedMessage[] = [];
    for (const m of line) {
      if (m.lineUuid !== head.lineUuid) break;
      run.push(m);
    }
    // A fresh line's rows go person's words first (sessions/person-words-first.ts): a notice held for
    // this line (a cold hold put back, a quiet tell) never leads his message. A line that went out
    // once keeps its order byte for byte.
    const batch = head.lineUuid ? inLineOrder(run) : personRowsFirst(splitBatchAtUuid(run));
    // A fresh line whose order is not the queue's keeps it on its rows, for a resend; one in queue
    // order keeps none (a value left from a line it went out in before would mis-sort it).
    if (!head.lineUuid) {
      const reordered = batch.some((m, i) => m !== run[i]);
      batch.forEach((m, i) => { if (reordered) m.lineAt = i; else delete m.lineAt; });
    }
    // The notice leads the line, or, when his words lead it, ends it (sessions/person-words-first.ts):
    // on the last row, so every reader (the host's once-only check too) finds it at the line's end.
    const personLed = batch[0]!.sentBy === 'person';
    const carrier = personLed ? batch[batch.length - 1]! : batch[0]!;
    if (routing && isFreshRow(carrier)) {
      const freshText = staleTriggerText(carrier.message, carrier.enqueuedAt, Date.now()) ?? carrier.message;
      // The whole line counts: Walnut's notes at its head may lead a person's message.
      carrier.message = routing.apply(freshText, queue, batch.map((m) => (m === carrier ? freshText : m.message)), personLed);
    }
    // A fresh line holds each hint once, however many rows it merges, the last copy kept (it is
    // the newest state), and one threads note: a cleanup joins the filing note, as in one row
    // (hints/hint-send.ts planHints). A row that must stay byte-exact still counts as carrying its blocks.
    if (!head.lineUuid && batch.length > 1) {
      const folded = foldTidyIntoThreads(batch.map((m) => ({ message: m.message, fresh: isFreshRow(m) })));
      batch.forEach((m, i) => { m.message = folded[i]; });
      const seen = new Set<string>();
      for (const m of [...batch].reverse()) {
        if (isFreshRow(m)) m.message = dropRepeatedHintBlocks(m.message, seen);
        else for (const b of hintBlocksIn(m.message)) seen.add(b);
      }
    }
    const lineUuid = head.lineUuid ?? lineUuidFor(batch);
    const now = Date.now();
    for (const m of batch) {
      m.status = 'processing';
      m.lineUuid = lineUuid;
      m.lineTries = (m.lineTries ?? 0) + 1;
      if (opts?.tracked) m.lineTracked = true;
      m.message = staleTriggerText(m.message, m.enqueuedAt, now) ?? m.message;
    }
    noteRelayedHandOut(batch);
    return batch;
  }, stopFence !== undefined || dropped.length > 0);
  if (dropped.length) log.session.info('quiet turn row dropped: something else holds the session', { sessionId, rows: dropped });
  if (dropped.includes(liveQuietRow ?? '')) noteQuietTurnDelivery(sessionId, []);
  if (heldNow && await spokeMeanwhile(sessionId)) return markProcessing(sessionId, stopFence, opts);
  if (pending.length === 0) return [];
  // The take marker names these rows whichever way the line goes out.
  noteLineCarries(sessionId, pending[0].lineUuid, pending);
  // A CLI that never says when it takes a line: the write is the take (org/reply-queued.ts queuedLines).
  if (!opts?.tracked) noteLinesTaken(sessionId, pending);
  // The quiet turn's (kept) row going into a turn that runs, or in line with others: that turn is a
  // real one, never kept quiet. Ended first, while the row is processing, so nothing sends it again.
  if (liveQuietRow && pending.some((m) => m.id === liveQuietRow) && (opts?.midTurn || pending.length > 1)) endQuietTurn(sessionId, 'mid-turn');
  // A line that is not the quiet turn's own row alone is a real turn (sessions/quiet-turn.ts).
  noteQuietTurnDelivery(sessionId, pending.map((m) => m.id));
  log.session.info('messages batched for delivery', { sessionId, count: pending.length });
  return pending;
}

/**
 * A pending kept row of held notes that is not the live quiet turn's, for a task held for the user
 * now: it waits (markProcessing). Read before the lock, and the task only when such a row waits. A
 * task that cannot be read reads held: the row then waits for the next message, never lost.
 */
async function heldNotesRowWaits(sessionId: string, liveQuietRow: string | undefined): Promise<boolean> {
  const queue = (await getStore()).queues[sessionId];
  if (!queue?.some((m) => m.status === 'pending' && isHeldNotesRowId(m.id) && m.id !== liveQuietRow)) return false;
  const { heldForUserNow } = await import('./sessions/held-for-user.js');
  return heldForUserNow(sessionId).catch(() => true);
}

/** A row never written to the CLI: its bytes are not frozen yet. */
function isFreshRow(m: QueuedMessage): boolean {
  return !m.lineUuid && !m.lineInDoubt && !m.lineTries;
}

/** The instruction notice for the next frozen line, looked up only when a fresh row waits. */
async function pendingTaskRouting(sessionId: string): Promise<PendingInstructionNotice | null> {
  const queue = (await getStore()).queues[sessionId];
  if (!queue?.some((m) => m.status === 'pending' && isFreshRow(m))) return null;
  const { instructionNoticeForSession } = await import('./sessions/instruction-notice.js');
  return instructionNoticeForSession(sessionId);
}

/**
 * Mark only the oldest pending message for a session as processing.
 *
 * ACP providers accept one prompt per turn, so their runner uses this instead
 * of the native Claude batching contract above. Returning an array keeps the
 * scoped remove/revert APIs identical while guaranteeing a cardinality of 0–1.
 */
export async function markNextProcessing(sessionId: string): Promise<QueuedMessage[]> {
  if (demoAdmissionClosed()) return [];
  const routing = await pendingTaskRouting(sessionId);
  const revokedOn = await revokedHostOfSession(sessionId);
  const stoppedByPerson = await personStopped(sessionId);
  let heldNow = false;
  const picked = await mutateStore((s) => {
    if (demoAdmissionClosed()) return null;
    // A switch began since the caller looked: the row goes with the task. Handed out here it went to the session being
    // replaced, was stopped with it a moment later, and nobody answered it (two switches back to back, each with a message).
    if (switchingFrom(sessionId)) return null;
    const queue = s.queues[sessionId];
    if (!queue) return null;
    parkAutomatedOnRevoked(queue, revokedOn);
    if (stoppedByPerson) heldNow = parkForPersonStop(queue);
    setAsideEdited(queue);
    if (queue.some((message) => message.status === 'processing')) return null;

    const pending = queue.filter((message) => message.status === 'pending');
    // What waited behind a person's Stop never runs ahead of the message that ended it: that message may
    // cancel the waiting work, and with one prompt a turn no line holds both, so it must go first.
    const next = (pending[0]?.afterStop && pending.find((message) => message.sentBy === 'person')) || pending[0];
    if (!next) return null;

    next.status = 'processing';
    noteRelayedHandOut([next]);
    next.message = staleTriggerText(next.message, next.enqueuedAt, Date.now()) ?? next.message;
    if (routing && isFreshRow(next)) next.message = routing.apply(next.message, queue, undefined, next.sentBy === 'person');
    return { next, queueDepth: queue.length };
  });
  if (heldNow && await spokeMeanwhile(sessionId)) return markNextProcessing(sessionId);
  if (!picked) return [];
  // Such an engine says nothing of its lines: the hand-over is the take (org/reply-queued.ts queuedLines).
  noteLinesTaken(sessionId, [picked.next]);
  noteQuietTurnDelivery(sessionId, [picked.next.id]);
  log.session.info('next message selected for delivery', {
    sessionId,
    messageId: picked.next.id,
    queueDepth: picked.queueDepth,
  });
  return [picked.next];
}

/**
 * Remove 'processing' messages for a session (they are now in JSONL history).
 *
 * @param ids - when provided, remove ONLY these message IDs. Delivery points
 *   (FIFO write / mid-turn inject / confirmed --resume spawn) pass the exact
 *   batch they delivered, so a concurrent in-flight batch for the same session
 *   can never be swept away by a stale SESSION_RESULT cleanup (that race
 *   silently lost messages: cleanup removed the in-flight batch, the write
 *   then failed, and revertToPending mutated orphaned objects).
 *   This scoping is also what makes revertToPending's blind re-insert safe —
 *   reverting to un-scoped removal would make that re-insert resurrect
 *   already-delivered messages as duplicates. (See revertToPending.)
 */
export async function removeProcessed(sessionId: string, ids?: string[]): Promise<void> {
  const found = await mutateStore((s) => {
    const queue = s.queues[sessionId];
    if (!queue) return null;

    const idSet = ids ? new Set(ids) : null;
    const gone = (m: QueuedMessage) => m.status === 'processing' && (idSet === null || idSet.has(m.id));
    // A phone message among them ran here: recorded in the same write (relay-fates.ts).
    const removed = queue.filter(gone);
    // Inside the lock: no other line gets a notice until this one is recorded as told.
    if (removed.some((m) => carriesNotice(m.message))) markNoticeDelivering(sessionId);
    noteDelivered(s, removed);
    for (const m of removed) noteSettledLine(s, m);
    s.queues[sessionId] = queue.filter((m) => !gone(m));
    // Clean up empty queues
    if (s.queues[sessionId].length === 0) {
      delete s.queues[sessionId];
    }
    return removed;
  });
  if (!found) return;
  keepDelivered(sessionId, found);
  log.session.debug('message queue drained', { sessionId, scoped: !!ids });
  // A delivered line led by the instruction notice: the session has now been told its lines.
  const messages = found.map((m) => m.message);
  if (messages.some(carriesNotice)) {
    const { noteInstructionNoticeDelivered } = await import('./sessions/instruction-notice.js');
    await noteInstructionNoticeDelivered(sessionId, messages);
  }
}

/**
 * An App's AI-only brief on a row that will not reach the model (removed, or edited into a
 * command, which goes raw): the next queued row that will takes it, at its head, as the engine
 * switch's context is handed on. False when no such row: the next send carries it again.
 * The notes keep the order they were made in (a "replaced" or "added to" note after the one it
 * follows), so a target before the row puts its own briefs first. `fromAt` is the row's place
 * in `queue` (where it would be, when it was already taken out).
 */
function handOnBrief(queue: QueuedMessage[], from: QueuedMessage, fromAt: number): boolean {
  const at = queue.findIndex((m) => m !== from && m.status === 'pending' && !m.message.trimStart().startsWith('/'));
  if (at === -1) return false;
  const next = queue[at];
  const moved = aiOnlyEnvelopes(from.message).filter((b) => !next.message.includes(b));
  if (moved.length === 0) return true;
  const own = aiOnlyEnvelopes(next.message);
  const ordered = at < fromAt ? [...own, ...moved] : [...moved, ...own];
  next.message = `${ordered.join('\n\n')}\n\n${withoutAiOnly(next.message)}`;
  return true;
}

/**
 * Rows' words rewritten by Walnut, never by the person: a stale instruction notice dropped as they go
 * out (sessions/stale-notice.ts), so the queue holds what the CLI is given, or a note that the task
 * already read his reply whole (org/thread-reply.ts repliesSeenByOwner). Only a row that still holds
 * the words it was read with.
 */
export async function rewriteFrozenRows(sessionId: string, rows: ReadonlyArray<{ id: string; from: string; to: string }>, opts?: { onlyWaiting?: boolean }): Promise<void> {
  if (!rows.length) return;
  await mutateStore((s) => {
    let changed = false;
    for (const r of rows) {
      const msg = s.queues[sessionId]?.find((m) => m.id === r.id);
      // `onlyWaiting`: a row still waiting to go, judged under the lock: never one in its CLI's hands or already written.
      if (opts?.onlyWaiting && (!msg || (msg.status !== 'pending' && msg.status !== 'parked') || msg.lineUuid || msg.lineTries || msg.lineInDoubt)) continue;
      if (msg && msg.message === r.from) { msg.message = r.to; changed = true; }
    }
    return changed;
  });
}

/**
 * Edit a pending or parked message's text (a parked one is waiting for its owner to send
 * it, so its words are his to change). Returns true on success.
 * Returns false if message not found or already processing.
 */
export async function editMessage(
  sessionId: string, messageId: string, newText: string, opts?: { onlyUnsent?: boolean; /** Who edits it, when not the person: the new words name their sender. */ by?: RowEditor },
): Promise<boolean> {
  let stored: string | undefined;
  let repaired: SentDictation | undefined;
  let forget: { dictation: SentDictation; message: string } | undefined;
  let droppedBrief = false;
  // An edit from a browser under automation or a test run is an agent's words, whoever's row it edits
  // (sessions/stand-in-client.ts): framed, and it no longer answers the person's prompt.
  const { ambientStandIn } = await import('./sessions/stand-in-client.js');
  const automated = ambientStandIn();
  const by: RowEditor | undefined = automated ? { source: automated.source, label: automated.label } : opts?.by;
  const ok = await mutateStore((s) => {
    const queue = s.queues[sessionId];
    if (!queue) return false;

    const msg = queue.find((m) => m.id === messageId);
    if (!msg || (msg.status !== 'pending' && msg.status !== 'parked')) return false;
    if (opts?.onlyUnsent && (msg.lineUuid || msg.lineTries || msg.lineInDoubt)) return false;

    // What Walnut wrote around the person's words stays, and the queue card shows only the words
    // (sessions/queue-edit-frame.ts rewordedRow).
    const priorMessage = msg.message;
    const edit: RowEdit = { ...(by ? { by } : {}), typed: msg.sentBy === 'person' };
    if (hasAiOnly(msg.message) && becomesCommand(msg.message, newText, edit)) droppedBrief = !handOnBrief(queue, msg, queue.indexOf(msg));
    msg.message = rewordedRow(msg.message, newText, edit);
    if (rewordedTo(s, messageId) !== undefined) noteReworded(s, messageId, by ? frameAsWalnut(newText, by.source, by.label) : newText);
    // Whose words go now decides how a hold's release sends them (send-sent-by.ts releasedRowSource,
    // cold-hold.ts coldSend.source). A stand-in's edit makes the row its own; anyone else's edit of
    // a stand-in's row takes that mark off, so their words never go out as a test run's.
    if (automated) {
      msg.sentBy = 'agent'; msg.standIn = automated.source; delete msg.closesPrompt; delete msg.sentAs;
      if (msg.coldSend) msg.coldSend = { ...msg.coldSend, source: automated.source };
    } else {
      delete msg.sentAs;
    }
    if (automated) delete msg.asSent;
    else if (msg.asSent !== undefined) msg.asSent = asSentEdited(msg.asSent, newText);
    if (!automated && msg.standIn) {
      delete msg.standIn;
      if (msg.coldSend && standInSourceOf(msg.coldSend.source)) msg.coldSend = { ...msg.coldSend, source: releasedRowSource(msg) };
    }
    // Its dictations pair with the words that go now: the person's edit is the box text; an agent's
    // words are no one's dictation, and the person's old pairing goes.
    if (msg.dictation) {
      const before = { dictation: msg.dictation, message: priorMessage };
      if (automated) { forget = before; delete msg.dictation; }
      // The queue card edits the composed text: a reference tag in it is Walnut's, not the person's
      // words, so such an edit pairs from the message (never exported).
      else { msg.dictation = { ids: msg.dictation.ids, ...(REF_TAG.test(newText) ? {} : { text: newText }) }; repaired = msg.dictation; }
    }
    stored = msg.message;
    return true;
  });
  if (ok && forget) forgetPairing(forget);
  if (ok && repaired && stored !== undefined) {
    const d = repaired, message = stored;
    void import('./stt/learn-from-sends.js').then((m) => m.noteSentWithDictations(message, d)).catch(() => {});
  }
  // A command goes to the CLI raw: the brief that rode the row is owed again (sessions/app-brief.ts).
  if (ok && droppedBrief) forgetBriefsTold(sessionId);
  // Its words may not hold the trigger's prompt any more: the next fire says it whole.
  if (ok && isTriggerFireMessageId(messageId)) await (await import('./routines/trigger-fire-text.js')).forgetFireRow(sessionId, messageId);
  if (ok) await (await import('./hints/standing-lines.js')).forgetStandingLines(sessionId);
  if (ok) (await import('./org/reply-card-again.js')).forgetRefusalsTold(sessionId);
  // The "Prompt is too long" recovery resends a row as it reaches the session: the edited words.
  if (ok && stored !== undefined) {
    const text = stored;
    void import('./sessions/context-full-recovery.js').then((m) => m.contextFullRecovery()?.noteEdited(sessionId, messageId, text)).catch(() => {});
  }
  return ok;
}

/** A reference tag Walnut composed into a message (<task-ref/>, <session-ref/>, ...). */
const REF_TAG = /<[a-z]+(?:-[a-z]+)*-ref\b/;

/** Voice Accuracy forgets what it paired with a row's dictations: their words did not go as paired. */
function forgetPairing({ dictation, message }: { dictation: SentDictation; message: string }): void {
  void Promise.all([import('./stt/compare/sent-text.js'), import('./stt/learn-from-sends.js')])
    .then(([m, l]) => m.forgetSentByIds(dictation.ids, dictation.text ?? l.withoutHints(message))).catch(() => {});
}

/**
 * Delete a pending or parked message ("Discard"). Returns true on success.
 * Returns false if the message is missing or already processing (in flight —
 * deleting it would race the delivery points' own scoped removal).
 */
export async function deleteMessage(sessionId: string, messageId: string, opts?: { discarded?: boolean; exit?: ExitNote }): Promise<boolean> {
  const { switchContextIn, keepSwitchContext, dropKeptSwitchContext } = await import('./sessions/engine-switch-io.js');
  // The engine switch's carried context on this row, with no other queued row to take it: kept on
  // the session record BEFORE the row goes, so a send in between still carries it (a copy twice is
  // better than none); taken back if the row stays.
  const before = (await getStore()).queues[sessionId] ?? [];
  const target = before.find((m) => m.id === messageId);
  const early = target && target.status !== 'processing' ? switchContextIn(target.message) : null;
  const keptEarly = early && !before.some((m) => m.id !== messageId && m.status === 'pending' && !m.message.trimStart().startsWith('/'))
    ? await keepSwitchContext(sessionId, early) : false;
  let keep: string | null = null;
  let droppedBrief = false;
  let discarded: { dictation: SentDictation; message: string } | undefined;
  const deleted = await mutateStore((s) => {
    const queue = s.queues[sessionId];
    if (!queue) return false;

    const idx = queue.findIndex((m) => m.id === messageId);
    if (idx === -1) return false;
    if (queue[idx].status === 'processing') return false;

    const [removed] = queue.splice(idx, 1);
    // The step the delivery ledger records for it, when it is not "left the queue unsent" (session-queue-exits.ts).
    if (opts?.exit) noteQueueExit(removed.id, opts.exit.step, opts.exit);
    if (removed.dictation) discarded = { dictation: removed.dictation, message: removed.message };
    // Spliced out: a row now at `idx` or later stood after it.
    if (hasAiOnly(removed.message)) droppedBrief = !handOnBrief(queue, removed, idx - 0.5);
    // The engine switch's carried context rode this row: the next queued row takes it, else the
    // session record keeps it for the next send (engine-switch-io.ts).
    const carried = switchContextIn(removed.message);
    if (carried) {
      const next = queue.find((m) => m.status === 'pending' && !m.message.trimStart().startsWith('/'));
      if (next && !next.message.includes(carried)) next.message = `${carried}\n\n${next.message}`;
      else if (!next) keep = carried;
    }
    if (queue.length === 0) {
      delete s.queues[sessionId];
    }
    // A relayed phone message a person removed: the companion is told so, never
    // "delivered", and never "not received" either (gate r3, M6: a row an older
    // Mac took carries no fate, and "not received" let the companion run it).
    if (fateOf(s, messageId) || isPhoneMessageId(messageId)) setFate(s, messageId, 'removed', Date.now(), opts?.discarded ? 'discarded' : undefined);
    return true;
  }, false, true);
  if (deleted && keep && !keptEarly) await keepSwitchContext(sessionId, keep);
  // Discarded by the person, never sent: Voice Accuracy forgets the text it paired with its
  // dictations. Other removals (its words carried into a new start, a notice dropped) leave it.
  if (deleted && discarded && opts?.discarded) forgetPairing(discarded);
  if (deleted && opts?.discarded) await (await import('./sessions/person-input-stamp.js')).inputsTakenBack(sessionId, [messageId]);
  // The brief that rode the removed row never reached the model: the next message carries it again.
  if (deleted && droppedBrief) forgetBriefsTold(sessionId);
  // Nor did a trigger's prompt a fire's row carried: its next fire says it whole again.
  if (deleted && isTriggerFireMessageId(messageId)) await (await import('./routines/trigger-fire-text.js')).forgetFireRow(sessionId, messageId);
  // Nor a notice's fixed sentence it carried whole (hints/standing-lines.ts).
  if (deleted) await (await import('./hints/standing-lines.js')).forgetStandingLines(sessionId);
  // Nor a refused card line it told whole (org/reply-card-again.ts).
  if (deleted) (await import('./org/reply-card-again.js')).forgetRefusalsTold(sessionId);
  if (keptEarly && (!deleted || !keep)) await dropKeptSwitchContext(sessionId);
  return deleted;
}

/**
 * The companion's question for one phone message it relayed here: answered,
 * and the row removed when it may go another way, in ONE durable write
 * (relay-fates.ts withdrawIn). Throws when the write fails, so the companion
 * hears no answer and keeps waiting rather than acting on one never recorded.
 */
export async function withdrawRelayedMessage(sessionId: string, messageId: string): Promise<WithdrawState> {
  return mutateStore((s) => withdrawIn(s, sessionId, messageId), true, true);
}

/** The companion gives a message back to this queue: its fence is lifted in one durable write (relay-fates.ts retakeIn). */
export async function retakeRelayedMessage(messageId: string): Promise<'open' | RelayFate> {
  return mutateStore((s) => retakeIn(s, messageId), true, true);
}

/**
 * Record that `id` was taken once without a row (enqueueMessage `onceById`): a trigger fire that went out by a
 * launch, whose first message carries no queue row (routines/executors/session.ts). A later send of the id into the
 * launched session queues nothing. Strict and synced, in the queue file (leader data: the standby copy carries it).
 */
export async function noteTakenOnce(id: string): Promise<void> {
  await mutateStore((s) => { setFate(s, id, 'taken'); }, true, true);
}

/**
 * Whether this queue took `id` once already (its 'taken' record, within the fates' horizon): a trigger fire whose work went
 * out by a launch or a run that keeps no queue row (noteTakenOnce), or by a row that ran. Read from the queue file.
 */
export async function takenOnce(id: string): Promise<boolean> {
  return fateOf(await getStore(), id) === 'taken';
}

/** A change, through the companion, of a message this queue does not hold (relay-fates.ts settleAbsent). */
export async function settleAbsentMessage(sessionId: string, messageId: string, change: { remove: true } | { text: string; by?: string }): Promise<ReturnType<typeof settleAbsent>> {
  return mutateStore((s) => settleAbsent(s, sessionId, messageId, change), true, true);
}

/** A relayed message as it is taken here, each time it comes: in the words it was given since, when it was edited before it came. */
export async function asReworded(messageId: string, message: string): Promise<string> {
  const edited = rewordedTo(await getStore(), messageId);
  const as = edited && rewordingOf({ sentBy: wordsReadAsPerson(message) ? 'person' : 'agent' }, edited.by);
  return edited && as ? rewordedRow(message, edited.text, as) : message;
}

/** What became of a relayed phone message here (undefined: never seen, or past the horizon). */
export async function relayFateOf(messageId: string): Promise<RelayFate | undefined> {
  return fateOf(await getStore(), messageId);
}

/**
 * Revert specific messages from 'processing' back to 'pending'.
 * Used when delivery fails after markProcessing().
 *
 * NO-LOSS GUARANTEE: if a message is no longer in the store (e.g. a concurrent
 * un-scoped cleanup removed it while this batch was in flight), it is
 * RE-INSERTED, not just mutated. Mutating an orphaned object and persisting
 * would silently drop the message — that was a real loss path.
 *
 * SAFE ONLY BECAUSE removeProcessed is scoped to batch ids: the blind
 * re-insert below trusts that a missing message means delivery genuinely
 * failed. If removeProcessed were reverted to un-scoped (sweeping ALL
 * 'processing'), this re-insert would resurrect messages the CLI already
 * received — duplicates. The two invariants are paired; keep both. (See
 * removeProcessed's @param ids doc for the other direction.)
 */
export async function revertToPending(messages: QueuedMessage[]): Promise<void> {
  if (messages.length === 0) return;
  await mutateStore((s) => {
    for (const m of messages) {
      if (m.status === 'processing') m.status = 'pending';
      const queue = s.queues[m.sessionId] ?? (s.queues[m.sessionId] = []);
      const existing = queue.find((q) => q.id === m.id);
      if (existing) {
        // The fresh on-disk row is authoritative for identity; make sure ITS
        // status flips too (the caller's object may be a detached copy).
        if (existing.status === 'processing') { existing.status = 'pending'; handedBack(existing); }
      } else if (Object.values(s.transit ?? {}).some((t) => t.rows.some((r) => r.id === m.id)) || Object.values(s.queues).some((q) => q.some((r) => r.id === m.id))) {
        // A switch took it along (sessions/unread-lines.ts): put back here it would run twice.
        if (queue.length === 0) delete s.queues[m.sessionId];
      } else if (givenUpByPerson(s, m.id)) {
        // Removed by its person while this delivery had it (offline-merge/apply-session-act.ts): never put back.
        if (queue.length === 0) delete s.queues[m.sessionId];
      } else {
        log.session.warn('revertToPending: message missing from store — re-inserting (loss averted)', {
          sessionId: m.sessionId, messageId: m.id,
        });
        queue.push(m);
        // Keep queue ordered by enqueue time so redelivery preserves user order
        queue.sort(compareEnqueueOrder);
      }
    }
  });
}

/**
 * The lines of a session its host runs and judges that wait in this leader's queue, taken out:
 * they go to the host's queue with the send (session-channel/host-api.ts SendBody.queued), whose
 * runner drains them. Rows ready to go (pending), and rows held for the turn's end or a cold wake,
 * which keep their hold there (sessions/handed-holds.ts); `heldOnly`: those alone. Any other held
 * row (parked, held for a move) stays here.
 * `putBack`: the host did not take them (the same rows, in their place again); `done`: it did.
 * Until one of them, the lines wait in a transit in the queue file (session-queue-transit.ts),
 * never only in this caller's memory: a crash before the host answers puts them back at the next
 * start (the host takes an id once, so a resend of a line it took is a no-op). Throws, with the
 * lines still queued, when the take cannot be written.
 */
export async function takeLinesForHost(sessionId: string, opts?: { heldOnly?: boolean; ids?: readonly string[] }): Promise<{ lines: QueuedMessage[]; putBack(): Promise<void>; done(): Promise<void> }> {
  const { isHandedHold } = await import('./sessions/handed-holds.js');
  const transit = await import('./session-queue-transit.js');
  const only = opts?.ids ? new Set(opts.ids) : null;
  const goes = (m: QueuedMessage) => (only === null || only.has(m.id)) && (isHandedHold(m) || (!opts?.heldOnly && m.status === 'pending'));
  const id = transit.newTransitId('host');
  const lines = await transit.takeIntoTransit(id, 'host', sessionId, goes);
  if (lines.length === 0) transit.forgetTransit(id);
  return {
    lines,
    // A put back that fails leaves them in the transit, and the sweep puts them back.
    putBack: async () => {
      if (lines.length === 0) return;
      await transit.landTransit(id, sessionId, { front: true }).catch((err: unknown) => transit.abandonTransit(id, err));
    },
    done: async () => {
      if (lines.length === 0) return;
      await transit.dropTransit(id);
    },
  };
}

/**
 * The lines takeLinesForHost would take, left in the queue: a hand-over whose answer may be lost
 * sends them and takes them (takeLinesForHost `ids`) only once the host said it has them, so a
 * leader that stops in between still holds them (providers/host-resume.ts).
 */
export async function peekLinesForHost(sessionId: string): Promise<QueuedMessage[]> {
  const { isHandedHold } = await import('./sessions/handed-holds.js');
  const s = await getStore();
  return (s.queues[sessionId] ?? []).filter((m) => isHandedHold(m) || m.status === 'pending');
}

/**
 * Host: take back rows this queue took a moment ago for lines whose hand-over failed part-way
 * (sessions/handed-holds.ts queueLinesOnHost), with the once-only mark each id got, so the leader
 * delivering them itself leaves nothing here to run again. Only rows no delivery holds yet.
 */
export async function withdrawQueuedLines(sessionId: string, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const gone = new Set(ids);
  return mutateStore((s) => {
    const queue = s.queues[sessionId] ?? [];
    const out = queue.filter((m) => gone.has(m.id) && m.status === 'pending');
    if (out.length === 0) return 0;
    // The leader delivers these itself and records their steps: nothing to say of them here.
    for (const m of out) noteQueueExit(m.id, 'silent');
    s.queues[sessionId] = queue.filter((m) => !out.includes(m));
    if (s.queues[sessionId].length === 0) delete s.queues[sessionId];
    for (const m of out) if (fateOf(s, m.id) === 'taken' && s.relay) delete s.relay[m.id];
    return out.length;
  }, true, true);
}

/**
 * The sessions with lines takeLinesForHost would take (a pending row, a handed hold): what waits
 * for a host that runs its sessions to take it (providers/host-judged-send.ts redelivery).
 */
export async function sessionsWithLinesForHost(): Promise<string[]> {
  const { isHandedHold } = await import('./sessions/handed-holds.js');
  const s = await getStore();
  return Object.entries(s.queues)
    .filter(([, q]) => q.some((m) => m.status === 'pending' || isHandedHold(m)))
    .map(([sid]) => sid);
}

/**
 * Get all queued messages for a session.
 */
export async function getQueue(sessionId: string): Promise<QueuedMessage[]> {
  const s = await getStore();
  return s.queues[sessionId] ?? [];
}

/** Every session's queue as it is now, to look into and never to change (org/reply-queued.ts waitingForWrite). */
export async function queuesNow(): Promise<Readonly<Record<string, readonly QueuedMessage[]>>> {
  return (await getStore()).queues;
}

/**
 * The row queued under a send's own user line uuid, if any: the same send again (a resend whose
 * first answer was lost) is that row, never a second copy (web/routes/session-chat.ts).
 * An internal look, not a listing: nothing of it is shown.
 */
export async function queuedRowOfUserLine(sessionId: string, userUuid: string): Promise<QueuedMessage | undefined> {
  const s = await getStore();
  return (s.queues[sessionId] ?? []).find((m) => m.userUuid === userUuid);
}

export async function withUndeliveredMessageGuard<T>(
  check: (hasUndelivered: (sessionId: string) => boolean) => Promise<T>,
): Promise<T> {
  // Never under the queue's file lock: `check` runs a task hand-back, whose hooks may queue a
  // message, and a queue write waiting on a lock its own caller holds timed out every time
  // (2026-11-09; tests/core/queue-lock-holders-guard.test.ts). The answer is read live at each
  // call instead: this process's queue (every write of it updates the cache before it resolves)
  // and the file as it was when the guard began (the other writer, the `walnut start` CLI).
  const { readQueueFileFresh, peekStore } = await import('./session-queue-store.js');
  const onDisk = await readQueueFileFresh().catch(() => ({ version: 1, queues: {} } as QueueStore));
  const loaded = await getStore();
  const waits = (q: QueueStore, sessionId: string) => (q.queues[sessionId] ?? []).some((message) => message.status !== 'parked');
  return check((sessionId) => waits(onDisk, sessionId) || waits(peekStore() ?? loaded, sessionId));
}

/**
 * Is this message id STILL IN THE QUEUE for the session (any status)?
 *
 * Retry-after-delivery-failure guard (inc-1786774073558). A failed --resume spawn
 * calls revertToPending(), so the message stays in the queue as 'pending' AND the
 * UI is told the batch failed. The user's Retry then enqueued a SECOND copy of the
 * same text, and the next batch combined both into one payload joined by '\n\n' —
 * the CLI literally received the user's words twice (canonical enqueue line held
 * two identical halves). A retry must re-DRAIN the surviving row, never add one.
 *
 * 'processing' counts as queued too: delivery is in flight and hasn't settled
 * (every delivery point removes the row EAGERLY, so a surviving 'processing' row
 * means no delivery happened yet). Enqueueing beside it would re-open the same
 * doubling window one step later — if that in-flight batch also fails,
 * revertToPending restores the original next to the copy. Only a row that is
 * fully GONE justifies a fresh enqueue.
 */
export async function isMessageQueued(sessionId: string, messageId: string): Promise<boolean> {
  const s = await getStore();
  const queue = s.queues[sessionId];
  if (!queue) return false;
  return queue.some((m) => m.id === messageId);
}

/**
 * The queued row with this id in any session's queue (a migration moves rows between ids), or on
 * its way to one (a move's or a host hand's transit, the enqueue's spool), or null: a row that is
 * not delivered yet is never answered as delivered.
 */
export async function findQueuedMessage(messageId: string): Promise<QueuedMessage | null> {
  const s = await getStore();
  for (const queue of Object.values(s.queues)) {
    const row = queue.find((m) => m.id === messageId);
    if (row) return row;
  }
  const { rowOnTheWay } = await import('./session-queue-transit.js');
  return rowOnTheWay(messageId);
}

/**
 * Get all session IDs that have pending messages (for startup recovery and
 * daemon-reconnect redelivery). 'parked' rows are deliberately invisible here —
 * this is the single gate both automatic triggers pass through, so excluding
 * them is what makes "never auto-redelivered" true.
 */
export async function getAllSessionsWithPending(): Promise<string[]> {
  const s = await getStore();
  const result: string[] = [];
  for (const [sessionId, msgs] of Object.entries(s.queues)) {
    if (msgs.some((m) => m.status === 'pending')) {
      result.push(sessionId);
    }
  }
  return result;
}
