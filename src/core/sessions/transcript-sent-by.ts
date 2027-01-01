/**
 * Who put a user row into a session, for the phone's transcript rows
 * (`sentBy`, additive on GET /api/v1/sessions/:id/transcript).
 *
 * The web console decides it from the stored row (lib/history-turn-window.ts):
 * a person's own message starts a turn the reader must see; a delivery from
 * another task or from Walnut (a peer note, a reply, a notification, a trigger)
 * starts one the timeline may fold or hide; a line the CLI wrote itself (the
 * interrupt marker, a skill dump) starts nothing. The phone has no envelope
 * parser and reads clipped text, so the server names it once, here, from the
 * whole text, and every transcript builder (the primary's projection, the
 * companion's and a host server's JSONL reader) answers with the same word.
 *
 * `person` is the one word agents trust as the user's own (the team charter: a `sentBy: "person"`
 * row is the user's go-ahead), so it must hold only for text a person typed. The send path keeps
 * that true by framing everything else in a Walnut envelope (sessions/send-frame.ts), and the
 * daemon's own corrective lines carry the automated marker below. Rows written before 2026-11-02
 * predate the framing: an agent's unframed text from then still reads `person`.
 */
import { isHistorySentRow, isHistoryUserTurn, isSaidAloudRow } from '../../lib/history-turn-window.js'
import { typedUserText } from '../../lib/history-injected-banner.js'
import { parseSessionEnvelopes } from '../../lib/history-session-envelope.js'
import { settingChangeNotice, walnutCommandNotice } from './walnut-commands.js'

export type TranscriptSentBy = 'person' | 'agent' | 'cli'

/**
 * The daemon writes two lines into a session itself (the scheduler-policy correction and the turn
 * auto-retry nudge), each opening with this marker. A person could type it too; the failure is then
 * the safe one, a person's row read as an agent's.
 */
const AUTOMATED_LINE = /^\[Walnut [^\]\n]{1,80} automated message, not from the user\]/

export function transcriptSentBy(row: { role: string; text: string; injected?: boolean; agentOrigin?: boolean }): TranscriptSentBy {
  // A command line nobody typed (sessions/walnut-commands.ts): one Walnut sent itself (a compaction)
  // is an agent's, and the one the CLI files for a setting Walnut changed (a model switch) is the
  // CLI's own, whoever asked for the change. Read by its words alone, as every reader of a
  // transcript sees them, so a reader that keeps such a row as a user row still never reads a person.
  if (row.role === 'user') {
    if (walnutCommandNotice(row.text)) return 'agent'
    if (settingChangeNotice(row.text)) return 'cli'
  }
  // The CLI's own word on the line (its `origin`, a turn its scheduler began: lib/history-session-envelope.ts
  // nonHumanLine) or another session's mail tag says a person did not type it: that holds whatever
  // the text looks like, so a tag nobody listed yet, or a /loop's prompt fired again, is still not a person.
  if (row.agentOrigin && isHistorySentRow(row)) return 'agent'
  if (isHistoryUserTurn(row)) return AUTOMATED_LINE.test(row.text.trimStart()) ? 'agent' : 'person'
  return isHistorySentRow(row) || isSaidAloudRow(row) ? 'agent' : 'cli'
}

/**
 * Whether a person or another task sent this row: a turn somebody asked for. Not a notice Walnut wrote itself (a
 * status, a trigger, what was still to answer at a switch), and not a line the CLI wrote (the interrupt marker).
 */
export function sentBySomebody(row: { role: string; text: string; injected?: boolean; agentOrigin?: boolean }): boolean {
  const by = transcriptSentBy(row)
  if (by !== 'agent') return by === 'person' && row.role === 'user'
  if (isSaidAloudRow(row) || walnutCommandNotice(row.text) || AUTOMATED_LINE.test(row.text.trimStart())) return false
  const segments = parseSessionEnvelopes(typedUserText(row.text).trim())
  return !segments || segments.some((s) => s.kind === 'envelope' && OF_A_TASK.has(s.envelope.kind))
}
const OF_A_TASK: ReadonlySet<string> = new Set(['reply', 'peer-note', 'reply-request'])

/**
 * A row can hold a Walnut notice or another session's message AND words a person typed (the CLI
 * joins what is pending into one line). The row reads `person` for the typed part; this is that
 * part alone, so nobody takes the envelope's words for the user's. Undefined when the row has no
 * envelope and nothing in front (its whole text is the person's) or no typed words.
 */
export function personTextOf(text: string): string | undefined {
  const typed = typedUserText(text).trim()
  const segments = parseSessionEnvelopes(typed)
  // Walnut's notes in front (a status push, a place note, changed instructions) are taken off by
  // typedUserText already: what is left is the person's alone, and the row is not (2026-11-03:
  // rows holding a status note and the user's question read person with no personText, so a
  // reader took the note for the user's words).
  if (!segments) return typed && typed !== text.trim() ? typed : undefined
  const own = segments.flatMap((s) => (s.kind === 'text' ? [s.text] : [])).join('\n\n').trim()
  return own || undefined
}

/**
 * The words a person typed in this row: '' when the row is not a person's (a delivery from another
 * task, a Walnut notice, a line the CLI or Walnut wrote) or holds none of theirs. For a reader that
 * hands a past message back to be sent again (the composer's ArrowUp recall, a rewind): sent again
 * it goes out as the person's own, so nothing of Walnut's may ride in it. Text a person typed that
 * reads as a Walnut block (a pasted envelope, a `[Name]…[/Name]` banner in front) is taken for one
 * and left out: the row's text alone cannot tell the two apart.
 */
export function personWordsOf(row: { role: string; text: string; injected?: boolean; agentOrigin?: boolean }): string {
  if (row.role !== 'user' || transcriptSentBy(row) !== 'person') return ''
  return (personTextOf(row.text) ?? typedUserText(row.text)).trim()
}
