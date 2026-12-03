/**
 * The server's brake: a turn that took a person's words never ends on the agent-ack line alone.
 *
 * The agent-ack line (`<walnut-turn status="agent-ack"/>`, lib/turn-end-marker.ts) is how a session
 * answers a notice between agents that needs nothing; the prompt says it is never for a turn the
 * user started. 2026-12-03, a lead's chat: his words from his phone came in one line under a status
 * notice, and twice the session answered with that line alone, so he got no answer. Words first
 * (person-words-first.ts) makes that rarer; this makes it never stay so, whatever the line held:
 *
 *   1. A row of his (ack-on-person-rows.ts) reported delivered (`session:messages-delivered`, every
 *      runner's proof the CLI has the line) is remembered for the session, with the turn generation
 *      the runner expects to answer it.
 *   2. Which turn took it is the CLI's own word where it gives one (`session:user-line`, the line's
 *      rows): a line written while a turn runs may wait in the CLI for the next turn, so the turn that
 *      ends first is not judged on words it never saw.
 *   3. At the Stop hook (GET /api/v1/me/open?hook=stop, ackOnPersonAtStop): when everything the turn
 *      wrote after his line (the live stream buffer) is the agent-ack line, the turn goes back with
 *      ACK_ON_PERSON_REASON, and the CLI goes on in the same turn to answer him. Once per turn, and
 *      only when the buffered turn holds his line: no guess.
 *   4. At the turn's end (`session:result`): a turn that still ended on the line alone (no Stop hook:
 *      another engine, an old CLI, a hook past its time) gets one Walnut message asking it to answer
 *      him, which starts a turn of its own (an agent-ack on that one is fine: it carries no words of his).
 *      A CLI that never says which lines it took (no `session:user-line` from it yet) is judged on the
 *      result's text alone.
 *
 * An intermediate result (a team or a background agent still running) is not the turn's end; a turn
 * that took his line and moved on is forgotten at the next turn's end, never judged on that turn's
 * words. A result older than the delivery (its generation) belongs to the turn before. Late facts (a
 * host's backlog) are history and change nothing. Leader only.
 */
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { eventData } from '../event-types.js';
import { log } from '../../logging/index.js';
import { readTurnMarker } from '../../lib/turn-end-marker.js';
import { stripInternalLines } from '../../lib/internal-lines.js';
import { personRowWords } from './ack-on-person-rows.js';
import { isQuietTurn } from './quiet-turn.js';

const SUBSCRIBER = 'ack-on-person';
/** A turn that took his words longer ago than this and never ended (a process gone) is forgotten. */
const TURN_MAX_MS = 6 * 3600_000;
/** Sessions remembered as CLIs that say which lines they took, oldest dropped first. */
const MAX_LIFECYCLE = 2_000;

/** What the session reads when its turn goes back. Sent only on that, never on a turn that is fine. */
export const ACK_ON_PERSON_REASON = 'Walnut: this turn carried the user\'s own words and you ended it with only the agent-ack line, '
  + 'which hides the turn: he would get no answer. That line is for notices between agents, never for his messages. '
  + 'Answer him now in plain words; a notice in the same message is not what he asked.';

interface PersonTurn {
  /** His rows delivered to the session and not yet judged. */
  rowIds: string[];
  /** The generation of the turn the runner expects to answer them (absent on runners without one). */
  turnGen?: number;
  at: number;
  /** The CLI said it took one of them (`session:user-line`). */
  taken: boolean;
  /** The Stop hook already sent this turn back once. */
  held: boolean;
}

const turns = new Map<string, PersonTurn>();
/** Sessions whose CLI says which lines it took. */
const lifecycle = new Set<string>();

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

/** What the buffered turn wrote after the line that carried his rows; undefined when it holds no such line. */
async function replyAfter(sessionId: string, rowIds: readonly string[]): Promise<string | undefined> {
  try {
    const { sessionStreamBuffer } = await import('../../web/session-stream-buffer.js');
    return sessionStreamBuffer.replyTextAfterLine(sessionId, rowIds);
  } catch {
    return undefined;
  }
}

function live(sessionId: string, now: number): PersonTurn | undefined {
  const t = turns.get(sessionId);
  if (t && now - t.at > TURN_MAX_MS) { turns.delete(sessionId); return undefined; }
  return t;
}

/** The Stop hook's reason for `callerSid`, or null when nothing should hold the turn. Never throws. */
export async function ackOnPersonAtStop(callerSid: string | undefined, now = Date.now()): Promise<{ reason: string; rows: string[] } | null> {
  const sid = (callerSid ?? '').trim();
  if (!sid) return null;
  try {
    const t = live(sid, now);
    if (!t || t.held) return null;
    // Only a turn the buffer shows took his line: what it wrote after that line is the answer.
    if (!isAckOnly(await replyAfter(sid, t.rowIds))) return null;
    t.held = true;
    log.session.info('agent-ack on the user\'s words: turn sent back to answer him', { sessionId: sid, rows: t.rowIds });
    return { reason: ACK_ON_PERSON_REASON, rows: [...t.rowIds] };
  } catch {
    return null;
  }
}

