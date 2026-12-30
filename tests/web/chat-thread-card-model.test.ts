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
import { replySeen } from '../../src/core/org/card-seen'
import { afterEach, describe, expect, it } from 'vitest'
import { AWAY_FOOTS, GONE_WORDS, LIGHT_STATES, MISSING_WORDS, MOVED_WORDS, PART_BOX_KINDS, PART_FOOTS, UPDATED_WORDS, awayFootOf, elsewhereWord, lightBadgeOf, lightPartOf, partAnswerOf, plainOneLine, partStandingOf, writtenIsShown, type AwayFoot, type FootLook, type PartFoot } from '../../web/src/components/sessions/chat-thread-card-model'
import { lostChoiceOf, takenBackOf } from '../../web/src/components/org/lost-choice'
import { BARE_HOLD_MAX, bareHold, setHoldingAckRead } from '../../src/core/org/thread-answer-facts'
import { BOX_KINDS } from '../../web/src/components/org/thread-card-boxes-model'
import { THREAD_REPLY_MAX, clipTo } from '../../src/core/org/thread-answer-max'
import { replyKeyOf } from '../../src/core/org/thread-reply-view'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cutAtTags } from '../../web/src/utils/tagged-reply-split'
import { stripQuestionTag } from '../../web/src/utils/question-tag'
import { stripTurnMarker } from '../../src/lib/turn-end-marker'
import { CARD_STATES, cardOpenLine, type CardTag } from '../../src/lib/card-tag'
import type { OrgThread } from '../../web/src/api/org-threads'
import { GROUP_DOT, threadBadge } from '../../web/src/components/org/thread-badge'
import { EARLIER_WORD, NOTHING_WORD, REPLIED_SEATS, SEEN_BY, cardAckOf, cardGreyOf, type ChatCardKind } from '../../web/src/components/sessions/chat-thread-card-grey'
import { replyTargetOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { HUMAN_BY } from '../../src/core/org/card-seen'
import { groupLabel } from '../../src/core/org/thread-groups'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const SID = 'sess-garden-1'
const T_ID = 'th-00000000ab01'
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
// Two answers with the same templated opening (longer than the 80 characters a head compares).
const OPENING = 'Status of bed 3: the soil is loose, the drip line runs, and the frost cloth is folded on the bench.'
const OLD_WORDS = `${OPENING} The garlic is not up yet.`
const NEW_WORDS = `${OPENING} The garlic shows its first shoots.`
const EMPTY: ReadonlySet<string> = new Set()

type Msg = { id: string; at: string; text: string; readAt?: string; answer?: { at: string; text: string; filedAt?: string } }
function thread(messages: Msg[]): OrgThread {
  return {
    id: T_ID, title: 'Bed 3', titled: true, state: 'answered', createdAt: at(120), updatedAt: at(1),
    messages: messages.map((m) => ({ id: m.id, at: m.at, text: m.text, via: 'chat', sid: SID, ...(m.readAt ? { readAt: m.readAt } : {}), ...(m.answer ? { answer: { ...m.answer, part: true, sid: SID } } : {}) })),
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
    const t = (read: object) => thread([
      { id: 'tm-00000000ab11', at: at(40), text: 'How is the tulip bed?', answer: { at: at(39), text: OLD_WORDS }, ...read },
      { id: 'tm-00000000ab12', at: at(20), text: 'And the tulip bed now?', answer: { at: at(19), text: NEW_WORDS } },
    ])
    const first = partAnswerOf(t({}), EMPTY, NOW, saved(at(39)), closedPart(OLD_WORDS))
    const second = partAnswerOf(t({}), EMPTY, NOW, saved(at(19)), closedPart(NEW_WORDS))
    // Each row's own box: the older answer, which his next words in the chat did not read, never takes the newer one's.
    expect(first).toEqual({ box: 'tm-00000000ab11', ack: { id: 'tm-00000000ab11', at: at(39) } })
    // Read, it is behind Earlier on the list's card, with no Acknowledge there either.
    expect(partAnswerOf(t({ readAt: at(20) }), EMPTY, NOW, saved(at(39)), closedPart(OLD_WORDS))).toEqual({ box: 'tm-00000000ab11', ack: null })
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

  it('the same words in an answer an earlier turn filed: none, neither its Acknowledge nor greyed (review 1 M2)', () => {
    // His older message answered with the very words this later row's part says again.
    const earlier = thread([{ id: 'tm-00000000ab11', at: at(45), text: 'How is bed 3?', answer: { at: at(40), text: NEW_WORDS } }])
    const row = { ...saved(ROW_AT), turnAt: END_AT }
    expect(partAnswerOf(earlier, EMPTY, NOW, row, closedPart(NEW_WORDS))).toBeNull()
    expect(partAnswerOf(earlier, EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS))).toBeNull()
    // Read already: still not this row's, so not greyed either.
    const read = { ...earlier, messages: earlier.messages.map((m) => ({ ...m, readAt: at(35) })) } as unknown as OrgThread
    expect(partStandingOf(read, EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS)).foot).not.toBe('read')
  })

  it('an earlier turn\'s answer the server filed late (filedAt after the row): still not this row\'s (review 2 F1)', () => {
    // Written at at(40) on the session's clock; the host link was down, so the server filed it at at(2), after this row.
    const late = thread([{ id: 'tm-00000000ab11', at: at(45), text: 'How is bed 3?', answer: { at: at(40), filedAt: at(2), text: NEW_WORDS } }])
    expect(partAnswerOf(late, EMPTY, NOW, { ...saved(ROW_AT), turnAt: END_AT }, closedPart(NEW_WORDS))).toBeNull()
    expect(partAnswerOf(late, EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS))).toBeNull()
  })

  it('a later turn\'s answer with the same words: not the earlier row\'s, whose turn ended before it', () => {
    // This row's turn ended at END_AT; the answer was written after that, by a later turn.
    const afterEnd = new Date(Date.parse(END_AT) + 60_000).toISOString()
    const later = thread([{ id: 'tm-00000000ab11', at: at(45), text: 'How is bed 3?', answer: { at: afterEnd, text: NEW_WORDS } }])
    expect(partAnswerOf(later, EMPTY, NOW, { ...saved(ROW_AT), turnAt: END_AT }, closedPart(NEW_WORDS))).toBeNull()
  })

  it('the same words in an answer a merged thread brought, filed by an earlier turn: none (review 1 M2)', () => {
    const t = thread([{ id: 'tm-00000000ab11', at: at(45), text: 'How is bed 3?', answer: { at: at(40), text: NEW_WORDS } }])
    const merged = { ...t, merged: ['th-00000000ab02'], messages: t.messages.map((m) => ({ ...m, mergedFrom: 'th-00000000ab02' })) } as unknown as OrgThread
    expect(partAnswerOf(merged, EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS))).toBeNull()
    expect(partStandingOf(merged, EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS)).foot).not.toBe('read')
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
    const pressed = summarized({ ackUndo: [{ at: at(5), boxes: ['description'] }], closed: { how: 'acked', at: at(5), by: 'human' } } as Extra)
    expect(partStandingOf(pressed, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))).toEqual({ answer: { box: 'description', ack: null }, foot: 'read', how: 'acknowledged' })
    const closed = summarized({ closed: { how: 'acked', at: at(5), by: 'agent' } } as Extra)
    expect(partStandingOf(closed, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY)).foot).toBe('kept')
  })

  it('his press closed the card, as served once its Undo record is gone (no ackUndo, no entriesRead): still greyed, acknowledged (review 1 M1)', () => {
    // The store keeps only the close (threads-model.ts: closed { how: 'acked', by: 'human' }); the Undo record lasts 15 minutes.
    const served = summarized({ closed: { how: 'acked', at: at(5), by: 'human' } } as Extra)
    expect(served.ackUndo).toBeUndefined()
    expect(served.entriesRead).toBeUndefined()
    expect(partStandingOf(served, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))).toEqual({ answer: { box: 'description', ack: null }, foot: 'read', how: 'acknowledged' })
    // His close came before these words were filed: it read nothing of them.
    const before = summarized({ closed: { how: 'acked', at: at(25), by: 'human' } } as Extra)
    expect(partStandingOf(before, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY)).how).not.toBe('acknowledged')
  })

  it('a close Walnut recorded from his reaction (a follow-up, a split): no press of his, so not "acknowledged"', () => {
    const reacted = summarized({ closed: { how: 'acked', at: at(5), by: 'human', reacted: true } } as Extra)
    expect(partStandingOf(reacted, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY)).how).not.toBe('acknowledged')
  })

  it('a card the node closed, or one his new message reopened: not greyed by his close (review 1 M1)', () => {
    const byNode = summarized({ closed: { how: 'acked', at: at(5), by: 'agent' } } as Extra)
    expect(partStandingOf(byNode, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY)).foot).toBe('kept')
    // Reopened: his Follow up takes the close off (threads-model.ts), so only the summary's own Acknowledge is left.
    const reopened = summarized()
    expect(reopened.closed).toBeUndefined()
    expect(partStandingOf(reopened, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))).toEqual({ answer: { box: 'description', ack: SUMMARY_ACK }, foot: 'ack', filedAt: expect.any(Number) })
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

  it('a box he read anywhere (the Threads list too) stays read once newer words replace it: never white again (review r2 M1)', () => {
    const NEWER_AT = new Date(Date.parse(ROW_AT) + 20_000).toISOString()
    const READ_AT = new Date(Date.parse(ROW_AT) + 10_000).toISOString()
    const t = summarized({ reply: LATER, replyAt: NEWER_AT, replyEarlier: SUMMARY, replyKey: replyKeyOf(LATER), ackedAt: READ_AT } as Extra)
    const got = partStandingOf(t, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))
    expect(got.foot).toBe('read')
    expect(got.how).toBe('acknowledged')
    // The one rule the Threads page calls says the same of this reply.
    expect(replySeen(t, { box: { id: 'description', filedAt: Date.parse(ROW_AT), open: false } })).toBe('acknowledged')
  })

  it('a part whose words no box holds, with a newer summary: updated since', () => {
    const t = summarized({ reply: LATER, replyAt: at(5) })
    const got = partStandingOf(t, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))
    expect(got).toEqual({ answer: null, foot: 'updated' })
  })

  it('a part whose words no box holds, with nothing newer: not on its card', () => {
    const t = summarized({ reply: LATER, replyAt: at(40) })
    expect(partStandingOf(t, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))).toEqual({ answer: null, foot: 'missing' })
  })

  it('two boxes with the same words: the one filed nearest at or after the row; answers filed before it never', () => {
    const t = thread([
      { id: 'tm-00000000ab31', at: at(50), text: 'Bed 3?', answer: { at: at(49), text: NEW_WORDS } },
      { id: 'tm-00000000ab32', at: at(30), text: 'Bed 3 again?', answer: { at: at(29), text: NEW_WORDS } },
      { id: 'tm-00000000ab33', at: at(10), text: 'Bed 3 once more?', answer: { at: at(9), text: NEW_WORDS } },
    ])
    expect(partAnswerOf(t, EMPTY, NOW, saved(at(35)), closedPart(NEW_WORDS))?.box).toBe('tm-00000000ab32')
    // All three answers were filed by earlier turns: none is this row's (review 1 M2).
    expect(partAnswerOf(t, EMPTY, NOW, saved(at(5)), closedPart(NEW_WORDS))).toBeNull()
  })

  it('the node\'s own box filed before the row with the same words: the newest of them, never an older answer', () => {
    // The summary is a write of the node's, so its time may come before the row; the answer is another turn's.
    const t = summarized({ replyAt: at(25) })
    const withOld = { ...t, messages: [...t.messages, { id: 'tm-00000000ab22', at: at(40), text: 'And the beds?', via: 'chat', sid: SID, readAt: at(38), answer: { at: at(39), text: SUMMARY, part: true, sid: SID } }] } as unknown as OrgThread
    expect(partAnswerOf(withOld, EMPTY, NOW, saved(ROW_AT), closedPart(SUMMARY))?.box).toBe('description')
  })

  it('a row with no entry for the thread and an unread answer with the words: its box and Acknowledge', () => {
    const t = thread([{ id: 'tm-00000000ab41', at: at(30), text: 'How is bed 3?', answer: { at: at(18), text: NEW_WORDS } }])
    expect(partStandingOf(t, EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS))).toEqual({ answer: { box: 'tm-00000000ab41', ack: { id: 'tm-00000000ab41', at: at(18) } }, foot: 'ack', filedAt: expect.any(Number) })
  })

  it('his mark of a card no box held, whose box the store filed after it: the chat card stays grey, by the one rule (owner 2026-12-15)', () => {
    const Q = { id: 'tm-00000000ab61', at: at(30), text: 'How is bed 4?' }
    const before = thread([Q])
    expect(partStandingOf(before, EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS)).foot).toBe('missing')
    const mark = { by: HUMAN_BY, at: at(19) }
    const base = { replied: false, pressed: false, read: false, acknowledged: false, earlier: false, boxFiledAt: null }
    expect(cardGreyOf('missing', { ...base, mark })).toMatchObject({ seat: 'line', word: undefined, byMark: true })
    // The box is filed after his mark, with the very words he marked: its Acknowledge reads them seen through it.
    const after = thread([{ ...Q, answer: { at: at(18), filedAt: at(18), text: NEW_WORDS } }])
    const standing = partStandingOf(after, EMPTY, NOW, saved(ROW_AT), closedPart(NEW_WORDS))
    expect(standing.foot).toBe('ack')
    expect(standing.filedAt).toBe(Date.parse(at(18)))
    const grey = cardGreyOf('ack', { ...base, mark, boxFiledAt: standing.filedAt ?? null })
    expect(grey).toMatchObject({ seat: 'foot', word: undefined, replied: false, labelled: true, byMark: false })
    expect(cardAckOf('ack', grey)).toBeNull()
    // The Threads page's call says the same of this reply, from the thread itself (its box still unread there).
    expect(replySeen(after, { mark, box: { id: Q.id, filedAt: standing.filedAt!, open: true } })).toBe('acknowledged')
    // A mark taken after the box was filed reads no box (his press on it writes the box's read), nor a session's mark.
    expect(cardGreyOf('ack', { ...base, mark: { by: HUMAN_BY, at: at(17) }, boxFiledAt: standing.filedAt ?? null })).toBeNull()
    expect(cardGreyOf('ack', { ...base, mark: { by: 'task:compost-1', at: at(19) }, boxFiledAt: standing.filedAt ?? null })).toBeNull()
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
    const src = readFileSync(join(__dirname, '../../src/core/org/thread-card-boxes.ts'), 'utf8')
    const written = new Set([...src.matchAll(/kind: '([a-z]+)'/g)].map((m) => m[1]))
    for (const k of written) expect(BOX_KINDS as readonly string[], k).toContain(k)
    expect(Object.keys(PART_BOX_KINDS).sort()).toEqual([...BOX_KINDS].sort())
    for (const k of BOX_KINDS) {
      const v = PART_BOX_KINDS[k]
      expect(v === true || (typeof v === 'string' && v.length > 20), k).toBe(true)
    }
  })
})

