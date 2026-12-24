/**
 * A server's start holds its loop thread no longer than the loop budget for the web-asset mirror
 * (src/web/static-mirror.ts), on a mirror of the measured size.
 *
 * Every server that is not in dev mode refreshes the mirror at its start: the Mac's leader at every
 * deploy, a host replica at every restart. 2026-12-14, the clouddev host server's start held its
 * loop 1,853 ms in it (its CPU profile: the build's cpSync, the size walk of every generation, the
 * eviction's rmSync), on a mirror of 6 generations of 875 files and 40 MB each (the Mac's: 6, of
 * 875 to 1,406 files and 40 to 88 MB).
 *
 * This runs a real startServer on a new build of 875 files (40 MB) and a mirror of 6 earlier
 * generations of the same size, so the start copies one build in, and the eviction pass the server
 * runs once its windows have connected again (static-mirror-eviction.ts; run here right after the
 * start) walks 7 and evicts 1. A CPU profile of both (the in-process inspector, src/core/stall-recorder-profiler.ts) names the
 * mirror's own stretches of code: runs of samples with a frame of static-mirror.ts on the stack.
 * A probe timer reads the loop thread's CPU clock (tests/helpers/thread-cpu.ts) at each turn, and
 * each stretch is charged the smaller of its length and the CPU of the turns it lies in. A stretch
 * ends where the loop turned (a probe tick between two of its samples) or where another module's
 * code was sampled; never at a gap the sampler left alone: on a loaded host the sampler waits for a
 * core while the hold runs, and a first version that split there cut a 100 ms synchronous hold in
 * the refresh into pieces under the budget (review round 2, 2026-12-15). The
 * longest is held to the loop budget (src/core/sqlite-loop-budget.ts, 25 ms: the same bound as a
 * synchronous SQLite call on the loop). The start's other work in the same turns is not the
 * mirror's: a first version charged a turn from the mirror's first file call to its end, and the
 * start's own steps that ran after it in that turn read as the mirror's (up to 38 ms).
 * The end state is checked too: the new build is a whole generation and the oldest one is gone.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { threadCpuMs, threadCpuIsPrecise } from '../helpers/thread-cpu.js'
import { LOOP_SQLITE_BUDGET_MS } from '../../src/core/sqlite-loop-budget.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-static-mirror-start-loop'))

/** The measured build: files, directories, bytes. */
const FILES = 875
const DIRS = 20
const BYTES = 40 * 1024 * 1024
const EARLIER = 6

interface Profile { nodes: Array<{ id: number; callFrame: { url: string }; children?: number[] }>; samples: number[]; timeDeltas: number[] }

const indexFor = (id: string) => `<!doctype html><script type="module" crossorigin src="/assets/index-${id}.js"></script>`

let tmp: string
let staticDir: string
let mirrorDir: string

/** A build tree at `dir`: index.html naming `id`, its entry chunk, and the rest linked from `template` (or written there). */
function writeBuild(dir: string, id: string, template?: string): void {
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'index.html'), indexFor(id))
  fs.writeFileSync(path.join(dir, 'assets', `index-${id}.js`), `entry ${id}\n`)
  const each = Math.floor(BYTES / (FILES - 2))
  const body = Buffer.alloc(each, 'x')
  for (let i = 0; i < FILES - 2; i++) {
    const sub = i % (DIRS + 1) === 0 ? 'assets' : path.join('assets', `part-${i % DIRS}`)
    const rel = path.join(sub, `chunk-${i}.js`)
    fs.mkdirSync(path.join(dir, sub), { recursive: true })
    if (template) fs.linkSync(path.join(template, rel), path.join(dir, rel))
    else fs.writeFileSync(path.join(dir, rel), body)
  }
}

const countFiles = (dir: string): number => fs.readdirSync(dir, { withFileTypes: true })
  .reduce((n, e) => n + (e.isDirectory() ? countFiles(path.join(dir, e.name)) : 1), 0)

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-mirror-start-loop-'))
  staticDir = path.join(tmp, 'stage', 'dist', 'web', 'static')
  mirrorDir = path.join(tmp, 'mirror')
  writeBuild(staticDir, 'NEWBUILD')
  // Earlier generations, each landed an hour before the next, the oldest past the retention window,
  // their chunks hard links of the new build's: the same files and bytes on every walk and delete.
  for (let g = 0; g < EARLIER; g++) {
    const dir = path.join(mirrorDir, 'gens', `OLD${g}`)
    writeBuild(dir, `OLD${g}`, staticDir)
    const t = new Date(Date.now() - (g === 0 ? 100 : EARLIER - g) * 3_600_000)
    fs.utimesSync(dir, t, t)
  }
  process.env.WALNUT_WEB_STATIC_DIR = staticDir
  process.env.WALNUT_WEB_STATIC_MIRROR = mirrorDir
}, 120_000)

