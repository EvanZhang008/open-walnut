/**
 * A write of a node's threads that changes no byte costs no reader anything (src/core/org/threads-store.ts
 * mutateThreads), and still runs every rule a write runs.
 *
 * The sweep of closed threads writes every node, 60 s after each start and then every 6 hours. On the
 * JSON files each such write dropped the node's kept read though the file stayed as it was, so every
 * view of every node was computed again (src/core/org/node-view.ts). The sweep still writes every node
 * on purpose: for one nobody writes it is the write that takes a code out of a stored title and settles
 * what waits for "the node's next write" (a fold, a join kept for later, a decision set aside).
 *
 * Pinned on both backends: after a sweep with nothing due, or any write that changes nothing, a read
 * computes no view and hands out the same list; a thread past its week still goes, told with `swept`
 * for its node alone; and on a node nobody writes, the sweep still runs each of those rules.
 *
 * Real: the task store, the threads store on the JSON files and on the database, the views.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-closed-sweep-keeps-views'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _setRacyMsForTest } from '../../../src/utils/json-kept.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { addTasksBulk } from '../../../src/core/task-manager.js'
import { closeThreadsDb, threadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _forgetThreadsSyncForTesting, _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { nodeThreadsView, nodeViewStats } from '../../../src/core/org/node-view.js'
import { setDecisionOneCard, setJoinLater } from '../../../src/core/org/thread-one-matter.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const DAY = 24 * 3600_000
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const card = (id: string, more: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Bed ${id}`, state: 'answered', reply: 'Watered.', replyAt: ago(20), createdAt: ago(20), updatedAt: ago(20), by: 'human',
  messages: [{ id: `tm-${id}`, at: ago(20), text: `Water ${id}`, via: 'chat' }], ...more,
} as OrgThread)
const closedFor = (days: number): Partial<OrgThread> => ({ closed: { how: 'acked', at: ago(days), by: 'human' } })

/** A node's threads put on disk as they are, with no write of the store's: a node nobody wrote since. */
async function seed(node: string, threads: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads }))
  await store.readThreads(node)
}

