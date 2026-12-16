/**
 * The request watch's org-follow steps (sessions/org-follow.ts orgFollowerCanHear and noteOrgEdge,
 * from session-hooks/builtins.ts session-request-watch) read the task store's frozen rows: a phase
 * edge of a task that reports to a VP or Main copies no task.
 *
 * 2026-12-16 18:34:35Z, the Mac: `session-hooks<task:phase-changed +211MB 387ms
 * [session-request-watch+211]`; each of those two steps called listTasks, which copies every task
 * of the store (9,106 there) once per call.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-org-follow-store-copies'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask, getTask, updateTaskRaw, _storeStatsForTesting } from '../../../src/core/task-manager.js'
import { noteOrgEdge, orgFollowerCanHear } from '../../../src/core/sessions/org-follow.js'

let top = ''

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const vp = (await addTask({ title: 'Orchard VP', project: 'Orchard' })).task.id
  await updateTaskRaw(vp, { org_role: 'lead' }, { source: 'test' })
  for (let i = 0; i < 30; i++) await addTask({ title: `Prune row ${i}`, project: 'Orchard' })
  top = (await addTask({ title: 'Graft the pears', project: 'Orchard' })).task.id
})
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('org follow on a phase edge', () => {
  it('copies no task of the store, however many edges', async () => {
    const task = await getTask(top)
    const before = _storeStatsForTesting().copiedRows
    for (let i = 0; i < 10; i++) {
      // The VP has no session: neither step reaches a notice, both read the store.
      expect(await orgFollowerCanHear(task)).toBe(false)
      expect(await noteOrgEdge(task, { kind: 'completed', sessionId: 'sess-graft' })).toBe(false)
    }
    expect(_storeStatsForTesting().copiedRows - before).toBe(0)
  })
})
