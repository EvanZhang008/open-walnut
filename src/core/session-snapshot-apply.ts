/**
 * session-snapshot-apply — the C2 walnut projection layer
 * (docs/plan/session-snapshot-source-of-truth.md §5).
 *
 * The daemon folds each session's stream file into an authoritative
 * SessionSnapshot (C1) and delivers it by push (on change) + pull (30s tick,
 * reconnect). This module is the SINGLE reducer from snapshot → session record:
 * a pure projection function plus an idempotent, v-gated apply.
 *
 * Modes (WALNUT_SNAPSHOT_STATUS, read once at init via session-snapshot-gate):
 *   off     — nothing runs.
 *   shadow  — projections computed, divergences logged, records untouched.
 *   enforce — applySnapshot is the sole writer for daemon-backed native
 *             sessions; legacy category-① writers are stripped at the
 *             session-tracker choke point (see session-snapshot-gate.ts).
 *
 * Intake gates (RSM push handler / health-monitor pull / reconnect pull) only
 * feed sessions whose host advertises 'snapshot-v1' — uncovered sessions keep
 * the legacy writers, which IS the version-skew fallback.
 *
 * TWO ordering coordinates, deliberately different granularity:
 *   appliedV       (in-memory, session-snapshot-gate registry) — highest v seen
 *                  this PROCESS lifetime. Advances on every accepted snapshot,
 *                  including mid-turn 'running' ones. The fine-grained gate.
 *   consumedOffset (durable, on the record) — a TURN-END byte position only.
 *                  Adopted exclusively from settled/dead snapshots (see
 *                  `adoptWatermark` below). The coarse, restart-surviving floor.
 */

import { judgeOf } from './sessions/judge-of.js'
import { isWakeupArmed, type SessionSnapshot } from '../providers/daemon-fold.js'
import type { ProcessStatus, SessionRecord } from './types.js'
import { log } from '../logging/index.js'
import { bus, EventNames } from './event-bus.js'
import {
  getSnapshotStatusMode,
  markSnapshotCovered,
  unmarkSnapshotCovered,
  getAppliedV,
  putBoundedEntry,
  SNAPSHOT_REGISTRY_CAP,
  takeSuppressedErrorReason,
  clearSuppressedErrorReason,
  _clearSnapshotRegistryForTests,
} from './session-snapshot-gate.js'
import { assertsHostUnreachable } from './session-error-kind.js'
import { engineCaps } from './agents/engine-registry.js'
import { outlivingOf } from './sessions/outliving-work.js'
import { execHostOf } from './sessions/session-row-owner.js'
import { sameStreamEpoch } from '../providers/stream-epoch-core.js'
import { phaseTimeOf } from './task-field-times.js'

// Re-export the gate surface so consumers can treat this module as the C2
// entry point (the gate stays import-free for session-tracker's sake).
export {
  getSnapshotStatusMode,
  setSnapshotModeForTests,
  markSnapshotCovered,
  isSnapshotCovered,
  getAppliedV,
  getSuppressedStatusWriteCount,
  isLegacyGatedStatusWrite,
  isUnstampedStatusWrite,
  LEGACY_GATED_STATUS_PAIRS,
  _resetSnapshotGateForTests,
  _snapshotRegistrySizeForTests,
  type SnapshotStatusMode,
} from './session-snapshot-gate.js'

export interface ApplyOutcome {
  outcome: 'disabled' | 'no-record' | 'excluded' | 'stale' | 'noop' | 'shadow' | 'applied' | 'skipped' | 'error'
  /** shadow mode: projection !== record.process_status */
  diverged?: boolean
  projected?: ProcessStatus
  reason?: string
}

/**
 * Pure projection: SessionSnapshot → the 4-value frozen ProcessStatus enum.
 * Contract §5 order — dead first, waiting/turnActive map to running ('waiting'
 * stays display-layer), a trailing error result surfaces as 'error', else idle.
 */
export function projectProcessStatus(s: SessionSnapshot, nowMs?: number): ProcessStatus {
  if (s.cliState === 'dead') {
    return s.lastResult?.isError || (s.exitCode ?? 0) !== 0 ? 'error' : 'stopped'
  }
  if (s.cliState === 'waiting') return 'running' // paused mid-turn on a prompt
  if (s.turnActive) return 'running'
  // A detached (run_in_background) task is real work in flight even though the
  // CLI's turn ended around it — the session IS running, because
  // an idle badge over a live background command would misreport it.
  // Checked before the error branch: an errored turn whose background command
  // keeps working is still working; the error re-surfaces at drain. Absent
  // field (pre-field daemon) = 0 = old behavior.
  if ((s.detachedBgCount ?? 0) > 0) return 'running'
  // An armed ScheduleWakeup follows the same rule, third leg (a self-managed
  // watch loop must not show Idle between ticks):
  // the model ended its turn ONLY to be re-invoked by
  // the timer, so the session is still on the job. Time-driven — an expired,
  // un-renewed wakeup reads as disarmed on the next projection (the 30s pull
  // lane re-projects even without new bytes). Same before-error placement as
  // detached work.
  if (isWakeupArmed(s.wakeupAt, nowMs)) return 'running'
  if (s.lastResult?.isError) return 'error' // matches reconcileProcessStatus target semantics
  return 'idle'
}

/**
 * The last turn ran to its end. A process that ends right behind its turn writes the result as its last line
 * and never says that it is idle, so the fold of its stream still holds the turn open: that turn is over too.
 */
const turnOver = (s: SessionSnapshot): boolean => !s.turnActive || (s.cliState === 'dead' && s.lastResult?.endOffset === s.v)

const TERMINAL: ReadonlySet<ProcessStatus> = new Set<ProcessStatus>(['stopped', 'error'])

/**
 * How long a record may read running with no stream byte past its turn-end watermark before a
 * settled snapshot at that watermark ends it (the equal-v rule's exception). A line written to a CLI
 * moves v past the watermark at once (the daemon's walnut-injected marker, daemon-core.ts; a line
 * over the pipe's buffer within FIFO_BOOT_WRITE_DEADLINE_MS, 2 minutes), so a running that stood
 * this long at the watermark with every snapshot settled is not a turn.
 */
export const RUNNING_UNBACKED_MS = 5 * 60_000

/** Per session: the v at which a settled snapshot was first refused against a running record, and when. */
const unbackedSince = new Map<string, { v: number; at: number }>()

/**
 * When a settled snapshot at `v` was first seen refused against a running record of `sessionId`
 * (kept while v and the running stand; any other v, or a record not running, starts over), so the
 * exception counts the time with no byte past the watermark, not the age of the running write.
 */
