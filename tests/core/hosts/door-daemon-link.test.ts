/**
 * Daemon commands over a host's door, end to end (docs/reference/leader-switch.md, "Daemon commands
 * through the door"). Every piece is real but the daemon at the far end: the leader's door
 * (session-channel/host-door.ts) on a loopback port, the host's dialer (host-dialer.ts) proving its
 * machine credential, the host's `/host-api/daemon/` answer (door-daemon.ts), the leader's DoorDaemonLink
 * (core/hosts/door-daemon-link.ts), and the features through their own entries: host_exec and its
 * read, stop and list, host_http, host_mcp and the facts probe, with the real grant store. The leader
 * has NO daemon link to the host (link() refuses, spied).
 *
 *   - each feature reaches the fake daemon through the door and answers with its reply;
 *   - the experiment off on the leader, or off on the host, keeps today's refusal (link() is asked);
 *   - the machine handing over sends nothing, and the host refuses its call frames too;
 *   - a cwd inside a handed-over data home is refused HOME_HANDED_OVER and never reaches the daemon;
 *   - the person's grant gates the door path exactly as the daemon link: no grant, a host closed by
 *     the user, or a grant revoked while the call dialed sends nothing to the daemon;
 *   - a command off the allowlist throws needs_daemon_link before anything leaves, and a host the person
 *     turned off gets no door.
 *
 * MACHINE SAFETY: loopback sockets only; the daemon is a stand-in object, the config and the grants
 * are this test's own (a temp home).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-door-daemon-link'))

const state = vi.hoisted(() => ({
  leaderFlag: true,
  hostFlag: true,
  hosts: { olddev: {}, devbox: {} } as Record<string, Record<string, unknown>>,
  linkCalls: [] as string[],
  hostCalls: 0,
  onHostCall: null as null | (() => Promise<void>),
  standing: { standing: { machine: 'mach-b', holder: 'mach-b', permitNumber: 3, epoch: 0 }, acts: true } as { standing: { machine: string; holder: string; permitNumber: number; epoch: number }; acts: boolean } | null,
}))
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: state.hosts, experimental: { door_daemon_calls: state.leaderFlag } }),
}))
// The daemon link: refused, so a call that does not go through the door goes there and fails as today.
vi.mock('../../../src/core/hosts/link.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/hosts/link.js')>()),
  link: async (host: string) => { state.linkCalls.push(host); throw new Error('no daemon link in this test') },
}))
// The caller: a task's session on devbox (one of the user's own hosts, so a run makes the own-host grant).
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({ resolveCaller: async () => ({ kind: 'session', record: { taskId: 't-door', claudeSessionId: 's-door', host: 'devbox' } }) }))
vi.mock('../../../src/core/task-manager.js', () => ({ getTask: async () => ({ title: 'Door task' }) }))
vi.mock('../../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: (h: string) => h }))
vi.mock('../../../src/core/hosts/joined-twins.js', () => ({ joinedAliasOf: () => () => null, foundTwinAliasOf: () => () => null }))
vi.mock('../../../src/core/hosts/host-exec-prompts.js', () => ({ promptRefusal: async () => null }))
vi.mock('../../../src/core/browser-control/agent-actions.js', () => ({ noteHostAction: () => {} }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetDeviceAuthForTesting } from '../../../src/core/device-auth.js'
import { _resetAuthRateLimitForTesting } from '../../../src/web/middleware/auth-rate-limit.js'
import { mintHostCredential } from '../../../src/core/session-channel/host-credentials.js'
import { dialedHostCall, handleHostDoorUpgrade, startHostDoor, verifyHostDoorUpgrade } from '../../../src/core/session-channel/host-door.js'
import { startHostDialer, type HostDialer } from '../../../src/core/session-channel/host-dialer.js'
import { _resetDoorCallPrefixesForTesting } from '../../../src/core/session-channel/door-calls.js'
import { doorDaemonPath, serveDoorDaemonCalls } from '../../../src/core/session-channel/door-daemon.js'
import type { HostChannel } from '../../../src/core/session-channel/channel.js'
import { DoorDaemonRefusal, _setDoorStandingForTesting, doorDaemonLink } from '../../../src/core/hosts/door-daemon-link.js'
import { execOnHost, HostExecError, resetHostExecForTest } from '../../../src/core/hosts/host-exec.js'
import { listHostJobs, readHostJob, resetHostJobsForTest, stopHostJob } from '../../../src/core/hosts/host-exec-jobs.js'
import { httpOnHost, resetHostHttpForTest } from '../../../src/core/hosts/host-http.js'
import { listHostMcp } from '../../../src/core/hosts/host-mcp.js'
import { probeHostFacts, TransferHostOfflineError } from '../../../src/core/transfer/daemon-transfer-client.js'
import * as grants from '../../../src/core/hosts/exec-grants.js'
import { resetLinkTargetsForTest } from '../../../src/core/hosts/link.js'

const MACHINE = 'c7'.repeat(16)
const WALNUT = 'feedface'.repeat(4)
const CAPS = ['host-exec-v1', 'host-exec-v2', 'host-http-v1', 'host-mcp-v1', 'host-facts-v1']

/** The daemon at the far end: what it was sent, and its answers. */
const sent: Array<{ cmd: string; params: Record<string, unknown> }> = []
function daemonReply(cmd: string, params: Record<string, unknown>): unknown {
  switch (cmd) {
    case 'exec.run': return { ok: true, jobId: params.jobId, running: false, exitCode: 0, output: 'hi\n', cwd: '/home/neutral', outputBytes: 3 }
    case 'exec.read': return { ok: true, jobId: params.jobId, running: false, exitCode: 0, output: 'hi\n', outputBytes: 3, nextOffset: 3 }
    case 'exec.kill': return { ok: true, jobId: params.jobId, running: false, exitCode: 0 }
    case 'exec.list': return { ok: true, jobs: [] }
    case 'http.request': return { ok: true, url: params.url, status: 200, statusText: 'OK', headers: { 'content-type': 'text/plain' }, contentType: 'text/plain', body: 'hello', bodyBytes: 5, ms: 3 }
    case 'mcp.list': return { ok: true, servers: [{ name: 'notes', transport: 'stdio' }] }
    case 'host.facts': return { ok: true, os: 'linux', arch: 'x64', hostname: 'neutral-box' }
    default: return { ok: false, error: `unexpected ${cmd}` }
  }
}
const daemon = {
  send: async (cmd: string, params: Record<string, unknown>) => { sent.push({ cmd, params }); return daemonReply(cmd, params) },
  capabilityList: () => CAPS,
}

