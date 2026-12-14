/**
 * The shared Threads view (src/core/org/node-view.ts) across reads and writes that overlap, and its
 * readers when it cannot be read (review of 2026-12-14, F1 to F3):
 *   F1  a read that joins a computation already running gets a view of the inputs as they are when
 *       it ends, not as they were when it began (a task's own thread written meanwhile);
 *   F3  a read of another node's threads that a write of them overtook is not kept for the next
 *       check of a kept view (node-view-compute.ts threadsForPointers);
 *   F2  a view that cannot be read hides nothing: the push still buzzes every thread that entered
 *       needs, and the owed waits still list the node's threads and every node after it.
 *
 * What's real: the threads store (JSON mode), the task store, node-view.ts, node-view-compute.ts,
 * owed-waits.ts. Mocked: the constants (a temp home), the push's send (recorded), and for one read
 * at a time a pause after a computation (F1) or a failure of the view (F2).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-node-view-races'))
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => false, isProcessAliveAsync: async () => false }))

const ctl = vi.hoisted(() => ({
  /** A computation pauses here once its work is done, when armed (F1). */
  hold: null as null | Promise<void>,
  reached: null as null | (() => void),
  /** Nodes whose view read fails (F2). */
  failFor: new Set<string>(),
  buzzed: [] as string[],
}))
vi.mock('../../../src/core/org/node-view-compute.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/org/node-view-compute.js')>()
  return {
    ...actual,
    computeNodeView: async (...args: Parameters<typeof actual.computeNodeView>) => {
      const out = await actual.computeNodeView(...args)
      const hold = ctl.hold
      if (hold) { ctl.hold = null; ctl.reached?.(); await hold }
      return out
    },
  }
})
vi.mock('../../../src/core/org/node-view.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/org/node-view.js')>()
  return {
    ...actual,
    nodeThreadsView: async (...args: Parameters<typeof actual.nodeThreadsView>) => {
      if (ctl.failFor.has(args[0])) throw new Error('the view could not be read')
      return actual.nodeThreadsView(...args)
    },
  }
})
vi.mock('../../../src/core/push/thread-push.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/push/thread-push.js')>(),
  onThreadsEnteredNeeds: async (_task: string, threads: ReadonlyArray<{ id: string }>) => { ctl.buzzed.push(...threads.map((t) => t.id)); return [] },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { sortedThreads } from '../../../src/core/org/threads-model.js'
import { addTasksBulk, listTasks } from '../../../src/core/task-manager.js'
import { nodeView, patchThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { nodeThreadsView, nodeViewStats, _forgetNodeViewsForTesting } from '../../../src/core/org/node-view.js'
import { threadsForPointers } from '../../../src/core/org/node-view-compute.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import { threadWaitItems } from '../../../src/core/sessions/owed-waits.js'

const DAY = 86_400_000
// The clock: real time moved on by `offset`, so a file just written is past the store's racy window (json-kept.ts).
let offset = 0
const realNow = Date.now
const now = () => realNow() + offset
const iso = (ms: number) => new Date(ms).toISOString()
const later = () => { offset += 150 }

const MAIN = 'main-races'
const VP = 'vp-races'
const BELOW = 'races-below'
const WORKER = 'races-worker'
const SUBJECT = 'Seedling trays for the greenhouse benches'
const m = (id: string, at: string) => [{ id: `tm-${id}`, at, text: `About ${id}`, via: 'chat' }]

async function setThreads(node: string, threads: object[] | ((ts: OrgThread[]) => OrgThread[])): Promise<void> {
  await writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: typeof threads === 'function' ? threads(cur.threads.map((t) => ({ ...t }))) : threads as OrgThread[] }, out: null }))
  later()
}

/** The VP waits on a task below for a subject; that task's own thread holds the result (a result the VP carries). */
async function scene(): Promise<void> {
  _forgetNodeViewsForTesting()
  setThreadsPopUp(true)
  const at = iso(now() - 2 * DAY)
  await setThreads(VP, [{ id: 'th-races-carry', title: SUBJECT, state: 'pending', tasks: [BELOW], messages: m('carry', at), createdAt: at, updatedAt: at }])
  await setThreads(BELOW, [{ id: 'th-races-result', title: `${SUBJECT}: done and live`, state: 'answered', reply: 'It is done and live.', reply_by: `task:${BELOW}`, replyAt: iso(now()), tasks: [BELOW], messages: m('result', iso(now() - 60_000)), createdAt: iso(now() - 60_000), updatedAt: iso(now()) }])
  expect((await fresh(VP)).carried.map((c) => c.thread.id), 'the scene carries the result below').toEqual(['th-races-result'])
}
/** The result below is no result any more (its task works on it again). */
const resultWithdrawn = (ts: OrgThread[]) => ts.map((t) => ({ ...t, state: 'working' as const, updatedAt: iso(now()) }))

async function fresh(node: string) {
  return nodeView(node, sortedThreads((await readThreads(node)).threads), undefined, {})
}
const plain = (v: unknown) => JSON.parse(JSON.stringify(v))

