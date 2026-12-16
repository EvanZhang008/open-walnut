/**
 * The cloud companion rings the phone itself while the Mac is away, on a real CLOUD_MODE server
 * with the `lead-approvals` and `backup-leader` capabilities. The Mac's side is its round of the
 * `push-targets` copy kind (copy-kind.ts syncCopyKinds over the real /bridge/replica door), with
 * made-up rows; Apple is a stand-in HTTP/2 server on localhost (WALNUT_APNS_ORIGIN) with a key made
 * here. Nothing reaches a real phone or a real Apple.
 *
 * The Mac's settings arrive as the `config` kind in the same round (made-up rows through the real
 * allowlist), as they do from a real Mac.
 *
 * Pinned:
 *   - the copy holds only what a sender reads (no claims, no work card, no mode or letter types, no
 *     Expo row), at 0600, keyed without the token; its reader flips each origin to the companion's
 *     point of view; the companion never calls Expo;
 *   - a new led ask rings each live phone once with the approval payload; a phone unpaired on the
 *     companion is skipped; a token Apple calls dead is not pruned here (no config write);
 *   - quiet set on the Mac reaches the companion with the copy: nothing is sent and nothing is
 *     kept; a hold ends by its own `until` on the companion's clock; a hold in the companion's own
 *     quiet.json holds a push too (either one holds it);
 *   - the copy is used only while the companion keeps the Mac's settings copy, the Mac's switch
 *     reads on there, and the copy is not stale against it; the test push's report and result name
 *     which of these it is;
 *   - the test push is answered here, never relayed, for the phone and for the Mac's own call (its
 *     pairing token and machine proof); it counts only phones still paired; a test run gets 409, a
 *     second one in 30 s 429;
 *   - "when the Mac is away": refused before the companion heard the Mac; then sent once, after the
 *     backup leader stops hearing the Mac (while `primaryHeard` still says true) and only once the
 *     Mac's quiet lets it, its result kept, the hold it waited for shown meanwhile; a request past
 *     24 h expires unsent and leaves a result that says why it waited;
 *   - revokes and the experiment turned off empty the copy without a confirm;
 *   - no answer carries a token.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-companion-push-cloud', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const keys = ['WALNUT_CAPABILITIES', 'WALNUT_LEADER_TAKEOVER_MS'] as const
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return { before }
})

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))

/** Every call the companion made to the Mac: none may be a push call. */
const relayed: string[] = []
vi.mock('../../../src/web/routes/v1-control-relay.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/web/routes/v1-control-relay.js')>()),
  callPrimaryControl: async (action: string) => {
    relayed.push(action)
    return { ok: false, failure: { kind: 'bridge_offline', message: 'No live bridge', notSent: true } }
  },
}))

import { WALNUT_HOME, CONFIG_FILE } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { _resetDeviceAuthForTesting } from '../../../src/core/device-auth.js'
import { _resetCloudIngestForTesting, postToCloudReplica } from '../../../src/core/cloud-ingest.js'
import { copyKinds } from '../../../src/core/replication/kinds/index.js'
import { syncCopyKinds, type CopyKind, type CopyTarget } from '../../../src/core/replication/kinds/copy-kind.js'
import { copyStateFile } from '../../../src/core/replication/kinds/gate.js'
import { PUSH_TARGETS_STALE_MS, _resetPushTargetsCopyForTesting, macQuietHere, pushTargetRowsOf, pushTargetsHere } from '../../../src/core/replication/kinds/push-targets.js'
import { configCopyRows } from '../../../src/core/replication/config-allowlist.js'
import { MACHINE_PROOF_HEADER } from '../../../src/core/device-actor.js'
import type { QuietHold } from '../../../src/core/event-types.js'
import { quietHoldsPushNow } from '../../../src/core/push/quiet-hold.js'
import { deliverPush } from '../../../src/core/push/deliver.js'
import { sendableRows } from '../../../src/core/push/send-rows.js'
import { closeApnsSessions } from '../../../src/core/push/apns.js'
import { bootPolicy } from '../../../src/core/boot-policy.js'
import { createApproval } from '../../../src/core/approvals/store.js'
import { clearQuiet, setQuiet } from '../../../src/core/quiet/quiet-state.js'
import { heldPushes } from '../../../src/core/push/quiet-hold.js'
import { NO_ROWS_WORDS, _resetPushTestForTesting, checkPendingPushTest } from '../../../src/core/push/push-test.js'
import { _resetConfigCopyForTesting } from '../../../src/core/replication/kinds/config.js'
import { getBackupLeader } from '../../../src/core/leader/backup-leader.js'
import { startAppleStandIn, type AppleStandIn } from '../../helpers/apns-stand-in.js'

