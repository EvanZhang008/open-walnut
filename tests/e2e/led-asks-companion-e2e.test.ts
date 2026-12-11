/**
 * Led asks end to end on a real cloud-mode server (src/core/approvals/led-asks.ts): while the
 * companion leads a host, a session's approval request is made in the companion's own store, the
 * phone lists and answers it there, and the host's waiting command reads and spends the answer.
 *
 * Real: the server (cloud mode, the `lead-approvals` capability named), its backup leader (it
 * takes the lead from the stand-in host's own witness report and claim), the bridge door, the op
 * registry and the approvals routes, the store's file, the forward and the device check.
 * Stand-ins: the host's Walnut server (a bridge socket that answers the leader's commands and
 * sends `gateway-request` frames, as providers/follower-gateway-core.ts relays a call), the
 * phone (HTTP with a paired device's token), and, in the last part, the Mac (HTTP with its own
 * machine credential at the two doors it uses for the hand-back). No session runs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('led-asks-companion', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  // The companion's four defaults, and the one this file is about (off until a box names it).
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createDevice } from '../../src/core/device-auth.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { addTask } from '../../src/core/task-manager.js'
import { addBridgeConnectedHandler, closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { LEADER_OPS } from '../../src/core/leader/backup-gateway.js'
import { _resetCompanionJournalForTesting, companionJournalDir } from '../../src/core/companion-journal.js'
import { LED_ASK_JOURNAL_KIND, ledAsksFile } from '../../src/core/approvals/led-asks.js'
import { _resetLedStateForTesting, tellLedAsker, toldMessageId } from '../../src/core/approvals/led-state.js'
import { ownerOfApprovalId } from '../../src/core/approvals/approval-owner.js'
import { CALLER_PROOF_CAPABILITY } from '../../src/providers/gateway-core.js'
import { PROGRAM_CLIENT } from '../../src/lib/tool-answer-size.js'
import { newCallId } from '../../src/lib/op-call-id.js'
import { singleUseProblem } from '../../src/core/approvals/cli-core.js'

const WALNUT = 'walnut-led-asks'
const HOST = 'build-box'
const PLAIN_HOST = 'plain-box'
const SID = '11111111-2222-4333-8444-555555555501'
const PLAIN_SID = '11111111-2222-4333-8444-555555555502'
const UNKNOWN_SID = '11111111-2222-4333-8444-555555555503'
const OTHER_SID = '11111111-2222-4333-8444-555555555504'
const TASK_TITLE = 'Release the marina build'
const DETAIL = 'git push origin main (3 commits)'
const WHY = 'The release branch is ready and the checks passed.'

let server: Server
let port = 0
let phone = ''
let taskId = ''
let otherTaskId = ''
const sockets = new Set<WebSocket>()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Reply = { ok: boolean; result?: Record<string, any>; code?: string; message?: string; api?: { status?: number; code?: string }; detail?: unknown }

/** A host's Walnut server as the companion sees it: its bridge, its leader book, the calls it relays. */
interface FakeHost {
  alias: string
  book: { epoch: number; holder: 'primary' | 'backup' }
  /** Every `leader.deliver` the companion sent this host. */
  delivered: Array<Record<string, any>>
  /** One relayed call, as follower-gateway-core.ts sends it; the companion's `gateway-result`. */
  call: (name: string, args: Record<string, unknown>, opts?: { sid?: string; taskId?: string; epoch?: number; proof?: unknown; noProof?: true }) => Promise<Reply>
}

