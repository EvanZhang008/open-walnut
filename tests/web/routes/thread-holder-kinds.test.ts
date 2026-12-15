/**
 * GET /api/v1/threads/:id/holder answers 404 task_gone ONLY for a holder whose task row is gone
 * (src/web/routes/thread-holder-v1.ts holderOf: listTasksByIds over the whole task store). A wrong
 * task_gone turns a working link into plain text, so every kind of node that can hold Threads is
 * asked here, on a real task store and real Threads files (made-up garden tasks): a plain task, a
 * completed one, Main, a project's lead (VP), a test run's task and a subtask; then a deleted one.
 * Kept off the board (a test run's, an org node's) or done is not gone: each answers 200.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-holder-kinds'))

const { WALNUT_HOME } = await import('../../../src/constants.js')
const tm = await import('../../../src/core/task-manager.js')
const { closeDb } = await import('../../../src/core/task-db.js')
const { withTestRun, isTestRunTask } = await import('../../../src/core/test-run.js')
const store = await import('../../../src/core/org/threads-store.js')
const { threadHolderV1Router } = await import('../../../src/web/routes/thread-holder-v1.js')
const { _forgetThreadHoldersForTesting } = await import('../../../src/core/org/thread-holder-find.js')
const app = express().use('/api/v1', threadHolderV1Router)

const AT = '2026-12-01T08:00:00.000Z'
const holders = new Map<string, { task: string; thread: string }>()

async function holding(kind: string, make: () => Promise<{ task: { id: string } }>): Promise<void> {
  const { task } = await make()
  const r = await store.fileThreadMessage(task.id, { text: `A question for the ${kind}`, via: 'chat', at: AT })
  holders.set(kind, { task: task.id, thread: r.thread.id })
}

beforeAll(async () => {
  closeDb()
  tm._resetForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await holding('plain task', () => tm.addTask({ title: 'Turn the compost', project: 'Garden' }))
  await holding('completed task', async () => {
    const { task } = await tm.addTask({ title: 'Plant the garlic', project: 'Garden' })
    return tm.completeTask(task.id)
  })
  await holding('main', () => tm.addTask({ title: 'Main', org_role: 'main' }))
  await holding('lead', () => tm.addTask({ title: 'VP of Garden', project: 'Garden', org_role: 'lead' }))
  await holding('test run task', () => withTestRun('holder-kinds', () => tm.addTask({ title: 'Probe the beds', project: 'Garden' })))
  await holding('subtask', async () => tm.addTask({ title: 'Sift the compost', project: 'Garden', parent_task_id: holders.get('plain task')!.task }))
  await holding('deleted task', () => tm.addTask({ title: 'Old trellis', project: 'Garden' }))
  await tm.deleteTask(holders.get('deleted task')!.task)
  expect(isTestRunTask(await tm.getTask(holders.get('test run task')!.task))).toBe(true)
}, 60_000)

afterAll(async () => {
  closeDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('who counts as gone', () => {
  it.each(['plain task', 'completed task', 'main', 'lead', 'test run task', 'subtask'])('a thread held by a %s answers 200 with its task', async (kind) => {
    _forgetThreadHoldersForTesting()
    const h = holders.get(kind)!
    const res = await request(app).get(`/api/v1/threads/${h.thread}/holder`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.task_id).toBe(h.task)
  })

  it('a thread whose task was deleted, and only that, answers 404 task_gone', async () => {
    const h = holders.get('deleted task')!
    const res = await request(app).get(`/api/v1/threads/${h.thread}/holder`)
    expect(res.status, JSON.stringify(res.body)).toBe(404)
    expect(res.body.error.code).toBe('task_gone')
  })
})
