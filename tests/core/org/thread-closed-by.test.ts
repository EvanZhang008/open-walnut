/**
 * Who closed a thread (src/core/org/thread-closed-by.ts), the one rule every line door reads, and
 * the two writes that read it outside a line: a branch under a thread Walnut closed by itself opens
 * that thread (thread-layers.ts withBranch), and a parent with an open branch never settles
 * (thread-settle.ts waitsOnHim). Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { closedBy, CLOSED_BY, openedForLine, settledByWalnut } from '../../../src/core/org/thread-closed-by.js'
import { settledByWalnut as settleReexport, waitsOnHim } from '../../../src/core/org/thread-settle.js'
import { branchFor, withBranch } from '../../../src/core/org/thread-layers.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import type { OrgThread, ThreadClosed, ThreadsFile } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-11T08:00:00.000Z'
function bed(id: string, closed?: ThreadClosed, more: Partial<OrgThread> = {}): OrgThread {
  return {
    id, title: `Bed ${id.slice(-2)}`, titled: true, state: 'answered', createdAt: AT, updatedAt: AT, by: 'task:garden',
    messages: [{ id: `tm-${id.slice(3)}`, at: AT, text: 'How deep is the bed?', via: 'chat', sid: 's1', answer: { text: 'Two spades.', at: AT, sid: 's1' } }],
    ...(closed ? { closed } : {}), ...more,
  }
}
const WALNUT: ThreadClosed = { how: 'acked', at: AT, by: 'agent', settled: 'chat' }
const HIM: ThreadClosed = { how: 'acked', at: AT, by: 'human' }
const SESSION: ThreadClosed = { how: 'dropped', at: AT, by: 'task:garden' }

describe('who closed a thread', () => {
  it('names every closer, and a thread moved or merged is gone whoever closed it', () => {
    expect(closedBy(bed('th-a1'))).toBeNull()
    expect(closedBy(bed('th-a2', WALNUT))).toBe('walnut')
    expect(closedBy(bed('th-a3', { ...WALNUT, settled: 'day' }))).toBe('walnut')
    expect(closedBy(bed('th-a4', HIM))).toBe('him')
    expect(closedBy(bed('th-a5', { how: 'acked', at: AT, by: 'task:garden', onHisWord: true }))).toBe('him')
    expect(closedBy(bed('th-a6', SESSION))).toBe('session')
    expect(closedBy(bed('th-a7', { how: 'dropped', at: AT, by: 'agent' }))).toBe('session')
    expect(closedBy(bed('th-a8', WALNUT, { mergedInto: { id: 'th-a1', title: 'Bed a1', at: AT, by: 'task:garden' } }))).toBe('gone')
    expect(new Set(CLOSED_BY)).toEqual(new Set(['walnut', 'him', 'session', 'gone']))
  })

  it('thread-settle.ts reads the same rule, and only a thread Walnut closed opens for a line', () => {
    expect(settleReexport).toBe(settledByWalnut)
    expect(openedForLine(bed('th-b1', WALNUT), '2026-12-11T09:00:00.000Z')).toMatchObject({ id: 'th-b1', updatedAt: '2026-12-11T09:00:00.000Z' })
    expect(openedForLine(bed('th-b1', WALNUT), AT).closed).toBeUndefined()
    for (const c of [HIM, SESSION]) expect(openedForLine(bed('th-b2', c), AT).closed).toEqual(c)
  })

  it('a branch under a thread Walnut closed opens it; under one he or a session closed it is refused', () => {
    setThreadsLayers(true)
    const file = (closed: ThreadClosed): ThreadsFile => ({ taskId: 'garden', threads: [bed('th-c1c1c1', closed), bed('th-c2c2c2')] } as ThreadsFile)
    const w = file(WALNUT)
    const laid = withBranch(w, 'th-c2c2c2', branchFor(w, 'th-c2c2c2', { id: 'th-c1c1c1', via: 'said' }, 'task:garden', AT), { by: 'task:garden', at: AT })
    expect(laid.threads.find((t) => t.id === 'th-c1c1c1')!.closed).toBeUndefined()
    expect(laid.threads.find((t) => t.id === 'th-c2c2c2')!.branchOf?.id).toBe('th-c1c1c1')
    for (const c of [HIM, SESSION]) expect(() => branchFor(file(c), 'th-c2c2c2', { id: 'th-c1c1c1', via: 'said' }, 'task:garden', AT)).toThrow(/is closed/)
    // A split's source keeps its close: the new thread only came out of it.
    const split = withBranch(w, 'th-c2c2c2', branchFor(w, 'th-c2c2c2', { id: 'th-c1c1c1', via: 'split' }, 'task:garden', AT), { by: 'task:garden', at: AT })
    expect(split.threads.find((t) => t.id === 'th-c1c1c1')!.closed).toEqual(WALNUT)
  })

  it('a parent with an open thread under it never settles', () => {
    const parent = bed('th-d1')
    const row = bed('th-d2', undefined, { branchOf: { id: 'th-d1', name: 'Bed d1', by: 'task:garden', at: AT, via: 'said' } })
    const file = { taskId: 'garden', threads: [parent, row] } as ThreadsFile
    expect(waitsOnHim(parent, file, { now: Date.parse(AT) })).toBe('branch_open')
    const closedRow = { ...row, closed: SESSION }
    expect(waitsOnHim(parent, { ...file, threads: [parent, closedRow] }, { now: Date.parse(AT) })).not.toBe('branch_open')
  })
})
