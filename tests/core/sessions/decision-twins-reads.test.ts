/**
 * An answer of his reads little: the pointers to the cards around are looked for in one pass, and a task's Threads are read
 * for them only when one waits there (src/core/sessions/decision-twins.ts). The store and the threads are counted stand-ins.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ tasks: [] as Array<Record<string, unknown>>, holders: [] as string[], reads: [] as string[], ends: [] as string[], reports: 0 }))
vi.mock('../../../src/core/org/reads-nothing.js', async (orig) => ({ ...(await orig() as object), eachMessageRead: () => true }))
vi.mock('../../../src/core/org/reply-card-switch.js', async (orig) => ({ ...(await orig() as object), replyTagNow: () => true }))
vi.mock('../../../src/core/ask-repeat.js', async (orig) => ({ ...(await orig() as object), asksOnceOn: async () => true }))
vi.mock('../../../src/core/task-manager.js', async (orig) => ({ ...(await orig() as object), taskStoreSnapshot: async () => h.tasks, getStoreProjects: async () => ({}) }))
vi.mock('../../../src/core/org/threads-store.js', async (orig) => ({
  ...(await orig() as object),
  threadTaskIds: async () => h.holders,
  readThreads: async (id: string) => { h.reads.push(id); return { version: 1, taskId: id, threads: [] } },
  endAnsweredThere: async (id: string) => { h.ends.push(id); return [] },
}))
vi.mock('../../../src/core/sessions/report-set.js', async (orig) => ({ ...(await orig() as object), changeReportAsk: async () => { h.reports += 1; return false }, movePointer: async () => true }))

import { answersMovedOn } from '../../../src/core/sessions/decision-twins.js'

const task = (id: string, parent?: string, more: object = {}) => ({ id, title: id, project: 'Garden', source: 'local', status: 'in_progress', phase: 'IN_PROGRESS', ...(parent ? { parent_task_id: parent } : {}), ...more })
const answered = () => answersMovedOn('gate', { given: [{ thread: 'th-1', title: 'A lock', said: { ask: 'Which lock?', options: ['Brass', 'Chain'], decision: 'ask-lock01', certain: true, pick: 'Brass', chose: 'Brass', at: '2026-12-27T08:00:00.000Z' } }], back: [] })

describe('what an answer of his reads', () => {
  beforeEach(() => {
    h.tasks = [task('shed'), task('gate', 'shed'), task('hinge', 'gate'), task('path', 'shed')]
    h.holders = ['shed', 'gate']
    h.reads.length = 0; h.ends.length = 0; h.reports = 0
  })
  it('nobody waits: no Threads are read for the pointers or the reports, and only a task that holds cards is asked for one', async () => {
    await answered()
    expect(h).toMatchObject({ reads: [], ends: ['shed'], reports: 0 })
  })
  it('a task that left its decision to a card of the task above has that one\'s Threads read, and no other', async () => {
    h.tasks.push(task('latch', 'shed', { status_report: { state: 'needs', ask: 'Which lock?', at: '2026-12-27T07:00:00.000Z', decision_owner: { taskId: 'shed', thread: 'th-9', askKey: 'which lock' } } }))
    await answered()
    expect(h.reads).toEqual(['shed'])
  })
})
