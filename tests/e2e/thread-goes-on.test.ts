/**
 * He goes on from an answer by typing in the chat (2026-12-24, the user: he had replied, and the answer he replied to
 * was still his to acknowledge), on a real server with the switches of daily use (tests/helpers/live-threads-flags.ts):
 *   - his next chat message goes on from the card's answer and the session's line says seen="yes": that answer is
 *     replied to, the new one waits for him, the card stays open though the line says done;
 *   - the same line may ask him a decision: the answer before is replied to, the decision waits;
 *   - the line says it with no message of his on that card this turn: nothing is read, and the session is told once.
 *
 * What's real: server, routes, stores, the send path, the turn end and its card lines. Mocked: constants, the daemon
 * file reader, the CLI. Garden data. The rule itself: tests/core/org/thread-goes-on.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-goes-on-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { GOES_ON_AFTER_MS } from '../../src/core/org/thread-goes-on.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { cliStarts, cliTakes, flow, noticeTurnEnds, of, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000905e5'
const NOTICE = '<task-notification><task-id>b9e0</task-id><status>completed</status></task-notification>'
const MULCH = 'Two buckets of bark mulch, five centimetres deep.'
const YEARLY = 'Once a year, in late spring.'
const card = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const acts = async (id: string) => requestsOf(await card(id)).flatMap((r) => r.replies.map((x) => [x.text, x.acted?.how ?? null]))
const settled = () => fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)

/** He asks in the chat; the session opens a thread for it and answers there. */
async function asked(question: string, reply: string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  cliStarts(rows)
  const id = await opensHisChat(question.slice(0, 24))
  await questionAfter(await turnEnds(rows, `${reply}\n\n<walnut-card thread="${id}" state="done" latest="Answered"/>`))
  await vi.waitFor(async () => { await settled(); expect((await acts(id)).map(([text]) => text)).toEqual([reply]) }, { timeout: 20_000, interval: 500 })
  // His next words come once the answer can have been on his screen.
  await new Promise((r) => setTimeout(r, GOES_ON_AFTER_MS + 500))
  return id
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Garden' })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Orchard plan.'
  await setTag(true, { ...LIVE_THREADS_FLAGS })
}, 60_000)
afterAll(stopFlow)

describe('his chat message goes on from a card\'s answer', () => {
  it('that answer is replied to, the new one is his to read, and the card stays open', async () => {
    const id = await asked('How much mulch for the pear tree?', MULCH)
    expect(await acts(id)).toEqual([[MULCH, null]])
    await say('Two buckets, good. And how often do I top it up?')
    const rows = await cliTakes()
    cliStarts(rows)
    await questionAfter(await turnEnds(rows, `${YEARLY}\n\n<walnut-card thread="${id}" state="done" seen="yes" latest="Topped up once a year"/>`))
    await vi.waitFor(async () => { await settled(); expect(await acts(id)).toEqual([[MULCH, 'reply'], [YEARLY, null]]) }, { timeout: 20_000, interval: 500 })
    expect((await card(id)).closed).toBeUndefined()
    expect((await card(id)).messages[0]!.readAt).toBe((await card(id)).messages[1]!.at)
  }, 120_000)

  it('the line that says it asks him a decision: that answer is replied to, and the decision alone waits for him', async () => {
    const id = await asked('How deep is the bean trench?', 'One spade deep.')
    await say('One spade, good. What goes in it?')
    const rows = await cliTakes()
    cliStarts(rows)
    const ask = 'Two fillings suit the bean trench: compost, or leaf mould from the heap.'
    await questionAfter(await turnEnds(rows, `${ask}\n\n<walnut-card thread="${id}" state="needs" needs="you" seen="yes" ask="What goes in the bean trench?" options="Compost; Leaf mould" kind="user_own" why="It is his heap and his taste" latest="Filling to choose"/>`))
    await vi.waitFor(async () => { await settled(); expect(await acts(id)).toEqual([['One spade deep.', 'reply'], [ask, null]]) }, { timeout: 20_000, interval: 500 })
    expect((await card(id)).state).toBe('needs')
  }, 120_000)

  it('no message of his on the card this turn: the answer stays unread, and the session is told so', async () => {
    const id = await asked('Which netting for the cherries?', 'Fine mesh, from June.')
    // A turn of its own (a background job's notice): he wrote nothing in it.
    await questionAfter(await noticeTurnEnds(NOTICE, `<walnut-card thread="${id}" state="done" seen="yes" latest="Fine mesh, in stock"/>`))
    expect(await acts(id)).toEqual([['Fine mesh, from June.', null]])
    await say('And the broad beans?')
    const next = await cliTakes()
    expect(next.map((r) => r.message).join('\n')).toContain(`${id}: seen="yes" marked nothing: no message he typed this turn is on that thread.`)
  }, 120_000)
})
