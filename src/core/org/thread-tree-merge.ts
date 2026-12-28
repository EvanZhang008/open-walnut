/**
 * merge_into across nodes: a thread merged into a thread another node holds, any node (2026-11-23,
 * the user's real data: threads about one issue on different tasks of one tree, and merge_into
 * answered no_thread for each; 2026-12-21: no longer only the caller's own task tree).
 *
 * The node holding the target is found by its id alone (thread-elsewhere.ts holdersOf). The thread
 * moves to that node (thread-follow.ts moveThreadTo: its copy here closes as moved, pointing there,
 * and the nodes are told) and is merged there under that node's lock (threads-store.ts mergeThread).
 * The merge is tried on a copy first, so one the target refuses (a closed target, his ask over the
 * node's own post) moves nothing.
 */
import type { Task } from '../types.js';
import type { ThreadDoor } from './threads-store.js';
import { orgDisplayTitle } from './org-tree.js';
import { checkMovable, mergeThreads, movedAway, moveThreadIn, ThreadError, withHisWordsFrom, type MergeOptions, type MoveEnd, type OrgThread, type ThreadWriter } from './threads-model.js';

export interface TreeMergeResult {
  /** The merged thread, where it lives now. */
  thread: OrgThread;
  /** The task that holds it. */
  on: MoveEnd;
}

/**
 * Merge `threadId` of `from` (a task, or its id) into `intoId` on another node. Null when the plain
 * merge on `from`'s own Threads answers (the target is there, or `from` has no such thread: its own
 * refusals apply). Throws no_thread, saying so, when no node holds the target.
 */
export async function mergeAcrossNodes(input: { from: Task | string; threadId: string; intoId: string; by: ThreadWriter; opts?: Pick<MergeOptions, 'userWords' | 'replyTurn' | 'carry' | 'sameDecision' | 'leftToCome'> & { hisWords?: ThreadDoor['hisWords'] } }): Promise<TreeMergeResult | null> {
  const { threadId, by } = input;
  if (threadId === input.intoId) return null;
  const store = await import('./threads-store.js');
  const fromId = typeof input.from === 'string' ? input.from : input.from.id;
  const own = (await store.readThreads(fromId)).threads;
  const here = own.find((t) => t.id === input.intoId);
  const cur = own.find((t) => t.id === threadId);
  if ((here && !movedAway(here)) || !cur) return null;
  checkMovable(cur);
  const { holdersOf } = await import('./thread-elsewhere.js');
  const there = (await holdersOf(fromId, [input.intoId])).get(input.intoId);
  const { listTasksByIds } = await import('../task-manager.js');
  const [from, holder] = await (async () => {
    const found = await listTasksByIds([fromId, ...(there ? [there.node] : [])]).catch(() => [] as Task[]);
    const of = (id: string) => found.find((t) => t.id === id);
    return [typeof input.from === 'string' ? of(fromId) : input.from, there ? of(there.node) : undefined] as const;
  })();
  const target = there?.thread;
  if (!holder || !target || !from) {
    throw new ThreadError('no_thread', 404, `No open thread ${input.intoId} on any node's Threads: read its id again with thread_list.`);
  }
  const intoId = target.id;
  const on: MoveEnd = { task: holder.id, title: orgDisplayTitle(holder) };
  const at = new Date().toISOString();
  const trial = moveThreadIn(await store.readThreads(holder.id), cur, { task: from.id, title: orgDisplayTitle(from) }, by, at);
  const { hisWords, ...opts } = input.opts ?? {};
  // His words that ask for the merge, read on the caller's node where he wrote them, go with it (as threads-store.ts mergeThread carries them).
  mergeThreads(hisWords && opts.userWords ? withHisWordsFrom(trial.file, threadId, opts.userWords, hisWords) : trial.file, threadId, intoId, by, at, opts);
  const { moveThreadTo, tellMergedIn } = await import('./thread-follow.js');
  const why = `merged into ${JSON.stringify(target.title)} there`;
  // The node there is told once the merge has ended, with the id the thread is under then.
  const moved = await moveThreadTo({ from, threadId, to: holder.id, by, why, tellTo: false });
  const told = { from, to: holder.id, threadId, title: cur.title, why };
  if (moved.to.task !== holder.id) await tellMergedIn({ ...told, to: moved.to.task }, null);
  if (moved.to.task !== holder.id) throw new ThreadError('bad_input', 409, `Thread ${threadId} moved to ${moved.to.title} (${moved.to.task}), not to ${on.title}: merge it there with thread_update.`);
  try {
    // The merge leaves the same record here as any merge (thread-merged-record.ts), with the node it came
    // from, so its Undo gives it back whole; the caller's node, where he saw it, points here (markMergedThere).
    const thread = await store.mergeThread(holder.id, threadId, intoId, by, { ...opts, ...(hisWords ? { hisWords } : {}), home: from.id });
    // His follow-up from a card of the old thread goes to the one it joined (review 2026-11-23).
    await store.markMergedThere(from.id, threadId, { id: intoId, title: thread.title, task: holder.id, taskTitle: on.title }, by).catch(() => undefined);
    await tellMergedIn(told, { id: intoId, title: thread.title });
    return { thread, on };
  } catch (err) {
    // Not merged (the target closed between the trial and the merge, or the write failed): the
    // thread stays open where it went, and the node there hears so.
    await tellMergedIn(told, null);
    if (!(err instanceof ThreadError)) throw err;
    throw new ThreadError(err.code, err.status, `${err.message} Your thread ${threadId} moved to ${on.title} (${on.task}) and stays open there.`);
  }
}
