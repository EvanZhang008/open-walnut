/**
 * Cron job types — adapted from moltbot/src/cron/types.ts
 * Simplified for Walnut's single-process model (no agentId, no multi-channel delivery).
 */

import type { SubsystemLogger } from '../../logging/index.js';
import type { CronSteps } from './definition-steps-file.js';
import type { MachineFaultKind, MachineRecord, TriggerFiredEvent } from '../../providers/trigger-check-core.js';
import type { CheckDue } from '../../providers/trigger-due-core.js';

/** A fire the server keeps until it is delivered (CronJobState.owedFires): the daemon's event, without a host delivery. */
/**
 * A fire the server keeps itself. `opTry`: with the leader switch's automatic takeover on, the try its next delivery
 * registers its op id under (cron/trigger-apply.ts triggerFireOpId), so a later holder starts there. `opDoubt`: an
 * earlier try met this fire's op that another machine began and left no result for (its id, and that machine), so its
 * later tries, which start past that op, still deliver it as a fire in doubt.
 */
export type OwedFire = Omit<TriggerFiredEvent, 'host'> & { opTry?: number; opDoubt?: { opId: string; by?: string; self?: true } };

// ── Schedule: three kinds ──

export type CronSchedule =
  | { kind: 'at'; at: string }
  | { kind: 'every'; everyMs: number; anchorMs?: number }
  | { kind: 'cron'; expr: string; tz?: string };

// ── Session target ──

export type CronSessionTarget = 'main' | 'isolated';

// ── Wake: the counter half of a routine's trigger ──

/**
 * A second, INDEPENDENT reason to run: enough new items arrived. Deliberately
 * not a fourth `CronSchedule` kind — a schedule must answer "when is the next
 * run", and a counter has no answer to that. The clock and the counter sit side
 * by side: `schedule` still drives the timed run, `wake` runs the job early.
 *
 * The subscription that FEEDS the counter lives in the routines layer
 * (src/core/routines/wake-events.ts). The cron engine never imports the event
 * bus, which is what keeps it testable with nothing but an injected clock.
 */
export type CronWake = {
  /**
   * EXACT bus event names ('plugin:mail:messages-received'). Not prefixes: a
   * prefix would count every sibling event a plugin emits
   * (plugin:mail:draft-changed) as a new item to process.
   */
  events: string[];
  /** Numeric payload field to add per event; absent = +1 per event. */
  countField?: string;
  /** Run as soon as the counter reaches this. 0 = clock only. */
  threshold: number;
  /** A timed run whose counter is 0 is skipped instead of dispatched. */
  skipWhenIdle?: boolean;
};

// ── Check (walnut-trigger) ──

/**
 * A trigger: the routine's `check` script, run by the DAEMON on `host` on the
 * schedule's interval. The daemon owns the clock, the run and the dedup state;
 * the server only stores this, pushes it, and delivers the fires it reports.
 * See docs/plan/walnut-trigger.md.
 */
export type TriggerCheck = {
  /** Shell command. Reads `{state,lastFireAt,now}` on stdin, prints one JSON line. */
  run: string;
  cwd?: string;
  /** Which daemon runs it. '__local__' = this machine. Never optional in a
   *  stored job: a check with no host has nowhere to run. */
  host: string;
  timeoutSeconds?: number;
  maxFiresPerDay?: number;
  /** Set when a plugin's trigger template built `run` (src/core/routines/trigger-templates.ts). */
  template?: { id: string; params: Record<string, string>; label?: string };
};

/** Where a fire ended up. `retrying` = still owned by the daemon, not a failure. */
export type TriggerAuditDelivery = {
  status: 'ok' | 'error' | 'retrying';
  /** The executor's own sentence ("sent to session …", "resumed …"). */
  summary?: string;
  /** The session that received it, when one was picked (absent for a fresh start). */
  sessionId?: string;
  error?: string;
  /** Its message waits for its task's move to another host (sessions/switch-flight.ts): this row's id, until it lands. */
  heldMessageId?: string;
};

/**
 * One line of a trigger's audit trail (src/core/cron/trigger-audit.ts). A quiet
 * or failed check carries the verdict only; a fire also carries where it went and
 * a preview of the exact text the session received.
 */
