/**
 * One Walnut server reached under two host names updates as ONE updater, within its bound.
 *
 * 2026-12-10, 20:01Z to 02:22Z: clouddev (the host network) and newdev (SSH) are one machine and one
 * Walnut server. Every plain swap was refused as busy. Each name kept its own busy clock and its own
 * overdue clock, so the server was asked about twice as often as one updater asks, each refused try
 * held the other name for its settle window, and the overdue clock started only when the first new
 * daemon version came (22:50Z): the 2 h 49 min the host had been behind on walnut file builds did not
 * count, and the update went over the work at 02:21Z.
 *
 * What's real: the update claim (daemon-update-claim.ts), the busy clock (daemon-busy-retry.ts), the
 * overdue clock (daemon-update-behind.ts) kept in a temp file, and the server's one name
 * (daemon-update-server.ts). What's faked: the host, which refuses every swap that is not forced, and
 * the two paths, reduced to the order of their steps: the overdue verdict, the busy clock, the peer
 * check, the claim, the swap, the release.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claimDaemonUpdate, daemonUpdateHeldBy, resetDaemonUpdateClaims } from '../../src/providers/daemon-update-claim.js'
import { behindClockRunning, DAEMON_UPDATE_BEHIND_MAX_MS, daemonUpdateOverdue } from '../../src/providers/daemon-update-behind.js'
import { BUSY_RETRY_OVERDUE_MAX_MS, busyRetryLeftMs, noteBusyRefusal, resetBusyRetryForTest } from '../../src/providers/daemon-busy-retry.js'
import { noteUpdateLate, resetUpdateLateForTest, UPDATE_LATE_EVERY_MS, UPDATE_LATE_MS, updateServerName, updateServerNames } from '../../src/providers/daemon-update-server.js'
import { acpUpgradeHoldFlushedForTest, setAcpUpgradeHoldFileForTest } from '../../src/providers/acp-upgrade-hold.js'
import { __setDaemonTwinsForTest } from '../../src/core/hosts/daemon-twins.js'
import { log } from '../../src/logging/index.js'

const ROOT = path.resolve(__dirname, '../..')
const NAMES = async () => ['clouddev', 'newdev']
const MIN = 60_000

/** The host: a daemon version and a walnut file; a swap goes only when forced. */
interface Host { version: string; file: string }

