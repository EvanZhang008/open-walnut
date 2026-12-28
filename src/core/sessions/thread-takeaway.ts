/**
 * The takeaway of a question archived before its answer ended (spec 7.5).
 *
 * The page sends the takeaway with the Archive write: the answer's own first real sentence
 * (takeaway-line.ts). While the answer still streams it has none to send, so this module fills in
 * the same sentence at that turn's `session:result`. What the user wrote is never touched.
 *
 * The answer text comes from the `session:result` of a turn that provably belongs to the question
 * (its user uuid is the head or a follow-up anchored to the same passage), held in memory. After a
 * restart the text is gone and the question keeps no takeaway: the server never re-parses a
 * transcript for this.
 */

import { turnAnswer } from './turn-answer.js';
import { fallbackTakeaway } from './takeaway-line.js';
import { log } from '../../logging/index.js';
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { turnUserUuid } from '../../providers/batch-uuid.js';
import { onThreadMetaWritten, threadHeadForMsg, writeThreadMetaAsAi, type ThreadMetaWrittenEvent } from './thread-meta.js';
import type { SessionRecord, SessionThreadMeta } from '../types.js';
import { isQuietTurn } from './quiet-turn.js';
import { stripInternalLines } from '../../lib/internal-lines.js';
import { inFlightSettled, trackInFlight } from '../../utils/in-flight.js';

const ANSWER_KEEP = 200;

/** Last answer text per `<sessionId>:<headId>`, newest last (bounded). */
const answers = new Map<string, string>();
/** Archived questions waiting for their streaming answer's result. */
const parked = new Map<string, { sessionId: string; headId: string }>();
/** Per session: the turn uuid whose result was seen last. */
const lastResultUuid = new Map<string, string | undefined>();
/** Per session: that last result's text, kept synchronously so an Archive that
 *  races the result's async capture still finds its answer. */
const lastResultText = new Map<string, { uuid: string; text: string }>();
const inFlight = new Set<Promise<void>>();

const keyOf = (sessionId: string, headId: string) => `${sessionId}:${headId}`;

/** Bound memory on very long answers; the takeaway reads the last paragraph. */
function boundedAnswer(text: string): string {
  return text.length <= 40_000 ? text : `${text.slice(0, 20_000)}\n\n${text.slice(-20_000)}`;
}

function rememberAnswer(key: string, text: string): void {
  answers.delete(key);
  answers.set(key, boundedAnswer(text));
  while (answers.size > ANSWER_KEEP) answers.delete(answers.keys().next().value as string);
}

/** Is this question's answer streaming right now? (its turn delivered, no result yet) */
function isStreaming(sessionId: string, headId: string, record: SessionRecord): boolean {
  const uuid = turnUserUuid(sessionId);
  if (!uuid || lastResultUuid.get(sessionId) === uuid) return false;
  return threadHeadForMsg(uuid, record.threadAnchors, record.threadMeta) === headId;
}

/** Archived with no takeaway: the page had no finished answer to take it from. */
function needsTakeaway(entry: SessionThreadMeta | undefined): boolean {
  return entry?.status === 'resolved' && !entry.takeaway && entry.takeawaySource !== 'user';
}

function schedule(sessionId: string, headId: string): void {
  trackInFlight(inFlight, fillTakeaway(sessionId, headId).catch((err) => {
    log.session.warn('thread takeaway: failure', { sessionId, headId, error: err instanceof Error ? err.message : String(err) });
  }));
}

async function fillTakeaway(sessionId: string, headId: string): Promise<void> {
  const key = keyOf(sessionId, headId);
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record || !needsTakeaway(record.threadMeta?.find((e) => e.headId === headId))) return;
  if (isStreaming(sessionId, headId, record)) {
    parked.set(key, { sessionId, headId });
    log.session.info('thread takeaway: waits for the streaming answer', { sessionId, headId });
    return;
  }
  const last = lastResultText.get(sessionId);
  const answer = answers.get(key)
    ?? (last && threadHeadForMsg(last.uuid, record.threadAnchors, record.threadMeta) === headId ? last.text : undefined);
  const takeaway = fallbackTakeaway(answer);
  if (takeaway) await writeThreadMetaAsAi(sessionId, [{ headId, takeaway, takeawaySource: 'fallback' }]);
  else log.session.info('thread takeaway: none, no answer text at hand', { sessionId, headId });
}

// ── Triggers ────────────────────────────────────────────────────────────────

function onMetaWritten(event: ThreadMetaWrittenEvent): void {
  if (event.writer !== 'client') return;
  for (const headId of event.touched) {
    const entry = event.record.threadMeta?.find((e) => e.headId === headId);
    if (needsTakeaway(entry)) schedule(event.sessionId, headId);
  }
}

interface ResultData {
  sessionId?: string; result?: string; isError?: boolean;
  teamActive?: boolean; backgroundActive?: boolean; userUuid?: string;
}

/** Keep the answer of a turn that belongs to a question; release the parked. */
export async function handleThreadTakeawayResult(data: ResultData, turnUuid: string | undefined): Promise<void> {
  const sessionId = data.sessionId;
  if (!sessionId) return;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record?.threadMeta?.length) return;
  const headId = turnUuid ? threadHeadForMsg(turnUuid, record.threadAnchors, record.threadMeta) : undefined;
  if (headId && !data.isError && data.result) rememberAnswer(keyOf(sessionId, headId), stripInternalLines(turnAnswer(data)));
  for (const [key, job] of parked) {
    if (job.sessionId !== sessionId) continue;
    parked.delete(key);
    schedule(job.sessionId, job.headId);
  }
}

function onBusEvent(event: BusEvent): void {
  if (event.name !== EventNames.SESSION_RESULT) return;
  const data = (event.data ?? {}) as ResultData;
  if (!data.sessionId || data.teamActive || data.backgroundActive || isQuietTurn(data.sessionId, (data as { turnGen?: number }).turnGen)) return;
  // Synchronous: the next delivery right after this result replaces the uuid.
  const turnUuid = data.userUuid ?? turnUserUuid(data.sessionId);
  lastResultUuid.set(data.sessionId, turnUuid);
  if (turnUuid && !data.isError && data.result) lastResultText.set(data.sessionId, { uuid: turnUuid, text: boundedAnswer(stripInternalLines(turnAnswer(data))) });
  else lastResultText.delete(data.sessionId);
  void handleThreadTakeawayResult(data, turnUuid).catch((err) => {
    log.session.warn('thread takeaway: result handler failed', {
      sessionId: data.sessionId, error: err instanceof Error ? err.message : String(err),
    });
  });
}

const SUBSCRIBER = 'thread-takeaway';

export function startThreadTakeaways(): { stop: () => void } {
  bus.subscribe(SUBSCRIBER, onBusEvent, { global: true, interest: [EventNames.SESSION_RESULT] });
  const off = onThreadMetaWritten(onMetaWritten);
  return { stop: () => { bus.unsubscribe(SUBSCRIBER); off(); } };
}

/** Test-only: resolves once no takeaway is being filled in. */
export function __threadTakeawaysIdleForTesting(): Promise<void> {
  return inFlightSettled(inFlight);
}

export function __resetThreadTakeawaysForTesting(): void {
  answers.clear(); parked.clear(); lastResultUuid.clear(); lastResultText.clear(); inFlight.clear();
}
