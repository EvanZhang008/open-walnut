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
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type { ChildProcessUse } from './daemon-child-spawn.js'
import { TASK_DIR_MARKER, isTaskDirId, taskDirPath } from '../lib/task-dir.js'

export { taskDirRoot, taskDirPath, isTaskDirId, TASK_DIR_MARKER } from '../lib/task-dir.js'
export { taskDirSizes, type TaskDirSize } from './task-dir-sizes.js'
// Tool caches pruned while the disk is low (host-cache-prune.ts), and the session history
// archive (transcript-archive.ts): the source twin loads both through this sidecar too.
export { bunInstallCacheDirs, bunInstallInPs, bunTranspilerCacheDirs, pruneCacheEntries, pruneHostCaches, type CachePruneResult } from './host-cache-prune.js'
export { archiveTranscripts, liveTranscriptIdsFromPs, restoreSessionAnywhere, restoreForStart, resumeSourceId, setArchiveInfo, setArchiveLog, setRemoteFetcher, RemoteHistoryError, restoreForRead, plainFindResults, findNameMatch, type ArchiveReport } from './transcript-archive.js'
// The page silencer's preload rides this sidecar to the source twin (pw-silence-core.ts).
export { ensurePwSilencePreloadAsync, pwSilenceDir, pwSilenceSessionEnv } from './pw-silence-core.js'

/** `home` is the data home of the Walnut that first made it: a host two Walnuts share keeps each one's dirs apart. */
interface Marker { taskId: string; home?: string; createdAt?: string; lastUsedAt?: string; prunedAt?: string; buildsPrunedAt?: string; reposPrunedAt?: string }

function readMarker(dir: string): Marker | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, TASK_DIR_MARKER), 'utf8')) as Marker
    return m && typeof m.taskId === 'string' ? m : null
  } catch { return null }
}

/**
 * The marker written whole: a temp file renamed over it, so a reader on the thread pool
 * (readMarkerAsync) never sees it empty between the open's truncate and the write.
 */
function writeMarker(dir: string, marker: Marker): void {
  const file = path.join(dir, TASK_DIR_MARKER)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(marker) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch { /* never made */ }
    throw err
  }
}

/**
 * A sweep's stamp on the marker (prunedAt, buildsPrunedAt): read and written in ONE turn of the
 * loop, so a session start's ensureTaskDir (also sync, on this thread) can never land between the
 * read and the write and have its lastUsedAt overwritten. Two small calls once per directory,
 * never a loop of them (the sync-fs ratchet allows exactly this one).
 */
function stampMarker(dir: string, stamp: Partial<Marker>): void {
  const m = readMarker(dir)
  if (m && Object.keys(stamp).length > 0) writeMarker(dir, { ...m, ...stamp })
}

/** The same stamp on many markers, each read and written in one turn (stampMarker); a failed one is left for the next round. */
function stampMarkers(dirs: string[], stamp: Partial<Marker>): void {
  for (const d of dirs) try { stampMarker(d, stamp) } catch { /* the next round looks again */ }
}

/**
 * The marker without holding the event loop: every reader on a sweep or a list (one per task
 * directory, 363 on the Mac on 2026-12-01) uses this one. With the daemon running on the
 * server's own thread (in_process_daemon), a sync read per directory under memory pressure
 * held the loop 0.5 to 1.6 s at a time (`event-loop stall flight record`, readFileSync under
 * listTaskDirs). Guard: tests/core/sync-fs-in-async-loop-ratchet.test.ts.
 */
async function readMarkerAsync(dir: string): Promise<Marker | null> {
  try {
    const m = JSON.parse(await fsp.readFile(path.join(dir, TASK_DIR_MARKER), 'utf8')) as Marker
    return m && typeof m.taskId === 'string' ? m : null
  } catch { return null }
}

/**
 * Make (or reuse) the task's directory and stamp its marker. Sync on purpose:
 * it runs once per spawn, two mkdirs and one small write. Null for an id that
 * cannot be a path or when the disk refuses (the session then starts without
 * one, exactly like on an older daemon).
 */
export function ensureTaskDir(root: string, taskId: unknown, home?: unknown, now: Date = new Date()): string | null {
  if (!isTaskDirId(taskId)) return null
  const dir = taskDirPath(root, taskId)!
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const prev = readMarker(dir)
    // First writer wins: a later spawner (an ephemeral server reaching a shared
    // host) never takes over who the directory belongs to.
    const owner = prev?.home ?? (typeof home === 'string' && home && home.length <= 1024 ? home : undefined)
    const marker: Marker = { taskId, ...(owner ? { home: owner } : {}), createdAt: prev?.createdAt ?? now.toISOString(), lastUsedAt: now.toISOString() }
    writeMarker(dir, marker)
    return dir
  } catch {
    return null
  }
}

export interface TaskDirEntry { taskId: string; path: string; home?: string; createdAt?: string; lastUsedAt?: string; prunedAt?: string; buildsPrunedAt?: string; reposPrunedAt?: string; mtimeMs: number }

export async function listTaskDirs(root: string): Promise<TaskDirEntry[]> {
  let names: string[]
  try { names = await fsp.readdir(root) } catch { return [] }
  const out: TaskDirEntry[] = []
  for (const name of names) {
    if (!isTaskDirId(name)) continue
    const dir = path.join(root, name)
    const marker = await readMarkerAsync(dir)
    if (!marker || marker.taskId !== name) continue
    let mtimeMs = 0
    try { mtimeMs = (await fsp.stat(dir)).mtimeMs } catch { continue }
    out.push({ taskId: name, path: dir, home: marker.home, createdAt: marker.createdAt, lastUsedAt: marker.lastUsedAt, prunedAt: marker.prunedAt, buildsPrunedAt: marker.buildsPrunedAt, reposPrunedAt: marker.reposPrunedAt, mtimeMs })
  }
  return out
}

