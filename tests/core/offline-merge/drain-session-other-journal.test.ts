/**
 * A session one machine started for a task another place recorded (apply-session.ts, offline-handover.ts,
 * made-while-away.ts): the task's create is in the companion's journal or task queue, the session's record
 * in the journal of the machine that ran it, and nothing orders the two drains. Against the real task
 * store, session tracker, ledger and conflict log of a temp home:
 *   - either journal first: one session, adopted, its process never asked to end;
 *   - what that session did on its machine waits with it and lands after it, never "the task was deleted";
 *   - while the companion was not read to its end since, it waits however often it is tried, and one letter says
 *     so; read, or with no companion, a task that never comes ends the process through its owner, with a letter;
 *   - a full read of waiting records hides nothing behind it;
 *   - who made the task is known after its marks and its ledger row are gone; not known ends nothing;
 *   - a task whose create was decided here and is gone, one this server made, and one a third machine made
 *     are refused at once: nothing is waited for that cannot come;
 *   - an id this server had to change for the companion's create is followed;
 *   - a session of a kind this server does not know is left running and named in a letter;
 *   - a task this server made, which the companion's own machine started because this server said it takes that:
 *     adopted, beside a session started here too when there is one, and never ended, whichever came first.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-session-other-journal'))

import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { addTask, deleteTask, getTask, linkSession, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, getSessionsForTask } from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/task-db.js'
import { _resetHostClocksForTesting } from '../../../src/core/offline-merge/host-clock.js'
import { conflictNeedsUser } from '../../../src/core/offline-merge/letter-rules.js'
import { conflictDir, readConflictLog, type ConflictEntry } from '../../../src/core/offline-merge/conflict-log.js'
import { __setOwnerConnectionForTesting } from '../../../src/core/sessions/owner-stop.js'
import { _setCompanionForTesting } from '../../../src/core/offline-merge/companion-read.js'
import { _setEndAgainForTesting } from '../../../src/core/offline-merge/apply-session.js'
import { listLetters } from '../../../src/core/human-inbox/store.js'
import { mintTaskOpId } from '../../../src/core/task-op-id.js'

const COMPANION = 'companion'
/** The machine that runs the session: the companion's own, and any other host that is handed one. */
const MACHINES = ['__cloudbox__', 'devbox']
let seqN = 21000
let n = 0
const op = (): string => `op-other-${(++n).toString(16).padStart(12, '0')}`
const sid = (): string => `cdcdcdcd-7777-4777-8777-${(++n).toString(16).padStart(12, '0')}`
const minted = (): string => `mtaskother${(++n).toString(16).padStart(10, '0')}`

let ASKER = ''
const actor = () => ({ kind: 'session', sid: ASKER })
const createRec = (taskId: string, title: string, opId = op()) => ({
  v: 2, seq: ++seqN, at: Date.now() - 120_000, kind: 'task-create', opId, rev: 1, actor: actor(),
  taskId, fields: { title }, placement: { project: 'Quay' }, notLocal: true,
})
const runRec = (s: string, taskId: string, host: string, over: Record<string, unknown> = {}) => ({
  v: 2, seq: ++seqN, at: Date.now() - 100_000, kind: 'session', opId: `${op()}-session`, rev: 1, actor: actor(),
  sid: s, taskId, host, cwd: '/srv/quay', mode: 'default', title: 'Quay work',
  startedAt: Date.now() - 100_000, firstMessage: 'Quay work', run: 'task', ...over,
})
const fieldsRec = (taskId: string, note: string, by: string, base = '') => ({
  v: 2, seq: ++seqN, at: Date.now() - 50_000, kind: 'task-fields', opId: op(), rev: 1, actor: { kind: 'session', sid: by },
  taskId, fields: { description: { base, value: note, at: Date.now() - 50_000 } },
})

/**
 * A journal that keeps a record until an ack reaches it, and records each rescue. `taskQueue`: the
 * companion's word for its task queue. `batch`: how many records one read hands out. `after: false`: a
 * host of an older build, which answers from its journal's start whatever is asked.
 */
