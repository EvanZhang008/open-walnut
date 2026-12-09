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
 *   - the experiment off on the leader sends no frame at all (at the dial and at a later send), off on
 *     the host's config copy refuses even the leader's word, and a host with no copy (the old machine
 *     after a switch) follows the leader's word; each off keeps today's answer (link() is asked);
 *   - a standing never falls back: the machine handing over, one whose outward doors are closed, and
 *     one the host answers not_permit_holder get a refusal with nothing sent (the daemon hears nothing,
 *     link() is not asked), and the host refuses their call frames too;
 *   - a cwd inside a handed-over data home is refused HOME_HANDED_OVER and never reaches the daemon;
 *   - the person's grant gates the door path exactly as the daemon link: no grant, a host closed by
 *     the user, or a grant revoked while the call dialed sends nothing to the daemon;
 *   - a host the person turned off gets no door, and a request the door does not carry goes on link();
 *   - keep reads its pointer through the door, under the task directory root the host's daemon told;
 *   - wherever nothing ran through the door (403 not_callable or 503 no_daemon_link at the send, a
 *     capabilities call that timed out, a frame that was not sent) the command goes on link() once, in
 *     the time the call has left (too little left: nothing is sent, no dial), and a run whose door and
 *     link both carried nothing frees its slot; a 504 or 502 (the host may be running it) never goes
 *     again, and the door's own answer comes within the call's time;
 *   - with a daemon link up the door is never asked, and a host that dialed again is reached on its
 *     new socket by a door link taken before.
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
  /** The host's config copy says on, off, or null: no copy (it follows the leader's word). */
  hostFlag: true as boolean | null,
  /** The highest permit the host has seen. */
  hostSeen: { permitNumber: 0, epoch: 0 },
  hosts: { olddev: {}, devbox: {} } as Record<string, Record<string, unknown>>,
  linkCalls: [] as string[],
  /** What link() answers: null refuses (no daemon link), else this stand-in daemon link. */
  linkConn: null as null | object,
  /** How long link() takes. */
  linkDelayMs: 0,
  hostCalls: 0,
  onHostCall: null as null | (() => Promise<void>),
  /** The host's service has no daemon link now (503 no_daemon_link). */
  noDaemon: false,
  /** The next frame to this path is not sent (HostRequestNotSent). */
  notSent: null as null | string,
  standing: { standing: { machine: 'mach-b', holder: 'mach-b', permitNumber: 3, epoch: 0 }, acts: true } as { standing: { machine: string; holder: string; permitNumber: number; epoch: number }; acts: boolean } | null,
}))
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: state.hosts, experimental: { door_daemon_calls: state.leaderFlag } }),
}))
// The daemon link: refused unless a test gives one, so a call that does not go through the door goes there and fails as today.
vi.mock('../../../src/core/hosts/link.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/hosts/link.js')>()),
  link: async (host: string) => {
    state.linkCalls.push(host)
    if (state.linkDelayMs) await new Promise((r) => setTimeout(r, state.linkDelayMs))
    if (state.linkConn) return state.linkConn
    throw new Error('no daemon link in this test')
  },
}))
// The dialed socket as it is, but a frame named by state.notSent is not sent (the socket went at that moment).
vi.mock('../../../src/core/session-channel/host-door.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/session-channel/host-door.js')>()
  const { HostRequestNotSent } = await import('../../../src/core/session-channel/leader-links.js')
  return {
    ...real,
    dialedHostCall: (host: string) => {
      const call = real.dialedHostCall(host)
      return call && (async (method: string, p: string, body: unknown, ms: number) => {
        if (state.notSent === p) { state.notSent = null; throw new HostRequestNotSent(host, new Error('the host-dialed link is closed')) }
        return call(method, p, body, ms)
      })
    },
  }
})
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
import { execOnHost, HostExecError, hostExecSlotsForTest, resetHostExecForTest } from '../../../src/core/hosts/host-exec.js'
import { keepPointerRead } from '../../../src/core/hosts/host-exec-keep.js'
import { requestNotSent } from '../../../src/core/session-channel/leader-links.js'
import { linkFailureKind } from '../../../src/providers/link-failure.js'
import { setPooledConnectionForTest, type DaemonConnection } from '../../../src/providers/daemon-connection.js'
import { listHostJobs, readHostJob, resetHostJobsForTest, stopHostJob } from '../../../src/core/hosts/host-exec-jobs.js'
import { httpOnHost, resetHostHttpForTest } from '../../../src/core/hosts/host-http.js'
import { listHostMcp } from '../../../src/core/hosts/host-mcp.js'
import { probeHostFacts, TransferHostOfflineError } from '../../../src/core/transfer/daemon-transfer-client.js'
import * as grants from '../../../src/core/hosts/exec-grants.js'
import { resetLinkTargetsForTest } from '../../../src/core/hosts/link.js'

