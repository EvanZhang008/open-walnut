/**
 * A card that asks him on a task above the writer is among the asks its status question lists, whatever
 * kind of task holds it (2026-12-25: only Org nodes' Threads were read, so a plain parent's card had asked
 * him for 40 minutes when its subtask asked the same). Every kind of task that keeps Threads has an entry in
 * HOLDERS; the kinds come from the code's own list of roles (types.ts OrgRole) and its one rule on who keeps
 * Threads (org/keeps-threads.ts), so a new role that keeps them and has no entry fails here.
 *
 * Read in the list itself (tree-cards.ts treeThreadAsksOf) and in the status question it is for
 * (same-ask-tree.ts sameAskQuestionFor). A task that keeps no Threads costs no read of a Threads file.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('tree-cards-by-kind', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/org/threads-store.js', async (orig) => {
  const real = await orig() as typeof import('../../src/core/org/threads-store.js')
  return { ...real, readThreads: vi.fn(real.readThreads) }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { keepsThreads, setThreadsForEveryTask, _resetThreadsForEveryTaskForTesting } from '../../src/core/org/keeps-threads.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { addTask, deleteTask, ensureProject, taskStoreSnapshot, updateTaskRaw } from '../../src/core/task-manager.js'
import { treeThreadAsksOf } from '../../src/core/tree-cards.js'

let n = 0
const plain = async (title: string, over: Record<string, unknown> = {}, parent?: string): Promise<string> => {
  const id = (await addTask({ title, project: 'Terraces', ...(parent ? { parent_task_id: parent } : {}) } as never)).task.id
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', ...over } as never, { source: 'test' })
  return id
}
/** A card of `owner` that asks him since an hour ago, about `tasks`; its id. */
async function card(owner: string, tasks: string[] = [], ask?: string): Promise<string> {
  n += 1
  const id = `th-7ee0${String(n).padStart(4, '0')}`
  const at = new Date(Date.now() - 3_600_000).toISOString()
  await writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: [...cur.threads, {
    id, title: `Wall ${n}`, titled: true, ask: ask ?? `Lay gravel under wall ${n}, or leave the clay?`, state: 'needs', tasks, needsAt: at, createdAt: at, updatedAt: at, by: `task:${owner}`,
    opener: { text: 'The wall leans.', at, from: 'node', by: `task:${owner}` }, messages: [],
  } as unknown as OrgThread] }, out: null }))
  return id
}

/** Each kind of task that can hold a card: its role as stored ('plain': none), and one above a new writer. */
const HOLDERS: Record<string, { role: string; make: () => Promise<string> }> = {
  'the main agent': { role: 'main', make: async () => (await ensureMainTask()).id },
  'a VP': { role: 'lead', make: async () => {
    const vp = (await ensureProjectLead('Gardens')).id
    await updateTaskRaw(vp, { org_vp_only: true, org_leads: ['Gardens', 'Orchards'] } as never, { source: 'test' })
    return vp
  } },
  'a lead': { role: 'lead', make: async () => (await ensureProjectLead('Hedges')).id },
  'a plain task with Threads on': { role: 'plain', make: () => plain('Terrace rebuild', { threads_on: true }) },
}

