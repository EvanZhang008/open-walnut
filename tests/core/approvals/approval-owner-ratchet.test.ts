/**
 * One owner per approval, for its whole life (src/core/approvals/approval-owner.ts, led-asks.ts).
 *
 * The class this guards: "an approvals route or op is served by exactly one store". Two stores
 * make asks (the leader's, and a box that keeps the asks of a host it leads), and a yes spent in
 * the wrong one, or in both, lets a step run twice. So:
 *
 *   1. the owner is read from the id's shape by one function, and nothing else in the source
 *      reads or writes that shape;
 *   2. the leader never mints a led ask's shape, and a box that keeps led asks mints nothing else;
 *   3. every approvals route answers by the one owner rule, on the leader, on a box that keeps led
 *      asks, and on a follower that does not: a route added later is red here until it is listed;
 *   4. every approvals op is one the backup gateway takes by that rule, or never takes;
 *   5. the leader's asks never carry `ring: false` (presence is always asked of an ask that rings).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('approval-owner-ratchet'))

/** Which server this process is, switched per case. */
const box = vi.hoisted(() => ({ follower: false, capability: false, experiment: false, seenAt: 1_000 }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/server-role.js')>()),
  isFollower: () => box.follower,
  leaderAnswers: () => !box.follower,
}))
vi.mock('../../../src/core/approvals/led-asks.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/approvals/led-asks.js')>()),
  ledAsksBox: () => box.capability,
  takesLedAsks: async () => box.capability && box.experiment,
  ledAsksSwitchOn: async () => box.experiment,
  // "He did something since": a paired device asked this box long ago, unless a case says otherwise.
  ledActivity: async () => ({ lastSeenAt: box.seenAt, streaming: false }),
}))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { approvalIdFor, ownerOfApprovalId } from '../../../src/core/approvals/approval-owner.js'
import { ApprovalError, createApproval, listApprovals } from '../../../src/core/approvals/store.js'
import { _setFenceDepsForTest, fenceRefusal } from '../../../src/core/approvals/single-use-fence.js'
import type { ApprovalRecord, ApprovalsFile } from '../../../src/core/approvals/types.js'
import { approvalsV1Router } from '../../../src/web/routes/approvals-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { ownAskCall } from '../../../src/web/v1-forward/policy.js'
import { createV1Forward, type PrimarySnapshot } from '../../../src/web/v1-forward/proxy.js'
import { createBackupGateway, LEADER_OPS, type BackupGatewayDeps, type GatewayRequestFrame } from '../../../src/core/leader/backup-gateway.js'
import { LED_ASK_OPS } from '../../../src/core/leader/led-asks-gateway.js'
import type { BackupLeader } from '../../../src/core/leader/backup-leader.js'
import { NO_ANSWER_NOW_CODES, opFailure } from '../../../src/lib/wait-through-restart.js'
import { loadSources } from '../../helpers/source-files.js'
import '../../../src/ops/approvals.js'
import { opNames } from '../../../src/ops/registry.js'

const ROOT = path.resolve(__dirname, '../../..')
const MAC_ID = 'apr-Ab3_xYz09-Qw'
const LED_ID = 'apr-C1Ab3_xYz09-QwErTy'

function asLeader(): void { Object.assign(box, { follower: false, capability: false, experiment: false }) }
function asLedBox(): void { Object.assign(box, { follower: true, capability: true, experiment: true }) }

