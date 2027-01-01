/**
 * Task workspaces, host side: the daemon creates, probes and removes a task's
 * isolated working copy on the host that owns the files ('workspace-v1').
 *
 * Two kinds of provider run here:
 *  - `git-worktree`, built in: a git worktree on a new branch `walnut/<slug>`,
 *    under a Walnut-owned folder on the host (`~/.open-walnut-worktrees/<repo>/<slug>`,
 *    never inside the repository), branched from the source checkout's HEAD or a
 *    named base ref.
 *  - plugin providers: the server pushes an allowlist (`workspace.configure`,
 *    sourced only from local plugin manifests on the Mac). Each entry is an argv the
 *    daemon runs with NO shell, a JSON request on stdin, a JSON reply on stdout
 *    (docs/reference/workspace-providers.md). A provider may ship one adapter
 *    script with the push; it is materialized under the daemon's state dir.
 *    Each Walnut on the daemon (the push's `home`) has its own allowlist and its
 *    own adapter dir; a push with no home is the unnamed one, kept as before.
 *
 * Safety rules every operation shares:
 *  - home, `/`, system folders and mount roots are never a repository, a
 *    workspace root or a removal target (checked on the literal path AND the
 *    realpath);
 *  - a created root must be inside an allowed region (the worktrees folder for
 *    git, the user's home or a provider-declared root for plugins), must not hold
 *    the folder it was created from, and a workspace is never created from inside
 *    another one;
 *  - a failed git creation removes what it made (the folder and a branch it
 *    created that still points at the base);
 *  - removal fails closed: every repository is probed first (for a plugin, the
 *    recorded ones plus what listRepos answers now, and a bounded scan of the root
 *    for repositories nobody listed), and ANY dirty, stashed, unreadable or unlisted
 *    one, a detached HEAD no ref holds, or (plugin) a local branch commit no remote
 *    holds, keeps the whole workspace; a branch is deleted only when it is a
 *    `walnut/` branch no worktree has checked out and its commits are reachable
 *    from another ref; git's own refusal (no --force) is the second layer.
 *  - a re-check of a kept workspace (`recheck: true`, 'workspace-recheck-v1') fetches
 *    first (never prompting: no askpass, ssh in batch mode) and also counts a commit as
 *    merged when `git cherry` marks it '-' AND its exact patch (`git patch-id --verbatim`,
 *    whitespace included) is one of the upstream's commits; a fetch that fails judges by
 *    what is here, never by content. A branch merged only by content is never deleted:
 *    the removal takes the worktree folder and keeps the branch (and its reflog).
 *  - every git spawn gets a clean environment: an inherited GIT_DIR /
 *    GIT_WORK_TREE / GIT_INDEX_FILE would point git at another repository.
 *
 * Imported by daemon-standalone.ts (createWorkspaceCore). The factory body references NOTHING at module scope: every helper lives inside it and every capability comes from `deps`.
 */

import { removeTree } from '../utils/remove-tree.js'

/** What the daemon needs from its host process (node or bun). */
/** One entry of `git worktree list --porcelain` (types are erased, so the injected body stays self-contained). */
export interface WorktreeEntry { path: string; branch?: string }

export interface WorkspaceCoreDeps {
  /** Where a default git workspace starts from (workspace-fresh-base.ts); absent: the folder's HEAD, as before. */
  freshBase?: typeof import('./workspace-fresh-base.js')
  /** The program that shares a new worktree's files with its source checkout (checkout-share.ts), for a git too old to run it as a hook; absent: not done. */
  shareCheckout?: (dir: string) => { command: string; args: string[] }
  /** A project script's line and the env it adds: a service set's daemon puts its own `walnut` first after the login shell (own-walnut-first.ts pathFirstScript). */
  scriptLine?: (command: string) => { command: string; env: Record<string, string> }
  /** Why this machine's own guards stop a project script's line, or null (host-guards-core.ts). */
  lineRefused?: import('./host-guards-core.js').LineRefused
  /** Why a writing git may not run in that folder now, or null (lib/leader-home-gate.ts daemonGitWriteRefusal: a Walnut data home under a leader switch). */
  gitWriteRefused?: (argv: string[], cwd: string) => string | null
  /** The env a git child runs with so its reads write nothing (lib/leader-home-gate.ts readOnlyGitEnv). */
  gitReadEnv?: (env: Record<string, string | undefined>, cwd: string) => Record<string, string | undefined>
  spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => WorkspaceChild
  fs: {
    promises: {
      stat(p: string): Promise<{ isDirectory(): boolean; isFile(): boolean; size?: number }>
      lstat(p: string): Promise<{ isDirectory(): boolean; isSymbolicLink(): boolean }>
      realpath(p: string): Promise<string>
      mkdir(p: string, opts?: { recursive?: boolean; mode?: number }): Promise<unknown>
      rmdir(p: string): Promise<void>
      rm(p: string, opts?: { recursive?: boolean; force?: boolean }): Promise<void>
      readdir(p: string): Promise<string[]>
      readdir(p: string, opts: { withFileTypes: true }): Promise<Array<{ name: string; isDirectory(): boolean; isSymbolicLink(): boolean }>>
      writeFile(p: string, data: string, opts?: { mode?: number }): Promise<void>
      readFile(p: string, enc: 'utf8'): Promise<string>
      rename(a: string, b: string): Promise<void>
      chmod(p: string, mode: number): Promise<void>
    }
  }
  path: {
    resolve(...p: string[]): string
    join(...p: string[]): string
    dirname(p: string): string
    basename(p: string, ext?: string): string
    extname(p: string): string
    relative(from: string, to: string): string
    isAbsolute(p: string): boolean
    sep: string
  }
  homedir: () => string
  env: Record<string, string | undefined>
  /** Where provider adapter scripts are materialized (the daemon's state dir). */
  stateDir: string
  /**
   * The state dir of one Walnut's allowlist (walnutScope.dirFor(stateDir, home)).
   * '' is the unnamed scope and keeps `stateDir` itself.
   */
  scopeDir?: (home: string) => string
  /** Override for the git worktrees folder (tests; config). Default `~/.open-walnut-worktrees`. */
  worktreesRoot?: string
  now?: () => number
  log?: (level: string, msg: string, data?: Record<string, unknown>) => void
  /** Signal a provider's whole process group (the twins own the signal call). */
  killGroup?: (pid: number, signal: string) => void
  randomId?: () => string
}

/** The slice of ChildProcess the core uses. */
export interface WorkspaceChild {
  pid?: number
  stdout?: { on(ev: 'data', cb: (b: Buffer) => void): unknown; destroy?(): unknown } | null
  stderr?: { on(ev: 'data', cb: (b: Buffer) => void): unknown; destroy?(): unknown } | null
  stdin?: { on(ev: 'error', cb: () => void): unknown; end(data?: string): unknown } | null
  on(ev: 'error', cb: (err: Error & { code?: string }) => void): unknown
  on(ev: 'exit' | 'close', cb: (code: number | null, signal: string | null) => void): unknown
  kill(signal?: string): unknown
}

/** One plugin provider as the server pushes it. */
export interface WorkspaceProviderSpec {
  id: string
  displayName: string
  priority: number
  /** File names whose presence in the anchor or an ancestor claims the folder. */
  markers?: string[]
  /** argv, no shell. `{script}` is replaced by the materialized adapter's path, a leading `~/` by home. */
  command: string[]
  /** Optional single-file adapter shipped with the push. */
  script?: { name: string; content: string }
  /** Extra regions (absolute or `~/…`) a created root may live in, besides home. */
  roots?: string[]
  timeouts?: { createSec?: number; removeSec?: number; otherSec?: number }
  /** Operations it implements; absent = all five. */
  operations?: string[]
  /** JSON-schema-ish description of the inputs (only the server reads it). */
  inputSchema?: unknown
}

export interface WorkspaceConfig { version: 1; hash: string; providers: WorkspaceProviderSpec[] }

export interface WorkspaceRepo { path: string; name?: string; branch?: string }

export interface WorkspaceCreateResult {
  provider: string
  root: string
  cwd: string
  branch?: string
  baseRef?: { name?: string; sha?: string }
  sourceRepo?: string
  repos: WorkspaceRepo[]
  /** A retry found the worktree this task already had and kept it. */
  adopted?: boolean
}

export interface WorkspaceRepoProbe {
  path: string
  name?: string
  exists: boolean
  dirty: boolean
  changes: number
  unreadable: boolean
  error?: string
  branch?: string
  /** true: every commit is reachable from another ref (or there are none); null: not known. */
  merged: boolean | null
  /** Plugin repositories: commits on local branches that no remote-tracking ref holds. */
  unpushed?: number
  /** Plugin repositories: `refs/stash` exists (a removal would lose it). */
  stashed?: boolean
  /** A re-check (`recheck`): the unpushed commits' changes are all on their branches' upstreams (`git cherry`). */
  pushedByContent?: boolean
  /** HEAD is detached on a commit no branch, remote or tag holds. */
  lostHead?: boolean
  /** Ignored entries git shows (first few) and their count: a removal deletes them too. */
  ignored?: string[]
  ignoredCount?: number
}

export interface WorkspaceProbe {
  root: string
  rootExists: boolean
  repos: WorkspaceRepoProbe[]
  clean: boolean
  merged: boolean
  problems: string[]
  branch?: string
  branchTip?: string
  branchMerged?: boolean | null
  /** Repositories found under the root that the provider never listed. */
  unlisted?: string[]
  /**
   * The caller asked for a re-check (`recheck: true`): the remotes were fetched first, and a
   * commit whose change is already on the upstream (`git cherry` marks it '-', as a review that
   * rebased it leaves it) counts as merged. Echoed so the server knows this daemon did it.
   */
  rechecked?: boolean
  /** Repositories whose fetch failed: judged by what is here, never by content. */
  fetchFailed?: string[]
  /** git-worktree: the branch is merged only by content (rebased upstream), not by ancestry. */
  branchMergedByContent?: boolean
  /**
   * Not clean only for a reason that may pass by itself: the provider's listing failed or a
   * folder scan was cut short (a repository git could not read shows as `unreadable`).
   */
  blocked?: boolean
}

export interface WorkspaceJob {
  id: string
  kind: 'create' | 'remove' | 'script'
  provider: string
  state: 'running' | 'done' | 'failed'
  startedAt: number
  endedAt?: number
  progress?: string
  result?: Record<string, unknown>
  error?: string
  code?: string
}

export type WorkspaceReply = ({ ok: true } & Record<string, unknown>) | { ok: false; error: string; code?: string; [k: string]: unknown }

