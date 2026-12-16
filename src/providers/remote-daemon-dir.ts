/**
 * Where the session daemon keeps its runtime files on a remote host.
 *
 * $HOME/.cache/open-walnut, which no temp cleanup empties (since 2026-11-26; lib/daemon-dir.ts
 * tells why, and is the same rule for the machine the server runs on). It was /tmp/open-walnut,
 * where the system's temp cleanup removed a running daemon's files after days of nobody touching
 * them. /tmp/open-walnut is still used when the home dir cannot hold the daemon: no $HOME, read-only,
 * mounted noexec (the daemon binary and the gateway shims cannot run there), full, or not ours.
 *
 * Nothing that runs is moved. One ssh round trip (buildDaemonDirProbeScript, run through `sh -s`)
 * answers all of it: is a daemon alive in either dir (that one wins, so a reconnect never strands a
 * running daemon), did a daemon of ours write its files in either since the host booted (sessions
 * started there may still run: that one is kept, the later one when both, which also covers a
 * daemon whose files the cleanup took), can the dir be created, written and executed from, and
 * how much space is left. The dir that is not going to be used is not created.
 *
 * Streams are unaffected: a production daemon keeps them under
 * ~/.open-walnut/tmp/streams whichever dir it runs from, and the start env pins
 * WALNUT_STREAMS_DIR there (daemonDirEnv) so even an older daemon build cannot
 * derive a different place.
 */

import path from 'node:path'
import { shq } from './remote-sh.js'
import { DAEMON_PID_SH } from './daemon-live-sh.js'
import { DAEMON_STATE_MARKERS } from '../lib/daemon-dir.js'
import { clause } from '../utils/format.js'

export const PROD_REMOTE_DAEMON_DIR = '/tmp/open-walnut'
/** Relative to $HOME on the host. Both daemon twins recognise it as a production dir. */
export const FALLBACK_DAEMON_SUBDIR = '.cache/open-walnut'
/** Below this the host gets a readiness problem that names the number. */
export const MIN_DAEMON_FREE_MB = 200

export type DirStatus =
  | 'ok' | 'read-only' | 'noexec' | 'full' | 'permission-denied' | 'not-a-directory' | 'no-home' | 'unusable'
  /** Another user owns it, or it is a symlink: someone else could swap the daemon under us. */
  | 'not-owned'
  /** Not tested (an attach-only ephemeral server never writes to a shared host). */
  | 'unchecked'

export interface DirProbe {
  path?: string
  status: DirStatus
  freeMb?: number
  /** A daemon answers from this dir right now (pid alive, port file present). */
  live: boolean
  /** When a daemon of ours last wrote its files there since the host booted (epoch seconds); 0 or absent: not since. */
  usedAt?: number
}

export interface DaemonDirProbe {
  /** Raw `uname -m`. */
  arch?: string
  /** Raw `uname -s` (Linux, Darwin, ...): the ssh path installs a Linux daemon only. */
  os?: string
  home?: string
  /** Set by a probe whose first choice is its dir in /tmp (DirProbeScriptOpts.preferTmp). */
  prefer?: 'tmp'
  tmp: DirProbe
  cache: DirProbe
}

export interface DaemonDirChoice {
  path: string
  /** True when the daemon runs from the $HOME dir, not /tmp (its start then names the dir: daemonDirEnv). */
  fallback: boolean
  /** Why the home dir is not used, as a clause ("`~/.cache/open-walnut` is read-only"). On /tmp for that reason, or unusable, only. */
  reason?: string
  /** Free space where the chosen dir lives. */
  freeMb?: number
  /** Neither dir passed the check: the start will most likely fail. */
  unusable?: boolean
}

const PROBE_HEADER = 'walnut-dir-probe v1'
const PROBE_DONE = 'walnut-dir-probe-done'

