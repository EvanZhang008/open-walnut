/**
 * A quiet turn: one Walnut runs in a session for the session's own upkeep (the idle
 * compaction, sessions/idle-compaction.ts, and the compaction of a conversation that
 * no longer fits, sessions/context-full-recovery.ts), which is no work of the
 * task's. It moves no phase, runs no turn-end hook (no status question, no
 * notice to a parent, no summary), pushes nothing to a phone and reads as no
 * running turn in the user's status. Its cost is still recorded.
 *
 * In memory, keyed by session, and bound to the one queue row that carries it (a row that carries
 * someone's words, KEPT_QUIET_ROW_PREFIX, is never dropped: past its quiet turn it is a normal row):
 * begun just before the send, it lasts until the turn's result or error has been
 * seen and every reader had time to ask (`GRACE_MS`). It ends at once when
 * anything else is sent to the session, when a line goes out that is not its row
 * alone (session-message-queue.ts markProcessing), or when a turn starts before
 * its row went out or after its result, so a real turn is never kept quiet. Its
 * end listener (idle-compaction.ts) takes back a row that never went out. A
 * server restart forgets it; the idle compaction begins it again from the
 * session record while the row still waits, and the startup recovery a held-notes
 * one for its row (held-notices-sweep.ts reopenQuietNoteTurns).
 *
 * A session its host runs and judges: the host runs the quiet turn (it begins its own for the line,
 * sessions/host-quiet-notes.ts), and this leader follows it from the host's facts (noteHostQuietFact).
 *
 * A reader of a session's turn edges that tells anyone asks `isQuietTurn(sessionId)`
 * (tests/core/sessions/quiet-turn-ratchet.test.ts).
 */
import { log } from '../../logging/index.js';
import { EventNames } from '../event-bus.js';

/**
 * 'idle-compact': sessions/idle-compaction.ts; 'context-compact': sessions/context-full-recovery.ts;
 * 'held-notes': a batch of notes that asked for no reply, fallen due (held-notices-sweep.ts).
 */
export const QUIET_TURN_KINDS = ['idle-compact', 'context-compact', 'held-notes'] as const;
export type QuietTurnKind = typeof QUIET_TURN_KINDS[number];
/** A host fact's `quiet` stamp names its quiet turn's kind (stampHostQuietFact); anything else is no stamp. */
function stampedKind(v: unknown): QuietTurnKind | undefined {
  return (QUIET_TURN_KINDS as readonly unknown[]).includes(v) ? v as QuietTurnKind : undefined;
}

