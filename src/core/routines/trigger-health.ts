/**
 * Telling the team a trigger's check is in trouble. A small fault (one over-long item
 * id) can fail every check until the trigger is switched off, and a bell notice alone
 * can stay unopened, so the trouble is sent to a session that can fix it.
 *
 * A trigger is a task's own work, so its trouble goes to that task, never to the
 * user: a letter about a failed check script gives the user nothing to act on, while
 * the task that owns the trigger, or that task's lead, can repair it. This holds for
 * a completed task's trigger too. Who hears what,
 * decided under the store lock in cron/trigger-apply.ts (`checkHealth`) and sent
 * from here:
 *   - the FIRST failure of a run tells the owning task's session, with the error,
 *     the trigger id and the run time, so the agent that wrote the script fixes it
 *     (at most once per 6h: a source that fails now and then must not wake it every
 *     time);
 *   - failures that go on (3 checks, or 30 minutes) tell the owner again, once per
 *     run of failures, or its lead when the owner cannot be told;
 *   - a trigger switched off tells the owner, or its lead, and a WAITING task it
 *     would have woken goes back to Needs Action;
 *   - a quiet check whose output the daemon had to repair (an over-long id, a
 *     dropped item) tells a live owner session once a day; a fire's envelope already
 *     carries its own repairs.
 * A failed check the machine caused (a full disk, no server, a host's link down: trigger-check-core.ts
 * machineFaultOf) never counts toward the stop and tells nobody for its first 6 hours (trigger-apply.ts
 * MACHINE_FAULT_QUIET_MAX_MS): the machine's own alarm owns it. Past that the owner, or its lead,
 * hears it once for the run, so a trigger never stays broken in silence. A failure the machines' own
 * record puts down to a sleep, a fresh wake or a starved machine (trigger-check-core.ts checkStrainOf) is
 * such a fault too, and runs again in a few minutes. So is one on a host that can run no command at all
 * (host_shell), which Walnut Health's `host.shell_broken` alarm hears of, once for the host. Every failure notice says what the machines
 * recorded when it failed (machineFacts: the wake, the starving, the load, the other checks that failed
 * with it), so its reader sees the machine before changing a script.
 * A check that ran and could not read its source (an expired sign-in: trigger-unreadable-core.ts)
 * never counts either; past 30 minutes (trigger-apply.ts UNREADABLE_TELL_AFTER_MS) the owner, or
 * its lead, hears once for the run that its watch is blind, so its silence is not read as no change.
 * A trigger whose host is out of reach reports nothing at all; host-away.ts tells that, with
 * `awayHost` so no session on the away host is picked (2026-12-17).
 * "Its lead" is the first open task above the owner that has a session, in the order
 * a status move goes up (status-push.ts `statusFollowersOf`: its parent chain, its
 * project's VP, Main last). Nobody to tell is only logged: the trigger shows its
 * state in Routines. Nothing here writes a letter or a bell (ratchet:
 * tests/core/routines/trigger-user-notice-ratchet.test.ts).
 * Nothing here throws: it runs inside the daemon socket handler.
 */

import { log } from '../../logging/index.js';
import { plainHostLabel as hostLabel } from '../notifications/health-items.js';
import { MAX_CONSECUTIVE_CHECK_ERRORS } from '../../providers/trigger-check-core.js';
import type { MachineFaultKind, TriggerCheckedEvent } from '../../providers/trigger-check-core.js';
import { FAILED_NEARBY_MS, type TriggerCheckedApplied } from '../cron/trigger-apply.js';
import { createEnvelopeKit } from '../peers/envelope-kit.js';
import type { Task } from '../types.js';
import { isLiveSessionStatus, pickDeliverySession } from './session-target.js';
import { noteWatchTold } from '../watch-guard/told.js';
import { TIME_LIMIT_MAX_S, limitAdvice, timeLimitSeconds } from '../cron/trigger-time-limit.js';

const kit = createEnvelopeKit();
/** envelope-kit.ts NOTE_NOTIFICATION: the note every Walnut status notice carries. */
const NOTE_NOTIFICATION = 'automated Walnut status notice';
const NOTICE_SOURCE = 'walnut-notify';
const ERROR_TEXT_MAX = 1_500;
const RUN_TEXT_MAX = 300;

type Applied = TriggerCheckedApplied & { found: true };

