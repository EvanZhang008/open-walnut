/**
 * A decision written on a sub-card lands as a decision with its buttons, with threads_followup_joins
 * on or off, on a lead and on a child task (QA r23, child ON: his ask was filed on a sub-card, the
 * session wrote state="needs" with options on that sub-card, and the card read answered with no option
 * buttons anywhere, also after a reload).
 *
 * The shape, as the run had it: the matter card M; a sub-card S kept under M (the reply gave M words
 * of its own, rule (g) of thread-followup-joins.ts); his next messages filed on S (here his Follow ups
 * on it: a chat message no longer joins his last one's thread by its timing); the turn: an open line
 * for S, words, S state="needs" with ask, options, kind, why and latest. His first two messages are
 * chat until a thread takes them (thread-chat-first.ts): the session opens each with thread_create from chat.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-followup-joins-decision-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { followUpJoinsNow, threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { cliTakesAndAnswers, filedUnderNow, flow, opensHisChat, restartFlow, resultEnds, say, setTag, startFlow, stopFlow, stopHook, stopHookContinues, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f0d1'
const CHILD_SID = '5e55104a-0000-4000-8000-00000000f0d2'
// The switches of the run (QA r23, production's own set), threads_followup_joins aside.
const FLAGS = Object.fromEntries([
  'threads_ack_stays',
  'threads_ask_is_needs',
  'threads_box_input',
  'threads_card_boxes',
  'threads_card_check',
  'threads_card_full',
  'threads_card_stream',
  'threads_card_whole',
  'threads_close_motion',
  'threads_close_settled',
  'threads_decision_one_card',
  'threads_done_group',
  'threads_done_has_result',
  'threads_feed_stable',
  'threads_fold_by_state',
  'threads_hand_quoted',
  'threads_holding_ack',
  'threads_join_later',
  'threads_layers',
  'threads_layers_auto',
  'threads_line_words_current',
  'threads_modes',
  'threads_one_card',
  'threads_one_matter',
  'threads_pop_up',
  'threads_reply_is_card',
  'threads_reply_said',
  'threads_sqlite',
].map((f) => [f, true]))

async function switches(joins: boolean): Promise<void> {
  await setTag(true, { ...FLAGS, threads_followup_joins: joins })
  await vi.waitFor(() => { expect(threadsLayersNow()).toBe(true); expect(replyIsCardNow()).toBe(true); expect(followUpJoinsNow()).toBe(joins) }, { timeout: 5000 })
}
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
/** His message, in the chat or as a Follow up on `threadId`, and the thread it went to. */
async function asks(text: string, threadId?: string) { await say(text, threadId); const rows = await cliTakesAndAnswers(); return { rows, id: await filedUnderNow(rows[0]!) } }
const line = (id: string, more = '') => `<walnut-card thread="${id}" state="answered"${more}/>`

/**
 * One turn as a real one goes: the reply streams, the Stop check reads it, and when it sends back a
 * thread his message went to with no line, the session answers with that line alone, as its own
 * message of the turn (the run: the matter card's line came after the Stop hook); then the turn ends.
 */
async function turn(rows: Awaited<ReturnType<typeof asks>>['rows'], reply: string): Promise<string> {
  const stop = await stopHook(reply)
  const owed = [...(stop.reason ?? '').matchAll(/<walnut-card thread="th-[0-9a-f]+" state="answered"\/>/g)].map(([l]) => l)
  if (stop.decision !== 'block' || !owed.length) {
    await turnEnds(rows, reply)
    return stop.reason ?? ''
  }
  await streamMessage(reply, rows)
  await stopHookContinues(stop.reason!)
  const more = owed.join('\n')
  await streamMessage(more)
  await resultEnds(rows, more)
  return stop.reason!
}

