/**
 * Which builds the web-asset mirror evicts, and the pass that evicts them (static-mirror.ts copies
 * builds in; static-mirror-generations.ts lists them).
 *
 * An open window is not reloaded when a newer build goes live: it runs its own build for hours or
 * days and loads that build's chunks on demand. Once the build is evicted, its next click that needs
 * a chunk gets a 404 and the page reloads under the click (web/src/utils/stale-assets.ts). So a
 * build is kept for as long as a CONNECTED window runs it, and the count, age and size rules below
 * judge only the builds no connected window runs.
 *
 * The server knows a window only while its socket is up. A window that is not connected (a laptop
 * with its lid closed, a phone in the background) pins nothing: its build is then kept like any
 * other, for RETENTION_MS after the last pass that saw the window, within MAX_GENERATIONS builds
 * and MAX_PREVIOUS_BYTES. Those are sized so that a night with the lid closed is covered.
 *
 * One clock orders everything: a generation's stamp (its directory's mtime), which is when it went
 * live or, later, when a pass last saw a window on it. "Oldest" is the build that has gone longest
 * without a window.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  GENS_DIR, isWorkDir, listGenerations, measureGenerations, sortGenerations, workDirFor, type Generation,
} from './static-mirror-generations.js'

/** A build no connected window runs stays servable this long after its stamp (subject to MIN_GENERATIONS). */
export const RETENTION_MS = 72 * 60 * 60 * 1000
/**
 * Builds no connected window runs, kept at most. A busy day is 25 deploys, so RETENTION_MS is 75
 * builds: this count and MAX_PREVIOUS_BYTES are both sized for 80, so that the age rule is the one
 * that evicts and a window that was away for a night still finds its build.
 */
export const MAX_GENERATIONS = 80
/** Builds kept regardless of age: the current one plus what it replaced. Only the disk cap goes below it. */
export const MIN_GENERATIONS = 2
/**
 * Upper bound on the builds no connected window runs, the current one aside; a file two builds
 * share counted once. A build of Walnut is 38 MB (measured 2026-12-24: 39,317,670 bytes in 884
 * files), of which about 16 MB differ from the build before; files that do not are hard links
 * (copyTree). 80 builds of 16 MB are 1,280 MB.
 */
export const MAX_PREVIOUS_BYTES = 1280 * 1024 * 1024
/**
 * The whole mirror on disk, builds in use included, so that kept builds cannot fill the disk:
 * 2,048 MB. The current build is 38 MB and the builds no window runs at most 1,280 MB, which leaves
 * 730 MB for builds in use on top of a full allowance: 19 that share nothing with any other, or
 * about 45 that each differ by 16 MB. A person has a handful of windows open, each on one build.
 * When the cap is met all the same, the builds no window runs go first (so a mirror of builds in
 * use alone holds 53 that share nothing), and a build in use only after them.
 */
export const MAX_MIRROR_BYTES = 2 * 1024 * 1024 * 1024
/**
 * No build is evicted this long after the server started: until its windows connect again the
 * server knows of none, and would evict the build one is about to report. A page retries its socket
 * every 250 ms while the server restarts and at most every 30 s after that (web/src/api/ws.ts), so
 * this is ten of its longest waits. The server keeps no list of the windows it had before the
 * restart to wait for: that would be a second record of builds in use.
 */
export const RECONNECT_GRACE_MS = 5 * 60 * 1000
/** A running server's eviction passes after the first: each stamps the builds in use and releases the ones no longer. */
export const EVICT_EVERY_MS = 30 * 60 * 1000

export interface PlannedGeneration {
  /** The entry hash: what a window reports as its bundle. */
  id: string
  /** When it went live, or when a pass last saw a window on it. */
  stampedAt: number
  /** What it adds to the disk: its files that no newer generation in the list holds. */
  bytes: number
}

