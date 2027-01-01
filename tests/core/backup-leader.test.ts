/**
 * The cloud companion's decision loop (src/core/leader/backup-leader.ts) against
 * hosts that hold the truth. Each fake host is the REAL leader book
 * (src/providers/leader-core.ts) behind the two bridge commands the companion
 * sends, `leader.witness` and `leader.claim`, answered in the daemon's shape.
 * One clock drives the companion and every host; "the primary is heard" is a
 * call the test makes on the host, the way a frame on its socket does.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createLeaderBook } from '../../src/providers/leader-core.js'
import { createBackupLeader } from '../../src/core/leader/backup-leader.js'
import { createBackupGateway } from '../../src/core/leader/backup-gateway.js'

const HOME = '/fixture/walnut-home'
const WALNUT = 'wprimary0001'
const T = 60_000

let dirs: string[] = []
afterEach(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); dirs = [] })
function tmp(): string { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-leader-')); dirs.push(d); return d }

function cluster(hostNames: string[], opts: {
  backup?: boolean; stateFile?: string | null
  /** Whether this box says in its claim that it takes the waits in flight to the Mac. */
  takesWaits?: (host: string) => Promise<boolean>
  /** Whether this box says in its claim that it is that machine's own Walnut server. */
  ownServerOf?: (host: string) => Promise<boolean>
  /** Whether it says to every host that the calls there wait no longer than on its own machine. */
  boundsWaits?: () => Promise<boolean>
  /** The live session limit of this box's own machine. */
  liveLimitOf?: () => Promise<number | null>
  engineDirectOf?: (host: string) => Promise<boolean>
  engineModesOf?: (host: string) => Promise<Record<string, string>>
  /** Held between a host granting a claim and its answer being read here. */
  claimAnswer?: () => Promise<void>
} = {}) {
  const clock = { now: 5_000_000 }
  const hosts = new Map<string, { book: ReturnType<typeof createLeaderBook>; primaryOpen: boolean; reachable: boolean; failing?: boolean }>()
  const sent: Array<{ host: string; cmd: string; params: Record<string, unknown> }> = []
  function addHost(name: string) {
    const book = createLeaderBook({
      fs, path, dir: tmp(), now: () => clock.now,
      keyOf: (h) => createHash('sha1').update(h).digest('hex').slice(0, 12),
      log: () => {}, takeoverMs: T, bootAt: clock.now,
    })
    book.configure({ home: HOME, walnutId: WALNUT, backup: opts.backup ?? true })
    hosts.set(name, { book, primaryOpen: true, reachable: true })
  }
  for (const h of hostNames) addHost(h)
  const leader = createBackupLeader({
    now: () => clock.now,
    takeoverMs: T,
    hosts: () => ['__local__', ...[...hosts].filter(([, h]) => h.reachable).map(([n]) => n)],
    stateFile: opts.stateFile === undefined ? null : opts.stateFile,
    ...(opts.takesWaits ? { takesWaits: opts.takesWaits } : {}),
    ...(opts.ownServerOf ? { ownServerOf: opts.ownServerOf } : {}),
    ...(opts.boundsWaits ? { boundsWaits: opts.boundsWaits } : {}),
    ...(opts.liveLimitOf ? { liveLimitOf: opts.liveLimitOf } : {}),
    ...(opts.engineDirectOf ? { engineDirectOf: opts.engineDirectOf } : {}),
    ...(opts.engineModesOf ? { engineModesOf: opts.engineModesOf } : {}),
    request: async (host, cmd, params) => {
      sent.push({ host, cmd, params })
      const h = hosts.get(host)
      if (!h || !h.reachable) throw new Error(`bridge to ${host} is down`)
      // Linked, but its calls fail (a half-dead link that still lists the host).
      if (h.failing) throw new Error(`request to ${host} timed out`)
      if (cmd === 'leader.witness') return { ok: true, walnuts: h.book.witness(() => h.primaryOpen), takeoverMs: T }
      if (cmd === 'leader.claim') {
        const r = h.book.backupClaim(params.walnutId, params.epoch)
        if (r.ok) await opts.claimAnswer?.()
        return r.ok ? { ok: true, epoch: r.record.epoch, holder: r.record.holder } : { ok: false, error: r.message, errorKind: r.code, epoch: r.epoch }
      }
      return { ok: false, error: `unknown command ${cmd}` }
    },
  })
  /** The primary is alive: its heartbeat reaches the companion and its frames reach every host. */
  function primaryAlive() {
    leader.noteHeartbeat({ walnutId: WALNUT })
    for (const h of hosts.values()) h.book.noteHeard(HOME)
  }
  /** Time passes with the primary asleep: it says nothing to anyone, its sockets stay open. */
  async function sleepFor(ms: number, step = 5_000) {
    for (let t = 0; t < ms; t += step) { clock.now += step; await leader.tick() }
  }
  return { clock, hosts, leader, sent, primaryAlive, sleepFor, addHost }
}