/** Ask the session to answer him: the turn ended on the line alone. Never throws. */
async function wakeToAnswer(sessionId: string, taskId: string | undefined, t: PersonTurn): Promise<void> {
  try {
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
    const { sendMessageToSession } = await import('../session-message-queue.js');
    const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
    await sendMessageToSession(sessionId, buildWalnutMessage({
      kind: 'trigger',
      attrs: { from: 'Walnut: unanswered', note: 'the user still waits for your answer' },
      body: ackOnPersonWakeBody(t.rowIds.map((id) => personRowWords(id) ?? '')),
    }), { source: WAIT_UNTIL_SEND_SOURCE, ...(taskId ? { taskId } : {}) });
    log.session.info('agent-ack on the user\'s words: session asked to answer him', { sessionId, rows: t.rowIds, heldAtStop: t.held });
  } catch (err) {
    log.session.warn('agent-ack on the user\'s words: wake failed', { sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The turn that ended (`text`, its final words) took his rows of `t`: judge it, and ask for his answer when it gave none. */
async function judgeEnd(sessionId: string, taskId: string | undefined, t: PersonTurn, text: string): Promise<void> {
  turns.delete(sessionId);
  if (!isAckOnly(text)) return;
  // Words of the turn's own after his line (before its last message) answered him: the buffer says so.
  const said = await replyAfter(sessionId, t.rowIds);
  if (said !== undefined && !isAckOnly(said)) return;
  await wakeToAnswer(sessionId, taskId, t);
}

/** One bus event. Exported for tests; the returned promise settles once its work is done. */
export async function onAckOnPersonEvent(event: BusEvent, now = Date.now()): Promise<void> {
  // A host's fact applied long after it happened (a reconnect's backlog) is history: nothing here acts on it.
  if (event.late) return;
  if (event.name === EventNames.SESSION_MESSAGES_DELIVERED) {
    const d = eventData<'session:messages-delivered'>(event);
    const his = (d.messageIds ?? []).filter((id) => personRowWords(id) !== undefined);
    if (!d.sessionId || !his.length) return;
    const cur = live(d.sessionId, now);
    turns.set(d.sessionId, {
      rowIds: [...new Set([...(cur?.rowIds ?? []), ...his])],
      turnGen: d.turnGen ?? cur?.turnGen,
      at: now,
      taken: cur?.taken ?? false,
      held: cur?.held ?? false,
    });
    return;
  }
  if (event.name === EventNames.SESSION_USER_LINE) {
    const d = eventData<'session:user-line'>(event);
    if (!d.sessionId) return;
    lifecycle.delete(d.sessionId);
    lifecycle.add(d.sessionId);
    if (lifecycle.size > MAX_LIFECYCLE) lifecycle.delete(lifecycle.values().next().value!);
    const t = live(d.sessionId, now);
    if (t && (d.rowIds ?? []).some((id) => t.rowIds.includes(id))) {
      // His line opens or joins this turn: its own Stop may hold it once.
      if (!t.taken) t.held = false;
      t.taken = true;
    }
    return;
  }
  if (event.name === EventNames.SESSION_ERROR) {
    const sid = eventData<'session:error'>(event).sessionId;
    if (sid) turns.delete(sid);
    return;
  }
  if (event.name !== EventNames.SESSION_RESULT) return;
  const d = eventData<'session:result'>(event);
  const t = d.sessionId ? live(d.sessionId, now) : undefined;
  if (!t) return;
  // Not the turn's end yet; a quiet turn (Walnut's idle compaction) took none of his words, since any
  // send of his ends it first.
  if (d.teamActive || d.backgroundActive || isQuietTurn(d.sessionId)) return;
  // The end of the turn before the one the runner gave his line to.
  if (d.turnGen !== undefined && t.turnGen !== undefined && d.turnGen < t.turnGen) return;
  if (d.isError || d.interrupted || d.processDied) { turns.delete(d.sessionId); return; }
  if (lifecycle.has(d.sessionId)) {
    // The CLI says which lines it took. Not taken yet: his line waits in the CLI for the next turn.
    if (!t.taken) return;
    // Taken, but this turn's words are past it (a turn that went on after an intermediate result):
    // that turn was judged at its own stop; nothing to judge here.
    if (await replyAfter(d.sessionId, t.rowIds) === undefined) { turns.delete(d.sessionId); return; }
  }
  await judgeEnd(d.sessionId, d.taskId, t, d.result);
}

export function startAckOnPersonWatch(): { stop: () => void } {
  bus.subscribe(SUBSCRIBER, (event) => { void onAckOnPersonEvent(event); }, {
    global: true,
    interest: [EventNames.SESSION_MESSAGES_DELIVERED, EventNames.SESSION_USER_LINE, EventNames.SESSION_RESULT, EventNames.SESSION_ERROR],
  });
  return { stop: () => bus.unsubscribe(SUBSCRIBER) };
}

/** Test seam. */
export function _clearAckOnPersonForTest(): void { turns.clear(); lifecycle.clear(); }
export function _personTurnForTest(sessionId: string): PersonTurn | undefined { return turns.get(sessionId); }
