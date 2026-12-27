/**
 * A task's report that asks him while a card of its own threads waits on him is written as it is, and a turn's end that
 * asks beside one keeps the answer first given: whether the two are one decision only the agent can say, by naming the card
 * (`same_as`, FOR_USER_ASK_SAME), and then that card alone asks him. Nothing is refused and no second status question is
 * asked. Through the real doors and the store, on both backends, with the switches of daily use. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-report-beside-own-card'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { keepAskOnThread } from '../../../src/core/org/thread-report-ask.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, openNodeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { keptDecisions } from '../../../src/core/org/undecided.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import { refuseSameAsk } from '../../../src/core/same-ask-tree.js'
import { __resetTriageRateLimiter, runTriage } from '../../../src/core/session-hooks/builtins.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { setTaskReport } from '../../../src/core/sessions/report-set.js'
import { __resetStatusQuestion, askStatus, settleStatusQuestion } from '../../../src/core/sessions/status-question.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'

type Any = any
const SID = '5e55104a-0000-4000-8000-0000000ca4d5'
const KIND = { user_kind: 'spending', user_kind_why: 'the dearer one costs twice the budget he set' }
/** The sessions the runner holds: a fake one here answers the side questions. */
const held = (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions
const OPTIONS = ['Larch', 'Oak'], CARD = 'Larch or oak for the fence posts?', AGAIN = 'Which wood should the posts of the fence be?', OTHER = 'Order two bags of grit?'

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  let id = '', T = ''
  const task = async (): Promise<Any> => (await getTask(id))!
  const threads = async (): Promise<Any[]> => (await readThreads(id)).threads.filter((t) => !t.closed)
  /** The cards that ask him something: waiting themselves, or opened for the report's question. */
  const asking = async () => (await threads()).filter((t) => t.state === 'needs' || t.reportAsk).map((t) => t.id)
  const card = (more: Any = {}) => patchThread(id, T, { state: 'needs', ask: CARD, reply: 'Larch is cheaper, oak lasts. Once you pick, I order the posts.', options: OPTIONS.map((label) => ({ label })), ...KIND, ...more } as Any, `task:${id}` as Any)
  const report = (ask: string, more: Any = {}) => setTaskReport(id, { state: 'needs', ask, ask_kind: 'single', ask_options: OPTIONS, ask_more: 'Once you pick, I order them.', ...KIND, ...more }, { taskId: id, title: 'Fence', sessionId: SID })
  /** The status as the sync reads it, then the place Walnut gives the question. */
  const derive = async () => {
    const t = await task(), r = t.status_report, asks = r?.state === 'needs' && r.ask && !r.same_as && !r.decision_owner
    const user_status = asks ? { state: 'needs', source: 'session', at: r.at, ask: r.ask, decision: { id: r.ask_id, key: r.ask_id }, actions: [{ id: r.ask_id, kind: 'ask', summary: r.ask, detail: r.ask_more }] } : { state: 'working', at: r?.at, actions: [] }
    await updateTaskRaw(id, () => ({ user_status } as Any), { push: false })
    await keepAskOnThread(await task())
  }
  const answerOf = (ask: string, more = '') => `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ask}\nFOR_USER_ASK_OWN: spending: the dearer one costs twice the budget he set\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: Larch | Oak\nFOR_USER_ASK_MORE: Once you pick, I order them.${more}`
  /** The two ends of a turn that read a status: its own question, and the summary of a session that is not asked one. */
  const ENDS = {
    'the status question': () => askStatus(id, SID, Date.now()),
    'the summary': async () => runTriage({ sessionId: SID, taskId: id, task: await task(), session: { provider: 'claude-code', cwd: '/tmp/x' }, result: 'done', totalCost: 0, duration: 1, turnIndex: 1 } as Any),
  }
  /** A turn ends with `answer`; every side question the session was asked for it. */
  const turnEnds = async (answer: string, end: keyof typeof ENDS = 'the status question') => {
    const asked: string[] = []
    held.set(SID, { sessionId: SID, askSideQuestion: async (p: string) => { asked.push(p); return answer }, detach: () => {}, kill: () => {}, get active() { return false } })
    await ENDS[end]()
    await derive()
    return asked
  }

  // A home of its own each: what another task asked is no part of it.
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs(); __resetStatusQuestion(); __resetTriageRateLimiter()
    const made = await addTask({ title: 'Fence', category: 'Garden', project: 'Fence' } as Any)
    id = made.task.id
    await updateTaskRaw(id, () => ({ threads_on: true, session_id: SID, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
    T = (await fileThreadMessage(id, { text: 'Which wood for the fence?', via: 'chat', at: new Date().toISOString() } as Any)).thread.id
  })
  afterEach(async () => { await settleStatusQuestion(SID, 10_000); held.delete(SID); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it.each([['the same matter in other words', AGAIN], ['another matter', OTHER]])('task_report_set beside a waiting card is written, %s: both show, and the card asks what it asked', async (_what, ask) => {
    await card()
    await report(ask); await derive()
    expect((await task()).status_report).toMatchObject({ state: 'needs', ask })
    expect(await asking()).toHaveLength(2)
    expect((await threads()).find((t) => t.id === T)).toMatchObject({ state: 'needs', ask: CARD })
    // Nor is it held the next time, the question in new words.
    await report(`${ask} Before Friday, please.`)
    expect((await task()).status_report.ask).toBe(`${ask} Before Friday, please.`)
  })

  it('a report another task writes for it is written too', async () => {
    const S = (await addTask({ title: 'Writer', category: 'Garden', project: 'Fence' } as Any)).task.id
    await card()
    await setTaskReport(id, { state: 'needs', ask: OTHER, ask_kind: 'single', ask_options: ['Two bags', 'None'], ask_more: 'Once you pick, I order them.', ...KIND }, { taskId: S, title: 'Writer', sessionId: SID })
    expect((await task()).status_report).toMatchObject({ state: 'needs', ask: OTHER })
  })

  it('task_report_set that names the card: the question stays on that card alone', async () => {
    await card()
    await report(AGAIN, { same_as: T }); await derive()
    expect(await asking()).toEqual([T])
    expect((await task()).status_report).toMatchObject({ state: 'needs' })
    expect((await task()).status_report.ask ?? (await task()).status_report.same_as).toBeUndefined()
    // Read again, it does not come back beside the card it was left to.
    await derive(); expect(await asking()).toEqual([T])
  })

  describe.each(Object.keys(ENDS) as (keyof typeof ENDS)[])('a turn\'s end, by %s', (end) => {
    it.each([['says nothing of the card', ''], ['says "different"', '\nFOR_USER_ASK_SAME: different']])('asks beside a waiting card and %s: asked once, the answer kept, both show', async (_what, says) => {
      await card()
      expect(await turnEnds(answerOf(AGAIN, says), end)).toHaveLength(1)
      expect((await task()).status_report).toMatchObject({ state: 'needs', ask: AGAIN })
      expect(await asking()).toHaveLength(2)
    })

    it('names the card: asked once, that card alone', async () => {
      await card()
      expect(await turnEnds(answerOf(AGAIN, `\nFOR_USER_ASK_SAME: ${T}`), end)).toHaveLength(1)
      expect(await asking()).toEqual([T])
      expect((await task()).status_report.ask).toBeUndefined()
    })
  })

  it('the one status question names the waiting card, what it asks, and the line that says it is the same decision', async () => {
    await card()
    const [prompt] = await turnEnds(answerOf(AGAIN))
    expect(prompt).toContain(`Your threads' cards already ask him: ${T} "${CARD}".`)
    expect(prompt).toContain('for one of these, FOR_USER_ASK_SAME is its card\'s id (th-...)')
  })

  it('left to its card, the question stays on it when the card\'s words move on unanswered', async () => {
    await card()
    await turnEnds(answerOf(AGAIN, `\nFOR_USER_ASK_SAME: ${T}`))
    await patchThread(id, T, { state: 'working', reply: 'The yard is asked for its price first.' } as Any, `task:${id}` as Any)
    await derive()
    expect((await threads()).flatMap((t) => keptDecisions(t as Any).map((r) => [t.id, r.ask]))).toEqual([[T, CARD]])
    expect((await task()).status_report.ask, 'asked once, on the card').toBeUndefined()
  })

  it('the other order: a card put up while the report asks takes the question when it is the same word for word', async () => {
    await report(AGAIN); await derive()
    const U = (await fileThreadMessage(id, { text: 'And the gate?', via: 'chat', at: new Date(Date.now() + 5).toISOString(), newThread: true } as Any)).thread.id
    const up = (more: Any = {}) => patchThread(id, U, { state: 'needs', ask: CARD, reply: 'Larch is cheaper, oak lasts. Once you pick, I order the posts.', options: OPTIONS.map((label) => ({ label })), ...KIND, ...more } as Any, `task:${id}` as Any)
    await up({ ask: AGAIN }); await derive()
    expect((await threads()).filter((t) => t.state === 'needs' || t.reportAsk).map((t) => t.id)).toEqual([U])
    expect((await task()).status_report.ask).toBeUndefined()
  })

  /** A second thread of his, and the write that puts another decision on it. */
  const second = async () => {
    const U = (await fileThreadMessage(id, { text: 'And the gate?', via: 'chat', at: new Date(Date.now() + 5).toISOString(), newThread: true } as Any)).thread.id
    const up = (more: Any = {}) => patchThread(id, U, { state: 'needs', ask: CARD, reply: 'Larch is cheaper, oak lasts. Once you pick, I order the posts.', options: OPTIONS.map((label) => ({ label })), ...KIND, ...more } as Any, `task:${id}` as Any).then(() => 'written', (e: Any) => e.code as string)
    return { U, up }
  }

  // 2026-12-26: he had answered the report's question on its card, the task had not read it yet, and every other decision
  // of the task was refused as beside a question he was still asked.
  it('a question he answered on its card asks him no more, read by the task or not: another decision goes up at every door', async () => {
    await report(OTHER); await derive()
    const place = (await threads()).find((t) => t.reportAsk)!
    const { U, up } = await second()
    await replyOnThread({ viewer: id, node: id, threadId: place.id, text: 'Yes, two bags.', by: 'human', at: new Date(Date.now() + 10).toISOString() } as Any)
    expect(await up()).toBe('written')
    const made = await openNodeThread(id, { title: 'Paint or oil for the gate?', text: 'Paint lasts longer, oil is quicker.', from: 'task', state: 'needs', options: OPTIONS.map((label) => ({ label })), ...KIND } as Any, `task:${id}` as Any)
    expect((await threads()).filter((t) => t.state === 'needs').map((t) => t.id).sort()).toEqual([U, made.id].sort())
    for (const what of ['letter', 'choice'] as const) {
      await expect(refuseSameAsk(id, 'Which lock for the gate?', what)).resolves.toBeUndefined()
      // The words he just answered are not sent him again: the task is told where his answer is.
      const again = await refuseSameAsk(id, OTHER, what).catch((e: Any) => e)
      expect(again?.code).toBe('same_ask')
      for (const says of [place.id, 'already answered', 'thread_get', 'same_ask_reason']) expect(again.message).toContain(says)
      await expect(refuseSameAsk(id, OTHER, what, { same_ask_reason: 'this grit is for the drive' })).resolves.toBeUndefined()
    }
  })

  it('another decision put up while the report asks is written: both show (2026-12-26)', async () => {
    await report(OTHER); await derive()
    const { U, up } = await second()
    expect(await up()).toBe('written')
    expect((await threads()).find((t) => t.id === U)?.state).toBe('needs')
    expect((await task()).status_report.ask).toBe(OTHER)
    await report('Which day should the yard deliver?')
    expect((await task()).status_report.ask).toBe('Which day should the yard deliver?')
  })

  it('a card line of a reply beside the report\'s question, and that turn\'s end asks it again: asked once, and neither question is lost', async () => {
    await report(AGAIN); await derive()
    await patchThread(id, T, { state: 'needs', ask: CARD, reply: 'Larch is cheaper, oak lasts. Once you pick, I order the posts.', options: OPTIONS.map((label) => ({ label })), ...KIND } as Any, `task:${id}` as Any, undefined, { line: true })
    expect(await turnEnds(answerOf(AGAIN))).toHaveLength(1)
    expect((await task()).status_report.ask).toBe(AGAIN)
    // One thread of his holds both here: the card's own question, and the place of the report's.
    expect((await threads()).find((t) => t.id === T)).toMatchObject({ state: 'needs', ask: CARD, reportAsk: { ask: AGAIN } })
  })
})
