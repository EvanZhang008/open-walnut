/**
 * Applying a daemon's trigger events to the cron store.
 *
 * Lives inside the cron module because every write here needs the same
 * discipline the timer uses: take the two-layer lock, RELOAD the store (another
 * process may have rewritten it while a fire was being delivered), mutate, then
 * persist. The 2026-08-04 re-fire storm is what a blind write costs.
 *
 * What is deliberately NOT here: what a fire MEANS. The routines layer passes a
 * `deliver` callback (it owns the envelope and the executor), so this file only
 * decides bookkeeping — dedup, history, error counting, next check time.
 */

import { MAX_CONSECUTIVE_CHECK_ERRORS, STRAIN_RECHECK_MS, checkStrainOf, isHostDelivery, isMachineFaultKind, isStrainFault, strainRecheckMs } from '../../providers/trigger-check-core.js';
import type { MachineFaultKind, TriggerCheckedEvent, TriggerFiredEvent } from '../../providers/trigger-check-core.js';
import { UNREADABLE_ERROR_PREFIX } from '../../providers/trigger-unreadable-core.js';
import type { CronEvent, CronJob, CronServiceState, OwedFire, SentInfo } from './types.js';
import { landedIn, landedSummary } from './held-fires.js';
import { recordCheckBatched, type CheckRecord } from './trigger-check-batch.js';
import { sendWithin } from '../../lib/send-deadline.js';
import { WALNUT_HOME } from '../../constants.js';
import { diskStampOf, ensureLoaded, persist } from './store.js';
import { isHostReplicaProgram } from '../server-role.js';
import { applyJobResult, emit, locked } from './timer.js';
import { applyClockRun, clockTenureOf, owedClockVerdict, settleClockNext } from './clock-fire.js';
import {
  appendAudit, auditDelivery, auditWarnings, checkedAuditEntry, firedAuditEntry, injectedPreview, insertAuditByTime, mergeFireAttempt,
  TRIGGER_CHECK_LOG_MAX, TRIGGER_FIRE_LOG_MAX,
} from './trigger-audit.js';
import { checkErrorText, isTimeLimitError, timeLimitSeconds } from './trigger-time-limit.js';
import { beginOutwardSend, doorRefusalMessage, knownOpBy, knownOpOfEarlierRun, knownOpState, registersOps, reportOutwardSend } from '../leader/switch/doors.js';

/** The most fired ids kept for a trigger that owes something by a time (CronJobState.dueFired). */
const DUE_FIRED_MAX = 20;
/** A fire's delivery must not hang the socket handler that started it. */
const DELIVER_TIMEOUT_MS = 2 * 60_000;
/**
 * A transiently failing delivery is never given up (2026-11-23, the user: "我们任何时候不应该造成这个
 * message loss，而且有 error 的话一直会 retry"): the fire stays unacked, so the daemon keeps replaying
 * it (about once a minute), until a try lands. The first FIRE_DELIVERY_FAST_ATTEMPTS tries go on each
 * replay, enough to ride out a tunnel flap. After that a try waits fireRetryWaitMs from the last one,
 * growing to an hour, so a session that cannot start is not re-spawned every minute: a replay that
 * comes before the next try is due delivers nothing and is answered as a retry again.
 */
export const FIRE_DELIVERY_FAST_ATTEMPTS = 3;
/** The waits after the FIRE_DELIVERY_FAST_ATTEMPTS-th failure and the ones after it; then FIRE_RETRY_EVERY_MS for good. */
export const FIRE_RETRY_BACKOFF_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 30 * 60_000] as const;
export const FIRE_RETRY_EVERY_MS = 60 * 60_000;

/**
 * How long after its last try a fire that failed `failures` times waits for the next one. The same
 * schedule as sessions/delivery-retry.ts (copied, so the cron module needs nothing from sessions).
 */
export function fireRetryWaitMs(failures: number): number {
  if (failures < FIRE_DELIVERY_FAST_ATTEMPTS) return 0;
  return FIRE_RETRY_BACKOFF_MS[failures - FIRE_DELIVERY_FAST_ATTEMPTS] ?? FIRE_RETRY_EVERY_MS;
}

/**
 * Why a failed check is no strike against its script: the machine failed it, it could not read its source,
 * or it ran while no server took its report (`reported_late`, cron/types.ts reportedLate).
 */
export type NotCountedReason = MachineFaultKind | 'unreadable' | 'reported_late';

/** The reason, or undefined for an error that counts. `fault`: the machine's, after its one excuse (strainExcusedAtMs). */
function notCountedReason(event: TriggerCheckedEvent, fault: MachineFaultKind | undefined): NotCountedReason | undefined {
  if (event.outcome !== 'error') return undefined;
  if (fault) return fault;
  // A replay never carries the flag (the host's state file keeps none): its words say it, and it only shows.
  if (event.unreadable === true || (event.replay === true && (event.error ?? '').startsWith(UNREADABLE_ERROR_PREFIX))) return 'unreadable';
  return event.replay === true ? 'reported_late' : undefined;
}

/** The same reason as a stored row says it (the history row, the last check). */
function reasonFields(why: NotCountedReason | undefined): { fault?: MachineFaultKind; unreadable?: true; reportedLate?: true } {
  if (why === undefined) return {};
  if (why === 'unreadable') return { unreadable: true };
  return why === 'reported_late' ? { reportedLate: true } : { fault: why };
}

export interface TriggerCheckedApplied {
  found: boolean;
  /** True when this check crossed MAX_CONSECUTIVE_CHECK_ERRORS and was disabled. */
  disabled: boolean;
  /** Duplicate or older report; it must not add errors, audit rows or notices. */
  ignored?: true;
  jobName?: string;
  host?: string;
  consecutiveErrors?: number;
  /** The check's error as stored and told: a deadline kill names the limit (trigger-time-limit.ts). */
  error?: string;
  /** The check's time limit in seconds. */
  timeLimitSeconds?: number;
  /** The daemon killed this check at its time limit. */
  killedAtLimit?: boolean;
  /**
   * The fire budget held this check back and its owning task has not been told today.
   * `maxFiresPerDay` is the stored cap (absent = the default), for the notice.
   */
  budgetHeld?: { maxFiresPerDay?: number; everyMs?: number };
  /** Where a notice about this check goes, and what it can say (trigger-health.ts). */
  targetTaskId?: string;
  checkRun?: string;
  everyMs?: number;
  /** The daemon repaired what this quiet check printed, and the session has not been told today. */
  warningsToTell?: string[];
  /** This error starts a run of failures and the session has not been told of one lately. */
  tellSessionError?: boolean;
  /** The failures went on past the team's threshold; the owning task (or its lead) has not been told about this run. */
  tellFailing?: boolean;
  /** When the current run of failed checks began. */
  errorSinceMs?: number;
  /** A check passed after a run the team was told about (an older Walnut's bell for it is out of date). */
  recovered?: boolean;
  /** This error was the machine's (trigger-check-core.ts machineFaultOf, checkStrainOf): recorded, never counted. */
  fault?: MachineFaultKind;
  /** Why this error is not counted toward the stop. Absent on a counted one. */
  notCounted?: NotCountedReason;
  /**
   * What the machines recorded of themselves for this error (trigger-check-core.ts checkStrainOf): when
   * the check's host (`on: 'host'`, the daemon's word) or this server's machine (`on: 'server'`) woke and
   * how long it had slept, or when the host's daemon or this server's machine starved (`on` says which); the host's load when the run ended
   * (the daemon's reading).
   */
  strain?: { woke?: { atMs: number; sleptMs: number; on: 'host' | 'server' }; starved?: { start: number; end: number; on: 'host' | 'server' }; load?: { one: number; fifteen?: number; cpus: number } };
  /** Other triggers on the same host whose latest check failed within FAILED_NEARBY_MS of this one. */
  failedNearby?: number;
  /**
   * This server put the error down to its own machine (it slept, had just woken, or starved) and the host's
   * next run is later than the re-run would be (strainRecheckMs): run the check again in this many ms (trigger-events.ts).
   */
  recheckInMs?: number;
  /**
   * The machine has failed this trigger's checks for MACHINE_FAULT_QUIET_MAX_MS, and the owning task
   * (or its lead) has not been told about this run of them: since when.
   */
  tellMachineFault?: { sinceMs: number };
  /** This error says the check could not read its source (trigger-unreadable-core.ts): recorded, never counted. */
  unreadable?: true;
  /**
   * The check has not been able to read its source for UNREADABLE_TELL_AFTER_MS, and the owning task
   * (or its lead) has not been told about this run of them: since when.
   */
  tellUnreadable?: { sinceMs: number };
}

/** A trigger the fire budget keeps holding is worth one notice a day, not one per check. */
export const FIRE_BUDGET_NOTICE_EVERY_MS = 24 * 60 * 60 * 1000;
/** The same script repeats the same contract slip every check: the session hears it once a day. */
export const WARNING_NOTICE_EVERY_MS = 24 * 60 * 60 * 1000;
/** A source that fails now and then must not wake its session every time it does. */
export const CHECK_ERROR_SESSION_NOTICE_EVERY_MS = 6 * 60 * 60 * 1000;
/**
 * The owning task (or its lead) hears again about failures that go on this many checks, or this
 * long, whichever comes first. (The names are older than that: the user once heard it as a bell.)
 */
export const CHECK_ERROR_USER_AFTER_ERRORS = 3;
export const CHECK_ERROR_USER_AFTER_MS = 30 * 60 * 1000;
/**
 * How long checks the machine failed go untold. The machine's own alarm has a full disk or an away
 * server; but a 507 or a 503 can also be one route's lasting answer (a remote host's full disk, a
 * companion that never takes a write), which no alarm owns. Past this the owning task (or its lead)
 * hears it once for the run, so a trigger never stays broken in silence. It never counts toward the
 * stop: a trigger the machine failed overnight still runs when the machine is back.
 */
export const MACHINE_FAULT_QUIET_MAX_MS = 6 * 60 * 60 * 1000;
/** How near in time another trigger's failed check on the same host counts as failing together (a notice says how many). */
export const FAILED_NEARBY_MS = 10 * 60 * 1000;

const finiteAt = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** A daemon's `woke` as it reads on the wire, or undefined. */
function wokeOf(v: unknown): { atMs: number; sleptMs: number } | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const w = v as { atMs?: unknown; sleptMs?: unknown };
  return finiteAt(w.atMs) && typeof w.sleptMs === 'number' && Number.isFinite(w.sleptMs) && w.sleptMs >= 0
    ? { atMs: w.atMs, sleptMs: Math.round(w.sleptMs) } : undefined;
}

