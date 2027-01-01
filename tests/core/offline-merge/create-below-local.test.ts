/**
 * A subtask made while this server was away, and the local task above it (src/core/offline-merge/kept-with.ts
 * aboveCreate, apply-v2.ts applyTaskCreate, offline-handover.ts). The create is in one journal and the session that
 * made it in another, and nothing orders the two: whichever comes first, with the parent or one above the parent
 * local, and whatever the create says of itself, the project's service never gets the subtask. Against the real task
 * store, session tracker, ledger and conflict log, and a plugin that syncs the project:
 *   - a session or a parent that is not here yet is waited for, and what was done to the subtask waits behind it;
 *   - one that never comes is not waited for for ever: the subtask is then local, and the letter says so;
 *   - with nothing local above it, a subtask reaches the service in either order;
 *   - the whole row the companion sends live, or from its queue, keeps to the same.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-create-below-local'))

import { _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting, runOfflineHandover } from '../../../src/core/offline-handover.js'
import { _resetHostClocksForTesting } from '../../../src/core/offline-merge/host-clock.js'
import { _setCompanionForTesting } from '../../../src/core/offline-merge/companion-read.js'
import { conflictDir, readConflictLog, type ConflictEntry } from '../../../src/core/offline-merge/conflict-log.js'
import { conflictNeedsUser } from '../../../src/core/offline-merge/letter-rules.js'
import { registry } from '../../../src/core/integration-registry.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/task-db.js'
import { addTask, ensureProject, getTask, settleBackgroundPushes, updateTaskRaw } from '../../../src/core/task-manager.js'
import { applyTaskOp } from '../../../src/core/task-outbox.js'
import { mintTaskOpId } from '../../../src/core/task-op-id.js'
import type { Task } from '../../../src/core/types.js'
import { createMockPlugin, createSpySync } from '../plugin-test-utils.js'

const BOX = '__cloudbox__', COMPANION = 'companion', GARDEN = 'Garden', SERVICE = 'svc-garden'
const service = createSpySync()
/** What the service was given, by title. */
const given = () => [service.createTask, service.updateTask].flatMap((fn) => fn?.mock?.calls ?? []).map((c: unknown[]) => (c[0] as Task)?.title)
let n = 0
const sid = () => `ababab00-7777-4777-8777-${(++n).toString(16).padStart(12, '0')}`
const minted = () => `mgarden${(++n).toString(16).padStart(6, '0')}-aaaa`

/** A journal that keeps a record until it is acked. */
function journal(hostKey: string, records: Array<Record<string, unknown>>) {
  const pending = [...records]
  const waits: number[][] = []
  const drain = () => runOfflineHandover({
    hostKey, journalV2: true, alive: () => false, rescue: async () => {},
    send: async (cmd: string, p?: Record<string, unknown>) => {
      if (cmd === 'offline.drain') return { ok: true, records: pending.filter((r) => (p?.kinds as string[]).includes(String(r.kind)) && Number(r.seq) > Number(p?.after ?? 0)), more: false, now: Date.now(), writes: ['task-create-says-not-local'] }
      if (cmd === 'offline.ack') {
        for (const s of (p?.seqs as number[]) ?? []) { const i = pending.findIndex((r) => r.seq === s); if (i !== -1) pending.splice(i, 1) }
        if (Array.isArray(p?.waits)) waits.push(p.waits as number[])
      }
      return { ok: true }
    },
  } as never)
  return { pending, waits, drain }
}
const create = (taskId: string, title: string, more: Record<string, unknown>) => ({
  v: 2, seq: ++n, opId: mintTaskOpId(), rev: 1, at: Date.now() - 60_000, kind: 'task-create', taskId, fields: { title }, placement: { project: GARDEN }, ...more,
})
/** What the companion's machine writes of a session it started on a task of this server's own. */
const started = (s: string, taskId: string) => ({
  v: 2, seq: ++n, opId: `${mintTaskOpId()}-session`, rev: 1, at: Date.now() - 90_000, kind: 'session', actor: { kind: 'session', sid: s },
  sid: s, taskId, host: BOX, cwd: '/home/user/garden', mode: 'default', title: 'Rows', startedAt: Date.now() - 90_000, firstMessage: 'Rows', run: 'task', primaryTask: true,
})
const entriesOf = (taskId: string): ConflictEntry[] => {
  let files: string[] = []
  try { files = fs.readdirSync(conflictDir()).filter((f) => f.endsWith('.json')) } catch { return [] }
  return files.flatMap((f) => (readConflictLog(f.slice(0, -5))?.entries ?? []).filter((e) => e.taskId === taskId))
}

