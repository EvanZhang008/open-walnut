/**
 * The place a card line names for its reply, at the turn's end, on a real server with only the CLI
 * faked (experiment threads_reply_said, slice 3b; src/core/org/thread-requests-said.ts validateSaid,
 * reply-card.ts tells what it refused through reply-card-told.ts). Plan scenarios, invented garden
 * data, no Stop hook (an older hook, or one that timed out):
 *   C3/C12: his bulb question #1 is held ("checking"), he asks about compost on the same thread
 *           (#2), and the bulb result comes with continues="#1": it is #1's reply, #2 still waits;
 *   C4:     continues="#9" is no request there: the line's state is written, its reply filed by
 *           today's rule (under his newest request), and the session is told once.
 * What's real: server, routes, task and threads stores, the turn end, the card lines, the status
 * question. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-said-place'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { cliTakes, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0b31'
const DEPTH = 'Plant the tulip bulbs 15 cm deep, pointed end up; in the clay beds too, since clay keeps them cool.'
const COMPOST = 'Yes: work 5 cm of compost into the top of the bed before planting, then water it in.'

const bed = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const shape = async (id: string) => requestsOf(await bed(id)).map((r) => ({ no: r.no, status: r.status, replies: r.replies.map((x) => `${x.name} ${x.kind}`) }))

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bulb planting helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_reply_said: true })
  await vi.waitFor(() => { expect(threadsRequestsNow() && replySaidNow() && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planting bulbs.'
}, 40_000)
afterAll(stopFlow)

describe('a line\'s place for its reply, at the turn\'s end', () => {
  let id = ''

  it('C3/C12: the bulb result with continues="#1" is #1\'s reply while his compost question #2 waits', async () => {
    await say('How deep do the tulip bulbs go?')
    const first = await cliTakes()
    id = filedUnder(first[0])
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
    expect(ridingKeys(SID).filter((k) => k.endsWith(':said'))).toEqual([])
  }, 90_000)

  it('C4: continues="#9" is refused: the line is written, the reply filed by the rule, the session told once', async () => {
    await say('How long until they flower?', id)
    const rows = await cliTakes()
    const q = await questionAfter(await turnEnds(rows, `${COMPOST}\n\n<walnut-card thread="${id}" state="answered" continues="#9"/>`))
    await vi.waitFor(async () => { expect((await shape(id)).at(-1)!.replies).toEqual(['C1 answer']) }, { timeout: 10_000, interval: 200 })
    expect((await shape(id)).map((r) => r.no)).toEqual([1, 2, 3])
    expect((await bed(id)).state).toBe('answered')
    // Told: on the row of the status question that lists the thread, and (a side question never enters
    // the conversation) as one item riding the session's next message.
    expect(q.prompt).toContain(`continues="#9" was not applied (#9 is no request of ${id}; its requests: #1, #2, #3)`)
    expect(ridingKeys(SID).filter((k) => k.startsWith(`card-line:${id}:`))).toEqual([`card-line:${id}:said`])
  }, 90_000)
})
