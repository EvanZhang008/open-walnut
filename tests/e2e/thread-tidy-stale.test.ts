/**
 * A node holding a pile of answered threads nothing changed on for days is asked to clear it, on a
 * real server (src/core/org/thread-tidy-stale.ts, said in the `threads-held` inventory): the message
 * his words ride into the session names the stale threads, oldest first, and what to do with them,
 * only while the node may close a finished thread itself (threads_node_closes_finished), never a
 * thread that changed since, and also where Walnut keeps the threads from the session's answers (the
 * `threads-tidy` hint is not sent there). Only the Claude CLI is mocked (no CLI runs: the messages
 * wait in the queue).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-tidy-stale'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import { nodeClosesNow } from '../../src/core/org/thread-node-close.js'
import { TIDY_STALE_MIN, TIDY_STALE_MS, staleLine } from '../../src/core/org/thread-tidy-stale.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const HOUR = 3_600_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
let base = ''

async function nodeCloses(on: boolean, more: Record<string, boolean> = {}): Promise<void> {
  const res = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_node_closes_finished: on, ...more } }) })
  expect(res.status).toBe(200)
  await vi.waitFor(() => { expect(nodeClosesNow()).toBe(on) }, { timeout: 30_000, interval: 100 })
}

/** A task with Threads on and a stopped session; its id and the session's. */
async function node(title: string, sid: string): Promise<string> {
  const id = (await addTask({ title, project: 'Orchard' })).task.id
  await fetch(`${base}/api/tasks/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: true }) })
  await createSessionRecord(sid, id, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  return id
}

/** An answered card: his question and its answer `quiet` ms ago, nothing since. */
function card(n: number, quiet: number): OrgThread {
  const key = String(n).padStart(8, '0')
  return {
    id: `th-5a1e${key}`, title: `Bed ${n} mulch`, titled: true, state: 'answered', createdAt: ago(quiet + 60_000), updatedAt: ago(quiet), by: 'agent', reply: `Bed ${n} gets straw.`, replyAt: ago(quiet),
    messages: [{ id: `tm-5a1e${key}`, at: ago(quiet + 60_000), text: `Should bed ${n} get mulch?`, via: 'chat', answer: { text: `Bed ${n} gets straw.`, at: ago(quiet) } }],
  } as OrgThread
}

async function seed(taskId: string, threads: OrgThread[]): Promise<void> {
  await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...threads] }, out: null }))
}

/** The web send's own steps (routes/session-chat.ts): hints composed, queued, then committed. */
async function typeInto(sid: string, text: string): Promise<string> {
  const record = await getSessionByClaudeId(sid)
  const prepared = await prepareHintedSend(sid, record, text, { sentBy: 'person' })
  await sendMessageToSession(sid, text, { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
  await prepared.commit()
  return prepared.enqueueText
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 150_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a pile of answered threads nothing changed on for days', () => {
  const pile = Array.from({ length: TIDY_STALE_MIN }, (_, i) => card(i + 1, TIDY_STALE_MS + (i + 1) * HOUR))
  const recent = card(9, HOUR)
  /** The line as the node hears it: the pile, oldest first. */
  const line = staleLine({ ids: pile.map((t) => t.id).reverse(), more: 0 })

  it('on: the message his words ride names the stale threads, oldest first, and what to do; one that changed since is not among them', async () => {
    await nodeCloses(true)
    const id = await node('Raised bed rebuild', '5a1e0000-1111-4222-8333-000000000a01')
    await seed(id, [...pile, recent])
    const sent = await typeInto('5a1e0000-1111-4222-8333-000000000a01', 'how is the compost bin going?')
    expect(sent).toContain('Walnut (threads-held)')
    expect(sent).toContain(line)
    expect(line).not.toContain(recent.id)
  }, 60_000)

  it('where Walnut keeps the threads from the session\'s answers, the node is asked the same way', async () => {
    await nodeCloses(true, { threads_kept_by_walnut: true, threads_reply_tag: true })
    const id = await node('Herb spiral', '5a1e0000-1111-4222-8333-000000000a04')
    await seed(id, [...pile, recent])
    expect(await typeInto('5a1e0000-1111-4222-8333-000000000a04', 'how is the herb spiral going?')).toContain(line)
    await nodeCloses(true, { threads_kept_by_walnut: false, threads_reply_tag: false })
  }, 60_000)

  it('under the count, the node is not asked', async () => {
    const id = await node('Compost bin', '5a1e0000-1111-4222-8333-000000000a02')
    await seed(id, [...pile.slice(1), recent])
    expect(await typeInto('5a1e0000-1111-4222-8333-000000000a02', 'how is the fence going?')).not.toContain('Tidy:')
  }, 60_000)

  it('off: the same pile is not named', async () => {
    await nodeCloses(false)
    const id = await node('Fence repair', '5a1e0000-1111-4222-8333-000000000a03')
    await seed(id, [...pile, recent])
    const sent = await typeInto('5a1e0000-1111-4222-8333-000000000a03', 'how is the gate going?')
    expect(sent).toContain('Walnut (threads-held)')
    expect(sent).not.toContain('Tidy:')
  }, 60_000)
})
