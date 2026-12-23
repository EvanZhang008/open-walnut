/**
 * Stall flight recorder (src/core/stall-recorder.ts): the env switches, which
 * profile window a stall lands in, retention, and the probe wiring that hands a
 * late tick to the recorder. The profiler is a stand-in here;
 * tests/core/stall-recorder-profile.test.ts drives the real inspector. The
 * verdict is in stall-recorder-verdict.test.ts, the flight record's use of the
 * kept profile in stall-recorder-flight.test.ts, and the hold span on real CPU
 * (checkpoints placed by hand, and the running recorder's own) in
 * stall-recorder-running.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  stallRecorderEnabled,
  startStallRecorder,
  stopStallRecorder,
  _stallRecorderStats,
  _rotateNowForTest,
  _recorderObserverForTest,
  keepProfileForBurst,
  type ProfilerDriver,
} from '../../src/core/stall-recorder.js'
import { profileTopFrames } from '../../src/core/stall-recorder-burst.js'
import {
  setProbeObserver,
  startEventLoopMonitor,
  stopEventLoopMonitor,
  type ProbeObserver,
  type StallReport,
  type MonitorClocks,
} from '../../src/core/event-loop-monitor.js'
import { log } from '../../src/logging/index.js'

/** The observer the running recorder installed on the probe. */
const observerOf = (): ProbeObserver => _recorderObserverForTest()

describe('stallRecorderEnabled', () => {
  it('is on by default outside the test runner and off inside it', () => {
    expect(stallRecorderEnabled({})).toBe(true)
    expect(stallRecorderEnabled({ VITEST: 'true' })).toBe(false)
  })
  it('honours the kill switch and the explicit opt-in', () => {
    expect(stallRecorderEnabled({ WALNUT_STALL_RECORDER: '0' })).toBe(false)
    expect(stallRecorderEnabled({ VITEST: 'true', WALNUT_STALL_RECORDER: '1' })).toBe(true)
  })
  it('does not start in the test runner unless forced', async () => {
    expect(await startStallRecorder()).toBe(false)
    expect(_stallRecorderStats().running).toBe(false)
  })
})

/**
 * A profiler stand-in: each end returns a tiny profile named after the window
 * it closes (window1 is the first one begun), and it records how many titled
 * profiles were open at once.
 */
function fakeProfiler() {
  const open: string[] = []
  const begun: string[] = []
  const calls: string[] = []
  let minOpenAtEnd = Infinity
  const driver: ProfilerDriver = {
    begin: async (title) => { calls.push('begin'); open.push(title); begun.push(title) },
    end: async (title) => {
      calls.push('end')
      minOpenAtEnd = Math.min(minOpenAtEnd, open.length)
      const i = open.indexOf(title)
      if (i < 0) throw new Error(`not open: ${title}`)
      open.splice(i, 1)
      const n = begun.indexOf(title) + 1
      return { nodes: [{ id: 1, callFrame: { functionName: `window${n}`, url: '', lineNumber: 0, columnNumber: 0 }, children: [] }], startTime: 0, endTime: 1, samples: [1], timeDeltas: [1] }
    },
    close: async () => { calls.push('close') },
  }
  return { driver, calls, open, minOpenAtEnd: () => minOpenAtEnd }
}

