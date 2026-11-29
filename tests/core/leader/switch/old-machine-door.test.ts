/**
 * The guard: a host configured only by the leader switch reaches the new leader's door, with no
 * environment variable (docs/reference/leader-switch.md, "The old machine as a host"). Behind a router
 * the new leader cannot dial the old machine, so the switch gives the old machine a `transport: door`
 * row on it (nothing dials it there) and no config copy reaches the old machine's host service: the only
 * way in is that service dialing the new leader's door. Every piece here is the real one, in one process:
 *
 *   the old leader, before its handover   prepareOldMachineAsHost mints the old machine's credential
 *                                         (its record in auth.json, the leader data the final batch
 *                                         carries, and the host side on this machine) and
 *                                         oldMachineHostServiceSpec gives the host service its settings
 *   the new leader's promotion            the machine-facts step gives the old machine its door row
 *                                         (switch/machine-facts.ts), the config having none for it
 *   the new leader's door                 host-door.ts, letting in the keys leader-issue.ts
 *                                         configuredHostKeys names from the hosts rows, as the
 *                                         leader's boot reads them (leader-boot.ts readConfigured)
 *   the old machine's host service        a host replica program with no config copy and no
 *                                         WALNUT_HOST_RUNS_SESSIONS; its dialer (host-dialer.ts) is
 *                                         enabled by the same question host-boot.ts asks it
 *                                         (switch.ts hostRunsSessionsAnyNow), and it reads the
 *                                         credential file the old leader wrote
 *
 * It dials only once the switch's word is in its settings; the door lets it in under the switch's
 * host key; it dials again after the new leader's door restarts. The new leader's removal of hosts
 * gone from its config keeps that credential, and lets in no other machine that merely asks (no record,
 * or a record under a key nobody configured); the person turning that row off, or removing it, takes
 * the old machine out (its credential revoked with the row).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-old-machine-door'))
// The old machine's config copy: none (nothing reaches its daemon to send one), unless a test gives it one.
let configCopy: Record<string, unknown> | null = null
vi.mock('../../../../src/core/replication/kinds/config.js', async (orig) => ({
  ...(await orig<typeof import('../../../../src/core/replication/kinds/config.js')>()),
  readConfigCopy: async () => configCopy,
}))

import { WALNUT_HOME } from '../../../../src/constants.js'
import { _resetDeviceAuthForTesting } from '../../../../src/core/device-auth.js'
import { _resetAuthRateLimitForTesting } from '../../../../src/web/middleware/auth-rate-limit.js'
import { setMachineIdHomeForTest } from '../../../../src/core/machine-id.js'
import YAML from 'yaml'
import { _resetServerRoleForTesting, isHostReplicaProgram } from '../../../../src/core/server-role.js'
import { hostCredentialOf, mintHostCredential } from '../../../../src/core/session-channel/host-credentials.js'
import { handleHostDoorUpgrade, startHostDoor, verifyHostDoorUpgrade } from '../../../../src/core/session-channel/host-door.js'
import { startHostDialer, type HostDialer } from '../../../../src/core/session-channel/host-dialer.js'
import { configuredHostKeys, revokeHostsGone, setRevokeStandbySync } from '../../../../src/core/session-channel/leader-issue.js'
import { _resetServiceWordForTesting, hostRunsSessionsAnyNow, noteServiceSettings } from '../../../../src/core/session-channel/switch.js'
import { _resetDoorCallPrefixesForTesting } from '../../../../src/core/session-channel/door-calls.js'
import { oldMachineHostServiceSpec, prepareOldMachineAsHost } from '../../../../src/core/leader/switch/host-follow.js'
import { moveMachineFacts } from '../../../../src/core/leader/switch/machine-facts.js'
import { formerLeader, type FormerLeader } from '../../../../src/core/leader/former-leader.js'
import type { HostChannel } from '../../../../src/core/session-channel/channel.js'
import { doorHandshake } from '../../../helpers/host-door-client.js'

const OLD_MACHINE = 'old-mac-0001'
const WALNUT = 'feedbeef'.repeat(4)
const ROOT = path.resolve(import.meta.dirname, '../../../..')
const ENV_KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY', 'WALNUT_HOST_RUNS_SESSIONS'] as const
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))

let account = ''
let former: FormerLeader | null = null
let adopted: string[] = []
let server: http.Server | null = null
let stopDoor: (() => void) | null = null
let dialer: HostDialer | null = null

beforeAll(() => {
  // The old machine's host service: a host replica program, the switch on by no variable.
  for (const k of ENV_KEYS) delete process.env[k]
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = 'mac'
  _resetServerRoleForTesting()
})
afterAll(() => {
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k] }
  _resetServerRoleForTesting()
})
beforeEach(async () => {
  _resetDeviceAuthForTesting()
  _resetAuthRateLimitForTesting()
  _resetDoorCallPrefixesForTesting()
  _resetServiceWordForTesting()
  setRevokeStandbySync(async () => null)
  for (const f of ['auth.json', 'auth.json.bak', 'config.yaml']) await fsp.rm(path.join(WALNUT_HOME, f), { force: true })
  await fsp.rm(path.join(WALNUT_HOME, 'local'), { recursive: true, force: true })
  await fsp.rm(path.join(WALNUT_HOME, 'hosts'), { recursive: true, force: true })
  account = fs.mkdtempSync(path.join(os.tmpdir(), 'old-machine-door-acct-'))
  setMachineIdHomeForTest(account)
  former = null
  adopted = []
  configCopy = null
})
afterEach(async () => {
  dialer?.stop(); dialer = null
  await closeDoor()
  setRevokeStandbySync(null)
  setMachineIdHomeForTest(null)
  fs.rmSync(account, { recursive: true, force: true })
})

/** The promoted home's hosts rows now. */
const hostsNow = (): Record<string, Record<string, unknown>> => (YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')) as { hosts?: Record<string, Record<string, unknown>> } | null)?.hosts ?? {}
/** A person's edit of those rows (Remote Hosts). */
function editHosts(fn: (hosts: Record<string, Record<string, unknown>>) => void): void {
  const cfg = YAML.parse(fs.readFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'utf8')) as { hosts: Record<string, Record<string, unknown>> }
  fn(cfg.hosts)
  fs.writeFileSync(path.join(WALNUT_HOME, 'config.yaml'), YAML.stringify(cfg))
}
/** The keys the new leader's door lets in now, as its boot reads them (leader-boot.ts readConfigured). */
const doorKeys = () => configuredHostKeys(hostsNow() as never, former)

