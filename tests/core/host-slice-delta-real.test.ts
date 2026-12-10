/**
 * The copy the server's own buildHostSlice writes is the copy a delta makes on the daemon
 * (host-slice-delta-core.ts, 'host-slice-delta-v1'). The hash and the body's key order are written
 * in two places, the build and the daemon's apply: a field added to the build, or a key moved,
 * would make every delta come back `mismatch` and cost the delta plus the whole copy, with no
 * other test failing (the delta's own tests build their copies with its hash).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-slice-delta-real'))

import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, updateTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { buildHostSlice } from '../../src/core/host-slice.js'
import { applyHostSliceDelta, diffHostSlice, SLICE_LISTS, sliceKeys } from '../../src/providers/host-slice-delta-core.js'

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('a delta of two copies the server built', () => {
  it('makes, from the first, exactly the second, by the hash the build wrote', async () => {
    const ids: string[] = []
    for (let i = 0; i < 3; i++) {
      const { task } = await addTask({ title: `Worker ${i}`, project: 'Mobile', description: `plan ${i}` })
      await createSessionRecord(randomUUID(), task.id, task.project, WALNUT_HOME)
      ids.push(task.id)
    }
    const first = await buildHostSlice('__local__')
    expect(first.tasks.length).toBeGreaterThanOrEqual(3)
    await updateTask(ids[1], { description: 'the plan moved' })
    const { task } = await addTask({ title: 'Worker 3', project: 'Mobile' })
    await createSessionRecord(randomUUID(), task.id, task.project, WALNUT_HOME)
    const second = await buildHostSlice('__local__')
    expect(second.hash).not.toBe(first.hash)

    const { delta } = diffHostSlice(sliceKeys(first), second)
    const made = applyHostSliceDelta(first, JSON.parse(JSON.stringify(delta)))
    expect(made).not.toHaveProperty('refused')
    if (!('slice' in made)) return
    expect(made.slice.hash).toBe(second.hash)
    expect(JSON.stringify(made.slice)).toBe(JSON.stringify(second))
  })

  it('covers every list of the copy: a list the build adds is one the delta carries', async () => {
    const { task } = await addTask({ title: 'Solo', project: 'Mobile' })
    await createSessionRecord(randomUUID(), task.id, task.project, WALNUT_HOME)
    const slice = await buildHostSlice('__local__')
    const lists = Object.entries(slice).filter(([, v]) => Array.isArray(v)).map(([k]) => k)
    expect(lists.sort()).toEqual([...SLICE_LISTS].sort())
    expect(Object.keys(slice)).toEqual(['v', 'home', 'host', 'sessions', 'tasks', 'requests', 'boards', 'boardOf', 'hash', 'asOf'])
  })
})