export interface DirProbeScriptOpts {
  /** Create/write/exec test. False = only look for a live daemon and free space. */
  writeTest?: boolean
  /** Absolute dirs instead of the production ones: test seams, and a test server's isolated dirs (remote-isolation.ts). */
  tmpDir?: string
  cacheDir?: string
  /** The fallback dir relative to the host's $HOME (a test server's `.cache/open-walnut-test/<key>/daemon`). */
  cacheSubdir?: string
  /** No fallback dir at all (the replica check's one named dir). */
  noCache?: boolean
  /**
   * The dir's parent must be ours too, never a symlink (an isolated dir nests in a root
   * of its own: /tmp/open-walnut-test-<key>/daemon). Never set for production, whose
   * parent is /tmp.
   */
  guardParent?: boolean
  /**
   * The dir in /tmp is the first choice and the one in HOME only where it cannot hold the daemon,
   * as before the production daemon's files left the temp dir: a test server's own root, which is
   * gone with the server and which nothing but that server looks for.
   */
  preferTmp?: boolean
  minFreeMb?: number
}

/** One POSIX sh script (run through `sh -s`) printing `key=value` lines between a header and a done line. */
export function buildDaemonDirProbeScript(opts: DirProbeScriptOpts = {}): string {
  const tmp = shq(opts.tmpDir ?? PROD_REMOTE_DAEMON_DIR)
  const cache = opts.noCache ? "''"
    : opts.cacheDir ? shq(opts.cacheDir)
    : `"\${HOME:+$HOME/${(opts.cacheSubdir ?? FALLBACK_DAEMON_SUBDIR).replace(/[^A-Za-z0-9._/-]/g, '')}}"`
  const min = opts.minFreeMb ?? MIN_DAEMON_FREE_MB
  const check = opts.writeTest === false ? 'echo unchecked' : 'w_check "$1"'
  return [
    'umask 077',
    `T=${tmp}`,
    `C=${cache}`,
    `echo '${PROBE_HEADER}'`,
    ...(opts.preferTmp ? ['echo "prefer=tmp"'] : []),
    'echo "arch=$(uname -m 2>/dev/null)"',
    'echo "os=$(uname -s 2>/dev/null)"',
    'echo "home=$HOME"',
    // The error text of a failed mkdir or write says which kind of unusable.
    'w_reason() { case "$1" in *[Rr]ead-only*) echo read-only;; *"No space"*|*[Qq]uota*) echo full;; '
      + '*[Pp]ermission*|*"not permitted"*) echo permission-denied;; *"Not a directory"*|*"File exists"*) echo not-a-directory;; *) echo unusable;; esac; }',
    'w_check() {',
    '  d=$1',
    '  [ -n "$d" ] || { echo no-home; return; }',
    '  if [ -e "$d" ] && [ ! -d "$d" ]; then echo not-a-directory; return; fi',
    // An isolated root someone else made (or a symlink planted in its place) is never ours to fill.
    ...(opts.guardParent ? ['  p=$(dirname "$d"); if [ -L "$p" ] || { [ -e "$p" ] && [ ! -O "$p" ]; }; then echo not-owned; return; fi'] : []),
    '  e=$(mkdir -p "$d" 2>&1) || { w_reason "$e"; return; }',
    // Checked again after the mkdir: one planted between the check and the mkdir is caught here.
    ...(opts.guardParent ? ['  if [ -L "$p" ] || [ ! -O "$p" ]; then echo not-owned; return; fi', '  chmod 700 "$p" 2>/dev/null'] : []),
    // A dir another user owns (or a symlink someone planted) is theirs to swap
    // the daemon in: never use it, even when it happens to be writable.
    '  if [ -L "$d" ] || [ ! -O "$d" ]; then echo not-owned; return; fi',
    '  chmod 700 "$d" 2>/dev/null',
    '  f="$d/.walnut-probe-$$"',
    `  e=$( (printf '#!/bin/sh\\nexit 0\\n' > "$f") 2>&1) || { rm -f "$f" 2>/dev/null; w_reason "$e"; return; }`,
    '  chmod 700 "$f" 2>/dev/null',
    '  if "$f" >/dev/null 2>&1; then r=ok; else r=noexec; fi',
    '  rm -f "$f" 2>/dev/null',
    '  echo "$r"',
    '}',
    // Free space of the dir, or of its nearest existing parent while it does not exist yet.
    'w_free() { t=$1; while [ -n "$t" ] && [ "$t" != / ] && [ ! -d "$t" ]; do t=$(dirname "$t"); done; df -Pk "$t" 2>/dev/null | awk \'NR==2 { print int($4 / 1024) }\'; }',
    // Only a dir we own can hold OUR live daemon (a planted pid file must not steer the connect),
    // and only a pid that is a daemon (a stale pid file's pid may name another process now).
    ...DAEMON_PID_SH,
    'w_live() { if [ -d "$1" ] && [ ! -L "$1" ] && [ -O "$1" ] && [ -O "$1/daemon.pid" ]; then p=$(cat "$1/daemon.pid" 2>/dev/null); '
      + 'if [ -n "$p" ] && [ -s "$1/daemon.port" ] && kill -0 "$p" 2>/dev/null && w_daemon "$p" "$1"; then echo 1; return; fi; fi; echo 0; }',
    `w_status() { ${check}; }`,
    // Boot time in seconds (Linux /proc/stat, macOS kern.boottime; empty: not checked), and a file's mtime.
    "w_boot=$(sed -n 's/^btime //p' /proc/stat 2>/dev/null)",
    `[ -n "$w_boot" ] || w_boot=$(sysctl -n kern.boottime 2>/dev/null | sed -n 's/^{ *sec = \\([0-9]*\\).*/\\1/p')`,
    'w_mt() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }',
    // When a daemon of ours last wrote its files in the dir since the boot (lib/daemon-dir.ts DAEMON_STATE_MARKERS), or 0.
    'w_used() { n=0; if [ -d "$1" ] && [ ! -L "$1" ] && [ -O "$1" ]; then',
    `  for f in ${DAEMON_STATE_MARKERS.join(' ')}; do g="$1/$f"`,
    '    { [ -e "$g" ] && [ ! -d "$g" ] && [ ! -L "$g" ] && [ -O "$g" ]; } || continue',
    '    m=$(w_mt "$g"); [ -n "$m" ] || continue',
    '    if [ -n "$w_boot" ] && [ "$m" -lt $((w_boot - 5)) ] 2>/dev/null; then continue; fi',
    '    [ "$m" -gt "$n" ] 2>/dev/null && n=$m',
    '  done; fi; echo "$n"; }',
    // Usable for the daemon: the check passed (or was not asked for) and the space is there.
    `w_good() { { [ "$1" = ok ] || [ "$1" = unchecked ]; } && [ "\${2:-999999}" -ge ${min} ] 2>/dev/null; }`,
    'tl=$(w_live "$T")',
    'cl=0; [ -n "$C" ] && cl=$(w_live "$C")',
    'tu=$(w_used "$T")',
    'cu=0; [ -n "$C" ] && cu=$(w_used "$C")',
    // The dir the daemon is going to use is checked first; the other one only when that one cannot hold it.
    `first=${opts.preferTmp ? 'T' : 'C'}; [ -n "$C" ] || first=T`,
    'if [ "$tl" = 1 ]; then first=T; elif [ "$cl" = 1 ]; then first=C; elif [ "$tu" -gt "$cu" ] 2>/dev/null; then first=T; '
      + 'elif [ "$cu" -gt "$tu" ] 2>/dev/null; then first=C; fi',
    'ts=unchecked; tf=; cs=unchecked; cf=',
    'if [ "$first" = T ]; then',
    '  ts=$(w_status "$T"); tf=$(w_free "$T")',
    '  if [ "$tl" != 1 ] && [ -n "$C" ] && ! w_good "$ts" "$tf"; then cs=$(w_status "$C"); cf=$(w_free "$C"); fi',
    'else',
    '  cs=$(w_status "$C"); cf=$(w_free "$C")',
    '  if [ "$cl" != 1 ] && ! w_good "$cs" "$cf"; then ts=$(w_status "$T"); tf=$(w_free "$T"); fi',
    'fi',
    '[ -n "$tf" ] || tf=$(w_free "$T")',
    'echo "tmp_path=$T"',
    'echo "tmp_live=$tl"',
    'echo "tmp_used=$tu"',
    'echo "tmp=$ts"',
    'echo "tmp_free_mb=$tf"',
    'echo "cache_path=$C"',
    'echo "cache_live=$cl"',
    'echo "cache_used=$cu"',
    '[ -n "$C" ] || cs=no-home',
    'echo "cache=$cs"',
    '[ -n "$cf" ] && echo "cache_free_mb=$cf"',
    `echo '${PROBE_DONE}'`,
  ].join('\n')
}