describe('backup leader: the Mac goes away', () => {
  it('while the primary is heard it asks the hosts nothing', async () => {
    const c = cluster(['devbox', 'oldbox'])
    for (let i = 0; i < 30; i++) { c.clock.now += 5_000; c.primaryAlive(); await c.leader.tick() }
    expect(c.sent).toHaveLength(0)
    expect(c.leader.isLeading()).toBe(false)
  })

  it('says to every linked host how long its calls wait, before any lead, and takes it back with the switch', async () => {
    let on = true
    const c = cluster(['devbox', 'newdev'], { ownServerOf: async (h) => on && h === 'newdev', boundsWaits: async () => on })
    const round = async () => { c.clock.now += 60_000; c.primaryAlive(); await c.leader.tick(); return c.sent.splice(0).map((s) => [s.host, s.cmd, s.params]) }
    expect(await round()).toEqual([
      ['devbox', 'leader.witness', { walnutId: WALNUT, ownServer: false, boundedWaits: true }], ['newdev', 'leader.witness', { walnutId: WALNUT, ownServer: true, boundedWaits: true }],
    ])
    on = false
    expect((await round()).map((s) => s[2])).toEqual(Array.from({ length: 2 }, () => ({ walnutId: WALNUT, ownServer: false, boundedWaits: false })))
    expect(await round()).toEqual([])
    // The switch went off while this box restarted: the next server says so once.
    const next = cluster(['devbox'], { ownServerOf: async () => false, boundsWaits: async () => false })
    for (let i = 0; i < 3; i++) { next.clock.now += 60_000; next.primaryAlive(); await next.leader.tick() }
    expect(next.sent.map((s) => [s.host, s.params])).toEqual([['devbox', { walnutId: WALNUT, ownServer: false, boundedWaits: false }]])
  })

  it('takes the lead of every host once the primary has been silent for the window everywhere', async () => {
    const c = cluster(['devbox', 'oldbox'])
    c.primaryAlive()
    await c.sleepFor(T - 5_000)
    expect(c.leader.isLeading()).toBe(false)
    await c.sleepFor(10_000)
    expect(c.leader.status().leading.map((l) => [l.host, l.epoch]).sort()).toEqual([['devbox', 2], ['oldbox', 2]])
    expect(c.leader.leadFor('devbox')).toEqual({ walnutId: WALNUT, epoch: 2 })
    // The hosts agree: each holds the companion as the leader at that epoch.
    for (const h of c.hosts.values()) expect(h.book.backupLead(HOME)).toEqual({ walnutId: WALNUT, epoch: 2 })
    // Its own daemon is never a host it leads.
    expect(c.sent.some((s) => s.host === '__local__')).toBe(false)
  })

  it('does not take the lead when only its link to the primary is down (a host still hears it)', async () => {
    const c = cluster(['devbox', 'oldbox'])
    c.primaryAlive()
    for (let i = 0; i < 40; i++) {
      c.clock.now += 5_000
      c.hosts.get('oldbox')!.book.noteHeard(HOME) // the primary still talks to oldbox
      c.hosts.get('devbox')!.book.noteHeard(HOME)
      await c.leader.tick()
    }
    expect(c.leader.isLeading()).toBe(false)
    expect(c.leader.status().lastDecision).toMatch(/still hears the primary/)
  })

  it('one host that still hears the primary is enough to wait, even if the others do not', async () => {
    const c = cluster(['devbox', 'oldbox'])
    c.primaryAlive()
    for (let i = 0; i < 40; i++) { c.clock.now += 5_000; c.hosts.get('oldbox')!.book.noteHeard(HOME); await c.leader.tick() }
    expect(c.leader.isLeading()).toBe(false)
    expect(c.hosts.get('devbox')!.book.backupLead(HOME)).toBeNull()
  })

  it('a host the user did not let the companion lead is never claimed', async () => {
    const c = cluster(['devbox'], { backup: false })
    c.primaryAlive()
    await c.sleepFor(5 * T)
    expect(c.leader.isLeading()).toBe(false)
    expect(c.sent.filter((s) => s.cmd === 'leader.claim')).toHaveLength(0)
  })

  it('a restart notice holds the takeover off for the announced window, then it goes ahead', async () => {
    const c = cluster(['devbox'])
    c.leader.noteHeartbeat({ walnutId: WALNUT, restartingMs: 5 * 60_000 })
    for (const h of c.hosts.values()) h.book.noteHeard(HOME)
    await c.sleepFor(4 * 60_000)
    expect(c.leader.isLeading()).toBe(false)
    await c.sleepFor(90_000)
    expect(c.leader.isLeading()).toBe(true)
  })

  it('a host that cannot be reached is no witness; the others are led, and it is claimed once it comes back', async () => {
    const c = cluster(['devbox', 'oldbox'])
    c.primaryAlive()
    c.hosts.get('oldbox')!.reachable = false
    await c.sleepFor(T + 10_000)
    expect(c.leader.status().leading.map((l) => l.host)).toEqual(['devbox'])
    c.hosts.get('oldbox')!.reachable = true
    await c.sleepFor(5_000)
    expect(c.leader.status().leading.map((l) => l.host).sort()).toEqual(['devbox', 'oldbox'])
  })

  it('a host whose daemon heard the primary after the decision refuses the claim, and is not led', async () => {
    const c = cluster(['devbox'])
    c.primaryAlive()
    c.clock.now += T + 5_000
    // The host hears the primary in the gap between witness and claim.
    const book = c.hosts.get('devbox')!.book
    const orig = book.backupClaim
    book.backupClaim = (w, e) => { book.noteHeard(HOME); return orig(w, e) }
    await c.leader.tick()
    expect(c.leader.isLeading()).toBe(false)
    expect(book.backupLead(HOME)).toBeNull()
  })
})

