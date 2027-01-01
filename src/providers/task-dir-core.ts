/**
 * The host side of task directories (src/lib/task-dir.ts says what they are):
 * the daemon makes one when it starts a session for a task, lists its own, and
 * removes the ones the server says are done with, after checking on THIS host
 * that no repo inside still holds work that exists nowhere else.
 *
 * Bundled into the binary daemon and shipped as the task-dir-core.cjs sidecar
 * for the source twin; 'task-dir-v1' is advertised only where it loads.
 *
 * The removal rule is fail-safe. The whole directory stays when any repo in it
 * (clones, worktrees, submodules, repos nested in ignored dirs, bare repos) has
 * uncommitted or untracked files, a stash, or commits that no TRUSTED remote has;
 * when a worktree of a repo in it lives outside it; when the scan could not see
 * everything; and when any git call errors or times out. A remote is trusted
 * when it is not a local path, or is a local path that exists outside the task
 * root and the temp dirs (a leader that fetched a worker's task-dir clone must
 * not make both look pushed). A commit landed under another hash on the branch it tracks in a
 * trusted local remote (the exact same patch, no merge or empty commit of our own) counts as pushed. Only a directory carrying this task's marker,
 * under the root, unused since the server looked, with no live session of the
 * task on this host, is ever removed, and its marker goes last, so a removal
 * that fails halfway is listed and retried.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { TASK_DIR_MARKER, isTaskDirId, taskDirPath } from '../lib/task-dir.js'
import type { SweepStop, SweepStopWhy } from './task-dir-sweep-gate.js'
import { borrowsUnknownOf, createBorrowIndex, type BorrowAnswer, type BorrowsUnknown } from './task-dir-borrow-index.js'
import { parkCheckout, type RoomToPack } from './task-dir-park.js'
import { readMarkerAsync, stampLooked } from './task-dir-markers.js'
import { MAX_DIRS, defaultGitRunner, findRepos, hasLocalChanges, inspectTaskDir, type FoundRepo, type GitRunner } from './task-dir-inspect.js'
import { isDisposableIgnored, isRebuildableIgnored, pruneBuildsUnder } from './task-dir-builds.js'
import { newestMtime, real, realAll, within } from './task-dir-paths.js'
import { removeTree } from '../utils/remove-tree.js'

export { taskDirRoot, taskDirPath, isTaskDirId, TASK_DIR_MARKER } from '../lib/task-dir.js'
export { ensureTaskDir, listTaskDirs, type TaskDirEntry } from './task-dir-markers.js'
export { defaultGitRunner, gitRunnerWith, inspectTaskDir, unmergedWork, volatileRoots, type GitRunner, type TaskDirInspection } from './task-dir-inspect.js'
export { LIVE_MIN_IDLE_MS, pruneWorkspaceBuilds, readOpenPaths, taskDirInUse, type HostWork, type WorkspaceBuildPrune } from './task-dir-builds.js'
export { parkCheckout, PARKED_NOTE, type ParkResult, type RoomToPack } from './task-dir-park.js'
export { packTaskFiles, type PackFilesResult } from './task-dir-pack.js'
export { taskDirSizes, type TaskDirSize } from './task-dir-sizes.js'
export { createBorrowIndex, BORROW_INDEX_FILE, type BorrowIndex, type BorrowAnswer, type BorrowsUnknown } from './task-dir-borrow-index.js'
export { createSweepGate, sweepBudgetMs, sweepBusyWords, sweepStop, SWEEP_COMMANDS, type SweepStop, type SweepStopWhy } from './task-dir-sweep-gate.js'
// Tool caches pruned while the disk is low (host-cache-prune.ts), and the session history
// archive (transcript-archive.ts): the source twin loads both through this sidecar too.
export { bunInstallCacheDirs, bunInstallInPs, bunTranspilerCacheDirs, compileInPs, pruneCacheEntries, pruneHostCaches, pruneXcodeCaches, xcodeCacheDirs, type CachePruneResult } from './host-cache-prune.js'
export { archiveTranscripts, liveTranscriptIdsFromPs, restoreForStart, resumeSourceId, setArchiveInfo, setArchiveLog, setRemoteFetcher, RemoteHistoryError, plainFindResults, findNameMatch, type ArchiveReport } from './transcript-archive.js'
// A read of an archived session answers from the archive, restoring nothing (transcript-read-through.ts).
export { readThrough, isArchiveGone, movedSinceLook, READ_LOOKS, plainListing, openForRead, statForRead, readdirPlain, setRemoteReader, RemoteReadUnsupportedError, REMOTE_READ_PART_BYTES, type ArchivedFile, type ReadHandle, type RemoteReader } from './transcript-read-through.js'
// The page silencer's preload rides this sidecar to the source twin (pw-silence-core.ts).
export { ensurePwSilencePreloadAsync, pwSilenceDir, pwSilenceSessionEnv } from './pw-silence-core.js'

export interface RemoveResult {
  removed: string[]
  kept: Array<{ taskId: string; reasons: string[] }>
  missing: string[]
  /** The ids a checkpoint stopped before (`stop`): not looked at, or not to the end, so asked again next round. */
  unfinished?: string[]
  stopped?: SweepStopWhy
  /** Which task directories' borrows were not known, when any: every lender stayed for them (the leader logs it). */
  borrowsUnknown?: BorrowsUnknown
}

