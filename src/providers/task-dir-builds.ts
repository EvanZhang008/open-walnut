/**
 * The rebuildable build output in a task directory or a kept workspace (node_modules, Xcode's
 * rebuildable folders, ignored dist and test reports), and what is in use on the host: the open
 * files (readOpenPaths) and the work of the task (taskDirInUse). Bundled into the binary daemon and
 * the task-dir-core.cjs sidecar.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { ChildProcessUse, OffLoopSpawnOptions } from './daemon-child-spawn.js'
import type { SweepStop, SweepStopWhy } from './task-dir-sweep-gate.js'
import { LSTAT_BATCH, exists, newestMtime, real, realAll, within } from './task-dir-paths.js'
import { MAX_DIRS, defaultGitRunner, type GitRunner } from './task-dir-inspect.js'
import { PARKED_NOTE } from './task-dir-park.js'
import { removeTree } from '../utils/remove-tree.js'
import { lsofProgram } from '../utils/lsof-program.js'
import { setAwakeTimeout } from '../lib/awake-deadline.js'

/** How deep the build-output walk goes (findBuildDirs); the repo walk has no depth limit, only MAX_DIRS. */
const MAX_DEPTH = 6


/**
 * An Xcode derived data folder under any name (`xcodebuild -derivedDataPath
 * dd-queue`): a `Build` folder beside the module cache or the index. 2026-11-08:
 * eight such folders held about 9 GB in task directories under names like
 * `ios-final-derived-data`, and no rule knew them. Only the folders Xcode
 * rebuilds inside it go (DERIVED_PARTS), never the folder itself: logs, notes
 * or videos kept beside them stay.
 */
const isDerivedData = (entries: fs.Dirent[]): boolean =>
  entries.some((e) => e.name === 'Build' && e.isDirectory())
  && entries.some((e) => (e.name === 'ModuleCache.noindex' || e.name === 'Index.noindex') && e.isDirectory())
/** Directly in a derived data folder, one compiler store each: gone whole. */
export const XCODE_STORES = ['CompilationCache.noindex', 'SDKStatCaches.noindex', 'SDKExplicitPrecompiledModules', 'SDKExplicitPrecompiledModules.noindex']
const DERIVED_PARTS = new Set(['Build', 'ModuleCache.noindex', 'Index.noindex', ...XCODE_STORES])
/** The same inside one project's folder of Xcode's own derived data (host-cache-prune.ts), where `Build/Products` stays: someone may run that app. */
export const XCODE_PROJECT_PARTS = [path.join('Build', 'Intermediates.noindex'), 'Index.noindex', 'ModuleCache.noindex', ...XCODE_STORES]

/** Rebuildable wherever it is, when git does not track it. */
/** src/binary/runtime-tree.ts RUNTIME_MARKER (a literal: this file is also the daemon's sidecar). */
const RUNTIME_TREE_MARKER = '.walnut-runtime'
const BUILD_DIRS = new Set(['node_modules', '.build', '.next', '.turbo'])
/** Rebuildable only when the repo holding it ignores it: outside one (or unignored) a `dist/` or a test report is usually kept as evidence. */
const IGNORED_BUILD_DIRS = new Set(['dist', 'playwright-report', 'test-results'])
/**
 * Cargo's build output: a `target` folder beside a Cargo.toml, gone only as an ignored dist is (or with
 * no repo above it). 2026-12-22: three checkouts on the Mac held 751 MB of it each and no rule knew it.
 */
const CARGO_TARGET = 'target'
const isCargoTarget = (name: string, siblings: fs.Dirent[]): boolean =>
  name === CARGO_TARGET && siblings.some((x) => x.name === 'Cargo.toml' && !x.isDirectory())
  // The source it is built from beside it: an unpacked release's target may be its only binary.
  && siblings.some((x) => (x.name === 'Cargo.lock' && !x.isDirectory()) || (x.name === 'src' && x.isDirectory()))
/** What Walnut or the OS left, never work: a parked checkout's note (task-dir-park.ts), OS litter, a compiler's own record. */
const isLitter = (rel: string): boolean => rel === PARKED_NOTE || /(^|\/)\.DS_Store$|\.tsbuildinfo$/.test(rel)
/** Ignored files a clean clone may hold and still go whole: build output and OS litter. Any other ignored file (an .env, local notes) keeps it. */
export const isDisposableIgnored = (rel: string): boolean =>
  rel.split('/').some((seg) => BUILD_DIRS.has(seg) || IGNORED_BUILD_DIRS.has(seg)) || isLitter(rel)

