/**
 * Pack a workspace for a move to another host ('transfer-v1', `transfer.pack`),
 * shared by both daemon twins. Everything runs here, next to the files: async
 * git and tar children with fixed argv and timeouts, never a shell.
 *
 * Into `outDir` (refused when it lies inside the workspace, which would pack itself; a probe,
 * `paths: []`, answers `holdsTransfers` instead: a home folder holds the transfers folder, and
 * the caller only asks what the folder is):
 *   meta.json       always: what the workspace is and how to rebuild it
 *   changes.patch   git: `git diff --binary HEAD` (staged and unstaged), when not empty
 *   untracked.tgz   git: the untracked, not ignored files (every file of a repo with
 *                   no commit yet), unless their total passes maxUntrackedBytes; then
 *                   they are listed in meta.untracked.skipped instead (at most 200)
 *   repo.bundle     git: only when HEAD is not on the remote the target clones (clonedRemote):
 *                   the commits since the merge base with its best ref (upstream, HEAD, any),
 *                   or since the commit of `haves` (what the target holds) after which the
 *                   fewest follow, or a full bundle of HEAD when there is no remote ref at
 *                   all or no remote another host can reach (none, or only folders on this
 *                   host); none with `noBundle`
 *   workspace.tgz   not git: the folder without node_modules, .git, .venv, dist, build,
 *                   target, __pycache__; cut and deleted past maxTarBytes (meta.tooLarge);
 *                   with `paths`, only those files of it ('task-move-own-v1')
 *
 * With `whole` ('task-move-whole-v1', a task's move) everything of the task's rides or is named in
 * meta.stays (transfer-stays-core.ts): what fits under a cap rides instead of nothing, a repository
 * inside (a submodule, a clone git does not track) is listed in meta.inner to ride as one of its own,
 * the other branches and the stashes ride in refs.bundle (transfer-refs-core.ts), a file that by its
 * name holds a key or a sign-in never rides, and what git ignores is named. `look` answers the same
 * meta and writes nothing at all: what a move would carry and leave, before it is asked for.
 *
 * The reply lists each file with its size and a streamed sha256.
 *
 * Imported by daemon-standalone.ts (createTransferPack). Every capability comes from `deps`.
 */

import type fsType from 'node:fs'
import type pathType from 'node:path'
import type cryptoType from 'node:crypto'
import { removeTree } from '../utils/remove-tree.js'
import { staysAsSecret } from '../lib/secret-names.js'
import { fit, ignoredWhy, stayList, walkFolder, type Stay, type StayList } from './transfer-stays-core.js'
import { createTransferRefs, REFS_FILE, SET_ASIDE, type MovedRefs, type SetUpRefs, type SharedRefs } from './transfer-refs-core.js'

export interface PackChild {
  stdin: { end(data?: unknown): void; on(ev: string, cb: (...a: unknown[]) => void): void } | null
  stdout: { on(ev: string, cb: (b: Buffer) => void): void; pause(): void; resume(): void } | null
  stderr: { on(ev: string, cb: (b: Buffer) => void): void } | null
  on(ev: string, cb: (...a: never[]) => void): void
  kill(sig?: string): boolean
}

export interface TransferPackDeps {
  /** Why a writing git may not run in that folder now, or null (lib/leader-home-gate.ts daemonGitWriteRefusal: a Walnut data home under a leader switch). */
  gitWriteRefused?: (argv: string[], cwd: string) => string | null
  /** The env a git child runs with so its reads write nothing (lib/leader-home-gate.ts readOnlyGitEnv). */
  gitReadEnv?: (env: Record<string, string | undefined>, cwd: string) => Record<string, string | undefined>
  /** The disk-write ledger of the server this runs in, when it has one (core/observability/disk-writes.ts). */
  noteWrite?: (file: string, bytes: number) => void
  fs: typeof fsType
  path: typeof pathType
  crypto: typeof cryptoType
  /** child_process.spawn */
  spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => PackChild
  env: Record<string, string | undefined>
  /** Options for the git that writes a new clone's files, so they share disk blocks with their source (checkout-share.ts). */
  checkoutArgs?: string[]
  /** What `~` means on this host (the daemon's HOME_DIR). */
  home: string
  now?: () => number
  timeouts?: { gitMs?: number; tarMs?: number }
}

export interface PackUntracked { count: number; bytes: number; skipped: string[]; skippedCount?: number; nestedRepos?: string[] }

export interface PackMeta {
  kind: 'git' | 'dir'
  root: string
  relCwd: string
  createdAt: string
  // git only
  branch?: string | null
  head?: string | null
  /** A repo with no commit yet: no patch and no bundle, every file is in untracked.tgz. */
  noCommits?: boolean
  remotes?: Array<{ name: string; url: string }>
  upstream?: string | null
  /** The commit identity this repository sets for itself (not the machine's), so the target's
   *  fresh clone, which copies no config, commits under the same one. */
  identity?: { name?: string; email?: string }
  headOnRemote?: boolean
  dirty?: boolean
  untracked?: PackUntracked
  /** null when HEAD is on the remote the target clones; `{}` for a full bundle; `{base}` for base..HEAD. */
  /** `from: 'target'`: the base is a commit the target said it holds (`haves`, 'task-move-base-v1'). */
  bundle?: { base?: string; from?: 'target' } | null
  /** The address the target clones, the one this pack was measured against (clonedRemote): a remote of
   *  its own, or of the folder on this host it was cloned from. An older server set only the second. */
  upstreamUrl?: string
  /** Commits in repo.bundle (HEAD past its base). */
  ahead?: number
  /** Packed with `paths` on a branch other than the checkout's default one: how many commits it
   *  has past that branch here (only when it has some; 'task-move-base-v1'). */
  branchAhead?: { of: string; ahead: number }
  /** A whole repository's pack: what its uncommitted and untracked files were (workPrint), so a
   *  move back can tell the copy left here is unchanged since ('task-move-into-v1'). */
  print?: string
  /** A look (`noBundle`) with `paths`: the commits of HEAD no remote has, and how many of them touch those files; unset when they could not be counted. */
  unpushed?: { all: number; own: number }
  /** Packed with `paths`: only those files' changes rode; the rest of the checkout's
   *  dirty files belong to someone else and were left (counts, and the first names). */
  limited?: {
    paths: number; leftOutTracked: number; leftOutUntracked: number; leftOut: string[]
    /** Each listed path as packed: its content's sha256 (null: missing) and whether HEAD has it ('task-move-clear-v1'). */
    files?: PackedFile[]
  }
  // `whole` ('task-move-whole-v1')
  /** What of it stayed on this host, and why. */
  stays?: Stay[]
  /** Repositories inside it, relative to root: none of their files are in this pack. */
  inner?: Array<{ path: string; submodule?: true }>
  refs?: MovedRefs
  sharedRefs?: SharedRefs
  /** Untracked files that stayed (secret, large), by name: a return never sets them aside. */
  stayedFiles?: string[]
  /** Tracked files with uncommitted changes that ride. */
  changedFiles?: { count: number; sample: string[] }
  /** With `published`: head is the newest commit of HEAD's history a remote has, this many behind HEAD. */
  unpublished?: number
  // dir only
  /** `whole`: the files that ride, with their own sizes. */
  folder?: { count: number; bytes: number; sample: string[] }
  /** A probe's answer for a folder the packs themselves are written under (a home folder, or a
   *  repository around one): never packed whole. `relCwd` is where cwd lies in it. */
  holdsTransfers?: boolean
  /** Packed with `paths`: the files that rode (those still there as plain files). */
  own?: string[]
  /** Packed with `paths`, `whole`: those that are no plain file there now. */
  gone?: string[]
  tooLarge?: boolean
  /** Bytes of workspace.tgz; a lower bound when tooLarge (the tar was cut there). */
  tarBytes?: number
  /** tar finished with a warning (a file changed or could not be read). */
  tarWarning?: string
}

export interface PackFile { name: string; size: number; sha256: string }
/**
 * The remote another host gets this repository's commits from (clonedRemote). `tips`: commits it has,
 * held in `dir`. `likely`: those and the ones it had when last seen, on a branch not known to be gone.
 */
interface ClonedRemote { dir: string; url: string; deep: boolean; tips: string[]; likely: string[] }
/** A ref a remote's branch is tracked at (`branch`: its name there; for the remote's HEAD, the default branch's). */
interface TrackedRef { ref: string; sha: string; branch: string; isDefault: boolean }

export interface PackReply { outDir: string; meta: PackMeta; files: PackFile[] }

/** `transfer.scan {dir, maxDepth?}` ('task-move-v1'): what a task directory holds. */
/** `transfer.recent` ('task-move-base-v1'): commits near each repository's HEAD here. */
export interface RecentReply {
  /** `holds`: with `contains`, whether this root has that commit (a bundle based on it fetches there). */
  roots: Array<{ root: string; commits: string[]; holds?: boolean }>
}

export interface ScanReply {
  dir: string
  exists: boolean
  /** Git repositories inside it (a folder holding `.git`), never looked into. */
  repos: Array<{ root: string; rel: string }>
  /** Files outside every repository (build output and dependency folders not counted). */
  loose: { count: number; bytes: number; sample: string[] }
}

/** `transfer.apply` ('task-move-v1'): a pack set up as a working checkout on this host. */
export interface PackedFile {
  path: string; sha256: string | null; inHead: boolean
  /** Only this task's change is in it (see packedFiles); false with `why` otherwise. */
  clearable?: boolean
  why?: string
}

export interface ClearReply {
  root: string
  backup: string
  /** Back to HEAD (a tracked file) or removed (one HEAD lacks). */
  cleared: string[]
  /** Left as they are, with why (a writer changed them after the pack). */
  kept: Array<{ path: string; reason: string }>
}

export interface ApplyReply {
  dest: string
  kind: 'git' | 'dir'
  head?: string | null
  branch?: string | null
  /** Where the clone came from: a checkout on this host (`--shared`), or the URL. */
  clonedFrom?: string
  steps: string[]
  untracked?: number
  patched?: boolean
  /** Set up in the existing checkout at dest (`into`, 'task-move-into-v1'). */
  into?: boolean
  /** `into`: the uncommitted files that copy held when its work left were set aside as a git stash. */
  setAside?: boolean
  /** The other branches and the stashes that came along ('task-move-whole-v1'). */
  refs?: SetUpRefs
}