const sha = (t: string) => crypto.createHash('sha256').update(t, 'utf-8').digest('hex')
const tok = () => crypto.randomBytes(16).toString('hex')
const T = { local: tok(), phone: tok(), mac: tok() }

/** Made-up device tokens: A paired with the companion, B with the Mac, C a phone the companion unpaired. */
const A = 'a1'.repeat(32)
const B = 'b2'.repeat(32)
const C = 'c3'.repeat(32)
/** The retired Expo app's row, paired here: it must never reach the copy nor Expo. */
const EXPO = 'ExponentPushToken[made-up-expo]'
const TOKENS = [A, B, C, EXPO]

const macConfig: Record<string, unknown> = {
  experimental: { companion_owns_asks: true },
  push_tokens: [
    { token: A, platform: 'ios', kind: 'apns', environment: 'production', key_name: 'my-phone', origin: 'relay', registered_at: '2026-12-01T10:00:00.000Z', mode: 'always', claims: ['c-1'], work_card: { token: 'd4'.repeat(32), activity_id: 'act-1', registered_at: '2026-12-01T10:00:00.000Z' }, active_at: 1 },
    { token: B, platform: 'ios', kind: 'apns', environment: 'production', key_name: 'Acme iPad', origin: 'local', registered_at: '2026-12-01T11:00:00.000Z', letter_types: ['action_required'] },
    { token: C, platform: 'ios', kind: 'apns', key_name: 'gone-phone', origin: 'relay', registered_at: '2026-12-01T12:00:00.000Z' },
    { token: EXPO, platform: 'ios', kind: 'expo', key_name: 'my-phone', origin: 'relay', registered_at: '2026-01-01T00:00:00.000Z' },
  ],
}
/** The Mac's live quiet holds, as its quiet-state.ts would answer them. */
let macHolds: QuietHold[] = []

/** The Mac's side of a round: its settings (config) and its push rows with its quiet holds, or one kind. */
function macKinds(only?: string): CopyKind<any>[] {
  return copyKinds().filter((k) => (only ? k.kind === only : k.kind === 'push-targets' || k.kind === 'config')).map((k) => ({
    ...k, watch: () => () => {},
    rows: async () => (k.kind === 'config' ? configCopyRows(macConfig).rows : pushTargetRowsOf(macConfig, macHolds)),
  }))
}
const companion: CopyTarget = { id: 'companion', kind: 'companion', label: 'Cloud companion', available: async () => true, post: (payload, opts) => postToCloudReplica(payload, opts) }
const round = async (only?: string) => (await syncCopyKinds(macKinds(only), { targets: () => [companion] })).map((r) => `${r.kind}:${r.action}`)

/** Every call this process made to Expo: none may happen (answered here, never sent out). */
const expoCalls: string[] = []

// The stand-in for Apple (B answers 410 Unregistered).
let apple: AppleStandIn
let seen: AppleStandIn['seen'] = []

let server: HttpServer
let port = 0