const MACHINE = 'c7'.repeat(16)
const WALNUT = 'feedface'.repeat(4)
const CAPS = ['host-exec-v1', 'host-exec-v2', 'host-http-v1', 'host-mcp-v1', 'host-facts-v1', 'fs.readRange']
const TASK_ROOT = '/srv/neutral/.local/state/open-walnut/tasks'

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
    case 'fs.readRange': return { ok: false, error: 'fs.readRange failed: no such file (ENOENT)' }
    default: return { ok: false, error: `unexpected ${cmd}` }
  }
}
/** What the host's daemon does with exec.read: answer, never answer, or fail. */
let onRead: 'answer' | 'hang' | 'fail' = 'answer'
const daemon = {
  send: async (cmd: string, params: Record<string, unknown>) => {
    sent.push({ cmd, params })
    if (cmd === 'exec.read' && onRead === 'hang') return new Promise(() => {})
    if (cmd === 'exec.read' && onRead === 'fail') throw new Error('the daemon link closed under it')
    return daemonReply(cmd, params)
  },
  capabilityList: () => CAPS,
  taskDirRoot: TASK_ROOT,
}
/** The same host's daemon over a daemon link (link(), or the pool): what it was sent. */
const linkSent: Array<{ cmd: string; params: Record<string, unknown>; timeoutMs?: number }> = []
const viaLink = {
  host: 'olddev', connected: true, capabilitiesKnown: true, taskDirRoot: null,
  hasCapability: (c: string) => CAPS.includes(c), capabilityList: () => CAPS,
  send: async (cmd: string, params: Record<string, unknown>, timeoutMs?: number) => { linkSent.push({ cmd, params, timeoutMs }); return daemonReply(cmd, params) },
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
  Object.assign(state, { leaderFlag: true, hostFlag: true, hostSeen: { permitNumber: 0, epoch: 0 }, hosts: { olddev: {}, devbox: {} }, linkCalls: [], linkConn: null, linkDelayMs: 0, hostCalls: 0, onHostCall: null, noDaemon: false, notSent: null })
  state.standing = { standing: { machine: 'mach-b', holder: 'mach-b', permitNumber: 3, epoch: 0 }, acts: true }
  _setDoorStandingForTesting(async () => state.standing)
  sent.length = 0
  linkSent.length = 0
  onRead = 'answer'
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
  setPooledConnectionForTest('olddev', null)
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
    seenPermit: () => state.hostSeen,
    daemon: async () => (state.noDaemon ? null : daemon),
    homeDir: () => tmp,
    graceMs: 50,
  })
  dialer = await dialIn(url, verifyKey)
}

