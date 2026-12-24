/**
 * The durable web-asset mirror: one directory per BUILD, newest served first.
 *
 * Every deploy re-hashes and wipes `/assets` (vite `emptyOutDir`). A window that
 * was open before the deploy still runs the old entry bundle from memory, and the
 * first time it reaches for a chunk it had not loaded yet (a CodeMirror grammar
 * the moment a `.go` path is clicked, the office previewer, an API module) the
 * request 404s. Vite reports that as `vite:preloadError`, and the client's
 * stale-build recovery reloads the whole page — right under the user's click.
 * Reported 2026-09-03 from the Mac app as "clicking a path flashes the page and
 * opens nothing; the second click works": the Mac app is the one window that
 * lives across every deploy.
 *
 * So old chunks must stay fetchable. This mirror already existed to survive the
 * deploy stage being deleted under a live server (2026-09-02, twice); it now
 * keeps the last few builds instead of only the current one, and the server
 * mounts each as a fallthrough static root.
 *
 * ── Why a directory per build, and not one overlaid tree ──
 *
 * Overlaying every build into a single `assets/` and pruning by file mtime looks
 * simpler and is subtly unfixable. A copy stamps a file with the time it was
 * COPIED (when its build went live), so pruning on that clock deletes a build's
 * chunks in the very refresh that makes them previous, whenever the build was
 * live longer than the retention window — the bug would be unfixed for any repo
 * that deploys less often than the window. Re-stamping a generation when it is
 * superseded does not rescue it either: after one round the re-stamped older
 * generation is indistinguishable from the outgoing one, so every pass renews it
 * and nothing ever ages out.
 *
 * A generation directory carries its own identity (the entry hash) and its own
 * landing time (the directory's mtime), so retention needs no per-file
 * bookkeeping and no clock arithmetic. It also makes deletion safe: eviction is
 * driven by how many generations exist, NEVER by diffing against the primary.
 * That matters because the failure this mirror exists for is a sweep of the
 * deploy stage, and a sweep removes FILES while the directory still lists — a
 * diff-driven pruner reads that as "the current build ships almost nothing" and
 * deletes almost everything, including the mirror's own index.html.
 *
 * ── Retention ──
 *
 * Oldest generations are evicted until all of these hold, except that the newest
 * MIN_GENERATIONS are never evicted whatever their age (that exception is what
 * keeps a slow deploy cadence from evicting the build a window is running):
 *   · at most MAX_GENERATIONS exist,
 *   · none landed more than RETENTION_MS ago,
 *   · everything older than the newest holds at most MAX_PREVIOUS_BYTES.
 *
 * A window older than all of that still gets the loud 404 and the client-side
 * reload — the backstop stays.
 */
import fs from 'node:fs'
import path from 'node:path'
import { cloneOrCopyFile } from '../lib/clone-file.js'

/** A build stays servable this long after it went live (subject to MIN_GENERATIONS). */
export const RETENTION_MS = 72 * 60 * 60 * 1000
/**
 * Builds kept at most. A build of Walnut is 38 MB, of which about 16 MB differ from the build
 * before; files that do not are hard links (copyTree). So MAX_PREVIOUS_BYTES is reached first, at
 * about 16 older builds: 4 hours of a restart every 15 minutes (2026-12-23), in which a window left
 * on screen still finds its own build's files. Smaller changes keep more, up to this many.
 */
export const MAX_GENERATIONS = 32
/** Builds kept regardless of age — the current one plus what it replaced. */
export const MIN_GENERATIONS = 2
/** Upper bound on every generation except the newest, a file two builds share counted once. */
export const MAX_PREVIOUS_BYTES = 256 * 1024 * 1024

/** Where the per-build copies live inside the mirror dir. */
const GENS_DIR = 'gens'

/**
 * The entry bundle's hash as named by index.html, or null when unparseable.
 *
 * Matches the `<script>` tag specifically, because the CLIENT half reads
 * `document.scripts` (`runningBundleId` in web/src/utils/stale-assets.ts). A
 * `<link rel="modulepreload">` for some future `index-*` chunk would otherwise
 * make the two halves name different hashes for the same page — permanent
 * "drift" that reloads to the rate cap.
 */
