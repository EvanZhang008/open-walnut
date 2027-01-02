/**
 * Auto-recover: bring back sessions whose EXECUTION SUBSTRATE died under them.
 *
 * Distinct from its two siblings, and the difference is the whole point:
 *   - daemon turn-retry (providers/daemon-core) retries a turn that died to a
 *     transient upstream error. It runs INSIDE the daemon, so it cannot help
 *     when the daemon is the thing that died.
 *   - session-auto-continue nudges a turn that ended with a retry-exhaustion
 *     result. It needs a `session:result` event; a process killed by a reboot
 *     never emits one.
 *   - this module handles "the process is simply GONE": the computer rebooted,
 *     the Walnut server or a daemon restarted, a remote host rebooted. The
 *     decision needs the task's phase and the user's pending prompts, which
 *     only the leader holds, so the leader owns it; the facts it decides on
 *     (the fold of the session's stream file) come from the host's daemon.
 *
 * A host reboot must not leave a session in 'error' on fully resumable work.
 * A task with work in flight (an open turn, background commands, an armed
 * wakeup) must not be handed back as NEED_ACTION, as if it waited on the user.
 * Two things can cause that: a per-host budget spent in reconciler order goes
 * to tasks already handed back, and
 * the daemon's next snapshot rewrites each record's status_reason, so the
 * few recoveries armed read as "not infra" and aborted.
 *
 * WHAT IS RESUMED is decided from recorded facts (sessions/restart-loss.ts) and
 * stored on the record as `restartLoss`, a field no status write touches. While
 * a loss is pending or queued, every hand-back path leaves the task's phase
 * alone (holdsHandBack), so an interrupted task never reads as waiting on the
 * user.
 *
 * HOW THE RESUME HAPPENS. This module does not spawn anything. It sends ONE
 * message through the normal queue (`sendMessageToSession`), and the existing
 * send path does the rest: a dead session's write fails and falls back to a
 * `--resume` spawn, which the daemon's one-CLI-per-session guard covers. The
 * restart note rides in front of whichever message reaches the session first
 * (pendingRestartNotice), so a human or a peer who gets there before the queue
 * does still hands the agent the facts.
 *
 * THE QUEUE: open turns first, then the most recent work; per host at most
 * `concurrency` resumes in flight (a resume holds its slot until the session
 * is back or `settleTimeoutMs`), `staggerMs` between starts, and on this
 * machine a load gate (a computer that just booted is busy). With paced resumes on it also takes its
 * slot from the host's one room, in turn with the messages that wait there (sessions/resume-pace.ts). The attempt
 * budget is persisted on the record, so a reboot loop cannot respawn forever,
 * and the loss itself is persisted, so a restart in the middle of recovery
 * picks up where it stopped. A host that is not connected keeps its sessions
 * queued until it returns, for at most `ownerWaitMs`.
 */

import { bus, EventNames } from './event-bus.js'
import type { BusEvent } from './event-bus.js'
import type { SessionResultEvent } from './event-types.js'
import type { RestartLossCause, SessionRecord, SessionRestartLoss, StatusReason } from './types.js'
import { heldBySwitch } from './sessions/switch-hold.js'
import { heldByPersonStop } from './sessions/person-stop.js'
import { hostRecoveryOf, recoveryJudgedElsewhere, whenHostRecoveryKnown } from './sessions/restart-recovery-side.js'
import { judgedByHost, thisHostKey } from './sessions/session-row-owner.js'
import type { SessionSnapshot } from '../providers/daemon-fold.js'
import { isInfraSessionError } from './session-error-kind.js'
import { restartWitness } from './sessions/restart-death.js'
import { shutdownCheckMs, shutdownWitness } from './sessions/shutdown-death.js'
import {
  AUTO_RECOVER_SOURCE,
  defaultDeps,
  onThisMachine,
  LOCAL_HOST,
  resolveAutoRecoverConfig,
  type AutoRecoverConfig,
  type AutoRecoverDeps,
} from './sessions/auto-recover-env.js'
import {
  RESUME_MESSAGE,
  classifyRestartLoss,
  factsFromRecord,
  factsFromSnapshot,
  foldsEarlierState,
  lostWork,
  podCarriesOn,
  resumePriority,
} from './sessions/restart-loss.js'
import { log } from '../logging/index.js'
import { endedOnError } from './sessions/unheard-failed-turn.js'
import { hasUnreadFirstLine, setStartDeathHandler } from './sessions/start-recovery.js'
import type { TurnRetrier } from './sessions/turn-run.js'
import { clause } from '../utils/format.js'
import { eventRowId, wakeKey } from './sessions/event-rows.js'
import { restartToldOf } from './sessions/told-copies.js'

export { AUTO_RECOVER_SOURCE, resolveAutoRecoverConfig }
export type { AutoRecoverConfig, AutoRecoverDeps, AutoRecoverTask } from './sessions/auto-recover-env.js'

/**
 * The key of a session's resume (`qm-recover-…`): the session alone, not its loss. Every resume says
 * the same words, and a boot while the last one still waits in the queue sees a new loss (a new
 * `at`): keyed by the loss, that boot would queue a second copy beside it.
 */
export function restartResumeKey(sid: string): string {
  return wakeKey('recover', sid)
}

/** Why schedule() did not take a session on. */
export type SkipReason = 'disabled' | 'already-tracked' | 'already-decided' | 'archived' | 'person-stopped' | 'not-infra' | 'no-task' | 'not-interactive' | 'leader-switch' | 'judged-elsewhere'

/** An unstamped record the startup reconciler just marked holds its phase this
 *  long, so its own hand-back cannot beat the classification that follows. */
const UNSTAMPED_HOLD_MS = 10 * 60_000
/** How often a waiting queue re-checks the load gate and offline hosts. */
const RECHECK_MS = 15_000
/** Poll interval while a resume waits for its session to come back. */
const SETTLE_POLL_MS = 2_000
/** How long a live-reading record with no fold from its host waits before it is resumed anyway. */
/** The longest a start death waits for its host before the user is told (an expired login needs them). */
/** A loss whose recovery has not ended (its rows may still be recovery's). */
const UNSETTLED_LOSS: ReadonlySet<string> = new Set(['pending', 'queued', 'sent'])
const START_DIED_WAIT_MS = 2 * 3_600_000

/** A start death's held line, when Walnut does not start the session again: the user's Retry. */
function notStartedReason(why: string): string {
  return `Not delivered: the session's process ended before it read this message, and Walnut did not start it again (${why}). Retry it.`
}

const NO_FOLD_GRACE_MS = 5 * 60_000
/** A resume the session lived this long after did its work: the next loss is a new one, not that attempt's failure. */
const HELD_MS = 10 * 60_000
/** Resumes in one window whatever they did: a machine the session's own work brings down again and again ends somewhere. */
const MAX_TOTAL_RESUMES = 12
/** How often a resume parked on its host's daemon looks again. */
const HOST_WAIT_RECHECK_MS = 60_000
/** How long past a host's shutdown check its leader waits for the host's loss of the session to arrive. */
const HOST_WORD_SLACK_MS = 30_000

/** Where a loss's host-wait window starts: its observation (one clock, also while it waits on a delivery). */
const lossClock = (loss: SessionRestartLoss): number => Date.parse(loss.at)
/** At most this much waiting for room is left out of a loss's age: a server that was off for days does not carry on as if nothing happened. */
const ROOM_WAIT_MAX_MS = 24 * 60 * 60_000
/** How long a loss could not start, without the time its host had no room for it (sessions/resume-pace.ts). */
export function lossAge(loss: SessionRestartLoss, now: number): number {
  const waiting = loss.roomSince ? Math.max(0, now - (Date.parse(loss.roomSince) || now)) : 0
  return now - lossClock(loss) - Math.min((loss.roomMs ?? 0) + waiting, ROOM_WAIT_MAX_MS)
}

const hostName = (row: Pick<SessionRecord, 'host' | 'judge'>): string =>
  onThisMachine(row) ? "this computer's Walnut server" : `the Walnut server on ${row.host}`

type LossBefore = NonNullable<SessionRestartLoss['before']>

/** `local`: the session's CLI is on this machine (onThisMachine), so this machine's load gates its resume. */
interface QueueItem { sid: string; hostKey: string; local: boolean; priority: number; notBefore: number; gatedSince?: number }

const isLive = (r: SessionRecord | null): boolean => r?.process_status === 'running' || r?.process_status === 'idle'


// ── Scheduler ────────────────────────────────────────────────────────────────

export class SessionAutoRecover {
  private readonly cfg: AutoRecoverConfig
  private readonly deps: AutoRecoverDeps
  /** Sessions being classified (stamp written, verdict not yet). */
  /** Losses being classified, by when each was taken on (ms). */
  private readonly classifying = new Map<string, number>()
  /** Deaths waiting to learn whether their host is shutting down (sessions/shutdown-death.ts). */
  private readonly shutdownChecks = new Set<string>()
  /** Losses of a host's rows waiting for that host's word on whether it recovers them (awaitHostVerdict). */
  private readonly hostVerdictWaits = new Set<string>()
  private readonly queue = new Map<string, QueueItem>()
  private readonly inFlight = new Map<string, Set<string>>()
  private readonly hostNextStart = new Map<string, number>()
  /** Start deaths whose process read its first line after all (withdrawStartDied). */
  private readonly withdrawn = new Set<string>()
  /** Stopped sessions whose machine is asked about the words of their start (askAfterStop). */
  private readonly askingAfterStop = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerAt = 0
  private stopped = false