describe('every standing draws a foot (class guard, 2026-12-12)', () => {
  it('each PartFoot value, read from the source union, has a foot that draws something', () => {
    const src = readFileSync(join(__dirname, '../../web/src/components/sessions/chat-thread-card-model.ts'), 'utf8')
    const union = /export type PartFoot = ([^;]+);/.exec(src)?.[1] ?? ''
    const values = [...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!)
    expect(values.length).toBeGreaterThan(0)
    expect(Object.keys(PART_FOOTS).sort()).toEqual([...values].sort())
    for (const v of values) {
      const look = PART_FOOTS[v as PartFoot]
      // A line draws its words, the state word (null), or a link: never nothing.
      expect(look.kind === 'ack' || look.kind === 'read' || look.words !== '' || look.link !== null, v).toBe(true)
    }
  })

  it('the quiet lines: replaced and updated say Updated with the latest reply, kept the state word, missing Not on the card with Open thread', () => {
    expect(PART_FOOTS.replaced).toEqual({ kind: 'line', words: UPDATED_WORDS, link: 'latest' })
    expect(PART_FOOTS.updated).toEqual({ kind: 'line', words: UPDATED_WORDS, link: 'latest' })
    expect(PART_FOOTS.kept).toEqual({ kind: 'line', words: null, link: null })
    expect(PART_FOOTS.missing).toEqual({ kind: 'line', words: MISSING_WORDS, link: 'open' })
    expect(PART_FOOTS.ack.kind).toBe('ack')
    expect(PART_FOOTS.read.kind).toBe('read')
  })
})

