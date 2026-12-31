/**
 * A host's daemon update that waits says so (src/providers/daemon-update-wait.ts): what it waits
 * for and since when, in one sentence for both update paths, on the host's status as a plain note
 * (host-status.ts foldDaemonUpdate). Before, a postponed or skipped update ("waiting:
 * service.handover: active ACP workers or relay requests must finish first", a shared daemon kept,
 * a held host) showed nowhere but the log.
 *
 * The class guard reads the phases and skip reasons from the source: a new one must say what it
 * is for the wait, or this fails.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PHASE_WAITS, SKIP_WAIT_LEADS, WAIT_CLOCKS, WAIT_HEALTH, _forgetRunningBuildsForTest, daemonUpdateWaitSentence, endUpdateWait, forgetUpdateWait, keepBehindSeen, RUN_SETTLE_MS, noteRunningBuild, noteUpdateWait, sinceTime, updateBehindIsLong, updateWaitIsLong, waitKindOf,
  BEHIND_HEALTH_MS, LONG_POSTPONE_MS, LONG_SKIP_MS, type DaemonUpdateWait, type DaemonUpdateWaitKind,
} from '../../src/providers/daemon-update-wait.js'
import type { NetUpdatePhase, NetUpdateSkip } from '../../src/providers/daemon-net-update.js'
import { acpUpgradeHoldFlushedForTest, setAcpUpgradeHoldFileForTest } from '../../src/providers/acp-upgrade-hold.js'
import { buildHostStatus, type HostDef } from '../../src/core/hosts/host-status.js'
import { DaemonConnection, type DaemonConnectState } from '../../src/providers/daemon-connection.js'

const SRC = path.join(__dirname, '../../src/providers')
const LABEL = 'Big dev box'
/** 2:05 PM local: the status speaks this server's own time. */
const T = new Date(2026, 10, 24, 14, 5).getTime()
const wait = (kind: DaemonUpdateWaitKind, why: string, since = T): DaemonUpdateWait => ({ kind, why, since, expected: 'build-new' })

/** The members of a string-literal union type, read from its source. */
function unionOf(file: string, name: string): string[] {
  const src = fs.readFileSync(path.join(SRC, file), 'utf8')
  const at = src.indexOf(`export type ${name} =`)
  expect(at).toBeGreaterThan(-1)
  const body = src.slice(at, src.indexOf('\n\n', at))
  return [...body.replace(/\/\/.*$/gm, '').matchAll(/'([a-z0-9_-]+)'/g)].map((m) => m[1]!)
}

