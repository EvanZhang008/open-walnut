/**
 * E2E: a task writes to a task whose session stands on an error (src/core/sessions/stopped-target.ts).
 *
 * 2026-12-22: for nine hours every session of one machine failed each turn, its Claude Code too old
 * for its model, and what other tasks sent them read as delivered.
 *
 * Full server pipeline: POST /api/v1/messages as a session → the stop read off the record the failed
 * turn left → the queue → the runner → mock-claude, which refuses every turn of a process started on
 * the old version in the API's own words. Only the Claude CLI, the installed version's answer and the
 * host daemon are fake.
 *
 *   1. switch off: the sender is told since when and why, and the message goes to the target as before
 *   2. switch on: the lead gets it and runs it; the target, once updated, never reads it
 *   3. every task above stopped too: the message stays, the sender is told, the user gets one letter
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-stopped-target'))

import { WALNUT_HOME } from '../../src/constants.js'
import { untilSessionSettled } from '../helpers/session-settled.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { __setEndpointWaitForTesting } from '../../src/core/sessions/endpoint-wait.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { addTask } from '../../src/core/task-manager.js'
import { getOp } from '../../src/ops/index.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
const INSTALLED_CLI = path.join(WALNUT_HOME, 'mock-cli-version')
const OLD = '2.1.322'
const NEW = '2.1.355'

interface Node { taskId: string; sid: string }
interface Sent { messageId: string; requestId?: string; stoppedTarget?: { outcome: string; since: string; reason: string; cause: string; handedTo?: { taskId: string } } }

let server: Server
let daemon: MockDaemon
let port: number
let sender: Node

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const install = (version: string) => fs.writeFile(INSTALLED_CLI, version)
const goesUp = async (on: boolean) => expect((await api('PUT', '/api/config', { experimental: { stopped_target_goes_up: on } })).status).toBe(200)

async function startOn(title: string, parent: string | undefined, model: string): Promise<Node> {
  const taskId = (await addTask({ title, project: 'Test', ...(parent ? { parent_task_id: parent } : {}) })).task.id
  const { claudeSessionId: sid } = await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', model, project: 'Test', preassignedSessionId: randomUUID() })
  return { taskId, sid }
}

/** A task that works: its process runs the new version, on another model than the stopped ones. */
async function working(title: string, parent?: string): Promise<Node> {
  await install(NEW)
  const node = await startOn(title, parent, 'sonnet')
  await untilSessionSettled(node.sid)
  return node
}

/** A task whose every turn fails: its process runs the old version, and waits for the update. */
async function stopped(title: string, parent?: string): Promise<Node> {
  await install(OLD)
  const node = await startOn(title, parent, 'opus')
  await vi.waitFor(async () => expect((await getSessionByClaudeId(node.sid))?.endpointWait?.installed).toBe(OLD), { timeout: 30_000 })
  return node
}

/** The send, and what the sending session reads of it. */
async function send(to: Node, text: string): Promise<{ sent: Sent; outcome: string }> {
  const r = await api<Sent>('POST', '/api/v1/messages', { to: to.taskId, title: text, text, expect_reply: true }, sender.sid)
  expect(r.status, JSON.stringify(r.json)).toBe(202)
  const { outcome } = getOp('task_send')!.mapResult!({ body: r.json, args: { to: to.taskId } } as never) as { outcome: string }
  return { sent: r.json, outcome }
}

/** What the host was handed for this session, whatever command carried it. */
const reached = (n: Node, text: string) => (['start', 'send'] as const)
  .some((cmd) => daemon.getCommandHistoryFor(cmd).some((c) => c.payload.sid === n.sid && JSON.stringify(c.payload).includes(text)))

