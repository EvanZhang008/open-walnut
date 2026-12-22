/**
 * A card with its result keeps it when the status answer asks him only whether to close the task
 * (src/core/org/close-only-ask.ts; 2026-12-13, QA on a served build: 2 of 4 replies with a real result
 * filled the card, and then the card turned to Needs you because the status answer asked back whether
 * to close the task). Closing a task is reversible and the agent's to do (team-charter.ts, "Only some
 * things are the user's to decide"). On a real server, only the CLI faked (tests/helpers/reply-card-flow.ts).
 *
 * One case per door a status answer can make a card needs through, each with the close ask:
 *   1. FOR_USER_ASK with a kind of his, placed on the card his message went to (held ask, threads_one_card);
 *   2. the same in Chinese, the card named by FOR_USER_ASK_THREAD;
 * and, as controls that pass without the rule too (a thread line never makes needs; kept so a change there is caught):
 *   3. a FOR_USER_THREAD line whose words are the ask (asks_him, never needs);
 *   4. a FOR_USER_THREAD_NEW subject whose words are the ask;
 * and the explicit doors the session can use for the same ask: thread_update into needs, task_report_set,
 * also with user_kind_words that are not his in the record (review r1: any text got past).
 * A real ask of his kind still puts the card in needs (the control). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { choiceOptions, reportAskOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-close-ask-keeps-card'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { descriptionOf } from '../../src/core/org/thread-reply-view.js'
import { doneLateSettled } from '../../src/core/org/done-read.js'
import { ridingKeys, ridingLine } from '../../src/core/sessions/status-riding.js'
import { getTask } from '../../src/core/task-manager.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { flow, filedUnder, noticeTurnEnds, questionAfter, say, setTag, startFlow, stopFlow, cliTakes, turnEnds } from '../helpers/reply-card-flow.js'
import '../../src/ops/index.js'

const SID = '5e55104a-0000-4000-8000-00000000c105'
const SWITCHES = {
  threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true,
  threads_line_words_current: true, threads_card_stream: true, threads_reply_said: true, threads_requests: true,
  threads_close_settled: true, threads_layers: true, reply_turn_threads: true, threads_card_full: true,
  threads_done_has_result: true, threads_one_card: true, ask_threads: true,
}
const NOTICE = '[walnut] A teammate task says: the allotment committee met tonight; carry on with your own plan.'
const CLOSE_EN = 'The answer is in. Shall I close this task?'
const CLOSE_PICKS = ['Close the task', 'Keep it open']
// Chinese: "The trench depth is answered. Shall I close this task?"
const CLOSE_ZH = '\u6c9f\u6df1\u5df2\u7ecf\u56de\u7b54\u4e86\u3002\u8981\u5173\u95ed\u8fd9\u4e2a\u4efb\u52a1\u5417\uff1f'
const CLOSE_KEY = (taskId: string) => `close-ask:${taskId}`
type Wire = OrgThread & { heldAsk?: unknown }

/** The threads as he reads them (the held ask on the wire, thread-report-ask.ts withHeldAsk), once the task's status is derived. */
async function wire(): Promise<Wire[]> {
  await settleUserStatusSync()
  await syncUserStatuses(new Set([flow.taskId]))
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Wire[] }).threads
}
/** The ref the question lists the thread under. */
const refOf = (prompt: string, id: string, words: RegExp) => [...prompt.matchAll(/\b(t\d+) "([^"]*)"/g)].find((m) => words.test(m[2]))?.[1] ?? `${id}`
const asSession = (name: string, args: Record<string, unknown>) =>
  executeOp(name, args, { apiBase: `${flow.base}/api/v1`, origin: LOCAL_ORIGIN, callerMode: 'session', callerSid: SID }) as Promise<{ ok: boolean; message?: string; error?: string }>