  constructor(cfg: AutoRecoverConfig, deps: Partial<AutoRecoverDeps> = {}) {
    this.cfg = cfg
    this.deps = { ...defaultDeps(), ...deps }
    // The row id reads the queue the default send writes: a send of the caller's own has no such
    // queue behind it, so its resumes go as new rows unless the caller reads its own.
    if (deps.send && !deps.wakeRowId) delete this.deps.wakeRowId
  }

  get enabled(): boolean { return this.cfg.enabled && !this.stopped }

  handleEvent = (event: BusEvent): void => {
    if (event.name === EventNames.SESSION_RESULT) { this.noteFinishedTurn(event.data as Partial<SessionResultEvent>); return }
    if (event.name !== EventNames.SESSION_DELETED) return
    const d = event.data as { sessionId?: string; sessionIds?: string[] }
    for (const id of d.sessionIds ?? (d.sessionId ? [d.sessionId] : [])) this.queue.delete(id)
  }

  private tracked(sid: string): boolean {
    if (this.classifying.has(sid) || this.shutdownChecks.has(sid) || this.queue.has(sid) || this.hostVerdictWaits.has(sid)) return true
    for (const set of this.inFlight.values()) if (set.has(sid)) return true
    return false
  }

  /** This session's death is being judged, or its resume is on its way. */
  recovering(sid: string): boolean { return this.enabled && this.tracked(sid) }

  /**
   * The budget is for resumes that got nowhere, and each new loss is judged against it (startsAfresh).
   * 2026-12-31: a machine was lost four times in six hours; each of the first three resumes worked, and
   * used up the budget all the same. The fourth loss was refused with one debug line, and the task stood
   * in Needs you with nothing to say why.
   */
  private attemptsSpent(record: Pick<SessionRecord, 'autoRecover'>): number { return this.budget(record).attempts }

  /** `times`: every resume of the window, whatever came of it. */
  private budget(record: Pick<SessionRecord, 'autoRecover'>): { attempts: number; times: string[] } {
    const st = record.autoRecover
    const inWindow = (at: string) => this.deps.now() - Date.parse(at) <= this.cfg.windowMs
    return { attempts: st && inWindow(st.lastAt) ? st.attempts : 0, times: (st?.resumedAt ?? []).filter(inWindow) }
  }

  /** A turn that ended well: whatever was resumed got its work done. The count of all resumes stays. */
  private noteFinishedTurn(d: Partial<SessionResultEvent>): void {
    if (!d.sessionId || d.isError || d.processDied || d.interrupted || d.teamActive || d.backgroundActive) return
    const rec = this.deps.getSessionSync(d.sessionId)
    if (!rec?.autoRecover?.attempts || recoveryJudgedElsewhere(rec)) return
    void this.deps.noteAttempt(d.sessionId, 0, rec.autoRecover.cause, this.budget(rec).times).catch(() => undefined)
  }

  /** A new loss of a session whose last resume held for a while: counted from none again. Returns why it must not be resumed at all, or null. */
  private async spentAtLoss(record: SessionRecord): Promise<string | null> {
    const { attempts, times } = this.budget(record)
    const hours = Math.round(this.cfg.windowMs / 3_600_000)
    if (times.length >= Math.max(MAX_TOTAL_RESUMES, this.cfg.maxAttempts)) return `Walnut started it again ${times.length} times within ${hours} h, and its process was lost each time`
    if (attempts > 0 && this.deps.now() - Date.parse(record.autoRecover!.lastAt) >= HELD_MS) {
      await this.deps.noteAttempt(record.claudeSessionId, 0, record.autoRecover!.cause, times)
      return null
    }
    return attempts >= this.cfg.maxAttempts ? `Walnut started it again ${attempts} times within ${hours} h, and its process was lost each time before it got anywhere` : null
  }

  /**
   * Must a hand-back leave this session's task alone? True while its restart
   * loss is being classified or waits for its resume. Every path that would
   * hand the task back (the startup reconciler, the snapshot projection, the
   * health monitor's drift rule) asks this first.
   */
  holdsHandBack(record: SessionRecord): boolean {
    if (!this.enabled || record.archived) return false
    if (this.tracked(record.claudeSessionId)) return true
    // Its dead snapshot came before the runner's exit event, which offers the death (start_died).
    if (!isLive(record) && hasUnreadFirstLine(record.claudeSessionId)) return true
    const loss = record.restartLoss
    const now = this.deps.now()
    // A loss nobody resolved within the host-wait window stops holding, so a
    // stuck record can never pin a task's phase forever.
    if (loss && lossAge(loss, now) <= this.waitCap(loss)) {
      if (loss.state === 'pending' || loss.state === 'queued') return true
      if (loss.state === 'sent') {
        // On its way back; past the settle window the session's own state speaks.
        if (now - Date.parse(loss.sentAt ?? loss.at) < this.cfg.settleTimeoutMs + 60_000) return true
      } else if (loss.revision === record.statusRevision) {
        return false  // this death, already decided
      }
      // Otherwise the loss belongs to an earlier life: judge this death afresh.
    }
    // The startup reconciler hands back right after marking a session dead,
    // before classification has stamped it. One recovery would not take on
    // is handed back at once.
    return record.status_reason === 'server_restart' && !isLive(record)
      && this.deps.now() - Date.parse(record.last_status_change ?? '') < UNSTAMPED_HOLD_MS
      && this.wouldAttempt(record, { requireInfra: false }).ok
  }

  /** Cheap sync verdict: would schedule() take this record on? */
  wouldAttempt(record: SessionRecord, opts: { requireInfra?: boolean } = {}): { ok: true } | { ok: false; reason: SkipReason } {
    if (!this.enabled) return { ok: false, reason: 'disabled' }
    if (this.tracked(record.claudeSessionId)) return { ok: false, reason: 'already-tracked' }
    if (record.archived) return { ok: false, reason: 'archived' }
    // A person stopped it: its process ending later is nothing to bring back (sessions/person-stop.ts).
    if (heldByPersonStop(record)) return { ok: false, reason: 'person-stopped' }
    // One side recovers each session, the one that judges it (sessions/judge-of.ts): on the leader every
    // session but a host's, on a host that runs its sessions only its own rows. So a death both sides
    // hear (a host's row the channel copies to the leader) is never resumed twice.
    // Across releases too (sessions/restart-recovery-side.ts): an older host's rows stay the leader's,
    // and a host whose leader is older leaves its own rows to that leader.
    if (recoveryJudgedElsewhere(record)) return { ok: false, reason: 'judged-elsewhere' }
    // A leader switch stopped it in the data home: resumed once the switch settles (sessions/switch-hold.ts).
    if (heldBySwitch(record)) return { ok: false, reason: 'leader-switch' }
    // This death was decided already (a runtime site re-reports it every tick).
    const prior = record.restartLoss
    if (prior && prior.state !== 'pending' && prior.state !== 'resumed' && !isLive(record)
      && prior.revision !== undefined && prior.revision === record.statusRevision) {
      return { ok: false, reason: 'already-decided' }
    }
    // Embedded/derived sessions (triage, hook, cron, subagent) have no
    // standalone work to continue and no human waiting on them.
    if (record.type && record.type !== 'interactive') return { ok: false, reason: 'not-interactive' }
    if (!record.taskId) return { ok: false, reason: 'no-task' }
    if (opts.requireInfra !== false && !isInfraSessionError(record)) return { ok: false, reason: 'not-infra' }
    if (record.status_reason === 'spawn_outcome_unknown' && !record.pid && !record.outputFile) return { ok: false, reason: 'not-infra' }
    return { ok: true }
  }

  /**
   * A process was lost: classify it and, when its work was in flight, queue a
   * resume. `before` is the record as it stood before the loss was written
   * (its last projected status). Returns true when the session is taken on:
   * the caller then leaves the task's phase alone, and this module hands it
   * back itself if the verdict is not to resume.
   */
  noteLoss(record: SessionRecord, cause: RestartLossCause, before?: SessionRecord, opts: { requireInfra?: boolean; fallbackInFlight?: boolean; readTo?: number; startSent?: boolean } = {}): boolean {
    // Its pod's recovery has this very loss and brings it back: held, and started once.
    if (record.restartLoss?.state === 'queued' && podCarriesOn(record.restartLoss, this.deps.now())) return true
    const verdict = this.wouldAttempt(record, opts)
    if (!verdict.ok) {
      if (verdict.reason === 'judged-elsewhere' && this.awaitHostVerdict(record, () => this.noteLoss(record, cause, before, opts))) return true
      log.session.debug('restart recovery: not taken on', { sessionId: record.claudeSessionId, reason: verdict.reason })
      return false
    }
    const b = before ?? record
    this.startClassify(record, cause, {
      status: b.process_status, lastActiveAt: b.lastActiveAt, permission: !!b.pendingPermission,
      ...(opts.readTo !== undefined && opts.readTo > 0 ? { readTo: opts.readTo, ...(record.streamEpoch ? { readEpoch: record.streamEpoch } : {}) } : {}),
      ...(opts.startSent ? { startSent: true as const } : {}),
    }, !!opts.fallbackInFlight)
    return true
  }

