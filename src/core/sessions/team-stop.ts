/**
 * Stop the whole team in one step (2026-10-28, the Grok Bot study, borrow point g: a stop has to
 * reach everyone who took the work over; stopping a lead left the workers it had started running,
 * and their triggers started them again an hour later).
 *
 * `stopTeam(root)` walks the open tasks under `root` (every level, the root itself too unless
 * left out) and for each one turns off everything that would start it again by itself: its
 * enabled routines and triggers (any routine whose session executor targets it), the clocks
 * that would wake it (a WAITING task's `wait_until`, a lead's `promise_alarm`), the asks its
 * sessions hold of other members (their fallback notice would resume the asker), and the Walnut
 * notices queued for it. That is recorded on the root as `Task.team_stop` BEFORE any session is
 * stopped, so a crash mid-stop still leaves a record to resume from. Then its live sessions stop
 * (the host's graceful stop, the same as Stop in the panel; never the caller's own session);
 * with `when: 'turn_end'` a session running a turn finishes it first. `resumeTeam(root)` turns
 * exactly those back on (a session resumes on its next message, as after any stop).
 * `keepSessions` pauses only those wake sources and leaves every session running (quiet the team
 * for a while without cutting a turn); `wakeSourcesOf` lists them without changing anything.
 *
 * A person and an agent use the same core (route POST /api/v1/tasks/:id/team-stop, ops
 * team_stop / team_resume). The subtask notices a stop would cause ("your subtask stopped") are
 * not sent for a short while: the one who stopped the team knows.
 */
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import { TurnEndWait } from './turn-end-wait.js';
import { refusedStop } from './stop-refusals.js';

export interface TeamStopMember {
  id: string;
  title: string;
  /** Routines and triggers this stop paused (resume turns them back on). */
  triggers?: string[];
  /** Asks of other members this stop withdrew (resume puts them back to pending). */
  asks?: string[];
  /** The wait clock this stop took off. */
  wait_until?: string;
  /** The follow-up alarm this stop took off. */
  promise_alarm?: NonNullable<Task['promise_alarm']>;
}

export interface TeamStopRecord {
  at: string;
  /** "human" or "task:<id>". */
  by: string;
  when: 'now' | 'turn_end';
  /** Only the wake sources were paused; the sessions kept running. */
  keptSessions?: boolean;
  members: TeamStopMember[];
  /** Sessions a `turn_end` stop waits on, so a restart still stops them (resumeTeamStopWaits). */
  at_turn_end?: { taskId: string; sessionId: string }[];
}

export interface TeamStopResult {
  root: { id: string; title: string };
  /** Sessions stopped now. */
  stopped: { taskId: string; sessionId: string }[];
  /** Sessions that stop when their running turn ends. */
  atTurnEnd: { taskId: string; sessionId: string }[];
  /** Sessions left running, and why. */
  kept: { taskId: string; sessionId: string; why: string }[];
  pausedTriggers: number;
  clocksOff: number;
  tasks: number;
}

const DEPTH_CAP = 8;
/** Sessions stopped at once: a host's stop can take seconds. */
const STOP_PARALLEL = 4;
/** How long the subtask notices of a team stop are held back. */
const QUIET_MS = 2 * 60_000;

const quietUntil = new Map<string, number>();

/** A team stop just stopped this task: its parent is not told "it stopped". */
export function stoppedByTeam(taskId: string, now = Date.now()): boolean {
  const until = quietUntil.get(taskId);
  if (until === undefined) return false;
  if (until > now) return true;
  quietUntil.delete(taskId);
  return false;
}

/** The open tasks under root, root first, every level up to DEPTH_CAP. */
export function teamOf(root: Task, all: readonly Task[], includeRoot = true): Task[] {
  const children = new Map<string, Task[]>();
  for (const t of all) {
    if (t.parent_task_id && t.parent_task_id !== t.id) children.set(t.parent_task_id, [...(children.get(t.parent_task_id) ?? []), t]);
  }
  const out: Task[] = includeRoot ? [root] : [];
  const seen = new Set([root.id]);
  const walk = (id: string, depth: number) => {
    if (depth > DEPTH_CAP) return;
    for (const c of children.get(id) ?? []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
      walk(c.id, depth + 1);
    }
  };
  walk(root.id, 1);
  return out.filter((t) => t.phase !== 'COMPLETE' && t.status !== 'done');
}

