/**
 * The person reads and answers an ask of the Mac's own on the cloud companion while the Mac is away
 * (src/core/approvals/mac-asks-away.ts), on a real CLOUD_MODE server with the `lead-approvals`
 * capability. The Mac's side is its round of the `open-asks` and `config` copy kinds over the real
 * /bridge/replica door, and its drain of the real /bridge/journal door; the asks are made up here.
 *
 * The class this file keeps out: an ask made on the Mac a moment before it went to
 * sleep, opened from its push on the phone. Reading it and every Approve answered 503, so the yes
 * was not kept anywhere and had to be given again once the Mac was back.
 *
 * What the Mac does with the record: tests/core/approvals/mac-asks-away-handback.test.ts.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-mac-asks-away-cloud', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = process.env.WALNUT_CAPABILITIES
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  return { before }
})

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
vi.mock('../../../src/web/routes/v1-control-relay.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/web/routes/v1-control-relay.js')>()),
  callPrimaryControl: async () => ({ ok: false, failure: { kind: 'bridge_offline', message: 'No live bridge', notSent: true } }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { getSelfCallToken } from '../../../src/lib/self-api-root.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { _resetDeviceAuthForTesting } from '../../../src/core/device-auth.js'
import { _resetCloudIngestForTesting, postToCloudReplica } from '../../../src/core/cloud-ingest.js'
import { copyKinds } from '../../../src/core/replication/kinds/index.js'
import { syncCopyKinds, type CopyKind, type CopyTarget } from '../../../src/core/replication/kinds/copy-kind.js'
import { copyStateFile } from '../../../src/core/replication/kinds/gate.js'
import { openAskRowsOf } from '../../../src/core/replication/kinds/open-asks.js'
import { configCopyRows } from '../../../src/core/replication/config-allowlist.js'
import { ackCompanionJournal, companionJournalRecords, drainCompanionJournal } from '../../../src/core/companion-journal.js'
import { createApproval, getApproval, viewOf, waitApproval } from '../../../src/core/approvals/store.js'
import { proofsOf } from '../../../src/core/approvals/supersedes.js'
import { supersedesProofOf } from '../../../src/core/approvals/cli-token.js'
import { holdLedAsk } from '../../../src/core/approvals/relay-proof.js'
import { ledAsksFile } from '../../../src/core/approvals/led-asks.js'
import { approvalDigest } from '../../../src/core/approvals/digest.js'
import { LEADER_OWNS_WORDS } from '../../../src/web/routes/approvals-led.js'
import { macAskAnswersAcked, _resetMacAsksAwayForTesting } from '../../../src/core/approvals/mac-asks-away.js'
import type { ApprovalRecord } from '../../../src/core/approvals/types.js'

const sha = (t: string) => crypto.createHash('sha256').update(t, 'utf-8').digest('hex')
const T = { local: crypto.randomBytes(16).toString('hex'), phone: crypto.randomBytes(16).toString('hex') }
const HOST = 'build-box'
const TASK = 't-acme-release'
const SID = '11111111-2222-4333-8444-555555555561'
const WHAT = 'Push the marina release'
const DETAIL = 'git push origin main (2 commits)'

let n = 0
/** An ask as the Mac's store keeps it, with the wait token its command holds. */
function macAsk(over: Partial<ApprovalRecord> = {}): { rec: ApprovalRecord; token: string } {
  const id = `apr-MacAsk${String(++n).padStart(6, '0')}`
  const createdAt = new Date(Date.now() - 60_000).toISOString()
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString()
  const token = crypto.randomBytes(24).toString('base64url')
  // A single-use ask's detail is its envelope, as the store makes it.
  const detail = over.singleUse ? JSON.stringify({ version: 'walnut-single-use-v1', sessionId: SID, taskId: TASK, host: HOST, nonce: 'ab'.repeat(32), context: DETAIL }) : DETAIL
  const base = { id, what: WHAT, detail, mode: 'tap' as const, createdAt, expiresAt }
  return {
    token,
    rec: {
      ...base, digest: approvalDigest({ ...base, host: HOST, taskId: TASK }), status: 'pending', waitTokenHash: sha(token), askKeyHash: sha(`k-${n}`),
      untilBack: true, outsideSwitch: true, requester: { host: HOST, taskId: TASK, sessionId: SID, taskTitle: 'Ship the marina build', identity: 'verified' },
      context: { why: 'The checks passed.', whyFrom: 'asker' }, ...over,
    },
  }
}

