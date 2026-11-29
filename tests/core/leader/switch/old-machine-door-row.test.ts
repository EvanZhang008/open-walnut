/**
 * The old leader's machine, reached only through its door after a switch, on the row the switch gave it
 * (switch/machine-facts.ts: `transport: door`, hosts/link.ts DOOR_TRANSPORT). The new leader's config is
 * the promoted home's, as the real step leaves it; everything else is real but the daemon at the far end:
 * the leader's door (host-door.ts) on a loopback port, the old machine's dialer (host-dialer.ts) with
 * the credential its machine was issued under the switch's host key, the host's door daemon answer
 * (door-daemon.ts), the leader's DoorDaemonLink, link.ts itself, and host_exec through its own entry.
 *
 *   - with door_daemon_calls on, host_exec on the old machine runs on its daemon through the door,
 *     its answer the daemon's, and no daemon link is dialled (link.ts refuses a door row before any dial:
 *     a `no-link` failure, no SSH, no connection made);
 *   - with door_daemon_calls off, the same call gets that refusal (nothing ran anywhere), as a host
 *     whose daemon link is down;
 *   - the person turns the row off: the door is not used, and link() refuses it as any host turned off.
 *
 * MACHINE SAFETY: loopback sockets only; the daemon is a stand-in object, the config and the grants are
 * this test's own (a temp home).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-old-machine-door-row'))

const state = vi.hoisted(() => ({
  hosts: {} as Record<string, Record<string, unknown>>,
  doorCalls: true,
  /** Every host the daemon pool was asked to dial. */
  dials: [] as string[],
}))
vi.mock('../../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: state.hosts, experimental: { door_daemon_calls: state.doorCalls } }),
}))
// The pool as it is, but no connection is ever made here: a dial is only counted.
vi.mock('../../../../src/providers/daemon-connection.js', async (orig) => ({
  ...(await orig<typeof import('../../../../src/providers/daemon-connection.js')>()),
  getDaemonConnection: async (host: string) => { state.dials.push(host); throw new Error('no daemon link in this test') },
}))
// The caller: a task's session on devbox (one of the user's own hosts, so a run makes the own-host grant).
vi.mock('../../../../src/core/sessions/session-send-core.js', () => ({ resolveCaller: async () => ({ kind: 'session', record: { taskId: 't-door', claudeSessionId: 's-door', host: 'devbox' } }) }))
vi.mock('../../../../src/core/task-manager.js', () => ({ getTask: async () => ({ title: 'Door task' }) }))
vi.mock('../../../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: (h: string) => h }))
vi.mock('../../../../src/core/hosts/joined-twins.js', () => ({ joinedAliasOf: () => () => null, foundTwinAliasOf: () => () => null }))
vi.mock('../../../../src/core/hosts/host-exec-prompts.js', () => ({ promptRefusal: async () => null }))
vi.mock('../../../../src/core/browser-control/agent-actions.js', () => ({ noteHostAction: () => {} }))

import { WALNUT_HOME } from '../../../../src/constants.js'
import { _resetDeviceAuthForTesting } from '../../../../src/core/device-auth.js'
import { _resetAuthRateLimitForTesting } from '../../../../src/web/middleware/auth-rate-limit.js'
import { mintHostCredential } from '../../../../src/core/session-channel/host-credentials.js'
import { dialedHostCall, handleHostDoorUpgrade, startHostDoor, verifyHostDoorUpgrade } from '../../../../src/core/session-channel/host-door.js'
import { startHostDialer, type HostDialer } from '../../../../src/core/session-channel/host-dialer.js'
import { _resetDoorCallPrefixesForTesting } from '../../../../src/core/session-channel/door-calls.js'
import { serveDoorDaemonCalls } from '../../../../src/core/session-channel/door-daemon.js'
import { configuredHostKeys } from '../../../../src/core/session-channel/leader-issue.js'
import type { HostChannel } from '../../../../src/core/session-channel/channel.js'
import { _setDoorStandingForTesting } from '../../../../src/core/hosts/door-daemon-link.js'
import { execOnHost, resetHostExecForTest } from '../../../../src/core/hosts/host-exec.js'
import { resetHostJobsForTest } from '../../../../src/core/hosts/host-exec-jobs.js'
import { DoorOnlyHostError, link, resetLinkTargetsForTest, UnknownHostError } from '../../../../src/core/hosts/link.js'
import { linkFailureKind } from '../../../../src/providers/link-failure.js'
import { moveMachineFacts } from '../../../../src/core/leader/switch/machine-facts.js'
import * as grants from '../../../../src/core/hosts/exec-grants.js'

const MACHINE = 'c9'.repeat(16)
const WALNUT = 'feedface'.repeat(4)
const CAPS = ['host-exec-v1', 'host-exec-v2']

/** The old machine's daemon at the far end of its door: what it was sent. */
const sent: string[] = []
const daemon = {
  send: async (cmd: string, params: Record<string, unknown>) => {
    sent.push(cmd)
    return cmd === 'exec.run' ? { ok: true, jobId: params.jobId, running: false, exitCode: 0, output: 'hi\n', cwd: '/home/neutral', outputBytes: 3 } : { ok: false, error: `unexpected ${cmd}` }
  },
  capabilityList: () => CAPS,
  taskDirRoot: null,
}

let tmp = ''
let server: http.Server | null = null
let stopDoor: (() => void) | null = null
let dialer: HostDialer | null = null
let undoDaemonCalls: (() => void) | null = null

beforeEach(async () => {
  _resetDeviceAuthForTesting()
  _resetAuthRateLimitForTesting()
  _resetDoorCallPrefixesForTesting()
  resetLinkTargetsForTest()
  resetHostExecForTest()
  resetHostJobsForTest()
  for (const f of ['auth.json', 'auth.json.bak']) await fsp.rm(path.join(WALNUT_HOME, f), { force: true })
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'old-machine-door-row-'))
  grants.setExecGrantsFileForTest(path.join(tmp, 'exec-grants.json'))
  // The promoted home as the switch leaves it: the old leader's config, no row for its machine, then the step.
  const home = path.join(tmp, 'promoted')
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'config.yaml'), 'hosts:\n  devbox:\n    hostname: devbox.example.invalid\n')
  expect(moveMachineFacts(home, 'sw-1', { oldMachine: 'mac', newMachine: 'devbox' }).addedRow).toBe('mac')
  state.hosts = (YAML.parse(fs.readFileSync(path.join(home, 'config.yaml'), 'utf8')) as { hosts: Record<string, Record<string, unknown>> }).hosts
  state.doorCalls = true
  state.dials = []
  sent.length = 0
  _setDoorStandingForTesting(async () => ({ standing: { machine: 'new-leader', holder: 'new-leader', permitNumber: 3, epoch: 0 }, acts: true }))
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