/**
 * Who a notice reaches:
 *   - `owner`: the owning task's session, while the task is open (a stopped one is resumed);
 *   - `live-owner`: only a live session of the open owner, never woken;
 *   - `team`: the owner, else its lead;
 *   - `above`: its lead only (what failed is the delivery into the owner itself).
 */
export type TriggerNoticeReach = 'owner' | 'live-owner' | 'team' | 'above';

/** Who reads a notice: the owner, or a task above it reading about its owner. */
export type TriggerNoticeAudience =
  | { kind: 'owner' }
  | { kind: 'lead'; owner: Pick<Task, 'id' | 'title' | 'phase' | 'status'> };

export interface TriggerTold {
  to: 'owner' | 'lead' | null;
  taskId?: string;
  sessionId?: string;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}


function at(ms: number): string {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : 'an unknown time';
}

/** The stored error first: it says a deadline kill as one, with the limit (trigger-time-limit.ts). */
function errorOf(event: TriggerCheckedEvent, applied: Applied): string {
  return clip((applied.error ?? event.error ?? '').trim() || 'unknown error', ERROR_TEXT_MAX);
}

/** How long the failed run took, or that the limit cut it off. */
function ranFor(event: TriggerCheckedEvent, applied: Applied): string {
  if (applied.killedAtLimit) return `: the host killed it at its ${applied.timeLimitSeconds ?? '?'} s time limit`;
  return Number.isFinite(event.durationMs) ? ` after ${event.durationMs} ms` : '';
}

function testLine(applied: Applied, id: string): string {
  const args = JSON.stringify({ run: applied.checkRun ?? '', id });
  return `  walnut tools call trigger_test '${args.replace(/'/g, "'\\''")}'`;
}

/**
 * How to change the trigger in place (trigger_update keeps its id and seen items). A run
 * killed at its limit gets the call with a larger limit filled in.
 */
function updateLine(applied: Applied, id: string): string {
  if (applied.killedAtLimit) {
    const limitS = applied.timeLimitSeconds ?? timeLimitSeconds(null);
    if (limitS >= TIME_LIMIT_MAX_S) {
      return `Its limit is already the most a check may have (${TIME_LIMIT_MAX_S} s): make the script finish sooner `
        + '(fewer calls per run, shorter timeouts), then change its command in place if it moved:\n'
        + `  walnut tools call trigger_update '{"id":"${id}","run":"<the new command>"}'`;
    }
    const next = Math.min(TIME_LIMIT_MAX_S, Math.max(60, limitS * 2));
    return `To give it more time, change its limit in place (same id, nothing it saw is lost):\n`
      + `  walnut tools call trigger_update '${JSON.stringify({ id, timeoutSeconds: next })}'`;
  }
  return `If its command, interval or time limit is what is wrong, change it in place (same id, nothing it saw is lost):\n`
    + `  walnut tools call trigger_update '{"id":"${id}", <the fields to change>}'`;
}

function minutes(ms: number): string {
  const m = Math.round(ms / 60_000);
  return m < 1 ? `${Math.max(1, Math.round(ms / 1000))} s` : m < 120 ? `${m} min` : `${Math.round(m / 60)} h`;
}

/**
 * What the machines recorded when the check failed (trigger-apply.ts strain, failedNearby): the wake,
 * the starving, the host's load, how many other checks on the host failed with it. Facts only, each
 * read from the machine's own record; empty when there are none.
 */
function machineFacts(applied: Applied): string[] {
  // The reader may run on another host, where "this machine" would point at the wrong box.
  const host = !applied.host || applied.host === '__local__' ? 'the Walnut server\'s own machine' : hostLabel(applied.host);
  const out: string[] = [];
  const w = applied.strain?.woke;
  if (w) {
    const who = w.on === 'host' ? host : 'the Walnut server\'s own machine';
    out.push(`${upper(who)} woke at ${at(w.atMs)}${w.sleptMs > 0 ? ` after sleeping ${minutes(w.sleptMs)}` : ''}.`);
  }
  const st = applied.strain?.starved;
  if (st) {
    out.push(st.on === 'host'
      ? `${upper(host)} could not give its Walnut server time (its event loop starved) from ${at(st.start)} to ${at(st.end)}.`
      : `The Walnut server's own machine could not give its programs time (its event loop starved) from ${at(st.start)} to ${at(st.end)}.`);
  }
  const l = applied.strain?.load;
  if (l) out.push(`${upper(host)} had a 1-minute load of ${l.one} on ${l.cpus} CPUs when the run ended`
    + `${typeof l.fifteen === 'number' ? ` (${l.fifteen} over the last 15 minutes)` : ''}.`);
  const n = applied.failedNearby ?? 0;
  if (n > 0) out.push(`At least ${n} other trigger check${n === 1 ? '' : 's'} on ${host} failed within ${Math.round(FAILED_NEARBY_MS / 60_000)} minutes of this one.`);
  return out;
}

