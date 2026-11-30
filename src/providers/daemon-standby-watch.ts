/**
 * This machine's standby watch, kept by the daemon runtime (createDaemonRuntime in daemon-standalone.ts, which on
 * today's machines runs inside the one Walnut service): on a machine that receives the leader's standby copy and
 * never led, `walnut leader watch --standby-dir <dir>` (src/commands/leader.ts runLeaderWatch) runs as its child, so
 * `leader_switch.takeover.enabled: true` takes over there too, and again after every reboot
 * (docs/reference/leader-switch.md, "Where the watch runs").
 *
 * It starts the child only while all of these hold, looked at every 15 s:
 *   - this machine's pointer (standby-watch-files.ts, written by `walnut standby receive init`) names a standby
 *     folder that exists, and that folder still holds a copy (`<dir>/copy`);
 *   - no takeover of that folder made this machine the leader (`<dir>/switch/takeover-*.state.json` at step
 *     `done`): the watch ends by itself then, and is never started again;
 *   - no standby of a handed-over home runs here (its pid file beside the machine id names a live process): this
 *     machine once led, and that standby runs its own watch (server.ts serveHandedOverHome).
 * A child that runs while they stop holding (the pointer names another folder, the copy went) is ended, and so is one
 * a runtime that died left running, once the pid file names it (by its start time) and nothing is wanted.
 *
 * As the host server's supervision does (host-server-core.ts): one child in its own process group, its pid and
 * start time in a pid file, its output appended to a capped log, an exit started again after 5 s doubling to
 * 5 min (a run of 10 min starts the count again). Never two watches on a machine: the pid file is the machine's
 * (beside the pointer, not in this runtime's dir), a live child it names (by its start time) is adopted and never
 * started beside, and a start holds an exclusive claim file, so a service update's old and new runtime never both
 * start one. The child ends with this runtime's stop (SIGTERM to its group: its own child, or an adopted one whose
 * start time still matches; never a pid <= 1), so an update starts it again on the new program; one a runtime that
 * died left running is adopted by the next. `walnut daemon uninstall` stops one left running
 * (daemon-service-uninstall-tail.ts).
 *
 * Its program is the `walnut` the leader's batches run on this machine (`walnut standby receive` through the daemon,
 * found on its PATH), with the daemon's own env (its HOME, its machine id file, its service's state dir, which the
 * takeover's role step needs). File work is fs/promises only: the runtime may run on a server's own thread.
 */
import path from 'node:path'
import type { DaemonEnv, DaemonLog } from './daemon-module-deps.js'
import { HANDED_OVER_STANDBY_FILE, handedOverStandbyDir, parseStandbyWatchPointer, standbyWatchFiles } from './standby-watch-files.js'

/**
 * The names this reads in a standby folder, as the leader switch writes them (core/leader/switch/ticket.ts
 * switchFolder, TAKEOVER_ID_PREFIX, targetStateName; takeover.ts copyHomeOf). Spelled here: the daemon bundle loads
 * nothing of the switch. tests/providers/daemon-standby-watch.test.ts holds them equal.
 */
export const STANDBY_FOLDER_NAMES = { copy: 'copy', stateFile: 'standby.json', switchFolder: 'switch', takeoverPrefix: 'takeover-', stateSuffix: '.state.json' } as const
/** The server lock a home's running server holds (core/instance-lock.ts instanceLockFileOf), its pid in it. */
export const HOME_SERVER_LOCK = 'server.lock.json'

interface WatchChild {
  pid?: number
  once(event: 'exit', cb: (code: number | null, signal: string | null) => void): unknown
  once(event: 'error', cb: (err: Error) => void): unknown
  unref(): void
}

type Fsp = Pick<typeof import('node:fs/promises'), 'readFile' | 'writeFile' | 'rename' | 'rm' | 'stat' | 'readdir' | 'mkdir' | 'open' | 'copyFile' | 'truncate' | 'access'>

