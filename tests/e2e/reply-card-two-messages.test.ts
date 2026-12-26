/**
 * One turn, two messages for one thread, on a real server with only the CLI faked (experiment
 * threads_reply_is_card; src/core/org/reply-card.ts applyReplyCards reads every message of the turn,
 * reply-part-answers.ts files each one's part under the question it answered).
 *
 * 2026-12-03, production, in this order: he asked a lead; its first message answered him above an
 * `answered` line; his second question reached the session during that turn, filed in a thread of
 * its own, and the turn's Stop check named it; the turn's second message answered it, above a line
 * for the first thread and a merge line that took the second thread in. Walnut read the last message
 * only: the first message's answer was never filed, and the second message's words went under both
 * questions. Here the same order with invented garden data. Each question
 * keeps the answer of the message that answered it, and the card holds each answer as one message.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-two-messages'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardOf, cliTakes, flow, mergesThread, of, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'
import { messagesOn } from '../helpers/numbered-threads.js'

const SID = '5e55104a-0000-4000-8000-0000000f0125'
const BED = 'The raised bed takes 40 cm of soil: two parts topsoil, one part compost, over a layer of cardboard so the grass underneath dies back.'
const HOSE = 'A 15 m hose reaches the bed from the tap by the shed, with a metre to spare along the path.'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden bed helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

describe('one turn, two messages for one thread: each question gets the message that answered it', () => {
  it('the first message answers his first question; the second, after his second question arrived mid-turn, merges its thread in and answers it', async () => {
    // An earlier turn of the session: this turn's start is known, as it was in production.
    await say('Is the garden tap frost-proof?')
    const tapRows = await cliTakes()
    const tap = await cardOf(tapRows[0])
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden.'
    await questionAfter(await turnEnds(tapRows, `Yes: the tap by the shed has a frost-proof valve.\n\n<walnut-card thread="${tap}" state="answered"/>`))
    await say('How deep should the raised bed be?')
    const first = await cliTakes()
    const bed = await cardOf(first[0])
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden bed.'
    const a = `${BED}\n\n<walnut-card thread="${bed}" state="answered"/>`
    await streamMessage(a, first)
    // His second question reaches Walnut while the turn runs: a thread of its own.
    await say('Separately: how long a hose do I need to reach it?')
    const second = await cliTakes()
    const hose = await cardOf(second[0])
    expect(hose).not.toBe(bed)
    // The turn tries to end on its first message: the Stop check reads it.
    await stopHook(a.slice(-400))
    const b = `${HOSE}\n\n<walnut-card thread="${hose}" state="answered"/>`
    await streamMessage(b, second)
    await questionAfter(await resultEnds([...first, ...second], b))
    await vi.waitFor(async () => { expect(of((await readThreads(flow.taskId)).threads, hose)!.messages[0]?.answer?.text).toBe(HOSE) }, { timeout: 10_000, interval: 200 })
    // The session then joins his second question's thread into the first by the call (a card line's merge= merges nothing).
    await mergesThread(hose, bed)
    await vi.waitFor(async () => {
      const t = of((await readThreads(flow.taskId)).threads, bed)!
      expect(t.messages.map((m) => m.answer?.text)).toEqual([BED, HOSE])
    }, { timeout: 10_000, interval: 200 })
    const t = of((await readThreads(flow.taskId)).threads, bed)!
    expect(t.messages[1].mergedFrom).toBe(hose)
    // The kept card's summary stays its own words, and each answer is a message of the card, once:
    // a merge copies none into the other (thread-merge-keeps.ts).
    expect(t.reply).toBe(BED)
    const said = messagesOn(t, new Date().toISOString()).map(([words]) => words)
    for (const words of [BED, HOSE]) expect(said.filter((x) => x === words)).toEqual([words])
  }, 90_000)
})
