/**
 * The leader's side of the companion's relay (providers/daemon-connection.ts handleMessageRequest):
 * a Follow up typed in one box of a thread card (threads_box_input) arrives with its box (threadRe,
 * threadReAt: core/org/box-ref.ts) beside its thread, and the leader files it with that box
 * (hints/hint-send.ts threadBox), so it never reads more than that box. A frame with no thread carries
 * no box; a box id that is none is dropped. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-relay-box'))

const getSessionMock = vi.fn()
const updateSessionMock = vi.fn(async (..._args: unknown[]) => ({}))
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: getSessionMock,
  updateSessionRecord: updateSessionMock,
  updateSessionRecordConditionally: updateSessionMock,
}))
vi.mock('../../src/core/org/follow-up-answer.js', () => ({ answerFollowUp: async () => null, picturesLeftDecision: async () => null }))
const hinted = vi.hoisted(() => ({ opts: [] as Array<Record<string, unknown>> }))
vi.mock('../../src/core/hints/hint-send.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/hints/hint-send.js')>()),
  prepareHintedSend: async (_sid: string, _rec: unknown, message: string, opts: Record<string, unknown>) => {
    hinted.opts.push(opts)
    return { changed: false, enqueueText: message, displayText: message, commit: async () => {} }
  },
}))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { loadQueue, resetCache } from '../../src/core/session-message-queue.js'
import { WALNUT_HOME } from '../../src/constants.js'

const SID = 'relay-box-sid-1'

async function relay(messageId: string, extra: Record<string, unknown>): Promise<Record<string, unknown>> {
  const conn = new DaemonConnection('__local__', null)
  const sent: Array<Record<string, unknown>> = []
  ;(conn as unknown as { send: (cmd: string, params: Record<string, unknown>) => Promise<unknown> }).send = async (_cmd, params) => { sent.push(params); return { ok: true } }
  await (conn as unknown as { handleMessageRequest: (e: Record<string, unknown>) => Promise<void> })
    .handleMessageRequest({ ev: 'message-request', relayId: 4, sessionId: SID, message: 'How deep should the holes be?', messageId, person: true, ...extra })
  return sent[0] ?? {}
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  await loadQueue()
  resetCache()
  getSessionMock.mockReset().mockResolvedValue({ taskId: 'task-garden', host: null })
  hinted.opts = []
})
afterEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('a relayed Follow up from one box of a card', () => {
  it('the leader files it with the box the frame names', async () => {
    const r = await relay('qm-mobile-garden01', { threadId: 'th-0a1b2c3d4e5f', threadRe: 'tm-0a1b2c3d4e5f', threadReAt: '2026-12-07T09:01:00.000Z' })
    expect(r).toMatchObject({ result: { messageId: 'qm-mobile-garden01' } })
    expect(hinted.opts[0]).toMatchObject({ threadId: 'th-0a1b2c3d4e5f', threadBox: { re: 'tm-0a1b2c3d4e5f', at: '2026-12-07T09:01:00.000Z' } })
  })
  it('a node box with no time, a frame with no thread, a box id that is none', async () => {
    await relay('qm-mobile-garden02', { threadId: 'th-0a1b2c3d4e5f', threadRe: 'description' })
    await relay('qm-mobile-garden03', { threadRe: 'tm-0a1b2c3d4e5f' })
    await relay('qm-mobile-garden04', { threadId: 'th-0a1b2c3d4e5f', threadRe: 'th-0a1b2c3d4e5f' })
    expect(hinted.opts.map((o) => o.threadBox ?? null)).toEqual([{ re: 'description' }, null, null])
  })
})