afterAll(async () => {
  vi.restoreAllMocks()
  delete process.env.WALNUT_WEB_STATIC_MIRROR
  delete process.env.WALNUT_WEB_STATIC_DIR
  const { stopServer } = await import('../../src/web/server.js')
  await stopServer().catch(() => {})
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('the web-asset mirror in a server start', () => {
  // Run once, whatever --retry the run was given (main's CI runs the slow tier with --retry=2).
  it.runIf(threadCpuIsPrecise)('holds the loop thread no longer than the loop budget, on a mirror of the measured size', { timeout: 180_000, retry: 0 }, async () => {
    const { startServer, _startStepsSettledForTesting } = await import('../../src/web/server.js')
    const { connectInspectorDriver } = await import('../../src/core/stall-recorder-profiler.js')

    // The loop thread's CPU clock at each turn (a probe timer), and a CPU profile of the whole start.
    const ticks: Array<{ at: number; cpu: number }> = []
    const t0 = performance.now()
    const tick = () => { ticks.push({ at: performance.now() - t0, cpu: threadCpuMs()! }) }
    const probe = setInterval(tick, 1)
    // A sample a millisecond: fine enough for a 25 ms budget, light enough for a loaded host.
    const SAMPLE_MS = 1
    const driver = (await connectInspectorDriver(SAMPLE_MS * 1000))!
    await driver.begin('mirror-start')
    const begun = performance.now() - t0
    tick()
    let profile: Profile
    try {
      await startServer({ port: 0, dev: false })
      await _startStepsSettledForTesting()
      // The server's own pass comes RECONNECT_GRACE_MS after the start: the same call, now.
      const { evictStaticMirror, RECONNECT_GRACE_MS } = await import('../../src/web/static-mirror.js')
      await evictStaticMirror({ staticDir, mirrorDir, windows: () => new Map(), sinceStartMs: () => RECONNECT_GRACE_MS })
      tick()
    } finally {
      clearInterval(probe)
      profile = await driver.end('mirror-start') as unknown as Profile
      await driver.close()
    }
    const ms = Math.round(performance.now() - t0)

    // The mirror's stretches: runs of samples whose stack holds a frame of static-mirror.ts, each
    // charged the smaller of its own length and the CPU of the loop turns it lies in (a run the
    // sampler drew out while the thread waited for a core is not the mirror's).
    const byId = new Map(profile.nodes.map((n) => [n.id, n]))
    const parent = new Map<number, number>()
    for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
    // 'mirror': a frame of static-mirror.ts or one of its two modules (-generations, -eviction) on the stack; 'other': another module's code; 'none': no
    // frame with a source (the collector, the runtime's own work), which neither ends nor extends a run.
    const kindOf = (id: number): 'mirror' | 'other' | 'none' => {
      let code = false
      for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
        const url = byId.get(at)!.callFrame.url
        if (/src\/web\/static-mirror(-[a-z]+)?\.ts$/.test(url)) return 'mirror'
        if (url) code = true
      }
      return code ? 'other' : 'none'
    }
    // A probe tick between two samples: the thread came back to the loop there, and other
    // macrotasks may have run. Asked with times that never go back.
    let k = 0
    const turnedBetween = (from: number, to: number): boolean => {
      while (k < ticks.length && ticks[k]!.at <= from) k++
      return k < ticks.length && ticks[k]!.at < to
    }
    const cpuBetween = (from: number, to: number): number => {
      const before = [...ticks].reverse().find((t) => t.at <= from) ?? ticks[0]!
      const after = ticks.find((t) => t.at >= to) ?? ticks[ticks.length - 1]!
      return after.cpu - before.cpu
    }
    const runs: Array<{ from: number; to: number; samples: number }> = []
    let run: { from: number; to: number; samples: number } | null = null
    let at = begun
    for (let i = 0; i < profile.samples.length; i++) {
      const gap = (profile.timeDeltas[i] ?? 0) / 1000
      at += gap
      const kind = kindOf(profile.samples[i]!)
      if (kind === 'none') continue
      // A stretch ends where the loop turned or another module ran; a late sampler alone ends nothing.
      if (run && (kind === 'other' || turnedBetween(run.to, at))) { runs.push(run); run = null }
      if (kind === 'mirror') {
        run ??= { from: at, to: at, samples: 0 }
        run.to = at
        run.samples++
      }
    }
    if (run) runs.push(run)
    const held = runs.map((r) => ({ ...r, ms: Math.min(r.to - r.from + SAMPLE_MS, cpuBetween(r.from, r.to)) })).sort((x, y) => y.ms - x.ms)
    const longest = held[0]?.ms ?? 0
    const heaviest = held.slice(0, 3).map((r) => `${r.ms.toFixed(1)} ms at ${Math.round(r.from)} ms (${r.samples} samples)`).join('; ')
    console.log(`[mirror start] ${ms} ms to the mirror settled; ${runs.length} stretches of the mirror's code, the longest held ${longest.toFixed(1)} ms of loop CPU (heaviest: ${heaviest})`)

    // The start and the pass did what the start did before: the new build is a whole generation, the oldest is gone.
    const gens = fs.readdirSync(path.join(mirrorDir, 'gens')).sort()
    expect(gens).toEqual(['NEWBUILD', 'OLD1', 'OLD2', 'OLD3', 'OLD4', 'OLD5'])
    expect(countFiles(path.join(mirrorDir, 'gens', 'NEWBUILD'))).toBe(FILES)
    expect(runs.length, 'the profile saw the mirror at work').toBeGreaterThan(0)
    expect(longest, `the mirror held the loop ${longest.toFixed(1)} ms of its thread's CPU in one stretch (${heaviest}): copy, walk and delete with fs.promises`).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
  })
})
