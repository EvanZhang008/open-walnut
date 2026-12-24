/**
 * In the tree a parent's status is the most urgent of itself and everything below it, each thread counted once, beside its own
 * (his design; src/core/org/thread-status5.ts statusTree): the roll-up table at one and at several
 * levels, a Done over a WIP child, a closed parent, a grouping parent, a snoozed parent that waits alone,
 * its own status never moved by any of it, a cycle on disk, a record the rule cannot
 * read, and the cost: each thread judged
 * once (a waiting one with something more urgent below it twice) and its fields read a fixed number of times, however deep the chain. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { setWorkingByTaskRead } from '../../../src/core/org/thread-groups.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { nameParent } from '../../../src/core/org/thread-layers.js'
import { statusTree, status5Of, THREAD_STATUSES5, type ThreadStatus5 } from '../../../src/core/org/thread-status5.js'

const T0 = Date.parse('2026-12-21T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 60 * 60_000

let n = 0
/** A thread that reads `s` by itself, open: its Done is a result he has read (closed: `shut`). */
function own(s: ThreadStatus5, parent?: { id: string }, extra: Partial<OrgThread> = {}): OrgThread {
  const id = `th-${(++n).toString(16).padStart(12, '0')}`
  const reply = { name: 'A1', id: `rp-${id.slice(3)}`, n: 2, at: at(5), filedAt: at(5), text: 'The beds are dug.', from: 'answer', kind: 'answer' }
  const replies = s === 'read' ? [reply]
    : s === 'done' ? [{ ...reply, acted: { at: at(8), how: 'ack' } }]
      : s === 'decide' ? [{ ...reply, kind: 'ask', from: 'ask', ask: 'Which compost?', options: ['Leaf mould', 'Manure'], askId: 'ask-1' }] : []
  return {
    id, title: `Bed ${n}`, state: s === 'decide' ? 'needs' : s === 'done' ? 'answered' : s === 'wait' ? 'pending' : 'working', createdAt: at(0), updatedAt: at(5), by: 'human', tno: n, ...(s === 'decide' ? { askId: 'ask-1' } : {}),
    messages: [{ id: `tm-${id.slice(3)}`, at: at(1), text: 'Which compost for the roses?', via: 'chat', n: 1, req: 1, round: 'A', replies, ...(s === 'done' ? { answer: { text: reply.text, at: reply.at }, readAt: at(8) } : {}) }],
    ...(parent ? { branchOf: { id: parent.id, by: 'agent', at: at(2), via: 'said' } } : {}), ...extra,
  } as unknown as OrgThread
}
const shut = <T extends OrgThread>(t: T): T => ({ ...t, closed: { how: 'acked', at: at(9), by: 'agent' } })
const statusOf = (threads: OrgThread[], t: OrgThread, now = NOW) => statusTree(threads, now).get(t.id)?.tree
/** What it says by itself: what every list, group and count reads. */
const ownOf = (threads: OrgThread[], t: OrgThread, now = NOW) => statusTree(threads, now).get(t.id)?.own.thread
const snoozed = { until: at(120), at: at(10), by: 'human' as const }

afterEach(() => { setWorkingByTaskRead(() => false) })