/** The new leader's real door on a loopback port (the same port again for a restart). */
async function openDoor(port = 0): Promise<string> {
  stopDoor = await startHostDoor({
    walnutId: async () => WALNUT,
    standing: () => ({ pair: { permitNumber: 5, epoch: 0 }, holder: 'new-leader' }),
    configured: (k) => doorKeys().has(k),
    adopt: (hostKey) => { adopted.push(hostKey); return true },
    log: () => {},
  })
  server = http.createServer()
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://x')
    void handleHostDoorUpgrade(req, socket, head, { verify: async () => verifyHostDoorUpgrade(url, req) })
  })
  await new Promise<void>((r) => server!.listen(port, '127.0.0.1', () => r()))
  return `ws://127.0.0.1:${(server.address() as { port: number }).port}/host-door`
}
async function closeDoor(): Promise<void> {
  stopDoor?.(); stopDoor = null
  server?.closeAllConnections?.()
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server = null
}

/** The old machine's service's channel: its dialer attaches only after a good welcome. */
const channel = { attach: () => ({ onFrame: () => {}, onClose: () => {} }) } as unknown as HostChannel

/** What the old leader and the switch leave before the old machine dials: its credential, the service's settings, the record. */
async function theSwitchRan(doorUrl: string, o: { dialLeaderDoor?: boolean } = {}): Promise<Record<string, unknown>> {
  const prepared = await prepareOldMachineAsHost({ walnutId: WALNUT, machineId: OLD_MACHINE, hostKey: 'mac', doors: [doorUrl], standing: { permitNumber: 4, epoch: 0 }, thisMachine: async () => OLD_MACHINE })
  expect(prepared.ok, prepared.ok ? '' : prepared.why).toBe(true)
  const base = fs.mkdtempSync(path.join(account, 'svc-'))
  // The new leader opens its door (host-follow.ts newLeaderOpensItsDoor): the service is told to dial it.
  const spec = await oldMachineHostServiceSpec({ home: path.join(base, 'home'), walnutId: WALNUT, hostKey: 'mac', port: 41_002, dirs: { dataDir: path.join(base, 'data'), logFile: path.join(base, 'server.log'), runDir: path.join(base, 'run') }, program: { command: '/bin/true', prefix: [] }, dialLeaderDoor: o.dialLeaderDoor ?? true })
  // The promotion on the new leader: its config (the old leader's, carried) has no row for the old machine, and gets its door row.
  fs.writeFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'hosts:\n  devbox:\n    hostname: devbox.example.invalid\n')
  expect(moveMachineFacts(WALNUT_HOME, 'sw-1', { oldMachine: 'mac', newMachine: 'devbox' }).addedRow).toBe('mac')
  expect(hostsNow().mac).toMatchObject({ transport: 'door' })
  former = await formerLeader(WALNUT_HOME)
  return spec.settings as Record<string, unknown>
}

