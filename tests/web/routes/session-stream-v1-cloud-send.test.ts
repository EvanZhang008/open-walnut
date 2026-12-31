/**
 * cloudSend (POST /api/v1/sessions/:id/messages on a REPLICA) — the durable
 * relay path that keeps a message sent from a phone from being lost.
 *
 * Contract under test:
 *   1. Default path: ONE `session.message` bridge RPC carrying the stable
 *      messageId — no marker write, no direct `send`, no bridgeResume (the
 *      primary's durable queue owns delivery).
 *   2. Client-supplied messageId (phone retry) rides through unchanged.
 *   3. errorKind not_found → 404; other relay errors → 503 retryable
 *      bridge_offline (NO silent fallback that could double-deliver).
 *   4. Fallback to the direct sequence ONLY when the primary provably never
 *      saw the message (old daemon / primary not connected) — and the direct
 *      sequence is loss-safe: delivery FIRST, marker AFTER (ghost-bubble fix).
 *   5. Bridge down → 503 bridge_offline.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-cloud-send', { CLOUD_MODE: true }))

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

const SID = 'cloud-send-sid-1'
/** One session per case of a held send: what the case before still writes of its relay holds only its own session. */
const HELD_SIDS = [0, 1, 2, 3].map((n) => `cloud-send-held-sid-${n}`)
let stopRequest: { id: string; state: string } | undefined
/** Whether the primary's list names the session (it leaves out one whose move began). */
let listed = true
vi.mock('../../../src/core/session-projection.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../src/core/session-projection.js')>()
  return {
    ...mod,
    readSessionProjection: async () => ({
      version: 1 as const,
      exportedAt: new Date().toISOString(),
      sessions: !listed ? [] : [SID, ...HELD_SIDS].map((id) => ({
        id, host: 'devbox', process_status: 'running',
        started_at: new Date().toISOString(), last_active_at: new Date().toISOString(),
        message_count: 1, cwd: '/home/user/repo', model: 'opus', stopRequest,
      })),
    }),
  }
})

import express from 'express'
import request from 'supertest'
import { lineUuidFor } from '../../../src/providers/batch-uuid.js'
import { sessionStreamV1Router } from '../../../src/web/routes/session-stream-v1.js'
import { WALNUT_HOME } from '../../../src/constants.js'

function createApp() {
  const app = express()
  app.use(express.json({ limit: '80mb' }))
  app.use('/api/v1', sessionStreamV1Router)
  return app
}

// A held send from the test before may still be writing into the queue dir:
// retry the removal (ENOTEMPTY) instead of failing the next test's setup.
const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 } as const

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, RM)
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  bridgeRequestMock.mockReset()
  stopRequest = undefined
  listed = true
})

afterEach(async () => {
  await fs.rm(WALNUT_HOME, RM).catch(() => {})
})

/** The bridge commands the route sent, in order. Without the host liveness
 *  probe (`ping`): it only starts when a relay is still unanswered after 3 s,
 *  which a loaded machine can reach, and it delivers nothing. */
function callsByCmd(): string[] {
  return bridgeRequestMock.mock.calls.map((c) => c[1] as string).filter((cmd) => cmd !== 'ping')
}

