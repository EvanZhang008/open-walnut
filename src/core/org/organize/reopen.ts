/**
 * Organize, taking a close back (the result panel's Reopen and "Undo all"): a thread is reopened only
 * while the close that stands on it is the one that Organize run made.
 *
 * Why the server checks: the page read its list a moment ago. He closes the thread himself on his
 * phone, and a press of "Undo all" on the page, whose list does not hold that close yet, would open
 * the thread again against his own close. So the page names the close it means by its time (the
 * `at` each `closed` row of the close action's result carries), and the check and the reopen are ONE
 * write under the node's lock: closed by Organize (`settled: 'organize'`) at exactly that time, else
 * nothing is written and the answer says what the thread is now (closed-words.ts NOT_ORGANIZE_NOW).
 *
 * The reopen itself is the one every reopen is: threads-model.ts updateThread with `reopen`, the
 * write the thread PATCH's `{ reopen: true }` makes under its own lock (thread-closed-by.ts reopened).
 * It goes through the write every Organize action goes through (guards.ts guardedWrite), so the
 * three rules hold for it too: a reopen marks nothing seen.
 * A thread is named as the caller named it, never followed through a merge: a thread merged away
 * since is `merged`, not the thread it went into.
 */
import { log } from '../../../logging/index.js';
import { closedBy } from '../thread-closed-by.js';
import { updateThread, type OrgThread, type ThreadWriter } from '../threads-model.js';
import type { NotOrganizeNow } from './closed-words.js';
import { guardedWrite } from './guards.js';

type CloseRead = Pick<OrgThread, 'closed' | 'movedTo' | 'mergedInto'>;

/**
 * What `t` is now instead of closed by the Organize run that closed it at `at`; null while that close
 * still stands. Two times are the same close when they name the same moment. Pure.
 */
export function organizeCloseNow(t: CloseRead, at: string): NotOrganizeNow | null {
  if (t.mergedInto) return 'merged';
  if (t.movedTo) return 'moved';
  if (!t.closed) return 'open';
  if (t.closed.by === 'agent' && t.closed.settled === 'organize') return Date.parse(t.closed.at) === Date.parse(at) ? null : 'organize';
  const by = closedBy(t);
  return by === 'him' ? 'him' : by === 'walnut' ? 'walnut' : 'session';
}

/** A reopen's answer: the thread, open again; or what it is now, nothing written; or no such thread on the node. */
export type OrganizeReopen = { thread: OrgThread } | { now: NotOrganizeNow; title: string } | { missing: true };

/**
 * Reopen `threadId` of `node` when it is still closed by Organize at `at`. The check and the reopen
 * are one write under the node's lock. `by`: who asked (the reopened thread records it).
 */
export async function reopenOrganizeClose(node: string, threadId: string, at: string, by: ThreadWriter): Promise<OrganizeReopen> {
  const out = await guardedWrite<OrganizeReopen>(node, { now: Date.now() }, (cur) => {
    const t = cur.threads.find((x) => x.id === threadId);
    // No record of its own: a thread that took it in by a merge names it (`was`), else it is not on this node.
    if (!t) return { file: cur, out: cur.threads.some((x) => Array.isArray(x.was) && x.was.includes(threadId)) ? { now: 'merged', title: '' } : { missing: true } };
    const now = organizeCloseNow(t, at);
    if (now) return { file: cur, out: { now, title: t.title } };
    const r = updateThread(cur, threadId, { reopen: true }, by, new Date().toISOString());
    return { file: r.file, out: { thread: r.thread }, changed: { kind: 'updated' as const, threadId } };
  });
  if ('thread' in out) log.task.info('organize: a close taken back', { taskId: node, threadId, by });
  return out;
}