async function fakeHost(alias: string, capabilities: string[]): Promise<FakeHost> {
  const token = (await createDevice(`bridge-${alias}`, { kind: 'machine' })).token
  const ws = new WebSocket(`ws://127.0.0.1:${port}/bridge`, { headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: 20_000 })
  sockets.add(ws)
  ws.on('error', () => {})
  const book: FakeHost['book'] = { epoch: 1, holder: 'primary' }
  const delivered: FakeHost['delivered'] = []
  const results = new Map<number, (r: Reply) => void>()
  const send = (frame: Record<string, unknown>) => ws.send(JSON.stringify(frame))
  ws.on('message', (data) => {
    const cmd = JSON.parse(data.toString()) as Record<string, any>
    if (cmd.cmd === 'leader.witness') {
      // The host has not heard its primary for a long time: it lets the companion lead.
      send({ id: cmd.id, ok: true, walnuts: [{ walnutId: WALNUT, epoch: book.epoch, holder: book.holder, primaryConnected: false, primaryHeardAgoMs: 3_600_000 }] })
    } else if (cmd.cmd === 'leader.claim') {
      book.epoch = cmd.epoch
      book.holder = 'backup'
      send({ id: cmd.id, ok: true, epoch: cmd.epoch })
    } else if (cmd.cmd === 'gateway-result') {
      send({ id: cmd.id, ok: true })
      const done = results.get(cmd.relayId)
      results.delete(cmd.relayId)
      // The reply's fields as every server writes them (gateway-core.ts gatewayErrorReplyFields).
      done?.(cmd.error !== undefined
        ? { ok: false, code: cmd.errorCode, message: cmd.error, api: cmd.api, detail: cmd.detail }
        : { ok: true, result: cmd.result })
    } else if (cmd.cmd === 'leader.deliver') {
      // A note for a session here, from the box that leads this host (offline-host-core.ts deliverFromLeader).
      delivered.push(cmd)
      send({ id: cmd.id, ok: true, result: { delivered: true, targetSessionId: cmd.delivery?.toSid, messageId: cmd.delivery?.messageId } })
    } else send({ id: cmd.id, ok: true })
  })
  const registered = new Promise<void>((resolve) => {
    const off = addBridgeConnectedHandler((a) => { if (a === alias) { off(); resolve() } })
  })
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
  send({ ev: 'hello', hostAlias: alias, sids: [], capabilities })
  await registered
  let relayId = 0
  return {
    alias, book, delivered,
    call: (name, args, opts = {}) => new Promise<Reply>((resolve, reject) => {
      const id = ++relayId
      const timer = setTimeout(() => { results.delete(id); reject(new Error(`no gateway-result for ${name}`)) }, 30_000)
      results.set(id, (r) => { clearTimeout(timer); resolve(r) })
      const sid = opts.sid ?? (alias === HOST ? SID : PLAIN_SID)
      // The host's Walnut server writes the proof for the two ops whose route reads it (gateway-core.ts CALLER_PROOF_OPS).
      const proves = name === 'approval_request' || name === 'approval_consume'
      send({
        ev: 'gateway-request', relayId: id, capability: 'tools.call', callerSid: sid,
        payload: {
          name, args, callId: newCallId(), client: PROGRAM_CLIENT,
          ...(proves && !opts.noProof ? { callerProof: opts.proof ?? { v: 1, verified: true, pid: 4242, process: 'zsh', ranBy: 'walnut approve --single-use' } } : {}),
        },
        walnutId: WALNUT, epoch: opts.epoch ?? book.epoch, answerInMs: 25_000,
        caller: { taskId: opts.taskId ?? taskId, title: TASK_TITLE, host: alias },
      })
    }),
  }
}