const LIVE = new Set(['running', 'idle']);

async function stopSession(sessionId: string): Promise<string | null> {
  try {
    // Loaded once by the caller before stops run in parallel (concurrent first imports of one
    // module can resolve differently under bun's test runner).
    const { terminateSession } = await lifecycle();
    const r = await terminateSession(sessionId, { force: false });
    return refusedStop(r) ?? (r.status === 'pending' ? 'its host has not confirmed the stop yet' : null);
  } catch (err) {
    const code = (err as { extra?: { code?: string } }).extra?.code;
    return code === 'cron_owner' ? 'it owns scheduled jobs (stop it by itself with force)' : err instanceof Error ? err.message : String(err);
  }
}

let lifecycleMod: Promise<typeof import('./session-lifecycle.js')> | null = null;
const lifecycle = () => (lifecycleMod ??= import('./session-lifecycle.js'));
let taskManagerMod: Promise<typeof import('../task-manager.js')> | null = null;
const taskManager = () => (taskManagerMod ??= import('../task-manager.js'));
let trackerMod: Promise<typeof import('../session-tracker.js')> | null = null;
const tracker = () => (trackerMod ??= import('../session-tracker.js'));

// ── Stops at turn end ──

interface TurnEndWaitData { rootId: string; at: string; taskId: string }

/** A turn still running this long after the stop is stopped anyway; background work its turn left, this long. */
export const TEAM_TURN_END_MAX_MS = 2 * 60 * 60_000;
export const TEAM_BACKGROUND_GRACE_MS = 10 * 60_000;

const turnEnd = new TurnEndWait<TurnEndWaitData>({
  name: 'team-stop-turn-end',
  limits: { backgroundGraceMs: TEAM_BACKGROUND_GRACE_MS, maxMs: TEAM_TURN_END_MAX_MS },
  queue: false,
  asked: async (_sid, wait) => {
    const { getTask } = await taskManager();
    const root = await getTask(wait.rootId).catch(() => null);
    // Resumed (or stopped again since): this wait is over.
    return root?.team_stop?.at === wait.at ? { askedAt: Date.parse(wait.at) } : null;
  },
  // Whatever the verdict, the stop was asked for: the turn's end only spared the running turn.
  act: async (sessionId, wait, verdict) => {
    // Resumed while the look read: nothing to stop.
    const { getTask } = await taskManager();
    if ((await getTask(wait.rootId).catch(() => null))?.team_stop?.at !== wait.at) return;
    const { getSessionByClaudeId } = await tracker();
    const rec = await getSessionByClaudeId(sessionId).catch(() => null);
    if (rec && LIVE.has(rec.process_status)) {
      quietUntil.set(wait.taskId, Date.now() + QUIET_MS);
      const why = await stopSession(sessionId);
      log.session.info('team stop: session stopped at its turn end', {
        rootId: wait.rootId, taskId: wait.taskId, sessionId, ...(verdict !== 'run' ? { verdict } : {}), ...(why ? { kept: why } : {}),
      });
    }
    const { updateTaskRaw } = await taskManager();
    await updateTaskRaw(wait.rootId, (cur) => {
      const ts = cur.team_stop;
      if (ts?.at !== wait.at || !ts.at_turn_end?.some((w) => w.sessionId === sessionId)) return null;
      const left = ts.at_turn_end.filter((w) => w.sessionId !== sessionId);
      const { at_turn_end: _drop, ...rest } = ts;
      return { team_stop: left.length ? { ...rest, at_turn_end: left } : rest };
    }, { emitEvent: false, push: false, source: 'team-stop' }).catch(() => {});
  },
});

