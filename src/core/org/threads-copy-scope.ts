/**
 * Reading Threads from a host's copy while the leader is away. A host replica keeps the threads of the
 * tasks that live on it (replication/kinds/threads-follower.ts). The one store of Threads stays the
 * leader's: outside this scope every read on a follower is as it was with no copy (threads-store.ts:
 * no nodes, no threads), so no sweep, push or status pass of this process ever acts on a copy. Only a
 * read made for a caller here (web/routes/threads-copy-read.ts) runs inside it, with the leader's own
 * route and view code.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ThreadsFile } from './thread-types.js';

export interface ThreadsCopySource {
  /** The nodes this host holds a copy of. */
  ids(): Promise<string[]>;
  /** A node's threads, the same object while nothing of it changed; null: no copy of it here. */
  file(taskId: string): Promise<ThreadsFile | null>;
  /** Moves whenever `file` would answer another object; null: no copy of it here. */
  version(taskId: string): Promise<string | null>;
}

const scope = new AsyncLocalStorage<ThreadsCopySource>();

/** Run `fn`, and all it awaits, with the copy as what the threads store reads. */
export function withThreadsCopy<T>(source: ThreadsCopySource, fn: () => T): T {
  return scope.run(source, fn);
}

/** The copy the read running now is made from, or undefined (every other read). */
export function threadsCopyNow(): ThreadsCopySource | undefined {
  return scope.getStore();
}
