/**
 * What a session said aloud beside its running step (voice-aside.ts) is kept in the conversation as a line
 * Walnut sent. A client that draws a transcript row by its role alone would show it as a system card, so both
 * readers that build those rows (session-projection.ts, transcript-from-jsonl.ts) give it a role of its own.
 *
 * Not `assistant`: that role without a kind means words the model streamed, which can end a turn. These were
 * never in the stream and end nothing. As an assistant row they were filed as the answer to a message whose
 * real answer was still to come (org/thread-answer-rows.ts), and the phone, which matches a running turn's
 * assistant rows against its live text, drew that text twice (2026-12-28). The phone draws any row that is
 * not the user's as the session's words, apps already installed included.
 */
import { isSaidAloudRow, saidAloudWords, type HistoryTurnRow } from '../../lib/history-turn-window.js'
import { replyAsRead } from './reply-as-read.js'

export const ASIDE_ROLE = 'aside'

/** That row for a transcript; null for any other line. */
export function saidAloudRow(row: Pick<HistoryTurnRow, 'role' | 'text'>): { role: typeof ASIDE_ROLE; text: string } | null {
  return isSaidAloudRow(row) ? { role: ASIDE_ROLE, text: replyAsRead(saidAloudWords(row)).text } : null
}
