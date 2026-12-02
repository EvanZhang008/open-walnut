/**
 * The lease of an installed plugin on a machine (src/replica/plugin-backends.ts, the rule in
 * plugin-backend-names.ts): a plugin the person installed stops on this machine by itself once the
 * link to the leader has been down for INSTALLED_PLUGIN_LEASE_MS (own monotonic clock, the larger of
 * monotonic and wall delta), because the leader runs it elsewhere after that. A built-in keeps running
 * (its sends are counted through the leader). A machine that comes back starts a plugin again only
 * from a spec taken after the link was back, never from the one it held before. Fake plugins only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startHostPluginBackends, type PluginLoadRequest } from '../../src/replica/plugin-backends.js'
import { createLeaderLease } from '../../src/replica/leader-lease.js'
import { BACKEND_STEP_MS, INSTALLED_PLUGIN_LEASE_MS, PLACEMENT_ASK_EVERY_MS, RELINK_SETTLE_MS } from '../../src/lib/plugin-backend-names.js'
import { stopConfirmed } from '../../src/core/plugins/backend-handover.js'

let root = ''
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-backends-lease-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

function machine(o: { code?: string[]; unload?: (run: () => void) => Promise<void>; ask?: (pluginId: string) => Promise<boolean | null> } = {}) {
  const t = { mono: 1_000, wall: 1_700_000_000_000 }
  const s = { linked: true, views: 0, own: ['calendar', 'acme-relay'] as unknown, active: [] as string[], loads: [] as PluginLoadRequest[] }
  const heldCode = new Set(o.code ?? ['acme-relay'])
  const r = startHostPluginBackends({
    walnutId: 'wmac01',
    named: () => undefined,
    ownNamed: () => s.own,
    settings: () => undefined,
    credentialKeys: () => [],
    load: async (req) => { s.loads.push(req); s.active = [...req.only] },
    unload: async () => { if (o.unload) return o.unload(() => { s.active = [] }); s.active = [] },
    records: () => s.active.map((id) => ({ id, state: 'active' })),
    seed: () => {},
    wroteSecret: async () => false,
    findHome: async () => { throw new Error('no home is read') },
    builtin: async (id) => id !== 'acme-relay',
    ownCodeDir: async (id) => (heldCode.has(id) ? path.join(root, id) : null),
    ownHome: () => root,
    log: () => {},
    tickMs: 3_600_000,
    linked: () => s.linked,
    viewSeq: () => s.views,
    ...(o.ask ? { askPlaced: o.ask } : {}),
    clock: () => t.mono,
    wall: () => t.wall,
  })
  return { r, s, t, pass: (ms: number) => { t.mono += ms; t.wall += ms } }
}

describe('an installed plugin on a machine the leader cannot reach', () => {
  it('runs through the lease, stops by itself after it, and a built-in plugin keeps running', async () => {
    const m = machine()
    await m.r.look()
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
    m.s.linked = false
    m.pass(INSTALLED_PLUGIN_LEASE_MS - 1_000)
    await m.r.look()
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
    m.pass(2_000)
    await m.r.look()
    // The installed one stopped; the built-in did not. The applied list still names it while the spec does (a yes may
    // start it again), so the leader counts no stop from it.
    expect(m.s.active).toEqual(['calendar'])
    expect(m.r.applied()).toEqual(['acme-relay', 'calendar'])
    expect(m.r.runs('acme-relay')).toBe(false)
    // Still down: a later look does not start it again.
    m.pass(600_000)
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
  })

  it('a wall clock that jumped forward counts too (the larger of the two clocks)', async () => {
    const m = machine()
    await m.r.look()
    m.s.linked = false
    m.t.wall += INSTALLED_PLUGIN_LEASE_MS + 5_000
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
  })

  it('a short break in the link does not stop it', async () => {
    const m = machine()
    await m.r.look()
    m.s.linked = false
    m.pass(30_000)
    await m.r.look()
    m.s.linked = true
    await m.r.look()
    m.pass(INSTALLED_PLUGIN_LEASE_MS - 1_000)
    m.s.linked = false
    await m.r.look()
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
  })

  it('a leader that cannot be asked, back after the lease: the spec held from before does not start it, a spec taken after the link was back does', async () => {
    const m = machine()
    await m.r.look()
    m.s.linked = false
    m.pass(INSTALLED_PLUGIN_LEASE_MS + 1_000)
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
    // The link is back but no view of the leader's state was taken yet: the old spec still names it.
    m.s.linked = true
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
    // The leader took the plugin meanwhile: its current spec no longer names it, and it stays stopped.
    m.s.own = ['calendar']
    m.s.views += 1
    await m.r.look()
    m.pass(RELINK_SETTLE_MS)
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
    // The leader's spec names it again (picked here once more): it starts.
    m.s.own = ['calendar', 'acme-relay']
    m.s.views += 1
    await m.r.look()
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
  })

  it('a leader that cannot be asked, back before it took it: the first spec taken after the link was back still names it, so it starts again', async () => {
    const m = machine()
    await m.r.look()
    m.s.linked = false
    m.pass(INSTALLED_PLUGIN_LEASE_MS + 1_000)
    await m.r.look()
    m.s.linked = true
    m.s.views += 1
    await m.r.look()
    // The first view after the leader is heard again is not trusted at once (the leader's spec may still be on its way).
    expect(m.s.active).toEqual(['calendar'])
    m.pass(RELINK_SETTLE_MS)
    await m.r.look()
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
  })
})

// The leader's word after the link came back (the placement ask): the spec the daemon kept from before the cut may name a
// plugin the leader runs itself since, so only a yes asked now starts it again, never a timer.
describe('a plugin the lease stopped, and the placement ask once the leader is heard again', () => {
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  const outOfReach = async (m: ReturnType<typeof machine>) => {
    await m.r.look()
    m.s.linked = false
    m.pass(INSTALLED_PLUGIN_LEASE_MS + 1_000)
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
  }

  it('the leader says no: it stays stopped through every view and any time; once a later ask says yes it starts', async () => {
    let yes = false
    const asked: string[] = []
    const m = machine({ ask: async (id) => { asked.push(id); return yes } })
    await outOfReach(m)
    m.s.linked = true
    for (let i = 0; i < 6; i++) { m.s.views += 1; m.pass(10_000); await m.r.look(); await flush() }
    expect(m.s.active).toEqual(['calendar'])
    // Only the one the lease stopped is asked about, and again only every PLACEMENT_ASK_EVERY_MS.
    expect(new Set(asked)).toEqual(new Set(['acme-relay']))
    expect(asked.length).toBeLessThanOrEqual(Math.ceil(60_000 / PLACEMENT_ASK_EVERY_MS) + 1)
    yes = true
    m.pass(PLACEMENT_ASK_EVERY_MS)
    await m.r.look()
    await flush()
    await m.r.look()
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
  })

  it('back before the leader took it: its yes starts it at the first look, not after a settle time', async () => {
    const m = machine({ ask: async () => true })
    await outOfReach(m)
    m.s.linked = true
    await m.r.look()
    await flush()
    await m.r.look()
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
  })

  it('no answer: it stays stopped, and is asked again PLACEMENT_ASK_EVERY_MS later', async () => {
    let calls = 0
    let failing = -1
    const m = machine({ ask: async () => { calls += 1; if (calls === failing) throw new Error('the leader is away'); return true } })
    await outOfReach(m)
    // The first ask after the heal gets no answer (the one at this process's start said yes).
    const base = calls
    failing = base + 1
    m.s.linked = true
    await m.r.look()
    await flush()
    m.pass(PLACEMENT_ASK_EVERY_MS - 1_000)
    await m.r.look()
    await flush()
    expect(calls - base).toBe(1)
    expect(m.s.active).toEqual(['calendar'])
    m.pass(1_000)
    await m.r.look()
    await flush()
    await m.r.look()
    expect(calls - base).toBe(2)
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
  })

  it('a yes that comes back after the lease ran out again is not the leader\'s word now: it stays stopped', async () => {
    let answer: (v: boolean) => void = () => {}
    const m = machine({ ask: () => new Promise<boolean>((r) => { answer = r }) })
    await outOfReach(m)
    m.s.linked = true
    await m.r.look()
    m.s.linked = false
    m.pass(INSTALLED_PLUGIN_LEASE_MS + 1_000)
    await m.r.look()
    answer(true)
    await flush()
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
  })

  // Review round 1, finding 4: a yes still on its way while the person moves the plugin away. The leader confirms a stop by
  // a report whose applied list no longer names the plugin; one the lease holds is still named here, and may start on that yes.
  it('one the lease holds stays in the applied list while the spec names it: the leader confirms its stop only once this machine read the spec that dropped it', async () => {
    const answers: Array<(v: boolean) => void> = []
    const m = machine({ ask: (id) => (answers.length === 0 && id ? (answers.push(() => {}), Promise.resolve(true)) : new Promise<boolean>((r) => { answers.push(r) })) })
    await m.r.look()
    await flush()
    await m.r.look()
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
    m.s.linked = false
    m.pass(INSTALLED_PLUGIN_LEASE_MS + 1_000)
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
    const confirmed = () => stopConfirmed({ phase: 'running', program: 'replica', lastReportAt: 2, server: { pluginBackends: m.r.report() ?? {}, pluginBackendsApplied: m.r.applied() ?? [] } } as Parameters<typeof stopConfirmed>[0], 'acme-relay', 1, () => true)
    // Held, and still named: it may start again on the leader's yes, so it is not a stop the leader can count on.
    expect(m.r.applied()).toEqual(['acme-relay', 'calendar'])
    expect(confirmed()).toBe(false)
    // Heard again: the ask goes, and its yes is on its way.
    m.s.linked = true
    await m.r.look()
    await flush()
    expect(answers.length).toBe(2)
    // The person moves it away: the spec that drops it reaches this machine, and only then is the stop confirmed.
    m.s.own = ['calendar']
    m.s.views += 1
    expect(confirmed()).toBe(false)
    await m.r.look()
    expect(m.r.applied()).toEqual(['calendar'])
    expect(confirmed()).toBe(true)
    // The late yes starts nothing the spec no longer names.
    answers[1]!(true)
    await flush()
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
  })

  it('a leader that has no such ask (an older build): said twice, then this relink waits RELINK_SETTLE_MS for its spec, as before', async () => {
    const m = machine({ ask: async () => null })
    await outOfReach(m)
    m.s.linked = true
    m.s.views += 1
    await m.r.look()
    await flush()
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
    // One such answer may come from a leader that is still starting: asked again before any settle.
    m.pass(PLACEMENT_ASK_EVERY_MS)
    await m.r.look()
    await flush()
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
    m.pass(RELINK_SETTLE_MS)
    await m.r.look()
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
  })
})

// A server that starts while the leader is away (its daemon kept the spec): the lease counts from the leader's last word as
// the daemon's view says it, never from this server's own start; with no such word, nothing the lease stops loads.
describe('a server that starts while the leader is away', () => {
  /** A server started now with the real lease of a daemon view that says the leader was last heard `heardAgoMs` ago. */
  async function boot(o: { heardAgoMs: number; connected?: boolean; heardSinceBoot?: boolean; ask?: (id: string) => Promise<boolean | null> }) {
    const t = { now: 1_700_000_000_000 }
    const said = { heardAt: t.now - o.heardAgoMs, connected: o.connected ?? false, heardSinceBoot: o.heardSinceBoot ?? true }
    const link = {
      view: () => ({ at: t.now, view: { holder: 'primary', backup: false, primaryConnected: said.connected, primaryHeardAgoMs: said.connected ? 0 : t.now - said.heardAt, heardSinceBoot: said.heardSinceBoot, takeoverMs: 60_000, quietMs: 30_000, settings: {}, walnutId: 'w', home: '/h', epoch: 1, bridge: { connected: false, companion: null } } }),
      on: () => () => {},
    } as unknown as Parameters<typeof createLeaderLease>[0]
    const lease = createLeaderLease(link, () => t.now)
    const active: string[] = []
    const r = startHostPluginBackends({
      walnutId: 'wmac01', named: () => undefined, ownNamed: () => ['calendar', 'acme-relay'], settings: () => undefined, credentialKeys: () => [],
      load: async (req) => { active.splice(0, active.length, ...req.only) }, unload: async () => { active.splice(0) },
      records: () => active.map((id) => ({ id, state: 'active' })), seed: () => {}, wroteSecret: async () => false,
      findHome: async () => { throw new Error('no home is read') }, builtin: async (id) => id !== 'acme-relay', ownCodeDir: async (id) => path.join(root, id), ownHome: () => root,
      log: () => {}, tickMs: 3_600_000, linked: lease.heard, heardAt: lease.heardAt, viewSeq: lease.viewSeq, ...(o.ask ? { askPlaced: o.ask } : {}),
      clock: () => t.now, wall: () => t.now,
    })
    await r.look()
    return { r, t, said, active: () => [...active].sort() }
  }

  it('the leader silent for 200 s (it ran the plugin itself long since): nothing the lease stops loads; a built-in does', async () => {
    const m = await boot({ heardAgoMs: 200_000 })
    expect(m.active()).toEqual(['calendar'])
    for (let i = 0; i < 20; i++) { m.t.now += 5_000; await m.r.look() }
    expect(m.active()).toEqual(['calendar'])
  })

  it('the leader silent for 30 s: it runs until the lease of the leader\'s word, not of this server\'s start', async () => {
    const m = await boot({ heardAgoMs: 30_000 })
    expect(m.active()).toEqual(['acme-relay', 'calendar'])
    m.t.now += INSTALLED_PLUGIN_LEASE_MS - 30_000 + 1_000
    await m.r.look()
    expect(m.active()).toEqual(['calendar'])
  })

  it('a machine restart (its daemon has not heard the leader since it started): nothing the lease stops loads until the leader is heard, then its yes starts it', async () => {
    const m = await boot({ heardAgoMs: 5_000, heardSinceBoot: false, ask: async () => true })
    expect(m.active()).toEqual(['calendar'])
    m.t.now += 30_000
    await m.r.look()
    expect(m.active()).toEqual(['calendar'])
    m.said.connected = true
    m.said.heardSinceBoot = true
    await m.r.look()
    for (let i = 0; i < 5; i++) await Promise.resolve()
    await m.r.look()
    expect(m.active()).toEqual(['acme-relay', 'calendar'])
  })

  it('the leader heard at the start: everything loads at once', async () => {
    const m = await boot({ heardAgoMs: 0, connected: true })
    expect(m.active()).toEqual(['acme-relay', 'calendar'])
  })
})

