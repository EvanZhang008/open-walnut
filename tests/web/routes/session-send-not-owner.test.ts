/**
 * A phone send to a session another Walnut started on the host (the host's daemon answers the
 * companion's link `not_owner` for it, and takes it only through the Mac's relay), while the Mac
 * is away and when it comes back.
 *
 * 2026-12-02, the live twin-Mac e2e (tests/e2e/phone-send-another-walnut-session-mac-away-live-
 * e2e.test.ts): the Mac's bridge came back before its link to the host did. The sweep's relay got
 * "no primary server connected", the direct gate asked the Mac to give the message back, the Mac
 * fenced it, the host refused the direct path (not_owner), and the message sat held until it
 * expired a day later, the Mac's relay working again. The gate now asks the host first
 * (send-direct-gate.ts directPathShut) and never has the Mac fence a message no other path takes.
 *
 * The model: the host's daemon forwards `session.message` to the Mac while the Mac's link to it is
 * up (else "no primary server connected"), and refuses every other command for this session as a
 * session of another Walnut. The Mac's withdraw fences what it gives back or never saw.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-send-not-owner', { CLOUD_MODE: true }))

const bridgeRequestMock = vi.fn()
class BridgeOfflineError extends Error {
  constructor(hostAlias: string) { super(`No live bridge for host: ${hostAlias}`) }
}
const onBridge = new Map<string, boolean>()
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeRequest: bridgeRequestMock,
  BridgeOfflineError,
  bridgeForHost: (h: string) => ({ connected: onBridge.get(h) ?? true }),
  bridgeHosts: () => [],
  bridgeAttachSession: async () => {},
  bridgeDetachSession: () => {},
  attachBridge: () => {},
  closeAllBridges: () => {},
  setMobileEventHandler: () => {},
  addPrimaryBridgeConnectedHandler: () => () => {},
  addBridgeConnectedHandler: () => () => {},
}))

const SID = 'not-owner-cloud-sid'
vi.mock('../../../src/core/session-projection.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../src/core/session-projection.js')>()
  return {
    ...mod,
    readSessionProjection: async () => ({
      version: 1 as const, exportedAt: new Date().toISOString(),
      sessions: [{
        id: SID, host: 'devbox', host_label: 'Marina devbox', process_status: 'idle',
        started_at: new Date().toISOString(), last_active_at: new Date().toISOString(),
        message_count: 1, cwd: '/home/user/repo', model: 'opus',
      }],
    }),
  }
})

import express from 'express'
import request from 'supertest'
import { sessionStreamV1Router } from '../../../src/web/routes/session-stream-v1.js'
import { sessionExtrasV1Router } from '../../../src/web/routes/session-extras-v1.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { flushSendQueue, queuedSessionSendCount } from '../../../src/core/send-queue.js'

const NO_PRIMARY = 'session.message: no primary server connected (the last one went quiet 52s ago)'
const app = () => {
  const a = express(); a.use(express.json({ limit: '5mb' }))
  a.use('/api/v1', sessionStreamV1Router); a.use('/api/v1', sessionExtrasV1Router); return a
}
const post = (body: Record<string, unknown>) => request(app()).post(`/api/v1/sessions/${SID}/messages`).send(body)
const statusOf = (mid: string) => request(app()).get(`/api/v1/sessions/${SID}/messages/${mid}`)

let mac: { bridge: boolean; link: 'up' | 'quiet'; queue: Array<{ id: string; text: string }>; fates: Map<string, 'taken' | 'fenced'> }
/** Every message the CLI received, in order, and every time the Mac was asked to give one back. */
let cli: string[] = []
let withdrawAsks: string[] = []
/** How many `status` asks time out before the host answers again. */
let statusTimeouts = 0
/** The host's daemon lost the session's record: its `status` cannot tell whose it is, only its resume can. */
let recordLost = false

