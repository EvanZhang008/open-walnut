/**
 * The test push on the Mac (src/core/push/push-test.ts, src/web/routes/push-test.ts), and the
 * Mac's approval ring with the rows it sends to (src/core/push/send-rows.ts). The real APNs
 * sender talks to a stand-in for Apple (tests/helpers/apns-stand-in.ts); the companion the Mac
 * asks is a local HTTP server behind a made-up pairing.
 *
 * Pinned:
 *   - the Mac sends the test from itself to its own rows: silent, `active`, its own collapse id,
 *     "Sent by this Mac at HH:MM UTC";
 *   - a test run gets 409 and nothing is sent; a second test within 30 s gets 429;
 *   - `whenMacAway` on the Mac is refused (409): it has no backup leader to tell it the Mac is away;
 *   - `box: 'companion'` is the same call on the companion over the Mac's pairing, its answer
 *     passed back with `via: 'companion'`; with no companion paired, 400. What the companion could
 *     not answer is said in this route's own words, with no `via`: its 401 is 502
 *     `companion_refused` (never the caller's 401), its 404 is `companion_too_old`, a network
 *     failure 502, the deadline 504 (the test may have been sent), a pairing the Mac cannot read
 *     503, a test server 409; its 429 keeps its Retry-After;
 *   - GET answers 400 on an unknown box, as POST does;
 *   - with no APNs key nothing is sent and the answer says why;
 *   - a request kept for when the Mac is away waits while quiet would hold it and says so in the
 *     request; one that runs out leaves a result that says why it waited (the hold, or the Mac
 *     never seen away); a send that throws is written to its result;
 *   - the Mac's approval ring is as before: one push per row, the approval payload; an ask of the
 *     same asking write as a led ask the companion still holds open takes that ask's id as its
 *     collapse id, so its banner replaces the first; in the reverse order (the Mac's ask rang before
 *     the companion's arrived) the Mac's keeps its own id and the late one is withdrawn with no
 *     push, so the phone keeps both banners;
 *   - the away rule: `primaryHeard` stays true once the Mac was heard, so the check reads the
 *     takeover window (a restart notice stretches it).
 * The Mac's mirror of a led ask never rings: tests/core/approvals/led-handback-mac.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-push-test-mac'))

const pairing = vi.hoisted(() => ({ endpoint: null as { origin: string; token: string } | null, throws: false }))
vi.mock('../../src/core/pairing-targets.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/pairing-targets.js')>()),
  getCloudPairingEndpointAsync: async () => {
    if (pairing.throws) throw new Error('Command failed: git remote (timed out)')
    return pairing.endpoint
  },
}))
vi.mock('../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/integrations/cloud-bridge-config.js')>()),
  machineProofHeaders: async () => ({ 'x-walnut-machine-proof': 'made-up-proof' }),
}))
/** The companion's open led asks as the Mac's mirrors list them, and the relays to the companion. */
const led = vi.hoisted(() => ({ mirrors: [] as Array<Record<string, unknown>>, relayed: [] as Array<Record<string, unknown>> }))
vi.mock('../../src/core/approvals/led-mirrors.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/approvals/led-mirrors.js')>()),
  ledMirrorRows: async () => led.mirrors,
}))
vi.mock('../../src/core/approvals/led-relay.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/approvals/led-relay.js')>()),
  relayLedAsk: async (body: Record<string, unknown>) => { led.relayed.push(body); return { status: 200, body: {} } },
}))
/** One send that throws, when asked. */
const sendFails = vi.hoisted(() => ({ next: false }))
vi.mock('../../src/core/push/deliver.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/push/deliver.js')>()
  return {
    ...real,
    deliverPush: async (...args: Parameters<typeof real.deliverPush>) => {
      if (sendFails.next) { sendFails.next = false; throw new Error('made-up send failure') }
      return real.deliverPush(...args)
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetDeviceAuthForTesting } from '../../src/core/device-auth.js'
import { updatePushTokens } from '../../src/core/config-manager.js'
import { pushRouter } from '../../src/web/routes/push.js'
import { errorHandler } from '../../src/web/middleware/error-handler.js'
import { sendableRows } from '../../src/core/push/send-rows.js'
import { _resetPushTestForTesting, checkPendingPushTest, macAwayNow } from '../../src/core/push/push-test.js'
import { _setCompanionTimeoutForTesting } from '../../src/web/routes/push-test.js'
import { askKeyHashOf } from '../../src/core/approvals/ask-again.js'
import { clearQuiet, setQuiet } from '../../src/core/quiet/quiet-state.js'
import type { BackupLeaderStatus } from '../../src/core/leader/backup-leader.js'
import { closeApnsSessions } from '../../src/core/push/apns.js'
import { createBackupLeader } from '../../src/core/leader/backup-leader.js'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { initApprovalNotify } from '../../src/core/approvals/notify.js'
import { createApproval } from '../../src/core/approvals/store.js'
import { importLedAskState } from '../../src/core/approvals/led-mirrors.js'
import { afterLedAskState } from '../../src/core/approvals/led-mirror-effects.js'
import type { ApprovalView } from '../../src/core/approvals/types.js'
import { startAppleStandIn, type AppleStandIn } from '../helpers/apns-stand-in.js'
import { thisMachine } from '../../src/core/own-machine.js'

const PHONE = 'e5'.repeat(32)
const TOKENS = [PHONE]
let apple: AppleStandIn
const saved = process.env.WALNUT_NET_ACTIVE

function app() {
  const a = express()
  a.use(express.json())
  a.use((req, _res, next) => { (req as express.Request & { deviceName?: string }).deviceName = 'my-phone'; next() })
  a.use('/api/push', pushRouter)
  a.use(errorHandler)
  return a
}

async function post(body: unknown, headers: Record<string, string> = {}) {
  const r = await request(app()).post('/api/push/test').set(headers).send(body as object)
  for (const t of TOKENS) expect(r.text, 'no answer carries a token').not.toContain(t)
  return r
}

beforeAll(async () => {
  process.env.WALNUT_NET_ACTIVE = '1'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'auth.json'), JSON.stringify({ devices: [
    { name: 'my-phone', id: 'd00000000000000a1', tokenHash: crypto.createHash('sha256').update('phone-secret').digest('hex'), createdAt: new Date().toISOString() },
  ] }), { mode: 0o600 })
  _resetDeviceAuthForTesting()
  await updatePushTokens(() => [{ token: PHONE, platform: 'ios', kind: 'apns', key_name: 'my-phone', origin: 'local', registered_at: '2026-12-01T10:00:00.000Z' }])
  apple = await startAppleStandIn()
})

