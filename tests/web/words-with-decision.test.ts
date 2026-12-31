/**
 * Words and the decision they came with are one message that carries the choices, so no text shows twice: stored once
 * whichever came first, and drawn once, whole, under the user's question, while it waits and after the user chose. Two
 * turns are two messages. The store's own write rule makes every thread here. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { decisionBoxSeen } from '../../src/core/org/choice-reads.js'
import { earlierAsksOf } from '../../src/core/org/ask-earlier.js'
import { boxesOfCard } from '../../src/core/org/thread-card-boxes.js'
import { replyKeyOf } from '../../src/core/org/thread-reply-view.js'
import type { ThreadReply } from '../../src/core/org/thread-requests.js'
import { withRequests } from '../../src/core/org/thread-requests-write.js'
import { messageStatus, statusItemsOf } from '../../src/core/org/thread-status5.js'
import { cardView, setAnswerReplacedRead, setReadsNothingRead } from '../../src/core/org/thread-view.js'
import type { OrgThread as Stored, ThreadsFile } from '../../src/core/org/threads-model.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { requestBoxes } from '../../web/src/components/org/request-one-answer'
import { seeded } from '../helpers/made-up-threads'

beforeAll(() => { setAnswerBeforeAsk(true) })
afterAll(() => { setAnswerBeforeAsk(false) })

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
  it.each([['in other words', {}], ['while the card still waits, so with the time of the first', { needsAt: at(5) }]])('asked again %s: the new one waits on him, the old one lost its choices alone and its words are his to read', (_how, more) => {
    const anew = { ask: 'Bark or leaves?', options: [{ label: 'Bark' }, { label: 'Leaves' }], reply: 'The straw is sold out.', ...more }
    const t = write(made(), ask(9, anew), 9, 'r-2')
    expect(said(t)).toEqual([['answer', BOTH, 2, undefined], ['ask', 'The straw is sold out.', 2, undefined]])
    expect(statuses(t)).toEqual(['read', 'decide'])
    expect(page(t)).toMatchObject({ decision: 'The straw is sold out.', open: [BOTH] })
    // And a third time: the first words are no words of it.
    const third = write(t, ask(12, { ...anew, ask: 'Bark or hay?', reply: 'The leaves are wet.' }), 12, 'r-3')
    expect(said(third).map((x) => x[1])).toEqual([BOTH, 'The straw is sold out.', 'The leaves are wet.'])
    expect(statuses(third)).toEqual(['read', 'acknowledged', 'decide'])
  })
  it('the same decision put again with another draft of its words: the page draws the new one to decide on, and the first, all he was told under his message, stays his to read', () => {
    // The rules of a live page, which this file's other cases do without.
    setReadsNothingRead(() => true); setAnswerReplacedRead(() => true)
    onTestFinished(() => { setReadsNothingRead(() => false); setAnswerReplacedRead(() => false) })
    const t = made(), DRAFT = 'Bark is in the shed, straw is sold out.'
    const again = write(t, { ...ask(9, { reply: DRAFT, askId: t.askId }), needsAt: t.needsAt }, 9, 'r-2')
    // No code judges whether those words answered him, so they are a message of their own till he acts (ask-wordings.ts answersWithAsk).
    expect(said(again)).toEqual([['answer', BOTH, 2, undefined], ['ask', DRAFT, 2, undefined]])
    expect(statuses(again)).toEqual(['read', 'decide'])
    expect(page(again)).toMatchObject({ decision: DRAFT, open: [], earlier: [BOTH] })
    // The line under the new words says that he has not read them.
    expect(earlierAsksOf(again as never).map((v) => [v.text, v.unread])).toEqual([[BOTH, true]])
    expect(replies(again)[0]!.acted).toBeUndefined()
    expect(statusItemsOf(again as never).find((x) => x.reply?.r.text === BOTH)?.ended).toBeUndefined()
  })
  it('he read them first and wrote nothing since: no line for them', () => {
    const t = made(), read = { ...t, messages: t.messages.map((m: Loose) => ({ ...m, ...(m.replies ? { replies: m.replies.map((r: Loose) => ({ ...r, acted: { at: at(7), how: 'ack', by: 'human' } })) } : {}) })) }
    const again = write(read, { ...ask(9, { reply: 'Bark is in the shed.', askId: t.askId }), needsAt: t.needsAt }, 9, 'r-2')
    expect(earlierAsksOf(again as never)).toEqual([])
  })
  it.each([
    ['his words read them: nothing says unread', false], ['the question was kept open past his words and he read nothing of it: unread', true],
  ])('he writes under it, then the same question comes with other words (%s): the first are behind its line, never a message of their own beside it', (_how, kept) => {
    setReadsNothingRead(() => true); setAnswerReplacedRead(() => true)
    onTestFinished(() => { setReadsNothingRead(() => false); setAnswerReplacedRead(() => false) })
    const t = made(), gone = { state: 'working', ask: t.ask, askId: undefined, options: undefined, needsAt: undefined }
    // The write that files his words marks the decision's own box, as his choice does.
    const seen = decisionBoxSeen(t as never, new Set())
    let wrote = write(t, { ...gone, messages: [...t.messages.map((m: Loose) => (!kept && m.id === seen?.id ? { ...m, readAt: at(8) } : m)), { id: 'tm-000000000003', at: at(8), text: 'Is the ladder back?', via: 'chat' }] }, 8)
    if (kept) wrote = { ...wrote, messages: wrote.messages.map((m: Loose) => ({ ...m, ...(m.replies ? { replies: m.replies.map(({ acted: _a, ...r }: Loose) => ({ ...r, keptOpen: at(8) })) } : {}) })) }
    const again = write(wrote, ask(9, { reply: 'Yes, it is back.' }), 9, 'r-2')
    expect(statuses(again)).toEqual(['acknowledged', 'decide'])
    expect(replies(again)[0]!.acted?.how).toBe(kept ? 'legacy' : 'reply')
    expect(earlierAsksOf(again as never).map((v) => [v.text, !!v.unread])).toEqual([[BOTH, kept]])
    expect(page(again)).toMatchObject({ decision: 'Yes, it is back.', open: [] })
  })
  it('he writes of something else, then the node goes on: its words are still his to read', () => {
    const t = made(), wrote = write(t, { messages: [...t.messages, { id: 'tm-000000000003', at: at(8), text: 'Is the ladder back?', via: 'chat' }] }, 8)
    const on = write(wrote, { state: 'working', ask: undefined, askId: undefined, options: undefined, needsAt: undefined }, 9, 'r-2')
    expect([said(on)[0], statuses(on)[0]]).toEqual([['answer', BOTH, 2, undefined], 'read'])
  })
  it('the node closes the card and it opens again without the question: its words are still his to read', () => {
    const gone = { ask: undefined, askId: undefined, options: undefined, needsAt: undefined }
    const shut = write(made(), { closed: { at: at(9), by: 'agent', how: 'done' } }, 9, 'r-2'), open = write(shut, { closed: undefined, state: 'working', ...gone }, 10, 'r-3')
    expect(statuses(open)).toEqual(['read'])
  })
})

it('joined into a card that waits on another question: its words are still his to read', () => {
  const from = ORDERS[2]![1](), into = { ...write({ ...asked(), id: 'th-000000000002', tno: 2, messages: [{ id: 'tm-000000000020', at: at(2), text: 'And the plums?', via: 'chat', req: 9, round: 'A' }] }, ask(7, { ask: 'Net or no net?', reply: 'The plums need a net or luck.' }), 7, 'r-7') }
  const cur = { version: 1, taskId: 'orchard', threads: [into, from] }, moved = from.messages.map((m: Loose) => ({ ...m, mergedFrom: from.id, mergedAt: at(9) }))
  const next = { ...cur, threads: [{ ...into, messages: [...moved, ...into.messages], updatedAt: at(9) }, { ...from, messages: [], mergedInto: into.id, closed: { at: at(9), by: 'agent', how: 'merged' } }] }
  const t = withRequests(cur as never, next as never, { node: 'orchard', marks: { req: 20, thread: 3 }, at: at(9) } as never).file.threads[0] as Loose
  expect(said(t).map((x) => [x[0], x[1]])).toEqual([['answer', BOTH], ['ask', 'The plums need a net or luck.']])
  expect(statuses(t).sort()).toEqual(['decide', 'read'])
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

it('whatever is written after it, with no act of his: words he was told are to read, or stand in the decision that waits', () => {
  const random = seeded(3), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!
  const GONE = { ask: undefined, askId: undefined, options: undefined, needsAt: undefined }
  let withWords = 0, over = 0
  for (let i = 0; i < 300; i++) {
    let t = asked(), min = 5, his = 1
    const told: string[] = [], log: string[] = []
    for (let k = 0; k < 8; k++, min += 5) {
      const row = `r-${i}-${k}`, words = `Row ${k} of bed ${i} is dug and raked.`, last = t.messages.at(-1) as Loose
      const slot = { messages: t.messages.map((m: Loose) => (m === last ? { ...m, answer: { text: words, at: at(min), part: true, sid: 's-1', msgId: row } } : m)) }
      const anew = ask(min + 1, { ask: `Bark or straw for bed ${k}?`, reply: `Bed ${k} can take two things.`, ...(t.state === 'needs' && random() < 0.5 ? { needsAt: t.needsAt } : {}), ...(random() < 0.3 && t.askId ? { askId: t.askId } : {}) })
      const act = pick(['told', 'turn', 'turn', 'once', 'ask', 'on', 'his', 'his', 'answered'])
      log.push(act)
      if (['told', 'turn', 'once', 'answered'].includes(act) && last.answer) continue
      if (act === 'told') t = write(t, { ...slot, ...(t.state === 'needs' ? {} : { state: 'working' }) }, min, row)
      if (act === 'answered') t = write(t, { ...slot, state: 'answered', ...GONE }, min, row)
      if (act === 'turn') { t = write(t, slot, min, row); t = write(t, anew, min + 1, row) }
      if (act === 'once') t = write(t, { ...slot, ...anew }, min, row)
      if (act === 'ask') t = write(t, anew, min + 1, row)
      if (act === 'on') t = write(t, { state: pick(['working', 'answered']), ...GONE }, min, row)
      if (act === 'his') t = write(t, { messages: [...t.messages, { id: `tm-${String(100 + ++his).padStart(12, '0')}`, at: at(min), text: `And bed ${k}, is it ready?`, via: 'chat' }] }, min)
      if (['told', 'turn', 'once', 'answered'].includes(act)) told.push(words)
      const items = statusItemsOf(t as never).filter((x) => x.item.author === 'node' && ['read', 'decide'].includes(messageStatus(x.item, NOW))).map((x) => x.key)
      const his_ = replies(t).filter((r) => items.includes(r.id)).map((r) => r.text)
      // His own later words read an answer there by an older rule: only what he wrote nothing after is held here.
      for (const w of told) if (!replies(t).some((r) => r.text.includes(w) && r.acted && !['legacy'].includes(r.acted.how))) expect(his_.some((x) => x.includes(w)), `${i}: ${log.join(' ')}: ${w}`).toBe(true)
    }
    withWords += replies(t).filter((r) => r.kind === 'ask' && r.from === 'answer').length
    over += replies(t).filter((r) => r.kind === 'answer' && !!r.ask).length
  }
  expect(withWords).toBeGreaterThan(20)
  expect(over).toBeGreaterThan(20)
})
