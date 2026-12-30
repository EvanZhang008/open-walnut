/**
 * Where Walnut keeps this machine's runtime files. Two places, chosen apart since 2026-11-26:
 *
 *   the LOG dir     the server's scratch: its logs, pasted images, incident bundles, terminal
 *                   sockets. /tmp/open-walnut. The system's temp cleanup removing what nobody
 *                   touched for days is wanted there (gigabytes of pasted images).
 *   the DAEMON dir  the local session daemon's own files: who it is (daemon.port, daemon.pid,
 *                   daemon.instance), the sessions it holds (sessions.json), its sockets, programs,
 *                   trigger state and logs. $HOME/.cache/open-walnut, which no temp cleanup empties.
 *
 * Both were /tmp/open-walnut. The temp cleanup (macOS: files untouched for 3 days; systemd-tmpfiles:
 * 10 days) then removed a running daemon's files while it ran, and whoever looked for the daemon by
 * those files found none, started a second one, and that one gave way to the first: no session
 * started (2026-11-25, a released 0.6.37 with a daemon from an older release on a Mac and on a dev
 * host). A daemon now freshens its files (daemon-core.ts keepRuntimeFiles) and is found through its
 * instance lock (providers/daemon-lost-files.ts); this rule is the root of it: state that must
 * outlive days of nobody touching it does not live in a temp dir.
 *
 * Nothing that runs is moved: a daemon, and the sessions a daemon started since this machine booted,
 * keep the dir they are in (their registry, sockets and programs are there), so an existing install
 * changes dir only at its next reboot, when none of them is left. A login service set up before the
 * move moves then too, by itself (serviceStartDir): its config names /tmp/open-walnut, an update
 * keeps what it does not change, and until 2026-12-30 that kept every such host in the temp dir for
 * good. Older releases follow: they look for a running daemon in $HOME/.cache/open-walnut too, and
 * their daemons treat it as a production dir (it has been the place for a second user of one machine
 * since 2026-10-30, and for a host whose /tmp cannot hold the daemon: providers/remote-daemon-dir.ts,
 * the same rule for a host).
 * An older release that finds no daemon running starts its own in /tmp/open-walnut (after a
 * downgrade, or beside a newer server): the home daemon holds that dir's instance lock too and
 * leaves its registry linked there (providers/daemon-older-release-door.ts), so that daemon gives
 * way while this one runs and adopts the sessions that still run once it stopped. A link is never
 * one of the markers of rule 4.
 *
 * The DAEMON dir, in order:
 *   1. WALNUT_DAEMON_DIR, when set (tests, ephemeral and isolated servers; the LOG dir too).
 *   2. /tmp/open-walnut, then $HOME/.cache/open-walnut, when a daemon of ours runs there. A pid
 *      file written before the last boot is no running daemon.
 *   3. The one of the two this user's login service runs from, so the server waits for that daemon
 *      instead of starting a second one elsewhere: the one its config pins (`walnut daemon install`
 *      chose it), except that a pin on /tmp/open-walnut holds only while the service ran there since
 *      this machine booted (serviceStartDir).
 *   4. The one of the two a daemon of ours wrote its files in since this machine booted, the later
 *      one when both: sessions started there may still run, whether their daemon is a program
 *      that stopped, runs inside a server that is restarting, or lost its files to the cleanup.
 *   5. $HOME/.cache/open-walnut.
 *   6. /tmp/open-walnut when the home dir cannot hold the daemon (its socket paths would be too
 *      long, or it cannot be written) and /tmp/open-walnut is ours or free.
 * A process with no uid (Windows) or no $HOME always gets /tmp/open-walnut, and so does root under
 * another account's HOME (`sudo` on macOS): what root made there that account could not write. Root in a
 * home of its own (its passwd home, or one it owns: a container, a server kept by root) is like any account: it kept everything in /tmp
 * until 2026-12-30, and where /tmp took no write its server ran and no session ever answered.
 * An entry gives a process without a $HOME the account's own (lib/entry-home.ts).
 *
 * The LOG dir: WALNUT_DAEMON_DIR when it names a dir of its own (not one of the two above, which a
 * daemon hands to its sessions); /tmp/open-walnut when it is ours, or does not exist yet
 * and no other account's system unit runs its daemon there, and it can be written;
 * $HOME/.cache/open-walnut otherwise (another user owns /tmp/open-walnut, or will at its service's
 * start, or it is a symlink or a file: two accounts on one Linux box, 2026-10-30; or /tmp takes no
 * write: a released 0.6.53 ended at its start on that, 2026-12-30). No start may need the temp dir
 * (tests/e2e/boot-without-temp-e2e.test.ts).
 *
 * Read once per process, with a few synchronous stats: it decides module-level
 * constants (src/constants.ts), before any server work runs. scripts/lib/daemon-dir.sh is the
 * same rule for shell scripts.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { accountInfo } from './account.js'
import { rehearsalOffline } from '../utils/rehearsal-offline.js'
import { DAEMON_SERVICE_UNIT_NAME, daemonServiceConfigFiles, readDaemonServiceDir, serviceConfigRunsAs } from '../providers/daemon-service-config.js'
import { isServiceSetRuntimeDir, runtimeDirSocketsFit } from '../providers/service-set.js'

/** The shared default. Remote hosts call it PROD_REMOTE_DAEMON_DIR. */
export const SHARED_DAEMON_DIR = '/tmp/open-walnut'
/** Relative to $HOME. Both daemon builds recognise it as a production dir. */
export const USER_DAEMON_SUBDIR = '.cache/open-walnut'

