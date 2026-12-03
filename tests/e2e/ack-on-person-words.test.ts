/**
 * The user's words are never read as a notification (2026-12-03, a lead's chat): a status note
 * riding the session's next message, then his message from the phone. The line the session gets
 * starts with his words, the notice after them; and when the session still answers only the
 * agent-ack line, Walnut asks it to answer him, and it does.
 *
 * What's real: server, bus, task store, the queue, the riding status store, the session runner, the
 * delivery events, the turn-end watch (src/core/sessions/ack-on-person.ts). Mocked: constants, the
 * daemon (MockDaemon), the CLI (it runs no Stop hook, so the turn end is the brake that acts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ack-on-person-words'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { rideLine } from '../../src/core/sessions/status-riding.js'
import { ANSWERED_KEY } from '../../src/core/org/thread-answered-notes.js'
import { NO_ACTION_TAG } from '../../src/lib/turn-end-marker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: Server
let daemon: MockDaemon
let taskId: string
let sid: string
const results: Array<{ sid: string; result: string }> = []
const sends: Array<{ sid: string; message: string }> = []

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  taskId = (await addTask({ title: 'Lead the orchard rebuild', project: 'Orchard' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Orchard', preassignedSessionId: randomUUID() })).claudeSessionId
  await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/), { timeout: 20_000 })
  bus.subscribe('ack-on-person-words-test', (e) => {
    const d = e.data as { sessionId?: string; result?: string; message?: string }
    if (e.name === EventNames.SESSION_RESULT && d.sessionId) results.push({ sid: d.sessionId, result: String(d.result ?? '') })
    if (e.name === EventNames.SESSION_SEND && d.sessionId) sends.push({ sid: d.sessionId, message: String(d.message ?? '') })
  }, { global: true, interest: [EventNames.SESSION_RESULT, EventNames.SESSION_SEND] })
}, 120_000)

afterAll(async () => {
  bus.unsubscribe('ack-on-person-words-test')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('his words under a riding status notice', () => {
  it('lead the line, and an agent-ack answer to them is followed by Walnut asking the session to answer him', async () => {
    rideLine(sid, ANSWERED_KEY, 'He answered threads of tasks below you; each reply went straight to its task (nothing to forward):\n- "Prune the pear trees" (t-pear): he answered its thread th-1.')
    // The mock answers exactly NO_ACTION_TAG (its `stream-partial-say:` mode), as the lead did.
    const words = `stream-partial-say:${Buffer.from(NO_ACTION_TAG).toString('base64url')} which account is it?`
    const before = results.length
    const row = await sendMessageToSession(sid, words, { source: 'mobile', taskId, messageId: `qm-mobile-${randomUUID().slice(0, 12)}` })
    expect(row.sentBy).toBe('person')
    // The line he sent: his words first, the notice after them.
    expect(row.message.startsWith(words), row.message).toBe(true)
    expect(row.message.indexOf('kind="notification"')).toBeGreaterThan(words.length)

    // The session answered only the agent-ack line.
    await vi.waitFor(() => expect(results.slice(before).some((r) => r.sid === sid && r.result.trim() === NO_ACTION_TAG)).toBe(true), { timeout: 30_000, interval: 100 })
    // Walnut asks it to answer him, with his words, once.
    await vi.waitFor(() => expect(sends.some((s) => s.sid === sid && s.message.includes('Answer him now'))).toBe(true), { timeout: 15_000, interval: 100 })
    const wake = sends.filter((s) => s.sid === sid && s.message.includes('Answer him now'))
    expect(wake).toHaveLength(1)
    expect(wake[0]!.message).toContain('which account is it?')
    // That message starts a turn, and the session answers in words.
    await vi.waitFor(() => {
      const after = results.slice(before).filter((r) => r.sid === sid)
      expect(after.length).toBeGreaterThanOrEqual(2)
      expect(after[after.length - 1]!.result.trim()).not.toBe(NO_ACTION_TAG)
      expect(after[after.length - 1]!.result.trim().length).toBeGreaterThan(0)
    }, { timeout: 30_000, interval: 100 })
    await new Promise((r) => setTimeout(r, 1500))
    expect(sends.filter((s) => s.sid === sid && s.message.includes('Answer him now'))).toHaveLength(1)
  }, 90_000)
})
