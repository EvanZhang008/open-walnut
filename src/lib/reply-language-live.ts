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
 *   - when the reply turned out to be no final reply (a tool call follows it, said as soon as the
 *     model begins to write the call, `session:tool-starting`: the check judges only the words a
 *     turn ends on), or another message follows a reply that was not judged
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

/** How far apart the lengths are at which replyWasShown reads a reply's beginning. */
const SHOWN_STEP = 8
const SHOWN_CLOSE = 2_000

/**
 * Whether a live view drew this reply while it was written: it read in his language at some length, though the
 * whole of it may not (a beginning in his language, then pages in another). A reply he has read is never taken
 * out of the chat (sessions/reply-sent-back.ts), and a view that drew one keeps drawing it. Pure.
 */
export function replyWasShown(text: string, script: Script | null | undefined): boolean {
  if (liveReplyVerdict(text, script) === 'show') return true
  for (let n = SHOWN_STEP; n < text.length; n = n < SHOWN_CLOSE ? n + SHOWN_STEP : judgeAgainAt(n)) {
    if (liveReplyVerdict(text.slice(0, n), script) === 'show') return true
  }
  return false
}

/**
 * A progress line (words a tool call follows) this many words long, none of them in the user's
 * script, is held too: the turn-end check never judges it, so no rewrite follows. 2026-12-02, Walnut's
 * lead agent for the user: 97 English progress lines in one night ("Review found 1 high and 4 medium
 * issues. Fixing them now."), and his Reply language setting names the progress lines too.
 */
export const STEP_MIN_WORDS = 3

/** Lines judged, by script and words: a view judges a turn's earlier lines again on every increment. */
const judged = new Map<string, boolean>()
const JUDGED_MAX = 2_000

/** Whether the words before a tool call read in another language than `script` (held, never shown). */
export function stepMissesScript(text: string, script: Script | null | undefined): boolean {
  if (!script) return false
  const key = `${script}\u0000${text}`
  const seen = judged.get(key)
  if (seen !== undefined) return seen
  const miss = judgeStep(text, script)
  if (text.length <= 4_000) {
    judged.set(key, miss)
    while (judged.size > JUDGED_MAX) judged.delete(judged.keys().next().value as string)
  }
  return miss
}

function judgeStep(text: string, script: Script): boolean {
  const c = countReplyWords(text)
  const words = c.han + c.latin
  if (words < STEP_MIN_WORDS) return false
  const own = script === 'han' ? c.han : script === 'latin' ? c.latin : words
  return own === 0 || replyMissesScript(c, script)
}

/** A stream block as the server's buffer and the web's reducer keep them. */
interface StepBlock { type: string; content?: string; parentToolUseId?: string }
/** Blocks that say nothing about the words before them (a line the person sent mid-turn included). */
const PASS_OVER_STEP = new Set(['thinking', 'system', 'user_line'])

/**
 * The main-lane text blocks of `blocks` that are progress lines in another language: a tool call
 * (or its permission ask) follows them, and stepMissesScript says so. A view that draws a stream's
 * blocks leaves them out.
 */
export function offLanguageStepIndices(blocks: readonly StepBlock[], script: Script | null | undefined): number[] {
  const out: number[] = []
  if (!script) return out
  let after: string | null = null
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!
    if (b.parentToolUseId || PASS_OVER_STEP.has(b.type)) continue
    if (b.type === 'text' && (after === 'tool_call' || after === 'permission') && typeof b.content === 'string' && stepMissesScript(b.content, script)) out.unshift(i)
    after = b.type
  }
  return out
}

/**
 * Transcript rows (core/session-projection.ts: a message's thinking row, its text row, then its tool
 * rows) without the progress lines in another language: an assistant text row a tool row follows.
 * With `translate`, a line it has a translation of shows that instead (core/sessions/step-translate.ts).
 * The same array when none is.
 */
export function withoutOffLanguageStepRows<T extends { role: string; text: string; kind?: string }>(rows: T[], script: Script | null | undefined, translate?: (text: string) => string | undefined): T[] {
  const drop = stepRowIndices(rows, script)
  if (!drop.size) return rows
  const out: T[] = []
  rows.forEach((r, i) => {
    if (!drop.has(i)) { out.push(r); return }
    const zh = translate?.(r.text)
    if (zh) out.push({ ...r, text: zh })
  })
  return out
}

/** The progress lines in another language among transcript rows (as withoutOffLanguageStepRows finds them): to translate. */
export function offLanguageStepTexts(rows: ReadonlyArray<{ role: string; text: string; kind?: string }>, script: Script | null | undefined): string[] {
  return [...stepRowIndices(rows, script)].map((i) => rows[i]!.text)
}

function stepRowIndices(rows: ReadonlyArray<{ role: string; text: string; kind?: string; afterStop?: boolean }>, script: Script | null | undefined): Set<number> {
  const out = new Set<number>()
  if (!script) return out
  let after: string | undefined
  // The row below opens on a Stop hook's note: this one is a reply the turn had ended on, no step.
  let stopped = false
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!
    const wentOn = r.afterStop === true
    if (r.kind === 'thinking') { stopped ||= wentOn; continue }
    if (r.role === 'assistant' && !r.kind && after === 'tool' && !stopped && stepMissesScript(r.text, script)) out.add(i)
    after = r.role === 'assistant' ? r.kind ?? 'text' : r.role
    stopped = wentOn
  }
  return out
}