/** `input`, when given, is written to git's stdin (`git patch-id`). */
export type GitRunner = (cwd: string, args: string[], input?: string) => Promise<string>

const GIT_TIMEOUT_MS = 20_000
const MAX_REPOS = 40
const MAX_DEPTH = 6
// 2026-11-08: one test data home or one Xcode build tree held more than the old
// 20,000, so the check gave up and a finished task's directory was never pruned.
const MAX_DIRS = 100_000
// Only names that can never hold a repo the session made; ignored dirs
// (`build/`, `vendor/`, `.claude/worktrees/`) are walked like any other.
const SKIP_DIRS = new Set(['node_modules', '.git'])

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
const DERIVED_PARTS = new Set(['Build', 'ModuleCache.noindex', 'Index.noindex', 'CompilationCache.noindex', 'SDKStatCaches.noindex'])

/**
 * git with a clean env: an inherited GIT_DIR outranks cwd (src/lib/git-env.ts), and no optional lock. `use`: the daemon
 * runtime's execFile and the env it is cleaned from; default node's and process.env.
 */
export const gitRunnerWith = (use: ChildProcessUse<'execFile'> = {}): GitRunner => (cwd, args, input) => new Promise((resolve, reject) => {
  const env = { ...(use.env ?? process.env) }
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k]
  // A check never writes the repo it reads: `git status` refreshes the index otherwise, which reads
  // as a use and kept every idle clone young (pruneOpenTaskRepos judges a repo by its index time).
  env.GIT_OPTIONAL_LOCKS = '0'
  const child = (use.execFile ?? execFile)('git', args, { cwd, env, timeout: GIT_TIMEOUT_MS, maxBuffer: 16 << 20 }, (err, stdout) => {
    if (err) reject(err); else resolve(String(stdout))
  })
  if (input !== undefined) {
    child.stdin?.on('error', () => { /* git ended early: its exit code says why */ })
    child.stdin?.end(input)
  }
})
export const defaultGitRunner: GitRunner = gitRunnerWith()

/** Temp dirs: a remote there is gone after the next boot (WALNUT_TASK_DIR_VOLATILE replaces the list, colon-separated; tests). */
export function volatileRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.WALNUT_TASK_DIR_VOLATILE !== undefined) return env.WALNUT_TASK_DIR_VOLATILE.split(':').filter((p) => path.isAbsolute(p))
  return ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', os.tmpdir()]
}

const within = (p: string, root: string) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
/** The real path when it exists (macOS /var is /private/var; git reports real paths). Off the loop: the sweeps call it per repo and per build folder. */
const real = async (p: string): Promise<string> => { try { return await fsp.realpath(p) } catch { return path.resolve(p) } }
/** Many real paths, LSTAT_BATCH at a time: an lsof list can hold tens of thousands, and the thread pool serves everyone else's fs too. */
async function realAll(paths: string[]): Promise<string[]> {
  const out: string[] = []
  for (let i = 0; i < paths.length; i += LSTAT_BATCH) out.push(...await Promise.all(paths.slice(i, i + LSTAT_BATCH).map((p) => real(p))))
  return out
}
/** fs.existsSync off the loop (follows links the same way). */
const exists = (p: string): Promise<boolean> => fsp.access(p).then(() => true, () => false)

interface FoundRepo { dir: string; kind: 'work' | 'linked' | 'bare' }

/**
 * Every repo under the directory: work trees (`.git` dir), linked trees (`.git`
 * file: a worktree or a submodule) and bare repos. It descends into repos too,
 * so a submodule, a worktree or a clone kept inside a clone is checked on its
 * own. False when the walk hit a limit and saw only part of the tree.
 */
async function findRepos(dir: string, depth: number, out: FoundRepo[], budget: { dirs: number }): Promise<boolean> {
  if (out.length > MAX_REPOS || --budget.dirs < 0) return false
  let entries: fs.Dirent[]
  try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return false }
  const dotGit = entries.find((e) => e.name === '.git')
  if (dotGit) out.push({ dir, kind: dotGit.isFile() ? 'linked' : 'work' })
  else if (['HEAD', 'objects', 'refs'].every((n) => entries.some((e) => e.name === n))) { out.push({ dir, kind: 'bare' }); return true }
  const subdirs = entries.filter((e) => e.isDirectory() && !e.isSymbolicLink() && !SKIP_DIRS.has(e.name))
  if (subdirs.length === 0) return true
  // Past the depth limit, a repo's own tree is covered by its status; anything else is unseen.
  if (depth >= MAX_DEPTH) return !!dotGit
  let complete = true
  for (const e of subdirs) complete = (await findRepos(path.join(dir, e.name), depth + 1, out, budget)) && complete
  return complete
}

export interface TaskDirInspection {
  /** Why the directory must stay; empty when nothing in it is unique. */
  reasons: string[]
  /** git dirs OUTSIDE the directory that list a worktree inside it (pruned after a removal). */
  worktreeOwners: string[]
}

const isNoHead = (msg: string) => /unknown revision|ambiguous argument 'HEAD'|does not have any commits|bad revision 'HEAD'/i.test(msg)

/**
 * Uncommitted changes or untracked files. An untracked SYMLINK does not count:
 * it holds nothing of its own (a clone's `node_modules -> <the main checkout's>`
 * would otherwise keep every such clone forever).
 */
