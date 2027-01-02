/**
 * What the primary says of the companion's copy (src/core/replication/copy-behind.ts, leader/copy-word.ts), and
 * what the companion keeps of it (backup-leader.ts).
 *
 * The primary's side is compared, never fed: whatever says that a task is not free to start (its row, its
 * session's record, the link of the two, a start under way that has written nothing yet) counts as behind until
 * the companion took it, with no event and no list of writers. It is said at once, not with the next beat. Real:
 * the two stores, their copy rounds and the follower's side of a round; only the wire is a function call.
 *
 * The companion's side: the last word does not outlive its restart, since it may have missed a newer one while it
 * was down: its copy is "not known whole" until the primary said it once more.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-copy-behind'))
const world = vi.hoisted(() => ({ on: true, beats: [] as Array<Record<string, unknown>> }))
vi.mock('../../../src/core/replica-takeover.js', async (original) => ({
  ...await original<typeof import('../../../src/core/replica-takeover.js')>(), leaderExperimentOn: async () => world.on,
}))
vi.mock('../../../src/web/routes/events-v1.js', () => ({ forwardMobileEventToBridge: async (_kind: string, frame: Record<string, unknown>) => { world.beats.push(frame); return true } }))

import { tasksBehind } from '../../../src/core/replication/copy-behind.js'
import { createBackupLeader } from '../../../src/core/leader/backup-leader.js'
import { startLeaderHeartbeat } from '../../../src/core/leader/primary-leader.js'
import { createRowSetFollower, serialChain, type RowSetState } from '../../../src/core/replication/kind-follower.js'
import { syncCopyKinds } from '../../../src/core/replication/kinds/copy-kind.js'
import { SESSIONS_KIND } from '../../../src/core/replication/kinds/sessions.js'
import { TASKS_KIND, _resetTaskReplicaForTesting, syncTaskReplica } from '../../../src/core/replication/task-replica.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { applyStartGiven } from '../../../src/core/offline-merge/given-starts.js'
import { noteDrainEnded } from '../../../src/core/offline-merge/journals-read.js'
import { noteStarting } from '../../../src/core/sessions/starting-now.js'
import { closeDb } from '../../../src/core/task-db.js'
import { addTask, deleteTask, linkSession, taskStoreForReplica, updateTaskRaw } from '../../../src/core/task-manager.js'
import { memTarget } from '../../helpers/replica-kind-harness.js'

/** The companion's store of one kind, in memory, over the real follower's side. */
function follower(kind: string, schemaVersion: number, key: (r: never) => string, ordered: boolean) {
  const rows = new Map<string, unknown>()
  const state: RowSetState = { asOf: 0, at: 0, order: [], hashes: {} }
  return createRowSetFollower<object>({
    kind, schemaVersion, label: 'test copy', log: { info: () => {}, warn: () => {} }, removalFloor: 50, ordered, digest: true,
    serial: serialChain(), load: async () => state, save: async () => {}, isRow: (v): v is object => !!v && typeof v === 'object', key: key as never,
    localKeys: async () => [...rows.keys()],
    apply: async ({ rows: put = [], removeIds = [] }) => { for (const r of put) rows.set((key as (r: unknown) => string)(r), r); for (const id of removeIds) rows.delete(id); return { skipped: [] } },
    held: async () => ({ has: () => false, orderWriteRecent: () => false }), changed: () => {},
  })
}
let round = async (_which: 'tasks' | 'sessions' | 'both' = 'both'): Promise<void> => {}
function newCompanion(): void {
  _resetTaskReplicaForTesting()
  const tasks = { ...memTarget('companion', { handler: follower('tasks', TASKS_KIND.schemaVersion, TASKS_KIND.key as never, true) }), kind: 'companion' as const }
  const sessions = { ...memTarget('companion', { handler: follower('sessions', SESSIONS_KIND.schemaVersion, SESSIONS_KIND.key as never, false) }), kind: 'companion' as const }
  round = async (which = 'both') => {
    if (which !== 'sessions') expect((await syncTaskReplica({ view: taskStoreForReplica, targets: () => [tasks] })).find((r) => r.kind === 'tasks')).toMatchObject({ action: expect.stringMatching(/^(synced|unchanged)$/) })
    if (which !== 'tasks') expect(await syncCopyKinds([SESSIONS_KIND], { targets: () => [sessions] })).toMatchObject([{ action: expect.stringMatching(/^(synced|unchanged)$/) }])
  }
}
let n = 0
const sid = (): string => `abababab-7777-4777-8777-${String(++n).padStart(12, '0')}`
const task = async (title = 'Tar the hull') => (await addTask({ title, project: 'Dock' })).task.id
const starting = (id: string) => updateTaskRaw(id, { last_start: { id: 'a1', at: new Date().toISOString(), state: 'starting', host: 'devbox' } } as never, { source: 'task-start' })

beforeEach(() => { world.on = true; world.beats = []; newCompanion() })
afterAll(() => closeDb())