const STATUSES = new Set<DirStatus>(['ok', 'read-only', 'noexec', 'full', 'permission-denied', 'not-a-directory', 'no-home', 'unusable', 'not-owned', 'unchecked'])

function asStatus(v: string | undefined): DirStatus {
  return v && STATUSES.has(v as DirStatus) ? v as DirStatus : 'unusable'
}

function asMb(v: string | undefined): number | undefined {
  if (!v || !/^\d+$/.test(v)) return undefined
  return parseInt(v, 10)
}

/** Null when the reply is not a complete probe (an old stub, a cut-off answer): keep the default dir. */
export function parseDaemonDirProbe(output: string): DaemonDirProbe | null {
  const lines = output.split('\n').map((l) => l.trim())
  const start = lines.indexOf(PROBE_HEADER)
  const done = lines.lastIndexOf(PROBE_DONE)
  if (start < 0 || done < start) return null
  const kv = new Map<string, string>()
  for (const line of lines.slice(start + 1, done)) {
    const eq = line.indexOf('=')
    if (eq > 0) kv.set(line.slice(0, eq), line.slice(eq + 1))
  }
  const cachePath = kv.get('cache_path') || undefined
  return {
    ...(kv.get('arch') ? { arch: kv.get('arch') } : {}),
    ...(kv.get('os') ? { os: kv.get('os') } : {}),
    ...(kv.get('home') ? { home: kv.get('home') } : {}),
    ...(kv.get('prefer') === 'tmp' ? { prefer: 'tmp' as const } : {}),
    tmp: { path: kv.get('tmp_path') || PROD_REMOTE_DAEMON_DIR, status: asStatus(kv.get('tmp')), freeMb: asMb(kv.get('tmp_free_mb')), live: kv.get('tmp_live') === '1', usedAt: asMb(kv.get('tmp_used')) ?? 0 },
    cache: { path: cachePath, status: asStatus(kv.get('cache')), freeMb: asMb(kv.get('cache_free_mb')), live: kv.get('cache_live') === '1', usedAt: asMb(kv.get('cache_used')) ?? 0 },
  }
}

