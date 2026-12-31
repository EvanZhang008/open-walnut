/**
 * A deploy that changes the daemon never takes a remote host offline
 * (2026-11-03: every clouddev session read "Reconnecting" for 4.5 minutes
 * while the new server uploaded a 65 MB daemon INSIDE its connect, although the
 * old daemon ran the whole time).
 *
 * Pinned here:
 *   - connect() and reconnect() serve a live daemon of an older build as it is
 *     (checkDaemonRunning with deferUpgrade) and update it in the background
 *     once connected; a daemon that refuses the handshake is still updated
 *     first, as before.
 *   - the background update uploads while the old daemon serves; work that
 *     started during the upload holds the swap; a failed upload is asked again
 *     with its own backoff instead of taking the host down.
 *   - during the swap the host reads as connected, and a read waits for the new
 *     daemon (waitDaemonHandover); the window ends on the reconnect, or when it
 *     runs out.
 *   - a source ratchet: every path that can upload or stop a daemon is reached
 *     from connect() and reconnect() only through the deferred decision.
 *
 * The unmanaged update's way back (a kept copy, a trial, the old daemon again) is in
 * daemon-connection-unmanaged-rollback.test.ts.
 *
 * All SSH is stubbed at sshExec (tests/helpers/daemon-connection-update-stubs.ts); no
 * process, socket or tunnel is created.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

const { managedUpdate, followerFact } = vi.hoisted(() => ({ managedUpdate: vi.fn(), followerFact: vi.fn(() => ({ kind: 'unknown' })) }))
vi.mock('../../src/providers/daemon-service-update.js', () => ({ updateRemoteDaemonService: managedUpdate }))
// This Walnut's follower on the host, as the host-server manager knows it (one-service-mode.ts).
vi.mock('../../src/core/host-server/index.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), hostFollowerFact: followerFact }))
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acpUpgradeHoldFlushedForTest, setAcpUpgradeHoldFileForTest } from '../../src/providers/acp-upgrade-hold.js'
import { DAEMON_UPDATE_BEHIND_MAX_MS, daemonUpdateOverdue } from '../../src/providers/daemon-update-behind.js'
import {
  DaemonConnection,
  daemonHandoverPending,
  getDaemonConnectState,
  getDaemonPoolStatus,
  setPooledConnectionForTest,
  waitDaemonHandover,
} from '../../src/providers/daemon-connection.js'
import { log } from '../../src/logging/index.js'
import { hostUpdateGap } from '../../src/providers/daemon-update-gap.js'
import { claimDaemonUpdate, resetDaemonUpdateClaims } from '../../src/providers/daemon-update-claim.js'
import { busyRetryLeftMs, noteBusyRefusal, resetBusyRetryForTest } from '../../src/providers/daemon-busy-retry.js'
import { updateServerName } from '../../src/providers/daemon-update-server.js'
import { recentLinkDrops, resetLinkDropsForTest } from '../../src/providers/daemon-link-drops.js'
import { __resetHostLinkLedgerForTest, linkDownIntervals } from '../../src/providers/host-link-ledger.js'
import { waitHostLink } from '../../src/providers/daemon-drain-resend.js'
import { EXPECTED, OLD, TARGET, priv, state, probe, MANAGED, stub as baseStub, destructive } from '../helpers/daemon-connection-update-stubs.js'

/** The shared stub, for a host whose daemon is the compiled one (what this leader deploys and starts). */
const stub: typeof baseStub = (c, routes) => {
  if ((c as unknown as { _runtime?: unknown })._runtime == null) (c as unknown as { _runtime: unknown })._runtime = 'binary'
  return baseStub(c, routes)
}

let conns: DaemonConnection[] = []
function make(): DaemonConnection {
  const c = new DaemonConnection('devbox', TARGET)
  conns.push(c)
  return c
}
afterEach(() => {
  for (const c of conns) { state(c)._connected = false; c.disconnect() }
  conns = []
  setPooledConnectionForTest('devbox', null)
  setPooledConnectionForTest('greenhouse', null)
  managedUpdate.mockReset()
  resetBusyRetryForTest()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a connect serves the live daemon as it is', () => {
  it.each([['managed', MANAGED], ['unmanaged', probe()]])('%s host on an older build: the port is returned, nothing is uploaded or stopped', async (_kind, probeReply) => {
    const c = make()
    const seen = stub(c, { probe: probeReply, version: OLD })
    await expect(priv(c).checkDaemonRunning({ deferUpgrade: true })).resolves.toBe(32100)
    expect(managedUpdate).not.toHaveBeenCalled()
    expect(destructive(seen)).toEqual([])
    expect(state(c)._upgradeDeferred).toBe(true)
  })

  it('once connected, an older build is updated in the background; a current one is left alone', async () => {
    vi.useFakeTimers()
    const c = make()
    stub(c, { probe: probe(), version: OLD })
    const recheck = vi.spyOn(priv(c), 'recheckPostponedUpgrade').mockResolvedValue(undefined)
    vi.spyOn(log.session, 'info').mockImplementation(() => {})

    state(c)._upgradeDeferred = true
    state(c)._daemonVersion = OLD
    priv(c).startDeferredUpgrade()
    expect(state(c)._upgradeDeferred).toBe(false)
    await vi.advanceTimersByTimeAsync(DaemonConnection.DEFERRED_UPGRADE_DELAY_MS)
    expect(recheck).toHaveBeenCalledTimes(1)

    state(c)._upgradeDeferred = true
    state(c)._daemonVersion = EXPECTED
    priv(c).startDeferredUpgrade()
    await vi.advanceTimersByTimeAsync(DaemonConnection.DEFERRED_UPGRADE_DELAY_MS * 2)
    expect(recheck).toHaveBeenCalledTimes(1)
  })

  it('a live daemon that refuses the handshake is updated before it is served, as before', async () => {
    const c = make()
    stub(c, { probe: probe(), version: OLD })
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    const check = vi.spyOn(priv(c), 'checkDaemonRunning').mockResolvedValue(null)
    const start = vi.spyOn(priv(c), 'deployAndStart').mockResolvedValue(32200)
    vi.spyOn(priv(c), 'createTunnel').mockResolvedValue(5555)
    vi.spyOn(priv(c), 'connectWebSocket').mockResolvedValue(undefined)
    vi.spyOn(priv(c), 'verifyCapabilities').mockResolvedValue(true)
    state(c)._upgradeDeferred = true
    await expect(priv(c).upgradeBeforeServing({ strict: true })).resolves.toBe(true)
    // The update decided inline (no deferUpgrade), then the new daemon dialled.
    expect(check).toHaveBeenCalledWith({ strict: true })
    expect(start).toHaveBeenCalledTimes(1)
    expect(state(c)._upgradeDeferred).toBe(false)
  })
})

describe('the hello says how the link reached the host', () => {
  // The host answers its sessions' calls over a link that is not SSH while it has one (gateway-identity-core.ts).
  it.each([
    ['ssh', TARGET],
    ['net', { ...TARGET, via: 'net' as const }],
  ])('%s', async (way, target) => {
    const c = new DaemonConnection('devbox', target as typeof TARGET)
    conns.push(c)
    const hello = vi.spyOn(priv(c), '_sendHandshake').mockResolvedValue({ ok: true, capabilities: [], version: EXPECTED })
    await priv(c).verifyCapabilities()
    expect(hello).toHaveBeenCalledWith('hello', expect.objectContaining({ way }))
  })
})

/** `other`: the connection of a second name of devbox's Walnut server. Undone with the test's other pool rows. */
function withTwin(c: DaemonConnection, other: Record<string, unknown>) {
  resetDaemonUpdateClaims()
  stub(c, { probe: MANAGED, version: OLD })
  vi.spyOn(log.session, 'warn').mockImplementation(() => {})
  vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
  vi.spyOn(priv(c), 'sameDaemonHosts').mockResolvedValue(['devbox', 'greenhouse'])
  managedUpdate.mockRejectedValue(new Error('the new daemon did not answer its trial run'))
  setPooledConnectionForTest('greenhouse', { host: 'greenhouse', liveInstanceId: null, fenceFileChanges: () => {}, ...other } as never)
  return vi.spyOn(log.session, 'info').mockImplementation(() => {})
}

