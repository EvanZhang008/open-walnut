/**
 * His reply on a thread that moved to another node (src/core/org/thread-reply-follow.ts).
 *
 * Review 2026-12-02: a reply whose row was already written to the old owner's CLI (gone from the
 * queue, its delivered event not settled yet) was read as taken back, set to pending on the new node
 * and sent again there: the old owner had his words, the new owner got them a second time, and the
 * other replies of that row were sent again on the old node too.
 *
 * Pinned: only a row taken out of a queue before anything read it sends the reply to the new owner;
 * a row already gone leaves the claim on the new node, and that row's delivered event settles it there.
 *
 * Real: the threads store, the queue, the reply wake and its event listener. Nothing faked but the constants.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-reply-follow'))

import { WALNUT_HOME } from '../../../src/constants.js'
import * as store from '../../../src/core/org/threads-store.js'
import { enqueueMessage, getQueue, resetCache } from '../../../src/core/session-message-queue.js'
import { repliesFollowMove } from '../../../src/core/org/thread-reply-follow.js'
import { _pendingWakes, startThreadReplies } from '../../../src/core/org/thread-reply.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'

const FROM = 'node-follow-old'
const TO = 'node-follow-new'
const OLD_SID = '53000000-0000-4000-8000-0000000000c3'
let replies: { stop: () => void } | null = null

beforeEach(async () => {
  replies?.stop()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  replies = startThreadReplies({ firstMs: 3_600_000 })
})

afterAll(async () => {
  replies?.stop()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** His reply claimed under `qm`, as the moved copy holds it on the new node, and another reply of that row left on the old node. */
async function movedReply(qm: string) {
  const at = new Date().toISOString()
  const claimed = { state: 'claimed' as const, at, queued: qm }
  const moved = await store.fileThreadMessage(TO, { text: 'Buy the trays at the local shop', via: 'follow-up', at, key: `k-moved-${qm}`, delivery: claimed })
  const other = await store.fileThreadMessage(FROM, { text: 'And the soil too', via: 'follow-up', at, key: `k-other-${qm}`, delivery: claimed })
  const left = (await store.readThreads(TO)).threads.find((t) => t.id === moved.thread.id)!
  return { moved, other, left }
}
const deliveryOn = async (node: string, id: string) => (await store.readThreads(node)).threads.flatMap((t) => t.messages).find((m) => m.id === id)?.delivery

describe('a reply whose thread moved', () => {
  it('its row already written to the old owner\'s CLI: the claim stands on the new node, nothing goes again, and the delivered event settles it', async () => {
    const qm = 'qm-reply-written-1'
    const { moved, other, left } = await movedReply(qm)
    await repliesFollowMove(FROM, TO, moved.thread.id, left)
    expect(await deliveryOn(TO, moved.message.id)).toMatchObject({ state: 'claimed', queued: qm })
    expect(await deliveryOn(FROM, other.message.id)).toMatchObject({ state: 'claimed', queued: qm })
    expect(_pendingWakes()).not.toContain(TO)
    expect(_pendingWakes()).not.toContain(FROM)
    // The old owner read it: the reply is delivered on the node that owns its thread now.
    await new Promise((r) => setTimeout(r, 50))
    bus.emit(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: OLD_SID, messageIds: [qm] }, ['session-runner'], { source: 'test' })
    await vi.waitFor(async () => expect((await deliveryOn(TO, moved.message.id))?.state).toBe('delivered'), { timeout: 5000, interval: 25 })
  })

  it('its row still waiting in the old owner\'s queue: taken out, and the reply goes to the new owner; the row\'s other replies go again on the old node', async () => {
    const qm = 'qm-reply-waiting-1'
    await enqueueMessage(OLD_SID, 'Buy the trays at the local shop', { id: qm, sentBy: 'person' })
    const { moved, other, left } = await movedReply(qm)
    await repliesFollowMove(FROM, TO, moved.thread.id, left)
    expect(await getQueue(OLD_SID)).toEqual([])
    expect(await deliveryOn(TO, moved.message.id)).toMatchObject({ state: 'pending', earlierRows: [qm] })
    expect(await deliveryOn(FROM, other.message.id)).toMatchObject({ state: 'pending', earlierRows: [qm] })
    expect(_pendingWakes()).toEqual(expect.arrayContaining([TO, FROM]))
  })
})
