/**
 * Whether a task directory holds work that exists nowhere else (task-dir-core.ts says the removal
 * rule): every repo in it found (findRepos) and each checked with git (inspectTaskDir). Bundled into
 * the binary daemon and the task-dir-core.cjs sidecar.
 */
import type fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type { ChildProcessUse } from './daemon-child-spawn.js'
import type { SweepStop, SweepStopWhy } from './task-dir-sweep-gate.js'
import { exists, real, within } from './task-dir-paths.js'
import { execFileAwake } from '../lib/awake-deadline.js'

/** `input`, when given, is written to git's stdin (`git patch-id`). */
export type GitRunner = (cwd: string, args: string[], input?: string) => Promise<string>

const GIT_TIMEOUT_MS = 20_000
/** The least a git call of a sweep gets, however little of its budget is left. */
const GIT_MIN_MS = 2_000
/** Folders the repo walk reads between two checkpoints. */
const STOP_EVERY_DIRS = 500
const MAX_REPOS = 40
// 2026-11-08: one test data home or one Xcode build tree held more than the old
// 20,000, so the check gave up and a finished task's directory was never pruned.
export const MAX_DIRS = 100_000
// Only names that can never hold a repo the session made; ignored dirs
// (`build/`, `vendor/`, `.claude/worktrees/`) are walked like any other.
const SKIP_DIRS = new Set(['node_modules', '.git'])

/**
 * git with a clean env: an inherited GIT_DIR outranks cwd (src/lib/git-env.ts), and no optional lock. `use`: the daemon
 * runtime's execFile and the env it is cleaned from; default node's and process.env.
 *
 * `stop` (a sweep's, task-dir-sweep-gate.ts): a call is refused once it says stop; each call's
 * timeout, in awake time, is the rest of the budget at most; and the pause's abort ends the git this call started,
 * by its own child (2026-12-12: a handover's 15 s drain was shorter than one git call under load).
 */
export const gitRunnerWith = (use: ChildProcessUse<'execFile'> = {}, stop?: SweepStop): GitRunner => async (cwd, args, input) => {
  const why = stop?.()
  if (why) throw new Error(`git ${args[0] ?? ''}: the sweep stopped (${why})`)
  const env = { ...(use.env ?? process.env) }
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k]
  // A check never writes the repo it reads: `git status` refreshes the index otherwise, which reads
  // as a use and kept every idle clone young (pruneOpenTaskRepos judges a repo by its index time).
  env.GIT_OPTIONAL_LOCKS = '0'
  const left = stop?.remainingMs?.()
  const ms = left === undefined ? GIT_TIMEOUT_MS : Math.max(GIT_MIN_MS, Math.min(GIT_TIMEOUT_MS, left))
  return execFileAwake(use.execFile ?? execFile, 'git', args, { cwd, env, maxBuffer: 16 << 20 }, { ms, signal: stop?.signal, input })
}
export const defaultGitRunner: GitRunner = gitRunnerWith()

/** Temp dirs: a remote there is gone after the next boot (WALNUT_TASK_DIR_VOLATILE replaces the list, colon-separated; tests). */
export function volatileRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.WALNUT_TASK_DIR_VOLATILE !== undefined) return env.WALNUT_TASK_DIR_VOLATILE.split(':').filter((p) => path.isAbsolute(p))
  return ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', os.tmpdir()]
}


export interface FoundRepo { dir: string; kind: 'work' | 'linked' | 'bare' }

/**
 * Every repo under the directory: work trees (`.git` dir), linked trees (`.git`
 * file: a worktree or a submodule) and bare repos. It descends into repos too,
 * so a submodule, a worktree or a clone kept inside a clone is checked on its
 * own. False when the walk hit a limit and saw only part of the tree.
 *
 * No depth limit, only the folder budget: 2026-12-12, a depth limit of 6 read a
 * Walnut checkout's `web/src/components/settings/sections` (depth 6, with a
 * folder in it) as unseen, so 401 of 410 finished task directories on a dev host
 * were kept as "too large or unreadable" while their walks were 64 to 1,900 folders.
 */