let server: http.Server | null = null
let stopDoor: (() => void) | null = null
let dialer: HostDialer | null = null
let undoDaemonCalls: (() => void) | null = null
let tmp = ''

beforeEach(async () => {
  _resetDeviceAuthForTesting()
  _resetAuthRateLimitForTesting()
  _resetDoorCallPrefixesForTesting()
  resetLinkTargetsForTest()
  resetHostExecForTest()
  resetHostJobsForTest()
  resetHostHttpForTest()
  for (const f of ['auth.json', 'auth.json.bak']) await fsp.rm(path.join(WALNUT_HOME, f), { force: true })
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'door-daemon-link-'))
  grants.setExecGrantsFileForTest(path.join(tmp, 'exec-grants.json'))
  Object.assign(state, { leaderFlag: true, hostFlag: true, hosts: { olddev: {}, devbox: {} }, linkCalls: [], hostCalls: 0, onHostCall: null })
  state.standing = { standing: { machine: 'mach-b', holder: 'mach-b', permitNumber: 3, epoch: 0 }, acts: true }
  _setDoorStandingForTesting(async () => state.standing)
  sent.length = 0
  await linked()
})
afterEach(async () => {
  undoDaemonCalls?.(); undoDaemonCalls = null
  dialer?.stop(); dialer = null
  stopDoor?.(); stopDoor = null
  server?.closeAllConnections?.()
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server = null
  _setDoorStandingForTesting(null)
  grants.setExecGrantsFileForTest(null)
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** The leader's door, the host's daemon answer and its dialer, linked as host `olddev`. */
async function linked(): Promise<void> {
  stopDoor = await startHostDoor({
    walnutId: async () => WALNUT,
    standing: () => ({ pair: { permitNumber: 3, epoch: 0 }, holder: 'mach-b', self: 'mach-b' }),
    configured: () => true,
    adopt: () => true,
    log: () => {},
  })
  server = http.createServer()
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://x')
    void handleHostDoorUpgrade(req, socket, head, { verify: () => verifyHostDoorUpgrade(url, req) })
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}/host-door`
  const { verifyKey } = await mintHostCredential({ machineId: MACHINE, walnutId: WALNUT, hostKey: 'olddev' })
  undoDaemonCalls = serveDoorDaemonCalls({
    enabled: async () => { state.hostCalls++; await state.onHostCall?.(); return state.hostFlag },
    seenPermit: () => ({ permitNumber: 0, epoch: 0 }),
    daemon: async () => daemon,
    homeDir: () => tmp,
  })
  const channel = { attach: () => ({ onFrame: () => {}, onClose: () => {} }) } as unknown as HostChannel
  dialer = startHostDialer({
    walnutId: WALNUT, machineId: async () => MACHINE, enabled: async () => true,
    channel: () => channel, routes: () => null, seenPermit: () => ({ permitNumber: 0, epoch: 0 }),
    readCredential: async () => ({ v: 2, walnutId: WALNUT, machineId: MACHINE, verifyKey, doors: [url], permit: { permitNumber: 0, epoch: 0 }, issuedAt: new Date().toISOString() }),
    backoffMs: () => 50, idleRecheckMs: 1_000, keepDoors: async () => 'same',
  })
  await vi.waitFor(() => expect(dialedHostCall('olddev')).not.toBeNull(), { timeout: 10_000 })
}

const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as HostExecError)

describe('each feature over the door, with no daemon link', () => {
  it('host_exec runs and its read, list and stop reach the daemon; the answer is the daemon\'s', async () => {
    const out = await execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door')
    expect(out).toMatchObject({ exitCode: 0, output: 'hi\n' })
    const run = sent.find((s) => s.cmd === 'exec.run')!
    expect(run.params).toMatchObject({ command: 'echo hi', taskId: 't-door', background: true, caller: { task: 't-door', host: 'devbox' } })
    const jobId = String(run.params.jobId)
    expect(await readHostJob({ host: 'olddev', job_id: jobId }, 's-door')).toMatchObject({ jobId, exitCode: 0 })
    expect(await listHostJobs({ host: 'olddev' }, 's-door')).toMatchObject({ host: 'olddev' })
    expect(await stopHostJob({ host: 'olddev', job_id: jobId }, 's-door')).toMatchObject({ jobId, running: false })
    expect(sent.map((s) => s.cmd)).toEqual(['exec.run', 'exec.read', 'exec.list', 'exec.kill'])
    // The run's own-host grant was made as on a daemon link, and no daemon link was asked.
    expect(grants.findGrant('t-door', 'olddev')).toMatchObject({ via: 'own-host' })
    expect(state.linkCalls).toEqual([])
  }, 30_000)

  it('host_http and host_mcp reach the daemon and answer with its reply', async () => {
    const r = await httpOnHost({ host: 'olddev', url: 'http://service.test/x' }, 's-door')
    expect(r).toMatchObject({ host: 'olddev', status: 200, body: 'hello' })
    expect(sent.at(-1)).toMatchObject({ cmd: 'http.request', params: { url: 'http://service.test/x', method: 'GET' } })
    const m = await listHostMcp({ host: 'olddev' }, 's-door')
    expect(JSON.stringify(m)).toContain('notes')
    expect(sent.at(-1)!.cmd).toBe('mcp.list')
    expect(state.linkCalls).toEqual([])
  }, 30_000)

  it('the facts probe reaches the daemon', async () => {
    expect(await probeHostFacts('olddev')).toMatchObject({ os: 'linux', arch: 'x64' })
    expect(sent).toEqual([{ cmd: 'host.facts', params: {} }])
  })
})

describe('the experiment off keeps today\'s refusal', () => {
  it('off on the leader: no door call, link() is asked and fails as before', async () => {
    state.leaderFlag = false
    const err = await refusal(execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door'))
    expect(err).toMatchObject({ status: 503, code: 'host_offline' })
    expect(err!.message).toContain('Walnut cannot reach olddev right now (no daemon link in this test)')
    await expect(probeHostFacts('olddev')).rejects.toBeInstanceOf(TransferHostOfflineError)
    expect(state.hostCalls).toBe(0)
    expect(sent).toEqual([])
    expect(state.linkCalls.length).toBeGreaterThan(0)
  }, 30_000)

  it('off on the host: its door answers not_callable, and the leader goes on to link() as before', async () => {
    state.hostFlag = false
    const err = await refusal(execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door'))
    expect(err).toMatchObject({ status: 503, code: 'host_offline' })
    expect(state.linkCalls).toContain('olddev')
    expect(sent).toEqual([])
    // The raw answer is the one a prefix nobody allowed gets.
    expect(await dialedHostCall('olddev')!('POST', doorDaemonPath('exec.run'), { params: {}, standing: state.standing!.standing }, 5_000)).toEqual({ status: 403, body: { ok: false, error: 'not_callable' } })
  }, 30_000)
})

describe('only the write permission\'s holder', () => {
  it('the machine handing over sends nothing, and the host refuses its exec.run frame', async () => {
    const handingOver = { machine: 'mach-a', holder: 'mach-b', permitNumber: 3, epoch: 0 }
    state.standing = { standing: handingOver, acts: true }
    const err = await refusal(execOnHost({ host: 'olddev', command: 'touch marker' }, 's-door'))
    expect(err).toMatchObject({ status: 503, code: 'not_permitted', data: { nothingSent: true } })
    expect(err!.message).toContain('it is handed to mach-b')
    expect(state.hostCalls).toBe(0)
    // Its own call frame, sent past the leader's check: the host refuses it, and the daemon hears nothing.
    const raw = await dialedHostCall('olddev')!('POST', doorDaemonPath('exec.run'), { params: { command: 'touch marker' }, timeoutMs: 5_000, standing: handingOver }, 5_000)
    expect(raw).toMatchObject({ status: 403, body: { ok: false, error: 'not_permit_holder' } })
    // A standing below the one its socket's welcome proved is refused as well.
    const stale = await dialedHostCall('olddev')!('POST', doorDaemonPath('exec.run'), { params: {}, standing: { ...handingOver, machine: 'mach-b', permitNumber: 2 } }, 5_000)
    expect(stale).toMatchObject({ status: 403, body: { error: 'not_permit_holder' } })
    expect(sent).toEqual([])
  }, 30_000)

  it('a leader whose outward doors are closed sends nothing', async () => {
    state.standing = { standing: { machine: 'mach-b', holder: 'mach-b', permitNumber: 3, epoch: 0 }, acts: false }
    expect(await refusal(execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door'))).toMatchObject({ code: 'not_permitted' })
    await expect(probeHostFacts('olddev')).rejects.toBeInstanceOf(DoorDaemonRefusal)
    expect(sent).toEqual([])
  }, 30_000)
})

describe('a handed-over data home', () => {
  it('a run whose cwd is inside one is refused HOME_HANDED_OVER and never reaches the daemon', async () => {
    const home = path.join(tmp, 'old-home')
    fs.mkdirSync(path.join(home, 'local', 'leader-switch'), { recursive: true })
    fs.writeFileSync(path.join(home, 'local', 'leader-switch', 'handed-over.json'), JSON.stringify({ switchId: 's1', to: 'mach-b', state: 'handed-over' }))
    const err = await refusal(execOnHost({ host: 'olddev', command: 'git commit -am x', cwd: home }, 's-door'))
    expect(err).toMatchObject({ status: 409, code: 'HOME_HANDED_OVER' })
    expect(err!.message).toContain('handed-over.json')
    expect(sent).toEqual([])
  }, 30_000)
})

describe('the person\'s grant gates the door path as it gates the daemon link', () => {
  it('a grant that is not this task\'s, and a read without any grant, send nothing through the door', async () => {
    expect(await refusal(execOnHost({ host: 'olddev', command: 'echo hi', grant_id: 'xg-not-this-one' }, 's-door'))).toMatchObject({ status: 403, code: 'exec_grant_mismatch' })
    expect(await refusal(readHostJob({ host: 'olddev', job_id: 'hx-abcd' }, 's-door'))).toMatchObject({ status: 403, code: 'exec_grant_required' })
    expect(state.hostCalls).toBe(0)
    expect(sent).toEqual([])
  }, 30_000)

  it('a host the user closed runs and requests nothing', async () => {
    await grants.setHostClosed('olddev', true)
    expect(await refusal(execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door'))).toMatchObject({ status: 403 })
    expect(await refusal(httpOnHost({ host: 'olddev', url: 'http://service.test/x' }, 's-door'))).toMatchObject({ status: 403 })
    expect(state.hostCalls).toBe(0)
    expect(sent).toEqual([])
  }, 30_000)

  it('a grant revoked while the call dials the door sends no exec.run', async () => {
    const g = await grants.grant('t-door', 'olddev', 'settings')
    // The revoke lands during the dial (the door's capabilities call), after the first look at the grant.
    state.onHostCall = async () => { state.onHostCall = null; await grants.revokeGrant(g.id) }
    const err = await refusal(execOnHost({ host: 'olddev', command: 'echo hi', grant_id: g.id }, 's-door'))
    expect(err).toMatchObject({ status: 403, code: 'exec_grant_revoked' })
    expect(state.hostCalls).toBe(1)
    expect(sent).toEqual([])
  }, 30_000)
})

describe('what the door does not carry', () => {
  it('a command off the allowlist throws needs_daemon_link before anything leaves', async () => {
    const door = await doorDaemonLink('olddev')
    expect(door).not.toBeNull()
    expect(door!.hasCapability('host-exec-v2')).toBe(true)
    const calls = state.hostCalls
    for (const cmd of ['exec.script', 'fs.readRange', 'fs.writePart', 'start']) {
      await expect(door!.send(cmd, {})).rejects.toMatchObject({ name: 'DoorDaemonRefusal', code: 'needs_daemon_link' })
    }
    expect(state.hostCalls).toBe(calls)
    expect(sent).toEqual([])
  })

  it('a host the person turned off, or one not in the config, gets no door', async () => {
    state.hosts = { olddev: { enabled: false }, devbox: {} }
    expect(await doorDaemonLink('olddev')).toBeNull()
    state.hosts = { devbox: {} }
    expect(await doorDaemonLink('olddev')).toBeNull()
    expect(state.hostCalls).toBe(0)
  })
})
