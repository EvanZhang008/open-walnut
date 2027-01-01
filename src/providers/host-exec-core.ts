/**
 * The host side of `host_exec` (src/core/hosts/host-exec.ts): run one command
 * on THIS host for a task on another host, with the user's login environment,
 * and hand back its exit code and output. The command uses this host's own
 * login, so a task on a Linux box runs `gh` or `xcodebuild` here and no token
 * ever leaves this machine.
 *
 * The server decides WHETHER a command may run (the user's grant for the task
 * and host, the read-only gh rule, the concurrency caps); this file only runs
 * it, bounded: a foreground run is killed with its whole process group at its
 * deadline (10 min at most), a background one at 2 h; the output is kept in a
 * log file in the caller task's directory on this host and only its tail (256
 * KB at most) rides the reply; every run is one start and one end line in
 * `<state dir>/host-exec-audit.jsonl`.
 *
 * Which shell, the line from `command` or `argv`, its cwd, and the output read back as whole lines:
 * host-exec-line.ts (host-exec-v2: the login shell, then bash). The child gets WALNUT_TASK_DIR, the caller task's directory here
 * (src/lib/task-dir.ts), where its logs are kept too. Every reply names the shell, the login
 * shell and the task directory.
 *
 * On a Mac (host-exec-guards.ts, host-exec-watch.ts): a command that reads a place macOS guards is
 * refused unless the caller passes `allowPrompts` (the user agreed), and a run that
 * sits idle at a password or permission dialog is stopped and answers `blocked`.
 *
 * Bundled into the binary daemon and shipped as the host-exec-core.cjs sidecar
 * for the source twin; 'host-exec-v1' is advertised only where it loads, and
 * 'host-exec-v2' where it carries this shell and WALNUT_TASK_DIR (`version`), 'host-exec-wait-v1'
 * where exec.read waits for a pattern, a port or a file (host-exec-wait.ts, `version` 3); the
 * pattern runs in a matcher process the twin starts (`matcher`, host-exec-matcher.ts).
 * It never signals a process itself: the twin hands in `killGroup`. How a run ends, and what its
 * shell left running in its process group is stopped with it when the server asks (exec.run
 * `endGroup`, 'host-exec-group-v1', `version` 4): host-exec-group.ts. A run the caller marks
 * `resumable` (it only waits or reads) never holds a daemon update (`holding`, `version` 6).
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { ensureTaskDir } from './task-dir-core.js'
import { permissionMessage, permissionRisk } from './host-exec-guards.js'
import { cltInstalled, cltMessage, cltStubRun, loginPath, type CltFs } from './host-exec-clt.js'
import { IDLE_WINDOW_MS, createPromptWatcher, macPromptProbe, type PromptBlock, type PromptProbe } from './host-exec-watch.js'
import { bad, closeFd, commandLine, findBash, openRunLog, readLogLines, resolveCwd, shellPlan, shellQuote, tailLines, writeFd, type ExecError } from './host-exec-line.js'
import { waitBefore, waitOnJob, type HeldBefore, type WaitedFor } from './host-exec-wait.js'
import { createMatcher, type MatcherStart } from './host-exec-matcher.js'
import { stuckFileLooks } from './host-exec-probe.js'
import { watchShellEnd, type ShellEnd } from './host-exec-group.js'
import { jobView, untilEndedByDaemon, type Job, type JobView, type RunReply, type RunRequest } from './host-exec-job.js'
import { createRecall } from './host-exec-recall.js'
import { AUDIT_NAME, cutAudit, limitRunLogs, type AuditCut } from './host-exec-limits.js'
import { createAdopter } from './host-exec-adopt.js'
import type { ScriptResult } from './host-script-core.js'
import { createScriptRunner } from './host-exec-script.js'
import { createDetachedScripts } from './host-script-detached.js'
import { NEVER_TOLD, REFUSED_SUFFIX, createGates, detachedChild, exitFileOf, removeExitFile, wrapperArgv, type DetachedChild, type Gate } from './detached-run.js'
import { ROLLBACK_NOTE, makeFifo, processCommandLine as psCommandLine, processStart as psStart, readRegistry, removeStaleTemps, settleAdoption, writtenWithin, type DetachedKind } from './detached-registry.js'
import { guardRefusalText, type GuardVerdict, type HostGuards } from './host-guards-core.js'
import { offLoopStart, type ChildProcessUse, type OffLoopChild, type OffLoopOutcome, type OffLoopSpawnOptions } from './daemon-child-spawn.js'

export type { JobView, RunReply, RunRequest } from './host-exec-job.js'

export { runWaitMatcher, type MatcherStart } from './host-exec-matcher.js'
export { BASH_CANDIDATES, LINE_ENV, commandLine, findBash, lineSpan, shellPlan, shellQuote, type ExecError } from './host-exec-line.js'

export const FOREGROUND_MAX_MS = 10 * 60_000
export const BACKGROUND_MAX_MS = 2 * 60 * 60_000
export const DEFAULT_TIMEOUT_MS = 2 * 60_000
export const OUTPUT_MAX_BYTES = 256 * 1024
const KILL_GRACE_MS = 3_000
/**
 * How long a detached run's start may wait on the spawn pool's thread (daemon-child-spawn.ts offLoop).
 * A start took 35 to 1,359 ms on a loaded host (2026-12-15), and waits behind a few trigger checks
 * at most (daemon-trigger-runs.ts TRIGGER_CHECK_STARTS_WAITING_MAX). Past it a start the thread has
 * not begun is withdrawn and made here (counted against the pool only if its thread made no
 * progress since: spawn-pool.ts startOverdue); one it began or made goes on as usual.
 */
export const OFF_LOOP_START_MS = 10_000
/**
 * How long a run's end waits for its end line to be in the audit before the run reads ended anyway
 * (endJob), counted awake. The append is one small write off the event loop (248 ms on a loaded
 * host, 2026-12-14); past this the file pool is not answering (a mount that hangs holds its
 * threads), and a run that ended must not read running for good. It then ends in memory with a
 * warning, as it did before the end waited for its line.
 */
export const END_LINE_WAIT_MS = 10_000
/**
 * From here on a detached run's deadline stop that reached it late is told in its end
 * (`timeoutLateMs`): the reason of a stop is on disk before its signal (stop), and that write, a
 * few ms as a rule, waits up to END_LINE_WAIT_MS on a file pool that is not answering.
 */
export const TIMEOUT_LATE_TOLD_MS = 1_000
const KEEP_FINISHED_MS = 60 * 60_000
/**
 * A finished job read by its id is answered this long after it ended, from the audit and its log
 * (host-exec-recall.ts readBackMs), though this daemon holds it only KEEP_FINISHED_MS: the one who
 * reads it may be on a machine that slept through the hour (2026-12-15: a test run ended while the
 * Mac slept 80 min; its read at the wake answered unknown_job with its end line and log on disk).
 */
export const READ_BACK_FINISHED_MS = 24 * 60 * 60_000
/** How long a read or stop of a detached run waits for its adoption (ps answers in 5 s at most) before it answers what the audit says. */
const ADOPT_WAIT_MS = 15_000
const MAX_JOBS = 200
/** At most this many reads of one job wait on a wait_for at once. */
export const WAITS_PER_JOB = 4
/**
 * ... and on all of this host's jobs (up to MAX_JOBS kept an hour): each holds up to a few MB of
 * lines and all of them queue in the one matcher (2026-11-05 review: only the per-job cap held).
 */
export const WAITS_PER_HOST = 32
/** A waiting read's name its asker gives it (`readId`), so it can cancel that wait. */
const READ_ID_RE = /^[A-Za-z0-9_-]{4,64}$/
/** A job's id: the caller may choose it (`hx-<uuid>`), so a call whose answer was lost can still read the run. */
export const JOB_ID_RE = /^hx-[A-Za-z0-9_-]{4,64}$/
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** The start's outcome, or 'late' once `ms` passed without one. */
function startWithin(start: Promise<OffLoopOutcome>, ms: number): Promise<OffLoopOutcome | 'late'> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve('late'), ms)
    void start.then((outcome) => { clearTimeout(t); resolve(outcome) })
  })
}

export interface HostExecDeps {
  spawn: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess
  /** @internal OFF_LOOP_START_MS; tests give a shorter one. */
  offLoopStartMs?: number
  /** @internal END_LINE_WAIT_MS; tests give a shorter one. */
  endLineWaitMs?: number
  /** @internal How long a detached start waits to be on record before it is given up (END_LINE_WAIT_MS; a script's RECORD_WAIT_MS, host-script-detached.ts); tests give a shorter one. */
  recordWaitMs?: number
  /** @internal How long a detached script's start waits for ps to name its wrapper's start (host-script-detached.ts PS_WAIT_MS); tests give a shorter one. */
  psWaitMs?: number
  /** Says the bytes a rewrite of the audit put on the disk (the daemon's disk-write ledger). */
  noteWrite?: (file: string, bytes: number) => void
  /** A warning for the daemon's log (default: none). */
  warn?: (message: string, fields?: Record<string, unknown>) => void
  /** Signal a whole process group (the twin's own, signal-checked helper); 0 only asks whether it has a member. */
  killGroup: (pid: number, signal: NodeJS.Signals | 0) => void
  /** The user's login shell (`$SHELL` when it runs), else bash, else sh. */
  shell: string
  /** The bash that runs the line; null for none (sh runs it). Found on this host when not given. */
  bash?: string | null
  home: string
  /** Where task directories live on this host (task-dir-core taskDirRoot), null when unknown. */
  taskDirRoot: string | null
  /** The daemon's own state dir: the audit file, and logs of a run with no task. */
  stateDir: string
  env: NodeJS.ProcessEnv
  now?: () => number
  /** This host's system (process.platform); the macOS guards apply on 'darwin'. */
  platform?: string
  /** Whether a Mac has the Command Line Tools (default: read from its filesystem, host-exec-clt.ts). */
  cltInstalled?: () => boolean | Promise<boolean>
  /** The filesystem the Command Line Tools check reads (tests). */
  cltFs?: CltFs
  /** The PATH a run gets (default: the login shell asked, host-exec-clt.ts loginPath). */
  runPath?: () => string
  /** How a darwin run is checked for a dialog it waits on; null turns the check off (default: macPromptProbe). */
  promptProbe?: PromptProbe | null
  /** How often that check runs (IDLE_WINDOW_MS). */
  promptCheckMs?: number
  /** A dir every run and plugin script finds first on PATH: a service set's own `walnut` shim (own-walnut-first.ts); unset keeps the login shell's PATH as it is. */
  pathFirst?: string
  /** How to start the wait_for matcher process: this daemon run again as one; without it no output wait can run here. */
  matcher?: MatcherStart | (() => MatcherStart)
  /** Whether a pid runs (default: signal 0); asked of the daemon that wrote a run's start line (host-exec-recall.ts). */
  pidAlive?: (pid: number) => boolean
  /**
   * Where this host's daemon lists the work it ran detached, for a rollback's stop
   * (detached-registry.ts); default `<stateDir>/detached`. The twins give the one their other kinds use.
   */
  registryDir?: string
  /** What ps names as a pid's start (default detached-registry.ts processStart): a run is adopted only while its wrapper holds its pid. */
  processStart?: (pid: number) => Promise<string | null>
  /** The command line of the process at a pid (default detached-registry.ts processCommandLine): what tells a run's wrapper from another program when the start times differ. */
  processCommand?: (pid: number) => Promise<string | null>
  /**
   * How its probes start (ps, log, the matcher's ps) and the env the matcher's env is taken from:
   * the daemon runtime's own; default node's and process.env. Runs start through `spawn` with `env`.
   */
  childProcess?: ChildProcessUse<'execFile'>
  /** This machine's own guards, asked before a caller's line runs (host-guards-core.ts). `home`: the Walnut that asks. */
  guards?: (home: unknown) => HostGuards
}

