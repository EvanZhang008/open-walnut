/**
 * A host_exec job as the daemon keeps it (host-exec-core.ts), the exec.run request that starts it
 * (RunRequest), and how an answer shows it (JobView).
 * Bundled into host-exec-core (the binary daemon and the host-exec-core.cjs sidecar).
 */
import type { PromptBlock } from './host-exec-watch.js'
import type { HeldBefore } from './host-exec-wait.js'

export interface RunRequest {
  jobId?: unknown
  taskId?: unknown
  command?: unknown
  argv?: unknown
  cwd?: unknown
  timeoutMs?: unknown
  background?: unknown
  maxOutputBytes?: unknown
  /** The asking Walnut's data home: the owner a new task directory's marker names (task-dir-core.ts). */
  home?: unknown
  /** The user agreed this command may show a dialog on this host's screen: no macOS guard, no idle check. */
  allowPrompts?: unknown
  /** Who asked, for the audit line only: the caller's task and host. */
  caller?: { task?: unknown; host?: unknown }
  /** The wait_for the server waits on next (exec.read `until`): one that could never hold here runs nothing. */
  until?: unknown
  /**
   * Stop what the shell leaves running in the job's process group when it exits (host-exec-group.ts,
   * 'host-exec-group-v1'). The server asks on each run, so a server older than that, whose help says
   * only that a child still holding the job's output is stopped, keeps exactly that.
   */
  endGroup?: unknown
  /**
   * The run only waits or reads, and its caller runs it again if it ends: a daemon update does not
   * wait for it (`holding`) and ends it with a note in its log. An older daemon ignores the field
   * and its answer has no `resumable`, so there the run holds an update as every run does.
   */
  resumable?: unknown
  /**
   * Run it so it outlives this daemon (detached-run.ts, 'host-exec-detach-v1'): its output goes
   * straight to its log, a wrapper writes its exit status, and the next daemon here follows it to its
   * end. Taken only with `endGroup`; an older daemon ignores it and runs the line as always.
   */
  detach?: unknown
  /**
   * What the caller asked to run, when the server shaped `command` around it (strict, keep, the screen
   * gate) or sent `argv`: this machine's guards read it (host-guards-core.ts), not the wrapper.
   * `host`: the name the caller used for this machine. `wrapped`: what runs is not exactly that, so a
   * guard that changes it is refused, never put in the wrapper's place. `guardsMs`: how long the guards
   * may take, from how long the server waits for the start.
   */
  asked?: { command?: unknown; argv?: unknown; host?: unknown; wrapped?: unknown; guardsMs?: unknown }
  /**
   * Walnut's own program, not a line an agent wrote (an update, a leader switch, a standby's apply, a
   * probe): this machine's guards are not asked, so a broken one cannot stop Walnut's own repair.
   */
  walnutOwn?: unknown
}

export interface JobView {
  jobId: string
  running: boolean
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  killed: boolean
  startedAt: number
  ms: number
  cwd: string
  logFile: string
  /** Bytes the command wrote in all. */
  outputBytes: number
  /** What ran the line ("bash", "sh"), after the login shell (`loginShell`, "zsh") set up the environment. */
  shell: string
  loginShell: string
  /** The caller task's directory on this host, the child's WALNUT_TASK_DIR; null when this host has none for it. */
  taskDir: string | null
  /** The task that started it, and the head of its line (a task lists its own jobs). */
  taskId: string | null
  command: string
  /** Stopped because it sat at a dialog on this host's screen (host-exec-watch.ts), else null. */
  blocked: PromptBlock | null
  /** When its shell exited, processes it started in the background (`cmd &`) still ran, and they were stopped with it. */
  leftBehind: boolean
  /** What of those was stopped, as ps named it (host-exec-group.ts). */
  leftCommands?: string[]
  /** A process outside its group still held its output when its shell exited: Walnut stopped reading it, and it still runs. */
  outputCut?: true
  /**
   * While it runs: its shell has exited (the run is over: what it left in its group is being
   * stopped, within a few seconds), so `running` is only that settling (2026-11-04 review: a
   * background `server &` read as running and "keeps running" until the server was stopped).
   */
  shellExited?: true
  /** While its shell runs: how long to its deadline (0: it is being stopped there), in this host's time. */
  deadlineInMs?: number
  /**
   * The daemon that ran it stopped before it ended (an update or a crash), so no exit was kept: it
   * reads ended, as of its log's last write (host-exec-recall.ts).
   */
  daemonEnded?: true
  /**
   * The caller said the run only waits or reads (exec.run `resumable`): a daemon update never waits
   * for it, ends it with a note in its log, and the caller runs it again (exec-runs-hold.ts).
   */
  resumable?: true
  /** It runs detached (RunRequest `detach`): a daemon update neither waits for it nor ends it; the next daemon follows it. */
  detached?: true
  /**
   * Why the daemon ended it: `rollback`, Walnut here was put back to a version that cannot follow it
   * (detached-registry.ts); `let-go`, a run adopted with no start time to check passed its deadline and
   * is no longer followed (nothing signalled it; it may still run).
   */
  endedBy?: 'rollback' | 'let-go'
  /** Running, but a stop from this daemon cannot reach it (not followed yet, or its pid unchecked): stop it by hand. */
  unsignalled?: true
  /**
   * A detached run stopped at its deadline: how long past the deadline the write of why held its
   * signal, when that was a second or more (host-exec-core.ts stop: why it is stopped is on disk
   * first, and that write was slow). It ran at least that much longer than its `timeoutMs`. Time
   * that passed before the stop was asked (a run adopted after its deadline) is not in it.
   */
  timeoutLateMs?: number
}

