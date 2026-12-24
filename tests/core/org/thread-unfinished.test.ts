/**
 * The count of threads merged or closed while something in them was not finished
 * (src/core/org/thread-unfinished.ts): which threads it judges, what the model reads of each, what
 * its answer may be, and a run through the real store that changes no thread and keeps a copy of
 * each unfinished one. The model's read is the test seam.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-unfinished'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { readUnfinished, startUnfinishedCount, unfinishedCases, unfinishedRun } from '../../../src/core/org/thread-unfinished.js'
import * as store from '../../../src/core/org/threads-store.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const T0 = Date.now() - 5 * 3600_000
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'garden-lead'

const thread = (id: string, title: string, over: Partial<OrgThread> = {}): OrgThread => ({
  id, title, titled: true, state: 'answered', messages: [{ id: `tm-${id.slice(3)}01`, at: iso(0), text: `${title}: what do you think?`, via: 'chat' }],
  createdAt: iso(0), updatedAt: iso(5), ...over,
} as OrgThread)

const threads = (): OrgThread[] => [
  // The reply to Rowan was merged into the hedge thread while he still thought about it.
  thread('th-b00001', 'Trim the hedge', {
    latest: 'Hedge: shears are ordered',
    was: ['th-a00001', 'th-a00002'],
    wasBy: { 'th-a00001': { by: `task:${NODE}`, at: iso(20), title: 'Do we answer Rowan about the fence?' }, 'th-a00002': { by: `task:${NODE}`, at: iso(21) } },
    messages: [
      { id: 'tm-b0000101', at: iso(0), text: 'Trim the hedge in May', via: 'chat' },
      { id: 'tm-a0000101', at: iso(10), text: 'do not answer Rowan yet, I want to understand it first', via: 'follow-up', mergedFrom: 'th-a00001' },
      { id: 'tm-a0000201', at: iso(11), text: 'and the ladder?', via: 'follow-up', mergedFrom: 'th-a00002' },
      { id: 'tm-b0000102', at: iso(40), text: 'which shears?', via: 'follow-up' },
    ],
  } as Partial<OrgThread>),
  thread('th-c00001', 'Order the bulbs', { closed: { how: 'acked', at: iso(30), by: `task:${NODE}` } } as Partial<OrgThread>),
  thread('th-c00002', 'Paint the shed', { closed: { how: 'acked', at: iso(30), by: 'agent', settled: 'complete' } } as Partial<OrgThread>),
  thread('th-c00003', 'Sweep the path', { closed: { how: 'acked', at: iso(30), by: 'human' } } as Partial<OrgThread>),
]

describe('which threads are judged', () => {
  it('a merged one with its own messages and what came after, a closed one he did not close', () => {
    const r = unfinishedCases(NODE, threads())
    expect(r.cases.map(({ c }) => [c.id, c.how])).toEqual([['th-a00001', 'merged'], ['th-c00001', 'closed_by_agent'], ['th-c00002', 'closed_by_walnut']])
    expect([r.closedByHim, r.mergedUntitled]).toEqual([1, 1])
    const read = r.cases[0]!.parts.map(([n, t]) => `${n}: ${t}`).join('\n')
    expect(read).toContain('I want to understand it first')
    expect(read).toContain('which shears?')
    expect(read).toContain('Hedge: shears are ordered')
    expect(read).toContain('The person wrote, in the thread that was merged')
  })

  it('one closed for him by an act of his elsewhere is judged: only a close of his own, or on his word, is left out', () => {
    const closed = (id: string, over: object) => thread(id, 'Mend the gate', { closed: { how: 'acked', at: iso(30), by: 'human', ...over } } as Partial<OrgThread>)
    const r = unfinishedCases(NODE, [closed('th-d00001', { reacted: true }), closed('th-d00002', {}), closed('th-d00003', { by: `task:${NODE}`, onHisWord: true })])
    expect(r.cases.map(({ c }) => [c.id, c.how])).toEqual([['th-d00001', 'closed_by_walnut']])
    expect(r.closedByHim).toBe(2)
  })

  it('reads what the agent asked in a reply, a thread merged twice, and never the copy a move left behind', () => {
    const [hedge] = threads()
    // Merged on again: its messages carry the later thread's id now.
    const twice = { ...hedge!, messages: hedge!.messages.map((m) => (m.mergedFrom ? { ...m, mergedFrom: 'th-z00001' } : m)) } as OrgThread
    Object.assign(twice.messages[1]!, { replies: [{ id: 'rp-1', from: 'node', at: iso(12), text: 'Shall I send Rowan this answer?' }] })
    const read = unfinishedCases(NODE, [twice]).cases[0]!.parts.map(([n, t]) => `${n}: ${t}`).join('\n')
    expect(read).toContain('do not answer Rowan yet')
    expect(read).toContain('Shall I send Rowan this answer?')
    const left = { ...hedge!, closed: { how: 'dropped', at: iso(50), by: 'agent' }, movedTo: { task: 'other', title: 'x', at: iso(50), by: 'agent', kind: 'work' } } as OrgThread
    expect(unfinishedCases(NODE, [left])).toMatchObject({ cases: [], mergedUntitled: 0 })
  })

  it('reads an answer of its form alone', () => {
    expect(readUnfinished('{"state":"lost","kind":"owed","left":"Rowan waits for a reply."}')).toEqual({ state: 'lost', kind: 'owed', left: 'Rowan waits for a reply.' })
    expect(readUnfinished('{"state":"finished"}')).toEqual({ state: 'finished' })
    for (const bad of [null, 'no', '{"state":"lost"}', '{"state":"maybe","kind":"owed"}']) expect(readUnfinished(bad)).toBeNull()
  })
})

describe('a run over the store', () => {
  beforeAll(async () => {
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: threads() }))
  })
  afterAll(async () => {
    setAuditReadOverride('unfinished', null)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('counts by how each ended, keeps a copy of each unfinished one, and changes no thread', async () => {
    setAuditReadOverride('unfinished', async (input) => {
      if (input.includes('Rowan')) return '{"state":"lost","kind":"decision","left":"Rowan waits for a reply."}'
      return input.includes('bulbs') ? '{"state":"finished"}' : 'I cannot say'
    })
    const before = (await store.readThreads(NODE)).threads
    const run = startUnfinishedCount()
    expect(startUnfinishedCount()).toBe(run)
    await unfinishedRun()
    expect(run).toMatchObject({ total: 3, read: 2, unread: 1, closedByHim: 1, mergedUntitled: 1 })
    expect(run.counts.merged).toEqual({ finished: 0, tracked: 0, lost: 1 })
    expect(run.counts.closed_by_agent).toEqual({ finished: 1, tracked: 0, lost: 0 })
    expect(run.rows).toEqual([expect.objectContaining({ id: 'th-a00001', into: 'th-b00001', kind: 'decision', left: 'Rowan waits for a reply.' })])
    const copies = (await fsp.readFile(run.file!, 'utf-8')).trim().split('\n').map((l) => JSON.parse(l) as { rows: Array<{ id: string }>; thread: OrgThread })
    expect(copies.map((c) => [c.rows.map((x) => x.id), c.thread.id])).toEqual([[['th-a00001'], 'th-b00001']])
    expect((await store.readThreads(NODE)).threads).toEqual(before)
  })

  it('a run that broke says so, never a whole count of nothing', async () => {
    const spy = vi.spyOn(store, 'listThreadNodes').mockRejectedValueOnce(new Error('no store'))
    const run = startUnfinishedCount()
    await unfinishedRun()
    expect(run).toMatchObject({ failed: 'no store', total: 0 })
    spy.mockRestore()
  })
})