/**
 * What the repos under the root borrow, asked once per sweep. What it could not learn goes in the
 * result, unless the sweep stopped (that answer proves nothing, and the stop is reported instead).
 */
async function askLenders(ask: () => Promise<BorrowAnswer | null>, res: { borrowsUnknown?: BorrowsUnknown }, stop?: SweepStop): Promise<BorrowAnswer | null> {
  const answer = await ask().catch(() => null)
  if (!stop?.()) res.borrowsUnknown = borrowsUnknownOf(answer)
  return answer
}

/** The objects directories borrowed, or null while any directory's borrows are not known. */
const borrowedIn = (a: BorrowAnswer | null): Set<string> | null => (a && a.unknown.length === 0 ? new Set(a.lenders.keys()) : null)

/** A git call the stop does not end: the cleanup after a removal, which must finish once the files are gone. */
const cleanupGitOf = (opts: { cleanupGit?: GitRunner }): GitRunner => opts.cleanupGit ?? defaultGitRunner

/**
 * A sweep stopped at a checkpoint while at item `from`: that item and every one after it are
 * `unfinished` (asked again next round), and the answer says why.
 */
function stopAt(res: { unfinished?: string[]; stopped?: SweepStopWhy }, items: unknown[], from: number, why: SweepStopWhy): void {
  res.stopped = why
  res.unfinished = items.slice(from).map((raw) => {
    const item = raw as RemoveItem
    return typeof item === 'string' ? item : item && typeof item === 'object' ? item.taskId : undefined
  }).filter((id): id is string => isTaskDirId(id))
}

/** A removal request: a task id, or the id with the time (ms) the server last saw the directory used. */
export type RemoveItem = string | { taskId: string; usedBefore?: number }

/** The real folders an item says its task's sessions work in; null when it says nothing of them. */
const keepPathsOf = async (item: unknown): Promise<string[] | null> => {
  const paths = item && typeof item === 'object' ? (item as { keepPaths?: unknown }).keepPaths : undefined
  return Array.isArray(paths) ? realAll(paths.filter((p): p is string => typeof p === 'string' && path.isAbsolute(p))) : null
}

/** Everything but the marker first, then the marker and the directory. */
async function removeDir(dir: string): Promise<void> {
  for (const name of await fsp.readdir(dir)) {
    if (name !== TASK_DIR_MARKER) await removeTree(path.join(dir, name))
  }
  await removeTree(dir)
}

/**
 * Remove the named task directories that hold nothing unique. `busy` says a
 * live session on this host belongs to the task or works inside the path,
 * which keeps it. `usedBefore` keeps one a session used since the server
 * looked: the marker is read again right before anything is deleted.
 */
