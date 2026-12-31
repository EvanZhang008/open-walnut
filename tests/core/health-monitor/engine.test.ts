/**
 * The health monitor's minute clock end to end on a temp dir: real collector taps
 * (metrics registry, warn/error logger), real store, fake clock and fake actions.
 * Covers each action path (auto-fix then notify with recovery, fix task once per
 * alarm, the daily cap, reuse while open, mute), log spikes against a seeded
 * normal, restarts and cut-off shutdowns read from the exit trace, and a restart
 * keeping rows and state.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MinuteCollector } from '../../../src/core/health-monitor/collect.js'
import { bootAfterReboot, bootOnSameBuild, DEPLOY_TAKES_MS, plannedStopBefore, unplannedRestart, FIX_TASKS_PER_DAY, HealthMonitor, INVESTIGATION_FIX_TASKS_PER_DAY, isInvestigation, type FixTaskInput, type TellTaskInput } from '../../../src/core/health-monitor/engine.js'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'
import { BUILTIN_ALARMS, setCustomAlarms } from '../../../src/core/health-monitor/alarms.js'
import { customAlarmDefs } from '../../../src/core/health-monitor/custom-metrics.js'
import { DAY_MS, hourStart, logDef, signatureId } from '../../../src/core/health-monitor/log-alarms.js'
import { HealthStore, type ServerEvent } from '../../../src/core/health-monitor/store.js'
import { BUILTIN_ALARMS } from '../../../src/core/health-monitor/alarms.js'
import { signatureKey } from '../../../src/core/health-monitor/signature.js'
import { SHORT_HOLD_RECORD_MESSAGE, SHORT_HOLDS_CAPPED_MESSAGE, STALL_LOG_SUBSYSTEM } from '../../../src/core/stall-cause.js'
import { count } from '../../../src/core/observability/metrics.js'
import { createSubsystemLogger } from '../../../src/logging/subsystem.js'

const START = Date.parse('2026-11-08T10:00:30Z')

interface Harness {
  m: HealthMonitor
  collector: MinuteCollector
  clock: { now: number }
  fixes: FixTaskInput[]
  open: Set<string>
  autoFixes: string[]
  autoFixLabels: Array<Record<string, string> | undefined>
  /** Tasks with a live session (a tell reaches them). */
  live: Set<string>
  told: TellTaskInput[]
  reopened: TellTaskInput[]
  /** Tasks deleted: a reopen finds nothing. */
  gone: Set<string>
  notified: string[]
  recovered: string[]
  disk: { free: number; usedPct: number }
  mode: { v: 'record' | 'start' | 'off' }
  /** tellTask throws (a full host, a send that failed). */
  failTell?: boolean
  /** The next auto-fixes end when the test says so. */
  slowFix?: Promise<{ ok: boolean; detail: string }>
  /** The next fix tasks open when the test says so. */
  slowOpen?: Promise<void>
}

let dir: string
let harnesses: Harness[] = []

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'health-monitor-'))
})

afterEach(async () => {
  for (const h of harnesses) { h.m.stop(); await h.m.flushed() }
  harnesses = []
  await fs.rm(dir, { recursive: true, force: true })
})

async function harness(opts: { pid?: number; exitTrace?: string; now?: number; build?: string | null; lastPlannedStop?: { reason: string; pid: number; takenAt: number; build?: string } | null; machineBootAt?: number; actsOn?: boolean; actWaitMs?: number } = {}): Promise<Harness> {
  const clock = { now: opts.now ?? START }
  const disk = { free: 200, usedPct: 40 }
  const GiB = 1024 ** 3
  const collector = new MinuteCollector({
    dataDir: dir,
    // blocks/bfree/bavail of 1 GiB each: free GB and used % as the test sets them
    statfs: async () => {
      const total = 1000
      const avail = disk.free
      const used = (disk.usedPct / 100) * (avail / (1 - disk.usedPct / 100))
      return { bsize: GiB, bavail: avail, bfree: avail, blocks: Math.round(used + avail) || total }
    },
    fdCount: async () => 100,
    memoryPressure: () => 'normal',
    sshCertExpiring: async () => false,
    rssBytes: () => 500 * 1024 * 1024,
  })
  const h: Harness = {
    clock, collector, disk, fixes: [], open: new Set(), autoFixes: [], autoFixLabels: [], live: new Set(), told: [], reopened: [], gone: new Set(), notified: [], recovered: [], mode: { v: 'record' },
    m: undefined as unknown as HealthMonitor,
  }
  let n = 0
  h.m = new HealthMonitor({
    store: new HealthStore(dir),
    collector,
    pid: opts.pid ?? 4242,
    build: opts.build,
    now: () => clock.now,
    exitTraceFile: opts.exitTrace ?? null,
    ...(opts.lastPlannedStop !== undefined ? { lastPlannedStop: async () => opts.lastPlannedStop ?? null } : {}),
    ...(opts.machineBootAt !== undefined ? { machineBootAt: () => opts.machineBootAt ?? null } : {}),
    ...(opts.actsOn === false ? { actsOn: () => false } : {}),
    ...(opts.actWaitMs !== undefined ? { actWaitMs: opts.actWaitMs } : {}),
    fixMode: async () => h.mode.v,
    autoFix: async (id, labels) => { h.autoFixes.push(id); h.autoFixLabels.push(labels); if (h.slowFix) return h.slowFix; return { ok: true, detail: `${id} ran` } },
    openFixTask: async (input) => {
      if (h.slowOpen) await h.slowOpen
      h.fixes.push(input); const id = `task-${++n}`; h.open.add(id)
      if (input.mode === 'start') h.live.add(id)
      return { taskId: id, started: input.mode === 'start' }
    },
    isTaskOpen: async (id) => h.open.has(id),
    taskState: async (id) => (h.open.has(id) ? { state: 'open' } : h.gone.has(id) ? { state: 'gone' } : { state: 'closed' }),
    reopenFixTask: async (input) => {
      if (h.gone.has(input.taskId)) return { delivered: false, started: false, gone: true, detail: 'gone' }
      h.reopened.push(input); h.open.add(input.taskId)
      if (input.start) h.live.add(input.taskId)
      return { delivered: false, started: input.start, detail: `reopened ${input.taskId}` }
    },
    tellTask: async (input) => {
      h.told.push(input)
      if (h.failTell) throw new Error('409 hosts_full')
      if (!h.open.has(input.taskId)) return { delivered: false, started: false, detail: 'the task is closed' }
      if (h.live.has(input.taskId)) return { delivered: true, started: false, detail: `told its task ${input.taskId}` }
      if (input.start) { h.live.add(input.taskId); return { delivered: false, started: true, detail: `started a session on its task ${input.taskId}` } }
      return { delivered: false, started: false, detail: 'no running session' }
    },
    notify: (id) => { h.notified.push(id) },
    recover: (id) => { h.recovered.push(id) },
  })
  await h.m.start({ clock: false })
  harnesses.push(h)
  return h
}

function collectorHung(h: Harness, n: number): void {
  h.collector.setGauge('session.hung', n)
}

async function minutes(h: Harness, n: number, each?: (i: number) => void): Promise<void> {
  for (let i = 0; i < n; i++) {
    each?.(i)
    h.clock.now += 60_000
    await h.m.tick()
  }
}

