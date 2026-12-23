/**
 * What the server's process writes to disk is a health metric with a day's budget.
 *
 * 2026-12-09: the live server wrote 89 GiB to the maintainer's Mac in one day, its data files no
 * larger at the end (the same files written again and again). A file written over takes no space,
 * so the disk-space alarm stayed quiet and nothing in Walnut said so. Each minute row now carries
 * what the process wrote in it (the kernel's count), the engine sums the last 24 hours, and
 * `disk.written` rings over DISK_WRITTEN_BUDGET_GB and opens its fix task.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DISK_WRITTEN_DAY_METRIC, DISK_WRITTEN_METRIC, MinuteCollector } from '../../../src/core/health-monitor/collect.js'
import { HealthMonitor, type FixTaskInput } from '../../../src/core/health-monitor/engine.js'
import { builtinAlarm, DISK_WRITTEN_BUDGET_GB } from '../../../src/core/health-monitor/alarms.js'
import { HealthStore } from '../../../src/core/health-monitor/store.js'

const START = Date.parse('2026-12-09T08:00:30Z')
const MB = 1024 * 1024
const GB = 1024 * MB

let dir: string
let monitors: HealthMonitor[] = []
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'health-disk-written-')) })
afterEach(async () => {
  for (const m of monitors) { m.stop(); await m.flushed() }
  monitors = []
  await fs.rm(dir, { recursive: true, force: true })
})

/** A monitor whose process has written `written.bytes` so far (null: the kernel does not say). */
async function harness(written: { bytes: number | null; taken?: number }, clock = { now: START }) {
  const collector = new MinuteCollector({
    dataDir: dir,
    statfs: async () => ({ bsize: GB, bavail: 200, bfree: 200, blocks: 400 }),
    fdCount: async () => 100,
    memoryPressure: () => 'normal',
    sshCertExpiring: async () => false,
    rssBytes: () => 500 * MB,
    // As processDiskBytesWrittenSinceLast reads it: the growth since the last minute, one baseline per process.
    diskWrittenSinceLast: async () => {
      if (written.bytes === null) return null
      const taken = written.taken ?? 0
      written.taken = written.bytes
      return written.bytes >= taken ? written.bytes - taken : written.bytes
    },
  })
  const fixes: FixTaskInput[] = []
  const m = new HealthMonitor({
    store: new HealthStore(dir), collector, pid: 4242, build: 'b1', now: () => clock.now, exitTraceFile: null,
    fixMode: async () => 'record',
    autoFix: async (id) => ({ ok: true, detail: `${id} ran` }),
    openFixTask: async (input) => { fixes.push(input); return { taskId: `task-${fixes.length}`, started: false } },
    isTaskOpen: async () => true,
    reopenFixTask: async () => ({ delivered: false, started: false, gone: true, detail: 'gone' }),
    tellTask: async () => ({ delivered: false, started: false, detail: 'no running session' }),
    notify: () => {}, recover: () => {},
  })
  await m.start({ clock: false })
  monitors.push(m)
  const minutes = async (n: number, each?: () => void) => {
    for (let i = 0; i < n; i++) { each?.(); clock.now += 60_000; await m.tick() }
  }
  return { m, fixes, minutes, clock }
}

/** The newest minute row the monitor holds (the file's lines are appended without waiting: not in order). */
const lastRow = (m: HealthMonitor) => m.minuteRows[m.minuteRows.length - 1]

/** Waits until the store's file of the test's day holds `n` minute rows. */
async function storedRows(n: number): Promise<void> {
  const file = path.join(dir, `minutes-${new Date(START).toISOString().slice(0, 10)}.jsonl`)
  for (let i = 0; i < 200; i++) {
    const lines = (await fs.readFile(file, 'utf-8').catch(() => '')).split('\n').filter(Boolean).length
    if (lines >= n) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`the store never held ${n} minute rows`)
}