describe('profile windows', () => {
  let dir: string
  const mono = () => Number(process.hrtime.bigint()) / 1e6
  const report = (dueOffsetMs: number, lateByMs = 3_000): StallReport => {
    const due = mono() + dueOffsetMs
    return { lateByMs, holdStartMono: due - 1_000, dueMono: due, holdEndMono: due + lateByMs, wallNow: Date.now(), suspectSection: null }
  }

  let fp: ReturnType<typeof fakeProfiler>
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-rec-'))
    vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    vi.spyOn(log.web, 'info').mockImplementation(() => {})
    fp = fakeProfiler()
    await startStallRecorder({ force: true, dir, windowMs: 3_600_000, postStallMs: 3_600_000, profileMinMs: 1_000, profiler: fp.driver, systemContext: false })
  })

  it('rotates make-before-break: the next window begins before the old one ends', async () => {
    await _rotateNowForTest()
    await _rotateNowForTest()
    expect(fp.calls).toEqual(['begin', 'begin', 'end', 'begin', 'end'])
    // At every end another window was already open, so the profiler never idled.
    expect(fp.minOpenAtEnd()).toBe(2)
    expect(fp.open).toHaveLength(1)
    await stopStallRecorder()
    expect(fp.open).toHaveLength(0)
    expect(fp.calls.slice(-1)).toEqual(['close'])
  })

  afterEach(async () => {
    await stopStallRecorder()
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // A record is complete once its .json is in place (the recorder writes the
  // profile first and renames each file in whole), so wait on the .json.
  const profilesWithMeta = () => {
    const names = fs.existsSync(dir) ? fs.readdirSync(dir) : []
    return names.filter((f) => f.endsWith('.cpuprofile') && names.includes(f.replace(/\.cpuprofile$/, '.json')))
  }
  const waitForFiles = async (n: number) => {
    for (let i = 0; i < 250; i++) {
      const files = profilesWithMeta()
      if (files.length >= n) return files
      await new Promise((r) => setTimeout(r, 20))
    }
    return profilesWithMeta()
  }

  it('writes nothing when no stall fell inside the window', async () => {
    await _rotateNowForTest()
    await _rotateNowForTest()
    expect(_stallRecorderStats().rotations).toBe(2)
    expect(_stallRecorderStats().previousHeld).toBe(true)
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([])
  })

  // 2026-11-24: the live heap grew 2 GB in 36 s with no stall, so no profile said what ran.
  it('a memory burst keeps the window before it and the one it fell in, once per ten minutes', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {})
    await _rotateNowForTest()
    expect(keepProfileForBurst({ rssMb: 1000, riseMb: 500 })).toBe(false)
    expect(keepProfileForBurst({ rssMb: 3000, riseMb: 1500 })).toBe(true)
    expect(keepProfileForBurst({ rssMb: 3500, riseMb: 2000 })).toBe(false)
    await _rotateNowForTest()
    const files = await waitForFiles(2)
    expect(files.filter((f) => f.startsWith('stall-burst-'))).toHaveLength(2)
    const lines = warn.mock.calls.filter((c) => c[0] === 'memory burst profile')
    expect(lines.map((c) => (c[1] as { self: Array<[string, number]> }).self[0]![0]).sort()).toEqual(['window1:1', 'window2:1'])
  })

  it('keeps the CURRENT window for a stall whose due time is after the last rotation', async () => {
    observerOf().reported(report(0))
    await _rotateNowForTest()
    const files = await waitForFiles(1)
    expect(files).toHaveLength(1)
    const meta = JSON.parse(fs.readFileSync(path.join(dir, files[0].replace(/\.cpuprofile$/, '.json')), 'utf8'))
    expect(meta.stalls).toHaveLength(1)
    expect(meta.stalls[0].lateByMs).toBe(3_000)
    const prof = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'))
    expect(prof.nodes[0].callFrame.functionName).toBe('window1')
  })

  it('keeps the PREVIOUS window when the rotation ran after the due time (both timers fired at the hold end)', async () => {
    const r = report(-50) // due 50 ms ago, so before the rotation below
    await _rotateNowForTest() // window1 ends now, held as previous
    observerOf().reported(r)
    const files = await waitForFiles(1)
    expect(files).toHaveLength(1)
    const prof = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'))
    expect(prof.nodes[0].callFrame.functionName).toBe('window1')
    expect(_stallRecorderStats().previousHeld).toBe(false)
  })

  it('ignores stalls under the profile threshold', async () => {
    observerOf().reported(report(0, 400))
    await _rotateNowForTest()
    await new Promise((r) => setTimeout(r, 50))
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([])
  })

  // 2026-11-18 19:14: holds of 279, 576, 348 and 632 ms in 15 s held every
  // request about 1.5 s, and none was long enough for a profile.
  it('keeps one profile for shorter stalls that add up to the cluster threshold within 30 s', async () => {
    for (const late of [279, 576, 348]) observerOf().reported(report(0, late))
    // 1203 ms: not yet, they wait outside the window.
    expect(_stallRecorderStats()).toMatchObject({ windowOpen: true, clusterPending: 3, currentStalls: 0 })
    observerOf().reported(report(0, 632)) // 1835 ms
    expect(_stallRecorderStats()).toMatchObject({ clusterPending: 0, currentStalls: 4 })
    await _rotateNowForTest()
    const files = await waitForFiles(1)
    expect(files).toHaveLength(1)
    const meta = JSON.parse(fs.readFileSync(path.join(dir, files[0].replace(/\.cpuprofile$/, '.json')), 'utf8'))
    expect(meta.stalls.map((s: { lateByMs: number }) => s.lateByMs)).toEqual([279, 576, 348, 632])
  })

  it('keeps a profile for a 1.2 s stall by default (2 s left the 1 to 2 s holds unexplained)', async () => {
    await stopStallRecorder()
    fp = fakeProfiler()
    await startStallRecorder({ force: true, dir, windowMs: 3_600_000, postStallMs: 3_600_000, profiler: fp.driver, systemContext: false })
    observerOf().reported(report(0, 1_200))
    await _rotateNowForTest()
    expect(await waitForFiles(1)).toHaveLength(1)
  })

  it('files a cluster split by a rotation into both windows, losing none of its stalls', async () => {
    const early = [report(-200, 500), report(-100, 400)] // due before the rotation below: window1
    await _rotateNowForTest() // window1 ends with no stall filed: held as previous
    for (const r of early) observerOf().reported(r)
    observerOf().reported(report(0, 300))
    observerOf().reported(report(0, 450)) // 1650 ms: the cluster is kept
    await _rotateNowForTest()
    const files = await waitForFiles(2)
    expect(files).toHaveLength(2)
    const byWindow = Object.fromEntries(files.map((f) => {
      const prof = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
      const meta = JSON.parse(fs.readFileSync(path.join(dir, f.replace(/\.cpuprofile$/, '.json')), 'utf8'))
      return [prof.nodes[0].callFrame.functionName, meta.stalls.map((s: { lateByMs: number }) => s.lateByMs)]
    }))
    expect(byWindow).toEqual({ window1: [500, 400], window2: [300, 450] })
  })

  it('does not add up shorter stalls more than 30 s apart', async () => {
    observerOf().reported(report(-40_000, 900))
    observerOf().reported(report(0, 700))
    // The 900 ms one fell out of the 30 s span: only the 700 ms one waits, and the window holds none.
    expect(_stallRecorderStats()).toMatchObject({ clusterPending: 1, currentStalls: 0 })
    await _rotateNowForTest()
    // A window with no stall is held one rotation back, never kept.
    expect(_stallRecorderStats()).toMatchObject({ previousHeld: true, kept: 0 })
    expect(profilesWithMeta()).toEqual([])
  })

  it('prunes to the newest files on each write', async () => {
    fs.mkdirSync(dir, { recursive: true })
    const old = Date.now() / 1000 - 60
    for (let i = 0; i < 45; i++) {
      for (const ext of ['cpuprofile', 'json']) {
        const f = path.join(dir, `stall-old-${i}.${ext}`)
        fs.writeFileSync(f, '{}')
        fs.utimesSync(f, old + i, old + i)
      }
    }
    observerOf().reported(report(0))
    await _rotateNowForTest()
    // Pruning unlinks one file at a time: wait for both kinds to settle.
    const settled = () => {
      const names = fs.readdirSync(dir)
      return names.filter((f) => f.endsWith('.cpuprofile')).length <= 40 && names.filter((f) => f.endsWith('.json')).length <= 40
    }
    for (let i = 0; i < 250 && !settled(); i++) await new Promise((r) => setTimeout(r, 20))
    const left = fs.readdirSync(dir)
    expect(left.filter((f) => f.endsWith('.cpuprofile'))).toHaveLength(40)
    expect(left.filter((f) => f.endsWith('.json'))).toHaveLength(40)
    // The oldest went first; the new one stayed.
    expect(left).not.toContain('stall-old-0.cpuprofile')
    expect(left.some((f) => !f.startsWith('stall-old-'))).toBe(true)
  })
})

