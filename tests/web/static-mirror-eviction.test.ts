/**
 * A build an open window runs is not evicted from the web-asset mirror.
 *
 * An open window is not reloaded when a newer build goes live, so it runs its own build for hours
 * or days and loads that build's chunks on demand. When the mirror evicted the build (16 newer
 * builds, about 4 hours of a restart every 15 minutes), the window's next click that needed a chunk
 * got a 404 and the page reloaded under the click. The rule (src/web/static-mirror-eviction.ts):
 * a build in use is kept, the builds no window runs are evicted as before, the whole mirror has a
 * disk cap, and nothing is evicted before the windows had time to connect again after a restart.
 *
 * The first half tests the rule as a pure function; the second, the mirror's files under it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  planEviction, MAX_MIRROR_BYTES, MAX_PREVIOUS_BYTES, RECONNECT_GRACE_MS, RETENTION_MS,
  type PlannedGeneration,
} from '../../src/web/static-mirror-eviction'
import { refreshStaticMirror, evictStaticMirror } from '../../src/web/static-mirror'

const MIN = 60 * 1000
const HOUR = 60 * MIN
const MB = 1024 * 1024
const NOW = 1_800_000_000_000

/** Generations `names[0]` (the current build) to the oldest, each an hour older than the one before. */
const chain = (names: string[], bytes = 16 * MB): PlannedGeneration[] =>
  names.map((id, i) => ({ id, stampedAt: NOW - i * HOUR, bytes }))
const ids = (plan: Array<{ id: string }>) => plan.map((e) => e.id)
const windowsOn = (...builds: string[]) => new Map(builds.map((b) => [b, 1]))