describe('the tasks the companion\'s copy is behind on', () => {
  it('nothing is known before the first whole round of both copies', async () => {
    await task()
    expect(await tasksBehind()).toBe('many')
    await round('tasks')
    expect(await tasksBehind()).toBe('many')
    await round('sessions')
    expect(await tasksBehind()).toEqual([])
  })

  it('every write of a start counts by itself until the companion took it, with no event of its own', async () => {
    const id = await task(), s = sid()
    await round()
    const writes: Array<[string, () => Promise<unknown>]> = [
      ['the start', () => starting(id)],
      ['its session\'s record', () => createSessionRecord(s, id, 'Dock', '/srv/dock', { host: 'devbox', initialProcessStatus: 'running' })],
      ['the link of the two', () => linkSession(id, s)],
      ['a queued start', () => updateTaskRaw(id, { start_queue: { at: 'x', host: 'devbox', reason: 'r' } } as never, { push: false, source: 'start-queue' })],
      ['an edit', () => updateTaskRaw(id, { description: 'Two coats' }, { source: 'test' })],
    ]
    for (const [what, write] of writes) {
      await write()
      expect(await tasksBehind(), what).toEqual([id])
      await round()
      expect(await tasksBehind(), `${what}, taken`).toEqual([])
    }
    // Its record alone, and the round of the tasks lands first: still behind.
    const other = await task('Oil the winch')
    await round()
    await createSessionRecord(sid(), other, 'Dock', '/srv/dock', { host: 'devbox', initialProcessStatus: 'running' })
    await round('tasks')
    expect(await tasksBehind()).toEqual([other])
  })

  it('a start the companion gave to a machine this server has not read yet counts until it was read', async () => {
    const id = await task()
    await round()
    applyStartGiven({ hostKey: 'companion', remap: new Map(), result: { replayed: 0, skipped: 0 } } as never, { seq: 1, at: 1, kind: 'start-given', taskId: id, host: 'devbox' })
    expect(await tasksBehind()).toEqual([id])
    const at = Date.now()
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(at), { interval: 1 })
    noteDrainEnded(['devbox'], false)
    expect(await tasksBehind()).toEqual([])
  })

  it('so do a start that has written nothing yet, and a task deleted here', async () => {
    const id = await task(), gone = await task('Splice the line')
    await round()
    const done = noteStarting(id)
    expect(await tasksBehind()).toEqual([id])
    done()
    expect(await tasksBehind()).toEqual([])
    await deleteTask(gone)
    expect(await tasksBehind()).toEqual([gone])
  })

  it('more than are named: many, until the next whole round', async () => {
    await round()
    for (let i = 0; i < 201; i++) await task(`Buoy ${i}`)
    expect(await tasksBehind()).toBe('many')
    await round()
    expect(await tasksBehind()).toEqual([])
  }, 60_000)

  it('is said at once, not with the next beat; with the switch off, never', async () => {
    const id = await task()
    await round()
    const beat = startLeaderHeartbeat()
    try {
      await vi.waitFor(() => expect(world.beats.at(-1)?.tasksBehind).toEqual([]), 5_000)
      await starting(id)
      // The next beat is 15 s away.
      await vi.waitFor(() => expect(world.beats.at(-1)?.tasksBehind).toEqual([id]), 5_000)
      expect(world.beats).toHaveLength(2)
    } finally { beat.stop() }
    world.on = false
    world.beats = []
    const off = startLeaderHeartbeat()
    try {
      await vi.waitFor(() => expect(world.beats).toHaveLength(1), 5_000)
      expect(world.beats[0]).not.toHaveProperty('tasksBehind')
    } finally { off.stop() }
  })
})

describe('the companion and the primary\'s last word', () => {
  it('a short restart keeps it; an older build\'s file says none until the primary does; an older primary\'s silence takes it back', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-last-word-'))
    const stateFile = path.join(dir, 'companion.json')
    const make = () => createBackupLeader({ now: () => Date.now(), takeoverMs: 60_000, hosts: () => [], request: async () => ({ ok: true }), stateFile })
    const saved = async () => JSON.parse(await fs.readFile(stateFile, 'utf8').catch(() => '{}')) as Record<string, unknown>
    try {
      const first = make()
      expect(first.tasksBehind()).toBeNull()
      first.noteHeartbeat({ walnutId: 'walnut-word', tasksBehind: 'many' })
      first.noteHeartbeat({ walnutId: 'walnut-word', tasksBehind: ['mtaskhull-0001'] })
      expect(first.tasksBehind()).toEqual(['mtaskhull-0001'])
      await vi.waitFor(async () => expect(await saved()).toEqual({ walnutId: 'walnut-word', word: { behind: ['mtaskhull-0001'], at: expect.any(Number) } }), 5_000)
      const restarted = make()
      await restarted.tick()
      expect(restarted.tasksBehind()).toEqual(['mtaskhull-0001'])
      // An older build kept the word there with no time: how old it is cannot be told.
      await fs.writeFile(stateFile, JSON.stringify({ walnutId: 'walnut-word', tasksBehind: [] }))
      const second = make()
      await second.tick()
      expect([second.status().walnutId, second.tasksBehind()]).toEqual(['walnut-word', null])
      second.noteHeartbeat({ walnutId: 'walnut-word', tasksBehind: [] })
      expect(second.tasksBehind()).toEqual([])
      second.noteHeartbeat({ walnutId: 'walnut-word' })
      expect(second.tasksBehind()).toBeNull()
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })
})