describe('health monitor engine', () => {
  it('a host link that keeps dropping opens ONE fix task, reused while it is open', async () => {
    const h = await harness()
    // 10 drops an hour for two hours: the reconnect runs first, for that host
    await minutes(h, 121, (i) => { if (i % 6 === 0) count('host.link.lost', 1, { host: 'devbox' }) })
    const a = h.m.alarms['host.link{host=devbox}']
    expect(a?.state).toBe('ALARM')
    expect(h.autoFixes).toEqual(['host-reconnect'])
    expect(h.autoFixLabels).toEqual([{ host: 'devbox' }])
    expect(h.fixes).toHaveLength(0)
    // still dropping after its hour of grace: one fix task
    await minutes(h, 61, (i) => { if (i % 6 === 0) count('host.link.lost', 1, { host: 'devbox' }) })
    expect(h.fixes).toHaveLength(1)
    expect(h.fixes[0].title).toContain('devbox')
    expect(h.fixes[0].brief).toContain('host.link.lost{host=devbox}')
    expect(a.fixTaskId).toBe('task-1')
    // calm for two hours: OK; then drops again: the open task is reused, no second one
    await minutes(h, 125)
    expect(h.m.alarms['host.link{host=devbox}'].state).toBe('OK')
    await minutes(h, 125 + 61, (i) => { if (i % 6 === 0) count('host.link.lost', 1, { host: 'devbox' }) })
    expect(h.m.alarms['host.link{host=devbox}'].state).toBe('ALARM')
    expect(h.fixes).toHaveLength(1)
    expect(h.m.alarms['host.link{host=devbox}'].actions.find((x) => x.kind === 'fix-task')?.detail).toContain('still open')
    // its task finished; calm, then drops again: that host's task is reopened, still no second one
    h.open.delete('task-1')
    await minutes(h, 125)
    await minutes(h, 125 + 61, (i) => { if (i % 6 === 0) count('host.link.lost', 1, { host: 'devbox' }) })
    expect(h.m.alarms['host.link{host=devbox}'].state).toBe('ALARM')
    expect(h.fixes).toHaveLength(1)
    expect(h.reopened.map((r) => r.taskId)).toEqual(['task-1'])
    expect(h.reopened[0]!.text).toContain('host.link{host=devbox}')
  })

  describe('an action that takes long never holds the ticks', () => {
    it('sampling and the other alarms go on while an auto-fix runs, no second one starts, and its result is recorded when it ends', async () => {
      const h = await harness({ actWaitMs: 1 })
      let end!: (r: { ok: boolean; detail: string }) => void
      h.slowFix = new Promise((resolve) => { end = resolve })
      h.disk.free = 20
      h.disk.usedPct = 96
      await minutes(h, 16)
      expect(h.m.alarms['disk.free'].state).toBe('ALARM')
      const rows = h.m.minuteRows.length
      collectorHung(h, 3)
      await minutes(h, 16)
      expect(h.m.minuteRows.length).toBe(rows + 16)
      expect(h.m.alarms['session.hung'].state).toBe('ALARM')
      expect(h.autoFixes).toEqual(['disk-sweep'])
      expect(h.m.alarms['disk.free'].actions).toEqual([])
      end({ ok: true, detail: 'freed 3 GB' })
      await vi.waitFor(() => expect(h.m.alarms['disk.free'].actions).toMatchObject([{ kind: 'auto-fix', ok: true, detail: 'freed 3 GB' }]))
      // It ended between ticks, so it saved its own record.
      await vi.waitFor(async () => {
        await h.m.flushed()
        expect((await new HealthStore(dir).loadState()).alarms['disk.free'].actions).toMatchObject([{ kind: 'auto-fix', ok: true }])
      })
    })

    it('an auto-fix that outlasts its grace counts as failed, and the alarm still reaches its fix task', async () => {
      const h = await harness({ actWaitMs: 1 })
      let end!: (r: { ok: boolean; detail: string }) => void
      h.slowFix = new Promise((resolve) => { end = resolve })
      h.disk.free = 20
      h.disk.usedPct = 96
      await minutes(h, 50)
      expect(h.m.alarms['disk.free'].actions[0]).toMatchObject({ kind: 'auto-fix', ok: false, detail: 'disk-sweep was still running after 30 minutes' })
      await vi.waitFor(() => expect(h.fixes.map((f) => f.alarmId)).toEqual(['disk.free']))
      expect(h.autoFixes).toEqual(['disk-sweep'])
      end({ ok: true, detail: 'freed 3 GB' })
      await vi.waitFor(() => expect(h.m.alarms['disk.free'].actions.filter((a) => a.kind === 'auto-fix')).toMatchObject([{ ok: true, detail: 'freed 3 GB' }]))
    })

    it('time this machine slept is no part of an auto-fix\'s grace, nor of the wait after it', async () => {
      const h = await harness({ actWaitMs: 1 })
      let slept = 0
      __resetSleepLedgerForTest({ now: () => h.clock.now, monoNow: () => h.clock.now - slept })
      try {
        const machineSleeps = async (min: number) => { slept += min * 60_000; h.clock.now += min * 60_000; await minutes(h, 1) }
        let end!: (r: { ok: boolean; detail: string }) => void
        h.slowFix = new Promise((resolve) => { end = resolve })
        h.disk.free = 20
        h.disk.usedPct = 96
        await minutes(h, 20)
        expect(h.autoFixes).toEqual(['disk-sweep'])
        await machineSleeps(45)
        await minutes(h, 5)
        expect(h.m.alarms['disk.free'].actions).toEqual([])
        end({ ok: true, detail: 'freed 3 GB' })
        await vi.waitFor(() => expect(h.m.alarms['disk.free'].actions).toMatchObject([{ kind: 'auto-fix', ok: true }]))
        await minutes(h, 5)
        expect(h.fixes).toEqual([])
        await minutes(h, 20)
        await vi.waitFor(() => expect(h.fixes.map((f) => f.alarmId)).toEqual(['disk.free']))
      } finally { __resetSleepLedgerForTest() }
    })

    it('a slow fix task holds no tick, opens once, and the next alarm waits its turn behind it', async () => {
      const h = await harness({ actWaitMs: 1 })
      let open!: () => void
      h.slowOpen = new Promise<void>((resolve) => { open = resolve })
      h.disk.free = 20
      h.disk.usedPct = 96
      await minutes(h, 50)
      const rows = h.m.minuteRows.length
      collectorHung(h, 3)
      await minutes(h, 16)
      expect(h.m.minuteRows.length).toBe(rows + 16)
      expect(h.fixes).toHaveLength(0)
      open()
      await vi.waitFor(() => expect(h.fixes.map((f) => f.alarmId)).toEqual(['disk.free', 'session.hung']))
    })

    it('an alarm that clears while its step runs still retires its card and tells its task; one that clears while queued does nothing', async () => {
      const h = await harness({ actWaitMs: 1 })
      h.mode.v = 'start'
      let open!: () => void
      h.slowOpen = new Promise<void>((resolve) => { open = resolve })
      collectorHung(h, 3)
      await minutes(h, 16)
      h.disk.free = 20
      h.disk.usedPct = 96
      await minutes(h, 50)
      expect(h.m.alarms['disk.free'].state).toBe('ALARM')
      collectorHung(h, 0)
      h.disk.free = 200
      h.disk.usedPct = 40
      await minutes(h, 30)
      expect(h.m.alarms['session.hung'].state).toBe('OK')
      expect(h.m.alarms['disk.free'].state).toBe('OK')
      open()
      await vi.waitFor(() => expect(h.told.map((t) => [t.taskId, t.start])).toEqual([['task-1', false]]))
      await minutes(h, 2)
      expect(h.fixes.map((f) => f.alarmId)).toEqual(['session.hung'])
      expect(h.notified).toEqual([])
    })

    it('an alarm that rings again while its old auto-fix runs gets the whole grace, then a fix of its own', async () => {
      const h = await harness({ actWaitMs: 1 })
      let end!: (r: { ok: boolean; detail: string }) => void
      h.slowFix = new Promise((resolve) => { end = resolve })
      const low = (on: boolean) => { h.disk.free = on ? 20 : 200; h.disk.usedPct = on ? 96 : 40 }
      low(true)
      await minutes(h, 16)
      low(false)
      await minutes(h, 90)
      expect(h.m.alarms['disk.free'].state).toBe('OK')
      low(true)
      await minutes(h, 20)
      expect(h.m.alarms['disk.free'].state).toBe('ALARM')
      expect(h.m.alarms['disk.free'].actions).toEqual([])
      expect(h.autoFixes).toEqual(['disk-sweep'])
      h.slowFix = undefined
      end({ ok: false, detail: 'the old one' })
      await new Promise((resolve) => setImmediate(resolve))
      await minutes(h, 1)
      expect(h.autoFixes).toEqual(['disk-sweep', 'disk-sweep'])
      await vi.waitFor(() => expect(h.m.alarms['disk.free'].actions).toMatchObject([{ kind: 'auto-fix', ok: true, detail: 'disk-sweep ran' }]))
    })
  })

  it('disk: the auto-fix runs first; after its grace the user gets the card AND a task is filed to free space', async () => {
    const h = await harness()
    h.disk.free = 20
    h.disk.usedPct = 96
    await minutes(h, 16)
    expect(h.m.alarms['disk.free'].state).toBe('ALARM')
    expect(h.autoFixes).toEqual(['disk-sweep'])
    expect(h.notified).toEqual([])
    expect(h.fixes).toHaveLength(0)
    await minutes(h, 31)
    expect(h.notified).toEqual(['disk.free'])
    // 2026-11-16: a card alone left a 30 GB alarm ringing for 30 hours while the disk filled to 99%
    expect(h.fixes.map((f) => f.alarmId)).toEqual(['disk.free'])
    expect(h.autoFixes).toEqual(['disk-sweep'])
    // still ringing: neither the card nor the task repeats
    await minutes(h, 60)
    expect(h.notified).toEqual(['disk.free'])
    expect(h.fixes).toHaveLength(1)
    h.disk.free = 80
    h.disk.usedPct = 70
    await minutes(h, 6)
    expect(h.m.alarms['disk.free'].state).toBe('OK')
    expect(h.recovered).toEqual(['disk.free'])
  })

  it('disk: an owner task that is closed is reopened for it, beside the card; a deleted one hands over to a fix task', async () => {
    const h = await harness()
    h.m.setOverride('disk.free', { ownerTask: 'owner-closed' }, 'task:lead')
    h.disk.free = 20
    h.disk.usedPct = 96
    await minutes(h, 50)
    expect(h.m.alarms['disk.free'].state).toBe('ALARM')
    expect(h.reopened.map((r) => r.taskId)).toEqual(['owner-closed'])
    expect(h.reopened[0]!.text).toMatch(/^Reopened: .* this task owns is in ALARM/)
    expect(h.reopened[0]!.text).toContain('Reading now')
    expect(h.notified).toEqual(['disk.free'])
    expect(h.fixes).toHaveLength(0)
    // The owner is deleted: only then a fix task.
    const g = await harness()
    g.gone.add('owner-deleted')
    g.m.setOverride('disk.free', { ownerTask: 'owner-deleted' }, 'task:lead')
    g.disk.free = 20
    g.disk.usedPct = 96
    await minutes(g, 50)
    expect(g.reopened).toHaveLength(0)
    expect(g.fixes.map((f) => f.alarmId)).toEqual(['disk.free'])
  })

  it('no built-in alarm only posts a card: every alarm that acts files a task an agent works on', () => {
    // A card waits for the user, who may be away for a day; the problem keeps growing meanwhile.
    // An alarm the user should also see sets `card: true` beside `then: 'fix-task'`.
    const notifyOnly = BUILTIN_ALARMS.filter((d) => d.action.then === 'notify').map((d) => d.id)
    expect(notifyOnly).toEqual([])
  })

  it('a muted alarm evaluates but does nothing; a lower threshold through an override fires', async () => {
    const h = await harness()
    h.m.setOverride('disk.free', { mutedUntil: START + 3 * 3_600_000 }, 'human')
    h.disk.free = 20
    h.disk.usedPct = 96
    await minutes(h, 16)
    expect(h.m.alarms['disk.free'].state).toBe('ALARM')
    expect(h.autoFixes).toEqual([])
    h.m.setOverride('disk.free', { mutedUntil: null, threshold: 10 }, 'task:abc')
    await minutes(h, 2)
    expect(h.m.alarms['disk.free'].state).toBe('OK')
    expect(h.m.overrides['disk.free']).toMatchObject({ threshold: 10, by: 'task:abc' })
  })

  it('a kind of log line far above its normal raises a log spike with its own fix task', async () => {
    const sig = signatureKey('session', 'gateway relay refused')
    // three earlier days: 10 at this hour
    const hours: Record<string, Record<string, number>> = {}
    for (let d = 1; d <= 3; d++) hours[String(hourStart(START + 30 * 60_000) - d * DAY_MS)] = { [signatureId(sig)]: 10 }
    const meta = { [signatureId(sig)]: { sig, level: 'warn', sample: 'session: gateway relay refused', lastAt: START - DAY_MS } }
    await fs.writeFile(path.join(dir, 'log-hours.json'), JSON.stringify({ version: 1, hours, meta }))
    const h = await harness()
    const logger = createSubsystemLogger('session')
    // 3 a minute through the real logger: 90 in half an hour, normal 10, alarm at 50
    await minutes(h, 30, () => { for (let k = 0; k < 3; k++) logger.warn('gateway relay refused', { n: k }) })
    const id = `log.spike:${signatureId(sig)}`
    expect(h.m.alarms[id]?.state).toBe('ALARM')
    expect(h.m.alarms[id].signature).toBe(sig)
    expect(h.fixes.map((f) => f.alarmId)).toContain(id)
    expect(h.fixes.find((f) => f.alarmId === id)!.brief).toContain('gateway relay refused')
    // a kind with no normal yet never alarms
    expect(Object.values(h.m.alarms).filter((a) => a.signature && a.signature !== sig)).toEqual([])
    // stored by the short id, with the kind in meta
    h.m.stop()
    await h.m.flushed()
    harnesses = harnesses.filter((x) => x !== h)
    const saved = JSON.parse(await fs.readFile(path.join(dir, 'log-hours.json'), 'utf-8'))
    const thisHour = saved.hours[String(hourStart(START + 30 * 60_000))]
    expect(thisHour[signatureId(sig)]).toBe(90)
    expect(saved.meta[signatureId(sig)].sig).toBe(sig)
  })

  it('at most FIX_TASKS_PER_DAY new fix tasks a day; the rest wait and say so', async () => {
    const h = await harness()
    const hosts = Array.from({ length: FIX_TASKS_PER_DAY + 2 }, (_, i) => `h${i}`)
    // past each host's reconnect and its hour of grace
    await minutes(h, 182, (i) => { if (i % 5 === 0) for (const host of hosts) count('host.link.lost', 1, { host }) })
    expect(h.fixes).toHaveLength(FIX_TASKS_PER_DAY)
    const waiting = hosts.map((x) => h.m.alarms[`host.link{host=${x}}`]).filter((a) => a.actions.some((x) => x.kind === 'fix-task' && !x.ok))
    expect(waiting).toHaveLength(2)
    expect(waiting[0].actions.find((x) => x.kind === 'fix-task')!.detail).toContain('waiting')
  })

  it('a day of log-alarm and background-error fix tasks never uses up the disk alarm\'s room', async () => {
    // 2026-11-20: five log spikes filled one shared cap; the disk alarm rang 23:09 to 08:44
    // with no fix task while the Mac fell to 21 GB.
    const fixes = [
      ...Array.from({ length: INVESTIGATION_FIX_TASKS_PER_DAY - 1 }, (_, i) => ({ at: START - (i + 1) * 3_600_000, alarmId: `log.spike:k${i}`, taskId: `spike-${i}` })),
      { at: START - 600_000, alarmId: 'health.errors{category=sessions}', taskId: 'errors-1' },
    ]
    await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({ version: 1, alarms: {}, overrides: {}, events: [], fixes }))
    const h = await harness()
    h.disk.free = 20
    h.disk.usedPct = 96
    await minutes(h, 50)
    expect(h.m.alarms['disk.free'].state).toBe('ALARM')
    expect(h.fixes.map((f) => f.alarmId)).toEqual(['disk.free'])
    expect(h.m.fixesToday).toBe(INVESTIGATION_FIX_TASKS_PER_DAY + 1)
  })

  it('investigations have their own daily cap: a full day of them makes a new log alarm wait, not a built-in one', async () => {
    const fixes = Array.from({ length: INVESTIGATION_FIX_TASKS_PER_DAY }, (_, i) => ({ at: START - (i + 1) * 3_600_000, alarmId: `log.chronic:k${i}`, taskId: `c-${i}` }))
    await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({ version: 1, alarms: {}, overrides: {}, events: [], fixes }))
    const sig = signatureKey('session', 'gateway relay refused')
    const hours: Record<string, Record<string, number>> = {}
    for (let d = 1; d <= 3; d++) hours[String(hourStart(START + 30 * 60_000) - d * DAY_MS)] = { [signatureId(sig)]: 10 }
    const meta = { [signatureId(sig)]: { sig, level: 'warn', sample: 'session: gateway relay refused', lastAt: START - DAY_MS } }
    await fs.writeFile(path.join(dir, 'log-hours.json'), JSON.stringify({ version: 1, hours, meta }))
    const h = await harness()
    const logger = createSubsystemLogger('session')
    await minutes(h, 30, () => { for (let k = 0; k < 3; k++) logger.warn('gateway relay refused', { n: k }) })
    const spike = h.m.alarms[`log.spike:${signatureId(sig)}`]
    expect(spike?.state).toBe('ALARM')
    expect(h.fixes).toHaveLength(0)
    expect(spike.actions.find((a) => a.kind === 'fix-task')).toMatchObject({ ok: false, detail: expect.stringContaining('waiting') })
  })

  it('every built-in alarm counts in the built-in pool, every log alarm in the investigations pool', () => {
    // A new built-in alarm must never land in the pool that log spikes can fill; only Walnut
    // Health's own errors (one investigation per category) are an investigation by design.
    expect(BUILTIN_ALARMS.filter((d) => isInvestigation(d.id)).map((d) => d.id)).toEqual(['health.errors'])
    expect(isInvestigation('disk.free')).toBe(false)
    for (const kind of ['spike', 'chronic'] as const) {
      const def = logDef(kind, signatureKey('session', 'x'), 'warn')
      expect(isInvestigation(def.id)).toBe(true)
      expect(isInvestigation(`${def.id}:${signatureId(signatureKey('session', 'x'))}`)).toBe(true)
    }
    expect(isInvestigation('health.errors{category=sessions}')).toBe(true)
  })

  it('fix tasks off: the alarm shows, nothing is filed; turned back on, the alarm still ringing gets its task', async () => {
    const h = await harness()
    h.mode.v = 'off'
    await minutes(h, 182, (i) => { if (i % 5 === 0) count('host.link.lost', 1, { host: 'x' }) })
    expect(h.m.alarms['host.link{host=x}'].state).toBe('ALARM')
    expect(h.fixes).toHaveLength(0)
    h.mode.v = 'record'
    await minutes(h, 31, (i) => { if (i % 5 === 0) count('host.link.lost', 1, { host: 'x' }) })
    expect(h.m.alarms['host.link{host=x}'].state).toBe('ALARM')
    expect(h.fixes.map((f) => f.alarmId)).toEqual(['host.link{host=x}'])
  })

  it("an alarm turned off stays off for an instance given only its own threshold", async () => {
    const h = await harness()
    h.m.setOverride('host.link', { enabled: false }, 'human')
    h.m.setOverride('host.link{host=y}', { threshold: 2 }, 'human')
    await minutes(h, 121, (i) => { if (i % 5 === 0) count('host.link.lost', 1, { host: 'y' }) })
    expect(h.m.alarms['host.link{host=y}'].state).toBe('ALARM')
    expect(h.fixes).toHaveLength(0)
    // a mute on the alarm holds the instance the same way
    h.m.setOverride('host.link', { enabled: true, mutedUntil: h.clock.now + 3_600_000 }, 'human')
    await minutes(h, 5, (i) => { if (i % 5 === 0) count('host.link.lost', 1, { host: 'y' }) })
    expect(h.fixes).toHaveLength(0)
  })

  it('old log alarms back to OK never use up the room for a new one, and are forgotten once their fix task closed', async () => {
    const old = START - 10 * DAY_MS
    const alarms: Record<string, unknown> = {}
    for (let i = 0; i < 70; i++) {
      const id = `log.spike:old${i}`
      alarms[id] = { id, defId: 'log.spike', state: 'OK', since: old, value: 0, evaluatedAt: old, history: [], actions: [], signature: `old: kind ${i}`, fixTaskId: `closed-${i}` }
    }
    await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({ version: 1, alarms, overrides: {}, events: [], fixes: [] }))
    const logger = createSubsystemLogger('session')
    // a new kind on three recorded days without it (a zero normal): 30 in an hour rings
    const sig = signatureKey('session', 'brand new failure')
    const hours: Record<string, Record<string, number>> = {}
    for (let d = 1; d <= 3; d++) hours[String(hourStart(START + 30 * 60_000) - d * DAY_MS)] = {}
    await fs.writeFile(path.join(dir, 'log-hours.json'), JSON.stringify({ version: 1, hours, meta: {} }))
    const h2 = await harness()
    await minutes(h2, 20, () => { for (let k = 0; k < 3; k++) logger.error('brand new failure') })
    expect(h2.m.alarms[`log.spike:${signatureId(sig)}`]?.state).toBe('ALARM')
    expect(h2.fixes.map((f) => f.alarmId)).toContain(`log.spike:${signatureId(sig)}`)
    // the hourly pass forgets the old ones (their fix tasks are closed)
    await minutes(h2, 45)
    expect(Object.keys(h2.m.alarms).filter((id) => id.startsWith('log.spike:old'))).toEqual([])
  })

  it('a log alarm forgotten after it cleared still goes back to its task when the line spikes again', async () => {
    const sig = signatureKey('session', 'relay dropped a frame')
    const id = `log.spike:${signatureId(sig)}`
    // Its alarm record is gone (forgotten a week after it cleared); its last fix task is kept.
    await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({
      version: 1, alarms: {}, overrides: {}, events: [], fixes: [],
      lastFix: { [id]: { taskId: 'old-fix', at: START - 9 * DAY_MS, value: 41 } },
    }))
    const hours: Record<string, Record<string, number>> = {}
    for (let d = 1; d <= 3; d++) hours[String(hourStart(START + 30 * 60_000) - d * DAY_MS)] = {}
    await fs.writeFile(path.join(dir, 'log-hours.json'), JSON.stringify({ version: 1, hours, meta: {} }))
    const h = await harness()
    const logger = createSubsystemLogger('session')
    await minutes(h, 20, () => { for (let k = 0; k < 3; k++) logger.error('relay dropped a frame') })
    expect(h.m.alarms[id]?.state).toBe('ALARM')
    expect(h.fixes.map((f) => f.alarmId)).not.toContain(id)
    expect(h.reopened.map((r) => r.taskId)).toEqual(['old-fix'])
    expect(h.reopened[0]!.text).toMatch(/: 41\b/)
  })

  it('a kind of line another alarm judges (logLines) never raises a log alarm; one raised before goes back to OK', async () => {
    // 2026-11-16: 30 "probe late" lines an hour against a normal of 4 rang the log spike
    // while the stall alarm, which judges each of those holds, read OK.
    const sig = signatureKey('web', 'event-loop blocked (probe late)')
    const owner = BUILTIN_ALARMS.find((d) => d.logLines?.includes(sig))
    expect(owner?.id).toBe('eventloop.stall')
    const fresh = signatureKey('session', 'gateway relay refused')
    const hours: Record<string, Record<string, number>> = {}
    for (let d = 1; d <= 3; d++) hours[String(hourStart(START + 30 * 60_000) - d * DAY_MS)] = { [signatureId(sig)]: 4, [signatureId(fresh)]: 4 }
    await fs.writeFile(path.join(dir, 'log-hours.json'), JSON.stringify({ version: 1, hours, meta: {} }))
    const spikeId = `log.spike:${signatureId(sig)}`
    const ringing = { id: spikeId, defId: 'log.spike', state: 'ALARM', since: START - 60_000, value: 30, evaluatedAt: START - 60_000, history: [], actions: [{ at: START - 60_000, kind: 'fix-task', ok: true, taskId: 'fix-1' }], signature: sig, fixTaskId: 'fix-1' }
    await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({ version: 1, alarms: { [spikeId]: ringing }, overrides: {}, events: [], fixes: [] }))
    const h = await harness()
    h.open.add('fix-1'); h.live.add('fix-1')
    const web = createSubsystemLogger('web')
    const session = createSubsystemLogger('session')
    // 3 a minute of each: 60 in 20 minutes, far above the normal of 4 (alarm at 30)
    await minutes(h, 20, () => { for (let k = 0; k < 3; k++) { web.warn('event-loop blocked (probe late)', { lateByMs: 400 }); session.warn('gateway relay refused') } })
    expect(h.m.alarms[spikeId].state).toBe('OK')
    expect(h.m.alarms[spikeId].history.at(-1)?.reason).toContain('eventloop.stall')
    expect(h.m.alarms[`log.chronic:${signatureId(sig)}`]).toBeUndefined()
    expect(h.fixes.map((f) => f.alarmId)).not.toContain(spikeId)
    // the same volume of a kind no alarm claims still rings
    expect(h.m.alarms[`log.spike:${signatureId(fresh)}`]?.state).toBe('ALARM')
  })

  it('the stall recorder\'s records of short holds, 30 in an hour with 10 more of gaps that read starved, and the line that counts the rest, raise no log alarm', async () => {
    // The short holds' hourly cap is the log spike's floor: a bad hour writes 30 records of a kind
    // whose normal is 0 (and the hours of short holds are the ones the stall alarms already judge).
    // On macOS a gap that reads starved keeps a record too, 10 an hour at most, on the same line.
    const record = signatureKey(STALL_LOG_SUBSYSTEM, SHORT_HOLD_RECORD_MESSAGE)
    const capped = signatureKey(STALL_LOG_SUBSYSTEM, SHORT_HOLDS_CAPPED_MESSAGE)
    const fresh = signatureKey('session', 'gateway relay refused')
    // three earlier days recorded at this hour with none of these lines: a normal of 0, so 30 in an hour is a spike
    const hours: Record<string, Record<string, number>> = {}
    for (let d = 1; d <= 3; d++) hours[String(hourStart(START + 30 * 60_000) - d * DAY_MS)] = {}
    await fs.writeFile(path.join(dir, 'log-hours.json'), JSON.stringify({ version: 1, hours, meta: {} }))
    const h = await harness()
    const web = createSubsystemLogger(STALL_LOG_SUBSYSTEM)
    const session = createSubsystemLogger('session')
    // one record a minute for 40 minutes, the last ten of starved gaps, then the one line for the holds past the cap; beside each, a line no alarm claims
    await minutes(h, 40, (i) => {
      web.warn(SHORT_HOLD_RECORD_MESSAGE, { holdId: `4242-${i + 1}`, gapMs: 300 + i, slice: null, ...(i >= 30 ? { reason: 'unsampled-kernel-wait-or-starved' } : {}) })
      session.warn('gateway relay refused')
    })
    web.warn(SHORT_HOLDS_CAPPED_MESSAGE, { holds: 5, longestGapMs: 610, maxPerHour: 30 })
    await minutes(h, 1)
    for (const sig of [record, capped]) {
      expect(h.m.alarms[`log.spike:${signatureId(sig)}`]?.state ?? 'none').not.toBe('ALARM')
      expect(h.m.alarms[`log.chronic:${signatureId(sig)}`]).toBeUndefined()
    }
    // the same number of a kind no alarm claims ring, and theirs is the only fix task
    expect(h.m.alarms[`log.spike:${signatureId(fresh)}`]?.state).toBe('ALARM')
    expect(h.fixes.map((f) => f.alarmId)).toEqual([`log.spike:${signatureId(fresh)}`])
    // both are the stall alarm's lines
    for (const sig of [record, capped]) expect(BUILTIN_ALARMS.find((d) => d.logLines?.includes(sig))?.id).toBe('eventloop.stall')
  })

  it('a log spike still going on stays in ALARM across a restart', async () => {
    const sig = signatureKey('session', 'gateway relay refused')
    const hours: Record<string, Record<string, number>> = {}
    for (let d = 1; d <= 3; d++) hours[String(hourStart(START + 30 * 60_000) - d * DAY_MS)] = { [signatureId(sig)]: 10 }
    const meta = { [signatureId(sig)]: { sig, level: 'warn', sample: 'x', lastAt: START - DAY_MS } }
    await fs.writeFile(path.join(dir, 'log-hours.json'), JSON.stringify({ version: 1, hours, meta }))
    const h = await harness()
    const logger = createSubsystemLogger('session')
    const id = `log.spike:${signatureId(sig)}`
    await minutes(h, 20, () => { for (let k = 0; k < 3; k++) logger.warn('gateway relay refused') })
    expect(h.m.alarms[id].state).toBe('ALARM')
    h.m.stop(); await h.m.flushed(); harnesses = harnesses.filter((x) => x !== h)
    const h2 = await harness({ now: h.clock.now, pid: 6 })
    await minutes(h2, 1, () => { for (let k = 0; k < 3; k++) logger.warn('gateway relay refused') })
    expect(h2.m.alarms[id].state).toBe('ALARM')
    expect(h2.m.alarms[id].value).toBeGreaterThanOrEqual(60)
  })

  it('a task that owns the problem hears the alarm once, instead of a new fix task; the user still gets the disk card', async () => {
    const h = await harness()
    h.open.add('owner-1'); h.live.add('owner-1')
    h.m.setOverride('disk.free', { ownerTask: 'owner-1' }, 'task:lead')
    h.m.setOverride('session.hung', { ownerTask: 'owner-1' }, 'task:lead')
    h.disk.free = 20
    h.disk.usedPct = 96
    collectorHung(h, 4)
    await minutes(h, 50)
    expect(h.m.alarms['disk.free'].state).toBe('ALARM')
    expect(h.m.alarms['session.hung'].state).toBe('ALARM')
    expect(h.fixes).toHaveLength(0)
    const toOwner = h.told.filter((t) => t.taskId === 'owner-1')
    expect(toOwner.map((t) => t.text.match(/"([^"]+)" \(([^)]+)\)/)?.[2])).toEqual(['session.hung', 'disk.free'])
    expect(toOwner[0].text).toContain('You own this problem')
    expect(h.notified).toEqual(['disk.free'])
    expect(h.m.alarms['session.hung'].fixTaskId).toBe('owner-1')
    // its owner closed: the next episode reopens the owner, never a fix task beside it
    h.open.delete('owner-1')
    collectorHung(h, 0)
    await minutes(h, 3)
    collectorHung(h, 4)
    await minutes(h, 20)
    expect(h.fixes).toHaveLength(0)
    expect(h.reopened.map((r) => r.taskId)).toEqual(['owner-1'])
  })

  it('an alarm that comes back after its fix task finished reopens that task, never a second one', async () => {
    const h = await harness()
    h.mode.v = 'start'
    collectorHung(h, 4)
    await minutes(h, 16)
    expect(h.fixes).toHaveLength(1)
    const taskId = h.m.alarms['session.hung'].fixTaskId!
    collectorHung(h, 0)
    await minutes(h, 3)
    h.open.delete(taskId); h.live.delete(taskId) // its task finished
    await minutes(h, 120)
    collectorHung(h, 7)
    await minutes(h, 16)
    expect(h.m.alarms['session.hung'].state).toBe('ALARM')
    expect(h.fixes).toHaveLength(1)
    expect(h.reopened.map((r) => [r.taskId, r.start])).toEqual([[taskId, true]])
    expect(h.reopened[0]!.text).toMatch(/^Recurred:[\s\S]*Reading now \([^)]*\): 7\b/)
    expect(h.m.alarms['session.hung'].fixTaskId).toBe(taskId)
  })

  it('a fix task filed while fix tasks only recorded is started once they start; told again on the next episode; told when OK', async () => {
    const h = await harness()
    collectorHung(h, 4)
    await minutes(h, 16)
    expect(h.fixes).toHaveLength(1)
    expect(h.told).toHaveLength(0)
    h.mode.v = 'start'
    await minutes(h, 2)
    expect(h.told.map((t) => [t.taskId, t.start])).toEqual([['task-1', true]])
    expect(h.m.alarms['session.hung'].actions.find((a) => a.kind === 'fix-task')).toMatchObject({ started: true, taskId: 'task-1' })
    await minutes(h, 5)
    expect(h.told).toHaveLength(1)
    // back to OK: the task working on it hears so, and no session is started for that
    collectorHung(h, 0)
    await minutes(h, 2)
    expect(h.m.alarms['session.hung'].state).toBe('OK')
    expect(h.told.at(-1)).toMatchObject({ taskId: 'task-1', start: false })
    expect(h.told.at(-1)!.text).toContain('back to OK')
    // a new episode an hour later: the same task, told in its session, no new one
    await minutes(h, 60)
    collectorHung(h, 4)
    await minutes(h, 16)
    expect(h.fixes).toHaveLength(1)
    expect(h.told.at(-1)).toMatchObject({ taskId: 'task-1' })
    expect(h.told.at(-1)!.text).toContain('in ALARM again')
  })

  it('a start that fails is tried again after half an hour, never every minute', async () => {
    const h = await harness()
    collectorHung(h, 4)
    await minutes(h, 16)
    h.mode.v = 'start'
    h.failTell = true
    await minutes(h, 20)
    expect(h.told).toHaveLength(1)
    expect(h.m.alarms['session.hung'].actions.find((a) => a.kind === 'fix-task')).toMatchObject({ ok: false, taskId: 'task-1' })
    h.failTell = false
    await minutes(h, 12)
    expect(h.told).toHaveLength(2)
    expect(h.m.alarms['session.hung'].actions.find((a) => a.kind === 'fix-task')).toMatchObject({ ok: true, started: true })
    expect(h.fixes).toHaveLength(1)
  })

  it('an alarm that cleared less than an hour ago must cross for one more period before it rings again', async () => {
    const h = await harness()
    const ringAfter = async (): Promise<number> => {
      for (let i = 1; i <= 30; i++) { await minutes(h, 1); if (h.m.alarms['status.mismatch']?.state === 'ALARM') return i }
      return -1
    }
    h.m.setGauge('status.mismatches', 3)
    const first = await ringAfter()
    expect(first).toBeGreaterThan(0)
    h.m.setGauge('status.mismatches', 0)
    for (let i = 0; i < 10 && h.m.alarms['status.mismatch'].state === 'ALARM'; i++) await minutes(h, 1)
    expect(h.m.alarms['status.mismatch'].state).toBe('OK')
    h.m.setGauge('status.mismatches', 3)
    const again = await ringAfter()
    expect(again).toBeGreaterThanOrEqual(first + 5)
    // long after the last clear, it rings as fast as the first time
    h.m.setGauge('status.mismatches', 0)
    for (let i = 0; i < 10 && h.m.alarms['status.mismatch'].state === 'ALARM'; i++) await minutes(h, 1)
    await minutes(h, 61)
    h.m.setGauge('status.mismatches', 3)
    expect(await ringAfter()).toBe(first)
  })

  it('a server that takes no actions still rings its alarms but does and records nothing', async () => {
    const h = await harness({ actsOn: false })
    h.mode.v = 'start'
    collectorHung(h, 4)
    h.disk.free = 20
    h.disk.usedPct = 96
    await minutes(h, 120)
    expect(h.m.alarms['session.hung'].state).toBe('ALARM')
    expect(h.m.alarms['disk.free'].state).toBe('ALARM')
    expect(h.m.alarms['session.hung'].actions).toEqual([])
    expect(h.m.alarms['disk.free'].actions).toEqual([])
    expect([h.fixes, h.autoFixes, h.told, h.notified]).toEqual([[], [], [], []])
  })

  it('a check that stops reporting is no recovery: the owner hears no OK, and the ring after it is the same episode', async () => {
    const h = await harness()
    h.open.add('owner-1'); h.live.add('owner-1')
    setCustomAlarms(customAlarmDefs([{ id: 'gate', command: 'true', alarm: { threshold: 60, minutes: 3 }, owner_task: 'owner-1' }]))
    try {
      h.m.setGauge('custom.gate', 90)
      await minutes(h, 5)
      expect(h.m.alarms['custom.gate'].state).toBe('ALARM')
      expect(h.told.map((t) => t.taskId)).toEqual(['owner-1'])
      h.m.setGauge('custom.gate', null)
      for (let i = 0; i < 10 && h.m.alarms['custom.gate'].state === 'ALARM'; i++) await minutes(h, 1)
      expect(h.m.alarms['custom.gate'].state).toBe('INSUFFICIENT_DATA')
      expect(h.told).toHaveLength(1)
      expect(h.m.alarms['custom.gate'].clearedAt).toBeUndefined()
      h.m.setGauge('custom.gate', 90)
      await minutes(h, 5)
      expect(h.m.alarms['custom.gate'].state).toBe('ALARM')
      expect(h.told).toHaveLength(1)
      expect(h.fixes).toHaveLength(0)
      // a real OK is a recovery: the owner hears it
      h.m.setGauge('custom.gate', 10)
      await minutes(h, 3)
      expect(h.m.alarms['custom.gate'].state).toBe('OK')
      expect(h.told.at(-1)!.text).toContain('back to OK')
    } finally {
      setCustomAlarms([])
    }
  })

  it('an owner that closed while its alarm rings on is reopened after the usual delay, with the reading it was told and the reading now', async () => {
    const h = await harness()
    h.open.add('owner-1'); h.live.add('owner-1')
    h.m.setOverride('session.hung', { ownerTask: 'owner-1' }, 'task:lead')
    collectorHung(h, 4)
    await minutes(h, 20)
    expect(h.told.map((t) => t.taskId)).toEqual(['owner-1'])
    h.open.delete('owner-1')
    await minutes(h, 300)
    expect(h.reopened).toHaveLength(0)
    await minutes(h, 70)
    expect(h.fixes).toHaveLength(0)
    expect(h.reopened.map((r) => r.taskId)).toEqual(['owner-1'])
    expect(h.reopened[0]!.text).toMatch(/Reading when this task last had it \(.+\): 4 .*Reading now \(.+\): 4 /s)
    expect(h.told.map((t) => t.taskId)).toEqual(['owner-1'])
  })

  it("owner_task null takes the owner off, even one the person's config names", async () => {
    const h = await harness()
    h.open.add('owner-1'); h.live.add('owner-1')
    setCustomAlarms(customAlarmDefs([{ id: 'gate', command: 'true', alarm: { threshold: 60, minutes: 3 }, owner_task: 'owner-1' }]))
    try {
      h.m.setOverride('custom.gate', { ownerTask: null }, 'human')
      h.m.setGauge('custom.gate', 90)
      await minutes(h, 5)
      expect(h.m.alarms['custom.gate'].state).toBe('ALARM')
      expect(h.told).toHaveLength(0)
      expect(h.fixes.map((f) => f.alarmId)).toEqual(['custom.gate'])
    } finally {
      setCustomAlarms([])
    }
  })

  it("the person's own metric with an alarm rings and files its fix task; taken out of the config, it goes", async () => {
    const h = await harness()
    setCustomAlarms(customAlarmDefs([{ id: 'deploy-wait', title: 'Deploy queue wait', command: 'true', unit: 'min', alarm: { comparison: '>', threshold: 60, minutes: 5 } }]))
    try {
      h.m.setGauge('custom.deploy-wait', 90)
      await minutes(h, 7)
      expect(h.m.alarms['custom.deploy-wait'].state).toBe('ALARM')
      expect(h.fixes.map((f) => f.title)).toEqual(['Fix: Deploy queue wait'])
      setCustomAlarms([])
      await minutes(h, 1)
      expect(h.m.alarms['custom.deploy-wait']).toBeUndefined()
    } finally {
      setCustomAlarms([])
    }
  })

  it('restarts and cut-off shutdowns of THIS server are counted from the exit trace; other pids are not', async () => {
    const trace = path.join(dir, 'exit.log')
    await fs.writeFile(trace, [
      `[${new Date(START - 3_600_000).toISOString()}] SERVER EXIT: shutdown bail after 7000ms pid=111`,
      `[${new Date(START - 3_500_000).toISOString()}] SERVER EXIT: shutdown bail after 7000ms pid=999`,
      `[${new Date(START - 3_400_000).toISOString()}] SERVER EXIT: code=0 pid=111 uptime=25s`,
    ].join('\n') + '\n')
    // an earlier boot of pid 111 recorded in state
    await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify({ version: 1, alarms: {}, overrides: {}, fixes: [], events: [{ kind: 'boot', at: START - 7_200_000, pid: 111 }] }))
    const h = await harness({ exitTrace: trace, pid: 222 })
    await minutes(h, 6)
    const last = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(last.v['server.restarts_24h']).toBe(2)
    expect(last.v['server.shutdown_bails_24h']).toBe(1)
    expect(h.m.alarms['server.shutdown'].state).toBe('ALARM')
    expect(h.fixes.map((f) => f.alarmId)).toContain('server.shutdown')
  })

  it('only a start on the build that already ran is an unplanned restart; deploys are not', async () => {
    // A deploy on every boot, the way the deploy queue paces them: 20 a day stays OK.
    let pid = 100
    let now = START
    const reboot = async (build: string | null) => {
      const h = await harness({ now, pid: ++pid, build })
      await minutes(h, 6)
      h.m.stop(); await h.m.flushed(); harnesses = harnesses.filter((x) => x !== h)
      now = h.clock.now + 60 * 60_000
      return h
    }
    let h = await reboot('c0@t0')
    for (let i = 1; i < 20; i++) h = await reboot(`c${i}@t${i}`)
    let row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.restarts_24h']).toBe(20)
    expect(row.v['server.deploys_24h']).toBe(20)
    expect(row.v['server.unplanned_restarts_24h']).toBe(0)
    expect(h.m.alarms['server.restarts'].state).toBe('OK')
    // The server crashes and launchd starts the same file again, twice: that is the alarm.
    h = await reboot('c19@t19')
    h = await reboot('c19@t19')
    row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.unplanned_restarts_24h']).toBe(2)
    expect(h.m.alarms['server.restarts'].state).toBe('ALARM')
    expect(h.fixes.map((f) => f.alarmId)).toContain('server.restarts')
  })

  // A machine reboot or power loss brings the server back on the same build, which looks like a crash
  // unless the machine's own boot time is checked, so such a boot must not count as an unplanned restart.
  it('a boot after the machine itself started again is a reboot, counted apart; a crash on the same machine run still counts', async () => {
    let pid = 500
    let now = START
    let machineBootAt = START - 3_600_000
    const reboot = async (build: string, machineRestarted = false) => {
      if (machineRestarted) machineBootAt = now - 90_000
      const h = await harness({ now, pid: ++pid, build, machineBootAt })
      await minutes(h, 6)
      h.m.stop(); await h.m.flushed(); harnesses = harnesses.filter((x) => x !== h)
      now = h.clock.now + 60 * 60_000
      return h
    }
    let h = await reboot('c1@t1')
    h = await reboot('c1@t1', true)
    h = await reboot('c1@t1', true)
    let row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.machine_reboots_24h']).toBe(2)
    expect(row.v['server.unplanned_restarts_24h']).toBe(0)
    expect(h.m.alarms['server.restarts'].state).toBe('OK')
    // The same machine run, the server comes back on its build twice: crashes, the alarm.
    h = await reboot('c1@t1')
    h = await reboot('c1@t1')
    row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.machine_reboots_24h']).toBe(2)
    expect(row.v['server.unplanned_restarts_24h']).toBe(2)
    expect(h.m.alarms['server.restarts'].state).toBe('ALARM')
  })

  it('bootAfterReboot: only a boot before the machine\'s start makes this one a reboot; a first boot or an unknown start never', () => {
    const boot = (pid: number, at: number) => ({ kind: 'boot' as const, at, pid })
    expect(bootAfterReboot([boot(1, 1_000)], 5_000)).toBe(true)
    expect(bootAfterReboot([boot(1, 9_000)], 5_000)).toBe(false)
    expect(bootAfterReboot([], 5_000)).toBe(false)
    expect(bootAfterReboot([boot(1, 1_000)], null)).toBe(false)
    expect(bootAfterReboot([boot(1, 1_000), { kind: 'shutdown-bail', at: 9_000, pid: 1 }], 5_000)).toBe(true)
    expect(unplannedRestart({ ...boot(2, 7_000), sameBuild: true, afterReboot: true })).toBe(false)
  })

  // 2026-11-20: two Mac app installs ended the session host a deploy's server ran under, the
  // server came back on its build under the new app, and the alarm read them as crashes.
  it('a same-build boot after a Mac app update is planned; after a deploy that did not take, or a crash, it counts', async () => {
    let pid = 300
    let now = START
    const reboot = async (build: string, stop?: string) => {
      const prev = pid
      const h = await harness({ now, pid: ++pid, build, lastPlannedStop: stop ? { reason: stop, pid: prev, takenAt: now - 5_000 } : null })
      await minutes(h, 6)
      h.m.stop(); await h.m.flushed(); harnesses = harnesses.filter((x) => x !== h)
      now = h.clock.now + 60 * 60_000
      return h
    }
    let h = await reboot('c1@t1')
    h = await reboot('c1@t1', 'app-update')
    h = await reboot('c1@t1', 'app-update')
    let row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.restarts_24h']).toBe(3)
    expect(row.v['server.unplanned_restarts_24h']).toBe(0)
    expect(h.m.alarms['server.restarts'].state).toBe('OK')
    // A deploy's stop that came back on the old build (the app's restart won): it did not take.
    h = await reboot('c1@t1', 'deploy')
    // A crash: no planned stop recorded by the server before it.
    h = await reboot('c1@t1')
    row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.unplanned_restarts_24h']).toBe(2)
    expect(h.m.alarms['server.restarts'].state).toBe('ALARM')
  })

  // 2026-11-24: a Mac app restart ended the server 13 s before a deploy's switch; the server took
  // the deploy's marker, came back on its build, and the deploy's build booted right after.
  it('a same-build boot inside a deploy\'s window is that deploy\'s when its build booted soon after; else it counts once the window is over', async () => {
    let pid = 500
    let now = START
    const boot = async (build: string, stop?: { reason: string; build?: string }, gapMs = 60 * 60_000, watchMin = 1) => {
      const prev = pid
      const h = await harness({ now, pid: ++pid, build, lastPlannedStop: stop ? { ...stop, pid: prev, takenAt: now - 3_000 } : null })
      await minutes(h, watchMin)
      h.m.stop(); await h.m.flushed(); harnesses = harnesses.filter((x) => x !== h)
      now = h.clock.now + gapMs
      return h
    }
    await boot('4aa4b361a@t1')
    // The app's restart took the deploy's marker (next build fab039c49): the old build came back,
    let h = await boot('4aa4b361a@t1', { reason: 'deploy', build: 'fab039c49' }, 10_000)
    // and while the deploy's build has not booted yet, nothing is judged.
    let row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.unplanned_restarts_24h']).toBe(0)
    // The deploy's own switch, seconds later: its build boots, so the boot between was that deploy's.
    h = await boot('fab039c49@t2', undefined, 60_000, 20)
    row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.unplanned_restarts_24h']).toBe(0)
    expect(row.v['server.deploys_24h']).toBe(2)
    // A deploy that did not take: the old build came back and the deploy's build never booted.
    h = await boot('fab039c49@t2', { reason: 'deploy', build: '1f5e04128' }, 60_000, 5)
    row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.unplanned_restarts_24h']).toBe(0) // still inside its window
    h = await boot('fab039c49@t2', undefined, 60_000, 20)
    row = h.m.minuteRows[h.m.minuteRows.length - 1]
    expect(row.v['server.unplanned_restarts_24h']).toBe(2) // the deploy that did not take, then a crash
  })

  it('a planned stop counts only for the server the last boot started, taken after that boot', () => {
    const boot = (pid: number, at: number): ServerEvent => ({ kind: 'boot', at, pid, build: 'a@1' })
    const stop = (pid: number, takenAt: number) => ({ reason: 'app-update', pid, takenAt })
    expect(plannedStopBefore([], stop(1, 5), 10)).toBeUndefined() // no boot before
    expect(plannedStopBefore([boot(1, 1)], null, 10)).toBeUndefined()
    expect(plannedStopBefore([boot(1, 1)], stop(1, 5), 10)).toBe('app-update')
    expect(plannedStopBefore([boot(1, 1), boot(2, 7)], stop(1, 5), 10)).toBeUndefined() // an older server's record: 2 crashed since
    expect(plannedStopBefore([boot(1, 6)], stop(1, 5), 10)).toBeUndefined() // taken before its boot: not this stop
    expect(plannedStopBefore([boot(1, 1)], stop(1, 50), 10)).toBe(undefined) // from the future
    expect(plannedStopBefore([boot(1, 1)], stop(0, 5), 10)).toBe('app-update') // a marker no server took, left after boot 1
    expect(plannedStopBefore([boot(1, 6)], stop(0, 5), 10)).toBeUndefined() // left before boot 1: not its stop
    expect(unplannedRestart({ ...boot(2, 7), sameBuild: true, after: 'app-update' })).toBe(false)
    expect(unplannedRestart({ ...boot(2, 7), sameBuild: true, after: 'deploy' })).toBe(true)
    expect(unplannedRestart({ ...boot(2, 7), sameBuild: true })).toBe(true)
    expect(unplannedRestart({ ...boot(2, 7), sameBuild: false, after: 'deploy' })).toBe(false)
    // A deploy's stop with its next build named: judged by whether that build booted in its window.
    const held = { ...boot(2, 1_000), sameBuild: true, after: 'deploy', afterBuild: 'fab039c49' }
    const next = (at: number, build: string): ServerEvent => ({ kind: 'boot', at, pid: 3, build })
    expect(unplannedRestart(held, [held], 2_000)).toBe(false) // not judged yet
    expect(unplannedRestart(held, [held], 1_000 + DEPLOY_TAKES_MS + 1)).toBe(true)
    expect(unplannedRestart(held, [held, next(14_000, 'fab039c49@t2')], 1_000 + DEPLOY_TAKES_MS + 1)).toBe(false)
    expect(unplannedRestart(held, [held, next(14_000, 'fab039c49ca7@t2')], 1_000 + DEPLOY_TAKES_MS + 1)).toBe(false) // spelled longer
    expect(unplannedRestart(held, [held, next(14_000, 'fab0@t2')], 1_000 + DEPLOY_TAKES_MS + 1)).toBe(true) // too short to say
    expect(unplannedRestart(held, [held, next(1_000 + DEPLOY_TAKES_MS + 5, 'fab039c49@t2')], 1_000 + DEPLOY_TAKES_MS + 10)).toBe(true) // too late: a later deploy
    expect(unplannedRestart(held, [next(500, 'fab039c49@t0'), held], 1_000 + DEPLOY_TAKES_MS + 1)).toBe(true) // before it: not its deploy
  })

  it('a boot is the same build only when the boot before it recorded that build', () => {
    const boot = (build?: string | null): ServerEvent => (build === undefined ? { kind: 'boot', at: 1, pid: 1 } : { kind: 'boot', at: 1, pid: 1, build })
    const bail: ServerEvent = { kind: 'shutdown-bail', at: 2, pid: 1 }
    expect(bootOnSameBuild([], 'a@1')).toBe(false) // first boot ever
    expect(bootOnSameBuild([boot()], 'a@1')).toBe(false) // an older Walnut's boot has no build
    expect(bootOnSameBuild([boot('a@1')], 'b@2')).toBe(false) // a deploy
    expect(bootOnSameBuild([boot('a@1')], 'a@2')).toBe(false) // a forced redeploy of one commit: new build time
    expect(bootOnSameBuild([boot('a@1'), bail], 'a@1')).toBe(true) // a respawn after a cut-off shutdown
    expect(bootOnSameBuild([boot('a@1'), boot('b@2')], 'a@1')).toBe(false) // a rollback from a new build that booted (one that died before booting reads as a restart: it was one)
    expect(bootOnSameBuild([boot(null)], null)).toBe(true) // from source, started again
  })

  it('no built-in alarm counts every boot: a restart alarm reads the unplanned count', () => {
    // Deploys restart the server by design (the deploy queue paces them); an alarm
    // on all boots asks for a fix nobody can make (2026-11-10: 16 deploys in a day).
    const restartAlarms = BUILTIN_ALARMS.filter((a) => /restart|boot|start/.test(a.metric) && a.metric.startsWith('server.'))
    expect(restartAlarms.map((a) => a.metric)).toEqual(['server.unplanned_restarts_24h'])
  })

  it('a restart in the small hours reads back every UTC day of its 26-hour window', async () => {
    const now = Date.parse('2026-11-08T01:00:30Z')
    const store = new HealthStore(dir)
    for (const t of [Date.parse('2026-11-06T23:30:00Z'), Date.parse('2026-11-07T12:00:00Z'), Date.parse('2026-11-08T00:30:00Z')]) {
      await store.appendMinute({ t, v: { x: 1 } })
    }
    const rows = await store.loadRecentMinutes(now)
    expect(rows.map((r) => new Date(r.t).toISOString().slice(0, 10))).toEqual(['2026-11-06', '2026-11-07', '2026-11-08'])
  })

  it('a restart keeps the rows, the states and the history', async () => {
    const h = await harness()
    h.disk.free = 20
    h.disk.usedPct = 96
    await minutes(h, 16)
    h.m.stop()
    await h.m.flushed()
    harnesses = harnesses.filter((x) => x !== h)
    const h2 = await harness({ now: h.clock.now, pid: 5 })
    expect(h2.m.minuteRows.length).toBeGreaterThanOrEqual(16)
    expect(h2.m.alarms['disk.free'].state).toBe('ALARM')
    expect(h2.m.alarms['disk.free'].history.at(-1)?.to).toBe('ALARM')
    // the auto-fix already ran in this episode: not again after the restart
    h2.disk.free = 20
    h2.disk.usedPct = 96
    await minutes(h2, 2)
    expect(h2.autoFixes).toEqual([])
  })
})