describe('disk written by the server process', () => {
  it('a minute row carries what the process wrote in that minute, the first one since the process started', async () => {
    const written = { bytes: 300 * MB }
    const h = await harness(written)
    await h.minutes(1)
    await h.m.flushed()
    expect(lastRow(h.m).v[DISK_WRITTEN_METRIC]).toBe(300)
    written.bytes += 42.5 * MB
    await h.minutes(1)
    await h.m.flushed()
    expect(lastRow(h.m).v[DISK_WRITTEN_METRIC]).toBe(42.5)
    await h.minutes(1)
    await h.m.flushed()
    expect(lastRow(h.m).v[DISK_WRITTEN_METRIC]).toBe(0)
  })

  it('the day gauge is the sum of the last 24 hours, and the alarm rings over the budget and files one fix task', async () => {
    expect(builtinAlarm('disk.written')?.threshold).toBe(DISK_WRITTEN_BUDGET_GB)
    const written = { bytes: 0 }
    const h = await harness(written)
    // Over the budget in about an hour: each minute here is a whole tick, so a real day's rate (63 MB a
    // minute on 2026-12-09) took 770 of them, past the time limit on a busy machine.
    const perMinute = 600 * MB
    const toBudget = Math.ceil((DISK_WRITTEN_BUDGET_GB * GB) / perMinute)
    await h.minutes(toBudget - 5, () => { written.bytes += perMinute })
    expect(h.m.alarms['disk.written']?.state).toBe('OK')
    expect(h.fixes).toHaveLength(0)
    await h.minutes(15, () => { written.bytes += perMinute })
    await h.m.flushed()
    expect(lastRow(h.m).v[DISK_WRITTEN_DAY_METRIC]).toBeGreaterThan(DISK_WRITTEN_BUDGET_GB)
    expect(h.m.alarms['disk.written']?.state).toBe('ALARM')
    expect(h.fixes.map((f) => f.alarmId)).toEqual(['disk.written'])
    // Still writing: no second task.
    await h.minutes(45, () => { written.bytes += perMinute })
    expect(h.fixes).toHaveLength(1)
  })

  it('a day inside the budget stays quiet', async () => {
    const written = { bytes: 0 }
    const h = await harness(written)
    // An hour that writes four fifths of the budget.
    const perMinute = (DISK_WRITTEN_BUDGET_GB * GB * 0.8) / 60
    await h.minutes(60, () => { written.bytes += perMinute })
    await h.m.flushed()
    // The minute being closed is not in its own sum.
    expect(lastRow(h.m).v[DISK_WRITTEN_DAY_METRIC]).toBeCloseTo(DISK_WRITTEN_BUDGET_GB * 0.8 * (59 / 60), 0)
    expect(h.m.alarms['disk.written']?.state).toBe('OK')
    expect(h.fixes).toHaveLength(0)
  })

  it('a restart keeps the day: the new process starts from zero and the rows before it still count', async () => {
    const clock = { now: START }
    const written = { bytes: 0 }
    const a = await harness(written, clock)
    await a.minutes(120, () => { written.bytes += 100 * MB })
    a.m.stop(); await a.m.flushed()
    await storedRows(120)
    // The next process: its own count starts again; it wrote 50 MB while starting.
    const next = { bytes: 50 * MB }
    const b = await harness(next, clock)
    await b.minutes(2)
    const row = lastRow(b.m)
    expect(row.v[DISK_WRITTEN_METRIC]).toBe(0)
    // 120 minutes of 100 MB, and the 50 MB of the start: 11.8 GB (the minute being closed is not in its own sum).
    expect(row.v[DISK_WRITTEN_DAY_METRIC]).toBeCloseTo((120 * 100 + 50) / 1024, 1)
  })

  it('where the kernel does not say, there is no metric and the alarm has no data', async () => {
    const h = await harness({ bytes: null })
    await h.minutes(30)
    const row = lastRow(h.m)
    expect(row.v).not.toHaveProperty(DISK_WRITTEN_METRIC)
    expect(row.v).not.toHaveProperty(DISK_WRITTEN_DAY_METRIC)
    expect(h.m.alarms['disk.written']?.state ?? 'INSUFFICIENT_DATA').toBe('INSUFFICIENT_DATA')
    expect(h.fixes).toHaveLength(0)
  })
})
