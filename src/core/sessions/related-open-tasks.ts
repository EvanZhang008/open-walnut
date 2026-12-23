/**
 * When a SESSION creates a task, the answer also lists the related OPEN tasks, so the session that
 * just made a duplicate closes it and sends the work to its owner.
 *
 * Why (2026-10-26): Main and a lead opened three new tasks in one day, each beside an open task
 * already doing related work. Until 2026-12-23 the create was refused until the session confirmed its
 * work as new; that cost a round trip each time and any ten-character reason passed it. The create
 * now goes through, and the list comes with it: shared words (related-open-rank.ts) and, for a lead's
 * or Main's create, what search finds by meaning, open or finished lately (related-by-meaning.ts),
 * each with its deliverable, first request and latest report, so the caller judges by meaning.
 *
 * Who: every session caller (a worker, a Personal AI ask, a session with no task). Humans (no
 * `x-walnut-caller-sid`: the web console, the phone), a cloud replica (no session registry:
 * `unknown`), plugins and sync (in-process, no header) are never listed anything.
 *
 * Cost: the deadline (RELATED_CHECK_DEADLINE_MS) bounds the waits, not the CPU, so the
 * synchronous part is kept small instead: the open rows only, filtered before any copy
 * (listOpenTaskViews), at most RELATED_MAX_ROWS of them, ranked in chunks of RANK_CHUNK
 * rows with a yield to the event loop between chunks; a timed-out run stops at the next
 * chunk. On the real board (110 open of 5,117) one ranking is a few ms per chunk.
 * A timeout or any error lists nothing and is logged.
 */

import { log } from '../../logging/index.js';
import type { CallerPlacement, PlacementDecision } from './caller-placement.js';
import { rankSteps, blockingOnly, withoutNamedPartners, type RankableTask } from './related-open-rank.js';
import { routingView } from '../task-deliverable.js';

/** How long the lookup may take before the create goes ahead without it. */
export const RELATED_CHECK_DEADLINE_MS = 300;
/** The most recently updated open tasks ranked; older open rows past this are not read. */
export const RELATED_MAX_ROWS = 1000;
/** The caller's ancestors walked (the subtask depth cap is 3, so this is slack). */
const MAX_ANCESTORS = 10;

export interface RelatedCandidate {
  id: string;
  title: string;
  project: string;
  folder?: string;
  phase: string;
  /** The status the user reads (user-status.ts), when Walnut has derived one. */
  user_status?: string;
  /** A live session process on it (running a turn, or alive between turns). */
  session_running: boolean;
  updated_at?: string;
  /** Why it was listed: the shared words, and the same folder or project. */
  reason: string;
  /** The caller's own subtask. */
  your_subtask?: boolean;
  /** What it was made to produce, the words it was created with, its newest report (task-deliverable.ts). */
  deliverable?: string;
  first_request?: string;
  latest?: string;
  /** Listed by search's meaning, not shared words (related-by-meaning.ts): a lead's or Main's create. */
  found_by?: 'meaning';
}

/** The one line a create's answer says beside the list. */
export const RELATED_HINT = 'If one of these already owns this work, send it there (task_send) and close the new task (task_complete with force:true and a reason), so it is not done twice.';

type Lookup = (input: LookupInput, stop: { stopped: boolean }) => Promise<RelatedCandidate[]>;

interface LookupInput {
  title: string;
  description?: string;
  project?: string;
  groupId?: string;
  callerTaskId?: string;
  excludeIds: string[];
}

let injectedLookup: Lookup | null = null;
/** Tests: replace the lookup (a failure or a hang never holds the create). */
export function _injectRelatedLookupForTesting(fn: Lookup | null): void { injectedLookup = fn; }

const isSession = (caller: CallerPlacement): caller is Extract<CallerPlacement, { session: unknown }> => 'session' in caller;

/**
 * The related tasks a session's create is told of, best first; [] for any other caller. Read before the
 * create, so the new task is never among them. `decision` is the caller placement's (the project and
 * folder the task will land in); `idempotentId` the id an idempotency key maps to: a task that exists
 * already is a retry, which lists nothing. Never throws.
 */
