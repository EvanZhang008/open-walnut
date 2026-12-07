/**
 * His reading time of a summary is judged the same on both shapes a thread comes in
 * (src/core/org/thread-view.ts summaryReadText): the stored one, with the earlier note inside `reply`,
 * and the one a client is sent (src/core/org/thread-reply-view.ts drawnSummary: `reply` the summary
 * alone, the note in `replyEarlier`, a merge's mark rebased onto it): the same TEXT timed, and the same
 * verdicts. 2026-12-07: the clients timed
 * his reading on the summary alone, so a short summary over a long unread result read as READ there
 * after a quick "ok", while the server held it unread. Every shared case file and a grid of notes,
 * reactions, marks, nested earlier labels, a CJK note under an English label, a note cut in `reply`
 * and kept whole beside it, and a stale `replyKey` are judged on both shapes, with the reply-is-card
 * switches on and off.
 * Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { hasThreadNews, listedForHim, summaryReadText, summaryUnread, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { drawnSummary, replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

type T = ViewThread<ViewMessage> & { id: string; state: string }
const FIX = path.resolve(__dirname, '../../fixtures')
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')) as { now: string; cases: Array<{ name: string; thread: T; expected: Record<string, unknown> }> }
const oneThing = read('thread-one-thing/cases.json')
const sameWords = read('thread-same-words/cases.json')
const readText = read('thread-read-text/cases.json')

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => inForce(false))

/** What a client and the server each say of a thread: the words his reading is timed on, is the summary unread, is there news, is it listed for him. */
const verdict = (t: T, now: number) => ({ text: summaryReadText(t), summaryUnread: summaryUnread(t), news: hasThreadNews(t), listed: listedForHim([t], now).length > 0 })
const bothShapes = (t: T, now: number) => ({ stored: verdict(t, now), client: verdict(drawnSummary(t), now) })

describe('the shared case files: the same verdict on the stored thread and on what a client is sent', () => {
  for (const on of [true, false]) {
    for (const [file, cases] of [['thread-one-thing', oneThing], ['thread-same-words', sameWords], ['thread-read-text', readText]] as const) {
      for (const c of cases.cases) {
        it(`${on ? 'switches on' : 'switches off'}, ${file}: ${c.name}`, () => {
          inForce(on)
          const { stored, client } = bothShapes(c.thread, Date.parse(cases.now))
          expect(client).toEqual(stored)
        })
      }
    }
  }
})

describe('the new case file holds its verdicts and its client shape', () => {
  for (const c of readText.cases) {
    it(c.name, () => {
      const d = drawnSummary(c.thread) as T & { seenNote?: string }
      // The text a client times is the one the server times, and the one the file names.
      expect(summaryReadText(d)).toBe(c.expected.readText)
      expect({ summaryUnread: summaryUnread(c.thread), readText: summaryReadText(c.thread), drawn: { reply: d.reply ?? null, replyEarlier: d.replyEarlier ?? null, seenNote: d.seenNote ?? null } }).toEqual(c.expected)
    })
  }
  it('holds every member: a long unread note, the mark, no note (in time and not), a note alone, a stale mark, a note read in time, a part with its note beside it, nested labels (1 and 3 levels), a CJK note under the English label, a cut note kept whole beside it, a stale replyKey', () => {
    expect(readText.cases.length).toBeGreaterThanOrEqual(13)
    expect(readText.cases.filter((c) => c.expected.summaryUnread === true).length).toBeGreaterThanOrEqual(9)
    for (const start of ['a note that holds one older', 'a note three levels deep', 'a Chinese note under the English label', 'a note cut with an ellipsis', 'a note kept beside an older reply']) {
      expect(readText.cases.some((c) => c.name.startsWith(start)), start).toBe(true)
    }
  })
})

