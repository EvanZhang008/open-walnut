/**
 * A phone Follow up through the companion keeps its thread on every path the send takes there
 * (core/org/thread-follow-up-intent.ts): the relay frame names it, a held send keeps it on its bank
 * row, and the sweep's relay of that row names it too. A row an older build wrote has no thread and
 * replays as before; a value that is no thread id is ignored, never refused.
 *
 * Real: the send route, the bank, the sweep, the outcomes ledger. Mocked: the bridge (the host's
 * daemon and the leader behind it), as the other cloud send tests do.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-cloud-follow-up-thread', { CLOUD_MODE: true }))

const bridgeRequestMock = vi.fn()
class BridgeOfflineError extends Error {
  constructor(hostAlias: string) { super(`No live bridge for host: ${hostAlias}`) }
}
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeRequest: bridgeRequestMock,
  BridgeOfflineError,
  bridgeForHost: () => ({ connected: true }),
  bridgeHosts: () => [],
  bridgeAttachSession: async () => {},
  bridgeDetachSession: () => {},
  attachBridge: () => {},
  closeAllBridges: () => {},
  setMobileEventHandler: () => {},
}))

const SID = 'fu-thread-sid-a'
vi.mock('../../../src/core/session-projection.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../src/core/session-projection.js')>()
  return {
    ...mod,
    readSessionProjection: async () => ({
      version: 1 as const, exportedAt: new Date().toISOString(),
      sessions: [{
        id: SID, host: 'devbox', host_label: 'Garden box', process_status: 'running',
        started_at: new Date().toISOString(), last_active_at: new Date().toISOString(),
        message_count: 1, cwd: '/home/user/garden', model: 'opus',
      }],
    }),
  }
})

import express from 'express'
import request from 'supertest'
import { sessionStreamV1Router } from '../../../src/web/routes/session-stream-v1.js'
import { SEND_QUEUE_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { flushSendQueue, listBankedSends, readSendOutcome } from '../../../src/core/send-queue.js'

const THREAD = 'th-0a1b2c3d4e5f'

function createApp() {
  const app = express()
  app.use(express.json({ limit: '1mb' }))
  app.use('/api/v1', sessionStreamV1Router)
  return app
}
const post = (body: Record<string, unknown>) => request(createApp()).post(`/api/v1/sessions/${SID}/messages`).send(body)

/** Every session.message frame the companion sent, in order. */
const frames = (): Array<Record<string, unknown>> =>
  bridgeRequestMock.mock.calls.filter((c) => c[1] === 'session.message').map((c) => c[2] as Record<string, unknown>)

/** The leader behind the host takes every relay. */
function leaderTakes(): void {
  bridgeRequestMock.mockImplementation(async (_h: string, cmd: string, p: Record<string, unknown> = {}) => {
    if (cmd === 'session.message') return { ok: true, result: { messageId: p.messageId } }
    if (cmd === 'ping') return { ok: true }
    throw new Error('unexpected command: ' + cmd)
  })
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  bridgeRequestMock.mockReset()
})

afterEach(async () => {
  bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
  await flushSendQueue()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the relay frame names the thread', () => {
  it('a Follow up relayed at once carries its thread to the leader', async () => {
    leaderTakes()
    const res = await post({ text: 'and water the basil too', messageId: 'qm-mobile-fut000000001', threadId: THREAD })
    expect(res.status).toBe(202)
    expect(frames()).toEqual([expect.objectContaining({ sessionId: SID, messageId: 'qm-mobile-fut000000001', threadId: THREAD })])
  })

  it('a send with no thread, or a value that is no thread id, sends a frame with no thread field', async () => {
    leaderTakes()
    expect((await post({ text: 'plain words', messageId: 'qm-mobile-fut000000002' })).status).toBe(202)
    expect((await post({ text: 'odd thread', messageId: 'qm-mobile-fut000000003', threadId: 'not-a-thread' })).status).toBe(202)
    expect(frames().map((f) => 'threadId' in f)).toEqual([false, false])
  })
})

describe('a held Follow up keeps its thread until the sweep relays it', () => {
  it('the leader away: banked with its thread, and the sweep\'s relay names it', async () => {
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    const held = await post({ text: 'move the tomatoes', messageId: 'qm-mobile-fut000000010', threadId: THREAD })
    expect(held.status).toBe(202)
    expect(held.body.queued).toBe(true)
    const [row] = await listBankedSends()
    expect(row).toMatchObject({ messageId: 'qm-mobile-fut000000010', threadId: THREAD })
    leaderTakes()
    bridgeRequestMock.mockClear()
    await flushSendQueue()
    expect(frames()).toEqual([expect.objectContaining({ messageId: 'qm-mobile-fut000000010', threadId: THREAD })])
    expect((await readSendOutcome(SID, 'qm-mobile-fut000000010'))?.state).toBe('relayed')
    expect(await listBankedSends()).toEqual([])
  })

  it('a relay still out at the answer deadline is banked with its thread', async () => {
    let release!: (v: Record<string, unknown>) => void
    bridgeRequestMock.mockImplementation(async (_h: string, cmd: string) => {
      if (cmd === 'session.message') return new Promise((r) => { release = r })
      if (cmd === 'ping') return { ok: true }
      throw new Error('unexpected command: ' + cmd)
    })
    const res = await post({ text: 'slow link', messageId: 'qm-mobile-fut000000011', threadId: THREAD })
    expect(res.status).toBe(202)
    expect((await listBankedSends())[0]).toMatchObject({ threadId: THREAD })
    release({ ok: true, result: {} })
  }, 20_000)

  it('a row an older build wrote (no thread field) replays as before, words only', async () => {
    // The row exactly as the previous release writes it.
    await fs.mkdir(SEND_QUEUE_DIR, { recursive: true })
    const opId = `${String(Date.now()).padStart(15, '0')}-0000`
    await fs.writeFile(path.join(SEND_QUEUE_DIR, `${opId}.json`), JSON.stringify({
      opId, at: new Date().toISOString(), sessionId: SID, host: 'devbox', message: 'old row', messageId: 'qm-mobile-fut000000012', stopFence: null,
    }))
    leaderTakes()
    await flushSendQueue()
    expect(frames()).toHaveLength(1)
    expect(frames()[0]).toMatchObject({ messageId: 'qm-mobile-fut000000012', message: 'old row' })
    expect('threadId' in frames()[0]).toBe(false)
    expect(await listBankedSends()).toEqual([])
  })
})
