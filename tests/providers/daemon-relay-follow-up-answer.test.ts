/**
 * The relay's reply when his words answered a decision (providers/daemon-connection.ts
 * answerRelayedFollowUp), for the outcomes a real server rarely shows: a letter delivery still pending
 * at the answer's wait, or failed, answers `not_stored`, so the companion holds the send and asks again
 * with the same id, and his plain words are never queued; the answer delivered is a success under the
 * relay's id. The letter store's own repeats (the same clientId waits on the attempt in flight, or
 * delivers a pending or failed turn once) are tests/core/human-inbox-reply-delivery.test.ts; the
 * resend after a crash on a real server is tests/e2e/follow-up-answers-decision.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-relay-follow-up-answer'))

const getSessionMock = vi.fn()
const updateSessionMock = vi.fn(async (..._args: unknown[]) => ({}))
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: getSessionMock,
  updateSessionRecord: updateSessionMock,
  updateSessionRecordConditionally: updateSessionMock,
}))
const answer = vi.hoisted(() => ({ next: [] as unknown[], calls: [] as Array<Record<string, unknown>> }))
vi.mock('../../src/core/org/follow-up-answer.js', () => ({
  answerFollowUp: async (input: Record<string, unknown>) => { answer.calls.push(input); return answer.next.shift() ?? null },
  // No pictures in these sends: nothing for the node to be told.
  picturesLeftDecision: async () => null,
}))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { getQueue, loadQueue, resetCache } from '../../src/core/session-message-queue.js'
import { WALNUT_HOME } from '../../src/constants.js'

const SID = 'relay-answer-sid-1'

async function relay(messageId: string, more: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const conn = new DaemonConnection('__local__', null)
  const sent: Array<Record<string, unknown>> = []
  ;(conn as unknown as { send: (cmd: string, params: Record<string, unknown>) => Promise<unknown> }).send = async (_cmd, params) => { sent.push(params); return { ok: true } }
  await (conn as unknown as { handleMessageRequest: (e: Record<string, unknown>) => Promise<void> })
    .handleMessageRequest({ ev: 'message-request', relayId: 3, sessionId: SID, message: 'Release it', messageId, threadId: 'th-0a1b2c3d4e5f', person: true, ...more })
  return sent[0] ?? {}
}
const letter = (status: string, reason?: string) => ({ kind: 'letter', letterId: 'lt-orchard', threadId: 'th-0a1b2c3d4e5f', delivery: { status, ...(reason ? { reason } : {}) } })

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  await loadQueue()
  resetCache()
  getSessionMock.mockReset().mockResolvedValue({ taskId: 'task-orchard', host: null })
  answer.next = []
  answer.calls = []
})

afterEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the relay\'s reply when his words answered a decision', () => {
  it('a letter delivery still pending: not_stored, his words not queued; asked again with the same id once it went: success', async () => {
    answer.next = [letter('pending'), letter('queued')]
    const first = await relay('qm-mobile-orchard01')
    expect(first).toMatchObject({ errorKind: 'not_stored' })
    expect(await getQueue(SID), 'his plain words are never queued for an answer').toEqual([])
    const again = await relay('qm-mobile-orchard01')
    expect(again).toMatchObject({ result: { messageId: 'qm-mobile-orchard01' } })
    // Each judgment names the relay's own id and fate, so the answer's row is this send.
    expect(answer.calls.map((c) => c.relayed)).toEqual([
      { messageId: 'qm-mobile-orchard01', sessionId: SID, stopFence: null }, { messageId: 'qm-mobile-orchard01', sessionId: SID, stopFence: null },
    ])
    expect(answer.calls.every((c) => c.clientId === 'qm-mobile-orchard01')).toBe(true)
  })

  it('says how far the card went as he began them, where they name no question and stand in no box', async () => {
    answer.next = [letter('queued'), letter('queued')]
    const drewTo = '2026-05-01T10:10:00.000Z'
    await relay('qm-mobile-orchard07', { threadDrewTo: drewTo })
    await relay('qm-mobile-orchard08', { threadDrewTo: drewTo, threadAsk: 'ask-orchard' })
    expect(answer.calls.map((c) => c.drewTo)).toEqual([drewTo, undefined])
  })

  it('an answer that waited on the companion keeps when he sent it, to the row its delivery makes', async () => {
    answer.next = [letter('queued')]
    const sentAt = Date.now() - 30 * 60_000
    await relay('qm-mobile-orchard06', { sentAt })
    expect(answer.calls[0].relayed).toEqual({ messageId: 'qm-mobile-orchard06', sessionId: SID, stopFence: null, sentAt })
    const { relayedRowOpts } = await import('../../src/core/sessions/relayed-row.js')
    expect(relayedRowOpts(answer.calls[0].relayed as never, SID)).toMatchObject({ sentAt })
  })

  it('a letter delivery that failed: not_stored with its reason, nothing queued', async () => {
    answer.next = [letter('failed', 'timeout')]
    const r = await relay('qm-mobile-orchard02')
    expect(r).toMatchObject({ errorKind: 'not_stored' })
    expect(String(r.error)).toContain('timeout')
    expect(await getQueue(SID)).toEqual([])
  })

  it('a Board choice answered, or a letter skipped (no origin session): success under the relay\'s id, nothing of his words queued', async () => {
    answer.next = [{ kind: 'choice', board: 'task-orchard', choiceId: 'fence', threadId: 'th-0a1b2c3d4e5f', option: 'white' }, letter('skipped', 'no_origin_session')]
    expect(await relay('qm-mobile-orchard03')).toMatchObject({ result: { messageId: 'qm-mobile-orchard03' } })
    expect(await relay('qm-mobile-orchard04')).toMatchObject({ result: { messageId: 'qm-mobile-orchard04' } })
    expect(await getQueue(SID)).toEqual([])
  })

  it('a frame that comes again after its row was stored files the words he edited it to, as the first one did', async () => {
    const { settleAbsentMessage } = await import('../../src/core/session-message-queue.js')
    await settleAbsentMessage(SID, 'qm-mobile-orchard07', { text: 'Hold it' })
    const filed: unknown[] = []
    vi.spyOn(DaemonConnection.prototype as unknown as { relayedFromHoldBox: (t: unknown, sent: { text: string }) => Promise<void> }, 'relayedFromHoldBox').mockImplementation(async (_t, sent) => { filed.push(sent.text) })
    for (let i = 0; i < 2; i++) await relay('qm-mobile-orchard07', { threadId: undefined, threadAsk: 'ask-1' })
    expect(filed).toEqual(['Hold it', 'Hold it'])
    expect((await getQueue(SID))[0].message).toContain('Hold it')
  })

  it('no answer: his words are queued as before', async () => {
    expect(await relay('qm-mobile-orchard05')).toMatchObject({ result: { messageId: 'qm-mobile-orchard05' } })
    expect((await getQueue(SID)).map((m) => m.id)).toEqual(['qm-mobile-orchard05'])
  })
})
