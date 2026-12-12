/**
 * The incident's first case, end to end on the companion (2026-12-11): a session on a dev host ran
 * `walnut approve`, the ask X was made on the Mac, the command waited, and the Mac went away
 * mid-wait. With led asks on, the wait does not end "not approved": the companion that leads the
 * host says it cannot answer X and takes the step asked again, the same run asks again, the phone
 * answers the new ask Y, and the run spends it and exits 0
 * (src/core/leader/led-asks-gateway.ts askAgainRefusal, src/core/approvals/cli-core.ts askAgainFor,
 * src/core/approvals/supersedes.ts).
 *
 * Real: the cloud-mode server with the `lead-approvals` capability, its backup leader, the bridge
 * door, the op registry, the approvals routes, the store's file, the journal for the Mac, and the
 * `walnut approve` loop itself (runApprove). Stand-ins (tests/helpers/led-asks-host.ts): the host's
 * Walnut server (a bridge socket), how it and the CLI read a relayed answer (hostCliCall), the Mac's
 * one answer before it went away, and the phone (HTTP with a paired device's token).
 * The Mac's side of the return (X withdrawn, bound to Y) is tests/core/approvals/led-supersedes-handback.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('led-asks-ask-again', { CLOUD_MODE: true }))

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
import { ASK_AGAIN_WORDS } from '../../src/core/leader/led-asks-gateway.js'
import { LEADER_ONLY_WORDS, LED_ASK_JOURNAL_KIND, ledAsksFile } from '../../src/core/approvals/led-asks.js'
import { LEADER_OWNS_WORDS } from '../../src/web/routes/approvals-led.js'
import { ownerOfApprovalId } from '../../src/core/approvals/approval-owner.js'
import { approvalDigest } from '../../src/core/approvals/digest.js'
import { supersedesProofOf } from '../../src/core/approvals/cli-token.js'
import { APPROVE_EXIT, runApprove, type OpCallResult } from '../../src/core/approvals/cli-core.js'
import { companionJournalRecords } from '../../src/core/companion-journal.js'
import { CALLER_PROOF_CAPABILITY } from '../../src/providers/gateway-core.js'
import { ASK_AGAIN_CAPABILITY } from '../../src/providers/follower-gateway-core.js'
import { deviceCall, fakeLedHost, hostCliCall, macDrains, type FakeLedHost } from '../helpers/led-asks-host.js'

const WALNUT = 'walnut-led-ask-again'
const HOST = 'build-box'
/** A host whose Walnut server is older: its link does not say it passes "ask again" on. */
const OLD_HOST = 'plain-box'
const SID = '33333333-4444-4555-8666-777777777701'
const OLD_SID = '33333333-4444-4555-8666-777777777702'
const TITLE = 'Release the marina build'
const WHAT = 'Push the marina release'
const DETAIL = 'git push origin main (2 commits)'
/** The ask the Mac made before it went away: its id has the Mac's shape, and only the Mac holds it. */
const X = 'apr-Mac0Ask0Xx1Z'
const X_TOKEN = 'the-wait-token-the-mac-gave-for-x'

let server: Server
let port = 0
let phone = ''
let taskId = ''
const sockets = new Set<WebSocket>()
let host: FakeLedHost
let old: FakeLedHost

const phoneCall = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) => deviceCall(port, phone, method, p, body, headers)
const needsPrimaryWords = (op: string) => `"${op}" needs the Walnut server, which is away. The cloud companion leads meanwhile and answers: messages to sessions on other hosts, ${LEADER_OPS.join(', ')}.`
const NOT_TAKEN = (op: string) => ({ ok: false, code: 'hub_unreachable', message: needsPrimaryWords(op) })
const ASK_AGAIN = { ok: false, code: 'needs_leader', message: ASK_AGAIN_WORDS, detail: { why: 'ask_on_mac', ask_again: true } }
const asks = async () => (JSON.parse(await fs.readFile(ledAsksFile(), 'utf8').catch(() => '{"approvals":[]}')) as { approvals: Array<Record<string, any>> }).approvals
const waitX = { id: X, token: X_TOKEN, wait_ms: 12_000 }

