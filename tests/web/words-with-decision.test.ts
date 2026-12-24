/**
 * Words and the decision they came with are one message that carries the choices (the user, 2026-12-24): stored once
 * whichever came first, and drawn once, whole, under his question, while it waits and after he chose. Two turns are two
 * messages. The store's own write rule makes every thread here. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { decisionBoxSeen } from '../../src/core/org/choice-reads.js'
import { setReplySaid } from '../../src/core/org/reply-said-switch.js'
import { boxesOfCard } from '../../src/core/org/thread-card-boxes.js'
import { replyKeyOf } from '../../src/core/org/thread-reply-view.js'
import type { ThreadReply } from '../../src/core/org/thread-requests.js'
import { withRequests } from '../../src/core/org/thread-requests-write.js'
import { messageStatus, statusItemsOf } from '../../src/core/org/thread-status5.js'
import { cardView } from '../../src/core/org/thread-view.js'
import type { OrgThread as Stored, ThreadsFile } from '../../src/core/org/threads-model.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { requestBoxes } from '../../web/src/components/org/request-one-answer'

beforeAll(() => { setAnswerBeforeAsk(true); setReplySaid(true) })
afterAll(() => { setAnswerBeforeAsk(false); setReplySaid(false) })

const at = (min: number) => new Date(Date.parse('2026-11-10T09:00:00.000Z') + min * 60_000).toISOString()
const NOW = Date.parse(at(600))
type Loose = Record<string, any>
const Q = 'tm-000000000001'
const WORDS = 'The pear trees are pruned and tied to the new wires.', WAYS = 'Two ways to feed them are open now.'
const BOTH = `${WORDS}\n\n${WAYS}`

/** One write of the store: `next` over the thread, by the turn whose chat row is `row` (his own: none). */
function write(t: Loose, patch: Loose, min: number, row?: string): Loose {
  const file = (x: Loose) => ({ version: 1, taskId: 'orchard', threads: [x] }) as unknown as ThreadsFile
  const next = { ...t, by: row ? 'agent' : 'human', updatedAt: at(min), ...patch }
  const r = withRequests(file(t), file(next), { node: 'orchard', marks: { req: (t.messages ?? []).length + 1, thread: 2 }, at: at(min), ...(row ? { turn: { sid: 's-1', at: at(min), row } } : {}) } as never)
  return structuredClone(r.file.threads[0]) as Loose
}
const asked = () => write({ id: 'th-000000000001', title: 'Orchard', state: 'new', by: 'human', createdAt: at(0), updatedAt: at(0), messages: [], tno: 1 },
  { messages: [{ id: Q, at: at(1), text: 'How are the pears?', via: 'chat' }] }, 1)
const answer = (t: Loose, text: string, min: number, more: Loose = {}) => ({ messages: t.messages.map((m: Loose) => (m.id === Q ? { ...m, answer: { text, at: at(min), part: true, sid: 's-1', ...more } } : m)) })
const ask = (min: number, more: Loose = {}) => ({ state: 'needs', needsAt: at(min), ask: 'Bark or straw?', askId: `ask-${String(min).padStart(12, '0')}`, options: [{ label: 'Bark' }, { label: 'Straw' }], reply: WAYS, replyAt: at(min), reply_sid: 's-1', reply_by: 'agent', ...more })
const replies = (t: Loose): ThreadReply[] => t.messages.flatMap((m: Loose) => m.replies ?? [])
const said = (t: Loose) => replies(t).map((r) => [r.kind, r.text, r.options?.length ?? 0, r.acted?.how])
const statuses = (t: Loose) => statusItemsOf(t as never).filter((x) => x.item.author === 'node').map((x) => messageStatus(x.item, NOW))
const page = (t: Loose) => {
  const b = requestBoxes(boxesOfCard(t as never, cardView(t as never, new Set(), { reply: true }), new Set(), t.state === 'needs', NOW) as never, t as unknown as OrgThread)
  const texts = (bs: readonly { text?: string }[]) => bs.map((x) => x.text ?? '').filter(Boolean)
  return { decision: b.decision?.text, under: b.decision?.messages.map((m) => m.id), open: texts(b.open), earlier: texts(b.earlier) }
}
const choose = (t: Loose, min: number) => {
  const seen = decisionBoxSeen(t as never, new Set())
  return write(t, { state: 'working', messages: [...t.messages.map((m: Loose) => (m.id === seen?.id ? { ...m, readAt: at(min) } : m)), { id: 'tm-000000000002', at: at(min), text: 'Bark', via: 'chat', re: t.askId, answers: { ask_id: t.askId } }] }, min)
}