describe('the background update of a service-managed daemon', () => {
  const live = (c: DaemonConnection) => { state(c)._connected = true }

  it('uploads while the old daemon serves, then swaps with the host reading as connected until the new daemon answers', async () => {
    const c = make()
    stub(c, { probe: MANAGED, version: OLD })
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    const lost = vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => {
      state(c)._connected = false
    })
    let during: { pending: boolean; reads: unknown } | null = null
    managedUpdate.mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: { onStaged?: () => boolean | Promise<boolean> }) => {
      expect(await opts?.onStaged?.()).toBe(true)
      // The old daemon exits under the swap: the link drops.
      priv(c).setConnected(false)
      setPooledConnectionForTest('devbox', c)
      during = { pending: daemonHandoverPending('devbox'), reads: getDaemonConnectState('devbox') }
      return 'applied'
    })
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(managedUpdate).toHaveBeenCalledTimes(1)
    expect(during!.pending).toBe(true)
    expect(during!.reads).toMatchObject({ connected: true, phase: 'connected', handover: true })
    expect(getDaemonPoolStatus().find((s) => s.host === 'devbox')).toMatchObject({ connected: true, phase: 'connected' })
    expect(lost).not.toHaveBeenCalled()

    // A read waiting on the swap runs as soon as the new daemon is connected.
    const waiting = waitDaemonHandover('devbox', 5_000)
    priv(c).setConnected(true)
    await expect(waiting).resolves.toBe(true)
    expect(daemonHandoverPending('devbox')).toBe(false)
    expect(state(c)._handoverUntil).toBe(0)
  })

  it.each([
    // 2026-12-10: on the server's one busy clock (daemon-update-server.ts), which every name reads; the claim is freed.
    ['refused for a busy daemon (nothing changed there, this name asks again)', 'Managed daemon update failed: Error: service.handover: active ACP workers or relay requests must finish first', true, ''],
    ['failed', 'the new daemon did not answer its trial run', false, ''],
    // 2026-11-24: newdev's SSH login was refused at every try and each held clouddev for the settle window.
    ['failed on its own link (an SSH login refused, this name asks again)', 'a new SSH login to devbox was refused (auth), the upload waits until a new login works', false, 'DaemonUpdateStageError'],
  ])('an update %s: the other host names of the daemon keep off = %s', async (_what, message, keptOff, name) => {
    // 2026-11-23: newdev's update was refused for a busy daemon and freed the claim; clouddev, the same
    // daemon over the host network, then sent the same 35 MB build up again for the same refusal.
    resetDaemonUpdateClaims()
    const c = make()
    stub(c, { probe: MANAGED, version: OLD })
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    vi.spyOn(priv(c), 'sameDaemonHosts').mockResolvedValue(['devbox', 'greenhouse'])
    managedUpdate.mockRejectedValue(Object.assign(new Error(message), name ? { name } : {}))
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(managedUpdate).toHaveBeenCalledTimes(1)
    // This name asks again later, whether the host refused it or its own link failed.
    if (name || keptOff) expect(state(c).upgradeRecheckTimer).not.toBeNull()
    // Kept off by the server's busy clock, never by this name's claim.
    expect(busyRetryLeftMs(updateServerName('greenhouse', ['devbox']), OLD) > 0).toBe(keptOff)
    const other = await claimDaemonUpdate('greenhouse', async () => ['devbox', 'greenhouse'])
    expect('heldBy' in other ? other.heldBy : null).toBeNull()
    priv(c).clearUpgradeRecheck()
    resetDaemonUpdateClaims()
  })

  it('work that started during the upload holds the swap', async () => {
    const c = make()
    stub(c, { probe: MANAGED, version: OLD })
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    managedUpdate.mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: { onStaged?: () => boolean | Promise<boolean> }) => {
      // A session write went out while the file uploaded.
      ;(state(c).pendingCommands as Map<number, unknown>).set(99, { cmd: 'send', timer: setTimeout(() => {}, 0), resolve: () => {}, reject: () => {} })
      return (await opts?.onStaged?.()) === false ? 'held' : 'applied'
    })
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(state(c)._handoverUntil).toBe(0)
    expect(state(c).upgradeRecheckTimer).not.toBeNull()
    expect(state(c)._lastUpgradeAttempt).toBeNull()
  })

  it.each([
    ['has the update in hand: nothing goes up over SSH', { connected: true, setLinkKind: 'net', updatesOverNet: true }, [0, 0, 0, 0]],
    ['declined it (a setting, a failure): SSH updates it, as before', { connected: true, setLinkKind: 'net', updatesOverNet: false }, [1]],
    ['is down: SSH waits two asks for it, then goes', { connected: false, setLinkKind: 'net', updatesOverNet: true }, [0, 0, 1]],
    ['is another SSH name: this one updates it, as before', { connected: true, setLinkKind: 'ssh', updatesOverNet: false }, [1]],
  ])('the same Walnut server under a host network name that %s', async (_what, other, uploadsByAsk) => {
    // 2026-12-31: the SSH name's 40 MB went up a path that was cut 45 times in one try, while the
    // host network link of the same server waited for its claim.
    const c = make()
    const info = withTwin(c, other)
    live(c)
    for (const uploads of uploadsByAsk) {
      await priv(c).recheckPostponedUpgrade()
      expect(managedUpdate).toHaveBeenCalledTimes(uploads)
      if (uploads === 0) expect(state(c).upgradeRecheckTimer).not.toBeNull()
    }
    if (uploadsByAsk[0] === 0) expect(JSON.stringify(info.mock.calls)).toContain('greenhouse reaches the same Walnut server over the host network')
  })

  it('the host network link has it in hand and does not get it done: SSH goes once the update is overdue', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const c = make()
    withTwin(c, { connected: true, setLinkKind: 'net', updatesOverNet: true })
    live(c)
    let hours = 0
    for (; hours < 6 && managedUpdate.mock.calls.length === 0; hours += 0.5) {
      await priv(c).recheckPostponedUpgrade()
      vi.setSystemTime(Date.now() + 30 * 60_000)
    }
    expect(managedUpdate).toHaveBeenCalledTimes(1)
    expect(hours * 3600_000).toBeGreaterThan(DAEMON_UPDATE_BEHIND_MAX_MS)
  })

  it.each([['managed', MANAGED], ['unmanaged', probe()]])('host_exec runs on a %s host hold the update before anything is uploaded or stopped; it goes ahead once they end', async (_kind, probeReply) => {
    // 2026-11-03: a deploy swapped a Mac's daemon under a five minute iOS test run there,
    // and the run ended with the old daemon (exec-runs-hold.ts).
    const c = make()
    const seen = stub(c, { probe: probeReply, version: OLD })
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    vi.spyOn(priv(c), 'holdUpgradeForFoldPrewarm').mockResolvedValue(false)
    vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => { state(c)._connected = false })
    managedUpdate.mockResolvedValue('applied')
    let runs = [{ jobId: 'hx-ios', running: true }, { jobId: 'hx-done', running: false }]
    const send = vi.spyOn(c, 'send').mockImplementation((async (cmd: string) => (cmd === 'exec.list' ? { ok: true, jobs: runs } : { ok: true })) as never)
    state(c)._capabilities = ['host-exec-v1']
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(send).toHaveBeenCalledWith('exec.list', { running: true }, expect.any(Number))
    expect(destructive(seen)).toEqual([])
    expect(managedUpdate).not.toHaveBeenCalled()
    expect(state(c).upgradeRecheckTimer).not.toBeNull()

    runs = [{ jobId: 'hx-done', running: false }]
    clearTimeout(state(c).upgradeRecheckTimer as ReturnType<typeof setTimeout>)
    state(c).upgradeRecheckTimer = null
    await priv(c).recheckPostponedUpgrade()
    if (_kind === 'managed') expect(managedUpdate).toHaveBeenCalledTimes(1)
    else expect(seen).toContain('DEPLOY')
  })

  it('a daemon without host_exec is never asked, and an ask that fails holds nothing', async () => {
    for (const caps of [[], ['host-exec-v1']]) {
      const c = make()
      const seen = stub(c, { probe: probe(), version: OLD })
      vi.spyOn(log.session, 'info').mockImplementation(() => {})
      vi.spyOn(priv(c), 'holdUpgradeForFoldPrewarm').mockResolvedValue(false)
      vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => { state(c)._connected = false })
      const send = vi.spyOn(c, 'send').mockRejectedValue(new Error('exec.list timed out'))
      state(c)._capabilities = caps
      live(c)
      await priv(c).recheckPostponedUpgrade()
      expect(send.mock.calls.filter(([cmd]) => cmd === 'exec.list')).toHaveLength(caps.length ? 2 : 0)
      expect(seen).toContain('DEPLOY')
    }
  })

  it('a run that starts during the upload holds the stop (unmanaged) and the swap (managed)', async () => {
    for (const probeReply of [probe(), MANAGED]) {
      const c = make()
      const seen = stub(c, { probe: probeReply, version: OLD })
      vi.spyOn(log.session, 'warn').mockImplementation(() => {})
      vi.spyOn(log.session, 'info').mockImplementation(() => {})
      vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
      vi.spyOn(priv(c), 'holdUpgradeForFoldPrewarm').mockResolvedValue(false)
      vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => { state(c)._connected = false })
      let uploaded = false
      vi.spyOn(priv(c), 'deployDaemon').mockImplementation(async () => { seen.push('DEPLOY'); uploaded = true })
      managedUpdate.mockReset().mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: { onStaged?: () => boolean | Promise<boolean> }) => {
        uploaded = true
        return (await opts?.onStaged?.()) === false ? 'held' : 'applied'
      })
      vi.spyOn(c, 'send').mockImplementation((async (cmd: string) => (cmd === 'exec.list' ? { ok: true, jobs: uploaded ? [{ jobId: 'hx-late', running: true }] : [] } : { ok: true })) as never)
      state(c)._capabilities = ['host-exec-v1']
      live(c)
      await priv(c).recheckPostponedUpgrade()
      expect(uploaded).toBe(true)
      expect(seen.filter((cmd) => cmd.includes('--stop') || cmd.includes('walnut-daemon-stop-confirmed'))).toEqual([])
      expect(state(c)._handoverUntil).toBe(0)
      expect(state(c).upgradeRecheckTimer).not.toBeNull()
    }
  })

  it('a host behind past the bound: writes in flight, host_exec runs and a busy daemon no longer hold it, and the swap asks the daemon to go over its work', async () => {
    // 2026-11-05: clouddev stayed on an old daemon for about 17.6 h, the reasons taking turns (daemon-update-behind.ts).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-overdue-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    const gate = { poll: DaemonConnection.OVERDUE_GATE_POLL_MS, wait: DaemonConnection.OVERDUE_GATE_WAIT_MS }
    try {
      DaemonConnection.OVERDUE_GATE_POLL_MS = 10
      DaemonConnection.OVERDUE_GATE_WAIT_MS = 50
      const c = make()
      stub(c, { probe: MANAGED, version: OLD })
      const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
      vi.spyOn(log.session, 'info').mockImplementation(() => {})
      vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
      vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => { state(c)._connected = false })
      vi.spyOn(c, 'send').mockImplementation((async (cmd: string) => (cmd === 'exec.list' ? { ok: true, jobs: [{ jobId: 'hx-forever', running: true }] } : { ok: true })) as never)
      state(c)._capabilities = ['host-exec-v1', 'service-update-force-v1']
      // A session write that never ends, in flight at every look.
      ;(state(c).pendingCommands as Map<number, unknown>).set(99, { cmd: 'send', timer: setTimeout(() => {}, 0), resolve: () => {}, reject: () => {} })
      let over: unknown = 'not asked'
      managedUpdate.mockReset().mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: { onStaged?: () => boolean | Promise<boolean>; overBusy?: boolean }) => {
        over = opts?.overBusy
        return (await opts?.onStaged?.()) === false ? 'held' : 'applied'
      })

      // Not yet overdue: held, nothing asked of the daemon.
      live(c)
      await priv(c).recheckPostponedUpgrade()
      expect(managedUpdate).not.toHaveBeenCalled()

      // Behind for the whole bound, checked all along (reasons taking turns do not restart it).
      const now = Date.now()
      for (let t = now - DAEMON_UPDATE_BEHIND_MAX_MS - 60_000; t < now; t += 30 * 60_000) daemonUpdateOverdue('devbox', OLD, true, t)
      clearTimeout(state(c).upgradeRecheckTimer as ReturnType<typeof setTimeout>)
      state(c).upgradeRecheckTimer = null
      live(c)
      await priv(c).recheckPostponedUpgrade()
      expect(managedUpdate).toHaveBeenCalledTimes(1)
      expect(over).toBe(true)
      expect(hostUpdateGap('devbox').forced).toEqual({ expected: EXPECTED, n: 1 })
      expect(warn.mock.calls.map(([m]) => m)).toEqual(expect.arrayContaining([
        'DaemonConnection: daemon update overdue; it goes ahead over the work that held it',
        'DaemonConnection: overdue daemon update goes ahead over commands in flight',
      ]))

      // A daemon that can force but still refused (a session command it drains): asked again every minute.
      const busyTry = async (caps: string[]) => {
        managedUpdate.mockReset().mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: { overBusy?: boolean }) => {
          over = opts?.overBusy
          throw new Error('Managed daemon update failed: Daemon has active operations; retry after they finish')
        })
        state(c)._capabilities = caps
        state(c)._lastUpgradeAttempt = null
        // Refused for two hours, the last refusal longer ago than the overdue wait (daemon-busy-retry.ts).
        resetBusyRetryForTest()
        for (let t = Date.now() - 2 * 60 * 60_000; t <= Date.now() - 6 * 60_000; t += 10 * 60_000) noteBusyRefusal('devbox', OLD, {}, t)
        clearTimeout(state(c).upgradeRecheckTimer as ReturnType<typeof setTimeout>)
        state(c).upgradeRecheckTimer = null
        live(c)
        await priv(c).recheckPostponedUpgrade()
        const postponed = warn.mock.calls.filter(([m]) => m === 'DaemonConnection: daemon update postponed; checking again').pop()
        expect(String((postponed?.[1] as { reason?: string }).reason)).toContain("the host's Walnut server is busy")
        return (postponed?.[1] as { retryInMs?: number }).retryInMs
      }
      // Overdue, an older daemon too is updated with --over-busy (the CLI restarts it through its
      // service when it will not prepare); a refusal still is asked again within 5 min, never backed off further.
      for (const caps of [['host-exec-v1', 'service-update-force-v1'], ['host-exec-v1']]) {
        expect(await busyTry(caps)).toBe(5 * 60_000)
        expect(over).toBe(true)
      }

      // Still another build after MAX_FORCED_TRIES swaps over its work (a broken version stamp):
      // not forced again for this build; the host_exec run holds it as before the bound.
      while (!hostUpdateGap('devbox').forcedSpent(EXPECTED)) hostUpdateGap('devbox').forcedTry(EXPECTED)
      state(c)._lastUpgradeAttempt = null
      managedUpdate.mockReset().mockResolvedValue('applied')
      clearTimeout(state(c).upgradeRecheckTimer as ReturnType<typeof setTimeout>)
      state(c).upgradeRecheckTimer = null
      live(c)
      await priv(c).recheckPostponedUpgrade()
      expect(managedUpdate).not.toHaveBeenCalled()
      expect(warn.mock.calls.map(([m]) => m)).toContain("DaemonConnection: overdue daemon update went over the host's work and it still runs another build; it waits for a quiet moment again")
    } finally {
      DaemonConnection.OVERDUE_GATE_POLL_MS = gate.poll
      DaemonConnection.OVERDUE_GATE_WAIT_MS = gate.wait
      setAcpUpgradeHoldFileForTest(null)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a managed update the daemon refused as busy is asked again in a minute, not a service error with a cooldown', async () => {
    const c = make()
    stub(c, { probe: MANAGED, version: OLD })
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    managedUpdate.mockReset().mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: { onStaged?: () => boolean | Promise<boolean> }) => {
      expect(await opts?.onStaged?.()).toBe(true)
      throw new Error('Managed daemon update failed: service.handover: running host_exec jobs must finish first; the old service config was put back')
    })
    live(c)
    await expect(priv(c).recheckPostponedUpgrade()).resolves.toBe(false)
    expect(state(c)._handoverUntil).toBe(0)
    expect(state(c).upgradeRecheckTimer).not.toBeNull()
    expect(state(c)._lastUpgradeAttempt).toBeNull()
  })

  it('a managed update that failed after it started is asked again once its cooldown ends, also inside the cooldown, never left until the link drops', async () => {
    const c = make()
    stub(c, { probe: MANAGED, version: OLD })
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    const err = vi.spyOn(log.session, 'error').mockImplementation(() => {})
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    managedUpdate.mockReset().mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: { onStaged?: () => boolean | Promise<boolean> }) => {
      expect(await opts?.onStaged?.()).toBe(true)
      throw new Error('Managed daemon update failed: the daemon never answered as the new executable')
    })
    live(c)
    const retry = () => (warn.mock.calls.filter(([m]) => m === 'DaemonConnection: daemon update postponed; checking again').at(-1)?.[1] as { reason: string; retryInMs: number } | undefined)
    await priv(c).recheckPostponedUpgrade()
    expect(managedUpdate).toHaveBeenCalledTimes(1)
    expect(state(c).upgradeRecheckTimer).not.toBeNull()
    expect(retry()).toMatchObject({ reason: expect.stringContaining('the managed update did not complete') })
    expect(retry()!.retryInMs).toBeGreaterThan(10 * 60_000)

    // Asked inside the cooldown (a connect, a request): no second try, and a recheck at its end.
    clearTimeout(state(c).upgradeRecheckTimer as ReturnType<typeof setTimeout>)
    state(c).upgradeRecheckTimer = null
    await priv(c).recheckPostponedUpgrade()
    expect(managedUpdate).toHaveBeenCalledTimes(1)
    expect(state(c).upgradeRecheckTimer).not.toBeNull()
    expect(retry()).toMatchObject({ reason: expect.stringContaining('asked again when its cooldown ends') })
    expect(retry()!.retryInMs).toBeLessThanOrEqual(10 * 60_000 + 5_000)
    expect(err.mock.calls.some(([m]) => String(m).includes('use `walnut daemon install'))).toBe(false)
  })

  it('during an overdue swap a file change waits for it; other commands and a plain swap do not', async () => {
    const c = make()
    let settle!: () => void
    state(c)._swapInFlight = new Promise<void>((resolve) => { settle = resolve })
    state(c)._swapOverBusy = true
    state(c)._connected = false
    let done = false
    const write = c.send('fs.write', { path: '/x', data: 'y' }).catch((error: Error) => { done = true; return error })
    await new Promise((r) => setTimeout(r, 20))
    expect(done).toBe(false)
    // A session command is not held (it goes to the daemon there is, or fails on no link).
    await expect(c.send('send', { sid: 's' })).rejects.toThrow(/not connected/)
    settle()
    expect(String(await write)).toMatch(/not connected/)

    state(c)._swapInFlight = new Promise<void>(() => {})
    state(c)._swapOverBusy = false
    await expect(c.send('fs.write', { path: '/x', data: 'y' })).rejects.toThrow(/not connected/)

    // The host network updater's fence (its own promise, so a reconnect never waits on it).
    state(c)._swapInFlight = null
    const release = c.fenceFileChanges()
    let fenced = false
    const held = c.send('fs.rename', { from: '/a', to: '/b' }).catch((error: Error) => { fenced = true; return error })
    await new Promise((r) => setTimeout(r, 20))
    expect(fenced).toBe(false)
    expect(state(c)._swapInFlight).toBeNull()
    release()
    expect(String(await held)).toMatch(/not connected/)
    expect(state(c)._fileFence).toBeNull()
  })

  it('a daemon busy at every ask is asked less and less often, on a clock a new server does not start over', async () => {
    // 2026-11-25: the count of busy refusals lived in the connection, so each deploy of the leader (every
    // 10 to 20 min) asked again at once and a minute apart for good (daemon-busy-retry.ts).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-busy-'))
    const holds = path.join(dir, 'holds.json')
    setAcpUpgradeHoldFileForTest(holds)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
      const info = vi.spyOn(log.session, 'info').mockImplementation(() => {})
      managedUpdate.mockReset().mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: { onStaged?: () => boolean | Promise<boolean> }) => {
        expect(await opts?.onStaged?.()).toBe(true)
        throw new Error('Managed daemon update failed: Error: service.handover: active ACP workers or relay requests must finish first; the old service config was put back')
      })
      const server = () => {
        const c = make()
        stub(c, { probe: MANAGED, version: OLD })
        vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
        live(c)
        return c
      }
      const isPostpone = ([m]: unknown[]) => m === 'DaemonConnection: daemon update postponed; checking again'
      const ask = async (c: DaemonConnection) => {
        warn.mockClear(); info.mockClear()
        await priv(c).recheckPostponedUpgrade()
        const said = (warn.mock.calls.find(isPostpone) ?? info.mock.calls.find(isPostpone))?.[1] as { retryInMs: number; reason: string }
        expect(state(c)._lastUpgradeAttempt).toBeNull()
        return said
      }
      let c = server()
      const delays: number[] = []
      for (let i = 0; i < 8; i++) {
        const said = await ask(c)
        expect(said.reason).toContain("the host's Walnut server is busy")
        delays.push(said.retryInMs)
        vi.setSystemTime(Date.now() + said.retryInMs)
      }
      // A minute apart for 3 min, then 2 min apart until 10 min, then 5 min.
      expect(delays).toEqual([60_000, 60_000, 60_000, 120_000, 120_000, 120_000, 120_000, 300_000])
      expect(managedUpdate).toHaveBeenCalledTimes(8)

      // A deploy: a new server (the clock read again from disk) asks nothing before the wait ends.
      vi.setSystemTime(Date.now() - 60_000)
      await acpUpgradeHoldFlushedForTest()
      setAcpUpgradeHoldFileForTest(holds)
      resetDaemonUpdateClaims({ restart: true })
      c = server()
      const early = await ask(c)
      expect(early.reason).toContain('refused the last try as busy')
      expect(early.retryInMs).toBe(60_000)
      expect(managedUpdate).toHaveBeenCalledTimes(8)
      // That wait tried nothing, so it took no claim: another name of the daemon is not held off by it.
      const other = await claimDaemonUpdate('greenhouse', async () => ['greenhouse', 'devbox'])
      expect('heldBy' in other).toBe(false)
      if (!('heldBy' in other)) other.release(false)
      // Once it ends, the next try waits longer again.
      vi.setSystemTime(Date.now() + 60_000)
      expect((await ask(c)).retryInMs).toBe(300_000)
      expect(managedUpdate).toHaveBeenCalledTimes(9)
    } finally {
      vi.useRealTimers()
      setAcpUpgradeHoldFileForTest(null)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a boot-start install waits for host_exec runs too', async () => {
    vi.stubEnv('WALNUT_DAEMON_BOOT_START', '1')
    const c = make()
    state(c)._connected = true
    state(c)._capabilities = ['host-exec-v1']
    vi.spyOn(c, 'send').mockImplementation((async (cmd: string) => (cmd === 'exec.list' ? { ok: true, jobs: [{ jobId: 'hx-ios', running: true }] } : { ok: true })) as never)
    const keeper = (c as unknown as { _bootStart: { io: { hold: () => Promise<string | null> } } | null })._bootStart
    expect(keeper).not.toBeNull()
    expect(await keeper!.io.hold()).toBe('1 host_exec run on the host would end when its Walnut server restarts')
    vi.unstubAllEnvs()
  })

  it('a failed upload keeps the old daemon serving and is asked again later, not a service error', async () => {
    const c = make()
    stub(c, { probe: MANAGED, version: OLD })
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    managedUpdate.mockImplementation(async () => {
      throw Object.assign(new Error('Daemon update upload failed; the installed service was not changed'), { name: 'DaemonUpdateStageError' })
    })
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(state(c)._connected).toBe(true)
    expect(state(c).upgradeRecheckTimer).not.toBeNull()
    expect(state(c)._stageFail).toMatchObject({ expected: EXPECTED, attempt: 1 })
    expect(warn.mock.calls.some((call) => String(call[0]).includes('postponed') && String((call[1] as { reason: string }).reason).includes('could not be put on the host'))).toBe(true)
  })

  it('a link drop during the upload is dialled again at once, and the update runs again on the new link', async () => {
    const c = make()
    stub(c, { probe: MANAGED, version: OLD })
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    let release!: () => void
    const uploading = new Promise<void>((r) => { release = r })
    const staged: boolean[] = []
    managedUpdate.mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: { onStaged?: () => boolean | Promise<boolean> }) => {
      if (managedUpdate.mock.calls.length === 1) await uploading
      const go = (await opts?.onStaged?.()) ?? true
      staged.push(go)
      return go ? 'applied' : 'held'
    })
    vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => { priv(c).setConnected(false) })
    live(c)
    const first = priv(c).recheckPostponedUpgrade() as Promise<void>
    await vi.waitFor(() => expect(managedUpdate).toHaveBeenCalledTimes(1))
    // The link drops mid-upload: nothing holds a reconnect (only a swap would).
    priv(c).setConnected(false)
    expect(state(c)._swapInFlight).toBeNull()
    expect(c.handoverPending).toBe(false)
    // The reconnect served the old daemon and asked for its update again.
    priv(c).setConnected(true)
    void priv(c).recheckPostponedUpgrade()
    release()
    await first
    await vi.waitFor(() => expect(managedUpdate).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(staged).toEqual([false, true]))
  })

  it('the swap window opens when the link drops, not while the old daemon still answers', async () => {
    vi.useFakeTimers()
    const c = make()
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    setPooledConnectionForTest('devbox', c)
    live(c)
    priv(c).beginHandover()
    // A slow stop: the old daemon answers past the whole window.
    await vi.advanceTimersByTimeAsync(DaemonConnection.HANDOVER_WINDOW_MS + 1)
    expect(state(c)._handoverArmed).toBe(true)
    priv(c).setConnected(false)
    expect(daemonHandoverPending('devbox')).toBe(true)
    expect(getDaemonConnectState('devbox')).toMatchObject({ connected: true, handover: true })
    await vi.advanceTimersByTimeAsync(DaemonConnection.HANDOVER_WINDOW_MS - 1_000)
    expect(daemonHandoverPending('devbox')).toBe(true)
    priv(c).setConnected(true)
    expect(state(c)._handoverArmed).toBe(false)
  })

  it('a swap window that runs out shows the truth again', async () => {
    vi.useFakeTimers()
    const c = make()
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    setPooledConnectionForTest('devbox', c)
    live(c)
    priv(c).beginHandover()
    priv(c).setConnected(false)
    expect(getDaemonConnectState('devbox').connected).toBe(true)
    await vi.advanceTimersByTimeAsync(DaemonConnection.HANDOVER_WINDOW_MS + 1)
    expect(daemonHandoverPending('devbox')).toBe(false)
    expect(getDaemonConnectState('devbox')).toMatchObject({ connected: false })
    expect(getDaemonConnectState('devbox').handover).toBeUndefined()
    await expect(waitDaemonHandover('devbox', 1_000)).resolves.toBe(false)
  })
})

