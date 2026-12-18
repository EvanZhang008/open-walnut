/**
 * Stall flight recorder end to end with the REAL inspector profiler: block the
 * loop in a named function, and the kept profile plus its summary must name it.
 * Slow tier (real 1 s probe cadence, a real 2.6 s block: whatever phase it
 * starts at, the probe is late by at least 1.6 s, over the hold-context floor).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startStallRecorder, stopStallRecorder, _stallRecorderStats } from '../../src/core/stall-recorder.js'
import { cpuCheckpoints } from '../../src/core/stall-recorder-checkpoints.js'
import { startEventLoopMonitor, stopEventLoopMonitor } from '../../src/core/event-loop-monitor.js'
import { log } from '../../src/logging/index.js'
import { MACHINE_STALL_RECORD_MESSAGE, STALL_RECORD_MESSAGE } from '../../src/core/stall-cause.js'
import { eventually, withTimersStopped } from '../helpers/wall-clock-cures.js'
import { loadScaled } from '../helpers/load-timeout-scale.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** This runtime when it is bun, else WALNUT_BUN, a bun on PATH or ~/.bun/bin/bun. */
function findBun(): string | null {
  if ((process.versions as { bun?: string }).bun) return process.execPath
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const c of [process.env.WALNUT_BUN, ...dirs.map((d) => path.join(d, 'bun')), path.join(os.homedir(), '.bun', 'bin', 'bun')]) {
    if (!c) continue
    try { fs.accessSync(c, fs.constants.X_OK); return c } catch { /* next */ }
  }
  return null
}

/** This thread's CPU so far, in ms (the whole process's where the runtime has no per-thread count). */
function threadCpuMs(): number {
  const u = (process as { threadCpuUsage?: () => NodeJS.CpuUsage }).threadCpuUsage?.() ?? process.cpuUsage()
  return (u.user + u.system) / 1000
}

/**
 * Holds the loop for `ms` of wall clock and at least `cpuMs` of this thread's CPU. On a busy machine the thread gets a
 * fraction of a core: a block timed by the wall clock alone then burned under a stall's worth of CPU, and the recorder
 * rightly read it as `starved` (2026-12-02, a loaded run). Counted in CPU it is the same block, only longer.
 */
function holdTheLoopForTest(ms: number, cpuMs: number): number {
  const end = Date.now() + ms
  const cpuEnd = threadCpuMs() + cpuMs
  let h = 0
  while (Date.now() < end) for (let i = 0; i < 5_000; i++) h = (h * 33 + i) | 0
  // The CPU count is a system call: asked only past the wall clock, between longer runs, so the profile still has this
  // function on top.
  while (threadCpuMs() < cpuEnd) for (let i = 0; i < 100_000; i++) h = (h * 33 + i) | 0
  return h
}

afterEach(async () => {
  await stopStallRecorder()
  stopEventLoopMonitor()
  vi.restoreAllMocks()
})

