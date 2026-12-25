/**
 * Which reply the question a turn's report asks stands on (src/core/org/ask-on-reply.ts), and that what the report said
 * beyond it is kept under it. The turn itself, on a real server: tests/e2e/ask-on-reply.test.ts. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { replyAskedOn, withExplanation } from '../../../src/core/org/ask-on-reply.js'
import { opAskedThisTurn } from '../../../src/core/org/reply-card-op.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'

const T0 = Date.parse('2026-12-25T18:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'ak-1234567890', T = 'th-00000000000a', REPLY = 'Oak lasts forty years, ash ten and costs half.'
type Any = any
const msg = (n: number, min: number, text: string, said: number): Any => ({ id: `tm-00000000000${n}`, at: at(min), text: `Question ${n}?`, via: 'chat', answer: { text, at: at(said) } })
/** A card whose messages are answered as given, numbered as the store does. */
const card = (...messages: Any[]): Any => {
  const f = { version: 1, taskId: 'garden', threads: [{ id: T, title: 'Gate', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(5), messages }] }
  return withRequests(f as Any, f as Any, { node: 'garden', marks: { req: 9, thread: 9 }, at: at(6) } as Any).file
}
/** The turn that asks: the one before it ended at 2, it ended at 5. */
const TURN = { since: at(2), endedMs: Date.parse(at(5)) }
const replies = (f: Any): Any[] => f.threads[0].messages.flatMap((m: Any) => m.replies ?? [])

describe('the reply a question stands on', () => {
  it('is no ask of the next turn, though it goes up after its own turn ended; a thread_update that asks again is', () => {
    const next = { sid: 's1', since: at(5) }, up = { id: T, state: 'needs', needsAt: at(6), reportAskedAt: at(6) } as Any
    expect(opAskedThisTurn(up, next)).toBe(false)
    expect(opAskedThisTurn({ ...up, reportAskedAt: undefined }, next)).toBe(true)
    expect(opAskedThisTurn({ ...up, needsAt: at(7) }, next)).toBe(true)
  })
  it('is the one of the turn that asks', () => {
    expect(replyAskedOn(card(msg(1, 1, REPLY, 5)).threads[0], TURN)).toBe(REPLY)
  })
  it.each<[string, Any]>([
    ['one of an earlier turn', card(msg(1, 0, REPLY, 1))],
    ['one the turn before filed a moment after its end', card(msg(1, 0, REPLY, 2.02))],
    ['one that answers two messages of his', card(msg(1, 1, REPLY, 5), msg(2, 3, REPLY, 5))],
    ['two replies of that turn', card(msg(1, 1, REPLY, 5), msg(2, 3, 'The hinge is mended.', 5.01))],
    ['no reply', card()],
  ])('never %s', (_, f) => { expect(replyAskedOn(f.threads[0], TURN)).toBeUndefined() })
  it('never one he has read', () => {
    const f = card(msg(1, 1, REPLY, 5))
    replies(f)[0].acted = { at: at(6), how: 'ack' }
    expect(replyAskedOn(f.threads[0], TURN)).toBeUndefined()
  })
})

describe('what the report said beyond the reply', () => {
  const asked = (): Any => { const f = card(msg(1, 1, REPLY, 5)); Object.assign(replies(f)[0], { kind: 'ask', ask: 'Oak or ash?', askId: ID }); return f }
  it('is kept under the question, handled, once', () => {
    const f = withExplanation(asked(), T, ID, 'The sawmill closes on Friday.', at(7))
    expect(replies(f)).toMatchObject([{ kind: 'ask', text: REPLY }, { kind: 'update', text: 'The sawmill closes on Friday.', acted: { how: 'done', in: at(5) } }])
    expect(replies(f)[0].acted).toBeUndefined()
    expect(withExplanation(f, T, ID, 'The sawmill closes on Friday.', at(8))).toBe(f)
  })
  it('is not said again when the reply holds it, and stands nowhere without its question', () => {
    const f = asked()
    expect(withExplanation(f, T, ID, 'Oak lasts forty years,  ash ten and costs half.', at(7))).toBe(f)
    expect(withExplanation(f, T, 'ak-0000000009', 'The sawmill closes on Friday.', at(7))).toBe(f)
  })
})
