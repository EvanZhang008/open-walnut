/**
 * The periodic repair of a host's own sessions (docs/plan/one-service-every-host.md, phase 2): the
 * leader's health monitor skips a session its host judges, and the monitor is off on every replica,
 * so a host-run session whose CLI died without a turn end (an OOM, a kill) would read `running`
 * on both sides for good. Here, on the host, for its own rows only (rowOwnedHere):
 *
 *   every `everyMs`   each own row that says running or idle, of an engine whose liveness the
 *                     session id answers (engine-registry sidLivenessProbe), quiet for `quietMs`,
 *                     is asked of this host's runner (getOrAttachLiveSession: its live object, or
 *                     the record's process attached again)
 *   twice dead        a row found dead on two sweeps in a row is written stopped
 *                     (`liveness_check_failed`, as the monitor writes it) through the own-row
 *                     writer; the channel carries the row to the leader. "Dead" includes "not
 *                     known" (no daemon answer), which a reconnect's rescue may still undo, so the
 *                     row keeps the prompt it was asking for that rescue (session-tracker.ts
 *                     cannotAnswerPrompts)
 *   known gone        only when `gone` says the process is gone for sure (this machine found the
 *                     row's pid dead: runnerLiveness) is the stop final:
 *                     the prompt goes with it (`settle`: settleStoppedPrompt, as the health monitor
 *                     settles after its own local pid probe); only the host may clear its row's prompt
 *   a restart's death before that write, the death goes to this host's restart recovery
 *                     (`noteDeath`: sessions/restart-death.ts noteRestartDeath, found by 'boot'),
 *                     which resumes the work a reboot or a restart of this service cut short, as the
 *                     leader's startup reconciler does for its own sessions (2026-12-05: clouddev
 *                     rebooted under three running host-judged sessions; this write was all they got,
 *                     and each waited for a person to message it)
 *
 * One sweep at a time; a sweep that fails is logged and the next one runs.
 */
import type { SessionRecord } from '../types.js'

export interface HostStaleRepairDeps {
  ownRows(): Promise<SessionRecord[]>
  /** Is the session's process alive on this host (attached again when it is)? */
  alive(row: SessionRecord): Promise<boolean>
  /** Does this engine answer liveness by session id (claude CLI: yes; an ACP worker: no)? */
  probes(row: SessionRecord): boolean
  write(sid: string, patch: Partial<SessionRecord>): Promise<unknown>
  /** Is the row's process gone for sure (true), never "not known" (false)? Absent: never known. */
  gone?(row: SessionRecord): Promise<boolean>
  /** Drop the prompt `requestId` the row kept for a rescue, and expire its card (a final stop). */
  settle?(sid: string, requestId: string): Promise<unknown>
  /** Offer the death to restart recovery before it is written (the row as it stood); true when taken on. */
  noteDeath?(row: SessionRecord): Promise<boolean>
  everyMs?: number
  quietMs?: number
  now?: () => number
  log?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
}

export const STALE_SWEEP_MS = 2 * 60_000
/** A row active this recently is never judged dead (a spawn, a turn between its lines). */
export const STALE_QUIET_MS = 5 * 60_000

/** The runner's two answers about a row's process (SessionRunner's getOrAttachLiveSession and turnEndProcessAlive). */
export interface RunnerLiveness {
  getOrAttachLiveSession(sid: string): Promise<unknown>
  turnEndProcessAlive(row: SessionRecord): Promise<boolean | null>
}

/**
 * How a host asks its runner about a row's process. `alive`: its live object, or the record's
 * process attached again (no daemon answer reads as dead here, which is why a stop on it is not
 * final). `gone`: only a known death, the row's pid (a positive integer) found dead on this machine;
 * a row with no such pid is not known, and the runner is not asked. Only this machine's: the rows
 * asked about are this host's own (host-resend.ts ownRows, rowOwnedHere), whose CLI runs here
 * (session-row-owner.ts execHostOf), so no daemon of another machine is asked.
 */
export function runnerLiveness(runner: RunnerLiveness): Required<Pick<HostStaleRepairDeps, 'alive' | 'gone'>> {
  return {
    alive: async (row) => !!(await runner.getOrAttachLiveSession(row.claudeSessionId)),
    gone: async (row) => Number.isInteger(row.pid) && row.pid! > 0 && (await runner.turnEndProcessAlive(row)) === false,
  }
}

export function createHostStaleRepair(d: HostStaleRepairDeps): { sweep(): Promise<string[]>; start(): void; stop(): void } {
  const now = d.now ?? Date.now
  const quietMs = d.quietMs ?? STALE_QUIET_MS
  /** Rows found dead on the last sweep. */
  let deadLast = new Set<string>()
  let timer: ReturnType<typeof setInterval> | null = null
  let running = false

  async function sweep(): Promise<string[]> {
    if (running) return []
    running = true
    const repaired: string[] = []
    const recovered: string[] = []
    try {
      const dead = new Set<string>()
      for (const row of await d.ownRows()) {
        if (row.archived || (row.process_status !== 'running' && row.process_status !== 'idle') || !d.probes(row)) continue
        const active = Date.parse(row.lastActiveAt ?? '')
        if (Number.isFinite(active) && now() - active < quietMs) continue
        if (await d.alive(row).catch(() => true)) continue
        dead.add(row.claudeSessionId)
        if (!deadLast.has(row.claudeSessionId)) continue
        // Taken on first, so recovery classifies the life the row still shows (restart-death.ts).
        if (d.noteDeath && await d.noteDeath(row).catch(() => false)) recovered.push(row.claudeSessionId)
        await d.write(row.claudeSessionId, {
          process_status: 'stopped', last_status_change: new Date(now()).toISOString(),
          status_reason: 'liveness_check_failed', status_changed_by: 'system',
        } as Partial<SessionRecord>)
        const asked = row.pendingPermission?.requestId
        if (asked && d.settle && d.gone && await d.gone(row).catch(() => false)) await d.settle(row.claudeSessionId, asked).catch(() => false)
        repaired.push(row.claudeSessionId)
      }
      deadLast = new Set([...dead].filter((sid) => !repaired.includes(sid)))
      if (repaired.length) d.log?.('warn', 'host sessions: own rows whose process is gone were written stopped', { sessionIds: repaired, restartRecovery: recovered })
    } catch (err) {
      d.log?.('warn', 'host sessions: a stale-row sweep failed', { error: err instanceof Error ? err.message : String(err) })
    } finally {
      running = false
    }
    return repaired
  }

  return {
    sweep,
    start() {
      if (timer) return
      timer = setInterval(() => { void sweep() }, d.everyMs ?? STALE_SWEEP_MS)
      timer.unref?.()
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    },
  }
}