describe('the sentence a waiting update says', () => {
  it('postponed: what it waits for, in the path\'s words, and since when', () => {
    expect(daemonUpdateWaitSentence(LABEL, wait('postponed', 'waiting: service.handover: active ACP workers or relay requests must finish first'), T))
      .toBe('The Walnut update on Big dev box waits (since 2:05 PM): service.handover: active ACP workers or relay requests must finish first')
    // The SSH path's reason has no "waiting:" prefix.
    expect(daemonUpdateWaitSentence(LABEL, wait('postponed', 'ACP turns are open'), T)).toBe('The Walnut update on Big dev box waits (since 2:05 PM): ACP turns are open')
  })

  it('a wait with a known end says until when', () => {
    expect(daemonUpdateWaitSentence(LABEL, { ...wait('postponed', 'the gap'), until: T + 90 * 60_000 }, T))
      .toBe('The Walnut update on Big dev box waits (since 2:05 PM, until 3:35 PM): the gap')
    expect(daemonUpdateWaitSentence(LABEL, { ...wait('postponed', 'the gap'), until: T - 1 }, T)).toBe('The Walnut update on Big dev box waits (since 2:05 PM): the gap')
  })

  it('skipped as shared, held, and every other skip: its own lead, then the why', () => {
    expect(daemonUpdateWaitSentence(LABEL, wait('shared', 'shared, another Walnut uses it'), T))
      .toBe('Big dev box keeps the Walnut server another Walnut uses there, so this Walnut does not update it (since 2:05 PM): shared, another Walnut uses it')
    expect(daemonUpdateWaitSentence(LABEL, wait('held', 'automatic updates are off for this host'), T))
      .toBe('Walnut updates on Big dev box are held by its setting (since 2:05 PM): automatic updates are off for this host')
    expect(daemonUpdateWaitSentence(LABEL, wait('cooldown', ''), T)).toBe('The Walnut update on Big dev box waits for its cooldown (since 2:05 PM)')
  })

  it('class guard: every NetUpdatePhase and every NetUpdateSkip in the source says what it is for the wait', () => {
    const phases = unionOf('daemon-net-update.ts', 'NetUpdatePhase') as NetUpdatePhase[]
    const skips = unionOf('daemon-net-update-decide.ts', 'NetUpdateSkip') as NetUpdateSkip[]
    expect(phases.length).toBeGreaterThanOrEqual(8)
    expect(skips.length).toBeGreaterThanOrEqual(16)
    expect(Object.keys(PHASE_WAITS).sort()).toEqual([...phases].sort())
    expect(Object.keys(SKIP_WAIT_LEADS).sort()).toEqual([...skips].sort())
    // Every kind of wait says whether it reaches Walnut Health and which clock it counts on.
    expect(Object.keys(WAIT_HEALTH).sort()).toEqual(['postponed', ...skips].sort())
    expect(Object.keys(WAIT_CLOCKS).sort()).toEqual(['postponed', ...skips].sort())
    // A skip with a lead is a wait with its own sentence; one without is no wait.
    for (const skip of skips) {
      const kind = waitKindOf('skipped', skip)
      if (SKIP_WAIT_LEADS[skip]) {
        expect(kind).toBe(skip)
        const s = daemonUpdateWaitSentence(LABEL, wait(skip, 'why'), T)
        expect(s).toContain('(since 2:05 PM): why')
        expect(s).toContain(skip === 'turned-off' ? 'turned off' : LABEL)
      } else expect(kind).toBeNull()
    }
    expect(waitKindOf('postponed')).toBe('postponed')
    expect(waitKindOf('checking')).toBe('keep')
    for (const p of ['idle', 'running', 'updated', 'failed'] as const) expect(waitKindOf(p)).toBeNull()
  })

  it('class guard: every kind the SSH path notes has its own sentence', () => {
    const src = fs.readFileSync(path.join(SRC, 'daemon-connection.ts'), 'utf8')
    const kinds = [...src.matchAll(/noteUpdateWait\(this\.hostKey, '([a-z0-9_-]+)'/g)].map((m) => m[1]!)
    // 'contested': a one-service host's walnut file not sent again by itself (one-service-file-build.ts).
    expect([...new Set(kinds)].sort()).toEqual(['contested', 'postponed', 'service-set', 'shared', 'unmanaged'])
    for (const k of kinds) expect(k === 'postponed' || SKIP_WAIT_LEADS[k as NetUpdateSkip]).toBeTruthy()
  })

  it('long: postponed past the overdue bound, a skip that went wrong past an hour; never the person\'s choice or a steady fact of the host', () => {
    expect(updateWaitIsLong(wait('postponed', 'x', T), T + LONG_POSTPONE_MS - 1)).toBe(false)
    expect(updateWaitIsLong(wait('postponed', 'x', T), T + LONG_POSTPONE_MS)).toBe(true)
    expect(updateWaitIsLong(wait('gave-up', 'x', T), T + LONG_SKIP_MS - 1)).toBe(false)
    for (const k of ['gave-up', 'contested', 'refused'] as const) expect(updateWaitIsLong(wait(k, 'x', T), T + LONG_SKIP_MS)).toBe(true)
    // A shared daemon that lacks nothing is the designed steady state on every machine two Walnuts share.
    for (const k of ['shared', 'unmanaged', 'old-daemon', 'platform-unknown', 'no-binary', 'held', 'turned-off', 'pod-turn', 'test-pod'] as const) {
      expect(updateWaitIsLong(wait(k, 'x', T), T + 30 * 24 * LONG_SKIP_MS)).toBe(false)
    }
  })

  it('a wait after a test pod\'s day counts from its own start: the day itself is no long wait', () => {
    expect(WAIT_CLOCKS['test-pod']).not.toBe(WAIT_CLOCKS.postponed)
  })

  it('since when: the time today, the date and time on another day', () => {
    expect(sinceTime(T, T + 3_600_000)).toBe('2:05 PM')
    expect(sinceTime(T - 2 * 24 * 3_600_000, T)).toBe('Nov 22, 2:05 PM')
    expect(daemonUpdateWaitSentence(LABEL, wait('held', 'autofix is off', T - 3 * 24 * 3_600_000), T)).toBe('Walnut updates on Big dev box are held by its setting (since Nov 21, 2:05 PM): autofix is off')
  })

  it('class guard: every SSH update path that holds an update notes a wait first', () => {
    const src = fs.readFileSync(path.join(SRC, 'daemon-connection.ts'), 'utf8')
    const body = (name: string): string[] => {
      const at = src.indexOf(`  private async ${name}(`)
      expect(at, name).toBeGreaterThan(-1)
      return src.slice(at, src.indexOf('\n  }\n', at)).split('\n')
    }
    // A wait is noted on the line or in the few above it; a hold that another checked hold made
    // (holdUpgrade, execRunsOpen) or a return that is no hold (nothing to update) needs none.
    const noted = /postponeUpgrade\(|noteUpdateWait\(|stageFailed\(/
    const noHold = /holdUpgrade\(|execRunsOpen\(|done === 'held'|isReadOnlyRemote|remoteVersion === expected|hold === null/
    const misses: string[] = []
    const check = (name: string, holds: RegExp) => {
      const lines = body(name)
      lines.forEach((line, i) => {
        if (!holds.test(line) || noHold.test(line)) return
        if (!lines.slice(Math.max(0, i - 5), i + 1).some((l) => noted.test(l))) misses.push(`${name}: ${line.trim()}`)
      })
    }
    check('holdUpgrade', /return true\b/)
    check('updateManagedDaemon', /return (false|'held')\b/)
    expect(misses).toEqual([])
  })
})

describe('since when: one clock per host and build, kept on disk', () => {
  let dir = ''
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-wait-')); setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json')) })
  afterEach(() => { setAcpUpgradeHoldFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }) })

  it('starts over when the wait moves into or out of the person\'s choice or a shared daemon kept', () => {
    expect(noteUpdateWait('devbox', 'held', 'autofix is off', 'b1', T).since).toBe(T)
    // Three days held, then the person turns autofix on and a busy host postpones it: a fresh wait.
    expect(noteUpdateWait('devbox', 'postponed', 'busy', 'b1', T + 3 * 24 * 3600_000).since).toBe(T + 3 * 24 * 3600_000)
    expect(noteUpdateWait('devbox', 'cooldown', 'tried', 'b1', T + 3 * 24 * 3600_000 + 60_000).since).toBe(T + 3 * 24 * 3600_000)
    expect(noteUpdateWait('devbox', 'shared', 'another Walnut uses it', 'b1', T + 3 * 24 * 3600_000 + 120_000).since).toBe(T + 3 * 24 * 3600_000 + 120_000)
    expect(noteUpdateWait('devbox', 'turned-off', 'off', 'b1', T + 3 * 24 * 3600_000 + 180_000).since).toBe(T + 3 * 24 * 3600_000 + 180_000)
  })

  it('holds across reasons and a leader restart, starts over for a new build, and ends when the update lands', async () => {
    expect(noteUpdateWait('devbox', 'postponed', 'busy', 'b1', T).since).toBe(T)
    expect(noteUpdateWait('devbox', 'cooldown', 'cooldown', 'b1', T + 60_000).since).toBe(T)
    // A restart reads the clock from disk.
    await acpUpgradeHoldFlushedForTest()
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    expect(noteUpdateWait('devbox', 'postponed', 'busy', 'b1', T + 120_000).since).toBe(T)
    expect(noteUpdateWait('devbox', 'postponed', 'busy', 'b2', T + 180_000).since).toBe(T + 180_000)
    endUpdateWait('devbox')
    expect(noteUpdateWait('devbox', 'postponed', 'busy', 'b2', T + 240_000).since).toBe(T + 240_000)
  })
  // A host held by its setting can stay on an old build for long. The wait clock starts over at each
  // new build, so a separate clock must count how long the host has been behind.
  it('behind since when: one clock per host across builds and kinds, ended only when the host runs the build', () => {
    const day = 24 * 3600_000
    expect(noteUpdateWait('box-one', 'held', 'autofix is off', 'b1', T).behindSince).toBe(T)
    expect(noteUpdateWait('box-one', 'held', 'autofix is off', 'b2', T + 0.5 * day).behindSince).toBe(T)
    expect(noteUpdateWait('box-one', 'postponed', 'busy', 'b3', T + 0.9 * day).behindSince).toBe(T)
    const w = noteUpdateWait('box-one', 'no-binary', 'none for its system', 'b3', T + day)
    expect(w.since).toBe(T + 0.9 * day)
    expect(w.behindSince).toBe(T)
    expect(updateBehindIsLong(w, T + day)).toBe(true)
    expect(updateBehindIsLong(w, T + BEHIND_HEALTH_MS - 1)).toBe(false)
    // A host whose name starts another's keeps its own clock.
    expect(noteUpdateWait('home', 'held', 'autofix is off', 'b3', T + day).behindSince).toBe(T + day)
    endUpdateWait('box-one')
    expect(noteUpdateWait('box-one', 'held', 'autofix is off', 'b4', T + 2 * day).behindSince).toBe(T + 2 * day)
    expect(noteUpdateWait('home', 'held', 'autofix is off', 'b4', T + 1.5 * day).behindSince).toBe(T + day)
    forgetUpdateWait('home')
    expect(noteUpdateWait('home', 'held', 'autofix is off', 'b4', T + 1.6 * day).behindSince).toBe(T + 1.6 * day)
  })

  // Review of the first cut: a held host's updater checks only at a reconnect; on a link steady for days the
  // clock went stale, a reconnect started it over and Health turned the item off for a day.
  it('a connected host the sweep keeps seeing keeps its behind clock over a quiet link, and across a leader restart', async () => {
    const day = 24 * 3600_000
    expect(noteUpdateWait('quiet', 'held', 'autofix is off', 'b1', T).behindSince).toBe(T)
    for (let m = 1; m <= 3 * 24; m++) keepBehindSeen('quiet', T + m * 3600_000)
    await acpUpgradeHoldFlushedForTest()
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    expect(noteUpdateWait('quiet', 'held', 'autofix is off', 'b2', T + 3 * day + 60_000).behindSince).toBe(T)
    // No clock: the sweep makes none.
    keepBehindSeen('none', T)
    expect(noteUpdateWait('none', 'held', 'autofix is off', 'b2', T + 60_000).behindSince).toBe(T + 60_000)
  })

  it('class guard: every kind of wait in the source starts and keeps the behind clock', () => {
    const kinds = Object.keys(WAIT_CLOCKS) as DaemonUpdateWaitKind[]
    kinds.forEach((kind, i) => expect(noteUpdateWait('every', kind, 'why', `b${i}`, T + i * 60_000).behindSince).toBe(T))
  })

  // 2026-12-08: newdev's swap landed the current build at 08:08, but the reconnect after a swap makes no
  // update decision, so nothing ended the wait; the deploy at 09:05 found the clock from the day before and
  // raised "behind for over a day" on a host updated an hour earlier.
  describe('the build a host settles on ends its wait, whatever path put it there', () => {
    const day = 24 * 3600_000
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); _forgetRunningBuildsForTest() })
    afterEach(() => { vi.useRealTimers() })

    it('the build this server would put there, still serving after the stay, ends the wait and the behind clock', () => {
      noteRunningBuild('swapbox', 'a0', 'b1')
      expect(noteUpdateWait('swapbox', 'postponed', 'busy', 'b1', T).behindSince).toBe(T)
      expect(noteUpdateWait('swapbox', 'recent', 'started a while ago', 'b1', T + 0.9 * day).behindSince).toBe(T)
      noteRunningBuild('swapbox', 'b1', 'b1')
      // A reconnect of the same build does not push the settle back.
      vi.advanceTimersByTime(RUN_SETTLE_MS - 60_000)
      noteRunningBuild('swapbox', 'b1', 'b1')
      vi.advanceTimersByTime(60_000)
      const w = noteUpdateWait('swapbox', 'recent', 'started a while ago', 'b2', T + day + 3600_000)
      expect(w.behindSince).toBe(T + day + 3600_000)
      expect(updateBehindIsLong(w, T + day + 3600_000)).toBe(false)
    })

    it('a build that answers and is rolled back before the stay keeps the count going (review: a host failing every update must still reach Health)', () => {
      noteRunningBuild('flakybox', 'a0', 'b1')
      expect(noteUpdateWait('flakybox', 'postponed', 'busy', 'b1', T).behindSince).toBe(T)
      noteRunningBuild('flakybox', 'b1', 'b1')
      vi.advanceTimersByTime(5 * 60_000)
      noteRunningBuild('flakybox', 'a0', 'b1')
      vi.advanceTimersByTime(2 * RUN_SETTLE_MS)
      expect(noteUpdateWait('flakybox', 'cooldown', 'waits for its cooldown', 'b1', T + 0.5 * day).behindSince).toBe(T)
      const w = noteUpdateWait('flakybox', 'gave-up', 'failed too often', 'b1', T + day)
      expect(w.behindSince).toBe(T)
      expect(updateBehindIsLong(w, T + day)).toBe(true)
    })

    it('a newer build than the one the behind clock counts for starts it over once it stays (a deploy landed during the swap)', () => {
      noteRunningBuild('racebox', 'a0', 'b1')
      expect(noteUpdateWait('racebox', 'postponed', 'busy', 'b1', T).behindSince).toBe(T)
      // The swap put b1 there, but b2 was deployed meanwhile.
      noteRunningBuild('racebox', 'b1', 'b2')
      // Before it stays, the oldest clock still counts.
      expect(noteUpdateWait('racebox', 'recent', 'started a while ago', 'b2', T + 0.5 * day).behindSince).toBe(T)
      vi.advanceTimersByTime(RUN_SETTLE_MS)
      expect(noteUpdateWait('racebox', 'recent', 'started a while ago', 'b2', T + day).behindSince).toBe(T + 0.5 * day)
    })

    it('a leader restart keeps the clock of a host still on the same build, and takes on one written before builds were known', async () => {
      // An older Walnut's clock (no build in its key): the first hello takes it on for the build running.
      expect(noteUpdateWait('heldbox', 'held', 'autofix is off', 'b1', T).behindSince).toBe(T)
      noteRunningBuild('heldbox', 'a0', 'b1')
      vi.advanceTimersByTime(RUN_SETTLE_MS)
      expect(noteUpdateWait('heldbox', 'held', 'autofix is off', 'b2', T + 0.5 * day).behindSince).toBe(T)
      await acpUpgradeHoldFlushedForTest()
      setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
      _forgetRunningBuildsForTest()
      // Before the new process's first hello, and after it settles: the same clock.
      expect(noteUpdateWait('heldbox', 'held', 'autofix is off', 'b3', T + 0.6 * day).behindSince).toBe(T)
      noteRunningBuild('heldbox', 'a0', 'b3')
      vi.advanceTimersByTime(RUN_SETTLE_MS)
      expect(updateBehindIsLong(noteUpdateWait('heldbox', 'held', 'autofix is off', 'b3', T + day), T + day)).toBe(true)
      // The host was updated while the leader was down: its next hello says so, and it stays.
      _forgetRunningBuildsForTest()
      noteRunningBuild('heldbox', 'b2', 'b3')
      vi.advanceTimersByTime(RUN_SETTLE_MS)
      expect(noteUpdateWait('heldbox', 'held', 'autofix is off', 'b3', T + 1.1 * day).behindSince).toBe(T + 1.1 * day)
    })
  })

  // Class guard: every hello the connection parses tells the wait which build runs, or a new connect path
  // brings the stale behind clock back.
  it('class guard: every place that reads the build from a daemon hello notes it (noteRunningBuild)', () => {
    const src = fs.readFileSync(path.join(SRC, 'daemon-connection.ts'), 'utf8')
    const reads = src.match(/this\._daemonVersion = typeof res\.version/g) ?? []
    // The build in the update's own terms: with a one-service host's walnut file that differs, that too (runningKeyOf);
    // `runningNow` is the hello's version kept for a note made once this leader's own build is read.
    const notes = src.match(/noteRunningBuild\(this\.hostKey, (?:runningKeyOf\()?(?:this\._daemonVersion|runningNow)\b/g) ?? []
    expect(reads.length).toBeGreaterThan(0)
    expect(notes.length).toBe(reads.length)
  })

  it('a host not seen waiting for a day (away) starts its behind clock over', () => {
    const day = 24 * 3600_000
    expect(noteUpdateWait('laptop', 'held', 'autofix is off', 'b1', T).behindSince).toBe(T)
    expect(noteUpdateWait('laptop', 'held', 'autofix is off', 'b1', T + 0.9 * day).behindSince).toBe(T)
    expect(noteUpdateWait('laptop', 'postponed', 'busy', 'b2', T + 2 * day).behindSince).toBe(T + 2 * day)
  })
})