/** A daemon's `starved` span as it reads on the wire, or undefined. */
function spanOf(v: unknown): { start: number; end: number } | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const s = v as { start?: unknown; end?: unknown };
  return finiteAt(s.start) && finiteAt(s.end) && s.end >= s.start ? { start: s.start, end: s.end } : undefined;
}

/** A daemon's `load` as it reads on the wire, or undefined. */
function loadOf(v: unknown): { one: number; fifteen?: number; cpus: number } | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const l = v as { one?: unknown; fifteen?: unknown; cpus?: unknown };
  const avg = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  return avg(l.one) && typeof l.cpus === 'number' && Number.isInteger(l.cpus) && l.cpus > 0 && l.cpus <= 4096
    ? { one: l.one, ...(avg(l.fifteen) ? { fifteen: l.fifteen } : {}), cpus: l.cpus } : undefined;
}

/**
 * Other armed triggers on `host` whose latest check failed within FAILED_NEARBY_MS of `atMs`: a script's
 * error or the machine's, never one that only could not read its source (an expired sign-in).
 */
function failedNearbyOf(state: CronServiceState, job: CronJob, atMs: number): number {
  const host = job.check?.host || '__local__';
  let n = 0;
  for (const j of state.store?.jobs ?? []) {
    if (j.id === job.id || !j.enabled || !j.check || (j.check.host || '__local__') !== host) continue;
    const c = j.state?.lastCheck;
    if (c?.outcome === 'error' && !c.unreadable && Math.abs(c.atMs - atMs) <= FAILED_NEARBY_MS) n++;
  }
  return n;
}
/**
 * How long a check may go on not reading its source (an expired sign-in, a refused call) before its
 * task hears it, once for the run. Shorter than a machine fault's: nothing else tells that task its
 * watch is blind (2026-12-20: twelve hours of "nothing changed" from checks that read nothing).
 * Long enough that a deploy restart or one refused call wakes no one.
 */
export const UNREADABLE_TELL_AFTER_MS = 30 * 60 * 1000;
/** A source that comes and goes is told at most this often, whatever its runs. */
export const UNREADABLE_TELL_AGAIN_MS = 12 * 60 * 60 * 1000;

/** The task a session-executor routine delivers into, if it has one. */
export function routineTargetTask(job: CronJob): string | undefined {
  if (job.executor?.type !== 'session') return undefined;
  const target = (job.executor.config as { target?: unknown } | undefined)?.target;
  return typeof target === 'string' && target ? target : undefined;
}

export interface TriggerFiredApplied {
  found: boolean;
  /** The daemon replayed a seq already delivered — ack, deliver nothing. */
  duplicate: boolean;
  delivered: boolean;
  /**
   * The delivery failed for a transient reason and the fire was NOT recorded:
   * the caller must not ack it, so the daemon replays it and the next attempt
   * goes through the same path again.
   */
  retry: boolean;
  /**
   * With `retry`, when the next try is due. A replay before then delivered nothing
   * (`delivered: false`, `error` is the last try's): the fire waits for its turn.
   */
  nextTryAtMs?: number;
  /** With `retry`: a replay inside the wait, so no try ran (the caller logs it quietly). */
  waiting?: true;
  /** With `retry` after a try: how many tries this fire has failed so far. */
  attempts?: number;
  jobName?: string;
  status?: 'ok' | 'error';
  error?: string;
  summary?: string;
  /**
   * Seqs of the batch that were already recorded before this call. Always safe to
   * ack, even when the rest of the batch is withheld for a retry: their replay is
   * what would otherwise keep going.
   */
  duplicateSeqs?: number[];
  /** The delivered batch's identity: its lowest new seq (what the audit row and retries key on). */
  seq?: number;
  /** The check worked after a run of failures the team was told about. */
  recovered?: boolean;
  /**
   * Clock runs nobody took that are not the server's to run (clock-fire.ts):
   * recorded as seen and safe to ack, nothing ran for them.
   */
  supersededSeqs?: number[];
  /** Clock runs not decidable now: never acked, the daemon's replay brings them back. */
  heldSeqs?: number[];
  /**
   * Fires the server now keeps itself (job.state.owedFires) and tries on its own clock: safe to
   * ack, so the daemon's capped list of unacked fires never has to drop one.
   */
  owedSeqs?: number[];
}

export interface ApplyFiredOptions {
  /** The host whose daemon sent the fires: a clock run counts only under that host's clock. */
  fromHost?: string;
  /** The server's own try of its owed fires (routines/trigger-events.ts sweepOwedFires), not a daemon's fire. */
  owed?: true;
}

/**
 * How many recorded-but-out-of-order fire seqs the dedup window remembers above
 * its contiguous watermark. The daemon holds at most PENDING_FIRES_MAX (50)
 * unacked fires, so a window this size can never forget one that is still owed;
 * if it ever overflowed, the OLDEST seq is forgotten, which risks delivering a
 * fire twice rather than dropping one.
 */
export const FIRE_SEQ_WINDOW_MAX = 64;

/**
 * (epoch, seq) dedup over a WINDOW, not a high-water mark.
 *
 * A high-water mark is wrong here because fires are not processed in order: the
 * daemon replays every unacked fire (daemon-standalone.ts sends all of
 * pendingFires), the server's in-flight guard is keyed per seq, and a delivery
 * runs with the store lock RELEASED. So seq 6 can be recorded while seq 5 is
 * still being retried; a mark of 6 then judged 5's replay a duplicate, acked it,
 * and threw its items away - silently breaking the at-least-once promise this
 * module is built on. `lastFireSeq` is therefore the highest CONTIGUOUS seq
 * recorded, and `fireSeqsDone` holds the recorded ones above it.
 *
 * A different epoch means the daemon's counter started over (its state file was
 * recreated), so nothing is known about that epoch's seqs and none are dropped.
 * Absent epochs (a pre-epoch daemon) compare as equal, the old seq-only rule.
 */
export function isDuplicateFire(
  state: { lastFireSeq?: number; lastFireEpoch?: string; fireSeqsDone?: number[] },
  event: { epoch?: string; seq: number },
): boolean {
  if ((state.lastFireEpoch ?? '') !== (event.epoch ?? '')) return false;
  if (typeof state.lastFireSeq === 'number' && event.seq <= state.lastFireSeq) return true;
  return (state.fireSeqsDone ?? []).includes(event.seq);
}

/**
 * Mark ONE fire as recorded and slide the window: the watermark absorbs every
 * seq that is now contiguous with it, and only the gaps stay listed.
 */
export function recordFireSeq(
  state: { lastFireSeq?: number; lastFireEpoch?: string; fireSeqsDone?: number[] },
  event: { epoch?: string; seq: number },
): void {
  const sameEpoch = (state.lastFireEpoch ?? '') === (event.epoch ?? '');
  const done = new Set<number>(sameEpoch ? state.fireSeqsDone ?? [] : []);
  done.add(event.seq);
  // A new epoch starts from nothing: seeing seq 3 first says nothing about 1 and
  // 2, which may still be owed. Claiming them would drop them.
  let mark = sameEpoch && typeof state.lastFireSeq === 'number' ? state.lastFireSeq : 0;
  while (done.has(mark + 1)) {
    done.delete(mark + 1);
    mark += 1;
  }
  state.lastFireSeq = mark;
  state.lastFireEpoch = event.epoch;
  const gaps = [...done].sort((a, b) => a - b).slice(-FIRE_SEQ_WINDOW_MAX);
  state.fireSeqsDone = gaps.length ? gaps : undefined;
}

/**
 * A run that did not deliver anything: quiet or a check error.
 *
 * A quiet check is NOT recorded as a routine "run" (lastStatus / lastRunAtMs
 * keep meaning "the last time this trigger did something"), but it DOES clear
 * consecutiveErrors — a source that answers again has recovered. An error, by
 * contrast, goes through applyJobResult so the history line, the backoff and the
 * error count behave exactly like every other routine's failure.
 */
export function applyTriggerChecked(
  state: CronServiceState,
  event: TriggerCheckedEvent,
): Promise<TriggerCheckedApplied> {
  // The checks queued together share one section; quiet ones take no file lock (trigger-check-batch.ts).
  return recordCheckBatched(state, event, { record: recordTriggerCheck, routineWrite: persistRecord, routineWaits: routineWriteWaits, armRoutineWrite: persistRoutineCheck });
}

/**
 * The notices that told of these triggers' state were dropped unread, because it was over
 * (routines/trigger-notice-now.ts): nobody heard, so the limits on telling again start over.
 */
export async function forgetTriggerTold(state: CronServiceState, ids: readonly string[], what: 'unreadable' | 'machineFault'): Promise<void> {
  await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    let changed = false;
    for (const job of state.store?.jobs ?? []) {
      const s = job.state;
      if (!s || !ids.includes(job.id)) continue;
      if (what === 'unreadable') {
        changed ||= s.unreadableToldAtMs !== undefined;
        s.unreadableToldSinceMs = undefined;
        s.unreadableToldAtMs = undefined;
      } else {
        changed ||= s.machineFaultToldSinceMs !== undefined;
        s.machineFaultToldSinceMs = undefined;
      }
    }
    // At once, as the telling itself was: a restart that read the old marks back would keep the next run quiet.
    if (changed) await persist(state);
  });
}

