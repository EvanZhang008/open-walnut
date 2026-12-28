/**
 * What a held notice about a trigger's state says at the moment it is read (sessions/riding-relook.ts).
 *
 * "Trigger cannot read" and "Trigger blocked by the machine" wake nobody: they wait for the session's
 * next message. By then the trigger may read again, so each is written from the trigger as it is now:
 *  - none of the triggers told of is in that state any more: nothing is said;
 *  - else one notice per task and host, about the trigger told of last, that names every other watch
 *    of that task on that host in the same state. One expired sign-in blinds them all, and only the
 *    first was told (trigger-health.ts unreadableToldRecently), so dropping its notice alone would
 *    leave the rest unsaid.
 * When a task and host have nothing left to say, every trigger there that is out of that state counts
 * as never told (cron/trigger-apply.ts forgetTriggerTold), the ones the notice spoke for too: the
 * limits on telling again must not hide the next time one goes blind.
 */
import { log } from '../../logging/index.js';
import type { TriggerCheckedEvent } from '../../providers/trigger-check-core.js';
import { MACHINE_FAULT_QUIET_MAX_MS, UNREADABLE_TELL_AFTER_MS, routineTargetTask, type TriggerCheckedApplied } from '../cron/trigger-apply.js';
import type { CronJob } from '../cron/types.js';
import { addToEnvelopeBody } from '../peers/walnut-message-tag.js';
import type { Relooked } from '../sessions/riding-relook.js';
import { buildMachineFaultNotice, buildUnreadableNotice, forgetUnreadableTold, type TriggerNoticeAudience } from './trigger-health.js';

type Applied = TriggerCheckedApplied & { found: true };

interface TriggerState {
  since: (job: CronJob) => number | undefined;
  /** How long it lasts before anyone is told (a shorter one is told by its own notice, when it lasts). */
  toldAfterMs: number;
  build: typeof buildUnreadableNotice;
  told: (sinceMs: number) => Partial<Applied>;
  others: string;
  forget: 'unreadable' | 'machineFault';
}

const STATES: Readonly<Record<string, TriggerState>> = {
  check_unreadable: {
    since: (job) => job.state?.unreadableSinceMs, toldAfterMs: UNREADABLE_TELL_AFTER_MS,
    build: buildUnreadableNotice, told: (sinceMs) => ({ tellUnreadable: { sinceMs } }),
    others: 'Other watches of the same task on that host that cannot read now', forget: 'unreadable',
  },
  check_machine_fault: {
    since: (job) => job.state?.machineFaultSinceMs, toldAfterMs: MACHINE_FAULT_QUIET_MAX_MS,
    build: buildMachineFaultNotice, told: (sinceMs) => ({ tellMachineFault: { sinceMs } }),
    others: 'Other watches of the same task on that host the machine fails now', forget: 'machineFault',
  },
};
const OTHERS_MAX = 10;
const OTHER_REASON_MAX = 160;

/** The trigger a notice is about, as buildUnreadableNotice and buildMachineFaultNotice write it (`"name" (id): its checks on`, or `of your team's task`). */
export function triggerOfNotice(text: string): string | null {
  return /" \(([\w-]+)\)(?:: its checks on | of your team's task ")/.exec(text)?.[1] ?? null;
}

const hostOf = (job: CronJob): string => job.check?.host || '__local__';
const groupOf = (job: CronJob): string => `${routineTargetTask(job) ?? ''}|${hostOf(job)}`;

/** Since when the job has been in this state, past its telling time; undefined when it is not (or checks nothing now). */
function standsSince(job: CronJob, state: TriggerState): number | undefined {
  const since = state.since(job);
  const last = job.state?.lastCheck?.atMs;
  return job.enabled && job.check && since !== undefined && last !== undefined && last - since >= state.toldAfterMs ? since : undefined;
}

