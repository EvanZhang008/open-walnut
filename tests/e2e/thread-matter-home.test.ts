/**
 * His chat message goes to the matter he is on (experiment threads_matter_home,
 * src/core/org/thread-matter-home.ts), on a real server and the real card-line path
 * (tests/helpers/reply-card-flow.ts): he types, the CLI takes the line, the Stop hook asks, the turn
 * ends and the reply's card line is written; numbered requests (threads_requests) give #n. The
 * three-minute rule is on here (the flow turns it off by default), and the subject judge keeps
 * every join (SAME), so a join leaves only by the session's line.
 *
 *   1. the node answers him on T1; his next question, right after his last message, opens its own
 *      thread T2, as with the switch off (threads_each_question on; the lead's option A, 2026-12-13);
 *      a remark right after it joins T2 by the three-minute rule (home recent), as today;
 *   2. a quote of T1's reply with a question goes to T1, a new request there, and no title comes
 *      from the quote;
 *   3. another matter, a remark filed on T1 by the three-minute rule, opens its own thread with the
 *      session's one line (title= and apart=, threads_apart_own_card, on as matterHomeNow reads
 *      it), keeping its #n and its marks but the join mark and its home;
 *   4. threads_apart_own_card off (no way back out): no home is used, his question opens its own thread;
 *   5. switch off: his question opens its own thread, as before.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-matter-home-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { matterHomeNow } from '../../src/core/org/thread-matter-home-switch.js'
import { setJoinJudgeOverride } from '../../src/core/org/thread-join-check.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { cliTakes, filedUnder, flow, hintOf, questionAfter, setTag, say, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000a7e01'
const REPLY_1 = 'Two spades deep, and take the stones out before you sow.'
const REPLY_2 = 'Yes, a bucket of sharp sand per metre keeps the roots straight.'

async function switches(home: boolean, apart = true): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_requests: true, threads_apart_own_card: apart, threads_matter_home: home })
  // matterHomeNow reads the three it needs, threads_apart_own_card among them (review r1, M2).
  await vi.waitFor(() => { expect(matterHomeNow()).toBe(home && apart) }, { timeout: 5000 })
}
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
async function asks(text: string) { await say(text); const rows = await cliTakes(); return { rows, id: filedUnder(rows[0]) } }
/** The reply's card line, its summary the reply's words (the card's reply, OrgThread.reply). */
const line = (id: string, summary: string, more = '') => `${summary}\n\n<walnut-card thread="${id}" state="answered" summary="${summary}"${more}/>`
/** The turn answers his message: the turn ends, its status question settles, and the answer is on the message. */
async function answers(rows: Awaited<ReturnType<typeof asks>>['rows'], reply: string): Promise<void> {
  const ended = await turnEnds(rows, reply)
  const summary = /summary="([^"]*)"/.exec(reply)?.[1]
  await vi.waitFor(async () => expect((await threads()).some((t) => t.reply === summary && t.replyAt)).toBe(true), { timeout: 15_000, interval: 200 })
  // The reply under his request (threads_requests), so his next request is numbered after it.
  await vi.waitFor(async () => expect((await threads()).some((t) => t.messages.some((m) => rows.some((r) => r.message.includes(m.text)) && m.replies?.some((x) => x.text === summary)))).toBe(true), { timeout: 15_000, interval: 200 })
  await questionAfter(ended)
}

let t1 = ''
/** The newest request number he got: each message of his here is the next (threads_requests). */
let lastReq = 0
const reqOf = async (id: string) => (await thread(id)).messages.at(-1)!.req!

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  await startFlow({ sid: SID, title: 'Vegetable bed helper', project: 'Allotment' })
  // The three-minute rule, which startFlow turns off; the judge keeps each join it reads.
  process.env.WALNUT_THREAD_JOIN_SECS = '180'
  setJoinJudgeOverride(async () => 'SAME')
  await switches(true)
}, 60_000)
afterAll(async () => {
  setJoinJudgeOverride(null)
  _resetOrgEnabledForTesting()
  await stopFlow()
})

