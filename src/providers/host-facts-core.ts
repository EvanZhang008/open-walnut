/**
 * What a host is ('host-facts-v1', `host.facts`), shared by both daemon twins:
 * OS and distro, CPU and memory, free disk under HOME, the FQDN, which proxy
 * variables are SET (never their values: they can carry credentials), whether it
 * is a cloud VM (EC2 IMDSv2 over plain node http, no curl), whether github.com
 * answers, and the first line of each common toolchain's version.
 *
 * Read-only. Every probe runs in parallel and settles by its own deadline
 * (3 s; 1 s per IMDS request), even when the child it started leaves a
 * grandchild holding its pipes; a probe that fails or runs out of time is
 * null and never fails the call. The whole call answers within 12 s with
 * whatever finished. `{network:false}` skips the cloud and internet probes.
 *
 * WALNUT_REHEARSAL_OFFLINE=1 (only a leader-switch rehearsal's machine B sets it: src/utils/rehearsal-offline.ts) makes every call
 * one of `{network:false}`, and `host.endpoint` answers without connecting: B runs in a sandbox that refuses any outward
 * connection (run c7a0ba: B's daemon was denied *:443), and a real user never has it set.
 *
 * On macOS, /usr/bin/{git,make,gcc,python3} are shims that open the "install
 * the command line tools" dialog when the tools are missing, and /usr/bin/java
 * does the same without a JDK: those are only run once `xcode-select -p` (or
 * `/usr/libexec/java_home`) says the real thing is there.
 *
 * Imported by daemon-standalone.ts (createHostFacts). The factory body references NOTHING at module scope, every capability comes from `deps`, and it carries no backticks.
 */

import type fsType from 'node:fs'
import type osType from 'node:os'
import type httpType from 'node:http'
import { psProgram } from '../utils/ps-program.js'
import type { HostFacts, HostSetup } from './host-facts-types.js'
export type { HostFacts, HostSetup } from './host-facts-types.js'

export interface HostFactsDeps {
  fs: typeof fsType
  os: Pick<typeof osType, 'release' | 'cpus' | 'totalmem' | 'hostname' | 'uptime'> & Partial<Pick<typeof osType, 'loadavg' | 'freemem'>>
  /** child_process.execFile */
  execFile: (file: string, args: string[], opts: Record<string, unknown>, cb: (err: Error | null, stdout: string | Buffer, stderr: string | Buffer) => void) => { kill(sig?: string): boolean } | unknown
  http: Pick<typeof httpType, 'request'>
  https: Pick<typeof httpType, 'request'>
  /** The daemon's live environment (PATH is where tools are looked up). */
  env: Record<string, string | undefined>
  home: string
  platform: string
  arch: string
  /** Hex sha256 of a text; without it an instructions file is compared by its size. */
  sha256?: (text: string) => string
  now?: () => number
  timeouts?: { probeMs?: number; imdsMs?: number; totalMs?: number }
}

/**
 * How busy a host is right now ('host-load-v1', `host.load {path?}`), the numbers
 * placement weighs (src/core/hosts/placement.ts): the load average (it counts the
 * threads a Mac stalls on memory too, which CPU use alone misses), CPU busy share over
 * two samples 200 ms apart, memory available (MemAvailable on Linux, free + inactive +
 * speculative pages on macOS), and the disk that holds `path` (default HOME).
 * Every probe bounded; an unknown number is null.
 */
export interface HostLoad {
  cpus: number
  /** os.loadavg(): 1, 5 and 15 minutes. */
  load: number[]
  /** Share of CPU time not idle between two samples, 0..1. */
  cpuBusy: number | null
  memTotalBytes: number
  memAvailBytes: number | null
  diskPath: string
  diskFreeBytes: number | null
  diskTotalBytes: number | null
  /**
   * Free and total inodes of that disk (df -Pi; null where the filesystem has no count or the host
   * is not Linux; absent from a daemon older than this field). A disk can refuse every new file
   * with bytes to spare: 2026-12-07 a dev host held 275 GB free and 0 inodes, and every test, land
   * and host command on it failed with ENOSPC for minutes.
   */
  inodesFree?: number | null
  inodesTotal?: number | null
  /**
   * Runnable threads of our own processes and of every other, averaged over the samples (macOS;
   * null elsewhere or unreadable; absent from a daemon older than this field). Gates judge the
   * load line by our share of the load (hosts/own-load.ts).
   */
  ownThreads?: { ours: number; others: number } | null
  at: string
}

/**
 * Whether this host reaches the model endpoint its Claude Code sessions call ('model-endpoint-v1',
 * `host.endpoint {cwd?}`; 2026-11-03: the Mac's local model proxy went down with its login session
 * and eight sessions ended on "Connection refused"). The URL is the one Claude Code itself picks:
 * the `env` of its settings files (user, then the session folder's project and local ones, each
 * over the last) over this daemon's environment; Bedrock's or Vertex's base URL when that provider
 * is on, else ANTHROPIC_BASE_URL, else the public API. A proxy in that environment is what the CLI
 * connects to, so it is what is probed. `reachable`: any HTTP answer is true (the request reached
 * it), a refused, unresolved or unreachable connection or no answer in time is false. Nothing is
 * sent but a HEAD of the root, and no credential: it costs no tokens.
 */
export interface ModelEndpointProbe {
  /** The endpoint the CLI calls (origin only, never a path or query). */
  url: string
  /** Where the URL came from: a settings file, the environment, or the provider default. */
  via: 'settings' | 'env' | 'default'
  /** The address actually probed: the URL, or the proxy in front of it. */
  probed: string
  reachable: boolean
  /** The connection error code (ECONNREFUSED, ENOTFOUND, ...) or 'timeout' when unreachable. */
  error?: string
  /** Set when nothing was probed (a leader-switch rehearsal's B: WALNUT_REHEARSAL_OFFLINE), and `reachable` is assumed. */
  notProbed?: string
  ms: number
  at: string
}

