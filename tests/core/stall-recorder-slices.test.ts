/**
 * The stall recorder's slices of short holds (src/core/stall-recorder-slice.ts, -short.ts, and
 * noteShortHold and cutShortHolds in stall-recorder.ts): what a slice holds, what is no hold (a
 * sleep, a stopped process, a starved one), the gap with page faults and nothing sampled, the
 * hourly caps, what one window keeps, the window kept whole, the switch, retention and the cut.
 *
 * The guard that every real hold of 300 ms leaves a slice is
 * tests/core/stall-recorder-short-hold-guard.test.ts; the real inspector runs in
 * tests/core/stall-recorder-profile.test.ts. Here the sampler is a stand-in on the real clock
 * (stall-recorder-slice-fakes.ts) that samples only where the test says the thread was in code,
 * and the recorder runs without its checkpoint timer unless a case asks for it: the only gaps are
 * the ones a case makes, with the counts it gives them, so a busy host that holds the test
 * process adds none. The system whose rules judge a gap is named too (Linux unless a case says
 * macOS), so a case reads the same wherever it runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  startStallRecorder, stopStallRecorder, stallSlicesEnabled, _logStatsForTest, _noteShortHoldForTest, _recorderObserverForTest, _rotateNowForTest,
  _stallRecorderStats, _tellCappedForTest, type StallRecorderOptions,
} from '../../src/core/stall-recorder.js'
import { _checkpointTimerRunForTest, cpuCheckpoints, type CheckpointGap, type GapCounts } from '../../src/core/stall-recorder-checkpoints.js'
import { pruneStallDir } from '../../src/core/stall-recorder-retention.js'
import {
  FAULTS_PER_CPU_MS, FAULTS_PER_CPU_MS_DARWIN, judgeGap, KERNEL_WAIT_REASON, STARVED_SWITCHES_MIN, UNSAMPLED_MAJOR_FAULTS_MIN, UNSAMPLED_MINOR_FAULTS_MIN,
} from '../../src/core/stall-recorder-short.js'
import { cutSlice, indexProfile, sliceName, sliceUrl, SLICE_NAME_MAX, SLICE_URL_MAX, SLICE_WINDOW_MAX_NODES } from '../../src/core/stall-recorder-slice.js'
import { readLoopCpuUs } from '../../src/core/stall-recorder-hold.js'
import { log } from '../../src/logging/index.js'
import { MACHINE_STALL_RECORD_MESSAGE, STALL_RECORD_MESSAGE } from '../../src/core/stall-cause.js'
import { mono, NODES, samplerOnTheRealClock, turns, waitInACall, type SliceFile } from './stall-recorder-slice-fakes.js'

/** What the process counted in a gap. */
const counts = (majorFaults: number, minorFaults: number, involuntary: number, voluntary = 0): GapCounts => ({ majorFaults, minorFaults, involuntary, voluntary })

