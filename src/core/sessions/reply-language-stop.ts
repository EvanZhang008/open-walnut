/**
 * The turn-end reply-language rewrite: a chat reply mostly in another language than the user's Reply
 * language setting (under the send gate's share in his, 15 or more words) goes back to the session before the turn
 * ends, to be written again in his language. 2026-11-30, Walnut VP for the user, after at least four
 * all-English replies reached him in two days with the setting "Talk to the user in Chinese.": hold
 * it, and let him see nothing of the note (his 11-20 removal of a visible correction). So the note
 * carries HIDDEN_FROM_CHAT_MARK (lib/hidden-from-chat.ts), which every chat reader drops, and each
 * hold is one server log line ("reply language: turn sent back"), its only trace.
 *
 * The Stop hook counts the reply's words on the session's own host and sends only two numbers
 * (`reply_lang` "<han>:<latin>", providers/stop-unanswered-hook.ts REPLY_LANG_SCRIPT), never the
 * text; code blocks and inline code are left out. The hook asks at most once a turn
 * (stop_hook_active), so a rewrite is never sent back again. Only while the `reply_language_gate`
 * experiment is on and the setting names Chinese or a Latin-script language.
 *
 * When another Stop check holds the same turn, its note rides the same line and is hidden with it:
 * the session still reads every note, the user sees none of them for that turn. When a hook of the
 * user's own holds the same turn and the CLI writes its reason ahead of ours, the line no longer
 * opens with the mark and is drawn: it fails toward showing, never hiding.
 * WALNUT_REPLY_LANGUAGE_GATE=0 in the server's environment turns it off (the hook's own count is
 * read on the server).
 */
import { log } from '../../logging/index.js'
import { HIDDEN_FROM_CHAT_MARK } from '../../lib/hidden-from-chat.js'
import { GATE_MIN_SHARE, type Script } from '../../lib/reply-language.js'

/** Fewer words than this in the other script pass: a short line, a command, a name. */
export const STOP_MIN_WORDS = 15

export interface ReplyCounts { han: number; latin: number }

/** The hook's `reply_lang` ("12:340"), or null when it is not one. */
export function replyCountsOf(raw: unknown): ReplyCounts | null {
  const m = typeof raw === 'string' ? /^(\d{1,7}):(\d{1,7})$/.exec(raw.trim()) : null
  return m ? { han: Number(m[1]), latin: Number(m[2]) } : null
}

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

/** The note the session gets; the user never sees it. */
export function replyLanguageStopReason(rule: string): string {
  // 2026-11-30, real CLI runs: told only "say nothing about this note", a model whose prompt asked for
  // English kept its reply and explained why in a line that named the setting; told to "write nothing
  // more" then, it wrote nothing, the CLI asked for visible output, and it wrote the reply twice.
  return `${HIDDEN_FROM_CHAT_MARK} The reply you just wrote is not in the language the user's Reply language setting asks for `
    + `("${rule}"), and the user reads every line of it. Write the same reply again now, whole, in that language: code, commands, paths and `
    + 'identifiers stay as they are. Words asked for in another language (a draft for other people, an answer the user wants in English) '
    + 'stay as they are, with your own words around them in the user\'s language. Write no word about this note or the setting.'
}

/** How long the server reads a turn's reply for a Stop call without counts: the hook has five seconds for every check. */
export const TRANSCRIPT_READ_MS = 2_500

/**
 * The counts of the reply `sid`'s turn ended on, read from its transcript, for a Stop call that
 * brought none (a CLI started before the hook counted, reply-language-count.ts); null when the read
 * is slow or fails, or the turn did not end on a text reply.
 */
async function countsFromTranscript(sid: string): Promise<ReplyCounts | null> {
  const { buildSessionTranscript } = await import('../session-projection.js')
  const { countReplyWords, turnFinalReply } = await import('./reply-language-count.js')
  let timer: ReturnType<typeof setTimeout> | undefined
  const read = buildSessionTranscript(sid).catch(() => null)
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), TRANSCRIPT_READ_MS); timer.unref?.() })
  const t = await Promise.race([read, late]).finally(() => clearTimeout(timer))
  const reply = turnFinalReply(t?.messages)
  return reply ? countReplyWords(reply) : null
}

/**
 * The Stop hook's reason for `callerSid`'s reply with these counts, or null to let the turn end.
 * `raw` absent: the counts are read from the transcript (an older hook).
 */
export async function replyLanguageAtStop(callerSid: string | undefined, raw: unknown): Promise<{ reason: string } | null> {
  const sid = (callerSid ?? '').trim()
  if (!sid || process.env.WALNUT_REPLY_LANGUAGE_GATE === '0') return null
  try {
    const { readReplyLanguageGate } = await import('../reply-language-gate-setting.js')
    const gate = await readReplyLanguageGate()
    if (!gate.rule || !gate.script) return null
    const { resolveCaller } = await import('./session-send-core.js')
    const caller = await resolveCaller(sid).catch(() => null)
    if (caller?.kind !== 'session') return null
    const counts = raw === undefined ? await countsFromTranscript(sid) : replyCountsOf(raw)
    if (!counts || !replyMissesScript(counts, gate.script)) return null
    log.session.info('reply language: turn sent back to be written again', {
      sessionId: sid, taskId: caller.record.taskId ?? null, han: counts.han, latin: counts.latin, script: gate.script,
      ...(raw === undefined ? { read: 'transcript' } : {}),
    })
    return { reason: replyLanguageStopReason(gate.rule) }
  } catch (err) {
    log.session.warn('reply language: the turn-end check failed, the turn ends', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
    return null
  }
}
