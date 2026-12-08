/**
 * A turn's messages, with their card lines where they were written, from the session's transcript
 * (docs/reference/threads.md, "Every turn end is filed once": A3, no line of a turn is ever dropped
 * without a word).
 *
 * A turn's lines are read from every message of the turn (reply-card.ts), and those messages are
 * the turn-end hook's own record of what streamed (session-hooks/derive/session.ts noteReply), in
 * memory. A turn end the leader hears late (BusEvent.late: its link to the host was down when the
 * turn ended, or it was away) has no such record of the turn, or only part of it. The durable source
 * is the transcript: each assistant row keeps the message as the session wrote it, its card lines in
 * place (history-parse.ts rawText/rawTail, lib/raw-reply.ts rawTextOf; a message of lines alone is
 * folded into the row before it with its lines in order). The host-held rows (host-held-lines.ts)
 * hold his lines only, and the host's stream file is the stream's own (not read here).
 *
 * Read only for such an end, with a deadline (a host read never holds the turn's write), between the
 * end before it and its own end. Null when it cannot be read or the turn's start is unknown: then the
 * session is told which turn's lines were not read (reply-card-told.ts refusal.turnUnread).
 */
import { log } from '../../logging/index.js';
import { withDeadline } from '../../lib/with-deadline.js';
import { rawTextOf } from '../../lib/raw-reply.js';
import { keepsThreads } from './keeps-threads.js';
import type { Task } from '../types.js';

/** The longest the read waits: past it the turn is read from what is in memory, and the session is told. */
export const TURN_READ_MS = 8_000;
/** A row a moment after the end's own time is still the turn's (the host's clock against the transcript's). */
const END_SLACK_MS = 1_000;

/** The turn's messages, oldest first, as written, and their ids. */
export interface TurnFromTranscript { texts: string[]; ids: string[] }

/** The rows of a turn among `rows`: assistant words after `sinceMs`, up to `untilMs` (with the slack). Pure. */
export function turnRows(rows: ReadonlyArray<{ role: string; text: string; timestamp: string; msgId?: string; cliError?: true; rawText?: string; rawTail?: string }>, sinceMs: number, untilMs: number): TurnFromTranscript {
  const texts: string[] = [];
  const ids: string[] = [];
  for (const r of rows) {
    const at = Date.parse(r.timestamp);
    if (r.role !== 'assistant' || r.cliError || !Number.isFinite(at) || at <= sinceMs || at > untilMs + END_SLACK_MS) continue;
    const text = rawTextOf(r) ?? r.text;
    if (!text.trim()) continue;
    texts.push(text);
    if (r.msgId) ids.push(r.msgId);
  }
  return { texts, ids };
}

/**
 * The turn of `sessionId` that ended at `untilMs` and began at `sinceMs` (the end before it), read
 * from its transcript. Null: its start is unknown, the read failed or timed out, or it holds no
 * message of the turn. Never throws.
 */
export async function turnFromTranscript(sessionId: string, sinceMs: number | undefined, untilMs: number): Promise<TurnFromTranscript | null> {
  if (sinceMs === undefined) return null;
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const rec = await getSessionByClaudeId(sessionId).catch(() => null);
    const { readSessionHistoryTail } = await import('../session-history.js');
    const rows = await withDeadline(readSessionHistoryTail(sessionId, rec?.cwd, rec?.host ?? undefined).catch(() => null), TURN_READ_MS, () => null);
    if (!rows) return null;
    const turn = turnRows(rows, sinceMs, untilMs);
    return turn.texts.length ? turn : null;
  } catch (err) {
    log.task.warn('reply card lines: a late turn\'s messages could not be read', { sessionId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/**
 * The messages a late end of `end`'s session is read with (session-hooks/builtins.ts, its late
 * branch): the transcript's rows of the turn, which take the place of what streamed (the link was
 * down), with their ids beside the streamed ones; else what streamed, and `earlierUnread` for an end
 * with words, so the session is told. A task that keeps no Threads reads nothing.
 */
export async function lateTurnMessages(end: { sessionId: string; task?: Task; result?: string; replies?: readonly string[]; replyIds?: readonly string[] }, sinceMs: number | undefined, untilMs: number): Promise<{ replies?: readonly string[]; replyIds?: readonly string[]; earlierUnread?: true }> {
  const kept = { ...(end.replies ? { replies: end.replies } : {}), ...(end.replyIds ? { replyIds: end.replyIds } : {}) };
  if (!end.result?.trim() || !keepsThreads(end.task)) return kept;
  const turn = await turnFromTranscript(end.sessionId, sinceMs, untilMs);
  if (!turn) return { ...kept, earlierUnread: true };
  return { replies: turn.texts, replyIds: [...new Set([...(end.replyIds ?? []), ...turn.ids])] };
}
