/**
 * A quoted hand-off whose sender answers him in plain chat words, with no card line for the thread
 * (experiment threads_hand_quoted; src/core/org/thread-hand-quote-settle.ts settleQuotedAfterAnswers).
 * The turn end leaves such a thread marked; the turn's answered check (org/thread-answered-check.ts,
 * after the status answer is stored) reads a plain-words answer as his answer (the thread reads
 * answered), and only then is the mark settled: an answer keeps the thread on the sender (answered, the task listed);
 * holding words are held as the hand-off's words, never his answer, and the thread stays on the sender with
 * the task listed, as a named hand-off to a task of its own team does.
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
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { setAnsweredJudgeOverride } from '../../src/core/org/thread-answered-check.js'
import type { HandOffResult } from '../../src/core/org/thread-handoff-line.js'
import { cliStarts, cliTakes, errorTurnEnds, filedUnderNow, flow, noticeTurnEnds, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000ea2d7'
const HELPER_SID = '5e55104a-0000-4000-8000-0000000ea2d8'
const STATUS = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the orchard week.'
const ANSWER = 'The north fence leans because two posts rotted at the base; the helper replaces them on Thursday.'
const HOLDING = 'I passed the fence to the helper task; it reports back once it has looked at the posts.'
/** The planner did his request itself, in plain words. */
const DID = 'I stacked the empty crates behind the barn myself this morning, all twelve of them.'

/** The model's stand-ins: a reply holding the answer's words answers the one question listed; holding words answer none. */
/** A short real answer in Chinese (test data: "Fixed: two new posts are in, painted on Thursday."), under 40 code points. */
const SHORT_ZH = '\u4fee\u597d\u4e86\uff0c\u4e24\u6839\u65b0\u6869\u5df2\u7ecf\u88c5\u4e0a\uff0c\u5468\u56db\u518d\u6d82\u6f06\u3002'
const SHORT_ZH_QUOTE = '\u4e24\u6839\u65b0\u6869\u5df2\u7ecf\u88c5\u4e0a'
const judge = async (input: string): Promise<string> => (input.includes('two posts rotted') || input.includes('stacked the empty crates behind the barn myself') || input.includes(SHORT_ZH_QUOTE) ? 'ANSWERED: 1' : 'NONE')
const confirm = async (input: string): Promise<string> => (input.includes('two posts rotted') ? '"two posts rotted at the base" => YES'
  : input.includes('stacked the empty crates behind the barn myself') ? '"I stacked the empty crates behind the barn myself" => YES'
    : input.includes(SHORT_ZH_QUOTE) ? `"${SHORT_ZH_QUOTE}" => YES` : '"-" => NO')

let helper = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard week planner', project: 'Orchard' })
  setAnsweredJudgeOverride(judge, confirm)
  await setTag(true, { threads_kept_by_walnut: true, threads_hand_quoted: true, threads_reply_is_card: true, threads_one_matter: true })
  // Production's switches: one reply is the card (it needs one matter), so holding words read as such.
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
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
    const id = await filedUnderNow(rows[0]!)
    const handed = await handOn('Your part: fix the fence. He wrote: "Why does the north fence lean? Have the helper fix it."')
    expect(handed?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
    flow.statusAnswer = STATUS
    await questionAfter(await turnEnds(rows, ANSWER))
    await vi.waitFor(async () => { expect((await holders(id)).planner?.marked).toBe(false) }, { timeout: 15_000, interval: 100 })
    // The check read the reply as his answer: the thread reads answered, his message holds the reply.
    expect(await holders(id)).toEqual({ planner: { closed: false, state: 'answered', tasks: [helper], answer: ANSWER, marked: false } })
  }, 60_000)

  it('plain holding words: the answered check finds no answer, and the thread stays on the sender, its holding words never his answer', async () => {
    await say('Could you check the gate posts by the orchard well?')
    const rows = await cliTakes()
    const id = await filedUnderNow(rows[0]!)
    const handed = await handOn('He wrote: "Could you check the gate posts by the orchard well?" Yours.')
    expect(handed?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
    flow.statusAnswer = STATUS
    const ended = await turnEnds(rows, HOLDING)
    // Until the turn's answered check ran, the thread waits on the sender with its mark.
    expect((await holders(id)).planner).toMatchObject({ closed: false, marked: true })
    await questionAfter(ended)
    await vi.waitFor(async () => { expect((await holders(id)).planner).toMatchObject({ closed: false, marked: false }) }, { timeout: 15_000, interval: 100 })
    // His question still waits: the holding words the chat's read filed under it are the hand-off's
    // words now (interim, with whom it is), never his answer.
    const mine = (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
    expect(mine.messages[0]?.answer).toMatchObject({ text: HOLDING, interim: true, handedTo: [helper] })
    expect(mine.messages[0]?.answer?.judged).toBeUndefined()
    expect((await holders(id)).helper).toBeUndefined()
  }, 60_000)
})

