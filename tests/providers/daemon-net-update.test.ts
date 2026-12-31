/**
 * A host network machine's daemon is updated over its own link (src/providers/daemon-net-update.ts):
 * the decision, the scope read from `walnut daemon status`, which daemon goes (the prebuilt binary,
 * else on a compiled server the host's walnut file), the target read by the probe, and the updater's
 * clock (settle, hold, the host setting's hold logged once, a request past it, the cooldown and
 * the backoff after a failure, no more automatic tries after MAX_AUTO_FAILURES, and a host whose
 * own Walnut puts its build back left alone), and an update whose answer never came back over
 * the link (under way, then lost, then read back once the host returns). The io itself is
 * daemon-net-update-io.test.ts.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LINK_CUTS_BEFORE_FAILURE, MAX_AUTO_FAILURES, NetDaemonUpdater, SET_LOOK_RECHECK_MS, decideNetUpdate, localDaemonBinary, netDaemonSource, scopeFromStatus, setWordsDue,
  type NetUpdateFacts, type NetUpdaterDeps, type NetUpdateLink,
} from '../../src/providers/daemon-net-update.js'
import { hostUpdateGap, MAX_FORCED_TRIES } from '../../src/providers/daemon-update-gap.js'
import { OVER_BUSY_GOES_OVER } from '../../src/providers/daemon-over-busy.js'
import { NetUpdateHeldError, runDetachedUpdate } from '../../src/providers/daemon-net-update-io.js'
import { claimDaemonUpdate, daemonUpdateUnderWay, resetDaemonUpdateClaims } from '../../src/providers/daemon-update-claim.js'
import { ACP_UPGRADE_HOLD_MAX_MS, setAcpUpgradeHoldFileForTest } from '../../src/providers/acp-upgrade-hold.js'
import { busyRetryLeftMs, noteBusyRefusal, resetBusyRetryForTest } from '../../src/providers/daemon-busy-retry.js'
import { updateServerName } from '../../src/providers/daemon-update-server.js'
import { DAEMON_UPDATE_BEHIND_MAX_MS, daemonUpdateOverdue } from '../../src/providers/daemon-update-behind.js'
import { buildBackoffSettled } from '../../src/providers/daemon-build-backoff.js'
import { updateStoresSettled } from '../../src/providers/daemon-update-store.js'
import { holdAndRecord, recordStoreWrites } from '../helpers/store-write-order.js'
import { NET_UPDATE_LOST_AFTER_MS, NET_UPDATE_RUNNER_MAX_MS } from '../../src/providers/daemon-net-update-record.js'
import type { RemoteDaemonUpdateIo } from '../../src/providers/daemon-service-update.js'
import { permissionRisk } from '../../src/providers/host-exec-guards.js'
import { log } from '../../src/logging/index.js'
import { noteHostSignal } from '../../src/providers/daemon-reconnect-cause.js'
import { NETWORK_SETTLE_WHY, UPDATE_SETTLE_AFTER_SIGNAL_MS } from '../../src/providers/daemon-update-settle.js'
import { POD_UPDATE_WAIT_MS, POD_UPDATE_WHY, POD_UPDATES_AT_ONCE, takePodUpdateTurn } from '../../src/core/pods/update-turns.js'
import { DARK_WAKE_HOLD_WHY, DARK_WAKE_LINK_MS } from '../../src/providers/daemon-update-wait.js'

const OLD = 'walnut-daemon-d1224409d3cf'
const NEW = 'walnut-daemon-288f4bee1ea6'
const COOLDOWN = 10 * 60_000
const ALL_CAPS = new Set(['host-exec-v1', 'host-exec-v2', 'fs-write-part-v1', 'service-update-v1', 'host-facts-v1', 'net-v1'])

function facts(over: Partial<NetUpdateFacts> = {}): NetUpdateFacts {
  return {
    kind: 'net', host: 'box-one', testServer: false, follower: false, expected: NEW, running: OLD, startup: 'service',
    serviceExecutable: '/Users/u/Library/Application Support/Open Walnut/Daemon/versions/x/walnut',
    has: (c) => ALL_CAPS.has(c), autofixOff: null, turnedOff: false, requested: false, lastAttempt: null,
    now: 1_000_000_000, cooldownMs: COOLDOWN,
    target: 'darwin-arm64', source: { file: '/srv/dist/daemon-binaries/daemon-darwin-arm64' },
    ...over,
  }
}

describe('decideNetUpdate', () => {
  it('updates a net host on another build whose daemon is a managed service, when this build has its binary', () => {
    expect(decideNetUpdate(facts())).toEqual({ go: true, source: { file: '/srv/dist/daemon-binaries/daemon-darwin-arm64' }, target: 'darwin-arm64' })
    const gz = Buffer.from('gz')
    expect(decideNetUpdate(facts({ source: { gz, id: 'b1' } }))).toEqual({ go: true, source: { gz, id: 'b1' }, target: 'darwin-arm64' })
  })

  it.each<[string, Partial<NetUpdateFacts>, string]>([
    ['an ephemeral or read-only server', { testServer: true }, 'test-server'],
    ['a follower (the companion may run another build)', { follower: true }, 'follower'],
    ['this Mac', { kind: 'local', host: '__local__' }, 'local'],
    ['an ssh host (its own path)', { kind: 'ssh' }, 'not-net'],
    ['the cloud box (its companion updates it)', { kind: 'cloud-tunnel' }, 'not-net'],
    ['a source-run server with no build version', { expected: null }, 'no-build-version'],
    ['a daemon already on this build', { running: NEW }, 'current'],
    ['a daemon no service runs', { startup: 'on-demand' }, 'unmanaged'],
    ['a service daemon that names no executable', { serviceExecutable: null }, 'unmanaged'],
    ['a daemon without service-update-v1', { has: (c) => c !== 'service-update-v1' && ALL_CAPS.has(c) }, 'unmanaged'],
    ['a daemon without fs.writePart', { has: (c) => c !== 'fs-write-part-v1' && ALL_CAPS.has(c) }, 'old-daemon'],
    ['a daemon without exec.run', { has: (c) => c !== 'host-exec-v1' && ALL_CAPS.has(c) }, 'old-daemon'],
    ['a host whose config says autofix: false', { autofixOff: 'config' }, 'held'],
    ['a server with WALNUT_HOST_AUTOFIX=0', { autofixOff: 'env' }, 'held'],
    ['a config that could not be read (whether the host allows it is unknown)', { autofixOff: 'config-unreadable' }, 'held'],
    ['WALNUT_NET_DAEMON_UPDATE=0', { turnedOff: true }, 'turned-off'],
    ['a try toward the same build inside the cooldown', { lastAttempt: { expected: NEW, at: 1_000_000_000 - 60_000 } }, 'cooldown'],
    ['a host that came back on another build after this server updated it', { contested: true }, 'contested'],
    ['a daemon another Walnut shares that has every capability this build has (daemon-shared.ts)', { shared: 'another Walnut uses it' }, 'shared'],
    ['a build whose automatic tries all failed', { failedTries: MAX_AUTO_FAILURES }, 'gave-up'],
    ['an unknown system', { target: null }, 'platform-unknown'],
    ['no daemon for the host', { source: { missing: 'this build has no daemon binary for darwin-x64' } }, 'no-binary'],
  ])('does not update %s', (_label, over, skip) => {
    const d = decideNetUpdate(facts(over))
    expect(d).toMatchObject({ go: false, skip })
    if (d.go === false) expect(d.why.length).toBeGreaterThan(10)
  })

  it('a request goes past the host setting, the switch and the cooldown, never past the rest', () => {
    const asked = { requested: true, autofixOff: 'config', turnedOff: true, contested: true, shared: 'another Walnut uses it', failedTries: 99, lastAttempt: { expected: NEW, at: 1_000_000_000 - 1 } }
    expect(decideNetUpdate(facts(asked)).go).toBe(true)
    expect(decideNetUpdate(facts({ ...asked, testServer: true }))).toMatchObject({ go: false, skip: 'test-server' })
    expect(decideNetUpdate(facts({ ...asked, follower: true }))).toMatchObject({ go: false, skip: 'follower' })
    expect(decideNetUpdate(facts({ ...asked, startup: 'on-demand' }))).toMatchObject({ go: false, skip: 'unmanaged' })
    expect(decideNetUpdate(facts({ ...asked, source: { missing: 'none' } }))).toMatchObject({ go: false, skip: 'no-binary' })
  })

  it('the cooldown is per build: a newer deploy tries again at once', () => {
    expect(decideNetUpdate(facts({ failedTries: MAX_AUTO_FAILURES - 1 })).go).toBe(true)
    expect(decideNetUpdate(facts({ lastAttempt: { expected: 'walnut-daemon-000000000000', at: 1_000_000_000 - 1 } })).go).toBe(true)
    expect(decideNetUpdate(facts({ lastAttempt: { expected: NEW, at: 1_000_000_000 - COOLDOWN - 1 } })).go).toBe(true)
  })

  it('asks for the host lookups only once everything cheaper allows an update', () => {
    expect(decideNetUpdate(facts({ target: undefined, source: undefined }))).toEqual({ go: 'lookup' })
    expect(decideNetUpdate(facts({ target: undefined, source: undefined, running: NEW }))).toMatchObject({ skip: 'current' })
    expect(decideNetUpdate(facts({ target: undefined, source: undefined, autofixOff: 'config' }))).toMatchObject({ skip: 'held' })
  })
})

describe('scopeFromStatus', () => {
  const status = (s: Record<string, unknown>) => `walnut daemon: note\n${JSON.stringify({ platform: 'darwin', configPath: '/x.plist', installed: true, foreign: false, active: true, enabled: true, startup: 'login', ...s }, null, 2)}\n`
  it('takes a user or cron service of Walnut\'s own', () => {
    expect(scopeFromStatus(status({ scope: 'user' }))).toEqual({ scope: 'user' })
    expect(scopeFromStatus(status({ scope: 'cron' }))).toEqual({ scope: 'cron' })
  })
  it('refuses a system service, a foreign or missing one, and an unreadable answer', () => {
    expect(scopeFromStatus(status({ scope: 'system' }))).toHaveProperty('why')
    expect(scopeFromStatus(status({ scope: 'user', foreign: true }))).toHaveProperty('why')
    expect(scopeFromStatus(status({ scope: 'user', installed: false }))).toHaveProperty('why')
    expect(scopeFromStatus('zsh: command not found')).toHaveProperty('why')
  })
})

describe('localDaemonBinary, netDaemonSource', () => {
  let dir: string
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-net-bin-')) })
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })
  const walnutFile = { gz: Buffer.from('walnut file gz'), id: 'build-1' }

  it('finds this build\'s binary for the host and checks its version stamp', async () => {
    const t = 'darwin-arm64' as const
    expect(await localDaemonBinary(t, NEW, dir)).toMatchObject({ missing: expect.stringContaining('darwin-arm64') })
    await fs.writeFile(path.join(dir, 'daemon-darwin-arm64'), 'bin')
    expect(await localDaemonBinary(t, NEW, dir)).toEqual({ file: path.join(dir, 'daemon-darwin-arm64') })
    await fs.writeFile(path.join(dir, 'daemon-darwin-arm64.version'), `${OLD}\n`)
    expect(await localDaemonBinary(t, NEW, dir)).toMatchObject({ missing: expect.stringContaining('rebuild') })
    await fs.writeFile(path.join(dir, 'daemon-darwin-arm64.version'), `${NEW}\n`)
    expect(await localDaemonBinary(t, NEW, dir)).toEqual({ file: path.join(dir, 'daemon-darwin-arm64') })
    // A musl system has no prebuilt daemon (bun's glibc build would not start there).
    await fs.writeFile(path.join(dir, 'daemon-linux-x64-musl'), 'bin')
    expect(await localDaemonBinary('linux-x64-musl', NEW, dir)).toHaveProperty('missing')
  })

  it('a prebuilt binary for the target wins, even on a compiled server', async () => {
    await fs.writeFile(path.join(dir, 'daemon-linux-x64'), 'bin')
    const hostFile = vi.fn(async () => walnutFile)
    expect(await netDaemonSource('linux-x64', NEW, undefined, { dir, compiled: () => true, hostFile })).toEqual({ file: path.join(dir, 'daemon-linux-x64') })
    expect(hostFile).not.toHaveBeenCalled()
  })

  it('a compiled server with no daemon binaries sends this build\'s walnut file for the target', async () => {
    const say = vi.fn()
    const hostFile = vi.fn(async (_t: string, tell: (m: string) => void) => { tell('downloading'); return walnutFile })
    for (const t of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'linux-arm64-musl'] as const) {
      expect(await netDaemonSource(t, NEW, say, { dir, compiled: () => true, hostFile })).toEqual(walnutFile)
      expect(hostFile).toHaveBeenLastCalledWith(t, say)
    }
    expect(say).toHaveBeenCalledWith('downloading')
    // A prebuilt one of another build does not stop it.
    await fs.writeFile(path.join(dir, 'daemon-darwin-arm64'), 'bin')
    await fs.writeFile(path.join(dir, 'daemon-darwin-arm64.version'), OLD)
    expect(await netDaemonSource('darwin-arm64', NEW, say, { dir, compiled: () => true, hostFile })).toEqual(walnutFile)
  })

  it('a server run from a dist without the binary has nothing to send, and a walnut file not to be had says why', async () => {
    const hostFile = vi.fn(async () => walnutFile)
    expect(await netDaemonSource('linux-x64', NEW, undefined, { dir, compiled: () => false, hostFile })).toMatchObject({ missing: expect.stringContaining('no Walnut server binary') })
    expect(hostFile).not.toHaveBeenCalled()
    const failing = async () => { throw new Error('version 0.0.0-dev was never released') }
    expect(await netDaemonSource('linux-x64', NEW, undefined, { dir, compiled: () => true, hostFile: failing }))
      .toMatchObject({ missing: expect.stringContaining('never released') })
  })
})

function link(over: Partial<NetUpdateLink> = {}): NetUpdateLink & { sends: string[]; lines: string[] } {
  const sends: string[] = []
  const lines: string[] = []
  return {
    host: 'box-one', connected: true, daemonVersion: OLD, daemonStartup: 'service',
    serviceExecutable: '/Users/u/Library/Application Support/Open Walnut/Daemon/versions/x/walnut',
    hasCapability: (c) => ALL_CAPS.has(c),
    sends, lines,
    async send(cmd, params) {
      sends.push(cmd)
      if (cmd === 'exec.run') {
        const line = Array.isArray(params?.argv) ? String((params.argv as string[])[2]) : String(params?.command)
        lines.push(line)
        if (line.includes('walnut daemon status')) {
          return { ok: true, exitCode: 0, output: JSON.stringify({ installed: true, foreign: false, scope: 'user' }) }
        }
      }
      return { ok: false, error: `unexpected ${cmd}` }
    },
    ...over,
  }
}

function updater(over: Partial<NetUpdaterDeps> = {}, conn = link()) {
  const update = vi.fn(async () => {})
  const deps: NetUpdaterDeps = {
    conn, kind: () => 'net', testServer: () => false, follower: () => false, expectedVersion: () => NEW, hold: () => null, cooldownMs: COOLDOWN,
    autofixOff: async () => null, target: async () => 'darwin-arm64',
    source: async () => ({ file: '/srv/daemon-darwin-arm64' }), update, settleMs: 10, recheckMs: 20, env: {},
    ...over,
  }
  return { u: new NetDaemonUpdater(deps), update, conn }
}

describe('NetDaemonUpdater', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  // An SSH name of the same server asks this before it uploads (daemon-connection.ts updateGoesOverNet).
  it.each<[string, Partial<NetDaemonUpdater['state']>, boolean]>([
    ['it was not looked at yet', { phase: 'idle' }, true],
    ['it runs', { phase: 'running' }, true],
    ['it waits for the host', { phase: 'postponed' }, true],
    ['it was tried a moment ago', { phase: 'skipped', skip: 'recent' }, true],
    ['the host was away at the last look', { phase: 'skipped' }, true],
    ['a setting has it off', { phase: 'skipped', skip: 'turned-off' }, false],
    ['no service runs there', { phase: 'skipped', skip: 'unmanaged' }, false],
    ['its try failed', { phase: 'failed' }, false],
    ['the build is held', { phase: 'held' }, false],
  ])('the link has the update in hand when %s: %j -> %s', (_what, state, carries) => {
    const { u } = updater()
    Object.assign(u.state, { skip: undefined }, state)
    expect(u.carries).toBe(carries)
  })

  it('a test server and a stopped link have no update in hand', () => {
    expect(updater({ testServer: () => true }).u.carries).toBe(false)
    const { u } = updater()
    u.stop()
    expect(u.carries).toBe(false)
  })

  // The update gap (daemon-update-gap.ts): 2 h at most, decided again every 15 min so the 3 h bound stays seen.
  it('a young daemon waits out the gap with its end said, asked again within 15 min; a capability needed lets it go', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const warn = vi.spyOn(log.session, 'warn')
    const info = vi.spyOn(log.session, 'info')
    const conn = link({ daemonStartedAt: Date.now() - 10 * 60_000 })
    // The host's one gap state (hostUpdateGap), which the updater reads.
    const gap = hostUpdateGap(conn.host)
    const { u, update } = updater({ minGapMs: 2 * 3600_000 }, conn)
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(10)
    expect(u.state).toMatchObject({ phase: 'skipped', skip: 'recent' })
    expect(u.state.until).toBeGreaterThan(Date.now() + 109 * 60_000)
    expect(u.state.until).toBeLessThanOrEqual(Date.now() + 110 * 60_000)
    expect(u.wait).toMatchObject({ kind: 'recent', until: u.state.until })
    expect(gap.holds).toBe(true)
    expect(update).not.toHaveBeenCalled()
    // The designed wait is no warning: each deploy would say it again for every host.
    const isWait = ([m]: unknown[]) => m === 'DaemonConnection: host network daemon not updated'
    expect(warn.mock.calls.filter(isWait)).toEqual([])
    expect(info.mock.calls.filter(isWait)).toHaveLength(1)
    // Asked again at 15 min, still held (the clock behind the 3 h bound was seen).
    const at = u.state.at
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 10)
    expect(u.state.at).toBeGreaterThan(at)
    expect(u.state.skip).toBe('recent')
    // This server asks for something the running daemon lacks: decided now, past the gap.
    expect(gap.need('snapshot-v1', conn.daemonVersion)).toBe(true)
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(u.state.phase).toBe('updated')
    expect(update).toHaveBeenCalledTimes(1)
    expect(gap.holds).toBe(false)
    u.stop()
  })

  // Review r1, high 1: an ask an open ACP turn put off is not then held by the gap.
  it('asked, put off by an open turn on a young daemon, goes by itself once the turn ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let busy: string | null = 'ACP turns are open'
    const conn = link({ daemonStartedAt: Date.now() - 10 * 60_000 })
    const { u, update } = updater({ minGapMs: 2 * 3600_000, busy: async () => busy }, conn)
    const answer = u.request(1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await answer).toMatchObject({ phase: 'postponed', message: 'waiting: ACP turns are open' })
    busy = null
    await vi.advanceTimersByTimeAsync(60)
    expect(u.state.phase).toBe('updated')
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()
  })

  // 2026-11-25: the ask lived on the connection object, and a reconnect that made a new one lost it.
  it('asked and put off, the ask holds for a new updater of the host (a new connection): its automatic try goes past the gap', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const conn = link({ daemonStartedAt: Date.now() - 10 * 60_000 })
    const first = updater({ minGapMs: 2 * 3600_000, busy: async () => 'ACP turns are open' }, conn)
    const answer = first.u.request(1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await answer).toMatchObject({ phase: 'postponed', message: 'waiting: ACP turns are open' })
    first.u.stop()
    const { u, update } = updater({ minGapMs: 2 * 3600_000 }, link({ daemonStartedAt: Date.now() - 10 * 60_000 }))
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(60)
    expect(u.state.phase).toBe('updated')
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()
  })

  // Review r2, low C: a grant revoked before the upload takes the ask with it.
  it('an ask whose grant is revoked before the upload leaves no ask: the next automatic try waits for the gap', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const conn = link({ daemonStartedAt: Date.now() - 10 * 60_000 })
    const { u, update } = updater({ minGapMs: 2 * 3600_000 }, conn)
    let asks = 0
    const answer = u.request(1_000, () => { if (++asks > 1) throw new Error('the grant was revoked') })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await answer).toMatchObject({ phase: 'skipped', skip: 'refused' })
    // Past the cooldown its try set, so the gap is what decides now.
    u.schedule(COOLDOWN + 10)
    await vi.advanceTimersByTimeAsync(COOLDOWN + 50)
    expect(u.state).toMatchObject({ phase: 'skipped', skip: 'recent' })
    expect(update).not.toHaveBeenCalled()
    u.stop()
  })

  it('its view, read on every status frame, never hashes the build (no sync work on a request path)', () => {
    // 2026-11-04 review: the getter asked expectedVersion() (a sync hash of the daemon file) on every getDaemonConnectState.
    const expectedVersion = vi.fn(() => NEW)
    const { u } = updater({ expectedVersion })
    for (let i = 0; i < 20; i++) expect(u.view).toBeNull()
    expect(expectedVersion).not.toHaveBeenCalled()
  })

  it('a connect settles, then updates the managed service in the scope its status names', async () => {
    const { u, update, conn } = updater()
    u.schedule()
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    expect(update).toHaveBeenCalledTimes(1)
    const [source, version, io, scope] = update.mock.calls[0] as unknown as [{ binary: string }, string, { serviceUpdate?: unknown }, string]
    // The file its service runs now is the base a delta is planned from (daemon-service-update.ts).
    expect(source).toEqual({ binary: '/srv/daemon-darwin-arm64', base: conn.serviceExecutable })
    expect(version).toBe(NEW)
    expect(scope).toBe('user')
    expect(typeof io.serviceUpdate).toBe('function')
    // It asks the host for host_exec runs first (exec-runs-hold.ts), then reads the service.
    expect(conn.sends).toEqual(['exec.list', 'exec.run'])
    // The status line names the service file quoted (a Mac's install root has spaces), and the
    // host's macOS guard would let it run.
    // It prints a marker first: only what follows it is the answer, never what the login profile printed.
    expect(conn.lines[0]).toMatch(/^printf '%s\\n' walnut-update-output-[0-9a-f]{8}; /)
    expect(conn.lines[0].endsWith(`; '${conn.serviceExecutable}' walnut daemon status 2>/dev/null || true`)).toBe(true)
    expect(permissionRisk(conn.lines[0], '/', '/Users/u')).toBeNull()
    u.stop()
  })

  it('holds a host whose setting says autofix: false, says so once, and updates it on request', async () => {
    const warn = vi.spyOn(log.session, 'warn')
    const { u, update } = updater({ autofixOff: async () => 'config' })
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('held'))
    // Each scheduled check replaces the state when it ends: wait for it to end held again.
    for (let i = 0; i < 2; i++) {
      const prev = u.state
      u.schedule(0)
      await vi.waitFor(() => { expect(u.state).not.toBe(prev); expect(u.state.phase).toBe('held') }, { timeout: 10_000, interval: 10 })
    }
    expect(update).not.toHaveBeenCalled()
    expect(warn.mock.calls.filter(([m]) => /held by the host setting/.test(String(m)))).toHaveLength(1)
    const asked = await u.request()
    expect(['running', 'updated']).toContain(asked.phase)
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()
  })

  // The asker's gate is read before each step that changes the host, not only before the dial: the
  // update may wait for an automatic check, read the host, upload and hand over, and a grant revoked
  // in between must not replace the daemon.
  describe('the asker\'s gate (host_daemon_update under a task\'s grant)', () => {
    const revoked = () => { throw new Error('This task\'s grant to use box-one was revoked while this call waited; nothing ran there.') }

    it('a gate that refuses when the run would start starts nothing', async () => {
      const { u, update, conn } = updater({ autofixOff: async () => 'config' })
      await expect(u.request(undefined, revoked)).rejects.toThrow(/was revoked while this call waited/)
      expect(update).not.toHaveBeenCalled()
      expect(conn.sends).toEqual([])
      u.stop()
    })

    it('a gate that refuses while the host is read uploads nothing', async () => {
      let allowed = true
      const { u, update } = updater({ autofixOff: async () => 'config', target: async () => { allowed = false; return 'darwin-arm64' } })
      const s = await u.request(undefined, () => { if (!allowed) revoked() })
      expect(s).toMatchObject({ phase: 'skipped', skip: 'refused', message: expect.stringContaining('was revoked') })
      expect(update).not.toHaveBeenCalled()
      u.stop()
    })

    it('a gate that refuses after the upload holds the handover: the host keeps its daemon', async () => {
      let allowed = true
      const base = link()
      const conn = link({
        async send(cmd, params) {
          if (cmd === 'fs.writePart') { base.sends.push(cmd); return { ok: true, done: true, sha256: params?.sha256 } }
          return base.send(cmd, params)
        },
      })
      const update = vi.fn(async (_src: unknown, _v: string, io: { serviceUpdate?: (o: { command: string; directory: string; executable: string }) => Promise<string> }) => {
        allowed = false // the upload is on the host; the user revokes now
        await io.serviceUpdate!({ command: 'walnut daemon update', directory: '/tmp/open-walnut-update.gate1', executable: '/x/walnut' })
      })
      const { u } = updater({ autofixOff: async () => 'config', update: update as never, io: { holdWaitMs: 10, sleep: () => new Promise((r) => setTimeout(r, 1)) } }, conn)
      await u.request(undefined, () => { if (!allowed) revoked() })
      await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
      expect(u.state.message).toContain('was revoked')
      // The update script was written, the detached start never ran.
      expect(base.sends).toContain('fs.writePart')
      expect(base.lines.filter((l) => l.includes('update.sh'))).toEqual([])
      u.stop()
    })
  })

  it('touches nothing on a host whose daemon is current, unmanaged, or from a test server', async () => {
    for (const over of [{ conn: link({ daemonVersion: NEW }) }, { conn: link({ daemonStartup: 'on-demand' }) }, { testServer: () => true }] as Array<Partial<NetUpdaterDeps> & { conn?: NetUpdateLink }>) {
      const { u, update } = updater(over, over.conn ?? link())
      const s = await u.request()
      expect(s.phase).toBe('skipped')
      expect(update).not.toHaveBeenCalled()
    }
  })

  it('a status that is not a user or cron service of Walnut\'s changes nothing', async () => {
    const conn = link({ async send() { return { ok: true, exitCode: 0, output: JSON.stringify({ installed: true, scope: 'system' }) } } })
    const { u, update } = updater({}, conn)
    expect(await u.request()).toMatchObject({ phase: 'skipped', skip: 'unmanaged' })
    expect(update).not.toHaveBeenCalled()
  })

  it('writes in flight postpone it, and it goes ahead once they are done', async () => {
    let writes = 1
    const { u, update } = updater({ hold: () => (writes > 0 ? '1 write in flight' : null) })
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
    expect(update).not.toHaveBeenCalled()
    writes = 0
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()
  })

  // Pods opened together come due together, and each draws tens of MB over the one uplink (core/pods/update-turns.ts).
  it('of many task pods due at once a few go, the next once one ended; a request and any other machine wait for none', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const warn = vi.spyOn(log.session, 'warn'), info = vi.spyOn(log.session, 'info')
    const ends: Array<() => void> = []
    const slow = vi.fn(() => new Promise<void>((r) => { ends.push(r) }))
    const pods = Array.from({ length: POD_UPDATES_AT_ONCE + 2 }, (_, i) => updater({ update: slow, target: async () => 'linux-x64' }, link({ host: `pod-${i}` })))
    for (const p of pods) p.u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(slow).toHaveBeenCalledTimes(POD_UPDATES_AT_ONCE)
    const waiting = pods.filter((p) => p.u.state.skip === 'pod-turn')
    expect(waiting.map((p) => p.u.state.message)).toEqual([POD_UPDATE_WHY, POD_UPDATE_WHY])
    // Waiting in line is no warning: some forty pods each said it at a deploy.
    const isWait = ([m]: unknown[]) => m === 'DaemonConnection: host network daemon not updated'
    expect(warn.mock.calls.filter(isWait)).toEqual([])
    expect(info.mock.calls.filter(isWait)).toHaveLength(2)
    // A person's own ask, and a machine that is no pod, are not in that line.
    const desk = updater()
    desk.u.schedule(0)
    void waiting[1].u.request()
    await vi.advanceTimersByTimeAsync(50)
    expect(desk.update).toHaveBeenCalledTimes(1)
    expect(slow).toHaveBeenCalledTimes(POD_UPDATES_AT_ONCE + 1)
    // A second updater of a pod that is going (its link came back): it ends no turn but its own.
    const twin = updater({ update: slow, target: async () => 'linux-x64' }, link({ host: 'pod-0' }))
    twin.u.schedule(0)
    await vi.advanceTimersByTimeAsync(POD_UPDATE_WAIT_MS + 10_000)
    expect(slow).toHaveBeenCalledTimes(POD_UPDATES_AT_ONCE + 1)
    twin.u.stop()
    ends[0]()
    await vi.advanceTimersByTimeAsync(POD_UPDATE_WAIT_MS + 10_000)
    expect(slow).toHaveBeenCalledTimes(POD_UPDATES_AT_ONCE + 2)
    for (const e of ends) e()
    await vi.advanceTimersByTimeAsync(100)
    for (const p of [...pods, desk]) p.u.stop()
  })

  it('a pod that only runs tests is updated once a day at most, never over its tests; what this server needs of it, or a request, goes at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const since = Date.now() - 23 * 3600_000
    // Its server just woke, long behind: neither its age nor the 3 h bound decides.
    const conn = link({ host: 'pod-test-7', daemonStartedAt: Date.now() - 60_000 })
    for (let h = 3; h >= 0; h--) daemonUpdateOverdue('pod-test-7', OLD, true, Date.now() - h * 3600_000)
    const testPodSince = vi.fn(async () => since)
    let runs: string | null = '1 test runs there'
    const pod = updater({ recheckMs: 60_000, minGapMs: 2 * 3600_000, testPodSince, busy: async () => runs }, conn)
    pod.u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(pod.u.state).toMatchObject({ phase: 'skipped', skip: 'test-pod', until: since + 24 * 3600_000 })
    expect(testPodSince).toHaveBeenCalledWith('pod-test-7', OLD, expect.any(Number))
    expect(hostUpdateGap('pod-test-7').holds).toBe(true)
    await vi.advanceTimersByTimeAsync(3600_000 + 60_000)
    expect(pod.u.state).toMatchObject({ phase: 'postponed' })
    await vi.advanceTimersByTimeAsync(5 * 3600_000)
    expect(pod.update).not.toHaveBeenCalled()
    runs = null
    await vi.advanceTimersByTimeAsync(60_000)
    expect(pod.update).toHaveBeenCalledTimes(1)
    pod.u.stop()

    const asked = updater({ testPodSince: async () => Date.now() }, link({ host: 'pod-test-8' }))
    void asked.u.request()
    expect(hostUpdateGap('pod-test-9').need('snapshot-v1', OLD)).toBe(true)
    const lacks = updater({ testPodSince: async () => Date.now() }, link({ host: 'pod-test-9' }))
    lacks.u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(asked.update).toHaveBeenCalledTimes(1)
    expect(lacks.update).toHaveBeenCalledTimes(1)
    // A machine of such a name that is no test pod of this Walnut is updated like any other.
    const named = updater({ testPodSince: async () => null }, link({ host: 'pod-test-lab' }))
    named.u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(named.update).toHaveBeenCalledTimes(1)
    asked.u.stop(); lacks.u.stop(); named.u.stop()
  })

  it('a task pod that lacks what this server needs waits for no turn: it cannot be used until then', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const ends = Array.from({ length: POD_UPDATES_AT_ONCE }, (_, i) => takePodUpdateTurn(`pod-held-${i}`)!)
    expect(takePodUpdateTurn('pod-late')).toBeNull()
    expect(hostUpdateGap('pod-lacks').need('snapshot-v1', OLD)).toBe(true)
    const lacks = updater({}, link({ host: 'pod-lacks' })), plain = updater({}, link({ host: 'pod-plain' }))
    lacks.u.schedule(0); plain.u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(lacks.update).toHaveBeenCalledTimes(1)
    expect(plain.u.state).toMatchObject({ phase: 'skipped', skip: 'pod-turn' })
    for (const e of ends) { e(); e() }
    lacks.u.stop(); plain.u.stop()
  })

  it('a task pod that only cannot say yet that it is idle waits for its turn, and not for two hours of running', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { POD_QUIET_CAPABILITY } = await import('../../src/pods/quiet.js')
    const { capabilityByBuild, daemonUpdateGapHold } = await import('../../src/providers/daemon-update-gap.js')
    expect(capabilityByBuild(POD_QUIET_CAPABILITY)).toBe(true)
    expect(daemonUpdateGapHold({ host: 'pod-woke', ageMs: 60_000, gapMs: 2 * 3_600_000, needs: POD_QUIET_CAPABILITY })).toBeNull()
    const ends = Array.from({ length: POD_UPDATES_AT_ONCE }, (_, i) => takePodUpdateTurn(`pod-held-${i}`)!)
    expect(hostUpdateGap('pod-woke').need(POD_QUIET_CAPABILITY, OLD)).toBe(true)
    const woke = updater({}, link({ host: 'pod-woke' }))
    woke.u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(woke.u.state).toMatchObject({ phase: 'skipped', skip: 'pod-turn' })
    for (const e of ends) e()
    woke.u.stop()
  })

  // 2026-12-09: an update's upload right after a wake took the links a person waits on (daemon-update-settle.ts).
  it('right after a wake or a network change an automatic update waits for the network to settle; a request does not', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { u, update } = updater()
    noteHostSignal(Date.now())
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(10)
    expect(u.state).toMatchObject({ phase: 'postponed', message: `waiting: ${NETWORK_SETTLE_WHY}` })
    expect(update).not.toHaveBeenCalled()
    // Not asked again every minute meanwhile: once, when the window ends.
    await vi.advanceTimersByTimeAsync(UPDATE_SETTLE_AFTER_SIGNAL_MS - 60_000)
    expect(update).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000 + 5_000 + 100)
    expect(u.state.phase).toBe('updated')
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()

    const asked = updater()
    noteHostSignal(Date.now())
    const answer = asked.u.request(1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await answer).toMatchObject({ phase: 'updated' })
    expect(asked.update).toHaveBeenCalledTimes(1)
    asked.u.stop()
  })

  it('a build with a capability this server needs is not held by the network wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const conn = link()
    const { u, update } = updater({}, conn)
    expect(hostUpdateGap(conn.host).need('snapshot-v1', conn.daemonVersion)).toBe(true)
    noteHostSignal(Date.now())
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(u.state.phase).toBe('updated')
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()
  })

  it('host_exec runs on the host postpone it before anything is uploaded, also on request; it goes ahead once they end', async () => {
    // 2026-11-03: a deploy updated a Mac's daemon under a five minute iOS test run there through host_exec.
    let runs = [{ jobId: 'hx-ios', running: true }]
    const base = link()
    const conn = link({
      async send(cmd, params) {
        if (cmd === 'exec.list') { base.sends.push(cmd); return { ok: true, jobs: runs } }
        return base.send(cmd, params)
      },
    })
    const { u, update } = updater({}, conn)
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
    expect(u.state.message).toBe('waiting: 1 host_exec run on the host would end when its Walnut server restarts')
    expect(update).not.toHaveBeenCalled()
    expect(base.lines).toEqual([])
    // Someone asks for it: the run still holds it, and the answer says why.
    expect(await u.request()).toMatchObject({ phase: 'postponed', message: 'waiting: 1 host_exec run on the host would end when its Walnut server restarts' })
    expect(update).not.toHaveBeenCalled()
    runs = []
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()
  })

  // The same hold as an SSH host's (DaemonConnection.acpTurnsOpen) and this Mac's (local-daemon.ts):
  // the swap ends a running Codex turn. The daemon's acp-busy.json is read over the link.
  describe('open ACP turns on the host (acp-busy.json, read over the link)', () => {
    let dir = ''
    beforeEach(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'net-acp-'))
      setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    })
    afterEach(async () => {
      setAcpUpgradeHoldFileForTest(null)
      await fs.rm(dir, { recursive: true, force: true })
    })

    /** A link whose daemon runs from /srv/walnut-daemon and says `busy()` in its acp-busy.json. */
    function acpLink(busy: () => string | null) {
      const base = link()
      const reads: string[] = []
      const conn = link({
        daemonDir: '/srv/walnut-daemon/',
        async send(cmd, params) {
          if (cmd === 'exec.list') { base.sends.push(cmd); return { ok: true, jobs: [] } }
          if (cmd === 'fs.read') {
            reads.push(String((params as { path: string }).path))
            const data = busy()
            return data === null ? { ok: false, error: 'ENOENT' } : { ok: true, data }
          }
          return base.send(cmd, params)
        },
      })
      return { conn, base, reads }
    }

    it('postpone it before anything runs or is uploaded, also on request; it goes ahead once the turns end', async () => {
      let busySids = ['codex-turn-1', 'codex-turn-2']
      const { conn, base, reads } = acpLink(() => JSON.stringify({ busySids, updatedAt: Date.now() }))
      const { u, update } = updater({}, conn)
      u.schedule(0)
      await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
      expect(u.state.message).toBe('waiting: 2 ACP turns open on the host would end when its Walnut server restarts')
      expect(reads[0]).toBe('/srv/walnut-daemon/acp-busy.json')
      expect(update).not.toHaveBeenCalled()
      expect(base.lines).toEqual([])
      expect(await u.request()).toMatchObject({ phase: 'postponed', message: 'waiting: 2 ACP turns open on the host would end when its Walnut server restarts' })
      expect(update).not.toHaveBeenCalled()
      busySids = []
      await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
      expect(update).toHaveBeenCalledTimes(1)
      u.stop()
    })

    it('a stale busy file (its daemon died), no file, or a daemon that does not say its dir holds nothing', async () => {
      for (const conn of [
        acpLink(() => JSON.stringify({ busySids: ['codex-turn-1'], updatedAt: Date.now() - 3 * 60_000 })).conn,
        acpLink(() => null).conn,
        link({ daemonDir: null, async send(cmd, params) { return cmd === 'exec.list' ? { ok: true, jobs: [] } : link().send(cmd, params) } }),
      ]) {
        const { u, update } = updater({}, conn)
        u.schedule(0)
        await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
        expect(update).toHaveBeenCalledTimes(1)
        u.stop()
      }
    })

    it('turns open past the hold limit no longer hold it (the same per-host clock as an SSH host)', async () => {
      const now = Date.now()
      await fs.writeFile(path.join(dir, 'holds.json'), JSON.stringify({ 'box-one': { since: now - ACP_UPGRADE_HOLD_MAX_MS - 60_000, seen: now - 30_000 } }))
      setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
      const { conn } = acpLink(() => JSON.stringify({ busySids: ['codex-turn-never-closed'], updatedAt: Date.now() }))
      const { u, update } = updater({}, conn)
      u.schedule(0)
      await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
      expect(update).toHaveBeenCalledTimes(1)
      u.stop()
    })
  })

  it('overdue (behind past the bound), host_exec runs no longer hold it and a daemon that can is asked to go over its work', async () => {
    // Hold reasons that take turns must not keep a host on an old daemon without a bound (daemon-update-behind.ts).
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'net-overdue-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    try {
      const now = Date.now()
      for (let t = now - DAEMON_UPDATE_BEHIND_MAX_MS - 60_000; t < now; t += 30 * 60_000) daemonUpdateOverdue('box-one', OLD, true, t)
      for (const [caps, overBusy] of [[[...ALL_CAPS, 'service-update-force-v1'], true], [[...ALL_CAPS], true]] as const) {
        const base = link({ hasCapability: (c) => (caps as readonly string[]).includes(c) })
        const conn = link({
          hasCapability: base.hasCapability,
          async send(cmd, params) {
            if (cmd === 'exec.list') return { ok: true, jobs: [{ jobId: 'hx-forever', running: true }] }
            return base.send(cmd, params)
          },
        })
        // From the launch on (after the upload), this server's file changes to the host wait for the
        // swap (daemon-over-busy.ts); the upload itself is not held.
        const order: string[] = []
        const fence = vi.fn(() => { order.push('fence'); return () => { order.push('release') } })
        const host = conn.send.bind(conn)
        conn.send = async (cmd, params) => {
          if (cmd === 'fs.writePart') return { ok: true, done: true, sha256: (params as { sha256: string }).sha256 }
          if (cmd === 'fs.read') return { ok: true, data: String((params as { path: string }).path).endsWith('update.done') ? 'done' : '{"ok":true}' }
          if (cmd === 'exec.run' && String((params as { argv?: string[] }).argv?.[2] ?? (params as { command?: string }).command).includes('setsid')) {
            order.push('launch')
            return { ok: true, exitCode: 0, output: 'walnut-update-started' }
          }
          return host(cmd, params)
        }
        const update = vi.fn(async (_s: unknown, _v: unknown, io: { serviceUpdate?: (o: { command: string; directory: string; executable: string }) => Promise<string> }) => {
          order.push('upload')
          await io.serviceUpdate!({ command: 'walnut daemon update', directory: '/tmp/open-walnut-update.abc123', executable: '/x/walnut' })
        })
        const { u } = updater({ fence, update: update as never, io: { pollMs: 5, waitMs: 2_000, holdWaitMs: 50 } }, conn)
        u.schedule(0)
        await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
        expect(update).toHaveBeenCalledTimes(1)
        expect((update.mock.calls[0] as unknown[])[4]).toEqual({ overBusy, onBuildFailed: expect.any(Function) })
        expect(order).toEqual(['upload', 'fence', 'launch', 'release'])
        u.stop()
      }
    } finally {
      setAcpUpgradeHoldFileForTest(null)
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('a busy refusal is a postponement, never a failure: on the busy clock, not before the cooldown, and overdue within minutes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'net-busy-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    vi.useFakeTimers()
    try {
      // [overdue, cooldown, the wait before the second try]
      for (const [late, cooldownMs, waitMs] of [[false, 40, 60_000], [false, 10 * 60_000, 10 * 60_000], [true, 10 * 60_000, 60_000]] as const) {
        resetBusyRetryForTest()
        if (late) { const now = Date.now(); for (let t = now - DAEMON_UPDATE_BEHIND_MAX_MS - 60_000; t < now; t += 30 * 60_000) daemonUpdateOverdue('box-one', OLD, true, t) }
        let calls = 0
        const { u } = updater({
          cooldownMs,
          update: vi.fn(async () => { calls += 1; if (calls === 1) throw new Error('Managed daemon update failed: service.handover: running host_exec jobs must finish first') }),
        })
        u.schedule(0)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(u.state.phase).toBe('postponed')
        expect(calls).toBe(1)
        await vi.advanceTimersByTimeAsync(waitMs - 2_000)
        expect(calls).toBe(1)
        await vi.advanceTimersByTimeAsync(2_000)
        expect(u.state.phase).toBe('updated')
        expect(calls).toBe(2)
        u.stop()
      }
    } finally {
      vi.useRealTimers()
      resetBusyRetryForTest()
      setAcpUpgradeHoldFileForTest(null)
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  // Overdue is read when the refusal arrives, not when the try starts: the bound can pass during the try.
  it('a try refused as busy after the bound passed during it asks again within minutes, not after the cooldown', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'net-busy-late-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    vi.useFakeTimers()
    try {
      resetBusyRetryForTest()
      // Behind for the bound less 30 s: not overdue when the try starts.
      const now = Date.now()
      for (let t = now - DAEMON_UPDATE_BEHIND_MAX_MS + 30_000; t < now; t += 30 * 60_000) daemonUpdateOverdue('box-one', OLD, true, t)
      let calls = 0
      const { u } = updater({
        cooldownMs: 10 * 60_000,
        update: vi.fn(async () => {
          calls += 1
          if (calls === 1) {
            // The upload and the ask take a minute: the bound passes meanwhile.
            await new Promise((resolve) => setTimeout(resolve, 60_000))
            throw new Error('Managed daemon update failed: service.handover: active ACP workers or relay requests must finish first (open: 1 relay request)')
          }
        }),
      })
      u.schedule(0)
      await vi.advanceTimersByTimeAsync(61_000)
      expect(u.state.phase).toBe('postponed')
      expect(calls).toBe(1)
      // Overdue: on the busy clock's overdue wait (a minute here), well before the 10 min cooldown.
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(calls).toBe(2)
      expect(u.state.phase).toBe('updated')
      u.stop()
    } finally {
      vi.useRealTimers()
      resetBusyRetryForTest()
      setAcpUpgradeHoldFileForTest(null)
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  // host_daemon_update over_busy (2026-11-25: a host this busy refused every asked update, so the build never landed).
  it('asked with over_busy, the asked build goes over the host\'s work on this try and the next; a plain ask or another build waits for it', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'net-over-busy-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    vi.useFakeTimers()
    try {
      resetBusyRetryForTest()
      const BUSY = 'Managed daemon update failed: service.handover: active ACP workers or relay requests must finish first (open: 2 ACP workers, 14 relay requests)'
      const over: unknown[] = []
      let refusals = 1
      let expected = NEW
      let execRun = true
      const { u } = updater({
        cooldownMs: 40,
        expectedVersion: () => expected,
        // A host_exec run the plain ask waits for (exec-runs-hold.ts).
        busy: async () => (execRun ? '1 host_exec run is running on the host' : null),
        update: vi.fn(async (...a: unknown[]) => {
          over.push((a[4] as { overBusy?: boolean }).overBusy)
          if (refusals > 0) { refusals -= 1; throw new Error(BUSY) }
        }),
      })
      // Plain: held by the host_exec run, nothing sent.
      void u.request()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(u.state).toMatchObject({ phase: 'postponed', message: 'waiting: 1 host_exec run is running on the host' })
      expect(over).toEqual([])
      // Plain again, the run ended: refused as busy, and the answer names what is open and what over_busy does.
      execRun = false
      void u.request()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(over).toEqual([false])
      expect(u.state.message).toBe(`waiting: the host's Walnut server is busy (open there: 2 ACP workers, 14 relay requests); host_daemon_update box-one with over_busy goes ahead now: ${OVER_BUSY_GOES_OVER}`)
      // With over_busy: past the run, the CLI goes over the daemon's work; refused once, the next automatic try goes over it too.
      execRun = true
      refusals = 1
      void u.request(undefined, undefined, { overBusy: true })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(over).toEqual([false, true])
      expect(u.state.message).toBe('waiting: the host\'s Walnut server is busy (open there: 2 ACP workers, 14 relay requests)')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(over).toEqual([false, true, true])
      expect(u.state.phase).toBe('updated')
      // Another build expected now, never asked for: it waits for the run again.
      expected = 'walnut-daemon-newer00000'
      u.schedule(0)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(u.state).toMatchObject({ phase: 'postponed', message: 'waiting: 1 host_exec run is running on the host' })
      expect(over).toEqual([false, true, true])
      u.stop()
    } finally {
      vi.useRealTimers()
      resetBusyRetryForTest()
      setAcpUpgradeHoldFileForTest(null)
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  // Review of 116bec87dc: the over_busy ask lived for the server's life, had no bound on this path,
  // and a revoked grant still forced on the automatic retries. Each case failed before its fix.
  describe('an over_busy ask ends', () => {
    const BUSY = 'Managed daemon update failed: service.handover: active ACP workers or relay requests must finish first (open: 2 ACP workers, 14 relay requests)'
    let dir = ''
    beforeEach(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'net-over-busy-end-'))
      setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
      resetBusyRetryForTest()
    })
    afterEach(async () => {
      resetBusyRetryForTest()
      resetDaemonUpdateClaims()
      setAcpUpgradeHoldFileForTest(null)
      await fs.rm(dir, { recursive: true, force: true })
    })
    /** The next automatic try, now: past the busy clock a refusal set. */
    const nextAuto = async (u: NetDaemonUpdater) => {
      resetBusyRetryForTest()
      resetDaemonUpdateClaims()
      const before = u.checksEnded
      u.schedule(0)
      // The try it scheduled has ended (the phase before it may already read as a decision).
      await vi.waitFor(() => expect(u.checksEnded).toBeGreaterThan(before))
      // Every phase a decision ends in (an automatic try never sets 'running' without a swap).
      expect(['skipped', 'postponed', 'updated', 'running', 'failed']).toContain(u.state.phase)
    }

    it('once the asked build runs there: the host back on another build later is an automatic decision, never forced', async () => {
      const over: unknown[] = []
      const conn = link()
      const { u } = updater({ cooldownMs: 0, update: vi.fn(async (...a: unknown[]) => { over.push((a[4] as { overBusy?: boolean }).overBusy); throw new Error(BUSY) }) }, conn)
      await u.request(2_000, undefined, { overBusy: true })
      expect(over).toEqual([true])
      conn.daemonVersion = NEW
      await nextAuto(u)
      expect(u.state).toMatchObject({ phase: 'skipped', skip: 'current' })
      expect(hostUpdateGap('box-one').asked(NEW)).toBe(false)
      // Another Walnut sharing the daemon put its build back: nobody asks now.
      conn.daemonVersion = OLD
      await nextAuto(u)
      expect(over).toEqual([true, false])
      u.stop()
    })

    it('after MAX_FORCED_TRIES launches over the host\'s work that left it on another build: it waits for the work again', async () => {
      const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
      const base = link()
      const conn = link({
        async send(cmd, params) {
          if (cmd === 'fs.writePart') return { ok: true, done: true, sha256: (params as { sha256: string }).sha256 }
          if (cmd === 'fs.read') return { ok: true, data: String((params as { path: string }).path).endsWith('update.done') ? 'done' : '{"ok":true}' }
          if (cmd === 'exec.run' && String((params as { argv?: string[] }).argv?.[2] ?? (params as { command?: string }).command).includes('setsid')) {
            return { ok: true, exitCode: 0, output: 'walnut-update-started' }
          }
          return base.send(cmd, params)
        },
      })
      const over: unknown[] = []
      // Launched over the work, and the handover refused it: the host still runs the old build.
      const update = vi.fn(async (_s: unknown, _v: unknown, io: { serviceUpdate?: (o: { command: string; directory: string; executable: string }) => Promise<string> }, _scope: unknown, opts: { overBusy?: boolean }) => {
        over.push(opts.overBusy)
        await io.serviceUpdate!({ command: 'walnut daemon update', directory: '/tmp/open-walnut-update.cap123', executable: '/x/walnut' })
        throw new Error(BUSY)
      })
      const { u } = updater({ cooldownMs: 0, update: update as never, io: { pollMs: 5, waitMs: 2_000, holdWaitMs: 50 } }, conn)
      void u.request(2_000, undefined, { overBusy: true })
      await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
      for (let i = 1; i < MAX_FORCED_TRIES + 2; i++) await nextAuto(u)
      expect(over).toEqual([...Array(MAX_FORCED_TRIES).fill(true), false, false])
      expect(hostUpdateGap('box-one').forced).toEqual({ expected: NEW, n: MAX_FORCED_TRIES })
      expect(warn.mock.calls.map(([m]) => m)).toContain('DaemonConnection: daemon update asked over busy went over the host\'s work and it still runs another build; it waits for a quiet moment again')
      // Its busy answer offers over_busy again, and someone asking with it starts the bound over.
      expect(u.state.message).toContain('with over_busy goes ahead now')
      resetBusyRetryForTest()
      void u.request(2_000, undefined, { overBusy: true })
      await vi.waitFor(() => expect(over).toHaveLength(MAX_FORCED_TRIES + 3))
      expect(over.at(-1)).toBe(true)
      await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
      u.stop()
    })

    it('when the asker\'s grant is revoked: the automatic retry after it does not force', async () => {
      const over: unknown[] = []
      const { u } = updater({ cooldownMs: 0, update: vi.fn(async (...a: unknown[]) => { over.push((a[4] as { overBusy?: boolean }).overBusy); throw new Error(BUSY) }) })
      let revoked = false
      await u.request(2_000, () => { if (revoked) throw new Error('This task\'s grant to use box-one was revoked') }, { overBusy: true })
      expect(over).toEqual([true])
      revoked = true
      await nextAuto(u)
      expect(over).toEqual([true, false])
      expect(hostUpdateGap('box-one').asked(NEW)).toBe(false)
      u.stop()
    })

    it('asked with over_busy while an update of the build already runs, the answer says it counts from the next try', async () => {
      let finish!: () => void
      const { u } = updater({ update: vi.fn(() => new Promise<void>((r) => { finish = r })) })
      void u.request(2_000)
      await vi.waitFor(() => expect(u.state.phase).toBe('running'))
      expect((await u.request(10, undefined, { overBusy: true })).message).toBe(`${u.state.message}; over_busy counts from the next try`)
      expect(hostUpdateGap('box-one').overBusy(NEW)).toBe(true)
      finish()
      await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
      u.stop()
    })
  })

  it('a new server does not try before the busy clock says so; a request asks at once', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'net-busy-gate-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    try {
      resetBusyRetryForTest()
      noteBusyRefusal('box-one', OLD)
      const { u, update } = updater()
      u.schedule(0)
      await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
      expect(u.state.message).toContain('refused the last try as busy')
      expect(update).not.toHaveBeenCalled()
      u.stop()
      const asked = updater()
      expect((await asked.u.request()).phase).toBe('updated')
      expect(asked.update).toHaveBeenCalledTimes(1)
      asked.u.stop()
    } finally {
      resetBusyRetryForTest()
      setAcpUpgradeHoldFileForTest(null)
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('a skip that ends by itself is decided again when it ends, with no reconnect: an unknown system, the cooldown', async () => {
    vi.useFakeTimers()
    let probes = 0
    const { u, update } = updater({ cooldownMs: 1_000, target: async () => (++probes === 1 ? null : 'darwin-arm64') })
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(u.state).toMatchObject({ phase: 'skipped', skip: 'platform-unknown' })
    // A reconnect inside the cooldown is a cooldown skip, which keeps the timer to its end.
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(u.state).toMatchObject({ phase: 'skipped', skip: 'cooldown' })
    expect(update).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(7_000)
    expect(update).toHaveBeenCalledTimes(1)
    expect(u.state.phase).toBe('updated')
    u.stop()
  })

  it('a hold that outlasted its wait before the detached start is a postponement by a cooldown, not a failure', async () => {
    let calls = 0
    const { u } = updater({
      cooldownMs: 40,
      update: vi.fn(async () => { calls += 1; if (calls === 1) throw new NetUpdateHeldError('a send started') }),
    })
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    expect(calls).toBe(2)
    u.stop()
  })

  it('a failure keeps the running daemon, waits out the cooldown, then tries again later and later', async () => {
    vi.useFakeTimers()
    const update = vi.fn(async () => { throw new Error('Managed daemon update failed: busy') })
    const { u } = updater({ update, cooldownMs: 1_000 })
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(5)
    expect(u.state.phase).toBe('failed')
    expect(update).toHaveBeenCalledTimes(1)
    // A reconnect inside the cooldown does not try again.
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(5)
    expect(update).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(update).toHaveBeenCalledTimes(2)
    // The second failure waits twice as long.
    await vi.advanceTimersByTimeAsync(1_500)
    expect(update).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(600)
    expect(update).toHaveBeenCalledTimes(3)
    u.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(update).toHaveBeenCalledTimes(3)
  })

  // 2026-11-18 (Walnut Health "Background errors keep happening"): every "update failed" error of 3
  // days on a dev host was its link dropping during the ~100 MB upload, in the same millisecond.
  // Nothing changed on the host and the next connection tried again, so it is a postponement, as the
  // SSH path's stage failures are; a link that cuts LINK_CUTS_BEFORE_FAILURE tries in a row is a failure.
  it('an upload the link cut is postponed, not an error, until the link cuts it again and again', async () => {
    vi.useFakeTimers()
    const error = vi.spyOn(log.session, 'error')
    const conn = link()
    const update = vi.fn(async () => {
      ;(conn as { connected: boolean }).connected = false
      throw Object.assign(new Error('Daemon update upload failed; the installed service was not changed'), { name: 'DaemonUpdateStageError' })
    })
    const { u } = updater({ update, cooldownMs: 1_000 }, conn)
    const failedLines = () => error.mock.calls.filter(([m]) => String(m).startsWith('DaemonConnection: host network daemon update failed'))
    u.schedule(0)
    for (let cut = 1; cut < LINK_CUTS_BEFORE_FAILURE; cut++) {
      await vi.advanceTimersByTimeAsync(5)
      expect(update).toHaveBeenCalledTimes(cut)
      expect(u.state.phase).toBe('postponed')
      expect(u.state.message).toContain('the link dropped')
      expect(failedLines()).toHaveLength(0)
      // The link comes back; the next try waits out the cooldown (each try uploads the file again).
      ;(conn as { connected: boolean }).connected = true
      u.schedule(0)
      await vi.advanceTimersByTimeAsync(5)
      expect(update).toHaveBeenCalledTimes(cut)
      // The cooldown skip asks again when it ends (and 5 s more).
      await vi.advanceTimersByTimeAsync(6_100)
    }
    await vi.advanceTimersByTimeAsync(5)
    expect(update).toHaveBeenCalledTimes(LINK_CUTS_BEFORE_FAILURE)
    expect(u.state.phase).toBe('failed')
    expect(failedLines()).toHaveLength(1)
    u.stop()
  })

  // A sleeping machine can dark-wake for a short time, and the link of such a wake ends before an
  // upload begun in it is done. On a young link to a machine that sleeps, an automatic try waits until
  // the link outlived any dark wake, so no upload is cut and the cut count keeps its meaning for an
  // awake machine.
  it('waits out a young link to a sleeping machine before the upload, then goes; a machine that does not sleep goes at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const laptop = link({ linkUpSince: Date.now() })
    const { u, update } = updater({ machineSleeps: async () => true }, laptop)
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(update).not.toHaveBeenCalled()
    expect(u.state.phase).toBe('postponed')
    expect(u.state.message).toBe(`waiting: ${DARK_WAKE_HOLD_WHY}`)
    // The link outlives any dark wake: the machine is awake, and the try goes by itself.
    await vi.advanceTimersByTimeAsync(DARK_WAKE_LINK_MS + 10_000)
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()

    const devbox = link({ linkUpSince: Date.now() })
    const other = updater({ machineSleeps: async () => false }, devbox)
    other.u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(other.update).toHaveBeenCalledTimes(1)
    other.u.stop()
  })

  // The incident as it ran: dark wakes in a row, each link dying within its first minute.
  it('dark wakes in a row whose links die young start no upload at all, so no cut is counted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const error = vi.spyOn(log.session, 'error')
    const laptop = link({ linkUpSince: Date.now() })
    const { u, update } = updater({ machineSleeps: async () => true }, laptop)
    for (let wake = 0; wake < LINK_CUTS_BEFORE_FAILURE + 2; wake++) {
      ;(laptop as { connected: boolean; linkUpSince: number }).connected = true
      ;(laptop as { linkUpSince: number }).linkUpSince = Date.now()
      u.schedule(0)
      await vi.advanceTimersByTimeAsync(60_000)
      // Back to sleep: the link dies, the next wake comes ~16 min later.
      ;(laptop as { connected: boolean }).connected = false
      await vi.advanceTimersByTimeAsync(16 * 60_000)
    }
    expect(update).not.toHaveBeenCalled()
    expect(error.mock.calls.filter(([m]) => String(m).startsWith('DaemonConnection: host network daemon update failed'))).toHaveLength(0)
    u.stop()
  })

  it('someone\'s own request goes on a young link to a sleeping machine; a link with no known start is not held', async () => {
    const asked = updater({ machineSleeps: async () => true }, link({ linkUpSince: Date.now() }))
    await asked.u.request(5_000)
    await vi.waitFor(() => expect(asked.update).toHaveBeenCalledTimes(1))
    asked.u.stop()
    const unknown = updater({ machineSleeps: async () => true }, link())
    unknown.u.schedule(0)
    await vi.waitFor(() => expect(unknown.update).toHaveBeenCalledTimes(1))
    unknown.u.stop()
  })

  // 2026-12-11 (Walnut Health "Background errors keep happening"): a deploy restarted this server
  // while a dev host's update wrote its runner script (after the upload), and that write's plain
  // Error was logged as "update failed" though nothing had changed there. The real runner step here.
  it('a link that drops while the runner script is written is postponed, not an error', async () => {
    const error = vi.spyOn(log.session, 'error')
    const conn = link()
    const update = vi.fn(async () => {
      await runDetachedUpdate({
        run: async () => '', readText: async () => null,
        writeFile: async () => { ;(conn as { connected: boolean }).connected = false; return false },
      }, { command: '/x walnut daemon update --yes', directory: '/tmp/open-walnut-update.abc123', executable: '/x', scope: 'cron' })
    })
    const { u } = updater({ update: update as unknown as NetUpdaterDeps['update'] }, conn)
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
    expect(u.state.message).toContain('the link dropped')
    expect(error.mock.calls.filter(([m]) => String(m).startsWith('DaemonConnection: host network daemon update failed'))).toHaveLength(0)
    u.stop()
  })

  it('a stage failure while the link is up (the upload checked wrong, no daemon to send) stays a failure', async () => {
    const error = vi.spyOn(log.session, 'error')
    const update = vi.fn(async () => {
      throw Object.assign(new Error('Uploaded daemon version differs; the installed service was not changed'), { name: 'DaemonUpdateStageError' })
    })
    const { u } = updater({ update })
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('failed'))
    expect(error.mock.calls.filter(([m]) => String(m).startsWith('DaemonConnection: host network daemon update failed'))).toHaveLength(1)
    u.stop()
  })

  it('a try that goes through after cut uploads updates the host, with no failure on the way', async () => {
    vi.useFakeTimers()
    const conn = link()
    let calls = 0
    const update = vi.fn(async () => {
      calls += 1
      // Cut, cut, then applied.
      if (calls === 3) return 'applied' as const
      ;(conn as { connected: boolean }).connected = false
      throw Object.assign(new Error('Daemon update upload failed; the installed service was not changed'), { name: 'DaemonUpdateStageError' })
    })
    const { u } = updater({ update: update as unknown as NetUpdaterDeps['update'], cooldownMs: 1_000 }, conn)
    const phases: string[] = []
    u.schedule(0)
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(5)
      phases.push(u.state.phase)
      ;(conn as { connected: boolean }).connected = true
      await vi.advanceTimersByTimeAsync(1_100)
    }
    expect(phases).toEqual(['postponed', 'postponed', 'updated'])
    u.stop()
  })

  // 2026-11-04 review: a build that stopped the host's daemon and then did not start was tried
  // again after 10, 20, 40 min up to 6 h, each try stopping the healthy daemon once more.
  it('a build that stopped the daemon and did not stay serving is left a day, by a server started again too', async () => {
    vi.useFakeTimers()
    const file = path.join(os.tmpdir(), `walnut-net-backoff-${process.pid}-${Date.now()}.json`)
    process.env.WALNUT_BUILD_BACKOFF_FILE = file
    try {
      const update = vi.fn(async () => { throw Object.assign(new Error('Managed daemon update failed: the daemon never answered as ready'), { buildFailed: true }) })
      const first = updater({ update, cooldownMs: 1_000 })
      first.u.schedule(0)
      await vi.waitFor(() => expect(first.u.state.phase).toBe('failed'))
      expect(update).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(6 * 3600_000)
      expect(update).toHaveBeenCalledTimes(1)
      first.u.stop()
      await buildBackoffSettled()
      // The server started again (a deploy): its updater reads the day off from the file.
      const again = updater({ update, cooldownMs: 1_000 })
      again.u.schedule(0)
      await vi.waitFor(() => expect(again.u.state).toMatchObject({ phase: 'failed', message: expect.stringContaining('tried again in a day') }))
      expect(update).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(18 * 3600_000 + 1_000)
      await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2))
      again.u.stop()
    } finally {
      delete process.env.WALNUT_BUILD_BACKOFF_FILE
      await fs.rm(file, { force: true })
    }
  })

  it('an update the host deferred (launchd starting no jobs, a dark wake) is a postponement: no failure, no backoff, asked again after the cooldown', async () => {
    // 2026-11-04: a Mac in a dark wake loaded the new job and the restored one and started neither.
    vi.useFakeTimers()
    let calls = 0
    const update = vi.fn(async () => {
      calls += 1
      if (calls <= MAX_AUTO_FAILURES + 1) throw new Error('Managed daemon update failed: update deferred: launchd is starting no jobs in this login session now (a dark wake with the lid closed, or a login not finished); nothing was changed, and the running daemon keeps serving; ')
    })
    const { u } = updater({ update, cooldownMs: 1_000 })
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(5)
    expect(u.state).toMatchObject({ phase: 'postponed', message: expect.stringMatching(/^waiting: update deferred: launchd is starting no jobs/) })
    expect(u.view).toBeNull()
    // Every cooldown, never later and later, and never given up on.
    for (let n = 2; n <= MAX_AUTO_FAILURES + 1; n += 1) {
      await vi.advanceTimersByTimeAsync(1_000)
      expect(update).toHaveBeenCalledTimes(n)
    }
    expect(u.state.phase).toBe('postponed')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(u.state.phase).toBe('updated')
    u.stop()
  })

  it('stops trying a build by itself after MAX_AUTO_FAILURES failures, and tries it again on request', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(log.session, 'warn')
    const update = vi.fn(async () => { throw new Error('the update did not start detached from the daemon') })
    const { u } = updater({ update, cooldownMs: 1_000 })
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(update).toHaveBeenCalledTimes(MAX_AUTO_FAILURES)
    expect(u.state).toMatchObject({ phase: 'skipped', skip: 'gave-up' })
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(update).toHaveBeenCalledTimes(MAX_AUTO_FAILURES)
    expect(warn.mock.calls.filter(([, f]) => (f as { skip?: string })?.skip === 'gave-up')).toHaveLength(1)
    const asked = u.request()
    await vi.advanceTimersByTimeAsync(10)
    expect((await asked).phase).toBe('failed')
    expect(update).toHaveBeenCalledTimes(MAX_AUTO_FAILURES + 1)
    u.stop()
  })

  it('leaves a host alone once something there put another build back after this server updated it', async () => {
    const warn = vi.spyOn(log.session, 'warn')
    const conn = link()
    const { u, update } = updater({}, conn)
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    // The handover: the host comes back on this build, then its own Walnut puts its build back.
    Object.assign(conn, { daemonVersion: NEW })
    expect((await u.request()).skip).toBe('current')
    Object.assign(conn, { daemonVersion: OLD })
    for (let i = 0; i < 2; i++) {
      // The scheduled check replaces the state when it ends.
      const prev = u.state
      u.schedule(0)
      await vi.waitFor(() => {
        expect(u.state).not.toBe(prev)
        expect(u.state).toMatchObject({ phase: 'skipped', skip: 'contested' })
      }, { timeout: 10_000, interval: 10 })
    }
    expect(update).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls.filter(([, f]) => (f as { skip?: string })?.skip === 'contested')).toHaveLength(1)
    // Asked for, it moves the host again.
    await u.request()
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    expect(update).toHaveBeenCalledTimes(2)
    u.stop()
  })

  it('a request while an automatic check is still deciding waits for it, then goes past what held it', async () => {
    let answer!: (v: string | null) => void
    let first = true
    // The automatic check's read of the host setting is slow; every later read answers at once.
    const autofixOff = () => (first ? (first = false, new Promise<string | null>((r) => { answer = r })) : Promise.resolve('config'))
    const { u, update } = updater({ autofixOff })
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('checking'))
    const asked = u.request()
    await new Promise((r) => setTimeout(r, 20))
    answer('config')
    expect(['running', 'updated']).toContain((await asked).phase)
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()
  })

  it('one update at a time: a reconnect or a request while one runs joins it', async () => {
    let release!: () => void
    const update = vi.fn(() => new Promise<void>((r) => { release = r }))
    const { u } = updater({ update })
    const first = await u.request()
    expect(first.phase).toBe('running')
    u.schedule(0)
    await new Promise((r) => setTimeout(r, 30))
    expect((await u.request()).phase).toBe('running')
    expect(update).toHaveBeenCalledTimes(1)
    release()
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    u.stop()
  })

  describe('one update per daemon, whichever host name reaches it (daemon-update-claim.ts)', () => {
    // Earlier tests' updates leave their settle window behind: each case starts with no claim.
    beforeEach(() => resetDaemonUpdateClaims())
    afterEach(() => resetDaemonUpdateClaims())

    it('another name of the daemon updating it: nothing goes up, asked again later; once it ends badly, this one goes', async () => {
      const peer = await claimDaemonUpdate('box-two', async () => ['box-one', 'box-two'])
      if ('heldBy' in peer) throw new Error('the peer could not claim')
      const { u, update, conn } = updater({ sameDaemon: async () => ['box-one', 'box-two'] })
      u.schedule(0)
      await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
      expect(u.state.message).toContain('box-two reaches the same Walnut server and is updating it')
      expect(update).not.toHaveBeenCalled()
      // Not a byte of the build went up: only the host_exec and service reads at most.
      expect(conn.sends.filter((c) => c === 'fs.writePart')).toEqual([])
      peer.release(false)
      await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
      expect(update).toHaveBeenCalledTimes(1)
      u.stop()
    })

    it('its own update holds the other names while it runs and for the settle window after it went through', async () => {
      let release!: () => void
      const update = vi.fn(() => new Promise<void>((r) => { release = r }))
      const { u } = updater({ update, sameDaemon: async () => ['box-one', 'box-two'] })
      expect((await u.request()).phase).toBe('running')
      expect(await claimDaemonUpdate('box-two', async () => ['box-one'])).toEqual({ heldBy: 'box-one' })
      release()
      await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
      // Went through: the SSH name, whose own read may still show the old build, waits.
      expect(await claimDaemonUpdate('box-two', async () => ['box-one'])).toEqual({ heldBy: 'box-one' })
      u.stop()
    })

    it('an update the host refused as busy keeps the other names off on the server\'s one busy clock, never on its claim', async () => {
      // A busy refusal frees the claim, so one wait has one reason. The refusal is on the server's busy clock, which
      // every name reads (daemon-update-server.ts): with a clock per name, the other name would send the same build
      // up again.
      const update = vi.fn(async () => { throw new Error('service.handover: active ACP workers or relay requests must finish first') })
      const { u } = updater({ update, sameDaemon: async () => ['box-one', 'box-two'], sameDaemonNow: () => ['box-two'] })
      await u.request()
      await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
      expect('heldBy' in await claimDaemonUpdate('box-two', async () => ['box-one'])).toBe(false)
      expect(busyRetryLeftMs(updateServerName('box-two', ['box-one']), OLD)).toBeGreaterThan(0)
      u.stop()
    })

    it('a failed update frees the daemon for its other names at once', async () => {
      const update = vi.fn(async () => { throw new Error('the update did not start detached from the daemon') })
      const { u } = updater({ update, sameDaemon: async () => ['box-one', 'box-two'] })
      await u.request()
      await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))
      const next = await claimDaemonUpdate('box-two', async () => ['box-one'])
      expect('heldBy' in next).toBe(false)
      u.stop()
    })
  })

  it('reads the target with the probe, and sends a compiled server\'s walnut file as its gz', async () => {
    const probe = 'os=Darwin\narch=x86_64\nlibc=\ntranslated=1\nglibc=\nbits=\nloader=\n'
    const base = link()
    const conn = link({
      async send(cmd, params) {
        const line = Array.isArray(params?.argv) ? String((params.argv as string[])[2]) : String(params?.command)
        if (cmd === 'exec.run' && line.includes('uname -s')) { base.lines.push(line); return { ok: true, exitCode: 0, output: probe } }
        return base.send(cmd, params)
      },
    })
    const gz = Buffer.from('walnut file gz')
    const source = vi.fn(async () => ({ gz, id: 'build-1' }))
    const { u, update } = updater({ target: undefined, source }, conn)
    await u.request()
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    // An x86_64 shell under Rosetta on an Apple silicon Mac is that Mac's own arm64 target.
    expect(source).toHaveBeenCalledWith('darwin-arm64', NEW, expect.any(Function), { walnutFile: false })
    expect(update.mock.calls[0]![0]).toEqual({ binary: null, gz, base: base.serviceExecutable })
    // The status comes before the probe, and the probe is a line the macOS guard lets run.
    expect(base.lines.map((l) => (l.includes('uname -s') ? 'probe' : l.includes('daemon status') ? 'status' : l))).toEqual(['status', 'probe'])
    expect(permissionRisk(base.lines[1]!, '/', '/Users/u')).toBeNull()
    u.stop()
  })

  it('a lookup that found no daemon to send waits a cooldown before it looks again', async () => {
    const source = vi.fn(async () => ({ missing: 'this build has no daemon binary for linux-x64' }))
    const { u, update } = updater({ source, target: async () => 'linux-x64' })
    expect(await u.request()).toMatchObject({ phase: 'skipped', skip: 'no-binary' })
    u.schedule(0)
    await vi.waitFor(() => expect(u.state).toMatchObject({ phase: 'skipped', skip: 'cooldown' }), { timeout: 10_000, interval: 10 })
    expect(source).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
    u.stop()
  })

  // Drill round 2, N1: the round itself asks for the link's first look (a set not known yet), and the
  // look was refused there ("a daemon update is running") and never came back: it waits for the round.
  it('a service set look asked for from inside an update round waits for the round instead of being refused', async () => {
    const ask = { walnutId: '0123456789abcdef0123456789abcdef', home: '/Users/u/.open-walnut' }
    let look: Promise<{ set: string | null; message?: string }> | null = null
    const warn = vi.spyOn(log.session, 'warn')
    const target = vi.fn(async () => 'darwin-arm64' as const)
    const { u } = updater({
      target,
      // The look stops at the daemon file (none in this test), past the point where it was refused.
      source: async () => ({ missing: 'no daemon file in this test' }),
      sets: { ask: async () => ask, standing: async () => 'unknown' as const, set: () => '', named: async () => {}, check: () => { look = u.provisionSet(ask) }, looked: () => false },
    })
    expect(await u.request()).toMatchObject({ phase: 'skipped', skip: 'service-set' })
    // The look says its own failure (service-set-move-link.ts); waiting for it is no warning.
    expect(warn.mock.calls.filter(([m]) => m === 'DaemonConnection: host network daemon not updated')).toEqual([])
    expect(look).not.toBe(null)
    const got = await look!
    expect(got.message).toBe('no daemon file in this test')
    // It went on to read the host's system, as a look does.
    expect(target).toHaveBeenCalled()
    u.stop()
  })

  // The end of the look calls no update: on a steady link the host stayed on its old build until the link dropped.
  it('an update that waited for the look at the service set goes by itself once the look ended', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const ask = { walnutId: '0123456789abcdef0123456789abcdef', home: '/Users/u/.open-walnut' }
    let standing: 'unknown' | 'default' = 'unknown'
    const { u, update } = updater({
      sets: { ask: async () => ask, standing: async () => standing, set: () => '', named: async () => {}, check: () => {}, looked: () => standing !== 'unknown' },
    })
    u.schedule(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(u.state).toMatchObject({ phase: 'skipped', skip: 'service-set' })
    standing = 'default'
    await vi.advanceTimersByTimeAsync(SET_LOOK_RECHECK_MS + 10_000)
    expect(update).toHaveBeenCalledTimes(1)
    u.stop()
  })

  // macos_one_service: a set installed straight into the one Walnut service gets the walnut file
  // (it holds the server); a build with none for the host goes in as the daemon, and says why.
  it('a service set look with the service asks for the walnut file; none to be had: the daemon build, and the reason told', async () => {
    const ask = { walnutId: '0123456789abcdef0123456789abcdef', home: '/Users/u/.open-walnut' }
    const source = vi.fn(async (_t: string, _e: string, _s: unknown, o: { walnutFile?: boolean }) => ({ missing: o.walnutFile ? 'no walnut file for darwin-arm64 in this test' : 'no daemon file in this test' }))
    // A Mac with macos_one_service on: only there does a set go straight into the service.
    const { u } = updater({ source: source as never, target: async () => 'darwin-arm64', macos: async () => true })
    const unfit = vi.fn()
    const got = await u.provisionSet(ask, { serve: { serve: { home: ask.home, on: true }, onUnfit: unfit } })
    expect(source.mock.calls.map((c) => c[3])).toEqual([{ walnutFile: true }, { walnutFile: false }])
    expect(unfit).toHaveBeenCalledWith('no walnut file for darwin-arm64 in this test')
    expect(got.message).toBe('no daemon file in this test')
    // Without the service: the daemon build, as before, and nothing told.
    source.mockClear()
    await u.provisionSet(ask)
    expect(source.mock.calls.map((c) => c[3])).toEqual([{ walnutFile: false }])
    expect(unfit).toHaveBeenCalledTimes(1)
    u.stop()
  })

  it('a service set goes straight into the service only on a Mac with macos_one_service on', async () => {
    const ask = { walnutId: '0123456789abcdef0123456789abcdef', home: '/Users/u/.open-walnut' }
    const source = vi.fn(async (_t: string, _e: string, _s: unknown, o: { walnutFile?: boolean }) => ({ missing: o.walnutFile ? 'walnut file' : 'daemon file' }))
    // Off: the daemon build goes, and nothing is marked unfit (the mode decision gives the table's reason).
    const off = updater({ source: source as never, target: async () => 'darwin-arm64', macos: async () => false })
    const unfit = vi.fn()
    await off.u.provisionSet(ask, { serve: { serve: { home: ask.home, on: true }, onUnfit: unfit } })
    expect(source.mock.calls.map((c) => c[3])).toEqual([{ walnutFile: false }])
    expect(unfit).not.toHaveBeenCalled()
    off.u.stop()
    // A Linux set keeps today's install (it switches after its move): no walnut file, nothing told.
    source.mockClear()
    const linux = updater({ source: source as never, target: async () => 'linux-x64', macos: async () => true })
    const quiet = vi.fn()
    await linux.u.provisionSet(ask, { serve: { serve: { home: ask.home, on: true }, onUnfit: quiet } })
    expect(source.mock.calls.map((c) => c[3])).toEqual([{ walnutFile: false }])
    expect(quiet).not.toHaveBeenCalled()
    linux.u.stop()
  })

  it('never schedules for a host of another kind', async () => {
    const { u, update } = updater({ kind: () => 'ssh' })
    u.schedule(0)
    await new Promise((r) => setTimeout(r, 30))
    expect(u.state.phase).toBe('idle')
    expect(update).not.toHaveBeenCalled()
  })

  // Review round 2, H2: the look ended and the set is still unknown. The update line must target the
  // set the tail, snapshot, probation and marker watch: the default's daemon gets today's line (no
  // words, the host's CLI cannot pick its own set under a tail that watches the default).
  it('a set still unknown after the first look: the default\'s daemon gets today\'s update line, a set\'s daemon its own', async () => {
    const ask = { walnutId: '0123456789abcdef0123456789abcdef', home: '/Users/u/.open-walnut' }
    const sets = (hello: string) => ({
      ask: async () => ask, standing: async () => 'unknown' as const, set: () => hello, named: async () => {}, check: () => {}, looked: () => true,
    })
    for (const [hello, words] of [['', false], ['0123456789abcdef', true]] as const) {
      const { u, update } = updater({ sets: sets(hello) })
      expect(await u.request()).toMatchObject({ phase: 'updated' })
      const opts = (update.mock.calls[0] as unknown as [unknown, unknown, unknown, unknown, { walnut?: unknown; set?: string }])[4]
      expect(!!opts.walnut, `hello ${JSON.stringify(hello)}`).toBe(words)
      expect(opts.set ?? '').toBe(hello)
      u.stop()
    }
  })

  it('setWordsDue, the one rule of both paths (SSH too): the words only where the watched set is the one the CLI picks', () => {
    const ask = { walnutId: '0123456789abcdef0123456789abcdef', home: '/Users/u/.open-walnut' }
    expect(setWordsDue(null, 'default', '')).toBe(false)
    expect(setWordsDue(ask, 'unknown', '')).toBe(false)
    expect(setWordsDue(ask, 'unknown', '0123456789abcdef')).toBe(true)
    expect(setWordsDue(ask, 'default', '')).toBe(true)
    expect(setWordsDue(ask, 'own', '0123456789abcdef')).toBe(true)
  })
})

