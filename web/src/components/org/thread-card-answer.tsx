/**
 * A thread card's answer parts (OrgThreads.tsx ThreadCard): the box to follow it up in, the line
 * naming the task that already asks its decision, Snooze and the Watch eye, and the answer row of a card
 * that waits on him. Moved out of OrgThreads.tsx whole.
 */
import { useContext, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { ICON_EYE, ICON_EYE_FILLED } from '@/components/common/Icons';
import { ReplyComposer } from '@/components/chat/ReplyComposer';
import type { ImageAttachment } from '@/api/chat';
import { askReplyDraftKey, boxDraftKey, cardDraftKey, decisionDraftKey } from './thread-box-draft';
import { AnswerFieldsContext, useAnswerFields, withOption, type WordsSend } from './answer-fields';
import { optionWithWords } from './option-words';
import { DecidedPick, DecisionDraft, useTypedFor } from './card-field-slot';
import { useHeldWords } from './held-press';
import { keptQuestionOf } from './kept-question';
import { decisionOf } from './card-field-target';
import { forgetBegun, hadTo, hadToAnswer, noteBegun } from './words-begun';
import { UNDONE, afterGrace, undoAck } from './ack-grace';
import { useAckUndoToast } from './ack-undo-toast';
import { DecisionAckKey } from './decision-ack-key';
import { asAsked } from './kept-question';
import { PickUndo } from './pick-undo';
import { DECISION_ACK_TEXT, isDecisionAck } from '../../../../src/core/org/decision-ack';
import { QUESTION_ANSWERED, questionSaid } from '../../../../src/core/org/box-ref';
import { acksAnswered } from '../../../../src/core/org/ack-of-answered';
import { resolveTaskSessionId } from '@/utils/session-status';
import { useOpenTask } from '@/hooks/useOpenTask';
import { useExperimental } from '@/hooks/useExperimental';
import { useHidesHighlights } from '@/hooks/useHidesHighlights';
import { AskCardFrame } from '@/components/actions/AskCard';
import type { OrgThread } from '@/api/org-threads';
import type { LeftFailure, OrgThreadsState } from './useOrgThreads';
import { OrgThreadSnooze } from './OrgThreadSnooze';
import { ThreadOptions } from './OrgInlineAnswer';
import { wasTakenBack } from '@/api/kept-writes';
import { whyNotSent } from './kept-press';
import { useLeaveCard, type WordsSent } from './useLeaveCard';
import { ownerName } from './thread-origin';
import { useCardGreyed, useChoiceHeld, useHoldsPresses } from './useAckStay';
import { ToolsInHead, useLightCard } from './light-card';
import { NotSentRow } from './NotSentRow';
import { forgetNotSent, sayNotSent, useNotSent } from './not-sent';
import { CardStayTools, DecisionStayLabel } from './stay-label';
import { HeldField } from './stay-said';
import { useSeenAtPress } from './stay-seen';
import type { AckSeen } from './thread-left';
import { useOwnAnswerField } from './light-options';
import { ThreadCardMenu } from './ThreadCardMenu';

import { replyName } from './open-reply';
import { FollowUpRefused, type OnFollowUp } from './thread-follow-up-send';
import { STAY_LIVE } from '@/utils/stay-live';
import { discardDraft, draftHolds, draftKeysChanged, onDraftKeys } from '@/utils/drafts';
import { FieldNote, type FieldNoteOf } from './thread-sending';
import { useVoiceSent } from './voice-sent';
export type { OnFollowUp };

const ALWAYS = () => true;

/** The box to follow a thread up in, always on its card: no click opens it, so a follow-up takes
 *  no extra step. The chat's own composer
 *  (chat/ReplyComposer.tsx): @, /, pictures and the mic as in the chat, its words kept per thread
 *  until sent, and kept in the box when a send fails. It never takes the focus by itself: a page
 *  shows many of them. */
export function FollowUp({ threadId, title, owner, cardOwner, onSend, failure, box, placeholder, draft, held, inRow = false, stayLive = false, filesUnder, onWords, note, answers }: {
  threadId: string; title: string;
  /**
   * The task whose card this is (OrgThread.owner), when it is not the node's own: his words go to that
   * task's session, not the node's (core/org/thread-capture.ts, a reply below). The box says so before he
   * sends ("Goes to ...") and after ("Sent to ..."), so it is always clear where they went.
   */
  cardOwner?: OrgThread['owner'];
  /** Its words while empty, where it is a field of its own kind (the decision's: DECISION_FIELD). */
  placeholder?: string;
  /** Where its words wait, where it is a field of its own kind (the decision's: decisionDraftKey). */
  draft?: string;
  /** The node's own task: its session's commands on /, where a file goes, and left out of @. */
  owner: Task | undefined;
  onSend: (text: string, images?: ImageAttachment[]) => Promise<boolean>;
  /** His last send from this card failed while the card was out of his sight (useLeaveCard.ts). */
  failure?: LeftFailure | null;
  /**
   * One request's or one reply's own field on a surface that draws one per part (the new Threads screen,
   * request-view-cards.tsx; the chat card's reply row): slim, its words kept per part (thread-box-draft.ts),
   * named by what it follows (`name`: its first words). A thread card draws no such field: its one is the card's.
   */
  box?: { key: string; name: string };
  /**
   * The card's one field (threads_box_input, thread-card-field.tsx): where a send now files, on the
   * field as `data-files-under` (a box's key, or 'card'), read again at each send.
   */
  filesUnder?: string;
  /**
   * The field's words whenever they change, any way they come (his keys, dictation, a draft restored or
   * written in another window, the send emptying it: ChatInput onValueChange), so the card's one field
   * locks where they go whenever words appear (card-field-target.ts; review r3 finding 1: his keys alone
   * left words from another window with no lock and no line).
   */
  onWords?: (value: string, here?: boolean) => void;
  /** Its words answer the card's open decision now: an option pressed beside it goes with them (answer-fields.tsx). */
  answers?: () => boolean;
  /** The card's one field's note slot (thread-sending.tsx FieldNote): where its words go, his reply on its way, or its kept room; its "Not sent" takes the same slot. */
  note?: FieldNoteOf | null;
  /** Its own part of the card stays greyed in place (a box, a decision), or what he sent stands under it (thread-card-field.tsx): with the card greyed whole, the box keeps its height at his send. */
  held?: boolean;
  /** It stands in the last row of its message, beside the keys (open-reply.tsx): as tall as its words from the first draw and after a send, and whose session they go to is in its name, never a line that would grow the row. */
  inRow?: boolean;
  /**
   * The card's one reply place, drawn and usable on the card greyed in its stay (thread-ack-stay.css), as
   * a white card's: an Acknowledge does not close the thread, so a reply stays possible after it. Marked live
   * (utils/stay-live.ts), so the stay leaves its pointer and keyboard.
   */
  stayLive?: boolean;
}) {
  // Not sent: true, or the words that say why (thread-follow-up-send.ts FollowUpRefused).
  const [failed, setFailed] = useState<boolean | string>(false);
  // Each question of his is a Request of the thread: what he types in the card's own field starts one.
  const asRequests = useExperimental('threads_request_response');
  const goesTo = otherOwner(cardOwner, owner);
  const [sentTo, setSentTo] = useState<string | false>(false);
  const typedOn = useRef(false);
  // Greyed in place after his send: the box keeps the height it had, so nothing below it moves (ReplyComposer holdHeight).
  const cardHeld = useCardGreyed(threadId);
  const mayHold = useHoldsPresses();
  const sessionId = owner ? resolveTaskSessionId(owner) : null;
  // The lighter card keeps it beside his words, for a reload and for the bar over the list (not-sent.ts); what the card itself was told last is of any of its fields.
  const light = useLightCard(), key = draft ?? (box ? boxDraftKey(threadId, box.key) : cardDraftKey(threadId)), kept = useNotSent(key, light);
  const root = useRef<HTMLDivElement>(null), onWay = useRef(0), had = useRef(false), [dropped, setDropped] = useState(0);
  // His voice was not heard: the field is empty, and what he said is kept with its recording.
  const voiced = useRef(false), voice = useVoiceSent(threadId);
  if (voice === 'unheard') voiced.current = true; else if (!failed) voiced.current = false;
  const sendId = box ? 'org-thread-box-follow-send' : 'org-thread-follow-send';
  const words = (v: string, here?: boolean) => {
    if (goesTo && v) { typedOn.current = true; setSentTo(false); }
    // He emptied it: nothing is left that did not go. A send on its way empties it too.
    if (light && !v.trim() && had.current && !onWay.current) forgetNotSent(key);
    had.current = !!v.trim();
    onWords?.(v, here);
  };
  const drop = () => { forgetNotSent(key); discardDraft(key); setFailed(false); setDropped((n) => n + 1); onWords?.(''); };
  // A send that failed before this card was drawn is said only while what he sent stands here: a voice he let go of leaves nothing.
  const holds = useSyncExternalStore(onDraftKeys, () => draftHolds(key), () => false);
  const notSent = wasTakenBack(threadId) || (light && !failed) ? null : failed || ((holds || voiced.current) && !!failure && (failure.how === 'follow-up' || failure.how === 'reply')) ? (typeof failed === 'string' ? failed : voiced.current ? 'Not sent. Your voice could not be turned into words.' : 'Not sent. Your words and pictures are still here.') : null;
  // A box of pictures alone has no words to name: its question, plainly.
  const named = inRow ? `${replyName(box?.name ?? '')}${goesTo ? `, to ${goesTo.title}` : ''}` : box ? (box.name ? `Follow up on \u201c${box.name}\u201d` : 'Follow up on this question') : `Follow up on \u201c${title}\u201d`;
  return (
    <div ref={root} className={`org-thread-follow${box ? ' org-thread-box-follow' : ''}${filesUnder ? ' is-card-field' : ''}`} data-testid={box ? 'org-thread-box-follow' : 'org-thread-follow'} aria-label={named} role="group" {...(filesUnder ? { 'data-files-under': filesUnder } : {})} data-not-sent={kept ? key : undefined} {...(stayLive ? STAY_LIVE : {})}>
      <ReplyComposer
        // Dropped, the box is another one, with none of his words or pictures in it.
        key={dropped}
        placeholder={placeholder ?? (box ? 'Follow up\u2026' : asRequests ? 'Anything else for this thread?' : 'Follow up on this request')}
        draftKey={key}
        sessionId={sessionId}
        {...(owner || cardOwner ? { taskId: owner?.id ?? cardOwner!.task_id } : {})}
        {...(box ? { label: named } : {})}
        testId={box ? 'org-thread-box-follow-input' : 'org-thread-follow-input'}
        sendTestId={sendId}
        holdHeight={!inRow && (cardHeld || !!held)}
        holdOnSend={!inRow && mayHold}
        letsGoAtSend={inRow}
        {...(answers ? { answers } : {})}
        // "Sent to" holds until he types again (a send empties the box, which is no new words).
        {...(onWords || goesTo || light ? { onValueChange: words } : {})}
        onSend={async (text, images) => {
          setFailed(false);
          setSentTo(false);
          typedOn.current = false;
          if (light) { forgetNotSent(key); onWay.current++; }
          const ok = await onSend(text, images).catch((e: unknown) => (e instanceof FollowUpRefused ? e.message : false));
          // His own Undo is no failure: his words are in the field again, and that is all.
          if (ok !== true && !wasTakenBack(threadId) && !(light && sayNotSent(key, threadId, ok || 'Not sent. Your words are still here.'))) setFailed(ok || true);
          // His words are in the box again a step later, with no write that says so: the bar counts them from then.
          if (light) setTimeout(() => { onWay.current--; if (ok !== true) draftKeysChanged(); }, 0);
          if (ok === true && !typedOn.current) setSentTo(threadId);
          return ok === true;
        }}
      />
      {goesTo && !inRow && <GoesTo to={goesTo} sent={sentTo === threadId} />}
      {kept ? <NotSentRow why={kept} onRetry={() => root.current?.querySelector<HTMLButtonElement>(`[data-testid="${sendId}"]`)?.click()} onDismiss={drop} />
        : filesUnder ? <FieldNote note={note} failure={notSent} />
        : notSent && <span className="org-thread-error" data-testid="org-thread-follow-failed">{notSent}</span>}
    </div>
  );
}

/**
 * Where his words in a card's box go when the card is another task's (OrgThread.owner): that task's
 * session, never the node's he types in. Said under the box before he sends, and "Sent to" after. In a
 * decision it is a line of the answer row itself, beside the held field and never in it: the row lays it
 * out the same before his send and on the greyed card (org-threads.css), so neither moves the card.
 */
export function GoesTo({ to, sent = false }: { to: { task_id: string; title: string }; sent?: boolean }) {
  return <span className="org-answer-note org-thread-goes-to" data-testid="org-thread-goes-to" data-task-id={to.task_id} data-sent={sent || undefined}>{sent ? `Sent to ${to.title}` : `Goes to ${to.title}`}</span>;
}

/**
 * The line under the one field of a card of a task below, its keys below (PoppedThreadCard.tsx): where his words go, and
 * what he sent in its place, or that the question he began to answer is no longer open, over the room it keeps, however
 * many lines a long name takes, so nothing moves as either comes.
 */
export function FieldLine({ to, note }: { to: { task_id: string; title: string }; note: FieldNoteOf | null }) {
  // The line keeps its words under his, unseen, and the Threads search may have marked them.
  useHidesHighlights(!!note);
  return <div className="org-thread-field-line" data-said={note ? '' : undefined}><GoesTo to={to} /><FieldNote note={note} failure={null} /></div>;
}

/** The task a card's box sends to when it is not the one whose Threads it is in. */
const otherOwner = (cardOwner: OrgThread['owner'], owner: Task | undefined) => (cardOwner && cardOwner.task_id !== owner?.id ? { task_id: cardOwner.task_id, title: ownerName(cardOwner).title } : undefined);

/**
 * Where a card's reply place would be while its task has no session to take his words (no chat yet: a
 * task below's card, a node's rail): why, and the task to open, where his first message starts one
 * (the words a task's own answer row says: OrgInlineAnswer.tsx). Never a card with no place at all
 * (2026-12-18 review, finding 2). Its key only goes somewhere, so it stays live on a greyed card.
 * Drawn under threads_ack_stays, the switch that keeps a greyed card's reply place usable: with it off
 * the card is drawn as before, with no such line (2026-12-18 review r2, finding 3: the old view unchanged).
 */
export function NoSessionReply({ owner }: { owner: Task | undefined }) {
  const openTask = useOpenTask();
  const on = useExperimental('threads_ack_stays');
  if (!on) return null;
  return (
    <p className="org-answer-note org-thread-no-session" data-testid="org-thread-no-session" {...STAY_LIVE}>
      {owner ? (<>
        {'It has no session to answer. '}
        <button type="button" className="btn btn-link btn-link-inline" data-testid="org-thread-no-session-open" {...STAY_LIVE} onClick={() => openTask(owner.id)}>Open it</button>
        {' to start one.'}
      </>) : 'It has no session to answer yet.'}
    </p>
  );
}

/**
 * The task that already asks him this thread's decision: he answers it there (one click opens it).
 * `via: 'thread'`: this thread is a result, held by that task's own card on its subject while it
 * asks him and after he answered it there, or (`result`) while that card holds the task's newer
 * result and after he read it (core/org/thread-subject-pairs.ts).
 */
export function AskedIn({ a }: { a: NonNullable<OrgThread['askedIn']> }) {
  const openTask = useOpenTask();
  const held = a.via === 'thread';
  const [lead, rest] = held && a.result
    ? a.answered ? ['You read the result of', ' on this: it comes back here when there is news.'] : ['', ' has the result on this: read it on its card above. This one comes back when there is news here.']
    : held
    ? a.answered ? ['You answered', ' on this: it comes back here when there is news.'] : ['', ' asks you about this now: answer on its card. This one comes back when it stops asking.']
    : a.answered ? ['Decided in', ': nothing more to decide here.'] : ['Asked in', ': answer it there. This thread comes back if that task stops asking it.'];
  return (
    <p className="org-thread-follows org-thread-asked-in" data-testid="org-thread-asked-in" data-task-id={a.task} data-answered={a.answered ? 'true' : undefined} data-via={a.via} title={a.ask}>
      {lead}{lead ? ' ' : ''}
      <button type="button" className="btn btn-link btn-link-inline" data-testid="org-thread-asked-in-task" {...STAY_LIVE} onClick={() => openTask(a.task)}>{a.title}</button>
      {rest}
    </p>
  );
}

/** A card's Snooze (with Unsnooze while put aside), its Watch eye (the task header's WatchButton look) and its menu: every card's foot, a held ask's card with the ask's own Snooze in place of the thread's. */
export function ThreadTools({ t, snoozed, state, watched, snooze = true, onSnoozed }: {
  t: OrgThread; snoozed: boolean; state: OrgThreadsState; watched: boolean;
  /** False on a card holding its task's ask: its Snooze is the ask's own (it puts the ask aside everywhere it shows). */
  snooze?: boolean;
  /** A list that holds its cards through a stay: told of his Snooze with its write, which it runs. */
  onSnoozed?: (until: string, write: () => Promise<boolean>) => void;
}) {
  // A snooze takes the card away (an unsnooze brings it back): through the one path (useLeaveCard.ts).
  const leave = useLeaveCard(state, t.id);
  // It stands beside the card's name (ThreadWatchBar.tsx WatchKey).
  const inBar = useExperimental('threads_watch_bar');
  if (useContext(ToolsInHead)) return <CardStayTools threadId={t.id} />;
  return (<>
    {/* A greyed card's part of the stay in its tools row, at its start (stay-label.tsx CardStayTools). */}
    <CardStayTools threadId={t.id} />
    {snooze && <OrgThreadSnooze
      title={t.title}
      current={snoozed ? t.snoozed?.until : undefined}
      onSnooze={(until) => { const write = () => leave.patch({ snooze: until }); if (onSnoozed && until) onSnoozed(until, write); else void write(); }}
    />}
    {/* An icon: the row keeps one line in the side bar (the label is its name and tooltip). */}
    {!inBar && <button
      type="button" className={`btn btn-sm btn-ghost org-thread-watch-btn${watched ? ' is-watched' : ''}`} data-testid="org-thread-watch" aria-pressed={watched}
      aria-label={watched ? `Stop watching "${t.title}"` : `Watch "${t.title}"`}
      title={watched ? 'Watching \u00b7 click to take it off your Watching list' : 'Watch: keep it on your Watching list at the top, whatever its state; it stays in its own group too'}
      onClick={() => void state.update(t.id, { watch: !watched })}
    >{watched ? ICON_EYE_FILLED : ICON_EYE}</button>}
    {/* What is done to the whole thread (Compact). */}
    <ThreadCardMenu t={t} />
  </>);
}

/** A click on one of a card's choices: his answer in words (the label), filed under the thread like a typed reply. */
export interface ThreadChoice {
  /** With the words and pictures he left for this decision (answer-fields.tsx). */
  answer: (label: string, words: string, images?: ImageAttachment[]) => Promise<boolean>;
  /** Words of his own. */
  reply: WordsSend;
  /** His Acknowledge of the question: closed, nothing chosen (decision-ack.ts). It goes once its Undo is over (ack-grace.ts). */
  ack: () => void;
  /** A click that did not go, and why where that is known (a typed reply's failure is the box's own). */
  failed: boolean | string;
  /** His reply went (typed or clicked): the card says so at once, until the thread moves on. */
  sent: boolean;
  leave: ReturnType<typeof useLeaveCard>;
  /** What his card shows now, read at his press (stay-seen.ts). */
  seenNow: (draft?: string) => AckSeen[] | undefined;
}

/** Sends his answer (OnFollowUp), and may say what the server answered: the thread's record, or why it did not go. */
export type OnAnswer = ((...a: Parameters<NonNullable<OnFollowUp>>) => Promise<WordsSent>) | null;

/** The choices' send, one for the card's answer row and the decision box of a boxed card (thread-card-boxes.tsx). */
export function useThreadChoice(t: OrgThread, onAnswer: OnAnswer, state: OrgThreadsState): ThreadChoice {
  const [failed, setFailed] = useState<boolean | string>(false);
  const [sentFor, setSentFor] = useState<string | null>(null);
  // His reply takes the card away (at once with threads_leave_at_once, else once it went): useLeaveCard.ts.
  const leave = useLeaveCard(state, t.id), offer = useAckUndoToast();
  const held = useChoiceHeld(t.id);
  // What his card showed at his press: the server reads it with his choice or reply (stay-seen.ts).
  const seenNow = useSeenAtPress(t.id);
  // One kept open while the agent is at work again is answered by its own id, one without an id by where it stands (kept-question.ts); what else the card shows stays his to read.
  const kept = keptQuestionOf(t), askId = kept ? kept.id : t.askId, rows = useRef(state.threads);
  rows.current = state.threads;
  const give = async (how: 'choice' | 'reply', text: string, images?: ImageAttachment[], draft?: string, pick?: string, late?: true): Promise<true | { why?: string | undefined }> => {
    if (!onAnswer) return {};
    // Another answer of his takes the place of an Acknowledge that has not gone yet.
    if (!isDecisionAck(text)) undoAck(t.id);
    setFailed(false);
    // What he had before him as he began is what his words read (words-begun.ts): what came as he typed stays his to read.
    const seen = seenNow(draft);
    const drewTo = hadToAnswer(t, draft), had = drewTo ? { drewTo } : {};
    // The question as he had it before him: asked in other words while his Acknowledge waits, it is not the one he closed.
    const saw = isDecisionAck(text) && t.ask ? { saw: questionSaid(t.ask, (t.options ?? []).map((o) => o.label)) } : {};
    let why: string | undefined;
    const ok = await leave.words(how, text, async () => {
      const go = (): Promise<WordsSent> => {
        // An Acknowledge waited for its Undo: answered meanwhile, as in another window, his answer stands and nothing goes.
        const now = late && rows.current?.find((x) => x.id === t.id);
        if (now && acksAnswered(now, { press: { ask: t.askId }, box: kept?.box })) return Promise.resolve({ ok: false, why: QUESTION_ANSWERED });
        return onAnswer(t.id, text, images, kept && !kept.id ? { ...kept.box, ...had } : undefined, undefined, kept ? undefined : seen, askId ? { ask: askId, ...(pick === undefined ? {} : { pick }), ...had, ...(kept ? {} : saw) } : !kept && drewTo ? had : undefined).catch((e: unknown): WordsSent => ({ ok: false, ...(e instanceof FollowUpRefused ? { why: e.message } : {}) }));
      };
      const out = late ? afterGrace(t.id, go) : go();
      if (late && !leave.greys) offer(t.id);
      const sent = await out, r: WordsSent = sent === UNDONE ? { ok: false, why: UNDONE } : sent;
      if (typeof r !== 'boolean') why = r.why;
      return r;
    }, images?.length ?? 0, drewTo);
    if (ok) setSentFor(t.updatedAt);
    return ok || { why };
  };
  return {
    answer: async (label, words, images) => { const r = await give('choice', optionWithWords(label, words), images, undefined, label); if (r !== true && !wasTakenBack(t.id)) setFailed(r.why ?? true); return r === true; },
    reply: async (text, images, draft) => { const r = await give('reply', text, images, draft); if (r !== true && r.why) throw new FollowUpRefused(r.why); return r === true; },
    // The card greys with its Undo; where nothing greys it leaves, and the Undo is a toast's (ack-undo-toast.ts).
    ack: () => { void give('choice', DECISION_ACK_TEXT, undefined, undefined, undefined, true).then((r) => { if (r !== true && r.why !== UNDONE && !wasTakenBack(t.id)) setFailed(r.why ?? true); }); },
    failed: !wasTakenBack(t.id) && (failed || (leave.failure?.how === 'choice' && whyNotSent(t.id))), sent: sentFor === t.updatedAt && !held, leave, seenNow,
  };
}

/** Whether the choices went, in the words every card uses for it. */
export function ChoiceStatus({ c }: { c: Pick<ThreadChoice, 'failed' | 'sent'> }) {
  if (c.failed) return <p className="org-thread-error" role="alert" data-testid="org-thread-ask-failed">{typeof c.failed === 'string' ? c.failed : 'Not sent. Try again.'}</p>;
  return c.sent ? <p className="org-thread-stand-in-note" role="status" data-testid="org-thread-ask-sent">Your reply is sent.</p> : null;
}

/**
 * A thread waiting on him, answered in the one ask card's row (actions/AskCard.tsx): its choices
 * as buttons (ask-options.tsx AskOptions, the recommended one first), the box, always shown, then
 * Snooze. A click is his answer in words (the label), filed under the thread like a typed reply.
 * `options` false: the card draws its choices in its decision box instead (threads_card_boxes).
 */
export function NeedsAnswer({ t, owner, onFollowUp, snoozed, state, watched, options = true, field = true, ackAll }: {
  t: OrgThread; owner: Task | undefined; onFollowUp: OnFollowUp; snoozed: boolean; state: OrgThreadsState; watched: boolean; options?: boolean;
  /** The card's one field; false where its decision box draws the decision's own (DecisionChoices `field`): a second would say the same. */
  field?: boolean;
  /** The card's "Acknowledge n replies" beside its decision (threads_keys_below): it reads the other boxes, never answers. */
  ackAll?: ReactNode;
}) {
  const choice = useThreadChoice(t, onFollowUp, state), held = useChoiceHeld(t.id);
  const { leave } = choice;
  const fields = useAnswerFields();
  // Its choices in the decision box: a failed click is said there, once (review round 1, S6); this row says only its own reply went.
  const status = options ? choice : { failed: false, sent: choice.sent };
  return (
    <AnswerFieldsContext.Provider value={fields}>
    <AskCardFrame
      testId="org-thread-ask"
      className="org-thread-ask"
      status={status.failed || status.sent ? <ChoiceStatus c={status} /> : undefined}
      answer={onFollowUp ? (<>
        {options && <ThreadOptions thread={t} onAnswer={choice.answer} />}
        {/* What he chose, while it stays greyed: after its choices, so the one he pressed stays under his pointer. */}
        {options && <DecisionStayLabel threadId={t.id} />}
        {/* The thread's one box, the same on every open card (none where the decision box has its own). */}
        {field && <FollowUp threadId={t.id} title={t.title} owner={owner} cardOwner={t.owner} failure={leave.failure} answers={ALWAYS} onSend={withOption(fields, choice.reply)} />}
        {options && <DecisionAckKey waits={held ? '' : t.id} onAck={choice.sent ? null : choice.ack} />}
        {ackAll}
      </>) : field ? <NoSessionReply owner={owner} /> : ackAll}
      tools={<ThreadTools t={t} snoozed={snoozed} state={state} watched={watched} />}
    />
    </AnswerFieldsContext.Provider>
  );
}

/** A decision's own field. */
function OwnWords({ asking, ...p }: { asking: boolean; draft: string } & Parameters<typeof FollowUp>[0]) {
  const typed = useTypedFor(asking ? p.draft : null);
  return <><DecisionDraft draft={asking ? p.draft : null} /><FollowUp {...p} onWords={(v, here) => { p.onWords?.(v); typed(v, here); }} /></>;
}

/**
 * The choices of a card waiting on his decision, in its decision box (threads_card_boxes): the same buttons and send as the answer row's.
 * `field`: his own answer, the last of the options ("Reply to this decision..."): his words answer the decision or ask
 * about it (Walnut judges which). The one component on every surface: a list's card, by conversation, a chat's card.
 */
export function DecisionChoices({ t, onFollowUp, state, field }: { t: OrgThread; onFollowUp: OnAnswer; state: OrgThreadsState; field?: { owner: Task | undefined } }) {
  const choice = useThreadChoice(t, onFollowUp, state), ownField = useOwnAnswerField();
  // His choice on the decision greys its box in place (useAckStay.tsx hold): its field keeps its height.
  const choiceHeld = useChoiceHeld(t.id);
  const { leave } = choice;
  // One field for one question: another asked in its place has its own, and his words for the first are not its answer (thread-box-reply.tsx WordsAtEnd).
  const session = t.heldAsk && field?.owner ? resolveTaskSessionId(field.owner) : null;
  const key = t.heldAsk && session ? askReplyDraftKey(session, t.heldAsk.id) : decisionDraftKey(t.id, decisionOf(t)), asked = useRef(key);
  if (!choiceHeld) asked.current = key;
  const draft = asked.current;
  const typed = withOption(useContext(AnswerFieldsContext), useHeldWords(t, async (text, images) => { const ok = await choice.reply(text, images, draft); if (ok) forgetBegun(draft); return ok; }));
  const goesTo = otherOwner(t.owner, field?.owner);
  // One he answered, the thread past it (thread-decided.ts): what he did is said in its last row.
  const decided = useContext(DecidedPick), past = !!decided?.past;
  if (!onFollowUp) return field ? <NoSessionReply owner={field.owner} /> : null;
  // The decision box's answer (thread-decision-box.tsx, actions/ask-card.css): one row per option, the recommended one blue, then its own field.
  return (
    <>
      <ThreadOptions thread={t} onAnswer={choice.answer} />
      {field && (<>
        <HeldField t={t} draft={draft} field={
          <OwnWords key={draft} asking={!choiceHeld} threadId={t.id} title={t.title} owner={field.owner} failure={leave.failure} placeholder={ownField} draft={draft} held={choiceHeld} answers={ALWAYS} onWords={(v) => noteBegun(draft, v, null, choice.seenNow(), hadTo(t))} onSend={typed} />
        } />
        {goesTo && <GoesTo to={goesTo} />}
      </>)}
      <PickUndo askId={decided?.change ? asAsked(t).askId : undefined} draft={draft} />
      <DecisionAckKey waits={choiceHeld ? '' : t.id} onAck={choiceHeld || decided ? null : choice.ack} />
      {/* Another option he pressed since says on its own row that it did not go (ask-options.tsx). */}
      {!past && <ChoiceStatus c={decided?.change ? { ...choice, failed: false } : choice} />}
    </>
  );
}