function wire(): void {
  bridgeRequestMock.mockImplementation(async (host: string, cmd: string, p: Record<string, unknown> = {}) => {
    if (host === '__local__') {
      if (!mac.bridge) throw new BridgeOfflineError('__local__')
      if (cmd === 'session.control' && p.action === 'message.withdraw') {
        const id = String((p.params as Record<string, unknown>).messageId)
        withdrawAsks.push(id)
        if (mac.fates.get(id) === 'taken') return { ok: true, result: { state: 'delivered' } }
        mac.fates.set(id, 'fenced')
        return { ok: true, result: { state: 'not-received' } }
      }
      if (cmd === 'session.control' && p.action === 'queue') return { ok: true, result: { messages: [] } }
      throw new Error(`unexpected __local__ ${cmd} ${String(p.action)}`)
    }
    if (cmd === 'session.message') {
      if (mac.link === 'quiet') return { ok: false, error: NO_PRIMARY }
      const id = String(p.messageId)
      if (mac.fates.get(id) === 'fenced') return { ok: false, error: 'the companion took this message back before it arrived', errorKind: 'withdrawn' }
      if (mac.fates.get(id) !== 'taken') { mac.fates.set(id, 'taken'); mac.queue.push({ id, text: String(p.message) }) }
      return { ok: true, result: { messageId: id } }
    }
    if (cmd === 'ping') return { ok: true }
    if (cmd === 'status' && statusTimeouts > 0) { statusTimeouts--; throw new Error('bridge request timed out: status') }
    if (cmd === 'status' && recordLost) return { ok: true, exists: false }
    // The daemon's bridgeHearsSession: every other command of the companion's link, for a session another Walnut started.
    return { ok: false, error: `${cmd}: a session of another Walnut`, errorKind: 'not_owner' }
  })
}
/** The Mac's link to the host carries its queue in. */
const macDelivers = () => { for (const row of mac.queue.splice(0)) cli.push(row.text) }
const count = (text: string) => cli.filter((t) => t === text || t.endsWith(`\n\n${text}`)).length

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  bridgeRequestMock.mockReset()
  mac = { bridge: true, link: 'up', queue: [], fates: new Map() }
  cli = []
  withdrawAsks = []
  statusTimeouts = 0
  recordLost = false
  onBridge.clear()
  wire()
})
afterEach(async () => {
  bridgeRequestMock.mockReset()
  bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
  await flushSendQueue()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a send to a session another Walnut started, with the Mac away', () => {
  it('the Mac back before its link to the host: never given back, delivered once through the Mac', async () => {
    mac.bridge = false
    mac.link = 'quiet'
    onBridge.set('__local__', false)
    const sent = await post({ text: 'not-owner-1', messageId: 'qm-mobile-no0000000001' })
    expect(sent.status).toBe(202)
    expect(sent.body.queued).toBe(true)
    // The Mac answers the companion again; its link to the host is not back yet.
    mac.bridge = true
    onBridge.set('__local__', true)
    await flushSendQueue()
    expect({ asked: withdrawAsks, fenced: [...mac.fates.values()].includes('fenced'), cli, held: await queuedSessionSendCount() })
      .toEqual({ asked: [], fenced: false, cli: [], held: 1 })
    // Its link is back: the relay takes it into the Mac's queue, which delivers it.
    mac.link = 'up'
    await flushSendQueue()
    macDelivers()
    expect({ deliveries: count('not-owner-1'), held: await queuedSessionSendCount() }).toEqual({ deliveries: 1, held: 0 })
    const retry = await post({ text: 'not-owner-1', messageId: 'qm-mobile-no0000000001' })
    expect(retry.status).toBe(202)
    macDelivers()
    expect(count('not-owner-1')).toBe(1)
    expect((await statusOf('qm-mobile-no0000000001')).body.state).toBe('delivered')
  }, 40_000)

  it('the Mac reachable, its link to the host down: held without asking the Mac, then delivered once', async () => {
    mac.link = 'quiet'
    const sent = await post({ text: 'not-owner-2', messageId: 'qm-mobile-no0000000002' })
    expect(sent.status).toBe(202)
    expect(sent.body).toMatchObject({ queued: true, waitingForName: 'your Mac' })
    await flushSendQueue()
    expect({ asked: withdrawAsks, cli }).toEqual({ asked: [], cli: [] })
    mac.link = 'up'
    await flushSendQueue()
    macDelivers()
    expect(count('not-owner-2')).toBe(1)
    expect(await queuedSessionSendCount()).toBe(0)
  }, 40_000)

  it('the host does not say whether it takes the session: held, the Mac never asked, delivered once through the Mac', async () => {
    mac.link = 'quiet'
    statusTimeouts = 1
    const sent = await post({ text: 'not-owner-4', messageId: 'qm-mobile-no0000000004' })
    expect(sent.status).toBe(202)
    expect(sent.body.queued).toBe(true)
    await flushSendQueue()
    expect({ asked: withdrawAsks, cli, held: await queuedSessionSendCount() }).toEqual({ asked: [], cli: [], held: 1 })
    mac.link = 'up'
    await flushSendQueue()
    macDelivers()
    expect(count('not-owner-4')).toBe(1)
    expect((await statusOf('qm-mobile-no0000000004')).body.state).toBe('delivered')
  }, 40_000)

  it('a resume the host refuses as another Walnut\'s, the Mac never asked: held, never told not sent, then delivered through the Mac', async () => {
    // The Mac off the companion: it cannot be asked, so nothing fences the id there.
    mac.bridge = false
    mac.link = 'quiet'
    onBridge.set('__local__', false)
    recordLost = true
    const sent = await post({ text: 'not-owner-5', messageId: 'qm-mobile-no0000000005' })
    expect(sent.status).toBe(202)
    await flushSendQueue()
    expect({ cli, held: await queuedSessionSendCount() }).toEqual({ cli: [], held: 1 })
    expect((await statusOf('qm-mobile-no0000000005')).body.state).toBe('held')
    mac.bridge = true
    mac.link = 'up'
    onBridge.set('__local__', true)
    await flushSendQueue()
    macDelivers()
    expect(count('not-owner-5')).toBe(1)
    expect(await queuedSessionSendCount()).toBe(0)
  }, 40_000)

  it('one the Mac already gave back goes nowhere: the phone hears not sent now, not a day later', async () => {
    // An older companion had the Mac fence it before asking the host.
    mac.fates.set('qm-mobile-no0000000003', 'fenced')
    const sent = await post({ text: 'not-owner-3', messageId: 'qm-mobile-no0000000003' })
    expect(sent.status).toBe(202)
    await flushSendQueue()
    expect(cli).toEqual([])
    expect(await queuedSessionSendCount()).toBe(0)
    expect((await statusOf('qm-mobile-no0000000003')).body).toMatchObject({ state: 'not_sent', code: 'not_deliverable' })
    const retry = await post({ text: 'not-owner-3', messageId: 'qm-mobile-no0000000003' })
    expect({ status: retry.status, code: retry.body.error?.code }).toEqual({ status: 409, code: 'not_deliverable' })
  }, 40_000)
})