function journal(hostKey: string, records: Array<Record<string, unknown>>, o: { taskQueue?: number; journalId?: string; batch?: number; after?: false } = {}) {
  const pending = [...records]
  const rescued: string[] = []
  const waits: number[][] = []
  return {
    pending, rescued, waits,
    conn: {
      // A waiting record is tried again by the next drain of the test alone, never by a timer.
      hostKey, journalV2: true, alive: () => false,
      send: async (cmd: string, p?: Record<string, unknown>) => {
        if (cmd === 'offline.drain') {
          const all = pending.filter((r) => (!Array.isArray(p?.kinds) || (p.kinds as string[]).includes(String(r.kind))) && (o.after === false || Number(r.seq) > Number(p?.after ?? 0)))
          const records = all.slice(0, o.batch ?? 200)
          return { ok: true, records, more: all.length > records.length, now: Date.now(), ...(o.taskQueue !== undefined ? { taskQueue: o.taskQueue } : {}), ...(o.journalId ? { journalId: o.journalId } : {}) }
        }
        if (cmd === 'offline.ack' && Array.isArray(p?.waits)) waits.push(p.waits as number[])
        if (cmd === 'offline.ack') for (const s of (p?.seqs as number[]) ?? []) { const i = pending.findIndex((r) => r.seq === s); if (i !== -1) pending.splice(i, 1) }
        return { ok: true }
      },
      rescue: async (ids: string[]) => { rescued.push(...ids) },
    },
  }
}
const drain = (j: ReturnType<typeof journal>) => runOfflineHandover(j.conn as never)

/** The stops the owning machine was asked for. */
const stops: Array<{ host: string; sid: unknown }> = []
/** How many stops from now get no answer. */
const noAnswer = { left: 0 }
const stopped = (s: string) => stops.filter((x) => x.sid === s)

function entriesOf(opId: string): ConflictEntry[] {
  let names: string[] = []
  try { names = fs.readdirSync(conflictDir()).filter((f) => f.endsWith('.json')) } catch { return [] }
  return names.flatMap((f) => (readConflictLog(f.slice(0, -5))?.entries ?? []).filter((e) => e.opId === opId))
}

/** The task as the companion's task queue brings it (task-outbox.ts applyTaskOp): its create's own mark, no ledger row. */
async function queuedTask(id: string, title: string): Promise<void> {
  const opId = op()
  await addTask({ title, project: 'Quay', explicitId: id, createdByOp: opId })
  await updateTaskRaw(id, { applied_ops: [`${COMPANION}|${opId}|1`] }, { source: 'test' })
}
const waitsOver = () => _setHandoverBackoffForTesting([1, 1])

beforeAll(async () => {
  __setOwnerConnectionForTesting(async (host) => ({
    connected: true,
    hasCapability: () => true,
    send: async (cmd, args) => {
      if (cmd === 'stop') stops.push({ host, sid: args.sid })
      if (cmd === 'stop' && noAnswer.left > 0) { noAnswer.left--; throw new Error('the link closed') }
      return { ok: true, stopped: true }
    },
  }))
  const { task } = await addTask({ title: 'Quay lead', project: 'Quay' })
  ASKER = sid()
  await createSessionRecord(ASKER, task.id, 'Quay', '/srv/quay', { host: 'devbox', initialProcessStatus: 'running' })
  await linkSession(task.id, ASKER)
})
beforeEach(() => {
  _resetOfflineHandoverForTesting()
  _resetHostClocksForTesting()
  _setHandoverBackoffForTesting([1, 1])
  _setCompanionForTesting({ configured: async () => false, read: async () => undefined })
})
afterAll(() => { _setCompanionForTesting(null); _setEndAgainForTesting(null); __setOwnerConnectionForTesting(null); _setHandoverBackoffForTesting(null); closeDb() })

