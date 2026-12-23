/**
 * Who hears that a watch is broken: the task that owns it, or, when that task is closed, gone, or
 * stands on an error its next turn meets again, the first task above it that can read (its parent
 * chain, its project's VP, the org's Main). A task that no longer has a live session is woken for it:
 * a notice nobody reads is the fault this file is here for. The user never hears of it while a task
 * can; with no org and no owner there is only them.
 *
 * What one task is told in one pass is one message, however many watches it is about (one expired
 * sign-in or a dead host breaks a dozen at once).
 */
import { log } from '../../logging/index.js';
import { createEnvelopeKit } from '../peers/envelope-kit.js';
import type { Task } from '../types.js';
import type { FaultStep } from './ledger.js';
import type { WatchTold } from './types.js';

const kit = createEnvelopeKit();
/** The most watches one message lists in full; the rest are counted. */
export const TELL_LIST_MAX = 8;

export interface TellTarget { task: Pick<Task, 'id' | 'title'>; role: 'owner' | 'lead' }

export interface TellDeps {
  /** The owner and the tasks above it, in the order they should hear; `owner` absent when it is gone or closed. */
  chain(taskId: string | undefined): Promise<{ owner?: Task; above: Task[] }>;
  /** Whether a message to this task is read: `live` now, `wakes` when it starts a turn, `no` otherwise. */
  hears(task: Task, awayHost?: string, host?: string): Promise<'live' | 'wakes' | 'no'>;
  deliver(taskId: string, host: string | undefined, text: string, key: string): Promise<boolean>;
}

const isOpen = (t: Pick<Task, 'phase' | 'status'>): boolean => t.phase !== 'COMPLETE' && t.status !== 'done';

