/**
 * The task-dir sweeps on a host (taskdir.remove, prune, pruneBuilds, pruneRepos, pruneCaches): one at
 * a time, each within a time budget, each able to stop at a checkpoint.
 *
 * 2026-12-12, a dev host with 1,588 task directories under heavy load: a remove ran about 20
 * minutes, the leader gave up after 2 (its timeout), dropped the answer, and an hour later sent the
 * same list again while the first still ran, so sweeps piled up on the host; and each open sweep
 * refused the host's own update for as long as it ran. Now:
 *  - a second sweep command while one runs is answered at once, `errorKind: 'sweep_busy'`, naming
 *    the one that runs (the leader skips the host this round);
 *  - each stops at its next checkpoint (between directories, repos, build folders and cache
 *    entries) when its budget is spent, and answers what it did with `unfinished`: the ids it never
 *    looked at, which the leader asks again next round. The budget is the caller's `budgetMs`, or,
 *    from an older leader that names none, one under that leader's own timeout;
 *  - an update's pause stops it at its next checkpoint the same way (daemon-command-drain.ts
 *    `yields`), so a sweep never holds the host's update.
 *
 * Bundled into the binary daemon and the task-dir-core.cjs sidecar (both version hash lists).
 */

/** Why a sweep stops before its list ends, or null to go on. */
export type SweepStopWhy = 'handover' | 'deadline'
/**
 * Read at every checkpoint of a sweep. `signal`: aborted when an update's pause asks, so a git call
 * or an lsof the sweep started is ended then (task-dir-inspect.ts gitRunnerWith), not at its own
 * timeout; `remainingMs`: what is left of the budget, which bounds each such call too.
 */
export interface SweepStop {
  (): SweepStopWhy | null
  readonly signal?: AbortSignal
  readonly remainingMs?: () => number
}

/** The sweep commands the gate runs one at a time on a host. */
export const SWEEP_COMMANDS: readonly string[] = ['taskdir.remove', 'taskdir.prune', 'taskdir.pruneBuilds', 'taskdir.pruneRepos', 'taskdir.pruneCaches']

/**
 * The budget a sweep takes when its caller names none: an older leader, whose timeout is 120 s for
 * a remove and 300 s for the rest. Well under it (a checkpoint comes between repos, and one repo's
 * git calls can take a while on a loaded host), so that leader gets the answer instead of a timeout.
 */
const DEFAULT_BUDGET_MS: Readonly<Record<string, number>> = { 'taskdir.remove': 60_000 }
const DEFAULT_OTHER_BUDGET_MS = 200_000
export const MIN_SWEEP_BUDGET_MS = 5_000
export const MAX_SWEEP_BUDGET_MS = 600_000

/** The budget of one sweep command: what its caller asked, within bounds, or the default for an older leader. */
export function sweepBudgetMs(cmd: string, asked: unknown): number {
  const n = typeof asked === 'number' && Number.isFinite(asked) ? asked : DEFAULT_BUDGET_MS[cmd] ?? DEFAULT_OTHER_BUDGET_MS
  return Math.min(MAX_SWEEP_BUDGET_MS, Math.max(MIN_SWEEP_BUDGET_MS, n))
}

/** A sweep's checkpoint test: the signal an update's pause aborts, then the budget. */
export function sweepStop(signal: AbortSignal | undefined, budgetMs: number, now: () => number = Date.now): SweepStop {
  const end = now() + budgetMs
  const stop = (() => (signal?.aborted ? 'handover' : now() >= end ? 'deadline' : null)) as SweepStop
  return Object.assign(stop, { signal, remainingMs: () => Math.max(0, end - now()) })
}

export interface SweepRunning { cmd: string; sinceMs: number }

export interface SweepGate {
  /** The sweep that runs now, if any. */
  running(): SweepRunning | null
  /**
   * Run `work` when no other sweep runs; else answer at once which one does. Never throws for the
   * gate: `work`'s own rejection is passed on, and the gate opens either way.
   */
  run<T>(cmd: string, work: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false; running: SweepRunning }>
}

export function createSweepGate(now: () => number = Date.now): SweepGate {
  let current: SweepRunning | null = null
  return {
    running: () => current,
    async run(cmd, work) {
      if (current) return { ran: false, running: current }
      const mine: SweepRunning = { cmd, sinceMs: now() }
      current = mine
      try { return { ran: true, value: await work() } } finally { if (current === mine) current = null }
    },
  }
}

/** The refusal's words: which sweep runs, for how long. */
export function sweepBusyWords(cmd: string, running: SweepRunning, now: number = Date.now()): string {
  return `${cmd}: ${running.cmd} from an earlier round still runs here (${Math.round((now - running.sinceMs) / 1000)} s); ask again next round`
}