/** Stricter, for an open task's clone: only folders a build makes again and OS litter, never a report or a dist. */
export const isRebuildableIgnored = (rel: string): boolean =>
  rel.split('/').some((seg) => BUILD_DIRS.has(seg)) || isLitter(rel)

/** Build output dirs under dir (not inside .git, not below another build dir, never through a symlink); `derived` collects the Xcode derived data folders found by their shape. */
async function findBuildDirs(dir: string, depth: number, out: string[], budget: { dirs: number; partial?: boolean }, derived: Set<string>, read?: fs.Dirent[]): Promise<void> {
  if (depth > MAX_DEPTH + 2 || --budget.dirs < 0) return
  let entries: fs.Dirent[]
  if (read) entries = read
  else try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { budget.partial = true; return }
  // A compiled Walnut file's unpacked runtime tree (src/binary/runtime-tree.ts RUNTIME_MARKER): its
  // node_modules and dist are the program's own files, not build output (2026-11-10: a Demo's file
  // died at boot, 'Missing tiktoken_bg.wasm', after its tree lost node_modules here).
  if (entries.some((e) => e.name === RUNTIME_TREE_MARKER && !e.isDirectory())) return
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name === '.git') continue
    const p = path.join(dir, e.name)
    if (BUILD_DIRS.has(e.name) || IGNORED_BUILD_DIRS.has(e.name) || isCargoTarget(e.name, entries)) { out.push(p); continue }
    // Deeper than the walk goes: unseen, so the round is not finished.
    if (depth + 1 > MAX_DEPTH + 2) { budget.partial = true; continue }
    let inner: fs.Dirent[]
    try { inner = await fsp.readdir(p, { withFileTypes: true }) } catch { budget.partial = true; continue }
    if (!inner.some((x) => x.name === '.git') && isDerivedData(inner)) {
      for (const x of inner) if (x.isDirectory() && !x.isSymbolicLink() && DERIVED_PARTS.has(x.name)) { out.push(path.join(p, x.name)); derived.add(path.join(p, x.name)) }
      continue
    }
    await findBuildDirs(p, depth + 1, out, budget, derived, inner)
  }
}

/**
 * The nearest repo above a build folder, up to and including the task
 * directory: its path, null when none holds it, 'unsure' when an ancestor is a
 * bare repo or cannot be read. (Repos INSIDE the folder: scanBuild.)
 */
async function repoHolding(build: string, top: string): Promise<string | null | 'unsure'> {
  for (let p = path.dirname(build); within(p, top); p = path.dirname(p)) {
    let names: string[]
    try { names = await fsp.readdir(p) } catch { return 'unsure' }
    if (names.includes('.git')) return p
    if (['HEAD', 'objects', 'refs'].every((n) => names.includes(n))) return 'unsure'
    if (p === top) break
  }
  return null
}

const BUILD_SCAN_DIRS = 400_000
const BUILD_SCAN_FILES = 2_000_000
/** lstats between two yields of the build walk. */
const YIELD_EVERY_FILES = 1_000

/**
 * The whole build folder, walked before it may go: whether a repo (a `.git`,
 * a bare repo) lives anywhere in it, the folder itself included (a clone kept
 * in DerivedData or node_modules may hold work of its own: never removed);
 * whether the walk saw everything (over budget or unreadable: asked again next
 * round); and the newest time of anything in it.
 */
