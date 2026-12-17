/**
 * The rows of a history window as a reader of a chat's words takes them over the host link: every
 * row and every field the transcript projection reads for its rows' words, without what only a tool
 * or thinking card draws (a tool's arguments and result, the whole reasoning, a row's raw text).
 *
 * Why (2026-12-17 00:15Z, the Mac): the thread answers (org/thread-answers.ts rowsSinceRead) read a
 * lead's chat on clouddev back five pages at the first turn end after a restart, 3,506 rows, and the
 * server grew 449 MB in 2.3 s. Each older page is one to four 4 MiB windows of the transcript
 * (session-history-pages.ts), and the host answered each with its whole parsed rows: every tool's
 * input, results up to 5,000 characters, every thinking block, each row's raw text. The leader parsed
 * and kept all of it to draw rows whose words were a small part of it.
 *
 * A leader asks for these rows by one more argument of the range read (LEAN_ROWS_ARG). A host from
 * before it reads `[start, end]` only and answers the whole rows, which the reader takes as before
 * (they hold everything these do), so no capability is needed. The argument is part of every key a
 * read is kept by on both ends (host-history-kept.ts hostReadKey, host-history-bases.ts baseOwnerOf),
 * so a lean answer never stands for a whole one.
 *
 * Kept, as the turn rules and the projection read them: role, text, timestamp, ids, marks of the turn
 * (opensTurn, injected, cliError, systemVariant), hidden lines, hints, about. A tool keeps its name,
 * its failure and its short scalar arguments (what lib/turn-end-marker.ts madeGood compares: an op's
 * target); thinking keeps its head (tool-summary.ts thinkingLine reads 160 characters of it).
 */
import type { SessionHistoryMessage, SessionHistoryTool } from '../session-history.js'

/** The range read's extra argument that asks for lean rows. */
export const LEAN_ROWS_ARG = Object.freeze({ rows: 'lean' as const })

export function isLeanRowsArg(v: unknown): boolean {
  return !!v && typeof v === 'object' && (v as { rows?: unknown }).rows === 'lean'
}

/** Thinking kept: well past the one line a lean row draws of it. */
export const LEAN_THINKING_CHARS = 1_000
/** A tool argument kept: a string longer than this is no target an op names. */
export const LEAN_INPUT_CHARS = 200

function leanInput(input: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!input || typeof input !== 'object') return out
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string') { if (v.length <= LEAN_INPUT_CHARS) out[k] = v }
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v
  }
  return out
}

function leanTool(t: SessionHistoryTool): SessionHistoryTool {
  return {
    name: t.name,
    input: leanInput(t.input),
    ...(t.isError ? { isError: true } : {}),
    ...(t.teamAgentName ? { teamAgentName: t.teamAgentName } : {}),
  }
}

/** One row without what only a card draws. */
export function leanHistoryRow(m: SessionHistoryMessage): SessionHistoryMessage {
  const { tools, thinking, rawText, rawTail, asides, usage, ...rest } = m
  void rawText; void rawTail; void asides; void usage
  return {
    ...rest,
    ...(tools?.length ? { tools: tools.map(leanTool) } : {}),
    ...(thinking ? { thinking: thinking.length > LEAN_THINKING_CHARS ? thinking.slice(0, LEAN_THINKING_CHARS) : thinking } : {}),
  }
}

/**
 * By the array the reader handed out: the same lean array each time, so the host's version memo
 * (host-history-answer.ts, by the rows array) holds for a window its parse cache answers again.
 */
const leanOf = new WeakMap<object, SessionHistoryMessage[]>()

export function leanHistoryRows(rows: readonly SessionHistoryMessage[]): SessionHistoryMessage[] {
  let out = leanOf.get(rows)
  if (!out) { out = rows.map(leanHistoryRow); leanOf.set(rows, out) }
  return out
}
