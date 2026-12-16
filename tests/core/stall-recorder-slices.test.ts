/**
 * The stall recorder's slices of short holds (src/core/stall-recorder-slice.ts, -short.ts, and
 * noteShortHold in stall-recorder.ts): what a slice holds, what is no hold (a sleep, a stopped
 * process), the hourly caps, the window kept whole, the switch, retention and the cut itself.
 *
 * The guard that every real hold of 300 ms leaves a slice is
 * tests/core/stall-recorder-short-hold-guard.test.ts; the real inspector runs in
 * tests/core/stall-recorder-profile.test.ts. Here the sampler is a stand-in on the real clock
 * (stall-recorder-slice-fakes.ts) that samples only where the test says the thread was in code,
 * so a gap this test did not make (a busy host holding the test process) has nothing sampled in
 * it and leaves nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  startStallRecorder, stopStallRecorder, stallSlicesEnabled, _noteShortHoldForTest, _recorderObserverForTest, _rotateNowForTest,
  _stallRecorderStats, _tellCappedForTest, type StallRecorderOptions,
} from '../../src/core/stall-recorder.js'
import { _checkpointTimerRunForTest, cpuCheckpoints } from '../../src/core/stall-recorder-checkpoints.js'
import { pruneStallDir } from '../../src/core/stall-recorder-retention.js'
import { cutSlice, indexProfile, sliceName, sliceUrl, SLICE_NAME_MAX, SLICE_URL_MAX, SLICE_WINDOW_MAX_NODES } from '../../src/core/stall-recorder-slice.js'
import { readLoopCpuUs } from '../../src/core/stall-recorder-hold.js'
import { log } from '../../src/logging/index.js'
import { mono, NODES, samplerOnTheRealClock, turns, waitInACall, type SliceFile } from './stall-recorder-slice-fakes.js'

describe('the slices of short holds', () => {
  let dir: string
  let warns: Array<[string, Record<string, unknown>]>
  let fp: ReturnType<typeof samplerOnTheRealClock>

  const start = async (options: StallRecorderOptions = {}): Promise<void> => {
    expect(await startStallRecorder({ force: true, dir, windowMs: 3_600_000, postStallMs: 3_600_000, profiler: fp.driver, systemContext: false, slices: true, ...options })).toBe(true)
    // The timer has run once: a gap is between two of its runs.
    await vi.waitFor(() => expect([...cpuCheckpoints()].length).toBeGreaterThan(0), { timeout: 30_000, interval: 10 })
  }
  const sliceFiles = (): SliceFile[] => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((name) => name.startsWith('slice-') && name.endsWith('.cpuprofile'))
    .map((name) => ({ name, ...JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Omit<SliceFile, 'name'> }))
  const records = (): Array<Record<string, unknown>> => warns.filter(([m, d]) => m === 'event-loop stall flight record' && typeof d.holdId === 'string').map(([, d]) => d)
  /** A gap as the checkpoint timer reports it, `ms` long, starting `inMs` from now, with code sampled all through it. */
  const gap = (inMs: number, ms: number, cpuMs = ms) => {
    const fromMono = mono() + inMs
    fp.code(fromMono, fromMono + ms)
    const fromWall = Date.now() + inMs
    return { fromMono, toMono: fromMono + ms, cpuMs, fromWall, toWall: fromWall + ms }
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-slices-'))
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

  it('a slice holds function names, where each is, and sample times, and nothing else of the window', async () => {
    await start()
    _noteShortHoldForTest(gap(5, 300))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(sliceFiles()).toHaveLength(1), { timeout: 30_000, interval: 20 })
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
    await start()
    const span = waitInACall(400)
    fp.code(...span)
    await turns()
    await _rotateNowForTest()
    await vi.waitFor(() => expect(records().length).toBeGreaterThanOrEqual(1), { timeout: 30_000, interval: 20 })
    const record = records().find((r) => Date.parse(r.holdStart as string) <= Date.now())!
    expect(record.gapMs as number).toBeGreaterThanOrEqual(400)
    expect(record.threadCpuMs as number).toBeLessThan((record.gapMs as number) / 4)
    expect(record.sampledMs as number).toBeGreaterThanOrEqual(200)
    expect(record.slice).toMatch(/slice-.*\.cpuprofile$/)
  })

  it('a gap the thread neither ran in nor was sampled in is no hold: a stopped process leaves no slice and no record', async () => {
    await start()
    // As a stop looks from inside: the clocks go on, the thread burns nothing, and no sample is taken.
    waitInACall(400)
    await turns()
    await vi.waitFor(() => expect(_stallRecorderStats().slices.noted).toBeGreaterThanOrEqual(1), { timeout: 30_000, interval: 10 })
    await _rotateNowForTest()
    await vi.waitFor(() => expect(_stallRecorderStats().slices.unseen).toBeGreaterThanOrEqual(1), { timeout: 30_000, interval: 10 })
    expect(_stallRecorderStats().slices.unseen).toBe(_stallRecorderStats().slices.noted)
    expect(records()).toEqual([])
    expect(sliceFiles()).toEqual([])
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
    expect(warns.filter(([m]) => m === 'event-loop short holds past the hourly slice cap')).toEqual([])
    _tellCappedForTest()
    _tellCappedForTest()
    expect(warns.filter(([m]) => m === 'event-loop short holds past the hourly slice cap').map(([, d]) => d))
      .toEqual([{ holds: 3, longestGapMs: 300, maxPerHour: 2, maxBytesPerHour: 2 * 1048576 }])
    expect(records()).toHaveLength(2)
  })

  it('past the hourly bytes a hold is only counted, and a slice over the file limit keeps its record without a file', async () => {
    await start({ sliceMaxBytesPerHour: 1 })
    _noteShortHoldForTest(gap(5, 300))
    await _rotateNowForTest()
    await vi.waitFor(() => expect(_stallRecorderStats().slices.capped).toBe(1), { timeout: 30_000, interval: 20 })
    expect(records()).toEqual([])
    expect(sliceFiles()).toEqual([])
    await stopStallRecorder()
    expect(warns.filter(([m]) => m === 'event-loop short holds past the hourly slice cap').map(([, d]) => d.holds)).toEqual([1])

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
    await vi.waitFor(() => expect(records()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    expect(records()[0]).toMatchObject({ gapMs: 300, threadCpuMs: 300, sampledMs: 0, slice: null, reason: 'window-too-large', stacks: [] })
    expect(sliceFiles()).toEqual([])
    expect(_stallRecorderStats().slices).toMatchObject({ noted: 1, records: 1, written: 0, cuts: 1 })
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