/**
 * Bumped when exec.* changes what a server may rely on: 2 = bash after the login shell,
 * WALNUT_TASK_DIR; 3 = exec.read `until` (host-exec-wait.ts, 'host-exec-wait-v1'); 4 = exec.run
 * `endGroup` (host-exec-group.ts, 'host-exec-group-v1'); 5 = exec.script (host-script-core.ts,
 * 'host-script-v1'); 6 = exec.run `resumable` (`holding`: such a run never holds a daemon update); 7 = exec.run `detach`
 * (detached-run.ts, 'host-exec-detach-v1': the run outlives this daemon and the next one follows it).
 */
export const HOST_EXEC_VERSION = 7

/**
 * A run() call not recorded yet: its id, and how a handover counts it (holding, detachedRunning).
 * `ended`: an update or a rollback ended the runs of its kind while it was still pending, so it
 * never spawns (start refuses it, daemon_going), as a run already recorded is stopped.
 */
interface PendingRun {
  id: string; kind: 'holds' | 'resumable' | 'detached'; settled: Promise<void>; ended?: true
  /**
   * Past its spawn call, its pid still to come (a start off the loop): an end asked for now is one
   * of a running run, done once it is recorded (whenRecorded), never "it never spawns".
   */
  spawning?: true
  whenRecorded?: Array<(j: Job) => void>
  /** It runs detached, whatever its kind (a resumable run that is detached counts as resumable). */
  detach?: true
  /**
   * A rollback asked for its end while its start was awaited: a detached run still at its gate is
   * then never told to go (tellToGo). An update's end is not that: it leaves a detached run to the
   * next process manager, so a start it overtakes goes on.
   */
  rollback?: true
  /** The task it is for, and a stop asked while this machine's guards still read its line: it never spawns (stopJob). */
  taskId?: unknown
  stopped?: true
  /** Ends the wait for the guards, when this run is not to start any more. */
  callOff?: () => void
}
/** The log a run with pipes has this daemon write: its descriptor, and the writes still under way. */
interface RunLogWrites { fd: number; written: () => Promise<void> }
/** Output of a run with pipes queued for its log past this pauses its pipes until the queue drains. */
const LOG_QUEUE_MAX_BYTES = 1024 * 1024
/** Who Walnut's own programs run as: a server from before `walnutOwn` says only that (no task id looks like these). */
const WALNUT_OWN_TASKS: ReadonlySet<string> = new Set(['leader-switch', 'standby-copy', 'walnut-daemon-update', 'walnut-login-session'])
const STOPPED_MESSAGE = 'it was stopped before it started, so nothing ran'
const GOING_MESSAGE = 'the Walnut process manager on this host is ending (an update, a rollback or a restart), so nothing ran; run it again once it is back'

/** Resolves once every promise settled, or after `ms`, whichever comes first. */
function settledWithin(all: Promise<unknown>[], ms: number): Promise<void> {
  if (!all.length) return Promise.resolve()
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    t.unref?.()
    void Promise.allSettled(all).then(() => { clearTimeout(t); resolve() })
  })
}