/** Why the daemon is not in the home dir, as a clause ("`~/.cache/open-walnut` is read-only"). */
export function describeHomeProblem(cache: DirProbe, minFreeMb = MIN_DAEMON_FREE_MB): string {
  const dir = `~/${FALLBACK_DAEMON_SUBDIR}`
  switch (cache.status) {
    case 'no-home': return 'this account has no home dir'
    case 'read-only': return `${dir} is read-only`
    case 'noexec': return 'the home dir is mounted noexec'
    case 'full': return 'the home dir is full'
    case 'permission-denied': return `${dir} is not writable (permission denied)`
    case 'not-a-directory': return `${dir} is a file, not a directory`
    case 'not-owned': return `${dir} belongs to another user (or is a symlink)`
    case 'ok':
    case 'unchecked':
      if (typeof cache.freeMb === 'number' && cache.freeMb < minFreeMb) return `the home dir is nearly full (${cache.freeMb} MB free)`
      return 'a Walnut server started in /tmp/open-walnut earlier may still hold sessions'
    default: return `${dir} is unusable`
  }
}

/**
 * Pick the dir. A live daemon wins (never strand a running one), then the dir a daemon of ours
 * wrote its files in since the host booted (the later one when both: its sessions may still run),
 * then the home dir, then /tmp when the home dir cannot hold the daemon. A low disk alone is a
 * readiness problem, not a reason to move when the other dir is just as full.
 */