describe('a grid of summaries, notes, reactions and marks: one text and one verdict on both shapes', () => {
  const T0 = Date.parse('2026-12-01T09:00:00Z')
  const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
  const words = (n: number, tag: string) => `${tag}: ${'The drip line runs twenty minutes at dawn and skips wet days. '.repeat(Math.ceil(n / 60))}`.slice(0, n).trim()
  const EN = '**Earlier on this card:**'
  const ZH = '**\u8fd9\u5f20\u5361\u4e4b\u524d\uff1a**'
  // A note in Chinese garden words ("the seedlings are moved to the south bed, watered every morning"), as test data.
  const CJK = '\u79e7\u82d7\u5df2\u7ecf\u79fb\u5230\u5357\u8fb9\u7684\u83dc\u7566\uff0c\u6bcf\u5929\u65e9\u4e0a\u6d47\u6c34\u3002'.repeat(20)
  const nested = (levels: number, label: string) => Array.from({ length: levels + 1 }, (_, i) => words(300, `Note ${i + 1}`)).join(`\n\n${label} `)
  /** The note as written into `reply`, and the note a write keeps whole beside it. */
  const NOTES: Record<string, { inline: string; whole: string }> = {
    none: { inline: '', whole: '' },
    plain: { inline: words(1500, 'An earlier result'), whole: words(1500, 'An earlier result') },
    nested1: { inline: nested(1, EN), whole: nested(1, EN) },
    nested3: { inline: nested(3, EN), whole: nested(3, EN) },
    nested3zh: { inline: `${CJK}\n\n${ZH} ${CJK}\n\n${ZH} ${CJK}`, whole: `${CJK}\n\n${ZH} ${CJK}\n\n${ZH} ${CJK}` },
    cjkUnderEn: { inline: CJK, whole: CJK },
    cut: { inline: `${words(2000, 'A long result').slice(0, 400).trimEnd()}\u2026`, whole: words(2000, 'A long result') },
  }
  it('agrees for every head, note, reaction delay, mark and note kept beside', () => {
    let checked = 0
    let unreadOnBoth = 0
    let differentText = 0
    for (const on of [true, false]) for (const headLen of [20, 400]) for (const kind of Object.keys(NOTES)) for (const delay of [1, 3, 6, 20, 60, 120])
      for (const mark of ['none', 'valid', 'stale'] as const) for (const aside of ['none', 'kept', 'staleKey'] as const) {
        inForce(on)
        const head = words(headLen, 'Summary')
        const note = NOTES[kind]!
        const reply = note.inline ? `${head}\n\n${EN} ${note.inline}` : head
        const t = {
          id: 'th-0000000e0001', title: 'Drip line', titled: true, state: 'answered', createdAt: at(-600), updatedAt: at(0), by: 'task:node-garden',
          reply, replyAt: at(0), reply_by: 'task:node-garden', reactedAt: at(delay),
          messages: [{ id: 'tm-0000000e0011', at: at(delay), text: 'ok', via: 'chat' }],
          ...(mark === 'valid' ? { seenNote: replyKeyOf(reply) } : mark === 'stale' ? { seenNote: replyKeyOf('An older summary.') } : {}),
          ...(aside !== 'none' && note.whole ? { replyIs: 'reply', replyEarlier: note.whole, replyKey: aside === 'kept' ? replyKeyOf(reply) : replyKeyOf('An older summary.') } : {}),
        } as unknown as T
        const { stored, client } = bothShapes(t, T0 + 3_600_000)
        expect(client, JSON.stringify({ on, headLen, kind, delay, mark, aside })).toEqual(stored)
        checked++
        if (stored.summaryUnread) unreadOnBoth++
        if (stored.text !== reply) differentText++
      }
    expect(checked).toBe(2 * 2 * 7 * 6 * 3 * 3)
    expect(unreadOnBoth).toBeGreaterThan(300)
    // The join rebuilds a note's text (its nested labels, its own label): the grid reaches it.
    expect(differentText).toBeGreaterThan(100)
  })
})
