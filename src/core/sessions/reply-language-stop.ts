/**
 * The turn-end reply-language rewrite: a chat reply mostly in another language than the user's Reply
 * language setting (under the send gate's share in his, 8 or more words) goes back to the session before the turn
 * ends, to be written again in his language. 2026-11-30, Walnut VP for the user, after at least four
 * all-English replies reached him in two days with the setting "Talk to the user in Chinese.": hold
 * it, and let him see nothing of the note (his 11-20 removal of a visible correction). So the note
 * carries HIDDEN_FROM_CHAT_MARK (lib/hidden-from-chat.ts), which every chat reader drops, and each
 * hold is one server log line ("reply language: turn sent back"), its only trace.
 *
 * The Stop hook counts the reply's words on the session's own host and sends only two numbers
 * (`reply_lang` "<han>:<latin>", providers/stop-unanswered-hook.ts REPLY_LANG_SCRIPT), never the
 * text; code blocks and inline code are left out. On a stop that follows a hold (stop_hook_active)
 * the hook asks this check alone (`again`), and a rewrite that still misses goes back once more, never
 * past STOP_MAX_HOLDS. Only while the `reply_language_gate`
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
import { HIDDEN_FROM_CHAT_MARK, SENT_BACK_FOR_LANGUAGE } from '../../lib/hidden-from-chat.js'
import type { Script } from '../../lib/reply-language.js'
import { replyWasShown } from '../../lib/reply-language-live.js'

export { STOP_MIN_WORDS, replyMissesScript, type ReplyCounts } from './reply-language-count.js'
import { replyMissesScript, STOP_MIN_WORDS, type ReplyCounts } from './reply-language-count.js'

/** The hook's `reply_lang` ("12:340"), or null when it is not one. */
export function replyCountsOf(raw: unknown): ReplyCounts | null {
  const m = typeof raw === 'string' ? /^(\d{1,7}):(\d{1,7})$/.exec(raw.trim()) : null
  return m ? { han: Number(m[1]), latin: Number(m[2]) } : null
}

/** The note for a reply the user has read part of: it stays in the chat, and what he could not read is said below it. */
export function replyLanguageKeptReason(rule: string): string {
  return `${HIDDEN_FROM_CHAT_MARK} The reply you just wrote stays in the user's chat, and much of it is in another language than his `
    + `Reply language setting names ("${rule}"). Write below it now, in that language, only what it said in the other one. Code, commands, `
    + 'paths and identifiers stay as they are, and so do words asked for in another language. Write no word about this note or the setting.'
}

/** The note the session gets; the user never sees it. `again`: its rewrite still missed. */
export function replyLanguageStopReason(rule: string, again = false): string {
  // 2026-11-30, real CLI runs: told only "say nothing about this note", a model whose prompt asked for
  // English kept its reply and explained why in a line that named the setting; told to "write nothing
  // more" then, it wrote nothing, the CLI asked for visible output, and it wrote the reply twice.
  // 2026-12-01: told to "write the same reply again", two sessions wrote the same English reply word
  // for word (one had thought "I must write this in Chinese"), so the note asks for a translation.
  // SENT_BACK_FOR_LANGUAGE is how every chat reader knows the reply before the note was sent back.
  const what = again
    ? `Your reply is still not ${SENT_BACK_FOR_LANGUAGE} `
    : `The reply you just wrote is not ${SENT_BACK_FOR_LANGUAGE} `
  return `${HIDDEN_FROM_CHAT_MARK} ${what}("${rule}"), and the user reads every line of it. `
    + 'Translate it into that language now and write the translation, whole: never the same words again. Code, commands, paths and '
    + 'identifiers stay as they are. Words asked for in another language (a draft for other people, an answer the user wants in English) '
    + 'stay as they are, with your own words around them in the user\'s language. Write no word about this note or the setting.'
}

/**
 * The language holds of each session's current turn: a reply held may be held once more when its
 * rewrite still misses (`again`, the hook's call on a stop that follows a hold), never a third time;
 * a reply first held by another check is judged on that stop too (its turn then ends after at most
 * three holds: that one and two of this check's).
 * 2026-12-01: two sessions, both held, wrote their English reply again word for word, and the hook
 * then asked nothing more (stop_hook_active). In memory: a restart forgets it, at worst one hold more.
 */
export const STOP_MAX_HOLDS = 2
const STREAK_MS = 15 * 60_000
const holds = new Map<string, { n: number; at: number }>()

function holdsSoFar(sid: string, now: number): number {
  const h = holds.get(sid)
  return h && now - h.at < STREAK_MS ? h.n : 0
}

/** How long the server reads a turn's reply for a Stop call without counts: the hook has five seconds for every check. */
export const TRANSCRIPT_READ_MS = 2_500

/**
 * The counts of the reply `sid`'s turn ended on, read from its transcript, for a Stop call that
 * brought none (a CLI started before the hook counted, reply-language-count.ts); null when the read
 * is slow or fails, or the turn did not end on a text reply.
 */