async function hasLocalChanges(repo: string, git: GitRunner): Promise<boolean> {
  const out = await git(repo, ['status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=none'])
  for (const entry of out.split('\0')) {
    if (!entry) continue
    if (!entry.startsWith('?? ')) return true
    const rel = entry.slice(3).replace(/\/$/, '')
    try { if (!(await fsp.lstat(path.join(repo, rel))).isSymbolicLink()) return true } catch { return true }
  }
  return false
}

/** Remotes whose copy will still be there tomorrow: `--remotes=<name>` args, and the paths of the local ones. */
async function trustedRemotes(repo: string, root: string, volatile: string[], git: GitRunner): Promise<{ args: string[]; locals: Array<{ name: string; path: string }> }> {
  const names = (await git(repo, ['remote'])).split('\n').map((s) => s.trim()).filter(Boolean)
  const args: string[] = []
  const locals: Array<{ name: string; path: string }> = []
  for (const name of names) {
    const url = (await git(repo, ['remote', 'get-url', name]).catch(() => '')).trim()
    if (!url) continue
    const local = url.startsWith('file://') ? url.slice(7) : (url.startsWith('/') || url.startsWith('.') || url.startsWith('~')) ? url : null
    if (local !== null) {
      const abs = path.resolve(repo, local.replace(/^~(?=\/|$)/, () => os.homedir()))
      if (!(await exists(abs))) continue
      const r = await real(abs)
      let underVolatile = false
      for (const v of volatile) if (within(r, await real(v)) || within(abs, v)) { underVolatile = true; break }
      if (within(r, root) || underVolatile) continue
      locals.push({ name, path: r })
    }
    args.push(`--remotes=${name}`)
  }
  return { args, locals }
}

/** Commits reachable from the branches (and HEAD) that no trusted remote has; retried without HEAD when it has none (an orphan branch). */
async function unpushed(repo: string, trusted: string[], git: GitRunner, withHead = true): Promise<boolean> {
  const args = ['log', '--branches', ...(withHead ? ['HEAD'] : []), ...(trusted.length ? ['--not', ...trusted] : []), '-n', '1', '--format=%h']
  try {
    return (await git(repo, args)).trim() !== ''
  } catch (err) {
    if (withHead && isNoHead((err as Error).message || '')) return unpushed(repo, trusted, git, false)
    throw err
  }
}

/** Commits of one tip checked against the landing branch at most; past it the clone simply stays. */
const MAX_LANDED_CHECK = 50
/** Commits on the landing branch since the fork that touch the same files, tried per clone commit. */
const MAX_CANDIDATES = 200

const SHA = /^[0-9a-f]{40,64}$/
const lines = (out: string) => out.split('\n').map((x) => x.trim()).filter(Boolean)