/** The new leader's door, letting in the hosts rows as its boot reads them, and the old machine dialed in under its host key. */
async function linked(): Promise<void> {
  stopDoor = await startHostDoor({
    walnutId: async () => WALNUT,
    standing: () => ({ pair: { permitNumber: 3, epoch: 0 }, holder: 'new-leader', self: 'new-leader' }),
    configured: (k) => configuredHostKeys(state.hosts as never).has(k),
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
  // As prepareOldMachineAsHost minted it before the handover: bound to the switch's host key for the machine.
  const { verifyKey } = await mintHostCredential({ machineId: MACHINE, walnutId: WALNUT, hostKey: 'mac' })
  // The old machine's service has no config copy: it follows the leader's word on each call.
  undoDaemonCalls = serveDoorDaemonCalls({ enabled: async () => null, seenPermit: () => ({ permitNumber: 0, epoch: 0 }), daemon: async () => daemon, homeDir: () => tmp, graceMs: 50 })
  const channel = { attach: () => ({ onFrame: () => {}, onClose: () => {} }) } as unknown as HostChannel
  dialer = startHostDialer({
    walnutId: WALNUT, machineId: async () => MACHINE, enabled: async () => true,
    channel: () => channel, routes: () => null, seenPermit: () => ({ permitNumber: 0, epoch: 0 }),
    readCredential: async () => ({ v: 2, walnutId: WALNUT, machineId: MACHINE, verifyKey, doors: [url], permit: { permitNumber: 0, epoch: 0 }, issuedAt: new Date().toISOString() }),
    backoffMs: () => 50, idleRecheckMs: 1_000, keepDoors: async () => 'same',
  })
  await vi.waitFor(() => expect(dialedHostCall('mac')).not.toBeNull(), { timeout: 10_000 })
}

const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error)

describe('the old machine on the door row the switch gave it', () => {
  it('host_exec runs on its daemon through its door, and no daemon link is dialled', async () => {
    expect(state.hosts.mac).toMatchObject({ transport: 'door' })
    const out = await execOnHost({ host: 'mac', command: 'echo hi' }, 's-door')
    expect(out).toMatchObject({ exitCode: 0, output: 'hi\n' })
    expect(sent).toEqual(['exec.run'])
    expect(grants.findGrant('t-door', 'mac')).toMatchObject({ via: 'own-host' })
    // link() itself: refused before any dial, as a link that is not up (no SSH, no connection made).
    const err = await failure(link('mac'))
    expect(err).toBeInstanceOf(DoorOnlyHostError)
    expect(linkFailureKind(err)).toBe('no-link')
    expect(state.dials).toEqual([])
  }, 30_000)

  it('with door_daemon_calls off, the call meets the refusal of a link that is not up, and nothing ran anywhere', async () => {
    state.doorCalls = false
    const err = await failure(execOnHost({ host: 'mac', command: 'echo hi' }, 's-door'))
    expect(err).not.toBeNull()
    expect(sent).toEqual([])
    expect(state.dials).toEqual([])
  }, 30_000)

  it('the warmup skips a door row: it builds no target to dial for it (server.ts listHosts)', () => {
    const server = fs.readFileSync(path.resolve(import.meta.dirname, '../../../../src/web/server.ts'), 'utf8')
    expect(server).toMatch(/const sshTarget = def\.hostname && !reachedOnlyThroughDoor\(def\) \? linkTarget\(key, \{ hosts \}\) : \{ hostname: '' \}/)
  })

  it('the person turns the row off: the door is not used, and link() refuses it as a host turned off', async () => {
    state.hosts = { ...state.hosts, mac: { ...state.hosts.mac, enabled: false } }
    resetLinkTargetsForTest()
    const err = await failure(execOnHost({ host: 'mac', command: 'echo hi' }, 's-door'))
    expect(err).not.toBeNull()
    expect(sent).toEqual([])
    const refused = await failure(link('mac'))
    expect(refused).toBeInstanceOf(UnknownHostError)
    expect((refused as UnknownHostError).why).toBe('off')
    expect(state.dials).toEqual([])
  }, 30_000)
})
