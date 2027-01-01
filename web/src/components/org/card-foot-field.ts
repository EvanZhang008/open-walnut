/**
 * Whether a card draws its own field at its end (thread-card-field.tsx, PoppedThreadCard.tsx). A card that waits on a
 * decision has none: a free-text answer is the last of the decision's options, in its box, and a second field
 * would be another way to do the same thing. None while an answered decision
 * stands on the card either, so nothing under the pointer moves: its Reply takes more words.
 *
 * It stays drawn beside a question that comes while it is in use: words in it, the caret, or a send of it still on its way. A send
 * the server has already taken does not count as use: an agent's question in answer to it would otherwise leave two fields on the card.
 *
 * The card above a chat has a bounded room, and a field with the caret in it takes its part of that first: an empty one stood over the
 * question's options and pushed the question's own field out of sight. There the field stays beside a question only while it holds
 * something of his (words, a picture, a voice, letters an input method composes, a send on its way). Once it holds nothing it goes, and
 * his caret goes on in the question's own field, so what he types next answers what he sees.
 *
 * Nor has a card whose last Request has the field that says the same (open-reply.tsx), for the newest message: the two would stand one under
 * the other. Words kept in the card's own field are in sight there till they are sent.
 */
import { useContext, useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { answersDecision } from './ack-stay';
import { useAckStaysList, useAckStaysOf } from './ack-stay-store';
import type { OrgThreadMessage } from '@/api/org-threads';
import { ownsOpenMicPopover } from '@/components/common/MicPopover';
import { caretGoesOnIn, composesIn } from '@/utils/composer-caret-keep';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { cardFieldHolds } from './card-field-lock';
import type { OpenDecision } from './card-field-target';
import { useAtEnd, type CardFieldSlot } from './card-field-slot';
import { LOOK_MS } from './answer-held';
import { fieldEmpty } from './open-reply';
import type { SentInPlace } from './sent-in-place';
import { replyBoxOf, type CardBoxes } from './thread-card-boxes-model';
import { cardDraftKey } from './thread-box-draft';
import { CardTextFolds } from './thread-card-text';
import { decidedStands } from './thread-decided';
import { ThreadCardId } from './useLeaveCard';

/** Whether an answered decision stands on the card: greyed by the answer, or its picture once the thread is past it. */
export function useAnsweredStands(threadId: string): boolean {
  const stays = useAckStaysList(), card = useContext(ThreadCardId);
  const stay = useAckStaysOf((m) => { const s = m.stays.get(threadId); return !s ? null : answersDecision(s) && !s.gone ? 'answered' : 'held'; });
  return stay === 'answered' || (stay === 'held' && decidedStands(stays, card));
}

/** The Reply at the card's end (`atEnd`: its box) is for the message the card's own field answers: the newest that takes words, or, with none, the card's last. Pure. */
export const saysSame = (atEnd: string | null, open: CardBoxes<OrgThreadMessage>['open']): boolean => atEnd !== null && (replyBoxOf({ open })?.key ?? atEnd) === atEnd;

/** The card, and in it the field of the question it asks. */
const CARD = '[data-thread-id]', ANSWER = '.org-thread-box-choices textarea';
/** The field of the draft `key` in `card`. */
const fieldOf = (card: Element | null | undefined, key: string) => [...(card?.querySelectorAll<HTMLTextAreaElement>('textarea[data-draft-key]') ?? [])].find((f) => f.dataset.draftKey === key);
/** Something of his is in the field `f` that no draft says yet: a voice (also one that could not be written down), a picture on its way, a menu of it, letters an input method composes. */
function atWorkIn(f: HTMLTextAreaElement | undefined): boolean {
  const frame = f?.closest('.chat-input-box');
  return !!f && !!frame && (composesIn(f) || !fieldEmpty(frame) || ownsOpenMicPopover(frame));
}

/** `asked`: what the card asks now, null: nothing. `sent`: the sent messages that stand on it, `slot` its slot (card-field-slot.ts). `twice`: saysSame. */
export function useFootField(threadId: string, slot: CardFieldSlot, sent: readonly SentInPlace[], asked: OpenDecision | null, twice = false): boolean {
  const answered = useAnsweredStands(threadId), away = answered || !!asked, own = cardDraftKey(threadId);
  // A question waits in the bounded room over a chat.
  const bounded = useContext(CardTextFolds) && !!asked && !answered;
  const caretIn = () => document.activeElement?.getAttribute('data-draft-key') === own;
  const holds = () => cardFieldHolds(threadId, asked) || sent.some((s) => (s.from === 'foot' || s.from === 'line') && s.state === 'waiting') || atWorkIn(fieldOf(slot.ground.current?.closest(CARD), own));
  const uses = () => holds() || (!bounded && caretIn());
  // Read once, as the decision comes: no later action removes the field while it is in use, or brings it. In the bounded room it goes once it holds nothing.
  const keeps = useRef<boolean | null>(null), from = useRef<Element | null>(null);
  if (!away) keeps.current = null;
  else if (keeps.current === null || (bounded && keeps.current)) {
    keeps.current = uses();
    const card = bounded && !keeps.current && caretIn() ? slot.ground.current?.closest(CARD) : null;
    if (card?.contains(document.activeElement)) from.current = card;
  }
  // Before the paint, and before his next key.
  useLayoutEffect(() => {
    const card = from.current;
    from.current = null;
    const next = card?.querySelector<HTMLTextAreaElement>(ANSWER);
    if (next) caretGoesOnIn(next);
  });
  const [, look] = useReducer((n: number) => n + 1, 0), waits = bounded && keeps.current === true;
  useEffect(() => {
    if (!waits) return undefined;
    const id = setInterval(look, LOOK_MS);
    return () => clearInterval(id);
  }, [waits]);
  // The same as the last Request's field comes to stand over it; words that come to wait in it later (another window's) bring it.
  const words = useSyncExternalStore(onDraftKeys, () => draftHolds(own)), stands = useRef<boolean | null>(null);
  if (!twice) stands.current = null;
  else if (stands.current === null || words) stands.current = words || uses();
  return away ? keeps.current === true : !twice || stands.current === true;
}

/** A card's end, drawn after its boxes: `own`, it draws a field of its own there; `atLast`, the last Request's field says the same. `open`: its boxes as drawn. */
export function CardEndField({ slot, open, threadId, sent, asked, children }: { slot: CardFieldSlot; open: () => CardBoxes<OrgThreadMessage>['open']; threadId: string; sent: readonly SentInPlace[]; asked: OpenDecision | null; children: (own: boolean, atLast: boolean) => ReactNode }): ReactElement {
  const atLast = saysSame(useAtEnd(slot), open());
  return children(useFootField(threadId, slot, sent, asked, atLast), atLast) as ReactElement;
}
