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
 *     passed back; with no companion paired, 400;
 *   - with no APNs key nothing is sent and the answer says why;
 *   - the Mac's approval ring is as before: one push per row, the approval payload;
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

const pairing = vi.hoisted(() => ({ endpoint: null as { origin: string; token: string } | null }))
vi.mock('../../src/core/pairing-targets.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/pairing-targets.js')>()),
  getCloudPairingEndpointAsync: async () => pairing.endpoint,
}))
vi.mock('../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/integrations/cloud-bridge-config.js')>()),
  machineProofHeaders: async () => ({ 'x-walnut-machine-proof': 'made-up-proof' }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetDeviceAuthForTesting } from '../../src/core/device-auth.js'
import { updatePushTokens } from '../../src/core/config-manager.js'
import { pushRouter } from '../../src/web/routes/push.js'
import { errorHandler } from '../../src/web/middleware/error-handler.js'
import { sendableRows } from '../../src/core/push/send-rows.js'
import { _resetPushTestForTesting, macAwayNow } from '../../src/core/push/push-test.js'
import { closeApnsSessions } from '../../src/core/push/apns.js'
import { createBackupLeader } from '../../src/core/leader/backup-leader.js'
import { initApprovalNotify } from '../../src/core/approvals/notify.js'
import { createApproval } from '../../src/core/approvals/store.js'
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
    const none = await post({ box: 'companion' })
    expect([none.status, none.body.error?.code, none.body.via]).toEqual([400, 'no_companion', 'companion'])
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