/** The Mac's answer to the first ask, before it went away: X, single-use, as its store makes one. */
function macMadeX(): OpCallResult {
  const createdAt = new Date().toISOString()
  const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString()
  const detail = JSON.stringify({ version: 'walnut-single-use-v1', sessionId: SID, taskId, host: HOST, nonce: 'a'.repeat(64), context: DETAIL })
  return { ok: true, result: { waitToken: X_TOKEN, approval: {
    id: X, status: 'pending', what: WHAT, mode: 'tap', detail, createdAt, expiresAt, singleUse: true, untilBack: true, requester: { host: HOST, taskId, sessionId: SID },
    digest: approvalDigest({ id: X, mode: 'tap', createdAt, expiresAt, host: HOST, taskId, what: WHAT, detail }),
  } } }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.join(WALNUT_HOME, 'sessions'), { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  phone = (await createDevice('led-ask-again-phone')).token
  taskId = (await addTask({ title: TITLE, project: 'Acme' })).task.id
  const row = (id: string, h: string) => ({
    id, host: h, task_id: taskId, task_title: TITLE, process_status: 'running',
    started_at: new Date().toISOString(), last_active_at: new Date().toISOString(), message_count: 3, cwd: '/home/user/repo',
  })
  await fs.writeFile(path.join(WALNUT_HOME, 'sessions', 'projection.json'), JSON.stringify({
    version: 1, exportedAt: new Date().toISOString(), sessions: [row(SID, HOST), row(OLD_SID, OLD_HOST)],
  }))
  await updateConfig({ experimental: { companion_owns_asks: true } })
  await macDrains([LED_ASK_JOURNAL_KIND])
  expect(ownerOfApprovalId(X)).toBe('mac')
  const world = { port, walnutId: WALNUT, sockets, callerOf: (alias: string) => ({ sid: alias === HOST ? SID : OLD_SID, taskId, title: TITLE }) }
  host = await fakeLedHost(world, HOST, ['send-dedupe-v1', CALLER_PROOF_CAPABILITY, ASK_AGAIN_CAPABILITY])
  old = await fakeLedHost(world, OLD_HOST, ['send-dedupe-v1', CALLER_PROOF_CAPABILITY])
  const leader = (await getBackupLeader())!
  await vi.waitFor(async () => {
    await leader.tick()
    expect(leader.leadFor(HOST)).toEqual({ walnutId: WALNUT, epoch: 2 })
    expect(leader.leadFor(OLD_HOST)).toEqual({ walnutId: WALNUT, epoch: 2 })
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

describe('a wait on an ask the Mac keeps, while the companion leads the asking host', () => {
  it('is told to ask again; every other call on that ask, and every caller the new ask would not be considered for, hears what it always did', async () => {
    expect(await host.call('approval_wait', waitX)).toEqual(ASK_AGAIN)
    // Only the wait: nothing of the Mac's ask is spent or withdrawn here, and neither is told to ask again.
    expect(await host.call('approval_consume', { id: X, token: X_TOKEN, digest: 'a'.repeat(64), detail: DETAIL })).toMatchObject(NOT_TAKEN('approval_consume'))
    expect(await host.call('approval_cancel', { id: X, token: X_TOKEN })).toMatchObject(NOT_TAKEN('approval_cancel'))
    // An older Walnut server on the host reads needs_leader as "took nothing" and would never show it: it gets the answer it always got.
    expect(await old.call('approval_wait', waitX)).toMatchObject(NOT_TAKEN('approval_wait'))
    // No session asks (a bare script): its new ask would not be taken, so it is not told to make one.
    expect(await host.call('approval_wait', waitX, { sid: 'external' })).toMatchObject(NOT_TAKEN('approval_wait'))
    // An epoch this box does not lead the host at.
    expect(await host.call('approval_wait', waitX, { epoch: 1 })).toMatchObject({ ok: false, code: 'hub_unreachable', message: expect.stringContaining('does not lead this host right now') })
    // A Mac that would not take the new ask back (it drains no led ask's state).
    await macDrains([])
    expect(await host.call('approval_wait', waitX)).toMatchObject(NOT_TAKEN('approval_wait'))
    await macDrains([LED_ASK_JOURNAL_KIND])
    expect(await host.call('approval_wait', waitX)).toEqual(ASK_AGAIN)
    expect(await asks()).toEqual([])
  }, 90_000)

  it('the companion\'s own read of that ask says the leader owns it: never a 404, never another ask in its place', async () => {
    const owns = { error: LEADER_OWNS_WORDS, code: 'leader_only', owner: 'leader' }
    const read = await phoneCall('GET', `/api/v1/approvals/${X}`)
    expect(read.status).toBe(503)
    expect(read.body).toEqual(owns)
    const answer = await phoneCall('POST', `/api/v1/approvals/${X}/answer`, { decision: 'approve' })
    expect([answer.status, answer.body]).toEqual([503, owns])
    for (const route of ['wait', 'consume', 'cancel']) {
      const r = await phoneCall('POST', `/api/v1/approvals/${X}/${route}`, { token: X_TOKEN })
      expect([r.status, r.body], route).toEqual([503, owns])
    }
    // An id of this box's own shape that it never made is unknown, as ever.
    expect((await phoneCall('GET', '/api/v1/approvals/apr-C1AAAAAAAAAAAAAAAA')).status).toBe(404)
  }, 60_000)

  it('a claim that is not whole asks nothing: the asker\'s own bad request', async () => {
    for (const bad of [
      { supersedes: X },
      { supersedes: X, supersedes_proof: 'abc' },
      // An ask this box keeps is never asked again this way.
      { supersedes: 'apr-C1AAAAAAAAAAAAAAAA', supersedes_proof: supersedesProofOf(X_TOKEN) },
    ]) {
      const r = await host.call('approval_request', { what: WHAT, detail: DETAIL, single_use: true, ...bad })
      expect(r.ok, JSON.stringify(bad)).toBe(false)
      expect(r.code, JSON.stringify(r)).not.toBe('hub_unreachable')
    }
    expect(await asks()).toEqual([])
  }, 60_000)
})

describe('the run: asked on the Mac, the Mac goes away mid-wait, the companion leads', () => {
  it('the same run asks again on the companion, the phone answers the new ask, and the command goes on: exit 0', async () => {
    const said: string[] = []
    const seen: Array<{ name: string; args: Record<string, unknown>; r: OpCallResult }> = []
    // The Mac answered the first ask and then went away: every later op meets the companion.
    const through = hostCliCall(host, { first: (name, args) => (name === 'approval_request' && args.supersedes === undefined ? macMadeX() : undefined) })
    const call = async (name: string, args: Record<string, unknown>) => { const r = await through(name, args); seen.push({ name, args, r }); return r }
    const tokenDir = path.join(WALNUT_HOME, 'cli-tokens')
    const run = runApprove(
      { what: WHAT, detail: DETAIL, timeoutMs: 120_000, json: false, singleUse: true, askerSession: SID, why: 'The checks passed.', command: 'git push', cwd: '/home/user/repo' },
      { call, say: (l) => { said.push(l) }, out: () => undefined, tokenDir },
    )
    // The phone: the new ask is in its list; one tap approves it.
    const listed = await vi.waitFor(async () => {
      const list = await phoneCall('GET', '/api/v1/approvals')
      expect(list.body.approvals).toHaveLength(1)
      return list.body.approvals[0] as Record<string, any>
    }, { timeout: 60_000, interval: 100 })
    expect(ownerOfApprovalId(listed.id)).toBe('companion')
    expect(listed).toMatchObject({ what: WHAT, status: 'pending', singleUse: true, owner: 'companion', supersedes: X, requester: { host: HOST, taskId, sessionId: SID, taskTitle: TITLE, identity: 'verified' } })
    // The phone still cannot read the Mac's ask here, and is shown nothing in its place.
    expect((await phoneCall('GET', `/api/v1/approvals/${X}`)).body).toMatchObject({ code: 'leader_only', owner: 'leader' })
    const tap = await phoneCall('POST', `/api/v1/approvals/${listed.id}/answer`, { decision: 'approve', digest: listed.digest })
    expect(tap.status, JSON.stringify(tap.body)).toBe(200)

    expect(await run).toBe(APPROVE_EXIT.approved)
    expect(seen.map((c) => `${c.name}${c.args.supersedes ? ':again' : ''}:${c.r.ok ? 'ok' : c.r.askAgain ? 'ask_again' : c.r.noAnswerNow ?? c.r.code ?? 'lost'}`)).toEqual([
      'approval_request:ok', 'approval_wait:ask_again', 'approval_request:again:ok',
      ...seen.slice(3, -1).map(() => 'approval_wait:ok'), 'approval_consume:ok',
    ])
    expect(seen.at(-1)!.args).toMatchObject({ id: listed.id, detail: DETAIL })
    expect(said.join('\n')).toContain(`asked again on the cloud companion (id ${listed.id}, in place of ${X})`)
    expect(said.join('\n')).toContain('used once')
    expect(said.join('\n')).not.toMatch(/not approved/)

    // The new ask on this box: one record, spent once, with its claim; the proof is in the record and in no answer.
    const proof = supersedesProofOf(X_TOKEN)
    const file = await asks()
    expect(file).toHaveLength(1)
    expect(file[0]).toMatchObject({ id: listed.id, owner: 'companion', led: { host: HOST, epoch: 2 }, status: 'approved', singleUse: true, supersedes: X, supersedesProof: proof })
    expect(file[0]!.consumedAt).toEqual(expect.any(String))
    expect(JSON.stringify(listed)).not.toContain(proof)
    // What went back to the host: the host view, which names neither the claim nor its proof.
    const made = seen[2]!.r.result as Record<string, any>
    expect(made.approval.id).toBe(listed.id)
    expect(JSON.stringify(made)).not.toContain(proof)
    expect(made.approval.supersedes).toBeUndefined()
    expect(Object.keys(made.approval.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
    // For the Mac: every state of the new ask carries the claim and its proof beside the view.
    const states = companionJournalRecords().filter((r) => r.kind === 'approval-state') as unknown as Array<Record<string, any>>
    expect(states.length).toBeGreaterThan(0)
    for (const s of states) {
      expect(s).toMatchObject({ askId: listed.id, supersedesProof: proof, view: { supersedes: X } })
      expect(JSON.stringify(s.view)).not.toContain(proof)
      expect(JSON.stringify(s)).not.toContain(X_TOKEN)
    }
    // The saved request of the run is gone with its end.
    expect(await fs.readdir(tokenDir).catch(() => [])).toEqual([])
  }, 180_000)
})

describe('with the experiment off: as before', () => {
  it('the wait is not told to ask again, the run asks nothing new and ends "asked, answer pending", and the read is the follower\'s own refusal', async () => {
    await updateConfig({ experimental: { companion_owns_asks: false } })
    try {
      expect(await host.call('approval_wait', waitX)).toMatchObject(NOT_TAKEN('approval_wait'))
      const read = await phoneCall('GET', `/api/v1/approvals/${X}`)
      expect([read.status, read.body]).toEqual([503, { error: LEADER_ONLY_WORDS, code: 'leader_only' }])
      const before = await asks()
      const seen: string[] = []
      const through = hostCliCall(host, { first: (name, args) => (name === 'approval_request' && args.supersedes === undefined ? macMadeX() : undefined) })
      // The run's own clock: each look at it is 20 s on, so its 60 s of waiting pass in a few waits.
      let now = Date.now()
      const code = await runApprove(
        { what: WHAT, detail: DETAIL, timeoutMs: 60_000, json: false, singleUse: true, askerSession: SID },
        { call: async (name, args) => { const r = await through(name, args); seen.push(`${name}${args.supersedes ? ':again' : ''}:${r.ok ? 'ok' : r.askAgain ? 'ask_again' : r.noAnswerNow ?? 'refused'}`); return r }, say: () => undefined, out: () => undefined, sleep: async () => undefined, now: () => (now += 20_000), tokenDir: path.join(WALNUT_HOME, 'cli-tokens-off') },
      )
      expect(code).toBe(APPROVE_EXIT.pending)
      expect(seen[0]).toBe('approval_request:ok')
      expect(seen.length).toBeGreaterThan(1)
      expect(new Set(seen.slice(1))).toEqual(new Set(['approval_wait:needs_leader']))
      expect(await asks()).toEqual(before)
      // The ask it has stays saved for the same command run again.
      expect(await fs.readdir(path.join(WALNUT_HOME, 'cli-tokens-off'))).toEqual([`${X}.json`])
    } finally {
      await updateConfig({ experimental: { companion_owns_asks: true } })
    }
  }, 120_000)
})