/** Where the server's scratch goes. */
export interface LogDirLocalChoice {
  dir: string
  /** WALNUT_DAEMON_DIR named it. */
  explicit: boolean
  /** True when the dir is the $HOME one, not /tmp/open-walnut. */
  fallback: boolean
  /** Why /tmp/open-walnut is not used, as a clause. Fallback only. */
  reason?: string
}

/** Where the local session daemon keeps its files. */
export interface DaemonDirLocalChoice {
  dir: string
  /** WALNUT_DAEMON_DIR named it. */
  explicit: boolean
  /** Which rule chose it, as a clause for a log line ("a session daemon is running there"). */
  why: string
}

/**
 * The files a daemon writes in its dir when it starts and keeps there while it runs, one of which
 * is left even after the temp cleanup took every regular file (it removes no socket). Names from
 * daemon-standalone.ts and gateway-core.ts (tests/lib/daemon-dir.test.ts holds them together).
 * A host's one service keeps its sessions.json in its state dir, not here; its runtime dir still
 * dates by daemon.instance, which the runtime freshens hourly in every mode (keepRuntimeFiles).
 */
export const DAEMON_STATE_MARKERS = ['daemon.instance', 'sessions.json', 'agent-gateway.sock', 'daemon.port', 'daemon.pid'] as const

/** The seams the tests replace. */
export interface DaemonDirDeps {
  lstat(p: string): fs.Stats | null
  readFile(p: string): string | null
  /** The names in a dir; none when it cannot be read. */
  list(dir: string): string[]
  /** True when a process with this pid exists and is ours to signal. */
  alive(pid: number): boolean
  uid(): number | null
  userName(): string | null
  platform: string
  /** When this machine last booted (ms since the epoch). */
  bootTimeMs(): number
  /** The home root is given is root's own: the one passwd names (a container's mounted /root), or one root owns. */
  rootsOwnHome(home: string): boolean
  /** Why `dir` cannot hold the daemon, as a clause, or null when it can: `room` is the free bytes it needs. Creates nothing. */
  dirProblem(dir: string, room?: number): string | null
}

export const realDaemonDirDeps: DaemonDirDeps = {
  lstat: (p) => { try { return fs.lstatSync(p) } catch { return null } },
  readFile: (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return null } },
  list: (dir) => { try { return fs.readdirSync(dir) } catch { return [] } },
  alive: (pid) => {
    try { process.kill(pid, 0); return true } catch { return false }
  },
  uid: () => (typeof process.getuid === 'function' ? process.getuid() : null),
  userName: () => { try { return accountInfo().username } catch { return null } },
  platform: process.platform,
  bootTimeMs: () => Date.now() - os.uptime() * 1000,
  rootsOwnHome: (home) => rootsOwnHome(home, () => accountInfo().homedir),
  dirProblem: (dir, room = FRESH_ROOM) => {
    if (!runtimeDirSocketsFit(dir)) return 'its socket paths would be too long'
    // The dir, or the nearest parent that exists: ours to write in, and a real directory.
    let at = path.resolve(dir)
    for (;;) {
      let st: fs.Stats | null = null
      try { st = fs.statSync(at) } catch { /* not there: look at its parent */ }
      if (st) {
        if (!st.isDirectory()) return `${at} is not a directory`
        try { fs.accessSync(at, fs.constants.W_OK | fs.constants.X_OK) } catch { return `${at} cannot be written` }
        return diskFull(at, room) ? `the disk of ${at} is full` : null
      }
      const up = path.dirname(at)
      if (up === at) return `${dir} cannot be created`
      at = up
    }
  },
}

