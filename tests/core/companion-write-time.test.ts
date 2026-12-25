/**
 * A field write of the cloud companion carries the time it was made, never the time the Mac last
 * changed that field (task-queue.ts companionFieldWrites). The companion stamps no field times of its
 * own, so the ones on its row came with the Mac's copy. 2026-12-25, on the real companion: he wrote to
 * a task, closed it on the phone seconds later, and the Mac read the close as older than his message.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-write-time', { CLOUD_MODE: true }))

import { isFollower } from '../../src/core/server-role.js'
import { TIMED_TASK_FIELDS } from '../../src/core/task-field-times.js'
import { addTask, getTask, updateTask } from '../../src/core/task-manager.js'
import { bus } from '../../src/core/event-bus.js'
import { closeDb } from '../../src/core/task-db.js'
import { companionFieldWrites, noteKnownTaskRows } from '../../src/core/task-queue.js'
import { QUEUEABLE_TASK_FIELDS } from '../../src/providers/offline-host-core.js'
import type { Task } from '../../src/core/types.js'

const old = new Date(Date.now() - 3 * 3_600_000).toISOString()
/** The row as the Mac's copy brings it: every field with the Mac's own time. */
const fromMac = (t: Task): Task => ({ ...t, updated_at: old, field_at: Object.fromEntries(TIMED_TASK_FIELDS.map((f) => [f, old])) })

afterAll(() => { closeDb() })

describe('a companion\'s field write is timed when it is made', () => {
  it('whichever field it is', async () => {
    expect(isFollower()).toBe(true)
    const t = fromMac((await addTask({ title: 'Prune the vines', project: 'Garden' })).task)
    noteKnownTaskRows([t])
    const from = Date.now()
    const writes = companionFieldWrites({ ...t, phase: 'COMPLETE' }, [...QUEUEABLE_TASK_FIELDS])!
    expect(Object.keys(writes).sort()).toEqual([...QUEUEABLE_TASK_FIELDS].sort())
    for (const [f, w] of Object.entries(writes)) expect(w.at, f).toBeGreaterThanOrEqual(from)
  })

  it('a close by its status alone names the phase too', async () => {
    const id = (await addTask({ title: 'Prune the vines', project: 'Garden' })).task.id
    noteKnownTaskRows([fromMac(await getTask(id))])
    const from = Date.now()
    let named: string[] = []
    bus.subscribe('test-write-time', (e) => { named = (e.data as { fields?: string[] }).fields ?? [] }, { global: true, interest: ['task:updated'] })
    try {
      await updateTask(id, { status: 'done' }, { source: 'api', byPerson: true })
      await vi.waitFor(() => expect(named).toEqual(expect.arrayContaining(['status', 'phase'])))
    } finally { bus.unsubscribe('test-write-time') }
    const phase = companionFieldWrites(await getTask(id), named)!.phase
    expect(phase).toMatchObject({ base: 'TODO', value: 'COMPLETE' })
    expect(phase.at).toBeGreaterThanOrEqual(from)
  })
})
