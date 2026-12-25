/**
 * Single-instance lock: at most ONE server process may own a given data
 * directory (WALNUT_HOME).
 *
 * Why this exists (2026-08-04 incident): a stray `node dist/cli.js web --port
 * 3467` (production mode, same ~/.open-walnut) ran alongside the real :3456
 * server for a day. Both processes hold an in-process whole-store task cache
 * (task-manager.ts taskStoreCache) that is only invalidated by their OWN
 * writes, and writeStore() persists a full snapshot that DELETES rows absent
 * from it — so each server silently erased the tasks the other had just
 * created. Different PORT does not mean different DATA: the lock therefore
 * guards WALNUT_HOME, not the port.
 *
 * Mechanics: an O_EXCL-created lock file at {WALNUT_HOME}/server.lock.json
 * containing {pid, port, startedAt} and, on Linux, `mark` (the writer's pid
 * namespace, boot id and start ticks, lib/proc-mark.ts). On conflict we probe
 * the recorded pid with kill(pid, 0):
 *   - alive  → refuse to start (throw InstanceLockError with actionable text)
 *   - dead   → stale lock from a crash (SIGKILL skips our cleanup) → take over
 * and, in the writer's own pid namespace on Linux, a pid that answers but is
 * provably not the writer is dead too: a zombie (it exited and only its parent
 * has not reaped it: it holds nothing), or a process of another boot or start
 * time (the pid was reused). A killed server's restart was refused for minutes
 * by a pid that still answered (2026-11-29 takeover rehearsal). A pid that still
 * answers after SIGKILL is either a zombie (above) or a process the kernel is
 * still ending: SIGKILL is pending, but one of its threads is inside a call that
 * has to end first (an fsync under heavy disk load: a 4 GB one kept a killed
 * pid answering 6 s on a quiet dev host). It never runs its own code again, but
 * that last call can still write, so the start waits it out
 * (waitOutDyingLockHolder) instead of refusing or taking the lock under it.
 * The lock is removed on stopServer() and on normal process exit. Ephemeral
 * servers / tests use their own throwaway HOME, so they lock their own dir and
 * never conflict with production.
 */

import fs from 'node:fs'
import path from 'node:path'
import { execFile } from '../lib/spawn-off-thread.js'
import { promisify } from 'node:util'
import { WALNUT_HOME, TASKS_DIR } from '../constants.js'
import { linuxDying, linuxPidNamespace, linuxProcStat, linuxStartMark, linuxTaskCount } from '../lib/proc-mark.js'
import { log, redactSensitiveText } from '../logging/index.js'
import { lsofProgram } from '../utils/lsof-program.js'

const execFileAsync = promisify(execFile)

/** The lock file of the server on data dir `home`. */
export function instanceLockFileOf(home: string): string { return path.join(home, 'server.lock.json') }
const LOCK_FILE = instanceLockFileOf(WALNUT_HOME)
/** The lock file, for a reader that waits on who holds it (core/deploy-switch.ts). */
export function instanceLockFile(): string { return LOCK_FILE }
/** Same value as task-db.ts TASK_DB_PATH — computed here to avoid importing the DB module. */
const TASK_DB_FILE = path.join(TASKS_DIR, 'tasks.sqlite')

interface LockPayload {
  pid: number
  port: number | null
  startedAt: string
  /** Linux: `<pid namespace>|<boot id>:<start ticks>` of the writer (ownMark). An older lock has none. */
  mark?: string
}

/** This process's mark for its lock, or undefined off Linux. */
function ownMark(): string | undefined {
  const ns = linuxPidNamespace()
  const start = linuxStartMark(process.pid)
  return ns && start ? `${ns}|${start}` : undefined
}

