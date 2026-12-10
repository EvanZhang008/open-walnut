/**
 * A corrected result said again by the session in a later turn that answered no message of his on
 * that thread, at the turn's end, on a real server with only the CLI faked (experiment
 * threads_reply_said; reply-card.ts marks the line's word answeredNone, thread-requests-replies.ts
 * restatedAnswer files it). QA 2026-12-10 saw it filed as a second card under his newest request,
 * drawn beside the corrected answer. Invented garden data:
 *   his watering question #1 is answered (A1); his correction #2 is answered with replaces="#1" (A2,
 *   replacing A1; #2 has no reply of its own); a later turn a teammate's notice woke says the same
 *   result again with no place: it is #1's newest word (A3, replacing A2), never a reply under #2.
 * What's real: server, routes, task and threads stores, the turn end, the card lines, the status
 * question. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-said-again'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { cliTakes, filedUnder, flow, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0b41'
const FIRST = 'Water the tomatoes deeply every 2 to 3 days; potted ones may need it daily.'
const FIXED = 'Corrected: in summer water the tomatoes every day, in the morning; in spring and autumn every 2 to 3 days.'
const AGAIN = 'To repeat the corrected advice: summer means every day, mornings best, and 2 to 3 days the rest of the year.'

const bed = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const shape = async (id: string) => requestsOf(await bed(id)).map((r) => ({ no: r.no, replies: r.replies.map((x) => `${x.name} ${x.kind}${x.replaces ? ` replaces ${x.replaces}` : ''}`) }))

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Tomato watering helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_reply_said: true })
  await vi.waitFor(() => { expect(threadsRequestsNow() && replySaidNow() && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Watering advice.'
}, 40_000)
afterAll(stopFlow)

describe('a result said again in a later turn', () => {
  it('is the corrected answer\'s newest word, never a second reply under his newest request', async () => {
    await say('How often should I water the tomatoes?')
    const first = await cliTakes()
    const id = filedUnder(first[0])
    await questionAfter(await turnEnds(first, `${FIRST}\n\n<walnut-card thread="${id}" state="answered"/>`))
    await say('That answer was wrong for summer, please correct it.', id)
    const second = await cliTakes()
    await questionAfter(await turnEnds(second, `${FIXED}\n\n<walnut-card thread="${id}" state="answered" replaces="#1"/>`))
    await vi.waitFor(async () => { expect((await shape(id))[0]!.replies).toContain('A2 answer replaces A1') }, { timeout: 10_000, interval: 200 })
    expect(await shape(id)).toEqual([{ no: 1, replies: ['A1 answer', 'A2 answer replaces A1'] }, { no: 2, replies: [] }])
    // A later turn a notice woke: no message of his on the thread, the same result again, no place named.
    await questionAfter(await noticeTurnEnds('The watering schedule task finished.', `${AGAIN}\n\n<walnut-card thread="${id}" state="answered"/>`))
    await vi.waitFor(async () => { expect((await shape(id))[0]!.replies).toContain('A3 answer replaces A2') }, { timeout: 10_000, interval: 200 })
    expect(await shape(id)).toEqual([{ no: 1, replies: ['A1 answer', 'A2 answer replaces A1', 'A3 answer replaces A2'] }, { no: 2, replies: [] }])
  }, 120_000)
})