export interface DaemonStandbyWatchDeps {
  fsp: Fsp
  /** The runtime's env: where this machine's files are (HOME, WALNUT_MACHINE_ID_FILE), the PATH `walnut` is found on, the child's env. */
  env: DaemonEnv
  /** Where the child runs. */
  cwd: string
  /** PATH dirs whose `walnut` is no CLI (the daemon's gateway shim). */
  notTheCli?: string[]
  spawn: (command: string, args: string[], opts: { cwd: string; env: Record<string, string>; detached: true; stdio: ['ignore', number, number] }) => WatchChild
  /** A pid's start time, or null when it is gone or did not read. */
  startTimeOf: (pid: number) => Promise<string | null>
  /** Whether a pid names any process (signal 0). */
  exists: (pid: number) => boolean
  /** Signal a whole process group; the caller never passes a pid <= 1. */
  killGroup: (pid: number, signal: 'SIGTERM') => void
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (t: unknown) => void
  logMsg: DaemonLog
  /** Tests: how often it looks (default 15 s), the log's cap (default 5 MB). */
  lookMs?: number
  maxLogBytes?: number
}

export type StandbyWatchState = 'off' | 'running' | 'retrying'

export interface StandbyWatchStatus {
  state: StandbyWatchState
  why?: string
  pid?: number
  standbyDir?: string
  adopted?: boolean
  restarts: number
  nextStartAt?: number
}

/** What the pid file holds (stop-followers.ts reads its `pid` and `startTime` the same way). */
interface Held { pid: number; startTime: string | null; standbyDir: string }

interface Run extends Held {
  startedAt: number
  /** Started by this clock: its exit event comes here, and while it has not, its pid is still its. */
  own: boolean
  /** Asked to end (no longer wanted): its end starts no backoff. */
  ending?: boolean
}

