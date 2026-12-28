/**
 * Words sent in the seconds after the Mac falls asleep, to a session its host runs (a walk with voice
 * mode, 2026-12-28): the Mac's bridge still reads as connected and its heartbeat is not quiet yet, so
 * nothing calls it away. Before, the words waited on it until it woke, though the host was up.
 *
 * Real here: the send route, its ledger and bank, the sweep, the listener's view of the host and
 * hostRoute. Stand-ins: the bridge (a Mac that answers or not) and the host's end of the link.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-send-just-asleep', { CLOUD_MODE: true }))

const k = vi.hoisted(() => ({
  /** When the Mac's bridge last brought anything; `awake` answers a ping. */
  heardAt: 0, awake: true,
  /** What the host's relay to the Mac answers ('never': the Mac was handed it and sleeps). */
  relay: 'never' as 'never' | Record<string, unknown>,
  relayed: [] as string[], other: [] as string[],
  /** What the Mac says of a message it is asked to give back; `asked` counts. */
  withdraw: 'not-received', asked: [] as string[],
  onRelay: null as null | (() => void),
}))
class BridgeOfflineError extends Error {}
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  BridgeOfflineError,
  bridgeRequest: async (host: string, cmd: string, params: Record<string, unknown>) => {
    if (cmd === 'ping' && host === '__local__') { if (k.awake) { k.heardAt = Date.now(); return { ok: true } } throw new Error('timed out') }
    if (cmd === 'ping') return { ok: true }
    if (cmd === 'session.message') { k.relayed.push(String(params.messageId)); k.onRelay?.(); return k.relay === 'never' ? new Promise(() => {}) : k.relay }
    if (cmd === 'session.control' && params.action === 'message.withdraw') { k.asked.push(String((params.params as { messageId?: string })?.messageId ?? params.messageId)); return { ok: true, result: { state: k.withdraw } } }
    k.other.push(cmd)
    return { ok: false, error: 'not in this test' }
  },
  bridgeForHost: () => ({ connected: true }), bridgeLastInbound: () => k.heardAt, bridgeHasCapability: () => true, bridgeHosts: () => [],
  bridgeAttachSession: async () => {}, bridgeDetachSession: () => {}, attachBridge: () => {}, closeAllBridges: () => {}, setMobileEventHandler: () => {},
  addPrimaryBridgeConnectedHandler: () => () => {}, addBridgeConnectedHandler: () => () => {},
}))
const SID = 'asleep-sid-1'
const ROW = { id: SID, host: 'devbox', judge: 'host', process_status: 'idle', started_at: '', last_active_at: '', message_count: 1, cwd: '/w' }
vi.mock('../../../src/core/session-projection.js', async (orig) => ({
  ...(await orig<object>()),
  readSessionProjection: async () => ({ version: 1, exportedAt: new Date().toISOString(), sessions: [ROW] }),
}))
// Its heartbeat came seconds ago: nothing here reads the Mac as away.
vi.mock('../../../src/core/leader/backup-leader.js', async (orig) => ({
  ...(await orig<object>()),
  getBackupLeader: async () => ({ status: () => ({ leading: [], primaryLastSeenAt: Date.now() - 2_000, takeoverMs: 60_000 }) }),
}))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { sessionStreamV1Router } from '../../../src/web/routes/session-stream-v1.js'
import { _resetCompanionListenerForTesting, attachHostListener } from '../../../src/core/session-channel/companion-listener.js'
import { hostRoute, macAway } from '../../../src/core/session-channel/companion-host-ops.js'
import { _resetMacHeardForTesting } from '../../../src/core/leader/mac-heard.js'
import { flushOnce } from '../../../src/core/send-queue-sweep.js'
import { enqueueSessionSend, flushSendQueue, listBankedSends, markSendOutcome, readSendOutcome } from '../../../src/core/send-queue.js'

const app = express()
app.use(express.json())
app.use('/api/v1', sessionStreamV1Router)
const send = (text: string, messageId: string) => request(app).post(`/api/v1/sessions/${SID}/messages`).send({ text, messageId })

/** The host's end of the listener link: its queue takes an id once. */
const queue: string[] = []
async function linkHost(): Promise<void> {
  const h = attachHostListener('devbox', 'ab'.repeat(16), {
    send: (text: string) => {
      const f = JSON.parse(text) as { id?: unknown; path?: string; body?: { queued?: Array<{ id: string }> } } & Record<string, unknown>
      if (f.path !== '/host-api/sessions/send') return
      for (const q of f.body?.queued ?? []) if (!queue.includes(q.id)) queue.push(q.id)
      setImmediate(() => h.onText(JSON.stringify({ ch: 'door', op: 'reply', id: f.id, status: 200, body: { ok: true } })))
    },
    close: () => {},
  })
  h.onText(JSON.stringify({ ch: 'sf', op: 'rows', rows: [{ claudeSessionId: SID, judge: 'host', host: 'devbox', process_status: 'idle', startedAt: '', lastActiveAt: '' }], upTo: 1, rowsAt: 1, logId: 'L' }))
  await h.idle()
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetCompanionListenerForTesting()
  _resetMacHeardForTesting(50)
  queue.length = 0; k.relayed.length = 0; k.other.length = 0; k.asked.length = 0; k.withdraw = 'not-received'; k.onRelay = null
  k.awake = true; k.relay = 'never'
  k.heardAt = Date.now() - 10_000
  await linkHost()
})
afterEach(() => { _resetCompanionListenerForTesting() })