describe('what the report says of code that is not on this machine', () => {
  it('a plugin whose code is not here is reported blocked, with the reason', async () => {
    const m = machine({ code: [] })
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
    expect(m.r.report()['acme-relay']).toMatchObject({ state: 'not-loaded', blocked: true, own: true })
    expect(m.r.report()['calendar']).toMatchObject({ state: 'live' })
    expect(m.r.report()['calendar']).not.toHaveProperty('blocked')
  })
})

describe('an unload that fails or hangs', () => {
  it('a failed unload is not reported as a stop: the applied list keeps naming it, and the next look tries again', async () => {
    let fail = true
    const m = machine({ unload: async (run) => { if (fail) throw new Error('the plugin would not stop'); run() } })
    await m.r.look()
    expect(m.r.applied()).toEqual(['acme-relay', 'calendar'])
    m.s.linked = false
    m.pass(INSTALLED_PLUGIN_LEASE_MS + 1_000)
    await m.r.look()
    // The lease says stop, the unload failed: it may still run, so the leader must not be told it stopped.
    expect(m.s.active.sort()).toEqual(['acme-relay', 'calendar'])
    expect(m.r.applied()).toEqual(['acme-relay', 'calendar'])
    fail = false
    await m.r.look()
    expect(m.s.active).toEqual(['calendar'])
    // Stopped now, and still named by the spec (held by the lease): listed until a spec drops it.
    expect(m.r.applied()).toEqual(['acme-relay', 'calendar'])
    m.s.own = ['calendar']
    await m.r.look()
    expect(m.r.applied()).toEqual(['calendar'])
  })

  it('an unload that never answers is given up after BACKEND_STEP_MS, so the lease check is never held by it', async () => {
    vi.useFakeTimers()
    try {
      const m = machine({ unload: () => new Promise<void>(() => {}) })
      await m.r.look()
      m.s.linked = false
      m.pass(INSTALLED_PLUGIN_LEASE_MS + 1_000)
      const look = m.r.look()
      await vi.advanceTimersByTimeAsync(BACKEND_STEP_MS + 1_000)
      await look
      expect(m.r.applied()).toEqual(['acme-relay', 'calendar'])
    } finally { vi.useRealTimers() }
  })
})