const isOpen = (t: Pick<Task, 'phase' | 'status'>): boolean => t.phase !== 'COMPLETE' && t.status !== 'done';

/** `the trigger "X" (id) of your team's task "T" (tid), which is complete` */
function ofOwner(name: string, id: string, audience: TriggerNoticeAudience & { kind: 'lead' }): string {
  const why = isOpen(audience.owner) ? 'has no session that could be told' : 'is complete';
  return `the trigger "${name}" (${id}) of your team's task "${clip(audience.owner.title, 120)}" (${audience.owner.id}), which ${why}`;
}

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The text a session reads when a trigger's check failed, keeps failing, or was stopped. */
export function buildCheckFailureNotice(
  event: TriggerCheckedEvent,
  applied: Applied,
  stage: 'failed' | 'failing' | 'disabled',
  audience: TriggerNoticeAudience = { kind: 'owner' },
): string {
  const name = applied.jobName ?? event.id;
  const errors = applied.consecutiveErrors ?? 1;
  const since = applied.errorSinceMs ?? event.atMs;
  const owner = audience.kind === 'owner';
  const mine = `your trigger "${name}" (${event.id})`;
  const theirs = audience.kind === 'lead' ? ofOwner(name, event.id, audience) : '';
  const lead = stage === 'disabled'
    ? `Walnut stopped ${owner ? mine : theirs}: its check on ${hostLabel(applied.host)} failed `
      + `${errors} times in a row, from ${at(since)} to ${at(event.atMs)}. It no longer runs.`
    : stage === 'failing'
      ? `${upper(owner ? mine : `${theirs},`)} keeps failing: ${errors} checks in a row failed on ${hostLabel(applied.host)} `
        + `since ${at(since)}. At ${MAX_CONSECUTIVE_CHECK_ERRORS} failures in a row Walnut stops it.`
      : `${owner ? upper(mine) : `${upper(theirs)}: its`} check failed on ${hostLabel(applied.host)} at ${at(event.atMs)}`
        + `${ranFor(event, applied)}. `
        + `After ${MAX_CONSECUTIVE_CHECK_ERRORS} failures in a row Walnut stops the trigger.`;
  const resume = `  walnut tools call trigger_resume '{"id":"${event.id}"}'`;
  const next = stage === 'disabled'
    ? owner
      ? ['Next: fix the check, try it, then start the trigger again:', testLine(applied, event.id), updateLine(applied, event.id), resume]
      : ['Next: if the work still needs this watch, fix the check, try it and start it again:', testLine(applied, event.id),
        updateLine(applied, event.id), resume,
        `If it does not, delete it:\n  walnut tools call trigger_delete '{"id":"${event.id}"}'`]
    : owner
      ? ['Next: fix the check script and try it; the next scheduled check runs the fixed script:', testLine(applied, event.id),
        ...(applied.killedAtLimit ? [updateLine(applied, event.id)] : [])]
      : ['Next: fix the check script and try it, or pause the trigger if the work no longer needs it:', testLine(applied, event.id),
        `  walnut tools call trigger_pause '{"id":"${event.id}"}'`, ...(applied.killedAtLimit ? [updateLine(applied, event.id)] : [])];
  const facts = machineFacts(applied);
  const titles = { failed: 'Trigger check failed', failing: 'Trigger keeps failing', disabled: 'Trigger stopped' } as const;
  const outcomes = { failed: 'check_failed', failing: 'check_failing', disabled: 'trigger_disabled' } as const;
  return kit.buildWalnutMessage({
    kind: 'notification',
    attrs: { from: `Trigger: ${name}`, title: titles[stage], outcome: outcomes[stage], note: NOTE_NOTIFICATION },
    body: [
      lead,
      `Error:\n${errorOf(event, applied)}`,
      ...(applied.checkRun ? [`The check runs: ${clip(applied.checkRun, RUN_TEXT_MAX)}`] : []),
      ...(facts.length > 0 ? [`What the machines recorded when it failed:\n${facts.join('\n')}`
        + ((applied.failedNearby ?? 0) > 0 || applied.strain?.woke || applied.strain?.starved
          ? '\nChecks failing together, or right after a wake, can share a cause outside this script (the machine, or a source they all read): try the check now (trigger_test) before you change it.' : '')] : []),
      ...(applied.killedAtLimit ? [limitAdvice(applied.timeLimitSeconds ?? timeLimitSeconds(null))] : []),
      next.join('\n'),
    ].join('\n\n'),
  });
}

