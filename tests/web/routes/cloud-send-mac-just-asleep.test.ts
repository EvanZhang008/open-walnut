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
  /** Its bridge is up (a blip or a restart drops it). */
  linked: true,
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
  bridgeForHost: () => ({ connected: k.linked }), bridgeLastInbound: () => (k.linked ? k.heardAt : null), bridgeHeardAt: () => k.heardAt, bridgeHasCapability: () => true, bridgeHosts: () => [],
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
import { SEND_QUEUE_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { sessionLifecycleV1Router } from '../../../src/web/routes/session-lifecycle-v1.js'
import { sessionExtrasV1Router } from '../../../src/web/routes/session-extras-v1.js'
import { sessionStreamV1Router } from '../../../src/web/routes/session-stream-v1.js'
import { _resetCompanionListenerForTesting, attachHostListener } from '../../../src/core/session-channel/companion-listener.js'
import { hostRoute, macAway } from '../../../src/core/session-channel/companion-host-ops.js'
import { _resetMacHeardForTesting } from '../../../src/core/leader/mac-heard.js'
import { macSaysOfSend } from '../../../src/core/send-direct-gate.js'
import { flushOnce } from '../../../src/core/send-queue-sweep.js'
import { enqueueSessionSend, flushSendQueue, listBankedSends, markSendOutcome, readSendOutcome } from '../../../src/core/send-queue.js'

const app = express()
app.use(express.json())
app.use('/api/v1', sessionStreamV1Router)
app.use('/api/v1', sessionLifecycleV1Router)
app.use('/api/v1', sessionExtrasV1Router)
const send = (text: string, messageId: string) => request(app).post(`/api/v1/sessions/${SID}/messages`).send({ text, messageId })

/** The host's end of the listener link: its queue takes an id once. */
const queue: string[] = []
/** The other calls it got, as path and member; and what it answers a send with when it refuses. */
const hostCalls: string[] = []
let hostSays: null | { status: number; body: unknown } = null
async function linkHost(): Promise<void> {
  const h = attachHostListener('devbox', 'ab'.repeat(16), {
    send: (text: string) => {
      const f = JSON.parse(text) as { id?: unknown; path?: string; body?: { queued?: Array<{ id: string }> } } & Record<string, unknown>
      const reply = (status: number, body: unknown) => setImmediate(() => h.onText(JSON.stringify({ ch: 'door', op: 'reply', id: f.id, status, body })))
      if (f.path !== '/host-api/sessions/send') {
        const member = (f.body as { member?: string } | undefined)?.member
        if (!f.path) return
        hostCalls.push(member ?? f.path)
        reply(200, { ok: true, value: member === 'changeSessionModeOf' ? { mode: 'plan' } : member === 'discardQueuedRow' || member === 'resolvePermissionRequest' ? true : member === 'terminateSession' ? { status: 'stopped' } : {} })
        return
      }
      if (hostSays) { reply(hostSays.status, hostSays.body); return }
      for (const q of f.body?.queued ?? []) if (!queue.includes(q.id)) queue.push(q.id)
      reply(200, { ok: true })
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
  k.awake = true; k.linked = true; k.relay = 'never'; hostSays = null; hostCalls.length = 0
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

describe('what he gave up on the Mac', () => {
  it('relayed to a Mac that was up for a while after, then asleep: it waits for the Mac\'s word, and goes nowhere when he removed it', async () => {
    await enqueueSessionSend(SID, 'devbox', 'first', 'qm-mobile-g1', null, { acceptedAt: Date.now() - 60_000 })
    await markSendOutcome(SID, 'qm-mobile-g1', 'maybe-relayed')
    k.heardAt = Date.now() + 10_000
    k.awake = false
    _resetMacHeardForTesting(50)
    // Asleep now: linked, and no answer to the ping.
    vi.spyOn(Date, 'now').mockReturnValue(k.heardAt + 5_000)
    try {
      await flushOnce()
      expect(queue, 'he may have removed it on the Mac: held').toEqual([])
      expect((await listBankedSends()).map((op) => op.messageId)).toEqual(['qm-mobile-g1'])
      k.awake = true
      k.heardAt = Date.now()
      k.withdraw = 'removed'
      k.relay = { ok: false, error: 'session.message: no primary server connected' }
      await flushOnce()
    } finally { vi.restoreAllMocks() }
    expect(queue).toEqual([])
    expect(await listBankedSends()).toEqual([])
  }, 20_000)

  it('the Mac gave it back while its host was unlinked: the Mac asleep later is not waited for again', async () => {
    await enqueueSessionSend(SID, 'devbox', 'first', 'qm-mobile-g2', null, { acceptedAt: Date.now() - 60_000 })
    await markSendOutcome(SID, 'qm-mobile-g2', 'maybe-relayed')
    expect(await macSaysOfSend({ sessionId: SID, messageId: 'qm-mobile-g2' })).toBe('free')
    expect((await readSendOutcome(SID, 'qm-mobile-g2'))?.state).toBe('withdrawn')
    k.awake = false
    k.heardAt = Date.now() - 10_000
    await flushOnce()
    expect(queue).toEqual(['qm-mobile-g2'])
  }, 20_000)

  it('his removal on the Mac cannot be written down here: 503, and the words do not go on to the host', async () => {
    await markSendOutcome(SID, 'qm-mobile-g3', 'maybe-relayed')
    k.relay = { ok: false, error: 'session.message: no primary server connected' }
    k.withdraw = 'removed'
    // No held send can be stored; what became of earlier ones (a folder of its own) still can.
    await fs.chmod(SEND_QUEUE_DIR, 0o555)
    const r = await send('hello', 'qm-mobile-g3')
    await fs.chmod(SEND_QUEUE_DIR, 0o755)
    expect(r.status, JSON.stringify(r.body)).toBe(503)
    expect(r.body.error.code).toBe('send_state_unavailable')
    expect(queue).toEqual([])
  }, 20_000)

  it('a host that does not run the session (404) gives no final no: the words stay held and go when it does', async () => {
    k.awake = false
    await enqueueSessionSend(SID, 'devbox', 'first', 'qm-mobile-g4', null, { acceptedAt: Date.now() - 5_000, provablyUnsent: true })
    hostSays = { status: 404, body: { error: 'not_run_here' } }
    await flushOnce()
    expect((await listBankedSends()).map((op) => op.messageId)).toEqual(['qm-mobile-g4'])
    hostSays = null
    await flushOnce()
    expect(queue).toEqual(['qm-mobile-g4'])
  }, 20_000)

  it('a final no from its host is told, and the next message goes on', async () => {
    k.awake = false
    await enqueueSessionSend(SID, 'devbox', 'first', 'qm-mobile-r1', null, { acceptedAt: Date.now() - 5_000, provablyUnsent: true })
    hostSays = { status: 409, body: { ok: false, error: 'the session is archived', code: 'archived' } }
    await flushOnce()
    expect(await listBankedSends()).toEqual([])
    expect((await readSendOutcome(SID, 'qm-mobile-r1'))).toMatchObject({ state: 'not-sent', code: 'archived' })
  }, 20_000)
})

describe('his other operations while the Mac does not answer', () => {
  const ops: Array<[string, () => request.Test, string]> = [
    ['stop the turn', () => request(app).post(`/api/v1/sessions/${SID}/interrupt`).send({}), '/host-api/sessions/interrupt'],
    ['stop the session', () => request(app).post(`/api/v1/sessions/${SID}/terminate`).send({}), 'terminateSession'],
    ['change the mode', () => request(app).post(`/api/v1/sessions/${SID}/controls`).send({ id: 'mode', value: 'plan' }), 'changeSessionModeOf'],
    ['answer a prompt', () => request(app).post(`/api/v1/sessions/${SID}/permission`).send({ requestId: 'perm-1', allow: true }), 'resolvePermissionRequest'],
    ['discard a waiting message', () => request(app).delete(`/api/v1/sessions/${SID}/queue/qm-mobile-w1`), 'discardQueuedRow'],
  ]
  it.each(ops)('%s: the host does it once while the Mac sleeps, and the Mac is not asked', async (_what, act, call) => {
    k.awake = false
    const r = await act()
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(hostCalls.filter((c) => c === call)).toHaveLength(1)
    expect(k.other).toEqual([])
  })
  it.each(ops)('%s: a blip of the Mac\'s bridge leaves it the Mac\'s, and the host is not asked', async (_what, act, call) => {
    k.linked = false
    await act()
    expect(hostCalls.filter((c) => c === call)).toEqual([])
  })
})