export async function scanBuild(root: string, stop?: SweepStop): Promise<{ repo: boolean; complete: boolean; newest: number }> {
  let dirs = BUILD_SCAN_DIRS
  let files = BUILD_SCAN_FILES
  let newest = 0
  let nextYieldAt = YIELD_EVERY_FILES
  const stack = [root]
  while (stack.length > 0) {
    if (--dirs < 0) return { repo: false, complete: false, newest }
    // A checkpoint every few hundred folders: one node_modules can hold a million files.
    if (dirs % 200 === 0 && stop?.()) return { repo: false, complete: false, newest }
    const d = stack.pop()!
    let entries: fs.Dirent[]
    try { entries = await fsp.readdir(d, { withFileTypes: true }); newest = Math.max(newest, (await fsp.lstat(d)).mtimeMs) } catch { return { repo: false, complete: false, newest } }
    if (entries.some((e) => e.name === '.git')) return { repo: true, complete: true, newest }
    if (['HEAD', 'objects', 'refs'].every((n) => entries.some((e) => e.name === n))) return { repo: true, complete: true, newest }
    const fileNames: string[] = []
    for (const e of entries) {
      if (e.isDirectory() && !e.isSymbolicLink()) { stack.push(path.join(d, e.name)); continue }
      // A file rewritten in place changes no folder's time.
      if (--files < 0) return { repo: false, complete: false, newest }
      fileNames.push(e.name)
    }
    // A folder's files in batches, off the loop: one lstat each would be a round trip apiece.
    for (let i = 0; i < fileNames.length; i += LSTAT_BATCH) {
      const times = await Promise.all(fileNames.slice(i, i + LSTAT_BATCH).map((n) => fsp.lstat(path.join(d, n)).then((st) => st.mtimeMs, () => 0)))
      for (const t of times) newest = Math.max(newest, t)
    }
    // Yield now and then: one walk can lstat a million files. By files too: a folder of 2,000
    // folders of node_modules was a slice of tens of thousands of lstats (2026-11-24: the walk
    // was 14% of the server's CPU in a memory burst after a restart).
    if (dirs % 200 === 0 || BUILD_SCAN_FILES - files >= nextYieldAt) {
      nextYieldAt = BUILD_SCAN_FILES - files + YIELD_EVERY_FILES
      await new Promise((r) => setImmediate(r))
    }
  }
  return { repo: false, complete: true, newest }
}

/** The longest one lsof of the whole host may run. */
const LSOF_MAX_MS = 90_000

/**
 * Every path under `under` some process on this host has open right now: a working
 * directory, an open file, a mapped binary (a running app's executable). From `lsof`, or
 * /proc where there is no lsof; null when neither answers, so nothing in use is pruned.
 * A sweep's `stop` bounds it: an update's pause ends the lsof (no answer, so nothing in use goes),
 * and it runs at most LSOF_MAX_MS or what is left of the sweep's budget.
 */
export async function readOpenPaths(under: string, use: ChildProcessUse<'spawn'> = {}, stop?: SweepStop): Promise<string[] | null> {
  const signal = stop?.signal
  if (stop?.()) return null
  const prefix = await real(under)
  const keep = (p: string) => p === prefix || p.startsWith(prefix + path.sep) || p.startsWith(under + path.sep)
  let lsofMissing = false
  // Read piece by piece, keeping only the paths under `under`: the whole answer is every open file of
  // the machine (21 MB, 440,000 lines on a busy host, 2026-12-30), and taking it apart in one go held
  // the server's loop about 0.4 s a read.
  const fromLsof = await new Promise<string[] | null>((resolve) => {
    const options: OffLoopSpawnOptions = { stdio: ['ignore', 'pipe', 'ignore'], ...(use.spawn ? { offLoop: true as const } : {}) }
    let child: ChildProcess
    try { child = (use.spawn ?? spawn)(lsofProgram(), ['-n', '-P', '-w', '-F', 'n'], options) as ChildProcess } catch (err) {
      lsofMissing = (err as NodeJS.ErrnoException).code === 'ENOENT'
      return resolve(null)
    }
    let ended = false
    const end = () => { ended = true; try { child.kill('SIGTERM') } catch { /* gone */ } }
    const timer = setAwakeTimeout(end, Math.max(1_000, Math.min(LSOF_MAX_MS, stop?.remainingMs?.() ?? LSOF_MAX_MS)), { wallCeiling: false })
    const done = (answer: string[] | null) => { timer.clear(); signal?.removeEventListener('abort', end); resolve(answer) }
    const found = new Set<string>()
    const text = new StringDecoder('utf8')
    let rest = ''
    let said = false
    const take = (more: string, last: boolean) => {
      const lines = (rest + more).split('\n')
      rest = last ? '' : lines.pop()!
      for (const l of lines) if (l.startsWith('n') && keep(l.slice(1))) found.add(l.slice(1))
    }
    child.stdout!.on('data', (chunk: Buffer) => { said = true; take(text.write(chunk), false) })
    child.stdout!.on('error', () => { end(); done(null) })
    child.on('error', (err: NodeJS.ErrnoException) => { lsofMissing = err.code === 'ENOENT'; done(null) })
    child.on('close', (code) => {
      take(text.end(), true)
      // Only a whole answer counts: exit 0, or 1 (lsof's "some file could not be listed", printed
      // in full otherwise). A timeout, a kill or any other end is no answer.
      done(said && !ended && (code === 0 || code === 1) ? [...found] : null)
    })
    // A pause that landed after the check above (real() awaits) fired its abort already: end the child now.
    if (signal?.aborted) end()
    else signal?.addEventListener('abort', end, { once: true })
  })
  if (fromLsof) return fromLsof
  if (!lsofMissing || !(await exists('/proc/self/fd'))) return null
  const out = new Set<string>()
  let n = 0
  for (const pid of await fsp.readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue
    if (n++ % 100 === 0 && stop?.()) return null
    const links = ['cwd', 'exe']
    try { for (const fd of await fsp.readdir(`/proc/${pid}/fd`)) links.push(`fd/${fd}`) } catch { /* not ours or gone */ }
    for (const l of links) { try { const t = await fsp.readlink(`/proc/${pid}/${l}`); if (keep(t)) out.add(t) } catch { /* gone */ } }
  }
  return [...out]
}