const swept: string[] = []
beforeAll(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _setThreadsExportEveryForTesting(0)
  // A file written this moment is read each time, never kept: here it is kept at once, no wait.
  _setRacyMsForTest(-1e15)
  bus.subscribe('test-closed-sweep', (e) => {
    const d = e.data as { taskId?: string; kind?: string }
    if (d.kind === 'swept') swept.push(d.taskId!)
  }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
})
afterAll(async () => {
  bus.unsubscribe('test-closed-sweep')
  setDecisionOneCard(false)
  setJoinLater(false)
  _resetThreadsBackendForTesting(undefined)
  _setThreadsExportEveryForTesting(undefined)
  _setRacyMsForTest(null)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false, 'json'], ['the database', true, 'db']] as const)('the sweep of closed threads, on %s', (_name, onDb, tag) => {
  const LEAD = `vp-grove-${tag}`
  const TASK = `grove-${tag}`
  const lists = async () => [(await store.readThreads(LEAD)).threads, (await store.readThreads(TASK)).threads]
  const viewsComputedBy = async (run: () => Promise<unknown>) => { const c0 = nodeViewStats().computed; await run(); return nodeViewStats().computed - c0 }
  const readAll = async () => { await nodeThreadsView(LEAD); await nodeThreadsView(TASK) }

  beforeAll(async () => {
    _resetThreadsBackendForTesting(onDb)
    expect(await useThreadsDb()).toBe(onDb)
    await addTasksBulk([
      { id: LEAD, title: `Grove VP ${tag}`, org_role: 'lead', project: `Grove ${tag}`, phase: 'IN_PROGRESS', status: 'todo', created_at: ago(30) },
      { id: TASK, title: 'Prune the pear trees', project: `Grove ${tag}`, parent_task_id: LEAD, phase: 'IN_PROGRESS', status: 'todo', created_at: ago(30) },
    ] as never)
    // The lead's card names the task, so the lead's view reads the task's threads too.
    await store.writeThreadsFor(LEAD, (cur) => ({ file: { ...cur, threads: [card(`th-lead-${tag}`, { tasks: [TASK] }), card(`th-rest-${tag}`, closedFor(1))] }, out: null }))
    await store.writeThreadsFor(TASK, (cur) => ({ file: { ...cur, threads: [card(`th-open-${tag}`), card(`th-kept-${tag}`, closedFor(2))] }, out: null }))
  })

  it('with nothing due, leaves every view and every shared list as it was', async () => {
    await readAll()
    expect(await viewsComputedBy(readAll), 'a second read of unchanged threads').toBe(0)
    const before = await lists()
    swept.length = 0

    expect(await store.sweepClosedThreads()).toBe(0)

    expect(await viewsComputedBy(readAll), 'views computed again after a sweep that deleted nothing').toBe(0)
    const after = await lists()
    after.forEach((list, i) => expect(list).toBe(before[i]))
    expect(swept).toEqual([])
  })

  it('any write that changes nothing leaves the shared list as it was; one that changes a thread is read at once', async () => {
    const [lead, task] = await lists()
    await store.writeThreadsFor(TASK, (cur) => ({ file: cur, out: null }))
    expect((await lists())[1]).toBe(task)

    await store.patchThread(TASK, `th-open-${tag}`, { title: 'Bed by the wall' }, 'human')
    const [leadAfter, taskAfter] = await lists()
    expect(taskAfter!.find((t) => t.id === `th-open-${tag}`)!.title).toBe('Bed by the wall')
    expect(leadAfter).toBe(lead)
  })

  it('a closed thread past its week is deleted and told, and no other node is touched', async () => {
    const due = `th-due-${tag}`
    // Closed two days ago: a sweep run as if 5.5 days later finds this one past its week, and no other.
    await store.writeThreadsFor(TASK, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => !t.closed), card(due, closedFor(2))] }, out: null }))
    const [lead] = await lists()
    swept.length = 0

    expect(await store.sweepClosedThreads(Date.now() + 5.5 * DAY)).toBe(1)

    const [leadAfter, task] = await lists()
    expect(task!.map((t) => t.id)).toEqual([`th-open-${tag}`])
    expect(swept).toEqual([TASK])
    expect(leadAfter).toBe(lead)
  })

  it('a closed thread past its week with a thread still under it is never deleted, marked or not, the switch off', async () => {
    const node = `vp-orchard-${tag}`
    const id = (n: number) => `th-00000000${onDb ? 'd' : 'a'}00${n}`
    const under = (parent: string) => ({ branchOf: { id: parent, by: 'human', at: ago(9), via: 'moved' as const } })
    // Stored as an older release leaves it: no mark on the parent; a closed one between it and the open one.
    await seed(node, [card(id(1), closedFor(8)), card(id(2), { ...closedFor(8), ...under(id(1)) }), card(id(3), under(id(2))), card(id(4), closedFor(8))])
    expect(await store.sweepClosedThreads()).toBe(1)
    const ids = async () => (await store.readThreads(node)).threads.map((t) => t.id).sort()
    const kept = [id(1), id(2), id(3)]
    expect(await ids()).toEqual(kept)
    // Any write after it, and the next sweep, keep them with their messages.
    await store.patchThread(node, id(3), { title: 'Bed three' }, 'human')
    expect(await store.sweepClosedThreads()).toBe(0)
    expect(await ids()).toEqual(kept)
    expect((await store.readThreads(node)).threads.every((t) => t.messages.length === 1)).toBe(true)
  })

  it('a card folded under a decision comes back at the sweep once the switch is off, though nobody writes its node', async () => {
    setDecisionOneCard(true)
    setJoinLater(true)
    const node = `grove-fold-${tag}`
    const by = `task:${node}` as const
    const why = { user_kind: 'spending' as const, user_kind_why: 'the dearer choice costs twice the budget he set' }
    const options = [{ label: 'Balcony rail', recommended: true }, { label: 'Windowsill' }]
    const clockPast = (iso: string) => vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(iso)), { interval: 1 })
    const old = await store.openNodeThread(node, { title: 'Basil pots', text: 'One big pot or three small ones?', reply: 'Both pots were priced this week. Once you pick, I order the pots today.', from: 'node', state: 'needs', ask: 'One big pot or three small ones?', options: [{ label: 'One big pot', recommended: true }, { label: 'Three small ones' }], ...why }, by)
    await clockPast(old.needsAt!)
    const at = new Date().toISOString()
    await store.fileThreadMessage(node, { text: 'Forget pots. Ask me where the basil should stand instead.', via: 'follow-up', threadId: old.id, at })
    await clockPast(at)
    await store.patchThread(node, old.id, { state: 'answered', reply: 'Set the pot question aside, as you asked.' }, by)
    await store.openNodeThread(node, { title: 'Basil spot', text: 'Windowsill or balcony rail?', reply: 'Both spots were measured this week. Once you pick, I move the basil there today.', from: 'node', state: 'needs', ask: 'Windowsill or balcony rail?', options, ...why, supersedes: [old.id] }, by)
    const folded = async () => (await store.readThreads(node)).threads.find((t) => t.id === old.id)!
    expect((await folded()).foldedUnder, 'the setup folded the old card').toBeTruthy()

    setDecisionOneCard(false)
    expect(await store.sweepClosedThreads()).toBe(0)

    expect(await folded()).toMatchObject({ state: 'answered' })
    expect((await folded()).foldedUnder).toBeUndefined()
  })

  describe('on a node nobody writes, the sweep still', () => {
    const node = (what: string) => `idle-${what}-${tag}`
    const one = async (n: string, id: string) => (await store.readThreads(n)).threads.find((t) => t.id === id)!
    const mark = { into: 'th-into', at: ago(1) }

    it('takes a code out of a stored title', async () => {
      const CODE = '739204'
      const n = node('title')
      await seed(n, [card('th-code', { title: CODE, titled: true })])
      // The database cleans a file it takes in: its row is put back as an older build left it.
      if (onDb) {
        const row = threadsDb().prepare('SELECT body FROM threads WHERE node = ? AND id = ?').get(n, 'th-code') as { body: string }
        threadsDb().prepare('UPDATE threads SET body = ? WHERE node = ? AND id = ?').run(JSON.stringify({ ...JSON.parse(row.body), title: CODE }), n, 'th-code')
        _forgetThreadsSyncForTesting()
      }
      const stored = async () => onDb
        ? (threadsDb().prepare('SELECT body FROM threads WHERE node = ? AND id = ?').get(n, 'th-code') as { body: string }).body
        : fsp.readFile(path.join(WALNUT_HOME, 'org', 'threads', `${n}.json`), 'utf8')
      expect(await stored(), 'the setup stored the code').toContain(CODE)

      await store.sweepClosedThreads()

      expect(await stored()).not.toContain(CODE)
      expect((await one(n, 'th-code')).title).not.toContain(CODE)
    })

    it('brings back a card folded under a decision that is gone (foldedUnder alone)', async () => {
      const n = node('fold')
      await seed(n, [card('th-old', { state: 'pending', foldedUnder: mark })])
      expect((await one(n, 'th-old')).foldedUnder).toBeTruthy()
      await store.sweepClosedThreads()
      expect(await one(n, 'th-old')).toMatchObject({ state: 'answered' })
      expect((await one(n, 'th-old')).foldedUnder).toBeUndefined()
    })

    it('makes a join whose target no longer waits on his decision (joinAfter alone)', async () => {
      setJoinLater(true)
      const n = node('join')
      // Two of the node's own posts: a post never goes under his own ask.
      const post = { by: `task:${n}` as const, opener: { text: 'Where the basil stands', at: ago(20), from: 'task' as const, by: `task:${n}` as const }, messages: [] }
      await seed(n, [card('th-into', post), card('th-old', { ...post, joinAfter: { ...mark, by: `task:${n}`, asked: true } })])
      expect((await one(n, 'th-old')).joinAfter).toBeTruthy()
      await store.sweepClosedThreads()
      expect((await one(n, 'th-old')).mergedInto?.id).toBe('th-into')
    })
  })
})
