/**
 * Told after every write of a node's threads, whatever door wrote it: the one threads write
 * (threads-store.ts mutateThreads) calls noteThreadsWritten once its write is stored. Not every write
 * emits `org-threads:changed` (a mark that changes no card does not), and a write that changes no
 * card can still change what a thread says (the requests layer files a reply it held), so a reader
 * that must see every change of the words (the search index, search/thread-index.ts) listens here.
 * A listener only takes note: it never throws into the write and never waits on it.
 * Guard: tests/core/search/thread-index-guard.test.ts.
 */
type Listener = (taskId: string) => void;

const listeners = new Set<Listener>();

export function onThreadsWritten(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function noteThreadsWritten(taskId: string): void {
  for (const listener of listeners) {
    try { listener(taskId); } catch { /* a listener never fails the write */ }
  }
}

/**
 * The cards writes changed, by node, until the search index took them (takeUnseenWritten). It looks for closed cards past their week among
 * them (threads-week.ts): it reads no such card again by itself, for what one says changes no more but by a write that names it, or a repair.
 */
const unseen = new Map<string, Set<string>>();
export function noteUnseenWritten(taskId: string, ids: Iterable<string>): void {
  const its = unseen.get(taskId) ?? new Set<string>();
  for (const id of ids) its.add(id);
  if (its.size) unseen.set(taskId, its);
}
export function takeUnseenWritten(taskId: string): ReadonlySet<string> {
  const its = unseen.get(taskId) ?? new Set<string>();
  unseen.delete(taskId);
  return its;
}
