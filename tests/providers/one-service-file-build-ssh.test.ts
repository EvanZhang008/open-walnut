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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import { DAEMON_UPDATE_MIN_GAP_MS, hostUpdateGap } from '../../src/providers/daemon-update-gap.js'
import { behindClockRunning, DAEMON_UPDATE_BEHIND_MAX_MS, daemonUpdateOverdue } from '../../src/providers/daemon-update-behind.js'
import { setAcpUpgradeHoldFileForTest } from '../../src/providers/acp-upgrade-hold.js'
import { _resetFileBuildSentForTest, _setLeaderFileBuildForTest, noteFileBuildSent, peekLeaderFileBuild, updateKeyOf } from '../../src/providers/one-service-file-build.js'
import { EXPECTED, MANAGED, TARGET, priv, state, stub } from '../helpers/daemon-connection-update-stubs.js'

const LEADER = '0.9.4-1a2b3c4d'
const OTHER = '0.9.4-9f8e7d6c'
const DAEMON_FILE = '/tmp/open-walnut/daemon-linux-x64'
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
    await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE)).resolves.toBe(true)
    expect(managed).toHaveBeenCalledTimes(1)
    const call = managed.mock.calls[0]!
    expect(call[1]).toBe(EXPECTED)
    expect(call[5]).toEqual({ due: true, host: OTHER, leader: LEADER })
  })

  it('young, waits for the gap as any new build does, under its own key', async () => {
    const { c, managed } = serviceHost('fb-young', OTHER, '00:30')
    const postpone = vi.spyOn(priv(c), 'postponeUpgrade')
    await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE)).resolves.toBe(false)
    expect(managed).not.toHaveBeenCalled()
    expect(String(postpone.mock.calls[0]?.[0])).toMatch(/at most once every 2 h/)
    expect(postpone.mock.calls[0]?.[1]).toBe(KEY)
    // Never read as current: the wait shows while the host runs another walnut file.
    state(c)._connected = true
    expect(c.daemonUpdateWait).toMatchObject({ kind: 'postponed', expected: KEY })
    // Asked for (host_daemon_update asks by the update's key): past the gap.
    await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE, undefined, undefined, undefined, KEY)).resolves.toBe(true)
    expect(managed).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the same walnut file', LEADER],
    ['an older service that names none', null],
  ])('%s: current, nothing goes', async (_case, file) => {
    const { c, managed } = serviceHost(`fb-same-${file ?? 'none'}`, file, '02:05:00')
    await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE)).resolves.toBe(false)
    expect(managed).not.toHaveBeenCalled()
  })

  it('a leader that names no build of a commit compares the daemon version only, as before', async () => {
    _setLeaderFileBuildForTest(null)
    const { c, managed } = serviceHost('fb-source', OTHER, '02:05:00')
    await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE)).resolves.toBe(false)
    expect(managed).not.toHaveBeenCalled()
  })

  it('after an update that sent this leader\'s file it still runs another: not sent again by itself, said as a wait; a request sends it', async () => {
    const { c, managed } = serviceHost('fb-stuck', OTHER, '02:05:00')
    noteFileBuildSent(['fb-stuck'], LEADER)
    await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE)).resolves.toBe(false)
    await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE)).resolves.toBe(false)
    expect(managed).not.toHaveBeenCalled()
    state(c)._connected = true
    expect(c.daemonUpdateWait).toMatchObject({ kind: 'contested', expected: KEY, why: expect.stringMatching(/still runs 0\.9\.4-9f8e7d6c/) })
    await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE, undefined, undefined, undefined, KEY)).resolves.toBe(true)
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

  // Review of 52278abb03: every deploy is a new walnut file, so a file build alone counted toward the 3 h
  // bound forced a swap over a busy host's work every 3 h.
  it('a walnut file alone is never overdue: behind on it past the 3 h bound, the gap and the host\'s work still hold it; a request still goes over', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-overdue-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    try {
      const now = Date.now()
      // Checked all along for longer than the bound, as every round of a host on another walnut file is.
      // On the clock the decision reads (daemon-update-behind.ts behindClockRunning): it runs while the file build is due.
      for (let t = now - DAEMON_UPDATE_BEHIND_MAX_MS - 60_000; t < now; t += 30 * 60_000) daemonUpdateOverdue('fb-overdue', behindClockRunning(EXPECTED, OTHER), false, t, { due: true })
      const { c, managed } = serviceHost('fb-overdue', OTHER, '00:30')
      vi.spyOn(priv(c), 'postponeUpgrade').mockImplementation(() => {})
      await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE)).resolves.toBe(false)
      expect(managed).not.toHaveBeenCalled()
      expect(state(c)._overdueMs).toBe(0)
      expect(state(c)._overBusyAsked).toBe(false)
      // Asked with over_busy (host_daemon_update): past the gap, and over the host's work.
      hostUpdateGap('fb-overdue').ask(KEY, { overBusy: true })
      await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE, undefined, undefined, undefined, KEY)).resolves.toBe(true)
      expect(managed).toHaveBeenCalledTimes(1)
      expect(state(c)._overBusyAsked).toBe(true)
      expect(state(c)._overdueMs).toBe(0)
    } finally {
      hostUpdateGap('fb-overdue').release()
      hostUpdateGap('fb-overdue').unask(KEY)
      setAcpUpgradeHoldFileForTest(null)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // Review of 52278abb03: the build sent was kept per host name, so a second name of the same daemon sent it once more.
  it('a leader build sent through one name of the daemon is not sent again by itself through another', async () => {
    noteFileBuildSent(['fb-name-a'], LEADER)
    const { c, managed } = serviceHost('fb-name-b', OTHER, '02:05:00')
    vi.spyOn(c, 'sameDaemonHosts').mockResolvedValue(['fb-name-b', 'fb-name-a'])
    await expect(priv(c).shouldUpgradeDaemon(DAEMON_FILE)).resolves.toBe(false)
    expect(managed).not.toHaveBeenCalled()
    state(c)._connected = true
    expect(c.daemonUpdateWait).toMatchObject({ kind: 'contested', expected: KEY })
  })
})

// Review of 52278abb03: the hello awaited this leader's build, so a slow read held the whole handshake.
describe('the hello names a file build', () => {
  it('reads this leader\'s build ahead and never waits for it; the hello peeks', async () => {
    let answer: (b: { id: string }) => void = () => {}
    const read = vi.fn(() => new Promise<{ id: string }>((r) => { answer = r }))
    _setLeaderFileBuildForTest(undefined, read)
    const c = new DaemonConnection('fb-hello', TARGET)
    conns.push(c)
    vi.spyOn(priv(c), 'getExpectedDaemonVersion').mockReturnValue(EXPECTED)
    vi.spyOn(priv(c), '_sendHandshake').mockResolvedValue({ ok: true, capabilities: [], version: EXPECTED, serves: 'walnut-serve', serviceHome: WALNUT_HOME, fileBuild: OTHER })
    const done = await Promise.race([
      Promise.resolve(priv(c).verifyCapabilities()).then(() => 'done'),
      new Promise((r) => setTimeout(() => r('waited for the leader build'), 2_000)),
    ])
    expect(done).toBe('done')
    expect(read).toHaveBeenCalledTimes(1)
    expect(state(c)._helloFileBuild).toBe(OTHER)
    expect(c.fileBuildGap).toBeNull()
    // Once read, the next look sees it (the decision awaits it itself).
    answer({ id: LEADER })
    await vi.waitFor(() => expect(peekLeaderFileBuild()).toBe(LEADER))
    expect(c.fileBuildGap).toEqual({ host: OTHER, leader: LEADER })
  })
})
