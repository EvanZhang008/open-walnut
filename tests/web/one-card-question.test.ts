import { expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { leftAfter, leftByReply } from '../../web/src/components/org/one-card-question'
import type { Conversation } from '../../web/src/components/org/thread-time-model'
import { drewLess } from '../../src/core/org/box-ref'

const at = (min: number) => `2027-01-01T10:${String(min).padStart(2, '0')}:00.000Z`
const ask = (n: number, min: number, o: object = {}) => ({ id: `rp-0000000000a${n}`, name: `A${n}`, at: at(min), filedAt: at(min), kind: 'ask', from: 'ask', text: `About bed ${n}`, ask: `Dig bed ${n}?`, askId: `ak-0000000000a${n}`, options: ['Yes', 'No'], undecided: true, keptOpen: at(min), ...o })
const req = (n: number, replies: object[]) => ({ id: `tm-0000000000a${n}`, at: at(1), text: `bed ${n}`, via: 'chat', req: n, round: 'A', replies })
const thread = (messages: object[]) => ({ id: 'th-0000000000a1', title: 'The beds', state: 'answered', createdAt: at(0), updatedAt: at(30), messages }) as unknown as OrgThread
const card = (...messages: object[]) => ({ b: { messages } }) as unknown as Conversation
const one = req(1, [ask(1, 10), ask(2, 12)]), other = req(2, [ask(3, 11)]), t = thread([one, other])

it('a Reply of a Request leaves no question open, and one about a question of it every other (leftByReply)', () => {
  expect(leftByReply(t)).toEqual([])
  expect(leftByReply(t, false, 'rp-0000000000a1')).toEqual(['rp-0000000000a2', 'rp-0000000000a3'])
  expect(leftByReply(t, true)).toHaveLength(3)
})

it('the card stays for a question of its own Request that his words left, and for none of another Request (leftAfter)', () => {
  const said = { at: at(20), drewTo: at(15) }
  expect(leftAfter(t, card(one), said), 'he had both before him').toBe(false)
  expect(leftAfter(t, card(one), { ...said, leaves: ['rp-0000000000a2'] })).toBe(true)
  expect(leftAfter(t, card(one), { ...said, leaves: ['rp-0000000000a3'] }), 'another Request').toBe(false)
  expect(leftAfter(t, card(one), { ...said, drewTo: drewLess(at(15), ['rp-0000000000a2']) }), 'never on his screen').toBe(true)
  expect(leftAfter(t, card(one), { ...said, drewTo: drewLess(at(15), ['rp-0000000000a3']) }), 'of another Request').toBe(false)
  const late = req(1, [ask(1, 10), ask(2, 12, { filedAt: at(16) })])
  expect(leftAfter(thread([late]), card(late), said), 'filed after his card was drawn').toBe(true)
})