/** `home` is the one passwd names for this account (it throws with no entry), or root owns it. */
export function rootsOwnHome(home: string, passwdHome: () => string): boolean {
  try { if (path.resolve(passwdHome()) === path.resolve(home)) return true } catch { /* no passwd entry */ }
  try { return fs.statSync(home).uid === 0 } catch { return false }
}

/** The free disk a dir needs to be chosen new: with less, the daemon could not write the files it starts with. */
const FRESH_ROOM = 1024 * 1024
/**
 * And to be kept, where sessions or terminals of this boot may live: leaving such a dir loses them, so only a
 * disk that takes nothing at all counts as one that takes no write. Low space alone moves nobody.
 */
const KEPT_ROOM = 64 * 1024

/** The disk under `dir` has less than `room` left for this account (root may use the reserved blocks too). False when it cannot be asked. */
function diskFull(dir: string, room: number): boolean {
  try {
    const st = fs.statfsSync(dir)
    return st.blocks > 0 && (process.getuid?.() === 0 ? st.bfree : st.bavail) * st.bsize < room
  } catch { return false }
}

type Env = Record<string, string | undefined>

/**
 * $HOME/.cache/open-walnut, or null without a $HOME. Only $HOME counts, as in
 * both daemon builds and the remote probe: the passwd home of a process whose
 * $HOME points elsewhere (sudo, a service) is not where its daemon looks.
 */
export function userDaemonDir(env: Env = process.env): string | null {
  const home = env.HOME
  return home && path.isAbsolute(home) ? path.join(home, USER_DAEMON_SUBDIR) : null
}

type DirState = 'absent' | 'ours' | 'not-owned' | 'not-a-directory'

function dirState(dir: string, deps: DaemonDirDeps): DirState {
  const st = deps.lstat(dir)
  if (!st) return 'absent'
  if (st.isSymbolicLink()) return 'not-owned'
  if (!st.isDirectory()) return 'not-a-directory'
  const uid = deps.uid()
  return uid === null || st.uid === uid ? 'ours' : 'not-owned'
}

/**
 * A daemon of ours runs from this dir: the dir and its pid file are ours, the
 * pid file was written since this machine booted (the home dir survives a
 * reboot, and with it a pid that some other process may hold now), the pid is
 * alive and a port file is there (the remote probe's w_live, without the `ps`
 * check, which would cost a child process here).
 */
function liveDaemonIn(dir: string, deps: DaemonDirDeps): boolean {
  if (dirState(dir, deps) !== 'ours') return false
  const pidFile = deps.lstat(path.join(dir, 'daemon.pid'))
  const uid = deps.uid()
  if (!pidFile || !pidFile.isFile() || (uid !== null && pidFile.uid !== uid)) return false
  if (pidFile.mtimeMs < deps.bootTimeMs() - BOOT_SLACK_MS) return false
  const pid = parseInt((deps.readFile(path.join(dir, 'daemon.pid')) ?? '').trim(), 10)
  if (!(pid > 1)) return false
  if (!(deps.readFile(path.join(dir, 'daemon.port')) ?? '').trim()) return false
  return deps.alive(pid)
}

/** The uptime clock is read to the second: a pid file this close to the boot still counts. */
const BOOT_SLACK_MS = 5_000

/** This user's login service runs its daemon from `dir` (an installed config pins it). */
function servicePinsDir(dir: string, env: Env, deps: DaemonDirDeps): boolean {
  const home = env.HOME
  if (!home) return false
  const me = { name: deps.userName(), uid: deps.uid() }
  return daemonServiceConfigFiles(deps.platform, home).some((file) => {
    const text = deps.readFile(file)
    if (text === null || !serviceConfigRunsAs(deps.platform, text, me)) return false
    const pinned = readDaemonServiceDir(deps.platform as 'linux' | 'darwin', text)
    return pinned !== null && path.resolve(pinned) === path.resolve(dir)
  })
}