export function bundleIdInHtml(html: string): string | null {
  const script = /<script[^>]+src=["'][^"']*assets\/index-([A-Za-z0-9_-]+)\.js/.exec(html)
  return script ? script[1] : null
}

export interface MirrorRefreshResult {
  /** Static roots to mount after the primary, NEWEST FIRST. */
  roots: string[]
  /** Root whose index.html the SPA fallback should use when the primary fails. */
  indexRoot: string | null
  /** A usable copy of some build is present. */
  ready: boolean
  /** The current build was copied in (it had no generation yet). */
  copied: boolean
  /** Generations kept, and the bytes held by all but the newest. */
  generations: number
  previousBytes: number
  /** Generations deleted this pass. */
  evicted: number
  /** Non-fatal problems, for the log. */
  warnings: string[]
}

export interface MirrorRefreshOptions {
  staticDir: string
  mirrorDir: string
  now?: () => number
  retentionMs?: number
  maxGenerations?: number
  maxPreviousBytes?: number
  /**
   * The generations a request may be served from, newest first, each time that set changes: first
   * the ones already whole; then, after the copy is renamed in and the size of every generation is
   * read (the eviction's listing), the set with the current build; and without each evicted one
   * before it is moved away. Only whole generations are ever named. Until the current build is
   * named, requests (and the SPA fallback) are served from the generations named before it.
   */
  onRoots?: (roots: string[]) => void
}

interface Generation {
  id: string
  dir: string
  landedAt: number
  bytes: number
}

/**
 * File calls in flight at once, over the whole tree: the copy and the size walk each make one list
 * of the tree's files first, then work through it with this many at a time. The file pool's threads
 * stay busy for the whole copy; what this bounds is the queue another file call of the start waits
 * behind (at most this many small calls), not how many of the pool's threads the copy uses.
 */
const IN_FLIGHT = 8

/** `each` over `items`, at most IN_FLIGHT at once. */
async function inPool<T>(items: readonly T[], each: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => { while (next < items.length) await each(items[next++]!) }
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, items.length) }, worker))
}

/** A tree under `root`: its directories (parents first) and its files and links, as paths relative to it. */
interface Tree { dirs: string[]; files: string[]; links: string[] }

async function listTree(root: string): Promise<Tree> {
  const tree: Tree = { dirs: [], files: [], links: [] }
  // One directory read at a time: a build has about 20.
  const walk = async (rel: string): Promise<void> => {
    const entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true })
    for (const e of entries) {
      const at = rel ? path.join(rel, e.name) : e.name
      if (e.isDirectory()) { tree.dirs.push(at); await walk(at) } else if (e.isSymbolicLink()) tree.links.push(at); else tree.files.push(at)
    }
  }
  await walk('')
  return tree
}

/**
 * Bring the mirror up to the current build, then evict old generations. Never
 * throws: every failure mode degrades to "the mirror is whatever it already
 * was", which is the whole point of having one.
 *
 * Every file call is a fs.promises call, so the server's loop thread only starts them and reads
 * their answers: 2026-12-14, the clouddev host server's start held its loop 1,853 ms in this
 * module's copy, size walk and eviction when they were synchronous (a build of 875 files, 40 MB,
 * and six generations). tests/web/static-mirror-start-loop.test.ts holds it.
 */
export function refreshStaticMirror(opts: MirrorRefreshOptions): Promise<MirrorRefreshResult> {
  // One refresh of a mirror at a time in this process: a server stopped and started again in one
  // process (tests, a leader switch) must not copy into or sweep the staging of the one before.
  const key = path.resolve(opts.mirrorDir)
  const run = (refreshing.get(key) ?? Promise.resolve()).then(() => refreshNow(opts))
  const tail = run.then(() => {}, () => {})
  refreshing.set(key, tail)
  void tail.then(() => { if (refreshing.get(key) === tail) refreshing.delete(key) })
  return run
}

/** Each mirror's last refresh in this process, by its resolved directory. */
const refreshing = new Map<string, Promise<void>>()
let stagingSeq = 0

