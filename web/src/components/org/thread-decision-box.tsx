/**
 * The one box a decision is drawn in, so that a card drawn as boxes has no part outside a box, for
 * every decision body kind on every surface that draws its card as boxes (threads_card_boxes): a task's
 * ask the thread holds (with its item, or a step behind), the thread's own decision, a decision letter,
 * a Board choice; on the node's own cards (OrgThreads.tsx) and a thread of a task below
 * (PoppedThreadCard.tsx). One box holding, in this order: the question when the title does not say it,
 * the description (the node's reply, drawn as a box's answer is, once), the option buttons, and the
 * decision's own field ("Reply to this decision...": every words field inside reads so, through
 * AnswerPlaceholder). The card's tools (Snooze, the Watch eye, the menu) stay outside it, in the card's
 * foot. It sits among the card's boxes by when the decision was asked (boxesInTimeOrder).
 * Guard: tests/web/thread-decision-body-guard.test.ts.
 */
import { useContext, useMemo, useRef, type ReactNode, type Ref } from 'react';
import { DecisionAckPlace, DecisionSeat, useAckSeat } from './decision-ack-key';
import { ACK_WORD } from './stay-words';
import { AnswerPlaceholder } from './OrgInlineAnswer';
import { AskedNoMore, DecidedPick, DecidedTyped, OwnRowContext, type DecidedWith } from './card-field-slot';
import { StayRing } from './stay-ring';
import { Did } from './thread-light-answer';
import { showsMenu } from './light-menu-on';
import type { StaySent } from './stay-sent';
import { useLightCard } from './light-card';
import { LIGHT_CHOICES, LightOptionsPlace, useOwnAnswerField } from './light-options';
import { DECISION_BOX } from './ack-stay';
import { DECISION_ROWS } from './leave-motion-names';
import { AtPressRoot } from './stay-label';
import { useCardIds } from './card-ids';
import { useKeysBelow } from './keys-below';
import { CardBoxMenu, CardMenuRows } from './thread-card-box-menu';
import { CardAside, CardHeadStatus, CardReplyKey, StayInRow } from './message-keys';
import { BoxLast } from './box-last';
import { CardHeadLine } from './thread-card-text';
import { LostChoice, LostChoiceContext } from './undelivered-answers';

/**
 * The user's choice held greyed for the stay (useAckStay.tsx): the box's marks when only it is greyed,
 * and the word saying what was chosen, drawn where its choices were (their room kept).
 */
export interface DecisionStay { attrs: Record<`data-${string}`, string | undefined>; label: ReactNode }

/** What a card gives its decision box: each part drawn in the box's order. */
export interface DecisionParts {
  /** The question, unless the card's title is that question (thread-decision-words.ts). */
  question?: ReactNode;
  /** The description: the node's reply for the decision, else the ask's detail, drawn as a box's answer is. None: the box's own words (its model text). */
  description?: string;
  /** The option buttons and the decision's own field (or a letter's, a Board choice's, a held ask's answer). */
  controls?: ReactNode;
  /** A line about the answer the user acts on (sent, failed, snoozed until). */
  status?: ReactNode;
  /** Said after it, only while the decision waits for him: what else a close left (ActionNeeded.tsx). One he answered keeps the parts it was drawn with, less this. */
  whileWaits?: ReactNode;
  /** Its controls draw the stay's word where the field was (stay-said.tsx HeldField): none over the choices. */
  stayInField?: true;
  /** Kept on the box (a held ask's id: data-ask-id). */
  data?: Record<`data-${string}`, string | undefined>;
}

/**
 * The decision box. `description`: its words drawn (thread-card-boxes.tsx DecisionRow, as a box's
 * answer); `lead`: the user's messages it answers, when the decision is the node's reply to one (the
 * user's bubbles, first); `label`: its quiet head, only when it says nothing else of what it decides;
 * `menu`: its "..." (Snooze 10 min), after its keys as every box's;
 * `reply`: its Reply, as every box's (thread-box-reply.tsx), outside the decision's own fields' words.
 */