interface QuietTurn {
  kind: QuietTurnKind;
  /** The send source that carries it: a SESSION_SEND of any other source ends it. */
  source: string;
  /** The queue row (QueuedMessage.id) that carries it. */
  rowId?: string;
  /** Its row went out alone. */
  delivered?: boolean;
  /** When its row went out (the status reconcile's window starts there, lastQuietWindow). */
  deliveredAt?: number;
  /** The runner's turn generations it ran under (session runner `_turnGen`, carried by each SESSION_RESULT). */
  gens?: number[];
  /**
   * Run by the session's host (host-quiet-notes.ts): its edges are the host's facts, which the host
   * stamps (stampHostQuietFact, noteHostQuietFact). Only a generation a stamped fact named reads quiet.
   */
  onHost?: true;
  begunAt: number;
  /** The turn's result or error was seen; the entry stays for GRACE_MS. */
  endedAt?: number;
  /** When its timer ends it: MAX_MS from its row's delivery (from its begin while the row waits), GRACE_MS from its end. */
  endsAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** How long after its result a quiet turn still reads as quiet: the result's readers run late. */
export const QUIET_TURN_GRACE_MS = 60_000;
/**
 * A quiet turn whose end never came (a lost process) stops being quiet after this, counted from its
 * row's delivery (a cold resume's start is inside it), and from its begin while its row waits.
 */
export const QUIET_TURN_MAX_MS = 30 * 60_000;

const turns = new Map<string, QuietTurn>();

/**
 * The last quiet turn of each session that went out (not the idle compaction's, whose window its
 * session record keeps): when it began and ended. The status reconcile (status-reconcile.ts) reads a
 * status change inside it as no work turn of the task, so it asks no status question for it
 * (2026-12-12: a held-notes quiet turn read as a turn whose status was missed). In memory: a restart
 * forgets it, and the worst is one status question asked again.
 */
const lastWindows = new Map<string, { begunAt: number; endedAt?: number }>();
const WINDOW_KEEP_MS = 6 * 60 * 60_000;
function noteWindow(sessionId: string, t: QuietTurn, endedAt?: number): void {
  // A host's idle compaction is kept here too: its end is stored in the host's own record.
  if (t.kind === 'idle-compact' && !t.onHost) return;
  const now = Date.now();
  for (const [sid, w] of lastWindows) if (now - (w.endedAt ?? w.begunAt) > WINDOW_KEEP_MS) lastWindows.delete(sid);
  // It begins when its line went out (a work turn may end while its row still waits), or, for one
  // with no row of its own, when it was begun.
  lastWindows.set(sessionId, { begunAt: t.deliveredAt ?? t.begunAt, ...(endedAt ? { endedAt } : {}) });
}
/** The session's last quiet turn that went out, while remembered (WINDOW_KEEP_MS). */
export function lastQuietWindow(sessionId: string): { begunAt: number; endedAt?: number } | undefined {
  return lastWindows.get(sessionId);
}
/** How long after a quiet turn's end the session record's own change to idle may be written. */
export const QUIET_END_SLACK_MS = 30_000;
/** Is a status change at `atMs` the session's last quiet turn's own (its end, not a work turn's)? */
export function inLastQuietTurn(sessionId: string, atMs: number): boolean {
  const w = lastWindows.get(sessionId);
  return !!w && atMs >= w.begunAt && atMs <= (w.endedAt ?? w.begunAt + QUIET_TURN_MAX_MS) + QUIET_END_SLACK_MS;
}
/**
 * sessionId → turn generation → until when it is remembered. A result names its turn's generation,
 * so a reader that runs late (after a person already wrote, after the next turn began) still knows
 * whether the result it holds was the quiet one, and a real turn's result never reads as quiet.
 */
const quietGens = new Map<string, Map<number, number>>();
// Remembered while the quiet turn runs, then only for the grace after its end: a runner that
// respawned counts its generations from the start again, so an old number must not linger.
function rememberGen(sessionId: string, gen: number, nowMs: number): void {
  let gens = quietGens.get(sessionId);
  if (!gens) quietGens.set(sessionId, gens = new Map());
  for (const [g, until] of gens) if (until < nowMs) gens.delete(g);
  gens.set(gen, nowMs + QUIET_TURN_MAX_MS);
}

/** The quiet turn is over: its generations are kept only for the grace its late readers need. */
function shortenGens(sessionId: string, nowMs: number): void {
  const gens = quietGens.get(sessionId);
  if (!gens) return;
  for (const [g, until] of gens) gens.set(g, Math.min(until, nowMs + QUIET_TURN_GRACE_MS));
}

/** `onHost`: the session's host ran it (this server only followed its facts): its own upkeep is the host's. */
export interface QuietTurnEnd { sessionId: string; kind: QuietTurnKind; why: string; rowId?: string; delivered: boolean; onHost?: true }
let endListener: ((end: QuietTurnEnd) => void) | null = null;
const extraListeners = new Set<(end: QuietTurnEnd) => void>();
/** Told whenever a quiet turn ends, whichever way (idle-compaction.ts: takes back an unsent row, stores the end). */
export function onQuietTurnEnd(listener: ((end: QuietTurnEnd) => void) | null): void {
  endListener = listener;
}
/** One more listener of every quiet turn's end (context-full-recovery.ts); returns its removal. */
export function addQuietTurnEndListener(listener: (end: QuietTurnEnd) => void): () => void {
  extraListeners.add(listener);
  return () => { extraListeners.delete(listener); };
}

/** (Re)arm `t`'s end at `endsAt`. */
function arm(sessionId: string, t: QuietTurn, endsAt: number): void {
  clearTimeout(t.timer);
  t.endsAt = endsAt;
  t.timer = setTimeout(() => endQuietTurn(sessionId, t.endedAt ? 'settled' : 'timeout'), Math.max(1_000, endsAt - Date.now()));
  t.timer.unref?.();
}

/** Mark the session's next turn quiet. Called right before Walnut sends `rowId`. */
export function beginQuietTurn(sessionId: string, kind: QuietTurnKind, source: string, nowMs = Date.now(), rowId?: string): void {
  // One quiet turn per session: an earlier one ends first, so its row is taken back.
  if (turns.has(sessionId)) endQuietTurn(sessionId, 'replaced');
  const t: QuietTurn = { kind, source, begunAt: nowMs, ...(rowId ? { rowId } : {}), endsAt: 0 };
  turns.set(sessionId, t);
  arm(sessionId, t, nowMs + QUIET_TURN_MAX_MS);
}

/**
 * A resume came back under a new session id (the runner renames the record and moves its queue):
 * the quiet turn moves with it, so the readers of the new id's turn edges still see it quiet.
 */
export function moveQuietTurn(fromId: string, toId: string): void {
  if (fromId === toId) return;
  const gens = quietGens.get(fromId);
  if (gens) { quietGens.delete(fromId); quietGens.set(toId, gens); }
  const t = turns.get(fromId);
  if (!t) return;
  turns.delete(fromId);
  if (turns.has(toId)) endQuietTurn(toId, 'replaced');
  turns.set(toId, t);
  arm(toId, t, t.endsAt);
  log.session.info('quiet turn moved to the session id its resume came back under', { fromId, toId, kind: t.kind });
}

/** Every quiet turn's row id starts so: the queue knows one without asking (session-message-queue.ts markProcessing). */
export const QUIET_ROW_PREFIX = 'qm-quiet-';
export function isQuietRowId(id: string): boolean {
  return id.startsWith(QUIET_ROW_PREFIX);
}

/**
 * A quiet row that carries words someone sent (held-notices-sweep.ts: a batch of held notes that
 * fell due) starts so. Never dropped: a Walnut command's quiet row is stale once its quiet turn is gone,
 * but this one, whose quiet turn ended or was forgotten (another send, a restart, a failed write put
 * it back), goes out as a normal row, on its own or in line with others.
 */
export const KEPT_QUIET_ROW_PREFIX = `${QUIET_ROW_PREFIX}kept-`;
export function isKeptQuietRowId(id: string): boolean {
  return id.startsWith(KEPT_QUIET_ROW_PREFIX);
}

/**
 * A kept quiet row that carries only Walnut's tells to a sender about its own notes. Walnut makes
 * none since 2026-12-09 (held-notices-sweep.ts: a tell never goes on its own, it rides the sender's
 * next message), but a queue written before may still hold one: it never goes on its own as a normal
 * row (that would start a full turn, moving the task's phase and board, for Walnut's own notice). It
 * stays queued, never dropped, and rides the session's next row (session-message-queue.ts markProcessing).
 */
const RIDING_QUIET_ROW_PREFIX = `${KEPT_QUIET_ROW_PREFIX}held-tells-`;
export function isRidingQuietRowId(id: string): boolean {
  return id.startsWith(RIDING_QUIET_ROW_PREFIX);
}

/**
 * A kept quiet row of held notes that fell due (held-notices-sweep.ts deliverQuiet). For a task held
 * for the user (it waits on him, or is snoozed) it goes only as its quiet turn's row: past that turn
 * (its cap, a restart, a retry after it) it waits, kept, for the session's next row
 * (session-message-queue.ts markProcessing), or a restart opens its quiet turn again
 * (held-notices-sweep.ts reopenQuietNoteTurns).
 */
export const HELD_NOTES_ROW_PREFIX = `${KEPT_QUIET_ROW_PREFIX}held-notes-`;
export function isHeldNotesRowId(id: string): boolean {
  return id.startsWith(HELD_NOTES_ROW_PREFIX);
}

/** The row of the session's quiet turn, while one runs. */
export function quietTurnRow(sessionId: string): string | undefined {
  return turns.get(sessionId)?.rowId;
}

/**
 * A line is going out to the session with these rows. Only the quiet turn's own row, alone, is the
 * quiet turn; any other line is a real turn and ends it.
 */
export function noteQuietTurnDelivery(sessionId: string, rowIds: readonly string[]): void {
  const t = turns.get(sessionId);
  if (!t?.rowId) return;
  if (rowIds.length === 1 && rowIds[0] === t.rowId) {
    // Its cap counts from here: a cold resume's start does not eat it.
    if (!t.endedAt) arm(sessionId, t, Date.now() + QUIET_TURN_MAX_MS);
    t.delivered = true;
    t.deliveredAt ??= Date.now();
    noteWindow(sessionId, t, t.endedAt);
    return;
  }
  endQuietTurn(sessionId, 'other-line');
}

/**
 * Whether the session's current (or just ended) turn is a quiet one. A reader of a result passes the
 * result's `turnGen`: the answer is then about that turn, however late the reader runs.
 */
export function isQuietTurn(sessionId: string | undefined | null, turnGen?: unknown): boolean {
  if (!sessionId) return false;
  const t = turns.get(sessionId);
  if (typeof turnGen === 'number') {
    const until = quietGens.get(sessionId)?.get(turnGen);
    if (until !== undefined && until >= Date.now()) return true;
    // A host's quiet turn: only the generations its host's stamped facts named (the host's runner
    // raises its generation more than once a turn, and only the host sees every raise).
    if (t?.onHost) return false;
    // A quiet turn whose start the runner never reported (no generation seen): the live answer.
    return !!t && !t.gens?.length;
  }
  return !!t;
}

/** A quiet turn is on its way or running: begun, its result not come yet (the grace after it does not count). */
export function quietTurnRunning(sessionId: string | undefined | null): boolean {
  const t = sessionId ? turns.get(sessionId) : undefined;
  return !!t && !t.endedAt;
}

/** The kind of the session's quiet turn, if one runs. */
export function quietTurnKind(sessionId: string | undefined | null): QuietTurnKind | undefined {
  return sessionId ? turns.get(sessionId)?.kind : undefined;
}

/** The quiet turn's result or error came: it stays quiet for the readers still to run, then ends. */
export function noteQuietTurnSettled(sessionId: string | undefined): void {
  const t = sessionId ? turns.get(sessionId) : undefined;
  if (!t || t.endedAt) return;
  t.endedAt = Date.now();
  noteWindow(sessionId!, t, t.endedAt);
  shortenGens(sessionId!, t.endedAt);
  arm(sessionId!, t, t.endedAt + QUIET_TURN_GRACE_MS);
}

/** A send reached the session: one of another source is a real turn, and ends the quiet one. */
export function noteSessionSend(sessionId: string | undefined, source: string | undefined): void {
  const t = sessionId ? turns.get(sessionId) : undefined;
  if (t && source !== t.source) endQuietTurn(sessionId!, 'other-send');
}

/**
 * A turn started: once the quiet turn has settled, this one is another turn and is not quiet; before
 * its row went out, it is a turn the CLI began by itself (a wakeup, a cron fire).
 */
export function noteTurnStart(sessionId: string | undefined, turnGen?: number): void {
  const t = sessionId ? turns.get(sessionId) : undefined;
  if (!t) return;
  if (t.endedAt) endQuietTurn(sessionId!, 'next-turn');
  else if (t.rowId && !t.delivered) endQuietTurn(sessionId!, 'turn-before-delivery');
  else if (turnGen !== undefined) {
    (t.gens ??= []).push(turnGen);
    rememberGen(sessionId!, turnGen, Date.now());
  }
}

/** The quiet turn's line goes to the session's host, marked quiet (host-quiet-notes.ts): the host runs it. */
export function noteQuietTurnOnHost(sessionId: string): void {
  const t = turns.get(sessionId);
  if (t) t.onHost = true;
}

/** The host facts that end or open a turn on the leader: one its host did not stamp quiet ends the quiet turn there. */
const HOST_TURN_EDGES: ReadonlySet<string> = new Set([
  EventNames.SESSION_MESSAGES_DELIVERED, EventNames.SESSION_USER_LINE, EventNames.SESSION_TOOL_USE,
  EventNames.SESSION_RESULT, EventNames.SESSION_ERROR, EventNames.SESSION_TURN_SETTLED,
]);
/** The host facts that end a turn: a stamped one settles the quiet turn, and names its generation. */
const HOST_TURN_ENDS: ReadonlySet<string> = new Set([EventNames.SESSION_RESULT, EventNames.SESSION_ERROR, EventNames.SESSION_TURN_SETTLED]);
type FactData = { sessionId?: unknown; messageIds?: unknown; turnGen?: unknown; quiet?: unknown } | null;

/**
 * Host: a fact of its own session as it goes to the leader (session-channel/host-boot.ts, the
 * emitter's stamp, the stand-down replay's too): every fact of this host's quiet turn, of any kind
 * (held notes, its idle compaction, a context compaction), says so with that kind (`quiet:
 * 'held-notes'`), as this host's runner, which sees every raise of the turn's generation, knows it:
 * its row's delivery (that row alone), a fact naming a generation this host reads quiet, and any
 * other while the quiet turn runs. 2026-12-12: only held notes were stamped, so a host's idle
 * compaction read on the leader as a work turn (a status question asked for it).
 */
export function stampHostQuietFact(name: string, data: unknown): unknown {
  const d = data as FactData;
  const sid = typeof d?.sessionId === 'string' ? d.sessionId : '';
  const t = sid ? turns.get(sid) : undefined;
  if (!t) return data;
  // Before its row went out, no other fact is of it (a late or replayed end of the turn before).
  const quiet = name === EventNames.SESSION_MESSAGES_DELIVERED
    ? Array.isArray(d!.messageIds) && d!.messageIds.length === 1 && d!.messageIds[0] === t.rowId
    : t.rowId && !t.delivered ? false
      : typeof d!.turnGen === 'number' ? isQuietTurn(sid, d!.turnGen) : !t.endedAt;
  return quiet ? { ...(d as object), quiet: t.kind } : data;
}

/**
 * Leader: a fact of a session its host runs (`hostJudged`), before this leader's readers hear it
 * (session-channel/leader-boot.ts sayHostFact). One its host stamped quiet (stampHostQuietFact) is of
 * a quiet turn there: the quiet turn is here too (begun from the fact when this leader has none, as
 * after its restart), and a stamped turn end names a quiet generation and settles it. Any other turn
 * edge ends the quiet turn first, and its generation never reads quiet: that turn is a real one.
 */
export function noteHostQuietFact(name: string, data: unknown, hostJudged: (sid: string) => boolean): void {
  if (!HOST_TURN_EDGES.has(name)) return;
  const d = data as FactData;
  const sid = typeof d?.sessionId === 'string' ? d.sessionId : '';
  if (!sid) return;
  let t = turns.get(sid);
  const kind = stampedKind(d!.quiet);
  // Nearly every fact: no quiet turn here and none named. The cheap answer first.
  if (!kind && !t && !quietGens.has(sid)) return;
  // A session taken back from its host: a late fact of it never touches this server's own quiet turn.
  if (!t?.onHost && !hostJudged(sid)) return;
  const gen = typeof d!.turnGen === 'number' ? d!.turnGen : undefined;
  const ends = HOST_TURN_ENDS.has(name);
  if (!kind) {
    // A respawned runner counts its generations again: a real turn's must not read quiet.
    if (ends && gen !== undefined) quietGens.get(sid)?.delete(gen);
    if (t) endQuietTurn(sid, 'host-real-turn');
    return;
  }
  const now = Date.now();
  const delivered = name === EventNames.SESSION_MESSAGES_DELIVERED;
  // Another kind than the one here is the host's next quiet turn: it replaces this one.
  if (!t || (!ends && t.endedAt) || t.kind !== kind) {
    const ids = delivered && Array.isArray(d!.messageIds) ? d!.messageIds : [];
    // Each kind's send source is its own name (held-notices-sweep.ts HELD_NOTES_SOURCE,
    // idle-compaction.ts IDLE_COMPACT_SOURCE, context-full-recovery.ts CONTEXT_COMPACT_SOURCE).
    beginQuietTurn(sid, kind, kind, now, typeof ids[0] === 'string' ? ids[0] : undefined);
    t = turns.get(sid)!;
  }
  t.onHost = true;
  if (delivered) {
    t.delivered = true;
    t.deliveredAt ??= now;
    arm(sid, t, now + QUIET_TURN_MAX_MS);
    noteWindow(sid, t, t.endedAt);
  }
  if (!ends) return;
  if (gen !== undefined) {
    if (!t.gens?.includes(gen)) (t.gens ??= []).push(gen);
    rememberGen(sid, gen, now);
    if (t.endedAt) shortenGens(sid, now);
  }
  noteQuietTurnSettled(sid);
}

export function endQuietTurn(sessionId: string, why: string): void {
  const t = turns.get(sessionId);
  if (!t) return;
  clearTimeout(t.timer);
  turns.delete(sessionId);
  // Ended before its result (another line, a real turn): the status change that follows is a work turn's.
  if (!t.endedAt) lastWindows.delete(sessionId);
  shortenGens(sessionId, Date.now());
  log.session.debug('quiet turn ended', { sessionId, kind: t.kind, why, ms: Date.now() - t.begunAt });
  const end: QuietTurnEnd = { sessionId, kind: t.kind, why, ...(t.rowId ? { rowId: t.rowId } : {}), delivered: !!t.delivered, ...(t.onHost ? { onHost: true as const } : {}) };
  for (const listener of [endListener, ...extraListeners]) {
    try {
      listener?.(end);
    } catch (err) {
      log.session.warn('quiet turn end listener failed', { sessionId, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

/** Tests only. */
export function resetQuietTurnsForTest(): void {
  for (const t of turns.values()) clearTimeout(t.timer);
  turns.clear();
  quietGens.clear();
  lastWindows.clear();
}