export async function removeTaskDirs(
  root: string,
  items: unknown[],
  opts: {
    busy?: (dir: string, taskId: string) => boolean | Promise<boolean>; git?: GitRunner; volatile?: string[]; stop?: SweepStop; now?: Date
    /** For `worktree prune` after a removal: a git the stop does not end (the daemon's `git` is ended by it). */
    cleanupGit?: GitRunner
    /**
     * What the repos under the root borrow (task-dir-borrow-index.ts), asked once, when the first
     * directory passes its check. A directory keeps when a repo in ANOTHER task directory borrows
     * from anywhere inside it (an object store the repo walk does not see too: under node_modules,
     * or with no refs), and, when it holds an object store of its own, while that is not known
     * (null, or `unknown` not empty). Without it (tests) the borrows are not checked.
     */
    lenders?: () => Promise<BorrowAnswer | null>
  } = {},
): Promise<RemoveResult> {
  const res: RemoveResult = { removed: [], kept: [], missing: [] }
  const realRoot = path.resolve(root)
  if (realRoot.split(path.sep).filter(Boolean).length < 2) return res
  const git = opts.git ?? defaultGitRunner
  const list = items.slice(0, 500)
  // Every directory looked at and kept says so, so the leader asks the ones never looked at first.
  const looked: Array<{ dir: string }> = []
  const keep = (taskId: string, reasons: string[], dir?: string) => { res.kept.push({ taskId, reasons }); if (dir) looked.push({ dir }) }
  let borrows: BorrowAnswer | null | undefined
  for (let i = 0; i < list.length; i++) {
    const why = opts.stop?.()
    if (why) { stopAt(res, list, i, why); break }
    const item = list[i] as RemoveItem
    const id = typeof item === 'string' ? item : item && typeof item === 'object' ? item.taskId : undefined
    if (!isTaskDirId(id)) continue
    const usedBefore = typeof item === 'object' && typeof item.usedBefore === 'number' ? item.usedBefore : undefined
    const dir = taskDirPath(realRoot, id)!
    const stillUnused = async (): Promise<boolean> => {
      if (usedBefore === undefined) return true
      const now = await readMarkerAsync(dir)
      // Fail-safe: a marker that no longer reads is not proof the directory went unused.
      if (!now) return false
      const last = Date.parse(now.lastUsedAt ?? '')
      return !Number.isFinite(last) || last <= usedBefore
    }
    const marker = await readMarkerAsync(dir)
    if (!marker) { res.missing.push(id); continue }
    if (marker.taskId !== id) { keep(id, ['marker names another task']); continue }
    if (await opts.busy?.(dir, id)) { keep(id, ['a live session works in it'], dir); continue }
    const { reasons, worktreeOwners, objectStores, stopped } = await inspectTaskDir(dir, git, { root: realRoot, volatile: opts.volatile, stop: opts.stop })
    if (stopped) { stopAt(res, list, i, stopped); break }
    if (reasons.length === 0 && opts.lenders) {
      if (borrows === undefined) {
        borrows = await askLenders(opts.lenders, res, opts.stop)
        // A walk the checkpoint stopped proves nothing: the directory waits for the next round.
        const halt = opts.stop?.()
        if (halt) { stopAt(res, list, i, halt); break }
      }
      const realDir = await real(dir)
      for (const [objects, by] of borrows?.lenders ?? []) {
        const other = [...by].find((b) => b !== id)
        if (within(objects, realDir) && other) { reasons.push(`a repo in task directory ${other} borrows its objects (${path.relative(realDir, objects)})`); break }
      }
      // Unknown borrows keep a directory with an object store the walk saw; the known ones above keep any.
      if (reasons.length === 0 && objectStores.length > 0 && (!borrows || borrows.unknown.length > 0)) {
        reasons.push(`could not check which repos borrow objects (${borrows ? `${borrows.unknown.length} directories not walked` : 'not known now'})`)
      }
    }
    if (reasons.length > 0) { keep(id, reasons, dir); continue }
    // The check can take a while; a session that started meanwhile wins.
    if (!(await stillUnused()) || await opts.busy?.(dir, id)) { keep(id, ['used again since the sweep looked'], dir); continue }
    try {
      await removeDir(dir)
      res.removed.push(id)
      // The repo a removed worktree belonged to forgets it, so its branch can be checked out again,
      // even when the stop lands now: the files are gone, and a record left would point at nothing.
      for (const owner of worktreeOwners) await cleanupGitOf(opts)(path.dirname(owner), ['--git-dir', owner, 'worktree', 'prune']).catch(() => {})
    } catch (err) {
      keep(id, [`remove failed: ${(err as Error).message}`], dir)
    }
  }
  await stampLooked(looked, { removeCheckedAt: (opts.now ?? new Date()).toISOString() })
  return res
}

// ── Pruning a finished task's directory (task-dir-prune-v1) ──
// A day after its task completed, the bulk goes and the rest stays until the
// whole directory may go: each repo that holds nothing unique (the rule above,
// for that repo alone), and rebuildable build output git does not track. The
// evidence, notes and any repo with work of its own stay. 2026-10-31: task
// directories held 27 GB, most of it clean clones and node_modules of tasks
// already done, and the Mac fell under 25 GB free.


