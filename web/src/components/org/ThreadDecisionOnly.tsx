/**
 * A thread's decision by itself: the question, its choices and its field, for a card in the chat that
 * shows the thread's name and words already (sessions/chat-thread-card.tsx, through ThreadRefCard.tsx
 * `decisionOnly`). It is the thread card's own decision box in every kind (CardDecisionBoxes), given no
 * other box, so his choice reads nothing he cannot see here. Words the chat card says already (`said`)
 * are not said again, its question among them; any other words of the decision are, in place of the card's own where those asked it.
 */
import { useContext, useLayoutEffect, useMemo, useRef } from 'react';
import type { Task } from '@open-walnut/core';
import type { ActionItem } from '@open-walnut/user-status';
import { cardView } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { DecisionOnly } from '@/components/sessions/thread-refs-context';
import { useExperimental } from '@/hooks/useExperimental';
import { STAY_GREYED } from '@/utils/stay-live';
import { sameAsk } from './same-ask';
import { repeatsTitle } from './thread-card-boxes-model';
import { answersChoice } from './ThreadChoiceAnswer';
import { answersLetter } from './ThreadLetterAnswer';
import type { OnFollowUp } from './thread-follow-up-send';
import { CardDecisionBoxes, decisionKindOf, type DecisionKind } from './thread-card-decision';
import { askItemOf, useAskItem } from './answer-held';
import { asAsked } from './kept-question';
import { useCardBoxes } from './thread-card-boxes';
import { storedOfHeld, type CardBox } from './thread-card-boxes-model';
import { asksAlone } from './light-request';
import { heldDecisionOf, wholeQuestion } from './thread-decision-words';
import { useAckStaysFor, useAckStaysList } from './ack-stay-store';
import { askedUnder } from '../../../../src/core/org/kept-served';
import { decidedStands } from './thread-decided';
import { WordsAtEnd, sendsFrom, type BoxReplyTo } from './thread-box-reply';
import { useCardFieldSlot } from './card-field-slot';
import { standingOf } from './sent-in-place';
import { ThreadCardId, useLeaveCard } from './useLeaveCard';
import type { LightFootParts } from './thread-light-foot';
import type { OrgThreadsState } from './useOrgThreads';
import { asStored } from './request-stored-words';
import { ChangePickContext } from './decided-parts';
import { withMarked } from './ack-stay-draw';
import { withRepicks } from './pick-change';
import { UnpickContext } from './pick-undo';

const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/gu, ' ').trim();

/**
 * What the thread `t` asks him, as its card reads it: which decision body (`kind`; null: none), the
 * ask it holds with its item and words, and the thread its boxes are made of (`stored`: a card that
 * holds its task's ask draws the boxes of the thread as stored). One reading for this box and for the
 * Time view's conversations (thread-time-model.ts). Pure.
 */
export function decisionOf(t: OrgThread, a: { owner: Task | undefined; shared: ReadonlySet<string>; oneCard: boolean; askThreads: boolean; /** The ask's item as its card holds it (answer-held.ts useAskItem). */ item?: ActionItem | undefined }) {
  const asks = asAsked(t);
  const held = (a.oneCard || a.askThreads) && !t.closed && !t.askedIn ? t.heldAsk : undefined;
  const heldItem = held ? a.item ?? askItemOf(held.id, a.owner) : undefined;
  const kind = decisionKindOf({ t: asks, held: !!held, item: !!heldItem && !!a.owner, oneCard: a.oneCard, letter: answersLetter(asks), choice: !t.closed && answersChoice(asks) });
  const words = held ? heldDecisionOf(t, wholeQuestion(heldItem, held.ask), a.shared) : null;
  return { kind, held, heldItem, words, stored: held ? storedOfHeld(t, words?.boxReply ?? null) : t };
}

/** How boxesOfCard takes a decision of this kind. */
export const decidesAs = (kind: DecisionKind | null): boolean | 'after' => (kind ? (kind === 'needs' ? true : 'after') : false);