describe('durable relay path', () => {
  it('sends ONE session.message RPC and never touches marker/send/resume', async () => {
    bridgeRequestMock.mockImplementation(async (_host: string, cmd: string) => {
      if (cmd === 'session.message') return { ok: true, result: { messageId: 'qm-mobile-abc' } }
      throw new Error('unexpected command: ' + cmd)
    })
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'hello from phone' })
    expect(res.status).toBe(202)
    expect(res.body.messageId).toMatch(/^qm-mobile-/)
    expect(callsByCmd()).toEqual(['session.message'])
    const [host, , params, timeout] = bridgeRequestMock.mock.calls[0]
    expect(host).toBe('devbox')
    expect((params as Record<string, unknown>).sessionId).toBe(SID)
    expect((params as Record<string, unknown>).message).toBe('hello from phone')
    expect((params as Record<string, unknown>).messageId).toBe(res.body.messageId)
    expect(timeout).toBe(50_000)
  })

  it('keeps the first fence for a retried id and gives only new input the new fence', async () => {
    // The first relay's answer is lost (it may have reached the primary), so
    // the retry relays again, and must carry the fence the first attempt had.
    bridgeRequestMock.mockRejectedValueOnce(new Error('socket hang up'))
    bridgeRequestMock.mockResolvedValue({ ok: true })
    const app = createApp()
    expect((await request(app).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'old', messageId: 'qm-before-stop' })).status).toBe(503)
    stopRequest = { id: 'stop-1', state: 'confirmed' }
    expect((await request(app).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'old', messageId: 'qm-before-stop' })).status).toBe(202)
    expect((await request(app).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'new', messageId: 'qm-after-stop' })).status).toBe(202)
    const sends = bridgeRequestMock.mock.calls.filter((call) => call[1] === 'session.message')
    expect(sends.map((call) => call[2].stopFence)).toEqual([null, null, 'stop-1'])
    // A retry of an id whose relay answered ok is answered from the ledger: never relayed again.
    expect((await request(app).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'new', messageId: 'qm-after-stop' })).status).toBe(202)
    expect(bridgeRequestMock.mock.calls.filter((call) => call[1] === 'session.message')).toHaveLength(3)
  })

  it('concurrent callers bind the same message id only once', async () => {
    const { bindSessionSendFence } = await import('../../../src/core/send-queue.js')
    const values = await Promise.all(Array.from({ length: 12 }, (_, index) => bindSessionSendFence(SID, 'qm-racing-fences', `stop-${index}`)))
    expect(new Set(values).size).toBe(1)
    expect(await bindSessionSendFence(SID, 'qm-racing-fences', 'newest-stop')).toBe(values[0])
  })

  it('banks the original fence and does not refresh it while draining', async () => {
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    expect((await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'old', messageId: 'qm-banked-stop' })).status).toBe(202)
    stopRequest = { id: 'stop-2', state: 'confirmed' }
    bridgeRequestMock.mockResolvedValue({ ok: false, errorKind: 'session_stopped', error: 'Message predates the latest stop' })
    const { flushSendQueue, queuedSessionSendCount } = await import('../../../src/core/send-queue.js')
    expect(await flushSendQueue()).toBe(1)
    expect(bridgeRequestMock.mock.calls.at(-1)?.[2].stopFence).toBeNull()
    expect(await queuedSessionSendCount()).toBe(0)
  })

  it('does not relay or bank new input while a stop is pending', async () => {
    stopRequest = { id: 'stop-3', state: 'pending' }
    const res = await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'wait' })
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('stop_pending')
    expect(bridgeRequestMock).not.toHaveBeenCalled()
  })

  it('a switch\'s or a move\'s own pending stop refuses nothing: the primary carries the message on', async () => {
    stopRequest = { id: 'stop-4', state: 'pending', why: 'session_replaced', over: [null] } as never
    bridgeRequestMock.mockResolvedValue({ ok: true })
    const res = await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'on its way' })
    expect(res.status).toBe(202)
    expect(callsByCmd()).toEqual(['session.message'])
  })

  it('a message held here while a move stops the session waits for the primary, never goes to the host directly', async () => {
    stopRequest = { id: 'stop-5', state: 'pending', why: 'session_replaced', over: [null] } as never
    // The host answers that no primary is behind it: the one case that opens the direct path.
    bridgeRequestMock.mockImplementation(async (_host: string, cmd: string) => (cmd === 'session.message' ? { ok: false, error: 'no primary server connected' } : { ok: true }))
    const res = await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'on its way' })
    expect(res.status).toBe(202)
    expect(res.body.queued).toBe(true)
    expect(callsByCmd().filter((cmd) => cmd !== 'session.message')).toEqual([])
    // The list drops the session as its move begins: what this send learned of its stop still holds the path shut.
    const { sessionReplaced } = await import('../../../src/core/sessions/cloud-stop-fence.js')
    listed = false
    expect(await sessionReplaced(SID)).toBe(true)
    // Listed again with that stop over: the move did not happen, or the task came back to it.
    listed = true
    stopRequest = { ...stopRequest!, state: 'confirmed' }
    expect(await sessionReplaced(SID)).toBe(false)
    // The primary answers again: its relay takes the held message, once.
    const { flushSendQueue, queuedSessionSendCount } = await import('../../../src/core/send-queue.js')
    bridgeRequestMock.mockReset()
    bridgeRequestMock.mockResolvedValue({ ok: true })
    await flushSendQueue()
    expect(await queuedSessionSendCount()).toBe(0)
    expect(callsByCmd()).toEqual(['session.message'])
  })

  it('maps a stale-fence rejection to a domain error without fallback', async () => {
    bridgeRequestMock.mockResolvedValue({ ok: false, errorKind: 'session_stopped', error: 'Message predates the latest stop' })
    const res = await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'old' })
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('session_stopped')
    expect(callsByCmd()).toEqual(['session.message'])
  })

  it('a client-supplied messageId (phone retry) rides through unchanged', async () => {
    bridgeRequestMock.mockResolvedValue({ ok: true, result: {} })
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'retry me', messageId: 'qm-mobile-deadbeef0001' })
    expect(res.status).toBe(202)
    expect(res.body.messageId).toBe('qm-mobile-deadbeef0001')
    expect((bridgeRequestMock.mock.calls[0][2] as Record<string, unknown>).messageId)
      .toBe('qm-mobile-deadbeef0001')
  })

  it('a malformed client messageId is ignored (fresh id minted)', async () => {
    bridgeRequestMock.mockResolvedValue({ ok: true, result: {} })
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'x', messageId: 'not-a-qm-id; DROP TABLE' })
    expect(res.status).toBe(202)
    expect(res.body.messageId).toMatch(/^qm-mobile-[0-9a-f]{12}$/)
  })

  it('relay errorKind not_found → 404', async () => {
    bridgeRequestMock.mockResolvedValue({ ok: false, error: 'Session not found: x', errorKind: 'not_found' })
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'hi' })
    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('not_found')
  })

  it('a relay timeout/internal error is 503 retryable — NEVER a fallback double-delivery', async () => {
    // The enqueue MAY have committed on the primary before the failure; the
    // direct fallback would deliver a second copy. The route must refuse.
    bridgeRequestMock.mockResolvedValue({ ok: false, error: 'session.message: primary server timed out' })
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'hi' })
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('bridge_offline')
    expect(callsByCmd()).toEqual(['session.message']) // no status/send/resume followed
  })

  it('bridge fully offline → the send is BANKED and fast-accepted (202 queued)', async () => {
    // Was 503. No socket means the primary provably never saw the message, so
    // the replica persists it (core/send-queue.ts) and drains on reconnect.
    // Before this, the only cover for a bridge outage was the phone's 120s
    // retry ladder — and the 2026-08-20 outage ran ~7 minutes, so the ladder
    // ran out and a healthy, still-streaming session showed "Not sent".
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'hi' })
    expect(res.status).toBe(202)
    expect(res.body.messageId).toMatch(/^qm-mobile-/)
    expect(res.body.queued).toBe(true)
  })

  it('an IMAGE send with no bridge is held WITH its pictures, never as the text alone', async () => {
    // The attachments only exist as host-side files created THROUGH the bridge,
    // so the bank keeps the pictures and the drain saves them on the host before
    // the text naming them goes (core/sessions/cloud-images.ts).
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({
        text: 'look at this',
        images: [{
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          mediaType: 'image/png',
        }],
      })
    expect(res.status).toBe(202)
    expect(res.body.queued).toBe(true)
    // Only this message's relays: the test before banked a text send, and the
    // drain each send starts after its answer can still be relaying that row
    // into this test's mock (CI 2026-10-10, quick 3/3).
    const relaysOfThis = bridgeRequestMock.mock.calls.filter((c) => c[1] === 'session.message' && c[2]?.messageId === res.body.messageId)
    expect(relaysOfThis).toEqual([])
  })
})

