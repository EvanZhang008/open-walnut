/**
 * The leader's switch of a host to its one Walnut service, through every real piece between the
 * leader's decision and the host's `--service` start, with only the transport played by the test:
 *
 *   DaemonConnection (the real decision: experiments, hello, launcher facts, the manager's word on
 *   the follower)  ->  updateRemoteDaemonService (the real update line, its words quoted for sh)
 *   ->  sh splits the line as the host's shell does  ->  `walnut daemon update`'s own parser
 *   (parseDaemonServiceArgs)  ->  nextServiceMode / writeServiceMode (the mode file)
 *   ->  decideServiceEntry (what the launcher's `<exe> --service` then runs).
 *
 * Then the way back (the experiments off: `--no-serve`, the mode file goes, the entry runs the
 * daemon), and a second Walnut's leader that can never flip it. The process side of a switch (one
 * process, the sessions adopted with their pids) is in one-service-host-e2e.test.ts and
 * in-process-daemon-e2e.test.ts.
 *
 * MACHINE SAFETY: one temp root; the only process run is /bin/sh splitting a line.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { lines, followerFact, leaderConfig } = vi.hoisted(() => ({
  lines: [] as string[], followerFact: vi.fn(() => ({ kind: 'replica' })),
  leaderConfig: { read: null as null | (() => Record<string, unknown>) },
}))
// The real update function; only the host's runner is played: it records the line and answers ok.
vi.mock('../../src/providers/daemon-service-update.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/providers/daemon-service-update.js')>()
  return {
    ...real,
    updateRemoteDaemonService: (source: never, version: string, io: Record<string, unknown>, scope: never, opts: never) => real.updateRemoteDaemonService(source, version, {
      ...io,
      serviceUpdate: async (u: { command: string }) => { lines.push(u.command); return { output: '{"ok":true}', tail: null } },
    } as never, scope, opts),
  }
})
// The leader's config, one mock for the whole file: a describe sets `leaderConfig.read`, unset reads the
// real file. Never a vi.doMock in beforeEach beside a vi.doUnmock in afterEach: vitest 3 applies the
// queued unmock (the test before) and mock (this test) of one path in parallel (VitestMocker.resolveMocks,
// a Promise.all, run again by each import that finds them queued), so which one wins is a race. The first
// getConfig of a test then read the real config (no list: every host offered) and the next the mock, and
// an update with no mode word went up for plain-box (CI run 45784774186; 3 in 15 runs on a dev box).
vi.mock('../../src/core/config-manager.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/config-manager.js')>()
  return { ...real, getConfig: (async (...a: Parameters<typeof real.getConfig>) => leaderConfig.read ? leaderConfig.read() : real.getConfig(...a)) as typeof real.getConfig }
})
vi.mock('../../src/core/host-server/index.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), hostFollowerFact: followerFact }))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { parseDaemonServiceArgs } from '../../src/providers/daemon-service-cli.js'
import { decideServiceEntry } from '../../src/binary/service-entry.js'
import { nextServiceMode, readServiceMode, writeServiceMode } from '../../src/binary/service-mode.js'
import { resetInProcessDaemonWantedForTests } from '../../src/providers/in-process-daemon.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import { EXPECTED, MANAGED, TARGET, priv, state, stub } from '../helpers/daemon-connection-update-stubs.js'
import { _resetFileBuildSentForTest, _setLeaderFileBuildForTest } from '../../src/providers/one-service-file-build.js'

const roots: string[] = []
afterAll(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }) })
let conns: DaemonConnection[] = []
let env0: Record<string, string | undefined>
beforeEach(() => {
  lines.length = 0
  followerFact.mockClear()
  env0 = { a: process.env.WALNUT_HOST_SERVICE_OFFER, b: process.env.WALNUT_SERVICE_LAUNCHER, c: process.env.WALNUT_HOST_UPDATE_HANDOVER }
})
afterEach(() => {
  for (const c of conns) { state(c)._connected = false; c.disconnect() }
  conns = []
  for (const [k, v] of [['WALNUT_HOST_SERVICE_OFFER', env0.a], ['WALNUT_SERVICE_LAUNCHER', env0.b], ['WALNUT_HOST_UPDATE_HANDOVER', env0.c]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
  resetInProcessDaemonWantedForTests()
  vi.restoreAllMocks()
})

function experiments(on: boolean): void {
  process.env.WALNUT_HOST_SERVICE_OFFER = on ? '1' : '0'
  process.env.WALNUT_SERVICE_LAUNCHER = on ? '1' : '0'
  resetInProcessDaemonWantedForTests()
}

/** The host: an install root holding this Walnut's follower spec (what the daemon's supervisor keeps). */
function hostDirs(home: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'one-service-chain-'))
  roots.push(root)
  const stateDir = path.join(root, 'state'), runtimeDir = path.join(root, 'd'), launcher = path.join(stateDir, 'launcher')
  fs.mkdirSync(path.join(stateDir, 'host-server'), { recursive: true })
  fs.mkdirSync(launcher, { recursive: true })
  const spec = {
    v: 1, home, walnutId: 'w-test', command: '/srv/app/walnut', args: ['web', '--replica'], cwd: path.join(root, 'data'), log: path.join(root, 'server.log'), port: 41234, settings: {},
    env: { OPEN_WALNUT_HOME: path.join(root, 'data'), WALNUT_DAEMON_DIR: path.join(root, 'run'), WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_KEY: 'devbox', WALNUT_LEADER_HOME: home },
  }
  fs.writeFileSync(path.join(stateDir, 'host-server', 'server-0011223344556677.json'), JSON.stringify({ spec, token: crypto.randomBytes(32).toString('hex') }))
  const launcherEnv = { WALNUT_DAEMON_STATE_DIR: stateDir, WALNUT_DAEMON_DIR: runtimeDir, WALNUT_LAUNCHER_DIR: launcher }
  return { stateDir, launcherEnv }
}

