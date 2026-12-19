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
 * thread that has none of its own words. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { drawnOnChatCard, drawnOnFoldedRow, drawnOnNodeCard, drawnOnPoppedCard, headTldrOf, sameWords, type CardDrawn, type HeadThread } from '../../web/src/components/org/thread-tldr'

const TITLE = 'Should the quince be pruned this winter?'
const OPENER = 'The quince by the wall has grown into the path. Its lower branches touch the ground.'
const HIS = 'Should the quince be pruned this winter? It blocks the gate now.'
const ANSWERS = [
  'Yes, prune it in late February. Take out the crossing branches first.',
  'Done: the lower branches are off. The path is clear again.',
]
/** Every sentence of every message on it: none of them may be the line. */
const RAW = [OPENER, HIS, ...ANSWERS].flatMap((x) => x.split(/(?<=[.?!:])\s+/))

const THREADS: Array<{ name: string; t: HeadThread }> = [
  { name: 'his thread, two answers, no summary, closed', t: { title: TITLE, state: 'answered', messages: [{ text: HIS, answer: { text: ANSWERS[0] } }, { text: 'Is it done?', answer: { text: ANSWERS[1] } }] } },
  { name: 'the node\'s thread, an opener and an answer', t: { title: TITLE, state: 'answered', opener: { text: OPENER }, messages: [{ text: HIS, answer: { text: ANSWERS[1] } }] } },
  { name: 'working, his message alone', t: { title: TITLE, state: 'working', messages: [{ text: HIS }] } },
  { name: 'a merge\'s record whose thread has only messages', t: { title: TITLE, state: 'answered', messages: [], went: { first: HIS, answer: ANSWERS[1] } } },
  { name: 'a move\'s pointer whose thread has an opener', t: { title: TITLE, state: 'answered', messages: [], went: { first: OPENER } } },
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
  it('the source keeps no message reader in the head rule', () => {
    const src = headTldrOf.toString()
    expect(src).not.toMatch(/\.opener|\.messages|\.answer/)
  })
})