/** What runs on the host now: a live session, a running host command, an ACP worker. */
export interface HostWork { task?: unknown; cwd?: unknown }

/**
 * Whether the task's directory is in use: work of the task itself, or work
 * whose folder is the directory or inside it, comparing real paths (macOS
 * /var is /private/var; a home reached through a link). The daemons' `busy`.
 */
export async function taskDirInUse(dir: string, taskId: string, work: Iterable<HostWork>): Promise<boolean> {
  const list = [...work]
  if (list.some((w) => w.task === taskId)) return true
  let realDir: string | undefined
  for (const w of list) {
    if (typeof w.cwd !== 'string' || !w.cwd) continue
    realDir ??= await real(dir)
    if (within(await real(w.cwd), realDir)) return true
  }
  return false
}

/**
 * The least a build folder of a task in use stays untouched before the sweep takes it. An app
 * under test is only read, which changes no time (2026-11-08: a pass took a running simulator
 * check's app); the open-file check is what protects one in use right now.
 */
export const LIVE_MIN_IDLE_MS = 6 * 3_600_000

/** A `dist` beside the package.json and the src it is built from: rebuildable. A lone dist may be a package's only code. */
const isSourceTreeDist = async (b: string): Promise<boolean> => {
  if (path.basename(b) !== 'dist') return false
  const p = path.dirname(b)
  try { return (await fsp.stat(path.join(p, 'package.json'))).isFile() && (await fsp.stat(path.join(p, 'src'))).isDirectory() } catch { return false }
}

/** What a build-output pass in one directory needs from its caller (pruneTaskDirs, pruneWorkspaceBuilds). */
export interface BuildPruneCtx {
  git: GitRunner
  /** Keep a build folder changed at or after this time (ms). */
  idleBefore?: number
  /** A directory a process may work in: only build output idle LIVE_MIN_IDLE_MS that nothing has open goes. */
  live: boolean
  inUse: boolean
  openPaths?: () => Promise<string[] | null>
  dryRun?: boolean
  /** Asked again before each removal: false stops the pass (a session started meanwhile). */
  unused: () => boolean | Promise<boolean>
  /** A sweep's checkpoint, read inside the long walk of one build folder too (scanBuild). */
  stop?: SweepStop
  /** Dry runs: folders a repo removal would have taken already. */
  skipUnder?: string[]
}

/**
 * The rebuildable build output under `dir` (node_modules, Xcode's rebuildable folders, ignored
 * dist and test reports): never a tracked file, a folder holding a repo, or one written lately.
 * `deferred`: something was left for a later pass, so the caller does not stamp it done.
 */
