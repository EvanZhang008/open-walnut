/**
 * The lease of an installed plugin when the path between its machine and the leader fails one way only,
 * both real sides on one fake clock (backend-lease-machines.ts). The machine's lease counts from the last
 * frame it heard from the leader; the leader's silence clock counts from its first look with no standing
 * report. When only the answers are lost, the machine keeps hearing the leader until the leader's link
 * closes, so the leader's clock may not start before the last moment it wrote to that link
 * (backend-handover-gate.ts, its link floor). Worst cases on both sides: the leader looks every second
 * (it acts the moment its clock allows), the machine only at its lease tick, and its unload takes all but a
 * second of BACKEND_STEP_MS. Fake plugins, fake machines.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createLeaderBackendRunner } from '../../../src/core/plugins/backend-runner.js'
import { _forgetBackendRecordForTesting } from '../../../src/core/plugins/backend-record.js'
import type { BackendHostView } from '../../../src/core/plugins/backend-placement.js'
import { BACKEND_STEP_MS, INSTALLED_PLUGIN_LEASE_MS, INSTALLED_PLUGIN_LEASE_SLACK_MS, LEADER_LINK_CLOSE_MS, LEASE_CHECK_TICK_MS, LEASE_MARGIN_MS } from '../../../src/lib/plugin-backend-names.js'
import { LEASE_WORDS } from '../../../src/core/plugins/backend-handover.js'
import { LEADER_CLOSES_MS, machines, type MachinesOptions } from './backend-lease-machines.js'

const SECOND = 1_000
const WORST: MachinesOptions = { leaderEveryMs: SECOND, machineEveryMs: LEASE_CHECK_TICK_MS, unloadMs: BACKEND_STEP_MS - SECOND }

/** Runs a cut through, a second at a time: when the machine stopped and when the leader started, from the cut. */
async function through(m: Awaited<ReturnType<typeof machines>>, cut: () => void, seconds = 320) {
  for (let i = 0; i < 12; i++) await m.step(SECOND)
  expect(m.machineRuns()).toBe(true)
  expect(m.leaderRuns.has('p')).toBe(false)
  const at = m.t.now
  cut()
  let stopped = -1
  let started = -1
  for (let i = 0; i < seconds; i++) {
    await m.step(SECOND)
    if (!m.machineRuns() && stopped < 0) stopped = m.t.now - at
    if (m.leaderRuns.has('p') && started < 0) started = m.t.now - at
  }
  return { stopped, started }
}

describe('only the answers are lost: the machine still hears the leader until the leader closes its link', () => {
  for (const pollFails of [10, 25, 40]) {
    for (const lastFrame of [30, 45, 58]) {
      it(`the poll fails at +${pollFails} s, the last frame reaches it at +${lastFrame} s: it stops first, then the leader starts it, a margin apart`, async () => {
        const m = await machines(WORST)
        const { stopped, started } = await through(m, () => m.cutOneWay('answers', { pollFails: pollFails * SECOND, lastFrame: lastFrame * SECOND, close: (lastFrame + 2) * SECOND }))
        expect(stopped).toBeGreaterThan(0)
        expect(started).toBeGreaterThan(0)
        expect(m.overlaps).toEqual([])
        expect(started - stopped).toBeGreaterThanOrEqual(LEASE_MARGIN_MS)
      })
    }
  }

  it('the check can see the fault: with the leader told nothing of its link, the worst alignment runs it on both machines', async () => {
    const m = await machines({ ...WORST, noLinkState: true })
    await through(m, () => m.cutOneWay('answers', { pollFails: 10 * SECOND, lastFrame: 58 * SECOND, close: 60 * SECOND }))
    expect(m.overlaps.length).toBeGreaterThan(0)
  })

  // A loss in the network itself, not in a hop that forwards one way: the leader's TCP gets no acknowledgement back, so
  // after one retransmission timeout it resends only its oldest segment and nothing new reaches the machine. Here a poll in
  // flight at the cut times out at +10 s, and the next ping (+15 s) is the last frame that arrives.
  it('a loss in the network: the frames stop about one retransmission after the leader next writes, and the margin holds', async () => {
    const tcp = { pollFails: 10 * SECOND, lastFrame: 16 * SECOND, close: 50 * SECOND }
    const before = await machines({ ...WORST, noLinkState: true })
    const old = await through(before, () => before.cutOneWay('answers', tcp))
    // The rule before the floor did not overlap here either: the clock started at the failed poll, before the last frame.
    expect(before.overlaps).toEqual([])
    expect(old.started - old.stopped).toBeGreaterThan(0)
    const m = await machines(WORST)
    const now = await through(m, () => m.cutOneWay('answers', tcp))
    expect(m.overlaps).toEqual([])
    // With the floor its clock starts once the link closed: the margin grows by about the time the link took to close.
    expect(now.started - now.stopped).toBeGreaterThanOrEqual(LEASE_MARGIN_MS)
  })
})

