/**
 * A slow send's log line names which part of the hint target held it (web/routes/session-chat.ts
 * "session:send steps"). 2026-12-05: live sends spent 20 to 87 ms in one step called hints.target
 * while the same work took 2 ms on a copy of the data, so the line has to say which read it was.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/core/task-manager.js', () => ({
  listTasksByIds: async (ids: string[]) => ids.map((id) => ({ id, title: 'T', phase: 'IN_PROGRESS', status: 'in_progress', project: 'P' })),
  listTasks: async () => [],
}))
vi.mock('../../../src/core/org/reflection/team-guidance-hint.js', () => ({ teamGuidanceFor: async () => null }))

import { prepareHintedSend } from '../../../src/core/hints/hint-send.js'
import type { StepClock } from '../../../src/lib/step-clock.js'

describe('the send step clock inside the hints', () => {
  it('marks each read of the hint target in order, then the commit thread step', async () => {
    const marks: string[] = []
    const clock: StepClock = { mark: (n) => { marks.push(n) }, slow: () => undefined }
    const prepared = await prepareHintedSend('s1', { claudeSessionId: 's1', taskId: 't1' } as never, 'hello', {
      config: { session: {} } as never, sentBy: 'agent', clock,
    })
    expect(marks).toEqual(['hints.config', 'hints.task', 'hints.away', 'hints.focus', 'hints.brief', 'hints.tidy', 'hints.held', 'hints.guidance', 'hints.orgRules', 'hints.thread', 'hints.userAsk'])
    marks.length = 0
    await prepared.commit().catch(() => {})
    expect(marks[0]).toBe('commit.thread')
  })
})
