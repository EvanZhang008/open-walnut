/**
 * A handed question and its result survive a restart between them (review of 2026-12-06, rule C):
 * the link is read from durable records only, the hand-off row's request id (threads store) and that
 * request's own record (session-requests.json), never from the server's memory. The store's write
 * (threads-store.ts setThreadAnswers) reads the records itself. Invented bakery data only.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-handed-result-durable'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { createSessionRequest, settleNotified, settleReplied } from '../../../src/core/session-requests.js'
import { resetHandedOn } from '../../../src/core/org/thread-handed-on.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'node-bakery-durable'
const OVEN = 'task-oven'
const HOLD = 'Handed to the oven task, it is checking the thermostat.'
const RESULT = 'The thermostat was replaced; the oven holds 220 degrees.'
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }

beforeEach(async () => {
  inForce(true)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => { inForce(false); resetHandedOn() })
afterAll(async () => { closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** His question handed to the oven task by a send that made `rq`, then a second question, then a restart. */
async function handedOn(): Promise<{ thread: string; q1: string; q2: string; rq: string; since: string }> {
  const a = await store.fileThreadMessage(NODE, { text: 'when will the oven work again?', via: 'chat', at: new Date(Date.now() - 60_000).toISOString() })
  const rq = await createSessionRequest({ fromSessionId: 'sess-bakery', toTaskId: OVEN, text: 'check the oven thermostat' })
  await store.setThreadAnswers(NODE, new Map([[a.message.id, { text: HOLD, at: new Date(Date.now() - 50_000).toISOString(), part: true, interim: true, handedTo: [OVEN], handedAsks: [rq.id] }]]))
  const b = await store.fileThreadMessage(NODE, { text: 'and can it bake rye too?', via: 'follow-up', threadId: a.thread.id, at: new Date(Date.now() - 40_000).toISOString() })
  // The server restarts: nothing of the hand-off is left in memory.
  resetHandedOn()
  closeThreadsDb()
  return { thread: a.thread.id, q1: a.message.id, q2: b.message.id, rq: rq.id, since: new Date(Date.now() - 30_000).toISOString() }
}
const fileResult = (h: { q2: string; since: string }) =>
  store.setThreadAnswers(NODE, new Map([[h.q2, { text: RESULT, at: new Date().toISOString(), part: true }]]), { upTo: new Date(Date.now() + 1000).toISOString(), since: h.since })
const answers = async (h: { thread: string }) => (await store.readThreads(NODE)).threads.find((t) => t.id === h.thread)!.messages.map((m) => m.answer?.text)

describe('the link read from durable records', () => {
  it('the hand-off row keeps its request id through the store', async () => {
    const h = await handedOn()
    const t = (await store.readThreads(NODE)).threads.find((x) => x.id === h.thread)!
    expect(t.messages[0]!.answer?.handedAsks).toEqual([h.rq])
  })

  it('the task answered its request after the restart: the result fills the handed question', async () => {
    const h = await handedOn()
    expect(await settleReplied(h.rq)).not.toBeNull()
    await fileResult(h)
    expect(await answers(h)).toEqual([RESULT, RESULT])
  })

  it('the task completed without replying: the same', async () => {
    const h = await handedOn()
    await settleNotified(h.rq, 'completed')
    await fileResult(h)
    expect(await answers(h)).toEqual([RESULT, RESULT])
  })

  it('the request still open, or ended with an error: nothing changes', async () => {
    const h = await handedOn()
    await fileResult(h)
    expect(await answers(h)).toEqual([HOLD, RESULT])
    const h2 = await handedOn()
    await settleNotified(h2.rq, 'error')
    await fileResult(h2)
    expect(await answers(h2)).toEqual([HOLD, RESULT])
  })

  it('no turn start known (the session\'s previous turn end lost): the settle in the record still answers it', async () => {
    const h = await handedOn()
    await settleReplied(h.rq)
    await store.setThreadAnswers(NODE, new Map([[h.q2, { text: RESULT, at: new Date().toISOString(), part: true }]]), { upTo: new Date(Date.now() + 1000).toISOString() })
    expect(await answers(h)).toEqual([RESULT, RESULT])
  })
})
