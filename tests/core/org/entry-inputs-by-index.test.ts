/**
 * The node that backs a read's own threads (thread-group-fields.ts entryInputsFor) is found through
 * the task list's tree index, and is the one a walk of the list finds, for every kind of task and
 * for a list that changed, without reading the list's rows again.
 *
 * A walk of the whole board for one id reads the store's frozen rows one by one, and its cost grows
 * with the list. It would be paid on every Threads read and every threads write, so none is allowed.
 *
 * What's real: thread-group-fields.ts, thread-at-work.ts, task-tree-index.ts. Mocked: the task
 * store's snapshot (a frozen list handed in) and the switch (on).
 */
import { describe, expect, it, vi } from 'vitest'
import type { Task } from '../../../src/core/types.js'

const store = vi.hoisted(() => ({ rows: [] as readonly Task[] }))
vi.mock('../../../src/core/task-manager.js', () => ({ taskStoreSnapshot: async () => store.rows }))
vi.mock('../../../src/core/org/thread-at-work-switch.js', () => ({ atWorkSwitchOn: async () => true, setAtWorkSwitch: () => {} }))

import { entryInputsFor } from '../../../src/core/org/thread-group-fields.js'
import { backingNode } from '../../../src/core/org/thread-at-work.js'

const at = '2026-12-01T00:00:00.000Z'
const row = (id: string, extra: Partial<Task> = {}): Task => Object.freeze({ id, title: `Task ${id}`, project: 'Orchard', phase: 'IN_PROGRESS', status: 'todo', created_at: at, updated_at: at, ...extra } as Task)

describe('the node backing a read\'s own threads', () => {
  it('is the one a walk of the list finds: a task, a lead, Main, a completed task, an id not on the list', async () => {
    const board = [
      row('main', { org_role: 'main', project: '' }),
      row('lead-1', { org_role: 'lead', parent_task_id: 'main' }),
      ...Array.from({ length: 300 }, (_, i) => row(`t-${i}`, { parent_task_id: i % 3 ? 'lead-1' : undefined, ...(i % 7 ? {} : { phase: 'COMPLETE', status: 'done' }) } as Partial<Task>)),
    ]
    store.rows = Object.freeze(board)
    for (const id of ['main', 'lead-1', 't-0', 't-7', 't-150', 't-299', 'not-on-the-list']) {
      expect((await entryInputsFor(id)).backing, id).toBe(backingNode(board.find((t) => t.id === id)))
    }
    expect((await entryInputsFor('t-150')).backing).toBe('t-150')
    expect((await entryInputsFor('lead-1')).backing).toBeUndefined()
  })

  it('reads no row of a list it was asked about before: no walk of the board per read', async () => {
    let idReads = 0
    const counted = (id: string): Task => {
      const t = { title: `Task ${id}`, project: 'Orchard', phase: 'IN_PROGRESS', status: 'todo', created_at: at, updated_at: at } as Task
      Object.defineProperty(t, 'id', { get: () => { idReads++; return id }, enumerable: true })
      return Object.freeze(t)
    }
    const board = Object.freeze([row('main', { org_role: 'main', project: '' }), ...Array.from({ length: 2000 }, (_, i) => counted(`w-${i}`))])
    store.rows = board
    expect((await entryInputsFor('w-1999')).backing).toBe('w-1999')
    idReads = 0
    expect((await entryInputsFor('w-1998')).backing).toBe('w-1998')
    expect((await entryInputsFor('w-5')).backing).toBe('w-5')
    // The node's own row is read (backingNode reads its id); a walk would read up to 2,000.
    expect(idReads, 'task ids read by two more reads of the same list').toBeLessThanOrEqual(4)
  })

  it('follows a new list: a task added, one removed, one replaced by a lead', async () => {
    const first = Object.freeze([row('main', { org_role: 'main', project: '' }), row('a'), row('b')])
    store.rows = first
    expect((await entryInputsFor('b')).backing).toBe('b')
    const next = Object.freeze([first[0]!, row('b', { org_role: 'lead' }), row('c')])
    store.rows = next
    for (const id of ['a', 'b', 'c']) expect((await entryInputsFor(id)).backing, id).toBe(backingNode(next.find((t) => t.id === id)))
  })
})