describe.each(MACHINES)('a session %s ran for a task the companion recorded', (HOST) => {
  it('the companion\'s journal first: one session, taken over, never ended', async () => {
    const id = minted(), s = sid()
    const box = journal(HOST, [runRec(s, id, HOST)])
    await drain(journal(COMPANION, [createRec(id, 'Quay first')]))
    await drain(box)
    expect(box.pending).toEqual([])
    // The stop is asked beside the drain, not inside it: a moment for one that should not come.
    await new Promise((r) => setImmediate(r))
    expect(stopped(s)).toEqual([])
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: id, host: HOST })
    expect((await getSessionsForTask(id)).map((r) => r.claudeSessionId)).toEqual([s])
    expect(box.rescued).toContain(s)
  })

  it('the machine\'s journal first: the session waits for its task, then is taken over, never ended', async () => {
    const id = minted(), s = sid()
    const rec = runRec(s, id, HOST)
    const box = journal(HOST, [rec])
    await drain(box)
    expect(stopped(s)).toEqual([])
    expect(entriesOf(rec.opId)).toEqual([])
    expect(box.pending).toHaveLength(1)
    await drain(journal(COMPANION, [createRec(id, 'Quay second')]))
    waitsOver()
    await drain(box)
    expect(box.pending).toEqual([])
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: id, host: HOST })
    expect((await getSessionsForTask(id)).map((r) => r.claudeSessionId)).toEqual([s])
    expect(stopped(s)).toEqual([])
  })

  it('the create comes through the companion\'s task queue, after the session\'s record: taken over', async () => {
    const id = minted(), s = sid()
    const box = journal(HOST, [runRec(s, id, HOST)])
    await drain(box)
    await queuedTask(id, 'Quay queued')
    waitsOver()
    await drain(box)
    expect(box.pending).toEqual([])
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: id, host: HOST })
    expect(stopped(s)).toEqual([])
  })

  it('what the session did there waits with it and lands once it is taken over; other records drain on', async () => {
    const id = minted(), s = sid(), other = minted()
    const run = runRec(s, id, HOST), wrote = fieldsRec(id, 'Pilings counted', s)
    const box = journal(HOST, [run, wrote, createRec(other, 'Quay buoy list')])
    await drain(box)
    expect(box.pending.map((r) => r.kind)).toEqual(['session', 'task-fields'])
    expect((await getTask(other)).title).toBe('Quay buoy list')
    await drain(journal(COMPANION, [createRec(id, 'Quay pilings')]))
    waitsOver()
    await drain(box)
    expect(box.pending).toEqual([])
    expect((await getTask(id)).description).toBe('Pilings counted')
    expect(entriesOf(wrote.opId)).toEqual([])
  })

  it('its task never comes and no companion is set up: past the waits the process is ended through its owner and a letter names it', async () => {
    const id = minted(), s = sid()
    const rec = runRec(s, id, HOST)
    const box = journal(HOST, [rec])
    // Its free waits are spent: each drain is a try now.
    _setHandoverBackoffForTesting([1, 1], { notYetTries: 0 })
    for (let i = 0; i < 8 && box.pending.length; i++) await drain(box)
    expect(box.pending).toEqual([])
    const [entry] = entriesOf(rec.opId)
    expect(entry).toMatchObject({ kind: 'given-up' })
    expect(entry!.reason).toContain(`its session ${s} on ${HOST} is being ended`)
    expect(conflictNeedsUser(entry!)).toBe(true)
    await vi.waitFor(() => expect(stopped(s)).toEqual([{ host: HOST, sid: s }]))
    expect(await getSessionByClaudeId(s)).toBeNull()
  })
})