describe('every white card can be marked seen (class guard, 2026-12-14)', () => {
  // A white card always offers a way to mark it seen, and a seen card is grey. Each kind of card (each PartFoot,
  // read from the source union, and the light card) is placed in SEEN_BY: marked by its box's
  // Acknowledge, by the card's own seen mark, or never white. A new kind fails here until placed.
  const kindsOfSource = (): string[] => {
    const src = readFileSync(join(__dirname, '../../web/src/components/sessions/chat-thread-card-model.ts'), 'utf8')
    const union = /export type PartFoot = ([^;]+);/.exec(src)?.[1] ?? ''
    return [...[...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!), 'light']
  }
  // The states a card line may give (src/lib/card-tag.ts CARD_STATES), read from its source: a new state is a new card kind.
  const statesOfSource = (): string[] => {
    const src = readFileSync(join(__dirname, '../../src/lib/card-tag.ts'), 'utf8')
    const list = /export const CARD_STATES = \[([^\]]+)\]/.exec(src)?.[1] ?? ''
    return [...list.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!)
  }
  // What his eyes alone make of each kind: only a read the store records already (the `read` standing).
  const unseen = (kind: ChatCardKind) => ({ replied: false, pressed: false, read: kind === 'read', acknowledged: false, mark: null as { by: string; at?: string } | null, earlier: false, boxFiledAt: null as number | null })
  // His own mark of the card, and one a session wrote (agent parity: kept, greys nothing).
  const HIS = { by: HUMAN_BY }
  const A_TASK = { by: 'task:compost-1' }
  // The foot that draws the key a kind is marked by (chat-thread-card.tsx): a mark's Acknowledge stands only
  // on a quiet foot line (FootLine), a box's only in the `ack` foot; a kind never white needs no key.
  const footDrawsKey = (by: 'box' | 'mark' | 'grey', foot: FootLook | undefined): boolean =>
    by === 'mark' ? foot?.kind === 'line' : by === 'box' ? foot?.kind === 'ack' : true

  it('each kind is placed in SEEN_BY, and none that is not a kind', () => {
    const kinds = kindsOfSource()
    expect(kinds.length).toBeGreaterThan(1)
    expect(Object.keys(SEEN_BY).sort()).toEqual([...kinds].sort())
  })

  it('each standing is marked by a key its foot draws: a mark on a quiet line, a box in the `ack` foot (review F2)', () => {
    for (const k of kindsOfSource()) {
      if (k === 'light') { expect(SEEN_BY.light).toBe('grey'); continue }
      const foot = PART_FOOTS[k as PartFoot]
      expect(footDrawsKey(SEEN_BY[k as ChatCardKind], foot), `${k}: marked by ${SEEN_BY[k as ChatCardKind]}, its foot is ${foot?.kind}`).toBe(true)
    }
    // The check itself: a new standing marked by the mark with a non-line foot draws no Acknowledge, only Reply.
    expect(footDrawsKey('mark', { kind: 'read' })).toBe(false)
    expect(footDrawsKey('mark', { kind: 'ack' })).toBe(false)
    expect(footDrawsKey('box', { kind: 'line', words: UPDATED_WORDS, link: 'latest' })).toBe(false)
  })

  it('a white card of each kind draws an Acknowledge; marked seen, it greys "Acknowledged" in place', () => {
    for (const k of kindsOfSource() as ChatCardKind[]) {
      const grey = cardGreyOf(k, unseen(k))
      expect(grey !== null || cardAckOf(k, grey) !== null, `${k}: white with no Acknowledge`).toBe(true)
      if (grey) expect(cardAckOf(k, grey), `${k}: greyed yet an Acknowledge`).toBeNull()
      if (k === 'light') continue
      // A box card is marked by its box's read (his press); the others by his mark of the card.
      const marked = cardGreyOf(k, SEEN_BY[k] === 'box' ? { ...unseen(k), pressed: true } : { ...unseen(k), mark: HIS })
      expect(marked, k).toMatchObject({ word: undefined, replied: false, labelled: true, seat: REPLIED_SEATS[k] })
    }
  })

  it('no foot is empty (amendment 2): every kind in every state of his draws an Acknowledge or says how it was seen', () => {
    // His reply, his press of the box, the card's mark (his, a session's): each alone and together.
    const states = [false, true].flatMap((replied) => [false, true].flatMap((pressed) => [null, HIS, A_TASK].map((mark) => ({ replied, pressed, mark }))))
    for (const k of kindsOfSource() as ChatCardKind[]) {
      for (const st of states) {
        // A press of the box only exists on a card with its box's Acknowledge.
        if (st.pressed && SEEN_BY[k] !== 'box') continue
        const grey = cardGreyOf(k, { ...unseen(k), ...st })
        const said = `${k} ${JSON.stringify(st)}`
        if (!grey) { expect(cardAckOf(k, grey), `${said}: white with nothing to press`).not.toBeNull(); continue }
        // Greyed: it says how; the light card nothing of his greyed says its one quiet word.
        if (k === 'light' && !st.replied) expect(grey, said).toMatchObject({ labelled: false, word: NOTHING_WORD, seat: 'row' })
        else expect(grey.labelled && grey.seat === REPLIED_SEATS[k], `${said}: greyed with no word`).toBe(true)
      }
    }
  })

  it('the quiet lines are marked by the card\'s own seen mark, the box by its own read; the mark reads no box', () => {
    for (const k of ['replaced', 'updated', 'kept', 'missing'] as const) expect(cardAckOf(k, null), k).toBe('mark')
    expect(cardAckOf('ack', null)).toBe('box')
    expect(cardAckOf('read', cardGreyOf('read', unseen('read')))).toBeNull()
    expect(cardAckOf('light', cardGreyOf('light', unseen('light')))).toBeNull()
  })

  it('a mark across standings (review D2): the box decides an `ack` card, his mark holds a card that left `ack`, a session\'s mark greys nothing', () => {
    // His mark on a card whose standing is `ack` (or becomes it: its box filed late) greys nothing: its box's read decides.
    expect(cardGreyOf('ack', { ...unseen('ack'), mark: HIS })).toBeNull()
    expect(cardAckOf('ack', cardGreyOf('ack', { ...unseen('ack'), mark: HIS }))).toBe('box')
    expect(cardGreyOf('missing', { ...unseen('missing'), mark: HIS })).not.toBeNull()
    // His press greyed an `ack` card (the box read, and his mark beside it); newer words then replaced its box: his mark keeps it grey.
    expect(cardGreyOf('ack', { ...unseen('ack'), pressed: true, mark: HIS })).toMatchObject({ seat: 'foot', word: undefined, labelled: true, byMark: false })
    expect(cardGreyOf('replaced', { ...unseen('replaced'), mark: HIS })).toMatchObject({ seat: 'line', word: undefined, replied: false, labelled: true, byMark: true })
    // Drawn before the store began (the upgrade): grey "Earlier", no Undo; a card with a box keeps the box's truth.
    for (const k of ['replaced', 'updated', 'kept', 'missing'] as const) expect(cardGreyOf(k, { ...unseen(k), earlier: true }), k).toMatchObject({ seat: 'line', word: EARLIER_WORD, labelled: true, byMark: false })
    expect(cardGreyOf('ack', { ...unseen('ack'), earlier: true })).toBeNull()
    // Without his mark, the replaced card is white again with the mark's Acknowledge.
    expect(cardAckOf('replaced', cardGreyOf('replaced', unseen('replaced')))).toBe('mark')
    for (const k of kindsOfSource() as ChatCardKind[]) {
      // A session's mark greys no card that is white without it.
      if (!cardGreyOf(k, unseen(k))) expect(cardGreyOf(k, { ...unseen(k), mark: A_TASK }), `${k}: greyed by a session's mark`).toBeNull()
      // byMark (his Undo takes the mark off) only where his mark is what greyed the card.
      expect(cardGreyOf(k, { ...unseen(k), mark: HIS })?.byMark ?? false, k).toBe(SEEN_BY[k] === 'mark')
      expect(cardGreyOf(k, { ...unseen(k), mark: A_TASK })?.byMark ?? false, k).toBe(false)
      // His Reply over his mark: greyed by the Reply, no Undo of a mark.
      expect(cardGreyOf(k, { ...unseen(k), replied: true, mark: HIS })?.byMark, k).toBe(false)
    }
  })

  // Each card kind the chat draws, from made-up threads: one per card state (CARD_STATES), the light card,
  // and every standing, each white card unread (no read of his recorded) so its own Acknowledge is what
  // greys it. Main drew no Acknowledge on the quiet lines (SEEN_BY of them 'grey'): those cases fail there.
  const HOLD_WORDS = 'Still weighing the two compost bins: the slatted one breathes better, the closed one keeps rats out. I will pick by Friday.'
  const DECIDE = 'Shall we buy the slatted compost bin or the closed one? The slatted one breathes better; the closed one keeps rats out.'
  const SUMMED = 'The old heap was turned and sieved this morning; the finished compost went onto bed 2 before the rain.'
  const LATER = 'The slatted bin is ordered and comes on Friday with its lid; the old heap goes into it first.'
  const ROW = at(29)
  // One unread message of his, answered at `ansAt` with `words`.
  const asked = (state: string, words: string, ansAt: string): OrgThread => ({
    ...thread([{ id: 'tm-00000000ac01', at: at(30), text: 'Which compost bin do we buy?', answer: { at: ansAt, text: words } }]), state,
  } as unknown as OrgThread)
  // The node's own update (the card's summary) at the row's time, on a thread whose one message he read long ago.
  const summed = (state: string, words: string, extra: Record<string, unknown> = {}): OrgThread => {
    const t = thread([{ id: 'tm-00000000ac02', at: at(60), text: 'How are the bins?', answer: { at: at(59), text: 'Ordered.' } }])
    return { ...t, state, messages: t.messages.map((m) => ({ ...m, readAt: at(58) })), reply: words, replyAt: ROW, by: 'agent', ...extra } as unknown as OrgThread
  }
  // Newer words filed after the row took the place of `words`, kept behind Earlier with no read of his (reply-earlier.ts).
  const replacedBy = (state: string, words: string) => summed(state, LATER, { replyAt: at(10), replyEarlier: words, replyKey: replyKeyOf(LATER) })
  const tagOf = (state: CardTag['state']): CardTag => ({ thread: T_ID, state })
  const CASES: Array<{ name: string; t: OrgThread; words: string; tag: CardTag; kind: ChatCardKind }> = [
    { name: 'answered, full, unread', t: asked('answered', NEW_WORDS, ROW), words: NEW_WORDS, tag: tagOf('answered'), kind: 'ack' },
    { name: 'answered, full, replaced by newer words', t: replacedBy('answered', SUMMED), words: SUMMED, tag: tagOf('answered'), kind: 'replaced' },
    { name: 'done, closed by the task, never read by him', t: summed('done', SUMMED, { closed: { how: 'acked', at: at(5), by: 'agent' } }), words: SUMMED, tag: tagOf('done'), kind: 'kept' },
    { name: 'needs, a decision, unread, a newer answer filed after the row', t: asked('needs', LATER, at(10)), words: DECIDE, tag: tagOf('needs'), kind: 'updated' },
    { name: 'needs, a decision, replaced by newer words', t: replacedBy('needs', DECIDE), words: DECIDE, tag: tagOf('needs'), kind: 'replaced' },
    { name: 'working, with words, unread, a newer answer filed after the row', t: asked('working', LATER, at(10)), words: HOLD_WORDS, tag: tagOf('working'), kind: 'updated' },
    { name: 'waiting, with words on no box, nothing newer', t: asked('pending', 'Ordered.', at(40)), words: `${HOLD_WORDS} The supplier answers tomorrow.`, tag: tagOf('waiting'), kind: 'missing' },
    { name: 'working, light, one working line', t: asked('working', 'Still turning the compost heap.', ROW), words: 'Still turning the compost heap.', tag: tagOf('working'), kind: 'light' },
  ]

  it('every card state (CARD_STATES, read from its source) is placed: light or full, and drawn by a case here', () => {
    const states = statesOfSource()
    expect(states.length).toBeGreaterThan(0)
    expect([...CARD_STATES].sort()).toEqual([...states].sort())
    expect(Object.keys(LIGHT_STATES).sort()).toEqual([...states].sort())
    for (const s of states) expect(CASES.some((c) => c.tag.state === s), `state ${s}: no card case draws it`).toBe(true)
    // Every standing and the light card are reached by a case too.
    expect([...new Set(CASES.map((c) => c.kind))].sort()).toEqual(kindsOfSource().filter((k) => k !== 'read').sort())
  })

  for (const c of CASES) {
    it(`${c.name}: ${c.kind}, white with its Acknowledge; his mark greys it in place, a session's does not`, () => {
      const part = { words: c.words, closed: true, tag: c.tag }
      const standing = partStandingOf(c.t, EMPTY, NOW, saved(ROW), part)
      const kind: ChatCardKind | null = lightPartOf(part, c.words) ? 'light' : standing.foot
      expect(kind, c.name).toBe(c.kind)
      const white = cardGreyOf(c.kind, unseen(c.kind))
      if (c.kind === 'light') {
        // Asks nothing of him: grey from its end line with its one quiet word, never an Acknowledge.
        expect(white).toMatchObject({ seat: 'row', labelled: false, word: NOTHING_WORD, byMark: false })
        expect(cardAckOf('light', white)).toBeNull()
        return
      }
      expect(white, `${c.name}: grey before he saw it`).toBeNull()
      expect(cardAckOf(c.kind, white)).toBe(c.kind === 'ack' ? 'box' : 'mark')
      if (c.kind === 'ack') {
        // Its box's Acknowledge reads exactly that box; his mark alone greys nothing, his press does.
        expect(standing.answer?.ack).not.toBeNull()
        expect(cardGreyOf('ack', { ...unseen('ack'), mark: HIS })).toBeNull()
        expect(cardGreyOf('ack', { ...unseen('ack'), pressed: true })).toMatchObject({ seat: 'foot', word: undefined, labelled: true })
      } else {
        expect(standing.answer?.ack ?? null).toBeNull()
        expect(cardGreyOf(c.kind, { ...unseen(c.kind), mark: HIS })).toEqual({ seat: 'line', word: undefined, replied: false, labelled: true, byMark: true })
      }
      expect(cardGreyOf(c.kind, { ...unseen(c.kind), mark: A_TASK })).toBeNull()
      if (c.tag.state === 'needs') {
        // The mark changes nothing of the thread: the decision still asks him, and the card's Reply still answers it.
        expect(threadBadge(c.t, true, NOW).group).toBe('needs')
        expect(replyTargetOf(c.t, EMPTY, NOW, standing.answer?.box ?? null).threadId).toBe(T_ID)
      }
    })
  }
})