describe('nothing is cut: an install on the machine outlasts the lease', () => {
  // The leader installs its new build there (host-server/manager.ts, phase `installing`): no poll runs and no spec goes out
  // until that reconcile ends, while the old server there runs the plugin and hears the leader, so its lease never runs out.
  async function install(o: MachinesOptions) {
    const m = await machines(o)
    for (let i = 0; i < 12; i++) await m.step(SECOND)
    expect(m.machineRuns()).toBe(true)
    m.install()
    let tookIt = false
    for (let i = 0; i < 300; i++) { await m.step(SECOND); tookIt ||= m.leaderRuns.has('p') }
    const during = m.overlaps.length
    await m.installDone()
    for (let i = 0; i < 30; i++) await m.step(SECOND)
    return { m, tookIt, during }
  }

  it('the leader never takes it over while its link is up: it runs there before, during and after the install', async () => {
    const { m, tookIt } = await install(WORST)
    expect(tookIt).toBe(false)
    expect(m.overlaps).toEqual([])
    expect(m.machineRuns()).toBe(true)
    expect(m.leaderRuns.has('p')).toBe(false)
  })

  it('the check can see the fault: with the leader told nothing of its link, both run it from the lease to the install\'s end', async () => {
    const { tookIt, during } = await install({ ...WORST, noLinkState: true })
    expect(tookIt).toBe(true)
    expect(during).toBeGreaterThan(150)
  })
})

describe('only the requests are lost: the machine hears nothing, the leader still hears the machine until its daemon drops the link', () => {
  it('it stops within the lease of the cut; the leader starts it only after its link closed and the lease and margin passed', async () => {
    const m = await machines(WORST)
    // The daemon drops a socket it heard nothing on for eight beats of 15 s (daemon-standalone.ts CLIENT_KEEPALIVE_MISSED).
    const close = 125 * SECOND
    const { stopped, started } = await through(m, () => m.cutOneWay('requests', { pollFails: 10 * SECOND, close }))
    expect(m.overlaps).toEqual([])
    expect(stopped).toBeLessThanOrEqual(INSTALLED_PLUGIN_LEASE_MS + LEASE_CHECK_TICK_MS + BACKEND_STEP_MS)
    expect(started).toBeGreaterThanOrEqual(close + INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS)
  })
})

describe('a poll that is answered: the server there is down, the link up', () => {
  it('the leader runs it after the lease and margin, as before (a server that is not running runs nothing)', async () => {
    const m = await machines({ leaderEveryMs: SECOND })
    const { started } = await through(m, () => m.serverDown(), 200)
    expect(m.overlaps).toEqual([])
    expect(started).toBeGreaterThanOrEqual(INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS)
    expect(started).toBeLessThanOrEqual(INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS + 2 * SECOND)
  })
})

