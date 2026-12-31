/**
 * The cloud companion's writes of one task reach the primary in the order they were made, whichever way
 * each goes (task-queue.ts pendingInLine), and a field keeps the time it was written through a journal
 * that folds saves into one record (offline-journal-core.ts coalesceInto). 2026-12-31: a write that still
 * tried the primary was overtaken by the next one of its task, which went into the journal ahead of it;
 * each then carried the time of its save, so the older value beat a change the primary had got in between.
 */
import fs from 'node:fs'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-writes-order', { CLOUD_MODE: true }))
type Reply = { ok: true; result: Record<string, unknown> } | { ok: false; failure: { kind: string; message: string } }
const tries: Array<{ value: unknown; answer: (r: Reply) => void }> = []
vi.mock('../../src/web/routes/v1-control-relay.js', () => ({
  callPrimaryControl: (action: string, _sid: string, params: { op: { fields?: Record<string, { value: unknown }> } }) => (action === 'server.tasks.apply'
    ? new Promise<Reply>((answer) => { tries.push({ value: params.op.fields?.phase?.value ?? params.op.fields?.priority?.value, answer }) })
    : Promise.resolve({ ok: false, failure: { kind: 'bridge_offline', message: 'away' } })),
}))

import { TASK_QUEUE_DIR } from '../../src/constants.js'
import { _resetCompanionJournalForTesting, ackCompanionJournal, companionJournalRecords, drainCompanionJournal, journalTaskFields } from '../../src/core/companion-journal.js'
import { _resetKnownTaskRowsForTesting, dispatchTaskOp, inTaskLine, listQueuedOps, taskOpInFlight } from '../../src/core/task-queue.js'
import type { Task } from '../../src/core/types.js'

const T = 'morchard-0001'
const AWAY: Reply = { ok: false, failure: { kind: 'bridge_offline', message: 'away' } }
let clock = 1_000
const write = (field: string, value: unknown, base: unknown, id = T) =>
  dispatchTaskOp({ type: 'update', task: { id, updated_at: new Date().toISOString() } as Task, touched: [field], fields: { [field]: { base, value, at: ++clock } }, by: { kind: 'walnut' } })
const tried = (n: number) => vi.waitFor(() => expect(tries).toHaveLength(n), { timeout: 10_000 })
const saved = () => companionJournalRecords().map((r) => (r.fields as Record<string, { base: unknown; value: unknown; at: number }>))

beforeEach(async () => {
  tries.length = 0
  _resetKnownTaskRowsForTesting()
  fs.rmSync(TASK_QUEUE_DIR, { recursive: true, force: true })
  await drainCompanionJournal(['task-fields'])
  await ackCompanionJournal(companionJournalRecords().map((r) => r.seq))
  expect(companionJournalRecords()).toEqual([])
})
afterAll(() => { _resetCompanionJournalForTesting() })

describe('the writes of one task', () => {
  it('wait for the one before that still tries the primary, and go into the journal after it', async () => {
    const first = write('phase', 'NEED_ACTION', 'IN_PROGRESS')
    const second = write('phase', 'IN_PROGRESS', 'NEED_ACTION')
    const third = write('priority', 'immediate', 'none')
    // Another task waits for none of them.
    const other = write('phase', 'WAITING', 'TODO', 'morchard-0002')
    await tried(2)
    expect(tries.map((t) => t.value).sort()).toEqual(['NEED_ACTION', 'WAITING'])
    expect(companionJournalRecords()).toEqual([])
    tries.find((t) => t.value === 'WAITING')!.answer({ ok: true, result: {} })
    await other
    tries.find((t) => t.value === 'NEED_ACTION')!.answer(AWAY)
    await Promise.all([first, second, third])
    expect(tries).toHaveLength(2)
    expect(saved()).toMatchObject([{ phase: { base: 'IN_PROGRESS', value: 'NEED_ACTION' } }, { phase: { base: 'NEED_ACTION', value: 'IN_PROGRESS' } }, { priority: { value: 'immediate' } }])
  })

  it('go one after another to a primary that answers', async () => {
    const both = [write('phase', 'NEED_ACTION', 'IN_PROGRESS'), write('phase', 'IN_PROGRESS', 'NEED_ACTION')]
    await tried(1)
    tries[0]!.answer({ ok: true, result: {} })
    await tried(2)
    tries[1]!.answer({ ok: true, result: {} })
    await Promise.all(both)
    expect(tries.map((t) => t.value)).toEqual(['NEED_ACTION', 'IN_PROGRESS'])
    expect(await listQueuedOps()).toEqual([])
  })

  it('and a record moved in as it is takes its place among them, the row held meanwhile', async () => {
    const first = write('phase', 'NEED_ACTION', 'IN_PROGRESS')
    await tried(1)
    const order: string[] = []
    const moved = inTaskLine(T, [], async () => { order.push(`moved after ${companionJournalRecords().length}`) })
    const last = write('priority', 'immediate', 'none').then(() => { order.push('last') })
    expect(taskOpInFlight(T)).toBe(true)
    tries[0]!.answer(AWAY)
    await Promise.all([first, moved, last])
    expect(order).toEqual(['moved after 1', 'last'])
    expect(taskOpInFlight(T)).toBe(false)
  })
})

describe('a record two saves share', () => {
  const save = (opId: string, fields: Record<string, { base: unknown; value: unknown; at?: number }>) => journalTaskFields({ opId, taskId: T, fields })
  it('keeps each field\'s own time, not that of the save', () => {
    save('op-a', { priority: { base: 'none', value: 'backlog', at: 5_000 } })
    save('op-b', { title: { base: 'Prune', value: 'Prune the trees', at: 6_000 }, priority: { base: 'backlog', value: 'immediate', at: 7_000 } })
    expect(saved()).toEqual([{ priority: { base: 'none', value: 'immediate', at: 7_000 }, title: { base: 'Prune', value: 'Prune the trees', at: 6_000 } }])
  })

  it('and in a record of its own after one the primary was handed, on that one\'s value', async () => {
    save('op-a', { priority: { base: 'none', value: 'backlog', at: 5_000 } })
    await drainCompanionJournal(['task-fields'])
    save('op-b', { priority: { base: 'none', value: 'immediate', at: 7_000 } })
    expect(saved()[1]).toEqual({ priority: { base: 'backlog', value: 'immediate', at: 7_000 } })
  })
})
