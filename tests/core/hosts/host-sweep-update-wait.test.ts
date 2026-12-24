/**
 * The minute sweep over every host (host-down-gauge.ts reportHostDownGauges) is what asks Walnut
 * Health about a host's update wait (daemon-update-wait-health.ts): a long wait is raised once
 * over many sweeps, and recovers at the first sweep after the update landed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { raised, recovered, conn, hosts, profile } = vi.hoisted(() => ({
  profile: { kind: 'dev-box' as string, alwaysOn: null as boolean | null },
  raised: [] as Array<Record<string, unknown>>,
  recovered: [] as string[][],
  conn: { wait: null as Record<string, unknown> | null, connected: true, phase: null as string | null, error: null as string | null, connectedAt: null as number | null },
  hosts: { list: { devbox: { hostname: 'devbox.example.test', label: 'Dev box' } } as Record<string, unknown> },
}))
vi.mock('../../../src/core/notifications/store.js', () => ({
  upsertNotification: async (item: Record<string, unknown>) => { raised.push(item); return { record: item, outcome: 'inserted' } },
  recoverNotifications: async (keys: string[]) => { recovered.push(keys); return { recovered: [] } },
}))
vi.mock('../../../src/core/server-role.js', () => ({ isFollower: () => false }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: hosts.list }) }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  getDaemonConnectState: (host: string) => ({ host, connected: conn.connected, phase: conn.phase ?? (conn.connected ? 'connected' : 'reconnecting'), phaseElapsedMs: 0, connectElapsedMs: 0, ...(conn.error ? { error: conn.error } : {}), ...(conn.wait ? { daemonUpdateWait: conn.wait } : {}), ...(conn.connectedAt ? { connectedAt: conn.connectedAt } : {}) }),
}))
// The machine's kind, as its profile says (only the kind is read here).
vi.mock('../../../src/core/hosts/host-profile.js', async (orig) => ({ ...await orig<Record<string, unknown>>(), readHostProfile: async () => ({ kind: profile.kind }) }))
// Whether it is kept on, as its capabilities say; the fleet cache stays empty (no last week to read).
vi.mock('../../../src/core/hosts/capability-reader.js', () => ({ readHostCapabilities: async () => ({ alwaysOn: profile.alwaysOn }) }))
vi.mock('../../../src/core/hosts/fleet-cache.js', async (orig) => ({ ...await orig<Record<string, unknown>>(), fleetCacheEntry: () => null }))

import { hostDownEvidence, hostDownWatches, reportHostDownGauges, stopHostDownWatch } from '../../../src/core/hosts/host-down-gauge.js'
import { setGaugeSink } from '../../../src/core/health-monitor/gauges.js'
import { _resetDaemonUpdateWaitHealthForTesting, daemonUpdateWaitHealthSettled, daemonUpdateWaitKey } from '../../../src/core/hosts/daemon-update-wait-health.js'
import { BEHIND_HEALTH_MS, DARK_WAKE_HOLD_WHY, DARK_WAKE_LINK_MS, LONG_POSTPONE_MS, endUpdateWait } from '../../../src/providers/daemon-update-wait.js'

/** Every Health write the sweeps started has ended. */
const settle = daemonUpdateWaitHealthSettled

beforeEach(() => {
  raised.length = 0
  recovered.length = 0
  conn.wait = null
  conn.connected = true
  conn.phase = null
  conn.error = null
  conn.connectedAt = null
  profile.kind = 'dev-box'
  profile.alwaysOn = null
  stopHostDownWatch()
  hosts.list = { devbox: { hostname: 'devbox.example.test', label: 'Dev box' } }
  _resetDaemonUpdateWaitHealthForTesting()
})