  /**
   * A session's process ended before it read its first line (start_died): killed
   * while it booted, or its start never reached its host. That line never ran, and
   * it waits in the session's queue, held (session-queue-park.ts
   * START_RECOVERY_HELD_REASON); the session is started again through the same queue
   * as a resume: held phase, Waiting on the machine, the load gate, the host wait and
   * the attempt budget, and every end that does not start it releases or parks the
   * held rows (settleHeld). 2026-11-05: four Mac sessions killed mid-boot under
   * load 300 and six tasks started while clouddev's certificate had expired all
   * read as errors asking for a Retry. Called before the death is reported, so no
   * hand-back or asker notice beats it. A death of a start recovery itself made is
   * that attempt's failure (settle requeues it): true, nothing new is taken on.
   * Returns whether recovery owns it. `sent`: the start went out and its answer was lost; its machine is asked
   * before anything is started again (neverReachedIt).
   */
  noteStartDied(record: SessionRecord, sent = false): boolean {
    const sid = record.claudeSessionId
    // Recovery already owns this session's death (an earlier report, a start of its own that died): theirs.
    if (this.tracked(sid)) return true
    this.withdrawn.delete(sid)
    // Its line waits for a Retry instead, with the start's own error.
    if (this.attemptsSpent(record) >= this.cfg.maxAttempts) return false
    const taken = this.noteLoss(record, 'start_died', { ...record, process_status: 'running' }, {
      requireInfra: false, fallbackInFlight: true, startSent: sent,
    })
    if (taken) log.session.info(sent ? 'start recovery: the link was lost before the start was answered; its machine is asked, and given it again if it has none'
      : 'start recovery: the process ended before it read its first line; Walnut starts it again', {
      sessionId: sid, taskId: record.taskId ?? null, host: record.host ?? null,
    })
    return taken
  }

