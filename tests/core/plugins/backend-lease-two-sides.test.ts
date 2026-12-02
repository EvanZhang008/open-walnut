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
import { describe, expect, it } from 'vitest'
import { BACKEND_STEP_MS, INSTALLED_PLUGIN_LEASE_MS, INSTALLED_PLUGIN_LEASE_SLACK_MS, LEASE_CHECK_TICK_MS, LEASE_MARGIN_MS, RELINK_SETTLE_MS, REPLICA_STOP_WORST_MS } from '../../../src/lib/plugin-backend-names.js'
import { machines, type Machines } from './backend-lease-machines.js'

const STEP = 5_000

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
    expect(m.runner.fellBack('p')?.why).toMatch(/did not answer for 3 minutes/)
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
  const cutLonger = async (m: Machines) => {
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

// The cut heals after the leader took the plugin: the spec the machine's daemon kept from before the cut still names it, and
// the leader's new spec goes out only once its link to that host is set up again. Only the leader's yes, asked after the
// heal, starts it there again (replica/plugin-backends.ts, the placement ask).
describe('the cut heals after the leader took the plugin, and its new spec is late', () => {
  const SECOND = 1_000
  const takeOver = async (m: Machines) => {
    for (let i = 0; i < 4; i++) await m.step()
    m.cut()
    for (let i = 0; i < 50; i++) await m.step() // 250 s: past the leader's takeover
    expect(m.leaderRuns.has('p')).toBe(true)
    expect(m.running.has('p')).toBe(false)
  }

  for (const delay of [20, 45, 120]) {
    it(`the new spec arrives ${delay} s after the heal: the machine never starts it again from the spec it held, and the leader keeps it`, async () => {
      const m = await machines({ specDelayMs: delay * SECOND })
      await takeOver(m)
      m.rejoin()
      for (let i = 0; i < delay + 60; i++) await m.step(SECOND)
      expect(m.running.has('p')).toBe(false)
      expect(m.leaderRuns.has('p')).toBe(true)
      expect(m.overlaps).toEqual([])
    })
  }

  it('the check can see the fault: without the placement ask (the wiring before), it starts again from the spec it held and both run it', async () => {
    // Its report claims the ask, as the leader's wiring before the older-machine fix never looked: the leader takes it over.
    const m = await machines({ specDelayMs: 45 * SECOND, noAsk: true, claimsAsk: true })
    await takeOver(m)
    m.rejoin()
    for (let i = 0; i < 105; i++) await m.step(SECOND)
    expect(m.overlaps.length).toBeGreaterThan(0)
  })

  it('a try again names it there once more: the leader stops it first, then says yes, and the machine starts it, never both', async () => {
    const m = await machines({ specDelayMs: 45 * SECOND })
    await takeOver(m)
    m.rejoin()
    for (let i = 0; i < 60; i++) await m.step(SECOND)
    m.runner.retry('p')
    for (let i = 0; i < 60; i++) await m.step(SECOND)
    expect(m.running.has('p')).toBe(true)
    expect(m.leaderRuns.has('p')).toBe(false)
    expect(m.overlaps).toEqual([])
  })
})

describe('the cut heals before the leader took the plugin, and its new spec is late', () => {
  const SECOND = 1_000
  const stoppedByLease = async (m: Machines) => {
    for (let i = 0; i < 4; i++) await m.step()
    m.cut()
    for (let i = 0; i < 15; i++) await m.step() // 75 s: past the machine's lease, before the leader's
    expect(m.running.has('p')).toBe(false)
    expect(m.leaderRuns.has('p')).toBe(false)
  }

  it('the leader still places it there: its yes starts it again at once, not stuck stopped on both machines', async () => {
    const m = await machines({ specDelayMs: 45 * SECOND })
    await stoppedByLease(m)
    m.rejoin()
    let startedAfter = -1
    for (let i = 0; i < 60; i++) {
      await m.step(SECOND)
      if (m.running.has('p') && startedAfter < 0) startedAfter = (i + 1) * SECOND
    }
    expect(startedAfter).toBeGreaterThan(0)
    expect(startedAfter).toBeLessThan(RELINK_SETTLE_MS)
    expect(m.leaderRuns.has('p')).toBe(false)
    expect(m.overlaps).toEqual([])
  })

  it('an older leader that cannot be asked: it starts again RELINK_SETTLE_MS after the heal, as before', async () => {
    const m = await machines({ specDelayMs: 45 * SECOND, olderLeader: true })
    await stoppedByLease(m)
    m.rejoin()
    let startedAfter = -1
    for (let i = 0; i < 60; i++) {
      await m.step(SECOND)
      if (m.running.has('p') && startedAfter < 0) startedAfter = (i + 1) * SECOND
    }
    expect(startedAfter).toBeGreaterThanOrEqual(RELINK_SETTLE_MS)
    expect(m.leaderRuns.has('p')).toBe(false)
    expect(m.overlaps).toEqual([])
  })
})

// The machine's server (or the whole machine) starts again while the leader is away: its daemon kept the spec that names the
// plugin. The lease counts from the leader's last word as the daemon's view says it, never from the server's own start, and
// with no such word (the daemon itself started since) nothing the lease stops loads before the leader is heard.
describe('the machine starts again while the leader is away', () => {
  const SECOND = 1_000

  it('its server, after the leader took the plugin: it never runs it again, then or after the heal', async () => {
    const m = await machines({ specDelayMs: 45 * SECOND })
    for (let i = 0; i < 4; i++) await m.step()
    m.cut()
    for (let i = 0; i < 50; i++) await m.step() // 250 s: the leader took it
    expect(m.leaderRuns.has('p')).toBe(true)
    await m.restart('server')
    for (let i = 0; i < 120; i++) await m.step(SECOND)
    expect(m.running.has('p')).toBe(false)
    m.rejoin()
    for (let i = 0; i < 90; i++) await m.step(SECOND)
    expect(m.running.has('p')).toBe(false)
    expect(m.leaderRuns.has('p')).toBe(true)
    expect(m.overlaps).toEqual([])
  })

  // Review round 1, finding 1: the server starts again after the heal, before the leader's new spec arrives. Its daemon
  // has heard the leader just now, so the lease is in at its first look; only the ask may start what the old spec names.
  for (const delay of [20, 60]) {
    it(`its server, right after the heal, the new spec ${delay} s late: it asks before it loads anything, and the leader keeps it`, async () => {
      const m = await machines({ specDelayMs: delay * SECOND })
      for (let i = 0; i < 4; i++) await m.step()
      expect(m.machineRuns()).toBe(true)
      m.cut()
      for (let i = 0; i < 60 && !m.leaderRuns.has('p'); i++) await m.step()
      expect(m.leaderRuns.has('p')).toBe(true)
      expect(m.machineRuns()).toBe(false)
      m.rejoin()
      await m.restart('server')
      for (let i = 0; i < 30; i++) await m.step()
      expect(m.overlaps).toEqual([])
      expect(m.running.has('p')).toBe(false)
      expect(m.leaderRuns.has('p')).toBe(true)
    })
  }

  it('its server restarts while the plugin runs there and nothing was cut: the leader\'s yes starts it again at once', async () => {
    const m = await machines()
    for (let i = 0; i < 4; i++) await m.step()
    expect(m.machineRuns()).toBe(true)
    await m.restart('server')
    let startedAfter = -1
    for (let i = 0; i < 30 && startedAfter < 0; i++) { await m.step(SECOND); if (m.running.has('p')) startedAfter = (i + 1) * SECOND }
    expect(startedAfter).toBeGreaterThan(0)
    expect(startedAfter).toBeLessThanOrEqual(2 * SECOND)
    expect(m.leaderRuns.has('p')).toBe(false)
    expect(m.overlaps).toEqual([])
  })

  it('the whole machine, before the leader took it: nothing starts until the leader is heard, then its yes starts it there', async () => {
    const m = await machines({ specDelayMs: 45 * SECOND })
    for (let i = 0; i < 4; i++) await m.step()
    m.cut()
    for (let i = 0; i < 15; i++) await m.step() // 75 s: stopped by its lease, the leader still waits
    await m.restart('machine')
    for (let i = 0; i < 20; i++) await m.step(SECOND)
    expect(m.running.has('p')).toBe(false)
    m.rejoin()
    for (let i = 0; i < 10; i++) await m.step(SECOND)
    expect(m.running.has('p')).toBe(true)
    expect(m.leaderRuns.has('p')).toBe(false)
    expect(m.overlaps).toEqual([])
  })
})