/** The commit's change as one exact patch id: whitespace kept (`--verbatim`), binary content in it, no rename guessing. */
async function exactPatchId(repo: string, commit: string, git: GitRunner): Promise<string> {
  const patch = await git(repo, ['-c', 'core.quotePath=false', 'diff-tree', '-p', '--binary', '--full-index', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--root', commit])
  const id = (await git(repo, ['patch-id', '--verbatim'], patch)).trim().split(/\s+/)[0] ?? ''
  if (!SHA.test(id)) throw new Error(`no patch id for ${commit}`)
  return id
}

/**
 * The branch commits here would have been landed on, in each trusted LOCAL remote: the branch
 * the remote's own HEAD names, and only when that remote is a repository's main working tree
 * (or a bare repo). Never a branch a local branch merely tracks (it can track a backup branch),
 * the remote's other branches (backups, unmerged work, a rebase's copies), a detached HEAD there,
 * nor a linked worktree's HEAD (a twin on its own task branch that is released when it is done).
 */
async function landingHeads(repo: string, locals: Array<{ name: string; path: string }>, git: GitRunner): Promise<string[]> {
  const heads: string[] = []
  for (const { path: remote } of locals) {
    const gitDir = await real(path.resolve(remote, (await git(remote, ['rev-parse', '--git-dir'])).trim()))
    const common = await real(path.resolve(remote, (await git(remote, ['rev-parse', '--git-common-dir'])).trim()))
    if (gitDir !== common) continue
    const sym = (await git(remote, ['symbolic-ref', '-q', 'HEAD']).catch(() => '')).trim()
    if (!sym.startsWith('refs/heads/')) continue
    const h = (await git(remote, ['rev-parse', '--verify', '-q', `${sym}^{commit}`]).catch(() => '')).trim()
    if (!SHA.test(h) || heads.includes(h)) continue
    // Only a head whose commits this repo can read (a --shared clone sees the remote's objects).
    if (await git(repo, ['cat-file', '-e', `${h}^{commit}`]).then(() => true, () => false)) heads.push(h)
  }
  return heads
}

/** Whether every commit `tip` has beyond `not` holds an exactly equal change on `head`'s side since they forked. */
async function landedOn(repo: string, tip: string, head: string, not: string[], git: GitRunner, ids: Map<string, string>): Promise<boolean> {
  const ours = lines(await git(repo, ['rev-list', '--no-merges', `--max-count=${MAX_LANDED_CHECK + 1}`, tip, '--not', head, ...not.slice(1)]))
  if (ours.length === 0) return true
  if (ours.length > MAX_LANDED_CHECK) return false
  const base = (await git(repo, ['merge-base', head, tip]).catch(() => '')).trim()
  if (!SHA.test(base)) return false
  for (const c of ours) {
    const files = (await git(repo, ['diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', '--root', c])).split('\0').filter(Boolean)
    // A commit that changes nothing (only its message) matches any other empty one: it stays unique.
    if (files.length === 0) return false
    const idOf = async (x: string) => { let v = ids.get(x); if (!v) { v = await exactPatchId(repo, x, git); ids.set(x, v) } return v }
    const mine = await idOf(c)
    const candidates = lines(await git(repo, ['--literal-pathspecs', 'rev-list', '--no-merges', `--max-count=${MAX_CANDIDATES}`, head, `^${base}`, '--', ...files]))
    let found = false
    for (const m of candidates) if (await idOf(m) === mine) { found = true; break }
    if (!found) return false
  }
  return true
}

/**
 * Whether every commit only this repo has was landed on a trusted LOCAL remote under another hash.
 *
 * A land replays a task clone's commits onto the main checkout (new hashes), and the clone never
 * fetches again, so its remote-tracking refs stay where they were and every landed clone read
 * "commits not on any remote" forever (2026-11-17: 16 of 29 clones in the Mac's task dirs held
 * only landed commits). This reads the landing branch in the remote (read only, nothing is
 * fetched: see landingHeads) and needs, for every commit here, a commit there since the fork with
 * the same exact patch (whitespace and binary content included). Fail-safe: a merge commit of our
 * own (a conflict resolution no patch shows), an empty commit, a head this repo cannot read, more
 * than MAX_LANDED_CHECK commits, or any error leaves the work counted as unique.
 */
async function landedOnLocalRemote(repo: string, trusted: string[], locals: Array<{ name: string; path: string }>, git: GitRunner): Promise<boolean> {
  if (locals.length === 0) return false
  const not = trusted.length ? ['--not', ...trusted] : []
  try {
    if ((await git(repo, ['log', '--merges', '--branches', 'HEAD', ...not, '-n', '1', '--format=%h'])).trim()) return false
    const heads = await landingHeads(repo, locals, git)
    if (heads.length === 0) return false
    const tips = new Set(lines(await git(repo, ['for-each-ref', '--format=%(objectname)', 'refs/heads'])))
    const head = (await git(repo, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => '')).trim()
    if (head) tips.add(head)
    const ids = new Map<string, string>()
    for (const tip of tips) {
      // Nothing of this tip is unique: no landing branch is needed for it.
      if (!(await git(repo, ['log', tip, ...not, '-n', '1', '--format=%h'])).trim()) continue
      let landed = false
      for (const h of heads) if (await landedOn(repo, tip, h, not, git, ids)) { landed = true; break }
      if (!landed) return false
    }
    return true
  } catch {
    return false
  }
}

export async function inspectTaskDir(
  dir: string,
  git: GitRunner = defaultGitRunner,
  ctx: { root?: string; volatile?: string[] } = {},
): Promise<TaskDirInspection> {
  dir = await real(dir)
  const root = await real(ctx.root ?? path.dirname(dir))
  const volatile = ctx.volatile ?? volatileRoots()
  const repos: FoundRepo[] = []
  const complete = await findRepos(dir, 0, repos, { dirs: MAX_DIRS })
  if (repos.length > MAX_REPOS) return { reasons: [`more than ${MAX_REPOS} repos to check`], worktreeOwners: [] }
  const reasons: string[] = complete ? [] : ['too large or unreadable to check every folder']
  const owners = new Set<string>()
  for (const repo of repos) {
    const name = path.relative(dir, repo.dir) || '.'
    try {
      if (repo.kind === 'bare') {
        // Nothing says whether its commits exist anywhere else.
        if ((await git(repo.dir, ['for-each-ref', '--count=1', '--format=%(refname)'])).trim()) reasons.push(`${name}: a bare repo with commits`)
        continue
      }
      if (await hasLocalChanges(repo.dir, git)) reasons.push(`${name}: uncommitted or untracked files`)
      if ((await git(repo.dir, ['stash', 'list', '-n', '1'])).trim()) reasons.push(`${name}: a stash`)
      const common = await real(path.resolve(repo.dir, (await git(repo.dir, ['rev-parse', '--git-common-dir'])).trim()))
      if (repo.kind === 'linked' && !within(common, dir)) {
        // A worktree of a repo kept elsewhere: its branches live there and
        // outlast this directory; only a detached HEAD's own commits go with it.
        const own = await git(repo.dir, ['log', 'HEAD', '--not', '--branches', '--tags', '--remotes', '-n', '1', '--format=%h'])
          .catch((e) => { if (isNoHead((e as Error).message || '')) return ''; throw e })
        if (own.trim()) reasons.push(`${name}: commits only on its detached HEAD`)
        owners.add(common)
        continue
      }
      // A worktree of THIS repo outside the directory would lose its repo.
      if (repo.kind === 'work') {
        const listed = await git(repo.dir, ['worktree', 'list', '--porcelain'])
        const self = await real(repo.dir)
        const outside: string[] = []
        for (const l of listed.split('\n')) {
          if (!l.startsWith('worktree ')) continue
          const p = await real(l.slice(9))
          if (p !== self && !within(p, dir)) outside.push(p)
        }
        if (outside.length > 0) reasons.push(`${name}: a worktree of it lives outside (${outside[0]})`)
      }
      const trusted = await trustedRemotes(repo.dir, root, volatile, git)
      if (await unpushed(repo.dir, trusted.args, git) && !(await landedOnLocalRemote(repo.dir, trusted.args, trusted.locals, git))) {
        reasons.push(`${name}: commits not on any remote`)
      }
    } catch (err) {
      const msg = (err as Error).message || ''
      reasons.push(`${name}: could not check (${msg.split('\n')[0].slice(0, 120)})`)
    }
  }
  return { reasons, worktreeOwners: [...owners] }
}

/** Why this directory must stay, or [] when nothing in it is unique. */
export async function unmergedWork(dir: string, git: GitRunner = defaultGitRunner, ctx?: { root?: string; volatile?: string[] }): Promise<string[]> {
  return (await inspectTaskDir(dir, git, ctx)).reasons
}

export interface RemoveResult {
  removed: string[]
  kept: Array<{ taskId: string; reasons: string[] }>
  missing: string[]
}

/** A removal request: a task id, or the id with the time (ms) the server last saw the directory used. */
export type RemoveItem = string | { taskId: string; usedBefore?: number }

/** Everything but the marker first, then the marker and the directory. */
async function removeDir(dir: string): Promise<void> {
  for (const name of await fsp.readdir(dir)) {
    if (name !== TASK_DIR_MARKER) await fsp.rm(path.join(dir, name), { recursive: true, force: true })
  }
  await fsp.rm(dir, { recursive: true, force: true })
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
  opts: { busy?: (dir: string, taskId: string) => boolean | Promise<boolean>; git?: GitRunner; volatile?: string[] } = {},
): Promise<RemoveResult> {
  const res: RemoveResult = { removed: [], kept: [], missing: [] }
  const realRoot = path.resolve(root)
  if (realRoot.split(path.sep).filter(Boolean).length < 2) return res
  const git = opts.git ?? defaultGitRunner
  for (const raw of items.slice(0, 500)) {
    const item = raw as RemoveItem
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
    if (marker.taskId !== id) { res.kept.push({ taskId: id, reasons: ['marker names another task'] }); continue }
    if (await opts.busy?.(dir, id)) { res.kept.push({ taskId: id, reasons: ['a live session works in it'] }); continue }
    const { reasons, worktreeOwners } = await inspectTaskDir(dir, git, { root: realRoot, volatile: opts.volatile })
    if (reasons.length > 0) { res.kept.push({ taskId: id, reasons }); continue }
    // The check can take a while; a session that started meanwhile wins.
    if (!(await stillUnused()) || await opts.busy?.(dir, id)) { res.kept.push({ taskId: id, reasons: ['used again since the sweep looked'] }); continue }
    try {
      await removeDir(dir)
      res.removed.push(id)
      // The repo a removed worktree belonged to forgets it, so its branch can be checked out again.
      for (const owner of worktreeOwners) await git(path.dirname(owner), ['--git-dir', owner, 'worktree', 'prune']).catch(() => {})
    } catch (err) {
      res.kept.push({ taskId: id, reasons: [`remove failed: ${(err as Error).message}`] })
    }
  }
  return res
}

// ── Pruning a finished task's directory (task-dir-prune-v1) ──
// A day after its task completed, the bulk goes and the rest stays until the
// whole directory may go: each repo that holds nothing unique (the rule above,
// for that repo alone), and rebuildable build output git does not track. The
// evidence, notes and any repo with work of its own stay. 2026-10-31: task
// directories held 27 GB, most of it clean clones and node_modules of tasks
// already done, and the Mac fell under 25 GB free.

/** Rebuildable wherever it is, when git does not track it. */
/** src/binary/runtime-tree.ts RUNTIME_MARKER (a literal: this file is also the daemon's sidecar). */
const RUNTIME_TREE_MARKER = '.walnut-runtime'
const BUILD_DIRS = new Set(['node_modules', '.build', '.next', '.turbo'])
/** Rebuildable only when the repo holding it ignores it: outside one (or unignored) a `dist/` or a test report is usually kept as evidence. */
const IGNORED_BUILD_DIRS = new Set(['dist', 'playwright-report', 'test-results'])
/** Ignored files a clean clone may hold and still go whole: build output and OS litter. Any other ignored file (an .env, local notes) keeps it. */
const isDisposableIgnored = (rel: string): boolean =>
  rel.split('/').some((seg) => BUILD_DIRS.has(seg) || IGNORED_BUILD_DIRS.has(seg)) || /(^|\/)\.DS_Store$|\.tsbuildinfo$/.test(rel)

/** Stricter, for an open task's clone: only folders a build makes again and OS litter, never a report or a dist. */
const isRebuildableIgnored = (rel: string): boolean =>
  rel.split('/').some((seg) => BUILD_DIRS.has(seg)) || /(^|\/)\.DS_Store$|\.tsbuildinfo$/.test(rel)

export interface PruneResult {
  pruned: Array<{ taskId: string; repos: string[]; builds: string[] }>
  kept: Array<{ taskId: string; reasons: string[] }>
  missing: string[]
}

/** Every objects directory a repo under the root borrows from (`clone --shared`): removing one breaks the borrower. Null when the walk could not see everything. */
async function borrowedObjectDirs(root: string): Promise<Set<string> | null> {
  const out = new Set<string>()
  const budget = { dirs: 500_000 }
  const readAlternates = async (objects: string) => {
    let text = ''
    try { text = await fsp.readFile(path.join(objects, 'info', 'alternates'), 'utf8') } catch { return }
    for (const line of text.split('\n')) if (line.trim() && !line.startsWith('#')) out.add(await real(path.resolve(objects, line.trim())))
  }
  // No depth limit: a borrower nested anywhere must be seen (the budget bounds the cost).
  const walk = async (dir: string, depth: number): Promise<boolean> => {
    if (--budget.dirs < 0) return false
    let entries: fs.Dirent[]
    try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return false }
    // A git dir (a .git, a bare repo): read what it borrows, and skip its object store.
    const gitDir = entries.some((e) => e.name === 'objects' && e.isDirectory()) && entries.some((e) => e.name === 'HEAD')
    if (gitDir) await readAlternates(path.join(dir, 'objects'))
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink() || e.name === 'node_modules' || (gitDir && e.name === 'objects')) continue
      if (!(await walk(path.join(dir, e.name), depth + 1))) return false
    }
    return true
  }
  let names: string[]
  try { names = await fsp.readdir(root) } catch { return null }
  for (const name of names) if (isTaskDirId(name) && !(await walk(path.join(root, name), 0))) return null
  return out
}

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
    if (BUILD_DIRS.has(e.name) || IGNORED_BUILD_DIRS.has(e.name)) { out.push(p); continue }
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
/** lstats in flight at once in the build walk (libuv runs four at a time by default). */
const LSTAT_BATCH = 64