/** One check on the loaded store, in memory: the batch holds its section, writes and sends the events. */
function recordTriggerCheck(state: CronServiceState, event: TriggerCheckedEvent): CheckRecord {
  const job = state.store?.jobs.find((j) => j.id === event.id);
  if (!job || !job.check) return { result: { found: false, disabled: false }, write: 'none', events: [] };
  if (!job.state) job.state = {};

  const atMs = Number.isFinite(event.atMs) ? event.atMs : state.deps.nowMs();
  const durationMs = Number.isFinite(event.durationMs) ? event.durationMs : 0;
  const lastAt = job.state.lastCheck?.atMs;
  if (typeof lastAt === 'number' && atMs <= lastAt) {
    // A check its host ran while no server took it, reported after a later one: its row goes in the
    // history in its place; the latest check stays (providers/trigger-unsent-checks.ts).
    if (event.replay && atMs < lastAt) {
      const limitS = timeLimitSeconds(job.check);
      const error = checkErrorText(event.error, limitS);
      const before = job.state.checkLog;
      job.state.checkLog = insertAuditByTime(before, checkedAuditEntry({
        atMs, outcome: event.outcome, reason: event.reason, durationMs, error, warnings: event.warnings, limitSeconds: limitS,
        ...reasonFields(notCountedReason(event, isMachineFaultKind(event.fault) ? event.fault : undefined)),
      }), TRIGGER_CHECK_LOG_MAX);
      return { result: { found: true, disabled: false, ignored: true }, write: job.state.checkLog !== before ? 'routine' : 'none', events: [] };
    }
    // A restart re-arms the clock even when its latest check was already recorded.
    if (event.replay && atMs === lastAt && job.enabled && Number.isFinite(event.nextRunAtMs)
      && event.nextRunAtMs > state.deps.nowMs() && event.nextRunAtMs !== job.state.nextRunAtMs) {
      job.state.nextRunAtMs = event.nextRunAtMs;
      return {
        result: { found: true, disabled: false, ignored: true }, write: 'routine',
        events: [{ jobId: job.id, action: 'updated', nextRunAtMs: job.state.nextRunAtMs }],
      };
    }
    return { result: { found: true, disabled: false, ignored: true }, write: 'none', events: [] };
  }
  // What a routine check must not change for its write to wait (persistRoutineCheck).
  const before = {
    errors: job.state.consecutiveErrors ?? 0, lastError: job.state.lastError, faultSince: job.state.machineFaultSinceMs,
    unreadableSince: job.state.unreadableSinceMs,
  };
  // A deadline kill is said as one, with the limit, whichever daemon version worded it.
  const limitS = timeLimitSeconds(job.check);
  const killedAtLimit = event.outcome === 'error' && isTimeLimitError(event.error);
  const error = checkErrorText(event.error, limitS);
  // The machine failed this check, not its script (a full disk, no server, a host's link down):
  // the machine's own alarm has it, so it neither counts toward the stop nor tells anyone. The
  // daemon kept the trigger's cursor and unseen items, so the next good check reports them.
  const hostFault = event.outcome === 'error' && isMachineFaultKind(event.fault) ? event.fault : undefined;
  // A failed run with no fault of the host's: was this server's machine asleep, just awake or starved
  // while it ran (its own record, checkStrainOf)? Asked only of a run that waited on this machine: it ran
  // here, or one of its calls to this server was open when it ended or failed (serverCallFailed). A check
  // on another host that never reached this server is its script's however this machine slept (a laptop
  // dark-wakes every few minutes overnight). A replay is never counted anyway, and its time is long past.
  const waitedHere = !job.check.host || job.check.host === '__local__' || event.serverCallFailed === true;
  const record = state.deps.machineRecord;
  // An unreadable run said itself what failed: its source, not the machine.
  const serverStrain = event.outcome === 'error' && !hostFault && !event.replay && event.unreadable !== true && waitedHere && record
    ? checkStrainOf(atMs - durationMs, atMs, record(atMs - durationMs, atMs)) : null;
  // One excuse for a sleep, a wake or a starving per run of failures (strainExcusedAtMs): the next failure
  // with no good check between counts as the script's, its wake still said in the notice.
  const strained = isStrainFault(hostFault) || serverStrain !== null;
  const excuseSpent = strained && !event.replay && typeof job.state.strainExcusedAtMs === 'number';
  const fault = excuseSpent ? undefined : hostFault ?? serverStrain?.kind;
  if (!event.replay) {
    if (event.outcome !== 'error') job.state.strainExcusedAtMs = undefined;
    else if (strained && !excuseSpent) job.state.strainExcusedAtMs = atMs;
  }
  const hostWoke = hostFault === 'host_woke' ? wokeOf(event.woke) : undefined;
  const hostStarved = hostFault === 'host_starved' ? spanOf(event.starved) : undefined;
  const load = event.outcome === 'error' ? loadOf(event.load) : undefined;
  const strain = event.outcome !== 'error' ? undefined : {
    ...(hostWoke ? { woke: { ...hostWoke, on: 'host' as const } } : serverStrain?.kind === 'host_woke' ? { woke: { ...serverStrain.woke, on: 'server' as const } } : {}),
    ...(hostStarved ? { starved: { ...hostStarved, on: 'host' as const } } : serverStrain?.kind === 'host_starved' ? { starved: { ...serverStrain.starved, on: 'server' as const } } : {}),
    ...(load ? { load } : {}),
  };
  // The check ran and said it could not read (trigger-unreadable-core.ts): its source's fault, not its script's.
  const whyNotCounted = notCountedReason(event, fault);
  const unreadable = whyNotCounted === 'unreadable';
  // A run of them starts at its first; any other new outcome ends it (a replay changes nothing).
  if (!event.replay) {
    if (!fault) job.state.machineFaultSinceMs = undefined;
    else if (typeof job.state.machineFaultSinceMs !== 'number') job.state.machineFaultSinceMs = atMs;
    // A machine fault between says nothing about the source: the run goes on.
    if (!unreadable && !fault) job.state.unreadableSinceMs = undefined;
    else if (unreadable && typeof job.state.unreadableSinceMs !== 'number') job.state.unreadableSinceMs = atMs;
  }
  // Past its grace, told once per run of them (trigger-health.ts), and never counted.
  const unreadableSince = job.state.unreadableSinceMs;
  let tellUnreadable: TriggerCheckedApplied['tellUnreadable'];
  if (unreadable && !event.replay && job.enabled && typeof unreadableSince === 'number'
    && atMs - unreadableSince >= UNREADABLE_TELL_AFTER_MS && job.state.unreadableToldSinceMs !== unreadableSince
    && atMs - (job.state.unreadableToldAtMs ?? 0) >= UNREADABLE_TELL_AGAIN_MS) {
    job.state.unreadableToldSinceMs = unreadableSince;
    job.state.unreadableToldAtMs = atMs;
    tellUnreadable = { sinceMs: unreadableSince };
  }
  // Past the quiet window, told once per run of them (trigger-health.ts), and still not counted.
  const faultSince = job.state.machineFaultSinceMs;
  let tellMachineFault: TriggerCheckedApplied['tellMachineFault'];
  if (fault && !event.replay && job.enabled && typeof faultSince === 'number' && atMs - faultSince >= MACHINE_FAULT_QUIET_MAX_MS
    && job.state.machineFaultToldSinceMs !== faultSince) {
    job.state.machineFaultToldSinceMs = faultSince;
    tellMachineFault = { sinceMs: faultSince };
  }
  // An error that is no strike against the script: one replayed from before (it may be the outage
  // itself), or the machine's.
  // Decided by its reason, so an error left out of the count always says why (the log line, the history row).
  const notCounted = whyNotCounted !== undefined;

  if (event.outcome === 'error') {
    if (notCounted) {
      // Shown on the card; the error count and the run history are left as they were.
      job.state.lastError = error;
      // A check that ran to its answer proves its script works: the run of script errors is over, as on the host.
      if (unreadable && !event.replay) job.state.consecutiveErrors = 0;
    } else {
      applyJobResult(state, job, {
        status: 'error',
        error: error ?? 'check failed',
        startedAt: atMs,
        endedAt: atMs + durationMs,
      });
    }
  } else {
    job.state.consecutiveErrors = 0;
    job.state.lastError = undefined;
    // No updatedAtMs: a good check changes no definition. It once moved the definitions file
    // (cron-jobs.json, 0.9 MB, git-synced) on every check of every trigger, about once a second
    // on the Mac (2026-11-22), and nothing reads it (the routines copy and the revision leave it out).
  }
  const health = notCounted ? {} : checkHealth(job, event.outcome, atMs);
  // Only a run that read its source and had nothing to say says what is owed: a failed one, or a fire
  // Walnut held back (`rate-limited`, `all-seen`), leaves the last list standing.
  if (event.outcome === 'quiet' && !event.replay && (event.due?.length || event.reason !== 'rate-limited' && event.reason !== 'all-seen')) {
    job.state.due = event.due?.length ? event.due : undefined;
  }

  job.state.lastCheck = {
    atMs,
    outcome: event.outcome,
    ...(event.reason ? { reason: event.reason } : {}),
    ...(error ? { error } : {}),
    durationMs,
    ...(killedAtLimit ? { killedAtLimit: true } : {}),
    limitSeconds: limitS,
    ...reasonFields(whyNotCounted),
    // Nothing it watches is in flight (trigger-check-core.ts checkIdleOf); only a quiet run says so.
    ...(event.outcome === 'quiet' && event.idle === true ? { idle: true as const } : {}),
  };
  // The audit line rides the write lastCheck already does, so recent activity
  // costs no extra persist. Fires are appended in applyTriggerFired instead:
  // the daemon reports a fire through that path, never through checked.
  job.state.checkLog = appendAudit(
    job.state.checkLog,
    checkedAuditEntry({ atMs, outcome: event.outcome, reason: event.reason, durationMs, error, warnings: event.warnings, limitSeconds: limitS, ...(killedAtLimit ? { killedAtLimit } : {}), ...reasonFields(whyNotCounted) }),
    TRIGGER_CHECK_LOG_MAX,
  );
  const warnings = event.outcome === 'quiet' ? auditWarnings(event.warnings) : undefined;
  let warningsToTell: string[] | undefined;
  if (job.enabled && warnings && atMs - (job.state.warningNoticeAtMs ?? 0) >= WARNING_NOTICE_EVERY_MS) {
    job.state.warningNoticeAtMs = atMs;
    warningsToTell = warnings;
  }
  // AFTER applyJobResult: its error backoff computes a server-side next run,
  // which for a trigger is always a guess. The daemon's report wins.
  // A check that was already running when the trigger was paused still
  // reports; the daemon has disarmed it, so there is no next run to show.
  job.state.nextRunAtMs = job.enabled && Number.isFinite(event.nextRunAtMs) ? event.nextRunAtMs : undefined;

  // The first held check in a day tells the owning task; the rest only show on the card.
  let budgetHeld: TriggerCheckedApplied['budgetHeld'];
  if (job.enabled && event.outcome === 'quiet' && event.reason === 'rate-limited'
    && atMs - (job.state.fireBudgetNoticeAtMs ?? 0) >= FIRE_BUDGET_NOTICE_EVERY_MS) {
    job.state.fireBudgetNoticeAtMs = atMs;
    budgetHeld = {
      ...(typeof job.check.maxFiresPerDay === 'number' ? { maxFiresPerDay: job.check.maxFiresPerDay } : {}),
      ...(job.schedule.kind === 'every' ? { everyMs: job.schedule.everyMs } : {}),
    };
  }

  let disabled = false;
  // Only a polling trigger can be stopped: a late error from a check that was
  // running when someone paused it leaves the pause as it is, with no notice.
  if (job.enabled && !notCounted && event.outcome === 'error' && (job.state.consecutiveErrors ?? 0) >= MAX_CONSECUTIVE_CHECK_ERRORS) {
    job.enabled = false;
    job.state.nextRunAtMs = undefined;
    job.state.runningAtMs = undefined;
    disabled = true;
  }

  // A replayed quiet check (one its host ran while no server was here) is as routine as a live one.
  // A check that still cannot read, with the same words as the one before and nothing to tell, is as
  // routine as a quiet one: a sign-in expired overnight must not write the store on every check.
  // Compared by kind, not by words: a reason that carries a request id changes every check.
  const stillUnreadable = unreadable && !event.replay && !tellUnreadable && !!before.lastError?.startsWith(UNREADABLE_ERROR_PREFIX)
    && before.errors === 0 && typeof before.unreadableSince === 'number' && before.unreadableSince === job.state.unreadableSinceMs;
  const routine = (event.outcome === 'quiet' || stillUnreadable) && !disabled && !warningsToTell && !budgetHeld
    && Object.keys(health).length === 0 && before.faultSince === undefined
    && (stillUnreadable || (before.errors === 0 && before.lastError === undefined && before.unreadableSince === undefined));
  const write = routine ? 'routine' : 'now';
  // 'updated' is what the Routines card listens to (cron:job-updated): without
  // it a quiet check only shows up after a manual reload. A quiet check carries the
  // job as stored, so a page puts it in place without reading it back: every page
  // read GET /api/routines/:id for each push, about 50 a minute on the Mac, each a
  // reload of the whole store under this lock (2026-11-16, task 9bceb9f2). An error
  // goes through applyJobResult (its run history, its missed slots): pages read it.
  const updated: CronEvent = {
    jobId: job.id,
    action: 'updated',
    // An unreadable check is no failed run: its job goes along, as a quiet one's does.
    ...(event.outcome === 'error' && !unreadable ? { status: 'error' as const, error } : { job }),
    nextRunAtMs: job.state.nextRunAtMs,
    // Stopped after its errors: no longer armed, which the status pass re-reads on (routinesChanged).
    ...(disabled ? { edit: true as const } : {}),
  };

  // The host runs it again at its own next run; one this server put down to its own machine is tried
  // again in a few minutes when that is later (the host did not know to come back sooner).
  const recheckWait = serverStrain && fault ? strainRecheckMs(atMs, serverStrain) : undefined;
  const recheckInMs = recheckWait !== undefined && job.enabled && !disabled && Number.isFinite(event.nextRunAtMs)
    && event.nextRunAtMs - atMs > recheckWait + STRAIN_RECHECK_MS ? recheckWait : undefined;
  const failedNearby = event.outcome === 'error' && !event.replay ? failedNearbyOf(state, job, atMs) : 0;

  const result: TriggerCheckedApplied = {
    found: true,
    disabled,
    jobName: job.name,
    host: job.check.host,
    consecutiveErrors: job.state.consecutiveErrors ?? 0,
    ...(error ? { error } : {}),
    timeLimitSeconds: limitS,
    ...(killedAtLimit ? { killedAtLimit } : {}),
    ...(budgetHeld ? { budgetHeld } : {}),
    ...(routineTargetTask(job) ? { targetTaskId: routineTargetTask(job) } : {}),
    checkRun: job.check.run,
    ...(job.schedule.kind === 'every' ? { everyMs: job.schedule.everyMs } : {}),
    ...(warningsToTell ? { warningsToTell } : {}),
    ...(fault ? { fault } : {}),
    ...(whyNotCounted ? { notCounted: whyNotCounted } : {}),
    ...(strain && Object.keys(strain).length > 0 ? { strain } : {}),
    ...(failedNearby > 0 ? { failedNearby } : {}),
    ...(recheckInMs ? { recheckInMs } : {}),
    ...(tellMachineFault ? { tellMachineFault } : {}),
    ...(unreadable ? { unreadable: true as const } : {}),
    ...(tellUnreadable ? { tellUnreadable } : {}),
    ...health,
  };
  return { result, write, events: [updated] };
}