/**
 * Another account's system unit (readable by everyone) runs its daemon from
 * `dir`: after a reboot that account's service must find it free, so taking it
 * first would leave that service failing on another user's dir.
 */
function otherAccountPinsDir(dir: string, deps: DaemonDirDeps): boolean {
  if (deps.platform !== 'linux') return false
  const text = deps.readFile(path.join('/etc', 'systemd', 'system', DAEMON_SERVICE_UNIT_NAME))
  if (text === null || serviceConfigRunsAs('linux', text, { name: deps.userName(), uid: deps.uid() })) return false
  const pinned = readDaemonServiceDir('linux', text)
  return pinned !== null && path.resolve(pinned) === path.resolve(dir)
}

/**
 * When a daemon of ours last wrote its files in `dir` since this machine booted (ms), or 0: the dir
 * is ours and one of DAEMON_STATE_MARKERS is ours and dated after the boot. Sessions started there
 * may still run. The home dir survives a reboot, and so does /tmp on many Linuxes: files from before
 * the boot belong to nothing that runs.
 */
function daemonStateSinceBoot(dir: string, deps: DaemonDirDeps, names: readonly string[] = DAEMON_STATE_MARKERS): number {
  if (dirState(dir, deps) !== 'ours') return 0
  const uid = deps.uid()
  const boot = deps.bootTimeMs() - BOOT_SLACK_MS
  let newest = 0
  for (const name of names) {
    const st = deps.lstat(path.join(dir, name))
    if (!st || st.isDirectory() || st.isSymbolicLink() || (uid !== null && st.uid !== uid)) continue
    // Whole seconds, as the shell copies of this rule read a file's time: two dirs written in the
    // same second are a tie in all of them (the home dir then).
    const at = Math.floor(st.mtimeMs / 1000) * 1000
    if (st.mtimeMs >= boot && at > newest) newest = at
  }
  return newest
}

/** /tmp/open-walnut is ours to use: it is ours, or free and no other account's system unit runs its daemon there. */
function sharedDirProblem(deps: DaemonDirDeps): string | null {
  const state = dirState(SHARED_DAEMON_DIR, deps)
  if (state === 'ours') return null
  if (state === 'absent') return otherAccountPinsDir(SHARED_DAEMON_DIR, deps) ? `another user's login service runs its Walnut server from ${SHARED_DAEMON_DIR}` : null
  return state === 'not-a-directory' ? `${SHARED_DAEMON_DIR} is not a directory` : `${SHARED_DAEMON_DIR} belongs to another user`
}

/** /tmp/open-walnut or $HOME/.cache/open-walnut: where a Walnut started with no overrides keeps its files. */
function isDefaultProductionDir(dir: string, env: Env): boolean {
  const resolved = path.resolve(dir)
  const user = userDaemonDir(env)
  return resolved === SHARED_DAEMON_DIR || (!!user && resolved === path.resolve(user))
}

/** The home dir this account may use; null (no uid on Windows, no home, root under another account's HOME): /tmp/open-walnut for everything. */
function homeDirOf(env: Env, deps: DaemonDirDeps): string | null {
  const user = userDaemonDir(env)
  const uid = deps.uid()
  if (!user || uid === null) return null
  return uid !== 0 || deps.rootsOwnHome(env.HOME!) ? user : null
}

