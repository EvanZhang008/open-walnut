/**
 * Session Reconciler — detect zombie sessions and identify reconnectable ones.
 *
 * When the Walnut server restarts, non-terminal sessions in sessions.json may be:
 *   1. Still alive (detached process survived) → reconnectable
 *   2. Dead (process died with old server) → mark agent_complete/error
 *
 * Sessions with pid + outputFile are checked via PID liveness.
 * Legacy sessions without these fields are assumed dead.
 */

import { log } from '../logging/index.js'
import { isSupersededSession } from './sessions/engine-switch-marker.js'
import { isSessionProcessAlive } from '../utils/session-liveness.js'
import type { SessionRecord } from './types.js'

export interface ReconcileResult {
  reconciled: number
  reconnectable: SessionRecord[]
  /**
   * Sessions this sweep marked 'stopped' because their process did not survive.
   * Handed to session-auto-recover by the caller (NOT scheduled here): at
   * reconcile time the auto-recover watcher has not been started yet, and the
   * server should not have two places deciding whether to resume work.
   *
   * These carry `status_reason: 'server_restart'`, which the classifier treats as
   * infra — a Walnut restart is not the session's fault.
   */
  dead: SessionRecord[]
}

/**
 * Reconcile sessions.json against actual process state.
 *
 * For each session not in a terminal state (completed/error):
 *   - If it has pid + outputFile AND the process is alive → reconnectable
 *     (set process_status='running' or 'idle' based on task.phase)
 *   - Otherwise → mark process_status='stopped' and clean up task references
 */
export interface ReconcileOptions {
  /**
   * When this server process started (ISO). A record created at or after it was made by this run,
   * so it cannot be a session the restart lost: 2026-12-02 06:20Z, the
   * health alarm opened a fix task and started its session as the server booted, and this sweep
   * read the half-made record (no pid yet) as a zombie, stopped it and handed the task back, so the
   * fix never ran. Absent: every record counts (callers outside the boot).
   */
  thisRunSince?: string
}

