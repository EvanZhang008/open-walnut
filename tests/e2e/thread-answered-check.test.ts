/**
 * A node's reply that answers his question marks the question's thread answered in that turn, on a
 * real server (experiment threads_each_question, src/core/org/thread-answered-check.ts; 2026-11-25,
 * the reported case: his question's turn ended on an interim reply, a teammate's result woke the
 * node 17 minutes later, the node wrote the real answer in its chat, and the thread stayed working
 * with the interim reply on it, folded out of his sight).
 *
 * He types in the chat of a task with Threads on (the phone's send route), the turn ends as a real
 * one does and the status question is the one the turn-complete hook arms (tests/helpers/reply-card-flow.ts).
 * The first turn ends on the interim reply, its status answer keeping the thread working; the second,
 * started by a teammate's notice, ends on the real answer with no line for the thread.
 *
 * What's real: server (not isolated, so its job keeps the node's answers under his messages, as
 * production does), routes, task and threads stores, the send path, the turn end, the status
 * question and its answer, the read of the turn's reply from the transcript. Mocked: constants, the
 * daemon file reader, the CLI (a recorded fake session), and the fast model at its one seam.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-answered-check'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { eachQuestionNow } from '../../src/core/org/thread-question.js'
import { setAnsweredJudgeOverride } from '../../src/core/org/thread-answered-check.js'
import { cardView } from '../../src/core/org/thread-view.js'
import { cliTakes, filedUnder, flow, listed, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000ea2c1'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Reading the timetable.'
const NOTICE = '<walnut-message kind="notification" from="Walnut: subtask" outcome="done">The timetable reader finished: its result is in its report.</walnut-message>'
const INTERIM = 'I am looking into it: a subagent is reading the Saturday timetable now, and I will come back with the answer.'
const REAL = 'The 7:10 from the central station reaches the coast at 8:42: it is the only train before nine on Saturday.'

/** The replies that answer a question, by a few words of each: the model's stand-in names that question's number, and its second read agrees. */
const ANSWERS: Array<[reply: string, question: string]> = [
  ['reaches the coast at 8:42', 'Which train reaches the coast'],
  ['closes at five on Sunday', 'When does the hardware shop'],
  ['harbour freezes over', 'Why does the ferry'],
]
/** Replies about another matter that the list call's stand-in still names a question for; `second` is what its second read then says. */
const MISNAMED: Array<[reply: string, question: string, second: string]> = [
  ['two sign-in letters went out', 'When does the garden gate', '"-" => NO'],
  ['arrives within a week by post', 'When does the garden gate', '"The gate gets its new lock on Friday." => YES'],
]

/** The number of the listed question whose words hold `q` (the list is "<n>. ..." entries); 1 when the input lists one question unnumbered. */
function numberOf(input: string, q: string): number {
  const entries = [...input.matchAll(/^(\d+)\. ([\s\S]*?)(?=^\d+\. |^<<)/gm)]
  if (!entries.length) return 1
  return Number(entries.find((e) => e[2].includes(q))?.[1] ?? 0)
}

/** What the model was asked, and what it said: the number of the question a reply answers, else NONE. */
const judged: Array<{ input: string; said: string }> = []
/** The judgements of the one reply holding these words (its own call, whenever it ran). */
const judgedOn = (words: string) => judged.filter((j) => j.input.includes(words))
/** The second reads: one question alone beside the reply. */
const confirmed: Array<{ input: string; said: string }> = []
const confirmedOn = (words: string) => confirmed.filter((j) => j.input.includes(words))

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Weekend trip helper', project: 'Trips' })
  setAnsweredJudgeOverride(async (input) => {
    const hit = [...ANSWERS, ...MISNAMED].find(([reply]) => input.includes(reply))
    const n = hit ? numberOf(input, hit[1]) : 0
    const said = n ? `ANSWERED: ${n}` : 'NONE'
    judged.push({ input, said })
    return said
  }, async (input) => {
    const hit = ANSWERS.find(([reply, question]) => input.includes(reply) && input.includes(question))
    const said = hit ? `"${hit[0]}" => YES` : MISNAMED.find(([reply]) => input.includes(reply))?.[2] ?? '"-" => NO'
    confirmed.push({ input, said })
    return said
  })
}, 40_000)

afterAll(async () => {
  setAnsweredJudgeOverride(null)
  await stopFlow()
})

async function switches(each: boolean): Promise<void> {
  await setTag(false, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: each })
  await vi.waitFor(() => { expect(eachQuestionNow()).toBe(each) }, { timeout: 5000 })
}

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

