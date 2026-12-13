/**
 * Does a task lead others: the one rule, read wherever that matters. The direction notice
 * (direction-notice.ts isLeader: whose note to a worker its leader hears) and the charter's bullets
 * for a leader (team-charter.ts CHARTER_BULLETS, chosen in session-context.ts composeInstructions).
 *
 * 2026-12-11 (review of the charter split): the prompt decided "leads" at spawn only, from a child read
 * the notice and the prompt refresh never made, so a worker that gained its first subtask, a task made
 * a Director or a Pure leader never heard the leader bullets, and a leader never heard a later edit of
 * one. Now every path that builds or compares the default instructions (the spawn, the instruction
 * notice, the prompt refresh, the memory folder's copy) reads it from the same data: the task row,
 * and which tasks have an open subtask, kept here from the store's in-memory rows. That set is a
 * prompt input (sessions/prompt-inputs.ts refreshPromptInputs fills it, promptInputsKey names it), so
 * a session whose role changed is told the difference once, by the instruction notice.
 *
 * 2026-12-12, the user: "当它有三个以上的 subtask，那其实它就应该只做一个 pure leader": the same read
 * also keeps the tasks with PURE_LEADER_AUTO_SUBTASKS or more subtasks, one still open, which a Pure leader left
 * on Auto (pure-leader.ts isPureLeader) leads as one.
 */
import { log } from '../../logging/index.js';
import { pureLeaderNow } from './pure-leader-switch.js';

/** The fields of a task the rule reads. */
export type LeaderTask = { id?: string; org_role?: string; director?: 'yes' | 'no'; pure_leader?: boolean };

/**
 * Main, a VP, a task the user made a Director or a Pure leader (with the experiment on), or a task
 * with an open subtask (a Director turned off with open workers still leads them). Pure but for the switch.
 */
export function leadsOthers(task: LeaderTask, hasOpenSubtask: boolean): boolean {
  if (task.org_role === 'main' || task.org_role === 'lead') return true;
  if (task.director === 'yes' || (task.pure_leader === true && pureLeaderNow())) return true;
  return hasOpenSubtask;
}

type Row = { parent_task_id?: string; phase?: string };

/**
 * How many direct subtasks make a task on Auto a Pure leader, one of them still open (2026-12-12, the
 * user: "三个以上的 subtask"). Counted done or not, so a leader of three stays one while it wraps up the
 * last two instead of turning back into a worker at the first that completes; off once none is open.
 */
export const PURE_LEADER_AUTO_SUBTASKS = 3;

/**
 * The ids of the tasks with an open subtask, and of those with PURE_LEADER_AUTO_SUBTASKS or more, as
 * last read; the rows they were read from; a number that moves when either changes (only a crossing
 * of either line moves it, so a 4th or 5th subtask costs no prompt rebuild).
 */
let openParents: ReadonlySet<string> = new Set();
let busyParents: ReadonlySet<string> = new Set();
let readFrom: readonly Row[] | null = null;
let generation = 0;

/** How many direct subtasks each task has among `rows`, and how many of them are open (not COMPLETE). Pure. */
export function subtaskCounts(rows: readonly Row[]): Map<string, { all: number; open: number }> {
  const out = new Map<string, { all: number; open: number }>();
  for (const t of rows) {
    if (!t.parent_task_id) continue;
    const c = out.get(t.parent_task_id) ?? { all: 0, open: 0 };
    c.all += 1;
    if (t.phase !== 'COMPLETE') c.open += 1;
    out.set(t.parent_task_id, c);
  }
  return out;
}

/** Does a task with these counts lead on Auto: PURE_LEADER_AUTO_SUBTASKS or more subtasks, one still open. Pure. */
export const autoLeads = (c: { all: number; open: number } | undefined): boolean => !!c && c.all >= PURE_LEADER_AUTO_SUBTASKS && c.open > 0;

/** The ids of the tasks with an open (not COMPLETE) subtask among `rows`. Pure. */
export function openParentsOf(rows: readonly Row[]): Set<string> {
  return new Set([...subtaskCounts(rows)].filter(([, c]) => c.open > 0).map(([id]) => id));
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id));

function setOpenParents(rows: readonly Row[]): void {
  const counts = subtaskCounts(rows);
  const next = new Set([...counts].filter(([, c]) => c.open > 0).map(([id]) => id));
  const busy = new Set([...counts].filter(([, c]) => autoLeads(c)).map(([id]) => id));
  if (sameSet(next, openParents) && sameSet(busy, busyParents)) return;
  openParents = next;
  busyParents = busy;
  generation += 1;
}

/**
 * Read which tasks have an open subtask from the store's rows as they are now: its frozen in-memory
 * snapshot (task-manager.ts taskStoreSnapshot), scanned again only when it changed. Never throws: a
 * failed read is logged and the set last read stands (a leader is never read as a worker for it).
 */
export async function refreshOpenParents(): Promise<void> {
  try {
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const rows = await taskStoreSnapshot();
    if (rows === readFrom) return;
    readFrom = rows;
    setOpenParents(rows);
  } catch (error) {
    log.session.warn('leads-others: could not read the task list; the last set of leaders stands', { error: String(error) });
  }
}

/** The rule on the set last read (refreshOpenParents). */
export function leadsOthersNow(task: LeaderTask): boolean {
  return leadsOthers(task, !!task.id && openParents.has(task.id));
}

/** Whether the task had PURE_LEADER_AUTO_SUBTASKS or more open subtasks at the last read (refreshOpenParents). */
export function autoLeadsNow(taskId: string | undefined): boolean {
  return !!taskId && busyParents.has(taskId);
}

/** A number that changes whenever the set last read changed (sessions/prompt-inputs.ts promptInputsKey). */
export function openParentsGeneration(): number {
  return generation;
}

/** Tests: the set as if read from these rows (the next refresh reads the store again). */
export function _setOpenParentsForTesting(rows: readonly Row[]): void {
  readFrom = null;
  setOpenParents(rows);
}
