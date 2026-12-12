/**
 * Led asks end to end, for a task kept local on the Mac whose session the companion's copy of the
 * sessions does not hold (its host started it while the Mac was away): the ask is made on the
 * companion on its host's word, the phone lists and answers it, the host's wait and consume go
 * through, and nothing of the kept task goes back to its host
 * (src/core/leader/led-asks-gateway.ts, src/web/routes/approvals-led.ts ledAsker,
 * src/core/approvals/led-asks.ts hostViewOf).
 *
 * Real: the cloud-mode server with the `lead-approvals` capability, its backup leader, the bridge
 * door, the op registry, the approvals routes and the store's file. Stand-ins
 * (tests/helpers/led-asks-host.ts): the host's Walnut server (a bridge socket) and the phone
 * (HTTP with a paired device's token). No session runs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('led-asks-host-word', { CLOUD_MODE: true }))

const env = vi.hoisted(() => {
  const before = { caps: process.env.WALNUT_CAPABILITIES, takeover: process.env.WALNUT_LEADER_TAKEOVER_MS }
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  process.env.WALNUT_LEADER_TAKEOVER_MS = '500'
  return before
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createDevice } from '../../src/core/device-auth.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { addTask } from '../../src/core/task-manager.js'
import { closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { LEADER_OPS } from '../../src/core/leader/backup-gateway.js'
import { LED_ASK_JOURNAL_KIND, ledAsksFile } from '../../src/core/approvals/led-asks.js'
import { ownerOfApprovalId } from '../../src/core/approvals/approval-owner.js'
import { CALLER_PROOF_CAPABILITY } from '../../src/providers/gateway-core.js'
import { singleUseProblem } from '../../src/core/approvals/cli-core.js'
import { deviceCall, fakeLedHost, macDrains, type FakeLedHost } from '../helpers/led-asks-host.js'

const WALNUT = 'walnut-led-host-word'
const HOST = 'build-box'
const OTHER_HOST = 'plain-box'
/** Started on the host while the Mac was away: in no copy of the sessions on the companion. */
const NEW_SID = '22222222-3333-4444-8555-666666666601'
const NEW_SID_2 = '22222222-3333-4444-8555-666666666602'
/** Sessions the companion's copy holds: one on the asking host under another task, one on another host. */
const KNOWN_SID = '22222222-3333-4444-8555-666666666603'
const OTHER_HOST_SID = '22222222-3333-4444-8555-666666666604'
const KEPT_TITLE = 'Appraise the marina lease'
const OPEN_TITLE = 'Tidy the acme docs'
const DETAIL = 'git push origin main (2 commits)'
const WHY = 'The lease summary is ready to publish.'

let server: Server
let port = 0
let phone = ''
let keptTaskId = ''
let openTaskId = ''
const sockets = new Set<WebSocket>()
let host: FakeLedHost
let other: FakeLedHost

const phoneCall = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => deviceCall(port, phone, method, p, body, headers)
const needsPrimaryWords = (op: string) => `"${op}" needs the Walnut server, which is away. The cloud companion leads meanwhile and answers: messages to sessions on other hosts, ${LEADER_OPS.join(', ')}.`
const NOT_TAKEN = (op = 'approval_request') => ({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords(op) })
const asks = async () => (JSON.parse(await fs.readFile(ledAsksFile(), 'utf8').catch(() => '{"approvals":[]}')) as { approvals: Array<Record<string, any>> }).approvals