async function refreshNow(opts: MirrorRefreshOptions): Promise<MirrorRefreshResult> {
  const { staticDir, mirrorDir } = opts
  const now = (opts.now ?? Date.now)()
  const retentionMs = opts.retentionMs ?? RETENTION_MS
  const maxGenerations = opts.maxGenerations ?? MAX_GENERATIONS
  const maxPreviousBytes = opts.maxPreviousBytes ?? MAX_PREVIOUS_BYTES
  const result: MirrorRefreshResult = {
    roots: [], indexRoot: null, ready: false, copied: false,
    generations: 0, previousBytes: 0, evicted: 0, warnings: [],
  }
  const publish = (gens: Generation[]) => { opts.onRoots?.(gens.map((g) => g.dir)) }

  try { await adoptLegacyLayout(mirrorDir) } catch (err) {
    result.warnings.push(`adopt-legacy: ${err instanceof Error ? err.message : String(err)}`)
  }

  // Copy the current build in, under its own entry hash. Reading the primary
  // first is deliberate: when the primary is already gone this throws and the
  // existing generations are left exactly as they are.
  let currentId: string | null = null
  let primaryError: unknown = null
  try {
    const id = bundleIdInHtml(await fs.promises.readFile(path.join(staticDir, 'index.html'), 'utf-8'))
    if (!id) throw new Error('index.html names no entry bundle')
    currentId = id
  } catch (err) { primaryError = err }

  // What a request may be served from while the copy runs: the generations already whole.
  try { publish(await listGenerations(mirrorDir, currentId, false)) } catch { /* nothing listed yet */ }
  // The start waits for that listing alone, and goes on in this turn: the copy starts in a later one.
  await new Promise<void>((resolve) => setImmediate(resolve))

  try {
    if (primaryError) throw primaryError
    const dest = path.join(mirrorDir, GENS_DIR, currentId!)
    if (!(await isUsableGeneration(dest))) {
      // A half-written directory from a killed deploy must not be adopted as a
      // generation, and must not block this one: replace it wholesale.
      await fs.promises.rm(dest, { recursive: true, force: true })
      await fs.promises.mkdir(path.dirname(dest), { recursive: true })
      const staging = `${dest}.partial-${process.pid}-${++stagingSeq}`
      await fs.promises.rm(staging, { recursive: true, force: true })
      const before = (await listGenerations(mirrorDir, currentId, false))[0]
      await copyTree(staticDir, staging, before?.dir)
      // Publish by rename, so neither this server's requests nor another
      // process ever see a partial tree under the real name.
      await fs.promises.rename(staging, dest)
      result.copied = true
    }
    // Landing time is the generation's own clock; refresh it so a build that is
    // still current does not age out under a long-running server.
    try { const t = new Date(now); await fs.promises.utimes(dest, t, t) } catch { /* best effort */ }
  } catch (err) {
    result.warnings.push(`copy: ${err instanceof Error ? err.message : String(err)}`)
  }

  try {
    const kept = await evictGenerations({ mirrorDir, now, retentionMs, maxGenerations, maxPreviousBytes, currentId, publish })
    result.evicted = kept.evicted
    result.roots = kept.generations.map((g) => g.dir)
    result.generations = kept.generations.length
    result.previousBytes = kept.generations.slice(1).reduce((n, g) => n + g.bytes, 0)
    result.indexRoot = result.roots[0] ?? null
    result.ready = result.indexRoot !== null
  } catch (err) {
    result.warnings.push(`evict: ${err instanceof Error ? err.message : String(err)}`)
  }

  return result
}

/** Whether the mirror holds a usable copy of build `id` (an entry hash). */
export function mirrorHoldsBuild(mirrorDir: string, id: string | null): boolean {
  if (!id) return false
  // Two small reads, asked once a minute by the static root watch (server.ts).
  const dir = path.join(mirrorDir, GENS_DIR, id)
  try {
    const named = bundleIdInHtml(fs.readFileSync(path.join(dir, 'index.html'), 'utf-8'))
    if (!named) return false
    return fs.statSync(path.join(dir, 'assets', `index-${named}.js`)).isFile()
  } catch {
    return false
  }
}