async function until<T>(read: () => T | Promise<T>, what: string, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  for (;;) {
    const v = await read()
    if (v) return v as NonNullable<T>
    if (Date.now() > end) throw new Error(`not in time: ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function call(method: 'GET' | 'POST', p: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { Authorization: `Bearer ${T.phone}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await r.text()
  for (const t of TOKENS) expect(text, 'no answer carries a token').not.toContain(t)
  return { status: r.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> }
}

let asks = 0
/** A led ask of a session on the host the companion leads, each of its own task. */
const ledAsk = (what: string) => createApproval({
  what, detail: 'git push origin main (2 commits)', detailRole: 'technical', outsideSwitch: true, untilBack: true,
  requester: { host: 'build-box', taskId: `t-acme-${++asks}`, sessionId: `11111111-2222-4333-8444-5555555555${30 + asks}`, taskTitle: 'Ship the marina build' },
  context: { why: 'The checks passed.', whyFrom: 'asker', summary: 'The checks passed.' },
  led: { host: 'build-box', epoch: 2 },
})

beforeAll(async () => {
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('exp.host')) { expoCalls.push(url); return new Response(JSON.stringify({ data: [] }), { status: 200 }) }
    return realFetch(input, init)
  })
  apple = await startAppleStandIn()
  apple.dead.add(B)
  seen = apple.seen

  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const now = new Date().toISOString()
  await fs.writeFile(path.join(WALNUT_HOME, 'auth.json'), JSON.stringify({ devices: [
    { name: 'my-phone', id: 'd00000000000000c7', tokenHash: sha(T.phone), createdAt: now },
    { name: 'bridge-local', id: 'd00000000000000d8', tokenHash: sha(T.local), createdAt: now, kind: 'machine' },
    // The Mac's own pairing here: what its calls to the companion carry (core/net/companion-request.ts).
    { name: 'acme-mac', id: 'd00000000000000e9', tokenHash: sha(T.mac), createdAt: now },
  ] }), { mode: 0o600 })
  _resetDeviceAuthForTesting()
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  bridgeCfg = { enabled: true, url: `ws://127.0.0.1:${port}/bridge`, token: T.local }
  _resetCloudIngestForTesting()
}, 60_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  await stopServer()
  closeApnsSessions()
  await apple.close()
  for (const [k, v] of Object.entries(env.before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the Mac\'s phone rows on the companion', () => {
  it('a round copies only what a sender reads, at 0600, keyed without the token; the reader flips the origins', async () => {
    expect(bootPolicy('led-ask-ring'), 'a box with lead-approvals rings for its led asks').toBe(true)
    expect(await sendableRows(), 'nothing before the first round').toEqual([])
    expect((await round()).sort()).toEqual(['config:synced', 'push-targets:synced'])
    const file = copyStateFile('push-targets')
    expect(fsSync.statSync(file).mode & 0o777).toBe(0o600)
    const text = fsSync.readFileSync(file, 'utf8')
    for (const banned of ['claims', 'work_card', 'active_at', 'd4'.repeat(32), 'ExponentPushToken', 'letter_types', '"mode"', '"kind"']) expect(text).not.toContain(banned)
    const stored = JSON.parse(text) as { rows: Record<string, Record<string, unknown>> }
    for (const key of Object.keys(stored.rows)) for (const t of TOKENS) expect(key).not.toContain(t)
    const here = await pushTargetsHere()
    expect(here.map((r) => [r.key_name, r.origin]).sort()).toEqual([['Acme iPad', 'relay'], ['gone-phone', 'local'], ['my-phone', 'local']])
    expect(await sendableRows()).toEqual(here)
    expect(here.find((r) => r.key_name === 'Acme iPad')).toMatchObject({ environment: 'production' })
    expect(here.find((r) => r.key_name === 'Acme iPad')).not.toHaveProperty('letter_types')
  })
})

describe('the companion rings for the asks it leads', () => {
  it('a new led ask rings each live phone once; the unpaired one is skipped and the dead one is not pruned here', async () => {
    const configBefore = fsSync.existsSync(CONFIG_FILE) ? fsSync.readFileSync(CONFIG_FILE, 'utf8') : null
    const from = seen.length
    const { approval } = await ledAsk('Push the marina release')
    await until(() => seen.length - from >= 2, 'both live phones rung')
    await pause(300)
    const pushes = seen.slice(from)
    expect(pushes.map((s) => s.path).sort()).toEqual([`/3/device/${A}`, `/3/device/${B}`])
    for (const s of pushes) {
      expect(s.headers['apns-collapse-id']).toBe(approval.id)
      expect(s.body.aps).toMatchObject({ category: 'WALNUT_APPROVAL', 'interruption-level': 'time-sensitive', alert: { title: 'Approve? Push the marina release' } })
      expect(s.body).toMatchObject({ type: 'approval_request', approvalId: approval.id })
    }
    // B came back dead (410) and C belongs to a device the companion no longer pairs: neither is written off here.
    expect(fsSync.existsSync(CONFIG_FILE) ? fsSync.readFileSync(CONFIG_FILE, 'utf8') : null).toBe(configBefore)
    expect((await pushTargetsHere()).length).toBe(3)
    expect(expoCalls, 'the companion never calls Expo').toEqual([])
  })

  it('deliverPush on the companion never posts to Expo, even handed an Expo row', async () => {
    const out = await deliverPush([{ token: EXPO, platform: 'ios', key_name: 'my-phone', origin: 'relay', registered_at: '2026-01-01T00:00:00.000Z' }], { title: 'Approve? Push the marina release', body: 'The checks passed.' })
    expect(out.sent).toBe(0)
    expect(expoCalls).toEqual([])
  })

  it('quiet set on the Mac reaches the companion with the copy: nothing is sent, and nothing is kept for a reminder', async () => {
    macHolds = [{ source: 'user', since: Date.now(), allowPermissions: false }]
    expect(await round('push-targets')).toEqual(['push-targets:synced'])
    try {
      expect((await macQuietHere())?.active).toBe(true)
      const from = seen.length
      await ledAsk('Push the marina docs')
      await pause(600)
      expect(seen.length - from).toBe(0)
      expect(heldPushes()).toEqual({ items: [], count: 0 })
    } finally {
      macHolds = []
      await round('push-targets')
    }
    expect((await macQuietHere())?.active, 'the hold the Mac cleared left with the next round').toBe(false)
  })

  it('a hold ends by its own until on the companion\'s clock; a hold in the companion\'s own quiet.json holds a push too', async () => {
    const until = Date.now() + 60 * 60_000
    macHolds = [{ source: 'plugin:focus', since: Date.now(), until }]
    await round('push-targets')
    try {
      expect((await macQuietHere(Date.now()))?.active).toBe(true)
      expect((await macQuietHere(until + 1))?.active, 'past its until, with no round').toBe(false)
    } finally {
      macHolds = []
      await round('push-targets')
    }
    expect((await macQuietHere())?.active, 'the Mac holds nothing now').toBe(false)
    expect(await quietHoldsPushNow()).toBe(false)
    // A hold set on the companion itself (a plugin, its own toggle): either one holds the push.
    await setQuiet({ source: 'user', allowPermissions: false })
    try {
      expect(await quietHoldsPushNow(), 'the companion\'s own hold').toBe(true)
      // Both at once: still held, and the companion's own hold stays once the Mac's ends.
      macHolds = [{ source: 'plugin:focus', since: Date.now(), until: Date.now() + 60 * 60_000 }]
      await round('push-targets')
      expect(await quietHoldsPushNow()).toBe(true)
      macHolds = []
      await round('push-targets')
      expect(await quietHoldsPushNow()).toBe(true)
    } finally {
      macHolds = []
      await clearQuiet('user')
    }
    expect(await quietHoldsPushNow()).toBe(false)
  })
})

describe('the test push on the companion', () => {
  it('is answered here, never relayed: one silent, active push to each live phone', async () => {
    const from = seen.length
    const r = await call('POST', '/api/push/test', {})
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    // Three APNs rows; C belongs to a phone no longer paired here, so two count.
    expect(r.body.result).toMatchObject({ whenMacAway: false, devices: 2, sent: 1, failed: 1 })
    expect(relayed.filter((a) => a.startsWith('server.push'))).toEqual([])
    const pushes = seen.slice(from)
    expect(pushes.map((s) => s.path).sort()).toEqual([`/3/device/${A}`, `/3/device/${B}`])
    for (const s of pushes) {
      expect(s.headers['apns-collapse-id']).toBe('walnut-push-test')
      expect(s.body.type).toBe('push_test')
      expect(s.body.aps).not.toHaveProperty('sound')
      expect(s.body.aps).toMatchObject({ 'interruption-level': 'active', alert: { title: 'Walnut test notification' } })
      expect(s.body.aps.alert.body).toMatch(/^Sent by the cloud companion at \d\d:\d\d UTC$/)
    }
  })

  it('a second one within 30 s is 429; a test run is 409 and sends nothing', async () => {
    const from = seen.length
    const again = await call('POST', '/api/push/test', {})
    expect([again.status, again.body.error?.code]).toEqual([429, 'rate_limited'])
    const probe = await call('POST', '/api/push/test', {}, { 'x-walnut-test-run': 'probe-1' })
    expect([probe.status, probe.body.error?.code]).toEqual([409, 'test_run'])
    const fromMac = await call('POST', '/api/push/test', { box: 'companion' })
    expect([fromMac.status, fromMac.body.error?.code]).toEqual([400, 'not_the_mac'])
    const badBox = await call('GET', '/api/push/test?box=phone')
    expect([badBox.status, badBox.body.error?.code]).toEqual([400, 'bad_box'])
    expect(seen.length).toBe(from)
  })

  it('the Mac\'s own call (its pairing token and machine proof, as companionRequest sends them) is answered here', async () => {
    const r = await call('GET', '/api/push/test', undefined, { Authorization: `Bearer ${T.mac}`, [MACHINE_PROOF_HEADER]: T.local })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ from: 'the cloud companion', configured: true, devices: 2, canSendNow: true })
  })

  it('when the Mac is away: refused before the Mac was heard; then sent once the Mac is away and its quiet lets it, with its result kept', async () => {
    const leader = (await getBackupLeader())!
    expect(leader.status().primaryHeard).toBe(false)
    const early = await call('POST', '/api/push/test', { whenMacAway: true })
    expect([early.status, early.body.error?.code]).toEqual([409, 'mac_never_heard'])
    leader.noteHeartbeat({ backup: true })
    const asked = await call('POST', '/api/push/test', { whenMacAway: true })
    expect(asked.status, JSON.stringify(asked.body)).toBe(200)
    expect(asked.body.pending.expiresAt).toBeTruthy()
    const from = seen.length
    expect(await checkPendingPushTest()).toBe('waiting')
    // The Mac set quiet before it went away.
    macHolds = [{ source: 'user', since: Date.now() }]
    await round('push-targets')
    await pause(700)
    // `primaryHeard` stays true for the life of the process: the check reads the takeover window.
    expect(leader.status().primaryHeard).toBe(true)
    expect(await checkPendingPushTest(), 'away, but quiet would drop it: it waits').toBe('waiting')
    expect((await call('GET', '/api/push/test')).body.pending, 'what it waits for is shown').toMatchObject({ heldBy: 'quiet mode is on' })
    expect(seen.length).toBe(from)
    macHolds = []
    await round('push-targets')
    expect(await checkPendingPushTest()).toBe('sent')
    expect(await checkPendingPushTest()).toBe('none')
    const pushes = seen.slice(from)
    expect(pushes).toHaveLength(2)
    for (const s of pushes) {
      expect(s.body.aps).toMatchObject({ 'interruption-level': 'passive' })
      expect(s.body.aps).not.toHaveProperty('sound')
      expect(s.body.aps.alert.body).toMatch(/^Sent by the cloud companion at \d\d:\d\d UTC while the Mac was away$/)
    }
    const report = await call('GET', '/api/push/test')
    expect(report.status).toBe(200)
    expect(report.body).toMatchObject({ configured: true, devices: 2, canSendNow: true, pending: null, macAway: true, primaryHeard: true, backupAllowed: true })
    expect(report.body.last).toMatchObject({ whenMacAway: true, sent: 1, failed: 1, devices: 2, backupAllowed: true })
    expect(report.body.last.primaryLastSeenAt).toBeTruthy()
    const kept = JSON.parse(fsSync.readFileSync(path.join(WALNUT_HOME, 'local', 'push-test.json'), 'utf8'))
    expect(kept).toMatchObject({ pending: null, last: { whenMacAway: true, sent: 1 } })
  })

  it('a request older than 24 h expires unsent, and its result says the hold it waited for', async () => {
    const asked = await call('POST', '/api/push/test', { whenMacAway: true })
    expect(asked.status).toBe(200)
    const from = seen.length
    // The Mac is away (no heartbeat since the test above) and its quiet holds the whole day.
    macHolds = [{ source: 'user', since: Date.now() }]
    await round('push-targets')
    try {
      expect(await checkPendingPushTest()).toBe('waiting')
      expect(await checkPendingPushTest(Date.now() + 25 * 60 * 60_000)).toBe('expired')
    } finally {
      macHolds = []
      await round('push-targets')
    }
    expect(await checkPendingPushTest()).toBe('none')
    expect(seen.length).toBe(from)
    const report = await call('GET', '/api/push/test')
    expect(report.body.pending).toBeNull()
    expect(report.body.last).toMatchObject({ whenMacAway: true, sent: 0 })
    expect(report.body.last.reason).toContain('(quiet mode is on)')
  })
})