describe('planEviction', () => {
  it('keeps a build a window runs, whatever its age and however many builds came after it', () => {
    const names = ['CUR', ...Array.from({ length: 40 }, (_, i) => `B${i}`), 'ANCIENT']
    const generations = chain(names, 1 * MB)
    generations[generations.length - 1]!.stampedAt = NOW - 30 * 24 * HOUR
    const plan = planEviction({ generations, windows: windowsOn('ANCIENT', 'B39'), now: NOW })
    expect(ids(plan)).not.toContain('ANCIENT')
    expect(ids(plan)).not.toContain('B39')
    // The builds no window runs are still held to the count: 32 with the current one.
    expect(plan.every((e) => !e.inUse && e.why === 'count')).toBe(true)
    expect(40 - 1 - plan.length).toBe(31)
  })

  it('evicts the builds no window runs oldest first, by count, age and size', () => {
    const generations = chain(['CUR', 'A', 'B', 'C', 'D'])
    expect(planEviction({ generations, windows: new Map(), now: NOW, maxGenerations: 3 }))
      .toEqual([{ id: 'D', inUse: false, why: 'count' }, { id: 'C', inUse: false, why: 'count' }])
    expect(planEviction({ generations, windows: new Map(), now: NOW, retentionMs: 2.5 * HOUR }))
      .toEqual([{ id: 'D', inUse: false, why: 'age' }, { id: 'C', inUse: false, why: 'age' }])
    expect(planEviction({ generations, windows: new Map(), now: NOW, maxPreviousBytes: 40 * MB }))
      .toEqual([{ id: 'D', inUse: false, why: 'size' }, { id: 'C', inUse: false, why: 'size' }])
  })

  it('never evicts the current build or the one before it for age or size', () => {
    const generations = chain(['CUR', 'PREV'], 400 * MB).map((g) => ({ ...g, stampedAt: NOW - 30 * 24 * HOUR }))
    expect(planEviction({ generations, windows: new Map(), now: NOW })).toEqual([])
  })

  it('does not count a build in use against the builds no window runs', () => {
    // 19 older builds of 16 MB: 304 MB, over the 256 MB. With four of them in use, the other
    // fifteen hold 240 MB and all stay.
    const generations = chain(['CUR', ...Array.from({ length: 19 }, (_, i) => `B${i}`)])
    expect(ids(planEviction({ generations, windows: new Map(), now: NOW }))).toEqual(['B18', 'B17', 'B16'])
    expect(planEviction({ generations, windows: windowsOn('B0', 'B5', 'B10', 'B18'), now: NOW })).toEqual([])
    expect(MAX_PREVIOUS_BYTES).toBe(256 * MB)
  })

  it('evicts nothing before the windows had time to connect again after a restart', () => {
    const generations = chain(['CUR', 'A', 'B', 'C'])
    const over = { generations, windows: new Map<string, number>(), now: NOW, maxGenerations: 2 }
    expect(planEviction({ ...over, sinceStartMs: 0 })).toEqual([])
    expect(planEviction({ ...over, sinceStartMs: RECONNECT_GRACE_MS - 1 })).toEqual([])
    expect(ids(planEviction({ ...over, sinceStartMs: RECONNECT_GRACE_MS }))).toEqual(['C', 'B'])
    // A page waits at most 30 s between two tries of its socket (web/src/api/ws.ts).
    expect(RECONNECT_GRACE_MS).toBeGreaterThanOrEqual(4 * 30_000)
  })

  it('over the disk cap, evicts the builds no window runs first, the one longest without a window first', () => {
    // USED was in use an hour ago (its stamp), FREE-OLD has had no window for three hours.
    const generations: PlannedGeneration[] = [
      { id: 'CUR', stampedAt: NOW, bytes: 40 * MB },
      { id: 'FREE-NEW', stampedAt: NOW - 1 * HOUR, bytes: 40 * MB },
      { id: 'USED', stampedAt: NOW - 2 * HOUR, bytes: 40 * MB },
      { id: 'FREE-OLD', stampedAt: NOW - 3 * HOUR, bytes: 40 * MB },
    ]
    const windows = windowsOn('USED')
    expect(planEviction({ generations, windows, now: NOW, maxMirrorBytes: 130 * MB }))
      .toEqual([{ id: 'FREE-OLD', inUse: false, why: 'disk' }])
    // The floor of two yields to the disk cap before a build in use does.
    expect(planEviction({ generations, windows, now: NOW, maxMirrorBytes: 90 * MB }))
      .toEqual([{ id: 'FREE-OLD', inUse: false, why: 'disk' }, { id: 'FREE-NEW', inUse: false, why: 'disk' }])
  })

  it('evicts a build in use only when nothing else gets under the disk cap, fewest windows first, never the current build', () => {
    const generations = chain(['CUR', 'TWO-WINDOWS', 'ONE-WINDOW', 'FREE'], 40 * MB)
    const windows = new Map([['TWO-WINDOWS', 2], ['ONE-WINDOW', 1], ['CUR', 3]])
    expect(planEviction({ generations, windows, now: NOW, maxMirrorBytes: 90 * MB })).toEqual([
      { id: 'FREE', inUse: false, why: 'disk' },
      { id: 'ONE-WINDOW', inUse: true, why: 'disk' },
    ])
    // A cap below the current build alone evicts every other build and stops there.
    expect(ids(planEviction({ generations, windows, now: NOW, maxMirrorBytes: 1 }))).toEqual(['FREE', 'ONE-WINDOW', 'TWO-WINDOWS'])
  })

  it('holds a real mirror: 46 builds in use that share nothing fit under the cap', () => {
    // The measured build (2026-12-24): 39,317,670 bytes in 884 files.
    const BUILD = 39_317_670
    const used = Array.from({ length: 46 }, (_, i) => `USED${i}`)
    const generations = chain(['CUR', ...used], BUILD)
    expect(planEviction({ generations, windows: windowsOn(...used), now: NOW })).toEqual([])
    expect(47 * BUILD).toBeLessThanOrEqual(MAX_MIRROR_BYTES)
    // The cap is a small part of the smallest disk this runs on (26 GiB free).
    expect(MAX_MIRROR_BYTES).toBeLessThanOrEqual(0.08 * 26 * 1024 * MB)
  })

  it('releases a build when its last window is gone: it is judged like any other from then on', () => {
    const generations = chain(['CUR', 'A', 'B', 'WAS-USED'])
    generations[3]!.stampedAt = NOW - RETENTION_MS - HOUR
    expect(planEviction({ generations, windows: windowsOn('WAS-USED'), now: NOW })).toEqual([])
    expect(planEviction({ generations, windows: new Map([['WAS-USED', 0]]), now: NOW }))
      .toEqual([{ id: 'WAS-USED', inUse: false, why: 'age' }])
    expect(planEviction({ generations, windows: new Map(), now: NOW }))
      .toEqual([{ id: 'WAS-USED', inUse: false, why: 'age' }])
  })
})