/** A checkout whose files were put away (task-dir-park.ts): `bytes` as du counts them, blocks another copy shares included. */
export interface ParkedRepo { repo: string; files: number; bytes: number }
export interface PruneResult {
  /** `parked`: checkouts that stay with their files put away. `whole`: idle ones that could not be, and why. */
  pruned: Array<{ taskId: string; repos: string[]; builds: string[]; parked?: ParkedRepo[]; whole?: Array<{ repo: string; why: string }> }>
  kept: Array<{ taskId: string; reasons: string[] }>
  missing: string[]
  /** The ids a checkpoint stopped before or inside (`stop`): left unstamped, asked again next round. */
  unfinished?: string[]
  stopped?: SweepStopWhy
  borrowsUnknown?: BorrowsUnknown
}

/**
 * What the repos under the root borrow (`clone --shared`: removing a lender breaks the borrower),
 * when the caller passes no `lenders`: walked whole, every call. The daemon keeps the walks per
 * directory instead (task-dir-borrow-index.ts) and passes them.
 */
const walkLenders = (root: string, stop?: SweepStop) => () => createBorrowIndex(root).lenders({ stop })

export interface PruneOptions {
  busy?: (dir: string, taskId: string) => boolean | Promise<boolean>
  git?: GitRunner
  volatile?: string[]
  now?: Date
  dryRun?: boolean
  /** Only build output, never a repo, and the marker records `buildsPrunedAt` (pruneTaskBuilds). */
  buildsOnly?: boolean
  /** Keep a build folder that it, any folder inside it, its parent or a direct entry of those changed at or after this time (ms). */
  idleBefore?: number
  /** For a directory a live session or host command works in (live mode): the idle time instead, when older (the leader's calm one while only its everyday free target is missed). */
  liveIdleBefore?: number
  /**
   * With buildsOnly (every sweep round sends it): a directory in use is pruned too, but only
   * build output untouched for LIVE_MIN_IDLE_MS whose project folder (the one holding it) no
   * process has open (a working directory, an open or mapped file). Read again right before
   * each removal; null = could not tell, so nothing goes.
   */
  openPaths?: () => Promise<string[] | null>
  /** Read between directories, repos and build folders: a stop leaves the rest for the next round. */
  stop?: SweepStop
  /** What the repos under the root borrow, read once (default walkLenders); a repo goes only while every directory's borrows are known. */
  lenders?: () => Promise<BorrowAnswer | null>
  /** For `worktree prune` after a removal: a git the stop does not end. */
  cleanupGit?: GitRunner
  /** The server's disk-write ledger. */
  noteWrite?: (file: string, bytes: number) => void
  roomToPack?: RoomToPack
  /**
   * Park each repo that stays (task-dir-park.ts), untouched since `idleBefore` and holding no folder of
   * the item's `keepPaths`; an item that names none keeps its repos whole. `openPaths`: read right before one is parked.
   */
  park?: { openPaths: () => Promise<string[] | null>; idleBefore: number }
}

type PrunedDir = PruneResult['pruned'][number]
/** Park one repo of `done`'s directory and say there what came of it. */
async function parkInto(done: PrunedDir, dir: string, repoDir: string, ctx: {
  git: GitRunner; cleanupGit?: GitRunner; dryRun?: boolean; stop?: SweepStop
  openPaths: () => Promise<string[] | null>; unused: () => Promise<boolean>
  noteWrite?: (file: string, bytes: number) => void
  roomToPack?: RoomToPack
}): Promise<{ later: boolean }> {
  const realDir = await real(repoDir)
  const res = await parkCheckout(repoDir, {
    git: ctx.git, writeGit: cleanupGitOf(ctx), noteWrite: ctx.noteWrite, roomToPack: ctx.roomToPack, dryRun: ctx.dryRun, stopped: () => !!ctx.stop?.(),
    unused: async () => {
      if (!(await ctx.unused())) return false
      const open = await ctx.openPaths().catch(() => null)
      return open !== null && !(await realAll(open)).some((o) => within(o, realDir))
    },
  })
  const repo = path.relative(dir, repoDir)
  if (res.parked) (done.parked ??= []).push({ repo, files: res.files, bytes: res.bytes })
  else (done.whole ??= []).push({ repo, why: res.why ?? '' })
  return { later: res.later === true }
}

/** The repos under `dir` that no other repo found there holds (a clone kept inside a clone goes with it). */
const topRepos = (repos: FoundRepo[], dir: string): FoundRepo[] =>
  repos.filter((r) => r.dir !== dir && !repos.some((o) => o !== r && within(r.dir, o.dir) && o.dir !== r.dir))

/**
 * Remove one repo of a task directory when it holds nothing unique (inspectTaskDir), no ignored
 * file but build output and OS litter, and no other repo under the root borrows its objects.
 * `unused` is asked right before the removal: false stops the caller's pass ('stop').
 */