/** The ref the question lists a thread under, found by the start of its title. */
function refOf(prompt: string, title: string): string {
  const i = listed(prompt).findIndex((t) => title.startsWith(t.replace(/…$/, '').slice(0, 30)))
  if (i < 0) throw new Error(`"${title}" not listed in:\n${prompt}`)
  return `t${i + 1}`
}

/** He asks; the turn ends on the interim reply with a line that keeps his thread working. Its id. */
async function askAndPromise(question: string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = filedUnder(rows[0])
  flow.statusAnswer = (prompt) => `${WORKING}\nFOR_USER_THREAD: ${refOf(prompt, question)} | working | Checking the Saturday timetable for him.`
  await questionAfter(await turnEnds(rows, INTERIM))
  return id
}

describe('a reply that answers his question marks its thread answered', () => {
  it('flag on: the interim reply leaves it working; the real answer in a later turn he did not start marks it answered, with the answer on it', async () => {
    await switches(true)
    const id = await askAndPromise('Which train reaches the coast before nine on Saturday?')
    // The interim reply came with the node's own working line for the thread: the line is the node's
    // word on that reply, so no model reads it (2026-11-29), and the thread stays as the line wrote it.
    await new Promise((r) => setTimeout(r, 1500))
    expect(judgedOn(INTERIM)).toHaveLength(0)
    let t = await thread(id)
    expect(t).toMatchObject({ state: 'working', reply: 'Checking the Saturday timetable for him.' })
    expect(t.messages[0].answer?.text).toBe(INTERIM)

    // A teammate's result wakes the node; it writes the real answer, and its status answer has no line for the thread.
    flow.statusAnswer = WORKING
    await questionAfter(await noticeTurnEnds(NOTICE, REAL))
    await vi.waitFor(async () => { expect((await thread(id)).state).toBe('answered') }, { timeout: 10_000 })
    expect(judged).toHaveLength(1)
    expect(judged[0].said).toBe('ANSWERED: 1')
    expect(judged[0].input).toContain('Which train reaches the coast before nine on Saturday?')
    // The question the list call named was read once more, alone beside the reply, and confirmed.
    expect(confirmedOn(REAL).map((j) => j.said)).toEqual(['"reaches the coast at 8:42" => YES'])
    expect(confirmedOn(REAL)[0].input).toContain('Which train reaches the coast before nine on Saturday?')
    expect(confirmed.filter((j) => j.input.includes(INTERIM))).toHaveLength(0)
    t = await thread(id)
    expect(t.messages[0].answer).toMatchObject({ text: REAL, sid: SID })
    // The working summary is gone: his card's line is the answer's own.
    expect(t.reply).toBeUndefined()
    expect(cardView(t).summary).toMatchObject({ by: 'walnut', from: 'answer' })
    expect(cardView(t).summary.text).toContain('The 7:10 from the central station')

    // While he has not reacted, the answer the check put there may still be replaced: the next reply is judged too.
    flow.statusAnswer = WORKING
    await questionAfter(await noticeTurnEnds(NOTICE, `Again: ${REAL}`))
    await vi.waitFor(async () => { expect((await thread(id)).messages[0].answer?.text).toBe(`Again: ${REAL}`) }, { timeout: 10_000 })
    expect(judged).toHaveLength(2)
    expect((await thread(id)).messages[0].answer).toMatchObject({ judged: true })

    // He marks it read on his card: the answer is his, and the next turn asks the model nothing.
    const read = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ known: 'all' }) })
    expect(read.status, await read.clone().text()).toBe(200)
    await questionAfter(await noticeTurnEnds(NOTICE, `Once more: ${REAL}`))
    await new Promise((r) => setTimeout(r, 1500))
    expect(judged).toHaveLength(2)
    expect((await thread(id)).messages[0].answer?.text).toBe(`Again: ${REAL}`)
  }, 120_000)

  it('a busy node: eight replies about other matters, then the real answer in a turn he did not start, still marks his thread answered', async () => {
    const id = await askAndPromise('When does the hardware shop near the station close on Sunday?')
    flow.statusAnswer = WORKING
    const plot = (i: number) => `Plot ${i} update: the larch fence posts for plot ${i} are ordered and arrive on Thursday morning by van.`
    for (let i = 1; i <= 8; i++) await questionAfter(await noticeTurnEnds(NOTICE, plot(i)))
    // The check runs after each status answer, not awaited: wait for each reply's own judgement, never a global count.
    for (let i = 1; i <= 8; i++) await vi.waitFor(() => { expect(judgedOn(plot(i)).map((j) => j.said)).toEqual(['NONE']) }, { timeout: 10_000 })
    const real = 'The hardware shop near the station closes at five on Sunday and opens again at nine on Monday.'
    await questionAfter(await noticeTurnEnds(NOTICE, real))
    await vi.waitFor(async () => { expect((await thread(id)).state).toBe('answered') }, { timeout: 10_000 })
    expect(judgedOn(real).map((j) => j.said)).toEqual(['ANSWERED: 1'])
    expect((await thread(id)).messages[0].answer?.text).toBe(real)
  }, 240_000)

  it('a reply about another matter that the list call names a question for: the second read refuses it and the thread stays as it was (2026-11-26)', async () => {
    const id = await askAndPromise('When does the garden gate get its new lock?')
    flow.statusAnswer = WORKING
    const asIs = async () => {
      const t = await thread(id)
      expect(t).toMatchObject({ state: 'working', reply: 'Checking the Saturday timetable for him.' })
      expect(t.messages[0].answer?.text).toBe(INTERIM)
    }
    // The second read says NO.
    const other = 'The sign-in for the seed catalogue ran out this morning, so two sign-in letters went out where one was meant to go.'
    await questionAfter(await noticeTurnEnds(NOTICE, other))
    await vi.waitFor(() => { expect(confirmedOn(other).map((j) => j.said)).toEqual(['"-" => NO']) }, { timeout: 10_000 })
    expect(judgedOn(other).map((j) => j.said)).toEqual(['ANSWERED: 1'])
    expect(confirmedOn(other)[0].input).toContain('When does the garden gate get its new lock?')
    await new Promise((r) => setTimeout(r, 1000))
    await asIs()
    // The second read says YES on words the reply does not hold: no better.
    const loose = 'The catalogue order for the spring seeds went out on Tuesday and arrives within a week by post.'
    await questionAfter(await noticeTurnEnds(NOTICE, loose))
    await vi.waitFor(() => { expect(confirmedOn(loose).map((j) => j.said)).toEqual(['"The gate gets its new lock on Friday." => YES']) }, { timeout: 10_000 })
    await new Promise((r) => setTimeout(r, 1000))
    await asIs()
  }, 120_000)

  // 2026-11-29, real use: the node's line said waiting for a thread it had handed to a team; seconds
  // later this check read the same reply, found it explained what he asked, and marked it answered.
  it('the node\'s own line wins: a waiting line for his question, and the same reply explaining it, leaves the thread waiting', async () => {
    await switches(true)
    const question = 'Why does the ferry to the island stop running in winter?'
    await say(question)
    const rows = await cliTakes()
    const id = filedUnder(rows[0])
    const why = 'The ferry stops in winter because the island harbour freezes over; the ferry team is checking the first spring sailing now.'
    flow.statusAnswer = (prompt) => `${WORKING}\nFOR_USER_THREAD: ${refOf(prompt, question)} | waiting | The ferry team checks the first spring sailing.`
    await questionAfter(await turnEnds(rows, why))
    await vi.waitFor(async () => { expect((await thread(id)).state).toBe('pending') }, { timeout: 10_000 })
    await new Promise((r) => setTimeout(r, 2000))
    // The model never reads his question beside this reply (other questions still waiting may be): the thread is the node's, by its line of this turn.
    expect(judgedOn(why).filter((j) => j.input.includes(question))).toHaveLength(0)
    expect(await thread(id)).toMatchObject({ state: 'pending', reply: 'The ferry team checks the first spring sailing.' })
    // A later reply with no line for it is judged again as before.
    flow.statusAnswer = WORKING
    const later = `Again: ${why}`
    await questionAfter(await noticeTurnEnds(NOTICE, later))
    await vi.waitFor(async () => { expect((await thread(id)).state).toBe('answered') }, { timeout: 10_000 })
    expect(judgedOn(later).map((j) => j.said)).toEqual(['ANSWERED: 1'])
  }, 60_000)

  it('flag off: the same flow changes nothing and asks no model', async () => {
    await switches(false)
    const before = judged.length
    const id = await askAndPromise('Which bike shop near the north fence is open on Sunday?')
    flow.statusAnswer = WORKING
    await questionAfter(await noticeTurnEnds(NOTICE, 'The shop by the north fence opens at ten on Sunday and closes at four, the only one open that day.'))
    await new Promise((r) => setTimeout(r, 2000))
    expect(judged).toHaveLength(before)
    expect(confirmed.filter((j) => j.input.includes('north fence'))).toHaveLength(0)
    const t = await thread(id)
    expect(t).toMatchObject({ state: 'working', reply: 'Checking the Saturday timetable for him.' })
    expect(t.messages[0].answer?.text).toBe(INTERIM)
  }, 90_000)
})