describe('a finished card of a thread the chat does not read here draws a foot too (2026-12-13)', () => {
  const ROW_AT = at(20)
  const SUMMARY = 'The beans climb the netting, and the compost bin was turned this morning.'
  it('moved: where it went, with the title\'s own action; another task\'s own, or still looked for: opens too; held by none: nothing opens it', () => {
    expect(awayFootOf(saved(ROW_AT), closedPart(SUMMARY), { node: 'task-other-1' })).toBe('moved')
    expect(awayFootOf(saved(ROW_AT), closedPart(SUMMARY), { gone: true })).toBe('gone')
    expect(AWAY_FOOTS.moved).toEqual({ kind: 'line', words: MOVED_WORDS, link: 'open' })
    expect(awayFootOf(saved(ROW_AT), closedPart(SUMMARY), { node: 'task-other-1', held: true })).toBe('held')
    expect(awayFootOf(saved(ROW_AT), closedPart(SUMMARY), { away: true })).toBe('away')
    expect(AWAY_FOOTS.held).toMatchObject({ link: 'open' })
    expect(AWAY_FOOTS.away).toMatchObject({ link: 'open' })
    expect(AWAY_FOOTS.gone).toEqual({ kind: 'line', words: GONE_WORDS, link: null })
  })

  it('none where a standing draws none either: the row streams, the part\'s end line has not come, a row with no time; nor for a thread read here', () => {
    expect(awayFootOf({ at: ROW_AT, streaming: true }, closedPart(SUMMARY), { node: 'task-other-1' })).toBeNull()
    expect(awayFootOf(saved(ROW_AT), { closed: false }, { gone: true })).toBeNull()
    expect(awayFootOf(saved(''), closedPart(SUMMARY), { gone: true })).toBeNull()
    expect(awayFootOf(saved(ROW_AT), closedPart(SUMMARY), {})).toBeNull()
  })

  it('each AwayFoot value, read from the source union, has a foot that draws something (class guard)', () => {
    const src = readFileSync(join(__dirname, '../../web/src/components/sessions/chat-thread-card-model.ts'), 'utf8')
    const union = /export type AwayFoot = ([^;]+);/.exec(src)?.[1] ?? ''
    const values = [...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!)
    expect(values.length).toBeGreaterThan(0)
    expect(Object.keys(AWAY_FOOTS).sort()).toEqual([...values].sort())
    for (const v of values) expect((AWAY_FOOTS[v as AwayFoot].words ?? '').length, v).toBeGreaterThan(0)
  })
})