describe('probe wiring', () => {
  let wall = 1_000_000
  let mono = 500_000
  const clocks: MonitorClocks = { now: () => wall, monoNow: () => mono }
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.useFakeTimers()
    wall = 1_000_000
    mono = 500_000
    vi.spyOn(log.web, 'info').mockImplementation(() => {})
    warnSpy = vi.spyOn(log.web, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    setProbeObserver(null)
    stopEventLoopMonitor()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('ticks every probe, asks for hold context on a late one, and reports the hold window', () => {
    const ticks: number[] = []
    const reports: StallReport[] = []
    setProbeObserver({
      tick: (m) => { ticks.push(m) },
      hold: (late) => ({ verdict: 'cpu', lateSeen: late }),
      reported: (r) => { reports.push(r) },
    })
    startEventLoopMonitor(clocks)
    wall += 1_000; mono += 1_000; vi.advanceTimersByTime(1_000) // on time
    wall += 3_000; mono += 3_000; vi.advanceTimersByTime(1_000) // 2 s late
    expect(ticks).toEqual([501_000, 504_000])
    const warn = warnSpy.mock.calls.find((c) => c[0] === 'event-loop blocked (probe late)')
    expect((warn?.[1] as Record<string, unknown>).hold).toEqual({ verdict: 'cpu', lateSeen: 2_000 })
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ lateByMs: 2_000, holdStartMono: 501_000, dueMono: 502_000, holdEndMono: 504_000 })
  })

  it('reports nothing for a system sleep (wall jumps, mono does not)', () => {
    const reports: StallReport[] = []
    setProbeObserver({ tick: () => {}, hold: () => undefined, reported: (r) => { reports.push(r) } })
    startEventLoopMonitor(clocks)
    wall += 306_000; mono += 1_000; vi.advanceTimersByTime(1_000)
    expect(reports).toHaveLength(0)
  })

  it('a throwing observer never breaks the probe', () => {
    setProbeObserver({ tick: () => { throw new Error('x') }, hold: () => { throw new Error('y') }, reported: () => { throw new Error('z') } })
    startEventLoopMonitor(clocks)
    wall += 3_000; mono += 3_000
    expect(() => vi.advanceTimersByTime(1_000)).not.toThrow()
    expect(warnSpy.mock.calls.some((c) => c[0] === 'event-loop blocked (probe late)')).toBe(true)
  })
})