export class InstanceLockError extends Error {
  /** The holder was killed and the kernel still ends it: a start later succeeds (no launcher should give up on it). */
  readonly dying: boolean
  constructor(holder: LockPayload, dying = false) {
    super(
      (dying ? `The Walnut server pid ${holder.pid} was killed and the kernel is still ending it (a call it is inside has not finished): start again once it is gone. ` : '') +
      `Another Walnut server (pid ${holder.pid}, port ${holder.port ?? '?'}, started ${holder.startedAt}) ` +
      `already owns ${WALNUT_HOME}. Two servers on one data directory silently corrupt each other's ` +
      `writes (stale-cache full-snapshot rewrites delete the other's new tasks). ` +
      `Use \`--ephemeral\` to run a throwaway server on a snapshot copy, or stop the other process first.`,
    )
    this.name = 'InstanceLockError'
    this.dying = dying
  }
}

function readLock(): LockPayload | null {
  return readInstanceLockAt(WALNUT_HOME)
}

/** What the server on data dir `home` recorded in its lock (its pid and port), or null: missing or corrupt reads as absent. */
export function readInstanceLockAt(home: string): LockPayload | null {
  try {
    const raw = JSON.parse(fs.readFileSync(instanceLockFileOf(home), 'utf8')) as LockPayload
    return typeof raw?.pid === 'number' ? raw : null
  } catch {
    return null // missing or corrupt — treat as absent (corrupt = stale by definition)
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM = exists but not ours — still alive. ESRCH = gone.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Whether the server that wrote `holder` is gone: its pid answers no signal, or, read in the writer's pid namespace on
 * Linux, the pid is a zombie or dead (state Z or X, no other thread of it left), or the process there now is not the writer (its boot id or start
 * ticks differ from the lock's mark). A lock with no mark (an older Walnut, macOS) gets the zombie read only, in this
 * process's namespace: like the signal check before it, it cannot tell a pid of another namespace (a containerised
 * server on a shared data dir). Anything else, a live pid included, is the writer: the start is refused.
 */
export function instanceLockHolderGone(holder: Pick<LockPayload, 'pid' | 'mark'>): boolean {
  if (!isAlive(holder.pid)) return true
  const [ns, start] = holder.mark ? holder.mark.split('|') : [undefined, undefined]
  // A pid of another namespace names another process here: only the signal probe above counts.
  if (ns !== undefined && ns !== linuxPidNamespace()) return false
  const st = linuxProcStat(holder.pid)
  if (!st) return false
  // A zombie holds nothing only when no other thread of it is left: a main thread that exited while a pool thread is
  // still inside a call (an fsync after a kill) reads Z too, and that thread can still write (instanceLockHolderState).
  if ((st.state === 'Z' || st.state === 'X') && (linuxTaskCount(holder.pid) ?? 1) <= 1) return true
  if (start) {
    const now = linuxStartMark(holder.pid)
    if (now !== null && now !== start) return true
  }
  return false
}

/**
 * How the server that wrote `holder` stands: gone (instanceLockHolderGone), dying (Linux, read in the writer's own
 * namespace: killed or exiting, linuxDying), or running. A lock with no mark (an older Walnut) is read in this
 * process's namespace, as the zombie read is: a pid that names another namespace's process at worst waits while an
 * unrelated process here ends, never takes the lock early.
 */
export function instanceLockHolderState(holder: Pick<LockPayload, 'pid' | 'mark'>, dying: (pid: number) => boolean | null = linuxDying): 'gone' | 'dying' | 'running' {
  if (instanceLockHolderGone(holder)) return 'gone'
  const ns = holder.mark ? holder.mark.split('|')[0] : undefined
  if (ns !== undefined && ns !== linuxPidNamespace()) return 'running'
  return dying(holder.pid) === true ? 'dying' : 'running'
}

export interface DyingHolderWait {
  /** The data dir whose lock is read (default WALNUT_HOME). */
  home?: string
  /** Default 10 min: past it the lock refuses as it would have. */
  maxMs?: number
  /** Default 250 ms. */
  everyMs?: number
  /** Called when the wait starts and every 30 s of it. */
  onWait?: (pid: number, waitedMs: number) => void
  /** Tests: the holder's state, the clock and the pause. */
  state?: (holder: LockPayload) => 'gone' | 'dying' | 'running'
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Before acquireInstanceLock: while the lock's holder is dying (a server killed a moment ago that the kernel is still
 * ending), wait, without blocking the event loop, until it is gone. 'none': no dying holder; 'gone': it went;
 * 'replaced': another process wrote the lock meanwhile (acquireInstanceLock then decides); 'timeout': still dying after
 * maxMs (acquireInstanceLock then refuses, naming it). Nothing listens meanwhile: the wait logs every 30 s.
 */
export async function waitOutDyingLockHolder(o: DyingHolderWait = {}): Promise<'none' | 'gone' | 'replaced' | 'timeout'> {
  const home = o.home ?? WALNUT_HOME
  const state = o.state ?? ((h: LockPayload) => instanceLockHolderState(h))
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const maxMs = o.maxMs ?? 600_000
  const t0 = now()
  let told = -Infinity
  let dyingPid: number | null = null
  for (;;) {
    const holder = readInstanceLockAt(home)
    if (!holder || holder.pid === process.pid || state(holder) !== 'dying') {
      if (dyingPid === null) return 'none'
      return holder && holder.pid !== dyingPid ? 'replaced' : 'gone'
    }
    dyingPid ??= holder.pid
    const ms = now() - t0
    if (ms >= maxMs) return 'timeout'
    if (ms - told >= 30_000) { o.onWait?.(holder.pid, ms); told = ms }
    await sleep(o.everyMs ?? 250)
  }
}

let held = false

/**
 * Acquire the single-instance lock for WALNUT_HOME or throw InstanceLockError.
 * Call once from startServer() before any subsystem opens the databases.
 */
export function acquireInstanceLock(port: number | null): void {
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  const mark = ownMark()
  const payload: LockPayload = { pid: process.pid, port, startedAt: new Date().toISOString(), ...(mark ? { mark } : {}) }
  const body = JSON.stringify(payload)

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(LOCK_FILE, body, { flag: 'wx' })
      held = true
      installExitCleanup()
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      const holder = readLock()
      if (holder && holder.pid !== process.pid && !instanceLockHolderGone(holder)) {
        throw new InstanceLockError(holder, instanceLockHolderState(holder) === 'dying')
      }
      // Stale (dead holder / corrupt) — remove and retry the exclusive create.
      log.web.warn('stale instance lock — taking over', { staleHolder: holder ?? 'corrupt', lockFile: LOCK_FILE })
      try { fs.unlinkSync(LOCK_FILE) } catch { /* raced with another starter; retry handles it */ }
    }
  }
  // Two failed takeover attempts = a live racer beat us both times.
  const holder = readLock()
  throw new InstanceLockError(holder ?? { pid: -1, port: null, startedAt: 'unknown' })
}