describe('his chat message goes to the matter he is on', () => {
  it('1. after the node answered on T1, his question right after his last message opens its own thread; a remark right after joins it', async () => {
    const first = await asks('How deep should I dig the new carrot bed?')
    t1 = first.id
    await answers(first.rows, line(t1, REPLY_1, ' title="Carrot bed digging"'))
    const before = (await threads()).length

    const second = await asks('Should I add sand to the carrot bed as well?')
    expect(second.id).not.toBe(t1)
    expect(hintOf(second.rows[0])).not.toContain('it came right after his last message there')
    expect((await threads()).length).toBe(before + 1)
    expect((await thread(second.id)).messages).toHaveLength(1)
    expect((await thread(second.id)).messages[0]!.home).toBeUndefined()
    expect((await thread(t1)).messages).toHaveLength(1)
    await answers(second.rows, line(second.id, REPLY_2, ' title="Sand for the carrot bed"'))

    const remark = await asks('The bed is on clay soil, by the way.')
    expect(remark.id).toBe(second.id)
    expect(hintOf(remark.rows[0])).toContain('it came right after his last message there')
    expect((await threads()).length).toBe(before + 1)
    expect((await thread(second.id)).messages.at(-1)).toMatchObject({ joined: 'recent', home: 'recent' })
    lastReq = await reqOf(second.id)
    await answers(remark.rows, line(second.id, 'Clay holds water: add the sand and some compost.'))
  }, 120_000)

  it('2. a quote of T1\'s reply with a question goes to T1, a new request there, never titled by the quote', async () => {
    const before = (await threads()).length
    const third = await asks(`> ${REPLY_1}\n\nHow far apart should the rows be?`)
    expect(third.id).toBe(t1)
    expect(hintOf(third.rows[0])).toContain('it quotes your words there')
    expect((await threads()).length).toBe(before)
    const t = await thread(t1)
    expect(t.messages.at(-1)).toMatchObject({ home: 'quote' })
    expect(t.messages.at(-1)!.req).toBeGreaterThan(lastReq)
    lastReq = t.messages.at(-1)!.req!
    expect(t.title).toBe('Carrot bed digging')
    expect((await threads()).some((x) => x.title.startsWith('Two spades deep'))).toBe(false)
    await answers(third.rows, line(t1, 'A hand span apart is enough for carrots.'))
  }, 90_000)

  it('3. another matter opens its own thread with the session\'s one line', async () => {
    const other = await asks('Please order tomato seed for the greenhouse.')
    expect(other.id).toBe(t1)
    const before = (await thread(t1)).messages.at(-1)!
    const msg = before.id
    expect(before).toMatchObject({ joined: 'recent', home: 'recent' })
    expect(before.req).toBeGreaterThan(lastReq)
    await answers(other.rows, line(t1, 'Ordered two packets of an early variety.', ' title="Tomato seed order" apart="ordering seed is another matter than the carrot bed"'))
    await vi.waitFor(async () => {
      const own = (await threads()).find((t) => !t.closed && t.messages.some((m) => m.id === msg))
      expect(own?.id).not.toBe(t1)
      expect(own?.title).toBe('Tomato seed order')
    }, { timeout: 20_000, interval: 200 })
    expect((await thread(t1)).messages.some((m) => m.id === msg)).toBe(false)
    // Moved, it keeps its number and its marks; only the join mark and the rule that placed it go (review r1, m3, m5).
    const moved = (await threads()).find((t) => !t.closed && t.messages.some((m) => m.id === msg))!.messages.find((m) => m.id === msg)!
    const { joined: _j, home: _h, answer: _a, ...kept } = before
    expect(moved).toMatchObject(kept)
    expect(moved.joined).toBeUndefined()
    expect(moved.home).toBeUndefined()
  }, 90_000)

  it('4. threads_apart_own_card off: no home is used, his question opens its own thread', async () => {
    await switches(true, false)
    const before = (await threads()).length
    const q = await asks('Should the tomato seed be sown under glass?')
    expect(q.id).not.toBe(t1)
    const t = await thread(q.id)
    expect(t.messages).toHaveLength(1)
    expect(t.messages[0]!.home).toBeUndefined()
    expect(hintOf(q.rows[0])).not.toContain('it came right after his last message there')
    expect((await threads()).length).toBe(before + 1)
    await answers(q.rows, line(q.id, 'Yes, in a cold frame first.', ' title="Sowing tomato seed"'))
  }, 90_000)

  it('5. switch off: his question opens its own thread, as before', async () => {
    await switches(false)
    const q = await asks('Which mulch keeps the carrot bed moist?')
    expect(q.id).not.toBe(t1)
    const t = await thread(q.id)
    expect(t.messages).toHaveLength(1)
    expect(t.messages[0]!.home).toBeUndefined()
    await answers(q.rows, line(q.id, 'Straw, a hand deep.', ' title="Mulch for carrots"'))
  }, 90_000)
})
