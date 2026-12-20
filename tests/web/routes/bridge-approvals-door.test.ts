/**
 * The companion's door for the Mac's relay of a led ask (src/web/routes/bridge-approvals.ts).
 *
 * The class under guard: the door is for the companion's own Mac only. Every other caller (no
 * credential, a wrong one, a phone, another host's machine credential) is refused before the body
 * is read, by the check every `/bridge/*` write makes. Behind it, each op is answered by this
 * box's own store; a refusal made before the store was touched says `notRun`; with led asks off
 * the door is not there.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('bridge-approvals-door'))

const box = vi.hoisted(() => ({ on: true, capability: true }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/server-role.js')>()),
  isFollower: () => true,
  leaderAnswers: () => false,
}))
vi.mock('../../../src/core/approvals/led-asks.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/approvals/led-asks.js')>()),
  ledAsksBox: () => box.capability,
  takesLedAsks: async () => box.on,
  ledAsksSwitchOn: async () => box.on,
  ledActivity: async () => ({ lastSeenAt: 1_000, streaming: false }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { createDevice } from '../../../src/core/device-auth.js'
import { createApproval, getApproval } from '../../../src/core/approvals/store.js'
import { ledAsksFile } from '../../../src/core/approvals/led-asks.js'
import { LED_DOOR_OPS, LED_RELAY_OPS } from '../../../src/core/approvals/led-relay.js'
import { BRIDGE_APPROVALS_PATH, createBridgeApprovalsRouter } from '../../../src/web/routes/bridge-approvals.js'
import { bridgeDoor } from '../../../src/core/capabilities/bridge-door.js'
import { _resetAuthRateLimitForTesting } from '../../../src/web/middleware/auth-rate-limit.js'

const ROOT = path.resolve(__dirname, '../../..')
const HOST = 'build-box'
const SID = '11111111-2222-4333-8444-555555555511'
const TASK = 'task-marina-release'
const DETAIL = 'git push origin main (3 commits)'
const MAC_ID = 'apr-Ab3_xYz09-Qw'
const LOST_ID = 'apr-C1Zz3_xYz09-QwErTy'

const app = express()
app.use(BRIDGE_APPROVALS_PATH, createBridgeApprovalsRouter())
// What answers an unknown path: the door with led asks off must be this, byte for byte.
app.use((_req, res) => { res.status(404).json({ error: 'no such path' }) })

let mac = ''
let otherHost = ''
let phone = ''

const call = (body: unknown, token: string | null = mac) => {
  const r = request(app).post(BRIDGE_APPROVALS_PATH)
  return (token === null ? r : r.set('Authorization', `Bearer ${token}`)).send(body as object)
}

async function ask(what: string, singleUse = true) {
  return createApproval({
    what, detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true,
    ...(singleUse ? { singleUse: true } : {}),
    requester: { host: HOST, taskId: TASK, sessionId: SID, taskTitle: 'Release the marina build', identity: 'verified' },
    context: { why: 'The checks passed.', whyFrom: 'asker', summary: 'The checks passed.' },
    led: { host: HOST, epoch: 2 },
  })
}

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  mac = (await createDevice('bridge-local', { kind: 'machine' })).token
  otherHost = (await createDevice(`bridge-${HOST}`, { kind: 'machine' })).token
  phone = (await createDevice('door-test-phone')).token
})

beforeEach(async () => {
  box.on = true
  _resetAuthRateLimitForTesting()
  await fsp.rm(ledAsksFile(), { force: true })
})

describe('who the door lets in', () => {
  it('only the paired Mac\'s own machine credential: nobody, a wrong token, a phone and another host\'s machine are refused before anything runs', async () => {
    const { approval } = await ask('Push the release')
    const body = { op: 'answer', id: approval.id, decision: 'approve', digest: approval.digest, device: { name: 'Console', kind: 'web' } }
    for (const [who, token, status] of [['nobody', null, 401], ['a wrong token', 'not-a-token', 401], ['a paired phone', phone, 403], ['another host\'s machine credential', otherHost, 403]] as const) {
      const res = await call(body, token)
      expect(res.status, who).toBe(status)
      // The credential check's refusal carries no code: the Mac's relay reads it as "nothing ran".
      expect(res.body.code, who).toBeUndefined()
    }
    expect((await getApproval(approval.id))?.status).toBe('pending')
    const yes = await call(body)
    expect(yes.status, JSON.stringify(yes.body)).toBe(200)
    expect(yes.body.approval).toMatchObject({ id: approval.id, status: 'approved', answer: { decision: 'approve', device: { name: 'Console', kind: 'web' } } })
  })

  it('a caller header changes nothing: a session or a host that names itself still needs the Mac\'s credential', async () => {
    const { approval } = await ask('Push the release')
    const res = await request(app).post(BRIDGE_APPROVALS_PATH)
      .set('Authorization', `Bearer ${otherHost}`).set('x-walnut-caller-sid', SID).set('x-walnut-origin', '__local__')
      .send({ op: 'answer', id: approval.id, decision: 'approve' })
    expect(res.status).toBe(403)
    expect((await getApproval(approval.id))?.status).toBe('pending')
  })

  it('the door is listed among the Mac\'s own writes, and checks the credential before it reads the body', () => {
    const route = bridgeDoor.routes?.find((r) => r.path === BRIDGE_APPROVALS_PATH)
    expect(route).toMatchObject({ verifiedIn: 'src/web/routes/bridge-approvals.ts', check: 'authenticate(req, res, next)' })
    const text = fs.readFileSync(path.join(ROOT, 'src/web/routes/bridge-approvals.ts'), 'utf8')
    const router = text.slice(text.indexOf('export function createBridgeApprovalsRouter'))
    expect(router.indexOf('authenticate(req, res, next)')).toBeGreaterThan(-1)
    expect(router.indexOf('authenticate(req, res, next)')).toBeLessThan(router.indexOf('express.json('))
    expect(router.indexOf('authenticate(req, res, next)')).toBeLessThan(router.indexOf('relayed(req, res)'))
    // No other way in: the router has the one POST.
    expect((router.match(/router\.(get|post|put|patch|delete|all)\(/g) ?? [])).toEqual(['router.post('])
  })

  it('on a box without the capability the door is not there, for the Mac and for anyone: the answer of an unknown path', async () => {
    const { approval } = await ask('Push the release')
    box.capability = false
    try {
      for (const token of [mac, phone, null]) {
        const res = await call({ op: 'get', id: approval.id }, token)
        expect(res.status).toBe(404)
        expect(res.body).toEqual({ error: 'no such path' })
      }
    } finally {
      box.capability = true
    }
  })

  it('with led asks off the door stays, for the Mac alone: every op of an ask this box holds is answered from its store', async () => {
    const { approval, waitToken } = await ask('Push the release')
    box.on = false
    for (const [who, token, status] of [['nobody', null, 401], ['a phone', phone, 403]] as const) {
      expect((await call({ op: 'get', id: approval.id }, token)).status, who).toBe(status)
    }
    const calls: Record<string, Record<string, unknown>> = {
      get: {}, wait: { token: waitToken, wait_ms: 0 }, tell: {},
      answer: { decision: 'approve', digest: approval.digest, device: { name: 'Console', kind: 'web' } },
      consume: { token: waitToken, digest: approval.digest, detail: approval.detail, requester: approval.requester },
      cancel: { token: waitToken },
    }
    // Every op of the door (led-relay.ts LED_DOOR_OPS): one added there is red here until it has a call.
    expect(Object.keys(calls).sort()).toEqual([...LED_DOOR_OPS].sort())
    for (const op of ['get', 'wait', 'answer', 'tell', 'consume', 'cancel']) {
      const res = await call({ op, id: approval.id, ...calls[op] })
      expect(res.body.notRun, `${op}: ${JSON.stringify(res.body)}`).toBeUndefined()
      expect(res.status, `${op}: ${JSON.stringify(res.body)}`).not.toBe(404)
      expect(res.status, `${op}: ${JSON.stringify(res.body)}`).toBeLessThan(500)
    }
    expect((await getApproval(approval.id))?.status).toBe('approved')
  })

  it('with led asks off, an ask this box does not hold is the store\'s own 404 not_found, never a closed door: the Mac that still mirrors it tells its asker it is lost', async () => {
    box.on = false
    const res = await call({ op: 'wait', id: LOST_ID, token: 't'.repeat(32), wait_ms: 0 })
    expect(res.status).toBe(404)
    expect(res.body).toMatchObject({ code: 'not_found' })
    expect(res.body.notRun).toBeUndefined()
  })
})

describe('what the door answers', () => {
  it('a refusal made before the store was touched says notRun: an unknown op, an id this box did not make', async () => {
    for (const body of [{ op: 'create', id: LOST_ID }, { id: LOST_ID }, { op: 'get', id: MAC_ID }, { op: 'answer', id: 'x', decision: 'approve' }, { op: 'consume' }]) {
      const res = await call(body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(res.body, JSON.stringify(body)).toMatchObject({ code: 'bad_request', notRun: true })
    }
    // The ops are exactly the routes that name an id, and the one telling of an answer.
    expect([...LED_RELAY_OPS].sort()).toEqual(['answer', 'cancel', 'consume', 'get', 'wait'])
    expect([...LED_DOOR_OPS]).toEqual([...LED_RELAY_OPS, 'tell'])
  })

  it('an ask this box does not have: the store\'s own 404 not_found, without notRun, for every op', async () => {
    for (const op of LED_DOOR_OPS) {
      const res = await call({ op, id: LOST_ID, token: 't', decision: 'approve', digest: 'd', detail: 'x', requester: { host: HOST, taskId: TASK, sessionId: SID } })
      expect(res.status, op).toBe(404)
      expect(res.body.code, op).toBe('not_found')
      expect(res.body.notRun, op).toBeUndefined()
    }
  })

  it('get is the whole view; wait, consume and cancel go back as the host view', async () => {
    const { approval, waitToken } = await ask('Push the release')
    const got = await call({ op: 'get', id: approval.id })
    expect(got.status).toBe(200)
    expect(got.body.approval).toMatchObject({ id: approval.id, owner: 'companion', requester: { taskTitle: 'Release the marina build' }, context: { why: 'The checks passed.' } })
    expect(got.body.approval.waitTokenHash).toBeUndefined()

    const wrong = await call({ op: 'wait', id: approval.id, token: 'not-it', wait_ms: 0 })
    expect(wrong.status).toBe(403)
    expect(wrong.body).toMatchObject({ code: 'bad_token' })
    expect(wrong.body.notRun).toBeUndefined()

    const waited = await call({ op: 'wait', id: approval.id, token: waitToken, wait_ms: 0 })
    expect(waited.status).toBe(200)
    expect(waited.body).toMatchObject({ used: false, approval: { id: approval.id, status: 'pending' } })
    expect(Object.keys(waited.body.approval.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
    expect(JSON.stringify(waited.body)).not.toContain('marina build')
    expect(waited.body.approval.context).toBeUndefined()

    const canceled = await call({ op: 'cancel', id: approval.id, token: waitToken, reason: 'the script was stopped' })
    expect(canceled.status).toBe(200)
    expect(canceled.body.approval).toMatchObject({ id: approval.id, status: 'canceled' })
    expect(JSON.stringify(canceled.body)).not.toContain('marina build')
  })

  it('a consume is spent once, only for the asker the Mac judged: the session, its task and the asking host', async () => {
    const { approval, waitToken } = await ask('Push the release')
    const use = (requester: Record<string, unknown>) => call({ op: 'consume', id: approval.id, token: waitToken, digest: approval.digest, detail: DETAIL, requester })
    const asker = { host: HOST, taskId: TASK, sessionId: SID, identity: 'verified' }
    const early = await use(asker)
    expect(early.status).toBe(403)
    expect(early.body.code).toBe('not_approved')

    expect((await call({ op: 'answer', id: approval.id, decision: 'approve', digest: 'f'.repeat(64), device: { name: 'Console', kind: 'web' } })).body.code).toBe('changed')
    expect((await call({ op: 'answer', id: approval.id, decision: 'approve', digest: approval.digest, device: { name: 'Console', kind: 'web' } })).status).toBe(200)
    expect((await call({ op: 'answer', id: approval.id, decision: 'deny', digest: approval.digest, device: { name: 'Console', kind: 'web' } })).body.code).toBe('already_approved')

    for (const other of [{ ...asker, host: 'other-box' }, { ...asker, sessionId: 'another-session' }, { ...asker, taskId: 'another-task' }, {}]) {
      const res = await use(other)
      expect(res.status, JSON.stringify(other)).toBe(403)
      expect(res.body.code, JSON.stringify(other)).toBe('wrong_asker')
    }
    const spent = await use(asker)
    expect(spent.status, JSON.stringify(spent.body)).toBe(200)
    expect(spent.body.used).toBe(true)
    expect(JSON.stringify(spent.body)).not.toContain('marina build')
    const twice = await use(asker)
    expect(twice.status).toBe(409)
    expect(twice.body.code).toBe('approval_used')
  })

  it('a withdrawal with no token is the asking task\'s own session, as the Mac judged it; a test run reads only its own asks', async () => {
    const { approval } = await ask('Tidy the acme docs', false)
    const stranger = await call({ op: 'cancel', id: approval.id, requester: { host: HOST, taskId: 'another-task', sessionId: SID, identity: 'verified' } })
    expect(stranger.status).toBe(403)
    expect(stranger.body.code).toBe('not_asker')
    const unseen = await call({ op: 'cancel', id: approval.id, requester: { host: HOST, taskId: TASK, sessionId: SID, identity: 'unverified', check: 'outside' } })
    expect(unseen.status).toBe(403)
    // The person's ask is not a test run's to read or answer.
    expect((await call({ op: 'get', id: approval.id, viewer: 'probe-run' })).status).toBe(404)
    expect((await call({ op: 'answer', id: approval.id, decision: 'approve', viewer: 'probe-run' })).status).toBe(404)
    const own = await call({ op: 'cancel', id: approval.id, requester: { host: HOST, taskId: TASK, sessionId: SID, identity: 'verified' } })
    expect(own.status, JSON.stringify(own.body)).toBe(200)
    expect(own.body.approval.status).toBe('canceled')
  })

  it('tell gives the one telling of a decision nothing read: once, and never for an ask still open, read by its command or withdrawn', async () => {
    const { approval } = await ask('Push the release')
    expect((await call({ op: 'tell', id: approval.id })).body).toEqual({ first: false })
    expect((await call({ op: 'answer', id: approval.id, decision: 'approve', digest: approval.digest, device: { name: 'Console', kind: 'web' } })).status).toBe(200)
    const first = await call({ op: 'tell', id: approval.id })
    expect(first.status).toBe(200)
    expect(first.body).toEqual({ first: true })
    expect((await call({ op: 'tell', id: approval.id })).body).toEqual({ first: false })
    expect((await getApproval(approval.id))?.askerToldAt).toBeTruthy()
    // Its command read the answer: there is nothing to tell.
    const read = await ask('Tidy the acme docs', false)
    await call({ op: 'answer', id: read.approval.id, decision: 'deny', digest: read.approval.digest, device: { name: 'Console', kind: 'web' } })
    expect((await call({ op: 'wait', id: read.approval.id, token: read.waitToken, wait_ms: 0 })).body.approval.status).toBe('denied')
    expect((await call({ op: 'tell', id: read.approval.id })).body).toEqual({ first: false })
    // Withdrawn by its asker: no decision was made.
    const gone = await ask('Sort the acme notes', false)
    await call({ op: 'cancel', id: gone.approval.id, token: gone.waitToken })
    expect((await call({ op: 'tell', id: gone.approval.id })).body).toEqual({ first: false })
    expect((await getApproval(gone.approval.id))?.askerToldAt).toBeUndefined()
  })

  it('a withdrawal for an ask the Mac asked again: no token, and only with the hash of the write that asked this one', async () => {
    const { approval } = await createApproval({
      what: 'Push the release', detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true, singleUse: true,
      requester: { host: HOST, taskId: TASK, sessionId: SID, identity: 'verified' }, led: { host: HOST, epoch: 2 },
      askKey: 'call-0007|POST|/api/v1/approvals|1',
    })
    const hash = (await getApproval(approval.id))!.askKeyHash!
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    for (const duplicateOf of [{ id: MAC_ID, askKeyHash: 'f'.repeat(64) }, { id: MAC_ID, askKeyHash: '' }, { id: MAC_ID }, {}]) {
      const res = await call({ op: 'cancel', id: approval.id, duplicateOf, reason: 'Asked again on the Mac' })
      expect(res.status, JSON.stringify(duplicateOf)).toBe(409)
      expect(res.body.code).toBe('not_duplicate')
    }
    expect((await getApproval(approval.id))?.status).toBe('pending')
    // An ask made by no keyed write is never withdrawn this way, whatever hash is sent.
    const plain = await ask('Tidy the acme docs', false)
    expect((await call({ op: 'cancel', id: plain.approval.id, duplicateOf: { id: MAC_ID, askKeyHash: hash } })).body.code).toBe('not_duplicate')
    const ok = await call({ op: 'cancel', id: approval.id, duplicateOf: { id: MAC_ID, askKeyHash: hash }, reason: `Asked again on the Mac (${MAC_ID})` })
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    expect(ok.body.approval).toMatchObject({ id: approval.id, status: 'canceled' })
    expect(await getApproval(approval.id)).toMatchObject({ status: 'canceled', canceledReason: `Asked again on the Mac (${MAC_ID})` })
    expect(JSON.stringify(ok.body)).not.toContain('marina build')
  })
})