  /**
   * The rows a start death holds (start_died), at an end of its recovery: `deliver`
   * puts them back as they were and kicks the delivery (another message got there
   * first, the line was read after all); a park reason leaves them for a Retry (it
   * gave up, the task moved on). A no-op for a session that holds none.
   */
  private async settleHeld(sid: string, how: 'deliver' | { park: string }): Promise<void> {
    const moved = await this.deps.settleHeld(sid, how).catch((err) => {
      log.session.warn('start recovery: settling the held rows failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
      return [] as string[]
    })
    if (moved.length > 0) log.session.info('start recovery: held rows settled', { sessionId: sid, how: how === 'deliver' ? 'deliver' : 'park', messageIds: moved })
  }

  /** How long a start death may wait for its host: a host that needs the user (an expired login) must not hide for a day. */
  private waitCap(loss: Pick<SessionRestartLoss, 'cause'> | undefined): number {
    return loss?.cause === 'start_died' ? Math.min(this.cfg.ownerWaitMs, START_DIED_WAIT_MS) : this.cfg.ownerWaitMs
  }

  /** Does recovery still own this session's start death (it releases or parks the held rows itself)? */
  ownsStartDeath(sid: string): boolean {
    if (this.tracked(sid)) return true
    const rec = this.deps.getSessionSync(sid)
    const loss = rec?.restartLoss
    if (!rec || loss?.cause !== 'start_died') return false
    if (loss.state === 'pending' || loss.state === 'queued') return true
    // 'sent' with nothing tracking it: the settle window ended before this start's
    // rows were held (a death and its hold that came after the last poll). The late
    // hold wakes the decision: another attempt within the budget and the wait, or
    // no owner, and the runner parks the rows for a Retry.
    if (loss.state !== 'sent' || !this.enabled || rec.archived) return false
    if (this.attemptsSpent(rec) >= this.cfg.maxAttempts || lossAge(loss, this.deps.now()) > this.waitCap(loss)) return false
    void this.deps.patchLoss(sid, (cur) => cur && cur.state === 'sent' ? { ...cur, state: 'queued' } : cur).catch(() => undefined)
    this.enqueue(sid, rec, resumePriority(loss, Date.parse(loss.before?.lastActiveAt ?? '')), this.deps.now() + this.cfg.retryDelayMs)
    log.session.info('start recovery: a hold after the settle window takes the start on again', { sessionId: sid })
    return true
  }

  /** The runner's entry: reads the record without waiting (it reports from its exit path). */
  takeStartDeath(sid: string, sent = false): boolean {
    const rec = this.deps.getSessionSync(sid)
    return !!rec && this.noteStartDied(rec, sent)
  }

  /**
   * The runner's entry for a turn its process left unfinished on a host that was just out of contact
   * (sessions/start-recovery.ts offerCutTurn): the reconnect is the witness (restart-death.ts). The runner
   * may learn of the death from a refused write, before the reconnect pull reads the host, and the end it
   * then writes leaves that pull nothing to take on.
   */
  takeCutTurn(sid: string, readTo: number): boolean {
    if (this.tracked(sid)) return true
    const rec = this.deps.getSessionSync(sid)
    if (!rec || !restartWitness(rec, 'reconnect', null, this.deps.now())) return false
    const taken = this.noteLoss(rec, onThisMachine(rec) ? 'server_restart' : 'host_restart', { ...rec, process_status: 'running' }, {
      requireInfra: false, fallbackInFlight: true, readTo,
    })
    if (taken) log.session.info('restart recovery: took on a turn its process left unfinished on a host that was out of contact', {
      sessionId: sid, taskId: rec.taskId ?? null, host: rec.host ?? null, readTo,
    })
    return taken
  }

  /**
   * The process of a start death read its first line after all: its init landed
   * after its exit (the daemon's exit event can overtake the stream's last lines).
   * The line ran, so it must not go out again; the task gets the hand-back its
   * death would have had.
   */
  withdrawStartDied(sid: string): void {
    this.withdrawn.add(sid)
    this.queue.delete(sid)
    log.session.info('start recovery: withdrawn, the process read its first line after all', { sessionId: sid })
    void this.deps.patchLoss(sid, (cur) => cur && cur.cause === 'start_died' && (cur.state === 'pending' || cur.state === 'queued')
      ? { ...cur, state: 'skipped', reason: 'the process read its first line after all', told: true }
      : cur)
      .then(async () => {
        // A classification still running sees the mark and settles itself.
        if (this.classifying.has(sid)) return
        this.withdrawn.delete(sid)
        // Its rows are the runner's to settle: it read them (withdrawStartDeathOffer).
        const rec = await this.deps.getSession(sid)
        if (rec) await this.handBackIfOpen(rec)
      })
      .catch((err) => log.session.warn('start recovery: withdraw failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) }))
  }

  private startClassify(record: SessionRecord, cause: RestartLossCause, before: LossBefore, fallbackInFlight: boolean): void {
    const sid = record.claudeSessionId
    this.classifying.set(sid, this.deps.now())
    void this.classify(record, cause, before, fallbackInFlight)
      .catch(async (err) => {
        log.session.warn('restart recovery: classification failed', {
          sessionId: sid, error: err instanceof Error ? err.message : String(err),
        })
        // Never leave it 'pending' (that holds the phase): hand it back.
        this.classifying.delete(sid)
        const rec = await this.deps.getSession(sid).catch(() => null)
        if (rec) await this.giveUp(rec, 'its restart could not be assessed').catch(() => undefined)
      })
      .finally(() => this.classifying.delete(sid))
  }

  /** Compatibility entry for the runtime discovery sites (health monitor, daemon reconnect). */
  schedule(record: SessionRecord, cause?: StatusReason): boolean {
    const lossCause: RestartLossCause = cause === 'server_restart'
      ? 'server_restart'
      : onThisMachine(record) ? 'server_restart' : 'host_restart'
    // The record here was already relabelled (stopped / error) and its
    // activity time moved; without the host's fold, the cause these sites
    // proved (a lost host or daemon) is taken to have cut work short, as before.
    return this.noteLoss(record, lossCause, record, { fallbackInFlight: true })
  }

  /**
   * A death edge that may be its host's own shutdown (sessions/shutdown-death.ts):
   * hold the hand-back while the shutdown shows itself. With a witness the death
   * is a restart loss and is classified; with none after `checkMs` the process
   * died on its own and the task is handed back. Returns true when held.
   */
  holdForShutdownCheck(
    record: SessionRecord,
    witness: (r: SessionRecord) => Promise<string | null>,
    checkMs: number,
  ): boolean {
    const sid = record.claudeSessionId
    if (this.shutdownChecks.has(sid)) return true
    const verdict = this.wouldAttempt(record, { requireInfra: false })
    if (!verdict.ok) {
      // A host's row on its leader: its host checks the death and recovers it (phase.ts asks the
      // host's own recovery). The leader holds the hand-back until the host's word on it comes.
      if (verdict.reason !== 'judged-elsewhere' || !judgedByHost(record) || thisHostKey() !== '') return false
      this.shutdownChecks.add(sid)
      void this.awaitHostWord(record, witness, checkMs)
        .then((recheck) => {
          this.shutdownChecks.delete(sid)
          // Its host turned out to be an older one, which recovers nothing of its own: this leader
          // checks the death itself, as it did before hosts recovered their rows.
          if (recheck && !this.holdForShutdownCheck(recheck, witness, checkMs)) void this.handBackIfOpen(recheck).catch(() => undefined)
        })
        .catch(async (err) => {
          log.session.warn('restart recovery: waiting for the host\'s word failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
          this.shutdownChecks.delete(sid)
          await this.handBackIfOpen(record).catch(() => undefined)
        })
      return true
    }
    this.shutdownChecks.add(sid)
    void this.runShutdownCheck(record, witness, checkMs)
      .catch(async (err) => {
        log.session.warn('restart recovery: shutdown check failed', {
          sessionId: sid, error: err instanceof Error ? err.message : String(err),
        })
        this.shutdownChecks.delete(sid)
        await this.deps.patchLoss(sid, (cur) => cur && cur.state === 'pending' ? { ...cur, state: 'skipped', reason: 'its death could not be checked' } : cur).catch(() => undefined)
        await this.handBackIfOpen(record).catch(() => undefined)
      })
      .finally(() => this.shutdownChecks.delete(sid))
    return true
  }

  /**
   * On the leader, a loss of a host's row before that host's first report says whether it recovers
   * its own rows (sessions/restart-recovery-side.ts): held, and decided again once the word comes
   * (an older host: this leader recovers it; a newer one: the host does, and this leader holds the
   * hand-back for the host's word on the death as for any host row, handing back with no word). With
   * no word within the host-wait window it is handed back. Tracked meanwhile (holdsHandBack). Returns
   * true when held.
   */
  private awaitHostVerdict(record: SessionRecord, again: () => boolean): boolean {
    const sid = record.claudeSessionId
    if (thisHostKey() !== '' || !judgedByHost(record) || hostRecoveryOf(record.host) !== 'unknown') return false
    if (this.hostVerdictWaits.has(sid)) return true
    let timer: ReturnType<typeof setTimeout> | null = null
    const drop = whenHostRecoveryKnown(record.host!, () => {
      this.hostVerdictWaits.delete(sid)
      if (timer) this.deps.clearTimer(timer)
      if (this.stopped || again()) return
      // Not taken on here (a newer host recovers it): hold for the host's word at once (no gap in
      // holdsHandBack), or hand back.
      if (!this.holdForShutdownCheck(record, shutdownWitness, shutdownCheckMs())) void this.handBackIfOpen(record).catch(() => undefined)
    })
    this.hostVerdictWaits.add(sid)
    timer = this.deps.setTimer(() => {
      drop()
      this.hostVerdictWaits.delete(sid)
      log.session.info('restart recovery: no word of the host on whether it recovers its rows, handed back', { sessionId: sid, host: record.host ?? null })
      void this.deps.getSession(sid).then((rec) => rec && !isLive(rec) ? this.handBackIfOpen(rec) : undefined).catch(() => undefined)
    }, this.cfg.ownerWaitMs)
    return true
  }

  /**
   * On the leader, a death edge of a session its host judges: the host's own recovery checks it (a
   * clean shutdown of the host kills its CLIs before its service goes, and the host stamps each death
   * as a restart loss). Held while that word can still come: past the check window, its loss on this
   * copy holds the hand-back from then on (holdsHandBack); while the host's link is down with the
   * death, until it is back and had a moment to send its rows, at most the host-wait window. With no
   * loss of the host's by then, or a new life of the session, the usual hand-back goes ahead.
   */
  private async awaitHostWord(
    record: SessionRecord,
    witness: (r: SessionRecord) => Promise<string | null>,
    checkMs: number,
  ): Promise<SessionRecord | void> {
    const sid = record.claudeSessionId
    const start = this.deps.now()
    // A stamp of this death is newer than the session's last sign of life, however long the host's
    // link was down before it came (its stamp may date from its boot, long before this hold).
    const lastLife = Date.parse(record.lastActiveAt ?? '')
    const floor = Math.min(start - checkMs, Number.isFinite(lastLife) ? lastLife : Infinity) - HOST_WORD_SLACK_MS
    const nap = (ms: number) => new Promise<void>((resolve) => { this.deps.setTimer(resolve, ms) })
    await nap(checkMs + HOST_WORD_SLACK_MS)
    let wasDown = false
    for (;;) {
      if (this.stopped) return
      const rec = await this.deps.getSession(sid)
      if (!rec || rec.archived || isLive(rec)) return
      const loss = rec.restartLoss
      // Any loss stamped inside the window is the host's word, settled ones too (a host-run Main's
      // settled loss is exempt from the hand-back there, and must stay so here).
      if (loss && lossClock(loss) >= floor) {
        log.session.info('restart recovery: the host took its session\'s death on', { sessionId: sid, state: loss.state })
        return
      }
      const down = await witness(rec).catch(() => null)
      if (down === 'host_link_down' && this.deps.now() - start < this.cfg.ownerWaitMs) {
        wasDown = true
        await nap(HOST_WAIT_RECHECK_MS)
        continue
      }
      // Back from an outage: its rows come over the channel first.
      if (wasDown) { wasDown = false; await nap(HOST_WORD_SLACK_MS); continue }
      // An older host (its report came meanwhile): its leader checks the death (holdForShutdownCheck's caller).
      if (hostRecoveryOf(rec.host) === 'old') return rec
      this.shutdownChecks.delete(sid)
      log.session.info('restart recovery: no word of the host on its session\'s death, handed back', { sessionId: sid, host: rec.host ?? null })
      await this.handBackIfOpen(rec)
      return
    }
  }

  private async runShutdownCheck(
    record: SessionRecord,
    witness: (r: SessionRecord) => Promise<string | null>,
    checkMs: number,
  ): Promise<void> {
    const sid = record.claudeSessionId
    const start = this.deps.now()
    const cause: RestartLossCause = onThisMachine(record) ? 'server_restart' : 'host_restart'
    // On disk before anything waits, the host's answer included (a daemon going
    // down with the computer may never answer): a server that dies inside the
    // check leaves the death to the next boot's resumeUnfinished. With no fold
    // the death edge is all there is, taken to have cut work short.
    const before: LossBefore = { status: 'running', lastActiveAt: record.lastActiveAt, permission: !!record.pendingPermission }
    await this.deps.patchLoss(sid, () => ({ at: new Date(start).toISOString(), cause, lost: [], state: 'pending', before }))
    // The host may still answer now and not in a moment: ask it while the check runs.
    const answer: { snap?: SessionSnapshot | null } = {}
    void this.deps.fetchSnapshot(record).then((v) => { answer.snap = v ?? null }, () => { answer.snap = null })
    let seen: string | null = null
    for (;;) {
      const snap = answer.snap
      if (snap && snap.cliState !== 'dead') {
        // Not a death (an error its process lived through): the edge's own hand-back.
        log.session.info('restart recovery: shutdown check found the process alive', { sessionId: sid })
        await this.deps.patchLoss(sid, (cur) => cur && cur.state === 'pending' ? { ...cur, state: 'skipped', reason: 'process is alive', told: true } : cur)
        this.shutdownChecks.delete(sid)
        await this.handBackIfOpen(record)
        return
      }
      seen = seen ?? await witness(record)
      // A witness waits for the host's answer only while the window runs.
      if ((seen && 'snap' in answer) || this.stopped || this.deps.now() - start >= checkMs) break
      await new Promise<void>((resolve) => { this.deps.setTimer(resolve, Math.min(seen ? 250 : 1_000, Math.max(0, checkMs - (this.deps.now() - start)))) })
    }
    if (seen === 'server_stopping' || this.stopped) {
      // This server is going away with the computer: the next boot classifies
      // the stamp, knowing the reboot it could not see yet.
      log.session.info('restart recovery: death is the host\'s shutdown, left to the next boot', {
        sessionId: sid, taskId: record.taskId ?? null, witness: seen,
      })
      return
    }
    const latest = (await this.deps.getSession(sid)) ?? record
    if (seen) {
      log.session.info('restart recovery: death is the host\'s shutdown', {
        sessionId: sid, taskId: record.taskId ?? null, host: record.host ?? null, witness: seen,
      })
      if (answer.snap) {
        const facts = factsFromSnapshot(answer.snap, Date.parse(record.lastActiveAt ?? ''))
        before.status = lostWork(facts).length === 0 ? 'idle' : 'running'
        before.permission = facts.pendingPermission
      }
      this.shutdownChecks.delete(sid)
      this.startClassify(latest, cause, before, false)
      return
    }
    log.session.info('restart recovery: no shutdown, the process died on its own', {
      sessionId: sid, taskId: record.taskId ?? null, host: record.host ?? null,
    })
    await this.deps.patchLoss(sid, (cur) => cur && cur.state === 'pending'
      ? { ...cur, state: 'skipped', reason: 'no shutdown: the process died on its own', ...(latest.statusRevision !== undefined ? { revision: latest.statusRevision } : {}) }
      : cur)
    this.shutdownChecks.delete(sid)
    await this.handBackIfOpen(record)
  }

  private async handBackIfOpen(record: SessionRecord): Promise<void> {
    const task = record.taskId ? await this.deps.getTask(record.taskId) : null
    if (record.taskId && (task?.phase === 'IN_PROGRESS' || task?.phase === 'TODO')) {
      await this.deps.handBack(record.taskId, record.claudeSessionId)
    }
  }

  private async classify(record: SessionRecord, cause: RestartLossCause, before: LossBefore, fallbackInFlight: boolean): Promise<void> {
    const sid = record.claudeSessionId
    const taskId = record.taskId!
    const nowIso = new Date(this.deps.now()).toISOString()
    // Stamp first: from here the loss survives a restart even if the facts
    // below take a while (a cold fold of a large stream file).
    // A re-report of a death already told about keeps that: one notice per death.
    const prior = record.restartLoss
    // Told by either server: on a host's row the leader keeps its own mark (sessions/told-copies.ts).
    const toldBefore = restartToldOf(record) && prior!.state !== 'resumed' && prior!.revision === record.statusRevision
    await this.deps.patchLoss(sid, () => ({ at: nowIso, cause, lost: [], state: 'pending', before }))
    const beforeActive = Date.parse(before.lastActiveAt ?? '')

    // A process that never read its first line has nothing on its host to fold: the line is the work.
    const snap = cause === 'start_died' ? null : await this.deps.fetchSnapshot(record)
    if (snap && snap.cliState !== 'dead') {
      // The host says the process lives: nothing was lost.
      await this.deps.patchLoss(sid, (cur) => cur && { ...cur, state: 'skipped', reason: 'process is alive', told: true })
      log.session.info('restart recovery: process is alive, nothing to recover', { sessionId: sid, cliState: snap.cliState })
      return
    }
    // A machine back at an earlier state folds an earlier turn: that one's end says nothing of this one.
    const earlier = !!snap && foldsEarlierState(snap, before.readTo, before.readEpoch)
    const facts = snap && !earlier
      ? factsFromSnapshot(snap, beforeActive)
      : factsFromRecord({
        process_status: (fallbackInFlight ? 'running' : before.status) as SessionRecord['process_status'],
        pendingPermission: before.permission ? { requestId: 'before-loss', receivedAt: '' } : undefined,
      })
    const turnError = snap && !earlier && endedOnError(snap) ? await this.deps.cutTurnError(record, snap) : null
    if (turnError) facts.turnError = turnError
    const task = await this.deps.getTask(taskId)
    // A start whose hand-back the error edge wrote before this took it on (the edge
    // and this run side by side): the line never ran, so the task still expects it.
    const phase = cause === 'start_died' && task?.phase === 'NEED_ACTION' ? 'IN_PROGRESS' : task?.phase ?? null
    const cwdOk = await this.deps.cwdExists(record)
    const taskDir = await this.deps.taskDir(taskId, record.host)
    let finalCause = cause
    let bootAt: string | undefined
    // A leader switch's stop is its own cause: the machine the session resumes on did not reboot under it.
    if (onThisMachine(record) && cause !== 'host_restart' && cause !== 'leader_switch') {
      const boot = this.deps.bootTimeMs()
      // The machine booted after this session last did anything: the reboot,
      // not a server restart, is what killed it.
      if (Number.isFinite(boot) && boot > beforeActive) {
        finalCause = 'machine_reboot'
        bootAt = new Date(boot).toISOString()
      }
    }
    const { verdict, reason } = classifyRestartLoss({ facts, phase, phaseUnknown: task?.phaseUnknown === true, cwdMissing: cwdOk === false })
    const lost = lostWork(facts)
    const loss: SessionRestartLoss = {
      at: nowIso,
      cause: finalCause,
      ...(bootAt ? { bootAt } : {}),
      lost,
      ...(facts.backgroundCount ? { backgroundCount: facts.backgroundCount } : {}),
      ...(turnError ? { turnError } : {}),
      phaseAtLoss: task?.phase ?? null,
      verdict,
      reason,
      state: verdict === 'resume' ? 'queued' : 'skipped',
      // Nothing to say to an idle session a server restart merely recycled.
      told: toldBefore || (lost.length === 0 && finalCause !== 'machine_reboot'),
      ...(record.cwd ? { cwd: record.cwd } : {}),
      ...(cwdOk === false ? { cwdMissing: true } : {}),
      ...(taskDir ? { taskDir } : {}),
      before,
      // Its line never ran, so it carries no restart notice: the line itself goes out.
      ...(cause === 'start_died' ? { told: true } : {}),
    }
    const latest = await this.deps.getSession(sid)
    if (latest?.statusRevision !== undefined) loss.revision = latest.statusRevision
    if (cause === 'start_died' && this.withdrawn.delete(sid)) {
      await this.deps.patchLoss(sid, (cur) => cur && { ...cur, state: 'skipped', reason: 'the process read its first line after all', told: true })
      this.classifying.delete(sid)
      if (latest) await this.handBackIfOpen(latest)
      return
    }
    const stored = await this.deps.patchLoss(sid, (cur) => (cur && cur.state === 'pending' ? loss : cur))
    log.session.info('restart recovery: classified', {
      sessionId: sid, taskId, verdict, reason, cause: finalCause, facts: facts.source,
      phase: task?.phase ?? null, lost, ...(turnError ? { turnError } : {}),
    })
    if (!stored || stored.state !== loss.state || stored.at !== loss.at) {
      // A withdraw landed while this classified (it left the settling to it).
      if (cause === 'start_died' && this.withdrawn.delete(sid)) {
        this.classifying.delete(sid)
        const rec = await this.deps.getSession(sid)
        if (rec) await this.handBackIfOpen(rec)
      }
      return
    }
    // Decided: the stored verdict speaks for this session from here (the
    // hand-back below must not be held off by our own bookkeeping).
    this.classifying.delete(sid)

    if (verdict === 'resume') {
      const spent = await this.spentAtLoss(latest ?? record)
      if (spent) {
        await this.giveUp(latest ?? record, spent)
        return
      }
      this.enqueue(sid, record, resumePriority(loss, beforeActive), this.deps.now() + this.cfg.delayMs)
      this.deps.emitNote(sid, taskId, finalCause === 'start_died'
        ? 'Start recovery: this session\'s process ended before it read its first message (a loaded machine, or a host that could not be reached). Walnut sends that message again by itself.'
        : `Restart recovery: ${finalCause === 'machine_reboot' ? 'the computer rebooted' : finalCause === 'leader_switch' ? 'a leader switch' : 'a restart'} killed this session while its work was in flight (${lost.join(', ')}). It will resume automatically.`)
      return
    }
    if (verdict === 'cwd_missing') {
      void Promise.resolve(this.deps.noteFolderGone?.(sid)).catch(() => {})
      this.deps.emitNote(sid, taskId, `Restart recovery: not resumed, because the working directory ${record.cwd ?? ''} no longer exists (the reboot cleared it). The session can continue in a new folder from its panel.`)
    }
    // Not started again: its held first line waits for the user's Retry.
    await this.settleHeld(sid, { park: notStartedReason(reason) })
    // Not resumed: the task gets the hand-back the guard held off, unless it
    // sits where a hand-back does not apply (WAITING, Main between turns).
    if ((task?.phase === 'IN_PROGRESS' || task?.phase === 'TODO') && !(task.isMain && verdict === 'settled')) {
      await this.deps.handBack(taskId, sid)
    }
  }

  /** After boot: pick up losses a previous run left unresolved. */
  async resumeUnfinished(): Promise<number> {
    if (!this.enabled) {
      await this.parkOrphanedHolds()
      // Rows a recovery released that still wait (recovery is off now): a Retry is the user's.
      for (const rec of await this.deps.listSessions().catch(() => [] as SessionRecord[])) {
        const loss = rec.restartLoss
        if (!loss?.releasedIds?.length || !UNSETTLED_LOSS.has(loss.state) || recoveryJudgedElsewhere(rec)) continue
        await this.deps.patchLoss(rec.claudeSessionId, (cur) => cur && { ...cur, state: 'skipped', reason: 'restart recovery is off' })
        await this.deps.parkQueued(rec.claudeSessionId, loss.releasedIds, notStartedReason('restart recovery is off')).catch(() => [])
      }
      return 0
    }
    let picked = 0
    for (const rec of await this.deps.listSessions()) {
      const loss = rec.restartLoss
      const sid = rec.claudeSessionId
      if (!loss || this.tracked(sid) || rec.archived || heldBySwitch(rec)) continue
      // The other side's loss (a host's row copied here, or this host's own while an older leader
      // recovers them): never picked up here, so one side resumes it.
      if (recoveryJudgedElsewhere(rec)) continue
      // A start death's own start was out when the server stopped: its outcome is
      // read afresh (live: back; held again or nothing: started again or given up).
      const startOut = loss.cause === 'start_died' && loss.state === 'sent'
      if (loss.state !== 'pending' && loss.state !== 'queued' && !startOut) continue
      if (loss.by === 'pod') {
        // Its pod's recovery goes on after a restart too; one that ended without it leaves it to this one.
        if (await this.deps.podComesBack?.(rec).catch(() => true) ?? true) continue
        await this.deps.patchLoss(sid, (cur) => cur && { ...cur, by: undefined, told: false })
        if (lossAge(loss, this.deps.now()) > this.waitCap(loss)) {
          await this.giveUp(rec, 'its machine was lost, and it was not brought back in time')
          continue
        }
      }
      if (lossAge(loss, this.deps.now()) > this.waitCap(loss)) {
        // Past its wait while the server was down: a start death, or rows it released,
        // end here as at a give-up (held and still-queued rows parked for a Retry),
        // never left for a reconnect to run hours later.
        if (loss.cause === 'start_died' || loss.releasedIds?.length) await this.giveUp(rec, 'the session did not start again in time')
        continue
      }
      if (isLive(rec) && !loss.before?.startSent) {
        await this.deps.patchLoss(sid, (cur) => cur && { ...cur, state: 'resumed', reason: 'came back' })
        // Its session runs again: a line still held for its start goes out to it, as fire would.
        await this.settleHeld(sid, 'deliver')
        continue
      }
      picked++
      // The facts of the death were stored with the stamp (the record itself
      // has been rewritten since).
      const before = loss.before ?? { status: rec.process_status, lastActiveAt: rec.lastActiveAt, permission: !!rec.pendingPermission }
      if (loss.state === 'pending') {
        this.startClassify(rec, loss.cause, before, false)
      } else if (startOut) {
        await this.deps.patchLoss(sid, (cur) => cur && cur.state === 'sent' ? { ...cur, state: 'queued' } : cur)
        this.enqueue(sid, rec, resumePriority(loss, Date.parse(before.lastActiveAt ?? '')), this.deps.now() + this.cfg.delayMs)
      } else {
        // Queued on the way down (sessions/shutdown-death.ts): the machine then rebooted, which that server could not see.
        const boot = this.deps.bootTimeMs()
        if (onThisMachine(rec) && loss.cause === 'server_restart' && Number.isFinite(boot) && boot > lossClock(loss)) {
          await this.deps.patchLoss(sid, (cur) => cur && { ...cur, cause: 'machine_reboot', bootAt: new Date(boot).toISOString() })
        }
        this.enqueue(sid, rec, resumePriority(loss, Date.parse(before.lastActiveAt ?? '')), this.deps.now() + this.cfg.delayMs)
      }
    }
    await this.parkOrphanedHolds()
    if (picked) log.session.info('restart recovery: picked up unfinished recoveries', { count: picked })
    return picked
  }

  private enqueue(sid: string, row: Pick<SessionRecord, 'host' | 'judge'>, priority: number, notBefore: number): void {
    if (this.stopped) return
    const host = row.host
    this.queue.set(sid, { sid, hostKey: host ?? LOCAL_HOST, local: onThisMachine(row), priority, notBefore })
    log.session.info('restart recovery: queued', { sessionId: sid, host: host ?? LOCAL_HOST, queueDepth: this.queue.size })
    this.pump()
  }

  private inFlightOn(hostKey: string): Set<string> {
    let set = this.inFlight.get(hostKey)
    if (!set) { set = new Set(); this.inFlight.set(hostKey, set) }
    return set
  }

  private arm(at: number): void {
    if (this.stopped) return
    if (this.timer && this.timerAt <= at) return
    if (this.timer) this.deps.clearTimer(this.timer)
    this.timerAt = at
    this.timer = this.deps.setTimer(() => { this.timer = null; this.pump() }, Math.max(0, at - this.deps.now()))
  }

  /** Start every resume the caps allow now; arm a timer for the next one. */
  pump(): void {
    if (this.stopped) return
    const now = this.deps.now()
    let next = Infinity
    const items = [...this.queue.values()].sort((a, b) => a.priority - b.priority)
    for (const item of items) {
      if (item.notBefore > now) { next = Math.min(next, item.notBefore); continue }
      const flying = this.inFlightOn(item.hostKey)
      if (flying.size >= this.cfg.concurrency) continue
      const slot = this.hostNextStart.get(item.hostKey) ?? 0
      if (slot > now) { next = Math.min(next, slot); continue }
      if (item.local) {
        const load = this.deps.loadPerCpu(this.cfg.maxLoadPerCpu)
        if (load > this.cfg.maxLoadPerCpu) {
          item.gatedSince ??= now
          // Past the wait the queue goes on, but one at a time.
          if (now - item.gatedSince < this.cfg.loadWaitMs || flying.size > 0) {
            if (item.gatedSince === now) log.session.info('restart recovery: waiting for the machine to settle', { load: Number(load.toFixed(2)), max: this.cfg.maxLoadPerCpu })
            next = Math.min(next, now + RECHECK_MS)
            continue
          }
        }
      }
      this.queue.delete(item.sid)
      flying.add(item.sid)
      this.hostNextStart.set(item.hostKey, now + this.cfg.staggerMs)
      void this.fire(item).finally(() => {
        flying.delete(item.sid)
        this.pump()
      })
    }
    if (next < Infinity) this.arm(next)
  }

  private async giveUp(rec: SessionRecord, reason: string): Promise<void> {
    const loss = await this.deps.patchLoss(rec.claudeSessionId, (cur) => cur && { ...cur, state: 'gave_up', reason, revision: rec.statusRevision })
    await this.settleHeld(rec.claudeSessionId, { park: notStartedReason(reason) })
    // Rows it released that still wait (a host that never took them): the user's
    // now, so a reconnect must not run them behind their back.
    if (loss?.releasedIds?.length) {
      const parked = await this.deps.parkQueued(rec.claudeSessionId, loss.releasedIds, notStartedReason(reason)).catch(() => [] as string[])
      if (parked.length) log.session.info('start recovery: released rows still queued, parked at the give-up', { sessionId: rec.claudeSessionId, messageIds: parked })
    }
    log.session.warn('restart recovery: gave up', { sessionId: rec.claudeSessionId, taskId: rec.taskId, reason })
    this.deps.emitNote(rec.claudeSessionId, rec.taskId, `Restart recovery gave up: ${clause(reason)}. The task needs you now.`)
    // Decided: its own bookkeeping must not hold off the hand-back below (holdsHandBack).
    this.untrack(rec.claudeSessionId)
    if (rec.taskId) {
      const task = await this.deps.getTask(rec.taskId)
      if (task?.phase === 'IN_PROGRESS') await this.deps.handBack(rec.taskId, rec.claudeSessionId)
    }
  }

  /** Rows a start death held that no recovery here owns (the server stopped mid-way, recovery is off): a Retry is the user's. */
  private async parkOrphanedHolds(): Promise<void> {
    for (const sid of await this.deps.sessionsWithHeld().catch(() => [] as string[])) {
      if (this.tracked(sid) || this.askingAfterStop.has(sid)) continue
      // Stopped while its start was not answered: its machine is asked on.
      const loss = this.enabled ? (await this.deps.getSession(sid).catch(() => null))?.restartLoss : undefined
      if (loss?.cause === 'start_died' && loss.before?.startSent) { void this.askAfterStop(sid); continue }
      await this.settleHeld(sid, { park: notStartedReason('Walnut restarted before it could start the session again') })
    }
  }

  private untrack(sid: string): void {
    this.classifying.delete(sid)
    this.queue.delete(sid)
    for (const set of this.inFlight.values()) set.delete(sid)
  }

  private requeue(item: QueueItem, delayMs: number): void {
    this.queue.set(item.sid, { ...item, notBefore: this.deps.now() + delayMs })
  }

  /** The wait for room is over, or something else holds it now: what it took is kept apart from the loss's age (lossAge). */
  private async endRoomWait(sid: string, loss: SessionRestartLoss): Promise<SessionRestartLoss> {
    if (!loss.roomSince) return loss
    const over = { roomSince: undefined, roomMs: (loss.roomMs ?? 0) + Math.max(0, this.deps.now() - Date.parse(loss.roomSince) || 0) }
    await this.deps.patchLoss(sid, (cur) => cur && { ...cur, ...over })
    return { ...loss, ...over }
  }

  /**
   * A start that went out and was never answered: its machine's own record says whether its words are in the session
   * (deps.startThere). In it: nothing goes out again, and its row leaves the queue. Not in it, or no such session
   * there: true, the start is given once more, under the same id. No word yet: asked again, for as long as a start
   * that never went out waits for its host; past that the words wait for a Retry.
   */
  private async neverReachedIt(item: QueueItem, rec: SessionRecord, loss: SessionRestartLoss): Promise<boolean> {
    const sid = item.sid
    const said = await (this.deps.startThere?.(rec) ?? Promise.resolve(null)).catch(() => null)
    if (said?.words === 'there') {
      await this.deps.heldWereRead?.(sid)
      await this.deps.patchLoss(sid, (cur) => cur && { ...cur, state: 'skipped', reason: 'its machine had the start and its words', told: true })
      log.session.info('start recovery: the machine had the start; its words are in the session', { sessionId: sid, host: item.hostKey, open: said.open })
      // Decided: its own bookkeeping must not hold off the hand-back (holdsHandBack).
      this.untrack(sid)
      if (!said.open) await this.handBackIfOpen(rec)
      return false
    }
    if (said?.words === 'none') {
      // Still a start that went out: what was written since waits until its words are back in line (firstWordsUnsettled), and a later try asks again.
      log.session.info('start recovery: the machine never had the words of the start; it is given once more', { sessionId: sid, host: item.hostKey })
      return true
    }
    if (said?.words === 'refused') {
      await this.giveUp(rec, `Claude Code on ${hostName(rec)} ended the message unread`)
      return false
    }
    if (lossAge(loss, this.deps.now()) > this.waitCap(loss)) await this.giveUp(rec, `its host ${rec.host ?? ''} did not say whether the session started`.replace('  ', ' '))
    else this.requeue(item, RECHECK_MS)
    return false
  }

  /**
   * A start that went out and was never answered, and its recovery is off (the session was stopped meanwhile): its
   * machine may have run the words all the same, so it is asked before they read as not delivered. In the session: they
   * leave the queue. Not there, or nobody could say for as long as a start waits for its host: they go where a
   * stop's messages go. Not counted as recovering (tracked): nothing is started, and the task's hand-back waits for nothing.
   */
  private async askAfterStop(sid: string): Promise<void> {
    if (this.askingAfterStop.has(sid)) return
    this.askingAfterStop.add(sid)
    try {
      while (!this.stopped) {
        const rec = await this.deps.getSession(sid)
        if (!rec?.restartLoss) return
        const said = await (this.deps.startThere?.(rec) ?? Promise.resolve(null)).catch(() => null)
        if (said?.words === 'there') {
          await this.deps.heldWereRead?.(sid)
          log.session.info('start recovery: the stopped session had read the words of its start', { sessionId: sid })
          return
        }
        if ((said && said.words !== 'coming') || lossAge(rec.restartLoss, this.deps.now()) > this.waitCap(rec.restartLoss)) {
          await this.settleHeld(sid, rec.archived ? { park: notStartedReason('the session was archived') } : 'deliver')
          return
        }
        await new Promise<void>((resolve) => { this.deps.setTimer(resolve, RECHECK_MS) })
      }
    } catch (err) {
      log.session.warn('start recovery: asking after a stop failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
      await this.settleHeld(sid, 'deliver')
    } finally {
      this.askingAfterStop.delete(sid)
    }
  }

  private async fire(item: QueueItem): Promise<void> {
    const sid = item.sid
    try {
      const rec = await this.deps.getSession(sid)
      let loss = rec?.restartLoss
      // Queued while this side recovered it, and now the other side's (an older host came back newer,
      // a leader rolled back): that side resumes it, never both. Its loss is that side's field.
      if (rec && recoveryJudgedElsewhere(rec)) {
        log.session.info('restart recovery: dropped, the other side recovers it now', { sessionId: sid, host: rec.host ?? null })
        return
      }
      if (this.withdrawn.delete(sid) || !rec || rec.archived || heldByPersonStop(rec) || !loss || loss.state !== 'queued' || loss.by === 'pod' || !rec.taskId) {
        log.session.info('restart recovery: dropped, record changed', { sessionId: sid, state: loss?.state ?? null })
        if (rec && heldByPersonStop(rec)) await this.deps.patchLoss(sid, (cur) => cur?.state === 'queued' ? { ...cur, state: 'skipped', reason: 'the user stopped the session' } : cur).catch(() => undefined)
        if (rec && !rec.archived && loss?.cause === 'start_died' && loss.before?.startSent) void this.askAfterStop(sid)
        else await this.settleHeld(sid, rec && !rec.archived ? 'deliver' : { park: notStartedReason('the session was archived') })
        return
      }
      if (loss.cause === 'start_died' && loss.before?.startSent) {
        if (!await this.neverReachedIt(item, rec, loss)) return
      } else if (isLive(rec)) {
        // A human, a peer or a trigger got there first; the note rode on it
        // (marking it told). A record that reads live with no message behind it
        // may be a dead process's own last word: a runner the server had attached
        // reports the death as a turn end and rewrites the record (2026-11-04).
        // The host says which.
        // (A resume of ours that waited in the queue for the host is a message behind it.)
        const ask = !restartToldOf(rec) && !loss.waitingHost
        const snap = ask ? await this.deps.fetchSnapshot(rec).catch(() => null) : null
        // An ACP session has no fold: its worker says it (a message that waited since before the restart went in).
        const worker = ask && !snap ? await this.deps.acpWorkerAlive?.(rec).catch(() => null) ?? null : null
        // No fold proves nothing either way (a reboot that cleared the stream
        // files gives none at all): ask again for a few minutes, then resume
        // anyway. The host's one-CLI-per-session guard refuses a spawn over a
        // live CLI, so a resume of a session that lives costs nothing.
        if (ask && !snap && worker === null && this.deps.now() - lossClock(loss) < NO_FOLD_GRACE_MS) {
          this.requeue(item, 60_000)
          return
        }
        if (!ask || worker || (snap && snap.cliState !== 'dead')) {
          await this.deps.patchLoss(sid, (cur) => cur && { ...cur, state: 'resumed', reason: 'resumed by another message', waitingHost: undefined })
          // The session runs again: its held first line follows that message.
          await this.settleHeld(sid, 'deliver')
          return
        }
        log.session.info('restart recovery: the record reads live but its host says the process is dead', { sessionId: sid, status: rec.process_status })
      }
      const task = await this.deps.getTask(rec.taskId)
      if (!task || task.phase !== loss.phaseAtLoss) {
        await this.deps.patchLoss(sid, (cur) => cur && { ...cur, state: 'skipped', reason: `task moved to ${task?.phase ?? 'nothing'}`, revision: rec.statusRevision })
        log.session.info('restart recovery: skipped, task phase changed', { sessionId: sid, was: loss.phaseAtLoss, now: task?.phase ?? null })
        await this.settleHeld(sid, { park: notStartedReason(`the task moved to ${task?.phase ?? 'nothing'}`) })
        if (loss.releasedIds?.length) await this.deps.parkQueued(sid, loss.releasedIds, notStartedReason(`the task moved to ${task?.phase ?? 'nothing'}`)).catch(() => [])
        return
      }
      const held = loss.waitingHost
      if (held) {
        // Its resume is still in the session's queue, put back when the host's
        // daemon could not take it; the daemon's reconnect delivers it. Nothing
        // is sent again and no attempt is spent while it waits.
        if (await this.deps.pendingMessages(sid) > 0) {
          loss = await this.endRoomWait(sid, loss)
          if (lossAge(loss, this.deps.now()) > this.waitCap(loss)) {
            // A resume that goes out after the hand-back would start work the user now owns.
            // (A start death's line is the user's own, never dropped: it stays queued for the host.)
            if (held.messageId && loss.cause !== 'start_died') await this.deps.dropMessage(sid, held.messageId)
            await this.giveUp(rec, `${hostName(rec)} could not take the resume within ${Math.round(this.waitCap(loss) / 3_600_000)} h of the restart (last error: ${held.error})`)
            return
          }
          this.requeue(item, HOST_WAIT_RECHECK_MS)
          return
        }
        // The batch left the queue without bringing the session back: judge it afresh.
        await this.deps.patchLoss(sid, (cur) => cur && { ...cur, waitingHost: undefined })
      }
      const owner = await this.deps.recoveryOwner(rec)
      // Its host is gone now: from here it waits for the host, which has its own limit, not for room.
      if (owner === 'unknown') loss = await this.endRoomWait(sid, loss)
      if (owner === 'daemon') {
        await this.deps.patchLoss(sid, (cur) => cur && { ...cur, state: 'skipped', reason: 'the Walnut server on its host supervises it', revision: rec.statusRevision })
        await this.settleHeld(sid, 'deliver')
        return
      }
      if (owner === 'unknown') {
        if (lossAge(loss, this.deps.now()) > this.waitCap(loss)) {
          await this.giveUp(rec, `its host ${rec.host ?? ''} did not come back`.replace('  ', ' '))
          return
        }
        log.session.info('restart recovery: host not connected, will retry', { sessionId: sid, host: item.hostKey })
        // A start is somebody waiting for their first answer: looked at again sooner.
        this.requeue(item, loss.cause === 'start_died' ? RECHECK_MS : 60_000)
        return
      }
      const attempts = this.attemptsSpent(rec) + 1
      if (attempts > this.cfg.maxAttempts) {
        await this.giveUp(rec, `${this.cfg.maxAttempts} resume attempts failed`)
        return
      }
      // One room for recovery and for the messages that wait to resume other sessions there: without it
      // the two would each fill the host. Asked before the attempt counts, so a wait spends none.
      if (this.deps.takeRoom && !await this.deps.takeRoom(sid)) {
        if (!loss.roomSince) await this.deps.patchLoss(sid, (cur) => cur && { ...cur, roomSince: new Date(this.deps.now()).toISOString() })
        this.requeue(item, RECHECK_MS)
        return
      }
      loss = await this.endRoomWait(sid, loss)
      // Persist BEFORE sending: if the send wedges or the server dies mid-resume,
      // the attempt must still count, or a crash loop gets unlimited retries.
      await this.deps.noteAttempt(sid, attempts, rec.status_reason, [...this.budget(rec).times, new Date(this.deps.now()).toISOString()])
      log.session.info('restart recovery: resuming', {
        sessionId: sid, taskId: rec.taskId, host: item.hostKey, attempt: attempts, lost: loss.lost,
      })
      if (this.stopped) return
      const revBefore = rec.statusRevision
      const liveBefore = isLive(rec)
      // A delivery the host's daemon could not take puts the batch back in the
      // queue and says so only on the bus (the record is left as it was), and it
      // can say so before the send returns: listen first.
      const resumeKey = restartResumeKey(sid)
      const undelivered: { error?: string; messageId: string } = { messageId: eventRowId(resumeKey) }
      const stopListening = this.deps.onDeliveryFailed(sid, (error) => { undelivered.error = error })
      try {
        // A first line its process never read is still queued, held (whatever death
        // recovery took on first): that line is the work, and goes out as it was.
        const released = await this.deps.releaseHeld(sid, rec.taskId)
        if (released.length > 0) {
          undelivered.messageId = released[0]
          await this.deps.patchLoss(sid, (cur) => cur && { ...cur, releasedIds: [...new Set([...(cur.releasedIds ?? []), ...released])] })
        } else if (loss.cause === 'start_died') {
          // Its line is neither held nor queued: there is nothing to start it on, and
          // nothing proves it ran. The task is the user's again, said so.
          // A row being written right now (a reconnect's delivery) is in flight, not gone.
          if (await this.deps.unsettledMessages(sid) === 0) {
            await this.giveUp(rec, 'its first line is no longer in the session\'s queue')
            return
          }
        } else {
          // An attempt goes onto the resume still queued, never a copy beside it: one whose row its
          // host has not taken yet (asleep) queued one more each attempt and each boot (2026-12-14,
          // 6 copies of one wake on a sleeping host). A resume that ran is gone, so the next is new.
          if (this.deps.wakeRowId) undelivered.messageId = await this.deps.wakeRowId(sid, resumeKey)
          const row = await this.deps.send(sid, RESUME_MESSAGE, { source: AUTO_RECOVER_SOURCE, taskId: rec.taskId, messageId: undelivered.messageId })
          // The queue may fold it onto another row of the same resume (its lock's look): keep that row's id.
          const stored = (row as { id?: unknown } | undefined)?.id
          if (typeof stored === 'string') undelivered.messageId = stored
        }
        const sentAt = new Date(this.deps.now()).toISOString()
        await this.deps.patchLoss(sid, (cur) => cur && cur.state === 'queued' ? { ...cur, state: 'sent', sentAt } : cur)
        await this.settle(item, attempts, revBefore, undelivered, liveBefore)
      } finally {
        stopListening()
      }
    } catch (err) {
      log.session.warn('restart recovery: resume failed', {
        sessionId: sid, error: err instanceof Error ? err.message : String(err),
      })
      // Back into the queue: the budget check above bounds the retries.
      const rec = await this.deps.getSession(sid).catch(() => null)
      if (rec?.restartLoss && rec.restartLoss.by !== 'pod' && (rec.restartLoss.state === 'queued' || rec.restartLoss.state === 'sent')) {
        await this.deps.patchLoss(sid, (cur) => cur && { ...cur, state: 'queued' }).catch(() => null)
        this.requeue(item, this.cfg.retryDelayMs)
      }
    }
  }

  /** The host's fold says the process lives (no answer is not a yes). */
  private async hostSaysAlive(rec: SessionRecord): Promise<boolean> {
    const snap = await this.deps.fetchSnapshot(rec).catch(() => null)
    return !!snap && snap.cliState !== 'dead'
  }

  /** Hold the slot until the session is back, its spawn failed, or the timeout. */
  private async settle(item: QueueItem, attempt: number, revBefore: number | undefined, undelivered: { error?: string; messageId?: string }, liveBefore = false): Promise<void> {
    const deadline = this.deps.now() + this.cfg.settleTimeoutMs
    let polls = 0
    while (!this.stopped && this.deps.now() < deadline) {
      polls++
      await new Promise<void>((resolve) => { this.deps.setTimer(resolve, SETTLE_POLL_MS) })
      // Stopped meanwhile: no more is read (the store may be gone by now).
      if (this.stopped) return
      const rec = await this.deps.getSession(item.sid)
      // Its pod went back to an earlier state meanwhile, and that recovery has it now.
      if (!rec || rec.restartLoss?.by === 'pod') return
      // A record that already read live before the send is back once its status
      // moved (the respawn writes one), else when its host says so (asked on the
      // first poll, then every 5th).
      if (isLive(rec) && (!liveBefore || rec.statusRevision !== revBefore
        || ((polls === 1 || polls % 5 === 0) && await this.hostSaysAlive(rec)))) {
        await this.deps.patchLoss(item.sid, (cur) => cur && { ...cur, state: 'resumed', reason: `resumed (attempt ${attempt})`, waitingHost: undefined })
        log.session.info('restart recovery: session is back', { sessionId: item.sid, attempt })
        return
      }
      if (undelivered.error !== undefined && await this.deps.pendingMessages(item.sid) > 0) {
        await this.waitForHost(item, rec, attempt, undelivered.error, undelivered.messageId)
        return
      }
      // Only an error written after the send is this spawn's failure. So is a start
      // whose process ended before it read its line again, whatever the record says:
      // the runner held its rows once more (a stop written as 'stopped' would
      // otherwise leave them held past the settle window).
      if ((rec.process_status === 'error' && rec.statusRevision !== revBefore)
        || (!isLive(rec) && (await this.deps.sessionsWithHeld().catch(() => [] as string[])).includes(item.sid))) {
        log.session.warn('restart recovery: resume spawn failed, will retry', { sessionId: item.sid, attempt, error: rec.errorMessage ?? null })
        await this.deps.patchLoss(item.sid, (cur) => cur && { ...cur, state: 'queued' })
        this.requeue(item, this.cfg.retryDelayMs)
        return
      }
    }
    // Still not back: the message waits in the session's queue, which owns its
    // delivery from here. The loss stays 'sent' and stops holding the phase
    // once the host-wait window passes.
  }

  /**
   * The host could not take the resume: the same infra loss as a host that is
   * offline, not a failed attempt. A session daemon may be unable to start for a
   * long time, for example when the OS login session has ended ("port file not
   * created within 30s"). If each resume used up an attempt, the tasks would be
   * handed back as if they waited on the user. So the attempt is given back, the
   * task stays held, and the queued message goes out when the daemon serves again.
   */
  private async waitForHost(item: QueueItem, rec: SessionRecord, attempt: number, error: string, messageId?: string): Promise<void> {
    await this.deps.noteAttempt(item.sid, Math.max(0, attempt - 1), rec.status_reason, this.budget(rec).times.slice(0, -1))
    const since = new Date(this.deps.now()).toISOString()
    await this.deps.patchLoss(item.sid, (cur) => cur && {
      ...cur, state: 'queued', reason: `waiting for ${hostName(rec)}: ${error}`,
      waitingHost: {
        since: cur.waitingHost?.since ?? since, error: error.slice(0, 300),
        ...(messageId ?? cur.waitingHost?.messageId ? { messageId: messageId ?? cur.waitingHost?.messageId } : {}),
      },
    })
    log.session.warn('restart recovery: the host could not take the resume, waiting for it', { sessionId: item.sid, host: item.hostKey, error })
    this.requeue(item, HOST_WAIT_RECHECK_MS)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) this.deps.clearTimer(this.timer)
    this.timer = null
    this.queue.clear()
    this.hostNextStart.clear()
  }

  /** When the loss of this session now being classified was taken on (ms): its row does not say it yet. */
  takenOnAt(sessionId: string): number | undefined { return this.classifying.get(sessionId) }

  // ── Test-only introspection ──
  hasPending(sessionId: string): boolean { return this.tracked(sessionId) }
  queuedIds(): string[] { return [...this.queue.values()].sort((a, b) => a.priority - b.priority).map((i) => i.sid) }
  inFlightIds(hostKey = LOCAL_HOST): string[] { return [...(this.inFlight.get(hostKey) ?? [])] }
}

// ── Module wiring ────────────────────────────────────────────────────────────

let instance: SessionAutoRecover | null = null

export function startSessionAutoRecover(
  cfg: AutoRecoverConfig = resolveAutoRecoverConfig(),
  deps: Partial<AutoRecoverDeps> = {},
): { stop: () => void; instance: SessionAutoRecover } {
  const sar = new SessionAutoRecover(cfg, deps)
  instance = sar
  // The runner reports a process that ended before it read its first line (sessions/start-recovery.ts).
  setStartDeathHandler({
    take: (sid, sent) => sar.takeStartDeath(sid, sent),
    withdraw: (sid) => sar.withdrawStartDied(sid),
    owns: (sid) => sar.ownsStartDeath(sid),
    takeCut: (sid, readTo) => sar.takeCutTurn(sid, readTo),
  })
  bus.subscribe('session-auto-recover', sar.handleEvent, {
    global: true,
    interest: ['session:deleted', 'session:result'],
  })
  log.session.info('auto-recover watcher started', {
    enabled: cfg.enabled, delayMs: cfg.delayMs, staggerMs: cfg.staggerMs, concurrency: cfg.concurrency,
    maxAttempts: cfg.maxAttempts, maxLoadPerCpu: cfg.maxLoadPerCpu,
  })
  return {
    stop: () => {
      bus.unsubscribe('session-auto-recover')
      setStartDeathHandler(null)
      sar.stop()
      if (instance === sar) instance = null
    },
    instance: sar,
  }
}

/**
 * Restart and start recovery's row of the session's turn (sessions/turn-run.ts). It holds a failed or
 * dead end only (a clean answer is no death to undo), for as long as holdsHandBack does; a resume it
 * already sent is the resumed session's own turn end, whose errors hand back as usual (not a first
 * line sent again, start_died: a process that dies before reading it is that attempt's failure, which
 * recovery retries).
 */
export const turnRetrier: TurnRetrier<'restart_recovery'> = {
  reason: 'restart_recovery',
  sources: [AUTO_RECOVER_SOURCE],
  // A process that ended before it read its first line: recovery sends that line again (sessions/start-recovery.ts).
  // A turn its process left unfinished, taken on as it ended (takeCutTurn): its end is no hand-back.
  takes: (end) => (end.event === 'error' && end.startRecovery === true)
    || (end.event === 'result' && end.processDied === true && (!!instance?.recovering(end.sessionId) || podCarriesOn(end.record?.restartLoss))),
  wait: (rec, q) => {
    if (!q.failed) return null
    const loss = rec.restartLoss
    if (q.ownEnd && loss?.state === 'sent' && loss.cause !== 'start_died') return null
    // Its pod's recovery brings it back, restart recovery on or off.
    if (loss && !rec.archived && podCarriesOn(loss)) return { reason: 'restart_recovery', loss: { state: loss.state, cause: loss.cause } }
    if (!instance) return null
    if (!instance.holdsHandBack(rec)) return null
    // Only a loss that waits for its resume speaks for this death in words (an older one may be stale).
    return { reason: 'restart_recovery', ...(loss && (loss.state === 'queued' || loss.state === 'sent') ? { loss: { state: loss.state, cause: loss.cause } } : {}) }
  },
  // A loss stays on the record after it is decided: a give-up speaks only for the death it decided.
  stop: (rec) => rec.restartLoss?.state === 'gave_up' && rec.restartLoss.revision === rec.statusRevision
    ? { reason: 'restart_recovery', loss: { state: 'gave_up', cause: rec.restartLoss.cause } } : null,
}

export function getSessionAutoRecover(): SessionAutoRecover | null {
  return instance
}

/**
 * Convenience for the runtime discovery sites (daemon reconnect, health
 * monitor): take a lost session on if the watcher is running. Returns true when
 * taken, so the caller knows not to advance the task phase behind it.
 */
export function scheduleSessionAutoRecover(record: SessionRecord, cause?: StatusReason): boolean {
  return instance?.schedule(record, cause) ?? false
}

/**
 * Startup catch-up: every session the reconciler found dead after this boot,
 * with its record as it stood before (its last projected status).
 */
export async function recoverAfterBoot(dead: SessionRecord[], before: Map<string, SessionRecord>): Promise<{ taken: number; picked: number }> {
  const sar = instance
  // Turned off in config (no instance): rows a past recovery held or released still
  // go to a Retry (resumeUnfinished's disabled path), never stay waiting on it.
  if (!sar) {
    await new SessionAutoRecover({ ...resolveAutoRecoverConfig(), enabled: false }).resumeUnfinished().catch((err) => {
      log.session.warn('restart recovery (off): settling rows a past recovery held failed', { error: err instanceof Error ? err.message : String(err) })
    })
    return { taken: 0, picked: 0 }
  }
  let taken = 0
  for (const rec of dead) {
    // The reconciler's own stamp ('server_restart') is the infra fact here. A
    // record it only tidied (an 'error' that had died before this boot) was not
    // killed by the restart.
    if (rec.process_status !== 'stopped' || rec.status_reason !== 'server_restart') continue
    if (sar.noteLoss(rec, 'server_restart', before.get(rec.claudeSessionId), { requireInfra: false })) taken++
  }
  const picked = await sar.resumeUnfinished()
  return { taken, picked }
}