export type TriggerAuditEntry = {
  atMs: number;
  outcome: 'fired' | 'quiet' | 'error';
  reason?: 'fire-false' | 'all-seen' | 'rate-limited';
  items?: number;
  durationMs?: number;
  error?: string;
  /** Fires only: the daemon's (epoch, seq) for this fire. */
  seq?: number;
  epoch?: string;
  /** Fires only: how many delivery attempts this ONE fire took. */
  attempts?: number;
  /**
   * Fires only, set when a backlog was delivered as ONE envelope: how many fires
   * it merged. `seq` is then the lowest of them, `atMs` the newest fire's time
   * and `firstAtMs` the oldest's.
   */
  coalesced?: number;
  firstAtMs?: number;
  /** Fires only, set when the delivery landed long after the (oldest) fire. */
  deliveredAtMs?: number;
  /** Fires only. */
  delivery?: TriggerAuditDelivery;
  /** Fires only: the message the session actually received, clamped. */
  injected?: { chars: number; preview: string };
  /**
   * Fires only: how the turn that took the fire, and nothing else, ended (routines/trigger-answers.ts):
   * `ack` on the agent-ack line alone with no change made, `words` otherwise. Absent: unknown (no such turn seen).
   */
  answer?: 'ack' | 'words';
  /** Fires only: its message carried the noisy-trigger line (routines/trigger-ack-streak.ts). */
  ackNote?: boolean;
  /** What the daemon repaired in what the check printed (an over-long id, a dropped item). */
  warnings?: string[];
  /** A run someone asked for (Run now), not one the schedule made. */
  manual?: true;
  /** Check errors only: the daemon killed the check at its time limit (trigger-time-limit.ts). */
  killedAtLimit?: boolean;
  /** The time limit this run ran under, in seconds (the check's limit may change later). */
  limitSeconds?: number;
  /** Check errors only: the machine failed it, not the check (trigger-check-core.ts MACHINE_FAULT_KINDS). */
  fault?: MachineFaultKind;
  /** Check errors only: the check ran and could not read its source (trigger-unreadable-core.ts): not counted. */
  unreadable?: true;
  /**
   * Check errors only: the check ran while no server took its report (this machine slept, the link was
   * down) and was reported afterwards: not counted. The latest one is run again when a server is back, and
   * that run counts when it ends with a server connected (daemon-trigger-set.ts failedAway).
   */
  reportedLate?: true;
  /**
   * A run's outcome that came before the row of the fire that started it (the run ended before
   * the fire was recorded): the run's ref (its task id), so that row folds it in when it is
   * written (trigger-audit.ts appendFireRow). Gone once folded.
   */
  outcomeOf?: string;
};

/** The daemon's last report about a check, for the card and the error counter. */
export type TriggerLastCheck = {
  atMs: number;
  outcome: 'fired' | 'quiet' | 'error';
  reason?: 'fire-false' | 'all-seen' | 'rate-limited';
  items?: number;
  error?: string;
  durationMs?: number;
  /** A fired check whose delivery failed transiently; the daemon will replay it. */
  retryPending?: boolean;
  /** The daemon killed the check at its time limit (trigger-time-limit.ts). */
  killedAtLimit?: boolean;
  /** The time limit this check ran under, in seconds (the check's limit may change later). */
  limitSeconds?: number;
  /** An error the machine caused, not the check (trigger-check-core.ts MACHINE_FAULT_KINDS): not counted. */
  fault?: MachineFaultKind;
  /** An error that says the check could not read its source (trigger-unreadable-core.ts): not counted. */
  unreadable?: true;
  /** An error reported after the fact, by a check that ran while no server took its report (TriggerAuditEntry): not counted. */
  reportedLate?: true;
  /**
   * A quiet check whose script said nothing it watches is in flight now (`"idle": true`,
   * trigger-check-core.ts checkIdleOf). A watch of the task's own work counts as that work going on
   * only while its latest check did not say this (task-wait-wake.ts ownWorkInFlight). Absent from
   * an older daemon's reports, which keep the old reading.
   */
  idle?: true;
};

// ── Executor (routines layer) ──
//
// Base shapes live here (not in ../routines/) so the cron engine can reference
// them without a circular import. The routines module re-exports them and adds
// the registry/definition machinery.

/** Which executor runs this job + its type-specific config. */
export type RoutineExecutorRef = {
  type: string;
  config: Record<string, unknown>;
};

export type ExecutorRunResult = {
  status: 'ok' | 'error';
  summary?: string;
  error?: string;
  /**
   * The failure was transient (a throw, a timeout, an unreachable host) and the
   * same message may be delivered again later. A deliberate refusal (the target
   * task is complete, the config is invalid) leaves this unset: retrying it
   * would only repeat the refusal.
   */
  retryable?: boolean;
  /**
   * What a trigger's delivery actually did, for the audit trail: which session
   * received it and the exact text it was handed. The executor is the only layer
   * that knows both (it picks the session and builds the envelope).
   */
  delivered?: { sessionId?: string; text?: string; heldMessageId?: string };
  /**
   * A trigger fire in doubt (ExecutorRunContext.inDoubt) this executor did not deliver: its only way out keeps no id
   * once (a launch), so delivering it again could be a second delivery. Recorded as processed; Walnut Health says so.
   */
  setAside?: true;
  /**
   * A trigger fire taken once by its message id (ExecutorRunContext.onceById) whose work was found done already: its
   * session queue took the id, or its launch's session or run is here. Nothing was sent now.
   */
  ranAlready?: true;
  /** A trigger fire whose run was found begun already and still starting: followed there, nothing launched now. */
  followed?: true;
  /** The executor did nothing by its own rule (background model calls are off here): not a run of the fire. */
  skipped?: true;
};

