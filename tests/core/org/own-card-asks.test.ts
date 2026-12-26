/**
 * A task puts one decision before him in one place (src/core/org/own-card-asks.ts): its report's question beside a card of
 * its own threads that waits on him, in either order, is asked back once, and what the agent says decides. Through the real
 * doors and the store, on both backends, with the switches of daily use. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-own-card-asks'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { __resetOwnCardAsks, askAgainBesideOwnCard } from '../../../src/core/org/own-card-asks.js'
import { keepAskOnThread } from '../../../src/core/org/thread-report-ask.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, openNodeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { keptDecisions } from '../../../src/core/org/undecided.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import { refuseSameAsk } from '../../../src/core/same-ask-tree.js'
import { readStatusReport } from '../../../src/core/session-hooks/builtins.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { setTaskReport } from '../../../src/core/sessions/report-set.js'
import { applyStatusAnswer } from '../../../src/core/sessions/status-question.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'

type Any = any
const SID = '5e55104a-0000-4000-8000-0000000ca4d5'
const KIND = { user_kind: 'spending', user_kind_why: 'the dearer one costs twice the budget he set' }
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
  /** The turn's end: its first answer, and what the session says when it is asked once more (null: nobody answers). */
  const turnEnds = async (first: string, second: string | null) => {
    const asked: string[] = []
    const out = await askAgainBesideOwnCard({ sessionId: SID, taskId: id, report: readStatusReport(first)!, answer: first, prompt: 'Where does it stand?', read: readStatusReport,
      ask: async (p) => { asked.push(p); if (second === null) throw new Error('no answer'); return second } })
    expect(await applyStatusAnswer(id, SID, out.report, Date.now())).toBe(true)
    await derive()
    return asked
  }

  // A home of its own each: what another task asked is no part of it.
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs(); __resetOwnCardAsks()
    const made = await addTask({ title: 'Fence', category: 'Garden', project: 'Fence' } as Any)
    id = made.task.id
    await updateTaskRaw(id, () => ({ threads_on: true, session_id: SID, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
    T = (await fileThreadMessage(id, { text: 'Which wood for the fence?', via: 'chat', at: new Date().toISOString() } as Any)).thread.id
  })
  afterEach(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
  it('task_report_set beside a waiting card is refused once, by the card; named, the question stays on that card alone', async () => {
    await card()
    const why = await report(AGAIN).catch((e: Any) => e)
    expect([why.code, why.status]).toEqual(['same_ask', 409])
    for (const says of [T, CARD, 'same_as', 'same_ask_reason']) expect(why.message).toContain(says)
    expect((await task()).status_report?.ask).toBeUndefined()
    await report(AGAIN, { same_as: T }); await derive()
    expect(await asking()).toEqual([T])
    expect((await task()).status_report).toMatchObject({ state: 'needs' })
    expect((await task()).status_report.ask ?? (await task()).status_report.same_as).toBeUndefined()
    // Read again, it does not come back beside the card it was left to.
    await derive(); expect(await asking()).toEqual([T])
  })

  it('another decision, said so, is put beside it, and is not asked about again while it stands', async () => {
    await card()
    await report(OTHER, { same_ask_reason: 'it is about grit, not about the posts' }); await derive()
    expect(await asking()).toHaveLength(2)
    expect(await turnEnds(answerOf(OTHER), null)).toEqual([])
    expect(await asking()).toHaveLength(2)
  })

  it('the turn\'s end is asked once more, and its word decides: "different" of other tasks\' asks was no word on this card', async () => {
    await card()
    const asked = await turnEnds(answerOf(AGAIN, '\nFOR_USER_ASK_SAME: different'), answerOf(AGAIN, `\nFOR_USER_ASK_SAME: ${T}`))
    expect(asked).toHaveLength(1)
    for (const says of [T, CARD, 'FOR_USER_ASK_SAME']) expect(asked[0]).toContain(says)
    // One thing to do with the question, never two: name the card, or say "different".
    for (const other of ['leave it out', 'it is shown']) expect(asked[0]).not.toContain(other)
    expect(await asking()).toEqual([T])
    expect((await task()).status_report.ask).toBeUndefined()
  })

  it('the turn\'s end names the card at once: nothing is asked, one card', async () => {
    await card()
    expect(await turnEnds(answerOf(AGAIN, `\nFOR_USER_ASK_SAME: ${T}`), null)).toEqual([])
    expect(await asking()).toEqual([T])
  })

  // Asked once more, a session often writes only its word on the cards: the question is then the one it asked first, never lost.
  it.each([
    ['no question line', ''],
    ['its question "unchanged"', '\nFOR_USER_ASK: unchanged'],
    ['its question without its kind', `\nFOR_USER_ASK: ${AGAIN}`],
  ])('"different" with %s: the question is kept, both show, and it is not asked about again', async (_what, said) => {
    await card()
    expect(await turnEnds(answerOf(AGAIN), `FOR_USER_STATE: needs-you${said}\nFOR_USER_ASK_SAME: different`)).toHaveLength(1)
    expect((await task()).status_report.ask).toBe(AGAIN)
    expect(await asking()).toHaveLength(2)
    expect(await turnEnds(answerOf(AGAIN), null)).toEqual([])
  })

  it.each(['different from <card>, which is about the posts', '"different" from <card>', 'none: <card> is about the posts'])('its word before the card\'s id: %s, and both show', async (says) => {
    await card()
    expect(await turnEnds(answerOf(AGAIN), `FOR_USER_STATE: needs-you\nFOR_USER_ASK_SAME: ${says.replace('<card>', T)}`)).toHaveLength(1)
    expect((await task()).status_report.ask).toBe(AGAIN)
    expect(await asking()).toHaveLength(2)
    expect(await turnEnds(answerOf(AGAIN), null)).toEqual([])
  })

  it('only the card\'s id, the question left out: that card alone, and it keeps the question when its words move on unanswered', async () => {
    await card()
    expect(await turnEnds(answerOf(AGAIN), `FOR_USER_STATE: needs-you\n**FOR_USER_ASK_SAME:** ${T}`)).toHaveLength(1)
    expect(await asking()).toEqual([T])
    await derive()
    expect((await task()).status_report.ask).toBeUndefined()
    await patchThread(id, T, { state: 'working', reply: 'The yard is asked for its price first.' } as Any, `task:${id}` as Any)
    await derive()
    expect((await threads()).flatMap((t) => keptDecisions(t as Any).map((r) => [t.id, r.ask]))).toEqual([[T, CARD]])
    expect((await task()).status_report.ask, 'asked once, on the card').toBeUndefined()
  })

  it('nobody answers: the question is kept, and both show', async () => {
    await card()
    expect(await turnEnds(answerOf(AGAIN), null)).toHaveLength(1)
    expect((await task()).status_report.ask).toBe(AGAIN)
    expect(await asking()).toHaveLength(2)
  })

  it('its second answer asks it still with its kind cut short and says nothing of the card: nobody read it as the same, so the question is kept and both show', async () => {
    await card()
    expect(await turnEnds(answerOf(AGAIN), answerOf(AGAIN).replace('spending: the', 'as said: the'))).toHaveLength(1)
    expect((await task()).status_report).toMatchObject({ state: 'needs', ask: AGAIN })
    expect(await asking()).toHaveLength(2)
  })

  it.each([['names no card', ''], ['cannot tell', '\nFOR_USER_ASK_SAME: not sure']])('its second answer needs him still, its question left out, and it %s: the question is kept and both show', async (_what, says) => {
    await card()
    expect(await turnEnds(answerOf(AGAIN), `FOR_USER_STATE: needs-you${says}`)).toHaveLength(1)
    expect((await task()).status_report).toMatchObject({ state: 'needs', ask: AGAIN })
    expect(await asking()).toHaveLength(2)
  })

  it('the other order: a card put up while the report asks takes the question when it is the same word for word', async () => {
    await report(AGAIN); await derive()
    const U = (await fileThreadMessage(id, { text: 'And the gate?', via: 'chat', at: new Date(Date.now() + 5).toISOString(), newThread: true } as Any)).thread.id
    const up = (more: Any = {}) => patchThread(id, U, { state: 'needs', ask: CARD, reply: 'Larch is cheaper, oak lasts. Once you pick, I order the posts.', options: OPTIONS.map((label) => ({ label })), ...KIND, ...more } as Any, `task:${id}` as Any)
    await up({ ask: AGAIN }); await derive()
    expect((await threads()).filter((t) => t.state === 'needs' || t.reportAsk).map((t) => t.id)).toEqual([U])
    expect((await task()).status_report.ask).toBeUndefined()
  })

  // 2026-12-26: a task of another project wrote a report for a private one, and the refusal quoted that task's card to it.
  it.each([['of another project', 'Pond', false], ['of the same project', 'Fence', true]] as const)('another task %s that writes for this one under the private mark reads its words: %s', async (_who, project, _told) => {
    const told = project === 'Fence', S = (await addTask({ title: 'Writer', category: 'Garden', project } as Any)).task.id
    await updateTaskRaw(id, () => ({ sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } } as Any), { push: false })
    const says = (e: Any, words: string[], read: string) => {
      expect(e.code).toBe('same_ask')
      for (const w of words) expect(e.message.includes(w), `${w} in: ${e.message}`).toBe(told)
      expect(e.message.includes(`(${read} reads it)`), e.message).toBe(!told)
      expect(e.message).toContain('same_ask_reason')
    }
    // Its card waits on him: a report the other task writes for it.
    await card()
    says(await setTaskReport(id, { state: 'needs', ask: AGAIN, ask_kind: 'single', ask_options: OPTIONS, ask_more: 'Once you pick, I order them.', ...KIND }, { taskId: S, title: 'Writer', sessionId: SID }).catch((e: Any) => e), [CARD], `thread_get {"id":"${T}","task":"${id}"}`)
    // Its report asks him: a card the other task puts on its Threads.
    await patchThread(id, T, { state: 'closed', close_why: 'The posts are ordered.' } as Any, `task:${id}` as Any).catch(() => {})
    await report(OTHER, { same_ask_reason: 'it is about grit, not about the posts' }); await derive()
    const U = (await fileThreadMessage(id, { text: 'And the gate?', via: 'chat', at: new Date(Date.now() + 5).toISOString(), newThread: true } as Any)).thread.id
    says(await patchThread(id, U, { state: 'needs', ask: 'Paint or oil for the gate?', reply: 'Paint lasts longer. Once you pick, I start.', options: OPTIONS.map((label) => ({ label })), ...KIND } as Any, `task:${S}` as Any).catch((e: Any) => e), [OTHER], `task_get {"id":"${id}"}`)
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
    // A report's new question is still held beside the card's: that door keeps its check.
    await expect(report('Which day should the yard deliver?')).rejects.toThrow(/already waits on his decision/)
  })

  it('a card line of a reply is written, and that turn\'s end asks', async () => {
    await report(AGAIN); await derive()
    await patchThread(id, T, { state: 'needs', ask: CARD, reply: 'Larch is cheaper, oak lasts. Once you pick, I order the posts.', options: OPTIONS.map((label) => ({ label })), ...KIND } as Any, `task:${id}` as Any, undefined, { line: true })
    expect(await turnEnds(answerOf(AGAIN), answerOf(AGAIN, `\nFOR_USER_ASK_SAME: ${T}`))).toHaveLength(1)
    expect(await asking()).toEqual([T])
  })
})
