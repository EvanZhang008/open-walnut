/**
 * Real data density: 90 days of 5-minute heart-rate buckets (25,920 rows) plus a
 * sleep night per day, posted in max-size calls, then read back through the
 * series and daily queries. Pins the event-loop budget: each call's synchronous
 * work stays small, recomputes drain one date per tick, and a 90-day series moves
 * at most 2000 points. The budgets are asserted on CPU time (process.cpuUsage),
 * which a loaded box cannot inflate the way it inflates wall time; wall numbers
 * are printed for the record. The first call is reported apart: it opens and
 * creates the store. The second case is the cold rebuild a source-order change
 * causes: every stored night is stale, and the next read recomputes 118 of them
 * while yielding the loop between each one. Its gaps are judged twice: on CPU time
 * (this code's work) and on the time the thread was held off a CPU by its own wait,
 * against an idle control (a hold that burns no CPU, such as a sync wait, shows only there).
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-health-perf'))

import { ingestHealthSync } from '../../../src/core/health/ingest.js'
import { closeHealthDb, destroyHealthDbFiles, getHealthDb, materializedRev } from '../../../src/core/health/db.js'
import { computeDay, computeNight, drainMaterializeQueue, pendingRecomputes } from '../../../src/core/health/materialize.js'
import { healthDaily, healthSeries, healthSleep, healthStatus } from '../../../src/core/health/queries.js'
import { HEALTH_MAX_ITEMS_PER_SYNC } from '../../../src/core/health/catalog.js'
import { updateHealthSettings } from '../../../src/core/health/settings.js'
import { APP, WATCH, bucketBatch, hrBuckets, rawBatch, watchNight } from './fixtures.js'
import { addDays } from '../../../src/core/health/day-key.js'
import { slowerBy } from '../../helpers/wall-clock-cures.js'

const DAYS = 90
const TODAY = '2026-09-21'
const NOW = Date.parse(`${TODAY}T12:00:00-04:00`)
const FIRST = addDays(TODAY, -(DAYS - 1))

afterAll(() => closeHealthDb())

/** CPU ms (user + system) spent by `fn`, and its wall ms. */
function measure<T>(fn: () => T): { value: T; cpuMs: number; wallMs: number } {
  const c0 = process.cpuUsage()
  const t0 = performance.now()
  const value = fn()
  const wallMs = performance.now() - t0
  const c = process.cpuUsage(c0)
  return { value, cpuMs: (c.user + c.system) / 1000, wallMs }
}
/**
 * This thread's time on a CPU plus its time ready but waiting for one, in ms, from the
 * scheduler's own count (/proc/thread-self/schedstat: run ns, run-queue wait ns, slices).
 * Wall time less this is the time the thread was held off a CPU by something of its own (a
 * sync wait on a lock or a file). Undefined where there is no such file (macOS).
 */
function scheduledMs(): number | undefined {
  try {
    const [run, wait] = readFileSync('/proc/thread-self/schedstat', 'utf8').split(' ').map(Number)
    return Number.isFinite(run) && Number.isFinite(wait) ? (run + wait) / 1e6 : undefined
  } catch {
    return undefined
  }
}

/**
 * A beat on every loop turn (setImmediate): how many turns other work got, and the
 * longest wall and CPU time between two of them, and the longest time between two that the
 * thread was held off a CPU by its own wait (heldMs: the wall gap less what the scheduler ran
 * it or kept it waiting for a CPU, so a loaded box taking the CPU away does not count; the wall
 * gap itself where the scheduler's count is not readable).
 */