export function chooseDaemonDir(probe: DaemonDirProbe, minFreeMb = MIN_DAEMON_FREE_MB): DaemonDirChoice {
  const tmpPath = probe.tmp.path ?? PROD_REMOTE_DAEMON_DIR
  const cachePath = probe.cache.path
  const usable = (d: DirProbe) => d.status === 'ok' || d.status === 'unchecked'
  const tmpUsable = usable(probe.tmp)
  const cacheUsable = !!cachePath && usable(probe.cache)
  const low = (mb?: number) => typeof mb === 'number' && mb < minFreeMb
  const tmpChoice = (reason?: string): DaemonDirChoice => ({ path: tmpPath, fallback: false, ...(reason ? { reason } : {}), ...(probe.tmp.freeMb !== undefined ? { freeMb: probe.tmp.freeMb } : {}) })
  const cacheChoice = (): DaemonDirChoice => ({ path: cachePath!, fallback: true, ...(probe.cache.freeMb !== undefined ? { freeMb: probe.cache.freeMb } : {}) })

  if (probe.tmp.live) return tmpChoice()
  if (probe.cache.live && cachePath) return cacheChoice()
  const tmpUsed = probe.tmp.usedAt ?? 0
  const cacheUsed = probe.cache.usedAt ?? 0
  if (tmpUsed > cacheUsed && tmpUsable) return tmpChoice()
  if (cacheUsed > tmpUsed && cacheUsable) return cacheChoice()
  if (probe.prefer === 'tmp') {
    // A test server's own root: its dir in /tmp, and the one in HOME only where that cannot hold the daemon.
    if (tmpUsable && !low(probe.tmp.freeMb)) return tmpChoice()
    if (cacheUsable && (!tmpUsable || !low(probe.cache.freeMb))) return cacheChoice()
    if (tmpUsable) return tmpChoice()
    return { ...tmpChoice(), unusable: true, reason: `${tmpPath} cannot be used (${probe.tmp.status})` }
  }
  if (cacheUsed > 0 && cacheUsable) return cacheChoice()
  if (cacheUsable && !low(probe.cache.freeMb)) return cacheChoice()
  if (tmpUsable && (!cacheUsable || !low(probe.tmp.freeMb))) return tmpChoice(describeHomeProblem(probe.cache, minFreeMb))
  if (cacheUsable) return cacheChoice()
  return { ...tmpChoice(), unusable: true, reason: describeHomeProblem(probe.cache, minFreeMb) }
}

/**
 * Env for the daemon start: the dir it was chosen, always named, so the daemon never picks one
 * itself (a daemon with no named dir keeps the shared dir only for the account's own HOME:
 * daemon-shared-places.ts; this start then waits where it chose). From the home dir, the production
 * streams dir pinned explicitly too.
 */
export function daemonDirEnv(choice: DaemonDirChoice | null, home?: string): Record<string, string> {
  if (!choice) return {}
  if (!choice.fallback) return { WALNUT_DAEMON_DIR: choice.path }
  const env: Record<string, string> = { WALNUT_DAEMON_DIR: choice.path }
  if (home) env.WALNUT_STREAMS_DIR = path.posix.join(home, '.open-walnut', 'tmp', 'streams')
  return env
}

/** `~/.cache/open-walnut` rather than the absolute path, for a UI line. */
export function displayDaemonDir(dir: string, home?: string): string {
  if (home && (dir === home || dir.startsWith(home.replace(/\/+$/, '') + '/'))) return '~' + dir.slice(home.replace(/\/+$/, '').length)
  return dir
}

