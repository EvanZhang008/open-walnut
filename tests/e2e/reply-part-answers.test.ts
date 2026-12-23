/**
 * Every question keeps its own answer, through the real turn end and store (threads_reply_is_card,
 * phase 2; src/core/org/reply-part-answers.ts, threads-model.ts setAnswers). With only the CLI faked
 * (tests/helpers/reply-card-flow.ts):
 *   1. a reply with no line: the whole reply is filed under his message, as today;
 *   2. one reply that speaks for two threads (two parts, two lines): each thread's message holds its
 *      own part, also after Walnut read the chat's whole reply; neither card shows the other's words,
 *      and neither answer is "one reply to this and another thread";
 *   3. two follow-ups typed in a row, one reply: one answer for both; the earlier exchange keeps its own;
 *   4. a holding reply ("on it", a working line), then the result in a turn he did not start: his
 *      question's answer is the result, the holding words gone (phase 2c);
 *   5. the switch off: the whole reply is filed under both messages, as today.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-part-answers', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardView, sharedAnswers } from '../../src/core/org/thread-view.js'
import type { OrgThread, ThreadMessage } from '../../src/core/org/threads-model.js'
import { cardOf, cardsOf, cliTakes, flow, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000a2501'
// Numbered requests: a session opens a thread for one of his two messages of a turn by its number (thread_create messages=["#n"]).
const ON = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true }
const FENCE = 'The fence is two metres of welded mesh, so the deer stay out; the posts go in on Monday.'
const SEEDS = 'Order Charlotte seed potatoes, about 5 kg, from the shop by the station before Friday.'
const line = (thread: string, more = '') => `<walnut-card thread="${thread}" state="answered"${more}/>`

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  await setTag(true, ON)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)
afterAll(stopFlow)

/** The node's threads as the Threads page reads them (that read also looks for answers in the chat, thread-answers.ts). */
async function threads(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads
}
const message = (ts: OrgThread[], id: string): ThreadMessage | undefined => ts.flatMap((t) => t.messages).find((m) => m.id === id)
/** Walnut's read of the chat runs 1.5 s after the turn's result: wait it out, and ask for it again as the Threads page does. */
async function chatRead(): Promise<void> {
  await new Promise((r) => setTimeout(r, 2500))
  await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  await new Promise((r) => setTimeout(r, 1000))
}