describe('the words and the constants say what the links do', () => {
  it('the leader closes a link it hears nothing on within LEADER_LINK_CLOSE_MS, and the daemon drops one after eight silent beats', () => {
    const conn = fs.readFileSync(new URL('../../../src/providers/daemon-connection.ts', import.meta.url), 'utf8')
    const beat = Number(/private static PING_INTERVAL_MS = ([\d_]+)/.exec(conn)?.[1]?.replace(/_/g, ''))
    const misses = Number(/this\._missedPongs >= (\d+)\)/.exec(conn)?.[1])
    // Closed at the tick after the last missed pong: three misses, at most one tick before the first.
    expect((misses + 1) * beat).toBe(LEADER_LINK_CLOSE_MS)
    expect(LEADER_CLOSES_MS).toBeLessThanOrEqual(LEADER_LINK_CLOSE_MS)
    const daemon = fs.readFileSync(new URL('../../../src/providers/daemon-standalone.ts', import.meta.url), 'utf8')
    expect(/const CLIENT_KEEPALIVE_MISSED = 8\b/.test(daemon)).toBe(true)
    // Busy sending on the path holds the misses until 45 s after it last heard anything (busySending, 'ping').
    expect(Number(/static CROSS_LINK_BUSY_MAX_MS = ([\d_]+)/.exec(conn)?.[1]?.replace(/_/g, ''))).toBe(45_000)
    expect(/if \(kind === 'ping' && !heardLately\) return false/.test(conn)).toBe(true)
  })

  it('the person reads the wait from its link closing, the lease and the margin: about, since a busy path closes it later', () => {
    const wait = INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS
    expect(LEASE_WORDS).toBe(`${Math.ceil((LEADER_LINK_CLOSE_MS + wait) / 60_000)} minutes`)
    expect(LEASE_WORDS).toBe('3 minutes')
    // The busy close (45 s held, then three misses at 15 s ticks: 90 s) still rounds to the same words.
    expect(`${Math.round((45_000 + LEADER_LINK_CLOSE_MS - 15_000 + wait) / 60_000)} minutes`).toBe(LEASE_WORDS)
    // No sentence promises the wait as a bound.
    for (const file of ['backend-handover.ts', 'backend-handover-gate.ts', 'runs-on-view.ts']) {
      expect(fs.readFileSync(new URL(`../../../src/core/plugins/${file}`, import.meta.url), 'utf8')).not.toMatch(/at most \$\{LEASE_WORDS\}/)
    }
  })
})

// Unit: what the leader's view of the machine says decides whether its silence counts while the link is up. Only an
// answer that the server there does not run (or runs without reporting) lets it count; anything else may mean that
// machine still hears this leader and runs the plugin.
describe('the leader\'s silence clock while its link to the machine is up, by its view', () => {
  const homes: string[] = []
  afterAll(() => { for (const h of homes) fs.rmSync(h, { recursive: true, force: true }) })
  const LEASE = INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS

  /** When the leader starts the plugin after its machine's report went (ms), looking every second for `ms`; -1: never. */
  async function takesOverAt(view: BackendHostView, o: { downAt?: number; ms?: number } = {}): Promise<number> {
    _forgetBackendRecordForTesting()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-floor-'))
    homes.push(home)
    const t = { now: 1_700_000_000_000 }
    const start = t.now
    const runs = new Set<string>()
    const runner = createLeaderBackendRunner({
      home, placed: async () => new Map([['p', 'h']]), view: () => ({ ...view, lastReportAt: start - 100_000 }), now: () => t.now, strict: () => true, log: () => {},
      settle: async (id) => { runs[runner.elsewhere(id) ? 'delete' : 'add'](id) },
      linkOf: () => (o.downAt !== undefined && t.now - start >= o.downAt ? { open: false, downSince: start + o.downAt } : { open: true }),
    })
    for (let ms = 0; ms <= (o.ms ?? 400_000); ms += SECOND) {
      t.now = start + ms
      await runner.look()
      if (runs.has('p')) return ms
    }
    return -1
  }

  it('a poll with no answer: never while the link is up; the lease and margin after the link went down', async () => {
    expect(await takesOverAt({ phase: 'error', program: 'replica', server: null })).toBe(-1)
    expect(await takesOverAt({ phase: 'error', program: 'replica', server: null }, { downAt: 200_000 })).toBe(200_000 + LEASE)
  })

  it('a look at the host still going on (its setup, an install): never while the link is up', async () => {
    expect(await takesOverAt({ phase: 'installing', program: 'replica', server: null })).toBe(-1)
    expect(await takesOverAt({ phase: 'checking', program: 'replica', server: null })).toBe(-1)
  })

  it('a setup that failed after a reconnect, the daemon answer kept from the old link saying it ran: never while the link is up', async () => {
    expect(await takesOverAt({ phase: 'error', program: 'replica', server: null, daemon: { state: 'running' } })).toBe(-1)
  })

  it('its daemon answers that the server is down, or runs and has not reported: the lease and margin, as before', async () => {
    expect(await takesOverAt({ phase: 'error', program: 'replica', server: null, daemon: { state: 'retrying' } })).toBe(LEASE)
    expect(await takesOverAt({ phase: 'error', program: 'replica', server: null, daemon: { state: 'off' } })).toBe(LEASE)
    expect(await takesOverAt({ phase: 'starting', program: 'replica', server: null, daemon: { state: 'running' } })).toBe(LEASE)
  })
})