/** A decision's question line when its words were only a thread id (taken out of what the card draws). */
export const THIS_DECISION = "This thread's decision";


/** What his press on the decision greys. */
const ON_DECISION = [DECISION_BOX];
/** What an answered decision is to all that looks for one to answer. */
const PAST: Record<`data-${string}`, string> = { 'data-kind': 'decided', 'data-entry': 'decided' };
/** `decided`: an answered one, and what with (thread-decided.ts); the thread `past` it, no decision to answer, to the user or to what looks for one. */
export function DecisionBox({ threadId, root, saidAt, askedAgain = null, writesOn = false, parts, description: given, lead, label, stay, status: given5, reply, menu: own, when, decided, aside = false }: { /** He put it off, or its whole card: it asks nothing of him till then, so no dot. */ aside?: boolean; /** Whose decision it is, for the time his press has left. */ threadId?: string; root?: Ref<HTMLLIElement>; /** When it was put to the user (land-on-decision.ts newsIn). */ saidAt?: string; /** It asks the user no more, for something that waits behind "1 new" (news-later.ts): what it says then. It stands as it stood, and nothing in it answers. */ askedAgain?: string | null; /** His words in its field go on all the same (top-stays.ts). */ writesOn?: boolean; decided?: DecidedWith & { typed?: StaySent }; parts: DecisionParts; description?: ReactNode; lead?: ReactNode; label?: string | null; stay?: DecisionStay; status?: ReactNode; when?: ReactNode; reply?: { key: ReactNode; field: ReactNode }; menu?: ReactNode }) {
  const [ack, placeAck] = useAckSeat();
  // Its own Acknowledge (decision-ack-key.tsx): what answers in it says what the key does, and takes it away once answered.
  const { controls } = parts, status = askedAgain ? <span className="thread-light-word">{askedAgain}</span> : ack?.acked ? <span className="org-answer-acked" role="status">{ACK_WORD}</span> : given5;
  const past = !!decided?.past, pick = decided?.pick, change = decided?.change, goesOut = decided?.goesOut;
  const has = !!decided;
  // Its key's place keeps the row it had; the key itself is not there on a card another's write took.
  const gone = useContext(CardAside) === 'gone';
  const answered = useMemo(() => (has ? { past, ...(pick ? { pick } : {}), ...(change ? { change } : {}), ...(goesOut ? { goesOut } : {}) } : undefined), [has, past, pick, change, goesOut]);
  const below = useKeysBelow(), light = useLightCard(), ownField = useOwnAnswerField();
  // The box has a last row, and with the keys below the choice is said there; with no such row, where it was before.
  const cardKey = useContext(CardReplyKey);
  // A chat card's own rows have a menu to stand in, whatever the decision puts in it; that he is through with it the card says itself (chat-card-lighter.tsx DoneKey).
  const rows = useContext(CardMenuRows), menu = own || (rows && <CardBoxMenu label="More for this decision" onShow={null} />);
  // On a chat card whose head says the status, its time still stands there: the row the choice is said in is the card's from the start.
  const headSays = useContext(CardHeadStatus) !== undefined;
  // In a Request of the lighter card he writes in its one field, never by a key of the decision's.
  const inRequest = useContext(OwnRowContext), hasField = inRequest !== null && light;
  const lastRow = !!ack || !!reply?.key || !!menu || !!cardKey || (below && (!!status || past || (headSays && !!when)));
  const inRow = below && lastRow;
  // A row that has held a key keeps the key's line while he looks at it: his answer takes the Acknowledge away, and the row, with
  // every card under it, would close up by what is left there (its menu is lower than a key; with no menu there is nothing).
  const keyLine = useRef(false);
  keyLine.current = !!(ack || reply?.key || (!light && menu)) || (keyLine.current && !past);
  const lost = useContext(LostChoiceContext);
  // On the lighter card they stand whole, whatever line the head has: this is where the user reads what is asked.
  const description = light && given ? <CardHeadLine.Provider value={null}>{given}</CardHeadLine.Provider> : given;
  // Its ids out before it is asked whether it says anything: a question that was only an id still has its line.
  const ids = useCardIds();
  const question = typeof parts.question === 'string' ? (ids(parts.question).trim() ? ids(parts.question) : parts.question.trim() && THIS_DECISION) : parts.question;
  const words = description && <div className="org-thread-decision-words">{description}</div>;
  return (
    // Its own marks after what it keeps (a held ask's card names its item's kind too): it is the decision box whatever it holds.
    <li ref={root} {...parts.data} className="org-thread-box is-decision" {...(light ? { onClick: showsMenu } : {})} data-testid="org-thread-entry" data-kind="decision" data-entry={DECISION_BOX} data-said-at={saidAt} data-decision-box="" data-asked-again={askedAgain ? '' : undefined} data-needs-him={light && !aside && !has && !askedAgain && !ack?.acked && !stay?.attrs?.['data-ack-stay-box'] && !stay?.attrs?.['data-grey'] ? '' : undefined} data-ack-key={ack && !askedAgain && !gone && (ack.press || ack.undo) ? '' : undefined} {...(past ? PAST : {})} {...stay?.attrs}>
      {/* Its slot for the choice's label drawn at the press (stay-label.tsx StayLabel `roots`). */}
      <AtPressRoot scope={DECISION_ROWS}><AnswerPlaceholder.Provider value={ownField}><LightOptionsPlace>
          {/* `status`: its own status word (threads_conversation_status), in the same head row. */}
          {(label || (status && !below)) && <div className="org-thread-box-label" data-testid="org-thread-entry-head">{!below && status}{label}</div>}
          {lead}
          {/* The lighter card: its words first, then the question right over the options. */}
          {light && words}
          {question && <div className="org-thread-decision-question" data-testid="org-thread-decision-question">{question}</div>}
          {!light && words}
          {controls && <div className={`ask-card-answer org-thread-box-choices${light ? ` ${LIGHT_CHOICES}` : ''}`} data-testid="org-thread-decision-answer" inert={!!askedAgain && !writesOn}><AskedNoMore.Provider value={!!askedAgain}>{!inRow && !parts.stayInField && (lost ? <LostChoice lost={lost} /> : stay?.label)}<DecisionAckPlace.Provider value={placeAck}><StayInRow.Provider value={inRow}><DecidedPick.Provider value={answered}><DecidedTyped.Provider value={decided?.typed}>{controls}</DecidedTyped.Provider></DecidedPick.Provider></StayInRow.Provider></DecisionAckPlace.Provider></AskedNoMore.Provider></div>}
          {parts.status}
          {parts.whileWaits}
        </LightOptionsPlace></AnswerPlaceholder.Provider>
      {/* threads_keys_below: its status and time in its last row, beside its Reply, as every message's. */}
      {below && <BoxLast />}
      {lastRow && <div className="org-thread-entry-meta" data-replies={reply?.key && !hasField ? '' : undefined}>{below && !light && status}{below && when && <span className="org-thread-entry-by">{when}</span>}{light && <>{askedAgain && status}{menu}</>}{cardKey && <span className="org-thread-box-card-key">{cardKey}</span>}<span className="org-thread-box-end" data-key-line={keyLine.current ? '' : undefined} data-with-ack={ack?.press && !askedAgain && !gone ? '' : undefined}>{!hasField && reply?.key}{ack && !askedAgain && !gone && !inRequest?.past && <DecisionSeat seat={ack} />}{light && !rows && !askedAgain && !inRequest?.past && (ack?.acked || has) && <Did fold={inRequest?.fold ?? null}>{ACK_WORD}{threadId && <StayRing threadId={threadId} names={ON_DECISION} row />}</Did>}{inRow && (lost ? <LostChoice lost={lost} /> : stay?.label)}{!light && menu}</span></div>}
      {reply?.field}
      </AtPressRoot>
    </li>
  );
}