describe('the slices of short holds', () => {
  let dir: string
  let warns: Array<[string, Record<string, unknown>]>
  let infos: Array<[string, Record<string, unknown>]>
  let fp: ReturnType<typeof samplerOnTheRealClock>

  const start = async (options: StallRecorderOptions = {}): Promise<void> => {
    const all = {
      force: true, dir, windowMs: 3_600_000, postStallMs: 3_600_000, profiler: fp.driver, systemContext: false, slices: true, checkpointTimer: false,
      platform: 'linux' as NodeJS.Platform, ...options,
    }
    expect(await startStallRecorder(all)).toBe(true)
    // With the timer, it has run once: a gap is between two of its runs.
    if (all.checkpointTimer) await vi.waitFor(() => expect([...cpuCheckpoints()].length).toBeGreaterThan(0), { timeout: 30_000, interval: 10 })
  }
  const sliceFiles = (): SliceFile[] => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((name) => name.startsWith('slice-') && name.endsWith('.cpuprofile'))
    .map((name) => ({ name, ...JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Omit<SliceFile, 'name'> }))
  const records = (): Array<Record<string, unknown>> => warns.filter(([m, d]) => m === 'event-loop short hold flight record' && typeof d.holdId === 'string').map(([, d]) => d)
  const capLines = (): Array<Record<string, unknown>> => warns.filter(([m]) => m === 'event-loop short holds past the hourly slice cap').map(([, d]) => d)
  const stats = (): ReturnType<typeof _stallRecorderStats>['slices'] => _stallRecorderStats().slices
  /** A gap as the checkpoint timer reports it, `ms` long, starting `inMs` from now, with nothing sampled in it. `counts`: what the process counted in it. */
  const quiet = (inMs: number, ms: number, cpuMs: number, counts: GapCounts | null = null): CheckpointGap => {
    const fromMono = mono() + inMs
    const fromWall = Date.now() + inMs
    return { fromMono, toMono: fromMono + ms, cpuMs, fromWall, toWall: fromWall + ms, counts }
  }
  /** The same with code sampled all through it. */
  const gap = (inMs: number, ms: number, cpuMs = ms): CheckpointGap => {
    const g = quiet(inMs, ms, cpuMs)
    fp.code(g.fromMono, g.toMono)
    return g
  }
  /** The real monotonic clock is past `at`: a window that ends from now on ended after it. */
  const clockPast = async (at: number): Promise<void> => {
    await vi.waitFor(() => expect(mono()).toBeGreaterThan(at), { timeout: 30_000, interval: 5 })
  }
  const NONE: GapCounts = counts(0, 0, 0)
  const statsLines = (): Array<Record<string, unknown>> => infos.filter(([m]) => m === 'stall recorder stats').map(([, d]) => d)

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-slices-'))
    warns = []
    infos = []
    vi.spyOn(log.web, 'warn').mockImplementation((msg: string, data?: Record<string, unknown>) => { warns.push([msg, data ?? {}]) })
    vi.spyOn(log.web, 'info').mockImplementation((msg: string, data?: Record<string, unknown>) => { infos.push([msg, data ?? {}]) })
    fp = samplerOnTheRealClock()
  })
  afterEach(async () => {
    await stopStallRecorder()
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('a slice holds function names, where each is, and sample times, and nothing else of the window', async () => {
    await start()
    _noteShortHoldForTest(gap(5, 300))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(sliceFiles()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    // The record is logged once the file is written: waited for, so it is this case's and no later one's.
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    // It has a line of its own: whoever reads the stall's line (the log alarms, a drill) takes each for a stall of a second or more.
    expect(warns.filter(([m]) => (m === STALL_RECORD_MESSAGE || m === MACHINE_STALL_RECORD_MESSAGE))).toEqual([])
    const [f] = sliceFiles()
    expect(Object.keys(f!).sort()).toEqual(['endTime', 'name', 'nodes', 'samples', 'startTime', 'timeDeltas', 'walnutSlice'])
    // The nodes on the samples' stacks, each rebuilt from five fields: the function no sample was in is not there.
    expect(f!.nodes.map((n) => n.id)).toEqual([1, 2, 3])
    for (const n of f!.nodes) {
      expect(Object.keys(n).sort()).toEqual(['callFrame', 'children', 'hitCount', 'id'])
      expect(Object.keys(n.callFrame).sort()).toEqual(['columnNumber', 'functionName', 'lineNumber', 'scriptId', 'url'])
    }
    expect(f!.nodes[0]!.children).toEqual([2])
    // A url keeps no query and no fragment.
    expect(f!.nodes[1]!.callFrame.url).toBe('file:///srv/app/server.ts')
    expect(f!.nodes[2]).toEqual({ id: 3, callFrame: { functionName: 'busyWork', scriptId: '7', url: 'file:///srv/app/work.ts', lineNumber: 41, columnNumber: 2 }, hitCount: f!.samples.length, children: [] })
    expect(new Set(f!.samples)).toEqual(new Set([3]))
    expect(fs.readFileSync(path.join(dir, f!.name), 'utf8')).not.toMatch(/not a frame field|not kept|positionTicks|build=41/)
  })

  it('a wait inside a synchronous call is a hold when the profile sampled it, though the thread burned no CPU', async () => {
    // The real timer: its two runs either side of the wait make the gap, with the counts it read.
    await start({ checkpointTimer: true })
    const span = waitInACall(400)
    fp.code(...span)
    await turns()
    await _rotateNowForTest()
    // The wait's own record is the one with a slice (a busy host can hold this process too: nothing is sampled there).
    const withSlice = (): Record<string, unknown> | undefined => records().find((r) => typeof r.slice === 'string')
    await vi.waitFor(() => expect(withSlice()).toBeDefined(), { timeout: 30_000, interval: 20 })
    const record = withSlice()!
    expect(record.gapMs as number).toBeGreaterThanOrEqual(400)
    expect(record.threadCpuMs as number).toBeLessThan((record.gapMs as number) / 4)
    expect(record.sampledMs as number).toBeGreaterThanOrEqual(200)
    expect(record.slice).toMatch(/slice-.*\.cpuprofile$/)
    // What the process counted between the two runs, and the machine's load.
    expect(record).toMatchObject({
      majorFaults: expect.any(Number), minorFaults: expect.any(Number), involuntarySwitches: expect.any(Number), voluntarySwitches: expect.any(Number), load1: expect.any(Number),
    })
    for (const k of ['majorFaults', 'minorFaults', 'involuntarySwitches', 'voluntarySwitches', 'load1']) expect(record[k] as number, k).toBeGreaterThanOrEqual(0)
  })

  it('a gap the thread neither ran in nor was sampled in is no hold: a stopped process leaves no slice and no record', async () => {
    await start()
    // As a stop looks from inside: the clocks go on, the thread burns nothing, no sample is taken, and the process counts next to nothing.
    _noteShortHoldForTest(quiet(5, 400, 0, counts(0, 2, 0)))
    // The same through two runs of the timer, whose running counts barely move between them.
    const m = mono() + 1_000
    const w = Date.now() + 1_000
    const cpuUs = readLoopCpuUs()
    _checkpointTimerRunForTest(m, cpuUs, w, { majflt: 7, minflt: 90_000, nivcsw: 400, nvcsw: 50 })
    _checkpointTimerRunForTest(m + 400, cpuUs + 1_000, w + 400, { majflt: 7, minflt: 90_001, nivcsw: 400, nvcsw: 75 })
    // And one whose counts could not be read.
    _noteShortHoldForTest(quiet(2_000, 400, 0))
    expect(stats().noted).toBe(3)
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(3), { timeout: 30_000, interval: 10 })
    expect(stats()).toMatchObject({ noted: 3, unseen: 3, starved: 0, records: 0, capped: 0, unfiled: 0 })
    expect(records()).toEqual([])
    expect(sliceFiles()).toEqual([])
  })

  it('a gap with nothing sampled and little CPU in which the process took many page faults keeps a record with its counts and no slice, under the same hourly cap', async () => {
    await start({ sliceMaxPerHour: 2 })
    // Minor faults (on macOS a page back from the compressor is one), beyond what 6 ms of the thread's CPU explain.
    const minor = 6 * FAULTS_PER_CPU_MS + UNSAMPLED_MINOR_FAULTS_MIN
    _noteShortHoldForTest(quiet(5, 420, 6, counts(0, minor, 12)))
    // A few major faults are enough.
    _noteShortHoldForTest(quiet(1_000, 380, 0, counts(UNSAMPLED_MAJOR_FAULTS_MIN, 0, 0)))
    // The two records are the hour's two: a hold after them is only counted.
    _noteShortHoldForTest(gap(2_000, 300))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(3), { timeout: 30_000, interval: 10 })
    await vi.waitFor(() => expect(records()).toHaveLength(2), { timeout: 30_000, interval: 20 })
    expect(records()[0]).toMatchObject({
      gapMs: 420, holdMinMs: 320, threadCpuMs: 6, sampledMs: 0, majorFaults: 0, minorFaults: minor, involuntarySwitches: 12, voluntarySwitches: 0,
      load1: expect.any(Number), stacks: [], slice: null, profile: null, reason: 'unsampled-faults',
    })
    expect(records()[1]).toMatchObject({ gapMs: 380, threadCpuMs: 0, sampledMs: 0, majorFaults: UNSAMPLED_MAJOR_FAULTS_MIN, minorFaults: 0, involuntarySwitches: 0, slice: null, reason: 'unsampled-faults' })
    expect(sliceFiles()).toEqual([])
    expect(stats()).toMatchObject({ noted: 3, records: 2, written: 0, capped: 1, unseen: 0, starved: 0 })
  })

  it('the same gap without the faults leaves nothing: with many involuntary switches it is counted as starved, with few as unseen', async () => {
    await start()
    const minor = 6 * FAULTS_PER_CPU_MS + UNSAMPLED_MINOR_FAULTS_MIN - 1
    _noteShortHoldForTest(quiet(5, 420, 6, counts(UNSAMPLED_MAJOR_FAULTS_MIN - 1, minor, STARVED_SWITCHES_MIN - 1)))
    _noteShortHoldForTest(quiet(1_000, 420, 6, counts(0, minor, STARVED_SWITCHES_MIN)))
    _noteShortHoldForTest(quiet(2_000, 420, 6, counts(0, 40, 900)))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(3), { timeout: 30_000, interval: 10 })
    expect(stats()).toMatchObject({ noted: 3, unseen: 1, starved: 2, records: 0, capped: 0 })
    expect(records()).toEqual([])
    expect(sliceFiles()).toEqual([])
  })

  it('a gap\'s counts are the difference of the timer\'s two readings, the voluntary switches with them', async () => {
    await start()
    const m = mono() + 1_000
    const w = Date.now() + 1_000
    const cpuUs = readLoopCpuUs()
    _checkpointTimerRunForTest(m, cpuUs, w, { majflt: 7, minflt: 90_000, nivcsw: 400, nvcsw: 50 })
    _checkpointTimerRunForTest(m + 400, cpuUs + 2_000, w + 400, { majflt: 12, minflt: 93_000, nivcsw: 431, nvcsw: 75 })
    await _rotateNowForTest()
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    expect(records()[0]).toMatchObject({
      gapMs: 400, threadCpuMs: 2, majorFaults: 5, minorFaults: 3_000, involuntarySwitches: 31, voluntarySwitches: 25, slice: null, reason: 'unsampled-faults',
    })
  })

  it('the gaps judged no hold are counted per kind with the largest of their numbers, in the hourly stats line, and then anew', async () => {
    await start()
    // Two stops (the second the longest, with the most faults) and one whose counts could not be read; two starved gaps; a hold.
    _noteShortHoldForTest(quiet(5, 400, 0, counts(0, 2, 0, 31)))
    _noteShortHoldForTest(quiet(1_000, 900, 3, counts(1, 180, 7, 4)))
    _noteShortHoldForTest(quiet(2_000, 300, 0))
    _noteShortHoldForTest(quiet(3_000, 420, 6, counts(0, 40, 900, 12)))
    _noteShortHoldForTest(quiet(4_000, 610, 2, counts(2, 16, 128, 1)))
    _noteShortHoldForTest(gap(5_000, 700))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(6), { timeout: 30_000, interval: 10 })
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    const notHeld = {
      starved: { n: 2, gapMsMax: 610, majorFaultsMax: 2, minorFaultsMax: 40, involuntaryMax: 900, voluntaryMax: 12 },
      unseen: { n: 3, gapMsMax: 900, majorFaultsMax: 1, minorFaultsMax: 180, involuntaryMax: 7, voluntaryMax: 31 },
    }
    expect(_stallRecorderStats().notHeld).toEqual(notHeld)
    _logStatsForTest()
    expect(statsLines()).toHaveLength(1)
    expect(statsLines()[0]).toMatchObject({ shortHolds: 6, sliceRecords: 1, shortHoldsStarved: 2, shortHoldsStarvedRecords: 0, shortHoldsUnseen: 3, shortGapsNotHeld: notHeld })
    // The next line counts from the line before: nothing was judged since.
    _logStatsForTest()
    expect(statsLines()).toHaveLength(2)
    expect(statsLines()[1]).toMatchObject({ shortHoldsStarved: 2, shortHoldsUnseen: 3 })
    expect(statsLines()[1]).not.toHaveProperty('shortGapsNotHeld')
    expect(_stallRecorderStats().notHeld.unseen.n).toBe(0)
  })

  it('the stats line is written at the recorder\'s stop too: a server restarted within its first hour still leaves its numbers', async () => {
    await start()
    _noteShortHoldForTest(quiet(5, 420, 6, counts(0, 40, 900, 12)))
    _noteShortHoldForTest(quiet(1_000, 400, 0, counts(0, 2, 0, 31)))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(2), { timeout: 30_000, interval: 10 })
    // No hour has passed: no line yet.
    expect(statsLines()).toEqual([])
    await stopStallRecorder()
    expect(statsLines()).toHaveLength(1)
    expect(statsLines()[0]).toMatchObject({
      shortHolds: 2, shortHoldsStarved: 1, shortHoldsUnseen: 1,
      shortGapsNotHeld: {
        starved: { n: 1, gapMsMax: 420, majorFaultsMax: 0, minorFaultsMax: 40, involuntaryMax: 900, voluntaryMax: 12 },
        unseen: { n: 1, gapMsMax: 400, majorFaultsMax: 0, minorFaultsMax: 2, involuntaryMax: 0, voluntaryMax: 31 },
      },
    })
  })

  it('the faults a ms of the thread\'s CPU explains are the system\'s own: the same gap is a wait for memory on macOS and explained on Linux', async () => {
    // 5 ms of CPU and 656 minor faults: 256 beyond macOS's 80 a ms, none beyond Linux's 512 a ms.
    const minor = 5 * FAULTS_PER_CPU_MS_DARWIN + UNSAMPLED_MINOR_FAULTS_MIN
    expect(minor).toBeLessThan(5 * FAULTS_PER_CPU_MS)
    await start({ platform: 'darwin' })
    _noteShortHoldForTest(quiet(5, 420, 5, counts(0, minor, 3)))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    expect(records()[0]).toMatchObject({ gapMs: 420, threadCpuMs: 5, minorFaults: minor, slice: null, reason: 'unsampled-faults' })
    await stopStallRecorder()

    warns = []
    fp = samplerOnTheRealClock()
    await start({ platform: 'linux' })
    _noteShortHoldForTest(quiet(5, 420, 5, counts(0, minor, 3)))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(1), { timeout: 30_000, interval: 10 })
    expect(stats()).toMatchObject({ noted: 1, unseen: 1, records: 0 })
    expect(records()).toEqual([])
  })

  it('on macOS a gap that reads starved keeps a record with no slice, under a cap of its own that takes no hold\'s place; on Linux it is only counted', async () => {
    await start({ platform: 'darwin', starvedRecordsMaxPerHour: 2, sliceMaxPerHour: 1 })
    // As the Mac's quiet waits read on 2026-12-15: little CPU, a few minor faults, over a hundred involuntary switches.
    _noteShortHoldForTest(quiet(5, 355, 13, counts(0, 16, 128, 1)))
    _noteShortHoldForTest(quiet(1_000, 344, 2, counts(0, 6, 114, 1)))
    // A third is past the cap of two: counted. A stop keeps nothing on macOS either.
    _noteShortHoldForTest(quiet(2_000, 400, 4, counts(0, 9, 300)))
    _noteShortHoldForTest(quiet(3_000, 400, 0, counts(0, 2, 0, 25)))
    // A hold after them: the hour's one record of a hold is still free.
    _noteShortHoldForTest(gap(4_000, 300))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(5), { timeout: 30_000, interval: 10 })
    await vi.waitFor(() => expect(records()).toHaveLength(3), { timeout: 30_000, interval: 20 })
    const waits = records().filter((r) => r.reason === KERNEL_WAIT_REASON)
    expect(waits.map((r) => r.gapMs)).toEqual([355, 344])
    expect(waits[0]).toMatchObject({
      gapMs: 355, holdMinMs: 255, threadCpuMs: 13, sampledMs: 0, majorFaults: 0, minorFaults: 16, involuntarySwitches: 128, voluntarySwitches: 1,
      load1: expect.any(Number), stacks: [], slice: null, profile: null, reason: 'unsampled-kernel-wait-or-starved',
    })
    // What the memory was like goes with it: that is what the record is for.
    expect(waits[0]).toHaveProperty('memoryPressure')
    // The hold has its record and its slice.
    expect(records().filter((r) => typeof r.slice === 'string').map((r) => r.gapMs)).toEqual([300])
    expect(sliceFiles()).toHaveLength(1)
    expect(stats()).toMatchObject({ noted: 5, starved: 3, starvedRecords: 2, unseen: 1, records: 1, written: 1, capped: 0, unfiled: 0 })
    await stopStallRecorder()

    warns = []
    fp = samplerOnTheRealClock()
    await start({ platform: 'linux', starvedRecordsMaxPerHour: 2 })
    _noteShortHoldForTest(quiet(5, 355, 13, counts(0, 16, 128, 1)))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(1), { timeout: 30_000, interval: 10 })
    expect(stats()).toMatchObject({ noted: 1, starved: 1, starvedRecords: 0, records: 0 })
    expect(records()).toEqual([])
  })

  it('on macOS the record of a starved gap takes no hold\'s place in its window: the window still keeps 60 holds', async () => {
    await start({ platform: 'darwin', sliceMaxPerHour: 2 })
    // Three gaps that read starved, each with its record. Then 61 holds.
    for (let i = 0; i < 3; i++) _noteShortHoldForTest(quiet(5 + i * 400, 300, 2, counts(0, 6, 114, 1)))
    for (let i = 0; i < 61; i++) _noteShortHoldForTest(gap(2_000 + i * 400, 300))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(64), { timeout: 30_000, interval: 20 })
    await vi.waitFor(() => expect(records()).toHaveLength(5), { timeout: 30_000, interval: 20 })
    expect(records().filter((r) => r.reason === KERNEL_WAIT_REASON)).toHaveLength(3)
    // The 60 holds: two records and 58 past the hourly cap. The 61st is past its window's limit.
    expect(stats()).toMatchObject({ noted: 64, starved: 3, starvedRecords: 3, records: 2, capped: 58, unfiled: 1 })
  })

  it('a gap the machine slept through is no hold: the wall clock ran a minute further than the monotonic one', async () => {
    await start()
    // Two runs of the timer 400 ms apart on the monotonic clock and a minute apart on the wall clock.
    const m = mono()
    const w = Date.now()
    const cpuUs = readLoopCpuUs()
    _checkpointTimerRunForTest(m, cpuUs, w)
    _checkpointTimerRunForTest(m + 400, cpuUs + 300_000, w + 60_400)
    expect(_stallRecorderStats().slices).toMatchObject({ slept: 1, noted: 0 })
    // The same gap with the two clocks in step is a hold.
    fp.code(m + 400, m + 800)
    _checkpointTimerRunForTest(m + 800, cpuUs + 600_000, w + 60_800)
    expect(_stallRecorderStats().slices).toMatchObject({ slept: 1, noted: 1 })
    await _rotateNowForTest()
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    expect(records()[0]).toMatchObject({ gapMs: 400, threadCpuMs: 300 })
    expect(sliceFiles()).toHaveLength(1)
  })

  it('past the hourly count the holds are only counted, in one line', async () => {
    await start({ sliceMaxPerHour: 2 })
    for (let i = 0; i < 5; i++) _noteShortHoldForTest(gap(5 + i * 500, 260 + i * 10))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(_stallRecorderStats().slices.capped).toBe(3), { timeout: 30_000, interval: 20 })
    await vi.waitFor(() => expect(sliceFiles()).toHaveLength(2), { timeout: 30_000, interval: 20 })
    // A slice's record is logged once its file is written.
    await vi.waitFor(() => expect(records()).toHaveLength(2), { timeout: 30_000, interval: 20 })
    expect(records().map((r) => r.gapMs)).toEqual([260, 270])
    expect(capLines()).toEqual([])
    _tellCappedForTest()
    _tellCappedForTest()
    const past = _recorderObserverForTest().shortHolds!(-Infinity).filter((h) => h.cap === 'past').map((h) => h.id)
    expect(past).toHaveLength(3)
    expect(capLines()).toEqual([{ holds: 3, longestGapMs: 300, maxPerHour: 2, maxBytesPerHour: 2 * 1048576, holdIds: past }])
    expect(records()).toHaveLength(2)
  })

  it('a hold of half a second or more has places of its own past the hourly count, up to their own number', async () => {
    await start({ sliceMaxPerHour: 1, longHoldsMaxPerHour: 1 })
    for (const [i, ms] of [260, 300, 620, 700].entries()) _noteShortHoldForTest(gap(5 + i * 900, ms))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().capped).toBe(2), { timeout: 30_000, interval: 20 })
    await vi.waitFor(() => expect(records()).toHaveLength(2), { timeout: 30_000, interval: 20 })
    expect(records().map((r) => r.gapMs)).toEqual([260, 620])
    expect((records()[1]!.stacks as unknown[]).length).toBeGreaterThan(0)
    // Not cut yet: a short hold finds no place, and a long one finds none either once theirs are taken.
    _noteShortHoldForTest(gap(4_000, 900))
    expect(_recorderObserverForTest().shortHolds!(-Infinity).at(-1)).toMatchObject({ gapMs: 900, cap: 'full' })
  })

  it('while the short holds\' places are full, a long hold not cut yet is not marked as past the cap', async () => {
    await start({ sliceMaxPerHour: 1, longHoldsMaxPerHour: 1 })
    _noteShortHoldForTest(gap(5, 260))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    _noteShortHoldForTest(gap(1_000, 300))
    _noteShortHoldForTest(gap(2_000, 800))
    expect(_recorderObserverForTest().shortHolds!(-Infinity).slice(1).map((h) => h.cap ?? null)).toEqual(['full', null])
  })

  it('past the hourly bytes a long hold keeps its record and its stacks, without the file', async () => {
    await start({ sliceMaxBytesPerHour: 1 })
    _noteShortHoldForTest(gap(5, 700))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    expect(records()[0]).toMatchObject({ gapMs: 700, slice: null, reason: 'past-hourly-bytes' })
    expect((records()[0]!.stacks as unknown[]).length).toBeGreaterThan(0)
    expect(sliceFiles()).toEqual([])
  })

  it('each hold on a stall line says what the cap made of it: the one that took the last slot has its record and no mark', async () => {
    await start({ sliceMaxPerHour: 2 })
    const observer = _recorderObserverForTest()
    const holds = () => observer.shortHolds!(-Infinity)
    for (let i = 0; i < 3; i++) _noteShortHoldForTest(gap(5 + i * 500, 260 + i * 10))
    // Not cut yet, and the cap not full: nothing to say.
    expect(holds().map((h) => h.cap ?? null)).toEqual([null, null, null])
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().capped).toBe(1), { timeout: 30_000, interval: 20 })
    await vi.waitFor(() => expect(records()).toHaveLength(2), { timeout: 30_000, interval: 20 })
    const [a, b, c] = holds()
    expect(records().map((r) => r.holdId)).toEqual([a!.id, b!.id])
    // The second took the last slot of the hour: it has its record, and the cap full now does not mark it.
    expect([a, b]).toEqual([{ id: a!.id, gapMs: 260 }, { id: b!.id, gapMs: 270 }])
    // The third came later in the same window, past the cap: no record, and its mark says so.
    expect(c).toEqual({ id: c!.id, gapMs: 280, cap: 'past' })
    // A hold noted now, in the open window, is not cut yet while the cap is full.
    _noteShortHoldForTest(gap(2_000, 300))
    expect(holds()[3]).toMatchObject({ gapMs: 300, cap: 'full' })
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().capped).toBe(2), { timeout: 30_000, interval: 20 })
    const d = holds()[3]!
    expect(d.cap).toBe('past')
    // The cap's own line names them: a stall line written before a hold was cut is matched by id.
    _tellCappedForTest()
    expect(capLines()).toEqual([{ holds: 2, longestGapMs: 300, maxPerHour: 2, maxBytesPerHour: 2 * 1048576, holdIds: [c!.id, d.id] }])
    expect(records()).toHaveLength(2)
  })

  it('a hold is on the line of the look that noted it, not on the next one\'s too', async () => {
    await start()
    const g = gap(5, 300)
    _noteShortHoldForTest(g)
    const seen = (since: number) => _recorderObserverForTest().shortHolds!(since).map((h) => h.gapMs)
    // The window or probe before the hold; its timer's last run may be up to 100 ms older than that look.
    expect(seen(g.fromMono + 100)).toEqual([300])
    // The look that noted it reads its own clock first, so the hold's end is a moment later than it.
    expect(seen(g.toMono - 1)).toEqual([])
  })

  it('past the hourly cap a gap is still judged first: a stop is not counted with the capped holds, and its length is not their longest', async () => {
    await start({ sliceMaxPerHour: 1 })
    _noteShortHoldForTest(gap(5, 300))
    // Past the cap: a hold, then a stop and a starved gap, each longer than the hold.
    _noteShortHoldForTest(gap(1_000, 280))
    _noteShortHoldForTest(quiet(2_000, 900, 0, NONE))
    _noteShortHoldForTest(quiet(4_000, 800, 3, counts(0, 5, 400)))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(4), { timeout: 30_000, interval: 10 })
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    expect(stats()).toMatchObject({ noted: 4, records: 1, capped: 1, unseen: 1, starved: 1 })
    _tellCappedForTest()
    const past = _recorderObserverForTest().shortHolds!(-Infinity).filter((h) => h.cap === 'past')
    expect(past.map((h) => h.gapMs)).toEqual([280])
    expect(capLines()).toEqual([{ holds: 1, longestGapMs: 280, maxPerHour: 1, maxBytesPerHour: 2 * 1048576, holdIds: [past[0]!.id] }])
  })

  it('past the hourly bytes a hold is only counted, and a slice over the file limit keeps its record without a file', async () => {
    await start({ sliceMaxBytesPerHour: 1 })
    _noteShortHoldForTest(gap(5, 300))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(_stallRecorderStats().slices.capped).toBe(1), { timeout: 30_000, interval: 20 })
    expect(records()).toEqual([])
    expect(sliceFiles()).toEqual([])
    await stopStallRecorder()
    expect(capLines().map((d) => d.holds)).toEqual([1])

    fp = samplerOnTheRealClock()
    await start({ sliceMaxFileBytes: 200 })
    _noteShortHoldForTest(gap(5, 300))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    expect(records()[0]).toMatchObject({ slice: null, reason: 'too-large', gapMs: 300 })
    expect((records()[0]!.stacks as Array<{ frames: string[] }>)[0]!.frames[0]).toBe('busyWork /srv/app/work.ts:42')
    expect(sliceFiles()).toEqual([])
  })

  it('a window too large to index in one turn is not cut: its hold keeps a record that says so, with no slice', async () => {
    fp = samplerOnTheRealClock(SLICE_WINDOW_MAX_NODES)
    await start()
    _noteShortHoldForTest(gap(5, 300))
    await _rotateNowForTest()
    // A hold the profile sampled while the thread burned next to nothing (a wait inside a call): the samples alone say so.
    _noteShortHoldForTest(gap(1_000, 300, 4))
    // And a gap nothing was sampled in: no hold here either.
    _noteShortHoldForTest(quiet(2_000, 300, 4, NONE))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(3), { timeout: 30_000, interval: 10 })
    await vi.waitFor(() => expect(records()).toHaveLength(2), { timeout: 30_000, interval: 20 })
    expect(records()[0]).toMatchObject({ gapMs: 300, threadCpuMs: 300, slice: null, reason: 'window-too-large', stacks: [] })
    expect(records()[1]).toMatchObject({ gapMs: 300, threadCpuMs: 4, slice: null, reason: 'window-too-large', stacks: [] })
    // Fifteen samples 20 ms apart inside each: what they stand for is read without the window's index.
    for (const r of records()) {
      expect(r.sampledMs as number).toBeGreaterThanOrEqual(240)
      expect(r.sampledMs as number).toBeLessThanOrEqual(300)
    }
    expect(sliceFiles()).toEqual([])
    expect(stats()).toMatchObject({ noted: 3, records: 2, written: 0, unseen: 1, cuts: 3 })
  })

  it('a window keeps 60 holds: a gap that was none takes no hold\'s place, and a hold past the 60 is only counted', async () => {
    await start({ sliceMaxPerHour: 2 })
    // A starved minute first: 60 gaps nothing ran in. Then 61 holds.
    for (let i = 0; i < 60; i++) _noteShortHoldForTest(quiet(5 + i * 400, 300, 0, NONE))
    for (let i = 0; i < 61; i++) _noteShortHoldForTest(gap(30_000 + i * 400, 300))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(121), { timeout: 30_000, interval: 20 })
    await vi.waitFor(() => expect(records()).toHaveLength(2), { timeout: 30_000, interval: 20 })
    // The 60 holds: two records and 58 past the hourly cap. The 61st is past its window's limit.
    expect(stats()).toMatchObject({ noted: 121, unseen: 60, records: 2, capped: 58, unfiled: 1 })
  })

  it('a window files 240 gaps: one more is counted and nothing else', async () => {
    await start()
    for (let i = 0; i < 241; i++) _noteShortHoldForTest(quiet(5 + i * 400, 300, 0, NONE))
    expect(stats()).toMatchObject({ noted: 241, unfiled: 1 })
    await _rotateNowForTest()
    await vi.waitFor(() => expect(stats().cuts).toBe(240), { timeout: 30_000, interval: 20 })
    expect(stats()).toMatchObject({ noted: 241, unseen: 240, unfiled: 1, records: 0 })
  })

  it('in a window kept whole, a short hold inside the kept stall is the stall\'s, and another names the whole file', async () => {
    await start({ profileMinMs: 1_000 })
    const now = mono()
    // A stall of 1.5 s whose probe second holds the first gap; the second gap is three seconds on.
    const inside = gap(200, 300)
    const apart = gap(3_000, 320)
    _noteShortHoldForTest(inside)
    _noteShortHoldForTest(apart)
    _recorderObserverForTest().reported({ lateByMs: 1_500, holdStartMono: now, dueMono: now + 1_000, holdEndMono: now + 2_500, wallNow: Date.now() + 2_500, suspectSection: null })
    await _rotateNowForTest()
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    const whole = fs.readdirSync(dir).filter((n) => n.startsWith('stall-') && n.endsWith('.cpuprofile'))
    expect(whole).toHaveLength(1)
    expect(records()[0]).toMatchObject({ gapMs: 320, slice: null, profile: path.join(dir, whole[0]!) })
    expect(sliceFiles()).toEqual([])
    expect(_stallRecorderStats().slices).toMatchObject({ noted: 2, records: 1, written: 0 })
  })

  it('a gap filed into a window while its gaps are being cut is taken by that pass: each gap is cut once', async () => {
    await start()
    // A hold that ended before the rotation and is reported after it (its timer run came late).
    const late = gap(0, 260)
    _noteShortHoldForTest(gap(2_000, 300))
    _noteShortHoldForTest(gap(3_000, 310))
    await clockPast(late.fromMono + 150)
    // The rotation begins a pass over the first two; the third is filed before that pass has had a turn.
    await _rotateNowForTest()
    _noteShortHoldForTest(late)
    await vi.waitFor(() => expect(records().length).toBeGreaterThanOrEqual(3), { timeout: 30_000, interval: 20 })
    expect(stats()).toMatchObject({ noted: 3, cuts: 3, records: 3, written: 3 })
    expect(records().map((r) => r.gapMs).sort()).toEqual([260, 300, 310])
    expect(new Set(records().map((r) => r.holdId)).size).toBe(3)
    expect(sliceFiles()).toHaveLength(3)
  })

  it('a hold of a second or more at a window\'s edge is its stall\'s alone: its gap, filed into the ended window, waits for the probe', async () => {
    await start({ profileMinMs: 1_000 })
    // Another short hold of the same window, filed while it was open.
    _noteShortHoldForTest(gap(5_000, 280))
    // The long hold began as the window was about to end: its timer run and its probe come after the rotation.
    const long = gap(0, 1_200)
    await clockPast(long.fromMono + 150)
    await _rotateNowForTest()
    // As the probe's path does in one turn of the loop: the gap first, then the stall.
    _noteShortHoldForTest(long)
    const longId = _recorderObserverForTest().shortHolds!(-Infinity).at(-1)!.id
    _recorderObserverForTest().reported({ lateByMs: 1_100, holdStartMono: long.fromMono, dueMono: long.fromMono + 100, holdEndMono: long.toMono, wallNow: Date.now(), suspectSection: null, holdIds: [longId] })
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    // The stall line may name the hold by its id, and the only record of it is the stall's.
    const stallLines = warns.filter(([m]) => m === STALL_RECORD_MESSAGE || m === MACHINE_STALL_RECORD_MESSAGE).map(([, d]) => d)
    expect(stallLines.map((d) => d.holdIds)).toEqual([[longId]])
    expect(records().map((d) => d.holdId)).not.toContain(longId)
    const whole = fs.readdirSync(dir).filter((n) => n.startsWith('stall-') && n.endsWith('.cpuprofile'))
    expect(whole).toHaveLength(1)
    // The other hold's record names the whole file. The long hold has the window: no record of its own, no slice.
    expect(records()[0]).toMatchObject({ gapMs: 280, slice: null, profile: path.join(dir, whole[0]!) })
    expect(sliceFiles()).toEqual([])
    expect(stats()).toMatchObject({ noted: 2, records: 1, written: 0, cuts: 1 })
  })

  it('a pass over a window\'s gaps ends with the run of the recorder it began in: the next run cuts nothing of it', async () => {
    await start()
    for (let i = 0; i < 3; i++) _noteShortHoldForTest(gap(5 + i * 400, 300))
    // The rotation begins the pass; the recorder stops and starts again before the pass has had a turn.
    await _rotateNowForTest()
    await stopStallRecorder()
    fp = samplerOnTheRealClock()
    await start()
    for (let i = 0; i < 3; i++) await turns()
    expect(stats()).toMatchObject({ noted: 0, cuts: 0, records: 0, written: 0 })
    expect(records()).toEqual([])
    expect(sliceFiles()).toEqual([])
  })

  it('is off in the test runner unless asked, and has its own switch', async () => {
    expect(stallSlicesEnabled({})).toBe(true)
    expect(stallSlicesEnabled({ VITEST: 'true' })).toBe(false)
    expect(stallSlicesEnabled({ VITEST: 'true', WALNUT_STALL_SLICES: '1' })).toBe(true)
    expect(stallSlicesEnabled({ WALNUT_STALL_SLICES: '0' })).toBe(false)
    await start({ slices: false })
    _noteShortHoldForTest(gap(5, 300))
    await _rotateNowForTest()
    await turns()
    expect(_stallRecorderStats().slices.noted).toBe(0)
    expect(sliceFiles()).toEqual([])
  })
})

