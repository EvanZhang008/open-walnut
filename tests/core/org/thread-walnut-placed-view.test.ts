/**
 * A place under a parent that an older Walnut gave a thread by itself (`via` walnut). It gives none since
 * 2026-12-28, and the ones already made stay as they are:
 *   - its card carries the "Parent:" line with the one-click Take out, as an older version drew it, and a
 *     session's placement carries the line alone; nothing is rewritten;
 *   - a take-out of one, by him or a session, is final and logs one row.
 * Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-layers-auto-view'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { addTask } from '../../../src/core/task-manager.js'
import { parentLines, threadParents } from '../../../src/core/org/thread-groups.js'
import { WALNUT_UNDONE_LOG } from '../../../src/core/org/thread-layers.js'
import { patchThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-02T10:00:00.000Z'
let n = 0
const hex = () => (++n).toString(16).padStart(12, '0')
const at = (min: number) => new Date(Date.parse(AT) + min * 60_000).toISOString()
/** A thread the node opened with words of its own. */
const thread = (title: string, extra: Partial<OrgThread> = {}, min = n): OrgThread => {
  const id = `th-${hex()}`
  return { id, title, state: 'answered', createdAt: at(min), updatedAt: at(min), by: 'task:garden-lead', messages: [], opener: { text: `${title}?`, at: at(min), from: 'node', by: 'task:garden-lead' }, reply: `${title}: done.`, ...extra }
}
const under = (id: string, via: 'walnut' | 'said' | 'moved' | 'split', by = via === 'walnut' ? 'agent' : via === 'moved' ? 'human' : 'task:garden-lead') => ({ id, by, at: AT, via })

describe('a placement an older Walnut made', () => {
  const beds = thread('Plan the raised beds', { state: 'working' })
  const soil = thread('Soil for the raised beds', { branchOf: under(beds.id, 'walnut') })
  const mulch = thread('Mulch for the raised beds', { branchOf: under(beds.id, 'walnut') })
  const edging = thread('Edging for the raised beds', { branchOf: under(beds.id, 'said') })
  const gate = thread('Fix the gate')
  const latch = thread('Gate latch', { branchOf: under(gate.id, 'moved') })
  // An older version's copy of a Walnut placement: no via, Walnut's writer.
  const old = thread('Old copy of a placement', { branchOf: { id: gate.id, by: 'agent', at: AT } })
  const refused = thread('Taken out by him', { branchRefused: { at: AT, apart: [beds.id] } })
  const all = [beds, soil, mulch, edging, gate, latch, old, refused]

  it('is drawn with its line and its Take out; a session\'s and his own carry the line alone; nothing is rewritten', () => {
    const before = JSON.stringify(all)
    const parents = threadParents(all)
    expect([soil, mulch, edging].map((t) => parents.get(t.id)?.id)).toEqual([beds.id, beds.id, beds.id])
    const lines = parentLines(all)
    expect([soil, mulch, old, edging].map((t) => lines.get(t.id)?.walnut)).toEqual([true, true, true, false])
    expect([soil, mulch, edging].map((t) => lines.get(t.id)?.title)).toEqual([beds.title, beds.title, beds.title])
    expect(lines.get(latch.id)).toMatchObject({ id: gate.id, walnut: false, held: true })
    expect(lines.has(refused.id)).toBe(false)
    expect(JSON.stringify(all)).toBe(before)
  })
})

describe('a take-out of one', () => {
  let rows: Array<{ msg: string; data: Record<string, unknown> }> = []
  const lead = async (title: string) => (await addTask({ title, project: 'Garden', source: 'local', org_role: 'lead' } as never)).task.id
  const of = (msg: string) => rows.filter((r) => r.msg === msg).map((r) => r.data)

  beforeEach(() => {
    setThreadsLayers(true)
    setExperimentConfigReader(async () => ({ experimental: { threads_layers: true } }))
    rows = []
    vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { rows.push({ msg, data: data ?? {} }) }) as never)
  })
  afterEach(() => { vi.restoreAllMocks(); setThreadsLayers(false) })
  afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

  it('a take-out of a thread Walnut placed, by him or by a session: one row with the node, thread, parent and who', async () => {
    const node = await lead('Pond lead')
    const pond = thread('Dig the pond', {}, 1)
    const liner = thread('Pond liner', { branchOf: under(pond.id, 'walnut') }, 2)
    const pump = thread('Pond pump', { branchOf: under(pond.id, 'walnut') }, 3)
    const edge = thread('Pond edge stones', { branchOf: under(pond.id, 'said') }, 4)
    await writeThreadsFor(node, () => ({ file: { version: 1, taskId: node, threads: [pond, liner, pump, edge] }, out: null }))
    await patchThread(node, liner.id, { branch_of: '' }, 'human')
    await patchThread(node, pump.id, { branch_of: '' }, `task:${node}`)
    // A take-out of a session's placement is no row of this.
    await patchThread(node, edge.id, { branch_of: '' }, 'human')
    expect(of(WALNUT_UNDONE_LOG)).toEqual([
      { taskId: node, threadId: liner.id, parent: pond.id, to: null, by: 'human' },
      { taskId: node, threadId: pump.id, parent: pond.id, to: null, by: `task:${node}` },
    ])
    expect((await readThreads(node)).threads.find((t) => t.id === liner.id)?.branchRefused?.apart).toContain(pond.id)
  })
})
