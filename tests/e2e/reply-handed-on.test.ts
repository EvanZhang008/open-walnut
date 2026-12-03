/**
 * A reply that only hands his request on is no answer to it, through the real turn end, chat read and
 * store (threads_reply_is_card, src/core/org/thread-handed-on.ts). With only the CLI faked
 * (tests/helpers/reply-card-flow.ts):
 *   1. the node lists a task on the thread in its turn (thread_update add_tasks) and its reply has no
 *      line: the whole reply read from the chat is holding words, with the task; his question still
 *      waits on the card; the result in a turn he did not start fills it; a follow-up given to the
 *      same task again is holding words too;
 *   2. a hand-off turn whose reply has a working line: the part is holding words, with the task;
 *   3. a plain answer turn: the answer, as before;
 *   4. the status answer of the hand-off's own turn says answered with the task's progress: his
 *      question still waits; the status answer of a later turn with the result fills it;
 *   5. the switch off: the reply is the answer, stored as before.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-handed-on', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardView } from '../../src/core/org/thread-view.js'
import { addTask } from '../../src/core/task-manager.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cliTakes, filedUnder, flow, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000a2502'
const ON = { threads_reminder: true, threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true }
const HANDOFF = 'I passed this to the fence task with your words; it reports back when the posts are in.'
const RESULT = 'The fence task is done: two metres of welded mesh, posts set in concrete on Monday.'
let worker = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden lead', project: 'Garden' })
  await setTag(true, ON)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  worker = (await addTask({ title: 'Build the orchard fence', project: 'Garden' })).task.id
}, 40_000)
afterAll(stopFlow)

async function threads(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads
}
/** The node's own write in its turn, as its thread_update op makes it. */
async function nodePatch(thread: string, body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${thread}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify(body),
  })
  expect(res.status, await res.clone().text()).toBe(200)
}
const tick = () => new Promise((r) => setTimeout(r, 20))

