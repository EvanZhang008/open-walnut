/**
 * A turn the CLI started itself ends with no result event, and its reply is still the card, on a
 * real server with only the CLI faked (experiment threads_reply_is_card; src/core/sessions/
 * turn-end-announcers.ts, session-hooks/derive/session.ts, org/reply-card.ts turnEndWords).
 *
 * 2026-12-03, production, in this order: he asked a lead; its turn ended on an interim reply with a
 * `working` line (a result event: read); a background helper of the lead finished and its
 * notification woke the lead, whose reply answered him above an `answered` line; that turn's end
 * reached the hooks only as a settle (the snapshot saw the idle), read as having no words, so the
 * line was never read; the status answer a few seconds later then put its short line on the card
 * and under his message. The answer lived only in the chat.
 *
 * Here the same order with invented garden data: the follow-up's words are the description and the
 * answer under his message, and the status answer after it does not replace them. Then the same
 * end said by the runner itself with the follow-up's text, its streamed messages never reaching this
 * server (a host's session over a link that dropped).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-followup-turn'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { descriptionOf } from '../../src/core/org/thread-reply-view.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { cliTakes, filedUnder, flow, followupTurnEnds, listed, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0117'
const NOTICE = '<task-notification><task-id>a0000000000000001</task-id><status>completed</status><summary>Agent "Measure the pond slope" completed</summary></task-notification>'
const INTERIM = 'I asked a helper to measure the slope of the pond bed; the depth follows from it, and I will come back with it.'
const ANSWER = 'The liner goes 80 cm deep at the deep end and 30 cm at the planting shelf: the slope measured 1 in 3, so a 6 by 4 m liner covers it with 50 cm to spare on each side.'
const LATER = 'The underlay goes in first: a 6 by 4 m sheet of fleece, so stones in the bed cannot puncture the liner.'
const SHORT = 'Depth found.'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden pond helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
/** The thread as stored, its `latest` line left out: where a status answer's words must not be. */
const beyondLatest = (t: Awaited<ReturnType<typeof thread>>): string => JSON.stringify({ ...t, latest: undefined, latest_at: undefined })
/** The status answer: the state, and a short line for each thread it lists (production's 27 characters, here 12). */
const shortAnswer = (prompt: string): string => ['FOR_USER_STATE: working', 'FOR_USER_NOW: Pond work.', ...listed(prompt).map((_, i) => `FOR_USER_THREAD: t${i + 1} | answered | ${SHORT}`)].join('\n')

describe('a follow-up turn with no result event: its reply is the card', () => {
  let pond = ''

  it('turn A (a result event) ends on an interim reply with a working line: read', async () => {
    await say('How deep should the pond liner go?')
    const rows = await cliTakes()
    pond = filedUnder(rows[0])
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Measuring the pond.'
    await questionAfter(await turnEnds(rows, `${INTERIM}\n\n<walnut-card thread="${pond}" state="working"/>`))
    await vi.waitFor(async () => { expect(descriptionOf(await thread(pond))).toBe(INTERIM) }, { timeout: 10_000, interval: 200 })
    expect((await thread(pond)).state).toBe('working')
  }, 60_000)

  it('turn B, woken by the helper\'s notification, ends with no result (the snapshot\'s settle only): its answer is the description and the answer under his message, and the status answer after it does not replace them', async () => {
    flow.statusAnswer = shortAnswer
    const before = flow.asked.length
    await questionAfter(await followupTurnEnds(NOTICE, `${ANSWER}\n\n<walnut-card thread="${pond}" state="answered"/>`, { as: 'snapshot' }))
    const t = await thread(pond)
    expect(t.state).toBe('answered')
    expect(descriptionOf(t)).toBe(ANSWER)
    expect(t.messages[0].answer?.text).toBe(ANSWER)
    // The status answer after it wrote its one line as the latest at most, nothing else.
    expect(flow.asked.length).toBeGreaterThan(before)
    expect(beyondLatest(t)).not.toContain(SHORT)
  }, 60_000)

  it('the same end said by the runner with the follow-up\'s own text, none of its messages streamed here: read the same way', async () => {
    flow.statusAnswer = shortAnswer
    await questionAfter(await followupTurnEnds(NOTICE, `${LATER}\n\n<walnut-card thread="${pond}" state="answered"/>`, { as: 'followup', streamed: false }))
    const t = await thread(pond)
    expect(descriptionOf(t)).toBe(LATER)
    expect(t.messages[0].answer?.text).toBe(ANSWER)
    expect(beyondLatest(t)).not.toContain(SHORT)
  }, 60_000)

  it('a status answer that says answered for a question whose holding words an earlier turn gave, no part of this turn answering it: the thread keeps its state, and the session is told the answer goes in its reply', async () => {
    await say('Which pump suits a pond this size?')
    const rows = await cliTakes()
    const pump = filedUnder(rows[0])
    expect(pump).not.toBe(pond)
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Pond work.'
    const HOLDING = 'I am comparing three pump sizes against the pond volume and will come back with one.'
    await questionAfter(await turnEnds(rows, `${HOLDING}\n\n<walnut-card thread="${pump}" state="working"/>`))
    expect((await thread(pump)).messages[0].answer).toMatchObject({ text: HOLDING, interim: true })
    // A later turn speaks of the liner only; its status answer then calls every listed thread answered.
    await new Promise((r) => setTimeout(r, 300))
    flow.statusAnswer = shortAnswer
    await questionAfter(await followupTurnEnds(NOTICE, `The liner is ordered.\n\n<walnut-card thread="${pond}" state="answered"/>`, { as: 'snapshot' }))
    const t = await thread(pump)
    expect(t.state).toBe('working')
    expect(beyondLatest(t)).not.toContain(SHORT)
    expect(t.messages[0].answer).toMatchObject({ text: HOLDING, interim: true })
    // The session hears it before its next turn, on the line that rides for this thread.
    await vi.waitFor(() => { expect(ridingLine(SID, `card-line:${pump}:unwritten`)).toContain('his newest message there still waits') }, { timeout: 10_000, interval: 200 })
  }, 90_000)
})
