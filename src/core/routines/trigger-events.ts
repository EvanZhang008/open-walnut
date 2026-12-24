/**
 * The server half of walnut-trigger: what a daemon's trigger events mean.
 *
 * Registered once at startup (`setTriggerEventSink`) and called straight from
 * the daemon socket handler, so the ONE hard rule here is that nothing throws
 * back into that handler: a bad event must never take a WebSocket down.
 *
 * Split of responsibilities (docs/plan/walnut-trigger.md, "daemon = when and
 * whether, server = who and what"):
 *   - cron/trigger-apply.ts owns the store bookkeeping (dedup, history, errors),
 *   - this file owns the policy: the envelope, the executor, the notification,
 *     the auto-disable push, and the ack that lets the daemon forget the fire.
 *
 * The ack for a job this server does not have is conditional: `pendingFires` is
 * at-least-once, so an unacked fire for a DELETED routine would be replayed for
 * as long as the daemon lives, and the ack is what ends that; but a fire for a
 * routine this server never pushed may belong to ANOTHER server sharing the
 * daemon (a stale test server that adopted the production daemon is a recorded
 * incident here), and acking it would eat that server's fire. The tell is
 * whether this server has pushed a trigger set to that host on this connection:
 * if it has, the daemon's armed set is ours and an unknown id is an orphan.
 *
 * A TRANSIENT delivery failure is not acked either (cron/trigger-apply.ts
 * decides which failures those are): the daemon replays the fire about once a
 * minute and the next attempt goes through the same path.
 *
 * Who delivers is the daemon's call (trigger-claim-v1): this server claims each
 * fire the moment it arrives, and a fire nobody claimed in time is delivered by
 * the host itself into the target task's live session there (the Mac asleep, a
 * dead socket). Such a fire comes back with `host` set, and is only recorded.
 * A claim that gets no answer is not a verdict: the fire is neither delivered nor
 * acked, and its replay asks again.
 */

import {
  FIRE_BUDGET_WINDOW_MS, MAX_FIRES_PER_DAY_DEFAULT, fireMessageId, isHostDelivery,
} from '../../providers/trigger-check-core.js';
import { leaderPermitActive, outwardDoorRefusal, outwardDoorsOpen, registersOps } from '../leader/switch/doors.js';
import type {
  HostDelivery, TriggerCheckedEvent, TriggerClaimReply, TriggerEvent, TriggerFiredEvent,
} from '../../providers/trigger-check-core.js';
import { log } from '../../logging/index.js';
import { WALNUT_HOME } from '../../constants.js';
import type { CronJob, TriggerFireText } from '../cron/types.js';
import type { DeliverAt, DeliverResult } from '../cron/trigger-apply.js';
import { buildScheduledMessage, buildTriggerMessage } from './trigger-envelope.js';
import { fireTextOf, mapFireText } from './trigger-fire-text.js';
import { ACK_STREAK_LINE, ackRun, ackStreakDue, ackStreakNoteText, fireWasNoted, noteFireRow } from './trigger-answers.js';
import { experimentCache } from '../experimental-cache.js';
import { findTriggerDaemon } from './trigger-daemon.js';
import { promptOf } from './trigger-push.js';
import { HOST_TRIGGER_ID_RE } from './host-trigger-id.js';
import { inFlightSettled, trackInFlight } from '../../utils/in-flight.js';
import { countHostShellBroken } from '../hosts/shell-broken-count.js';

export { promptOf };

/**
 * Why a fire waits when the doors are closed and its begin is its door (the automatic takeover on): the query that
 * asked writes no line, so it has no refusal's words of its own.
 */
const NOT_PERMITTED_NOW = 'this machine may not act now (it does not hold the write permission)';

/** The daemon arbitrates delivery (claims, host delivery). */
export const TRIGGER_CLAIM_CAPABILITY = 'trigger-claim-v1';
const CLAIM_TIMEOUT_MS = 15_000;

/**
 * Tell the daemon a fire is processed. Best effort: a lost ack costs one replay.
 *
 * The param is `triggerId`, never `id`: DaemonConnection.send builds the frame as
 * {id, cmd, ...params}, so an `id` param would overwrite the numeric RPC id and
 * the reply would be dropped as unmatched (a silent timeout, no log).
 */
async function ackFire(host: string, id: string, seq: number): Promise<void> {
  try {
    const conn = await findTriggerDaemon(host);
    if (!conn) return;
    await conn.send('triggers.ack', { triggerId: id, seq, home: WALNUT_HOME }, 15_000);
  } catch (err) {
    log.cron.warn('trigger ack failed', { host, jobId: id, seq, error: err instanceof Error ? err.message : String(err) });
  }
}

/** "every hour", "every 5 minutes", "every 2.4 hours": how often a spent budget gives back one fire. */
export function describeRefill(cap: number): string {
  const minutes = Math.max(1, Math.round(FIRE_BUDGET_WINDOW_MS / Math.max(1, cap) / 60_000));
  if (minutes < 60) return minutes === 1 ? 'every minute' : `every ${minutes} minutes`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return hours === 1 ? 'every hour' : `every ${hours} hours`;
}

/**
 * What the owning task's session is told the first time in a day the fire budget holds its
 * trigger back. With the cadence known it names the number that lets every check fire.
 */
export function fireBudgetNoticeBody(cap: number, everyMs?: number, id = '<id>'): string {
  const perDay = everyMs && everyMs > 0 ? Math.ceil(FIRE_BUDGET_WINDOW_MS / everyMs) : 0;
  const suggest = perDay > cap
    ? ` (it checks ${perDay} times a day, so ${perDay} lets every check fire; 0 = no limit)`
    : ' (0 = no limit)';
  return `it used its fire budget (${cap} fire${cap === 1 ? '' : 's'} a day), so it now fires at most once ${describeRefill(cap)}. `
    + 'Nothing is dropped: each fire carries everything new since the last one, it just arrives later. '
    + `If this source is this busy, raise the trigger's maxFiresPerDay${suggest}: PATCH /routines/${id} `
    + 'with its whole check (trigger_list shows it) and the new maxFiresPerDay, through the api op.';
}

/**
 * A trigger whose last fires each ended on the agent-ack line alone with nothing changed says so on
 * its next one (trigger-answers.ts), inside the envelope's body like every word of Walnut's own (words
 * beside an envelope read as the user's). Logged whether or not the experiment lets the line ride,
 * so a noisy trigger is seen either way. `noted`: this fire's message carries the line.
 */