/** Self-contained factory: see the file comment before adding any reference outside it. */
export function createTransferPack(deps: TransferPackDeps) {
  var GIT_MS = (deps.timeouts && deps.timeouts.gitMs) || 60000
  var TAR_MS = (deps.timeouts && deps.timeouts.tarMs) || 5 * 60000
  // A bundle of a long history on a busy machine outlasts one git call's deadline (2026-11-12: a
  // move right after the Mac woke failed on "git bundle: timed out" at 60 s). It gets a second per
  // MB of the repository's objects (its alternates' packs too: a task's clone is --shared), at
  // least three git calls' worth, at most BUNDLE_MAX_MS, and never past PACK_BUDGET_MS since the
  // pack began: the server's own deadline for the whole pack is 10 minutes
  // (daemon-transfer-client.ts, PACK_RPC_MS), and the diff and the tar before it count too.
  var BUNDLE_MAX_MS = 8 * 60000
  var PACK_BUDGET_MS = 9 * 60000
  var SKIPPED_CAP = 200
  var LS_REMOTE_MS = 6000
  var NAMES = ['meta.json', 'changes.patch', 'untracked.tgz', 'repo.bundle', 'workspace.tgz', REFS_FILE]
  var DIR_EXCLUDES = ['node_modules', '.git', '.venv', 'dist', 'build', 'target', '__pycache__']
  // Mirrors GIT_REPO_REDIRECT_VARS in src/lib/git-env.ts: an inherited one outranks cwd.
  var REDIRECT_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']
  var now = deps.now || function () { return Date.now() }

  interface RunResult { code: number; stdout: Buffer; stderr: string; timedOut: boolean; outBytes: number; overLimit: boolean }

  function fail(code: string, message: string): Error {
    var e = new Error(message) as Error & { code?: string }
    e.code = code
    return e
  }

  function childEnv(git: boolean): Record<string, string | undefined> {
    var env: Record<string, string | undefined> = Object.assign({}, deps.env || {})
    if (git) {
      for (var i = 0; i < REDIRECT_VARS.length; i++) delete env[REDIRECT_VARS[i]]
      env.GIT_OPTIONAL_LOCKS = '0'
      env.GIT_TERMINAL_PROMPT = '0'
      // Each step has its own short time limit; the checkout of a new clone, with a long one, turns this on (checkoutArgs).
      env.WALNUT_CHECKOUT_SHARE = '0'
    }
    // bsdtar on macOS would add AppleDouble `._` members for extended attributes.
    env.COPYFILE_DISABLE = '1'
    env.LC_ALL = 'C'
    return env
  }

  /** One child, its stdout kept in memory or streamed to `outFile` (cut past `maxOut`). */
  function run(argv: string[], o: { cwd: string; git?: boolean; input?: string | Buffer; timeoutMs?: number; outFile?: string; maxOut?: number; env?: Record<string, string> }): Promise<RunResult> {
    return new Promise(function (resolve) {
      var out: Buffer[] = []
      var outBytes = 0
      var errText = ''
      var settled = false
      var timedOut = false
      var overLimit = false
      var sink = o.outFile ? deps.fs.createWriteStream(o.outFile) : null
      var child: PackChild
      var finish = function (code: number) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        var done = function () { resolve({ code: code, stdout: Buffer.concat(out), stderr: errText, timedOut: timedOut, outBytes: outBytes, overLimit: overLimit }) }
        if (sink) sink.end(done)
        else done()
      }
      var refused = argv[0] === 'git' && deps.gitWriteRefused ? deps.gitWriteRefused(argv, o.cwd) : null
      if (refused) { errText = refused; resolve({ code: 128, stdout: Buffer.alloc(0), stderr: refused, timedOut: false, outBytes: 0, overLimit: false }); return }
      var stop = function () { try { child.kill('SIGKILL') } catch (_e) { /* gone */ } }
      var timer = setTimeout(function () { timedOut = true; stop(); finish(-1) }, o.timeoutMs || GIT_MS)
      if (sink) sink.on('error', function (e: Error) { errText = errText || String(e.message || e); stop() })
      try {
        var env = Object.assign(childEnv(!!o.git), o.env || {})
        child = deps.spawn(argv[0], argv.slice(1), { cwd: o.cwd, env: o.git && deps.gitReadEnv ? deps.gitReadEnv(env, o.cwd) : env, stdio: ['pipe', 'pipe', 'pipe'] })
      } catch (err) {
        errText = String((err as Error).message || err)
        finish(-1)
        return
      }
      var stdout = child.stdout
      if (stdout) stdout.on('data', function (b: Buffer) {
        if (overLimit || settled) return
        outBytes += b.length
        if (o.maxOut && outBytes > o.maxOut) { overLimit = true; stop(); return }
        if (!sink) { out.push(b); return }
        if (!sink.write(b) && stdout) {
          stdout.pause()
          sink.once('drain', function () { if (stdout) stdout.resume() })
        }
      })
      if (child.stderr) child.stderr.on('data', function (b: Buffer) { if (errText.length < 256 * 1024) errText += b.toString('utf8') })
      child.on('error', function (e: never) { errText = errText || String((e as unknown as Error).message || e); finish(-1) })
      child.on('close', function (code: never) { finish(typeof code === 'number' ? code : -1) })
      if (child.stdin) {
        child.stdin.on('error', function () { /* the child closed its stdin */ })
        child.stdin.end(o.input != null ? o.input : undefined)
      }
    })
  }

  function git(cwd: string, args: string[], extra?: { outFile?: string; timeoutMs?: number; input?: string; env?: Record<string, string> }): Promise<RunResult> {
    return run(['git'].concat(args), { cwd: cwd, git: true, outFile: extra && extra.outFile, timeoutMs: extra && extra.timeoutMs, input: extra && extra.input, env: extra && extra.env })
  }

  var moveRefs = createTransferRefs({ git: git, fs: deps.fs, path: deps.path, lastLine: lastLine, noteWrite: deps.noteWrite })

  function text(r: RunResult): string { return r.code === 0 ? r.stdout.toString('utf8').trim() : '' }

  /**
   * The deadline of `git bundle create` in `root`, by the size of its objects (git count-objects,
   * and the packs of each alternate it names), for a pack that began at `startedAt`.
   */
  async function bundleMs(root: string, startedAt?: number): Promise<number> {
    var bytes = 0
    var lines = text(await git(root, ['count-objects', '-v'], { timeoutMs: 10000 })).split('\n')
    for (var i = 0; i < lines.length; i++) {
      var m = /^(size|size-pack): (\d+)$/.exec(lines[i].trim())
      if (m) bytes += Number(m[2]) * 1024
      var alt = /^alternate: (.+)$/.exec(lines[i].trim())
      if (alt) bytes += await packBytes(alt[1].replace(/^"|"$/g, ''))
    }
    var bySize = Math.min(BUNDLE_MAX_MS, Math.max(3 * GIT_MS, GIT_MS + Math.round(bytes / (1024 * 1024)) * 1000))
    var left = typeof startedAt === 'number' ? PACK_BUDGET_MS - (now() - startedAt) : Infinity
    return Math.max(Math.min(GIT_MS, bySize), Math.min(bySize, left))
  }

  /** The bytes of the packs in an objects folder (an alternate): 0 when it cannot be read. */
  async function packBytes(objects: string): Promise<number> {
    var dir = deps.path.join(objects, 'pack')
    var names = await deps.fs.promises.readdir(dir).then(function (n) { return n }, function () { return [] as string[] })
    var total = 0
    for (var i = 0; i < names.length; i++) {
      if (!/\.pack$/.test(names[i])) continue
      total += await deps.fs.promises.stat(deps.path.join(dir, names[i])).then(function (st) { return st.size }, function () { return 0 })
    }
    return total
  }

  function lastLine(s: string): string {
    var lines = String(s || '').split('\n').map(function (l) { return l.trim() }).filter(Boolean)
    var l = lines.length ? lines[lines.length - 1] : ''
    return l.length > 300 ? l.slice(0, 300) : l
  }

  function localPath(p: unknown, what: string): string {
    if (typeof p !== 'string' || !p) throw fail('bad_request', what + ' is required')
    if (p.indexOf('\u0000') >= 0) throw fail('bad_request', what + ' contains a NUL byte')
    var expanded = p === '~' || p.indexOf('~/') === 0 ? deps.home + p.slice(1) : p
    if (!deps.path.isAbsolute(expanded)) throw fail('bad_request', what + ' must be absolute or start with ~/')
    return deps.path.resolve(expanded)
  }

  /** A list of paths relative to the workspace root, or null when absent; never `..` or absolute. */
  function relList(v: unknown, what: string): string[] | null {
    if (v === undefined || v === null) return null
    if (!Array.isArray(v) || v.length > 5000) throw fail('bad_request', what + ' must be a list of at most 5000 relative paths')
    var out: string[] = []
    for (var i = 0; i < v.length; i++) {
      var p = v[i]
      if (typeof p !== 'string' || !p || p.indexOf('\u0000') >= 0 || p.charAt(0) === '/' || p.split('/').indexOf('..') >= 0) {
        throw fail('bad_request', what + ' holds a path that is not relative: ' + String(p).slice(0, 200))
      }
      out.push(p.replace(/^\.\//, '').replace(/\/+$/, ''))
    }
    return out
  }

  function posInt(v: unknown, dflt: number): number {
    return typeof v === 'number' && isFinite(v) && v > 0 ? Math.floor(v) : dflt
  }

  function inside(child: string, parent: string): boolean {
    var rel = deps.path.relative(parent, child)
    return rel === '' || (rel.indexOf('..') !== 0 && !deps.path.isAbsolute(rel))
  }

  function sha256File(p: string): Promise<string> {
    return new Promise(function (resolve, reject) {
      var h = deps.crypto.createHash('sha256')
      var s = deps.fs.createReadStream(p)
      s.on('data', function (c) { h.update(c as Buffer) })
      s.on('error', reject)
      s.on('end', function () { resolve(h.digest('hex')) })
    })
  }

  /** Credentials never leave the host: `https://user:token@host/x` -> `https://host/x`. */
  function redactUrl(url: string): string {
    return String(url || '').replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@\/]+@/i, '$1')
  }

  async function remotes(root: string): Promise<Array<{ name: string; url: string }>> {
    var r = await git(root, ['config', '--get-regexp', '^remote\\..*\\.url$'])
    var list: Array<{ name: string; url: string }> = []
    text(r).split('\n').forEach(function (line) {
      var m = /^remote\.(.+)\.url\s+(.*)$/.exec(line.trim())
      if (m) list.push({ name: m[1], url: redactUrl(m[2]) })
    })
    return list
  }

  /** A remote URL that names a folder on this host (`/x`, `~/x`, `file:///x`), as a path; else null. */
  function localRemotePath(url: string): string | null {
    var u = String(url || '')
    u = u.replace(/^file:\/\/[^/]*/, '')
    if (u === '~' || u.indexOf('~/') === 0) u = deps.home + u.slice(1)
    return u.charAt(0) === '/' ? u : null
  }

  /**
   * The one remote another host gets this repository's commits from, or null when there is none: the
   * first with an address another host can reach, one fetched here before one that never was. The pack
   * names it to the target (meta.upstreamUrl). Only what it has now is published (publishedTips): any
   * other ref under refs/remotes (a folder here, a second remote, one a removed remote or a deleted
   * branch left) names commits the target cannot fetch.
   *
   * Every remote is a folder here (a task directory's `--shared` clone of a shared checkout): its
   * remote-tracking refs are that checkout's local branches, which no other host has, so the remote
   * is that checkout's own (its objects are this clone's too, through alternates), `deep`.
   */
  async function clonedRemote(root: string, list: Array<{ name: string; url: string }>, upstreamRef: string | null): Promise<ClonedRemote | null> {
    var own = await fetchedRemote(root, list, upstreamRef)
    if (own) return own
    var unfetched: ClonedRemote | null = null
    for (var i = 0; i < list.length; i++) {
      var dir = localRemotePath(list[i].url)
      var up = dir ? await fetchedRemote(dir, await remotes(dir), null) : null
      if (!up) continue
      up.deep = true
      if (up.tips.length) return up
      unfetched = unfetched || up
    }
    return unfetched
  }

  async function fetchedRemote(dir: string, list: Array<{ name: string; url: string }>, upstreamRef: string | null): Promise<ClonedRemote | null> {
    var first: ClonedRemote | null = null
    for (var i = 0; i < list.length; i++) {
      // The same test as cloneUrlOf's.
      if (/^(\/|~\/|file:\/\/)/.test(list[i].url)) continue
      var it: ClonedRemote = { dir: dir, url: list[i].url, deep: false, tips: [], likely: [] }
      var refs = await trackedRefs(dir, list[i].name)
      if (refs.length) return Object.assign(it, await publishedTips(dir, list[i], refs, upstreamRef))
      first = first || it
    }
    return first
  }

  /** A remote's branches as this repository last saw them, where its fetch lines keep them (else refs/remotes/<name>/). A line that fetches anything but branches names nothing a clone brings. */
  async function trackedRefs(dir: string, name: string): Promise<TrackedRef[]> {
    var specs = text(await git(dir, ['config', '--get-all', 'remote.' + name + '.fetch'])).split('\n').filter(Boolean)
    if (!specs.length) specs = ['refs/heads/*:refs/remotes/' + name + '/*']
    var lines = specs.map(function (s) { var m = /^\+?([^:]*):(refs\/remotes\/.+)$/.exec(s); return m ? { from: m[1].split('*'), to: m[2].split('*') } : null }).filter(Boolean) as Array<{ from: string[]; to: string[] }>
    var ofBranches = function (l: { from: string[] }) { return l.from[0].indexOf('refs/heads/') === 0 }
    var kept = lines.filter(ofBranches)
    var others = lines.filter(function (l) { return !ofBranches(l) })
    // With no pattern git lists every ref.
    if (!kept.length) return []
    /** What the line's star stands for in `ref`; null when the line does not keep it. */
    var star = function (l: { to: string[] }, ref: string): string | null {
      if (l.to.length === 1) return ref === l.to[0] ? '' : null
      var fits = ref.length >= l.to[0].length + l.to[1].length && ref.indexOf(l.to[0]) === 0 && ref.slice(ref.length - l.to[1].length) === l.to[1]
      return fits ? ref.slice(l.to[0].length, ref.length - l.to[1].length) : null
    }
    var remoteBranch = function (ref: string): string {
      // A pull request kept among the branches (refs/remotes/origin/pr/7) is none.
      if (others.some(function (l) { return star(l, ref) !== null })) return ''
      for (var i = 0; i < kept.length; i++) {
        var part = star(kept[i], ref)
        if (part !== null) return kept[i].from.join(part).slice('refs/heads/'.length)
      }
      return ''
    }
    var at = kept.map(function (k) { return k.to.length === 1 ? k.to[0] : k.to[0].replace(/[^/]*$/, '') })
    return text(await git(dir, ['for-each-ref', '--format=%(objectname) %(refname) %(symref)'].concat(at))).split('\n').filter(Boolean).map(function (l) {
      var f = l.split(' ')
      var branch = remoteBranch(f[2] || f[1])
      return { sha: f[0], ref: f[1], branch: branch, isDefault: !!f[2] || branch === 'main' || branch === 'master' }
    }).filter(function (r) { return !!r.branch })
  }

  var asked: Record<string, { at: number; heads: Promise<Map<string, string> | null> }> = {}
  /** The remote's branches and their commits right now; null when it did not say in time. One question serves the packs of one move. */
  function liveHeads(dir: string, remote: { name: string; url: string }): Promise<Map<string, string> | null> {
    var key = [dir, remote.name, remote.url].join('\n')
    Object.keys(asked).forEach(function (k) { if (now() - asked[k].at > 60000) delete asked[k] })
    if (!asked[key]) asked[key] = { at: now(), heads: ask() }
    return asked[key].heads
    async function ask() {
      // Never a question on a screen (workspace-core.ts fetchEnv); how the user has git run ssh stays.
      var env: Record<string, string> = { GCM_INTERACTIVE: 'never', SSH_ASKPASS_REQUIRE: 'never', GIT_ASKPASS: '' }
      if (!(deps.env || {}).GIT_SSH_COMMAND && !(deps.env || {}).GIT_SSH && !text(await git(dir, ['config', '--get', 'core.sshCommand']))) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o ConnectTimeout=5'
      var r = await git(dir, ['ls-remote', '--heads', remote.name], { timeoutMs: LS_REMOTE_MS, env: env })
      if (r.code !== 0) return null
      return new Map(text(r).split('\n').filter(Boolean).map(function (l) { var f = l.split('\t'); return [f[1].replace(/^refs\/heads\//, ''), f[0]] as [string, string] }))
    }
  }

  /**
   * What the remote has, the best base for a bundle first (the branch's upstream, the default branch,
   * the rest). A tracked ref alone proves nothing: its branch may be deleted or rewritten there since,
   * so the remote is asked. Where it does not answer, or moved on past what is held here, only the
   * default branch is taken at the ref's word (nobody deletes it, and it only grows); a commit counted
   * as unpublished by mistake rides once too often, no more. A commit is never looked up by an id only
   * the remote named: a partial clone downloads each one it lacks to answer.
   */
  async function publishedTips(dir: string, remote: { name: string; url: string }, refs: TrackedRef[], upstreamRef: string | null): Promise<{ tips: string[]; likely: string[] }> {
    var rank = function (r: TrackedRef) { return r.ref === upstreamRef ? 0 : /\/HEAD$/.test(r.ref) ? 1 : r.isDefault ? 2 : 3 }
    var ordered = refs.slice().sort(function (a, b) { return rank(a) - rank(b) })
    var ids = function (l: TrackedRef[]) { return l.map(function (r) { return r.sha }) }
    var once = function (l: string[]) { return Array.from(new Set(l)) }
    var live = await liveHeads(dir, remote)
    if (!live) return { tips: once(ids(ordered.filter(function (r) { return r.isDefault }))), likely: once(ids(ordered)) }
    var here = new Set(text(await git(dir, ['for-each-ref', '--format=%(objectname)'])).split('\n'))
    var tips: string[] = []
    var still: string[] = []
    for (var i = 0; i < ordered.length; i++) {
      var r = ordered[i]
      var sha = live.get(r.branch)
      if (!sha) continue
      if (here.has(sha)) { tips.push(sha); continue }
      // Set back to an older commit there, or moved on.
      var back = r.isDefault && (await git(dir, ['rev-list', r.sha])).stdout.indexOf(sha) >= 0
      if (back) { tips.push(sha); continue }
      still.push(r.sha)
      if (r.isDefault) tips.push(r.sha)
    }
    live.forEach(function (id) { if (here.has(id)) tips.push(id) })
    // Its every branch moved on, the default one under a name not known here.
    return { tips: once(tips.length ? tips : still), likely: once(tips.concat(still)) }
  }

  /** Whether `tips`, commits held in `dir`, have `sha`; one `dir` lacks they do not. */
  async function within(dir: string, sha: string, tips: string[]): Promise<boolean> {
    if (!tips.length) return false
    var r = await git(dir, ['rev-list', '-n', '1', sha, '--stdin'], { input: tips.map(function (x) { return '^' + x + '\n' }).join('') })
    return r.code === 0 && !text(r)
  }

  /** The newest commit of HEAD's history that `tips` have, near the best of them: where a bundle can stop. */
  async function publishedBase(root: string, tips: string[]): Promise<string | null> {
    for (var i = 0; i < tips.length && i < 200; i++) {
      var base = text(await git(root, ['merge-base', 'HEAD', tips[i]]))
      if (base) return base
    }
    return null
  }

  /** Files git would carry as untracked (or, with no commit yet, every file), split by size cap. */
  async function untrackedFiles(root: string, noCommits: boolean): Promise<{ files: string[]; bytes: number; nested: string[]; sizes: Record<string, number> }> {
    var args = ['ls-files', '-z', '--others', '--exclude-standard']
    if (noCommits) args.push('--cached')
    var r = await git(root, args)
    if (r.code !== 0) throw fail('git_failed', 'git ls-files: ' + lastLine(r.stderr))
    var names = r.stdout.toString('utf8').split('\u0000').filter(Boolean)
    var seen: Record<string, boolean> = {}
    var files: string[] = []
    var nested: string[] = []
    var sizes: Record<string, number> = {}
    var bytes = 0
    for (var i = 0; i < names.length; i += 64) {
      var batch = names.slice(i, i + 64)
      var stats = await Promise.all(batch.map(function (n) {
        return deps.fs.promises.lstat(deps.path.join(root, n)).then(function (st) { return st }, function () { return null })
      }))
      for (var j = 0; j < batch.length; j++) {
        var n = batch[j]
        if (seen[n]) continue
        seen[n] = true
        // An untracked repository inside this one is listed as `dir/`: its own repo, not files.
        if (n.charAt(n.length - 1) === '/') { if (nested.length < SKIPPED_CAP) nested.push(n); continue }
        var st = stats[j]
        if (!st || !(st.isFile() || st.isSymbolicLink())) continue
        files.push(n)
        sizes[n] = st.isFile() ? st.size : 0
        bytes += sizes[n]
      }
    }
    return { files: files, bytes: bytes, nested: nested, sizes: sizes }
  }

  var gnuTar: boolean | null = null
  async function isGnuTar(cwd: string): Promise<boolean> {
    if (gnuTar === null) gnuTar = /GNU tar/.test((await run(['tar', '--version'], { cwd: cwd, timeoutMs: 5000 })).stdout.toString('utf8'))
    return gnuTar
  }

  async function tarList(root: string, outFile: string, files: string[]): Promise<void> {
    // `./` first: GNU tar reads a list line that starts with `-` as an OPTION
    // (`--checkpoint-action=exec=...` is a legal file name), a path never is.
    var list = files.map(function (n) { return './' + n }).join('\u0000') + '\u0000'
    var argv = ['tar', '-czf', outFile, '--null']
    // GNU tar also unquotes backslash escapes in list names; bsdtar does not know the flag.
    if (await isGnuTar(root)) argv.push('--no-unquote')
    argv.push('-T', '-')
    var r = await run(argv, { cwd: root, input: list, timeoutMs: TAR_MS })
    if (r.code !== 0) throw fail('tar_failed', 'tar: ' + (r.timedOut ? 'timed out' : lastLine(r.stderr)))
  }

  /**
   * The same for a folder others may be writing in: cut past `maxOut` (0: no limit), and a file that
   * went away or grew while it was read is a warning, not a failed pack.
   */
  async function tarOf(root: string, outFile: string, files: string[], maxOut: number): Promise<{ overLimit: boolean; outBytes: number; warning?: string }> {
    var gnu = await isGnuTar(root)
    var warning: string | undefined
    for (var again = 0; ; again++) {
      var list = files.map(function (n) { return './' + n }).join('\u0000') + '\u0000'
      var argv = ['tar', '-cz', '-f', '-', '--no-recursion', '--null'].concat(gnu ? ['--no-unquote'] : [], ['-T', '-'])
      var r = await run(argv, { cwd: root, input: list, outFile: outFile, maxOut: maxOut || undefined, timeoutMs: TAR_MS })
      if (r.overLimit) return { overLimit: true, outBytes: r.outBytes }
      if (r.code === 0) return { overLimit: false, outBytes: r.outBytes, warning: warning }
      // GNU tar: 1 is "a file changed as we read it", and the archive is whole.
      if (gnu && r.code === 1) return { overLimit: false, outBytes: r.outBytes, warning: lastLine(r.stderr) || 'tar exited with code 1' }
      if (r.timedOut || again >= 4) throw fail('tar_failed', 'tar: ' + (r.timedOut ? 'timed out' : lastLine(r.stderr)))
      warning = lastLine(r.stderr)
      var there: string[] = []
      for (var i = 0; i < files.length; i++) if (await deps.fs.promises.lstat(deps.path.join(root, files[i])).then(function () { return true }, function () { return false })) there.push(files[i])
      files = there
    }
  }

  /**
   * How many commits `branch` has past the checkout's default branch (origin/HEAD's name, else main
   * or master), when it is another branch and has some; null otherwise.
   */
  async function aheadOfDefault(root: string, branch: string): Promise<{ of: string; ahead: number } | null> {
    var named = text(await git(root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'])).replace(/^origin\//, '')
    var candidates = named ? [named] : ['main', 'master']
    for (var i = 0; i < candidates.length; i++) {
      if ((await git(root, ['rev-parse', '-q', '--verify', 'refs/heads/' + candidates[i]])).code !== 0) continue
      if (candidates[i] === branch) return null
      var n = Number(text(await git(root, ['rev-list', '--count', 'refs/heads/' + candidates[i] + '..HEAD'])))
      return isFinite(n) && n > 0 ? { of: candidates[i], ahead: n } : null
    }
    return null
  }

  /**
   * Of `haves` (commits the target holds), the one HEAD builds on with the fewest commits after
   * it, and that count; null when HEAD builds on none of them (or this host lacks them all).
   */
  async function nearestHave(root: string, haves: string[], startedAt: number): Promise<{ sha: string; ahead: number } | null> {
    var best: { sha: string; ahead: number } | null = null
    // Its looks share the pack's budget (PACK_BUDGET_MS): past a third of it, the best so far.
    for (var i = 0; i < haves.length && now() - startedAt < PACK_BUDGET_MS / 3; i++) {
      if ((await git(root, ['merge-base', '--is-ancestor', haves[i], 'HEAD'])).code !== 0) continue
      var ahead = Number(text(await git(root, ['rev-list', '--count', 'HEAD', '^' + haves[i]])))
      if (isFinite(ahead) && (!best || ahead < best.ahead)) best = { sha: haves[i], ahead: ahead }
      if (best && best.ahead === 0) break
    }
    return best
  }

  async function packGit(cwd: string, root: string, outDir: string, maxUntracked: number, written: string[], only: string[] | null, ownBefore: Record<string, unknown> | null,
    bundleOpts: { noFullBundle: boolean; noBundle: boolean; haves: string[]; startedAt: number; whole: boolean; published: boolean; look: boolean }): Promise<PackMeta> {
    var noFullBundle = bundleOpts.noFullBundle
    var realCwd = await deps.fs.promises.realpath(cwd).then(function (p) { return p }, function () { return cwd })
    var relCwd = deps.path.relative(root, realCwd)
    if (relCwd.indexOf('..') === 0 || deps.path.isAbsolute(relCwd)) relCwd = ''
    var head = text(await git(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])) || null
    var branch = text(await git(root, ['symbolic-ref', '-q', '--short', 'HEAD'])) || null
    var upstreamFull = head ? text(await git(root, ['rev-parse', '--symbolic-full-name', '@{u}'])) || null : null
    var upstream = upstreamFull ? text(await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])) || upstreamFull : null
    var remoteList = await remotes(root)
    // Another host reaches a remote only by its URL. With none (no remote, or only
    // folders on this host) nothing can be fetched there: every commit rides in the bundle.
    var from = head ? await clonedRemote(root, remoteList, upstreamFull) : null
    var headOnRemote = !!from && await within(from.dir, head!, from.tips)
    var tracked = text(await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=no']))
    var meta: PackMeta = {
      kind: 'git', root: root, relCwd: relCwd, branch: branch, head: head,
      remotes: remoteList, upstream: upstream, headOnRemote: headOnRemote, dirty: false,
      untracked: { count: 0, bytes: 0, skipped: [] }, bundle: null, createdAt: '',
    }
    if (from) meta.upstreamUrl = from.url
    if (only && only.length && head && bundleOpts.noBundle) {
      // Work a task committed on the default branch and never pushed is nowhere else.
      var none = { all: 0, own: 0 }
      if (headOnRemote) meta.unpushed = none
      else {
        // Every tip, on stdin for there may be thousands; one this clone lacks says nothing about it.
        var past = ['rev-list', '--count', '--ignore-missing', 'HEAD', '--stdin']
        var known = from ? from.tips.map(function (x) { return '^' + x + '\n' }).join('') : ''
        var allN = await git(root, past, { input: known })
        var ownN = await git(root, past.concat(['--'], only), { input: known, env: { GIT_LITERAL_PATHSPECS: '1' } })
        // Uncounted, its uncommitted files still ride.
        if (allN.code === 0 && ownN.code === 0) meta.unpushed = { all: Number(text(allN)) || 0, own: Number(text(ownN)) || 0 }
      }
    }
    var stays = stayList()
    // Only these paths ride (a shared checkout: the files this task changed there).
    var onlySet: Record<string, boolean> | null = null
    // Each listed file's content before the patch is taken: one that changes during the pack is never cleared.
    var hashedBefore: Record<string, string | null> = {}
    if (only) {
      onlySet = {}
      for (var q = 0; q < only.length; q++) onlySet[only[q]] = true
      for (var hb = 0; hb < only.length && hb < 500; hb++) hashedBefore[only[hb]] = await contentHash(deps.path.join(root, only[hb]))
    }
    var pathspec: string[] = only ? ['--'].concat(only) : []
    // An uncommitted change to a file that holds keys stays, whatever git tracks: only what is committed rides.
    var keyEdits: string[] = []
    if (head && bundleOpts.whole && !(only && !only.length)) {
      keyEdits = text(await run(['git', 'diff', '--name-only', '--no-renames', '-z', 'HEAD'].concat(pathspec), { cwd: root, git: true, env: only ? { GIT_LITERAL_PATHSPECS: '1' } : undefined })).split('\u0000').filter(Boolean).filter(staysAsSecret)
      keyEdits.forEach(function (n) { stays.add('secret', n) })
      if (keyEdits.length && only) pathspec = ['--'].concat(only.filter(function (n) { return keyEdits.indexOf(n) < 0 }))
      else if (keyEdits.length) pathspec = ['--', '.'].concat(keyEdits.map(function (n) { return ':(exclude,literal)' + n }))
    }
    var noPatch = !!only && pathspec.length < 2
    if (!head) meta.noCommits = true
    // Only an identity the repository itself sets (its own config, or an includeIf
    // for its directory): the identity git uses outside any repository belongs to
    // this machine, and the target machine has its own.
    var idName = text(await git(root, ['config', '--get', 'user.name']))
    var idEmail = text(await git(root, ['config', '--get', 'user.email']))
    var hostName = text(await git('/', ['config', '--get', 'user.name']))
    var hostEmail = text(await git('/', ['config', '--get', 'user.email']))
    // Field by field: a repository that sets only its email keeps the target's own name.
    if (idName && idName !== hostName) meta.identity = { name: idName }
    if (idEmail && idEmail !== hostEmail) meta.identity = Object.assign(meta.identity || {}, { email: idEmail })
    if (bundleOpts.published && from && !headOnRemote) {
      // A checkout others share, set up elsewhere without its commits: at the newest one a remote has.
      // Nothing rides here, so a branch last seen there counts (the target can ask for a commit by its id):
      // else the session would start without commits the remote most likely has.
      var pub = await within(from.dir, head!, from.likely) ? head : await publishedBase(root, from.likely)
      if (pub) {
        meta.unpublished = Number(text(await git(root, ['rev-list', '--count', pub + '..HEAD']))) || 0
        meta.head = pub
        meta.headOnRemote = true
        return meta
      }
    }

    if (head && bundleOpts.whole && !noPatch) {
      var changedNames = text(await run(['git', 'diff', '--name-only', '-z', '--ignore-submodules=dirty', 'HEAD'].concat(pathspec), { cwd: root, git: true, env: only ? { GIT_LITERAL_PATHSPECS: '1' } : undefined })).split('\u0000').filter(Boolean)
      if (changedNames.length) meta.changedFiles = { count: changedNames.length, sample: changedNames.slice(0, 8) }
    }
    if (head && !bundleOpts.look) {
      var patchPath = deps.path.join(outDir, 'changes.patch')
      var d = noPatch
        ? { code: 0, outBytes: 0, timedOut: false, stderr: '' }
        : await git(root, ['diff', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/']
          // Only the commit a submodule is at: what changed inside it rides as its own (meta.inner).
          .concat(bundleOpts.whole ? ['--ignore-submodules=dirty'] : [], ['HEAD'], pathspec), {
          outFile: patchPath, env: only ? { GIT_LITERAL_PATHSPECS: '1' } : undefined,
        })
      if (d.code !== 0) throw fail('git_failed', 'git diff: ' + (d.timedOut ? 'timed out' : lastLine(d.stderr)))
      if (d.outBytes > 0) written.push('changes.patch')
      else await deps.fs.promises.unlink(patchPath).catch(function () { /* already gone */ })
    }

    var u = await untrackedFiles(root, !head)
    if (onlySet) {
      var set = onlySet
      var changed = text(await git(root, ['diff', '--name-only', '-z', 'HEAD'])).split('\u0000').filter(Boolean)
      var leftTracked = changed.filter(function (n) { return !set[n] })
      var leftUntracked = u.files.filter(function (n) { return !set[n] })
      meta.limited = {
        paths: only!.length, leftOutTracked: leftTracked.length, leftOutUntracked: leftUntracked.length,
        leftOut: leftTracked.concat(leftUntracked).slice(0, 20),
      }
      if (bundleOpts.whole) await nameIgnoredOwn(root, only!, changed.concat(u.files), stays)
      u = { files: u.files.filter(function (n) { return set[n] }), bytes: 0, nested: u.nested, sizes: u.sizes }
      for (var w = 0; w < u.files.length; w++) u.bytes += u.sizes[u.files[w]] || 0
    }
    var anyUntracked = u.files.length > 0
    var untracked: PackUntracked = { count: u.files.length, bytes: u.bytes, skipped: [] }
    if (u.nested.length) untracked.nestedRepos = u.nested
    if (bundleOpts.whole && u.files.length) {
      // What is no key rides, the smallest first, up to the cap; the rest is named.
      var open = u.files.filter(function (n) { return !staysAsSecret(n) })
      var fits = fit(open.map(function (n) { return { name: n, size: u.sizes[n] || 0 } }), maxUntracked)
      var stayed = u.files.filter(function (n) { return staysAsSecret(n) })
      stayed.forEach(function (n) { stays.add('secret', n) })
      fits.stay.forEach(function (f) { stays.add('large', f.name, f.size); stayed.push(f.name) })
      if (stayed.length) meta.stayedFiles = stayed.slice(0, 5000)
      if (fits.stay.length) { untracked.skipped = fits.stay.slice(0, SKIPPED_CAP).map(function (f) { return f.name }); untracked.skippedCount = fits.stay.length }
      var riding: Record<string, boolean> = {}
      fits.ride.forEach(function (f) { riding[f.name] = true })
      u.files = u.files.filter(function (n) { return riding[n] })
      untracked.count = u.files.length
      untracked.bytes = fits.ride.reduce(function (sum, f) { return sum + f.size }, 0)
      if (u.files.length && !bundleOpts.look) {
        await tarList(root, deps.path.join(outDir, 'untracked.tgz'), u.files)
        written.push('untracked.tgz')
      }
    } else if (u.files.length && u.bytes > maxUntracked) {
      untracked.skipped = u.files.slice(0, SKIPPED_CAP)
      untracked.skippedCount = u.files.length
    } else if (u.files.length) {
      await tarList(root, deps.path.join(outDir, 'untracked.tgz'), u.files)
      written.push('untracked.tgz')
    }
    meta.untracked = untracked
    if (onlySet && meta.limited && !bundleOpts.look) {
      // Only what really rode (in the patch, or in untracked.tgz) may ever be cleared: an ignored
      // file, or untracked files past the size cap, stay where they are.
      var rode = changed!.filter(function (n) { return onlySet![n] && keyEdits.indexOf(n) < 0 })
      if (written.indexOf('untracked.tgz') >= 0) rode = rode.concat(u.files)
      meta.limited.files = await packedFiles(root, rode, !!head, hashedBefore, ownBefore)
    }
    if (!onlySet && head && !bundleOpts.look) meta.print = await workPrint(root, outDir)
    if (onlySet && head && branch) {
      var ahead0 = await aheadOfDefault(root, branch)
      if (ahead0) meta.branchAhead = ahead0
    }
    meta.dirty = onlySet ? written.indexOf('changes.patch') >= 0 || !!meta.changedFiles || anyUntracked : !!tracked || anyUntracked
    if (bundleOpts.whole && !onlySet) {
      await nameIgnored(root, stays)
      meta.inner = (await submodules(root)).map(function (p) { return { path: p, submodule: true as const } })
        .concat(u.nested.map(function (p) { return { path: p.replace(/\/+$/, '') } }) as never[])
      if (head) {
        var pr2 = await moveRefs.packRefs({ root: root, outDir: outDir, head: head, branch: branch, maxBytes: maxUntracked, remoteTips: from && from.tips, ofCheckoutHere: !!(from && from.deep), stays: stays, look: bundleOpts.look })
        if (pr2.refs) meta.refs = pr2.refs
        if (pr2.sharedRefs) meta.sharedRefs = pr2.sharedRefs
        if (pr2.file) written.push(pr2.file)
      }
    }
    if (bundleOpts.whole) meta.stays = stays.list()

    // `noBundle` ('task-move-base-v1'): what it is and its own files only, never its commits. A
    // probe (`noFullBundle`) of a repository no other host can clone bundles only from a commit the
    // target holds, never the whole history.
    var near = head && !headOnRemote && !bundleOpts.noBundle && bundleOpts.haves.length ? await nearestHave(root, bundleOpts.haves, bundleOpts.startedAt) : null
    if (head && !headOnRemote && !bundleOpts.noBundle && !(noFullBundle && !from && !near)) {
      var fromTarget = false
      // A remote no other host can reach is no base: the bundle then carries every commit.
      var base = from ? await publishedBase(root, from.tips) : null
      // A commit the target holds is the better base when fewer commits follow it (2026-11-12: this
      // host's main reaches no remote as the same commits, so a base from the remote was 2,240
      // commits back while the target's checkout, which follows this host's main, held all but a few).
      if (near) {
        var viaBase = base ? Number(text(await git(root, ['rev-list', '--count', 'HEAD', '^' + base]))) : Infinity
        if (!(viaBase <= near.ahead)) { base = near.sha; fromTarget = true }
      }
      if (fromTarget && near && near.ahead === 0) {
        // The target holds HEAD itself: nothing to bundle (git refuses an empty bundle).
        meta.bundle = { base: base!, from: 'target' as const }
        meta.ahead = 0
        return meta
      }
      if (bundleOpts.look) {
        meta.ahead = Number(text(await git(root, ['rev-list', '--count', 'HEAD'].concat(base ? ['^' + base] : [])))) || 0
        return meta
      }
      var args = ['bundle', 'create', deps.path.join(outDir, 'repo.bundle')]
      if (base) args.push('^' + base)
      args.push('HEAD')
      if (branch) args.push('refs/heads/' + branch)
      var b = await git(root, args, { timeoutMs: await bundleMs(root, bundleOpts.startedAt) })
      if (b.code !== 0) throw fail('git_failed', 'git bundle: ' + (b.timedOut ? 'timed out' : lastLine(b.stderr)))
      written.push('repo.bundle')
      meta.bundle = !base ? {} : fromTarget ? { base: base, from: 'target' as const } : { base: base }
      var ahead = Number(text(await git(root, ['rev-list', '--count', 'HEAD'].concat(base ? ['^' + base] : []))))
      if (isFinite(ahead)) meta.ahead = ahead
    }
    return meta
  }

  /** Files a list names that git ignores: they cannot ride as untracked files, so they are named. */
  async function nameIgnoredOwn(root: string, only: string[], known: string[], stays: StayList): Promise<void> {
    var seen: Record<string, boolean> = {}
    known.forEach(function (n) { seen[n] = true })
    var rest = only.filter(function (n) { return !seen[n] })
    if (!rest.length) return
    var r = await run(['git', 'check-ignore', '-z', '--stdin'], { cwd: root, git: true, input: rest.join('\u0000') + '\u0000' })
    r.stdout.toString('utf8').split('\u0000').filter(Boolean).forEach(function (n) { stays.add(staysAsSecret(n) ? 'secret' : 'ignored', n) })
  }

  /** What git ignores here, the outermost folder of each, and why it stays. */
  async function nameIgnored(root: string, stays: StayList): Promise<void> {
    var r = await git(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])
    if (r.code !== 0) { stays.add('failed', 'what git ignores', undefined, 'it could not be listed: ' + (r.timedOut ? 'timed out' : lastLine(r.stderr))); return }
    var names = r.stdout.toString('utf8').split('\u0000').filter(Boolean)
    // A folder that also holds tracked files is not ignored itself, though git names it on the way.
    for (var i = 0; i < names.length; i++) {
      if (names[i].charAt(names[i].length - 1) === '/' && i + 1 < names.length && names[i + 1].indexOf(names[i]) === 0) continue
      stays.add(ignoredWhy(names[i]), names[i])
    }
  }

  /** The submodules checked out here (one never set up is as empty there). */
  async function submodules(root: string): Promise<string[]> {
    var r = await git(root, ['ls-files', '-z', '--stage'])
    var paths = r.stdout.toString('utf8').split('\u0000').filter(function (l) { return l.indexOf('160000 ') === 0 }).map(function (l) { return l.slice(l.indexOf('\t') + 1) })
    var there = await Promise.all(paths.map(function (p) { return deps.fs.promises.lstat(deps.path.join(root, p, '.git')).then(function () { return true }, function () { return false }) }))
    return paths.filter(function (_p, i) { return there[i] })
  }

  /** `whole`: the folder with everything that is not made again, not a repository and not a key; past the cap, the files that fit. */
  async function packDirWhole(cwd: string, outDir: string, maxTar: number, written: string[], exclude: string[], look: boolean): Promise<PackMeta> {
    var root = await deps.fs.promises.realpath(cwd).then(function (p) { return p }, function () { return cwd })
    var stays = stayList()
    var walk = await walkFolder({ fs: deps.fs, path: deps.path, root: root, skip: exclude, stays: stays })
    var meta: PackMeta = { kind: 'dir', root: root, relCwd: '', createdAt: '', inner: walk.repos.map(function (p) { return { path: p } }) }
    var sum = function (l: Array<{ size: number }>) { return l.reduce(function (n, f) { return n + f.size }, 0) }
    var riding = walk.files
    var tarPath = deps.path.join(outDir, 'workspace.tgz')
    var over = false
    // By the files' own sizes for a look: an archive of them may be smaller, and then more of them ride.
    if (look) over = sum(riding) > maxTar
    else if (riding.length || walk.empty.length) {
      var r = await tarOf(root, tarPath, riding.map(function (f) { return f.name }).concat(walk.empty), maxTar)
      if (r.overLimit) { over = true; meta.tarBytes = r.outBytes; await deps.fs.promises.unlink(tarPath).catch(function () { /* already gone */ }) }
      else if (r.warning) { meta.tarWarning = r.warning; stays.add('failed', r.warning, undefined, 'it changed or went away while it was packed') }
    }
    if (over) {
      var fits = fit(riding, maxTar)
      fits.stay.forEach(function (f) { stays.add('large', f.name, f.size) })
      riding = fits.ride
      if (riding.length && !look) await tarOf(root, tarPath, riding.map(function (f) { return f.name }).concat(walk.empty), 0)
      if (!riding.length) meta.tooLarge = true
    }
    meta.folder = { count: riding.length, bytes: sum(riding), sample: riding.slice(0, 8).map(function (f) { return f.name }) }
    meta.stays = stays.list()
    if (look || meta.tooLarge || !(riding.length || walk.empty.length)) return meta
    meta.tarBytes = (await deps.fs.promises.stat(tarPath)).size
    written.push('workspace.tgz')
    return meta
  }

  async function packDir(cwd: string, outDir: string, maxTar: number, written: string[], exclude: string[]): Promise<PackMeta> {
    var root = await deps.fs.promises.realpath(cwd).then(function (p) { return p }, function () { return cwd })
    var meta: PackMeta = { kind: 'dir', root: root, relCwd: '', createdAt: '' }
    var tarPath = deps.path.join(outDir, 'workspace.tgz')
    var argv = ['tar', '-cz', '-f', '-']
    DIR_EXCLUDES.forEach(function (x) { argv.push('--exclude=' + x) })
    // Anchored to the root: a repository of this folder rides in its own pack.
    exclude.forEach(function (x) { argv.push('--exclude=./' + x) })
    argv.push('.')
    var r = await run(argv, { cwd: root, outFile: tarPath, maxOut: maxTar, timeoutMs: TAR_MS })
    if (r.overLimit) {
      await deps.fs.promises.unlink(tarPath).catch(function () { /* already gone */ })
      meta.tooLarge = true
      meta.tarBytes = r.outBytes
      return meta
    }
    // Exit 1 is "some file changed or could not be read": the archive holds the rest.
    if (r.code !== 0 && r.code !== 1) {
      await deps.fs.promises.unlink(tarPath).catch(function () { /* already gone */ })
      throw fail('tar_failed', 'tar: ' + (r.timedOut ? 'timed out' : lastLine(r.stderr)))
    }
    if (r.code === 1) meta.tarWarning = lastLine(r.stderr) || 'tar exited with code 1'
    meta.tarBytes = r.outBytes
    written.push('workspace.tgz')
    return meta
  }

  /** Only the files of `only` that are still there as plain files, never one of the packs themselves. `whole`: past the cap, the ones that fit. */
  async function packOwn(cwd: string, outDir: string, maxTar: number, written: string[], only: string[], whole: boolean, look: boolean): Promise<PackMeta> {
    var root = await deps.fs.promises.realpath(cwd).then(function (p) { return p }, function () { return cwd })
    var realOut = await realOrNearest(outDir)
    var own: string[] = []
    var sized: Array<{ name: string; size: number }> = []
    var gone: string[] = []
    var stays = stayList()
    var bytes = 0
    for (var i = 0; i < only.length; i++) {
      var abs = deps.path.join(root, only[i])
      if (inside(abs, realOut) || inside(abs, outDir)) continue
      var st = await deps.fs.promises.lstat(abs).then(function (x) { return x }, function () { return null })
      if (!st || !st.isFile()) { gone.push(only[i]); continue }
      if (whole && staysAsSecret(only[i])) { stays.add('secret', only[i]); continue }
      own.push(only[i])
      sized.push({ name: only[i], size: st.size })
      bytes += st.size
    }
    if (whole && bytes > maxTar) {
      var fits: Record<string, boolean> = {}
      var parts = fit(sized, maxTar)
      parts.ride.forEach(function (f) { fits[f.name] = true })
      parts.stay.forEach(function (f) { stays.add('large', f.name, f.size); bytes -= f.size })
      own = own.filter(function (n) { return fits[n] })
    }
    var meta: PackMeta = { kind: 'dir', root: root, relCwd: '', createdAt: '', own: own, tarBytes: bytes }
    if (whole) { meta.stays = stays.list(); meta.gone = gone }
    if (bytes > maxTar) meta.tooLarge = true
    else if (own.length && !look) {
      await tarList(root, deps.path.join(outDir, 'workspace.tgz'), own)
      written.push('workspace.tgz')
    }
    return meta
  }

  /**
   * What a task directory holds ('task-move-v1', `transfer.scan`): every git
   * repository in it (a folder holding `.git`, a worktree's file included), never
   * looked into, and the files outside them. Dependency and build folders are
   * skipped, symlinks are not followed, the walk stops at maxDepth (4) and 20000
   * entries.
   */
  async function scan(cmd: Record<string, unknown>): Promise<ScanReply> {
    var dir = localPath(cmd.dir, 'dir')
    var maxDepth = Math.min(posInt(cmd.maxDepth, 4), 8)
    var out: ScanReply = { dir: dir, exists: false, repos: [], loose: { count: 0, bytes: 0, sample: [] } }
    var st = await deps.fs.promises.stat(dir).then(function (s) { return s }, function () { return null })
    if (!st || !st.isDirectory()) return out
    out.exists = true
    var seen = 0
    async function walk(abs: string, rel: string, depth: number): Promise<void> {
      if (seen > 20000) return
      var names: string[] = await deps.fs.promises.readdir(abs).then(function (n) { return n as string[] }, function () { return [] as string[] })
      if (names.indexOf('.git') >= 0) {
        out.repos.push({ root: abs, rel: rel })
        return
      }
      for (var i = 0; i < names.length; i++) {
        if (++seen > 20000) return
        var name = names[i]
        var childAbs = deps.path.join(abs, name)
        var childRel = rel ? rel + '/' + name : name
        var cst = await deps.fs.promises.lstat(childAbs).then(function (s) { return s }, function () { return null })
        if (!cst || cst.isSymbolicLink()) continue
        if (cst.isDirectory()) {
          if (DIR_EXCLUDES.indexOf(name) >= 0 || depth >= maxDepth) continue
          await walk(childAbs, childRel, depth + 1)
        } else if (cst.isFile()) {
          out.loose.count++
          out.loose.bytes += cst.size
          if (out.loose.sample.length < 20) out.loose.sample.push(childRel)
        }
      }
    }
    await walk(dir, '', 0)
    return out
  }

  /** The folder is missing or empty (a clone may go there). */
  async function emptyOrMissing(dir: string): Promise<boolean> {
    var names = await deps.fs.promises.readdir(dir).then(function (n) { return n as string[] }, function (e: NodeJS.ErrnoException) { return e && e.code === 'ENOENT' ? [] : null })
    return !!names && names.length === 0
  }

  function stepFail(step: string, r: RunResult, steps: string[], dest: string): Error {
    var e = fail('apply_failed', step + ': ' + (r.timedOut ? 'timed out' : lastLine(r.stderr) || 'exit ' + r.code)) as Error & { data?: Record<string, unknown> }
    e.data = { step: step, steps: steps, dest: dest }
    return e
  }

  /**
   * Set a pack up as a working checkout at `dest` on this host ('task-move-v1',
   * `transfer.apply {dest, bundleDir, cloneFrom?, url?}`), the same steps the
   * instructions of workspace.ts name, run here so a move needs no session to do it:
   * a plain folder's workspace.tgz unpacks into dest; a repository is cloned into an
   * empty dest (`--shared` from `cloneFrom`, a checkout of it on this host, else from
   * `url`), its commits fetched from repo.bundle (from the remote too when the bundle
   * needs a base the clone lacks), the branch checked out at the packed commit, the
   * source's own identity set, changes.patch applied unstaged and untracked.tgz
   * unpacked. A failed step answers `apply_failed` with the step and what was done.
   */
  async function apply(cmd: Record<string, unknown>): Promise<ApplyReply> {
    var dest = localPath(cmd.dest, 'dest')
    var bundleDir = localPath(cmd.bundleDir, 'bundleDir')
    var meta = JSON.parse(await deps.fs.promises.readFile(deps.path.join(bundleDir, 'meta.json'), 'utf8')) as PackMeta
    var has = async function (name: string) {
      return deps.fs.promises.stat(deps.path.join(bundleDir, name)).then(function (s) { return s.isFile() }, function () { return false })
    }
    var steps: string[] = []
    if (inside(dest, bundleDir) || inside(bundleDir, dest)) throw fail('bad_request', 'dest and bundleDir must not hold each other')
    if (meta.kind === 'dir') {
      // A folder cut at the size cap carried nothing: an empty copy would read as moved.
      if (meta.tooLarge) throw fail('too_large', 'the folder was too large to copy (' + (meta.tarBytes || 0) + ' bytes and more)')
      await deps.fs.promises.mkdir(dest, { recursive: true })
      if (await has('workspace.tgz')) {
        var x = await run(['tar', '-xzf', deps.path.join(bundleDir, 'workspace.tgz'), '--no-same-owner', '-C', dest], { cwd: dest, timeoutMs: TAR_MS })
        if (x.code !== 0) throw stepFail('unpack', x, steps, dest)
        steps.push('unpacked workspace.tgz')
      }
      return { dest: dest, kind: 'dir', steps: steps }
    }
    // A move back ('task-move-into-v1'): the work returns into the copy it left, never over a change made since.
    if (cmd.into === true) return applyInto(cmd, meta, dest, bundleDir, has, steps)
    if (!(await emptyOrMissing(dest))) throw fail('dest_not_empty', 'dest is not an empty folder: ' + dest)
    // Only what this apply made is removed when it fails: dest was missing or empty here.
    var existed = await deps.fs.promises.stat(dest).then(function () { return true }, function () { return false })
    try {
      return await applyGit(cmd, meta, dest, bundleDir, has, steps)
    } catch (err) {
      await removeTree(dest, { fs: deps.fs }).catch(function () { /* none */ })
      if (existed) await deps.fs.promises.mkdir(dest, { recursive: true }).catch(function () { /* none */ })
      var data = (err as { data?: Record<string, unknown> }).data
      if (data) data.removed = true
      throw err
    }
  }

  /**
   * `transfer.apply {dest, bundleDir, into: true}` ('task-move-into-v1'): set a repository's pack
   * up IN the existing checkout at `dest`, the copy this work left when it moved away, so a move
   * back continues in the task's own folder instead of a second copy beside it. Only when
   * nothing changed there since: dest is a repository's top folder with no uncommitted or
   * untracked file, and its HEAD is an ancestor of the packed commit (the bundle's commits are
   * fetched first). Then the branch is checked out at the packed commit, and the changes and
   * untracked files are applied as a fresh apply does. A check that fails answers `dest_changed`
   * (or `dest_not_repo`) having changed nothing but fetched objects; a later step that fails puts
   * HEAD, the branch and the tree back as they were. The caller then sets the work up in a new
   * folder.
   */
  /**
   * What a checkout's uncommitted and untracked files are, as one hash: the diff against HEAD,
   * then each untracked file's path, size and modification time. Read in the same way when its
   * work is packed to move away and when that work comes back, so equal prints mean nothing in
   * the copy changed in between. `scratch` is a folder outside the checkout for the diff.
   */
  async function workPrint(root: string, scratch: string): Promise<string> {
    var tmp = deps.path.join(scratch, '.walnut-print-' + now() + '-' + Math.random().toString(36).slice(2) + '.patch')
    var h = deps.crypto.createHash('sha256')
    try {
      var d = await git(root, ['diff', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', 'HEAD'], { outFile: tmp })
      if (d.code !== 0) throw fail('git_failed', 'git diff: ' + (d.timedOut ? 'timed out' : lastLine(d.stderr)))
      h.update('diff:' + ((d.outBytes > 0 ? await sha256File(tmp) : '') || '') + '\n')
    } finally {
      await deps.fs.promises.unlink(tmp).catch(function () { /* none */ })
    }
    var u = await untrackedFiles(root, false)
    var names = u.files.slice().sort()
    for (var i = 0; i < names.length; i++) {
      var st = await deps.fs.promises.lstat(deps.path.join(root, names[i])).then(function (x) { return x }, function () { return null })
      h.update(names[i] + '\u0000' + (st ? st.size + ':' + Math.floor(st.mtimeMs) : '-') + '\n')
    }
    return h.digest('hex')
  }

  async function applyInto(
    cmd: Record<string, unknown>, meta: PackMeta, dest: string, bundleDir: string, has: (name: string) => Promise<boolean>, steps: string[],
  ): Promise<ApplyReply> {
    var CLONE_MS = 10 * 60000
    if (meta.kind !== 'git' || meta.noCommits || !meta.head) throw fail('dest_not_repo', 'only a repository with commits returns into a checkout')
    var top = text(await git(dest, ['rev-parse', '--show-toplevel']))
    var realDest = await deps.fs.promises.realpath(dest).then(function (p) { return p }, function () { return dest })
    if (!top || deps.path.resolve(top) !== realDest) throw fail('dest_not_repo', dest + ' is not the top folder of a repository')
    var dirty = await git(dest, ['status', '--porcelain', '--untracked-files=all'])
    if (dirty.code !== 0) throw stepFail('read the checkout', dirty, steps, dest)
    var origHead = text(await git(dest, ['rev-parse', '-q', '--verify', 'HEAD']))
    if (!origHead) throw fail('dest_changed', dest + ' has no commit checked out')
    var origBranch = text(await git(dest, ['symbolic-ref', '-q', '--short', 'HEAD']))
    // What the copy held when its work left (the outbound pack's head and print): uncommitted
    // files are no change when they are exactly those. They are set aside as a stash, never lost.
    var expect = cmd.expect && typeof cmd.expect === 'object' ? cmd.expect as { head?: unknown; print?: unknown; stayed?: unknown } : null
    // Files that stayed here when the work left (keys, files past the cap): it never brings them back,
    // so nothing below sets them aside or removes them.
    var stayedHere = relList(expect && expect.stayed, 'expect.stayed') || []
    var butStayed = stayedHere.length ? ['--', '.'].concat(stayedHere.map(function (n) { return ':(exclude,literal)' + n })) : []
    var topStash = async function () { return text(await git(dest, ['rev-parse', '-q', '--verify', 'refs/stash'])) }
    var stashed = ''
    if (dirty.stdout.toString('utf8').trim()) {
      if (!expect || typeof expect.head !== 'string' || typeof expect.print !== 'string') throw fail('dest_changed', dest + ' has uncommitted or untracked files')
      if (expect.head !== origHead) throw fail('dest_changed', dest + ' moved on since the work left it (HEAD ' + origHead.slice(0, 12) + ')')
      if ((await workPrint(dest, bundleDir)) !== expect.print) throw fail('dest_changed', dest + ': its uncommitted or untracked files changed since the work left it')
      var stashBefore = await topStash()
      // A repository inside is listed as one name with a slash: it is its own, and never set aside.
      var open = dirty.stdout.toString('utf8').split('\n').some(function (l) { return !!l.trim() && !/^\?\? .*\/"?$/.test(l) })
      var sp = !open ? dirty : await git(dest, ['stash', 'push', '-q', '--include-untracked', '-m', SET_ASIDE].concat(butStayed))
      if (sp.code !== 0) throw stepFail('set the old uncommitted files aside', sp, steps, dest)
      // Nothing but the files that stay: git made no stash, and the newest one is the user's own.
      var stashAfter = await topStash()
      if (stashAfter !== stashBefore) {
        stashed = stashAfter
        steps.push('set the uncommitted files it held when the work left aside (git stash list)')
      }
    }
    var unstash = async function () {
      if (stashed && await topStash() === stashed) await git(dest, ['stash', 'pop', '-q'])
      stashed = ''
    }
    // What lies here untracked now was here before the work came: a set-up that fails never removes it.
    var othersHere = async function () {
      var lo = await git(dest, ['ls-files', '-z', '--others', '--exclude-standard'])
      // No list is not an empty one: everything here would then read as brought by this set-up.
      if (lo.code !== 0) throw stepFail('list the untracked files', lo, steps, dest)
      return lo.stdout.toString('utf8').split('\u0000').filter(Boolean)
    }
    var before: Record<string, boolean> = {}
    try { (await othersHere()).forEach(function (n) { before[n] = true }) } catch (err) {
      await unstash().catch(function () { /* the listing's error is the one to report */ })
      throw err
    }
    var headRef = meta.head
    try {
      if (await has('repo.bundle')) {
        var refspec = meta.branch ? '+refs/heads/' + meta.branch + ':refs/walnut-move/head' : '+HEAD:refs/walnut-move/head'
        var fb = await git(dest, ['fetch', '-q', '--no-tags', deps.path.join(bundleDir, 'repo.bundle'), refspec], { timeoutMs: CLONE_MS })
        if (fb.code !== 0) throw fail('dest_changed', dest + ' lacks the commits the moved work builds on (' + (lastLine(fb.stderr) || 'exit ' + fb.code) + ')')
        steps.push('fetched the commits no remote has')
      }
      // A head some remote has (pushed while away) travels with no bundle: fetch it from there.
      var froms = ['origin']
      if (typeof cmd.url === 'string' && cmd.url && cmd.url.charAt(0) !== '-' && !/[\s\u0000]/.test(cmd.url)) froms.push(String(cmd.url))
      for (var fi = 0; fi < froms.length && (await git(dest, ['cat-file', '-e', headRef + '^{commit}'])).code !== 0; fi++) {
        var fr = await git(dest, ['fetch', '-q', '--no-tags', froms[fi], meta.branch ? '+refs/heads/' + meta.branch + ':refs/walnut-move/head' : '+HEAD:refs/walnut-move/head'], { timeoutMs: CLONE_MS })
        if (fr.code === 0) steps.push('fetched the moved commits from ' + (fi === 0 ? 'its remote' : froms[fi]))
      }
      await git(dest, ['update-ref', '-d', 'refs/walnut-move/head'])
      if ((await git(dest, ['cat-file', '-e', headRef + '^{commit}'])).code !== 0) throw fail('dest_changed', dest + ' lacks commit ' + headRef)
      if ((await git(dest, ['merge-base', '--is-ancestor', origHead, headRef])).code !== 0) {
        throw fail('dest_changed', dest + ' moved on since the work left it (its ' + origHead.slice(0, 12) + ' is not in the moved history)')
      }
      // The branch the work is on, when the copy holds it elsewhere than HEAD: a commit made
      // there since (it is not in the moved history) would be lost to the checkout -B below.
      var branchBefore = meta.branch ? text(await git(dest, ['rev-parse', '-q', '--verify', 'refs/heads/' + meta.branch])) : ''
      if (branchBefore && (await git(dest, ['merge-base', '--is-ancestor', branchBefore, headRef])).code !== 0) {
        throw fail('dest_changed', dest + ': its branch ' + meta.branch + ' moved on since the work left it (' + branchBefore.slice(0, 12) + ' is not in the moved history)')
      }
    } catch (err) {
      await unstash().catch(function () { /* reported by the caller's error */ })
      throw err
    }
    var putBack = async function () {
      await git(dest, ['checkout', '-q', '-f', origBranch || origHead])
      if (meta.branch && meta.branch !== origBranch) {
        if (branchBefore) await git(dest, ['update-ref', 'refs/heads/' + meta.branch, branchBefore])
        else await git(dest, ['branch', '-q', '-D', meta.branch])
      }
      if (origBranch) await git(dest, ['reset', '-q', '--hard', origHead])
      // By name: `git clean -d` with an excluded path in a folder of new files removes the whole folder.
      var brought = (await othersHere().catch(function () { return [] as string[] })).filter(function (n) { return !before[n] && n.charAt(n.length - 1) !== '/' })
      for (var bi = 0; bi < brought.length; bi++) {
        await deps.fs.promises.unlink(deps.path.join(dest, brought[bi])).catch(function () { /* gone */ })
        for (var up = deps.path.dirname(brought[bi]); up !== '.'; up = deps.path.dirname(up)) {
          if (!await deps.fs.promises.rmdir(deps.path.join(dest, up)).then(function () { return true }, function () { return false })) break
        }
      }
      await unstash()
    }
    try {
      var co = meta.branch
        ? await git(dest, ['checkout', '-q', '-B', meta.branch, headRef])
        : await git(dest, ['checkout', '-q', '--detach', headRef])
      if (co.code !== 0) throw stepFail('check out', co, steps, dest)
      steps.push('checked out ' + (meta.branch || headRef.slice(0, 12)) + ' at ' + headRef.slice(0, 12) + ' in the existing checkout')
      var patched = false
      if (await has('changes.patch')) {
        var patch = deps.path.join(bundleDir, 'changes.patch')
        var ap = await git(dest, ['apply', '--binary', '--whitespace=nowarn', patch])
        if (ap.code !== 0) {
          ap = await git(dest, ['apply', '--3way', '--binary', '--whitespace=nowarn', patch])
          if (ap.code === 0) await git(dest, ['reset', '-q'])
        }
        if (ap.code !== 0) throw stepFail('apply the uncommitted changes', ap, steps, dest)
        patched = true
        steps.push('applied the uncommitted changes')
      }
      var untracked = 0
      if (await has('untracked.tgz')) {
        // Never over a file the copy holds (an ignored one, say): the work then goes to a new folder.
        var lt = await run(['tar', '-tzf', deps.path.join(bundleDir, 'untracked.tgz')], { cwd: dest, timeoutMs: TAR_MS })
        if (lt.code !== 0) throw stepFail('read the untracked files', lt, steps, dest)
        var entries = lt.stdout.toString('utf8').split('\n')
        for (var ei = 0; ei < entries.length; ei++) {
          var en = entries[ei].replace(/^\.\//, '')
          if (!en || en.charAt(en.length - 1) === '/') continue
          var clash = await deps.fs.promises.lstat(deps.path.join(dest, en)).then(function () { return true }, function () { return false })
          if (clash) throw fail('dest_changed', dest + ' already holds ' + en + ', which the moved work brings as an untracked file')
        }
        var ux = await run(['tar', '-xzf', deps.path.join(bundleDir, 'untracked.tgz'), '--no-same-owner', '-C', dest], { cwd: dest, timeoutMs: TAR_MS })
        if (ux.code !== 0) throw stepFail('unpack the untracked files', ux, steps, dest)
        untracked = meta.untracked ? meta.untracked.count : 0
        steps.push('unpacked ' + untracked + ' untracked file' + (untracked === 1 ? '' : 's'))
      }
      var nowHead = text(await git(dest, ['rev-parse', '-q', '--verify', 'HEAD'])) || null
      if (nowHead !== headRef) throw fail('apply_failed', 'check: HEAD is ' + nowHead + ', the source was at ' + headRef)
      var movedRefs = await refsOf(meta, dest, bundleDir, false, async function () { return (await git(dest, ['fetch', '-q', 'origin'], { timeoutMs: CLONE_MS })).code === 0 }, CLONE_MS, steps)
      return { ...(movedRefs ? { refs: movedRefs } : {}), dest: dest, kind: 'git', head: nowHead, branch: meta.branch || null, steps: steps, untracked: untracked, patched: patched, into: true, setAside: !!stashed }
    } catch (err) {
      await putBack().catch(function () { /* reported below */ })
      var data = (err as { data?: Record<string, unknown> }).data
      if (data) data.putBack = true
      throw err
    }
  }

  async function refsOf(meta: PackMeta, dest: string, bundleDir: string, fresh: boolean, fetchRemote: () => Promise<boolean>, timeoutMs: number, steps: string[]): Promise<SetUpRefs | undefined> {
    if (!meta.refs) return undefined
    // The checkout itself is set up: a branch or a stash that could not follow is said, never a reason to undo it.
    var out = await moveRefs.setUpRefs({ dest: dest, bundleDir: bundleDir, refs: meta.refs, current: meta.branch || null, fresh: fresh, fetchRemote: fetchRemote, timeoutMs: timeoutMs })
      .catch(function (err) { return { branches: [], beside: [], stashes: 0, failed: String((err as Error).message || err) } as SetUpRefs })
    steps.push('set up ' + (out.branches.length + out.beside.length) + ' other branches and ' + out.stashes + ' stashes')
    return out
  }

  /** A submodule set up as a clone of its own: its repository's config names it, so git's submodule commands see it. */
  async function joinParent(dest: string, steps: string[]): Promise<void> {
    var up = deps.path.dirname(dest)
    var top = text(await git(up, ['rev-parse', '--show-toplevel']))
    if (!top) return
    var rel = deps.path.relative(top, await deps.fs.promises.realpath(dest).then(function (p) { return p }, function () { return dest }))
    if ((await git(top, ['submodule', '--quiet', 'init', '--', rel])).code === 0) steps.push('named as a submodule of ' + top)
  }

  async function applyGit(
    cmd: Record<string, unknown>, meta: PackMeta, dest: string, bundleDir: string,
    has: (name: string) => Promise<boolean>, steps: string[],
  ): Promise<ApplyReply> {
    var CLONE_MS = posInt(cmd.cloneTimeoutMs, 10 * 60000)
    await deps.fs.promises.mkdir(deps.path.dirname(dest), { recursive: true })
    var cloneFrom = typeof cmd.cloneFrom === 'string' && cmd.cloneFrom ? localPath(cmd.cloneFrom, 'cloneFrom') : null
    var url = typeof cmd.url === 'string' && cmd.url ? String(cmd.url) : ''
    if (url && (url.charAt(0) === '-' || /[\s\u0000]/.test(url))) throw fail('bad_request', 'url is not a repository address')
    var clonedFrom: string | undefined
    if (meta.noCommits) {
      await deps.fs.promises.mkdir(dest, { recursive: true })
      var init = await git(dest, ['init', '-q'])
      if (init.code !== 0) throw stepFail('init', init, steps, dest)
      steps.push('git init')
    } else {
      var cloned: RunResult | null = null
      if (cloneFrom) {
        cloned = await git(deps.path.dirname(dest), ['clone', '-q', '--shared', '--no-checkout', cloneFrom, dest], { timeoutMs: CLONE_MS })
        if (cloned.code === 0) { clonedFrom = cloneFrom; steps.push('cloned --shared from ' + cloneFrom) }
        else await removeTree(dest, { fs: deps.fs }).catch(function () { /* none */ })
      }
      if (!clonedFrom && url) {
        cloned = await git(deps.path.dirname(dest), ['clone', '-q', '--no-checkout', '--', url, dest], { timeoutMs: CLONE_MS })
        if (cloned.code === 0) { clonedFrom = url; steps.push('cloned ' + url) }
      }
      if (!clonedFrom) {
        // A full bundle holds every commit: a repository nothing here can clone (no
        // remote, a remote that is a folder on the old host, a URL this host cannot
        // reach) starts empty and fetches its history from the bundle itself.
        var fullBundle = !!meta.bundle && !meta.bundle.base && (await has('repo.bundle'))
        if (!fullBundle) {
          if (cloned) throw stepFail('clone', cloned, steps, dest)
          throw fail('apply_failed', 'clone: no checkout of this repository on this host and no URL to clone it from')
        }
        await removeTree(dest, { fs: deps.fs }).catch(function () { /* none */ })
        await deps.fs.promises.mkdir(dest, { recursive: true })
        var gi = await git(dest, ['init', '-q'])
        if (gi.code !== 0) throw stepFail('init', gi, steps, dest)
        steps.push('git init: every commit comes from the bundle')
        if (url) {
          var ra = await git(dest, ['remote', 'add', 'origin', url])
          if (ra.code === 0) steps.push('origin set to ' + url)
        }
      }
      // A clone of a checkout here fetches later commits from the real remote.
      if (url && clonedFrom && clonedFrom !== url) {
        var su = await git(dest, ['remote', 'set-url', 'origin', url])
        if (su.code === 0) steps.push('origin set to ' + url)
      }
    }
    var headRef = meta.head || ''
    var fetchedOrigin = false
    var fetchOrigin = async function (): Promise<boolean> {
      if (fetchedOrigin || meta.noCommits) return false
      fetchedOrigin = true
      var f = await git(dest, ['fetch', '-q', 'origin'], { timeoutMs: CLONE_MS })
      if (f.code === 0) steps.push('fetched origin')
      return f.code === 0
    }
    // A commit on no branch of the remote any more (rewritten there) may still be had by its id.
    var fetchCommit = async function (sha: string): Promise<boolean> {
      if ((await git(dest, ['cat-file', '-e', sha + '^{commit}'])).code === 0) return true
      return (await git(dest, ['fetch', '-q', '--no-tags', 'origin', sha], { timeoutMs: CLONE_MS })).code === 0
    }
    if (await has('repo.bundle')) {
      var bundle = deps.path.join(bundleDir, 'repo.bundle')
      var refspec = meta.branch ? '+refs/heads/' + meta.branch + ':refs/walnut-move/head' : '+HEAD:refs/walnut-move/head'
      var fb = await git(dest, ['fetch', '-q', '--no-tags', bundle, refspec], { timeoutMs: CLONE_MS })
      if (fb.code !== 0 && (await fetchOrigin())) fb = await git(dest, ['fetch', '-q', '--no-tags', bundle, refspec], { timeoutMs: CLONE_MS })
      if (fb.code !== 0 && meta.bundle && meta.bundle.base && await fetchCommit(meta.bundle.base)) fb = await git(dest, ['fetch', '-q', '--no-tags', bundle, refspec], { timeoutMs: CLONE_MS })
      if (fb.code !== 0) throw stepFail('fetch the bundle', fb, steps, dest)
      steps.push('fetched the commits no remote has')
    }
    if (headRef) {
      var known = (await git(dest, ['cat-file', '-e', headRef + '^{commit}'])).code === 0
      if (!known && (await fetchOrigin())) known = (await git(dest, ['cat-file', '-e', headRef + '^{commit}'])).code === 0
      if (!known) known = await fetchCommit(headRef)
      if (!known) throw fail('apply_failed', 'check out: commit ' + headRef + ' is not in the clone or its remote')
      var sharing = { timeoutMs: CLONE_MS, env: { WALNUT_CHECKOUT_SHARE: '1' } }
      var checkout = (deps.checkoutArgs || []).concat(['checkout', '-q', '-f'])
      var co = await git(dest, checkout.concat(meta.branch ? ['-B', meta.branch, headRef] : ['--detach', headRef]), sharing)
      if (co.code !== 0) throw stepFail('check out', co, steps, dest)
      await git(dest, ['update-ref', '-d', 'refs/walnut-move/head'])
      steps.push('checked out ' + (meta.branch || headRef.slice(0, 12)) + ' at ' + headRef.slice(0, 12))
      // The branch follows the remote's branch of the same name when there is one.
      if (meta.branch && (await git(dest, ['rev-parse', '-q', '--verify', 'refs/remotes/origin/' + meta.branch])).code === 0) {
        await git(dest, ['branch', '-q', '--set-upstream-to=origin/' + meta.branch, meta.branch])
      }
    }
    if (meta.identity && (meta.identity.name || meta.identity.email)) {
      if (meta.identity.name) await git(dest, ['config', 'user.name', meta.identity.name])
      if (meta.identity.email) await git(dest, ['config', 'user.email', meta.identity.email])
      steps.push('commit identity ' + [meta.identity.name, meta.identity.email].filter(Boolean).join(' '))
    }
    var patched = false
    if (await has('changes.patch')) {
      var patch = deps.path.join(bundleDir, 'changes.patch')
      var ap = await git(dest, ['apply', '--binary', '--whitespace=nowarn', patch])
      if (ap.code !== 0) {
        ap = await git(dest, ['apply', '--3way', '--binary', '--whitespace=nowarn', patch])
        // --3way stages what it applied; the source had these changes unstaged.
        if (ap.code === 0) await git(dest, ['reset', '-q'])
      }
      if (ap.code !== 0) throw stepFail('apply the uncommitted changes', ap, steps, dest)
      patched = true
      steps.push('applied the uncommitted changes')
    }
    var untracked = 0
    if (await has('untracked.tgz')) {
      var ux = await run(['tar', '-xzf', deps.path.join(bundleDir, 'untracked.tgz'), '--no-same-owner', '-C', dest], { cwd: dest, timeoutMs: TAR_MS })
      if (ux.code !== 0) throw stepFail('unpack the untracked files', ux, steps, dest)
      untracked = meta.untracked ? meta.untracked.count : 0
      steps.push('unpacked ' + untracked + ' untracked file' + (untracked === 1 ? '' : 's'))
    }
    var nowHead = text(await git(dest, ['rev-parse', '-q', '--verify', 'HEAD'])) || null
    if (headRef && nowHead !== headRef) throw fail('apply_failed', 'check: HEAD is ' + nowHead + ', the source was at ' + headRef)
    if (cmd.submodule === true) await joinParent(dest, steps)
    var movedRefs = await refsOf(meta, dest, bundleDir, true, fetchOrigin, CLONE_MS, steps)
    return { ...(movedRefs ? { refs: movedRefs } : {}), dest: dest, kind: 'git', head: nowHead, branch: meta.branch || null, clonedFrom: clonedFrom, steps: steps, untracked: untracked, patched: patched }
  }

  /** A path's real name, or that of the nearest folder above it that exists (`look` makes none). */
  async function realOrNearest(p: string): Promise<string> {
    for (var at = p; ; at = deps.path.dirname(at)) {
      var real = await deps.fs.promises.realpath(at).then(function (x) { return x }, function () { return '' })
      if (real || at === deps.path.dirname(at)) return deps.path.join(real || at, deps.path.relative(at, p))
    }
  }

  /** A probe's answer for a folder the packs are written under: what it is, nothing in it read. */
  async function holder(cwd: string, root: string): Promise<PackMeta> {
    var realCwd = await deps.fs.promises.realpath(cwd).then(function (p) { return p }, function () { return cwd })
    var rel = deps.path.relative(root, realCwd)
    return { kind: 'dir', root: root, relCwd: rel.indexOf('..') === 0 || deps.path.isAbsolute(rel) ? '' : rel, createdAt: '', holdsTransfers: true }
  }

  async function pack(cmd: Record<string, unknown>): Promise<PackReply> {
    var startedAt = now()
    var cwd = localPath(cmd.cwd, 'cwd')
    var outDir = localPath(cmd.outDir, 'outDir')
    var st = await deps.fs.promises.stat(cwd).then(function (s) { return s }, function () { return null })
    if (!st || !st.isDirectory()) throw fail('not_found', 'cwd is not a folder: ' + cwd)
    var maxUntracked = posInt(cmd.maxUntrackedBytes, 50 * 1024 * 1024)
    var maxTar = posInt(cmd.maxTarBytes, 200 * 1024 * 1024)
    var whole = cmd.whole === true
    var only = relList(cmd.paths, 'paths')
    var exclude = relList(cmd.exclude, 'exclude') || []
    // A task directory may sit inside a repository (a HOME kept in git): packed as a folder.
    var asked = cmd.asDir === true ? null : await git(cwd, ['rev-parse', '--show-toplevel'])
    // No answer is not "a plain folder": a repository copied as one would lose its history.
    if (asked && asked.timedOut) throw fail('git_failed', 'git did not answer in time about ' + cwd)
    var top = asked ? text(asked) : ''
    var root = top ? deps.path.resolve(top) : await deps.fs.promises.realpath(cwd).then(function (p) { return p }, function () { return cwd })
    // What a move would do, with nothing written (`look`).
    var look = whole && cmd.look === true
    if (!look) await deps.fs.promises.mkdir(outDir, { recursive: true })
    var realOut = await realOrNearest(outDir)
    var probe = !!only && only.length === 0
    var holds = inside(realOut, root) || inside(outDir, root)
    // Named files of a plain folder never sweep the packs in, so they may lie under it.
    if (holds && !probe && !(only && !top)) throw fail('bad_request', 'outDir must lie outside the workspace ' + root)
    for (var i = 0; i < NAMES.length && !look; i++) await deps.fs.promises.unlink(deps.path.join(outDir, NAMES[i])).catch(function () { /* none */ })
    var written: string[] = []
    // `paths: []` of a plain folder asks only what it is (a probe): nothing is archived.
    var ownBefore = cmd.ownBefore && typeof cmd.ownBefore === 'object' ? cmd.ownBefore as Record<string, unknown> : null
    var haves = Array.isArray(cmd.haves) ? cmd.haves.filter(function (h): h is string { return typeof h === 'string' && /^[0-9a-f]{40}$/.test(h) }).slice(0, 64) : []
    var meta = holds && probe ? await holder(cwd, root)
      : top ? await packGit(cwd, root, outDir, maxUntracked, written, only, ownBefore, { noFullBundle: cmd.noFullBundle === true, noBundle: cmd.noBundle === true, haves: haves, startedAt: startedAt, whole: whole, published: cmd.published === true, look: look })
      : probe ? { kind: 'dir' as const, root: root, relCwd: '', createdAt: '' }
      : only ? await packOwn(cwd, outDir, maxTar, written, only, whole, look)
      : whole ? await packDirWhole(cwd, outDir, maxTar, written, exclude, look)
      : await packDir(cwd, outDir, maxTar, written, exclude)
    meta.createdAt = new Date(now()).toISOString()
    if (look) return { outDir: outDir, meta: meta, files: [] }
    await deps.fs.promises.writeFile(deps.path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n')
    written.unshift('meta.json')
    var files: PackFile[] = []
    for (var k = 0; k < written.length; k++) {
      var p = deps.path.join(outDir, written[k])
      var size = (await deps.fs.promises.stat(p)).size
      files.push({ name: written[k], size: size, sha256: await sha256File(p) })
    }
    return { outDir: outDir, meta: meta, files: files }
  }

  /**
   * The files that rode, each one a later `transfer.clear` may take back: its content as packed
   * (unchanged across the pack), whether HEAD has it, and whether the session's own change is
   * the whole change (`ownBefore[path]`, the sha256 of the file when the session first touched
   * it, equals HEAD's: no other writer's edit sits under it), with the index at HEAD.
   */
  async function packedFiles(root: string, paths: string[], hasHead: boolean, before: Record<string, string | null>, ownBefore: Record<string, unknown> | null): Promise<PackedFile[]> {
    var out: PackedFile[] = []
    var EMPTY = deps.crypto.createHash('sha256').update('').digest('hex')
    for (var i = 0; i < paths.length && i < 500; i++) {
      var p = paths[i]
      var now = await contentHash(deps.path.join(root, p))
      if (!(p in before) || before[p] !== now || now === 'other') continue
      var inHead = hasHead && (await git(root, ['cat-file', '-e', 'HEAD:' + p])).code === 0
      var f: PackedFile = { path: p, sha256: now, inHead: inHead, clearable: false }
      var own = ownBefore ? ownBefore[p] : undefined
      if (typeof own !== 'string') f.why = 'which edits are this task\'s is unknown'
      else if (inHead) {
        var blob = await run(['git', 'cat-file', 'blob', 'HEAD:' + p], { cwd: root, git: true, maxOut: 64 * 1024 * 1024 })
        var headSha = blob.code === 0 && !blob.overLimit ? deps.crypto.createHash('sha256').update(blob.stdout).digest('hex') : null
        if (headSha !== own) f.why = 'it held other edits before this task changed it'
      } else if (own !== EMPTY) f.why = 'it held other content before this task changed it'
      if (!f.why && (await git(root, ['diff', '--cached', '--quiet', 'HEAD', '--', p], { env: { GIT_LITERAL_PATHSPECS: '1' } })).code !== 0) f.why = 'it has staged changes'
      if (!f.why) f.clearable = true
      out.push(f)
    }
    return out
  }

  async function contentHash(file: string): Promise<string | null> {
    var st = await deps.fs.promises.lstat(file).then(function (x) { return x }, function () { return null })
    if (!st) return null
    if (!st.isFile()) return 'other'
    return sha256File(file)
  }

  /**
   * After a move set a shared checkout's files up on another host ('task-move-clear-v1',
   * `transfer.clear {root, files, backupFrom, backupTo}`): keep the pack of them (patch,
   * untracked files, meta) in `backupTo` with a note on how to put them back, then take
   * each file back to HEAD (or remove one HEAD lacks) only while it still holds what was
   * packed. A file a writer changed since stays, named in `kept`. Nothing is cleared when
   * the backup cannot be written.
   */
  async function clear(cmd: Record<string, unknown>): Promise<ClearReply> {
    var root = localPath(cmd.root, 'root')
    var backupFrom = localPath(cmd.backupFrom, 'backupFrom')
    var backupTo = localPath(cmd.backupTo, 'backupTo')
    var top = text(await git(root, ['rev-parse', '--show-toplevel']))
    if (!top || deps.path.resolve(top) !== deps.path.resolve(root)) throw fail('bad_request', 'root is not the top of a git repository: ' + root)
    if (inside(backupTo, root)) throw fail('bad_request', 'backupTo must lie outside the repository')
    var raw = Array.isArray(cmd.files) ? cmd.files as Array<Record<string, unknown>> : null
    if (!raw || raw.length === 0) throw fail('bad_request', 'files lists what to clear')
    var listed = relList(raw.map(function (f) { return f && f.path }), 'files') || []
    var files: PackedFile[] = raw.map(function (f, i) {
      return {
        path: listed[i], sha256: typeof f.sha256 === 'string' ? f.sha256 : null, inHead: f.inHead === true,
        clearable: f.clearable === true, why: typeof f.why === 'string' ? f.why : undefined,
      }
    })
    if (!(await emptyOrMissing(backupTo))) throw fail('dest_not_empty', 'backupTo is not an empty folder: ' + backupTo)
    await deps.fs.promises.mkdir(backupTo, { recursive: true })
    var names = ['meta.json', 'changes.patch', 'untracked.tgz']
    var backed: Record<string, boolean> = {}
    for (var n = 0; n < names.length; n++) {
      var from = deps.path.join(backupFrom, names[n])
      if (!(await deps.fs.promises.stat(from).then(function () { return true }, function () { return false }))) continue
      await deps.fs.promises.copyFile(from, deps.path.join(backupTo, names[n]))
      backed[names[n]] = true
    }
    var cleared: string[] = []
    var kept: Array<{ path: string; reason: string }> = []
    var literal = { GIT_LITERAL_PATHSPECS: '1' }
    for (var i = 0; i < files.length; i++) {
      var f = files[i]
      var abs = deps.path.join(root, f.path)
      if (!f.clearable) { kept.push({ path: f.path, reason: f.why || 'not marked clearable when packed' }); continue }
      // Its copy must be in the backup: a tracked file's change in the patch, a new file in the archive.
      if (!backed[f.inHead ? 'changes.patch' : 'untracked.tgz']) { kept.push({ path: f.path, reason: 'its copy is not in the backup' }); continue }
      var now = await contentHash(abs)
      if (now !== f.sha256 || now === 'other') { kept.push({ path: f.path, reason: now === 'other' ? 'not a plain file' : 'changed since the move packed it' }); continue }
      if ((await git(root, ['diff', '--cached', '--quiet', 'HEAD', '--', f.path], { env: literal })).code !== 0) { kept.push({ path: f.path, reason: 'it has staged changes' }); continue }
      var r: RunResult
      if (f.inHead) r = await git(root, ['checkout', '-q', 'HEAD', '--', f.path], { env: literal })
      else {
        r = await git(root, ['rm', '-q', '--cached', '--ignore-unmatch', '--', f.path], { env: literal })
        if (r.code === 0) await deps.fs.promises.unlink(abs).catch(function () { /* already gone */ })
      }
      if (r.code !== 0) kept.push({ path: f.path, reason: 'git: ' + lastLine(r.stderr) })
      else cleared.push(f.path)
    }
    var q = function (x: string) { return "'" + x.split("'").join("'\\''") + "'" }
    await deps.fs.promises.writeFile(deps.path.join(backupTo, 'README.txt'), [
      'These files of ' + root + ' moved to another host with their task. The ones under "Cleared" were',
      'taken back to HEAD (or removed) here; the ones under "Kept" were left as they were.',
      'To put the cleared ones back in ' + root + ':',
      backed['changes.patch'] ? '  git -C ' + q(root) + ' apply --3way ' + q(deps.path.join(backupTo, 'changes.patch')) : '',
      backed['untracked.tgz'] ? '  tar -xzf ' + q(deps.path.join(backupTo, 'untracked.tgz')) + ' -C ' + q(root) + ' --keep-old-files' : '',
      '(the patch and the archive also hold the kept files; --3way and --keep-old-files leave those alone)',
      '',
      'Cleared:',
    ].concat(cleared.map(function (c) { return '  ' + c }), ['', 'Kept:'], kept.map(function (k) { return '  ' + k.path + ' (' + k.reason + ')' }))
      .filter(function (l, idx, all) { return l !== '' || all[idx - 1] !== '' }).join('\n') + '\n')
    return { root: root, backup: backupTo, cleared: cleared, kept: kept }
  }

  /**
   * `transfer.recent {roots}` ('task-move-base-v1'): the commits each repository here holds near
   * its HEAD (HEAD, then its first parents 1, 2, 4 ... 4096 back), so a move to this host bundles
   * only what it lacks (`haves` of transfer.pack). Read only; a root that is no repository answers
   * no commits.
   */
  async function recent(cmd: Record<string, unknown>): Promise<RecentReply> {
    var roots = Array.isArray(cmd.roots) ? cmd.roots.filter(function (r): r is string { return typeof r === 'string' && deps.path.isAbsolute(r) }).slice(0, 8) : []
    var contains = typeof cmd.contains === 'string' && /^[0-9a-f]{40}$/.test(cmd.contains) ? cmd.contains : ''
    var out: RecentReply['roots'] = []
    for (var i = 0; i < roots.length; i++) {
      var isDir = await deps.fs.promises.stat(roots[i]).then(function (st) { return st.isDirectory() }, function () { return false })
      var r = isDir ? await git(roots[i], ['rev-list', '--first-parent', '-n', '4097', 'HEAD']) : null
      var all = r ? text(r).split('\n').filter(function (l) { return /^[0-9a-f]{40}$/.test(l) }) : []
      var picks: string[] = []
      for (var k = 0; k < all.length; k = k === 0 ? 1 : k * 2) picks.push(all[k])
      var entry: RecentReply['roots'][number] = { root: roots[i], commits: picks }
      if (contains) entry.holds = isDir && (await git(roots[i], ['cat-file', '-e', contains + '^{commit}'])).code === 0
      out.push(entry)
    }
    return { roots: out }
  }

  return { pack: pack, scan: scan, apply: apply, clear: clear, recent: recent, bundleMs: bundleMs }
}
