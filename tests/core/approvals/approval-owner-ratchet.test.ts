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
 *      on the leader a led ask's id has exactly one rule per route: relayed once to the box that
 *      keeps it, after the leader's own checks, or (the experiment off) unknown as before; the
 *      relay reads and writes no approval of its own;
 *   4. every approvals op is one the backup gateway takes by that rule, or never takes;
 *   5. the leader's asks never carry `ring: false` (presence is always asked of an ask that rings);
 *   6. the leader's copy of a led ask is a mirror nobody here decides: its view is written by one
 *      function, from the companion's own journal alone, and everything else the leader does to a
 *      led ask is a call to the companion's door;
 *   7. the door's senders are called only by the files that have a reason, and a person's answer
 *      is relayed only by the answer route, behind its person check: a new caller is red here;
 *   8. every write of the store counts the change on a led ask's record (its `stateRev`), so the
 *      state written for the leader carries the count of the write that made it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('approval-owner-ratchet'))

/** Which server this process is, switched per case. */
const box = vi.hoisted(() => ({ follower: false, capability: false, experiment: false, seenAt: 1_000, held: [] as string[] }))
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
  // An ask this box holds (`box.held`) is served with the switch off too; the real reads of its
  // store are tests/core/approvals/led-asks-switch-off.test.ts.
  servesLedAsk: async (id: unknown) => box.capability && typeof id === 'string' && /^apr-C1/.test(id) && (box.experiment || box.held.includes(id)),
  listsLedAsks: async () => box.capability && (box.experiment || box.held.length > 0),
  // "He did something since": a paired device asked this box long ago, unless a case says otherwise.
  ledActivity: async () => ({ lastSeenAt: box.seenAt, streaming: false }),
}))