const ORDERS: Array<[string, () => Loose]> = [
  ['the words, then the decision', () => { const t = asked(), w = write(t, { ...answer(t, WORDS, 5, { msgId: 'r-1' }), state: 'answered' }, 5, 'r-1'); return write(w, ask(6), 6, 'r-1') }],
  ['the decision, then the words', () => { const w = write(asked(), ask(5), 5, 'r-1'); return write(w, answer(w, WORDS, 6, { msgId: 'r-1' }), 6, 'r-1') }],
  ['both in one write', () => { const t = asked(); return write(t, { ...answer(t, WORDS, 5, { msgId: 'r-1' }), ...ask(5) }, 5, 'r-1') }],
]

describe.each(ORDERS)('%s', (_name, made) => {
  it('one message with the choices, his to decide, drawn once under his question', () => {
    const t = made()
    expect(said(t)).toEqual([['ask', BOTH, 2, undefined]])
    expect(statuses(t)).toEqual(['decide'])
    expect(page(t)).toEqual({ decision: BOTH, under: [Q], open: [], earlier: [] })
  })
  it('he chose: one message with his choice, nothing left to read, the words drawn once', () => {
    const t = choose(made(), 9)
    expect(said(t)).toEqual([['ask', BOTH, 2, 'choice']])
    expect(statuses(t)).toEqual(['acknowledged'])
    const p = page(t)
    expect([p.decision, [...p.open, ...p.earlier]]).toEqual([undefined, [BOTH]])
  })
  it('the node takes it back with no newer one: its words are still his to read', () => {
    const t = write(made(), { state: 'working', ask: undefined, askId: undefined, options: undefined, needsAt: undefined }, 9, 'r-2')
    expect(said(t)).toEqual([['answer', BOTH, 2, undefined]])
    expect(statuses(t)).toEqual(['read'])
  })
  it('asked again in a newer message: that one waits on him alone, the old one is read and stays', () => {
    const t = write(made(), ask(9, { ask: 'Bark or leaves?', options: [{ label: 'Bark' }, { label: 'Leaves' }], reply: 'The straw is sold out.' }), 9, 'r-2')
    expect(said(t)).toEqual([['ask', BOTH, 2, 'legacy'], ['ask', 'The straw is sold out.', 2, undefined]])
    expect(statuses(t)).toEqual(['acknowledged', 'decide'])
  })
})

it('"on it" and the decision of one turn are one message', () => {
  const t = asked(), made = write(t, { ...answer(t, 'On it now.', 5, { msgId: 'r-1', interim: true }), ...ask(5) }, 5, 'r-1')
  expect(said(made)).toEqual([['ask', expect.stringContaining('On it now.'), 2, undefined]])
  expect(page(made)).toMatchObject({ open: [], earlier: [] })
})

it('a decision of a later turn is a message of its own, and the words before it stay his to read', () => {
  const t = asked(), w = write(t, { ...answer(t, WORDS, 5, { msgId: 'r-1' }), state: 'answered' }, 5, 'r-1'), made = write(w, ask(7), 7, 'r-2')
  expect(said(made)).toEqual([['answer', WORDS, 0, undefined], ['ask', WAYS, 2, undefined]])
  expect(statuses(made)).toEqual(['read', 'decide'])
  expect(page(made)).toMatchObject({ decision: WAYS, open: [WORDS] })
})

it('words and a decision that are each near the cap are kept whole, as one', () => {
  const long = (w: string) => Array.from({ length: 330 }, (_, i) => `${w} row ${i} is dry and tied to its wire now.`).join('\n\n')
  const t = asked(), a = long('Pear'), b = long('Plum'), w = write(t, { ...answer(t, a, 5, { msgId: 'r-1' }), state: 'answered' }, 5, 'r-1')
  const made = write(w, ask(6, { reply: b.slice(0, 1900), replyWhole: b, replyKey: replyKeyOf(b.slice(0, 1900)) }), 6, 'r-1')
  expect(replies(made)).toHaveLength(1)
  expect(a.length + b.length).toBeGreaterThan(16_000)
  for (const x of [a, b]) expect(replies(made)[0]!.text).toContain(x)
})