/**
 * 2026-11-04: a Mac went away during its own update and the server said nothing about why.
 * The detached runner leaves its record in the staging dir; the link drops, the server's
 * wait ends, and the record is read when the host is back.
 */
describe('an update whose answer never came back over the link', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const DIR = '/tmp/open-walnut-update.Abc123xyz9'

  /**
   * A host that runs the launcher, drops the link right after it (unless `stay`), and answers
   * fs.read from `files` while connected; `flaky` makes the link fail reads while it is up.
   */
  function awayLink(files: Map<string, string>, o: { stay?: boolean; flaky?: () => boolean } = {}) {
    const base = link()
    const conn = link({
      async send(cmd, params) {
        base.sends.push(cmd)
        if (cmd === 'exec.list') return { ok: true, jobs: [] }
        if (cmd === 'fs.writePart') return { ok: true, done: true, sha256: params?.sha256 }
        if (cmd === 'fs.read') {
          if (!conn.connected || o.flaky?.()) throw new Error('DaemonConnection not connected to box-one')
          const data = files.get(String(params?.path))
          return data === undefined ? { ok: false, error: 'ENOENT' } : { ok: true, data }
        }
        if (cmd === 'exec.run') {
          const line = Array.isArray(params?.argv) ? String((params.argv as string[])[2]) : String(params?.command)
          base.lines.push(line)
          if (line.includes('update.go')) {
            if (!o.stay) (conn as { connected: boolean }).connected = false
            return { ok: true, exitCode: 0, output: 'walnut-update-started pid=4242 group=4242 own=4100' }
          }
          if (line.includes('rm -rf')) return { ok: true, exitCode: 0, output: '' }
        }
        return base.send(cmd, params)
      },
    })
    return { conn, base }
  }

  function setup(files: Map<string, string>, o: Parameters<typeof awayLink>[1] & { waitMs?: number } = {}) {
    let now = 1_000_000_000
    const { conn, base } = awayLink(files, o)
    const update = vi.fn(async (_s: unknown, _v: unknown, io: RemoteDaemonUpdateIo) => {
      await io.serviceUpdate!({ command: `${DIR}/daemon walnut daemon update --yes --scope user --executable ${DIR}/daemon`, directory: DIR, executable: `${DIR}/daemon`, scope: 'user' })
      return 'applied' as const
    })
    const { u } = updater({
      update: update as unknown as NetUpdaterDeps['update'], cooldownMs: 60 * 60_000, now: () => now,
      io: { pollMs: 5, waitMs: o.waitMs ?? 60 },
    }, conn)
    return { u, conn, base, update, advance: (ms: number) => { now += ms } }
  }

  it('says updating while the host is away, lost after a while, and reads the failure with its reason once the host is back', async () => {
    const error = vi.spyOn(log.session, 'error')
    const files = new Map<string, string>()
    const { u, conn, base, advance } = setup(files)
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('failed'))
    expect(u.state.message).toContain('did not report back')
    // 2026-11-04 review 5: this logged "the running daemon keeps serving", which nobody could know.
    const said = error.mock.calls.map(([m]) => String(m)).filter((m) => m.startsWith('DaemonConnection: host network daemon update failed'))
    expect(said).toEqual(['DaemonConnection: host network daemon update failed; its answer did not come back over the link (it dropped during the update), so what the host runs is read once it is back'])
    expect(u.view).toMatchObject({ state: 'updating', at: 1_000_000_000 })
    advance(NET_UPDATE_LOST_AFTER_MS)
    expect(u.view).toMatchObject({ state: 'lost' })

    // The runner finished there: the update answered ok, and its tail had to put the previous config back.
    files.set(`${DIR}/update.done`, 'rc=0 tries=1 tail=restored\n')
    files.set(`${DIR}/update.out`, 'walnut daemon: note\n{"ok":true}\n')
    files.set(`${DIR}/update.tail`, 'outcome=restored\nno daemon answered within 90 s, so the previous service config was put back, and its daemon answers\n')
    ;(conn as { connected: boolean }).connected = true
    // Back on the link, its record not read yet: no word until the check reads it.
    expect(u.view).toBeNull()
    u.schedule(0)
    await vi.waitFor(() => expect(u.view).toMatchObject({ state: 'failed', at: 1_000_000_000 }))
    expect(u.view!.message).toBe('afterwards on the host: no daemon answered within 90 s, so the previous service config was put back, and its daemon answers')
    expect(error.mock.calls.some(([m]) => /did not go through \(read back once the host returned\)/.test(String(m)))).toBe(true)
    expect(base.lines.some((line) => line.endsWith(`rm -rf ${DIR}`))).toBe(true)
    // Read once: a later check does not read it again.
    const reads = base.sends.filter((c) => c === 'fs.read').length
    u.schedule(0)
    await new Promise((r) => setTimeout(r, 40))
    expect(base.sends.filter((c) => c === 'fs.read').length).toBe(reads)
    u.stop()
  })

  // 2026-11-29: a deploy restart stopped the updater while the host's runner worked; its wait
  // ended as "nobody waits" and was logged as a failed update, keeping the sessions health alarm
  // on, while the next server read the record back fine. Its own stop is no failure.
  it('logs no failure when this updater is stopped while the host runs the update', async () => {
    const error = vi.spyOn(log.session, 'error')
    const files = new Map<string, string>()
    const { u, base } = setup(files, { stay: true, waitMs: 60_000 })
    u.schedule(0)
    await vi.waitFor(() => expect(base.lines.some((line) => line.includes('update.go'))).toBe(true))
    u.stop()
    await vi.waitFor(() => expect(u.state.message).toContain('stopped waiting for the update'))
    expect(u.state.phase).toBe('running')
    expect(error.mock.calls.filter(([m]) => /network daemon update/.test(String(m)))).toEqual([])
    // The record stays to be read back by whoever reaches the host next.
    expect(base.lines.some((line) => line.endsWith(`rm -rf ${DIR}`))).toBe(false)
  })

  // 2026-11-04 review: a late record that said the build stopped the daemon and did not stay
  // serving only fed the status, and the next try within the hour stopped the daemon again.
  it('a record read back late that says the build did not stay serving holds the build a day, on disk', async () => {
    const file = path.join(os.tmpdir(), `walnut-net-late-${process.pid}-${Date.now()}.json`)
    process.env.WALNUT_BUILD_BACKOFF_FILE = file
    try {
      const files = new Map<string, string>()
      const { u, conn } = setup(files)
      u.schedule(0)
      await vi.waitFor(() => expect(u.state.phase).toBe('failed'))
      files.set(`${DIR}/update.done`, 'rc=1 tries=1 tail=serving\n')
      files.set(`${DIR}/update.out`, `${JSON.stringify({ ok: false, failure: { code: 'notReady', stopped: true, message: 'the new daemon never answered as ready', rollback: 'the previous service config was put back' } })}\n`)
      files.set(`${DIR}/update.tail`, 'outcome=serving\na daemon answers\n')
      ;(conn as { connected: boolean }).connected = true
      u.schedule(0)
      await vi.waitFor(() => expect(u.view).toMatchObject({ state: 'failed' }))
      await buildBackoffSettled()
      const kept = Object.values(JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, { expected: string; reason: string }>)
      expect(kept).toEqual([expect.objectContaining({ expected: NEW, reason: expect.stringContaining('never answered as ready') })])
      u.stop()
    } finally {
      delete process.env.WALNUT_BUILD_BACKOFF_FILE
      await fs.rm(file, { force: true })
    }
  })

  // 2026-11-04 review 4: the launched update lived in this server's memory, so a deploy during it
  // (the server restarted) left the next server no hold and no cooldown: it stopped the healthy
  // daemon once more for the same build, and never read or removed the runner's dir.
  it('a server restarted while the update ran reads its record back (kept from the launch): a build that failed is held, and no second update starts', async () => {
    const stamp = `${process.pid}-${Date.now()}`
    const unread = path.join(os.tmpdir(), `walnut-net-unread-${stamp}.json`)
    const backoff = path.join(os.tmpdir(), `walnut-net-unread-backoff-${stamp}.json`)
    process.env.WALNUT_UPDATE_UNREAD_FILE = unread
    process.env.WALNUT_BUILD_BACKOFF_FILE = backoff
    try {
      const files = new Map<string, string>()
      const first = setup(files, { waitMs: 5_000 })
      first.u.schedule(0)
      await vi.waitFor(() => expect(first.base.lines.some((line) => line.includes('update.go'))).toBe(true))
      // Kept on disk from the launch on, before any wait ended; then this server is stopped (a deploy).
      await updateStoresSettled()
      expect(Object.values(JSON.parse(await fs.readFile(unread, 'utf8')))).toEqual([expect.objectContaining({ directory: DIR, expected: NEW })])
      first.u.stop()
      // The runner finished: the new daemon never answered after the old one stopped.
      files.set(`${DIR}/update.done`, 'rc=1 tries=1 tail=serving\n')
      files.set(`${DIR}/update.out`, `${JSON.stringify({ ok: false, failure: { code: 'notReady', stopped: true, message: 'the new daemon never answered as ready', rollback: 'the previous service config was put back' } })}\n`)
      files.set(`${DIR}/update.tail`, 'outcome=serving\na daemon answers\n')
      // The hold is on disk before the host's record goes (2026-11-04 review 5: only asked for).
      let lines: string[] = []
      let removedFirst: boolean | null = null
      const writes = recordStoreWrites({ delayMs: 150, onDisk: (w) => { if (w === 'daemon-build-backoff.json:set') removedFirst = lines.some((line) => line.endsWith(`rm -rf ${DIR}`)) } })
      const second = setup(files)
      lines = second.base.lines
      ;(second.conn as { connected: boolean }).connected = true
      second.u.schedule(0)
      await vi.waitFor(() => expect(second.base.lines.some((line) => line.endsWith(`rm -rf ${DIR}`))).toBe(true))
      await vi.waitFor(() => expect(removedFirst).not.toBeNull())
      expect(removedFirst).toBe(false)
      await vi.waitFor(() => expect(second.u.state.phase).toBe('failed'))
      expect(second.update).not.toHaveBeenCalled()
      expect(second.u.view).toMatchObject({ state: 'failed', message: expect.stringContaining('never answered as ready') })
      await buildBackoffSettled()
      expect(Object.values(JSON.parse(await fs.readFile(backoff, 'utf8')))).toEqual([expect.objectContaining({ expected: NEW })])
      // The record goes after the hold (its own write comes once the host's dir is removed).
      await vi.waitFor(async () => expect(JSON.parse(await fs.readFile(unread, 'utf8'))).toEqual({}))
      // The hold before the record goes (2026-11-04 review 5: a server killed in between kept neither).
      expect(holdAndRecord(writes)).toEqual(['daemon-build-backoff.json:set', 'daemon-update-unread.json:clear'])
      second.u.stop()
    } finally {
      delete process.env.WALNUT_UPDATE_UNREAD_FILE
      delete process.env.WALNUT_BUILD_BACKOFF_FILE
      for (const f of [unread, backoff]) await fs.rm(f, { force: true })
    }
  })

  it('a failure of the build answered in time: its hold is on disk before the update\'s record goes', async () => {
    const files = new Map<string, string>([
      [`${DIR}/update.done`, 'rc=1 tries=1 tail=serving\n'],
      [`${DIR}/update.out`, `${JSON.stringify({ ok: false, failure: { code: 'notReady', stopped: true, message: 'the new daemon never answered as ready' } })}\n`],
      [`${DIR}/update.tail`, 'outcome=serving\na daemon answers\n'],
    ])
    const { u, update } = setup(files, { stay: true })
    update.mockImplementationOnce(async (_s: unknown, _v: unknown, io: RemoteDaemonUpdateIo) => {
      await io.serviceUpdate!({ command: `${DIR}/daemon walnut daemon update --yes --scope user --executable ${DIR}/daemon`, directory: DIR, executable: `${DIR}/daemon`, scope: 'user' })
      throw Object.assign(new Error('Managed daemon update failed: the new daemon never answered as ready'), { buildFailed: true })
    })
    const writes = recordStoreWrites()
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('failed'))
    expect(holdAndRecord(writes)).toEqual(['daemon-update-unread.json:set', 'daemon-build-backoff.json:set', 'daemon-update-unread.json:clear'])
    u.stop()
  })

  it('a record that says it went through clears the failure; a host that lost the record says so unless it runs the new build', async () => {
    const files = new Map<string, string>()
    const first = setup(files)
    first.u.schedule(0)
    await vi.waitFor(() => expect(first.u.state.phase).toBe('failed'))
    files.set(`${DIR}/update.done`, 'rc=0 tries=1 tail=serving\n')
    files.set(`${DIR}/update.out`, '{"ok":true}\n')
    files.set(`${DIR}/update.tail`, 'outcome=serving\na daemon answers\n')
    ;(first.conn as { connected: boolean }).connected = true
    ;(first.conn as { daemonVersion: string }).daemonVersion = NEW
    first.u.schedule(0)
    await vi.waitFor(() => expect(first.base.lines.some((line) => line.endsWith(`rm -rf ${DIR}`))).toBe(true))
    expect(first.u.view).toBeNull()
    first.u.stop()

    // A reboot cleared /tmp: no record and no script. Still on the old build, it says so.
    const second = setup(new Map())
    second.u.schedule(0)
    await vi.waitFor(() => expect(second.u.state.phase).toBe('failed'))
    ;(second.conn as { connected: boolean }).connected = true
    second.u.schedule(0)
    await vi.waitFor(() => expect(second.u.view?.message).toBe(`the update left no record on the host (it may have restarted), and its Walnut server is still ${OLD}`))
    second.u.stop()
  })
  it('a reconnect while the update is still awaited leaves the record to that wait, which reads it', async () => {
    const info = vi.spyOn(log.session, 'info')
    const files = new Map<string, string>()
    const { u, conn, base } = setup(files, { waitMs: 5_000 })
    u.schedule(0)
    await vi.waitFor(() => expect(base.lines.some((line) => line.includes('update.go'))).toBe(true))
    // The new daemon is up: the link is back, and its connect schedules a read while the wait still runs.
    ;(conn as { connected: boolean }).connected = true
    u.schedule(0)
    await new Promise((r) => setTimeout(r, 40))
    files.set(`${DIR}/update.out`, '{"ok":true}\n')
    files.set(`${DIR}/update.tail`, 'outcome=serving\na daemon answers\n')
    files.set(`${DIR}/update.done`, 'rc=0 tries=1 tail=serving\n')
    await vi.waitFor(() => expect(u.state.phase).toBe('updated'))
    expect(base.lines.some((line) => line.includes('rm -rf'))).toBe(false)
    expect(info.mock.calls.some(([m]) => /read back once the host returned/.test(String(m)))).toBe(false)
    expect(u.view).toBeNull()
    u.stop()
  })

  it('waits for a runner still at work instead of starting another update, and gives up on one that died', async () => {
    let flaky = false
    const files = new Map<string, string>()
    const { u, conn, base, update, advance } = setup(files, { flaky: () => flaky })
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('failed'))
    files.set(`${DIR}/update.sh`, '#!/bin/sh\n')
    ;(conn as { connected: boolean }).connected = true
    // A read the link could not answer is no answer: nothing is concluded from it.
    flaky = true
    expect(await u.request()).toMatchObject({ phase: 'postponed', message: 'waiting: the previous Walnut update is still running on the host' })
    // That runner swaps the daemon soon: a link lost meanwhile is judged when it is back.
    expect(daemonUpdateUnderWay([(conn as { host: string }).host])).toBe((conn as { host: string }).host)
    resetDaemonUpdateClaims()
    flaky = false
    // Its script is there and its done line is not: still at work, so no second update.
    expect(await u.request()).toMatchObject({ phase: 'postponed' })
    expect(update).toHaveBeenCalledTimes(1)
    // Long past what a runner takes: it died (a reboot with a /tmp that survives), so its dir goes.
    advance(NET_UPDATE_RUNNER_MAX_MS)
    u.schedule(0)
    await vi.waitFor(() => expect(base.lines.some((line) => line.endsWith(`rm -rf ${DIR}`))).toBe(true))
    expect(u.view?.message).toBe(`the update left no record on the host (it may have restarted), and its Walnut server is still ${OLD}`)
    // The host runs the build after all (another way put it there): the line goes.
    ;(conn as { daemonVersion: string }).daemonVersion = NEW
    expect(u.view).toBeNull()
    u.stop()
  })

  it('counts "did not come back" from when the link dropped, not from the launch', async () => {
    const files = new Map<string, string>()
    const { u, conn, advance } = setup(files, { stay: true })
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('failed'))
    // Busy tries kept the old daemon up for minutes after the launch.
    expect(u.view).toBeNull()
    advance(9 * 60_000)
    ;(conn as { connected: boolean }).connected = false
    expect(u.view).toMatchObject({ state: 'updating' })
    advance(NET_UPDATE_LOST_AFTER_MS - 60_000)
    expect(u.view).toMatchObject({ state: 'updating' })
    advance(60_000)
    expect(u.view).toMatchObject({ state: 'lost' })
    u.stop()
  })
})

