/**
 * Host runtime discovery, shared by both daemon twins: which PATH the daemon runs
 * with, whether `claude` is installed, whether it is the npm build that needs
 * Node.js, and where a node that actually RUNS lives (an old-glibc host keeps
 * nvm nodes that die with "GLIBC_2.27 not found", so presence is not enough).
 *
 * How each consumer gets it:
 *   - daemon-standalone.ts (bun binary) and session-shell.ts import it normally.
 *   - the factory body must reference NOTHING at module scope: every helper
 *     lives inside it and every capability (fs, exec, env) is passed in `deps`.
 *     Constructing it must stay side-effect free (the module-level exports below
 *     build one with no deps just to read its pure methods).
 */

import type {
  ClaudeKind, ClaudeProbe, DaemonPath, EnsureClaudeResult, HostPreflightResult, HostRuntimeDeps, SpawnedShell,
} from './host-runtime-types.js'

// Types and the shell snippet live in host-runtime-types.ts; this module stays their import path.
export { NODE_DISCOVERY_SHELL } from './host-runtime-types.js'
export type { ClaudeKind, ClaudeProbe, DaemonPath, EnsureClaudeResult, HostPreflightResult, HostRuntimeDeps, SpawnedShell }

/** Self-contained factory: see the file comment before adding any reference outside it. */
export function createHostRuntime(deps: HostRuntimeDeps) {
  var INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash'
  var messages = {
    install: INSTALL,
    // Word for word what host-readiness-problems.ts claudeMissingMessage /
    // claudeNeedsNodeMessage say for a host called "this host" (the daemon never
    // knows the label; the server swaps in the label by code, see
    // remote-session-manager.ts spawnGateSentence). The install command rides
    // the readiness problem's `commands`, not the sentence.
    claudeMissing: 'Claude Code is not installed on this host.',
    claudeNeedsNode: 'Claude Code on this host is the npm build and no working Node.js was found.'
      + ' Install the native build, which needs no Node.',
  }
  var LOGIN_MARK = '__WALNUT_LOGIN_PATH__='
  var LOGIN_END = '__WALNUT_LOGIN_PATH_END__'
  /**
   * A shell's PATH between two marks: start files print to stdout too, so an unmarked answer is never
   * read, and a newline inside PATH (`PATH="$(tool):$PATH"`, where the tool warns first) does not cut it.
   */
  var PRINT_MARKED_PATH = 'printf "\\n' + LOGIN_MARK + '%s' + LOGIN_END + '\\n" "$PATH"'
  var nodeCache: { key: string; path: string; dir: string | null; version: string } | null = null

  function now(): number { return deps.now ? deps.now() : Date.now() }
  function home(): string { return deps.env.HOME || '/root' }
  function base(p: string): string { var parts = p.split('/'); return parts[parts.length - 1] || '' }

  /** First bytes of a file (latin1) → what it needs to run. */
  function classifyHead(head: string): { kind: ClaudeKind; needsNode: boolean; interpreter?: string } {
    var magic = head.slice(0, 4)
    if (magic === '\x7fELF') return { kind: 'native', needsNode: false }
    var machO = ['\xfe\xed\xfa\xce', '\xfe\xed\xfa\xcf', '\xce\xfa\xed\xfe', '\xcf\xfa\xed\xfe', '\xca\xfe\xba\xbe']
    if (machO.indexOf(magic) >= 0) return { kind: 'native', needsNode: false }
    if (head.slice(0, 2) !== '#!') return { kind: 'unknown', needsNode: false }
    var nl = head.indexOf('\n')
    var tokens = head.slice(2, nl < 0 ? head.length : nl).trim().split(/\s+/).filter(Boolean)
    if (!tokens.length) return { kind: 'unknown', needsNode: false }
    var isNode = function (t: string) { var b = base(t); return b === 'node' || b === 'nodejs' }
    if (base(tokens[0]) === 'env') {
      // `env [-S] [VAR=val ...] node [flags]`: the program is the first plain word.
      for (var i = 1; i < tokens.length; i++) {
        var t = tokens[i]
        if (t.charAt(0) === '-' || t.indexOf('=') > 0) continue
        return isNode(t) ? { kind: 'npm', needsNode: true } : { kind: 'unknown', needsNode: false }
      }
      return { kind: 'unknown', needsNode: false }
    }
    if (isNode(tokens[0])) return { kind: 'npm', needsNode: true, interpreter: tokens[0] }
    return { kind: 'unknown', needsNode: false }
  }

  /** Newest first; names that are not versions sort last. */
  function compareVersionsDesc(a: string, b: string): number {
    var pa = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(a)
    var pb = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(b)
    if (!pa || !pb) return pa ? -1 : pb ? 1 : (a < b ? -1 : a > b ? 1 : 0)
    for (var i = 1; i <= 3; i++) {
      var d = Number(pb[i] || 0) - Number(pa[i] || 0)
      if (d) return d
    }
    return 0
  }

  /**
   * Where a runnable node may live, in search order: nvm (newest first), fnm,
   * volta, asdf, then the plain install dirs. Pure given `listDir`.
   */
  function nodeCandidateDirs(homeDir: string, env: Record<string, string | undefined>, listDir: (dir: string) => string[]): string[] {
    var out: string[] = []
    var versionsUnder = function (root: string, suffix: string) {
      var names = listDir(root).slice().sort(compareVersionsDesc)
      for (var i = 0; i < names.length; i++) out.push(root + '/' + names[i] + suffix)
    }
    versionsUnder((env.NVM_DIR || homeDir + '/.nvm') + '/versions/node', '/bin')
    var fnmRoots = [env.FNM_DIR, homeDir + '/.fnm', (env.XDG_DATA_HOME || homeDir + '/.local/share') + '/fnm', homeDir + '/Library/Application Support/fnm']
    for (var f = 0; f < fnmRoots.length; f++) {
      var fr = fnmRoots[f]
      if (fr) versionsUnder(fr + '/node-versions', '/installation/bin')
    }
    var volta = env.VOLTA_HOME || homeDir + '/.volta'
    versionsUnder(volta + '/tools/image/node', '/bin')
    out.push(volta + '/bin')
    var asdf = env.ASDF_DATA_DIR || homeDir + '/.asdf'
    versionsUnder(asdf + '/installs/nodejs', '/bin')
    out.push(asdf + '/shims')
    out.push(homeDir + '/.local/bin', homeDir + '/.npm-global/bin', '/usr/local/bin')
    var seen: Record<string, boolean> = {}
    return out.filter(function (d) { if (seen[d]) return false; seen[d] = true; return true })
  }

  /** The daemon's own fallback dirs, in priority order. The order applies among the FALLBACKS only. */
  function defaultExtraPaths(homeDir: string): string[] {
    return [
      homeDir + '/.toolbox/bin', homeDir + '/.local/bin', homeDir + '/.npm-global/bin',
      homeDir + '/.cargo/bin', homeDir + '/.pyenv/shims', homeDir + '/.bun/bin',
      '/usr/local/bin', '/usr/bin', '/bin', '/usr/local/sbin', '/usr/sbin', '/sbin',
    ]
  }

  /**
   * Daemon PATH = the user's own shell PATH, then our fallbacks, then whatever
   * the daemon inherited, first occurrence wins. The old order put the fallbacks
   * (/usr/local/bin, /usr/bin, ...) ahead of the user's rc PATH, so a node in a
   * system dir beat the one the user's rc chose; the inherited PATH is last
   * because it is whatever shell happened to launch the server.
   */
  function buildDaemonPath(userPath: string, extraPaths: string[], inheritedPath: string): string {
    var all = userPath.split(':').concat(extraPaths, inheritedPath.split(':'))
    var seen: Record<string, boolean> = {}
    var out: string[] = []
    for (var i = 0; i < all.length; i++) {
      var p = all[i]
      if (!p || seen[p] || !isPathDir(p)) continue
      seen[p] = true
      out.push(p)
    }
    return out.join(':')
  }

  /**
   * Whether `entry` can name a dir. Text a shell's start files print can end up between two colons
   * of a PATH (2026-12-22: a zsh theme's 360-character warning about LANG=C). A name over 255 bytes
   * makes the kernel answer ENAMETOOLONG, and execvp stops there instead of trying the next dir:
   * `env bash`, tar's gzip and nohup all failed on that host.
   */
  function isPathDir(entry: string): boolean {
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(entry)) return false
    return entry.split('/').every(function (name) { return Buffer.byteLength(name, 'utf-8') <= 255 })
  }

  /** Script for `<shell> -lc`: login files + the interactive rc, then a marked PATH line. */
  function loginShellScript(shellPath: string): string | null {
    var b = base(shellPath)
    if (['zsh', 'bash', 'sh', 'dash', 'ksh', 'mksh'].indexOf(b) < 0) return null
    var rc = b === 'zsh' ? '.zshrc' : b === 'bash' ? '.bashrc' : ''
    var source = rc ? '[ -f "$HOME/' + rc + '" ] && . "$HOME/' + rc + '" >/dev/null 2>&1; ' : ''
    return source + PRINT_MARKED_PATH
  }

  function parseLoginShellPath(stdout: string): string | null {
    var said = '\n' + stdout // the mark opens a line, the first one too
    var end = said.lastIndexOf(LOGIN_END)
    var start = end < 0 ? -1 : said.lastIndexOf('\n' + LOGIN_MARK, end)
    if (start < 0) return null // no end mark: the answer was cut, and its PATH is the front of the real one
    // An entry with a line break in it names no dir and is dropped alone (isPathDir).
    var v = said.slice(start + 1 + LOGIN_MARK.length, end).split(':').filter(isPathDir).join(':')
    return v.indexOf('/') >= 0 ? v : null
  }

  function isExecutable(p: string): boolean {
    if (!deps.fs) return false
    try {
      if (!deps.fs.statSync(p).isFile()) return false
      deps.fs.accessSync(p, deps.fs.constants.X_OK)
      return true
    } catch { return false }
  }

  function resolveOnPath(cmd: string, pathStr: string): string | null {
    if (cmd.indexOf('/') >= 0) return isExecutable(cmd) ? cmd : null
    var dirs = pathStr.split(':')
    for (var i = 0; i < dirs.length; i++) {
      if (dirs[i] && isExecutable(dirs[i] + '/' + cmd)) return dirs[i] + '/' + cmd
    }
    return null
  }

  function listDir(dir: string): string[] {
    try { return deps.fs ? (deps.fs.readdirSync(dir) as string[]) : [] } catch { return [] }
  }

  function readHead(p: string): string {
    if (!deps.fs) return ''
    var fd = -1
    try {
      fd = deps.fs.openSync(p, 'r')
      var buf = Buffer.alloc(256)
      var n = deps.fs.readSync(fd, buf, 0, 256, 0)
      return buf.toString('latin1', 0, n)
    } catch { return '' } finally {
      if (fd >= 0) { try { deps.fs.closeSync(fd) } catch { /* closed */ } }
    }
  }

  /** The env the login shell is asked in: a CLEAN one, so the daemon's own PATH cannot leak into its answer. */
  function loginShellEnv(): Record<string, string> {
    var clean: Record<string, string> = { PATH: '/usr/bin:/bin', TERM: 'dumb' }
    var keep = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR']
    for (var i = 0; i < keep.length; i++) { var v = deps.env[keep[i]]; if (v) clean[keep[i]] = v }
    clean.LANG = askLang()
    return clean
  }

  /**
   * LANG for a shell asked for its PATH. Under cron it is C (or unset), where a zsh theme can hang
   * or print a warning at each start. Only the ask gets this: the server and what it starts keep theirs.
   */
  function askLang(): string {
    var lang = deps.env.LANG
    return !lang || lang === 'C' || lang === 'POSIX' ? 'en_US.UTF-8' : lang
  }

  /** The env an rc file is sourced in: the server's own, with that LANG and no C locale over it. */
  function rcEnv(): Record<string, string | undefined> {
    var env: Record<string, string | undefined> = Object.assign({}, deps.env, { LANG: askLang() })
    var over = ['LC_ALL', 'LC_CTYPE']
    for (var i = 0; i < over.length; i++) { if (env[over[i]] === 'C' || env[over[i]] === 'POSIX') delete env[over[i]] }
    return env
  }

  /** The login shell to ask and its script, or null: none set, not one this asks, or not runnable. */
  function loginShellCommand(): { shell: string; script: string } | null {
    var shell = deps.env.SHELL
    if (!shell || !isExecutable(shell)) return null
    var script = loginShellScript(shell)
    return script ? { shell: shell, script: script } : null
  }

  /** Capture the user's login-shell PATH from a CLEAN env, so the daemon's own PATH cannot leak into it. */
  function captureLoginShellPathSync(): string | null {
    var cmd = deps.execFileSync ? loginShellCommand() : null
    if (!cmd || !deps.execFileSync) return null
    var out = ''
    try {
      out = String(deps.execFileSync(cmd.shell, ['-lc', cmd.script], {
        env: loginShellEnv(), encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1024 * 1024,
      }))
    } catch (e) { out = e && (e as { stdout?: unknown }).stdout ? String((e as { stdout?: unknown }).stdout) : '' }
    return parseLoginShellPath(out)
  }

  /** The rc files the fallback sources, each in the shells it tries, in order (those that exist). */
  function rcSourceCommands(homeDir: string): Array<{ shell: string; script: string }> {
    var out: Array<{ shell: string; script: string }> = []
    if (!deps.fs) return out
    var rcFiles = [homeDir + '/.zshrc', homeDir + '/.bashrc']
    for (var r = 0; r < rcFiles.length; r++) {
      var rc = rcFiles[r]
      if (!deps.fs.existsSync(rc)) continue
      var shells = r === 0 ? ['/bin/zsh', '/usr/bin/zsh', '/bin/bash'] : ['/bin/bash', '/bin/sh']
      for (var s = 0; s < shells.length; s++) {
        if (deps.fs.existsSync(shells[s])) out.push({ shell: shells[s], script: "source '" + rc.replace(/'/g, "'\\''") + "' >/dev/null 2>&1; " + PRINT_MARKED_PATH })
      }
    }
    return out
  }

  /** The PATH an rc-sourcing shell printed on its marked line, when it is one: never what the rc file prints. */
  function rcPathOf(stdout: string): string | null {
    var res = parseLoginShellPath(stdout)
    return res && res.indexOf('/') >= 0 && res.length > 20 ? res : null
  }

  /** The previous approach, kept as the fallback: source an rc file in the inherited env. */
  function rcSourcedPathSync(homeDir: string): string | null {
    if (!deps.execFileSync) return null
    var cmds = rcSourceCommands(homeDir)
    for (var i = 0; i < cmds.length; i++) {
      try {
        var res = rcPathOf(String(deps.execFileSync(cmds[i].shell, ['-c', cmds[i].script], { env: rcEnv(), encoding: 'utf-8', timeout: 5000 })))
        if (res) return res
      } catch { continue }
    }
    return null
  }

  /**
   * `file args` run with deps.spawn, the thread free while it runs: what it printed, whether it
   * failed, and whether it was never started (`unstarted`). The child is the one the synchronous
   * ask starts: its stdin ignored, its stdout read, its stderr ignored (`quiet`: the login shell)
   * or read and dropped (an rc shell), each stream up to 1 MB, and `timeoutMs` counted from the
   * moment the child started, as execFileSync counts it.
   *
   * What it prints is collected as it comes. At the time limit (a start file that never ends, or
   * a process it left behind that holds the output open) the child is ended and what was printed
   * by then is the answer, as the error of execFileSync carries it: no shell is asked a second
   * time for being slow.
   *
   * `unstarted`: nothing was asked. The child did not start within `timeoutMs` of the call (a
   * spawn pool starts one child at a time, 100 to 400 ms each on a loaded Mac, and that wait is
   * not the shell's time), it could not be started, or deps.spawn threw. The caller then asks the
   * synchronous way, whose answer is the one this must give.
   */
  function shellOutput(file: string, args: string[], env: Record<string, string | undefined>, timeoutMs: number, quiet: boolean): Promise<{ out: string; failed: boolean; unstarted: boolean }> {
    return new Promise(function (resolve) {
      var MAX = 1024 * 1024
      var chunks: Buffer[] = []
      var outBytes = 0
      var errBytes = 0
      var answered = false
      var started = false
      var timer: ReturnType<typeof setTimeout> | null = null
      var child: SpawnedShell | null = null
      var within = function (then: () => void) {
        if (timer) clearTimeout(timer)
        timer = setTimeout(then, timeoutMs)
        var t = timer as unknown as { unref?: () => void }
        if (typeof t.unref === 'function') t.unref()
      }
      // The child is ended and its output let go of: a process it left behind may hold that open
      // for as long as it lives, and nothing here waits for it or reads what it prints.
      var end = function () {
        try { if (child && typeof child.kill === 'function') child.kill('SIGKILL') } catch { /* gone */ }
        var streams = child ? [child.stdout, child.stderr] : []
        for (var i = 0; i < streams.length; i++) {
          var stream = streams[i]
          try { if (stream && typeof stream.destroy === 'function') stream.destroy() } catch { /* closed */ }
        }
      }
      var answer = function (failed: boolean, unstarted: boolean) {
        if (answered) return
        answered = true
        if (timer) clearTimeout(timer)
        resolve({ out: Buffer.concat(chunks).toString('utf-8'), failed: failed, unstarted: unstarted })
      }
      var began = function () {
        if (started || answered) return
        started = true
        within(function () { end(); answer(true, false) })
      }
      var bytes = function (chunk: unknown): Buffer { return Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)) }
      within(function () { end(); answer(true, true) })
      try {
        child = deps.spawn!(file, args, { env: env, stdio: ['ignore', 'pipe', quiet ? 'ignore' : 'pipe'] }) as SpawnedShell
        child.on('spawn', began)
        child.on('error', function () { if (!started) answer(true, true) })
        if (child.stdout) child.stdout.on('data', function (chunk: unknown) {
          if (answered) return
          began()
          var b = bytes(chunk)
          if (outBytes + b.length > MAX) { chunks.push(b.subarray(0, MAX - outBytes)); outBytes = MAX; end(); answer(true, false); return }
          outBytes += b.length
          chunks.push(b)
        })
        if (child.stderr) child.stderr.on('data', function (chunk: unknown) {
          if (answered) return
          began()
          errBytes += bytes(chunk).length
          if (errBytes > MAX) { end(); answer(true, false) }
        })
        child.on('close', function (code: unknown) { answer(code !== 0, false) })
      } catch { answer(true, true) }
    })
  }

  /**
   * captureLoginShellPathSync with the thread free: the same shell, script, clean env, time limit
   * (5 s unless the caller gives its own) and ignored stdin and stderr. The one capture of this
   * kind: a server's own readiness check asks through it too (diagnostics/local-probes.ts).
   */
  async function captureLoginShellPath(timeoutMs?: number): Promise<{ path: string | null; unstarted: boolean }> {
    var cmd = deps.spawn ? loginShellCommand() : null
    if (!cmd) return { path: null, unstarted: false }
    var r = await shellOutput(cmd.shell, ['-lc', cmd.script], loginShellEnv(), timeoutMs && timeoutMs > 0 ? timeoutMs : 5000, true)
    return { path: r.unstarted ? null : parseLoginShellPath(r.out), unstarted: r.unstarted }
  }

  /**
   * rcSourcedPathSync with the thread free: the same files and shells, in the same order. Its
   * stderr is read into the same 1 MB both ways (a shell that fills it fails both ways); what it
   * printed there is dropped here, where the synchronous ask passes it on to this process's own.
   */
  async function rcSourcedPath(homeDir: string): Promise<{ path: string | null; unstarted: boolean }> {
    var cmds = rcSourceCommands(homeDir)
    for (var i = 0; i < cmds.length; i++) {
      var r = await shellOutput(cmds[i].shell, ['-c', cmds[i].script], rcEnv(), 5000, false)
      if (r.unstarted) return { path: null, unstarted: true }
      var res = r.failed ? null : rcPathOf(r.out)
      if (res) return { path: res, unstarted: false }
    }
    return { path: null, unstarted: false }
  }

  /**
   * PATH the daemon should run with, plus where the user part came from (for the
   * boot log). Decision: a session sees the PATH the user's own terminal sees.
   * Trade-off: the first fallback dir does not beat a user rc that puts ~/.local/bin
   * first, so a not-logged-in ~/.local/bin/claude can win there, exactly as it
   * would in that user's terminal.
   */
  function computeDaemonPath(): DaemonPath {
    var login = captureLoginShellPathSync()
    var source: DaemonPath['source'] = 'login-shell'
    if (!login) { login = rcSourcedPathSync(home()); source = login ? 'rc' : 'none' }
    return daemonPathFrom(login, source)
  }

  /** The PATH from what the user's shell gave (`login`: null when it gave none) and where that came from. */
  function daemonPathFrom(login: string | null, source: DaemonPath['source']): DaemonPath {
    var h = home()
    var guarded = testGuardedPath(h)
    if (guarded && guarded.pinned) return { path: buildDaemonPath(guarded.path, [], ''), source: source }
    if (guarded) return { path: buildDaemonPath(guarded.path, defaultExtraPaths(h), login || ''), source: source }
    return { path: buildDaemonPath(login || '', defaultExtraPaths(h), deps.env.PATH || ''), source: source }
  }

  /**
   * computeDaemonPath's answer with the thread free while the shells run (deps.spawn), for a
   * runtime inside a server's process, whose thread is the web server's. There the login shell's
   * start files held the server's loop 85 to 126 ms at each of five starts on a Mac (2026-12-15,
   * spawnSync under captureLoginShellPathSync in the stall recorder's profiles), and the work
   * behind them made that a stall of 258 to 296 ms.
   * null: not answered this way (no deps.spawn, or a shell that was never started: shellOutput's
   * `unstarted`). The caller then asks the old way (computeDaemonPath), which holds its thread
   * while it asks and gives the answer this would have given. A shell that started and was slow,
   * or printed nothing of use, is answered here as the synchronous ask answers it.
   */
  async function computeDaemonPathAsync(): Promise<DaemonPath | null> {
    if (!deps.spawn) return null
    var login = await captureLoginShellPath()
    if (login.unstarted) return null
    if (login.path) return daemonPathFrom(login.path, 'login-shell')
    var rc = await rcSourcedPath(home())
    if (rc.unstarted) return null
    return daemonPathFrom(rc.path, rc.path ? 'rc' : 'none')
  }

  /**
   * A daemon a test started (WALNUT_TEST_EXEC_GUARD, set only by the test
   * harness's tests/setup/exec-guard.ts) runs what the test controls first: the
   * PATH entries it put ahead of the guard, then the bins under its HOME (always
   * a fake one there, where twin tests keep their mock claude), then the
   * harness's refusing claude/ssh dir, and only then the machine (the rest of
   * the inherited PATH, the login shell's, the system dirs). So neither
   * /usr/bin/ssh nor a real claude on the login PATH can run. A test that pinned
   * a PATH without the guard (`PATH: '/usr/bin:/bin'`, a host with no claude)
   * gets exactly that plus its HOME's bins (`pinned`): nothing of the machine's,
   * where a real claude could sit. Null outside the harness, which changes
   * nothing there.
   */
  function testGuardedPath(homeDir: string): { path: string; pinned: boolean } | null {
    var guard = deps.env.WALNUT_TEST_EXEC_GUARD
    if (!guard) return null
    var inherited = (deps.env.PATH || '').split(':').filter(function (d) { return !!d })
    var at = inherited.indexOf(guard)
    var homeBins = defaultExtraPaths(homeDir).filter(function (d) { return d.indexOf(homeDir + '/') === 0 })
    if (at < 0) return { path: inherited.concat(homeBins).join(':'), pinned: true }
    return { path: inherited.slice(0, at).concat(homeBins, [guard], inherited.slice(at + 1)).join(':'), pinned: false }
  }

  /**
   * The harness's refusing claude is no install. A readiness check that found it
   * answers "not installed", as on CI, instead of running it for a version; a
   * session start still runs it, and the guard fails that test.
   */
  function isTestGuardStub(p: string | undefined): boolean {
    var guard = deps.env.WALNUT_TEST_EXEC_GUARD
    return !!guard && !!p && p.slice(0, p.lastIndexOf('/')) === guard
  }

  function run(file: string, args: string[], timeoutMs: number, prefixDir?: string | null): Promise<{ code: number | string; stdout: string; stderr: string; timedOut: boolean }> {
    return new Promise(function (resolve) {
      if (!deps.execFile) return resolve({ code: -1, stdout: '', stderr: 'exec unavailable', timedOut: false })
      var env: Record<string, string | undefined> = Object.assign({}, deps.env)
      if (prefixDir) env.PATH = prefixDir + ':' + (deps.env.PATH || '')
      try {
        deps.execFile(file, args, {
          timeout: Math.max(1, timeoutMs), env: env, encoding: 'utf-8', maxBuffer: 1024 * 1024, killSignal: 'SIGKILL',
        }, function (err, stdout, stderr) {
          var code = err ? (typeof err.code === 'number' || typeof err.code === 'string' ? err.code : -1) : 0
          var detail = stderr || (err && typeof code === 'string' ? err.message : '')
          resolve({ code: code, stdout: String(stdout || ''), stderr: String(detail || ''), timedOut: !!(err && (err.killed || err.signal === 'SIGKILL')) })
        })
      } catch (e) {
        var err = e as Error & { code?: unknown }
        var code = typeof err.code === 'number' || typeof err.code === 'string' ? err.code : -1
        resolve({ code: code, stdout: '', stderr: String(err.message || e), timedOut: false })
      }
    })
  }

  async function nodeRuns(nodePath: string, deadline: number): Promise<string | null> {
    var left = Math.min(5000, deadline - now())
    if (left <= 0) return null
    var r = await run(nodePath, ['-v'], left)
    var m = /v\d+\.\d+\.\d+\S*/.exec(r.stdout)
    return r.code === 0 && m ? m[0] : null
  }

  /**
   * A node that RUNS. dir = the directory to prepend to PATH, or null when the
   * PATH (or an absolute shebang) already reaches it. Only a success is cached:
   * a host where the user installs node after a failure must see it next time.
   */
  async function findNode(pathStr: string, interpreter: string | undefined, deadline: number): Promise<{ path: string; dir: string | null; version: string } | null> {
    var key = pathStr + '\0' + (interpreter || '')
    if (nodeCache && nodeCache.key === key && isExecutable(nodeCache.path)) return nodeCache
    var hit: { path: string; dir: string | null; version: string } | null = null
    if (interpreter && interpreter.charAt(0) === '/') {
      var iv = isExecutable(interpreter) ? await nodeRuns(interpreter, deadline) : null
      hit = iv ? { path: interpreter, dir: null, version: iv } : null
    } else {
      var onPath = resolveOnPath('node', pathStr)
      var pv = onPath ? await nodeRuns(onPath, deadline) : null
      if (onPath && pv) hit = { path: onPath, dir: null, version: pv }
      var dirs = hit ? [] : nodeCandidateDirs(home(), deps.env, listDir)
      for (var i = 0; i < dirs.length && now() < deadline; i++) {
        var cand = dirs[i] + '/node'
        if (cand === onPath || !isExecutable(cand)) continue
        var cv = await nodeRuns(cand, deadline)
        if (cv) { hit = { path: cand, dir: dirs[i], version: cv }; break }
      }
    }
    if (hit) nodeCache = { key: key, path: hit.path, dir: hit.dir, version: hit.version }
    return hit
  }

  /** Everything spawn and preflight need to know about `command` on `pathStr`. */
  async function probeClaude(command: string, pathStr: string, deadline: number): Promise<ClaudeProbe & { nodeDir?: string; fixedInterpreter?: boolean }> {
    var p = resolveOnPath(command, pathStr)
    if (!p) return { found: false }
    var info = classifyHead(readHead(p))
    var out: ClaudeProbe & { nodeDir?: string; fixedInterpreter?: boolean } = { found: true, path: p, kind: info.kind, needsNode: info.needsNode }
    if (info.interpreter) out.fixedInterpreter = true
    if (!info.needsNode) return out
    var node = await findNode(pathStr, info.interpreter, deadline)
    out.nodeFound = !!node
    if (node) {
      out.nodeVersion = node.version
      if (node.dir) out.nodeDir = node.dir
    }
    return out
  }

  /** Spawn gate: answer the exact reason a CLI could not start, before spawning it. */
  async function ensureClaude(command: string, pathStr: string, budgetMs?: number): Promise<EnsureClaudeResult> {
    var probe = await probeClaude(command || 'claude', pathStr, now() + (budgetMs || 10000))
    if (!probe.found) {
      var name = base(command || 'claude')
      return {
        ok: false, code: 'claude_missing',
        message: name === 'claude' ? messages.claudeMissing : 'The Claude Code command "' + command + '" was not found on this host.',
      }
    }
    if (probe.needsNode && !probe.nodeFound) {
      // fixedInterpreter: the shebang names an absolute node, so no PATH (and no
      // spawn shell) can supply another one.
      return probe.fixedInterpreter
        ? { ok: false, code: 'claude_needs_node', message: messages.claudeNeedsNode, fixedInterpreter: true }
        : { ok: false, code: 'claude_needs_node', message: messages.claudeNeedsNode }
    }
    return probe.nodeDir
      ? { ok: true, path: probe.path as string, kind: probe.kind || 'unknown', nodeDir: probe.nodeDir }
      : { ok: true, path: probe.path as string, kind: probe.kind || 'unknown' }
  }

  /**
   * Second opinion from the spawn shell itself (binary twin only): the CLI runs
   * through `$SHELL -c "<preamble>; exec …"`, whose rc files may reach a claude
   * or node the daemon PATH does not. Never fail a spawn that shell could run.
   * `cmdPath`: what `command -v` printed (a path, or a bare name for a function).
   */
  async function shellCanRun(shell: string, preamble: string, command: string, timeoutMs?: number): Promise<{ hasCmd: boolean; hasNode: boolean; cmdPath?: string; timedOut: boolean }> {
    var q = "'" + command.replace(/'/g, "'\\''") + "'"
    var script = preamble + '; __wc=$(command -v ' + q + ' 2>/dev/null) && printf "\\n__WALNUT_HAS_CMD__=%s\\n" "$__wc"; node -v >/dev/null 2>&1 && echo __WALNUT_HAS_NODE__; true'
    var r = await run(shell, ['-c', script], timeoutMs || 8000)
    var m = /__WALNUT_HAS_CMD__=(.*)$/m.exec(r.stdout)
    var out: { hasCmd: boolean; hasNode: boolean; cmdPath?: string; timedOut: boolean } = { hasCmd: !!m, hasNode: r.stdout.indexOf('__WALNUT_HAS_NODE__') >= 0, timedOut: r.timedOut }
    if (m && m[1].trim()) out.cmdPath = m[1].trim()
    return out
  }

  /**
   * The shell sessions start in (the daemon's sessionShell): shell_setup runs there, and it is
   * often bash syntax that /bin/sh (dash) rejects. Without one: $SHELL, else /bin/sh.
   */
  function userShell(): string {
    if (deps.sessionShell) return deps.sessionShell()
    return deps.env.SHELL && isExecutable(deps.env.SHELL) ? deps.env.SHELL : '/bin/sh'
  }

  /**
   * The PATH a session sees after the host's `shell_setup` (config.hosts[].shell_setup), asked
   * through the very preamble a session starts with (deps.spawnPreamble, which runs the setup
   * file after the rc files). Without it a claude that shell_setup puts on PATH reads as missing
   * or old. No setup file (an in-process check, or one that could not be written): none runs.
   */
  async function shellSetupPath(setupFile: string, timeoutMs: number): Promise<{ path: string; timedOut: boolean }> {
    var basePath = deps.env.PATH || ''
    if (!setupFile || !deps.spawnPreamble) return { path: basePath, timedOut: false }
    var script = deps.spawnPreamble(setupFile) + '; ' + PRINT_MARKED_PATH
    var r = await run(userShell(), ['-c', script], timeoutMs)
    return { path: parseLoginShellPath(r.stdout) || basePath, timedOut: r.timedOut }
  }

  /** `claude --version` (directly, or through the spawn shell when only that shell reaches claude or its node). */
  async function claudeVersion(claude: ClaudeProbe, probe: ClaudeProbe & { nodeDir?: string }, viaShell: string, deadline: number): Promise<void> {
    var left = Math.min(5000, deadline - now())
    if (left <= 0) return
    var qp = "'" + String(probe.path).replace(/'/g, "'\\''") + "'"
    var r = viaShell
      ? await run(userShell(), ['-c', viaShell + '; exec ' + qp + ' --version'], left)
      : await run(probe.path as string, ['--version'], left, probe.nodeDir)
    var m = r.code === 0 ? /\d+\.\d+\.\d+\S*/.exec(r.stdout.trim().split('\n')[0] || '') : null
    if (m) claude.version = m[0]
    else if (r.code !== 0 && !r.timedOut) {
      // The line that names the error (node prints source context first,
      // the stack after it), else the last line of output.
      var lines = (r.stderr + '\n' + r.stdout).split('\n').map(function (l) { return l.trim() }).filter(Boolean)
      var named = lines.filter(function (l) { return /error/i.test(l) })[0]
      var why = (named || lines[lines.length - 1] || '').slice(0, 200)
      claude.error = (typeof r.code === 'string' ? 'claude --version failed (' + r.code + ')' : 'claude --version exited with code ' + r.code) + (why ? ': ' + why : '')
    }
  }

  /** The claude block of host.preflight, asked the way this twin's spawn gate asks. */
  async function preflightClaude(setup: string, floor: string | undefined, deadline: number): Promise<{ claude: ClaudeProbe; pathStr: string }> {
    // The setup goes to the shell as a private file, never in its argv (it may hold tokens).
    var held = setup && deps.spawnPreamble && deps.shellSetupFile ? deps.shellSetupFile(setup) : null
    try { return await preflightClaudeWith(held ? held.file : '', floor, deadline) } finally { if (held) held.remove() }
  }

  async function preflightClaudeWith(setupFile: string, floor: string | undefined, deadline: number): Promise<{ claude: ClaudeProbe; pathStr: string }> {
    var sp = await shellSetupPath(setupFile, 5000)
    var pathStr = sp.path
    var probe = await probeClaude('claude', pathStr, deadline - 5000)
    if (probe.found && isTestGuardStub(probe.path)) probe = { found: false }
    // The spawn preamble with shell_setup in it: the environment a session really starts in.
    var viaShell = deps.spawnPreamble ? deps.spawnPreamble(setupFile) : ''
    var shellRuns = false
    var nodeless = probe.found && probe.needsNode && !probe.nodeFound
    if (!probe.found && sp.timedOut) {
      // A slow shell_setup proves nothing about what it would have put on PATH, and the spawn
      // shell would run the same setup again.
      return { claude: { found: false, unknown: 'shell_setup did not finish in time' }, pathStr: pathStr }
    }
    if (viaShell && (!probe.found || (nodeless && !probe.fixedInterpreter))) {
      // The spawn gate never refuses what its shell can run: neither may the readiness it feeds.
      var budget = Math.min(8000, deadline - now() - 4000)
      var seen = budget > 0 ? await shellCanRun(userShell(), viaShell, 'claude', budget) : null
      if (!seen || seen.timedOut) return { claude: { found: false, unknown: 'the login shell did not answer in time' }, pathStr: pathStr }
      if (!probe.found && seen.hasCmd) {
        // A bare name is a shell function or alias: the shell may run it, but there is nothing to inspect.
        if (!seen.cmdPath || seen.cmdPath.charAt(0) !== '/') return { claude: { found: false, unknown: 'claude is a shell function or alias' }, pathStr: pathStr }
        probe = await probeClaude(seen.cmdPath, pathStr, deadline - 5000)
        if (probe.found && isTestGuardStub(probe.path)) probe = { found: false }
        shellRuns = probe.found
      }
      if (probe.found && probe.needsNode && !probe.nodeFound && seen.hasNode) { probe.nodeFound = true; shellRuns = true }
    }
    if (!probe.found) return { claude: { found: false, error: messages.claudeMissing }, pathStr: pathStr }
    var claude: ClaudeProbe = { found: true, path: probe.path, kind: probe.kind, needsNode: probe.needsNode }
    if (probe.needsNode) {
      claude.nodeFound = probe.nodeFound
      if (probe.nodeVersion) claude.nodeVersion = probe.nodeVersion
    }
    if (probe.needsNode && !probe.nodeFound) { claude.error = messages.claudeNeedsNode; return { claude: claude, pathStr: pathStr } }
    await claudeVersion(claude, probe, shellRuns ? viaShell : '', deadline)
    // A claude that starts: is it signed in, and new enough for the model?
    if (deps.claudeCheck && !claude.error) {
      Object.assign(claude, await deps.claudeCheck.check({
        path: probe.path as string, version: claude.version, kind: probe.kind, nodeDir: probe.nodeDir, minVersion: floor, deadline: deadline,
      }))
    }
    return { claude: claude, pathStr: pathStr }
  }

  /**
   * host.preflight: what this host can run. Each probe ≤ 5s, the whole thing ≤ 12s.
   * `minClaudeVersion`: the floor of the model the server is set to use.
   */
  async function preflight(args?: { minClaudeVersion?: unknown; shellSetup?: unknown }): Promise<HostPreflightResult> {
    var deadline = now() + 12000
    var floor = args && typeof args.minClaudeVersion === 'string' && /^\d+\.\d+\.\d+$/.test(args.minClaudeVersion) ? args.minClaudeVersion : undefined
    var setup = args && typeof args.shellSetup === 'string' ? args.shellSetup.trim() : ''
    var found = await preflightClaude(setup, floor, deadline)
    var pathStr = found.pathStr
    var compiler: { found: boolean; name?: string } = { found: false }
    var ccs = ['cc', 'gcc', 'clang']
    for (var i = 0; i < ccs.length; i++) {
      if (resolveOnPath(ccs[i], pathStr)) { compiler = { found: true, name: ccs[i] }; break }
    }
    var dtachPath = isExecutable(home() + '/.local/bin/walnut-dtach') ? home() + '/.local/bin/walnut-dtach' : resolveOnPath('dtach', pathStr)
    var out: HostPreflightResult = { claude: found.claude, compiler: compiler, dtach: dtachPath ? { found: true, path: dtachPath } : { found: false } }
    if (!compiler.found) {
      // The package manager that would install one, so the hint names its command
      // (core/hosts/compiler-install.ts), in the order the automatic fix looks.
      var pms = ['dnf', 'yum', 'apt-get', 'apk', 'zypper']
      for (var j = 0; j < pms.length; j++) {
        if (resolveOnPath(pms[j], pathStr)) { out.packageManager = pms[j]; break }
      }
    }
    if (deps.platform) out.platform = deps.platform
    if (deps.arch) out.arch = deps.arch
    if (deps.platform === 'linux') {
      // A service started inside WSL may lack WSL_DISTRO_NAME; the kernel names itself either way.
      var wsl = deps.env.WSL_DISTRO_NAME || (/microsoft/i.test(readHead('/proc/version')) ? 'WSL' : '')
      if (wsl) out.wsl = String(wsl).slice(0, 64)
    }
    return out
  }

  return {
    messages: messages,
    classifyHead: classifyHead,
    compareVersionsDesc: compareVersionsDesc,
    nodeCandidateDirs: nodeCandidateDirs,
    defaultExtraPaths: defaultExtraPaths,
    buildDaemonPath: buildDaemonPath,
    loginShellScript: loginShellScript,
    parseLoginShellPath: parseLoginShellPath,
    computeDaemonPath: computeDaemonPath,
    computeDaemonPathAsync: computeDaemonPathAsync,
    /** The login shell's PATH, asked with the thread free; null when it gave none within `timeoutMs`. */
    captureLoginShellPath: function (timeoutMs?: number): Promise<string | null> {
      return captureLoginShellPath(timeoutMs).then(function (r) { return r.path })
    },
    resolveOnPath: resolveOnPath,
    ensureClaude: ensureClaude,
    probeClaude: probeClaude,
    shellCanRun: shellCanRun,
    preflight: preflight,
  }
}

export type HostRuntime = ReturnType<typeof createHostRuntime>

// Pure methods only: this instance has no fs/exec, so its probes find nothing.
const PURE = createHostRuntime({ env: {} })

export const HOST_RUNTIME_MESSAGES = PURE.messages
export const classifyClaudeHead = PURE.classifyHead
export const nodeCandidateDirs = PURE.nodeCandidateDirs
export const buildDaemonPath = PURE.buildDaemonPath
export const defaultDaemonExtraPaths = PURE.defaultExtraPaths

/**
 * Exit-127 stderr from a shell-wrapped CLI spawn (the binary daemon's
 * `$SHELL -c "…; exec claude"`) → the same precise text the spawn gate gives, or
 * null when the stderr says something else.
 */
export function describeClaudeLaunchFailure(stderr: string): string | null {
  if (/env: ['"\u2018\u2019]?node(js)?['"\u2018\u2019]?: No such file or directory/.test(stderr)) {
    return HOST_RUNTIME_MESSAGES.claudeNeedsNode
  }
  // bash/sh: `exec: claude: not found`, `claude: command not found`;
  // zsh: `command not found: claude`, `no such file or directory: claude`.
  if (/(^|\s|:)claude: (command )?not found|claude: No such file or directory|(command not found|no such file or directory): claude\b/im.test(stderr)) {
    return HOST_RUNTIME_MESSAGES.claudeMissing
  }
  return null
}
