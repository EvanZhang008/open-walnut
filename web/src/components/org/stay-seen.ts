/**
 * What his choice or reply on a card's decision reads beside the decision itself: nothing. His press reads
 * the one thing he pressed, so every other box of the card he has not read keeps its own Acknowledge and
 * stays unread, the ones that stood there as he began to type too: the card greys whole only when nothing
 * else on it is his (useAckStay.tsx hold). So the page names no other box with his press (none: []), and
 * the server reads the decision's box alone (src/core/org/choice-reads-seen.ts with an empty list:
 * choice-reads.ts choiceReadOn). Undefined outside a list that holds its cards (threads_ack_stays off):
 * the server then reads as it did.
 * Before, it named every box the card drew with its own Acknowledge as he began his words (words-begun.ts
 * cardAsBegun), and his answer read them all and greyed the card whole over answers he had not read.
 */
import { useContext } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { AckStayDrawnOfContext } from './useAckStay';
import type { AckSeen } from './thread-left';

const NONE: AckSeen[] = [];

/** The read of what his press on the decision of card `threadId` names beside it, called at his press: none (not known outside a holding list: undefined). */
export function useSeenAtPress(threadId: string): (draft?: string) => AckSeen[] | undefined {
  const drawnOf = useContext(AckStayDrawnOfContext);
  return useLeanCallback((_draft?: string): AckSeen[] | undefined => (drawnOf?.(threadId) ? NONE : undefined), [drawnOf, threadId]);
}
