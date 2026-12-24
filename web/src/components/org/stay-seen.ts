/**
 * What his card showed at his press, for the server to read with his choice or reply on its decision
 * (src/core/org/choice-reads-seen.ts): every box the card draws with its own Acknowledge, as its list
 * was last told (useAckStay.tsx AckStayDrawnOfContext), the same list "Acknowledge all" sends. Read at
 * the press, before the card greys: an answer that came after it is never in it. Undefined outside a
 * list that holds its cards (threads_ack_stays off): the server then reads as it did.
 */
import { useContext } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { AckStayDrawnOfContext } from './useAckStay';
import type { AckSeen } from './thread-left';
import { cardAsBegun } from './words-begun';

/**
 * The read of what the card `threadId` shows now, called at his press (none on it: []; not known: undefined);
 * `draft`: words he typed there read only what stood on it as he began them (words-begun.ts).
 */
export function useSeenAtPress(threadId: string): (draft?: string) => AckSeen[] | undefined {
  const drawnOf = useContext(AckStayDrawnOfContext);
  return useLeanCallback((draft?: string): AckSeen[] | undefined => {
    const drawn = drawnOf?.(threadId);
    return drawn && cardAsBegun(draft, drawn).map(({ id, at }) => ({ id, at }));
  }, [drawnOf, threadId]);
}
