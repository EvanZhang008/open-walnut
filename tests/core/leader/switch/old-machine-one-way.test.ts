/**
 * The old leader's machine that the new leader reaches both ways at once (a cloud machine: its daemon
 * link is up, and its host service, told by the switch, dialed the new leader's door too). Every call
 * still goes ONE way, so no command and no session runs through both:
 *
 *   commands    a one-command feature (host_exec, host_http, host_mcp, the facts probe: door-daemon-link.ts
 *               linkOrDoor) takes the daemon link while it is up; the door's daemon route hears nothing.
 *               The door's daemon calls carry no session command at all (door-daemon.ts
 *               DOOR_DAEMON_COMMANDS): a start or a send framed to it is refused there, before its daemon.
 *   sessions    a session's calls ride the host's one session-channel link (leader-side.ts: the newer
 *               link wins, and a host-dialed one is never replaced by a dial of the leader's): with the
 *               door socket up, every call goes on it and no stream is opened through the daemon link;
 *               once that socket goes, the leader dials over the daemon link and the calls go there.
 *               Each call counted once, on exactly one way.
 *
 * Which side runs a session is its row's judge (old-machine-sessions-once.test.ts), and one CLI runs per
 * session id on a host whichever daemon asks (cli-owner-core.ts): this file is about the ways.
 *
 * MACHINE SAFETY: loopback sockets only; the daemon is a stand-in object, the home is this test's own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { WebSocketServer, type WebSocket } from '#ws'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-old-machine-one-way'))
vi.mock('../../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: { mac: { hostname: 'mac.walnut-net.invalid', transport: 'net', endpoint: 'a'.repeat(64) } }, experimental: { door_daemon_calls: true } }),
}))

import { WALNUT_HOME } from '../../../../src/constants.js'
import { _resetDeviceAuthForTesting } from '../../../../src/core/device-auth.js'
import { _resetAuthRateLimitForTesting } from '../../../../src/web/middleware/auth-rate-limit.js'
import { FactLog } from '../../../../src/core/session-channel/fact-log.js'
import { HostChannel, isChannelFrame } from '../../../../src/core/session-channel/channel.js'
import { createLeaderSide, type LeaderSide } from '../../../../src/core/session-channel/leader-side.js'
import { mintHostCredential } from '../../../../src/core/session-channel/host-credentials.js'
import { dialedHostCall, handleHostDoorUpgrade, startHostDoor, verifyHostDoorUpgrade } from '../../../../src/core/session-channel/host-door.js'
import { startHostDialer, type HostDialer } from '../../../../src/core/session-channel/host-dialer.js'
import { _resetDoorCallPrefixesForTesting } from '../../../../src/core/session-channel/door-calls.js'
import { DOOR_DAEMON_COMMANDS, doorCarries, doorDaemonPath, serveDoorDaemonCalls } from '../../../../src/core/session-channel/door-daemon.js'
import type { HostSessionRoutes } from '../../../../src/core/session-channel/host-routes.js'
import { _setDoorStandingForTesting, isDoorDaemonLink, linkOrDoor } from '../../../../src/core/hosts/door-daemon-link.js'
import { setPooledConnectionForTest, type DaemonConnection } from '../../../../src/providers/daemon-connection.js'
import { REVOKED_REFUSES_COMMANDS } from '../../../../src/providers/ephemeral-session-gate.js'

const MACHINE = 'c5'.repeat(16)
const WALNUT = 'feedface'.repeat(4)
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

/** Each way's count: the daemon link's streams by purpose, the door's session calls, the door's daemon calls. */
const ways = { streams: [] as string[], streamCalls: 0, doorCalls: 0, doorDaemonCalls: 0, daemonHeard: [] as string[], linkSent: [] as string[] }

let dir = ''
let log: FactLog
let channel: HostChannel
let side: LeaderSide | null = null
let daemonServer: http.Server | null = null
let doorServer: http.Server | null = null
let sockets: net.Socket[] = []
let stopDoor: (() => void) | null = null
let dialer: HostDialer | null = null
let undoDaemonCalls: (() => void) | null = null