/** The local session daemon's dir (the order is in the file header). */
export function chooseLocalDaemonDir(env: Env = process.env, deps: DaemonDirDeps = realDaemonDirDeps): DaemonDirLocalChoice {
  const named = env.WALNUT_DAEMON_DIR
  if (named) return { dir: named, explicit: true, why: 'WALNUT_DAEMON_DIR names it' }
  const shared = (why: string): DaemonDirLocalChoice => ({ dir: SHARED_DAEMON_DIR, explicit: false, why })
  const user = homeDirOf(env, deps)
  if (!user) return shared('this account has no home dir of its own for it')
  const home = (why: string): DaemonDirLocalChoice => ({ dir: user, explicit: false, why })

  if (liveDaemonIn(SHARED_DAEMON_DIR, deps)) return shared('a Walnut server is running there')
  if (liveDaemonIn(user, deps)) return home('a Walnut server is running there')

  if (servicePinsDir(user, env, deps)) return home('the login service runs the Walnut server from there')
  const sharedProblem = sharedDirProblem(deps)
  if (!sharedProblem && servicePinsDir(SHARED_DAEMON_DIR, env, deps)) {
    return serviceStaysShared(user, deps) ? shared('the login service runs the Walnut server from there')
      : home('the login service moves there at its first start since this machine started')
  }

  const usedShared = daemonStateSinceBoot(SHARED_DAEMON_DIR, deps)
  const usedHome = daemonStateSinceBoot(user, deps)
  const since = 'a Walnut server ran there since this machine started, and its sessions may still run'
  // Sessions in a dir nothing can be written to are out of reach whichever dir is chosen.
  if (usedShared > usedHome && !deps.dirProblem(SHARED_DAEMON_DIR, KEPT_ROOM)) return shared(since)
  if (usedHome > 0) return home(since)

  const homeProblem = deps.dirProblem(user)
  if (!homeProblem) return home('no temp cleanup empties it')
  if (!sharedProblem) return shared(`${user} cannot hold it (${homeProblem})`)
  return home(sharedProblem)
}

/**
 * A login service whose config pins /tmp/open-walnut stays there: it ran there since this machine
 * booted, so its sessions may still run with that dir in their environment, or the home dir cannot
 * hold it.
 */
function serviceStaysShared(user: string, deps: DaemonDirDeps): boolean {
  if (deps.dirProblem(user)) return true
  // Any file of a daemon's, its log above all: a planned stop (every update's) removes the markers, and
  // a service taken for moved there ran from another dir than its update waited in, and was put back.
  // Not a stand-in's (providers/daemon-update-standin.ts): its log is there before anything ran.
  const names = deps.list(SHARED_DAEMON_DIR).filter((n) => /^(daemon[.-]|sessions\.json$|agent-gateway\.sock$)/.test(n) && !/^daemon.standin/.test(n))
  return !deps.dirProblem(SHARED_DAEMON_DIR, KEPT_ROOM) && daemonStateSinceBoot(SHARED_DAEMON_DIR, deps, names) > 0
}

/**
 * Where a login service that starts with `env` (its config's) runs, when not where that env says: one
 * pinned to /tmp/open-walnut moves to $HOME/.cache/open-walnut at its first start since this machine
 * booted, the one moment none of its sessions is left, and its config names that dir from then on
 * (providers/daemon-service-dir-move.ts); launchd and systemd go on handing the old env until they read
 * the config again. Null: as the env says. The service's sessions and durable state are in its state
 * dir, which does not move. scripts/lib/daemon-dir.sh follows the same rule; the update's shell looks
 * where the service runs (providers/daemon-update-shell.ts upLine).
 */
export function serviceStartDir(env: Env = process.env, deps: DaemonDirDeps = realDaemonDirDeps): string | null {
  const named = env.WALNUT_DAEMON_DIR
  if (!named || path.resolve(named) !== SHARED_DAEMON_DIR) return null
  const user = homeDirOf(env, deps)
  return user && (servicePinsDir(user, env, deps) || !serviceStaysShared(user, deps)) ? user : null
}

/**
 * The server's scratch dir (the rule is in the file header). A WALNUT_DAEMON_DIR that names one of
 * the two production dirs names no log dir: a daemon hands its own dir to every session it starts,
 * so a `walnut` command or a log script run inside a session would look for the server's logs in
 * the daemon's dir.
 */
export function chooseLocalLogDir(env: Env = process.env, deps: DaemonDirDeps = realDaemonDirDeps): LogDirLocalChoice {
  const named = env.WALNUT_DAEMON_DIR
  if (named && !isDefaultProductionDir(named, env)) return { dir: named, explicit: true, fallback: false }
  const shared: LogDirLocalChoice = { dir: SHARED_DAEMON_DIR, explicit: false, fallback: false }
  const user = homeDirOf(env, deps)
  if (!user) return shared
  const taken = sharedDirProblem(deps)
  if (taken) return { dir: user, explicit: false, fallback: true, reason: taken }
  const unusable = deps.dirProblem(SHARED_DAEMON_DIR, KEPT_ROOM)
  return unusable && !deps.dirProblem(user) ? { dir: user, explicit: false, fallback: true, reason: unusable } : shared
}

