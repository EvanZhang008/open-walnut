/**
 * A turn end's words are read once, by the words, on a real server with only the CLI faked
 * (experiment threads_reply_is_card; src/core/session-hooks/derive/session.ts heardBefore, the
 * turn-end hook's withheld branch in session-hooks/builtins.ts). Review round 1 of 2026-12-03:
 *
 * - S2: a settle that read an older message of the turn (the snapshot came ahead of the result, the
 *   last message never streamed here) hid the result's own fuller text: the later words now take
 *   the place of the first, under his message too.
 * - M1 (the reader's side): the same follow-up end said twice reads its words once.
 * - S1: a follow-up end while the runner still holds work open (a helper still runs) reads its card
 *   lines and nothing else: no turn end is recorded and no status question is armed; the withheld
 *   turn's own completion afterwards is a whole turn end.
 *
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-turn-end-once'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { descriptionOf } from '../../src/core/org/thread-reply-view.js'
import { lastTurnEnd } from '../../src/core/sessions/turn-ends.js'
import { statusQuestionPending } from '../../src/core/sessions/status-question.js'
import { getSessionHookDispatcher } from '../../src/core/session-hooks/index.js'
import { cliAnswers, cliTakes, filedUnder, flow, followupTurnEnds, of, questionAfter, resultEnds, say, setTag, snapshotSettles, startFlow, stopFlow, streamMessage } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0131'
const NOTICE = '<task-notification><task-id>a0000000000000002</task-id><status>completed</status><summary>Agent "Check the shed roof" completed</summary></task-notification>'
const OLDER = 'The compost bin holds about 300 litres.'
const FULLER = 'The compost bin holds about 300 litres, which is two months of kitchen scraps for a family of four; turn it every two weeks.'
const ROOF = 'The shed roof needs two new felt strips along the ridge; the boards underneath are dry and sound.'
const QUIET = 'FOR_USER_STATE: working\nFOR_USER_NOW: Garden work.'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden compost helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

describe('a turn end\'s words are read once, by the words', () => {
  let bin = ''

  it('S2: a settle read an older message of the turn; the result\'s fuller text comes after it and takes its place, under his message too', async () => {
    await say('How much does the compost bin hold?')
    const rows = await cliTakes()
    bin = filedUnder(rows[0])
    flow.statusAnswer = QUIET
    // The older message streamed here; the last one never did (the flow dropped it).
    await streamMessage(`${OLDER}\n\n<walnut-card thread="${bin}" state="answered"/>`, rows)
    await cliAnswers(rows)
    await snapshotSettles()
    await vi.waitFor(async () => { expect(descriptionOf(await thread(bin))).toBe(OLDER) }, { timeout: 10_000, interval: 200 })
    expect((await thread(bin)).messages[0].answer?.text).toBe(OLDER)
    // The host's result: the turn's last message, its own text.
    await questionAfter(await resultEnds([], `${FULLER}\n\n<walnut-card thread="${bin}" state="answered"/>`))
    await vi.waitFor(async () => { expect(descriptionOf(await thread(bin))).toBe(FULLER) }, { timeout: 10_000, interval: 200 })
    expect((await thread(bin)).messages.map((m) => m.answer?.text)).toEqual([FULLER])
  }, 90_000)

  it('M1: the same follow-up end said twice reads its words once', async () => {
    flow.statusAnswer = QUIET
    const reply = `${ROOF}\n\n<walnut-card thread="${bin}" state="answered"/>`
    await questionAfter(await followupTurnEnds(NOTICE, reply, { as: 'followup', streamed: false }))
    await vi.waitFor(async () => { expect(descriptionOf(await thread(bin))).toBe(ROOF) }, { timeout: 10_000, interval: 200 })
    const before = JSON.stringify(await thread(bin))
    await questionAfter(await followupTurnEnds(NOTICE, reply, { as: 'followup', streamed: false }))
    const t = await thread(bin)
    expect(JSON.stringify(t)).toBe(before)
  }, 90_000)

  it('S1: a follow-up end while a helper still runs reads its card lines only; the withheld turn\'s completion is the whole turn end', async () => {
    await say('Separately: is the shed roof sound?')
    const rows = await cliTakes()
    const roof = filedUnder(rows[0])
    expect(roof).not.toBe(bin)
    flow.statusAnswer = QUIET
    await streamMessage('Two helpers are checking the shed.', rows)
    await cliAnswers(rows)
    const endedBefore = lastTurnEnd(SID)
    const asked = flow.asked.length
    // Any other turn-end hook (a report, a notice): it must not run for the withheld end.
    const others: string[] = []
    getSessionHookDispatcher()!.addHook({ id: 'test-other-turn-end', name: 'other turn end', hooks: ['onTurnComplete'], handler: (p) => { if (p.sessionId === SID) others.push(String((p as { event?: string }).event)) } })
    // One helper came back; the other still runs, so the turn stays withheld.
    const reply = `${ROOF}\n\n<walnut-card thread="${roof}" state="answered"/>`
    await followupTurnEnds(NOTICE, reply, { as: 'followup', withheld: true })
    await vi.waitFor(async () => { expect(descriptionOf(await thread(roof))).toBe(ROOF) }, { timeout: 10_000, interval: 200 })
    expect((await thread(roof)).messages[0].answer?.text).toBe(ROOF)
    // Lines only: no turn end recorded, no status question armed.
    expect(lastTurnEnd(SID)).toBe(endedBefore)
    expect(statusQuestionPending(SID)).toBe(false)
    expect(flow.asked.length).toBe(asked)
    expect(others).toEqual([])
    // The last helper is done: the withheld turn completes with the follow-up's words (read already).
    const q = await questionAfter(await resultEnds([], reply))
    expect(q).toBeDefined()
    expect(lastTurnEnd(SID)).toBeGreaterThan(endedBefore ?? 0)
    expect(others).toEqual(['session:result'])
    expect(descriptionOf(await thread(roof))).toBe(ROOF)
  }, 90_000)
})