/** What `walnut daemon update` does with the line: split by sh, read by its own parser, the mode written for the staged version. */
function hostRuns(line: string, stateDir: string, stagedExe: string): { note?: string } {
  const split = spawnSync('/bin/sh', ['-c', `set -- ${line}; shift 3; for a; do printf '%s\\0' "$a"; done`], { encoding: 'utf8' })
  expect(split.status).toBe(0)
  const argv = split.stdout.split('\0').slice(0, -1)
  const { action, options } = parseDaemonServiceArgs(argv)
  expect(action).toBe('update')
  const read = readServiceMode(stateDir)
  const next = nextServiceMode('mode' in read ? read.mode : null, options.serve, stagedExe)
  writeServiceMode(stateDir, next.mode)
  return next.note ? { note: next.note } : {}
}

/** A managed host on the current build, its daemon under the launcher, as the hello says. */
function leaderOf(serves: { serves: 'daemon' | 'walnut-serve'; serviceHome: string | null }, hostKey = 'devbox', platform: string | null = 'linux'): DaemonConnection {
  const c = new DaemonConnection(hostKey, TARGET)
  conns.push(c)
  stub(c, { probe: MANAGED, version: EXPECTED })
  const ssh = priv(c).sshExec as unknown as ReturnType<typeof vi.fn>
  const answer = ssh.getMockImplementation()!
  // The walnut file already in the slot is this build: nothing is uploaded.
  ssh.mockImplementation(async (...args: unknown[]) => (String(args[0]).includes('__daemon --version') ? `${EXPECTED}\n` : answer(...args)))
  vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: null, existing: '/slot/walnut' })
  vi.spyOn(priv(c), 'holdUpgradeForFoldPrewarm').mockResolvedValue(false)
  vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => { state(c)._connected = false })
  vi.spyOn(log.session, 'info').mockImplementation(() => {})
  vi.spyOn(log.session, 'warn').mockImplementation(() => {})
  state(c)._launcher = { current: '/v/b/daemon', good: '/v/a/daemon', phase: 'committed', since: 1 }
  // A Linux host, as its hello says (one-service-mode.ts: only a Linux host is offered).
  state(c)._platform = platform
  state(c)._servesAs = serves
  state(c)._connected = true
  return c
}

