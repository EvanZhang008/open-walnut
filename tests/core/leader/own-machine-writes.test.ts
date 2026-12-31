/**
 * The task writes the companion's own machine kept while nobody led, taken over as they are
 * (core/leader/own-machine-writes.ts): into the companion's journal for the primary, and onto its row for
 * the phone, unless something newer is there. How the primary ends with them: tests/core/task-queue-merge.test.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-own-machine-writes', { CLOUD_MODE: true }))
import { _resetCompanionJournalForTesting, ackCompanionJournal, companionJournalRecords, drainCompanionJournal } from '../../../src/core/companion-journal.js'
import { takeOwnMachineWrites } from '../../../src/core/leader/own-machine-writes.js'
import { closeDb } from '../../../src/core/task-db.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { companionFieldWrites, noteKnownTaskRows } from '../../../src/core/task-queue.js'
import type { Task } from '../../../src/core/types.js'

const SID = 'aaaaaaaa-1111-4111-8111-111111111111'
const NONE = () => null
let seq = 0
type Fields = Record<string, { base: unknown; value: unknown; at: number }>
const held = (taskId: string, fields: Fields, op = 'task_update') => ({ seq: ++seq, opId: `op-own-${seq}`, rev: 2, at: Math.max(...Object.values(fields).map((f) => f.at)), op, taskId, sid: SID, fields })
const records = () => companionJournalRecords().map((r) => ({ opId: r.opId, rev: r.rev, at: r.at, op: r.op, taskId: r.taskId, actor: r.actor, fields: r.fields }))
const recordOf = (w: ReturnType<typeof held>, fields: Fields = w.fields) => ({ opId: w.opId, rev: w.rev, at: w.at, op: w.op, taskId: w.taskId, actor: { kind: 'session', sid: SID }, fields })
/** A task as the primary's copy brought it, and a time after that. */
async function copied(extra: Partial<Task> = {}): Promise<{ task: Task; at: number }> {
  const { task } = await addTask({ title: 'Prune the vines', project: 'Orchard', pinned: false, ...extra } as never)
  noteKnownTaskRows([task])
  return { task, at: Date.now() - 10_000 }
}
/** A person's change of a task on the phone, now: its row, then its event. */
async function onPhone(id: string, patch: Partial<Task>) {
  await updateTaskRaw(id, patch, { reopenTerminal: true, byPerson: true })
  return companionFieldWrites(await getTask(id), Object.keys(patch))
}

beforeEach(async () => {
  await drainCompanionJournal(['task-fields'])
  await ackCompanionJournal(companionJournalRecords().map((r) => r.seq))
})
afterAll(() => { _resetCompanionJournalForTesting(); closeDb() })