describe('paging baseline', () => {
  it('starts vm_stat at most once in 5 minutes however often the profile rotates', async () => {
    const { refreshVmBaseline, resetSystemContext, VM_BASELINE_MIN_GAP_MS } = await import('../../src/core/stall-recorder-system.js')
    resetSystemContext()
    let reads = 0
    const read = async () => { reads += 1; return null }
    const t0 = 1_000_000
    for (let i = 0; i < 5; i++) refreshVmBaseline(t0 + i * 60_000, read) // five 60 s rotations
    expect(reads).toBe(1)
    refreshVmBaseline(t0 + VM_BASELINE_MIN_GAP_MS, read)
    expect(reads).toBe(2)
    resetSystemContext()
  })

  it('asks again at the next rotation when a read failed', async () => {
    const { refreshVmBaseline, resetSystemContext } = await import('../../src/core/stall-recorder-system.js')
    resetSystemContext()
    let reads = 0
    let done: () => void = () => {}
    const settled = new Promise<void>((r) => { done = r })
    const failing = async () => { reads += 1; queueMicrotask(done); return null }
    refreshVmBaseline(1_000, failing)
    await settled
    await Promise.resolve()
    refreshVmBaseline(61_000, failing)
    expect(reads).toBe(2)
    resetSystemContext()
  })
})

