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
 * The rule is planEviction (static-mirror-eviction.ts). A build a CONNECTED window runs is kept,
 * whatever its age and however many builds came after it: an open window is not reloaded for a
 * newer build, so it loads its own build's chunks for hours or days. The builds no connected window
 * runs are evicted oldest first until all of these hold, except that the newest MIN_GENERATIONS are
 * never evicted whatever their age:
 *   · at most MAX_GENERATIONS exist (80),
 *   · none was stamped more than RETENTION_MS ago (72 hours),
 *   · all but the current one hold at most MAX_PREVIOUS_BYTES (1,280 MB, about 80 builds).
 * One exception to "kept": the whole mirror holds at most MAX_MIRROR_BYTES (2 GiB). Over it, the
 * builds no window runs go first and a build in use last, which the server logs at warn.
 *
 * The server knows a window only while its socket is up. A window that is not connected (a lid
 * closed, a phone in the background) pins nothing: its build stays for 72 hours after the last pass
 * that saw the window, within the 80 builds and the 1,280 MB.
 *
 * A generation's stamp is its directory's mtime: when it went live, and from then on the last pass
 * that saw a window on it. The current build's stamp is always the newest.
 *
 * refreshStaticMirror only copies the build in. Eviction is evictStaticMirror, which must be told
 * the windows and how long the server has run: the server calls it RECONNECT_GRACE_MS after its
 * start (its windows have connected again by then) and every EVICT_EVERY_MS after. A script
 * (scripts/web-swap.mjs) cannot see the windows and only copies.
 *
 * A window whose build is gone all the same still gets the loud 404 and the client-side reload:
 * the backstop stays.
 */
import fs from 'node:fs'
import path from 'node:path'
import { cloneOrCopyFile } from '../lib/clone-file.js'
import { evictGenerations, sweepWorkDirs, type Eviction } from './static-mirror-eviction.js'
import {
  GENS_DIR, bundleIdInHtml, isUsableGeneration, inPool, listGenerations, listTree, workDirFor, type Generation,
} from './static-mirror-generations.js'

export { bundleIdInHtml } from './static-mirror-generations.js'

export { RETENTION_MS, MAX_GENERATIONS, MIN_GENERATIONS, MAX_PREVIOUS_BYTES, MAX_MIRROR_BYTES, RECONNECT_GRACE_MS, EVICT_EVERY_MS } from './static-mirror-eviction.js'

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
  /** The builds deleted this pass, and why each. */
  evictions: Eviction[]
  /** Builds kept that a window runs, and the bytes of the whole mirror (0 when no eviction pass ran). */
  inUse: number
  mirrorBytes: number
  /** Non-fatal problems, for the log. */
  warnings: string[]
}

export interface MirrorRefreshOptions {
  staticDir: string
  mirrorDir: string
  now?: () => number
  /**
   * The generations a request may be served from, newest first, each time that set changes: first
   * the ones already whole; then the set with the current build, once its copy is renamed in; and,
   * in an eviction pass, the set without each evicted one before it is moved away. Only whole
   * generations are ever named. Until the current build is named, requests (and the SPA fallback)
   * are served from the generations named before it.
   */
  onRoots?: (roots: string[]) => void
}

/** An eviction pass needs what only a running server knows: there is no default for either. */
export interface MirrorEvictOptions extends MirrorRefreshOptions {
  /** Open windows by the build each runs (webWindowBundles), asked each time the pass decides. */
  windows: () => ReadonlyMap<string, number>
  /** How long the server has run: nothing is evicted before RECONNECT_GRACE_MS of it. */
  sinceStartMs: () => number
  retentionMs?: number
  maxGenerations?: number
  maxPreviousBytes?: number
  maxMirrorBytes?: number
}

/**
 * Bring the mirror up to the current build: copy it in when the mirror lacks it. Evicts nothing. Never
 * throws: every failure mode degrades to "the mirror is whatever it already
 * was", which is the whole point of having one.
 *
 * Every file call is a fs.promises call, so the server's loop thread only starts them and reads
 * their answers: 2026-12-14, the clouddev host server's start held its loop 1,853 ms in this
 * mirror's copy, size walk and eviction when they were synchronous (a build of 875 files, 40 MB,
 * and six generations). tests/web/static-mirror-start-loop.test.ts holds it.
 */
export function refreshStaticMirror(opts: MirrorRefreshOptions): Promise<MirrorRefreshResult> {
  return inTurn(opts, null)
}