/**
 * 2026-11-13: every update of a service-managed daemon left the host down for 55 to 60 s although
 * the new daemon served within 5 to 8 s: the reconnect waited for the whole swap, and the service
 * update answers only after the host watched the new daemon stay serving (30 s) and the runner's
 * record was read (5 s polls). The handover window (45 s) ran out first, so the host read as down.
 * The reconnect now attaches as soon as the new daemon answers, and still deploys, starts and
 * stops nothing while the swap runs. Timeline per test, from the moment the old daemon exits.
 */
describe("a reconnect during a service's swap attaches to the new daemon before the update answers", () => {
  /** What runs on the fake host; `instance: null` is a daemon too old to name one in its hello. */
  type HostDaemon = { pid: number; port: number; instance: string | null; version: string; caps?: boolean }
  const OLD_D: HostDaemon = { pid: 4242, port: 32100, instance: 'd-4242-old', version: OLD }
  const NEW_D: HostDaemon = { pid: 4300, port: 32300, instance: 'd-4300-new', version: EXPECTED }
  const BACK_D: HostDaemon = { pid: 4400, port: 32400, instance: 'd-4400-back', version: OLD }
  /** `net: false`: the network to the host is gone (every SSH command and tunnel fails); `true`: back. */
  type Step = { atMs: number; host?: HostDaemon | null; dropLink?: boolean; net?: boolean }
  type StagedOpts = { onStaged?: () => boolean | Promise<boolean> }

  // Drops the earlier tests of this file noted for the same host are not this swap's.
  beforeEach(() => { resetLinkDropsForTest(); __resetHostLinkLedgerForTest() })
  afterEach(() => { resetLinkDropsForTest(); __resetHostLinkLedgerForTest() })

  /**
   * One service swap on a fake host: `steps` change what runs there (and may drop the link, as a
   * daemon the host stops does), and the update answers `verdict` at `verdictAtMs`.
   */
  function scenario(steps: Step[], verdictAtMs: number, verdict: 'applied' | Error, opts: { prior?: HostDaemon } = {}) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const prior = opts.prior ?? OLD_D
    const c = make()
    const seen = stub(c, { probe: MANAGED, version: OLD })
    const info = vi.spyOn(log.session, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(log.session, 'debug').mockImplementation(() => {})
    vi.spyOn(log.session, 'error').mockImplementation(() => {})
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    setPooledConnectionForTest('devbox', c)

    let host: HostDaemon | null = prior
    let netDown = false
    const unreachable = () => new Error('ssh: connect to host devbox.example.com port 22: Network is unreachable')
    const ssh = priv(c).sshExec as unknown as Mock<(cmd: string, timeout?: number) => Promise<string>>
    const base = ssh.getMockImplementation()!
    ssh.mockImplementation(async (cmd: string, timeout?: number) => {
      if (netDown) throw unreachable()
      if (!cmd.includes('walnut-live')) return base(cmd, timeout)
      seen.push('SCAN')
      // The runtime dir's instance marker, then the live daemon (remote-daemon-dir.ts).
      return `walnut-instance ${host?.instance ?? ''}\n`
        + (host ? `walnut-live dir=0 pid=${host.pid} port=${host.port} runtime=binary\n` : 'walnut-live none\n')
    })
    // The transport: a hello answers only from the daemon that runs on the dialled port.
    const dialled: number[] = []
    const attached: string[] = []
    let onDial: ((port: number) => void) | null = null
    vi.spyOn(priv(c), 'createTunnel').mockImplementation(async (port: unknown) => {
      if (netDown) throw unreachable()
      dialled.push(port as number); onDial?.(port as number); return 5555
    })
    vi.spyOn(priv(c), 'connectWebSocket').mockResolvedValue(undefined)
    vi.spyOn(priv(c), 'verifyCapabilities').mockImplementation(async () => {
      const d = host && dialled.at(-1) === host.port ? host : null
      if (!d || d.caps === false) return false
      state(c)._daemonInstanceId = d.instance
      state(c)._daemonVersion = d.version
      return true
    })
    const ping = vi.spyOn(priv(c), 'startPing').mockImplementation(() => {})
    vi.spyOn(priv(c), 'recoverDisconnectedSessions').mockResolvedValue(undefined)
    const reconnected = vi.spyOn(priv(c), 'reconnected')
    // Every attach, by the instance the link then names.
    const realSet = priv(c).setConnected.bind(c)
    vi.spyOn(priv(c), 'setConnected').mockImplementation((value: unknown) => {
      if (value === true && !c.connected && state(c)._swapInFlight) attached.push(String(state(c)._daemonInstanceId))
      return realSet(value)
    })
    // What a reconnect must never do while the swap runs; each call notes whether one did.
    const duringSwap: string[] = []
    const note = (name: string) => { if (state(c)._swapInFlight) duringSwap.push(name) }
    const deploy = vi.spyOn(priv(c), 'deployAndStart').mockImplementation(async () => { note('deployAndStart'); return 39999 })
    const force = vi.spyOn(priv(c), 'forceRedeployAndReconnect').mockImplementation(async () => { note('forceRedeployAndReconnect') })
    vi.spyOn(priv(c), 'ensureControlMaster').mockImplementation(async () => { note('ensureControlMaster') })
    vi.spyOn(priv(c), 'resolveRemoteDir').mockImplementation(async () => { note('resolveRemoteDir') })
    vi.spyOn(priv(c), 'checkDaemonRunning').mockImplementation(async () => {
      note('checkDaemonRunning')
      if (netDown) throw unreachable()
      if (!host) throw new Error('no daemon is answering and walnut will not start an unmanaged one alongside the service')
      return host.port
    })

    let droppedAt = 0
    let verdictAt = 0
    managedUpdate.mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, o?: StagedOpts) => {
      expect(await o?.onStaged?.()).toBe(true)
      // The service stops the old daemon: the link drops (the real loss path, its reconnect loop too).
      host = null
      droppedAt = Date.now()
      priv(c).handleConnectionLost()
      let at = 0
      for (const step of steps) {
        await new Promise((resolve) => setTimeout(resolve, step.atMs - at))
        at = step.atMs
        if (step.host !== undefined) host = step.host
        if (step.net !== undefined) netDown = !step.net
        if (step.dropLink) priv(c).handleConnectionLost()
      }
      await new Promise((resolve) => setTimeout(resolve, verdictAtMs - at))
      verdictAt = Date.now()
      if (verdict instanceof Error) throw verdict
      return 'applied'
    })

    state(c)._connected = true
    state(c)._daemonInstanceId = prior.instance
    state(c)._daemonVersion = prior.version
    state(c).remotePort = prior.port
    const run = priv(c).recheckPostponedUpgrade() as Promise<void>
    const realTick = () => new Promise<void>((resolve) => setImmediate(resolve))
    /** Fake time moves in small steps; real I/O (the update records on disk) gets its turns. */
    const advanceTo = async (msAfterDrop: number) => {
      while (!droppedAt) await realTick()
      while (Date.now() - droppedAt < msAfterDrop) {
        await vi.advanceTimersByTimeAsync(100)
        await realTick()
      }
    }
    const swapDone = () => info.mock.calls.some(([m]) => m === 'DaemonConnection: daemon swap done')
    const windowRanOut = () => warn.mock.calls.some(([m]) => m === 'DaemonConnection: daemon swap window ended')
    return {
      c, run, dialled, attached, duringSwap, deploy, force, ping, reconnected, advanceTo, swapDone, windowRanOut,
      setOnDial: (fn: (port: number) => void) => { onDial = fn },
      verdictAt: () => verdictAt,
      /** Wall clock `ms` after the old daemon's drop. */
      at: (ms: number) => droppedAt + ms,
      windowEnded: (why: string) => warn.mock.calls.some(([m, f]) => m === 'DaemonConnection: daemon swap window ended' && (f as { why?: string }).why === why),
    }
  }

  it('the link is back within a few seconds of the new daemon answering, the update answering 50 s later; the swap ends as done', async () => {
    const s = scenario([{ atMs: 8_000, host: NEW_D }], 58_000, 'applied')
    // While the new daemon starts, the host reads as connected (the handover).
    await s.advanceTo(5_000)
    expect(s.c.connected).toBe(false)
    expect(getDaemonConnectState('devbox')).toMatchObject({ connected: true, handover: true })
    // Seen in two looks a step apart, then dialled: well before the update answers.
    await s.advanceTo(15_000)
    expect(s.c.connected).toBe(true)
    expect(s.dialled.at(-1)).toBe(NEW_D.port)
    expect(state(s.c)._daemonInstanceId).toBe(NEW_D.instance)
    expect(state(s.c)._swapInFlight).not.toBeNull()
    // The handover stays armed until the update answers, and nothing waits on it while connected.
    expect(state(s.c)._handoverArmed).toBe(true)
    expect(s.c.handoverPending).toBe(false)
    expect(getDaemonConnectState('devbox')).toMatchObject({ connected: true, phase: 'connected' })

    // The verdict ends the swap as done: no second drop, no second dial, nothing deployed.
    await s.advanceTo(65_000)
    await s.run
    expect(state(s.c)._swapInFlight).toBeNull()
    expect(s.swapDone()).toBe(true)
    expect(state(s.c)._handoverArmed).toBe(false)
    expect(s.c.connected).toBe(true)
    expect(s.dialled).toEqual([NEW_D.port])
    expect(s.attached).toEqual([NEW_D.instance])
    expect(s.windowRanOut()).toBe(false)
    expect(s.duringSwap).toEqual([])
    expect(s.deploy).not.toHaveBeenCalled()
    expect(s.force).not.toHaveBeenCalled()
    expect(recentLinkDrops('devbox') ?? []).toEqual([])
  })

  it('a reconnect during the swap deploys, starts and probes nothing, and never takes the old daemon on its way out for the new one', async () => {
    // The old daemon still answers for 6 s after the drop, then nothing runs until the update fails.
    const s = scenario([{ atMs: 0, host: OLD_D }, { atMs: 6_000, host: null }], 50_000,
      new Error('Managed daemon update failed: the daemon never answered as the new executable'))
    await s.advanceTo(49_000)
    expect(s.c.connected).toBe(false)
    expect(s.duringSwap).toEqual([])
    // The old daemon was dialled once at most, and its hello (its own instance) did not count.
    expect(s.dialled.filter((p) => p === OLD_D.port).length).toBeLessThanOrEqual(1)
    expect(state(s.c)._daemonInstanceId).toBe(OLD_D.instance)
    await s.advanceTo(56_000)
    await s.run
    // The swap is over: the usual reconnect runs (and is refused, nothing runs there), still no deploy.
    expect(state(s.c)._swapInFlight).toBeNull()
    expect(s.deploy).not.toHaveBeenCalled()
    expect(s.force).not.toHaveBeenCalled()
    expect(s.c.connected).toBe(false)
  })

  it('a build the update then judges failed: the host puts the old daemon back, and the link reconnects to it, once, with no deploy and no drop counted', async () => {
    const s = scenario([
      { atMs: 8_000, host: NEW_D },
      // The host's stay check fails, and it puts the old build back: the new daemon's link drops.
      { atMs: 30_000, host: BACK_D, dropLink: true },
    ], 45_000, Object.assign(new Error('Managed daemon update failed: the new daemon answered and then did not stay serving for 30 s'), { buildFailed: true }))
    await s.advanceTo(15_000)
    expect(s.c.connected).toBe(true)
    expect(s.dialled.at(-1)).toBe(NEW_D.port)
    // The drop is the swap's: the handover window runs again, and reads wait for it.
    await s.advanceTo(30_500)
    expect(s.c.connected).toBe(false)
    expect(s.c.handoverPending).toBe(true)
    expect(getDaemonConnectState('devbox')).toMatchObject({ connected: true, handover: true })
    await s.advanceTo(42_000)
    expect(s.c.connected).toBe(true)
    expect(s.dialled.at(-1)).toBe(BACK_D.port)
    expect(state(s.c)._daemonInstanceId).toBe(BACK_D.instance)
    await s.advanceTo(50_000)
    await s.run
    // Connected when the update answered: the swap is done, and the host never read as down.
    expect(s.swapDone()).toBe(true)
    // On the old build, not the one the update wanted: the update's failure still shows.
    expect(state(s.c)._updateFailure).toMatchObject({ expected: EXPECTED })
    expect(s.windowRanOut()).toBe(false)
    // Long after the verdict: still on the old build, no other update tried, nothing deployed.
    await s.advanceTo(120_000)
    expect(s.c.connected).toBe(true)
    expect(s.dialled).toEqual([NEW_D.port, BACK_D.port])
    expect(s.attached).toEqual([NEW_D.instance, BACK_D.instance])
    expect(managedUpdate).toHaveBeenCalledTimes(1)
    expect(s.duringSwap).toEqual([])
    expect(s.deploy).not.toHaveBeenCalled()
    expect(s.force).not.toHaveBeenCalled()
    expect(recentLinkDrops('devbox') ?? []).toEqual([])
  })

  it('attached, then the network goes down and nothing answers for 45 s: the window ends, and the outage counts from the loss', async () => {
    const s = scenario([{ atMs: 8_000, host: NEW_D }, { atMs: 20_000, net: false, dropLink: true }], 300_000, 'applied')
    await s.advanceTo(15_000)
    expect(s.c.connected).toBe(true)
    // Within the window the loss is the swap's: no down, no drop yet, reads wait.
    await s.advanceTo(40_000)
    expect(s.c.handoverPending).toBe(true)
    expect(linkDownIntervals('devbox', 0, Date.now())).toEqual([])
    expect(recentLinkDrops('devbox') ?? []).toEqual([])
    // The window runs out with the link down: warned, and the ledger and the drops have it from 20 s on.
    await s.advanceTo(66_000)
    expect(s.windowEnded('the new build did not answer within the window')).toBe(true)
    expect(s.c.handoverPending).toBe(false)
    expect(getDaemonConnectState('devbox').connected).toBe(false)
    const down = linkDownIntervals('devbox', 0, Date.now())
    expect(down).toHaveLength(1)
    expect(down[0].start).toBe(s.at(20_000))
    expect(recentLinkDrops('devbox')).toEqual([s.at(20_000)])
    // Redials that keep failing add nothing, until the network is back.
    await s.advanceTo(120_000)
    expect(recentLinkDrops('devbox')).toEqual([s.at(20_000)])
    expect(s.duringSwap).toEqual([])
    expect(s.deploy).not.toHaveBeenCalled()
  })

  it('attached, then a drop, then the update fails while the link is down: warned as the failed update, waiting reads wake, the down is noted, no drop counted', async () => {
    const s = scenario([{ atMs: 8_000, host: NEW_D }, { atMs: 20_000, net: false, dropLink: true }], 30_000,
      new Error('Managed daemon update failed: the new daemon answered and then did not stay serving for 30 s'))
    await s.advanceTo(25_000)
    expect(s.c.handoverPending).toBe(true)
    let woke = false
    void waitHostLink('daemon:devbox', 10 * 60_000, () => false).then(() => { woke = true })
    await s.advanceTo(31_000)
    await s.run
    expect(s.windowEnded('the service update failed')).toBe(true)
    expect(woke).toBe(true)
    expect(state(s.c)._handoverArmed).toBe(false)
    expect(getDaemonConnectState('devbox').connected).toBe(false)
    const down = linkDownIntervals('devbox', 0, Date.now())
    expect(down).toHaveLength(1)
    expect(down[0].start).toBe(s.at(20_000))
    expect(recentLinkDrops('devbox') ?? []).toEqual([])
    expect(s.deploy).not.toHaveBeenCalled()
  })

  it('once the swap is over, a drop counts again: the handover and the attach are really over', async () => {
    const s = scenario([{ atMs: 8_000, host: NEW_D }], 58_000, 'applied')
    await s.advanceTo(65_000)
    await s.run
    expect(s.c.connected).toBe(true)
    expect(state(s.c)._handoverArmed).toBe(false)
    expect(state(s.c)._swapAttachable).toBe(false)
    expect(state(s.c)._swapAttached).toBe(false)
    const lostAt = Date.now()
    priv(s.c).handleConnectionLost()
    expect(s.c.handoverPending).toBe(false)
    expect(getDaemonConnectState('devbox').connected).toBe(false)
    expect(recentLinkDrops('devbox')).toEqual([lostAt])
    // Open from the loss on (read a moment later, as a reader would).
    expect(linkDownIntervals('devbox', 0, lostAt + 1_000, lostAt + 1_000)[0]?.start).toBe(lostAt)
  })

  it('a new build in a crash loop (answers, exits, a new instance every few seconds): one attach per instance that stayed, none for a short one, and no drop counted', async () => {
    // The service restarts it: instances that live 5 s from 8 s to 28 s, then 1 s ones to 40 s,
    // then the host puts the old build back. Each exit drops a link that rode it.
    const steps: Step[] = []
    const crash = (i: number): HostDaemon => ({ pid: 5000 + i, port: 33000 + i, instance: `d-${5000 + i}-crash`, version: EXPECTED })
    let i = 0
    for (let at = 8_000; at < 28_000; at += 5_000) steps.push({ atMs: at, host: crash(i++), dropLink: true })
    for (let at = 28_000; at < 40_000; at += 1_000) steps.push({ atMs: at, host: crash(i++), dropLink: true })
    steps.push({ atMs: 40_000, host: BACK_D, dropLink: true })
    const s = scenario(steps, 50_000, new Error('Managed daemon update failed: the new daemon answered and then did not stay serving for 30 s (its process exited)'))
    await s.advanceTo(48_000)
    // No instance attached twice, and none of the 1 s ones at all.
    expect(new Set(s.attached).size).toBe(s.attached.length)
    const shortLived = new Set(Array.from({ length: 12 }, (_, k) => crash(4 + k).instance))
    expect(s.attached.filter((x) => shortLived.has(x))).toEqual([])
    // The 5 s ones stayed long enough to be seen twice, each attached once; the old build last.
    expect(s.attached).toEqual([0, 1, 2, 3].map((k) => crash(k).instance).concat(BACK_D.instance))
    expect(s.attached.at(-1)).toBe(BACK_D.instance)
    // Every drop was the swap's: nothing counts toward "unstable", and reads waited.
    expect(recentLinkDrops('devbox') ?? []).toEqual([])
    expect(s.windowRanOut()).toBe(false)
    await s.advanceTo(56_000)
    await s.run
    expect(s.c.connected).toBe(true)
    expect(s.swapDone()).toBe(true)
    expect(s.duringSwap).toEqual([])
    expect(s.deploy).not.toHaveBeenCalled()
  })

  it('a new daemon whose hello is refused or lacks a capability is never attached; the swap ends the usual way', async () => {
    const s = scenario([{ atMs: 8_000, host: { ...NEW_D, caps: false } }], 40_000, 'applied')
    await s.advanceTo(39_000)
    expect(s.c.connected).toBe(false)
    expect(s.attached).toEqual([])
    expect(s.dialled.length).toBeGreaterThanOrEqual(1)
    expect(s.duringSwap).toEqual([])
    await s.advanceTo(46_000)
    await s.run
    expect(state(s.c)._swapInFlight).toBeNull()
    // The usual reconnect after the swap, as before (a hello that fails there forces the redeploy).
    expect(s.c.connected).toBe(false)
    expect(s.deploy).not.toHaveBeenCalled()
  })

  it('an old daemon that names no instance: only the new one, which does, is attached', async () => {
    const legacy: HostDaemon = { ...OLD_D, instance: null }
    const s = scenario([{ atMs: 0, host: legacy }, { atMs: 4_000, host: null }, { atMs: 8_000, host: NEW_D }], 58_000, 'applied', { prior: legacy })
    await s.advanceTo(6_000)
    expect(s.c.connected).toBe(false)
    expect(state(s.c)._daemonInstanceId).toBeNull()
    await s.advanceTo(15_000)
    expect(s.c.connected).toBe(true)
    expect(s.attached).toEqual([NEW_D.instance])
    await s.advanceTo(65_000)
    await s.run
    expect(s.swapDone()).toBe(true)
    expect(s.duringSwap).toEqual([])
  })

  it('a connection torn down during the attach dial connects nothing, starts no ping and leaves no tunnel', async () => {
    const s = scenario([{ atMs: 8_000, host: NEW_D }], 58_000, 'applied')
    s.setOnDial((port) => { if (port === NEW_D.port) s.c.disconnect() })
    const close = vi.spyOn(priv(s.c), 'closeTransport')
    await s.advanceTo(20_000)
    expect(state(s.c)._destroyed).toBe(true)
    expect(s.c.connected).toBe(false)
    expect(s.reconnected).not.toHaveBeenCalled()
    expect(s.ping).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalled()
    expect(state(s.c).tunnel).toBeNull()
    // Nothing dials again after the teardown, the usual path included.
    const dials = s.dialled.length
    await s.advanceTo(65_000)
    await s.run
    expect(s.dialled.length).toBe(dials)
    expect(s.duringSwap).toEqual([])
    expect(s.deploy).not.toHaveBeenCalled()
  })
})