describe('a part under a working or update line, the newest words of its thread, unread: his to acknowledge', () => {
  const HOLD = 'Still weighing the two compost bins: the slatted one breathes better, the closed one keeps rats out. I will pick by Friday.'
  afterEach(() => { setHoldingAckRead(() => undefined) })
  // Holding words (a `working` line) answering his question; filed at the row's time.
  const held = (): OrgThread => ({
    ...thread([]), state: 'working',
    messages: [{ id: 'tm-00000000ab51', at: at(30), text: 'Which compost bin do we buy?', via: 'chat', sid: SID, answer: { at: at(29), text: HOLD, part: true, interim: true, sid: SID } }],
  } as unknown as OrgThread)
  for (const on of [false, true]) {
    it(`a working line's words (threads_holding_ack ${on ? 'on' : 'off'}): ack, the read of exactly that box`, () => {
      if (on) setHoldingAckRead(() => at(600))
      const got = partStandingOf(held(), EMPTY, NOW, saved(at(29)), closedPart(HOLD))
      expect(got.foot).toBe('ack')
      expect(got.answer).toEqual({ box: 'tm-00000000ab51', ack: { id: 'tm-00000000ab51', at: at(29) } })
    })
    it(`an update line's words, the card's summary (threads_holding_ack ${on ? 'on' : 'off'}): ack, the summary's own`, () => {
      if (on) setHoldingAckRead(() => at(600))
      const base = thread([{ id: 'tm-00000000ab52', at: at(60), text: 'How are the bins?', answer: { at: at(59), text: 'Ordered.' } }])
      const t = { ...base, messages: base.messages.map((m) => ({ ...m, readAt: at(58) })), state: 'working', reply: HOLD, replyAt: at(29), by: 'agent' } as unknown as OrgThread
      const got = partStandingOf(t, EMPTY, NOW, saved(at(29)), closedPart(HOLD))
      expect(got).toEqual({ answer: { box: 'description', ack: { id: 'description', at: at(29) } }, foot: 'ack', filedAt: expect.any(Number) })
    })
  }

  it('short holding words with threads_holding_ack off: no news for him, the card says the thread\'s state (kept)', () => {
    const BARE = 'Still weighing the two bins.'
    const t = { ...held(), messages: held().messages.map((m) => ({ ...m, answer: { ...m.answer!, text: BARE } })) } as unknown as OrgThread
    const got = partStandingOf(t, EMPTY, NOW, saved(at(29)), closedPart(BARE))
    expect(got.answer?.ack ?? null).toBeNull()
    expect(got.foot).toBe('kept')
  })

  it('two replies of one thread nine seconds apart: the first card says updated, only the second is his to acknowledge', () => {
    // The second reply's words took the place of the first's under the same message of his.
    const FIRST_AT = at(29)
    const SECOND_AT = new Date(Date.parse(FIRST_AT) + 9_000).toISOString()
    const t = thread([{ id: 'tm-00000000ab53', at: at(30), text: 'Which compost bin do we buy?', answer: { at: SECOND_AT, text: NEW_WORDS } }])
    const first = partStandingOf(t, EMPTY, NOW, saved(FIRST_AT), closedPart(HOLD))
    const second = partStandingOf(t, EMPTY, NOW, { ...saved(FIRST_AT), turnAt: SECOND_AT }, closedPart(NEW_WORDS))
    expect(first).toEqual({ answer: null, foot: 'updated' })
    expect(second).toEqual({ answer: { box: 'tm-00000000ab53', ack: { id: 'tm-00000000ab53', at: SECOND_AT } }, foot: 'ack', filedAt: expect.any(Number) })
    // The second reply as its own row, at its own time: the same.
    expect(partStandingOf(t, EMPTY, NOW, saved(SECOND_AT), closedPart(NEW_WORDS)).foot).toBe('ack')
  })
})