/** The host's dialer, linked (a second call is the host dialing again on a new socket). */
async function dialIn(url: string, verifyKey: string): Promise<HostDialer> {
  const channel = { attach: () => ({ onFrame: () => {}, onClose: () => {} }) } as unknown as HostChannel
  const d = startHostDialer({
    walnutId: WALNUT, machineId: async () => MACHINE, enabled: async () => true,
    channel: () => channel, routes: () => null, seenPermit: () => ({ permitNumber: 0, epoch: 0 }),
    readCredential: async () => ({ v: 2, walnutId: WALNUT, machineId: MACHINE, verifyKey, doors: [url], permit: { permitNumber: 0, epoch: 0 }, issuedAt: new Date().toISOString() }),
    backoffMs: () => 50, idleRecheckMs: 1_000, keepDoors: async () => 'same',
  })
  await vi.waitFor(() => expect(dialedHostCall('olddev')).not.toBeNull(), { timeout: 10_000 })
  dialAgain = async () => {
    d.stop()
    await vi.waitFor(() => expect(dialedHostCall('olddev')).toBeNull(), { timeout: 10_000 })
    dialer = await dialIn(url, verifyKey)
  }
  return d
}
let dialAgain: () => Promise<void> = async () => {}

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
  it('off on the leader: no call frame reaches the host, at the dial or at a later send; link() is asked and fails as before', async () => {
    state.leaderFlag = false
    const err = await refusal(execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door'))
    expect(err).toMatchObject({ status: 503, code: 'host_offline' })
    expect(err!.message).toContain('Walnut cannot reach olddev right now (no daemon link in this test)')
    await expect(probeHostFacts('olddev')).rejects.toBeInstanceOf(TransferHostOfflineError)
    expect(state.hostCalls).toBe(0)
    // A door link taken while it was on: turned off since, its next send sends no frame either.
    state.leaderFlag = true
    const door = (await doorDaemonLink('olddev'))!
    const calls = state.hostCalls
    state.leaderFlag = false
    state.linkConn = viaLink
    await door.send('exec.read', { jobId: 'hx-1' }, 5_000)
    expect(state.hostCalls).toBe(calls)
    expect(linkSent.map((x) => x.cmd)).toEqual(['exec.read'])
    expect(sent).toEqual([])
  }, 30_000)

  it('off on the host\'s config copy: not_callable even with the leader\'s word, and the leader goes on to link() as before', async () => {
    state.hostFlag = false
    const err = await refusal(execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door'))
    expect(err).toMatchObject({ status: 503, code: 'host_offline' })
    expect(state.linkCalls).toContain('olddev')
    expect(sent).toEqual([])
    // The raw answer is the one a prefix nobody allowed gets, the leader's word or not.
    for (const word of [{}, { enabled: true }]) {
      expect(await dialedHostCall('olddev')!('POST', doorDaemonPath('exec.run'), { params: {}, standing: state.standing!.standing, ...word }, 5_000)).toEqual({ status: 403, body: { ok: false, error: 'not_callable' } })
    }
  }, 30_000)

  it('no config copy on the host (the old machine after a switch): the leader\'s word lets its calls in, a call without it is refused', async () => {
    state.hostFlag = null
    expect(await execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door')).toMatchObject({ exitCode: 0, output: 'hi\n' })
    expect(sent.map((x) => x.cmd)).toEqual(['exec.run'])
    expect(state.linkCalls).toEqual([])
    const raw = await dialedHostCall('olddev')!('POST', doorDaemonPath('exec.run'), { params: { command: 'touch x' }, standing: state.standing!.standing }, 5_000)
    expect(raw).toEqual({ status: 403, body: { ok: false, error: 'not_callable' } })
    expect(sent.map((x) => x.cmd)).toEqual(['exec.run'])
  }, 30_000)
})

describe('only the write permission\'s holder', () => {
  it('the machine handing over is refused with nothing sent, tries no other way, and the host refuses its exec.run frame', async () => {
    const handingOver = { machine: 'mach-a', holder: 'mach-b', permitNumber: 3, epoch: 0 }
    state.standing = { standing: handingOver, acts: true }
    state.linkConn = viaLink
    const err = await refusal(execOnHost({ host: 'olddev', command: 'touch marker' }, 's-door'))
    expect(err).toMatchObject({ status: 503, code: 'not_permitted', data: { nothingSent: true } })
    expect(err!.message).toContain('it is handed to mach-b')
    expect(hostExecSlotsForTest()).toBe(0)
    expect(state.linkCalls).toEqual([])
    expect(linkSent).toEqual([])
    expect(state.hostCalls).toBe(0)
    // Its own call frame, sent past the leader's check: the host refuses it, and the daemon hears nothing.
    const raw = await dialedHostCall('olddev')!('POST', doorDaemonPath('exec.run'), { params: { command: 'touch marker' }, timeoutMs: 5_000, standing: handingOver }, 5_000)
    expect(raw).toMatchObject({ status: 403, body: { ok: false, error: 'not_permit_holder' } })
    // A standing below the one its socket's welcome proved is refused as well.
    const stale = await dialedHostCall('olddev')!('POST', doorDaemonPath('exec.run'), { params: {}, standing: { ...handingOver, machine: 'mach-b', permitNumber: 2 } }, 5_000)
    expect(stale).toMatchObject({ status: 403, body: { error: 'not_permit_holder' } })
    expect(sent).toEqual([])
  }, 30_000)

  it('a door link taken before this machine stopped holding sends no frame later, and is refused', async () => {
    const door = (await doorDaemonLink('olddev'))!
    const calls = state.hostCalls
    state.standing = { standing: { machine: 'mach-a', holder: 'mach-b', permitNumber: 3, epoch: 0 }, acts: true }
    state.linkConn = viaLink
    await expect(door.send('exec.read', { jobId: 'hx-1' }, 5_000)).rejects.toBeInstanceOf(DoorDaemonRefusal)
    expect(state.hostCalls).toBe(calls)
    expect(linkSent).toEqual([])
    expect(sent).toEqual([])
  })

  it('a leader whose outward doors are closed is refused with nothing sent', async () => {
    state.standing = { standing: { machine: 'mach-b', holder: 'mach-b', permitNumber: 3, epoch: 0 }, acts: false }
    expect(await refusal(execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door'))).toMatchObject({ status: 503, code: 'not_permitted', data: { nothingSent: true } })
    await expect(probeHostFacts('olddev')).rejects.toBeInstanceOf(DoorDaemonRefusal)
    expect(state.hostCalls).toBe(0)
    expect(state.linkCalls).toEqual([])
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
  it('a request off the allowlist goes on link() and never through the door; with no daemon link it never left', async () => {
    const door = await doorDaemonLink('olddev')
    expect(door).not.toBeNull()
    expect(door!.hasCapability('host-exec-v2')).toBe(true)
    expect(door!.taskDirRoot).toBe(TASK_ROOT)
    const calls = state.hostCalls
    const err = await door!.send('exec.script', {}).catch((e: unknown) => e)
    expect(requestNotSent(err)).toBe(true)
    expect(linkFailureKind(err)).toBe('no-link')
    state.linkConn = viaLink
    const offList: Array<[string, Record<string, unknown>]> = [['exec.script', {}], ['fs.readRange', { path: '/etc/hosts', start: 0, length: 10 }], ['fs.writePart', {}], ['start', {}]]
    for (const [cmd, params] of offList) await door!.send(cmd, params)
    expect(linkSent.map((x) => x.cmd)).toEqual(offList.map(([c]) => c))
    expect(state.hostCalls).toBe(calls)
    expect(sent).toEqual([])
  })

  it('keep reads its pointer through the door, under the task directory root the host\'s daemon told', async () => {
    expect(await execOnHost({ host: 'olddev', command: 'cd /srv', keep: true }, 's-door')).toMatchObject({ exitCode: 0 })
    const reads = sent.filter((x) => x.cmd === 'fs.readRange')
    expect(reads.length).toBeGreaterThan(0)
    for (const r of reads) expect(r.params).toEqual(keepPointerRead(TASK_ROOT, 't-door'))
    expect(sent[0]!.cmd).toBe('fs.readRange')
    expect(sent.filter((x) => x.cmd === 'exec.run')).toHaveLength(1)
    expect(state.linkCalls).toEqual([])
  }, 30_000)

  it('a host the person turned off, or one not in the config, gets no door', async () => {
    state.hosts = { olddev: { enabled: false }, devbox: {} }
    expect(await doorDaemonLink('olddev')).toBeNull()
    state.hosts = { devbox: {} }
    expect(await doorDaemonLink('olddev')).toBeNull()
    expect(state.hostCalls).toBe(0)
  })
})

describe('wherever nothing ran through the door, the command goes on link() once', () => {
  const runsOnLinkOnce = async () => {
    expect(await execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door')).toMatchObject({ exitCode: 0, output: 'hi\n' })
    expect(sent).toEqual([])
    expect(linkSent.map((x) => x.cmd)).toEqual(['exec.run'])
    expect(state.linkCalls).toEqual(['olddev'])
  }
  beforeEach(() => { state.linkConn = viaLink })

  it('the host stops serving after the dial (403 not_callable), and its capabilities are asked again', async () => {
    state.onHostCall = async () => { if (state.hostCalls > 1) state.hostFlag = false }
    await runsOnLinkOnce()
    state.hostFlag = true
    state.onHostCall = null
    const calls = state.hostCalls
    expect(await doorDaemonLink('olddev')).not.toBeNull()
    expect(state.hostCalls, 'the door that stopped serving is asked its capabilities again, not read from the cache').toBe(calls + 1)
  }, 30_000)

  it('the host\'s service lost its daemon after the dial (503 no_daemon_link)', async () => {
    state.onHostCall = async () => { if (state.hostCalls > 1) state.noDaemon = true }
    await runsOnLinkOnce()
    expect(state.hostCalls).toBe(2)
  }, 30_000)

  it('the host refuses this machine\'s standing after the dial (403 not_permit_holder): a refusal, never link(), the slot free', async () => {
    state.onHostCall = async () => { if (state.hostCalls > 1) state.hostSeen = { permitNumber: 9, epoch: 0 } }
    const err = await refusal(execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door'))
    expect(err).toMatchObject({ status: 503, code: 'not_permitted', data: { nothingSent: true } })
    expect(err!.message).toContain('a newer leader stands here')
    expect(hostExecSlotsForTest()).toBe(0)
    expect(state.hostCalls).toBe(2)
    expect(sent).toEqual([])
    expect(linkSent).toEqual([])
    expect(state.linkCalls).toEqual([])
  }, 30_000)

  it('the fallback runs in the time the call has left: its send waits only what is left', async () => {
    const door = (await doorDaemonLink('olddev'))!
    // The host's service waits a while for its daemon, then says it has none.
    state.onHostCall = async () => { await new Promise((r) => setTimeout(r, 1_500)); state.noDaemon = true }
    const t0 = Date.now()
    await door.send('exec.read', { jobId: 'hx-1' }, 7_000)
    expect(linkSent.map((x) => x.cmd)).toEqual(['exec.read'])
    expect(linkSent[0]!.timeoutMs!).toBeLessThanOrEqual(7_000 - (Date.now() - t0) + 50)
    expect(linkSent[0]!.timeoutMs!).toBeLessThanOrEqual(5_600)
  }, 30_000)

  it('too little time left for the fallback: nothing is sent and no link is dialled', async () => {
    const door = (await doorDaemonLink('olddev'))!
    state.noDaemon = true
    const err = await door.send('exec.read', { jobId: 'hx-1' }, 3_000).catch((e: unknown) => e)
    expect(requestNotSent(err)).toBe(true)
    expect(String(err)).toContain('too little of the call\'s time is left')
    expect(state.linkCalls).toEqual([])
    expect(linkSent).toEqual([])
  }, 30_000)

  it('a slow daemon link dial is cut to the time left: nothing is sent, and the answer comes within the call\'s time', async () => {
    const door = (await doorDaemonLink('olddev'))!
    state.noDaemon = true
    // The dial takes ten minutes, longer than any test may run: only a dial cut to the time left returns.
    state.linkDelayMs = 600_000
    const err = await door.send('exec.read', { jobId: 'hx-1' }, 8_000).catch((e: unknown) => e)
    expect(requestNotSent(err)).toBe(true)
    expect(linkSent).toEqual([])
  }, 30_000)

  it('the capabilities call times out: the dial gives link()', async () => {
    _setDoorStandingForTesting(async () => state.standing, { capsMs: 200 })
    state.onHostCall = async () => { state.onHostCall = null; await new Promise((r) => setTimeout(r, 1_000)) }
    await runsOnLinkOnce()
    expect(state.hostCalls).toBe(1)
  }, 30_000)

  it('the frame could not be sent (HostRequestNotSent)', async () => {
    state.notSent = doorDaemonPath('exec.run')
    await runsOnLinkOnce()
    expect(state.notSent).toBeNull()
  }, 30_000)

  it('a run whose door and daemon link both carried nothing frees its slot and names no job', async () => {
    state.linkConn = null
    state.onHostCall = async () => { if (state.hostCalls > 1) state.noDaemon = true }
    const err = await refusal(execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door'))
    expect(err).toMatchObject({ status: 503, code: 'host_offline', data: { nothingSent: true } })
    expect(err!.data.jobId).toBeUndefined()
    expect(err!.message).toContain('Nothing was sent there')
    expect(hostExecSlotsForTest(), 'the run\'s slot is free').toBe(0)
    expect(sent).toEqual([])
    expect(state.linkCalls).toEqual(['olddev'])
  }, 30_000)

  it('a 504 or a 502 (the host may be running it) never goes again', async () => {
    const door = (await doorDaemonLink('olddev'))!
    onRead = 'hang'
    const late = await door.send('exec.read', { jobId: 'hx-1' }, 2_000).catch((e: unknown) => e)
    // The host's 504 came within the call's own time (its daemon got the call's time less the way
    // back): the host's own words, never this side's "the host did not answer" at the call's end.
    expect(String(late)).toContain('this host\'s Walnut server did not answer exec.read')
    expect(linkFailureKind(late)).toBe('lost')
    onRead = 'fail'
    const failed = await door.send('exec.read', { jobId: 'hx-1' }, 2_000).catch((e: unknown) => e)
    expect(String(failed)).toContain('the daemon link closed under it')
    expect(sent.map((x) => x.cmd)).toEqual(['exec.read', 'exec.read'])
    expect(linkSent).toEqual([])
    expect(state.linkCalls).toEqual([])
  }, 30_000)
})

describe('the facts probe and the host profile refresh', () => {
  it('a door that carried nothing and no daemon link read as a host away (502 host_offline), a machine that may not act is refused (409), never a 500', async () => {
    const express = (await import('express')).default
    const { transferV1Router } = await import('../../../src/web/routes/transfer-v1.js')
    const app = express()
    app.use(express.json())
    app.use(transferV1Router)
    const srv = app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => srv.once('listening', () => r()))
    const refresh = async () => {
      const r = await fetch(`http://127.0.0.1:${(srv.address() as { port: number }).port}/hosts/olddev/profile`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refresh: true }) })
      return { status: r.status, body: await r.text() }
    }
    try {
      state.onHostCall = async () => { if (state.hostCalls > 1) state.noDaemon = true }
      await expect(probeHostFacts('olddev')).rejects.toBeInstanceOf(TransferHostOfflineError)
      state.noDaemon = false
      state.hostCalls = 0
      const away = await refresh()
      expect(away.status, away.body).toBe(502)
      expect(away.body).toContain('host_offline')
      state.standing = { standing: state.standing!.standing, acts: false }
      const mayNot = await refresh()
      expect(mayNot.status, mayNot.body).toBe(409)
      expect(mayNot.body).toContain('not_permit_holder')
      expect(sent).toEqual([])
    } finally {
      srv.close()
    }
  }, 30_000)
})

describe('which socket, and when not the door at all', () => {
  it('with a daemon link up the door is never asked', async () => {
    state.linkConn = viaLink
    setPooledConnectionForTest('olddev', viaLink as unknown as DaemonConnection)
    expect(await execOnHost({ host: 'olddev', command: 'echo hi' }, 's-door')).toMatchObject({ exitCode: 0 })
    expect(await probeHostFacts('olddev')).toMatchObject({ os: 'linux' })
    expect(linkSent.map((x) => x.cmd)).toEqual(['exec.run', 'host.facts'])
    expect(state.hostCalls).toBe(0)
    expect(sent).toEqual([])
  }, 30_000)

  it('a host that dialed again is reached on its new socket by a door link taken before', async () => {
    const door = (await doorDaemonLink('olddev'))!
    await dialAgain()
    expect(await door.send('exec.read', { jobId: 'hx-1' }, 5_000)).toMatchObject({ ok: true, jobId: 'hx-1' })
    expect(sent.map((x) => x.cmd)).toEqual(['exec.read'])
    expect(state.linkCalls).toEqual([])
  }, 30_000)
})