async function removeCleanRepo(repoDir: string, ctx: {
  git: GitRunner; root: string; volatile?: string[]; borrowed: Set<string>; dryRun?: boolean; stop?: SweepStop; cleanupGit?: GitRunner
  unused: () => boolean | Promise<boolean>
  /** Which ignored files a removable repo may hold (default isDisposableIgnored). */
  disposable?: (rel: string) => boolean
}): Promise<'removed' | 'kept' | 'stop'> {
  const { git } = ctx
  const { reasons, worktreeOwners, stopped } = await inspectTaskDir(repoDir, git, { root: ctx.root, volatile: ctx.volatile, stop: ctx.stop })
  if (stopped) return 'stop'
  if (reasons.length > 0) return 'kept'
  // Stricter than the whole-directory rule, which runs days later: an ignored file that is not build output keeps the repo.
  try {
    const ignored = (await git(repoDir, ['status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=normal'])).split('\0')
      .filter((e) => e.startsWith('!! ')).map((e) => e.slice(3).replace(/\/$/, ''))
    if (ignored.some((rel) => !(ctx.disposable ?? isDisposableIgnored)(rel))) return 'kept'
  } catch { return 'kept' }
  // Only what lies inside the folder goes with it: a linked worktree's objects are its main repo's,
  // which stays, so a clone borrowing them does not keep the worktree. 2026-12-22: one clone
  // borrowing a task's main checkout kept all 11 of that checkout's clean, landed worktrees.
  const repoReal = await real(repoDir)
  if ([...ctx.borrowed].some((b) => within(b, repoReal))) return 'kept'
  if (!(await ctx.unused())) return 'stop'
  try {
    if (!ctx.dryRun) await removeTree(repoDir)
    for (const owner of worktreeOwners) await cleanupGitOf(ctx)(path.dirname(owner), ['--git-dir', owner, 'worktree', 'prune']).catch(() => {})
    return 'removed'
  } catch { return 'kept' /* left for the whole-directory removal */ }
}

/**
 * Prune the named task directories. Never the directory itself, never a repo
 * the removal rule keeps, never a repo another repo under the root borrows
 * objects from, never tracked files. The directory's mtime is put back, so
 * pruning does not count as a use, and the marker records `prunedAt`.
 */