/** At startup: every session a team stop still waits on is watched again, with the stop's own time. */
export async function resumeTeamStopWaits(): Promise<number> {
  const { listTasks } = await import('../task-manager.js');
  let n = 0;
  for (const task of await listTasks()) {
    const ts = task.team_stop;
    if (!ts || ts.when !== 'turn_end') continue;
    for (const w of ts.at_turn_end ?? []) {
      turnEnd.watch(w.sessionId, { rootId: task.id, at: ts.at, taskId: w.taskId });
      n++;
    }
  }
  if (n > 0) log.session.info('team stop: turn-end waits resumed at startup', { count: n });
  return n;
}

/** Test seam. */
export function _turnEndStopsForTest(): string[] {
  return turnEnd.keys();
}

/** Test seam: shorter limits and poll for the turn-end waits (no argument restores them). */
export function _setTeamTurnEndClockForTest(clock?: Parameters<TurnEndWait<TurnEndWaitData>['setClockForTest']>[0]): void {
  turnEnd.setClockForTest(clock);
}

export function _resetTeamStopForTest(): void {
  turnEnd.clear();
  turnEnd.setClockForTest();
  quietUntil.clear();
}

// ── Stop / resume ──

/** Every enabled routine (trigger or clock) whose session executor targets one of `ids`. */
async function routinesFor(ids: ReadonlySet<string>): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  try {
    const { listRoutines } = await import('../routines/routines-core.js');
    const { jobs } = await listRoutines(true);
    for (const job of jobs as { id: string; enabled?: boolean; executor?: { type?: string; config?: { target?: unknown } } }[]) {
      const target = job.executor?.type === 'session' && typeof job.executor.config?.target === 'string' ? job.executor.config.target.trim() : '';
      if (!target || !ids.has(target) || job.enabled === false) continue;
      out.set(target, [...(out.get(target) ?? []), job.id]);
    }
  } catch (err) {
    log.session.warn('team stop: routines not listed', { error: err instanceof Error ? err.message : String(err) });
  }
  return out;
}

async function inBatches<T>(items: readonly T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(run));
}

/** A routine or trigger aimed at a team member, as wakeSourcesOf lists it. */
export interface WakeRoutine { id: string; name?: string; target: string; enabled: boolean; kind: 'trigger' | 'routine' }

export interface WakeSources {
  root: { id: string; title: string };
  /** The open tasks looked at: the task, and with `team` every open task under it. */
  members: { id: string; title: string }[];
  /** Every routine and trigger whose session executor targets one of them, paused or not. */
  routines: WakeRoutine[];
  /** The clocks that would wake one of them: a WAITING task's wait_until, a follow-up alarm, an
   *  endpoint wait that continues its session once the model endpoint answers (`at` = since when;
   *  a team stop holds it: sessions/endpoint-wait.ts reads team_stop before it continues). */
  clocks: { taskId: string; kind: 'wait_until' | 'promise_alarm' | 'endpoint_wait' | 'usage_limit'; at: string }[];
  /** A team stop not resumed yet on the task. */
  stopped?: { at: string; by: string; keptSessions?: boolean };
}

/**
 * What would start the task (and with `team`, every open task under it) again by itself.
 * 2026-10-29: to quiet a team during the user's meeting, Main read the whole routine list to find
 * the 3 triggers and 1 routine aimed at it (trigger_list task / team_stop sessions:"keep").
 */