export async function relatedOpenTasks(args: {
  caller: CallerPlacement;
  decision: PlacementDecision;
  title: string;
  description?: string;
  idempotentId?: string;
}): Promise<RelatedCandidate[]> {
  if (!isSession(args.caller) || process.env.WALNUT_RELATED_CHECK === '0') return [];
  const caller = args.caller;
  const callerTask = 'task' in caller ? caller.task : undefined;
  const input: LookupInput = {
    title: args.title,
    ...(args.description ? { description: args.description } : {}),
    project: args.decision.project ?? (caller.kind === 'worker' ? caller.task.project : undefined),
    groupId: args.decision.group_id ?? (args.decision.placeBesideCaller && callerTask ? callerTask.group_id : undefined),
    ...(callerTask ? { callerTaskId: callerTask.id } : {}),
    excludeIds: args.idempotentId ? [args.idempotentId] : [],
  };
  const started = Date.now();
  const deadline = Number(process.env.WALNUT_RELATED_CHECK_DEADLINE_MS) || RELATED_CHECK_DEADLINE_MS;
  let timer: NodeJS.Timeout | undefined;
  try {
    if (args.idempotentId) {
      const { getTask } = await import('../task-manager.js');
      const existing = await getTask(args.idempotentId).catch(() => undefined);
      if (existing?.id === args.idempotentId) return [];
    }
    const lookup = injectedLookup ?? findRelatedOpenTasks;
    const stop = { stopped: false };
    const [result, meaning] = await Promise.all([
      Promise.race([
        lookup(input, stop),
        // Stop the ranking at its deadline, not when the slower second leg ends.
        new Promise<'timeout'>((resolve) => { timer = setTimeout(() => { stop.stopped = true; resolve('timeout'); }, deadline); timer.unref?.(); }),
      ]),
      meaningLeg(input),
    ]);
    if (result === 'timeout') log.web.warn('related open tasks timed out; listed by meaning alone', { callerSid: caller.session.id, deadlineMs: deadline, meaning: meaning.length });
    const words = result === 'timeout' ? [] : result;
    const listed = [...words, ...meaning.filter((m) => !words.some((w) => w.id === m.id))];
    log.web.info('related open tasks', { callerSid: caller.session.id, candidates: words.length, byMeaning: meaning.length, ms: Date.now() - started });
    return listed;
  } catch (err) {
    log.web.warn('related open tasks failed; creating without them', { error: err instanceof Error ? err.message : String(err) });
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The caller and every task above it, COMPLETE ones included, plus `extra`: never a place to send its new task. */
async function callerLineage(callerTaskId: string | undefined, extra: readonly string[]): Promise<Set<string>> {
  const tm = await import('../task-manager.js');
  const skip = new Set<string>(extra);
  let id = callerTaskId;
  for (let depth = 0; id && !skip.has(id) && depth <= MAX_ANCESTORS; depth++) {
    skip.add(id);
    id = (await tm.getTask(id).catch(() => undefined))?.parent_task_id;
  }
  return skip;
}

/** The second leg: for a lead's or Main's create, what search finds by meaning (related-by-meaning.ts). Never throws. */
async function meaningLeg(input: LookupInput): Promise<RelatedCandidate[]> {
  try {
    if (!input.callerTaskId || process.env.WALNUT_RELATED_BY_MEANING === '0') return [];
    const tm = await import('../task-manager.js');
    const caller = await tm.getTask(input.callerTaskId).catch(() => undefined);
    if (caller?.org_role !== 'main' && caller?.org_role !== 'lead') return [];
    const { findByMeaningInTime } = await import('./related-by-meaning.js');
    const found = await findByMeaningInTime({
      title: input.title, ...(input.description ? { description: input.description } : {}),
      skip: await callerLineage(input.callerTaskId, input.excludeIds),
    });
    if (!found.length) return [];
    const { listSessionsForTasks } = await import('../session-tracker.js');
    const live = new Set((await listSessionsForTasks(new Set(found.map((f) => f.task.id))).catch(() => []))
      .filter((s) => !s.archived && (s.process_status === 'running' || s.process_status === 'idle')).map((s) => s.taskId));
    return found.map(({ task, done }) => ({
      id: task.id, title: task.title, project: task.project ?? '', phase: task.phase,
      ...(task.user_status?.state && !done ? { user_status: task.user_status.state } : {}),
      session_running: live.has(task.id),
      ...(task.updated_at ? { updated_at: task.updated_at } : {}),
      reason: done ? `search finds it by meaning; finished ${(task.completed_at ?? task.updated_at ?? '').slice(0, 10)}` : 'search finds it by meaning',
      ...routingView(task),
      found_by: 'meaning' as const,
    }));
  } catch (err) {
    log.web.warn('related tasks by meaning failed', { error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

type OpenRow = RankableTask & { phase: string; parent_task_id?: string; updated_at?: string; user_status?: { state?: string } };

/** Let the event loop run between chunks of the ranking (setImmediate: after pending I/O). */
const yieldToLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The related open tasks, best first, at most 5. Throws on a store error (relatedOpenTasks lists nothing then). */
export async function findRelatedOpenTasks(input: LookupInput, stop: { stopped: boolean } = { stopped: false }): Promise<RelatedCandidate[]> {
  const tm = await import('../task-manager.js');
  const { isAskTask } = await import('./caller-placement.js');
  // The caller and every task above it, COMPLETE ones included: the new task is filed
  // in their tree, so they are the work it serves, never a place to send it.
  const skip = await callerLineage(input.callerTaskId, input.excludeIds);
  const rows = await tm.listOpenTaskViews(RELATED_MAX_ROWS);
  const open: OpenRow[] = [];
  for (const t of rows) {
    if (skip.has(t.id)) continue;
    // A conversation (an ask, Main) or a lead coordinates; it does not own a deliverable.
    // A plugin's own task (Task.plugin_only) is the plugin's, never a teammate to route to.
    if (isAskTask(t) || t.org_role || t.plugin_only) continue;
    open.push({
      id: t.id, title: t.title, description: t.description, project: t.project ?? '', phase: t.phase,
      ...(t.group_id ? { group_id: t.group_id } : {}),
      ...(t.parent_task_id ? { parent_task_id: t.parent_task_id } : {}),
      ...(t.updated_at ? { updated_at: t.updated_at } : {}),
      ...(t.user_status ? { user_status: t.user_status } : {}),
    });
  }
  const steps = rankSteps({ title: input.title, description: input.description },
    open, { project: input.project, groupId: input.groupId });
  let next = steps.next();
  while (!next.done) {
    await yieldToLoop();
    if (stop.stopped) return [];
    next = steps.next();
  }
  // A task the brief names by id as other work ("coordinate with X") is not listed back;
  // one it names under the new title's own words ("take over X") still is.
  const ranked = blockingOnly(withoutNamedPartners(input, next.value));
  if (ranked.length === 0) return [];
  const ids = new Set(ranked.map((r) => r.task.id));
  const { listSessionsForTasks } = await import('../session-tracker.js');
  const sessions = await listSessionsForTasks(ids).catch(() => []);
  const live = new Set(sessions
    .filter((s) => !s.archived && (s.process_status === 'running' || s.process_status === 'idle'))
    .map((s) => s.taskId));
  // Each one's deliverable, first request and latest report: the caller decides by meaning, not by the shared words.
  const full = new Map((await tm.listTasksByIds([...ids]).catch(() => [])).map((t) => [t.id, t] as const));
  const labels = ranked.some((r) => r.task.group_id)
    ? await tm.listFolderLabels().catch(() => new Map<string, string>())
    : new Map<string, string>();
  return ranked.map(({ task, matched, sameFolder, sameProject }) => {
    const folder = task.group_id ? labels.get(task.group_id) : undefined;
    const why = [`shares ${matched.slice(0, 6).map((w) => `"${w}"`).join(', ')}`];
    if (sameFolder) why.push('same folder');
    else if (sameProject) why.push('same project');
    const mine = !!input.callerTaskId && task.parent_task_id === input.callerTaskId;
    if (mine) why.push('your subtask');
    return {
      id: task.id,
      title: task.title,
      project: task.project ?? '',
      ...(folder ? { folder } : {}),
      phase: task.phase,
      ...(task.user_status?.state ? { user_status: task.user_status.state } : {}),
      session_running: live.has(task.id),
      ...(task.updated_at ? { updated_at: task.updated_at } : {}),
      reason: why.join('; '),
      ...(mine ? { your_subtask: true } : {}),
      ...(full.has(task.id) ? routingView(full.get(task.id)!) : {}),
    };
  });
}
