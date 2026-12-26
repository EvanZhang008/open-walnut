/**
 * Whether a card draws its own field at its end (thread-card-field.tsx, PoppedThreadCard.tsx). A card that waits on his
 * decision has none: his own answer is the last of the decision's options, in its box (2026-12-26, the user: a decision is a
 * few options "and the last one is for me to write"; the two fields were two ways to do one thing). None while the decision he
 * answered stands on the card either, so nothing under his press moves: its Reply takes more words.
 *
 * It stays drawn beside a question that came while he used it: words in it, his caret, or a send of it still on its way. One
 * the server had taken by then is no use of it (2026-12-26: he sent, the agent answered with a question, and two fields stood there).
 */
import { useContext, useRef } from 'react';
import { answersDecision } from './ack-stay';
import { useAckStaysList, useAckStaysOf } from './ack-stay-store';
import { cardFieldHolds } from './card-field-lock';
import type { OpenDecision } from './card-field-target';
import type { SentInPlace } from './sent-in-place';
import { cardDraftKey } from './thread-box-draft';
import { decidedStands } from './thread-decided';
import { ThreadCardId } from './useLeaveCard';

/** Whether the decision he answered stands on the card: greyed by his answer, or its picture once the thread is past it. */
export function useAnsweredStands(threadId: string): boolean {
  const stays = useAckStaysList(), card = useContext(ThreadCardId);
  const stay = useAckStaysOf((m) => { const s = m.stays.get(threadId); return !s ? null : answersDecision(s) && !s.gone ? 'answered' : 'held'; });
  return stay === 'answered' || (stay === 'held' && decidedStands(stays, card));
}

/** `asked`: what the card asks him now, null: nothing. `sent`: what he sent that stands on it (card-field-slot.ts). */
export function useFootField(threadId: string, sent: readonly SentInPlace[], asked: OpenDecision | null): boolean {
  const away = useAnsweredStands(threadId) || !!asked;
  // Read once, as the decision comes: nothing he does after that takes the field from under him, or brings it.
  const keeps = useRef<boolean | null>(null);
  if (!away) keeps.current = null;
  else if (keeps.current === null) keeps.current = cardFieldHolds(threadId, asked) || sent.some((s) => (s.from === 'foot' || s.from === 'line') && s.state === 'waiting') || document.activeElement?.getAttribute('data-draft-key') === cardDraftKey(threadId);
  return !away || keeps.current === true;
}