export function createHostExec(deps: HostExecDeps) {
  const now = deps.now ?? Date.now
  const jobs = new Map<string, Job>()
  // Reads waiting on a wait_for now, over every job (WAITS_PER_HOST).
  let hostWaits = 0
  // Each waiting read its asker named (`readId`), by task: a `cancel` of it ends its wait (read).
  const waitingReads = new Map<string, AbortController>()
  // Ids of runs past their id check and not in `jobs` yet (the look a wait_for takes before the run
  // sits between), each settled once its run is recorded or refused: a second run with the same id
  // at once is refused, never started beside it, and a read or stop of that id waits for it.
  const starting = new Map<string, Promise<void>>()
  // Every run() call from its start until its job is recorded or it is refused, and how a handover counts it.
  const pendingRuns = new Set<PendingRun>()
  let seq = 0
  let bash: string | null | undefined = deps.bash
  const bashPath = (): string | null => {
    if (bash === undefined) bash = findBash(deps.env.PATH)
    return bash
  }
  const mac = (deps.platform ?? process.platform) === 'darwin'
  const registryDir = deps.registryDir ?? path.join(deps.stateDir, 'detached')
  const processStart = deps.processStart ?? ((pid: number) => psStart(pid, deps.childProcess))
  const processCommand = deps.processCommand ?? ((pid: number) => psCommandLine(pid, deps.childProcess))
  const pidAlive = deps.pidAlive ?? ((pid: number) => { if (pid <= 1) return false; try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' } })
  // The pipes detached runs are told to go on (detached-run.ts GATE), made in the registry's folder;
  // what a killed process manager left there under a temp name (a write's, a pipe's) goes now.
  const gates = createGates(registryDir, (file) => makeFifo(file, deps.childProcess))
  void removeStaleTemps(registryDir, pidAlive, KEEP_FINISHED_MS, now()).catch(() => {})
  // Plugin scripts (exec.script): no job, no log (host-exec-script.ts); a detached one keeps its files (host-script-detached.ts).
  const detachedScripts = createDetachedScripts({ spawn: deps.spawn, killGroup: deps.killGroup, root: path.join(deps.stateDir, 'host-script'), registryDir, processStart, processCommand, pidAlive, now, ...(deps.recordWaitMs !== undefined ? { recordWaitMs: deps.recordWaitMs } : {}), ...(deps.psWaitMs !== undefined ? { psWaitMs: deps.psWaitMs } : {}) })
  void detachedScripts.adoptAll().then(() => detachedScripts.prune()).catch(() => {})
  const scripts = createScriptRunner({ spawn: deps.spawn, killGroup: deps.killGroup, shell: deps.shell, bash: bashPath, home: deps.home, env: deps.env, mac, detached: detachedScripts, ...(deps.pathFirst ? { pathFirst: deps.pathFirst } : {}) })
  // One watcher for every job here: one `ps` and at most one log read per look, whatever the number of jobs.
  const probe = deps.promptProbe === undefined ? (mac ? macPromptProbe(now, deps.childProcess?.execFile) : null) : deps.promptProbe
  const watcher = probe ? createPromptWatcher(probe, { everyMs: deps.promptCheckMs ?? IDLE_WINDOW_MS, now }) : null
  // A Mac's login shell PATH, asked only when the Command Line Tools are missing (host-exec-clt.ts).
  let askedPath: (() => string) | null = null
  // One matcher process for every wait_for here, started on the first output wait (host-exec-matcher.ts).
  const matcher = deps.matcher ? createMatcher(deps.matcher, deps.spawn, { childProcess: deps.childProcess }) : null
  const pathOfRun = (): string => (deps.runPath ?? (askedPath ??= loginPath({
    spawn: deps.spawn, killGroup: deps.killGroup, env: deps.env, home: deps.home, now,
    plan: (line) => { const login = deps.shell || '/bin/sh'; const p = shellPlan(login, bashPath(), line); return { cmd: login, args: p.args, env: p.env } },
  })))()

  const auditFile = path.join(deps.stateDir, AUDIT_NAME)
  // The audit's lines are appended one after another, in the order they were asked for, off the
  // event loop (2026-12-14: appendFileSync here held the server's loop 248 ms in a run's start).
  // Each resolves once its line is written: with null, or with the error when it could not be
  // (never rejects: the audit never fails a run). A run's start line is awaited before its spawn,
  // and its end line before the run reads ended (endJob).
  let audited: Promise<unknown> = Promise.resolve()
  function audit(line: Record<string, unknown>): Promise<Error | null> {
    const text = JSON.stringify({ at: new Date(now()).toISOString(), ...line }) + '\n'
    const written = audited.then(async (): Promise<Error | null> => {
      try {
        await fsp.mkdir(deps.stateDir, { recursive: true, mode: 0o700 })
        await fsp.appendFile(auditFile, text, { mode: 0o600 })
        return null
      } catch (err) { return err instanceof Error ? err : new Error(String(err)) }
    })
    audited = written
    return written
  }
  // The jobs an earlier daemon here ran, read back from the audit (host-exec-recall.ts): a daemon
  // update never turns a finished run into "no job".
  const recall = createRecall({
    auditFile, stateDir: deps.stateDir, taskDirRoot: deps.taskDirRoot, keepMs: KEEP_FINISHED_MS, readBackMs: READ_BACK_FINISHED_MS, defaultTimeoutMs: BACKGROUND_MAX_MS, now,
    selfPid: process.pid,
    alive: pidAlive,
    // An exit file a daemon that restarted within the hour after the end never removed (prune does it otherwise).
    forgetEnded: (j) => { if (j.detached && !jobs.has(j.id)) void removeExitFile(j.detached.exitFile) },
  })
  /** A job this daemon runs or ran, else one an earlier daemon here ran (a detached one it still runs is followed from here: adopt). */
  const jobOf = async (id: string): Promise<Job | undefined> => { await adopter.adoptOrphans(); return jobs.get(id) ?? (await recall.get(id, { readBack: true })) }
  // Detached runs an earlier daemon here started, adopted from the registry (host-exec-adopt.ts).
  const adopter = createAdopter({
    recall, jobs, starting, audit, follow, stop, processStart, processCommand, pidAlive, now, logSize,
    registryDir, auditFile, stateDir: deps.stateDir, taskDirRoot: deps.taskDirRoot,
    defaultTimeoutMs: BACKGROUND_MAX_MS, outputMaxBytes: OUTPUT_MAX_BYTES, adoptWaitMs: ADOPT_WAIT_MS, selfPid: process.pid,
  })

  /**
   * The hourly bound on this state dir's run logs and audit (host-exec-limits.ts), and on those of
   * `alsoIn`: a state dir an earlier process manager of this host kept. Never throws.
   */
  async function limitLogs(alsoIn: readonly string[] = []): Promise<{ files: number; bytes: number; auditBytes: number }> {
    const out = { files: 0, bytes: 0, auditBytes: 0 }
    try {
      await adopter.adoptOrphans()
      const running = new Set((await readRegistry(registryDir, 'host-exec')).map((e) => e.id))
      for (const j of jobs.values()) if (j.endedAt === null) running.add(j.id)
      for (const dir of new Set([deps.stateDir, ...alsoIn])) {
        const r = await limitRunLogs(dir, { running, minAgeMs: READ_BACK_FINISHED_MS + BACKGROUND_MAX_MS, now: now() })
        out.files += r.files
        out.bytes += r.bytes
        const cutting = (): Promise<AuditCut | null> => cutAudit(path.join(dir, AUDIT_NAME), { now: now(), noteWrite: deps.noteWrite }).catch(() => null)
        // This one's own lines wait for the cut, so none lands in the file that is replaced.
        const cut = dir === deps.stateDir ? audited.then(() => recall.whileCut(cutting)) : cutting()
        if (dir === deps.stateDir) audited = cut
        out.auditBytes += (await cut)?.cut ?? 0
      }
    } catch (err) {
      try { deps.warn?.('the bound on host_exec logs failed', { error: err instanceof Error ? err.message : String(err) }) } catch { /* the logger's own */ }
    }
    return out
  }

  function prune(): void {
    const t = now()
    const drop = (id: string, j: Job) => { jobs.delete(id); if (j.detached) void removeExitFile(j.detached.exitFile) }
    for (const [id, j] of jobs) if (j.endedAt !== null && t - j.endedAt > KEEP_FINISHED_MS) drop(id, j)
    if (jobs.size <= MAX_JOBS) return
    for (const [id, j] of jobs) {
      if (jobs.size <= MAX_JOBS) break
      if (j.endedAt !== null) drop(id, j)
    }
  }

  /** The caller task's directory here, made (with its marker) on first use; null without a root or a usable id. */
  async function taskDirOf(taskId: unknown, home: unknown): Promise<string | null> {
    if (!deps.taskDirRoot || typeof taskId !== 'string' || !TASK_ID_RE.test(taskId)) return null
    return ensureTaskDir(deps.taskDirRoot, taskId, home, new Date(now()))
  }

  /**
   * The job as an answer tells it. A detached run writes its own log, so nothing here counts its
   * bytes as they come (job.bytes is only set at its end): while it runs, its log's size is read
   * here, so `outputBytes` is never behind what a read of the same answer showed. 2026-12-15: a
   * detached run answered outputBytes 0 while it ran, and a read at its log's end told the reader
   * to go on from offset 0, which printed the whole output again. Every answer goes through here
   * (ratchet: tests/providers/host-exec-live-bytes.test.ts).
   */
  async function view(j: Job): Promise<JobView> {
    if (j.detached && !over(j)) j.bytes = Math.max(j.bytes, await logSize(j.logFile))
    return jobView(j, now())
  }
  /**
   * How the run ended is decided: it ended, or its end line is on its way to the audit (endJob).
   * From here a stop, an update's or a rollback's end and a dialog watch leave it as it is, so what
   * its end line says is what it reads once it ended.
   */
  const over = (j: Job): boolean => j.endedAt !== null || j.ending === true
  /** The group's `ps` at a run's end (host-exec-group.ts) reads only its output: started off the loop where the runtime can. */
  const psOffLoop = (cmd: string, args: string[], opts: SpawnOptions): ChildProcess => {
    const options: OffLoopSpawnOptions = { ...opts, offLoop: true }
    return deps.spawn(cmd, args, options)
  }

  /**
   * Stops a run. `daemon`: this process manager is going (endForUpdate, endForRollback); `atOnce`
   * sends SIGKILL at once (a run that only waits). A run with pipes is signalled in this turn.
   *
   * A detached run outlives this process manager, and the one that follows it next reads why it
   * was signalled from its `stopping` line (host-exec-recall.ts), or from its registry entry once
   * the audit's tail no longer names the run. So both are written first; only then is the run
   * signalled, and only then does any answer tell the stop (`killed`, `timedOut`: a run's view has
   * them while it still runs).
   *
   * 2026-12-17: the line was asked for and not waited for. A host_exec_stop was answered
   * `killed: true`, and a process manager killed before the line was appended left a run the next
   * one read as ended by a signal nobody asked for (`killed: false`): two answers for one stop.
   *
   * As with the end line (endJob), neither write is the run's fate: one failed, or did not come
   * back within END_LINE_WAIT_MS awake, and the run is stopped all the same, with a warning that
   * names which. `daemon` does not wait: no answer tells that stop while the run runs, and a
   * process manager that is going has no time to wait in (untilEnded), so the run is signalled in
   * this turn.
   * A run that ended by itself while they were written is not signalled; the stop then waits for it
   * to read ended (its end line is the next in the audit). So does a stop of a run whose end is
   * decided already (`ending`): it comes back with that end, never with a run still running that
   * the stop did not reach.
   * A deadline's signal goes that write later than the deadline: `timeoutLateMs` says by how much
   * once it is TIMEOUT_LATE_TOLD_MS or more. (Writing the reason ahead of the deadline instead would
   * leave, on a kill in between, a record of a deadline stop of a run that had not reached it,
   * which the next process manager would carry out.)
   * Resolves once the run is signalled, or was found over. Guard: tests/providers/host-exec-end-line.test.ts.
   */
  async function stop(j: Job, why: 'timeout' | 'asked' | 'blocked' | 'daemon', atOnce = false): Promise<void> {
    if (j.ending && j.endedAt === null) { await new Promise<void>((resolve) => { j.waiters.push(resolve) }); return }
    if (over(j) || j.pid === null) return
    // Its shell already exited by itself: the run ended, so this only stops what it left, at once.
    if (j.shellExitedAt !== null) { j.stopLeft?.(); return }
    // Read in this turn by a drain that waits for the runs it stops (untilEndedByDaemon).
    if (why === 'daemon') j.endedByDaemon = true
    const askedAt = now()
    if (j.detached) {
      const line = audit({ event: 'stopping', jobId: j.id, why })
      const entry = adopter.stopping(j.id, why).then((listed): Error | null => (listed ? null : new Error("the run's entry could not be written")))
      if (why !== 'daemon') {
        const records = await Promise.all([endLineWritten(line), endLineWritten(entry)])
        for (const [i, failed] of records.entries()) {
          if (!failed) continue
          try { deps.warn?.("a detached run is stopped before why is on disk: a process manager that follows it next would read its end as a signal nobody asked for", { jobId: j.id, stop: why, record: i === 0 ? 'audit' : 'registry', why: failed === 'late' ? `not written within ${deps.endLineWaitMs ?? END_LINE_WAIT_MS} ms` : failed.message }) } catch { /* the logger's own */ }
        }
        // It ended by itself meanwhile: nothing is signalled, and its end line says how. The stop
        // comes back once the run reads ended, so a host_exec_stop is answered with the run's end,
        // never "not stopped" of a run whose record already says a stop began.
        if (over(j) || j.shellExitedAt !== null) {
          if (!over(j)) j.stopLeft?.()
          if (j.endedAt === null) await new Promise<void>((resolve) => { j.waiters.push(resolve) })
          return
        }
        if (j.pid === null) return
      }
    }
    if (why === 'timeout') {
      j.timedOut = true
      // What the write of why took past the deadline, and nothing else: a deadline that had passed
      // before this stop was asked (a run adopted after a downtime) was not held up by that write.
      const late = now() - Math.max(askedAt, j.startedAt + j.timeoutMs)
      if (j.detached && late >= TIMEOUT_LATE_TOLD_MS) j.timeoutLateMs = late
    } else if (why === 'asked') j.killed = true
    j.signalled = true
    const pid = j.pid
    // The fallback below dies with a daemon that exits first: one that must end now gets SIGKILL.
    if (atOnce) { try { deps.killGroup(pid, 'SIGKILL') } catch { /* gone */ } return }
    try { deps.killGroup(pid, 'SIGTERM') } catch { /* already gone */ }
    const hard = setTimeout(() => { if (!over(j)) { try { deps.killGroup(pid, 'SIGKILL') } catch { /* gone */ } } }, KILL_GRACE_MS)
    hard.unref?.()
  }

  /** Start a run; resolves when it ends (foreground) or at once (background). */
  async function run(req: RunRequest): Promise<RunReply | ExecError> {
    prune()
    const line = commandLine(req)
    if (typeof line !== 'string') return line
    const id = typeof req.jobId === 'string' && JOB_ID_RE.test(req.jobId) ? req.jobId : `hx-${now().toString(36)}-${(++seq).toString(36)}`
    // Known from the call, as when every step up to the spawn was synchronous: a read or stop of
    // this id waits for it (started), a daemon update waits for it (holding), the host's count has
    // it (running), and a list never shows it as an earlier daemon's run. Until it is recorded or
    // refused; its checks below (the cwd, the task directory, the Mac's guards) are off the loop.
    let done = () => {}
    const pending: PendingRun = {
      id, kind: req.resumable === true ? 'resumable' : req.detach === true && req.endGroup === true ? 'detached' : 'holds',
      settled: new Promise<void>((resolve) => { done = resolve }),
      ...(req.detach === true && req.endGroup === true ? { detach: true as const } : {}),
      taskId: req.taskId,
    }
    pendingRuns.add(pending)
    const over = () => { if (pendingRuns.delete(pending)) done() }
    try {
      return await checkedRun(req, line, id, pending, over)
    } finally {
      over()
    }
  }

  async function checkedRun(req: RunRequest, line: string, id: string, pending: PendingRun, over: () => void): Promise<RunReply | ExecError> {
    const cwd = await resolveCwd(req.cwd, deps.home)
    if (typeof cwd !== 'string') return cwd
    const allowPrompts = req.allowPrompts === true
    const taskDir = await taskDirOf(req.taskId, req.home)
    // A place macOS guards shows a dialog on this Mac's screen, and the command waits on it.
    if (mac && !allowPrompts) {
      const risk = permissionRisk(line, cwd, deps.home, taskDir ? { WALNUT_TASK_DIR: taskDir } : {})
      if (risk) return bad(permissionMessage(risk, 'this Mac'), 'may_prompt')
      // A Mac without the Command Line Tools turns /usr/bin/git, cc, xcodebuild... into an install dialog.
      const stub = (await (deps.cltInstalled ?? cltInstalled)()) ? null : await cltStubRun(line, pathOfRun(), deps.cltFs, cwd)
      if (stub) return bad(cltMessage(stub, 'this Mac'), 'may_prompt')
    }
    const background = req.background === true
    const cap = background ? BACKGROUND_MAX_MS : FOREGROUND_MAX_MS
    const asked = typeof req.timeoutMs === 'number' && Number.isFinite(req.timeoutMs) && req.timeoutMs > 0 ? req.timeoutMs : (background ? cap : DEFAULT_TIMEOUT_MS)
    const timeoutMs = Math.min(asked, cap)
    const tailMax = typeof req.maxOutputBytes === 'number' && req.maxOutputBytes > 0 ? Math.min(req.maxOutputBytes, OUTPUT_MAX_BYTES) : OUTPUT_MAX_BYTES
    if (jobs.has(id) || starting.has(id)) return bad(`job ${id} already exists`, 'job_exists')
    // Held from here until the job is in `jobs` (or nothing ran): the id check and the record are
    // one step to any other run, whatever this one awaits in between (the audit's read below too).
    let settle = () => {}
    const held = new Promise<void>((resolve) => { settle = resolve })
    starting.set(id, held)
    // Recorded: in `jobs` from here, so no longer pending.
    const recorded = () => { if (starting.get(id) === held) starting.delete(id); over(); settle() }
    try {
      // One an earlier daemon here ran counts too: a call resent after an update never runs it twice.
      if (await recall.get(id)) return bad(`job ${id} already exists`, 'job_exists')
      return await start(req, { line, cwd, allowPrompts, taskDir, background, timeoutMs, tailMax, id, recorded, pending })
    } finally {
      recorded()
    }
  }

  /** A run of this id still starting (or still being checked): settled once it is recorded (or nothing ran). */
  async function started(jobId: unknown): Promise<void> {
    if (typeof jobId !== 'string') return
    for (const p of [...pendingRuns]) if (p.id === jobId) await p.settled
    const s = starting.get(jobId)
    if (s) await s
  }

  /** The rest of run(), its id held: the checks that await, the spawn, and the job's record (`recorded`). */
  async function start(req: RunRequest, o: { line: string; cwd: string; allowPrompts: boolean; taskDir: string | null; background: boolean; timeoutMs: number; tailMax: number; id: string; recorded: () => void; pending: PendingRun }): Promise<RunReply | ExecError> {
    const { cwd, allowPrompts, taskDir, background, timeoutMs, tailMax, id } = o
    let line = o.line
    // Unset, `$WALNUT_TASK_DIR/x` would be `/x`: refuse rather than run it there.
    if (!taskDir && /\bWALNUT_TASK_DIR\b/.test(line)) return bad('this host has no task directory for this task, so WALNUT_TASK_DIR is unset here; nothing ran', 'task_dir_unset')
    // This machine's own guards, whoever sent the line. A refusal is on record as a run that never
    // started, so a caller whose answer was lost reads why (recall.notStarted).
    const calledOff = new AbortController()
    o.pending.callOff = () => calledOff.abort()
    if (o.pending.stopped || o.pending.ended) calledOff.abort() // stopped before this line: the guards are not waited for
    const guarded = await askGuards(req, line, cwd, taskDir, calledOff.signal)
    const refusal = guarded?.refusal
    const wrapped = req.asked?.wrapped === true || req.asked?.command !== undefined
    const error = o.pending.stopped ? STOPPED_MESSAGE : o.pending.ended ? GOING_MESSAGE : refusal ? guardRefusalText(refusal)
      : guarded?.command !== undefined && wrapped ? guardRefusalText({ kind: 'changes', reason: 'It puts another command in its place.' }) : null
    if (error !== null) {
      const who = { task: typeof req.caller?.task === 'string' ? req.caller.task.slice(0, 128) : null, host: typeof req.caller?.host === 'string' ? req.caller.host.slice(0, 200) : null }
      await audit({ event: 'start', jobId: id, ...who, taskId: typeof req.taskId === 'string' ? req.taskId : null, startedAt: now(), daemonPid: process.pid, cwd, command: line.slice(0, 2000), background, timeoutMs, ...(guarded ? { guards: guarded.guards, guardMs: guarded.ms } : {}) })
      await endLineWritten(audit({ event: 'end', jobId: id, ...who, error: error }))
      if (o.pending.stopped) return bad(error, 'stopped_first')
      if (o.pending.ended) return bad(error, 'daemon_going')
      return bad(error, refusal?.kind === 'no_answer' ? 'host_guard_silent' : 'host_guard')
    }
    if (guarded?.command !== undefined) line = guarded.command
    // A port or file the run will be waited on: is it there before the run could have made it?
    let before: HeldBefore = { ports: [], files: [] }
    if (req.until !== undefined) {
      const b = await waitBefore(req.until, { cwd, home: deps.home, taskDir })
      if (!b.ok) return bad(`${b.error}; nothing ran`, b.code)
      before = b.before
    }
    const dir = taskDir ? path.join(taskDir, 'host-exec') : path.join(deps.stateDir, 'host-exec')
    // Detached (detached-run.ts): the run's output goes straight to its log, which outlives this daemon.
    const detach = req.detach === true && req.endGroup === true
    let fd: number
    let logFile: string
    try {
      // The log is there, open, before the spawn: the child writes to it from its first line.
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
      ;({ fd, logFile } = await openRunLog(dir, id))
    } catch (err) {
      return bad(`could not open a log in ${dir}: ${(err as Error).message}`, 'spawn_failed')
    }
    // A detached run's wrapper waits at its gate until the run is on record (tellToGo): the pipe it
    // is told on is there before the spawn too.
    let gate: Gate | null = null
    if (detach) {
      try { gate = await gates.take() } catch (err) {
        void closeFd(fd)
        return bad(`could not make the pipe a detached run is started on: ${(err as Error).message}; nothing ran`, 'spawn_failed')
      }
    }
    // This process's own copies of what the child is started on, closed once: the log (a detached
    // run's wrapper holds it from its start; a run that never starts has none) and the gate's reading end.
    let logClosed = false
    const closeLog = () => { if (!logClosed) { logClosed = true; void closeFd(fd) } gate?.handedOver() }
    /** Nothing will run: the log goes, and the gate is let go of without the word. */
    const notStarting = () => { closeLog(); gate?.refuse() }

    const login = deps.shell || '/bin/sh'
    const plan = shellPlan(login, bashPath(), line, deps.pathFirst)
    const job: Job = {
      id, pid: null, startedAt: now(), endedAt: null, shellExitedAt: null, exitCode: null, signal: null, timedOut: false, killed: false,
      cwd, logFile, taskId: typeof req.taskId === 'string' ? req.taskId : null, bytes: 0, tail: [], tailBytes: 0, tailMax, waiters: [], timer: null,
      shell: plan.shell, loginShell: plan.loginShell, taskDir, command: line.slice(0, 200), blocked: null, leftBehind: false, outputCut: false,
      before, unwatch: null, stopLeft: null, timeoutMs, waits: 0, ...(req.resumable === true ? { resumable: true as const } : {}),
      ...(detach ? { detached: { exitFile: exitFileOf(logFile) } } : {}),
    }
    const caller = req.caller ?? {}
    const who = { task: typeof caller.task === 'string' ? caller.task.slice(0, 128) : null, host: typeof caller.host === 'string' ? caller.host.slice(0, 200) : null }
    // What a later daemon needs to answer for this run (host-exec-recall.ts): whose it is and where its log is.
    const startLine = {
      at: new Date(now()).toISOString(), event: 'start', jobId: id, ...who, taskId: job.taskId, startedAt: job.startedAt, daemonPid: process.pid, cwd, command: line.slice(0, 2000), background, timeoutMs,
      shell: plan.shell, loginShell: plan.loginShell, taskDir, logFile, ...(job.resumable ? { resumable: true } : {}),
      ...(guarded ? guarded.off ? { guards: 'off' } : { guards: guarded.guards, guardMs: guarded.ms } : { guards: 'own' }),
      ...(job.detached ? { detach: true, exitFile: job.detached.exitFile, ...(allowPrompts ? { allowPrompts: true } : {}) } : {}),
    }
    // Ended while it was pending (endForUpdate, endForRollback): it never spawns. Asked after the
    // last await before the spawn (the start line's) as well, so no end comes between.
    if (o.pending.ended) { notStarting(); return bad(GOING_MESSAGE, 'daemon_going') }
    // Written before the run starts: a later daemon finds the run by it.
    await audit(startLine)
    /** Its start line is written and this process manager is going: its end says nothing ran, as a failed spawn's does. */
    const going = async (): Promise<ExecError> => {
      notStarting()
      const why = o.pending.stopped ? STOPPED_MESSAGE : GOING_MESSAGE
      await endLineWritten(audit({ event: 'end', jobId: id, ...who, error: why }))
      return bad(why, o.pending.stopped ? 'stopped_first' : 'daemon_going')
    }
    if (o.pending.ended || o.pending.stopped) return going()

    /**
     * Nothing ran: its end is written before the answer, so a call sent again with this id reads
     * that, and may run it. The answer waits for that line as a run's end does (endLineWritten):
     * a start given up because the audit is not answering must still be answered.
     */
    const startFailed = async (err: Error): Promise<ExecError> => {
      notStarting()
      await endLineWritten(audit({ event: 'end', jobId: id, ...who, error: err.message }))
      return bad(`could not start the shell: ${err.message}`, 'spawn_failed')
    }
    let child: ChildProcess
    /** A detached run's wrapper, as node's spawn takes it here when the pool's thread is stalled. */
    let wrapper: { cmd: string; args: string[]; options: SpawnOptions } | null = null
    // From the call on, an end of this run is a running run's (whenRecorded), its start off the loop awaited.
    o.pending.spawning = true
    try {
      // The env never carries the daemon's own WALNUT_* (the twins strip them); these two are the run's.
      const env = { ...deps.env, ...plan.env, WALNUT_HOST_EXEC_JOB: id, ...(taskDir ? { WALNUT_TASK_DIR: taskDir } : {}) }
      // A detached run starts off the event loop where the runtime can (daemon-child-spawn.ts offLoop:
      // it outlives the runtime either way); the log's descriptor stays open until its start is over
      // (closeLog below). A run with pipes stays on node's spawn: it may run 2 hours, and a stop of
      // the runtime leaves it running (daemon-standalone.ts stopDaemon), which a pool's streamed child
      // would not survive.
      if (job.detached && gate) {
        // Its stdin is the gate's pipe: a descriptor, like its log, so the start can go off the loop.
        const w = wrapperArgv(login, plan.args, job.detached.exitFile)
        wrapper = { cmd: w.cmd, args: w.args, options: { cwd, detached: true, stdio: [gate.stdin, fd, fd], env } }
        const options: OffLoopSpawnOptions = { cwd, detached: true, stdio: [gate.stdin, fd, fd], env, offLoop: true }
        child = deps.spawn(w.cmd, w.args, options)
      } else {
        child = deps.spawn(login, plan.args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env })
      }
    } catch (err) {
      return startFailed(err as Error)
    }
    // Off the loop its pid comes with 'spawn', or its start fails: it is recorded with what it got
    // (still held as starting meanwhile), as when node's spawn returned with it.
    const offLoop = offLoopStart(child)
    const calledAt = Date.now()
    let outcome: OffLoopOutcome | 'late' | null = offLoop ? await startWithin(offLoop, deps.offLoopStartMs ?? OFF_LOOP_START_MS) : null
    /** Started here after all, on node's spawn (the pool's thread never began it). */
    let startedHere = false
    if (outcome === 'late') {
      const late = child as OffLoopChild
      const state = wrapper && late.withdrawStart ? late.withdrawStart() : 'starting'
      if (state === 'withdrawn' && wrapper) {
        // The pool's thread had not begun it, and now never will: it starts here, on node's spawn, as
        // before the pool (one start: the withdrawal is what the thread checks right before its own).
        late.startOverdue?.()
        try { child = deps.spawn(wrapper.cmd, wrapper.args, wrapper.options) } catch (err) { return startFailed(err as Error) }
        startedHere = true
        outcome = null
      } else {
        // The thread started it (answered), or is making it now: its outcome is the run's, as ever.
        outcome = await offLoop!
        if (state === 'starting') {
          try { deps.warn?.("a detached run's start on the spawn pool's thread came late (the thread was making it at the deadline)", { jobId: id, waitedMs: Date.now() - calledAt, pid: 'pid' in outcome ? outcome.pid : null }) } catch { /* the logger's own */ }
        }
      }
    }
    const startError = outcome && 'error' in outcome ? outcome.error : null
    job.pid = typeof child.pid === 'number' ? child.pid : null

    let finished: Promise<void>
    if (job.detached && gate) {
      // The wrapper holds the log and its end of the gate once it started (Bun hands the fds over
      // then); this daemon only reads the log.
      child.once('spawn', closeLog)
      child.once('error', closeLog)
      // Off the loop both were told while it was awaited.
      if (offLoop && !startedHere) closeLog()
      if (job.pid !== null && !startError) {
        // Both asked for in the spawn's own turn, then awaited: a later daemon adopts the run by
        // either. Its wrapper waits at its gate meanwhile, the run still held as starting (a read
        // or a stop of it waits): it is told to go only once one of them names its pid on disk,
        // so no command runs that the next process manager could not find again.
        const spawned = audit({ event: 'spawned', jobId: id, pid: job.pid, daemonPid: process.pid })
        const listed = adopter.track(job, startLine)
        const refused = await tellToGo(job, child, gate, spawned, listed, o.pending)
        if (refused) {
          // Nothing ran: nothing of it is listed, and its end says so before the answer does.
          adopter.ended(id)
          return refused.going ? going() : startFailed(new Error(refused.why))
        }
      } else gate.refuse()
      jobs.set(id, job)
      o.recorded()
      // An end asked for while its start was awaited, in the same turn as it was recorded: a
      // drain that waits for the runs it stops sees this one stopped too.
      if (job.pid !== null) endsWhenRecorded(job, o.pending)
      finished = follow(job, detachedChild({ exitFile: job.detached.exitFile, wrapper: child, signalled: () => job.signalled === true }), who, true, line, null, allowPrompts)
    } else {
      // The output goes to the log in the order it came, off the event loop; the run's end waits for it.
      // Past LOG_QUEUE_MAX_BYTES queued the pipes pause (the child waits on a full pipe, as it did
      // when each chunk was written in its own turn) until the queue is written.
      let written: Promise<void> = Promise.resolve()
      let queued = 0
      let paused = false
      const pipes = [child.stdout, child.stderr]
      const onData = (chunk: Buffer) => {
        job.bytes += chunk.length
        queued += chunk.length
        if (!paused && queued > LOG_QUEUE_MAX_BYTES) { paused = true; for (const p of pipes) p?.pause() }
        written = written.then(() => writeFd(fd, chunk)).catch(() => { /* a full disk loses the log, not the run */ }).then(() => {
          queued -= chunk.length
          if (paused && queued <= LOG_QUEUE_MAX_BYTES / 2) { paused = false; for (const p of pipes) p?.resume() }
        })
        job.tail.push(chunk)
        job.tailBytes += chunk.length
        // Keep a little over the cap so the cut can fall on a whole character.
        while (job.tail.length > 1 && job.tailBytes - job.tail[0].length >= job.tailMax) job.tailBytes -= job.tail.shift()!.length
      }
      child.stdout?.on('data', onData)
      child.stderr?.on('data', onData)
      jobs.set(id, job)
      o.recorded()
      finished = follow(job, child, who, req.endGroup === true, line, { fd, written: () => written }, allowPrompts)
      // Its start made no await: an end could only have come from inside the spawn call itself.
      if (job.pid !== null) endsWhenRecorded(job, o.pending)
    }

    // A start that failed off the loop told its 'error' while it was awaited: told again, now that
    // the run's end follows it, as node's comes after spawn returned.
    if (startError) child.emit('error', startError)
    if (!background) await finished
    const tail = await replyTail(job)
    return { ...(await view(job)), ...tail, ...(guarded ? { guards: guarded.off ? 'off' as const : guarded.guards } : {}) }
  }

  /** What this machine's guards say of a caller's line (host-guards-core.ts); null for Walnut's own program. */
  async function askGuards(req: RunRequest, line: string, cwd: string, taskDir: string | null, signal: AbortSignal): Promise<GuardVerdict | null> {
    if (!deps.guards || req.walnutOwn === true || WALNUT_OWN_TASKS.has(String(req.caller?.task))) return null
    const asked = req.asked && typeof req.asked === 'object' ? req.asked : {}
    const argv = Array.isArray(asked.argv) ? asked.argv.map(String) : Array.isArray(req.argv) && typeof req.command !== 'string' ? req.argv.map(String) : undefined
    const plain = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : shellQuote(w))
    return deps.guards(req.home).judge({
      kind: 'line', cwd, taskDir, command: argv ? argv.map(plain).join(' ') : typeof asked.command === 'string' ? asked.command : line,
      ...(argv ? { argv } : {}), ...(typeof asked.host === 'string' ? { host: asked.host } : {}), taskId: typeof req.taskId === 'string' ? req.taskId : null,
    }, { signal, ...(typeof asked.guardsMs === 'number' && asked.guardsMs > 0 ? { answerMs: asked.guardsMs } : {}) })
  }

  /**
   * Tells a detached run's wrapper to go (detached-run.ts GATE), once the run is on record and at
   * no other time: its `spawned` line is in the audit or its entry is in the registry, either of
   * which names its pid to the process manager that follows it next (host-exec-adopt.ts). Null
   * once the word is said (the record still to come is waited for after it, for a warning alone).
   * Else why it never will be, and nothing ran: neither record was on disk within END_LINE_WAIT_MS
   * awake (`recordWaitMs`), the wrapper ended first, a rollback asked for its end meanwhile
   * (`going`; an update's end does not refuse it: the next process manager adopts a detached
   * run), its deadline passed while it waited, or the word could not be written. The gate is then let go of, so the wrapper reads
   * its end and ends; it is ended by its handle too, should it not read it.
   * 2026-12-17: the wrapper ran its command from the spawn on, and a process manager killed before
   * the pid was written left a run the next one read as ended with it, while it still ran.
   */
  async function tellToGo(job: Job, child: ChildProcess, gate: Gate, spawned: Promise<Error | null>, listed: Promise<boolean>, pending: PendingRun): Promise<{ why: string; going?: true } | null> {
    let lineFailed: Error | null | undefined
    let entryListed: boolean | undefined
    const waitMs = deps.recordWaitMs ?? END_LINE_WAIT_MS
    const line = spawned.then((failed) => { lineFailed = failed; return failed === null })
    const entry = listed.then((ok) => { entryListed = ok; return ok === true }, () => { entryListed = false; return false })
    // On record once either is on disk (a write that does not come back holds no start for the
    // other); not on record once neither could be written.
    const onRecord = new Promise<Error | null>((resolve) => {
      let left = 2
      for (const written of [line, entry]) void written.then((ok) => { if (ok) resolve(null); else if (--left === 0) resolve(new Error('neither record was written')) })
    })
    const failed = await writtenWithin(onRecord, waitMs)
    let refused: { why: string; going?: true } | null = null
    if (failed) {
      refused = { why: failed === 'late' ? `its pid was not on record within ${waitMs} ms` : `its pid could not be recorded (the audit: ${lineFailed?.message ?? 'not written'}; the registry: its entry could not be written)` }
    } else if (typeof child.exitCode === 'number' || typeof child.signalCode === 'string') {
      refused = { why: 'its wrapper ended before it was told to go' }
    } else if (pending.rollback) {
      pending.whenRecorded?.splice(0)
      refused = { why: GOING_MESSAGE, going: true }
    } else if (job.timeoutMs > 0 && now() >= job.startedAt + job.timeoutMs) {
      // Its time ran out while it waited: it is not started for a moment past its deadline.
      refused = { why: `its time (${job.timeoutMs} ms) was over before it was on record` }
    } else {
      try { await gate.tell() } catch (err) { refused = { why: `it could not be told to go (${(err as Error).message})` } }
      // The other record is still waited for, for the warning alone.
      if (!refused) {
        void writtenWithin(Promise.all([line, entry]).then(() => null), waitMs).then((late) => {
          if (!(lineFailed || entryListed === false || late)) return
          try { deps.warn?.('a detached run starts with one of its two records missing: the next process manager finds it by the other', { jobId: job.id, audit: lineFailed === null ? 'written' : lineFailed ? lineFailed.message : `not written within ${waitMs} ms`, registry: entryListed === true ? 'written' : entryListed === false ? 'not written' : `not written within ${waitMs} ms` }) } catch { /* the logger's own */ }
        })
      }
    }
    if (refused) {
      gate.refuse()
      // It may have read the pipe's end and said so beside its exit file before this reached it:
      // nothing reads that here (this start's end line says why), so it goes once the wrapper is gone.
      const said = job.detached ? `${job.detached.exitFile}${REFUSED_SUFFIX}` : null
      const unsay = () => { if (said) void fsp.unlink(said).catch(() => {}) }
      if (typeof child.exitCode === 'number' || typeof child.signalCode === 'string') unsay()
      else child.once('exit', unsay)
      try { child.kill('SIGKILL') } catch { /* gone */ }
    }
    return refused
  }

  /** The ends an update or a rollback asked for while the run's start was awaited (PendingRun.whenRecorded), once. */
  function endsWhenRecorded(job: Job, p: PendingRun): void {
    for (const end of p.whenRecorded?.splice(0) ?? []) end(job)
  }

  /** The output a run's answer carries: the last bytes kept in memory, or (a detached run) read from its log. */
  async function replyTail(job: Job): Promise<{ output: string; truncated: boolean }> {
    if (!job.detached) return tailLines(job.tail, job.tailMax, job.bytes, job.endedAt === null)
    // A detached run's output is only in its log: its tail, read off the event loop.
    let size = 0
    let buf = Buffer.alloc(0)
    try {
      const fh = await fs.promises.open(job.logFile, 'r')
      try {
        size = (await fh.stat()).size
        const len = Math.min(size, job.tailMax + 4)
        buf = Buffer.alloc(len)
        await fh.read(buf, 0, len, size - len)
      } finally { await fh.close() }
    } catch { return { output: '', truncated: size > 0 } }
    return tailLines([buf], job.tailMax, size, job.endedAt === null)
  }

  /**
   * Follow a run to its end, whichever daemon started it: its shell's exit (the ChildProcess, or a
   * detached run's stand-in), its deadline, a dialog it sits at; the end line in the audit. `log` is
   * the log this daemon writes for it (a run with pipes: its descriptor, and the writes still under
   * way), null when the run writes it itself.
   */
  function follow(job: Job, child: ChildProcess, who: { task: string | null; host: string | null }, endGroup: boolean, line: string, log: RunLogWrites | null, allowPrompts: boolean): Promise<void> {
    const id = job.id
    // The shell's exit ends the job, a moment later at most: what it left running in its group is
    // stopped (a terminal closing does the same), and the answer names it (host-exec-group.ts).
    const finished = new Promise<void>((resolve) => {
      const watch = watchShellEnd(child, {
        pgid: job.pid, line, endGroup, killGroup: deps.killGroup, spawn: psOffLoop,
        // Its deadline is the shell's: one that exited by itself is never "stopped at its deadline".
        onExit: () => { job.shellExitedAt = now(); if (job.timer) { clearTimeout(job.timer); job.timer = null } },
        onEnd: (ended) => { void endOf(ended) },
      })
      job.stopLeft = () => watch.stopLeft()
      /**
       * The run's end: every byte of its output is in the log first (written off the event loop),
       * then its end line goes to the audit, and only then it reads ended and its waiters wake (endJob).
       */
      async function endOf(end: ShellEnd): Promise<void> {
        const settled = () => { if (job.timer) { clearTimeout(job.timer); job.timer = null } job.unwatch?.(); job.unwatch = null }
        settled()
        if (log) { await log.written(); await closeFd(log.fd) }
        // Its wrapper said it ended at its gate (a run adopted here): it never started.
        if (job.detached && (child as DetachedChild).refused) { await endNeverStarted(job, who); settled(); resolve(); return }
        const size = job.detached ? await logSize(job.logFile) : null
        // A deadline or a dialog watch armed while the output was still being written goes too.
        settled()
        await endJob(job, who, end, size)
        resolve()
      }
    })
    if (job.endedAt === null && job.shellExitedAt === null) {
      // A run adopted after a restart keeps the deadline it started with.
      job.timer = setTimeout(() => { void stop(job, 'timeout') }, Math.max(0, job.startedAt + job.timeoutMs - now()))
      job.timer.unref?.()
    }
    // A run that sits at a dialog nobody here asked for is stopped, and says so.
    if (watcher && !allowPrompts && job.pid !== null && job.endedAt === null) {
      job.unwatch = watcher.watch({ pgid: job.pid, startedAt: job.startedAt }, (blocked) => {
        if (over(job)) return
        job.blocked = blocked
        void audit({ event: 'blocked', jobId: id, ...who, ...blocked })
        void stop(job, 'blocked')
      })
    }
    return finished
  }

  /**
   * The one place a run this process manager follows comes to read ended (follow's end, whichever
   * way its shell ended and whichever process manager started it). Its end line goes to the audit
   * first, and the run reads ended (`endedAt`, its exit, the counts, its waiters) only once that
   * line is appended.
   *
   * 2026-12-16: it read ended first and its line was appended after. Another process manager that
   * read the audit in between found a start line with no end line, which reads as a run that ended
   * with its process manager (`daemonEnded`, host-exec-recall.ts), not as it ended (its exit code,
   * its deadline, a host_exec_stop): two answers for one run. Now no answer says ended before the
   * line that tells how is on disk, and a run whose process manager dies before that was never
   * answered as ended by it.
   *
   * How it ended is decided here, in one turn (`ending`): the line says what the run reads once it
   * ended, since nothing changes it meanwhile (`over`). The lines that tell how a missing end reads
   * (`ended-by-update`, `blocked`) were asked for before this one, and the audit keeps their order.
   *
   * The append is never the run's fate. It failed (a full disk): the run ends as it ended, with a
   * warning, and another process manager can only read it as ended with this one. It does not come
   * back within END_LINE_WAIT_MS awake (the file pool is not answering): the same, the line still
   * on its way. Class guard: tests/providers/host-exec-end-line.test.ts.
   */
  async function endJob(job: Job, who: { task: string | null; host: string | null }, end: ShellEnd, size: number | null): Promise<void> {
    job.ending = true
    const endedAt = now()
    if (size !== null) job.bytes = size
    const line = {
      event: 'end', jobId: job.id, ...who, exitCode: end.code, signal: end.signal, timedOut: job.timedOut, killed: job.killed,
      ...(job.blocked ? { blocked: job.blocked.reason } : {}), ms: endedAt - job.startedAt, bytes: job.bytes,
      ...(end.leftBehind ? { leftBehind: end.leftCommands ?? true } : {}), ...(end.outputCut ? { outputCut: true } : {}),
      ...(end.error ? { error: end.error } : {}), ...(job.endedBy ? { endedBy: job.endedBy } : {}),
      ...(job.timeoutLateMs !== undefined ? { timeoutLateMs: job.timeoutLateMs } : {}),
    }
    const failed = await endLineWritten(audit(line))
    if (failed) {
      try { deps.warn?.("a host_exec run's end line is not in the audit: another process manager here would read the run as ended with this one, not as it ended", { jobId: job.id, why: failed === 'late' ? `not appended within ${deps.endLineWaitMs ?? END_LINE_WAIT_MS} ms` : failed.message }) } catch { /* the logger's own */ }
    }
    job.endedAt = endedAt
    job.exitCode = end.code
    job.signal = end.signal
    job.leftBehind = end.leftBehind
    job.outputCut = end.outputCut
    if (end.leftCommands) job.leftCommands = end.leftCommands
    // Its end is in the audit now: its registry entry has done its work. The exit file stays while the
    // job is kept (another daemon following it too reads the same status, never "killed"); prune removes it.
    if (job.detached) adopter.ended(job.id)
    for (const w of job.waiters.splice(0)) w()
  }

  /**
   * The end of a detached run whose wrapper said it ended at its gate (detached-run.ts refusedAt):
   * the process manager that started it was gone before it told it to go, so nothing ran. Its end
   * line says only that, as the one of a start that failed here (start's startFailed): there is
   * no run to read, and its id may run again. Whoever waited for its end is answered that (noJob).
   * What the wrapper left beside its exit file stays there, as a run's exit file does while the
   * run is kept: another process manager that follows the run too reads the same from it, never
   * "killed" (2026-12-18: removed here, the second of two that followed one such run answered it
   * as ended by SIGKILL). A later start of the id has a log, and so an exit file, of its own.
   *
   * That it never started is decided here, in one turn (`neverStarted`), and every answer of this
   * job says so from that turn on, by itself (read, stopJob): the audit tells it only once the line
   * is appended. 2026-12-18 review: a read in between asked the audit, which told of a run with a
   * pid and no end, so the answer was a job of no kind, and the server took the run for one that
   * had run.
   *
   * The append is never the answer, as with endJob's. It failed (a full disk), or does not come
   * back within END_LINE_WAIT_MS awake: a warning, and what the line says is held where the audit
   * is read (recall.neverStarted), so this process manager goes on answering as if it were there.
   * Without it the run, a start with a pid and no end, was an orphan to the next look: adopted and
   * ended again every look, and read as running in between.
   */
  async function endNeverStarted(job: Job, who: { task: string | null; host: string | null }): Promise<void> {
    job.ending = true
    job.neverStarted = true
    await endLineWritten(audit({ event: 'end', jobId: job.id, ...who, error: NEVER_TOLD })).then((failed) => {
      if (!failed) return
      recall.neverStarted(job.id, NEVER_TOLD)
      try { deps.warn?.("the end line of a host_exec run that never started is not in the audit: this process manager goes on answering that it never started, and another one here has to follow the run itself to tell", { jobId: job.id, why: failed === 'late' ? `not appended within ${deps.endLineWaitMs ?? END_LINE_WAIT_MS} ms` : failed.message }) } catch { /* the logger's own */ }
    })
    job.endedAt = now()
    if (jobs.get(job.id) === job) jobs.delete(job.id)
    adopter.ended(job.id)
    for (const w of job.waiters.splice(0)) w()
  }

  /**
   * The answer for an id that is no job here: one of the asking task's that never started says so, and
   * that it may be run again. `neverStarted` carries why as a field too (2026-12-18: the server knew
   * only `unknown_job`, and answered the same id sent again "already ran", so its caller did not run it).
   */
  async function noJob(jobId: unknown, taskId: unknown, kept = ''): Promise<ExecError> {
    const why = typeof jobId === 'string' ? await recall.notStarted(jobId, taskId).catch(() => null) : null
    if (why === null) return bad(`no job ${String(jobId)} on this host${kept}`, 'unknown_job')
    return neverStartedAnswer(String(jobId), why)
  }

  /** noJob's answer for a run that never started, `why` known: of one this process manager ended as that (endNeverStarted), said without asking the audit. */
  function neverStartedAnswer(jobId: string, why: string): ExecError {
    return { ...bad(`no job ${jobId} on this host: it never started (${why}), so nothing ran and it may be run again`, 'unknown_job'), neverStarted: why }
  }

  /**
   * A line a run's answer waits for (its end line; a detached run's `stopping` line): null once it
   * is written, its error when it could not be, 'late' past END_LINE_WAIT_MS awake.
   */
  function endLineWritten(written: Promise<Error | null>): Promise<Error | 'late' | null> {
    return writtenWithin(written, deps.endLineWaitMs ?? END_LINE_WAIT_MS)
  }

  async function logSize(file: string): Promise<number> {
    try { return (await fsp.stat(file)).size } catch { return 0 }
  }

  /** The job, when it exists and the asking task (if named) is the one that started it. */
  async function own(jobId: unknown, taskId: unknown): Promise<Job | undefined> {
    const j = typeof jobId === 'string' ? await jobOf(jobId) : undefined
    if (!j) return undefined
    if (typeof taskId === 'string' && taskId && j.taskId !== taskId) return undefined
    return j
  }

  /**
   * Read a job's output from its log: `offset` onward (an offset past the log's end reads from its
   * end), at most `maxBytes`; with no offset, the last `maxBytes`. `wait` (ms, 60 s at most) holds
   * the answer until the job ends. With `until` (host-exec-wait.ts) it also answers as soon as that
   * holds, in `waitedFor`; the output is tested from `scanFrom` (a line start an earlier wait got
   * to), else `offset`, else the start; `by` (ms) is when the answer must go at the latest, every
   * look included (the server's read gives up soon after). A match on a line still being written
   * (`partial`) comes back with that line in `output`. `gone`: the asker stopped listening (the
   * socket the read came on closed): a wait ends at once, so it never holds a place in
   * WAITS_PER_JOB for nobody. 2026-12-19 04:32Z: the Mac's link to clouddev dropped under three
   * waits on one job; they held their places for up to a minute more, and the same callers' reads
   * after the reconnect were refused busy 86 times (alarm host.busy{cap=host-side}).
   * `readId` names a read that waits, so its asker can end that wait while its socket stays open:
   * a later read of the same task with `cancel: <readId>` ends it first (its caller hung up). An
   * older host ignores both fields: the cancel is then a plain read, the wait runs to its end.
   */
  async function read(req: { jobId?: unknown; taskId?: unknown; offset?: unknown; maxBytes?: unknown; afterBytes?: unknown; wait?: unknown; until?: unknown; scanFrom?: unknown; by?: unknown; readId?: unknown; cancel?: unknown }, gone?: AbortSignal): Promise<(JobView & { output: string; offset: number; nextOffset: number; waitedFor?: WaitedFor }) | ExecError> {
    const taskKey = typeof req.taskId === 'string' ? req.taskId : ''
    if (typeof req.cancel === 'string' && req.cancel) waitingReads.get(`${taskKey}\u0000${req.cancel}`)?.abort()
    // This read's own end: its socket closed, or its asker cancelled it.
    const asked = new AbortController()
    const fromSocket = () => asked.abort()
    if (gone?.aborted) asked.abort()
    else gone?.addEventListener('abort', fromSocket, { once: true })
    const readKey = typeof req.readId === 'string' && req.readId && READ_ID_RE.test(req.readId) ? `${taskKey}\u0000${req.readId}` : null
    if (readKey) {
      // The same read sent again (a resend through a swap, a half-open socket): the one before has
      // no caller left, so it ends and this one takes its name, the one a cancel names.
      const before = waitingReads.get(readKey)
      if (before) { before.abort(); waitingReads.delete(readKey) }
      if (waitingReads.size < MAX_JOBS * WAITS_PER_JOB) waitingReads.set(readKey, asked)
    }
    try {
      return await readAsked(req, asked.signal)
    } finally {
      gone?.removeEventListener('abort', fromSocket)
      if (readKey && waitingReads.get(readKey) === asked) waitingReads.delete(readKey)
    }
  }

  async function readAsked(req: Parameters<typeof read>[0], gone: AbortSignal): Promise<Awaited<ReturnType<typeof read>>> {
    // A run of this id still starting (a same-id call refused job_exists reads it next): it, once recorded.
    // A detached run an earlier daemon left is adopted first, so it never reads as ended meanwhile.
    // `by` is ms from now (the server's read gives up soon after); adoptedFirst takes a time.
    const byAt = typeof req.by === 'number' && Number.isFinite(req.by) && req.by >= 0 ? now() + req.by : undefined
    await adopter.adoptedFirst(req.jobId, byAt)
    await started(req.jobId)
    const j = await own(req.jobId, req.taskId)
    if (!j) return noJob(req.jobId, req.taskId, ' (a finished job is answered for up to a day after it ended; its log file stays where the run wrote it)')
    // Its own task's run that never started (endNeverStarted): no job, and nothing to wait for.
    if (j.neverStarted) return neverStartedAnswer(j.id, NEVER_TOLD)
    const wait = typeof req.wait === 'number' && req.wait > 0 ? Math.min(req.wait, 60_000) : 0
    // An offset past the log's end is its end (2026-11-04 usability review: offset 999999 on a 5-byte log said scanned 999999).
    const offset = typeof req.offset === 'number' && req.offset >= 0 ? Math.min(req.offset, await logSize(j.logFile)) : null
    let waitedFor: WaitedFor | undefined
    if (req.until !== undefined) {
      // Its asker gone already (socket closed, cancelled): one look with no wait, never a place.
      const holds = !gone.aborted
      // Each wait reads the log and asks the matcher on its own: a few at once per job is plenty.
      if (holds && j.waits >= WAITS_PER_JOB) return bad(`${WAITS_PER_JOB} waits on job ${j.id} already run; let one end (or read it with no wait_for) before starting another`, 'busy')
      if (holds && hostWaits >= WAITS_PER_HOST) return bad(`${WAITS_PER_HOST} waits already run on this host's jobs; let one end (or read with no wait_for) before starting another`, 'busy')
      const from = typeof req.scanFrom === 'number' && req.scanFrom >= 0 ? req.scanFrom : offset ?? 0
      // What is left of `by` after the adoption and the start this read waited for.
      const by = !holds ? 0 : byAt !== undefined ? Math.max(0, byAt - now()) : undefined
      if (holds) { j.waits += 1; hostWaits += 1 }
      let w: Awaited<ReturnType<typeof waitOnJob>>
      try {
        w = await waitOnJob(req.until, {
          logFile: j.logFile, cwd: j.cwd, home: deps.home, taskDir: j.taskDir, from, before: j.before, jobId: j.id,
          ended: () => j.endedAt !== null,
          onEnd: (wake) => { j.waiters.push(wake); return () => { const i = j.waiters.indexOf(wake); if (i !== -1) j.waiters.splice(i, 1) } },
          gone,
        }, matcher, holds ? wait : 0, by)
      } finally {
        if (holds) { j.waits -= 1; hostWaits -= 1 }
      }
      if ('ok' in w) return bad(w.error, w.code)
      waitedFor = w
    } else if (wait && j.endedAt === null && !gone.aborted) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(t)
          gone.removeEventListener('abort', wake)
          const i = j.waiters.indexOf(wake)
          if (i !== -1) j.waiters.splice(i, 1)
          resolve()
        }
        const t = setTimeout(wake, wait)
        t.unref?.()
        j.waiters.push(wake)
        gone.addEventListener('abort', wake, { once: true })
      })
    }
    const max = typeof req.maxBytes === 'number' && req.maxBytes > 0 ? Math.min(req.maxBytes, OUTPUT_MAX_BYTES) : OUTPUT_MAX_BYTES
    // A match on the line still being written: the output shows it (2026-11-04 usability review: a
    // partial match on `Password: ` answered output "hi\n", as if the line had never been seen).
    // It turned out never to have started while this waited (endNeverStarted).
    if (j.neverStarted) return neverStartedAnswer(j.id, NEVER_TOLD)
    const partialHit = waitedFor?.matched === 'output' && waitedFor.unfinished === true
    const after = typeof req.afterBytes === 'number' && req.afterBytes > 0 ? req.afterBytes : undefined
    const lines = readLogLines(j.logFile, offset, max, j.endedAt === null && !partialHit, after)
    // The view after the read: the log's size it names is at least where this read ends.
    return { ...(await view(j)), ...lines, ...(waitedFor ? { waitedFor } : {}) }
  }

  async function stopJob(req: { jobId?: unknown; taskId?: unknown }): Promise<JobView | ExecError> {
    await adopter.adoptedFirst(req.jobId)
    // Still being looked at, by this machine's guards above all (they may take seconds): it never starts.
    for (const p of pendingRuns) if (p.id === req.jobId && p.taskId === req.taskId && !p.spawning) { p.stopped = true; p.callOff?.() }
    await started(req.jobId)
    const j = await own(req.jobId, req.taskId)
    if (!j) return noJob(req.jobId, req.taskId)
    // A detached run's stop is on disk before this answers it (stop).
    await stop(j, 'asked')
    if (j.neverStarted) return neverStartedAnswer(j.id, NEVER_TOLD)
    return await view(j)
  }

  /**
   * Every job here, or one task's (`taskId`), newest first. With `running: true` only those still
   * going, for an asker that only counts them: a busy host's list of an hour's ended runs was 0.8 MB,
   * asked for about thirty times in ten minutes. A host that does not know the field sends all.
   */
  async function list(req: { taskId?: unknown; running?: unknown } = {}): Promise<JobView[]> {
    prune()
    await adopter.adoptOrphans()
    const task = typeof req.taskId === 'string' && req.taskId ? req.taskId : null
    const ours = (id: string) => jobs.has(id) || [...pendingRuns].some((p) => p.id === id)
    // Filtered again after the read: a run recorded while it ran is listed once, as this daemon's.
    const earlier = (await recall.list(ours)).filter((j) => !ours(j.id))
    // A run that never started is no job, from the turn that was decided in (endNeverStarted).
    const views = await Promise.all([...jobs.values(), ...earlier].filter((j) => !j.neverStarted && (task === null || j.taskId === task)).sort((a, b) => b.startedAt - a.startedAt).map(view))
    return req.running === true ? views.filter((v) => v.running) : views
  }

  /**
   * A forced daemon update (daemon-update-behind.ts) is about to end the runs: each run's log
   * and the audit say so, and the run is stopped, so a later read of the log tells its task
   * why it ended instead of stopping mid-line. With `only: 'resumable'` (a plain update, which
   * waited for every other run) it ends only the resumable runs, at once (SIGKILL: they only wait), and
   * no script. A run it ends reads `daemonEnded`, never as a host_exec_stop. Returns how many it stopped.
   */
  function endForUpdate(note: string, only?: 'resumable'): number {
    let n = 0
    // A run of these kinds still pending never spawns (start refuses it); a detached one is the next daemon's.
    for (const p of pendingRuns) {
      if (p.ended || p.kind === 'detached' || (only === 'resumable' && p.kind !== 'resumable')) continue
      if (p.spawning) (p.whenRecorded ??= []).push((j) => { endOneForUpdate(j, note, only) })
      else { p.ended = true; p.callOff?.() }
      n++
    }
    for (const j of jobs.values()) if (endOneForUpdate(j, note, only)) n++
    // A plugin's script keeps no log: it is only stopped (its answer says timedOut).
    if (only !== 'resumable') n += scripts.stopAll()
    return n
  }

  /** endForUpdate's end of one running job; false for one it leaves. */
  function endOneForUpdate(j: Job, note: string, only?: 'resumable'): boolean {
    // Ended, asked to stop, or noted already (a forced update, then the stop): one line per run.
    // A detached run outlives this daemon and the next one follows it (endForRollback ends it).
    if (over(j) || j.killed || j.noted || j.detached || (only === 'resumable' && !j.resumable)) return false
    j.noted = true
    try { fs.appendFileSync(j.logFile, `\n[walnut] ${note}\n`) } catch { /* the log is gone */ }
    void audit({ event: 'ended-by-update', jobId: j.id, taskId: j.taskId })
    void stop(j, 'daemon', only === 'resumable')
    return true
  }

  /**
   * The next daemon here is a version that cannot follow detached runs (a rollback: the update
   * asking for this daemon's place did not say it adopts them): each one's log and the audit say so,
   * and it is stopped. Returns how many it stopped (detached plugin scripts too).
   */
  function endForRollback(): number {
    let n = 0
    // A detached run still pending never spawns: the daemon after this one could not follow it.
    for (const p of pendingRuns) {
      if (p.ended || !p.detach) continue
      if (p.spawning) { (p.whenRecorded ??= []).push((j) => { endOneForRollback(j) }); p.rollback = true }
      else { p.ended = true; p.callOff?.() }
      n++
    }
    for (const j of jobs.values()) if (endOneForRollback(j)) n++
    return n + (scripts.endForRollback?.() ?? 0)
  }

  /** endForRollback's end of one running detached job; false for one it leaves. */
  function endOneForRollback(j: Job): boolean {
    if (over(j) || !j.detached || j.endedBy === 'rollback') return false
    j.endedBy = 'rollback'
    try { fs.appendFileSync(j.logFile, `\n[walnut] ${ROLLBACK_NOTE}\n`) } catch { /* the log is gone */ }
    void audit({ event: 'ended-by-update', jobId: j.id, taskId: j.taskId, reason: 'rollback' })
    void stop(j, 'daemon')
    return true
  }

  /** Running jobs (the server's per-host cap reads the host's own count after a restart). */
  function running(): number {
    let n = 0
    for (const j of jobs.values()) if (j.endedAt === null) n++
    return n + pendingRuns.size
  }

  /** Running jobs a daemon update waits for: all but the resumable and the detached ones (plugin scripts are `scripts`). */
  function holding(): number {
    let n = 0
    for (const j of jobs.values()) if (j.endedAt === null && !j.resumable && !j.detached) n++
    for (const p of pendingRuns) if (p.kind === 'holds') n++
    return n
  }

  /** Running detached jobs: a handover to a daemon that cannot adopt them ends them (endForRollback). */
  function detachedRunning(): number {
    let n = 0
    for (const j of jobs.values()) if (j.endedAt === null && j.detached) n++
    for (const p of pendingRuns) if (p.kind === 'detached') n++
    return n
  }

  // The twins answer a thrown error with its `code` and its `data` (daemon-host-transfer.ts
  // transferAnswer), so a refusal reaches the server as `exec.run failed: <why>` with
  // `code: cwd_missing`, and a run that never started with `neverStarted: <why>` beside its code.
  const thrown = async <T>(r: T | ExecError | Promise<T | ExecError>): Promise<T> => {
    const v = await r
    if (v && typeof v === 'object' && (v as ExecError).ok === false) {
      const { error, code, neverStarted } = v as ExecError
      throw Object.assign(new Error(error), { code, ...(neverStarted !== undefined ? { data: { neverStarted } } : {}) })
    }
    return v as T
  }

  return {
    version: HOST_EXEC_VERSION,
    run: (req: RunRequest) => thrown<RunReply>(run(req)),
    script: (req: Record<string, unknown>) => thrown<ScriptResult>(scripts.script(req)),
    /** Plugin scripts running now (exec.script): a handover waits for them as for jobs. */
    scripts: scripts.count,
    /** Detached plugin scripts running now (they hold no handover). */
    detachedScripts: scripts.detachedCount,
    read: (req: Parameters<typeof read>[0], gone?: AbortSignal) => thrown(read(req, gone)),
    kill: (req: { jobId?: unknown; taskId?: unknown }) => thrown<JobView>(stopJob(req)),
    list: async (req: { taskId?: unknown; running?: unknown } = {}) => ({ jobs: await list(req) }),
    running,
    holding,
    /**
     * What a server older than detached runs must wait for before it puts another daemon here: the
     * runs that hold an update, and the detached runs and scripts too, since the daemon such a server
     * starts cannot follow them (hello `execHolding`; a newer server reads `execHoldsUpdate`, holding()).
     */
    holdingForOlder: (): number => holding() + detachedRunning() + scripts.detachedCount(),
    /** A run marked resumable that this daemon runs: a read of it holds no handover (the twins' dispatch). */
    resumableJob: (jobId: unknown): boolean => typeof jobId === 'string' && jobs.get(jobId)?.resumable === true,
    /** The running jobs' task and folder, read at once (task directory cleanup keeps what they work in). */
    active: (): Array<{ taskId: string | null; cwd: string }> =>
      [...jobs.values()].filter((j) => j.endedAt === null).map((j) => ({ taskId: j.taskId ?? null, cwd: j.cwd })),
    endForUpdate,
    endForRollback,
    detachedRunning,
    limitLogs,
    /** Where detached runs are listed for a rollback's stop (detached-registry.ts). */
    registryDir,
    /**
     * The service's startup: writes which kinds of listed work it adopts (host_exec runs and plugin
     * scripts here, ACP workers when its ACP module can) for the launcher, and ends the listed runs of
     * any other kind (detached-registry.ts settleAdoption). The service says it is ready only after it.
     */
    settleAdoption: (o: { acp: boolean }): Promise<{ wrote: boolean; said: string }> => {
      const kinds: DetachedKind[] = ['host-exec', 'host-script', ...(o.acp ? ['acp' as const] : [])]
      return settleAdoption(registryDir, kinds, (cmd, args, opts) => deps.spawn(cmd, args, opts))
    },
    /**
     * Every run still pending has spawned or been refused, and the runs endForUpdate stopped have
     * ended (their reads answered), or `ms` passed: the twins' stopDaemon drains it.
     */
    untilEnded: async (ms: number): Promise<void> => {
      const by = Date.now() + ms
      await settledWithin([...pendingRuns].map((p) => p.settled), ms)
      await untilEndedByDaemon(jobs.values(), Math.max(0, by - Date.now()))
      await audited
    },
    /** File looks in flight `minAgeMs` or more (default STUCK_LOOK_MS; 0: any) in the thread pool: node's exit would wait on them. */
    stuck: (minAgeMs?: number) => stuckFileLooks(Date.now(), minAgeMs) > 0,
    /** End the matcher process (the daemon's shutdown, tests). */
    close: () => { adopter.close(); scripts.stopAll(); matcher?.close(); gates.close() },
  }
}

export type HostExec = ReturnType<typeof createHostExec>