describe('judgeGap', () => {
  const g = (gapMs: number, cpuMs: number, c: GapCounts | null = null) => ({ gapMs, cpuMs, counts: c })

  it('a hold is the thread\'s own CPU, or code the profile sampled, for half of the least the hold lasted', () => {
    // A gap of 400 ms: the hold lasted 300 at least.
    expect(judgeGap(g(400, 150), 0, 'linux')).toBe('held')
    expect(judgeGap(g(400, 149), 0, 'linux')).toBe('stopped')
    expect(judgeGap(g(400, 0), 150, 'linux')).toBe('held')
    expect(judgeGap(g(400, 0), 149, 'linux')).toBe('stopped')
    // Whatever the process counted meanwhile.
    expect(judgeGap(g(400, 150, counts(90, 90_000, 900)), 0, 'linux')).toBe('held')
  })

  it('page faults make a record only beyond what the thread\'s own CPU explains: busy code and then a stop is still a stop', () => {
    // 60 ms of code that allocates, then stopped: 20,000 minor faults, 333 for each ms of CPU.
    expect(judgeGap(g(500, 60, counts(0, 20_000, 0)), 0, 'linux')).toBe('stopped')
    const explained = 60 * FAULTS_PER_CPU_MS
    expect(judgeGap(g(500, 60, counts(0, explained + UNSAMPLED_MINOR_FAULTS_MIN - 1, 0)), 0, 'linux')).toBe('stopped')
    expect(judgeGap(g(500, 60, counts(0, explained + UNSAMPLED_MINOR_FAULTS_MIN, 0)), 0, 'linux')).toBe('faults')
    expect(judgeGap(g(500, 0, counts(UNSAMPLED_MAJOR_FAULTS_MIN - 1, 0, 0)), 0, 'linux')).toBe('stopped')
    expect(judgeGap(g(500, 0, counts(UNSAMPLED_MAJOR_FAULTS_MIN, 0, 0)), 0, 'linux')).toBe('faults')
  })

  it('few faults and many involuntary switches is starved, few of both is stopped, and faults come first', () => {
    // Shapes measured on 2026-12-16 (stall-recorder-short.ts): a stopped process, an idle one, a quiet wait in the kernel.
    expect(judgeGap(g(480, 1, counts(0, 2, 0)), 0, 'linux')).toBe('stopped')
    expect(judgeGap(g(300, 0, counts(0, 7, 17)), 0, 'linux')).toBe('stopped')
    expect(judgeGap(g(355, 13, counts(0, 16, 128)), 0, 'linux')).toBe('starved')
    expect(judgeGap(g(500, 2, counts(0, 16, STARVED_SWITCHES_MIN - 1)), 0, 'linux')).toBe('stopped')
    expect(judgeGap(g(500, 2, counts(0, 16, STARVED_SWITCHES_MIN)), 0, 'linux')).toBe('starved')
    expect(judgeGap(g(500, 2, counts(0, 5_000, 128)), 0, 'linux')).toBe('faults')
    // Counts that could not be read say nothing.
    expect(judgeGap(g(500, 2, null), 0, 'linux')).toBe('stopped')
    // The voluntary switches change nothing: they are kept to read, not judged.
    expect(judgeGap(g(480, 1, counts(0, 2, 0, 900)), 0, 'linux')).toBe('stopped')
  })

  it('on macOS a ms of the thread\'s CPU explains 80 minor faults, on Linux 512', () => {
    // Above the highest rates seen: 65 a ms on the Mac (16 KB pages), 436 on a Linux host (4 KB pages).
    expect(FAULTS_PER_CPU_MS_DARWIN).toBe(80)
    expect(FAULTS_PER_CPU_MS).toBe(512)
    // 87 ms of code at the Mac's highest rate, 5,662 minor faults, then a stop: a stop on both.
    expect(judgeGap(g(500, 87, counts(0, 5_662, 0)), 0, 'darwin')).toBe('stopped')
    expect(judgeGap(g(500, 87, counts(0, 5_662, 0)), 0, 'linux')).toBe('stopped')
    // A wait with 5 ms of CPU and 700 minor faults: macOS excuses 400 of them, Linux all.
    expect(judgeGap(g(500, 5, counts(0, 700, 3)), 0, 'darwin')).toBe('faults')
    expect(judgeGap(g(500, 5, counts(0, 700, 3)), 0, 'linux')).toBe('stopped')
    expect(judgeGap(g(500, 5, counts(0, 5 * FAULTS_PER_CPU_MS_DARWIN + UNSAMPLED_MINOR_FAULTS_MIN - 1, 3)), 0, 'darwin')).toBe('stopped')
    // The starved line is the same on both: what becomes of a starved gap differs (sliceOne).
    expect(judgeGap(g(355, 13, counts(0, 16, 128, 1)), 0, 'darwin')).toBe('starved')
  })
})

