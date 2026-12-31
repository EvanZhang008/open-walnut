/**
 * The server's brake: a turn that took a person's words never ends on the agent-ack line alone.
 *
 * The agent-ack line (`<walnut-turn status="agent-ack"/>`, lib/turn-end-marker.ts) is how a session
 * answers a notice between agents that needs nothing; the prompt says it is never for a turn the
 * user started. A person's words can share one line with a status notice, and a session that answers
 * such a line with the agent-ack line alone leaves the person with no answer. Words first
 * (person-words-first.ts) makes that rarer; this makes it never stay so, whatever the line held.
 *
 * Kept per person's row, never per session: a second message may be sent while the first one's turn
 * runs, and the CLI may hold it for the next turn; each row is judged by the turn that took it.
 *   1. A person's row (ack-on-person-rows.ts) reported delivered (`session:messages-delivered`, every
 *      runner's proof the CLI has the line) is remembered, with the turn generation the runner
 *      expects to answer it.
 *   2. Which turn took it is the CLI's own word where it gives one (`session:user-line`, the line's
 *      rows), which may come before the delivered event (`takenSeen`, as lane-turn-joins.ts keeps).
 *      A CLI that says so is known by this process, or by its session record after a restart
 *      (`lineLifecyclePid` of its live process).
 *   3. At the Stop hook (GET /api/v1/me/open?hook=stop, ackOnPersonAtStop): a row the buffered turn
 *      took, after whose line it wrote only the agent-ack line, sends the turn back with
 *      ACK_ON_PERSON_REASON, and the CLI goes on in the same turn to answer the person. Once per row.
 *   4. At the turn's end (`session:result`): the rows that turn took are taken out at once, before
 *      anything awaits (a line taken meanwhile belongs to the next turn, and a second result finds
 *      none), then judged; a row still waiting in the CLI stays for its own turn. One that still
 *      ended on the line alone (no
 *      Stop hook: another engine, an old CLI, a hook past its time) gets one Walnut message asking the
 *      session to answer him, which starts a turn of its own (an agent-ack on that one is fine: it
 *      carries no words of his). A CLI that never says which lines it took is judged, for the rows
 *      given to that turn or an earlier one, on the result's text and, where the buffer holds his
 *      line, on what it wrote after it.
 *
 * An intermediate result (a team or a background agent still running) is not the turn's end. Late
 * facts (a host's backlog) are history and change nothing. Bounded: rows older than ROW_MAX_MS, a
 * deleted session's rows, and past MAX_SESSIONS sessions the oldest go. Leader only.
 */
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { turnAnswer } from './turn-answer.js';
import { eventData } from '../event-types.js';
import { log } from '../../logging/index.js';
import { readTurnMarker } from '../../lib/turn-end-marker.js';
import { stripInternalLines } from '../../lib/internal-lines.js';
import { personRowWords } from './ack-on-person-rows.js';
import { isQuietTurn } from './quiet-turn.js';
import { UNANSWERED_WAKE_ATTRS } from './user-asks-model.js';
import { getSessionByClaudeIdSync } from '../session-tracker.js';

const SUBSCRIBER = 'ack-on-person';
/** A row of his delivered longer ago than this and never judged (a process gone) is forgotten. */
const ROW_MAX_MS = 6 * 3600_000;
/** Sessions kept, oldest dropped first; and rows kept per session. */
const MAX_SESSIONS = 2_000;
const MAX_ROWS = 50;
/** Lines the CLI said it took before their rows were reported delivered. */
const TAKEN_SEEN_MAX = 2_000;

/** What the session reads when its turn goes back. Sent only on that, never on a turn that is fine. */
export const ACK_ON_PERSON_REASON = 'Walnut: this turn carried the user\'s own words and you ended it with only the agent-ack line, '
  + 'which hides the turn: he would get no answer. That line is for notices between agents, never for his messages. '
  + 'Answer him now in plain words; a notice in the same message is not what he asked.';

interface PersonRow {
  /** The generation of the turn the runner expects to answer it (absent on runners without one). */
  turnGen?: number;
  at: number;
  /** The CLI said it took the row's line (`session:user-line`). */
  taken: boolean;
  /** The Stop hook already sent a turn back for it. */
  held: boolean;
}

const sessions = new Map<string, Map<string, PersonRow>>();
/** Sessions whose CLI said which lines it took, in this process. */
const lifecycle = new Set<string>();
const takenSeen = new Set<string>();
const seenKey = (sid: string, id: string) => `${sid}\n${id}`;

/** The text holds nothing but the agent-ack line (Walnut's own hidden lines, card and tasks lines aside). Pure. */
export function isAckOnly(text: string | undefined): boolean {
  if (!text?.trim()) return false;
  const read = readTurnMarker(stripInternalLines(text));
  return read.noAction && !read.text.trim();
}