describe('a leader switches a host to its one Walnut service, and back', () => {
  it('on: the update line carries --serve, the host writes the mode, and its --service start runs this Walnut\'s follower', async () => {
    experiments(true)
    const { stateDir, launcherEnv } = hostDirs(WALNUT_HOME)
    const c = leaderOf({ serves: 'daemon', serviceHome: null })
    await priv(c).recheckPostponedUpgrade()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(' --launcher --serve ')
    const staged = '/home/u/.local/share/open-walnut/daemon/versions/abc/daemon'
    expect(hostRuns(lines[0]!, stateDir, staged)).toEqual({})
    expect(readServiceMode(stateDir)).toEqual({ mode: { v: 1, home: WALNUT_HOME, exe: staged } })
    const d = decideServiceEntry(launcherEnv, staged)
    expect(d).toMatchObject({ kind: 'serve', home: WALNUT_HOME })
    // The version the launcher would put back runs as the daemon again: the file names this version only.
    expect(decideServiceEntry(launcherEnv, '/home/u/.local/share/open-walnut/daemon/versions/old/daemon').kind).toBe('daemon')
  })

  it('host_update_handover: on, the line says --handover and the version it starts opens its door; off, no word, and the next version opens none', async () => {
    experiments(true)
    const { stateDir, launcherEnv } = hostDirs(WALNUT_HOME)
    process.env.WALNUT_HOST_UPDATE_HANDOVER = '1'
    await priv(leaderOf({ serves: 'daemon', serviceHome: null })).recheckPostponedUpgrade()
    expect(lines[0]).toMatch(/ --serve \S+ --handover( |$)/)
    hostRuns(lines[0]!, stateDir, '/v/one/daemon')
    expect(readServiceMode(stateDir)).toEqual({ mode: { v: 1, home: WALNUT_HOME, exe: '/v/one/daemon', handover: true } })
    expect(decideServiceEntry(launcherEnv, '/v/one/daemon')).toMatchObject({ kind: 'serve', handover: true })
    // No session of the service inherits the launcher's word that a start takes over.
    const taking = decideServiceEntry({ ...launcherEnv, WALNUT_HANDOVER_FROM: '4242' }, '/v/one/daemon')
    expect(taking).toMatchObject({ kind: 'serve', serverEnv: { WALNUT_HANDOVER_FROM: '4242' } })
    expect((taking as { runtimeEnv: Record<string, string> }).runtimeEnv.WALNUT_HANDOVER_FROM).toBeUndefined()

    process.env.WALNUT_HOST_UPDATE_HANDOVER = '0'
    lines.length = 0
    await priv(leaderOf({ serves: 'daemon', serviceHome: null }, 'devbox-two')).recheckPostponedUpgrade()
    expect(lines[0]).toContain(' --serve ')
    expect(lines[0]).not.toContain('--handover')
    hostRuns(lines[0]!, stateDir, '/v/two/daemon')
    expect(readServiceMode(stateDir)).toEqual({ mode: { v: 1, home: WALNUT_HOME, exe: '/v/two/daemon' } })
    expect(decideServiceEntry(launcherEnv, '/v/two/daemon')).not.toHaveProperty('handover')
  })

  it('off: this Walnut\'s service goes back with --no-serve, the mode file goes, the start runs the daemon', async () => {
    const { stateDir, launcherEnv } = hostDirs(WALNUT_HOME)
    const staged = '/v/now/daemon'
    writeServiceMode(stateDir, { v: 1, home: WALNUT_HOME, exe: staged })
    experiments(false)
    const c = leaderOf({ serves: 'walnut-serve', serviceHome: WALNUT_HOME })
    await priv(c).recheckPostponedUpgrade()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(' --no-serve ')
    expect(lines[0]).not.toContain('--launcher')
    hostRuns(lines[0]!, stateDir, staged)
    expect(readServiceMode(stateDir)).toMatchObject({ missing: true })
    expect(decideServiceEntry(launcherEnv, staged)).toMatchObject({ kind: 'daemon', quiet: true })
  })

  it('off on a host that runs as the daemon: no update and no new word', async () => {
    experiments(false)
    const c = leaderOf({ serves: 'daemon', serviceHome: null })
    await priv(c).recheckPostponedUpgrade()
    expect(lines).toEqual([])
    expect(followerFact).not.toHaveBeenCalledWith('devbox')
  })

  // Review A3b S34-L3: this Walnut's data dir moved (FIRST -> WALNUT_HOME); the host keeps it under FIRST.
  describe('after a declared home move, the host\'s name for this Walnut', () => {
    const FIRST = `${WALNUT_HOME}-before-the-move`
    /** The leader.configure answer of a host where the move made WALNUT_HOME an alias of FIRST, through the connection's real leader link. */
    function heardHomeHere(c: DaemonConnection): void {
      const link = (priv(c).leaderLink as () => { noteHomeHere(h: string | null): void })()
      link.noteHomeHere(FIRST)
    }

    it('on: the line says --serve with the host\'s home, and the --service start finds the follower spec kept under it', async () => {
      experiments(true)
      const { stateDir, launcherEnv } = hostDirs(FIRST)
      const c = leaderOf({ serves: 'daemon', serviceHome: null })
      heardHomeHere(c)
      await priv(c).recheckPostponedUpgrade()
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain(FIRST)
      const staged = '/v/moved/daemon'
      expect(hostRuns(lines[0]!, stateDir, staged)).toEqual({})
      expect(readServiceMode(stateDir)).toEqual({ mode: { v: 1, home: FIRST, exe: staged } })
      expect(decideServiceEntry(launcherEnv, staged)).toMatchObject({ kind: 'serve', home: FIRST })
    })

    it('the service it runs is this Walnut\'s: kept as it is with the experiments on, switched back with them off', async () => {
      const { stateDir, launcherEnv } = hostDirs(FIRST)
      const staged = '/v/now/daemon'
      writeServiceMode(stateDir, { v: 1, home: FIRST, exe: staged })
      experiments(true)
      const on = leaderOf({ serves: 'walnut-serve', serviceHome: FIRST })
      heardHomeHere(on)
      expect(on.servesAs).toEqual({ serves: 'walnut-serve', serviceHome: WALNUT_HOME })
      await priv(on).recheckPostponedUpgrade()
      expect(lines).toEqual([])
      experiments(false)
      const off = leaderOf({ serves: 'walnut-serve', serviceHome: FIRST })
      heardHomeHere(off)
      await priv(off).recheckPostponedUpgrade()
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain(" --no-serve ")
      expect(lines[0]).toContain(FIRST)
      expect(hostRuns(lines[0]!, stateDir, staged)).toEqual({})
      expect(readServiceMode(stateDir)).toMatchObject({ missing: true })
      expect(decideServiceEntry(launcherEnv, staged)).toMatchObject({ kind: 'daemon', quiet: true })
    })

    it('without the host\'s word (no move there) a service of FIRST stays another Walnut\'s', async () => {
      experiments(false)
      const c = leaderOf({ serves: 'walnut-serve', serviceHome: FIRST })
      expect(c.servesAs).toEqual({ serves: 'walnut-serve', serviceHome: FIRST })
      await priv(c).recheckPostponedUpgrade()
      expect(lines).toEqual([])
    })
  })

  it('a second Walnut\'s leader never flips the service of the first, even with words of its own', async () => {
    const { stateDir } = hostDirs(WALNUT_HOME)
    const staged = '/v/now/daemon'
    writeServiceMode(stateDir, { v: 1, home: '/home/first/.open-walnut', exe: staged })
    experiments(false)
    // The decision: another Walnut's service is left as it is (no line at all) ...
    const c = leaderOf({ serves: 'walnut-serve', serviceHome: '/home/first/.open-walnut' })
    await priv(c).recheckPostponedUpgrade()
    expect(lines).toEqual([])
    // ... and a line that asked anyway is refused by the host, the mode carried to the new version.
    const said = hostRuns(`/slot/walnut walnut daemon update --yes --scope user --executable /slot/walnut --no-serve ${WALNUT_HOME}`, stateDir, '/v/next/daemon')
    expect(said.note).toMatch(/^not_service_owner/)
    expect(readServiceMode(stateDir)).toEqual({ mode: { v: 1, home: '/home/first/.open-walnut', exe: '/v/next/daemon' } })
  })
})

