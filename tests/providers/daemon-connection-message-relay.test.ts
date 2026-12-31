/**
 * DaemonConnection message-request relay handler — the primary-side half of
 * the durable cloud send (2026-08-13 phone-send data-loss family).
 *
 * Covers: durable enqueue with the phone's stable qm-mobile id, taskId
 * passthrough from the session record, not_found errorKind, bad payload
 * refusal, and the post-delivery replay ledger (a phone retry arriving AFTER
 * the original was delivered+drained must be acked as success WITHOUT
 * re-enqueueing a duplicate turn).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-msg-relay'))

const getSessionMock = vi.fn()
// updateSessionRecordConditionally is here because the relay runs the message-hint
// pipeline (core/hints/hint-send.ts) and records what the send told after the
// enqueue: the phone's sends carry the same hints the console's do.
const updateSessionMock = vi.fn(async (..._args: unknown[]) => ({}))
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: getSessionMock,
  updateSessionRecord: updateSessionMock,
  updateSessionRecordConditionally: updateSessionMock,
}))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { getQueue, loadQueue, resetCache } from '../../src/core/session-message-queue.js'
import { WALNUT_HOME } from '../../src/constants.js'

const SID = 'relay-handler-sid-1'

interface SentFrame { cmd: string; params: Record<string, unknown> }

function makeConn(): { conn: DaemonConnection; sent: SentFrame[] } {
  const conn = new DaemonConnection('__local__', null)
  const sent: SentFrame[] = []
  // Stub the wire: capture message-result frames instead of needing a socket.
  ;(conn as unknown as { send: (cmd: string, params: Record<string, unknown>) => Promise<unknown> }).send =
    async (cmd: string, params: Record<string, unknown>) => { sent.push({ cmd, params }); return { ok: true } }
  return { conn, sent }
}

async function fire(conn: DaemonConnection, event: Record<string, unknown>): Promise<void> {
  await (conn as unknown as { handleMessageRequest: (e: Record<string, unknown>) => Promise<void> })
    .handleMessageRequest(event)
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  await loadQueue()
  resetCache()
  getSessionMock.mockReset()
  updateSessionMock.mockClear()
})

afterEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('handleMessageRequest', () => {
  it('whose words: marked or typed are his, a framed or a labelled one is an agent\'s (core/sessions/relayed-asker.ts)', async () => {
    vi.stubEnv('WALNUT_TEST_RUN_MARK', '1')
    try {
      getSessionMock.mockResolvedValue({ taskId: 'task-9', host: null })
      const framed = '<walnut-message kind="peer-note" from="Walnut (garden script)" note="n">\nwater the beds\n</walnut-message>'
      const cases: Array<[string, Record<string, unknown>, 'person' | 'agent', string]> = [
        ['marked', { message: 'hello', person: true }, 'person', 'mobile'],
        // An older companion marks nobody and frames nobody: its words stay his.
        ['older', { message: 'hello' }, 'person', 'mobile'],
        ['script', { message: framed }, 'agent', 'api-agent'],
        ['check', { message: framed, standIn: { testRun: 'garden-check' } }, 'agent', 'test-run'],
        ['browser', { message: 'hello', person: true, standIn: { testRun: 'garden-check' } }, 'agent', 'test-run'],
      ]
      for (const [id, frame, sentBy, source] of cases) {
        const { conn } = makeConn()
        await fire(conn, { ev: 'message-request', relayId: 1, sessionId: SID, messageId: `qm-mobile-${id}`, ...frame })
        const row = (await getQueue(SID)).find((m) => m.id === `qm-mobile-${id}`)
        expect([id, row?.sentBy, row?.standIn ?? row?.sentAs?.source ?? 'mobile']).toEqual([id, sentBy, source])
      }
    } finally { vi.unstubAllEnvs() }
  })

  it('enqueues durably with the phone id and answers message-result success', async () => {
    getSessionMock.mockResolvedValue({ taskId: 'task-9', host: null })
    const { conn, sent } = makeConn()
    const mid = `qm-mobile-relay-${Date.now()}`
    await fire(conn, { ev: 'message-request', relayId: 7, sessionId: SID, message: 'hello', messageId: mid })

    expect(sent).toHaveLength(1)
    expect(sent[0].cmd).toBe('message-result')
    expect(sent[0].params.relayId).toBe(7)
    expect((sent[0].params.result as Record<string, unknown>).messageId).toBe(mid)

    const queue = await getQueue(SID)
    expect(queue).toHaveLength(1)
    expect(queue[0].id).toBe(mid)
    // The human's words lead; the rich-output hint is appended after them
    // (rich is the default, and this record was never told anything yet).
    const { RICH_OUTPUT_MODE_ON_INSTRUCTION } = await import('../../src/core/sessions/output-mode.js')
    const { renderHintBlock } = await import('../../src/core/hints/hint-format.js')
    expect(queue[0].message.startsWith('hello')).toBe(true)
    expect(queue[0].message).toContain(renderHintBlock('rich-output', RICH_OUTPUT_MODE_ON_INSTRUCTION))
    expect(queue[0].status).toBe('pending')
    expect(updateSessionMock).toHaveBeenCalledWith(SID, expect.objectContaining({
      output_mode_injected: 'rich',
      hintState: expect.objectContaining({ sends: 1, told: { 'rich-output': expect.objectContaining({ hash: 'rich' }) } }),
    }), expect.any(Function), expect.anything())
  })

  it('a markdown-mode session relays the phone text byte-identical', async () => {
    getSessionMock.mockResolvedValue({
      taskId: 'task-9', host: null, output_mode: 'markdown', output_mode_injected: 'markdown',
    })
    const { conn } = makeConn()
    const mid = `qm-mobile-md-${Date.now()}`
    await fire(conn, { ev: 'message-request', relayId: 8, sessionId: SID, message: 'plain', messageId: mid })
    const queue = await getQueue(SID)
    expect(queue[0].message).toBe('plain')
    // The send is counted (every_n_turns); told stays what output_mode_injected seeded.
    expect(updateSessionMock).toHaveBeenCalledWith(SID, {
      hintState: expect.objectContaining({ sends: 1, told: { 'rich-output': expect.objectContaining({ hash: 'markdown' }) } }),
    }, expect.any(Function), expect.anything())
  })

  it('the app the companion read rides the frame: the person\'s line names it, before voice mode\'s block', async () => {
    getSessionMock.mockResolvedValue({ taskId: 'task-9', host: null, output_mode: 'markdown', output_mode_injected: 'markdown' })
    const { conn } = makeConn()
    const { applyVoiceReply, voiceReplyBlock } = await import('../../src/core/sessions/voice-reply.js')
    const { sentFromOfText } = await import('../../src/core/sessions/sent-from.js')
    await fire(conn, { ev: 'message-request', relayId: 9, sessionId: SID, message: applyVoiceReply('what broke?'), messageId: 'qm-mobile-from-1', person: true, sentFrom: 'iphone' })
    await fire(conn, { ev: 'message-request', relayId: 10, sessionId: SID, message: 'no app named', messageId: 'qm-mobile-from-2', person: true })
    await fire(conn, { ev: 'message-request', relayId: 11, sessionId: SID, message: 'a bad name', messageId: 'qm-mobile-from-3', person: true, sentFrom: 'android.yelled' })
    await fire(conn, { ev: 'message-request', relayId: 12, sessionId: SID, message: 'not his', messageId: 'qm-mobile-from-4', sentFrom: 'iphone' })
    const rows = await getQueue(SID)
    const of = (id: string) => rows.find((r) => r.id === id)!.message
    expect(sentFromOfText(of('qm-mobile-from-1'))).toEqual({ client: 'iphone', input: 'voice' })
    expect(of('qm-mobile-from-1').endsWith(voiceReplyBlock())).toBe(true)
    expect(of('qm-mobile-from-1').startsWith('what broke?')).toBe(true)
    for (const id of ['qm-mobile-from-2', 'qm-mobile-from-3', 'qm-mobile-from-4']) expect(sentFromOfText(of(id))).toBeUndefined()
  })

  it('the recordings a person\'s message was dictated in ride the frame onto its row; an agent\'s name none', async () => {
    getSessionMock.mockResolvedValue({ taskId: 'task-9', host: null, output_mode: 'markdown', output_mode_injected: 'markdown' })
    const { conn } = makeConn()
    await fire(conn, { ev: 'message-request', relayId: 21, sessionId: SID, message: 'rake the bed', messageId: 'qm-mobile-dict-1', person: true, dictationIds: ['take-1', 7, 'take-2'] })
    await fire(conn, { ev: 'message-request', relayId: 22, sessionId: SID, message: 'not his', messageId: 'qm-mobile-dict-2', dictationIds: ['take-3'] })
    const rows = await getQueue(SID)
    expect(rows.find((r) => r.id === 'qm-mobile-dict-1')!.dictation).toEqual({ ids: ['take-1', 'take-2'] })
    expect(rows.find((r) => r.id === 'qm-mobile-dict-2')!.dictation).toBeUndefined()
  })

  it('a message of his that waited on the companion keeps when he sent it; a program\'s does not', async () => {
    getSessionMock.mockResolvedValue({ taskId: 'task-9', host: null, output_mode: 'markdown', output_mode_injected: 'markdown' })
    const { conn } = makeConn()
    const { bus, EventNames } = await import('../../src/core/event-bus.js')
    const sends: Array<{ message: string; sentAt?: number }> = []
    bus.subscribe('relay-sent-at', (e) => { if (e.name === EventNames.SESSION_SEND) sends.push(e.data as never) }, { global: true })
    try {
      const sentAt = Date.now() - 30 * 60_000
      await fire(conn, { ev: 'message-request', relayId: 21, sessionId: SID, message: 'waited', messageId: 'qm-mobile-late-1', person: true, sentAt })
      await fire(conn, { ev: 'message-request', relayId: 22, sessionId: SID, message: 'sent now', messageId: 'qm-mobile-late-2', person: true })
      await fire(conn, { ev: 'message-request', relayId: 23, sessionId: SID, message: 'not his', messageId: 'qm-mobile-late-3', sentAt })
      expect(sends).toHaveLength(3)
      expect(sends.map((e) => [e.message.split('\n')[0], e.sentAt])).toEqual([['waited', sentAt], ['sent now', undefined], ['not his', undefined]])
    } finally { bus.unsubscribe('relay-sent-at') }
  })

  it('a replay AFTER delivery+drain is acked WITHOUT re-enqueueing (ledger)', async () => {
    getSessionMock.mockResolvedValue({ taskId: 'task-9', host: null })
    const { conn, sent } = makeConn()
    const mid = `qm-mobile-ledger-${Date.now()}`
    await fire(conn, { ev: 'message-request', relayId: 1, sessionId: SID, message: 'once', messageId: mid })
    expect((await getQueue(SID)).length).toBe(1)

    // Simulate delivery: the runner drains the row from the store.
    const { markProcessing, removeProcessed } = await import('../../src/core/session-message-queue.js')
    await markProcessing(SID)
    await removeProcessed(SID, [mid])
    expect((await getQueue(SID)).length).toBe(0)

    // The phone's late retry (its 202 was lost) replays the SAME id.
    await fire(conn, { ev: 'message-request', relayId: 2, sessionId: SID, message: 'once', messageId: mid })
    expect(sent).toHaveLength(2)
    expect((sent[1].params.result as Record<string, unknown>).messageId).toBe(mid)
    // …and the queue must stay EMPTY — no duplicate turn.
    expect((await getQueue(SID)).length).toBe(0)
  })

  it.each(['pending', 'confirmed'])('does not acknowledge an old ledger replay after a %s stop', async (state) => {
    getSessionMock.mockResolvedValue({ taskId: 'task-9' })
    const { conn, sent } = makeConn()
    const mid = `qm-mobile-stopped-ledger-${state}`
    await fire(conn, { relayId: 1, sessionId: SID, message: 'cancelled', messageId: mid })
    const { parkMessages } = await import('../../src/core/session-message-queue.js')
    await parkMessages(await getQueue(SID), 'Stopped by user', true)
    getSessionMock.mockResolvedValue({ taskId: 'task-9', stopRequest: { id: 'latest-stop', state } })
    await fire(conn, { relayId: 2, sessionId: SID, message: 'cancelled', messageId: mid, stopFence: null })
    expect(sent[1].params).toMatchObject({ errorKind: 'session_stopped' })
    expect(sent[1].params.result).toBeUndefined()
    expect(await getQueue(SID)).toEqual([expect.objectContaining({ id: mid, status: 'parked' })])
  })

  it.each([undefined, null, 'older-stop'])('refuses an old relayed fence %s after a confirmed stop', async (stopFence) => {
    getSessionMock.mockResolvedValue({ taskId: 'task-9', stopRequest: { id: 'latest-stop', state: 'confirmed' } })
    const { conn, sent } = makeConn()
    await fire(conn, { relayId: 20, sessionId: SID, message: 'old', messageId: `qm-old-${String(stopFence)}`, stopFence })
    expect(sent[0].params.errorKind).toBe('session_stopped')
    expect(await getQueue(SID)).toEqual([])
    expect(updateSessionMock).not.toHaveBeenCalled()
  })

  it('accepts new input under the confirmed fence without clearing the stop', async () => {
    const stopRequest = { id: 'latest-stop', state: 'confirmed' }
    getSessionMock.mockResolvedValue({ taskId: 'task-9', stopRequest })
    const { conn, sent } = makeConn()
    await fire(conn, { relayId: 21, sessionId: SID, message: 'new', messageId: 'qm-after-stop', stopFence: stopRequest.id })
    expect(sent[0].params.result).toEqual({ messageId: 'qm-after-stop' })
    expect((await getQueue(SID))[0].stopFence).toBe(stopRequest.id)
    expect(updateSessionMock.mock.calls.every((call) => !('stopRequest' in (call[1] as object)))).toBe(true)
  })

  it('retains the captured fence when a stop arrives during enqueue', async () => {
    getSessionMock.mockResolvedValue({ taskId: 'task-9', stopRequest: { id: 'stop-after-capture', state: 'confirmed' } })
    const { conn, sent } = makeConn()
    await fire(conn, { relayId: 25, sessionId: SID, message: 'was in flight', messageId: 'qm-in-flight-stop', stopFence: null })
    expect(sent[0].params.errorKind).toBe('session_stopped')
    expect(await getQueue(SID)).toEqual([])
  })

  it('pending stop refuses a matching fence as well', async () => {
    getSessionMock.mockResolvedValue({ stopRequest: { id: 'latest-stop', state: 'pending' } })
    const { conn, sent } = makeConn()
    await fire(conn, { relayId: 22, sessionId: SID, message: 'wait', messageId: 'qm-pending-stop', stopFence: 'latest-stop' })
    expect(sent[0].params.errorKind).toBe('session_stopped')
    expect(await getQueue(SID)).toEqual([])
  })

  // A switch's or a move's own stop (switch-stop.ts) says nothing about his words: kept and asked again while
  // it waits, taken once it is over, whichever stop the phone knew of.
  it('a stop that makes room for another session refuses nothing for good', async () => {
    const stop = { id: 'move-stop', why: 'session_replaced', over: ['older-stop'] }
    getSessionMock.mockResolvedValue({ taskId: 'task-9', stopRequest: { ...stop, state: 'pending' } })
    const { conn, sent } = makeConn()
    const words = { sessionId: SID, message: 'on its way', messageId: 'qm-under-move', stopFence: 'older-stop' }
    await fire(conn, { relayId: 26, ...words })
    expect(sent[0].params.errorKind).toBe('not_stored')
    getSessionMock.mockResolvedValue({ taskId: 'task-9', stopRequest: { ...stop, state: 'confirmed' } })
    await fire(conn, { relayId: 27, ...words })
    expect(sent[1].params.result).toEqual({ messageId: 'qm-under-move' })
    expect(await getQueue(SID)).toHaveLength(1)
    // From before a person's stop the move came after: refused, as ever.
    await fire(conn, { relayId: 28, ...words, messageId: 'qm-before-his-stop', stopFence: 'much-older-stop' })
    expect(sent[2].params.errorKind).toBe('session_stopped')
  })

  it('unknown session answers errorKind not_found', async () => {
    getSessionMock.mockResolvedValue(null)
    const { conn, sent } = makeConn()
    await fire(conn, { ev: 'message-request', relayId: 3, sessionId: 'ghost-sid', message: 'x', messageId: 'qm-mobile-nf1' })
    expect(sent[0].params.errorKind).toBe('not_found')
    expect((await getQueue('ghost-sid')).length).toBe(0)
  })

  it('a malformed payload is refused as bad_request (no enqueue)', async () => {
    const { conn, sent } = makeConn()
    await fire(conn, { ev: 'message-request', relayId: 4, sessionId: SID, message: '', messageId: 'qm-mobile-bad' })
    expect(sent[0].params.errorKind).toBe('bad_request')
    await fire(conn, { ev: 'message-request', relayId: 5, sessionId: SID, message: 'x' }) // no messageId
    expect(sent[1].params.errorKind).toBe('bad_request')
    expect(getSessionMock).not.toHaveBeenCalled()
  })
})