function write(job: CronJob, sinceMs: number, state: TriggerState, audience: TriggerNoticeAudience, others: readonly CronJob[], told?: string): string {
  const last = job.state!.lastCheck!;
  const error = last.error ?? job.state?.lastError;
  const event = { type: 'trigger.checked', id: job.id, atMs: last.atMs, outcome: 'error', error, durationMs: last.durationMs ?? 0, nextRunAtMs: 0, consecutiveErrors: 0 } as TriggerCheckedEvent;
  const applied = {
    found: true, disabled: false, jobName: job.name, host: hostOf(job), checkRun: job.check?.run, error,
    ...(last.fault ? { fault: last.fault } : {}), ...state.told(sinceMs),
  } as Applied;
  // The words it was told in hold what only that check recorded (the machine's facts), and stand while
  // the run they name goes on; a check that could not read says its newest reason and how long by now.
  const fresh = state.forget === 'unreadable' && last.unreadable;
  const text = !fresh && told?.includes(new Date(sinceMs).toISOString()) && !told.includes(state.others) ? told : state.build(event, applied, audience);
  if (!others.length) return text;
  const lines = others.slice(0, OTHERS_MAX).map((o) => {
    const why = (o.state?.lastCheck?.error ?? '').replace(/\s+/g, ' ').trim();
    return `- "${o.name}" (${o.id}), since ${new Date(state.since(o)!).toISOString()}${why && why !== error ? `: ${why.slice(0, OTHER_REASON_MAX)}` : ''}`;
  });
  if (others.length > OTHERS_MAX) lines.push(`- and ${others.length - OTHERS_MAX} more (trigger_list)`);
  return addToEnvelopeBody(text, `${state.others}:\n${lines.join('\n')}`) ?? text;
}

/** Throws when the triggers cannot be read: the notices then ride as they were written. */
export async function triggerNoticesNow(sessionId: string, outcome: string, texts: readonly string[]): Promise<Relooked> {
  const state = STATES[outcome];
  const service = (await import('../../web/routes/cron.js')).getCronService();
  if (!state || !service) throw new Error('the triggers cannot be read now');
  const jobs = await service.listKept({ includeDisabled: true });
  const byId = new Map(jobs.map((j) => [j.id, j]));

  const asWritten: string[] = [];
  const over = new Set<string>();
  /** By task and host: the triggers told of, each with its newest notice, the one told of last at the end. */
  const groups = new Map<string, Map<string, string>>();
  for (const text of texts) {
    const id = triggerOfNotice(text);
    const job = id ? byId.get(id) : undefined;
    if (!id) { asWritten.push(text); continue; }
    // Deleted: nothing watches now.
    if (!job) { over.add(id); continue; }
    const told = groups.get(groupOf(job)) ?? new Map<string, string>();
    told.delete(id);
    told.set(id, text);
    groups.set(groupOf(job), told);
  }

  const out: string[] = [];
  const quiet: string[] = [];
  for (const [group, told] of groups) {
    const there = jobs.filter((j) => groupOf(j) === group);
    const standing = there.filter((j) => standsSince(j, state) !== undefined);
    const main = standing.find((j) => j.id === [...told.keys()].filter((id) => standing.some((s) => s.id === id)).pop()) ?? standing[0];
    const audience = main && await audienceOf(sessionId, routineTargetTask(main));
    if (main && audience) {
      for (const id of told.keys()) if (!standing.some((j) => j.id === id)) over.add(id);
      out.push(write(main, standsSince(main, state)!, state, audience, standing.filter((j) => j !== main), told.get(main.id)));
    } else {
      quiet.push(group);
      for (const j of there) if (!standing.includes(j)) over.add(j.id);
    }
  }
  return {
    texts: [...asWritten, ...out],
    onTaken: async () => {
      log.cron.info('trigger notices as they rode', { sessionId, outcome, held: texts.length, told: asWritten.length + out.length, over: [...over] });
      if (!over.size) return;
      if (state.forget === 'unreadable') for (const group of quiet) forgetUnreadableTold(group);
      await service.forgetTriggerTold([...over], state.forget);
    },
  };
}

/** The reader is the trigger's own task, or a lead reading about it; null when that task is gone. */
async function audienceOf(sessionId: string, taskId: string | undefined): Promise<TriggerNoticeAudience | null> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  if (!taskId || (await getSessionByClaudeId(sessionId))?.taskId === taskId) return { kind: 'owner' };
  const { getTask } = await import('../task-manager.js');
  const owner = await getTask(taskId).catch(() => null);
  return owner ? { kind: 'lead', owner } : null;
}
