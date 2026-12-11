/**
 * A thread's card in a task's chat (experiment threads_chat_cards) offers Acknowledge only for the
 * answer the store filed at THIS reply row's time (web/src/components/sessions/chat-thread-card-model.ts
 * partAnswerOf; the server's reader, core/org/reply-thread-index.ts, needs the time too). A press never
 * lands on an answer he did not see whole (2026-12-11 review): no Acknowledge while the row streams,
 * on a part whose end line has not come, on a row with no time, nor on an old reply whose answer was
 * replaced by a newer one opening with the same words; two answers of one thread with the same
 * opening each go to their own row. And a reply cut per question (`[Qn]`, tagged-reply-split.ts)
 * draws no cards, so nothing is drawn twice (writtenIsShown). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NOT_ON_CARD, PART_BOX_KINDS, UPDATED_SINCE, partAnswerOf, partStandingOf, writtenIsShown } from '../../web/src/components/sessions/chat-thread-card-model'
import { BOX_KINDS } from '../../web/src/components/org/thread-card-boxes-model'
import { THREAD_REPLY_MAX, clipTo } from '../../src/core/org/thread-answer-max'
import { replyKeyOf } from '../../src/core/org/thread-reply-view'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cutAtTags } from '../../web/src/utils/tagged-reply-split'
import { stripQuestionTag } from '../../web/src/utils/question-tag'
import { stripTurnMarker } from '../../src/lib/turn-end-marker'
import { cardOpenLine } from '../../src/lib/card-tag'
import type { OrgThread } from '../../web/src/api/org-threads'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const SID = 'sess-garden-1'
const T_ID = 'th-00000000ab01'
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
// Two answers with the same templated opening (longer than the 80 characters a head compares).
const OPENING = 'Status of bed 3: the soil is loose, the drip line runs, and the frost cloth is folded on the bench.'
const OLD_WORDS = `${OPENING} The garlic is not up yet.`
const NEW_WORDS = `${OPENING} The garlic shows its first shoots.`
const EMPTY: ReadonlySet<string> = new Set()

type Msg = { id: string; at: string; text: string; answer?: { at: string; text: string } }
function thread(messages: Msg[]): OrgThread {
  return {
    id: T_ID, title: 'Bed 3', titled: true, state: 'answered', createdAt: at(120), updatedAt: at(1),
    messages: messages.map((m) => ({ id: m.id, at: m.at, text: m.text, via: 'chat', sid: SID, ...(m.answer ? { answer: { ...m.answer, part: true, sid: SID } } : {}) })),
  } as unknown as OrgThread
}
const saved = (rowAt: string) => ({ at: rowAt, streaming: false })
const closedPart = (words: string) => ({ words, closed: true })

describe('which answer a chat card acknowledges', () => {
  it('the saved row the store filed the part at: its box and its Acknowledge', () => {
    const t = thread([{ id: 'tm-00000000ab11', at: at(30), text: 'How is bed 3?', answer: { at: at(29), text: NEW_WORDS } }])
    expect(partAnswerOf(t, EMPTY, NOW, saved(at(29)), closedPart(NEW_WORDS))?.ack).toEqual({ id: 'tm-00000000ab11', at: at(29) })
  })

  it('a streaming row whose words so far match the stored part as it grows: no Acknowledge', () => {
    // The store holds the part as it grows, at the row's server time; the streaming row's own time is the client's.
    const growing = NEW_WORDS.slice(0, 90)
    const t = thread([{ id: 'tm-00000000ab11', at: at(30), text: 'How is bed 3?', answer: { at: at(29), text: growing } }])
    expect(partAnswerOf(t, EMPTY, NOW, { at: at(28), streaming: true }, { words: growing, closed: false })).toBeNull()
    // Even at the very time and with its end line come: still written, so not yet his to acknowledge.
    expect(partAnswerOf(t, EMPTY, NOW, { at: at(29), streaming: true }, closedPart(growing))).toBeNull()
  })

  it('a part whose end line has not come: no Acknowledge', () => {
    const t = thread([{ id: 'tm-00000000ab11', at: at(30), text: 'How is bed 3?', answer: { at: at(29), text: NEW_WORDS } }])
    expect(partAnswerOf(t, EMPTY, NOW, saved(at(29)), { words: NEW_WORDS, closed: false })).toBeNull()
  })

  it('an old reply whose answer was replaced by a newer unread one with the same opening: no Acknowledge on the old row', () => {
    const t = thread([{ id: 'tm-00000000ab11', at: at(30), text: 'How is bed 3?', answer: { at: at(10), text: NEW_WORDS } }])
    expect(partAnswerOf(t, EMPTY, NOW, saved(at(29)), closedPart(OLD_WORDS))).toBeNull()
    expect(partAnswerOf(t, EMPTY, NOW, saved(at(10)), closedPart(NEW_WORDS))?.ack).toEqual({ id: 'tm-00000000ab11', at: at(10) })
  })

  it('two answers of one thread with the same opening at different times: each row finds its own', () => {
    const t = thread([
      { id: 'tm-00000000ab11', at: at(40), text: 'How is bed 3?', answer: { at: at(39), text: OLD_WORDS } },
      { id: 'tm-00000000ab12', at: at(20), text: 'And bed 3 now?', answer: { at: at(19), text: NEW_WORDS } },
    ])
    const first = partAnswerOf(t, EMPTY, NOW, saved(at(39)), closedPart(OLD_WORDS))
    const second = partAnswerOf(t, EMPTY, NOW, saved(at(19)), closedPart(NEW_WORDS))
    // Each row's own box: the older answer is behind Earlier on the list's card, so it has no Acknowledge
    // there either; it never takes the newer one's.
    expect(first).toEqual({ box: 'tm-00000000ab11', ack: null })
    expect(second).toEqual({ box: 'tm-00000000ab12', ack: { id: 'tm-00000000ab12', at: at(19) } })
  })

  it('a row with no time: none', () => {
    const t = thread([{ id: 'tm-00000000ab11', at: at(30), text: 'How is bed 3?', answer: { at: at(29), text: NEW_WORDS } }])
    expect(partAnswerOf(t, EMPTY, NOW, saved(''), closedPart(NEW_WORDS))).toBeNull()
  })
})

describe('a part its turn\'s end filed after the reply row (ReplyThread.turnAt)', () => {
  // A real turn ends a moment after its reply row: the part is filed at that end.
  const LATE_MS = 1_300
  const ROW_AT = at(29)
  const END_AT = new Date(Date.parse(ROW_AT) + LATE_MS).toISOString()
  const filedLate = (extra: Partial<Msg> = {}) => thread([{ id: 'tm-00000000ab11', at: at(30), text: 'How is bed 3?', answer: { at: END_AT, text: NEW_WORDS }, ...extra }])

  it('with the row entry\'s time: its box and its Acknowledge', () => {
    expect(partAnswerOf(filedLate(), EMPTY, NOW, { ...saved(ROW_AT), turnAt: END_AT }, closedPart(NEW_WORDS))).toEqual({ box: 'tm-00000000ab11', ack: { id: 'tm-00000000ab11', at: END_AT } })
  })

  it('without the entry\'s time: found by its words, the very words the box holds', () => {
    // Was none before the words rule (2026-12-11): a row with no entry for the thread has no turnAt.
    expect(partAnswerOf(filedLate(), EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS))).toEqual({ box: 'tm-00000000ab11', ack: { id: 'tm-00000000ab11', at: END_AT } })
  })

  it('an answer of the same thread another turn filed (another time) with other words: none', () => {
    const other = thread([{ id: 'tm-00000000ab11', at: at(30), text: 'How is bed 3?', answer: { at: at(10), text: NEW_WORDS } }])
    expect(partAnswerOf(other, EMPTY, NOW, { ...saved(ROW_AT), turnAt: END_AT }, closedPart(OLD_WORDS))).toBeNull()
  })

  it('read already: its box, no Acknowledge', () => {
    const t = filedLate()
    const read = { ...t, messages: t.messages.map((m) => ({ ...m, readAt: at(5) })) } as unknown as OrgThread
    expect(partAnswerOf(read, EMPTY, NOW, { ...saved(ROW_AT), turnAt: END_AT }, closedPart(NEW_WORDS))).toEqual({ box: 'tm-00000000ab11', ack: null })
  })

  it('two spellings of one instant are one time: the row\'s, the entry\'s and the answer\'s are compared by their milliseconds', () => {
    const spelled = (iso: string) => iso.replace('Z', '+00:00')
    expect(spelled(END_AT)).not.toBe(END_AT)
    const want = { box: 'tm-00000000ab11', ack: { id: 'tm-00000000ab11', at: END_AT } }
    expect(partAnswerOf(filedLate(), EMPTY, NOW, { ...saved(ROW_AT), turnAt: spelled(END_AT) }, closedPart(NEW_WORDS))).toEqual(want)
    // The row's own time, spelled the other way from the answer's.
    expect(partAnswerOf(filedLate(), EMPTY, NOW, saved(spelled(END_AT)), closedPart(NEW_WORDS))).toEqual(want)
  })

  it('still streaming or its end line not come: none, whatever the entry says', () => {
    expect(partAnswerOf(filedLate(), EMPTY, NOW, { at: ROW_AT, streaming: true, turnAt: END_AT }, closedPart(NEW_WORDS))).toBeNull()
    expect(partAnswerOf(filedLate(), EMPTY, NOW, { ...saved(ROW_AT), turnAt: END_AT }, { words: NEW_WORDS, closed: false })).toBeNull()
  })
})

describe('which reply rows draw their cards', () => {
  const END = `<walnut-card thread="${T_ID}" state="answered" latest="Bed 3 is ready"/>`
  const PART = 'Bed 3 is ready for the garlic.'

  it('a plain reply whose row words are the written reply less its tags: cards', () => {
    const written = ['Here is the news.', '', cardOpenLine(T_ID), PART, END].join('\n')
    const rowText = stripTurnMarker(written)
    expect(writtenIsShown(written, rowText, false)).toBe(true)
  })

  it('a reply cut per question ([Q1]) holding a card part: no row draws cards, so nothing is drawn twice', () => {
    const written = ['The turn\'s own words about the hose.', '', '[Q1]', cardOpenLine(T_ID), PART, END].join('\n')
    // The rows as the chat cuts the saved reply (tagged-reply-split.ts), each drawn as SessionMessage draws its words.
    const parts = cutAtTags(stripTurnMarker(written), new Set([1]))
    expect(parts.map((p) => p.seq)).toEqual([null, 1])
    for (const p of parts) expect(writtenIsShown(written, stripTurnMarker(stripQuestionTag(p.text)), false), p.text).toBe(false)
  })
})

describe('a part found by its words when no answer was filed at its row (2026-12-11)', () => {
  const ROW_AT = at(20)
  const SUMMARY = 'The tomatoes are staked, the beans climb the netting, and the compost bin was turned this morning before the rain.'
  const LATER = 'The squash flowered overnight; the bees were on it by nine.'
  type Extra = Partial<{ closed: { at: string; by: string }; replyEarlier: string; replyKey: string; reply: string; replyAt: string; replyWhole: string; entriesRead: Record<string, string>; ackUndo: Array<{ at: string; boxes: string[] }>; ackedAt: string }>
  // A node's own update: his one message was answered and read long before; the part became the summary.
  const summarized = (extra: Extra = {}): OrgThread => {
    const t = thread([{ id: 'tm-00000000ab21', at: at(60), text: 'How are the beds?', answer: { at: at(59), text: 'Watered.' } }])
    const messages = t.messages.map((m) => ({ ...m, readAt: at(58) }))
    return { ...t, messages, reply: SUMMARY, replyAt: ROW_AT, by: 'agent', ...extra } as unknown as OrgThread
  }
  const SUMMARY_ACK = { id: 'description', at: ROW_AT }

  it('a part that is the card\'s summary (no answer at the row\'s time): its box, with the summary\'s own Acknowledge', () => {
    // The part was filed a moment after the row, and the row has no entry for the thread.
    const t = summarized({ replyAt: new Date(Date.parse(ROW_AT) + 1_500).toISOString() })
    const got = partStandingOf(t, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))
    expect(got.answer).toEqual({ box: 'description', ack: { id: 'description', at: t.replyAt } })
    expect(got.foot).toBe('ack')
    expect(partAnswerOf(summarized(), EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))).toEqual({ box: 'description', ack: SUMMARY_ACK })
  })

  it('the same once read: its box, read, no Acknowledge; "acknowledged" where his press read it, else "read"', () => {
    const read = summarized({ entriesRead: { description: ROW_AT } })
    expect(partStandingOf(read, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))).toEqual({ answer: { box: 'description', ack: null }, foot: 'read', how: 'read' })
    const pressed = summarized({ entriesRead: { description: ROW_AT }, ackUndo: [{ at: at(5), boxes: ['description'] }] })
    expect(partStandingOf(pressed, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY)).how).toBe('acknowledged')
  })

  it('his press read it and closed the card: read, acknowledged; closed another way: kept', () => {
    const pressed = summarized({ ackUndo: [{ at: at(5), boxes: ['description'] }], closed: { at: at(5), by: 'human' } } as Extra)
    expect(partStandingOf(pressed, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))).toEqual({ answer: { box: 'description', ack: null }, foot: 'read', how: 'acknowledged' })
    const closed = summarized({ closed: { at: at(5), by: 'agent' } } as Extra)
    expect(partStandingOf(closed, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY)).foot).toBe('kept')
  })

  it('the stored text is the part cut short by the store\'s own cut: its box', () => {
    const long = `${SUMMARY} `.repeat(Math.ceil(THREAD_REPLY_MAX / SUMMARY.length) + 1).trim()
    const stored = clipTo(long, THREAD_REPLY_MAX)
    expect(stored.length).toBeLessThan(long.length)
    expect(partAnswerOf(summarized({ reply: stored }), EMPTY, NOW, saved(ROW_AT), closedPart(long))).toEqual({ box: 'description', ack: SUMMARY_ACK })
    // A few shared opening words, shorter than the start a head compares, are never the same words.
    const short = clipTo(SUMMARY, 30)
    expect(partAnswerOf(summarized({ reply: short }), EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))).toBeNull()
  })

  it('a part a newer update replaced 20 seconds later, its words behind Earlier with no read of his: updated since, never read', () => {
    // The older part is the earlier note the newer write kept beside it while he had not seen it (reply-earlier.ts).
    const NEWER_AT = new Date(Date.parse(ROW_AT) + 20_000).toISOString()
    const t = summarized({ reply: LATER, replyAt: NEWER_AT, replyEarlier: SUMMARY, replyKey: replyKeyOf(LATER) } as Extra)
    const got = partStandingOf(t, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))
    expect(got.answer?.ack ?? null).toBeNull()
    expect(got.foot).toBe('replaced')
  })

  it('a part whose words no box holds, with a newer summary: updated since', () => {
    const t = summarized({ reply: LATER, replyAt: at(5) })
    const got = partStandingOf(t, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))
    expect(got).toEqual({ answer: null, foot: 'updated' })
    expect(UPDATED_SINCE).toBeTruthy()
  })

  it('a part whose words no box holds, with nothing newer: not on its card', () => {
    const t = summarized({ reply: LATER, replyAt: at(40) })
    expect(partStandingOf(t, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))).toEqual({ answer: null, foot: 'missing' })
    expect(NOT_ON_CARD).toBeTruthy()
  })

  it('two boxes with the same words: the one filed nearest at or after the row, else the newest', () => {
    const t = thread([
      { id: 'tm-00000000ab31', at: at(50), text: 'Bed 3?', answer: { at: at(49), text: NEW_WORDS } },
      { id: 'tm-00000000ab32', at: at(30), text: 'Bed 3 again?', answer: { at: at(29), text: NEW_WORDS } },
      { id: 'tm-00000000ab33', at: at(10), text: 'Bed 3 once more?', answer: { at: at(9), text: NEW_WORDS } },
    ])
    expect(partAnswerOf(t, EMPTY, NOW, saved(at(35)), closedPart(NEW_WORDS))?.box).toBe('tm-00000000ab32')
    expect(partAnswerOf(t, EMPTY, NOW, saved(at(5)), closedPart(NEW_WORDS))?.box).toBe('tm-00000000ab33')
  })

  it('a row with no entry for the thread and an unread answer with the words: its box and Acknowledge', () => {
    const t = thread([{ id: 'tm-00000000ab41', at: at(30), text: 'How is bed 3?', answer: { at: at(18), text: NEW_WORDS } }])
    expect(partStandingOf(t, EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS))).toEqual({ answer: { box: 'tm-00000000ab41', ack: { id: 'tm-00000000ab41', at: at(18) } }, foot: 'ack' })
  })

  it('no foot while the row streams, before the part\'s end line, or on a row with no time', () => {
    expect(partStandingOf(summarized(), EMPTY, NOW, { at: ROW_AT, streaming: true }, closedPart(SUMMARY)).foot).toBeNull()
    expect(partStandingOf(summarized(), EMPTY, NOW, saved(ROW_AT), { words: SUMMARY, closed: false }).foot).toBeNull()
    expect(partStandingOf(summarized(), EMPTY, NOW, saved(''), closedPart(SUMMARY)).foot).toBeNull()
  })
})

describe('every kind of box is placed for the words rule (class guard)', () => {
  it('each kind boxesOfCard can give is findable by its words or names why it is never a reply\'s part', () => {
    // The kinds as the model writes them, read from its source: a kind written there but not in BOX_KINDS fails too.
    const src = readFileSync(join(__dirname, '../../web/src/components/org/thread-card-boxes-model.ts'), 'utf8')
    const written = new Set([...src.matchAll(/kind: '([a-z]+)'/g)].map((m) => m[1]))
    for (const k of written) expect(BOX_KINDS as readonly string[], k).toContain(k)
    expect(Object.keys(PART_BOX_KINDS).sort()).toEqual([...BOX_KINDS].sort())
    for (const k of BOX_KINDS) {
      const v = PART_BOX_KINDS[k]
      expect(v === true || (typeof v === 'string' && v.length > 20), k).toBe(true)
    }
  })
})