/** The note sent at the turn's end when the turn still ended on the line alone. Pure. */
export function ackOnPersonWakeBody(words: readonly string[]): string {
  const quoted = words.filter(Boolean).map((w) => `- "${w}"`);
  return [
    'Your last turn answered the user\'s own message with only the agent-ack line, so he got no answer '
      + '(that line is for notices between agents, never for his messages).',
    ...(quoted.length ? ['His words:', ...quoted] : []),
    'Answer him now in plain words. Walnut sends this once.',
  ].join('\n');
}

/** What the buffered turn wrote after the line that carried row `id`; undefined when it holds no such line. */
async function replyAfter(sessionId: string, id: string): Promise<string | undefined> {
  try {
    const { sessionStreamBuffer } = await import('../../web/session-stream-buffer.js');
    return sessionStreamBuffer.replyTextAfterLine(sessionId, [id]);
  } catch {
    return undefined;
  }
}

/** The session's rows of his still to judge (too old ones dropped), or undefined. */
function rowsOf(sessionId: string, now: number): Map<string, PersonRow> | undefined {
  const rows = sessions.get(sessionId);
  if (!rows) return undefined;
  for (const [id, r] of rows) if (now - r.at > ROW_MAX_MS) rows.delete(id);
  if (rows.size === 0) { sessions.delete(sessionId); return undefined; }
  return rows;
}

function forget(sessionId: string, ids: Iterable<string>): void {
  const rows = sessions.get(sessionId);
  if (!rows) return;
  for (const id of ids) rows.delete(id);
  if (rows.size === 0) sessions.delete(sessionId);
}

/**
 * This session's CLI says which lines it took: seen here, or its live process said so (its record,
 * after a restart). Sync, so a turn's rows are taken out before anything awaits (one indexed row read).
 */
function reportsLines(sessionId: string): boolean {
  if (lifecycle.has(sessionId)) return true;
  try {
    const rec = getSessionByClaudeIdSync(sessionId);
    return typeof rec?.lineLifecyclePid === 'number' && rec.lineLifecyclePid === rec.pid;
  } catch {
    return false;
  }
}

/**
 * The rows the turn that ended (generation `turnGen`) is to answer, taken out of the book now, in
 * the same tick as its result: the CLI's word (`taken`), or, from a CLI that gives none, every row
 * given to that turn or an earlier one. Sync on purpose.
 */
function takeTurnRows(sessionId: string, turnGen: number | undefined, now: number): { ids: string[]; known: boolean } {
  const rows = rowsOf(sessionId, now);
  const known = reportsLines(sessionId);
  if (!rows) return { ids: [], known };
  const ids = [...rows]
    .filter(([, r]) => (known ? r.taken : turnGen === undefined || r.turnGen === undefined || r.turnGen <= turnGen))
    .map(([id]) => id);
  forget(sessionId, ids);
  return { ids, known };
}

/** The Stop hook's reason for `callerSid`, or null when nothing should hold the turn. Never throws. */
export async function ackOnPersonAtStop(callerSid: string | undefined, now = Date.now()): Promise<{ reason: string; rows: string[] } | null> {
  const sid = (callerSid ?? '').trim();
  if (!sid) return null;
  try {
    const rows = rowsOf(sid, now);
    if (!rows) return null;
    const unanswered: string[] = [];
    for (const [id, r] of rows) {
      if (r.held) continue;
      // Only a row the buffer shows this turn took: what it wrote after that row's line is the answer.
      if (isAckOnly(await replyAfter(sid, id))) unanswered.push(id);
    }
    if (!unanswered.length) return null;
    // A row its turn's result took out meanwhile is judged there.
    for (const id of unanswered) { const r = rows.get(id); if (r) r.held = true; }
    log.session.info('agent-ack on the user\'s words: turn sent back to answer him', { sessionId: sid, rows: unanswered });
    return { reason: ACK_ON_PERSON_REASON, rows: unanswered };
  } catch {
    return null;
  }
}

