/**
 * A server restart never reads as a recovery of a gauge alarm.
 *
 * 2026-12-09, 07:18 UTC: a deploy stopped the server for seven minutes, and the first minute row of
 * the new one came before real use told skill_read's bad-argument share again (it tells it about a
 * minute after the server listens). The 5-minute period at 07:19 held that one row without the
 * gauge; the alarm counts no data as not crossing, so it read OK, told its task it had recovered
 * (the task closed), and rang again as a new episode at 07:25 on the same 17 of 45 calls.
 *
 * The guard: every alarm on a sampled gauge (last, min or avg over periods longer than a minute)
 * that counts missing data as not crossing stays in ALARM through a restart whose gauge comes back
 * late, and nothing is told it recovered. A new such alarm is checked here as it is added.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MinuteCollector } from '../../../src/core/health-monitor/collect.js'
import { BOOT_GRACE_MS, HealthMonitor } from '../../../src/core/health-monitor/engine.js'
import { allAlarms } from '../../../src/core/health-monitor/alarms.js'
import { HealthStore } from '../../../src/core/health-monitor/store.js'
import type { AlarmDef } from '../../../src/core/health-monitor/types.js'

const START = Date.parse('2026-12-09T06:00:30Z')
const SAMPLED = new Set(['last', 'min', 'avg'])

let dir: string
const monitors: HealthMonitor[] = []

beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'health-restart-')) })
afterEach(async () => {
  for (const m of monitors) { m.stop(); await m.flushed() }
  monitors.length = 0
  await fs.rm(dir, { recursive: true, force: true })
})

async function monitor(clock: { now: number }, recovered: string[]): Promise<{ m: HealthMonitor; collector: MinuteCollector }> {
  const GiB = 1024 ** 3
  const collector = new MinuteCollector({
    dataDir: dir,
    statfs: async () => ({ bsize: GiB, bavail: 200, bfree: 200, blocks: 400 }),
    fdCount: async () => 100,
    memoryPressure: () => 'normal',
    sshCertExpiring: async () => false,
    rssBytes: () => 500 * 1024 * 1024,
  })
  const m = new HealthMonitor({
    store: new HealthStore(dir), collector, pid: 4242, now: () => clock.now, exitTraceFile: null,
    fixMode: async () => 'off',
    autoFix: async () => ({ ok: true, detail: 'ran' }),
    openFixTask: async () => ({ taskId: 'task-1', started: false }),
    isTaskOpen: async () => true,
    reopenFixTask: async () => ({ delivered: false, started: false, gone: true, detail: 'gone' }),
    tellTask: async () => ({ delivered: true, started: false, detail: 'told' }),
    notify: () => {},
    recover: (id) => { recovered.push(id) },
  })
  await m.start({ clock: false })
  monitors.push(m)
  return { m, collector }
}

/** A value of the gauge that crosses the alarm's threshold. */
function crossing(def: AlarmDef): number {
  const t = def.threshold
  return def.comparison === '<' || def.comparison === '<=' ? t - 1 : t + 1
}

const gaugeAlarms = allAlarms().filter((d) => d.kind === 'gauge' && SAMPLED.has(d.stat) && d.periodMin > 1 && d.missing === 'notBreaching' && !d.also)

describe('a restart never reads as a recovery of a gauge alarm', () => {
  it('the alarms checked here include the bad-arguments one', () => {
    expect(gaugeAlarms.map((d) => d.id)).toContain('usage.bad_args')
    expect(gaugeAlarms.length).toBeGreaterThanOrEqual(2)
  })

  for (const def of gaugeAlarms) {
    it(`${def.id}: stays in ALARM through a seven-minute stop and a gauge told six minutes late`, async () => {
      const key = def.metric.replace(/=\*/g, '=x')
      const value = crossing(def)
      const recovered: string[] = []
      const clock = { now: START }
      const first = await monitor(clock, recovered)
      const minutes = def.periodMin * def.evaluationPeriods + 3
      for (let i = 0; i < minutes; i++) { first.collector.setGauge(key, value); clock.now += 60_000; await first.m.tick() }
      const id = Object.keys(first.m.alarms).find((k) => first.m.alarms[k]!.defId === def.id)!
      expect(first.m.alarms[id]?.state, `${def.id} rings before the restart`).toBe('ALARM')
      first.m.stop()
      await first.m.flushed()

      // Seven minutes with no server, then the new one; a slow owner tells the value from its seventh minute.
      clock.now += 7 * 60_000
      const second = await monitor(clock, recovered)
      const after = Math.ceil(BOOT_GRACE_MS / 60_000) + def.periodMin + 2
      expect(BOOT_GRACE_MS, 'the grace outlasts the slow owner this test plays').toBeGreaterThan(7 * 60_000)
      for (let i = 0; i < after; i++) {
        if (i >= 6) second.collector.setGauge(key, value)
        clock.now += 60_000
        await second.m.tick()
        expect(second.m.alarms[id]?.state, `${def.id} minute ${i + 1} after the start`).toBe('ALARM')
      }
      expect(recovered).toEqual([])
    })
  }

  it('a value read right after a start rings or clears at once: only a period with no value waits', async () => {
    const def = gaugeAlarms.find((d) => d.id === 'usage.bad_args')!
    const key = def.metric.replace(/=\*/g, '=x')
    const recovered: string[] = []
    const clock = { now: START }
    const first = await monitor(clock, recovered)
    for (let i = 0; i < 8; i++) { first.collector.setGauge(key, def.threshold - 5); clock.now += 60_000; await first.m.tick() }
    first.m.stop()
    await first.m.flushed()
    clock.now += 7 * 60_000
    // Crossing from the first row after the start: it rings within one period, not after the grace.
    const second = await monitor(clock, recovered)
    let rangAt = -1
    for (let i = 0; i < def.periodMin + 1; i++) {
      second.collector.setGauge(key, def.threshold + 10)
      clock.now += 60_000
      await second.m.tick()
      const inst = Object.values(second.m.alarms).find((a) => a.defId === def.id)
      if (rangAt < 0 && inst?.state === 'ALARM') rangAt = i
    }
    expect(rangAt).toBeGreaterThanOrEqual(0)
    second.m.stop()
    await second.m.flushed()
    clock.now += 2 * 60_000
    // Under the threshold from the first row after the next start: it clears within a period too.
    const third = await monitor(clock, recovered)
    for (let i = 0; i < def.periodMin + 1; i++) { third.collector.setGauge(key, def.threshold - 5); clock.now += 60_000; await third.m.tick() }
    expect(Object.values(third.m.alarms).find((a) => a.defId === def.id)?.state).toBe('OK')
  })

  it('a gauge its owner really cleared after a restart still reads OK once the start is seen', async () => {
    const def = gaugeAlarms.find((d) => d.id === 'usage.bad_args')!
    const key = def.metric.replace(/=\*/g, '=x')
    const recovered: string[] = []
    const clock = { now: START }
    const first = await monitor(clock, recovered)
    for (let i = 0; i < 8; i++) { first.collector.setGauge(key, crossing(def)); clock.now += 60_000; await first.m.tick() }
    first.m.stop()
    await first.m.flushed()
    clock.now += 2 * 60_000
    const second = await monitor(clock, recovered)
    // The owner says it is under the threshold now (the bad calls left its window).
    for (let i = 0; i < 20; i++) { second.collector.setGauge(key, def.threshold - 5); clock.now += 60_000; await second.m.tick() }
    const id = Object.keys(second.m.alarms).find((k) => second.m.alarms[k]!.defId === def.id)!
    expect(second.m.alarms[id]?.state).toBe('OK')
  })
})