/**
 * What the owner (or its lead) reads once a trigger's checks have not been able to read their source
 * for a while (trigger-unreadable-core.ts): its watch is blind, so its silence says nothing.
 */
export function buildUnreadableNotice(event: TriggerCheckedEvent, applied: Applied, audience: TriggerNoticeAudience = { kind: 'owner' }): string {
  const name = applied.jobName ?? event.id;
  const since = applied.tellUnreadable?.sinceMs ?? event.atMs;
  const minutes = Math.max(1, Math.round((event.atMs - since) / 60_000));
  const span = minutes < 120 ? `${minutes} minutes` : `about ${Math.round(minutes / 60)} hours`;
  const subject = audience.kind === 'owner' ? `Your trigger "${name}" (${event.id})` : upper(ofOwner(name, event.id, audience));
  return kit.buildWalnutMessage({
    kind: 'notification',
    attrs: { from: `Trigger: ${name}`, title: 'Trigger cannot read', outcome: 'check_unreadable', note: NOTE_NOTIFICATION },
    body: [
      `${subject}: its checks on ${hostLabel(applied.host)} have not been able to read what they watch for ${span}, `
        + `since ${at(since)}. Until a check reads again, its silence does not mean nothing changed. Walnut keeps it running and `
        + 'counts none of these as failures; the first check that reads again goes on from its cursor.',
      `Last reason:\n${errorOf(event, applied)}`,
      'Next: if your status or a report says this watch shows no change, correct it: say what it waits on (the sign-in or '
        + 'the source named above). Other watches on this host may be blind for the same reason: before you ask the user to '
        + 'renew a sign-in, check open_items for an ask about it already open, and never ask twice. If the reason is the '
        + 'script\'s own (a wrong address, a removed source), fix the script and try it:\n'
        + `${testLine(applied, event.id)}\nYou hear this once for this run.`,
    ].join('\n\n'),
  });
}

/** Each machine fault in words a reader of a notice understands (typed: a new kind is said here). */
export const MACHINE_FAULT_WORDS: Readonly<Record<MachineFaultKind, string>> = {
  disk_full: 'the Walnut server\'s data disk is full',
  server_away: 'no Walnut server took its calls',
  host_offline: 'the host its calls need is offline',
  host_woke: 'the machine was asleep or had just woken',
  host_starved: 'the machine could not give its programs time',
  host_shell: 'the machine could not run even a trivial command',
  host_slow: 'checks of several triggers there ran out of time together',
  host_guard: 'a guard installed on that machine gave no answer about them, so they did not run',
};

/** What the owner (or its lead) reads once the machine has failed a trigger's checks for hours. */
export function buildMachineFaultNotice(event: TriggerCheckedEvent, applied: Applied, audience: TriggerNoticeAudience = { kind: 'owner' }): string {
  const name = applied.jobName ?? event.id;
  const since = applied.tellMachineFault?.sinceMs ?? event.atMs;
  const hours = Math.max(1, Math.round((event.atMs - since) / 3_600_000));
  const subject = audience.kind === 'owner' ? `Your trigger "${name}" (${event.id})` : upper(ofOwner(name, event.id, audience));
  const facts = machineFacts(applied);
  return kit.buildWalnutMessage({
    kind: 'notification',
    attrs: { from: `Trigger: ${name}`, title: 'Trigger blocked by the machine', outcome: 'check_machine_fault', note: NOTE_NOTIFICATION },
    body: [
      `${subject}: its checks on ${hostLabel(applied.host)} have failed for about ${hours} hours, since ${at(since)}, `
        + `because of the machine (${applied.fault ? MACHINE_FAULT_WORDS[applied.fault] : 'a machine fault'}), not its script. Walnut keeps it running and counts none `
        + 'of these failures; what it has not reported yet is kept, so the first check after the machine is back reports it.',
      ...(facts.length > 0 ? [`The latest failure, by the machines' own record:\n${facts.join('\n')}`] : []),
      `Error:\n${errorOf(event, applied)}`,
      // Several checks slow together is an inference (host_slow), not the machine's own answer: worth one try.
      (applied.fault === 'host_slow' ? `Next: run it once by hand; when it is slow with the machine calm, fix the script or its limit:\n${testLine(applied, event.id)}\n` : 'Next: nothing to fix in the check. ')
        + 'If the work cannot wait for the machine, say so in your status report '
        + '(waiting on the machine); you hear this once for this outage.',
    ].join('\n\n'),
  });
}

