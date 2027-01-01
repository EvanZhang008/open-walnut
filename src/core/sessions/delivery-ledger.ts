/**
 * Where each message to a session got to, one line per step, kept 14 days
 * (WALNUT_HOME/cache/delivery-ledger/<UTC date>.ndjson; 2026-11-23, the Reflection VP's audit: "delivered"
 * meant only that the server took a message, and finding one lost message took a read of 650 MB of
 * logs). An auditor reads a message's steps with `GET /api/v1/delivery` (by id, task or session).
 *
 * Steps: `sent` (a session's or the user's send, with who sent it), `held` (a note that asks nothing,
 * waiting for the target's next message: held-notices-store.ts keeps it on disk, so a restart keeps
 * it), `carried` (held notes that rode the queue row named), `dropped` (a held note the hold let go
 * unsent, with why), `queued` (a row in the session's queue), `parked` (held back, with why),
 * `written` (in the CLI's input), `read` (the CLI started the line), `turn_failed` (the turn that took
 * the lines named failed: read again in the next clean turn), `turn_ok` (a clean turn took them;
 * delivery-turns.ts), `failed`, `cancelled`,
 * `removed` (a row that left the queue unsent, with what it was: session-queue-exits.ts), `told`
 * (a notice to its sender that it was set aside, still waits, or was voided unsent was queued:
 * held-notices-store.ts queueTell), `untold` (that notice was taken back before it reached the
 * sender, as the message went meanwhile), `marked` (a message recorded as the user's that a test run
 * sent: delivery-ledger-mark.ts), and
 * `server_start` (where the server restarted, for reading a trail).
 *
 * Every way into a session is recorded where it cannot be skipped (2026-11-24 audit: a person's words
 * that raw enqueues and a task's first message carried had no row, and a Threads reply the task read
 * there stayed `queued` for 20 hours): a person's message its host or the companion delivered while the leader
 * was away (delivery-ledger-one.ts recordPersonSentAway: `sent`, from `person`, when the leader hears of it), a queue row where the queue stores it (session-message-queue.ts
 * enqueueMessage, recordQueuedRow), a session's first line where its start is committed
 * (claude-code-session.ts, recordStartLine), a Threads reply its owner read there (org/thread-reply.ts,
 * `read` via `threads`). Each line carries its task (the session's, when the step did not name one).
 * Ratchet: tests/core/sessions/delivery-ledger-paths-ratchet.test.ts.
 *
 * Read back by the delivery route, the undelivered tell, and the thread reply sweep, which asks it where
 * a claimed reply's row is before it sends the reply again (org/thread-reply-rows.ts, 2026-11-29).
 *
 * Only ids, sessions, tasks, sources and a title: never a message's text. Best effort: a write that
 * fails is logged and never fails a send; one append chain keeps the order.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { heldAppender } from '../../utils/held-append.js';
import { noteDiskWrite } from '../observability/disk-writes.js';
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { eventData } from '../event-types.js';
import { observeDeliveryStep, startUndeliveredTell } from './undelivered-tell.js';
import { lostWordsOf, readLostWords, type LostWords } from './lost-words.js';
import { TURN_ENDS_KEPT, TurnReads, queuedAway, turnCutShort, type TurnEnd, type TurnFailure } from './delivery-turns.js';
import { isQuietTurn, quietTurnKind } from './quiet-turn.js';

export const DELIVERY_LEDGER_DIR = (): string => path.join(WALNUT_HOME, 'cache', 'delivery-ledger');
export const DELIVERY_KEEP_DAYS = 14;

/** `told`: the sender of a message set aside or voided unsent was told so (undelivered-tell.ts); `untold`: that tell was taken back; `marked`: who sent it was put right later (delivery-ledger-mark.ts). Never a state. */
export type DeliveryStep = 'sent' | 'held' | 'carried' | 'dropped' | 'queued' | 'parked' | 'written' | 'read' | 'turn_ok' | 'turn_failed' | 'failed' | 'cancelled' | 'removed' | 'told' | 'untold' | 'marked' | 'server_start';

