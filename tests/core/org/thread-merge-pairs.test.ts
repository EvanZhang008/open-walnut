/**
 * The class guard of src/core/org/thread-merge-carry.ts: every generated pair of cards (both states,
 * a first post or not, a summary or not, read or not, which is newer, short or long words, who merges)
 * is merged, and after it the kept card still holds every word, an unread result stays the summary,
 * a hidden card's words never go above a result he can see, the kept card's read state is the
 * merge's to keep, a moving unread result on top is in his sight, and words he has not read are never
 * cut (a merge he did not make is refused instead). Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mergeThreads, type MergeOptions, type OrgThread, type ThreadState, type ThreadWriter } from '../../../src/core/org/threads-model.js'
import { cardSummaryOf, setMergeLossless } from '../../../src/core/org/thread-one-matter.js'
import { exchangesOf, summaryUnread } from '../../../src/core/org/thread-view.js'
import { descriptionOf, earlierNoteOf } from '../../../src/core/org/thread-reply-view.js'

const T0 = Date.parse('2026-11-01T00:00:00Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'node-garden'
const BY = `task:${NODE}` as const
const flat = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
const LONG = (tag: string, n: number) => `${tag}: ${'The hedge clippings went to the compost bin by the shed. '.repeat(Math.ceil(n / 55))}`.slice(0, n).trim()

afterEach(() => { setMergeLossless(false) })

type Side = { state: ThreadState; opener: boolean; summary: boolean; read: boolean; size: number }
// `waiting` is no stored state (a status line's waiting is stored pending): a raw one must still read as progress.
const STATES: ThreadState[] = ['answered', 'needs', 'working', 'pending', 'waiting' as ThreadState]
const bools = [false, true]
/** Short words, and long ones that do not fit on one card together (1900 moving, 900 kept). */
const SIZES = [['short', 0, 0], ['long', 1900, 900]] as const

/** A card of the pair; `word` the minute of its newest word, `read` his read of it 3 minutes later. */
function cardOf(id: string, s: Side, word: number): OrgThread {
  const words = (what: string) => (s.size ? LONG(`${what} of ${id}`, s.size) : `${what} of ${id}: the hedge was trimmed on the north side.`)
  const t: OrgThread = { id, title: `Card ${id}`, titled: true, state: s.state, createdAt: at(0), updatedAt: at(word), by: BY, messages: [] } as OrgThread
  if (s.opener) t.opener = { text: words('First post'), at: at(s.summary ? word - 5 : word), from: 'task', by: BY }
  else t.messages = [{ id: `tm-${id.slice(3)}0001`, at: at(1), text: `Is the hedge of ${id} trimmed?`, via: 'chat', answer: { text: `Answer on ${id}: yes, on the north side.`, at: at(2) } }] as OrgThread['messages']
  if (s.summary) Object.assign(t, { reply: words('Summary'), replyAt: at(word), reply_by: BY })
  if (s.read) Object.assign(t, { reactedAt: at(word + 3), ackedAt: at(word + 3) })
  return t
}

const hidden = (t: OrgThread) => t.state !== 'answered' && t.state !== 'needs'
const openerUnread = (t: OrgThread) => !!t.opener && !exchangesOf(t).find((e) => e.opener)?.known
/** The moving card's own words: its summary, else its first post. */
const wordOf = (t: OrgThread) => (t.reply ? cardSummaryOf(t) : t.opener?.text ?? '')
const unreadWords = (t: OrgThread) => (t.reply ? summaryUnread(t) : openerUnread(t))
const unreadResult = (t: OrgThread) => !hidden(t) && unreadWords(t)
const faceOf = (t: OrgThread) => flat([t.reply, descriptionOf(t), earlierNoteOf(t), t.opener?.text, ...t.messages.map((m) => m.answer?.text)].filter(Boolean).join('\n'))
/**
 * The words are on the card's face whole, or (`mayCut`: he read them, or the merge is his own) they
 * fell in the note's cut tail: the summary ends with the cut mark, and what it keeps of them is their head.
 */
function onFace(t: OrgThread, words: string, mayCut: boolean): boolean {
  const w = flat(words)
  if (faceOf(t).includes(w)) return true
  const reply = flat(t.reply)
  if (!mayCut || !reply.endsWith('\u2026')) return false
  const from = reply.lastIndexOf(w.slice(0, 40))
  if (from < 0) return true
  return w.startsWith(reply.slice(from).replace(/\u2026$/, '').trimEnd())
}

