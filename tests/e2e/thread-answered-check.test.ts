/**
 * A node's reply that answers his question marks the question's thread answered in that turn, on a
 * real server (experiment threads_each_question, src/core/org/thread-answered-check.ts; 2026-11-25,
 * the reported case: his question's turn ended on an interim reply, a teammate's result woke the
 * node 17 minutes later, the node wrote the real answer in its chat, and the thread stayed working
 * with the interim reply on it, folded out of his sight).
 *
 * He types in the chat of a task with Threads on (the phone's send route), the turn ends as a real
 * one does and the status question is the one the turn-complete hook arms (tests/helpers/reply-card-flow.ts).
 * Only his questions of the turn the reply ends are read (2026-11-30): a turn a teammate's notice
 * started holds none, and a question of an earlier turn is the node's own line's to answer.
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

/** The model's stand-ins: the list call names the question a reply answers, the second read agrees for a real answer. */
const judge = async (input: string): Promise<string> => {
  const hit = [...ANSWERS, ...MISNAMED].find(([reply]) => input.includes(reply))
  const n = hit ? numberOf(input, hit[1]) : 0
  const said = n ? `ANSWERED: ${n}` : 'NONE'
  judged.push({ input, said })
  return said
}
const confirm = async (input: string): Promise<string> => {
  const hit = ANSWERS.find(([reply, question]) => input.includes(reply) && input.includes(question))
  const said = hit ? `"${hit[0]}" => YES` : MISNAMED.find(([reply]) => input.includes(reply))?.[2] ?? '"-" => NO'
  confirmed.push({ input, said })
  return said
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Weekend trip helper', project: 'Trips' })
  setAnsweredJudgeOverride(judge, confirm)
  await switches(true)
}, 40_000)

afterAll(async () => {
  setAnsweredJudgeOverride(null)
  await stopFlow()
})

/** `tag`: card lines on, where the check reads only the reply's own turn; off, no turn bound (as before card lines). */
async function switches(each: boolean, tag = false): Promise<void> {
  await setTag(tag, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: each })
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

/** He asks; the turn ends on `reply` with the status answer `status` (a line for his thread, or none). Its id. */
async function askAndEnd(question: string, reply: string, status: string | ((prompt: string) => string)): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = filedUnder(rows[0])
  flow.statusAnswer = status
  await questionAfter(await turnEnds(rows, reply))
  return id
}