export function createDaemonStandbyWatch(deps: DaemonStandbyWatchDeps) {
  const { fsp } = deps
  const FIRST_DELAY_MS = 5_000
  const MAX_DELAY_MS = 5 * 60_000
  const STEADY_MS = 10 * 60_000
  const LOOK_MS = deps.lookMs ?? 15_000
  const MAX_LOG_BYTES = deps.maxLogBytes ?? 5 * 1024 * 1024
  /** A claim older than this (by the file's own clock) was left by a start that died: removed. */
  const CLAIM_STALE_MS = 60_000
  const X_OK = 1
  const files = standbyWatchFiles(deps.env)
  const notTheCli = new Set((deps.notTheCli ?? []).map((d) => path.resolve(d)))

  let started = false
  let stopped = false
  let run: Run | null = null
  let attempt = 0
  let restarts = 0
  let notBefore = 0
  let timer: unknown = null
  let looking: Promise<void> | null = null
  /** The pid file of a child that ended, being removed: the next start waits for it, so it never removes the new one's. */
  let dropping: Promise<void> = Promise.resolve()
  let why = 'not started'
  let lastSaid = ''
  /** How the last unasked end went: the same end again (a watch that exits at once, its config off) is not logged again. */
  let lastEnd = ''
  const errText = (err: unknown) => (err instanceof Error ? err.message : String(err))

  /** A reason it starts nothing, logged once per reason. */
  function idle(reason: string, quiet = false): void {
    why = reason
    if (quiet || reason === lastSaid) return
    lastSaid = reason
    deps.logMsg('info', 'standby watch: not running', { why: reason })
  }

  function schedule(ms: number): void {
    if (!started || stopped) return
    if (timer !== null) deps.clearTimer(timer)
    timer = deps.setTimer(() => { timer = null; void lookNow() }, Math.max(0, ms))
  }

  function nextLookIn(): number {
    if (run) return LOOK_MS
    const wait = notBefore - deps.now()
    return wait > 0 ? Math.min(LOOK_MS, wait) : LOOK_MS
  }

  function backoff(): number {
    const delay = Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** attempt)
    attempt += 1
    notBefore = deps.now() + delay
    schedule(delay)
    return delay
  }

  async function isDir(p: string): Promise<boolean> {
    return fsp.stat(p).then((st) => st.isDirectory(), () => false)
  }

  /**
   * The id of a takeover of `dir` that made this machine the leader, or null. One older than the copy's current batch
   * (a leader sends here again: the lead was switched back) no longer counts, unless a server still runs on the home it
   * made the leader's: a late batch of the old leader (one in flight from before its lease ran out, after the copy's
   * fence went at the commit) is no switch back, and no watch runs beside the leader.
   */
  async function takeoverDone(dir: string): Promise<string | null> {
    const folder = path.join(dir, STANDBY_FOLDER_NAMES.switchFolder)
    const names = await fsp.readdir(folder).catch(() => [] as string[])
    let copyAt: number | null | undefined
    for (const n of names) {
      if (!n.startsWith(STANDBY_FOLDER_NAMES.takeoverPrefix) || !n.endsWith(STANDBY_FOLDER_NAMES.stateSuffix)) continue
      let st: { step?: unknown; takeover?: unknown; log?: unknown; targetHome?: unknown } | null
      try { st = JSON.parse(await fsp.readFile(path.join(folder, n), 'utf8')) as typeof st } catch { continue }
      if (!st?.takeover || st.step !== 'done') continue
      const steps = Array.isArray(st.log) ? st.log as Array<{ at?: unknown }> : []
      const doneAt = Date.parse(String(steps[steps.length - 1]?.at ?? ''))
      copyAt ??= await copyCommittedAt(dir)
      if (Number.isFinite(doneAt) && copyAt !== null && copyAt > doneAt && !(await serverRunsOn(st.targetHome))) continue
      return n.slice(0, -STANDBY_FOLDER_NAMES.stateSuffix.length)
    }
    return null
  }

  /** Whether a live process holds `home`'s server lock (its server runs). */
  async function serverRunsOn(home: unknown): Promise<boolean> {
    if (typeof home !== 'string' || !home) return false
    try {
      const pid = Number((JSON.parse(await fsp.readFile(path.join(home, HOME_SERVER_LOCK), 'utf8')) as { pid?: unknown }).pid)
      return Number.isSafeInteger(pid) && pid > 1 && deps.exists(pid)
    } catch { return false }
  }

  /** When the folder's current batch was committed (its state file), or null. */
  async function copyCommittedAt(dir: string): Promise<number | null> {
    try {
      const at = Date.parse(String((JSON.parse(await fsp.readFile(path.join(dir, STANDBY_FOLDER_NAMES.stateFile), 'utf8')) as { current?: { committedAt?: unknown } }).current?.committedAt ?? ''))
      return Number.isFinite(at) ? at : null
    } catch { return null }
  }

  /**
   * The pid of a handed-over home's standby running on this machine, or 0: it runs its own watch (server.ts
   * serveHandedOverHome), so this machine once led and a second watch here would only race it.
   */
  async function handedOverStandby(): Promise<number> {
    const dir = handedOverStandbyDir(deps.env)
    for (const n of await fsp.readdir(dir).catch(() => [] as string[])) {
      if (!HANDED_OVER_STANDBY_FILE.test(n)) continue
      let pid = 0
      try { pid = Number((JSON.parse(await fsp.readFile(path.join(dir, n), 'utf8')) as { pid?: unknown }).pid) } catch { continue }
      if (Number.isSafeInteger(pid) && pid > 1 && deps.exists(pid)) return pid
    }
    return 0
  }

  /** The standby folder to watch, or why none (`quiet`: this machine receives no copy, the usual case). */
  async function wanted(): Promise<{ dir: string } | { why: string; quiet?: true }> {
    const text = await fsp.readFile(files.pointer, 'utf8').catch(() => null)
    if (text === null) return { why: `no standby pointer (${files.pointer}): this machine receives no standby copy`, quiet: true }
    const ptr = parseStandbyWatchPointer(text)
    if (!ptr) return { why: `the standby pointer ${files.pointer} does not read` }
    const dir = ptr.standbyDir
    if (!(await isDir(dir))) return { why: `the standby folder ${dir} does not exist` }
    if (!(await isDir(path.join(dir, STANDBY_FOLDER_NAMES.copy)))) return { why: `the standby folder ${dir} holds no copy` }
    const done = await takeoverDone(dir)
    if (done) return { why: `takeover ${done} of ${dir} made this machine the leader` }
    const standby = await handedOverStandby()
    if (standby) return { why: `the standby of a handed-over home runs here (pid ${standby}) and keeps its own watch` }
    return { dir }
  }

  /** 'yes' it still runs, 'no' gone or another process now, 'unknown' a live pid whose start time did not read. */
  async function aliveOf(h: Held): Promise<'yes' | 'no' | 'unknown'> {
    if (h.pid <= 1 || !h.startTime) return 'no'
    const now = await deps.startTimeOf(h.pid).catch(() => null)
    if (now !== null) return now === h.startTime ? 'yes' : 'no'
    return deps.exists(h.pid) ? 'unknown' : 'no'
  }

  function signal(r: Run): void {
    if (r.pid <= 1) return
    try { deps.killGroup(r.pid, 'SIGTERM') } catch { /* gone */ }
  }

  async function readHeld(): Promise<Held | null> {
    const text = await fsp.readFile(files.pid, 'utf8').catch(() => null)
    if (text === null) return null
    try {
      const h = JSON.parse(text) as { pid?: unknown; startTime?: unknown; standbyDir?: unknown }
      const pid = typeof h.pid === 'number' && Number.isSafeInteger(h.pid) ? h.pid : 0
      return { pid, startTime: typeof h.startTime === 'string' ? h.startTime : null, standbyDir: typeof h.standbyDir === 'string' ? h.standbyDir : '' }
    } catch { return { pid: 0, startTime: null, standbyDir: '' } }
  }

  async function writeHeld(r: Run): Promise<void> {
    const tmp = `${files.pid}.${process.pid}.tmp`
    await fsp.writeFile(tmp, JSON.stringify({ pid: r.pid, startTime: r.startTime, standbyDir: r.standbyDir, at: new Date().toISOString() }), { mode: 0o600 })
    await fsp.rename(tmp, files.pid)
  }

  /** The pid file goes only while it names `pid` (another runtime may have written its own since). */
  async function dropHeld(pid: number): Promise<void> {
    const held = await readHeld()
    if (held && (held.pid === pid || held.pid <= 1)) await fsp.rm(files.pid, { force: true }).catch(() => {})
  }

  /** The start claim: an exclusive create; one left by a start that died is removed, and this look starts nothing. */
  async function claim(): Promise<boolean> {
    try {
      const h = await fsp.open(files.claim, 'wx', 0o600)
      try { await h.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() })) } finally { await h.close() }
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      const st = await fsp.stat(files.claim).catch(() => null)
      if (st && Date.now() - st.mtimeMs >= CLAIM_STALE_MS) await fsp.rm(files.claim, { force: true }).catch(() => {})
      return false
    }
  }

  /** The first `walnut` on the daemon's PATH, past the daemon's own gateway shim; null for none. */
  async function findWalnut(): Promise<string | null> {
    for (const dir of String(deps.env.PATH ?? '').split(path.delimiter)) {
      if (!dir || !path.isAbsolute(dir) || notTheCli.has(path.resolve(dir))) continue
      const file = path.join(dir, 'walnut')
      try {
        await fsp.access(file, X_OK)
        if ((await fsp.stat(file)).isFile()) return file
      } catch { /* not here */ }
    }
    return null
  }

  /**
   * The child's env: the daemon's own, less BUN_BE_BUN (which would run the walnut file as bun), and the watch told to
   * wait while its copy does not name this machine yet (src/commands/leader.ts runLeaderWatch), never to end at once.
   * An env value, not a flag: an older `walnut` ignores it.
   */
  function childEnv(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(deps.env)) if (typeof v === 'string' && k !== 'BUN_BE_BUN') out[k] = v
    out.WALNUT_LEADER_WATCH_WAITS = '1'
    return out
  }

  async function openLog(): Promise<Awaited<ReturnType<Fsp['open']>>> {
    const st = await fsp.stat(files.log).catch(() => null)
    if (st && st.size > MAX_LOG_BYTES) await fsp.rename(files.log, `${files.log}.1`).catch(() => {})
    return fsp.open(files.log, 'a', 0o600)
  }

  /** The log of a child that runs, kept under its cap: it appends, so the bytes go to `.1` and the file is emptied in place. */
  async function capLog(): Promise<void> {
    const st = await fsp.stat(files.log).catch(() => null)
    if (!st || !st.isFile() || st.size <= MAX_LOG_BYTES) return
    await fsp.copyFile(files.log, `${files.log}.1`)
    await fsp.truncate(files.log, 0)
  }

  function ended(r: Run, code: number | null, sig: string | null, reason?: string): void {
    if (run !== r) return
    run = null
    dropping = dropping.then(() => dropHeld(r.pid)).catch(() => {})
    const ranMs = deps.now() - r.startedAt
    // Asked to end, or ended by itself with 0 (its takeover made this machine the leader): the next look decides.
    if (r.ending || code === 0) {
      attempt = 0
      notBefore = 0
      deps.logMsg('info', 'standby watch: ended', { pid: r.pid, code, signal: sig, ranMs })
      schedule(0)
      return
    }
    if (ranMs >= STEADY_MS) { attempt = 0; lastEnd = '' }
    restarts += 1
    const delay = backoff()
    // Its own output is in its log; the daemon's says each kind of end once in a row.
    const end = `${code}|${sig}|${reason ?? ''}`
    if (end === lastEnd) return
    lastEnd = end
    deps.logMsg('warn', 'standby watch: the watch ended; started again when still wanted', { pid: r.pid, code, signal: sig, ranMs, againInMs: delay, log: files.log, ...(reason ? { why: reason } : {}) })
  }

  function adopt(h: Held, alive: 'yes' | 'unknown'): void {
    run = { ...h, startedAt: deps.now(), own: false }
    why = ''
    lastSaid = ''
    deps.logMsg('info', 'standby watch: adopted the watch already running', { pid: h.pid, standbyDir: h.standbyDir, ...(alive === 'unknown' ? { startTime: 'did not read' } : {}) })
  }

  async function begin(dir: string): Promise<void> {
    await dropping
    await fsp.mkdir(path.dirname(files.pid), { recursive: true, mode: 0o700 })
    if (!(await claim())) return
    try {
      // Another runtime of this machine may have started one a moment ago.
      const held = await readHeld()
      if (held) {
        const alive = await aliveOf(held)
        if (alive !== 'no') { adopt(held, alive); return }
        await dropHeld(held.pid)
      }
      const program = await findWalnut()
      if (!program) {
        idle('no walnut program on this machine\'s PATH (the one `walnut standby receive` runs as) to run `walnut leader watch`')
        backoff()
        return
      }
      const log = await openLog()
      let r: Run | null = null
      try {
        if (stopped) return
        const child = deps.spawn(program, ['leader', 'watch', '--standby-dir', dir], { cwd: deps.cwd, env: childEnv(), detached: true, stdio: ['ignore', log.fd, log.fd] })
        if (child.pid && child.pid > 1) r = { pid: child.pid, startTime: null, standbyDir: dir, startedAt: deps.now(), own: true }
        const mine = r
        if (mine) run = mine
        child.once('exit', (code, sig) => { if (mine) ended(mine, code, sig) })
        child.once('error', (err) => {
          if (mine) ended(mine, null, null, `could not start: ${err.message}`)
          else { idle(`the watch could not start: ${err.message}`); backoff() }
        })
        child.unref()
      } catch (err) {
        idle(`the watch could not start: ${errText(err)}`)
        backoff()
        return
      } finally { await log.close().catch(() => {}) }
      if (!r) return // its error event says why
      // The pid file names it by its start time: without one, no later runtime could tell it from another process
      // and would start a second watch beside it. Such a child (its start time read twice, nothing) is ended now.
      const startTime = (await deps.startTimeOf(r.pid).catch(() => null)) ?? (await deps.startTimeOf(r.pid).catch(() => null))
      if (run !== r) return
      if (startTime === null) {
        deps.logMsg('warn', 'standby watch: its start time did not read; ending it', { pid: r.pid })
        signal(r)
        return
      }
      r.startTime = startTime
      await writeHeld(r)
      why = ''
      lastSaid = ''
      deps.logMsg('info', 'standby watch: started', { pid: r.pid, standbyDir: dir, program })
    } finally {
      await fsp.rm(files.claim, { force: true }).catch(() => {})
    }
  }

  async function look(): Promise<void> {
    const want = await wanted()
    const r = run
    if (r) {
      const alive = await aliveOf(r)
      if (run !== r) return
      if (alive === 'no') { ended(r, null, null, 'is no longer running'); await dropping; return }
      const stop = 'dir' in want ? (path.resolve(r.standbyDir) === want.dir ? null : `the pointer names ${want.dir} now`) : want.why
      if (stop === null) { await capLog().catch(() => {}); return }
      if (!r.ending && (r.own || alive === 'yes')) {
        r.ending = true
        deps.logMsg('info', 'standby watch: ending the watch, no longer wanted', { pid: r.pid, standbyDir: r.standbyDir, why: stop })
        signal(r)
      }
      return
    }
    if (!('dir' in want)) { idle(want.why, want.quiet === true); await endLeftRunning(want.why); return }
    if (deps.now() < notBefore) return
    await begin(want.dir)
  }

  /**
   * Nothing wanted and no watch of this runtime's: one the pid file names whose start time still matches was left
   * running by a runtime that died without its stop (its own process group outlives it). It is taken on to be ended,
   * never left watching a folder this machine no longer watches (its pointer removed: the leader turned the experiment
   * off; a takeover done). A live pid whose start time does not read is never signalled. Its end is seen at a later look.
   */
  async function endLeftRunning(reason: string): Promise<void> {
    const held = await readHeld()
    if (!held || (await aliveOf(held)) !== 'yes' || run || stopped) return
    const r: Run = { ...held, startedAt: deps.now(), own: false, ending: true }
    run = r
    deps.logMsg('info', 'standby watch: ending a watch left running, no longer wanted', { pid: r.pid, standbyDir: r.standbyDir, why: reason })
    signal(r)
  }

  /** One look now (the clock's own, and tests'). */
  function lookNow(): Promise<void> {
    if (stopped) return Promise.resolve()
    if (!looking) {
      looking = look()
        .catch((err: unknown) => { deps.logMsg('warn', 'standby watch: a look failed', { error: errText(err) }) })
        .finally(() => { looking = null; schedule(nextLookIn()) })
    }
    return looking
  }

  return {
    /** Starts the clock (its first look at once). */
    start(): void {
      if (started || stopped) return
      started = true
      schedule(0)
    },
    lookNow,
    /**
     * Ends the clock and the child: its own (its exit not seen, so its pid is still its), or an adopted one whose
     * start time still matches. The pid file stays: a child that did not end is adopted by the next runtime.
     */
    async stop(): Promise<void> {
      stopped = true
      if (timer !== null) { deps.clearTimer(timer); timer = null }
      const r = run
      run = null
      if (!r) return
      if (r.own || (await aliveOf(r)) === 'yes') {
        deps.logMsg('info', 'standby watch: ending the watch with this runtime', { pid: r.pid })
        signal(r)
      }
    },
    status(): StandbyWatchStatus {
      if (run) return { state: 'running', pid: run.pid, standbyDir: run.standbyDir, restarts, ...(run.own ? {} : { adopted: true }) }
      if (notBefore > deps.now()) return { state: 'retrying', why, restarts, nextStartAt: notBefore }
      return { state: 'off', why, restarts }
    },
  }
}

export type DaemonStandbyWatch = ReturnType<typeof createDaemonStandbyWatch>