/** He asks; the reply's result fills the card his message went to; the status answer is `answer`. Answers that card's id. */
async function resultThenAsk(question: string, result: string, answer: (prompt: string, id: string) => string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = filedUnder(rows[0]!)
  flow.statusAnswer = (p) => answer(p, id)
  await questionAfter(await turnEnds(rows, `${result}\n\n<walnut-card thread="${id}" state="answered"/>`))
  await doneLateSettled(SID)
  return id
}
const needsAsk = (ask: string, extra = '') =>
  `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ask}\nFOR_USER_ASK_OWN: user_own: it is his task, he decides when it ends\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: Close the task (recommended) | Keep it open${extra ? `\n${extra}` : ''}\nFOR_USER_NOW: Answered the question.\nFOR_USER_NEXT: You say whether to close it.`
const openNeeds = (threads: Wire[]) => threads.filter((x) => x.state === 'needs' && !x.closed).map((x) => x.title)

/** The card kept its result as he reads it, and no card of the task reads needs. */
async function keptResult(id: string, result: string): Promise<void> {
  const threads = await wire()
  const t = threads.find((x) => x.id === id)!
  expect(t.state).toBe('answered')
  expect(t.heldAsk).toBeUndefined()
  expect(descriptionOf(t)).toBe(result)
  expect(openNeeds(threads)).toEqual([])
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Allotment helper', project: 'Garden' })
  await setTag(true, SWITCHES)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 60_000)
afterAll(async () => { await stopFlow() })