/** The text a live session reads when the daemon had to repair its check's output. */
export function buildRepairNotice(event: TriggerCheckedEvent, applied: Applied, warnings: readonly string[]): string {
  const name = applied.jobName ?? event.id;
  return kit.buildWalnutMessage({
    kind: 'notification',
    attrs: { from: `Trigger: ${name}`, title: 'Trigger output repaired', outcome: 'check_repaired', note: NOTE_NOTIFICATION },
    body: [
      `Your trigger "${name}" (${event.id}) check at ${at(event.atMs)} broke the output contract, and Walnut `
        + 'repaired it, so the run still counted. Fix the script so it stops needing repairs (you hear this at most once a day):',
      warnings.map((w) => `- ${w}`).join('\n'),
      `Try it:\n${testLine(applied, event.id)}`,
    ].join('\n\n'),
  });
}

/**
 * Any other trouble of a task's trigger or routine (it could not deliver a fire, its
 * target is complete, a host refused to start its session, its fire budget holds it
 * back), worded for whoever reads it.
 */
export function buildTriggerTroubleNotice(input: {
  jobId: string; jobName: string; title: string; body: string; next?: string; outcome: string;
}, audience: TriggerNoticeAudience): string {
  const subject = audience.kind === 'owner'
    ? `Your trigger "${input.jobName}" (${input.jobId})`
    : upper(ofOwner(input.jobName, input.jobId, audience));
  return kit.buildWalnutMessage({
    kind: 'notification',
    attrs: { from: `Trigger: ${input.jobName}`, title: input.title, outcome: input.outcome, note: NOTE_NOTIFICATION },
    body: [`${subject}: ${input.body.trim()}`, ...(input.next ? [input.next] : [])].join('\n\n'),
  });
}

/** A routine's trouble with no trigger fields at hand (the session executor's): its title and the problem. */
export function buildRoutineTroubleNotice(input: { title: string; body: string }, audience: TriggerNoticeAudience): string {
  const about = audience.kind === 'owner'
    ? ''
    : ` (your team's task "${clip(audience.owner.title, 120)}" (${audience.owner.id}), which ${isOpen(audience.owner) ? 'has no session that could be told' : 'is complete'})`;
  return kit.buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut routines', title: clip(input.title, 120), outcome: 'routine_trouble', note: NOTE_NOTIFICATION },
    body: `${input.title}${about}${input.body.trim() ? `: ${input.body.trim()}` : '.'}`,
  });
}

/**
 * Deliver into one task's best session. `liveOnly` never resumes a stopped one. A failed
 * delivery answers null, so the next task up is tried.
 */