/** Nothing of the kept task but its id and the asker's own words is in what a host got back. */
function expectHostViewOnly(result: Record<string, any> | undefined): void {
  const text = JSON.stringify(result)
  expect(text).not.toContain(KEPT_TITLE)
  for (const field of ['taskTitle', 'context', 'summary', 'hostWord', 'identity', 'cwd', 'owner', 'led']) expect(text, field).not.toContain(`"${field}"`)
  expect(Object.keys(result!.approval.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.join(WALNUT_HOME, 'sessions'), { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  phone = (await createDevice('led-host-word-phone')).token
  // Kept local: the companion's copy holds it (it is the person's own server), no host's does.
  const kept = (await addTask({ title: KEPT_TITLE, project: 'Acme', source: 'local' })).task
  expect(kept.sync_hold?.state).toBe('chosen')
  keptTaskId = kept.id
  openTaskId = (await addTask({ title: OPEN_TITLE, project: 'Acme' })).task.id
  const row = (id: string, h: string) => ({
    id, host: h, task_id: openTaskId, task_title: OPEN_TITLE, process_status: 'running',
    started_at: new Date().toISOString(), last_active_at: new Date().toISOString(), message_count: 3, cwd: '/home/user/repo',
  })
  await fs.writeFile(path.join(WALNUT_HOME, 'sessions', 'projection.json'), JSON.stringify({
    version: 1, exportedAt: new Date().toISOString(), sessions: [row(KNOWN_SID, HOST), row(OTHER_HOST_SID, OTHER_HOST)],
  }))
  await updateConfig({ experimental: { companion_owns_asks: true } })
  await macDrains([LED_ASK_JOURNAL_KIND])
  // The host names the kept task's session by id alone: it holds no title of a task kept from it.
  const world = { port, walnutId: WALNUT, sockets, callerOf: () => ({ sid: NEW_SID, taskId: keptTaskId, title: '' }) }
  host = await fakeLedHost(world, HOST, ['send-dedupe-v1', CALLER_PROOF_CAPABILITY])
  other = await fakeLedHost(world, OTHER_HOST, ['send-dedupe-v1', CALLER_PROOF_CAPABILITY])
  const leader = (await getBackupLeader())!
  await vi.waitFor(async () => {
    await leader.tick()
    expect(leader.leadFor(HOST)).toEqual({ walnutId: WALNUT, epoch: 2 })
    expect(leader.leadFor(OTHER_HOST)).toEqual({ walnutId: WALNUT, epoch: 2 })
  }, { timeout: 60_000, interval: 200 })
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

describe('what the host\'s word does not reach', () => {
  it('a session the copy holds on another host, or under another task than the frame names, is refused; so is a word with no proof or no task', async () => {
    const single = { what: 'Publish the lease summary', detail: DETAIL, single_use: true }
    // The copy places this session on another host: this host never names it, even with a verified proof.
    expect(await host.call('approval_request', single, { sid: OTHER_HOST_SID })).toMatchObject(NOT_TAKEN())
    // The copy holds this session under another task than the one the frame names.
    expect(await host.call('approval_request', single, { sid: KNOWN_SID, taskId: keptTaskId })).toMatchObject(NOT_TAKEN())
    // A session the copy lacks, whose host did not see the asking process inside it, or names no task for it.
    expect(await host.call('approval_request', single, { proof: { v: 1, verified: false, pid: 77 } })).toMatchObject(NOT_TAKEN())
    expect(await host.call('approval_request', { what: 'A plain ask, not seen inside the session' }, { noProof: true })).toMatchObject(NOT_TAKEN())
    expect(await host.call('approval_request', single, { taskId: null })).toMatchObject(NOT_TAKEN())
    expect(await asks()).toEqual([])
  }, 90_000)
})

describe('a kept-local task\'s session the copy lacks asks while the companion leads its host', () => {
  let ask: Record<string, any>
  let waitToken = ''

  it('the ask is made on the companion on the host\'s word, marked so in its record, and goes back as a host view', async () => {
    const r = await host.call('approval_request', {
      what: 'Publish the lease summary', detail: DETAIL, single_use: true, why: WHY,
      // The folder is named after the kept task: on the host this alone made the call "about a kept task".
      cwd: `/home/user/work/${keptTaskId}/repo`, command: 'git push',
    })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    ask = r.result!.approval
    waitToken = r.result!.waitToken
    expect(ownerOfApprovalId(ask.id)).toBe('companion')
    expect(ask).toMatchObject({ status: 'pending', singleUse: true, untilBack: true, requester: { host: HOST, taskId: keptTaskId, sessionId: NEW_SID } })
    expectHostViewOnly(r.result)
    // The single-use envelope in the detail repeats what the asker itself sent (its why), and names the asker: nothing of this box's copy.
    const envelope = JSON.parse(ask.detail) as Record<string, unknown>
    expect(envelope).toMatchObject({ version: 'walnut-single-use-v1', sessionId: NEW_SID, taskId: keptTaskId, host: HOST, context: DETAIL, why: WHY, context_summary: `Why (given): ${WHY}` })
    expect(Object.keys(envelope).sort()).toEqual(['context', 'context_summary', 'host', 'nonce', 'sessionId', 'taskId', 'version', 'why'])
    const file = await asks()
    expect(file).toHaveLength(1)
    // The title is the companion's own copy of the task; the session and the task are the host's word.
    expect(file[0]).toMatchObject({
      id: ask.id, owner: 'companion', led: { host: HOST, epoch: 2 },
      requester: { host: HOST, sessionId: NEW_SID, taskId: keptTaskId, taskTitle: KEPT_TITLE, hostWord: true, identity: 'verified' },
    })
  }, 60_000)

  it('the phone lists it with the title and the mark, and a person\'s tap approves it', async () => {
    const list = await phoneCall('GET', '/api/v1/approvals')
    expect(list.status, JSON.stringify(list.body)).toBe(200)
    expect(list.body.approvals).toHaveLength(1)
    expect(list.body.approvals[0]).toMatchObject({
      id: ask.id, digest: ask.digest, owner: 'companion',
      requester: { taskTitle: KEPT_TITLE, hostWord: true, identity: 'verified', sessionId: NEW_SID, taskId: keptTaskId },
      context: { why: WHY, summary: WHY },
    })
    const one = await phoneCall('GET', `/api/v1/approvals/${ask.id}`)
    expect(one.body.approval.requester).toMatchObject({ taskTitle: KEPT_TITLE, hostWord: true })
    // A caller on a host reads one led ask, and the list, as the host view: nothing of the kept task.
    const asHost = { 'x-walnut-origin': `host:${HOST}` }
    const hostOne = await phoneCall('GET', `/api/v1/approvals/${ask.id}`, undefined, asHost)
    expect(hostOne.status, JSON.stringify(hostOne.body)).toBe(200)
    expectHostViewOnly(hostOne.body)
    const hostList = await phoneCall('GET', '/api/v1/approvals', undefined, asHost)
    expect(hostList.body.approvals).toHaveLength(1)
    expectHostViewOnly({ approval: hostList.body.approvals[0] })
    const yes = await phoneCall('POST', `/api/v1/approvals/${ask.id}/answer`, { decision: 'approve', digest: ask.digest, device: { name: 'Test iPhone', kind: 'iphone' } })
    expect(yes.status, JSON.stringify(yes.body)).toBe(200)
    expect(yes.body.approval.status).toBe('approved')
  }, 60_000)

  it('the host\'s wait reads the yes; only the asking session, seen inside it, spends it; every answer is the host view', async () => {
    const waited = await host.call('approval_wait', { id: ask.id, token: waitToken, wait_ms: 0 })
    expect(waited.ok, JSON.stringify(waited)).toBe(true)
    expect(waited.result).toMatchObject({ used: false, approval: { status: 'approved' } })
    expectHostViewOnly(waited.result)
    expect(singleUseProblem(waited.result!.approval, { id: ask.id, detail: DETAIL, now: Date.now() })).toBeNull()

    const spend = { id: ask.id, token: waitToken, digest: ask.digest, detail: DETAIL }
    // Another session the copy lacks, named by the same host under the same task: not the asker.
    const stranger = await host.call('approval_consume', spend, { sid: NEW_SID_2 })
    expect(stranger.api, JSON.stringify(stranger)).toMatchObject({ status: 403, code: 'wrong_asker' })
    // The asking session under another task than it asked under.
    const otherTask = await host.call('approval_consume', spend, { taskId: openTaskId })
    expect(otherTask.api, JSON.stringify(otherTask)).toMatchObject({ status: 403, code: 'wrong_asker' })
    // Its host did not see the asking process inside the session: the word names nobody.
    const unseen = await host.call('approval_consume', spend, { proof: { v: 1, verified: false, pid: 77 } })
    expect(unseen.api, JSON.stringify(unseen)).toMatchObject({ status: 403, code: 'unverified_session' })
    // The same session named from another host's link.
    const elsewhere = await other.call('approval_consume', spend)
    expect(elsewhere.api, JSON.stringify(elsewhere)).toMatchObject({ status: 403, code: 'wrong_asker' })
    expect((await asks())[0]!.consumedAt).toBeUndefined()

    const spent = await host.call('approval_consume', spend)
    expect(spent.ok, JSON.stringify(spent)).toBe(true)
    expect(spent.result!.used).toBe(true)
    expectHostViewOnly(spent.result)
    const twice = await host.call('approval_consume', spend)
    expect(twice.api).toMatchObject({ status: 409, code: 'approval_used' })
    expect(typeof (await asks())[0]!.consumedAt).toBe('string')
  }, 120_000)

  it('a plain ask of the same session is withdrawn by its token; the withdrawal is the host view too', async () => {
    const r = await host.call('approval_request', { what: 'Send the lease note', why: WHY })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expectHostViewOnly(r.result)
    expect((await asks()).find((a) => a.id === r.result!.approval.id)!.requester).toMatchObject({ hostWord: true, taskTitle: KEPT_TITLE })
    const gone = await host.call('approval_cancel', { id: r.result!.approval.id, token: r.result!.waitToken, reason: 'the test is done with it' })
    expect(gone.result!.approval.status).toBe('canceled')
    expectHostViewOnly(gone.result)
  }, 60_000)
})

const single = (what: string) => ({ what, detail: DETAIL, single_use: true })
/** The open task's session the copy holds on the other host; on this host; and one this host alone names under that task. */
const plain = () => ({ sid: OTHER_HOST_SID, taskId: openTaskId })
const known = () => ({ sid: KNOWN_SID, taskId: openTaskId })
const word = () => ({ sid: NEW_SID_2, taskId: openTaskId })
const rec = async (id: string) => (await asks()).find((a) => a.id === id)!

describe('a host\'s word speaks for its own session only, never for the task (same-asker.ts)', () => {
  const VERIFIED = { v: 1, verified: true, pid: 4242, process: 'zsh', ranBy: 'walnut approve' }
  const NOT_ASKER = { status: 403, code: 'not_asker' }
  let approved: { id: string; digest: string; token: string }

  it('replace: a session this host alone names under another host\'s task does not replace that task\'s single-use ask; its own session still does', async () => {
    const theirs = await other.call('approval_request', single('Deploy the acme docs'), plain())
    expect(theirs.ok, JSON.stringify(theirs)).toBe(true)
    const id = theirs.result!.approval.id as string
    const before = (await asks()).length
    // The other host's ask is on his devices: this one waits behind it like any other task's, and learns nothing of it.
    const taken = await host.call('approval_request', single('Rotate the marina key'), word())
    expect(taken, JSON.stringify(taken)).toMatchObject(NOT_TAKEN())
    expect(JSON.stringify(taken)).not.toContain(id)
    expect(await asks()).toHaveLength(before)
    const still = await rec(id)
    expect(still).toMatchObject({ status: 'pending', requester: { host: OTHER_HOST, sessionId: OTHER_HOST_SID } })
    expect(still.supersededBy).toBeUndefined()
    expect(still.canceledReason).toBeUndefined()
    // The asking session's own newer ask replaces it, as ever.
    const newer = await other.call('approval_request', single('Deploy the acme docs, rebased'), plain())
    expect(newer.ok, JSON.stringify(newer)).toBe(true)
    approved = { id: newer.result!.approval.id, digest: newer.result!.approval.digest, token: newer.result!.waitToken }
    expect(await rec(id)).toMatchObject({ status: 'canceled', supersededBy: approved.id, canceledReason: `Replaced by a newer ask of its task (${approved.id})` })
  }, 90_000)

  it('consume: a session a host alone names does not spend another session\'s yes, with its token and digest in hand; the asking session does', async () => {
    const yes = await phoneCall('POST', `/api/v1/approvals/${approved.id}/answer`, { decision: 'approve', digest: approved.digest, device: { name: 'Test iPhone', kind: 'iphone' } })
    expect(yes.status, JSON.stringify(yes.body)).toBe(200)
    const spend = { id: approved.id, token: approved.token, digest: approved.digest, detail: DETAIL }
    for (const by of [await host.call('approval_consume', spend, word()), await other.call('approval_consume', spend, word())]) {
      expect(by.api, JSON.stringify(by)).toMatchObject({ status: 403, code: 'wrong_asker' })
    }
    expect((await rec(approved.id)).consumedAt).toBeUndefined()
    const spent = await other.call('approval_consume', spend, plain())
    expect(spent.ok, JSON.stringify(spent)).toBe(true)
    expect(spent.result!.used).toBe(true)
  }, 90_000)

  it('replace, the other way: the single-use ask of a session a host alone named is replaced by no other session of that task, on that host or another; by its own, yes', async () => {
    const mine = await host.call('approval_request', single('Rotate the marina key'), word())
    expect(mine.ok, JSON.stringify(mine)).toBe(true)
    const id = mine.result!.approval.id as string
    expect((await rec(id)).requester).toMatchObject({ host: HOST, sessionId: NEW_SID_2, taskId: openTaskId, hostWord: true, taskTitle: OPEN_TITLE })
    const before = (await asks()).length
    // A session the copy holds on this host under that task; one on the other host; another session this host names under it.
    expect(await host.call('approval_request', single('Tidy the docs index'), known())).toMatchObject(NOT_TAKEN())
    expect(await other.call('approval_request', single('Deploy the acme docs once more'), plain())).toMatchObject(NOT_TAKEN())
    expect(await host.call('approval_request', single('Rotate the marina key'), { taskId: openTaskId })).toMatchObject(NOT_TAKEN())
    expect(await asks()).toHaveLength(before)
    expect(await rec(id)).toMatchObject({ status: 'pending' })
    expect((await rec(id)).supersededBy).toBeUndefined()
    const newer = await host.call('approval_request', single('Rotate the marina key, second try'), word())
    expect(newer.ok, JSON.stringify(newer)).toBe(true)
    expect(await rec(id)).toMatchObject({ status: 'canceled', supersededBy: newer.result!.approval.id })
  }, 120_000)

  it('withdraw with no token: a session this host alone names under another host\'s task does not end that task\'s ask; its own session still does', async () => {
    const theirs = await other.call('approval_request', { what: 'Send the acme note' }, plain())
    expect(theirs.ok, JSON.stringify(theirs)).toBe(true)
    const id = theirs.result!.approval.id as string
    // As a host's Walnut server sends a cancel (no proof on it): its word names nobody.
    const bare = await host.call('approval_cancel', { id, reason: 'no proof' }, word())
    expect(bare.api, JSON.stringify(bare)).toMatchObject(NOT_ASKER)
    // A host that puts a proof on the cancel names a session under the ask's task: still not its asker.
    const named = await host.call('approval_cancel', { id, reason: 'named by its host alone' }, { ...word(), proof: VERIFIED })
    expect(named.api, JSON.stringify(named)).toMatchObject(NOT_ASKER)
    expect(named.message).toContain('another session asked it')
    expect(await rec(id)).toMatchObject({ status: 'pending' })
    const own = await other.call('approval_cancel', { id, reason: 'went another way' }, { ...plain(), proof: VERIFIED })
    expect(own.ok, JSON.stringify(own)).toBe(true)
    expect(own.result!.approval.status).toBe('canceled')
    expect(await rec(id)).toMatchObject({ status: 'canceled', canceledReason: 'went another way' })
  }, 90_000)

  it('withdraw, the other way: the ask of a session a host alone named is withdrawn by no other session of that task, on that host or another; by its own, yes', async () => {
    const mine = await host.call('approval_request', { what: 'Send the marina note' }, word())
    expect(mine.ok, JSON.stringify(mine)).toBe(true)
    const id = mine.result!.approval.id as string
    expect((await rec(id)).requester).toMatchObject({ sessionId: NEW_SID_2, taskId: openTaskId, hostWord: true })
    for (const by of [
      await host.call('approval_cancel', { id, reason: 'the copy-known session of the task on this host' }, { ...known(), proof: VERIFIED }),
      await other.call('approval_cancel', { id, reason: 'the copy-known session of the task on the other host' }, { ...plain(), proof: VERIFIED }),
      await host.call('approval_cancel', { id, reason: 'another session this host names under the task' }, { taskId: openTaskId, proof: VERIFIED }),
    ]) {
      expect(by.api, JSON.stringify(by)).toMatchObject(NOT_ASKER)
      expect(by.message).toContain('another session asked it')
    }
    expect(await rec(id)).toMatchObject({ status: 'pending' })
    const own = await host.call('approval_cancel', { id, reason: 'went another way' }, { ...word(), proof: VERIFIED })
    expect(own.ok, JSON.stringify(own)).toBe(true)
    expect(await rec(id)).toMatchObject({ status: 'canceled', canceledReason: 'went another way' })
  }, 90_000)
})

describe('a step the person denied is the task\'s memory, whichever session asked it and whichever asks next (same-asker.ts)', () => {
  const STEP = 'Publish the acme docs'
  /** Final: the step is not taken, not kept by the host for the Mac, and the person is not asked again. */
  const DENIED = { status: 409, code: 'unanswered_retry' }
  let deniedId = ''
  let made = 0

  it('a session this host alone names asks a step, and the person says no on the phone', async () => {
    const asked = await host.call('approval_request', single(STEP), word())
    expect(asked.ok, JSON.stringify(asked)).toBe(true)
    deniedId = asked.result!.approval.id
    expect((await rec(deniedId)).requester).toMatchObject({ host: HOST, sessionId: NEW_SID_2, taskId: openTaskId, hostWord: true })
    const no = await phoneCall('POST', `/api/v1/approvals/${deniedId}/answer`, { decision: 'deny', digest: asked.result!.approval.digest, device: { name: 'Test iPhone', kind: 'iphone' } })
    expect(no.status, JSON.stringify(no.body)).toBe(200)
    expect(no.body.approval.status).toBe('denied')
    made = (await asks()).length
  }, 60_000)

  it('then a session of the task the copy knows asks the same step, on another host and on this one: refused for good, never "nothing taken"', async () => {
    for (const again of [await other.call('approval_request', single(STEP), plain()), await host.call('approval_request', single(STEP), known())]) {
      expect(again.ok, JSON.stringify(again)).toBe(false)
      expect(again.api, JSON.stringify(again)).toMatchObject(DENIED)
      expect(again.code).not.toBe('hub_unreachable')
      expect(again.message).toContain('The user denied this same step and has done nothing in Walnut since.')
      expect(again.message).toContain('Walnut does not hold it')
      // The task's own session, as this box's copy places it: the denied ask by its id, as before the mark existed.
      expect(again.message).toContain(`The user denied this same step (${deniedId})`)
    }
    expect(await asks()).toHaveLength(made)
  }, 90_000)

  it('then another session this host alone names under the task asks it: refused for good too, with no id and no name of the session that was denied', async () => {
    const again = await host.call('approval_request', single(STEP), { taskId: openTaskId })
    expect(again.ok, JSON.stringify(again)).toBe(false)
    expect(again.api, JSON.stringify(again)).toMatchObject(DENIED)
    expect(again.code).not.toBe('hub_unreachable')
    expect(again.message).toContain('The user denied this same step: ask again only if something changed.')
    const text = JSON.stringify(again)
    for (const secret of [deniedId, NEW_SID_2, OPEN_TITLE, 'Test iPhone']) expect(text, secret).not.toContain(secret)
    // The session that was denied asks again: its own ask, so its id is told to it.
    const own = await host.call('approval_request', single(STEP), word())
    expect(own.api, JSON.stringify(own)).toMatchObject(DENIED)
    expect(own.message).toContain(`The user denied this same step (${deniedId})`)
    // Another step of the task is not that step: not final (he did nothing since the no, so it is not asked now either).
    expect(await host.call('approval_request', single('Publish the acme changelog'), { taskId: openTaskId })).toMatchObject(NOT_TAKEN())
    expect(await asks()).toHaveLength(made)
    expect(await rec(deniedId)).toMatchObject({ status: 'denied' })
  }, 90_000)
})

describe('the experiment off: the host\'s word is taken by nobody', () => {
  it('the same frame gets needsPrimary, as before led asks', async () => {
    const before = await asks()
    await updateConfig({ experimental: { companion_owns_asks: false } })
    try {
      expect(await host.call('approval_request', { what: 'With the switch off', detail: DETAIL, single_use: true })).toMatchObject(NOT_TAKEN())
      expect(await asks()).toEqual(before)
    } finally {
      await updateConfig({ experimental: { companion_owns_asks: true } })
    }
  }, 60_000)
})