/** The old machine's service's dialer, enabled as host-boot.ts enables it. */
function oldMachineDialer(): HostDialer {
  return startHostDialer({
    walnutId: WALNUT, machineId: async () => OLD_MACHINE, enabled: hostRunsSessionsAnyNow,
    channel: () => channel, routes: () => null, seenPermit: () => ({ permitNumber: 0, epoch: 0 }),
    backoffMs: () => 50, idleRecheckMs: 100,
  })
}

describe('the old machine\'s host service, configured only by the switch, dials the new leader\'s door', () => {
  it('with no environment variable: on the switch\'s word only, let in under the switch\'s host key, and again after the door restarts', async () => {
    expect(process.env.WALNUT_HOST_RUNS_SESSIONS).toBeUndefined()
    expect(isHostReplicaProgram()).toBe(true)
    const url = await openDoor()
    const port = Number(new URL(url).port)
    const settings = await theSwitchRan(url)
    // The new leader keeps that credential when it drops the hosts gone from its config (its first boot does that).
    expect(await revokeHostsGone(doorKeys())).toEqual([])
    expect(await hostCredentialOf(OLD_MACHINE)).toMatchObject({ hostKey: 'mac' })
    // Before the word: no copy here, so the switch reads off and nothing dials.
    dialer = oldMachineDialer()
    await new Promise((r) => setTimeout(r, 400))
    expect(adopted).toEqual([])
    expect(dialer.linked()).toBe(false)
    // The view of its settings says it (replica/leader-switch-settings.ts hands it over).
    noteServiceSettings(settings)
    await vi.waitFor(() => expect(adopted).toEqual(['mac']), { timeout: 10_000 })
    await vi.waitFor(() => expect(dialer!.linked()).toBe(true))
    // The new leader restarts: its door goes, and comes back on the same address.
    await closeDoor()
    await vi.waitFor(() => expect(dialer!.linked()).toBe(false), { timeout: 10_000 })
    await openDoor(port)
    await vi.waitFor(() => expect(adopted).toEqual(['mac', 'mac']), { timeout: 10_000 })
  }, 40_000)

  it('a handover while the door was closed: it does not dial once the door opens, nor after its service starts again; a link of the new leader\'s own does it (its config copy), or the switch\'s word', async () => {
    const url = await openDoor()
    // The handover found the new leader's door closed (host-follow.ts newLeaderOpensItsDoor false): no word to dial.
    const settings = await theSwitchRan(url, { dialLeaderDoor: false })
    expect(settings).not.toHaveProperty('dialLeaderDoor')
    // Later the new leader turns sessions on its hosts on and its door is open: its own config, which this host never reads.
    fs.appendFileSync(path.join(WALNUT_HOME, 'config.yaml'), 'experimental:\n  host_runs_sessions: true\n')
    dialer = oldMachineDialer()
    noteServiceSettings(settings)
    await new Promise((r) => setTimeout(r, 500))
    expect(adopted).toEqual([])
    expect(dialer.linked()).toBe(false)
    // Its service starts again (a restart, a reboot): the same spec, the same settings, still nothing dials.
    dialer.stop()
    _resetServiceWordForTesting()
    dialer = oldMachineDialer()
    noteServiceSettings(settings)
    await new Promise((r) => setTimeout(r, 500))
    expect(adopted).toEqual([])
    expect(await hostRunsSessionsAnyNow()).toBe(false)
    // A link of the new leader's own to it (a row it can dial in place of the door row) brings its config copy, and the copy decides.
    configCopy = { version: 1, experimental: { host_runs_sessions: true } }
    await vi.waitFor(() => expect(adopted).toEqual(['mac']), { timeout: 10_000 })
    // Without that link, only the switch's word does (a handover from this machine with the door open).
    dialer.stop()
    configCopy = null
    _resetServiceWordForTesting()
    dialer = oldMachineDialer()
    noteServiceSettings({ ...settings, dialLeaderDoor: true })
    await vi.waitFor(() => expect(adopted).toEqual(['mac', 'mac']), { timeout: 10_000 })
  }, 40_000)

  it('the new leader lets in no other machine that merely asks; the row turned off, or removed, takes the old machine out', async () => {
    const url = await openDoor()
    await theSwitchRan(url)
    // A machine with no record, and one whose record names a key nobody configured: unknown at the door.
    expect((await doorHandshake(url, { walnutId: WALNUT, machineId: 'stranger-0002' })).code).toBe(4004)
    const stray = await mintHostCredential({ machineId: 'stranger-0003', walnutId: WALNUT, hostKey: 'stray' })
    expect((await doorHandshake(url, { walnutId: WALNUT, machineId: 'stranger-0003', verifyKey: stray.verifyKey })).code).toBe(4004)
    // ...and its record goes with the hosts gone from the config, while the old machine's stays.
    expect(await revokeHostsGone(doorKeys())).toEqual(['stranger-0003'])
    expect(await hostCredentialOf(OLD_MACHINE)).not.toBeNull()
    // The switch's record alone lets nothing in: only the row does.
    expect(configuredHostKeys({ devbox: {} } as never, former).has('mac')).toBe(false)
    // The person turns the old machine's row off: it is let in no more.
    editHosts((h) => { h.mac!.enabled = false })
    expect(doorKeys().has('mac')).toBe(false)
    const cred = JSON.parse(fs.readFileSync(path.join(account, '.local', 'state', 'open-walnut', 'host-credentials', `${WALNUT}.json`), 'utf8')) as { verifyKey: string }
    expect((await doorHandshake(url, { walnutId: WALNUT, machineId: OLD_MACHINE, verifyKey: cred.verifyKey })).code).toBe(4004)
    // On again, then removed: its credential goes with the row, and the switch never writes the row again.
    editHosts((h) => { h.mac!.enabled = true })
    expect(doorKeys().has('mac')).toBe(true)
    editHosts((h) => { delete h.mac })
    expect(moveMachineFacts(WALNUT_HOME, 'sw-1', { oldMachine: 'mac', newMachine: 'devbox' }).alreadyDone).toBe(true)
    expect(hostsNow().mac).toBeUndefined()
    expect(await revokeHostsGone(doorKeys())).toEqual([OLD_MACHINE])
    expect(await hostCredentialOf(OLD_MACHINE)).toBeNull()
  }, 20_000)

  it('the boots wire it: host-boot.ts\'s dialer asks the same question and dials at the word, and the leader\'s boot reads the hosts rows', () => {
    const boot = fs.readFileSync(path.join(ROOT, 'src/core/session-channel/host-boot.ts'), 'utf8')
    expect(boot).toMatch(/startHostDialer\(\{\s*walnutId: o\.walnutId, machineId: readMachineId, enabled: hostRunsSessionsAnyNow,/)
    expect(boot).toMatch(/onServiceWordChanged\(\(\) => dialer\.poke\(\)\)/)
    expect(boot).toMatch(/routes = createHostSessionRoutes\(\{\s*enabled: hostRunsSessionsAnyNow,/)
    const leader = fs.readFileSync(path.join(ROOT, 'src/core/session-channel/leader-boot.ts'), 'utf8')
    expect(leader).toMatch(/issue\.configuredHostKeys\(\(await getConfig\(\)\)\.hosts, await formerLeader\(\)\)/)
    // The door, the issuer and the removal of gone hosts all read that one set.
    expect(leader).toMatch(/configured: isConfigured,[^]*?configured: isConfigured,/)
    expect(leader).toMatch(/issue\.revokeHostsGone\(now\)/)
  })
})
