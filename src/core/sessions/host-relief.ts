/**
 * Work on an overload starts at once. A start says so with `fixes_host` (task_start, task_create): this
 * task is to relieve that host. Without it the task that would end an overload waits in the start
 * queue behind the very limit the overload keeps full.
 *
 * While that host is full (host-admission.ts, the same judgement), a task with no session yet starts on
 * another host with room, in a directory of its own there, and works on the full one through host_exec;
 * its first message says so. When no other host can take it, or the start names that host, it starts on
 * the host itself through ONE reserved slot beyond the limit. One task holds a host's reserve at a time,
 * until its session ends or the task is done; a start that fails gives it back; a second one waits in
 * the queue like any other, saying why.
 *
 * It loosens nothing for ordinary work: only a person, Main, a VP or a lead may declare it.
 */
import { log } from '../../logging/index.js';
import type { SessionEngine, SessionRecord, Task } from '../types.js';
import { clause } from '../../utils/format.js';
import { admitHostStart, fullReason, HostsFullError, LOCAL_HOST, meansHost, roomView, type ReleaseSlot } from './host-admission.js';
import { QuickStartError } from './quick-start.js';
import { cliHostOf, thisHostKey } from './session-row-owner.js';

const LOCAL_NAMES: ReadonlySet<string> = new Set(['local', LOCAL_HOST]);

interface Asker { callerSid?: string; callerUnproven?: boolean; callerJob?: unknown; callerProgram?: unknown; source?: string }

/** The host `fixes_host` names, as records name it; throws when the caller may not use it or no such host is known. */
export async function checkFixesHost(name: string, by: Asker): Promise<string> {
  const { resolveCallerPlacement } = await import('./caller-placement.js');
  const caller = by.callerUnproven || by.callerJob || by.callerProgram || by.source?.startsWith('automation:')
    ? { kind: 'external' as const } : await resolveCallerPlacement(by.callerSid).catch(() => ({ kind: 'unknown' as const }));
  const role = 'task' in caller ? (await (await import('../task-manager.js')).getTask(caller.task.id).catch(() => null))?.org_role : undefined;
  if (caller.kind !== 'human' && caller.kind !== 'ask' && role !== 'main' && role !== 'lead') {
    throw new QuickStartError('Only a person, Main, a VP or a lead may use fixes_host: it starts work past a host\'s limit. Nothing was started. Start it without fixes_host, or tell your lead that this host needs relief.', 403);
  }
  const { getConfig } = await import('../config-manager.js');
  const { startHostOf } = await import('../hosts/this-machine-row.js');
  const config = await getConfig();
  const host = name.trim();
  if (LOCAL_NAMES.has(host)) return LOCAL_HOST;
  const row = config.hosts?.[host];
  if (!row || row.enabled === false) {
    const { pickableHosts } = await import('../hosts/joined-twins.js');
    const known = pickableHosts(config.hosts ?? {}, config.net, config).map(([alias]) => alias);
    throw new QuickStartError(`Unknown host in fixes_host: ${host}. Name one of: ${[LOCAL_HOST, ...known].join(', ')}.`, 400);
  }
  return startHostOf(config, host) ?? LOCAL_HOST;
}

/** Record what the task is for: a queued start, a workspace's replay and every later message read it there. */
export async function recordFixesHost(task: Task, host: string): Promise<void> {
  if (task.relief?.host === host) return;
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(task.id, { relief: { host } }, { source: 'task-start' });
  task.relief = { host };
}

export type ReliefPlan =
  /** The host has room, or the task starts elsewhere anyway: as any start. */
  | { how: 'usual'; full?: string }
  | { how: 'elsewhere'; host: string; full: string }
  | { how: 'here'; host: string; full: string };

