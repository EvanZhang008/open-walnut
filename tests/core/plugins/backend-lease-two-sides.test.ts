/**
 * The lease of an installed plugin, with BOTH real sides on one fake clock: the leader's runner
 * (plugins/backend-runner.ts, its handover gate) and the machine's own module
 * (replica/plugin-backends.ts) with the lease it really gets (replica/leader-lease.ts, from the
 * daemon's follower view). The thing cut is the daemon's tunnel to the leader (`primaryConnected`
 * false), while the replica's own link to its daemon stays up and keeps answering: what a lease keyed
 * to that link missed (review of 2026-11-30, finding 1). Sampled every 5 s: the plugin never runs on
 * both machines at once, through the cut, the leader taking it, and the machine coming back, and the
 * two cases of its return. Fake plugins, fake machines.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createLeaderBackendRunner } from '../../../src/core/plugins/backend-runner.js'
import type { BackendHostView } from '../../../src/core/plugins/backend-placement.js'
import { _forgetBackendRecordForTesting } from '../../../src/core/plugins/backend-record.js'
import { startHostPluginBackends } from '../../../src/replica/plugin-backends.js'
import { createLeaderLease } from '../../../src/replica/leader-lease.js'
import type { FollowerView } from '../../../src/host-server/daemon-link.js'
import { BACKEND_STEP_MS, INSTALLED_PLUGIN_LEASE_MS, INSTALLED_PLUGIN_LEASE_SLACK_MS, LEASE_CHECK_TICK_MS, LEASE_MARGIN_MS, REPLICA_STOP_WORST_MS } from '../../../src/lib/plugin-backend-names.js'

const roots: string[] = []
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-two-sides-')); roots.push(d); return d }
afterAll(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }) })

const STEP = 5_000

/** `builtin`: the plugin ships with Walnut (it has no code folder of its own); `leasedField`: the leader's spec names it in `pluginBackendsLeased` (a leader that counts with the solo ledger). */
async function machines(o: { daemonLinkOnly?: boolean; builtin?: boolean; leasedField?: boolean } = {}) {
  _forgetBackendRecordForTesting()
  const t = { now: 1_700_000_000_000 }
  const tunnel = { up: true, cutAt: 0, silent: false }
  const leaderRuns = new Set<string>(['p'])
  const running = new Set<string>()
  const overlaps: string[] = []
  const listeners: Array<() => void> = []

  // The daemon's view, always answered (the replica's own link to it never drops); only its tunnel to the leader does.
  const link = {
    view: () => ({
      at: t.now,
      view: {
        holder: 'primary', backup: false, primaryConnected: tunnel.up || tunnel.silent, primaryHeardAgoMs: tunnel.up ? 0 : t.now - tunnel.cutAt,
        takeoverMs: 30_000, quietMs: 30_000, settings: {}, walnutId: 'w', home: '/h', epoch: 1, bridge: { connected: false, companion: null },
      } as unknown as FollowerView,
    }),
    on: (_event: 'view', cb: () => void) => { listeners.push(cb); return () => {} },
  } as unknown as Parameters<typeof createLeaderLease>[0]
  const lease = createLeaderLease(link, () => t.now)

  /** The spec the replica holds: what the leader last delivered through the tunnel. */
  let held: string[] = []
  const replica = startHostPluginBackends({
    walnutId: 'w',
    named: () => [],
    ownNamed: () => held,
    settings: () => undefined,
    credentialKeys: () => [],
    load: async (req) => { for (const id of req.only) running.add(id) },
    unload: async () => { running.clear() },
    records: () => [...running].map((id) => ({ id, state: 'active' })),
    seed: () => {},
    wroteSecret: async () => false,
    findHome: async () => ({ why: 'none' }),
    builtin: async () => !!o.builtin,
    ...(o.leasedField ? { leased: () => held } : {}),
    ownCodeDir: async (id) => path.join(tmp(), id),
    ownHome: () => tmp(),
    log: () => {},
    tickMs: 3_600_000,
    // `daemonLinkOnly`: what the wiring read before the review, this server's own link to its daemon (always up).
    linked: o.daemonLinkOnly ? () => true : lease.heard,
    ...(o.daemonLinkOnly ? {} : { heardAt: lease.heardAt }),
    viewSeq: lease.viewSeq,
    clock: () => t.now,
    wall: () => t.now,
  })

  const view = (): BackendHostView | undefined => !tunnel.up ? undefined : ({
    phase: 'running', program: 'replica', lastReportAt: t.now,
    server: { pluginBackends: replica.report() ?? {}, pluginBackendsApplied: replica.applied() ?? [] },
  } as BackendHostView)
  const placed = new Map<string, string>([['p', 'h']])
  const sample = () => { if (leaderRuns.has('p') && running.has('p')) overlaps.push(`t+${t.now}`) }

  const runner = createLeaderBackendRunner({
    home: tmp(),
    placed: async () => new Map(placed),
    view: () => view(),
    settle: async (id) => { leaderRuns[runner.elsewhere(id) ? 'delete' : 'add'](id); sample() },
    log: () => {},
    now: () => t.now,
    strict: () => true,
    labelOf: () => 'Home PC',
    // The spec reaches the machine only through the tunnel: cut, the send fails and is tried again later.
    respec: async () => {
      if (!tunnel.up) throw new Error('the tunnel is down')
      held = runner.namesOn('p', 'h') && placed.get('p') === 'h' ? ['p'] : []
      for (const cb of listeners) cb()
      await replica.look()
    },
  })

  const step = async (ms = STEP) => {
    t.now += ms
    await replica.look()
    await runner.look()
    sample()
  }
  return { t, tunnel, leaderRuns, running, overlaps, runner, replica, step, placed, cut: () => { tunnel.up = false; tunnel.cutAt = t.now },
    /** A cut that sends no close: the daemon still counts its tunnel connected, and only the time since the leader last spoke grows. */
    cutSilently: () => { tunnel.up = false; tunnel.silent = true; tunnel.cutAt = t.now }, rejoin: () => { tunnel.up = true; for (const cb of listeners) cb() } }
}

