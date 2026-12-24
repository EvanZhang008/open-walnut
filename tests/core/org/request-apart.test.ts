/** A question joined to an earlier one by mistake, taken out on its thread and put back (src/core/org/request-apart.ts). */
import { describe, expect, it } from 'vitest'
import { withinThread } from '../../../src/core/org/request-apart.js'
import { withRequestWords } from '../../../src/core/org/request-words-write.js'
import { requestHomes } from '../../../src/core/org/thread-requests-said.js'
import { headsOf } from '../../../src/core/org/same-question.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const thread = (more: Record<string, unknown> = {}) => ({
  id: 'th-00000000ab01', title: 'Tulips', state: 'answered',
  messages: [{ id: 'm1', req: 1 }, { id: 'm2', req: 2, sameAs: 'm1' }, { id: 'm3', req: 3, sameAs: 'm2' }, { id: 'm4', req: 4, reactsTo: { req: 3 } }],
  ...more,
}) as unknown as OrgThread
const heads = (t: OrgThread) => Object.fromEntries(headsOf(t.messages as never))

describe('a question taken out of the one it was joined to', () => {
  it('leaves alone: the one joined through it stays with the first', () => {
    const out = withinThread(thread(), 'm2', 'apart')
    expect(heads(out)).toEqual({ m1: 'm1', m3: 'm1' })
  })
  it('goes back where it was', () => {
    const t = thread()
    expect(heads(withinThread(withinThread(t, 'm3', 'apart'), 'm3', 'back'))).toEqual(heads(t))
  })
  it('the first one, his thanks and a closed thread are refused; one alone already is as it was', () => {
    expect(() => withinThread(thread(), 'm1', 'apart')).toThrow(/asked it first/)
    expect(() => withinThread(thread(), 'm4', 'apart')).toThrow(/no question/)
    expect(() => withinThread(thread({ closed: { how: 'acked', at: 'x', by: 'human' } }), 'm2', 'apart')).toThrow(/closed/)
    const out = withinThread(withinThread(thread(), 'm3', 'apart'), 'm2', 'apart')
    expect(withinThread(out, 'm3', 'apart')).toBe(out)
  })
  it('the agent saying it again does not join it back: his word stands', () => {
    const line = (t: OrgThread) => withRequestWords(t, { thread: t.id, same: [1] } as never, () => true, () => requestHomes([t]))
    const base = thread({ messages: [{ id: 'm1', req: 1 }, { id: 'm2', req: 2, sameAs: 'm1' }] })
    const again = line(withinThread(base, 'm2', 'apart'))
    expect(heads(again.t), 'grouped with nothing').toEqual({})
    expect(again.refused.map((r) => r.code)).toEqual(['apart'])
    expect(heads(line(thread({ messages: [{ id: 'm1', req: 1 }, { id: 'm2', req: 2 }] })).t)).toEqual({ m1: 'm1', m2: 'm1' })
  })
})
