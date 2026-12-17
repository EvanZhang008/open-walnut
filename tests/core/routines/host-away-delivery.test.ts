/**
 * A notice about a host that is out of reach never goes to a session on that host
 * (src/core/routines/trigger-health.ts tellTriggerTeam, `awayHost`).
 *
 * 2026-12-17: the owner of the stalled TestFlight trigger had its only session on the same offline
 * laptop. Delivered there, the notice would wait for the laptop like the trigger did; the task above
 * the owner (its lead) has to hear it instead.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const sessionsByTask = new Map<string, Array<Record<string, unknown>>>()
const delivered: Array<{ sid: string; taskId: string }> = []

vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionsForTask: async (taskId: string) => sessionsByTask.get(taskId) ?? [],
}))
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({
  deliverToSession: async (target: { claudeSessionId: string }, opts: { taskId: string }) => { delivered.push({ sid: target.claudeSessionId, taskId: opts.taskId }) },
}))
vi.mock('../../../src/core/sessions/event-rows.js', () => ({
  wakeKey: (...parts: unknown[]) => parts.join(':'),
  wakeRowId: async (sid: string, key: string) => `qm-${sid}-${key.length}`,
}))
const owner = { id: 't-keeper', title: 'Release Automation', phase: 'WAITING', status: 'in_progress', parent_task_id: 't-vp' }
const lead = { id: 't-vp', title: 'Walnut VP', phase: 'IN_PROGRESS', status: 'in_progress', org_role: 'vp' }
vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => [owner, lead].find((t) => t.id === id) ?? null,
  listTasks: async () => [owner, lead],
}))
vi.mock('../../../src/core/sessions/status-push.js', () => ({
  followContext: async () => ({ byId: new Map(), vpOf: () => undefined, main: undefined }),
  statusFollowersOf: (t: { id: string }) => (t.id === 't-keeper' ? [lead] : []),
}))

const { tellTriggerTeam } = await import('../../../src/core/routines/trigger-health.js')

const session = (sid: string, host: string, status = 'stopped') => ({ claudeSessionId: sid, host, process_status: status, lastActiveAt: '2026-12-14T00:00:00Z' })

beforeEach(() => {
  sessionsByTask.clear()
  delivered.length = 0
})

describe('tellTriggerTeam with awayHost', () => {
  it('the owner whose only session is on the away host is passed over: its lead hears it', async () => {
    sessionsByTask.set('t-keeper', [session('s-keeper', 'laptop-b')])
    sessionsByTask.set('t-vp', [session('s-vp', '__local__', 'idle')])
    const out = await tellTriggerTeam({ taskId: 't-keeper', jobId: 'trg-tf-1', awayHost: 'laptop-b', reach: 'team', text: (a) => a.kind })
    expect(out).toMatchObject({ to: 'lead', taskId: 't-vp', sessionId: 's-vp' })
    expect(delivered).toEqual([{ sid: 's-vp', taskId: 't-vp' }])
  })

  it('an owner with a session on another host is told there', async () => {
    sessionsByTask.set('t-keeper', [session('s-keeper', 'laptop-b', 'idle'), session('s-keeper-2', 'devbox')])
    const out = await tellTriggerTeam({ taskId: 't-keeper', jobId: 'trg-tf-1', awayHost: 'laptop-b', reach: 'team', text: (a) => a.kind })
    expect(out).toMatchObject({ to: 'owner', sessionId: 's-keeper-2' })
  })

  it('a session with no host is this machine\'s, never the away host\'s', async () => {
    sessionsByTask.set('t-keeper', [{ claudeSessionId: 's-here', process_status: 'idle', lastActiveAt: '2026-12-14T00:00:00Z' }])
    const out = await tellTriggerTeam({ taskId: 't-keeper', jobId: 'trg-tf-1', awayHost: 'laptop-b', reach: 'team', text: (a) => a.kind })
    expect(out).toMatchObject({ to: 'owner', sessionId: 's-here' })
  })

  it('a lead whose only live session is on the away host is passed over too', async () => {
    sessionsByTask.set('t-keeper', [session('s-keeper', 'laptop-b')])
    sessionsByTask.set('t-vp', [session('s-vp', 'laptop-b', 'idle')])
    const out = await tellTriggerTeam({ taskId: 't-keeper', jobId: 'trg-tf-1', awayHost: 'laptop-b', reach: 'team', text: (a) => a.kind })
    expect(out).toEqual({ to: null })
    expect(delivered).toEqual([])
  })

  it('without awayHost, the session on that host is still picked (the other notices are unchanged)', async () => {
    sessionsByTask.set('t-keeper', [session('s-keeper', 'laptop-b')])
    const out = await tellTriggerTeam({ taskId: 't-keeper', jobId: 'trg-tf-1', reach: 'team', text: (a) => a.kind })
    expect(out).toMatchObject({ to: 'owner', sessionId: 's-keeper' })
  })
})