describe('backup leader: the Mac comes back', () => {
  async function led() {
    const c = cluster(['devbox', 'oldbox'])
    c.primaryAlive()
    await c.sleepFor(T + 10_000)
    expect(c.leader.isLeading()).toBe(true)
    return c
  }

  it('its heartbeat alone gives nothing back: the hosts stay led until the primary takes each one', async () => {
    const c = await led()
    c.leader.noteHeartbeat({ walnutId: WALNUT })
    await c.sleepFor(5_000)
    expect(c.leader.status().leading).toHaveLength(2)
    expect(c.leader.status().lastDecision).toMatch(/has not taken the lead yet/)
  })

  it('a host the primary took back (a higher epoch) is given up, the others stay led', async () => {
    const c = await led()
    c.leader.noteHeartbeat({ walnutId: WALNUT })
    expect(c.hosts.get('devbox')!.book.primaryClaim(HOME)).toMatchObject({ holder: 'primary', epoch: 3 })
    await c.sleepFor(5_000)
    expect(c.leader.status().leading.map((l) => l.host)).toEqual(['oldbox'])
    expect(c.leader.leadFor('devbox')).toBeNull()
    // And the host fences the old lead off.
    expect(c.hosts.get('devbox')!.book.fence(WALNUT, 2)).toMatchObject({ ok: false, code: 'not_leader' })
    c.hosts.get('oldbox')!.book.primaryClaim(HOME)
    await c.sleepFor(5_000)
    expect(c.leader.isLeading()).toBe(false)
  })

  it('after the handback it does not grab the lead straight back while the primary is heard', async () => {
    const c = await led()
    for (const h of c.hosts.values()) h.book.primaryClaim(HOME)
    for (let i = 0; i < 20; i++) { c.clock.now += 5_000; c.primaryAlive(); await c.leader.tick() }
    expect(c.leader.isLeading()).toBe(false)
  })

  it('it goes away again later: the next takeover takes the next epoch', async () => {
    const c = await led()
    for (const h of c.hosts.values()) h.book.primaryClaim(HOME) // epoch 3
    c.primaryAlive()
    await c.sleepFor(T + 10_000)
    expect(c.leader.status().leading.map((l) => l.epoch)).toEqual([4, 4])
  })

  // A host that is not heard gives no report, and only a report says the primary took the lead back:
  // such a lead counted for good, and "the companion leads" read true with the primary long back.
  it('a led host whose bridge stays gone for the takeover window is set aside: it no longer counts as led, its lead is kept', async () => {
    const c = cluster(['devbox', 'oldbox'])
    await c.sleepFor(T + 10_000)
    expect(c.leader.status().leading.map((l) => l.host).sort()).toEqual(['devbox', 'oldbox'])
    const epoch = c.leader.leadFor('oldbox')!.epoch
    c.hosts.get('oldbox')!.reachable = false
    await c.sleepFor(T - 5_000)
    expect(c.leader.status().leading.map((l) => l.host).sort()).toEqual(['devbox', 'oldbox'])
    await c.sleepFor(10_000)
    expect(c.leader.status().leading.map((l) => l.host)).toEqual(['devbox'])
    expect(c.leader.status().setAside).toMatchObject([{ host: 'oldbox', epoch }])
    // Nothing reaches it from here: a phone's stop of one of its sessions is not sent to it.
    expect(c.leader.leadFor('oldbox')).toBeNull()
    // Linked again, before any tick: the host's own book still names this companion at that
    // epoch, and the calls it sends here are answered at once.
    c.hosts.get('oldbox')!.reachable = true
    expect(c.leader.leadFor('oldbox')).toMatchObject({ epoch })
  })

  it('a led host whose bridge is back inside the window stays led, and the window starts again at the next loss', async () => {
    const c = cluster(['devbox'])
    await c.sleepFor(T + 10_000)
    const host = c.hosts.get('devbox')!
    host.reachable = false
    await c.sleepFor(T - 10_000)
    host.reachable = true
    await c.sleepFor(5_000)
    host.reachable = false
    await c.sleepFor(T - 10_000)
    expect(c.leader.status().leading.map((l) => l.host)).toEqual(['devbox'])
  })

  it('the last led host gone with the primary heard again: the companion counts nothing as led, and asks nothing more', async () => {
    const c = cluster(['devbox'])
    await c.sleepFor(T + 10_000)
    expect(c.leader.isLeading()).toBe(true)
    c.hosts.get('devbox')!.reachable = false
    for (let t = 0; t < T + 5_000; t += 5_000) { c.clock.now += 5_000; c.leader.noteHeartbeat({ walnutId: WALNUT }); await c.leader.tick() }
    expect(c.leader.isLeading()).toBe(false)
    const asked = c.sent.length
    for (let i = 0; i < 6; i++) { c.clock.now += 5_000; c.leader.noteHeartbeat({ walnutId: WALNUT }); await c.leader.tick() }
    expect(c.sent).toHaveLength(asked)
  })

  it('a host set aside that is back while the primary is still silent counts as led again at the same epoch, with no new claim', async () => {
    const c = cluster(['devbox'])
    await c.sleepFor(T + 10_000)
    const first = c.leader.leadFor('devbox')!.epoch
    c.hosts.get('devbox')!.reachable = false
    await c.sleepFor(T + 5_000)
    expect(c.leader.isLeading()).toBe(false)
    const claims = c.sent.filter((s) => s.cmd === 'leader.claim').length
    c.hosts.get('devbox')!.reachable = true
    await c.sleepFor(10_000)
    expect(c.leader.isLeading()).toBe(true)
    expect(c.leader.leadFor('devbox')!.epoch).toBe(first)
    expect(c.sent.filter((s) => s.cmd === 'leader.claim')).toHaveLength(claims)
  })

  it('a host set aside that is back with the primary heard but not yet at that host is still answered, and is given up once the primary takes it', async () => {
    const c = cluster(['devbox'])
    await c.sleepFor(T + 10_000)
    const epoch = c.leader.leadFor('devbox')!.epoch
    const host = c.hosts.get('devbox')!
    host.reachable = false
    for (let t = 0; t < T + 5_000; t += 5_000) { c.clock.now += 5_000; c.leader.noteHeartbeat({ walnutId: WALNUT }); await c.leader.tick() }
    expect(c.leader.isLeading()).toBe(false)
    // Back, the primary heard here but not yet by this host: the lead the host's book names is still held.
    host.reachable = true
    c.clock.now += 5_000; c.leader.noteHeartbeat({ walnutId: WALNUT }); await c.leader.tick()
    expect(c.leader.leadFor('devbox')).toMatchObject({ epoch })
    expect(c.leader.status().leading.map((l) => l.host)).toEqual(['devbox'])
    // The primary takes the host back: its report says so, and the lead is given up.
    expect(host.book.primaryClaim(HOME)).toMatchObject({ holder: 'primary' })
    c.clock.now += 5_000; c.primaryAlive(); await c.leader.tick()
    expect(c.leader.leadFor('devbox')).toBeNull()
    expect(c.leader.isLeading()).toBe(false)
  })

  it('a led host that is linked but whose calls fail keeps its lead (a failed call is no report), and is set aside after the window', async () => {
    const c = cluster(['devbox', 'oldbox'])
    await c.sleepFor(T + 10_000)
    const epoch = c.leader.leadFor('oldbox')!.epoch
    c.hosts.get('oldbox')!.failing = true
    await c.sleepFor(10_000)
    expect(c.leader.leadFor('oldbox')).toMatchObject({ epoch })
    expect(c.leader.status().leading.map((l) => l.host).sort()).toEqual(['devbox', 'oldbox'])
    await c.sleepFor(T)
    expect(c.leader.status().leading.map((l) => l.host)).toEqual(['devbox'])
    c.hosts.get('oldbox')!.failing = false
    await c.sleepFor(5_000)
    expect(c.leader.status().leading.map((l) => l.host).sort()).toEqual(['devbox', 'oldbox'])
    expect(c.leader.leadFor('oldbox')).toMatchObject({ epoch })
  })

  it('lostHost drops a host a command found stale', async () => {
    const c = await led()
    c.leader.lostHost('devbox', 'stale_epoch')
    expect(c.leader.leadFor('devbox')).toBeNull()
    expect(c.leader.leadFor('oldbox')).not.toBeNull()
  })
})