/** The plan of this start, or undefined when its task relieves no host. */
export async function reliefPlanFor(task: Task, params: import('./task-start.js').SessionStartParams, engine: SessionEngine | undefined, namesPlace: boolean): Promise<(ReliefPlan & { fixes: string }) | undefined> {
  const fixes = task.relief?.host;
  if (!fixes) return undefined;
  const { resolveTaskLaunchReadOnly } = await import('./task-launch-plan.js');
  const { macToolsMustLeave, macToolsNeed } = await import('../hosts/mac-tools-place.js');
  const usual = await resolveTaskLaunchReadOnly(task, { ...params, engine }).catch(() => null);
  const macs = macToolsNeed(usual?.cwd || undefined, task.tags ?? []);
  // Placement finds it a Mac, or says there is none (start-placement.ts).
  if (macs && macToolsMustLeave(usual?.host || LOCAL_HOST)) return undefined;
  // A named place, a workspace, a lead's own folder and a Mac's tools each bind the start to its host.
  const keeps = namesPlace || !!params.workspace || !!params.startAttemptId || !!task.org_role
    || !!(task.workspace && !task.workspace.left) || !!macs;
  return { fixes, ...await planRelief({ fixes, usualHost: usual?.host || LOCAL_HOST, keeps, engine }) };
}

/** Where a start that relieves `fixes` goes. `usualHost`: where it would run without this. `keeps`: it must run there. */
export async function planRelief(o: { fixes: string; usualHost: string; keeps: boolean; engine: SessionEngine | undefined }): Promise<ReliefPlan> {
  const v = await roomView(o.fixes);
  if (!v?.full) return { how: 'usual' };
  const full = fullReason(v);
  if (o.keeps) return o.usualHost === o.fixes ? { how: 'here', host: o.fixes, full } : { how: 'usual', full };
  if (o.usualHost !== o.fixes && !(await roomView(o.usualHost))?.full) return { how: 'usual', full };
  const host = await hostWithRoom(o.fixes, o.engine);
  return host ? { how: 'elsewhere', host, full } : { how: 'here', host: o.fixes, full };
}

/** The host with the most room that can run the engine, or null. */
async function hostWithRoom(not: string, engine: SessionEngine | undefined): Promise<string | null> {
  const { hostLoads, DEFAULT_WEIGHT } = await import('../hosts/host-loads.js');
  const [{ switchHostBlocker }, { claudeSessionBlocker }] = await Promise.all([import('./engine-switch.js'), import('../hosts/host-readiness.js')]);
  const others = (await hostLoads().catch(() => []))
    .filter((h) => h.host !== not && h.known && !h.full && (h.weight ?? DEFAULT_WEIGHT) > 0 && h.autoPick !== false)
    .sort((a, b) => Number(a.busy) - Number(b.busy) || b.score - a.score);
  for (const h of others) {
    const why = await switchHostBlocker(h.host, engine ?? 'claude').catch((e: unknown) => String(e))
      ?? ((engine ?? 'claude') === 'claude' ? claudeSessionBlocker(h.host) : null);
    if (!why) return h.host;
    log.session.info('fixes_host: a host with room cannot take it', { host: h.host, why });
  }
  return null;
}

/** The line its first message leads with when it does not run on the host it relieves. */
export async function reliefLine(fixes: string, runsOn: string, full: string): Promise<string> {
  const { hostDisplayNameFor } = await import('../hosts/host-display-name.js');
  // Read on another machine than it was written on: "this Mac" would mean the wrong one there.
  const nameOf = async (h: string) => (h === LOCAL_HOST ? 'the machine Walnut itself runs on' : hostDisplayNameFor(h));
  const [there, here] = await Promise.all([nameOf(fixes), nameOf(runsOn)]);
  return `This task is to relieve ${there}, which is overloaded (${clause(full)}), so Walnut started it on ${here}. Work on ${there} through host_exec (host: "${fixes}").`;
}

/** Starts that hold a host's reserve and are not over yet, by host. */
const starting = new Map<string, { taskId: string; until: number }>();
/** The task that took each host's reserve last. A host's own server keeps it only here: the task's record is its leader's. */
const lastHolder = new Map<string, string>();