/** The task whose session makes the subtask: local itself, or in the service itself with a local one above it. */
async function parent(level: 'parent' | 'above' | 'above, in another project' | 'none'): Promise<string> {
  const title = `Bed ${++n}`
  if (level === 'none') return (await addTask({ title, project: GARDEN })).task.id
  const top = (await addTask({ title, project: GARDEN, source: 'local', private_asked: true })).task.id
  if (level === 'parent') return top
  const mid = (await addTask({ title: `${title}, north side`, project: level === 'above' ? GARDEN : 'Compost', parent_task_id: top })).task.id
  // A row as one filed before the task above it went local.
  await updateTaskRaw(mid, { source: level === 'above' ? SERVICE : 'local', sync_hold: null } as never, { source: 'test' })
  expect((await getTask(mid)).sync_hold ?? null).toBeNull()
  return mid
}

const waitsSpent = () => _setHandoverBackoffForTesting([1, 1], { notYetTries: 0, notYetWaitsMs: [0] })

beforeAll(async () => {
  service.createTask.mockImplementation(async () => ({ [SERVICE]: { id: `r${++n}` } }))
  await ensureProject(GARDEN, SERVICE)
})
beforeEach(() => {
  _resetOfflineHandoverForTesting()
  _resetHostClocksForTesting()
  _setHandoverBackoffForTesting([1, 1], { notYetWaitsMs: [0] })
  _setCompanionForTesting({ configured: async () => true, read: async () => undefined })
  registry.replace(SERVICE, createMockPlugin({ id: SERVICE, syncAudience: 'shared', sync: service }))
  service.createTask.mockClear()
})
afterAll(() => { _setCompanionForTesting(null); _setHandoverBackoffForTesting(null); closeDb() })

const SAYS = { 'not local': { notLocal: true }, 'as what is above it': { asAbove: true }, local: { localOnly: true }, nothing: {} }
const LEVELS = ['parent', 'above', 'above, in another project'] as const
const TABLE = [COMPANION, 'devbox'].flatMap((writer) => LEVELS.flatMap((level) => Object.keys(SAYS).flatMap((says) => ['session first', 'subtask first'].map((order) => ({ writer, level, says: says as keyof typeof SAYS, order })))))

