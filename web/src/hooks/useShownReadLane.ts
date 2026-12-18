import { useEffect, useRef } from 'react';
import { fetchLaneRaised, type FetchLane } from '@/api/client';
import { isShown, useShownSignal, whileShown, type ShownSource } from '@/contexts/RouteShownContext';
import { useCommittedRef } from './useCommittedRef';

/**
 * A read's claim to the connection kept for what the person waits on (api/client.ts
 * INTERACTIVE_RESERVED), following whether its page is on show. `lane()` makes the claim of a read
 * starting now: interactive while shown, shared otherwise. The newest claim still waiting when the
 * page comes on show is raised, so a chat that mounts a moment before its page shows (opened from
 * another route) does not wait out the shared queue for it. Raising a read already sent is a no-op.
 *
 * `shown` is a value its caller draws for, or the page's signal, watched without a draw: a chat
 * panel passes the signal, so Home going away and coming back does not run its body.
 *
 * `key` names what the reads are for (the panel's session): a claim made for another key is never
 * raised, so when the session and the page's show change in one commit the old session's claim
 * stays shared (the raise acts after that commit, by when this watches for the new key).
 */
export function useShownReadLane(shown: ShownSource, key: string): () => FetchLane {
  const signal = useShownSignal(shown);
  const signalRef = useCommittedRef(signal);
  const keyRef = useCommittedRef(key);
  const latest = useRef<{ key: string; lane: FetchLane } | null>(null);
  useEffect(() => whileShown(signal, () => {
    const claim = latest.current;
    if (!claim || claim.key !== key || claim.lane.interactive) return;
    claim.lane.interactive = true;
    fetchLaneRaised();
  }, { afterCommit: true }), [signal, key]);
  const make = useRef(() => {
    const lane: FetchLane = { interactive: isShown(signalRef.current) };
    latest.current = { key: keyRef.current, lane };
    return lane;
  }).current;
  return make;
}