/** Self-contained factory: see the file comment before adding any reference outside it. */
export function createHostFacts(deps: HostFactsDeps) {
  var t = deps.timeouts || {}
  var PROBE_MS = t.probeMs || 3000
  var IMDS_MS = t.imdsMs || 1000
  var TOTAL_MS = t.totalMs || 12000
  var IMDS_HOST = '169.254.169.254'
  /** A leader-switch rehearsal's B (file comment): no probe leaves this host. */
  var offline = function () { return deps.env.WALNUT_REHEARSAL_OFFLINE === '1' }
  var TOOLS: Array<[string, string[]]> = [
    ['git', ['--version']], ['node', ['--version']], ['npm', ['--version']], ['bun', ['--version']],
    ['python3', ['--version']], ['go', ['version']], ['java', ['-version']], ['docker', ['--version']],
    ['gh', ['--version']], ['cargo', ['--version']], ['rustc', ['--version']], ['pnpm', ['--version']],
    ['yarn', ['--version']], ['uv', ['--version']], ['make', ['--version']], ['gcc', ['--version']],
  ]
  var MAC_CLT_SHIMS: Record<string, boolean> = { git: true, make: true, gcc: true, python3: true }
  var now = deps.now || function () { return Date.now() }

  /** `p`, or `fallback` once `ms` passes; never rejects. */
  function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
    return new Promise(function (resolve) {
      var done = false
      var timer = setTimeout(function () { if (!done) { done = true; resolve(fallback) } }, ms)
      p.then(function (v) { if (!done) { done = true; clearTimeout(timer); resolve(v) } },
        function () { if (!done) { done = true; clearTimeout(timer); resolve(fallback) } })
    })
  }

  interface ExecOut { code: number; stdout: string; stderr: string }

  function exec(file: string, args: string[], ms: number, maxBuffer?: number): Promise<ExecOut | null> {
    return within(new Promise<ExecOut | null>(function (resolve) {
      try {
        deps.execFile(file, args, { env: deps.env, timeout: ms, killSignal: 'SIGKILL', maxBuffer: maxBuffer || 256 * 1024, encoding: 'utf8', windowsHide: true },
          function (err, stdout, stderr) {
            var code = err ? (typeof (err as Error & { code?: unknown }).code === 'number' ? (err as Error & { code: number }).code : -1) : 0
            resolve({ code: code, stdout: String(stdout || ''), stderr: String(stderr || '') })
          })
      } catch (_e) { resolve(null) }
    }), ms + 100, null)
  }

  function firstLine(s: string): string {
    var lines = String(s || '').split('\n').map(function (l) { return l.trim() }).filter(Boolean)
    return lines.length ? lines[0].slice(0, 200) : ''
  }

  async function which(name: string): Promise<string | null> {
    var dirs = String(deps.env.PATH || '').split(':')
    for (var i = 0; i < dirs.length; i++) {
      if (!dirs[i]) continue
      var p = dirs[i].replace(/\/+$/, '') + '/' + name
      try {
        await deps.fs.promises.access(p, 1)
        if ((await deps.fs.promises.stat(p)).isFile()) return p
      } catch (_e) { /* not here */ }
    }
    return null
  }

  var cltCheck: Promise<boolean> | null = null
  var jdkCheck: Promise<boolean> | null = null
  function macHas(kind: 'clt' | 'jdk'): Promise<boolean> {
    var probe = function (file: string, args: string[]) {
      return exec(file, args, PROBE_MS).then(function (r) { return !!r && r.code === 0 })
    }
    if (kind === 'clt') return cltCheck || (cltCheck = probe('/usr/bin/xcode-select', ['-p']))
    return jdkCheck || (jdkCheck = probe('/usr/libexec/java_home', []))
  }

  async function toolVersion(name: string, args: string[]): Promise<string | null> {
    var p = await which(name)
    if (!p) return null
    if (deps.platform === 'darwin' && p.indexOf('/usr/bin/') === 0) {
      if (MAC_CLT_SHIMS[name] && !(await macHas('clt'))) return null
      if (name === 'java' && !(await macHas('jdk'))) return null
    }
    var r = await exec(p, args, PROBE_MS)
    if (!r || r.code !== 0) return null
    return firstLine(r.stdout) || firstLine(r.stderr) || null
  }

  async function osFacts(): Promise<Partial<HostFacts['os']>> {
    if (deps.platform === 'darwin') {
      var r = await exec('sw_vers', ['-productVersion'], PROBE_MS)
      var v = r && r.code === 0 ? firstLine(r.stdout) : ''
      return v ? { distroId: 'macos', distroVersion: v, prettyName: 'macOS ' + v } : {}
    }
    if (deps.platform !== 'linux') return {}
    var text = await deps.fs.promises.readFile('/etc/os-release', 'utf8')
    var kv: Record<string, string> = {}
    text.split('\n').forEach(function (line) {
      var m = /^([A-Z_]+)=(.*)$/.exec(line.trim())
      if (m) kv[m[1]] = m[2].replace(/^["']|["']$/g, '')
    })
    var out: Partial<HostFacts['os']> = {}
    if (kv.ID) out.distroId = kv.ID
    if (kv.VERSION_ID) out.distroVersion = kv.VERSION_ID
    if (kv.PRETTY_NAME) out.prettyName = kv.PRETTY_NAME
    return out
  }

  async function diskOf(dir: string): Promise<{ free: number; total: number } | null> {
    var r = await exec('df', ['-Pk', dir], PROBE_MS)
    if (!r || r.code !== 0) return null
    var lines = r.stdout.trim().split('\n')
    var cols = lines[lines.length - 1].trim().split(/\s+/)
    var kb = Number(cols[3])
    var totalKb = Number(cols[1])
    return isFinite(kb) && cols.length >= 4 ? { free: kb * 1024, total: isFinite(totalKb) ? totalKb * 1024 : 0 } : null
  }

  /** Inodes of the disk holding dir, from `df -Pi` (Linux: Filesystem Inodes IUsed IFree IUse% Mounted on). */
  async function inodesOf(dir: string): Promise<{ free: number; total: number } | null> {
    if (deps.platform !== 'linux') return null
    var r = await exec('df', ['-Pi', dir], PROBE_MS)
    if (!r || r.code !== 0) return null
    var lines = r.stdout.trim().split('\n')
    if (lines.length < 2 || lines[0].indexOf('Inodes') < 0) return null
    var cols = lines[lines.length - 1].trim().split(/\s+/)
    // Counted from the end: a filesystem name with a space shifts the columns from the front.
    var total = Number(cols[cols.length - 5]), free = Number(cols[cols.length - 3])
    // A filesystem with no inode count reports 0 or a dash: nothing to judge.
    return cols.length >= 6 && isFinite(total) && isFinite(free) && total > 0 && free >= 0 ? { free: free, total: total } : null
  }

  async function diskFree(): Promise<number | null> {
    var d = await diskOf(deps.home)
    return d ? d.free : null
  }

  function cpuTimes(): { idle: number; total: number } | null {
    try {
      var list = deps.os.cpus()
      var idle = 0
      var total = 0
      for (var i = 0; i < list.length; i++) {
        var t = list[i].times
        idle += t.idle
        total += t.user + t.nice + t.sys + t.idle + t.irq
      }
      return list.length ? { idle: idle, total: total } : null
    } catch (_e) { return null }
  }

  async function cpuBusy(): Promise<number | null> {
    var a = cpuTimes()
    await new Promise(function (r) { setTimeout(r, 200) })
    var b = cpuTimes()
    if (!a || !b || b.total <= a.total) return null
    var share = 1 - (b.idle - a.idle) / (b.total - a.total)
    return Math.max(0, Math.min(1, Math.round(share * 1000) / 1000))
  }

  async function memAvailable(): Promise<number | null> {
    if (deps.platform === 'linux') {
      var text = await deps.fs.promises.readFile('/proc/meminfo', 'utf8')
      var m = /^MemAvailable:\s+(\d+)\s*kB/m.exec(text)
      return m ? Number(m[1]) * 1024 : null
    }
    if (deps.platform === 'darwin') {
      var r = await exec('vm_stat', [], PROBE_MS)
      if (!r || r.code !== 0) return null
      var size = /page size of (\d+) bytes/.exec(r.stdout)
      var page = size ? Number(size[1]) : 4096
      var pages = 0
      var names = ['Pages free', 'Pages inactive', 'Pages speculative']
      names.forEach(function (n) {
        var mm = new RegExp('^' + n + ':\\s+(\\d+)', 'm').exec(r!.stdout)
        if (mm) pages += Number(mm[1])
      })
      return pages * page
    }
    return deps.os.freemem ? deps.os.freemem() : null
  }

  // Our own processes' share of the runnable threads (macOS; null elsewhere or unreadable): a
  // process that is, or descends from, Walnut, an agent CLI, bun, node, a test browser, Xcode's
  // tools or a simulator, by its path. Two ps -axM samples 300 ms apart, the process tree read
  // before and after them, so a child started or ended meanwhile is still ours. The same pattern as
  // OWN_LOAD_RE in tests/setup/cpu-idle.ts and scripts/lib/own-load.sh.
  var OWN_MS = Math.min(PROBE_MS, 2500)
  var OWN_RE = /(^|\/)([Ww]alnut[^/]*|claude|codex|bun|bunx|node|launchd_sim|Simulator|xcodebuild|XCBBuildService|swift-frontend|Playwright|chrome-headless-shell|Google Chrome for Testing|maestro|daemon-(darwin|linux)-[^/]*)$|\/CoreSimulator\/|\/Xcode[^/]*\.app\/|\/ms-playwright\//
  async function ownThreads(): Promise<{ ours: number; others: number } | null> {
    if (deps.platform !== 'darwin') return null
    var BIG = 16 * 1024 * 1024
    // One deadline for the four reads: each gets what is left, and none starts after it.
    var end = now() + OWN_MS
    function ps(args: string[]): Promise<ExecOut | null> {
      var left = end - now()
      return left > 50 ? exec(psProgram(), args, left, BIG) : Promise.resolve(null)
    }
    var tree1 = await ps(['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'comm='])
    var s1 = tree1 ? await ps(['-axM']) : null
    if (s1) await new Promise(function (r) { setTimeout(r, 300) })
    var s2 = s1 ? await ps(['-axM']) : null
    var tree2 = s2 ? await ps(['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'comm=']) : null
    if (!tree1 || tree1.code !== 0 || !tree2 || tree2.code !== 0 || !s1 || s1.code !== 0 || !s2 || s2.code !== 0) return null
    var pp: Record<string, string> = {}
    var mark: Record<string, boolean> = {}
    ;(tree1.stdout + '\n' + tree2.stdout).split('\n').forEach(function (line) {
      var m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
      if (!m) return
      pp[m[1]] = m[2]
      if (OWN_RE.test(m[3].trim())) mark[m[1]] = true
    })
    var memo: Record<string, boolean> = {}
    function ours(pid: string): boolean {
      if (pid in memo) return memo[pid]
      var q = pid
      for (var i = 0; i < 40 && q && Number(q) > 1; i++) { if (mark[q]) return (memo[pid] = true); q = pp[q] }
      return (memo[pid] = false)
    }
    var o = 0
    var f = 0
    ;[s1.stdout, s2.stdout].forEach(function (sample) {
      sample.split('\n').slice(1).forEach(function (line) {
        if (!line) return
        // A process line starts with its user (STAT in field 5), a thread line with spaces (field 3).
        var w = line.trim().split(/\s+/)
        var thread = /^\s/.test(line)
        var pid = thread ? w[0] : w[1]
        var st = thread ? w[2] : w[4]
        if (!pid || !st || st.charAt(0) !== 'R') return
        if (ours(pid)) o++
        else f++
      })
    })
    return { ours: Math.round((o / 2) * 10) / 10, others: Math.round((f / 2) * 10) / 10 }
  }

  async function load(cmd?: Record<string, unknown>): Promise<HostLoad> {
    var dir = cmd && typeof cmd.path === 'string' && cmd.path ? cmd.path : deps.home
    if (dir === '~' || dir.indexOf('~/') === 0) dir = deps.home + dir.slice(1)
    var cpus = 0
    try { cpus = deps.os.cpus().length } catch (_e) { /* unknown */ }
    var avg: number[] = []
    try { avg = deps.os.loadavg ? deps.os.loadavg().map(function (n) { return Math.round(n * 100) / 100 }) : [] } catch (_e) { /* unknown */ }
    var got = await Promise.all([
      within(cpuBusy(), PROBE_MS, null),
      within(memAvailable(), PROBE_MS, null),
      within(diskOf(dir), PROBE_MS, null),
      within(inodesOf(dir), PROBE_MS, null),
      // About 1.3 s at load 100; bounded under the 4 s a placement waits for the whole answer.
      within(ownThreads(), OWN_MS + 100, null),
    ])
    return {
      cpus: cpus, load: avg, cpuBusy: got[0], memTotalBytes: deps.os.totalmem(), memAvailBytes: got[1],
      diskPath: dir, diskFreeBytes: got[2] ? got[2].free : null, diskTotalBytes: got[2] ? got[2].total || null : null,
      inodesFree: got[3] ? got[3].free : null, inodesTotal: got[3] ? got[3].total : null,
      ownThreads: got[4],
      at: new Date(now()).toISOString(),
    }
  }

  // 'host-caps-v1': what this host can do (ios, browsers, mcp in HostFacts).
  async function iosFacts(): Promise<HostFacts['ios']> {
    if (deps.platform !== 'darwin') return null
    var sel = await exec('/usr/bin/xcode-select', ['-p'], PROBE_MS)
    // The command line tools alone answer /Library/Developer/CommandLineTools: no simulators.
    if (!sel || sel.code !== 0 || firstLine(sel.stdout).indexOf('.app/') < 0) return null
    // The text listing, not --json: the JSON carries every device type per runtime and
    // outgrows the probe's output cap on a Mac with many runtimes.
    var got = await Promise.all([
      exec('/usr/bin/xcodebuild', ['-version'], PROBE_MS),
      exec('/usr/bin/xcrun', ['simctl', 'list', 'runtimes'], PROBE_MS * 2),
    ])
    var xcode = got[0] && got[0].code === 0 ? firstLine(got[0].stdout) : ''
    if (!xcode) return null
    var runtimes: string[] = []
    String(got[1] && got[1].code === 0 ? got[1].stdout : '').split('\n').forEach(function (line) {
      var m = /^iOS\s+(\d+(?:\.\d+)*)\b/.exec(line.trim())
      if (m && line.indexOf('unavailable') < 0 && runtimes.indexOf('iOS ' + m[1]) < 0) runtimes.push('iOS ' + m[1])
    })
    return { xcode: xcode, runtimes: runtimes.slice(0, 12) }
  }

  async function exists(p: string): Promise<boolean> {
    try { await deps.fs.promises.access(p, 0); return true } catch (_e) { return false }
  }

  async function browserFacts(): Promise<NonNullable<HostFacts['browsers']>> {
    var mac = deps.platform === 'darwin'
    var support = deps.home + '/Library/Application Support/'
    var conf = (deps.env.XDG_CONFIG_HOME || deps.home + '/.config') + '/'
    // [name, app or binary that says it is installed, its profile dir for native hosts]
    var known: Array<[string, string, string]> = mac
      ? [['chrome', '/Applications/Google Chrome.app', support + 'Google/Chrome'],
        ['brave', '/Applications/Brave Browser.app', support + 'BraveSoftware/Brave-Browser'],
        ['edge', '/Applications/Microsoft Edge.app', support + 'Microsoft Edge'],
        ['chromium', '/Applications/Chromium.app', support + 'Chromium']]
      : deps.platform === 'linux'
        ? [['chrome', 'google-chrome', conf + 'google-chrome'], ['brave', 'brave-browser', conf + 'BraveSoftware/Brave-Browser'],
          ['edge', 'microsoft-edge', conf + 'microsoft-edge'], ['chromium', 'chromium', conf + 'chromium']]
        : []
    var out: NonNullable<HostFacts['browsers']> = []
    for (var i = 0; i < known.length; i++) {
      var k = known[i]
      var installed = mac ? await exists(k[1]) : !!(await which(k[1]))
      var relay = await exists(k[2] + '/NativeMessagingHosts/com.walnut.browser.json')
      if (installed || relay) out.push({ name: k[0], relay: relay })
    }
    return out
  }

  async function readJson(p: string, maxBytes: number): Promise<Record<string, unknown> | null> {
    try {
      var st = await deps.fs.promises.stat(p)
      if (!st.isFile() || st.size > maxBytes) return null
      var v = JSON.parse(await deps.fs.promises.readFile(p, 'utf8'))
      return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
    } catch (_e) { return null }
  }

  function keysOf(v: unknown): string[] {
    return v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v as Record<string, unknown>) : []
  }

  /** MCP server names only, from the files Claude Code itself reads; values never leave this function. */
  async function mcpFacts(): Promise<HostFacts['mcp']> {
    var dir = deps.env.CLAUDE_CONFIG_DIR || deps.home + '/.claude'
    var mainFile = deps.env.CLAUDE_CONFIG_DIR ? dir + '/.claude.json' : deps.home + '/.claude.json'
    var LIMIT = 32 * 1024 * 1024
    var got = await Promise.all([readJson(mainFile, LIMIT), readJson(dir + '/settings.json', LIMIT), readJson(dir + '/plugins/installed_plugins.json', LIMIT),
      readJson(deps.home + '/.open-walnut/local/host-mcp.json', 1024 * 1024)])
    if (!got[0] && !got[1] && !got[3]) return null
    var out: NonNullable<HostFacts['mcp']> = []
    var seen: Record<string, boolean> = {}
    var add = function (name: string, plugin?: string, offer?: boolean) {
      // An offered server keeps its own key: a server of the same name this host's sessions load stays listed (and tagged).
      var key = (offer ? 'offered' : '') + '\u0001' + (plugin || '') + '\u0000' + name
      if (seen[key] || out.length >= 64) return null
      seen[key] = true
      var m: NonNullable<HostFacts['mcp']>[number] = plugin ? { name: name.slice(0, 80), plugin: plugin.slice(0, 80) } : { name: name.slice(0, 80) }
      out.push(m)
      return m
    }
    // The servers offered to other hosts come first, as host-mcp-core.ts lists them.
    var offered = (got[3] && got[3].mcpServers) as Record<string, { capability?: unknown }> | undefined
    keysOf(offered).forEach(function (n) {
      var m = add(n, undefined, true)
      if (!m) return
      m.offered = true
      var cap = offered![n] && offered![n].capability
      if (typeof cap === 'string' && /^[a-z0-9-]{1,32}$/.test(cap)) m.capability = cap
    })
    keysOf(got[0] && got[0].mcpServers).forEach(function (n) { add(n) })
    var enabled = (got[1] && got[1].enabledPlugins) as Record<string, unknown> | undefined
    var installed = ((got[2] && got[2].plugins) || {}) as Record<string, Array<{ installPath?: unknown }>>
    var ids = keysOf(enabled).filter(function (id) { return enabled![id] === true })
    for (var i = 0; i < ids.length && i < 64; i++) {
      var entry = Array.isArray(installed[ids[i]]) ? installed[ids[i]][0] : null
      var root = entry && typeof entry.installPath === 'string' ? entry.installPath : ''
      if (!root) continue
      var plugin = ids[i].split('@')[0]
      var files = await Promise.all([readJson(root + '/.mcp.json', 1024 * 1024), readJson(root + '/.claude-plugin/plugin.json', 1024 * 1024)])
      var fromMcp = files[0] ? (files[0].mcpServers !== undefined ? files[0].mcpServers : files[0]) : null
      keysOf(fromMcp).forEach(function (n) { add(n, plugin) })
      keysOf(files[1] && files[1].mcpServers).forEach(function (n) { add(n, plugin) })
    }
    return out
  }

  async function fqdn(): Promise<string> {
    var r = await exec('hostname', ['-f'], PROBE_MS)
    var name = r && r.code === 0 ? firstLine(r.stdout) : ''
    return name || deps.os.hostname()
  }

  /** One HTTP exchange, settled by `ms`: {status, body} or null. */
  function request(mod: HostFactsDeps['http'], opts: Record<string, unknown>, ms: number): Promise<{ status: number; body: string } | null> {
    return within(new Promise<{ status: number; body: string } | null>(function (resolve) {
      var req: ReturnType<HostFactsDeps['http']['request']>
      try {
        req = mod.request(Object.assign({ timeout: ms, agent: false }, opts) as never, function (res) {
          var body = ''
          res.setEncoding('utf8')
          res.on('data', function (c: string) { if (body.length < 4096) body += c })
          res.on('end', function () { resolve({ status: res.statusCode || 0, body: body.trim() }) })
          res.on('error', function () { resolve(null) })
        })
      } catch (_e) { resolve(null); return }
      req.on('timeout', function () { req.destroy(); resolve(null) })
      req.on('error', function () { resolve(null) })
      req.end()
    }), ms + 50, null)
  }

  async function cloud(): Promise<NonNullable<HostFacts['cloud']>> {
    var tok = await request(deps.http, { method: 'PUT', host: IMDS_HOST, path: '/latest/api/token', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '60' } }, IMDS_MS)
    if (!tok || tok.status !== 200 || !tok.body) return { imds: false }
    var get = function (p: string) {
      return request(deps.http, { method: 'GET', host: IMDS_HOST, path: '/latest/meta-data/' + p, headers: { 'X-aws-ec2-metadata-token': tok!.body } }, IMDS_MS)
    }
    var got = await Promise.all([get('instance-type'), get('placement/region'), get('public-ipv4')])
    var out: NonNullable<HostFacts['cloud']> = { imds: true, provider: 'aws' }
    if (got[0] && got[0].status === 200 && got[0].body) out.instanceType = got[0].body
    if (got[1] && got[1].status === 200 && got[1].body) out.region = got[1].body
    if (got[2]) out.hasPublicIpv4 = got[2].status === 200 && !!got[2].body
    return out
  }

  async function github(): Promise<boolean> {
    var r = await request(deps.https, { method: 'HEAD', host: 'github.com', path: '/' }, PROBE_MS)
    return !!r && r.status > 0
  }

  // 'host-setup-v1': what this account's agent sessions are set up with (HostSetup). Names only.
  var SETUP_TOOLS = ['aws', 'bun', 'cargo', 'claude', 'codex', 'deno', 'docker', 'ffmpeg', 'gcc', 'gh', 'git', 'go', 'helm', 'java', 'jq',
    'kubectl', 'make', 'mvn', 'node', 'npm', 'pnpm', 'psql', 'python3', 'rg', 'ruby', 'rustc', 'swift', 'terraform', 'tmux', 'uv', 'xcodebuild', 'yarn']
  /** Files under /usr/bin on macOS that only open an install dialog until the command line tools are there. */
  var SETUP_SHIMS: Record<string, boolean> = { git: true, make: true, gcc: true, python3: true, swift: true, xcodebuild: true }
  var SETUP_MAX = 400

  function uniq(list: string[]): string[] {
    return list.filter(function (v, i) { return !!v && list.indexOf(v) === i }).sort().slice(0, SETUP_MAX).map(function (v) { return v.slice(0, 120) })
  }

  /** Names in `dir` ending in `ext`, without it; folders holding `inner` when that is given. None when there is no such folder. */
  async function namesIn(dir: string, ext: string, inner?: string): Promise<string[]> {
    var all: string[]
    try { all = await deps.fs.promises.readdir(dir) } catch (_e) { return [] }
    all = all.filter(function (n) { return n.charAt(0) !== '.' }).slice(0, SETUP_MAX)
    if (inner) {
      var has = await Promise.all(all.map(function (n) { return exists(dir + '/' + n + '/' + inner) }))
      return uniq(all.filter(function (_n, i) { return has[i] }))
    }
    return uniq(all.filter(function (n) { return n.slice(-ext.length) === ext }).map(function (n) { return n.slice(0, -ext.length) }))
  }

  /** A settings file that is there and could not be read or parsed: what it holds is not known, never "nothing". */
  async function unreadable(p: string, read: unknown): Promise<boolean> { return !read && await exists(p) }

  async function memoryOf(file: string): Promise<{ sha: string; bytes: number } | null> {
    try {
      var st = await deps.fs.promises.stat(file)
      if (!st.isFile()) return null
      var text: string | null = null
      try { if (st.size <= 4 * 1024 * 1024) text = await deps.fs.promises.readFile(file, 'utf8') } catch (_e) { /* there, unread */ }
      if (text === null) return { sha: '', bytes: st.size }
      return text.trim() ? { sha: deps.sha256 ? deps.sha256(text) : '', bytes: st.size } : null
    } catch (_e) { return null }
  }

  /** A hook by its script's file name. Its line can carry a secret, so a line that names no script is only 'command'. */
  function hookName(command: unknown): string {
    // NAME=value parts go first: a value can look like a file name.
    var line = typeof command === 'string' ? command.replace(/[A-Za-z_][A-Za-z0-9_-]*=(?:"[^"]*"|'[^']*'|\S*)/g, ' ') : ''
    var m = /(?:^|[\s"'/])([A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl))(?=["'\s]|$)/.exec(line)
    return m ? m[1] : 'command'
  }

  async function claudeSetup(cwd: string): Promise<HostSetup['claude']> {
    var dir = deps.env.CLAUDE_CONFIG_DIR || deps.home + '/.claude'
    var mainFile = deps.env.CLAUDE_CONFIG_DIR ? dir + '/.claude.json' : deps.home + '/.claude.json'
    var LIMIT = 32 * 1024 * 1024
    var got = await Promise.all([readJson(dir + '/settings.json', LIMIT), readJson(mainFile, LIMIT), mcpFacts()])
    if (await unreadable(dir + '/settings.json', got[0]) || await unreadable(mainFile, got[1])) return undefined
    var lists = await Promise.all([memoryOf(dir + '/CLAUDE.md'), namesIn(dir + '/rules', '.md'), namesIn(dir + '/skills', '', 'SKILL.md'),
      namesIn(dir + '/agents', '.md'), namesIn(dir + '/commands', '.md')])
    var hooks: Array<{ event: string; name: string }> = []
    var byEvent = (got[0] && got[0].hooks) as Record<string, unknown> | undefined
    keysOf(byEvent).forEach(function (event) {
      var groups = byEvent![event]
      ;(Array.isArray(groups) ? groups : []).forEach(function (g) {
        var list = g && (g as { hooks?: unknown }).hooks
        ;(Array.isArray(list) ? list : []).forEach(function (h) {
          if (hooks.length < SETUP_MAX) hooks.push({ event: event.slice(0, 60), name: hookName(h && (h as { command?: unknown }).command) })
        })
      })
    })
    var enabled = (got[0] && got[0].enabledPlugins) as Record<string, unknown> | undefined
    var projects = (got[1] && got[1].projects) as Record<string, { mcpServers?: unknown }> | undefined
    var folder = cwd && projects && Object.prototype.hasOwnProperty.call(projects, cwd) ? projects[cwd] : null
    return {
      memory: lists[0], rules: lists[1], hooks: hooks,
      plugins: uniq(keysOf(enabled).filter(function (id) { return enabled![id] === true })),
      skills: lists[2], agents: lists[3], commands: lists[4],
      env: uniq(keysOf(got[0] && got[0].env)),
      mcp: (got[2] || []).filter(function (m) { return !m.offered }).map(function (m) { return m.plugin ? { name: m.name, plugin: m.plugin } : { name: m.name } }),
      folderMcp: uniq(keysOf(folder && folder.mcpServers)),
    }
  }

  async function codexSetup(): Promise<HostSetup['codex']> {
    var dir = deps.env.CODEX_HOME || deps.home + '/.codex'
    var text = ''
    try { text = await deps.fs.promises.readFile(dir + '/config.toml', 'utf8') } catch (_e) { /* none */ }
    var mcp: string[] = []
    text.split('\n').forEach(function (line) {
      // A table header only: [mcp_servers.name] or [mcp_servers."a name"], never its env sub-table.
      var m = /^\s*\[mcp_servers\.(?:"([^"\]]+)"|([A-Za-z0-9_-]+))\]\s*(?:#.*)?$/.exec(line)
      if (m) mcp.push(m[1] || m[2])
    })
    return { memory: await memoryOf(dir + '/AGENTS.md'), mcp: uniq(mcp) }
  }

  async function setup(cmd?: Record<string, unknown>): Promise<HostSetup> {
    var cwd = cmd && typeof cmd.cwd === 'string' ? cmd.cwd.replace(/(.)\/+$/, '$1') : ''
    var conf = deps.env.XDG_CONFIG_HOME || deps.home + '/.config'
    var out: HostSetup = { logins: {}, tools: [] }
    var clt = deps.platform === 'darwin' ? await macHas('clt') : true
    await Promise.all([
      within(claudeSetup(cwd), PROBE_MS, undefined).then(function (v) { if (v) out.claude = v }),
      within(codexSetup(), PROBE_MS, undefined).then(function (v) { if (v) out.codex = v }),
      within(Promise.all([exists((deps.env.GH_CONFIG_DIR || conf + '/gh') + '/hosts.yml'), exists(deps.home + '/.aws/config'), exists(deps.home + '/.aws/credentials')]), PROBE_MS, null)
        .then(function (v) { if (v) out.logins = { gh: v[0], aws: v[1] || v[2] } }),
      within(Promise.all(SETUP_TOOLS.map(which)), PROBE_MS, null).then(function (found) {
        if (found) out.tools = SETUP_TOOLS.filter(function (n, i) { return !!found[i] && (clt || !SETUP_SHIMS[n] || found[i]!.indexOf('/usr/bin/') !== 0) })
      }),
    ])
    return JSON.parse(JSON.stringify(out)) as HostSetup
  }

  async function facts(cmd?: Record<string, unknown>): Promise<HostFacts> {
    var env = deps.env
    var network = !(cmd && cmd.network === false) && !offline()
    var cpus = 0
    try { cpus = deps.os.cpus().length } catch (_e) { /* unknown */ }
    var out: HostFacts = {
      os: { platform: deps.platform, release: deps.os.release() },
      arch: deps.arch,
      cpus: cpus,
      memBytes: deps.os.totalmem(),
      home: deps.home,
      proxyEnv: {
        http: !!(env.http_proxy || env.HTTP_PROXY),
        https: !!(env.https_proxy || env.HTTPS_PROXY),
        noProxy: !!(env.no_proxy || env.NO_PROXY),
      },
      diskFreeBytes: null,
      cloud: null,
      internet: null,
      tools: {},
      uptimeSec: Math.round(deps.os.uptime()),
      probedAt: '',
    }
    if (env.SHELL) out.shell = env.SHELL
    out.fqdn = deps.os.hostname()
    TOOLS.forEach(function (tool) { out.tools[tool[0]] = null })
    var probe = function <T>(work: () => Promise<T>, ms: number, apply: (v: T) => void): Promise<void> {
      var p: Promise<T>
      try { p = work() } catch (e) { p = Promise.reject(e) }
      return within(p.then(function (v) { return { v: v } }), ms, null).then(function (r) { if (r) apply(r.v) })
    }
    var tasks: Array<Promise<void>> = [
      probe(osFacts, PROBE_MS, function (v) { Object.assign(out.os, v) }),
      probe(diskFree, PROBE_MS, function (v) { out.diskFreeBytes = v }),
      probe(fqdn, PROBE_MS, function (v) { out.fqdn = v }),
      probe(iosFacts, PROBE_MS * 4 + 400, function (v) { out.ios = v }),
      probe(browserFacts, PROBE_MS, function (v) { out.browsers = v }),
      probe(mcpFacts, PROBE_MS, function (v) { out.mcp = v }),
    ]
    TOOLS.forEach(function (tool) {
      // A macOS shim waits for its tools check first, so it gets two probe windows.
      tasks.push(probe(function () { return toolVersion(tool[0], tool[1]) }, PROBE_MS * 2 + 200, function (v) { out.tools[tool[0]] = v }))
    })
    // Never on macOS, CDK's own EC2 rule (aws-target.ts detectEc2): 169.254.169.254 is a
    // link-local address, so to macOS the request is local network access, asked of the
    // user for the program's path whenever no app is responsible for this daemon
    // (2026-11-12: a deploy's smoke boot, run from the land queue, asked "Allow
    // walnut-darwin-arm64 to find devices on local networks?" for its stage). The answer
    // is the one a Mac's probe always gave.
    if (network && deps.platform === 'darwin') out.cloud = { imds: false }
    else if (network) tasks.push(probe(cloud, IMDS_MS * 2 + 300, function (v) { out.cloud = v }))
    if (network) tasks.push(probe(github, PROBE_MS, function (v) { out.internet = { github: v } }))
    await within(Promise.all(tasks), TOTAL_MS, undefined)
    out.probedAt = new Date(now()).toISOString()
    // A probe still running past the budget must not change the answer already sent.
    return JSON.parse(JSON.stringify(out)) as HostFacts
  }

  /** The origin of a URL (scheme, host, port), or '' when it does not parse. */
  function originOf(raw: string): string {
    try { var u = new URL(raw); return u.protocol + '//' + u.host } catch (_e) { return '' }
  }

  function truthy(v: string | undefined): boolean {
    return !!v && v !== '0' && v.toLowerCase() !== 'false'
  }

  /** A NO_PROXY list that covers `host` (exact, a domain suffix, or '*'). */
  function bypassesProxy(host: string, noProxy: string): boolean {
    var h = host.toLowerCase().replace(/^\[|\]$/g, '')
    return noProxy.split(',').map(function (x) { return x.trim().toLowerCase().replace(/:\d+$/, '') }).filter(Boolean).some(function (n) {
      if (n === '*') return true
      var d = n.charAt(0) === '.' ? n.slice(1) : n
      return h === d || h.slice(-(d.length + 1)) === '.' + d
    })
  }

  /** Connect to `origin` and send a HEAD of '/': any answer means reached. Only a connection that was
   *  never made (or closed before any answer) is unreachable; a TLS failure (a proxy's own CA, an
   *  expired certificate) got through, so a continue tells, and its error is the user's to fix. */
  function reach(origin: string, ms: number): Promise<{ ok: boolean; error?: string }> {
    var NOT_REACHED = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ENETDOWN', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'error']
    return within(new Promise<{ ok: boolean; error?: string }>(function (resolve) {
      var u: URL
      try { u = new URL(origin) } catch (_e) { resolve({ ok: false, error: 'bad-url' }); return }
      var mod = u.protocol === 'https:' ? deps.https : deps.http
      var req: ReturnType<HostFactsDeps['http']['request']>
      try {
        req = mod.request({ method: 'HEAD', host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || undefined, path: '/', timeout: ms, agent: false } as never, function (res) {
          res.resume()
          resolve({ ok: true })
        })
      } catch (_e) { resolve({ ok: false, error: 'request-failed' }); return }
      req.on('timeout', function () { req.destroy(); resolve({ ok: false, error: 'timeout' }) })
      req.on('error', function (err: Error & { code?: string }) {
        var code = err && err.code ? String(err.code) : 'error'
        resolve({ ok: NOT_REACHED.indexOf(code) < 0, error: code })
      })
      req.end()
    }), ms + 100, { ok: false, error: 'timeout' })
  }

  async function endpoint(cmd?: Record<string, unknown>): Promise<ModelEndpointProbe> {
    var started = now()
    var dir = deps.env.CLAUDE_CONFIG_DIR || deps.home + '/.claude'
    var cwd = cmd && typeof cmd.cwd === 'string' && cmd.cwd ? cmd.cwd : ''
    var files = [dir + '/settings.json']
    if (cwd) files.push(cwd + '/.claude/settings.json', cwd + '/.claude/settings.local.json')
    var got = await Promise.all(files.map(function (f) { return readJson(f, 4 * 1024 * 1024) }))
    var fromSettings: Record<string, string> = {}
    got.forEach(function (g) {
      var e = g && g.env
      if (e && typeof e === 'object' && !Array.isArray(e)) {
        Object.keys(e).forEach(function (k) { var v = (e as Record<string, unknown>)[k]; if (typeof v === 'string') fromSettings[k] = v })
      }
    })
    var pick = function (k: string): { v?: string; via: 'settings' | 'env' } {
      if (fromSettings[k] !== undefined) return { v: fromSettings[k], via: 'settings' }
      return { v: deps.env[k], via: 'env' }
    }
    var url = ''
    var via: ModelEndpointProbe['via'] = 'default'
    var use = function (k: string, fallback: string) {
      var p = pick(k)
      var o = p.v ? originOf(p.v) : ''
      if (o) { url = o; via = p.via } else { url = fallback; via = 'default' }
    }
    if (truthy(pick('CLAUDE_CODE_USE_BEDROCK').v)) {
      var region = pick('AWS_REGION').v || pick('AWS_DEFAULT_REGION').v || 'us-east-1'
      use('ANTHROPIC_BEDROCK_BASE_URL', 'https://bedrock-runtime.' + region + '.amazonaws.com')
    } else if (truthy(pick('CLAUDE_CODE_USE_VERTEX').v)) {
      var vr = pick('CLOUD_ML_REGION').v || 'us-east5'
      use('ANTHROPIC_VERTEX_BASE_URL', vr === 'global' ? 'https://aiplatform.googleapis.com' : 'https://' + vr + '-aiplatform.googleapis.com')
    } else if (truthy(pick('CLAUDE_CODE_USE_FOUNDRY').v)) {
      var res = pick('ANTHROPIC_FOUNDRY_RESOURCE').v
      use('ANTHROPIC_FOUNDRY_BASE_URL', res ? 'https://' + res + '.services.ai.azure.com' : 'https://api.anthropic.com')
    } else {
      use('ANTHROPIC_BASE_URL', 'https://api.anthropic.com')
    }
    var probed = url
    try {
      var host = new URL(url).hostname
      var https = url.indexOf('https:') === 0
      var proxy = (https ? pick('HTTPS_PROXY').v || pick('https_proxy').v : '') || pick('HTTP_PROXY').v || pick('http_proxy').v || ''
      var noProxy = pick('NO_PROXY').v || pick('no_proxy').v || ''
      if (proxy && originOf(proxy) && !bypassesProxy(host, noProxy)) probed = originOf(proxy)
    } catch (_e) { /* the URL is probed as it is */ }
    // A rehearsal's B connects to nothing outside (file comment): the endpoint is taken as reached, and says it was not probed.
    if (offline()) return { url: url, via: via, probed: probed, reachable: true, notProbed: 'WALNUT_REHEARSAL_OFFLINE', ms: now() - started, at: new Date(now()).toISOString() }
    var r = await reach(probed, PROBE_MS)
    var out: ModelEndpointProbe = { url: url, via: via, probed: probed, reachable: r.ok, ms: now() - started, at: new Date(now()).toISOString() }
    if (!r.ok && r.error) out.error = r.error
    return out
  }

  return { facts: facts, load: load, endpoint: endpoint, setup: setup }
}