beforeEach(async () => {
  asLeader()
  box.seenAt = 1_000
  _setFenceDepsForTest({ activity: async (now) => ({ lastSeenAt: now, streaming: false }) })
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

describe('the id\'s shape names the owner', () => {
  it('a led ask is 22 characters with C1 after the prefix; every other id is the leader\'s', () => {
    expect(MAC_ID).toHaveLength(16)
    expect(LED_ID).toHaveLength(22)
    expect(ownerOfApprovalId(MAC_ID)).toBe('mac')
    expect(ownerOfApprovalId(LED_ID)).toBe('companion')
    for (const id of ['', 'apr-', 'apr-C1', 'apr-C1Ab3_xYz09-QwErT', 'apr-C1Ab3_xYz09-QwErTyU', 'apr-c1Ab3_xYz09-QwErTy', 'apr-XXAb3_xYz09-QwErTy',
      'xyz-C1Ab3_xYz09-QwErTy', 'apr-C1Ab3_xYz09 QwErTy', 'apr-C1Ab3_xYz09/QwErTy', undefined, null, 22, { length: 22 }]) {
      expect(ownerOfApprovalId(id), String(id)).toBe('mac')
    }
  })

  it('each owner\'s ids are made only in its own shape, and both pass the CLI\'s and the app\'s id checks', () => {
    const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    for (let i = 0; i < 500; i++) {
      const text = (n: number) => Array.from({ length: n }, (_, k) => b64[(i * 7 + k * 13 + (i % 5) * k) % 64]).join('')
      const mac = approvalIdFor('mac', text(12))
      const led = approvalIdFor('companion', text(16))
      expect(ownerOfApprovalId(mac)).toBe('mac')
      expect(ownerOfApprovalId(led)).toBe('companion')
      for (const id of [mac, led]) expect(id).toMatch(/^apr-[A-Za-z0-9_-]{1,36}$/)
    }
    // Neither store can mint the other's shape by passing the other's text.
    expect(() => approvalIdFor('mac', 'C1Ab3_xYz09-QwErTy')).toThrow()
    expect(() => approvalIdFor('companion', 'Ab3_xYz09-Qw')).toThrow()
  })

  it('nothing but approval-owner.ts reads or writes the shape', async () => {
    const OWNER = 'src/core/approvals/approval-owner.ts'
    const src = await loadSources(ROOT, ['src', 'web/src'])
    // The led mark as a literal: beside the prefix, or alone in quotes (a generated bundle is no reader).
    const marked = src.filesWith(/apr-C1|['"`]C1['"`]/).filter((f) => f !== OWNER && !f.endsWith('.generated.ts'))
    expect(marked).toEqual([])
    // The phone's app routes by nothing: an id is opaque to it.
    const swift: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) { if (e.name !== 'build' && e.name !== 'node_modules' && !e.name.startsWith('.')) walk(path.join(dir, e.name)) }
        else if (e.name.endsWith('.swift') && /apr-C1/.test(fs.readFileSync(path.join(dir, e.name), 'utf8'))) swift.push(path.relative(ROOT, path.join(dir, e.name)))
      }
    }
    if (fs.existsSync(path.join(ROOT, 'ios-native'))) walk(path.join(ROOT, 'ios-native'))
    expect(swift).toEqual([])
    // Every reader of the owner goes through the one function; these are all of them.
    expect(src.filesWith(/\bownerOfApprovalId\(/).filter((f) => f !== OWNER)).toEqual([
      'src/core/leader/led-asks-gateway.ts',
      'src/web/routes/approvals-led.ts',
      'src/web/v1-forward/policy.ts',
    ])
    // And the store is the only one that asks for a new id.
    expect(src.filesWith(/\bapprovalIdFor\(/).filter((f) => f !== OWNER)).toEqual(['src/core/approvals/store.ts'])
  })
})

describe('who mints what', () => {
  const requester = { host: 'build-box', taskId: 't-marina-01', sessionId: 's-marina-01' }

  it('the leader never mints a led ask, with or without a lead named', async () => {
    for (let i = 0; i < 6; i++) {
      const { approval } = await createApproval({ what: `Step ${i}`, requester, untilBack: true, detailRole: 'technical' })
      expect(ownerOfApprovalId(approval.id)).toBe('mac')
      expect(approval.owner).toBeUndefined()
      expect(approval.led).toBeUndefined()
      // Its own task's cap: withdraw as we go.
      const { cancelInternal } = await import('../../../src/core/approvals/store.js')
      await cancelInternal(approval.id, 'the test is done with it')
    }
    // A caller that names a lead on the leader asks nothing.
    await expect(createApproval({ what: 'Not here', requester, untilBack: true, detailRole: 'technical', led: { host: 'build-box', epoch: 2 } }))
      .rejects.toMatchObject({ status: 503, code: 'leader_only' })
    expect(fs.existsSync(path.join(WALNUT_HOME, 'local', 'led-asks.json'))).toBe(false)
  })

  it('a box that keeps led asks mints only led asks, in its own file', async () => {
    asLedBox()
    await expect(createApproval({ what: 'Its own ask', requester, untilBack: true, detailRole: 'technical' }))
      .rejects.toMatchObject({ status: 503, code: 'leader_only' })
    const { approval } = await createApproval({ what: 'A led ask', requester, untilBack: true, detailRole: 'technical', led: { host: 'build-box', epoch: 2 } })
    expect(ownerOfApprovalId(approval.id)).toBe('companion')
    expect(approval).toMatchObject({ owner: 'companion', led: { host: 'build-box', epoch: 2 } })
    expect(fs.existsSync(path.join(WALNUT_HOME, 'local', 'led-asks.json'))).toBe(true)
    expect(fs.existsSync(path.join(WALNUT_HOME, 'approvals', 'approvals.json'))).toBe(false)
    expect((await listApprovals()).map((a) => a.id)).toEqual([approval.id])
    // The leader's store, on the same home, does not see it.
    asLeader()
    expect(await listApprovals()).toEqual([])
  })
})

/** Every approvals route, with whether it names an approval. A new route is red until it is listed. */
const ROUTES: Array<{ method: 'get' | 'post'; path: string; id: boolean }> = [
  { method: 'post', path: '/approvals', id: false },
  { method: 'get', path: '/approvals', id: false },
  { method: 'get', path: '/approvals/:id', id: true },
  { method: 'post', path: '/approvals/:id/wait', id: true },
  { method: 'post', path: '/approvals/:id/consume', id: true },
  { method: 'post', path: '/approvals/:id/cancel', id: true },
  { method: 'post', path: '/approvals/:id/answer', id: true },
]

describe('every approvals route answers by the one owner rule', () => {
  const app = express()
  app.use(express.json())
  app.use('/api/v1', approvalsV1Router)
  app.use(errorHandler)
  const call = (r: { method: 'get' | 'post'; path: string }, id: string) => {
    const url = `/api/v1${r.path.replace(':id', id)}`
    return r.method === 'get' ? request(app).get(url) : request(app).post(url).send({ what: 'x', token: 't', decision: 'approve' })
  }
  const LEADER_ONLY = { error: 'Approvals are kept on the Mac, which does not answer right now.', code: 'leader_only' }

  it('the list above is every route of the router, each through the owner rule once', () => {
    const stack = (approvalsV1Router as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack
    const served = stack.filter((l) => l.route).flatMap((l) => Object.keys(l.route!.methods).filter((m) => l.route!.methods[m]).map((m) => `${m} ${l.route!.path}`))
    expect(served.sort()).toEqual(ROUTES.map((r) => `${r.method} ${r.path}`).sort())
    // In the source: every handler is `owned(...)` and nothing else decides who serves.
    const text = fs.readFileSync(path.join(ROOT, 'src/web/routes/approvals-v1.ts'), 'utf8')
    const handlers = text.split(/^approvalsV1Router\.(?:get|post|put|patch|delete)\(/m).slice(1)
    expect(handlers).toHaveLength(ROUTES.length)
    for (const h of handlers) expect((h.match(/\bowned\(/g) ?? []).length, h.slice(0, 60)).toBe(1)
    expect(text).not.toMatch(/isFollower|hasCapability|ownerOfApprovalId/)
    expect((text.match(/approvalOwnerRule\(/g) ?? []).length).toBe(1)
  })

  it('on the leader: its own ids reach its store; a led ask\'s id is 503 owner_unreachable with notRun while the experiment is on, and unknown as before while it is off', async () => {
    asLeader()
    for (const r of ROUTES.filter((x) => x.id)) {
      const own = await call(r, MAC_ID)
      expect(own.status, `${r.method} ${r.path}`).not.toBe(503)
      // The experiment off: the leader knows no such ask, and answers this id as it answers any unknown one.
      const off = await call(r, LED_ID)
      expect(off.status, `${r.method} ${r.path}`).toBe(own.status)
      expect(off.body, `${r.method} ${r.path}`).toEqual(own.body)
      box.experiment = true
      const led = await call(r, LED_ID)
      box.experiment = false
      expect(led.status, `${r.method} ${r.path}`).toBe(503)
      expect(led.body).toMatchObject({ code: 'owner_unreachable', notRun: true })
      // The words tell an agent to read the ask again, never to make another.
      expect(led.body.error).toContain('Do not make a new ask')
    }
    // The CLI's loops wait this code out like a lost link, never read it as a refusal (and withdraw).
    expect(NO_ANSWER_NOW_CODES).toContain('owner_unreachable')
    expect(opFailure('Walnut API error (owner_unreachable): asked on the cloud companion')).toMatchObject({ ok: false, noAnswerNow: 'owner_unreachable' })
  })

  it('on a box that keeps led asks: a led ask\'s id reaches its store; the leader\'s ids are 503 leader_only', async () => {
    asLedBox()
    for (const r of ROUTES.filter((x) => x.id)) {
      const own = await call(r, LED_ID)
      expect(own.status, `${r.method} ${r.path}`).not.toBe(503)
      const mac = await call(r, MAC_ID)
      expect(mac.status, `${r.method} ${r.path}`).toBe(503)
      expect(mac.body).toEqual(LEADER_ONLY)
    }
    // No id: the list is its own; a new ask comes only through the backup gateway's hold.
    expect((await call(ROUTES[1]!, '')).status).toBe(200)
    const asked = await call(ROUTES[0]!, '')
    expect(asked.status).toBe(503)
    expect(asked.body).toEqual(LEADER_ONLY)
  })

  it('on a follower that takes no led asks (no capability, or the experiment off): every route 503 leader_only, as before', async () => {
    for (const state of [{ follower: true, capability: false, experiment: true }, { follower: true, capability: true, experiment: false }]) {
      Object.assign(box, state)
      for (const r of ROUTES) {
        for (const id of [MAC_ID, LED_ID]) {
          const res = await call(r, id)
          expect(res.status, `${r.method} ${r.path} ${id}`).toBe(503)
          expect(res.body).toEqual(LEADER_ONLY)
        }
      }
    }
  })

  it('the forward keeps a read or an answer of a led ask on the box that made it, only while it keeps led asks', async () => {
    expect(ownAskCall('GET', `/approvals/${LED_ID}`)).toBe(true)
    expect(ownAskCall('HEAD', `/approvals/${LED_ID}`)).toBe(true)
    expect(ownAskCall('POST', `/approvals/${LED_ID}/answer`)).toBe(true)
    expect(ownAskCall('POST', `/Approvals/${LED_ID}/Answer`)).toBe(true)
    for (const [m, p] of [['GET', `/approvals/${MAC_ID}`], ['POST', `/approvals/${MAC_ID}/answer`], ['GET', '/approvals'], ['POST', '/approvals'],
      ['POST', `/approvals/${LED_ID}`], ['GET', `/approvals/${LED_ID}/answer`], ['POST', `/approvals/${LED_ID}/wait`], ['GET', `/approvals/${LED_ID.toLowerCase()}`]] as const) {
      expect(ownAskCall(m, p), `${m} ${p}`).toBe(false)
    }
    // A Mac that answers: every approvals call is carried to it, except a led ask's on a box that keeps them.
    const answering: PrimarySnapshot = { bridge: true, heard: true, lastSeenAt: Date.now(), leading: 0, backupAllowed: true, takeoverMs: 60_000 }
    const run = async (keeps: boolean | undefined, url: string, method: 'get' | 'post') => {
      const sent: string[] = []
      const forward = createV1Forward({
        now: () => Date.now(), enabled: () => true, primary: async () => answering,
        call: async (params) => { sent.push(String(params.url)); return { ok: true, result: { status: 200, headers: {}, data: Buffer.from('{"by":"mac"}').toString('base64') } } },
        ...(keeps === undefined ? {} : { keepsLedAsks: () => keeps }),
      })
      const a = express()
      a.use(express.json())
      a.use('/api/v1', (req, res, next) => { void forward.middleware(req, res, next) }, (_req, res) => { res.json({ by: 'companion' }) })
      const res = method === 'get' ? await request(a).get(url) : await request(a).post(url).send({ decision: 'approve' })
      return { by: res.headers['x-walnut-answered-by'], sent }
    }
    expect((await run(true, `/api/v1/approvals/${LED_ID}`, 'get')).by).toBe('companion')
    expect((await run(true, `/api/v1/approvals/${LED_ID}/answer`, 'post')).by).toBe('companion')
    expect((await run(true, `/api/v1/approvals/${MAC_ID}`, 'get')).by).toBe('primary')
    expect((await run(true, '/api/v1/approvals', 'get')).by).toBe('primary')
    for (const keeps of [false, undefined]) {
      const off = await run(keeps, `/api/v1/approvals/${LED_ID}`, 'get')
      expect(off.by).toBe('primary')
      expect(off.sent).toEqual([`/api/v1/approvals/${LED_ID}`])
    }
  })
})

describe('every approvals op is the gateway\'s by the same rule', () => {
  const W = 'wprimary0001'
  const SID = 'aaaaaaaa-1111-4111-8111-111111111111'
  function gateway(o: { takes?: boolean; macTakesBack?: boolean; linkHas?: boolean; leads?: boolean; hold?: string | undefined; op?: BackupGatewayDeps['executeOp'] } = {}) {
    const ran: Array<{ name: string; ctx: Record<string, unknown> }> = []
    const sent: Array<Record<string, any>> = []
    const held: Array<{ proof: unknown; sid: string; host: string; epoch: number }> = []
    const gw = createBackupGateway({
      leader: { leadFor: (h: string) => (o.leads !== false && h === 'build-box' ? { walnutId: W, epoch: 2 } : null), lostHost: () => {} } as unknown as BackupLeader,
      request: async (_h, cmd, params) => { if (cmd === 'gateway-result') sent.push(params); return { ok: true } },
      sessions: async () => [
        { id: SID, host: 'build-box', task_id: 't-marina-01', process_status: 'running' },
        { id: 'bbbbbbbb-1111-4111-8111-111111111111', host: 'other-box', task_id: 't-acme-02', process_status: 'running' },
        { id: 'cccccccc-1111-4111-8111-111111111111', host: 'build-box', task_id: 't-acme-03', process_status: 'stopped' },
      ],
      findTask: async () => null,
      executeOp: o.op ?? (async (name, _args, ctx) => { ran.push({ name, ctx }); return { ok: true, result: { approval: { id: LED_ID } } } }),
      ledAsks: {
        takes: async () => o.takes !== false,
        macTakesBack: async () => o.macTakesBack !== false,
        linkHas: () => o.linkHas !== false,
        hold: (proof, sid, host, epoch) => { held.push({ proof, sid, host, epoch }); return 'hold' in o ? o.hold : 'f'.repeat(48) },
      },
    })
    const frame = (name: string, args: Record<string, unknown>, over: Partial<GatewayRequestFrame> & { proof?: unknown } = {}): GatewayRequestFrame => {
      const { proof, ...rest } = over
      return {
        relayId: 7, capability: 'tools.call', callerSid: SID, walnutId: W, epoch: 2, caller: { taskId: 't-marina-01', host: 'build-box' },
        payload: { name, args, ...(proof !== undefined ? { callerProof: proof } : {}) }, ...rest,
      }
    }
    const answer = async (f: GatewayRequestFrame) => { await gw.handle('build-box', f); return sent.at(-1)! }
    return { ran, held, frame, answer }
  }
  const VERIFIED = { v: 1, verified: true, pid: 4242 }
  const needsPrimary = (op: string) => `"${op}" needs the Walnut server, which is away. The cloud companion leads meanwhile and answers: messages to sessions on other hosts, ${LEADER_OPS.join(', ')}.`

  it('the op list: the four asker ops are the gateway\'s, the list is never taken, and no op answers', () => {
    const ops = opNames().filter((n) => n.startsWith('approval_')).sort()
    expect(ops).toEqual([...LED_ASK_OPS, 'approval_list'].sort())
    // The ops the companion runs on its replica never include an approvals op: they go by the owner rule alone.
    expect(LEADER_OPS.filter((n) => n.startsWith('approval'))).toEqual([])
  })

  it('a request is taken only when every gate holds; one missing is needsPrimary, word for word as before', async () => {
    const ok = gateway()
    const taken = await ok.answer(ok.frame('approval_request', { what: 'Push', detail: 'd', single_use: true }, { proof: VERIFIED }))
    expect(taken.result).toMatchObject({ approval: { id: LED_ID }, viaLeader: true })
    expect(ok.ran).toHaveLength(1)
    expect(ok.ran[0]!.ctx).toMatchObject({ callerSid: SID, callerHost: 'build-box', callerProof: 'f'.repeat(48) })
    expect(ok.held).toEqual([{ proof: VERIFIED, sid: SID, host: 'build-box', epoch: 2 }])

    const single = { what: 'Push', detail: 'd', single_use: true }
    const cases: Array<[string, Parameters<typeof gateway>[0], Record<string, unknown>, Parameters<ReturnType<typeof gateway>['frame']>[2]]> = [
      ['the experiment or the capability off', { takes: false }, single, { proof: VERIFIED }],
      ['a Mac that does not drain the hand-back kind', { macTakesBack: false }, single, { proof: VERIFIED }],
      ['a link without caller-proof-v1 (single use)', { linkHas: false }, single, { proof: VERIFIED }],
      ['a proof not verified (single use)', {}, single, { proof: { v: 1, verified: false, pid: 7 } }],
      ['no proof (single use)', {}, single, {}],
      ['a call from no session', {}, { what: 'Push' }, { callerSid: 'external' }],
      ['a session the copy lacks', {}, { what: 'Push' }, { callerSid: 'dddddddd-1111-4111-8111-111111111111' }],
      ['a session the copy places on another host', {}, { what: 'Push' }, { callerSid: 'bbbbbbbb-1111-4111-8111-111111111111' }],
      ['a session under another task than its host names', {}, { what: 'Push' }, { caller: { taskId: 't-acme-09' } }],
      ['a session that is not running', {}, { what: 'Push' }, { callerSid: 'cccccccc-1111-4111-8111-111111111111', caller: { taskId: 't-acme-03' } }],
      ['no hold could be kept', { hold: undefined }, { what: 'Push' }, {}],
      ['arguments that ride in a file', {}, { what: 'Push' }, { payload: { name: 'approval_request', args: {}, argsFile: '/tmp/x.json' } }],
    ]
    for (const [label, o, args, over] of cases) {
      const g = gateway(o)
      const r = await g.answer(g.frame('approval_request', args, over))
      expect(g.ran, label).toEqual([])
      expect(r.errorCode, label).toBe('hub_unreachable')
      if (label !== 'arguments that ride in a file') expect(r.error, label).toBe(needsPrimary('approval_request'))
    }
    // A plain ask needs no proof; over a link without the capability the frame's proof is not read.
    const plain = gateway({ linkHas: false })
    await plain.answer(plain.frame('approval_request', { what: 'Send the note' }, { proof: VERIFIED }))
    expect(plain.ran).toHaveLength(1)
    expect(plain.held).toEqual([{ proof: undefined, sid: SID, host: 'build-box', epoch: 2 }])
    // Not leading the host, or another epoch: refused before anything is read.
    for (const g of [gateway({ leads: false }), gateway()]) {
      const r = await g.answer(g.frame('approval_request', { what: 'Push' }, { epoch: 1 }))
      expect(r.error).toContain('does not lead this host')
      expect(g.ran).toEqual([])
    }
  })

  it('wait, consume and cancel: an id this box made is answered whoever leads; the Mac\'s id never', async () => {
    for (const op of ['approval_wait', 'approval_consume', 'approval_cancel']) {
      for (const leads of [true, false]) {
        const g = gateway({ leads })
        const own = await g.answer(g.frame(op, { id: LED_ID, token: 't' }, leads ? {} : { epoch: 2 }))
        expect(own.result, `${op} leads=${leads}`).toMatchObject({ viaLeader: true })
        expect(g.ran.map((r) => r.name)).toEqual([op])
        const mac = await g.answer(g.frame(op, { id: MAC_ID, token: 't' }))
        expect(mac.errorCode, op).toBe('hub_unreachable')
        expect(g.ran).toHaveLength(1)
      }
      // The experiment off: an id of its own shape is not served either.
      const off = gateway({ takes: false })
      const r = await off.answer(off.frame(op, { id: LED_ID, token: 't' }))
      expect(r.error).toBe(needsPrimary(op))
      expect(off.ran).toEqual([])
    }
    const list = gateway()
    expect((await list.answer(list.frame('approval_list', {}))).error).toBe(needsPrimary('approval_list'))
    expect(list.ran).toEqual([])
  })

  it('a request the store did not make for a reason of its own takes nothing; the asker\'s own bad input stays its answer', async () => {
    for (const [status, code] of [[503, 'led_not_now'], [429, 'too_many_pending'], [403, 'unverified_session'], [503, 'leader_only']] as const) {
      const g = gateway({ op: async () => ({ ok: false, status, code, message: `Walnut API error (${code}): no` }) })
      const r = await g.answer(g.frame('approval_request', { what: 'Push' }))
      expect(r.errorCode, code).toBe('hub_unreachable')
      expect(r.error).toBe(needsPrimary('approval_request'))
    }
    // A refusal the leader would not hold either is the answer, final: answered "nothing taken", the
    // host would keep the step and the leader would ask the person again, past his own no.
    for (const code of ['unanswered_retry', 'biometric_pending', 'too_many_pending'] as const) {
      const g = gateway({ op: async () => ({ ok: false, status: 409, code, message: `Walnut API error (${code}): Do not ask again by yourself.` }) })
      const r = await g.answer(g.frame('approval_request', { what: 'Push' }))
      expect(r, code).toMatchObject({ errorCode: 'internal', api: { status: 409, code } })
      expect(r.error, code).not.toBe(needsPrimary('approval_request'))
    }
    const bad = gateway({ op: async () => ({ ok: false, status: 400, code: 'bad_request', message: 'Walnut API error (bad_request): Say what is to be approved (what).' }) })
    const r = await bad.answer(bad.frame('approval_request', { what: '' }))
    expect(r).toMatchObject({ errorCode: 'internal', api: { status: 400, code: 'bad_request' } })
    // A consume's refusal is final as it is: the yes is never spent elsewhere.
    const used = gateway({ op: async () => ({ ok: false, status: 409, code: 'approval_used', message: 'Walnut API error (approval_used): used' }) })
    expect(await used.answer(used.frame('approval_consume', { id: LED_ID, token: 't' }))).toMatchObject({ errorCode: 'internal', api: { status: 409, code: 'approval_used' } })
  })
})

describe('the fence: presence is asked of every ask that rings', () => {
  const now = Date.parse('2026-06-01T12:00:00Z')
  const file = (approvals: Partial<ApprovalRecord>[] = []): ApprovalsFile => ({ version: 1, approvals: approvals as ApprovalRecord[] })
  const subject = { singleUse: true, requester: { taskId: 't-marina-01' }, what: 'Push' }
  const pending = (taskId: string): Partial<ApprovalRecord> => ({
    id: 'apr-C1AAAAAAAAAAAAAAAA', status: 'pending', singleUse: true, untilBack: true, what: 'Other', requester: { host: 'h', taskId },
    createdAt: new Date(now - 60_000).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString(),
  })
  const denied = (at: number): Partial<ApprovalRecord> => ({
    id: 'apr-C1BBBBBBBBBBBBBBBB', status: 'denied', singleUse: true, what: 'Earlier', requester: { host: 'h', taskId: 't-acme-02' },
    createdAt: new Date(at - 60_000).toISOString(), expiresAt: new Date(at + 3_600_000).toISOString(),
    answer: { decision: 'deny', at: new Date(at).toISOString(), mode: 'tap', device: { name: 'Phone', kind: 'iphone' } },
  })

  it('an ask that rings: nobody seen, or seen long ago, is refused (the leader\'s asks, always)', () => {
    expect(fenceRefusal(file(), subject, now, null)?.code).toBe('presence_unknown')
    expect(fenceRefusal(file(), subject, now, { lastSeenAt: now - 3_600_000, streaming: false })?.code).toBe('user_away')
  })

  it('ring: false: presence is not asked; one at a time and the retry fence stay', () => {
    const quiet = { ...subject, ring: false as const }
    expect(fenceRefusal(file(), quiet, now, null)).toBeNull()
    expect(fenceRefusal(file(), quiet, now, { lastSeenAt: now - 30 * 24 * 3_600_000, streaming: false })).toBeNull()
    expect(fenceRefusal(file([pending('t-acme-02')]), quiet, now, { lastSeenAt: now, streaming: false })?.code).toBe('biometric_pending')
    // An ask that ended without going through: he must have done something on this box since.
    expect(fenceRefusal(file([denied(now - 600_000)]), quiet, now, { lastSeenAt: now - 900_000, streaming: false })?.code).toBe('unanswered_retry')
    expect(fenceRefusal(file([denied(now - 600_000)]), quiet, now, null)?.code).toBe('unanswered_retry')
    expect(fenceRefusal(file([denied(now - 600_000)]), quiet, now, { lastSeenAt: now - 60_000, streaming: false })).toBeNull()
  })

  it('only the store sets it, only for a led ask: the leader\'s single-use ask meets the presence test', async () => {
    const src = await loadSources(ROOT, ['src'])
    // The fence's subject is built in the approvals folder alone (other files have a `ring` of their own).
    expect(src.filesWith(/ring: false/).filter((f) => f.startsWith('src/core/approvals/'))).toEqual(['src/core/approvals/store.ts'])
    expect(src.filesWith(/\bring\b/).filter((f) => f.startsWith('src/core/approvals/')).sort()).toEqual(['src/core/approvals/single-use-fence.ts', 'src/core/approvals/store.ts'])
    expect(fs.readFileSync(path.join(ROOT, 'src/core/approvals/store.ts'), 'utf8')).toContain('...(input.led ? { ring: false as const } : {})')
    // The leader, the person away: its single-use ask is refused by presence (and held), as before.
    asLeader()
    _setFenceDepsForTest({ activity: async (t) => ({ lastSeenAt: t - 3_600_000, streaming: false }) })
    const requester = { host: 'build-box', taskId: 't-marina-01', sessionId: 's-marina-01' }
    await expect(createApproval({ what: 'Push', detail: 'git push', singleUse: true, requester, untilBack: true, detailRole: 'technical' }))
      .rejects.toSatisfy((e: unknown) => e instanceof ApprovalError && e.code === 'user_away')
    // A box that keeps led asks, the same person away: asked all the same, and nothing is held.
    await fsp.rm(path.join(WALNUT_HOME, 'approvals'), { recursive: true, force: true })
    asLedBox()
    const { approval } = await createApproval({ what: 'Push', detail: 'git push', singleUse: true, requester, untilBack: true, detailRole: 'technical', led: { host: 'build-box', epoch: 2 } })
    expect(approval.status).toBe('pending')
    await expect(createApproval({ what: 'Publish', detail: 'docs', singleUse: true, requester: { ...requester, taskId: 't-acme-02', sessionId: 's-acme-02' }, untilBack: true, detailRole: 'technical', led: { host: 'build-box', epoch: 2 } }))
      .rejects.toSatisfy((e: unknown) => e instanceof ApprovalError && e.status === 503 && e.code === 'led_not_now' && !/held/i.test(e.message))
    expect(fs.existsSync(path.join(WALNUT_HOME, 'approvals', 'held.json'))).toBe(false)
  })

  it('a led ask the leader would not hold either is refused as on the leader, final: the same step after his no', async () => {
    asLedBox()
    const requester = { host: 'build-box', taskId: 't-marina-01', sessionId: 's-marina-01' }
    const ask = { what: 'Push', detail: 'git push', singleUse: true, requester, untilBack: true, detailRole: 'technical' as const, led: { host: 'build-box', epoch: 2 } }
    const { approval } = await createApproval(ask)
    // He says no; the same step asked again, with nothing done by him since (ledActivity above: long ago).
    const { answerApproval } = await import('../../../src/core/approvals/store.js')
    await answerApproval(approval.id, { decision: 'deny', digest: approval.digest, device: { name: 'Test iPhone', kind: 'iphone' } })
    await expect(createApproval(ask))
      .rejects.toSatisfy((e: unknown) => e instanceof ApprovalError && e.status === 409 && e.code === 'unanswered_retry' && /denied this same step/.test(e.message))
    expect(fs.existsSync(path.join(WALNUT_HOME, 'approvals', 'held.json'))).toBe(false)
  })

  it('a full list refuses a step he denied as final too (409), never with the cap\'s own status that reads "nothing taken"', async () => {
    asLedBox()
    const led = { host: 'build-box', epoch: 2 }
    const requester = { host: 'build-box', taskId: 't-marina-01', sessionId: 's-marina-01' }
    const ask = { what: 'Push', detail: 'git push', singleUse: true, requester, untilBack: true, detailRole: 'technical' as const, led }
    const { approval } = await createApproval(ask)
    const { answerApproval } = await import('../../../src/core/approvals/store.js')
    await answerApproval(approval.id, { decision: 'deny', digest: approval.digest, device: { name: 'Test iPhone', kind: 'iphone' } })
    // He did something on this box after his no: the retry rule alone would let the step be asked again.
    box.seenAt = Date.now() + 60_000
    // Twenty asks wait on his list: four other tasks, five each.
    for (let t = 0; t < 4; t++) {
      for (let j = 0; j < 5; j++) {
        await createApproval({ what: `Chore ${t}-${j}`, requester: { host: 'build-box', taskId: `t-acme-1${t}`, sessionId: `s-acme-1${t}` }, untilBack: true, detailRole: 'technical', led })
      }
    }
    await expect(createApproval(ask))
      .rejects.toSatisfy((e: unknown) => e instanceof ApprovalError && e.status === 409 && e.code === 'too_many_pending')
    // A plain ask past the same cap is not the fence's: it keeps the cap's own answer, which reads "nothing taken".
    await expect(createApproval({ what: 'One more chore', requester: { host: 'build-box', taskId: 't-acme-19', sessionId: 's-acme-19' }, untilBack: true, detailRole: 'technical', led }))
      .rejects.toSatisfy((e: unknown) => e instanceof ApprovalError && e.status === 429 && e.code === 'too_many_pending')
  })

  it('a leader keeps the leader\'s store whatever capability it has', () => {
    const text = fs.readFileSync(path.join(ROOT, 'src/core/approvals/led-asks.ts'), 'utf8')
    expect(text).toMatch(/export function ledAsksBox\(\): boolean \{\n  return hasCapability\('lead-approvals'\) && isFollower\(\)\n\}/)
    // The file and the mint both follow that one function.
    const store = fs.readFileSync(path.join(ROOT, 'src/core/approvals/store.ts'), 'utf8')
    expect(store).toContain('return ledAsksBox() ? ledAsksFile() : path.join(WALNUT_HOME, \'approvals\', \'approvals.json\')')
    expect(store).toContain('if ((owner === \'companion\') !== ledAsksBox())')
  })
})
