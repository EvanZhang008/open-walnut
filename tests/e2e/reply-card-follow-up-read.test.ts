/**
 * What he types in an answer's own field reads that answer and no other, on a real server with only the CLI faked and the
 * switches production runs (src/core/org/thread-box-follow-up.ts, unread-here.ts). 2026-12-04: he replied on a card right
 * under an answer, the card left, and when his reply was answered it came back with BOTH answers still to acknowledge.
 *
 *   1. he asks in the chat; the answer comes on its card, his to read (`unread` names the answer);
 *   2. a Follow up typed in that answer's field: the answer is read, the card leaves;
 *   3. the reply to the Follow up, under a working line: the card is back with ONE answer to
 *      acknowledge, and the read says why (`why`, `unread`);
 *   4. a message typed in the chat, answered on its own card, then merged into this thread: it
 *      reads nothing there, so the reply to the Follow up still waits;
 *   5. questions typed on the card before he could read an answer (one before any answer came, one
 *      the moment the first came), in no answer's field, each answered in its own turn: none reads an answer.
 * No CLI runs (tests/helpers/reply-card-flow.ts). Invented bakery data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-follow-up-read'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { boxWire } from '../../src/core/org/box-ref.js'
import { validReplies } from '../../src/core/org/thread-requests.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { cardOf, cliTakes, flow, questionAfter, readTime, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0204'
const FLOUR = 'Rye flour comes from the valley mill.'
const WHEN = 'The mill delivers on Tuesday mornings: two 25 kg sacks of rye, left at the side door before seven, invoice in the first sack.'
const SPELT = 'Spelt is out until next week.'


type Listed = OrgThread & { shown?: boolean; counted?: boolean; group?: string; stands?: string; why?: string; unread?: string[] }
async function listed(id: string): Promise<Listed> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Listed[] }).threads.find((t) => t.id === id)!
}

/** The replies filed under his message `m`. */
const repliesOf = (m: OrgThread['messages'][number]) => validReplies((m as { replies?: unknown }).replies)

/** His message, filed: the CLI takes it, the turn answers it with `reply` and a card line, and the status question after it settles. */
async function asked(text: string, threadId: string | undefined, reply: (thread: string) => string): Promise<string> {
  await say(text, threadId)
  const rows = await cliTakes()
  const thread = await cardOf(rows[0])
  await questionAfter(await turnEnds(rows, reply(thread)))
  return thread
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery helper', project: 'Bakery' })
  await setTag(true, LIVE_THREADS_FLAGS)
}, 40_000)

afterAll(stopFlow)

describe('a Follow up typed on the card reads what the card showed', () => {
  let rye = ''
  let first = ''
  let second = ''

  it('his question is answered on its card: his to read', async () => {
    rye = await asked('Where does the rye flour come from?', undefined, (t) => `${FLOUR}\n\n<walnut-card thread="${t}" state="answered" summary="Rye flour from the valley mill."/>`)
    await vi.waitFor(async () => { expect((await listed(rye)).messages[0]?.answer?.text).toBe(FLOUR) }, { timeout: 15_000, interval: 200 })
    const t = await listed(rye)
    first = repliesOf(t.messages[0]!)[0]!.id!
    expect(t).toMatchObject({ shown: true, counted: true, group: 'read', unread: [first], why: 'a result waits for him' })
    expect(repliesOf(t.messages[0]!)[0]!.acted).toBeUndefined()
  }, 60_000)

  it('a Follow up typed in that answer\'s field after he could read it: the answer is read and the card leaves', async () => {
    await readTime(FLOUR)
    const asked1 = (await listed(rye)).messages[0]!, answer = repliesOf(asked1)[0]!
    await say('And when does it come?', rye, boxWire({ re: asked1.id, at: answer.at, reply: answer.id! }))
    const rows = await cliTakes()
    expect(await cardOf(rows[0])).toBe(rye)
    const t = await listed(rye)
    expect(t.messages[1]).toMatchObject({ via: 'follow-up', re: asked1.id, readsNothing: true })
    expect(repliesOf(t.messages[0]!)[0]!.acted).toBeTruthy()
    expect(t).toMatchObject({ state: 'working', shown: false, counted: false, group: 'working' })
    expect(t.unread).toBeUndefined()
    // The reply to it, under a working line: back with the one answer he has not read.
    await questionAfter(await turnEnds(rows, `${WHEN}\n\n<walnut-card thread="${rye}" state="working" summary="Delivery on Tuesdays; checking the price."/>`))
    await vi.waitFor(async () => { expect((await listed(rye)).messages[1]?.answer?.text).toBe(WHEN) }, { timeout: 15_000, interval: 200 })
    const back = await listed(rye)
    // The card says one thing, that an answer waits for him: no second word for the work under way.
    expect(back).toMatchObject({ state: 'working', shown: true, counted: true, group: 'read' })
    expect(back.stands).toBeUndefined()
    // One answer to acknowledge: the one under his Follow up; the one he replied under stays read.
    second = repliesOf(back.messages[1]!)[0]!.id!
    expect(back.messages.map((m) => repliesOf(m).map((r) => !!r.acted))).toEqual([[true], [false]])
    // The read says why the card is with the ones for him, and which answer waits (thread-group-why.ts).
    expect(back).toMatchObject({ unread: [second], why: '1 answer not acknowledged' })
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
    expect(t).toMatchObject({ shown: true, group: 'read' })
    expect(t.unread).toEqual([second, repliesOf(s1)[0]!.id])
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
    const oven = await cardOf(r1[0])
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
    // Each question holds the answer of the turn that took it (src/core/org/reply-queued.ts: a line
    // still queued fences only its own message; tests/e2e/reply-card-queued-questions.test.ts).
    await vi.waitFor(async () => { expect((await listed(oven)).messages.at(-1)?.answer?.text).toBe(answers[2]) }, { timeout: 15_000, interval: 200 })
    const t = await listed(oven)
    expect(t.messages.map((m) => m.via)).toEqual(['chat', 'follow-up', 'follow-up'])
    expect(t.messages.map((m) => m.answer?.text.split('. ')[0])).toEqual(answers.map((a) => a.split('. ')[0]))
    // None of his messages came after he could read an answer: no receipt on any of them, the third
    // one typed when the first answer was on his card included (he could not have read it yet).
    expect(t.messages.flatMap(repliesOf).filter((r) => r.acted)).toEqual([])
    expect(t).toMatchObject({ shown: true, group: 'read' })
    // Every answer waits on his Acknowledge.
    expect(t.unread).toEqual(t.messages.flatMap((m) => repliesOf(m).map((r) => r.id)))
    expect(t.unread).toHaveLength(3)
  }, 90_000)
})