const ackStreakNoteFlag = experimentCache('trigger_ack_streak_note');
async function withAckStreakNote(job: CronJob, fire: TriggerFireText): Promise<{ fire: TriggerFireText; noted: boolean }> {
  const run = ackRun(job.state?.fireLog, { sinceMs: job.updatedAtMs, noted: fireWasNoted(job.id) });
  if (!ackStreakDue(run)) return { fire, noted: false };
  const on = await ackStreakNoteFlag.on();
  // With the line off, no fire is marked as having said it: logged once, where the run reaches the line.
  if (on || run.streak === ACK_STREAK_LINE) log.cron.warn('trigger fires keep ending on the ack line alone', { jobId: job.id, streak: run.streak, note: on });
  if (!on) return { fire, noted: false };
  const note = ackStreakNoteText(run.streak, job.id);
  const { addToEnvelopeBody, buildWalnutNote } = await import('../peers/walnut-message-tag.js');
  return { fire: mapFireText(fire, (text) => addToEnvelopeBody(text, note) ?? `${text}\n\n${buildWalnutNote(note)}`), noted: true };
}

/**
 * Checks this server put down to its own machine (it slept, had just woken, or starved) and runs again
 * soon (trigger-apply.ts recheckInMs): one timer per trigger, never more. The run is the one Run now
 * asks the host for (service.run); its outcome comes back as any check's. It is set from a daemon's
 * event, never inside a person's request.
 */
const strainRechecks = new Map<string, { timer: ReturnType<typeof setTimeout>; fire: () => Promise<void> }>();

/** Run `jobId`'s check again in `delayMs`, unless a run of it is already waiting. */
export function scheduleStrainRecheck(jobId: string, delayMs: number, run: (id: string) => Promise<unknown>): boolean {
  if (strainRechecks.has(jobId)) return false;
  const fire = async (): Promise<void> => {
    strainRechecks.delete(jobId);
    await run(jobId).then(() => {}, (err) => log.cron.warn('trigger recheck after a machine fault failed to start', {
      jobId, error: err instanceof Error ? err.message : String(err),
    }));
  };
  const timer = setTimeout(() => { void fire(); }, delayMs);
  timer.unref?.();
  strainRechecks.set(jobId, { timer, fire });
  return true;
}

/** Tests only: the triggers with a re-run waiting. */
export function _strainRechecksPendingForTest(): string[] {
  return [...strainRechecks.keys()];
}

/** Tests only: run every waiting re-run now, as its timer would. */
export async function _fireStrainRechecksForTest(): Promise<void> {
  const due = [...strainRechecks.values()];
  for (const r of due) clearTimeout(r.timer);
  await Promise.all(due.map((r) => r.fire()));
}

/** Tests only. */
export function _resetStrainRechecksForTest(): void {
  for (const r of strainRechecks.values()) clearTimeout(r.timer);
  strainRechecks.clear();
}

/** Up to a minute, the same for the same trigger. */
function recheckJitterMs(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 60_000;
}

/**
 * A strain re-run, if it is still owed when it comes: the trigger still armed, and no check of it has
 * reported since the failure it is for (`failedAtMs`): a newer one already said how it does now.
 */
async function recheckIfArmed(id: string, failedAtMs: number): Promise<void> {
  const service = await resolveService();
  if (!service) return;
  const job = (await service.list({ includeDisabled: true, recompute: false })).find((j) => j.id === id);
  if (!job?.enabled || !job.check || (job.state.lastCheck?.atMs ?? 0) > failedAtMs) return;
  const r = await service.run(id) as { status?: string; error?: string; ran?: boolean; reason?: string };
  if (r?.status !== 'ok') log.cron.info('trigger recheck after a machine fault did not run', { jobId: id, failedAtMs, ...r });
}

async function resolveService() {
  const { getCronService } = await import('../../web/routes/cron.js');
  return getCronService();
}

export async function handleTriggerChecked(host: string, event: TriggerCheckedEvent): Promise<void> {
  const service = await resolveService();
  if (!service) {
    log.cron.warn('trigger.checked dropped: routines engine not running', { host, jobId: event.id });
    return;
  }
  const applied = await service.applyTriggerChecked(event);
  if (!applied.found) {
    log.cron.debug('trigger.checked for an unknown routine', { host, jobId: event.id });
    return;
  }
  if (applied.ignored) return;
  log.cron.info('trigger checked', {
    host, jobId: event.id, outcome: event.outcome,
    ...(event.reason ? { reason: event.reason } : {}),
    ...(event.error ? { error: event.error } : {}),
    ...(applied.fault ? { fault: applied.fault } : {}),
    ...(applied.notCounted ? { notCounted: applied.notCounted } : {}),
    ...(applied.strain ? { strain: applied.strain } : {}),
    ...(applied.failedNearby ? { failedNearby: applied.failedNearby } : {}),
    consecutiveErrors: applied.consecutiveErrors ?? 0,
    disabled: applied.disabled,
  });
  // Every check on that host fails with it: one alarm for the host, not a notice per trigger.
  if (applied.fault === 'host_shell' && !event.replay) countHostShellBroken(applied.host ?? host);
  if (applied.recheckInMs) {
    // Spread over a minute by id: the checks a wake failed together are not all run again at one instant.
    const delay = applied.recheckInMs + recheckJitterMs(event.id);
    if (scheduleStrainRecheck(event.id, delay, (id) => recheckIfArmed(id, event.atMs))) {
      log.cron.info('trigger check runs again after a machine fault', { jobId: event.id, fault: applied.fault, inMs: delay });
    }
  }
  const heldCap = applied.budgetHeld ? applied.budgetHeld.maxFiresPerDay ?? MAX_FIRES_PER_DAY_DEFAULT : 0;
  // A stored 0 is "no limit" (sent as a cap nothing reaches), so it has no budget to report.
  // Told to the trigger's own task while its session is live; never the user (trigger-health.ts).
  if (applied.budgetHeld && heldCap > 0) {
    const everyMs = applied.budgetHeld.everyMs;
    const { buildTriggerTroubleNotice, tellTriggerTeam } = await import('./trigger-health.js');
    await tellTriggerTeam({
      taskId: applied.targetTaskId, jobId: event.id, host: applied.host ?? host, reach: 'live-owner',
      text: (a) => buildTriggerTroubleNotice({
        jobId: event.id, jobName: applied.jobName ?? event.id, title: 'Trigger holding fires back', outcome: 'fire_budget_held',
        body: fireBudgetNoticeBody(heldCap, everyMs, event.id),
      }, a),
    });
  }
  if (applied.disabled) {
    // The push is what actually stops the polling: the job is disabled in the
    // store, so the recompiled set no longer contains it.
    await pushTriggers(applied.host ?? host);
  }
  const { reportTriggerHealth } = await import('./trigger-health.js');
  await reportTriggerHealth(event, { ...applied, found: true }).catch((err) => log.cron.warn('trigger health report failed', {
    jobId: event.id, error: err instanceof Error ? err.message : String(err),
  }));
}

