/**
 * What voice mode missed of a session's answer while its socket was down (voice-answer.ts
 * `reconnected`, `idle`), read from what the server holds of the stream and from the transcript.
 */
import type { StreamSnapshot } from '../cache/session-cache';
import type { SessionHistoryMessage } from '../types/session';
import type { RunningTexts } from './voice-answer';

/** The page's clock and the session's host may differ by this much. */
const CLOCKS_APART_MS = 60_000;

/** The message sent last; `since`: no line older than this is it. */
export interface SentWords { text: string; at: number; since: number }

/** The same words may be said again ("go on"): then only a line nearer to this send than to the one before is it. */
export function sentWords(text: string, at: number, before: SentWords | null): SentWords | null {
  const words = text.trim();
  if (!words) return null;
  const again = !!before && before.text.includes(words);
  return { text: words, at, since: at - (again ? Math.min(CLOCKS_APART_MS, (at - before.at) / 2) : CLOCKS_APART_MS) };
}

/** The texts of a turn the server still streams; null: they are in the transcript. */
export function liveTexts(snapshot: StreamSnapshot | null): RunningTexts | null {
  const texts = mainTexts(snapshot);
  return texts.length && snapshot?.isStreaming ? { texts, over: false } : null;
}

export function transcriptTexts(snapshot: StreamSnapshot | null, messages: readonly SessionHistoryMessage[], sent: SentWords | null): RunningTexts {
  const at = sent ? messages.map((m) => m.role === 'user' && m.text.includes(sent.text) && !(Date.parse(m.timestamp) < sent.since)).lastIndexOf(true) : -1;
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
