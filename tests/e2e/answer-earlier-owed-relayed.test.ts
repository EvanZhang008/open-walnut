/**
 * QA's shape (c) of 2026-12-13 as QA ran it (r28c): the task sits below a lead, and his questions reach
 * it through the lead's Threads route (POST /api/v1/tasks/<lead>/threads), filed on the task pending
 * and sent to its session afterwards (thread-reply.ts replyOnThread, deliverPending). The node opens
 * two threads itself, each with its first post and a summary (state answered), before he writes. He
 * asks q1 (holding words) and q2 (in full) on the first; then q3 on the second, and that turn speaks
 * only for the first. The node merges the second into the first; q4 on the first is answered in full
 * by a turn: q3 takes that answer too.
 *
 * Red before the fix: a reply relayed this way carried no session (ThreadMessage.sid), so no turn ever
 * moved the session's read mark (reply-turn-read.ts noteRead), every turn's start was unknown, and
 * reply-part.ts owedBefore filed the full answer under no earlier message still owed one. The words
 * reach the session's queue only (no transcript), as QA's mock CLI. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answer-earlier-owed-relayed'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { bus, EventNames } from '../../src/core/event-bus.js'
import { readThreads, updateReplyDeliveries } from '../../src/core/org/threads-store.js'
import { markDelivered } from '../../src/core/org/thread-reply.js'
import { backToPending } from '../../src/core/org/thread-reply-rows.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { ThreadMessage } from '../../src/core/org/threads-model.js'
import { cliAnswers, cliTakes, filedUnder, flow, questionAfter, resultEnds, setTag, startFlow, stopFlow, stopHook } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000ea230'
// QA's production set of the day: every experiment on, with the few it turned off.
const FLAGS = { every_experiment: true, threads_auto_merge: false, inbox_needs_threads: false, router_chat_sources: false, threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_layers: true, threads_card_stream: true, threads_merge_lossless: true, threads_followup_joins: true, threads_holding_ack: true }
const PROJECT = 'Bean patch'

let lead = ''
const card = (attrs: string) => `<walnut-card ${attrs}/>`
const op = (name: string, args: Record<string, unknown>) => executeOp(name, args, { apiBase: `${flow.base}/api/v1`, callerSid: flow.sid, origin: LOCAL_ORIGIN })
const post = async (path: string, body: unknown) => {
  const r = await fetch(`${flow.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, json: await r.json().catch(() => ({})) as any }
}

/** His message by its words, wherever it is now, with its thread. */
async function msg(text: string): Promise<{ t: string; m: ThreadMessage }> {
  const file = await readThreads(flow.taskId)
  for (const t of file.threads) for (const m of t.messages) if (m.text === text && !t.mergedInto && !t.movedTo) return { t: t.id, m }
  throw new Error(`no message ${text}`)
}

/**
 * He asks on `threadId` from the lead's Threads; once it is in the session's queue, the CLI reads it
 * and the turn ends with `reply` (streamed, no transcript). `atStop`: the turn's Stop hook runs first.
 */
async function turn(text: string, reply: string, threadId: string, atStop?: () => Promise<void>): Promise<void> {
  const r = await post(`/api/v1/tasks/${lead}/threads`, { text, thread: threadId })
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  await vi.waitFor(async () => { expect((await getQueue(flow.sid)).length).toBeGreaterThan(0) }, { timeout: 10_000, interval: 100 })
  const rows = await cliTakes()
  expect(filedUnder(rows[0])).toBe(threadId)
  for (let i = 0; i < reply.length; i += 12) {
    bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: flow.sid, taskId: flow.taskId, delta: reply.slice(i, i + 12), msgId: `msg-${text.length}` }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
    await new Promise((r) => setTimeout(r, 10))
  }
  // The CLI answers his line and the runner tells it read (claude-code-session.ts reportDelivered).
  await cliAnswers(rows)
  bus.emit(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: flow.sid, count: rows.length, messageIds: rows.map((r) => r.id) }, ['main-ai'], { source: 'session-runner' })
  await vi.waitFor(async () => { expect((await msg(text)).m.delivery?.state).toBe('delivered') }, { timeout: 10_000, interval: 100 })
  if (atStop) await atStop()
  await questionAfter(await resultEnds(rows, reply))
  await new Promise((r) => setTimeout(r, 1500))
}

async function answeredWith(text: string, words: string): Promise<void> {
  await vi.waitFor(async () => {
    const { m } = await msg(text)
    expect(m.answer?.interim, `${text}: no holding words left, got ${JSON.stringify(m.answer)}`).toBeFalsy()
    expect(m.answer?.text ?? '', `${text}: holds the full answer`).toContain(words)
  }, { timeout: 10_000, interval: 250 })
}

