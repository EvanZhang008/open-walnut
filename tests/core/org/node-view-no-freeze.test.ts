/**
 * With the task store's rows not frozen (WALNUT_STORE_FREEZE=0) a row can change in place, so a
 * kept view could not tell a changed task from the same one: the shared view keeps nothing then,
 * and every read computes (src/core/org/node-view.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.hoisted(() => { process.env.WALNUT_STORE_FREEZE = '0' })
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-node-view-no-freeze'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { STORE_FREEZE_ENABLED } from '../../../src/core/task-cache-rows.js'
import { addTasksBulk } from '../../../src/core/task-manager.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { nodeThreadsView, nodeViewStats } from '../../../src/core/org/node-view.js'

const AT = new Date(Date.now() - 86_400_000).toISOString()

beforeAll(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await addTasksBulk([
    { id: 'vp-grove', title: 'Grove VP', org_role: 'lead', project: 'Grove', phase: 'IN_PROGRESS', status: 'todo', created_at: AT },
    { id: 'grove-a', title: 'Prune the pear trees', project: 'Grove', parent_task_id: 'vp-grove', phase: 'IN_PROGRESS', status: 'todo', created_at: AT, user_status: { state: 'needs', source: 'session', ask: 'Prune the pears this week?', at: AT } },
  ] as never)
  await writeThreadsFor('vp-grove', (cur) => ({ file: { ...cur, threads: [{ id: 'th-prune', title: 'Pear pruning', state: 'needs', ask: 'Prune the pears this week?', tasks: ['grove-a'], askOwner: { task: 'grove-a', ask: 'Prune the pears this week?', at: AT, by: 'task:vp-grove' }, messages: [{ id: 'tm-prune', at: AT, text: 'Prune the pears?', via: 'chat' }], createdAt: AT, updatedAt: AT }] as never }, out: null }))
})
afterAll(async () => {
  delete process.env.WALNUT_STORE_FREEZE
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('rows not frozen: nothing kept', () => {
  it('every read computes the view', async () => {
    expect(STORE_FREEZE_ENABLED).toBe(false)
    const c0 = nodeViewStats().computed
    const first = await nodeThreadsView('vp-grove')
    expect(first.threads[0]?.askedIn?.task).toBe('grove-a')
    await nodeThreadsView('vp-grove')
    await nodeThreadsView('vp-grove')
    expect(nodeViewStats().computed - c0).toBe(3)
    expect(nodeViewStats().hits).toBe(0)
  })
})
