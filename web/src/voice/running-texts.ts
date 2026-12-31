/**
 * What voice mode missed of a session's answer while its socket was down (voice-answer.ts
 * `reconnected`, `idle`), read from what the server holds of the stream and from the transcript.
 */
import { fetchSessionHistory } from '../api/sessions';
import { wsClient } from '../api/ws';
import type { StreamSnapshot } from '../cache/session-cache';
import type { SessionHistoryMessage } from '../types/session';
import { sendUuidsOfRow } from '../utils/send-uuids';
import type { RunningTexts } from './voice-answer';

/** The page's clock and the session's host may differ by this much. */
const CLOCKS_APART_MS = 60_000;
/** What was missed is asked for this long; what arrives meanwhile waits for it. */
const ASKED_FOR_MS = 3_000;
const HISTORY_TAIL = 40;

/** The message sent last: the id it went under (none on a page with no secure random), and when. `since`: no line older than this is it. */
export interface SentMessage { id?: string; at: number; since: number }

/** A line nearer to the send before than to this one is not this one. */
export function sentMessage(id: string | undefined, at: number, before: SentMessage | null): SentMessage {
  return { ...(id ? { id } : {}), at, since: at - (before ? Math.min(CLOCKS_APART_MS, (at - before.at) / 2) : CLOCKS_APART_MS) };
}

/** Where the transcript holds the message: the line of its id, and none while it waits still; one sent with no id, the first line the person sent since. */
function rowOf(messages: readonly SessionHistoryMessage[], sent: SentMessage): number {
  if (sent.id) return messages.findIndex((m) => sendUuidsOfRow(m).includes(sent.id!));
  return messages.findIndex((m) => m.role === 'user' && !m.injected && Date.parse(m.timestamp) >= sent.since);
}

/** The session's messages as they stand now: the server's stream of a running turn, else the transcript. */
export async function runningTexts(sessionId: string, sent: SentMessage | null): Promise<RunningTexts> {
  const snapshot = await inTime(wsClient.sendRpc<StreamSnapshot | null>('session:stream-subscribe', { sessionId }));
  // raw: the words as they streamed, so what was read of a message is found in them.
  return liveTexts(snapshot)
    ?? transcriptTexts(snapshot, (await inTime(fetchSessionHistory(sessionId, { tail: HISTORY_TAIL, raw: true, interactive: true }))).messages, sent);
}

function inTime<T>(work: Promise<T>): Promise<T> {
  return Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no answer in time')), ASKED_FOR_MS))]);
}

/** The texts of a turn the server still streams; null: they are in the transcript. */
export function liveTexts(snapshot: StreamSnapshot | null): RunningTexts | null {
  const texts = mainTexts(snapshot);
  return texts.length && snapshot?.isStreaming ? { texts, over: false } : null;
}

export function transcriptTexts(snapshot: StreamSnapshot | null, messages: readonly SessionHistoryMessage[], sent: SentMessage | null): RunningTexts {
  const at = sent ? rowOf(messages, sent) : -1;
  const texts = messages.slice(at + 1).flatMap((m) => {
    const text = m.rawText ?? m.text;
    return m.role === 'assistant' && !m.cliError && text ? [{ msgId: m.msgId, text }] : [];
  });
  const last = messages.at(-1);
  // The server heard a turn end, but after a restart it may have been the turn before the one that
  // runs now: only a transcript that stands at a reply (no tool call, no line waiting) is at its end.
  const atReply = last?.role === 'assistant' && !!last.text && !last.tools?.length;
  const over = (!!snapshot?.turnOver && atReply) || (mainTexts(snapshot).length > 0 && last?.role !== 'user');
  return { texts, over, ours: at >= 0 };
}

const mainTexts = (snapshot: StreamSnapshot | null) => (snapshot?.blocks ?? [])
  .flatMap((b) => (b.type === 'text' && !b.parentToolUseId ? [{ msgId: b.msgId, text: b.content }] : []));
