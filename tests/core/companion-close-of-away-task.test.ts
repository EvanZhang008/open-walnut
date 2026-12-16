/**
 * A task the cloud companion made while the Mac was away, then closed there with a report, stays
 * closed on the Mac, and the start kept for the Mac never runs (2026-12-16: four review tasks made
 * and closed through the companion were started again when the Mac came back, and redid their work).
 *
 * Why it broke: the close's task event names `result_report`, a field the Mac does not merge, so the
 * companion sent the whole op on the old whole-row gate (task-outbox.ts applyTaskOp). The Mac's drained
 * create had moved the row's `updated_at` to the drain's clock, the gate called the close stale, and the
 * kept start found the task open. Now the companion leaves out the fields the Mac never takes from an
 * update (task-queue.ts companionFieldWrites) and sends the rest by field.
 *
 * Real: the task store, the drain of a journal handed out as the companion's (host key `companion`,
 * journal v2), applyTaskOp, the asked-start run. Only task_start is recorded instead of run.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-close-away-task'))

const h = vi.hoisted(() => ({ starts: [] as string[] }))
vi.mock('../../src/ops/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/ops/index.js')>()
  return {
    ...real,
    executeOp: async (name: string, args: Record<string, unknown>, opts?: Record<string, unknown>) => {
      if (name === 'task_start') { h.starts.push(String(args.id)); return { ok: true, result: {} } }
      return real.executeOp(name as never, args as never, opts as never)
    },
  }
})

import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting, type HandoverConnection } from '../../src/core/offline-handover.js'
import { getTask } from '../../src/core/task-manager.js'
import { closeDb } from '../../src/core/task-db.js'
import { _resetHostClocksForTesting } from '../../src/core/offline-merge/host-clock.js'
import { applyTaskOp, UPDATE_WHITELIST, _resetAppliedOpIdsForTesting, type TaskOp } from '../../src/core/task-outbox.js'
import { buildTaskOp, companionFieldWrites, noteKnownTaskRows, _resetKnownTaskRowsForTesting } from '../../src/core/task-queue.js'
import { closeCompanionDrains, _setCompanionClockForTesting } from '../../src/core/offline-merge/companion-op.js'
import { _closeCompanionBasesForTesting } from '../../src/core/companion-bases.js'
import { askedStarts, runAskedStarts, _resetAskedStartsForTesting } from '../../src/core/offline-merge/asked-starts.js'
import { QUEUEABLE_TASK_FIELDS } from '../../src/providers/offline-host-core.js'
import { phaseWriteFields } from '../../src/core/phase.js'
import { carriedReportOf } from '../../src/core/offline-merge/carried-report.js'
import type { Task } from '../../src/core/types.js'

const SID = '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a'
let seq = 0
let n = 0
const iso = (ms: number): string => new Date(ms).toISOString()
const newId = (): string => `cca${Date.now().toString(36)}${(++n).toString(36).padStart(4, '0')}`

/** A journal as the companion hands it out: drained in order, acked by seq. */
function journal(records: Array<Record<string, unknown>>): { conn: HandoverConnection; acked: number[] } {
  const acked: number[] = []
  const conn: HandoverConnection = {
    hostKey: 'companion', journalV2: true,
    send: async (cmd, p) => {
      if (cmd === 'offline.drain') return { ok: true, records: records.filter((r) => !acked.includes(r.seq as number)), now: Date.now() }
      if (cmd === 'offline.ack') acked.push(...((p?.seqs as number[]) ?? []))
      return { ok: true }
    },
  }
  return { conn, acked }
}

async function drain(records: Array<Record<string, unknown>>): Promise<void> {
  _resetOfflineHandoverForTesting()
  const j = journal(records)
  await runOfflineHandover(j.conn)
  expect(j.acked).toEqual(records.map((r) => r.seq))
  // The handover starts the run itself; this joins it (or runs once more after it).
  await runAskedStarts('test')
}

/** The companion's row of a task it made while away, as its TASK_CREATED event carried it. */
function madeAway(id: string, at: number): Task {
  return { id, title: 'Marina review', status: 'todo', phase: 'TODO', priority: 'none', project: 'Marina', created_at: iso(at), updated_at: iso(at) } as Task
}

const createRecord = (task: Task, opId: string) => ({
  v: 2, seq: ++seq, at: Date.parse(task.created_at), kind: 'task-create', opId, rev: 1,
  taskId: task.id, fields: { title: task.title }, placement: { project: task.project },
})
const askedRecord = (taskId: string) => ({
  v: 2, seq: ++seq, at: Date.now(), kind: 'start-asked', opId: `op-cca-start-${++n}`, rev: 1,
  taskId, args: { message: 'Review the marina change' }, actor: { kind: 'session', sid: SID },
})

/**
 * The companion's close with a report (task-v1.ts POST /complete with `result`), built as the
 * companion's outbox subscriber builds it (web/server.ts): the event's fields, the bases this box
 * keeps, the op.
 */
