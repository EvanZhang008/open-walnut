/**
 * A thread a session opened on its host while the leader was away: the host gave it an id then
 * (providers/offline-host-core.ts threadMarks), the session wrote on it by that id, and the drain's
 * replay opens it here under that id (offline-merge/held-replay-mark.ts), so those writes land on it.
 * No other caller can name an id: it is read from the drain's own mark, never from the request.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { isAskThread } from './ask-thread-mark.js';
import type { OrgThread } from './thread-types.js';

/**
 * What the open running now does with that id. `id`: open under it. `made`: this very replay opened it
 * before (a drain cut off between the write and its ack), so nothing is opened. Neither: a live call, or
 * an id another thread has, which gets one of the store's own.
 */
export async function awayOpenOf(taskId: string, opId: unknown, sid: string | undefined): Promise<{ id?: string; made?: OrgThread }> {
  const { heldThreadIdOf } = await import('../offline-merge/held-replay-mark.js');
  const id = heldThreadIdOf(opId, sid);
  if (!id) return {};
  const { threadHolder } = await import('./threads-store.js');
  const there = await threadHolder(taskId, id);
  if (!there) return { id };
  // One Walnut opened for a task's own question (openingUnder) names no session as its opener: it is this task's by its place.
  return there.thread.opener?.sid === sid || (isAskThread(there.thread) && there.node === taskId) ? { made: there.thread } : {};
}

const underId = new AsyncLocalStorage<string>();

/**
 * Run `fn`, an open of a task with Threads off: its question goes through the report door, and Walnut
 * opens the thread for it from there (threads-store.ts openAskThreadIn), under `id` when the host gave one.
 */
export function openingUnder<T>(id: string | undefined, fn: () => Promise<T>): Promise<T> {
  return id ? underId.run(id, fn) : fn();
}

/** The id the thread opened for the question under way gets, or undefined: one of the store's own. */
export const idToOpenUnder = (): string | undefined => underId.getStore();