/**
 * The whole build folder, walked before it may go: whether a repo (a `.git`,
 * a bare repo) lives anywhere in it, the folder itself included (a clone kept
 * in DerivedData or node_modules may hold work of its own: never removed);
 * whether the walk saw everything (over budget or unreadable: asked again next
 * round); and the newest time of anything in it.
 */
async function scanBuild(root: string): Promise<{ repo: boolean; complete: boolean; newest: number }> {
  let dirs = BUILD_SCAN_DIRS
  let files = BUILD_SCAN_FILES
  let newest = 0
  let nextYieldAt = YIELD_EVERY_FILES
  const stack = [root]
  while (stack.length > 0) {
    if (--dirs < 0) return { repo: false, complete: false, newest }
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

/**
 * Every path under `under` some process on this host has open right now: a working
 * directory, an open file, a mapped binary (a running app's executable). From `lsof`, or
 * /proc where there is no lsof; null when neither answers, so nothing in use is pruned.
 */
export async function readOpenPaths(under: string, use: ChildProcessUse<'execFile'> = {}): Promise<string[] | null> {
  const prefix = await real(under)
  const keep = (p: string) => p === prefix || p.startsWith(prefix + path.sep) || p.startsWith(under + path.sep)
  let lsofMissing = false
  const fromLsof = await new Promise<string[] | null>((resolve) => {
    (use.execFile ?? execFile)('lsof', ['-n', '-P', '-w', '-F', 'n'], { timeout: 90_000, maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean; signal?: string | null }) | null
      if (e?.code === 'ENOENT') { lsofMissing = true; return resolve(null) }
      // Only a whole answer counts: exit 0, or 1 (lsof's "some file could not be listed", printed
      // in full otherwise). A timeout, a kill, a full buffer or any other error is no answer.
      if (e && !(e.code as unknown === 1 && !e.killed && !e.signal)) return resolve(null)
      if (!stdout) return resolve(null)
      resolve(stdout.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1)).filter(keep))
    })
  })
  if (fromLsof) return [...new Set(fromLsof)]
  if (!lsofMissing || !(await exists('/proc/self/fd'))) return null
  const out = new Set<string>()
  for (const pid of await fsp.readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue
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

/** The newest change time of a folder and its direct entries (a build folder that something is writing into reads new). */
async function newestMtime(dir: string): Promise<number> {
  let newest = 0
  try {
    newest = (await fsp.lstat(dir)).mtimeMs
    const names = (await fsp.readdir(dir)).slice(0, 5000)
    for (let i = 0; i < names.length; i += LSTAT_BATCH) {
      const times = await Promise.all(names.slice(i, i + LSTAT_BATCH).map((n) => fsp.lstat(path.join(dir, n)).then((st) => st.mtimeMs, () => 0)))
      for (const t of times) newest = Math.max(newest, t)
    }
  } catch { return Number.POSITIVE_INFINITY }
  return newest
}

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
  /**
   * With buildsOnly, while the host's disk is below its floor: a directory in use is pruned
   * too, but only build output untouched for LIVE_MIN_IDLE_MS whose project folder (the one
   * holding it) no process has open (a working directory, an open or mapped file). Read once
   * per directory right before its first removal; null = could not tell, so nothing goes.
   */
  openPaths?: () => Promise<string[] | null>
}