describe('takeOwnMachineWrites', () => {
  it('keeps each record as it was, shows it on the row, and makes the next write here on it', async () => {
    const { task, at } = await copied()
    const { task: other } = await copied()
    const writes = [
      held(task.id, { phase: { base: 'TODO', value: 'NEED_ACTION', at }, priority: { base: 'none', value: 'backlog', at: at - 500 } }),
      held(other.id, { phase: { base: 'TODO', value: 'COMPLETE', at } }, 'task_complete'),
    ]
    expect(await takeOwnMachineWrites(writes, NONE)).toEqual({ taken: writes.map((w) => w.seq) })
    expect(records()).toEqual(writes.map((w) => recordOf(w)))
    expect(await getTask(task.id)).toMatchObject({ phase: 'NEED_ACTION', priority: 'backlog' })
    expect(await getTask(other.id)).toMatchObject({ phase: 'COMPLETE', status: 'done', completed_at: new Date(at).toISOString() })
    expect(await onPhone(task.id, { priority: 'none' })).toMatchObject({ priority: { base: 'backlog', value: 'none' } })
  })

  it('leaves out what was written here later, a close by its status too: it stays, and the older one counts as taken', async () => {
    const { task, at } = await copied()
    await onPhone(task.id, { phase: 'COMPLETE' })
    const w = held(task.id, { phase: { base: 'TODO', value: 'NEED_ACTION', at }, priority: { base: 'none', value: 'backlog', at } })
    expect(await takeOwnMachineWrites([w], NONE)).toEqual({ taken: [w.seq], leftOut: { [w.seq]: ['phase'] } })
    expect(records()).toEqual([recordOf(w, { priority: w.fields.priority! })])
    expect(await getTask(task.id)).toMatchObject({ phase: 'COMPLETE', priority: 'backlog' })
    const whole = held(task.id, { status: { base: 'todo', value: 'in_progress', at } })
    expect(await takeOwnMachineWrites([whole], NONE)).toEqual({ taken: [whole.seq], leftOut: { [whole.seq]: ['status'] } })
    expect(records()).toHaveLength(1)
  })

  it('hands a text on for the primary to merge with the newer one, which stays on the row', async () => {
    const { task, at } = await copied({ description: 'one\n' })
    await onPhone(task.id, { description: 'one\ntwo\n' })
    const w = held(task.id, { description: { base: 'one\n', value: 'zero\none\n', at } })
    expect(await takeOwnMachineWrites([w], NONE)).toEqual({ taken: [w.seq] })
    expect(records()).toEqual([recordOf(w)])
    expect((await getTask(task.id)).description).toBe('one\ntwo\n')
  })

  it('handed again after an answer that was lost, is one record, and does not come back over what was written since', async () => {
    const { task, at } = await copied()
    const w = held(task.id, { priority: { base: 'none', value: 'backlog', at } })
    await takeOwnMachineWrites([w], NONE)
    await onPhone(task.id, { priority: 'immediate' })
    expect(await takeOwnMachineWrites([w], NONE)).toMatchObject({ taken: [w.seq] })
    expect(records()).toEqual([recordOf(w)])
    expect((await getTask(task.id)).priority).toBe('immediate')
  })

  it('goes to the primary, but is not shown, where the primary changed the field later', async () => {
    const { task, at } = await copied()
    // As its copy brings it: the primary's value, with the primary's time.
    await updateTaskRaw(task.id, { priority: 'immediate', field_at: { priority: new Date(at + 5_000).toISOString() } } as never)
    const w = held(task.id, { priority: { base: 'none', value: 'backlog', at } })
    expect(await takeOwnMachineWrites([w], NONE)).toEqual({ taken: [w.seq] })
    expect(records()).toEqual([recordOf(w)])
    expect((await getTask(task.id)).priority).toBe('immediate')
  })

  it('takes no later one of a task after one it cannot take, none that names a task not here, and nothing else', async () => {
    const { task, at } = await copied()
    const { task: other } = await copied()
    const f = (value: string) => ({ title: { base: 'Prune the vines', value, at } })
    const refuses = vi.fn((_op: string, args: Record<string, unknown>) => (args.title === 'names a kept one' ? { error: 'kept' } : null))
    const writes = [
      held(task.id, f('names a kept one')), held(task.id, f('later')),
      held(other.id, { parent_task_id: { base: null, value: 'mnotmade-0001', at } }), held('mnothere-0001', f('x')),
      held(other.id, f('after it')), held(task.id, f('x'), 'task_delete'), { ...held(task.id, f('x')), fields: { title: { value: 'no base' } } }, null, 'x',
    ]
    expect(await takeOwnMachineWrites(writes, refuses)).toEqual({ taken: [] })
    expect(refuses).toHaveBeenCalledWith('task_update', { id: task.id, title: 'names a kept one' }, SID)
    expect(records()).toEqual([])
    expect(await takeOwnMachineWrites(undefined, NONE)).toEqual({ taken: [] })
  })

  it('takes none for a primary that does not drain such records', async () => {
    const { task, at } = await copied()
    await drainCompanionJournal(['note'])
    expect(await takeOwnMachineWrites([held(task.id, { priority: { base: 'none', value: 'backlog', at } })], NONE)).toEqual({ taken: [] })
    expect((await getTask(task.id)).priority).toBe('none')
  })
})
