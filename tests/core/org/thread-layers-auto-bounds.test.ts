/**
 * The bounds of Walnut's own placing under parents (experiment threads_layers_auto,
 * src/core/org/thread-layers-auto.ts), from the 2026-12-02 review:
 *   1. a leader switch's stop: the sweep's group read stops at the next node, a read in flight
 *      writes nothing, and no model read starts once the stop began (thread-audit-call.ts);
 *   2. the node's own `apart` is honoured: such a thread is never placed, nor grouped with the
 *      threads it was kept apart from;
 *   4. the nodes: the thread check's filter (thread-read-nodes.ts), and at most a few nodes read a
 *      sweep, the longest unread first;
 *   and a new thread read for a parent is not read a second time by the group read.
 * Real stores, the model stubbed at the thread check's read seam. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-layers-auto-bounds'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { auditRead, setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { apartOf, mayAutoPlace, planFile, planGroups } from '../../../src/core/org/thread-layers-auto-rules.js'
import { fileUnderOpen, groupAllNodes, groupNode, resetLayersAutoForTests } from '../../../src/core/org/thread-layers-auto.js'
import { nodesWalnutReads } from '../../../src/core/org/thread-read-nodes.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { Task } from '../../../src/core/types.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../../src/lib/leader-clocks.js'

const AT = '2026-12-02T10:00:00.000Z'
let n = 0
const hex = () => (++n).toString(16).padStart(12, '0')
const at = (min: number) => new Date(Date.parse(AT) + min * 60_000).toISOString()
const thread = (title: string, extra: Partial<OrgThread> = {}, min = n): OrgThread => {
  const id = `th-${hex()}`
  return { id, title, state: 'answered', createdAt: at(min), updatedAt: at(min), by: 'human', messages: [{ id: `tm-${hex()}`, at: at(min), text: `${title}?`, via: 'chat' }], reply: `${title}: done.`, ...extra }
}
const file = (taskId: string, threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId, threads })
const seed = (taskId: string, threads: OrgThread[]) => writeThreadsFor(taskId, () => ({ file: file(taskId, threads), out: null }))
const lead = async (title: string) => (await addTask({ title, project: 'Garden', source: 'local', org_role: 'lead' } as never)).task.id
/** The number a read's input gives the thread with this title. */
const noOf = (input: string, title: string) => new RegExp(`T(\\d+) \\(opened[^\\n]*\\n  Title: ${title}`).exec(input)?.[1]

let calls: Array<{ read: string; input: string }> = []
const stub = (read: 'file' | 'group', answer: (input: string) => Promise<string> | string) => setAuditReadOverride(read, async (input) => { calls.push({ read, input }); return answer(input) })

beforeEach(async () => {
  setExperimentConfigReader(async () => ({ experimental: { threads_layers: true, threads_layers_auto: true } }))
  calls = []
})
afterEach(() => { setAuditReadOverride('file', null); setAuditReadOverride('group', null); resetLayersAutoForTests(); resumeLeaderClocks() })
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

// First: the sweeps below read every node of the store, so this runs before the other tests make theirs.
describe('4. which nodes, and how many a sweep', () => {
  const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, title: id, status: 'todo', phase: 'IN_PROGRESS', org_role: 'lead', ...extra } as Task)
  it('the thread check\'s filter: no complete task, Threads off, a plugin\'s record or a stopped team', () => {
    const stop = { at: AT, by: 'human', when: 'now', keptSessions: true, members: [] }
    const all = [
      task('kept'), task('done', { phase: 'COMPLETE' }), task('off', { org_role: undefined, threads_on: false }), task('plugin', { plugin_only: 'board-sync' }),
      task('stopped', { team_stop: stop } as never), task('in-stopped', { org_role: undefined, threads_on: true, parent_task_id: 'stopped' }), task('own', { org_role: undefined, threads_on: true }),
    ]
    expect(nodesWalnutReads(all)).toEqual(['kept', 'own'])
  })

  it('a complete node is not read; a sweep reads at most `max` nodes, the next sweep the rest', async () => {
    const nodes = [await lead('Kitchen lead'), await lead('Shed lead'), await lead('Porch lead')]
    const done = await lead('Fence lead')
    await updateTaskRaw(done, { phase: 'COMPLETE' }, { source: 'test' })
    for (const node of [...nodes, done]) await seed(node, [thread('Paint the fence', {}, 1), thread('Oil the hinges', {}, 2)])
    stub('group', () => '{"groups":[]}')
    await groupAllNodes({ max: 2 })
    const read = async () => (await Promise.all([...nodes, done].map(async (id) => (await readThreads(id)).threads.every((t) => t.layersRead)))).map(Boolean)
    expect((await read()).filter(Boolean).length).toBe(2)
    expect(calls.length).toBe(4)
    await groupAllNodes({ max: 2 })
    expect(await read()).toEqual([true, true, true, false])
  })
})