export interface DeliveryLine {
  at: string;
  step: DeliveryStep;
  /** The message id (a queue row's, or a held note's, which op_result reads too); absent on server_start. */
  id?: string;
  sessionId?: string;
  taskId?: string;
  /** sent: who sent it (a session id, `person`, an app or automation label) and its task. */
  from?: string;
  fromTaskId?: string;
  source?: string;
  title?: string;
  /** carried: the held notes the row `id` carried. read, turn_ok, turn_failed: the queue rows the lines carried. */
  ids?: string[];
  /** turn_ok, turn_failed: the uuids of the CLI lines that turn took. */
  lineUuids?: string[];
  /** read: the CLI line's uuid. A start's line and a message sent while this server was away: the uuid its line goes under. */
  lineUuid?: string;
  /** parked, failed, dropped, removed: why. */
  why?: string;
  /**
   * read: how, when no CLI line carried it (`threads`: its owner read it in its Threads; `cli`: the CLI
   * took a row put back while its line's fate was unknown). parked: `wait` for a hold that goes by
   * itself. dropped: `hold` for a note the hold dropped (its sender told there). sent, written: the way a person's
   * message went without the leader (person-delivery.ts). told: what the
   * sender was told of (ToldVia). server_start: `turn-ends` (delivery-turns.ts TURN_ENDS_KEPT).
   */
  via?: string;
  requestId?: string;
  /** told: the session told (the message's sender). */
  told?: string;
  /** marked: the test run that sent it, and who marked it (`via` is `test`); `via` `undo` with no run takes the mark back. */
  run?: string;
  by?: string;
}

/** The id a session's first line (carried by its start, never a queue row) is kept under. */
export const START_LINE_PREFIX = 'start-';

/**
 * The task of a session, for a step that did not name one (installed by startDeliveryLedger): a
 * row's task is how an auditor finds it (`GET /api/delivery?task=`), also once its session is gone.
 */
let taskOfSession: ((sessionId: string) => Promise<string | undefined>) | null = null;
const taskCache = new Map<string, { taskId: string | undefined; at: number }>();
const TASK_CACHE_MS = 10 * 60_000;
const TASK_MISS_MS = 5_000;
/** A session's first line is read within this of its start, or its read is not known. */
const START_READ_WINDOW_MS = 10 * 60_000;

async function taskOf(sessionId: string): Promise<string | undefined> {
  const hit = taskCache.get(sessionId);
  if (hit && Date.now() - hit.at < TASK_CACHE_MS) return hit.taskId;
  const taskId = await taskOfSession!(sessionId).catch(() => undefined);
  if (taskCache.size >= 2_000) taskCache.delete(taskCache.keys().next().value!);
  // A session not found yet is looked up again soon: a new session's first steps come before its record
  // is written, and a miss kept 10 minutes left them with no task (2026-11-24 review).
  taskCache.set(sessionId, { taskId, at: taskId ? Date.now() : Date.now() - TASK_CACHE_MS + TASK_MISS_MS });
  return taskId;
}

/** For tests: how a step's session names its task (null: never looked up). */
export function setDeliveryTaskResolver(fn: ((sessionId: string) => Promise<string | undefined>) | null): void {
  taskOfSession = fn;
  taskCache.clear();
}

const fileOf = (at: string) => path.join(DELIVERY_LEDGER_DIR(), `${at.slice(0, 10)}.ndjson`);
let chain: Promise<unknown> = Promise.resolve();
/** Resolves once every step recorded so far is written (tests wait on it, not on a clock). */
export const deliveryLedgerWritten = (): Promise<unknown> => chain;

/**
 * The last step recorded per message id, in this process: a park two ways say at once (the queue's
 * own write, sessions/session-queue-exits.ts, and a delivery's failure event) is one step.
 */
const lastStep = new Map<string, { step: DeliveryStep; at: number; why?: string; via?: string }>();
const LAST_STEP_MAX = 10_000;
/** A second `parked` of one message within this of the first, with no other step between, is the same park. */
export const SAME_PARK_MS = 15_000;

/**
 * Who hears each step once it is written (installed by startDeliveryLedger): the senders of a
 * message set aside or voided unsent are told there (sessions/undelivered-tell.ts), so no way of
 * parking or dropping a message can skip telling them.
 */
let stepObserver: ((line: DeliveryLine, lost?: readonly LostWords[], fromHost?: boolean) => void) | null = null;

/**
 * Two reports of one park: the same `via`, and the same reason (the batch-failure event's error text
 * and the queue row's stored reason may differ only after the reason's words: one starts the other).
 */
function samePark(a: { why?: string; via?: string }, b: { why?: string; via?: string }): boolean {
  if ((a.via ?? '') !== (b.via ?? '')) return false;
  const x = (a.why ?? '').slice(0, 200);
  const y = (b.why ?? '').slice(0, 200);
  return x === y || (!!x && !!y && (x.startsWith(y) || y.startsWith(x)));
}

