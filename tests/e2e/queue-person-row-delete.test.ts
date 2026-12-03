/**
 * DELETE /api/v1/sessions/:id/queue/:mid removes words a person typed only when he asks (2026-12-02
 * audit of the 11-30 loss, item 2). The route stays open to every caller (Every human action is an
 * agent action too): a session removes its own and Walnut's rows, but his row stays, goes to the
 * session as his message, and the session hears why (409 person_words_kept). His own Delete removes
 * it, and the delivery ledger says it was his, from where.
 *
 * What's real: server, bus, task store, the queue, the after-turn hold, the session runner, the
 * delivery ledger's events. Mocked: constants, the daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-queue-person-row-delete'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { getQueue, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { bus, EventNames } from '../../src/core/event-bus.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: Server
let daemon: MockDaemon
let port: number
type Node = { taskId: string; sid: string }
let garden: Node
let helper: Node
const exits = new Map<string, { step: string; why?: string; via?: string }>()

async function startSessionFor(taskId: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Garden', preassignedSessionId: randomUUID() })).claudeSessionId
  await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/), { timeout: 20_000 })
  return sid
}

async function del(sid: string, mid: string, callerSid?: string): Promise<{ status: number; json: { ok?: boolean; error?: { code: string; message: string } } }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/sessions/${sid}/queue/${mid}`, { method: 'DELETE', headers: callerSid ? { 'x-walnut-caller-sid': callerSid } : {} })
  return { status: res.status, json: await res.json().catch(() => ({})) as never }
}

const busy = async (sid: string) => sessionRunner.isTurnRunning(sid) || (await getSessionByClaudeId(sid))?.process_status === 'running'
const linesTo = (sid: string): string[] => daemon.getFifoWrites().filter((w) => w.sid === sid).map((w) => w.message)

/** A row held in `node`'s queue for the end of its running turn: a person's (his phone's afterTurn send; his console words are never held) or an agent's. */
async function held(node: Node, words: string, source: 'mobile' | 'agent'): Promise<string> {
  await sendMessageToSession(node.sid, words, { source, taskId: node.taskId, afterTurn: true })
  let id = ''
  await vi.waitFor(async () => {
    const row = (await getQueue(node.sid)).find((m) => m.message.includes(words))
    expect(row && ['pending', 'parked'].includes(row.status)).toBe(true)
    id = row!.id
  }, { timeout: 10_000, interval: 50 })
  return id
}

async function longTurn(node: Node, ms: number): Promise<void> {
  await sendMessageToSession(node.sid, `slow:${ms} a long job`, { source: 'agent', taskId: node.taskId, hinted: true })
  await vi.waitFor(async () => expect(await busy(node.sid)).toBe(true), { timeout: 20_000, interval: 50 })
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  const gardenId = (await addTask({ title: 'Weed the herb garden', project: 'Garden' })).task.id
  const helperId = (await addTask({ title: 'Sort the seed packets', project: 'Garden' })).task.id
  for (const id of [gardenId, helperId]) await updateTaskRaw(id, { phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  garden = { taskId: gardenId, sid: await startSessionFor(gardenId) }
  helper = { taskId: helperId, sid: await startSessionFor(helperId) }
  bus.subscribe('queue-person-row-delete-test', (e) => {
    const d = e.data as { messageIds?: string[]; exits?: Record<string, { step: string; why?: string; via?: string }> }
    for (const id of d.messageIds ?? []) if (d.exits?.[id]) exits.set(id, d.exits[id]!)
  }, { global: true, interest: [EventNames.SESSION_QUEUE_LEFT] })
}, 120_000)

afterAll(async () => {
  bus.unsubscribe('queue-person-row-delete-test')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('DELETE of a queued row', () => {
  it('by another session: his words stay, go as his message, and the session hears why; its own kind of row goes', async () => {
    await longTurn(garden, 6000)
    const words = 'Pull the mint before it spreads'
    const his = await held(garden, words, 'mobile')
    expect((await getQueue(garden.sid)).find((m) => m.id === his)?.sentBy).toBe('person')
    const agents = await held(garden, 'A reminder from the seed task', 'agent')

    const refused = await del(garden.sid, his, helper.sid)
    expect(refused.status).toBe(409)
    expect(refused.json.error).toMatchObject({ code: 'person_words_kept' })
    expect(refused.json.error?.message).toMatch(/only he removes his own message/)
    expect((await getQueue(garden.sid)).some((m) => m.id === his)).toBe(true)

    expect((await del(garden.sid, agents, helper.sid)).status).toBe(200)
    expect((await getQueue(garden.sid)).some((m) => m.id === agents)).toBe(false)
    await vi.waitFor(() => expect(exits.get(agents)).toMatchObject({ step: 'removed', via: 'api', why: `discarded by task:${helper.taskId} from the api` }), { timeout: 5000 })

    // The turn ends: his words go into the CLI, once, as their own line.
    await vi.waitFor(() => expect(linesTo(garden.sid).some((l) => l.includes(words))).toBe(true), { timeout: 30_000, interval: 100 })
    expect(linesTo(garden.sid).filter((l) => l.includes(words))).toHaveLength(1)
    expect(linesTo(garden.sid).some((l) => l.includes('A reminder from the seed task'))).toBe(false)
  }, 90_000)

  it('by the person himself: removed, never sent, and the ledger says it was his', async () => {
    await vi.waitFor(async () => expect(await busy(garden.sid)).toBe(false), { timeout: 30_000, interval: 100 })
    await longTurn(garden, 5000)
    const words = 'Skip the basil this week'
    const his = await held(garden, words, 'mobile')
    const own = await del(garden.sid, his)
    expect(own.status).toBe(200)
    expect(own.json).toEqual({ ok: true })
    expect((await getQueue(garden.sid)).some((m) => m.id === his)).toBe(false)
    await vi.waitFor(() => expect(exits.get(his)).toEqual({ step: 'removed', why: 'discarded by human from the api', via: 'api' }), { timeout: 5000 })
    await vi.waitFor(async () => expect(await busy(garden.sid)).toBe(false), { timeout: 30_000, interval: 100 })
    await new Promise((r) => setTimeout(r, 1000))
    expect(linesTo(garden.sid).some((l) => l.includes(words))).toBe(false)
  }, 90_000)
})
