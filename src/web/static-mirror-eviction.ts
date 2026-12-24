/**
 * Which builds the web-asset mirror evicts (static-mirror.ts does the file work).
 *
 * An open window is not reloaded when a newer build goes live: it runs its own build for hours or
 * days and loads that build's chunks on demand. Once the build is evicted, its next click that needs
 * a chunk gets a 404 and the page reloads under the click (web/src/utils/stale-assets.ts). So a
 * build is kept for as long as a window runs it, and the count, age and size rules below judge only
 * the builds no window runs.
 *
 * One clock orders everything: a generation's stamp (its directory's mtime), which is when it went
 * live or, later, when a pass last saw a window on it. "Oldest" is the build that has gone longest
 * without a window.
 */

/** A build no window runs stays servable this long after its stamp (subject to MIN_GENERATIONS). */
export const RETENTION_MS = 72 * 60 * 60 * 1000
/**
 * Builds no window runs, kept at most. A build of Walnut is 38 MB, of which about 16 MB differ from
 * the build before; files that do not are hard links (copyTree). So MAX_PREVIOUS_BYTES is reached
 * first, at about 16 older builds: 4 hours of a restart every 15 minutes (2026-12-23). Smaller
 * changes keep more, up to this many.
 */
export const MAX_GENERATIONS = 32
/** Builds kept regardless of age: the current one plus what it replaced. Only the disk cap goes below it. */
export const MIN_GENERATIONS = 2
/** Upper bound on the builds no window runs, the current one aside; a file two builds share counted once. */
export const MAX_PREVIOUS_BYTES = 256 * 1024 * 1024
/**
 * The whole mirror on disk, builds in use included, so that kept builds cannot fill the disk.
 * A build weighs 38 MB alone and about 16 MB beside its neighbour. 2 GiB holds the current build
 * (38 MB), the 256 MB of builds no window runs, and 1,754 MB of builds in use: 46 that share
 * nothing with any other, or about 110 that each differ by 16 MB. A person has a handful of windows
 * open, each on one build, so the cap is met only by a fault (windows that never go away), and it is
 * under 8% of the 26 GiB free on the smallest disk this runs on.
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
  /** How long the server has run; omitted by a caller that is no server (a test of the rule). */
  sinceStartMs?: number
  retentionMs?: number
  maxGenerations?: number
  maxPreviousBytes?: number
  maxMirrorBytes?: number
  reconnectGraceMs?: number
}

export interface Eviction {
  id: string
  /** A window runs it: only the disk cap evicts such a build. */
  inUse: boolean
  why: 'count' | 'age' | 'size' | 'disk'
}

/** The generations to evict, in order. Pure: reads nothing but its argument. */
export function planEviction(rule: EvictionRule): Eviction[] {
  if ((rule.sinceStartMs ?? Infinity) < (rule.reconnectGraceMs ?? RECONNECT_GRACE_MS)) return []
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
