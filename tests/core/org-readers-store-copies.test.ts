/**
 * The org's readers read the task store's own rows and copy none of them.
 *
 * 2026-12-15 on the Mac (about 9,000 tasks): after the send, search and team snapshot readers
 * moved to read-only views, each memory sample still named orgTasks itself, the boot and turn
 * start sweep (orgTasks<sweepOrgStarts), a lead's team note (pendingTeamNote<tellLead), the turn
 * end's handed asks (handedAsksOf<askStatus) and the thread audit's soon read
 * (runThreadAuditSoon), 32 calls a sample each, every one a copy of every task.
 *
 * Real: the task store in a temp dir, the org's own readers on made-up tasks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-org-readers-copies'))

import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, updateTask, _resetForTesting, _storeStatsForTesting } from '../../src/core/task-manager.js'
import { closeDb } from '../../src/core/task-db.js'
import { closeDb as closeSessionDb } from '../../src/core/session-db.js'
import { _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { ensureProjectLead, orgTasks, orgTaskView } from '../../src/core/org/org-store.js'
import { sweepOrgStarts } from '../../src/core/org/org-autostart.js'
import { pendingTeamNote, _resetTeamNoteClaimsForTesting } from '../../src/core/org/team-note.js'
import { handedAsksOf } from '../../src/core/handed-asks.js'
import { TEST_RUN_OWNER } from '../../src/core/test-run.js'

/** Made-up board size: big enough that a whole copy stands out from the rows a reader keeps. */
const TASKS = 40

beforeEach(async () => {
  closeDb(); closeSessionDb(); _resetSessionTrackerForTesting(); _resetForTesting(); _resetTeamNoteClaimsForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(async () => {
  closeDb(); closeSessionDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

async function seed(): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < TASKS; i++) ids.push((await addTask({ title: `Marina step ${i}`, project: 'Marina' })).task.id)
  return ids
}

const copied = () => _storeStatsForTesting().copiedRows

describe('orgTasks', () => {
  it('hands out the store\'s own rows, read only, one list until the board changes', async () => {
    const [first] = await seed()
    const { task: probe } = await addTask({ title: 'Marina probe', project: 'Marina', plugin_only: TEST_RUN_OWNER })
    await orgTasks()
    const before = copied()
    const a = await orgTasks()
    expect(copied() - before, 'task rows copied by orgTasks').toBe(0)
    expect(a.length).toBe(TASKS)
    expect(a.some((t) => t.id === probe.id), 'a test run\'s task stays out').toBe(false)
    expect(await orgTasks()).toBe(a)
    expect(await orgTaskView()).toBe(a)
    expect(Object.isFrozen(a)).toBe(true)
    // A row is the store's own: changing it throws, so no reader can edit the cache by accident.
    const row = a.find((t) => t.id === first)!
    expect(() => { (row as { title: string }).title = 'edited' }).toThrow(TypeError)
    await updateTask(first, { title: 'Marina step 0, again' })
    const b = await orgTasks()
    expect(b).not.toBe(a)
    expect(b.find((t) => t.id === first)?.title).toBe('Marina step 0, again')
  })
})

describe('the org readers the memory sample named', () => {
  it('the start sweep copies no task rows', async () => {
    await seed()
    // No node yet: the sweep reads the board and queues nothing. The test setup turns the sweep
    // off (runtime-dir-isolation.ts); on here, with no node for it to start.
    const autostart = process.env.WALNUT_ORG_AUTOSTART
    process.env.WALNUT_ORG_AUTOSTART = '1'
    let before = 0
    try {
      await sweepOrgStarts('boot')
      before = copied()
      expect(await sweepOrgStarts('boot')).toEqual([])
    } finally {
      if (autostart === undefined) delete process.env.WALNUT_ORG_AUTOSTART
      else process.env.WALNUT_ORG_AUTOSTART = autostart
    }
    expect(copied() - before, 'task rows copied by the start sweep').toBe(0)
  })

  it('a lead\'s team note copies no task rows', async () => {
    await seed()
    const lead = await ensureProjectLead('Marina')
    const sid = 'feed0001-1111-2222-3333-444444444444'
    // The first look records the team (its state write reads the board too).
    await pendingTeamNote(lead, sid)
    _resetTeamNoteClaimsForTesting()
    const before = copied()
    await pendingTeamNote(lead, sid)
    expect(copied() - before, 'task rows copied by a team note').toBe(0)
  })

  it('the turn end\'s handed asks copy no task rows', async () => {
    const ids = await seed()
    await handedAsksOf(ids[0])
    const before = copied()
    expect(await handedAsksOf(ids[0])).toEqual([])
    expect(copied() - before, 'task rows copied by the handed asks').toBe(0)
  })
})