describe('every generated pair: the kept card keeps every word, and an unread result stays the summary', () => {
  const mergers: Array<[string, ThreadWriter, MergeOptions, boolean]> = [
    ['carry asked', 'agent', { carry: true }, false],
    ['node, switch off', BY, {}, false],
    ['node, switch on', BY, {}, true],
    ['his own', 'human', {}, true],
  ]
  it('holds for every state, first post, summary, read state, order, size and merger', () => {
    let checked = 0
    let refused = 0
    for (const fs of STATES.filter((s) => s !== 'needs')) for (const is of STATES)
      for (const fo of bools) for (const io of bools) for (const fsum of bools) for (const isum of bools)
        for (const fr of bools) for (const ir of bools) for (const fromNewer of bools) for (const [size, fz, iz] of SIZES)
          for (const [name, by, opts, lossless] of mergers) {
            setMergeLossless(lossless)
            const from = cardOf('th-a0a0a0a0a0a0', { state: fs, opener: fo, summary: fsum, read: fr, size: fz }, fromNewer ? 30 : 20)
            const into = cardOf('th-b0b0b0b0b0b0', { state: is, opener: io, summary: isum, read: ir, size: iz }, fromNewer ? 20 : 30)
            const label = JSON.stringify({ fs, is, fo, io, fsum, isum, fr, ir, fromNewer, size, name })
            const hisOwn = by === 'human'
            let t: OrgThread
            try {
              t = mergeThreads({ version: 1, taskId: NODE, threads: [from, into] }, from.id, into.id, by, at(40), opts).thread
            } catch (err) {
              const msg = (err as Error).message
              // The refusals of this space: the node's own post never goes under his ask; and a merge he
              // did not make never cuts words he has not read (both lengths named).
              const cut = /more than one card holds whole/.test(msg)
              // A refusal for its length names an unread result on a card in his sight on one side or the other.
              expect((fo && !io) || (cut && size === 'long' && !hisOwn && (unreadResult(from) || (!!into.reply && unreadResult(into)))), `${label}: ${msg}`).toBe(true)
              if (cut) refused++
              continue
            }
            checked++
            const carries = fo || opts.carry === true || (lossless && !hisOwn)
            // Words he has read, and progress, may be cut with a mark, and in his own merge any words may; never an unread result.
            const mayCut = (c: OrgThread) => hisOwn || !unreadResult(c)
            // Rule 1: the kept card's summary and first post are never dropped, whoever merges.
            if (into.reply) expect(onFace(t, cardSummaryOf(into), mayCut(into)), `${label}: kept summary`).toBe(true)
            if (into.opener) expect(t.opener?.text, label).toBe(into.opener.text)
            if (!carries) { expect(t.reply, label).toBe(into.reply); continue }
            // A carrying merge keeps the moving card's words too: its summary, and its first post while unread.
            if (from.reply) expect(onFace(t, cardSummaryOf(from), mayCut(from)), `${label}: moving summary`).toBe(true)
            if (from.opener && (!from.reply || openerUnread(from))) expect(onFace(t, from.opener.text, mayCut(from)), `${label}: moving first post`).toBe(true)
            const kU = !!into.reply && unreadResult(into)
            const mU = !!wordOf(from) && unreadResult(from)
            const keptOnTop = !!into.reply && cardSummaryOf(t) === cardSummaryOf(into)
            // Rule 2: a kept result he has not read stays the summary, at its time, unread, under no other words.
            if (kU && !mU) expect(keptOnTop && t.replyAt === into.replyAt && summaryUnread(t), `${label}: kept unread result`).toBe(true)
            // A hidden card's words never go above a result on a card he can see, read or unread.
            if (into.reply && hidden(from) && !hidden(into)) expect(keptOnTop, `${label}: hidden words above a result`).toBe(true)
            // The kept card on top keeps its time and its read state.
            if (keptOnTop) expect([t.replyAt, summaryUnread(t)], `${label}: kept read state`).toEqual([into.replyAt, summaryUnread(into)])
            // Rule 3: a moving result he has not read is on top of anything that is not one, and of an older one.
            if (mU && (!kU || fromNewer)) {
              expect(flat(cardSummaryOf(t)), `${label}: moving unread result on top`).toBe(flat(wordOf(from)))
              // And it is in his sight, unless the card waits on his decision.
              expect(t.state, `${label}: in his sight`).toBe(into.state === 'needs' ? 'needs' : 'answered')
            }
            if (kU && mU && !fromNewer) expect(cardSummaryOf(t), label).toBe(cardSummaryOf(into))
          }
    expect(checked).toBeGreaterThan(4000)
    expect(refused).toBeGreaterThan(50)
  })
})