export async function pruneTaskDirs(root: string, items: unknown[], opts: PruneOptions = {}): Promise<PruneResult> {
  const res: PruneResult = { pruned: [], kept: [], missing: [] }
  const realRoot = path.resolve(root)
  if (realRoot.split(path.sep).filter(Boolean).length < 2) return res
  const git = opts.git ?? defaultGitRunner
  let borrowed: Set<string> | null | undefined
  const list = items.slice(0, 200)
  for (let i = 0; i < list.length; i++) {
    const why = opts.stop?.()
    if (why) { stopAt(res, list, i, why); break }
    const item = list[i] as RemoveItem
    const id = typeof item === 'string' ? item : item && typeof item === 'object' ? item.taskId : undefined
    if (!isTaskDirId(id)) continue
    const usedBefore = typeof item === 'object' && typeof item.usedBefore === 'number' ? item.usedBefore : undefined
    const dir = taskDirPath(realRoot, id)!
    const marker = await readMarkerAsync(dir)
    if (!marker) { res.missing.push(id); continue }
    if (marker.taskId !== id) { res.kept.push({ taskId: id, reasons: ['marker names another task'] }); continue }
    // A directory in use is pruned too (`live`, every round since 2026-12-22), guarded by the open-file check below.
    const live = opts.buildsOnly === true && opts.openPaths !== undefined
    const inUse = (await opts.busy?.(dir, id)) === true
    let stoppedHere: SweepStopWhy | null = null
    const unused = async (): Promise<boolean> => {
      // A checkpoint before each repo and build folder: what is left waits for the next round.
      if (!stoppedHere) stoppedHere = opts.stop?.() ?? null
      if (stoppedHere) return false
      if (live) return true
      if (await opts.busy?.(dir, id)) return false
      if (usedBefore === undefined) return true
      const now = await readMarkerAsync(dir)
      // Fail-safe: a marker that no longer reads is not proof the directory went unused.
      if (!now) return false
      const last = Date.parse(now.lastUsedAt ?? '')
      return !Number.isFinite(last) || last <= usedBefore
    }
    if (!(await unused())) {
      if (stoppedHere) { stopAt(res, list, i, stoppedHere); break }
      res.kept.push({ taskId: id, reasons: ['a live session works in it'] }); continue
    }
    if (!opts.buildsOnly && borrowed === undefined) borrowed = borrowedIn(await askLenders(opts.lenders ?? walkLenders(realRoot, opts.stop), res, opts.stop))
    if (!opts.buildsOnly && !borrowed) {
      const why = opts.stop?.()
      if (why) { stopAt(res, list, i, why); break }
      res.kept.push({ taskId: id, reasons: ['could not check which repos borrow objects'] }); continue
    }
    let before: fs.Stats | null = null
    try { before = await fsp.stat(dir) } catch { /* gone */ }
    const done: PrunedDir = { taskId: id, repos: [], builds: [] }
    const repos: FoundRepo[] = []
    const walk: { dirs: number; stop?: SweepStop; stopped?: SweepStopWhy } = { dirs: MAX_DIRS, stop: opts.stop }
    if (!opts.buildsOnly) await findRepos(dir, 0, repos, walk)
    if (walk.stopped && !stoppedHere) stoppedHere = walk.stopped
    const keepPaths = await keepPathsOf(item)
    const stays: string[] = []
    let parkLater = false
    for (const repo of topRepos(repos, dir)) {
      const gone = await removeCleanRepo(repo.dir, { git, root: realRoot, volatile: opts.volatile, borrowed: borrowed!, dryRun: opts.dryRun, unused, stop: opts.stop, cleanupGit: opts.cleanupGit })
      if (gone === 'stop' && !stoppedHere) stoppedHere = opts.stop?.() ?? null
      if (gone === 'stop') break
      if (gone === 'removed') done.repos.push(path.relative(dir, repo.dir))
      else if (opts.park && repo.kind === 'work' && keepPaths) stays.push(repo.dir)
    }
    const pass = await pruneBuildsUnder(dir, {
      git, idleBefore: live && inUse && opts.liveIdleBefore !== undefined ? Math.min(opts.idleBefore ?? Date.now(), opts.liveIdleBefore) : opts.idleBefore,
      live, inUse, openPaths: opts.openPaths, dryRun: opts.dryRun, unused, stop: opts.stop,
      skipUnder: done.repos.map((r) => path.join(dir, r)),
    })
    done.builds.push(...pass.removed)
    const deferred = pass.deferred
    // After the build output: what a build folder is told by goes with a parked checkout's files.
    for (const repoDir of stays) {
      if (stoppedHere) break
      const { park } = opts
      const realRepo = await real(repoDir)
      const idle = async () => await unused() && (await repoTouchedAt(repoDir, git)) < park!.idleBefore
      if (keepPaths!.some((p) => within(p, realRepo))) continue
      if (!(await idle())) { parkLater = true; continue }
      if ((await parkInto(done, dir, repoDir, { git, cleanupGit: opts.cleanupGit, noteWrite: opts.noteWrite, roomToPack: opts.roomToPack, dryRun: opts.dryRun, stop: opts.stop, openPaths: park!.openPaths, unused: idle })).later) parkLater = true
    }
    // Stopped inside it: what went is reported, nothing is stamped, and the rest is asked again.
    if (stoppedHere) {
      if (before && !opts.dryRun) await fsp.utimes(dir, before.atime, before.mtime).catch(() => {})
      res.pruned.push(done); stopAt(res, list, i, stoppedHere); break
    }
    if (!opts.dryRun) {
      const at = (opts.now ?? new Date()).toISOString()
      // buildsCheckedAt every time, deferred too: the leader asks the least recently looked at first.
      // The time read before anything went is put back: a prune is not a use.
      await stampLooked([{ dir, before }], opts.buildsOnly ? (deferred ? { buildsCheckedAt: at } : { buildsPrunedAt: at, buildsCheckedAt: at }) : { prunedAt: at, ...(opts.park && keepPaths && !parkLater ? { parkedAt: at } : {}) })
    }
    res.pruned.push(done)
  }
  return res
}

/**
 * The build output alone of directories whose task may still be open
 * (task-dir-prune-builds-v1): every repo, file and evidence stays, and so does
 * a build folder that changed after `idleBefore`. 2026-11-08: open tasks (leads,
 * long reviews, tasks waiting for days) held 70 of 74 GB of task directories,
 * and only a finished task was ever pruned, so the Mac filled to 99%.
 */
export function pruneTaskBuilds(root: string, items: unknown[], opts: Omit<PruneOptions, 'buildsOnly'> = {}): Promise<PruneResult> {
  return pruneTaskDirs(root, items, { ...opts, buildsOnly: true })
}

