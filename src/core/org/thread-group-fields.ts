/**
 * The two fields a thread of GET /api/v1/tasks/:id/threads (and .../threads/:thread) carries while
 * `threads_working_by_task` is on: `group`, the group the one rule puts it in (thread-groups.ts
 * threadGroupOf, with the node's id and the tasks he reads as Working now), and `atWork: true` when
 * one of its tasks is working. A client draws by `group` and never re-implements the rule (the phone
 * holds no task statuses). Off, nothing is added and the answers are as before. One working-set build
 * per request, from the task store's read-only rows (no copy, nothing awaited per thread). With
 * them, `why`: the reason in a few plain words, and `unread`: the ids of his messages whose answers
 * he has not acknowledged, at most five, with `unreadTotal` when there are more (thread-group-why.ts,
 * read from the same rules, nothing stored).
 */
import { atWork, backingNode, workingTaskIds } from './thread-at-work.js';
import { atWorkSwitchOn } from './thread-at-work-switch.js';
import { threadGroupWhy, type GroupedThread, type ThreadGroup } from './thread-groups.js';
import { threadWhy } from './thread-group-why.js';

/** `stands`: drawn for him for a reply he has not read (threads_reply_is_card), the group whose word its card reads (thread-groups.ts GroupWhy). */
export interface ThreadGroupFields { group: ThreadGroup; atWork?: true; stands?: ThreadGroup; why: string; unread?: string[]; unreadTotal?: number }

/** Reads the switch and the tasks once; null with the switch off. `node`: the task whose Threads are read (a lead never backs its own threads: backingNode). */
export async function threadGroupFields(node: { id: string; org_role?: string }, now: number): Promise<((t: GroupedThread, listed: boolean) => ThreadGroupFields) | null> {
  if (!(await atWorkSwitchOn())) return null;
  const working = workingTaskIds(await (await import('../task-manager.js')).taskStoreSnapshot());
  return (t, listed) => {
    const why = threadGroupWhy(t, listed, now, working, backingNode(node));
    return { group: why.group, ...(why.stands ? { stands: why.stands } : {}), ...(atWork(t, working) ? { atWork: true as const } : {}), ...threadWhy(why, t, now) };
  };
}
