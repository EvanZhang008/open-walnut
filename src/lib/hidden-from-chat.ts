/**
 * A line Walnut writes into a session for the model alone, which no chat draws: the web chat, the
 * Mac app and the phone read a session's history through the server's parse (core/history-parse.ts)
 * or the JSONL reader of a replica (core/sessions/transcript-from-jsonl.ts, through cliAddedOf in
 * lib/walnut-added.ts), and both drop a CLI-injected line that carries this mark.
 *
 * Its first use: the turn-end reply-language rewrite (core/sessions/reply-language-stop.ts). A reply
 * with no word of the user's language goes back to be written again, and the chat shows nothing of the
 * note that sent it back, since a visible correction is only noise to the reader.
 * Its trace is the server log, never the chat. Ratchet: tests/core/hidden-from-chat-readers.test.ts.
 */

/** The mark a model-only note opens with. */
export const HIDDEN_FROM_CHAT_MARK = '[Walnut note for you only: the user never sees it]'

/**
 * Whether a CLI-injected line's content (a string or its content blocks) is such a note: a Stop
 * hook's reason as Claude Code writes it ("Stop hook feedback:" and the reason) that opens with the
 * mark. Only that shape: a compaction summary or a skill's text that quotes the mark stays drawn.
 */
export function hiddenFromChat(content: unknown): boolean {
  return textsOf(content).some((t) => HIDDEN_LINE.test(t))
}

/** The texts of a line's content (a string or its text blocks). */
function textsOf(content: unknown): string[] {
  return typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.flatMap((b) => {
      const block = b as { type?: unknown; text?: unknown }
      return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []
    }) : []
}

/**
 * Words every note of the reply-language rewrite carries (core/sessions/reply-language-stop.ts): the
 * reply before such a note was sent back, and the user reads only the rewrite after it.
 */
export const SENT_BACK_FOR_LANGUAGE = "in the language the user's Reply language setting asks for"

/** Whether a CLI-injected line is a hidden note that sent the reply before it back for its language. */
export function sentBackForLanguage(content: unknown): boolean {
  return sentBackWith(content, SENT_BACK_FOR_LANGUAGE)
}

/**
 * Words every note of the threads reminder's hold carried (a check since removed; a transcript may
 * still hold one): the reply before such a note was words on no thread in
 * a turn the reminder alone started, so it is no reply in any chat; what follows it (the ack line, or
 * a thread's line) is the turn's end.
 */
export const SENT_BACK_FOR_THREADS = 'turn was started by Walnut\'s thread reminder'

/** Whether a CLI-injected line is a hidden note that sent the reply before it back for its threads. */
export function sentBackForThreads(content: unknown): boolean {
  return sentBackWith(content, SENT_BACK_FOR_THREADS)
}

/**
 * Words every note of the readback check's turn-end hold carried. That check (a program that scanned a reply for
 * claims) is retired; old transcripts hold its notes, so the readers below stay.
 * The reply before such a note told a cause, a number or a finished write with nothing read at its source. It
 * stays in the chat, and the session writes below it only what the read adds or corrects.
 * A reply that is drawn, taken out and then written again whole makes the reader go through nearly the same
 * answer twice, so a reply the user may have read is never taken back.
 */
export const KEPT_AFTER_READBACK = "stays in the chat after Walnut's readback check"

/**
 * The older words of that note, which asked for the reply again, whole. A session started with them keeps
 * its hook until its CLI starts again, and old transcripts hold them. A reply so held is out of the chat only
 * when the note was written before READBACK_KEPT_SINCE (so no open chat changes under its reader); after it the
 * reply stays, as every other.
 */
export const SENT_BACK_FOR_READBACK = "was held by Walnut's readback check"
export const READBACK_KEPT_SINCE = Date.parse('2026-12-23T08:00:00Z')

/** Whether a CLI-injected line is a hidden note of the readback check, the old words or the new. */
export function heldForReadback(content: unknown): boolean {
  return sentBackWith(content, KEPT_AFTER_READBACK) || sentBackWith(content, SENT_BACK_FOR_READBACK)
}

/** Whether it is one that asked for the whole reply again (the old words): a card takes the rewrite alone. */
export function asksWholeAgain(content: unknown): boolean {
  return sentBackWith(content, SENT_BACK_FOR_READBACK)
}