describe('the unmanaged background update', () => {
  it('stages while serving, and the stop opens the swap window', async () => {
    const c = make()
    const seen = stub(c, { probe: probe(), version: OLD })
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(priv(c), 'holdUpgradeForFoldPrewarm').mockResolvedValue(false)
    const lost = vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => { priv(c).setConnected(false) })
    state(c)._connected = true
    await priv(c).recheckPostponedUpgrade()
    const deployAt = seen.indexOf('DEPLOY')
    const stopAt = seen.findIndex((cmd) => cmd.includes('walnut-daemon-stop-confirmed'))
    expect(deployAt).toBeGreaterThanOrEqual(0)
    expect(stopAt).toBeGreaterThan(deployAt)
    expect(lost).toHaveBeenCalledTimes(1)
    expect(c.handoverPending).toBe(true)
  })
})

/**
 * The class: anything in a connect path that would put a new daemon on the
 * host or stop the old one before the host is served. The daemon update runs
 * through checkDaemonRunning → shouldUpgradeDaemon (unmanaged: stageUpgrade +
 * stop; managed: updateManagedDaemon). connect() and reconnect() may reach it
 * only with deferUpgrade, and upgradeBeforeServing (a daemon that refused the
 * handshake) only after the handshake. A new call site of these in either
 * method fails here and needs a reason in this list.
 */