/**
 * What the cron engine tells an executor beside the message.
 * `runForMs`: a catch-up run stands for this missed slot (run-log.ts); a title dates by it.
 * `parts`: the pieces the message was joined from (`lead + initOutput + "\n\n" + instructions`), so
 * an executor can keep a fence Walnut built (a triage batch) as it is and frame only Walnut's own
 * words beside it, instead of splitting the joined text again.
 */
export interface ExecutorRunContext {
  runForMs?: number;
  /**
   * The message's id, the same on every try of the same trigger fires (trigger-check-core.ts fireMessageId).
   * The fires' own guard is trigger-apply.ts (id, epoch, seq); this id covers a try cut after the send: the
   * queue keeps one row of it while queued, and a resend keeps the line's uuid (session-queue-lines.ts).
   */
  messageId?: string;
  /**
   * With the leader switch's automatic takeover on: the receiver takes `messageId` once, ever (the session queue's
   * 'taken' fate, kept in the queue file, which a standby copy carries; relay-fates.ts MAX_TRIGGER_FATES), not only
   * while its row is queued. A fire delivered again after a restart or a takeover then queues nothing.
   */
  onceById?: true;
  /**
   * A trigger fire another machine began and left no result for (its op is 'unknown' at the witnesses): it may have
   * been delivered already. It goes only where `messageId` is taken once (a session's queue, with `onceById`); an
   * executor with no such way (a launch) sets it aside (ExecutorRunResult.setAside).
   */
  inDoubt?: true;
  parts?: { lead: string; initOutput: string; instructions: string };
  /** The scheduled slot this run stands for (absent for Run now): keys the run's one message (routine-run-ids.ts). */
  slotMs?: number;
  /**
   * Call the moment the run's work is durable: its message stored in a session's queue, its session
   * or task launched. The run is then recorded as run even when its record cannot be written when
   * the executor returns (a restart, a sleep through its timeout, a throw after the send): the
   * cron engine settles it instead of running the slot again (cron/sent-run.ts). Only the first call
   * counts. The promise is the mark's write; an executor never needs to wait for it.
   */
  markSent?: (info?: SentInfo) => Promise<void>;
  /**
   * Asked right before the run's message is stored in a session's queue (its stillWanted): false and
   * nothing is stored (the send throws). A trigger fire's delivery deadline shuts it, so a fire it
   * calls timed out never lands too (cron/trigger-apply.ts, lib/send-deadline.ts).
   */
  stillWanted?: () => boolean;
  /**
   * A trigger fire's two forms (routines/trigger-fire-text.ts). The run's `message` is the whole one;
   * an executor that sends into a conversation asks `chooseFireText` which of them goes there.
   */
  fire?: TriggerFireText;
}

/** One delivery of a trigger's fires, as it reads whole and as a repeat. */
export interface TriggerFireText {
  triggerId: string;
  promptHash: string;
  /** The envelope with the trigger's whole prompt. */
  full: string;
  /** The same envelope with one line in the prompt's place; null when the prompt is no longer than that line. */
  repeat: string | null;
}

/** What an executor knows when its work went out. */
export type SentInfo = { sessionId?: string; summary?: string; /** Its message waits for its task's move (TriggerAuditDelivery.heldMessageId). */ heldMessageId?: string };

/**
 * A run whose work went out before its record was written (ExecutorRunContext.markSent). Cleared
 * when the run is recorded; one still here when no run is in flight is settled as run
 * (cron/sent-run.ts). Additive: an older server keeps it as it is and ignores it.
 */
export type SentRun = {
  /** The run's start: its record's lastRunAtMs. */
  startedAtMs: number;
  /** When its work went out. */
  atMs: number;
  slotMs?: number;
  firstSlotMs?: number;
  catchUpMs?: number;
  manual?: true;
  /** A wake routine's counter as the run read it (applyJobResult subtracts it). */
  wakeObserved?: number;
  sessionId?: string;
  summary?: string;
};

