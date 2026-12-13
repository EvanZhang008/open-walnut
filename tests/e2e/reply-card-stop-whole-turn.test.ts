/**
 * The check before a turn's end reads every message of the turn for its lines (src/core/org/reply-card-stop.ts,
 * decision B of the one-matter plan): a line in an earlier message of the turn places his thread and
 * answers it, as the turn's end reads it, so the Stop hook never holds the turn for it.
 *
 * The lead's case (2026-12-11): the reply opens its card at the start of a message, ends that
 * message with the placement line, calls a tool, then closes with one sentence. The Stop hook's shape
 * holds only that last sentence, and the check held the turn: "your reply did not place it yet".
 *
 * On a real server and the real card-line path (tests/helpers/reply-card-flow.ts): his message opens
 * a thread beside an open one (threads_one_matter); the turn's first message places it with an apart
 * line, a tool call follows, then a closing sentence (threads_reply_is_card, as the lead runs: the turn's
 * end writes every message's lines): the Stop check holds nothing, and the turn's end stores the
 * placement. A message of his on an open thread whose line
 * is in the turn's first message: no `missing` line is asked. And the Stop check's time on a long turn
 * (12 messages near the per-message cap) stays within LONG_TURN_TIMES the time of the same check when
 * the turn held one short message, timed on the same machine: a loose cost guard, as the hook runs on
 * every turn of every session (a busy machine slows both alike; a rescan per message would not fit).
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn-end hooks, the card
 * lines. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-stop-whole-turn', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { resetCardNudges } from '../../src/core/org/reply-card-stop.js'
import { cardOpenLine } from '../../src/lib/card-tag.js'
import { timeBase } from '../helpers/wall-clock-cures.js'
import { cliTakesAndAnswers, filedUnder, flow, say, setTag, startFlow, stopFlow, stopHook, streamMessage, toolCall, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f0c3'
const HOLD = 'is the thread Walnut opened for his message, and your reply did not place it yet'
const MISSING = 'your reply holds no card line for thread'
/** How many times the Stop check's time on a long turn may be its time on a one-message turn (about 1.5 when it was built). */
const LONG_TURN_TIMES = 5

async function switches(replyIsCard: boolean): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_matter: true, threads_reply_is_card: replyIsCard })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true); expect(replyIsCardNow()).toBe(replyIsCard) }, { timeout: 5000 })
}
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!

let hedge = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Allotment helper', project: 'Allotment' })
  await switches(false)
  await say('When should the beech hedge be trimmed?')
  const rows = await cliTakesAndAnswers()
  hedge = filedUnder(rows[0]!)
  const reply = `Late summer, once the birds have finished nesting.\n\n<walnut-card thread="${hedge}" state="answered" title="Beech hedge trim"/>`
  expect((await stopHook(reply)).decision).toBeUndefined()
  await turnEnds(rows, reply)
  await vi.waitFor(async () => expect((await thread(hedge)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
}, 60_000)
afterAll(async () => { await stopFlow() })

describe('the Stop check reads the lines of every message of the turn', () => {
  it('the lead\'s shape (threads_reply_is_card): open mark, words, the apart line, a tool call, a closing sentence: no hold, the placement stored', async () => {
    await switches(true)
    resetCardNudges()
    await say('Which compost suits the tomato beds?')
    const rows = await cliTakesAndAnswers()
    const id = filedUnder(rows[0]!)
    expect((await thread(id)).forNow).toBeTruthy()
    const why = 'the soil of the tomato beds, not the hedge'
    await streamMessage(`${cardOpenLine(id)}\nWell-rotted manure, dug in a month before planting.\n\n<walnut-card thread="${id}" state="answered" title="Tomato compost" apart="${why}"/>`)
    await toolCall('ls beds/')
    const closing = 'I will check the bed plan next.'
    await streamMessage(closing)
    const stop = await stopHook(closing)
    expect(stop.decision, stop.reason).toBeUndefined()
    expect(stop.reason ?? '').not.toContain(HOLD)
    await turnEnds(rows, closing)
    await vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
    expect((await thread(id)).apart?.reason).toBe(why)
  }, 90_000)

  it('threads_reply_is_card: his message on an open thread, its line in the first message: no missing line', async () => {
    resetCardNudges()
    await say('And should the hedge be fed after trimming?', hedge)
    const rows = await cliTakesAndAnswers()
    expect(filedUnder(rows[0]!)).toBe(hedge)
    await streamMessage(`A light feed of bonemeal in autumn helps it.\n\n<walnut-card thread="${hedge}" state="answered"/>`)
    await toolCall('cat feeding.md')
    const closing = 'Nothing else is open on the hedge.'
    await streamMessage(closing)
    const stop = await stopHook(closing)
    expect(stop.reason ?? '').not.toContain(MISSING)
    expect(stop.decision, stop.reason).toBeUndefined()
    await turnEnds(rows, closing)
  }, 90_000)

  it('a long turn: the Stop check stays cheap (12 messages near the per-message cap, lines in each)', async () => {
    await say('Plan every bed for next spring, please.', hedge)
    const rows = await cliTakesAndAnswers()
    const closing = `The last bed is done too.\n\n<walnut-card thread="${hedge}" state="answered"/>`
    const check = () => { resetCardNudges(); return stopHook(closing) }
    // The same check while the turn holds one short message: the base, on this machine now.
    await streamMessage(`Bed 1: beans.\n\n<walnut-card thread="${hedge}" state="working"/>`)
    const base = await timeBase(check, 7)
    const body = 'Rows of beans, then onions, then a strip of marigolds against the aphids. '.repeat(220)
    for (let i = 1; i < 11; i++) await streamMessage(`Bed ${i + 1}: ${body}\n\n<walnut-card thread="${hedge}" state="working"/>`)
    await streamMessage(closing)
    const long = await timeBase(check, 7)
    // eslint-disable-next-line no-console -- the hook's time on record beside its bound (fastest of 7 each)
    console.log(`stop check: one short message ${base.toFixed(1)} ms, a long turn ${long.toFixed(1)} ms`)
    expect(long).toBeLessThan(LONG_TURN_TIMES * base)
    await turnEnds(rows, closing)
  }, 90_000)
})
