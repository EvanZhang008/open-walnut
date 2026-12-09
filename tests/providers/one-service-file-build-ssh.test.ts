/**
 * The SSH path's update decision (DaemonConnection.shouldUpgradeDaemon) for a host that runs as this
 * Walnut's one service on this daemon version, from another walnut file than this leader's
 * (one-service-file-build.ts). 2026-12-09: a server-only commit kept the daemon version, the decision
 * said current, and the host kept its old server. The real update line for it is pinned in
 * one-service-switch-chain.test.ts.
 *
 * All SSH is stubbed at sshExec; no process, socket or tunnel is created.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import { DAEMON_UPDATE_MIN_GAP_MS } from '../../src/providers/daemon-update-gap.js'
import { _resetFileBuildSentForTest, _setLeaderFileBuildForTest, noteFileBuildSent, updateKeyOf } from '../../src/providers/one-service-file-build.js'
import { EXPECTED, MANAGED, TARGET, priv, state, stub } from '../helpers/daemon-connection-update-stubs.js'

const LEADER = '0.9.4-1a2b3c4d'
const OTHER = '0.9.4-9f8e7d6c'
const PATH = '/tmp/open-walnut/daemon-linux-x64'
const KEY = updateKeyOf(EXPECTED, { leader: LEADER })

let conns: DaemonConnection[] = []
beforeEach(() => {
  _setLeaderFileBuildForTest(LEADER)
  _resetFileBuildSentForTest()
  vi.stubEnv('WALNUT_DAEMON_UPDATE_MIN_GAP_MS', String(DAEMON_UPDATE_MIN_GAP_MS))
  vi.spyOn(log.session, 'info').mockImplementation(() => {})
  vi.spyOn(log.session, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  for (const c of conns) { state(c)._connected = false; c.disconnect() }
  conns = []
  _setLeaderFileBuildForTest(undefined)
  _resetFileBuildSentForTest()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** A managed host whose service is this Walnut's, on this daemon version, running walnut file `file`; its service up `etime`. */
function serviceHost(key: string, file: string | null, etime: string) {
  const c = new DaemonConnection(key, TARGET)
  conns.push(c)
  stub(c, { probe: MANAGED, version: EXPECTED })
  const ssh = priv(c).sshExec as unknown as Mock
  const answer = ssh.getMockImplementation()!
  // The version probe as a real shell prints it: the version, the serves mark, and the age mark ps answers.
  ssh.mockImplementation(async (...args: unknown[]) => String(args[0]).includes('__WALNUT_DAEMON_AGE__')
    ? `${EXPECTED}\n\n__WALNUT_DAEMON_SERVES__\n\n__WALNUT_DAEMON_AGE__\n${etime}\n` : answer(...args))
  Object.assign(state(c), { _servesAs: { serves: 'walnut-serve', serviceHome: WALNUT_HOME }, _helloFileBuild: file, _daemonVersion: EXPECTED })
  vi.spyOn(priv(c), 'serviceModeNow').mockResolvedValue({ due: false, serve: { home: WALNUT_HOME, on: true } })
  const managed = vi.spyOn(priv(c), 'updateManagedDaemon').mockResolvedValue(true)
  return { c, managed }
}

describe('an SSH host\'s one Walnut service on this daemon version', () => {
  it('with another walnut file, past the gap, is updated, the file build named for the update', async () => {
    const { c, managed } = serviceHost('fb-old', OTHER, '02:05:00')
    await expect(priv(c).shouldUpgradeDaemon(PATH)).resolves.toBe(true)
    expect(managed).toHaveBeenCalledTimes(1)
    const call = managed.mock.calls[0]!
    expect(call[1]).toBe(EXPECTED)
    expect(call[5]).toEqual({ due: true, host: OTHER, leader: LEADER })
  })

  it('young, waits for the gap as any new build does, under its own key', async () => {
    const { c, managed } = serviceHost('fb-young', OTHER, '00:30')
    const postpone = vi.spyOn(priv(c), 'postponeUpgrade')
    await expect(priv(c).shouldUpgradeDaemon(PATH)).resolves.toBe(false)
    expect(managed).not.toHaveBeenCalled()
    expect(String(postpone.mock.calls[0]?.[0])).toMatch(/at most once every 2 h/)
    expect(postpone.mock.calls[0]?.[1]).toBe(KEY)
    // Never read as current: the wait shows while the host runs another walnut file.
    state(c)._connected = true
    expect(c.daemonUpdateWait).toMatchObject({ kind: 'postponed', expected: KEY })
    // Asked for (host_daemon_update asks by the update's key): past the gap.
    await expect(priv(c).shouldUpgradeDaemon(PATH, undefined, undefined, undefined, KEY)).resolves.toBe(true)
    expect(managed).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the same walnut file', LEADER],
    ['an older service that names none', null],
  ])('%s: current, nothing goes', async (_case, file) => {
    const { c, managed } = serviceHost(`fb-same-${file ?? 'none'}`, file, '02:05:00')
    await expect(priv(c).shouldUpgradeDaemon(PATH)).resolves.toBe(false)
    expect(managed).not.toHaveBeenCalled()
  })

  it('a leader that names no build of a commit compares the daemon version only, as before', async () => {
    _setLeaderFileBuildForTest(null)
    const { c, managed } = serviceHost('fb-source', OTHER, '02:05:00')
    await expect(priv(c).shouldUpgradeDaemon(PATH)).resolves.toBe(false)
    expect(managed).not.toHaveBeenCalled()
  })

  it('after an update that sent this leader\'s file it still runs another: not sent again by itself, said as a wait; a request sends it', async () => {
    const { c, managed } = serviceHost('fb-stuck', OTHER, '02:05:00')
    noteFileBuildSent('fb-stuck', LEADER)
    await expect(priv(c).shouldUpgradeDaemon(PATH)).resolves.toBe(false)
    await expect(priv(c).shouldUpgradeDaemon(PATH)).resolves.toBe(false)
    expect(managed).not.toHaveBeenCalled()
    state(c)._connected = true
    expect(c.daemonUpdateWait).toMatchObject({ kind: 'contested', expected: KEY, why: expect.stringMatching(/still runs 0\.9\.4-9f8e7d6c/) })
    await expect(priv(c).shouldUpgradeDaemon(PATH, undefined, undefined, undefined, KEY)).resolves.toBe(true)
    expect(managed).toHaveBeenCalledTimes(1)
  })

  it('a connect on the current daemon version asks the decision when the walnut file differs (checkServiceMode)', async () => {
    const { c } = serviceHost('fb-connect', OTHER, '02:05:00')
    state(c)._connected = true
    const recheck = vi.spyOn(priv(c), 'recheckPostponedUpgrade').mockResolvedValue(false)
    vi.spyOn(priv(c), 'serviceModeWant').mockResolvedValue({ want: 'walnut-serve' })
    await c.checkServiceMode()
    expect(recheck).toHaveBeenCalledTimes(1)
    state(c)._helloFileBuild = LEADER
    await c.checkServiceMode()
    expect(recheck).toHaveBeenCalledTimes(1)
  })
})