/** Append one step (`lost`: the words that left unsent, handed to their sender's tell and never written here). Never throws; resolves once it is written (tests await it). */
export function recordDelivery(line: Omit<DeliveryLine, 'at'> & { at?: string }, lost?: readonly LostWords[], fromHost = false): Promise<unknown> {
  const row: DeliveryLine = { at: line.at ?? new Date().toISOString(), ...line } as DeliveryLine;
  if (row.title) row.title = row.title.replace(/\s+/g, ' ').slice(0, 120);
  if (row.id) {
    const was = lastStep.get(row.id);
    const at = Date.parse(row.at) || Date.now();
    // The same park said twice (same why and via, within SAME_PARK_MS): one step. Another reason is a new park.
    if (row.step === 'parked' && was?.step === 'parked' && Math.abs(at - was.at) < SAME_PARK_MS && samePark(was, row)) return chain;
    if (lastStep.size >= LAST_STEP_MAX) lastStep.delete(lastStep.keys().next().value!);
    lastStep.delete(row.id);
    lastStep.set(row.id, { step: row.step, at, ...(row.why ? { why: row.why } : {}), ...(row.via ? { via: row.via } : {}) });
  }
  return inOrder(row.step, () => append(row, lost, fromHost), row.id);
}

/** One write of the ledger, after every write asked before it. */
function inOrder(step: DeliveryStep | 'turn end' | 'seed', write: () => Promise<void>, id?: string): Promise<unknown> {
  chain = chain.then(write).catch((err) => log.session.warn('delivery ledger: a step was not recorded', { step, id, error: err instanceof Error ? err.message : String(err) }));
  return chain;
}

/** The day's file stays open between steps (a few a minute, more in a busy hour): one opened and closed for each costs a page of disk a line. */
const dayFile = heldAppender({ noteWrite: noteDiskWrite });

async function append(row: DeliveryLine, lost?: readonly LostWords[], fromHost = false): Promise<void> {
  if (!row.taskId && row.sessionId && taskOfSession) {
    const taskId = await taskOf(row.sessionId);
    if (taskId) row.taskId = taskId;
  }
  turns.note(row);
  await fsp.mkdir(DELIVERY_LEDGER_DIR(), { recursive: true });
  await dayFile.append(fileOf(row.at), `${JSON.stringify(row)}\n`);
  try { stepObserver?.(row, lost, fromHost); } catch { /* best effort */ }
}

/** Which messages the turn running in each session took, and which only failed turns read. */
let turns = new TurnReads();

/** The failed turn this message waits behind: delivered, and read again in its session's next clean turn. */
export const turnFailureOf = (messageId: string): TurnFailure | null => turns.failureOf(messageId);

/** For tests: forget the turns, as a restart does (startDeliveryLedger reads them back). */
export function _resetDeliveryTurns(): void { turns = new TurnReads(); }

/** A turn ended: what it took is read, or waits for the session's next clean turn. */
function recordTurnEnd(end: TurnEnd): Promise<unknown> {
  // Asked in the ledger's own order: a read recorded before this end is part of the turn.
  return inOrder('turn end', async () => { const line = turns.lineOf(end); if (line) await append(line); });
}

/** The turns as the kept days left them; nothing of the lines is held. */
async function seedTurns(): Promise<void> {
  const { deliveryLineTail } = await import('./delivery-ledger-tail.js');
  await deliveryLineTail((l) => { turns.note(l); return false; }).read(DELIVERY_KEEP_DAYS);
}

/**
 * What a `told` step tells of: a queue row `park`ed (set aside) or `void`ed, `wait`ing on its own
 * clock, a peer's ask answered through its `request`, or a held note the hold says still waits
 * (`note-wait`) or dropped (`note-void`). The hold's own are kept apart: a note that later rides a
 * row that is set aside is told of that too (undelivered-tell.ts index).
 */
export type ToldVia = 'park' | 'wait' | 'void' | 'request' | 'note-wait' | 'note-void';
export const TOLD_VIAS: readonly ToldVia[] = ['park', 'wait', 'void', 'request', 'note-wait', 'note-void'];

/**
 * The one writer of `told`: the sender `told` (a session) heard what became of message `id`
 * (2026-11-27, the Reflection VP's audit: the hold told a note's sender it still waited and wrote
 * nothing, so the audit read it as never told).
 */
export function recordSenderTold(t: { id: string; told: string; via: ToldVia; why: string; sessionId?: string; taskId?: string }): Promise<unknown> {
  return recordDelivery({
    step: 'told', id: t.id, told: t.told, via: t.via, why: t.why.replace(/\s+/g, ' ').slice(0, 200),
    ...(t.sessionId ? { sessionId: t.sessionId } : {}), ...(t.taskId ? { taskId: t.taskId } : {}),
  });
}

/**
 * The `sent` step of a session's message that task_send does not write (a reply, a task's answer to a
 * letter), read from the envelope it goes in: without it nobody could say who sent a row a host drops.
 */