// The leader's list (config host_service_offer) with the experiment off: the listed host switches
// to its service through the whole chain, and back when it is taken out of the list.
describe('a host named in host_service_offer, with in_process_daemon off', () => {
  let list: string[] = []
  beforeEach(() => {
    delete process.env.WALNUT_HOST_SERVICE_OFFER
    process.env.WALNUT_SERVICE_LAUNCHER = '1'
    leaderConfig.read = () => ({ experimental: { in_process_daemon: false, service_launcher: true }, host_service_offer: list })
  })
  afterEach(() => { leaderConfig.read = null })

  it('listed: --serve, the mode file, a --service start that serves; out of the list: --no-serve and the daemon again', async () => {
    const { stateDir, launcherEnv } = hostDirs(WALNUT_HOME)
    const staged = '/home/u/.local/share/open-walnut/daemon/versions/abc/daemon'
    list = ['devbox']
    await priv(leaderOf({ serves: 'daemon', serviceHome: null })).recheckPostponedUpgrade()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(' --launcher --serve ')
    hostRuns(lines[0]!, stateDir, staged)
    expect(decideServiceEntry(launcherEnv, staged)).toMatchObject({ kind: 'serve', home: WALNUT_HOME })

    list = []
    await priv(leaderOf({ serves: 'walnut-serve', serviceHome: WALNUT_HOME })).recheckPostponedUpgrade()
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain(' --no-serve ')
    hostRuns(lines[1]!, stateDir, staged)
    expect(readServiceMode(stateDir)).toMatchObject({ missing: true })
    expect(decideServiceEntry(launcherEnv, staged)).toMatchObject({ kind: 'daemon', quiet: true })
  })

  it('another host\'s name in the list offers this one nothing', async () => {
    list = ['gpu-box']
    await priv(leaderOf({ serves: 'daemon', serviceHome: null })).recheckPostponedUpgrade()
    expect(lines).toEqual([])
  })
})