async function phoneCall(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${phone}`, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
}

async function setExperiment(on: boolean): Promise<void> {
  await updateConfig({ experimental: { companion_owns_asks: on } })
}

/** What the Mac said it drains (companion-journal.ts drains.json), as its last drain would leave it. */
async function macDrains(kinds: string[]): Promise<void> {
  await fs.mkdir(companionJournalDir(), { recursive: true })
  await fs.writeFile(path.join(companionJournalDir(), 'drains.json'), JSON.stringify({ v: 1, kinds, at: Date.now() }))
  _resetCompanionJournalForTesting()
}

const needsPrimaryWords = (op: string) => `"${op}" needs the Walnut server, which is away. The cloud companion leads meanwhile and answers: messages to sessions on other hosts, ${LEADER_OPS.join(', ')}.`

let host: FakeHost
let plain: FakeHost

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.join(WALNUT_HOME, 'sessions'), { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  phone = (await createDevice('led-asks-phone')).token
  taskId = (await addTask({ title: TASK_TITLE, project: 'Acme' })).task.id
  otherTaskId = (await addTask({ title: 'Tidy the acme docs', project: 'Acme' })).task.id
  // This box's copy of the sessions, as the Mac last pushed it: one session on each host, both running.
  const row = (id: string, h: string, task = taskId) => ({
    id, host: h, task_id: task, task_title: TASK_TITLE, process_status: 'running',
    started_at: new Date().toISOString(), last_active_at: new Date().toISOString(), message_count: 3, cwd: '/home/user/repo',
  })
  await fs.writeFile(path.join(WALNUT_HOME, 'sessions', 'projection.json'), JSON.stringify({
    version: 1, exportedAt: new Date().toISOString(), sessions: [row(SID, HOST), row(PLAIN_SID, PLAIN_HOST), row(OTHER_SID, HOST, otherTaskId)],
  }))
  await setExperiment(true)
  await macDrains([LED_ASK_JOURNAL_KIND])
  host = await fakeHost(HOST, ['send-dedupe-v1', CALLER_PROOF_CAPABILITY])
  plain = await fakeHost(PLAIN_HOST, ['send-dedupe-v1'])
  // The primary was never heard and the takeover window (500 ms) has passed: the real leader asks
  // both witnesses and claims each host at its epoch + 1.
  const leader = (await getBackupLeader())!
  for (let i = 0; i < 40 && !(leader.leadFor(HOST) && leader.leadFor(PLAIN_HOST)); i++) {
    await sleep(200)
    await leader.tick()
  }
  expect(leader.leadFor(HOST)).toEqual({ walnutId: WALNUT, epoch: 2 })
  expect(leader.leadFor(PLAIN_HOST)).toEqual({ walnutId: WALNUT, epoch: 2 })
}, 180_000)

afterAll(async () => {
  closeAllBridges()
  for (const ws of sockets) ws.terminate()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  if (env.caps === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.caps
  if (env.takeover === undefined) delete process.env.WALNUT_LEADER_TAKEOVER_MS
  else process.env.WALNUT_LEADER_TAKEOVER_MS = env.takeover
}, 60_000)

describe('a single-use ask made while the companion leads the host', () => {
  let ask: Record<string, any>
  let waitToken = ''

  it('is made in the companion\'s own store, under its own id shape, and goes back as a host view', async () => {
    const r = await host.call('approval_request', { what: 'Push the release', detail: DETAIL, single_use: true, why: WHY, cwd: '/home/user/repo', command: 'git push' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    ask = r.result!.approval
    waitToken = r.result!.waitToken
    expect(ownerOfApprovalId(ask.id)).toBe('companion')
    expect(ask).toMatchObject({ status: 'pending', singleUse: true, untilBack: true, what: 'Push the release', requester: { host: HOST, taskId, sessionId: SID } })
    expect(typeof waitToken).toBe('string')
    expect(r.result!.viaLeader).toBe(true)
    // The host view: what the CLI reads, never the task's title, the context or a summary.
    expect(Object.keys(ask.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
    expect(ask.context).toBeUndefined()
    const text = JSON.stringify(r.result)
    expect(text).not.toContain(TASK_TITLE)
    expect(text).not.toContain('"summary"')
    // The record is this box's, in its own file, with the lead it was asked under; the leader's file is not written.
    const file = JSON.parse(await fs.readFile(ledAsksFile(), 'utf8'))
    expect(file.approvals).toHaveLength(1)
    expect(file.approvals[0]).toMatchObject({ id: ask.id, owner: 'companion', led: { host: HOST, epoch: 2 }, requester: { identity: 'verified', taskTitle: TASK_TITLE } })
    await expect(fs.access(path.join(WALNUT_HOME, 'approvals', 'approvals.json'))).rejects.toThrow()
  }, 60_000)

  it('the phone lists it on the companion, with the task\'s title and the asker\'s why', async () => {
    const list = await phoneCall('GET', '/api/v1/approvals')
    expect(list.status, JSON.stringify(list.body)).toBe(200)
    expect(list.body.macAway).toBe(true)
    expect(list.body.approvals).toHaveLength(1)
    expect(list.body.approvals[0]).toMatchObject({
      id: ask.id, digest: ask.digest, owner: 'companion', requester: { taskTitle: TASK_TITLE, identity: 'verified' },
      context: { why: WHY, whyFrom: 'asker', summary: WHY },
    })
    expect(list.body.approvals[0].waitTokenHash).toBeUndefined()
    const one = await phoneCall('GET', `/api/v1/approvals/${ask.id}`)
    expect(one.status).toBe(200)
    expect(one.body.approval.id).toBe(ask.id)
  }, 60_000)

  it('no session, agent or host answers it; a wrong digest is refused; the person\'s tap wins once', async () => {
    const session = await phoneCall('POST', `/api/v1/approvals/${ask.id}/answer`, { decision: 'approve', digest: ask.digest }, { 'x-walnut-caller-sid': SID })
    expect(session.status).toBe(403)
    expect(session.body.code).toBe('human_only')
    // A host has no op that answers: the gateway takes none.
    const viaHost = await host.call('approval_answer', { id: ask.id, decision: 'approve', digest: ask.digest })
    expect(viaHost).toMatchObject({ ok: false, code: 'hub_unreachable' })
    const wrong = await phoneCall('POST', `/api/v1/approvals/${ask.id}/answer`, { decision: 'approve', digest: 'f'.repeat(64), device: { name: 'Test iPhone', kind: 'iphone' } })
    expect(wrong.status).toBe(409)
    expect(wrong.body.code).toBe('changed')
    const yes = await phoneCall('POST', `/api/v1/approvals/${ask.id}/answer`, { decision: 'approve', digest: ask.digest, device: { name: 'Test iPhone', kind: 'iphone' } })
    expect(yes.status, JSON.stringify(yes.body)).toBe(200)
    expect(yes.body.approval).toMatchObject({ status: 'approved', answer: { decision: 'approve', device: { kind: 'iphone' } } })
    const again = await phoneCall('POST', `/api/v1/approvals/${ask.id}/answer`, { decision: 'deny', digest: ask.digest })
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('already_approved')
  }, 60_000)

  it('the host\'s wait reads the yes, and its consume spends it once', async () => {
    const waited = await host.call('approval_wait', { id: ask.id, token: waitToken, wait_ms: 0 })
    expect(waited.ok, JSON.stringify(waited)).toBe(true)
    // A single-use wait only reads; the record passes every check the CLI makes before it spends.
    expect(waited.result!.used).toBe(false)
    expect(waited.result!.approval.status).toBe('approved')
    expect(JSON.stringify(waited.result)).not.toContain(TASK_TITLE)
    expect(singleUseProblem(waited.result!.approval, { id: ask.id, detail: DETAIL, now: Date.now() })).toBeNull()

    const bad = await host.call('approval_consume', { id: ask.id, token: waitToken, digest: 'e'.repeat(64), detail: DETAIL })
    expect(bad.ok).toBe(false)
    expect(bad.api).toMatchObject({ status: 409, code: 'changed' })
    // A consume whose asking process the host did not see inside the session spends nothing.
    const outside = await host.call('approval_consume', { id: ask.id, token: waitToken, digest: ask.digest, detail: DETAIL }, { proof: { v: 1, verified: false, pid: 77 } })
    expect(outside.api).toMatchObject({ status: 403, code: 'unverified_session' })

    const spent = await host.call('approval_consume', { id: ask.id, token: waitToken, digest: ask.digest, detail: DETAIL })
    expect(spent.ok, JSON.stringify(spent)).toBe(true)
    expect(spent.result!.used).toBe(true)
    expect(JSON.stringify(spent.result)).not.toContain(TASK_TITLE)
    const twice = await host.call('approval_consume', { id: ask.id, token: waitToken, digest: ask.digest, detail: DETAIL })
    expect(twice.ok).toBe(false)
    expect(twice.api).toMatchObject({ status: 409, code: 'approval_used' })
    const file = JSON.parse(await fs.readFile(ledAsksFile(), 'utf8'))
    expect(typeof file.approvals[0].consumedAt).toBe('string')
  }, 90_000)
})

describe('what the companion does not take', () => {
  it('a frame at an older epoch is refused before anything runs', async () => {
    const r = await host.call('approval_request', { what: 'Old epoch', detail: DETAIL, single_use: true }, { epoch: 1 })
    expect(r).toMatchObject({ ok: false, code: 'hub_unreachable' })
    expect(r.message).toContain('does not lead this host')
  }, 60_000)

  it('a single-use ask over a link without caller-proof-v1, or with a proof not verified, gets needsPrimary', async () => {
    // The link never said it drops a caller's own proof: whatever the frame carries is not the host's word.
    const noCap = await plain.call('approval_request', { what: 'No capability', detail: DETAIL, single_use: true })
    expect(noCap).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords('approval_request') })
    const outside = await host.call('approval_request', { what: 'Outside the session', detail: DETAIL, single_use: true }, { proof: { v: 1, verified: false, pid: 77 } })
    expect(outside).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords('approval_request') })
    const none = await host.call('approval_request', { what: 'No proof', detail: DETAIL, single_use: true }, { noProof: true })
    expect(none).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords('approval_request') })
  }, 60_000)

  it('a session its copy does not hold, and a call from no session', async () => {
    const unknown = await host.call('approval_request', { what: 'Unknown session', detail: DETAIL, single_use: true }, { sid: UNKNOWN_SID })
    expect(unknown).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords('approval_request') })
    // A session the copy places on another host is never named by this host.
    const other = await host.call('approval_request', { what: 'Another host\'s session', detail: DETAIL, single_use: true }, { sid: PLAIN_SID })
    expect(other).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords('approval_request') })
    const external = await host.call('approval_request', { what: 'A bare script' }, { sid: 'external' })
    expect(external).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords('approval_request') })
  }, 60_000)

  it('an id of the Mac\'s: never served or decided here', async () => {
    const macId = 'apr-AAAAAAAAAAAA'
    for (const op of ['approval_wait', 'approval_consume', 'approval_cancel']) {
      const r = await host.call(op, { id: macId, token: 't'.repeat(32), digest: 'a'.repeat(64), detail: DETAIL })
      expect(r, op).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords(op) })
    }
    const read = await phoneCall('GET', `/api/v1/approvals/${macId}`)
    expect(read.status).toBe(503)
    expect(read.body.code).toBe('leader_only')
    const answer = await phoneCall('POST', `/api/v1/approvals/${macId}/answer`, { decision: 'approve' })
    expect(answer.status).toBe(503)
    expect(answer.body.code).toBe('leader_only')
  }, 60_000)

  it('nobody but the gateway\'s own relay asks here: the phone, a script and a forged host header are refused as before', async () => {
    const fromPhone = await phoneCall('POST', '/api/v1/approvals', { what: 'Asked by a device' })
    expect(fromPhone.status).toBe(503)
    expect(fromPhone.body.code).toBe('leader_only')
    const forged = await phoneCall('POST', '/api/v1/approvals', { what: 'A forged relay', detail: DETAIL, single_use: true }, {
      'x-walnut-origin': `host:${HOST}`, 'x-walnut-caller-sid': SID, 'x-walnut-caller-proof': 'a'.repeat(48),
    })
    expect(forged.status).toBe(503)
    expect(forged.body.code).toBe('leader_only')
  }, 60_000)

  it('a Mac that does not drain the hand-back\'s journal kind: nothing is taken', async () => {
    await macDrains(['task-fields', 'note'])
    try {
      const r = await host.call('approval_request', { what: 'The Mac could not take it back', detail: DETAIL, single_use: true })
      expect(r).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords('approval_request') })
    } finally {
      await macDrains([LED_ASK_JOURNAL_KIND])
    }
  }, 60_000)
})

describe('a plain ask, and an ask whoever leads by then', () => {
  it('a plain ask needs no proof; its wait uses the answer once; a second single-use ask waits its turn', async () => {
    const r = await plain.call('approval_request', { what: 'Send the weekly note', why: WHY })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const a = r.result!.approval
    expect(ownerOfApprovalId(a.id)).toBe('companion')
    const yes = await phoneCall('POST', `/api/v1/approvals/${a.id}/answer`, { decision: 'approve', digest: a.digest })
    expect(yes.status).toBe(200)
    const waited = await plain.call('approval_wait', { id: a.id, token: r.result!.waitToken, wait_ms: 0, reader: 'reader-0001' })
    expect(waited.result).toMatchObject({ used: true, approval: { status: 'approved' } })
  }, 60_000)

  it('one single-use ask at a time: the second takes nothing here, so its host keeps the step', async () => {
    const first = await host.call('approval_request', { what: 'Deploy the site', detail: DETAIL, single_use: true })
    expect(first.ok, JSON.stringify(first)).toBe(true)
    // Another task's single-use ask while that one is on his list: the fence's "one at a time" refuses it.
    const fileBefore = JSON.parse(await fs.readFile(ledAsksFile(), 'utf8')).approvals.length
    const second = await host.call('approval_request', { what: 'Publish the docs', detail: DETAIL, single_use: true }, { sid: OTHER_SID, taskId: otherTaskId })
    expect(second).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords('approval_request') })
    expect(JSON.parse(await fs.readFile(ledAsksFile(), 'utf8')).approvals.length).toBe(fileBefore)
    // Nothing is held on this box for later: no sweep here could release it.
    await expect(fs.access(path.join(WALNUT_HOME, 'approvals', 'held.json'))).rejects.toThrow()
    const withdrawn = await host.call('approval_cancel', { id: first.result!.approval.id, token: first.result!.waitToken, reason: 'the test is done with it' })
    expect(withdrawn.result!.approval.status).toBe('canceled')
  }, 60_000)

  it('a step he denied, asked again: the answer is his no, final, never "nothing taken" (the host keeps no note of it for the Mac)', async () => {
    const what = 'Push the release branch again'
    // The single-use ask above ended withdrawn: he does something on this box before the next one
    // (a device's first request is written at once, device-auth.ts).
    const tablet = (await createDevice('led-asks-tablet')).token
    expect((await phoneCall('GET', '/api/v1/approvals', undefined, { authorization: `Bearer ${tablet}` })).status).toBe(200)
    const first = await host.call('approval_request', { what, detail: DETAIL, single_use: true, why: WHY })
    expect(first.ok, JSON.stringify(first)).toBe(true)
    const a = first.result!.approval
    const no = await phoneCall('POST', `/api/v1/approvals/${a.id}/answer`, { decision: 'deny', digest: a.digest, device: { name: 'Test iPhone', kind: 'iphone' } })
    expect(no.status, JSON.stringify(no.body)).toBe(200)
    expect(no.body.approval.status).toBe('denied')
    const before = JSON.parse(await fs.readFile(ledAsksFile(), 'utf8')).approvals.length
    // The same session asks for the same step again, right after his "no": as on the Mac, a final refusal.
    const again = await host.call('approval_request', { what, detail: DETAIL, single_use: true, why: WHY })
    expect(again.ok).toBe(false)
    expect(again.api, JSON.stringify(again)).toMatchObject({ status: 409, code: 'unanswered_retry' })
    expect(again.code).not.toBe('hub_unreachable')
    expect(again.message).not.toBe(needsPrimaryWords('approval_request'))
    expect(again.message).toContain('denied this same step')
    expect(JSON.parse(await fs.readFile(ledAsksFile(), 'utf8')).approvals.length).toBe(before)
  }, 90_000)

  it('the Mac takes the host back: an ask this box made is still waited on and withdrawn here, a new one is not taken', async () => {
    const r = await host.call('approval_request', { what: 'Rotate the staging key', why: WHY })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const a = r.result!.approval
    // The host's book says the primary claimed it at a higher epoch: the companion's next round gives the lead back.
    host.book.epoch = 3
    host.book.holder = 'primary'
    const leader = (await getBackupLeader())!
    await leader.tick()
    expect(leader.leadFor(HOST)).toBeNull()
    const fresh = await host.call('approval_request', { what: 'After the Mac came back' }, { epoch: 2 })
    expect(fresh).toMatchObject({ ok: false, code: 'hub_unreachable' })
    expect(fresh.message).toContain('does not lead this host')
    // A wait sent at the old epoch is answered by the one store that holds the ask.
    const waited = await host.call('approval_wait', { id: a.id, token: r.result!.waitToken, wait_ms: 0 }, { epoch: 2 })
    expect(waited.ok, JSON.stringify(waited)).toBe(true)
    expect(waited.result!.approval.status).toBe('pending')
    const gone = await host.call('approval_cancel', { id: a.id, token: r.result!.waitToken }, { epoch: 2 })
    expect(gone.result!.approval.status).toBe('canceled')
  }, 60_000)
})

describe('the experiment off: every answer as before', () => {
  it('the gateway answers needsPrimary and every route 503 leader_only, for both id shapes', async () => {
    const before = JSON.parse(await fs.readFile(ledAsksFile(), 'utf8'))
    const kept = before.approvals.find((a: any) => a.owner === 'companion').id as string
    await setExperiment(false)
    try {
      for (const op of ['approval_request', 'approval_wait', 'approval_consume', 'approval_cancel']) {
        const r = await plain.call(op, { id: kept, what: 'With the switch off', token: 't'.repeat(32), digest: 'a'.repeat(64), detail: DETAIL })
        expect(r, op).toMatchObject({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords(op) })
      }
      const refused = { error: 'Approvals are kept on the Mac, which does not answer right now.', code: 'leader_only' }
      for (const [method, p, body] of [
        ['GET', '/api/v1/approvals', undefined], ['POST', '/api/v1/approvals', { what: 'x' }],
        ['GET', `/api/v1/approvals/${kept}`, undefined], ['POST', `/api/v1/approvals/${kept}/wait`, { token: 'x' }],
        ['POST', `/api/v1/approvals/${kept}/consume`, {}], ['POST', `/api/v1/approvals/${kept}/cancel`, {}],
        ['POST', `/api/v1/approvals/${kept}/answer`, { decision: 'approve' }], ['GET', '/api/v1/approvals/apr-AAAAAAAAAAAA', undefined],
      ] as const) {
        const r = await phoneCall(method, p, body)
        expect(r.status, `${method} ${p}`).toBe(503)
        expect(r.body, `${method} ${p}`).toEqual(refused)
      }
      expect(JSON.parse(await fs.readFile(ledAsksFile(), 'utf8'))).toEqual(before)
    } finally {
      await setExperiment(true)
    }
  }, 90_000)
})

describe('the hand-back, at the real server\'s doors', () => {
  let mac = ''
  let ask: Record<string, any>
  let waitToken = ''
  /** The Mac's call at one of the companion's doors, with its own machine credential unless another token is named. */
  async function door(pathname: string, body: unknown, token: string | null = mac) {
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
  }
  const drain = () => door('/bridge/journal', { cmd: 'offline.drain', params: { kinds: [LED_ASK_JOURNAL_KIND] } })
  const ack = (seqs: number[]) => door('/bridge/journal', { cmd: 'offline.ack', params: { seqs, now: Date.now() } })

  it('every change of a led ask is in the journal for the Mac, one record each, and leaves it once the Mac took it', async () => {
    mac = (await createDevice('bridge-local', { kind: 'machine' })).token
    // What the cases above wrote is the Mac's too; take it first.
    for (let i = 0; i < 20; i++) {
      const out = await drain()
      expect(out.status, JSON.stringify(out.body)).toBe(200)
      if (!out.body.records.length) break
      expect(out.body.records.every((r: any) => r.kind === LED_ASK_JOURNAL_KIND)).toBe(true)
      await ack(out.body.records.map((r: any) => r.seq))
    }
    // No timer tells a session by itself below: the last case calls the telling it is about.
    _resetLedStateForTesting(3_600_000)
    const r = await plain.call('approval_request', { what: 'Send the monthly note' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    ask = r.result!.approval
    waitToken = r.result!.waitToken
    const yes = await phoneCall('POST', `/api/v1/approvals/${ask.id}/answer`, { decision: 'approve', digest: ask.digest, device: { name: 'Test iPhone', kind: 'iphone' } })
    expect(yes.status, JSON.stringify(yes.body)).toBe(200)
    const out = await drain()
    const records = (out.body.records as Array<Record<string, any>>).filter((x) => x.askId === ask.id)
    expect(records.map((x) => [x.kind, x.askId, x.view.status, x.ended])).toEqual([
      [LED_ASK_JOURNAL_KIND, ask.id, 'pending', false], [LED_ASK_JOURNAL_KIND, ask.id, 'approved', true],
    ])
    expect(records[1]!.stateRev).toBeGreaterThan(records[0]!.stateRev)
    // The whole view the person reads, the lead it was asked under, and no secret of the asker's.
    expect(records[1]).toMatchObject({ led: { host: PLAIN_HOST, epoch: 2 }, view: { id: ask.id, owner: 'companion', requester: { host: PLAIN_HOST, sessionId: PLAIN_SID }, answer: { decision: 'approve' } } })
    expect(JSON.stringify(records)).not.toMatch(/waitTokenHash|moreWaitTokenHashes|consumedBy/)
    expect(JSON.stringify(records)).not.toContain(waitToken)
    expect((await ack(out.body.records.map((x: any) => x.seq))).body.ok).toBe(true)
    expect((await drain()).body.records.filter((x: any) => x.askId === ask.id)).toEqual([])
  }, 90_000)

  it('the approvals door takes the Mac\'s machine credential alone, and answers from the store that keeps the ask', async () => {
    for (const [who, token, status] of [['nobody', null, 401], ['a paired phone', phone, 403]] as const) {
      const res = await door('/bridge/approvals', { op: 'get', id: ask.id }, token)
      expect(res.status, who).toBe(status)
    }
    const got = await door('/bridge/approvals', { op: 'get', id: ask.id })
    expect(got.status, JSON.stringify(got.body)).toBe(200)
    expect(got.body.approval).toMatchObject({ id: ask.id, status: 'approved', owner: 'companion' })
    // An id the Mac made is not this box's: refused before its store is read.
    expect((await door('/bridge/approvals', { op: 'get', id: 'apr-AAAAAAAAAAAA' })).body).toMatchObject({ code: 'bad_request', notRun: true })
  }, 60_000)

  it('the asking session is told the answer nothing read through the host the companion still leads, once', async () => {
    const notes = () => plain.delivered.filter((d) => d.delivery?.messageId === toldMessageId(ask.id))
    expect(await tellLedAsker(ask.id)).toBe('told')
    expect(notes()).toHaveLength(1)
    expect(notes()[0]).toMatchObject({ cmd: 'leader.deliver', walnutId: WALNUT, epoch: 2, delivery: { kind: 'text', toSid: PLAIN_SID } })
    expect(notes()[0]!.delivery.text).toContain('Approved')
    expect(notes()[0]!.delivery.text).toContain(ask.id)
    expect(await tellLedAsker(ask.id)).toBe('read')
    // The Mac asks for the telling later: it was given, so the Mac sends nothing.
    expect((await door('/bridge/approvals', { op: 'tell', id: ask.id })).body).toEqual({ first: false })
    expect(notes()).toHaveLength(1)
    // And the Mac hears of the telling in the ask's next state.
    const told = ((await drain()).body.records as Array<Record<string, any>>).filter((x) => x.askId === ask.id)
    expect(told.at(-1)!.view.askerToldAt).toBeTruthy()
    await ack(told.map((x) => x.seq))
    // The command comes back for its answer through the Mac: the wait is the store's own.
    const read = await door('/bridge/approvals', { op: 'wait', id: ask.id, token: waitToken, wait_ms: 0 })
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect(read.body).toMatchObject({ approval: { id: ask.id, status: 'approved' } })
    expect(Object.keys(read.body.approval.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
  }, 60_000)
})
