/**
 * The open threads around a task: its own and those of the tasks above, below and beside it
 * (treeOpenThreads, for Organize), and which open threads are recent (openAndRecent, for the Threads
 * view's clock). No titles are compared here: one subject is one thread because the agent that reads
 * the list joins it, never because two titles share words. thread_create's answer lists the node's
 * other open threads for the same reason (threads-held.ts).
 */
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';

/** `below`: a task under the one asking (its subtask, however deep). */
export interface TreeThreads { task: Pick<Task, 'id' | 'title'>; threads: readonly OrgThread[]; below?: boolean }

/** At most this many tasks around it are read. */
const TREE_TASKS_MAX = 40;
/** An open thread older than this is not asked about. */
const RECENT_MS = 14 * 24 * 3_600_000;

export const openAndRecent = (t: OrgThread, now: number): boolean => !t.closed && now - Date.parse(t.updatedAt) <= RECENT_MS;

/**
 * The task's own threads and those of the tasks above, below and beside it (its team) that keep
 * threads: the ones `named` (a thread's tasks) always, then up to TREE_TASKS_MAX by relation and newest
 * change. 2026-11-24, the thread monitor's [copy]: his VP has 59 open tasks below it, and the one its
 * thread named came 47th in tree order, past the cap, so the copy rule never read it.
 */
export async function treeOpenThreads(taskId: string, named: readonly string[] = []): Promise<TreeThreads[]> {
  const { listTasks } = await import('../task-manager.js');
  const { treeAround } = await import('../same-ask-tree.js');
  const { keepsThreads, leaderThreadsOff } = await import('./keeps-threads.js');
  const { readThreads } = await import('./threads-store.js');
  const everything = await listTasks();
  const self = everything.find((t) => t.id === taskId);
  if (!self) return [];
  // Above and below it first, then its team (a lead's team, a task's teammates): one subject may be
  // opened by the lead, a task and its subtask (2026-11-23, the user: "it should be maintained by a
  // single task ... it wouldn't cause a single thread to appear in all different places").
  const rank = { ancestor: 0, descendant: 1, team: 2 } as Record<string, number>;
  // A finished task's leftover threads hold no subject open any more (review 2026-11-23).
  const wanted = new Set(named);
  const live = treeAround(taskId, everything).filter((a) => a.task.phase !== 'COMPLETE' && (keepsThreads(a.task) || (!!a.task.org_role && !leaderThreadsOff(a.task))));
  const around = [
    ...live.filter((a) => wanted.has(a.task.id)),
    ...live.filter((a) => !wanted.has(a.task.id))
      .sort((a, b) => (rank[a.relation] ?? 3) - (rank[b.relation] ?? 3) || (b.task.updated_at ?? '').localeCompare(a.task.updated_at ?? ''))
      .slice(0, TREE_TASKS_MAX),
  ];
  // Below it: its subtasks, and for Main or a lead the tasks of its team.
  const isBelow = (relation: string) => relation === 'descendant' || (relation === 'team' && !!self.org_role);
  const out: TreeThreads[] = [];
  for (const { task, below } of [{ task: self, below: false }, ...around.map((a) => ({ task: a.task, below: isBelow(a.relation) }))]) {
    const threads = (await readThreads(task.id).catch(() => null))?.threads ?? [];
    if (threads.some((t) => !t.closed)) out.push({ task: { id: task.id, title: task.title }, threads, ...(below ? { below } : {}) });
  }
  return out;
}