describe('profileTopFrames', () => {
  it('counts each function once per sample, on top and anywhere on the stack, idle left out', () => {
    const f = (id: number, functionName: string, children: number[] = [], lineNumber = 9) => ({ id, callFrame: { functionName, url: '', lineNumber, columnNumber: 0 }, children })
    const profile = {
      nodes: [f(1, '(root)', [2, 5]), f(2, 'route', [3]), f(3, 'parse', [4]), f(4, 'parse'), f(5, '(idle)')],
      startTime: 0, endTime: 4, samples: [4, 3, 2, 5], timeDeltas: [1, 1, 1, 1],
    }
    const top = profileTopFrames(profile)
    expect(top.samples).toBe(4)
    expect(top.self).toEqual([['parse:10', 0.5], ['route:10', 0.25]])
    expect(top.total).toEqual([['route:10', 0.75], ['parse:10', 0.5]])
  })
})

describe('a burst keeps its profile', () => {
  it('a climb half again past the last kept one is kept inside the interval', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-burst-'))
    const fp = fakeProfiler()
    try {
      await startStallRecorder({ force: true, dir, windowMs: 3_600_000, postStallMs: 3_600_000, profiler: fp.driver, systemContext: false })
      const t0 = 5_000_000_000
      expect(keepProfileForBurst({ rssMb: 2000, riseMb: 1000 }, t0)).toBe(true)
      expect(keepProfileForBurst({ rssMb: 2900, riseMb: 1900 }, t0 + 60_000)).toBe(false)
      expect(keepProfileForBurst({ rssMb: 3100, riseMb: 2100 }, t0 + 120_000)).toBe(true)
    } finally {
      await stopStallRecorder()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // 2026-12-23: a climb to 5,098 MB came 397 s after one that had kept its profile and kept nothing.
  it('a climb over 4 GB always is: soon after another, past the hourly cap, in a window a stall claimed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-burst-'))
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {})
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {})
    vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    const kept = (mb: number) => warn.mock.calls.filter((c) => c[0] === 'memory burst profile' && (c[1] as { rssMb: number }).rssMb === mb)
    try {
      await startStallRecorder({ force: true, dir, windowMs: 3_600_000, postStallMs: 3_600_000, maxPerHour: 1, profiler: fakeProfiler().driver, systemContext: false })
      const t0 = Date.now()
      expect(keepProfileForBurst({ rssMb: 3900, riseMb: 1000 }, t0)).toBe(true)
      await _rotateNowForTest()
      await vi.waitFor(() => expect(kept(3900)).toHaveLength(1))
      // The hour's one file is written: a climb under 4 GB keeps nothing, and a line says why.
      expect(keepProfileForBurst({ rssMb: 4000, riseMb: 1000 }, t0 + 397_000)).toBe(false)
      expect(info.mock.calls.find((c) => c[0] === 'memory burst profile not kept')?.[1]).toMatchObject({ rssMb: 4000, reason: 'kept-one-lately' })
      expect(keepProfileForBurst({ rssMb: 5098, riseMb: 913 }, t0 + 397_000)).toBe(true)
      const now = Number(process.hrtime.bigint()) / 1e6 + 5
      observerOf().reported({ lateByMs: 3000, dueMono: now, holdStartMono: now, holdEndMono: now + 3000, wallNow: Date.now(), suspectSection: null } as unknown as StallReport)
      await _rotateNowForTest()
      await vi.waitFor(() => expect(kept(5098)).toHaveLength(1))
      expect(fs.existsSync((kept(5098)[0]![1] as { file: string }).file)).toBe(true)
    } finally {
      await stopStallRecorder()
      vi.restoreAllMocks()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