describe('a short answer (review 2026-12-04, S1)', () => {
  it('a short real answer in Chinese with no card line: read as his answer, so it stays answered, never held as holding words', async () => {
    // Test data: "Is the north fence fixed? Have the helper look too."
    const Q = '\u5317\u95e8\u7684\u7bf1\u7b06\u4fee\u597d\u4e86\u5417\uff1f\u8bf7\u5e2e\u624b\u4e5f\u770b\u4e00\u4e0b\u3002'
    await say(Q)
    const rows = await cliTakes()
    const id = await filedUnderNow(rows[0]!)
    expect((await handOn(`He wrote: "${Q}" Look too.`))?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
    flow.statusAnswer = STATUS
    await questionAfter(await turnEnds(rows, SHORT_ZH))
    await vi.waitFor(async () => { expect((await holders(id)).planner?.marked).toBe(false) }, { timeout: 15_000, interval: 100 })
    expect((await holders(id)).planner).toMatchObject({ closed: false, state: 'answered', tasks: [helper], answer: SHORT_ZH })
    const t = (await readThreads(flow.taskId)).threads.find((x) => x.id === id)!
    expect(t.messages[0]!.answer).toMatchObject({ judged: true })
    expect(t.messages[0]!.answer?.interim).toBeUndefined()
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
      const id = await filedUnderNow(rows[0]!)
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

  it('no model to ask (background AI off): the thread stays on the sender, the helper listed', async () => {
    const id = await holdingTurn('Could you sweep the apple loft before Monday?', [null, null])
    expect(await holders(id)).toMatchObject({ planner: { closed: false, tasks: [helper], marked: false } })
    expect((await holders(id)).helper).toBeUndefined()
    // The lead decided nothing there: nothing pins it against the follow rule (review 2026-12-04, M1).
    expect((await readThreads(flow.taskId)).threads.find((t) => t.id === id)?.quoteKept).toBeUndefined()
  }, 60_000)
})

/**
 * The check reads his quoted words themselves, whatever their shape or turn (review 2026-12-04, M1):
 * a request, a later message of an existing thread, a message of an earlier turn. Before, it judged
 * only a thread's opening question of the same turn, and every other quote stayed on the lead.
 */
describe('his quoted words are judged themselves', () => {
  /** The answer filed under his message `text` on `node`'s copy of thread `id`. */
  async function answerOf(id: string, text: string, node: string): Promise<HeldAnswer | undefined> {
    return (await readThreads(node)).threads.find((t) => t.id === id && !t.closed)?.messages.find((m) => m.text === text)?.answer as HeldAnswer | undefined
  }
  /** Its mark settled with the thread still on the sender, the helper listed (a hand-off to a task of its own team). */
  const settledHere = async (id: string) => {
    await vi.waitFor(async () => { expect((await holders(id)).planner).toMatchObject({ closed: false, marked: false, tasks: [helper] }) }, { timeout: 15_000, interval: 100 })
    expect((await holders(id)).helper).toBeUndefined()
  }

  it('a request with holding words and no card line: the holding words are held, never his answer', async () => {
    const REQ = 'Please stack the empty crates behind the barn.'
    await say(REQ)
    const rows = await cliTakes()
    const id = await filedUnderNow(rows[0]!)
    expect((await handOn(`He wrote: "${REQ}" Yours.`))?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
    flow.statusAnswer = STATUS
    await questionAfter(await turnEnds(rows, HOLDING))
    await settledHere(id)
    expect(await answerOf(id, REQ, flow.taskId)).toMatchObject({ text: HOLDING, interim: true, handedTo: [helper] })
  }, 60_000)

  it('a request the lead did itself in plain words: it stays on the lead, answered, the helper listed', async () => {
    const REQ = 'Please stack the empty crates behind the barn wall today.'
    await say(REQ)
    const rows = await cliTakes()
    const id = await filedUnderNow(rows[0]!)
    expect((await handOn(`Check my count later. He wrote: "${REQ}"`))?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
    flow.statusAnswer = STATUS
    await questionAfter(await turnEnds(rows, DID))
    await vi.waitFor(async () => { expect((await holders(id)).planner?.marked).toBe(false) }, { timeout: 15_000, interval: 100 })
    expect((await holders(id)).planner).toMatchObject({ closed: false, state: 'answered', tasks: [helper] })
    expect(await answerOf(id, REQ, flow.taskId)).toMatchObject({ text: DID, judged: true })
  }, 60_000)

  it('a later message of an existing thread: that message is read, and its holding words are held', async () => {
    const FIRST = 'Could you check the cellar door hinges by the press?'
    const LATER = 'Also please oil the cellar door lock while you are there.'
    await say(FIRST)
    const rows = await cliTakes()
    const id = await filedUnderNow(rows[0]!)
    flow.statusAnswer = STATUS
    // The session opens a thread for it (his chat is chat until a thread takes it: thread-chat-first.ts), so his later words can follow on it.
    // Only once the CLI took his line does the open take his held chat (reply-queued.ts waitingRowIds).
    cliStarts(rows)
    expect(await opensHisChat('Cellar door hinges', { tldr: 'Hinges being looked at, not done yet.' })).toBe(id)
    await questionAfter(await turnEnds(rows, 'Looking at the cellar door hinges now; I report what I find there.'))
    await say(LATER, id)
    const later = await cliTakes()
    expect((await handOn(`He wrote: "${LATER}" Yours.`))?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
    await questionAfter(await turnEnds(later, HOLDING))
    await settledHere(id)
    expect(await answerOf(id, LATER, flow.taskId)).toMatchObject({ text: HOLDING, interim: true, handedTo: [helper] })
  }, 90_000)

  it('his words of an earlier turn that got no answer, quoted in a turn a notice started: read, and settled', async () => {
    const REQ = 'Please paint the cider shed door green before the fair.'
    await say(REQ)
    const rows = await cliTakes()
    const id = await filedUnderNow(rows[0]!)
    flow.statusAnswer = STATUS
    // That turn ended on the engine's error line: nothing answered him, and his words still wait.
    await questionAfter(await errorTurnEnds(rows, 'API Error: 529 Overloaded', { isError: false }))
    expect((await handOn(`He wrote: "${REQ}" Yours.`))?.linked).toEqual([expect.objectContaining({ id, quoted: true })])
    await questionAfter(await noticeTurnEnds('<walnut-message kind="notification" from="Walnut: subtask" outcome="done">The paint arrived.</walnut-message>', HOLDING))
    await settledHere(id)
    // His words still wait: no reply of that turn was filed as his answer.
    expect((await answerOf(id, REQ, flow.taskId))?.judged).toBeUndefined()
  }, 90_000)
})
