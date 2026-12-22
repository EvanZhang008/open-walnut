/**
 * Two lookups every person's send into a lead or the main agent makes before its row is stored read
 * the task store's own rows, copy none of the board, and hand their caller what is its own:
 *  - retiredLead (org/retired-lead.ts): a lead that handed its project over, and the lead that took
 *    it; its successor is a copy, so a caller may edit it and the store's row stays as it is.
 *  - the Brief hint (hints/hint-send.ts briefFor): still said, on the store's frozen rows.
 *
 * 2026-12-21: each copied every task of the board (listTasks) on every such send; on a board of a
 * real user's size that was 8,930 copies a send. tests/core/hot-paths-no-store-copy.test.ts holds
 * their bodies to no whole-store copy; this file holds what they answer.
 *
 * Real: the task store and the session store in a temp home, made-up tasks.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-send-readers-no-copy'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { addTask, addTasksBulk, taskStoreSnapshot, updateTaskRaw, _storeStatsForTesting } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import { retiredLead } from '../../../src/core/org/retired-lead.js'
import { prepareHintedSend } from '../../../src/core/hints/hint-send.js'

/** Made-up board size: big enough that a whole copy stands out from the one row a lookup keeps. */
const TASKS = 200
const LEAD_SID = '7c3e9f4a-5d6b-4c8a-9e0f-1a2b3c4d5e71'

const copied = (): number => _storeStatsForTesting().copiedRows
const ids = {} as { oldLead: string; newLead: string; lead: string; worker: string }

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, 'org:\n  enabled: true\n')
  await addTasksBulk(Array.from({ length: TASKS }, (_, i) => ({ title: `Board task ${i}`, project: `p${i % 5}`, source: 'local' })) as never)
  // Pond was put under the Garden lead (org_leads): its own lead handed it over.
  ids.oldLead = (await addTask({ title: 'Pond lead', project: 'Pond', source: 'local', org_role: 'lead' } as never)).task.id
  ids.newLead = (await addTask({ title: 'Garden lead', project: 'Garden', source: 'local', org_role: 'lead' } as never)).task.id
  await updateTaskRaw(ids.newLead, { org_leads: ['Pond'] } as never, { emitEvent: false, source: 'test' })
  ids.lead = (await addTask({ title: 'Orchard lead', project: 'Orchard', source: 'local', org_role: 'lead' } as never)).task.id
  ids.worker = (await addTask({ title: 'Prune the pears', project: 'Orchard', parent_task_id: ids.lead })).task.id
  await updateTaskRaw(ids.lead, { brief: { text: `## Working\n- <task-ref id="${ids.worker}"/> prunes the pears`, at: new Date(Date.now() - 60 * 60_000).toISOString() } } as never, { emitEvent: false, source: 'test' })
  await createSessionRecord(LEAD_SID, ids.lead, 'Orchard', WALNUT_HOME)
}, 60_000)

afterAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('retiredLead', () => {
  it('finds the lead that took the project over, copying no task of the board', async () => {
    await taskStoreSnapshot()
    const before = copied()
    const retired = await retiredLead(ids.oldLead)
    expect(copied() - before, 'task rows copied').toBe(0)
    expect(retired?.lead.id).toBe(ids.oldLead)
    expect(retired?.successor.id).toBe(ids.newLead)
    expect(await retiredLead(ids.newLead), 'the lead that took it over is no retired lead').toBeUndefined()
  })

  it('hands its caller a successor of its own: an edit of it reaches no row of the store', async () => {
    const retired = await retiredLead(ids.oldLead)
    const row = (await taskStoreSnapshot()).find((t) => t.id === ids.newLead)!
    expect(Object.isFrozen(row), 'the store\'s row is frozen (the case this guards)').toBe(true)
    expect(() => { retired!.successor.title = 'Renamed by its caller' }).not.toThrow()
    expect(row.title).toBe('Garden lead')
    expect((await taskStoreSnapshot()).find((t) => t.id === ids.newLead)!.title).toBe('Garden lead')
  })
})

describe('the Brief hint of a send into a lead', () => {
  it('is said on the store\'s frozen rows, copying no task of the board', async () => {
    await taskStoreSnapshot()
    const before = copied()
    const prepared = await prepareHintedSend(LEAD_SID, await getSessionByClaudeId(LEAD_SID), 'How are the pears?', { sentBy: 'person' })
    expect(copied() - before, 'task rows copied by the send\'s hints').toBe(0)
    // The words of a Brief that is there (brief-hint.ts briefHintText), not those of none yet (which reads no board).
    expect(prepared.enqueueText).toMatch(/your Brief (is behind|was written)/)
  })
})