describe('1. a leader switch stop: nothing more is read or written', () => {
  it('the sweep stops at the next node, and the read in flight writes nothing', async () => {
    const first = await lead('Beds lead')
    const second = await lead('Pond lead')
    for (const node of [first, second]) await seed(node, [thread('Plan the raised beds', {}, 1), thread('Soil for the raised beds', {}, 2)])
    const before = await Promise.all([first, second].map(async (id) => JSON.stringify(await readThreads(id))))
    // The stop begins while the first node's reads are out.
    stub('group', (input) => { stopLeaderClocks(); return `{"groups":[{"threads":[${noOf(input, 'Plan the raised beds')},${noOf(input, 'Soil for the raised beds')}],"root":${noOf(input, 'Plan the raised beds')}}]}` })
    expect(await groupAllNodes()).toBe(0)
    // Two calls of the first node's read went out before the stop; the third and the second node's never.
    expect(calls.length).toBe(2)
    expect(await Promise.all([first, second].map(async (id) => JSON.stringify(await readThreads(id))))).toEqual(before)
  })

  it('a read whose answers came in before the stop writes nothing after it, not even its marks', async () => {
    const node = await lead('Pergola lead')
    await seed(node, [thread('Paint the pergola', {}, 1), thread('Oil the pergola hinges', {}, 2)])
    const before = JSON.stringify(await readThreads(node))
    // Both answers agree on no group (no third call): the read would only mark what it judged.
    stub('group', () => { stopLeaderClocks(); return '{"groups":[]}' })
    expect(await groupNode(node)).toBe('skipped')
    expect(JSON.stringify(await readThreads(node))).toBe(before)
  })

  it('a new thread\'s read in flight writes nothing; once stopped no model read starts at all', async () => {
    const node = await lead('Herbs lead')
    const beds = thread('Plan the raised beds', {}, 1)
    const soil = thread('Soil for the raised beds', {}, 2)
    await seed(node, [beds, soil])
    const before = JSON.stringify(await readThreads(node))
    // Its own matter, so the read would write only its mark.
    stub('file', () => { stopLeaderClocks(); return '{"under":null,"why":"its own matter"}' })
    expect(await fileUnderOpen(node, soil.id)).toBe('skipped')
    expect(JSON.stringify(await readThreads(node))).toBe(before)
    calls = []
    expect(await auditRead('file', { system: 's', input: 'i', taskId: node })).toEqual({ text: null, called: false, ms: 0 })
    expect(await groupNode(node)).toBe('skipped')
    expect(calls).toEqual([])
  })
})

describe('2. the node\'s own apart is honoured', () => {
  it('a thread the node kept apart never goes with what it was kept apart from, nor under their parent; elsewhere it may', () => {
    const beds = thread('Plan the raised beds')
    const edging = thread('Edging for the raised beds', { branchOf: { id: beds.id, by: 'task:garden-lead', at: AT, via: 'said' } })
    // Kept apart from the edging thread only: the beds matter it hangs in is out too.
    const history = thread('Who invented raised beds', { apart: { reason: 'the history of beds, not the beds work', at: AT, by: 'task:garden-lead', from: [edging.id] } })
    const soil = thread('Soil for the raised beds')
    const museum = thread('Visit the garden museum')
    const f = file('garden-lead', [beds, edging, history, soil, museum])
    expect(mayAutoPlace(f, history)).toBe(true)
    expect(apartOf(f, history.id, edging.id)).toBe(true)
    expect(apartOf(f, edging.id, history.id)).toBe(true)
    expect(planFile(f, history.id, beds.id)).toBeNull()
    expect(planFile(f, history.id, edging.id)).toBeNull()
    // Another matter, which it was never judged against: it may go there.
    expect(planFile(f, history.id, museum.id)).toMatchObject({ under: museum.id, threads: [history.id] })
    // A group naming beds, history and soil: only soil goes under beds.
    expect(planGroups(f, [{ threads: [1, 2, 3], root: 1, name: null, why: '' }], [beds.id, history.id, soil.id])).toEqual([{ under: beds.id, threads: [soil.id], why: '' }])
    // A thread still waiting for the turn that answers his message is the node's to place first.
    expect(mayAutoPlace(f, thread('Mulch for the beds', { forNow: AT }))).toBe(false)
  })

  it('a thread waiting for its turn is not read yet: the read says so and writes nothing', async () => {
    const node = await lead('Orchard lead')
    const beds = thread('Plan the raised beds', {}, 1)
    const soil = thread('Soil for the raised beds', { forNow: at(2) }, 2)
    await seed(node, [beds, soil])
    const before = JSON.stringify(await readThreads(node))
    stub('file', (input) => `{"under":${noOf(input, 'Plan the raised beds')}}`)
    expect(await fileUnderOpen(node, soil.id)).toBe('waiting')
    expect(calls).toEqual([])
    expect(JSON.stringify(await readThreads(node))).toBe(before)
  })
})

describe('a new thread is read once', () => {
  it('the read of a new thread marks it judged, so the group read does not read it again', async () => {
    const node = await lead('Balcony lead')
    const beds = thread('Plan the raised beds', {}, 1)
    const tomato = thread('Tomato varieties', {}, 2)
    await seed(node, [{ ...beds, layersRead: AT }, tomato])
    stub('file', () => '{"under":null,"why":"its own matter"}')
    stub('group', () => '{"groups":[]}')
    expect(await fileUnderOpen(node, tomato.id)).toBe('apart')
    expect((await readThreads(node)).threads.find((t) => t.id === tomato.id)?.layersRead).toBeTruthy()
    expect(await groupNode(node)).toBe('skipped')
    expect(calls.map((c) => c.read)).toEqual(['file', 'file'])
  })
})
