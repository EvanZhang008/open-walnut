/**
 * A start is direction too (src/core/sessions/task-start.ts tellTeam): another leader starting a
 * worker on its words tells the worker's leader, as a message does (org/direction-notice.ts), and
 * only once the start is under way, under the session id it really got. 2026-12-08 follow-up: the
 * start's note was told before the spawn, under the id Walnut chose, so a start that then failed
 * had told the leader of work that never began, and an engine that assigns its own id told no one.
 *
 *   1. another VP starts a worker with a message: its leader hears who, what and the request
 *   2. the spawn fails: nothing is told
 *   3. a start of the leader's own: nothing is told
 *
 * What's real: server, task store, the start route, the queue. Mocked: constants, the daemon, the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-org-direction-notice-start'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { bus, EventNames } from '../../src/core/event-bus.js'

let server: Server
let daemon: MockDaemon
let port: number
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

let leadId = ''
let leadSid = ''
let opsSid = ''

/** Every row queued for the lead, as stored. */
const toLead: string[] = []
const noticesToLead = () => toLead.filter((t) => t.includes('outcome="direction-elsewhere"'))

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await vi.waitFor(async () => {
    expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/)
  }, { timeout: 20_000 })
  return sid
}

async function start(taskId: string, message: string, callerSid: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${taskId}/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': callerSid },
    body: JSON.stringify({ message, cwd: WALNUT_HOME }),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> }
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await updateConfig({ experimental: { leader_hears_outside_direction: true } } as never)
  leadId = (await ensureProjectLead('Garden')).id
  const opsId = (await ensureProjectLead('Shop')).id
  leadSid = await startSessionFor(leadId, 'Garden')
  opsSid = await startSessionFor(opsId, 'Shop')
  bus.subscribe('direction-notice-start-test', (e) => {
    const d = e.data as { sessionId?: string; message?: string; queuedText?: string; rowText?: string }
    if (d.sessionId === leadSid) toLead.push(d.queuedText ?? d.rowText ?? d.message ?? '')
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
}, 120_000)

afterAll(async () => {
  bus.unsubscribe('direction-notice-start-test')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('another leader starts a worker on its words', () => {
  it('the worker\'s leader hears who started it, on what, and the request, once the start is under way', async () => {
    toLead.length = 0
    const worker = (await addTask({ title: 'Fix the gate', project: 'Garden', parent_task_id: leadId })).task.id
    const r = await start(worker, 'Paint the gate blue, not green.', opsSid)
    expect(r.status).toBeLessThan(300)
    expect(r.json.started).toBe(true)
    await vi.waitFor(() => expect(noticesToLead()).toHaveLength(1), { timeout: 15_000 })
    const text = noticesToLead()[0]!
    expect(text).toContain(`gave your worker "Fix the gate" (${worker}) direction directly, not through you`)
    expect(text).toContain('"Paint the gate blue, not green."')
    if (r.json.requestId) expect(text).toContain(`request ${String(r.json.requestId)}`)
    await new Promise((res) => setTimeout(res, 300))
    expect(noticesToLead()).toHaveLength(1)
  }, 60_000)

  it('a start whose spawn fails tells no one: the work never began', async () => {
    toLead.length = 0
    const worker = (await addTask({ title: 'Mend the fence', project: 'Garden', parent_task_id: leadId })).task.id
    daemon.injectStartFault('mkfifo failed: no space left (mock)')
    try {
      const r = await start(worker, 'Mend the fence before Friday.', opsSid)
      expect(r.status).toBeGreaterThanOrEqual(400)
    } finally {
      daemon.injectStartFault(null)
    }
    await new Promise((res) => setTimeout(res, 1_000))
    expect(noticesToLead()).toEqual([])
  }, 60_000)

  it('the leader starting its own worker is no news', async () => {
    toLead.length = 0
    const worker = (await addTask({ title: 'Water the beds', project: 'Garden', parent_task_id: leadId })).task.id
    const r = await start(worker, 'Water the beds tonight.', leadSid)
    expect(r.status).toBeLessThan(300)
    await new Promise((res) => setTimeout(res, 1_000))
    expect(noticesToLead()).toEqual([])
  }, 60_000)
})