export function recordEnvelopeSent(id: string | undefined, sessionId: string, text: string, source: string, taskId?: string): void {
  const by = lostWordsOf(text).find((l) => l.from);
  if (!id || !by) return;
  void recordDelivery({ step: 'sent', id, sessionId, from: by.from, source, ...(taskId ? { taskId } : {}), ...(by.fromTask ? { fromTaskId: by.fromTask } : {}), ...(by.title ? { title: by.title } : {}) });
}

/**
 * The tells that these messages still waited were taken back before they reached their senders:
 * each message went meanwhile (2026-11-29: a cold-held ask went out 6 s after its sender's "still
 * not delivered" was queued, the tell was withdrawn, and the ledger still read `told`).
 */
export function recordSenderUntold(mids: readonly string[]): void {
  for (const id of new Set(mids)) void recordDelivery({ step: 'untold', id, why: 'its tell was taken back before it reached the sender: the message went meanwhile' });
}

/**
 * A row the queue stored (session-message-queue.ts enqueueMessage): every row of every path, a raw
 * enqueue included (a send held behind a permission prompt, a letter's answer, a first line start
 * recovery keeps), with who sent it and its task when the caller knows them.
 */
export function recordQueuedRow(row: { id: string; sessionId: string; source?: string; taskId?: string; sentBy?: string }): Promise<unknown> {
  return recordDelivery({
    step: 'queued', id: row.id, sessionId: row.sessionId,
    ...(row.taskId ? { taskId: row.taskId } : {}), ...(row.source ?? row.sentBy ? { source: row.source ?? row.sentBy } : {}),
  });
}

/**
 * A session's first line, carried by its start and never a queue row (a task started with a message,
 * from the web UI, the phone or an agent), once the start has its session id: written into the
 * CLI's input. The CLI's `read` of it names its uuid when the start gave one, else it is the first
 * line read with no queue row (trailsOf). `at`: when the start sent it.
 */
export function recordStartLine(line: { sessionId: string; taskId?: string; source?: string; from?: string; lineUuid?: string; at?: string }): Promise<unknown> {
  const at = line.at ?? new Date().toISOString();
  return recordDelivery({
    at, step: 'written', id: `${START_LINE_PREFIX}${line.sessionId}-${Date.parse(at).toString(36)}`, sessionId: line.sessionId,
    ...(line.taskId ? { taskId: line.taskId } : {}), ...(line.source ? { source: line.source } : {}),
    ...(line.from ? { from: line.from } : {}), ...(line.lineUuid ? { lineUuid: line.lineUuid } : {}),
  });
}

/** An event's time as the ledger writes it: its own, unless missing or ahead of this clock. */
function eventTime(event: BusEvent): string {
  const t = typeof event.timestamp === 'number' && Number.isFinite(event.timestamp) ? event.timestamp : NaN;
  return new Date(Number.isFinite(t) && t <= Date.now() ? t : Date.now()).toISOString();
}

/** The steps a SESSION_QUEUE_LEFT may name (session-queue-exits.ts): no other comes from it. */
const EXIT_STEPS: ReadonlySet<string> = new Set(['removed', 'dropped', 'read', 'written', 'queued', 'parked']);