/** Injected by the server: dispatches a due job to its executor implementation. */
export type RunExecutorFn = (
  job: CronJob,
  executor: RoutineExecutorRef,
  message: string,
  ctx?: ExecutorRunContext,
) => Promise<ExecutorRunResult>;

// ── Wake mode ──

export type CronWakeMode = 'now' | 'next-cycle';

// ── Init Processor (optional pre-step action) ──

export interface InitProcessor {
  actionId: string;
  params?: Record<string, unknown>;
  invokeAgent?: boolean;            // pipe output to session target (default: true)
  targetAgent?: string;             // specific subagent (bypasses payload flow)
  targetAgentModel?: string;        // model override for target agent
  timeoutSeconds?: number;
}

export type InitProcessorPatch = Partial<InitProcessor> | null; // null = remove

// ── Payload ──

export type CronPayload =
  | { kind: 'systemEvent'; text: string }
  | { kind: 'agentTurn'; message: string; timeoutSeconds?: number };

export type CronPayloadPatch =
  | { kind: 'systemEvent'; text?: string }
  | { kind: 'agentTurn'; message?: string; timeoutSeconds?: number };

// ── Delivery (for isolated jobs) ──

export type CronDeliveryMode = 'none' | 'announce';

export type CronDelivery = {
  mode: CronDeliveryMode;
  bestEffort?: boolean;
};

/**
 * One run of a routine without a check (run-log.ts): every run, whatever its executor, so a run
 * that did not happen can be seen after the next one replaced `state.last*`.
 */
export type RoutineRunEntry = {
  /** When the run started. */
  atMs: number;
  status: 'ok' | 'error' | 'skipped';
  durationMs: number;
  /** The slot the run was due at (absent for Run now and for rows a host's clock reported late). */
  slotMs?: number;
  error?: string;
  summary?: string;
  sessionId?: string;
  /** A person or an agent pressed Run now. */
  manual?: true;
  /** A catch-up run made for this missed slot. */
  catchUpMs?: number;
  /** The try inside its slot, from 2 (a start that failed and was tried again). */
  attempt?: number;
  /** A failed start that will be tried again at this time, inside its slot. */
  willRetryAtMs?: number;
  /** Identical skips in a row are one row: how many, and when the first was. */
  repeats?: number;
  firstAtMs?: number;
  /**
   * The row stands for every slot from this one to `slotMs`: the first of identical skips in a
   * row, or the oldest slot one late run caught up (the server was down, an earlier run held it).
   */
  firstSlotMs?: number;
  /**
   * The run did not do its work because an earlier run of this routine has not started yet (the
   * task it waits in): its slots stay owed and the next run that does start stands for them
   * (run-log.ts runSlots). Never a run that covers its slot.
   */
  heldBy?: string;
  /** Other slots this one run stood for (a host's clock delivering several at once). */
  alsoSlotsMs?: number[];
};

// ── Runtime state ──