describe('defaultAutofixOff', () => {
  it('holds when the config cannot be read, and reads the host\'s own autofix setting otherwise', async () => {
    const { defaultAutofixOff } = await import('../../src/providers/daemon-net-update.js')
    expect(await defaultAutofixOff('pc', async () => { throw new Error('EACCES') })).toBe('config-unreadable')
    expect(await defaultAutofixOff('pc', async () => null)).toBe('config-unreadable')
    expect(await defaultAutofixOff('pc', async () => ({ hosts: { pc: { autofix: false } } }))).toBe('config')
    expect(await defaultAutofixOff('pc', async () => ({ hosts: { other: { autofix: false } } }))).toBeNull()
  })
})

// What a postponed or skipped update waits for reaches the host's status (daemon-update-wait.ts):
// before, NetDaemonUpdater's 'postponed' and 'skipped' phases showed nowhere but the log.
describe('NetDaemonUpdater: what its update waits for, and since when', () => {
  let dir = ''
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'net-wait-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
  })
  afterEach(async () => {
    setAcpUpgradeHoldFileForTest(null)
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('postponed: the wait, from its first postpone across rechecks and a leader restart, gone once the update lands', async () => {
    let clock = 1_000_000
    let runs = [{ jobId: 'hx-ios', running: true }]
    const base = link()
    const busy = () => link({
      async send(cmd, params) {
        if (cmd === 'exec.list') { base.sends.push(cmd); return { ok: true, jobs: runs } }
        return base.send(cmd, params)
      },
    })
    const conn = busy()
    const { u } = updater({ now: () => clock }, conn)
    expect(u.wait).toBeNull()
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('postponed'))
    // behindSince: when the host first fell behind, across builds and kinds (daemon-update-wait.ts).
    expect(u.wait).toEqual({ kind: 'postponed', why: 'waiting: 1 host_exec run on the host would end when its Walnut server restarts', since: 1_000_000, expected: NEW, behindSince: 1_000_000 })
    clock += 120_000
    await vi.waitFor(() => expect(u.state.at).toBe(1_120_000))
    expect(u.wait?.since).toBe(1_000_000)
    u.stop()
    // A new server (a deploy) finds the same wait's start.
    const next = updater({ now: () => clock }, busy()).u
    next.schedule(0)
    await vi.waitFor(() => expect(next.state.phase).toBe('postponed'))
    expect(next.wait?.since).toBe(1_000_000)
    expect(next.wait?.behindSince).toBe(1_000_000)
    runs = []
    await vi.waitFor(() => expect(next.state.phase).toBe('updated'))
    expect(next.wait).toBeNull()
    next.stop()
  })

  it('held by the host setting: a wait of its own kind; a host on the build has none', async () => {
    const { u } = updater({ autofixOff: async () => 'config' })
    u.schedule(0)
    await vi.waitFor(() => expect(u.state.phase).toBe('held'))
    expect(u.wait).toMatchObject({ kind: 'held', expected: NEW })
    u.stop()
    const current = updater({}, link({ daemonVersion: NEW })).u
    current.schedule(0)
    await vi.waitFor(() => expect(current.state.phase).toBe('skipped'))
    expect(current.state.skip).toBe('current')
    expect(current.wait).toBeNull()
    current.stop()
  })
})