/**
 * How long a routine check's write waits, gathering the checks after it into one write.
 *
 * A quiet check of a healthy trigger changes only what it records (lastCheck, the check log, the
 * next run the daemon reported), and every one rewrote cron-state.json (1 MB, both files' texts
 * built to compare) at about one a second: 238 writes in the 100 s after a restart (2026-11-23),
 * one of the largest sources of the server's garbage. Losing the last few seconds of such lines to
 * a crash loses no fire, no notice and no error count: those always write at once. At 10 s it
 * was still 8 writes of the 1.1 MB file a minute (2026-11-25, 222 triggers checking about once a
 * second between them), so the checks waited up to 30 s: about 2 a minute.
 *
 * Five minutes since 2026-12-10: at 30 s the file was still written whole 21 to 25 times in 10
 * minutes on the live server (1.2 MB each, about 3.5 GB of disk writes a day for lines nobody
 * reads from the file). Nothing reads them there but this server's next start: every reader in
 * the process reads the store in memory, the routines copy leaves a trigger's check record out
 * (replication/kinds/routines.ts), a stop writes what waits (flushRoutineChecks), and after a
 * crash each host's first configure replays every trigger's latest check.
 */
export const ROUTINE_WRITE_DELAY_MS = 5 * 60_000;

/** Record a routine check: `store` holds it now, one write within ROUTINE_WRITE_DELAY_MS carries it. */
export function persistRoutineCheck(state: CronServiceState): void {
  state.routineWriteDue = true;
  if (state.routineWriteTimer) return;
  state.routineWriteTimer = setTimeout(() => { void flushRoutineChecks(state); }, ROUTINE_WRITE_DELAY_MS);
  state.routineWriteTimer.unref?.();
}

/**
 * Record what only a trigger's check record changed (its latest check, its history rows, the next
 * check its host reported): readers can wait ROUTINE_WRITE_DELAY_MS for it, so it shares the routine
 * write. A boot is where this counts (2026-11-25, the live server: 87 to 225 full rewrites of the
 * 1.1 MB cron-state.json in its first one or two minutes): every host's first configure replays each
 * trigger's latest check, with the next run the in-process daemon's boot re-arm moved (one write per
 * local trigger), and the checks a host ran while the server was down (one write each). A stopped
 * engine writes at once; on a host replica persist refuses (the Mac writes the routines), at once too.
 */
async function persistRecord(state: CronServiceState): Promise<void> {
  if (routineWriteWaits(state)) persistRoutineCheck(state);
  else await persist(state);
}

function routineWriteWaits(state: CronServiceState): boolean {
  return !state.stopped && !isHostReplicaProgram();
}

/** Write what routine checks left waiting, under the store lock (also on stop). */
export async function flushRoutineChecks(state: CronServiceState): Promise<void> {
  if (state.routineWriteTimer) clearTimeout(state.routineWriteTimer);
  state.routineWriteTimer = undefined;
  if (!state.routineWriteDue) return;
  await locked(state, async () => {
    if (!state.routineWriteDue) return;
    // Another writer changed a file since this store last matched it (git-sync, another process):
    // writing would put this store's older rows over theirs. Theirs wins; the waiting check lines
    // are dropped, as a reload would have dropped them.
    if (!state.store || !state.disk || await diskStampOf(state) !== state.disk.stamp) { state.routineWriteDue = false; return; }
    await persist(state);
  })
    .catch((err) => state.deps.log.warn('cron routine check write failed', { error: err instanceof Error ? err.message : String(err) }));
}

/**
 * Who should hear about this check's outcome (trigger-health.ts sends it). Runs
 * after the error count is updated and before the disable, under the store lock,
 * so two reports never both decide to tell. Only a polling trigger counts: a late
 * report from a paused one tells no one.
 */
function checkHealth(
  job: CronJob,
  outcome: TriggerCheckedEvent['outcome'],
  atMs: number,
): Pick<TriggerCheckedApplied, 'tellSessionError' | 'tellFailing' | 'errorSinceMs' | 'recovered'> {
  const s = job.state;
  if (outcome !== 'error') {
    if (typeof s.checkErrorUserNoticeSinceMs !== 'number') return {};
    s.checkErrorUserNoticeSinceMs = undefined;
    return { recovered: true };
  }
  const errors = s.consecutiveErrors ?? 0;
  if (errors <= 1 || typeof s.checkErrorSinceMs !== 'number') s.checkErrorSinceMs = atMs;
  const since = s.checkErrorSinceMs;
  if (!job.enabled) return { errorSinceMs: since };
  const tellSessionError = errors === 1 && atMs - (s.checkErrorNoticeAtMs ?? 0) >= CHECK_ERROR_SESSION_NOTICE_EVERY_MS;
  if (tellSessionError) s.checkErrorNoticeAtMs = atMs;
  const tellFailing = errors >= 2 && s.checkErrorUserNoticeSinceMs !== since
    && (errors >= CHECK_ERROR_USER_AFTER_ERRORS || atMs - since >= CHECK_ERROR_USER_AFTER_MS);
  if (tellFailing) s.checkErrorUserNoticeSinceMs = since;
  return {
    errorSinceMs: since,
    ...(tellSessionError ? { tellSessionError } : {}),
    ...(tellFailing ? { tellFailing } : {}),
  };
}

/**
 * What a fire's delivery is given: when it started, and its deadline's gate (lib/send-deadline.ts).
 * `stillWanted` goes to the session send as its own (asked right before the row is stored);
 * `markSent` is called the moment the work is out (ExecutorRunContext.markSent).
 */
export type DeliverAt = {
  startedAtMs: number; stillWanted?: () => boolean; markSent?: (info?: SentInfo) => Promise<void>;
  /** The leader switch's automatic takeover is on: the receiver takes the fires' message id once, ever (ExecutorRunContext.onceById). */
  onceById?: true;
  /** These fires may have been delivered already by another machine (FireOps.inDoubt): ExecutorRunContext.inDoubt. */
  inDoubt?: true;
};

export type DeliverResult = {
  status: 'ok' | 'error';
  summary?: string;
  error?: string;
  retryable?: boolean;
  /** For the audit trail: where it landed and the text that landed there. */
  delivered?: { sessionId?: string; text?: string; heldMessageId?: string };
  /** When it actually landed, when that was not now (a host delivered it while this server was away). */
  deliveredAtMs?: number;
  /** Fires in doubt the executor did not deliver (ExecutorRunResult.setAside): recorded as processed all the same. */
  setAside?: true;
  /** Fires whose work the executor found done already by their message id (ExecutorRunResult.ranAlready). */
  ranAlready?: true;
  /** Fires whose run the executor found begun already and still starting (ExecutorRunResult.followed). */
  followed?: true;
};