describe('a reply that answers his question marks its thread answered', () => {
  it('flag on: the reply of his question\'s own turn marks it answered, with the answer on it', async () => {
    await switches(true)
    const id = await askAndEnd('Which train reaches the coast before nine on Saturday?', REAL, WORKING)
    await vi.waitFor(async () => { expect((await thread(id)).state).toBe('answered') }, { timeout: 10_000 })
    expect(judgedOn(REAL).map((j) => j.said)).toEqual(['ANSWERED: 1'])
    expect(judgedOn(REAL)[0].input).toContain('Which train reaches the coast before nine on Saturday?')
    // The question the list call named was read once more, alone beside the reply, and confirmed.
    expect(confirmedOn(REAL).map((j) => j.said)).toEqual(['"reaches the coast at 8:42" => YES'])
    const t = await thread(id)
    expect(t.messages[0].answer).toMatchObject({ text: REAL, sid: SID, judged: true })
    expect(t.reply).toBeUndefined()
    expect(cardView(t).summary).toMatchObject({ by: 'walnut', from: 'answer' })
    expect(cardView(t).summary.text).toContain('The 7:10 from the central station')
    // With card lines off there is no turn bound (146f0b64f3): a later reply may still be read for
    // this judged answer until he reacts; the bound is card lines' (the card lines on case below).
  }, 120_000)

  // 2026-11-30, production: the real answer of an earlier question came in a turn a teammate's result
  // started; the check had been built for that case, and the same breadth attached a reply to a vague
  // question of a week before. A question of an earlier turn is the node's own line's to answer: the
  // status question lists it each turn.
  it('card lines on: an interim reply with its working line, then the real answer in a turn he did not start: the check reads none of it, and the status question asks its line', async () => {
    await switches(true, true)
    const question = 'When does the hardware shop near the station close on Sunday?'
    const id = await askAndEnd(question, INTERIM, (prompt) => `${WORKING}\nFOR_USER_THREAD: ${refOf(prompt, question)} | working | Checking the Saturday timetable for him.`)
    const real = 'The hardware shop near the station closes at five on Sunday and opens again at nine on Monday.'
    flow.statusAnswer = WORKING
    const q = await questionAfter(await noticeTurnEnds(NOTICE, real))
    await new Promise((r) => setTimeout(r, 1500))
    expect(judgedOn(INTERIM)).toHaveLength(0)
    expect(judgedOn(real)).toHaveLength(0)
    expect(await thread(id)).toMatchObject({ state: 'working', reply: 'Checking the Saturday timetable for him.' })
    // The turn's status question asks the node where his question stands.
    expect(listed(q.prompt).some((title) => question.startsWith(title.replace(/\u2026$/, '').slice(0, 30)))).toBe(true)
    await switches(true)
  }, 90_000)

  // Review 2026-11-30: the turn reaches the check by value, from its end through the status question.
  it('card lines on: the reply of his question\'s own turn marks it answered (the turn its end saw is the one read); a later turn he did not start is never read for it', async () => {
    await switches(true, true)
    const reply = 'The hardware shop closes at five on Sunday and opens at eight on Monday.'
    const id = await askAndEnd('When does the hardware shop by the old mill open on Monday?', reply, WORKING)
    await vi.waitFor(async () => { expect((await thread(id)).state).toBe('answered') }, { timeout: 10_000 })
    expect((await thread(id)).messages[0].answer).toMatchObject({ text: reply, judged: true })

    // A teammate's result wakes the node, which writes the answer again: that turn holds no question of
    // his, so nothing is read, the judged answer included (thread-question.ts inReplyTurn bounds rejudge too).
    const before = judged.length
    flow.statusAnswer = WORKING
    await questionAfter(await noticeTurnEnds(NOTICE, `Again: ${reply}`))
    await new Promise((r) => setTimeout(r, 1500))
    expect(judged).toHaveLength(before)
    expect((await thread(id)).messages[0].answer).toMatchObject({ text: reply, judged: true })
    await switches(true)
  }, 120_000)

  // Review 2026-11-30: with card lines off the turn's start came from the last stored turn end, so a
  // question he sent while that turn ran was never read in the next one. Off, there is no turn bound.
  it('card lines off: the real answer in a turn he did not start is read for his question, as before card lines', async () => {
    await switches(true)
    const question = 'Why does the coast train skip the harbour stop on Sundays?'
    const id = await askAndEnd(question, INTERIM, (prompt) => `${WORKING}\nFOR_USER_THREAD: ${refOf(prompt, question)} | working | Checking the Sunday timetable for him.`)
    const real = 'It skips the harbour stop on Sundays because the platform there is closed for repairs until spring.'
    flow.statusAnswer = WORKING
    await questionAfter(await noticeTurnEnds(NOTICE, real))
    await vi.waitFor(() => { expect(judgedOn(real).some((j) => j.input.includes(question))).toBe(true) }, { timeout: 10_000 })
    expect(await thread(id)).toBeTruthy()
  }, 90_000)

  it('a reply about another matter that the list call names his question for: the second read refuses it and the thread stays as it was (2026-11-26)', async () => {
    const other = 'The sign-in for the seed catalogue ran out this morning, so two sign-in letters went out where one was meant to go.'
    const id = await askAndEnd('When does the garden gate get its new lock?', other, WORKING)
    await vi.waitFor(() => { expect(confirmedOn(other).map((j) => j.said)).toEqual(['"-" => NO']) }, { timeout: 10_000 })
    expect(judgedOn(other).map((j) => j.said)).toEqual(['ANSWERED: 1'])
    expect(confirmedOn(other)[0].input).toContain('When does the garden gate get its new lock?')
    await new Promise((r) => setTimeout(r, 1000))
    expect((await thread(id)).state).not.toBe('answered')
    // The second read says YES on words the reply does not hold: no better.
    const loose = 'The catalogue order for the spring seeds went out on Tuesday and arrives within a week by post.'
    const id2 = await askAndEnd('When does the garden gate get its second lock?', loose, WORKING)
    await vi.waitFor(() => { expect(confirmedOn(loose).map((j) => j.said)).toEqual(['"The gate gets its new lock on Friday." => YES']) }, { timeout: 10_000 })
    await new Promise((r) => setTimeout(r, 1000))
    expect((await thread(id2)).state).not.toBe('answered')
  }, 120_000)

  // 2026-11-30, production: a reply about another matter was attached to "what is going on"-style
  // words he had asked seven days before in an unrelated thread, both reads saying yes.
  it('card lines on: an old open question with vague words, then a turn about something else: the question is not listed at all, so nothing is marked', async () => {
    await switches(true, true)
    const vague = 'What is going on with it?'
    const id = await askAndEnd(vague, INTERIM, (prompt) => `${WORKING}\nFOR_USER_THREAD: ${refOf(prompt, vague)} | working | Checking the Saturday timetable for him.`)
    // A judge that would say yes to anything.
    const all: string[] = []
    setAnsweredJudgeOverride(async (input) => { all.push(input); return 'ANSWERED: 1' }, async (input) => { all.push(input); return '"The compost bins are emptied and the beds are mulched" => YES' })
    try {
      const reply = 'The compost bins are emptied and the beds are mulched for the winter; the leaf mould goes on next week.'
      await say('Mulch the vegetable beds for the winter.')
      const rows = await cliTakes()
      flow.statusAnswer = WORKING
      await questionAfter(await turnEnds(rows, reply))
      await new Promise((r) => setTimeout(r, 1500))
      expect(all.filter((input) => input.includes(vague))).toEqual([])
      expect(await thread(id)).toMatchObject({ state: 'working' })
      expect((await thread(id)).messages[0].answer?.text).toBe(INTERIM)
    } finally {
      setAnsweredJudgeOverride(judge, confirm)
      await switches(true)
    }
  }, 90_000)

  // 2026-11-29, real use: the node's line said waiting for a thread it had handed to a team; seconds
  // later this check read the same reply, found it explained what he asked, and marked it answered.
  it('the node\'s own line wins: a waiting line for his question, and the same reply explaining it, leaves the thread waiting', async () => {
    await switches(true)
    const question = 'Why does the ferry to the island stop running in winter?'
    const why = 'The ferry stops in winter because the island harbour freezes over; the ferry team is checking the first spring sailing now.'
    const id = await askAndEnd(question, why, (prompt) => `${WORKING}\nFOR_USER_THREAD: ${refOf(prompt, question)} | waiting | The ferry team checks the first spring sailing.`)
    await vi.waitFor(async () => { expect((await thread(id)).state).toBe('pending') }, { timeout: 10_000 })
    await new Promise((r) => setTimeout(r, 2000))
    // The model never reads his question beside this reply: the thread is the node's, by its line of this turn.
    expect(judgedOn(why).filter((j) => j.input.includes(question))).toHaveLength(0)
    expect(await thread(id)).toMatchObject({ state: 'pending', reply: 'The ferry team checks the first spring sailing.' })
  }, 60_000)

  it('flag off: the same flow changes nothing and asks no model', async () => {
    await switches(false)
    const before = judged.length
    const id = await askAndEnd('Which bike shop near the north fence is open on Sunday?', 'The shop by the north fence opens at ten on Sunday and closes at four, the only one open that day.', WORKING)
    await new Promise((r) => setTimeout(r, 2000))
    expect(judged).toHaveLength(before)
    expect(confirmed.filter((j) => j.input.includes('north fence'))).toHaveLength(0)
    expect((await thread(id)).state).not.toBe('answered')
  }, 90_000)
})
