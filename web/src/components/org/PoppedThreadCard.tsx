/**
 * A thread of a task below this node, listed here while it waits on him, or while it holds that
 * task's result on the subject of one of this node's own threads (`carries`, with Acknowledge as his
 * own cards have; experiment threads_pop_up, src/core/org/thread-popup.ts): the one ask card (actions/AskCard.tsx) with the
 * chat's own reply box. His words go to the task that owns it (POST .../threads with `thread`,
 * src/core/org/thread-reply.ts), never to this node's chat; the card says when the task cannot
 * take them now, and that a reply sent is not read yet.
 *
 * A reply reads as received the moment the server took it, so the card never looks unsent once the
 * words are sent: the words under "Sent", then whether the task has read them, from the message's
 * own delivery. They are read from the thread's record (ThreadSentWords),
 * so a reload or a redraw keeps them. A failed send keeps his words in the box, with the reason.
 *
 * It reads as the group it is drawn in (thread-badge.ts): its title line starts with the group's dot
 * and word (ThreadState, as the node's own cards) and ends with "From <the task below>", whose name
 * opens that task (thread-origin.ts; a node's own card says it is this task's there), and only in
 * Needs you is its box an "Answer" box;
 * anywhere else the box follows the task up. Snoozed, it says until when
 * and offers Unsnooze (OrgThreadSnooze), as the node's own cards do.
 *
 * It leaves its list as the node's own cards do, with the same close (experiment
 * threads_close_motion): its row is a card the list's run finds (CARD_ROWS), and his answer and
 * Acknowledge go through useLeaveCard (tests/web/thread-close-motion-guard.test.ts CARD_KINDS).
 *
 * Its replies combine as the node's own card's do (experiment threads_compact): its boxes name this
 * node to the server, which combines them on the one record where the thread lives, as it does his
 * reply here (org-threads-compact-v1.ts; a handed thread's task keeps no Threads of its own and is
 * never named itself); what its menu offers is what the server's rule says on that record, its
 * task's shared answers included (tests/e2e/thread-compact-below.test.ts); its tools row carries the thread's
 * menu with "Compact replies" and "Undo compact" (ThreadCardMenu.tsx); a call that did not go is said on the card's write-failure line
 * (tests/web/thread-compact-menu-guard.test.ts).
 */
import { useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { headSaysStay } from './ack-stay';
import { pressKeepingFocus } from './ack-stay-focus';
import { AskCardFrame } from '@/components/actions/AskCard';
import { ReplyComposer } from '@/components/chat/ReplyComposer';
import { DecisionChoices, FieldLine, GoesTo, type OnAnswer } from './thread-card-answer';
import { noteOf, useFieldSaid } from './thread-sending';
import { CardEndField } from './card-foot-field';
import { useKeptOpen } from './card-opens';
import { decisionOf, lockOf, sendTargetOf, targetLineOf } from './card-field-target';
import { asAsked, asksHim, isBoxless, questionsDrawn } from './kept-question';
import { useFieldLock } from './card-field-lock';
import type { Task } from '@open-walnut/core';
import { useOpenTask } from '@/hooks/useOpenTask';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { ImageAttachment } from '@/api/chat';
import { AgentText } from '@/components/common/AgentText';
import { threadSummarySource } from './thread-text-source';
import type { OrgThreadsState } from './useOrgThreads';
import { OrgThreadSnooze, SnoozedUntil } from './OrgThreadSnooze';
import { ThreadOutdated } from './ThreadOutdated';
import { threadBadge } from './thread-badge';
import { useAtWork } from './at-work-hooks';
import { FROM_BELOW, ownerName, threadOrigin } from './thread-origin';
import { ThreadState } from './ThreadState';
import { useLastAnswer } from './last-answer';
import { CardHeadName, useCardNames, useConversations, useHeadBadge, useHeadStatus, useHeadLine, useStayHeld } from './ConversationStatus';
import { ThreadIdMark } from './ThreadIdMark';
import { useShowHiddenLines } from '@/hooks/useShowHiddenLines';
import { bodyWithoutHead, bodyWithoutTitle, drawnOnPoppedCard, entryWords, everyBoxText, questionSaysTitle } from './thread-tldr';
import { CardEarlierOpen, CardHeadLine } from './thread-card-text';
import { ThreadChoiceAnswer, answersChoice } from './ThreadChoiceAnswer';
import { ThreadLetterAnswer, answersLetter, useAnswersLetter } from './ThreadLetterAnswer';
import { useSeenAtPress } from './stay-seen';
import { hadTo, hadToAnswer, lineBoxOf } from './words-begun';
import { drewTime } from '../../../../src/core/org/box-ref';
import { ThreadSentWords } from './ThreadSentWords';
import { TaskChips } from './ThreadTaskChips';
import { THREAD_CLOSE_LABEL, ThreadFoldedItem, useThreadFold } from './thread-fold';
import type { FoldPlace } from './thread-fold-default';
import { latestLine } from './thread-reply-card-model';
import { useLeaveCard } from './useLeaveCard';
import { ackStayAttrs, useCardGreyed, useCardOpen, useChoiceHeld, useHoldsPresses } from './useAckStay';
import { useAckStaysFor } from './ack-stay-store';
import { ThreadSweepFoot, sweepFrameAttrs } from './thread-sweep-frame';
import { AckStayLabel, AtPressRoot, CardStayTools, FoldStayHead } from './stay-label';
import { CARD_ROWS } from './leave-motion-names';
import { ThreadReplyBody } from './thread-reply-body';
import { CardBoxFootAck, ThreadCardBoxes, useCardBoxes } from './thread-card-boxes';
import { cardDescriptionOf } from './thread-description';
import { cardAckKept, replyBoxOf, storedOfHeld } from './thread-card-boxes-model';
import { throughWithEarlier, useOpenTillHeLeaves } from './open-till-he-leaves';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { boxKeysOf } from './thread-box-draft';
import { ackEachBox, CardAckAll } from './CardAckAll';
import { NewsKey } from './thread-light-news';
import { KEYS_BELOW_CARD, useKeysBelow } from './keys-below';
import { LIGHT_CARD, ToolsInHead, useLightCard } from './light-card';
import { bringBack } from './request-pieces';
import { LightDetails } from './thread-light-details';
import { LightAckAll } from './thread-light-foot';
import { LightHead } from './thread-light-head';
import { useWatchBar, WatchKey } from './ThreadWatchBar';
import { LightReply } from './thread-light-reply';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { Ago } from './card-clock';
import { requestBoxes } from './request-one-answer';
import { withUnreadDrawn } from './drawn-keys';
import { poppedCardAck } from './thread-card-ack';
import { heldDecisionOf } from './thread-decision-words';
import type { DecisionParts } from './thread-decision-box';
import { cardMessages, cardView, decidesHere, isInterim, replyIsCardIn, unreadReplyAbove } from '@open-walnut/thread-view';
import { replyUnreadOn } from './thread-group-folds';
import { useExperimental, useExperimentalFlags } from '@/hooks/useExperimental';
import { ThreadUndoLine } from './ThreadUndoLine';
import { ThreadCardMenu } from './ThreadCardMenu';
import { useCompactFailure } from './useThreadCompact';
import { CardWriteFailure } from './thread-write-failure';
import { STAY_LIVE } from '@/utils/stay-live';
import { messageRowsOf, saysToHim, useRowWords } from './card-id-words';
import { FollowUpRefused, replyBelow, type ThreadBox } from './thread-follow-up-send';
import { boxReplyRef } from './box-reply-ref';
import { WordsAtEnd, replyFromBox, sendsFrom, useDecisionWordsBack, type BoxReplyTo } from './thread-box-reply';
import { AnswerFieldsContext, useAnswerFields, type WordsSend } from './answer-fields';
import { pressSaid } from './option-words';
import { AskedContext, CardFieldSlotContext, useCardFieldSlot } from './card-field-slot';
import { randomId } from '@/utils/random-id';
import { boxesBesideSent, filedAs, standingOf } from './sent-in-place';
import { localId } from './thread-drawn-now';
import { InTimeContext } from './thread-by-time';
import { useFootSends, useFootSent } from './foot-sent';

/** A thread of a task below shares no reply with this node's threads (thread-view.ts sharedAnswers). */
const NO_SHARED: ReadonlySet<string> = new Set();

/** A reply of his this card sent: `m` as the server filed it, or his words while they are on their way (`sending`). `says`: what his stay calls it (stay-sent.ts StaySent `text`): the option he picked, else his words. `box`: words to a box of the card, which says them once they are taken. */
interface SentHere { m: OrgThreadMessage; says: string; sending?: true; whole?: boolean; box?: boolean }

export function PoppedThreadCard({ node, backing, name, t, state, tasks, now, snoozed, listed, foldable = true, approvals, foldPlace, focused = false, readWhole, compact }: {
  node: string;
  /** Drawn in a bound room (the top of a chat): its title is not renamed there, as the node's own card's. */
  readWhole?: boolean;
  /** The node that may back its own threads (backingNode), as every list passes it; a thread of a task below is never backed by it. */
  backing?: string;
  /** The name of the node whose Threads list it (the hover of its origin line). */
  name: string;
  t: OrgThread; state: OrgThreadsState; now: number;
  /** The tasks loaded here: a question handed on names who has it by their titles. */
  tasks?: readonly Task[];
  /** It is put aside now: it says until when, with Unsnooze. */
  snoozed: boolean;
  /** His view lists it now (listedForHim): its group. */
  listed: boolean;
  /** Its × folds it to one line in its list (thread-fold.tsx); off at the top of a chat, which folds as a whole. */
  foldable?: boolean;
  /** The approvals its work waits on (ThreadApprovals.tsx), answered here too. */
  approvals?: ReactNode;
  /** Where the list draws it, for the fold its word starts with (thread-fold-default.ts). */
  foldPlace?: FoldPlace;
  /** A jump just landed on it (a chat's thread link, a Tree row: thread-focus.ts): a folded card opens, and it is marked a moment as the node's own card is. */
  focused?: boolean;
  /** Drawn compact above a chat, as the node's own card is there (OrgThreads.tsx CompactCard): read by the lighter card alone. */
  compact?: { onShowAll: () => void };
}) {
  const openTask = useOpenTask();
  const [failed, setFailed] = useState<string | null>(null);
  // One key per reply: a retry of the same send is filed once (threads-model.ts fileMessage).
  // Kept by its words until it is taken: two sends on their way at once each keep their own.
  const keys = useRef(new Map<string, string>());
  const owner = t.owner!;
  // Its word and dot: the thread's status from its conversations (threads_conversation_status), its
  // group and all it drives the list's; the switch off, the list's badge itself. Its state, its folded
  // line and its fold read this one badge (the fold reads only its group, the word it stands for and triage).
  const listBadge = threadBadge(t, listed, now, useAtWork(), backing);
  const names = useCardNames();
  // Its question row's words: the ask it holds, else its own (the title stands in only with the switch off: on, the head draws the title,
  // and a question its title says is not drawn again under it: QA 2026-12-18, a card that read its title twice).
  const ownAsk = t.heldAsk?.ask || t.ask?.trim() || '';
  const askRow = names && questionSaysTitle(ownAsk, t.title) ? '' : ownAsk;
  const origin = threadOrigin(t, name);
  // Its task's name wherever the card says it (a task the server cannot read: "a task below", never its id).
  const below = ownerName(owner);
  const { group } = listBadge;
  // The result it carries for his thread: the card's own Acknowledge, one rule with the node's cards (thread-card-ack.ts poppedCardAck).
  const carriedAck = poppedCardAck(t, group, listBadge.stands);
  const until = snoozed ? t.snoozed?.until : undefined;
  // A thread holding its task's own ask (core/org/thread-report-ask.ts): its question, then its
  // background once (thread-decision-words.ts: the node's own words for the decision, the ask's detail
  // first unless they say it); a summary that is a follow-up's answer stays in its box.
  const heldWords = useMemo(() => (t.heldAsk ? heldDecisionOf(t, t.heldAsk.ask) : null), [t]);
  const detail = heldWords ? heldWords.detail : t.reply;
  // Drawn as its summary, never saying its title again (thread-tldr.ts bodyWithoutTitle).
  const detailShown = detail ? bodyWithoutTitle(detail, t.title) : detail;
  // threads_reply_is_card in force: the body the node's own cards draw (thread-reply-body.tsx), never the raw summary.
  const replyCard = replyIsCardIn(useExperimentalFlags());
  const foldByState = useExperimental('threads_fold_by_state');
  // A message let go a day after it came joins the card by the clock alone (thread-view.ts uncheckedJoin).
  const letGo = cardMessages(t).length;
  const card = useMemo(() => (replyCard && !t.heldAsk ? cardView(t, NO_SHARED, { reply: true }) : null), [t, replyCard, letGo]); // eslint-disable-line react-hooks/exhaustive-deps -- letGo: what cardView reads of the clock
  // Holding its task's ask, its boxes are the thread's as stored, the ask the question above them:
  // turning into a decision changes no box, and its summary is never drawn flat (2026-12-07).
  const storedThread = useMemo(() => (t.heldAsk ? storedOfHeld(t, heldWords?.boxReply ?? null) : t), [t, heldWords?.boxReply]);
  // What he sends from its own field is a message of the thread at once (foot-sent.ts).
  const fieldSlot = useCardFieldSlot(), { slot, sent: inPlace } = fieldSlot;
  const boxThread = useFootSent(storedThread, inPlace), justSaid = boxThread !== storedThread;
  const boxCard = useMemo(() => (replyCard && (t.heldAsk || justSaid) ? cardView(boxThread, NO_SHARED, { reply: true }) : card), [t.heldAsk, justSaid, replyCard, boxThread, card, letGo]); // eslint-disable-line react-hooks/exhaustive-deps -- as `card`
  // A stack of boxes, one per follow-up of his (threads_card_boxes): the body the node's own cards draw; its choices stay in its answer row.
  const boxed = useExperimental('threads_card_boxes') && !!boxCard;
  // Its messages' keys at their bottom, and its field at the card's end, a decision's too (keys-below.ts).
  const keysBelow = useKeysBelow() && boxed;
  const lightCard = useLightCard() && boxed;
  const watchKey = useWatchBar() && !lightCard ? { after: <WatchKey t={t} state={state} /> } : {};
  // A task its words name has no chip beside them (ThreadTaskChips.tsx), whichever part of the card draws the chips.
  const cardWords = t.reply;
  const [details, setDetails] = useRowDisclosure(`thread-details\n${t.id}`, false), detailsId = useId();
  // Its id is drawn (ThreadIdMark): it takes the line under where it is from (thread-keys-below.css).
  const ids = useShowHiddenLines();
  // The sweep of a Threads list (threads_sweep, thread-sweep-frame.tsx): its frame takes the sweep's focus, its foot says what Enter does.
  const sweepOn = useExperimental('threads_sweep');
  // A result it carries for his thread here: the card's own Acknowledge closes it on its task, as without boxes, so no box carries one.
  // Waiting on his decision, the decision is one box among them, by when it was asked (thread-decision-box.tsx; 2026-12-08, round 2, B1).
  // A completed task's needs is no decision here (decidesHere: the reasons its row may be listed for): its answer, in To read.
  // One it keeps open while its agent is at work again is asked as any other (kept-question.ts).
  const asks = asAsked(t), decides = boxed && decidesHere(asks) && !isBoxless(t);
  // What it holds of another place answers it: its letter's buttons, or its Board choice's own options (2026-12-27: drawn as a field alone).
  const isLetter = useAnswersLetter(t), onItem = isLetter || answersChoice(asks);
  // Its Description (thread-description.ts), decided once here for its head and its boxes: the head's TLDR is none of its sentences (review r1, P3).
  // Held as before his press while his stay holds (useStayHeld): a summary his press read never comes in as a new row under his hand.
  const description = useStayHeld(t.id, useMemo(() => (names && boxed ? cardDescriptionOf(t) : null), [names, boxed, t]));
  // Each box is its message's row (thread-message-rows.ts).
  const rowWords = useRowWords(t, description?.text);
  const built = useCardBoxes(boxThread, boxed ? boxCard : null, NO_SHARED, decides ? (t.heldAsk || onItem || answersLetter(asks) ? 'after' : true) : false, now, carriedAck);
  // Its own Acknowledge (the result it carries, footKey below) reads an unread row that only repeats its head (messageRowsOf).
  const ownKey = boxed && !!carriedAck && saysToHim(built, rowWords);
  // threads_request_response: as the node's own card draws them (request-one-answer.ts requestBoxes).
  const requestsOn = useExperimental('threads_request_response'), asRequests = requestsOn && keysBelow;
  // Where it does not (above a chat), each box is one message and its key reads that one, as on the node's own short card (drawn-keys.ts). Not with the card's own Acknowledge, which reads them all.
  const each = requestsOn && boxed && !keysBelow && !carriedAck;
  const rows = useMemo(() => messageRowsOf(built, rowWords, ownKey), [built, rowWords, ownKey]);
  const conv = useConversations(asRequests ? boxThread : each ? t : undefined);
  const boxes = useMemo(() => (asRequests ? requestBoxes(rows, boxThread, conv) : each ? withUnreadDrawn(rows, t, conv) : rows), [asRequests, each, rows, boxThread, t, conv]);
  const footKey = cardAckKept(boxed, boxes) && !!carriedAck && saysToHim(built, rowWords);
  const headStatus = useHeadStatus(t);
  const badge = useHeadBadge(listBadge, headStatus);
  // His replies this card sent, each shown from his press until the thread's record holds it; then forgotten, so a message
  // split or moved away later never comes back from here. `whole`: sent with the press that greyed the card whole, whose field says it.
  const [sent, setSent] = useState<readonly SentHere[]>([]);
  const recorded = sent.some((x) => t.messages.some((m) => m.id === x.m.id));
  useEffect(() => { if (recorded) setSent((was) => was.filter((x) => !t.messages.some((m) => m.id === x.m.id))); }, [recorded, t.messages]);
  // His choice on its decision held greyed: the card drawn as at his press, none of his words since on it (ack-stay-draw.ts pictureOf).
  const choiceHeld = useChoiceHeld(t.id);
  // Greyed whole after his reply: its field keeps its height at the send, so nothing below it moves.
  const cardHeld = useCardGreyed(t.id);
  // His words (typed, or a choice's label clicked) go to the task that owns the thread, with the
  // pictures attached to them in the same request, so a thread reply can carry pictures as a chat
  // message can. A retry of the same words and pictures keeps its key; anything
  // else (a click after a failed typed send, a picture added before the retry) takes a new one, so
  // the server never answers it with the earlier message. A failed upload sends nothing and keeps both.
  // Every control here that takes the card out of his sight goes through this one path (useLeaveCard.ts).
  // Every write of this card names the task whose record it drew (WriteOpts.owner).
  const leave = useLeaveCard(state, t.id, owner.task_id);
  // What his card showed at his press: read with his reply or choice on the server (stay-seen.ts).
  const seenNow = useSeenAtPress(t.id);
  // `box`: typed in that box (thread-box-reply.tsx), so it names the box, and neither the decision nor what the card showed. The why it was not sent, thrown.
  // `says`: said under the card as sent words (none: the Reply they went from says them).
  const post = async (text: string, images: ImageAttachment[] | undefined, from: { seen?: Parameters<NonNullable<OnAnswer>>[5]; box?: ThreadBox; press?: Parameters<NonNullable<OnAnswer>>[6] }, says?: Pick<SentHere, 'says' | 'box'>): Promise<OrgThread> => {
    const out: SentHere | null = !says ? null : { ...says, m: { id: localId(randomId()), at: new Date().toISOString(), text, via: 'follow-up' }, sending: true };
    if (out) setSent((was) => [...was, out]);
    const settled = (m?: OrgThreadMessage) => setSent((was) => { const mine = was.find((x) => x.m.id === out?.m.id); return [...was.filter((x) => x !== mine), ...(m && mine && !mine.box ? [{ m, says: mine.says, ...(mine.whole === undefined ? {} : { whole: mine.whole }) }] : [])]; });
    try {
      const back = await replyBelow({ viewer: node, owner: owner.task_id, threadId: t.id, askId: t.ask_id }, keys.current, text, images, from);
      settled(back.message);
      return back.thread;
    } catch (err) { settled(); throw err; }
  };
  const sayBelow = async (text: string, images: ImageAttachment[] | undefined, from: Parameters<typeof post>[2], says: string) => {
    try { return { ok: true, saved: await post(text, images, from, { says }) }; } catch (err) { return { ok: false, why: (err as FollowUpRefused).message }; }
  };
  // His answer to its decision (thread-card-answer.tsx DecisionChoices, as on every card), and what says why it did not go.
  const answerBelow: OnAnswer = (_id, text, images, box, _on, seen, press) => sayBelow(text, images, { seen, ...(press ? { press } : {}), ...(box ? { box } : {}) }, pressSaid(asks, 'answer', text, press?.pick !== undefined).text);
  const answers = useAnswerFields(true);
  // Its keys below, in a list that holds his presses: what he sends from its field at the end stands in the line under it, as on
  // the node's own cards, and the field takes his next words at once. Else under the card.
  const mayHold = useHoldsPresses();
  const lined = keysBelow && mayHold;
  const fieldSaid = useFieldSaid(t, boxes, fieldSlot, lined);
  // A line in its field is a reply to the newest message, as on the node's own cards (thread-card-field.tsx): it names that box,
  // so the server reads that one alone and every other keeps its Acknowledge. It never answers a decision: that has its own.
  // What he had before him as he began is what his words there read (words-begun.ts). A send on its way owns it.
  const drawnBoxes = () => ({ open: slot.drawn.current ?? boxes.open });
  const words = useFieldLock(t.id, null, () => ({ box: replyBoxOf(drawnBoxes()), card: seenNow(), drewTo: hadTo(t) }), lockOf(null));
  const foot = useFootSends(t, fieldSlot, words.key, asRequests);
  const fieldSend: WordsSend = async (text, images) => {
    const box = followBox();
    // A message of the card at once where it draws his Requests (foot-sent.ts), else said in the line under the field.
    const message = !boxReply ? null : foot.send(text, images, box);
    const line = lined && !message ? fieldSaid.begin(text, { from: 'line', pictures: !!images?.length, count: images?.length ?? 0, re: box ? boxReplyRef(t, box)?.re : undefined }) : null;
    let ok = false;
    try {
      ok = await words.send(() => followSend(text, images, box, !!message || lined));
      return ok;
    } finally {
      (ok ? foot.taken : foot.failed)(message);
      (ok ? fieldSaid.taken : fieldSaid.failed)(line);
    }
  };
  // What he just sent from a Reply is said there, or by its box: never both, nor again as sent words (sent-in-place.ts).
  const beside = useMemo(() => boxesBesideSent(boxes, inPlace), [boxes, inPlace]);
  const saidThere = (m: OrgThreadMessage) => inPlace.some((s) => (s.from === 'foot' || s.from === 'answer' || !beside.said.has(s)) && filedAs(s, m));
  // His messages its Requests draw: said there, after a reload too.
  const inRequests = useMemo(() => new Set(asRequests ? beside.boxes.open.flatMap((b) => b.messages.map((m) => m.id)) : []), [asRequests, beside.boxes]);
  const inTime = !!useContext(InTimeContext);
  // His Reply from any of its boxes. A server that does not know a box here would read his words as the decision's answer: nothing is sent to it.
  const boxReply: BoxReplyTo | null = useExperimental('threads_box_input') && boxed ? {
    owner: undefined,
    said: beside.said,
    ...(inTime || asRequests ? { stays: true as const } : {}), standing: standingOf(inPlace, inTime || asRequests, beside.said),
    ...sendsFrom(leave, t, async (text, images, box, press) => { await post(text, images, { ...(box ? { box } : {}), ...(press ? { press } : {}) }); return true; }),
  } : null;
  /** The box his words there follow up. None takes them, or the thread is closed: a plain Follow up, which opens it again. */
  const followBox = () => { const to = boxReply && lineBoxOf(words.key, { ...drawnBoxes(), decision: boxes.decision }, decides); return to && !t.closed && boxReplyRef(t, to) ? to : null; };
  const followSend = async (text: string, images: ImageAttachment[] | undefined, box: ReturnType<typeof followBox>, said: boolean): Promise<boolean> => {
    setFailed(null);
    // A question that came since he began is not what they answer, so it is not named (core/org/request-replied.ts askedSince).
    const drewTo = hadToAnswer(t, words.key), ask = drewTo && t.needsAt && t.needsAt > drewTime(drewTo) ? undefined : t.ask_id, press = ask || drewTo ? { press: { ...(ask ? { ask } : {}), ...(drewTo ? { drewTo } : {}) } } : {};
    if (!box) return leave.words('follow-up', text, async () => { const r = await sayBelow(text, images, { seen: seenNow(), ...press }, text.trim()); if (r.why) setFailed(r.why); return r; }, images?.length ?? 0, drewTo);
    // Drawn as at his answer, the card holds no new message: these words stay said under it as sent. Else only while they are on their way.
    const says = said ? undefined : { says: text.trim(), box: !(choiceHeld && !cardHeld) };
    try {
      return await replyFromBox(leave, t, box, text, async (ref) => { await post(text, images, ref ? { box: ref } : {}, says); return true; });
    } catch (err) { setFailed((err as Error).message); return false; }
  };
  useDecisionWordsBack(t.id, boxes.decision);
  // A box's own refusal is said in that box (thread-write-failure.tsx); every other one here, on the card.
  // One of his answer is said in the decision's box.
  const { failure } = leave, inAsk = decidesHere(asks) && (failure?.how === 'reply' || failure?.how === 'choice');
  const shownFailure = failed ?? (failure && !failure.box && !inAsk ? failure.why : null);
  // A Compact call from its menu that did not go (threads_compact, useThreadCompact.ts): said as the node's own card says it.
  const compactFailed = useCompactFailure();
  // Its ×: one line in this list, the thread as it is (it never acknowledges, snoozes or closes it).
  // A chat's thread link opens it only where cards start folded by their word (off: as before).
  const fold = useThreadFold(t, badge, foldable, { focused: focused && foldByState, place: foldPlace, status: headStatus?.status, boxKeys: useMemo(() => boxKeysOf(boxed ? boxes : null), [boxed, boxes]) });
  // Greyed in place after his Acknowledge, in a list (threads_ack_stays, useAckStay.tsx).
  const stays = useAckStaysFor(t.id);
  // Which press sent it is known as soon as it is drawn, never by a later press.
  useEffect(() => { if (sent.some((x) => x.whole === undefined)) setSent((was) => was.map((x) => (x.whole === undefined ? { ...x, whole: cardHeld } : x))); }, [sent, cardHeld]);
  // One on its way is said only where nothing else says it: its decision greyed alone.
  // The decision greyed alone has what he sent said already (the stay's `sent`: his words in or under the field, the option he
  // picked marked): said there, so never a second time under the card (2026-12-24: the card grew 65 to 82 px at his reply).
  // Only that one: what he sent after it stands under the card.
  const inBox = choiceHeld && !cardHeld ? stays.stays.get(t.id)?.sent?.text : undefined;
  // Sent with the press that greyed the card whole, it is said by the line under the field or in its decision's own held field. A card
  // with neither has emptied its field for his next words: said under the card then, or nothing of it was left (2026-12-26).
  const wholeSaid = lined || decides || !!onItem;
  const justSent = sent.filter((x) => (x.sending ? !cardHeld && (choiceHeld || !!x.box) : !(cardHeld && x.whole && wholeSaid)) && x.says !== inBox && !saidThere(x.m)).map((x) => (x.sending ? { ...x.m, sending: true as const } : x.m));
  // Where his words go: that task's session, not this node's (both of the card's boxes say it). Beside the
  // decision's held field, never in it: the field keeps only its own room (stay-said.tsx HeldField).
  const goesTo = <GoesTo to={{ task_id: owner.task_id, title: below.title }} />;
  const saidLine = noteOf([...foot.far, ...(lined ? fieldSaid.lines : [])]);
  // Words begun before a question came, or (an earlier version's) for one no longer open, go as a reply: said here while the field shows them.
  const target = words.showing && words.begun ? sendTargetOf(words.begun, null, drawnBoxes()) : null;
  const goneLine = target && target.to !== 'decision' && (target.gone || decides) ? targetLineOf(true, words.begun, null, target) : null;
  const fieldNote = goneLine ? { text: goneLine } : saidLine;
  const underField = keysBelow ? <FieldLine to={{ task_id: owner.task_id, title: below.title }} note={fieldNote} /> : goesTo;
  // The lighter card's foot (thread-light-foot.tsx), as on the node's own cards.
  // Opened by hand, its reply is there again after a reload of the page, as on the node's own cards (card-opens.ts).
  const [replies, setReplies] = useKeptOpen(t.id, 'replies'), toThread = lightCard && !!boxReply;
  const lightFoot = lightCard ? {
    reply: toThread ? <LightReply t={asks} owner={undefined} leave={leave} boxes={boxes} asks={decidesHere(asks)} slot={fieldSlot} now={now} reply={boxReply} open={replies} onOpen={setReplies} post={async (text, images, box, press) => { await post(text, images, { ...(box ? { box } : {}), ...(press ? { press } : {}) }); return true; }} /> : null,
    ack: t.closed || carriedAck ? null : <LightAckAll t={t} boxes={boxes} onAck={(p, some) => (decides || some ? ackEachBox(leave, p) : void leave.patch(p))} />,
  } : undefined;
  // The card's own field, at its end while it asks him nothing (card-foot-field.ts).
  const field = (
    <ReplyComposer
      placeholder={`Follow up with ${below.title}`}
      draftKey={words.key}
      onValueChange={words.onWords}
      sessionId={null}
      taskId={owner.task_id}
      testId="org-thread-popped-input"
      sendTestId="org-thread-popped-send"
      holdHeight={choiceHeld || cardHeld || fieldSaid.places.length > 0 || foot.tall}
      holdOnSend={mayHold}
      stayLive
      onSend={fieldSend}
    />
  );
  // Its choices and his own answer, in its box; a card with no boxes has them in its answer row. A letter has its own.
  const asked = useMemo(() => ({ id: t.id, asked: decisionOf(asks), box: boxes.decision?.key, ask: t.ask_id }), [t.id, t.ask_id, asks, boxes.decision?.key]);
  const choices = <AskedContext.Provider value={asked}><DecisionChoices t={asks} onFollowUp={answerBelow} state={state} field={{ owner: undefined }} /></AskedContext.Provider>;
  const heldAnswer = isLetter ? <ThreadLetterAnswer t={asks} leave={leave} /> : onItem ? <ThreadChoiceAnswer t={asks} leave={leave} /> : null;
  // Every whole text the card draws besides its title (its question row only while it decides nothing): its line says none again whole (thread-tldr.ts).
  // Its body drawn without boxes is its entries (thread-reply-body.tsx), each its own row, its detail not drawn then.
  const replyBody = !boxed && replyCard && !!card && ((card.entries?.length ?? 0) > 0 || card.waiting.some(isInterim) || card.summary.whole);
  const entriesDrawn = replyBody && card ? entryWords(card.entries ?? [], card.waiting.filter(isInterim)) : null;
  // Its boxes behind Load earlier, open or not: kept here, so its head counts them only while they show (thread-card-text.tsx CardEarlierOpen).
  const cardEl = useRef<HTMLLIElement | null>(null), cardRef = useLeanCallback((el: HTMLLIElement | null) => { fold.cardRef(el); cardEl.current = el; }, [fold.cardRef]);
  const [earlierOpen, setEarlierOpen] = useOpenTillHeLeaves(cardEl, () => throughWithEarlier(t, boxes, Date.now()));
  const earlier = useMemo(() => [earlierOpen, setEarlierOpen] as const, [earlierOpen]);
  const question = t.heldAsk?.ask || asks.ask?.trim() || t.title;
  const headDrawn = drawnOnPoppedCard(boxed ? { ask: decides ? null : askRow, detail: heldWords?.detail, boxes, earlierOpen, questions: questionsDrawn(t, decides && !t.heldAsk, decides ? t.heldAsk?.ask : undefined), description: description?.text } : { ask: askRow, detail: detailShown, summary: card?.summary.whole ? card.summary.text : null, entries: entriesDrawn });
  // The description it draws, its time: the head's line and the folded row read its latest by it (freshLatest).
  const desc = card?.summary.whole ? card.summary : null;
  // The line its head draws (useHeadLine, the one CardHeadName below draws), the one its boxes and summary read (bodyWithoutHead).
  const headAsk = t.heldAsk?.ask;
  const headLine = useHeadLine(t, { ...(headAsk ? { ask: headAsk } : {}), drawn: headDrawn, desc, answer: useLastAnswer(t) });
  const detailDrawn = detailShown ? bodyWithoutHead(detailShown, headLine) : detailShown;
  // The decision box's parts: its question (the switch off, this card has no title of its own: the question stands for it; on, it is
  // dropped only when its title says it, never for the head's line), its description once, its choices and its field.
  const decision: DecisionParts | undefined = decides ? {
    ...(names && questionSaysTitle(question, t.title) ? {} : { question: <AgentText compact inline {...threadSummarySource(t)} text={question} shortLinks testId="org-thread-popped-ask" /> }),
    ...(heldWords?.detail?.trim() ? { description: heldWords.detail } : {}),
    controls: heldAnswer ?? choices,
    // His choice held greyed: what he sent and the stay's word stand where the field was (stay-said.tsx), not over the options.
    ...(onItem ? {} : { stayInField: true as const }),
  } : undefined;
  // The question a decision box said stays out of the head while his press holds the card: a row there would push down what he answered.
  const askShown = !!askRow && !decision;
  const askHeld = useStayHeld(t.id, askShown);
  const headBoxWords = useMemo(() => everyBoxText(boxed ? boxes : null), [boxed, boxes]);
  // Started folded by its word (threads_fold_by_state): its line says the news as the node's own cards' does.
  useCardOpen(t.id, fold.seen);
  if (fold.folded) return <ThreadFoldedItem t={t} badge={badge} onShow={() => pressKeepingFocus(fold.show)} desc={desc} description={description?.text} {...(boxed ? { boxWords: headBoxWords } : {})} {...(fold.byState ? { latest: replyCard ? latestLine(t, desc)?.text : null, unread: replyUnreadOn(t, now), byDefault: fold.byDefault } : {})} />;
  const fromBelow = (
    <span className="org-thread-from" data-testid="org-thread-from" data-origin={origin.from} title={origin.hover}>
      {FROM_BELOW}{' '}{origin.from === 'below' && !origin.found
        ? <span className="org-thread-link is-gone" data-testid="org-thread-owner">{below.title}</span>
        : <button type="button" className="org-thread-link" data-testid="org-thread-owner" {...STAY_LIVE} onClick={() => openTask(owner.task_id)}>{owner.title}</button>}
    </span>
  );
  // Its head's line, handed to every reply and answer drawn in it (CardHeadLine), around the card so its rows stay its own children.
  return (
    <AnswerFieldsContext.Provider value={answers}>
    <CardFieldSlotContext.Provider value={slot}>
    <CardHeadLine.Provider value={headLine}>
    <CardEarlierOpen.Provider value={earlier}>
    <ToolsInHead.Provider value={lightCard}>
    <li ref={cardRef} className={`org-thread is-popped${focused ? ' is-focused' : ''}${keysBelow ? ` ${KEYS_BELOW_CARD}${ids ? ' has-id' : ''}` : ''}${lightCard ? ` ${LIGHT_CARD}` : ''}`} data-testid="org-thread" data-thread-id={t.id} data-focused={focused ? 'true' : undefined} data-state={t.state} data-asks={asksHim(t) ? '' : undefined} data-group={group} data-owner={owner.task_id} data-snoozed={until ? 'true' : undefined} {...ackStayAttrs(stays, t.id)} {...sweepFrameAttrs(sweepOn)}>
      {/* Its slot for a stay label drawn at his press: a plain child of the card, so it leaves with it (stay-label.tsx). */}
      <AtPressRoot scope={CARD_ROWS}>
      <AskCardFrame
        testId="org-thread-popped"
        data={{ 'data-can-answer': t.can_answer_now === false ? 'false' : 'true' }}
        {...(foldable && !lightCard ? { onClose: fold.fold, closeLabel: THREAD_CLOSE_LABEL, closeTestId: 'org-thread-close', closeStay: <FoldStayHead threadId={t.id} /> } : {})}
        title={lightCard ? null : (<>
          <NewsKey thread={t.id} /><ThreadState badge={badge} threadId={t.id} />
          {/* The task below it came from, by name, which opens it (thread-origin.ts): at the right of
              the state line, where a node's own card says it is this task's (org-threads.css). */}
          {fromBelow}
          <ThreadIdMark id={t.id} node={node} />
        </>)}
        // With threads_conversation_status its head names its thread always (amendment 1): its title and TLDR, whatever it holds,
        // above its question row kept whole (its links; none with a decision box, which says its question); a TLDR the row says is not drawn twice.
        // Else its decision says its question in its own box (boxed), or the card's question line.
        {...(names ? { question: <><CardHeadName t={t} title={readWhole ? true : state} {...(t.heldAsk?.ask ? { ask: t.heldAsk.ask } : {})} {...watchKey} drawn={headDrawn} desc={desc} line={headLine} />{(keysBelow ? askHeld && askRow : askShown) ? <AgentText compact inline {...threadSummarySource(t)} text={askRow} shortLinks testId="org-thread-popped-ask" /> : null}</> } : decision ? {} : { question: <AgentText compact inline {...threadSummarySource(t)} text={askRow || t.title} shortLinks testId="org-thread-popped-ask" /> })}
        {...(lightCard ? { question: <>
          <LightHead t={t} state={readWhole ? undefined : state} line={headLine} open={details} onOpen={compact ? compact.onShowAll : setDetails} controls={detailsId}
            tools={{ snooze: { current: until, to: (at) => void leave.patch({ snooze: at }) }, ...(toThread && !compact ? { reply: () => (fieldSlot.slot.footed.current ? null : () => setReplies(true)) } : {}), ...(foldable ? { fold: () => pressKeepingFocus(fold.fold) } : {}), unread: () => (boxed ? bringBack(leave, t, boxes) : null) }} />
          {details && <LightDetails id={detailsId} t={t} state={state} node={node} description={description} words={cardWords} from={fromBelow} at={t.updatedAt} now={now} />}
          {(keysBelow ? askHeld && askRow : askShown) ? <AgentText compact inline {...threadSummarySource(t)} text={askRow} shortLinks testId="org-thread-popped-ask" /> : null}
        </> } : {})}
        detail={boxed
          ? <ThreadCardBoxes t={justSaid ? boxThread : t} sent={inPlace} boxes={beside.boxes} description={description} {...(lightCard ? { describedAbove: true as const, foot: lightFoot, ...(compact ? { compact } : {}) } : {})} decides={decides && !keysBelow} now={now} state={state} leave={leave} node={node} reply={boxReply} {...(tasks ? { tasks } : {})} {...(decision ? { decision } : {})} />
          : replyCard && replyBody && card
          ? <ThreadReplyBody t={t} entries={card.entries ?? []} holding={card.waiting.filter(isInterim)} desc={card.summary.whole ? card.summary : null} name={below.title} now={now} leave={leave} ackEach={unreadReplyAbove(t, now)} cardAck={carriedAck} decision={decidesHere(t)} tasks={tasks} />
          : detailShown?.trim() ? <AgentText compact pictures {...threadSummarySource(t)} text={detailDrawn ?? ''} shortLinks testId="org-thread-popped-summary" /> : undefined}
        status={(<>
          {/* What an agent did to it on its task's Threads: who, and one Undo there. */}
          <ThreadUndoLine t={t} state={state} />
          {until && <SnoozedUntil until={until} now={now} />}
          {/* Its agent flagged its words as no longer holding (threads_organize): one line of why. */}
          <ThreadOutdated t={t} />
          {t.can_answer_now === false && <p className="org-thread-stand-in-note" data-testid="org-thread-not-now">{below.found ? below.title : 'The task below'} is not running now: your reply is kept and goes to it when it is back.</p>}
          {!lightCard && <TaskChips t={t} state={state} words={cardWords} />}
          {approvals}
          <ThreadSentWords t={t} owner={below.title} justSent={justSent} said={(m) => saidThere(m) || (asRequests && inRequests.has(m.id))} />
          {!toThread && <WordsAtEnd t={t} asks={decidesHere(asks)} boxes={boxed ? boxes : null} to={boxReply} />}
          {shownFailure && <p className="org-thread-error" role="alert" data-testid="org-thread-popped-failed">{shownFailure}</p>}
          {/* Inside the card, above its answer row, where the node's own card has it. */}
          <ThreadSweepFoot on={sweepOn} />
        </>)}
        // A thread holding a decision letter is answered by the letter (its buttons, its box).
        // Greyed with a decision box, the box says the stay's word (DecisionStayLabel): never a second one here.
        answer={<>{(boxed && decision) || (lightCard && headSaysStay(stays, t.id)) ? null : <AckStayLabel m={stays} threadId={t.id} />}
          {/* A Compact call from its menu that did not go, on its own line of the answer row, where the node's own card says it:
              always, so a press after an earlier failed reply is never silent. */}
          <CardWriteFailure failure={compactFailed} />
          {!decision && heldAnswer}
          {!onItem && !decision && (<>
          {decidesHere(asks) && !isBoxless(t) && choices}
          {/* A result it holds for his thread here (core/org/thread-subject-pairs.ts): Acknowledge, as on his own cards, closes it on its task.
              Boxed, it stays while no box carries an Acknowledge of its own (review round 1, M2): never beside one,
              and it is the box's Acknowledge after the box (CardBoxFootAck). */}
          {!boxed && carriedAck && <button type="button" className="btn btn-sm btn-primary" data-primary="" data-testid="org-thread-ack" onClick={() => void leave.patch({ close: 'acked' })}>Acknowledge</button>}
          {/* Boxed, two or more boxes with their own Acknowledge: the card's own button reads them all (CardAckAll). */}
          {boxed && !(lightCard && !carriedAck) && <CardAckAll t={t} boxes={boxes} decides={decides} onAck={(p) => void leave.patch(p)} />}
          </>)}
          {!toThread && <CardEndField slot={slot} open={() => drawnBoxes().open} threadId={t.id} sent={inPlace} asked={onItem || decidesHere(asks) ? decisionOf(asks) : null}>{(own, atLast) => <>
          {own && field}
          {/* His words go to that task's session, not this node's: said before he sends (his words after, in that line or ThreadSentWords). */}
          {(own || atLast) && underField}
          </>}</CardEndField>}
          {keysBelow && !lightCard && decision && !isLetter && <CardAckAll t={t} boxes={boxes} onAck={(p) => ackEachBox(leave, p)} />}
          {!onItem && !decision && (<>
          {boxed && footKey && <CardBoxFootAck onAck={() => void leave.patch({ close: 'acked' })} />}
          </>)}
        </>}
        tools={lightCard ? <CardStayTools threadId={t.id} /> : <><CardStayTools threadId={t.id} /><OrgThreadSnooze title={t.title} current={until} onSnooze={(until) => void leave.patch({ snooze: until })} /><ThreadCardMenu t={t} /></>}
      />
      </AtPressRoot>
    </li>
    </ToolsInHead.Provider>
    </CardEarlierOpen.Provider>
    </CardHeadLine.Provider>
    </CardFieldSlotContext.Provider>
    </AnswerFieldsContext.Provider>
  );
}
