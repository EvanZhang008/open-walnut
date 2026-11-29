/**
 * The guard of F1: what the switch really writes on the old machine makes its one Walnut service serve
 * and dial the new leader's door, with no environment variable (docs/reference/leader-switch.md, "The old
 * machine as a host"). Every piece is the real one:
 *
 *   the spec    configureOldMachineHostService over the old leader's own socket to a REAL daemon twin,
 *               kept under the new leader's home (host-server-other-home-v1)
 *   the mode    the switch's service role step as source-job.ts runs it on the old machine
 *               (applyServiceRole, role replica on the new leader's home, through setServiceRole)
 *   the start   service-entry.ts decideServiceEntry on that install root: `serve`, on that home, with
 *               the spec's token, and no WALNUT_HOST_RUNS_SESSIONS
 *   the word    the daemon answers that follower's hello with the switch's settings (follower-entry-core.ts)
 *   the dial    those settings turn the host's switch on (switch.ts noteServiceSettings, the question
 *               followHostSwitch and host-boot.ts's dialer ask) and the real dialer is let in at the new
 *               leader's real door under the switch's host key
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-old-machine-serve'))

import { _resetDeviceAuthForTesting } from '../../../../src/core/device-auth.js'
import { _resetAuthRateLimitForTesting } from '../../../../src/web/middleware/auth-rate-limit.js'
import { setMachineIdHomeForTest } from '../../../../src/core/machine-id.js'
import { _resetServerRoleForTesting } from '../../../../src/core/server-role.js'
import { handleHostDoorUpgrade, startHostDoor, verifyHostDoorUpgrade } from '../../../../src/core/session-channel/host-door.js'
import { startHostDialer, type HostDialer } from '../../../../src/core/session-channel/host-dialer.js'
import { _resetServiceWordForTesting, hostRunsSessionsAnyNow, noteServiceSettings } from '../../../../src/core/session-channel/switch.js'
import { configureOldMachineHostService, prepareOldMachineAsHost } from '../../../../src/core/leader/switch/host-follow.js'
import { applyServiceRole } from '../../../../src/core/leader/switch/service-role.js'
import { setServiceRole } from '../../../../src/binary/service-mode.js'
import { decideServiceEntry } from '../../../../src/binary/service-entry.js'
import type { HostChannel } from '../../../../src/core/session-channel/channel.js'
import { bootStandbyTwin, type StandbyTwin } from '../../standby/twin-link.js'
import { testBun } from '../../../helpers/bun-runtime.js'

const BUN = testBun()
const OLD_MACHINE = 'old-mac-0001'
const WALNUT = 'feedbeef'.repeat(4)
const ENV_KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY', 'WALNUT_HOST_RUNS_SESSIONS'] as const
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))

describe.skipIf(!BUN)('the switch\'s spec and mode alone make the old machine\'s service serve and dial', () => {
  let dir = ''
  let account = ''
  let twin: StandbyTwin
  let server: http.Server | null = null
  let stopDoor: (() => void) | null = null
  let dialer: HostDialer | null = null
  const adopted: string[] = []

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-machine-serve-'))
    twin = await bootStandbyTwin(dir, BUN!)
  }, 90_000)
  afterAll(async () => {
    await twin?.stop()
    for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k] }
    _resetServerRoleForTesting()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  afterEach(async () => {
    dialer?.stop(); dialer = null
    stopDoor?.(); stopDoor = null
    server?.closeAllConnections?.()
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
    server = null
    setMachineIdHomeForTest(null)
  })

  /** The new leader's real door, letting in the switch's host key (machine-facts.ts gives it the row). */
  async function openDoor(): Promise<string> {
    stopDoor = await startHostDoor({
      walnutId: async () => WALNUT,
      standing: () => ({ pair: { permitNumber: 5, epoch: 0 }, holder: 'new-leader' }),
      configured: (k) => k === 'mac',
      adopt: (hostKey) => { adopted.push(hostKey); return true },
      log: () => {},
    })
    server = http.createServer()
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://x')
      void handleHostDoorUpgrade(req, socket, head, { verify: async () => verifyHostDoorUpgrade(url, req) })
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
    return `ws://127.0.0.1:${(server.address() as { port: number }).port}/host-door`
  }

  it('the spec under the new leader\'s home and the replica role on it: serve, the switch\'s word in its hello, the dialer let in', async () => {
    _resetDeviceAuthForTesting()
    _resetAuthRateLimitForTesting()
    _resetServiceWordForTesting()
    account = fs.mkdtempSync(path.join(dir, 'acct-'))
    setMachineIdHomeForTest(account)
    const oldHome = fs.mkdtempSync(path.join(dir, 'old-home-'))
    const newHome = path.join(dir, 'new-home')
    // The old leader's server: its socket speaks for its home on this machine's daemon.
    twin.drop()
    const link = await twin.connect()
    expect((await link.send('leader.configure', { home: oldHome, walnutId: WALNUT, backup: false }, 10_000)).ok).toBe(true)
    const daemon = { send: (cmd: string, p: Record<string, unknown>, ms?: number) => link.send(cmd, p, ms) as Promise<Record<string, unknown>>, hasCapability: (n: string) => link.hasCapability!(n) }
    // Before its handover: the credential, then the host service for the new leader's home, told to dial its door.
    const url = await openDoor()
    const prepared = await prepareOldMachineAsHost({ walnutId: WALNUT, machineId: OLD_MACHINE, hostKey: 'mac', doors: [url], standing: { permitNumber: 4, epoch: 0 }, thisMachine: async () => OLD_MACHINE })
    expect(prepared.ok, prepared.ok ? '' : prepared.why).toBe(true)
    const svc = path.join(dir, 'svc')
    const configured = await configureOldMachineHostService({
      daemon, home: oldHome, leaderHome: newHome, walnutId: WALNUT, hostKey: 'mac', port: 41_401, doors: [url], dialLeaderDoor: true,
      dirs: { dataDir: path.join(svc, 'data'), logFile: path.join(svc, 'logs', 'server.log'), runDir: path.join(svc, 'run') },
      program: { command: '/bin/sh', prefix: ['-c', 'exec sleep 600', 'walnut'] },
    })
    expect(configured.ok, configured.ok ? '' : configured.why).toBe(true)
    // After the hand-off, the switch's service role for this machine (source-job.ts), on this daemon's install root.
    const root = path.join(dir, 'daemon')
    fs.mkdirSync(path.join(root, 'launcher'), { recursive: true })
    fs.writeFileSync(path.join(root, 'launcher', 'state'), `current=${process.execPath}\n`)
    const role = await applyServiceRole({
      want: { role: 'replica', home: newHome, walnutId: WALNUT }, switchId: 'sw-1', record: () => {},
      set: async (r) => ({ changed: setServiceRole(root, { role: r.role, home: r.home, walnutId: r.walnutId }).changed }),
    })
    expect(role, role.why).toMatchObject({ set: true })
    // The launcher's next start of this machine's one Walnut service.
    const decided = decideServiceEntry({ WALNUT_DAEMON_STATE_DIR: root, WALNUT_DAEMON_DIR: path.join(dir, 'runtime'), WALNUT_LAUNCHER_DIR: path.join(root, 'launcher') }, process.execPath)
    expect(decided.kind, 'why' in decided ? decided.why : '').toBe('serve')
    if (decided.kind !== 'serve') return
    expect(decided.home).toBe(newHome)
    expect(decided.serverEnv).toMatchObject({ WALNUT_ROLE: 'replica', WALNUT_LEADER_HOME: newHome, WALNUT_WALNUT_ID: WALNUT, WALNUT_HOST_KEY: 'mac' })
    expect(decided.serverEnv.WALNUT_HOST_RUNS_SESSIONS).toBeUndefined()
    // Its follower link: the daemon knows that home's server by its token and tells it the switch's word.
    twin.drop()
    const seat = await twin.connect()
    const hello = await seat.send('follower.hello', { home: decided.home, walnutId: decided.serverEnv.WALNUT_WALNUT_ID, token: decided.serverEnv.WALNUT_FOLLOWER_TOKEN }, 10_000) as { ok?: boolean; error?: string; settings?: Record<string, unknown>; walnutId?: string }
    expect(hello.ok, hello.error).toBe(true)
    expect(hello).toMatchObject({ walnutId: WALNUT, settings: { dialLeaderDoor: true } })
    // The service with the spec's environment: its dialer asks the switch, which only the word turns on.
    for (const k of ENV_KEYS) delete process.env[k]
    for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY'] as const) if (decided.serverEnv[k] !== undefined) process.env[k] = decided.serverEnv[k]
    _resetServerRoleForTesting()
    dialer = startHostDialer({
      walnutId: WALNUT, machineId: async () => OLD_MACHINE, enabled: hostRunsSessionsAnyNow,
      channel: () => ({ attach: () => ({ onFrame: () => {}, onClose: () => {} }) }) as unknown as HostChannel,
      routes: () => null, seenPermit: () => ({ permitNumber: 0, epoch: 0 }), backoffMs: () => 50, idleRecheckMs: 100,
    })
    await new Promise((r) => setTimeout(r, 300))
    expect(adopted).toEqual([])
    noteServiceSettings(hello.settings)
    expect(await hostRunsSessionsAnyNow()).toBe(true)
    await vi.waitFor(() => expect(adopted).toEqual(['mac']), { timeout: 10_000 })
  }, 90_000)
})
