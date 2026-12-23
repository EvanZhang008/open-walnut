/** The leader answers a host about the sessions of its own machine only (src/core/sessions/leader-prompt-door.ts). */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const row = vi.hoisted(() => ({ value: null as null | { host?: string; taskId: string } }))
vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async () => row.value }))
vi.mock('../../../src/core/task-manager.js', () => ({ listTasksByIds: async () => [{ id: 'task-1', phase: 'IN_PROGRESS' }] }))
vi.mock('../../../src/core/session-channel/revoked-hosts.js', () => ({ oneDaemonNow: (a: string, b: string) => a === b || (a === 'box' && b === 'box-net') }))
vi.mock('../../../src/core/sessions/leader-prompt.js', () => ({ NO_PROMPT_MOVE: { fresh: null, debtBytes: 0, otherRole: false }, answerLeaderPrompt: async () => ({ fresh: 'p', debtBytes: 1, otherRole: true, open: true }) }))

import { answerHostPromptAsk } from '../../../src/core/sessions/leader-prompt-door.js'

const ask = (hostKey: string) => answerHostPromptAsk(hostKey, { sessionId: 'sid-1', prompt: 'stored' })

describe('a host asks for the prompt of a session', () => {
  beforeEach(() => { row.value = { host: 'box-net', taskId: 'task-1' } })

  it('is answered under either name of its machine, and refused for another machine\'s or the leader\'s own', async () => {
    expect((await ask('box-net')).status).toBe(200)
    expect((await ask('box')).status).toBe(200)
    expect((await ask('elsewhere')).status).toBe(403)
    row.value = { taskId: 'task-1' }
    expect((await ask('box')).status).toBe(403)
  })

  it('a session the leader has no row of is not judged, and an ask with no prompt is refused', async () => {
    row.value = null
    expect(await ask('box')).toEqual({ status: 200, json: { fresh: null, debtBytes: 0, otherRole: false } })
    expect((await answerHostPromptAsk('box', { sessionId: 'sid-1' })).status).toBe(400)
  })
})