export function onDeliveryEvent(event: BusEvent): Promise<unknown> | undefined {
  // When it happened (a host's fact keeps its own time, leader-apply.ts happenedAt), never when
  // this server heard of it: a host's read reached a sleeping leader 33 minutes late and read as a
  // 1967-second wait (2026-12-12, the Reflection VP's audit).
  const at = eventTime(event);
  switch (event.name) {
    case EventNames.SESSION_MESSAGE_QUEUED: {
      const d = eventData<'session:message-queued'>(event);
      // A row this server's queue stored is recorded there (recordQueuedRow); a host's row, which
      // reaches the leader only as its forwarded fact, and a send no queue holds are recorded here.
      if (d.ledgered && event.source !== 'host-channel') return undefined;
      return recordDelivery({ at, step: 'queued', id: d.messageId, sessionId: d.sessionId, ...(d.source ? { source: d.source } : {}) });
    }
    case EventNames.SESSION_MESSAGES_DELIVERED: {
      const d = eventData<'session:messages-delivered'>(event);
      return Promise.all((d.messageIds ?? []).map((id) => recordDelivery({ at, step: 'written', id, sessionId: d.sessionId })));
    }
    case EventNames.SESSION_USER_LINE: {
      const d = eventData<'session:user-line'>(event);
      return recordDelivery({ at, step: 'read', sessionId: d.sessionId, lineUuid: d.uuid, ...(d.taskId ? { taskId: d.taskId } : {}), ...(d.rowIds?.length ? { ids: d.rowIds } : {}) });
    }
    case EventNames.SESSION_RESULT: {
      const d = eventData<'session:result'>(event);
      // Walnut's own compaction reads no message for the session (quiet-turn.ts); a quiet turn of held notes does.
      if (!d.sessionId || (isQuietTurn(d.sessionId, d.turnGen) && quietTurnKind(d.sessionId) !== 'held-notes')) return undefined;
      // A turn a person stopped had its messages: only one that failed by itself reads them again.
      const stopped = !!d.interrupted || !!d.compactionStopped || turnCutShort(d);
      const ok = stopped || (!d.isError && !d.processDied);
      return recordTurnEnd({ at, sessionId: d.sessionId, ok, stopped, ...(d.rowIds ? { rows: d.rowIds } : {}), ...(d.taskId ? { taskId: d.taskId } : {}), ...(ok ? {} : { why: d.isError || !d.processDied ? d.result : 'the process ended before the turn did' }) });
    }
    case EventNames.SESSION_ERROR: {
      const d = eventData<'session:error'>(event);
      // A batch that did not go in is no turn: its rows say where they are.
      if (!d.sessionId || d.errorKind === 'delivery_failed') return undefined;
      // A process a person's Stop ended (session-error-told.ts): their Stop, as in a result.
      const stopped = d.endedByPerson === true;
      return recordTurnEnd({ at, sessionId: d.sessionId, ok: stopped, stopped, why: d.error, ...(d.rowIds ? { rows: d.rowIds } : {}), ...(d.taskId ? { taskId: d.taskId } : {}) });
    }
    case EventNames.SESSION_BATCH_FAILED: {
      const d = eventData<'session:batch-failed'>(event);
      return Promise.all(d.messageIds.map((id) => recordDelivery({ at, step: d.parked ? 'parked' : 'failed', id, sessionId: d.sessionId, why: d.error.slice(0, 200) })));
    }
    case EventNames.SESSION_DELIVERY_HELD: {
      const d = eventData<'session:delivery-held'>(event);
      // Held behind a prompt, a line still unconfirmed or a slow host: it goes by itself (`wait`).
      return Promise.all(d.messageIds.map((id) => recordDelivery({ at, step: 'parked', id, sessionId: d.sessionId, why: d.reason.slice(0, 200), via: 'wait' })));
    }
    case EventNames.SESSION_QUEUE_LEFT: {
      const d = eventData<'session:queue-left'>(event);
      // Only the rows messageIds names (a host's fact keeps only its own session's), and only a step an exit has.
      return Promise.all((d.messageIds ?? []).flatMap((id) => {
        const e = d.exits?.[id];
        if (!e || !EXIT_STEPS.has(e.step)) return [];
        return [recordDelivery({
          at, step: e.step, id, sessionId: d.sessionId,
          ...(typeof e.why === 'string' ? { why: e.why.slice(0, 200) } : {}), ...(typeof e.via === 'string' ? { via: e.via.slice(0, 40) } : {}),
        }, readLostWords(e.lost), event.source === 'host-channel')];
      }));
    }
    case EventNames.SESSION_QUEUED_CANCELLED: {
      const d = eventData<'session:queued-cancelled'>(event);
      return Promise.all(d.messageIds.map((id) => recordDelivery({ at, step: 'cancelled', id, sessionId: d.sessionId, why: 'cancelled before Claude Code ran it (a Stop in that session)' })));
    }
    default:
      return undefined;
  }
}

const SUBSCRIBER = 'delivery-ledger';

/**
 * The events the ledger records a step from. A host's session reaches the leader only through its
 * channel's facts, so each must be a fact the host's log keeps whole, never one a turn summary
 * folds (session-channel/event-classes.ts TURN_DETAIL_FACTS). Ratchet:
 * tests/core/sessions/delivery-ledger-facts-ratchet.test.ts.
 */
export const DELIVERY_LEDGER_EVENTS = [EventNames.SESSION_MESSAGE_QUEUED, EventNames.SESSION_MESSAGES_DELIVERED, EventNames.SESSION_USER_LINE,
  EventNames.SESSION_BATCH_FAILED, EventNames.SESSION_DELIVERY_HELD, EventNames.SESSION_QUEUED_CANCELLED, EventNames.SESSION_QUEUE_LEFT,
  EventNames.SESSION_RESULT, EventNames.SESSION_ERROR] as const;

