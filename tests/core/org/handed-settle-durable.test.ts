/**
 * A card stored before the fix, read against the real request records and store
 * (src/core/org/thread-handed-settle.ts settleHandedHolds): the reported shape (a hand-off row that
 * names no request, the task's reply settled, the lead's result under his later question) is answered
 * and written once; records unreadable: nothing changes. Invented bakery data only.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-handed-settle-durable'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { REQUESTS_FILE, createSessionRequest, settleReplied } from '../../../src/core/session-requests.js'
import { _resetHandedSettleForTesting, settleHandedHolds } from '../../../src/core/org/thread-handed-settle.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'node-bakery-settle'
const SID = 'sess-bakery-settle'
const OVEN = 'task-oven'
const HOLD = 'Handed to the oven task, it is checking the thermostat.'
const RESULT = 'The thermostat was replaced; the oven holds 220 degrees.'

beforeEach(async () => {
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
  _resetHandedSettleForTesting()
  closeThreadsDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterAll(async () => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** The reported shape, written as a build before the fix stored it, its request answered before the result. */
async function storedCard(): Promise<{ thread: string; rq: string }> {
  // His message, then the row (written within a minute of the request), then the task's reply.
  const t0 = Date.now()
  const iso = (ms: number) => new Date(t0 + ms).toISOString()
  const rq = await createSessionRequest({ fromSessionId: SID, toTaskId: OVEN, text: 'check the oven thermostat' })
  await settleReplied(rq.id)
  const thread = 'th-0e0001'
  const file = { version: 1, taskId: NODE, threads: [{
    id: thread, title: 'Oven', titled: true, status: 'open', state: 'answered', tasks: [OVEN], replyIs: 'reply', reply: RESULT,
    replyAt: iso(60_000), lineState: iso(60_000), createdAt: iso(-60_000), updatedAt: iso(60_000), by: `task:${NODE}`,
    messages: [
      { id: 'tm-0e000101', at: iso(-50_000), text: 'when will the oven work again?', via: 'chat', answer: { text: HOLD, at: iso(-10_000), part: true, interim: true, handedTo: [OVEN], sid: SID, host: '__local__' } },
      { id: 'tm-0e000102', at: iso(10_000), text: 'and can it bake rye too?', via: 'chat', answer: { text: RESULT, at: iso(60_000), part: true, sid: SID, host: '__local__' } },
    ],
  }] }
  await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify(file))
  return { thread, rq: rq.id }
}
const messages = async (thread: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === thread)!.messages

describe('a card stored before the fix, read against the records', () => {
  it('the hold row gains its request and the settle, the result fills it: written once per version', async () => {
    const c = await storedCard()
    expect(await settleHandedHolds(NODE)).toBe(true)
    const m = await messages(c.thread)
    expect(m.map((x) => x.answer?.text)).toEqual([RESULT, RESULT])
    // Read again at the same version: nothing to do.
    expect(await settleHandedHolds(NODE)).toBe(false)
  })

  it('records unreadable: nothing changes', async () => {
    const c = await storedCard()
    await fs.writeFile(REQUESTS_FILE, '{ not json')
    expect(await settleHandedHolds(NODE)).toBe(false)
    const m = await messages(c.thread)
    expect(m[0]!.answer).toMatchObject({ text: HOLD, interim: true })
    expect(m[0]!.answer?.handedSettledAt).toBeUndefined()
  })
})