export type CronJobState = {
  nextRunAtMs?: number;
  runningAtMs?: number;
  lastRunAtMs?: number;
  lastStatus?: 'ok' | 'error' | 'skipped';
  lastError?: string;
  lastDurationMs?: number;
  consecutiveErrors?: number;
  /** A run whose work went out before its record was written (cron/sent-run.ts). */
  sentRun?: SentRun;
  /**
   * When a person or an agent switched the routine off (Pause), cleared when it
   * is switched back on. Absent on a routine that is off for another reason: a
   * trigger the server stopped after its check kept failing, or one switched off
   * before this field existed.
   */
  pausedAtMs?: number;
  /** Check jobs only: what the daemon reported about the most recent run. */
  lastCheck?: TriggerLastCheck;
  /**
   * Check jobs only: when the user was last told this trigger's fire budget is
   * holding fires back. At most one notice a day, kept here rather than in the
   * notification's dedupKey so dismissing the notice does not bring it back on
   * the next held check five minutes later.
   */
  fireBudgetNoticeAtMs?: number;
  /**
   * Check jobs only: when the target task's session was last told the daemon had
   * to repair what the check printed (an over-long id shortened, an item dropped).
   * At most once a day: the same script repeats the same slip on every check.
   */
  warningNoticeAtMs?: number;
  /**
   * Check jobs only, for telling people a check keeps failing (trigger-health.ts):
   * when the current run of failed checks began, when the target task's session was
   * last told a check failed, and the run (named by its start) the owning task or its
   * lead was told keeps failing ("User" in the field name is historical: that task gets the notice).
   */
  checkErrorSinceMs?: number;
  checkErrorNoticeAtMs?: number;
  checkErrorUserNoticeSinceMs?: number;
  /**
   * Check jobs only: when the current run of checks the machine failed began (trigger-apply.ts
   * MACHINE_FAULT_QUIET_MAX_MS). Any other outcome ends it.
   */
  machineFaultSinceMs?: number;
  /** The run of machine-failed checks (named by its start) the owning task or its lead was told about. */
  machineFaultToldSinceMs?: number;
  /**
   * Check jobs only: a failure was put down to its machine sleeping, waking or starving (host_woke,
   * host_starved) at this time, and no check has passed since. Until one does, the next such failure
   * counts as the script's: one excuse per run of failures, so a laptop that runs its checks only in dark
   * wakes overnight cannot excuse a broken script all night (trigger-apply.ts).
   */
  strainExcusedAtMs?: number;
  /**
   * Check jobs only: when the current run of checks that could not read their source began
   * (trigger-apply.ts UNREADABLE_TELL_AFTER_MS). Any other outcome ends it.
   */
  unreadableSinceMs?: number;
  /** Check jobs only: what the watch must have told by a time, as its last quiet check said (providers/trigger-due-core.ts). */
  due?: CheckDue[];
  /** The last ids it fired and when: what is due under one of them kept its word (watch-guard/due.ts). */
  dueFired?: Record<string, number>;
  /** The run of unreadable checks (named by its start) the owning task or its lead was told about. */
  unreadableToldSinceMs?: number;
  /** When it was last told one (trigger-apply.ts UNREADABLE_TELL_AGAIN_MS). */
  unreadableToldAtMs?: number;
  /**
   * Check jobs only: the highest fire already processed, as (epoch, seq). The
   * daemon's seq restarts at 0 whenever its state file is recreated (a reboot
   * that cleared its dir, a very old daemon re-arming); the epoch it mints with
   * that file tells the server to start its mark over instead of swallowing the
   * next N fires as replays. `lastFireEpoch` is absent for a pre-epoch daemon.
   */
  lastFireSeq?: number;
  lastFireEpoch?: string;
  /**
   * When the trigger last fired: the time of its newest `fired` row in fireLog, kept as state
   * (store.ts persist) because the history is written later than the state and a crash can lose
   * the row. user-status-sync.ts reads it to tell a trigger that already did its one job.
   */
  lastFiredAtMs?: number;
  /**
   * The fire (or batch, named by its lowest seq) whose delivery failed for a
   * transient reason (the target host unreachable, the send timing out) and is
   * being retried. It is NOT acked, so the daemon replays it; it is never given
   * up on (trigger-apply.ts fireRetryWaitMs). `attempts` counts the tries,
   * `lastTryAtMs` dates the last one, so a replay that comes before the next try
   * is due delivers nothing. `seqs` lists every fire of that batch; absent on rows
   * written before batches, where it means `[seq]`.
   */
  fireRetry?: { epoch?: string; seq: number; attempts: number; seqs?: number[]; lastTryAtMs?: number };
  /**
   * Check jobs only: fires whose delivery failed past the fast tries, kept here whole and acked, so
   * the daemon's capped list of unacked fires (PENDING_FIRES_MAX) can never drop them. The server
   * tries them itself on fireRetry's clock (routines/trigger-events.ts sweepOwedFires), all in one
   * delivery, until one lands. A fire that arrives while some are owed joins them without a try.
   */
  owedFires?: OwedFire[];
  /**
   * Check jobs only: recorded fire seqs ABOVE `lastFireSeq`, which is the highest
   * CONTIGUOUS one. Fires are not processed in order (see isDuplicateFire), so a
   * plain high-water mark would judge a slow retry of an earlier seq a duplicate
   * and drop its items.
   */
  fireSeqsDone?: number[];
  /**
   * Check jobs only: the audit trail. `lastCheck` is one snapshot and cannot
   * answer "did this ever fire, and what did it inject" — these can. Newest
   * first, both bounded (trigger-audit.ts): checkLog is recent activity of any
   * outcome, fireLog is the fires with their delivery and injected preview.
   */
  checkLog?: TriggerAuditEntry[];
  fireLog?: TriggerAuditEntry[];
  /** Check jobs only: total fires ever, which the bounded fireLog cannot report. */
  fireCount?: number;
  /**
   * Wake jobs only: counted events that have arrived since the last run.
   *
   * RUNTIME state on purpose, so it rides the machine-local cron-state.json
   * sidecar and never the git-synced definitions file — a counter echoing back
   * from another box firing a job here is the 2026-08-04 storm in a new costume.
   *
   * A run SUBTRACTS the value it observed at dispatch rather than zeroing this
   * (applyJobResult): an event that arrived mid-run belongs to the next batch.
   */
  wakeCount?: number;
  /** Wake jobs only: when the counter was last bumped. */
  wakeLastAtMs?: number;
  /**
   * Clock routines (clock-routine-v1, docs/plan/walnut-trigger.md): the host whose
   * daemon holds this routine's clock, because its work runs there. While set, the
   * server's timer never ticks the routine and `nextRunAtMs` is that daemon's
   * report. Machine-local on purpose: the handover is this server's, and a copy
   * synced to another box must not stop that box's timer.
   */
  clockHost?: string;
  /**
   * The first slot that daemon owns. Minted anew when the clock starts over (a
   * handover, a schedule edit, a resume); the same value means the daemon keeps
   * its own place (trigger-clock-core.ts).
   */
  clockFromMs?: number;
  /**
   * The host starts this claude-code routine's runs itself while this Mac is away
   * (clock-host-start-v1): its def carried a `start` the daemon took. Absent: a run
   * that comes due while the Mac sleeps waits on the host for the Mac.
   */
  clockStarts?: boolean;
  /**
   * The last clock a host's daemon held, after it came back to this server. That
   * daemon still sends the runs it made under it (`fromMs`) until each is
   * recorded: slots before `beforeMs` were its own (absent: all of them, a one-shot
   * that ran), and the server's timer owns the rest. Kept until the next takeback,
   * or an edit or a resume starts the schedule over.
   */
  clockReturned?: { host: string; fromMs: number; beforeMs?: number };
  /** Routines without a check: their runs, newest first (run-log.ts). */
  runLog?: RoutineRunEntry[];
  /** When this routine's run history began: no slot before it is judged missed. */
  runLogSinceMs?: number;
  /** When the routine was last started over (made, resumed, its schedule edited): no slot before it is expected. */
  expectFromMs?: number;
  /** Missed slots a person or an agent set aside (Dismiss), newest first. */
  missedDismissedMs?: number[];
  /** Missed slots the owner was already told about, newest first. */
  missedToldMs?: number[];
  /**
   * The slot the next run stands for while its nextRunAtMs is a try again (timer.ts): a start that
   * broke, or a run held behind an earlier one that has not started.
   */
  retrySlotMs?: number;
  /**
   * The oldest slot still owed: runs held behind one that had not started, or a failed run that
   * is tried again. The next run stands for every slot from it (run-log.ts runSlots), and none of
   * them is called missed meanwhile.
   */
  owedFromMs?: number;
};