describe('a session waits until the companion was read to its end', () => {
  const HOST = 'devbox'
  let reads = 0
  beforeEach(() => {
    reads = 0
    _setCompanionForTesting({ configured: async () => true, read: async () => { reads++ } })
    // No free waits: what follows is the companion's word alone, never a count of tries.
    _setHandoverBackoffForTesting([1, 1], { notYetTries: 0, notYetWaitsMs: [0] })
  })
  const again = async (box: ReturnType<typeof journal>, times = 1) => {
    for (let i = 0; i < times; i++) await drain(box)
  }
  const lettersAbout = async (taskId: string) => (await listLetters()).letters.filter((l) => l.taskRefs?.includes(taskId)).map((l) => l.subject)

  it('the companion does not answer: never ended and never acked however often it is tried, and one letter says it waits', async () => {
    const id = minted(), s = sid()
    const rec = runRec(s, id, HOST), wrote = fieldsRec(id, 'Half the pilings', s)
    const box = journal(HOST, [rec, wrote])
    await drain(box)
    await again(box, 12)
    // A restart of this server keeps nothing in memory: still one letter.
    _resetOfflineHandoverForTesting()
    _setHandoverBackoffForTesting([1, 1], { notYetTries: 0, notYetWaitsMs: [0] })
    await drain(box)
    await new Promise((r) => setImmediate(r))
    expect(stopped(s)).toEqual([])
    expect(box.pending).toEqual([rec, wrote])
    expect(reads).toBeGreaterThan(0)
    expect(entriesOf(rec.opId).map((e) => e.kind)).toEqual(['waiting'])
    expect(entriesOf(rec.opId)[0]!.reason).toContain('your cloud companion has not answered')
    expect(await lettersAbout(id)).toEqual(['A session started while your Mac was away waits for its task'])
    // It comes at last: taken over with what it did.
    await drain(journal(COMPANION, [createRec(id, 'Quay at last')], { taskQueue: 0 }))
    await again(box)
    expect(box.pending).toEqual([])
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: id, host: HOST })
    expect((await getTask(id)).description).toBe('Half the pilings')
    expect(stopped(s)).toEqual([])
  })

  it.each([
    ['its task queue still holds writes', { taskQueue: 2 }],
    ['it does not say what its task queue holds', {}],
  ])('the companion\'s journal is empty but %s: it goes on waiting', async (_name, says) => {
    const s = sid()
    const box = journal(HOST, [runRec(s, minted(), HOST)])
    await drain(box)
    await drain(journal(COMPANION, [], says))
    await again(box, 6)
    await new Promise((r) => setImmediate(r))
    expect(stopped(s)).toEqual([])
    expect(box.pending).toHaveLength(1)
  })

  it('a waiting session made a child task and started it there: the companion read to its end says nothing of that child, and neither is ended', async () => {
    const lead = minted(), child = minted(), s = sid(), s2 = sid()
    const box = journal(HOST, [runRec(s, lead, HOST)])
    // Tried twice, the first session is not due again for a while; its child's, new, is due at once.
    _setHandoverBackoffForTesting([1, 1], { notYetTries: 0, notYetWaitsMs: [0, 60_000] })
    await again(box, 2)
    const made = { ...createRec(child, 'Quay child'), actor: { kind: 'session', sid: s } }
    box.pending.push(made, runRec(s2, child, HOST, { opId: `${made.opId}-session` }))
    await drain(box)
    await drain(journal(COMPANION, [createRec(lead, 'Quay lead work')], { taskQueue: 0 }))
    await drain(box)
    await new Promise((r) => setImmediate(r))
    expect(box.pending).toHaveLength(3)
    expect(stops.filter((x) => x.sid === s || x.sid === s2)).toEqual([])
    // Every wait is due now.
    _resetOfflineHandoverForTesting()
    _setHandoverBackoffForTesting([1, 1], { notYetTries: 0, notYetWaitsMs: [0] })
    await again(box, 3)
    expect(box.pending).toEqual([])
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: lead })
    expect(await getSessionByClaudeId(s2)).toMatchObject({ taskId: child })
    expect(stops.filter((x) => x.sid === s || x.sid === s2)).toEqual([])
  })

  it('the companion is turned off after a long wait: the wait without one starts then', async () => {
    let on = true
    _setCompanionForTesting({ configured: async () => on, read: async () => undefined })
    _setHandoverBackoffForTesting([1, 1], { notYetTries: 4, notYetWaitsMs: [0] })
    const s = sid()
    const box = journal(HOST, [runRec(s, minted(), HOST)])
    await again(box, 12)
    on = false
    await again(box, 4)
    expect(box.pending).toHaveLength(1)
    await vi.waitFor(async () => { await drain(box); expect(box.pending).toEqual([]) })
    await vi.waitFor(() => expect(stopped(s)).toHaveLength(1))
  })

  it('a companion read before the record came proves nothing; one read to its end since does, and the process is ended with a letter', async () => {
    const s = sid(), rec = runRec(s, minted(), HOST)
    const box = journal(HOST, [rec])
    const companion = journal(COMPANION, [], { taskQueue: 0 })
    await drain(companion)
    await drain(box)
    await again(box, 6)
    expect(box.pending).toHaveLength(1)
    await drain(companion)
    await again(box)
    expect(box.pending).toEqual([])
    const said = entriesOf(rec.opId).find((e) => e.kind === 'given-up')!
    expect(said.reason).toContain(`its session ${s} on ${HOST} is being ended`)
    expect(said.reason).toContain(`claude --resume ${s}`)
    await vi.waitFor(() => expect(stopped(s)).toEqual([{ host: HOST, sid: s }]))
  })

  it('a record that stays in the companion\'s journal: that journal was not read to its end', async () => {
    const s = sid()
    const box = journal(HOST, [runRec(s, minted(), HOST)])
    await drain(box)
    // It waits for something of its own, so what is behind it here is not known to be all.
    await drain(journal(COMPANION, [runRec(sid(), minted(), COMPANION)], { taskQueue: 0 }))
    await again(box, 6)
    expect(box.pending).toHaveLength(1)
    expect(stopped(s)).toEqual([])
  })

  it('the host is told which records wait for it, so they hold none of its other sessions away', async () => {
    const id = minted(), s = sid()
    const run = runRec(s, id, HOST), wrote = fieldsRec(id, 'Counted', s)
    const box = journal(HOST, [run, createRec(minted(), 'Quay lamp'), wrote])
    await drain(box)
    expect(box.waits.at(-1)).toEqual([run.seq, wrote.seq])
  })

  it.each([
    ['a host that reads on past them', undefined, true],
    ['an older host, which cannot', false as const, false],
  ])('a read full of waiting records: %s', async (_name, after, behindArrives) => {
    const id = minted(), s = sid(), other = minted()
    const box = journal(HOST, [runRec(s, id, HOST), ...Array.from({ length: 9 }, (_, i) => fieldsRec(id, `n${i}`, s, i ? `n${i - 1}` : '')), createRec(other, 'Quay behind'), fieldsRec(id, 'last', s, 'n8')], { batch: 3, ...(after === false ? { after } : {}) })
    const r = await drain(box)
    expect(r.pending).toBe(true)
    expect(await getTask(other).then(() => true, () => false)).toBe(behindArrives)
    if (!behindArrives) return
    expect(r.waitsOnCloses).toEqual([id])
    expect(box.pending).toHaveLength(11)
    // In order once its task is here: each write is made on the one before it, and the last stands.
    await drain(journal(COMPANION, [createRec(id, 'Quay row')], { taskQueue: 0 }))
    await again(box)
    expect(box.pending).toEqual([])
    expect((await getTask(id)).description).toBe('last')
  })

  it('a host that gave no answer to the end is asked again', async () => {
    const s = sid(), box = journal(HOST, [runRec(s, minted(), HOST)])
    _setEndAgainForTesting([1, 1])
    noAnswer.left = 1
    await drain(box)
    await drain(journal(COMPANION, [], { taskQueue: 0 }))
    await again(box)
    await vi.waitFor(() => expect(stopped(s)).toHaveLength(2))
  })
})