describe('lightBadgeOf: a light card says its own part\'s state, never the thread\'s now', () => {
  const tag = (state: CardTag['state']): CardTag => ({ thread: T_ID, ...(state ? { state } : {}) })
  const thread = (state: string, extra: Record<string, unknown> = {}) => ({ id: T_ID, title: 'Compost', titled: true, state, createdAt: new Date(NOW - 9e6).toISOString(), updatedAt: new Date(NOW - 1e6).toISOString(), messages: [], ...extra }) as unknown as OrgThread

  it('working and waiting: the word and dot the thread badge uses for that state (one table)', () => {
    expect(lightBadgeOf(tag('working'))).toEqual({ group: 'working', label: groupLabel('working'), dot: GROUP_DOT.working })
    expect(lightBadgeOf(tag('waiting'))).toEqual({ group: 'waiting', label: groupLabel('waiting'), dot: GROUP_DOT.waiting })
    // The thread badge of a working thread reads the same word and dot.
    const own = threadBadge(thread('working'), true, NOW)
    expect(own.group).toBe('working')
    expect(lightBadgeOf(tag('working'))).toEqual(own)
  })

  it('on a thread answered before: still the part\'s working word, never the thread\'s', () => {
    const answered = thread('answered', { reply: 'The heap is turned.', replyAt: new Date(NOW - 2e6).toISOString(), by: 'agent' })
    expect(threadBadge(answered, true, NOW).group).not.toBe('working')
    expect(lightBadgeOf(tag('working'))?.label).toBe(threadBadge(thread('working'), true, NOW).label)
  })

  it('a part of any other state, or none: no badge of its own (a full card keeps the thread\'s)', () => {
    for (const state of CARD_STATES.filter((s) => !LIGHT_STATES[s])) expect(lightBadgeOf(tag(state))).toBeNull()
    expect(lightBadgeOf(tag(undefined))).toBeNull()
    expect(lightBadgeOf(undefined)).toBeNull()
  })
})

