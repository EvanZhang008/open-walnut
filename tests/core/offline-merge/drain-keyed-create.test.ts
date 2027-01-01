/**
 * The primary takes back a create a host made while it was away with `local: true` and an
 * `idempotency_key` (record `private`, `createdByKey`: apply-v2.ts applyTaskCreate), against the real task
 * store, session tracker, ledger and conflict log of a temp home, in a project an outside service claims:
 *   - nothing of it is ever pushed, whatever reaches this server first (the host's journal, the
 *     companion's create, this server's own), and the row is local with a chosen hold as online;
 *   - one key is one task: made here before (its answer lost, under another op id or under the very one
 *     the host's create has), by the companion, or by two hosts, the host's session, message and changes
 *     are that task's; another payload under the key stays a task of its own, listed; the key asked of
 *     this server afterwards is the same task;
 *   - only the key itself says that a host asked with it: the mark and the id a task shows every reader
 *     give a host no right to it, and the key is kept in no log;
 *   - a second session of it is refused and left running, with words that name it;
 *   - the same call sent here again (its op id too) is answered with the task, marked as there already,
 *     whether the ledger's row is a drain's, this server's own, or there is none and the key finds it;
 *   - a redrain after a lost ack or a lost ledger lands once.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-keyed-create'))
const stopped = vi.hoisted(() => ({ sids: [] as string[] }))
vi.mock('../../../src/core/sessions/owner-stop.js', () => ({
  stopThroughOwner: vi.fn(async (s: { claudeSessionId: string }) => { stopped.sids.push(s.claudeSessionId); return 'stopped' }),
}))

import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { _resetForTesting, ensureProject, getTask, listTasks, settleBackgroundPushes, updateTask } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/task-db.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { LOCAL_HOST, recordApplied } from '../../../src/core/offline-merge/ledger.js'
import { registry } from '../../../src/core/integration-registry.js'
import { applyTaskOp } from '../../../src/core/task-outbox.js'
import { addTaskIdempotently } from '../../../src/core/task-create-idempotency.js'
import { createdByKey, taskIdForKey } from '../../../src/core/task-create-key.js'
import { conflictDir, readConflictLog } from '../../../src/core/offline-merge/conflict-log.js'
import { opIdMiddleware, stampArrival } from '../../../src/web/middleware/op-id.js'
import { createMockPlugin, createNoopSync } from '../plugin-test-utils.js'
import type { Task } from '../../../src/core/types.js'

const TRACKER = 'tracker'
const PROJECT = 'Garden beds'
const JOB = { kind: 'plugin-job', plugin: 'garden', job: 'worker' }
let pushed: Task[] = []
let n = 0
const op = () => `op-garden-${(++n).toString(16).padStart(10, '0')}`
const sid = () => `dddddddd-5555-4555-8555-${(++n).toString(16).padStart(12, '0')}`

/** One item as the op sends it, with the id and mark its key gives. */
function item(key: string, over: Record<string, unknown> = {}) {
  const body = { title: `Water ${key}`, project: PROJECT, description: `${key} is dry`, tags: [`garden:${key}`], local: true, pinned: false, idempotency_key: key, ...over }
  return { key, body, id: taskIdForKey(key), mark: createdByKey(key, body, body as never) }
}
type Item = ReturnType<typeof item>
/** The primary's own create of it, as its route makes it (api-v1.ts POST /tasks). */
const online = (it: Item) => addTaskIdempotently({
  title: it.body.title, project: PROJECT, description: it.body.description, tags: it.body.tags, pinned: false,
  ...(it.body.local ? { source: 'local' as const, private_asked: true } : {}),
}, it.key, it.body)
/** The host's records of it: the create, and the session it started for it. */
const createRec = (it: Item, over: Record<string, unknown> = {}) => ({
  v: 2, seq: ++n, at: Date.now() - 120_000, kind: 'task-create', opId: op(), rev: 1, actor: JOB, taskId: it.id,
  fields: { title: it.body.title, description: it.body.description, tags: it.body.tags, pinned: false }, placement: { project: PROJECT },
  ...(it.body.local ? { localOnly: true, private: true } : { notLocal: true }), createdByKey: it.mark, createKey: it.key, ...over,
})
const sessionRec = (s: string, taskId: string, host = 'devbox') => ({
  v: 2, seq: ++n, at: Date.now() - 110_000, kind: 'session', opId: op(), rev: 1, actor: JOB, sid: s, taskId, host,
  cwd: '/srv/garden', mode: 'auto', title: 'Water it', startedAt: Date.now() - 110_000, firstMessage: 'water it', run: 'task',
})
/** The ledger's row of the primary's own create of it, as the op-id middleware writes it once the route answered (web/middleware/op-id.ts). */
const answeredHere = (rec: { opId: string }, hostKey: string, taskId: string) => recordApplied({ hostKey, home: WALNUT_HOME, opId: rec.opId, rev: 1 }, {
  outcome: 'applied', status: 201, body: JSON.stringify({ task: { id: taskId, source: 'local' }, placement: { project: PROJECT } }),
  contentType: 'application/json; charset=utf-8', source: 'http', route: 'POST /api/v1/tasks',
})
/** A session of the task the primary started itself. */
async function ranHere(taskId: string): Promise<string> {
  const s = sid()
  await createSessionRecord(s, taskId, PROJECT, '/srv/garden', { host: 'cloudbox' })
  const { linkSession, linkSessionSlot } = await import('../../../src/core/task-manager.js')
  await linkSessionSlot(taskId, s, 'exec')
  await linkSession(taskId, s)
  return s
}
const fieldsRec = (taskId: string, fields: Record<string, unknown>) => ({ v: 2, seq: ++n, at: Date.now() - 60_000, kind: 'task-fields', opId: op(), rev: 1, actor: JOB, op: 'task_update', taskId, fields })