// ── The job itself ──

export type CronJob = {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  deleteAfterRun?: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  schedule: CronSchedule;
  sessionTarget: CronSessionTarget;
  wakeMode: CronWakeMode;
  initProcessor?: InitProcessor;
  payload: CronPayload;
  delivery?: CronDelivery;
  /**
   * Routines layer: which executor runs this job. Kept in sync with the legacy
   * sessionTarget/payload fields (both directions) so old binaries/tools keep
   * working. Canonical source of the instructions text when present.
   */
  executor?: RoutineExecutorRef;
  /**
   * Present = this routine is a TRIGGER: the daemon on `check.host` decides
   * whether it fires, so the server's timer never ticks it and its
   * `state.nextRunAtMs` is whatever that daemon last reported. A routine with no
   * check can hand its clock to a host's daemon too (`state.clockHost`).
   */
  check?: TriggerCheck;
  /**
   * Present = this routine ALSO runs on a count of events, not just its clock.
   * Mutually exclusive with `check`: a check trigger already decides its own
   * fires on its host, so a server-side counter next to it would be a second,
   * disagreeing answer to the same question.
   */
  wake?: CronWake;
  /**
   * The task told first when this routine misses a run (run-log.ts routineOwnerChain): the task
   * whose session made it, or one set later. After it, the task it delivers into and the org's
   * Main, read at the sweep; with none of them, the user's notifications.
   */
  ownerTaskId?: string;
  /**
   * The task a trigger's check acts for when it calls an op that runs only for a task (host_exec and
   * its family, host_copy, host_http, host_mcp_*: core/hosts/trigger-caller.ts). Written by the
   * server only, never from a request: the task whose session wrote the check (its create, or the
   * change that gave it its command, directory or host), or the owner a person picked. Unlike
   * ownerTaskId, which a caller may set, a session cannot point it at another task's grants.
   * '' means no task; absent means a trigger saved before the field existed (trigger-caller.ts).
   */
  checkActsFor?: string;
  /**
   * The trigger watches its task's own work (trigger_create `watches: "own"`): the results of a
   * build, test run, CI run, deploy or land of the task's own change. That is the task's work going
   * on, never a wait outside it, so such a trigger never parks the task, never counts as outside-wait
   * evidence and never makes the task a standing routine (sessions/outside-wait.ts, 2026-11-18).
   */
  ownWork?: boolean;
  state: CronJobState;
};