/** Every emitter of these events is covered by construction (as request-reached.ts). Prunes old days. */
export function startDeliveryLedger(): { stop: () => void } {
  setDeliveryTaskResolver(async (sid) => (await (await import('../session-tracker.js')).getSessionByClaudeId(sid))?.taskId ?? undefined);
  void inOrder('seed', seedTurns);
  void recordDelivery({ step: 'server_start', via: TURN_ENDS_KEPT });
  void pruneDeliveryLedger();
  // Installed before this returns (a static import): a step recorded by the boot's first lap is
  // told to its sender too, never written alone.
  stepObserver = observeDeliveryStep;
  const stopTell = startUndeliveredTell();
  bus.subscribe(SUBSCRIBER, (event) => { void onDeliveryEvent(event); }, {
    global: true,
    interest: [...DELIVERY_LEDGER_EVENTS],
  });
  return { stop: () => { stepObserver = null; stopTell(); bus.unsubscribe(SUBSCRIBER); setDeliveryTaskResolver(null); } };
}

export async function pruneDeliveryLedger(nowMs = Date.now()): Promise<void> {
  const keep = new Date(nowMs - DELIVERY_KEEP_DAYS * 24 * 3600_000).toISOString().slice(0, 10);
  const names = await fsp.readdir(DELIVERY_LEDGER_DIR()).catch(() => [] as string[]);
  for (const n of names) if (/^\d{4}-\d{2}-\d{2}\.ndjson$/.test(n) && n.slice(0, 10) < keep) await fsp.rm(path.join(DELIVERY_LEDGER_DIR(), n), { force: true });
}

export type DeliveryState = 'read' | 'turn_failed' | 'written' | 'queued' | 'parked' | 'held' | 'carried' | 'dropped' | 'failed' | 'cancelled' | 'removed' | 'sent';

export interface DeliveryTrail {
  id: string; state: DeliveryState; sessionId?: string; taskId?: string; from?: string; title?: string;
  /** A held note: the message that carried it (its state is that message's). */
  carriedBy?: string;
  /** Still waiting (held, parked, queued, or for a clean turn): minutes since the step it waits at, when the reader passed a clock. */
  waitingMin?: number;
  /** removed with no step of its own: where it is not (settleGone). */
  gone?: string;
  /** Still held: why it waits and whether its sender was told (held-notices.ts heldNoteState), read from the hold. */
  why?: string;
  senderTold?: string;
  /** The test run that sent it, when its recorded sender was put right later, by whom and when (delivery-ledger-mark.ts): not the user's words. */
  test?: { run: string; by?: string; at: string };
  steps: DeliveryLine[];
}

/**
 * Where one message's own steps got it to (a held note's carrier aside): read stays, else its last step.
 * A turn that failed takes its read back, until a clean turn or another step of the message. Pure.
 */
function stateOf(steps: readonly DeliveryLine[]): DeliveryState {
  let own = steps.filter((s) => s.step !== 'sent' && s.step !== 'told' && s.step !== 'untold' && s.step !== 'marked' && !queuedAway(s));
  const failedAt = own.map((s) => s.step).lastIndexOf('turn_failed');
  if (failedAt >= 0) {
    // Late reports of the very line that failed are no new read: `cli` (the row left the queue as the CLI
    // took it), and `written` with no step of a new send before it.
    own = own.slice(failedAt + 1).filter((s) => !(s.step === 'read' && s.via === 'cli'));
    while (own[0]?.step === 'written') own = own.slice(1);
    if (!own.length) return 'turn_failed';
  }
  if (own.some((s) => s.step === 'read' || s.step === 'turn_ok')) return 'read';
  return (own.at(-1)?.step as DeliveryState | undefined) ?? (steps.some(queuedAway) ? 'queued' : 'sent');
}

/**
 * Each message's steps and where it got to, from the ledger's lines (oldest first): read once the CLI
 * started a line carrying it (turn_failed when that turn failed, until a clean one), written once it is in the CLI's input; a held note is where the queue row
 * that carried it is. Pure.
 */