/** Update the recorded port once listen() resolves (port 0 → real port). */
export function updateInstanceLockPort(port: number): void {
  if (!held) return
  const current = readLock()
  if (current?.pid !== process.pid) return
  try {
    fs.writeFileSync(LOCK_FILE, JSON.stringify({ ...current, port }))
  } catch { /* cosmetic only */ }
}

/** Release the lock if this process holds it. Safe to call repeatedly. */
export function releaseInstanceLock(): void {
  if (!held) return
  held = false
  const current = readLock()
  if (current?.pid !== process.pid) return // someone took over after our crash-probe — not ours
  try { fs.unlinkSync(LOCK_FILE) } catch { /* already gone */ }
}

let exitHookInstalled = false
function installExitCleanup(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.on('exit', releaseInstanceLock)
}

// ── Layer 2: foreign DB-holder detection ──────────────────────────────────
//
// The lock file only stops lock-AWARE builds. An old binary / stale dist copy
// predating the lock will happily open the same tasks.sqlite. lsof tells us
// who actually HOLDS the database file, regardless of what code they run.
//
// False-positive guard: hook child processes (on-stop/on-compact,
// src/hooks/shared.ts) open the DB for milliseconds. Every caller therefore
// requires the SAME pid to hold the file across two probes ~1.5s apart before
// treating it as a resident co-writer. lsof missing/failing = fail open.

export interface DbHolder {
  pid: number
  command: string
}