function noteUnbacked(sessionId: string, v: number, running: boolean, nowMs: number): number | undefined {
  if (!running) { unbackedSince.delete(sessionId); return undefined }
  const seen = unbackedSince.get(sessionId)
  if (seen?.v === v) return seen.at
  putBoundedEntry(unbackedSince, sessionId, { v, at: nowMs }, SNAPSHOT_REGISTRY_CAP)
  return nowMs
}

/**
 * A running record a settled snapshot at its own turn-end watermark may end: written at least
 * RUNNING_UNBACKED_MS ago, refused at that same v for as long (`since`, noteUnbacked), and no work
 * of the live runner's outlives its turn (a background command, a subagent, a team, a wakeup: the
 * runner's running stands for it even where the daemon's fold disagrees). 2026-12-15, a host-run
 * session: the host replayed two turns that had ended while nothing read the CLI;
 * the replayed turn start wrote running (message_sent passes the gate), the replayed end's idle was
 * the gate's to drop, and the runner a restart attached adopted running from the row, so the row read
 * running for 3 h 45 min and a held note waited past its 15 minutes. Pure.
 */
export function runningUnbacked(
  rec: Pick<SessionRecord, 'process_status' | 'last_status_change'>, nowMs: number,
  o: { since?: number; runnerWork?: number } = {},
): boolean {
  if (rec.process_status !== 'running' || (o.runnerWork ?? 0) > 0) return false
  if (o.since !== undefined && nowMs - o.since < RUNNING_UNBACKED_MS) return false
  const at = Date.parse(rec.last_status_change ?? '')
  return Number.isFinite(at) && nowMs - at >= RUNNING_UNBACKED_MS
}

/**
 * True when the snapshot's status evidence does NOT come from stream bytes:
 * process liveness (`dead`) and an intercepted permission control request
 * (`waiting`) both reach the daemon out-of-band and can therefore be genuinely
 * NEW information at an unchanged `v`. Everything else is derived purely from
 * folded lines, so "same v" means "same evidence".
 */
function isOutOfBandEvidence(s: SessionSnapshot): boolean {
  return s.cliState === 'dead' || s.cliState === 'waiting'
}

/**
 * True when this snapshot may advance the record's durable `consumedOffset`.
 *
 * `consumedOffset` is contractually a TURN-END byte position (see
 * ClaudeCodeSession._advanceConsumedOffset): `foldSessionTail` synthesizes its
 * whale-turn anchor AT that offset, and the live/replay guards treat
 * `v <= consumedOffset` as "already fully processed". Adopting a MID-TURN
 * running snapshot's v would plant the synthetic anchor inside an open turn and
 * make the next real result look like a replay (C15). So the watermark moves for
 * exactly two shapes:
 *   - a DEAD process: nothing can append to the stream any more, so wherever the
 *     fold stopped IS the end (this holds even with turnActive true — killed
 *     mid-turn);
 *   - a SETTLED fold: result + trailing idle + no gating work.
 * Everything else — running, and notably `waiting` — writes `process_status`
 * alone and relies on the in-memory appliedV watermark for ordering within the
 * process lifetime. `waiting` is excluded even when `turnActive` is false: that
 * combination is the post-settle permission race (a FIFO-delivered message
 * starts a turn whose first stream line is not written yet, and its first tool
 * asks for permission), i.e. a turn that is very much still coming — adopting
 * its v would suppress that turn's real result as a replay.
 */
function adoptsWatermark(s: SessionSnapshot): boolean {
  if (s.cliState === 'dead') return true
  if (s.cliState === 'waiting') return false
  return s.turnActive === false
}

/**
 * The drain of a session's background work that ran on after its turn (a background command or
 * subagent: sessions/outliving-work.ts) is no turn end by itself: the CLI runs a follow-up turn for
 * the task's notification right after it. 2026-11-03: a worker's
 * background subagent ended, the stream said "no background tasks" about 0.1 s before the follow-up
 * turn started, that snapshot settled the turn, the task was handed back and its lead read
 * "stopped without completing its task" while the session went on working. Such a settle waits
 * DRAIN_FOLLOWUP_GRACE_MS: any newer snapshot replaces it, and only a quiet one settles.
 */
export const DRAIN_FOLLOWUP_GRACE_MS = 8_000
/** Per session: whether its last applied snapshot had background work running on after its turn, and its last result's end. */
const lastOutliving = new Map<string, { outliving: boolean; resultEnd: number | null }>()
const drainTimers = new Map<string, { v: number; timer: ReturnType<typeof setTimeout> }>()

function clearDrainTimer(sessionId: string): void {
  const pending = drainTimers.get(sessionId)
  if (pending) clearTimeout(pending.timer)
  drainTimers.delete(sessionId)
}

/** Test isolation for the per-session v watermarks + divergence rate limiter. */
export function _resetSnapshotApplyForTests(): void {
  for (const sid of [...drainTimers.keys()]) clearDrainTimer(sid)
  lastOutliving.clear()
  unbackedSince.clear()
  divergenceState.clear()
  divergenceWarnTotal = 0
  divergenceSeenTotal = 0
  // The v watermarks live in the gate registry (ONE bounded map for coverage +
  // appliedV); clearing it is what "walnut restarted" means for this layer.
  _clearSnapshotRegistryForTests()
}

/** Hard exclusions per contract §5 step 4 — these session classes are C3+. */
function isExcluded(record: SessionRecord): string | null {
  // Engine-shaped exclusion, not a vendor one: ACP engines project state from
  // the journal, so there is no snapshot to pull.
  if (!engineCaps(record.engine).snapshotPull) return 'engine-no-snapshot-pull'
  if (record.provider === 'embedded' || record.provider === 'sdk') return `provider-${record.provider}`
  if (record.status_reason === 'awaiting_spawn') return 'awaiting-spawn'
  return null
}

// ── shadow divergence log rate limiting (C28) ────────────────────────────────
// A persistent divergence is re-observed on EVERY push AND every 30s pull, and
// the whole point of shadow mode is to run for days. Unrate-limited that is a
// log storm (and the storm hides the interesting transitions). Per sid: warn on
// the FIRST sighting and on every change of the (projected, actual) pair, then
// at most once per 10 minutes carrying the accumulated count.
const DIVERGENCE_WARN_INTERVAL_MS = 10 * 60 * 1000
interface DivergenceState { pair: string; lastWarnAt: number; sinceLastWarn: number; total: number }
const divergenceState = new Map<string, DivergenceState>()
let divergenceWarnTotal = 0
let divergenceSeenTotal = 0