beforeAll(async () => {
  vi.spyOn(Date, 'now').mockImplementation(now)
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const at = iso(now() - 30 * DAY)
  const row = (id: string, extra: Partial<Task>) => ({ id, title: `Task ${id}`, project: 'Greenhouse', phase: 'IN_PROGRESS', status: 'todo', created_at: at, updated_at: at, ...extra } as never)
  await addTasksBulk([
    row(MAIN, { title: 'Main', org_role: 'main', project: '' }),
    row(VP, { title: 'Greenhouse VP', org_role: 'lead', parent_task_id: MAIN }),
    row(BELOW, { parent_task_id: VP, user_status: { state: 'working', source: 'session', at } } as never),
    row(WORKER, { parent_task_id: VP }),
  ])
}, 60_000)
afterEach(() => { setThreadsPopUp(false); ctl.hold = null; ctl.failFor.clear(); ctl.buzzed.length = 0 })
afterAll(async () => {
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('F1: a read that joins a running computation', () => {
  it('gets the view of the inputs as they are when it ends: a task\'s own thread written meanwhile', async () => {
    await scene()
    let release!: () => void
    ctl.hold = new Promise<void>((r) => { release = r })
    const reached = new Promise<void>((r) => { ctl.reached = r })
    const first = nodeThreadsView(VP)
    await reached
    // The first read's computation has read the result below; it is withdrawn before the next read comes.
    await setThreads(BELOW, resultWithdrawn)
    const joined0 = nodeViewStats().joined
    const second = nodeThreadsView(VP)
    await vi.waitFor(() => expect(nodeViewStats().joined, 'the second read joined the first one\'s computation').toBe(joined0 + 1))
    release()
    const [a, b] = await Promise.all([first, second])
    expect(a.carried.map((c) => c.thread.id), 'the first read is the view as it began').toEqual(['th-races-result'])
    const want = await fresh(VP)
    expect(want.carried).toEqual([])
    expect(plain(b), 'the joined read is the view now').toEqual(plain(want))
  })
})

describe('F3: a read of another node\'s threads that a write of them overtook', () => {
  it('is not kept, so a kept view is checked against the threads as written', async () => {
    await scene()
    // A kept view that read the result below.
    expect((await nodeThreadsView(VP)).carried.map((c) => c.thread.id)).toEqual(['th-races-result'])
    let during: Promise<unknown> | null = null
    await writeThreadsFor(BELOW, (cur) => {
      // A pointer read of BELOW while its write runs (another node's view, a status pass).
      during ??= threadsForPointers(BELOW)
      return { file: { ...cur, threads: resultWithdrawn(cur.threads) }, out: null }
    })
    await during
    later()
    const want = await fresh(VP)
    expect(want.carried).toEqual([])
    expect(plain(await nodeThreadsView(VP)), 'the kept view after the write').toEqual(plain(want))
  })
})

describe('F2: a view that cannot be read hides nothing', () => {
  const needs = (id: string, at: string) => ({
    id, title: 'Tray size for the benches', state: 'needs', ask: 'Choose the tray size for the seedlings?', tasks: [WORKER],
    user_kind: 'user_own', user_kind_why: 'He picks the trays himself',
    messages: m(id, at), createdAt: at, updatedAt: at,
  })

  it('the push buzzes every thread that entered needs', async () => {
    _forgetNodeViewsForTesting()
    for (const fail of [false, true]) {
      ctl.buzzed.length = 0
      if (fail) ctl.failFor.add(VP); else ctl.failFor.clear()
      const id = `th-races-push-${fail ? 'f' : 'o'}`
      const at = iso(now() - DAY)
      await setThreads(VP, [{ ...needs(id, at), state: 'answered', reply: 'Small trays for now.', reply_by: `task:${VP}`, replyAt: at }])
      await patchThread(VP, id, { state: 'needs', reply: 'The benches take small or large trays; large ones hold twice the seedlings.', user_kind: 'user_own', user_kind_why: 'He picks the trays himself' }, `task:${VP}`)
      await vi.waitFor(() => expect(ctl.buzzed, fail ? 'with the view failing' : 'with the view read').toEqual([id]))
    }
  })

  it('the owed waits list the threads of a node whose view fails, and of every node after it', async () => {
    _forgetNodeViewsForTesting()
    const at = iso(now() - DAY)
    await setThreads(VP, [needs('th-races-owed-vp', at)])
    await setThreads(MAIN, [needs('th-races-owed-main', at)])
    const worker = (await listTasks()).find((t) => t.id === WORKER)!
    const ids = async () => (await threadWaitItems(worker, await listTasks(), false)).map((w) => w.id).sort()
    const want = ['th-races-owed-main', 'th-races-owed-vp']
    expect(await ids(), 'with every view read').toEqual(want)
    for (const node of [VP, MAIN]) {
      ctl.failFor.clear(); ctl.failFor.add(node)
      expect(await ids(), `with ${node}'s view failing`).toEqual(want)
    }
  })
})
