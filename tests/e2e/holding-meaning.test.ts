/**
 * Holding words known by what they say, and the Done check's verdict kept, through the real doors on a
 * real server, only the CLI faked (tests/helpers/reply-card-flow.ts). 2026-12-12, QA on a served build:
 * a reworded "I will check first and report after the tests finish" (Chinese) turned a card answered
 * with those words as its description, and the Done check read the line `handed` yet it was "written as
 * given". Each door: a reply's card line, the status answer's line, thread_update, a reply to his request,
 * and the turn's end with a Done check verdict. QA's shapes paraphrased; invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-holding-meaning'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { answeredEmpty, readableOn } from '../../src/core/org/thread-answered-readable.js'
import { descriptionOf } from '../../src/core/org/thread-reply-view.js'
import { resetDoneReads, setDoneJudgeOverride, setDoneReadTimes } from '../../src/core/org/done-has-result.js'
import { doneLateSettled } from '../../src/core/org/done-read.js'
import { flow, noticeTurnEnds, questionAfter, say, setTag, startFlow, stopFlow, cliTakes, turnEnds } from '../helpers/reply-card-flow.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { log } from '../../src/logging/index.js'
import '../../src/ops/index.js'

const SID = '5e55104a-0000-4000-8000-00000000b8e5'
const NOTICE = '[walnut] A teammate task says: the allotment committee met tonight; carry on with your own plan.'
const SWITCHES = {
  threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true,
  threads_line_words_current: true, threads_card_stream: true, threads_reply_said: true, threads_requests: true,
  threads_close_settled: true, threads_layers: true, reply_turn_threads: true, threads_card_full: true,
  threads_done_has_result: true,
}
// Chinese, reworded from QA's shape: "I will go through the planting log first, and report to you once the thermometer reading is in."
const HELD_ZH = '\u6211\u5148\u7ffb\u4e00\u4e0b\u79cd\u690d\u8bb0\u5f55\uff0c\u7b49\u6e29\u5ea6\u8ba1\u8bfb\u6570\u51fa\u6765\u518d\u5411\u4f60\u6c47\u62a5\u3002'
// Chinese: "the planting log is read through, both beds' temperatures are normal, details to follow."
const RESULT_ZH = '\u79cd\u690d\u8bb0\u5f55\u5df2\u7ecf\u7ffb\u5b8c\uff0c\u4e24\u5757\u5730\u7684\u6e29\u5ea6\u90fd\u6b63\u5e38\uff0c\u8be6\u60c5\u7a0d\u540e\u8865\u4e0a\u3002'
// English, reworded from QA's shape.
const HELD_EN = 'Let me go through the sowing log first; I will report back once the soil readings are in.'
// Words no list of holding words knows, which the Done check reads as handed (the model's verdict stands in here).
const HANDED_ONLY = 'The bed layout now sits with the allotment committee.'
// Read handed too, but slower than the turn's wait (review r1 of the fix, B1).
const SLOW_HANDED = 'The compost bins now sit with the allotment committee.'
// Read a result, slower than the card write queue's 10 s hold: an older turn's line that must not land over a newer one.
const SLOW_RESULT = 'Two compost bins fit the corner plot by the shed, ninety centimetres apart.'
const SLOW_MS = { handed: 5_000, result: 11_500 }

const all = async () => (await readThreads(flow.taskId)).threads
const byTitle = async (title: string) => (await all()).find((t) => t.title === title)
const byId = async (id: string) => (await all()).find((t) => t.id === id)
const refOf = (prompt: string, title: string) => new RegExp(`\\b(t\\d+) "${title}"`).exec(prompt)?.[1]
const status = (extra = '') => `FOR_USER_STATE: working\nFOR_USER_NOW: Allotment plan.${extra ? `\n${extra}` : ''}`

async function openBySubject(title: string, words: string): Promise<string> {
  // The session opens it by its call: a status answer opens no thread (status-threads.ts).
  const opened = await asSession('thread_create', { title, text: words, from: 'task', state: 'working', separate_reason: `${title} is its own subject in this test` })
  expect(opened.ok, JSON.stringify(opened)).toBe(true)
  const t = await byTitle(title)
  expect(t, 'opened').toBeTruthy()
  expect(t!.state).toBe('working')
  return t!.id
}

const toldAbout = (id: string) => vi.mocked(log.task.info).mock.calls.filter(([m]) => m === 'reply card lines: refused')
  .flatMap(([, d]) => (d as { refused: Array<{ thread?: string; reason: string; told: string }> }).refused).filter((r) => r.thread === id && r.told === 'now')
const asSession = (name: string, args: Record<string, unknown>) =>
  executeOp(name, args, { apiBase: `${flow.base}/api/v1`, origin: LOCAL_ORIGIN, callerMode: 'session', callerSid: SID }) as Promise<{ ok: boolean; message?: string; error?: string }>

beforeAll(async () => {
  vi.spyOn(log.task, 'info')
  // The Done check's model, faked: the one sentence above is handed, every other card a result.
  setDoneJudgeOverride(async (input) => {
    const cards = input.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as { id: string; summary: string })
    // The slow sentences are read late, as production's slowest reads were (13 of 247 at 10 s or more, 2026-12-11..12).
    const slow = cards.some((c) => c.summary.includes('compost bins now')) ? SLOW_MS.handed : cards.some((c) => c.summary.includes('ninety centimetres')) ? SLOW_MS.result : 0
    if (slow) await new Promise((r) => setTimeout(r, slow))
    return cards.map((c) => JSON.stringify({ id: c.id, kind: c.summary.includes('allotment committee') ? 'handed' : 'result', why: 'by its words' })).join('\n')
  })
  await startFlow({ sid: SID, title: 'Allotment helper', project: 'Garden' })
  await setTag(true, SWITCHES)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 60_000)
afterAll(async () => {
  setDoneJudgeOverride(null)
  resetDoneReads()
  expect((await all()).filter(answeredEmpty).map((t) => t.title)).toEqual([])
  await stopFlow()
})

describe('holding words by meaning, at every door', () => {
  it('a reply\'s answered card line under reworded Chinese holding words: it keeps its state, and the session is told', async () => {
    const id = await openBySubject('Seed potatoes', 'Chitting the first earlies')
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card open="${id}"/>\n${HELD_ZH}\n<walnut-card thread="${id}" state="answered"/>`))
    await doneLateSettled(SID)
    const t = await byId(id)
    expect(t!.state).toBe('working')
    expect(descriptionOf(t!) ?? '').not.toBe(HELD_ZH)
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/), { timeout: 15_000 })
  }, 90_000)

  it('the same door under a result followed by "details later" in Chinese: the result is its description', async () => {
    const id = await openBySubject('Bed temperatures', 'Reading the soil thermometers')
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card open="${id}"/>\n${RESULT_ZH}\n<walnut-card thread="${id}" state="answered"/>`))
    await doneLateSettled(SID)
    const t = await byId(id)
    expect(t!.state).toBe('answered')
    expect(descriptionOf(t!)).toBe(RESULT_ZH)
  }, 90_000)

  it('the status answer\'s "answered | <reworded English holding words>": it keeps its state, and the session is told', async () => {
    const id = await openBySubject('Sowing log', 'Collecting the sowing dates')
    flow.statusAnswer = (p) => status(`FOR_USER_THREAD: ${refOf(p, 'Sowing log')} | answered | ${HELD_EN}`)
    await questionAfter(await noticeTurnEnds(NOTICE, 'Went through the beds this morning.'))
    const t = await byId(id)
    expect(t!.state).toBe('working')
    expect(descriptionOf(t!) ?? '').not.toBe(HELD_EN)
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/), { timeout: 15_000 })
  }, 90_000)

  it('thread_update answered with reworded English holding words is refused as nothing to read', async () => {
    const id = await openBySubject('Mulch order', 'Pricing the bark mulch')
    const held = await asSession('thread_update', { id, state: 'answered', reply: 'I will compare both suppliers first and get back to you after the quotes arrive.' })
    expect(held.ok).toBe(false)
    expect(String(held.message ?? held.error)).toMatch(/nothing for him to read/)
    expect((await byId(id))!.state).toBe('working')
  }, 90_000)

  it('a reply to his request with reworded English holding words above an answered line: his question still waits', async () => {
    await say('Which week should the runner beans go in?')
    const rows = await cliTakes()
    const id = (await all()).find((t) => t.messages.some((m) => m.text.includes('runner beans')))!.id
    flow.statusAnswer = status()
    await questionAfter(await turnEnds(rows, `${HELD_EN}\n\n<walnut-card thread="${id}" state="answered"/>`))
    await doneLateSettled(SID)
    const t = await byId(id)
    expect(t!.state).not.toBe('answered')
    expect(readableOn(t!)).toBe(false)
    const his = t!.messages.find((m) => m.text.includes('runner beans'))!
    if (his.answer) expect(his.answer.interim).toBe(true)
  }, 120_000)
})

describe('the Done check\'s verdict wins', () => {
  it('a line it reads as handed is never the description and never marks the card answered; the session is told once', async () => {
    const id = await openBySubject('Bed layout', 'Sketching the four beds')
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card open="${id}"/>\n${HANDED_ONLY}\n<walnut-card thread="${id}" state="answered"/>`))
    await doneLateSettled(SID)
    const t = await byId(id)
    expect(t!.state).toBe('working')
    expect(descriptionOf(t!) ?? '').not.toBe(HANDED_ONLY)
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read/), { timeout: 15_000 })
    // Told once: one nothing_to_read, and never "written as given" by the late telling (review r1 of the fix, m3).
    expect(toldAbout(id).filter((r) => /nothing_to_read/.test(r.reason))).toHaveLength(1)
    expect(toldAbout(id).map((r) => r.reason).join(' ')).not.toMatch(/written as given|Done check read/)
  }, 90_000)

  it('a verdict slower than the turn\'s wait: the line is written at the bound, then taken off again, back to the card before it; told once', async () => {
    const id = await openBySubject('Compost bins', 'Measuring the corner plot')
    const before = await byId(id)
    setDoneReadTimes({ turnWaitMs: 300 })
    try {
      flow.statusAnswer = status()
      await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card open="${id}"/>\n${SLOW_HANDED}\n<walnut-card thread="${id}" state="answered"/>`))
      await doneLateSettled(SID)
      // Written as given at the bound, never waited for past it (the queue's hold stays whole): its write came before the verdict.
      const calls = vi.mocked(log.task.info).mock.calls
      const wroteAt = calls.findIndex(([m, d]) => m === 'reply card lines applied' && ((d as { applied?: string[] }).applied ?? []).includes(id))
      const readAt = calls.findIndex(([m, d]) => m === 'thread done check: read' && (d as { threadId?: string }).threadId === id && (d as { kind?: string }).kind === 'handed')
      expect(wroteAt, 'the line was written').toBeGreaterThanOrEqual(0)
      expect(readAt, 'the verdict came').toBeGreaterThan(wroteAt)
      const t = await byId(id)
      expect(t!.state).toBe(before!.state)
      expect(t!.reply).toEqual(before!.reply)
      expect(descriptionOf(t!)).toEqual(descriptionOf(before!))
      const told = toldAbout(id).filter((r) => /Done check read/.test(r.reason))
      expect(told).toHaveLength(1)
      expect(told[0]!.reason).toMatch(/taken off the card again/)
      expect(toldAbout(id).filter((r) => /nothing_to_read/.test(r.reason))).toHaveLength(0)
    } finally { setDoneReadTimes() }
  }, 90_000)

  it('two turns back to back, the first one\'s read slower than the queue\'s hold: the newer line stands', async () => {
    const id = await openBySubject('Bin spacing', 'Measuring between the bins')
    setDoneReadTimes({ turnWaitMs: 300 })
    try {
      flow.statusAnswer = status()
      const newer = 'The bins go one metre apart, the path stays clear.'
      await noticeTurnEnds(NOTICE, `<walnut-card open="${id}"/>\n${SLOW_RESULT}\n<walnut-card thread="${id}" state="answered"/>`)
      await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card open="${id}"/>\n${newer}\n<walnut-card thread="${id}" state="answered"/>`))
      await new Promise((r) => setTimeout(r, SLOW_MS.result + 500))
      await doneLateSettled(SID)
      const t = await byId(id)
      expect(t!.state).toBe('answered')
      expect(descriptionOf(t!)).toBe(newer)
    } finally { setDoneReadTimes() }
  }, 120_000)

  it('a reply to his request whose words the check reads handed: his message\'s answer is filed as holding words, never a final answer (M1)', async () => {
    await say('Who has the bed layout now?')
    const rows = await cliTakes()
    const id = (await all()).find((t) => t.messages.some((m) => m.text.includes('Who has the bed layout')))!.id
    flow.statusAnswer = status()
    await questionAfter(await turnEnds(rows, `${HANDED_ONLY}\n\n<walnut-card thread="${id}" state="answered"/>`))
    await doneLateSettled(SID)
    const t = await byId(id)
    expect(t!.state).not.toBe('answered')
    expect(readableOn(t!)).toBe(false)
    const his = t!.messages.find((m) => m.text.includes('Who has the bed layout'))!
    expect(his.answer?.interim ?? true).toBe(true)
  }, 120_000)

  it('a done line whose words the check reads handed closes nothing: the card stays as it was, and the session is told once (review r2, M1 and M2)', async () => {
    const id = await openBySubject('Shed key', 'Asking who holds the shed key')
    const before = await byId(id)
    flow.statusAnswer = status()
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card open="${id}"/>\nThe shed key now sits with the allotment committee.\n<walnut-card thread="${id}" state="done"/>`))
    await doneLateSettled(SID)
    const t = await byId(id)
    expect(t!.closed, 'the check says the work is not done').toBeFalsy()
    expect(t!.state).toBe(before!.state)
    expect(t!.reply).toEqual(before!.reply)
    expect(descriptionOf(t!)).toEqual(descriptionOf(before!))
    await vi.waitFor(() => expect(toldAbout(id).map((r) => r.reason).join(' ')).toMatch(/nothing_to_read|Done check read/), { timeout: 15_000 })
    expect(toldAbout(id).filter((r) => /nothing_to_read|Done check read/.test(r.reason))).toHaveLength(1)
  }, 90_000)
})
