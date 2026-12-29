/**
 * His "ok, thanks" that an agent marked as asking nothing (ThreadMessage.asksNothing) heads no Request: it is a line of
 * the Request before it, or of the one its box is in (src/core/org/request-groups.ts). Pure; invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { drawnRequests, requestGroups } from '../../../src/core/org/request-groups.js'

type Raw = Record<string, any>
const at = (min: number) => new Date(Date.parse('2026-12-01T08:00:00.000Z') + min * 60_000).toISOString()
const LETTER = ['A', 'B', 'C', 'D']
const his = (n: number, text: string, more: Raw = {}): Raw => ({ id: `tm-00000000000${n}`, at: at(10 * n), text, via: 'chat', req: n, round: LETTER[n - 1], ...more })
const asked = (n: number): Raw => his(n, `Question ${n}?`, { asks: `Part ${n}`, replies: [{ name: `${LETTER[n - 1]}1`, id: `rp-00000000000${n}`, at: at(10 * n + 5), filedAt: at(10 * n + 5), kind: 'answer', from: 'answer', text: `Answer ${n} for the garden.` }] })
const NOTHING = { asksNothing: true }
const thread = (...messages: Raw[]): never => ({ id: 'th-0000000000b1', title: 'The beds', state: 'answered', createdAt: at(0), updatedAt: at(90), messages }) as never
const groups = (t: never) => requestGroups(t).map((g) => [g.ids.map((id) => Number(id.at(-1))), g.times])

describe('a message that asks nothing', () => {
  it('is a line of the Request before it, with no head and no number on the card', () => {
    const t = thread(asked(1), his(2, 'Ok, thanks', NOTHING), asked(3))
    expect(groups(t)).toEqual([[[1, 2], 1], [[3], 1]])
    expect(drawnRequests(t).map((r) => [r.n, r.title])).toEqual([[1, 'Part 1'], [2, 'Part 3']])
  })

  it('not marked, it leans on the one after it, as before', () => {
    expect(groups(thread(asked(1), his(2, 'Ok, thanks'), asked(3)))).toEqual([[[1], 1], [[2, 3], 1]])
  })

  it('two in a row are both in the one before them', () => {
    expect(groups(thread(asked(1), his(2, 'Ok', NOTHING), his(3, 'Thanks', NOTHING)))).toEqual([[[1, 2, 3], 1]])
  })

  it('typed in the box of an older Request, it is in that one', () => {
    expect(groups(thread(asked(1), asked(2), his(3, 'Ok, thanks', { ...NOTHING, re: 'tm-000000000001' })))).toEqual([[[1, 3], 1], [[2], 1]])
  })

  it('with a title or an answer under it, it is a Request of its own', () => {
    expect(groups(thread(asked(1), his(2, 'Ok, thanks', { ...NOTHING, asks: 'Part 2' })))).toEqual([[[1], 1], [[2], 1]])
    expect(groups(thread(asked(1), { ...asked(2), asks: undefined, ...NOTHING }))).toEqual([[[1], 1], [[2], 1]])
  })

  it('first on its thread, with none before it, it leans on the one after it, as before', () => {
    expect(groups(thread(his(1, 'Ok, thanks', NOTHING), asked(2)))).toEqual([[[1, 2], 1]])
  })

  it('after a message of his in no Request (a reaction nobody can place), it is in the Request before that one', () => {
    expect(groups(thread(asked(1), { ...his(2, 'Ok'), req: undefined, reactsTo: { req: 9 } }, his(3, 'Thanks', NOTHING)))).toEqual([[[1, 3], 1]])
  })

  it('what he asked next took its number, as the store gives it: it is in the one before all the same, and the title stays with what he asked', () => {
    const t = thread(asked(1), his(2, 'Ok, thanks', NOTHING), { ...asked(3), req: 2 })
    expect(groups(t)).toEqual([[[1, 2], 1], [[3], 1]])
    expect(requestGroups(t).map((g) => g.head)).toEqual(['tm-000000000001', 'tm-000000000003'])
  })

  it('after words that ask something, of their number, it is with them', () => {
    expect(groups(thread(asked(1), his(2, 'The beds?', { req: 2 }), his(3, 'Thanks', { ...NOTHING, req: 2 })))).toEqual([[[1], 1], [[2, 3], 1]])
  })

  it('two of one number, first on their thread, are each in it once', () => {
    expect(groups(thread(his(1, 'Ok', NOTHING), his(2, 'Thanks', { ...NOTHING, req: 1 })))).toEqual([[[1, 2], 1]])
  })

  describe('where an agent opened the thread', () => {
    const post = { opener: { id: 'op-000000000001', at: at(0), text: 'The beds are dug.', by: 'task:node-1', from: 'node' } }
    const drawn = (...messages: Raw[]) => drawnRequests({ ...(thread(...messages) as object), ...post } as never).map((r) => [r.n, r.ids.filter((id) => id.startsWith('tm-')).map((id) => Number(id.at(-1)))])
    it('the first he said is in the Request of the first post, never in the one after it', () => {
      expect(drawn(his(1, 'Ok, thanks', NOTHING), asked(2))).toEqual([[1, [1]], [2, [2]]])
    })
    it('typed on the first post, it is in that one, whatever Request came between', () => {
      expect(drawn(asked(1), his(2, 'Ok, thanks', { ...NOTHING, re: 'opener' }))).toEqual([[1, [2]], [2, [1]]])
    })
    it('after words he typed on the first post it is in that one with them', () => {
      expect(drawn(his(1, 'And the path?', { re: 'opener' }), his(2, 'Ok, thanks', NOTHING))).toEqual([[1, [1, 2]]])
    })
    it('after a Request of his it is in that one', () => {
      expect(drawn(asked(1), his(2, 'Ok, thanks', NOTHING), asked(3))).toEqual([[1, []], [2, [1, 2]], [3, [3]]])
    })
  })
})
