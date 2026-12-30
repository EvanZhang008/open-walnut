/**
 * Whether a card draws its own field at its end (thread-card-field.tsx, PoppedThreadCard.tsx). A card that waits on his
 * decision has none: his own answer is the last of the decision's options, in its box (since 2026-12-26;
 * before that the two fields were two ways to do one thing). None while the decision he
 * answered stands on the card either, so nothing under his press moves: its Reply takes more words.
 *
 * It stays drawn beside a question that came while he used it: words in it, his caret, or a send of it still on its way. One
 * the server had taken by then is no use of it (2026-12-26: he sent, the agent answered with a question, and two fields stood there).
 *
 * Nor has a card whose last Request has the field that says the same (open-reply.tsx), for the newest message: the two stood one under
 * the other. Words kept in the card's own field are in sight there till they are sent.
 */
import { useContext, useRef, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { answersDecision } from './ack-stay';
import { useAckStaysList, useAckStaysOf } from './ack-stay-store';
import type { OrgThreadMessage } from '@/api/org-threads';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { cardFieldHolds } from './card-field-lock';
import type { OpenDecision } from './card-field-target';
import { useAtEnd, type CardFieldSlot } from './card-field-slot';
import type { SentInPlace } from './sent-in-place';
import { replyBoxOf, type CardBoxes } from './thread-card-boxes-model';
import { cardDraftKey } from './thread-box-draft';
import { decidedStands } from './thread-decided';
import { ThreadCardId } from './useLeaveCard';

/** Whether the decision he answered stands on the card: greyed by his answer, or its picture once the thread is past it. */
export function useAnsweredStands(threadId: string): boolean {
  const stays = useAckStaysList(), card = useContext(ThreadCardId);
  const stay = useAckStaysOf((m) => { const s = m.stays.get(threadId); return !s ? null : answersDecision(s) && !s.gone ? 'answered' : 'held'; });
  return stay === 'answered' || (stay === 'held' && decidedStands(stays, card));
}

/** The Reply at the card's end (`atEnd`: its box) is for the message the card's own field answers: the newest that takes words, or, with none, the card's last. Pure. */
export const saysSame = (atEnd: string | null, open: CardBoxes<OrgThreadMessage>['open']): boolean => atEnd !== null && (replyBoxOf({ open })?.key ?? atEnd) === atEnd;

/** `asked`: what the card asks him now, null: nothing. `sent`: what he sent that stands on it (card-field-slot.ts). `twice`: saysSame. */
export function useFootField(threadId: string, sent: readonly SentInPlace[], asked: OpenDecision | null, twice = false): boolean {
  const away = useAnsweredStands(threadId) || !!asked;
  const uses = () => cardFieldHolds(threadId, asked) || sent.some((s) => (s.from === 'foot' || s.from === 'line') && s.state === 'waiting') || document.activeElement?.getAttribute('data-draft-key') === cardDraftKey(threadId);
  // Read once, as the decision comes: nothing he does after that takes the field from under him, or brings it.
  const keeps = useRef<boolean | null>(null);
  if (!away) keeps.current = null;
  else if (keeps.current === null) keeps.current = uses();
  // The same as the last Request's field comes to stand over it; words that come to wait in it later (another window's) bring it.
  const words = useSyncExternalStore(onDraftKeys, () => draftHolds(cardDraftKey(threadId))), own = useRef<boolean | null>(null);
  if (!twice) own.current = null;
  else if (own.current === null || words) own.current = words || uses();
  return away ? keeps.current === true : !twice || own.current === true;
}

/** A card's end, drawn after its boxes: `own`, it draws a field of its own there; `atLast`, the last Request's field says the same. `open`: its boxes as drawn. */
export function CardEndField({ slot, open, threadId, sent, asked, children }: { slot: CardFieldSlot; open: () => CardBoxes<OrgThreadMessage>['open']; threadId: string; sent: readonly SentInPlace[]; asked: OpenDecision | null; children: (own: boolean, atLast: boolean) => ReactNode }): ReactElement {
  const atLast = saysSame(useAtEnd(slot), open());
  return children(useFootField(threadId, sent, asked, atLast), atLast) as ReactElement;
}
