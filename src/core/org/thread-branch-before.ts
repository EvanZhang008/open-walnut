/**
 * The parent a thread had before the one it has now, kept on it (`branchBefore`, thread-undoable.ts)
 * so the Undo of a move puts it back there and not only out. Read off each write of a node's threads
 * (threads-store.ts mutateThreads), so every writer of a parent is covered: an op, a reply's line,
 * Walnut's own grouping, a split. A thread that only follows its parent (a merge, a cycle undone) keeps
 * the time it was put there, so it is no move; an Undo brings the old time back, so it is none either.
 * Pure.
 */
import type { ThreadBranchOf } from './thread-layers-view.js';
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';

/** `after` with the parents its write changed remembered; the same object when none did. */
export function withBranchBefore(before: Pick<ThreadsFile, 'threads'>, after: ThreadsFile): ThreadsFile {
  if (!before.threads.some((t) => t.branchOf || t.branchBefore)) return after;
  const old = new Map(before.threads.map((t) => [t.id, t] as const));
  let changed = false;
  const threads = after.threads.map((t): OrgThread => {
    const was = old.get(t.id);
    if (!was || was === t || was.branchOf?.id === t.branchOf?.id) return t;
    if (was.branchOf && t.branchOf && t.branchOf.at > was.branchOf.at) {
      changed = true;
      return { ...t, branchBefore: { to: t.branchOf.id, was: was.branchOf } };
    }
    // Said by the write itself (takenOut), or of a parent it no longer has.
    if (!t.branchBefore || t.branchBefore !== was.branchBefore) return t;
    changed = true;
    const { branchBefore: _old, ...rest } = t;
    return rest;
  });
  return changed ? { ...after, threads } : after;
}

/** The thread an agent took out from under `was`, which names who did it: a thread under no parent keeps no other word of it. */
export function takenOut(file: ThreadsFile, id: string, was: ThreadBranchOf, by: ThreadWriter, at: string): ThreadsFile {
  return { ...file, threads: file.threads.map((t) => (t.id === id && !t.branchOf ? { ...t, branchBefore: { to: '', was, by, at } } : t)) };
}