describe('lightPartOf: a finished part that only says the work goes on is one compact line', () => {
  const SHORT = 'Still turning the compost heap.'
  const LONG = 'x'.repeat(BARE_HOLD_MAX)
  const tag = (state: CardTag['state'], extra: Partial<CardTag> = {}): CardTag => ({ thread: T_ID, ...(state ? { state } : {}), ...extra })
  const done = (t?: CardTag) => ({ closed: true, ...(t ? { tag: t } : {}) })
  const lightStates = CARD_STATES.filter((s) => LIGHT_STATES[s])

  it('the states table places every card state; working and waiting are the light ones', () => {
    expect(Object.keys(LIGHT_STATES).sort()).toEqual([...CARD_STATES].sort())
    expect(lightStates.sort()).toEqual(['waiting', 'working'])
  })

  it('working and waiting with short plain words: light', () => {
    for (const state of lightStates) expect(lightPartOf(done(tag(state)), SHORT)).toBe(true)
  })

  it('words at or over the bare-hold length: a full card', () => {
    expect(lightPartOf(done(tag('working')), LONG)).toBe(false)
    expect(lightPartOf(done(tag('waiting')), LONG.slice(1))).toBe(true)
  })

  it('an update line is news for him: never light', () => {
    expect(lightPartOf(done(tag('working', { update: true })), SHORT)).toBe(false)
  })

  it('every other state, no tag, no state, an unfinished part: a full card', () => {
    for (const state of CARD_STATES.filter((s) => !LIGHT_STATES[s])) expect(lightPartOf(done(tag(state)), SHORT)).toBe(false)
    for (const state of ['answered', 'done', 'needs'] as const) expect(CARD_STATES).toContain(state)
    expect(lightPartOf(done(), SHORT)).toBe(false)
    expect(lightPartOf(done(tag(undefined, { merge: 'th-00000000ab02' })), SHORT)).toBe(false)
    expect(lightPartOf({ closed: false, tag: tag('working') }, SHORT)).toBe(false)
  })

  // A light card prints its words as text: markup there would show raw, so words holding any stay a full card.
  const MARKUP: Array<[string, string]> = [
    ['a line break', 'Still turning the heap.\nThe second pile waits.'],
    ['code', 'Still running `sort-seeds` on the list.'],
    ['emphasis', 'Still turning the **compost** heap.'],
    ['a link', 'Still reading [the seed guide](https://example.com/seeds).'],
    ['an image', 'Still sorting ![the bed](bed.png) out.'],
    ['an HTML tag', 'Still turning the <b>heap</b>.'],
    ['a table', 'Beds | rows still being counted.'],
    ['a bare address', 'Still reading https://example.com/seeds today.'],
    ['a heading', '# Still turning the heap'],
    ['a quote', '> Still turning the heap'],
    ['a dash list item', '- Still turning the heap'],
    ['a star list item', '* Still turning the heap'],
    ['a plus list item', '+ Still turning the heap'],
    ['a numbered list item', '1. Still turning the heap'],
  ]
  for (const [kind, words] of MARKUP) {
    it(`words holding ${kind}: a full card`, () => {
      expect(bareHold(words)).toBe(true)
      expect(plainOneLine(words)).toBe(false)
      expect(lightPartOf(done(tag('working')), words)).toBe(false)
    })
  }

  it('plain short prose, a path in prose and words with a trailing line break: light', () => {
    for (const words of [SHORT, 'Still sorting beds/south.txt by row.', `${SHORT}\n`, 'Waiting for 2 more seed packets.']) {
      expect(plainOneLine(words)).toBe(true)
      expect(lightPartOf(done(tag('working')), words)).toBe(true)
    }
  })

  it('the head\'s word for a thread not read here', () => {
    // Its foot says what is left; its head claims nothing of it.
    expect(elsewhereWord({ gone: true })).toBeNull()
    expect(elsewhereWord({ node: 'task-1', held: true })).toBeNull()
    expect(elsewhereWord({ node: 'task-1' })).toBe(MOVED_WORDS)
    expect(elsewhereWord({})).toBeNull()
  })
})

