/**
 * A create made on this host while the primary is away with `local: true` and an `idempotency_key`
 * (replica/write-port.ts taskCreate, away-create-fields.ts), over the REAL offline host and journal
 * (offline-host-core.ts):
 *   - the record and the first row shown say private, and the task's id and mark are the ones the
 *     primary's own create of that key has; the key itself is in the record alone;
 *   - the same key and payload is the same task: while it is pending, after a restart of this server and
 *     of the process manager, for two asked at once, and when the primary made it before; another payload
 *     conflicts; one the primary keeps to itself is said so, and none is made here;
 *   - a process manager or a primary that cannot keep either refuses the create, naming both;
 *   - every field of task_create is decided by the one table.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-away-create-keyed'))

import { JHOME, cleanupJournalDirs, journalHost, journalLines, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { createWritePort, type TaskRow, type WriteActor } from '../../src/replica/write-port.js'
import { CREATE_LOCAL_CAP } from '../../src/replica/away-create-placement.js'
import { AWAY_CREATE_FIELDS, KEYED_CREATE_CAP } from '../../src/replica/away-create-fields.js'
import { createOverlay } from '../../src/replica/overlay.js'
import { linkWrite } from '../../src/replica/ws-writes.js'
import { createdByKey, createPayloadOf, provenCreateMark, taskIdForKey } from '../../src/core/task-create-key.js'

const T0 = Date.parse('2026-12-31T12:00:00Z')
const JOB: WriteActor = { kind: 'plugin-job', plugin: 'garden', job: 'worker' }
const PHONE: WriteActor = { kind: 'device', deviceId: 'dev-garden-phone', name: 'Garden phone' }
const DRAINS = [...JOURNAL_V2_DRAINS, 'plugin-job-actor', 'task-create-keyed']
const KEY = 'garden:bed-1'
/** What task_create sends for one item (ops/tasks.ts), its start's hints with it. */
const BODY = {
  title: 'Water bed 1', project: 'Garden beds', description: 'Bed 1 is dry', tags: ['garden:bed-1'], local: true, pinned: false,
  idempotency_key: KEY, launch_cwd: '/srv/garden', launch_host: 'devbox',
}
const MARK = createdByKey(KEY, createPayloadOf(BODY), { title: BODY.title })

afterEach(() => cleanupJournalDirs())

/** This host's server over a process manager on `dir`; a second one on the same dir is that machine restarted. */
function rig(o: { dir?: string; caps?: readonly string[]; drains?: string[]; copy?: TaskRow[]; kept?: string[]; stale?: boolean } = {}) {
  const dir = o.dir ?? journalTmpDir()
  const clock = { now: T0 }
  const { host } = journalHost(dir, clock, { drains: [...new Set(o.drains ?? DRAINS)] })
  host.configure(jslice())
  const server = () => {
    const overlay = createOverlay({ fetchPending: async () => (o.stale ? { records: [], seq: 0 } : host.pendingFor(JHOME, 0)) as never, now: () => clock.now })
    const copy = new Map((o.copy ?? []).map((t) => [t.id, t]))
    const shown = async (id: string) => { await overlay.refresh(); return overlay.task(id, copy.get(id) ?? null) as TaskRow | null }
    let hexN = 0
    const port = createWritePort({
      task: shown, createdHere: (id) => overlay.createPending(id), board: async () => null,
      ...(o.kept ? { keptLocal: async (id: string) => o.kept!.includes(id) } : {}),
      noteWritten: (e) => { if (!o.stale) overlay.noteWritten(e) },
      capabilities: () => o.caps ?? [CREATE_LOCAL_CAP, KEYED_CREATE_CAP], now: () => clock.now, randomHex: (n) => (++hexN).toString(16).padStart(n * 2, '0'),
    })
    return { port, shown }
  }
  const request = async (_cmd: string, params: Record<string, unknown>) => {
    const r = host.handleFollower(JHOME, params as never)
    return r.ok ? { ok: true, ...r.result } : { ok: false, error: r.error.message, errorKind: r.error.code, ...(r.error.detail !== undefined ? { detail: r.error.detail } : {}) }
  }
  const write = (opId?: string) => linkWrite({ request, linked: () => true, log: () => {} }, opId)
  const records = () => journalLines(dir).map((l) => JSON.parse(l)).filter((r) => typeof r.seq === 'number')
  const first = server()
  const create = async (body: Record<string, unknown>, actor = JOB, at = first, opId?: string) => await at.port.taskCreate(write(opId), actor, body) as unknown as { status: number; body: any }
  return { dir, host, create, records, server, shown: first.shown }
}