export function ThreadDecisionOnly({ t: live, owner, shared, state, onFollowUp, now, tasks, said, asked, onSays, answered, reply, beside, asksNone, foot, chatSid }: {
  /** The chat his words in those boxes are in, where no answer under them names one. */
  chatSid?: string | null | undefined;
  /** The lighter card's foot, where the item it is drawn in has one (thread-light-conversation.tsx). */
  foot?: LightFootParts | undefined;
  /** The other boxes of the Request it was asked in, which draws it (light-request.ts). None: the decision by itself. */
  beside?: ReadonlyArray<CardBox<OrgThreadMessage>> | undefined;
  /** These boxes ask nothing: what the thread asks or asked him stands in another item, and none of it is drawn in this one. */
  asksNone?: boolean;
  /** How his words go once he answered it: its Reply (the Time view, by conversation). None: the place has one of its own (a chat card). */
  reply?: BoxReplyTo | null;
  t: OrgThread; owner: Task | undefined; shared: ReadonlySet<string>; state: OrgThreadsState; onFollowUp: OnFollowUp;
  now: number; tasks: readonly Task[];
  /** This is the one he answered: what the thread asks since has a place of its own, and is not drawn in this one too. */
  answered?: boolean;
} & DecisionOnly) {
  const stay = useAckStaysFor(live.id).stays.get(live.id);
  // What he chose on stands as it asked him then: a list draws a greyed card's newest words, and a chat card is one
  // message, so a later one of its thread would put its own words under the old question.
  // Another option is still his pick by the thread as it is now (pick-change.ts).
  const pressed = !asksNone && stay?.whole && (stay.said || stay.gone) ? stay.row : null, t = useMemo(() => (pressed ? withMarked(withRepicks(pressed, live), live) : live), [pressed, live]);
  const leave = useLeaveCard(state, t.id);
  // What he sent here stands where he wrote it, an answer to a question beside the decision too, so no box of it says those words again, as on a card (sent-in-place.ts).
  const field = useCardFieldSlot(), to = useMemo(() => (reply ? { ...reply, standing: standingOf(field.sent, !!reply.stays) } : null), [reply, field.sent]);
  const oneCard = useExperimental('threads_one_card');
  const askThreads = useExperimental('ask_threads');
  const item = useAskItem(t, owner);
  const { kind: asksNow, held, heldItem, words, stored } = useMemo(() => decisionOf(t, { owner, shared, oneCard, askThreads, item }), [t, owner, shared, oneCard, askThreads, item]);
  const kind = asksNone || (answered && t === live) ? null : asksNow;
  const heldWords = useMemo(() => (words && flat(words.detail) === flat(said) ? { ...words, detail: '' } : words), [words, said]);
  const view = useMemo(() => cardView(stored, shared, { reply: true }), [stored, shared]);
  const card = useCardBoxes(stored, view, shared, decidesAs(kind), now);
  // With the words of its own message that no reply holds, as its card has them (request-stored-words.ts).
  const requests = useExperimental('threads_request_response');
  const all = useMemo(() => (requests ? asStored(card, t).boxes : card), [requests, card, t]);
  // The decision's box alone: his messages it answers are in the chat, and so are words the card says.
  const boxes = useMemo(() => {
    const open = beside ? [...beside] : [];
    if (asksNone || !all.decision) return { ...all, open, earlier: [] };
    const { text, ...rest } = beside ? asksAlone(all.decision) : all.decision;
    return { decision: { ...rest, messages: [], ...(text && flat(text) !== flat(said) ? { text } : {}) }, open, earlier: [] };
  }, [all, said, beside, asksNone]);
  // Greyed where it stands after his choice, as a card is (useAckStay.tsx).
  const greyed = !asksNone && !!stay?.whole;
  const chose = stay?.said ? stay.word : undefined, there = !!stay?.there, on = stay?.said ? askedUnder(stay.row)?.r.id : undefined;
  // The card's words asked this, and the thread says it in words written since (thread_update): said once, as it stands
  // now, since both versions of the one ask would make the card needlessly tall.
  const drawn = kind === 'held' || kind === 'behind' ? heldWords?.detail : boxes.decision?.text;
  const says = !!asked && !!drawn?.trim() && !repeatsTitle(drawn, { title: t.title, question: t.heldAsk?.ask ?? t.ask })
    && sameAsk(t, asked.row);
  useLayoutEffect(() => { onSays?.({ says, ...(chose ? { chose } : {}), ...(there ? { there } : {}), ...(on ? { on } : {}) }); return () => onSays?.({ says: false }); }, [says, chose, there, on, onSays]);
  // Messages with no question among them stand at the item's own edge (styles/thread-requests.css), and go on so when one comes.
  const plain = useRef(!kind && !!beside);
  // One he answered in this item stands where he answered it, though the thread asks nothing now (thread-decided.ts).
  const stands = decidedStands(useAckStaysList(), useContext(ThreadCardId)) && !!stay && !asksNone;
  if (!kind && !stands && !beside?.length) return null;
  // How his words go from here where the place gives no Reply of its own (a chat card): another option goes the same way.
  const own = reply || !onFollowUp ? null : { owner, ...sendsFrom(leave, t, (text, images, box, press) => onFollowUp(t.id, text, images, box, undefined, undefined, press)) };
  return (
    <ChangePickContext.Provider value={own?.pick ?? null}><UnpickContext.Provider value={own?.unpick ?? null}><div className="org-thread thread-decision-only" data-testid="thread-decision-only" {...(plain.current ? { 'data-plain': '' } : {})} {...(greyed ? STAY_GREYED : {})}>
      <CardDecisionBoxes kind={kind} t={t} owner={owner} boxes={boxes} {...(heldItem ? { heldItem } : {})} heldWords={heldWords} leave={leave} onFollowUp={onFollowUp} state={state} slot={to && field.slot}
        saidAbove={says ? drawn : said}
        // In a list each item is a part of its thread, and the list says which draws these.
        field={own && <WordsAtEnd t={t} asks={!!kind} boxes={null} to={own} />}
        box={{ t, now, state, leave, tasks, description: null, describedAbove: true, decides: !!kind || !beside, ...(chatSid ? { chatSid } : {}), unfolded: !!beside, decisionAlone: !beside, ...(foot ? { foot } : {}), ...(to ? { reply: to } : {}), ...(owner ? { node: owner.id } : {}) }} />
    </div></UnpickContext.Provider></ChangePickContext.Provider>
  );
}