async function countsFromTranscript(sid: string): Promise<ReplyCounts | null> {
  const { turnEndTranscript } = await import('./turn-end-transcript.js')
  const { countReplyWords, turnFinalReply } = await import('./reply-language-count.js')
  let timer: ReturnType<typeof setTimeout> | undefined
  // The turn end's one shared read of the tail (turn-end-transcript.ts). The Stop check runs before
  // the turn end is noted: a build begun before now may hold the turn before, so it is never joined.
  // It reads the last row only (turnFinalReply), which any short read holds.
  const read = turnEndTranscript(sid, { notBefore: Date.now(), need: 'last' }).catch(() => null)
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), TRANSCRIPT_READ_MS); timer.unref?.() })
  const t = await Promise.race([read, late]).finally(() => clearTimeout(timer))
  const reply = turnFinalReply(t?.messages)
  return reply ? countReplyWords(reply) : null
}

/** Hook counts with a share of his script under this read the reply again: an older hook counted tags and quotes too. */
const RECOUNT_UNDER_SHARE = 0.5

/** The counts to judge: the hook's, or the transcript's when it brought none or an older hook's count may hide the miss. */
async function countsToJudge(sid: string, raw: unknown, script: Script): Promise<{ counts: ReplyCounts | null; read?: 'transcript' }> {
  if (raw === undefined) return { counts: await countsFromTranscript(sid), read: 'transcript' }
  const hook = replyCountsOf(raw)
  if (!hook || replyMissesScript(hook, script)) return { counts: hook }
  // 2026-12-01: a CLI started before the hook left out tags and quotes counted 38 Chinese characters,
  // a task title in a tag, beside 136 English words, and passed. A reply that only just passes is read
  // again on the server, by today's rules.
  const words = hook.han + hook.latin
  const own = script === 'han' ? hook.han : hook.latin
  if (words < STOP_MIN_WORDS || own / words >= RECOUNT_UNDER_SHARE) return { counts: hook }
  const read = await countsFromTranscript(sid)
  return read && replyMissesScript(read, script) ? { counts: read, read: 'transcript' } : { counts: hook }
}

/**
 * The Stop hook's reason for `callerSid`'s reply with these counts, or null to let the turn end.
 * `raw` absent: the counts are read from the transcript (an older hook). `again`: the call of a stop
 * that follows a hold, held while this turn's language holds are under STOP_MAX_HOLDS. `live`: the reply as
 * the live chat holds it; one that was drawn is `kept` (replyWasShown).
 */
export async function replyLanguageAtStop(callerSid: string | undefined, raw: unknown, opts: { again?: boolean; now?: number; live?: string } = {}): Promise<{ reason: string; kept?: true } | null> {
  const sid = (callerSid ?? '').trim()
  if (!sid || process.env.WALNUT_REPLY_LANGUAGE_GATE === '0') return null
  const now = opts.now ?? Date.now()
  try {
    const { readReplyLanguageGate } = await import('../reply-language-gate-setting.js')
    const gate = await readReplyLanguageGate()
    if (!gate.rule || !gate.script) return null
    const { resolveCaller } = await import('./session-send-core.js')
    const caller = await resolveCaller(sid).catch(() => null)
    if (caller?.kind !== 'session') return null
    // A stop that follows a hold (this check's or another's) is judged again, never past STOP_MAX_HOLDS language holds.
    const before = opts.again ? holdsSoFar(sid, now) : 0
    // Kept at the cap: a hook of the user's own may hold this turn again, and this check stays quiet till the next turn.
    if (before >= STOP_MAX_HOLDS) return null
    const { counts, read } = await countsToJudge(sid, raw, gate.script)
    const miss = !!counts && replyMissesScript(counts, gate.script)
    // Every first judgement of a turn, the denominator of the send-back rate (the wording trial of 2026-12-13 read it).
    if (counts && !opts.again) {
      log.session.info('reply language: turn judged', { taskId: caller.record.taskId ?? null, miss, han: counts.han, latin: counts.latin })
    }
    if (!miss || !counts) { holds.delete(sid); return null }
    for (const [k, h] of holds) if (now - h.at >= STREAK_MS) holds.delete(k)
    holds.set(sid, { n: before + 1, at: now })
    log.session.info('reply language: turn sent back to be written again', {
      sessionId: sid, taskId: caller.record.taskId ?? null, han: counts.han, latin: counts.latin, script: gate.script,
      ...(read ? { read } : {}), ...(opts.again ? { hold: before + 1 } : {}),
    })
    // Its beginning read in his language, so his chat drew it: it stays, and the rest is translated below it.
    if (opts.live && replyWasShown(opts.live, gate.script)) return { reason: replyLanguageKeptReason(gate.rule), kept: true }
    return { reason: replyLanguageStopReason(gate.rule, before > 0) }
  } catch (err) {
    log.session.warn('reply language: the turn-end check failed, the turn ends', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
    return null
  }
}