export function trailsOf(lines: readonly DeliveryLine[], nowMs?: number): DeliveryTrail[] {
  const by = new Map<string, DeliveryLine[]>();
  const add = (id: string, l: DeliveryLine) => { const steps = by.get(id); if (steps) steps.push(l); else by.set(id, [l]); };
  const carrierOf = new Map<string, string>();
  // A read no queue row names is a line this server did not write (recordPersonSentAway), by its uuid,
  // or a session's first line (recordStartLine): by its uuid when the
  // start gave one, else the first such read of that session at or after the start sent it.
  const lineByUuid = new Map<string, string>();
  const startsOf = new Map<string, Array<{ id: string; at: string; read: boolean }>>();
  for (const l of lines) {
    if (!l.id || !l.sessionId || l.step === 'read') continue;
    // Any message whose line has a uuid of its own: a start's, or one sent while this server was away.
    if (l.lineUuid) lineByUuid.set(l.lineUuid, l.id);
    else if (l.step === 'written' && l.id.startsWith(START_LINE_PREFIX)) startsOf.set(l.sessionId, [...(startsOf.get(l.sessionId) ?? []), { id: l.id, at: l.at, read: false }]);
  }
  const startOf = (l: DeliveryLine): string | undefined => {
    const byUuid = l.lineUuid ? lineByUuid.get(l.lineUuid) : undefined;
    if (byUuid) return byUuid;
    // Only a read soon after the start: a later line with no queue row (typed in a terminal, a slash
    // command) is not the first line read (2026-11-24 review).
    const open = (startsOf.get(l.sessionId ?? '') ?? [])
      .filter((s) => !s.read && s.at <= l.at && Date.parse(l.at) - Date.parse(s.at) <= START_READ_WINDOW_MS).sort((a, b) => a.at.localeCompare(b.at))[0];
    if (open) open.read = true;
    return open?.id;
  };
  /** The first line of a session, by the uuid it was read under: a turn's end names it by that alone. */
  const startRead = new Map<string, string>();
  for (const l of lines) {
    if (l.step === 'server_start') continue;
    if (l.step === 'turn_ok' || l.step === 'turn_failed') {
      for (const id of new Set([...(l.ids ?? []), ...(l.lineUuids ?? []).flatMap((u) => startRead.get(u) ?? [])])) add(id, l);
      continue;
    }
    if (l.step === 'read') {
      for (const id of l.ids ?? []) add(id, l);
      if (!l.ids?.length && !l.id) { const start = startOf(l); if (start) { add(start, l); if (l.lineUuid) startRead.set(l.lineUuid, start); } }
      else if (l.id && !l.ids?.length) add(l.id, l);
      continue;
    }
    if (l.step === 'carried') { for (const id of l.ids ?? []) { add(id, l); if (l.id) carrierOf.set(id, l.id); } continue; }
    if (l.id) add(l.id, l);
  }
  const own = new Map([...by.entries()].map(([id, steps]) => [id, stateOf(steps)]));
  // A mark alone (its message's own steps are older than the days read) is no message.
  return [...by.entries()].filter(([, steps]) => steps.some((s) => s.step !== 'marked')).map(([id, steps]) => {
    const first = steps.find((s) => s.step === 'sent') ?? steps[0];
    const mark = [...steps].reverse().find((s) => s.step === 'marked');
    const test = mark?.run ? { run: mark.run, ...(mark.by ? { by: mark.by } : {}), at: mark.at } : undefined;
    const carriedBy = carrierOf.get(id);
    // A carrier with no steps of its own here (a row the ledger missed) reads as carried.
    const state = carriedBy ? own.get(carriedBy) ?? 'carried' : own.get(id)!;
    const sessionId = steps.find((s) => s.sessionId)?.sessionId;
    const taskId = steps.find((s) => s.taskId)?.taskId;
    const waitsAt = state === 'held' || state === 'parked' || state === 'queued' || state === 'turn_failed' ? [...steps].reverse().find((s) => s.step === state)?.at : undefined;
    const waitingMin = nowMs !== undefined && waitsAt ? Math.max(0, Math.round((nowMs - Date.parse(waitsAt)) / 60_000)) : undefined;
    return {
      id, state, ...(waitingMin !== undefined ? { waitingMin } : {}), ...(sessionId ? { sessionId } : {}), ...(taskId ? { taskId } : {}), ...(first.from ? { from: first.from } : {}),
      ...(first.title ? { title: first.title } : {}), ...(carriedBy ? { carriedBy } : {}), ...(test ? { test } : {}), steps,
    };
  });
}

/** A trail still waiting whose row or note is gone this long is not waiting any more (settleGone). */
export const GONE_GRACE_MS = 2 * 60_000;

/** Where a waiting message could still be, on this server (the delivery route reads them). */
export interface WaitingPlaces {
  /** Does this server hold the session's queue (sessions/judge-of.ts judgedHere)? */
  queueHere(sessionId: string): boolean;
  /** Is a row with this id in any queue here? */
  inQueue(id: string): boolean;
  /** null: the held notes were not read here; else whether the note still waits (held or taken). */
  heldNote(id: string): boolean | null;
}

/**
 * A trail that reads as waiting (queued, parked, held) whose row or note is no longer where it waits
 * reads `removed`, with `gone` saying so: it left by a way that recorded no step (2026-11-25 audit:
 * 12 messages read parked for 31 to 39 hours, gone from the queue long before; every way out is
 * recorded since, session-queue-exits.ts, and this settles the trails written before). A row in a
 * queue another server holds (a host that judges its sessions) is never settled here. Pure.
 */