describe('one Walnut server under two host names', () => {
  let dir = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'one-server-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    vi.useFakeTimers()
  })
  afterEach(async () => {
    vi.useRealTimers()
    await acpUpgradeHoldFlushedForTest()
    resetDaemonUpdateClaims()
    resetBusyRetryForTest()
    resetUpdateLateForTest()
    __setDaemonTwinsForTest(null)
    setAcpUpgradeHoldFileForTest(null)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('both names give the server one name: from the links up on one process, or from the recorded twins with one link down', () => {
    expect(updateServerName('newdev', ['clouddev'])).toBe(updateServerName('clouddev', ['newdev']))
    __setDaemonTwinsForTest([{ aliases: ['clouddev', 'newdev'], rows: { clouddev: { hostname: 'a' }, newdev: { hostname: 'b' } } }])
    expect(updateServerName('newdev')).toBe('clouddev')
    expect(updateServerName('clouddev')).toBe('clouddev')
    // This Mac's own server keeps its own clocks (local-daemon.ts).
    expect(updateServerName('newdev', ['__local__'])).toBe('clouddev')
    expect(updateServerName('__local__', ['newdev'])).toBe('__local__')
  })

  it("a busy refusal one name met holds the other on the server's one clock, and its claim holds nobody", async () => {
    const t0 = new Date(2026, 11, 10, 12, 34).getTime()
    vi.setSystemTime(t0)
    const claim = await claimDaemonUpdate('newdev', NAMES, t0)
    if ('heldBy' in claim) throw new Error('claimed by another name')
    noteBusyRefusal(updateServerName('newdev', ['clouddev']), 'v-old', {}, t0)
    claim.release('busy')
    // clouddev: the clock waits, with the server's reason; no claim of newdev holds it.
    expect(busyRetryLeftMs(updateServerName('clouddev', ['newdev']), 'v-old', {}, t0 + 1_000)).toBeGreaterThan(0)
    expect(await daemonUpdateHeldBy('clouddev', NAMES, t0 + 1_000)).toBeNull()
    // The wait over, either name may go at once.
    expect(busyRetryLeftMs(updateServerName('clouddev', ['newdev']), 'v-old', {}, t0 + 61_000)).toBe(0)
    expect(await daemonUpdateHeldBy('clouddev', NAMES, t0 + 61_000)).toBeNull()
  })

  /**
   * Replays both names as their paths take each try. `fileFrom`: when a walnut file build became due;
   * `versionFrom`: when a new daemon version did. Returns when it landed and how many plain tries the
   * server refused.
   */
  const replay = async (names: string[], o: { fileFrom: number; versionFrom: number | null; minutes: number }) => {
    const host: Host = { version: 'v-old', file: 'f-old' }
    const live = (name: string) => names.filter((n) => n !== name)
    let refused = 0
    let landedAt: number | null = null
    const tryOnce = async (name: string, now: number) => {
      vi.setSystemTime(now)
      const versionDue = o.versionFrom !== null && now >= o.versionFrom
      const fileDue = now >= o.fileFrom
      if (!versionDue && !fileDue) return
      const server = updateServerName(name, live(name))
      const behind = daemonUpdateOverdue(server, behindClockRunning(host.version, host.file), versionDue, now, { due: fileDue })
      // As both paths pass it: how long it has been behind only for an update that can become overdue.
      const busy = { overdue: behind.overdue, ...(versionDue ? { behindMs: behind.behindMs } : {}) }
      if (busyRetryLeftMs(server, host.version, busy, now) > 0) return
      if (await daemonUpdateHeldBy(name, async () => names, now, { overdue: behind.overdue })) return
      const claim = await claimDaemonUpdate(name, async () => names, now, { overdue: behind.overdue })
      if ('heldBy' in claim) return
      if (behind.overdue) {
        host.version = 'v-new'; host.file = 'f-new'; landedAt = now
        claim.release(true)
        return
      }
      refused += 1
      noteBusyRefusal(server, host.version, busy, now)
      claim.release('busy')
    }
    for (let minute = 0; minute < o.minutes && landedAt === null; minute++) {
      // Each name asks every minute, a few seconds apart (their rechecks fire on their own timers).
      for (const [i, name] of names.entries()) await tryOnce(name, o.fileFrom + minute * MIN + i * 7_000)
    }
    return { landedAt, refused }
  }

  it("the 12-10 replay: a file build due at 20:01, a new daemon version at 22:50, every plain try refused: it lands by 20:01 + 3 h, not 02:21", async () => {
    const fileFrom = Date.UTC(2026, 11, 10, 20, 1)
    const versionFrom = Date.UTC(2026, 11, 10, 22, 50)
    const both = await replay(['clouddev', 'newdev'], { fileFrom, versionFrom, minutes: 8 * 60 })
    expect(both.landedAt).not.toBeNull()
    // Behind since the file build: overdue at the bound, then at most one forced try's wait.
    expect(both.landedAt! - fileFrom).toBeLessThanOrEqual(DAEMON_UPDATE_BEHIND_MAX_MS + BUSY_RETRY_OVERDUE_MAX_MS) // wall-clock-ok: vi.useFakeTimers: the replay moves the system time a minute at a time
    expect(both.landedAt!).toBeLessThan(Date.UTC(2026, 11, 11, 0, 0))
  })

  it('two names ask the server no more often than one name would', async () => {
    const fileFrom = Date.UTC(2026, 11, 10, 20, 1)
    const one = await replay(['newdev'], { fileFrom, versionFrom: fileFrom, minutes: 4 * 60 })
    resetDaemonUpdateClaims(); resetBusyRetryForTest()
    await acpUpgradeHoldFlushedForTest()
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds-2.json'))
    const both = await replay(['clouddev', 'newdev'], { fileFrom, versionFrom: fileFrom, minutes: 4 * 60 })
    expect(one.landedAt).not.toBeNull()
    expect(both.landedAt).not.toBeNull()
    expect(one.refused).toBeGreaterThan(5)
    // One clock for the server: the second name adds at most the one try both made before the first refusal.
    expect(both.refused).toBeLessThanOrEqual(one.refused + 1)
  })

  it('a walnut file build alone is never forced over the work, however long it waits, and is not asked every minute past the bound', async () => {
    const fileFrom = Date.UTC(2026, 11, 10, 20, 1)
    const r = await replay(['clouddev', 'newdev'], { fileFrom, versionFrom: null, minutes: 6 * 60 })
    expect(r.landedAt).toBeNull()
    // The busy clock's steps for 6 h: about 34 tries. A wait cut to a minute once the clock passed 3 h would be about 200.
    expect(r.refused).toBeLessThanOrEqual(40)
  })

  it('a clock kept under another name of the server, or under the older key shape, goes on where it was', () => {
    const t0 = Date.UTC(2026, 11, 10, 20, 1)
    // A leader just started: the twins not read yet, newdev alone kept its clocks under its own name.
    daemonUpdateOverdue('newdev', behindClockRunning('v1', 'f-old'), true, t0)
    noteBusyRefusal('newdev', 'v1', {}, t0)
    // Then both names known: the server's one name is clouddev.
    const names = updateServerNames('newdev', ['clouddev'])
    expect(names).toEqual(['clouddev', 'newdev'])
    expect(daemonUpdateOverdue(names[0], behindClockRunning('v1', 'f-old'), true, t0 + 30 * MIN, { names }).behindMs).toBe(30 * MIN)
    expect(busyRetryLeftMs(names[0], 'v1', { names }, t0 + 30_000)).toBeGreaterThan(0)
    // A row written before the walnut file joined the key (the daemon version alone) carries over too.
    daemonUpdateOverdue('box', 'v1', true, t0)
    expect(daemonUpdateOverdue('box', behindClockRunning('v1', 'f-old'), true, t0 + 10 * MIN, { names: ['box'] }).behindMs).toBe(10 * MIN)
  })

  it('an update of the walnut file alone that landed starts the clock over', () => {
    const t0 = Date.UTC(2026, 11, 10, 20, 1)
    // Checked every 15 minutes, as a host behind is (a row unseen for DAEMON_UPDATE_BEHIND_STALE_MS starts over).
    for (let t = t0; t < t0 + 2 * 60 * MIN; t += 15 * MIN) daemonUpdateOverdue('clouddev', behindClockRunning('v1', 'f-old'), false, t, { due: true })
    expect(daemonUpdateOverdue('clouddev', behindClockRunning('v1', 'f-old'), false, t0 + 2 * 60 * MIN, { due: true }).behindMs).toBe(2 * 60 * MIN)
    // The file update landed (f-mid), and a deploy made another file due before any check saw it current.
    expect(daemonUpdateOverdue('clouddev', behindClockRunning('v1', 'f-mid'), true, t0 + 2 * 60 * MIN + MIN, { due: true })).toEqual({ overdue: false, behindMs: 0 })
  })

  it('a late update says why in one warn line per window, and when it goes over the work', () => {
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    const t0 = Date.UTC(2026, 11, 10, 22, 0)
    const late = (behindMs: number, forces: boolean, at: number) => noteUpdateLate('clouddev', {
      host: 'newdev', behindMs, forces, overdue: false, reason: "the host's Walnut server refused the last try as busy; asked again in 600 s", expected: 'v-new', running: 'v-old',
    }, at)
    expect(late(UPDATE_LATE_MS - MIN, true, t0)).toBe(false)
    expect(late(UPDATE_LATE_MS, true, t0 + MIN)).toBe(true)
    expect(late(UPDATE_LATE_MS + 5 * MIN, true, t0 + 6 * MIN)).toBe(false)
    expect(late(UPDATE_LATE_MS + UPDATE_LATE_EVERY_MS + MIN, false, t0 + UPDATE_LATE_EVERY_MS + 2 * MIN)).toBe(true)
    expect(warn).toHaveBeenCalledTimes(2)
    const [first, second] = warn.mock.calls.map((c) => c[1] as Record<string, unknown>)
    expect(first.heldBy).toContain('refused the last try as busy')
    expect(first.goesOver).toBe(`at ${new Date(t0 + MIN + DAEMON_UPDATE_BEHIND_MAX_MS - UPDATE_LATE_MS).toISOString()}, when it is 3 h behind`)
    expect(second.goesOver).toContain('a walnut file build alone is not forced')
  })
})