describe('ratchet: no daemon update inside a connect while a live daemon answers', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/providers/daemon-connection.ts'), 'utf8')
  const body = (signature: RegExp): string => {
    const start = src.search(signature)
    expect(start).toBeGreaterThan(0)
    // The method ends at its closing brace, the first one at two-space indent.
    const end = src.indexOf('\n  }\n', start + 1)
    expect(end).toBeGreaterThan(start)
    return src.slice(start, end)
  }
  const UPGRADE_CALLS = /\b(shouldUpgradeDaemon|updateManagedDaemon|stageUpgrade|stopUnmanagedDaemon|deployDaemon|deployWalnutFile|uploadFile|forceRedeployAndReconnect|checkDaemonRunning|upgradeBeforeServing)\(/g

  it.each([
    ['connect', /\n {2}async connect\(\): Promise<void> \{/],
    ['reconnect', /\n {2}private async reconnect\(\): Promise<void> \{/],
  ])('%s(): every update path is the deferred one or comes after a refused handshake', (_name, signature) => {
    const text = body(signature)
    const calls = [...text.matchAll(UPGRADE_CALLS)].map((m) => {
      const line = text.slice(text.lastIndexOf('\n', m.index) + 1, text.indexOf('\n', m.index))
      return { fn: m[1], line: line.trim() }
    }).filter((c) => !c.line.startsWith('//') && !c.line.startsWith('*'))
    for (const call of calls) {
      if (call.fn === 'checkDaemonRunning') expect(call.line).toContain('deferUpgrade: true')
      else if (call.fn === 'upgradeBeforeServing') expect(call.line).toMatch(/!handshakeOk && this\._upgradeDeferred/)
      else expect(['forceRedeployAndReconnect']).toContain(call.fn)
    }
    expect(calls.some((c) => c.fn === 'checkDaemonRunning')).toBe(true)
    // And the deferred update is started once the link is up (else hosts stay on old daemons for good):
    // reconnect() does it in reconnected(), which both of its ways back call.
    const up = _name === 'reconnect' ? body(/\n {2}private reconnected\(/) : text
    if (_name === 'reconnect') expect(text).toMatch(/\n\s+this\.reconnected\(daemonPort, priorInstanceId\)/)
    expect(up).toMatch(/\n\s+this\.startDeferredUpgrade\(\)/)
  })

  // The way a reconnect attaches during a service's swap only reads and dials: a deploy, a start, a
  // stop, a service revive (checkDaemonRunning) or a ControlMaster rebuild there would race the
  // swap, which is why a reconnect waits for any other swap.
  it("attachDuringSwap(): no update, deploy, start, stop or ControlMaster call", () => {
    const text = body(/\n {2}private async attachDuringSwap\(/)
    const code = text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n')
    expect([...code.matchAll(UPGRADE_CALLS)].map((m) => m[1])).toEqual([])
    expect(code).not.toMatch(/\b(deployAndStart|ensureControlMaster|reviveRemoteService|resolveRemoteDir|detectServiceTakeover|sshExecStop|restoreUnstopped)\(/)
  })
})

// 2026-11-12: three host_exec runs held clouddev's update for over an hour, and the minute re-check
// logged a warning each time (61 an hour), which raised the log-spike alarm for a wait that works as
// designed. Every postpone goes through postponeUpgrade, so a new reason is covered by construction.
describe('a held update says so once, not every minute', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('warns on a new build, a new kind of reason, or a hold still going after 30 minutes; the rest at info', () => {
    vi.useFakeTimers({ now: new Date('2026-11-12T23:00:00Z') })
    const c = make()
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    const info = vi.spyOn(log.session, 'info').mockImplementation(() => {})
    const MSG = 'DaemonConnection: daemon update postponed; checking again'
    const level = (reason: string, expected = EXPECTED) => {
      warn.mockClear(); info.mockClear()
      priv(c).postponeUpgrade(reason, expected, OLD, { steady: true })
      const w = warn.mock.calls.some(([m]) => m === MSG)
      const i = info.mock.calls.some(([m]) => m === MSG)
      expect(w !== i).toBe(true)
      return w ? 'warn' : 'info'
    }
    expect(level('3 host_exec runs on the host would end when its Walnut server restarts')).toBe('warn')
    vi.advanceTimersByTime(60_000)
    expect(level('3 host_exec runs on the host would end when its Walnut server restarts')).toBe('info')
    // A different count is the same hold.
    expect(level('2 host_exec runs on the host would end when its Walnut server restarts')).toBe('info')
    // A different kind of reason is news.
    expect(level('a connect was in progress')).toBe('warn')
    expect(level('a connect was in progress')).toBe('info')
    // Holds that alternate are each said once.
    expect(level('3 host_exec runs on the host would end when its Walnut server restarts')).toBe('info')
    expect(level('a connect was in progress')).toBe('info')
    // A newer build is news.
    expect(level('a connect was in progress', 'walnut-daemon-newer')).toBe('warn')
    // The same hold still going after 30 minutes is said again.
    vi.advanceTimersByTime(30 * 60_000)
    expect(level('a connect was in progress', 'walnut-daemon-newer')).toBe('warn')
    // The gap between two updates ends by itself: never a warning, not even the first time.
    warn.mockClear(); info.mockClear()
    priv(c).postponeUpgrade('its Walnut server started 54 min ago', EXPECTED, OLD, { delayMs: 60_000, until: Date.now() + 60_000 })
    expect(warn.mock.calls.filter(([m]) => m === MSG)).toEqual([])
    expect(info.mock.calls.filter(([m]) => m === MSG)).toHaveLength(1)
    priv(c).clearUpgradeRecheck()
  })
})

// The host's one Walnut service (one-service-mode.ts): a mode that differs from what the hello
// says is an update due, with the same holds as a new build; with the experiments off nothing new
// is sent to a host that runs as the daemon.
describe('the host\'s mode rides the managed update', () => {
  const live = (c: DaemonConnection) => { state(c)._connected = true }
  type Opts = { serve?: { home: string; on: boolean }; onStaged?: () => boolean | Promise<boolean> }
  const optsOf = (call: number) => managedUpdate.mock.calls[call]![4] as Opts
  let envBefore: Record<string, string | undefined>
  beforeEach(() => {
    envBefore = { a: process.env.WALNUT_HOST_SERVICE_OFFER, b: process.env.WALNUT_SERVICE_LAUNCHER }
  })
  afterEach(async () => {
    for (const [k, v] of [['WALNUT_HOST_SERVICE_OFFER', envBefore.a], ['WALNUT_SERVICE_LAUNCHER', envBefore.b]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
    ;(await import('../../src/providers/in-process-daemon.js')).resetInProcessDaemonWantedForTests()
  })
  const experiments = async (on: boolean) => {
    process.env.WALNUT_HOST_SERVICE_OFFER = on ? '1' : '0'
    process.env.WALNUT_SERVICE_LAUNCHER = on ? '1' : '0'
    ;(await import('../../src/providers/in-process-daemon.js')).resetInProcessDaemonWantedForTests()
  }
  const managedHost = (version: string) => {
    const c = make()
    stub(c, { probe: MANAGED, version })
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(priv(c), 'holdUpgradeForFoldPrewarm').mockResolvedValue(false)
    vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => { state(c)._connected = false })
    managedUpdate.mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: Opts) => ((await opts?.onStaged?.()) === false ? 'held' : 'applied'))
    return c
  }

  it('the current build on a host whose follower is ready: the update carries --serve, with the walnut file staged', async () => {
    const { WALNUT_HOME: home } = await import('../../src/constants.js')
    const c = managedHost(EXPECTED)
    vi.spyOn(priv(c), 'serviceModeWant').mockResolvedValue({ want: 'walnut-serve' })
    const source = vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: null, existing: '/slot/walnut' })
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(managedUpdate).toHaveBeenCalledTimes(1)
    expect(source).toHaveBeenCalledWith(true)
    expect(optsOf(0).serve).toEqual({ home, on: true })
    expect(state(c)._modeAsked).toEqual({ expected: EXPECTED, want: 'walnut-serve' })
  })

  it('the current build with nothing to change: no update at all', async () => {
    const c = managedHost(EXPECTED)
    vi.spyOn(priv(c), 'serviceModeWant').mockResolvedValue({ want: null })
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(managedUpdate).not.toHaveBeenCalled()
  })

  it('a switch waits for host_exec runs, as a build does', async () => {
    const c = managedHost(EXPECTED)
    vi.spyOn(priv(c), 'serviceModeWant').mockResolvedValue({ want: 'walnut-serve' })
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: null, existing: '/slot/walnut' })
    vi.spyOn(c, 'send').mockImplementation((async (cmd: string) => (cmd === 'exec.list' ? { ok: true, jobs: [{ jobId: 'hx-1', running: true }] } : { ok: true })) as never)
    state(c)._capabilities = ['host-exec-v1']
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(managedUpdate).not.toHaveBeenCalled()
    expect(state(c).upgradeRecheckTimer).not.toBeNull()
  })

  it('experiments off: an older build updates with no mode word, and the follower is never asked', async () => {
    await experiments(false)
    const c = managedHost(OLD)
    vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    followerFact.mockClear()
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(managedUpdate).toHaveBeenCalledTimes(1)
    expect(optsOf(0)).not.toHaveProperty('serve')
    expect(followerFact).not.toHaveBeenCalled()
  })

  it('experiments off: this Walnut\'s service is switched back with --no-serve; another Walnut\'s is left alone', async () => {
    const { WALNUT_HOME: home } = await import('../../src/constants.js')
    await experiments(false)
    const ours = managedHost(EXPECTED)
    vi.spyOn(priv(ours), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    state(ours)._servesAs = { serves: 'walnut-serve', serviceHome: home }
    live(ours)
    await priv(ours).recheckPostponedUpgrade()
    expect(managedUpdate).toHaveBeenCalledTimes(1)
    expect(optsOf(0).serve).toEqual({ home, on: false })

    const theirs = managedHost(EXPECTED)
    vi.spyOn(priv(theirs), 'serviceDaemonSource').mockResolvedValue({ binary: '/fixture/daemon' })
    state(theirs)._servesAs = { serves: 'walnut-serve', serviceHome: '/home/other/.open-walnut' }
    live(theirs)
    await priv(theirs).recheckPostponedUpgrade()
    expect(managedUpdate).toHaveBeenCalledTimes(1)
  })

  // The leader's config decides the offer per host: with no list every host gets the whole offer (the
  // walnut file staged, --serve); a list names the only hosts offered, the others nothing; a host the
  // config takes the offer from (out of the list, hosts.<name>.service_offer: false) gets --no-serve.
  describe('the config\'s offer per host, with in_process_daemon off', () => {
    const configWith = (list: string[] | undefined, hosts?: Record<string, unknown>) => vi.doMock('../../src/core/config-manager.js', async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      getConfig: async () => ({ experimental: { in_process_daemon: false, service_launcher: true }, ...(list ? { host_service_offer: list } : {}), ...(hosts ? { hosts } : {}) }),
    }))
    beforeEach(() => {
      delete process.env.WALNUT_HOST_SERVICE_OFFER
      process.env.WALNUT_SERVICE_LAUNCHER = '1'
      followerFact.mockReturnValue({ kind: 'replica' })
    })
    afterEach(() => {
      vi.doUnmock('../../src/core/config-manager.js')
      followerFact.mockReturnValue({ kind: 'unknown' })
    })
    const readyHost = (key: string, serves: { serves: 'daemon' | 'walnut-serve'; serviceHome: string | null } = { serves: 'daemon', serviceHome: null }) => {
      const c = new DaemonConnection(key, TARGET)
      conns.push(c)
      stub(c, { probe: MANAGED, version: EXPECTED })
      vi.spyOn(log.session, 'info').mockImplementation(() => {})
      vi.spyOn(log.session, 'warn').mockImplementation(() => {})
      vi.spyOn(priv(c), 'holdUpgradeForFoldPrewarm').mockResolvedValue(false)
      vi.spyOn(priv(c), 'handleConnectionLost').mockImplementation(() => { state(c)._connected = false })
      managedUpdate.mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: Opts) => ((await opts?.onStaged?.()) === false ? 'held' : 'applied'))
      state(c)._launcher = { current: '/v/b/daemon', good: '/v/a/daemon', phase: 'committed', since: 1 }
      state(c)._platform = 'linux'
      state(c)._servesAs = serves
      live(c)
      return { c, source: vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: null, existing: '/slot/walnut' }) }
    }

    it('a listed host gets --serve with the walnut file staged; a host not in the list gets no update', async () => {
      const { WALNUT_HOME: home } = await import('../../src/constants.js')
      configWith(['devbox'])
      const listed = readyHost('devbox')
      await priv(listed.c).recheckPostponedUpgrade()
      expect(managedUpdate).toHaveBeenCalledTimes(1)
      expect(listed.source).toHaveBeenCalledWith(true)
      expect(optsOf(0).serve).toEqual({ home, on: true })

      const other = readyHost('gpu-box')
      await expect(priv(other.c).serviceModeWant()).resolves.toEqual({ want: null })
      await priv(other.c).recheckPostponedUpgrade()
      expect(managedUpdate).toHaveBeenCalledTimes(1)
    })

    it('taken out of the list: the host it serves as this Walnut\'s service gets --no-serve at its next update', async () => {
      const { WALNUT_HOME: home } = await import('../../src/constants.js')
      configWith([])
      const { c, source } = readyHost('devbox', { serves: 'walnut-serve', serviceHome: home })
      await priv(c).recheckPostponedUpgrade()
      expect(managedUpdate).toHaveBeenCalledTimes(1)
      expect(source).toHaveBeenCalledWith(false)
      expect(optsOf(0).serve).toEqual({ home, on: false })
    })

    // The default flip (2026-11-24): before it, no list offered no host.
    it('no list: every host is offered, --serve with the walnut file staged', async () => {
      const { WALNUT_HOME: home } = await import('../../src/constants.js')
      configWith(undefined)
      const { c, source } = readyHost('devbox')
      await priv(c).recheckPostponedUpgrade()
      expect(managedUpdate).toHaveBeenCalledTimes(1)
      expect(source).toHaveBeenCalledWith(true)
      expect(optsOf(0).serve).toEqual({ home, on: true })
    })

    it('hosts.<name>.service_offer false: a host that runs as the daemon is left as it is, and the follower is never asked', async () => {
      configWith(undefined, { devbox: { service_offer: false } })
      followerFact.mockClear()
      const { c } = readyHost('devbox')
      await priv(c).recheckPostponedUpgrade()
      expect(managedUpdate).not.toHaveBeenCalled()
      expect(followerFact).not.toHaveBeenCalled()
    })

    it('hosts.<name>.service_offer false: the host it serves as this Walnut\'s service gets --no-serve at its next update', async () => {
      const { WALNUT_HOME: home } = await import('../../src/constants.js')
      configWith(undefined, { devbox: { service_offer: false } })
      const { c, source } = readyHost('devbox', { serves: 'walnut-serve', serviceHome: home })
      await priv(c).recheckPostponedUpgrade()
      expect(managedUpdate).toHaveBeenCalledTimes(1)
      expect(source).toHaveBeenCalledWith(false)
      expect(optsOf(0).serve).toEqual({ home, on: false })
    })
  })

  it('a dist build with no walnut file for the host: no offer with this build, and the daemon binary is not marked failed', async () => {
    const c = managedHost(EXPECTED)
    // The real decision, with the follower ready and the experiments on.
    await experiments(true)
    followerFact.mockReturnValue({ kind: 'replica' })
    state(c)._launcher = { current: '/v/b/daemon', good: '/v/a/daemon', phase: 'committed', since: 1 }
    state(c)._platform = 'linux'
    vi.spyOn(priv(c), 'deployWalnutFile').mockImplementation(async () => priv(c).walnutFileUnfit('no such target'))
    live(c)
    await priv(c).recheckPostponedUpgrade()
    expect(managedUpdate).not.toHaveBeenCalled()
    expect((state(c)._serveUnfit as { expected: string }).expected).toBe(EXPECTED)
    // The walnut file's failure is not remembered as the daemon binary's (it would hold back the next deploy of the binary).
    expect(state(c)._fileFailed).toBeNull()
    // Asked again, this build gets no offer: nothing is due.
    await expect(priv(c).serviceModeWant()).resolves.toMatchObject({ want: 'daemon', why: expect.stringMatching(/walnut file cannot go/) })
    followerFact.mockReturnValue({ kind: 'unknown' })
  })

  it('a connect that finds the current build checks the mode, and a due switch runs as the update', async () => {
    vi.useFakeTimers()
    const c = make()
    stub(c, { probe: probe(), version: EXPECTED })
    vi.spyOn(log.session, 'info').mockImplementation(() => {})
    const recheck = vi.spyOn(priv(c), 'recheckPostponedUpgrade').mockResolvedValue(undefined)
    const want = vi.spyOn(priv(c), 'serviceModeWant').mockResolvedValue({ want: 'walnut-serve' })
    live(c)
    state(c)._upgradeDeferred = true
    state(c)._daemonVersion = EXPECTED
    priv(c).startDeferredUpgrade()
    await vi.advanceTimersByTimeAsync(10)
    expect(recheck).toHaveBeenCalledTimes(1)
    want.mockResolvedValue({ want: null })
    state(c)._upgradeDeferred = true
    priv(c).startDeferredUpgrade()
    await vi.advanceTimersByTimeAsync(10)
    expect(recheck).toHaveBeenCalledTimes(1)
  })

  // a3b land 2 review M1 and M2: only a switch whose update ran counts as asked, and that fact is
  // on disk, so a held try is asked again and a leader restart does not restart the service again.
  describe('a switch counts as asked only when its update ran, and that is kept on disk', () => {
    let dir = ''
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mode-asked-'))
      process.env.WALNUT_UPDATE_MODE_ASKED_FILE = path.join(dir, 'asked.json')
    })
    afterEach(() => {
      delete process.env.WALNUT_UPDATE_MODE_ASKED_FILE
      fs.rmSync(dir, { recursive: true, force: true })
      followerFact.mockReturnValue({ kind: 'unknown' })
    })
    // The real decision: experiments on, this Walnut's follower ready, the daemon under the launcher.
    const offered = async () => {
      await experiments(true)
      followerFact.mockReturnValue({ kind: 'replica' })
      const c = managedHost(EXPECTED)
      state(c)._launcher = { current: '/v/b/daemon', good: '/v/a/daemon', phase: 'committed', since: 1 }
      state(c)._platform = 'linux'
      vi.spyOn(priv(c), 'serviceDaemonSource').mockResolvedValue({ binary: null, existing: '/slot/walnut' })
      live(c)
      return c
    }
    const staged = (then: () => never | 'applied') => managedUpdate.mockImplementation(async (_s: unknown, _v: unknown, _io: unknown, _scope: unknown, opts?: Opts) => {
      if ((await opts?.onStaged?.()) === false) return 'held'
      return then()
    })

    it('refused as busy after it was staged: not recorded, the next check asks again', async () => {
      const c = await offered()
      staged(() => { throw new Error('daemon update refused: 1 host_exec run must finish first') })
      await priv(c).recheckPostponedUpgrade().catch(() => {})
      expect(managedUpdate).toHaveBeenCalledTimes(1)
      expect(state(c)._modeAsked ?? null).toBeNull()
      await expect(priv(c).serviceModeWant()).resolves.toEqual({ want: 'walnut-serve' })
      priv(c).clearUpgradeRecheck()
    })

    it('failed after its swap began: recorded with the failure, and Health names it', async () => {
      const c = await offered()
      staged(() => { throw new Error('the new service did not answer in 120 s') })
      await priv(c).recheckPostponedUpgrade().catch(() => {})
      expect(state(c)._modeAsked).toMatchObject({ expected: EXPECTED, want: 'walnut-serve', failed: expect.stringMatching(/did not answer/) })
      await expect(priv(c).serviceModeWant()).resolves.toMatchObject({ want: null, why: expect.stringMatching(/did not go through \(.*did not answer/) })
      priv(c).clearUpgradeRecheck()
    })

    it('went through: a new leader process (a new connection) reads it from disk and asks nothing', async () => {
      const first = await offered()
      staged(() => 'applied')
      await priv(first).recheckPostponedUpgrade()
      expect(managedUpdate).toHaveBeenCalledTimes(1)
      await (await import('../../src/providers/daemon-update-store.js')).updateStoresSettled()
      // The host's service chose the session helper anyway (service-entry.ts "any doubt").
      const next = await offered()
      await expect(priv(next).serviceModeWant()).resolves.toMatchObject({ want: null, why: expect.stringMatching(/took this build's update/) })
      await priv(next).recheckPostponedUpgrade()
      expect(managedUpdate).toHaveBeenCalledTimes(1)
    })
  })
})