describe('an installed plugin and a cut tunnel between its machine and the leader', () => {
  it('the tunnel is cut longer than the lease: the machine stops it by itself first, then the leader runs it, never both; the machine back stays stopped', async () => {
    const m = await machines()
    for (let i = 0; i < 4; i++) await m.step()
    expect(m.running.has('p')).toBe(true)
    expect(m.leaderRuns.has('p')).toBe(false)
    m.cut()
    let stoppedAt = -1
    let leaderAt = -1
    const cutAt = m.t.now
    for (let i = 0; i < 40; i++) {
      await m.step()
      if (!m.running.has('p') && stoppedAt < 0) stoppedAt = m.t.now - cutAt
      if (m.leaderRuns.has('p') && leaderAt < 0) leaderAt = m.t.now - cutAt
    }
    expect(stoppedAt).toBeGreaterThan(INSTALLED_PLUGIN_LEASE_MS)
    expect(leaderAt).toBeGreaterThanOrEqual(INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS)
    expect(leaderAt).toBeGreaterThanOrEqual(stoppedAt)
    expect(m.runner.fellBack('p')?.why).toMatch(/did not answer for 2 minutes/)
    // The tunnel is back: the leader's spec (no longer naming it) arrives; the machine never starts it again.
    m.rejoin()
    for (let i = 0; i < 12; i++) await m.step()
    expect(m.running.has('p')).toBe(false)
    expect(m.leaderRuns.has('p')).toBe(true)
    expect(m.overlaps).toEqual([])
  })

  it('back before the leader took it: the leader never ran it, and the machine starts it again from the leader\'s spec', async () => {
    const m = await machines()
    for (let i = 0; i < 4; i++) await m.step()
    m.cut()
    for (let i = 0; i < 15; i++) await m.step() // 75 s: past the machine's lease (60 s), before the leader's (105 s)
    expect(m.running.has('p')).toBe(false)
    expect(m.leaderRuns.has('p')).toBe(false)
    m.rejoin()
    for (let i = 0; i < 12; i++) await m.step()
    expect(m.running.has('p')).toBe(true)
    expect(m.leaderRuns.has('p')).toBe(false)
    expect(m.overlaps).toEqual([])
  })

  it('the check can see the fault: with only the link to its own daemon counted (the old wiring), both machines run it', async () => {
    const m = await machines({ daemonLinkOnly: true })
    for (let i = 0; i < 4; i++) await m.step()
    m.cut()
    for (let i = 0; i < 40; i++) await m.step()
    expect(m.leaderRuns.has('p')).toBe(true)
    expect(m.running.has('p')).toBe(true)
    expect(m.overlaps.length).toBeGreaterThan(0)
  })

  // Review round 3, N4: the replica counts the lease from the leader's real last word, not from the look that still found
  // the leader inside the quiet window, so a silent partition cannot make it stop later than the leader's takeover.
  it('a cut that sends no close: the machine stops within the lease of the last word, long before the leader runs it, never both', async () => {
    const m = await machines()
    for (let i = 0; i < 4; i++) await m.step()
    m.cutSilently()
    const cutAt = m.t.now
    let stoppedAt = -1
    let leaderAt = -1
    for (let i = 0; i < 40; i++) {
      await m.step()
      if (!m.running.has('p') && stoppedAt < 0) stoppedAt = m.t.now - cutAt
      if (m.leaderRuns.has('p') && leaderAt < 0) leaderAt = m.t.now - cutAt
    }
    expect(stoppedAt).toBeGreaterThan(0)
    expect(stoppedAt).toBeLessThanOrEqual(INSTALLED_PLUGIN_LEASE_MS + STEP)
    expect(leaderAt).toBeGreaterThanOrEqual(INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS)
    expect(leaderAt - stoppedAt).toBeGreaterThanOrEqual(LEASE_MARGIN_MS)
    expect(m.overlaps).toEqual([])
  })

  it('the leader\'s earliest takeover is later than the machine\'s worst-case stop by a stated margin, from the same constants', () => {
    // The machine: the lease from the last word, its check every tick, and an unload of at most one step.
    expect(REPLICA_STOP_WORST_MS).toBe(INSTALLED_PLUGIN_LEASE_MS + LEASE_CHECK_TICK_MS + BACKEND_STEP_MS)
    // The leader: the lease plus the slack, from the first failed look.
    expect(INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS - REPLICA_STOP_WORST_MS).toBeGreaterThanOrEqual(LEASE_MARGIN_MS)
    expect(LEASE_MARGIN_MS).toBeGreaterThan(0)
    // The slack is built from those parts, not set beside them.
    expect(INSTALLED_PLUGIN_LEASE_SLACK_MS).toBe(LEASE_CHECK_TICK_MS + BACKEND_STEP_MS + LEASE_MARGIN_MS)
  })
})

describe('a built-in plugin on a leader that counts with the solo ledger (no leader switch)', () => {
  const cutLonger = async (m: Awaited<ReturnType<typeof machines>>) => {
    for (let i = 0; i < 4; i++) await m.step()
    expect(m.running.has('p')).toBe(true)
    m.cut()
    for (let i = 0; i < 40; i++) await m.step()
  }

  it('the lease stops it on its machine by itself first, then the leader runs it meanwhile: never both, and it stays stopped when the machine is back', async () => {
    const m = await machines({ builtin: true, leasedField: true })
    await cutLonger(m)
    expect(m.running.has('p')).toBe(false)
    expect(m.leaderRuns.has('p')).toBe(true)
    m.rejoin()
    for (let i = 0; i < 12; i++) await m.step()
    expect(m.running.has('p')).toBe(false)
    expect(m.overlaps).toEqual([])
  })

  it('the check can see the fault: without the leader naming it leased (the wiring of a leader under the permit), the machine keeps running it and both run it', async () => {
    const m = await machines({ builtin: true })
    await cutLonger(m)
    expect(m.running.has('p') && m.leaderRuns.has('p')).toBe(true)
    expect(m.overlaps.length).toBeGreaterThan(0)
  })
})
