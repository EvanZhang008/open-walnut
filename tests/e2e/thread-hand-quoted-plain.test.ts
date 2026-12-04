/**
 * A quoted hand-off whose sender answers him in plain chat words, with no card line for the thread
 * (experiment threads_hand_quoted; src/core/org/thread-hand-quote-settle.ts settleQuotedAfterAnswers).
 * The turn end leaves such a thread marked; the turn's answered check (org/thread-answered-check.ts,
 * after the status answer is stored) reads a plain-words answer as his answer (the thread reads
 * answered), and only then is the mark settled: an answer keeps the thread on the sender (answered, the task listed), holding
 * words let it go to the task as if named.
 *
 * He types in the chat of a task with Threads on; during its turn it sends his words to a helper task
 * of its own, quoting him; the turn ends as a real one does and the status question is the one the
 * turn-complete hook arms (tests/helpers/reply-card-flow.ts).
 *
 * What's real: server, routes, task and threads stores, the send path, the message route's hand-off,
 * the turn end, the status question and its answer, the answered check reading the turn's reply from
 * the transcript. Mocked: constants, the daemon file reader, the CLI (a recorded fake session), and
 * the fast model at its one seam.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-hand-quoted-plain'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { eachQuestionNow } from '../../src/core/org/thread-question.js'
import { oneIdNow } from '../../src/core/org/thread-one-id.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { setAnsweredJudgeOverride } from '../../src/core/org/thread-answered-check.js'
import type { HandOffResult } from '../../src/core/org/thread-handoff.js'
import { cliTakes, filedUnder, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000ea2d7'
const HELPER_SID = '5e55104a-0000-4000-8000-0000000ea2d8'
const STATUS = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the orchard week.'
const ANSWER = 'The north fence leans because two posts rotted at the base; the helper replaces them on Thursday.'
const HOLDING = 'I passed the fence to the helper task; it reports back once it has looked at the posts.'

/** The model's stand-ins: a reply holding the answer's words answers the one question listed; holding words answer none. */
const judge = async (input: string): Promise<string> => (input.includes('two posts rotted') ? 'ANSWERED: 1' : 'NONE')
const confirm = async (input: string): Promise<string> => (input.includes('two posts rotted') ? '"two posts rotted at the base" => YES' : '"-" => NO')