afterAll(async () => {
  closeApnsSessions()
  await apple.close()
  if (saved === undefined) delete process.env.WALNUT_NET_ACTIVE
  else process.env.WALNUT_NET_ACTIVE = saved
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => { _resetPushTestForTesting() })

describe('the test push on the Mac', () => {
  it('goes from the Mac to its own rows: silent, active, its own collapse id', async () => {
    expect((await sendableRows()).map((r) => r.key_name)).toEqual(['my-phone'])
    const from = apple.seen.length
    const r = await post({})
    expect(r.status, r.text).toBe(200)
    expect(r.body).toMatchObject({ ok: true, result: { whenMacAway: false, devices: 1, sent: 1, failed: 0 } })
    const pushes = apple.seen.slice(from)
    expect(pushes.map((p) => p.path)).toEqual([`/3/device/${PHONE}`])
    const [p] = pushes
    expect(p!.headers['apns-collapse-id']).toBe('walnut-push-test')
    expect(p!.body).toMatchObject({ type: 'push_test', data: { type: 'push_test' } })
    expect(p!.body.aps).not.toHaveProperty('sound')
    expect(p!.body.aps).toMatchObject({ 'interruption-level': 'active', alert: { title: 'Walnut test notification' } })
    expect(p!.body.aps.alert.body).toMatch(new RegExp(`^Sent by ${thisMachine()} at \\d\\d:\\d\\d UTC$`))
  })

  it('a test run gets 409 and nothing is sent; a second test within 30 s gets 429', async () => {
    const from = apple.seen.length
    const probe = await post({}, { 'x-walnut-test-run': 'probe-2' })
    expect([probe.status, probe.body.error?.code]).toEqual([409, 'test_run'])
    expect((await post({})).status).toBe(200)
    const again = await post({})
    expect([again.status, again.body.error?.code]).toEqual([429, 'rate_limited'])
    expect(Number(again.headers['retry-after'])).toBeGreaterThan(0)
    expect(apple.seen.length - from).toBe(1)
  })

  it('"when the Mac is away" is refused on the Mac: it has no backup leader', async () => {
    const r = await post({ whenMacAway: true })
    expect([r.status, r.body.error?.code]).toEqual([409, 'no_backup_leader'])
    expect(r.body.error.message).toContain('box "companion"')
    const bad = await post({ box: 'phone' })
    expect([bad.status, bad.body.error?.code]).toEqual([400, 'bad_box'])
  })

  it('box "companion": the same call on the companion over the Mac\'s pairing, its answer passed back', async () => {
    const asked: Array<{ method: string; path: string; auth?: string; proof?: string; body: unknown }> = []
    const fake = express()
    fake.use(express.json())
    fake.all('/api/push/test', (req, res) => {
      asked.push({ method: req.method, path: req.path, auth: req.headers.authorization, proof: req.headers['x-walnut-machine-proof'] as string, body: req.body })
      res.json(req.method === 'GET' ? { configured: true, devices: 2 } : { ok: true, pending: { requestedAt: 'r', expiresAt: 'e' } })
    })
    const server = await new Promise<Server>((resolve) => { const s = fake.listen(0, '127.0.0.1', () => resolve(s)) })
    pairing.endpoint = { origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: 'mac-on-companion' }
    try {
      const r = await post({ box: 'companion', whenMacAway: true })
      expect(r.status, r.text).toBe(200)
      expect(r.body).toMatchObject({ ok: true, pending: { expiresAt: 'e' }, via: 'companion' })
      const g = await request(app()).get('/api/push/test?box=companion')
      expect(g.body).toMatchObject({ configured: true, devices: 2, via: 'companion' })
      expect(asked).toEqual([
        { method: 'POST', path: '/api/push/test', auth: 'Bearer mac-on-companion', proof: 'made-up-proof', body: { whenMacAway: true } },
        { method: 'GET', path: '/api/push/test', auth: 'Bearer mac-on-companion', proof: 'made-up-proof', body: undefined },
      ])
    } finally {
      pairing.endpoint = null
      await new Promise<void>((r) => server.close(() => r()))
    }
    // The Mac's own refusal: the companion said nothing, so it is not marked as the companion's.
    const none = await post({ box: 'companion' })
    expect([none.status, none.body.error?.code, none.body.via]).toEqual([400, 'no_companion', undefined])
  })

  it('what the companion could not answer is said in this route\'s own words', async () => {
    let reply: (req: express.Request, res: express.Response) => void = (_req, res) => { res.json({}) }
    const fake = express()
    fake.use(express.json())
    fake.all('/api/push/test', (req, res) => reply(req, res))
    const server = await new Promise<Server>((resolve) => { const s = fake.listen(0, '127.0.0.1', () => resolve(s)) })
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    pairing.endpoint = { origin, token: 'mac-on-companion' }
    try {
      // Its 401 is about the Mac's pairing there: never handed to the caller as its own 401.
      reply = (_req, res) => { res.status(401).json({ error: 'Unauthorized' }) }
      const refused = await post({ box: 'companion' })
      expect([refused.status, refused.body.error?.code, refused.body.via]).toEqual([502, 'companion_refused', undefined])
      expect(refused.body.error.message).toContain('no longer accepts')
      const refusedGet = await request(app()).get('/api/push/test?box=companion')
      expect([refusedGet.status, refusedGet.body.error?.code]).toEqual([502, 'companion_refused'])
      // Its 429 keeps its Retry-After.
      reply = (_req, res) => { res.setHeader('Retry-After', '17'); res.status(429).json({ error: { code: 'rate_limited', message: 'One test push every 30 seconds; try again shortly.' } }) }
      const limited = await post({ box: 'companion' })
      expect([limited.status, limited.body.error?.code, limited.headers['retry-after'], limited.body.via]).toEqual([429, 'rate_limited', '17', 'companion'])
      // An older companion has no such route.
      reply = (_req, res) => { res.status(404).json({ error: 'Not found' }) }
      const old = await post({ box: 'companion' })
      expect([old.status, old.body.error?.code, old.body.via]).toEqual([409, 'companion_too_old', undefined])
      // No answer in time: the test may have gone out, and where to read it is said.
      _setCompanionTimeoutForTesting(200)
      reply = () => { /* never answers */ }
      const late = await post({ box: 'companion' })
      expect([late.status, late.body.error?.code, late.body.via]).toEqual([504, 'companion_timeout', undefined])
      expect(late.body.error.message).toContain('may have been sent')
      expect(late.body.error.message).toContain('GET /api/push/test?box=companion')
    } finally {
      _setCompanionTimeoutForTesting(null)
      await new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()) })
    }
    // Nothing listens there now: the companion could not be reached.
    const gone = await post({ box: 'companion' })
    expect([gone.status, gone.body.error?.code, gone.body.via]).toEqual([502, 'companion_unreachable', undefined])
    // The Mac could not read its own pairing (its data repo's git timed out): nothing was asked.
    pairing.throws = true
    try {
      const unreadable = await post({ box: 'companion' })
      expect([unreadable.status, unreadable.body.error?.code, unreadable.body.via]).toEqual([503, 'pairing_unreadable', undefined])
      expect(unreadable.body.error.message).toContain('nothing was asked of the companion')
    } finally {
      pairing.throws = false
      pairing.endpoint = null
    }
    // A test server never acts on the user's companion.
    process.env.WALNUT_NET_ACTIVE = '0'
    try {
      const probe = await post({ box: 'companion' })
      expect([probe.status, probe.body.error?.code, probe.body.via]).toEqual([409, 'test_server', undefined])
    } finally {
      process.env.WALNUT_NET_ACTIVE = '1'
    }
    const bad = await request(app()).get('/api/push/test?box=phone')
    expect([bad.status, bad.body.error?.code]).toEqual([400, 'bad_box'])
  })

  it('with no APNs key nothing is sent, and the answer says why', async () => {
    const keyId = process.env.WALNUT_APNS_KEY_ID
    delete process.env.WALNUT_APNS_KEY_ID
    closeApnsSessions()
    try {
      const from = apple.seen.length
      const r = await post({})
      expect(r.status).toBe(200)
      expect(r.body.ok).toBe(false)
      expect(r.body.result).toMatchObject({ sent: 0, devices: 1 })
      expect(r.body.result.reason).toContain('APNs auth key not configured')
      const g = await request(app()).get('/api/push/test')
      expect(g.body).toMatchObject({ configured: false, canSendNow: false, devices: 1, from: thisMachine() })
      expect(apple.seen.length).toBe(from)
    } finally {
      process.env.WALNUT_APNS_KEY_ID = keyId
      closeApnsSessions()
    }
  })
})

