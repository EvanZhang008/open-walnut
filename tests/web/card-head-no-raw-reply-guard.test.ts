/**
 * A card head never shows a raw sentence of the conversation as its thread's line (web/src/components/
 * org/thread-tldr.ts headTldrOf). 2026-12-19, QA on his data copy: on a task whose closed threads were
 * mostly without a stored `latest`, 10 cards drew, under the title, a sentence that was word for word
 * one of the thread's replies. The user's rule (2026-12-18): a thread has its own one-line TLDR, never a
 * copy of the conversation. The line is its `latest`, its ask while it waits on him, its decision's
 * words, its summary or its own description; a reply keeps no line of its own, so with none of those:
 * no line. Every card kind reads the one rule through its own drawn helper; a merge's record and a
 * move's pointer (`went`) too.
 *
 * Fails when any card kind draws a sentence of an answer, of his message or of the node's opener on a
 * thread that has none of its own words, a summary that is one of those messages filed again included
 * (review r1 of 2026-12-19: src/core/org/thread-reply-view.ts summaryHost stores an answer again as the
 * summary; the line then was the first sentence of the reply drawn below). A merge's record and a move's
 * pointer get their `went` from the server's own rule (src/core/org/thread-went-words.ts wentWordsOf).
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { drawnOnChatCard, drawnOnFoldedRow, drawnOnNodeCard, drawnOnPoppedCard, headTldrOf, sameWords, type CardDrawn, type HeadThread } from '../../web/src/components/org/thread-tldr'
import { wentWordsOf } from '../../src/core/org/thread-went-words'
import type { OrgThread } from '../../src/core/org/threads-model'

const TITLE = 'Should the quince be pruned this winter?'
const OPENER = 'The quince by the wall has grown into the path. Its lower branches touch the ground.'
const HIS = 'Should the quince be pruned this winter? It blocks the gate now.'
const ANSWERS = [
  'Yes, prune it in late February. Take out the crossing branches first.',
  'Done: the lower branches are off. The path is clear again.',
]
/** Every sentence of every message on it: none of them may be the line. */
const RAW = [OPENER, HIS, ...ANSWERS].flatMap((x) => x.split(/(?<=[.?!:])\s+/))

const AT = '2026-12-19T08:00:00.000Z'
const twoAnswers = [{ text: HIS, answer: { text: ANSWERS[0] } }, { text: 'Is it done?', answer: { text: ANSWERS[1] } }]
/** A thread the server reads (its messages with times), for the `went` a record of it is sent. */
const stored = (t: HeadThread): OrgThread => ({ id: 'th-into', createdAt: AT, updatedAt: AT, replyAt: AT, ...t, messages: (t.messages ?? []).map((m, i) => ({ id: `tm-${i}`, at: AT, via: 'chat', text: m.text, ...(m.answer ? { answer: { at: AT, text: m.answer.text } } : {}) })), ...(t.opener ? { opener: { text: t.opener.text, at: AT, from: 'chat', by: 'agent' } } : {}) } as unknown as OrgThread)
/** A merge's record of `into`, its words as the list route sends them. */
const recordOf = (into: HeadThread): HeadThread => {
  const went = wentWordsOf(stored(into))
  return { title: TITLE, state: 'answered', messages: [], ...(went ? { went } : {}) }
}
const ON_ITS_OWN: Array<{ name: string; t: HeadThread }> = [
  { name: 'his thread, two answers, no summary, closed', t: { title: TITLE, state: 'answered', messages: twoAnswers } },
  { name: 'the node\'s thread, an opener and an answer', t: { title: TITLE, state: 'answered', opener: { text: OPENER }, messages: [{ text: HIS, answer: { text: ANSWERS[1] } }] } },
  { name: 'working, his message alone', t: { title: TITLE, state: 'working', messages: [{ text: HIS }] } },
  // Review r1: the stored summary is an answer stored again (summaryHost), at any time, or a part of a chat reply (replyIs), or the node's first post.
  { name: 'its summary the first answer stored again', t: { title: TITLE, state: 'answered', messages: twoAnswers, reply: ANSWERS[0] } },
  { name: 'its summary the newest answer stored again', t: { title: TITLE, state: 'answered', messages: twoAnswers, reply: ANSWERS[1] } },
  { name: 'its summary a part of a chat reply', t: { title: TITLE, state: 'answered', messages: twoAnswers, reply: 'Take out the crossing branches first.', replyIs: 'reply' } },
  { name: 'its summary the node\'s first post stored again', t: { title: TITLE, state: 'answered', opener: { text: OPENER }, messages: [], reply: OPENER } },
]
const THREADS: Array<{ name: string; t: HeadThread }> = [
  ...ON_ITS_OWN,
  // A merge's record and a move's pointer read alike (`went`, thread-tldr.ts wentThread).
  ...ON_ITS_OWN.map(({ name, t }) => ({ name: `a merge's record or move's pointer of: ${name}`, t: recordOf(t) })),
]

