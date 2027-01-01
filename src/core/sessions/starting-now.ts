/**
 * The existing tasks this server is starting right now, from the press until its session is asked for: before
 * that a start leaves no word in any store. A move of such a task waits for its session (transfer/move-unstarted.ts),
 * and the companion hears that it is not free to start (replication/copy-behind.ts).
 */
import { refNamesId } from '../../lib/id-ref.js';

/** As each start was given its task: an id, or a prefix of one. */
const starting = new Map<string, number>();
const listeners = new Set<() => void>();

/** A start of `ref` begins. Returns its end. */
export function noteStarting(ref: string): () => void {
  starting.set(ref, (starting.get(ref) ?? 0) + 1);
  for (const cb of listeners) { try { cb(); } catch { /* a listener never stops a start */ } }
  return () => {
    const left = (starting.get(ref) ?? 0) - 1;
    if (left > 0) starting.set(ref, left); else starting.delete(ref);
  };
}

export const isQuickStarting = (taskId: string): boolean => startingNow().some((k) => refNamesId(k, taskId, false));
export const startingNow = (): string[] => [...starting.keys()];

export function onStarting(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
