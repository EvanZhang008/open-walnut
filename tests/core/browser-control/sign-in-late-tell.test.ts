/**
 * The person's answer on a sign-in that no call of the agent's read is told to the task's session
 * (src/core/browser-control/sign-in-late.ts `tellTask`): a Walnut notification queued for the
 * session that asked, which ends a wait it parked on and wakes it. 2026-12-05: the person's yes,
 * an hour after the agent gave up waiting, reached nobody.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-sign-in-late-tell'))

const io = vi.hoisted(() => ({
  target: { sessionId: 's-asker-1', taskId: 't-asker-1' } as { sessionId: string; taskId?: string } | null,
  sent: [] as Array<{ sessionId: string; text: string; opts: Record<string, unknown> }>,
  fail: false,
}))
vi.mock('../../../src/core/approvals/tell-asker.js', () => ({ targetSession: async () => io.target }))
vi.mock('../../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: async (sessionId: string, text: string, opts: Record<string, unknown>) => {
    if (io.fail) throw new Error('the queue is away')
    io.sent.push({ sessionId, text, opts })
  },
}))

import { SIGN_IN_OUTCOME, readyNote, taskSession, tellTask } from '../../../src/core/browser-control/sign-in-late.js'
import { noticeWakes } from '../../../src/core/sessions/wake-policy.js'

const requester = { host: 'this computer', local: true, taskId: 't-asker-1', sessionId: 's-asker-1' }

beforeEach(() => { io.target = { sessionId: 's-asker-1', taskId: 't-asker-1' }; io.sent = []; io.fail = false })

describe('the person\'s answer is told to the task', () => {
  it('as a Walnut notification to the session that asked, which ends its wait', async () => {
    const body = readyNote({ site: 'accounts.example.test' })
    expect(await tellTask(requester, 'ready', body, 'the person is ready for the passkey step (accounts.example.test)')).toBe(true)
    expect(io.sent).toHaveLength(1)
    const [m] = io.sent
    expect(m.sessionId).toBe('s-asker-1')
    expect(m.opts).toEqual({ source: 'walnut-notify', taskId: 't-asker-1', endsWait: true })
    expect(m.text).toMatch(/^<walnut-message kind="notification"/)
    expect(m.text).toMatch(/from="Walnut: browser"/)
    // An outcome that starts a turn (wake-policy.ts): never one that only rides the next message.
    expect(m.text).toMatch(/outcome="sign_in_ready"/)
    for (const o of Object.values(SIGN_IN_OUTCOME)) expect(noticeWakes(o), o).toBe(true)
    expect(m.text).toContain('Do the step that asks for the passkey again now')
    expect(m.text).toContain('accounts.example.test')
  })

  it('a task with no open session is not told, and says so', async () => {
    io.target = null
    expect(await taskSession(requester)).toBeNull()
    expect(await tellTask(requester, 'done', 'x', 'y')).toBe(false)
    expect(io.sent).toEqual([])
  })

  it('a queue in trouble is no throw: the caller reads false', async () => {
    io.fail = true
    expect(await tellTask(requester, 'stopped', 'x', 'y')).toBe(false)
  })
})