/**
 * A generation is usable only if it has the index.html AND the entry chunk that
 * index names. Anything less is a partial copy, not a build.
 */
async function isUsableGeneration(dir: string): Promise<boolean> {
  try {
    const id = bundleIdInHtml(await fs.promises.readFile(path.join(dir, 'index.html'), 'utf-8'))
    if (!id) return false
    return (await fs.promises.stat(path.join(dir, 'assets', `index-${id}.js`))).isFile()
  } catch {
    return false
  }
}

/**
 * The tree at `from`, copied to `to`: directories, files and symbolic links. A file is a clone that
 * shares the build's blocks where the file system can (APFS, btrfs, xfs: cloneOrCopyFile), so a new
 * generation writes no data there (2026-12-18: its 800 small files wrote 19 MB in the first minute of
 * each of the Mac's 25 starts a day); elsewhere it is an ordinary copy.
 *
 * A file the build in `before` also has is a hard link to that one: nothing writes into a
 * generation, and deleting one leaves the other's file. A clone could not share it: each build writes its own copy, and only that one is cloned.
 */
async function copyTree(from: string, to: string, before?: string): Promise<void> {
  const tree = await listTree(from)
  await fs.promises.mkdir(to, { recursive: true })
  for (const d of tree.dirs) await fs.promises.mkdir(path.join(to, d), { recursive: true })
  await inPool(tree.files, async (f) => {
    if (before && await linkIfSame(path.join(before, f), path.join(from, f), path.join(to, f), path.dirname(f) === 'assets')) return
    await cloneOrCopyFile(path.join(from, f), path.join(to, f))
  })
  await inPool(tree.links, async (l) => fs.promises.symlink(await fs.promises.readlink(path.join(from, l)), path.join(to, l)))
}

/**
 * `to` as a hard link of `kept`, when that holds what `from` holds; false when it does not (or cannot
 * link). `hashed`: the name carries the hash of the content, so the size is check enough.
 */
async function linkIfSame(kept: string, from: string, to: string, hashed: boolean): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([fs.promises.lstat(kept), fs.promises.stat(from)])
    if (!a.isFile() || a.size !== b.size) return false
    if (!hashed) {
      const [was, is] = await Promise.all([fs.promises.readFile(kept), fs.promises.readFile(from)])
      if (!was.equals(is)) return false
    }
    await fs.promises.link(kept, to)
    return true
  } catch { return false }
}

/**
 * Earlier versions of this mirror kept ONE build at the top level
 * (`<mirror>/index.html` + `<mirror>/assets/`). Move it into a generation so an
 * upgrade keeps whatever that copy holds instead of orphaning it — it is a real
 * build, and after 2026-09-02 it may be the only copy on the machine.
 */
async function adoptLegacyLayout(mirrorDir: string): Promise<void> {
  const legacyIndex = path.join(mirrorDir, 'index.html')
  let html: string
  try { html = await fs.promises.readFile(legacyIndex, 'utf-8') } catch { return }
  const id = bundleIdInHtml(html)
  const dest = path.join(mirrorDir, GENS_DIR, id ? `legacy-${id}` : 'legacy')
  const names = (await fs.promises.readdir(mirrorDir)).filter((name) => name !== GENS_DIR)
  if (await exists(dest)) {
    // Already adopted (or a name clash): the top-level copy is redundant.
    for (const name of names) await fs.promises.rm(path.join(mirrorDir, name), { recursive: true, force: true })
    return
  }
  await fs.promises.mkdir(dest, { recursive: true })
  for (const name of names) await fs.promises.rename(path.join(mirrorDir, name), path.join(dest, name))
}

async function exists(p: string): Promise<boolean> {
  try { await fs.promises.stat(p); return true } catch { return false }
}

/** A directory name in gens/ that is no generation: a copy being made, or one being deleted. */
const isWorkDir = (name: string) => name.includes('.partial-') || name.includes('.evicting-')