let helper = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard week planner', project: 'Orchard' })
  setAnsweredJudgeOverride(judge, confirm)
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_id: true, threads_hand_quoted: true, threads_reply_is_card: true, threads_one_matter: true })
  // Production's switches: one reply is the card (it needs one matter), so holding words read as such.
  await vi.waitFor(() => { expect(eachQuestionNow()).toBe(true); expect(oneIdNow()).toBe(true); expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  // A helper of the planner's own team that keeps Threads; its session takes no row (the flow's runner takes none).
  helper = (await addTask({ title: 'Mend the orchard fence', project: 'Orchard', parent_task_id: flow.taskId })).task.id
  await createSessionRecord(HELPER_SID, helper, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(HELPER_SID, { process_status: 'idle' })
  await updateTaskRaw(helper, { threads_on: true, phase: 'IN_PROGRESS', session_id: HELPER_SID } as never, { source: 'test' })
}, 40_000)

afterAll(async () => {
  setAnsweredJudgeOverride(null)
  await stopFlow()
})

/** The planner hands his words to the helper, quoting him, from its own session. */
async function handOn(text: string): Promise<HandOffResult | undefined> {
  const res = await fetch(`${flow.base}/api/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify({ to: helper, title: 'His ask', text }) })
  expect(res.status, await res.clone().text()).toBe(202)
  return ((await res.json()) as { thread_handoff?: HandOffResult }).thread_handoff
}

type HeldAnswer = { text: string; interim?: true; handedTo?: string[]; judged?: true }
async function holders(id: string): Promise<{ planner?: { closed: boolean; state: string; tasks?: string[]; answer?: string; marked: boolean }; helper?: { state: string; answer?: HeldAnswer } }> {
  const mine = (await readThreads(flow.taskId)).threads.find((t) => t.id === id)
  const theirs = (await readThreads(helper)).threads.find((t) => t.id === id && !t.closed)
  return {
    ...(mine ? { planner: { closed: !!mine.closed, state: mine.state, ...(mine.tasks ? { tasks: mine.tasks } : {}), ...(mine.messages[0]?.answer ? { answer: mine.messages[0].answer.text } : {}), marked: !!mine.handQuoted?.length } } : {}),
    ...(theirs ? { helper: { state: theirs.state, ...(theirs.messages[0]?.answer ? { answer: theirs.messages[0].answer as HeldAnswer } : {}) } } : {}),
  }
}

describe('the sender answers in plain words, with no card line for the thread', () => {
  it('a plain answer: the answered check files it, and the thread stays on the sender, answered, the helper listed', async () => {
    await say('Why does the north fence lean? Have the helper fix it.')
    const rows = await cliTakes()
    const id = filedUnder(rows[0])
    const handed = await handOn('Your part: fix the fence. He wrote: "Why does the north fence lean? Have the helper fix it."')
    expect(handed?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
    flow.statusAnswer = STATUS
    await questionAfter(await turnEnds(rows, ANSWER))
    await vi.waitFor(async () => { expect((await holders(id)).planner?.marked).toBe(false) }, { timeout: 15_000, interval: 100 })
    // The check read the reply as his answer: the thread reads answered, his message holds the reply.
    expect(await holders(id)).toEqual({ planner: { closed: false, state: 'answered', tasks: [helper], answer: ANSWER, marked: false } })
  }, 60_000)

  it('plain holding words: the answered check finds no answer, and the thread goes to the helper as if named', async () => {
    await say('Could you check the gate posts by the orchard well?')
    const rows = await cliTakes()
    const id = filedUnder(rows[0])
    const handed = await handOn('He wrote: "Could you check the gate posts by the orchard well?" Yours.')
    expect(handed?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
    flow.statusAnswer = STATUS
    const ended = await turnEnds(rows, HOLDING)
    // Until the turn's answered check ran, the thread waits on the sender with its mark.
    expect((await holders(id)).planner).toMatchObject({ closed: false, marked: true })
    await questionAfter(ended)
    // A move copies first, then closes the source.
    await vi.waitFor(async () => { expect((await holders(id)).planner).toMatchObject({ closed: true, marked: false }) }, { timeout: 15_000, interval: 100 })
    // His question still reads as waiting on the helper's card: the holding words the chat's read filed
    // under it are the hand-off's words now (interim, with whom it is), never his answer.
    const moved = (await holders(id)).helper
    expect(moved?.answer).toMatchObject({ text: HOLDING, interim: true, handedTo: [helper] })
    expect(moved?.answer?.judged).toBeUndefined()
  }, 60_000)
})

describe('no verdict, no move: the check judged nothing for that thread (review 2026-12-04, C2)', () => {
  /** The settle's one row for thread `id`, once it is written: what it decided (it comes after any move it made). */
  async function settledRow(id: string): Promise<Record<string, unknown>> {
    let row: Record<string, unknown> | undefined
    await vi.waitFor(() => {
      row = info.mock.calls.find((c) => c[0] === 'org threads: quoted hand-off settled' && (c[1] as { thread?: string } | undefined)?.thread === id)?.[1] as Record<string, unknown> | undefined
      expect(row).toBeDefined()
    }, { timeout: 15_000, interval: 100 })
    return row!
  }
  let info: ReturnType<typeof vi.spyOn<typeof log.task, 'info'>>
  beforeAll(() => { info = vi.spyOn(log.task, 'info') })
  afterAll(() => { info.mockRestore() })

  /** He asks, the planner quotes him to the helper and says only holding words; the check ends as `judgeWith` makes it. */
  async function holdingTurn(question: string, judgeWith: Parameters<typeof setAnsweredJudgeOverride>): Promise<string> {
    setAnsweredJudgeOverride(...judgeWith)
    try {
      await say(question)
      const rows = await cliTakes()
      const id = filedUnder(rows[0])
      expect((await handOn(`He wrote: "${question}" Yours.`))?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
      flow.statusAnswer = STATUS
      await questionAfter(await turnEnds(rows, HOLDING))
      // The check ran and judged nothing for it: the settle says so, and the thread stays where it is, listed.
      expect(await settledRow(id)).toMatchObject({ stay: 'unjudged' })
      return id
    } finally {
      setAnsweredJudgeOverride(judge, confirm)
    }
  }

  it('the check\'s model call fails: the thread stays on the sender, the helper listed', async () => {
    const id = await holdingTurn('Can you oil the cider press hinges this week?', [async () => { throw new Error('model down') }, null])
    expect(await holders(id)).toMatchObject({ planner: { closed: false, tasks: [helper], marked: false } })
    expect((await holders(id)).helper).toBeUndefined()
  }, 60_000)

  it('his words ask no question (a request): the check reads no question of his there, so it stays on the sender, listed', async () => {
    const id = await holdingTurn('Please stack the empty crates behind the barn.', [judge, confirm])
    expect(await holders(id)).toMatchObject({ planner: { closed: false, tasks: [helper], marked: false } })
    expect((await holders(id)).helper).toBeUndefined()
  }, 60_000)

  it('no model to ask (background AI off): the thread stays on the sender, the helper listed', async () => {
    const id = await holdingTurn('Could you sweep the apple loft before Monday?', [null, null])
    expect(await holders(id)).toMatchObject({ planner: { closed: false, tasks: [helper], marked: false } })
    expect((await holders(id)).helper).toBeUndefined()
  }, 60_000)
})