/**
 * One eviction pass over the mirror, with no copy: the builds open windows run are stamped and kept,
 * the rest judged by planEviction. The server's timer calls it; it waits its turn behind a refresh.
 */
export function evictStaticMirror(opts: MirrorEvictOptions): Promise<MirrorRefreshResult> {
  return inTurn(opts, opts)
}

/** `evict`: the pass's own options, or null for a refresh that copies. */
function inTurn(opts: MirrorRefreshOptions, evict: MirrorEvictOptions | null): Promise<MirrorRefreshResult> {
  // One refresh of a mirror at a time in this process: a server stopped and started again in one
  // process (tests, a leader switch) must not copy into or sweep the staging of the one before.
  const key = path.resolve(opts.mirrorDir)
  const run = (refreshing.get(key) ?? Promise.resolve()).then(() => refreshNow(opts, evict))
  const tail = run.then(() => {}, () => {})
  refreshing.set(key, tail)
  void tail.then(() => { if (refreshing.get(key) === tail) refreshing.delete(key) })
  return run
}

/** Each mirror's last refresh in this process, by its resolved directory. */
const refreshing = new Map<string, Promise<void>>()

async function refreshNow(opts: MirrorRefreshOptions, evict: MirrorEvictOptions | null): Promise<MirrorRefreshResult> {
  const { staticDir, mirrorDir } = opts
  const now = (opts.now ?? Date.now)()
  const result: MirrorRefreshResult = {
    roots: [], indexRoot: null, ready: false, copied: false,
    generations: 0, previousBytes: 0, evicted: 0, evictions: [], inUse: 0, mirrorBytes: 0, warnings: [],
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
  try { publish(await listGenerations(mirrorDir, currentId)) } catch { /* nothing listed yet */ }
  // The start waits for that listing alone, and goes on in this turn: the copy starts in a later one.
  await new Promise<void>((resolve) => setImmediate(resolve))
  // What a dead process left half copied or half deleted: swept at every refresh and every pass.
  await sweepWorkDirs(mirrorDir)

  let staging: string | null = null
  if (!evict) try {
    if (primaryError) throw primaryError
    const dest = path.join(mirrorDir, GENS_DIR, currentId!)
    if (!(await isUsableGeneration(dest))) {
      // A half-written directory from a killed deploy must not be adopted as a
      // generation, and must not block this one: replace it wholesale.
      await fs.promises.rm(dest, { recursive: true, force: true })
      await fs.promises.mkdir(path.dirname(dest), { recursive: true })
      staging = workDirFor(dest, 'partial')
      await fs.promises.rm(staging, { recursive: true, force: true })
      const before = (await listGenerations(mirrorDir, currentId))[0]
      await copyTree(staticDir, staging, before?.dir)
      // Publish by rename, so neither this server's requests nor another
      // process ever see a partial tree under the real name.
      await fs.promises.rename(staging, dest)
      staging = null
      result.copied = true
    }
    // Landing time is the generation's own clock; refresh it so a build that is
    // still current does not age out under a long-running server.
    try { const t = new Date(now); await fs.promises.utimes(dest, t, t) } catch { /* best effort */ }
  } catch (err) {
    result.warnings.push(`copy: ${err instanceof Error ? err.message : String(err)}`)
    // The copy that failed is this refresh's own: nothing is left of it for a later pass to find.
    if (staging) await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {})
  }

  try {
    let gens: Generation[]
    if (!evict) {
      gens = await listGenerations(mirrorDir, currentId)
      publish(gens)
    } else {
      const limits = {
        ...(evict.retentionMs !== undefined ? { retentionMs: evict.retentionMs } : {}),
        ...(evict.maxGenerations !== undefined ? { maxGenerations: evict.maxGenerations } : {}),
        ...(evict.maxPreviousBytes !== undefined ? { maxPreviousBytes: evict.maxPreviousBytes } : {}),
        ...(evict.maxMirrorBytes !== undefined ? { maxMirrorBytes: evict.maxMirrorBytes } : {}),
      }
      const kept = await evictGenerations({ mirrorDir, now, currentId, windows: evict.windows, sinceStartMs: evict.sinceStartMs, limits, publish })
      gens = kept.generations
      result.evictions = kept.evictions
      result.evicted = kept.evictions.length
      result.inUse = kept.inUse
      result.previousBytes = gens.slice(1).reduce((n, g) => n + g.bytes, 0)
      result.mirrorBytes = gens.reduce((n, g) => n + g.bytes, 0)
    }
    result.roots = gens.map((g) => g.dir)
    result.generations = gens.length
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