/**
 * A fire, or a BATCH of one trigger's fires: dedup each on (id, epoch, seq),
 * deliver what is new ONCE and OUTSIDE the lock, then record every seq.
 *
 * A batch is what a host back from an outage produces: the daemon replays every
 * fire it held, in one burst. One delivery with every item is the right answer
 * to that (seven separate deliveries are seven turns doing one job), and the
 * caller still acks each seq, because the daemon's ack removes exactly one. All
 * events of a batch share one trigger and one epoch; the caller groups them.
 *
 * The three phases are the same shape as timer.ts executeJob, for the same
 * reason: delivery can start a session, and holding the cron file lock across
 * that would block every other cron write on the box.
 *
 * What gets recorded depends on WHY a delivery failed. A refusal (the target
 * task is complete, the routine has no executor) is final: the fires are
 * recorded and acked, and lastError carries it. A transient failure (a throw,
 * the 2-minute timeout, an unreachable host) is not: the marks are left alone
 * and the caller withholds the acks, so the daemon replays the fires and the
 * items are not lost. The daemon marked them seen at fire time, so a consumed
 * fire can never fire again; this is the one place at-least-once has to be
 * honored on the server. A batch retries as a unit, identified by its lowest seq,
 * for as long as it fails; past the fast tries a replay that comes before the
 * next try is due delivers nothing (fireRetryWaitMs) and is withheld again.
 */
