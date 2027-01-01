/**
 * A queued message a stop set aside says who stopped the session and why, in the chat's real queue
 * read, and the stored row keeps the one mark every version compares (stopped-queue-words.ts).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-stopped-queue-words') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { enqueueMessage, getQueue, resetCache } from '../../../src/core/session-message-queue.js'
import { parkMessages } from '../../../src/core/session-queue-park.js'
import { createSessionRecord, updateSessionRecord, getSessionByClaudeId, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { STOP_PARKED_REASON } from '../../../src/core/relay-fates.js'
import { endStamp, PERSON_BY_TEAM, type EndCause } from '../../../src/core/sessions/end-cause.js'
import { getSessionQueuePayload } from '../../../src/core/sessions/session-extras.js'
import { deliveryWaitOf } from '../../../src/core/sessions/send-now.js'
import { registerSessionChatRpc } from '../../../src/web/routes/session-chat.js'
import { _getRpcMethodForTesting } from '../../../src/web/ws/handler.js'

const SID = 'eeeeeeee-2222-4333-8444-777777777777'

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetSessionTrackerForTesting()
  await createSessionRecord(SID, 't-words', 'Acme', '/tmp', { initialProcessStatus: 'idle' })
})

afterEach(async () => {
  resetCache()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** Queue a message, set it aside as a stop does, and write the end a stop by `cause` writes. */
async function stopBy(cause: EndCause): Promise<string> {
  const row = await enqueueMessage(SID, 'words behind a stop')
  const stopRequest = { id: 'st-1', requestedAt: new Date(Date.now() - 1000).toISOString(), state: 'confirmed' as const, by: cause.by, why: cause.why }
  await parkMessages([row], STOP_PARKED_REASON)
  const record = (await getSessionByClaudeId(SID))!
  await updateSessionRecord(SID, { process_status: 'stopped', stopRequest, ...endStamp(record, cause) } as never)
  return row.id
}

/** What each reader of the queue is told: the web chat, the phone's route, and an agent's send. */
async function said(id: string): Promise<string[]> {
  registerSessionChatRpc()
  const web = await _getRpcMethodForTesting('session:get-queue')!({ sessionId: SID }, undefined as never) as { messages: Array<{ id: string; parkedReason?: string }> }
  const phone = await getSessionQueuePayload(SID) as { messages: Array<{ id: string; parkedReason?: string }> }
  const agent = await deliveryWaitOf(id) as { reason?: string }
  return [web.messages.find((m) => m.id === id)?.parkedReason ?? '', phone.messages.find((m) => m.id === id)?.parkedReason ?? '', agent.reason ?? '']
}

describe('a message a stop set aside', () => {
  it.each<[EndCause, string]>([
    [{ by: 'human', why: 'asked' }, STOP_PARKED_REASON],
    [{ by: PERSON_BY_TEAM, why: 'team_stopped' }, STOP_PARKED_REASON],
    [{ by: 'walnut', why: 'task_completed' }, 'Session stopped by Walnut because its task was completed; retry explicitly to send'],
    [{ by: 'walnut', why: 'unknown' }, 'Session stopped by Walnut; retry explicitly to send'],
    [{ by: 'task:t-gone', why: 'asked' }, 'Session stopped by another task; retry explicitly to send'],
    [{ by: 'unknown', why: 'asked' }, 'Session stopped; retry explicitly to send'],
    [{ by: 'agent', why: 'asked' }, 'Session stopped by an agent; retry explicitly to send'],
  ])('%o', async (cause, words) => {
    const id = await stopBy(cause)
    expect(await said(id)).toEqual([words, words, words])
    expect((await getQueue(SID)).find((m) => m.id === id)?.parkedReason).toBe(STOP_PARKED_REASON)
  })

  it('names nobody once the record no longer says who', async () => {
    const id = await stopBy({ by: 'walnut', why: 'task_completed' })
    await updateSessionRecord(SID, { process_status: 'idle', endCause: undefined, status_reason: 'turn_completed', status_changed_by: 'runner' } as never)
    expect(new Set(await said(id))).toEqual(new Set(['Session stopped; retry explicitly to send']))
  })
})