export interface RepoPruneOptions {
  git?: GitRunner
  volatile?: string[]
  dryRun?: boolean
  /** A repo touched at or after this time (ms) stays: its work tree, its git dir's HEAD, index and reflog. */
  idleBefore: number
  /** Park an idle repo that stays (task-dir-park.ts), and the task's latest one once untouched since this time (ms). Absent: none is parked. */
  parkLatestBefore?: number
  /** Every path a process has open (cwd, open or mapped file); null = could not tell, so nothing goes. Read before each removal. */
  openPaths: () => Promise<string[] | null>
  now?: Date
  /** Read between directories and repos: a stop leaves the rest for the next round. */
  stop?: SweepStop
  /** What the repos under the root borrow, read once (default walkLenders). */
  lenders?: () => Promise<BorrowAnswer | null>
  /** For `worktree prune` after a removal: a git the stop does not end. */
  cleanupGit?: GitRunner
  /** The server's disk-write ledger. */
  noteWrite?: (file: string, bytes: number) => void
  roomToPack?: RoomToPack
}

/** A task id, or the id with the folders its recorded sessions work in (each keeps the clone holding it). */
export type RepoPruneItem = string | { taskId: string; keepPaths?: unknown[] }

/** The newest time anything near the top of a repo changed: its own entries, and its git dir's (HEAD, index, logs, refs). */
async function repoTouchedAt(repoDir: string, git: GitRunner): Promise<number> {
  let newest = await newestMtime(repoDir)
  try {
    const gitDir = await real(path.resolve(repoDir, (await git(repoDir, ['rev-parse', '--git-dir'])).trim()))
    newest = Math.max(newest, await newestMtime(gitDir), await newestMtime(path.join(gitDir, 'logs')))
  } catch { return Number.POSITIVE_INFINITY }
  return newest
}

/**
 * The idle clones of a task that is still open (task-dir-prune-repos-v1). Every experiment or fix
 * opened a fresh checkout and none was ever removed while the task stayed open (2026-12-12: 70
 * checkouts, about 18 GB, in the Mac's task directories; one task held 11). A repo goes only when
 * it holds nothing unique (the removal rule: no uncommitted or untracked file, no stash, no commit
 * missing from its remotes, by the same checks a finished task's prune makes), nothing touched it
 * since `idleBefore`, no process has a file or working directory inside it (`openPaths`, which
 * holds every live session's and host command's folder too), it does not hold a folder the task's
 * sessions work in (`keepPaths`), and it is not the task's most recently touched repo, which stays
 * for the task to come back to. Files that are not a repo stay.
 *
 * A live session of the task does not shield the whole directory: a lead or long task keeps its
 * session up for days, working in the directory itself and making a checkout per change in it, and
 * 2026-12-22 two such tasks on the Mac held 4.5 and 2.2 GB of landed, clean checkouts, skipped as
 * "a live session works in it" in 29 of 30 rounds. For the same reason a session folder that holds
 * clones (the task directory itself) shields none of them: only the clone a folder is inside stays.
 */