/** Self-contained factory: see the file comment before adding any reference outside it. */
export function createWorkspaceCore(deps: WorkspaceCoreDeps) {
  var GIT_ID = 'git-worktree'
  var PROTOCOL = 1
  var fsp = deps.fs.promises
  var P = deps.path
  var now = deps.now ?? (() => Date.now())
  var logMsg = deps.log ?? (() => {})
  var CREATE_DEFAULT_S = 180
  var OTHER_DEFAULT_S = 30
  var MAX_TIMEOUT_S = 1800
  var STDOUT_CAP = 1024 * 1024
  var STDERR_TAIL = 8192
  var LINE_CAP = 4096
  var EXIT_GRACE_MS = 1500
  /** The scan for repositories nobody listed: how deep below the root, and how many folders at most. */
  var SCAN_DEPTH = 3
  var SCAN_MAX_DIRS = 4000
  var GIT_TIMEOUT_MS = 60_000
  /** A re-check's fetch of one repository, and how many repositories fetch at once. */
  var FETCH_TIMEOUT_MS = 90_000
  var FETCH_PARALLEL = 4
  /** The `git log -p` a patch comparison reads, and the paths it may name: past either, not proven. */
  var PATCH_CAP = 16 * 1024 * 1024
  var PATCH_MAX_PATHS = 500
  var JOB_TTL_MS = 60 * 60 * 1000
  var MAX_JOBS = 200
  var MAX_RUNNING = 4
  /** Script runs count apart: a long setup never keeps a workspace from being made or removed. */
  var MAX_SCRIPTS_RUNNING = 8
  /** Project scripts: the files read, their cap, a run's output tail and deadlines (seconds). */
  var SCRIPT_FILES = ['walnut.json']
  var SCRIPT_FILE_MAX = 64 * 1024
  var SCRIPT_TAIL = 8192
  var SCRIPT_DEFAULT_S = 900
  var SCRIPT_MAX_S = 3600
  var REDIRECT_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']

  /**
   * One allowlist per Walnut home: two Walnuts on one daemon each push their own,
   * and a single copy made them replace each other on every command (providers_stale
   * both ways). '' is a server older than the split, kept as before.
   */
  var configs = new Map<string, WorkspaceConfig>()
  /** Each spec's adapter path and its Walnut (a spec belongs to one Walnut's push). */
  var scriptPaths = new WeakMap<WorkspaceProviderSpec, string>()
  var specHomes = new WeakMap<WorkspaceProviderSpec, string>()
  /** Jobs by home + id: one Walnut never reads another's job. */
  var jobs = new Map<string, WorkspaceJob>()
  /** provider|target keys a running job owns: a second create of the same place waits its turn. */
  var busy = new Set<string>()

  // ── small helpers ──

  function askedHome(cmd: Record<string, unknown>): string {
    var h = cmd.home
    return typeof h === 'string' && h.length > 0 && h.length <= 1024 ? h : ''
  }
  function jobKey(h: string, id: string): string {
    return h + '\u0000' + id
  }
  function scopeBase(h: string): string {
    if (!h) return deps.stateDir
    if (deps.scopeDir) return deps.scopeDir(h)
    // Tests without the twin's walnutScope: a small stable key, still one dir per home.
    var x = 2166136261
    for (var i = 0; i < h.length; i++) x = Math.imul(x ^ h.charCodeAt(i), 16777619) >>> 0
    return P.join(deps.stateDir, 'walnuts', x.toString(16))
  }

  function fail(error: string, code?: string, extra?: Record<string, unknown>): WorkspaceReply {
    return Object.assign({ ok: false as const, error: error }, code ? { code: code } : {}, extra || {})
  }
  function errText(err: unknown): string {
    return err && typeof err === 'object' && 'message' in err ? String((err as Error).message) : String(err)
  }
  function home(): string {
    return P.resolve(deps.homedir())
  }
  function expandHome(p: string): string {
    if (p === '~') return home()
    if (p.indexOf('~/') === 0) return P.join(home(), p.slice(2))
    return p
  }
  function isInside(child: string, parent: string): boolean {
    if (child === parent) return true
    var base = parent.endsWith(P.sep) ? parent : parent + P.sep
    return child.indexOf(base) === 0
  }
  function isAbsPathString(v: unknown): v is string {
    return typeof v === 'string' && v.length > 0 && v.length <= 4096 && v.indexOf('\0') < 0 && P.isAbsolute(expandHome(v))
  }
  async function exists(p: string): Promise<boolean> {
    try { await fsp.lstat(p); return true } catch { return false }
  }
  async function isDir(p: string): Promise<boolean> {
    try { return (await fsp.stat(p)).isDirectory() } catch { return false }
  }
  /** realpath of the deepest existing ancestor, with the missing tail re-attached. */
  async function realish(p: string): Promise<string> {
    var abs = P.resolve(p)
    var tail: string[] = []
    var cur = abs
    for (var i = 0; i < 64; i++) {
      try {
        var real = await fsp.realpath(cur)
        return tail.length ? P.join.apply(null, [real].concat(tail.reverse())) : real
      } catch {
        var parent = P.dirname(cur)
        if (parent === cur) return abs
        tail.push(P.basename(cur))
        cur = parent
      }
    }
    return abs
  }

  /** Never a repository, a workspace root or a removal target. Literal path only; see checkForbidden. */
  function forbiddenReason(p: string): string | null {
    var abs = P.resolve(p)
    var h = home()
    if (abs === '/') return 'the filesystem root'
    if (abs === h) return 'the home folder'
    var exact = ['/Users', '/home', '/root', '/tmp', '/private', '/private/tmp', '/var', '/private/var', '/var/tmp',
      '/var/folders', '/private/var/folders', '/usr', '/usr/local', '/opt', '/opt/homebrew', '/Applications',
      '/Volumes', '/mnt', '/media', '/srv', '/snap', '/nix', '/run', '/cores', '/Network']
    if (exact.indexOf(abs) >= 0) return 'a system folder (' + abs + ')'
    var subtree = ['/System', '/Library', '/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/libexec',
      '/usr/share', '/usr/include', '/etc', '/private/etc', '/dev', '/proc', '/sys', '/boot', '/lib', '/lib64']
    for (var i = 0; i < subtree.length; i++) {
      if (isInside(abs, subtree[i])) return 'a system folder (' + subtree[i] + ')'
    }
    var secrets = ['.ssh', '.gnupg', '.aws']
    for (var j = 0; j < secrets.length; j++) {
      if (isInside(abs, P.join(h, secrets[j]))) return 'a credentials folder (~/' + secrets[j] + ')'
    }
    var parts = abs.split('/').filter(Boolean)
    if ((parts[0] === 'Volumes' || parts[0] === 'mnt') && parts.length === 2) return 'a mount root (' + abs + ')'
    if (parts[0] === 'media' && parts.length <= 3) return 'a mount root (' + abs + ')'
    if (parts[0] === 'run' && parts[1] === 'media' && parts.length <= 4) return 'a mount root (' + abs + ')'
    return null
  }
  /** The literal path AND its realpath (a symlink must not launder `/` into a workspace). */
  async function checkForbidden(p: string, what: string): Promise<string | null> {
    var lit = forbiddenReason(p)
    if (lit) return what + ' ' + p + ' is ' + lit
    var real = await realish(p)
    var viaReal = forbiddenReason(real)
    if (viaReal) return what + ' ' + p + ' resolves to ' + real + ', which is ' + viaReal
    return null
  }

  function slugify(name: unknown): string {
    var s = String(name ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-{2,}/g, '-')
    s = s.replace(/^[-.]+/, '').replace(/[-.]+$/, '')
    if (s.length > 64) s = s.slice(0, 64).replace(/[-.]+$/, '')
    return s || 'task'
  }
  function validRef(v: unknown): v is string {
    return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/.test(v) && v.indexOf('..') < 0 && !v.endsWith('/') && !v.endsWith('.lock')
  }

  /** The host env minus every var that redirects which repository git touches. */
  function cleanEnv(extra?: Record<string, string>): Record<string, string | undefined> {
    var env: Record<string, string | undefined> = Object.assign({}, deps.env)
    for (var i = 0; i < REDIRECT_VARS.length; i++) delete env[REDIRECT_VARS[i]]
    env.GIT_TERMINAL_PROMPT = '0'
    return Object.assign(env, extra || {})
  }

  /** Spawn and collect: one shape for git and for providers. */
  function run(cmd: string, args: string[], opts: {
    cwd?: string; input?: string; timeoutMs: number; env?: Record<string, string | undefined>;
    group?: boolean; onStderrLine?: (line: string) => void; stdoutCap?: number
  }): Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string; timedOut: boolean; overflow: boolean; spawnError?: string }> {
    return new Promise((resolve) => {
      var out: Buffer[] = []
      var outBytes = 0
      var errText2 = ''
      var settled = false
      var timedOut = false
      var overflow = false
      var cap = opts.stdoutCap ?? STDOUT_CAP
      var child: WorkspaceChild
      var refused = cmd === 'git' && deps.gitWriteRefused ? deps.gitWriteRefused([cmd].concat(args), opts.cwd || '.') : null
      if (refused) { resolve({ code: 128, signal: null, stdout: '', stderr: refused, timedOut: false, overflow: false }); return }
      var killTimer: ReturnType<typeof setTimeout> | null = null
      var settleTimer: ReturnType<typeof setTimeout> | null = null
      var exitTimer: ReturnType<typeof setTimeout> | null = null
      function finish(code: number | null, signal: string | null, spawnError?: string) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (killTimer) clearTimeout(killTimer)
        if (settleTimer) clearTimeout(settleTimer)
        if (exitTimer) clearTimeout(exitTimer)
        resolve({
          code: code, signal: signal, stdout: Buffer.concat(out).toString('utf8'),
          stderr: errText2.slice(-STDERR_TAIL), timedOut: timedOut, overflow: overflow,
          ...(spawnError ? { spawnError: spawnError } : {}),
        })
      }
      try {
        child = deps.spawn(cmd, args, {
          cwd: opts.cwd, env: cmd === 'git' && deps.gitReadEnv ? deps.gitReadEnv(opts.env ?? cleanEnv(), opts.cwd || '.') : (opts.env ?? cleanEnv()), stdio: ['pipe', 'pipe', 'pipe'],
          detached: opts.group === true,
        })
      } catch (err) {
        resolve({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, overflow: false, spawnError: errText(err) })
        return
      }
      function stop(signal: string) {
        var pid = child.pid
        if (opts.group && deps.killGroup && typeof pid === 'number' && pid > 1) {
          try { deps.killGroup(pid, signal); return } catch { /* fall through to the child itself */ }
        }
        try { child.kill(signal) } catch { /* already gone */ }
      }
      var timer = setTimeout(() => {
        timedOut = true
        stop('SIGTERM')
        killTimer = setTimeout(() => stop('SIGKILL'), 3000)
        settleTimer = setTimeout(() => finish(null, 'SIGKILL'), 6000)
      }, opts.timeoutMs)
      child.on('error', (err) => finish(null, null, err && err.code === 'ENOENT' ? 'command not found: ' + cmd : errText(err)))
      if (child.stdout) child.stdout.on('data', (b: Buffer) => {
        if (overflow) return
        outBytes += b.length
        if (outBytes > cap) { overflow = true; stop('SIGKILL'); return }
        out.push(b)
      })
      var lineBuf = ''
      if (child.stderr) child.stderr.on('data', (b: Buffer) => {
        var s = b.toString('utf8')
        errText2 = (errText2 + s).slice(-STDERR_TAIL * 2)
        if (opts.onStderrLine) {
          lineBuf += s
          var lines = lineBuf.split(/\r?\n|\r/)
          lineBuf = lines.pop() || ''
          // A line that never ends (a progress bar without newlines) must not grow forever.
          if (lineBuf.length > LINE_CAP) { lines.push(lineBuf.slice(-LINE_CAP)); lineBuf = '' }
          for (var i = 0; i < lines.length; i++) {
            var t = lines[i].trim()
            if (t) opts.onStderrLine(t)
          }
        }
      })
      // 'close' waits for every holder of the pipes: a grandchild that kept stdout
      // open would pin the run until its timeout. The child's own exit, plus a
      // short grace for the reply still in the pipe, settles it.
      child.on('exit', (code, signal) => {
        if (settled || exitTimer) return
        exitTimer = setTimeout(() => {
          try { if (child.stdout && child.stdout.destroy) child.stdout.destroy() } catch { /* gone */ }
          try { if (child.stderr && child.stderr.destroy) child.stderr.destroy() } catch { /* gone */ }
          finish(code, signal)
        }, EXIT_GRACE_MS)
      })
      child.on('close', (code, signal) => finish(code, signal))
      if (child.stdin) {
        child.stdin.on('error', () => { /* closed early: harmless */ })
        child.stdin.end(opts.input ?? '')
      }
    })
  }

  async function git(args: string[], cwd?: string, timeoutMs?: number) {
    var r = await run('git', args, { cwd: cwd, timeoutMs: timeoutMs ?? GIT_TIMEOUT_MS, env: cleanEnv({ LC_ALL: 'C' }) })
    return {
      ok: r.code === 0 && !r.spawnError && !r.timedOut,
      code: r.code,
      out: r.stdout.trim(),
      err: (r.spawnError || (r.timedOut ? 'git timed out' : '') || r.stderr).trim(),
    }
  }
  function gitErr(r: { err: string; code: number | null }): string {
    var line = r.err.split('\n').filter(Boolean).slice(-2).join(' ')
    return line || ('git exited ' + r.code)
  }

  function worktreesRoot(): string {
    var raw = deps.worktreesRoot || deps.env.WALNUT_WORKTREES_ROOT || P.join(home(), '.open-walnut-worktrees')
    return P.resolve(expandHome(raw))
  }

  // ── jobs ──

  function pruneJobs() {
    var t = now()
    jobs.forEach((j, key) => { if (j.state !== 'running' && j.endedAt && t - j.endedAt > JOB_TTL_MS) jobs.delete(key) })
    if (jobs.size > MAX_JOBS) {
      var done = Array.from(jobs.entries()).filter((e) => e[1].state !== 'running').sort((a, b) => (a[1].endedAt || 0) - (b[1].endedAt || 0))
      for (var i = 0; i < done.length && jobs.size > MAX_JOBS; i++) jobs.delete(done[i][0])
    }
  }
  function runningCount(scripts: boolean): number {
    var n = 0
    jobs.forEach((j) => { if (j.state === 'running' && (j.kind === 'script') === scripts) n++ })
    return n
  }
  function startJob(h: string, id: string, kind: 'create' | 'remove' | 'script', provider: string, busyKey: string,
    work: (job: WorkspaceJob) => Promise<Record<string, unknown>>): WorkspaceReply {
    pruneJobs()
    var existing = jobs.get(jobKey(h, id))
    if (existing) return { ok: true, jobId: id, state: existing.state, existing: true }
    if (busy.has(busyKey)) return fail('another workspace operation is running for this place', 'busy')
    if (kind === 'script' ? runningCount(true) >= MAX_SCRIPTS_RUNNING : runningCount(false) >= MAX_RUNNING) {
      return fail('too many workspace operations are running on this host', 'busy')
    }
    var job: WorkspaceJob = { id: id, kind: kind, provider: provider, state: 'running', startedAt: now() }
    jobs.set(jobKey(h, id), job)
    busy.add(busyKey)
    logMsg('info', 'workspace job started', { jobId: id, kind: kind, provider: provider })
    Promise.resolve().then(() => work(job)).then((result) => {
      job.state = 'done'
      job.result = result
    }, (err) => {
      job.state = 'failed'
      job.error = errText(err)
      if (err && typeof err === 'object' && 'code' in err && typeof (err as { code: unknown }).code === 'string') job.code = (err as { code: string }).code
      if (err && typeof err === 'object' && 'detail' in err) job.result = (err as { detail: Record<string, unknown> }).detail
    }).then(() => {
      job.endedAt = now()
      busy.delete(busyKey)
      logMsg(job.state === 'done' ? 'info' : 'warn', 'workspace job ended', {
        jobId: id, kind: kind, provider: provider, state: job.state, ms: (job.endedAt || 0) - job.startedAt, error: job.error,
      })
    })
    return { ok: true, jobId: id, state: 'running' }
  }
  function coded(message: string, code: string, detail?: Record<string, unknown>): Error {
    var e = new Error(message) as Error & { code?: string; detail?: Record<string, unknown> }
    e.code = code
    if (detail) e.detail = detail
    return e
  }

  // ── provider allowlist ──

  function validateSpec(raw: unknown): WorkspaceProviderSpec | string {
    if (!raw || typeof raw !== 'object') return 'provider is not an object'
    var s = raw as Record<string, unknown>
    if (typeof s.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(s.id) || s.id === GIT_ID) return 'invalid provider id'
    if (!Array.isArray(s.command) || s.command.length === 0 || s.command.length > 32
      || s.command.some((t) => typeof t !== 'string' || !t || t.length > 4096 || t.indexOf('\0') >= 0)) {
      return 'provider ' + s.id + ': command must be a non-empty argv of strings'
    }
    var markers = Array.isArray(s.markers) ? s.markers.filter((m): m is string => typeof m === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(m) && m !== '..' && m !== '.').slice(0, 16) : undefined
    var roots = Array.isArray(s.roots) ? s.roots.filter((r): r is string => isAbsPathString(r)).slice(0, 16) : undefined
    var script: WorkspaceProviderSpec['script']
    if (s.script !== undefined) {
      var sc = s.script as Record<string, unknown>
      if (!sc || typeof sc.content !== 'string' || sc.content.length > 512 * 1024 || typeof sc.name !== 'string') return 'provider ' + s.id + ': invalid script'
      script = { name: String(sc.name), content: sc.content }
    }
    var ops = Array.isArray(s.operations) ? s.operations.filter((o): o is string => typeof o === 'string') : undefined
    var t = (s.timeouts && typeof s.timeouts === 'object') ? s.timeouts as Record<string, unknown> : {}
    var num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(MAX_TIMEOUT_S, Math.floor(v)) : undefined)
    return {
      id: s.id,
      displayName: typeof s.displayName === 'string' && s.displayName ? s.displayName.slice(0, 80) : s.id,
      priority: typeof s.priority === 'number' && Number.isFinite(s.priority) ? s.priority : 50,
      command: (s.command as string[]).slice(),
      ...(markers && markers.length ? { markers: markers } : {}),
      ...(roots && roots.length ? { roots: roots } : {}),
      ...(script ? { script: script } : {}),
      ...(ops ? { operations: ops } : {}),
      timeouts: { createSec: num(t.createSec), removeSec: num(t.removeSec), otherSec: num(t.otherSec) },
    }
  }

  /** Write a provider's adapter into the state dir (atomically) and answer its path. */
  async function writeAdapter(spec: WorkspaceProviderSpec): Promise<string> {
    var dir = P.join(scopeBase(specHomes.get(spec) || ''), 'workspace-providers')
    var ext = P.extname(spec.script!.name).replace(/[^A-Za-z0-9.]/g, '').slice(0, 8)
    var file = P.join(dir, spec.id + ext)
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    var tmp = file + '.tmp-' + now()
    await fsp.writeFile(tmp, spec.script!.content, { mode: 0o700 })
    await fsp.rename(tmp, file)
    await fsp.chmod(file, 0o700)
    return file
  }

  async function configure(raw: unknown, h?: string): Promise<WorkspaceReply> {
    var scope = h || ''
    var c = raw as Record<string, unknown> | null
    if (!c || c.version !== 1 || typeof c.hash !== 'string' || !Array.isArray(c.providers) || c.providers.length > 32) {
      return fail('workspace.configure: invalid config')
    }
    var current = configs.get(scope)
    if (current && current.hash === c.hash) return { ok: true, applied: true, changed: false, hash: c.hash }
    var specs: WorkspaceProviderSpec[] = []
    for (var i = 0; i < c.providers.length; i++) {
      var v = validateSpec(c.providers[i])
      if (typeof v === 'string') return fail('workspace.configure: ' + v)
      specHomes.set(v, scope)
      specs.push(v)
    }
    for (var k = 0; k < specs.length; k++) {
      if (!specs[k].script) continue
      try {
        scriptPaths.set(specs[k], await writeAdapter(specs[k]))
      } catch (err) {
        return fail('workspace.configure: could not write the ' + specs[k].id + ' adapter: ' + errText(err))
      }
    }
    configs.set(scope, { version: 1, hash: c.hash, providers: specs })
    logMsg('info', 'workspace providers configured', {
      hash: c.hash, providers: specs.map((s) => s.id), walnut: scope ? P.basename(scopeBase(scope)) : 'unnamed',
    })
    return { ok: true, applied: true, changed: true, hash: c.hash }
  }

  /** A plugin provider by id, or a stale-allowlist answer the server re-pushes on. */
  function pluginSpec(id: unknown, hash: unknown, h: string): WorkspaceProviderSpec | WorkspaceReply {
    var config = configs.get(h)
    if (!config || typeof hash !== 'string' || hash !== config.hash) {
      return fail('workspace providers are not configured on this host yet', 'providers_stale')
    }
    var spec = config.providers.find((s) => s.id === id)
    if (!spec) return fail('unknown workspace provider: ' + String(id), 'unknown_provider')
    return spec
  }
  function isReply(v: unknown): v is WorkspaceReply {
    return !!v && typeof v === 'object' && 'ok' in v
  }

  // ── the plugin protocol ──

  function parseReply(stdout: string): { ok: boolean; result?: Record<string, unknown>; error?: string; code?: string } | null {
    var text = String(stdout || '').trim()
    if (!text) return null
    var candidates = [text]
    var lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
    if (lines.length > 1) candidates.push(lines[lines.length - 1])
    for (var i = 0; i < candidates.length; i++) {
      try {
        var v = JSON.parse(candidates[i])
        if (!v || typeof v !== 'object' || typeof v.ok !== 'boolean') continue
        if (v.version !== undefined && v.version !== PROTOCOL) return { ok: false, error: 'provider spoke protocol version ' + String(v.version) + ', expected ' + PROTOCOL }
        return {
          ok: v.ok,
          ...(v.result && typeof v.result === 'object' ? { result: v.result } : {}),
          ...(typeof v.error === 'string' ? { error: v.error.slice(0, 2000) } : {}),
          ...(typeof v.code === 'string' ? { code: v.code.slice(0, 64) } : {}),
        }
      } catch { /* try the next shape */ }
    }
    return null
  }

  function opTimeoutMs(spec: WorkspaceProviderSpec, op: string): number {
    var t = spec.timeouts || {}
    var s = op === 'create' ? (t.createSec ?? CREATE_DEFAULT_S)
      : op === 'remove' ? (t.removeSec ?? CREATE_DEFAULT_S)
        : (t.otherSec ?? OTHER_DEFAULT_S)
    return Math.min(MAX_TIMEOUT_S, Math.max(1, s)) * 1000
  }

  async function runProvider(spec: WorkspaceProviderSpec, op: string, args: Record<string, unknown>,
    onProgress?: (line: string) => void, timeoutOverrideMs?: number): Promise<Record<string, unknown>> {
    if (spec.operations && spec.operations.indexOf(op) < 0) throw coded(spec.displayName + ' does not implement ' + op, 'unsupported')
    var script = scriptPaths.get(spec)
    // A daemon's state dir may sit under /tmp, which a janitor sweeps while the
    // allowlist stays hash-skipped: write the adapter again from memory when it is gone.
    if (spec.script && (!script || !(await exists(script)))) {
      try {
        script = await writeAdapter(spec)
        scriptPaths.set(spec, script)
      } catch (err) {
        throw coded(spec.displayName + ': could not write its adapter: ' + errText(err), 'bad_provider')
      }
    }
    var argv = spec.command.map((t) => (t === '{script}' ? (script || t) : expandHome(t)))
    if (argv.indexOf('{script}') >= 0) throw coded(spec.displayName + ': its command names {script} but no script was pushed', 'bad_provider')
    var cwdCandidates = [args.root, args.anchor].filter((v): v is string => typeof v === 'string')
    var cwd = home()
    for (var i = 0; i < cwdCandidates.length; i++) {
      if (await isDir(cwdCandidates[i])) { cwd = cwdCandidates[i]; break }
    }
    var timeoutMs = timeoutOverrideMs ?? opTimeoutMs(spec, op)
    var r = await run(argv[0], argv.slice(1), {
      cwd: cwd,
      input: JSON.stringify({ version: PROTOCOL, operation: op, arguments: args }) + '\n',
      timeoutMs: timeoutMs,
      env: cleanEnv({ WALNUT_WORKSPACE_PROVIDER: spec.id, WALNUT_WORKSPACE_OPERATION: op, WALNUT_WORKSPACE_PROTOCOL: String(PROTOCOL) }),
      group: true,
      onStderrLine: onProgress ? (line) => onProgress(line.slice(0, 240)) : undefined,
    })
    var tail = r.stderr.trim().split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 600)
    if (r.spawnError) throw coded(spec.displayName + ' could not start: ' + r.spawnError, 'spawn_failed')
    if (r.timedOut) throw coded(spec.displayName + ' ' + op + ' timed out after ' + Math.round(timeoutMs / 1000) + 's' + (tail ? ': ' + tail : ''), 'timeout')
    if (r.overflow) throw coded(spec.displayName + ' ' + op + ' replied with more than 1 MB', 'bad_reply')
    var reply = parseReply(r.stdout)
    if (!reply) {
      var head = r.stdout.trim().slice(0, 200)
      throw coded(spec.displayName + ' ' + op + ' did not reply with JSON'
        + (r.code ? ' (exit ' + r.code + ')' : '') + (head ? ': ' + head : '') + (tail ? ' | ' + tail : ''), 'bad_reply')
    }
    if (!reply.ok) throw coded(reply.error || (spec.displayName + ' ' + op + ' failed' + (tail ? ': ' + tail : '')), reply.code || 'provider_error')
    return reply.result || {}
  }

  async function findMarker(anchor: string, markers: string[]): Promise<string | null> {
    var cur = P.resolve(anchor)
    var h = home()
    for (var i = 0; i < 16; i++) {
      if (cur === h || forbiddenReason(cur)) return null
      for (var j = 0; j < markers.length; j++) {
        if (await exists(P.join(cur, markers[j]))) return cur
      }
      var parent = P.dirname(cur)
      if (parent === cur) return null
      cur = parent
    }
    return null
  }

  /** The regions a plugin provider's root may live in. */
  async function pluginRegions(spec: WorkspaceProviderSpec): Promise<string[]> {
    var out = [await realish(home())]
    var roots = spec.roots || []
    for (var i = 0; i < roots.length; i++) {
      var r = P.resolve(expandHome(roots[i]))
      if (!forbiddenReason(r)) out.push(await realish(r))
    }
    return out
  }
  /** A created root must be absolute, allowed, not forbidden, and never hold the place it was made from. */
  async function checkCreatedRoot(root: unknown, regions: string[], anchor: string, strictlyInside: boolean): Promise<string | null> {
    if (!isAbsPathString(root) || root.indexOf('~') === 0) return 'the provider returned a root that is not an absolute path'
    var norm = P.resolve(root)
    if (norm !== root && norm + '/' !== root) return 'the provider returned a root that is not normalized: ' + root
    var forb = await checkForbidden(root, 'workspace root')
    if (forb) return forb
    var real = await realish(root)
    var inRegion = regions.some((reg) => isInside(real, reg) && (!strictlyInside || real !== reg))
    if (!inRegion) return 'workspace root ' + root + ' is outside the folders a workspace may live in (' + regions.join(', ') + ')'
    var anchorReal = await realish(anchor)
    if (isInside(anchorReal, real)) return 'workspace root ' + root + ' contains the folder it was created from'
    return null
  }

  // ── git-worktree ──

  async function gitToplevel(dir: string): Promise<{ top: string; mainTop: string } | string> {
    var top = await git(['rev-parse', '--show-toplevel'], dir)
    if (!top.ok || !top.out) return 'not a git repository: ' + dir
    var common = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], dir)
    var commonDir = common.ok ? common.out : ''
    if (!commonDir) {
      var rel = await git(['rev-parse', '--git-common-dir'], dir)
      commonDir = rel.ok ? P.resolve(dir, rel.out) : ''
    }
    var mainTop = commonDir && P.basename(commonDir) === '.git' ? P.dirname(commonDir) : top.out
    return { top: top.out, mainTop: mainTop }
  }

  async function gitDetect(anchor: string): Promise<Record<string, unknown>> {
    var base = { provider: GIT_ID, displayName: 'Git worktree', priority: 10, builtin: true }
    if (!(await isDir(anchor))) return Object.assign(base, { claimed: false, reason: 'the folder does not exist on this host' })
    var forbAnchor = await checkForbidden(anchor, 'folder')
    if (forbAnchor) return Object.assign(base, { claimed: false, reason: forbAnchor })
    var tl = await gitToplevel(anchor)
    if (typeof tl === 'string') return Object.assign(base, { claimed: false, reason: 'not a git repository' })
    var forb = (await checkForbidden(tl.top, 'repository')) || (await checkForbidden(tl.mainTop, 'repository'))
    if (forb) return Object.assign(base, { claimed: false, reason: forb })
    var wt = worktreesRoot()
    if (isInside(await realish(anchor), await realish(wt))) {
      return Object.assign(base, { claimed: false, reason: 'already inside a Walnut workspace' })
    }
    var head = await git(['rev-parse', '--verify', '-q', 'HEAD'], anchor)
    if (!head.ok) return Object.assign(base, { claimed: false, reason: 'the repository has no commits yet' })
    var branch = await git(['symbolic-ref', '--short', '-q', 'HEAD'], anchor)
    return Object.assign(base, {
      claimed: true, root: tl.mainTop, repoName: slugify(P.basename(tl.mainTop)),
      ...(branch.ok && branch.out ? { branch: branch.out } : {}), head: head.out,
      worktreesRoot: wt,
    })
  }

  /**
   * The copy and commit a default workspace starts from (workspace-fresh-base.ts), or null (git
   * could not say: the folder's HEAD, as before). `siblings` are folders the server knows on this
   * host; each counts only as a checkout of the same repository outside every Walnut workspace.
   */
  async function freshPick(anchor: string, mainTop: string, siblings: unknown, wtReal: string, branch: string) {
    var fb = deps.freshBase!
    var run = (a: string[], cwd?: string) => git(a, cwd)
    var own = await fb.readAnchor(run, mainTop, anchor)
    if (!own) return null
    // A retry or a remake: the workspace's branch already in a copy keeps it there (its commits stay with it).
    var hasBranch = async (top: string) => (await git(['show-ref', '--verify', '--quiet', 'refs/heads/' + branch], top)).ok
    if (await hasBranch(mainTop)) return null
    var seen = [await realish(mainTop)]
    var copies = []
    var list = Array.isArray(siblings) ? siblings.slice(0, 12) : []
    for (var i = 0; i < list.length && copies.length < 8; i++) {
      if (!isAbsPathString(list[i])) continue
      var dir = P.resolve(expandHome(String(list[i])))
      if (!(await isDir(dir)) || (await checkForbidden(dir, 'folder'))) continue
      if (isInside(await realish(dir), wtReal)) continue
      var stl = await gitToplevel(dir)
      if (typeof stl === 'string') continue
      var real = await realish(stl.mainTop)
      if (seen.indexOf(real) >= 0 || isInside(real, wtReal) || isInside(wtReal, real) || (await checkForbidden(stl.mainTop, 'repository'))) continue
      seen.push(real)
      var copy = await fb.readCopy(run, stl.mainTop)
      if (copy.key && copy.key === own.key && (await hasBranch(stl.mainTop))) {
        // Its base: that copy's mainline, never the branch's own tip (a base at the tip would read as merged).
        return copy.mainline ? { mainTop: copy.mainTop, sha: copy.mainline.sha, ref: copy.mainline.ref, why: 'existing' as const } : null
      }
      copies.push(copy)
    }
    return fb.pickFreshBase(own, copies, Math.floor(now() / 1000))
  }

  function parseWorktreeList(text: string): WorktreeEntry[] {
    var out: WorktreeEntry[] = []
    var cur: WorktreeEntry | null = null
    var lines = text.split('\n')
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i]
      if (l.indexOf('worktree ') === 0) { cur = { path: l.slice(9) }; out.push(cur) } else if (cur && l.indexOf('branch ') === 0) cur.branch = l.slice(7)
    }
    return out
  }

  async function gitCreate(args: Record<string, unknown>, job: WorkspaceJob): Promise<Record<string, unknown>> {
    var anchor = P.resolve(expandHome(String(args.anchor)))
    job.progress = 'Reading the repository'
    if (!(await isDir(anchor))) throw coded('the folder ' + anchor + ' does not exist on this host', 'bad_anchor')
    // A forbidden folder is refused before git ever runs in it.
    var forbAnchor = await checkForbidden(anchor, 'folder')
    if (forbAnchor) throw coded(forbAnchor, 'forbidden_path')
    var tl = await gitToplevel(anchor)
    if (typeof tl === 'string') throw coded(tl, 'not_git')
    var forb = (await checkForbidden(tl.top, 'repository')) || (await checkForbidden(tl.mainTop, 'repository'))
    if (forb) throw coded(forb, 'forbidden_path')
    var wt = worktreesRoot()
    var wtForb = await checkForbidden(wt, 'the worktrees folder')
    if (wtForb) throw coded(wtForb, 'forbidden_path')
    var wtReal = await realish(wt)
    var topReal = await realish(tl.top)
    var mainReal = await realish(tl.mainTop)
    var anchorReal = await realish(anchor)
    if (isInside(wtReal, topReal) || isInside(wtReal, mainReal)) throw coded('the worktrees folder ' + wt + ' is inside the repository', 'nested')
    if (isInside(anchorReal, wtReal)) throw coded(anchor + ' is already inside a Walnut workspace; nested workspaces are refused', 'nested')

    var rel = P.relative(topReal, anchorReal)
    var sub = rel && rel.indexOf('..') !== 0 && !P.isAbsolute(rel) ? rel : ''

    var baseName: string | undefined
    var baseSha: string
    var fresh: Record<string, unknown> | undefined
    if (args.baseRef !== undefined && args.baseRef !== null && args.baseRef !== '') {
      if (!validRef(args.baseRef)) throw coded('invalid base ref: ' + String(args.baseRef), 'bad_args')
      var v = await git(['rev-parse', '--verify', '-q', String(args.baseRef) + '^{commit}'], tl.top)
      if (!v.ok || !v.out) throw coded('base ref ' + String(args.baseRef) + ' does not name a commit', 'bad_args')
      baseSha = v.out
      baseName = String(args.baseRef)
    } else {
      var h = await git(['rev-parse', '--verify', '-q', 'HEAD'], anchor)
      if (!h.ok || !h.out) throw coded('the repository has no commits yet', 'no_commits')
      baseSha = h.out
      var b = await git(['symbolic-ref', '--short', '-q', 'HEAD'], anchor)
      if (b.ok && b.out) baseName = b.out
      // A default workspace: the freshest copy of the repository on this host, at its mainline.
      if (args.fresh === true && deps.freshBase) {
        job.progress = 'Finding the newest copy of the repository'
        var pick = await freshPick(anchor, tl.mainTop, args.siblings, wtReal, 'walnut/' + slugify(args.name))
        if (pick) {
          fresh = { why: pick.why, from: pick.mainTop, anchorRepo: tl.mainTop }
          if (pick.mainTop !== tl.mainTop) {
            if (isInside(wtReal, await realish(pick.mainTop))) throw coded('the worktrees folder ' + wt + ' is inside the repository', 'nested')
            tl = { top: pick.mainTop, mainTop: pick.mainTop }
          }
          if (pick.sha !== baseSha) { baseSha = pick.sha; baseName = pick.ref }
        }
      }
    }

    var repoName = slugify(P.basename(tl.mainTop))
    var mainTop = tl.mainTop
    var slug = slugify(args.name)
    var target = P.join(wt, repoName, slug)
    var branch = 'walnut/' + slug

    var result = (adopted: boolean): Record<string, unknown> => ({
      provider: GIT_ID, root: target, cwd: target, branch: branch,
      baseRef: Object.assign({ sha: baseSha }, baseName ? { name: baseName } : {}),
      sourceRepo: mainTop, repos: [{ path: target, name: repoName, branch: branch }],
      ...(adopted ? { adopted: true } : {}),
      ...(fresh ? { fresh: fresh } : {}),
    })
    var withCwd = async (r: Record<string, unknown>) => {
      if (sub && (await isDir(P.join(target, sub)))) r.cwd = P.join(target, sub)
      return r
    }

    var list = await git(['worktree', 'list', '--porcelain'], tl.mainTop)
    var entries = list.ok ? parseWorktreeList(list.out) : []
    var targetReal = await realish(target)
    for (var i = 0; i < entries.length; i++) {
      if ((await realish(entries[i].path)) !== targetReal) continue
      if (entries[i].branch === 'refs/heads/' + branch && (await isDir(target))) {
        job.progress = 'Reusing the worktree this task already has'
        return withCwd(result(true))
      }
      throw coded('a worktree already exists at ' + target + ' on another branch', 'target_exists')
    }
    if (await exists(target)) throw coded('a folder already exists at ' + target + '; Walnut will not reuse it', 'target_exists')

    var parent = P.dirname(target)
    var parentExisted = await exists(parent)
    await fsp.mkdir(parent, { recursive: true, mode: 0o755 })
    var branchExisted = (await git(['show-ref', '--verify', '--quiet', 'refs/heads/' + branch], tl.mainTop)).ok
    job.progress = branchExisted ? 'Checking out branch ' + branch : 'Creating branch ' + branch
    var add = branchExisted
      ? await git(['worktree', 'add', target, branch], tl.mainTop, 10 * 60_000)
      : await git(['worktree', 'add', '-b', branch, target, baseSha], tl.mainTop, 10 * 60_000)
    if (!add.ok) {
      // Leave nothing half-made: the folder (only if it is not a registered worktree) and a branch this attempt created.
      var after = await git(['worktree', 'list', '--porcelain'], tl.mainTop)
      // Unknown counts as registered: then neither the folder nor the branch is touched.
      var registered = !after.ok
      var afterEntries = after.ok ? parseWorktreeList(after.out) : []
      for (var k = 0; k < afterEntries.length && !registered; k++) {
        // realish on both sides: on macOS /tmp and /var are symlinks, so P.resolve compares unequal spellings.
        if ((await realish(afterEntries[k].path)) === targetReal) registered = true
      }
      if (!registered && isInside(target, wt) && target !== wt && (await exists(target))) {
        await removeTree(target, { fs: deps.fs }).catch(() => {})
      }
      if (!branchExisted && !registered) {
        var tip = await git(['rev-parse', '--verify', '-q', 'refs/heads/' + branch], tl.mainTop)
        if (tip.ok && tip.out === baseSha) await git(['update-ref', '-d', 'refs/heads/' + branch, baseSha], tl.mainTop)
      }
      await git(['worktree', 'prune'], tl.mainTop)
      if (!parentExisted) await fsp.rmdir(parent).catch(() => {})
      throw coded('git worktree add failed: ' + gitErr(add), 'git_failed')
    }
    var check = await git(['rev-parse', '--show-toplevel'], target)
    if (!check.ok || (await realish(check.out)) !== targetReal) throw coded('the new worktree at ' + target + ' did not check out cleanly', 'git_failed')
    if (deps.shareCheckout) {
      job.progress = 'Sharing its files with ' + mainTop
      var share = deps.shareCheckout(target)
      // The worktree is whole either way: a failure or a timeout costs only disk space.
      await run(share.command, share.args, { timeoutMs: 2 * 60_000, env: cleanEnv() })
    }
    job.progress = 'Worktree ready'
    return withCwd(result(false))
  }

  // ── probing (shared by both kinds) ──

  /** Does a branch, remote-tracking ref or tag hold this commit? null: git could not tell. */
  async function onSomeRef(repoPath: string, sha: string): Promise<boolean | null> {
    var refs = await git(['for-each-ref', '--contains', sha, '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'], repoPath)
    if (!refs.ok) return null
    return refs.out.split('\n').filter(Boolean).length > 0
  }

  /**
   * One repository: its uncommitted and ignored entries, a detached HEAD no ref
   * holds, and (plugin repositories, whose whole folder a removal deletes) its
   * stash and the commits on local branches that no remote-tracking ref holds.
   */
  async function probeRepo(repo: WorkspaceRepo, kind: 'git' | 'plugin', mergedCheck?: () => Promise<boolean | null>,
    collectIgnored?: string[], byContent?: boolean): Promise<WorkspaceRepoProbe> {
    var p = P.resolve(repo.path)
    var base = { path: p, ...(repo.name ? { name: repo.name } : {}) }
    if (!(await isDir(p))) return Object.assign(base, { exists: false, dirty: false, changes: 0, unreadable: false, merged: null })
    // -z: a path with a space, a quote or a non-ASCII letter comes as it is, never quoted ("sp ace/"),
    // so an ignored folder named so is looked through like any other; a rename's second path is skipped.
    var st = await git(['status', '--porcelain=v1', '-z', '--ignored'], p)
    if (!st.ok) return Object.assign(base, { exists: true, dirty: false, changes: 0, unreadable: true, error: gitErr(st), merged: null })
    var parts = st.out ? st.out.split('\0') : []
    var lines: string[] = []
    for (var z = 0; z < parts.length; z++) {
      if (!parts[z]) continue
      lines.push(parts[z])
      if (/^[RC]/.test(parts[z])) z++
    }
    var ignored = lines.filter((l) => l.indexOf('!! ') === 0).map((l) => l.slice(3))
    var changes = lines.length - ignored.length
    var out: WorkspaceRepoProbe = Object.assign(base, { exists: true, dirty: changes > 0, changes: changes, unreadable: false, merged: null as boolean | null })
    if (ignored.length) { out.ignored = ignored.slice(0, 8); out.ignoredCount = ignored.length }
    if (collectIgnored) for (var i = 0; i < ignored.length; i++) collectIgnored.push(ignored[i])
    var br = await git(['symbolic-ref', '--short', '-q', 'HEAD'], p)
    var onBranch = br.ok && !!br.out
    if (onBranch) out.branch = br.out
    var head = await git(['rev-parse', '--verify', '-q', 'HEAD'], p)
    // Detached on a commit no ref holds: removing the folder loses it (unknown counts as lost).
    if (head.ok && head.out && !onBranch && (await onSomeRef(p, head.out)) !== true) out.lostHead = true
    if (kind === 'plugin') {
      out.stashed = (await git(['rev-parse', '--verify', '-q', 'refs/stash'], p)).ok
      if (!head.ok) {
        out.unpushed = 0
        out.merged = true
      } else {
        var n = await git(['rev-list', '--count', '--branches', '--not', '--remotes'], p)
        if (n.ok && /^\d+$/.test(n.out)) {
          out.unpushed = Number(n.out)
          out.merged = out.unpushed === 0
          // A re-check: commits a review merged with new hashes are on the upstream by content.
          if (byContent && out.unpushed > 0 && (await branchesOnUpstream(p))) {
            out.pushedByContent = true
            out.merged = true
          }
        }
      }
    } else if (mergedCheck) {
      try { out.merged = await mergedCheck() } catch { out.merged = null }
    }
    return out
  }

  /** Folders at most `depth` below `start` holding a `.git` entry. `truncated`: the budget ran out or a folder could not be read. */
  async function findRepos(start: string, depth: number, budget: { left: number }): Promise<{ found: string[]; truncated: boolean }> {
    var found: string[] = []
    var truncated = false
    var queue: Array<{ dir: string; d: number }> = [{ dir: start, d: 0 }]
    while (queue.length) {
      var cur = queue.shift()!
      if (budget.left <= 0) { truncated = true; break }
      budget.left--
      var entries: Array<{ name: string; isDirectory(): boolean; isSymbolicLink(): boolean }>
      try { entries = await fsp.readdir(cur.dir, { withFileTypes: true }) } catch { truncated = true; continue }
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i]
        if (e.name === '.git') { found.push(cur.dir); continue }
        if (cur.d < depth && e.isDirectory() && !e.isSymbolicLink() && e.name !== 'node_modules') queue.push({ dir: P.join(cur.dir, e.name), d: cur.d + 1 })
      }
    }
    return { found: found, truncated: truncated }
  }

  async function gitBranchMerged(sourceRepo: string, branch: string, baseRef: { name?: string; sha?: string } | undefined,
    byContent?: boolean): Promise<{ tip?: string; merged: boolean | null; byContent?: boolean }> {
    var tipR = await git(['rev-parse', '--verify', '-q', 'refs/heads/' + branch], sourceRepo)
    if (!tipR.ok || !tipR.out) return { merged: true }
    var tip = tipR.out
    if (baseRef && baseRef.sha && baseRef.sha === tip) return { tip: tip, merged: true }
    var cands: string[] = []
    if (baseRef && baseRef.name && validRef(baseRef.name)) cands.push(baseRef.name, baseRef.name + '@{upstream}')
    for (var i = 0; i < cands.length; i++) {
      var exists2 = await git(['rev-parse', '--verify', '-q', cands[i]], sourceRepo)
      if (!exists2.ok) continue
      var anc = await git(['merge-base', '--is-ancestor', tip, cands[i]], sourceRepo)
      if (anc.ok) return { tip: tip, merged: true }
    }
    var refs = await git(['for-each-ref', '--contains', tip, '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'], sourceRepo)
    if (!refs.ok) return { tip: tip, merged: null }
    var others = refs.out.split('\n').filter((r) => r && r !== 'refs/heads/' + branch)
    if (others.length > 0) return { tip: tip, merged: true }
    // A re-check: its changes are on the base (or the base's upstream) under new hashes.
    for (var c = 0; byContent && c < cands.length; c++) {
      if (!(await git(['rev-parse', '--verify', '-q', cands[c]], sourceRepo)).ok) continue
      if (await onUpstreamByContent(sourceRepo, cands[c], tip)) return { tip: tip, merged: true, byContent: true }
    }
    return { tip: tip, merged: false }
  }

  // ── re-check of a kept workspace (`recheck`): fetch first, then merged by content too ──

  /**
   * Is every change of `tip` beyond `upstream` already on `upstream`? `git cherry` marks a
   * commit '-' when a commit with the same patch is there (a review that rebased or
   * cherry-picked it gives it a new hash). A merge commit in the range is never accepted:
   * cherry skips merges, and a merge's own conflict resolution would be lost.
   */
  async function onUpstreamByContent(repoPath: string, upstream: string, tip: string): Promise<boolean> {
    var merges = await git(['rev-list', '--count', '--merges', upstream + '..' + tip], repoPath)
    if (!merges.ok || merges.out !== '0') return false
    var ch = await git(['cherry', upstream, tip], repoPath)
    if (!ch.ok) return false
    var lines = ch.out ? ch.out.split('\n').filter(Boolean) : []
    if (!lines.every((l) => l.charAt(0) === '-')) return false
    // cherry ignores whitespace: a change that differs only in it would be lost. Confirm exactly.
    return samePatchesUpstream(repoPath, upstream, tip, lines.length)
  }

  /** The exact patch id (`--verbatim`: whitespace counts) of every commit `git log` lists; null when it could not tell. */
  async function verbatimPatchIds(repoPath: string, logArgs: string[]): Promise<{ ids: string[]; commits: number } | null> {
    var env = cleanEnv({ LC_ALL: 'C' })
    var lg = await run('git', ['log', '--no-merges', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--no-show-signature',
      '--binary', '--format=commit %H', '-p'].concat(logArgs), { cwd: repoPath, timeoutMs: GIT_TIMEOUT_MS, env: env, stdoutCap: PATCH_CAP })
    if (lg.code !== 0 || lg.spawnError || lg.timedOut || lg.overflow) return null
    // Bytes that are not UTF-8 decode to U+FFFD on both sides: two different ones would look equal.
    if (lg.stdout.indexOf('\uFFFD') >= 0) return null
    if (!lg.stdout.trim()) return { ids: [], commits: 0 }
    var pid = await run('git', ['patch-id', '--verbatim'], { cwd: repoPath, input: lg.stdout, timeoutMs: GIT_TIMEOUT_MS, env: env })
    if (pid.code !== 0 || pid.spawnError || pid.timedOut || pid.overflow) return null
    var ids: string[] = []
    var rows = pid.stdout.split('\n')
    for (var i = 0; i < rows.length; i++) {
      var m = /^([0-9a-f]{40,64}) [0-9a-f]{40,64}$/.exec(rows[i].trim())
      if (m) ids.push(m[1])
    }
    return { ids: ids, commits: ids.length }
  }

  /**
   * Every one of the `expected` commits of upstream..tip has a commit on the upstream (since
   * they parted) with the very same patch. A commit with no patch, or one too large to read,
   * is not proven, so the answer is no.
   */
  async function samePatchesUpstream(repoPath: string, upstream: string, tip: string, expected: number): Promise<boolean> {
    if (expected === 0) return true
    var mine = await verbatimPatchIds(repoPath, [upstream + '..' + tip])
    if (!mine || mine.commits !== expected) return false
    // NUL-separated, so a path git would quote is named as it is (a mangled one only fails closed).
    var names = await git(['log', '-z', '--no-merges', '--no-renames', '--format=', '--name-only', upstream + '..' + tip], repoPath)
    if (!names.ok) return false
    var paths = names.out.split('\0').map((x) => x.replace(/^\n+/, '')).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i)
    if (!paths.length || paths.length > PATCH_MAX_PATHS) return false
    // Only upstream commits that touch these paths can carry the same patch; --full-diff keeps each whole.
    var theirs = await verbatimPatchIds(repoPath, ['--full-diff', tip + '..' + upstream, '--'].concat(paths.map((x) => ':(literal)' + x)))
    if (!theirs) return false
    return mine.ids.every((id) => theirs!.ids.indexOf(id) >= 0)
  }

  /** Plugin repositories: every local branch holding commits no remote holds has them on its remote upstream by content. */
  async function branchesOnUpstream(repoPath: string): Promise<boolean> {
    var heads = await git(['for-each-ref', '--format=%(refname)%09%(upstream)', 'refs/heads'], repoPath)
    if (!heads.ok) return false
    var lines = heads.out ? heads.out.split('\n').filter(Boolean) : []
    for (var i = 0; i < lines.length; i++) {
      var parts = lines[i].split('\t')
      var ref = parts[0]
      var up = parts[1] || ''
      if (ref.indexOf('refs/heads/') !== 0) return false
      var n = await git(['rev-list', '--count', ref, '--not', '--remotes'], repoPath)
      if (!n.ok || !/^\d+$/.test(n.out)) return false
      if (n.out === '0') continue
      // Only a remote upstream counts: a local one is not pushed anywhere.
      if (up.indexOf('refs/remotes/') !== 0) return false
      if (!(await onUpstreamByContent(repoPath, up, ref))) return false
    }
    return true
  }

  /** The remote to fetch for a base ref: its branch's remote, the remote its name starts with, '' for all, null for none. */
  async function baseRemote(repoPath: string, baseName: string | undefined): Promise<string | null> {
    if (baseName && validRef(baseName)) {
      var cfg = await git(['config', '--get', 'branch.' + baseName + '.remote'], repoPath)
      if (cfg.ok && cfg.out && cfg.out !== '.' && validRef(cfg.out)) return cfg.out
    }
    var rl = await git(['remote'], repoPath)
    if (!rl.ok) return ''
    var remotes = rl.out ? rl.out.split('\n').filter(Boolean) : []
    if (!remotes.length) return null
    var best = ''
    for (var i = 0; i < remotes.length; i++) {
      if (baseName && validRef(remotes[i]) && baseName.indexOf(remotes[i] + '/') === 0 && remotes[i].length > best.length) best = remotes[i]
    }
    return best
  }

  /** Bring remote-tracking refs up to date (`remote` '' = every remote). No tags, no gc, no prompt; null when it worked, else why. */
  async function fetchRemotes(repoPath: string, remote: string): Promise<string | null> {
    var args = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'credential.interactive=false',
      'fetch', '--quiet', '--no-tags', remote || '--all']
    var r = await run('git', args, { cwd: repoPath, timeoutMs: FETCH_TIMEOUT_MS, group: true, env: await fetchEnv(repoPath) })
    if (r.code === 0 && !r.spawnError && !r.timedOut) return null
    return gitErr({ err: (r.spawnError || (r.timedOut ? 'git fetch timed out' : '') || r.stderr).trim(), code: r.code })
  }

  /** The repositories a plugin workspace holds now: the recorded ones plus what listRepos answers today. */
  async function currentRepos(spec: WorkspaceProviderSpec | null, root: string, recorded: WorkspaceRepo[], inputs: unknown,
    problems: string[]): Promise<{ repos: WorkspaceRepo[]; blocked: boolean }> {
    var repos = recorded.slice()
    if (!spec) {
      problems.push('the provider is not configured on this host, so its repositories cannot be listed')
      return { repos: repos, blocked: true }
    }
    if (spec.operations && spec.operations.indexOf('listRepos') < 0) return { repos: repos, blocked: false }
    try {
      var listed = await runProvider(spec, 'listRepos', { root: root, inputs: inputs && typeof inputs === 'object' ? inputs : {} })
      var raw = Array.isArray(listed.repos) ? listed.repos : []
      var seen: string[] = []
      for (var i = 0; i < repos.length; i++) seen.push(await realish(repos[i].path))
      for (var j = 0; j < raw.length && repos.length < 64; j++) {
        var r = raw[j] as Record<string, unknown>
        if (!r || typeof r.path !== 'string') continue
        var abs = P.resolve(root, r.path)
        if (!isInside(abs, root)) continue
        var real = await realish(abs)
        if (seen.indexOf(real) >= 0) continue
        seen.push(real)
        repos.push({ path: abs, ...(typeof r.name === 'string' ? { name: r.name.slice(0, 120) } : {}) })
      }
      return { repos: repos, blocked: false }
    } catch (err) {
      problems.push('could not list its repositories (' + errText(err) + ')')
      return { repos: repos, blocked: true }
    }
  }

  async function probe(args: Record<string, unknown>, spec: WorkspaceProviderSpec | null): Promise<WorkspaceProbe> {
    var provider = String(args.provider)
    var isGit = provider === GIT_ID
    var root = P.resolve(expandHome(String(args.root)))
    var recorded = Array.isArray(args.repos) ? (args.repos as unknown[]).filter((r): r is WorkspaceRepo => !!r && typeof (r as WorkspaceRepo).path === 'string').slice(0, 64) : []
    recorded = recorded.map((r) => ({ ...r, path: P.isAbsolute(r.path) ? r.path : P.join(root, r.path) }))
    var problems: string[] = []
    var out: WorkspaceProbe = { root: root, rootExists: await isDir(root), repos: [], clean: true, merged: true, problems: problems }
    var recheck = args.recheck === true
    var fetchFailed: string[] = []
    if (recheck) out.rechecked = true
    var blocked = false
    var unlisted: string[] = []
    var repos = recorded
    if (isGit) {
      var branch = typeof args.branch === 'string' && validRef(args.branch) ? args.branch : undefined
      var sourceRepo = typeof args.sourceRepo === 'string' ? P.resolve(args.sourceRepo) : undefined
      var bm: { tip?: string; merged: boolean | null; byContent?: boolean } = { merged: null }
      if (branch && sourceRepo && (await isDir(sourceRepo))) {
        var baseRef = args.baseRef as { name?: string; sha?: string } | undefined
        var byContent = false
        if (recheck) {
          var remote = await baseRemote(sourceRepo, baseRef && baseRef.name)
          var fetchErr = remote === null ? null : await fetchRemotes(sourceRepo, remote)
          if (fetchErr) {
            fetchFailed.push(sourceRepo)
            problems.push('could not fetch ' + (remote || 'the remotes') + ' of ' + sourceRepo + ' (' + fetchErr + ')')
          } else byContent = true
        }
        bm = await gitBranchMerged(sourceRepo, branch, baseRef, byContent)
      } else if (branch) {
        problems.push('the source repository ' + (sourceRepo || '(unknown)') + ' is gone, so the branch cannot be checked')
      }
      out.branch = branch
      out.branchTip = bm.tip
      out.branchMerged = bm.merged
      if (bm.merged === true && bm.byContent) out.branchMergedByContent = true
      // The worktree is the root itself, whatever the task row says its repositories are.
      var named = recorded[0] && P.resolve(recorded[0].path) === root ? recorded[0].name : undefined
      var ignoredAll: string[] = []
      out.repos.push(await probeRepo({ path: root, ...(named ? { name: named } : {}) }, 'git', async () => bm.merged, ignoredAll))
      // `git worktree remove` deletes ignored folders: one that holds a repository holds work git cannot see.
      // An installed dependency folder (node_modules, web/node_modules) is not looked through: it is
      // made again by an install, and its thousands of package folders used up the budget of every
      // JS workspace, which was then kept forever (2026-11-24: 10 of 12 completed tasks' worktrees
      // on the Mac, about 1.6 GB each).
      var budget = { left: 1000 }
      for (var g = 0; g < ignoredAll.length && out.rootExists; g++) {
        if (!/\/$/.test(ignoredAll[g])) continue
        if (/(^|\/)node_modules\//.test(ignoredAll[g])) continue
        var inIgnored = await findRepos(P.join(root, ignoredAll[g]), 2, budget)
        unlisted = unlisted.concat(inIgnored.found)
        if (inIgnored.truncated) blocked = true
      }
      if (blocked) problems.push('could not look through every ignored folder for repositories')
    } else {
      if (out.rootExists) {
        var cur = await currentRepos(spec, root, recorded, args.inputs, problems)
        repos = cur.repos
        blocked = cur.blocked
        var known: string[] = []
        for (var k = 0; k < repos.length; k++) known.push(await realish(repos[k].path))
        var scan = await findRepos(root, SCAN_DEPTH, { left: SCAN_MAX_DIRS })
        for (var s = 0; s < scan.found.length; s++) {
          if (known.indexOf(await realish(scan.found[s])) < 0) unlisted.push(scan.found[s])
        }
        if (scan.truncated) {
          blocked = true
          problems.push('could not look through every folder for repositories (more than ' + SCAN_MAX_DIRS + ' folders, or one could not be read)')
        }
      }
      if (repos.length === 0 && out.rootExists) problems.push('the provider listed no repositories to check')
      var fetched = recheck ? await fetchEach(repos, problems, fetchFailed) : []
      for (var i = 0; i < repos.length; i++) out.repos.push(await probeRepo(repos[i], 'plugin', undefined, undefined, fetched[i] === true))
    }
    if (unlisted.length) {
      out.unlisted = unlisted.slice(0, 20)
      for (var u = 0; u < out.unlisted.length; u++) problems.push(out.unlisted[u] + ': a repository Walnut was not told about')
    }
    for (var j = 0; j < out.repos.length; j++) {
      var r = out.repos[j]
      var label = r.name || P.basename(r.path)
      if (r.unreadable) problems.push(label + ': could not be read (' + (r.error || 'git failed') + ')')
      if (r.dirty) problems.push(label + ': ' + r.changes + ' uncommitted change' + (r.changes === 1 ? '' : 's'))
      if (r.stashed) problems.push(label + ': has stashed changes')
      if (r.lostHead) problems.push(label + ': its HEAD is a detached commit that no branch holds')
      if (r.exists && r.merged === false) {
        problems.push(label + ': ' + (isGit ? 'branch ' + (out.branch || '') + ' has commits that are not merged or pushed anywhere'
          : (r.unpushed || 0) + ' commit' + (r.unpushed === 1 ? '' : 's') + ' on local branches ' + (r.unpushed === 1 ? 'is' : 'are') + ' not pushed'))
      }
      if (r.exists && r.merged === null && !r.unreadable) problems.push(label + ': could not tell whether its commits are ' + (isGit ? 'merged' : 'pushed'))
    }
    // Fail closed: whatever could not be checked, or was never listed, keeps the workspace.
    out.clean = !blocked && unlisted.length === 0
      && out.repos.every((r) => !r.dirty && !r.unreadable && !r.stashed && !r.lostHead)
      && !(!isGit && repos.length === 0 && out.rootExists)
    out.merged = isGit
      ? out.branchMerged === true
      : out.repos.every((r) => !r.exists || r.merged === true)
    if (fetchFailed.length) out.fetchFailed = fetchFailed
    if (blocked) out.blocked = true
    return out
  }

  /**
   * A background fetch never asks the person anything: no terminal prompt, no askpass program
   * (an empty GIT_ASKPASS also stops git from falling back to core.askPass or SSH_ASKPASS), no
   * credential helper prompt, and ssh in batch mode unless the user set their own ssh command.
   */
  async function fetchEnv(repoPath: string): Promise<Record<string, string | undefined>> {
    var env = cleanEnv({ LC_ALL: 'C', GCM_INTERACTIVE: 'never', SSH_ASKPASS_REQUIRE: 'never', GIT_ASKPASS: '' })
    delete env.SSH_ASKPASS
    if (!env.GIT_SSH_COMMAND && !env.GIT_SSH) {
      var own = await git(['config', '--get', 'core.sshCommand'], repoPath)
      if (!(own.ok && own.out)) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes'
    }
    return env
  }

  /** A re-check fetches every repository of a plugin workspace, a few at once; true at each index whose fetch worked. */
  async function fetchEach(repos: WorkspaceRepo[], problems: string[], failed: string[]): Promise<boolean[]> {
    var ok: boolean[] = []
    var next = 0
    var worker = async () => {
      while (next < repos.length) {
        var at = next++
        var p = P.resolve(repos[at].path)
        if (!(await isDir(p))) continue
        var rl = await git(['remote'], p)
        if (rl.ok && !rl.out) continue
        var err = rl.ok ? await fetchRemotes(p, '') : gitErr(rl)
        if (err) {
          failed.push(p)
          problems.push((repos[at].name || P.basename(p)) + ': could not fetch its remotes (' + err + ')')
        } else ok[at] = true
      }
    }
    var workers: Array<Promise<void>> = []
    for (var w = 0; w < FETCH_PARALLEL; w++) workers.push(worker())
    await Promise.all(workers)
    return ok
  }

  // ── removal ──

  async function removeWork(args: Record<string, unknown>, job: WorkspaceJob, spec: WorkspaceProviderSpec | null): Promise<Record<string, unknown>> {
    var provider = String(args.provider)
    var root = P.resolve(expandHome(String(args.root)))
    var forb = await checkForbidden(root, 'workspace root')
    if (forb) throw coded(forb, 'forbidden_path')
    if (typeof args.anchor === 'string' && isInside(await realish(args.anchor), await realish(root))) {
      throw coded('workspace root ' + root + ' contains the folder the task was started from; Walnut will not remove it', 'forbidden_path')
    }
    job.progress = 'Checking every repository'
    var pr = await probe(args, spec)
    if (!pr.clean) throw coded('kept: ' + pr.problems.join('; '), 'not_clean', { probe: pr })
    // A plugin workspace's unpushed commits live only in the folder the provider deletes,
    // so it must be merged whatever the caller asked; a git worktree's live on its branch.
    var requireMerged = args.requireMerged === true || provider !== GIT_ID
    if (requireMerged && !pr.merged) throw coded('kept: ' + pr.problems.join('; '), 'not_merged', { probe: pr })
    if (provider === GIT_ID) {
      var wt = await realish(worktreesRoot())
      var rootReal = await realish(root)
      var rel = P.relative(wt, rootReal)
      if (!isInside(rootReal, wt) || rootReal === wt || rel.split(P.sep).length < 2) {
        throw coded('workspace root ' + root + ' is not inside the Walnut worktrees folder ' + wt, 'forbidden_path')
      }
      var sourceRepo = typeof args.sourceRepo === 'string' ? P.resolve(args.sourceRepo) : ''
      if (!sourceRepo || !(await isDir(sourceRepo))) throw coded('the source repository ' + (sourceRepo || '(unknown)') + ' is gone', 'source_missing', { probe: pr })
      if (isInside(await realish(sourceRepo), rootReal)) throw coded('workspace root contains the source repository', 'forbidden_path')
      if (pr.rootExists) {
        job.progress = 'Removing the worktree'
        var rm = await git(['worktree', 'remove', root], sourceRepo, 5 * 60_000)
        if (!rm.ok) throw coded('git worktree remove refused: ' + gitErr(rm), 'git_failed', { probe: pr })
      }
      await git(['worktree', 'prune'], sourceRepo)
      var branchDeleted = false
      var branchKept = false
      var keptWhy = ''
      if (pr.branch && pr.branchTip) {
        // The branch name comes from the task row: delete only a branch Walnut names
        // (walnut/…) that no worktree has checked out, never e.g. a tampered "main". A branch
        // merged only by content has its own commits (and reflog) nowhere else: it stays.
        if (args.deleteBranch !== 'if-merged') keptWhy = 'the removal was asked to keep it'
        else if (pr.branchMerged !== true) keptWhy = 'it holds commits that are not merged anywhere'
        else if (pr.branchMergedByContent) keptWhy = 'its commits are on the upstream only as rebased copies, so the branch keeps the originals'
        else if (pr.branch.indexOf('walnut/') !== 0) keptWhy = 'it is not a branch Walnut made'
        if (!keptWhy) {
          var still = await git(['worktree', 'list', '--porcelain'], sourceRepo)
          if (!still.ok || parseWorktreeList(still.out).some((e) => e.branch === 'refs/heads/' + pr.branch)) keptWhy = 'another worktree may have it checked out'
        }
        if (!keptWhy) {
          var del = await git(['update-ref', '-d', 'refs/heads/' + pr.branch, pr.branchTip], sourceRepo)
          branchDeleted = del.ok
          if (!del.ok) keptWhy = 'git could not delete it (' + gitErr(del) + ')'
        }
        branchKept = !branchDeleted
      }
      await fsp.rmdir(P.dirname(root)).catch(() => {})
      return {
        removed: true, root: root, rootGone: !(await exists(root)), branchDeleted: branchDeleted, branchKept: branchKept,
        ...(branchKept && keptWhy ? { branchKeptReason: keptWhy } : {}), probe: pr,
      }
    }
    if (!spec) throw coded('unknown workspace provider: ' + provider, 'unknown_provider')
    var regions = await pluginRegions(spec)
    var rootReal2 = await realish(root)
    if (!regions.some((reg) => isInside(rootReal2, reg) && rootReal2 !== reg)) {
      throw coded('workspace root ' + root + ' is outside the folders a workspace may live in', 'forbidden_path')
    }
    job.progress = 'Asking ' + spec.displayName + ' to remove it'
    await runProvider(spec, 'remove', {
      root: root, repos: pr.repos.map((r) => ({ path: r.path, ...(r.name ? { name: r.name } : {}) })),
      inputs: args.inputs && typeof args.inputs === 'object' ? args.inputs : {},
      ...(typeof args.anchor === 'string' ? { anchor: args.anchor } : {}),
    }, (line) => { job.progress = line })
    return { removed: true, root: root, rootGone: !(await exists(root)), probe: pr }
  }

  // ── plugin create ──

  async function pluginCreate(spec: WorkspaceProviderSpec, args: Record<string, unknown>, job: WorkspaceJob): Promise<Record<string, unknown>> {
    var anchor = P.resolve(expandHome(String(args.anchor)))
    var forb = await checkForbidden(anchor, 'folder')
    if (forb) throw coded(forb, 'forbidden_path')
    var wtReal = await realish(worktreesRoot())
    if (isInside(await realish(anchor), wtReal)) throw coded(anchor + ' is already inside a Walnut workspace; nested workspaces are refused', 'nested')
    job.progress = 'Starting ' + spec.displayName
    var markerRoot = spec.markers ? await findMarker(anchor, spec.markers) : null
    var res = await runProvider(spec, 'create', {
      anchor: anchor, name: slugify(args.name),
      ...(markerRoot ? { markerRoot: markerRoot } : {}),
      ...(typeof args.taskId === 'string' ? { taskId: args.taskId } : {}),
      ...(typeof args.title === 'string' ? { title: String(args.title).slice(0, 300) } : {}),
      ...(validRef(args.baseRef) ? { baseRef: args.baseRef } : {}),
      inputs: args.inputs && typeof args.inputs === 'object' ? args.inputs : {},
    }, (line) => { job.progress = line })
    var regions = await pluginRegions(spec)
    var bad = await checkCreatedRoot(res.root, regions, anchor, true)
    if (bad) throw coded(bad + '. Nothing was removed; check the provider.', 'unsafe_result')
    var root = String(res.root)
    if (!(await isDir(root))) throw coded('the provider reported ' + root + ' but no folder exists there', 'unsafe_result')
    var cwd = typeof res.cwd === 'string' && res.cwd ? P.resolve(root, res.cwd) : root
    if (!isInside(cwd, root) || !(await isDir(cwd))) cwd = root
    var reposRaw = Array.isArray(res.repos) ? res.repos : []
    if (reposRaw.length === 0 && (!spec.operations || spec.operations.indexOf('listRepos') >= 0)) {
      try {
        var listed = await runProvider(spec, 'listRepos', { root: root, inputs: args.inputs || {} })
        reposRaw = Array.isArray(listed.repos) ? listed.repos : []
      } catch { /* the probe will say it has nothing to check */ }
    }
    var repos: WorkspaceRepo[] = []
    for (var i = 0; i < reposRaw.length && repos.length < 64; i++) {
      var r = reposRaw[i] as Record<string, unknown>
      if (!r || typeof r.path !== 'string') continue
      var rp = P.resolve(root, r.path)
      if (!isInside(rp, root)) continue
      repos.push({ path: rp, ...(typeof r.name === 'string' ? { name: r.name.slice(0, 120) } : {}), ...(typeof r.branch === 'string' ? { branch: r.branch.slice(0, 200) } : {}) })
    }
    return {
      provider: spec.id, root: root, cwd: cwd, repos: repos,
      ...(typeof res.branch === 'string' ? { branch: res.branch.slice(0, 200) } : {}),
    }
  }

  // ── project scripts ('workspace-scripts-v1') ──

  /**
   * The repository's scripts file, `walnut.json` at the git top of `dir` (dir
   * itself outside git). Only read here; the server parses it.
   */
  /**
   * The repository's scripts file at the git top of `dir`, with the repository's
   * identity (its common git dir, the same for the checkout and every worktree
   * of it). With `ref`, the file as committed there (what a new worktree made
   * from it will hold), not the working copy.
   */
  async function scriptsFile(args: Record<string, unknown>): Promise<WorkspaceReply> {
    if (!isAbsPathString(args.dir)) return fail('workspace.scriptsFile: dir must be an absolute path', 'bad_args')
    var ref = typeof args.ref === 'string' && args.ref ? args.ref : null
    if (ref !== null && !validRef(ref)) {
      return fail('workspace.scriptsFile: ref is not a plain git ref', 'bad_args')
    }
    var dir = P.resolve(expandHome(String(args.dir)))
    if (!(await isDir(dir))) return fail('the folder ' + dir + ' does not exist on this host', 'bad_anchor')
    var top = await git(['rev-parse', '--show-toplevel'], dir)
    var base = top.ok && top.out ? top.out : dir
    if (await checkForbidden(base, 'folder')) return { ok: true, dir: base, file: null }
    // Relative in the checkout itself (".git"), absolute in a worktree.
    var common = top.ok ? await git(['rev-parse', '--git-common-dir'], base) : null
    var head: WorkspaceReply = { ok: true, dir: base }
    if (common && common.ok && common.out) head.repo = await realish(P.resolve(base, common.out))
    for (var i = 0; i < SCRIPT_FILES.length; i++) {
      var file = P.join(base, SCRIPT_FILES[i])
      if (ref !== null) {
        if (!top.ok) return Object.assign(head, { file: null })
        var shown = await git(['show', ref + ':' + SCRIPT_FILES[i]], base)
        if (!shown.ok) continue
        if (shown.out.length > SCRIPT_FILE_MAX) return Object.assign(head, { file: { name: SCRIPT_FILES[i], path: file, error: 'larger than 64 KB' } })
        return Object.assign(head, { file: { name: SCRIPT_FILES[i], path: file, content: shown.out, ref: ref } })
      }
      var st = await fsp.stat(file).catch(() => null)
      if (!st || !st.isFile()) continue
      if (typeof st.size === 'number' && st.size > SCRIPT_FILE_MAX) {
        return Object.assign(head, { file: { name: SCRIPT_FILES[i], path: file, error: 'larger than 64 KB' } })
      }
      var content = await fsp.readFile(file, 'utf8').catch((err: unknown) => { throw coded('could not read ' + file + ': ' + errText(err), 'read_failed') })
      if (content.length > SCRIPT_FILE_MAX) return Object.assign(head, { file: { name: SCRIPT_FILES[i], path: file, error: 'larger than 64 KB' } })
      return Object.assign(head, { file: { name: SCRIPT_FILES[i], path: file, content: content } })
    }
    return Object.assign(head, { file: null })
  }

  // eslint-disable-next-line no-control-regex
  var ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>]/g
  // eslint-disable-next-line no-control-regex
  var CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g
  function plainText(s: string): string {
    return s.replace(ANSI_RE, '').replace(CTRL_RE, '')
  }

  /** The user's login shell runs the line (its profile sets PATH); a shell without POSIX `-c` falls back to sh. */
  function scriptShell(): string {
    var login = typeof deps.env.SHELL === 'string' && P.isAbsolute(deps.env.SHELL) ? deps.env.SHELL : '/bin/sh'
    var name = P.basename(login)
    return ['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh'].indexOf(name) >= 0 ? login : '/bin/sh'
  }

  /** One script run: its own process group, a deadline, the output's tail and its last line as progress. */
  function spawnScript(command: string, cwd: string, env: Record<string, string>, timeoutMs: number, job: WorkspaceJob, endGroup: boolean): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      var started = now()
      var tail = ''
      var lineBuf = ''
      var settled = false
      var timedOut = false
      var child: WorkspaceChild
      var killTimer: ReturnType<typeof setTimeout> | null = null
      var settleTimer: ReturnType<typeof setTimeout> | null = null
      var exitTimer: ReturnType<typeof setTimeout> | null = null
      var shell = scriptShell()
      try {
        var line = deps.scriptLine ? deps.scriptLine(command) : { command: command, env: {} }
        child = deps.spawn(shell, ['-l', '-c', line.command], {
          cwd: cwd, env: cleanEnv(Object.assign({}, env, line.env)), stdio: ['pipe', 'pipe', 'pipe'], detached: true,
        })
      } catch (err) {
        reject(coded('could not start ' + shell + ': ' + errText(err), 'spawn_failed'))
        return
      }
      function finish(code: number | null, signal: string | null) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (killTimer) clearTimeout(killTimer)
        if (settleTimer) clearTimeout(settleTimer)
        if (exitTimer) clearTimeout(exitTimer)
        // A timed-out run's group is killed even when its shell left on the TERM (a child
        // may ignore it); a teardown's leftovers go before its folder is removed.
        if (timedOut) stop('SIGKILL')
        else if (endGroup) stop('SIGTERM')
        resolve({
          exitCode: code, signal: signal, timedOut: timedOut, ms: now() - started, shell: P.basename(shell),
          output: plainText(tail).slice(-SCRIPT_TAIL),
        })
      }
      function stop(signal: string) {
        var pid = child.pid
        if (deps.killGroup && typeof pid === 'number' && pid > 1) {
          try { deps.killGroup(pid, signal); return } catch { /* the group is gone, or no group: the child itself */ }
        }
        // An exited child's kill() signals nothing (Node drops its handle at exit).
        try { child.kill(signal) } catch { /* already gone */ }
      }
      var timer = setTimeout(() => {
        timedOut = true
        stop('SIGTERM')
        killTimer = setTimeout(() => stop('SIGKILL'), 3000)
        settleTimer = setTimeout(() => finish(null, 'SIGKILL'), 6000)
      }, timeoutMs)
      function onData(b: Buffer) {
        var s = b.toString('utf8')
        tail = (tail + s).slice(-SCRIPT_TAIL * 2)
        lineBuf += s
        var lines = lineBuf.split(/\r?\n|\r/)
        lineBuf = lines.pop() || ''
        if (lineBuf.length > LINE_CAP) lineBuf = lineBuf.slice(-LINE_CAP)
        for (var i = lines.length - 1; i >= 0; i--) {
          var t = plainText(lines[i]).trim()
          if (t) { job.progress = t.slice(0, 240); break }
        }
      }
      child.on('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(coded(err && err.code === 'ENOENT' ? 'command not found: ' + shell : errText(err), 'spawn_failed'))
      })
      if (child.stdout) child.stdout.on('data', onData)
      if (child.stderr) child.stderr.on('data', onData)
      // As in run(): a background process the script left holding the pipes must not pin it.
      child.on('exit', (code, signal) => {
        if (settled || exitTimer) return
        exitTimer = setTimeout(() => {
          try { if (child.stdout && child.stdout.destroy) child.stdout.destroy() } catch { /* gone */ }
          try { if (child.stderr && child.stderr.destroy) child.stderr.destroy() } catch { /* gone */ }
          finish(code, signal)
        }, EXIT_GRACE_MS)
      })
      child.on('close', (code, signal) => finish(code, signal))
      if (child.stdin) {
        // No input: a script that prompts reads end-of-file instead of hanging until its deadline.
        child.stdin.on('error', () => { /* closed early: harmless */ })
        child.stdin.end('')
      }
    })
  }

  /**
   * Validate a script run and start it as a job. It only ever runs inside a
   * workspace root: the git worktrees folder, or a region of its plugin provider.
   */
  async function runScript(cmd: Record<string, unknown>, spec: WorkspaceProviderSpec | null, h: string): Promise<WorkspaceReply> {
    if (typeof cmd.jobId !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(cmd.jobId)) return fail('workspace.runScript: jobId is required', 'bad_args')
    if (!isAbsPathString(cmd.root)) return fail('workspace.runScript: root must be an absolute path', 'bad_args')
    if (typeof cmd.command !== 'string' || !cmd.command.trim() || cmd.command.length > 20000 || cmd.command.indexOf('\0') >= 0) {
      return fail('workspace.runScript: command must be a non-empty line', 'bad_args')
    }
    var root = P.resolve(expandHome(String(cmd.root)))
    var forb = await checkForbidden(root, 'workspace root')
    if (forb) return fail(forb, 'forbidden_path')
    if (!(await isDir(root))) return fail('the workspace folder ' + root + ' does not exist on this host', 'bad_root')
    var rootReal = await realish(root)
    var regions = spec ? await pluginRegions(spec) : [await realish(worktreesRoot())]
    if (!regions.some((reg) => isInside(rootReal, reg) && rootReal !== reg)) {
      return fail('scripts run only inside a workspace; ' + root + ' is outside the folders a workspace may live in', 'forbidden_path')
    }
    var cwd = root
    if (cmd.cwd !== undefined) {
      if (!isAbsPathString(cmd.cwd)) return fail('workspace.runScript: cwd must be an absolute path', 'bad_args')
      var c = P.resolve(expandHome(String(cmd.cwd)))
      if (isInside(await realish(c), rootReal) && (await isDir(c))) cwd = c
    }
    var env: Record<string, string> = {}
    var rawEnv = cmd.env && typeof cmd.env === 'object' ? cmd.env as Record<string, unknown> : {}
    var keys = Object.keys(rawEnv).slice(0, 16)
    for (var i = 0; i < keys.length; i++) {
      var v = rawEnv[keys[i]]
      if (/^WALNUT_[A-Z0-9_]{1,40}$/.test(keys[i]) && typeof v === 'string' && v.length <= 4096 && v.indexOf('\0') < 0) env[keys[i]] = v
    }
    var secs = typeof cmd.timeoutSec === 'number' && Number.isFinite(cmd.timeoutSec) && cmd.timeoutSec > 0
      ? Math.min(SCRIPT_MAX_S, Math.floor(cmd.timeoutSec)) : SCRIPT_DEFAULT_S
    var command = String(cmd.command)
    var endGroup = cmd.endGroup === true
    var provider = spec ? spec.id : GIT_ID
    // The removal's key: a script and a removal of one workspace never run at once.
    return startJob(h, cmd.jobId, 'script', provider, provider + '|' + root, async (job) => {
      job.progress = 'Starting'
      var refused = deps.lineRefused ? await deps.lineRefused(command, cwd, h, env.WALNUT_TASK_ID) : null
      if (refused) throw coded(refused.why, refused.silent ? 'host_guard_silent' : 'host_guard')
      return spawnScript(command, cwd, env, secs * 1000, job, endGroup)
    })
  }

  // ── detect ──

  /** A detect step's suggested inputs: at most 16 fields of strings, booleans or string lists, small. */
  function detectInputs(raw: unknown): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    var out: Record<string, unknown> = {}
    var keys = Object.keys(raw as Record<string, unknown>).slice(0, 16)
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i]
      var v = (raw as Record<string, unknown>)[k]
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(k)) continue
      if (typeof v === 'string' && v.length <= 1000) out[k] = v
      else if (typeof v === 'boolean') out[k] = v
      else if (Array.isArray(v) && v.length <= 64 && v.every((x) => typeof x === 'string' && x.length <= 200)) out[k] = v.slice()
    }
    return Object.keys(out).length ? out : null
  }

  async function detect(args: Record<string, unknown>, h: string): Promise<WorkspaceReply> {
    if (!isAbsPathString(args.anchor)) return fail('workspace.detect: anchor must be an absolute path', 'bad_args')
    var anchor = P.resolve(expandHome(String(args.anchor)))
    var candidates: Record<string, unknown>[] = [await gitDetect(anchor)]
    var config = configs.get(h)
    var specs = config && typeof args.providersHash === 'string' && args.providersHash === config.hash ? config.providers : null
    if (!specs && args.providersHash !== undefined && args.providersHash !== null) {
      return fail('workspace providers are not configured on this host yet', 'providers_stale')
    }
    var budget = typeof args.budgetMs === 'number' && args.budgetMs > 0 ? Math.min(args.budgetMs, 60_000) : 20_000
    var plugin = (specs || []).map(async (spec): Promise<Record<string, unknown>> => {
      var base = { provider: spec.id, displayName: spec.displayName, priority: spec.priority, builtin: false }
      var markerRoot = spec.markers ? await findMarker(anchor, spec.markers) : null
      if (spec.markers && !markerRoot) return Object.assign(base, { claimed: false, reason: 'no ' + spec.markers.join(' / ') + ' here or above' })
      if (spec.operations && spec.operations.indexOf('detect') < 0) {
        return Object.assign(base, { claimed: !!markerRoot, ...(markerRoot ? { root: markerRoot } : { reason: 'no detect step' }) })
      }
      try {
        var res = await runProvider(spec, 'detect', { anchor: anchor, ...(markerRoot ? { markerRoot: markerRoot } : {}) }, undefined, Math.min(budget, opTimeoutMs(spec, 'detect')))
        var inputs = detectInputs(res.inputs)
        return Object.assign(base, {
          claimed: res.claimed === true,
          ...(typeof res.root === 'string' ? { root: res.root } : markerRoot ? { root: markerRoot } : {}),
          ...(typeof res.reason === 'string' ? { reason: res.reason.slice(0, 300) } : {}),
          ...(inputs ? { inputs: inputs } : {}),
        })
      } catch (err) {
        var code = (err as { code?: string }).code
        if (code === 'unsupported' && markerRoot) return Object.assign(base, { claimed: true, root: markerRoot })
        return Object.assign(base, { claimed: false, reason: errText(err).slice(0, 300) })
      }
    })
    candidates = candidates.concat(await Promise.all(plugin))
    candidates.sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0))
    return { ok: true, anchor: anchor, candidates: candidates }
  }

  // ── the command surface ──

  /**
   * `h` is the Walnut the command speaks for (the twin resolved it against the
   * socket); absent, the command's own `home`, '' when it names none.
   */
  async function handle(name: string, cmd: Record<string, unknown>, h?: string): Promise<WorkspaceReply> {
    var scope = typeof h === 'string' ? h : askedHome(cmd)
    try {
      if (name === 'workspace.configure') return await configure(cmd.config, scope)
      if (name === 'workspace.detect') return await detect(cmd, scope)
      if (name === 'workspace.scriptsFile') return await scriptsFile(cmd)
      if (name === 'workspace.job') {
        pruneJobs()
        var j = typeof cmd.jobId === 'string' ? jobs.get(jobKey(scope, cmd.jobId)) : undefined
        return { ok: true, job: j ? Object.assign({}, j) : null }
      }
      var provider = cmd.provider
      if (typeof provider !== 'string' || !provider) return fail(name + ': provider is required', 'bad_args')
      var spec: WorkspaceProviderSpec | null = null
      if (provider !== GIT_ID) {
        var found = pluginSpec(provider, cmd.providersHash, scope)
        if (isReply(found)) return found
        spec = found
      }
      if (name === 'workspace.create') {
        if (typeof cmd.jobId !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(cmd.jobId)) return fail('workspace.create: jobId is required', 'bad_args')
        if (!isAbsPathString(cmd.anchor)) return fail('workspace.create: anchor must be an absolute path', 'bad_args')
        if (cmd.inputs !== undefined && (typeof cmd.inputs !== 'object' || cmd.inputs === null || JSON.stringify(cmd.inputs).length > 65536)) {
          return fail('workspace.create: inputs must be a small JSON object', 'bad_args')
        }
        var anchor = P.resolve(expandHome(String(cmd.anchor)))
        var key = provider + '|' + anchor + '|' + slugify(cmd.name)
        var s = spec
        return startJob(scope, cmd.jobId, 'create', provider, key, (job) => (s ? pluginCreate(s, cmd, job) : gitCreate(cmd, job)))
      }
      if (name === 'workspace.runScript') return await runScript(cmd, spec, scope)
      if (!isAbsPathString(cmd.root)) return fail(name + ': root must be an absolute path', 'bad_args')
      if (name === 'workspace.status') return { ok: true, probe: await probe(cmd, spec) }
      if (name === 'workspace.repos') {
        if (!spec) return { ok: true, repos: [{ path: P.resolve(String(cmd.root)) }] }
        var listed = await runProvider(spec, 'listRepos', { root: P.resolve(String(cmd.root)), inputs: cmd.inputs || {} })
        return { ok: true, repos: Array.isArray(listed.repos) ? listed.repos : [] }
      }
      if (name === 'workspace.remove') {
        if (typeof cmd.jobId !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(cmd.jobId)) return fail('workspace.remove: jobId is required', 'bad_args')
        var s2 = spec
        return startJob(scope, cmd.jobId, 'remove', provider, provider + '|' + P.resolve(String(cmd.root)), (job) => removeWork(cmd, job, s2))
      }
      return fail('unknown workspace command: ' + name, 'bad_args')
    } catch (err) {
      return fail(name + ' failed: ' + errText(err))
    }
  }

  return {
    handle: handle,
    configure: configure,
    providersHash: (h?: string) => { var c = configs.get(h || ''); return c ? c.hash : null },
    // Exposed for tests and the deploy-time smoke.
    forbiddenReason: forbiddenReason,
    checkForbidden: checkForbidden,
    slugify: slugify,
    parseReply: parseReply,
    parseWorktreeList: parseWorktreeList,
    worktreesRoot: worktreesRoot,
    jobCount: () => jobs.size,
  }
}