describe('who made the task, long after', () => {
  const HOST = 'devbox'
  const queued = async (opId: string) => {
    const id = minted()
    await addTask({ title: 'Quay busy', project: 'Quay', explicitId: id, createdByOp: opId })
    await updateTaskRaw(id, { applied_ops: [`${COMPANION}|${opId}|1`] }, { source: 'test' })
    await drain(journal(COMPANION, Array.from({ length: 33 }, (_, i) => fieldsRec(id, `note ${i}`, ASKER))))
    expect((await getTask(id)).applied_ops).not.toContain(`${COMPANION}|${opId}|1`)
    return id
  }

  it('a task the companion\'s queue brought, changed more often than it keeps marks: its session is taken over', async () => {
    const id = await queued(mintTaskOpId()), s = sid()
    await drain(journal(HOST, [runRec(s, id, HOST)]))
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: id, host: HOST })
    expect(stopped(s)).toEqual([])
  })

  it('a create no record tells of any more: the session is left running, and the letter names it', async () => {
    const id = await queued(op()), s = sid(), rec = runRec(s, id, HOST)
    const box = journal(HOST, [rec])
    await drain(box)
    await new Promise((r) => setImmediate(r))
    expect(box.pending).toEqual([])
    expect(stopped(s)).toEqual([])
    const [entry] = entriesOf(rec.opId)
    expect(entry!.reason).toContain(s)
    expect(entry!.reason).toContain('left running there')
    expect(entry!.reason).not.toContain('being ended')
    expect(conflictNeedsUser(entry!)).toBe(true)
  })

  it('an id of the companion\'s shape that another machine\'s journal brought is that machine\'s', async () => {
    const id = minted(), opId = mintTaskOpId(), s = sid()
    await drain(journal('newdev', [createRec(id, 'Quay pier two', opId)]))
    await drain(journal(HOST, [runRec(s, id, HOST)]))
    expect(await getSessionByClaudeId(s)).toBeNull()
    await vi.waitFor(() => expect(stopped(s)).toHaveLength(1))
  })
})