beforeEach(async () => {
  _resetDeviceAuthForTesting()
  _resetAuthRateLimitForTesting()
  _resetDoorCallPrefixesForTesting()
  for (const f of ['auth.json', 'auth.json.bak']) await fsp.rm(path.join(WALNUT_HOME, f), { force: true })
  Object.assign(ways, { streams: [], streamCalls: 0, doorCalls: 0, doorDaemonCalls: 0, daemonHeard: [], linkSent: [] })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-machine-one-way-'))
  sockets = []
  log = await FactLog.open({ dir, walnutId: WALNUT, flushMs: 1, durable: false })
  channel = new HostChannel({ log, walnutId: WALNUT, hostId: 'mac', ownRows: async () => [{ claudeSessionId: 's1', taskId: 't', project: 'P', process_status: 'running', mode: 'default', host: 'mac', judge: 'host' } as never] })
  _setDoorStandingForTesting(async () => ({ standing: { machine: 'new-leader', holder: 'new-leader', permitNumber: 3, epoch: 0 }, acts: true }))
})
afterEach(async () => {
  side?.stop(); side = null
  undoDaemonCalls?.(); undoDaemonCalls = null
  dialer?.stop(); dialer = null
  stopDoor?.(); stopDoor = null
  setPooledConnectionForTest('mac', null)
  _setDoorStandingForTesting(null)
  await log.close().catch(() => {})
  for (const s of sockets) s.destroy()
  for (const srv of [daemonServer, doorServer]) { srv?.closeAllConnections?.(); await new Promise<void>((r) => (srv ? srv.close(() => r()) : r())) }
  daemonServer = doorServer = null
  fs.rmSync(dir, { recursive: true, force: true })
})

/** The old machine's server as its daemon link reaches it: its channel route, and its session calls answered `stream`. */
async function overTheDaemonLink(): Promise<number> {
  const wss = new WebSocketServer({ noServer: true })
  daemonServer = http.createServer((_req, res) => { ways.streamCalls++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, via: 'stream' })) })
  daemonServer.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      const h = channel.attach({ send: (f) => ws.send(JSON.stringify(f)), close: (why) => ws.close(1000, why) })
      ws.on('message', (d: Buffer) => { const f = JSON.parse(d.toString()); if (isChannelFrame(f)) h.onFrame(f) })
      ws.on('close', () => h.onClose())
    })
  })
  daemonServer.on('connection', (s) => sockets.push(s))
  await new Promise<void>((r) => daemonServer!.listen(0, '127.0.0.1', () => r()))
  return (daemonServer.address() as net.AddressInfo).port
}

/** The new leader's door (adopting into its leader side) and the old machine's service dialed into it. */
async function dialedIn(s: LeaderSide): Promise<void> {
  stopDoor = await startHostDoor({
    walnutId: async () => WALNUT,
    standing: () => ({ pair: { permitNumber: 3, epoch: 0 }, holder: 'new-leader', self: 'new-leader' }),
    configured: (k) => k === 'mac',
    adopt: (hostKey, sock) => s.adopt(hostKey, sock),
    log: () => {},
  })
  doorServer = http.createServer()
  doorServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://x')
    void handleHostDoorUpgrade(req, socket, head, { verify: () => verifyHostDoorUpgrade(url, req) })
  })
  await new Promise<void>((r) => doorServer!.listen(0, '127.0.0.1', () => r()))
  const url = `ws://127.0.0.1:${(doorServer.address() as { port: number }).port}/host-door`
  const { verifyKey } = await mintHostCredential({ machineId: MACHINE, walnutId: WALNUT, hostKey: 'mac' })
  // The host's half of the door's daemon calls, with a daemon that would answer anything it is sent.
  undoDaemonCalls = serveDoorDaemonCalls({
    enabled: async () => { ways.doorDaemonCalls++; return true }, seenPermit: () => ({ permitNumber: 0, epoch: 0 }),
    daemon: async () => ({ send: async (cmd: string) => { ways.daemonHeard.push(cmd); return { ok: true } }, capabilityList: () => ['host-exec-v1'], taskDirRoot: null }),
    homeDir: () => dir, graceMs: 50,
  })
  // Its session routes, as host-routes.ts answers a call frame: counted, answered `door`.
  const routes = { call: async () => { ways.doorCalls++; return { status: 200, body: { ok: true, via: 'door' } } }, handle: () => false, upgrade: () => false, close: () => {} } as unknown as HostSessionRoutes
  dialer = startHostDialer({
    walnutId: WALNUT, machineId: async () => MACHINE, enabled: async () => true,
    channel: () => channel, routes: () => routes, seenPermit: () => ({ permitNumber: 0, epoch: 0 }),
    readCredential: async () => ({ v: 2, walnutId: WALNUT, machineId: MACHINE, verifyKey, doors: [url], permit: { permitNumber: 0, epoch: 0 }, issuedAt: new Date().toISOString() }),
    backoffMs: () => 50, idleRecheckMs: 1_000, keepDoors: async () => 'same',
  })
  await vi.waitFor(() => expect(dialedHostCall('mac')).not.toBeNull(), { timeout: 10_000 })
}