describe('the mirror under the rule', () => {
  let tmp: string
  let staticDir: string
  let mirrorDir: string

  const indexFor = (hash: string) => `<!doctype html><script type="module" crossorigin src="/assets/index-${hash}.js"></script>`
  /** A build in the primary: its entry, its own chunk of `bytes`, and a chunk every build shares. */
  const writeBuild = (hash: string, bytes = 1000) => {
    fs.rmSync(path.join(staticDir, 'assets'), { recursive: true, force: true })
    fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(staticDir, 'index.html'), indexFor(hash))
    fs.writeFileSync(path.join(staticDir, 'assets', `index-${hash}.js`), `entry ${hash}\n`)
    fs.writeFileSync(path.join(staticDir, 'assets', `chunk-${hash}.js`), 'x'.repeat(bytes))
    fs.writeFileSync(path.join(staticDir, 'assets', 'shared-SAME.js'), 's'.repeat(5000))
  }
  const gens = () => { try { return fs.readdirSync(path.join(mirrorDir, 'gens')).sort() } catch { return [] } }
  const stampOf = (id: string) => fs.statSync(path.join(mirrorDir, 'gens', id)).mtimeMs
  const backdate = (id: string, msAgo: number) => {
    const t = new Date(Date.now() - msAgo)
    fs.utimesSync(path.join(mirrorDir, 'gens', id), t, t)
  }
  /** Builds `names` land one after the other, each copied in as a server's start does: no eviction. */
  const land = async (names: string[], bytes = 1000) => {
    for (const [i, name] of names.entries()) {
      writeBuild(name, bytes)
      await refreshStaticMirror({ staticDir, mirrorDir, evict: false })
      backdate(name, (names.length - i) * HOUR)
    }
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-mirror-in-use-'))
    staticDir = path.join(tmp, 'stage', 'dist', 'web', 'static')
    mirrorDir = path.join(tmp, 'mirror')
    fs.mkdirSync(staticDir, { recursive: true })
  })
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

  it('a refresh told not to evict copies the build in and deletes nothing', async () => {
    await land(['A', 'B', 'C', 'D'])
    const r = await refreshStaticMirror({ staticDir, mirrorDir, evict: false, maxGenerations: 2 })
    expect(r.evicted).toBe(0)
    expect(gens()).toEqual(['A', 'B', 'C', 'D'])
    expect(r.generations).toBe(4)
    expect(path.basename(r.indexRoot!)).toBe('D')
  })

  it('a pass keeps the build a window runs and evicts the ones no window runs', async () => {
    await land(['A', 'B', 'C', 'D'])
    const r = await evictStaticMirror({ staticDir, mirrorDir, maxGenerations: 2, windows: () => windowsOn('A') })
    expect(gens()).toEqual(['A', 'C', 'D'])
    expect(r.evictions).toEqual([{ id: 'B', inUse: false, why: 'count' }])
    expect(r.inUse).toBe(1)
    // The window's chunk is still there, and a new page is still served the current build.
    expect(fs.existsSync(path.join(mirrorDir, 'gens', 'A', 'assets', 'chunk-A.js'))).toBe(true)
    expect(path.basename(r.indexRoot!)).toBe('D')
  })

  it('a pass stamps the build in use, and the current build stays the newest', async () => {
    await land(['A', 'B', 'C'])
    const before = stampOf('A')
    const at = Date.now()
    await evictStaticMirror({ staticDir, mirrorDir, now: () => at, windows: () => windowsOn('A') })
    expect(stampOf('A')).toBe(at - 1)
    expect(stampOf('A')).toBeGreaterThan(before)
    expect(stampOf('C')).toBe(at)
    // B had no window: its stamp is still when it landed.
    expect(stampOf('B')).toBeLessThan(at - HOUR)
    // The next build's files link to the current build, never to the old one in use.
    writeBuild('D')
    const r = await refreshStaticMirror({ staticDir, mirrorDir, evict: false })
    expect(path.basename(r.roots[0]!)).toBe('D')
    expect(path.basename(r.roots[1]!)).toBe('C')
  })

  it('a pass within the grace after a restart evicts nothing, the next one does', async () => {
    await land(['A', 'B', 'C', 'D'])
    const early = await evictStaticMirror({ staticDir, mirrorDir, maxGenerations: 2, sinceStartMs: () => 30_000 })
    expect(early.evicted).toBe(0)
    expect(gens()).toEqual(['A', 'B', 'C', 'D'])
    // The windows have connected again by the pass after the grace: one of them runs B.
    const late = await evictStaticMirror({ staticDir, mirrorDir, maxGenerations: 2, sinceStartMs: () => RECONNECT_GRACE_MS, windows: () => windowsOn('B') })
    expect(late.evictions.map((e) => e.id)).toEqual(['A'])
    expect(gens()).toEqual(['B', 'C', 'D'])
  })

  it('releases a build once its last window is gone', async () => {
    await land(['A', 'B', 'C', 'D'])
    let windows = windowsOn('A')
    await evictStaticMirror({ staticDir, mirrorDir, maxGenerations: 2, windows: () => windows })
    expect(gens()).toEqual(['A', 'C', 'D'])
    // Its window closes; three hours later two more builds have landed.
    windows = new Map()
    backdate('A', 3 * HOUR)
    backdate('C', 2 * HOUR)
    backdate('D', 1 * HOUR)
    writeBuild('E')
    await refreshStaticMirror({ staticDir, mirrorDir, evict: false })
    const r = await evictStaticMirror({ staticDir, mirrorDir, maxGenerations: 3, windows: () => windows })
    expect(r.evictions).toEqual([{ id: 'A', inUse: false, why: 'count' }])
    expect(gens()).toEqual(['C', 'D', 'E'])
  })

  it('over the disk cap, evicts a build in use last and says which', async () => {
    await land(['A', 'B', 'C'], 100_000)
    // Three builds of about 100 KB each, plus the 5 KB they share: a cap of 150 KB leaves room for one.
    const r = await evictStaticMirror({ staticDir, mirrorDir, maxMirrorBytes: 150_000, windows: () => windowsOn('A') })
    expect(r.evictions).toEqual([{ id: 'B', inUse: false, why: 'disk' }, { id: 'A', inUse: true, why: 'disk' }])
    expect(gens()).toEqual(['C'])
    expect(r.mirrorBytes).toBeLessThanOrEqual(150_000)
  })

  it('reads the sizes again after it evicted a build that held a file for an older one', async () => {
    await land(['A', 'B', 'C'], 100_000)
    // A file only A and B hold, one file on disk. B comes before A in the list, so the file is
    // counted as B's: once B is gone it is A's, and the mirror holds 50 KB more than the plan thought.
    const pair = path.join('assets', 'pair-ONLY.js')
    fs.writeFileSync(path.join(mirrorDir, 'gens', 'B', pair), 'p'.repeat(50_000))
    fs.linkSync(path.join(mirrorDir, 'gens', 'B', pair), path.join(mirrorDir, 'gens', 'A', pair))
    const r = await evictStaticMirror({ staticDir, mirrorDir, maxMirrorBytes: 300_000, windows: () => new Map([['A', 2], ['B', 1]]) })
    expect(r.evictions).toEqual([{ id: 'B', inUse: true, why: 'disk' }])
    expect(gens()).toEqual(['A', 'C'])
    expect(r.mirrorBytes).toBeGreaterThan(250_000)
    expect(r.mirrorBytes).toBeLessThanOrEqual(300_000)
  })

  it('leaves the copy another running process is making, and sweeps the one a dead process left', async () => {
    await land(['A'])
    const live = path.join(mirrorDir, 'gens', `Z.partial-${process.ppid}-1`)
    const dead = path.join(mirrorDir, 'gens', 'Z.partial-2147483646-1')
    const own = path.join(mirrorDir, 'gens', `Z.evicting-${process.pid}-999999`)
    for (const dir of [live, dead, own]) fs.mkdirSync(dir, { recursive: true })
    await evictStaticMirror({ staticDir, mirrorDir })
    expect(fs.existsSync(live)).toBe(true)
    expect(fs.existsSync(dead)).toBe(false)
    expect(fs.existsSync(own)).toBe(false)
  })
})