describe('the companion uses its copy only while it is the Mac\'s word now', () => {
  it('the Mac\'s switch read off in its settings copy: the rows still held are not used', async () => {
    expect((await pushTargetsHere()).length).toBe(3)
    const saved = macConfig.experimental
    macConfig.experimental = {}
    try {
      // Only the settings arrive: a Mac whose build no longer sends the push-targets kind.
      expect(await round('config')).toEqual(['config:synced'])
      const kept = JSON.parse(fsSync.readFileSync(copyStateFile('push-targets'), 'utf8')) as { rows: Record<string, unknown> }
      expect(Object.keys(kept.rows).length).toBeGreaterThan(0)
      expect(await pushTargetsHere()).toEqual([])
      expect(await sendableRows()).toEqual([])
      expect((await call('GET', '/api/push/test')).body).toMatchObject({ devices: 0, canSendNow: false, reason: NO_ROWS_WORDS.switch_off })
    } finally {
      macConfig.experimental = saved
      await round()
    }
    expect((await pushTargetsHere()).length).toBe(3)
  })

  it('no copy of the Mac\'s settings (that copy turned off for the companion): it rings nobody, and says which copy to turn on', async () => {
    const file = copyStateFile('config')
    const kept = fsSync.readFileSync(file, 'utf8')
    fsSync.rmSync(file)
    _resetConfigCopyForTesting()
    try {
      expect(await pushTargetsHere()).toEqual([])
      const report = await call('GET', '/api/push/test')
      expect(report.body).toMatchObject({ devices: 0, canSendNow: false, reason: NO_ROWS_WORDS.no_settings })
      expect(report.body.reason).toContain('"Settings and speech vocabulary"')
      // The result of a test sent now says the same.
      _resetPushTestForTesting()
      const from = seen.length
      const now = await call('POST', '/api/push/test', {})
      expect(now.body).toMatchObject({ ok: false, result: { sent: 0, devices: 0, reason: NO_ROWS_WORDS.no_settings } })
      expect(seen.length).toBe(from)
    } finally {
      fsSync.writeFileSync(file, kept, { mode: 0o600 })
      _resetConfigCopyForTesting()
    }
    expect((await pushTargetsHere()).length).toBe(3)
  })

  it('a copy the Mac stopped sending reads as none once its settings arrive 15 minutes after it', async () => {
    const file = copyStateFile('push-targets')
    const kept = JSON.parse(fsSync.readFileSync(file, 'utf8')) as Record<string, unknown>
    fsSync.writeFileSync(file, JSON.stringify({ ...kept, at: Date.now() - PUSH_TARGETS_STALE_MS - 60_000 }), { mode: 0o600 })
    _resetPushTargetsCopyForTesting()
    try {
      expect(await pushTargetsHere()).toEqual([])
      const report = await call('GET', '/api/push/test')
      expect(report.body).toMatchObject({ devices: 0, canSendNow: false, reason: NO_ROWS_WORDS.stale })
    } finally {
      fsSync.writeFileSync(file, JSON.stringify(kept), { mode: 0o600 })
      _resetPushTargetsCopyForTesting()
    }
    expect((await pushTargetsHere()).length).toBe(3)
  })
})

describe('the copy follows the Mac\'s rows', () => {
  it('two revokes of three leave in one round, without a confirm', async () => {
    const all = macConfig.push_tokens as Array<Record<string, unknown>>
    macConfig.push_tokens = all.filter((r) => r.token === B)
    expect(await round('push-targets')).toEqual(['push-targets:synced'])
    expect((await pushTargetsHere()).map((r) => r.key_name)).toEqual(['Acme iPad'])
    macConfig.push_tokens = all
  })

  it('the experiment turned off on the Mac empties the copy in one round; the companion then sends nothing', async () => {
    macConfig.experimental = {}
    expect(await round('push-targets')).toEqual(['push-targets:synced'])
    expect(await pushTargetsHere()).toEqual([])
    const from = seen.length
    await ledAsk('Push the late build')
    await pause(400)
    expect(seen.length).toBe(from)
    const report = await call('GET', '/api/push/test')
    // The settings copy still reads the switch on (only push-targets went this round): the rows are simply none.
    expect(report.body).toMatchObject({ devices: 0, canSendNow: false, reason: NO_ROWS_WORDS.in_use })
    expect(expoCalls).toEqual([])
  })
})
