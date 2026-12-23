/**
 * Whether a task leads others is derived, never passed by hand (org/leads-others.ts), and every path that
 * builds or compares the charter reads it from the same data (2026-12-11 review of the charter split: the
 * spawn decided it once from a child read, the notice always built the worker's charter, so a worker
 * that gained its first subtask, a task made a Director or a Pure leader never heard the charter's
 * leader bullets). Real store, invented garden data.
 *
 * - the spawn (composeSessionContext): a task with an open subtask, Director yes and a Pure leader read
 *   the whole charter; a plain worker and one whose only subtask is complete read the worker's part;
 * - the notice (instructionNoticeForSession through the queue): a worker that gains a subtask is told
 *   the leader bullets once, and not again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-charter-leader-notice'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask, updateTask } from '../../../src/core/task-manager.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { buildSessionContext, composeSessionContext } from '../../../src/core/sessions/session-context.js'
import { enqueueMessage, markProcessing, removeProcessed, resetCache } from '../../../src/core/session-message-queue.js'
import { TEAM_CHARTER, TEAM_CHARTER_PURE_LEADER, TEAM_CHARTER_WORKER } from '../../../src/core/team-charter.js'
import { setPureLeaderSwitch } from '../../../src/core/org/pure-leader-switch.js'
import type { Config } from '../../../src/core/types.js'

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  setPureLeaderSwitch(false)
})

/** A bullet only a task that leads others reads. */
const CO_CEO = TEAM_CHARTER.split('\n').find((l) => l.startsWith('- The user and Main run the organization together'))!
const charterAtSpawn = async (taskId: string) => (await composeSessionContext(taskId)).composed.blocks
  .filter((b) => b.id === 'how-we-work').map((b) => b.text).join('')

describe('the charter a task reads follows whether it leads others', () => {
  it('at spawn: derived from its subtasks, its Director choice and Pure leader', async () => {
    const { task: worker } = await addTask({ title: 'Weed the beds', project: 'Garden' })
    const { task: parent } = await addTask({ title: 'Replant the orchard', project: 'Garden' })
    await addTask({ title: 'Dig the holes', project: 'Garden', parent_task_id: parent.id })
    const { task: doneParent } = await addTask({ title: 'Prune the hedge', project: 'Garden' })
    const { task: doneChild } = await addTask({ title: 'Sharpen the shears', project: 'Garden', parent_task_id: doneParent.id })
    await updateTask(doneChild.id, { phase: 'COMPLETE' })
    const { task: director } = await addTask({ title: 'Plan the seasons', project: 'Garden', director: 'yes' })
    const { task: pure } = await addTask({ title: 'Run the greenhouse', project: 'Garden' })
    await updateTask(pure.id, { pure_leader: true })
    await updateConfig({ experimental: { pure_leader: true } } as Partial<Config>)

    expect(await charterAtSpawn(worker.id), 'a plain worker').toBe(TEAM_CHARTER_WORKER)
    expect(await charterAtSpawn(doneParent.id), 'only a complete subtask').toBe(TEAM_CHARTER_WORKER)
    expect(await charterAtSpawn(parent.id), 'an open subtask').toBe(TEAM_CHARTER)
    expect(await charterAtSpawn(director.id), 'Director yes').toBe(TEAM_CHARTER)
    expect(await charterAtSpawn(pure.id), 'a Pure leader').toBe(TEAM_CHARTER_PURE_LEADER)
  })

  it('a running worker that gains a subtask is told the leader bullets once, and not again', async () => {
    const { task } = await addTask({ title: 'Weed the beds', project: 'Garden' })
    const sid = randomUUID()
    await createSessionRecord(sid, task.id, task.project, WALNUT_HOME)
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: (await buildSessionContext(task.id)).systemPrompt })
    const deliver = async (text: string) => {
      await enqueueMessage(sid, text)
      const batch = await markProcessing(sid)
      await removeProcessed(sid, batch.map((row) => row.id))
      return batch.map((row) => row.message).join('\n')
    }
    expect(await deliver('How are the beds?'), 'a worker as spawned is told nothing').not.toContain(CO_CEO)

    await addTask({ title: 'Haul the compost', project: 'Garden', parent_task_id: task.id })
    const told = await deliver('Start on the compost too')
    expect(told.split(CO_CEO).length - 1, 'told once').toBe(1)
    expect(await deliver('And the paths?'), 'not again').not.toContain(CO_CEO)
  })
})