describe('the SSH path', () => {
  let dir = ''
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-wait-ssh-')); setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json')) })
  afterEach(() => { vi.restoreAllMocks(); setAcpUpgradeHoldFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }) })

  type Internals = { _connected: boolean; _daemonVersion: string | null; postponeUpgrade(r: string, e: string, v: string, o?: object): void; clearUpgradeRecheck(): void }

  it('a postponed update is the host\'s wait while connected and behind; none once it runs that build', () => {
    vi.spyOn(DaemonConnection.prototype, 'linkKind', 'get').mockReturnValue('ssh')
    const c = new DaemonConnection('devbox', null)
    const x = c as unknown as Internals
    x._connected = true
    x._daemonVersion = 'build-old'
    x.postponeUpgrade('ACP turns are open', 'build-new', 'build-old', { steady: true })
    expect(c.daemonUpdateWait).toMatchObject({ kind: 'postponed', why: 'ACP turns are open', expected: 'build-new' })
    x.clearUpgradeRecheck()
    expect(c.daemonUpdateWait).toBeNull()
    x.postponeUpgrade('ACP turns are open', 'build-new', 'build-old', { steady: true })
    x._daemonVersion = 'build-new'
    expect(c.daemonUpdateWait).toBeNull()
    x._daemonVersion = 'build-old'
    x._connected = false
    expect(c.daemonUpdateWait).toBeNull()
    x.clearUpgradeRecheck()
    c.disconnect()
  })
})