describe('a create asked private under a key, made here', () => {
  it('says so in its one record and its first row, under the id and mark the primary\'s own create has', async () => {
    const r = rig()
    const made = await r.create(BODY)
    expect(made, JSON.stringify(made)).toMatchObject({ status: 201, body: { task: { id: taskIdForKey(KEY), source: 'local', sync_hold: { state: 'chosen', by: 'user' }, pinned: false, created_by_op: MARK } } })
    expect(r.records()).toHaveLength(1)
    expect(r.records()[0]).toMatchObject({ kind: 'keyed:task-create', taskId: taskIdForKey(KEY), localOnly: true, private: true, createdByKey: MARK, fields: { pinned: false }, placement: { project: 'Garden beds' } })
    expect(r.records()[0]).not.toHaveProperty('notLocal')
    expect(r.records()[0].fields).not.toHaveProperty('launch_cwd')
    // What a reader here sees before the primary's row comes back.
    expect(await r.shown(taskIdForKey(KEY))).toMatchObject({ source: 'local', sync_hold: { state: 'chosen' }, created_by_op: MARK })
  })

  it('keeps the key itself for the primary alone: in the record its drain takes, in nothing a reader here is given', async () => {
    const r = rig()
    const made = await r.create({ ...BODY, idempotency_key: 'garden:only-asked' })
    expect(made.status).toBe(201)
    expect(r.records()[0]).toMatchObject({ createKey: 'garden:only-asked' })
    expect(provenCreateMark(r.records()[0])).toBe(r.records()[0].createdByKey)
    const again = await r.create({ ...BODY, idempotency_key: 'garden:only-asked' })
    const given = JSON.stringify([made, again, r.host.pendingFor(JHOME, 0), await r.shown(taskIdForKey('garden:only-asked'))])
    expect(given).toContain(taskIdForKey('garden:only-asked'))
    expect(given).not.toContain('garden:only-asked')
    // The process manager keeps no mark without its key.
    const args = { id: taskIdForKey(KEY), title: BODY.title, private: true, created_by_key: MARK }
    expect(r.host.handleFollower(JHOME, { op: 'task_create', args, actor: JOB })).toMatchObject({ ok: false, error: { code: 'bad_request' } })
  })

  it('asked again it is the same task, also after both processes here restarted; another payload conflicts', async () => {
    const r = rig()
    await r.create(BODY)
    expect(await r.create(BODY)).toMatchObject({ status: 200, body: { reused: true, task: { id: taskIdForKey(KEY) } } })
    // Retired inputs are no part of what was asked, as online.
    expect(await r.create({ ...BODY, confirm_new: true })).toMatchObject({ status: 200, body: { reused: true } })
    expect(await r.create({ ...BODY, description: 'Bed 1 is flooded' })).toMatchObject({ status: 409, body: { error: { code: 'idempotency_conflict' } } })
    expect(await r.create({ ...BODY, local: false })).toMatchObject({ status: 409 })
    const again = rig({ dir: r.dir })
    expect(await again.create(BODY)).toMatchObject({ status: 200, body: { reused: true, task: { id: taskIdForKey(KEY) } } })
    expect(await again.create({ ...BODY, title: 'Other' })).toMatchObject({ status: 409 })
    expect(again.records()).toHaveLength(1)
  })

  it('two asked at once, neither seeing the other: the process manager keeps one', async () => {
    const r = rig({ stale: true })
    const [a, b] = await Promise.all([r.create(BODY), r.create(BODY, JOB, r.server())])
    expect([a.status, b.status].sort()).toEqual([200, 201])
    expect(new Set([a.body.task.id, b.body.task.id])).toEqual(new Set([taskIdForKey(KEY)]))
    expect(await r.create({ ...BODY, title: 'Other' }, JOB, r.server())).toMatchObject({ status: 409, body: { error: { code: 'idempotency_conflict' } } })
    expect(r.records()).toHaveLength(1)
  })

  it('the same op id with another key is another create: refused, never answered with the first one\'s task', async () => {
    const r = rig({ stale: true })
    const ask = (body: Record<string, unknown>) => r.create(body, JOB, r.server(), 'op-garden-0001')
    expect(await ask(BODY)).toMatchObject({ status: 201, body: { task: { id: taskIdForKey(KEY) } } })
    const other = await ask({ ...BODY, title: 'Water bed 2', idempotency_key: 'garden:bed-2' })
    expect(other).toMatchObject({ status: 409, body: { error: { code: 'op_id_reused' } } })
    expect(other.body).not.toHaveProperty('task')
    expect(await ask(BODY)).toMatchObject({ body: { task: { id: taskIdForKey(KEY) } } })
    expect(r.records()).toHaveLength(1)
  })

  it('the primary made it before it was away: that task; one it keeps to itself: said so, none made', async () => {
    const theirs = { id: taskIdForKey(KEY), title: BODY.title, phase: 'TODO', source: 'local', created_by_op: MARK } as TaskRow
    const known = rig({ copy: [theirs] })
    expect(await known.create(BODY)).toMatchObject({ status: 200, body: { reused: true, task: { id: theirs.id } } })
    expect(await known.create({ ...BODY, title: 'Other' })).toMatchObject({ status: 409 })
    const kept = rig({ kept: [taskIdForKey(KEY)] })
    expect(await kept.create(BODY)).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why: 'task_kept_local' } } })
    expect([...known.records(), ...kept.records()]).toEqual([])
  })
})