describe('the host sweep and an update that waits', () => {
  it('raises a long wait once over many sweeps, and recovers it once the update landed', async () => {
    conn.wait = { kind: 'postponed', why: 'waiting: service.handover: active ACP workers or relay requests must finish first', since: Date.now() - LONG_POSTPONE_MS - 60_000, expected: 'build-new' }
    for (let i = 0; i < 3; i++) await reportHostDownGauges()
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
    await settle()
    expect(raised).toHaveLength(1)
    expect(raised[0]).toMatchObject({ host: 'devbox', title: 'The Walnut server on Dev box still waits for its update' })
    // The link drops a while (its connect state has no wait then): the item stays as it is.
    const waiting = conn.wait
    conn.wait = null
    conn.connected = false
    await reportHostDownGauges()
    await settle()
    expect(recovered).toEqual([])
    conn.connected = true
    conn.wait = waiting
    await reportHostDownGauges()
    await settle()
    expect(raised).toHaveLength(1)
    // Connected and reading no wait for a sweep (a decision made again): the item stays.
    conn.wait = null
    await reportHostDownGauges()
    await settle()
    expect(recovered).toEqual([])
    // The update landed: recovered at the next sweep.
    endUpdateWait('devbox')
    await reportHostDownGauges()
    await reportHostDownGauges()
    await vi.waitFor(() => expect(recovered).toEqual([[daemonUpdateWaitKey('devbox')]]), { timeout: 10_000 })
    await settle()
    expect(recovered).toHaveLength(1)
  })

  // 2026-12-14 (Walnut Health "Background errors keep happening"): a home laptop slept on battery
  // with a dark wake every 10 to 17 min (pmset "DarkWake from Deep Idle ... 2 secs"); each wake's link
  // lived 30 to 90 s and cut the update's upload, and its wait was raised though nothing was wrong.
  it('a long wait on a young link to a sleeping laptop is no news; a dev box on as young a link raises it', async () => {
    conn.wait = { kind: 'cooldown', why: 'an update was tried 385 s ago', since: Date.now() - LONG_POSTPONE_MS - 60_000, expected: 'build-new' }
    profile.kind = 'laptop'
    conn.connectedAt = Date.now() - 60_000
    for (let i = 0; i < 3; i++) await reportHostDownGauges()
    await settle()
    expect(raised).toEqual([])
    // A dev box on as young a link: its link has no dark wake, so the wait is raised.
    profile.kind = 'dev-box'
    await reportHostDownGauges()
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
    // A dark-wake link says nothing new: the item up stays up, neither recovered nor raised again.
    profile.kind = 'laptop'
    recovered.length = 0
    for (let i = 0; i < 5; i++) await reportHostDownGauges()
    await settle()
    expect(recovered).toEqual([])
    expect(raised).toHaveLength(1)
    // Awake (its link outlived any dark wake): still the one item, not a second.
    conn.connectedAt = Date.now() - DARK_WAKE_LINK_MS - 1_000
    await reportHostDownGauges()
    await settle()
    expect(raised).toHaveLength(1)
  })

  it('a laptop kept always on gets no dark-wake grace: its long wait on a young link is raised', async () => {
    profile.kind = 'laptop'
    profile.alwaysOn = true
    conn.connectedAt = Date.now() - 60_000
    conn.wait = { kind: 'cooldown', why: 'an update was tried 385 s ago', since: Date.now() - LONG_POSTPONE_MS - 60_000, expected: 'build-new' }
    await reportHostDownGauges()
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
  })

  it('a laptop just past the bound whose wait is still the dark-wake hold is not raised (the morning after a night asleep)', async () => {
    profile.kind = 'laptop'
    conn.connectedAt = Date.now() - DARK_WAKE_LINK_MS - 2_000
    conn.wait = { kind: 'postponed', why: `waiting: ${DARK_WAKE_HOLD_WHY}`, since: Date.now() - LONG_POSTPONE_MS - 60_000, expected: 'build-new' }
    for (let i = 0; i < 3; i++) await reportHostDownGauges()
    await settle()
    expect(raised).toEqual([])
  })

  it('a sleeping laptop awake on an old link raises its long wait', async () => {
    profile.kind = 'laptop'
    conn.connectedAt = Date.now() - DARK_WAKE_LINK_MS - 1_000
    conn.wait = { kind: 'cooldown', why: 'an update was tried 385 s ago', since: Date.now() - LONG_POSTPONE_MS - 60_000, expected: 'build-new' }
    await reportHostDownGauges()
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
  })

  it('a sleeping laptop a day behind is still raised, dark wake or not', async () => {
    profile.kind = 'laptop'
    conn.connectedAt = Date.now() - 30_000
    conn.wait = { kind: 'cooldown', why: 'an update was tried 385 s ago', since: Date.now() - LONG_POSTPONE_MS - 60_000, behindSince: Date.now() - BEHIND_HEALTH_MS - 60_000, expected: 'build-new' }
    await reportHostDownGauges()
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
    expect(raised[0]).toMatchObject({ title: 'The Walnut server on Dev box has been behind this Walnut\'s build for over a day' })
  })

  it('a host removed from the config while its item is up: the next sweep recovers it', async () => {
    conn.wait = { kind: 'postponed', why: 'busy', since: Date.now() - LONG_POSTPONE_MS - 60_000, expected: 'build-new' }
    await reportHostDownGauges()
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
    hosts.list = {}
    await reportHostDownGauges()
    await vi.waitFor(() => expect(recovered).toEqual([[daemonUpdateWaitKey('devbox')]]), { timeout: 10_000 })
  })
})