describe('a subtask a session made while away, a local task above it', () => {
  it.each(TABLE)('$writer, local: $level, it says $says, $order: local, under its parent, and never in the service', async ({ writer, level, says, order }) => {
    const top = await parent(level), s = sid(), id = minted(), title = `Row ${n}`
    const box = journal(BOX, [started(s, top)])
    const made = journal(writer, [create(id, title, { actor: { kind: 'session', sid: s }, placement: level === 'above, in another project' ? { parentTaskId: top } : { project: GARDEN, parentTaskId: top }, ...SAYS[says] })])
    if (order === 'session first') await box.drain()
    await made.drain()
    if (order === 'subtask first') {
      expect(await getTask(id).catch(() => null)).toBeNull()
      expect(made.pending).toHaveLength(1)
      await box.drain()
      await made.drain()
    }
    expect(made.pending).toEqual([])
    expect(await getTask(id)).toMatchObject({ source: 'local', parent_task_id: top, sync_hold: expect.anything() })
    await settleBackgroundPushes()
    expect(given()).not.toContain(title)
  })

  it.each([COMPANION, 'devbox'])('%s: nothing local above it: in the service, in either order', async (writer) => {
    for (const first of ['session', 'subtask']) {
      const top = await parent('none'), s = sid(), id = minted(), title = `Open row ${n}`
      const box = journal(BOX, [started(s, top)])
      const made = journal(writer, [create(id, title, { actor: { kind: 'session', sid: s }, notLocal: true })])
      if (first === 'session') await box.drain()
      await made.drain()
      await box.drain()
      await made.drain()
      expect(await getTask(id)).toMatchObject({ parent_task_id: top, source: SERVICE })
      await vi.waitFor(() => expect(given()).toContain(title))
    }
  })

  it.each([COMPANION, 'devbox'])('%s: its session never comes: past the wait it is local, the letter says so, and what was done to it was kept behind it', async (writer) => {
    const s = sid(), id = minted(), title = `Lone row ${n}`
    const wrote = { v: 2, seq: n + 50, opId: mintTaskOpId(), rev: 1, at: Date.now() - 1_000, kind: 'task-fields', op: 'task_update', actor: { kind: 'session', sid: s }, taskId: id, fields: { description: { base: '', value: 'Ferns' } } }
    const other = minted()
    const made = journal(writer, [create(id, title, { actor: { kind: 'session', sid: s }, notLocal: true }), wrote, { ...create(other, 'Hedge', { notLocal: true }), seq: n + 60 }])
    n += 60
    await made.drain()
    // It waits with what is of it, and holds back nothing else there.
    expect(made.pending.map((r) => r.kind)).toEqual(['task-create', 'task-fields'])
    expect(made.waits.at(-1)).toEqual(made.pending.map((r) => r.seq))
    expect((await getTask(other)).title).toBe('Hedge')
    waitsSpent()
    await made.drain()
    expect(made.pending).toEqual([])
    expect(await getTask(id)).toMatchObject({ source: 'local', description: 'Ferns', sync_hold: { target: SERVICE, state: 'unjudged', asked: 'unknown' } })
    const [entry] = entriesOf(id)
    expect(entry).toMatchObject({ kind: 'parent-refused' })
    expect(entry!.reason).toContain('kept local')
    expect(conflictNeedsUser(entry!)).toBe(true)
    await settleBackgroundPushes()
    expect(given()).not.toContain(title)
  })

  it('a parent that is not here, from a record that names no session: waited for, then local in a project that syncs nowhere too', async () => {
    for (const project of [GARDEN, 'Compost']) {
      const id = minted(), top = minted(), title = `Cutting ${n}`
      const made = journal(COMPANION, [create(id, title, { notLocal: true, placement: { project, parentTaskId: top } })])
      await made.drain()
      expect(made.pending).toHaveLength(1)
      waitsSpent()
      await made.drain()
      expect(await getTask(id)).toMatchObject({ source: 'local', project, sync_hold: expect.anything() })
      await settleBackgroundPushes()
      expect(given()).not.toContain(title)
      _setHandoverBackoffForTesting([1, 1], { notYetWaitsMs: [0] })
    }
  })

  it('a session with no task, an outside program and a person are waited for by nobody', async () => {
    const s = sid()
    await createSessionRecord(s, '', '', '/home/user/garden', { host: 'devbox' } as never)
    const ids = [minted(), minted(), minted()]
    const made = journal('devbox', [create(ids[0], 'Gate', { actor: { kind: 'session', sid: s }, notLocal: true }), create(ids[1], 'Fence', { actor: { kind: 'session', sid: 'external' }, notLocal: true }), create(ids[2], 'Path', { notLocal: true })])
    await made.drain()
    expect(made.pending).toEqual([])
    for (const id of ids) expect((await getTask(id)).source).toBe(SERVICE)
  })
})

describe('the same, as the whole row the companion sends', () => {
  const row = (title: string, over: Partial<Task>): Task => {
    const at = new Date().toISOString()
    return { id: minted(), title, status: 'todo', phase: 'TODO', priority: 'none', project: GARDEN, source: 'local', session_ids: [], description: '', summary: '', note: '', created_at: at, updated_at: at, ...over } as Task
  }
  it.each([...LEVELS, 'not here', 'a maker the companion did not know', 'none'] as const)('local: %s', async (level) => {
    const known = (LEVELS as readonly string[]).includes(level) || level === 'none'
    const top = known ? await parent(level as 'parent') : level === 'not here' ? minted() : undefined
    const task = row(`Sown row ${++n}`, { ...(top ? { parent_task_id: top } : {}) })
    await applyTaskOp({ opId: mintTaskOpId(), type: 'create', at: new Date().toISOString(), task, ...(level.startsWith('a maker') ? { makerUnknown: true as const } : {}) })
    if (level === 'none') {
      expect(await getTask(task.id)).toMatchObject({ source: SERVICE })
      return void await vi.waitFor(() => expect(given()).toContain(task.title))
    }
    expect(await getTask(task.id)).toMatchObject({ source: 'local', sync_hold: expect.anything() })
    // Its own push would have gone out before that of a row that came after it.
    const later = row(`Later row ${n}`, {})
    await applyTaskOp({ opId: mintTaskOpId(), type: 'create', at: new Date().toISOString(), task: later })
    await vi.waitFor(() => expect(given()).toContain(later.title))
    expect(given()).not.toContain(task.title)
  })
})