describe('direct fallback (old daemon / primary down)', () => {
  function fallbackImpl(sendOk: boolean, alive = true) {
    return async (_host: string, cmd: string) => {
      switch (cmd) {
        case 'session.message': return { ok: false, error: 'unknown command: session.message' }
        case 'status': return { exists: true, alive }
        case 'send': return sendOk ? { ok: true } : { ok: false, reason: 'ENXIO' }
        case 'appendUserMarker': return { ok: true, size: 123 }
        case 'bridgeResume': return { pid: 4242 }
        default: throw new Error('unexpected command: ' + cmd)
      }
    }
  }

  it.each([true, false])('direct fallback retains the original fence (alive=%s)', async (alive) => {
    stopRequest = { id: 'confirmed-stop', state: 'confirmed' }
    bridgeRequestMock.mockImplementation(fallbackImpl(true, alive))
    const response = await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'new', messageId: `qm-fallback-${alive}` })
    expect(response.status).toBe(202)
    const delivered = bridgeRequestMock.mock.calls.find((call) => call[1] === (alive ? 'send' : 'bridgeResume'))
    expect(delivered?.[2].stopFence).toBe('confirmed-stop')
    // Its line's own id on both ways in: the Mac later knows whose line the CLI read (delivery-ledger-one.ts).
    expect(delivered?.[2].uuid).toBe(lineUuidFor([{ id: `qm-fallback-${alive}` }]))
  })

  it('falls back on unknown-command and delivers BEFORE writing the marker (live path)', async () => {
    bridgeRequestMock.mockImplementation(fallbackImpl(true))
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'fallback live' })
    expect(res.status).toBe(202)
    const cmds = callsByCmd()
    // The host is asked first whether it takes the session directly at all
    // (send-direct-gate.ts directPathShut), then the Mac whether an earlier
    // message of the session waits in its queue (the order rule); it cannot
    // answer here, and nothing earlier was relayed, so the message goes.
    expect(cmds).toEqual(['session.message', 'status', 'session.control', 'status', 'send', 'appendUserMarker'])
    // Loss-safe order is the ghost-bubble fix: marker strictly AFTER send.
    expect(cmds.indexOf('send')).toBeLessThan(cmds.indexOf('appendUserMarker'))
  })

  it('failed delivery on the fallback live path writes NO marker (no ghost bubble)', async () => {
    bridgeRequestMock.mockImplementation(fallbackImpl(false))
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'fallback dead' })
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('session_dead')
    expect(callsByCmd()).not.toContain('appendUserMarker')
  })

  it('dead-CLI fallback resumes FIRST, marker after the confirmed respawn', async () => {
    bridgeRequestMock.mockImplementation(fallbackImpl(true, false))
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'fallback resume' })
    expect(res.status).toBe(202)
    const cmds = callsByCmd()
    expect(cmds).toEqual(['session.message', 'status', 'session.control', 'status', 'bridgeResume', 'appendUserMarker'])
    expect(cmds.indexOf('bridgeResume')).toBeLessThan(cmds.indexOf('appendUserMarker'))
  })

  let heldCase = 0
  it.each([
    ['refuses a session another Walnut runs', { status: { ok: false, errorKind: 'not_owner', error: 'status: a session of another Walnut' } }, 'mac-link'],
    ['refuses its resume as another Walnut\'s', {
      status: { exists: true, alive: false },
      bridgeResume: { error: 'bridgeResume: a session of another Walnut', errorKind: 'not_owner' },
    }, 'mac-link'],
    ['answers status with an error', { status: { ok: false, error: 'status: shutting down' } }, 'host'],
    ['refuses the write before any byte', { status: { exists: true, alive: true }, send: { ok: false, error: 'send: busy' } }, 'refused'],
  ] as const)('a host that %s, with no Mac behind it, HOLDS the send (202), never a 503 that loses it', async (_why, replies: Record<string, unknown>, heldBy) => {
    const sid = HELD_SIDS[heldCase++]
    // With no primary connected, the relay answers "no primary server connected" and the direct
    // path can be refused by the host (for example as another Walnut's session). A 503 here would
    // leave the message stored nowhere. The host sent nothing, so the send is held for the Mac's
    // relay (heldBy names who holds it) and the sweep tries it later.
    bridgeRequestMock.mockImplementation(async (_host: string, cmd: string) => {
      switch (cmd) {
        case 'session.message': return { ok: false, error: 'session.message: no primary server connected' }
        default:
          if (cmd in replies) return replies[cmd]
          throw new Error('unexpected command: ' + cmd)
      }
    })
    // Its own session and id per case: the case before may still be writing what it knows of its send
    // (a sweep it started), and an outcome of the same id or session would steer this one.
    const messageId = `qm-mobile-bed${Math.random().toString(36).slice(2, 12)}`
    const res = await request(createApp())
      .post(`/api/v1/sessions/${sid}/messages`)
      .send({ text: 'water the beds', messageId })
    expect(res.status).toBe(202)
    expect(res.body).toMatchObject({ messageId, queued: true })
    // The Mac is named only where the host takes the session from it alone.
    expect(res.body.waitingForName === 'your Mac', JSON.stringify(res.body)).toBe(heldBy === 'mac-link')
    expect(callsByCmd()).not.toContain('appendUserMarker')
    const { listBankedSends } = await import('../../../src/core/send-queue.js')
    const rows = (await listBankedSends()).filter((op) => op.messageId === messageId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ provablyUnsent: true, heldBy, message: 'water the beds' })
  })

  it('a held send another Walnut\'s session keeps out never holds the host\'s other sessions, and goes to the Mac once it is back', async () => {
    // The first note (SID, another Walnut's on this host) is held; a send to another session on
    // the same host, banked behind it, still goes by the direct path while the Mac is away.
    let macBack = false
    const relayed: string[] = []
    bridgeRequestMock.mockImplementation(async (_host: string, cmd: string, params: Record<string, unknown> = {}) => {
      switch (cmd) {
        case 'session.message':
          if (!macBack) return { ok: false, error: 'session.message: no primary server connected' }
          relayed.push(String(params.messageId))
          return { ok: true, result: { messageId: params.messageId } }
        case 'session.control': return { ok: false, error: 'session.control: no primary server connected' }
        case 'status':
          return params.sid === SID
            ? { ok: false, errorKind: 'not_owner', error: 'status: a session of another Walnut' }
            : { exists: true, alive: true, sendMarkers: true }
        case 'send': return { ok: true }
        default: throw new Error('unexpected command: ' + cmd)
      }
    })
    const held = await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).send({ text: 'water the beds', messageId: 'qm-mobile-bed000000002' })
    expect(held.status).toBe(202)
    const queue = await import('../../../src/core/send-queue.js')
    await queue.enqueueSessionSend('other-sid-on-devbox', 'devbox', 'fix the build', 'qm-mobile-other0000001', null, { provablyUnsent: true })
    const { flushSendQueue } = await import('../../../src/core/send-queue.js')
    await flushSendQueue('devbox')
    const sends = bridgeRequestMock.mock.calls.filter((c) => c[1] === 'send')
    expect(sends.map((c) => c[2].sid)).toEqual(['other-sid-on-devbox'])
    expect((await queue.listBankedSends()).map((op) => op.messageId)).toEqual(['qm-mobile-bed000000002'])
    // The Mac back: the held note goes through its queue, once, and never by the direct path.
    macBack = true
    await flushSendQueue('devbox')
    expect(relayed).toEqual(['qm-mobile-bed000000002'])
    expect(await queue.listBankedSends()).toEqual([])
    expect(bridgeRequestMock.mock.calls.filter((c) => c[1] === 'send' && c[2].sid === SID)).toEqual([])
  })

  it('failed resume on the fallback path writes NO marker and is 409', async () => {
    bridgeRequestMock.mockImplementation(async (_host: string, cmd: string) => {
      switch (cmd) {
        case 'session.message': return { ok: false, error: 'session.message: no primary server connected' }
        case 'status': return { exists: true, alive: false }
        case 'bridgeResume': return { error: 'resume failed' }
        default: throw new Error('unexpected command: ' + cmd)
      }
    })
    const res = await request(createApp())
      .post(`/api/v1/sessions/${SID}/messages`)
      .send({ text: 'resume fails' })
    expect(res.status).toBe(409)
    expect(callsByCmd()).not.toContain('appendUserMarker')
  })
})