function heartbeat(): { stop: () => { beats: number; maxGapWallMs: number; maxGapCpuMs: number; maxGapHeldMs: number } } {
  let beats = 0
  let running = true
  let lastWall = performance.now()
  let lastCpu = process.cpuUsage()
  let lastScheduled = scheduledMs()
  let maxGapWallMs = 0
  let maxGapCpuMs = 0
  let maxGapHeldMs = 0
  const beat = (): void => {
    const now = performance.now()
    const d = process.cpuUsage(lastCpu)
    const scheduled = scheduledMs()
    const gap = now - lastWall
    maxGapWallMs = Math.max(maxGapWallMs, gap)
    maxGapCpuMs = Math.max(maxGapCpuMs, (d.user + d.system) / 1000)
    maxGapHeldMs = Math.max(maxGapHeldMs, scheduled === undefined || lastScheduled === undefined ? gap : gap - (scheduled - lastScheduled))
    lastWall = now
    lastCpu = process.cpuUsage()
    lastScheduled = scheduled
    beats++
    if (running) setImmediate(beat)
  }
  setImmediate(beat)
  return {
    stop: () => {
      running = false
      return { beats, maxGapWallMs, maxGapCpuMs, maxGapHeldMs }
    },
  }
}
const pct = (xs: number[], p: number): number => {
  const sorted = [...xs].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
}