export function settleGone(trails: DeliveryTrail[], where: WaitingPlaces, nowMs: number): DeliveryTrail[] {
  return trails.map((t) => {
    if (t.carriedBy || (t.state !== 'queued' && t.state !== 'parked' && t.state !== 'held')) return t;
    const waitsAt = [...t.steps].reverse().find((s) => s.step === t.state)?.at;
    if (!waitsAt || nowMs - Date.parse(waitsAt) < GONE_GRACE_MS) return t;
    let gone: string | null = null;
    if (t.state === 'held') {
      if (where.heldNote(t.id) === false) gone = 'no longer held: it left the hold without a recorded step';
    } else if (t.sessionId && where.queueHere(t.sessionId) && !where.inQueue(t.id)) {
      gone = 'no longer in the queue: it left without a recorded step';
    }
    if (!gone) return t;
    const { waitingMin: _w, ...rest } = t;
    return { ...rest, state: 'removed', gone };
  });
}

/** The ledger's lines of the last `days` days (oldest first), each line parsed; bad lines skipped. */
export async function readDeliveryLines(days = 3, nowMs = Date.now()): Promise<DeliveryLine[]> {
  const out: DeliveryLine[] = [];
  for (let i = Math.min(days, DELIVERY_KEEP_DAYS) - 1; i >= 0; i--) {
    const day = new Date(nowMs - i * 24 * 3600_000).toISOString().slice(0, 10);
    const raw = await fsp.readFile(path.join(DELIVERY_LEDGER_DIR(), `${day}.ndjson`), 'utf-8').catch(() => '');
    let n = 0;
    for (const t of raw.split('\n')) {
      if (!t.trim()) continue;
      try { out.push(JSON.parse(t) as DeliveryLine); } catch { /* a torn last line */ }
      // Never a long parse on the event loop: other requests go between chunks.
      if (++n % 500 === 0) await new Promise((r) => setImmediate(r));
    }
  }
  return out;
}

/** Every line of the days the ledger keeps that names one of `ids`, oldest first: a look back past what the teller holds. */
export async function readDeliveryLinesOf(ids: ReadonlySet<string>, nowMs = Date.now()): Promise<DeliveryLine[]> {
  const out: DeliveryLine[] = [];
  for (let i = DELIVERY_KEEP_DAYS - 1; i >= 0; i--) {
    const day = new Date(nowMs - i * 24 * 3600_000).toISOString().slice(0, 10);
    const raw = await fsp.readFile(path.join(DELIVERY_LEDGER_DIR(), `${day}.ndjson`), 'utf-8').catch(() => '');
    // Found by the id in the text, so a day is never parsed whole; other requests go between days.
    for (const id of ids) {
      for (let at = raw.indexOf(`"${id}"`); at !== -1; at = raw.indexOf(`"${id}"`, at + 1)) {
        const start = raw.lastIndexOf('\n', at) + 1;
        const end = raw.indexOf('\n', at);
        try { out.push(JSON.parse(raw.slice(start, end === -1 ? undefined : end)) as DeliveryLine); } catch { /* a torn last line */ }
        if (end === -1) break;
        at = end;
      }
    }
    await new Promise((r) => setImmediate(r));
  }
  return out;
}

/**
 * A start whose first line goes into the CLI's input with the start itself (no queue row holds it:
 * a native start, a host's start), recorded once the start has its session id (recordStartLine).
 * Wraps the start's commit (hints/hint-send.ts prepareStartHints), which every branch of both start
 * entries calls with that id (claude-code-session.ts). `queued`: its first line is a queue row
 * (an ACP start), recorded where the queue stores it. `confirmed` false: a host that may have taken the
 * start did not say it did, so nobody is told the session has the message.
 */
export function withStartLine<T extends { commit(sessionId: string): Promise<void> }>(
  started: T,
  data: { message?: string; taskId?: string; firstLineUuid?: string; attributionSource?: string },
  source: string | undefined,
  queued: boolean,
): Omit<T, 'commit'> & { commit(sessionId: string, confirmed?: boolean): Promise<void> } {
  if (queued || !data.message?.trim()) return started;
  const at = new Date().toISOString();
  const by = data.attributionSource ?? source;
  return {
    ...started,
    commit: (sessionId: string, confirmed = true) => {
      if (sessionId) {
        void import('./send-sent-by.js').then(({ queueSentBy }) => recordStartLine({
          at, sessionId, ...(data.taskId ? { taskId: data.taskId } : {}), ...(by ? { source: by } : {}),
          ...(queueSentBy(by) === 'person' ? { from: 'person' } : {}), ...(data.firstLineUuid ? { lineUuid: data.firstLineUuid } : {}),
        })).catch(() => {});
      }
      return started.commit(sessionId);
    },
  };
}