describe('every question keeps its own answer', () => {
  it('a reply with no line: the whole reply is filed under his message, as today', async () => {
    await say('Which day is the farmers market?')
    const rows = await cliTakes()
    const market = await cardOf(rows[0])
    const REPLY = 'The farmers market is on Saturday morning, from eight until noon.'
    const endedAt = await turnEnds(rows, REPLY)
    await vi.waitFor(async () => { expect(of(await threads(), market)!.messages[0].answer?.text).toBe(REPLY) }, { timeout: 20_000, interval: 300 })
    expect(of(await threads(), market)!.messages[0].answer!.part).toBeUndefined()
    await questionAfter(endedAt)
  }, 60_000)

  let fence = ''
  it('one reply for two threads: each message holds its own part, also after the chat\'s whole reply was read', async () => {
    await say('How tall should the orchard fence be?')
    await say('Separately: which seed potatoes should I order for spring?')
    const rows = await cliTakes()
    expect(rows).toHaveLength(2)
    fence = await cardOf(rows[0])
    const seeds = await cardOf(rows[1])
    expect(seeds).not.toBe(fence)
    const endedAt = await turnEnds(rows, `${FENCE}\n\n${line(fence, ' title="Orchard fence"')}\n\n${SEEDS}\n\n${line(seeds, ' title="Seed potatoes"')}`)
    await vi.waitFor(async () => {
      const ts = await threads()
      expect(of(ts, fence)!.messages.at(-1)!.answer).toMatchObject({ text: FENCE, part: true, sid: SID })
      expect(of(ts, seeds)!.messages.at(-1)!.answer).toMatchObject({ text: SEEDS, part: true, sid: SID })
    }, { timeout: 20_000, interval: 300 })
    await chatRead()
    const ts = await threads()
    expect(of(ts, fence)!.messages.at(-1)!.answer?.text).toBe(FENCE)
    expect(of(ts, seeds)!.messages.at(-1)!.answer?.text).toBe(SEEDS)
    // Not "one reply to this and another thread", and neither card holds the other's words.
    const shared = sharedAnswers(ts)
    for (const id of [fence, seeds]) for (const m of of(ts, id)!.messages) expect(shared.has(m.id)).toBe(false)
    expect(JSON.stringify(cardView(of(ts, fence)!, undefined, { reply: true }))).not.toContain('Charlotte')
    expect(JSON.stringify(cardView(of(ts, seeds)!, undefined, { reply: true }))).not.toContain('welded mesh')
    await questionAfter(endedAt)
  }, 60_000)

  it('two follow-ups typed in a row, one reply: one answer for both; the earlier exchange keeps its own', async () => {
    await say('And which wire goes on top?', fence)
    await say('And how deep do the posts go?', fence)
    const rows = await cliTakes()
    expect(rows).toHaveLength(2)
    // Sent into the thread: both are its newest messages.
    expect(of(await threads(), fence)!.messages.slice(-2).map((m) => m.text)).toEqual(['And which wire goes on top?', 'And how deep do the posts go?'])
    const WIRE = 'Barbed wire on top is not needed; the posts go 60 cm deep in concrete.'
    const endedAt = await turnEnds(rows, `${WIRE}\n\n${line(fence)}`)
    await vi.waitFor(async () => {
      const ms = of(await threads(), fence)!.messages
      expect(ms.slice(-2).map((m) => m.answer?.text)).toEqual([WIRE, WIRE])
    }, { timeout: 20_000, interval: 300 })
    await chatRead()
    const ms = of(await threads(), fence)!.messages
    expect(ms[0].answer).toMatchObject({ text: FENCE, part: true })
    expect(ms.at(-2)!.answer).toEqual(ms.at(-1)!.answer)
    expect(ms.at(-1)!.answer).toMatchObject({ text: WIRE, part: true })
    await questionAfter(endedAt)
  }, 60_000)

  it('a holding reply, then the result in a turn he did not start: his question\'s answer is the result', async () => {
    await say('Separately: can you price the gate hinges at the yard?')
    const rows = await cliTakes()
    const gate = await cardOf(rows[0])
    const HOLD = 'On it: I asked the yard for the hinge prices.'
    const RESULT = 'The yard has galvanised hinges at 18 a pair; two pairs hold the gate.'
    const held = await turnEnds(rows, `${HOLD}\n\n${line(gate, ' title="Gate hinges"').replace('answered', 'working')}`)
    await vi.waitFor(async () => { expect(of(await threads(), gate)!.messages[0].answer).toMatchObject({ text: HOLD, part: true, interim: true }) }, { timeout: 20_000, interval: 300 })
    await questionAfter(held)
    const endedAt = await noticeTurnEnds('A trigger fired: the yard replied with its prices.', `${RESULT}\n\n${line(gate)}`)
    await vi.waitFor(async () => { expect(of(await threads(), gate)!.messages[0].answer?.text).toBe(RESULT) }, { timeout: 20_000, interval: 300 })
    await chatRead()
    const t = of(await threads(), gate)!
    expect(t.messages).toHaveLength(1)
    expect(t.messages[0].answer).toMatchObject({ text: RESULT, part: true })
    expect(t.messages[0].answer!.interim).toBeUndefined()
    await questionAfter(endedAt)
  }, 60_000)

  it('the switch off: the whole reply is filed under both messages, as today', async () => {
    await setTag(true, { ...ON, threads_reply_is_card: false })
    await vi.waitFor(() => { expect(replyIsCardNow()).toBe(false) }, { timeout: 5000 })
    await say('How many rows of onions fit in the north bed?')
    await say('Separately: when do the hens get their grit?')
    const rows = await cliTakes()
    const [onions, hens] = await cardsOf(rows)
    const ids = [of(await threads(), onions)!.messages.at(-1)!.id, of(await threads(), hens)!.messages.at(-1)!.id]
    const ONIONS = 'Six rows of onions fit in the north bed.'
    const HENS = 'The hens get their grit every Sunday.'
    await turnEnds(rows, `${ONIONS}\n\n${line(onions)}\n\n${HENS}\n\n${line(hens)}`)
    await vi.waitFor(async () => {
      const ts = await threads()
      for (const id of ids) {
        const a = message(ts, id)?.answer
        expect(a?.text).toContain(ONIONS)
        expect(a?.text).toContain(HENS)
      }
    }, { timeout: 20_000, interval: 300 })
    for (const id of ids) expect(message(await threads(), id)!.answer!.part).toBeUndefined()
  }, 60_000)
})