describe('backup leader: a companion restart', () => {
  it('keeps the Walnut id on disk and, with no heartbeat since it started, counts the window from its start', async () => {
    const stateFile = path.join(tmp(), 'leader', 'companion.json')
    const first = cluster(['devbox'], { stateFile })
    first.primaryAlive()
    // The id is written without blocking the heartbeat.
    for (let i = 0; i < 100 && !fs.existsSync(stateFile); i++) await new Promise((r) => setTimeout(r, 20))
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8'))).toEqual({ walnutId: WALNUT })

    // A new companion process: no heartbeat yet. It must not lead before T from its own start.
    const again = cluster(['devbox'], { stateFile })
    await again.sleepFor(T - 5_000)
    expect(again.leader.isLeading()).toBe(false)
    await again.sleepFor(10_000)
    expect(again.leader.status()).toMatchObject({ walnutId: WALNUT, primaryHeard: false })
    expect(again.leader.isLeading()).toBe(true)
  })
})

describe('backup leader: what the heartbeat says of the user\'s setting', () => {
  it('records whether the user lets the companion stand in, from the last heartbeat', () => {
    const c = cluster(['devbox'])
    expect(c.leader.status().backupAllowed).toBeNull()
    c.leader.noteHeartbeat({ walnutId: WALNUT, backup: true })
    expect(c.leader.status().backupAllowed).toBe(true)
    c.leader.noteHeartbeat({ walnutId: WALNUT, backup: false })
    expect(c.leader.status().backupAllowed).toBe(false)
    // Anything but true is a no: an older Mac's heartbeat that says nothing.
    c.leader.noteHeartbeat({ walnutId: WALNUT })
    expect(c.leader.status().backupAllowed).toBe(false)
  })
})

