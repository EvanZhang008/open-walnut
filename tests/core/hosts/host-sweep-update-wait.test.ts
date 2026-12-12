/**
 * The minute sweep over every host (host-down-gauge.ts reportHostDownGauges) is what asks Walnut
 * Health about a host's update wait (daemon-update-wait-health.ts): a long wait is raised once
 * over many sweeps, and recovers at the first sweep after the update landed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { raised, recovered, conn, hosts } = vi.hoisted(() => ({
  raised: [] as Array<Record<string, unknown>>,
  recovered: [] as string[][],
  conn: { wait: null as Record<string, unknown> | null, connected: true, phase: null as string | null, error: null as string | null },
  hosts: { list: { devbox: { hostname: 'devbox.example.test', label: 'Dev box' } } as Record<string, unknown> },
}))
vi.mock('../../../src/core/notifications/store.js', () => ({
  upsertNotification: async (item: Record<string, unknown>) => { raised.push(item); return { record: item, outcome: 'inserted' } },
  recoverNotifications: async (keys: string[]) => { recovered.push(keys); return { recovered: [] } },
}))
vi.mock('../../../src/core/server-role.js', () => ({ isFollower: () => false }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: hosts.list }) }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  getDaemonConnectState: (host: string) => ({ host, connected: conn.connected, phase: conn.phase ?? (conn.connected ? 'connected' : 'reconnecting'), phaseElapsedMs: 0, connectElapsedMs: 0, ...(conn.error ? { error: conn.error } : {}), ...(conn.wait ? { daemonUpdateWait: conn.wait } : {}) }),
}))

import { hostDownEvidence, reportHostDownGauges, stopHostDownWatch } from '../../../src/core/hosts/host-down-gauge.js'
import { setGaugeSink } from '../../../src/core/health-monitor/gauges.js'
import { _resetDaemonUpdateWaitHealthForTesting, daemonUpdateWaitHealthSettled, daemonUpdateWaitKey } from '../../../src/core/hosts/daemon-update-wait-health.js'
import { LONG_POSTPONE_MS, endUpdateWait } from '../../../src/providers/daemon-update-wait.js'

/** Every Health write the sweeps started has ended. */
const settle = daemonUpdateWaitHealthSettled

beforeEach(() => {
  raised.length = 0
  recovered.length = 0
  conn.wait = null
  conn.connected = true
  conn.phase = null
  conn.error = null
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