// The default flip (2026-11-25): with no list every host is offered, so the host's system is decided up
// front. The walnut file goes into a Linux daemon slot only (daemon-connection.ts deployWalnutFile), so a
// macOS host (a person's MacBook joined as a host) gets no --serve and no update at all for the mode: it
// never sees an attempt that fails for it. And a list stored before the flip keeps its meaning.
describe('the default offer: which hosts are asked to switch', () => {
  let config: Record<string, unknown> = {}
  beforeEach(() => {
    delete process.env.WALNUT_HOST_SERVICE_OFFER
    process.env.WALNUT_SERVICE_LAUNCHER = '1'
    leaderConfig.read = () => config
  })
  afterEach(() => { leaderConfig.read = null })

  // First in this describe: an update that went through here (the Linux host below) may finish after its test ends,
  // with that test's mocks gone, and its line would land in the next test's record.
  it('a list stored before the flip ([old-box, cloud-box, home-box, pod-box-0]) offers those four and no other host', async () => {
    config = { experimental: { service_launcher: true, in_process_daemon: true }, host_service_offer: ['old-box', 'cloud-box', 'home-box', 'pod-box-0'] }
    for (const key of ['plain-box', 'gpu-box', 'marina-macbook']) {
      await priv(leaderOf({ serves: 'daemon', serviceHome: null }, key, key === 'marina-macbook' ? 'darwin' : 'linux')).recheckPostponedUpgrade()
      expect(lines, key).toEqual([])
    }
    for (const [i, key] of ['old-box', 'cloud-box', 'home-box', 'pod-box-0'].entries()) {
      await priv(leaderOf({ serves: 'daemon', serviceHome: null }, key)).recheckPostponedUpgrade()
      expect(lines, key).toHaveLength(i + 1)
      expect(lines[i]).toContain(' --launcher --serve ')
    }
  })
  it('a macOS host is never asked: no update line, no walnut file sent; a Linux host beside it is', async () => {
    config = { experimental: { service_launcher: true, in_process_daemon: true } }
    const mac = leaderOf({ serves: 'daemon', serviceHome: null }, 'marina-macbook', 'darwin')
    const source = vi.spyOn(priv(mac), 'serviceDaemonSource')
    const deploy = vi.spyOn(priv(mac), 'deployWalnutFile')
    await priv(mac).recheckPostponedUpgrade()
    await priv(mac).checkServiceMode()
    expect(lines).toEqual([])
    expect(source).not.toHaveBeenCalled()
    expect(deploy).not.toHaveBeenCalled()
    // With macos_one_service off (its default): the one table's words.
    await expect(priv(mac).serviceModeWant()).resolves.toMatchObject({ want: 'daemon', why: expect.stringMatching(/is a Mac, and Macs run the one Walnut service only with the experiment/) })
    // The host-server manager's word agrees: a macOS host is not meant to be one service.
    const hostView = mac.hostServerHandle()
    await expect(hostView.oneServiceWanted()).resolves.toBe(false)
    // Its system not known yet (no hello word, no profile): left as it is, still no line.
    const unknown = leaderOf({ serves: 'daemon', serviceHome: null }, 'marina-macbook', null)
    vi.spyOn(priv(unknown), 'hostPlatform').mockResolvedValue(null)
    await priv(unknown).recheckPostponedUpgrade()
    expect(lines).toEqual([])

    // Host keys of their own in this describe: a host's update records live on disk per host key, in
    // the test home every test here shares, and another test's devbox record may still be fresh.
    const linux = leaderOf({ serves: 'daemon', serviceHome: null }, 'linux-box', 'linux')
    await priv(linux).recheckPostponedUpgrade()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(' --launcher --serve ')
  })

})

