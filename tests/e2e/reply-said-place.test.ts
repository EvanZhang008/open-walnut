/**
 * The place a card line names for its reply, at the turn's end, on a real server with only the CLI
 * faked (experiment threads_reply_said, slice 3b; src/core/org/thread-requests-said.ts validateSaid,
 * reply-card.ts tells what it refused through reply-card-told.ts). Plan scenarios, invented garden
 * data, no Stop hook (an older hook, or one that timed out) unless named:
 *   C3/C12: his bulb question #1 is held ("checking"), he asks about compost on the same thread
 *           (#2), and the bulb result comes with continues="#1": it is #1's reply, #2 still waits;
 *   C4:     continues="#9" is no request there: the line's state is written, its reply filed by
 *           today's rule (under his newest request), and the session is told once;
 *   M2:     a decision line with continues="#9" that the Stop check writes itself: its refused place
 *           is handed on to the turn's end, which writes that line no more, and told once (review of
 *           stage 3b: such a refusal was told to no one).
 *   C4 with the hook (slice 3c, reply-card-stop.ts placeRefusedAtStop): continues="#9" holds the turn
 *           once with the thread's numbers, nothing of the line written then; the turn's end files the
 *           reply by today's rule and tells the session once. The same wrong value on a later turn is
 *           not held again; a new one is (review of 3c, M1: held once per value written).
 *   B1:     a close on his words held for its place is still held for the turn's end, which closes it
 *           with his words and tells the place once, when that end is wordless (the turn ended on an
 *           engine error) or holds only its last message, without the line (review of 3c).
 * What's real: server, routes, task and threads stores, the turn end, the card lines, the status
 * question. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { withAfterPick } from '../helpers/choice-card.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-said-place'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { pendingRiding, ridingKeys } from '../../src/core/sessions/status-riding.js'
import { cardOf, cliTakes, errorTurnEnds, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0b31'
const DEPTH = 'Plant the tulip bulbs 15 cm deep, pointed end up; in the clay beds too, since clay keeps them cool.'
const COMPOST = 'Yes: work 5 cm of compost into the top of the bed before planting, then water it in.'

const bed = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const shape = async (id: string) => requestsOf(await bed(id)).map((r) => ({ no: r.no, status: r.status, replies: r.replies.map((x) => `${x.name} ${x.kind}`) }))

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bulb planting helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_reply_said: true })
  await vi.waitFor(() => { expect(threadsRequestsNow() && replySaidNow() && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planting bulbs.'
}, 40_000)
afterAll(stopFlow)

describe('a line\'s place for its reply, at the turn\'s end', () => {
  let id = ''

  it('C3/C12: the bulb result with continues="#1" is #1\'s reply while his compost question #2 waits', async () => {
    await say('How deep do the tulip bulbs go?')
    const first = await cliTakes()
    id = await cardOf(first[0])
    await questionAfter(await turnEnds(first, `Checking how clay changes the depth first.\n\n<walnut-card thread="${id}" state="waiting"/>`))
    await say('And should the bed get compost first?', id)
    const second = await cliTakes()
    expect(filedUnder(second[0])).toBe(id)
    const nos = (await bed(id)).messages.map((m) => (m as { req?: number }).req)
    expect(nos).toEqual([1, 2])
    // A later turn gives the bulb result, saying whose it is.
    await questionAfter(await turnEnds(second, `${DEPTH}\n\n<walnut-card thread="${id}" state="answered" continues="#1"/>`))
    await vi.waitFor(async () => { expect((await shape(id))[0]!.replies).toContain('A2 answer') }, { timeout: 10_000, interval: 200 })
    expect(await shape(id)).toEqual([
      { no: 1, status: 'fyi', replies: ['A1 working', 'A2 answer'] },
      { no: 2, status: 'working', replies: [] },
    ])
    expect(ridingKeys(SID).filter((k) => k.includes(':said'))).toEqual([])
  }, 90_000)

  it('C4: continues="#9" is refused: the line is written, the reply filed by the rule, the session told once', async () => {
    await say('How long until they flower?', id)
    const rows = await cliTakes()
    await questionAfter(await turnEnds(rows, `${COMPOST}\n\n<walnut-card thread="${id}" state="answered" continues="#9"/>`))
    await vi.waitFor(async () => { expect((await shape(id)).at(-1)!.replies).toEqual(['C1 answer']) }, { timeout: 10_000, interval: 200 })
    expect((await shape(id)).map((r) => r.no)).toEqual([1, 2, 3])
    expect((await bed(id)).state).toBe('answered')
    // Told as one item riding the session's next message. The status question lists no thread the session gave a title
    // and a TL;DR when it opened it (cardOf), so it has no row to tell it on.
    expect(pendingRiding(SID)!.text).toContain(`continues="#9" was not applied (#9 is no request of ${id}; its requests: #1, #2, #3)`)
    expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${id}:`))).toEqual([`card-line:${id}:said:continues`])
  }, 90_000)

  it('M2: a decision line the Stop check writes, with continues="#9": written there, its refused place told once at the turn\'s end', async () => {
    await say('Which tulip mix do we order for the back bed?')
    const rows = await cliTakes()
    const mix = await cardOf(rows[0])
    const line = `<walnut-card thread="${mix}" state="needs" ask="Which tulip mix?" summary="${withAfterPick('Two mixes are in stock this week: the first flowers early, the second lasts a week longer.')}" options="Early mix; Late mix" kind="spending" why="the late mix costs twice the bulb budget" continues="#9"/>`
    await stopHook(`Two mixes are in stock.\n\n${line}`)
    // Written by the check itself, before the turn's end.
    expect((await bed(mix)).state).toBe('needs')
    await questionAfter(await turnEnds(rows, `Two mixes are in stock.\n\n${line}`))
    // A decision waiting on him is no row of the status question: told as one item riding the next message.
    expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${mix}:`))).toEqual([`card-line:${mix}:said:continues`])
    // A needs line takes no continues at all (review 3d M3): refused for that, before its number is read.
    expect(pendingRiding(SID)!.text).toContain(`${mix}: its line's continues="#9" was not applied (a decision stays under his newest request, so a needs line names no earlier one)`)
  }, 90_000)

  it('C4 with the hook: continues="#9" holds the turn once, the turn\'s end files it by the rule and tells it once', async () => {
    await say('When do we lift the bulbs again?', id)
    const rows = await cliTakes()
    const reply = `Lift them in early summer, once the leaves have yellowed.\n\n<walnut-card thread="${id}" state="answered" continues="#9"/>`
    const held = await stopHook(reply)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`the line for ${id} names a place for its reply that Walnut cannot take: continues="#9" (#9 is no request of ${id}; its requests: #1, #2, #3, #5).`)
    // Numbers are the node's: #4 went to the tulip mix thread above.
    // Held only: nothing of the line is written before the turn's end.
    expect((await shape(id)).at(-1)).toEqual({ no: 5, status: 'working', replies: [] })
    await questionAfter(await turnEnds(rows, reply))
    await vi.waitFor(async () => { expect((await shape(id)).at(-1)!.replies).toEqual(['D1 answer']) }, { timeout: 10_000, interval: 200 })
    expect((await bed(id)).state).toBe('answered')
    // Told once, at the turn's end, in its own words: filed where Walnut places it by itself.
    expect(pendingRiding(SID)!.text).toContain(`continues="#9" was not applied (#9 is no request of ${id}; its requests: #1, #2, #3, #5), so its reply was filed where Walnut places it by itself.`)
    expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${id}:`))).toEqual([`card-line:${id}:said:continues`])
  }, 90_000)

  it('M1: the same wrong value on a later turn holds nothing; its turn\'s end tells it', async () => {
    await say('Do the bulbs need feeding once they have flowered?', id)
    const rows = await cliTakes()
    const reply = `Feed them once with a potash feed after they flower.\n\n<walnut-card thread="${id}" state="answered" continues="#9"/>`
    expect((await stopHook(reply)).reason ?? '').not.toContain('continues="#9"')
    await questionAfter(await turnEnds(rows, reply))
    // By now the number is thread_get's own of a reply on the thread: that is said first.
    expect(pendingRiding(SID)!.text).toMatch(new RegExp(`continues="#9" was not applied \\(9 is thread_get's own number \\(n\\) of an item under #\\d+ on this thread: name #\\d+ if you meant that one; #9 is no request of ${id}`))
  }, 90_000)

  it('B1, a wordless end: a close on his words held for a new wrong value is closed at the turn\'s end and the place told once', async () => {
    const HIS = 'That covers the bulbs, close this one.'
    await say(HIS, id)
    const rows = await cliTakes()
    const line = `<walnut-card thread="${id}" state="done" words="${HIS}" continues="#8"/>`
    // A new wrong value on a later turn is held.
    const held = await stopHook(`Closing it.\n\n${line}`)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`names a place for its reply that Walnut cannot take: continues="#8"`)
    expect((await bed(id)).closed).toBeUndefined()
    // The turn goes on and ends on the engine's own error line: a wordless end, which reads no message of the turn.
    await questionAfter(await errorTurnEnds(rows, 'API Error: 529 Overloaded', { isError: false }))
    await vi.waitFor(async () => { expect((await bed(id)).closed).toBeDefined() }, { timeout: 10_000, interval: 200 })
    expect((await bed(id)).messages.some((m) => m.text === HIS)).toBe(true)
    await vi.waitFor(() => { expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${id}:`))).toEqual([`card-line:${id}:said:continues`]) }, { timeout: 10_000, interval: 200 })
    // By now the number is thread_get's own of a reply on the thread: that is said first.
    expect(pendingRiding(SID)!.text).toMatch(new RegExp(`continues="#8" was not applied \\(8 is thread_get's own number \\(n\\) of an item under #\\d+ on this thread: name #\\d+ if you meant that one; #8 is no request of ${id}`))
  }, 90_000)

  it('B1, an end with only its last message: a close on his words held for its place is closed at the turn\'s end and the place told once', async () => {
    const HIS = 'The hedge is trimmed already, close the hedge thread.'
    await say(HIS)
    const rows = await cliTakes()
    const hedge = await cardOf(rows[0])
    const held = await stopHook(`Closing it.\n\n<walnut-card thread="${hedge}" state="done" words="${HIS}" continues="#9"/>`)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`names a place for its reply that Walnut cannot take: continues="#9"`)
    expect((await bed(hedge)).closed).toBeUndefined()
    // The session's words after the hold are the turn's last message and carry no line: the held one counts.
    await turnEnds(rows, 'Closed the hedge thread as you asked.')
    await vi.waitFor(async () => { expect((await bed(hedge)).closed).toBeDefined() }, { timeout: 10_000, interval: 200 })
    expect((await bed(hedge)).messages.some((m) => m.text === HIS)).toBe(true)
    await vi.waitFor(() => { expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${hedge}:`))).toEqual([`card-line:${hedge}:said:continues`]) }, { timeout: 10_000, interval: 200 })
    expect(pendingRiding(SID)!.text).toContain(`continues="#9" was not applied (#9 is no request of ${hedge}`)
  }, 90_000)
})
