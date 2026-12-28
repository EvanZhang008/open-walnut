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
import { cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag.js'
import { cardOf, cliTakes, flow, mergesThread, resultEnds, say, setTag, startFlow, stopFlow, stopHookContinues, streamMessage } from '../helpers/reply-card-flow.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { REPLY_PART_MAX } from '../../src/core/org/reply-part.js'
import { clearRiding, ridingKeys } from '../../src/core/sessions/status-riding.js'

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
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true })
  await vi.waitFor(() => {; expect(cardStreamNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

describe('a turn of two messages for one thread, a Stop hook between them', () => {
  it('no opening lines: the answer, then the later words added below it, in order', async () => {
    await say('How deep should the raised bed be?')
    const rows = await cliTakes()
    const id = await cardOf(rows[0]!)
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
    const id = await cardOf(rows[0]!)
    const first = 'Use the garden compost from the left bay: it is two years old and fully broken down, so it will not burn the roots.'
    const more = 'Add a bag of the bought compost on top if the left bay runs short.'
    await streamMessage(['Here is the compost.', '', cardOpenLine(id), first, line(id, 'left bay compost')].join('\n'), rows)
    await stopHookContinues('Say what to do if it runs short.')
    await streamMessage([cardOpenLine(id), more, line(id, 'bought compost if short')].join('\n'))
    await resultEnds(rows, [cardOpenLine(id), more, line(id, 'bought compost if short')].join('\n'))
    await vi.waitFor(async () => { expect((await stored(id)).messages[0]?.answer?.text).toBe(`${first}\n\n${more}`) }, { timeout: 15_000, interval: 200 })
  }, 60_000)

  it('holding words first: they stay, once, and the later answer is added below them', async () => {
    await say('And how far apart do the lettuces go?')
    const rows = await cliTakes()
    const id = await cardOf(rows[0]!)
    const answer = 'Thirty centimetres apart in rows forty centimetres apart, so the hoe fits between them.'
    await streamMessage([HOLD, '', line(id, 'checking the chart', 'working')].join('\n'), rows)
    await stopHookContinues('Finish the answer.')
    await streamMessage([answer, '', line(id, 'thirty centimetres apart')].join('\n'))
    await resultEnds(rows, [answer, '', line(id, 'thirty centimetres apart')].join('\n'))
    await vi.waitFor(async () => { expect((await stored(id)).messages[0]?.answer?.text).toBe(`${HOLD}\n\n${answer}`) }, { timeout: 15_000, interval: 200 })
  }, 60_000)

  it('the later words repeat the answer whole and add to it: only the later words stay', async () => {
    await say('When do I sow the beans?')
    const rows = await cliTakes()
    const id = await cardOf(rows[0]!)
    const first = 'Sow the runner beans outside in the middle of May, once the last frost has passed, five centimetres deep and twenty apart.'
    const again = `${first} Water them in the evening after sowing.`
    await streamMessage([first, '', line(id, 'middle of May')].join('\n'), rows)
    await stopHookContinues('Check the spacing.')
    await streamMessage([again, '', line(id, 'middle of May, water after')].join('\n'))
    await resultEnds(rows, [again, '', line(id, 'middle of May, water after')].join('\n'))
    await vi.waitFor(async () => { expect((await stored(id)).messages[0]?.answer?.text).toBe(again) }, { timeout: 15_000, interval: 200 })
  }, 60_000)

  // review 1206 r1, M1: the turn-end write joined by the ids as written, so the first message's answer,
  // under a merged thread's old id, was on no card; every reader now names the lines as the threads are now.
  it('the first message names a thread by the id it had before a merge, the second by its id now: both stay', async () => {
    await say('Separately again: how tall do the pea sticks need to be?')
    const r1 = await cliTakes()
    const now = await cardOf(r1[0]!)
    const peas = 'Pea sticks of 1.5 m suit the tall varieties; the dwarf ones need only 60 cm of twiggy hazel.'
    await streamMessage([peas, '', line(now, 'pea sticks 1.5 m')].join('\n'), r1)
    await resultEnds(r1, [peas, '', line(now, 'pea sticks 1.5 m')].join('\n'))
    await say('Where do I get hazel for the pea sticks?')
    const r2 = await cliTakes()
    const old = await cardOf(r2[0]!)
    expect(old).not.toBe(now)
    const hazel = 'Cut hazel from the hedge at the back in late winter, before the buds break.'
    // The session joins it into the pea sticks thread by the call (a card line's merge= merges nothing).
    await mergesThread(old, now)
    const merge = line(now, 'pea sticks: hazel from the back hedge')
    await streamMessage([hazel, '', merge].join('\n'), r2)
    await resultEnds(r2, [hazel, '', merge].join('\n'))
    await vi.waitFor(async () => { expect((await stored(old)).mergedInto?.id).toBe(now) }, { timeout: 15_000, interval: 200 })
    const ASK = 'And how far apart do the pea sticks go?'
    await say(ASK, now)
    const r3 = await cliTakes()
    const apart = 'Push the sticks in 15 cm apart along both sides of the row, leaning in so they meet at the top.'
    const more = 'One more thing: tie the tops together with garden twine so the wind does not part them.'
    await streamMessage([apart, '', line(old, 'sticks 15 cm apart')].join('\n'), r3)
    await stopHookContinues('Say how the tops are held.')
    await streamMessage([more, '', line(now, 'tops tied with twine')].join('\n'))
    await resultEnds(r3, [more, '', line(now, 'tops tied with twine')].join('\n'))
    await vi.waitFor(async () => {
      const m = (await stored(now)).messages.find((x) => x.text === ASK)
      expect(m?.answer?.text).toBe(`${apart}\n\n${more}`)
    }, { timeout: 15_000, interval: 200 })
  }, 90_000)

  // review 1206 r1, F3: over the card's cap the joined words lost their end, the newest first, and the
  // session was told a length no single message of it had.
  it('over the cap: the newest words stay whole, the oldest lose their end, and the session hears the turn\'s total', async () => {
    clearRiding()
    await say('List the soil for every bed, please.')
    const rows = await cliTakes()
    const id = await cardOf(rows[0]!)
    const long = Array.from({ length: 573 }, (_, i) => `Bed ${i} gets ${(i % 7) + 30} cm of soil.`).join(' ')
    const fix = 'One correction: bed 12 is the shady one and takes leaf mould instead of compost.'
    expect(long.length).toBeLessThan(REPLY_PART_MAX)
    await streamMessage([long, '', line(id, 'soil per bed')].join('\n'), rows)
    await stopHookContinues('Check the shady bed.')
    await streamMessage([fix, '', line(id, 'bed 12 takes leaf mould')].join('\n'))
    await resultEnds(rows, [fix, '', line(id, 'bed 12 takes leaf mould')].join('\n'))
    const total = long.length + 2 + fix.length
    await vi.waitFor(async () => {
      const text = (await stored(id)).messages[0]?.answer?.text ?? ''
      expect(text.endsWith(`\n\n${fix}`)).toBe(true)
      expect(text.startsWith('Bed 0 gets 30 cm')).toBe(true)
      expect(text.length).toBeLessThanOrEqual(REPLY_PART_MAX)
    }, { timeout: 15_000, interval: 200 })
    // The session is told a step after the words are stored.
    await vi.waitFor(() => { expect(ridingKeys(SID)).toContain(`card-line:${id}:cut`) }, { timeout: 15_000, interval: 100 })
    await say('Thanks.')
    const next = await cliTakes()
    expect(next[0]!.message).toContain(`${id}: its words in this turn's messages are ${total.toLocaleString('en-US')} characters together and his card keeps ${REPLY_PART_MAX.toLocaleString('en-US')}: the newest are whole`)
    await resultEnds(next, 'Glad to help.')
  }, 90_000)
})
