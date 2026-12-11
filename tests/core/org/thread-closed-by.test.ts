/**
 * Who closed a thread (src/core/org/thread-closed-by.ts), the one rule every line door reads: its
 * window for a session's line, the one reopen write, and the two places a closed parent meets a
 * branch: a branch under a thread Walnut closed by itself is let through and leaves the parent closed
 * (thread-layers.ts), and an open branch never keeps a parent from Walnut's close (thread-settle.ts
 * waitsOnHim). Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { closedBy, closedByHim, CLOSED_BY, opensForLine, reopened, REOPEN_WINDOW_MS, settledByWalnut } from '../../../src/core/org/thread-closed-by.js'
import { ARCHIVE_AFTER_MS } from '../../../src/core/org/thread-groups.js'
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

  it('thread-settle.ts reads the same rule; a line opens only what Walnut closed within the day', () => {
    expect(settleReexport).toBe(settledByWalnut)
    expect(REOPEN_WINDOW_MS).toBe(ARCHIVE_AFTER_MS)
    const at = Date.parse(AT)
    expect(opensForLine(bed('th-b1', WALNUT), at + 60_000)).toBe(true)
    expect(opensForLine(bed('th-b1', WALNUT), at + REOPEN_WINDOW_MS)).toBe(false)
    expect(settledByWalnut(bed('th-b1', WALNUT))).toBe(true)
    for (const c of [HIM, SESSION]) expect(opensForLine(bed('th-b2', c), at + 60_000)).toBe(false)
    expect(closedByHim(bed('th-b3', HIM))).toBe(true)
    expect(closedByHim(bed('th-b3', { how: 'acked', at: AT, by: 'task:garden', onHisWord: true }))).toBe(true)
    for (const c of [WALNUT, SESSION]) expect(closedByHim(bed('th-b3', c))).toBe(false)
  })

  it('one reopen write: the close, the done mark and the state mark go, a hidden state comes back answered unless named', () => {
    const t = bed('th-e1', { ...WALNUT, settled: 'day' }, { doneAt: AT, lineState: AT, state: 'working' })
    const open = reopened(t, '2026-12-11T09:00:00.000Z')
    expect(open.closed).toBeUndefined()
    expect(open.doneAt).toBeUndefined()
    expect(open.lineState).toBeUndefined()
    expect(open.state).toBe('answered')
    expect(open.updatedAt).toBe('2026-12-11T09:00:00.000Z')
    expect(open.messages).toEqual(t.messages)
    expect(reopened(t, AT, true).state).toBe('working')
  })

  it('a branch under a thread Walnut closed is let through and leaves it closed; under one he or a session closed it is refused', () => {
    setThreadsLayers(true)
    const file = (closed: ThreadClosed): ThreadsFile => ({ taskId: 'garden', threads: [bed('th-c1c1c1', closed), bed('th-c2c2c2')] } as ThreadsFile)
    const w = file(WALNUT)
    const laid = withBranch(w, 'th-c2c2c2', branchFor(w, 'th-c2c2c2', { id: 'th-c1c1c1', via: 'said' }, 'task:garden', AT), { by: 'task:garden', at: AT })
    expect(laid.threads.find((t) => t.id === 'th-c1c1c1')!.closed).toEqual(WALNUT)
    expect(laid.threads.find((t) => t.id === 'th-c2c2c2')!.branchOf?.id).toBe('th-c1c1c1')
    for (const c of [HIM, SESSION]) expect(() => branchFor(file(c), 'th-c2c2c2', { id: 'th-c1c1c1', via: 'said' }, 'task:garden', AT)).toThrow(/is closed/)
  })

  it('an open thread under it never keeps a parent from Walnut\'s close', () => {
    const parent = bed('th-d1')
    const row = bed('th-d2', undefined, {
      state: 'working', branchOf: { id: 'th-d1', name: 'Bed d1', by: 'task:garden', at: AT, via: 'said' },
      messages: [{ id: 'tm-d2', at: AT, text: 'And the leeks?', via: 'chat', sid: 's1' }],
    })
    const alone = waitsOnHim(parent, { taskId: 'garden', threads: [parent] } as ThreadsFile, { now: Date.parse(AT) })
    expect(waitsOnHim(parent, { taskId: 'garden', threads: [parent, row] } as ThreadsFile, { now: Date.parse(AT) })).toBe(alone)
  })
})
