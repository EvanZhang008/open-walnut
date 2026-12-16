/**
 * Every hold of the event loop of 300 ms leaves a slice of the profile and a flight record that
 * names its code.
 *
 * 2026-12-15, the Mac: 20 holds of 252 to 579 ms in two hours left no profile and no flight
 * record, so nothing named their code. The probe looks once a second and reports only a tick
 * 250 ms late, so it sees a hold of 300 ms one time in twenty; the recorder's own 100 ms
 * checkpoint timer sees every one (two of its runs 250 ms or more apart). The holds here are
 * real ones on the real timer, and each must leave its slice: not most of them.
 *
 * This file reads the recorder only through what it had before the slices (its start, its
 * rotation, the files it writes, its log lines), so on a recorder without them it loads, runs,
 * and fails for what it checks. The rest is tests/core/stall-recorder-slices.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startStallRecorder, stopStallRecorder, _recorderObserverForTest, _rotateNowForTest, type StallRecorderOptions } from '../../src/core/stall-recorder.js'
import { cpuCheckpoints } from '../../src/core/stall-recorder-checkpoints.js'
import { log } from '../../src/logging/index.js'
import { busyFor, samplerOnTheRealClock, turns, type SliceFile } from './stall-recorder-slice-fakes.js'

describe('a short hold of the loop', () => {
  let dir: string
  let warns: Array<[string, Record<string, unknown>]>
  let fp: ReturnType<typeof samplerOnTheRealClock>

  const sliceFiles = (): SliceFile[] => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((name) => name.startsWith('slice-') && name.endsWith('.cpuprofile'))
    .map((name) => ({ name, ...JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Omit<SliceFile, 'name'> }))
  const records = (): Array<Record<string, unknown>> => warns.filter(([m, d]) => m === 'event-loop short hold flight record' && typeof d.holdId === 'string').map(([, d]) => d)
  const sampleTimes = (f: SliceFile): number[] => { let t = f.startTime; return f.timeDeltas.map((d) => (t += d)) }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-short-hold-'))
    warns = []
    vi.spyOn(log.web, 'warn').mockImplementation((msg: string, data?: Record<string, unknown>) => { warns.push([msg, data ?? {}]) })
    vi.spyOn(log.web, 'info').mockImplementation(() => {})
    fp = samplerOnTheRealClock()
  })
  afterEach(async () => {
    await stopStallRecorder()
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('every hold of 300 ms leaves a slice that covers it and a flight record that names its code', async () => {
    // One window for the whole test, and the slices asked for (they are off in the test runner).
    const options = { force: true, dir, windowMs: 3_600_000, postStallMs: 3_600_000, profiler: fp.driver, systemContext: false, slices: true } as StallRecorderOptions
    expect(await startStallRecorder(options)).toBe(true)
    // The timer has run once: a gap is between two of its runs.
    await vi.waitFor(() => expect([...cpuCheckpoints()].length).toBeGreaterThan(0), { timeout: 30_000, interval: 10 })
    const held: Array<[number, number]> = []
    for (let i = 0; i < 5; i++) {
      const span = busyFor(300)
      fp.code(...span)
      held.push(span)
      await turns()
    }
    await _rotateNowForTest()
    // The slice whose hold covers each of the five (a busy host can run two into one gap: still one slice for each).
    const covering = (): Array<SliceFile | undefined> => {
      const files = sliceFiles()
      return held.map(([from, to]) => files.find((f) => f.walnutSlice.holdFromUs <= from * 1000 && f.walnutSlice.holdToUs >= to * 1000))
    }
    // Each slice's record is logged once its file is written: both are waited for.
    const recordOf = (f: SliceFile | undefined): Record<string, unknown> | undefined => (f ? records().find((r) => r.holdId === f.walnutSlice.holdId) : undefined)
    await vi.waitFor(() => {
      expect(covering().map((f) => (f ? 'a slice' : 'none'))).toEqual(Array(5).fill('a slice'))
      expect(covering().map((f) => (recordOf(f) ? 'a record' : 'none'))).toEqual(Array(5).fill('a record'))
    }, { timeout: 60_000, interval: 20 })
    const recorded = records()
    for (const [i, f] of covering().entries()) {
      const [from, to] = held[i]!
      // The samples of the hold itself are in it: one every 20 ms of its 300.
      expect(sampleTimes(f!).filter((t) => t >= from * 1000 && t <= to * 1000).length, `samples inside hold ${i + 1}`).toBeGreaterThanOrEqual(14)
      // And nothing from further than the pad either side of its gap.
      for (const t of sampleTimes(f!)) {
        expect(t).toBeGreaterThanOrEqual(f!.walnutSlice.holdFromUs - 50_000)
        expect(t).toBeLessThanOrEqual(f!.walnutSlice.holdToUs + 50_000)
      }
      // The hold kept the timer from running: the gap is at least the hold.
      expect(f!.walnutSlice.gapMs).toBeGreaterThanOrEqual(300)
      const record = recordOf(f)
      expect(record).toMatchObject({ gapMs: f!.walnutSlice.gapMs, holdMinMs: f!.walnutSlice.gapMs - 100, slice: path.join(dir, f!.name), profile: null })
      expect(f!.name).toContain(`ms-${f!.walnutSlice.holdId}.cpuprofile`)
      expect((record!.stacks as Array<{ frames: string[] }>)[0]!.frames).toEqual(['busyWork /srv/app/work.ts:42', 'serve /srv/app/server.ts:10'])
      expect((record!.profileHold as { top: Array<{ frame: string }> }).top[0]!.frame).toBe('busyWork /srv/app/work.ts:42')
      expect(record!.threadCpuMs as number).toBeGreaterThan(0)
    }
    // A hold of this length keeps no whole window, and nothing but slices is in the dir.
    expect(fs.readdirSync(dir).filter((n) => !n.startsWith('slice-'))).toEqual([])
    // The stall lines of the span name the same holds by id (event-loop-monitor.ts shortHoldsSince).
    const named = _recorderObserverForTest().shortHolds!(held[0]![0]).map((h) => h.id)
    expect(named).toEqual(expect.arrayContaining(recorded.map((r) => r.holdId)))
  }, 120_000)
})