// Review round 3, N7: a load that outlives BACKEND_STEP_MS is reported blocked, but it keeps going. When it
// finishes after that, nothing may be left running that this machine's report says it does not run.
describe('a load that finishes after it was given up', () => {
  function slowLoad() {
    const s = { active: [] as string[], finishLoad: null as null | (() => void), loads: 0 }
    const r = startHostPluginBackends({
      walnutId: 'wmac01',
      named: () => undefined,
      ownNamed: () => ['acme-relay'],
      settings: () => undefined,
      credentialKeys: () => [],
      load: (req) => new Promise<void>((resolve) => { s.loads += 1; const first = s.loads === 1; const done = () => { s.active = [...req.only]; resolve() }; if (first) s.finishLoad = done; else done() }),
      unload: async () => { s.active = [] },
      records: () => s.active.map((id) => ({ id, state: 'active' })),
      seed: () => {},
      wroteSecret: async () => false,
      findHome: async () => { throw new Error('no home is read') },
      builtin: async () => false,
      ownCodeDir: async (id) => path.join(root, id),
      ownHome: () => root,
      log: () => {},
      tickMs: 3_600_000,
    })
    return { r, s }
  }

  it('is unloaded at once when it finishes late, and what the machine says it runs is what runs', async () => {
    vi.useFakeTimers()
    try {
      const m = slowLoad()
      const look = m.r.look()
      await vi.advanceTimersByTimeAsync(BACKEND_STEP_MS + 1_000)
      await look
      // Given up: reported blocked, and not running.
      expect(m.r.report()['acme-relay']).toMatchObject({ state: 'not-loaded', blocked: true })
      expect(m.s.active).toEqual([])
      // The load finishes now: it would leave the plugin running with nothing tracking it.
      m.s.finishLoad!()
      await vi.advanceTimersByTimeAsync(1_000)
      await m.r.look()
      // Whatever runs is what the report says: never a plugin running that is reported not loaded.
      for (const [id, rep] of Object.entries(m.r.report() ?? {})) expect(m.s.active.includes(id)).toBe(rep.state === 'live')
    } finally { vi.useRealTimers() }
  })

  it('is unloaded at that very moment, not at the next look: the leader and this machine never both run it (review round 4, S4)', async () => {
    vi.useFakeTimers()
    try {
      const m = slowLoad()
      const seen: string[][] = []
      const look = m.r.look()
      await vi.advanceTimersByTimeAsync(BACKEND_STEP_MS + 1_000)
      await look
      m.s.finishLoad!()
      // No look is asked for: only the late load's own end. Whatever happens next, it is already stopped.
      for (let i = 0; i < 5; i += 1) { await Promise.resolve(); seen.push([...m.s.active]) }
      await vi.advanceTimersByTimeAsync(0)
      seen.push([...m.s.active])
      expect(seen.at(-1)).toEqual([])
      // Only the microtasks of the unload itself separate the load's end from it (a handful of turns, no timer).
      expect(seen.findIndex((a) => a.length === 0)).toBeLessThanOrEqual(3)
      // The next look loads what is wanted again, and the report says what runs.
      await m.r.look()
      expect(m.s.loads).toBe(2)
      for (const [id, rep] of Object.entries(m.r.report() ?? {})) expect(m.s.active.includes(id)).toBe(rep.state === 'live')
    } finally { vi.useRealTimers() }
  })

  it('stopping the module after a late finish leaves nothing running', async () => {
    vi.useFakeTimers()
    try {
      const m = slowLoad()
      const look = m.r.look()
      await vi.advanceTimersByTimeAsync(BACKEND_STEP_MS + 1_000)
      await look
      m.s.finishLoad!()
      await m.r.stop()
      expect(m.s.active).toEqual([])
    } finally { vi.useRealTimers() }
  })
})
