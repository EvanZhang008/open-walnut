/**
 * A quoted hand-off thread the turn answered without opening it, with the card stream in force
 * (threads_card_stream and threads_reply_is_card; review 2026-12-05 round 3): the turn opened another
 * thread's words, so its reply is never filed whole, and the text outside every pair is the only text
 * that can be the quoted thread's answer. The turn's end hands that text to the answered check
 * (reply-card.ts turnEndedWith, ReplyTurn.unpaired); on the check's "yes" it is filed as main files the
 * reply: judged, the thread answered, on the sender, the helper listed. Never the other thread's words.
 *
 * What's real: server, routes, task and threads stores, the send path, the hand-off, the turn end, the
 * status question and its answer, the answered check. Mocked: constants, the daemon file reader, the
 * CLI (a recorded fake session), and the fast model at its one seam. Invented orchard data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-hand-quoted-stream'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { setAnsweredJudgeOverride } from '../../src/core/org/thread-answered-check.js'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag.js'
import type { HandOffResult } from '../../src/core/org/thread-handoff-line.js'
import { cliTakes, filedUnder, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000ea3d7'
const HELPER_SID = '5e55104a-0000-4000-8000-0000000ea3d8'
const STATUS = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the orchard week.'
const FENCE = 'Why does the north fence lean? Have the helper fix it.'
const ANSWER = 'The north fence leans because two posts rotted at the base; the helper replaces them on Thursday.'
const POND = 'The pond is a metre deep at the middle, shallow at the reeds.'

const judge = async (input: string): Promise<string> => (input.includes('two posts rotted') ? 'ANSWERED: 1' : 'NONE')
const confirm = async (input: string): Promise<string> => (input.includes('two posts rotted at the base') ? '"two posts rotted at the base" => YES' : input.includes('two posts rotted under its hinge') ? '"two posts rotted under its hinge" => YES' : '"-" => NO')

let helper = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard week planner', project: 'Orchard' })
  setAnsweredJudgeOverride(judge, confirm)
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_id: true, threads_hand_quoted: true, threads_reply_is_card: true, threads_one_matter: true, threads_card_stream: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(cardStreamNow()).toBe(true) }, { timeout: 5000 })
  helper = (await addTask({ title: 'Mend the orchard fence', project: 'Orchard', parent_task_id: flow.taskId })).task.id
  await createSessionRecord(HELPER_SID, helper, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(HELPER_SID, { process_status: 'idle' })
  await updateTaskRaw(helper, { threads_on: true, phase: 'IN_PROGRESS', session_id: HELPER_SID } as never, { source: 'test' })
}, 40_000)

afterAll(async () => {
  setAnsweredJudgeOverride(null)
  await stopFlow()
})

async function handOn(text: string): Promise<HandOffResult | undefined> {
  const res = await fetch(`${flow.base}/api/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify({ to: helper, title: 'His ask', text }) })
  expect(res.status, await res.clone().text()).toBe(202)
  return ((await res.json()) as { thread_handoff?: HandOffResult }).thread_handoff
}

describe('a quoted thread answered outside the pairs of a turn that opened another thread', () => {
  it('the text outside every pair is its judged answer, the thread answered on the sender; the other thread keeps its own words', async () => {
    await say(FENCE)
    const first = await cliTakes()
    const fence = filedUnder(first[0])
    expect((await handOn(`Your part: fix the fence. He wrote: "${FENCE}"`))?.linked).toEqual([expect.objectContaining({ id: fence, quoted: true })])
    await say('Separately: how deep is the pond?')
    const second = await cliTakes()
    const pond = filedUnder(second[0])
    expect(pond).not.toBe(fence)
    flow.statusAnswer = STATUS
    const reply = [cardOpenLine(pond), POND, cardTagLine(pond, 'answered'), '', ANSWER].join('\n')
    await questionAfter(await turnEnds([...first, ...second], reply))
    await vi.waitFor(async () => {
      const t = (await readThreads(flow.taskId)).threads.find((x) => x.id === fence)!
      expect(t.messages[0]!.answer).toMatchObject({ text: ANSWER, judged: true })
    }, { timeout: 15_000, interval: 100 })
    const file = await readThreads(flow.taskId)
    const t = file.threads.find((x) => x.id === fence)!
    expect(t).toMatchObject({ state: 'answered', tasks: [helper] })
    expect(t.closed).toBeFalsy()
    expect(t.messages[0]!.answer?.text).not.toContain(POND)
    expect(file.threads.find((x) => x.id === pond)!.messages[0]!.answer?.text).toBe(POND)
  }, 60_000)

  // 2026-12-05 14:37Z: the first real turn wrote its opening inline, the first sentence on the tag's line.
  it('the other thread\'s opening written inline, and the answer mid-reply: the same, and no tag stored anywhere', async () => {
    const GATE = 'Why does the south gate stick? Have the helper fix it.'
    const GATE_ANSWER = 'The south gate sticks because two posts rotted under its hinge; the helper resets them on Friday.'
    const WELL = 'The well is six metres deep, with a metre of water after rain.'
    await say(GATE)
    const first = await cliTakes()
    const gate = filedUnder(first[0])
    expect((await handOn(`Your part: fix the gate. He wrote: "${GATE}"`))?.linked).toEqual([expect.objectContaining({ id: gate, quoted: true })])
    await say('Separately: how deep is the well?')
    const second = await cliTakes()
    const well = filedUnder(second[0])
    expect(well).not.toBe(gate)
    flow.statusAnswer = STATUS
    const reply = [`${cardOpenLine(well)} ${WELL}`, cardTagLine(well, 'answered'), '', GATE_ANSWER].join('\n')
    await questionAfter(await turnEnds([...first, ...second], reply))
    await vi.waitFor(async () => {
      const t = (await readThreads(flow.taskId)).threads.find((x) => x.id === gate)!
      expect(t.messages[0]!.answer).toMatchObject({ text: GATE_ANSWER, judged: true })
    }, { timeout: 15_000, interval: 100 })
    const file = await readThreads(flow.taskId)
    expect(file.threads.find((x) => x.id === gate)!.messages[0]!.answer?.text).not.toContain(WELL)
    expect(file.threads.find((x) => x.id === well)!.messages[0]!.answer?.text).toBe(WELL)
    expect(JSON.stringify(file)).not.toContain('walnut-card')
  }, 60_000)
})