describe('a session record that is never waited for', () => {
  const HOST = 'devbox'
  const refusedOnce = async (rec: ReturnType<typeof runRec>) => {
    const box = journal(HOST, [rec])
    await drain(box)
    expect(box.pending).toEqual([])
    const [entry] = entriesOf(rec.opId)
    expect(entry).toMatchObject({ kind: 'refused' })
    expect(conflictNeedsUser(entry!)).toBe(true)
    return entry!
  }

  it('its task was made and deleted here since', async () => {
    const id = minted(), s = sid(), create = createRec(id, 'Quay gone')
    await drain(journal(COMPANION, [create]))
    await deleteTask(id)
    await refusedOnce(runRec(s, id, HOST, { opId: `${create.opId}-session` }))
    await vi.waitFor(() => expect(stopped(s)).toHaveLength(1))
  })

  it('its task is this server\'s own', async () => {
    const { task } = await addTask({ title: 'Quay ledger', project: 'Quay' })
    const s = sid()
    await refusedOnce(runRec(s, task.id, HOST))
    expect((await getTask(task.id)).session_id).toBeFalsy()
  })

  it('its task was made by a third machine', async () => {
    const id = minted()
    await drain(journal('newdev', [createRec(id, 'Quay pier')]))
    await refusedOnce(runRec(sid(), id, HOST))
    expect((await getTask(id)).session_id).toBeFalsy()
  })

  it('a kind of run this server does not know: nothing is asked to end, and the letter names the session', async () => {
    const id = minted(), s = sid()
    const entry = await refusedOnce(runRec(s, id, HOST, { run: 'something-new' }))
    expect(entry.reason).toContain(s)
    expect(entry.reason).toContain('left running')
    await new Promise((r) => setImmediate(r))
    expect(stopped(s)).toEqual([])
  })

  it('an id this server had to change for the companion\'s create is followed, not the task that holds it', async () => {
    const id = minted(), s = sid()
    await addTask({ title: 'Quay holder', project: 'Quay', explicitId: id })
    await drain(journal(COMPANION, [createRec(id, 'Quay moved')]))
    const run = runRec(s, id, HOST), wrote = fieldsRec(id, 'Moved here', s)
    await drain(journal(HOST, [run, wrote]))
    const rec = await getSessionByClaudeId(s)
    expect(rec?.taskId).toBeTruthy()
    expect(rec?.taskId).not.toBe(id)
    expect(await getTask(rec!.taskId)).toMatchObject({ title: 'Quay moved', description: 'Moved here' })
    expect((await getTask(id)).description).toBeFalsy()
    expect(stopped(s)).toEqual([])
  })
})

// Last: which companion was read is kept in the ledger, so the cases after it would wait on it too.
describe('a companion set up anew', () => {
  const HOST = 'newdev'
  const again = async (box: ReturnType<typeof journal>, times: number) => { for (let i = 0; i < times; i++) await drain(box) }
  beforeEach(() => {
    _setCompanionForTesting({ configured: async () => true, read: async () => undefined })
    _setHandoverBackoffForTesting([1, 1], { notYetTries: 0, notYetWaitsMs: [0] })
  })

  it('a companion set up anew answers with an empty journal: that ends no session whose record is older, also after a restart, and the letter says so', async () => {
    const old = sid(), oldId = minted(), rec = runRec(old, oldId, HOST)
    const box = journal(HOST, [rec])
    await drain(journal(COMPANION, [], { taskQueue: 0, journalId: `first-${HOST}` }))
    const anew = () => journal(COMPANION, [], { taskQueue: 0, journalId: `second-${HOST}` })
    await again(box, 6)
    await drain(anew())
    await again(box, 3)
    // This server restarts: the read before it is still known to be another companion's.
    _resetOfflineHandoverForTesting()
    _setHandoverBackoffForTesting([1, 1], { notYetTries: 0, notYetWaitsMs: [0] })
    _setCompanionForTesting({ configured: async () => true, read: async () => undefined })
    await again(box, 6)
    await drain(anew())
    await again(box, 3)
    expect(box.pending).toHaveLength(1)
    expect(stopped(old)).toEqual([])
    expect(entriesOf(rec.opId).map((e) => e.kind)).toEqual(['waiting'])
    // A session of the new companion's own time is judged by its word, as before.
    const s = sid()
    const later = journal(HOST, [runRec(s, minted(), HOST, { at: Date.now() + 1_000 })])
    await again(later, 6)
    await drain(anew())
    await again(later, 3)
    expect(later.pending).toEqual([])
    await vi.waitFor(() => expect(stopped(s)).toHaveLength(1))
    // The task comes after all (the companion before is back): the older one is taken over.
    await drain(journal(COMPANION, [createRec(oldId, 'Quay kept')], { taskQueue: 0, journalId: `first-${HOST}` }))
    await again(box, 3)
    expect(await getSessionByClaudeId(old)).toMatchObject({ taskId: oldId })
  })
})