export async function applyTriggerFired(
  state: CronServiceState,
  events: TriggerFiredEvent | readonly TriggerFiredEvent[],
  deliver: (job: CronJob, fires: TriggerFiredEvent[], at: DeliverAt) => Promise<DeliverResult>,
  opts: ApplyFiredOptions = {},
): Promise<TriggerFiredApplied> {
  const batch = (Array.isArray(events) ? [...events] : [events as TriggerFiredEvent]).sort((a, b) => a.seq - b.seq);
  const head = batch[0];
  if (!head) return { found: false, duplicate: false, delivered: false, retry: false };

  const phase1 = await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const job = state.store?.jobs.find((j) => j.id === head.id);
    // A clock routine's run (clock-routine-v1) is a fire of a routine with no
    // check; it is recorded even after the server took the clock back, since the
    // daemon ran that slot and nobody else will.
    if (!job || (!job.check && !head.clock)) return { found: false as const };
    if (!job.state) job.state = {};
    const jobState = job.state;
    // Fires the server keeps itself: the daemon's replay of one (its ack was lost) is a duplicate,
    // and only the server's own sweep tries them.
    const owedNow = job.check ? jobState.owedFires ?? [] : [];
    const owed = (e: TriggerFiredEvent) => owedNow.some((o) => sameFire(o, e));
    // The server's own try: an owed fire recorded meanwhile (a copy delivered another way) leaves the list.
    if (opts.owed && owedNow.some((o) => isDuplicateFire(jobState, o))) {
      const left = owedNow.filter((o) => !isDuplicateFire(jobState, o));
      jobState.owedFires = left.length > 0 ? left : undefined;
      await persist(state);
    }
    let fresh = batch.filter((e) => !isDuplicateFire(jobState, e) && (opts.owed ? owed(e) : !owed(e)));
    const duplicateSeqs = batch.filter((e) => !fresh.includes(e)).map((e) => e.seq);
    // A clock run nobody took is run here only when it is this server's to run.
    const supersededSeqs: number[] = [];
    const heldSeqs: number[] = [];
    if (!job.check && head.clock) {
      fresh = fresh.filter((e) => {
        if (isHostDelivery(e.host)) return true;
        const verdict = owedClockVerdict(job, e, opts.fromHost);
        if (verdict.kind === 'run') return true;
        if (verdict.kind === 'held') heldSeqs.push(e.seq);
        else { supersededSeqs.push(e.seq); recordFireSeq(jobState, e); }
        state.deps.log.info('clock run not run here', { jobId: job.id, seq: e.seq, verdict: verdict.kind, reason: verdict.reason });
        return false;
      });
      if (supersededSeqs.length > 0) await persist(state);
    }
    const passed = { duplicateSeqs, supersededSeqs, heldSeqs };
    if (fresh.length === 0) return { duplicate: true as const, job, ...passed };
    // The trigger's delivery is in its long wait: a new fire joins the owed ones untried and is
    // acked, to go with them on the server's next try.
    // A fire its host delivered already is only recorded, as ever: never kept to be sent again,
    // nor held back by the retry clock (nothing is sent for it).
    const recordOnly = fresh.every((e) => isHostDelivery(e.host));
    if (!opts.owed && owedNow.length > 0 && !recordOnly) {
      jobState.owedFires = [...owedNow, ...fresh.map(owedCopy)];
      await persist(state);
      return { joined: fresh.map((e) => e.seq), job, ...passed };
    }
    // A fire waiting out its retry clock: not tried before it is due (fireRetryWaitMs).
    const notDue = recordOnly ? undefined : fireRetryNotDue(jobState, fresh, state.deps.nowMs());
    if (notDue) return { notDue, job, ...passed };
    job.state.runningAtMs = state.deps.nowMs();
    job.state.lastError = undefined;
    await persist(state);
    emit(state, { jobId: job.id, action: 'started', runAtMs: newestAt(fresh, state.deps.nowMs()) });
    return { job, fresh, ...passed };
  });

  if ('found' in phase1) return { found: false, duplicate: false, delivered: false, retry: false };
  const { supersededSeqs, heldSeqs } = phase1;
  // With op ids (below): fires set aside are acked as duplicates are; fires left for a later try are held, never acked.
  const skippedWith = (setAside: readonly TriggerFiredEvent[] = [], later: readonly TriggerFiredEvent[] = []) => {
    const held = [...heldSeqs, ...later.map((e) => e.seq)];
    return {
      duplicateSeqs: [...phase1.duplicateSeqs, ...setAside.map((e) => e.seq)],
      ...(supersededSeqs.length ? { supersededSeqs } : {}),
      ...(held.length ? { heldSeqs: held } : {}),
    };
  };
  let skipped = skippedWith();
  if ('duplicate' in phase1) {
    return { found: true, duplicate: true, delivered: false, retry: false, jobName: phase1.job.name, ...skipped };
  }
  if ('joined' in phase1) {
    const lastError = phase1.job.state.lastError;
    const atMs = fireRetryDueAt(phase1.job.state);
    return {
      found: true, duplicate: false, delivered: false, retry: true, waiting: true, owedSeqs: phase1.joined,
      ...(atMs !== undefined ? { nextTryAtMs: atMs } : {}),
      jobName: phase1.job.name, ...(lastError ? { error: lastError } : {}), ...skipped, seq: phase1.joined[0],
    };
  }
  if ('notDue' in phase1) {
    const lastError = phase1.job.state.lastError;
    return {
      found: true, duplicate: false, delivered: false, retry: true, waiting: true, nextTryAtMs: phase1.notDue.atMs,
      jobName: phase1.job.name, ...(lastError ? { error: lastError } : {}), ...skipped, seq: phase1.notDue.seq,
    };
  }

  const { job } = phase1;
  // The leader switch's automatic takeover on (doors.ts registersOps): each fire's op id goes to the witnesses before
  // it is delivered, so a fire the old leader began after the copy this server started from is set aside here, never
  // delivered twice. The fire's one door: no check that writes a passing line comes before it (trigger-events.ts).
  const ops = registersOps('trigger-fire')
    ? await beginFireOps(job.id, phase1.fresh, (opId) => beginOutwardSend('trigger-fire', opId))
    : null;
  if (ops?.refused !== undefined) return await settleUnbegun(state, job, ops, skippedWith(ops.setAside, ops.later));
  // Every fire set aside: recorded as the run another holder made (the fire log, a clock run's next slot, a one-shot's
  // end), with nothing delivered here.
  const asideOnly = !!ops && ops.go.length === 0;
  if (ops && !asideOnly) skipped = skippedWith(ops.setAside, ops.later);
  const fresh = ops ? (asideOnly ? ops.setAside : ops.go) : phase1.fresh;
  const identity = fresh[0];
  const startedAt = newestAt(fresh, state.deps.nowMs());
  const firstAtMs = Math.min(...fresh.map((e) => (Number.isFinite(e.atMs) ? e.atMs : startedAt)));
  const itemCount = fresh.reduce((n, e) => n + (e.items?.length ?? 0), 0);
  const newestEvent = fresh.reduce((a, b) => (b.atMs > a.atMs ? b : a));
  // ONE clock for "how late": the envelope is built from it and the audit row
  // records it, so the model and the human are told the same thing.
  const deliveryStartedAt = state.deps.nowMs();
  let result: DeliverResult;
  let mayBeOut = false;
  if (asideOnly) {
    state.deps.log.info('trigger fires set aside: their op is known at the witnesses (another holder began them)', { jobId: job.id, seqs: fresh.map((e) => e.seq) });
    result = { status: 'ok', summary: 'set aside: another server holding the write permission began this fire, so it is not delivered again' };
  } else try {
    // The deadline ends only a delivery that stored nothing yet: a fire whose message is on its way
    // to the disk is answered by its delivery, never "timed out" while it lands all the same
    // (lib/send-deadline.ts). A launch (an executor that starts a session) asks no gate: the
    // deadline holds it as before, and its retry meets the fire's own id.
    let sent: SentInfo | undefined;
    const outcome = await sendWithin(DELIVER_TIMEOUT_MS, (gate) => deliver(job, fresh, {
      startedAtMs: deliveryStartedAt,
      stillWanted: gate.inTime,
      markSent: async (info) => { sent ??= info ?? {}; gate.stored(); },
      ...(ops ? { onceById: true as const } : {}),
      ...(ops?.inDoubt.length ? { inDoubt: true as const } : {}),
    }), {
      onLateError: (err, late) => state.deps.log[late.level](`a trigger fire ${late.words}`, { jobId: job.id, error: err instanceof Error ? err.message : String(err) }),
    });
    if (outcome.status === 'sent') result = outcome.value;
    else if (outcome.status === 'stored') {
      result = { status: 'ok', summary: sent?.summary ?? 'Sent', ...(sent?.sessionId ? { delivered: { sessionId: sent.sessionId, ...(sent.heldMessageId ? { heldMessageId: sent.heldMessageId } : {}) } } : {}) };
    } else if (outcome.status === 'timed_out') {
      result = { status: 'error', error: 'trigger delivery timed out', retryable: true };
      mayBeOut = true;
    } else {
      // Its store is still under way: the retry meets the fire's own id (the queue keeps one row of it).
      result = { status: 'error', error: 'trigger delivery unconfirmed: its message is still being stored', retryable: true };
      mayBeOut = true;
    }
  } catch (err) {
    result = { status: 'error', error: err instanceof Error ? err.message : String(err), retryable: true };
  }
  const nextTries = ops && !asideOnly ? reportFireOps(ops, result, mayBeOut) : null;
  // A fire another machine began and left no result for went again (or was set aside): a line for the person, never silent.
  // A final error (the fire's run not launched again, run-start.ts OnceRefusedError) is told too: the fire will not come back.
  if (ops && !asideOnly && ops.inDoubt.length && (result.status === 'ok' || !result.retryable)) void tellFiresInDoubt(job, ops, result, state.deps.log);

  const endedAt = state.deps.nowMs();
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const target = state.store?.jobs.find((j) => j.id === head.id) ?? job;
    if (!target.state) target.state = {};

    // Attempt accounting for the trigger's delivery: every fire of one trigger goes to the same
    // place, so the failed tries count for the trigger, whichever fire made them. A transient
    // failure is always a retry; the count only sets how long the next try waits.
    const { chain, chainSeqs } = retryChainOf(target.state, fresh);
    const attempts = (chain ? chain.attempts : 0) + 1;
    const retry = result.status === 'error' && result.retryable === true;
    const nextTryAtMs = retry ? endedAt + fireRetryWaitMs(attempts) : undefined;
    const error = retry && attempts >= FIRE_DELIVERY_FAST_ATTEMPTS
      ? `delivery failed ${attempts} times, trying again at ${new Date(nextTryAtMs!).toISOString()}: ${result.error ?? 'unknown error'}`
      : result.error;

    const clockRun = !!head.clock && !target.check;
    // Read after the delivery: the clock may have changed hands meanwhile.
    const tenure = clockTenureOf(target, identity, opts.fromHost);
    const wasOn = target.enabled;
    const shouldDelete = clockRun
      ? applyClockRun(target, { status: result.status, error, startedAt, endedAt, retry, tenure, slotsMs: fresh.flatMap((e) => (e.clock ? [e.clock.slotMs] : [])), ...(result.summary ? { summary: result.summary } : {}) })
      : applyJobResult(state, target, {
        status: result.status,
        error,
        startedAt,
        endedAt,
      });
    if (!clockRun && result.status === 'ok') {
      // A fire read its source: a run of checks that could not is over.
      if (newestEvent.atMs > (target.state.unreadableSinceMs ?? Infinity)) target.state.unreadableSinceMs = undefined;
      // Kept whether or not it owes anything yet: a check may fire before the quiet run that lists what is due.
      const ids: string[] = fresh.flatMap((e: { items?: Array<{ id: string }> }) => (e.items ?? []).map((it: { id: string }) => it.id));
      if (ids.length) {
        const owed = new Set((target.state.due ?? []).map((d) => d.id));
        const all = Object.entries({ ...target.state.dueFired, ...Object.fromEntries(ids.map((id) => [id, newestEvent.atMs])) }).sort((a, b) => a[1] - b[1]);
        target.state.dueFired = Object.fromEntries(all.filter(([id], i) => owed.has(id) || i >= all.length - DUE_FIRED_MAX));
      }
    }
    // A replayed backlog lands after the checks that ran since it was held, so
    // it replaces lastCheck only when it is not older than the one recorded.
    const priorCheckAt = target.state.lastCheck?.atMs;
    if (!clockRun && !(Number.isFinite(priorCheckAt) && priorCheckAt! > startedAt)) {
      target.state.lastCheck = {
        atMs: startedAt,
        outcome: 'fired',
        items: itemCount,
        ...(Number.isFinite(newestEvent.durationMs) ? { durationMs: newestEvent.durationMs } : {}),
        ...(target.check ? { limitSeconds: timeLimitSeconds(target.check) } : {}),
        ...(error ? { error } : {}),
        ...(retry ? { retryPending: true } : {}),
      };
    }
    // Held for its task's move when it was sent, and landed before this line: where it is now.
    const landed = landedIn(result.delivered?.heldMessageId);
    // The audit line for this fire: what went where, and the text the session got.
    // A replayed attempt of the SAME fire updates its row rather than adding one,
    // so three attempts read as one fire that took three tries. A batch is one
    // row too: one delivery, however many fires it carried.
    const auditEntry = firedAuditEntry({
      atMs: startedAt,
      seq: identity.seq,
      items: itemCount,
      // The authoritative count, not one re-derived from whatever row survived:
      // checkLog is short enough that a slow retry can outlive its own row.
      attempts,
      coalesced: fresh.length,
      firstAtMs,
      deliveredAtMs: Number.isFinite(result.deliveredAtMs) ? result.deliveredAtMs! : deliveryStartedAt,
      ...(Number.isFinite(newestEvent.durationMs) ? { durationMs: newestEvent.durationMs } : {}),
      ...(target.check ? { limitSeconds: timeLimitSeconds(target.check) } : {}),
      ...(error ? { error } : {}),
      delivery: auditDelivery({
        status: result.status,
        retry,
        ...(landed ? { summary: landedSummary(landed) } : result.summary ? { summary: result.summary } : {}),
        ...(result.error ? { error: result.error } : {}),
        ...(landed ?? result.delivered?.sessionId ? { sessionId: landed ?? result.delivered!.sessionId } : {}),
        ...(!landed && result.delivered?.heldMessageId ? { heldMessageId: result.delivered.heldMessageId } : {}),
      }),
      ...(result.delivered?.text ? { injected: injectedPreview(result.delivered.text) } : {}),
      warnings: fresh.flatMap((e) => (Array.isArray(e.warnings) ? e.warnings : [])),
    });
    // A fire's envelope carries its warnings, so a delivered one has told the session.
    if (result.status === 'ok' && auditEntry.warnings) target.state.warningNoticeAtMs = endedAt;
    // A fire is a check that worked: a "keeps failing" bell an older Walnut left is out of date.
    const recovered = !clockRun && typeof target.state.checkErrorUserNoticeSinceMs === 'number';
    if (recovered) target.state.checkErrorUserNoticeSinceMs = undefined;
    // A check that worked ends a run of checks the machine failed: one found after the run began,
    // never a replay of a fire from before it.
    if (!clockRun && typeof target.state.machineFaultSinceMs === 'number' && newestEvent.atMs > target.state.machineFaultSinceMs) {
      target.state.machineFaultSinceMs = undefined;
    }
    const stamped = { ...auditEntry, ...(identity.epoch ? { epoch: identity.epoch } : {}) };
    target.state.fireLog = mergeFireAttempt(target.state.fireLog, stamped, TRIGGER_FIRE_LOG_MAX);
    // Both lists carry the fire: checkLog is "what has this trigger been doing",
    // and a fire absent from it would read as a gap in the clock. Merged there
    // too, so a replayed attempt updates its row instead of adding one. A clock
    // routine runs no check, so it keeps the fire row alone.
    if (!clockRun) target.state.checkLog = mergeFireAttempt(target.state.checkLog, stamped, TRIGGER_CHECK_LOG_MAX);
    // Counted only when the fire is being recorded (an unacked retry is still the
    // same fire), so the total never double-counts a replay. A trigger that was
    // already firing before this trail existed seeds its total from the daemon's
    // seq (fires in the current epoch) rather than claiming this is its first.
    if (!retry) {
      const seeded = target.state.fireCount ?? (typeof target.state.lastFireSeq === 'number' ? target.state.lastFireSeq : 0);
      target.state.fireCount = seeded + fresh.length;
    }
    const freshSeqs = fresh.map((e) => e.seq);
    let owedSeqs: number[] | undefined;
    if (ops && !asideOnly && ops.setAside.length) setAsideFires(state, target, ops.setAside);
    if (retry) {
      // Not recorded as processed: the replay must pass the dedup again.
      const seqs = [...new Set([...chainSeqs, ...freshSeqs])].sort((a, b) => a - b);
      target.state.fireRetry = {
        ...(identity.epoch ? { epoch: identity.epoch } : {}),
        seq: seqs[0] ?? identity.seq,
        attempts,
        seqs,
        lastTryAtMs: endedAt,
      };
      // Past the fast tries a check's fires are kept here and acked: the daemon's list of unacked
      // fires is capped (PENDING_FIRES_MAX) and drops the oldest, which would lose them.
      if (!clockRun && target.check && attempts >= FIRE_DELIVERY_FAST_ATTEMPTS && fresh.every((e) => !isHostDelivery(e.host))) {
        const kept = target.state.owedFires ?? [];
        const added = fresh.filter((e) => !kept.some((o) => sameFire(o, e)));
        target.state.owedFires = [...kept, ...added.map(owedCopy)];
        owedSeqs = added.map((e) => e.seq);
      }
    } else {
      // Recorded on success and on a refusal: the daemon is about to be acked
      // in both cases (owed fires were acked already).
      for (const event of fresh) recordFireSeq(target.state, event);
      const left = (target.state.owedFires ?? []).filter((o) => !fresh.some((e) => sameFire(o, e)));
      target.state.owedFires = left.length > 0 ? left : undefined;
      // The trigger's delivery worked (or was refused for good): fires still waiting are tried at
      // once. A fire its host delivered says nothing of this server's delivery: the clock stays.
      if (fresh.some((e) => !isHostDelivery(e.host))) target.state.fireRetry = undefined;
    }
    // The daemon's next check. A clock routine's next slot is its owner's
    // (clock-fire.ts): the host's report while it holds the clock, else the
    // server's own, moved past a slot this run covered.
    const nextRun = Math.max(...batch.map((e) => (Number.isFinite(e.nextRunAtMs) ? e.nextRunAtMs : Number.NEGATIVE_INFINITY)));
    if (!clockRun) {
      target.state.nextRunAtMs = target.enabled && Number.isFinite(nextRun) ? nextRun : undefined;
    } else if (!retry && !shouldDelete) {
      const ranAtMs = Number.isFinite(result.deliveredAtMs) ? result.deliveredAtMs! : endedAt;
      settleClockNext(state, target, { tenure, reportedNext: Number.isFinite(nextRun) ? nextRun : undefined, ranAtMs });
    }
    stampOwedTries(target, nextTries, ops?.inDoubt);
    if (shouldDelete && state.store) {
      state.store.jobs = state.store.jobs.filter((j) => j.id !== target.id);
    }
    await persist(state);
    emit(state, {
      jobId: target.id,
      action: 'finished',
      status: result.status,
      error,
      summary: result.summary,
      runAtMs: startedAt,
      durationMs: target.state.lastDurationMs,
      nextRunAtMs: target.state.nextRunAtMs,
      // A one-shot's run switched it off: no longer armed (user-status-sync.ts routinesChanged).
      ...(wasOn && !target.enabled ? { edit: true as const } : {}),
    });
    if (shouldDelete) emit(state, { jobId: target.id, action: 'removed' });
    return {
      found: true,
      duplicate: false,
      delivered: result.status === 'ok',
      retry,
      ...(nextTryAtMs !== undefined ? { nextTryAtMs, attempts } : {}),
      ...(owedSeqs?.length ? { owedSeqs } : {}),
      jobName: target.name,
      status: result.status,
      ...(error ? { error } : {}),
      ...(result.summary ? { summary: result.summary } : {}),
      ...skipped,
      seq: identity.seq,
      ...(recovered ? { recovered } : {}),
    };
  });
}