describe('a parent rolls up what is below it', () => {
  it('the fixtures read what they are named after', () => {
    for (const s of THREAD_STATUSES5) expect(status5Of(own(s), NOW).thread, s).toBe(s)
  })

  it('the table: every own status over every child status, one and three levels down', () => {
    const urgent = (a: ThreadStatus5, b: ThreadStatus5) => THREAD_STATUSES5[Math.min(THREAD_STATUSES5.indexOf(a), THREAD_STATUSES5.indexOf(b))]
    for (const mine of THREAD_STATUSES5) for (const below of THREAD_STATUSES5) {
      const parent = own(mine); const child = own(below, parent)
      expect(statusOf([child, parent], parent), `${mine} over ${below}`).toBe(urgent(mine, below))
      expect(statusOf([child, parent], child), 'the child keeps its own').toBe(below)
      expect(ownOf([child, parent], parent), `${mine} over ${below}: its own`).toBe(mine)
      const mid = own('done', parent); const low = own('done', mid); const deep = own(below, low)
      expect(statusOf([deep, low, parent, mid], parent), `${mine} over ${below}, three down`).toBe(urgent(mine, below))
      expect(statusOf([deep, low, parent, mid], mid)).toBe(below)
    }
  })

  it('a Done with a WIP thread below reads WIP, and Done again once that one is', () => {
    const parent = own('done'); const child = own('wip', parent)
    expect(statusOf([parent, child], parent)).toBe('wip')
    expect(statusOf([parent, shut(child)], parent)).toBe('done')
  })

  it('a closed parent takes a more urgent status below it: a decision there is never hidden under Done', () => {
    for (const below of THREAD_STATUSES5) {
      const parent = shut(own('wip')); const child = own(below, parent)
      expect(statusOf([child, parent], parent), `closed over ${below}`).toBe(below)
      expect(ownOf([child, parent], parent), 'its own: Done').toBe('done')
    }
  })

  it('a closed parent with unread messages of its own and nothing below it stays Done', () => {
    for (const mine of ['read', 'decide'] as const) {
      const parent = shut(own(mine))
      expect(statusOf([parent], parent), mine).toBe('done')
      expect(statusOf([own('done', parent), parent], parent), `${mine}, a Done below`).toBe('done')
    }
  })

  it('an open snoozed parent with a decision below stays Wait; closed and snoozed, it reads the decision', () => {
    const parent = own('wip', undefined, { snoozed }); const child = own('decide', parent)
    expect([parent, child].map((t) => statusOf([parent, child], t))).toEqual(['wait', 'decide'])
    expect([parent, child].map((t) => statusOf([shut(parent), child], t))).toEqual(['decide', 'decide'])
    // The child under a snoozed one still waits for his decision by itself: in the List it is his to answer.
    expect([parent, child].map((t) => ownOf([parent, child], t))).toEqual(['wait', 'decide'])
    expect([parent, child].map((t) => ownOf([shut(parent), child], t))).toEqual(['done', 'decide'])
  })

  it('a closed thread in the middle hides nothing from the threads above it', () => {
    for (const below of THREAD_STATUSES5) {
      const top = own('done'); const mid = shut(own('wip', top)); const low = shut(own('read', mid)); const deep = own(below, low)
      expect(statusOf([deep, low, mid, top], top), `${below} under two closed ones`).toBe(below)
    }
  })

  it('who works now is read for every thread of the tree, as for one alone', () => {
    const top = own('done'); const child = { ...own('wip', top), tasks: ['task-garden'] } as OrgThread
    const words = (working: Set<string>) => { const out = statusTree([top, child], NOW, { working }); return [top, child].map((t) => out.get(t.id)?.tree) }
    setWorkingByTaskRead(() => true)
    expect(words(new Set(['task-garden']))).toEqual(['wip', 'wip'])
    expect(words(new Set())).toEqual(['wait', 'wait'])
  })

  it('a parent that only groups is Done by itself: with all Done below, with none below, and never for a word of its own', () => {
    const a = own('wip'); const b = own('done')
    const f = nameParent({ version: 1, taskId: 'garden-lead', threads: [a, b] }, 'Orchard', [a.id, b.id], 'agent', at(3), 'said')
    const group = f.file.threads.find((t) => t.id === f.parent.id)!
    expect(statusOf(f.file.threads, group)).toBe('wip')
    expect(ownOf(f.file.threads, group)).toBe('done')
    const done = f.file.threads.map((t) => (t.id === a.id ? shut(t) : t))
    expect(statusTree(done, NOW).get(group.id)).toEqual({ own: { thread: 'done', messages: {}, boxes: {} }, tree: 'done' })
    expect(statusTree([group], NOW).get(group.id)).toEqual({ own: { thread: 'done', messages: {}, boxes: {} }, tree: 'done' })
    // Reopened with nothing said on it, it is still only a group.
    const { closed: _c, ...open } = group
    expect(statusOf([open as OrgThread], open as OrgThread)).toBe('done')
  })

  it('a snooze is on the thread he pressed: it waits until its time, everything below it says its own, and those above count past it', () => {
    const top = own('wip'); const parent = own('wip', top, { snoozed }); const child = own('decide', parent); const deep = own('read', child); const done = own('done', parent); const beside = own('read', top)
    const all = [deep, child, done, beside, parent, top]
    expect(all.map((t) => statusOf(all, t))).toEqual(['read', 'decide', 'done', 'read', 'wait', 'decide'])
    // In the Tree every thread below it says the word its List card says.
    for (const t of [deep, child, done]) expect(statusOf(all, t)).toBe(ownOf(all, t))
    const later = Date.parse(at(121))
    expect([child, parent, top].map((t) => statusOf(all, t, later))).toEqual(['decide', 'decide', 'decide'])
  })

  it('a cycle on disk and a parent that is not here: every thread is judged once, none is lost', () => {
    const a = own('wip'); const b = own('read', a); const lost = own('decide', { id: 'th-0000000000ff' })
    const cyc = [{ ...a, branchOf: { id: b.id, by: 'agent', at: at(4) } } as OrgThread, b, lost]
    let judged = 0
    const out = statusTree(cyc, NOW, {}, undefined, (t, below) => { judged++; return status5Of(t, NOW, below) })
    expect([judged, out.size]).toEqual([3, 3])
    expect(out.get(lost.id)?.tree).toBe('decide')
  })

  it('a record the rule cannot read has no status, and what is below it still counts above', () => {
    const top = own('done'); const bad = own('done', top); const child = own('read', bad)
    const out = statusTree([top, bad, child], NOW, {}, undefined, (t, below) => (t.id === bad.id ? undefined : status5Of(t, NOW, below)))
    expect(out.has(bad.id)).toBe(false)
    expect(out.get(top.id)?.tree).toBe('read')
  })
})

describe('the cost: one pass over a list', () => {
  /** How many times the threads are judged, and how many of their fields are read (a Proxy counts, never a clock). */
  function visits(threads: OrgThread[]): { judged: number; reads: number } {
    let judged = 0; let reads = 0
    const counted = threads.map((t) => new Proxy(t, { get(target, key, receiver) { reads++; return Reflect.get(target, key, receiver) } }))
    statusTree(counted, NOW, {}, undefined, (t, below) => { judged++; return status5Of(t, NOW, below) })
    return { judged, reads }
  }
  /** `count` threads: side by side, one chain, or a tree of three under each. */
  const shapes: Record<string, (i: number) => number | null> = { 'side by side': () => null, 'one chain': (i) => (i ? i - 1 : null), 'three under each': (i) => (i ? Math.floor((i - 1) / 3) : null) }
  const list = (count: number, parentAt: (i: number) => number | null) => {
    const ts: OrgThread[] = []
    for (let i = 0; i < count; i++) { const p = parentAt(i); ts.push(own(i % 7 ? 'wip' : 'read', p === null ? undefined : ts[p])) }
    return ts.reverse()
  }
  it('500 threads are 500 visits in every shape, and a chain 500 deep reads no more of each than ten threads do', () => {
    for (const [name, shape] of Object.entries(shapes)) {
      const all = visits(list(500, shape))
      expect(all.judged, name).toBe(500)
      const few = visits(list(10, shape))
      expect(all.reads / 500, name).toBeLessThanOrEqual(few.reads / 10 + 2)
    }
  })
})