export type CronStoreFile = {
  version: 1 | 2;
  jobs: CronJob[];
};

/**
 * On-disk sidecar (cron-state.json, next to cron-jobs.json) holding per-job
 * runtime state. Machine-local and gitignored: job definitions sync between
 * machines via the git data repo, runtime state must NOT — a synced stale
 * nextRunAtMs echoing back from another box re-fires jobs (2026-08-04 storm).
 */
export type CronStateFile = {
  version: 1;
  states: Record<string, CronJobState>;
};

/**
 * On-disk sidecar (cron-audit.json, next to cron-state.json): each trigger's history of recent
 * checks and fires (trigger-audit.ts), which is most of a job's runtime state in bytes and none of
 * what decides a run. Machine-local like cron-state.json. Written apart from it and seldom
 * (store.ts CRON_AUDIT_WRITE_GAP_MS), so a state change does not write the history again.
 */
export type CronAuditFile = {
  version: 1;
  audit: Record<string, Pick<CronJobState, 'checkLog' | 'fireLog'>>;
};

export type CronJobCreate = Omit<CronJob, 'id' | 'createdAtMs' | 'updatedAtMs' | 'state' | 'sessionTarget' | 'payload'> & {
  state?: Partial<CronJobState>;
  /** Legacy fields — optional when `executor` is provided (derived from it). */
  sessionTarget?: CronSessionTarget;
  payload?: CronPayload;
};

export type CronJobPatch = Partial<Omit<CronJob, 'id' | 'createdAtMs' | 'state' | 'payload' | 'initProcessor' | 'check' | 'wake'>> & {
  initProcessor?: InitProcessorPatch;
  payload?: CronPayloadPatch;
  delivery?: Partial<CronDelivery>;
  state?: Partial<CronJobState>;
  executor?: RoutineExecutorRef;
  /** `null` turns a trigger back into a plain time-only routine. */
  check?: TriggerCheck | null;
  /**
   * `null` clears the counter trigger; ABSENT leaves it alone. The routine form
   * does not render `wake`, so its save must not be able to erase one.
   */
  wake?: CronWake | null;
};

// ── Events ──

export type CronEvent = {
  jobId: string;
  action: 'added' | 'updated' | 'removed' | 'started' | 'finished';
  runAtMs?: number;
  durationMs?: number;
  status?: 'ok' | 'error' | 'skipped';
  error?: string;
  summary?: string;
  nextRunAtMs?: number;
  /** The job as stored right after this change, when the change says it (a quiet trigger check):
   *  serialized on the spot by the broadcast, never held. Owner and missed slots are not in it. */
  job?: CronJob;
  /** The change wrote the routine's definition or whether it is armed (an edit, a pause, a resume,
   *  a stop after its errors, a one-shot's run that switched it off), never a plain run or check:
   *  what the status pass re-reads its routines on (user-status-sync.ts routinesChanged). */
  edit?: true;
};

// ── Dependency injection ──

export type CronServiceDeps = {
  nowMs?: () => number;
  log: SubsystemLogger;
  storePath: string;
  cronEnabled: boolean;
  broadcastCronNotification: (text: string, jobName: string, opts?: { agentWillRespond?: boolean }) => Promise<void>;
  queueCronNotificationForAgent?: (text: string, jobName: string) => void;
  /** Deliver to the main agent: the CURRENT Main task (routines/main-target.ts). `job` names the run. */
  runMainAgentWithPrompt: (prompt: string, jobName: string, job?: CronJob, ctx?: ExecutorRunContext) => Promise<void | { setAside?: true; ranAlready?: true; followed?: true }>;
  /**
   * `markSent`: called when the run's session is launched (ExecutorRunContext.markSent). `onceKey`: a trigger fire's
   * message id under the leader switch's takeover (run-start.ts RoutineRunInput.onceKey).
   */
  runIsolatedAgentJob: (params: { job: CronJob; message: string; markSent?: ExecutorRunContext['markSent']; onceKey?: string }) => Promise<{
    status: 'ok' | 'error';
    summary?: string;
    error?: string;
    ranAlready?: true;
    followed?: true;
  }>;
  /**
   * Routines layer: dispatch a due job to its registered executor. When
   * provided, this supersedes runMainAgentWithPrompt/runIsolatedAgentJob for
   * job dispatch (those remain for the announce/delivery path and as the
   * fallback when no executor registry is wired, e.g. in unit tests).
   */
  runExecutor?: RunExecutorFn;
  /**
   * Run a named action as a job's init processor.
   *
   * `'skipped'` means the action DECLINED the fire (a window it must not run in,
   * a precondition it owns): the executor is never reached, so nothing is minted
   * and the run is recorded as skipped rather than as an error — no backoff, no
   * red card, next slot computed as usual.
   *
   * `heldBy` on a skip: the action declined only because an earlier run of this routine has not
   * started yet (the task it waits in). That slot is not done, it is owed: the engine looks again
   * soon and the next run that goes ahead stands for every owed slot (run-log.ts runSlots).
   */
  runAction?: (actionId: string, params: Record<string, unknown>) => Promise<{
    status: 'ok' | 'error' | 'skipped';
    summary?: string;
    error?: string;
    data?: unknown;
    heldBy?: string;
  }>;
  onEvent?: (evt: CronEvent) => void;
  /**
   * What this server's machine recorded of itself around a trigger check's run (cron/server-machine-record.ts):
   * its sleeps, wakes and starved spans, for a check that failed with no fault of its host's (trigger-apply.ts).
   * Absent: no failure is put down to this machine (a test's own state, a host's service).
   */
  machineRecord?: (fromMs: number, toMs: number) => MachineRecord;
};