/** What the leader's relay meets at the companion's door, and every call it made (core/cloud-ingest.ts postToCloudApprovals). */
const relay = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  reply: ((): unknown => ({ sent: false, why: 'no cloud companion is set up' })) as (call: Record<string, unknown>) => unknown,
}))
vi.mock('../../../src/core/cloud-ingest.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/cloud-ingest.js')>()),
  postToCloudApprovals: async (call: Record<string, unknown>) => { relay.calls.push(call); return relay.reply(call) },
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
import { ownAskIdOf } from '../../../src/web/v1-forward/policy.js'
import { createV1Forward, type PrimarySnapshot } from '../../../src/web/v1-forward/proxy.js'
import { createBackupGateway, LEADER_OPS, type BackupGatewayDeps, type GatewayRequestFrame } from '../../../src/core/leader/backup-gateway.js'
import { LED_ASK_OPS } from '../../../src/core/leader/led-asks-gateway.js'
import { LEADER_OWNS_WORDS } from '../../../src/web/routes/approvals-led.js'
import type { BackupLeader } from '../../../src/core/leader/backup-leader.js'
import { NO_ANSWER_NOW_CODES, opFailure } from '../../../src/lib/wait-through-restart.js'
import { loadSources } from '../../helpers/source-files.js'
import { LED_ASKER_CALL_MIN_MS, LED_ASKER_CHAIN_MS, ownersNameOfHost, relayConsume, relayedBody } from '../../../src/web/routes/approvals-relay.js'
import { LED_DOOR_OPS, LED_RELAY_NAME_MS, LED_RELAY_OPS } from '../../../src/core/approvals/led-relay.js'
import { LED_ASK_JOURNAL_KIND } from '../../../src/core/approvals/led-asks.js'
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
  relay.calls.length = 0
  relay.reply = () => ({ sent: false, why: 'no cloud companion is set up' })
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
      // An ask this box made is served while it is held, the switch on or off (servesLedAsk).
      'src/core/approvals/led-asks.ts',
      'src/core/approvals/led-mirrors.ts',
      // The person reads and answers the leader's ask here from the copy of it; his answer waits for the leader's store.
      'src/core/approvals/mac-asks-away.ts',
      // A claim to stand in for an earlier ask names only an ask of the leader's shape (supersedesOf).
      'src/core/approvals/supersedes.ts',
      'src/core/leader/led-asks-gateway.ts',
      // The leader takes such an answer only for an ask of its own shape, and only its own asks are copied.
      'src/core/offline-merge/apply-approval-answer.ts',
      'src/core/replication/kinds/open-asks.ts',
      // A host's call on an ask already taken leaves its kept-local check with the switch off (namesLedAsk).
      'src/replica/kept-local-calls.ts',
      'src/web/routes/approvals-led.ts',
      'src/web/routes/bridge-approvals.ts',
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

  it('on the leader: its own ids reach its store; a led ask\'s id is relayed once while the experiment is on (503 owner_unreachable with notRun when the companion is not reached), and unknown as before while it is off', async () => {
    asLeader()
    for (const r of ROUTES.filter((x) => x.id)) {
      const own = await call(r, MAC_ID)
      expect(own.status, `${r.method} ${r.path}`).not.toBe(503)
      // The experiment off: the leader knows no such ask, and answers this id as it answers any unknown one. Nothing is relayed.
      const off = await call(r, LED_ID)
      expect(off.status, `${r.method} ${r.path}`).toBe(own.status)
      expect(off.body, `${r.method} ${r.path}`).toEqual(own.body)
      expect(relay.calls, `${r.method} ${r.path}`).toEqual([])
      box.experiment = true
      const led = await call(r, LED_ID)
      box.experiment = false
      const made = relay.calls.splice(0)
      if (r.path.endsWith('/consume')) {
        // The leader's own check comes first: this caller is no session seen inside its process, so nothing is relayed.
        expect(led.status).toBe(403)
        expect(led.body.code).toBe('unverified_session')
        expect(made).toEqual([])
        continue
      }
      // Exactly one call, the route's own op, on this id; the leader's store is not read for it.
      expect(made.map((c) => [c.op, c.id]), `${r.method} ${r.path}`).toEqual([[r.path === '/approvals/:id' ? 'get' : r.path.split('/').pop(), LED_ID]])
      expect(led.status, `${r.method} ${r.path}`).toBe(503)
      expect(led.body).toMatchObject({ code: 'owner_unreachable', notRun: true })
      // The words tell an agent to read the ask again, never to make another. The answer route lets only a
      // person through, who reads words for a person: nothing was decided, try again later.
      if (r.path.endsWith('/answer')) {
        expect(led.body.error).toContain('Nothing was decided. Try again in a little while.')
        expect(led.body.error).not.toContain('Do not make a new ask')
      } else expect(led.body.error).toContain('Do not make a new ask')
    }
    // The CLI's loops wait this code out like a lost link, never read it as a refusal (and withdraw).
    expect(NO_ANSWER_NOW_CODES).toContain('owner_unreachable')
    expect(opFailure('Walnut API error (owner_unreachable): asked on the cloud companion')).toMatchObject({ ok: false, noAnswerNow: 'owner_unreachable' })
  })

  it('on a box that keeps led asks: a led ask\'s id reaches its store; the leader\'s ids are 503 leader_only, in words that say the leader owns the ask', async () => {
    asLedBox()
    for (const r of ROUTES.filter((x) => x.id)) {
      const own = await call(r, LED_ID)
      expect(own.status, `${r.method} ${r.path}`).not.toBe(503)
      const mac = await call(r, MAC_ID)
      expect(mac.status, `${r.method} ${r.path}`).toBe(503)
      // The code every follower answers (a waiting command reads it as "no answer now"), never a 404 and never another ask in its place.
      expect(mac.body).toEqual({ error: LEADER_OWNS_WORDS, code: 'leader_only', owner: 'leader' })
    }
    expect(LEADER_OWNS_WORDS).toMatch(/asked on your Mac, which keeps it/)
    // The person who reads it on the phone is told where the step may be by now: asked again, in his list.
    expect(LEADER_OWNS_WORDS).toMatch(/may have asked the step again meanwhile: that new ask is then in your list of approvals, and it is the one to answer\.$/)
    expect(NO_ANSWER_NOW_CODES).toContain('leader_only')
    // No id: the list is its own; a new ask comes only through the backup gateway's hold.
    expect((await call(ROUTES[1]!, '')).status).toBe(200)
    const asked = await call(ROUTES[0]!, '')
    expect(asked.status).toBe(503)
    expect(asked.body).toEqual(LEADER_ONLY)
  })

  it('on a box that took a led ask and has the experiment off now: that ask is still served, and its list; a new ask and every other id are 503 leader_only', async () => {
    Object.assign(box, { follower: true, capability: true, experiment: false, held: [LED_ID] })
    try {
      for (const r of ROUTES.filter((x) => x.id)) {
        expect((await call(r, LED_ID)).status, `${r.method} ${r.path} held`).not.toBe(503)
        for (const id of [MAC_ID, 'apr-C1Zz3_xYz09-QwErTy']) {
          const other = await call(r, id)
          expect(other.status, `${r.method} ${r.path} ${id}`).toBe(503)
          expect(other.body).toEqual(LEADER_ONLY)
        }
      }
      expect((await call(ROUTES[1]!, '')).status, 'the list, while an ask it holds waits').toBe(200)
      const asked = await call(ROUTES[0]!, '')
      expect(asked.status).toBe(503)
      expect(asked.body).toEqual(LEADER_ONLY)
    } finally {
      box.held = []
    }
  })

  it('on a follower that takes no led asks and holds none (no capability, or the experiment off): every route 503 leader_only, as before', async () => {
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

  it('the leader\'s relay: its own checks first, one call to the ask\'s owner, the owner\'s answer handed back, and a host only ever the host view', async () => {
    asLeader()
    box.experiment = true
    const whole = {
      id: LED_ID, status: 'approved', what: 'Push the release', mode: 'tap', digest: 'd'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-31T00:00:00.000Z',
      requester: { host: 'build-box', taskId: 't-marina', sessionId: 's-marina', taskTitle: 'Release the marina build', identity: 'verified' },
      context: { why: 'The checks passed.', summary: 'The checks passed.' }, owner: 'companion',
    }
    relay.reply = (c) => ({ sent: true, status: 200, body: { approval: whole, ...(c.op === 'wait' ? { used: false } : {}) } })
    // A person reads and answers the whole view.
    const got = await request(app).get(`/api/v1/approvals/${LED_ID}`)
    expect(got.status).toBe(200)
    expect(got.body.approval).toEqual(whole)
    const yes = await request(app).post(`/api/v1/approvals/${LED_ID}/answer`).send({ decision: 'approve', digest: whole.digest, device: { name: 'Console', kind: 'web' } })
    expect(yes.status).toBe(200)
    expect(relay.calls.splice(0)).toEqual([{ op: 'get', id: LED_ID }, { op: 'answer', id: LED_ID, decision: 'approve', digest: whole.digest, device: { name: 'Console', kind: 'web' } }])
    // A session, an agent or a script never answers: refused here, and nothing is relayed.
    for (const headers of [{ 'x-walnut-caller-sid': 's-marina' }, { 'x-walnut-caller-kind': 'cli' }]) {
      const no = await request(app).post(`/api/v1/approvals/${LED_ID}/answer`).set(headers).send({ decision: 'approve', digest: whole.digest })
      expect(no.status).toBe(403)
      expect(no.body.code).toBe('human_only')
    }
    expect(relay.calls).toEqual([])
    // A wait and a cancel go back as the host view, whatever the companion sent.
    for (const step of ['wait', 'cancel']) {
      const res = await request(app).post(`/api/v1/approvals/${LED_ID}/${step}`).send({ token: 'tok' })
      expect(res.status).toBe(200)
      expect(JSON.stringify(res.body)).not.toContain('marina build')
      expect(res.body.approval.context).toBeUndefined()
      expect(Object.keys(res.body.approval.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
    }
    expect(relay.calls.splice(0).map((c) => c.op)).toEqual(['wait', 'cancel'])
    // A read that came in from a host is a host view too.
    const fromHost = await request(app).get(`/api/v1/approvals/${LED_ID}`).set('x-walnut-origin', 'host:build-box')
    expect(fromHost.body.approval.context).toBeUndefined()
    expect(relayedBody({ call: { op: 'consume', id: LED_ID }, hostView: true }, { status: 200, body: { approval: whole, used: true } })).toEqual({
      approval: { id: LED_ID, status: 'approved', what: 'Push the release', mode: 'tap', digest: whole.digest, createdAt: whole.createdAt, expiresAt: whole.expiresAt, requester: { host: 'build-box', taskId: 't-marina', sessionId: 's-marina' } },
      used: true,
    })
    // The owner's own refusal is the answer; its "no such ask" is the definite ask_lost; no answer is never a 404.
    relay.reply = () => ({ sent: true, status: 403, body: { error: 'Only the process that asked reads this approval\'s answer.', code: 'bad_token' } })
    expect((await request(app).post(`/api/v1/approvals/${LED_ID}/wait`).send({ token: 'x' })).body.code).toBe('bad_token')
    relay.reply = () => ({ sent: true, status: 404, body: { error: 'No such approval.', code: 'not_found' } })
    const lost = await request(app).post(`/api/v1/approvals/${LED_ID}/wait`).send({ token: 'x' })
    expect(lost.status).toBe(410)
    expect(lost.body.code).toBe('ask_lost')
    relay.reply = () => ({ sent: true, lost: 'The operation timed out' })
    const timedOut = await request(app).post(`/api/v1/approvals/${LED_ID}/cancel`).send({ token: 'x' })
    expect(timedOut.status).toBe(503)
    expect(timedOut.body.code).toBe('owner_unreachable')
    expect(timedOut.body.notRun).toBeUndefined()
  })

  it('a relayed consume: the asker the leader judged goes with it, seen inside its session first; its host as the ask\'s owner names it only when the leader knows both names as one machine', async () => {
    const seen: string[] = []
    const judged = { host: 'build-box', taskId: 't-marina', sessionId: 's-marina', identity: 'verified' as const, taskTitle: 'Release the marina build', cwd: '/home/user/repo' }
    const checks = (requester: typeof judged | { host: string; identity: 'unverified'; check: 'outside' }, refuse = false) => ({
      requesterOf: async () => { seen.push('requesterOf'); return requester },
      assertSeenInside: async () => { seen.push('assertSeenInside'); if (refuse) throw new ApprovalError(403, 'unverified_session', 'not seen inside') },
    })
    const req = { body: { token: 'tok', digest: 'dig', detail: 'git push' }, headers: {} } as never
    relay.reply = () => ({ sent: true, status: 200, body: { approval: { id: LED_ID, requester: { host: 'build-box' } } } })
    const plan = await relayConsume(req, LED_ID, checks(judged))
    expect(seen).toEqual(['requesterOf', 'assertSeenInside'])
    // Only what the store compares crosses: never the task's title or the working directory.
    expect(plan).toEqual({ call: { op: 'consume', id: LED_ID, token: 'tok', digest: 'dig', detail: 'git push', requester: { host: 'build-box', taskId: 't-marina', sessionId: 's-marina', identity: 'verified' } }, hostView: true, timeoutMs: expect.any(Number) })
    // The relayed call has what is left of the asking command's deadline, never the op's whole own.
    expect(plan.timeoutMs).toBeLessThanOrEqual(LED_ASKER_CHAIN_MS)
    expect(plan.timeoutMs).toBeGreaterThanOrEqual(LED_ASKER_CALL_MIN_MS)
    // No mirror of the ask here yet: its host was read from its owner, with the short deadline.
    expect(relay.calls.map((c) => c.op)).toEqual(['get'])
    // Not seen inside its session: refused before anything is relayed.
    relay.calls.length = 0
    await expect(relayConsume(req, LED_ID, checks({ host: 'build-box', identity: 'unverified', check: 'outside' }, true))).rejects.toMatchObject({ status: 403, code: 'unverified_session' })
    expect(relay.calls).toEqual([])
    // The ask's own host, read from its owner: taken only for this Mac's own machine, or two names of one Walnut server.
    const asked: Array<{ op: unknown; timeoutMs: unknown }> = []
    const hostOf = (askHost: string) => (async (call: { op: string }, _send: unknown, timeoutMs: number) => { asked.push({ op: call.op, timeoutMs }); return { status: 200, body: { approval: { requester: { host: askHost } } } } }) as never
    const noMirror = async () => undefined
    expect(await ownersNameOfHost(LED_ID, { host: 'build-box' }, hostOf('build-box'), noMirror)).toBe('build-box')
    expect(await ownersNameOfHost(LED_ID, { host: 'build-box' }, hostOf('other-box'), noMirror)).toBe('build-box')
    expect(await ownersNameOfHost(LED_ID, { host: 'my-laptop', local: true }, hostOf('__local__'), noMirror)).toBe('__local__')
    expect(await ownersNameOfHost(LED_ID, { host: 'my-laptop', local: true }, hostOf('build-box'), noMirror)).toBe('my-laptop')
    expect(await ownersNameOfHost(LED_ID, { host: 'build-box' }, (async () => ({ status: 503, body: { code: 'owner_unreachable' } })) as never, noMirror)).toBe('build-box')
    // Asked of the owner only with no mirror, and then briefly: the asking command waits on this chain.
    expect(asked).toEqual(Array.from({ length: 4 }, () => ({ op: 'get', timeoutMs: LED_RELAY_NAME_MS })))
    // With this leader's mirror of the ask the host is known here: the same rule, and nothing is asked.
    asked.length = 0
    const never = (async () => { throw new Error('the owner must not be asked') }) as never
    expect(await ownersNameOfHost(LED_ID, { host: 'build-box' }, never, async () => 'build-box')).toBe('build-box')
    expect(await ownersNameOfHost(LED_ID, { host: 'build-box' }, never, async () => 'other-box')).toBe('build-box')
    expect(await ownersNameOfHost(LED_ID, { host: 'my-laptop', local: true }, never, async () => '__local__')).toBe('__local__')
    expect(await ownersNameOfHost(LED_ID, { host: 'my-laptop', local: true }, never, async () => 'build-box')).toBe('my-laptop')
    expect(asked).toEqual([])
  })

  it('the relay reads and writes no approval: every id route names its relay once, and the relay files call nothing of the store', () => {
    const text = fs.readFileSync(path.join(ROOT, 'src/web/routes/approvals-v1.ts'), 'utf8')
    const handlers = text.split(/^approvalsV1Router\.(?:get|post|put|patch|delete)\(/m).slice(1)
    const relayOf: Record<string, string> = { "'/approvals/:id'": 'relayGet', "'/approvals/:id/wait'": 'relayWait', "'/approvals/:id/consume'": 'relayConsume', "'/approvals/:id/cancel'": 'relayCancel', "'/approvals/:id/answer'": 'relayAnswer' }
    const named: string[] = []
    for (const h of handlers) {
      const route = h.slice(0, h.indexOf(','))
      const uses = h.match(/relay: \(\) => (relay[A-Z][a-z]+)\(/g) ?? []
      if (!route.includes(':id')) { expect(uses, route).toEqual([]); continue }
      expect(uses, route).toEqual([`relay: () => ${relayOf[route]}(`])
      named.push(relayOf[route]!)
    }
    // One relay per route that names an id, and the door's ops are those routes.
    expect(named.sort()).toEqual(['relayAnswer', 'relayCancel', 'relayConsume', 'relayGet', 'relayWait'])
    expect([...LED_RELAY_OPS].sort()).toEqual(ROUTES.filter((r) => r.id).map((r) => (r.path === '/approvals/:id' ? 'get' : r.path.split('/').pop()!)).sort())
    // The answer route's person check is the gate of its relay too: the same `owned` call names both.
    expect(handlers.find((h) => h.startsWith("'/approvals/:id/answer'"))).toMatch(/gate: \(\) => personOnly\(req, res, 'answers an approval'\), relay: \(\) => relayAnswer\(/)
    expect(text).toMatch(/if \(on\.gate && !on\.gate\(\)\) return undefined\n    return rule\.own \? answer\(res, next, \(\) => work\(rule\.led\)\) : answerByRelay\(res, next, on\.relay\)/)
    // Nothing on the relay's path touches a store: authority never moves to the leader.
    const STORE_CALLS = /\b(createApproval|answerApproval|waitApproval|waitApprovalByTokenHash|consumeApproval|cancelApproval|cancelInternal|withdrawAskedAgain|noteAskedAgain|noteAskerRead|markAskerTold|setApprovalSummary|getApproval|listApprovals|updateJsonFile|writeJsonFile)\(/
    for (const file of ['src/web/routes/approvals-relay.ts', 'src/core/approvals/led-relay.ts']) {
      expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).not.toMatch(STORE_CALLS)
    }
  })

  it('the forward keeps a read or an answer of a led ask on the box that made it, only while it keeps led asks', async () => {
    expect(ownAskIdOf('GET', `/approvals/${LED_ID}`)).toBe(LED_ID)
    expect(ownAskIdOf('HEAD', `/approvals/${LED_ID}`)).toBe(LED_ID)
    expect(ownAskIdOf('POST', `/approvals/${LED_ID}/answer`)).toBe(LED_ID)
    expect(ownAskIdOf('POST', `/Approvals/${LED_ID}/Answer`)).toBe(LED_ID)
    for (const [m, p] of [['GET', `/approvals/${MAC_ID}`], ['POST', `/approvals/${MAC_ID}/answer`], ['GET', '/approvals'], ['POST', '/approvals'],
      ['POST', `/approvals/${LED_ID}`], ['GET', `/approvals/${LED_ID}/answer`], ['POST', `/approvals/${LED_ID}/wait`], ['GET', `/approvals/${LED_ID.toLowerCase()}`]] as const) {
      expect(ownAskIdOf(m, p), `${m} ${p}`).toBeNull()
    }
    // A Mac that answers: every approvals call is carried to it, except a led ask's on a box that keeps them.
    const answering: PrimarySnapshot = { bridge: true, heard: true, lastSeenAt: Date.now(), leading: 0, backupAllowed: true, takeoverMs: 60_000 }
    /** The ids the forward asked about: only an id of this box's own shape is ever asked. */
    const served: string[] = []
    const run = async (keeps: boolean | undefined, url: string, method: 'get' | 'post') => {
      const sent: string[] = []
      const forward = createV1Forward({
        now: () => Date.now(), enabled: () => true, primary: async () => answering,
        call: async (params) => { sent.push(String(params.url)); return { ok: true, result: { status: 200, headers: {}, data: Buffer.from('{"by":"mac"}').toString('base64') } } },
        ...(keeps === undefined ? {} : { servesLedAsk: (id: string) => { served.push(id); return keeps } }),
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
    // Asked by the id, so an ask still held is kept here with the switch off (led-asks.ts servesLedAsk).
    expect([...new Set(served)]).toEqual([LED_ID])
  })
})

describe('every approvals op is the gateway\'s by the same rule', () => {
  const W = 'wprimary0001'
  const SID = 'aaaaaaaa-1111-4111-8111-111111111111'
  function gateway(o: { takes?: boolean; serves?: boolean; macTakesBack?: boolean; linkHas?: boolean; leads?: boolean; hold?: string | undefined; op?: BackupGatewayDeps['executeOp'] } = {}) {
    const ran: Array<{ name: string; ctx: Record<string, unknown> }> = []
    const sent: Array<Record<string, any>> = []
    const held: Array<{ proof: unknown; sid: string; host: string; epoch: number; hostNames?: { taskId: string } }> = []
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
        // An ask of its own is served while the switch is on, or while its store still holds it (`serves`).
        serves: async () => o.serves ?? o.takes !== false,
        macTakesBack: async () => o.macTakesBack !== false,
        linkHas: () => o.linkHas !== false,
        hold: (proof, sid, host, epoch, hostNames) => { held.push({ proof, sid, host, epoch, ...(hostNames ? { hostNames } : {}) }); return 'hold' in o ? o.hold : 'f'.repeat(48) },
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

  it('a session the copy does not hold is taken on its host\'s word alone: the task its frame names, a verified proof over a link that says caller-proof-v1', async () => {
    const UNKNOWN = 'dddddddd-1111-4111-8111-111111111111'
    const named = { callerSid: UNKNOWN, caller: { taskId: 't-kept-07', host: 'build-box' }, proof: VERIFIED }
    for (const args of [{ what: 'Push', detail: 'd', single_use: true }, { what: 'Send the note' }]) {
      const g = gateway()
      const taken = await g.answer(g.frame('approval_request', args, named))
      expect(taken.result, JSON.stringify(taken)).toMatchObject({ viaLeader: true })
      expect(g.ran.map((r) => r.name)).toEqual(['approval_request'])
      // The frame's task rides in the hold and nowhere else: not in the op's arguments, not in its context.
      expect(g.held).toEqual([{ proof: VERIFIED, sid: UNKNOWN, host: 'build-box', epoch: 2, hostNames: { taskId: 't-kept-07' } }])
      expect(JSON.stringify(g.ran[0])).not.toContain('t-kept-07')
    }
    const refused: Array<[string, Parameters<typeof gateway>[0], Parameters<ReturnType<typeof gateway>['frame']>[2]]> = [
      ['its frame names no task', {}, { ...named, caller: { host: 'build-box' } }],
      ['its proof is not verified', {}, { ...named, proof: { v: 1, verified: false, pid: 7 } }],
      ['it carries no proof', {}, { callerSid: UNKNOWN, caller: named.caller }],
      ['its link does not say caller-proof-v1', { linkHas: false }, named],
    ]
    for (const [label, o, over] of refused) {
      const g = gateway(o)
      const r = await g.answer(g.frame('approval_request', { what: 'Send the note' }, over))
      expect(g.ran, label).toEqual([])
      expect(g.held, label).toEqual([])
      expect(r.error, label).toBe(needsPrimary('approval_request'))
    }
    // A session the copy holds is never named by the host: on another host, or under another task, it stays refused, proof or not.
    for (const [label, over] of [
      ['another host\'s session', { callerSid: 'bbbbbbbb-1111-4111-8111-111111111111', caller: { taskId: 't-acme-02' }, proof: VERIFIED }],
      ['another task than the copy gives it', { caller: { taskId: 't-kept-07' }, proof: VERIFIED }],
    ] as const) {
      const g = gateway()
      const r = await g.answer(g.frame('approval_request', { what: 'Push', detail: 'd', single_use: true }, over))
      expect(g.ran, label).toEqual([])
      expect(r.error, label).toBe(needsPrimary('approval_request'))
    }
    // A known session's hold never carries the host's naming, whatever its frame says.
    const known = gateway()
    await known.answer(known.frame('approval_request', { what: 'Push', detail: 'd', single_use: true }, { proof: VERIFIED }))
    expect(known.held[0]).not.toHaveProperty('hostNames')
    // Its consume, and a withdrawal with no token, name the asker the same way; a wait names nobody.
    const spend = gateway()
    await spend.answer(spend.frame('approval_consume', { id: LED_ID, token: 't', digest: 'd', detail: 'd' }, named))
    await spend.answer(spend.frame('approval_cancel', { id: LED_ID }, named))
    await spend.answer(spend.frame('approval_wait', { id: LED_ID, token: 't' }, named))
    await spend.answer(spend.frame('approval_consume', { id: LED_ID, token: 't', digest: 'd', detail: 'd' }, { ...named, proof: { v: 1, verified: false } }))
    await spend.answer(spend.frame('approval_consume', { id: LED_ID, token: 't', digest: 'd', detail: 'd' }, { proof: VERIFIED }))
    expect(spend.held).toEqual([
      { proof: VERIFIED, sid: UNKNOWN, host: 'build-box', epoch: 2, hostNames: { taskId: 't-kept-07' } },
      { proof: VERIFIED, sid: UNKNOWN, host: 'build-box', epoch: 2, hostNames: { taskId: 't-kept-07' } },
      { proof: { v: 1, verified: false }, sid: UNKNOWN, host: 'build-box', epoch: 2 },
      { proof: VERIFIED, sid: SID, host: 'build-box', epoch: 2 },
    ])
  })

  it('wait, consume and cancel: an id this box made is answered whoever leads; the Mac\'s id never', async () => {
    for (const op of ['approval_wait', 'approval_consume', 'approval_cancel']) {
      for (const leads of [true, false]) {
        const g = gateway({ leads })
        const own = await g.answer(g.frame(op, { id: LED_ID, token: 't' }, leads ? {} : { epoch: 2 }))
        expect(own.result, `${op} leads=${leads}`).toMatchObject({ viaLeader: true })
        expect(g.ran.map((r) => r.name)).toEqual([op])
        // The Mac's id is never served here. A session's wait on one, on a host this box leads, is told to
        // ask the step again (led-asks-gateway.ts askAgainRefusal); every other call hears what it always did.
        const mac = await g.answer(g.frame(op, { id: MAC_ID, token: 't' }))
        if (op === 'approval_wait' && leads) expect(mac).toMatchObject({ errorCode: 'needs_leader', detail: { why: 'ask_on_mac', ask_again: true } })
        else expect(mac.errorCode, op).toBe('hub_unreachable')
        expect(g.ran).toHaveLength(1)
      }
      // "Ask again" only where a new ask of that caller would be considered, and only to a link that passes it on.
      for (const without of [{ linkHas: false }, { macTakesBack: false }, { takes: false }]) {
        const g = gateway(without)
        const r = await g.answer(g.frame(op, { id: MAC_ID, token: 't' }))
        expect(r.errorCode, `${op} ${JSON.stringify(without)}`).toBe('hub_unreachable')
        // Why it was not taken, for the logs (not-taken-why.ts), and no word of asking again.
        expect(r.detail).toEqual({ why: 'led_ask' })
        expect(g.ran).toEqual([])
      }
      const bare = gateway()
      for (const over of [{ callerSid: 'external' }, { callerSid: '' }]) expect((await bare.answer(bare.frame(op, { id: MAC_ID, token: 't' }, over))).errorCode, op).toBe('hub_unreachable')
      expect((await bare.answer(bare.frame(op, { id: 'not an id', token: 't' }))).errorCode, op).toBe('hub_unreachable')
      expect(bare.ran).toEqual([])
      // The experiment off, and no such ask in its store: an id of its own shape is not served either.
      const off = gateway({ takes: false })
      const r = await off.answer(off.frame(op, { id: LED_ID, token: 't' }))
      expect(r.error).toBe(needsPrimary(op))
      expect(off.ran).toEqual([])
      // The experiment off, and the ask still in its store: served until it ends, whoever leads. The
      // switch stops new asks only; an ask of the Mac's is still never served, and never asked again.
      for (const leads of [true, false]) {
        const kept = gateway({ takes: false, serves: true, leads })
        const own = await kept.answer(kept.frame(op, { id: LED_ID, token: 't' }, leads ? {} : { epoch: 2 }))
        expect(own.result, `${op} off, held, leads=${leads}`).toMatchObject({ viaLeader: true })
        expect(kept.ran.map((x) => x.name)).toEqual([op])
        const mac = await kept.answer(kept.frame(op, { id: MAC_ID, token: 't' }))
        expect(mac.errorCode, op).toBe('hub_unreachable')
        expect(mac.detail).toEqual({ why: leads ? 'led_ask' : 'not_leading' })
        expect(kept.ran).toHaveLength(1)
      }
    }
    // Off with an ask held: a new ask is still not taken.
    const closing = gateway({ takes: false, serves: true })
    expect((await closing.answer(closing.frame('approval_request', { what: 'With the switch off' }))).error).toBe(needsPrimary('approval_request'))
    expect(closing.ran).toEqual([])
    expect(closing.held).toEqual([])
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

describe('the leader\'s copy of a led ask is a mirror nobody here decides', () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  const MIRRORS = 'src/core/approvals/led-mirrors.ts'
  const EFFECTS = 'src/core/approvals/led-mirror-effects.ts'
  const APPLY = 'src/core/offline-merge/apply-approval-state.ts'
  /** Every store call that decides, reads for an asker, or writes an approval. */
  const DECIDES = /\b(createApproval|answerApproval|waitApproval|waitApprovalByTokenHash|consumeApproval|cancelApproval|cancelInternal|withdrawAskedAgain|noteAskedAgain|noteAskerRead|markAskerTold|releaseAskerTold|setApprovalSummary)\(/

  it('a mirror\'s view is written by one function, called only where the companion\'s journal is applied', async () => {
    const src = await loadSources(ROOT, ['src', 'web/src'])
    expect(src.filesWith(/\bimportLedAskState\(/).sort()).toEqual([MIRRORS, APPLY].sort())
    // In the mirrors' file the view is assigned in that one function, and the file is written nowhere else.
    const text = read(MIRRORS)
    const from = text.indexOf('export async function importLedAskState')
    const to = text.indexOf('export async function noteLedAskLost')
    const writes = [...text.matchAll(/file\.mirrors(?:\[\w+\] = |\.push\()/g)].map((m) => m.index!)
    expect(writes).toHaveLength(2)
    for (const at of writes) expect(at > from && at < to, 'a mirror is put in the file only by the import').toBe(true)
    // And no line anywhere on the mirrors' side assigns a view, or a field of one.
    for (const f of [MIRRORS, EFFECTS, APPLY, 'src/core/approvals/approval-lists.ts']) expect(read(f), f).not.toMatch(/\.view(\.\w+)?\s*=[^=]/)
    expect(src.filesWith(/\bledMirrorsFile\(/)).toEqual([MIRRORS])
    // (The home manifest names the file in the words of its directory's entry; it writes nothing.)
    expect(src.filesWith(/led-mirrors\.json/).filter((f) => f !== 'src/core/home-manifest/home-entries.ts')).toEqual([MIRRORS])
  })

  it('his answer to an ask of the leader\'s is decided by the leader\'s store alone: written on the companion by one file, applied by one, from the companion\'s journal only', async () => {
    const src = await loadSources(ROOT, ['src'])
    const AWAY = 'src/core/approvals/mac-asks-away.ts'
    const ANSWER = 'src/core/offline-merge/apply-approval-answer.ts'
    expect(src.filesWith(/kind: 'approval-answer'/)).toEqual([AWAY])
    expect(src.filesWith(/\bapplyApprovalAnswer\(/).sort()).toEqual([ANSWER, 'src/core/offline-merge/apply-v2.ts'].sort())
    expect(read(ANSWER).indexOf('ctx.hostKey !== COMPANION_HANDOVER_HOST')).toBeGreaterThan(-1)
    // Only the answer route takes one, behind its person check; only the asking route carries one to a new ask.
    expect(src.filesWith(/\banswerMacAsk\(/).sort()).toEqual([AWAY, 'src/web/routes/approvals-v1.ts'].sort())
    expect(src.filesWith(/\baskWithHisAnswer(<[^(]*>)?\(/).sort()).toEqual([AWAY, 'src/web/routes/approvals-v1.ts'].sort())
    // On the companion only its own asks are ever decided in its store.
    expect(read(AWAY).match(/\banswerApproval\((\w+)/g)).toEqual(['answerApproval(again'])
    expect(read(AWAY)).not.toMatch(/\b(waitApproval|consumeApproval|cancelApproval|updateJsonFile|writeJsonFile)\(/)
    // A yes he takes back leaves this box's own ask of the step too (askedAgainHere, `y.owner`): the one ask it withdraws.
    expect(read(AWAY).match(/\bcancelInternal\([^,]*,/g)).toEqual(['cancelInternal(again.id,'])
  })

  it('the state is applied only from the companion\'s journal, and the kind is written only by the box that keeps the ask', async () => {
    const src = await loadSources(ROOT, ['src'])
    expect(read(APPLY)).toMatch(/if \(ctx\.hostKey !== COMPANION_HANDOVER_HOST\) throw new RefusedWrite\(/)
    expect(read(APPLY).indexOf('ctx.hostKey !== COMPANION_HANDOVER_HOST')).toBeLessThan(read(APPLY).indexOf('importLedAskState('))
    expect(LED_ASK_JOURNAL_KIND).toBe('approval-state')
    expect(src.filesWith(/kind: 'approval-state'/)).toEqual(['src/core/approvals/led-state.ts'])
    expect(src.filesWith(/\bapplyApprovalState\(/).sort()).toEqual([APPLY, 'src/core/offline-merge/apply-v2.ts'].sort())
  })

  it('the one other mark, lost, is set only on the companion\'s own word that it has no such ask', async () => {
    const src = await loadSources(ROOT, ['src', 'web/src'])
    expect(src.filesWith(/\bnoteLedAskLost\(/).sort()).toEqual([MIRRORS, EFFECTS, 'src/web/routes/approvals-relay.ts'].sort())
    // Each caller names the companion's own "lost" answer right there.
    expect(read('src/web/routes/approvals-relay.ts')).toMatch(/ASK_LOST_CODE[^\n]*\n?[^\n]*noteLedAskLost\(/)
    const effects = read(EFFECTS)
    const calls = [...effects.matchAll(/^.*noteLedAskLost\(.*$/gm)].map((m) => m[0])
    expect(calls.length).toBeGreaterThan(0)
    for (const line of calls) expect(line, line).toMatch(/status === 410/)
  })

  it('nothing on the mirrors\' side decides an approval or reads one for an asker; a mirror never names the push channel', () => {
    for (const f of [MIRRORS, EFFECTS, APPLY, 'src/core/approvals/approval-lists.ts']) expect(read(f), f).not.toMatch(DECIDES)
    // What the effects do to the ask itself is a call to the companion's door, and only these two.
    // (and a read of one open ask, which decides nothing: whether the companion answers now).
    const sent = [...read(EFFECTS).matchAll(/relayLedAsk\(\{ op: '([a-z]+)'/g)].map((m) => m[1])
    expect(sent.sort()).toEqual(['cancel', 'cancel', 'get', 'tell'])
    expect(read(EFFECTS)).toMatch(/relayLedAsk\(\{ op: 'cancel', id, duplicateOf: \{ id: hereId, askKeyHash \}/)
    // The second withdrawal: an ask asked again for one of the leader's own, which the leader says stays (supersedes.ts).
    expect(read(EFFECTS)).toMatch(/relayLedAsk\(\{ op: 'cancel', id, earlier: \{ id: earlierId, how \}, reason \}\)/)
    // The store of the leader names a mirror only to count it and to find a copy of its asking write.
    const store = read('src/core/approvals/store.ts')
    expect([...store.matchAll(/\b(ledMirrorRows|mirrorsOnHisDevices|askedHereToo|rearmMirrorNotices|ledMirror|listLedMirrors)\b/g)].map((m) => m[1]).filter((v, i, a) => a.indexOf(v) === i).sort()).toEqual(['askedHereToo', 'mirrorsOnHisDevices', 'rearmMirrorNotices'])
    // What it counts is rows made for the count: a mirror past its end or one it cannot hear of is left out there, never written.
    expect(read(EFFECTS)).not.toMatch(/updateJsonFile|writeJsonFile/)
    expect(store).not.toMatch(/importLedAskState|noteLedAskLost|ledMirrorsFile/)
    // The screens hear of a mirror; the push channel never does.
    expect(read(MIRRORS)).toMatch(/bus\.emit\(APPROVAL_CHANGED, \{ id: m\.id, status: view\.status, approval: view \}, \['web-ui'\], \{ source: 'approvals' \}\)/)
    expect(read(MIRRORS)).not.toMatch(/'approvals'\]/)
  })

  it('the door\'s ops are the routes\' and the one telling; only the mirrors\' effects send that one', async () => {
    expect([...LED_DOOR_OPS]).toEqual([...LED_RELAY_OPS, 'tell'])
    const src = await loadSources(ROOT, ['src', 'web/src'])
    expect(src.filesWith(/op: 'tell'/)).toEqual([EFFECTS])
    expect(src.filesWith(/\bduplicateOf: \{ id: /)).toEqual([EFFECTS])
    // A withdrawal with no token and no asker is bound to the asking write's hash, checked in the companion's store.
    const door = read('src/web/routes/bridge-approvals.ts')
    expect(door).toMatch(/if \(!rec\.askKeyHash \|\| rec\.askKeyHash !== dup\.askKeyHash\) throw new store\.ApprovalError\(409, 'not_duplicate'/)
    expect(door.indexOf("'not_duplicate'")).toBeLessThan(door.indexOf('store.cancelInternal(id, reason)'))
    // The other one, for an ask asked again, is bound to the ask it names and to nobody waiting on it: both judged
    // inside the store's locked write (withdrawAskedAgain), which only the door calls.
    expect(src.filesWith(/\bearlier: \{ id: earlierId\b/)).toEqual([EFFECTS])
    expect(src.filesWith(/\bwithdrawAskedAgain\(/).sort()).toEqual(['src/core/approvals/store.ts', 'src/web/routes/bridge-approvals.ts'])
    const store = read('src/core/approvals/store.ts')
    const withdraw = store.slice(store.indexOf('export async function withdrawAskedAgain('), store.indexOf('\n}\n', store.indexOf('export async function withdrawAskedAgain(')))
    expect(withdraw).toMatch(/refuse: \(rec\) => \(rec\.supersedes !== earlier\.id \? new ApprovalError\(409, 'not_asked_again'/)
    expect(withdraw).toMatch(/earlier\.how === 'kept' && rec\.askerWaitedAt \? new ApprovalError\(409, 'asker_waits'/)
    // The mark an ask's command sets by waiting on it is never set on one already withdrawn: one of the two holds.
    expect(store).toMatch(/if \(!r\?\.owner \|\| !r\.supersedes \|\| r\.askerWaitedAt \|\| r\.status === 'canceled'\) return file\n\s*r\.askerWaitedAt = /)
  })
})

describe('the door\'s senders are called only where there is a reason', () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  const RELAY = 'src/core/approvals/led-relay.ts'
  const ROUTE_RELAY = 'src/web/routes/approvals-relay.ts'
  const EFFECTS = 'src/core/approvals/led-mirror-effects.ts'
  /** The code of a file: its comment lines left out (a doc line may name an op). */
  const code = (f: string) => read(f).split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n')

  it('relayLedAsk is named only by its own file, the routes\' relay and the mirrors\' effects', async () => {
    const src = await loadSources(ROOT, ['src', 'web/src'])
    // Named at all, not only called: a file that takes it under another name is listed too.
    expect(src.filesWith(/\brelayLedAsk\b/).sort()).toEqual([EFFECTS, RELAY, ROUTE_RELAY].sort())
  })

  it('postToCloudApprovals is named only where it is made, by the relay, and in the list of outward doors', async () => {
    const src = await loadSources(ROOT, ['src', 'web/src'])
    expect(src.filesWith(/\bpostToCloudApprovals\b/).sort()).toEqual(['src/core/cloud-ingest.ts', RELAY, 'src/core/leader/switch/doors.ts'].sort())
    // The list of doors only names it; nothing there calls it.
    expect(code('src/core/leader/switch/doors.ts')).not.toMatch(/postToCloudApprovals\(/)
    // And nothing else posts to the door's path.
    expect(src.filesWith(/\/ingest\$\/, '\/approvals'/)).toEqual(['src/core/cloud-ingest.ts'])
  })

  it('a person\'s answer is relayed only by the answer route\'s plan, behind its person check', async () => {
    const src = await loadSources(ROOT, ['src', 'web/src'])
    // Every call of the sender names its op right there, so the ops a file sends can be read.
    for (const f of [ROUTE_RELAY, EFFECTS]) {
      const calls = code(f).match(/\brelayLedAsk\(/g) ?? []
      const literal = code(f).match(/\brelayLedAsk\((\{ op: '[a-z]+'|p\.call, undefined, p\.timeoutMs\))/g) ?? []
      expect(literal.length, f).toBe(calls.length)
    }
    // The mirrors' effects never name an answer, in any form.
    expect(code(EFFECTS)).not.toMatch(/['"`]answer['"`]/)
    expect(code(EFFECTS)).not.toMatch(/\bdecision\b/)
    // The routes' relay builds an answer in one place, relayAnswer, which only the answer route names, after its person check.
    const relay = code(ROUTE_RELAY)
    expect(relay.match(/op: 'answer'/g)).toHaveLength(1)
    const answerFn = relay.slice(relay.indexOf('export function relayAnswer('), relay.indexOf('\n}\n', relay.indexOf('export function relayAnswer(')))
    expect(answerFn).toContain("op: 'answer'")
    expect(src.filesWith(/\brelayAnswer\b/).sort()).toEqual([ROUTE_RELAY, 'src/web/routes/approvals-v1.ts'].sort())
    expect(code('src/web/routes/approvals-v1.ts').match(/\brelayAnswer\(/g)).toHaveLength(1)
    // Among every file that can reach the door, an answer op is written only there.
    for (const f of src.filesWith(/\b(relayLedAsk|postToCloudApprovals|LedRelayCall)\b/)) {
      if (f === ROUTE_RELAY || f === RELAY) continue
      expect(code(f), f).not.toMatch(/op: 'answer'/)
    }
    // The relay's own file only lists the op; it builds no call.
    expect(code(RELAY).match(/'answer'/g)).toHaveLength(1)
  })
})

describe('one reading of a call\'s body, on the leader\'s route, in its relay and at the companion\'s door', () => {
  it('the three files read the wait, the answer, the consume and the withdrawal through the one parser, and none reads those fields itself', () => {
    const BODY = 'src/web/routes/approvals-body.ts'
    const readers = ['src/web/routes/approvals-v1.ts', 'src/web/routes/approvals-relay.ts', 'src/web/routes/bridge-approvals.ts']
    const text = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    // A field read one way on the route and another way at the door would let one call mean two things.
    for (const f of readers) {
      expect(text(f), f).toMatch(/from '\.\/approvals-body\.js'/)
      for (const fn of ['waitOf', 'answerOf', 'consumeOf', 'cancelOf']) expect(text(f), `${f} ${fn}`).toContain(`${fn}(`)
      // The wait's hold and reader, the answer's device and decision, the withdrawal's reason: read in the parser alone.
      expect(text(f), f).not.toMatch(/body\.(wait_ms|reader|reason)\b|device\.(kind|name)\b|APPROVAL_WAIT_MAX_MS|String\(body\.decision/)
      expect(text(f), f).not.toMatch(/const str = |function str\(/)
    }
    expect(text(BODY)).toMatch(/export function str\(/)
    expect(text('src/web/routes/approvals-led.ts')).not.toMatch(/function str\(/)
  })
})

describe('a led ask\'s count of its changes is kept with it', () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

  it('every locked write of the store counts the change, in the write; the count is made nowhere else', async () => {
    const store = read('src/core/approvals/store.ts')
    const writes = store.split('updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, ').slice(1)
    // A write added to the store is red here until it counts what it changes (or is listed with its reason).
    expect(writes).toHaveLength(13)
    expect(store.match(/updateJsonFile</g)).toHaveLength(13)
    for (const w of writes) {
      // The write and the rest of its function: it stamps the record itself, or settles the clock, which stamps what it expires.
      const fn = w.slice(0, w.indexOf('\n}\n'))
      expect(/\bstampLedRev\(|\bsettleClock\(file/.test(fn), fn.slice(0, 200)).toBe(true)
    }
    const settle = store.slice(store.indexOf('function settleClock('), store.indexOf('\n}\n', store.indexOf('function settleClock(')))
    expect(settle).toMatch(/a\.status = 'expired'\n\s*stampLedRev\(a\)/)
    // A new led ask starts with a count.
    expect(store).toMatch(/owner: 'companion' as const, led: \{ host: input\.led\.host, epoch: input\.led\.epoch \}, stateRev: now \}/)
    // The count is set only by that one function, called only by the store; nothing keeps one in memory.
    const src = await loadSources(ROOT, ['src', 'web/src'])
    expect(src.filesWith(/\bstampLedRev\(/).sort()).toEqual(['src/core/approvals/led-state.ts', 'src/core/approvals/store.ts'])
    expect(src.filesWith(/\.stateRev\s*=[^=]/)).toEqual(['src/core/approvals/led-state.ts'])
    const state = read('src/core/approvals/led-state.ts')
    expect(state).not.toMatch(/lastRev|nextRev/)
    expect(state).toMatch(/if \(rec\.owner\) rec\.stateRev = Math\.max\(now, \(rec\.stateRev \?\? 0\) \+ 1\)/)
    // What is written for the leader is the record's own count, for a change and for a rewrite alike.
    expect(state).toMatch(/const rev = rec\.stateRev \?\? 1\n/)
    expect(state.match(/journalLedAskState\(rec, (view|own\.viewOf\(rec\))\)/g)).toHaveLength(2)
    // No client reads the count: it is in no view.
    expect(store).toMatch(/consumedBy: _reader, stateRev: _rev, supersedesProof: _proof, \.\.\.view \} = rec/)
  })
})