describe('source guard: every update clock goes by the server, never by one host name', () => {
  const CLOCKS = /\b(busyRetryLeftMs|noteBusyRefusal|endBusyRefusals|daemonUpdateOverdue|daemonUpdateOverdueRead)\(([^,)]*)/g
  const PATHS: Record<string, RegExp> = {
    // An SSH host and a host network machine: the server's one name (daemon-update-server.ts).
    'src/providers/daemon-connection.ts': /^this\.updateServer$/,
    'src/providers/daemon-net-update.ts': /^this\.server$/,
    // This Mac: its own server, on its own clocks.
    'src/providers/local-daemon.ts': /^'__local__'$/,
  }
  it('each call names the server, and no other file reads these clocks', () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(d, e.name)
      return e.isDirectory() ? walk(full) : e.name.endsWith('.ts') ? [full] : []
    })
    const wrong: string[] = []
    const readers = new Set<string>()
    for (const file of walk(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file)
      if (rel === 'src/providers/daemon-busy-retry.ts' || rel === 'src/providers/daemon-update-behind.ts') continue
      const text = fs.readFileSync(file, 'utf8')
      for (const m of text.matchAll(CLOCKS)) {
        const before = text.slice(Math.max(0, (m.index ?? 0) - 9), m.index)
        // Imports and the type's own words are not calls.
        if (/import|function |\* ?$/.test(before)) continue
        readers.add(rel)
        const want = PATHS[rel]
        if (!want || !want.test(m[2].trim())) wrong.push(`${rel}: ${m[0]}`)
      }
    }
    expect(wrong, 'a host name keys an update clock: two names of one server would each keep their own').toEqual([])
    expect([...readers].sort()).toEqual(Object.keys(PATHS).sort())
  })

  it('both paths give the busy clock how long the host has been behind only for another daemon version', () => {
    // A walnut file build is never overdue: a wait cut to the overdue moment would ask every minute past 3 h behind on one.
    const dc = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-connection.ts'), 'utf8')
    const nu = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-net-update.ts'), 'utf8')
    expect(dc).toContain('...(this._behindForces ? { behindMs: this._behindMs } : {})')
    expect(dc).toContain('this._behindForces = !!remoteVersion && remoteVersion !== expected')
    expect(nu).toContain('...(otherVersion ? { behindMs: behind.behindMs } : {})')
    for (const text of [dc, nu]) expect(text).not.toMatch(/(busyRetryLeftMs|noteBusyRefusal)\([^)]*behindMs: (this\._behindMs|behind\.behindMs)/)
  })

  it('the host network path reads the busy clock before the other name, so a wait says the server\'s reason', () => {
    const text = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-net-update.ts'), 'utf8')
    const busy = text.indexOf('const busyLeft = trigger === \'auto\' ? busyRetryLeftMs(')
    const peer = text.indexOf('const peer = await daemonUpdateHeldBy(')
    expect(busy).toBeGreaterThan(0)
    expect(peer).toBeGreaterThan(busy)
  })
})