export interface EvictionRule {
  /** Every generation, the current build first. */
  generations: readonly PlannedGeneration[]
  /** Open windows by the build each runs (webWindowBundles). */
  windows: ReadonlyMap<string, number>
  now: number
  /** How long the server has run. */
  sinceStartMs: number
  retentionMs?: number
  maxGenerations?: number
  maxPreviousBytes?: number
  maxMirrorBytes?: number
  reconnectGraceMs?: number
}

export interface Eviction {
  id: string
  /** A connected window runs it: only the disk cap evicts such a build. */
  inUse: boolean
  why: 'count' | 'age' | 'size' | 'disk'
}

/** The generations to evict, in order. Pure: reads nothing but its argument. */
export function planEviction(rule: EvictionRule): Eviction[] {
  if (rule.sinceStartMs < (rule.reconnectGraceMs ?? RECONNECT_GRACE_MS)) return []
  const [current, ...older] = rule.generations
  if (!current) return []
  const retentionMs = rule.retentionMs ?? RETENTION_MS
  // The count cap can never push below the floor, however it was configured.
  const maxCount = Math.max(rule.maxGenerations ?? MAX_GENERATIONS, MIN_GENERATIONS)
  const maxPreviousBytes = rule.maxPreviousBytes ?? MAX_PREVIOUS_BYTES
  const maxMirrorBytes = rule.maxMirrorBytes ?? MAX_MIRROR_BYTES
  const windowsOn = (g: PlannedGeneration) => rule.windows.get(g.id) ?? 0
  const sum = (gens: readonly PlannedGeneration[]) => gens.reduce((n, g) => n + g.bytes, 0)
  const newestFirst = (a: PlannedGeneration, b: PlannedGeneration) => b.stampedAt - a.stampedAt || (a.id < b.id ? -1 : 1)

  // The builds no window runs, newest first: the last one has gone longest without a window.
  const free = older.filter((g) => windowsOn(g) === 0).sort(newestFirst)
  const used = older.filter((g) => windowsOn(g) > 0)
  const out: Eviction[] = []

  // Count, age and size, over the current build and the builds no window runs: never below the floor.
  for (;;) {
    const oldest = free[free.length - 1]
    if (!oldest) break
    const count = 1 + free.length
    const why = count > maxCount ? 'count'
      : count <= MIN_GENERATIONS ? null
        : rule.now - oldest.stampedAt > retentionMs ? 'age'
          : sum(free) > maxPreviousBytes ? 'size' : null
    if (!why) break
    free.pop()
    out.push({ id: oldest.id, inUse: false, why })
  }

  // The disk cap, over everything. The builds no window runs go first, the floor with them; a build
  // in use only when nothing else is left, the one with the fewest windows first. Never the current.
  let total = current.bytes + sum(free) + sum(used)
  const fewestWindowsLast = [...used].sort((a, b) => windowsOn(b) - windowsOn(a) || newestFirst(a, b))
  while (total > maxMirrorBytes) {
    const inUse = free.length === 0
    const victim = inUse ? fewestWindowsLast.pop() : free.pop()
    if (!victim) break
    total -= victim.bytes
    out.push({ id: victim.id, inUse, why: 'disk' })
  }
  return out
}

/** Whether the process that named a work dir (`<id>.partial-<pid>-<n>`) still runs: its copy may be under way. */
function workDirOwnerRuns(name: string): boolean {
  const pid = Number(/\.(?:partial|evicting)-(\d+)-\d+$/.exec(name)?.[1])
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
  // Signal 0 sends nothing: it only asks whether the process exists.
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}

/**
 * Remove the staging and deleting directories a dead process left in the mirror, so they cannot
 * pile up. One whose process still runs is that process's copy under way (scripts/web-swap.mjs):
 * left alone. This process's own are leftovers: its refreshes run one at a time.
 */
export async function sweepWorkDirs(mirrorDir: string): Promise<void> {
  const gensDir = path.join(mirrorDir, GENS_DIR)
  try {
    for (const name of await fs.promises.readdir(gensDir)) {
      if (!isWorkDir(name) || workDirOwnerRuns(name)) continue
      await fs.promises.rm(path.join(gensDir, name), { recursive: true, force: true })
    }
  } catch { /* nothing to sweep */ }
}