async function drain(records: Array<Record<string, unknown>>, hostKey = 'devbox', opts: { failAcks?: number } = {}): Promise<void> {
  const pending = [...records]
  let failAcks = opts.failAcks ?? 0
  const conn = {
    hostKey, journalV2: true, rescue: async () => {},
    send: async (cmd: string, p?: Record<string, unknown>) => {
      if (cmd === 'offline.drain') return { ok: true, records: pending.slice(), now: Date.now() }
      if (cmd === 'offline.ack') {
        if (failAcks-- > 0) throw new Error('not connected')
        for (const s of (p?.seqs as number[]) ?? []) { const i = pending.findIndex((r) => r.seq === s); if (i !== -1) pending.splice(i, 1) }
      }
      return { ok: true }
    },
  }
  if (opts.failAcks) { await expect(runOfflineHandover(conn as never)).rejects.toThrow() }
  await runOfflineHandover(conn as never)
  expect(pending).toEqual([])
}
/** The companion's create of it, as its task queue sends it. */
function companionCreate(it: Item) {
  const now = new Date().toISOString()
  return { opId: op(), type: 'create' as const, at: now, task: {
    id: it.id, title: it.body.title, description: it.body.description, tags: it.body.tags, project: PROJECT, phase: 'TODO', status: 'todo', priority: 'none', pinned: false,
    source: 'local', created_at: now, updated_at: now, created_by_op: it.mark, note: '', summary: '',
    ...(it.body.local ? { sync_hold: { target: 'local', state: 'chosen', by: 'user', asked: 'private', at: now } } : {}),
  } as unknown as Task }
}
const conflicts = () => { try { return fs.readdirSync(conflictDir()).filter((f) => f.endsWith('.json')).flatMap((f) => readConflictLog(f.slice(0, -5))?.entries ?? []) } catch { return [] } }
const titled = async (it: Item) => (await listTasks()).filter((t) => t.title === it.body.title)
const PRIVATE = { source: 'local', sync_hold: { state: 'chosen', by: 'user' } }

beforeEach(async () => {
  _resetOfflineHandoverForTesting()
  _setHandoverBackoffForTesting([1, 1])
  pushed = []
  stopped.sids.length = 0
  const sync = createNoopSync()
  const keep = async (task: Task) => { pushed.push(structuredClone(task)) }
  sync.pushTask = async (task) => { await keep(task); return { serverTimestamp: new Date().toISOString() } }
  sync.createTask = async (task) => { await keep(task); return { [TRACKER]: { id: `remote-${task.id}` } } }
  if (registry.has(TRACKER)) registry.unregister(TRACKER)
  registry.register(TRACKER, createMockPlugin({ id: TRACKER, sync }))
  await ensureProject(PROJECT, TRACKER)
  await ensureProject('Shed', 'local')
})
afterEach(async () => { await settleBackgroundPushes(); if (registry.has(TRACKER)) registry.unregister(TRACKER) })
afterAll(() => { _setHandoverBackoffForTesting(null); closeDb(); _resetForTesting() })

