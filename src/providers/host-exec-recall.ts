/**
 * A host_exec job this daemon does not hold, read back from the host's audit file
 * (`<state dir>/host-exec-audit.jsonl`, host-exec-core.ts writes one start and one end line per
 * run). 2026-11-16: a task's Playwright run on a dev box ended (exit 0, its done line printed),
 * then the daemon was updated; the new daemon held its jobs only in memory, so every read of
 * that finished run answered 404 `unknown_job` although its log and its end line were on disk,
 * and the task's wait loop asked again every 15 s for half an hour.
 *
 * A job read back here answers as it did before the swap: its exit, its log, a wait_for over
 * its output, for as long as a finished job is answered (READ_BACK_FINISHED_MS after it ended). One with
 * a start line and no end line was running when the daemon that ran it stopped (a forced update
 * or a crash), and so was one a forced update stopped: it reads `running: false` with
 * `daemonEnded`, its end at the last write to its log, unless the daemon that wrote its start line
 * (`daemonPid`) still runs, whose run it is to answer. It is never counted as running (`running()`,
 * exec-runs-hold.ts), so it never holds an update.
 *
 * A run started detached (detached-run.ts: a start line with `detach`) is not ended by its daemon's
 * going: it runs on, writing its own log and exit file. `orphans()` names such a run once the daemon
 * that follows it (`daemonPid`, or the last `adopted` line's) is gone, so the next daemon adopts it
 * (host-exec-core.ts) instead of reading it as ended. `stopping` lines say why it was signalled, an
 * `ended-by-update` line with `reason: 'rollback'` that a rollback stopped it.
 *
 * Bundled into host-exec-core (the binary daemon and the host-exec-core.cjs sidecar).
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { PromptBlock } from './host-exec-watch.js'
import type { Job } from './host-exec-job.js'
import { NEVER_TOLD, exitOf, readExitFile, refusedAt } from './detached-run.js'
import type { AuditCut } from './host-exec-limits.js'

/**
 * Only the audit's last part is read at a daemon's first look: far more runs than a daemon keeps
 * (MAX_JOBS) fit in it, but on a busy host not a day of them, so a finished run read back after a
 * daemon restart is found only while it is among the latest (about 500 to 1,000 runs).
 */
export const RECALL_TAIL_BYTES = 1024 * 1024
/** The most runs the index holds: past it the oldest that ended are forgotten (a day of a busy host's polls stays bounded). */
export const RECALL_MAX_RUNS = 5_000
const JOB_ID_RE = /^hx-[A-Za-z0-9_-]{4,64}$/
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

export interface RecallDeps {
  /** The audit file (host-exec-core.ts `audit`). */
  auditFile: string
  /** The daemon's state dir: where a run with no task keeps its log. */
  stateDir: string
  /** Where task directories live on this host, for an audit line older than its `logFile` field. */
  taskDirRoot: string | null
  /** How long a finished job is kept: listed (`list`), its id taken by a new run, and one with no end line answered at all. */
  keepMs: number
  /**
   * How long a finished job whose end line is in the audit is still answered when read by its id
   * (`get`), from its audit lines and its log (default keepMs). Longer than keepMs: the machine of the one who reads it may sleep
   * through the hour (2026-12-15: a run ended while the Mac slept 80 min, and its read at the wake
   * answered unknown_job though its end line and log were on disk).
   */
  readBackMs?: number
  /** The deadline of a run whose start line names none. */
  defaultTimeoutMs: number
  now: () => number
  /** This daemon's pid, and whether another pid still runs: a run whose daemon still lives is that daemon's to answer. */
  selfPid: number
  alive: (pid: number) => boolean
  /** A detached run that ended and is forgotten now: its exit file can go (the daemon that wrote it may be gone). */
  forgetEnded?: (job: Job) => void
}

type Line = Record<string, unknown>

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const time = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : null
}

// Every look at the disk here is off the event loop (2026-12-14: an open under this file's audit
// read held the server's loop 268 ms while a host_exec read adopted orphans).
const statOf = (file: string) => fsp.stat(file).catch(() => null)
const there = async (p: string): Promise<boolean> => (await statOf(p)) !== null

