/**
 * The ids of threads merged on another task before a merge kept them.
 *
 * A thread that is merged into another leaves its id on the one it joined (OrgThread.was), so a
 * card line or an op that still names it reaches that thread (threads-model.ts threadIdNow). That
 * record began on 2026-11-27. A thread that moved to another task and was merged there before
 * then left nothing on the thread it joined: only the pointer on the task it left says where it
 * went (movedTo.task) and what it joined (movedTo.merged). 2026-11-29, real use: a task that
 * still held the id of a thread its lead had moved to it and merged four days before wrote a
 * card line with it, and the line was refused as naming no thread of its own; 20 threads of the
 * same kind stood on the user's data, 18 of them joined to a thread still open.
 *
 * So once after every start those pointers are read, and each id missing on the thread it joined
 * is written there (threads-model.ts keepMergedIds, under that task's lock). It writes nothing
 * once the ids are kept, and nothing for a merge made since (it keeps its own). A merge inside
 * one task before 2026-11-27 left no pointer at all and cannot be found again. A closed pointer is
 * deleted after its week, so from then on the pass only reads (review 2026-11-29: it can go once
 * no install still holds such pointers).
 *
 * 2026-12-24: it also writes the title of each merged thread whose record is still here onto the
 * thread it joined (OrgThread.wasBy), for the merges made before a merge kept it: the record goes
 * after its week, and he looks for the matter by that title (search/thread-docs.ts).
 */
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { log } from '../../logging/index.js';
import { keepMergedIds, type MergedId } from './threads-model.js';

/** How long after the start the pointers are read: the start's own work goes first. */
const AFTER_START_MS = 30_000;

/**
 * Each pointer's id written on the thread it joined, per task holding one. Never throws; writes
 * nothing once a leader switch's stop began (homeWritesStopped), the next start does it.
 */
export async function keepOldMergedIds(): Promise<{ tasks: number; added: number }> {
  // Threads off as a whole (the experiment threads): what is kept is left as it is.
  if (homeWritesStopped() || !(await import('./keeps-threads.js')).threadsOnNow()) return { tasks: 0, added: 0 };
  const store = await import('./threads-store.js');
  // Where each thread that is no longer on a node went: moved, merged there, or merged here.
  const went = new Map<string, { task: string; id: string }>();
  const merged: Array<{ task: string; id: string; was: NonNullable<MergedId['was']> }> = [];
  for (const node of await store.threadTaskIds()) {
    const file = await store.readThreads(node).catch(() => null);
    for (const t of file?.threads ?? []) {
      const [to, m] = [t.movedTo, t.mergedInto];
      if (to?.task && to.task !== node) went.set(`${node}/${t.id}`, { task: to.task, id: to.merged ?? t.id });
      else if (m) went.set(`${node}/${t.id}`, { task: m.task ?? node, id: m.id });
      else continue;
      const at = m ?? (to?.merged ? to : undefined);
      if (at) merged.push({ task: node, id: t.id, was: { by: at.by, at: at.at, title: t.title } });
    }
  }
  const joined = new Map<string, MergedId[]>();
  for (const { task, id, was } of merged) {
    // To the thread as it is now, through every move and merge since.
    const seen = new Set<string>();
    let end = { task, id };
    for (let next = went.get(`${task}/${id}`); next && !seen.has(`${next.task}/${next.id}`); next = went.get(`${next.task}/${next.id}`)) { seen.add(`${next.task}/${next.id}`); end = next; }
    if (end.id !== id) joined.set(end.task, [...(joined.get(end.task) ?? []), { id, into: end.id, was }]);
  }
  let tasks = 0;
  let added = 0;
  for (const [taskId, list] of joined) {
    if (homeWritesStopped()) break;
    try {
      // Read first: a task whose ids are all kept takes no lock and no write.
      if (!keepMergedIds(await store.readThreads(taskId), list).added.length) continue;
      const kept = await store.keepMergedIdsOn(taskId, list);
      if (!kept.length) continue;
      tasks += 1;
      added += kept.length;
      log.task.info('org threads: old merged ids kept', { taskId, kept });
    } catch (err) {
      log.task.warn('org threads: old merged ids not kept', { taskId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { tasks, added };
}

/** Once, a while after the server started. */
export function startKeepMergedIds(): { stop: () => void } {
  const timer = setTimeout(() => { void keepOldMergedIds().catch(() => undefined); }, AFTER_START_MS);
  timer.unref?.();
  return { stop: () => clearTimeout(timer) };
}