export type CronServiceDepsInternal = Omit<CronServiceDeps, 'nowMs'> & {
  nowMs: () => number;
};

// ── Internal state ──

/** Each definition's JSON in store order, its id, and whether it is a trigger (it has a check). */
export interface CronDefinitionTexts { ids: string[]; texts: string[]; triggers: boolean[] }

export type CronServiceState = {
  deps: CronServiceDepsInternal;
  store: CronStoreFile | null;
  /** When `store` last matched the file (it was read or written then, under the lock); ops.listKept. */
  keptAt?: number;
  /**
   * The files as `store` last matched them (store.ts diskStampOf), what they hold (each definition's
   * text, the state file's text, and the steps beside the definitions), and when they were last
   * read: a forced reload whose files still carry this stamp keeps `store` instead of reading and
   * parsing them again. Cleared by an op that threw (timer.ts locked). Optional, like replayGuard.
   */
  disk?: { stamp: string; readAt: number; defs?: CronDefinitionTexts; stateText?: string; steps?: CronSteps | null };
  /** Writes cron-jobs.json whole once its steps have waited long enough (store.ts). */
  stepsTimer?: ReturnType<typeof setTimeout>;
  /**
   * A routine trigger check changed only what it records (trigger-apply.ts persistRoutineCheck):
   * `store` holds it, the files not yet. Cleared by every persist; dropped with `disk` when an op threw.
   */
  routineWriteDue?: boolean;
  routineWriteTimer?: ReturnType<typeof setTimeout>;
  /**
   * cron-audit.json as this process last read or wrote it (store.ts): its text (none: no file, or
   * one that could not be read) and its stamp (another process's write changes it).
   */
  audit?: { text?: string; stamp?: string };
  /** ops.stop ran: a routine check writes at once again (nothing would wait for a later write). */
  stopped?: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  op: Promise<unknown>;
  /** Counts locked() calls as they queue: a batch of trigger checks takes no check queued after another op (trigger-check-batch.ts). */
  lockSeq?: number;
  warnedDisabled: boolean;
  /**
   * In-memory replay guard: jobId → earliest ms a subsequent run may start
   * (null = no future runs, e.g. a finished one-shot). Never persisted — it is
   * this process's own memory of what it already executed, so a cron store
   * file that gets reverted by an external writer (a second server process, a
   * git-sync echo of an older snapshot) cannot re-fire a slot that already
   * ran. 2026-08-04 incident: the daily-report job re-fired ~19× in one day
   * because the shared store kept flapping back to a due state. Cleared when
   * the user edits the job's schedule/enabled state or removes the job.
   * Optional so hand-built test states don't break; access via replayGuardOf().
   */
  replayGuard?: Map<string, number | null>;
  /**
   * The runs executing in this process: job id → the run's start. A sent mark of one of them is
   * its own run's to record, never settled as left behind (sent-run.ts), even when a pause or the
   * stuck-marker sweep cleared its running marker. Optional, like replayGuard.
   */
  runsInFlight?: Map<string, number>;
};

// ── Result types ──

export type CronStatusSummary = {
  enabled: boolean;
  storePath: string;
  jobs: number;
  nextWakeAtMs: number | null;
};

export type CronRunResult =
  | { ok: true; ran: true }
  /** It ran and did not succeed: why, so Run now never reads a failed run as done. */
  | { ok: true; ran: true; status: 'error' | 'skipped'; error?: string; summary?: string }
  | { ok: true; ran: false; reason: 'not-due' }
  | { ok: true; ran: false; reason: 'already-running' }
  | { ok: false };