export async function pruneBuildsUnder(dir: string, ctx: BuildPruneCtx): Promise<{ removed: string[]; deferred: boolean }> {
  const live = ctx.live
  const removed: string[] = []
  const builds: string[] = []
  const derived = new Set<string>()
  // Each build folder's repo is read from its own ancestors, so a tree too big or too deep
  // for the repo walk (a copied source tree, a test data home) still has its build output
  // judged (2026-11-08: every large directory on the Mac had `sawAll` false and kept all of it).
  const budget: { dirs: number; partial?: boolean } = { dirs: MAX_DIRS }
  await findBuildDirs(dir, 0, builds, budget, derived)
  // A round that left something for later is not a finished one: the marker is not stamped.
  // A directory in use is never stamped done: its next round looks again.
  let deferred = budget.dirs < 0 || budget.partial === true || (live && ctx.inUse)
  const idleBefore = live ? Math.min(ctx.idleBefore ?? Date.now(), Date.now() - LIVE_MIN_IDLE_MS) : ctx.idleBefore
  // Read anew right before each removal: a process may start in another copy while the checks run.
  const realDir = await real(dir)
  const openNear = async (b: string): Promise<boolean> => {
    if (!live) return false
    const listed = await ctx.openPaths!().catch(() => null)
    if (listed === null) return true
    const open = await realAll(listed)
    const project = await real(derived.has(b) ? path.dirname(path.dirname(b)) : path.dirname(b))
    // Inside the project, or a folder above it inside the task directory: a server working
    // from there reads the build lazily and holds no file of it open between requests. Never the
    // directory itself: a session of the task works there for days (2026-12-22: every build of a
    // lead's checkouts, and derived data at its top, stayed while its session was up). A server
    // started from the task directory itself is not seen; its build still waits out the idle time.
    // A build at the top of the task directory (its project is the directory itself): only what is open in
    // that build, or in the derived data folder holding it, counts, not every checkout beside it.
    const scope = project === realDir ? await real(derived.has(b) ? path.dirname(b) : b) : project
    return open.some((o) => o !== realDir && (within(o, scope) || (within(project, o) && within(o, realDir))))
  }
  // The folder holding a build folder (a clone, a copied tree, a derived data folder) counts too:
  // tests writing their reports beside node_modules mean someone works there.
  // `fresh` also reads the time of everything inside the folder (the walk below): a build
  // something wrote into lately is someone's.
  const fresh = async (b: string, newest = 0): Promise<boolean> => idleBefore !== undefined
    && Math.max(newest, await newestMtime(b), await newestMtime(path.dirname(b))) >= idleBefore
  for (const b of builds) {
    if (!(await exists(b))) continue
    // Stopped (a session started, or a sweep's checkpoint): the rest is left for a later pass.
    if (!(await ctx.unused())) { deferred = true; break }
    if (await fresh(b)) { deferred = true; continue }
    const holder = await repoHolding(b, dir)
    // Could not tell: try again next round.
    if (holder === 'unsure') { deferred = true; continue }
    if (holder) {
      const rel = path.relative(holder, b)
      try { if ((await ctx.git(holder, ['ls-files', '-z', '--', rel])).length > 0) continue } catch { deferred = true; continue }
      if (IGNORED_BUILD_DIRS.has(path.basename(b)) || path.basename(b) === CARGO_TARGET) {
        // check-ignore exits 1 for "not ignored" (kept for good) and 128 on an error (asked again).
        try { await ctx.git(holder, ['check-ignore', '-q', '--', rel]) } catch (err) { if ((err as { code?: unknown }).code !== 1) deferred = true; continue }
      }
    } else if (!BUILD_DIRS.has(path.basename(b)) && !derived.has(b) && !(await isSourceTreeDist(b)) && path.basename(b) !== CARGO_TARGET) continue
    if (ctx.dryRun && (ctx.skipUnder ?? []).some((r) => within(b, r))) continue
    const scan = await scanBuild(b, ctx.stop)
    if (scan.repo) continue
    if (!scan.complete) { deferred = true; continue }
    // The checks above awaited git and a walk: a session that started meanwhile, or a write into the folder, wins.
    if (!(await ctx.unused())) { deferred = true; break }
    if (await fresh(b, scan.newest)) { deferred = true; continue }
    // Last, so the open files are read right before the removal.
    if (await openNear(b)) { deferred = true; continue }
    try {
      if (!ctx.dryRun) {
        // Put the parent's time back: a removal is not a use, and a sibling build folder judged next must not read new.
        let parent: fs.Stats | null = null
        try { parent = await fsp.stat(path.dirname(b)) } catch { /* gone */ }
        await removeTree(b)
        if (parent) try { await fsp.utimes(path.dirname(b), parent.atime, parent.mtime) } catch { /* left new: the next round waits */ }
      }
      removed.push(path.relative(dir, b))
    } catch { deferred = true }
  }
  return { removed, deferred }
}

