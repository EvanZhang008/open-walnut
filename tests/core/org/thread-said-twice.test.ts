/**
 * One said twice (src/core/org/thread-said-twice.ts), through the store's own write rule. A question put again before he
 * acted on it or wrote is the same message, which takes the choices asked now; after his act or his words, and once it is
 * over, it is a new one. Words are filed as they come: no answer is held back because the same words stand elsewhere.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'
import { hisTimes, sameQuestion, saidTwice } from '../../../src/core/org/thread-said-twice.js'

beforeAll(() => { setAnswerBeforeAsk(true) })
afterAll(() => { setAnswerBeforeAsk(false) })

type Loose = Record<string, any>
const at = (s: number) => new Date(Date.parse('2026-11-10T09:00:00.000Z') + s * 1000).toISOString()
const PART = 'The pear trees along the wall are pruned and tied.', FULL = `${PART} The plums wait for a dry day.`
const ONE = 'tm-000000000001', TWO = 'tm-000000000002'

function write(t: Loose, patch: Loose, s: number, row?: string, more: Loose = {}): Loose {
  const file = (x: Loose) => ({ version: 1, taskId: 'garden', threads: [x] })
  const next = { ...t, by: row ? 'agent' : 'human', updatedAt: at(s), ...patch }
  return structuredClone(withRequests(file(t) as never, file(next) as never, { node: 'garden', marks: { req: 20, thread: 2 }, at: at(s), ...(row ? { turn: { sid: 's-1', at: at(s), row } } : {}), ...more } as never).file.threads[0]) as Loose
}
const his = (id: string, s: number) => ({ id, at: at(s), text: `How is bed ${id.slice(-1)}?`, via: 'chat', req: 1, round: 'A' })
const asked = (...ids: string[]): Loose => write({ id: 'th-000000000001', title: 'Beds', state: 'new', by: 'human', createdAt: at(0), updatedAt: at(0), messages: [], tno: 1 }, { messages: ids.map((id, i) => his(id, 1 + i)) }, 3)
const nodes = (t: Loose): Loose[] => t.messages.flatMap((m: Loose) => m.replies ?? [])
const acted = (t: Loose, how: string, s: number): Loose => ({ ...t, messages: t.messages.map((m: Loose) => (m.replies ? { ...m, replies: m.replies.map((r: Loose) => ({ ...r, acted: { at: at(s), how } })) } : m)) })

const Q = 'Shall the plum trees be moved behind the wall before the frost?', WHY = 'Two branches broke in the last storm.'
const opts = (...labels: string[]) => labels.map((label) => ({ label }))
const ask = (over: Loose = {}): Loose => ({ state: 'needs', needsAt: at(10), ask: Q, reply: Q, replyAt: at(10), askId: 'ak-1111111111', options: opts('Move them', 'Leave them'), ...over })
const put = (over: Loose = {}): Loose => write(asked(ONE), ask(over), 10, 'r-1')

describe('a question put again before he acted on it or wrote', () => {
  it.each<[string, Loose, Loose, string[]]>([
    ['the same', {}, {}, ['Move them', 'Leave them']],
    ['with another id', {}, { askId: 'ask-22222222' }, ['Move them', 'Leave them']],
    ['with its choices in another order', {}, { options: opts('Leave them', 'Move them') }, ['Leave them', 'Move them']],
  ])('%s: one message, still his to answer, with its first time', (_name, first, then, labels) => {
    const before = put(first), t = write(before, ask(then), 200, 'r-2'), [r] = nodes(t)
    expect(nodes(t)).toHaveLength(1)
    expect([r!.name, r!.kind, r!.acted, r!.options ?? [], r!.askId]).toEqual(['A1', 'ask', undefined, labels, then.askId ?? 'ak-1111111111'])
    expect([r!.text, r!.at, t.needsAt]).toEqual([nodes(before)[0]!.text, nodes(before)[0]!.at, before.needsAt])
  })
  // `kept`: its words were the first he was told under his message and the new asking does not say them, so they are his to read still.
  it.each<[string, Loose, Loose, 'kept'?]>([
    ['with other choices', {}, { options: opts('Move them now', 'Leave them') }],
    ['with another id and fewer choices', {}, { askId: 'ask-22222222', options: opts('Leave them') }],
    ['with no choices any more', {}, { options: undefined }],
    ['with why, and other choices', {}, { reply: `${WHY}\n\n${Q}`, options: opts('Yes', 'No') }],
    ['without the why it came with', { reply: `${WHY}\n\n${Q}` }, { options: opts('Yes', 'No') }, 'kept'],
  ])('%s: a new message with its own time, the one before it over; the thread waits on him since the first', (_name, first, then, kept) => {
    const before = put(first), t = write(before, ask(then), 200, 'r-2'), [old, now] = nodes(t)
    expect(nodes(t)).toHaveLength(2)
    expect([old!.kind, old!.at, old!.acted?.how, old!.options, old!.text]).toEqual([kept ? 'answer' : 'ask', nodes(before)[0]!.at, kept ? undefined : 'legacy', nodes(before)[0]!.options, nodes(before)[0]!.text])
    expect([now!.at, now!.filedAt, now!.acted, now!.kind, now!.options]).toEqual([at(200), at(200), undefined, 'ask', then.options === undefined && 'options' in then ? undefined : then.options.map((o: Loose) => o.label)])
    expect(t.needsAt).toBe(before.needsAt)
  })
})

describe('a new question', () => {
  const again = (t: Loose, over: Loose = {}) => write(t, ask({ askId: 'ask-22222222', options: opts('Yes', 'No'), ...over }), 200, 'r-2')
  it('he read it, or chose, before it was put again', () => {
    for (const how of ['ack', 'choice']) expect(nodes(again(acted(put(), how, 100))), how).toHaveLength(2)
  })
  it('he wrote before it was put again, to this or to another request', () => {
    expect(nodes(again(write(put(), { messages: [...put().messages, his(TWO, 100)] }, 100)))).toHaveLength(2)
    expect(nodes(again(write(put(), { messages: [...put().messages, { ...his(TWO, 100), req: 2 }] }, 100)))).toHaveLength(2)
  })
  it('it was taken back, or a result came since: an ended question is never taken for one that waits', () => {
    const back = write(put(), { state: 'wip', askId: undefined, needsAt: undefined, ask: undefined, options: undefined }, 100, 'r-1b')
    expect(nodes(again(back)).map((r) => r.acted?.how)).toEqual(['legacy', undefined])
    const t = put()
    t.messages[0].replies.push({ name: 'A2', at: at(100), filedAt: at(100), kind: 'answer', text: PART, from: 'answer' })
    expect(nodes(again(t)).map((r) => r.kind)).toEqual(['ask', 'answer', 'ask'])
  })
  it('other words: another question, and the one before, not answered, waits on', () => {
    const t = again(put(), { ask: 'Which colour for the gate?', reply: 'Which colour for the gate?' })
    expect(nodes(t).map((r) => [r.text, r.acted?.how])).toEqual([[Q, undefined], ['Which colour for the gate?', undefined]])
  })
})

describe('words are filed as they come', () => {
  const TELLS = { said: [{ thread: 'th-000000000001', kind: 'update', told: true }] }
  const slot = (t: Loose, id: string, text: string, s: number, row: string, more: Loose = {}) => write(t, { state: 'answered', messages: t.messages.map((m: Loose) => (m.id === id ? { ...m, answer: { text, at: at(s), part: true, sid: 's-1', msgId: row } } : m)) }, s, row, more)
  const unread = (t: Loose) => nodes(t).filter((r) => !r.acted).map((r) => r.text)
  it('told of one message of his, then the answer to another: the answer is his to read', () => {
    const told = slot(asked(ONE, TWO), TWO, PART, 10, 'r-1', TELLS)
    expect(unread(told)).toEqual([])
    expect(unread(slot(told, ONE, PART, 12, 'r-2'))).toEqual([PART])
  })
  it('a line that says a result again and goes on leaves the result where it answers', () => {
    const t = slot(slot(asked(ONE, TWO), ONE, PART, 10, 'r-1'), TWO, `${PART} Now I look at the gate.`, 12, 'r-2', TELLS)
    expect(t.messages.map((m: Loose) => (m.replies ?? []).map((r: Loose) => [r.text, !!r.told]))).toEqual([[[PART, false]], [[`${PART} Now I look at the gate.`, true]]])
  })
  it('the words of a question that is over, then said as an answer: the answer is his to read', () => {
    const t = write(asked(ONE, TWO), ask(), 10, 'r-1')
    expect(unread(slot(t, ONE, Q, 70, 'r-2'))).toEqual([Q])
  })
})

it('the rule itself', () => {
  const said = (text: string, s: number) => ({ text, at: at(s) })
  expect(saidTwice(said(PART, 10), said(FULL, 12), [at(5), at(20)])).toBe('duplicate')
  expect(saidTwice(said(FULL, 12), said(FULL, 10), [])).toBe('duplicate')
  expect(saidTwice(said(PART, 10), said(FULL, 14), [at(12)])).toBe('his_between')
  expect(saidTwice(said(PART, 12), said(FULL, 10), [])).toBe('short_after_long')
  expect(saidTwice(said('The gate is shut.', 10), said(FULL, 12), [])).toBeNull()
  expect(sameQuestion({ text: Q, ask: Q }, { text: `${WHY}\n\n${Q}`, ask: Q })).toBe(true)
  expect(sameQuestion({ text: Q }, { text: `${WHY}\n\n${Q}` })).toBe(false)
  expect(sameQuestion({ text: Q, ask: 'Move the plums?' }, { text: Q, ask: Q })).toBe(false)
  expect(sameQuestion({ text: Q, ask: Q }, { text: Q, ask: 'Move the plums?' })).toBe(true)
  // Marks a write put there by itself are no act of his.
  const by = (how: string) => ({ acted: { at: at(3), how } })
  expect(hisTimes([{ at: at(1) }], [by('ack'), by('legacy'), by('told'), by('done'), {}])).toEqual([at(1), at(3)])
})