describe('a status answer that only asks to close the task never makes a card needs', () => {
  it('door 1: FOR_USER_ASK with a kind of his, on the card his message went to: the card keeps its result, the session is told', async () => {
    const RESULT = 'Dig the bean trench 30 centimetres deep and line it with compost.'
    const id = await resultThenAsk('How deep should the bean trench be?', RESULT, () => needsAsk(CLOSE_EN))
    await keptResult(id, RESULT)
    const report = (await getTask(flow.taskId))!.status_report!
    expect(report.state).not.toBe('needs')
    expect(report.ask).toBeUndefined()
    expect(ridingKeys(SID)).toContain(CLOSE_KEY(flow.taskId))
    expect(ridingLine(SID, CLOSE_KEY(flow.taskId))).toMatch(/task_complete/)
  }, 90_000)

  it('door 2: the same ask in Chinese, the card named by FOR_USER_ASK_THREAD', async () => {
    const RESULT = 'Sow the runner beans in the second week of May, after the last frost.'
    const id = await resultThenAsk('Which week should the runner beans go in?', RESULT, (p, tid) => needsAsk(CLOSE_ZH, `FOR_USER_ASK_THREAD: ${refOf(p, tid, /runner beans/i)}`))
    await keptResult(id, RESULT)
    expect((await getTask(flow.taskId))!.status_report!.state).not.toBe('needs')
  }, 90_000)

  it('control (door 3, passes without the rule): a FOR_USER_THREAD line whose words are the ask: the card keeps its result', async () => {
    const RESULT = 'Water the seedlings every second morning until they flower.'
    const id = await resultThenAsk('How often should the seedlings be watered?', RESULT, (p, tid) =>
      `FOR_USER_STATE: working\nFOR_USER_NOW: Allotment plan.\nFOR_USER_THREAD: ${refOf(p, tid, /seedlings/i)} | answered | ${CLOSE_EN}`)
    await keptResult(id, RESULT)
  }, 90_000)

  it('control (door 4, passes without the rule): a FOR_USER_THREAD_NEW subject whose words are the ask opens out of his Needs you', async () => {
    flow.statusAnswer = `FOR_USER_STATE: working\nFOR_USER_NOW: Allotment plan.\nFOR_USER_THREAD_NEW: working | Allotment close-out | ${CLOSE_EN}`
    await questionAfter(await noticeTurnEnds(NOTICE, 'Looked over the allotment plan.'))
    const threads = await wire()
    expect(threads.find((t) => t.title === 'Allotment close-out')?.state).not.toBe('needs')
    expect(openNeeds(threads)).toEqual([])
  }, 90_000)

  it('the explicit doors refuse the same ask: thread_update into needs and task_report_set', async () => {
    const id = (await wire()).find((t) => t.state === 'answered' && !t.closed)!.id
    const why = 'it is his task, he decides when it ends'
    const moved = await asSession('thread_update', { id, state: 'needs', ask: CLOSE_EN, user_kind: 'user_own', user_kind_why: why })
    expect(moved.ok).toBe(false)
    expect(String(moved.message ?? moved.error)).toMatch(/task_complete/)
    expect((await wire()).find((t) => t.id === id)!.state).toBe('answered')
    const set = await asSession('task_report_set', { id: flow.taskId, report: { state: 'needs', ask: CLOSE_EN, user_kind: 'user_own', user_kind_why: why } })
    expect(set.ok).toBe(false)
    expect(String(set.message ?? set.error)).toMatch(/task_complete/)
  }, 90_000)

  it('cited words that are not his in the record do not let the close ask through either door', async () => {
    const id = (await wire()).find((t) => t.state === 'answered' && !t.closed)!.id
    const cited = { user_kind: 'user_own', user_kind_why: 'he asked to decide when it ends', user_kind_words: 'ask me before you close the task' }
    const moved = await asSession('thread_update', { id, state: 'needs', ask: CLOSE_EN, options: choiceOptions(...CLOSE_PICKS), ...cited })
    expect(moved.ok).toBe(false)
    expect(String(moved.message ?? moved.error)).toMatch(/not one message of his in Walnut's record/)
    expect((await wire()).find((t) => t.id === id)!.state).toBe('answered')
    const set = await asSession('task_report_set', { id: flow.taskId, report: { state: 'needs', ask: CLOSE_EN, ask_kind: 'single', ask_options: reportAskOptions(...CLOSE_PICKS), ...cited } })
    expect(set.ok).toBe(false)
    expect(String(set.message ?? set.error)).toMatch(/not one message of his in Walnut's record/)
  }, 90_000)

  it('control: a real ask of his kind on the same shape still waits on him', async () => {
    const RESULT = 'The greenhouse heater is fitted and holds 12 degrees overnight.'
    await resultThenAsk('Is the greenhouse heater in?', RESULT, () =>
      'FOR_USER_STATE: needs-you\nFOR_USER_ASK: Buy the heater app\'s monthly plan, 4 dollars, so it reports the night temperature?\nFOR_USER_ASK_OWN: spending: it buys a paid plan for the heater\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: Buy the plan | Go without it (recommended)\nFOR_USER_NOW: The heater is fitted.\nFOR_USER_NEXT: You decide on the plan.')
    expect((await getTask(flow.taskId))!.status_report!.state).toBe('needs')
    expect(openNeeds(await wire()).length).toBe(1)
  }, 90_000)

  it('review r2: one whole sentence of his message, as he wrote it, lets the close ask through; a corrected quote is told to paste his words', async () => {
    const RESULT = 'The shed roof is sealed and dry after the rain.'
    const id = await resultThenAsk('Is the shed roof sealed yet? Ask me befor you close the task. I want to see the roof myself.', RESULT, () => needsAsk(CLOSE_EN))
    const cited = { user_kind: 'user_own', user_kind_why: 'he asked to decide when it ends' }
    const fixed = await asSession('thread_update', { id, state: 'needs', ask: CLOSE_EN, options: choiceOptions(...CLOSE_PICKS), ...cited, user_kind_words: 'Ask me before you close the task.' })
    expect(fixed.ok).toBe(false)
    expect(String(fixed.message ?? fixed.error)).toMatch(/not one message of his in Walnut's record/)
    expect(String(fixed.message ?? fixed.error)).toMatch(/one whole sentence of it, in user_kind_words exactly as he wrote it, typos included/)
    const his = await asSession('thread_update', { id, state: 'needs', ask: CLOSE_EN, options: choiceOptions(...CLOSE_PICKS), ...cited, user_kind_words: 'Ask me befor you close the task.' })
    expect(String(his.message ?? his.error ?? '')).not.toMatch(/not one message of his in Walnut's record/)
    expect(String(his.message ?? his.error ?? '')).not.toMatch(/task_complete/)
  }, 90_000)
})