export async function findRepos(dir: string, depth: number, out: FoundRepo[], budget: { dirs: number; stop?: SweepStop; stopped?: SweepStopWhy }): Promise<boolean> {
  if (out.length > MAX_REPOS || --budget.dirs < 0 || budget.stopped) return false
  // A checkpoint every few hundred folders: a walk of a big tree never runs past the sweep's budget.
  if (budget.stop && budget.dirs % STOP_EVERY_DIRS === 0) {
    const why = budget.stop()
    if (why) { budget.stopped = why; return false }
  }
  let entries: fs.Dirent[]
  try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return false }
  const dotGit = entries.find((e) => e.name === '.git')
  if (dotGit) out.push({ dir, kind: dotGit.isFile() ? 'linked' : 'work' })
  else if (['HEAD', 'objects', 'refs'].every((n) => entries.some((e) => e.name === n))) { out.push({ dir, kind: 'bare' }); return true }
  const subdirs = entries.filter((e) => e.isDirectory() && !e.isSymbolicLink() && !SKIP_DIRS.has(e.name))
  if (subdirs.length === 0) return true
  let complete = true
  for (const e of subdirs) complete = (await findRepos(path.join(dir, e.name), depth + 1, out, budget)) && complete
  return complete
}

export interface TaskDirInspection {
  /** Why the directory must stay; empty when nothing in it is unique. */
  reasons: string[]
  /** git dirs OUTSIDE the directory that list a worktree inside it (pruned after a removal). */
  worktreeOwners: string[]
  /** The object stores of its own (a clone's, a bare repo's), which a repo elsewhere could borrow from. */
  objectStores: string[]
  /** The check stopped at a checkpoint before every repo was read (`stop`): the directory stays, asked again. */
  stopped?: SweepStopWhy
}

const isNoHead = (msg: string) => /unknown revision|ambiguous argument 'HEAD'|does not have any commits|bad revision 'HEAD'/i.test(msg)

/**
 * Uncommitted changes or untracked files. An untracked SYMLINK does not count:
 * it holds nothing of its own (a clone's `node_modules -> <the main checkout's>`
 * would otherwise keep every such clone forever).
 */
export async function hasLocalChanges(repo: string, git: GitRunner): Promise<boolean> {
  const out = await git(repo, ['status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=none'])
  for (const entry of out.split('\0')) {
    if (!entry) continue
    if (!entry.startsWith('?? ')) return true
    const rel = entry.slice(3).replace(/\/$/, '')
    try { if (!(await fsp.lstat(path.join(repo, rel))).isSymbolicLink()) return true } catch { return true }
  }
  return false
}

/**
 * Files git was told not to look at, so `git status` shows no change of them: assume-unchanged (a
 * lower-case tag), or skip-worktree (`S`) outside a sparse checkout, where the file is simply there.
 */