/** The preflight warning for a daemon that is not where it should be: on /tmp because the home dir cannot hold it, or nowhere. */
export function daemonDirWarning(choice: DaemonDirChoice | null | undefined, home?: string): string | undefined {
  // The home dir is where the daemon belongs: never a warning, whatever reason a choice carries.
  if (!choice?.reason || (choice.fallback && !choice.unusable)) return undefined
  const reason = choice.reason.replace(/(~\/\.cache\/open-walnut|\/tmp\/open-walnut)(?![\w`])/g, '`$1`')
  if (choice.unusable) return `Neither \`~/${FALLBACK_DAEMON_SUBDIR}\` nor \`/tmp/open-walnut\` can hold the Walnut server (${reason}, and \`/tmp\` failed too).`
  return `Using \`${displayDaemonDir(choice.path, home)}\` for the Walnut server because ${clause(reason)}. The system's temp cleanup removes files there that nobody touched for days.`
}

/**
 * The production dirs a daemon may be running from on this host, `chosen`
 * first: /tmp/open-walnut and $HOME/.cache/open-walnut. Anything else (a test
 * dir) stands alone.
 */
export function productionDaemonDirs(chosen: string, home?: string | null): string[] {
  const cache = home ? path.posix.join(home, FALLBACK_DAEMON_SUBDIR) : null
  const prod = [PROD_REMOTE_DAEMON_DIR, ...(cache ? [cache] : [])]
  if (!prod.includes(chosen)) return [chosen]
  return [chosen, ...prod.filter((d) => d !== chosen)]
}

export interface LiveDaemonScan {
  dir: string
  pid: number
  port: number
  runtime: 'bun' | 'binary' | 'node' | 'unknown'
}

/**
 * One `sh -s` script: the first of `dirs` (in order) holding a live daemon we
 * own (pid alive and a daemon's, port file present), with the runtime read from
 * the live process's command line.
 */
export function buildLiveDaemonScanScript(dirs: string[]): string {
  return [
    ...DAEMON_PID_SH,
    ...dirs.map((d, i) => [
      `d=${shq(d)}`,
      'if [ -d "$d" ] && [ ! -L "$d" ] && [ -O "$d" ]; then',
      '  P=$(cat "$d/daemon.pid" 2>/dev/null); Q=$(cat "$d/daemon.port" 2>/dev/null)',
      '  if [ -n "$P" ] && [ -n "$Q" ] && kill -0 "$P" 2>/dev/null && w_daemon "$P" "$d"; then',
      '    R=unknown; case "$(w_args "$P")" in *daemon-linux-*|*daemon-darwin-*) R=binary;; *bun*) R=bun;; *node*) R=node;; esac',
      `    echo "walnut-live dir=${i} pid=$P port=$Q runtime=$R"; exit 0`,
      '  fi',
      'fi',
    ].join('\n')),
    'echo "walnut-live none"',
  ].join('\n')
}

/** True when the scan ran to its end and found no live daemon in any dir. */
export function liveDaemonScanFoundNone(output: string): boolean {
  return /^walnut-live none\s*$/m.test(output)
}

/** The live daemon the scan found, or null (none, or an unreadable reply). */
export function parseLiveDaemonScan(output: string, dirs: string[]): LiveDaemonScan | null {
  const m = output.match(/^walnut-live dir=(\d+) pid=(\d+) port=(\d+) runtime=(\w+)\s*$/m)
  if (!m) return null
  const dir = dirs[parseInt(m[1], 10)]
  const port = parseInt(m[3], 10)
  if (!dir || !(port > 0 && port < 65536)) return null
  const runtime = m[4] === 'bun' || m[4] === 'binary' || m[4] === 'node' ? m[4] : 'unknown'
  return { dir, pid: parseInt(m[2], 10), port, runtime }
}
