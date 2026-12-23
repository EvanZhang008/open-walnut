/**
 * After one task write, the readers that follow it make at most one id map of the board between them.
 *
 * 2026-12-23: the org's places, the results popped up to a node, the status pass, each Threads view,
 * the hosts' copies and the followers of a status each made their own map of 9,400 tasks after every
 * task write. They share tasks-by-id.ts tasksByIdOf now; board-id-map-ratchet.test.ts reads the
 * source for a new one of the usual forms, this test counts what is really made, however it is
 * written: every Map that is given the id of each task of the board as a key while the readers run.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-one-id-map'))
vi.mock('../../src/utils/process.js', () => ({ isProcessAlive: () => false, isProcessAliveAsync: async () => false }))

import { WALNUT_HOME } from '../../src/constants.js'
import type { Task } from '../../src/core/types.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { addTasksBulk, getTask, taskStoreSnapshot, updateTaskRaw } from '../../src/core/task-manager.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import { nodeThreadsView } from '../../src/core/org/node-view.js'
import { orgTasks } from '../../src/core/org/org-store.js'
import { orgPlaces } from '../../src/core/org/thread-follow.js'
import { poppedIndex } from '../../src/core/org/thread-popup.js'
import { followContext } from '../../src/core/sessions/status-push.js'
import { handedAsksOf } from '../../src/core/handed-asks.js'
import { matterIndex } from '../../src/core/ask-matter.js'
import { buildChangedHostSlice } from '../../src/core/host-slice.js'
import { buildSessionProjection } from '../../src/core/session-projection.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'

const LEADS = ['lead-orchard', 'lead-mill']
const WORKERS = Array.from({ length: 40 }, (_, i) => `worker-${i}`)
const FAR = Array.from({ length: 160 }, (_, i) => `far-${i}`)

beforeAll(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const at = '2026-12-01T08:00:00.000Z'
  const row = (id: string, extra: Partial<Task>) => ({ id, title: `Task ${id}`, project: 'Elsewhere', phase: 'IN_PROGRESS', status: 'todo', created_at: at, updated_at: at, ...extra }) as never
  await addTasksBulk([
    row('main-node', { title: 'Main', org_role: 'main', project: '' }),
    row(LEADS[0]!, { title: 'Orchard lead', org_role: 'lead', project: 'Orchard', parent_task_id: 'main-node' }),
    row(LEADS[1]!, { title: 'Mill lead', org_role: 'lead', project: 'Mill', parent_task_id: 'main-node' }),
    ...WORKERS.map((id, i) => row(id, { project: i % 2 ? 'Mill' : 'Orchard', parent_task_id: LEADS[i % 2]!, tags: [`ticket:TKT-${1100 + i}`] })),
    ...FAR.map((id) => row(id, {})),
  ])
  const thread = (id: string, state: string, task: string) => ({
    id, title: `Seed order ${id}`, state, tasks: [task], createdAt: at, updatedAt: at, messages: [{ id: `tm-${id.slice(3)}`, at, text: 'About the seed order', via: 'chat' }],
    ...(state === 'needs' ? { ask: 'Pick the seed supplier?' } : { reply: 'The seeds are ordered.', reply_by: 'task:x', replyAt: at }),
  }) as unknown as OrgThread
  for (const [k, node] of ['main-node', ...LEADS].entries()) {
    await writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [thread(`th-0000${k}1`, 'needs', WORKERS[k]!), thread(`th-0000${k}2`, 'answered', WORKERS[k + 2]!)] }, out: null }))
  }
}, 60_000)
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => undefined) })

/** The maps given every id of `ids` as a key while `run` ran, each with where its first key was set. */
async function boardMapsMadeBy(ids: ReadonlySet<string>, run: () => Promise<unknown>): Promise<string[]> {
  const given: Array<{ map: object; n: number; where: string }> = []
  const known = new WeakMap<object, number>()
  const count = (map: object, key: unknown): void => {
    if (typeof key !== 'string' || !ids.has(key)) return
    const at = known.get(map)
    if (at !== undefined) { given[at]!.n++; return }
    known.set(map, given.length)
    given.push({ map, n: 1, where: (new Error().stack ?? '').split('\n').filter((l) => /src\//.test(l)).slice(0, 4).join('\n') })
  }
  const real = Map.prototype.set
  // eslint-disable-next-line no-extend-native
  Map.prototype.set = function set(this: Map<unknown, unknown>, key: unknown, value: unknown) { count(this, key); return real.call(this, key, value) } as typeof real
  try { await run() } finally { Map.prototype.set = real }
  return given.filter((x) => x.n >= ids.size).map((x) => x.where)
}

const READERS: Record<string, () => Promise<unknown>> = {
  'one task by id': () => getTask(FAR[1]!),
  'the phone\'s session list': () => buildSessionProjection(),
  'the org places': async () => orgPlaces(await orgTasks()),
  'the results popped up to Main': () => poppedIndex({ onlyViewer: 'main-node', answerable: true }),
  'the followers of a status': async () => followContext(await taskStoreSnapshot()),
  'the matter index': async () => matterIndex(await taskStoreSnapshot()).own(WORKERS[0]!),
  'the status pass': () => syncUserStatuses(new Set([WORKERS[0]!, WORKERS[1]!])),
  'the threads of Main': () => nodeThreadsView('main-node'),
  'the threads of a lead': () => nodeThreadsView(LEADS[0]!),
  'a task\'s handed asks': () => handedAsksOf(WORKERS[2]!),
  'a host\'s copy': () => buildChangedHostSlice('devbox-a', null),
}

describe('one task write, then every reader of the board', () => {
  it('makes one id map of the board, whichever reader comes first', async () => {
    const readAll = async () => { for (const read of Object.values(READERS)) await read() }
    await readAll()
    await settleUserStatusSync()
    const ids = new Set((await taskStoreSnapshot()).map((t) => t.id))
    expect(ids.size).toBeGreaterThan(200)
    let n = 0
    const write = async () => { await updateTaskRaw(FAR[n % FAR.length]!, { summary: `Step ${++n}` } as never, { emitEvent: false } as never) }

    await write()
    const together = await boardMapsMadeBy(ids, readAll)
    expect(together.length, `made at:\n${together.join('\n\n')}`).toBeLessThanOrEqual(1)

    for (const [name, read] of Object.entries(READERS)) {
      await write()
      const alone = await boardMapsMadeBy(ids, async () => { await read(); await read() })
      expect(alone.length, `${name}, made at:\n${alone.join('\n\n')}`).toBeLessThanOrEqual(1)
    }
  }, 120_000)

  it('counts a map made by a loop, by pairs, or as a copy', async () => {
    const list = await taskStoreSnapshot()
    const ids = new Set(list.map((t) => t.id))
    expect(await boardMapsMadeBy(ids, async () => new Map(list.map((t) => [t.id, t])))).toHaveLength(1)
    expect(await boardMapsMadeBy(ids, async () => { const m = new Map<string, string>(); for (const t of list) m.set(t.id, t.title); return new Map(m) })).toHaveLength(2)
    expect(await boardMapsMadeBy(ids, async () => new Map(list.slice(1).map((t) => [t.id, t])))).toHaveLength(0)
  })
})
