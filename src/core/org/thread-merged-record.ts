/**
 * A merged thread stays on its node as a closed record (2026-11-29, the user, paraphrased: a merged
 * thread is closed, archived with a clear reason, and links to where it went; for every node).
 * Before, a merge (threads-model.ts mergeThreads) removed the merged thread from the file: its
 * messages went to the target and its id into the target's `was`, and nothing said what happened.
 *
 * The record is the merged thread's id, title and state, closed (`dropped`, told) at the merge, with
 * `mergedInto`: the thread it went into (its id and its title then), who merged it and when. Its
 * messages live in the target only, never twice. Every way in that takes a thread id still lands on
 * the target for a write (threadIdNow reads past a record as past a moved thread's pointer); the
 * record answers "what happened to it" (the thread routes, thread_get, thread_list, the closed fold).
 *
 * Stored so an older release is safe with it: no close kind of its own (an unknown `closed.how`
 * reads OPEN there), and no message and no opener, so an older JSON read leaves it out entirely
 * (as it was gone before this change) and an older database read keeps it as an ordinary closed
 * thread, swept after its week like the others. A merge across a task tree leaves the same record
 * on the pointer the thread left behind (threads-store.ts markMergedThere), so both read alike.
 * Pure; no store import.
 */
import type { OrgThread, ThreadWriter } from './threads-model.js';

/** Where a merged thread went: the thread (and its title then), who merged it, when; `task` when it is on another node. */
export interface ThreadMerged {
  id: string;
  title: string;
  at: string;
  by: ThreadWriter;
  /** Merged on another task of the tree (thread-tree-merge.ts): that task, and its name then. */
  task?: string;
  taskTitle?: string;
}

const isStr = (v: unknown): v is string => typeof v === 'string';

/** A record's `mergedInto` as read from disk, or undefined when it is not one. Pure. */
export function validMerged(m: unknown): ThreadMerged | undefined {
  const x = m as Partial<ThreadMerged> | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.id) || !isStr(x.title) || !isStr(x.at) || !isStr(x.by)) return undefined;
  return { id: x.id, title: x.title, at: x.at, by: x.by as ThreadWriter, ...(isStr(x.task) ? { task: x.task } : {}), ...(isStr(x.taskTitle) ? { taskTitle: x.taskTitle } : {}) };
}

/** A closed record of a merge (here, or the pointer a merge across the tree left). */
export function mergedAway(t: Pick<OrgThread, 'closed' | 'mergedInto'>): boolean {
  return !!t.closed && !!t.mergedInto;
}

/**
 * The record `from` leaves when it goes into `into` (mergeThreads): its id, title and state, closed
 * at the merge, pointing at `into`. Never his words or the node's (they are in `into`). Pure.
 */
export function mergedRecord(from: OrgThread, into: Pick<OrgThread, 'id' | 'title'>, by: ThreadWriter, at: string): OrgThread {
  return {
    id: from.id, title: from.title, state: from.state, messages: [],
    createdAt: from.createdAt, updatedAt: at, by,
    closed: { how: 'dropped', at, by, told: true },
    mergedInto: { id: into.id, title: into.title, at, by },
  };
}

/**
 * The threads after a merge: `from` leaves its record in its place (none when `record` is false: a
 * thread made only to carry one message on, splitMessageInto), and the target is `next`. Pure.
 */
export function threadsAfterMerge(threads: readonly OrgThread[], from: OrgThread, next: OrgThread, by: ThreadWriter, at: string, record = true): OrgThread[] {
  return threads.flatMap((t) => (t.id === from.id ? (record ? [mergedRecord(from, next, by, at)] : []) : [t.id === next.id ? next : t]));
}

/**
 * A record read from disk (threads-model.ts normalizeThread): closed, no message, no opener, a valid
 * `mergedInto`. Null when `x` is not one, so the caller reads it as any thread. Pure.
 */
export function normalizeMergedRecord(x: Partial<OrgThread>, messageCount: number): OrgThread | null {
  const into = validMerged(x.mergedInto);
  if (!into || messageCount || x.opener || x.movedTo || !x.closed || !isStr(x.id) || !isStr(x.title) || !isStr(x.updatedAt)) return null;
  const closedAt = isStr(x.closed.at) ? x.closed.at : x.updatedAt;
  return {
    ...x, id: x.id, title: x.title, state: isStr(x.state) ? x.state : 'new', messages: [], createdAt: isStr(x.createdAt) ? x.createdAt : x.updatedAt, updatedAt: x.updatedAt,
    closed: { ...x.closed, how: 'dropped', at: closedAt, by: isStr(x.closed.by) ? x.closed.by : into.by }, mergedInto: into,
  } as OrgThread;
}

/** What happened to a merged thread, in one line for an agent: "merged into th-... "<title>" by <who>, <when>". Pure. */
export function mergedWords(t: Pick<OrgThread, 'id' | 'mergedInto'>): string {
  const m = t.mergedInto!;
  const who = m.by === 'human' ? 'the user' : m.by === 'agent' ? 'Walnut' : `the node (${m.by.slice('task:'.length)})`;
  return `${t.id} was merged into ${m.id} ${JSON.stringify(m.title)}${m.task ? ` on ${m.taskTitle ?? m.task} (${m.task})` : ''} by ${who}, ${m.at}`;
}
