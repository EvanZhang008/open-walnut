/**
 * A boxed card's body when it waits on his decision (threads_card_boxes; OrgThreads.tsx ThreadCard):
 * its boxes with the decision as one box among them (thread-decision-box.tsx), for each decision
 * body kind of the node's own cards. What each kind puts in the box:
 *
 *   held    his task's ask, its item in: the ask card's question (AskCard, unless the title says
 *           it), the decision's description (heldDecisionOf), the ask's own answer (its options and
 *           field, OrgInlineAnswer); in the card's foot, outside the box, the ask's own Snooze (it puts
 *           the ask aside everywhere it shows), the list's tools, and the card's Watch eye and menu
 *   behind  his task's ask, its item a step behind: the question unless the title says it, the
 *           description, the thread's options and the decision's own field (DecisionChoices)
 *   needs   the thread's own decision: its question unless the title says it, its description (the
 *           box's own words, boxesOfCard), its options and the decision's own field
 *   letter  a decision letter: its question unless the title says it, the letter's buttons and field
 *   choice  a Board choice: its question unless the title says it, the choice's buttons and field
 *
 * With the head naming the thread (threads_conversation_status, `head`), "the title says it" means the
 * title is that question (thread-tldr.ts questionSaysTitle). The head's line never stands
 * in for the question: it is one plain line cut short, the question is drawn whole with its links.
 *
 * A boxed card that asks no decision (kind null) draws its boxes alone, through the same door: every
 * kind draws the boxes at one place in one tree, so a change of kind keeps each box. The card's one
 * own reply field (threads_box_input, thread-card-field.tsx) is drawn there too, right after the boxes, while
 * the card asks him nothing; every kind has its own field, the last of its options (card-field-slot.ts).
 *
 * A box with neither question nor description takes the card's summary as its words (C4,
 * boxesWithDecision); words that only repeat the title or the decision's question are no box and no
 * description, on every kind (P8, repeatsTitle). Every kind but `held` has its tools in the card's own foot (NeedsAnswer).
 */
import { useMemo, type ReactNode } from 'react';
import type { ActionItem } from '@open-walnut/user-status';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { AgentText } from '@/components/common/AgentText';
import { useAskCardParts } from '@/components/actions/ActionNeeded';
import { LeftToo } from '@/components/actions/AskCard';
import { AnswerThread } from './answer-card';
import type { AnswerSettle } from './OrgInlineAnswer';
import type { CardLeave } from './useLeaveCard';
import { useLightCard } from './light-card';
import type { OrgThreadsState } from './useOrgThreads';
import { DecisionChoices, type OnFollowUp } from './thread-card-answer';
import { ThreadCardBoxes } from './thread-card-boxes';
import { boxesWithDecision, repeatsTitle, type CardBoxes } from './thread-card-boxes-model';
import type { DecisionParts } from './thread-decision-box';
import { asAsked, boxQuestionOf, isBoxless, keptQuestionOf, leftWith } from './kept-question';
import { wholeQuestion, type HeldDecision } from './thread-decision-words';
import { questionSaysTitle, sameWords } from './thread-tldr';
import { ThreadLetterAnswer, useAnswersLetter } from './ThreadLetterAnswer';
import { ThreadChoiceAnswer } from './ThreadChoiceAnswer';
import { threadSummarySource } from './thread-text-source';
import { AnswerFieldsContext, useAnswerFields } from './answer-fields';
import { AskedContext, CardFieldSlotContext, type CardFieldSlot } from './card-field-slot';
import { decisionOf } from './card-field-target';
import type { HeldRow } from './answer-held';
import { waitsWords } from './WaitsKey';

/** The decision body kinds of a boxed card (the guard enumerates them: tests/web/thread-decision-body-guard.test.ts). */
export const DECISION_KINDS = ['held', 'behind', 'needs', 'letter', 'choice'] as const;
export type DecisionKind = typeof DECISION_KINDS[number];

/**
 * Which decision body a boxed card draws, null when it asks none: his task's ask while its item is in
 * (`item`), a letter's buttons, a Board choice's, his task's ask a step behind its item, else the
 * thread's own decision; none on one whose questions each stand in their Request (question-seats.ts). One rule for the card and for its decision drawn by itself (ThreadDecisionOnly). Pure.
 */
