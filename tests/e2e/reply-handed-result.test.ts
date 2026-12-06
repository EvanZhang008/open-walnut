/**
 * A question handed to a task stops reading "No answer yet" once that task's result is on the card,
 * through the real send, request record, turn end and store (src/core/org/thread-handed-result.ts).
 * With only the CLI faked (tests/helpers/reply-card-flow.ts):
 *   1. the node hands his question on with a send naming the thread (a reply request), in a turn with
 *      a working line: holding words with the task and the request; his next question on that thread
 *      waits; the task answers the request (in_reply_to), and the node's turn that reads it writes the
 *      result with an answered line: both questions hold the result, one box, one Acknowledge, and his
 *      Acknowledge through the route closes the card;
 *   2. the task only sends a progress note (no answer to the request): the handed question keeps its
 *      holding words and waits, whatever the node writes on the thread.
 * Invented bakery data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-handed-result', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardView, exchangesOf, heldOpen } from '../../src/core/org/thread-view.js'
import { getSessionRequest } from '../../src/core/session-requests.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { WALNUT_HOME } from '../../src/constants.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cliTakes, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000b2601'
const WORKER_SID = '5e55104a-0000-4000-8000-0000000b2602'
const ON = { threads_reminder: true, threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true }
const HANDOFF = 'I passed the oven to the repair task; it reports back once the thermostat is checked.'
const RESULT = 'The repair task is done: a new thermostat, the oven holds 220 degrees and bakes rye as well.'
let worker = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery lead', project: 'Bakery' })
  await setTag(true, ON)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  worker = (await addTask({ title: 'Repair the bread oven', project: 'Bakery' })).task.id
  await createSessionRecord(WORKER_SID, worker, 'Bakery', WALNUT_HOME)
  await updateSessionRecord(WORKER_SID, { process_status: 'idle' })
  await updateTaskRaw(worker, { phase: 'IN_PROGRESS', session_id: WORKER_SID }, { source: 'test' })
}, 40_000)
afterAll(stopFlow)

async function threads(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads
}
async function patch(thread: string, body: Record<string, unknown>, sid?: string): Promise<Response> {
  return fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${thread}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body),
  })
}
const tick = () => new Promise((r) => setTimeout(r, 20))

/** A send from `sid` through the real route. */
async function send(sid: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(`${flow.base}/api/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid }, body: JSON.stringify(body) })
  expect(res.status, await res.clone().text()).toBe(202)
  return (await res.json()) as Record<string, unknown>
}

/** His question, handed to the worker by a send naming the thread, in a turn with a working line. */
async function handedQuestion(text: string): Promise<{ thread: string; id: string; rq: string }> {
  await say(text)
  const rows = await cliTakes()
  const thread = filedUnder(rows[0])
  await tick()
  const sent = await send(SID, { to: worker, thread, text: `Please look into this and tell me: ${text}`, expect_reply: true })
  const rq = String(sent.requestId)
  expect(rq).toMatch(/^rq-/)
  await tick()
  const ended = await turnEnds(rows, `${HANDOFF}\n\n<walnut-card thread="${thread}" state="working"/>`)
  await vi.waitFor(async () => {
    expect(of(await threads(), thread)!.messages[0]!.answer).toMatchObject({ interim: true, handedTo: [worker], handedAsks: [rq] })
  }, { timeout: 20_000, interval: 300 })
  await questionAfter(ended)
  return { thread, id: of(await threads(), thread)!.messages[0]!.id, rq }
}

describe('the result of the request a question went out as answers it', () => {
  it('the task answers the request: one box holding both questions and the result, one Acknowledge that closes the card', async () => {
    const q1 = await handedQuestion('When will the bread oven work again?')
    // His next question on that thread, never handed on.
    await say('And can it bake rye too?', q1.thread)
    // The task answers the request (the real send: the record settles, the answer reaches the node's queue).
    await send(WORKER_SID, { to: flow.taskId, in_reply_to: q1.rq, text: 'The thermostat is replaced and the oven holds its heat.' })
    expect((await getSessionRequest(q1.rq))?.status).toBe('replied')
    const rows = await cliTakes()
    const ended = await turnEnds(rows, `${RESULT}\n\n<walnut-card thread="${q1.thread}" state="answered"/>`)
    await vi.waitFor(async () => {
      expect(of(await threads(), q1.thread)!.messages.map((m) => m.answer?.text)).toEqual([RESULT, RESULT])
    }, { timeout: 20_000, interval: 300 })
    const t = of(await threads(), q1.thread)!
    // Filled by the result's own write (resultOfAsks), or first by the card line's summary once the
    // request's settle was read (handedSettledAt, thread-handed-settle.ts): either way no holding words stay.
    expect(t.messages.map((m) => !!m.answer?.interim)).toEqual([false, false])
    expect(heldOpen(t, t.messages[0]!)).toBe(false)
    expect(exchangesOf(t).map((x) => x.messages.length)).toEqual([2])
    const card = cardView(t, undefined, { reply: true })
    expect(card.asks).toEqual([])
    const q2 = t.messages[1]!.id
    expect((card.entries ?? []).map((e) => e.ackId)).toEqual([q2])
    await questionAfter(ended)
    // His Acknowledge of that box, through the route: both read, the card closes.
    const ack = await patch(q1.thread, { ack_answers: [{ id: q2, at: t.messages[1]!.answer!.at }] })
    expect(ack.status, await ack.clone().text()).toBe(200)
    const after = (await threads()).find((x) => x.id === q1.thread)
    expect(after === undefined || !!after.closed).toBe(true)
  }, 120_000)

  it('P1: the task sends only a progress note: the handed question keeps its holding words and waits', async () => {
    const q1 = await handedQuestion('Is the proofing cabinet warm enough?')
    await say('And how long should the rye proof?', q1.thread)
    await send(WORKER_SID, { to: flow.taskId, text: 'Progress: the cabinet sensor is being read now.', expect_reply: false })
    expect((await getSessionRequest(q1.rq))?.status).toBe('pending')
    const rows = await cliTakes()
    const ended = await turnEnds(rows, `Rye proofs for about 90 minutes.\n\n<walnut-card thread="${q1.thread}" state="answered"/>`)
    await vi.waitFor(async () => {
      expect(of(await threads(), q1.thread)!.messages[1]!.answer?.text).toContain('90 minutes')
    }, { timeout: 20_000, interval: 300 })
    const t = of(await threads(), q1.thread)!
    expect(t.messages[1]!.answer?.resultOfAsks).toBeUndefined()
    expect(t.messages[0]!.answer).toMatchObject({ text: HANDOFF, interim: true, handedTo: [worker], handedAsks: [q1.rq] })
    expect(heldOpen(t, t.messages[0]!)).toBe(true)
    expect((cardView(t, undefined, { reply: true }).asks ?? []).flatMap((x) => x.messages.map((m) => m.id))).toEqual([q1.id])
    await questionAfter(ended)
  }, 120_000)
})