describe('where it cannot be promised, the create is refused', () => {
  it('a process manager or a primary too old names both fields, and nothing is kept', async () => {
    for (const o of [{ caps: [CREATE_LOCAL_CAP] }, { caps: [] }, { drains: DRAINS.filter((d) => d !== 'task-create-keyed') }]) {
      const r = rig(o)
      const no = await r.create(BODY)
      expect(no, JSON.stringify(o)).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', fields: ['local', 'idempotency_key'] } } })
      const { idempotency_key: _k, ...unkeyed } = BODY
      expect(await r.create(unkeyed)).toMatchObject({ status: 503, body: { error: { fields: ['local'] } } })
      expect(r.records()).toEqual([])
      // One that asks neither is made as before.
      const { local: _l, ...plain } = unkeyed
      expect(await r.create(plain)).toMatchObject({ status: 201 })
      expect(r.records()[0]).not.toHaveProperty('private')
    }
  })

  it('a mail\'s key says nothing of local, so both together wait for the primary', async () => {
    const r = rig()
    expect(await r.create({ ...BODY, idempotency_key: 'mail-source:garden-1' })).toMatchObject({ status: 503, body: { error: { code: 'needs_leader' } } })
    expect(r.records()).toEqual([])
  })
})

describe('every field of task_create is decided by one table', () => {
  it('a refused one is named with why, and nothing is made; a dropped one is not in the record', async () => {
    const r = rig()
    for (const [field, rule] of Object.entries(AWAY_CREATE_FIELDS)) {
      if (rule.as !== 'refused') continue
      const no = await r.create({ title: 'Water bed 2', [field]: 'yes' })
      expect(no, field).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', fields: [field] } } })
      expect(no.body.error.message).toContain(rule.why)
    }
    expect(r.records()).toEqual([])
    const dropped = Object.entries(AWAY_CREATE_FIELDS).filter(([, x]) => x.as === 'dropped').map(([f]) => f)
    expect(await r.create({ title: 'Water bed 2', ...Object.fromEntries(dropped.map((f) => [f, 'x'])) })).toMatchObject({ status: 201 })
    expect(Object.keys(r.records()[0].fields)).toEqual(['title'])
  })

  it('a paired device\'s start hints are refused, as no start of its follows', async () => {
    const r = rig()
    expect(await r.create({ title: 'Water bed 3', launch_cwd: '/srv/garden' }, PHONE)).toMatchObject({ status: 503, body: { error: { fields: ['launch_cwd'] } } })
    expect(await r.create({ title: 'Water bed 3', local: true }, PHONE)).toMatchObject({ status: 201 })
    expect(r.records()[0]).toMatchObject({ private: true })
  })

  it('a malformed local or key is a bad request, as online', async () => {
    const r = rig()
    expect(await r.create({ title: 'Water bed 4', local: 'yes' })).toMatchObject({ status: 400 })
    expect(await r.create({ title: 'Water bed 4', idempotency_key: '  ' })).toMatchObject({ status: 400 })
    expect(r.records()).toEqual([])
  })
})