describe('a create asked private while the primary was away', () => {
  it('is local with its hold from the start, and nothing of it is pushed; one that did not ask is pushed as before', async () => {
    const bed = item('bed-1')
    await drain([createRec(bed), fieldsRec(bed.id, { tags: { base: bed.body.tags, value: ['garden:bed-1', 'garden:watered'] } })])
    await settleBackgroundPushes()
    expect(await getTask(bed.id)).toMatchObject({ ...PRIVATE, created_by_op: bed.mark, sync_hold: { target: TRACKER }, tags: ['garden:bed-1', 'garden:watered'] })
    expect(pushed.map((t) => t.id)).toEqual([])
    const open = item('bed-2', { local: undefined })
    await drain([createRec(open)])
    await settleBackgroundPushes()
    expect(pushed.map((t) => t.id)).toContain(open.id)
  })

  it('in a project that syncs nowhere it is marked all the same, so it stays local when it moves to one that does', async () => {
    const bed = item('bed-11')
    await drain([createRec(bed, { placement: { project: 'Shed' } })])
    const mark = { target: 'local', state: 'chosen', by: 'user' }
    expect(await getTask(bed.id)).toMatchObject({ source: 'local', sync_hold: mark })
    // The very hold the primary's own create gives it: other hosts go by it to keep no copy.
    const here = item('bed-12')
    expect((await addTaskIdempotently({ title: here.body.title, project: 'Shed', source: 'local', private_asked: true }, here.key, here.body)).task.sync_hold).toMatchObject(mark)
    await drain([fieldsRec(bed.id, { project: { base: 'Shed', value: PROJECT } })])
    await settleBackgroundPushes()
    expect(await getTask(bed.id)).toMatchObject({ source: 'local', sync_hold: { state: 'chosen' } })
    expect(pushed).toEqual([])
  })
})