export async function wakeSourcesOf(rootRef: string, opts: { team?: boolean } = {}): Promise<WakeSources> {
  const { getTask, listTasks } = await import('../task-manager.js');
  const root = await getTask(rootRef);
  const members = opts.team === false ? (root.phase === 'COMPLETE' ? [] : [root]) : teamOf(root, await listTasks(), true);
  const ids = new Set(members.map((t) => t.id));
  const routines: WakeRoutine[] = [];
  try {
    const { listRoutines } = await import('../routines/routines-core.js');
    const { jobs } = await listRoutines(true);
    for (const job of jobs as { id: string; name?: string; enabled?: boolean; check?: { run?: unknown }; executor?: { type?: string; config?: { target?: unknown } } }[]) {
      const target = job.executor?.type === 'session' && typeof job.executor.config?.target === 'string' ? job.executor.config.target.trim() : '';
      if (!target || !ids.has(target)) continue;
      routines.push({
        id: job.id, ...(job.name ? { name: job.name } : {}), target, enabled: job.enabled !== false,
        kind: typeof job.check?.run === 'string' ? 'trigger' : 'routine',
      });
    }
  } catch (err) {
    log.session.warn('wake sources: routines not listed', { rootId: root.id, error: err instanceof Error ? err.message : String(err) });
  }
  const clocks: WakeSources['clocks'] = [];
  for (const t of members) {
    if (t.wait_until && t.phase === 'WAITING') clocks.push({ taskId: t.id, kind: 'wait_until', at: t.wait_until });
    if (t.promise_alarm?.at) clocks.push({ taskId: t.id, kind: 'promise_alarm', at: t.promise_alarm.at });
  }
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const { turnRunOf } = await import('./turn-run.js');
    for (const t of members) {
      const rec = t.session_id ? await getSessionByClaudeId(t.session_id).catch(() => null) : null;
      if (!rec) continue;
      // A wait continues its session at its endpoint or its usage reset (sessions/turn-run.ts); a team stop holds it too.
      for (const w of (await turnRunOf(rec, { failed: true })).waits) {
        if (w.reason === 'endpoint_wait') clocks.push({ taskId: t.id, kind: 'endpoint_wait', at: w.endpointWait.since });
        if (w.reason === 'usage_limit') clocks.push({ taskId: t.id, kind: 'usage_limit', at: w.usageLimit.dueAt ?? w.usageLimit.since });
      }
    }
  } catch { /* sessions unreadable: the task clocks above still list */ }
  return {
    root: { id: root.id, title: root.title },
    members: members.map((t) => ({ id: t.id, title: t.title })),
    routines, clocks,
    ...(root.team_stop ? { stopped: { at: root.team_stop.at, by: root.team_stop.by, ...(root.team_stop.keptSessions ? { keptSessions: true } : {}) } } : {}),
  };
}