/**
 * The least a build folder of a task in use stays untouched before a low disk takes it. An app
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
interface BuildPruneCtx {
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
  /** Dry runs: folders a repo removal would have taken already. */
  skipUnder?: string[]
}

/**
 * The rebuildable build output under `dir` (node_modules, Xcode's rebuildable folders, ignored
 * dist and test reports): never a tracked file, a folder holding a repo, or one written lately.
 * `deferred`: something was left for a later pass, so the caller does not stamp it done.
 */
async function pruneBuildsUnder(dir: string, ctx: BuildPruneCtx): Promise<{ removed: string[]; deferred: boolean }> {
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
    // from there reads the build lazily and holds no file of it open between requests.
    return open.some((o) => within(o, project) || (within(project, o) && within(o, realDir)))
  }
  // The folder holding a build folder (a clone, a copied tree, a derived data folder) counts too:
  // tests writing their reports beside node_modules mean someone works there.
  // `fresh` also reads the time of everything inside the folder (the walk below): a build
  // something wrote into lately is someone's.
  const fresh = async (b: string, newest = 0): Promise<boolean> => idleBefore !== undefined
    && Math.max(newest, await newestMtime(b), await newestMtime(path.dirname(b))) >= idleBefore
  for (const b of builds) {
    if (!(await exists(b)) || !(await ctx.unused())) continue
    if (await fresh(b)) { deferred = true; continue }
    const holder = await repoHolding(b, dir)
    // Could not tell: try again next round.
    if (holder === 'unsure') { deferred = true; continue }
    if (holder) {
      const rel = path.relative(holder, b)
      try { if ((await ctx.git(holder, ['ls-files', '-z', '--', rel])).length > 0) continue } catch { deferred = true; continue }
      if (IGNORED_BUILD_DIRS.has(path.basename(b))) {
        // check-ignore exits 1 for "not ignored" (kept for good) and 128 on an error (asked again).
        try { await ctx.git(holder, ['check-ignore', '-q', '--', rel]) } catch (err) { if ((err as { code?: unknown }).code !== 1) deferred = true; continue }
      }
    } else if (!BUILD_DIRS.has(path.basename(b)) && !derived.has(b) && !(await isSourceTreeDist(b))) continue
    if (ctx.dryRun && (ctx.skipUnder ?? []).some((r) => within(b, r))) continue
    const scan = await scanBuild(b)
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
        await fsp.rm(b, { recursive: true, force: true })
        if (parent) try { await fsp.utimes(path.dirname(b), parent.atime, parent.mtime) } catch { /* left new: the next round waits */ }
      }
      removed.push(path.relative(dir, b))
    } catch { deferred = true }
  }
  return { removed, deferred }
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
  git: GitRunner; root: string; volatile?: string[]; borrowed: Set<string>; dryRun?: boolean
  unused: () => boolean | Promise<boolean>
  /** Which ignored files a removable repo may hold (default isDisposableIgnored). */
  disposable?: (rel: string) => boolean
}): Promise<'removed' | 'kept' | 'stop'> {
  const { git } = ctx
  const { reasons, worktreeOwners } = await inspectTaskDir(repoDir, git, { root: ctx.root, volatile: ctx.volatile })
  if (reasons.length > 0) return 'kept'
  // Stricter than the whole-directory rule, which runs days later: an ignored file that is not build output keeps the repo.
  try {
    const ignored = (await git(repoDir, ['status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=normal'])).split('\0')
      .filter((e) => e.startsWith('!! ')).map((e) => e.slice(3).replace(/\/$/, ''))
    if (ignored.some((rel) => !(ctx.disposable ?? isDisposableIgnored)(rel))) return 'kept'
  } catch { return 'kept' }
  let objects = ''
  try { objects = await real(path.resolve(repoDir, (await git(repoDir, ['rev-parse', '--git-path', 'objects'])).trim())) } catch { return 'kept' }
  const repoReal = await real(repoDir)
  if ([...ctx.borrowed].some((b) => within(b, repoReal) || b === objects)) return 'kept'
  if (!(await ctx.unused())) return 'stop'
  try {
    if (!ctx.dryRun) await fsp.rm(repoDir, { recursive: true, force: true })
    for (const owner of worktreeOwners) await git(path.dirname(owner), ['--git-dir', owner, 'worktree', 'prune']).catch(() => {})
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
  for (const raw of items.slice(0, 200)) {
    const item = raw as RemoveItem
    const id = typeof item === 'string' ? item : item && typeof item === 'object' ? item.taskId : undefined
    if (!isTaskDirId(id)) continue
    const usedBefore = typeof item === 'object' && typeof item.usedBefore === 'number' ? item.usedBefore : undefined
    const dir = taskDirPath(realRoot, id)!
    const marker = await readMarkerAsync(dir)
    if (!marker) { res.missing.push(id); continue }
    if (marker.taskId !== id) { res.kept.push({ taskId: id, reasons: ['marker names another task'] }); continue }
    // A low disk on a host prunes a directory in use too, guarded by the open-file check below.
    const live = opts.buildsOnly === true && opts.openPaths !== undefined
    const inUse = (await opts.busy?.(dir, id)) === true
    const unused = async (): Promise<boolean> => {
      if (live) return true
      if (await opts.busy?.(dir, id)) return false
      if (usedBefore === undefined) return true
      const now = await readMarkerAsync(dir)
      // Fail-safe: a marker that no longer reads is not proof the directory went unused.
      if (!now) return false
      const last = Date.parse(now.lastUsedAt ?? '')
      return !Number.isFinite(last) || last <= usedBefore
    }
    if (!(await unused())) { res.kept.push({ taskId: id, reasons: ['a live session works in it'] }); continue }
    if (!opts.buildsOnly && borrowed === undefined) borrowed = await borrowedObjectDirs(realRoot)
    if (!opts.buildsOnly && !borrowed) { res.kept.push({ taskId: id, reasons: ['could not check which repos borrow objects'] }); continue }
    let before: fs.Stats | null = null
    try { before = await fsp.stat(dir) } catch { /* gone */ }
    const done = { taskId: id, repos: [] as string[], builds: [] as string[] }
    const repos: FoundRepo[] = []
    if (!opts.buildsOnly) await findRepos(dir, 0, repos, { dirs: MAX_DIRS })
    for (const repo of topRepos(repos, dir)) {
      const gone = await removeCleanRepo(repo.dir, { git, root: realRoot, volatile: opts.volatile, borrowed: borrowed!, dryRun: opts.dryRun, unused })
      if (gone === 'stop') break
      if (gone === 'removed') done.repos.push(path.relative(dir, repo.dir))
    }
    const pass = await pruneBuildsUnder(dir, {
      git, idleBefore: opts.idleBefore, live, inUse, openPaths: opts.openPaths, dryRun: opts.dryRun, unused,
      skipUnder: done.repos.map((r) => path.join(dir, r)),
    })
    done.builds.push(...pass.removed)
    const deferred = pass.deferred
    if (!opts.dryRun) try {
      const at = (opts.now ?? new Date()).toISOString()
      stampMarker(dir, opts.buildsOnly ? (deferred ? {} : { buildsPrunedAt: at }) : { prunedAt: at })
      if (before) await fsp.utimes(dir, before.atime, before.mtime)
    } catch { /* the next sweep prunes again */ }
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
  busy?: (dir: string, taskId: string) => boolean | Promise<boolean>
  git?: GitRunner
  volatile?: string[]
  dryRun?: boolean
  /** A repo touched at or after this time (ms) stays: its work tree, its git dir's HEAD, index and reflog. */
  idleBefore: number
  /** Every path a process has open (cwd, open or mapped file); null = could not tell, so nothing goes. Read before each removal. */
  openPaths: () => Promise<string[] | null>
  now?: Date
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
 * since `idleBefore`, no process has a file or working directory inside it, and it is not the
 * task's most recently touched repo, which stays for the task to come back to. A directory a live
 * session or host command of its task works in is skipped whole. Files that are not a repo stay.
 */
export async function pruneOpenTaskRepos(root: string, items: unknown[], opts: RepoPruneOptions): Promise<PruneResult> {
  const res: PruneResult = { pruned: [], kept: [], missing: [] }
  const realRoot = path.resolve(root)
  if (realRoot.split(path.sep).filter(Boolean).length < 2) return res
  const git = opts.git ?? defaultGitRunner
  let borrowed: Set<string> | null | undefined
  const looked: Array<{ dir: string; before: fs.Stats | null }> = []
  for (const raw of items.slice(0, 200)) {
    const item = raw as RepoPruneItem
    const id = typeof item === 'string' ? item : item && typeof item === 'object' ? item.taskId : undefined
    if (!isTaskDirId(id)) continue
    const dir = taskDirPath(realRoot, id)!
    const marker = await readMarkerAsync(dir)
    if (!marker) { res.missing.push(id); continue }
    if (marker.taskId !== id) { res.kept.push({ taskId: id, reasons: ['marker names another task'] }); continue }
    if (await opts.busy?.(dir, id)) { res.kept.push({ taskId: id, reasons: ['a live session works in it'] }); continue }
    // Where the task's sessions work (their recorded folders): that clone is the task's own tree, idle or not.
    const keepPaths = typeof item === 'object' && Array.isArray(item.keepPaths)
      ? await realAll(item.keepPaths.filter((p): p is string => typeof p === 'string' && path.isAbsolute(p)))
      : []
    let before: fs.Stats | null = null
    try { before = await fsp.stat(dir) } catch { /* gone */ }
    const repos: FoundRepo[] = []
    await findRepos(dir, 0, repos, { dirs: MAX_DIRS })
    const touched: Array<{ dir: string; real: string; at: number }> = []
    for (const r of topRepos(repos, dir)) touched.push({ dir: r.dir, real: await real(r.dir), at: await repoTouchedAt(r.dir, git) })
    // The task's latest checkout stays whatever its age: an open task comes back to it. A repo
    // whose time cannot be read is never "the latest" (it would shield nothing) and never goes.
    const known = touched.filter((r) => Number.isFinite(r.at)).sort((a, b) => b.at - a.at)
    const idle = known.slice(1).filter((r) => r.at < opts.idleBefore
      && !keepPaths.some((k) => within(k, r.real) || within(r.real, k)))
    const done = { taskId: id, repos: [] as string[], builds: [] as string[] }
    if (idle.length > 0) {
      if (borrowed === undefined) borrowed = await borrowedObjectDirs(realRoot)
      if (!borrowed) { res.kept.push({ taskId: id, reasons: ['could not check which repos borrow objects'] }); continue }
      for (const r of idle) {
        // Read right before the removal: a session, a command, a write or a file opened while the checks ran wins.
        const unused = async (): Promise<boolean> => {
          if (await opts.busy?.(dir, id)) return false
          if ((await repoTouchedAt(r.dir, git)) >= opts.idleBefore) return false
          try { if (await hasLocalChanges(r.dir, git)) return false } catch { return false }
          const open = await opts.openPaths().catch(() => null)
          if (open === null) return false
          const paths = await realAll(open)
          return !paths.some((o) => within(o, r.real))
        }
        const gone = await removeCleanRepo(r.dir, {
          git, root: realRoot, volatile: opts.volatile, borrowed, dryRun: opts.dryRun, unused,
          // An open task's test reports and dist may be its proof (a recording under test-results): only rebuildable folders count.
          disposable: isRebuildableIgnored,
        })
        if (gone === 'removed') done.repos.push(path.relative(dir, r.dir))
        else if (gone === 'stop' && await opts.busy?.(dir, id)) break
      }
    }
    if (!opts.dryRun) looked.push({ dir, before })
    res.pruned.push(done)
  }
  // Each marker says when its clones were looked at, then the directory's time goes back: a prune is
  // not a use, so the other rules do not read it as new. The stamps are one sync burst (stampMarker).
  stampMarkers(looked.map((l) => l.dir), { reposPrunedAt: (opts.now ?? new Date()).toISOString() })
  for (const l of looked) if (l.before) await fsp.utimes(l.dir, l.before.atime, l.before.mtime).catch(() => { /* left new: harmless */ })
  return res
}

export interface WorkspaceBuildPrune {
  pruned: Array<{ root: string; builds: string[]; complete: boolean }>
  refused: Array<{ root: string; reason: string }>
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
      openPaths, dryRun: opts.dryRun, unused: async () => !(await busy()),
    })
    res.pruned.push({ root: raw, builds: pass.removed, complete: !pass.deferred })
  }
  return res
}