let cached: DaemonDirLocalChoice | null = null
let cachedProduction: DaemonDirLocalChoice | null = null
let cachedLog: LogDirLocalChoice | null = null
let cachedProductionLog: LogDirLocalChoice | null = null

/** This process's daemon dir, chosen once. */
export function localDaemonDirChoice(): DaemonDirLocalChoice {
  if (!cached) cached = chooseLocalDaemonDir()
  return cached
}

/** This process's log dir, chosen once. */
export function localLogDirChoice(): LogDirLocalChoice {
  if (!cachedLog) cachedLog = chooseLocalLogDir()
  return cachedLog
}

/** The environment a Walnut started with no overrides has. */
function productionEnv(): Env {
  const { WALNUT_DAEMON_DIR: _named, ...env } = process.env
  return env
}

/**
 * The production daemon dir of this user on this machine, whatever
 * WALNUT_DAEMON_DIR says: what a Walnut started with no overrides uses. Without
 * an override it is this process's own choice, never a second look that could
 * land elsewhere.
 */
export function localProductionDaemonDir(): string {
  const own = localDaemonDirChoice()
  if (!own.explicit) return own.dir
  // A leader-switch rehearsal's server may not look at the account's own dirs: the name alone.
  if (rehearsalOffline()) return SHARED_DAEMON_DIR
  if (!cachedProduction) cachedProduction = chooseLocalDaemonDir(productionEnv())
  return cachedProduction.dir
}

/** The production log dir, the same way. */
export function localProductionLogDir(): string {
  const own = localLogDirChoice()
  if (!own.explicit) return own.dir
  if (rehearsalOffline()) return SHARED_DAEMON_DIR
  if (!cachedProductionLog) cachedProductionLog = chooseLocalLogDir(productionEnv())
  return cachedProductionLog.dir
}

/**
 * The production daemon dirs of this user: /tmp/open-walnut and
 * $HOME/.cache/open-walnut. A daemon in either is the production daemon (its
 * sessions outlive it, it may run as a login service); any other dir is an
 * isolated one (tests, sandboxes, ephemeral servers). The home dir counts by
 * the account's own home too: a process that inherited the real dir under a
 * faked HOME (a demo server inside a session) must still see the production
 * daemon there, and leave it alone. A service set's runtime dir (a second Walnut's own service on
 * this account, providers/service-set.ts) is one too: its sessions outlive it the same way.
 */
export function isProductionDaemonDir(dir: string, env: Env = process.env): boolean {
  const resolved = path.resolve(dir)
  if (resolved === SHARED_DAEMON_DIR) return true
  if ([userDaemonDir(env), accountDaemonDir()].some((own) => !!own && resolved === path.resolve(own))) return true
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  return [env.HOME, accountHome()].some((home) => isServiceSetRuntimeDir(resolved, home, uid))
}

let accountDir: string | null | undefined

/** $HOME/.cache/open-walnut by the passwd entry's home, whatever $HOME says. */
function accountDaemonDir(): string | null {
  if (accountDir === undefined) {
    const home = accountHome()
    accountDir = home ? path.join(home, USER_DAEMON_SUBDIR) : null
  }
  return accountDir
}

let accountHomeDir: string | null | undefined

/**
 * The passwd entry's home, read once (lib/account.ts): never os.userInfo().homedir, which bun
 * answers with $HOME, so under a faked HOME the account's real dir would not count.
 */
function accountHome(): string | null {
  if (accountHomeDir === undefined) {
    let home = ''
    try { home = accountInfo().homedir } catch { /* no passwd entry, or the lookup could not run */ }
    accountHomeDir = home && path.isAbsolute(home) ? home : null
  }
  return accountHomeDir
}

/**
 * Where a server appends its exit trace: /tmp/open-walnut-exit.log beside the
 * shared dir (where every Walnut server has always written it), inside the dir
 * otherwise, so a second user never writes into the first one's file.
 */
export function exitTraceFileFor(dir: string): string {
  return path.resolve(dir) === SHARED_DAEMON_DIR ? `${SHARED_DAEMON_DIR}-exit.log` : path.join(dir, 'exit.log')
}