describe('an answer he took back (takenBackOf)', () => {
  const took = (id: string, min: number, withdrawn: boolean, ask = 'Canes or spirals?') => ({ id, at: `2026-12-20T10:${min}:30.000Z`, text: 'Canes', via: 'chat', took: { ask, needsAt: `2026-12-20T10:${min}:00.000Z` }, delivery: { state: 'dropped', at: `2026-12-20T10:${min}:50.000Z`, ...(withdrawn ? { withdrawn: true } : {}) } })
  const of = (messages: unknown[]) => ({ messages }) as unknown as Parameters<typeof takenBackOf>[0]
  const at = (min: number) => Date.parse(`2026-12-20T10:${min}:00.000Z`)
  it('names the newest one of the card\'s own question, and none for another question or a send that went', () => {
    expect(takenBackOf(of([took('a', 10, true), took('b', 20, true)]), 'Canes or spirals?', [])).toBe('b')
    expect(takenBackOf(of([took('a', 10, false)]), 'Canes or spirals?', [])).toBe('')
    expect(takenBackOf(of([took('a', 10, true)]), 'Which bed first?', [])).toBe('')
    expect(takenBackOf(undefined, undefined, [])).toBe('')
  })
  it('leaves an older card of the thread as he left it: the decision was asked by the newer one', () => {
    expect(takenBackOf(of([took('a', 30, true)]), 'Canes or spirals?', [at(29)])).toBe('')
    expect(takenBackOf(of([took('a', 30, true)]), 'Canes or spirals?', [at(40)])).toBe('a')
  })
})

describe('his choice on a card that did not reach the agent (lostChoiceOf)', () => {
  const ASK = 'Canes or spirals?'
  const at = (min: number) => Date.parse(`2026-12-20T10:${min}:00.000Z`)
  const chose = (key: string, min: number, more: object = {}) => ({ id: `m-${key}`, key, at: `2026-12-20T10:${min}:30.000Z`, text: 'Canes', via: 'chat', took: { ask: ASK, needsAt: `2026-12-20T10:${min}:00.000Z` }, ...more })
  const of = (...messages: unknown[]) => ({ id: 'th-a', messages }) as unknown as Parameters<typeof lostChoiceOf>[0]
  const lost = (queueId: string, text = 'Canes', threadId = 'th-a') => [{ queueId, text, threadId }]

  it('is his last answer to what the card asked, by its id, or by its words once it was sent again', () => {
    expect(lostChoiceOf(of(chose('q1', 10)), ASK, [], lost('q1'))?.queueId).toBe('q1')
    expect(lostChoiceOf(of(chose('q1', 10)), ASK, [], lost('q2'))?.queueId, 'sent again').toBe('q2')
  })

  it('is no other message of his: a Reply, even in the same words, another thread\'s, or one he took back', () => {
    const replied = { id: 'm-q2', key: 'q2', at: '2026-12-20T10:20:00.000Z', text: 'Canes', via: 'chat' }
    expect(lostChoiceOf(of(chose('q1', 10), replied), ASK, [], lost('q2'))).toBeNull()
    expect(lostChoiceOf(of(chose('q1', 10)), ASK, [], lost('q1', 'Canes', 'th-b'))).toBeNull()
    expect(lostChoiceOf(of(chose('q1', 10, { delivery: { state: 'dropped', at: '', withdrawn: true } })), ASK, [], lost('q1'))).toBeNull()
    expect(lostChoiceOf(of(replied), ASK, [], lost('q2')), 'it answered no decision').toBeNull()
  })

  it('leaves an older card of the thread saying what he chose there: the lost one answered the newer card', () => {
    const t = of(chose('q1', 10), chose('q2', 30))
    expect(lostChoiceOf(t, ASK, [at(29)], lost('q2'))).toBeNull()
    expect(lostChoiceOf(t, ASK, [], lost('q2'))?.queueId).toBe('q2')
    // A thread_update asked again a little before the reply that drew the newer card.
    const drawnAfterAsk = at(30) + 15_000
    expect(lostChoiceOf(t, ASK, [drawnAfterAsk], lost('q2')), 'asked before the newer card was drawn, answered on it').toBeNull()
    expect(takenBackOf(of(chose('q1', 10), chose('q2', 30, { delivery: { state: 'dropped', at: '', withdrawn: true } })), ASK, [drawnAfterAsk])).toBe('')
  })
})