describe('the Mac just fell asleep, and nothing calls it away yet', () => {
  it('its host takes the words at once; the Mac is handed nothing', async () => {
    k.awake = false
    expect(await macAway(), 'the heartbeat still reads as the Mac being here').toBe(false)
    const r = await send('hello', 'qm-mobile-s1')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body).toMatchObject({ messageId: 'qm-mobile-s1', viaHost: true })
    expect(queue).toEqual(['qm-mobile-s1'])
    expect(k.relayed).toEqual([])
  })

  it('asleep right after it was last heard, so handed the words: the host takes them too, once, within the phone\'s deadline', async () => {
    k.heardAt = Date.now()
    k.awake = false
    const r = await send('hello', 'qm-mobile-s2')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body.queued).toBeUndefined()
    expect(k.relayed).toEqual(['qm-mobile-s2'])
    expect(queue).toEqual(['qm-mobile-s2'])
    expect((await readSendOutcome(SID, 'qm-mobile-s2'))?.state).toBe('relayed')
  }, 15_000)

  it('the Mac answers but cannot reach the host: its host takes the words, never a wait for the Mac', async () => {
    k.relay = { ok: false, error: 'session.message: no primary server connected' }
    const r = await send('hello', 'qm-mobile-s3')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(queue).toEqual(['qm-mobile-s3'])
    expect(k.asked, 'a Mac that is up is asked first').toEqual(['qm-mobile-s3'])
  })

  it('a message he removed on a Mac that is up, its link to the host down, never goes', async () => {
    await markSendOutcome(SID, 'qm-mobile-s5', 'maybe-relayed')
    k.relay = { ok: false, error: 'session.message: no primary server connected' }
    k.withdraw = 'removed'
    const r = await send('hello', 'qm-mobile-s5')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    await vi.waitFor(async () => expect(await listBankedSends()).toEqual([]), { timeout: 10_000 })
    expect(queue).toEqual([])
    expect((await readSendOutcome(SID, 'qm-mobile-s5'))?.code).toBe('removed_on_mac')
  }, 15_000)

  it('an awake Mac takes them as before, and its host is not asked', async () => {
    k.relay = { ok: true }
    const r = await send('hello', 'qm-mobile-s4')
    expect(r.status).toBe(202)
    expect(r.body.viaHost).toBeUndefined()
    expect(k.relayed).toEqual(['qm-mobile-s4'])
    expect(queue).toEqual([])
    expect(await hostRoute(SID)).toEqual({ kind: 'none' })
  })
})

describe('words held here from before', () => {
  it('a held send the Mac may have been handed goes to the host, then the newer one: in order, each once', async () => {
    await enqueueSessionSend(SID, 'devbox', 'first', 'qm-mobile-h1', null, { acceptedAt: Date.now() - 5_000 })
    await markSendOutcome(SID, 'qm-mobile-h1', 'maybe-relayed')
    k.awake = false
    const r = await send('second', 'qm-mobile-h2')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    await vi.waitFor(() => expect(queue).toEqual(['qm-mobile-h1', 'qm-mobile-h2']), { timeout: 10_000 })
    await vi.waitFor(async () => expect(await listBankedSends()).toEqual([]))
    expect(k.relayed, 'no relay to a Mac asleep').toEqual([])
  }, 20_000)

  it('the first of two is left waiting by a relay the Mac slept on: the second does not pass it', async () => {
    await enqueueSessionSend(SID, 'devbox', 'first', 'qm-mobile-o1', null, { acceptedAt: Date.now() - 5_000 })
    await enqueueSessionSend(SID, 'devbox', 'second', 'qm-mobile-o2', null, { acceptedAt: Date.now() - 4_000 })
    // Heard this instant, so the first is relayed; asleep by the time the relay gives up.
    k.heardAt = Date.now() + 1_000
    k.awake = false
    k.relay = { ok: false, error: 'session.message: timed out' }
    k.onRelay = () => { k.heardAt = Date.now() - 10_000 }
    await flushOnce()
    expect(k.relayed).toEqual(['qm-mobile-o1'])
    expect(queue, 'the second waits behind the first').toEqual([])
    await flushOnce()
    expect(queue).toEqual(['qm-mobile-o1', 'qm-mobile-o2'])
  }, 20_000)

  it('the host not linked: the words stay held, and go once it is', async () => {
    _resetCompanionListenerForTesting()
    k.awake = false
    k.relay = { ok: false, error: 'session.message: no primary server connected' }
    const r = await send('hello', 'qm-mobile-h3')
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body.queued).toBe(true)
    await flushSendQueue()
    expect(queue).toEqual([])
    expect((await listBankedSends()).map((op) => op.messageId)).toEqual(['qm-mobile-h3'])
    await linkHost()
    await flushSendQueue()
    expect(queue).toEqual(['qm-mobile-h3'])
    expect(await listBankedSends()).toEqual([])
  }, 20_000)
})
