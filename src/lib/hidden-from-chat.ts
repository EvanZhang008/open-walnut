/**
 * A line Walnut writes into a session for the model alone, which no chat draws: the web chat, the
 * Mac app and the phone read a session's history through the server's parse (core/history-parse.ts)
 * or the JSONL reader of a replica (core/sessions/transcript-from-jsonl.ts, through cliAddedOf in
 * lib/walnut-added.ts), and both drop a CLI-injected line that carries this mark.
 *
 * Its first user: the turn-end reply-language rewrite (core/sessions/reply-language-stop.ts). Walnut
 * VP for the user, 2026-11-30: a reply with no word of his language goes back to be written again,
 * and he sees nothing of the note that sent it back (11-20 he had a visible correction removed).
 * Its trace is the server log, never his chat. Ratchet: tests/core/hidden-from-chat-readers.test.ts.
 */

/** The mark a model-only note opens with. */
export const HIDDEN_FROM_CHAT_MARK = '[Walnut note for you only: the user never sees it]'

/**
 * Whether a CLI-injected line's content (a string or its content blocks) is such a note: a Stop
 * hook's reason as Claude Code writes it ("Stop hook feedback:" and the reason) that opens with the
 * mark. Only that shape: a compaction summary or a skill's text that quotes the mark stays drawn.
 */
export function hiddenFromChat(content: unknown): boolean {
  const texts = typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.flatMap((b) => {
      const block = b as { type?: unknown; text?: unknown }
      return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []
    }) : []
  return texts.some((t) => HIDDEN_LINE.test(t))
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
 * Words every note of the readback check's turn-end hold carries (providers/readback-guard-hook.ts, HELDNOTE):
 * the reply before such a note told a cause, a number or a finished write with nothing read at its source,
 * and it is written again, whole, after the read. Walnut VP for the user, 2026-12-14: the held draft stayed
 * in his chat, so he read the unchecked reply and then the rewrite (38 times in one night over 12 tasks).
 * The live chat drops it when the note comes down the session's stream (providers/claude-code-session.ts).
 */
export const SENT_BACK_FOR_READBACK = "was held by Walnut's readback check"

/** Whether a CLI-injected line is a hidden note of the readback check that sent the reply before it back. */
export function sentBackForReadback(content: unknown): boolean {
  return sentBackWith(content, SENT_BACK_FOR_READBACK)
}

/**
 * What a readback hold was for: its note's first clause, before any word of the reply ("Your reply gives a cause",
 * "one more update before the looking is done"): a label for the server's log, by which a hold of one kind is found there.
 * Empty when the line is no readback note.
 */
export function readbackHoldKind(content: unknown): string {
  if (!sentBackForReadback(content)) return ''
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
 * Whether a CLI-injected line is a hidden note that took the reply before it out of every chat: for
 * its language, for its threads, for its own thread list, or for a claim nothing read backs. The one question
 * every chat reader asks (history-parse.ts, transcript-from-jsonl.ts, history-window-sent-back.ts).
 */
export function sentBackReply(content: unknown): boolean {
  return sentBackKind(content) !== null
}

/**
 * Why a hidden note took the reply before it out of every chat, by the words each kind's note carries. A
 * chat that draws hidden parts names the kind on the sent-back reply's fold (2026-12-16, the user asked
 * "what is this" about a reply the readback check held, labelled "not in your language"). A new kind of
 * note joins here, or no chat drops the reply it holds; tests/core/hidden-from-chat-kinds.test.ts fails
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

/** The kind of hidden note a CLI-injected line is that sent the reply before it back, or null. */
export function sentBackKind(content: unknown): SentBackKind | null {
  for (const kind of Object.keys(SENT_BACK_WORDS) as SentBackKind[]) {
    if (sentBackWith(content, SENT_BACK_WORDS[kind])) return kind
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