/** Where the run kept its log: the start line says so since this file; an older line, as host-exec-core.ts named it. */
async function logOf(start: Line, jobId: string, task: string | null, d: Pick<RecallDeps, 'stateDir' | 'taskDirRoot'>): Promise<{ logFile: string; taskDir: string | null }> {
  const named = str(start.logFile)
  const guess = d.taskDirRoot && task && TASK_ID_RE.test(task) ? path.join(d.taskDirRoot, task) : null
  const taskDir = 'taskDir' in start ? str(start.taskDir) : guess && (await there(guess)) ? guess : null
  if (named) return { logFile: named, taskDir }
  const inTask = taskDir ? path.join(taskDir, 'host-exec', `${jobId}.log`) : null
  if (inTask && (await there(inTask))) return { logFile: inTask, taskDir }
  return { logFile: path.join(d.stateDir, 'host-exec', `${jobId}.log`), taskDir }
}

/** The run a start line (and its end line, if any) tells, as a job; exported for a detached run's adoption (host-exec-core.ts). */
export async function jobFromAudit(jobId: string, start: Line, end: Line | null, blocked: PromptBlock | null, byUpdate: boolean, d: Pick<RecallDeps, 'stateDir' | 'taskDirRoot' | 'defaultTimeoutMs'>, byRollback = false): Promise<Job | null> {
  const startedAt = num(start.startedAt) ?? time(start.at)
  if (startedAt === null) return null
  // Its shell never started (spawn_failed: an end line with only the error): there is no run to read.
  if (end && !('ms' in end) && typeof end.error === 'string') return null
  // The task that may read it: the start line names it since this file; before, the caller's task, the same one.
  const taskId = 'taskId' in start ? str(start.taskId) : str(start.task)
  const { logFile, taskDir } = await logOf(start, jobId, taskId, d)
  // The log's size and last write, read only when no end line names them.
  const log = end ? null : await statOf(logFile)
  // No end line, or one written as a forced update stopped it (endForUpdate): its daemon went first.
  const daemonEnded = end === null || byUpdate
  // Its end as the daemon that ran it measured it (`ms`), else as the end line's time says.
  const endedAt = end ? (num(end.ms) !== null ? startedAt + (end.ms as number) : time(end.at)) : Math.max(startedAt, log?.mtimeMs ?? startedAt)
  if (endedAt === null) return null
  const left = end?.leftBehind
  return {
    id: jobId, pid: null, startedAt, endedAt, shellExitedAt: endedAt,
    exitCode: end ? num(end.exitCode) : null, signal: end ? str(end.signal) : null,
    // A stop the update made is no host_exec_stop (host-exec-answers.ts words `killed` so).
    timedOut: end?.timedOut === true, killed: end?.killed === true && !byUpdate,
    cwd: str(start.cwd) ?? '', logFile, taskId,
    shell: str(start.shell) ?? '', loginShell: str(start.loginShell) ?? '', taskDir,
    command: (str(start.command) ?? '').slice(0, 200),
    blocked: end && typeof end.blocked === 'string' ? blocked : null,
    leftBehind: left !== undefined && left !== false,
    ...(Array.isArray(left) ? { leftCommands: left.filter((c): c is string => typeof c === 'string') } : {}),
    outputCut: end?.outputCut === true,
    timeoutMs: num(start.timeoutMs) ?? d.defaultTimeoutMs,
    before: { ports: [], files: [] }, unwatch: null, stopLeft: null,
    bytes: end ? (num(end.bytes) ?? 0) : (log?.size ?? 0),
    tail: [], tailBytes: 0, tailMax: 0, waiters: [], timer: null, waits: 0,
    ...(daemonEnded ? { daemonEnded: true as const } : {}),
    ...(start.resumable === true ? { resumable: true as const } : {}),
    ...(start.detach === true && typeof start.exitFile === 'string' ? { detached: { exitFile: start.exitFile } } : {}),
    ...(byRollback || end?.endedBy === 'rollback' ? { endedBy: 'rollback' as const } : end?.endedBy === 'let-go' ? { endedBy: 'let-go' as const } : {}),
    ...(end?.timedOut === true && num(end.timeoutLateMs) !== null ? { timeoutLateMs: end.timeoutLateMs as number } : {}),
  }
}

interface Run {
  start: Line
  end: Line | null
  blocked: PromptBlock | null
  byUpdate: boolean
  job?: Job | null
  /** A detached run's wrapper (its `spawned` line), and the daemon that follows it now (`adopted`). */
  pid?: number
  owner?: number
  /** What ps named as the wrapper's start (its `listed` line, UTC): adoption signals only that process. */
  lstart?: string
  /** Why it was last signalled (`stopping`): timeout, asked, blocked, daemon. */
  stopping?: string
  /** A rollback stopped it (`ended-by-update` with `reason: 'rollback'`). */
  byRollback?: boolean
}