// 2026-12-09: a server-only commit kept the daemon version, so a one-service host kept its old server.
describe('a one-service host on this daemon version with another walnut file', () => {
  const LEADER = '0.9.4-1a2b3c4d'
  beforeEach(() => { _setLeaderFileBuildForTest(LEADER); _resetFileBuildSentForTest() })
  afterEach(() => { _setLeaderFileBuildForTest(undefined); _resetFileBuildSentForTest() })

  it('gets this leader\'s walnut file with --serve, once; the same file build gets nothing', async () => {
    experiments(true)
    const c = leaderOf({ serves: 'walnut-serve', serviceHome: WALNUT_HOME }, 'file-box')
    Object.assign(state(c), { _helloFileBuild: '0.9.4-9f8e7d6c', _daemonVersion: EXPECTED })
    const source = priv(c).serviceDaemonSource as unknown as ReturnType<typeof vi.fn>
    await priv(c).recheckPostponedUpgrade()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(' --serve ')
    expect(source).toHaveBeenCalledWith(true)
    // Back on another walnut file after it (the swap is played, the hello the same): no second line.
    state(c)._connected = true
    await priv(c).recheckPostponedUpgrade()
    expect(lines).toHaveLength(1)
    expect(c.daemonUpdateWait).toMatchObject({ kind: 'contested' })

    const same = leaderOf({ serves: 'walnut-serve', serviceHome: WALNUT_HOME }, 'file-box-same')
    Object.assign(state(same), { _helloFileBuild: LEADER, _daemonVersion: EXPECTED })
    await priv(same).recheckPostponedUpgrade()
    expect(lines).toHaveLength(1)
  })
})
