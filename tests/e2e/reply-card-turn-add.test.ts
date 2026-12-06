/**
 * A second message of the same turn that adds to an answer never replaces it on the card
 * (threads_reply_is_card; lib/card-turn.ts joinTurnWords).
 *
 * 2026-12-06, real use (24 of 976 turns with card lines): the node answered his question in one
 * message, ending on its thread's line; a Stop hook that is not Walnut's sent the turn on; a second
 * message corrected one sentence "above" and ended on the same thread's line. The card kept only the
 * correction: the answer was on no card. The rule: over a result, later words are added below; they
 * replace only holding words or words they rewrite. With and without opening lines.
 *
 * A real server with only the CLI faked (tests/helpers/reply-card-flow.ts). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-turn-add'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag.js'
import { cliTakes, filedUnder, flow, resultEnds, say, setTag, startFlow, stopFlow, stopHookContinues, streamMessage } from '../helpers/reply-card-flow.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const SID = '5e55104a-0000-4000-8000-0000000add06'
const ANSWER = 'The raised bed takes 40 cm of soil: two parts topsoil to one part compost, over a layer of cardboard. Water it in well after filling and let it settle for a week before planting.'
const FIX = 'One correction to the above: the cardboard goes under the topsoil, not on top of the compost.'
const HOLD = 'Checking the soil depth chart in the shed now.'
const line = (id: string, latest: string, state: 'answered' | 'working' = 'answered') => `<walnut-card thread="${id}" state="${state}" latest="${latest}"/>`

async function stored(id: string): Promise<OrgThread> {
  return (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden bed helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(cardStreamNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

describe('a turn of two messages for one thread, a Stop hook between them', () => {
  it('no opening lines: the answer, then the later words added below it, in order', async () => {
    await say('How deep should the raised bed be?')
    const rows = await cliTakes()
    const id = filedUnder(rows[0]!)
    await streamMessage([ANSWER, '', line(id, '40 cm of soil')].join('\n'), rows)
    await stopHookContinues('Check the cardboard step before you stop.')
    await streamMessage([FIX, '', line(id, 'cardboard under the topsoil')].join('\n'))
    await resultEnds(rows, [FIX, '', line(id, 'cardboard under the topsoil')].join('\n'))
    await vi.waitFor(async () => { expect((await stored(id)).messages[0]?.answer?.text).toBe(`${ANSWER}\n\n${FIX}`) }, { timeout: 15_000, interval: 200 })
    const t = await stored(id)
    expect(t.state).toBe('answered')
    // The later line's latest.
    expect(t.latest ?? '').toContain('cardboard under the topsoil')
  }, 60_000)

  it('with opening lines: the same, each message its own pair', async () => {
    await say('Separately: which compost for the bed?')
    const rows = await cliTakes()
    const id = filedUnder(rows[0]!)
    const first = 'Use the garden compost from the left bay: it is two years old and fully broken down, so it will not burn the roots.'
    const more = 'Add a bag of the bought compost on top if the left bay runs short.'
    await streamMessage(['Here is the compost.', '', cardOpenLine(id), first, line(id, 'left bay compost')].join('\n'), rows)
    await stopHookContinues('Say what to do if it runs short.')
    await streamMessage([cardOpenLine(id), more, line(id, 'bought compost if short')].join('\n'))
    await resultEnds(rows, [cardOpenLine(id), more, line(id, 'bought compost if short')].join('\n'))
    await vi.waitFor(async () => { expect((await stored(id)).messages[0]?.answer?.text).toBe(`${first}\n\n${more}`) }, { timeout: 15_000, interval: 200 })
  }, 60_000)

  it('holding words first: the later answer replaces them', async () => {
    await say('And how far apart do the lettuces go?')
    const rows = await cliTakes()
    const id = filedUnder(rows[0]!)
    const answer = 'Thirty centimetres apart in rows forty centimetres apart, so the hoe fits between them.'
    await streamMessage([HOLD, '', line(id, 'checking the chart', 'working')].join('\n'), rows)
    await stopHookContinues('Finish the answer.')
    await streamMessage([answer, '', line(id, 'thirty centimetres apart')].join('\n'))
    await resultEnds(rows, [answer, '', line(id, 'thirty centimetres apart')].join('\n'))
    await vi.waitFor(async () => { expect((await stored(id)).messages[0]?.answer?.text).toBe(answer) }, { timeout: 15_000, interval: 200 })
  }, 60_000)

  it('the later words rewrite the answer: only the rewrite stays', async () => {
    await say('When do I sow the beans?')
    const rows = await cliTakes()
    const id = filedUnder(rows[0]!)
    const first = 'Sow the runner beans outside in the middle of May, once the last frost has passed, five centimetres deep and twenty apart.'
    const again = 'Sow the runner beans outside in the middle of May, once the last frost has passed, five centimetres deep and fifteen apart.'
    await streamMessage([first, '', line(id, 'middle of May')].join('\n'), rows)
    await stopHookContinues('Check the spacing.')
    await streamMessage([again, '', line(id, 'middle of May, fifteen apart')].join('\n'))
    await resultEnds(rows, [again, '', line(id, 'middle of May, fifteen apart')].join('\n'))
    await vi.waitFor(async () => { expect((await stored(id)).messages[0]?.answer?.text).toBe(again) }, { timeout: 15_000, interval: 200 })
  }, 60_000)
})