describe('health at 90 days of 5-minute heart rate', () => {
  it('ingests, materializes and reads inside the event-loop budget', async () => {
    destroyHealthDbFiles()
    const start = Date.parse(`${FIRST}T00:00:00-04:00`)
    const all = hrBuckets(start, DAYS * 288)
    const cpu: number[] = []
    const wall: number[] = []
    for (let i = 0; i < all.length; i += HEALTH_MAX_ITEMS_PER_SYNC) {
      const m = measure(() => ingestHealthSync(bucketBatch('heart_rate', all.slice(i, i + HEALTH_MAX_ITEMS_PER_SYNC)), { now: NOW }))
      expect(m.value.status).toBe(200)
      cpu.push(m.cpuMs)
      wall.push(m.wallMs)
    }
    for (let d = 1; d < DAYS; d++) {
      const date = addDays(FIRST, d)
      const m = measure(() => ingestHealthSync(rawBatch('sleep', watchNight(addDays(date, -1), date)), { now: NOW }))
      expect(m.value.status).toBe(200)
      cpu.push(m.cpuMs)
      wall.push(m.wallMs)
    }
    expect((getHealthDb().prepare('SELECT COUNT(*) AS n FROM buckets').get() as { n: number }).n).toBe(DAYS * 288)
    const [coldCpu, ...warmCpu] = cpu
    const [coldWall, ...warmWall] = wall

    const loop = monitorEventLoopDelay({ resolution: 5 })
    loop.enable()
    const queued = pendingRecomputes()
    const t0 = performance.now()
    await drainMaterializeQueue()
    const drainMs = performance.now() - t0
    loop.disable()
    const maxBlockMs = loop.max / 1e6

    // The drain runs one date per tick, so one date's recompute IS the longest
    // the loop is held. Measure each directly on CPU time.
    const stepCpu: number[] = []
    for (let d = 0; d < DAYS; d++) {
      const date = addDays(FIRST, d)
      stepCpu.push(measure(() => computeNight(date)).cpuMs, measure(() => computeDay(date)).cpuMs)
    }

    const r0 = performance.now()
    const rc0 = process.cpuUsage()
    const series = await healthSeries({ metric: 'heart_rate', from: FIRST, to: TODAY, bucket: '1h' }, NOW)
    const rc = process.cpuUsage(rc0)
    const seriesMs = performance.now() - r0
    const seriesCpuMs = (rc.user + rc.system) / 1000
    const d0 = performance.now()
    const daily = await healthDaily({ lastDays: DAYS }, NOW)
    const dailyMs = performance.now() - d0
    const s0 = performance.now()
    const sleep = await healthSleep({ lastNights: DAYS }, NOW)
    const sleepMs = performance.now() - s0

    console.log(`[health-perf] calls=${cpu.length} cold=${coldCpu.toFixed(1)}cpu/${coldWall.toFixed(1)}wall ms `
      + `warm p50=${pct(warmCpu, 0.5).toFixed(1)} p99=${pct(warmCpu, 0.99).toFixed(1)} max=${Math.max(...warmCpu).toFixed(1)} cpu ms `
      + `(wall p50=${pct(warmWall, 0.5).toFixed(1)} max=${Math.max(...warmWall).toFixed(1)}) `
      + `recomputes=${queued} drain=${drainMs.toFixed(0)}ms stepMax=${Math.max(...stepCpu).toFixed(1)}cpu ms `
      + `loopMax=${maxBlockMs.toFixed(1)}ms series=${seriesCpuMs.toFixed(1)}cpu/${seriesMs.toFixed(1)}wall ms daily90=${dailyMs.toFixed(1)}ms sleep90=${sleepMs.toFixed(1)}ms`)

    expect(series.points).toHaveLength(2000)
    expect(series.truncated).toBe(true)
    expect(series.points[series.points.length - 1].count).toBe(12 * 12)
    expect(daily.days.filter((d) => d.status === 'ok')).toHaveLength(DAYS)
    expect(sleep.nights.filter((n) => n.status === 'ok')).toHaveLength(DAYS - 1)
    expect(sleep.nights[sleep.nights.length - 1].sleepingHr).toBe(57.1)

    // Budgets on CPU time: a max-size call is one short transaction, one date's
    // recompute is small, and the cold call that creates the store stays bounded.
    expect(pct(warmCpu, 0.5)).toBeLessThan(20) // wall-clock-ok: this process's CPU time for the call (measure().cpuMs), not wall clock
    expect(pct(warmCpu, 0.99)).toBeLessThan(60) // wall-clock-ok: this process's CPU time for the call (measure().cpuMs), not wall clock
    expect(Math.max(...stepCpu)).toBeLessThan(40)
    expect(coldCpu).toBeLessThan(500) // wall-clock-ok: this process's CPU time for the call (measure().cpuMs), not wall clock
    // The 90-day series against a 9-day one, both timed per call on this machine now (slowerBy):
    // ten times the rows costs about ten times the time when the read scans its range once; a read
    // that does per-row work over the whole range again (a lost index, a scan per point) is far past 30.
    const seriesOver = (days: number) => () => healthSeries({ metric: 'heart_rate', from: addDays(TODAY, -(days - 1)), to: TODAY, bucket: '1h' }, NOW)
    expect(await slowerBy(seriesOver(DAYS / 10), seriesOver(DAYS))).toBeLessThan(30)
  }, 120_000)

  it('a cold rebuild after a source-order change yields the loop between nights', async () => {
    // Runs on the store the case above built: 90 nights and 28 baseline dates, all current.
    const currentRows = (): number =>
      (getHealthDb().prepare('SELECT COUNT(*) AS n FROM nights WHERE rev = ?').get(materializedRev()) as { n: number }).n

    /** Make every night stale with a new order, then time an idle control and the rebuild the same way. */
    const rebuild = async (order: string[]) => {
      const staleRev = materializedRev()
      updateHealthSettings({ sleepSourceOrder: order })
      expect(materializedRev()).toBe(staleRev + 1)
      expect(currentRows()).toBe(0)
      const loop = monitorEventLoopDelay({ resolution: 5 })
      loop.enable()
      const busyBeat = heartbeat()
      const t0 = performance.now()
      const sleep = await healthSleep({ lastNights: DAYS }, NOW)
      const rebuildMs = performance.now() - t0
      const busy = busyBeat.stop()
      loop.disable()
      // The idle control, right after and as long as the rebuild took (a worst gap grows with the
      // span it is the worst of): on a loaded box the loop is late even with nothing to do, and that
      // lateness is not this code's.
      const idleBeat = heartbeat()
      await new Promise((resolve) => setTimeout(resolve, Math.max(1500, rebuildMs)))
      const idle = idleBeat.stop()
      const recomputed = currentRows()
      console.log(`[health-perf] cold rebuild recomputed=${recomputed} beats=${busy.beats} wall=${rebuildMs.toFixed(0)}ms `
        + `maxWallGap=${busy.maxGapWallMs.toFixed(1)}ms maxCpuGap=${busy.maxGapCpuMs.toFixed(1)}ms maxHeldGap=${busy.maxGapHeldMs.toFixed(1)}ms loopMax=${(loop.max / 1e6).toFixed(1)}ms `
        + `idle: beats=${idle.beats} maxWallGap=${idle.maxGapWallMs.toFixed(1)}ms maxHeldGap=${idle.maxGapHeldMs.toFixed(1)}ms`)
      return { idle, busy, sleep, recomputed }
    }

    const first = await rebuild([APP.bundleId, WATCH.bundleId])
    // One recompute per loop turn: the heartbeat ran at least once per night rebuilt
    // (the 90 nights asked for and the 28-night baseline before them).
    expect(first.busy.beats).toBeGreaterThanOrEqual(DAYS + 28)
    // At most 50ms of this process's CPU between two loop turns, i.e. one night's work.
    // A loaded box cannot inflate this number.
    expect(first.busy.maxGapCpuMs).toBeLessThan(50)
    expect(first.sleep.nights.filter((n) => n.status === 'ok')).toHaveLength(DAYS - 1)
    // Every date is stored at the new rev, the empty baseline dates too.
    expect(first.recomputed).toBe(DAYS + 28)

    // CPU alone misses a hold that burns none (a sync wait on a lock or a file): the
    // time between two turns the thread was held off a CPU by its own wait (heldMs), judged
    // against the idle control's own worst over as long a span. The time a loaded box kept it
    // waiting for a CPU is the scheduler's and is left out: 2026-12-03, with 48 spinners on 48
    // CPUs, the raw wall gap of the rebuild (a thread busy on the CPU, so taken off it at every
    // slice) was 282 ms against the 1.5 s idle control's 101. A loaded box still holds the thread
    // at random (its GC helpers starved, the container's CPU quota), so a miss is measured again
    // on a fresh rebuild, best of three; a hold in the code is there every time.
    const heldOk = (r: typeof first): boolean => r.busy.maxGapHeldMs < r.idle.maxGapHeldMs + 100
    let judged = first
    for (let tries = 1; tries < 3 && !heldOk(judged); tries++) judged = await rebuild(tries % 2 ? [WATCH.bundleId, APP.bundleId] : [APP.bundleId, WATCH.bundleId])
    expect(judged.busy.maxGapHeldMs).toBeLessThan(judged.idle.maxGapHeldMs + 100)
  }, 120_000)
})