function leaderSide(port: number): LeaderSide {
  let cursor: unknown = null
  return createLeaderSide({
    walnutId: async () => WALNUT,
    permit: () => ({ permitNumber: 3, epoch: 0 }),
    switchNow: async () => () => true,
    openStream: async (_host, purpose) => { ways.streams.push(purpose); return net.connect(port, '127.0.0.1') },
    applyBatch: async (b) => { cursor = b.cursor; return { written: b.rows.map((r) => r.sid), skipped: [] } },
    loadCursor: async () => cursor as never,
    emit: () => {}, noteLive: () => {}, noteRename: () => {}, noteHostJudged: () => {},
    ownerOf: () => 'mac',
    backoffMs: () => 20,
    log: () => {},
  })
}

/** The old machine's daemon over its daemon link (the pool's connection, up). */
const daemonLink = {
  host: 'mac', connected: true, capabilitiesKnown: true, taskDirRoot: null,
  hasCapability: () => true, capabilityList: () => ['host-exec-v1'],
  send: async (cmd: string) => { ways.linkSent.push(cmd); return { ok: true } },
}

describe('the old machine reached both ways: one way per call', () => {
  it('commands take the daemon link while it is up; the door carries no session command at all', async () => {
    const port = await overTheDaemonLink()
    side = leaderSide(port)
    await dialedIn(side)
    setPooledConnectionForTest('mac', daemonLink as unknown as DaemonConnection)
    const conn = await linkOrDoor('mac')
    expect(isDoorDaemonLink(conn)).toBe(false)
    await conn.send('exec.run', { command: 'echo hi' })
    expect(ways.linkSent).toEqual(['exec.run'])
    expect(ways.doorDaemonCalls).toBe(0)
    // No command that starts or drives a session is one the door's daemon calls carry...
    const sessionCommands = [...REVOKED_REFUSES_COMMANDS, 'send', 'sendRaw', 'interrupt', 'stop', 'kill', 'acpSend', 'acpCancel', 'setMode']
    for (const cmd of sessionCommands) {
      expect(Object.hasOwn(DOOR_DAEMON_COMMANDS, cmd), cmd).toBe(false)
      expect(doorCarries(cmd, {}, null), cmd).toBe(false)
    }
    // ...and the host refuses one framed to it anyway, before its daemon hears anything.
    const call = dialedHostCall('mac')!
    for (const cmd of ['start', 'send', 'bridgeResume']) {
      const r = await call('POST', doorDaemonPath(cmd), { params: { sessionId: 's1' }, timeoutMs: 1_000, standing: { machine: 'new-leader', holder: 'new-leader', permitNumber: 3, epoch: 0 }, enabled: true }, 5_000)
      expect(r.status, cmd).toBe(403)
      expect((r.body as { error?: string }).error, cmd).toBe('not_callable')
    }
    expect(ways.daemonHeard).toEqual([])
  }, 30_000)

  it('a session\'s calls ride the one channel link: the door while its socket is up, then the daemon link; never both', async () => {
    const port = await overTheDaemonLink()
    side = leaderSide(port)
    // The daemon link is up and the host judges its sessions: the leader dials its channel over it.
    await side.noteHost('mac', { connected: true, judges: true })
    await vi.waitFor(() => expect(side!.linkKind('mac')).toBe('leader-dialed'))
    // The old machine's service dials the door too: that socket is the link now, the leader-dialed one closed.
    await dialedIn(side)
    await vi.waitFor(() => expect(side!.linkKind('mac')).toBe('host-dialed'))
    const streamsBefore = ways.streams.length
    for (let i = 0; i < 3; i++) expect(await side.sendToHost('mac', { sessionId: 's1', message: `m${i}` })).toMatchObject({ ok: true, via: 'door' })
    expect(ways.doorCalls).toBe(3)
    expect(ways.streamCalls).toBe(0)
    // Whatever the daemon link does meanwhile, nothing is dialed or streamed while the door socket is up.
    await side.noteHost('mac', { connected: false, judges: false })
    await side.noteHost('mac', { connected: true, judges: true })
    await tick(100)
    expect(ways.streams.slice(streamsBefore)).toEqual([])
    expect(side.linkKind('mac')).toBe('host-dialed')
    // The door socket goes: the leader dials over the daemon link, and the calls go there only.
    dialer!.stop(); dialer = null
    await vi.waitFor(() => expect(side!.linkKind('mac')).toBe('leader-dialed'), { timeout: 10_000 })
    expect(await side.sendToHost('mac', { sessionId: 's1', message: 'after' })).toMatchObject({ ok: true, via: 'stream' })
    expect(ways.streamCalls).toBe(1)
    expect(ways.doorCalls).toBe(3)
    expect(ways.streams.filter((p) => p === 'session-call')).toHaveLength(1)
  }, 30_000)
})
