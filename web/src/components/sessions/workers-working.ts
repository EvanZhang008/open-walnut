/**
 * The workers a session's task has at work: the line under its chat beside the "<engine> is
 * working…" line. A task parked on its workers reads Working, and without this line nothing under
 * its chat says what is running: its workers are Walnut tasks of their own (subtasks), not subagents
 * of its session, so the session's own working line never sees them.
 *
 * The line must stay for as long as any worker is at work. So it is drawn from the workers alone,
 * whatever the lead itself reads or runs (its own turn, a moment Waiting on its report), and it is
 * one folded line by default, at every count. Pure, so the list's select can run it each change.
 */
import type { Task } from '@open-walnut/core';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { taskUserState } from '@/utils/session-status';
import { subtasksOf } from '@/components/tasks/subtask-index';

/** `name`: the title as every task row shows it (orgDisplayTitle). */
export interface WorkingWorker { id: string; name: string }

/** One walk of a list for every chat that asks: each chat on the page asks on every task write,
 *  and a walk of the whole list per chat is too slow with thousands of tasks. A list is
 *  replaced on every change, so its identity keys it; the workers come from the store's own
 *  index of subtasks (subtask-index.ts). */
const owners = new WeakMap<readonly Task[], Map<string, Task>>();

function ownerOf(tasks: readonly Task[], sessionId: string): Task | undefined {
  let bySession = owners.get(tasks);
  if (!bySession) {
    bySession = new Map();
    // The first task naming the session owns it, as a find over the list would pick.
    for (const t of tasks) if (t.session_id && !bySession.has(t.session_id)) bySession.set(t.session_id, t);
    owners.set(tasks, bySession);
  }
  return bySession.get(sessionId);
}

/** The workers at work of the task this session is the current session of. */
export function workersWorkingOf(tasks: readonly Task[], sessionId: string): WorkingWorker[] {
  // Its current session only: an earlier session's chat is history, its workers are not its news.
  const own = ownerOf(tasks, sessionId);
  if (!own) return [];
  return subtasksOf(tasks, own.id)
    .filter((t) => taskUserState(t) === 'working')
    .map((t) => ({ id: t.id, name: orgDisplayTitle(t) }));
}

/** The line's words: how many workers, and what they are. They are called subtasks, which sets
 *  them apart from the session's own "N subagents are working…". */
export function workersWorkingLabel(count: number): string {
  return count === 1 ? '1 subtask is working…' : `${count} subtasks are working…`;
}

/**
 * The line starts folded at every count, one worker too. An open or close is kept per session
 * under this view id. The id differs from the one used by the older layout (chips with no toggle
 * for one to three workers), so a list opened under that layout starts folded once more.
 */
export const WORKERS_VIEW_ID = 'workers-shown';
