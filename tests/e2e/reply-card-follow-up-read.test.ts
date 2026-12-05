/**
 * A Follow up he types on a card is his receipt for the answers that card showed, on a real server
 * with only the CLI faked (experiment threads_reply_is_card; src/core/org/reads-nothing.ts
 * readsNothingOnItsThread). 2026-12-04: he replied on a card right under an answer, the card left,
 * and when his reply was answered it came back with BOTH answers still to acknowledge, because his
 * reply had been filed as reading nothing.
 *
 *   1. he asks in the chat; the answer comes on its card, his to read (`unread` names his message);
 *   2. a Follow up typed on that card after he could read it: the answer is read, the card leaves;
 *   3. the reply to the Follow up, under a working line: the card is back with ONE answer to
 *      acknowledge, and the read says why (`why`, `unread`);
 *   4. a message typed in the chat, answered on its own card, then merged into this thread: it
 *      reads nothing there, so the reply to the Follow up still waits;
 *   5. questions typed on the card before he could read an answer (one before any answer came, one
 *      the moment the first came), each answered in its own turn: none of them reads an answer.
 * No CLI runs (tests/helpers/reply-card-flow.ts). Invented bakery data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-follow-up-read'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cliTakes, filedUnder, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0204'
const FLOUR = 'Rye flour comes from the valley mill.'
const WHEN = 'The mill delivers on Tuesday mornings: two 25 kg sacks of rye, left at the side door before seven, invoice in the first sack.'
const SPELT = 'Spelt is out until next week.'

/**
 * He could have read words this short two seconds after they reached his card (thread-view.ts
 * READ_MIN_MS). The leader stamps each answer with its own time when it files it (ThreadAnswer.filedAt)
 * and the rule reads that stamp, so a real wait after the attach is the only honest way here: a
 * message dated later than now would sit outside the turn that answers it.
 */
const readTime = (text: string) => new Promise((r) => setTimeout(r, Math.max(2_000, Math.ceil(text.length / 25) * 1000) + 600))

type Listed = OrgThread & { shown?: boolean; counted?: boolean; group?: string; stands?: string; why?: string; unread?: string[] }
async function listed(id: string): Promise<Listed> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Listed[] }).threads.find((t) => t.id === id)!
}

/** His message, filed: the CLI takes it, the turn answers it with `reply` and a card line, and the status question after it settles. */
async function asked(text: string, threadId: string | undefined, reply: (thread: string) => string): Promise<string> {
  await say(text, threadId)
  const rows = await cliTakes()
  const thread = filedUnder(rows[0])
  await questionAfter(await turnEnds(rows, reply(thread)))
  return thread
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery helper', project: 'Bakery' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_working_by_task: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

describe('a Follow up typed on the card reads what the card showed', () => {
  let rye = ''
  let q1 = ''
  let q2 = ''

  it('his question is answered on its card: his to read', async () => {
    rye = await asked('Where does the rye flour come from?', undefined, (t) => `${FLOUR}\n\n<walnut-card thread="${t}" state="answered" summary="Rye flour from the valley mill."/>`)
    await vi.waitFor(async () => { expect((await listed(rye)).messages[0]?.answer?.text).toBe(FLOUR) }, { timeout: 15_000, interval: 200 })
    const t = await listed(rye)
    q1 = t.messages[0]!.id
    expect(t).toMatchObject({ shown: true, counted: true, group: 'read', unread: [q1], why: 'a result waits on the card for him' })
    expect(t.messages[0]!.readAt).toBeUndefined()
  }, 60_000)

  it('a Follow up typed on that card after he could read it: the answer is read and the card leaves', async () => {
    await readTime(FLOUR)
    await say('And when does it come?', rye)
    const rows = await cliTakes()
    expect(filedUnder(rows[0])).toBe(rye)
    const t = await listed(rye)
    q2 = t.messages[1]!.id
    expect(t.messages[1]).toMatchObject({ via: 'follow-up', readsNothing: true })
    expect(t.messages[0]!.readAt).toBeTruthy()
    expect(t).toMatchObject({ state: 'working', shown: false, counted: false, group: 'working' })
    expect(t.unread).toBeUndefined()
    // The reply to it, under a working line: back with the one answer he has not read.
    await questionAfter(await turnEnds(rows, `${WHEN}\n\n<walnut-card thread="${rye}" state="working" summary="Delivery on Tuesdays; checking the price."/>`))
    await vi.waitFor(async () => { expect((await listed(rye)).messages[1]?.answer?.text).toBe(WHEN) }, { timeout: 15_000, interval: 200 })
    const back = await listed(rye)
    expect(back).toMatchObject({ shown: true, counted: true, group: 'read', stands: 'working' })
    // One answer to acknowledge: the one under his Follow up; the one he replied under stays read.
    expect(back.messages.map((m) => !!m.readAt)).toEqual([true, false])
    // The read says why the card is with the ones for him, and which answer waits (thread-group-why.ts).
    expect(back).toMatchObject({ unread: [q2], why: '1 answer not acknowledged (its work: working)' })
  }, 60_000)

  it('a message typed in the chat and merged into the thread reads nothing there: the reply to the Follow up still waits', async () => {
    await readTime(WHEN)
    const spelt = await asked('Is there spelt flour too?', undefined, (t) => `${SPELT}\n\n<walnut-card thread="${t}" state="answered" summary="No spelt until next week."/>`)
    expect(spelt).not.toBe(rye)
    await vi.waitFor(async () => { expect((await listed(spelt)).messages[0]?.answer?.text).toBe(SPELT) }, { timeout: 15_000, interval: 200 })
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${spelt}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ merge_into: rye }) })
    expect(res.status, await res.clone().text()).toBe(200)
    const t = await listed(rye)
    const s1 = t.messages.find((m) => m.answer?.text === SPELT)!
    expect(s1).toMatchObject({ via: 'chat', readsNothing: true })
    expect(t.messages.find((m) => m.id === q2)!.readAt).toBeUndefined()
    expect(t).toMatchObject({ shown: true, group: 'read' })
    expect(t.unread).toEqual(expect.arrayContaining([q2]))
  }, 60_000)
})