describe('a test kept for when the Mac is away', () => {
  /** A backup leader's status that says the Mac is away. */
  const away: BackupLeaderStatus = { walnutId: null, leading: [], setAside: [], primaryLastSeenAt: 0, primaryHeard: true, backupAllowed: true, restartingUntil: null, lastDecision: null, takeoverMs: 1_000, hostRunsSessions: false }
  const file = () => path.join(WALNUT_HOME, 'local', 'push-test.json')
  const keep = () => {
    mkdirSync(path.dirname(file()), { recursive: true })
    writeFileSync(file(), JSON.stringify({ v: 1, pending: { requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60 * 60_000).toISOString() }, last: null }))
  }
  const state = () => JSON.parse(readFileSync(file(), 'utf8')) as { pending: unknown; last: Record<string, unknown> | null }

  it('waits while quiet would hold it, and goes once quiet ends', async () => {
    keep()
    const from = apple.seen.length
    await setQuiet({ source: 'user' })
    try {
      expect(await checkPendingPushTest(Date.now(), away)).toBe('waiting')
      expect(state().pending, 'not spent by quiet').toMatchObject({ heldBy: 'quiet mode is on' })
    } finally {
      await clearQuiet('user')
    }
    expect(apple.seen.length).toBe(from)
    expect(await checkPendingPushTest(Date.now(), away)).toBe('sent')
    expect(state()).toMatchObject({ pending: null, last: { whenMacAway: true, sent: 1, devices: 1, backupAllowed: true } })
    expect(apple.seen.length - from).toBe(1)
  })

  it('a hold seen while the Mac was away is dropped from the request once the Mac is back', async () => {
    keep()
    const from = apple.seen.length
    await setQuiet({ source: 'user' })
    try {
      expect(await checkPendingPushTest(Date.now(), away)).toBe('waiting')
      expect(state().pending).toMatchObject({ heldBy: 'quiet mode is on' })
      // The Mac is heard again: the request now waits for it to leave, not for the hold.
      expect(await checkPendingPushTest(Date.now(), { ...away, primaryLastSeenAt: Date.now() })).toBe('waiting')
      expect(state().pending).not.toHaveProperty('heldBy')
    } finally {
      await clearQuiet('user')
    }
    expect(apple.seen.length).toBe(from)
    // Leave nothing pending for the cases after this one.
    expect(await checkPendingPushTest(Date.now(), away)).toBe('sent')
  })

  it('a request that runs out while quiet held it leaves a result that says so; one the Mac was never away for says that', async () => {
    const from = apple.seen.length
    keep()
    await setQuiet({ source: 'user' })
    try {
      expect(await checkPendingPushTest(Date.now(), away)).toBe('waiting')
      // Its hour passes with quiet still on.
      expect(await checkPendingPushTest(Date.now() + 2 * 60 * 60_000, away)).toBe('expired')
    } finally {
      await clearQuiet('user')
    }
    expect(state().pending).toBeNull()
    expect(state().last).toMatchObject({ whenMacAway: true, sent: 0, failed: 0 })
    expect(String(state().last?.reason)).toContain('the Mac was away')
    expect(String(state().last?.reason)).toContain('(quiet mode is on)')
    const g = await request(app()).get('/api/push/test')
    expect(String(g.body.last?.reason)).toContain('(quiet mode is on)')
    // The Mac was never away while it waited.
    keep()
    expect(await checkPendingPushTest(Date.now(), { ...away, primaryLastSeenAt: Date.now(), takeoverMs: 60 * 60_000 })).toBe('waiting')
    expect(await checkPendingPushTest(Date.now() + 2 * 60 * 60_000, null)).toBe('expired')
    expect(String(state().last?.reason)).toContain('did not see the Mac away')
    expect(apple.seen.length).toBe(from)
  })

  it('a send that throws after the request was taken is written to its result', async () => {
    keep()
    sendFails.next = true
    expect(await checkPendingPushTest(Date.now(), away)).toBe('sent')
    expect(state().pending).toBeNull()
    expect(state().last).toMatchObject({ whenMacAway: true, sent: 0 })
    expect(String(state().last?.reason)).toContain('made-up send failure')
  })
})