export interface RunReply extends JobView {
  /** The last `maxOutputBytes` of the output (stdout and stderr in the order written). */
  output: string
  truncated: boolean
  /** How many of this machine's own guards read the line (host-guards-core.ts); 'off' where the person turned that off, absent for Walnut's own program. */
  guards?: number | 'off'
}

export interface Job {
  id: string
  pid: number | null
  startedAt: number
  /**
   * When it ended, else null: it reads ended from here. Set in one place for a run a process
   * manager follows (host-exec-core.ts endJob), only once its end line is in the audit, so no
   * answer says a run ended while a second process manager would still read it from the audit as
   * ended with its process manager (`daemonEnded`).
   */
  endedAt: number | null
  /**
   * How it ended is decided and its end line is on its way to the audit (endJob): it still reads
   * running, and nothing changes how it ended from here (a stop, an update, a rollback, a dialog).
   */
  ending?: true
  /** When its shell exited (the job ends once what it left is settled), else null. */
  shellExitedAt: number | null
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  killed: boolean
  cwd: string
  logFile: string
  /** The task that started it: only that task reads or stops it. */
  taskId: string | null
  shell: string
  loginShell: string
  taskDir: string | null
  command: string
  blocked: PromptBlock | null
  leftBehind: boolean
  leftCommands?: string[]
  outputCut: boolean
  timeoutMs: number
  /** What a wait_for given with the run saw before it started: the ports already listening, the files already there. */
  before: HeldBefore
  unwatch: (() => void) | null
  /** Stops what the shell left in its group at once (host-exec-group.ts), once the shell exited. */
  stopLeft: (() => void) | null
  bytes: number
  tail: Buffer[]
  tailBytes: number
  tailMax: number
  waiters: Array<() => void>
  timer: ReturnType<typeof setTimeout> | null
  /** Reads of it waiting on a wait_for now (host-exec-core.ts caps them). */
  waits: number
  /** Read back from the audit with no end line (host-exec-recall.ts): it ended with the daemon that ran it. */
  daemonEnded?: true
  /** A daemon update does not wait for it (JobView `resumable`). */
  resumable?: true
  /** Its log and the audit say a daemon update or stop ended it (endForUpdate): written once. */
  noted?: true
  /** Stopped because this daemon is going (endForUpdate): it reads `daemonEnded`, never as a host_exec_stop. */
  endedByDaemon?: true
  /** Runs detached (RunRequest `detach`): where its wrapper writes the exit status. */
  detached?: { exitFile: string }
  /** It was signalled (a stop, its deadline, a dialog, the daemon going): a status of 128+N reads as signal N (detached-run.ts exitOf). */
  signalled?: true
  /** Ended for a rollback (endForRollback), or let go past its deadline unsignalled (an unverified adoption). */
  endedBy?: 'rollback' | 'let-go'
  /** Adopted, and its wrapper said it ended at its gate: nothing ran, and it is no job from here (host-exec-core.ts endNeverStarted). */
  neverStarted?: true
  /** Adopted with no start time to check its pid against: followed, never signalled (a stop cannot reach it). */
  unverified?: true
  /** A detached run still going that this daemon does not follow yet (another daemon does, or its adoption is pending): read only. */
  notFollowed?: true
  /** Its deadline's signal went this long after the deadline (JobView `timeoutLateMs`); in its end line too. */
  timeoutLateMs?: number
}

export function jobView(j: Job, now: number): JobView {
  const running = j.endedAt === null
  return {
    jobId: j.id, running, exitCode: j.exitCode, signal: j.signal, timedOut: j.timedOut, killed: j.killed,
    startedAt: j.startedAt, ms: (j.endedAt ?? now) - j.startedAt, cwd: j.cwd, logFile: j.logFile, outputBytes: j.bytes,
    shell: j.shell, loginShell: j.loginShell, taskDir: j.taskDir, taskId: j.taskId, command: j.command, blocked: j.blocked,
    leftBehind: j.leftBehind, ...(j.leftCommands ? { leftCommands: j.leftCommands } : {}), ...(j.outputCut ? { outputCut: true as const } : {}),
    ...(running && j.shellExitedAt !== null ? { shellExited: true as const } : {}),
    ...(running && j.shellExitedAt === null ? { deadlineInMs: Math.max(0, j.startedAt + j.timeoutMs - now) } : {}),
    ...(j.daemonEnded || (!running && j.endedByDaemon) ? { daemonEnded: true as const } : {}),
    ...(j.resumable ? { resumable: true as const } : {}),
    ...(j.detached ? { detached: true as const } : {}),
    ...(j.endedBy ? { endedBy: j.endedBy } : {}),
    ...(j.timedOut && j.timeoutLateMs !== undefined ? { timeoutLateMs: j.timeoutLateMs } : {}),
    // Running, but no stop from here reaches it: not followed yet, or its pid could not be checked.
    ...(running && (j.notFollowed || j.unverified) ? { unsignalled: true as const } : {}),
  }
}

/**
 * Resolves once every job here that a going daemon stopped (endForUpdate) has ended, or after `ms`:
 * the reads waiting on them are answered before the daemon closes its sockets.
 */
export function untilEndedByDaemon(jobs: Iterable<Job>, ms: number): Promise<void> {
  const open = [...jobs].filter((j) => j.endedByDaemon && j.endedAt === null)
  if (!open.length) return Promise.resolve()
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    t.unref?.()
    let left = open.length
    for (const j of open) j.waiters.push(() => { if (--left === 0) { clearTimeout(t); resolve() } })
  })
}