describe('questions typed on the card before he could read an answer: none reads one', () => {
  it('one in the chat, one on its card before any answer, one on its card a moment after the first answer: no answer is read', async () => {
    // The first answer takes over two minutes to read (thread-view.ts readMsFor), longer than this test may
    // run: whatever he types here comes before he could read it, however slow the machine is.
    const answers = [`Forty loaves for Saturday. ${'The dough rests overnight in the cold room. '.repeat(80)}`.trim(), 'Sixty rolls, in four trays.', 'The seeded mix came on Monday.']
    const said = (thread: string, a: string) => `${a}\n\n<walnut-card thread="${thread}" state="answered" summary="${a.split('. ')[0]}"/>`
    await say('How many loaves for Saturday?')
    const r1 = await cliTakes()
    const oven = filedUnder(r1[0])
    // Typed on its card while the first answer is still being written: it waits in the queue.
    await say('And how many rolls?', oven)
    await turnEnds(r1, said(oven, answers[0]!))
    const r2 = await cliTakes()
    // Typed after the first answer came, before he could have read it.
    await say('And is the seeded mix in?', oven)
    // Each turn's words are filed at its end; the status question after each is not this test's (one per session at a time).
    const filed = async (n: number) => vi.waitFor(async () => { expect((await listed(oven)).messages.filter((m) => m.answer).length).toBeGreaterThanOrEqual(n) }, { timeout: 15_000, interval: 200 })
    await filed(1)
    await turnEnds(r2, said(oven, answers[1]!))
    const r3 = await cliTakes()
    await turnEnds(r3, said(oven, answers[2]!))
    // Which turn's words land under which question is the filer's (reply-part.ts turnMessages, as the
    // fake CLI's queued order gives it): here every question holds an answer, the last one the newest.
    await vi.waitFor(async () => { expect((await listed(oven)).messages.at(-1)?.answer?.text).toBe(answers[2]) }, { timeout: 15_000, interval: 200 })
    const t = await listed(oven)
    expect(t.messages.map((m) => m.via)).toEqual(['chat', 'follow-up', 'follow-up'])
    expect(t.messages.every((m) => !!m.answer)).toBe(true)
    // None of his messages came after he could read an answer: no receipt on any of them.
    expect(t.messages.some((m) => m.readAt)).toBe(false)
    expect(t.reactedAt === undefined || t.messages.every((m) => !m.answer || m.answer.at > t.reactedAt!)).toBe(true)
    expect(t).toMatchObject({ shown: true, group: 'read' })
    // Every message of his that holds an answer waits on his Acknowledge.
    expect(t.unread).toEqual(t.messages.filter((m) => m.answer).map((m) => m.id))
  }, 90_000)
})