/**
 * Deliver one fire, or one trigger's batch of fires (same id, same epoch) as ONE
 * envelope. Every seq is acked on its own, since the daemon's ack removes one.
 * Fires the host already delivered are recorded instead, one row per message.
 */
export async function handleTriggerFired(host: string, fires: TriggerFiredEvent | readonly TriggerFiredEvent[]): Promise<void> {
  const batch = Array.isArray(fires) ? [...fires] : [fires as TriggerFiredEvent];
  const onHost = batch.filter((e) => isHostDelivery(e.host));
  const owed = batch.filter((e) => !isHostDelivery(e.host));
  for (const group of groupByMessage(onHost)) await recordHostDelivery(host, group);
  if (owed.length > 0) await deliverFires(host, owed);
}

function groupByMessage(events: TriggerFiredEvent[]): TriggerFiredEvent[][] {
  const groups = new Map<string, TriggerFiredEvent[]>();
  for (const e of events) {
    const k = e.host?.messageId ?? '';
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  return [...groups.values()];
}

/**
 * A fire the host delivered while no server claimed it: the history row says
 * so, the task leaves WAITING as an online fire would have made it, and the seqs
 * are acked. Nothing is delivered: the session already has the message.
 */
async function recordHostDelivery(host: string, group: TriggerFiredEvent[]): Promise<void> {
  const head = group[0];
  const h = head?.host;
  if (!head || !h) return;
  const seqs = group.map((e) => e.seq);
  const service = await resolveService();
  if (!service) {
    log.cron.warn('trigger.fired (delivered on host) dropped: routines engine not running', { host, jobId: head.id });
    return;
  }
  const applied = await service.applyTriggerFired(group, async (job, fresh) => {
    // A claude-code run the host started itself (clock-host-start-v1): its session's
    // first message is the instructions, as the executor sends them; its task and
    // session arrive through the offline journal, in either order with this fire.
    const text = h.started
      ? promptOf(job)
      : head.clock
        ? scheduledText(job, fresh, h.atMs)
        // The record of what the host sent, which is always whole; a server's own delivery is fireTextOf (fireDelivery).
        : buildTriggerMessage(job, fresh, promptOf(job), { deliveredAtMs: h.atMs });
    if (!h.started) {
      // Its turn's answer lands on this fire's History row (trigger-answers.ts), as a server's own delivery's does.
      if (!head.clock && h.messageId && fresh[0]) noteFireRow(h.messageId, job.id, fresh[0]);
      await endInterruptedWait(job);
      await wakeParkedTarget(job, h);
    }
    const where = host === '__local__' ? 'the local host' : host;
    return {
      status: 'ok' as const,
      // Short, and ending in the session handle: the history row clamps this clause
      // and keeps only the handle's id once it runs long.
      // A stopped session the host started again with it (trigger-host-resume-v1).
      summary: h.started
        ? `${where} started it in session ${await sessionLabel(h.sessionId)}`
        : `${where} ${h.resumed ? 'resumed' : 'sent it to'} session ${await sessionLabel(h.sessionId)}`,
      delivered: { sessionId: h.sessionId, text },
      deliveredAtMs: h.atMs,
    };
  }, { fromHost: await clockOwnerAlias(host, head) });
  log.cron.info('trigger fire recorded: delivered on host', {
    host, jobId: head.id, epoch: head.epoch, seqs, sessionId: h.sessionId, messageId: h.messageId,
    ...(h.started ? { started: true, taskId: h.taskId } : {}),
    deliveredAt: new Date(h.atMs).toISOString(), found: applied.found, duplicate: applied.duplicate,
  });
  if (!applied.found && (HOST_TRIGGER_ID_RE.test(head.id) || !(await hasPushedTriggersTo(host)))) {
    // A host's own create not drained yet is recorded on a later replay (unrecordedHostTrigger).
    log.cron.warn('trigger.fired for a routine this server has not recorded: left unacked', { host, jobId: head.id, seqs });
    return;
  }
  await ackFires(host, head.id, seqs);
  if (head.clock) await pushTriggers(host);
}

/**
 * A clock routine's run (clock-routine-v1) as its session reads it: the scheduled
 * envelope a server-timed run gets, with the slot it stands for, so a run that
 * waited says how late it is. The host builds the same text for its own delivery.
 */
function scheduledText(job: CronJob, fires: readonly TriggerFiredEvent[], deliveredAtMs: number): string {
  const slots = fires.map((f) => f.clock?.slotMs ?? f.atMs).filter((t) => Number.isFinite(t));
  return buildScheduledMessage(job.name, promptOf(job), {
    ...(slots.length ? { dueAtMs: Math.min(...slots), slotMs: Math.max(...slots) } : {}),
    deliveredAtMs,
    ...(job.schedule.kind === 'cron' && job.schedule.tz ? { tz: job.schedule.tz } : {}),
  });
}

async function sessionLabel(sessionId: string): Promise<string> {
  try {
    const [{ getSessionByClaudeId }, { sessionHandle }] = await Promise.all([
      import('../session-tracker.js'),
      import('../peers/walnut-message-tag.js'),
    ]);
    const session = await getSessionByClaudeId(sessionId);
    return sessionHandle(session?.title, sessionId);
  } catch {
    return sessionId.slice(0, 8);
  }
}

function targetTaskOf(job: CronJob): string | undefined {
  const taskId = (job.executor?.config as { target?: unknown } | undefined)?.target;
  return typeof taskId === 'string' && taskId ? taskId : undefined;
}

/** A fire is what its task waited for: a wait some other turn interrupted does
 *  not come back at that turn's end (core/task-wait-resume.ts), whatever the
 *  fire's own phase edge does or does not do. */
async function endInterruptedWait(job: CronJob): Promise<void> {
  const taskId = targetTaskOf(job);
  if (!taskId) return;
  const { dropInterruptedWait } = await import('../task-wait-resume.js');
  dropInterruptedWait(taskId, 'trigger-fired');
  // A fire a host delivered straight into the CLI is input too (sessions/task-input-clock.ts).
  const { noteTaskInput } = await import('../sessions/task-input-clock.js');
  noteTaskInput(taskId);
}

/**
 * A fire wakes a WAITING task: it is a new turn. Delivered on the host, it did
 * so while this server was away, so the move is made now, unless the task was
 * parked again after that delivery (its own turn may have done that). A wait
 * that came back at the end of a turn that only interrupted it counts from when
 * it was left, so a fire delivered during that turn still wakes it.
 */
async function wakeParkedTarget(job: CronJob, h: HostDelivery): Promise<void> {
  const taskId = targetTaskOf(job);
  if (!taskId) return;
  try {
    const [{ getTask }, { HELD_PHASES, applySessionPhase }, { heldSinceOf }] = await Promise.all([
      import('../task-manager.js'),
      import('../phase.js'),
      import('../task-wait-resume.js'),
    ]);
    const task = await getTask(taskId).catch(() => null);
    if (!task || !HELD_PHASES.has(task.phase)) return;
    const parkedAt = Date.parse(heldSinceOf(task) ?? '');
    if (Number.isFinite(parkedAt) && parkedAt >= h.atMs) return;
    await applySessionPhase(taskId, 'session:input', 'trigger-host-delivery', { sessionId: h.sessionId });
  } catch (err) {
    log.cron.warn('trigger host delivery: could not wake the parked task', {
      jobId: job.id, taskId, error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * The alias a clock fire's run is judged under (clock-fire.ts clockTenureOf): the link it came in
 * on, or the alias holding that clock when it is another alias of the same daemon (daemon-connection.ts
 * sameDaemonHosts). That daemon holds one set for all its aliases and sends each fire to every
 * link, so a clock held under `<name>-net` may arrive on the SSH link. Never a host of another daemon.
 */
async function clockOwnerAlias(host: string, head: TriggerFiredEvent): Promise<string> {
  if (!head.clock) return host;
  const service = await resolveService();
  const job = service ? (await service.list({ includeDisabled: true, recompute: false }).catch(() => [])).find((j) => j.id === head.id) : undefined;
  const mark = head.clock.fromMs;
  const owners = [
    mark === job?.state?.clockFromMs ? job?.state?.clockHost : undefined,
    mark === job?.state?.clockReturned?.fromMs ? job?.state?.clockReturned?.host : undefined,
  ].filter((h): h is string => !!h);
  if (owners.includes(host)) return host;
  if (owners.length === 0) return host;
  const { sameDaemonHosts } = await import('../../providers/daemon-connection.js');
  const same = await sameDaemonHosts(host).catch(() => [host]);
  return owners.find((h) => same.includes(h)) ?? host;
}

async function deliverFires(host: string, batch: TriggerFiredEvent[]): Promise<void> {
  const head = batch[0];
  if (!head) return;
  const seqs = batch.map((e) => e.seq);
  // The outward door again, at delivery: claimFire asked it when the fire arrived, and the
  // permission may have gone since. A refused batch is not acked: the daemon replays it.
  // With the automatic takeover on each fire's begin is its door (cron/trigger-apply.ts): asked without a passing line.
  if (leaderPermitActive()) {
    const refused = registersOps('trigger-fire')
      ? (outwardDoorsOpen() ? null : NOT_PERMITTED_NOW)
      : outwardDoorRefusal('trigger-fire', fireMessageId(head.id, head.epoch, seqs));
    if (refused) {
      log.cron.info('trigger.fired left for the daemon to replay: this server may not deliver it now', { host, jobId: head.id, seqs, why: refused });
      return;
    }
  }
  const service = await resolveService();
  if (!service) {
    // Deliberately NOT acked: the daemon keeps it in pendingFires and replays it
    // once the engine is up, which is the whole point of at-least-once.
    log.cron.warn('trigger.fired dropped: routines engine not running', { host, jobId: head.id });
    return;
  }

  const applied = await service.applyTriggerFired(batch, fireDelivery(host, head), { fromHost: await clockOwnerAlias(host, head) });
  // A clock run left for the daemon's replay is never acked (clock-fire.ts `held`).
  const held = new Set(applied.heldSeqs ?? []);

  log.cron.info('trigger fired', {
    host, jobId: head.id, epoch: head.epoch, seq: applied.seq ?? Math.min(...seqs),
    ...(batch.length > 1 ? { seqs, coalesced: batch.length } : {}),
    items: batch.reduce((n, e) => n + (e.items?.length ?? 0), 0),
    found: applied.found, duplicate: applied.duplicate, delivered: applied.delivered, retry: applied.retry,
    ...(applied.supersededSeqs?.length ? { superseded: applied.supersededSeqs } : {}),
    ...(applied.owedSeqs?.length ? { keptByServer: applied.owedSeqs } : {}),
    ...(held.size ? { held: [...held] } : {}),
    ...(applied.error ? { error: applied.error } : {}),
  });

  if (!applied.found) {
    if (!HOST_TRIGGER_ID_RE.test(head.id) && await hasPushedTriggersTo(host)) {
      await ackFires(host, head.id, seqs);
    } else {
      log.cron.warn('trigger.fired for a routine this server never pushed: left unacked', { host, jobId: head.id, seqs });
    }
    return;
  }
  if (applied.retry) {
    // Withheld ack = the daemon replays it; the attempt count lives on the job.
    // Seqs already recorded before this batch are acked anyway, or they would
    // keep riding every replay, and so are fires the server now keeps itself (owedSeqs: its
    // sweep tries them, so the daemon's capped list never drops them). A fire is never given up
    // (2026-11-23, the user: no message is ever lost, an error is retried): a replay inside its
    // wait only says so, quietly.
    if (applied.waiting) log.cron.debug('trigger fire waits for its next try', { host, jobId: head.id, seqs, nextTryAtMs: applied.nextTryAtMs });
    else log.cron.warn('trigger delivery failed transiently; it is tried again', { host, jobId: head.id, seqs, attempts: applied.attempts, error: applied.error });
    // The delivery into the trigger's own task keeps failing: its lead hears it once, never the user.
    if (applied.attempts !== undefined && applied.attempts === (await import('../cron/trigger-apply.js')).FIRE_DELIVERY_FAST_ATTEMPTS) await tellUndelivered(service, head.id, applied);
    await ackFires(host, head.id, [...(applied.duplicateSeqs ?? []), ...(applied.supersededSeqs ?? []), ...(applied.owedSeqs ?? [])]);
    return;
  }
  // A one-shot that ran is off (or gone): the next push takes it off the host's clock.
  if (head.clock) await pushTriggers(host);
  if (applied.recovered) {
    const { dismissFailingNotice } = await import('./trigger-health.js');
    await dismissFailingNotice(head.id);
  }
  await ackFires(host, head.id, seqs.filter((seq) => !held.has(seq)));
}

/**
 * The fires the server keeps itself (job.state.owedFires: their delivery failed past the fast
 * tries, so they were acked and the daemon forgot them) are tried here, all of a trigger's in one
 * delivery, when the trigger's retry clock says so, until one lands (2026-11-23, the user: no
 * message is ever lost, and an error is retried). In the trigger's lane, so it never overlaps a
 * daemon fire's delivery. Called each minute by sessions/delivery-retry.ts.
 */
export async function sweepOwedFires(nowMs = Date.now()): Promise<string[]> {
  const service = await resolveService();
  if (!service) return [];
  const { fireRetryDueAt } = await import('../cron/trigger-apply.js');
  const jobs = await service.list({ includeDisabled: true, recompute: false }).catch(() => [] as CronJob[]);
  const tried: string[] = [];
  for (const job of jobs) {
    const owed = job.state?.owedFires;
    if (!owed?.length || !job.check || lanes.has(job.id)) continue;
    const due = fireRetryDueAt(job.state);
    if (due !== undefined && nowMs < due) continue;
    // One numbering per delivery (the dedup window is per epoch): the oldest epoch's fires first.
    const epoch = owed[0].epoch;
    const events = owed.filter((e) => (e.epoch ?? '') === (epoch ?? '')).map((e) => ({ ...e, type: 'trigger.fired' as const }));
    // The outward door, as for a daemon's fire: a server that may not deliver now leaves them kept.
    if (leaderPermitActive()) {
      const refused = registersOps('trigger-fire')
        ? (outwardDoorsOpen() ? null : NOT_PERMITTED_NOW)
        : outwardDoorRefusal('trigger-fire', fireMessageId(job.id, epoch, events.map((e) => e.seq)));
      if (refused) {
        log.cron.info('kept trigger fires left for later: this server may not deliver them now', { jobId: job.id, why: refused });
        continue;
      }
    }
    const lane: FireLane = { queue: [], keys: new Set(), draining: true, verdicts: new Map() };
    lanes.set(job.id, lane);
    try {
      const applied = await service.applyTriggerFired(events, fireDelivery('', events[0]), { owed: true });
      tried.push(job.id);
      log.cron.info('kept trigger fires tried again', {
        jobId: job.id, seqs: events.map((e) => e.seq), delivered: applied.delivered, retry: applied.retry,
        ...(applied.attempts !== undefined ? { attempts: applied.attempts } : {}),
        ...(applied.nextTryAtMs !== undefined ? { nextTryAtMs: applied.nextTryAtMs } : {}),
        ...(applied.error ? { error: applied.error } : {}),
      });
      if (applied.recovered) {
        const { dismissFailingNotice } = await import('./trigger-health.js');
        await dismissFailingNotice(job.id);
      }
    } catch (err) {
      log.cron.warn('kept trigger fires could not be tried', { jobId: job.id, error: err instanceof Error ? err.message : String(err) });
    } finally {
      lane.draining = false;
      if (lane.queue.length > 0) void drainLane(job.id, lane);
      else if (lanes.get(job.id) === lane) lanes.delete(job.id);
    }
  }
  return tried;
}

/**
 * Executors that keep a trigger fire's message id once themselves (ExecutorRunContext.onceById): into a session's queue
 * by the id, or a launch under its derived session id with the id recorded after it (executors/session.ts).
 */
const QUEUE_EXECUTORS: ReadonlySet<string> = new Set(['session', 'main-agent']);

/** How one trigger's fires reach their routine: the delivery applyTriggerFired runs outside its lock. */
function fireDelivery(host: string, head: TriggerFiredEvent) {
  return async (job: CronJob, fresh: TriggerFiredEvent[], at: DeliverAt): Promise<DeliverResult> => {
    if (!job.executor) return { status: 'error' as const, error: 'routine has no executor to deliver to' };
    await endInterruptedWait(job);
    // A clock routine's run is the routine's own run: the session executor gets
    // its scheduled envelope, any other executor its instructions, as from the timer.
    const fire = head.clock ? null : await withAckStreakNote(job, fireTextOf(job, fresh, promptOf(job), { deliveredAtMs: at.startedAtMs }));
    // Whole for every executor; the session one asks what the conversation it picked already holds.
    const message = fire
      ? fire.fire.full
      : (job.executor.type === 'session' ? scheduledText(job, fresh, at.startedAtMs) : promptOf(job));
    // The host may have started this slot itself and lost only its mark (a daemon
    // death between the journal and the mark): its run is here, adopted from the
    // journal, under the slot's derived id (routine-run-ids.ts). Record it, never a second.
    if (head.clock && job.executor.type === 'claude-code') {
      const { hostStartedRunOf } = await import('./routine-run-ids.js');
      for (const e of fresh) {
        const sid = e.clock ? await hostStartedRunOf(job.id, e.clock.slotMs) : null;
        if (!sid) continue;
        log.cron.info('clock run started on its host already: recorded, not run again', { host, jobId: job.id, seq: e.seq, sessionId: sid });
        return {
          status: 'ok' as const,
          summary: `${host === '__local__' ? 'the local host' : host} started it in session ${await sessionLabel(sid)}`,
          delivered: { sessionId: sid, text: message },
        };
      }
    }
    const { runExecutor } = await import('./registry.js');
    const messageId = fireMessageId(job.id, head.epoch, fresh.map((e) => e.seq));
    // Its turn's answer lands on this fire's History row (trigger-answers.ts): the row is named by
    // the batch's first fire (trigger-apply.ts identity).
    if (fire && fresh[0]) noteFireRow(messageId, job.id, fresh[0], fire.noted);
    // The same fires get the same id on every try: delivered before a restart lost the mark, the session keeps one.
    // With the leader switch's automatic takeover on (at.onceById), every executor keeps that id once, ever, so a fire
    // delivered again (a restart, a takeover, one another machine began and left no result for: at.inDoubt) never runs
    // twice when its first run reached this data: the session and main-agent executors by the session queue's record
    // of the id, a launch also by its session's derived id (routine-run-ids.ts triggerRunSessionId), and any executor
    // by the id's record below. The record lives in the queue file, which the standby copy carries.
    // The delivery's gate rides along (cron/trigger-apply.ts): a fire its deadline calls timed out stores nothing.
    const ctx = {
      messageId,
      ...(fire ? { fire: fire.fire } : {}),
      ...(at.stillWanted ? { stillWanted: at.stillWanted } : {}),
      ...(at.markSent ? { markSent: at.markSent } : {}),
      ...(at.onceById ? { onceById: true as const } : {}),
      ...(at.inDoubt ? { inDoubt: true as const } : {}),
    };
    if (!at.onceById || QUEUE_EXECUTORS.has(job.executor.type)) return await runExecutor(job, job.executor, message, ctx);
    // An executor whose work keeps no queue row (a launch, a watcher's turn, a router wake): its run is the id's.
    const queue = await import('../session-message-queue.js');
    if (await queue.takenOnce(messageId)) {
      void at.markSent?.({ summary: 'ran already' });
      log.cron.info('trigger fire ran already: its message id was taken once', { host, jobId: job.id, executor: job.executor.type, messageId });
      return { status: 'ok' as const, ranAlready: true as const, summary: 'This fire ran already (its message id was taken once): nothing was run again' };
    }
    const result = await runExecutor(job, job.executor, message, ctx);
    // A run that did nothing by its executor's own rule (background model calls off here) is no run of the fire.
    if (result.status === 'ok' && !result.ranAlready && !result.skipped) {
      await queue.noteTakenOnce(messageId).catch((err) => log.cron.error('trigger fire: its message id could not be recorded as taken once, so a replay may run it again', {
        host, jobId: job.id, messageId, error: err instanceof Error ? err.message : String(err),
      }));
    }
    return result;
  };
}

/** A fire's delivery into its task keeps failing (Walnut keeps trying): the task's lead is told once. */
async function tellUndelivered(service: { list: (o: { includeDisabled: boolean }) => Promise<CronJob[]> }, jobId: string, applied: { jobName?: string; error?: string; nextTryAtMs?: number }): Promise<void> {
  const job = await service.list({ includeDisabled: true }).then((jobs) => jobs.find((j) => j.id === jobId)).catch(() => undefined);
  const { routineTargetTask } = await import('../cron/trigger-apply.js');
  const { buildTriggerTroubleNotice, tellTriggerTeam } = await import('./trigger-health.js');
  const next = applied.nextTryAtMs ? ` The next try is at ${new Date(applied.nextTryAtMs).toISOString().slice(11, 16)} UTC, and the tries go on, less often, until one lands.` : '';
  await tellTriggerTeam({
    taskId: job ? routineTargetTask(job) : undefined, jobId, reach: 'above',
    text: (a) => buildTriggerTroubleNotice({
      jobId, jobName: applied.jobName ?? jobId, title: 'Trigger could not deliver', outcome: 'trigger_undelivered',
      body: `Walnut could not deliver a fire into its task: ${(applied.error ?? 'delivery kept failing').replace(/[.\s]+$/, '')}.${next} `
        + 'Check that the task\'s session can take a message.',
    }, a),
  });
}

async function ackFires(host: string, id: string, seqs: readonly number[]): Promise<void> {
  await Promise.all(seqs.map((seq) => ackFire(host, id, seq)));
}

/** Whether this server has pushed a trigger set to that host on its live connection. */
async function hasPushedTriggersTo(host: string): Promise<boolean> {
  try {
    const conn = await findTriggerDaemon(host);
    return conn?.triggersPushed === true;
  } catch {
    return false;
  }
}

async function pushTriggers(host: string): Promise<void> {
  try {
    const { pushTriggersToHost } = await import('../../providers/daemon-connection.js');
    pushTriggersToHost(host);
  } catch (err) {
    log.cron.warn('trigger push failed', { host, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * The daemon fans every trigger event out to ALL of its trusted clients, and one
 * server holds more than one socket to a daemon (the main connection plus the
 * bulk socket, each of which dispatches trigger frames so that whichever one is
 * "first" after a reconnect still delivers). The same event therefore arrives
 * here two or three times within a few milliseconds.
 *
 * Fires of one trigger go through ONE lane, one delivery at a time. Deliveries
 * of different fires must not overlap: each one decides where to deliver from
 * the task's sessions, and with the store lock released during delivery, seven
 * concurrent fires all saw "no session" and started seven (2026-09-21). Whatever
 * queues up behind a delivery is taken as one batch, and a replay (the daemon
 * sending everything it held, after a reconnect) waits a moment first so the
 * whole burst becomes that batch.
 *
 * A fire's key stays in its lane from arrival until its delivery ends: the
 * store's (epoch, seq) mark is written only AFTER delivery, so copies arriving
 * meanwhile would pass the dedup. It is released afterwards, so the daemon's
 * minute-later replay of a fire whose delivery failed transiently is NOT
 * swallowed (that replay is the retry). A checked event has no ack and no retry,
 * so its copies are simply dropped for a minute.
 */
/** A queued fire with the host name its link has: the claim and the ack go back over that link. */
interface LaneEntry { host: string; event: TriggerFiredEvent }

interface FireLane {
  queue: LaneEntry[];
  keys: Set<string>;
  draining: boolean;
  /** The daemon's answer to this server's claim, asked the moment each fire arrived. */
  verdicts: Map<string, Promise<FireVerdict>>;
}

/**
 * Who delivers a fire. `server`: this server (claimed, or a daemon that does not
 * arbitrate). `host`: the daemon already did; record it. `wait`: no verdict (the
 * claim got no answer, the host is writing it right now, or another Walnut owns
 * the trigger); neither deliver nor ack, the replay asks again.
 */
export type FireVerdict =
  | { kind: 'server' }
  | { kind: 'host'; host: HostDelivery }
  | { kind: 'wait'; reason: string };

/** One claim RPC per trigger per burst: a reconnect replays up to 50 fires at once. */
const claimBatches = new Map<string, { host: string; id: string; epoch?: string; clock?: boolean; waiters: Array<{ seq: number; resolve: (v: FireVerdict) => void }> }>();

/**
 * A trigger its host created while this server was away, whose create the host's journal
 * still holds (the drain has not stored it yet): its fires are the host's to deliver and
 * are recorded once the routine exists, so this server neither claims nor acks them. A
 * claim would make the fire this server's, and its routine is not here to deliver it;
 * an ack as an unknown routine's would drop it for good (its items are in the seen set).
 */
async function unrecordedHostTrigger(id: string): Promise<boolean> {
  if (!HOST_TRIGGER_ID_RE.test(id) || recordedHostTriggers.has(id)) return false;
  const service = await resolveService();
  if (!service) return false;
  const jobs = await service.list({ includeDisabled: true, recompute: false }).catch(() => null);
  if (!jobs) return false;
  if (!jobs.some((j) => j.id === id)) return true;
  recordedHostTriggers.add(id);
  return false;
}
/** Host ids this server has found stored: their fires need no store read (a stored id stays its routine's). */
const recordedHostTriggers = new Set<string>();

async function claimFire(host: string, event: TriggerFiredEvent): Promise<FireVerdict> {
  // The outward door, before any claim: a machine without the write permission neither claims
  // nor acks, so the daemon replays the fire to whichever server holds it. With the automatic
  // takeover on the fire's begin is its door (cron/trigger-apply.ts): asked here without a passing line.
  if (leaderPermitActive()) {
    const refused = registersOps('trigger-fire')
      ? (outwardDoorsOpen() ? null : NOT_PERMITTED_NOW)
      : outwardDoorRefusal('trigger-fire', fireMessageId(event.id, event.epoch, [event.seq]));
    if (refused) return { kind: 'wait', reason: refused };
  }
  if (isHostDelivery(event.host)) return { kind: 'host', host: event.host };
  if (await unrecordedHostTrigger(event.id)) return { kind: 'wait', reason: 'created on its host while this server was away; not recorded yet' };
  return claimBatched(host, event);
}

function claimBatched(host: string, event: TriggerFiredEvent): Promise<FireVerdict> {
  const key = `${host}|${event.id}|${event.epoch ?? ''}`;
  return new Promise((resolve) => {
    let batch = claimBatches.get(key);
    if (!batch) {
      const created = {
        host, id: event.id, ...(event.epoch ? { epoch: event.epoch } : {}), ...(event.clock ? { clock: true } : {}),
        waiters: [] as Array<{ seq: number; resolve: (v: FireVerdict) => void }>,
      };
      claimBatches.set(key, created);
      batch = created;
      setTimeout(() => {
        claimBatches.delete(key);
        // Every waiter is resolved, whatever happens: a lane awaits these verdicts.
        void claimSeqs(created.host, created.id, created.epoch, created.waiters.map((w) => w.seq), { clock: created.clock === true })
          .catch(() => new Map<number, FireVerdict>())
          .then((verdicts) => {
            for (const w of created.waiters) w.resolve(verdicts.get(w.seq) ?? { kind: 'wait', reason: 'no verdict for this seq' });
          });
      }, 0);
    }
    batch.waiters.push({ seq: event.seq, resolve });
  });
}

/**
 * Ask the daemon for these fires. Never throws; no answer is `wait`, never `server`.
 * `clock`: the fires are a clock routine's runs. One the daemon no longer holds
 * was given back with its clock (the server runs that slot from its own timer)
 * or acked already, so it is never delivered here.
 */
export async function claimSeqs(
  host: string,
  id: string,
  epoch: string | undefined,
  seqs: readonly number[],
  opts: { clock?: boolean } = {},
): Promise<Map<number, FireVerdict>> {
  const out = new Map<number, FireVerdict>();
  const all = (v: FireVerdict) => { for (const seq of seqs) out.set(seq, v); return out; };
  let conn: Awaited<ReturnType<typeof findTriggerDaemon>> = null;
  try { conn = await findTriggerDaemon(host); } catch { conn = null; }
  // With no connection there is nobody to ask, and nobody to ack to either.
  if (!conn) return all({ kind: 'wait', reason: 'the host is not connected' });
  // A daemon that says it does not arbitrate never delivers on its own. One whose
  // hello never answered is ASKED: assuming "old" there would let both deliver.
  if (conn.capabilitiesKnown !== false && !conn.hasCapability(TRIGGER_CLAIM_CAPABILITY)) return all({ kind: 'server' });
  let reply: Record<string, unknown>;
  try {
    reply = await conn.send('triggers.claim', { triggerId: id, ...(epoch ? { epoch } : {}), seqs: [...seqs], home: WALNUT_HOME }, CLAIM_TIMEOUT_MS);
  } catch (err) {
    return all({ kind: 'wait', reason: `claim got no answer: ${err instanceof Error ? err.message : String(err)}` });
  }
  if (reply.ok === false) {
    const error = String(reply.error ?? 'unknown error');
    // Only a daemon too old to know the command is sure to deliver nothing itself.
    if (error.startsWith('unknown command')) return all({ kind: 'server' });
    return all({ kind: 'wait', reason: `claim refused: ${error}` });
  }
  const r = reply as unknown as Partial<TriggerClaimReply>;
  if (r.foreign) return all({ kind: 'wait', reason: 'the trigger belongs to another Walnut' });
  for (const seq of r.claimed ?? []) out.set(seq, { kind: 'server' });
  for (const seq of r.unknown ?? []) {
    out.set(seq, opts.clock ? { kind: 'wait', reason: 'the host no longer holds this clock run' } : { kind: 'server' });
  }
  for (const seq of r.busy ?? []) out.set(seq, { kind: 'wait', reason: 'the host is delivering it right now' });
  for (const entry of r.host ?? []) {
    if (entry && isHostDelivery(entry.host)) out.set(entry.seq, { kind: 'host', host: entry.host });
  }
  return out;
}

const lanes = new Map<string, FireLane>();
/** Long enough for a replay burst over two sockets; a delivery takes seconds anyway. */
export const REPLAY_SETTLE_MS = 250;
const recentChecked = new Map<string, number>();
const RECENT_CHECKED_TTL_MS = 60_000;
const RECENT_CHECKED_MAX = 5_000;

/**
 * A fire is the daemon's (trigger, epoch, seq), whatever host name its link has: one machine set up
 * under two names (2026-11-16: `newdev` and `clouddev`) sends every fire on both links, and keyed
 * by name the two copies went down two lanes at once and 24 fires reached their session twice. The
 * epoch is minted with the daemon's state file, so it already tells one daemon's numbering from
 * another's. A fire with no epoch (a daemon from before epochs) keeps its host in the key.
 */
function fireKey(host: string, e: TriggerFiredEvent): string {
  return e.epoch ? `${e.id}|${e.epoch}|${e.seq}` : `${host}|${e.id}||${e.seq}`;
}

/** One lane per trigger, across every link: deliveries of one trigger never overlap (above). */
function enqueueFire(host: string, event: TriggerFiredEvent): void {
  const laneKey = event.id;
  let lane = lanes.get(laneKey);
  if (!lane) {
    lane = { queue: [], keys: new Set(), draining: false, verdicts: new Map() };
    lanes.set(laneKey, lane);
  }
  const key = fireKey(host, event);
  if (lane.keys.has(key)) {
    log.cron.debug('trigger.fired duplicate while queued or in flight (fan-out copy)', { host, jobId: event.id, seq: event.seq });
    return;
  }
  lane.keys.add(key);
  lane.queue.push({ host, event });
  // Claimed at ARRIVAL, not when the lane reaches it: a fire queued behind a slow
  // delivery would otherwise look unclaimed to the host and be delivered twice.
  lane.verdicts.set(key, claimFire(host, event));
  if (!lane.draining) void drainLane(laneKey, lane);
}

/**
 * Whether a fire of this trigger is still queued or being delivered. A copy that duplicates one in
 * the lane is dropped as it arrives, so once this is false every copy handed in so far is settled.
 */
export function fireLaneBusy(triggerId: string): boolean {
  return lanes.has(triggerId);
}

async function drainLane(laneKey: string, lane: FireLane): Promise<void> {
  lane.draining = true;
  try {
    if (lane.queue.some(({ event }) => (event as { replay?: unknown }).replay === true)) {
      await new Promise((resolve) => setTimeout(resolve, REPLAY_SETTLE_MS));
    }
    while (lane.queue.length > 0) {
      const taken = lane.queue.splice(0);
      const judged = await Promise.all(taken.map(async ({ host, event }) => ({
        host, event,
        verdict: await (lane.verdicts.get(fireKey(host, event)) ?? Promise.resolve<FireVerdict>({ kind: 'server' })),
      })));
      const ready: LaneEntry[] = [];
      for (const { host, event, verdict } of judged) {
        if (verdict.kind === 'wait') {
          log.cron.info('trigger fire left to the daemon: no claim verdict', { host, jobId: event.id, seq: event.seq, reason: verdict.reason });
          lane.keys.delete(fireKey(host, event));
          lane.verdicts.delete(fireKey(host, event));
        } else {
          ready.push({ host, event: verdict.kind === 'host' ? { ...event, host: verdict.host } : event });
        }
      }
      for (const { host, group } of groupByLinkAndEpoch(ready)) {
        try {
          await handleTriggerFired(host, group);
        } catch (err) {
          log.cron.error('trigger fire handling failed', {
            host, jobId: group[0].id, seqs: group.map((e) => e.seq),
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          for (const e of group) {
            lane.keys.delete(fireKey(host, e));
            lane.verdicts.delete(fireKey(host, e));
          }
        }
      }
    }
  } finally {
    lane.draining = false;
    if (lane.queue.length === 0 && lanes.get(laneKey) === lane) lanes.delete(laneKey);
  }
}

/**
 * The store's dedup window is per epoch, so a batch never mixes two numberings; and each batch
 * goes back over the link it came in on (its claim and acks). A lane holds fires of one trigger
 * from more than one link only when that trigger moved machines with fires still unacked.
 */
function groupByLinkAndEpoch(entries: LaneEntry[]): Array<{ host: string; group: TriggerFiredEvent[] }> {
  const groups = new Map<string, { host: string; group: TriggerFiredEvent[] }>();
  for (const { host, event } of entries) {
    const k = `${host}|${event.epoch ?? ''}`;
    const entry = groups.get(k);
    if (entry) entry.group.push(event);
    else groups.set(k, { host, group: [event] });
  }
  return [...groups.values()];
}

function checkedSeenBefore(e: TriggerCheckedEvent): boolean {
  const now = Date.now();
  // The daemon's check, not the name its link has (fireKey): one check is one row under any name.
  const key = `${e.id}|${e.atMs}|${e.outcome}`;
  const at = recentChecked.get(key);
  if (at !== undefined && now - at < RECENT_CHECKED_TTL_MS) return true;
  if (recentChecked.size >= RECENT_CHECKED_MAX) {
    for (const [k, t] of recentChecked) if (now - t >= RECENT_CHECKED_TTL_MS) recentChecked.delete(k);
    if (recentChecked.size >= RECENT_CHECKED_MAX) recentChecked.clear();
  }
  recentChecked.set(key, now);
  return false;
}

/** What the sink is still handling (a fire only up to its lane: fireLaneBusy follows it there). */
const inFlight = new Set<Promise<void>>();

/**
 * The registered sink. Synchronous by signature (the socket handler must not
 * await) and swallowing by contract.
 */
export function handleTriggerEvent(host: string, event: TriggerEvent): void {
  const handling = (async () => {
    if (event.type === 'trigger.checked') {
      // A replay may carry a newly armed schedule for the same completed check.
      if (!event.replay && checkedSeenBefore(event)) return;
      await handleTriggerChecked(host, event);
    } else if (event.type === 'trigger.fired') {
      enqueueFire(host, event);
    }
  })().catch((err) => {
    log.cron.error('trigger event handling failed', {
      host, type: (event as { type?: string }).type, jobId: (event as { id?: string }).id,
      error: err instanceof Error ? err.message : String(err),
    });
  });
  trackInFlight(inFlight, handling);
}

/**
 * Resolves once every event handed to the sink so far is handled. The socket handler never waits
 * on it; a test does, instead of sleeping a while and hoping the store has caught up.
 */
export async function triggerEventsHandled(): Promise<void> {
  await inFlightSettled(inFlight);
}
