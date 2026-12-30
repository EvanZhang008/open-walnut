/** A start that waits for its pod, asked by a caller with no task of its own (a script, an outside program). */
import { describe, expect, it, vi } from 'vitest'

const w = vi.hoisted(() => ({ task: { id: 't1', title: 't1', phase: 'TODO' } as Record<string, unknown> }))
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<object>()),
  getTask: async () => w.task,
  updateTaskRaw: async (_id: string, edit: (t: unknown) => object | null) => { const p = edit(w.task); if (p) Object.assign(w.task, p); return { changed: !!p, task: w.task } },
}))
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({ ...(await orig<object>()), getSessionByClaudeId: async () => null }))
const { queueStart } = await import('../../../src/core/sessions/start-queue.js')

const ask = { taskIdPrefix: 't1', source: 'quick-start', callerSid: 'external', message: 'go' } as never

describe('a start whose caller has no task', () => {
  it('waits for the pod already on its way, as a caller nobody vouched for', async () => {
    await queueStart(ask, 't1', { host: 'pod-t1', reason: 'its pod is opening', wait: 'pod' })
    expect(w.task.start_queue).toMatchObject({ wait_for_pod: true, caller_unproven: true, caller_sid: '' })
  })
  it('does not take a place in the line of a full host', async () => {
    await expect(queueStart(ask, 't1', { host: 'dev', reason: 'full', wait: 'slot' })).rejects.toThrow(/asking task/)
  })
})