/** Where the delivery record says this message is. */
const deliveryOf = async (id: string) =>
  (await api<{ messages: Array<{ id: string; state: string }> }>('GET', `/api/delivery?id=${id}`)).json.messages.find((m) => m.id === id)?.state

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await install(NEW)
  process.env.WALNUT_MOCK_CLI_VERSION_FILE = INSTALLED_CLI
  // Off by default on an isolated server (machine-stop.ts startMachineStops).
  process.env.WALNUT_MACHINE_STOP = '1'
  __setEndpointWaitForTesting({
    cliVersion: async () => ({ kind: 'read', version: (await fs.readFile(INSTALLED_CLI, 'utf8').catch(() => '')).trim() || undefined }),
    timing: { firstMs: 200, fastMs: 200, slowMs: 200, resumeCheckMs: 3_000 },
  })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  sender = await working('Asking task')
}, 120_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  __setEndpointWaitForTesting({ cliVersion: null, timing: null })
  delete process.env.WALNUT_MOCK_CLI_VERSION_FILE
  delete process.env.WALNUT_MACHINE_STOP
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a message to a task whose session stands on an error', () => {
  it('switch off: the sender is told at once since when and why, and the message waits there', async () => {
    await goesUp(false)
    const lead = await working('Lead one')
    const target = await stopped('Stopped one', lead.taskId)
    const { sent, outcome } = await send(target, 'question for one')
    expect(sent.stoppedTarget).toMatchObject({ outcome: 'told', cause: 'cli_outdated' })
    expect(outcome).toContain(`${target.taskId} has stood on an error since ${sent.stoppedTarget!.since}`)
    expect(outcome).toContain('version 2.1.323 or newer is required')
    await vi.waitFor(() => expect(reached(target, 'question for one')).toBe(true), { timeout: 30_000 })
    expect(reached(lead, 'question for one')).toBe(false)
    // The turn that took it failed: not read, for the sender's request and the delivery record alike.
    await vi.waitFor(async () => expect(await deliveryOf(sent.messageId)).toBe('turn_failed'), { timeout: 30_000 })
    const asked = await api<{ delivery?: { state: string } }>('GET', `/api/v1/requests/${sent.requestId}`)
    expect(asked.json.delivery?.state).toBe('turn_failed')
    expect((getOp('request_get')!.mapResult!({ body: asked.json, args: { id: sent.requestId } } as never) as { outcome: string }).outcome)
      .toMatch(/delivered, but the turn that took it failed .*do not send it again/)
    // Out of the way of the cases below: updated, it runs again.
    await install(NEW)
    await vi.waitFor(async () => expect((await getSessionByClaudeId(target.sid))?.endpointWait).toBeUndefined(), { timeout: 30_000 })
    // Its next clean turn reads it.
    await vi.waitFor(async () => expect(await deliveryOf(sent.messageId)).toBe('read'), { timeout: 30_000 })
    expect((await api<{ delivery?: unknown }>('GET', `/api/v1/requests/${sent.requestId}`)).json.delivery).toBeUndefined()
  }, 90_000)

  it('switch on: the lead gets it, and the target never reads it once it runs again', async () => {
    await goesUp(true)
    const lead = await working('Lead two')
    const target = await stopped('Stopped two', lead.taskId)
    const { sent, outcome } = await send(target, 'question for two')
    expect(sent.stoppedTarget).toMatchObject({ outcome: 'hand_up', cause: 'cli_outdated', handedTo: { taskId: lead.taskId } })
    expect(outcome).toContain(`(${lead.taskId}), the nearest working task above it`)
    await vi.waitFor(() => expect(reached(lead, 'question for two')).toBe(true), { timeout: 30_000 })
    await untilSessionSettled(lead.sid)
    expect((await getSessionByClaudeId(lead.sid))?.process_status).not.toBe('error')

    await install(NEW)
    await vi.waitFor(async () => expect((await getSessionByClaudeId(target.sid))?.endpointWait).toBeUndefined(), { timeout: 30_000 })
    await untilSessionSettled(target.sid)
    expect(reached(target, 'question for two')).toBe(false)
  }, 90_000)

  it('every task above stopped too: it stays, the sender is told, and the user gets one letter', async () => {
    await goesUp(true)
    const vp = await stopped('Top three')
    const lead = await stopped('Lead three', vp.taskId)
    const target = await stopped('Stopped three', lead.taskId)
    const first = await send(target, 'question for three')
    expect(first.sent.stoppedTarget).toMatchObject({ outcome: 'all_stopped', cause: 'cli_outdated', userTold: true })
    expect(first.outcome).toContain('Walnut told the user that this machine is stopped.')
    expect(first.outcome).toContain(`your message went to ${target.taskId} all the same`)
    // Its turn on the first one is over: in it, the session reads as answering.
    await vi.waitFor(async () => expect(await deliveryOf(first.sent.messageId)).toBe('turn_failed'), { timeout: 30_000 })
    const again = await send(target, 'second question for three')
    expect(again.sent.stoppedTarget).toMatchObject({ outcome: 'all_stopped', cause: 'cli_outdated' })
    for (const n of [vp, lead]) expect(reached(n, 'question for three')).toBe(false)

    // One letter for the machine, however many requests met it. Read once: the first send already said it is out.
    const { letters } = (await api<{ letters: Array<{ subject: string }> }>('GET', '/api/v1/human-inbox')).json
    expect(letters.map((l) => l.subject).filter((x) => /Claude Code is too old/.test(x))).toHaveLength(1)
  }, 120_000)
})