const mac = { asks: [] as ApprovalRecord[], on: true }
/** The Mac's side of a round, in the order its own list has. */
function macKinds(only?: string): CopyKind<any>[] {
  return copyKinds().filter((k) => (only ? k.kind === only : k.kind === 'open-asks' || k.kind === 'config')).map((k) => ({
    ...k, watch: () => () => {},
    rows: async () => (k.kind === 'config' ? configCopyRows({ experimental: { companion_owns_asks: mac.on } }).rows
      : mac.on ? openAskRowsOf(mac.asks, { view: viewOf, proofs: proofsOf }, Date.now()) : []),
  }))
}
const companion: CopyTarget = { id: 'companion', kind: 'companion', label: 'Cloud companion', available: async () => true, post: (payload, opts) => postToCloudReplica(payload, opts) }
const round = async (only?: string) => (await syncCopyKinds(macKinds(only), { targets: () => [companion] })).map((r) => `${r.kind}:${r.action}`)

let server: HttpServer
let port = 0

async function call(method: 'GET' | 'POST', p: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`http://127.0.0.1:${port}/api/v1${p}`, {
    method, headers: { Authorization: `Bearer ${T.phone}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await r.text()
  return { status: r.status, text, body: (text ? JSON.parse(text) : {}) as Record<string, any> }
}
const read = (id: string, headers?: Record<string, string>) => call('GET', `/approvals/${id}`, undefined, headers)
const list = async (q = '') => (await call('GET', `/approvals${q}`)).body.approvals.map((a: { id: string }) => a.id) as string[]
/** The phone's tap, as the app sends it: the digest of the request it showed. */
const tap = (a: { id: string; digest: string }, decision: string, headers?: Record<string, string>) =>
  call('POST', `/approvals/${a.id}/answer`, { decision, digest: a.digest, device: { name: 'My phone', kind: 'iphone' } }, headers)
const answersKept = () => companionJournalRecords().filter((r) => r.kind === 'approval-answer') as unknown as Array<Record<string, any>>

/** The same step asked again on the companion while it leads the asking host. */
const askedAgain = (x: ApprovalRecord, proof: string, over: { what?: string; taskId?: string } = {}) => createApproval({
  what: over.what ?? WHAT, detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true,
  requester: { host: HOST, taskId: over.taskId ?? TASK, sessionId: SID, identity: 'verified' }, led: { host: HOST, epoch: 2 }, supersedes: { id: x.id, proof },
})

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const now = new Date().toISOString()
  await fs.writeFile(path.join(WALNUT_HOME, 'auth.json'), JSON.stringify({ devices: [
    { name: 'my-phone', id: 'd00000000000000c7', tokenHash: sha(T.phone), createdAt: now },
    { name: 'bridge-local', id: 'd00000000000000d8', tokenHash: sha(T.local), createdAt: now, kind: 'machine' },
  ] }), { mode: 0o600 })
  _resetDeviceAuthForTesting()
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  bridgeCfg = { enabled: true, url: `ws://127.0.0.1:${port}/bridge`, token: T.local }
  _resetCloudIngestForTesting()
  // The companion's own switch; the Mac's comes with its settings copy (mac.on).
  await updateConfig({ experimental: { companion_owns_asks: true } })
}, 60_000)

afterAll(async () => {
  await stopServer()
  if (env.before === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.before
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** What a Mac that takes these answers names in its drain, and one from before they existed. */
const NEW_MAC = ['approval-state', 'approval-answer', 'task-fields']
const OLD_MAC = ['approval-state', 'task-fields']

beforeEach(async () => {
  const { records } = await drainCompanionJournal(NEW_MAC)
  if (records.length) await ackCompanionJournal(records.map((r) => r.seq))
  _resetMacAsksAwayForTesting()
  await fs.rm(ledAsksFile(), { force: true })
  Object.assign(mac, { asks: [], on: true })
  await round()
})

describe('an ask of the Mac\'s, the Mac away', () => {
  it('the phone opens it and approves it with the installed app\'s own calls; the answer is kept for the Mac, once', async () => {
    const { rec, token } = macAsk({ singleUse: true })
    mac.asks = [rec]
    expect((await round()).sort()).toEqual(['config:unchanged', 'open-asks:synced'])

    // The push's tap: the app reads the ask, whole. No hash of a token, and no proof, crosses.
    const opened = await read(rec.id)
    expect(opened.status, opened.text).toBe(200)
    expect(opened.body.approval).toMatchObject({ id: rec.id, status: 'pending', what: WHAT, digest: rec.digest, requester: { taskTitle: 'Ship the marina build' } })
    for (const secret of [rec.waitTokenHash, rec.askKeyHash!, proofsOf(rec)[0]!]) expect(opened.text).not.toContain(secret)
    expect(await list()).toEqual([rec.id])

    const before = Date.now()
    const yes = await tap(rec, 'approve')
    expect(yes.status, yes.text).toBe(200)
    expect(yes.body).toMatchObject({ waitsForMac: true, approval: { id: rec.id, status: 'approved', waitsForMac: true, answer: { decision: 'approve', mode: 'tap', device: { name: 'my-phone. It runs when your Mac is back', kind: 'iphone' } } } })
    // What the installed app writes of it (ios-native ApprovalSheet endLine: "Approved on <device>").
    expect(`Approved on ${yes.body.approval.answer.device.name}`).toBe('Approved on my-phone. It runs when your Mac is back')
    expect(answersKept()).toHaveLength(1)
    expect(answersKept()[0]).toMatchObject({ approvalId: rec.id, decision: 'approve', digest: rec.digest, device: { name: 'my-phone', kind: 'iphone' } })
    expect(answersKept()[0]!.madeAt).toBeGreaterThanOrEqual(before)

    // A second and a third press: told it is approved, and nothing more is kept.
    for (let i = 0; i < 2; i++) {
      const r = await tap(rec, 'approve')
      expect([r.status, r.body.code]).toEqual([409, 'already_approved'])
    }
    expect(answersKept()).toHaveLength(1)
    expect((await read(rec.id)).body.approval.status).toBe('approved')
    expect(await list(), 'off the list of what waits on him').toEqual([])
    expect(await list('?status=all')).toEqual([rec.id])

    // Its command gets nothing here: only the Mac's store takes its token.
    for (const op of ['wait', 'consume', 'cancel']) {
      const r = await call('POST', `/approvals/${rec.id}/${op}`, { token, digest: rec.digest, detail: DETAIL })
      expect(r.status, op).toBe(503)
      expect(r.body.code, op).toBe('leader_only')
    }
  })

  it('he approves, then denies it before the Mac is back: the no counts, and the yes is handed to the Mac as taken back', async () => {
    const { rec } = macAsk()
    mac.asks = [rec]
    await round()
    expect((await tap(rec, 'approve')).status).toBe(200)
    // A drain that got no further than reading the journal holds the yes: it changes nothing here.
    expect((await drainCompanionJournal(NEW_MAC)).records.map((r) => [r.decision, r.withdrawn])).toEqual([['approve', undefined]])
    const no = await tap(rec, 'deny')
    expect(no.status, no.text).toBe(200)
    expect(no.body.approval).toMatchObject({ status: 'denied', answer: { decision: 'deny', device: { name: 'my-phone' } } })
    expect((await read(rec.id)).body.approval.status).toBe('denied')
    expect((await drainCompanionJournal(NEW_MAC)).records.map((r) => [r.decision, r.withdrawn, r.changesYes])).toEqual([['approve', true, undefined], ['deny', undefined, true]])
    // The no stays: a yes after it is refused, as anywhere, and so is another no.
    for (const more of ['approve', 'deny']) expect((await tap(rec, more)).body.code).toBe('already_denied')
    expect(answersKept()).toHaveLength(2)
  })

  it('a no first stays a no: a yes after it is refused', async () => {
    const { rec } = macAsk()
    mac.asks = [rec]
    await round()
    await tap(rec, 'deny')
    expect((await tap(rec, 'approve')).body.code).toBe('already_denied')
    expect(answersKept().map((a) => a.decision)).toEqual(['deny'])
  })

  it('several taps at once: one yes at most, and a no among them has the last word', async () => {
    const { rec } = macAsk()
    mac.asks = [rec]
    await round()
    const got = await Promise.all([tap(rec, 'approve'), tap(rec, 'deny'), tap(rec, 'approve')])
    expect(got[1]!.status, 'his no is always taken').toBe(200)
    expect(answersKept().filter((a) => a.decision === 'approve').length).toBeLessThanOrEqual(1)
    expect(answersKept().at(-1)!.decision).toBe('deny')
    expect((await read(rec.id)).body.approval.status).toBe('denied')
  })

  it('a deny is kept as a deny; an answer to another request than the ask is refused', async () => {
    const { rec } = macAsk()
    mac.asks = [rec]
    await round()
    const other = await tap({ id: rec.id, digest: sha('another request') }, 'approve')
    expect([other.status, other.body.code]).toEqual([409, 'changed'])
    expect((await tap(rec, 'maybe')).status).toBe(400)
    expect(answersKept()).toEqual([])
    expect((await tap(rec, 'deny')).body.approval.status).toBe('denied')
    expect(answersKept()[0]).toMatchObject({ approvalId: rec.id, decision: 'deny' })
    expect((await read(rec.id)).body.approval.answer.device.name, 'a no runs nothing, now or later').toBe('my-phone')
  })

  it('a yes that needs the master password stays the Mac\'s to take; a no is kept', async () => {
    const { rec } = macAsk({ needsPasswords: true })
    mac.asks = [rec]
    await round()
    const yes = await tap(rec, 'approve')
    expect([yes.status, yes.body.code]).toEqual([401, 'master_password_needed'])
    expect(answersKept()).toEqual([])
    expect((await tap(rec, 'deny')).status).toBe(200)
  })

  it('only the person: a session, an agent\'s client and a host\'s caller neither read nor answer it', async () => {
    const { rec } = macAsk()
    mac.asks = [rec]
    await round()
    for (const headers of [{ 'x-walnut-caller-sid': SID }, { 'x-walnut-caller-kind': 'automation' }] as Record<string, string>[]) {
      const r = await read(rec.id, headers)
      expect(r.status).toBe(503)
      expect(r.text).not.toContain(WHAT)
      // Nor does the list tell one of it.
      const l = await call('GET', '/approvals', undefined, headers)
      expect(l.status).toBe(200)
      expect(l.text).not.toContain(rec.id)
      expect(l.text).not.toContain(WHAT)
      const a = await tap(rec, 'approve', headers)
      expect([a.status, a.body.code]).toEqual([403, 'human_only'])
    }
    expect(answersKept()).toEqual([])
  })

  it('no copy of the ask, or a Mac that would not take the answer: refused as before, and nothing is kept', async () => {
    const { rec } = macAsk()
    const refused = { error: LEADER_OWNS_WORDS, code: 'leader_only', owner: 'leader' }
    for (const r of [await read(rec.id), await tap(rec, 'approve')]) expect([r.status, r.body]).toEqual([503, refused])
    mac.asks = [rec]
    await round()
    await drainCompanionJournal(OLD_MAC)
    const r = await tap(rec, 'approve')
    expect([r.status, r.body]).toEqual([503, refused])
    expect(answersKept()).toEqual([])
    expect((await read(rec.id)).body.approval.status, 'still his to answer').toBe('pending')
  })

  it('the switch turned off on the Mac: the copy goes and the routes answer as before; an answer already given stays for the Mac', async () => {
    const { rec } = macAsk()
    mac.asks = [rec]
    await round()
    expect((await tap(rec, 'approve')).status).toBe(200)
    mac.on = false
    await round()
    expect((await read(rec.id)).status).toBe(503)
    expect((await drainCompanionJournal(NEW_MAC)).records.map((r) => [r.kind, r.approvalId])).toEqual([['approval-answer', rec.id]])
  })

  it('the answer the Mac took shows until the copy says what the ask is now', async () => {
    const { rec } = macAsk()
    mac.asks = [rec]
    await round()
    await tap(rec, 'approve')
    const { records } = await drainCompanionJournal(NEW_MAC)
    await ackCompanionJournal(records.map((r) => r.seq))
    expect(answersKept()).toEqual([])
    const taken = (await read(rec.id)).body.approval
    expect(taken.status, 'never open again between the ack and the next round').toBe('approved')
    expect([taken.waitsForMac, taken.answer.device.name], 'the Mac has it: it waits for nothing').toEqual([undefined, 'my-phone'])
    // The Mac's round after it: the ask waits no more, so it left the copy.
    mac.asks = [{ ...rec, status: 'approved' }]
    await round()
    expect(await list('?status=all')).toEqual([])
    // A Mac that could not record it still says the ask waits: he can answer it again.
    mac.asks = [rec]
    await round()
    macAskAnswersAcked([{ approvalId: rec.id, decision: 'approve', digest: rec.digest, device: { name: 'my-phone', kind: 'iphone' }, madeAt: 1 }], Date.now() - 5_000)
    expect((await read(rec.id)).body.approval.status).toBe('pending')
  })

  it('the copy holds only the person\'s open asks, at 0600, and never a token\'s hash', async () => {
    const open = macAsk().rec
    mac.asks = [open, macAsk({ status: 'denied' }).rec, macAsk({ testRun: 'made-up-run' }).rec, macAsk({ expiresAt: new Date(Date.now() - 1000).toISOString() }).rec]
    await round()
    const file = copyStateFile('open-asks')
    expect(fsSync.statSync(file).mode & 0o777).toBe(0o600)
    const text = fsSync.readFileSync(file, 'utf8')
    expect(Object.keys((JSON.parse(text) as { rows: object }).rows)).toEqual([open.id])
    expect(text).not.toContain(open.waitTokenHash)
    expect(text).not.toContain(open.askKeyHash)
  })
})

describe('the same step asked again on the companion meanwhile', () => {
  it('a proven one stands in the list for the Mac\'s, and his answer to the Mac\'s decides it: one tap, one yes', async () => {
    const { rec, token } = macAsk()
    mac.asks = [rec]
    await round()
    const y = (await askedAgain(rec, supersedesProofOf(token))).approval
    expect(await list(), 'one card for one step').toEqual([y.id])
    // The push he opens is the Mac's own ask.
    const yes = await tap(rec, 'approve')
    expect(yes.status, yes.text).toBe(200)
    expect(yes.body.approval).toMatchObject({ id: rec.id, status: 'approved' })
    expect(await getApproval(y.id)).toMatchObject({ status: 'approved', answer: { decision: 'approve', device: { name: 'my-phone', kind: 'iphone' } } })
    // The Mac hears it for its own ask too: a command that never heard of the new one waits on that (one use of the two: supersedes.ts).
    expect(answersKept().map((a) => [a.approvalId, a.decision])).toEqual([[rec.id, 'approve']])
    expect((await read(rec.id)).body.approval.status).toBe('approved')
    expect((await tap(rec, 'approve')).body.code).toBe('already_approved')
  })

  it('he approves, then denies: the new ask that got his yes loses it, unless its command took it', async () => {
    const { rec, token } = macAsk({ singleUse: true })
    mac.asks = [rec]
    await round()
    const y = (await askAgain(rec, token)).body
    await tap(rec, 'approve')
    expect((await tap(rec, 'deny')).status).toBe(200)
    // Its command, if it hears of the new one yet, reads his no.
    expect(await getApproval(y.approval.id)).toMatchObject({ status: 'canceled', deniedElsewhere: true })
    expect((await read(rec.id)).body.approval.status).toBe('denied')
    // Asked once more, that ask is made with his no.
    expect((await askAgain(rec, token)).body.approval?.status).toBe('denied')
    expect(await list()).toEqual([])

    const { rec: rec2, token: token2 } = macAsk()
    mac.asks = [rec2]
    await round()
    const y2 = await askedAgain(rec2, supersedesProofOf(token2))
    await tap(rec2, 'approve')
    await waitApproval(y2.approval.id, y2.waitToken, 0)
    expect((await tap(rec2, 'deny')).body.code).toBe('already_approved')
    expect((await getApproval(y2.approval.id))?.status).toBe('approved')
  })

  it('he answers the new one from his list before its command heard of it: the Mac\'s ask gets the same answer', async () => {
    const { rec, token } = macAsk()
    mac.asks = [rec]
    await round()
    const y = (await askedAgain(rec, supersedesProofOf(token))).approval
    expect((await tap(y, 'approve')).status).toBe(200)
    expect(answersKept().map((a) => [a.approvalId, a.decision, a.digest])).toEqual([[rec.id, 'approve', rec.digest]])
  })

  it('its command waits on the new one: his answer is that ask\'s alone, and nothing waits for the Mac', async () => {
    const { rec, token } = macAsk()
    mac.asks = [rec]
    await round()
    const y = await askedAgain(rec, supersedesProofOf(token))
    await waitApproval(y.approval.id, y.waitToken, 0)
    const yes = await tap(rec, 'approve')
    expect(yes.status, yes.text).toBe(200)
    expect(yes.body.waitsForMac).toBeUndefined()
    expect((await getApproval(y.approval.id))?.status).toBe('approved')
    expect(answersKept()).toEqual([])
  })

  it('the tap and the asking again at the same moment: one answer for both, and nothing is left to ask', async () => {
    for (let i = 0; i < 6; i++) {
      const { rec, token } = macAsk({ singleUse: true })
      mac.asks = [rec]
      await round()
      const both = [() => tap(rec, 'approve'), () => askAgain(rec, token)]
      const got = await Promise.all((i % 2 ? both.reverse() : both).map((f) => f()))
      expect(got.map((g) => g.status), JSON.stringify(got.map((g) => g.body))).toEqual([200, 200])
      expect(await list()).toEqual([])
    }
  })

  /** The command's own request, as the backup gateway relays it while this box leads the host (relay-proof.ts holdLedAsk). */
  const askAgain = async (x: ApprovalRecord, token: string, over: Record<string, unknown> = {}) => {
    const proof = holdLedAsk({ v: 1, verified: true, pid: 4242 }, SID, HOST, 2, { taskId: TASK })!
    const r = await fetch(`http://127.0.0.1:${port}/api/v1/approvals`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${getSelfCallToken()}`, 'x-walnut-origin': `host:${HOST}`, 'x-walnut-caller-sid': SID, 'x-walnut-caller-proof': proof, 'content-type': 'application/json' },
      body: JSON.stringify({ what: WHAT, detail: DETAIL, single_use: true, supersedes: x.id, supersedes_proof: supersedesProofOf(token), ...over }),
    })
    return { status: r.status, body: await r.json() as Record<string, any> }
  }

  it.each(['approve', 'deny'] as const)('he answered the Mac\'s first (%s), then its command asked the step again: that ask is made with his answer, once', async (decision) => {
    const { rec, token } = macAsk({ singleUse: true })
    mac.asks = [rec]
    await round()
    expect((await tap(rec, decision)).status).toBe(200)
    const status = decision === 'approve' ? 'approved' : 'denied'
    const y = await askAgain(rec, token)
    expect(y.status, JSON.stringify(y.body)).toBe(200)
    expect(y.body.approval).toMatchObject({ status })
    expect(await getApproval(y.body.approval.id)).toMatchObject({ status, supersedes: rec.id, answer: { decision, device: { name: 'my-phone', kind: 'iphone' } } })
    expect(await list(), 'he is not asked the step a second time').toEqual([])
    // The command run once more is another step: one tap let one through.
    const later = await askAgain(rec, token)
    if (decision === 'approve') {
      expect(later.body.approval, JSON.stringify(later.body)).toMatchObject({ status: 'pending' })
      expect(await list()).toEqual([later.body.approval.id])
    } else {
      // A step he denied is not put before him again (single-use-fence.ts).
      expect(later.status, JSON.stringify(later.body)).toBeGreaterThanOrEqual(400)
      expect(await list()).toEqual([])
    }
  })

  it('two copies of the command ask again at once: his one yes is given to one of them', async () => {
    const { rec, token } = macAsk({ singleUse: true })
    mac.asks = [rec]
    await round()
    await tap(rec, 'approve')
    await Promise.all([askAgain(rec, token), askAgain(rec, token)])
    const { approvals } = JSON.parse(await fs.readFile(ledAsksFile(), 'utf8')) as { approvals: ApprovalRecord[] }
    expect(approvals.filter((a) => a.status === 'approved')).toHaveLength(1)
  })

  it.each([
    ['a proof of no token of it', () => 'ab'.repeat(32), {}],
    ['another step', (token: string) => supersedesProofOf(token), { what: 'Rotate the marina key' }],
    ['another task', (token: string) => supersedesProofOf(token), { taskId: 't-acme-other' }],
  ] as Array<[string, (token: string) => string, { what?: string; taskId?: string }]>)('a mere claim (%s) hides nothing and takes no answer meant for the Mac\'s', async (_name, proof, over) => {
    const { rec, token } = macAsk()
    mac.asks = [rec]
    await round()
    const y = (await askedAgain(rec, proof(token), over)).approval
    expect((await list()).sort()).toEqual([rec.id, y.id].sort())
    expect((await tap(rec, 'approve')).status).toBe(200)
    expect((await getApproval(y.id))?.status).toBe('pending')
    expect(answersKept().map((a) => a.approvalId)).toEqual([rec.id])
  })
})