/** Divergence counters — exported so tests can assert the rate limiter counts
 *  everything it suppresses (`seen` grows while `warned` does not). */
export function getDivergenceCounters(): { seen: number; warned: number } {
  return { seen: divergenceSeenTotal, warned: divergenceWarnTotal }
}

/**
 * Decide whether this divergence sighting should be logged, and with what
 * accumulated count. Always counts.
 */
function shouldWarnDivergence(
  sessionId: string,
  pair: string,
  now: number,
): { warn: boolean; count: number; suppressed: number } {
  divergenceSeenTotal++
  const prev = divergenceState.get(sessionId)
  if (!prev || prev.pair !== pair) {
    const next: DivergenceState = { pair, lastWarnAt: now, sinceLastWarn: 0, total: (prev?.total ?? 0) + 1 }
    putBoundedEntry(divergenceState, sessionId, next, SNAPSHOT_REGISTRY_CAP)
    divergenceWarnTotal++
    return { warn: true, count: next.total, suppressed: 0 }
  }
  prev.total++
  if (now - prev.lastWarnAt >= DIVERGENCE_WARN_INTERVAL_MS) {
    const suppressed = prev.sinceLastWarn
    prev.lastWarnAt = now
    prev.sinceLastWarn = 0
    divergenceWarnTotal++
    return { warn: true, count: prev.total, suppressed }
  }
  prev.sinceLastWarn++
  return { warn: false, count: prev.total, suppressed: prev.sinceLastWarn }
}

/**
 * A stop that still waits for its host holds the session's hand-back: what it ends is not over yet. One that
 * was carried out stays on the record as the fence of later messages, and says nothing of the turns since.
 */
export const stopWaits = (record: Pick<SessionRecord, 'stopRequest'>): boolean => record.stopRequest?.state === 'pending'

export function settledPhaseCutoff(record: SessionRecord): string {
  let cutoff = record.last_status_change ?? ''
  for (const entry of record.status_history ?? []) {
    if (entry.process_status === 'running') break
    if (Date.parse(entry.timestamp) < Date.parse(cutoff)) cutoff = entry.timestamp
  }
  return cutoff
}

export async function captureSnapshotReadGuard(sessionId: string): Promise<(current: Readonly<SessionRecord>) => boolean> {
  const { getSessionByClaudeId } = await import('./session-tracker.js')
  const { sessionRunner } = await import('../providers/claude-code-session.js')
  const record = await getSessionByClaudeId(sessionId)
  const revision = record?.statusRevision
  const epoch = record?.streamEpoch
  const pid = record?.pid
  const live = sessionRunner.findSessionByClaudeId(sessionId)
  const turn = live?.turnGen
  return (current) => !!record && !current.archived
    && current.statusRevision === revision
    && sameStreamEpoch(current.streamEpoch, epoch)
    && current.pid === pid
    && sessionRunner.findSessionByClaudeId(sessionId) === live
    && live?.turnGen === turn
}

/** The snapshot's cron arm to the runner session of its sid, kept for it when its attach has not registered it yet (SessionRunner.applySnapshotCron). Never throws. */
export async function applySnapshotCron(sessionId: string, snapshot: SessionSnapshot): Promise<void> {
  if (!snapshot || typeof snapshot !== 'object') return
  try {
    const { sessionRunner } = await import('../providers/claude-code-session.js')
    sessionRunner.applySnapshotCron(sessionId, snapshot)
  } catch (err) {
    log.session.debug('applySnapshot: cron arm not applied', { sessionId, error: err instanceof Error ? err.message : String(err) })
  }
}