/**
 * Whether a CLI-injected line is a Stop hook's note, hidden or not: the session's turn went on after a reply it had
 * ended on. That reply is an answer the person may have read, so what follows is drawn as a turn of its own
 * below it (`afterStop`, history-parse.ts), and the reply never folds into its steps.
 */
export function stopHookNote(content: unknown): boolean {
  return textsOf(content).some((t) => /^\s*Stop hook feedback:/.test(t))
}

/**
 * What a readback hold was for: its note's first clause, before any word of the reply ("Your reply gives a cause",
 * "one more update before the looking is done"): a label for the server's log, by which a hold of one kind is found there.
 * Empty when the line is no readback note.
 */
export function readbackHoldKind(content: unknown): string {
  if (!heldForReadback(content)) return ''
  const text = typeof content === 'string' ? content : JSON.stringify(content)
  const at = text.indexOf(READBACK_REASON_START)
  if (at < 0) return ''
  return text.slice(at + READBACK_REASON_START.length).split(/[("\\.,:]/u)[0]!.trim().slice(0, 60)
}

/** What every reason of the readback check opens with, after its note. */
const READBACK_REASON_START = 'Walnut readback: '

/**
 * Words every note of the thread list's hold carried (a retired experiment that sent a reply holding the
 * agent's own list of thread ids and states back once): the reply before such a note, in a transcript
 * written then, is still dropped, and the user reads only the rewrite after it. No note says it now.
 */
export const SENT_BACK_FOR_THREAD_LIST = 'was sent back for its own list of threads'

/** Whether a CLI-injected line is a hidden note that sent the reply before it back for its thread list. */
export function sentBackForThreadList(content: unknown): boolean {
  return sentBackWith(content, SENT_BACK_FOR_THREAD_LIST)
}

/**
 * Whether a CLI-injected line, written at `at` (its ISO time), is a hidden note that took the reply before it out
 * of every chat: for its language, for its threads, for its own thread list, or, before READBACK_KEPT_SINCE, for a
 * claim nothing read backs. The one question every chat reader asks (history-parse.ts, transcript-from-jsonl.ts,
 * history-window-sent-back.ts).
 */
export function sentBackReply(content: unknown, at: unknown): boolean {
  return sentBackKind(content, at) !== null
}

/**
 * Why a hidden note took the reply before it out of every chat, by the words each kind's note carries. A
 * chat that draws hidden parts names the kind on the sent-back reply's fold, since one label for all kinds
 * would give a wrong reason for most of them. A new kind of
 * note that takes a reply back joins here (never for a reply the person has read: sessions/reply-sent-back.ts); tests/core/hidden-from-chat-kinds.test.ts fails
 * on a SENT_BACK_FOR_ export missing from this table, and the chat's words for each kind are a Record
 * over this type (web/src/components/sessions/hidden-line-words.ts).
 */
export const SENT_BACK_WORDS = {
  language: SENT_BACK_FOR_LANGUAGE,
  threads: SENT_BACK_FOR_THREADS,
  thread_list: SENT_BACK_FOR_THREAD_LIST,
  readback: SENT_BACK_FOR_READBACK,
} as const

export type SentBackKind = keyof typeof SENT_BACK_WORDS

/** The kind of hidden note a CLI-injected line of `at` is that sent the reply before it back, or null. */
export function sentBackKind(content: unknown, at: unknown): SentBackKind | null {
  for (const kind of Object.keys(SENT_BACK_WORDS) as SentBackKind[]) {
    if (!sentBackWith(content, SENT_BACK_WORDS[kind])) continue
    if (kind === 'readback' && typeof at === 'string' && Date.parse(at) >= READBACK_KEPT_SINCE) return null
    return kind
  }
  return null
}

/** Whether a CLI-injected line is a hidden note that carries `words`. */
function sentBackWith(content: unknown, words: string): boolean {
  if (!hiddenFromChat(content)) return false
  const text = typeof content === 'string' ? content : JSON.stringify(content)
  return text.includes(words)
}

const HIDDEN_LINE = new RegExp(`^\\s*Stop hook feedback:\\s*(?:-\\s*)?${HIDDEN_FROM_CHAT_MARK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
