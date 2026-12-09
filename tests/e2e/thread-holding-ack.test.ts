/**
 * Holding words he can read get their own Acknowledge, on a real server with only the CLI faked
 * (experiment threads_holding_ack, with threads_card_boxes and the reply as the card; 2026-12-07,
 * the user, paraphrased: the first response is his to read and acknowledge, the final result is
 * what he waits for). The three shapes the reported cards had, each made through the real turn end,
 * chat read and store (tests/helpers/reply-card-flow.ts):
 *   1. a reply with words for him under a working line: listed for him in the results group with an
 *      Acknowledge (the one-thread read too); the node's ack_answer of them is refused (he_has_it,
 *      thread-answer-facts.ts heldForHisAct) and they stay unread; his Acknowledge reads the words, the card is in
 *      Working and not closed; the final answer, in a turn he did not start, is his to read again;
 *   2. a reply that hands his question to a task, with words of its own: his to read the same way;
 *      his follow-up typed in their box reads those words, and his new question waits; his
 *      Acknowledge of such words leaves the card in Waiting, the result still owed;
 *   3. two messages that one holding part answers: one box, one Acknowledge reads both;
 *   4. a short holding line (words are words, 2026-12-08): his to read with its Acknowledge; his press
 *      leaves the card to Working;
 *   5. the switch off: the same data reads as today;
 *   6. the moment the switch came on is recorded in config.yaml (`experimental_on`) by the server:
 *      off takes it away, on again records a later one, and words filed before it read as read;
 *   7. the overdue "no reply" notice: listed for him but drawn where the work stands (Working), never in
 *      the results group, no Acknowledge, its box "No answer yet" (nothing there has words of the node).
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-holding-ack', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { holdingAckNow, holdingAckSince } from '../../src/core/org/holding-ack-switch.js'
import { cardView, exchangesOf, seenFrom } from '../../src/core/org/thread-view.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { userStateOf } from '../../src/core/org/org-tree.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { WALNUT_HOME } from '../../src/constants.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model.js'
import { cliTakes, filedUnder, flow, noticeTurnEnds, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000b0801'
const WORKER_SID = '5e55104a-0000-4000-8000-0000000b0802'
const ON = { threads_reminder: true, threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_boxes: true, threads_holding_ack: true, threads_box_input: true, threads_working_by_task: true }
// threads_working_by_task: the list route names each thread's group (`group`, thread-group-fields.ts) only with it on.
const LONG = 'The north bed gets the tomatoes and the beans: the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking which compost the farm shop has in stock this week.'
const HANDED = 'The pond pump question went to the pump task with your words: it will say whether the filter or the impeller is worn, and order the part that is worn.'
const RESULT = 'The farm shop has peat-free compost in 50 litre bags; two are set aside for you until Friday.'
const BARE = 'On it, back with the paint shade shortly.'
let worker = ''

type Listed = OrgThread & { shown: boolean; counted: boolean; group?: string; stands?: string }
async function listed(id: string): Promise<Listed> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Listed[] }).threads.find((t) => t.id === id)!
}
async function one(id: string): Promise<Listed> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { thread: Listed }).thread
}
async function ack(id: string, items: Array<{ id: string; at: string }>): Promise<void> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ack_answers: items }) })
  expect(res.status, await res.clone().text()).toBe(200)
}
/** The node's own write in its turn, as its thread_update op makes it. */
async function nodePatch(thread: string, body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${thread}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify(body) })
  expect(res.status, await res.clone().text()).toBe(200)
}
/** He types a Follow up in one box of the card (the phone's send route naming the box). */
async function sayInBox(text: string, threadId: string, re: string, at: string): Promise<void> {
  const res = await fetch(`${flow.base}/api/v1/sessions/${flow.sid}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, threadId, threadRe: re, threadReAt: at }) })
  expect(res.status, await res.clone().text()).toBe(202)
}
/** The moment config.yaml records for the switch, as the page reads it. */
async function recorded(): Promise<string | undefined> {
  const res = await fetch(`${flow.base}/api/config`)
  return ((await res.json()) as { config: { experimental_on?: Record<string, string> } }).config.experimental_on?.threads_holding_ack
}
/** The boxes his card draws, read as the web reads them. */
const boxes = (t: OrgThread) => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), false, Date.now()).open.map((b) => ({ kind: b.kind, messages: b.messages.map((m) => m.id), ack: b.ack?.id ?? null }))
/** The holding boxes behind Earlier, by his first message. */
const earlierOf = (t: OrgThread) => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), false, Date.now()).earlier.filter((b) => b.kind === 'holding').map((b) => b.messages[0]!.id)
const tick = () => new Promise((r) => setTimeout(r, 20))

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden lead', project: 'Garden' })
  await setTag(true, ON)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(holdingAckNow()).toBe(true) }, { timeout: 5000 })
  // The server records the moment it came on, and the page reads that one.
  await vi.waitFor(async () => { expect(await recorded()).toBe(holdingAckSince()) }, { timeout: 5000 })
  expect(Number.isFinite(Date.parse(holdingAckSince() ?? ''))).toBe(true)
  worker = (await addTask({ title: 'Fix the pond pump', project: 'Garden' })).task.id
  await createSessionRecord(WORKER_SID, worker, 'Garden', WALNUT_HOME)
  await updateSessionRecord(WORKER_SID, { process_status: 'idle' })
  await updateTaskRaw(worker, { phase: 'IN_PROGRESS', session_id: WORKER_SID }, { source: 'test' })
  // The pump task waits (its session is idle), said in its own status, so the groups a thread with it
  // reads (threads_working_by_task: Working only while a task it is with works) are the same on every run.
  await updateTaskRaw(worker, { user_status: { state: 'waiting', source: 'session' } } as never, { source: 'test' })
  expect(userStateOf(await getTask(worker))).toBe('waiting')
}, 40_000)
afterAll(stopFlow)

describe('holding words he can read get their own Acknowledge', () => {
  let beds = ''
  let pump = ''

  it('a reply with words for him under a working line: in the results group with an Acknowledge, in the list and the one-thread read', async () => {
    await say('Where do the tomatoes go this year?')
    const rows = await cliTakes()
    beds = filedUnder(rows[0]!)
    const asked = questionAfter(await turnEnds(rows, `${LONG}\n\n<walnut-card thread="${beds}" state="working"/>`))
    await vi.waitFor(async () => { expect((await listed(beds)).messages[0]!.answer).toMatchObject({ text: LONG, part: true, interim: true }) }, { timeout: 20_000, interval: 300 })
    await asked
    const t = await listed(beds)
    expect(t).toMatchObject({ state: 'working', shown: true, counted: true, group: 'read', stands: 'working' })
    expect(await one(beds)).toMatchObject({ shown: true })
    expect(boxes(t)).toEqual([{ kind: 'holding', messages: [t.messages[0]!.id], ack: t.messages[0]!.id }])
  }, 60_000)

  it("the node's ack_answer naming only those words is refused (he_has_it): the box stays unread with its Acknowledge", async () => {
    const t = await listed(beds)
    const q = t.messages[0]!
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${beds}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify({ ack_answers: [{ id: q.id, at: q.answer!.at }] }) })
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error?: { code?: string } }).error?.code).toBe('he_has_it')
    const after = await listed(beds)
    expect(after.messages[0]!.readAt).toBeUndefined()
    expect(after).toMatchObject({ shown: true, group: 'read' })
    expect(boxes(after)).toEqual([{ kind: 'holding', messages: [q.id], ack: q.id }])
  }, 30_000)

  it("the node's write naming only those words with a state beside it: the state is written, the words are told as skipped and stay unread", async () => {
    const q = (await listed(beds)).messages[0]!
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${beds}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify({ state: 'working', ack_answers: [{ id: q.id, at: q.answer!.at }] }) })
    expect(res.status, await res.clone().text()).toBe(200)
    expect(((await res.json()) as { skipped?: unknown }).skipped).toEqual([{ id: q.id, code: 'he_has_it' }])
    const after = await listed(beds)
    expect(after.messages[0]!.readAt).toBeUndefined()
    expect(boxes(after)).toEqual([{ kind: 'holding', messages: [q.id], ack: q.id }])
  }, 30_000)

  it('his Acknowledge reads the words: Working, not closed, no Acknowledge left; the final answer is his to read again', async () => {
    const t = await listed(beds)
    const q = t.messages[0]!
    await ack(beds, [{ id: q.id, at: q.answer!.at }])
    const after = await listed(beds)
    expect(after.closed).toBeFalsy()
    expect(after.messages[0]!.readAt).toBe(seenFrom(q.answer!))
    expect(after).toMatchObject({ state: 'working', shown: false, counted: false, group: 'working' })
    expect(await one(beds)).toMatchObject({ shown: false })
    expect(boxes(after)).toEqual([{ kind: 'holding', messages: [q.id], ack: null }])
    const asked = questionAfter(await noticeTurnEnds('The compost check is done.', `${RESULT}\n\n<walnut-card thread="${beds}" state="answered"/>`))
    await vi.waitFor(async () => { expect((await listed(beds)).messages[0]!.answer?.text).toBe(RESULT) }, { timeout: 20_000, interval: 300 })
    await asked
    const done = await listed(beds)
    expect(done.messages[0]!.answer?.interim).toBeUndefined()
    expect(done).toMatchObject({ state: 'answered', shown: true, counted: true, group: 'read' })
    expect(boxes(done)).toEqual([{ kind: 'answer', messages: [q.id], ack: q.id }])
  }, 60_000)

  it('a hand-off with words of its own: his to read; his follow-up typed in their box reads them', async () => {
    await say('Why is the pond pump so loud?')
    const rows = await cliTakes()
    pump = filedUnder(rows[0]!)
    await tick()
    await nodePatch(pump, { add_tasks: [worker] })
    await tick()
    const asked = questionAfter(await turnEnds(rows, `${HANDED}\n\n<walnut-card thread="${pump}" state="working"/>`))
    await vi.waitFor(async () => { expect((await listed(pump)).messages[0]!.answer).toMatchObject({ text: HANDED, interim: true, handedTo: [worker] }) }, { timeout: 20_000, interval: 300 })
    await asked
    const t = await listed(pump)
    expect(t).toMatchObject({ shown: true, counted: true, group: 'read' })
    expect(boxes(t)).toEqual([{ kind: 'holding', messages: [t.messages[0]!.id], ack: t.messages[0]!.id }])
    // His follow-up, typed in their box, answered by a bare working line.
    const q = t.messages[0]!
    await sayInBox('Can it run at night until then?', pump, q.id, q.answer!.at)
    const more = await cliTakes()
    const asked2 = questionAfter(await turnEnds(more, `${BARE}\n\n<walnut-card thread="${pump}" state="working"/>`))
    await vi.waitFor(async () => { expect((await listed(pump)).messages).toHaveLength(2) }, { timeout: 20_000, interval: 300 })
    await vi.waitFor(async () => { expect((await listed(pump)).messages[1]!.answer).toMatchObject({ interim: true }) }, { timeout: 20_000, interval: 300 })
    await asked2
    const after = await listed(pump)
    expect(after.messages[0]!.readAt).toBe(seenFrom(q.answer!))
    expect(exchangesOf(after)[0]!.known).toBe(true)
    // The short working line under his new question is words of the node: his to read, its own
    // Acknowledge (2026-12-08, words are words), so the card is in the results group.
    const second = after.messages[1]!
    expect(after).toMatchObject({ shown: true, counted: true, state: 'working', group: 'read' })
    // The hand-off's words he read wait for their result behind Earlier (a results card draws open only
    // what has a button): the open box is the new line's, with its Acknowledge.
    expect(boxes(after).map((b) => b.ack)).toEqual([second.id])
    expect(earlierOf(after)).toEqual([q.id])
    // His press: the card is with the pump task, which is not working now, so it reads Waiting
    // (threads_working_by_task), out of his sight, not closed.
    await ack(pump, [{ id: second.id, at: second.answer!.at }])
    const pressed = await listed(pump)
    expect(pressed.closed).toBeFalsy()
    expect(pressed).toMatchObject({ shown: false, counted: false, state: 'working', group: 'waiting' })
    // Nothing unread now: both waiting boxes are open again, what the card is about.
    expect(boxes(pressed).map((b) => b.ack)).toEqual([null, null])
    expect(earlierOf(pressed)).toEqual([])
  }, 90_000)

  it('his Acknowledge of a hand-off\'s words: Waiting, the result still owed, not closed', async () => {
    await say('Does the gate hinge need replacing?')
    const rows = await cliTakes()
    const gate = filedUnder(rows[0]!)
    await tick()
    await nodePatch(gate, { add_tasks: [worker] })
    await tick()
    const asked = questionAfter(await turnEnds(rows, `${HANDED.replace('pond pump', 'gate hinge')}\n\n<walnut-card thread="${gate}" state="working"/>`))
    await vi.waitFor(async () => { expect((await listed(gate)).messages[0]!.answer).toMatchObject({ interim: true, handedTo: [worker] }) }, { timeout: 20_000, interval: 300 })
    await asked
    const t = await listed(gate)
    expect(t).toMatchObject({ shown: true, group: 'read' })
    const q = t.messages[0]!
    await ack(gate, [{ id: q.id, at: q.answer!.at }])
    const after = await listed(gate)
    expect(userStateOf(await getTask(worker))).toBe('waiting')
    expect(after.closed).toBeFalsy()
    expect(after.messages[0]!.readAt).toBe(seenFrom(q.answer!))
    expect(after).toMatchObject({ state: 'pending', shown: false, counted: false, group: 'waiting' })
  }, 60_000)

  it('two messages one holding part answers: one box, one Acknowledge reads both', async () => {
    await say('What goes in the herb bed?')
    const first = (await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)).json() as { threads: Listed[] }).threads
    const herbs = first.find((x) => x.messages.some((m) => m.text === 'What goes in the herb bed?'))!.id
    await say('and does mint need its own pot?', herbs)
    const rows = await cliTakes()
    expect(rows.length).toBe(2)
    const asked = questionAfter(await turnEnds(rows, `${LONG.replace('tomatoes and the beans', 'thyme, sage and parsley')}\n\n<walnut-card thread="${herbs}" state="working"/>`))
    await vi.waitFor(async () => {
      const t = await listed(herbs)
      expect(t.messages.map((m) => m.answer?.interim)).toEqual([true, true])
    }, { timeout: 20_000, interval: 300 })
    await asked
    const t = await listed(herbs)
    const [a, b] = t.messages
    expect(boxes(t)).toEqual([{ kind: 'holding', messages: [a!.id, b!.id], ack: b!.id }])
    expect(t).toMatchObject({ shown: true, group: 'read' })
    await ack(herbs, [{ id: b!.id, at: b!.answer!.at }])
    const after = await listed(herbs)
    expect(after.messages.map((m) => m.readAt)).toEqual([seenFrom(b!.answer!), seenFrom(b!.answer!)])
    expect(after).toMatchObject({ shown: false, group: 'working' })
  }, 60_000)

  it('a short holding line: his to read with its Acknowledge; his press leaves the card to Working', async () => {
    await say('Paint the shed door green')
    const rows = await cliTakes()
    const shed = filedUnder(rows[0]!)
    const asked = questionAfter(await turnEnds(rows, `${BARE}\n\n<walnut-card thread="${shed}" state="working"/>`))
    await vi.waitFor(async () => { expect((await listed(shed)).messages[0]!.answer).toMatchObject({ interim: true }) }, { timeout: 20_000, interval: 300 })
    await asked
    const t = await listed(shed)
    const q = t.messages[0]!
    expect(t).toMatchObject({ state: 'working', shown: true, counted: true, group: 'read', stands: 'working' })
    expect(boxes(t)).toEqual([{ kind: 'holding', messages: [q.id], ack: q.id }])
    await ack(shed, [{ id: q.id, at: q.answer!.at }])
    const after = await listed(shed)
    expect(after.closed).toBeFalsy()
    expect(after).toMatchObject({ state: 'working', shown: false, counted: false, group: 'working' })
    expect(boxes(after)).toEqual([{ kind: 'holding', messages: [q.id], ack: null }])
  }, 60_000)

  it('the switch off: a hand-off with words reads as today, out of his sight', async () => {
    await say('Is the hose long enough for the far bed?')
    const rows = await cliTakes()
    const hose = filedUnder(rows[0]!)
    await tick()
    await nodePatch(hose, { add_tasks: [worker] })
    await tick()
    const asked = questionAfter(await turnEnds(rows, `${HANDED.replace('pond pump', 'hose')}\n\n<walnut-card thread="${hose}" state="working"/>`))
    await vi.waitFor(async () => { expect((await listed(hose)).messages[0]!.answer).toMatchObject({ interim: true, handedTo: [worker] }) }, { timeout: 20_000, interval: 300 })
    await asked
    expect(await listed(hose)).toMatchObject({ shown: true, group: 'read' })
    const first = holdingAckSince()!
    await setTag(true, { ...ON, threads_holding_ack: false })
    await vi.waitFor(() => { expect(holdingAckNow()).toBe(false) }, { timeout: 5000 })
    // Off takes the moment away.
    await vi.waitFor(async () => { expect(await recorded()).toBeUndefined() }, { timeout: 5000 })
    const off = await listed(hose)
    // Working by the node's word, with a task that is not working now: Waiting (threads_working_by_task), as before.
    expect(off).toMatchObject({ shown: false, counted: false, state: 'working', group: 'waiting' })
    await setTag(true, ON)
    await vi.waitFor(() => { expect(holdingAckNow()).toBe(true) }, { timeout: 5000 })
    // On again: a later moment, so the words filed while it was off (before it) read as read.
    await vi.waitFor(async () => { expect(await recorded()).toBe(holdingAckSince()) }, { timeout: 5000 })
    expect(Date.parse(holdingAckSince()!)).toBeGreaterThan(Date.parse(first))
    const again = await listed(hose)
    expect(exchangesOf(again)[0]!.known).toBe(true)
    expect(again).toMatchObject({ shown: false, counted: false })
  }, 60_000)

  it('the overdue "no reply" notice: listed, drawn in Working where the work stands, never the results group', async () => {
    // Last: his message stays with no reply (the turn never ends) and the clock is moved past the reminder.
    await say('When do the bulbs go in?')
    const rows = await cliTakes()
    const bulbs = filedUnder(rows[0]!)
    const fresh = await listed(bulbs)
    expect(fresh).toMatchObject({ shown: false, counted: false, group: 'working' })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 3600_000 })
    try {
      const t = await listed(bulbs)
      expect(t).toMatchObject({ state: 'new', shown: true, counted: false, group: 'working' })
      expect(boxes(t)).toEqual([{ kind: 'waiting', messages: [t.messages[0]!.id], ack: null }])
    } finally { vi.useRealTimers() }
  }, 60_000)
})
