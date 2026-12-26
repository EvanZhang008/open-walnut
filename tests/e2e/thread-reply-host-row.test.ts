/**
 * His reply on a card reaches the task once while its queue row waits on the host that runs the
 * task's session (2026-11-29). One click was queued for a session another host runs and judges; the
 * row was handed to that host with its after-turn hold and waited there for the end of a long turn.
 * The reply sweep looks only in this server's queue, so it read the row as lost and sent his words
 * again under a new row three times (after two restarts, and once the claim was 10 minutes old); the
 * three older rows then went into the session one per turn end, each as his own message.
 *
 *   Orchard VP ─ "Plan the orchard" (lead, Threads on) ─ "Order the seed trays" (owner, its session on a host)
 *
 * The delivery ledger knew where the row was the whole time (`queued`, then `parked`). Here:
 *   1. the report: claimed under a row not in this server's queue, the ledger says parked on the
 *      host; sweeps after a restart (nothing mapped) and with the claim 20 minutes old, two at once:
 *      no second row, and the host's delivered event delivers it once;
 *   2. a restart missed that event: the ledger's `written` delivers it at the sweep, never sent again;
 *   3. the ledger says the row left unsent on the host: sent again only once the host answers that
 *      it holds none, under a new row that keeps the old id; the task reading its Threads leaves
 *      that row to go (a read never takes his words back);
 *   4. a Stop handed the row back (ledger `cancelled`): dropped, as the live event does, never sent again;
 *   5. the row is parked in the host session S1 while the owner's current session is S2 (a new session,
 *      a move): taken back on S1's host first, then it reaches S2 exactly once (review M1).
 *
 * What's real: server, bus, task store, threads store, the queue, the delivery ledger, the session
 * runner. Mocked: constants, the daemon (MockDaemon), the CLI, and the host's answer to a take-back
 * (no host runs in this test: discardOnHost is scripted, as in thread-reply-leaves-needs.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { choiceOptions } from '../helpers/choice-card.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-reply-host-row'))
const hostDiscard = vi.hoisted(() => ({ fn: null as null | ((sid: string, mid: string) => Promise<boolean | null>), calls: [] as Array<[string, string]> }))
vi.mock('../../src/core/sessions/host-queue-rows.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/sessions/host-queue-rows.js')>()
  return {
    ...actual,
    discardOnHost: async (sid: string, mid: string) => {
      hostDiscard.calls.push([sid, mid])
      order.push(`take back ${mid} on ${sid}`)
      return hostDiscard.fn ? hostDiscard.fn(sid, mid) : null
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { openNodeThread, readThreads, updateReplyDeliveries } from '../../src/core/org/threads-store.js'
import { sweepThreadReplies } from '../../src/core/org/thread-reply.js'
import { findQueuedMessage, getQueue } from '../../src/core/session-message-queue.js'
import { recordDelivery } from '../../src/core/sessions/delivery-ledger.js'
import { forgetHostJudged, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { bus, EventNames } from '../../src/core/event-bus.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: Server
let daemon: MockDaemon
let port: number
type Node = { taskId: string; sid: string }
let plan: Node
let trays: Node
/** Every row the queue stored for the owner's session, by id (SESSION_MESSAGE_QUEUED). */
const queuedIds: string[] = []
/** Every row queued per session, in order (SESSION_MESSAGE_QUEUED). */
const queuedBySid = new Map<string, string[]>()
/** The order of what happened in case 5: take-backs on the host and rows queued. */
const order: string[] = []

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  return sid
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p.startsWith('/api/') ? '' : '/api/v1'}${p}`, {
    method, headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const deliveryOf = async (id: string) => (await readThreads(trays.taskId)).threads.flatMap((t) => t.messages).find((m) => m.id === id)?.delivery
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
const settle = (ms = 1_500) => new Promise((r) => setTimeout(r, ms))
/** Rows the owner's queue stored since `from` that carry a reply (a resend makes one). */
const replyRowsSince = (from: number) => queuedIds.slice(from).filter((id) => id.startsWith('qm-reply-'))

/**
 * His reply on the owner's card, claimed `ageMin` minutes ago under row `qm` that the leader handed
 * to the host (not in this server's queue), with the ledger's steps for it as the host reported them.
 * Nothing in this process mapped the row: as after a restart.
 */
async function claimedOnHost(title: string, picks: [string, string], words: string, qm: string, ageMin: number, steps: Array<{ step: 'queued' | 'parked' | 'written' | 'removed' | 'cancelled'; why?: string; via?: string }>, sid = trays.sid): Promise<string> {
  const t = await openNodeThread(trays.taskId, { title, text: `${title} Either works for the orchard.`, from: 'task', state: 'needs', user_kind: 'spending', user_kind_why: 'It buys orchard supplies', options: choiceOptions(...picks) }, `task:${trays.taskId}`)
  const r = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: words, thread: t.id })
  expect(r.status).toBe(200)
  const at = minutesAgo(ageMin)
  await updateReplyDeliveries(trays.taskId, (_t, m) => (m.id === r.json.message.id ? { ...m.delivery!, state: 'claimed', at, queued: qm } : undefined))
  for (const s of steps) await recordDelivery({ ...s, id: qm, sessionId: sid, taskId: trays.taskId })
  expect(await findQueuedMessage(qm)).toBeNull()
  return r.json.message.id
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  // A reply that goes back to pending is sent again at once: the old code's second row shows quickly.
  process.env.WALNUT_THREAD_REPLY_GATHER_MS = '1000'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  expect((await api('PUT', '/api/config', { experimental: { threads_pop_up: true } })).status).toBe(200)
  await vi.waitFor(() => expect(threadsPopUpNow()).toBe(true), { timeout: 5000 })
  await ensureMainTask()
  const vpTask = await ensureProjectLead('Orchard')
  const planId = (await addTask({ title: 'Plan the orchard', project: 'Orchard', parent_task_id: vpTask.id })).task.id
  const traysId = (await addTask({ title: 'Order the seed trays', project: 'Orchard', parent_task_id: planId })).task.id
  for (const id of [planId, traysId]) await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  plan = { taskId: planId, sid: await startSessionFor(planId, 'Orchard') }
  trays = { taskId: traysId, sid: await startSessionFor(traysId, 'Orchard') }
  // From here the owner's session is run and judged by another host: its queue is that host's.
  noteHostJudged(trays.sid, 'devbox')
  bus.subscribe('test-host-row-queued', (e) => {
    const d = e.data as { sessionId?: string; messageId?: string }
    if (d.sessionId === trays.sid && d.messageId) queuedIds.push(d.messageId)
    if (d.sessionId && d.messageId) {
      queuedBySid.set(d.sessionId, [...(queuedBySid.get(d.sessionId) ?? []), d.messageId])
      order.push(`queued ${d.messageId} on ${d.sessionId}`)
    }
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
}, 150_000)

afterAll(async () => {
  bus.unsubscribe('test-host-row-queued')
  if (trays) forgetHostJudged(trays.sid)
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  delete process.env.WALNUT_THREAD_FOLLOW
  delete process.env.WALNUT_THREAD_REPLY_GATHER_MS
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a reply whose row waits on the host that runs the session is sent once', () => {
  it('the report: parked on the host, swept after a restart and past 10 minutes, twice at once: no second row; the host\'s delivered event delivers it once', async () => {
    const qm = `qm-reply-${randomUUID()}`
    const from = queuedIds.length
    const message = await claimedOnHost('Buy the 72-cell trays or the 128-cell ones?', ['Buy the 72-cell trays', 'Buy the 128-cell trays'], 'The 72-cell ones', qm, 20, [
      { step: 'queued' }, { step: 'parked', why: 'held for the end of the running turn', via: 'wait' },
    ])
    hostDiscard.calls.length = 0
    await Promise.all([sweepThreadReplies(), sweepThreadReplies()])
    await sweepThreadReplies()
    await settle()
    expect(await deliveryOf(message)).toMatchObject({ state: 'claimed', queued: qm })
    expect((await deliveryOf(message))?.earlierRows).toBeUndefined()
    expect(replyRowsSince(from)).toEqual([])
    expect((await getQueue(trays.sid)).some((m) => m.message.includes('The 72-cell ones'))).toBe(false)
    // Nothing was taken back on the host: its row is the one that goes.
    expect(hostDiscard.calls).toEqual([])
    // The host's turn ends and its row goes into the session: the fact reaches this server.
    bus.emit(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: trays.sid, messageIds: [qm] }, ['web-ui'], { source: 'host-channel' })
    await vi.waitFor(async () => expect((await deliveryOf(message))?.state).toBe('delivered'), { timeout: 5_000, interval: 100 })
    await sweepThreadReplies()
    await settle()
    expect(await deliveryOf(message)).toMatchObject({ state: 'delivered', queued: qm, told: true })
    expect(replyRowsSince(from)).toEqual([])
  })

  it('a restart missed the delivered event: the ledger\'s written step delivers it at the sweep, never sent again', async () => {
    const qm = `qm-reply-${randomUUID()}`
    const from = queuedIds.length
    const message = await claimedOnHost('Water the trays at dawn or at dusk?', ['Water them at dawn', 'Water them at dusk'], 'At dawn', qm, 30, [
      { step: 'queued' }, { step: 'parked', why: 'held for the end of the running turn', via: 'wait' }, { step: 'queued' }, { step: 'written' },
    ])
    await sweepThreadReplies()
    await settle()
    expect(await deliveryOf(message)).toMatchObject({ state: 'delivered', queued: qm })
    expect(replyRowsSince(from)).toEqual([])
  })

  it('left unsent on the host: sent again only once the host answers, under a new row that keeps the old id; read in Threads, that row still goes', async () => {
    const qm = `qm-reply-${randomUUID()}`
    const from = queuedIds.length
    const message = await claimedOnHost('Stack the trays in the barn or the shed?', ['Stack them in the barn', 'Stack them in the shed'], 'In the barn', qm, 15, [
      { step: 'queued' }, { step: 'parked', why: 'held for the end of the running turn', via: 'wait' }, { step: 'removed', why: 'its folder was gone' },
    ])
    const { HostUnreachableError } = await import('../../src/core/sessions/host-queue-rows.js')
    hostDiscard.calls.length = 0
    hostDiscard.fn = async () => { throw new HostUnreachableError('devbox', 'link down') }
    try {
      await sweepThreadReplies()
      await settle()
      // The host could not say whether it still holds the row: nothing is sent.
      expect(await deliveryOf(message)).toMatchObject({ state: 'claimed', queued: qm })
      expect(replyRowsSince(from)).toEqual([])
      expect(hostDiscard.calls).toEqual([[trays.sid, qm]])
      // It answers that it has none: sent again, once, under a new row.
      hostDiscard.fn = async () => false
      await sweepThreadReplies()
      await vi.waitFor(async () => expect((await deliveryOf(message))?.state).toBe('claimed'), { timeout: 5_000, interval: 100 })
      await vi.waitFor(async () => expect((await deliveryOf(message))?.queued).not.toBe(qm), { timeout: 5_000, interval: 100 })
      // The claim is written before its row is stored: wait for the row itself.
      await vi.waitFor(() => expect(replyRowsSince(from)).toHaveLength(1), { timeout: 5_000, interval: 100 })
      await settle(500)
      const d = (await deliveryOf(message))!
      expect(d.earlierRows).toEqual([qm])
      expect(replyRowsSince(from)).toEqual([d.queued])
      // The task reads its Threads, the list and then the thread whole: his words still go as his own
      // message under the new row (2026-11-30: a read that took the row back left one unread 9.5 h).
      hostDiscard.calls.length = 0
      expect((await api('GET', `/tasks/${trays.taskId}/threads?open=1`, undefined, trays.sid)).status).toBe(200)
      // Its thread_get: the owner is shown his reply whole.
      const thread = (await readThreads(trays.taskId)).threads.find((t) => t.messages.some((m) => m.id === message))!.id
      expect((await api<{ seen: number }>('POST', `/tasks/${trays.taskId}/threads/${thread}/shown`, { messages: [message] }, trays.sid)).json.seen).toBe(1)
      expect(await deliveryOf(message)).toMatchObject({ state: 'claimed', queued: d.queued, seen: expect.any(String) })
      expect(await findQueuedMessage(d.queued!)).not.toBeNull()
      expect(hostDiscard.calls).toEqual([])
    } finally {
      hostDiscard.fn = null
    }
  })

  it('a Stop handed the row back to the composer (ledger cancelled): dropped as withdrawn, never sent again', async () => {
    const qm = `qm-reply-${randomUUID()}`
    const from = queuedIds.length
    const message = await claimedOnHost('Label the trays by row or by seed?', ['Label them by row', 'Label them by seed'], 'By seed', qm, 25, [
      { step: 'queued' }, { step: 'cancelled', why: 'cancelled before Claude Code ran it (a Stop in that session)' },
    ])
    await sweepThreadReplies()
    await settle()
    expect(await deliveryOf(message)).toMatchObject({ state: 'dropped', withdrawn: true, queued: qm })
    expect(replyRowsSince(from)).toEqual([])
  })

  // Last: the owner's session runs here from now on. Review M1: a claim waiting on a host session that
  // is no longer the owner's stood until the ledger expired (14 days), and the task could not close the thread.
  it('parked in host session S1 while the owner\'s current session is S2: taken back on S1 first, then it reaches S2 exactly once', async () => {
    const qm = `qm-reply-${randomUUID()}`
    // S1: the session the task ran on a host before (a move, a fork carried on elsewhere); its row
    // still parked there. S2: the task's session now, run on this machine.
    const s1 = randomUUID()
    noteHostJudged(s1, 'devbox')
    forgetHostJudged(trays.sid)
    const s2 = trays.sid
    const message = await claimedOnHost('Sow the beans in rows or in blocks?', ['Sow them in rows', 'Sow them in blocks'], 'In rows', qm, 20, [
      { step: 'queued' }, { step: 'parked', why: 'held for the end of the running turn', via: 'wait' },
    ], s1)
    hostDiscard.calls.length = 0
    order.length = 0
    const s2Before = (queuedBySid.get(s2) ?? []).length
    hostDiscard.fn = async () => true
    try {
      await Promise.all([sweepThreadReplies(), sweepThreadReplies()])
      await vi.waitFor(async () => expect((await deliveryOf(message))?.state).toBe('delivered'), { timeout: 20_000, interval: 200 })
      await sweepThreadReplies()
      await settle()
      const d = (await deliveryOf(message))!
      expect(d.earlierRows).toEqual([qm])
      const onS2 = (queuedBySid.get(s2) ?? []).slice(s2Before).filter((id) => id.startsWith('qm-reply-'))
      expect(onS2).toEqual([d.queued])
      expect(queuedBySid.get(s1) ?? []).toEqual([])
      // S1's row was taken back on its host before anything was queued on S2.
      expect(hostDiscard.calls[0]).toEqual([s1, qm])
      expect(order.indexOf(`take back ${qm} on ${s1}`)).toBeLessThan(order.indexOf(`queued ${d.queued} on ${s2}`))
    } finally {
      hostDiscard.fn = null
      forgetHostJudged(s1)
    }
  })
})
