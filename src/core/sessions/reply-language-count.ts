/**
 * The turn-end reply-language rewrite's word count, in TypeScript: the same rules as the Stop hook's
 * awk (providers/stop-unanswered-hook.ts REPLY_LANG_AWK), for a Stop call that brings no counts.
 *
 * Why (2026-12-01): a CLI process keeps the hook it was started with (its hook files are named by
 * their content and never rewritten, cli-argv-files-core.ts), so a session started before the counts
 * existed calls the Stop check without them, and its all-English replies went through: three of one
 * task's replies on 11-30, hours after the rewrite went live. The server then reads the turn's reply
 * from the transcript and counts it here. tests/core/sessions/reply-language-stop.test.ts runs both
 * counters on one table, so they never drift apart.
 */
import { GATE_MIN_SHARE, type Script } from '../../lib/reply-language.js'
import { cardLinesOf } from '../../lib/card-tag.js'
import { outsideFence } from '../org/message-about.js'

/**
 * Fewer words than this pass: a short line, a command, a name. 15 until 2026-12-02, when an English
 * reply of 8 words ("I've sent the lead the results for both gaps.") reached the user.
 */
export const STOP_MIN_WORDS = 8

export interface ReplyCounts { han: number; latin: number }

/**
 * Whether a reply with these counts reads in another language than `script`: words enough, and under
 * the send gate's share in his script (lib/reply-language.ts GATE_MIN_SHARE, measured on his own
 * messages). 2026-12-01: an English reply of 276 words passed with 13 Chinese characters, a task's
 * title quoted in a tag, while the check held only a reply with none.
 */
export function replyMissesScript(c: ReplyCounts, script: Script | null): boolean {
  const words = c.han + c.latin
  if (words < STOP_MIN_WORDS) return false
  if (script === 'han') return c.han / words < GATE_MIN_SHARE
  if (script === 'latin') return c.latin / words < GATE_MIN_SHARE
  return false
}

// U+4000 to U+9FFF: the UTF-8 lead bytes \344 to \351 the awk counts.
const HAN = /[\u4000-\u9fff]/g

/** Chinese characters and Latin words of a reply's prose: code, tags, quotes, card lines, paths, file names and acronyms left out. */
export function countReplyWords(text: string): ReplyCounts {
  let han = 0
  let latin = 0
  // The hook's one span scan (CARD_SPANS_AWK), by the card reader's own rule: a code block by its
  // fence, and every line of a card tag, one written over several lines too (its summary is no reply).
  const lines = text.split('\n')
  const outside = outsideFence(lines.map((l) => l.replace(/\r$/, '')))
  const card = cardLinesOf(lines)
  for (let i = 0; i < lines.length; i++) {
    if (!outside[i] || card[i]) continue
    let l = lines[i].replace(/`[^`]*`/g, ' ')
    if (l.includes('<walnut-')) continue
    l = l.replace(/<[A-Za-z/][^>]*>/g, ' ').replace(/"[^"]*"/g, ' ').replace(/\u201c[^\u201d]*\u201d/g, ' ').replace(/\u300c[^\u300d]*\u300d/g, ' ')
    han += (l.match(HAN) ?? []).length
    let t = l.replace(/[^ ]*[/:][^ ]*/g, ' ').replace(/[A-Za-z0-9_-]+[.][A-Za-z0-9]+/g, ' ')
    t = ` ${t} `
    for (let i = 0; i < 2; i++) t = t.replace(/[^A-Za-z][A-Z][A-Z]+s?[^A-Za-z]/g, ' ')
    latin += (t.match(/[A-Za-z][A-Za-z]+/g) ?? []).length
  }
  return { han, latin }
}

/** Rows of a transcript as the server's projection builds them (session-projection.ts). */
interface Row { role: string; text: string; kind?: string }

/**
 * The reply a finished turn ended on: its last row, when that is the assistant's text (not a tool
 * step, not thinking); null when the turn ended otherwise or a person's line is last. Never an
 * earlier turn's words. Pure.
 */
export function turnFinalReply(rows: readonly Row[] | undefined): string | null {
  const last = rows?.[rows.length - 1]
  return last && last.role === 'assistant' && !last.kind && last.text.trim() ? last.text : null
}
