/**
 * A reply that only hands his request on is no answer to it, through the real turn end, chat read and
 * store (threads_reply_is_card, src/core/org/thread-handed-on.ts). With only the CLI faked
 * (tests/helpers/reply-card-flow.ts):
 *   1. the node lists a task on the thread in its turn (thread_update add_tasks) and its reply has no
 *      line: the whole reply read from the chat is holding words, with the task; his question still
 *      waits on the card; the result in a turn he did not start fills it; a follow-up given to the
 *      same task again is holding words too;
 *   2. a turn that handed on with a working line: the part is the hand-off's row, with the task, and
 *      never the card's description (its line writes the state and the latest line);
 *   3. a plain answer turn: the answer, as before;
 *   4. the incident's turn-2 order (review round 1, M1): his new message opens its own thread, the
 *      node hands it on with task_send naming that thread, and the turn's only line merges it into
 *      the older thread; the chat's read files the reply on the older thread: still holding words,
 *      and the next result fills that question; the same for every line that can carry the words (2026-12-12,
 *      one case each): a worded merge line or words with no line across two messages of the turn, a merge done by
 *      thread_update before the turn's end, a later turn's merge while the task works, a thread still queued at the
 *      turn's end; message by message (one not handed on keeps its answer); a decision line the merge leaves behind
 *      keeps its reading; merge words where nothing was handed on stay his answer;
 *   5. a status answer never fills a hand-off, whatever its state (2026-12-03: a status answer writes
 *      the state and the latest line only): the worker's "60% done" wakes the node, whose status
 *      answer says answered with the progress, then the worker finishes and the next status answer
 *      gives the result: still held both times; the node's reply with the result above its line fills it;
 *   6. no hand-off is noted for a guessed link, a letter's or Walnut's own write (S2): the reply is
 *      his answer;
 *   7. the server's reader of the handed work follows the task store (review round 2, F1);
 *   8. the switch off: the reply is the answer, stored as before.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-handed-on', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { handedWorkNow } from '../../src/core/org/thread-at-work.js'
import { cardView } from '../../src/core/org/thread-view.js'
import { addTask, completeTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { patchThread } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cardOf, cliAnswers, cliTakes, flow, mergesThread, noticeTurnEnds, of, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds, turnEndsBeforeRowsLeave } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000a2502'
const WORKER_SID = '5e55104a-0000-4000-8000-0000000a2503'
const ON = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true }
const HANDOFF = 'I passed this to the fence task with your words; it reports back when the posts are in.'
const RESULT = 'The fence task is done: two metres of welded mesh, posts set in concrete on Monday.'
let worker = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden lead', project: 'Garden' })
  await setTag(true, ON)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  worker = (await addTask({ title: 'Build the orchard fence', project: 'Garden' })).task.id
  // The worker has a session (idle), so a task_send to it is delivered.
  await createSessionRecord(WORKER_SID, worker, 'Garden', WALNUT_HOME)
  await updateSessionRecord(WORKER_SID, { process_status: 'idle' })
  await updateTaskRaw(worker, { phase: 'IN_PROGRESS', session_id: WORKER_SID }, { source: 'test' })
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
let sends = 0
/** The node hands work to a task (task_send), naming `thread` or none; each send says something else (a repeat is refused). */
async function nodeSends(to: string, thread?: string): Promise<void> {
  sends += 1
  const res = await fetch(`${flow.base}/api/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
    body: JSON.stringify({ to, title: `His ask, part ${sends}`, text: `He asked for this: please look into part ${sends} of the garden list.`, ...(thread ? { thread } : {}) }),
  })
  expect(res.status, await res.clone().text()).toBe(202)
}

let post = 0
type Rows = Awaited<ReturnType<typeof cliTakes>>
/**
 * His older thread with the task listed and a working line, then his newer message on a thread of its own (`prov`),
 * and with `alsoOnOlder` one more message of his on the older thread in the same turn, not handed on.
 */
async function olderAndNewer(opts: { alsoOnOlder?: true } = {}): Promise<{ post: number; older: string; prov: string; q2: string; rows2: Rows; alsoOnOlder?: string }> {
  post += 1
  await say(`Separately: is the orchard gate post ${post} still loose?`)
  const rows1 = await cliTakes()
  const older = await cardOf(rows1[0])
  await tick()
  await nodePatch(older, { add_tasks: [worker] })
  await questionAfter(await turnEnds(rows1, `The fence task looks at the post.\n\n<walnut-card thread="${older}" state="working" title="Gate post ${post}"/>`))
  const more = opts.alsoOnOlder ? `Is the latch on post ${post} broken too?` : undefined
  if (more) await say(more, older)
  const newer = `The hens squeezed past post ${post} again this morning.`
  await say(newer)
  const rows2 = await cliTakes()
  const prov = (await holderByText(newer))!.t.id
  expect(prov).not.toBe(older)
  const q2 = (await holderByText(newer))!.m.id
  const extra = more ? (await holderByText(more))!.m.id : undefined
  return { post, older, prov, q2, rows2, ...(extra ? { alsoOnOlder: extra } : {}) }
}
async function holderByText(text: string) {
  return (await threads()).flatMap((t) => t.messages.filter((m) => m.text === text).map((m) => ({ t, m })))[0]
}
async function holderOf(id: string) {
  return (await threads()).flatMap((t) => t.messages.filter((m) => m.id === id).map((m) => ({ t, m })))[0]
}
/** The node hands the work of `thread` to the worker (task_send naming it). */
async function handsOn(thread: string): Promise<void> {
  await tick()
  await nodeSends(worker, thread)
  await tick()
}
/** The turn that took `rows` ends on `msgs`: one message, or two of one turn. */
async function ends(rows: Rows, msgs: string[]): Promise<void> {
  if (msgs.length === 1) { await questionAfter(await turnEnds(rows, msgs[0]!)); return }
  await streamMessage(msgs[0]!, rows)
  await stopHook(msgs[0]!.slice(-400))
  await streamMessage(msgs[1]!)
  await questionAfter(await resultEnds(rows, msgs[1]!))
}
/** His message `id` holds the hand-off's words, with the worker, on `on` when given. */
async function heldOn(id: string, on?: string): Promise<void> {
  await vi.waitFor(async () => {
    const h = await holderOf(id)
    if (on) expect(h?.t.id).toBe(on)
    expect(h?.m.answer?.text ?? '').toContain('fence task')
    expect(h?.m.answer).toMatchObject({ interim: true, handedTo: [worker] })
  }, { timeout: 15_000, interval: 300 })
}

describe('a reply that hands his request on is no answer to it', () => {
  it('a hand-off turn with no line: holding words with the task, his question still waits; the result fills it', async () => {
    await say('Why is the orchard fence still not up?')
    const rows = await cliTakes()
    const fence = await cardOf(rows[0])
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

  it('a turn that handed on, with a working line: the part is the hand-off\'s row, never the description', async () => {
    await say('Separately: can the gate hinges be ordered this week?')
    const rows = await cliTakes()
    const gate = await cardOf(rows[0])
    await tick()
    await nodePatch(gate, { add_tasks: [worker] })
    await tick()
    const ended = await turnEnds(rows, `${HANDOFF}\n\n<walnut-card thread="${gate}" state="working" title="Gate hinges"/>`)
    const endedAsked = questionAfter(ended)
    await vi.waitFor(async () => {
      expect(of(await threads(), gate)!.messages[0].answer).toMatchObject({ text: HANDOFF, part: true, interim: true, handedTo: [worker] })
    }, { timeout: 20_000, interval: 300 })
    // The hand-off's words are its row under his message, never the card's description: the line wrote its state and latest line.
    const t = of(await threads(), gate)!
    expect(t.reply ?? '').not.toContain('fence task')
    expect(t.latest).toContain('fence task')
    await endedAsked
  }, 60_000)

  it('a plain answer turn: the answer, as before', async () => {
    await say('Separately: which day is the farmers market?')
    const rows = await cliTakes()
    const market = await cardOf(rows[0])
    const REPLY = 'The farmers market is on Saturday morning.'
    const ended = await turnEnds(rows, REPLY)
    const endedAsked = questionAfter(ended)
    await vi.waitFor(async () => { expect(of(await threads(), market)!.messages[0].answer?.text).toBe(REPLY) }, { timeout: 20_000, interval: 300 })
    const a = of(await threads(), market)!.messages[0].answer!
    expect(a.interim).toBeUndefined()
    expect(a.handedTo).toBeUndefined()
    await endedAsked
  }, 60_000)

  it('the incident\'s turn-2 order: task_send names his new thread, the only line merges it, the read files the reply on the older one', async () => {
    await say('Why is the orchard gate open again?')
    const rows1 = await cliTakes()
    const older = await cardOf(rows1[0])
    await tick()
    await nodePatch(older, { add_tasks: [worker] })
    const ended1 = await turnEnds(rows1, `The fence task looks at the gate.\n\n<walnut-card thread="${older}" state="working" title="Orchard gate"/>`)
    await questionAfter(ended1)
    // His new message opens a thread of its own; the node gives it to the task naming that thread.
    await say('The hens got out through it again last night.')
    const rows2 = await cliTakes()
    const prov = await cardOf(rows2[0])
    expect(prov).not.toBe(older)
    const q2 = of(await threads(), prov)!.messages[0].id
    await tick()
    await nodeSends(worker, prov)
    await tick()
    // The turn's only line merges it into the older thread.
    await mergesThread(prov, older)
    const ended2 = await turnEnds(rows2, `${HANDOFF}\n\n<walnut-card thread="${prov}" merge="${older}"/>`)
    const asked2 = questionAfter(ended2)
    await vi.waitFor(async () => {
      const m = (await threads()).flatMap((t) => t.messages).find((x) => x.id === q2)
      expect(m?.answer).toMatchObject({ text: HANDOFF, interim: true, handedTo: [worker] })
    }, { timeout: 20_000, interval: 300 })
    const on = (await threads()).find((t) => t.messages.some((m) => m.id === q2))!
    expect(on.id).toBe(older)
    expect(cardView(on, undefined, { reply: true }).waiting.flatMap((x) => x.messages.map((m) => m.id))).toContain(q2)
    await asked2
    // The task reported; the node's next turn gives the result: it fills his newer question.
    const done = await noticeTurnEnds('The fence task replied: the gate latch is fixed.', `${RESULT}\n\n<walnut-card thread="${older}" state="answered"/>`)
    const doneAsked = questionAfter(done)
    await vi.waitFor(async () => {
      const m = (await threads()).flatMap((t) => t.messages).find((x) => x.id === q2)
      expect(m?.answer).toMatchObject({ text: RESULT, part: true })
      expect(m?.answer?.interim).toBeUndefined()
    }, { timeout: 20_000, interval: 300 })
    await doneAsked
  }, 120_000)

  // 2026-12-12: whatever line carries a hand-off turn's words to his message, they are the hand-off's holding words
  // (reply-part-answers.ts partHandOff). His older thread lists the task; his newer message opens a thread of its own,
  // the node hands it on naming that thread, and merges it into the older one by its call: the reply's merge line merges nothing more. "a merge line alone" is the
  // incident case above.
  it('carrier: a worded merge line, then a message with no line', async () => {
    const x = await olderAndNewer()
    await handsOn(x.prov)
    await mergesThread(x.prov, x.older)
    await ends(x.rows2, [`${HANDOFF}\n\n<walnut-card thread="${x.prov}" merge="${x.older}"/>`, 'The beans by the gate are up too.'])
    await heldOn(x.q2, x.older)
  }, 90_000)

  it('carrier: words with no line, then a wordless merge line', async () => {
    const x = await olderAndNewer()
    await handsOn(x.prov)
    await mergesThread(x.prov, x.older)
    await ends(x.rows2, [HANDOFF, `<walnut-card thread="${x.prov}" merge="${x.older}"/>`])
    await heldOn(x.q2, x.older)
  }, 90_000)

  it('carrier: a merge the node made by thread_update before the turn\'s end, then its worded merge line', async () => {
    const x = await olderAndNewer()
    await handsOn(x.prov)
    const store = await import('../../src/core/org/threads-store.js')
    await store.mergeThread(flow.taskId, x.prov, x.older, `task:${flow.taskId}` as const)
    await ends(x.rows2, [`${HANDOFF}\n\n<walnut-card thread="${x.prov}" merge="${x.older}"/>`])
    await heldOn(x.q2, x.older)
  }, 90_000)

  it('neighbour (the carrier rule: tests/core/org/handed-on-answer.test.ts F2): a decision line the merge leaves behind keeps its reading, never holding words', async () => {
    const x = await olderAndNewer()
    await handsOn(x.prov)
    const ASK = 'The fence task has two latches in stock for the gate.'
    // Two messages: the decision line, then the merge line (the merge leaves the decision line behind: carrierOf).
    await mergesThread(x.prov, x.older)
    await ends(x.rows2, [`${ASK}\n\n<walnut-card thread="${x.prov}" state="needs" ask="Which latch for the gate?" options="Spring latch (recommended); Drop bolt" kind="user_own" why="his own gate and his own choice"/>`, `<walnut-card thread="${x.prov}" merge="${x.older}"/>`])
    await vi.waitFor(async () => {
      const h = await holderOf(x.q2)
      expect(h?.t.id).toBe(x.older)
      const a = h?.m.answer
      expect(a?.text ?? '').toContain('two latches')
      expect(a?.interim, JSON.stringify(a)).toBeUndefined()
      expect(a?.handedTo).toBeUndefined()
    }, { timeout: 15_000, interval: 300 })
  }, 90_000)

  it('per message: of two messages the merge line\'s words answer, only the one handed on holds them', async () => {
    const x = await olderAndNewer({ alsoOnOlder: true })
    await handsOn(x.prov)
    await mergesThread(x.prov, x.older)
    await ends(x.rows2, [`Post ${x.post} is fine, the latch was only stiff. ${HANDOFF}\n\n<walnut-card thread="${x.prov}" merge="${x.older}"/>`])
    await heldOn(x.q2, x.older)
    const mine = (await holderOf(x.alsoOnOlder!))!
    expect(mine.t.id).toBe(x.older)
    expect(mine.m.answer?.text ?? '').toContain('only stiff')
    expect(mine.m.answer?.interim).toBeUndefined()
    expect(mine.m.answer?.handedTo).toBeUndefined()
  }, 90_000)

  it('a later turn\'s worded merge while the task still works: still holding words', async () => {
    const x = await olderAndNewer()
    await handsOn(x.prov)
    await ends(x.rows2, [`${HANDOFF}\n\n<walnut-card thread="${x.prov}" state="working" title="Hens"/>`])
    await heldOn(x.q2, x.prov)
    await mergesThread(x.prov, x.older)
    const merged = await noticeTurnEnds('The fence task wrote: still on it.', `I put the hens note with the gate post, where the fence task has it.\n\n<walnut-card thread="${x.prov}" merge="${x.older}"/>`)
    await questionAfter(merged)
    await vi.waitFor(async () => {
      const h = await holderOf(x.q2)
      expect(h?.t.id).toBe(x.older)
      expect(h?.m.answer?.text ?? '').toContain('hens note')
      expect(h?.m.answer).toMatchObject({ interim: true, handedTo: [worker] })
    }, { timeout: 15_000, interval: 300 })
  }, 120_000)

  it('neighbour (heldBackAnswers: tests/core/org/handed-on-answer.test.ts F4): a thread still queued at the turn\'s end, a hand-off\'s words are its row', async () => {
    await setTag(true, { ...ON, threads_card_stream: true })
    try {
      await say('Separately: who clears the ditch by the orchard?')
      const rows = await cliTakes()
      const ditch = await cardOf(rows[0])
      await tick()
      await nodePatch(ditch, { add_tasks: [worker] })
      await tick()
      await questionAfter(await turnEndsBeforeRowsLeave(rows, `${HANDOFF}\n\n<walnut-card thread="${ditch}" state="working" title="Ditch"/>`))
      await vi.waitFor(async () => {
        expect(of(await threads(), ditch)!.messages[0].answer).toMatchObject({ text: HANDOFF, interim: true, handedTo: [worker] })
      }, { timeout: 15_000, interval: 300 })
      await cliAnswers(rows)
    } finally {
      await setTag(true, ON)
    }
  }, 90_000)

  it('negative: merge words on a thread nobody handed on stay his answer', async () => {
    const x = await olderAndNewer()
    const WORDS = 'The hens got through the gap under post one; I blocked it with a plank.'
    await mergesThread(x.prov, x.older)
    await ends(x.rows2, [`${WORDS}\n\n<walnut-card thread="${x.prov}" merge="${x.older}"/>`])
    await vi.waitFor(async () => {
      const h = await holderOf(x.q2)
      expect(h?.t.id).toBe(x.older)
      expect(h?.m.answer?.text).toBe(WORDS)
    }, { timeout: 15_000, interval: 300 })
    const a = (await holderOf(x.q2))!.m.answer!
    expect(a.interim).toBeUndefined()
    expect(a.handedTo).toBeUndefined()
  }, 90_000)

  // Neighbours: green before (the words join a working line, or the unit cases named hold the rule), kept as regression cover.
  it('neighbour: a merge line and a working line on the target', async () => {
    const x = await olderAndNewer()
    await handsOn(x.prov)
    await mergesThread(x.prov, x.older)
    await ends(x.rows2, [`${HANDOFF}\n\n<walnut-card thread="${x.prov}" merge="${x.older}"/>\n<walnut-card thread="${x.older}" state="working"/>`])
    await heldOn(x.q2, x.older)
  }, 90_000)

  it('neighbour: a working line of the merged thread and its merge (where his message ends up is that reading\'s own rule)', async () => {
    const x = await olderAndNewer()
    await handsOn(x.prov)
    await mergesThread(x.prov, x.older)
    await ends(x.rows2, [`${HANDOFF}\n\n<walnut-card thread="${x.prov}" state="working"/>\n<walnut-card thread="${x.prov}" merge="${x.older}"/>`])
    await heldOn(x.q2)
  }, 90_000)

  it('a status answer never fills a hand-off, whatever its state; the reply\'s part with the result does', async () => {
    const hensTask = (await addTask({ title: 'Mend the hen house door', project: 'Garden' })).task.id
    await say('Separately: why is the hen house door still loose?')
    const rows = await cliTakes()
    const hens = await cardOf(rows[0])
    await tick()
    await nodePatch(hens, { add_tasks: [hensTask] })
    await tick()
    const ref = (prompt: string) => new RegExp(`\\b(t\\d+) "[^"]*hen house[^"]*"`).exec(prompt)?.[1] ?? 'none'
    const PROGRESS = 'The hen house task is 60% done: the hinge is off.'
    const BOLT = 'The hen house door has a new bolt and closes tight.'
    const heldNow = async () => expect(of(await threads(), hens)!.messages[0].answer).toMatchObject({ text: HANDOFF, interim: true, handedTo: [hensTask] })
    flow.statusAnswer = (prompt: string) => `FOR_USER_STATE: working\nFOR_USER_NOW: The door is with the hen house task.\nFOR_USER_THREAD: ${ref(prompt)} | waiting | The hen house task has the door.`
    const ended = await turnEnds(rows, HANDOFF)
    const endedAsked = questionAfter(ended)
    await vi.waitFor(heldNow, { timeout: 20_000, interval: 300 })
    await endedAsked
    // The worker's progress wakes the node; that turn's status answer says answered with it: still held.
    flow.statusAnswer = (prompt: string) => `FOR_USER_STATE: working\nFOR_USER_NOW: The door is with the hen house task.\nFOR_USER_THREAD: ${ref(prompt)} | answered | ${PROGRESS}`
    const woke = await noticeTurnEnds('The hen house task wrote: 60% done, the hinge is off.', 'The hen house task is getting on.')
    const wokeAsked = await questionAfter(woke)
    expect(ref(wokeAsked.prompt), wokeAsked.prompt).not.toBe('none')
    // Its words are written nowhere (2026-12-19, status-thread-line.ts stateOnlyLine), so it answers nothing: the card still waits on the task.
    const wordsNowhere = async (words: string) => {
      const t = of(await threads(), hens)!
      expect(t.state).toBe('pending')
      expect(JSON.stringify(t)).not.toContain(words)
    }
    await wordsNowhere(PROGRESS)
    await heldNow()
    // The worker finished; the next status answer gives the result: a status answer still fills nothing.
    await completeTask(hensTask)
    await new Promise((r) => setTimeout(r, 30))
    flow.statusAnswer = (prompt: string) => `FOR_USER_STATE: working\nFOR_USER_NOW: Garden work goes on.\nFOR_USER_THREAD: ${ref(prompt)} | answered | ${BOLT}`
    const done = await noticeTurnEnds('The hen house task replied: the door is fixed.', 'The hen house door is done.')
    const asked2 = await questionAfter(done)
    expect(ref(asked2.prompt), asked2.prompt).not.toBe('none')
    await wordsNowhere(BOLT)
    await heldNow()
    // The node's reply gives the result above its line: that part fills it.
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the garden.'
    const filled = await noticeTurnEnds('The hen house task is finished.', `${BOLT}\n\n<walnut-card thread="${hens}" state="answered"/>`)
    const filledAsked = questionAfter(filled)
    await vi.waitFor(async () => { expect(of(await threads(), hens)!.messages[0].answer).toMatchObject({ text: BOLT, part: true }) }, { timeout: 20_000, interval: 300 })
    expect(of(await threads(), hens)!.messages[0].answer!.interim).toBeUndefined()
    await filledAsked
  }, 150_000)

  it('a guessed link, a letter\'s write and Walnut\'s own write note no hand-off: the reply is his answer', async () => {
    const cases: Array<[string, (thread: string) => Promise<void>]> = [
      // A send that names no thread links the one his message waits on (linkAwaiting): a chip only.
      ['Separately: is the compost turned?', async () => { await nodeSends(worker) }],
      // A letter's tasks reach the thread through the store, written as the node (letter-to-thread.ts).
      ['Separately: is the rain barrel full?', async (t) => { await patchThread(flow.taskId, t, { add_tasks: [worker] }, `task:${flow.taskId}`) }],
      // Walnut's own write.
      ['Separately: are the bean poles up?', async (t) => { await patchThread(flow.taskId, t, { add_tasks: [worker] }, 'agent') }],
    ]
    for (const [words, write] of cases) {
      await say(words)
      const rows = await cliTakes()
      const t = await cardOf(rows[0])
      await tick()
      await write(t)
      await tick()
      const REPLY = `Yes: ${words.replace('Separately: ', '').replace('?', '')}, checked this morning.`
      const ended = await turnEnds(rows, REPLY)
      const endedAsked = questionAfter(ended)
      await vi.waitFor(async () => { expect(of(await threads(), t)!.messages[0].answer?.text).toBe(REPLY) }, { timeout: 20_000, interval: 300 })
      const a = of(await threads(), t)!.messages[0].answer!
      expect(of(await threads(), t)!.tasks).toContain(worker)
      expect(a.interim, words).toBeUndefined()
      expect(a.handedTo, words).toBeUndefined()
      await endedAsked
    }
  }, 150_000)

  it('the server keeps every reader\'s handed work from its live tasks (review round 2, F1)', async () => {
    const latch = (await addTask({ title: 'Oil the gate latch', project: 'Garden' })).task.id
    await vi.waitFor(() => { expect(handedWorkNow()?.(latch)).toMatchObject({ working: false }) }, { timeout: 10_000, interval: 100 })
    const done = (await completeTask(latch)).task
    await vi.waitFor(() => { expect(handedWorkNow()?.(latch)).toEqual({ working: false, at: done.completed_at }) }, { timeout: 10_000, interval: 100 })
  }, 30_000)

  it('the switch off: a hand-off turn\'s reply is the answer, stored as before', async () => {
    await setTag(true, { ...ON, threads_reply_is_card: false })
    await vi.waitFor(() => { expect(replyIsCardNow()).toBe(false) }, { timeout: 5000 })
    await say('Separately: who mends the shed roof?')
    const rows = await cliTakes()
    const shed = await cardOf(rows[0])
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