export function decisionKindOf(a: { t: Pick<OrgThread, 'closed' | 'askedIn' | 'state'>; held: boolean; item: boolean; oneCard: boolean; letter: boolean; choice: boolean }): DecisionKind | null {
  const needs = (a.oneCard || a.held) && !a.t.closed && !a.t.askedIn && a.t.state === 'needs' && !isBoxless(a.t);
  return a.item ? 'held' : a.oneCard && a.letter ? 'letter' : a.choice ? 'choice' : a.held && needs ? 'behind' : needs ? 'needs' : null;
}

/** The card's boxes as ThreadCardBoxes takes them, but the decision's parts (given here). */
type BoxesProps = Omit<Parameters<typeof ThreadCardBoxes>[0], 'decision' | 'boxes'>;

export function CardDecisionBoxes({ kind: put, t: given, owner, boxes, heldItem, heldWords, leave, onFollowUp, state, askSlot, box, head, threadTools, field, slot = null, saidAbove }: {
  /** Its decision body kind; null: a boxed card that asks no decision, its boxes alone. */
  kind: DecisionKind | null; t: OrgThread; owner: Task | undefined; boxes: CardBoxes<OrgThreadMessage>;
  /** The held ask's item (kind `held`). */
  heldItem?: ActionItem;
  /** The held decision's words (kinds `held` and `behind`). */
  heldWords?: HeldDecision | null;
  leave: CardLeave; onFollowUp: OnFollowUp; state: OrgThreadsState;
  /** The list's own answer and tools for a held ask (the lead's Tasks page). */
  askSlot?: { onAnswer?: (id: string, said?: string) => AnswerSettle; tools?: ReactNode; /** The item as it is answered by itself, on no thread: its task asks something else since (ThreadAskCard.tsx). */ alone?: ActionItem };
  box: BoxesProps;
  /** The card head names the thread, its title and its line (threads_conversation_status): a question its title says by whole words is not drawn again. */
  head?: boolean;
  /** Words the card around it draws: a question they hold is not drawn again (a chat card's own reply). */
  saidAbove?: string | null | undefined;
  /** The card's own tools beside a held ask's Snooze (the Watch eye, the menu: ThreadTools without its Snooze), so its foot is every card's (review P3). */
  threadTools?: ReactNode;
  /** The card's one reply field (thread-card-field.tsx CardField), drawn after the boxes, before the foot. */
  field?: ReactNode;
  /** Its slot (card-field-slot.ts): what a decision's own field and the card's tell each other. */
  slot?: CardFieldSlot | null;
}) {
  // A question it keeps open while the agent is at work again is asked as any other (kept-question.ts).
  const t = asAsked(given);
  // Its letter waits for nothing any more: the question is answered in the card's own field, like any other.
  const light = useLightCard(), byLetter = useAnswersLetter(given), kind = put === 'letter' && !byLetter ? 'needs' : put;
  const fields = useAnswerFields(true);
  const boxKey = boxes.decision?.key, asks = useMemo(() => (kind ? { id: t.id, asked: decisionOf(t), box: boxKey, ask: t.heldAsk?.id ?? t.askId } : null), [kind, t, boxKey]);
  const source = threadSummarySource(t);
  const words = (text: string) => <AgentText compact inline {...source} text={text} shortLinks testId="org-thread-decision-ask" />;
  // The held decision's description (the node's reply, whole), once: drawn as a box's answer is.
  const heldDesc = heldWords?.detail?.trim() ? heldWords.detail : undefined;
  // The decision box never says nothing of what it decides (C4): with no question and no words, the summary.
  // What the card already says: its title and the decision's question (P8).
  const said = { title: t.title, question: t.heldAsk?.ask ?? (keptQuestionOf(t)?.unasked ? undefined : t.ask) };
  const held = t.heldAsk;
  // The question is the card's title (thread-tldr.ts questionSaysTitle): no question line.
  const repeats = (q: string | null | undefined): boolean => !!head && questionSaysTitle(q, t.title);
  const shown = heldItem?.summary ?? held?.ask, whole = shown === undefined ? undefined : wholeQuestion(heldItem, shown);
  const heldAbove = !!heldWords?.questionInTitle || repeats(whole);
  // The held ask's own parts (its question, answer row, status and Snooze), from its ask card's
  // state, held here for every kind: the boxes are drawn by the one draw() below whatever the kind,
  // so a change of the task's state (its ask in, a step behind, answered) keeps every box and its
  // field, his focus and his words in it (2026-12-17: the held kind drew them inside AskCard, the
  // others beside it, and each flip mounted every box field anew).
  const ask = useAskCardParts(kind === 'held' && heldItem && owner && held ? {
    task: owner, item: askSlot?.alone ?? heldItem, ...(askSlot?.alone ? {} : { thread: t }), background: null, greys: leave.greys,
    onAnswer: (id, said, drewTo, pressed) => { const gone = leave.answer(said, drewTo, pressed); const settle = askSlot?.onAnswer?.(id, said); return (f) => { gone(f); settle?.(f); }; },
    ...(heldAbove ? { questionAbove: true } : {}), ...(askSlot?.tools ? { tools: askSlot.tools } : {}),
  } : null);
  // The one door to the boxes, for every kind: the decision's parts when it asks one, the foot after them.
  const askedAbove = sameWords(saidAbove, said.question);
  const trimmed = ({ description, question, ...rest }: DecisionParts): DecisionParts => ({ ...rest, ...(question && !askedAbove ? { question } : {}), ...(description && !repeatsTitle(description, said) ? { description } : {}) });
  // What else a close left him, beside the question of its report, which is this card's own by now and no held ask (ActionNeeded.tsx draws it for that one).
  const left = kind && kind !== 'held' ? leftWith(t, owner?.user_status?.actions) : [];
  const { waitsToo } = given as HeldRow;
  const draw = (drawn?: DecisionParts, foot?: ReactNode) => {
    const parts = drawn && { ...(left.length ? { whileWaits: <LeftToo also={left} /> } : {}), ...trimmed(drawn) };
    // Drawn as it was while he writes on it, it says that another question of the thread waits (answer-held.ts). Above a chat the bar does.
    if (parts && waitsToo) parts.whileWaits = <>{parts.whileWaits}<div className="ask-card-status is-left-too" data-testid="decision-waits-too">{waitsWords(waitsToo)}</div></>;
    return (
      <AnswerFieldsContext.Provider value={fields}>
      <CardFieldSlotContext.Provider value={slot}>
      <AskedContext.Provider value={asks}>
      <AnswerThread.Provider value={t}>
        <ThreadCardBoxes {...box} boxes={parts ? boxesWithDecision(boxes, parts, said) : boxes} {...(parts ? { decision: parts } : {})} />
        {field}
        {foot}
      </AnswerThread.Provider>
      </AskedContext.Provider>
      </CardFieldSlotContext.Provider>
      </AnswerFieldsContext.Provider>
    );
  };
  const choices = <DecisionChoices t={t} onFollowUp={onFollowUp} state={state} field={{ owner }} />;
  // The thread's own question, where its title does not say it.
  const asked = boxQuestionOf(t);
  const ownQuestion = asked && !repeats(asked) ? words(asked) : undefined;
  if (ask && held) {
    return draw(
      { question: !heldAbove && whole && whole !== shown ? words(whole) : ask.question, ...(heldDesc ? { description: heldDesc } : {}), controls: ask.controls, ...(ask.stayInField ? { stayInField: true as const } : {}), status: ask.status, whileWaits: ask.whileWaits, data: { ...ask.data, 'data-ask-id': held.id } },
      // The lighter card's menu puts the thread aside, and its ask with it (core/org/ask-threads.ts): only what the list gives the card stands here.
      (light ? askSlot?.tools : ask.tools || threadTools) ? <div className="ask-card-answer org-thread-actions org-thread-held-foot" data-testid="org-thread-held-foot"><span className="ask-card-tools">{light ? askSlot?.tools : <>{ask.tools}{threadTools}</>}</span></div> : null,
    );
  }
  if (kind === 'behind' && held) {
    return draw({ question: heldAbove ? undefined : words(whole ?? held.ask), ...(heldDesc ? { description: heldDesc } : {}), controls: choices, stayInField: true, data: { 'data-ask-id': held.id } });
  }
  if (kind === 'letter') return draw({ question: ownQuestion, controls: <ThreadLetterAnswer t={t} leave={leave} />, stayInField: true });
  if (kind === 'choice') return draw({ question: ownQuestion, controls: <ThreadChoiceAnswer t={t} leave={leave} />, stayInField: true });
  if (!kind) return draw();
  // His choice held greyed: the stay's word stands where the decision's field was (stay-said.tsx HeldField).
  return draw({ question: ownQuestion, controls: choices, stayInField: true });
}