/** From here the flow runs on a child task of the lead, with its own session, as a child's node does. */
async function onChild(): Promise<void> {
  const child = (await addTask({ title: 'Raised bed costs', project: 'Allotment', parent_task_id: flow.taskId })).task.id
  const runner = (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions
  await createSessionRecord(CHILD_SID, child, 'Allotment', WALNUT_HOME)
  await updateSessionRecord(CHILD_SID, { process_status: 'idle' })
  await updateTaskRaw(child, { phase: 'IN_PROGRESS', session_id: CHILD_SID }, { source: 'test' })
  const on = await fetch(`${flow.base}/api/tasks/${child}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: true }) })
  expect(on.status).toBe(200)
  runner.set(CHILD_SID, { ...(runner.get(flow.sid) as object), sessionId: CHILD_SID })
  flow.taskId = child
  flow.sid = CHILD_SID
}

/**
 * The run's shape: M answered; S his new thread, kept under M as its line asked (the reply gives M its
 * own words); two messages of his on S, the second answered by a decision line on S.
 */
async function decisionOnSubCard(tag: string): Promise<{ m: string; s: string; before: ReadonlySet<string> }> {
  const before = new Set((await threads()).map((t) => t.id))
  const first = await asks(`${tag}: how much compost does the new bed take?`)
  // The session opens each of his chat messages with thread_create from chat (a status answer's line naming his held chat writes nothing; a reply's own line still writes it).
  const m = await opensHisChat(`Compost for the ${tag} bed`, { tldr: 'Four barrows, answered.' })
  expect(m).toBe(first.id)
  await turn(first.rows, `About four barrows for a three metre bed.\n\n${line(m)}`)
  const second = await asks(`${tag}: and what would bagged compost cost instead?`)
  const s = await opensHisChat('Bagged compost price', { tldr: 'Twice the price per barrow, answered.' })
  expect(s).toBe(second.id)
  await turn(second.rows, `Bagged it is about twice the price per barrow.\n\n${line(s, ` under="${m}"`)}\n\nThe four barrows from the heap stay the cheaper way.\n\n${line(m)}`)
  await vi.waitFor(async () => expect((await thread(s)).branchOf?.id).toBe(m), { timeout: 20_000, interval: 200 })
  // His next messages are filed on S.
  const on = async (text: string) => {
    const r = await asks(text, s)
    expect(r.id).toBe(s)
    return r
  }
  const third = await on(`${tag}: the plot renewal needs checking as well`)
  await turn(third.rows, `<walnut-card open="${s}"/>\nI cannot see the plot renewal date without the letter.\n\n${line(s, ` under="${m}" apart="the plot renewal is its own job" latest="no renewal date without the letter"`)}`)
  const fourth = await on(`${tag}: then the bagged compost, buy it now or wait, your call`)
  const reason = await turn(fourth.rows, `<walnut-card open="${s}"/>\n\nWithout the heap's volume I cannot tell what you save, so this is yours to pick:\n\n1. Wait and measure the heap first.\n2. Buy the bagged compost now.\n\n`
    + `<walnut-card thread="${s}" state="needs" ask="Buy the bagged compost now?" options="Wait and measure the heap first; Buy the bagged compost now" kind="user_own" why="it is your money and your bed" latest="waiting on your pick of the two"/>`)
  expect(reason, 'the Stop check takes the decision as written').not.toContain('was not put to him')
  return { m, s, before }
}

/** His decision is one card in needs with its two buttons: the sub-card it names, or the thread his ask is on. */
async function expectDecision(where: { m: string; s: string; before: ReadonlySet<string> }): Promise<void> {
  await vi.waitFor(async () => {
    const open = (await threads()).filter((t) => !where.before.has(t.id) && !t.closed && !t.mergedInto && !t.movedTo)
    const needs = open.filter((t) => t.state === 'needs')
    expect(needs.map((t) => ({ state: t.state, options: (t.options ?? []).map((o) => o.label) })), JSON.stringify(open.map((t) => [t.id, t.state, t.branchOf?.id, t.messages.length]))).toEqual([
      { state: 'needs', options: ['Wait and measure the heap first', 'Buy the bagged compost now'] },
    ])
    expect([where.s, where.m]).toContain(needs[0]!.id)
  }, { timeout: 20_000, interval: 250 })
}

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  await startFlow({ sid: SID, title: 'Vegetable bed helper', project: 'Allotment' })
}, 60_000)
afterAll(async () => {
  _resetOrgEnabledForTesting()
  await stopFlow()
})

describe('a decision on a sub-card his ask was filed on is one decision with its buttons', () => {
  it('lead, threads_followup_joins on', async () => {
    await switches(true)
    await expectDecision(await decisionOnSubCard('lead on'))
  }, 180_000)

  it('lead, threads_followup_joins off', async () => {
    await switches(false)
    await expectDecision(await decisionOnSubCard('lead off'))
  }, 180_000)

  it('child, threads_followup_joins on, and after a restart', async () => {
    await onChild()
    await switches(true)
    const where = await decisionOnSubCard('child on')
    await expectDecision(where)
    await restartFlow(() => {})
    await expectDecision(where)
  }, 240_000)

  it('child, threads_followup_joins off', async () => {
    await switches(false)
    await expectDecision(await decisionOnSubCard('child off'))
  }, 180_000)
})