/**
 * The op id one fire registers with the witnesses when the automatic takeover is on: its trigger, the daemon's epoch
 * and seq (the fire's identity, as the dedup window keys it), and from the second try on the try's number. A fire
 * is the same fire whichever batch carries it, so each fire of a batch has its own op id.
 */
export function triggerFireOpId(jobId: string, fire: { epoch?: string; seq: number }, attempt = 1): string {
  return `${jobId}:${fire.epoch ?? ''}:${fire.seq}${attempt > 1 ? `#${attempt}` : ''}`;
}

/**
 * The most fires one try begins: a record carries at most MAX_OPS_PER_RECORD op ids (permit/ops.ts), and every begin
 * holds the permit's queue for a round. The rest wait, unacked (a daemon's replay) or kept (owedFires), for the next try.
 */
export const FIRE_OPS_PER_TRY = 50;
/** A fire's tries under their own op ids: past this its try is refused (nothing sent, the fire stays owed), never set aside. */
export const FIRE_OP_ATTEMPTS_MAX = 10_000;

interface FireOps {
  /** The fires to deliver now. */
  go: TriggerFiredEvent[];
  /**
   * Fires of `go` another machine began and left no result for (an op of theirs 'unknown' at the witnesses): it
   * may have delivered them. They go again under their next op id, alone in their try (the same grouping gives the
   * same message id, which the session queue takes once), and Walnut Health names each. `opId`: the op in doubt.
   */
  inDoubt: Array<{ fire: TriggerFiredEvent } & FireDoubt>;
  /** Fires whose op is known already: an earlier holder began or ended it, so it is not delivered again. */
  setAside: TriggerFiredEvent[];
  /** Fires past FIRE_OPS_PER_TRY: left untried, neither recorded nor acked. */
  later: TriggerFiredEvent[];
  /** Each begun op: its id, the try's number, and whether an earlier try of this process holds it (its work may be out). */
  begun: Array<{ fire: TriggerFiredEvent; opId: string; attempt: number; held: boolean }>;
  /** The witnesses took no begin (no permission, no majority): nothing is delivered now. */
  refused?: string;
}

/** A fire's op another machine began and left no result for (FireOps.inDoubt); kept with its next try (OwedFire.opDoubt). */
type FireDoubt = { opId: string; by?: string; self?: true };

/** A fire's key among one trigger's fires: its epoch and seq. */
const fireKey = (e: { epoch?: string; seq: number }) => `${e.epoch ?? ''}:${e.seq}`;

/**
 * Begin each fire's op (triggerFireOpId), from the try its kept copy names (OwedFire.opTry) or this process last
 * reported. A fire whose op ended 'not-sent' (a try that failed before its work was out) is tried under its next id,
 * and so is one an earlier process of this machine registered and never reported (it stopped or died with the try
 * under way) since another machine last led this data: its work, if it went out, went out from this data, where the
 * session queue took the try's message id once (onceById; the same fires give the same id; a replay grouped otherwise
 * may deliver it again, as with the takeover off). One another machine registered and never reported ('unknown':
 * it began the try and left no result, so its work may be out) is delivered again under its next id too, by the same
 * message id, which the session queue took once if that machine's delivery reached the data this server started
 * from (the standby copy carries the queue file); it is marked in doubt (FireOps.inDoubt), goes alone in its try, and
 * Walnut Health names it. One whose op this process holds still ('sending': its try's work may be out) goes on under
 * it, with the same message id, as before. Any other known op ('sent', a 'not-sent' last try is tried on) is set
 * aside: another machine delivered it. A refusal for any other reason ends the try: the fires it began are reported
 * 'not-sent' (nothing went out), and the daemon replays them. A fire its host delivered is only recorded: nothing is
 * sent for it, so it begins nothing.
 */
async function beginFireOps(jobId: string, fires: readonly TriggerFiredEvent[], begin: (opId: string) => Promise<void>): Promise<FireOps> {
  const ops: FireOps = { go: [], inDoubt: [], setAside: [], later: [], begun: [] };
  for (const fire of fires) {
    if (isHostDelivery(fire.host)) { ops.go.push(fire); continue; }
    if (ops.begun.length >= FIRE_OPS_PER_TRY) { ops.later.push(fire); continue; }
    const first = triggerFireOpId(jobId, fire);
    const remembered = fireTriesNotSent.get(first);
    const from = Math.max(remembered?.next ?? 1, (fire as OwedFire).opTry ?? 1);
    // A doubt an earlier try met stays with the fire: its later tries start past the op in doubt.
    const was = remembered?.doubt ?? (fire as OwedFire).opDoubt;
    let doubt: FireOps['inDoubt'][number] | undefined = was ? { fire, ...was } : undefined;
    for (let attempt = from; ; attempt++) {
      const opId = triggerFireOpId(jobId, fire, attempt);
      if (attempt > FIRE_OP_ATTEMPTS_MAX) {
        reportBegunNotSent(ops);
        return { ...ops, go: [], inDoubt: [], begun: [], refused: `fire ${opId} was tried ${FIRE_OP_ATTEMPTS_MAX} times under its own op ids: it waits, kept` };
      }
      try {
        await begin(opId);
      } catch (err) {
        const known = knownOpState(err);
        if (known === 'not-sent' || knownOpOfEarlierRun(err)) continue;
        if (known === 'unknown') {
          const by = knownOpBy(err);
          doubt ??= { fire, opId, ...(by ? { by: by.by, ...(by.self ? { self: true as const } : {}) } : {}) };
          continue;
        }
        if (known === 'sending') { ops.go.push(fire); ops.begun.push({ fire, opId, attempt, held: true }); if (doubt) ops.inDoubt.push(doubt); break; }
        if (known) { ops.setAside.push(fire); fireTriesNotSent.delete(first); break; }
        reportBegunNotSent(ops);
        return { ...ops, go: [], inDoubt: [], begun: [], refused: doorRefusalMessage(err) };
      }
      ops.go.push(fire);
      ops.begun.push({ fire, opId, attempt, held: false });
      if (doubt) ops.inDoubt.push(doubt);
      break;
    }
  }
  return ops.inDoubt.length ? inDoubtAlone(ops) : ops;
}

/**
 * A try with fires in doubt delivers those alone: the message id is the grouping's (fireMessageId), so the fires the
 * other machine's try carried, delivered together again, meet the id its queue took once; a fire added to them would
 * make a new id. The other fires wait for a later try (unacked or kept, as past FIRE_OPS_PER_TRY): one this try began
 * is reported 'not-sent' (nothing of it went out) and goes under its next op id; one an earlier try holds stays held.
 */
function inDoubtAlone(ops: FireOps): FireOps {
  const doubted = new Set(ops.inDoubt.map((d) => d.fire));
  const wait = ops.go.filter((f) => !doubted.has(f));
  if (wait.length === 0) return ops;
  for (const b of ops.begun) if (!doubted.has(b.fire) && !b.held) { reportOutwardSend(b.opId, 'not-sent'); rememberTry(b.opId, b.attempt + 1, doubtOf(ops, b.fire)); }
  return {
    ...ops,
    go: ops.go.filter((f) => doubted.has(f)),
    begun: ops.begun.filter((b) => doubted.has(b.fire)),
    later: [...wait, ...ops.later],
  };
}

/**
 * Fires another machine began and left no result for, delivered again here (or set aside: the executor keeps no id
 * once): one Walnut Health line per try, naming the trigger and each op, so it never happens unseen. The person
 * checks the target once: if the other machine's delivery landed after the copy this server started from, the target
 * may have it twice. The op in doubt stays listed as unresolved in `walnut leader status`.
 */
async function tellFiresInDoubt(job: CronJob, ops: FireOps, result: DeliverResult, log: CronServiceState['deps']['log']): Promise<void> {
  const inDoubt = ops.inDoubt;
  const ids = inDoubt.map((d) => d.opId);
  try {
    const machines = [...new Set(inDoubt.map((d) => d.by).filter((b): b is string => !!b))];
    // What a person reads of these ops (`walnut leader status`): delivered again, never "never sent again".
    const outcome = result.status !== 'ok' ? 'refused' as const
      : result.setAside ? 'set-aside' as const : result.ranAlready ? 'ran-already' as const : result.followed ? 'followed' as const : 'delivered-again' as const;
    const at = new Date().toISOString();
    try {
      const { noteRedeliveredOps } = await import('../leader/switch/records.js');
      noteRedeliveredOps(WALNUT_HOME, inDoubt.map((d) => ({
        id: d.opId, as: ops.begun.find((b) => b.fire === d.fire)?.opId ?? d.opId, trigger: job.id, ...(d.by ? { by: d.by } : {}), at, outcome,
      })));
    } catch (err) {
      log.error('trigger fire in doubt: its record for walnut leader status could not be written', { jobId: job.id, opIds: ids, error: err instanceof Error ? err.message : String(err) });
    }
    // A switch back: the op is this machine's own, begun by an earlier process of it before another machine led this data.
    const self = inDoubt.every((d) => d.self);
    const from = self
      ? `An earlier process of this machine${machines.length ? ` (${machines.join(', ')})` : ''}`
      : `The previous machine${machines.length ? ` (${machines.join(', ')})` : ''}`;
    const before = self ? 'before another machine led this data' : 'before this machine took over';
    const who = self ? 'an earlier process of this machine' : 'the previous machine';
    const where = result.delivered?.sessionId ? ` into session ${result.delivered.sessionId}` : '';
    const title = result.status !== 'ok'
      ? `Trigger "${job.name}": a fire ${who} began, with no result, was not delivered again here`
      : result.setAside
      ? `Trigger "${job.name}": a fire ${who} began, with no result, was set aside here`
      : result.ranAlready
        ? `Trigger "${job.name}": a fire ${who} began, with no result, had run already: not run twice`
        : result.followed
          ? `Trigger "${job.name}": a fire ${who} began, with no result, is still starting: followed here, not run twice`
          : `Trigger "${job.name}": a fire ${who} began, with no result, was delivered again here`;
    const began = `${from} began delivering trigger ${job.id} (op ${ids.join(', ')}) and left no result ${before}. `;
    // A watcher's run is a model turn: one in flight on the other machine may have done some of its outcomes already.
    const turn = job.executor?.type === 'watcher'
      ? ' A watcher run the other machine had not finished when the copy was taken may repeat what it did (its tasks, notes or messages): its outcomes keep no id of their own.'
      : '';
    const body = result.status !== 'ok'
      ? `${began}${clauseOf(result.error ?? 'Its delivery failed for good')}. Check whether it ran, and run it by hand if not.`
      : result.setAside
      ? `${began}${clauseOf(result.summary ?? 'Its target took nothing')}, so Walnut did not deliver it again: check whether it ran.`
      : result.ranAlready
        ? `${began}Its message id shows it ran already, so nothing was sent again${result.summary ? ` (${result.summary.replace(/[.\s]+$/, '')})` : ''}.`
        : result.followed
          ? `${began}Its run was begun already and has not started yet: Walnut follows it here (one waiting for a free slot starts from its task's queue; one starting is watched to its start deadline), and starts nothing new${result.summary ? ` (${result.summary.replace(/[.\s]+$/, '')})` : ''}.`
        : `${began}Walnut delivered it again${where} under the same message id, which this data takes once; `
          + `only a delivery that landed after the standby copy this data came from can show twice.${turn}`;
    const { raiseHealthItem } = await import('../notifications/health-items.js');
    const raised = await raiseHealthItem({
      kind: 'operation-error', severity: 'warning', title, body,
      dedupKey: `leader-fire-again:${ids[0]}`, category: 'Leader switch',
    }, 'leader-switch', { once: true });
    // False: the Health store could not be written. `walnut leader status` still lists the op, as delivered again.
    if (raised === false) log.error('trigger fire in doubt: its Health line was not written', { jobId: job.id, opIds: ids });
    log.warn(`trigger fire in doubt: ${outcome}`, { jobId: job.id, opIds: ids, by: machines });
  } catch (err) {
    log.error('trigger fire in doubt: its Health line could not be raised', { jobId: job.id, opIds: ids, error: err instanceof Error ? err.message : String(err) });
  }
}