/** A detached run no live daemon follows: what its adoption needs. */
export interface Orphan { jobId: string; start: Line; pid: number; lstart: string | null; stopping: string | null; blocked: PromptBlock | null }

export function createRecall(d: RecallDeps) {
  const readBackMs = Math.max(d.keepMs, d.readBackMs ?? d.keepMs)
  // The runs the audit names, by id (a later start of the same id replaces an earlier one), kept
  // as the file grows: each look reads only what was appended since the last one (one stat when
  // nothing was), so a read loop never re-parses the file on the daemon's event loop.
  const runs = new Map<string, Run>()
  let taken = 0
  let ino = -1
  let carry = ''
  function apply(raw: string): void {
    if (!raw) return
    let line: Line
    try { line = JSON.parse(raw) as Line } catch { return }
    const id = str(line.jobId)
    if (!id || !JOB_ID_RE.test(id)) return
    if (line.event === 'start') { runs.set(id, { start: line, end: null, blocked: null, byUpdate: false }); return }
    const run = runs.get(id)
    if (!run || run.end) return
    if (line.event === 'end') { run.end = line; run.job = undefined }
    else if (line.event === 'ended-by-update') { run.byUpdate = true; if (line.reason === 'rollback') run.byRollback = true }
    else if (line.event === 'spawned') { const pid = num(line.pid); if (pid !== null && pid > 1) run.pid = pid }
    else if (line.event === 'adopted') { const pid = num(line.daemonPid); if (pid !== null) run.owner = pid }
    else if (line.event === 'listed') { const s = str(line.lstart); if (s) run.lstart = s }
    else if (line.event === 'stopping' && typeof line.why === 'string') run.stopping = line.why
    else if (line.event === 'blocked' && (line.reason === 'password_prompt' || line.reason === 'permission_prompt')) {
      run.blocked = { reason: line.reason, service: str(line.service) ?? '' }
    }
  }
  /** Reads what was appended since the last look, off the event loop. */
  async function takeNow(): Promise<void> {
    const st = await statOf(d.auditFile)
    if (!st) { runs.clear(); taken = 0; ino = -1; carry = ''; return }
    // A new or shorter file starts over.
    if (st.ino !== ino || st.size < taken) { runs.clear(); ino = st.ino; taken = 0; carry = '' }
    if (st.size === taken) return
    // Only the last RECALL_TAIL_BYTES are worth reading (first look, or a burst bigger than that).
    let cut = false
    if (st.size - taken > RECALL_TAIL_BYTES) { taken = st.size - RECALL_TAIL_BYTES; carry = ''; cut = true }
    const buf = Buffer.alloc(st.size - taken)
    try {
      const fh = await fsp.open(d.auditFile, 'r')
      try { await fh.read(buf, 0, buf.length, taken) } finally { await fh.close() }
    } catch { return }
    taken = st.size
    const lines = (carry + buf.toString('utf8')).split('\n')
    carry = lines.pop() ?? ''
    if (cut) lines.shift()
    for (const raw of lines) apply(raw)
    // A run past its deadline and the read-back time after it is never answered again, nor, past
    // RECALL_MAX_RUNS, the oldest that ended. Only a run whose end line is there is read back for a
    // day: one with none (its daemon stopped under it) leaves after the hour, as before, so a pid
    // reused overnight never meets an old start line.
    const t = d.now()
    for (const [id, r] of runs) {
      const at = num(r.start.startedAt) ?? time(r.start.at) ?? 0
      if (t - at > (num(r.start.timeoutMs) ?? d.defaultTimeoutMs) + (r.end ? readBackMs : d.keepMs) + 60_000) forgetRun(id, r)
    }
    for (const [id, r] of runs) {
      if (runs.size <= RECALL_MAX_RUNS) break
      if (r.end) forgetRun(id, r)
    }
  }
  function forgetRun(id: string, r: Run): void {
    runs.delete(id)
    if (r.end && r.start.detach === true && d.forgetEnded) {
      const forget = d.forgetEnded
      void jobFromAudit(id, r.start, r.end, r.blocked, r.byUpdate, d, r.byRollback).then((j) => { if (j) forget(j) }, () => {})
    }
  }
  // One look at a time; a caller that comes while one is under way gets the next one, which starts
  // after it came, so it sees every line written before it asked (as the sync read did).
  let looking: Promise<void> | null = null
  let next: Promise<void> | null = null
  function take(): Promise<void> {
    if (!looking) {
      looking = takeNow().catch(() => {}).finally(() => { looking = null })
      return looking
    }
    next ??= looking.then(() => { next = null; return take() })
    return next
  }
  /**
   * Runs `cut`, which takes the audit's oldest lines away (host-exec-limits.ts), with no look under
   * way. What was read stays known: a finished run is answered for a day, more lines than a look at
   * a new file reads.
   */
  async function whileCut(cut: () => Promise<AuditCut | null>): Promise<AuditCut | null> {
    while (looking) await looking
    let done: AuditCut | null = null
    looking = cut().then((c) => {
      done = c
      if (c && ino === c.was && taken >= c.cut) { ino = c.is; taken -= c.cut }
    }, () => {}).finally(() => { looking = null })
    await looking
    return done
  }
  /** A detached run the audit's tail names with no pid and no end: its `spawned` line never got there, so the tail cannot tell whether it was told to go. */
  const noPidNoEnd = (r: Run): boolean => !r.end && !r.byUpdate && r.start.detach === true && r.pid === undefined
  /** The run as a job: one that ended is built once; one with no end line again, as its log grows. */
  async function jobFor(id: string, r: Run): Promise<Job | null> {
    if (r.job !== undefined) return r.job
    // Still running under another daemon here (two at once, or one not yet gone in a swap): not ours to call ended.
    const owner = r.owner ?? num(r.start.daemonPid)
    const ownerHere = owner !== null && owner !== d.selfPid && d.alive(owner)
    // A detached run whose wrapper is still there (followed by the other daemon, or not adopted yet):
    // it runs, never "the daemon stopped first", or its caller would run it again.
    if (!r.end && !r.byUpdate && r.start.detach === true && (ownerHere || (r.pid !== undefined && d.alive(r.pid)))) return runningOf(id, r)
    if (!r.end && ownerHere) return null
    // A detached run whose daemon went between its start and its 'spawned' line: it may have run,
    // and its wrapper's exit file says how it ended. Never "ended by its daemon" then (its caller
    // would run it again).
    if (noPidNoEnd(r)) {
      const ran = await endedByItself(id, r)
      if (ran) return ran
      // Its wrapper said it ended at its gate: nothing ran, and there is no run to read.
      if (await neverTold(r)) return null
    }
    const j = await jobFromAudit(id, r.start, r.end, r.blocked, r.byUpdate, d, r.byRollback)
    // Kept only while the run's lines are the ones it was built from (a later look may have replaced them).
    if (r.end && r.job === undefined && runs.get(id) === r) r.job = j
    return j
  }
  /** A detached run with no pid on record whose exit file is there: ended with that status, at the file's write. */
  async function endedByItself(id: string, r: Run): Promise<Job | null> {
    const exitFile = str(r.start.exitFile)
    const status = exitFile ? await readExitFile(exitFile) : null
    if (status === null) return null
    const j = await jobFromAudit(id, r.start, null, r.blocked, false, d)
    if (!j) return null
    const { daemonEnded: _gone, ...rest } = j
    const endedAt = Math.max(j.startedAt, (await statOf(exitFile!))?.mtimeMs ?? j.endedAt ?? j.startedAt)
    const { code, signal } = exitOf(status, false)
    return { ...rest, endedAt, shellExitedAt: endedAt, exitCode: code, signal }
  }
  /**
   * A detached run with no pid and no end on record whose wrapper said it ended at its gate
   * (detached-run.ts refusedAt): its process manager was gone before the run was on record, and
   * a run is told to go only once it is.
   */
  async function neverTold(r: Run): Promise<boolean> {
    const exitFile = str(r.start.exitFile)
    return noPidNoEnd(r) && exitFile !== null && (await refusedAt(exitFile, null))
  }
  /** A detached run still going that this daemon does not follow (yet): read from its log, no pid to signal. */
  async function runningOf(id: string, r: Run): Promise<Job | null> {
    const j = await jobFromAudit(id, r.start, null, r.blocked, false, d)
    if (!j) return null
    const { daemonEnded: _gone, ...rest } = j
    return { ...rest, endedAt: null, shellExitedAt: null, exitCode: null, signal: null, notFollowed: true }
  }
  const kept = (j: Job | null, ms = d.keepMs): j is Job => j !== null && (j.endedAt === null ? j.notFollowed === true : d.now() - j.endedAt <= ms)
  return {
    whileCut,
    /**
     * The run `jobId` as the audit tells it, while a finished job is kept; else undefined. A read
     * (`readBack`) answers one whose end line is there for readBackMs; the id check of a new run
     * keeps the hour, so a run again under an old id after it starts anew, as before.
     */
    async get(jobId: string, opts: { readBack?: boolean } = {}): Promise<Job | undefined> {
      await take()
      const r = runs.get(jobId)
      const j = r ? await jobFor(jobId, r) : null
      return kept(j, opts.readBack === true && r?.end ? readBackMs : d.keepMs) ? j : undefined
    },
    /**
     * Whether the run `jobId` is its registry entry's to name (host-exec-adopt.ts): the audit's
     * tail does not name it, or names it with no pid and no end. Its `spawned` line never got
     * there, and it was told to go on its entry alone (host-exec-core.ts tellToGo).
     * 2026-12-18: an entry was read only for a run the tail did not name at all, so a run told
     * on its entry, its start line still in the tail, was never adopted and read as ended while
     * it ran.
     */
    async leftToRegistry(jobId: string): Promise<boolean> {
      await take()
      const r = runs.get(jobId)
      return !r || noPidNoEnd(r)
    },
    /**
     * Whether the run the audit's tail names for `jobId` is still the one that started at
     * `startedAt`, with no end line: what an adoption asks right before it follows a run. A look's
     * list of orphans can be older than another look's adoption of one and that run's end (a run
     * that never started ends the moment it is adopted, and is no job from then on). A run the
     * tail does not name is the registry's to tell.
     * 2026-12-18: such a run was adopted a second time from the older list, and read as running
     * right after it had been answered as never started.
     */
    async open(jobId: string, startedAt: unknown): Promise<boolean> {
      await take()
      const r = runs.get(jobId)
      return !r || (!r.end && r.start.startedAt === startedAt)
    },
    /**
     * Why the run `jobId` never started, when the audit's tail says so (an end line that says only
     * that; a wrapper that ended at its gate), else null. With a `taskId`, only of that task's run:
     * another task's is no job to it, as every run is (the core's `own`).
     */
    async notStarted(jobId: string, taskId?: unknown): Promise<string | null> {
      await take()
      const r = runs.get(jobId)
      if (!r) return null
      if (typeof taskId === 'string' && taskId && r.start.taskId !== taskId) return null
      if (r.end) return !('ms' in r.end) && typeof r.end.error === 'string' ? r.end.error : null
      return (await neverTold(r)) ? NEVER_TOLD : null
    },
    /**
     * The run `jobId` never started, and the process manager that decided it could not put its end
     * line in the audit (the core's endNeverStarted: a full disk, a file pool that is not
     * answering). What that line says is held here as if it had been read, so this process manager
     * goes on telling the run as the audit would: why it never started (notStarted), and no job to
     * get, to list or to adopt again. A line that is appended after all changes nothing (a run has
     * one end); the audit read anew (a new file) tells only what is in it.
     */
    neverStarted(jobId: string, why: string): void {
      const r = runs.get(jobId)
      if (!r || r.end) return
      r.end = { jobId, error: why }
      r.job = undefined
    },
    /**
     * Detached runs with no end line that no live daemon follows (its owner is gone, or is this
     * process: a daemon made again in it), but the ones `skip` names. A run a rollback or a forced
     * update stopped is not one: it is ending, or ended.
     */
    async orphans(skip: (jobId: string) => boolean, ownerGone: (jobId: string) => boolean = () => false): Promise<Orphan[]> {
      await take()
      const out: Orphan[] = []
      for (const [id, r] of runs) {
        if (r.end || r.byUpdate || r.start.detach !== true || r.pid === undefined || skip(id)) continue
        const owner = r.owner ?? num(r.start.daemonPid)
        // `ownerGone`: the registry says another program holds that pid now (its start differs).
        if (owner !== null && owner !== d.selfPid && d.alive(owner) && !ownerGone(id)) continue
        out.push({ jobId: id, start: r.start, pid: r.pid, lstart: r.lstart ?? null, stopping: r.stopping ?? null, blocked: r.blocked })
      }
      return out
    },
    async list(skip: (jobId: string) => boolean): Promise<Job[]> {
      await take()
      const out: Job[] = []
      for (const [id, r] of [...runs]) {
        if (skip(id)) continue
        const j = await jobFor(id, r)
        if (kept(j)) out.push(j)
      }
      return out
    },
  }
}