/** The node opens a thread itself: its first post, and a summary (answered). */
async function opened(title: string): Promise<string> {
  const r = await op('thread_create', { title, text: 'Found while sorting the seed tin: notes on the bean rows.', from: 'node', state: 'answered', reply: 'The bean rows are sown and labelled along the south fence.', separate_reason: `${title} is its own subject in this test` })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as unknown as { result: { thread: { id: string } } }).result.thread.id
}

const Q1 = 'How tall should the bean poles be?'
const Q2 = 'And should the poles lean together at the top?'
const Q3 = 'Do the bean poles need a crossbar?'
const Q4 = 'And how deep do the poles go in?'

describe('shape (c) with his words through the lead\'s Threads', () => {
  beforeAll(async () => {
    process.env.WALNUT_THREAD_REPLY_GATHER_MS = '0'
    await startFlow({
      sid: SID, title: 'Bean pole helper', project: PROJECT,
      task: async (base) => {
        const api = async (method: string, path: string, body: unknown) => (await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>
        await api('POST', '/api/tasks', { title: 'Water the beans', project: PROJECT, source: 'local' })
        lead = (await api('POST', '/api/v1/org/contact', { to: PROJECT })).task.id
        return (await api('POST', '/api/tasks', { title: 'Bean pole helper', project: PROJECT, source: 'local', parent_task_id: lead })).task.id
      },
    })
    expect(lead).toBeTruthy()
    await setTag(true, FLAGS)
    // The mock CLI's status lines (tests/providers/mock-claude-side-answer.mjs MOCK_STATUS_LINES), as QA's session answered.
    flow.statusAnswer = 'FOR_USER_STATE: done\nFOR_USER_NOW: The fixture turn finished.'
    await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  }, 60_000)
  afterAll(async () => { delete process.env.WALNUT_THREAD_REPLY_GATHER_MS; await stopFlow() })

  it('q3, relayed from the lead and merged into his thread, takes the next full answer there', async () => {
    const home = await opened('Bean pole height')
    const other = await opened('Bean pole crossbar')
    await turn(Q1, `Checking the bean variety first.\n\n${card(`thread="${home}" state="working"`)}`, home)
    await turn(Q2, `Use poles two metres tall, lean them together and tie the tops with twine.\n\n${card(`thread="${home}" state="answered"`)}`, home)
    await answeredWith(Q2, 'two metres tall')
    const q3Reply = `A crossbar helps on windy plots, lashed where the poles cross.\n\n${card(`thread="${home}" state="answered"`)}`
    // Review r28c r1, M1: q3 reached this session, so its Stop check owes a line for the thread it went
    // to, exactly as for words typed in this chat (tests/e2e/reply-card-stop.test.ts: the same line).
    await turn(Q3, q3Reply, other, async () => {
      const held = await stopHook(`x\n\n${card(`thread="${home}" state="answered"`)}`)
      expect(held.decision).toBe('block')
      expect(held.reason).toContain(`your reply holds no card line for thread ${other} "Bean pole crossbar", where his message went`)
      expect(held.reason).not.toContain(`thread ${home} `)
    })
    expect((await msg(Q3)).t).toBe(other)
    const r = await op('thread_update', { id: other, merge_into: home })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const moved = await msg(Q3)
    expect(moved.t).toBe(home)
    expect(moved.m.answer).toBeUndefined()
    await turn(Q4, `Two-metre poles with a crossbar lashed on top, pushed a hand deep into the soil.\n\n${card(`thread="${home}" state="answered"`)}`, home)
    await answeredWith(Q4, 'a hand deep')
    await answeredWith(Q3, 'a hand deep')
    // Each send reached this session: it is the session the reply went to (ThreadMessage.sid).
    for (const q of [Q1, Q2, Q3, Q4]) expect((await msg(q)).m.sid, q).toBe(SID)
  }, 300_000)

  it('a reply left unsent goes back to no session; the delivered event of its earlier row names the session that read it (review r28c r1, m1)', async () => {
    const { m } = await msg(Q4)
    const first = m.delivery!.queued!
    expect(first).toBeTruthy()
    const at = new Date().toISOString()
    // Its row left unsent (the sweep's placeClaimed): pending again, in no session's hands.
    await updateReplyDeliveries(flow.taskId, (_t, x) => (x.id === m.id ? backToPending({ ...x.delivery!, state: 'claimed' }, at) : undefined))
    expect((await msg(Q4)).m.sid).toBeUndefined()
    // Claimed again for another session: named in the claim's own write.
    await updateReplyDeliveries(flow.taskId, (_t, x) => (x.id === m.id ? { ...x.delivery!, state: 'claimed', at, queued: 'qm-sent-again' } : undefined), { sid: 'session-two' })
    expect((await msg(Q4)).m.sid).toBe('session-two')
    // The first session's late delivered event for the earlier row: it read the reply.
    await markDelivered(flow.taskId, first, SID)
    const now = (await msg(Q4)).m
    expect(now.delivery?.state).toBe('delivered')
    expect(now.sid).toBe(SID)
  }, 60_000)
})