async function readProcessCommand(pid: number, fallback: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      'ps',
      ['-p', String(pid), '-o', 'command='],
      { timeout: 2000 },
    )
    const command = stdout.trim()
    return command ? redactSensitiveText(command).slice(0, 1000) : fallback
  } catch {
    return fallback
  }
}

// Child workers owned by this server may read the production databases while
// building derived indexes. A fresh server has an empty set, so an orphan from
// the previous server remains foreign and still blocks startup.
const managedDbHolderPids = new Set<number>()

export function registerManagedDbHolder(pid: number): () => void {
  if (!Number.isInteger(pid) || pid <= 0) return () => {}
  managedDbHolderPids.add(pid)
  return () => managedDbHolderPids.delete(pid)
}

/** Processes (other than us) currently holding tasks.sqlite open. */
export async function listForeignDbHolders(): Promise<DbHolder[]> {
  try {
    // -F pc → parseable "p<pid>\nc<command>" pairs. Exit code 1 = no holders.
    const { stdout } = await execFileAsync(lsofProgram(), ['-nP', '-F', 'pc', TASK_DB_FILE], { timeout: 10_000 })
    const holders: DbHolder[] = []
    let pid: number | null = null
    for (const line of stdout.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1))
      else if (
        line.startsWith('c')
        && pid !== null
        && pid !== process.pid
        && !managedDbHolderPids.has(pid)
      ) {
        holders.push({ pid, command: line.slice(1) })
        pid = null
      }
    }
    return Promise.all(holders.map(async (holder) => ({
      ...holder,
      command: await readProcessCommand(holder.pid, holder.command),
    })))
  } catch {
    return [] // no holders (lsof exit 1), lsof absent, or timeout — fail open
  }
}

/** Holders present in BOTH probes (spaced by `gapMs`) — i.e. resident, not a transient hook. */
export async function listPersistentForeignDbHolders(gapMs = 1500, exemptPid: number | null = null): Promise<DbHolder[]> {
  const first = (await listForeignDbHolders()).filter((h) => h.pid !== exemptPid)
  if (first.length === 0) return []
  await new Promise((r) => setTimeout(r, gapMs))
  const second = await listForeignDbHolders()
  const secondPids = new Set(second.map((h) => h.pid))
  return first.filter((h) => secondPids.has(h.pid))
}

export class ForeignDbHolderError extends Error {
  constructor(holders: DbHolder[]) {
    const list = holders.map((h) => `pid ${h.pid} (${h.command})`).join(', ')
    super(
      `Refusing to start: another process already holds ${TASK_DB_FILE}: ${list}. ` +
      `It is likely an older Walnut server that predates the instance lock — two writers on one ` +
      `database silently delete each other's tasks. Stop it (kill <pid>) or, if you are CERTAIN ` +
      `it is not a Walnut server, set WALNUT_IGNORE_DB_HOLDERS=1.`,
    )
    this.name = 'ForeignDbHolderError'
  }
}

/**
 * Startup gate against lock-UNAWARE co-writers. Call right after
 * acquireInstanceLock(): throws if some other process persistently holds the
 * task DB. WALNUT_IGNORE_DB_HOLDERS=1 downgrades to a logged error.
 *
 * Patience loop: during a dev:prod restart the OLD server's shutdown tail
 * (audio save, index close) can hold the DB for a few seconds after its port
 * closed. A holder that disappears within ~15s is that — wait it out; only a
 * holder that survives every round is a genuine resident co-writer.
 */
export async function assertNoForeignDbHolders(opts: { exemptPid?: number | null } = {}): Promise<void> {
  let holders: DbHolder[] = []
  for (let round = 0; round < 4; round++) {
    if (round > 0) {
      log.web.warn('foreign task-db holder present — waiting for it to exit (old server shutting down?)', { round, holders })
      await new Promise((r) => setTimeout(r, 4000))
    }
    // `exemptPid`: the server a handover took over from (web/handover/), which let go of every
    // writer before it said so and only has its exit left: never waited for or refused.
    holders = await listPersistentForeignDbHolders(undefined, opts.exemptPid ?? null)
    if (holders.length === 0) return
  }
  if (process.env.WALNUT_IGNORE_DB_HOLDERS === '1') {
    log.web.error('WALNUT_IGNORE_DB_HOLDERS=1 — starting DESPITE foreign task-db holders (data loss risk)', { holders })
    return
  }
  throw new ForeignDbHolderError(holders)
}