export async function pruneOpenTaskRepos(root: string, items: unknown[], opts: RepoPruneOptions): Promise<PruneResult> {
  const res: PruneResult = { pruned: [], kept: [], missing: [] }
  const realRoot = path.resolve(root)
  if (realRoot.split(path.sep).filter(Boolean).length < 2) return res
  const git = opts.git ?? defaultGitRunner
  let borrowed: Set<string> | null | undefined
  const looked: Array<{ dir: string; before: fs.Stats | null }> = []
  const list = items.slice(0, 200)
  for (let i = 0; i < list.length; i++) {
    const why = opts.stop?.()
    if (why) { stopAt(res, list, i, why); break }
    const item = list[i] as RepoPruneItem
    const id = typeof item === 'string' ? item : item && typeof item === 'object' ? item.taskId : undefined
    if (!isTaskDirId(id)) continue
    const dir = taskDirPath(realRoot, id)!
    const marker = await readMarkerAsync(dir)
    if (!marker) { res.missing.push(id); continue }
    if (marker.taskId !== id) { res.kept.push({ taskId: id, reasons: ['marker names another task'] }); continue }
    // Where the task's sessions work (their recorded folders): the clone holding one is the task's own tree, idle or not.
    const keepPaths = await keepPathsOf(item) ?? []
    let before: fs.Stats | null = null
    try { before = await fsp.stat(dir) } catch { /* gone */ }
    const repos: FoundRepo[] = []
    const walk: { dirs: number; stop?: SweepStop; stopped?: SweepStopWhy } = { dirs: MAX_DIRS, stop: opts.stop }
    await findRepos(dir, 0, repos, walk)
    if (walk.stopped) { if (before && !opts.dryRun) await fsp.utimes(dir, before.atime, before.mtime).catch(() => {}); stopAt(res, list, i, walk.stopped); break }
    const touched: Array<{ dir: string; kind: FoundRepo['kind']; real: string; at: number }> = []
    for (const r of topRepos(repos, dir)) touched.push({ dir: r.dir, kind: r.kind, real: await real(r.dir), at: await repoTouchedAt(r.dir, git) })
    // The task's latest checkout stays whatever its age: an open task comes back to it. A repo
    // whose time cannot be read is never "the latest" (it would shield nothing) and never goes.
    const known = touched.filter((r) => Number.isFinite(r.at)).sort((a, b) => b.at - a.at)
    const idle = known.slice(1).filter((r) => r.at < opts.idleBefore && !keepPaths.some((k) => within(k, r.real)))
    const done: PrunedDir = { taskId: id, repos: [], builds: [] }
    let stoppedHere: SweepStopWhy | null = null
    if (idle.length > 0) {
      if (borrowed === undefined) borrowed = borrowedIn(await askLenders(opts.lenders ?? walkLenders(realRoot, opts.stop), res, opts.stop))
      if (!borrowed) {
        const stopWhy = opts.stop?.()
        if (stopWhy) { stopAt(res, list, i, stopWhy); break }
        res.kept.push({ taskId: id, reasons: ['could not check which repos borrow objects'] }); continue
      }
      // Open files that cannot be read now will not read for the next clone either: the rest waits.
      let openUnknown = false
      for (const r of idle) {
        stoppedHere = opts.stop?.() ?? null
        if (stoppedHere) break
        // Read right before the removal: a session, a command, a write or a file opened while the checks ran wins.
        // A live session's Bash folder lives in its own shell between commands, so a clone it cd'ed into and
        // left idle past idleBefore may go: it holds nothing unique, and is cloned again in a minute.
        const unused = async (): Promise<boolean> => {
          if ((await repoTouchedAt(r.dir, git)) >= opts.idleBefore) return false
          try { if (await hasLocalChanges(r.dir, git)) return false } catch { return false }
          const open = await opts.openPaths().catch(() => null)
          if (open === null) { openUnknown = true; return false }
          const paths = await realAll(open)
          return !paths.some((o) => within(o, r.real))
        }
        const gone = await removeCleanRepo(r.dir, {
          git, root: realRoot, volatile: opts.volatile, borrowed, dryRun: opts.dryRun, unused, stop: opts.stop, cleanupGit: opts.cleanupGit,
          // An open task's test reports and dist may be its proof (a recording under test-results): only rebuildable folders count.
          disposable: isRebuildableIgnored,
        })
        if (gone === 'removed') done.repos.push(path.relative(dir, r.dir))
        else if (gone === 'stop') {
          stoppedHere = opts.stop?.() ?? null
          if (stoppedHere || openUnknown) break
        }
      }
    }
    // What stays, for its own work or as the latest, keeps that work and gives its files back.
    const parkLatestBefore = opts.parkLatestBefore
    if (parkLatestBefore !== undefined) for (const [n, r] of known.entries()) {
      stoppedHere ??= opts.stop?.() ?? null
      if (stoppedHere) break
      const since = n === 0 ? Math.min(parkLatestBefore, opts.idleBefore) : opts.idleBefore
      if (r.at >= since || r.kind !== 'work' || done.repos.includes(path.relative(dir, r.dir)) || keepPaths.some((k) => within(k, r.real))) continue
      await parkInto(done, dir, r.dir, { git, cleanupGit: opts.cleanupGit, noteWrite: opts.noteWrite, roomToPack: opts.roomToPack, dryRun: opts.dryRun, stop: opts.stop, openPaths: opts.openPaths, unused: async () => !opts.stop?.() && (await repoTouchedAt(r.dir, git)) < since })
    }
    // Stopped inside it: what went is reported, it is not stamped, and the rest is asked again.
    if (stoppedHere) {
      if (before && !opts.dryRun) await fsp.utimes(dir, before.atime, before.mtime).catch(() => {})
      res.pruned.push(done); stopAt(res, list, i, stoppedHere); break
    }
    if (!opts.dryRun) looked.push({ dir, before })
    res.pruned.push(done)
  }
  // Each marker says when its clones were looked at, then the directory's time goes back: a prune is
  // not a use, so the other rules do not read it as new.
  await stampLooked(looked, { reposPrunedAt: (opts.now ?? new Date()).toISOString() })
  return res
}
