/**
 * A chat row that is an engine's own error line, never the node's words (2026-12-01: a lead's
 * session was refused by the model's safeguards; the row "Claude Code: API Error: ... safeguards
 * flagged this session ..." was filed under the user's question as the node's answer, the question
 * read answered for 7.5 hours and his card showed the error text as his answer).
 *
 * ONE predicate for every reader that turns a session's row or text into something on a thread or
 * a topic (an answer filed under his message, the answered check, a reply's thread line, a turn's
 * card lines, a topic post) and for every answer already stored (threads-model.ts and threads-db.ts
 * read one that is an error line as no answer). A row is such a line when:
 *   - its parse marked it (`cliError`: Claude Code's own error reply, history-parse.ts), or
 *   - its text alone says so (an answer stored before this rule): the label Walnut puts on such a
 *     row (CLI_ERROR_PREFIX) followed by Claude Code's own phrasing (cli-error-reply.ts
 *     isCliErrorText), however long it runs (a safeguards refusal is five paragraphs), or an ACP
 *     adapter's executor-error line that is the whole text (acp-worker/executor-error.ts).
 *     Unlabelled text is never read as one here: "API Error: 529 means the provider was busy, so I
 *     retried" is a reply, and no stored answer of the user's was an unlabelled error (measured
 *     2026-12-02 on a copy of his data).
 * Other engines' failures (an ACP turn's error, an interrupted turn, Walnut's notices) are
 * `system` rows (acp-journal-projector.ts), never words either; the transcript a thread reads
 * drops them (session-projection.ts), a history row keeps them. A user row is never one: what he
 * typed is his, and Walnut's notes to the session (a model switch's resend, a failure notice)
 * are inputs, never the node's answer.
 */
import { CLI_ERROR_PREFIX, isCliErrorText } from './cli-error-reply.js'
import { readExecutorError } from '../../providers/acp-worker/executor-error.js'

/**
 * How much of a labelled row's start its phrasing is read from: the CLI's words open it, however
 * long the rest runs, so the unlabelled reader's length cap does not apply after the label.
 */
const PHRASE_HEAD = 120

/**
 * Text that is wholly an engine's error line (see the header). `result`: the text is a turn's result
 * as the engine handed it, which Claude Code gives unlabelled ("API Error: ..."): its own short
 * phrasing counts there too (the reader of text-only results, cli-error-reply.ts). Pure.
 */
export function isEngineErrorText(text: string | null | undefined, opts: { result?: boolean } = {}): boolean {
  const t = (text ?? '').trim()
  if (!t) return false
  if (opts.result && isCliErrorText(t)) return true
  // Labelled by Walnut as Claude Code's line: no model writes that label, the parse does (history-parse.ts).
  if (t.startsWith(CLI_ERROR_PREFIX)) return isCliErrorText(t.slice(CLI_ERROR_PREFIX.length, CLI_ERROR_PREFIX.length + PHRASE_HEAD))
  // An adapter's executor-error line as the turn's only words (a model quoting one writes more lines).
  return !t.includes('\n') && readExecutorError(t, 0) !== undefined
}

/**
 * A chat row (or a stored answer, which has no role) the engine or Walnut wrote, never the node's
 * words: an engine's error line, or any `system` row (an ACP turn's error, an interrupted turn's
 * line, Walnut's notice in the chat). Pure.
 */
export function isEngineRow(row: { role?: string; cliError?: boolean; text?: string | null }): boolean {
  if (row.role === 'user') return false
  return row.role === 'system' || row.cliError === true || isEngineErrorText(row.text)
}