describe('stall flight recorder with the real profiler', () => {
  it('keeps a profile for a real block and the summary names the blocking function', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-prof-'))
    const warns: Array<[string, Record<string, unknown>]> = []
    vi.spyOn(log.web, 'warn').mockImplementation((msg: string, data?: Record<string, unknown>) => { warns.push([msg, data ?? {}]) })
    vi.spyOn(log.web, 'info').mockImplementation(() => {})
    startEventLoopMonitor()
    // Short windows, so real make-before-break rotations happen before the block
    // and the claim (current vs previous window) runs against real timing.
    expect(await startStallRecorder({ force: true, dir, windowMs: 400, postStallMs: 200, profileMinMs: 500, systemContext: false })).toBe(true)
    // One on-time probe and two rotations first, and the second of normal turns the verdict's baseline needs (BASE_MIN_MS
    // in stall-recorder-hold.ts: without it the loop's own rate is unknown and a CPU-bound hold cannot read `cpu`). The
    // recorder's own checkpoints run late on a busy host, so that second of turns takes the host's measured slowdown
    // of wall clock to gather.
    await new Promise((r) => setTimeout(r, loadScaled(1_100)))
    // A second of the thread's own CPU, four times a stall's worth (the recorder's 250 ms), however busy the machine.
    holdTheLoopForTest(2_600, 1_000)
    // Complete = the .json beside the profile and the flight record logged
    // (the record waits on the memory context, so it can trail the files). Both must come: no deadline of its own.
    let files: string[] = []
    const recorded = () => warns.some(([m]) => (m === STALL_RECORD_MESSAGE || m === MACHINE_STALL_RECORD_MESSAGE))
    await eventually('the kept profile and its flight record', () => {
      const names = fs.readdirSync(dir)
      files = names.filter((f) => f.endsWith('.cpuprofile') && names.includes(f.replace(/\.cpuprofile$/, '.json')))
      return files.length > 0 && recorded()
    })
    expect(files).toHaveLength(1)

    // The block's probe line is the longest one (a loaded machine can add shorter ones).
    const late = warns.filter(([m]) => m === 'event-loop blocked (probe late)').map(([, d]) => d)
      .sort((a, b) => (b.lateByMs as number) - (a.lateByMs as number))[0]
    expect(late?.lateByMs as number).toBeGreaterThanOrEqual(1_000)
    const hold = late?.hold as Record<string, unknown>
    expect(hold.mainCpuMs as number).toBeGreaterThan(0)
    // The second before the hold was quiet, so nearly all of it is the hold's.
    expect(hold.holdCpuMs as number).toBeLessThanOrEqual(hold.mainCpuMs as number)
    expect(['cpu', 'starved', 'off-cpu']).toContain(hold.verdict)
    const record = warns.find(([m]) => (m === STALL_RECORD_MESSAGE || m === MACHINE_STALL_RECORD_MESSAGE))?.[1]
    expect(record?.profile).toBe(path.join(dir, files[0]))
    // The flight record weighs the profile: the loop was in our function for
    // most of the hold, so the verdict is code, however busy the machine was
    // (the counters alone called a loaded-machine hot loop `starved`).
    const profileHold = record?.profileHold as { codeShare: number; top: { frame: string }[] }
    expect(profileHold.codeShare).toBeGreaterThanOrEqual(0.5)
    // The hold's own code: the function, or the CPU-clock read it makes between runs. On a busy machine the thread is
    // taken off the CPU where it makes that system call, so the samples of its waits land on the call (2026-12-03: it
    // led the three). The function itself stays in the top three, and nothing else leads them.
    const topFrames = profileHold.top.map((t) => t.frame)
    expect(topFrames.join('\n')).toContain('holdTheLoopForTest')
    expect(topFrames[0]).toMatch(/holdTheLoopForTest|threadCpuMs/)
    expect((record?.hold as Record<string, unknown>).verdict).toBe('cpu')

    const summary = execFileSync(process.execPath, [path.join(repoRoot, 'scripts/stall-profile-summary.mjs'), path.join(dir, files[0]), '--top', '5'], { encoding: 'utf8' })
    const selfSection = summary.split('top self time')[1] ?? ''
    // The summary's first three rows of self time name the hold, as the profile's top three do above.
    expect(selfSection.split('\n').slice(1, 4).join('\n')).toContain('holdTheLoopForTest')
    fs.rmSync(dir, { recursive: true, force: true })
    // Longer than before: the hold now lasts until it burned its CPU, which a busy machine stretches.
  }, 40_000)

  it('keeps a slice for a real hold too short for a whole window, and the slice names the holding function', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-slice-'))
    const warns: Array<[string, Record<string, unknown>]> = []
    vi.spyOn(log.web, 'warn').mockImplementation((msg: string, data?: Record<string, unknown>) => { warns.push([msg, data ?? {}]) })
    vi.spyOn(log.web, 'info').mockImplementation(() => {})
    startEventLoopMonitor()
    // A whole window only for a stall of 30 s: the hold below is far too short for one.
    expect(await startStallRecorder({ force: true, dir, windowMs: 400, postStallMs: 200, profileMinMs: 30_000, systemContext: false, slices: true })).toBe(true)
    // A rotation and a few runs of the checkpoint timer first: both must come, however busy the machine.
    await eventually('a rotation and three runs of the checkpoint timer', () => _stallRecorderStats().rotations >= 1 && [...cpuCheckpoints()].length >= 3)
    // 360 ms of wall clock (10 ms over what is asserted: that clock counts in whole ms) and 300 ms
    // of the thread's own CPU: more than the 250 ms between two of the timer's runs that makes a
    // short hold, however busy the machine.
    holdTheLoopForTest(360, 300)
    // A busy machine holds this process too: the record wanted is the one whose stacks name the function.
    let record: Record<string, unknown> | undefined
    await eventually('the short hold\'s flight record and its slice', () => {
      record = warns.filter(([m, d]) => m === 'event-loop short hold flight record' && typeof d.holdId === 'string')
        .map(([, d]) => d).find((d) => JSON.stringify(d.stacks).includes('holdTheLoopForTest'))
      return typeof record?.slice === 'string' && fs.existsSync(record.slice)
    })
    expect(record!.gapMs as number).toBeGreaterThanOrEqual(350)
    expect(record!.holdMinMs as number).toBeGreaterThanOrEqual(250)
    expect(record!.threadCpuMs as number).toBeGreaterThanOrEqual(300)
    const stacks = record!.stacks as Array<{ share: number; frames: string[] }>
    expect(stacks[0]!.frames[0]).toMatch(/holdTheLoopForTest|threadCpuMs/)
    // The slice is in the profiles' folder under its own name, with the hold's id; no whole window was kept.
    const file = record!.slice as string
    expect(path.dirname(file)).toBe(dir)
    expect(path.basename(file)).toMatch(new RegExp(`^slice-.*-${record!.holdId as string}\\.cpuprofile$`))
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('stall-'))).toEqual([])
    const slice = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      walnutSlice: { holdId: string; gapMs: number }
      nodes: Array<Record<string, unknown> & { callFrame: Record<string, unknown> }>; samples: number[]; timeDeltas: number[]
    }
    expect(slice.walnutSlice).toMatchObject({ holdId: record!.holdId, gapMs: record!.gapMs })
    expect(slice.samples.length).toBe(slice.timeDeltas.length)
    // Function names, where each is, and sample times: nothing else of the window.
    for (const node of slice.nodes) {
      expect(Object.keys(node).sort()).toEqual(['callFrame', 'children', 'hitCount', 'id'])
      expect(Object.keys(node.callFrame).sort()).toEqual(['columnNumber', 'functionName', 'lineNumber', 'scriptId', 'url'])
    }
    expect(slice.nodes.map((n) => n.callFrame.functionName)).toContain('holdTheLoopForTest')
    // The summary reads it as it reads a whole profile: the hold's own samples name the function.
    const summary = execFileSync(process.execPath, [path.join(repoRoot, 'scripts/stall-profile-summary.mjs'), file, '--top', '5'], { encoding: 'utf8' })
    expect(summary).toContain(`short hold ${record!.holdId as string} `)
    expect((summary.split('top self time')[1] ?? '').split('\n').slice(1, 4).join('\n')).toContain('holdTheLoopForTest')
    fs.rmSync(dir, { recursive: true, force: true })
  }, 40_000)

  // A profile end that never answers held every stopStallRecorder() for its 10 s
  // timeout, and a SIGTERMed server sat in it until its 7 s shutdown bail
  // (src/commands/web.ts): measured on bun before it had a driver of its own.
  it('stops at once on this runtime', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-stop-'))
    vi.spyOn(log.web, 'info').mockImplementation(() => {})
    expect(await startStallRecorder({ force: true, dir, windowMs: 400, systemContext: false })).toBe(true)
    await new Promise((r) => setTimeout(r, 900)) // a rotation or two first
    // No timer fires during the stop: one that waited out the profile end's 10 s timeout would never return.
    await withTimersStopped(() => stopStallRecorder())
    fs.rmSync(dir, { recursive: true, force: true })
  }, 20_000)

  // The same in a plain bun process, which is what a compiled server runs: under
  // the test runner bun's node:inspector has no console to profile with, so the
  // case above proves nothing there (measured: 10 s in a plain bun process).
  const bun = findBun()
  it.skipIf(!bun)('stops at once on bun too, in a plain bun process that keeps profiles', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-stop-bun-'))
    const script = path.join(dir, 'stop.ts')
    fs.writeFileSync(script, [
      `import { startStallRecorder, stopStallRecorder } from ${JSON.stringify(path.join(repoRoot, 'src/core/stall-recorder.ts'))}`,
      `const started = await startStallRecorder({ force: true, dir: ${JSON.stringify(dir)}, windowMs: 400, systemContext: false })`,
      'await new Promise((r) => setTimeout(r, 900))',
      // No timer fires during the stop: one that waited out the profile end's 10 s timeout would
      // never print its line before the 30 s kill below.
      'const realSetTimeout = globalThis.setTimeout',
      'globalThis.setTimeout = (() => ({ unref() {}, ref() {}, hasRef: () => false })) as unknown as typeof setTimeout',
      'await stopStallRecorder()',
      'globalThis.setTimeout = realSetTimeout',
      'console.log(JSON.stringify({ result: { started } }))',
      'process.exit(0)',
    ].join('\n'))
    // Its own log dir and data home: nothing reaches the real ones.
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.homedir(), TMPDIR: os.tmpdir(), WALNUT_DAEMON_DIR: path.join(dir, 'daemon'), OPEN_WALNUT_HOME: path.join(dir, 'home') }
    const r = spawnSync(bun!, [script], { env, encoding: 'utf-8', timeout: 30_000 })
    const line = r.stdout.split('\n').find((l) => l.startsWith('{"result"'))
    expect(line, r.stdout + r.stderr).toBeDefined()
    const { result } = JSON.parse(line!) as { result: { started: boolean } }
    expect(result.started).toBe(true)
    // It ran the profiler: the recorder says so when it starts.
    expect(r.stdout + r.stderr).toMatch(/stall recorder started \{"profile":true/)
    fs.rmSync(dir, { recursive: true, force: true })
  }, 40_000)
})