describe('slice retention', () => {
  it('slices and whole windows are pruned apart: neither counts against the other', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-slices-keep-'))
    try {
      const put = (name: string, ageMs: number): void => {
        fs.writeFileSync(path.join(dir, name), 'x'.repeat(100))
        const at = new Date(Date.now() - ageMs)
        fs.utimesSync(path.join(dir, name), at, at)
      }
      for (let i = 0; i < 3; i++) { put(`stall-2026121${i}T000000Z-1500ms-1.cpuprofile`, i * 60_000); put(`stall-2026121${i}T000000Z-1500ms-1.json`, i * 60_000) }
      for (let i = 0; i < 5; i++) put(`slice-2026121${i}T000000Z-300ms-1-${i}.cpuprofile`, i * 60_000)
      // A crash's leftover of each kind, its writer long gone.
      put('.tmp-999999999-slice-20261210T000000Z-300ms-1-9.cpuprofile', 0)
      const names = (prefix: string): string[] => fs.readdirSync(dir).filter((n) => n.startsWith(prefix)).sort()
      await pruneStallDir(dir, { maxFiles: 2, maxAgeMs: 86_400_000, maxBytes: 1 << 30 }, 'slice-')
      expect(names('slice-')).toEqual(['slice-20261210T000000Z-300ms-1-0.cpuprofile', 'slice-20261211T000000Z-300ms-1-1.cpuprofile'])
      expect(names('stall-')).toHaveLength(6)
      expect(names('.tmp-')).toEqual([])
      await pruneStallDir(dir, { maxFiles: 1, maxAgeMs: 86_400_000, maxBytes: 1 << 30 })
      expect(names('stall-')).toEqual(['stall-20261210T000000Z-1500ms-1.cpuprofile', 'stall-20261210T000000Z-1500ms-1.json'])
      expect(names('slice-')).toHaveLength(2)
      // Bytes: 150 holds one slice of 100.
      await pruneStallDir(dir, { maxFiles: 10, maxAgeMs: 86_400_000, maxBytes: 150 }, 'slice-')
      expect(names('slice-')).toEqual(['slice-20261210T000000Z-300ms-1-0.cpuprofile'])
      expect(names('stall-')).toHaveLength(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('cutSlice', () => {
  // Samples every 20 ms from 20 ms to 2 s: `busyWork` on top, but `(idle)` from 1.0 to 1.2 s.
  const IDLE = { id: 5, callFrame: { functionName: '(idle)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, children: [] }
  const nodes = [{ ...NODES[0]!, children: [2, 4, 5] }, ...NODES.slice(1), IDLE]
  const times = Array.from({ length: 100 }, (_, i) => (i + 1) * 20_000)
  const profile = { nodes, startTime: 0, endTime: 2_000_000, samples: times.map((t) => (t > 1_000_000 && t <= 1_200_000 ? 5 : 3)), timeDeltas: times.map(() => 20_000) }
  const ix = indexProfile(profile)!

  it('keeps the samples of the hold and 50 ms either side, on the window\'s own clock', () => {
    const s = cutSlice(ix, 400_000, 700_000, 20_000)!
    let t = s.profile.startTime
    const kept = s.profile.timeDeltas!.map((d) => (t += d))
    expect(kept[0]).toBe(360_000)
    expect(kept.at(-1)).toBe(740_000)
    expect(kept).toHaveLength(20)
    expect(s.profile.startTime).toBe(350_000)
    expect(s.profile.endTime).toBe(750_000)
    expect(s).toMatchObject({ samples: 20, held: 16, heldCode: 16 })
    // Sixteen samples 20 ms apart: fifteen stand for 20 ms each, the last one is at the hold's end.
    expect(s.sampledMs).toBe(300)
    expect(s.stacks).toEqual([{ share: 1, frames: ['busyWork /srv/app/work.ts:42', 'serve /srv/app/server.ts:10'] }])
    expect(s.profile.nodes.map((n) => [n.id, n.hitCount])).toEqual([[1, 0], [2, 0], [3, 20]])
  })

  it('counts only the time samples with code stand for, each for at most two sampling intervals', () => {
    // 0.9 to 1.3 s: code up to 1.0 s and from 1.2 s, idle between.
    const s = cutSlice(ix, 900_000, 1_300_000, 20_000)!
    expect(s).toMatchObject({ held: 21, heldCode: 11 })
    expect(s.sampledMs).toBe(200)
    // A sampler that came every 20 ms but is told its interval is 5: each sample stands for 10 ms,
    // and the sixteenth, at the hold's very end, for nothing.
    expect(cutSlice(ix, 400_000, 700_000, 5_000)!.sampledMs).toBe(150)
    expect(cutSlice(ix, 3_000_000, 3_300_000, 20_000)).toBeNull()
  })

  it('cuts a name at its limit and a url at its query, its fragment and its user', () => {
    expect(sliceName('f'.repeat(SLICE_NAME_MAX))).toBe('f'.repeat(SLICE_NAME_MAX))
    expect(sliceName('g'.repeat(1_463))).toBe(`${'g'.repeat(SLICE_NAME_MAX - 3)}...`)
    expect(sliceName('a\nb\u0007c')).toBe('a b c')
    expect(sliceName(undefined)).toBe('')
    expect(sliceUrl('file:///srv/app/server.ts?build=41#top')).toBe('file:///srv/app/server.ts')
    expect(sliceUrl('https://someone:secret@example.test/lib.js?x=1')).toBe('https://example.test/lib.js')
    expect(sliceUrl('data:text/javascript;base64,AAAA')).toBe('data:')
    expect(sliceUrl('blob:https://example.test/0b9d')).toBe('blob:')
    expect(sliceUrl('node:fs')).toBe('node:fs')
    expect(sliceUrl(`file:///${'d/'.repeat(400)}x.ts`)).toHaveLength(SLICE_URL_MAX)
    expect(sliceUrl(42)).toBe('')
  })

  it('has nothing to cut from a profile with no samples', () => {
    expect(indexProfile({ nodes, startTime: 0, endTime: 1, samples: [], timeDeltas: [] })).toBeNull()
  })
})