function companionClose(made: Task, at: number): Extract<TaskOp, { type: 'update' }> {
  noteKnownTaskRows([made])
  const closed = {
    ...made, phase: 'COMPLETE', status: 'done', completed_at: iso(at), updated_at: iso(at),
    result_report: { via: 'complete', result: 'Reviewed: two findings, both fixed', not_done: ['the load test was not run'], by: 'task:marina-lead', at: iso(at) },
    field_at: { phase: iso(at), status: iso(at) },
  } as unknown as Task
  const touched = [...phaseWriteFields('COMPLETE'), 'result_report']
  const fields = companionFieldWrites(closed, touched)
  const report = carriedReportOf(closed)
  return buildTaskOp({ type: 'update', task: closed, touched, ...(fields ? { fields } : {}), ...(report ? { report } : {}), by: { kind: 'walnut' } }) as Extract<TaskOp, { type: 'update' }>
}

beforeEach(() => {
  _resetOfflineHandoverForTesting(); _resetHostClocksForTesting(); _setHandoverBackoffForTesting([1, 1])
  _resetAppliedOpIdsForTesting(); _resetKnownTaskRowsForTesting(); _setCompanionClockForTesting(null); _resetAskedStartsForTesting()
  h.starts.length = 0
})
afterAll(async () => { await closeCompanionDrains(); _setHandoverBackoffForTesting(null); _closeCompanionBasesForTesting(); closeDb() })

describe('a companion close of a task it made while the Mac was away', () => {
  it('every field the Mac takes from an update is one it merges by field (or derives): leaving the rest out drops nothing', () => {
    const merged = new Set<string>([...QUEUEABLE_TASK_FIELDS, 'completed_at', 'updated_at'])
    expect(UPDATE_WHITELIST.filter((f) => !merged.has(f))).toEqual([])
  })

  it('a close that names a field the Mac does not merge still goes by field', () => {
    const op = companionClose(madeAway(newId(), Date.now() - 60_000), Date.now() - 30_000)
    expect(Object.keys(op.fields ?? {}).sort()).toEqual(['phase', 'status'])
    expect(op.fields!.phase).toMatchObject({ base: 'TODO', value: 'COMPLETE' })
  })

  it('queued behind the drained create (which moved the row\'s clock), the close lands', async () => {
    const t0 = Date.now() - 2 * 60 * 60_000
    const made = madeAway(newId(), t0)
    const close = companionClose(made, t0 + 60_000)
    await drain([createRecord(made, `op-cca-create-${++n}`)])
    const drained = await getTask(made.id)
    expect(drained.phase).toBe('TODO')
    expect(Date.parse(drained.updated_at)).toBeGreaterThan(t0 + 60_000)
    const r = await applyTaskOp(JSON.parse(JSON.stringify(close)))
    expect(r).toMatchObject({ applied: true, reason: 'updated' })
    expect(await getTask(made.id)).toMatchObject({ phase: 'COMPLETE', status: 'done' })
    // What the close said is on the Mac's row too: Partial, as the close left it.
    expect((await getTask(made.id)).result_report).toMatchObject({ via: 'complete', result: 'Reviewed: two findings, both fixed', not_done: ['the load test was not run'], by: 'task:marina-lead' })
  })

  it('journaled after its create and its kept start, the close lands in the drain and the start never runs', async () => {
    const t0 = Date.now() - 2 * 60 * 60_000
    const made = madeAway(newId(), t0)
    const close = companionClose(made, t0 + 60_000)
    // The companion journals a write of a task with records still in its journal (task-queue.ts journalOp).
    const closeRecord = { v: 2, seq: 0, at: t0 + 60_000, kind: 'task-fields', opId: close.opId, rev: 1, op: 'task_update', taskId: made.id, fields: close.fields, report: close.report }
    const records = [createRecord(made, `op-cca-create-${++n}`), askedRecord(made.id)]
    closeRecord.seq = ++seq
    await drain([...records, closeRecord])
    expect(await getTask(made.id)).toMatchObject({ phase: 'COMPLETE', status: 'done' })
    expect(h.starts).toEqual([])
    expect(askedStarts()).toEqual([])
    expect((await getTask(made.id)).result_report).toMatchObject({ result: 'Reviewed: two findings, both fixed', not_done: ['the load test was not run'] })
  })

  it('an update event that names no fields is merged by field from this box\'s base, never sent as a whole row', () => {
    const base = madeAway(newId(), Date.now() - 60_000)
    noteKnownTaskRows([{ ...base, due_date: '2026-12-20', focus_tier: 'acme-tier' } as Task])
    const after = { ...base, due_date: undefined, focus_tier: undefined, updated_at: iso(Date.now()) } as unknown as Task
    // The cleared date goes by field; a pin field is never derived (its clear reads as "not named" on the Mac).
    expect(companionFieldWrites(after, undefined)).toEqual({ due_date: { base: '2026-12-20', value: null, at: Date.parse(after.updated_at) } })
    // No base known for the task: as before (the whole row).
    expect(companionFieldWrites(madeAway(newId(), Date.now()), undefined)).toBeUndefined()
  })
})