/** Ask the session to answer him about rows `ids`: their turn ended on the line alone. Never throws. */
async function wakeToAnswer(sessionId: string, taskId: string | undefined, ids: readonly string[]): Promise<void> {
  try {
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
    const { sendMessageToSession } = await import('../session-message-queue.js');
    const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
    await sendMessageToSession(sessionId, buildWalnutMessage({
      kind: 'trigger',
      attrs: { ...UNANSWERED_WAKE_ATTRS },
      body: ackOnPersonWakeBody(ids.map((id) => personRowWords(id) ?? '')),
    }), { source: WAIT_UNTIL_SEND_SOURCE, ...(taskId ? { taskId } : {}) });
    log.session.info('agent-ack on the user\'s words: session asked to answer him', { sessionId, rows: ids });
  } catch (err) {
    log.session.warn('agent-ack on the user\'s words: wake failed', { sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** A turn ended with `final` as its last words: judge `ids`, the rows it took (already out of the book). */
async function judgeTurnEnd(sessionId: string, taskId: string | undefined, final: string, taken: { ids: string[]; known: boolean }): Promise<void> {
  const unanswered: string[] = [];
  for (const id of taken.ids) {
    const after = await replyAfter(sessionId, id);
    if (taken.known) {
      // Taken by an earlier turn that ended on an intermediate result: judged at its own stop.
      if (after === undefined) continue;
      // The buffer holds what the turn wrote after his line; with nothing streamed yet, its last words.
      if (after.trim() ? isAckOnly(after) : isAckOnly(final)) unanswered.push(id);
    } else if (isAckOnly(final) && (!after?.trim() || isAckOnly(after))) {
      // Its last words are the line alone, and where the buffer holds his line, so is all it wrote after it.
      unanswered.push(id);
    }
  }
  if (unanswered.length) await wakeToAnswer(sessionId, taskId, unanswered);
}

/** One bus event. Exported for tests; the returned promise settles once its work is done. */
export async function onAckOnPersonEvent(event: BusEvent, now = Date.now()): Promise<void> {
  // A host's fact applied long after it happened (a reconnect's backlog) is history: nothing here acts on it.
  if (event.late) return;
  if (event.name === EventNames.SESSION_MESSAGES_DELIVERED) {
    const d = eventData<'session:messages-delivered'>(event);
    const his = (d.messageIds ?? []).filter((id) => personRowWords(id) !== undefined);
    if (!d.sessionId || !his.length) return;
    let rows = sessions.get(d.sessionId);
    if (!rows) {
      rows = new Map();
      sessions.set(d.sessionId, rows);
      if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
    }
    for (const id of his) {
      const cur = rows.get(id);
      const key = seenKey(d.sessionId, id);
      // The CLI's word that it took the line may have come first.
      const taken = (cur?.taken ?? false) || takenSeen.delete(key);
      rows.set(id, { turnGen: d.turnGen ?? cur?.turnGen, at: now, taken, held: cur?.held ?? false });
    }
    while (rows.size > MAX_ROWS) rows.delete(rows.keys().next().value!);
    return;
  }
  if (event.name === EventNames.SESSION_USER_LINE) {
    const d = eventData<'session:user-line'>(event);
    if (!d.sessionId) return;
    lifecycle.delete(d.sessionId);
    lifecycle.add(d.sessionId);
    if (lifecycle.size > MAX_SESSIONS) lifecycle.delete(lifecycle.values().next().value!);
    const rows = sessions.get(d.sessionId);
    for (const id of d.rowIds ?? []) {
      const r = rows?.get(id);
      if (r) { r.taken = true; continue; }
      // Taken before its delivery was reported: kept for that report (his rows only).
      if (personRowWords(id) === undefined) continue;
      takenSeen.add(seenKey(d.sessionId, id));
      if (takenSeen.size > TAKEN_SEEN_MAX) takenSeen.delete(takenSeen.values().next().value!);
    }
    return;
  }
  if (event.name === EventNames.SESSION_DELETED) {
    for (const sid of eventData<'session:deleted'>(event).sessionIds ?? []) {
      sessions.delete(sid);
      lifecycle.delete(sid);
      for (const key of takenSeen) if (key.startsWith(`${sid}\n`)) takenSeen.delete(key);
    }
    return;
  }
  if (event.name === EventNames.SESSION_ERROR) {
    // A failed turn answered nothing it took; a row still waiting in the CLI keeps its turn.
    const sid = eventData<'session:error'>(event).sessionId;
    const rows = sid ? sessions.get(sid) : undefined;
    if (sid && rows) { const known = reportsLines(sid); forget(sid, [...rows].filter(([, r]) => r.taken || !known).map(([id]) => id)); }
    return;
  }
  if (event.name !== EventNames.SESSION_RESULT) return;
  const d = eventData<'session:result'>(event);
  if (!d.sessionId || !sessions.has(d.sessionId)) return;
  // Not the turn's end yet; a quiet turn (Walnut's idle compaction) took none of his words, since any
  // send of his ends it first.
  if (d.teamActive || d.backgroundActive || isQuietTurn(d.sessionId)) return;
  // Out of the book in this tick, before any await: a line the CLI takes meanwhile is the next
  // turn's, and a second result for the same turn finds nothing left to judge.
  const taken = takeTurnRows(d.sessionId, d.turnGen, now);
  // Stopped or failed: no answer is owed by this turn's words, and none is asked for.
  if (d.isError || d.interrupted || d.processDied || !taken.ids.length) return;
  await judgeTurnEnd(d.sessionId, d.taskId, turnAnswer(d), taken);
}

export function startAckOnPersonWatch(): { stop: () => void } {
  bus.subscribe(SUBSCRIBER, (event) => { void onAckOnPersonEvent(event); }, {
    global: true,
    interest: [EventNames.SESSION_MESSAGES_DELIVERED, EventNames.SESSION_USER_LINE, EventNames.SESSION_RESULT, EventNames.SESSION_ERROR, EventNames.SESSION_DELETED],
  });
  return { stop: () => bus.unsubscribe(SUBSCRIBER) };
}

/** Test seams. */
export function _clearAckOnPersonForTest(): void { sessions.clear(); lifecycle.clear(); takenSeen.clear(); }
export function _personRowsForTest(sessionId: string): string[] { return [...(sessions.get(sessionId)?.keys() ?? [])]; }
export function _takenSeenForTest(): string[] { return [...takenSeen]; }