describe('buildHostStatus folds the wait', () => {
  const devbox: HostDef = { hostname: 'devbox.example.test', user: 'builder', label: LABEL }
  const state = (extra: Partial<DaemonConnectState>): DaemonConnectState => ({ host: 'devbox', connected: true, phase: 'connected', phaseElapsedMs: 0, connectElapsedMs: 0, ...extra })

  it('each phase of the host network\'s updater: a wait is one plain line, anything else none', () => {
    const skips = Object.keys(SKIP_WAIT_LEADS) as NetUpdateSkip[]
    for (const phase of Object.keys(PHASE_WAITS) as NetUpdatePhase[]) {
      for (const skip of phase === 'skipped' || phase === 'held' ? skips : [undefined]) {
        const kind = waitKindOf(phase, skip)
        const w = kind && kind !== 'keep' ? wait(kind, `why of ${phase}`) : undefined
        const status = buildHostStatus('devbox', devbox, state(w ? { daemonUpdateWait: w } : {}))
        if (w) expect(status.warnings).toEqual([daemonUpdateWaitSentence(LABEL, w)])
        else expect(status.warnings ?? []).toEqual([])
        // A normal wait is never a failure, a hint or a phase of its own.
        expect(status.phase).toBe('connected')
        expect(status.hint).toBeUndefined()
      }
    }
  })

  it('not connected: no wait line (the link\'s own state is the thing to show)', () => {
    const status = buildHostStatus('devbox', devbox, state({ connected: false, phase: 'reconnecting', daemonUpdateWait: wait('postponed', 'busy') }))
    expect((status.warnings ?? []).some((w) => w.includes('waits'))).toBe(false)
  })

  it('a failed update and a new wait: both lines', () => {
    const status = buildHostStatus('devbox', devbox, state({ daemonUpdate: { state: 'failed', at: T, message: 'it did not start' }, daemonUpdateWait: wait('cooldown', 'tried 2 min ago') }))
    expect(status.warnings).toHaveLength(2)
  })
})