describe('health_status on a large store', () => {
  it('reads by index seeks only: 300k samples, catalog and generic, cost a few ms of CPU', () => {
    // health_status runs on every health question. Before it read by seeks, the
    // "any manual entry" probe alone took about 60 ms of CPU at a million rows, a
    // combined MIN/MAX walked every entry of its type, and a grouped COUNT over a
    // million generic rows took about 75 ms of CPU.
    destroyHealthDbFiles()
    const db = getHealthDb()
    const ins = db.prepare(`INSERT INTO samples (uuid, type, start_ms, end_ms, value, source_bundle, source_name, tz, local_date, night_date)
      VALUES (?, ?, ?, ?, 60, 'org.example.scale', 'Scale', 'America/New_York', '2026-09-21', '2026-09-21')`)
    const types = ['heart_rate', ...Array.from({ length: 25 }, (_, i) => `q.Type${String(i).padStart(2, '0')}`)]
    let k = 0
    db.transaction(() => {
      for (const [i, type] of types.entries()) {
        const n = i === 0 ? 150_000 : 6_000
        for (let j = 0; j < n; j++) { const t = NOW - (n - j) * 60_000; ins.run(`perf-${k++}`, type, t, t) }
      }
      db.prepare("INSERT INTO meta (key, value) VALUES ('lastUploadAt', ?)").run(String(NOW))
    })()
    expect(k).toBe(300_000)
    const first = measure(() => healthStatus(NOW))
    expect(first.value.types.filter((t) => t.category === 'other')).toHaveLength(25)
    const warm = Array.from({ length: 5 }, () => measure(() => healthStatus(NOW)).cpuMs)
    console.log(`[health-perf] status rows=${k} cold=${first.cpuMs.toFixed(1)}cpu ms warm p50=${pct(warm, 0.5).toFixed(1)} max=${Math.max(...warm).toFixed(1)} cpu ms`)
    // Seeks cost about 1 ms here; any row scan costs tens.
    expect(pct(warm, 0.5)).toBeLessThan(10)
  }, 120_000)
})