export async function reconcileSessions(opts: ReconcileOptions = {}): Promise<ReconcileResult> {
  const {
    emitSessionStatusChanged,
    listSessions,
    updateSessionRecord,
    updateSessionRecordConditionally,
    isTerminalSession,
  } = await import('./session-tracker.js')
  // Captured before listSessions() so any concurrent write that occurs after our snapshot
  // is detectable: if current.last_status_change > reconcilerStartedAt, the record was
  // modified after we read it and we must skip our stale update.
  const reconcilerStartedAt = new Date().toISOString()

  let sessions: SessionRecord[]
  try {
    sessions = await listSessions()
  } catch (err) {
    log.session.warn('session reconciler: failed to read sessions', {
      error: err instanceof Error ? err.message : String(err),
    })
    return { reconciled: 0, reconnectable: [], dead: [] }
  }
  // Only reconcile interactive sessions (CLI with detached processes).
  // Embedded types (triage/hook/cron/subagent) have no PID — no process to check.
  // Triage/hook/cron are cleaned up by SessionReaper; subagent sessions are user-visible and persist.
  // All sessions have type set by readStore() migration (runs inside listSessions above).
  const zombieCandidates = sessions.filter(
    (s) => (!isTerminalSession(s) || (s.process_status === 'error' && s.pid != null))
      && s.type === 'interactive'
      && s.process_status !== 'stopped'
      // An engine switch replaced it: never re-attached as the task's session.
      && !isSupersededSession(s)
      && !madeThisRun(s, opts.thisRunSince),
  )

  if (zombieCandidates.length === 0) {
    log.session.info('session reconciler: no non-terminal interactive sessions found')
    return { reconciled: 0, reconnectable: [], dead: [] }
  }

  log.session.info('session reconciler: checking sessions', { count: zombieCandidates.length })

  // Parallel liveness checks — routes to local PID check or remote daemon check.
  //
  // ROBUSTNESS (do not re-add an outputFile gate here): isSessionProcessAlive() is
  // the single authoritative liveness entry point — for a local session it calls
  // process.kill(pid, 0) (existence syscall), for a remote session it asks the
  // daemon. It does NOT need outputFile to verify anything. A prior version gated
  // this call on `session.outputFile ? … : false`, which short-circuited a live
  // local session to "dead" whenever its outputFile column was empty (fresh local
  // sessions never persisted the sentinel) — the server-restart reconciler then
  // marked the still-streaming CLI 'stopped', and the orphan sweeper later SIGTERM'd
  // the real process off that false flag. The fix is to always go through the one
  // authoritative check and let pid==null be the only "can't verify → dead" case.
  const results = await Promise.allSettled(zombieCandidates.map(async (session) => {
    const alive = await isSessionProcessAlive(session)
    return { session, alive }
  }))

  let reconciled = 0
  const reconnectable: SessionRecord[] = []
  const dead: SessionRecord[] = []

  // Process results — updateSessionRecord calls are serialized by the write lock
  for (const r of results) {
    if (r.status === 'rejected') {
      log.session.warn('session reconciler: PID check failed', { error: String(r.reason) })
      continue
    }
    const { session, alive } = r.value

    if (alive) {
      // Process survived server restart — reconnectable.
      //
      // Do NOT rewrite process_status here. A prior version set it from the
      // task's phase (`taskPhase === 'IN_PROGRESS' ? 'running' : 'idle'`) —
      // but phase is a TASK lifecycle field, not process state, and the CLI
      // process is long-running BETWEEN turns, so "alive" says nothing about
      // "currently executing a turn". Incident 57b125ab: a session finished
      // its turn (record correctly 'idle', task back at IN_PROGRESS via a
      // later send), then a dev:prod restart ran this sweep and the phase
      // proxy revived the record to 'running' — it stayed a false "Running"
      // for 15h because no later event ever contradicted it. The record's
      // persisted process_status is the last event-driven truth; keep it.
      // If it IS stale-running, the evidence-based reconcileProcessStatus
      // (attach path + health monitor) converges it from the stream file.
      //
      // One-time backfill: a local session (host null) whose outputFile column
      // is empty is a leftover from before we persisted the sentinel on every
      // FIFO write. Repopulate it with the canonical local sentinel so
      // downstream readers (history/stream) never see an empty value.
      const needsOutputFileBackfill = session.host == null && !session.outputFile
      if (needsOutputFileBackfill) {
        await updateSessionRecord(session.claudeSessionId, {
          outputFile: `remote://__local__/${session.claudeSessionId}`,
        }).catch(() => {})
      }

      log.session.info('session reconciler: session still alive', {
        sessionId: session.claudeSessionId,
        taskId: session.taskId || '(none)',
        pid: session.pid,
        processStatus: session.process_status,
      })
      reconnectable.push(session)
      continue
    }

    // Session is dead — mark as stopped.
    // Task phase progression (e.g. NEED_ACTION) is handled by the task manager.
    // Use conditional update to prevent stale-snapshot race:
    //   - If the record was updated after we started (new process spawned), skip.
    //   - If the PID changed (new process), skip.
    //   - If already stopped, skip (redundant write).
    try {
      // snapshotPid is from the pre-lock snapshot. Inside the predicate below, `current`
      // is the record freshly re-read under the write lock. Comparing the two detects
      // whether a new process was spawned (or the session replaced) between our snapshot
      // and when we acquired the lock.
      const snapshotPid = session.pid
      const now = new Date().toISOString()
      const updated = await updateSessionRecordConditionally(
        session.claudeSessionId,
        session.process_status === 'error' ? { pid: undefined } : {
          process_status: 'stopped',
          pid: undefined,
          activity: undefined,
          last_status_change: now,
          status_reason: 'server_restart',
          status_changed_by: 'reconciler',
          errorMessage: 'Process no longer alive after server restart',
        } as any,
        (current) => {
          if (current.last_status_change && current.last_status_change > reconcilerStartedAt) return false
          if (madeThisRun(current, opts.thisRunSince)) return false
          if (current.pid !== snapshotPid) return false
          if (current.process_status === 'stopped') return false
          return true
        },
      )

      if (!updated) {
        log.session.info('session reconciler: skipped stale update (record changed since snapshot)', {
          sessionId: session.claudeSessionId,
          snapshotPid,
        })
        continue
      }

      reconciled++
      dead.push(updated)

      emitSessionStatusChanged(
        updated,
        {},
        ['*'],
        { source: 'reconciler', urgency: 'urgent' },
      )

      // Hand the task back: the server died mid-turn, so the result that would
      // have flipped the phase is gone forever. Edge-triggered — we are inside
      // the branch where the conditional update actually moved the record to
      // 'stopped' (inc-1788328994907: session pill "Stopped", task row still
      // grey TODO). See handBackTaskOnSessionEnd for the full asymmetry note.
      if (session.taskId) {
        const { handBackTaskOnSessionEnd } = await import('./phase.js')
        const { getSessionsForTaskSync } = await import('./session-tracker.js')
        await handBackTaskOnSessionEnd(session.taskId, session.claudeSessionId, 'session-reconciler', {
          shouldApply: () => getSessionsForTaskSync(session.taskId!).find((s) => s.claudeSessionId === session.claudeSessionId)?.statusRevision === updated.statusRevision,
        })
      }

      log.session.info('session reconciler: marked zombie session stopped', {
        sessionId: session.claudeSessionId,
        taskId: session.taskId || '(none)',
        hadPid: session.pid != null,
      })
    } catch (err) {
      log.session.warn('session reconciler: failed to reconcile session', {
        sessionId: session.claudeSessionId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  log.session.info('session reconciler: done', {
    reconciled,
    reconnectable: reconnectable.length,
    dead: dead.length,
    total: zombieCandidates.length,
  })

  return { reconciled, reconnectable, dead }
}

/**
 * Made by this server run: the record was created at or after `since`. Only the creation time: a
 * boot step may touch an older record's status, and that must not hide a real zombie.
 */
function madeThisRun(s: Pick<SessionRecord, 'startedAt'>, since: string | undefined): boolean {
  return !!since && !!s.startedAt && s.startedAt >= since
}