export interface WorkspaceBuildPrune {
  pruned: Array<{ root: string; builds: string[]; complete: boolean }>
  refused: Array<{ root: string; reason: string }>
  /** A checkpoint stopped the pass (`stop`): the roots after it were not looked at. */
  stopped?: SweepStopWhy
}

/**
 * The build output alone of kept task workspaces (workspace-prune-builds-v1): git worktrees under
 * this host's worktrees folder (kept for their commits or changes, or of an open task). Their
 * source, branch and every tracked file stay; by the same rules as a task directory's,
 * untracked node_modules, .build, .next, .turbo and Xcode's rebuildable folders go, and dist,
 * test-results and playwright-report when git ignores them. A worktree a process or this
 * daemon works in is skipped whole, and each removal is checked against the open files again. A root outside the folder, the folder itself, or
 * a folder that is not a worktree (no `.git` file) is refused. 2026-12-01: four kept workspaces of
 * finished tasks held about 8 GB of node_modules and derived data on the Mac.
 */
export async function pruneWorkspaceBuilds(worktreesRoot: string, roots: unknown[], opts: {
  idleBefore: number
  /** Every path a process has open (cwd, open or mapped file); null = could not tell, so nothing goes. */
  openPaths: () => Promise<string[] | null>
  /** Work this daemon knows of in a folder (a session, a command it runs) that lsof may not show yet. */
  busy?: (root: string) => boolean | Promise<boolean>
  git?: GitRunner
  dryRun?: boolean
  /** Read between workspaces and build folders: a stop leaves the rest for the next round. */
  stop?: SweepStop
}): Promise<WorkspaceBuildPrune> {
  const res: WorkspaceBuildPrune = { pruned: [], refused: [] }
  const base = await real(worktreesRoot)
  // One read of the open files per pass (a whole-system lsof), fresh enough for a minute; a
  // worktree anything works in is skipped before its build folders are walked.
  let open: { at: number; paths: Promise<string[] | null> } | null = null
  const openPaths = (): Promise<string[] | null> => {
    if (!open || Date.now() - open.at > 60_000) open = { at: Date.now(), paths: opts.openPaths().then((p) => (p ? realAll(p) : null), () => null) }
    return open.paths
  }
  if (base.split(path.sep).filter(Boolean).length < 2) return res
  for (const raw of roots.slice(0, 100)) {
    const why = opts.stop?.()
    if (why) { res.stopped = why; break }
    if (typeof raw !== 'string' || !path.isAbsolute(raw)) { res.refused.push({ root: String(raw), reason: 'not an absolute path' }); continue }
    const root = await real(raw)
    const rel = path.relative(base, root)
    if (!within(root, base) || root === base || rel.split(path.sep).length < 2) { res.refused.push({ root: raw, reason: `not inside the worktrees folder ${base}` }); continue }
    let dotGit: fs.Stats
    try { dotGit = await fsp.lstat(path.join(root, '.git')) } catch { res.refused.push({ root: raw, reason: 'gone or not a worktree' }); continue }
    if (!dotGit.isFile()) { res.refused.push({ root: raw, reason: 'not a git worktree' }); continue }
    const busy = async (): Promise<boolean> => (await opts.busy?.(root)) === true || (await opts.busy?.(raw)) === true
    const before = await openPaths()
    if (await busy() || before === null || before.some((o) => within(o, root))) { res.pruned.push({ root: raw, builds: [], complete: false }); continue }
    const pass = await pruneBuildsUnder(root, {
      git: opts.git ?? defaultGitRunner, idleBefore: opts.idleBefore, live: true, inUse: false,
      openPaths, dryRun: opts.dryRun, unused: async () => !opts.stop?.() && !(await busy()), stop: opts.stop,
    })
    res.pruned.push({ root: raw, builds: pass.removed, complete: !pass.deferred })
  }
  return res
}