/** Its first process is still on its way: on an overloaded host that can take longer than its slot is held. */
const comesUp = (r: Pick<SessionRecord, 'pid' | 'status_reason'>): boolean => !r.pid && (r.status_reason === 'awaiting_spawn' || r.status_reason === 'spawn_outcome_unknown');

/** The task that holds `host`'s reserve, other than `taskId`: its start is under way, or its session lives. */
async function reserveHolder(host: string, taskId: string): Promise<string | null> {
  const s = starting.get(host);
  if (s && s.until > Date.now()) return s.taskId === taskId ? null : s.taskId;
  const [{ taskStoreSnapshot }, { getSessionsForTask }] = await Promise.all([import('../task-manager.js'), import('../session-tracker.js')]);
  for (const t of await taskStoreSnapshot()) {
    if (!(t.relief?.slot || lastHolder.get(host) === t.id) || !meansHost(t.relief?.host, host) || t.id === taskId || t.phase === 'COMPLETE') continue;
    const live = (await getSessionsForTask(t.id)).some((r) => !r.archived && (r.process_status === 'running' || r.process_status === 'idle' || comesUp(r)) && cliHostOf(r) === host);
    if (live) return t.id;
  }
  return null;
}

/** Could this task take the host's reserve now? */
export async function reserveIsFree(host: string, taskId: string): Promise<boolean> {
  return await reserveHolder(host, taskId) === null;
}

/** A slot on the full host itself: an ordinary one when there is room after all, else its one reserve. */
export async function takeReliefSlot(taskId: string, host: string, opts: { automatic: boolean; respectWaiting?: boolean }): Promise<ReleaseSlot> {
  try {
    return await admitHostStart(taskId, host, opts);
  } catch (err) {
    if (!(err instanceof HostsFullError)) throw err;
    const { isServerStopping } = await import('../server-stopping.js');
    if (isServerStopping()) throw err;
    const holder = await reserveHolder(host, taskId);
    const now = starting.get(host);
    const taken = holder ?? (now && now.until > Date.now() && now.taskId !== taskId ? now.taskId : null);
    if (taken) {
      const reason = `${err.detail.reason}; its one reserved start for work on the overload is taken by task ${taken}`;
      throw new HostsFullError(`Not started: ${err.detail.label ?? host} has no room (${reason}).`, { ...err.detail, reason });
    }
    // Taken in this tick, before anything waits: two starts at once cannot both have it.
    starting.set(host, { taskId, until: Infinity });
    return claimed(taskId, host).catch((e: unknown) => { starting.delete(host); throw e; });
  }
}

async function claimed(taskId: string, host: string): Promise<ReleaseSlot> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const recorded = !thisHostKey();
  if (recorded) await updateTaskRaw(taskId, { relief: { host, slot: true } }, { source: 'task-start' });
  lastHolder.set(host, taskId);
  const slot = await admitHostStart(taskId, host, { automatic: false });
  log.session.info('fixes_host: started through the host\'s one reserved slot', { taskId, host });
  let over = false;
  return (holdMs = 0, forNext = false) => {
    slot(holdMs, forNext);
    if (over) return;
    over = true;
    if (holdMs > 0) { starting.set(host, { taskId, until: Date.now() + holdMs }); return; }
    // It did not start: the reserve is free for the next one.
    if (starting.get(host)?.taskId === taskId) starting.delete(host);
    if (lastHolder.get(host) === taskId) lastHolder.delete(host);
    if (recorded) void updateTaskRaw(taskId, (cur) => (cur.relief?.slot ? { relief: { host: cur.relief.host } } : null), { source: 'task-start' }).catch(() => {});
  };
}

/** For tests: forget the starts under way, as a server that stopped does. */
export function _resetHostReliefForTesting(): void { starting.clear(); lastHolder.clear(); }