describe('who may evict', () => {
  const repo = process.cwd()
  /** Every call of the mirror's two entry points in the server's and the scripts' code. */
  const calls = (): Array<{ file: string; call: string }> => {
    const out: Array<{ file: string; call: string }> = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(repo, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel); continue }
        if (!/\.(ts|mjs|js|sh)$/.test(e.name) || rel === path.join('src', 'web', 'static-mirror.ts')) continue
        const text = fs.readFileSync(path.join(repo, rel), 'utf-8')
        for (const m of text.matchAll(/\b(?:refresh|evict)StaticMirror\(\{[\s\S]*?\}\)/g)) out.push({ file: rel, call: m[0] })
      }
    }
    walk('src')
    walk('scripts')
    return out
  }

  it('every caller either sees the open windows or evicts nothing', () => {
    const found = calls()
    // The server's start, the server's pass, and the web-only deploy's script.
    expect(found.length).toBeGreaterThanOrEqual(3)
    for (const { file, call } of found) {
      const sees = /\bwindows:\s*webWindowBundles\b/.test(call) && /\bsinceStartMs:/.test(call)
      expect(sees || /\bevict:\s*false\b/.test(call), `${file}: ${call} would evict a build an open window runs: pass evict: false, or the windows and the time since the start`).toBe(true)
    }
  })
})