export async function stopTeam(rootRef: string, opts: {
  by: string; callerSid?: string; when?: 'now' | 'turn_end'; includeRoot?: boolean;
  /** Pause only what would wake the team (routines, triggers, clocks); its sessions keep running. */
  keepSessions?: boolean;
}): Promise<TeamStopResult> {
  const { getTask, listTasks, updateTaskRaw } = await import('../task-manager.js');
  const root = await getTask(rootRef);
  const members = teamOf(root, await listTasks(), opts.includeRoot !== false);
  const memberIds = new Set(members.map((t) => t.id));
  const when = opts.when ?? 'now';
  const at = new Date().toISOString();
  const result: TeamStopResult = { root: { id: root.id, title: root.title }, stopped: [], atTurnEnd: [], kept: [], pausedTriggers: 0, clocksOff: 0, tasks: members.length };
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { setRoutinesEnabled } = await import('../routines/routines-core.js');
  const requests = await import('../session-requests.js');
  const queue = await import('../session-message-queue.js');
  const { noticeSubjects } = await import('./subtask-notices.js');
  const routines = await routinesFor(memberIds);
  // One change of every routine at once: a write of the cron files each took a minute for a big team.
  const pausedNow = new Map((await setRoutinesEnabled([...routines.values()].flat(), false, 'team-stop')).map((r) => [r.id, r] as const));
  const recorded: TeamStopMember[] = [];
  const live: { task: Task; session: SessionRecord }[] = [];

  // 1. Everything that would start a member again by itself.
  for (const task of members) {
    const member: TeamStopMember = { id: task.id, title: task.title };
    for (const id of routines.get(task.id) ?? []) {
      const paused = pausedNow.get(id);
      if (paused && 'job' in paused) {
        member.triggers = [...(member.triggers ?? []), id];
        result.pausedTriggers++;
      } else {
        log.session.warn('team stop: routine not paused', { taskId: task.id, routineId: id, error: paused && 'error' in paused ? paused.error.message : 'not answered' });
      }
    }
    // null, never undefined: a payload field set to undefined is not written (task-db.ts).
    const clocks: Record<string, unknown> = {};
    if (task.wait_until && task.phase === 'WAITING') { member.wait_until = task.wait_until; clocks.wait_until = null; }
    if (task.promise_alarm) { member.promise_alarm = task.promise_alarm; clocks.promise_alarm = null; }
    if (Object.keys(clocks).length) {
      const res = await updateTaskRaw(task.id, clocks as Partial<Task>, { emitEvent: true, push: false, source: 'team-stop' }).catch(() => null);
      if (res?.changed) result.clocksOff++;
    }
    // Sessions kept: their asks and notices go on as usual; only the wake sources are off.
    const sessions = opts.keepSessions ? [] : await getSessionsForTask(task.id).catch(() => [] as SessionRecord[]);
    for (const s of sessions) {
      // Its asks of other members: a stopped member's turn end would settle them with a notice
      // that resumes this (stopped) asker. Withdrawn, kept here, put back on resume.
      for (const r of await requests.pendingRequestsFromSession(s.claudeSessionId).catch(() => [])) {
        if (r.toTaskId && memberIds.has(r.toTaskId) && await requests.withdrawRequest(r.id).catch(() => null)) {
          member.asks = [...(member.asks ?? []), r.id];
        }
      }
      // Walnut's notices about its subtasks still queued for it would run on the next drain.
      for (const m of await queue.getQueue(s.claudeSessionId).catch(() => [])) {
        if (m.status === 'pending' && noticeSubjects(m.message).length > 0) await queue.deleteMessage(s.claudeSessionId, m.id).catch(() => false);
      }
      if (LIVE.has(s.process_status)) live.push({ task, session: s });
    }
    if (member.triggers || member.wait_until || member.promise_alarm || member.asks) recorded.push(member);
  }

  // 2. The record, merged with a stop not resumed yet (theirs and ours both come back on resume).
  const record: TeamStopRecord = { at, by: opts.by, when, ...(opts.keepSessions ? { keptSessions: true } : {}), members: recorded };
  await updateTaskRaw(root.id, (cur) => {
    const byId = new Map((cur.team_stop?.members ?? []).map((m) => [m.id, { ...m }] as const));
    for (const m of recorded) {
      const was = byId.get(m.id);
      byId.set(m.id, was ? {
        ...was, ...m,
        triggers: [...new Set([...(was.triggers ?? []), ...(m.triggers ?? [])])],
        asks: [...new Set([...(was.asks ?? []), ...(m.asks ?? [])])],
        wait_until: was.wait_until ?? m.wait_until,
        promise_alarm: was.promise_alarm ?? m.promise_alarm,
      } : m);
    }
    // A full stop over a pause of the wake sources is a full stop.
    const kept = record.keptSessions && (!cur.team_stop || cur.team_stop.keptSessions);
    const { keptSessions: _k, ...base } = record;
    return { team_stop: { ...base, ...(kept ? { keptSessions: true } : {}), members: [...byId.values()] } };
  }, { emitEvent: true, push: false, source: 'team-stop' });

  // 3. The sessions.
  await inBatches(live, STOP_PARALLEL, async ({ task, session: s }) => {
    const ref = { taskId: task.id, sessionId: s.claudeSessionId };
    if (s.claudeSessionId === opts.callerSid) { result.kept.push({ ...ref, why: 'it is the session that asked for the stop' }); return; }
    // Its own turn end must not tell its parent "it stopped" either.
    quietUntil.set(task.id, Date.now() + QUIET_MS);
    if (when === 'turn_end' && s.process_status === 'running') {
      result.atTurnEnd.push(ref);
      return;
    }
    const why = await stopSession(s.claudeSessionId);
    if (why) result.kept.push({ ...ref, why }); else result.stopped.push(ref);
  });
  if (result.atTurnEnd.length) {
    // Recorded first, so a restart before the turn ends still stops them.
    await updateTaskRaw(root.id, (cur) => {
      if (cur.team_stop?.at !== at) return null;
      const known = new Map((cur.team_stop.at_turn_end ?? []).map((w) => [w.sessionId, w] as const));
      for (const r of result.atTurnEnd) known.set(r.sessionId, r);
      return { team_stop: { ...cur.team_stop, at_turn_end: [...known.values()] } };
    }, { emitEvent: false, push: false, source: 'team-stop' });
    for (const r of result.atTurnEnd) turnEnd.watch(r.sessionId, { rootId: root.id, at, taskId: r.taskId });
  }
  log.session.info(opts.keepSessions ? 'team wake sources paused, sessions kept' : 'team stopped', {
    rootId: root.id, by: opts.by, when, tasks: members.length, stopped: result.stopped.length,
    atTurnEnd: result.atTurnEnd.length, kept: result.kept.length, pausedTriggers: result.pausedTriggers, clocksOff: result.clocksOff,
  });
  return result;
}