/**
 * Every usable generation: the primary's current build first, then newest landing
 * first. Landing time alone cannot rank the current build: two refreshes in one
 * millisecond tie, and a clock stepped back between deploys stamps the new build
 * older than the one it replaced, so a new load would get the old index.html.
 */
async function listGenerations(mirrorDir: string, currentId: string | null, withBytes: boolean): Promise<Generation[]> {
  const gensDir = path.join(mirrorDir, GENS_DIR)
  let names: string[]
  try { names = await fs.promises.readdir(gensDir) } catch { return [] }
  const gens: Generation[] = []
  for (const id of names) {
    const dir = path.join(gensDir, id)
    if (isWorkDir(id)) continue
    let landedAt: number
    try {
      const st = await fs.promises.stat(dir)
      if (!st.isDirectory()) continue
      landedAt = st.mtimeMs
    } catch { continue }
    if (!(await isUsableGeneration(dir))) continue
    gens.push({ id, dir, landedAt, bytes: 0 })
  }
  gens.sort((a, b) => Number(b.id === currentId) - Number(a.id === currentId) || b.landedAt - a.landedAt)
  // Newest first, each file once: what an older build adds to the disk, and so what evicting it frees.
  const counted = new Set<string>()
  if (withBytes) for (const g of gens) g.bytes = await dirBytes(g.dir, counted)
  return gens
}

/** The bytes under `dir` of files not yet in `counted` (a hard link shares its file's number). */
async function dirBytes(dir: string, counted: Set<string>): Promise<number> {
  let tree: Tree
  try { tree = await listTree(dir) } catch { return 0 }
  let total = 0
  await inPool([...tree.files, ...tree.links], async (f) => {
    try {
      const st = await fs.promises.stat(path.join(dir, f))
      const file = `${st.dev}:${st.ino}`
      if (counted.has(file)) return
      counted.add(file)
      total += st.size
    } catch { /* raced away */ }
  })
  return total
}

/**
 * Evict oldest-first until count, age and size all fit — but never below
 * MIN_GENERATIONS, whatever their age. Nothing here reads the primary, so a
 * swept or half-copied stage can never authorize a deletion.
 *
 * A victim leaves the servable set first, then its directory is renamed out of the way in one
 * step and only then deleted: a request finds the whole generation or none of it, never some of
 * its files (a file already open keeps reading after the rename and the unlink).
 */
async function evictGenerations(args: {
  mirrorDir: string; now: number; retentionMs: number; maxGenerations: number; maxPreviousBytes: number
  currentId: string | null; publish: (gens: Generation[]) => void
}): Promise<{ generations: Generation[]; evicted: number }> {
  // Sweep any staging or deleting dir a killed server left behind, so it cannot accumulate.
  const gensDir = path.join(args.mirrorDir, GENS_DIR)
  try {
    for (const name of await fs.promises.readdir(gensDir)) {
      if (!isWorkDir(name)) continue
      await fs.promises.rm(path.join(gensDir, name), { recursive: true, force: true })
    }
  } catch { /* nothing to sweep */ }

  const gens = await listGenerations(args.mirrorDir, args.currentId, true)
  args.publish(gens)
  let evicted = 0
  // The count cap can never push below the floor, however it was configured.
  const maxCount = Math.max(args.maxGenerations, MIN_GENERATIONS)
  const tooOld = () => {
    const oldest = gens[gens.length - 1]
    return !!oldest && args.now - oldest.landedAt > args.retentionMs
  }
  const tooBig = () => gens.slice(1).reduce((n, g) => n + g.bytes, 0) > args.maxPreviousBytes

  while (gens.length > maxCount || (gens.length > MIN_GENERATIONS && (tooOld() || tooBig()))) {
    const victim = gens.pop()
    if (!victim) break
    args.publish(gens)
    try {
      const away = `${victim.dir}.evicting-${process.pid}-${++stagingSeq}`
      await fs.promises.rename(victim.dir, away)
      evicted++
      await fs.promises.rm(away, { recursive: true, force: true })
    } catch { /* best effort */ }
  }
  return { generations: gens, evicted }
}