/** A reply is judged again once it grew this much (a long reply is not counted on every word). */
export function judgeAgainAt(judgedLen: number): number {
  return judgedLen + Math.max(48, Math.floor(judgedLen / 10))
}

/** Sent-back message ids remembered per stream: a turn holds a reply at most twice. */
const MAX_SENT_BACK = 32

/** The reply judged now: its words, those held, and its last verdict. */
interface Current { id: string | undefined; text: string; pending: string; judgedLen: number; verdict: LiveVerdict }

export class LiveReplyHold {
  private cur: Current | null = null
  private readonly sent: string[] = []
  /** A reply the turn went on past stands above: the next words begin a paragraph of their own. */
  private apart = false

  /**
   * The turn went on past the reply `id` (`session:reply-held`), which stays: its held words, to show now. A view
   * that draws one run of text (the phone) gets the words that follow set apart from it.
   */
  stays(id: string | undefined): string {
    if (this.isSentBack(id) || (this.cur?.id && id && this.cur.id !== id)) return ''
    const out = this.next()
    this.apart = true
    return out
  }

  private setApart(out: string): string {
    if (!out || !this.apart) return out
    this.apart = false
    return `\n\n${out}`
  }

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
    // Once a word of it was shown it stays shown: nothing takes it back (replyWasShown).
    if (c.verdict !== 'show' && (c.verdict === 'wait' || c.text.length >= judgeAgainAt(c.judgedLen))) {
      c.verdict = liveReplyVerdict(c.text, script)
      c.judgedLen = c.text.length
    }
    if (c.verdict !== 'show') return this.setApart(out)
    out += c.pending
    c.pending = ''
    return this.setApart(out)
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
      const whole = !c.pending || text.endsWith(c.pending)
      // Words this stream missed (no phone listened while they came) are the reply's too: a reply
      // sent back later names all of it (shownOfSentBack).
      if (whole && text.length > c.text.length) c.text = text
      return whole ? text.slice(0, text.length - c.pending.length) : ''
    }
    const verdict = liveReplyVerdict(text, script)
    if (c?.pending) return verdict === 'show' ? text : ''
    const shown = verdict === 'show' ? text : ''
    this.cur = { id, text, pending: text.slice(shown.length), judgedLen: text.length, verdict }
    return shown
  }

  /**
   * A tool call follows the words held now: they were a progress line, no final reply. Shown now,
   * unless none of them showed yet and they read in another language (stepMissesScript): then they
   * are dropped, and a late word of that message stays out. Words with no message id: the words
   * after the tool are judged as a message of their own (2026-12-02 review: a Chinese reply with no
   * id after a dropped line was taken for that line and dropped too).
   */
  toolStarts(script: Script | null | undefined): string {
    const c = this.cur
    if (c && c.pending && c.pending === c.text && stepMissesScript(c.text, script)) {
      if (c.id) this.remember(c.id)
      this.cur = null
      this.droppedStep = c.text
      this.apart = false
      return ''
    }
    const out = this.flush()
    // The tool stands between the two.
    this.apart = false
    return out
  }

  /**
   * `toolStarts` for a view that draws the turn as one run of text and reads it aloud (the phone): the words
   * before the tool are closed with a blank line. A reader takes a last sentence for whole only once something
   * follows it, so without this a first sentence stayed unsaid until the tool was over, a minute later at times.
   */
  stepEnds(script: Script | null | undefined): string {
    const out = this.toolStarts(script)
    const c = this.cur
    // Words the check sent back never went out, so nothing is there to close.
    if (!c || !c.text.trim() || c.text.endsWith('\n') || this.isSentBack(c.id)) return out
    c.text += '\n\n'
    return `${out}\n\n`
  }

  private droppedStep: string | undefined

  /** The progress line the last toolStarts dropped, once (a view may show it translated). */
  takeDropped(): string | undefined {
    const t = this.droppedStep
    this.droppedStep = undefined
    return t
  }

  /** The turn ended without a send-back: the held words, to show now. */
  flush(): string {
    const c = this.cur
    if (!c) return ''
    const out = c.pending
    c.pending = ''
    return this.setApart(out)
  }

  /** A new turn: the words still held are shown first (returned), and the next reply starts afresh. */
  next(): string {
    const out = this.flush()
    this.cur = null
    this.apart = false
    return out
  }

  /**
   * The words of the reply judged now that this view already showed, when `ids` name it and it was not
   * sent back before: what a view that drew them takes out again (the phone's `reply-sent-back` frame).
   * Read before `sentBack`, which remembers the reply, so a second word of the same hold gives ''.
   * Words with no message id are the turn's last, the reply the check judged (as `sentBack` reads them).
   */
  shownOfSentBack(ids: readonly unknown[]): string {
    const c = this.cur
    if (!c || this.isSentBack(c.id) || (c.id && !ids.includes(c.id))) return ''
    return c.text.slice(0, c.text.length - c.pending.length)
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
