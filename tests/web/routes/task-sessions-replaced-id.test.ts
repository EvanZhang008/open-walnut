/**
 * GET /api/v1/tasks/:id/sessions: a session whose engine gave it another id (an ACP thread started anew) is one row, and
 * the switch that left it names that row. Named by the old id, the chat found no session for the stretch and could not
 * say how many turns it held.
 */
import { describe, expect, it } from 'vitest'
import { taskSessionsAnswer } from '../../../src/web/routes/engine-switch-v1.js'
import { taskStages } from '../../../web/src/components/sessions/task-stages.js'
import type { SessionRecord } from '../../../src/core/types.js'

const at = (m: number) => new Date(Date.UTC(2027, 0, 1, 10, m)).toISOString()
const rec = (r: Partial<SessionRecord>) => ({ taskId: 'garden-1', process_status: 'stopped', ...r }) as SessionRecord

describe('the sessions of a task, one of them under a new id', () => {
  it('names the session by its newest id wherever a switch names it', async () => {
    const rows = [
      rec({ claudeSessionId: 'old-thread', engine: 'codex', startedAt: at(1), archived: true, archive_reason: 'acp_identity_replaced:mid-thread' }),
      rec({ claudeSessionId: 'mid-thread', engine: 'codex', startedAt: at(1), archived: true, archive_reason: 'acp_identity_replaced:new-thread' }),
      rec({ claudeSessionId: 'new-thread', engine: 'codex', startedAt: at(2), messageCount: 3, supersededBy: 'claude-1' }),
      rec({ claudeSessionId: 'claude-1', engine: 'claude', startedAt: at(9), engineSwitch: {
        fromSessionId: 'old-thread', fromEngine: 'codex', at: at(9), carriedTurns: 2, trimmedTurns: 0, carriedAs: 'transcript', fromTurns: 2,
      } as SessionRecord['engineSwitch'] }),
    ]
    const answer = await taskSessionsAnswer({ id: 'garden-1', session_id: 'claude-1' } as never, async () => rows)
    const sessions = answer.sessions as Array<{ session_id: string; switched_from?: { session_id: string } }>
    expect(sessions.map((s) => s.session_id)).toEqual(['new-thread', 'claude-1'])
    expect(sessions[1].switched_from?.session_id).toBe('new-thread')
    expect(taskStages(sessions as never).map((s) => s.turns)).toEqual([2, null])
  })
})