/** The condition id the SECOND WRITER card carries, so the all-clear retires it. */
export const TASK_DB_WRITERS_RECOVERY_KEY = 'task-db-writers'

/** What the watchdog remembers between ticks. */
export interface ForeignWriterWatchState {
  /** Holders seen last tick — the persistence filter (transient hooks last ms). */
  prevPids: Set<number>
  /** Pids already alerted on, so one rogue writer alerts once, not every tick. */
  alertedPids: Set<number>
  /** True since the last alert, until an all-clear — the recovery edge memory. */
  alerting: boolean
}

export function initialForeignWriterWatchState(): ForeignWriterWatchState {
  return { prevPids: new Set(), alertedPids: new Set(), alerting: false }
}

/**
 * One watchdog tick, as a pure decision: given this tick's holders and the
 * previous state, what should be reported and what is the next state?
 *
 * Extracted from the interval body so the two EDGES can be tested without lsof or
 * a real second writer. The subtle one is `allClear`: it must key off `holders`
 * being empty, NOT off `fresh`/`persistent` being empty. Those are also empty on
 * the tick right after an alert (alertedPids deliberately suppresses a re-alert
 * for the same pid), so keying the recovery off them would announce "fixed" while
 * the rogue writer is still holding the database.
 */
export function stepForeignWriterWatch(
  holders: DbHolder[],
  state: ForeignWriterWatchState,
): { alert: DbHolder[]; allClear: boolean; next: ForeignWriterWatchState } {
  const current = new Set(holders.map((h) => h.pid))
  const persistent = holders.filter((h) => state.prevPids.has(h.pid))
  const fresh = persistent.filter((h) => !state.alertedPids.has(h.pid))
  const alert = fresh.length > 0 ? fresh : []
  const allClear = alert.length === 0 && state.alerting && holders.length === 0
  return {
    alert,
    allClear,
    next: {
      prevPids: current,
      alertedPids: new Set(persistent.map((h) => h.pid)),
      alerting: alert.length > 0 ? true : state.alerting && !allClear,
    },
  }
}

/**
 * Runtime watchdog: catches a rogue writer that appears AFTER startup (an old
 * binary launched later bypasses both the lock file and the startup gate from
 * OUR side — only we can see it arrive). log.web.error routes into the
 * notification center via the log-error bridge, so this surfaces in the UI.
 * Persistence rule (same pid on consecutive ticks) filters transient hooks.
 *
 * `onAllClear` is the recovery half: the user kills the rogue process, and the
 * next tick that sees a single holder (us) retires the card. Optional and
 * injected, because this module must not import the notification store; the
 * server owns that. Fires on the failing→clear EDGE only — a healthy box would
 * otherwise pay for a locked scan of notifications.json every tick forever.
 *
 * Default tick is 5 minutes because each `lsof` walks the whole process table,
 * which costs seconds on a machine running ~1000 processes; a rogue writer still
 * alerts within two ticks.
 */
export function startForeignWriterWatchdog(
  intervalMs = 300_000,
  onAllClear?: () => void,
): { stop: () => void } {
  let state = initialForeignWriterWatchState()
  const timer = setInterval(() => {
    void listForeignDbHolders().then((holders) => {
      const { alert, allClear, next } = stepForeignWriterWatch(holders, state)
      state = next
      if (alert.length > 0) {
        log.web.error(
          'SECOND WRITER on the task database — tasks WILL silently disappear. Kill the listed process now.',
          { holders: alert, dbFile: TASK_DB_FILE, recoveryKey: TASK_DB_WRITERS_RECOVERY_KEY },
        )
      } else if (allClear) {
        log.web.info('task-db second-writer all clear — sole holder again')
        try { onAllClear?.() } catch { /* notification bookkeeping is best-effort */ }
      }
    })
  }, intervalMs)
  timer.unref?.()
  return { stop: () => clearInterval(timer) }
}