describe('the Mac\'s approval ring', () => {
  it('as before: a new ask of its own pushes once to each of its rows, with the approval payload', async () => {
    initApprovalNotify()
    const from = apple.seen.length
    const { approval } = await createApproval({ what: 'Deploy the marina site', detailRole: 'technical', outsideSwitch: true, requester: { host: 'devbox', taskId: 't-acme-9' }, context: { why: 'Ready.', whyFrom: 'asker' } })
    await vi.waitFor(() => expect(apple.seen.length - from).toBe(1), { timeout: 10_000 })
    const p = apple.seen.at(-1)!
    expect(p.path).toBe(`/3/device/${PHONE}`)
    expect(p.headers['apns-collapse-id']).toBe(approval.id)
    expect(p.body).toMatchObject({ type: 'approval_request', approvalId: approval.id, aps: { category: 'WALNUT_APPROVAL', 'interruption-level': 'time-sensitive', sound: 'default' } })
  })

  it('an ask of the same asking write as an open led ask replaces that ask\'s banner: one banner, never two', async () => {
    initApprovalNotify()
    const requester = { host: 'devbox', taskId: 't-acme-10', sessionId: '11111111-2222-4333-8444-555555555510' }
    const what = 'Publish the marina notes'
    // The companion took this asking write while the Mac was away and rang for it; its answer was lost.
    const L1 = 'apr-C1abcdefgh12345678'
    led.mirrors = [{
      id: L1, status: 'pending', what, mode: 'tap', requester, createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(), waitTokenHash: '', askKeyHash: askKeyHashOf('op-acme-10'),
    }]
    try {
      const from = apple.seen.length
      const { approval } = await createApproval({ what, detailRole: 'technical', outsideSwitch: true, askKey: 'op-acme-10', requester, context: { why: 'Ready.', whyFrom: 'asker' } })
      await vi.waitFor(() => expect(apple.seen.length - from).toBe(1), { timeout: 10_000 })
      const p = apple.seen.at(-1)!
      expect(p.headers['apns-collapse-id'], 'the Mac\'s banner replaces the companion\'s').toBe(L1)
      expect(p.body).toMatchObject({ type: 'approval_request', approvalId: approval.id })
      expect(JSON.stringify(p.body)).not.toContain(askKeyHashOf('op-acme-10'))
      // The companion's copy is still withdrawn there.
      await vi.waitFor(() => expect(led.relayed.some((r) => r.op === 'cancel' && r.id === L1)).toBe(true))
      // Another asking write keeps its own banner.
      const { approval: other } = await createApproval({ what: 'Publish the marina site', detailRole: 'technical', outsideSwitch: true, askKey: 'op-acme-11', requester, context: { why: 'Ready.', whyFrom: 'asker' } })
      await vi.waitFor(() => expect(apple.seen.length - from).toBe(2), { timeout: 10_000 })
      expect(apple.seen.at(-1)!.headers['apns-collapse-id']).toBe(other.id)
    } finally {
      led.mirrors = []
    }
  })

  it('the reverse order: the Mac\'s ask rang before the companion\'s arrived, so both banners stay and nothing rings again', async () => {
    initApprovalNotify()
    const requester = { host: 'devbox', taskId: 't-acme-12', sessionId: '11111111-2222-4333-8444-555555555512' }
    const what = 'Publish the marina log'
    const from = apple.seen.length
    // The host asked the Mac again before the companion's journal reached it: no mirror yet.
    const { approval: m1 } = await createApproval({ what, detailRole: 'technical', outsideSwitch: true, askKey: 'op-acme-12', requester, context: { why: 'Ready.', whyFrom: 'asker' } })
    await vi.waitFor(() => expect(apple.seen.length - from).toBe(1), { timeout: 10_000 })
    expect(apple.seen.at(-1)!.headers['apns-collapse-id'], 'no mirror to replace: its own id').toBe(m1.id)
    // Then the companion's ask L1 (which it rang for while the Mac was away) arrives as a mirror.
    const L1 = 'apr-C1abcdefgh12345612'
    const view = {
      id: L1, status: 'pending', what, mode: 'tap', requester, createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    } as unknown as ApprovalView
    const { mirror } = await importLedAskState({ id: L1, rev: 1, view, ended: false, led: { host: 'devbox', epoch: 1 }, askKeyHash: askKeyHashOf('op-acme-12') })
    await afterLedAskState(mirror)
    await vi.waitFor(() => expect(led.relayed.some((r) => r.op === 'cancel' && r.id === L1 && (r.duplicateOf as { id?: string } | undefined)?.id === m1.id)).toBe(true))
    // No push replaces L1's banner: the next push the phone gets is the next ask's own.
    const { approval: next } = await createApproval({ what: 'Publish the marina map', detailRole: 'technical', outsideSwitch: true, askKey: 'op-acme-13', requester, context: { why: 'Ready.', whyFrom: 'asker' } })
    await vi.waitFor(() => expect(apple.seen.length - from).toBe(2), { timeout: 10_000 })
    expect(apple.seen.slice(from).map((p) => p.headers['apns-collapse-id'])).toEqual([m1.id, next.id])
  })
})

describe('when the Mac counts as away', () => {
  it('primaryHeard stays true once heard; the takeover window decides, a restart notice stretches it', () => {
    let t = 1_000_000
    const leader = createBackupLeader({ now: () => t, takeoverMs: 60_000, hosts: () => [], request: async () => ({}), stateFile: null })
    expect(leader.status().primaryHeard).toBe(false)
    expect(macAwayNow(leader.status(), t + 59_999), 'never heard: counted from this box\'s start').toBe(false)
    expect(macAwayNow(leader.status(), t + 60_000)).toBe(true)
    t += 30_000
    leader.noteHeartbeat({})
    const heardAt = t
    expect(macAwayNow(leader.status(), heardAt + 59_999)).toBe(false)
    // A minute with no heartbeat: away, while primaryHeard still says true.
    expect(leader.status().primaryHeard).toBe(true)
    expect(macAwayNow(leader.status(), heardAt + 60_000)).toBe(true)
    // "Going down for a restart, back within 3 minutes": not away until those are over.
    leader.noteHeartbeat({ restartingMs: 180_000 })
    expect(macAwayNow(leader.status(), heardAt + 120_000)).toBe(false)
    expect(macAwayNow(leader.status(), heardAt + 180_000)).toBe(true)
  })
})
