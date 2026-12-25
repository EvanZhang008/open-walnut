/**
 * His pick on the task's own question, which the card only shows (`reportAsk`; src/core/org/thread-report-ask.ts
 * withHeldAsk): the question and its choices are filed as the message his pick answers (thread-requests-write.ts
 * fileHeldAsk). 2026-12-25: such a pick stood on the thread under nothing. Invented garden data.
 */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setOneCard } from '../../../src/core/org/one-card.js'
import { pickNow } from '../../../src/core/org/thread-repick.js'
import { withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'
import { threadStatus } from '../../../src/core/org/thread-status5.js'
import { decisionBack } from '../../../src/core/org/thread-take-back.js'
import { fileMessage } from '../../../src/core/org/threads-model.js'

const T0 = Date.parse('2026-12-24T18:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'ak-1234567890', T = 'th-00000000000a', ASK = 'Oak or ash for the gate?'
type Any = any
const write = (cur: Any, next: Any, min: number): Any => withRequests(cur, next, { node: 'garden', marks: { req: 9, thread: 9 }, at: at(min) }).file
const held = (more: object = {}): Any => {
  const f = { version: 1, taskId: 'garden', threads: [{ id: T, title: 'Gate', state: 'working', by: 'agent', createdAt: at(0), updatedAt: at(5), messages: [{ id: 'tm-00000000000a', at: at(1), text: 'How is the gate?', via: 'chat' }], reportAsk: { id: ID, at: at(5), ask: ASK, options: ['Oak', 'Ash'] }, ...more }] }
  return write(f, f, 6)
}
const pick = (f: Any, id = ID, min = 10, stale = false, text = 'Oak'): Any => write(f, fileMessage(f, { text, via: 'follow-up', threadId: T, at: at(min), key: `k${min}`, delivery: { state: 'pending', at: at(min), via: 'garden' }, answers: { ask_id: id, ...(stale ? { stale: true } : {}) } } as Any).file, min)
const asks = (t: Any): Any[] => t.messages.flatMap((m: Any) => m.replies ?? []).filter((r: Any) => r.askId)

beforeEach(() => setOneCard(true))
afterEach(() => setOneCard(false))

it('is kept with that question and its choices, answered by the pick, once', () => {
  const [t] = pick(held()).threads
  expect(asks(t)).toMatchObject([{ kind: 'ask', at: at(5), text: ASK, ask: ASK, options: ['Oak', 'Ash'], askId: ID, acted: { at: at(10), how: 'choice' } }])
  expect(t.messages.at(-1).reactsTo).toEqual({ req: t.messages[0].req })
  expect(asks(pick(pick(held()), ID, 11).threads[0])).toHaveLength(1)
})

it('taken back before anything read it, the question is there once, not answered', () => {
  const [t] = pick(held()).threads, last = t.messages.at(-1)
  last.delivery = { ...last.delivery, withdrawn: true }
  expect(asks(decisionBack(t)).map((r) => r.acted)).toEqual([undefined])
})

it('a pick on another question, a stale one, or a place with no words files nothing', () => {
  for (const f of [pick(held(), 'ak-0000000009'), pick(held(), ID, 10, true), pick(held({ reportAsk: { id: ID, at: at(5) } }))]) expect(asks(f.threads[0])).toEqual([])
})

it('the task asks again under the same id: the thread needs him again, and his new pick ends it', () => {
  const asking = (min: number): Any => ({ id: 'garden', phase: 'AGENT_COMPLETE', status: 'in_progress', threads_on: true, user_status: { state: 'needs', source: 'session', at: at(min), ask: ASK, decision: { id: ID, key: ID }, actions: [{ kind: 'ask', id: ID, summary: ASK }] } })
  const word = (f: Any, min: number): string[] => { const [t] = withHeldAsk(asking(min), f.threads) as Any[]; return [t.heldAsk ? 'shown' : 'not shown', threadStatus(t, Date.parse(at(60)))] }
  const f = pick(held())
  expect([word(held(), 5), word(f, 5), word(f, 20)]).toEqual([['shown', 'decide'], ['not shown', 'wip'], ['shown', 'decide']])
  expect(word(pick(f, ID, 21), 20)).toEqual(['not shown', 'wip'])
})

it('picked again on the same question asked again: its one message holds the pick that stands', () => {
  const again = (f: Any, more: object = {}, min = 20): Any => ({ ...f, threads: f.threads.map((t: Any) => ({ ...t, state: 'working', reportAsk: { id: ID, at: at(min), ask: ASK, options: ['Oak', 'Ash'], ...more } })) })
  const first = pick(held()), both = pick(again(first), ID, 21, false, 'Ash')
  expect(asks(first.threads[0]).map((r) => r.acted)).toEqual([{ at: at(10), how: 'choice', pick: { label: 'Oak' } }])
  expect(asks(both.threads[0]).map((r) => [r.at, r.acted])).toEqual([[at(5), { at: at(21), how: 'choice', pick: { label: 'Ash' } }]])
  // A stale answer to the first asking changes nothing.
  expect(asks(pick(again(first), ID, 21, true, 'Ash').threads[0])[0].acted.pick).toEqual({ label: 'Oak' })
  // Other choices are another question: each message keeps what he picked from it.
  expect(asks(pick(again(first, { options: ['Oak', 'Elm'] }), ID, 21, false, 'Elm').threads[0]).map((r) => [r.options[1], r.acted.pick.label])).toEqual([['Ash', 'Oak'], ['Elm', 'Elm']])
  // Asked a third time as at first: the newest asking had other choices, so it is one more message, and none loses its pick.
  const elm = pick(again(first, { options: ['Oak', 'Elm'] }), ID, 21, false, 'Elm')
  expect(asks(pick(again(elm, {}, 30), ID, 31, false, 'Ash').threads[0]).map((r) => [r.options[1], r.acted.pick.label])).toEqual([['Ash', 'Oak'], ['Elm', 'Elm'], ['Ash', 'Ash']])
})

it('answered the second time in words of his own: no pick stands, whether the choices were the same or others', () => {
  const again = (f: Any, options: string[]): Any => ({ ...f, threads: f.threads.map((t: Any) => ({ ...t, state: 'working', reportAsk: { id: ID, at: at(20), ask: ASK, options } })) })
  const first = pick(held())
  expect(pickNow(first.threads[0], ID)).toMatchObject({ label: 'Oak', decision: ID })
  // The last: asked on with no pause, so the place keeps its first time; the agent wrote on the thread in between.
  const spoke = { ...first, threads: first.threads.map((t: Any) => ({ ...t, state: 'working', by: 'task:garden', reply: 'Still open: which one?', replyAt: at(18), reply_by: 'task:garden', updatedAt: at(18) })) }
  for (const f of [again(first, ['Oak', 'Ash']), again(first, ['Oak', 'Elm']), spoke]) {
    const [t] = pick(f, ID, 21, false, 'Neither, leave the old gate in.').threads
    expect([pickNow(t, ID), pickNow(t), asks(t).at(-1).acted]).toEqual([undefined, undefined, { at: at(21), how: 'choice' }])
    // What stood before that answer is still told.
    expect(pickNow(t, ID, at(15))?.label).toBe('Oak')
  }
})

it('later words that still carry the id, with nothing asked again, take no pick off; another option does', () => {
  const [t] = pick(pick(held()), ID, 12, false, 'And please before Friday.').threads
  expect([asks(t).map((r) => r.acted), pickNow(t, ID)?.label]).toEqual([[{ at: at(10), how: 'choice', pick: { label: 'Oak' } }], 'Oak'])
  expect(asks(pick(pick(held()), ID, 12, false, 'Ash').threads[0])[0].acted).toEqual({ at: at(12), how: 'choice', pick: { label: 'Ash' } })
})