export async function deliverToTask(taskId: string, host: string | undefined, text: string, liveOnly: boolean, jobId: string, awayHost?: string): Promise<string | null> {
  try {
    const { getSessionsForTask } = await import('../session-tracker.js');
    const { cliHostOf } = await import('../sessions/session-row-owner.js');
    // A session on the host the notice is about cannot read it while that host is away.
    const sessions = (await getSessionsForTask(taskId).catch(() => [])).filter((s) => !awayHost || cliHostOf(s) !== awayHost);
    const target = pickDeliverySession(sessions, host ? { reachableHost: host } : {});
    if (!target || (liveOnly && !isLiveSessionStatus(target.process_status))) return null;
    const { deliverToSession } = await import('../sessions/session-send-core.js');
    // The same notice of the same trigger while one waits unsent (its host asleep, or told again
    // after a restart forgot the in-memory mark): onto that row, never a copy beside it (2026-12-14).
    const { wakeKey, wakeRowId } = await import('../sessions/event-rows.js');
    const messageId = await wakeRowId(target.claudeSessionId, wakeKey('trigger-notice', jobId, text));
    await deliverToSession(target, { busText: text, enqueueText: text, source: NOTICE_SOURCE, taskId, messageId });
    return target.claudeSessionId;
  } catch (err) {
    log.cron.warn('trigger notice to session failed', { taskId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/**
 * Tell the task that owns a trigger, or its lead, about the trigger's trouble. Never
 * the user. Returns who got it; nobody (a gone task, no session anywhere) is logged.
 */
export async function tellTriggerTeam(input: {
  taskId: string | undefined;
  jobId: string;
  /** The host that reported (a session there is reachable now). */
  host?: string;
  /** The host that is out of reach (host-away.ts): no session there is told, the next task up is. */
  awayHost?: string;
  reach: TriggerNoticeReach;
  text: (audience: TriggerNoticeAudience) => string;
}): Promise<TriggerTold> {
  const nobody = (why: string): TriggerTold => {
    log.cron.info('trigger notice: nobody to tell', { jobId: input.jobId, taskId: input.taskId, reach: input.reach, why });
    return { to: null };
  };
  if (!input.taskId) return nobody('no task');
  try {
    const { getTask, listTasks } = await import('../task-manager.js');
    const owner = await getTask(input.taskId).catch(() => null);
    if (!owner) return nobody('task gone');
    if (input.reach !== 'above' && isOpen(owner)) {
      const sid = await deliverToTask(owner.id, input.host, input.text({ kind: 'owner' }), input.reach === 'live-owner', input.jobId, input.awayHost);
      if (sid) return { to: 'owner', taskId: owner.id, sessionId: sid };
    }
    if (input.reach === 'owner' || input.reach === 'live-owner') return nobody('owner cannot be told');
    const { followContext, statusFollowersOf } = await import('../sessions/status-push.js');
    const { byId, vpOf, main } = await followContext(await listTasks());
    const text = input.text({ kind: 'lead', owner });
    // A lead with a live session hears it; a stopped one is never woken for it (a stopped parent
    // is not woken for a state notice), the next lead up is tried. Main is not a task's lead.
    for (const lead of statusFollowersOf(owner, byId, vpOf, main)) {
      if (!isOpen(lead) || lead.org_role === 'main') continue;
      const sid = await deliverToTask(lead.id, undefined, text, true, input.jobId, input.awayHost);
      if (sid) return { to: 'lead', taskId: lead.id, sessionId: sid };
    }
    return nobody('no open lead above it has a live session');
  } catch (err) {
    log.cron.warn('trigger notice failed', { jobId: input.jobId, taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
    return { to: null };
  }
}

/** Notices told recently, by key: a fire that keeps meeting the same problem tells it once a day. */
const toldAt = new Map<string, number>();
const TOLD_AGAIN_AFTER_MS = 24 * 60 * 60 * 1000;
const TOLD_MAX = 2_000;

/** Whether `key` was told within the last day; marks it told when not. */
export function toldRecently(key: string, now = Date.now()): boolean {
  const was = toldAt.get(key);
  if (was !== undefined && now - was < TOLD_AGAIN_AFTER_MS) return true;
  if (toldAt.size >= TOLD_MAX) toldAt.clear();
  toldAt.set(key, now);
  return false;
}

/** A task told that a watch of it on a host cannot read, by `<task>|<host>`: once in 6 hours. */
const unreadableToldAt = new Map<string, number>();
const UNREADABLE_TASK_AGAIN_MS = 6 * 60 * 60 * 1000;

export function unreadableToldRecently(key: string, now = Date.now()): boolean {
  const was = unreadableToldAt.get(key);
  if (was !== undefined && now - was < UNREADABLE_TASK_AGAIN_MS) return true;
  if (unreadableToldAt.size >= TOLD_MAX) unreadableToldAt.clear();
  unreadableToldAt.set(key, now);
  return false;
}

/** The notice that marked `key` was dropped unread (trigger-notice-now.ts): the next one is told. */
export function forgetUnreadableTold(key: string): void {
  unreadableToldAt.delete(key);
}

/** Test seam. */
export function _resetTriggerNoticesForTest(): void {
  toldAt.clear();
  unreadableToldAt.clear();
}

/** The bells an older Walnut put in front of the user for a failing or stopped trigger. */
const legacyBellKeys = (id: string): string[] => [`trigger-failing:${id}`, `trigger-disabled:${id}`];

/**
 * A check worked again (a fire is one), or the trigger stopped: a "keeps failing" bell an
 * older Walnut left is out of date. Taking one back is all this does; nothing new is sent.
 */
export async function dismissFailingNotice(id: string): Promise<void> {
  try {
    const { dismissNotifications } = await import('../notifications/store.js');
    await dismissNotifications({ dedupKeys: legacyBellKeys(id) });
  } catch { /* a stale bell is harmless */ }
}

/** Everything a checked report owes the team. Called after the store write; never throws. */
export async function reportTriggerHealth(event: TriggerCheckedEvent, applied: Applied): Promise<void> {
  const base = { taskId: applied.targetTaskId, jobId: event.id, host: applied.host };
  if (applied.disabled) {
    const told = await tellTriggerTeam({ ...base, reach: 'team', text: (a) => buildCheckFailureNotice(event, applied, 'disabled', a) });
    // The task waited on this trigger. Told, its session (or its lead) decides what comes next;
    // nobody told, it waits on nothing now and is handed back, quietly: no push, no unread
    // (a stopped trigger's trouble is the team's to repair, so it must not reach the user).
    let handedBack = false;
    if (told.to !== 'owner') {
      const { handBackWaitingTaskOfDisabledTrigger } = await import('../task-wait-until.js');
      handedBack = await handBackWaitingTaskOfDisabledTrigger(event.id, event.error, { notify: false, quiet: true })
        .catch((err) => {
          log.cron.warn('hand-back after trigger disable failed', { jobId: event.id, error: err instanceof Error ? err.message : String(err) });
          return false;
        });
    }
    await dismissFailingNotice(event.id);
    await noteWatchTold('trigger-stopped', event.id, event.atMs, told);
    log.cron.warn('trigger disabled: told', { jobId: event.id, told: told.to, toldTask: told.taskId, handedBack });
    return;
  }
  if (applied.recovered) await dismissFailingNotice(event.id);
  if (applied.tellSessionError) {
    const told = await tellTriggerTeam({ ...base, reach: 'owner', text: (a) => buildCheckFailureNotice(event, applied, 'failed', a) });
    log.cron.info('trigger check failed: session told', { jobId: event.id, told: told.to === 'owner' });
  }
  if (applied.tellFailing) {
    const told = await tellTriggerTeam({ ...base, reach: 'team', text: (a) => buildCheckFailureNotice(event, applied, 'failing', a) });
    log.cron.info('trigger keeps failing: told', { jobId: event.id, told: told.to, toldTask: told.taskId });
  }
  if (applied.tellMachineFault) {
    const told = await tellTriggerTeam({ ...base, reach: 'team', text: (a) => buildMachineFaultNotice(event, applied, a) });
    await noteWatchTold('trigger-machine-fault', event.id, applied.tellMachineFault.sinceMs, told);
    log.cron.info('trigger blocked by the machine: told', { jobId: event.id, fault: applied.fault, told: told.to, toldTask: told.taskId });
  }
  if (applied.tellUnreadable) {
    // One expired sign-in blinds every watch of a task on that host at once: its task hears it once.
    if (unreadableToldRecently(`${applied.targetTaskId ?? ''}|${applied.host ?? ''}`, event.atMs)) {
      log.cron.info('trigger cannot read: its task heard it lately', { jobId: event.id, taskId: applied.targetTaskId });
      await noteWatchTold('trigger-unreadable', event.id, applied.tellUnreadable.sinceMs, { to: 'owner', taskId: applied.targetTaskId });
    } else {
      const told = await tellTriggerTeam({ ...base, reach: 'team', text: (a) => buildUnreadableNotice(event, applied, a) });
      await noteWatchTold('trigger-unreadable', event.id, applied.tellUnreadable.sinceMs, told);
      log.cron.info('trigger cannot read: told', { jobId: event.id, told: told.to, toldTask: told.taskId });
    }
  }
  if (applied.warningsToTell?.length) {
    const told = await tellTriggerTeam({ ...base, reach: 'live-owner', text: () => buildRepairNotice(event, applied, applied.warningsToTell!) });
    log.cron.info('trigger output repaired: session told', { jobId: event.id, told: told.to === 'owner' });
  }
}