describe('a task this server made, started by the companion\'s own machine', () => {
  const BOX = '__cloudbox__'
  const ownTask = async (title: string) => (await addTask({ title, project: 'Quay', description: 'Two coats' })).task.id
  const started = async (id: string, host = BOX) => {
    const s = sid()
    const rec = runRec(s, id, host, { primaryTask: true })
    const box = journal(host, [rec])
    return { s, rec, box }
  }

  it('is taken over as the task\'s session, once, however often it is drained', async () => {
    const id = await ownTask('Quay tar')
    const { s, rec, box } = await started(id)
    await drain(box)
    expect(box.pending).toEqual([])
    expect(await getSessionByClaudeId(s)).toMatchObject({ taskId: id, host: BOX })
    expect(await getTask(id)).toMatchObject({ exec_session_id: s, phase: 'IN_PROGRESS' })
    await drain(journal(BOX, [rec]))
    expect((await getSessionsForTask(id)).map((r) => r.claudeSessionId)).toEqual([s])
    expect(stopped(s)).toEqual([])
    expect(entriesOf(rec.opId)).toEqual([])
  })

  it('and started here too: both sessions stay, the second on a task of its own, and a letter asks which to keep', async () => {
    const id = await ownTask('Quay winch')
    const here = sid()
    await createSessionRecord(here, id, 'Quay', '/srv/quay', { host: 'devbox', initialProcessStatus: 'running' })
    await linkSession(id, here)
    const { s, rec, box } = await started(id)
    await drain(box)
    await new Promise((r) => setImmediate(r))
    expect(box.pending).toEqual([])
    expect(stopped(s)).toEqual([])
    expect((await getSessionsForTask(id)).map((r) => r.claudeSessionId)).toEqual([here])
    const second = await getSessionByClaudeId(s)
    expect(second).toMatchObject({ host: BOX })
    expect(second!.taskId).not.toBe(id)
    expect(await getTask(second!.taskId!)).toMatchObject({ title: 'Quay winch (second session)', project: 'Quay', source: 'local' })
    const [entry] = entriesOf(rec.opId)
    expect(entry).toMatchObject({ kind: 'second-session', taskId: id, replica: second!.taskId })
    expect(conflictNeedsUser(entry!)).toBe(true)
    // Asked again (its ack was lost): no third task, no second letter.
    await drain(journal(BOX, [rec]))
    expect(entriesOf(rec.opId)).toHaveLength(1)
    expect((await getSessionsForTask(second!.taskId!)).map((r) => r.claudeSessionId)).toEqual([s])
  })

  it('deleted here since: said, and the session is left running', async () => {
    const id = await ownTask('Quay rope')
    await deleteTask(id)
    const { s, rec, box } = await started(id)
    await drain(box)
    await new Promise((r) => setImmediate(r))
    expect(stopped(s)).toEqual([])
    expect(entriesOf(rec.opId)[0]!.reason).toContain(`its session ${s} on ${BOX} is left running`)
  })

  it('no other machine may claim it: refused, and ended as any run it had no right to', async () => {
    const id = await ownTask('Quay sail')
    const { s, rec, box } = await started(id, 'devbox')
    await drain(box)
    expect(await getSessionByClaudeId(s)).toBeNull()
    expect(entriesOf(rec.opId)[0]).toMatchObject({ kind: 'refused' })
    expect((await getSessionsForTask(id))).toEqual([])
  })
})