describe('one key, one task', () => {
  it.each(['here first, its answer lost', 'the host first'])('%s: one task, with the host\'s session and changes', async (order) => {
    const bed = item(order.startsWith('here') ? 'bed-3' : 'bed-4')
    const s = sid()
    const host = [createRec(bed), sessionRec(s, bed.id), fieldsRec(bed.id, { priority: { base: 'none', value: 'important' } })]
    if (order.startsWith('here')) { expect(await online(bed)).toMatchObject({ reused: false }); await drain(host) }
    else { await drain(host); expect(await online(bed)).toMatchObject({ reused: true, task: { id: bed.id } }) }
    expect(await titled(bed)).toHaveLength(1)
    expect(await getTask(bed.id)).toMatchObject({ ...PRIVATE, session_id: s, priority: 'important' })
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: bed.id, host: 'devbox' })
    expect(conflicts().filter((e) => e.taskId === bed.id)).toEqual([])
    expect(stopped.sids).toEqual([])
    await settleBackgroundPushes()
    expect(pushed).toEqual([])
  })

  it.each(['devbox', LOCAL_HOST])('made here under the very op id the host\'s create has, its answer lost (%s): the host\'s session is the task\'s', async (at) => {
    const bed = item(`bed-13-${at}`)
    const made = await online(bed)
    const rec = createRec(bed)
    answeredHere(rec, at, made.task.id)
    const s = sid()
    await drain([rec, sessionRec(s, bed.id), fieldsRec(bed.id, { priority: { base: 'none', value: 'important' } })])
    expect(await titled(bed)).toHaveLength(1)
    expect(await getTask(bed.id)).toMatchObject({ ...PRIVATE, session_id: s, priority: 'important' })
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: bed.id, host: 'devbox' })
    expect(conflicts().filter((e) => e.taskId === bed.id)).toEqual([])
    expect(stopped.sids).toEqual([])
  })

  it('cut here by a restart before it was answered: a keyed create runs again and is the same task', async () => {
    const bed = item('bed-14')
    await online(bed)
    const rec = createRec(bed)
    recordApplied({ hostKey: 'devbox', home: WALNUT_HOME, opId: rec.opId, rev: 1 }, { outcome: 'cut', source: 'http', route: 'POST /api/v1/tasks' })
    const s = sid()
    await drain([rec, sessionRec(s, bed.id)])
    expect(await titled(bed)).toHaveLength(1)
    expect((await getTask(bed.id)).session_id).toBe(s)
    expect(stopped.sids).toEqual([])
  })

  it.each(['the companion first', 'the host first'])('made on the companion and a host, %s: one task', async (order) => {
    const bed = item(order.startsWith('the companion') ? 'bed-5' : 'bed-6')
    const s = sid()
    const host = () => drain([createRec(bed), sessionRec(s, bed.id)])
    if (order.startsWith('the companion')) { await applyTaskOp(companionCreate(bed)); await host() } else { await host(); await applyTaskOp(companionCreate(bed)) }
    expect(await titled(bed)).toHaveLength(1)
    expect(await getTask(bed.id)).toMatchObject({ ...PRIVATE, created_by_op: bed.mark, session_id: s })
    expect(await online(bed)).toMatchObject({ reused: true })
    expect(conflicts().filter((e) => e.taskId === bed.id)).toEqual([])
    await settleBackgroundPushes()
    expect(pushed).toEqual([])
  })

  it('another payload under the key stays a task of its own, listed, and private when it asked so', async () => {
    const shared = item('bed-7', { local: undefined, title: 'Water bed-7, for all to see' })
    await online(shared)
    const s = sid()
    const mine = item('bed-7', { title: 'Water bed-7, for me alone' })
    await drain([createRec(mine), sessionRec(s, mine.id)])
    const [own] = await titled(mine)
    expect(own).toMatchObject({ ...PRIVATE, session_id: s })
    expect(own!.id).not.toBe(mine.id)
    expect((await getTask(shared.id)).title).toBe(shared.body.title)
    expect(conflicts()).toContainEqual(expect.objectContaining({ kind: 'create-collision', taskId: own!.id }))
    // The companion's of a third payload too: never merged over the task the others see.
    const third = item('bed-7', { title: 'Water bed-7, from the companion' })
    await applyTaskOp(companionCreate(third))
    expect((await getTask(shared.id)).title).toBe(shared.body.title)
    expect((await titled(third))[0]).toMatchObject(PRIVATE)
    await settleBackgroundPushes()
    expect(pushed.filter((t) => t.title !== shared.body.title)).toEqual([])
  })

  it('a host that never asked for the key has no right to its task', async () => {
    const bed = item('bed-8')
    await online(bed)
    const s = sid()
    await drain([sessionRec(s, bed.id)], 'newdev')
    expect((await getTask(bed.id)).session_id).toBeFalsy()
    expect(await getSessionByClaudeId(s)).toBeFalsy()
  })

  it('a host that copied the mark and the id a task shows every reader has no right to it either: only the key says it asked', async () => {
    const bed = item('bed-15')
    const { task } = await online(bed)
    const copied = { taskId: task.id, createdByKey: task.created_by_op }
    const forged: Array<[string, Record<string, unknown>]> = [
      ['no key', { ...copied, createKey: undefined }], ['another key', { ...copied, createKey: 'garden:bed-16' }],
      ['the mark as the key', { ...copied, createKey: task.created_by_op }], ['no key, the op id of the primary\'s own create', { ...copied, createKey: undefined }],
    ]
    for (const [what, over] of forged) {
      const s = sid()
      const rec = createRec(bed, over)
      if (what.includes('op id')) answeredHere(rec, LOCAL_HOST, task.id)
      await drain([rec, sessionRec(s, task.id)], 'newdev')
      expect((await getTask(task.id)).session_id, what).toBeFalsy()
      expect((await getSessionByClaudeId(s))?.taskId, what).not.toBe(task.id)
    }
    // The host that has the key takes it, whoever tried before.
    const s = sid()
    await drain([createRec(bed), sessionRec(s, bed.id)])
    expect((await getTask(bed.id)).session_id).toBe(s)
  })

  it('the key is in no row, letter or ledger of this server', async () => {
    const shared = item('bed-17-secret', { local: undefined })
    await online(shared)
    // Refused (a field no create queues), so its letter keeps the record.
    const bad = createRec(shared, { fields: { title: 'x', cwd: '/srv/garden' } })
    await drain([bad])
    expect(conflicts().find((e) => e.opId === bad.opId)).toMatchObject({ kind: 'refused', record: { createdByKey: shared.mark } })
    const kept = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? kept(path.join(dir, f.name)) : fs.readFileSync(path.join(dir, f.name)).includes(`"createKey":"${shared.key}"`) ? [f.name] : []))
    expect(kept(WALNUT_HOME)).toEqual([])
  })

  it('a lost ack, and a ledger lost before its row: once', async () => {
    const bed = item('bed-9')
    const s = sid()
    const records = [createRec(bed), sessionRec(s, bed.id)]
    await drain(records, 'devbox', { failAcks: 1 })
    const { _setLedgerFileForTesting } = await import('../../../src/core/offline-merge/ledger.js')
    _setLedgerFileForTesting(path.join(os.tmpdir(), `ledger-keyed-${process.pid}-${Date.now()}.json`))
    try { await drain(records) } finally { _setLedgerFileForTesting(null) }
    expect(await titled(bed)).toHaveLength(1)
    expect((await getTask(bed.id)).session_ids).toEqual([s])
  })

  it('cut off after the create, before its session: the next drain gives that task its session, and what was changed here meanwhile stays', async () => {
    const bed = item('bed-cut')
    const s = sid()
    await drain([createRec(bed)])
    expect(await getTask(bed.id)).toMatchObject(PRIVATE)
    await updateTask(bed.id, { priority: 'important' })
    _resetOfflineHandoverForTesting()
    await drain([sessionRec(s, bed.id), fieldsRec(bed.id, { phase: { base: 'TODO', value: 'IN_PROGRESS' } })])
    expect(await titled(bed)).toHaveLength(1)
    expect(await getTask(bed.id)).toMatchObject({ ...PRIVATE, session_id: s, priority: 'important', phase: 'IN_PROGRESS' })
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: bed.id, host: 'devbox' })
    expect(conflicts().filter((e) => e.taskId === bed.id)).toEqual([])
    expect(stopped.sids).toEqual([])
    await settleBackgroundPushes()
    expect(pushed.map((t) => t.id)).not.toContain(bed.id)
  })
})

