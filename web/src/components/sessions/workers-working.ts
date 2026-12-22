/**
 * The workers a session's task has at work: the line under its chat beside the "<engine> is
 * working…" line. 2026-11-23, the user, on a task parked on its four workers that read Working with
 * no working line under its chat: "它正常的这种 working，它都会有这个 claude code is what what what，
 * 然后那个 sub agents is what what what。这上面没有显示啊，你确定吗". Its workers are Walnut tasks of
 * their own (subtasks), not subagents of its session, so the session's own working line never saw them.
 *
 * 2026-11-25, the user, on a lead with thirteen workers: "如果要显示这些，是不是自动应该 collapse？
 * 而且它刚才显示了之后又突然消失". So the line is drawn from the workers alone, whatever the lead
 * itself reads or runs (its own turn, a moment Waiting on its report), and a long one is one folded
 * line. Then: "defualt collapes bro.": folded at every count. Pure, so the list's select can run it each change.
 */
import type { Task } from '@open-walnut/core';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { taskUserState } from '@/utils/session-status';
import { subtasksOf } from '@/components/tasks/subtask-index';

/** `name`: the title as every task row shows it (orgDisplayTitle). */
export interface WorkingWorker { id: string; name: string }

/** One walk of a list for every chat that asks: each chat on the page asked on every task write,
 *  two walks of the whole list each (2026-12-10, 8,856 tasks on the user's machine). A list is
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

/** The line's words: how many, and what they are (2026-11-25, the user, of the folded line: "Sub
 *  task is working", then: say how many subtasks, show what these are): his word for them,
 *  beside the session's own "N subagents are working…". */
export function workersWorkingLabel(count: number): string {
  return count === 1 ? '1 subtask is working…' : `${count} subtasks are working…`;
}

/**
 * The line starts folded at every count, one worker too: his "defualt collapes bro." (2026-11-25,
 * on the line that drew one to three workers as chips with no toggle). His open or close is kept
 * per session under this view id; the id is new with that change, so a list he opened before it
 * starts folded once more.
 */
export const WORKERS_VIEW_ID = 'workers-shown';