const readOf = () => vi.mocked(readThreads).mock.calls.map((c) => c[0])
const listed = async (writer: string) => (await treeThreadAsksOf(writer, await taskStoreSnapshot())).map((a) => a.threadId)
beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await saveConfig({ version: 1, experimental: { asks_once_across_org: true } } as never)
}, 60_000)
beforeEach(() => { vi.mocked(readThreads).mockClear() })
afterAll(async () => {
  _resetThreadsForEveryTaskForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('every kind of task that keeps Threads', () => {
  it('has an entry here: the roles are the code\'s own', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/core/types.ts'), 'utf8')
    const roles = [...(/export type OrgRole = ([^;]+);/.exec(src)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!)
    expect(roles).toContain('main')
    const keepers = [...roles.filter((r) => keepsThreads({ org_role: r, threads_on: true })), ...(keepsThreads({ threads_on: true }) ? ['plain'] : [])]
    expect([...new Set(Object.values(HOLDERS).map((h) => h.role))].sort(), 'a new kind of task that keeps Threads: give it an entry in HOLDERS').toEqual(keepers.sort())
  })

  it.each(Object.keys(HOLDERS))('%s: its card is in the list and in the status question', async (kind) => {
    const holder = await HOLDERS[kind]!.make()
    const between = await plain('Lower wall', {}, holder)
    const writer = await plain('Wall drainage', {}, between)
    // One card lists the writer (it is about its work), one lists nobody.
    const ids = [await card(holder, [writer]), await card(holder)]
    const at = await listed(writer)
    for (const id of ids) expect(at, `the list holds ${id}`).toContain(id)
    const question = await sameAskQuestionFor(writer)
    for (const id of ids) {
      expect(question, `the status question names ${id}`).toContain(`its card ${id} `)
    }
  })
})

it('the experiment off, as it is by default: no Threads are read for the list, and the question names no card', async () => {
  const holder = await plain('Terrace rebuild', { threads_on: true }), writer = await plain('Wall drainage', {}, holder), id = await card(holder, [writer])
  await saveConfig({ version: 1 } as never)
  try {
    vi.mocked(readThreads).mockClear()
    expect(await listed(writer)).toEqual([])
    expect(readOf()).not.toContain(holder)
    expect(await sameAskQuestionFor(writer)).not.toContain(id)
  } finally {
    await saveConfig({ version: 1, experimental: { asks_once_across_org: true } } as never)
  }
  expect(await listed(writer)).toContain(id)
})

describe('a card is read only where its words may be told to the writer (sessions/card-end.ts mayBeToldIn), in both alike', () => {
  const PRIVATE = { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } }
  /** The places that show the card `id` of `holder` for `writer`. */
  async function doorsOf(holder: string, id: string, writer: string): Promise<string[]> {
    const words = (await readThreads(holder)).threads.find((t) => t.id === id)!
    const question = await sameAskQuestionFor(writer)
    return [
      ...((await listed(writer)).includes(id) ? ['list'] : []),
      ...(question.includes(id) || question.includes(words.ask!) || question.includes(words.title) ? ['status question'] : []),
    ]
  }
  const ALL = ['list', 'status question']

  it.each([
    ['the holder carries the private mark, in another project', { project: 'Sheds' }, PRIVATE, {}, ALL],
    ['the holder\'s project syncs nowhere and the writer\'s task came from a service', { project: 'Greenhouses' }, {}, { source: 'tracker', sync_hold: undefined }, ALL],
    ['the writer carries the private mark, in another project', { project: 'Sheds' }, {}, PRIVATE, ALL],
    ['the holder is of another area', { project: 'Sheds' }, { router_area_id: 'area-kitchen' }, {}, []],
  ])('two projects, %s', async (_why, at, above, below, doors) => {
    await ensureProject('Greenhouses', 'tracker' as never)
    const holder = await plain('Shed roof', { threads_on: true, project: 'Roofs', ...above })
    const writer = await plain('Shed gutter', { ...at, ...below }, holder)
    expect(await doorsOf(holder, await card(holder, [writer]), writer)).toEqual(doors)
  })

  it.each([
    ['nothing is private', {}, {}],
    ['the holder carries the private mark', PRIVATE, {}],
    ['the writer carries it', {}, PRIVATE],
    ['both do', PRIVATE, PRIVATE],
  ])('told, one project: %s', async (_why, above, below) => {
    const holder = await plain('Pond', { threads_on: true, project: 'Ponds', ...above })
    const writer = await plain('Pond pump', { project: 'Ponds', ...below }, holder)
    expect(await doorsOf(holder, await card(holder, [writer]), writer)).toEqual(ALL)
  })

  it.each([
    ['one project: told', 'Ponds', ALL],
    ['another project: not told, what that task was is unknown', 'Sheds', []],
  ])('the card lists a task deleted since, %s', async (_why, project, doors) => {
    const holder = await plain('Pond', { threads_on: true, project: 'Ponds' })
    const writer = await plain('Pond pump', { project }, holder)
    const gone = await plain('Pond net', { project: 'Ponds' }, holder)
    const id = await card(holder, [writer, gone])
    await deleteTask(gone)
    expect((await taskStoreSnapshot()).some((t) => t.id === gone)).toBe(false)
    // The card still lists it: nothing takes a deleted task off a card.
    expect((await readThreads(holder)).threads.find((t) => t.id === id)!.tasks).toContain(gone)
    expect(await doorsOf(holder, id, writer)).toEqual(doors)
  })

  it('another project, nothing private: told', async () => {
    const holder = await plain('Shed door', { threads_on: true, project: 'Roofs' })
    const writer = await plain('Shed hinge', { project: 'Sheds' }, holder)
    expect(await doorsOf(holder, await card(holder), writer)).toEqual(ALL)
  })
})

describe('the cards read before plain tasks above were (2026-12-25)', () => {
  /** Main over a VP over a lead, and five plain levels with Threads on under it, each with a card; the writer below them. */
  async function deep(): Promise<{ org: string[]; plains: string[]; writer: string; vp: string }> {
    const main = await HOLDERS['the main agent']!.make()
    const vp = await HOLDERS['a VP']!.make()
    const lead = await HOLDERS['a lead']!.make()
    await updateTaskRaw(vp, { parent_task_id: main } as never, { source: 'test' })
    await updateTaskRaw(lead, { parent_task_id: vp } as never, { source: 'test' })
    let above = lead
    const plains: string[] = []
    for (let i = 0; i < 5; i++) { above = await plain(`Level ${i}`, { threads_on: true }, above); plains.unshift(await card(above)) }
    return { org: [await card(lead), await card(vp), await card(main)], plains, writer: await plain('Deepest', {}, above), vp }
  }

  it('a lead\'s, a VP\'s and Main\'s are still read behind any number of plain tasks with cards of their own, of which the nearest four are', async () => {
    const { org, plains, writer } = await deep()
    const at = await listed(writer)
    for (const id of org) expect(at).toContain(id)
    expect(at.filter((id) => plains.includes(id!))).toEqual(plains.slice(0, 4))
  })

})

describe('which Threads are read', () => {
  it('a plain task above that keeps no Threads: none is read for it, though a file of older ones is there', async () => {
    const off = await plain('Terrace steps', { threads_on: true })
    const old = await card(off)
    await updateTaskRaw(off, { threads_on: false } as never, { source: 'test' })
    const never = await plain('Step stones', {}, off)
    const writer = await plain('Step mortar', {}, never)
    vi.mocked(readThreads).mockClear()
    expect(await listed(writer)).not.toContain(old)
    expect(readOf()).not.toContain(off)
    expect(readOf()).not.toContain(never)
    // The user turns them on again: the same card is read.
    await updateTaskRaw(off, { threads_on: true } as never, { source: 'test' })
    expect(await listed(writer)).toContain(old)
    expect(readOf()).toContain(off)
  })

  it('every task keeps Threads (task_threads): one with none yet is not read and takes no place of the four, the nearest ones are', async () => {
    setThreadsForEveryTask(true)
    try {
      const chain: string[] = []
      for (let i = 0; i < 6; i++) chain.unshift(await plain(`Level ${i}`, {}, chain[0]))
      // The nearest holds nothing; the five above it hold a card each.
      const cards: string[] = []
      for (const id of chain.slice(1)) cards.push(await card(id))
      const writer = await plain('Deepest', {}, chain[0])
      vi.mocked(readThreads).mockClear()
      expect(await listed(writer)).toEqual(cards.slice(0, 4))
      expect(readOf()).toEqual(chain.slice(1, 5))
    } finally { setThreadsForEveryTask(false) }
  })

  it('a card of a plain teammate or subtask is not read here', async () => {
    const parent = await plain('Pond', {})
    const beside = await plain('Pond liner', { threads_on: true }, parent)
    const writer = await plain('Pond edge', {}, parent)
    const below = await plain('Pond edge stones', { threads_on: true }, writer)
    await card(beside)
    await card(below)
    vi.mocked(readThreads).mockClear()
    await listed(writer)
    expect(readOf()).not.toContain(beside)
    expect(readOf()).not.toContain(below)
  })
})