export interface EvictionPass {
  mirrorDir: string
  now: number
  /** The primary's build, when its index.html could be read. */
  currentId: string | null
  /** Open windows by the build each runs (webWindowBundles), asked each time the pass decides. */
  windows: () => ReadonlyMap<string, number>
  /** How long the server has run: nothing is evicted before RECONNECT_GRACE_MS of it. */
  sinceStartMs: () => number
  limits: Pick<EvictionRule, 'retentionMs' | 'maxGenerations' | 'maxPreviousBytes' | 'maxMirrorBytes'>
  /** The generations a request may be served from, each time that set changes. */
  publish: (gens: Generation[]) => void
}

/** Passes over one listing at most: each after the first re-reads the sizes the pass before changed. */
const MAX_EVICTION_ROUNDS = 4

/**
 * One eviction pass: stamp the builds in use, then evict what planEviction names. Nothing here
 * reads the primary, so a swept or half-copied stage can never authorize a deletion.
 *
 * A victim leaves the servable set first, then its directory is renamed out of the way in one
 * step and only then deleted: a request finds the whole generation or none of it, never some of
 * its files (a file already open keeps reading after the rename and the unlink).
 */
export async function evictGenerations(pass: EvictionPass): Promise<{ generations: Generation[]; evictions: Eviction[]; inUse: number }> {
  const { now, windows } = pass
  let gens = await listGenerations(pass.mirrorDir, pass.currentId)
  // The stamps, before anything is ranked by them: a build a window runs was in use just now, and
  // the first in the list (the current build) a moment later, so it stays the newest: the one a
  // page is served from when the primary is gone, and the one the next build's files link to.
  const seen = windows()
  const stamp = async (g: Generation, at: number): Promise<void> => {
    try { const t = new Date(at); await fs.promises.utimes(g.dir, t, t); g.stampedAt = at } catch { /* best effort */ }
  }
  for (const [i, g] of gens.entries()) {
    if (i === 0) { if (g.stampedAt < now) await stamp(g, now) } else if ((seen.get(g.id) ?? 0) > 0 && g.stampedAt < now - 1) await stamp(g, now - 1)
  }
  sortGenerations(gens, gens[0]?.id ?? null)
  await measureGenerations(gens)
  pass.publish(gens)

  const evictions: Eviction[] = []
  for (let round = 0; round < MAX_EVICTION_ROUNDS; round++) {
    const plan = planEviction({ generations: gens, windows: windows(), now, sinceStartMs: pass.sinceStartMs(), ...pass.limits })
    const before = gens.map((g) => g.id)
    const removed: string[] = []
    for (const step of plan) {
      const at = gens.findIndex((g) => g.id === step.id)
      const victim = gens[at]
      // A window that connected on it since the plan: it is in use now, and the next pass judges it.
      if (!victim || at === 0 || (!step.inUse && (windows().get(victim.id) ?? 0) > 0)) continue
      gens = gens.filter((g) => g !== victim)
      pass.publish(gens)
      try {
        const away = workDirFor(victim.dir, 'evicting')
        await fs.promises.rename(victim.dir, away)
        evictions.push(step)
        removed.push(victim.id)
        await fs.promises.rm(away, { recursive: true, force: true })
      } catch { /* best effort */ }
    }
    // A victim with a kept build after it in the list: that build's size counted only the files no
    // build before it held, and the victim was one of those. Read the sizes again and judge again.
    const lastKept = before.indexOf(gens[gens.length - 1]?.id ?? '')
    if (!removed.some((id) => before.indexOf(id) < lastKept)) break
    await measureGenerations(gens)
  }
  const used = windows()
  return { generations: gens, evictions, inUse: gens.filter((g) => (used.get(g.id) ?? 0) > 0).length }
}