describe('a reply that hands his request on is no answer to it', () => {
  it('a hand-off turn with no line: holding words with the task, his question still waits; the result fills it', async () => {
    await say('Why is the orchard fence still not up?')
    const rows = await cliTakes()
    const fence = filedUnder(rows[0])
    await tick()
    await nodePatch(fence, { add_tasks: [worker] })
    await tick()
    const ended = await turnEnds(rows, HANDOFF)
    const endedAsked = questionAfter(ended)
    await vi.waitFor(async () => {
      expect(of(await threads(), fence)!.messages[0].answer).toMatchObject({ text: HANDOFF, interim: true, handedTo: [worker] })
    }, { timeout: 20_000, interval: 300 })
    const t = of(await threads(), fence)!
    expect(t.messages[0].answer!.part).toBeUndefined()
    // The card keeps his question waiting, with who has it.
    const view = cardView(t, undefined, { reply: true })
    expect(view.waiting.flatMap((x) => x.messages.map((m) => m.id))).toEqual([t.messages[0].id])
    await endedAsked
    // The task reported; the node's next turn (no message of his) gives the result with its line.
    const done = await noticeTurnEnds('The fence task replied: the posts are in.', `${RESULT}\n\n<walnut-card thread="${fence}" state="answered"/>`)
    const doneAsked = questionAfter(done)
    await vi.waitFor(async () => { expect(of(await threads(), fence)!.messages[0].answer?.text).toBe(RESULT) }, { timeout: 20_000, interval: 300 })
    const after = of(await threads(), fence)!
    expect(after.messages[0].answer).toMatchObject({ text: RESULT, part: true })
    expect(after.messages[0].answer!.interim).toBeUndefined()
    expect(after.messages[0].answer!.handedTo).toBeUndefined()
    expect(cardView(after, undefined, { reply: true }).entries?.map((e) => e.text)).toEqual([RESULT])
    await doneAsked
    // A follow-up given to the same task again (listed already): its reply is holding words too.
    await say('And the gate in that fence, who hangs it?', fence)
    const more = await cliTakes()
    await tick()
    await nodePatch(fence, { add_tasks: [worker] })
    await tick()
    const again = await turnEnds(more, 'The fence task hangs the gate too; I passed it on.')
    const againAsked = questionAfter(again)
    await vi.waitFor(async () => {
      expect(of(await threads(), fence)!.messages.at(-1)!.answer).toMatchObject({ interim: true, handedTo: [worker] })
    }, { timeout: 20_000, interval: 300 })
    expect(of(await threads(), fence)!.messages[0].answer?.text).toBe(RESULT)
    await againAsked
  }, 120_000)

  it('a hand-off turn with a working line: the part is holding words, with the task', async () => {
    await say('Separately: can the gate hinges be ordered this week?')
    const rows = await cliTakes()
    const gate = filedUnder(rows[0])
    await tick()
    await nodePatch(gate, { add_tasks: [worker] })
    await tick()
    const ended = await turnEnds(rows, `${HANDOFF}\n\n<walnut-card thread="${gate}" state="working" title="Gate hinges"/>`)
    const endedAsked = questionAfter(ended)
    await vi.waitFor(async () => {
      expect(of(await threads(), gate)!.messages[0].answer).toMatchObject({ text: HANDOFF, part: true, interim: true, handedTo: [worker] })
    }, { timeout: 20_000, interval: 300 })
    await endedAsked
  }, 60_000)

  it('a plain answer turn: the answer, as before', async () => {
    await say('Separately: which day is the farmers market?')
    const rows = await cliTakes()
    const market = filedUnder(rows[0])
    const REPLY = 'The farmers market is on Saturday morning.'
    const ended = await turnEnds(rows, REPLY)
    const endedAsked = questionAfter(ended)
    await vi.waitFor(async () => { expect(of(await threads(), market)!.messages[0].answer?.text).toBe(REPLY) }, { timeout: 20_000, interval: 300 })
    const a = of(await threads(), market)!.messages[0].answer!
    expect(a.interim).toBeUndefined()
    expect(a.handedTo).toBeUndefined()
    await endedAsked
  }, 60_000)

  it('the status answer of the hand-off\'s own turn never fills it; the status answer of a later turn does', async () => {
    await say('Separately: why is the hen house door still loose?')
    const rows = await cliTakes()
    const hens = filedUnder(rows[0])
    await tick()
    await nodePatch(hens, { add_tasks: [worker] })
    await tick()
    const ref = (prompt: string) => new RegExp(`\\b(t\\d+) "[^"]*hen house[^"]*"`).exec(prompt)?.[1] ?? 'none'
    const PROGRESS = 'The fence task took the hen house door too.'
    const BOLT = 'The hen house door has a new bolt and closes tight.'
    flow.statusAnswer = (prompt: string) => `FOR_USER_STATE: working\nFOR_USER_NOW: The door is with the fence task.\nFOR_USER_THREAD: ${ref(prompt)} | answered | ${PROGRESS}`
    const ended = await turnEnds(rows, HANDOFF)
    const endedAsked = questionAfter(ended)
    // Its status question may come before the chat's read files the reply (the order production saw).
    await vi.waitFor(async () => { expect(of(await threads(), hens)!.messages[0].answer).toMatchObject({ text: HANDOFF, interim: true }) }, { timeout: 20_000, interval: 300 })
    const asked1 = await endedAsked
    expect(ref(asked1.prompt)).not.toBe('none')
    // That turn's own status line wrote its words, and his question still waits on the hand-off.
    await vi.waitFor(async () => { expect(of(await threads(), hens)!.reply).toBe(PROGRESS) }, { timeout: 20_000, interval: 300 })
    expect(of(await threads(), hens)!.messages[0].answer).toMatchObject({ text: HANDOFF, interim: true, handedTo: [worker] })
    // The task reported; the node's next turn says it with no line, its status answer gives the result.
    flow.statusAnswer = (prompt: string) => `FOR_USER_STATE: working\nFOR_USER_NOW: Garden work goes on.\nFOR_USER_THREAD: ${ref(prompt)} | answered | ${BOLT}`
    const done = await noticeTurnEnds('The fence task replied: the hen house door is fixed.', BOLT)
    const doneAsked = questionAfter(done)
    const asked2 = await doneAsked
    expect(ref(asked2.prompt)).not.toBe('none')
    await vi.waitFor(async () => { expect(of(await threads(), hens)!.messages[0].answer?.text).toBe(BOLT) }, { timeout: 20_000, interval: 300 })
    expect(of(await threads(), hens)!.messages[0].answer!.interim).toBeUndefined()
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the garden.'
  }, 90_000)

  it('the switch off: a hand-off turn\'s reply is the answer, stored as before', async () => {
    await setTag(true, { ...ON, threads_reply_is_card: false })
    await vi.waitFor(() => { expect(replyIsCardNow()).toBe(false) }, { timeout: 5000 })
    await say('Separately: who mends the shed roof?')
    const rows = await cliTakes()
    const shed = filedUnder(rows[0])
    await tick()
    await nodePatch(shed, { add_tasks: [worker] })
    await tick()
    await turnEnds(rows, HANDOFF)
    await vi.waitFor(async () => { expect(of(await threads(), shed)!.messages.at(-1)!.answer?.text).toBe(HANDOFF) }, { timeout: 20_000, interval: 300 })
    const a = of(await threads(), shed)!.messages.at(-1)!.answer!
    expect(a.interim).toBeUndefined()
    expect(a.handedTo).toBeUndefined()
  }, 60_000)
})