/** The task that hears this step now, or null. */
export async function targetOf(step: Pick<FaultStep, 'fault' | 'to'>, deps: TellDeps): Promise<TellTarget | null> {
  const { owner, above } = await deps.chain(step.fault.taskId);
  if (step.to === 'owner' && owner && await deps.hears(owner, step.fault.awayHost, step.fault.host) !== 'no') return { task: owner, role: 'owner' };
  let wakes: Task | undefined;
  for (const task of above) {
    const how = await deps.hears(task, step.fault.awayHost);
    if (how === 'live') return { task, role: 'lead' };
    if (how === 'wakes') wakes ??= task;
  }
  return wakes ? { task: wakes, role: 'lead' } : null;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** The one message a task reads about the watches in `steps`. */
export function watchFaultMessage(role: 'owner' | 'lead', steps: readonly FaultStep[]): string {
  const lines = steps.slice(0, TELL_LIST_MAX).map(({ fault, to, told }) => {
    const why = role === 'owner' ? '' : to === 'up'
      ? told!.before ? ` Its task (${fault.taskId}) was told when it broke, and it is still broken.` : ` Its task (${fault.taskId}) heard this at ${iso(told!.atMs)} and nothing changed since.`
      : fault.taskId ? ` Its task (${fault.taskId}) could not be told: it is closed, or its session cannot run.` : ' It belongs to no task.';
    return `- ${fault.problem}${why}\n  Next: ${fault.next}`;
  });
  const more = steps.length - lines.length;
  const n = steps.length === 1 ? 'A watch' : `${steps.length} watches`;
  return kit.buildWalnutMessage({
    kind: 'notification',
    attrs: {
      from: 'Walnut watch guard', outcome: 'watch_down', note: 'automated Walnut status notice',
      title: `${n} ${role === 'owner' ? 'of yours' : 'in your team'} ${steps.length === 1 ? 'is' : 'are'} not working`,
    },
    body: [
      `${n} that should tell someone when something happens ${steps.length === 1 ? 'does' : 'do'} not do so now, so silence from ${steps.length === 1 ? 'it' : 'them'} means nothing:`,
      lines.join('\n'),
      ...(more > 0 ? [`And ${more} more, by id: ${steps.slice(TELL_LIST_MAX).map((s) => s.fault.key).join(', ')}`] : []),
      role === 'owner'
        ? 'Do the step after "Next", or, when nobody needs it any more, pause or delete it: a watch that is paused on purpose is never reported. Left as it is, the task above you hears of it once.'
        : 'Have its task do the step after "Next", or, when nobody needs it any more, pause or delete it. You hear of each once.',
    ].join('\n\n'),
  });
}

/** Tell every step, one message per task. Returns who heard which step. */
export async function tellSteps(steps: readonly FaultStep[], deps: TellDeps, now: number): Promise<Array<{ step: FaultStep; told: WatchTold | null }>> {
  const byTask = new Map<string, { target: TellTarget; steps: FaultStep[] }>();
  const out: Array<{ step: FaultStep; told: WatchTold | null }> = [];
  for (const step of steps) {
    // Main's own watch: nobody stands above it, so its own notice was the last.
    if (step.to === 'up' && await deps.chain(step.fault.taskId).then((c) => !c.above.length, () => false)) {
      out.push({ step, told: { ...step.told!, atMs: now } });
      continue;
    }
    const target = await targetOf(step, deps).catch((err) => {
      log.cron.warn('watch guard: could not work out who hears', { fault: step.fault.key, error: err instanceof Error ? err.message : String(err) });
      return null;
    });
    if (!target) { out.push({ step, told: null }); continue; }
    const key = `${target.role}:${target.task.id}`;
    const at = byTask.get(key) ?? { target, steps: [] };
    at.steps.push(step);
    byTask.set(key, at);
  }
  for (const { target, steps: mine } of byTask.values()) {
    const ok = await deps.deliver(target.task.id, target.role === 'owner' ? mine[0]!.fault.host : undefined, watchFaultMessage(target.role, mine), mine[0]!.fault.key).catch(() => false);
    for (const step of mine) out.push({ step, told: ok ? { to: target.role, taskId: target.task.id, atMs: now } : null });
  }
  return out;
}

export function liveTellDeps(): TellDeps {
  let ctx: Promise<{ all: Task[]; follow: Awaited<ReturnType<typeof import('../sessions/status-push.js')['followContext']>> }> | null = null;
  const context = () => (ctx ??= (async () => {
    const [{ listTasks }, { followContext }] = await Promise.all([import('../task-manager.js'), import('../sessions/status-push.js')]);
    const all = await listTasks();
    return { all, follow: await followContext(all) };
  })());
  const heard = new Map<string, 'live' | 'wakes' | 'no'>();
  return {
    async chain(taskId) {
      const { all, follow } = await context();
      const { byId, vpOf, main } = follow;
      let task = taskId ? all.find((t) => t.id === taskId) : undefined;
      if (task?.transferred_to) task = all.find((t) => t.id === task!.transferred_to) ?? task;
      if (!task) return { above: main ? [main] : [] };
      const { statusFollowersOf } = await import('../sessions/status-push.js');
      const above = statusFollowersOf(task, byId, vpOf, main).filter(isOpen);
      return { ...(isOpen(task) ? { owner: task } : {}), above: main && main.id !== task.id && !above.some((t) => t.id === main.id) ? [...above, main] : above };
    },
    async hears(task, awayHost, host) {
      const key = `${task.id} ${awayHost ?? ''} ${host ?? ''}`;
      const known = heard.get(key);
      if (known) return known;
      const how = await hearsNow(task, awayHost, host);
      heard.set(key, how);
      return how;
    },
    async deliver(taskId, host, text, key) {
      const { deliverToTask } = await import('../routines/trigger-health.js');
      return await deliverToTask(taskId, host, text, false, `watch-guard:${key}`) !== null;
    },
  };
}

/** A session stopped by an error its next turn meets again reads nothing (sessions/stopped-target.ts). */
async function hearsNow(task: Task, awayHost?: string, host?: string): Promise<'live' | 'wakes' | 'no'> {
  const [{ getSessionsForTask }, { cliHostOf }, { isLiveSessionStatus, pickDeliverySession }, { isOver, livePlanDeps, stopLasts, stoppedSession }] = await Promise.all([
    import('../session-tracker.js'), import('../sessions/session-row-owner.js'), import('../routines/session-target.js'), import('../sessions/stopped-target.js'),
  ]);
  const rec = pickDeliverySession((await getSessionsForTask(task.id).catch(() => [])).filter((s) => !awayHost || cliHostOf(s) !== awayHost), host ? { reachableHost: host } : {});
  if (!rec) return 'no';
  const deps = livePlanDeps(async () => true);
  const [run, fault] = await Promise.all([deps.turnOf(rec).catch(() => ({ waits: [], stops: [] })), deps.faultOf(rec).catch(() => null)]);
  if (fault) return 'no';
  const stop = stoppedSession(rec, task.id);
  if (stop && await stopLasts(stop, { run, fault: false, over: await isOver(rec, stop, deps), now: Date.now() })) return 'no';
  return isLiveSessionStatus(rec.process_status) ? 'live' : 'wakes';
}