/** Each card kind's drawn list, as that card makes it (OrgThreads.tsx, PoppedThreadCard.tsx, chat-thread-card.tsx, thread-fold.tsx, MergedThreadRow.tsx). */
const KINDS: Array<{ kind: string; drawn: () => CardDrawn }> = [
  { kind: 'node card, boxed', drawn: () => drawnOnNodeCard({ boxes: { decision: null, open: ANSWERS.map((text) => ({ text })) } }) },
  { kind: 'node card, plain', drawn: () => drawnOnNodeCard({}) },
  { kind: 'node card, folded in Watching', drawn: () => drawnOnNodeCard({ folded: true }) },
  { kind: 'popped card', drawn: () => drawnOnPoppedCard({ boxes: { decision: null, open: ANSWERS.map((text) => ({ text })) } }) },
  { kind: 'chat card, full', drawn: () => drawnOnChatCard({ words: ANSWERS[1] }) },
  { kind: 'chat card, light', drawn: () => drawnOnChatCard({ words: null }) },
  { kind: 'folded row', drawn: () => drawnOnFoldedRow() },
]

const CASES = THREADS.flatMap((th) => KINDS.map((k) => ({ ...th, ...k, label: `${k.kind}: ${th.name}` })))

describe('no card head shows a raw reply sentence as its line', () => {
  it.each(CASES)('$label', ({ t, drawn }) => {
    const line = headTldrOf(t, { drawn: drawn() })
    for (const s of RAW) expect(sameWords(line, s), `the line "${line}" is a message's sentence`).toBe(false)
    expect(line).toBe(null)
  })
  it.each(KINDS)('$kind: the thread\'s own words still make the line (its summary, its description, its latest)', ({ drawn }) => {
    const t = THREADS[0]!.t
    expect(headTldrOf({ ...t, reply: 'Pruned in February. The path is clear.' }, { drawn: drawn() })).toBe('Pruned in February.')
    expect(headTldrOf({ ...t, description: 'Keep the gate path clear of the quince.' } as HeadThread, { drawn: drawn() })).toBe('Keep the gate path clear of the quince.')
    expect(headTldrOf({ ...t, latest: 'Quince pruned, path clear' }, { drawn: drawn() })).toBe('Quince pruned, path clear')
  })
  it.each(KINDS)('$kind: a summary in its own words beside answers is the line, on the thread and on its merge\'s record', ({ drawn }) => {
    const t: HeadThread = { title: TITLE, state: 'answered', messages: twoAnswers, reply: 'Pruned in February. The path is clear.' }
    expect(headTldrOf(t, { drawn: drawn() })).toBe('Pruned in February.')
    expect(headTldrOf(recordOf(t), { drawn: drawn() })).toBe('Pruned in February.')
    expect(headTldrOf(recordOf({ title: TITLE, state: 'answered', messages: twoAnswers, description: 'Keep the gate path clear of the quince.' }), { drawn: drawn() })).toBe('Keep the gate path clear of the quince.')
  })
  /**
   * A card waiting on his decision always says what he decides (review r1 of 2026-12-19): its ask's
   * line, unless that is word for word the title (then the decision box asks it).
   */
  it.each([
    { kind: 'node card, boxed decision', drawn: () => drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: {} }) },
    { kind: 'popped card, boxed decision', drawn: () => drawnOnPoppedCard({ ask: null, boxes: { decision: {}, open: [] } }) },
    { kind: 'folded row', drawn: () => drawnOnFoldedRow() },
  ])('$kind: a needs card keeps its ask\'s line though it nearly says the title, and never the title itself', ({ drawn }) => {
    const t: HeadThread = { title: 'Mulch the rose beds', state: 'needs', ask: 'Mulch the rose beds, shall I go ahead?', messages: [] }
    expect(headTldrOf(t, { drawn: drawn() })).toBe('Mulch the rose beds, shall I go ahead?')
    expect(headTldrOf({ ...t, ask: 'Mulch the rose beds' }, { drawn: drawn() })).toBe(null)
    // The held ask a card passes, the same rule.
    expect(headTldrOf({ title: t.title, state: 'answered', messages: [] }, { drawn: drawn(), ask: 'So, mulch the rose beds now?' })).toBe('So, mulch the rose beds now?')
  })
  it('the source keeps no message reader in the head rule', () => {
    const src = headTldrOf.toString()
    expect(src).not.toMatch(/\.opener|\.messages|\.answer/)
  })
})
