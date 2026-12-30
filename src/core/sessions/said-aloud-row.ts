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
import { parseSessionEnvelopes } from '../../lib/history-session-envelope.js'
import { replyAsRead } from './reply-as-read.js'

export const ASIDE_ROLE = 'aside'

export interface SaidAloudRow {
  role: typeof ASIDE_ROLE
  text: string
  /** The message (its queue row id) these words answer; absent when the line holds the words of several. */
  saidFor?: string
  /** The messages whose words were never said, for these answer them too: a client shows these alone. */
  saidInstead?: string[]
  /** A line that holds the words of several, each with the message it answers: a client draws them as rows of their own. */
  saidParts?: SaidPart[]
}

export interface SaidPart { saidFor?: string; text: string }

/** That row for a transcript; null for any other line. */
export function saidAloudRow(row: Pick<HistoryTurnRow, 'role' | 'text'>): SaidAloudRow | null {
  if (!isSaidAloudRow(row)) return null
  const said = (parseSessionEnvelopes(row.text) ?? []).flatMap((s) => (s.kind === 'envelope' ? [s.envelope] : []))
  const instead = said.flatMap((e) => e.saidInstead ?? [])
  const kept = said.filter((e) => !(e.saidFor && instead.includes(e.saidFor)))
  const words = kept.length < said.length ? kept.map((e) => e.saidAloud ?? '').join('\n\n') : saidAloudWords(row)
  return {
    role: ASIDE_ROLE, text: replyAsRead(words).text,
    ...(kept.length === 1 && kept[0].saidFor ? { saidFor: kept[0].saidFor } : {}),
    ...(instead.length ? { saidInstead: instead } : {}),
    ...(kept.length > 1 ? { saidParts: kept.map((e) => ({ ...(e.saidFor ? { saidFor: e.saidFor } : {}), text: replyAsRead(e.saidAloud ?? '').text })) } : {}),
  }
}