export interface TeamResumeResult {
  root: { id: string; title: string };
  resumedTriggers: number;
  clocksOn: number;
  /** Members the stop recorded that are closed or gone now: left alone. */
  skipped: number;
}

export async function resumeTeam(rootRef: string, opts: { by: string }): Promise<TeamResumeResult> {
  const { getTask, listTasksByIds, updateTaskRaw } = await import('../task-manager.js');
  const root = await getTask(rootRef);
  const record = root.team_stop;
  const result: TeamResumeResult = { root: { id: root.id, title: root.title }, resumedTriggers: 0, clocksOn: 0, skipped: 0 };
  if (!record) return result;
  for (const [sid, w] of turnEnd.values()) if (w.rootId === root.id) turnEnd.cancel(sid);
  const { setRoutinesEnabled } = await import('../routines/routines-core.js');
  const requests = await import('../session-requests.js');
  const byId = new Map((await listTasksByIds(record.members.map((m) => m.id)).catch(() => [] as Task[])).map((t) => [t.id, t] as const));
  const open = (m: TeamStopMember) => { const task = byId.get(m.id); return !!task && task.phase !== 'COMPLETE' && task.status !== 'done'; };
  // One change of every trigger at once: a write of the cron files each took seconds for a big team.
  const resumedNow = new Map((await setRoutinesEnabled(record.members.filter(open).flatMap((m) => m.triggers ?? []), true, 'team-resume')).map((r) => [r.id, r] as const));
  for (const m of record.members) {
    const task = byId.get(m.id);
    if (!task || !open(m)) { result.skipped++; continue; }
    for (const id of m.triggers ?? []) {
      const resumed = resumedNow.get(id);
      if (resumed && 'job' in resumed) result.resumedTriggers++;
      else log.session.warn('team resume: trigger not resumed', { taskId: m.id, triggerId: id, error: resumed && 'error' in resumed ? resumed.error.message : 'not answered' });
    }
    for (const id of m.asks ?? []) await requests.restoreRequest(id).catch(() => null);
    const clocks: Partial<Task> = {};
    // Only onto a task still waiting with no clock of its own; a clock already past fires at once.
    if (m.wait_until && task.phase === 'WAITING' && !task.wait_until) clocks.wait_until = m.wait_until;
    if (m.promise_alarm && !task.promise_alarm) clocks.promise_alarm = m.promise_alarm;
    if (Object.keys(clocks).length) {
      const res = await updateTaskRaw(m.id, clocks, { emitEvent: true, push: false, source: 'team-resume' }).catch(() => null);
      if (res?.changed) result.clocksOn++;
    }
  }
  await updateTaskRaw(root.id, { team_stop: null }, { emitEvent: true, push: false, source: 'team-resume' });
  log.session.info('team resumed', { rootId: root.id, by: opts.by, ...result });
  return result;
}