describe('the host sweep and a host that stays down', () => {
  it('a dial that runs after a failure keeps the host down, with the failure as its evidence, until it connects', async () => {
    // 2026-12-04: home-pc away for a day, re-dialled every 3 minutes, 30 s in `tunnel` each time:
    // a sweep inside a dial read 0 and the alarm cleared while the PC was still away.
    conn.connected = false
    conn.phase = 'failed'
    conn.error = 'connect ETIMEDOUT 10.0.0.9:22'
    expect(await reportHostDownGauges()).toEqual(['devbox'])
    conn.phase = 'tunnel'
    conn.error = null
    expect(await reportHostDownGauges()).toEqual(['devbox'])
    expect(await reportHostDownGauges()).toEqual(['devbox'])
    const evidence = hostDownEvidence('devbox').join('\n')
    expect(evidence).toContain('- State: tunnel')
    expect(evidence).toContain('ETIMEDOUT')
    conn.connected = true
    conn.phase = null
    expect(await reportHostDownGauges()).toEqual([])
    // Once up, a first dial is not down again until it fails.
    conn.connected = false
    conn.phase = 'tunnel'
    expect(await reportHostDownGauges()).toEqual([])
  })

  it('after a restart a host still away reads no sample while it dials, never a 0, then 1 once a dial fails', async () => {
    const readings: Array<number | null> = []
    setGaugeSink((key, value) => { if (key === 'host.down{host=devbox}') readings.push(value) })
    readings.length = 0 // attaching hands over what earlier sweeps left pending
    try {
      conn.connected = false
      conn.phase = 'idle'
      await reportHostDownGauges()
      conn.phase = 'tunnel'
      await reportHostDownGauges()
      conn.phase = 'failed'
      conn.error = 'connect ETIMEDOUT 10.0.0.9:22'
      await reportHostDownGauges()
      conn.phase = 'tunnel'
      conn.error = null
      await reportHostDownGauges()
      conn.connected = true
      conn.phase = null
      await reportHostDownGauges()
      // Removed from the config: its sticky gauge is set back to 0, once.
      hosts.list = {}
      await reportHostDownGauges()
      await reportHostDownGauges()
      expect(readings).toEqual([null, null, 1, 1, 0, 0])
    } finally {
      setGaugeSink(null)
    }
  })
})

describe('which hosts\' outages the host.down alarm looks into', () => {
  it('a listed host it dials; not a found one nobody connected explicitly, one only its door reaches, or one turned off', async () => {
    expect(hostDownWatches('devbox')).toBe(false)
    hosts.list = {
      devbox: { hostname: 'devbox.example.test' },
      found: { hostname: 'found.example.test', discovered: true, connect: 'yes', connect_by: 'walnut' },
      yes: { hostname: 'yes.example.test', discovered: true, connect: 'yes' },
      off: { hostname: 'off.example.test', enabled: false },
      door: { transport: 'door' },
    }
    conn.connected = false
    await reportHostDownGauges()
    expect(Object.keys(hosts.list).filter(hostDownWatches)).toEqual(['devbox', 'yes'])
    // Removed from the config: nobody watches it.
    hosts.list = {}
    await reportHostDownGauges()
    expect(hostDownWatches('devbox')).toBe(false)
  })
})