describe('both sides ran a session of the task', () => {
  it.each(['under another op id', 'under the very op id the host\'s create has'])('made here %s: the task keeps the one it had; the host\'s is left running and named', async (how) => {
    const bed = item(how.includes('another') ? 'bed-10' : 'bed-18')
    const made = await online(bed)
    const first = await ranHere(bed.id)
    const rec = createRec(bed)
    if (!how.includes('another')) answeredHere(rec, 'devbox', made.task.id)
    const second = sid()
    const run = sessionRec(second, bed.id)
    await drain([rec, run])
    expect((await getTask(bed.id)).session_id).toBe(first)
    const said = conflicts().find((e) => e.opId === run.opId)
    expect(said).toMatchObject({ kind: 'refused' })
    expect(said!.reason).toContain(second)
    expect(said!.reason).toContain(first)
    expect(said!.reason).toContain('left running')
    expect(stopped.sids).toEqual([])
  })
})

describe('the same call sent to this server again, under its own op id', () => {
  /** The op-id middleware over the create as its route makes it. */
  async function route(run: (ask: (opId: string, body: Record<string, unknown>) => Promise<{ status: number; body: any }>) => Promise<void>): Promise<void> {
    const app = express()
    app.use(stampArrival())
    app.use(express.json())
    app.use('/api', opIdMiddleware())
    app.post('/api/v1/tasks', async (req, res) => {
      const { task, reused } = await addTaskIdempotently({ title: req.body.title, project: PROJECT, source: 'local' }, req.body.idempotency_key, req.body)
      if (reused) res.json({ task: { id: task.id }, reused }); else res.status(201).json({ task: { id: task.id, title: task.title } })
    })
    const srv = app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => srv.once('listening', () => r()))
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v1/tasks`
    try {
      await run(async (opId, body) => {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-op-id': opId }, body: JSON.stringify(body) })
        return { status: r.status, body: await r.json() }
      })
    } finally { srv.closeAllConnections(); srv.close() }
  }
  const again = (id: string) => ({ status: 200, body: { task: { id }, reused: true } })

  it('one a host made while this server was away: its task, as it is now, by the ledger and by the key', async () => {
    const bed = item('bed-20')
    const rec = createRec(bed)
    await drain([rec, fieldsRec(bed.id, { title: { base: bed.body.title, value: 'Water bed-20 twice' } })])
    await route(async (ask) => {
      expect(await ask(rec.opId, bed.body)).toMatchObject({ ...again(bed.id), body: { task: { id: bed.id, title: 'Water bed-20 twice' }, reused: true } })
      expect(await ask(op(), bed.body)).toMatchObject(again(bed.id))
    })
    expect((await listTasks()).filter((t) => t.id === bed.id)).toHaveLength(1)
  })

  it('one whose key another payload held is its own task; one with no key is the task too', async () => {
    const shared = item('bed-21', { local: undefined, title: 'Water bed-21, for all to see' })
    await online(shared)
    const mine = item('bed-21', { title: 'Water bed-21, for me alone' })
    const taken = createRec(mine)
    const plain = createRec(item('bed-22'), { taskId: 'mjsplain-0000000022', createdByKey: undefined, createKey: undefined })
    await drain([taken, plain])
    const own = (await titled(mine))[0]!.id
    await route(async (ask) => {
      expect(await ask(taken.opId, mine.body)).toMatchObject(again(own))
      expect(await ask(plain.opId, { title: 'Water bed-22' })).toMatchObject(again(String(plain.taskId)))
      // Gone since: named, never made again.
      const { deleteTask } = await import('../../../src/core/task-manager.js')
      await deleteTask(String(plain.taskId))
      expect(await ask(plain.opId, { title: 'Water bed-22' })).toMatchObject(again(String(plain.taskId)))
      expect((await listTasks()).some((t) => t.id === plain.taskId)).toBe(false)
    })
  })

  it('one made here: a keyed one says it was there already once it has its session, any other gets its first answer', async () => {
    await route(async (ask) => {
      const keyed = item('bed-23')
      const a = op()
      const made = await ask(a, keyed.body)
      expect(made).toMatchObject({ status: 201, body: { task: { id: keyed.id } } })
      // No session yet: its start is still to come, so the caller is not told to leave it.
      expect(await ask(a, keyed.body)).toEqual(made)
      await ranHere(keyed.id)
      expect(await ask(a, keyed.body)).toMatchObject(again(keyed.id))
      // One whose start is known to have failed is no session: it is started again.
      const failed = item('bed-32')
      const c = op()
      const first32 = await ask(c, failed.body)
      const { updateSessionRecord } = await import('../../../src/core/session-tracker.js')
      await updateSessionRecord(await ranHere(failed.id), { process_status: 'error', status_reason: 'orphan_no_pid' })
      expect(await ask(c, failed.body)).toEqual(first32)
      const b = op()
      const first = await ask(b, { title: 'Water bed-24' })
      expect(await ask(b, { title: 'Water bed-24' })).toEqual(first)
    })
  })

  it('one made here whose first answer was too large to keep: its task, not as one there already until it has a session', async () => {
    await route(async (ask) => {
      const long = item('bed-25', { title: `Water bed-25 ${'x'.repeat(70_000)}` })
      const a = op()
      const made = await ask(a, long.body)
      expect(JSON.stringify(made.body).length).toBeGreaterThan(64 * 1024)
      const same = await ask(a, long.body)
      expect(same).toMatchObject({ status: 201, body: { task: { id: long.id } } })
      expect(same.body).not.toHaveProperty('reused')
      await ranHere(long.id)
      expect(await ask(a, long.body)).toMatchObject(again(long.id))
    })
  })

  it('the same op id with another key is another create: refused, never answered with a task of either', async () => {
    const other = item('bed-26')
    await online(other)
    const refused = { status: 409, body: { error: { code: 'op_id_reused' } } }
    const drained = item('bed-27')
    const rec = createRec(drained)
    const plain = createRec(item('bed-28'), { taskId: 'mjsplain-0000000028', createdByKey: undefined, createKey: undefined })
    await drain([rec, plain])
    await route(async (ask) => {
      const a = op()
      const mine = item('bed-29')
      await ask(a, mine.body)
      const b = op()
      await ask(b, { title: 'Water bed-30' })
      for (const [how, id] of [['made here', a], ['made here with no key', b], ['made by a host', rec.opId], ['made by a host with no key', plain.opId]]) {
        const said = await ask(id!, other.body)
        expect(said, how).toMatchObject(refused)
        expect(said.body, how).not.toHaveProperty('task')
        // One whose key made nothing yet makes nothing under this id either.
        expect(await ask(id!, item('bed-31').body), how).toMatchObject(refused)
      }
      // Its own key is still answered.
      expect(await ask(rec.opId, drained.body)).toMatchObject(again(drained.id))
    })
    expect((await listTasks()).some((t) => t.id === item('bed-31').id)).toBe(false)
  })
})
