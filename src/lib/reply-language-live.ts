/**
 * A reply held back while it streams, until it reads in the user's language. The turn-end
 * reply-language check (core/sessions/reply-language-stop.ts) sends a reply mostly in another
 * language back to be written again, but the reply streamed while it was written: every live view
 * that cannot take back what it showed (the phone's streams, the quick box, the old chat relay, a
 * voice conversation that says it aloud) showed or said it first. 2026-12-02, Walnut's lead agent for the user: on
 * every channel he reads or hears, he gets nothing of a held reply.
 *
 * So these views hold the words of a reply until they surely read in his language (liveReplyVerdict:
 * a Chinese reply waits for its first sentence), and let them go:
 *   - as soon as the reply reads in his language;
 *   - when the reply turned out to be no final reply (a tool call follows it: the check judges
 *     only the words a turn ends on), or another message follows a reply that was not judged
 *     missing;
 *   - when the turn ends without a send-back (a short reply, a held turn past its cap).
 * A reply the check sent back (`session:reply-sent-back`, or a missing reply another message
 * follows with no tool between) is dropped, and a late word of it stays out. With no script (the `reply_language_gate` experiment off, or a setting that names no script
 * the check reads), nothing is held. Pure: one per stream, fed in the stream's order; shared by the
 * server and the web.
 */
import { countReplyWords, replyMissesScript, STOP_MIN_WORDS } from '../core/sessions/reply-language-count.js'
import type { Script } from './reply-language.js'

export type LiveVerdict = 'wait' | 'show' | 'hold'

/**
 * A reply shows once its words are this many and at least half in the user's script, or this
 * many more (SURE_WORDS) in his script by the check's own share: a reply that opens with a few
 * words in his language and goes on in another must not show its opening (2026-12-02 review: "I
 * looked at it" in Chinese, then hundreds of English words, was shown and said before it was held).
 */
const SHOW_MIN_WORDS = 24
const SHOW_SHARE = 0.5
/** A reply full of terms in another language (paths, names, a quoted answer) shows past this many words at this share. */
const MIXED_MIN_WORDS = 40
const MIXED_SHARE = 0.3
const SURE_WORDS = 80

/** How the words of a reply so far read for `script`: not judged yet, in his language, or not. */
export function liveReplyVerdict(text: string, script: Script | null | undefined): LiveVerdict {
  if (!script) return 'show'
  const c = countReplyWords(text)
  const words = c.han + c.latin
  if (words < STOP_MIN_WORDS) return 'wait'
  if (replyMissesScript(c, script)) return 'hold'
  const own = script === 'han' ? c.han : script === 'latin' ? c.latin : 0
  const share = own / words
  if (words >= SURE_WORDS || (words >= SHOW_MIN_WORDS && share >= SHOW_SHARE) || (words >= MIXED_MIN_WORDS && share >= MIXED_SHARE)) return 'show'
  return 'wait'
}

/** A reply is judged again once it grew this much (a long reply is not counted on every word). */
export function judgeAgainAt(judgedLen: number): number {
  return judgedLen + Math.max(48, Math.floor(judgedLen / 10))
}
/** Sent-back message ids remembered per stream: a turn holds a reply at most twice. */
const MAX_SENT_BACK = 32

interface Current { id: string | undefined; text: string; pending: string; judgedLen: number; verdict: LiveVerdict }

export class LiveReplyHold {
  private cur: Current | null = null
  private readonly sent: string[] = []

  /** Whether `id` is a reply the check sent back. */
  isSentBack(id: string | undefined): boolean {
    return !!id && this.sent.includes(id)
  }

  /**
   * Another message `id` begins: the words held of the one before, to show now, or '' when they
   * are dropped. A reply that does not read in his language followed by another message with no
   * tool between was the turn's last words, held by the Stop check (a turn goes on after a final
   * reply only so): it is dropped even when no `session:reply-sent-back` reached this view (a
   * companion's stream of a host's session, a hold that came before the reply's words).
   */
  switchTo(id: string | undefined): string {
    const c = this.cur
    if (!c || c.id === id) return ''
    if (c.verdict === 'hold' && c.pending) {
      if (c.id) this.remember(c.id)
      this.cur = null
      return ''
    }
    this.cur = null
    return c.pending
  }

  /**
   * A main-lane text increment of message `id`: the words to show now (earlier held words included,
   * a reply before this one first), '' while it is held.
   */
  text(id: string | undefined, delta: string, script: Script | null | undefined): string {
    if (!delta || this.isSentBack(id)) return ''
    let out = this.switchTo(id)
    if (!this.cur) this.cur = { id, text: '', pending: '', judgedLen: 0, verdict: 'wait' }
    const c = this.cur
    c.text += delta
    c.pending += delta
    if (c.verdict === 'wait' || c.text.length >= judgeAgainAt(c.judgedLen)) {
      c.verdict = liveReplyVerdict(c.text, script)
      c.judgedLen = c.text.length
    }
    if (c.verdict !== 'show') return out
    out += c.pending
    c.pending = ''
    return out
  }

  /**
   * A view that opens part way through reply `id` (a phone attaching mid-turn): `text` is the reply
   * so far as the server's buffer holds it. Returns the part of it the view may draw now; the rest
   * is held by this stream as if it had streamed here.
   */
  adopt(id: string | undefined, text: string, script: Script | null | undefined): string {
    if (this.isSentBack(id)) return ''
    const c = this.cur
    if (c && c.id === id) {
      if (!c.pending) return text
      return text.endsWith(c.pending) ? text.slice(0, text.length - c.pending.length) : ''
    }
    const verdict = liveReplyVerdict(text, script)
    if (c?.pending) return verdict === 'show' ? text : ''
    this.cur = { id, text, pending: verdict === 'show' ? '' : text, judgedLen: text.length, verdict }
    return verdict === 'show' ? text : ''
  }

  /** The reply is no final reply, or the turn ended without a send-back: its held words, to show now. */
  flush(): string {
    const c = this.cur
    if (!c) return ''
    const out = c.pending
    c.pending = ''
    return out
  }

  /** A new turn: the words still held are shown first (returned), and the next reply starts afresh. */
  next(): string {
    const out = this.flush()
    this.cur = null
    return out
  }

  /**
   * The check sent these replies back: their held words are dropped, a late word of them stays out.
   * With no id named (the server's buffer did not know the reply) or none on this stream's words,
   * the reply held now is the one the check judged: the last words of the turn.
   */
  sentBack(ids: readonly unknown[]): void {
    const named = ids.filter((id): id is string => typeof id === 'string' && !!id)
    const cur = this.cur
    if (cur && cur.pending && cur.id && named.length === 0) named.push(cur.id)
    for (const id of named) this.remember(id)
    // Words with no message id: the rewrite that follows is judged as a reply of its own.
    if (cur && cur.id === undefined) this.cur = null
    else if (cur && named.includes(cur.id!)) cur.pending = ''
  }

  private remember(id: string): void {
    if (this.sent.includes(id)) return
    this.sent.push(id)
    if (this.sent.length > MAX_SENT_BACK) this.sent.shift()
  }

  /** The message whose words are judged now. */
  get currentId(): string | undefined {
    return this.cur?.id
  }

  /** Whether words are held now. */
  get holding(): boolean {
    return !!this.cur?.pending
  }
}