export async function applySnapshot(
  sessionId: string,
  snapshot: SessionSnapshot,
  source: string,
  canRecoverConnection?: (current: Readonly<SessionRecord>) => boolean,
  opts?: { afterDrainGrace?: boolean },
): Promise<ApplyOutcome> {
  // The cron arm first, whatever the status mode and whatever is excluded below: the daemon's
  // full-file fold is the cron authority (walnut's attach fold reads only the stream's tail), and
  // a push comes only when something changed, so every snapshot that arrives (a push, the 30 s
  // pull, a reconnect's pull) carries it to the runner. 2026-12-14: only pushes did, so after a
  // restart a session's live loop went unseen until its next change, and the idle reap ended it.
  await applySnapshotCron(sessionId, snapshot)
  // Stream offsets cannot order every state change; see docs/decision/task-session-status.md.
  const mode = getSnapshotStatusMode()
  if (mode === 'off') return { outcome: 'disabled' }
  // A session its host runs and judges: the host applies its own snapshots (sessions/judge-of.ts).
  if (judgeOf(sessionId) === 'host') return { outcome: 'excluded', reason: 'host-judged' }
  if (!snapshot || typeof snapshot.v !== 'number' || !Number.isFinite(snapshot.v)) {
    return { outcome: 'error', reason: 'malformed-snapshot' }
  }

  const {
    getSessionByClaudeId,
    getSessionByClaudeIdSync,
    updateSessionRecordConditionally,
    emitSessionStatusChanged,
  } = await import('./session-tracker.js')

  const { sessionRunner } = await import('../providers/claude-code-session.js')
  const observedLive = sessionRunner.findSessionByClaudeId(sessionId)
  const observedTurn = observedLive?.turnGen
  const sameTurn = () => {
    const live = sessionRunner.findSessionByClaudeId(sessionId)
    return live === observedLive && live?.turnGen === observedTurn
  }
  const runnerEndedTurnAt = (v: number) => {
    const live = sessionRunner.findSessionByClaudeId(sessionId)
    return !!live && sameTurn() && live.consumedOffset === v
      && live.processStatus === 'idle' && !live.hasPendingPermission
  }
  const record = await getSessionByClaudeId(sessionId)
  if (!record) return { outcome: 'no-record' }

  const excluded = isExcluded(record)
  if (excluded) return { outcome: 'excluded', reason: excluded }

  const projected = projectProcessStatus(snapshot)
  const actual = record.process_status

  // ── Stream-file epoch: detect "the file was recreated" ────────────────────
  // v is a byte offset INTO ONE FILE INCARNATION. When the file is recreated
  // (reboot wiped /tmp, fresh same-sid spawn), offsets restart at 0 while the
  // record still holds the previous incarnation's watermark — without this, the
  // v-gate below silently vetoes EVERY snapshot of the new file forever
  // (incident ab0001cd: 85 MB stale watermark vs a 16 MB successor file; the
  // record showed Running for a CLI that had been idle for a day, and not one
  // divergence line was logged because the drop happened before the compare).
  // A changed epoch invalidates BOTH coordinates: the in-memory appliedV and
  // the durable consumedOffset. The reset is epoch-gated in the tracker's
  // arbitration (see applyUpdateToSession), so this is the sanctioned path.
  const bothEpochsDiffer = typeof snapshot.streamEpoch === 'string' && snapshot.streamEpoch.length > 0
    && typeof record.streamEpoch === 'string' && record.streamEpoch.length > 0
    && !sameStreamEpoch(snapshot.streamEpoch, record.streamEpoch)
  // EPOCH-LESS RECORD + PROVABLY-STALE WATERMARK (incident ab0018cd): records
  // that predate epoch stamping have streamEpoch NULL, so the two-sided compare
  // above can never fire — and stamping only happens on an enforce WRITE, which
  // the v-gate below blocks because the stale watermark IS the gate. Chicken
  // and egg: such a record is permanently immune to the snapshot channel while
  // its live guards suppress every real result ("finished but still Running").
  // The proof staleness needs no epoch pair: a settled/dead snapshot's v is the
  // fold's EOF position, and a consumed line-end offset can never exceed the
  // EOF of the append-only file it was measured in (same argument as
  // isStaleWatermark / the spawn-path guard). `waiting` is excluded for the
  // same reason adoptsWatermark excludes it (v may predate an opening turn).
  const settledOrDead = snapshot.cliState === 'dead'
    || (snapshot.cliState !== 'waiting' && snapshot.turnActive === false)
  const epochlessStaleWatermark = !bothEpochsDiffer
    && typeof snapshot.streamEpoch === 'string' && snapshot.streamEpoch.length > 0
    && !record.streamEpoch
    && typeof record.consumedOffset === 'number'
    && settledOrDead && record.consumedOffset > snapshot.v
  const epochChanged = bothEpochsDiffer || epochlessStaleWatermark
  if (epochChanged) {
    log.session.warn('snapshot stream-epoch changed — resetting watermarks', {
      sessionId, prevEpoch: record.streamEpoch, nextEpoch: snapshot.streamEpoch,
      staleConsumedOffset: record.consumedOffset ?? null, snapshotV: snapshot.v,
      mode, source,
    })
    // In-memory gate: forget the old incarnation's appliedV in every mode —
    // shadow's divergence compare below must not be starved by a dead file's
    // coordinates. Coverage re-marks right after via markSnapshotCovered.
    unmarkSnapshotCovered(sessionId)
  }
  // First sight of an epoch (record has none yet): stamp it. Harmless in
  // shadow? No — stamping requires a record write, which shadow must not do.
  // So epoch stamping happens only on enforce-mode writes below; shadow relies
  // on the in-memory reset above within each process lifetime.

  // ── Terminal INTENT outranks snapshot labeling (C4) ───────────────────────
  // The user clicked Stop: walnut records ('user','user_stopped','stopped') and
  // kills the CLI. The reap produces a death snapshot whose v is BEYOND the
  // record's watermark and whose exitCode is non-zero (no clean result line), so
  // a v-only gate lets it through and the record flips 'stopped' → 'error' — the
  // user is shown a failure for an action they deliberately took.
  //
  // Rule: when the record's terminal state was written BY THE USER, a snapshot
  // that ALSO projects terminal ({stopped, error}) carries no decision, only a
  // label — the user's label wins, regardless of v. Only a projection that
  // contradicts the terminal verdict (running/idle, i.e. "the stop did not
  // take") may supersede it, and only with evidence beyond the watermark.
  //
  // Teardowns WALNUT requested are the same shape with a different author:
  // completing a task SIGINTs its sessions after stamping
  // ('system','expected_teardown','stopped'). The kill can land mid-turn (a
  // session that completes its OWN task dies while its tool call is still
  // running), so the death snapshot has no clean result tail and projects
  // 'error' — and the record flipped stopped → red Error for a session that
  // did exactly what it was told (2026-08-23, compare-task session). Same
  // rule: an intentional terminal label is a decision; the corpse's label is
  // not.
  const intentionalTerminal = record.status_changed_by === 'user'
    || (record.status_changed_by === 'system' && record.status_reason === 'expected_teardown')
  if (intentionalTerminal && TERMINAL.has(actual)) {
    if (TERMINAL.has(projected)) {
      return { outcome: 'skipped', reason: 'user-terminal-intent' }
    }
    // The beyond-watermark requirement only makes sense within one incarnation;
    // a new file's evidence is all "beyond" the dead file's watermark.
    if (!epochChanged && snapshot.v <= (record.consumedOffset ?? 0)) {
      return { outcome: 'skipped', reason: 'user-terminal-intent' }
    }
  }

  // ── v-gate (in-memory appliedV, floored by the durable watermark) ─────────
  // The durable turn-END watermark is ALWAYS a valid floor (it can even lead
  // appliedV: the runner's own _advanceConsumedOffset writes it without a
  // status, so that patch is never gated), and on first sight this process
  // lifetime it is the only floor we have. Deliberately NOT written back on a
  // stale drop — a stale snapshot is not evidence, so it must not grant
  // coverage either (coverage and appliedV are the same registry entry now; see
  // session-snapshot-gate.ts).
  // EPOCH EXCEPTION: a changed epoch means both floors are coordinates in a
  // DEAD file — comparing the new file's v against them is meaningless, so the
  // gate collapses to 0 (appliedV was already cleared above).
  const gate = epochChanged ? 0 : Math.max(
    getAppliedV(sessionId) ?? 0,
    typeof record.consumedOffset === 'number' ? record.consumedOffset : 0,
  )
  if (snapshot.v < gate) return { outcome: 'stale' }

  const connectionError = (current: Readonly<SessionRecord>) => current.process_status === 'error'
    && current.status_reason === 'remote_unreachable' && current.errorKind !== 'terminal'
    && current.status_changed_by !== 'user' && current.status_changed_by !== 'snapshot'
  if (connectionError(record) && canRecoverConnection && !canRecoverConnection(record)) {
    return { outcome: 'skipped', reason: 'connection-read-superseded', projected }
  }
  const recoveringConnection = connectionError(record) && canRecoverConnection?.(record) === true
  if (snapshot.cliState !== 'dead' && snapshot.v === gate && record.pid == null
    && record.status_reason === 'daemon_reported_exit') return { outcome: 'skipped', reason: 'confirmed-death' }
  const pidChanged = snapshot.cliState === 'dead' ? record.pid != null
    : projected === 'error' && snapshot.pid != null && snapshot.pid !== record.pid
  const duplicate = snapshot.v === gate && projected === actual && !recoveringConnection && !pidChanged

  // ── Drain grace: the last background task ended, the follow-up turn has not started yet ──
  // Only background work: its end is announced in the stream before the CLI's follow-up turn. A
  // wakeup ends by firing (new bytes, a new turn) or by expiring at an unchanged v, a team never
  // kept the projection running, and a /loop's fires are turns of their own.
  const outlivingNow = outlivingOf({ detachedBgCount: snapshot.detachedBgCount }).includes('background')
  const resultEnd = snapshot.lastResult?.endOffset ?? null
  if (drainTimers.get(sessionId)?.v !== snapshot.v) clearDrainTimer(sessionId)
  const prevOutliving = lastOutliving.get(sessionId)
  if (mode === 'enforce' && !opts?.afterDrainGrace && !epochChanged && !recoveringConnection
    && prevOutliving?.outliving && !outlivingNow && prevOutliving.resultEnd === resultEnd
    && actual === 'running' && (projected === 'idle' || projected === 'error')
    && snapshot.cliState === 'idle' && !snapshot.turnActive) {
    if (!drainTimers.has(sessionId)) {
      const timer = setTimeout(() => {
        drainTimers.delete(sessionId)
        void applySnapshot(sessionId, snapshot, `${source}:drain-grace`, canRecoverConnection, { afterDrainGrace: true })
          .catch((err) => log.session.warn('drain-grace snapshot apply failed', { sessionId, error: String(err) }))
      }, DRAIN_FOLLOWUP_GRACE_MS)
      timer.unref?.()
      drainTimers.set(sessionId, { v: snapshot.v, timer })
      log.session.info('own work after the turn drained: waiting for the follow-up turn before settling', {
        sessionId, v: snapshot.v, source, graceMs: DRAIN_FOLLOWUP_GRACE_MS,
      })
    }
    return { outcome: 'skipped', reason: 'drain-grace', projected }
  }
  putBoundedEntry(lastOutliving, sessionId, { outliving: outlivingNow, resultEnd }, SNAPSHOT_REGISTRY_CAP)

  // From here the snapshot is live evidence for this session: it is covered.
  markSnapshotCovered(sessionId, snapshot.v)

  if (mode === 'shadow') {
    if (duplicate) return { outcome: 'noop', projected }
    const diverged = projected !== actual
    if (diverged) {
      const { warn, count, suppressed } = shouldWarnDivergence(
        sessionId, `${projected}<-${actual}`, Date.now(),
      )
      if (warn) {
        log.session.warn('snapshot-shadow divergence', {
          sessionId,
          projected,
          actual,
          v: snapshot.v,
          consumedOffset: record.consumedOffset ?? null,
          snapshotCliState: snapshot.cliState,
          turnActive: snapshot.turnActive,
          statusReason: record.status_reason ?? null,
          changedBy: record.status_changed_by ?? null,
          source,
          divergenceCount: count,
          ...(suppressed > 0 ? { suppressedSinceLastLog: suppressed } : {}),
        })
      }
    }
    return { outcome: 'shadow', diverged, projected }
  }

  // A restart killed it (sessions/restart-death.ts): restart recovery takes the
  // loss on before this apply writes the death, so the hand-backs below are held
  // and the classification reads the phase the work died in (2026-11-04).
  if (snapshot.cliState === 'dead' && TERMINAL.has(projected)) {
    const { noteRestartDeath } = await import('./sessions/restart-death.js')
    let daemonStartedAt: number | null = null
    if (source !== 'reconnect-pull') {
      const { getPooledSnapshotConnection } = await import('../providers/daemon-connection.js')
      daemonStartedAt = getPooledSnapshotConnection(execHostOf(record))?.daemonStartedAt ?? null
    }
    await noteRestartDeath(record, source === 'reconnect-pull' ? 'reconnect' : 'report', `snapshot-apply:${source}`, daemonStartedAt)
  }

  // A turn that failed while its host was out of contact, in a process that lived through it: its
  // event reached nobody, so the wait that continues it opens here, before the end is written.
  let unheardError: string | null = null
  if (projected === 'error' && snapshot.cliState !== 'dead' && (actual === 'running' || recoveringConnection)) {
    // Reading its words takes a moment: a newer state applied meanwhile is the one that stands.
    const overtaken = (): boolean => (getAppliedV(sessionId) ?? 0) > snapshot.v
    const { continueUnheardFailure } = await import('./sessions/unheard-failed-turn.js')
    unheardError = await continueUnheardFailure(record, snapshot, () => sameTurn() && !overtaken())
    if (overtaken()) return { outcome: 'stale' }
  }

  if (sameTurn()) sessionRunner.findSessionByClaudeId(sessionId)?.setForegroundFromSnapshot?.(snapshot, epochChanged)

  let reconnectActivityCleared = false
  if (!recoveringConnection && record.activity === 'Reconnecting to remote host...') {
    const cleared = await updateSessionRecordConditionally(sessionId, { activity: undefined }, (current) =>
      !current.archived && current.statusRevision === record.statusRevision
      && sameStreamEpoch(current.streamEpoch, record.streamEpoch)
      && current.activity === record.activity
      && getAppliedV(sessionId) === snapshot.v,
    { preserveLastActiveAt: true })
    if (cleared) {
      reconnectActivityCleared = true
      emitSessionStatusChanged(cleared, {}, ['*'], { source: `snapshot:${source}`, urgency: 'urgent' })
    }
  }

  const reconcileRunningPhase = async (): Promise<void> => {
    if (projected !== 'running' || snapshot.cliState === 'waiting' || snapshot.pendingPermission) return
    const current = await getSessionByClaudeId(sessionId)
    if (!current?.taskId || current.process_status !== 'running' || current.pendingPermission
      || (getAppliedV(sessionId) ?? 0) > snapshot.v
      || (current.consumedOffset ?? 0) > snapshot.v) return
    try {
      const { applySessionPhase } = await import('./phase.js')
      await applySessionPhase(current.taskId, 'session:turn-start', `snapshot-apply:${source}`, {
        sessionId,
        shouldApply: () => sameTurn() && getAppliedV(sessionId) === snapshot.v
          && getSessionByClaudeIdSync(sessionId)?.statusRevision === current.statusRevision
          && !sessionRunner.findSessionByClaudeId(sessionId)?.hasPendingPermission
          && projectProcessStatus(snapshot) === 'running',
      })
    } catch (err) {
      log.session.warn('snapshot turn-start phase pullback failed', {
        sessionId, taskId: current.taskId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const settledTurn = ((projected === 'idle' && snapshot.cliState === 'idle' && !snapshot.lastResult?.isError)
    || (TERMINAL.has(projected) && snapshot.cliState === 'dead'))
    && turnOver(snapshot) && !!snapshot.lastResult
    && !snapshot.pendingPermission && snapshot.gatingBgCount === 0
    && (snapshot.detachedBgCount ?? 0) === 0 && !snapshot.teamActive
    && !isWakeupArmed(snapshot.wakeupAt)
  const handbackTask = settledTurn && record.taskId
    ? await import('./task-manager.js').then(({ getTask }) => getTask(record.taskId!)).catch(() => null)
    : null
  let handbackCutoff = new Date().toISOString()
  // 空闲后的进程回收不是新回合，不能覆盖空闲后的人为阶段选择。
  // A stream compaction's copy names the file it replaced (rewrittenFrom,
  // and rewrittenEarlier when it was swapped more than once since this record saw it): the
  // same turns at new offsets, so like a reap it is not a new turn either.
  const sameTurnsRewrite = epochChanged && typeof snapshot.rewrittenFrom === 'string'
    && [snapshot.rewrittenFrom, ...(snapshot.rewrittenEarlier ?? [])].some((e) => sameStreamEpoch(e, record.streamEpoch))
  // A row just adopted (offline-merge/adopted-state.ts) begins as stopped, by nobody's word: this is the first end
  // it hears of, and the phases its task took meanwhile are older than that.
  const firstWord = source === 'adopted' && actual === 'stopped' && !record.status_changed_by && !record.status_reason
  if (!firstWord && (!epochChanged || sameTurnsRewrite) && (actual === 'idle' || TERMINAL.has(actual))) {
    handbackCutoff = settledPhaseCutoff(record)
  }
  const reconcileSettledPhase = async (settled: SessionRecord): Promise<void> => {
    const phaseAt = handbackTask?.phase_changed_at ?? handbackTask?.updated_at
    // Settled again once the companion's journal is read: a phase that brought was made in the absence, and moved here now.
    const phaseMade = source === 'adopted' && handbackTask ? phaseTimeOf(handbackTask) : 0
    // The main agent stays In Progress after a turn; only a session error hands it back (org/main-stays-active.ts).
    const { isMainAgentTask } = await import('./org/main-stays-active.js')
    if (isMainAgentTask(handbackTask) && settled.process_status !== 'error') return
    if (!handbackTask || handbackTask.phase !== 'IN_PROGRESS' || !handbackCutoff || !phaseAt
      || !Number.isFinite(Date.parse(phaseAt)) || !Number.isFinite(Date.parse(handbackCutoff))
      || (phaseMade || Date.parse(phaseAt)) > Date.parse(handbackCutoff)
      || settled.process_status !== projected || settled.status_reason !== 'snapshot_projection'
      || settled.pendingPermission || stopWaits(settled) || settled.consumedOffset !== snapshot.v
      || (duplicate && canRecoverConnection && !canRecoverConnection(settled))) return
    const { withUndeliveredMessageGuard } = await import('./session-message-queue.js')
    const { getSessionsForTaskSync } = await import('./session-tracker.js')
    const { handBackTaskOnSessionEnd } = await import('./phase.js')
    try {
      await withUndeliveredMessageGuard(async (hasUndelivered) => {
        await handBackTaskOnSessionEnd(handbackTask.id, sessionId, `snapshot-apply:${source}`, {
          // A settled turn whose last result is clean: the turn ended, nothing died in it.
          turnEnd: !snapshot.lastResult?.isError,
          shouldApply: (current) => {
            const latest = getSessionsForTaskSync(handbackTask.id).find(member => member.claudeSessionId === sessionId)
            return !!latest && sameTurn() && getAppliedV(sessionId) === snapshot.v
              && latest.statusRevision === settled.statusRevision
              && sameStreamEpoch(latest.streamEpoch, settled.streamEpoch) && latest.process_status === projected
              && (!duplicate || !canRecoverConnection || canRecoverConnection(latest))
              && latest.consumedOffset === snapshot.v
              && !latest.pendingPermission && !stopWaits(latest)
              && !getSessionsForTaskSync(handbackTask.id).some(member =>
                !member.archived && hasUndelivered(member.claudeSessionId))
              && current.phase === handbackTask.phase
              && (current.phase_changed_at ?? current.updated_at) === phaseAt
          },
        })
      })
    } catch (error) {
      log.session.warn('snapshot settled task handback failed', {
        sessionId, taskId: handbackTask.id, error: String(error),
      })
    }
  }

  // The session state has converged, but the task may still have missed its hand-back; a later manual edit must not be overwritten by an old snapshot.
  if (duplicate) {
    await reconcileRunningPhase()
    await reconcileSettledPhase(record)
    return { outcome: reconnectActivityCleared ? 'applied' : 'noop', projected }
  }

  // ── enforce ──
  const adoptWatermark = adoptsWatermark(snapshot)
  const outOfBand = isOutOfBandEvidence(snapshot)
  const now = new Date().toISOString()
  const updates: Record<string, unknown> = {
    process_status: projected,
    last_status_change: now,
    status_reason: snapshot.cliState === 'dead' && projected === 'error' ? 'daemon_reported_exit' : 'snapshot_projection',
    status_changed_by: 'snapshot',
    ...(snapshot.cliState === 'dead' ? { pid: undefined }
      : projected === 'error' && snapshot.pid ? { pid: snapshot.pid } : {}),
  }
  if (recoveringConnection && record.activity === 'Reconnecting to remote host...') updates.activity = undefined
  // Turn-END watermark only (C15) — a mid-turn 'running' projection writes the
  // status WITHOUT touching consumedOffset.
  if (adoptWatermark) updates.consumedOffset = snapshot.v
  // Stamp/refresh the file identity alongside anything that references its
  // coordinate space. On an epoch CHANGE the watermark must move to the new
  // file even mid-turn (v=0 floor beats a dead file's 85 MB watermark): the
  // tracker's arbitration accepts the pair (streamEpoch change + offset) as
  // the sanctioned reset. First-sight stamping rides adoptWatermark writes.
  // The same file under a new st.dev (a reboot) is restamped too, never reset:
  // an older host's Walnut server compares the whole string (stream-epoch-core.ts).
  if (typeof snapshot.streamEpoch === 'string' && snapshot.streamEpoch.length > 0
    && (epochChanged || adoptWatermark || !record.streamEpoch
      || snapshot.streamEpoch !== record.streamEpoch)) { // raw-epoch-ok: a restamp, never a reset
    updates.streamEpoch = snapshot.streamEpoch
    if (epochChanged && !adoptWatermark) updates.consumedOffset = 0
    // The follow-up-said mark is a line of the same dead file: it goes with the watermark.
    if (epochChanged && record.followupSaidV !== undefined) updates.followupSaidV = undefined
  }
  // A stream compaction's copy changes no state: write only the new file's
  // coordinates, so a stopped session does not look newly active and keeps
  // its error text (an idle reap's "Auto-stopped" and its TERMINAL kind).
  const rewriteOnly = sameTurnsRewrite && projected === actual
  // Clear stale error text on any non-error convergence; on 'error' adopt the
  // diagnosis from the legacy writer the gate just dropped (the snapshot itself
  // has no text to offer, and it is not allowed to invent one).
  //
  // Without this hand-off the record lands `errorMessage: null`, which the UI
  // renders as a bare red "Error" and which BOTH recovery paths read as
  // "unexplained user-visible error → leave it alone" — the session then never
  // comes back, even after the host does (inc-1787439819342, 51 sessions).
  if (rewriteOnly) {
    // Same episode, new file: the text on the record still describes it.
  } else if (projected !== 'error') {
    // Stale text always goes: whatever was there described an older episode.
    updates.errorMessage = undefined
    updates.errorKind = undefined
    // But a TERMINAL projection still deserves a cause. The writer that knew
    // why — the idle reaper's ('health-monitor','idle_timeout') + "No output for
    // N min" — is category-① and was dropped whole, so its explanation is only
    // in the stash. Adopting it is what makes the calm "Auto-stopped after N min
    // idle" banner possible; without it a routine reclamation rendered as a
    // cause-less stop (and, once the exit code was also mis-read, as a red
    // "Session ended unexpectedly"). A LIVE projection deliberately adopts
    // nothing: the session is running, so any explanation is by definition past.
    const stashedStop = projected === 'stopped' ? takeSuppressedErrorReason(sessionId) : null
    if (stashedStop?.message) {
      updates.errorMessage = stashedStop.message
      // Keep the kind too: 'idle_timeout' classifies TERMINAL, which is exactly
      // what stops the re-examination lane from re-probing a settled stop.
      if (stashedStop.kind) updates.errorKind = stashedStop.kind
      log.session.info('snapshot projection adopted suppressed stop reason', {
        sessionId, suppressedReason: stashedStop.reason,
        kind: stashedStop.kind ?? null, projected, source,
      })
    } else {
      clearSuppressedErrorReason(sessionId)
    }
  } else {
    // This snapshot IS proof of contact with the host: the fold reached us over a
    // live daemon connection. So a diagnosis claiming that host is unreachable is
    // disproven, and must not ride along on the record just because the new
    // projection also happens to be 'error' (a crashed CLI on a healthy host).
    // Dropping it is the whole point — a confident wrong answer is worse than
    // none, and the UI already has a no-cause-recorded fallback. errorKind is
    // left alone: recoverability is a separate question from what to display.
    let droppedDisproven = false
    if (assertsHostUnreachable(record)) {
      updates.errorMessage = undefined
      droppedDisproven = true
      log.session.info('snapshot projection dropped disproven unreachability diagnosis', {
        sessionId, priorReason: record.status_reason ?? null, projected, source,
      })
    }
    const stashed = takeSuppressedErrorReason(sessionId)
    if (stashed && (!recoveringConnection || stashed.reason !== 'remote_unreachable')) {
      // Only fill a BLANK message — a real message already on the record came
      // from a writer with first-hand knowledge and outranks a stash. A message
      // just dropped above counts as blank: it was disproven, not merely old.
      // (`updates.errorMessage === undefined` cannot stand in for that check —
      // an absent key reads undefined too, which would let a stash overwrite a
      // perfectly good first-hand message.)
      if ((!record.errorMessage || droppedDisproven) && stashed.message) updates.errorMessage = stashed.message
      if (!record.errorKind && stashed.kind) updates.errorKind = stashed.kind
      log.session.info('snapshot projection adopted suppressed error reason', {
        sessionId,
        suppressedReason: stashed.reason,
        kind: stashed.kind ?? null,
        filledMessage: updates.errorMessage !== undefined,
      })
    }
    if (unheardError && !updates.errorMessage && (!record.errorMessage || droppedDisproven)) updates.errorMessage = unheardError
  }

  if (rewriteOnly) {
    for (const k of ['process_status', 'last_status_change', 'status_reason', 'status_changed_by', 'pid']) delete updates[k]
  }

  // The time this v has stood refused against a running record (the equal-v exception's clock).
  const unbackedAt = noteUnbacked(sessionId, snapshot.v, mode === 'enforce' && projected === 'idle'
    && record.process_status === 'running' && snapshot.v === gate, Date.now())
  const runnerWork = (): number => {
    const live = sessionRunner.findSessionByClaudeId(sessionId) as { outlivingWork?: readonly unknown[] } | undefined
    return live?.outlivingWork?.length ?? 0
  }
  let statusChanged = false
  // An idle session whose stream only gained lines (a side question's own, a tool server that came back
  // after a restart) changed no status: its time stays. Dated anew, the row looked like a new turn's end,
  // so its status was asked for again and stored over what the task had set itself (2026-12-25: 252 of
  // 443 such asks in two days came with no turn since). A result past the watermark is a turn that ended
  // unheard (this server was down): that one is dated.
  const noTurnEnded = (current: SessionRecord): boolean => projected === 'idle' && current.process_status === 'idle'
    && !epochChanged && !recoveringConnection && !!snapshot.lastResult && typeof current.consumedOffset === 'number'
    && snapshot.lastResult.endOffset <= current.consumedOffset
  const patch = updates as Partial<SessionRecord>
  const { last_status_change: _dated, ...undated } = patch
  const updated = await updateSessionRecordConditionally(
    sessionId,
    (current) => (noTurnEnded(current) ? undated : patch),
    (current) => {
      if (!sameTurn() || current.archived) return false
      if (recoveringConnection && (!connectionError(current) || !canRecoverConnection?.(current)
        || (getAppliedV(sessionId) ?? 0) > snapshot.v)) return false
      statusChanged = current.process_status !== projected
      // Re-checked UNDER the tracker's write lock — the check-then-act above
      // spans awaits, so this is the only place the decision is atomic (C5).
      const currentOffset = typeof current.consumedOffset === 'number' ? current.consumedOffset : -1

      // EPOCH RESET: the stored offset is a dead file's coordinate — none of
      // the same-incarnation ordering rules below apply. Recheck the change
      // under the lock (a concurrent applier may have already stamped it).
      if (epochChanged) {
        return typeof current.streamEpoch !== 'string'
          || !sameStreamEpoch(current.streamEpoch, snapshot.streamEpoch)
          || current.process_status !== projected
      }

      // (1) MONOTONICITY: refuse a snapshot that predates the durable turn-END
      // watermark. Without this the write predicate never REQUIRED v to move
      // forward, so a lower-v snapshot racing in could overwrite a newer
      // projection (the old predicate's `||` made a mere status difference
      // sufficient).
      if (currentOffset > snapshot.v) return false
      if (snapshot.cliState !== 'dead' && currentOffset === snapshot.v && current.pid == null
        && current.status_reason === 'daemon_reported_exit') return false

      // (2) EQUAL-v TIEBREAKER: at an unchanged watermark there are no new
      // stream bytes, so a stream-derived projection carries no evidence the
      // record has not already consumed — refuse it (this is what stops a
      // same-v 'running' from resurrecting a dead record, and a replayed
      // settled snapshot from regressing a live one after a walnut restart).
      // Out-of-band evidence (process death / permission pause) is genuinely
      // new at the same v and passes. A snapshot carrying a ScheduleWakeup
      // time is CLOCK-driven: its projection legitimately changes with zero
      // new bytes (armed→running now, expired→idle later on the 30s pull), so
      // it must also pass — otherwise a wakeup that never fires wedges the
      // session. The clock can only change liveness; it cannot overturn death evidence at the same version.
      const clockDriven = (snapshot.wakeupAt ?? 0) > 0 && !TERMINAL.has(current.process_status)
      // The watermark at this v may be the RUNNER's: it read the same bytes to a
      // turn end and wrote the offset, but its idle was the gate's to drop. A
      // turn that ends on its idle line (a background command's follow-up turn,
      // a withheld result) puts that write at exactly the v of the daemon's
      // push, so the record stayed running until the 30s pull (2026-10-06).
      // The settled snapshot is then the first status for those bytes, and the
      // live runner, still in that turn and idle at that offset, agrees.
      const settlesRunnerTurnEnd = projected === 'idle' && current.process_status === 'running'
        && runnerEndedTurnAt(snapshot.v)
      // A running that stood RUNNING_UNBACKED_MS with not one byte past the turn-end watermark, and
      // no work of the runner's outliving the turn, is no turn: a replayed turn start's write (its idle
      // was the gate's to drop) or a status a restarted runner adopted from the row. The settled
      // snapshot at that v is the only status left to end it (runningUnbacked).
      const settlesUnbackedRunning = projected === 'idle' && current.process_status === 'running'
        && runningUnbacked(current, Date.now(), { since: unbackedAt, runnerWork: runnerWork() })
      // 连接恢复不产生新流字节，但只有读取前后的身份未变时才能推翻连接错误。
      if (currentOffset === snapshot.v && !outOfBand && !clockDriven && !recoveringConnection
        && !settlesRunnerTurnEnd && !settlesUnbackedRunning && !pidChanged) return false

      // (3) Something must actually change (a first-sight epoch stamp counts).
      return recoveringConnection || current.process_status !== projected
        || (snapshot.cliState === 'dead' ? current.pid != null
          : projected === 'error' && snapshot.pid != null && snapshot.pid !== current.pid)
        || (adoptWatermark && currentOffset < snapshot.v)
        || (typeof updates.streamEpoch === 'string' && !sameStreamEpoch(current.streamEpoch, updates.streamEpoch))
    },
    rewriteOnly ? { preserveLastActiveAt: true } : undefined,
  )
  await reconcileRunningPhase()
  if (!updated) return reconnectActivityCleared
    ? { outcome: 'applied', projected }
    : { outcome: 'skipped', reason: 'predicate-false', projected }

  if (!rewriteOnly) emitSessionStatusChanged(updated, {}, ['*'], { source: `snapshot:${source}`, urgency: 'urgent' })
  log.session.info('snapshot projection applied', {
    sessionId, projected, previous: actual, v: snapshot.v,
    watermarkAdopted: adoptWatermark, source,
  })

  // The projection itself ended a turn (running → idle under the lock): the
  // live runner never reported this result, or its idle was the gate's to drop
  // (settlesRunnerTurnEnd above: its session:result already told the hooks, and
  // the summary hook folds this second call into the same turn). Turn-end hooks
  // derive from session:result, so tell them separately; a session the server
  // reattaches later skips replay and would otherwise never self-report this
  // turn (session ab0009cd, 2026-09-19: detached 02:13, settled 02:18, tip and
  // note stayed one turn behind).
  if (actual === 'running' && updated.process_status === 'idle') {
    bus.emit(EventNames.SESSION_TURN_SETTLED, {
      sessionId, ...(updated.taskId ? { taskId: updated.taskId } : {}), source, v: snapshot.v,
      // The live runner's turn this end belongs to, when one runs here (derive/session.ts heardBefore).
      ...(observedTurn !== undefined ? { turnGen: observedTurn } : {}),
    }, ['*'], { source: `snapshot:${source}` })
  }

  // Sync the live runner's in-memory status so the next writeMessage bases its
  // mid-turn decision on the converged value (setProcessStatusFromReconciler
  // precedent — see session-health-monitor.reconcileStuckRunningSessions).
  try {
    const liveSession = sessionRunner.findSessionByClaudeId(sessionId)
    if (liveSession && sameTurn() && getAppliedV(sessionId) === snapshot.v
      && getSessionByClaudeIdSync(sessionId)?.statusRevision === updated.statusRevision) {
      liveSession.setProcessStatusFromReconciler(projected)
      // Epoch reset: the live CCS's in-memory _consumedOffset is the SAME dead
      // coordinate the record held — and it is what the replay guards actually
      // read ("suppressing replayed result", incident ab0018cd: the record was
      // healed but the live instance kept swallowing real results until a
      // restart). This is the one sanctioned regression path, mirroring the
      // record-side epoch arbitration.
      if (epochChanged) {
        const resetTo = typeof updates.consumedOffset === 'number' ? updates.consumedOffset : 0
        // The snapshot's v is where the new file ends now: a read position past it was the old file's.
        liveSession.resetConsumedOffsetFromSnapshot(resetTo, snapshot.v)
      }
    }
  } catch { /* runner not loaded — session is attach-only */ }

  await reconcileSettledPhase(updated)
  if (statusChanged && TERMINAL.has(projected) && updated.taskId) {
    const { handBackTaskOnSessionEnd } = await import('./phase.js')
    await handBackTaskOnSessionEnd(updated.taskId, sessionId, `snapshot-apply:${source}`, {
      shouldApply: () => sameTurn() && getAppliedV(sessionId) === snapshot.v
        && getSessionByClaudeIdSync(sessionId)?.statusRevision === updated.statusRevision,
    })
  }

  return { outcome: 'applied', projected }
}