const clauseOf = (t: string): string => {
  const x = t.replace(/[.\s]+$/, '');
  return x.charAt(0).toUpperCase() + x.slice(1);
};

/** A try ended before any delivery: the ops it began itself went nowhere. One an earlier try holds may be out: not reported. */
function reportBegunNotSent(ops: FireOps): void {
  for (const b of ops.begun) if (!b.held) { reportOutwardSend(b.opId, 'not-sent'); rememberTry(b.opId, b.attempt + 1, doubtOf(ops, b.fire)); }
}

/** The doubt a try met for `fire` (FireOps.inDoubt), without the fire. */
function doubtOf(ops: FireOps, fire: TriggerFiredEvent): FireDoubt | undefined {
  const d = ops.inDoubt.find((x) => x.fire === fire);
  return d ? { opId: d.opId, ...(d.by ? { by: d.by } : {}), ...(d.self ? { self: true as const } : {}) } : undefined;
}

/**
 * The next try of a fire whose earlier tries this process reported 'not-sent', by the fire's first op id, and the
 * doubt they met (FireDoubt). Memory only; a kept fire carries both in its copy too (OwedFire.opTry, opDoubt), which
 * the standby copy takes to the next holder. A fire neither keeps starts from its first op id again after a restart,
 * and meets its doubt again there.
 */
const fireTriesNotSent = new Map<string, { next: number; doubt?: FireDoubt }>();
const FIRE_TRIES_REMEMBERED = 1_000;

function rememberTry(opId: string, next: number | null, doubt?: FireDoubt): void {
  const first = opId.replace(/#\d+$/, '');
  fireTriesNotSent.delete(first);
  if (next === null) return;
  fireTriesNotSent.set(first, { next, ...(doubt ? { doubt } : {}) });
  if (fireTriesNotSent.size > FIRE_TRIES_REMEMBERED) fireTriesNotSent.delete(fireTriesNotSent.keys().next().value!);
}

/**
 * A try's ops once its delivery ended; returns each fire's next try. Delivered, or refused for good (recorded, never
 * tried again): 'sent'. Failed before its work was out (the executor said so, or threw before it marked anything
 * sent): 'not-sent', so the next try, here or on a later holder, takes the fire's next op id. A try whose work may be
 * out (its deadline passed, its store under way), or that went on under an op an earlier try of this process holds,
 * reports nothing for it: this process's retry goes on under the same op id and message id; another machine sets it aside.
 */
function reportFireOps(ops: FireOps, result: DeliverResult, mayBeOut: boolean): Map<string, number> {
  const next = new Map<string, number>();
  const retry = result.status === 'error' && result.retryable === true;
  for (const b of ops.begun) {
    if (retry && (mayBeOut || b.held)) {
      // Its op stays this process's ('sending'); a doubt it met goes with its next try, which begins under that op again.
      const doubt = doubtOf(ops, b.fire);
      if (doubt) rememberTry(b.opId, b.attempt, doubt);
      next.set(fireKey(b.fire), b.attempt);
      continue;
    }
    reportOutwardSend(b.opId, retry ? 'not-sent' : 'sent');
    rememberTry(b.opId, retry ? b.attempt + 1 : null, doubtOf(ops, b.fire));
    next.set(fireKey(b.fire), b.attempt + 1);
  }
  return next;
}

/**
 * A try that delivers nothing after its begins: the witnesses took no begin, or every fire waits for a later try.
 * The running marker goes and nothing is recorded or acked (the daemon replays it; a kept fire stays kept); no
 * attempt is counted. A fire set aside meanwhile is recorded as delivered (setAsideFires).
 */
async function settleUnbegun(
  state: CronServiceState, job: CronJob, ops: FireOps, skipped: Pick<TriggerFiredApplied, 'duplicateSeqs' | 'supersededSeqs' | 'heldSeqs'>,
): Promise<TriggerFiredApplied> {
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const target = state.store?.jobs.find((j) => j.id === job.id) ?? job;
    if (!target.state) target.state = {};
    target.state.runningAtMs = undefined;
    // The other fires of the try wait, so the trigger's retry clock stays as it was.
    if (ops.setAside.length) setAsideFires(state, target, ops.setAside, { keepRetryClock: true });
    await persist(state);
    emit(state, { jobId: target.id, action: 'finished', status: 'skipped', summary: ops.refused ?? 'its fires wait for a later try', runAtMs: state.deps.nowMs() });
    return { found: true, duplicate: false, delivered: false, retry: true, waiting: true, jobName: target.name, ...(ops.refused ? { error: ops.refused } : {}), ...skipped };
  });
}

/**
 * Fires set aside (their op is known: another holder delivered them, or may have): recorded as processed, so they are
 * acked and never delivered again here, and the trigger's retry clock goes as after a delivery that worked.
 */
function setAsideFires(state: CronServiceState, target: CronJob, fires: readonly TriggerFiredEvent[], o: { keepRetryClock?: boolean } = {}): void {
  for (const e of fires) recordFireSeq(target.state, e);
  const left = (target.state.owedFires ?? []).filter((x) => !fires.some((e) => sameFire(x, e)));
  target.state.owedFires = left.length > 0 ? left : undefined;
  if (!o.keepRetryClock) target.state.fireRetry = undefined;
  state.deps.log.info('trigger fires set aside: their op is known at the witnesses (another holder began them)', {
    jobId: target.id, seqs: fires.map((e) => e.seq),
  });
}

/** The kept copies of fires this try began carry their next try (OwedFire.opTry) and its doubt (opDoubt), so a later holder starts there. */
function stampOwedTries(target: CronJob, next: ReadonlyMap<string, number> | null, inDoubt?: FireOps['inDoubt']): void {
  if (!next?.size || !target.state.owedFires) return;
  const doubts = new Map((inDoubt ?? []).map((d) => [fireKey(d.fire), { opId: d.opId, ...(d.by ? { by: d.by } : {}), ...(d.self ? { self: true as const } : {}) }]));
  target.state.owedFires = target.state.owedFires.map((o) => {
    const n = next.get(fireKey(o));
    const doubt = doubts.get(fireKey(o));
    return n !== undefined && n > 1 ? { ...o, opTry: n, ...(doubt ? { opDoubt: doubt } : {}) } : o;
  });
}
/**
 * The trigger's retry chain: its failed tries in a row, whichever fires they carried (every fire of
 * one trigger goes to the same place, so a new fire waits out the chain's clock too, and several
 * unacked fires never restart each other's count). `chainSeqs` are the waiting fires of the same
 * epoch as these (another epoch numbers its fires apart).
 */
function retryChainOf(s: CronJob['state'], fresh: readonly TriggerFiredEvent[]) {
  const head = fresh[0];
  const chain = s.fireRetry;
  const sameEpoch = !!chain && !!head && (chain.epoch ?? '') === (head.epoch ?? '');
  const chainSeqs = chain && sameEpoch ? chain.seqs ?? [chain.seq] : [];
  return { chain, chainSeqs };
}

/** When the trigger's next delivery try is due, if it waits for one. */
export function fireRetryDueAt(s: CronJob['state'] | undefined): number | undefined {
  const chain = s?.fireRetry;
  const last = chain?.lastTryAtMs;
  if (!chain || typeof last !== 'number' || !Number.isFinite(last)) return undefined;
  return last + fireRetryWaitMs(chain.attempts);
}

/**
 * When the trigger's next try is not due yet: when it is. A last try dated after now (the clock
 * moved back) is not waited on.
 */
function fireRetryNotDue(s: CronJob['state'], fresh: readonly TriggerFiredEvent[], nowMs: number): { atMs: number; seq: number } | undefined {
  const last = s.fireRetry?.lastTryAtMs;
  const atMs = fireRetryDueAt(s);
  if (atMs === undefined || nowMs < last!) return undefined;
  return nowMs < atMs ? { atMs, seq: s.fireRetry!.seq ?? fresh[0]?.seq } : undefined;
}

/** One daemon fire: its trigger, numbering and number. */
function sameFire(a: { id: string; epoch?: string; seq: number }, b: { id: string; epoch?: string; seq: number }): boolean {
  return a.id === b.id && (a.epoch ?? '') === (b.epoch ?? '') && a.seq === b.seq;
}

/** A fire as the server keeps it: the daemon's event, without a host's delivery mark or a replay flag. */
function owedCopy(e: TriggerFiredEvent): OwedFire {
  const { host: _host, ...rest } = e;
  const copy = { ...rest } as OwedFire & { replay?: unknown };
  delete copy.replay;
  return copy;
}

/** The newest fire's time: a batch is dated by the moment its backlog ends. */
function newestAt(fires: readonly TriggerFiredEvent[], fallback: number): number {
  const times = fires.map((e) => e.atMs).filter((t) => Number.isFinite(t));
  return times.length ? Math.max(...times) : fallback;
}