describe('backup leader: the waits in flight to the Mac when it takes the lead (providers/wait-hand-core.ts)', () => {
  const SID = 'aaaaaaaa-1111-4111-8111-111111111111'
  const claims = (c: ReturnType<typeof cluster>) => c.sent.filter((s) => s.cmd === 'leader.claim').map((s) => s.params)
  async function lead(opts: Parameters<typeof cluster>[1]) {
    const c = cluster(['devbox'], opts)
    c.primaryAlive()
    await c.sleepFor(T + 5_000)
    return c
  }

  it('the claim says takesWaits when this box would answer such a wait', async () => {
    const asked: string[] = []
    const c = await lead({ takesWaits: async (host) => { asked.push(host); return true } })
    expect(claims(c)).toEqual([{ walnutId: WALNUT, epoch: 2, takesWaits: true }])
    expect(asked).toEqual(['devbox'])
    expect(c.leader.leadFor('devbox')).toEqual({ walnutId: WALNUT, epoch: 2 })
  })

  it('a box that would not (the experiment off, no capability, an older wiring, a check that fails) sends the claim it always sent', async () => {
    for (const takesWaits of [async () => false, undefined, async () => { throw new Error('config unreadable') }]) {
      const c = await lead(takesWaits ? { takesWaits } : {})
      expect(claims(c)).toEqual([{ walnutId: WALNUT, epoch: 2 }])
      expect(c.leader.leadFor('devbox')).toEqual({ walnutId: WALNUT, epoch: 2 })
    }
  })

  it('its own machine hears the live limit as it is now with each round, no other machine does', async () => {
    let limit = 0
    const c = await lead({ ownServerOf: async (host) => host === 'devbox', liveLimitOf: async () => limit })
    const told = () => c.sent.filter((s) => s.cmd === 'leader.witness').at(-1)!.params
    limit = 2
    await c.leader.tick()
    expect(told()).toEqual({ walnutId: WALNUT, epoch: 2, ownServer: true, liveLimit: 2 })
    const other = await lead({ ownServerOf: async () => false, liveLimitOf: async () => limit })
    await other.leader.tick()
    expect(other.sent.filter((s) => s.cmd === 'leader.witness').at(-1)!.params).toEqual({})
  })

  it('a claim says that a session of any engine is reached on that host, and each round says the switch as it is now', async () => {
    let on = true
    const c = await lead({ engineDirectOf: async (host) => host === 'devbox' && on })
    const told = () => c.sent.filter((s) => s.cmd === 'leader.witness').at(-1)!.params
    expect(claims(c)).toEqual([{ walnutId: WALNUT, epoch: 2, engineDirect: true }])
    await c.leader.tick()
    expect(told()).toEqual({ walnutId: WALNUT, epoch: 2, engineDirect: true })
    on = false
    await c.leader.tick()
    expect(told()).toEqual({ walnutId: WALNUT, epoch: 2, engineDirect: false })
    expect(claims(await lead({ engineDirectOf: async () => false }))).toEqual([{ walnutId: WALNUT, epoch: 2 }])
  })

  it('the modes of those sessions are said with the claim, or with the first round after the switch came on, and again only when one changed', async () => {
    const engineModes = { 'sess-painter': 'plan' }
    let on = true
    const witnesses = (c: Awaited<ReturnType<typeof lead>>) => c.sent.filter((s) => s.cmd === 'leader.witness' && s.params.engineModes).map((s) => s.params.engineModes)
    const c = await lead({ engineDirectOf: async () => on, engineModesOf: async () => engineModes })
    expect(claims(c)).toEqual([{ walnutId: WALNUT, epoch: 2, engineDirect: true, engineModes }])
    await c.leader.tick()
    expect(witnesses(c)).toEqual([])
    on = false
    const later = await lead({ engineDirectOf: async () => on, engineModesOf: async () => engineModes })
    expect(claims(later)).toEqual([{ walnutId: WALNUT, epoch: 2 }])
    on = true
    await later.leader.tick(); await later.leader.tick()
    expect(witnesses(later)).toEqual([engineModes])
  })

  it('a mode made narrower while the primary is back here and not at the host is told in the next round; one that could not be read is told once it can', async () => {
    let modes: Record<string, string> | null = { 'sess-painter': 'bypass' }
    const c = await lead({ engineDirectOf: async () => true, engineModesOf: async () => { if (!modes) throw new Error('copy unreadable'); return modes } })
    const told = () => c.sent.filter((s) => s.cmd === 'leader.witness' && s.params.engineModes).map((s) => s.params.engineModes)
    modes = { 'sess-painter': 'plan' }
    await c.leader.tick(); await c.leader.tick()
    expect(told()).toEqual([{ 'sess-painter': 'plan' }])
    modes = null
    const blind = await lead({ engineDirectOf: async () => true, engineModesOf: async () => { if (!modes) throw new Error('copy unreadable'); return modes } })
    expect(claims(blind)).toEqual([{ walnutId: WALNUT, epoch: 2, engineDirect: true }])
    modes = { 'sess-painter': 'plan' }
    await blind.leader.tick()
    expect(blind.sent.filter((s) => s.cmd === 'leader.witness').at(-1)!.params.engineModes).toEqual({ 'sess-painter': 'plan' })
  })

  it('the claim says ownServer to the machine this box is the Walnut server of, and to no other', async () => {
    const c = await lead({ ownServerOf: async (host) => host === 'devbox' })
    expect(claims(c)).toEqual([{ walnutId: WALNUT, epoch: 2, ownServer: true }])
    for (const ownServerOf of [async (host: string) => host === 'oldbox', async () => { throw new Error('config unreadable') }]) {
      expect(claims(await lead({ ownServerOf }))).toEqual([{ walnutId: WALNUT, epoch: 2 }])
    }
  })

  it('the claim of its own machine gives the live session limit, 0 too; no other claim does', async () => {
    const own = async (host: string) => host === 'devbox'
    expect(claims(await lead({ ownServerOf: own, liveLimitOf: async () => 0 }))).toEqual([{ walnutId: WALNUT, epoch: 2, ownServer: true, liveLimit: 0 }])
    expect(claims(await lead({ ownServerOf: async () => false, liveLimitOf: async () => 2 }))).toEqual([{ walnutId: WALNUT, epoch: 2 }])
    expect(claims(await lead({ ownServerOf: own, liveLimitOf: async () => { throw new Error('settings unreadable') } }))).toEqual([{ walnutId: WALNUT, epoch: 2, ownServer: true }])
  })

  it('a wait the host hands over right after its grant, read here before the grant itself, is answered as the leader\'s', async () => {
    let granted = () => {}
    const reached = new Promise<void>((r) => { granted = r })
    let read = () => {}
    const answer = new Promise<void>((r) => { read = r })
    const c = cluster(['devbox'], { takesWaits: async () => true, claimAnswer: () => { granted(); return answer } })
    c.primaryAlive()
    await c.sleepFor(T - 5_000)
    c.clock.now += 10_000
    const tick = c.leader.tick()
    await reached
    // The host's book names this box; this box has not read that yet.
    expect(c.hosts.get('devbox')!.book.backupLead(HOME)).toEqual({ walnutId: WALNUT, epoch: 2 })
    expect(c.leader.leadFor('devbox')).toBeNull()

    const answers: Array<Record<string, any>> = []
    const gw = createBackupGateway({
      leader: c.leader,
      request: async (_host, cmd, params) => { if (cmd === 'gateway-result') answers.push(params); return { ok: true } },
      sessions: async () => [],
      findTask: async () => null,
      executeOp: async () => { throw new Error('a wait on an ask of the Mac\'s runs nothing here') },
      ledAsks: { takes: async () => true, macTakesBack: async () => true, linkHas: () => true, hold: () => undefined },
    })
    const handled = gw.handle('devbox', {
      relayId: 9, capability: 'tools.call', callerSid: SID, walnutId: WALNUT, epoch: 2,
      payload: { name: 'approval_wait', args: { id: 'apr-AAAAAAAAAAAA', token: 'tok', wait_ms: 12_000 } },
    })
    let settled = false
    void c.leader.claimSettled('devbox').then(() => { settled = true })
    await new Promise((r) => setImmediate(r))
    // Held for the claim on its way: not refused as "this box does not lead this host".
    expect(settled).toBe(false)
    expect(answers).toEqual([])

    read()
    await tick
    await handled
    expect(c.leader.leadFor('devbox')).toEqual({ walnutId: WALNUT, epoch: 2 })
    expect(answers).toHaveLength(1)
    expect(answers[0]).toMatchObject({ relayId: 9, errorCode: 'needs_leader', detail: { why: 'ask_on_mac', ask_again: true } })
    // With no claim on its way there is nothing to wait for.
    await c.leader.claimSettled('devbox')
    await c.leader.claimSettled('oldbox')
  })
})
