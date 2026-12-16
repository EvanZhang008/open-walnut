/**
 * The one state a Threads list hands its cards, the same object across updates (thread-item-same.ts).
 * The list's state is made anew on every update (it carries the threads, and its writers close over
 * them), so a card handed it drew again for every other thread's change. This one keeps its identity
 * while the state has the same writers; each writer calls the list's state of the last commit, and
 * every value (`threads`, `error`, `catchUp`) reads that commit's, so a card that kept what it drew
 * acts on the list as it is now, never as it was when the card last drew. No card draws from a
 * value of it (its error and catch-up count are the list's own, read from the list's state).
 */
import { useMemo } from 'react';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import type { OrgThreadsState } from './org-threads-state';

/** What makes a new cards' state: which writers it has. */
function shapeOf(s: OrgThreadsState): string {
  return Object.keys(s).filter((k) => typeof (s as unknown as Record<string, unknown>)[k] === 'function').sort().join(' ');
}

export function useCardsState(state: OrgThreadsState): OrgThreadsState {
  const latest = useCommittedRef(state);
  const shape = shapeOf(state);
  return useMemo(() => {
    const now = () => latest.current as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(state)) {
      if (typeof v === 'function') out[k] = (...args: unknown[]) => (now()[k] as (...a: unknown[]) => unknown)(...args);
    }
    for (const k of ['threads', 'error', 'catchUp']) Object.defineProperty(out, k, { enumerable: true, get: () => now()[k] });
    return out as unknown as OrgThreadsState;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- made again only for a new shape; the rest is read at the call
  }, [shape]);
}