async function hasUnseenFiles(repo: string, git: GitRunner): Promise<boolean> {
  const tags = (await git(repo, ['ls-files', '-v', '-z'])).match(/(^|\0)[a-zS] /g)
  if (!tags) return false
  if (tags.some((t) => !t.endsWith('S '))) return true
  return (await git(repo, ['config', '--type=bool', '--default', 'false', '--get', 'core.sparseCheckout'])).trim() !== 'true'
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

/**
 * The git state files an unfinished operation keeps, each read through `rev-parse --git-path`
 * (in a linked worktree they live in `<common>/worktrees/<name>/`, which `worktree prune` deletes
 * once the worktree is gone). A rebase or merge with --autostash holds the user's uncommitted work
 * only as a commit named in rebase-merge/autostash or MERGE_AUTOSTASH: no ref points at it, so no
 * stash, branch or status check sees it.
 */
const IN_PROGRESS = ['rebase-merge', 'rebase-apply', 'MERGE_AUTOSTASH', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer'] as const

/** The first unfinished operation's state file this repo holds, or null. An unreadable one counts as held. */
export async function operationInProgress(repo: string, git: GitRunner): Promise<string | null> {
  const paths = lines(await git(repo, ['rev-parse', ...IN_PROGRESS.flatMap((n) => ['--git-path', n])]))
  if (paths.length !== IN_PROGRESS.length) throw new Error(`git rev-parse --git-path gave ${paths.length} paths for ${IN_PROGRESS.length}`)
  for (let i = 0; i < paths.length; i++) {
    const held = await fsp.lstat(path.resolve(repo, paths[i])).then(() => true, (e: NodeJS.ErrnoException) => e.code !== 'ENOENT' && e.code !== 'ENOTDIR')
    if (held) return IN_PROGRESS[i]
  }
  return null
}

export async function inspectTaskDir(
  dir: string,
  git: GitRunner = defaultGitRunner,
  ctx: { root?: string; volatile?: string[]; stop?: SweepStop } = {},
): Promise<TaskDirInspection> {
  dir = await real(dir)
  const root = await real(ctx.root ?? path.dirname(dir))
  const volatile = ctx.volatile ?? volatileRoots()
  const repos: FoundRepo[] = []
  const walk: { dirs: number; stop?: SweepStop; stopped?: SweepStopWhy } = { dirs: MAX_DIRS, stop: ctx.stop }
  const complete = await findRepos(dir, 0, repos, walk)
  const owners = new Set<string>()
  const stores = new Set<string>()
  // What was read so far proves nothing about the rest: the directory stays, asked again.
  const stoppedAt = (why: SweepStopWhy): TaskDirInspection => ({ reasons: [`stopped before every repo was checked (${why})`], worktreeOwners: [...owners], objectStores: [...stores], stopped: why })
  if (walk.stopped) return stoppedAt(walk.stopped)
  if (repos.length > MAX_REPOS) return { reasons: [`more than ${MAX_REPOS} repos to check`], worktreeOwners: [], objectStores: [] }
  const reasons: string[] = complete ? [] : ['too large or unreadable to check every folder']
  for (const repo of repos) {
    const why = ctx.stop?.()
    if (why) return stoppedAt(why)
    const name = path.relative(dir, repo.dir) || '.'
    try {
      if (repo.kind === 'bare') {
        stores.add(await real(path.join(repo.dir, 'objects')))
        // Nothing says whether its commits exist anywhere else.
        if ((await git(repo.dir, ['for-each-ref', '--count=1', '--format=%(refname)'])).trim()) reasons.push(`${name}: a bare repo with commits`)
        continue
      }
      const op = await operationInProgress(repo.dir, git)
      if (op) reasons.push(`${name}: an operation in progress (${op})`)
      if (await hasLocalChanges(repo.dir, git)) reasons.push(`${name}: uncommitted or untracked files`)
      if (await hasUnseenFiles(repo.dir, git)) reasons.push(`${name}: files git was told not to look at`)
      const common = await real(path.resolve(repo.dir, (await git(repo.dir, ['rev-parse', '--git-common-dir'])).trim()))
      const outsideLinked = repo.kind === 'linked' && !within(common, dir)
      // The stash is a ref of the common repo: a worktree of a repo kept elsewhere shows that repo's
      // stash, which stays there when this directory goes. 2026-12-12: 308 finished task directories
      // on a dev host were kept for "open-walnut: a stash", one autostash of the main checkout they
      // were worktrees of.
      if (!outsideLinked && (await git(repo.dir, ['stash', 'list', '-n', '1'])).trim()) reasons.push(`${name}: a stash`)
      if (!outsideLinked) stores.add(await real(path.join(common, 'objects')))
      if (outsideLinked) {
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
  // A git call the stop ended reads as "could not check": the answer is a stop, not a verdict.
  const why = ctx.stop?.()
  if (why) return stoppedAt(why)
  return { reasons, worktreeOwners: [...owners], objectStores: [...stores] }
}

/** Why this directory must stay, or [] when nothing in it is unique. */
export async function unmergedWork(dir: string, git: GitRunner = defaultGitRunner, ctx?: { root?: string; volatile?: string[] }): Promise<string[]> {
  return (await inspectTaskDir(dir, git, ctx)).reasons
}
