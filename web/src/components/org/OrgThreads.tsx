/**
 * Threads: the user's own requests to an Org node (Main, a VP, a lead), one thread per subject,
 * beside the Task and Brief views. Every request becomes a thread the user can acknowledge or follow
 * up on, and several requests about one subject go under the same thread. Walnut files every message
 * the user sends the node and puts the node's chat reply under it (src/core/org/thread-answers.ts);
 * the node keeps each thread's title and state.
 *
 * A card is kept short, so messages already replied to are not shown again: its title, the node's
 * summary (latest first, a sentence or two of background; Walnut's own line from the latest answer
 * until the node writes one, so the card reads without being opened), and only the node's answers the
 * user has not reacted to that the summary did not supersede (an older answer never sits under a
 * newer summary), each folded to a few lines with a Show more / Show less toggle on the answer
 * itself, so the control is next to the text it opens. What the user
 * already knew (src/core/org/thread-view.ts) is gone from the card; the whole conversation opens
 * from a toggle in the card body, numbered.
 *
 * A thread with nothing for the user is out of sight, as a closed one is: work that is only assigned
 * or under way is no news. Only needs and answered show (src/core/org/thread-view.ts shownToHim); a
 * reply from the user makes a thread working, so it leaves at once, and a working thread stays out
 * even with the node's chat answer on it, since the real reply comes later and until then there is
 * nothing to act on. One the node let sit too long comes back with a line saying so
 * (thread-view.ts threadOverdue; Walnut wakes the node first, thread-recheck.ts). A summary already naming a task keeps no
 * second chip for it, and one reply that covered several threads stays off every card.
 *
 *   a card     state, where it came from (thread-origin.ts), time, title; the summary; its tasks the summary does not name; the answers
 *              still news folded behind "N new answers"; Conversation (N messages); Acknowledge, Follow up (a message filed
 *              under it). His own messages still waiting for an answer are not echoed back on the
 *              card, since that they are unanswered is already known;
 *              they read in the conversation.
 *   its ask    a thread holding its task's own ask (core/org/thread-report-ask.ts) reads Needs you
 *              and its card is that ask (the one ask card, actions/AskCard.tsx, answered on the
 *              thread), its own summary under it
 *   Watching   the ones he (or the node) watches, a group of their own at the top (OrgThreadsWatching),
 *              each one ALSO in its own group, wearing the eye there (a watch adds a place and
 *              takes none away, like a task's watch); the user
 *              drags them into order, and a watch moves nothing else
 *   Snoozed    the ones he put aside (Snooze on a card, OrgThreadSnooze), each saying when it comes
 *              back; collapsed by default. A thread leaves the list and the tab's dot while snoozed
 *              and comes back on its date, or earlier on news (core/org/thread-view.ts snoozedNow)
 *   In progress  open but nothing for him (new, working, pending, or held since his Acknowledge,
 *              core/org/thread-ack-outcome.ts, its card saying what holds it): one quiet line at the bottom opens them;
 *              a thread whose decision a task already asks him reads pending with that task (askedIn,
 *              core/org/thread-task-ask.ts) and waits here too, its card naming the task: one decision, asked once
 *   Closed     the ones closed this week (kept a week, then deleted) open from one quiet line at
 *              the bottom, Reopen on each
 */
import { countRender, countRenderOf } from '@/utils/render-count';
import { useContext, Children, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useMinuteNow } from '@/utils/minute-clock';
import { OrgThreadsWatching, type WatchingCopy } from './OrgThreadsWatching';
import { WatchGrip } from './watch-grip';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { Task } from '@open-walnut/core';
import { cardMessages, cardView, changedForHimAt, exchangesOf, hasUnreadReply, messagesOnEntries, orderedForHim, plainLine, replyIsCardIn, sharedAnswers, watchedNow, watchingOf, type SummaryLine } from '@open-walnut/thread-view';
import { ICON_EYE, ICON_EYE_FILLED } from '@/components/common/Icons';
import { DisclosureButton } from '@/components/controls';
import { AgentText } from '@/components/common/AgentText';
import { useEntityClickHandler } from '@/hooks/useEntityClickHandler';
import { useAgentFileOpener } from '@/hooks/useAgentFileOpener';
import { THREAD_LIST_SOURCE, threadAnswerSource, threadOpenerSource, threadStandInSource, threadSummarySource } from './thread-text-source';
import { fullTime } from '@/utils/time';
import { useExperimental, useExperimentalFlags } from '@/hooks/useExperimental';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';
import type { AnswerSettle } from './OrgInlineAnswer';
import { SnoozedUntil } from './OrgThreadSnooze';
import { threadBadge } from './thread-badge';
import { AtWorkProvider, tasksOfThreads, useAtWork, useWorkingTasks, workingOf } from './at-work-hooks';
import { useThreadTasks } from './thread-tasks';
import { pickBrings, SeenElsewhere, threadOrigin } from './thread-origin';
import { ThreadOriginFilter, useThreadOrigin } from './ThreadOriginFilter';
import { PlacesColumn, whereWords, PlacesFoot, PlacesKey, usePlacesSeat, type OnPlaces } from './ThreadPlaces';
import { pickOf, placeViewer, useThreadPlaces } from './useThreadPlaces';
import { ThreadState } from './ThreadState';
import { useLastAnswer } from './last-answer';
import { CardHeadName, useCardNames, useConversations, useHeadBadge, useHeadStatus, useHeadLine, useStayHeld, useStayLive } from './ConversationStatus';
import { ThreadIdMark } from './ThreadIdMark';
import { bodyWithoutHead, bodyWithoutTitle, drawnOnNodeCard, entryWords, everyBoxText, sameWords } from './thread-tldr';
import { cardDescriptionOf } from './thread-description';
import { PoppedThreadCard } from './PoppedThreadCard';
import { noteInTriage } from './thread-triage';
import { useThreadLists } from './useThreadLists';
import { FeedLayer } from './FeedDots';
import { entryAcks, showsAcknowledge } from './thread-card-actions';
import { ThreadTriageGroup } from './ThreadTriageGroup';
import { TopicThreadBadge } from '@/components/topics/TopicThreadBadge';
import { ThreadLetterAnswer, answersLetter, useAnswersLetter } from './ThreadLetterAnswer';
import { ThreadChoiceAnswer, answersChoice } from './ThreadChoiceAnswer';
import { useThreadLinkInList } from './thread-link-in-list';
import { askThreadFocus, goToHim, useFocusedThread } from './thread-focus';
import { LeftWords } from './OneCardFoot';
import { useLeftUnsent } from './words-not-sent';
import { AskCard } from '@/components/actions/ActionNeeded';
import { AskCardFrame } from '@/components/actions/AskCard';
import { NoticeClose } from '@/components/common/NoticeClose';
import { pressKeepingFocus } from './ack-stay-focus';
import { THREAD_CLOSE_LABEL, ThreadFoldedItem, useThreadFold } from './thread-fold';
import { useTurnGroups } from './turn-groups';
import type { FoldPlace } from './thread-fold-default';
import { closedReason, type Writers } from './closed-reason';
import type { ServedStatus5 } from './conversation-status';
import { needsHim5, OPENER_KEY } from '../../../../src/core/org/thread-status5';
import { ThreadOrganize } from './ThreadOrganize';
import { ThreadOutdated } from './ThreadOutdated';
import { MergedThreadRow } from './MergedThreadRow';
import { Answer, CardEarlierOpen, CardHeadLine, CardWords, summarySays, WordsSayContext, titleOnly } from './thread-card-text';
import { AskedIn, FollowUp, NeedsAnswer, NoSessionReply, ThreadTools, type OnFollowUp } from './thread-card-answer';
import { useQuestionSeats } from './question-seats';
import { asAsked, asksHim, isBoxless, questionsDrawn } from './kept-question';
import { CardDecisionBoxes, decisionKindOf, type DecisionKind } from './thread-card-decision';
import { CardBoxFootAck, useCardBoxes } from './thread-card-boxes';
import { KeepReading } from './keep-reading';
import { cardAckKept, storedOfHeld } from './thread-card-boxes-model';
import { throughWith, throughWithEarlier, useOpenTillHeLeaves } from './open-till-he-leaves';
import { useReplacedLater } from './replaced-words-later';
import { boxKeysOf } from './thread-box-draft';
import { CardField } from './thread-card-field';
import { WordsAtEnd, sendsFrom, type BoxReplyTo } from './thread-box-reply';
import { ConversationList, type TimeListHandle } from './ThreadTimeList';
import { listToTop, ThreadNews, useTimeTurn } from './thread-news';
import { useForHim } from './time-for-him';
import { inTime, threadsByTime, wordsAt } from './thread-time-model';
import { ByTimeContext, DrawnSinceContext, InTimeContext, useDrawnSince } from './thread-by-time';
import { useCardFieldSlot } from './card-field-slot';
import { useFootSent } from './foot-sent';
import { boxesBesideSent, standingOf, useSends } from './sent-in-place';
import { KEYS_BELOW_CARD, KeysBelowPlace, useKeysBelow } from './keys-below';
import { LIGHT_CARD, ToolsInHead, useLightCard } from './light-card';
import { bringBack } from './request-pieces';
import { LightDetails } from './thread-light-details';
import { NewsLaterOf, useLiveLater, useNewsLater } from './useNewsLater';
import { LongAnswersOf, useLongAnswers } from './long-answer';
import { NewsKey } from './thread-light-news';
import { LightAckAll } from './thread-light-foot';
import { LightHead } from './thread-light-head';
import { LightReply, LightWordsAbove } from './thread-light-reply';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { takesBoxInput } from '../../../../src/core/org/thread-box-follow-up';
import { heldDecisionOf, saidBeforeHeld, wholeQuestion } from './thread-decision-words';
import { resolveTaskSessionId } from '@/utils/session-status';
import { backingNode, type WorkingTasks, THREAD_GROUPS, ackCardLine, backFromKnown, doneKind, drawnGroups, groupThreads, inAcknowledged, isKnown, resultOver } from '@open-walnut/thread-groups';
import { ThreadParentLine, useParentLine, useParentTool } from './ThreadParentLine';
import './done-kind-switch';
import { changeOnLine, ThreadUndoLine } from './ThreadUndoLine';
import { NO_CHIPS, TaskChips, useTasksNamed } from './ThreadTaskChips';
import { ThreadApprovals, useRevealApprovalThreads, useWaitingApprovals } from '@/components/approvals/ThreadApprovals';
import { waitingOn } from '@/components/approvals/thread-approvals';
import { CardListName, useKeptOpen } from './card-opens';
import { CardsSoon, cardKey, useDrawnSoon, useStandIn } from './cards-soon';
import { listKeyOf } from './thread-place-store';
import { KnownBlock } from './ThreadKnown';
import { OrgThreadsByState } from './OrgThreadsByState';
import { OrgThreadsFlat } from './OrgThreadsFlat';
import { useGroupsByState, type ThreadListPlace } from './thread-list-place';
import { useThreadListFolds } from './useThreadListFolds';
import { groupHasNews, replyUnreadOn, serverShows, type FoldMemory, type FoldName } from './thread-group-folds';
import { useThreadsHold } from './useThreadsHold';
import { useThreadsEmptyMark } from './threads-empty-mark';
import { useLeaveMotion } from './useLeaveMotion';
import { useAckStay, useCardOpen } from './useAckStay';
import { newsShows } from './ack-stay';
import { leftOnPress } from './thread-pressed';
import { backIds, heldIds } from './ack-stay-draw';
import { endOf } from './ack-stay-ends';
import { AtPressRoot, CardStayLabel, FoldStayHead, GoneStayLabel } from './stay-label';
import { STAY_LIVE } from '@/utils/stay-live';
import { CARD_ROWS } from './leave-motion-names';
import { CardWriteFailure } from './thread-write-failure';
import { moveLineSaid, useWentOf } from './thread-went';
import { holdStayPlaces, placesIn, type DrawnPlaces } from './stay-places';
import { staysForMove } from './leave-motion-stay';
import { ThreadCardId, useLeaveCard, useLeftNow, type CardLeave } from './useLeaveCard';
import { useOpenAtNewest } from '@/utils/open-at-newest';
import { ThreadLatest, ThreadYouAsked } from './thread-reply-card';
import { ThreadReplyBody } from './thread-reply-body';
import { firstAsk, latestLine, openCardLatest } from './thread-reply-card-model';
import { useOpenerFrom, useOtherWriter } from './thread-opener-from';
import { pressProps, ThreadTitle } from './thread-words-edit';
import { heldRows, holdWritten, useHeldRows } from './thread-words-held';
import { repliedIn, replyRows, useReplyHeld } from './thread-reply-held';
import { CardIdWordsOf, useRowWords, messageRowsOf, saysToHim } from './card-id-words';
import { requestBoxes } from './request-one-answer';
import { threadHoldsUnread, withUnreadDrawn } from './drawn-keys';
import { ackAnswersPatch, cardAckDrawn, cardAckPatch, cardDrawn, everyBoxAck, everyCardAckSeen } from './thread-card-ack';
// threads_ack_every_card: the page's flag into the card models (ack-every-card.ts).
import './ack-every-card-switch';
import { ackEachBox, CardAckAll } from './CardAckAll';
import { useCompactFailure } from './useThreadCompact';
import { useCardStreamSession, useLiftedLive, useLiveFor, useLiveIdsKey } from './card-stream';
import { liveHeadOf, liveInRows, liveRow, liveRows, useLiveRowsThread } from './card-live-thread';
import { useLiveShown } from './card-live-hold';
import { LiveLatestRoom, LiveRoom } from './card-live-words';
import { LiveOwnRow } from './thread-reply-entries';
import { Exchange, newLine, quoteOf } from './thread-exchange';
import { ThreadListBar } from './ThreadListBar';
import { ThreadWatchBar, useWatchBar, WatchesContext, WatchKey } from './ThreadWatchBar';
import { useWatchedThreads } from './useWatchedThreads';
import { hasWatchNews } from '../../../../src/core/org/thread-watch-news';
import { inTree, useCardsTree, useDrawnLists } from './thread-cards-tree';
import { OneCardView } from './OneCardView';
import { OneCardGuard } from './OneCardGuard';
import { useTreeRow } from './thread-tree-row';
import { ThreadSweepFoot, sweepFrameAttrs } from './thread-sweep-frame';
import { useThreadSweep } from './useThreadSweep';
import type { TimeNeeds } from './time-needs';
import { useNeedsHim } from './thread-needs-him';
import { ThreadsFound } from './threads-found';
import { sameItemProps, sameMinute } from './thread-item-same';
import { sameListProps } from './thread-list-same';
import { Ago, CardClockContext } from './card-clock';
import { LateLine, LateWords } from './card-late';
import { useCardsState } from './cards-state';
import { useAckStayAttrs, useAckStaysOf } from './ack-stay-store';
import '@/styles/org-threads.css';
import '@/styles/notice-card.css';

import { LoadingState } from '@/components/common/EmptyState';
import { COVER_LIST_PROPS } from './leave-motion-names';
import { useLostMarked } from './undelivered-answers';
import { useAskItem } from './answer-held';
import type { ActionItem } from '@open-walnut/user-status';

/** Where Walnut's stand-in summary line comes from (core/org/thread-view.ts SummaryLine). */
const STAND_IN_SOURCE: Record<Exclude<NonNullable<SummaryLine['from']>, 'none'>, (name: string) => string> = {
  answer: (name) => `From ${name}'s latest answer`,
  opener: (name) => `From ${name}'s post`,
  ask: (name) => `What you asked, in ${name}'s words`,
};
/**
 * The note under a stand-in summary. With a reply as its thread's reply (threads_reply_tag) the
 * node's latest answer is the card's text by design, so it has no note, and a post or his ask in
 * the node's words still says where the words come from, without the clause about a summary.
 */
function standInNote(from: keyof typeof STAND_IN_SOURCE, name: string, replyTag: boolean): string | null {
  if (!replyTag) return `${STAND_IN_SOURCE[from](name)}; ${name} has not written a summary yet`;
  return from === 'answer' ? null : STAND_IN_SOURCE[from](name);
}

interface Props {
  name: string;
  /**
   * The node's own task. Not where its threads' paths open: each block opens on the machine of the
   * session that wrote it (./thread-text-source.ts), never on the node's current one. A Follow up
   * goes to its session, so the box lists that session's / commands and sends files to its host.
   */
  owner?: Task;
  state: OrgThreadsState;
  tasks: readonly Task[];
  /** Send a message filed under this thread; null when the node has no chat yet. */
  onFollowUp: OnFollowUp;
  /** The clock its cards read; left out, the list keeps its own minute clock (minute-clock.ts). */
  now?: number;
  /** Where the list is drawn: whether its threads go in their state's groups (OrgThreadsByState) is that place's rule (thread-list-place.ts). */
  place: ThreadListPlace;
  /** Threads only: his messages not filed yet, drawn first in Pending triage (ThreadsOnlyView). */
  pending?: ReactNode;
  /** Threads only: the folds he opened on this task, kept for it alone (ThreadsOnlyView); left out, each view's own rule below. */
  foldMemory?: FoldMemory;
}

/** Held since his Acknowledge (its card says what holds it): no ask of a task (askedIn) or a task's thread below. */
const knownHere = (t: OrgThread): boolean => !t.askedIn && !t.owner && isKnown(t);

/** Why it is closed, in the words every closed row uses (closed-reason.ts), and when. */
const closedWords = (t: OrgThread, w: Writers, now: number): ReactNode => <>{`${closedReason(t, w)} \u00b7 `}<Ago at={t.closed!.at} now={now} /></>;

/** A held ask drawn outside the Threads view (ThreadAskCard): its answer predicted on the click, and the list's own tools left of its Snooze. */
export interface HeldAskSlot { onAnswer?: (id: string, said?: string) => AnswerSettle; tools?: ReactNode; /** thread-card-decision.tsx */ alone?: ActionItem }

/** A card drawn compact, its newest entry alone. `keysBelow`: with the list's own look (threads_keys_below), as a card under a chat reply is, and the lighter one above a chat (light-card.ts useLightAbove). */
export interface CompactCard { onShowAll: () => void; keysBelow?: boolean }

/** Between two parts of a card's meta line; a part of its own, so a phone's head, which shows the writer alone, drops it. */
const META_DOT = <span className="org-thread-meta-dot">{' \u00b7 '}</span>;

/** What takes his Reply from any box of the card `t`. Built here, so it holds these parts and no render of the card. */
const boxReplyOf = ({ owner, said, standing, stays, leave, t, onFollowUp }: { owner: BoxReplyTo['owner']; said: BoxReplyTo['said']; standing: BoxReplyTo['standing']; stays: boolean; leave: CardLeave; t: OrgThread; onFollowUp: NonNullable<Props['onFollowUp']> }): BoxReplyTo =>
  ({ owner, said, standing, ...(stays ? { stays: true as const } : {}), ...sendsFrom(leave, t, (text, images, box, press) => onFollowUp(t.id, text, images, box, undefined, undefined, press)) });

function ThreadCard({ t, all, shared, tasks, state, onFollowUp, name, now, snoozed, owner, focused, listed, onReadWhole, copy, foldable, askSlot, compact, foldPlace, inList }: {
  t: OrgThread; all: readonly OrgThread[]; shared: ReadonlySet<string>; tasks: readonly Task[];
  owner: Task | undefined;
  state: OrgThreadsState; onFollowUp: Props['onFollowUp']; name: string; now: number;
  /** It is put aside now (the Snoozed section): it says when it comes back. */
  snoozed: boolean;
  /** A chat message's thread line just opened it (thread-focus.ts): marked a moment. */
  focused: boolean;
  /** His view lists it now (thread-view.ts listedForHim): its group, and so its word. */
  listed: boolean;
  /** Where the card is drawn in a bound room (the top of a chat): its title opens it whole elsewhere (its Conversation still unfolds in place). */
  onReadWhole?: () => void;
  /** Drawn in Watching, beside its own group's card. */
  copy?: WatchingCopy;
  /** Its × folds it to one line in this list (thread-fold.tsx); off where its room folds as a whole (the top of a chat). */
  foldable: boolean;
  askSlot?: HeldAskSlot;
  /** Drawn compact above a chat: the newest entry alone (thread-reply-entries.tsx). */
  compact?: CompactCard;
  /** Where the list draws it, for the fold its word starts with (thread-fold-default.ts). */
  foldPlace?: FoldPlace;
  /** Drawn in a Threads list, where his input lets a held latest line go (thread-fold.tsx `inList`). */
  inList: boolean;
}) {
  countRenderOf('ThreadCard', t.id);
  // Its grey read for this card alone (ack-stay-store.tsx): another card's press never draws it.
  const stayAttrs = useAckStayAttrs(t.id);
  // The reply is the card (threads_reply_is_card, thread-reply-card.tsx), in force as the server reads it (thread-reply-view.ts replyIsCardIn).
  const replyCard = replyIsCardIn(useExperimentalFlags());
  // The words its session writes now (threads_card_stream, card-stream.ts), until stored: a typed live row of the
  // row models only, built from `rows` (card-live-thread.ts); every other reader reads the stored thread `t`.
  // Drawn once the page holds a read of the node begun after them (card-live-hold.ts), so they never move.
  // None while his reply holds the card as at his press (useStayLive): that picture has no message of his to file them under, so they
  // took the place of the decision's own words until they were stored (2026-12-24). They come under his question when the hold ends.
  const liveNow = useLiveFor(t), liveSid = useCardStreamSession(), live = useLiveLater(t.id, useStayLive(t.id, useLiveShown(t, liveNow && replyCard && !t.closed ? liveNow : null, liveSid, owner?.id)));
  const rows = useLiveRowsThread(t, live, liveSid);
  // Its reply and the answers he has not seen, opened, are there again after a reload of the page (card-opens.ts); a Watching copy is a card of its own.
  const cardName = `${t.id}${copy ? '-watching' : ''}`;
  /** The whole conversation shown, in place of what the card keeps. What he is done with is in it, so a reload folds it. */
  const headRef = useRef<HTMLDivElement>(null), heldIn = useRef<readonly string[] | undefined>(undefined);
  const [open, setOpen] = useOpenTillHeLeaves(headRef, () => throughWith(t, Date.now(), heldIn.current));
  // Opened, it shows its newest message (in its own box above the chat, else brought into view in the list).
  const conversationRef = useRef<HTMLOListElement>(null);
  // Opened from the You asked line (threads_reply_is_card): at that message, else at the newest.
  const [openAt, setOpenAt] = useState<string | null>(null);
  useOpenAtNewest(conversationRef, open, openAt);
  /** The answers he has not seen, unfolded under the summary (folded by default). */
  const [unfolded, setUnfolded] = useKeptOpen(cardName, 'unfolded');
  const closed = !!t.closed;
  const watched = watchedNow(t);
  const inBar = useWatchBar(), watchKey = inBar && !closed && !copy ? <WatchKey t={t} state={state} /> : null;
  const domId = cardName;
  // Every control below that takes the card out of his sight goes through this one path (useLeaveCard.ts).
  const leave = useLeaveCard(state, t.id);
  // A Compact call from its menu that did not go (threads_compact, useThreadCompact.ts): said on the same line.
  const compactFailed = useCompactFailure();
  // The one card (experiment threads_one_card, core/org/one-card.ts); off, the card as before it.
  const oneCard = useExperimental('threads_one_card');
  // A task's question is a thread (experiment ask_threads): its held ask is drawn as under the one card.
  const askThreads = useExperimental('ask_threads');
  const holds = oneCard || askThreads;
  // A reply is its thread's reply (experiment threads_reply_tag): the stand-in note says less (standInNote).
  const replyTag = useExperimental('threads_reply_tag');
  // A stack of boxes, one per follow-up of his (experiment threads_card_boxes, thread-card-boxes.tsx), with the reply as the card.
  const boxed = useExperimental('threads_card_boxes') && replyCard;
  // Drawn lighter (threads_light_card, light-card.ts), compact above a chat too.
  const light = useLightCard() && boxed;
  // In a Threads list with the sweep on (threads_sweep, thread-sweep-frame.tsx): its frame takes the sweep's focus, its foot says what Enter does.
  const sweepOn = useExperimental('threads_sweep') && inList && !copy;
  // Its head names it, its title and its line (threads_conversation_status, amendment 1): its decision box says neither again.
  const names = useCardNames();
  // Its decision is asked in a task (core/org/thread-task-ask.ts): the card says where, not Needs you.
  const asked = !closed && !!t.askedIn;
  // A question it keeps open while the agent is at work again is asked as any other (kept-question.ts).
  const asks = asAsked(t);
  const letter = useAnswersLetter(t);
  // It holds a Board choice (experiment brief_off): the card IS that choice, answered on its Board.
  const choice = !closed && answersChoice(asks);
  // It holds the task's own ask (core/org/thread-report-ask.ts): the card IS that ask, with its box.
  const held = holds && !closed && !asked ? t.heldAsk : undefined;
  // Any kind of item: the task's ask, a question or a prompt its session waits on (taskAskNow).
  const askItem = useAskItem(t, owner), heldItem = held ? askItem : undefined;
  // The decision's words, each once (thread-decision-words.ts): its question only where the title does
  // not say it, its background above the choices (the node's own words for it, whole), and nothing of
  // it under the field; a summary that is a follow-up's answer or an earlier update stays in its box.
  const heldQuestion = held ? wholeQuestion(heldItem, held.ask) : undefined;
  const heldWords = useMemo(() => (held ? heldDecisionOf(t, heldQuestion ?? '', shared) : null), [held, heldQuestion, t, shared]);
  // Its item a step behind: the question (unless the title says it) and the description, in the agent's own rendering.
  const heldOver = held ? heldWords?.boxReply ?? saidBeforeHeld(t) : undefined;
  const heldText = held ? [heldWords?.questionInTitle ? '' : held.ask, heldWords?.detail ?? ''].filter((x) => x.trim()).join('\n\n') || held.ask : '';
  // It waits on him: the one ask card's answer row (its choices, the box, Snooze), never Acknowledge,
  // which is only for a card that asks no choice.
  const needs = (oneCard || !!held) && !closed && !asked && asks.state === 'needs';
  // He acknowledged it (core/org/thread-known.ts): once placed,
  // the card says where it went and why, and what it waits on in place of its summary.
  // His Acknowledge covers what was on the card then: a reply written after it is his to read, so the
  // card draws it with its own Acknowledge and the word of its state, never as held since (S1).
  const replyAfterAck = knownHere(t) && hasUnreadReply(t, {}, now);
  const known = knownHere(t) && !replyAfterAck;
  const ackSays = !asked && !t.owner && !replyAfterAck ? ackCardLine(t) : null;
  // Why it is in his list again, until he has read what brought it: news since he acknowledged, or since it was closed (core/org/news-opens-card.ts).
  const back = backFromKnown(t) ? { from: 'known', word: 'New since you acknowledged', why: 'You acknowledged it while its work ran; it came back with something new' }
    : t.openedAgain && !t.closed && (needsHim5((t as ServedStatus5).status5?.thread) || t.state === 'needs' || hasUnreadReply(t, {}, now)) ? { from: 'closed', word: 'New since it was closed', why: `${closedReason({ closed: t.openedAgain.was, title: t.title }, { name, node: owner?.id, backing: backingNode(owner), tasks }).replace(/[.\s]+$/, '')}. It opened again with something new for you.` } : null;
  // Its word and dot are its group's (core/org/thread-groups.ts, thread-badge.ts); while a reply is written, the live state's (liveHeadOf).
  // With threads_conversation_status on, its word and dot are the thread's status from its conversations, its group and all it drives the list's;
  // while a reply is written the live word wins (the stored conversations say where it stood before). Off: the list's badge itself.
  // Its state, its folded line and its fold read this one badge (the fold reads only its group, the word it stands for and triage).
  // His reply or choice on its decision holds the head as at his press for the stay (useStayLive): never Working under his hand.
  const head = liveHeadOf(t, live);
  const listBadge = threadBadge(head, listed, now, useAtWork(), backingNode(owner), shared);
  const elsewhere = useContext(SeenElsewhere);
  const origin = threadOrigin(t, name, elsewhere);
  // In a bound room a click on its title reads it whole elsewhere (onReadWhole); in a list, it unfolds in place. In Watching, one line that opens the card in place, so a few watched threads never push Needs you down.
  const [copyOpen, setCopyOpen] = useOpenTillHeLeaves(headRef, () => throughWith(t, Date.now()));
  const folded = !!copy && !copyOpen;
  const toggleOpen = () => { setOpenAt(null); setOpen(!open); };
  const onHead = () => (copy ? setCopyOpen(!copyOpen) : onReadWhole ? onReadWhole() : toggleOpen());
  // Its "Needs you" goes to the message that does, so the unread one is found without scrolling, a folded card opened first.
  const onHeadPress = (e: MouseEvent<HTMLElement>) => {
    const card = e.currentTarget.closest<HTMLElement>('.org-thread');
    if (copy || onReadWhole || !(e.target as Element).closest('[data-testid=org-thread-state]')) onHead();
    else if (!open) { onHead(); requestAnimationFrame(() => goToHim(card)); } else if (!goToHim(card)) onHead();
  };
  // With the switch on the summary is the description, whole, and the answer it is is not among the new answers again.
  // A message let go a day after it came joins the card by the clock alone (thread-view.ts uncheckedJoin).
  const onCard = cardMessages(t), letGo = onCard.length;
  const card = useMemo(() => cardView(t, shared, replyCard ? { reply: true } : undefined), [t, shared, replyCard, letGo]); // eslint-disable-line react-hooks/exhaustive-deps -- letGo: what cardView reads of the clock
  const desc = replyCard && card.summary.whole ? card.summary : null;
  const latest = replyCard ? latestLine(t, desc) : null;
  const rowCard = useMemo(() => (rows ? cardView(rows.t, shared, replyCard ? { reply: true } : undefined) : card), [rows, shared, replyCard, card]);
  const bodyDesc = rows && replyCard && rowCard.summary.whole ? liveRow(rowCard.summary) : desc;
  // Phase 2: its unread entries, oldest first, each whole, his messages on holding words among them as still waiting
  // (thread-reply-entries.tsx); its own Acknowledge: one rule with the results group's guard (thread-card-ack.ts).
  const ackGates = { replyCard, asked: !!asked, held: !!held, known, needs, choice, letter: !!letter };
  const { entries, holding } = useMemo(() => { const d = cardDrawn(rowCard, ackGates); return { entries: liveRows(d.entries), holding: liveRows(d.holding) }; }, [rowCard, replyCard, asked, held, known]); // eslint-disable-line react-hooks/exhaustive-deps -- the gates it reads
  const headLatest = replyCard ? openCardLatest(head, desc) : null;
  const drawn = entries.length > 0 || holding.length > 0;
  const ackPatch: OrgThreadPatch | null = cardAckPatch(t, card, ackGates);
  // The card's own Acknowledge is drawn (the actions row below): an entry's key is then the quiet one.
  const cardAck = cardAckDrawn(t, ackGates, ackPatch);
  // Boxed (threads_card_boxes): its follow-ups as boxes; an acknowledged card keeps its acknowledgement, its words behind Earlier. Worked out once: the footer asks them too.
  // Turning into a decision changes no box (2026-12-07): a card that holds its task's ask draws the
  // boxes of the thread as stored (storedOfHeld); one asked in a task keeps its own. Its decision is one
  // box among them, by when it was asked (thread-card-decision.tsx; 2026-12-08, round 2, B1 and B3).
  const storedThread = useMemo(() => (held ? storedOfHeld(rows?.t ?? t, heldWords?.boxReply ?? null) : rows?.t ?? t), [held, rows, t, heldWords?.boxReply]);
  // Its slot, where the open decision registers its words send (card-field-slot.ts): one per card, kept across kinds. With it what he sent from
  // the card now: from its foot it is a message of the thread at once (foot-sent.ts).
  const fieldSlot = useCardFieldSlot();
  // Folded while the server still files it, the card draws no field: its record stays for as long as the slot that shows it does.
  useSends(t.id);
  const boxThread = useFootSent(storedThread, fieldSlot.sent), justSaid = boxThread !== storedThread;
  // The same words in the stored thread, which every reader of the card gets (card-live-thread.ts: the rows thread builds row models alone).
  const readThread = useFootSent(t, fieldSlot.sent);
  const boxView = useMemo(() => (held || justSaid ? cardView(boxThread, shared, replyCard ? { reply: true } : undefined) : rowCard), [held, justSaid, boxThread, shared, replyCard, rowCard]);
  const boxCard = useMemo(() => (known && !justSaid ? { ...card, entries: [], waiting: [] } : boxView), [card, boxView, known, justSaid]);
  const decisionKind: DecisionKind | null = !boxed ? null : decisionKindOf({ t: asks, held: !!held, item: !!heldItem && !!owner, oneCard, letter: answersLetter(asks), choice });
  const drawnBoxes = useCardBoxes(boxThread, boxCard, shared, decisionKind ? (decisionKind === 'needs' ? true : 'after') : false, now);
  // A formal thread's Description (thread-description.ts), decided once here for its head and its boxes (review r1 of 2026-12-18, P3).
  // Held as before his press while his stay holds (useStayHeld): a summary his press read never comes in as a new row under his hand.
  const description = useStayHeld(t.id, useMemo(() => (names && boxed && (!compact || light) ? cardDescriptionOf(t) : null), [names, boxed, compact, light, t]));
  // Each box is its message's row (thread-message-rows.ts); threads_ack_every_card: every unread word for him has its own Acknowledge (a closed card's too).
  const everyOn = useExperimental('threads_ack_every_card');
  const rowWords = useRowWords(t, description?.text);
  // The card's own Acknowledge, were no row to keep a key (footAck below): what reads an unread row that only repeats its head (messageRowsOf).
  const ownKey = boxed && cardAck && showsAcknowledge(t) && !!ackPatch && saysToHim(drawnBoxes, rowWords);
  // threads_request_response: an answer filed under several of his messages is whole in one of them and read once (request-one-answer.ts).
  const requestsOn = useExperimental('threads_request_response');
  const once = useKeysBelow() && requestsOn && (!compact || light);
  const rowsNow = useMemo(() => messageRowsOf(everyOn ? everyBoxAck(drawnBoxes) : drawnBoxes, rowWords, ownKey), [everyOn, drawnBoxes, rowWords, ownKey]);
  // Compact, it draws one message, one he has not read while there is one, and its key names that one (drawn-keys.ts).
  const one = requestsOn && boxed && !!compact && !light;
  const conv = useConversations(once || one ? t : undefined);
  const boxes = useMemo(() => (once ? requestBoxes(rowsNow, readThread, conv) : one ? withUnreadDrawn(rowsNow, t, conv) : rowsNow), [once, one, rowsNow, t, readThread, conv]);
  // It waits on his decision: said once, to its own "Acknowledge n replies" and to its boxes (a combined box asks whether that key is drawn).
  const decides = !!decisionKind;
  // It asks him all the same with each question in its Request and none in the decision's box: a field of its own comes at its end for neither.
  const asksIn = decides || (isBoxless(t) && asksHim(t));
  // A boxed card never loses its only Acknowledge (review round 1, M2): with no box carrying one, the
  // footer keeps one plain Acknowledge where the card without boxes has its own (all answers read, a
  // done card's quiet one), sending the same patch. With two or more boxes carrying their own, the card
  // adds "Acknowledge n replies" (CardAckAll); with one, that box's is the card's only one.
  const footAck = cardAckKept(boxed, boxes) && (!boxed || saysToHim(drawnBoxes, rowWords)) && !(one && threadHoldsUnread(conv));
  const headStatus = useHeadStatus(t);
  const badge = useHeadBadge(listBadge, live ? null : headStatus);
  // threads_ack_every_card, a card drawn without boxes: an unread word it shows with no key of its own gets the card's
  // Acknowledge, reading exactly the unread words drawn (never a close, a state or a decision). None on the compact card (it draws one entry).
  const everySeen = everyOn && replyCard && !boxed && !compact && !live ? everyCardAckSeen(t, { entries, holding }, { ackEach: entryAcks(t, { entries: entries.length, holding: holding.length, needs }), decision: needs, cardAck: cardAck && showsAcknowledge(t) && !!ackPatch }) : null;
  const everyAckKey = everySeen && <button type="button" className="btn btn-sm btn-primary" data-primary="" data-testid="org-thread-ack-every" onClick={() => void leave.patch(ackAnswersPatch(everySeen))}>{everySeen.length > 1 ? `Acknowledge all \u00b7 ${everySeen.length}` : 'Acknowledge'}</button>;
  // The answer being written in none of the rows drawn (asked, held, acknowledged): one live row of its own, where its words go (F1).
  const liveOwn = !!live && !liveInRows(boxed ? [boxes.decision, ...boxes.open, ...boxes.earlier] : drawn ? [...entries, ...holding] : bodyDesc && !asked && !held && !known ? [bodyDesc] : []);
  // The card's own reply field at its end, after its boxes (threads_box_input; thread-card-field.tsx), while it asks him
  // nothing: its sends file under the newest box that takes words, read at each send. By the
  // thread's own state (takesBoxInput), the server's rule, never this card's drawing of it.
  const boxInputOn = useExperimental('threads_box_input') && boxed && !!onFollowUp;
  // Its messages' keys at their bottom, its name pinned, its field then its Acknowledge at the end (keys-below.ts); never in the bounded card above a chat (KeysBelowPlace).
  const below = useKeysBelow() && boxed;
  const boxInput = boxInputOn && takesBoxInput(t);
  // What he just sent from a Reply is said there, or by its box: never both (sent-in-place.ts).
  const beside = useMemo(() => boxesBesideSent(boxes, fieldSlot.sent), [boxes, fieldSlot.sent]);
  const inTimeView = !!useContext(InTimeContext);
  // His Reply from any of its boxes, a closed card's too (thread-box-reply.tsx).
  // In the Time view and on a card drawn as Requests what he sent stands where he wrote it.
  const stays = inTimeView || once;
  const standing = useMemo(() => standingOf(fieldSlot.sent, stays, beside.said), [fieldSlot.sent, stays, beside.said]);
  const boxReply = useMemo(() => (boxInputOn ? boxReplyOf({ owner, said: beside.said, standing, stays, leave, t, onFollowUp: onFollowUp! }) : null), [boxInputOn, owner, beside.said, standing, stays, leave, t, onFollowUp]);
  const onEntries = useMemo(() => new Set([...messagesOnEntries(entries), ...holding.flatMap((x) => x.messages.map((m) => m.id))]), [entries, holding]);
  // The boxes' own props, the decision's aside (thread-card-decision.tsx gives those).
  // `holds`: in a Threads list his press on its decision holds the boxes above the box he pressed in (thread-box-held-above.ts).
  // The lighter card's foot (thread-light-foot.tsx): a reply to the thread, and one Acknowledge for every answer.
  const [replies, setReplies] = useKeptOpen(cardName, 'replies'), parentTool = useParentTool(t, all, owner?.id);
  const lightFoot = light ? {
    reply: boxInput ? <LightReply t={asks} owner={owner} leave={leave} boxes={boxes} asks={asksIn} slot={fieldSlot} now={now} reply={boxReply} post={(text, images, box, press) => onFollowUp!(t.id, text, images, box, undefined, undefined, press)} open={replies} onOpen={setReplies} /> : null,
    ack: closed ? null : <LightAckAll t={t} boxes={boxes} onAck={(p, some) => (decides || some ? ackEachBox(leave, p) : void leave.patch(p))} />,
  } : undefined;
  const boxProps = { t: readThread, sent: fieldSlot.sent, now, state, leave, tasks, decides: decides && !below, description, ...(light ? { describedAbove: true as const, foot: lightFoot } : {}), ...(owner ? { node: owner.id } : {}), chatSid: owner ? resolveTaskSessionId(owner) : null, holds: inList, reply: boxReply, ...(compact ? { compact } : {}) };
  const hisFirstAsk = replyCard ? firstAsk(t) : null;
  // His first message drawn in an entry needs no line pointing at it.
  const hisFirst = hisFirstAsk && !onEntries.has(hisFirstAsk.id) ? hisFirstAsk : null;
  // The "You asked" line above the card's words: the live entry never draws his message a second time,
  // nor a closed card one that is only its title (the head says it: bubblesOf, the boxes' rule).
  const youAsked = replyCard && hisFirst && !asked && !held && !known && !(t.closed && titleOnly(hisFirst, t)) ? hisFirst : null;
  // The summary its body draws whole right under the head (the branches below): its TLDR there is not drawn again (CardHeadName `shown`).
  // Its words never say its title again (thread-tldr.ts bodyWithoutTitle): the summary drawn below, as drawn.
  // Walnut's stand-in (the node's newest words made one line, thread-view.ts cardView) loses its title block before it is
  // made one line: flat, the title runs into the next sentence and is drawn again (2026-12-19, a closed card's opener).
  const standInFrom = card.summary.by === 'walnut' ? (card.summary.exchange?.answer?.text ?? card.summary.exchange?.opener?.text) : undefined;
  const summaryShown = standInFrom ? plainLine(bodyWithoutTitle(standInFrom, t.title)) : bodyWithoutTitle(card.summary.text, t.title);
  const bodyWhole = boxed || youAsked ? null
    : replyCard && (drawn || (bodyDesc && !asked && !held && !known)) ? (drawn ? null : bodyDesc ? bodyWithoutTitle(bodyDesc.text, t.title) : null)
    : !asked && !held && !known && card.summary.by === 'node' ? summaryShown : null;
  const unread = card.unread;
  // The footnote names where Walnut's stand-in words came from: none with no words drawn (its title taken out, review r1 of 2026-12-19).
  const standIn = card.summary.from && card.summary.from !== 'none' && summaryShown.trim() ? standInNote(card.summary.from, name, replyTag) : null;
  // It sat too long with nothing from the node: the card says so (core/org/thread-view.ts threadOverdue).
  const quietAck = doneKind(t);
  // The tasks the summary already shows as pills get no second chip.
  const inWords = useTasksNamed(desc ? desc.text : t.reply);
  const chips = useMemo(() => {
    if (!t.tasks?.length) return [];
    const named = new Set(inWords);
    // A task a handed-on row shows as its chip is named there, once (thread-reply-entries.tsx HandedTo).
    for (const x of holding) for (const id of x.answer?.handedTo ?? []) named.add(id);
    // Boxed: every box that shows its handed-to chips (a real answer that hands a part on, too).
    if (boxed) for (const b of [...boxes.open, ...boxes.earlier]) for (const id of b.handedTo ?? []) named.add(id);
    return t.tasks.filter((id) => !named.has(id) && id !== t.askedIn?.task);
  }, [t.tasks, inWords, t.askedIn?.task, holding, boxed, boxes]);
  const everyExchange = useMemo(() => exchangesOf(t), [t]);
  // With entries drawn the conversation folds only what they do not show (Earlier).
  const exchanges = useMemo(() => (drawn ? everyExchange.filter((x) => (x.opener ? !entries.some((e) => e.kind === 'opener') : !x.messages.some((m) => onEntries.has(m.id)))) : everyExchange), [everyExchange, drawn, entries, onEntries]);
  // The messages the conversation alone shows: the others stand on the card, folded or not.
  heldIn.current = drawn ? exchanges.flatMap((x) => [...(x.opener ? [OPENER_KEY] : []), ...x.messages.map((m) => m.id)]) : undefined;
  const follows = t.follows ? all.find((x) => x.id === t.follows) : undefined;
  // A message joined only for its timing is not on the card until the node checked it (thread-view.ts uncheckedJoin).
  const last = onCard[onCard.length - 1] ?? t.opener;
  const count = drawn ? exchanges.reduce((n, x) => n + (x.opener ? 1 : x.messages.length), 0) : onCard.length + (t.opener ? 1 : 0);
  // With entries drawn, the answers he acknowledged one by one are in Earlier: its line says so (U6), so a gap in the numbers reads.
  const acked = drawn ? exchanges.filter((x) => !x.opener && x.messages.some((m) => m.readAt)).length : 0;
  // A thread a task opened names that task, never its id (thread-opener-from.ts).
  const from = useOpenerFrom(t.opener);
  // Its last change was another task's (its title, its line, its state): the meta line names it.
  const hasParent = !!useParentLine(t, all);
  // A card another's write took (gone-stay.ts) names who wrote before that: what took it is its own label's, and its head wraps as it did.
  const stayNow = useAckStaysOf((m) => m.stays.get(t.id));
  const stoodBy = stayNow?.gone ? stayNow.row.by ?? '' : null;
  const writer = useOtherWriter(stoodBy ?? t.by, owner?.id);
  const lastAt = (inTimeView ? wordsAt(t) : changedForHimAt(t)) || (writer ? t.updatedAt : last?.at ?? t.updatedAt); // the time the list sorts by (newest first), so the heads read in order down the list
  // Its × (a Watching copy's folds it back to its line): one line here; a chat's thread link (focused) opens it.
  // threads_fold_by_state: it starts folded by its word, never while its answer is on its way (thread-fold.tsx).
  const fold = useThreadFold(t, badge, foldable && !copy, { focused, place: foldPlace, live: !!liveNow, sid: liveSid, latest: latest?.from === 'latest', inList, status: headStatus?.status, boxKeys: useMemo(() => boxKeysOf(boxed ? boxes : null), [boxed, boxes]) });
  // Its boxes behind Load earlier, open or not: kept here, so its head counts them only while they show (thread-card-text.tsx CardEarlierOpen).
  const [earlierOpen, setEarlierOpen] = useOpenTillHeLeaves(headRef, () => throughWithEarlier(t, boxes, Date.now()));
  const earlier = useMemo(() => [earlierOpen, setEarlierOpen] as const, [earlierOpen]);
  // Every whole text the card draws besides its title: its head's line is none of them whole (thread-tldr.ts drawnOnNodeCard).
  // Folded in Watching it draws its head alone; its latest line counts only while the head draws it.
  const headDrawn = drawnOnNodeCard({
    folded, body: bodyWhole, latest: names || fold.latestHeld ? null : headLatest?.text, boxes: boxed ? boxes : null,
    decision: decisionKind ? { detail: heldWords?.detail, summary: desc?.text } : null,
    held: held && !boxed ? heldText : null, description: description?.text,
    entries: boxed ? null : [...(drawn ? entryWords(entries, holding) : []), heldOver], earlierOpen,
    questions: boxed ? questionsDrawn(t, !!decisionKind && !held, decisionKind && held ? held.ask : undefined) : [],
  });
  // Folded, its row skips the same box sentences its open head does (thread-tldr.ts everyBoxText): one line both ways.
  const headBoxWords = useMemo(() => everyBoxText(boxed ? boxes : null), [boxed, boxes]);
  // The line its head draws (useHeadLine, held as CardHeadName holds it), the one its replies read: its latest line is not drawn again under it.
  const headLine = useHeadLine(t, { drawn: headDrawn, desc, hold: fold.nameHeld, answer: useLastAnswer(t) });
  useCardOpen(t.id, fold.seen && !folded);
  // The lighter head, and what its latest line opens (thread-light-head.tsx).
  const lightHead = light && !folded, [details, setDetails] = useRowDisclosure(`thread-details\n${t.id}`, false), detailsId = `${domId}-details`;
  if (fold.folded) return <ThreadFoldedItem t={t} badge={badge} onShow={() => pressKeepingFocus(fold.show)} latest={latest?.text} desc={desc} description={description?.text} {...(boxed ? { boxWords: headBoxWords } : {})} unread={fold.byState && replyUnreadOn(t, now)} byDefault={fold.byDefault} writing={!!live?.writing} />;
  // Nor its opening sentence again in the summary drawn under it (bodyWithoutHead); its boxes and conversation read it from CardHeadLine.
  const summaryDrawn = bodyWithoutHead(summaryShown, headLine);
  // Nor the title again: a latest that is its title word for word gave way on the head's line, and is not drawn under it either.
  const latestShown = !!headLatest && !fold.latestHeld && !sameWords(headLatest.text, headLine) && !sameWords(headLatest.text, t.title);
  // threads_keys_below: a card moved here says from where, whole, on a line of its own under its name; beside the name it was cut.
  const movedLine = below && !folded && !closed && !!t.movedFrom;
  const movedSaid = changeOnLine(t, hasParent)?.kind === 'move'; // a move he can take back is said by the Undo's own line
  const wordsAbove = light && compact ? { field: <LightWordsAbove t={asks} asks={asksIn} boxes={boxes} reply={boxReply} /> } : null;
  const close = (copy ? (copyOpen ? () => setCopyOpen(false) : undefined) : foldable ? fold.fold : undefined);
  // Its head's line, handed to every reply and answer drawn in it (CardHeadLine), around the card so its rows stay its own children.
  return (
    <ToolsInHead.Provider value={lightHead}>
    <LateWords t={t} tasks={tasks} name={name} now={now} off={closed || snoozed} light={light}>
    <CardHeadLine.Provider value={headLine}>
    <CardEarlierOpen.Provider value={earlier}>
    <li ref={copy ? copy.setNodeRef : fold.cardRef} style={copy?.style} className={`org-thread${closed ? ' is-closed' : ''}${open ? ' is-open' : ''}${snoozed ? ' is-snoozed' : ''}${watched ? ' is-watched' : ''}${copy?.dragging ? ' is-dragging' : ''}${focused ? ' is-focused' : ''}${known ? ' is-known' : ''}${close ? ' has-close' : ''}${boxed ? ' is-boxed' : ''}${below ? ` ${KEYS_BELOW_CARD}` : ''}${light ? ` ${LIGHT_CARD}` : ''}`} data-testid="org-thread" data-thread-id={t.id} data-owner={t.owner?.task_id} data-focused={focused ? 'true' : undefined} data-state={closed ? 'closed' : head.state} data-asks={asksHim(t) ? '' : undefined} data-group={badge.group} data-acked-at-work={known ? 'true' : undefined} data-back-from-known={back ? 'true' : undefined} data-snoozed={snoozed ? 'true' : undefined} data-watched={watched ? 'true' : undefined} data-copy={copy ? 'watching' : undefined} data-folded={folded ? 'true' : undefined} data-asked-in={asked ? t.askedIn!.task : undefined} data-held-ask={held ? held.id : undefined} {...stayAttrs} {...sweepFrameAttrs(sweepOn)}>
      {/* Its slot for a stay label drawn at his press: a plain child of the card, so it leaves with it (stay-label.tsx). */}
      <AtPressRoot scope={CARD_ROWS}>
      {below && inList && <KeepReading t={t} head={headRef} says={[t, headLine, writer, badge.label]} stay={stayNow} />}
      {copy && <WatchGrip title={t.title} copy={copy} />}
      {close && !lightHead && <NoticeClose onClose={() => pressKeepingFocus(close)} label={THREAD_CLOSE_LABEL} testId="org-thread-close" className="org-thread-close" live={light} />}
      {close && !copy && <FoldStayHead threadId={t.id} />}
      {!lightHead && (
      <div ref={headRef} {...pressProps(onHead)} onClick={onHeadPress} className="org-thread-head" data-peek-row="" aria-expanded={copy ? copyOpen : open} aria-controls={copy ? undefined : `${domId}-conversation`} data-testid="org-thread-head">
        <ThreadState badge={badge} threadId={t.id} />
        <NewsKey thread={t.id} />
        <span className={`org-thread-meta${writer ? ' has-writer' : ''}`}>
          {/* Its own group's copy says it is also in Watching; the Watching copy needs no word for it. */}
          {watched && !copy && !watchKey && (<>
            <span className="org-thread-watch" data-testid="org-thread-watched" title={t.watched!.by === 'human' ? 'You watch this thread: it is also in Watching' : `${name} watches this thread: it is also in Watching`}>
              {ICON_EYE_FILLED}<span className="org-thread-watch-who">{t.watched!.by === 'human' ? 'Watching' : `Watched by ${name}`}</span>
            </span>{META_DOT}
          </>)}
          {/* Where it came from, on every card: this task's own (his message, or its agent opened it), or a task below (thread-origin.ts). */}
          {!movedLine && <><span className="org-thread-from" data-testid="org-thread-from" data-origin={origin.from} title={origin.hover}>{origin.words}</span>{META_DOT}</>}
          {back && <span className="org-thread-back" data-testid="org-thread-back" data-from={back.from} title={back.why}>{back.word}{META_DOT}</span>}
          {writer && <span className="org-thread-writer" data-testid="org-thread-writer" title={`${writer} wrote on this thread last`}><span className="org-thread-writer-lead">Updated </span>by {writer}</span>}{writer && META_DOT}
          {known && !inTimeView
            ? <span className="org-thread-time" data-testid="org-thread-time" title={fullTime(t.ackedAt)}>You acknowledged {'\u00b7'} <Ago at={t.ackedAt!} now={now} /></span>
            : <span className="org-thread-time" data-testid="org-thread-time" title={fullTime(lastAt)}>{writer ? '' : 'updated '}<Ago at={lastAt} now={now} /></span>}
        </span>
        {/* A press renames an open card; folded in Watching, or read whole elsewhere, a press opens it. */}
        <ThreadTitle t={t} {...(folded || onReadWhole ? {} : { state })} {...(watchKey ? { after: watchKey } : {})} />
        {/* Its TLDR under the title, whatever it holds (threads_conversation_status, amendment 1). */}
        <CardHeadName t={t} drawn={headDrawn} desc={desc} hold={fold.nameHeld} line={headLine} />
        {/* Only a latest line of its own, and not the head's line above it again (the folded row keeps it).
            With the head naming its thread, its TLDR is the one line (its latest when it has one): no second, grey one, nor its room. */}
        {!names && (latestShown && headLatest ? <ThreadLatest text={headLatest.text} from={headLatest.from} /> : (!headLatest || fold.latestHeld) && fold.room && <LiveLatestRoom />)}
      </div>
      )}
      {lightHead && (
        // Its keys are its own; read whole elsewhere, a press on the rest of it opens that (threads_light_card).
        <div ref={headRef} {...(onReadWhole ? pressProps(onReadWhole) : { tabIndex: -1 })} className="org-thread-head" data-peek-row="" data-testid="org-thread-head">
          <LightHead t={t} state={onReadWhole ? undefined : state} line={headLine} open={details} onOpen={compact ? compact.onShowAll : setDetails} controls={detailsId}
            tools={{ snooze: { current: snoozed ? t.snoozed?.until : undefined, to: (until) => void leave.patch({ snooze: until }) }, watch: { on: watched, turn: () => void state.update(t.id, { watch: !watched }) }, ...(boxInput && !compact ? { reply: () => (fieldSlot.slot.footed.current ? null : () => setReplies(true)) } : {}), parent: parentTool, ...(close ? { fold: () => pressKeepingFocus(close) } : {}), unread: () => bringBack(leave, readThread, boxes) }} />
        </div>
      )}
      {/* Its id (developer switch), beside the head, never inside it: the jump is its own control. */}
      {!lightHead && <ThreadIdMark id={t.id} node={owner?.id} />}
      {lightHead && details && (
        <LightDetails id={detailsId} t={t} state={state} all={all} node={owner?.id} description={description} tasks={known ? NO_CHIPS : chips} from={<span data-testid="org-thread-from" data-origin={origin.from} title={origin.hover}>{origin.words}</span>}
          at={lastAt} writer={writer} now={now} watched={!watched || copy ? null : t.watched!.by === 'human' ? 'Watching' : `Watched by ${name}`} back={back} follows={follows?.title} moved={!closed && !movedSaid} />
      )}
      {/* In Watching a card is one line (its state, title and time) until a click opens it in place. */}
      {!folded && (<>
      <TopicThreadBadge threadId={t.id} />
      {/* The thread it hangs under (threads_layers): one quiet line, its title a link to that card. */}
      {!lightHead && <ThreadParentLine t={t} all={all} state={state} node={owner?.id} />}
      {/* What an agent or Walnut did to it besides: who, and one Undo. */}
      <ThreadUndoLine t={t} state={state} parent={hasParent} />
      {snoozed && t.snoozed && <SnoozedUntil until={t.snoozed.until} now={now} />}
      {!lightHead && follows && <p className="org-thread-follows">Follow-up to “{follows.title}”</p>}
      {/* It came here with its work from another node (core/org/thread-follow.ts), or left for one. The agent's own why is on the hover: on the card it was a cut line he could not use (2026-12-23). */}
      {!lightHead && !closed && t.movedFrom && !movedSaid && <p className="org-thread-follows" data-testid="org-thread-moved-from" title={t.movedFrom.why}>Moved here from {t.movedFrom.title}</p>}
      {/* A task named as the thread is named so, never by the title a second time on the card. */}
      {closed && t.movedTo && <p className="org-thread-follows" data-testid="org-thread-moved-to" title={t.movedTo.why}>Moved to {sameWords(t.movedTo.title, t.title) ? 'the task of the same name' : t.movedTo.title}</p>}
      {ackSays && <p className="org-thread-follows org-thread-ack-line" data-testid="org-thread-ack-line">{ackSays}</p>}
      <LateLine light={light} />
      {/* Its agent flagged its words as no longer holding (threads_organize): one line of why; nothing closes by itself. */}
      <ThreadOutdated t={t} />
      {asked && <AskedIn a={t.askedIn!} />}
      {/* What the node said beside its question, which has an explanation of its own: never only behind the conversation (2026-12-27). */}
      {!boxed && heldOver && <CardWords testId="org-thread-held-said"><AgentText text={heldOver} compact shortLinks {...threadSummarySource(t)} /></CardWords>}
      {held && !boxed && (
        <div className="org-thread-held-ask" data-testid="org-thread-held-ask" data-ask-id={held.id}>
          {/* Its status a step behind (no item yet): the question in the agent's own rendering until it comes. */}
          {heldItem && owner
            ? <AskCard task={owner} item={askSlot?.alone ?? heldItem} {...(askSlot?.alone ? {} : { thread: t })} {...(heldWords?.questionInTitle ? { questionAbove: true } : {})} background={heldWords?.detail ?? null} onAnswer={(id, said, drewTo, pressed) => { const gone = leave.answer(said, drewTo, pressed); const settle = askSlot?.onAnswer?.(id, said); return (f) => { gone(f); settle?.(f); }; }} {...(askSlot?.tools ? { tools: askSlot.tools } : {})} />
            : <CardWords testId="org-thread-held-question"><AgentText text={heldText} compact shortLinks {...threadSummarySource(t)} /></CardWords>}
        </div>
      )}
      {known && !inAcknowledged(t) && !resultOver(t) && <KnownBlock t={t} tasks={tasks} name={name} />}
      {!boxed && youAsked && <ThreadYouAsked ask={youAsked} t={t} now={now} onOpen={(id) => { setOpenAt(id); setOpen(true); }} />}
      {boxed ? (
        // Its follow-ups as boxes (boxes above), with its decision or without, in one tree so each box and its field stay as its kind changes.
        <CardDecisionBoxes kind={decisionKind} t={t} owner={owner} boxes={beside.boxes} {...(heldItem ? { heldItem } : {})} heldWords={heldWords} leave={leave} onFollowUp={onFollowUp} state={state} {...(askSlot ? { askSlot } : {})} box={boxProps} {...(names ? { head: true } : {})} threadTools={<ThreadTools t={t} snoozed={snoozed} state={state} watched={watched} snooze={false} />}
          {...(boxInput && light ? { slot: fieldSlot.slot, ...wordsAbove } : boxInput ? { slot: fieldSlot.slot, field: <CardField t={asks} owner={owner} leave={leave} onFollowUp={onFollowUp!} boxes={boxes} asks={asksIn} slot={fieldSlot} reply={boxReply} asMessages={once} one={!!compact} /> } : {})} />
      ) : replyCard && (drawn || (bodyDesc && !asked && !held && !known)) ? (
        // The body every card draws the same (thread-reply-body.tsx): its entries (the live words the newest), or its description.
        <ThreadReplyBody t={t} entries={entries} holding={holding} desc={bodyDesc} name={name} {...(owner ? { node: owner.id } : {})} now={now} leave={leave} ackEach={entryAcks(t, { entries: entries.length, holding: holding.length, needs })} cardAck={cardAck} decision={needs} tasks={tasks} {...(compact ? { compact } : {})} />
      ) : !asked && !held && !known && (card.summary.by === 'node'
        ? (<>
          {/* The summary opens on the machine of the session that last wrote it, never the node's current one. */}
          <WordsSayContext.Provider value={summarySays(t, card.summary)}>{summaryShown.trim() && <CardWords testId="org-thread-reply"><AgentText text={summaryDrawn} compact pictures shortLinks {...threadSummarySource(t)} /></CardWords>}</WordsSayContext.Provider>
          {/* His message came after it: it says so until the node rewrites it (core/org/thread-view.ts summaryBehindHim). */}
          {card.summary.stale && <span className="org-thread-stand-in-note" data-testid="org-thread-summary-stale">Written before your latest message; {name} has not updated it yet</span>}
        </>)
        : (<>
          {/* No summary from the node yet: Walnut's own line, so the card never needs the conversation opened (2026-11-08).
              Its words being written stand in its place (below): never "has not answered yet" above them. */}
          {!live && (card.summary.from === 'none' || summaryShown.trim()) && <CardWords testId="org-thread-reply" className="is-stand-in" data={{ 'data-by': 'walnut' }}>
            {card.summary.from === 'none'
              ? <p>{name} has not answered yet</p>
              : <AgentText text={summaryDrawn} compact pictures shortLinks {...threadStandInSource(t, card.summary)} />}
          </CardWords>}
          {standIn && !live && <span className="org-thread-stand-in-note" data-testid="org-thread-stand-in">{standIn}</span>}
        </>))}
      {/* A closed card has no field of its own: words he began on it and did not send stand at its end, and go from there. */}
      {closed && boxInputOn && !boxInput && <WordsAtEnd t={t} asks={false} boxes={boxes} to={boxReply} />}
      {liveOwn && <LiveOwnRow t={t} />}
      {!lightHead && <TaskChips t={t} state={state} node={owner?.id} ids={known ? NO_CHIPS : chips} />}
      {/* An approval its work waits on: answered here or in the corner, either takes it off both (ThreadApprovals.tsx). Once, on the card in its own group: never again on its copy in Watching. */}
      {!copy && <ThreadApprovals t={t} all={all} tasks={tasks} state={state} />}
      {/* The card is its title and summary: the new answers fold behind one line until a click, so the history stays collapsed by default. */}
      {!boxed && !drawn && !open && unread.length > 0 && (
        <DisclosureButton expanded={unfolded} className="org-thread-toggle" data-testid="org-thread-unread-toggle" onClick={() => setUnfolded(!unfolded)}>
          {newLine(unread)}
        </DisclosureButton>
      )}
      {!boxed && !drawn && !open && unfolded && unread.length > 0 && (
        <ol className="org-thread-unread" data-testid="org-thread-unread">
          {unread.map((x) => (
            <li key={x.messages[0]?.id ?? 'opener'} className="org-thread-exchange" data-testid="org-thread-exchange" data-n={x.n} data-known="false">
              {x.opener && t.opener
                ? <Answer text={x.opener.text} title={t.title} at={x.opener.at} by={`${name} opened this \u00b7 ${from ?? ''}`} known={false} now={now} testId="org-thread-opener" source={threadOpenerSource(t.opener)} />
                : <Answer text={x.answer!.text} title={t.title} about={x.answer!.about} at={x.answer!.at} by={name} known={false} now={now} re={quoteOf(x, t)} source={threadAnswerSource(x.answer!)} />}
            </li>
          ))}
        </ol>
      )}
      {/* Compact above a chat with its "N earlier answers" line, which opens the card whole: the fold
          gives way to the answer's lines (thread-reply-entries.tsx; 2026-12-03 review). */}
      {!boxed && count > 0 && !(compact && entries.length > 1) && (
        <DisclosureButton expanded={open} className="org-thread-toggle" data-testid="org-thread-history" aria-controls={`${domId}-conversation`} onClick={toggleOpen}>
          {drawn ? (open ? 'Hide earlier' : 'Earlier') : open ? 'Hide the conversation' : 'Conversation'} · <span data-testid="org-thread-count">{count} {count === 1 ? 'message' : 'messages'}</span>{acked > 0 && <span data-testid="org-thread-count-acked">{`, ${acked} acknowledged`}</span>}
        </DisclosureButton>
      )}
      {!boxed && open && (
        <ol ref={conversationRef} id={`${domId}-conversation`} className="org-thread-conversation" data-testid="org-thread-messages">
          {exchanges.map((x) => <Exchange key={x.messages[0]?.id ?? 'opener'} x={x} t={t} name={name} now={now} shared={x.messages.some((m) => shared.has(m.id))} description={drawn ? null : desc?.text} />)}
        </ol>
      )}
      {/* Off (threads_one_card): the letter's buttons and box below the conversation, as before. */}
      {!oneCard && letter && <ThreadLetterAnswer t={asks} leave={leave} />}
      {/* Its answer comes last, after its tasks and its conversation, as on every card,
          so the place to answer is always the same.
          It holds a decision letter: the letter's buttons and box answer it, here and in the inbox at
          once, in the one ask card's row. */}
      {!boxed && oneCard && letter && !heldItem && <AskCardFrame testId="org-thread-letter-card" className="org-thread-ask" answer={<><GoneStayLabel threadId={t.id} /><ThreadLetterAnswer t={asks} leave={leave} /></>} tools={<ThreadTools t={t} snoozed={snoozed} state={state} watched={watched} />} />}
      {!boxed && choice && !letter && <AskCardFrame testId="org-thread-choice-card" className="org-thread-ask" answer={<><GoneStayLabel threadId={t.id} /><ThreadChoiceAnswer t={asks} leave={leave} /></>} tools={<ThreadTools t={t} snoozed={snoozed} state={state} watched={watched} />} />}
      {/* Boxed, every decision is its own box with its choices and its own field: this row is the card's foot, its tools alone (S1). */}
      {!light && (boxed ? !!decisionKind && decisionKind !== 'held' : needs && !heldItem && !letter && !choice) && <NeedsAnswer t={t} owner={owner} onFollowUp={onFollowUp} snoozed={snoozed} state={state} watched={watched} options={!boxed} field={!boxed} {...(below ? { ackAll: <CardAckAll t={t} boxes={boxes} compact={!!compact} onAck={(p) => ackEachBox(leave, p)} /> } : {})} />}
      {(needs || choice) && <CardWriteFailure failure={leave.failure ?? compactFailed} />}
      {/* A card waiting on him answers in the ask card's row just above (its own box and Snooze, or the
          held ask's): none of them twice, and no Acknowledge. */}
      {/* The ask card's own answer row (actions/ask-card.css), so every card's buttons, box, Snooze
          and Watch eye look and sit the same: its buttons first, the box
          under them, Snooze and the Watch eye at the right of the box's line. */}
      {/* Above its actions row, which stays the card's last row (org-threads.css reads it as that). */}
      <ThreadSweepFoot on={sweepOn} />
      {needs || choice ? null : (
        <div className={light ? 'light-actions' : 'ask-card-answer org-thread-actions'}>
          {!light && <CardStayLabel threadId={t.id} />}
          {/* A write of his on this card that did not go, and why, beside the control he pressed (thread-write-failure.tsx). */}
          <CardWriteFailure failure={leave.failure ?? compactFailed} />
          {closed ? (<>
            <span className="org-thread-closed" data-testid="org-thread-closed">{closedWords(t, { name, node: owner?.id, tasks }, now)}</span>
            {everyAckKey}
            <button type="button" className="btn btn-sm org-thread-reopen" data-testid="org-thread-reopen" {...STAY_LIVE} onClick={() => void state.update(t.id, { reopen: true }, undefined, t.owner ? { owner: t.owner.task_id } : undefined)}>Reopen</button>
          </>) : (<>
            {/* Acknowledged already: the AI places it (core/org/thread-known.ts), no second button. */}
            {/* A done thread (thread-done-kind.ts) asks nothing of him: its Acknowledge is the quiet one. */}
            {/* Only a card whose result is in (thread-card-actions.ts): one still on its way has Follow up alone. */}
            {/* A question of his still on holding words keeps the card open (review round 3, M3): Acknowledge reads the answers drawn, never closes. */}
            {/* Boxed, two or more boxes with their own Acknowledge: the card's own button reads them all, in one write (CardAckAll). */}
            {boxed && !light && <CardAckAll t={t} boxes={boxes} compact={!!compact} decides={decides} onAck={(p) => void leave.patch(p)} />}
            {everyAckKey}
            {/* While a reply is written its press would read an answer not stored yet: its room (card-live-words.tsx). */}
            {!boxed && cardAck && showsAcknowledge(t) && ackPatch && (live ? <LiveRoom primary={!quietAck}>{entries.length > 1 ? `Acknowledge all \u00b7 ${entries.length}` : 'Acknowledge'}</LiveRoom> : <button type="button" className={quietAck ? 'btn btn-sm' : 'btn btn-sm btn-primary'} {...(quietAck ? {} : { 'data-primary': '' })} data-testid="org-thread-ack" onClick={() => void leave.patch(ackPatch)}>{entries.length > 1 ? `Acknowledge all \u00b7 ${entries.length}` : 'Acknowledge'}</button>)}
            {/* The card's one reply place, usable in its stay too (FollowUp stayLive); no session to take it: why. */}
            {onFollowUp && !letter && !boxInput ? (
              <FollowUp threadId={t.id} title={t.title} owner={owner} cardOwner={t.owner} failure={leave.failure} onSend={(text, images) => leave.words('follow-up', text, () => onFollowUp(t.id, text, images))} stayLive />
            ) : !onFollowUp && !letter ? <NoSessionReply owner={owner} /> : null}
            {/* Boxed: the box's own Acknowledge, after the box and before Snooze (CardBoxFootAck). On the lighter card only while the card asks him to read: under one he just answered it came as a key with nothing to read. */}
            {boxed && footAck && (!light || !headStatus || needsHim5(headStatus.status)) && cardAck && showsAcknowledge(t) && ackPatch && <CardBoxFootAck room={!!live} onAck={() => void leave.patch(ackPatch)} />}
            {!light && <span className="ask-card-tools"><ThreadTools t={t} snoozed={snoozed} state={state} watched={watched} /></span>}
          </>)}
        </div>
      )}
      </>)}
      </AtPressRoot>
    </li>
    </CardEarlierOpen.Provider>
    </CardHeadLine.Provider>
    </LateWords>
    </ToolsInHead.Provider>
  );
}

/**
 * A card not drawn yet (cards-soon.tsx): its title, in its group (the card's own `data-group`, so the
 * list's scroll keeper follows the stand-in into its card: useScrollAnchor followRedrawn). On screen,
 * its card draws next; pressed, at once.
 */
function ThreadSoon({ t, listed, now, owner, shared }: { t: OrgThread; listed: boolean; now: number; owner: Task | undefined; shared: ReadonlySet<string> }) {
  const stand = useStandIn(cardKey(t.id));
  // The group its card reads, as ThreadCard and PoppedThreadCard read it.
  const { group } = threadBadge(t, listed, now, useAtWork(), backingNode(owner), t.owner ? undefined : shared);
  return <li className="org-thread is-soon" data-testid="org-thread-soon" data-thread-id={t.id} data-group={group} ref={stand.ref} style={stand.style} onPointerDown={stand.onPointerDown}><span className="org-thread-head" data-peek-row=""><span className="org-thread-title">{t.title}</span></span></li>;
}

/** One thread of his list as every surface draws it: a thread of a task below is the ask card
 *  (PoppedThreadCard), the node's own the thread card. The Threads view and the top of the chat
 *  (TopThread) both draw through this, so one thread reads the same in both. */
export function ThreadItem({ t: given, all, shared, tasks, state, onFollowUp, name, now, snoozed, owner, focused = false, listed = true, onReadWhole, copy, foldable = true, askSlot, compact, stands = false, foldPlace, inList = false, working }: {
  t: OrgThread; all: readonly OrgThread[]; shared: ReadonlySet<string>; tasks: readonly Task[];
  owner: Task | undefined; state: OrgThreadsState; onFollowUp: Props['onFollowUp']; name: string; now: number; snoozed: boolean;
  /** A chat message's thread line just opened it (thread-focus.ts). */
  focused?: boolean;
  /** His view lists it now (listedForHim); the top of the chat shows only listed ones. */
  listed?: boolean;
  /** Drawn in a bound room (the top of a chat): read it whole in the Threads view. */
  onReadWhole?: () => void;
  /** Drawn again in Watching (OrgThreadsWatching). */
  copy?: WatchingCopy;
  /** Its × folds the card to one line in its list; false where the room around it folds instead (TopThread). */
  foldable?: boolean;
  /** Drawn as a task's held ask outside its Threads (ThreadAskCard). */
  askSlot?: HeldAskSlot;
  /** Drawn compact above a chat (TopThread): the newest entry alone, and a line that opens the card whole. */
  compact?: CompactCard;
  /** Above a chat: its rows come as they stand before him (top-stays.ts), so nothing of them waits behind a key of its head too. */
  stands?: boolean;
  /** Where the list draws it (Pending triage, an approval waiting on it): its fold's start (thread-fold-default.ts). */
  foldPlace?: FoldPlace;
  /** The tasks of its own at work now, from the list that draws it (at-work-hooks.ts workingOf); null: the list reads none. Left out, what stands above it says. */
  working?: WorkingTasks | null;
  /** Drawn in this view's Threads list (OrgThreads' root): only there is a latest line held past a turn (thread-fold.tsx). */
  inList?: boolean;
}) {
  // An answer that comes while he has the lighter card in sight waits behind its head's key (useNewsLater.ts).
  const { t, news } = useNewsLater(useReplacedLater(useLostMarked(given)), useLightCard() && !stands), answers = useLongAnswers(t, false);
  // The card he just took away himself (useLeaveCard.ts) goes in this frame; its other cards with the lists, a frame later.
  const cardId = useId(), below = useContext(KeysBelowPlace);
  // Past the list's first cards: its title now, the card a frame or two after (cards-soon.tsx). A
  // card a link asked for, a Watching copy and a merged record's line draw at once.
  // In the Tree it is one line (thread-tree-row.ts): drawn at once, it takes no place among the List's cards.
  const inTreeRow = !!useTreeRow();
  const drawn = useDrawnSoon(cardKey(t.id), !!copy || !!(t.closed && t.mergedInto) || inTreeRow, focused);
  if (useLeftNow(state, t.id, cardId)) return null;
  const item = !drawn ? <ThreadSoon t={t} listed={listed} now={now} owner={owner} shared={shared} /> : (
    <NewsLaterOf.Provider value={news}><LongAnswersOf.Provider value={answers}><CardIdWordsOf id={t.id}>{t.closed && t.mergedInto ? <MergedThreadRow t={t} state={state} node={owner?.id} backing={backingNode(owner)} name={name} tasks={tasks} now={now} listed={listed} foldable={foldable} /> : (
    <ThreadCardId.Provider value={cardId}><KeysBelowPlace.Provider value={below && (!compact || !!compact.keysBelow)}>
      {t.owner && owner
        ? <PoppedThreadCard {...(onReadWhole ? { readWhole: true } : {})} {...(compact ? { compact } : {})} node={owner.id} backing={backingNode(owner)} name={name} t={t} state={state} tasks={tasks} now={now} snoozed={snoozed} listed={listed} foldable={foldable} focused={focused} {...(foldPlace ? { foldPlace } : {})} approvals={<ThreadApprovals t={t} all={all} tasks={tasks} state={state} />} />
        : <ThreadCard t={t} all={all} shared={shared} tasks={tasks} state={state} onFollowUp={onFollowUp} name={name} now={now} snoozed={snoozed} owner={owner} focused={focused} listed={listed} foldable={foldable} inList={inList} {...(onReadWhole ? { onReadWhole } : {})} {...(copy ? { copy } : {})} {...(askSlot ? { askSlot } : {})} {...(compact ? { compact } : {})} {...(foldPlace ? { foldPlace } : {})} />}
    </KeysBelowPlace.Provider></ThreadCardId.Provider>)}</CardIdWordsOf></LongAnswersOf.Provider></NewsLaterOf.Provider>
  );
  return working === undefined ? item : <AtWorkProvider value={working ?? undefined}>{item}</AtWorkProvider>;
}
/** A list's card: drawn again only for a change of its own (thread-item-same.ts). */
const ListThreadItem = memo(ThreadItem, sameItemProps);

/** The list: drawn again only when a card of it, or what stands around them, would be (thread-list-same.ts). */
const KeptOrgThreadsCards = memo(OrgThreadsCards, sameListProps);

/**
 * The node's Threads, as cards.
 * Drawn again only when what it is given or the tasks its threads read change: it reads those
 * tasks itself (thread-tasks.ts), so a task write elsewhere, or a draw of the chat around it, no
 * longer draws the whole list and every card.
 */
export const OrgThreads = memo(function OrgThreads(given: Omit<Props, 'tasks'>) {
  const { state } = given;
  const tasks = useThreadTasks(state.threads);
  const props: Props = { ...given, tasks };
  // Its first cards in the click's frame, the rest a few a frame after (cards-soon.tsx).
  return <CardListName.Provider value={listKeyOf(given.owner?.id ?? given.name, given.place)}><CardsSoon><KeptOrgThreadsCards {...props} /></CardsSoon></CardListName.Provider>;
});

/** The plain list's folds in the Time view: none, every thread is in its one list. */
const NO_THREADS: readonly OrgThread[] = [];
const threadId = (t: OrgThread): string => t.id;
const NO_LISTS = { snoozed: NO_THREADS, hidden: NO_THREADS, closed: NO_THREADS };

/** A drop in Watching writes each moved thread's new `watch_at` (OrgThreadsWatching watchingReorder). */
const writeWatchOrder = (state: OrgThreadsState) => (writes: { id: string; watch_at: string }[]) => { for (const w of writes) void state.update(w.id, { watch_at: w.watch_at }); };

function OrgThreadsCards({ name, owner, state: served, tasks, onFollowUp, now: nowGiven, place, pending, foldMemory }: Props) {
  countRender('OrgThreads');
  // A question that waits keeps the place it is drawn in, whatever the thread asks beside it.
  const given = useQuestionSeats(served);
  // In their state's groups or one plain list: the place's rule, never its caller's (thread-list-place.ts).
  const byState = useGroupsByState(place, owner);
  // A card drawn for him to read (open in the List, its row in the Tree) that another's write takes stays greyed in place
  // (gone-stay.ts); one folded to its line in the List, or in a folded group or a closed list, just moves, with its line.
  // `every`: his Follow up and his Snooze grey the card in place for the stay too, as his Acknowledge
  // does: every card acted on stays where it is, greyed, so the list does not jump.
  // His Approve or Deny greys only that approval while anything else on the card is his, else the card whole.
  const { state, provide, greyed } = useAckStay(given, owner?.id ?? name, { every: true, placeTillInput: true, writers: { name, node: owner?.id, backing: backingNode(owner), tasks }, drawnOnly: true });
  // Its own minute while it shows threads, so a minute draws this list, never the node around it.
  const ownNow = useMinuteNow(nowGiven === undefined && !!state.threads?.length);
  const now = nowGiven ?? ownNow;
  const foldNode = owner?.id ?? name;
  // Which folds are open: his kept choices and this visit's (useThreadListFolds.ts).
  const folds = useThreadListFolds(foldNode, foldMemory, Children.count(pending));
  const { shown, openFold, openList } = folds;
  // The tasks he reads as Working now: a thread of one of them is drawn In progress, not Waiting (threads_working_by_task).
  // From the whole store, not the list's tasks: the node itself backs its own threads and is in no thread's words. Only of the
  // tasks these threads are with: any other that starts or stops, all day long with agents at work, draws nothing here.
  // The node that may back its own threads: not an org lead, which only its tasks back (thread-at-work.ts backingNode).
  const backing = backingNode(owner);
  const working = useWorkingTasks(false, useMemo(() => tasksOfThreads([...(given.threads ?? []), ...(state.threads ?? [])], backing), [given.threads, state.threads, backing]));
  // Each card is handed its own of them, and no lookup stands over the cards: React draws every reader below a context that changed, a card with its own under it too. By the row it draws, and by the one the server has now (a card held as at his press says where that one went).
  const rowsNow = useMemo(() => new Map((given.threads ?? []).map((t) => [`${t.owner?.task_id ?? ''}/${t.id}`, t])), [given.threads]);
  const workingFor = (t: OrgThread) => workingOf(working, [t, rowsNow.get(`${t.owner?.task_id ?? ''}/${t.id}`) ?? t], backing) ?? null;
  // A card whose title or Description he is writing stays as and where it is, in every list below (thread-words-held.ts).
  const edited = useHeldRows();
  // So does the place of one he is replying on, its news drawn (thread-reply-held.ts).
  const rootRef = useRef<HTMLDivElement>(null);
  const replying = useReplyHeld(rootRef, state.threads, state);
  const writing = useMemo(() => (replying.length ? [...edited, ...replying] : edited), [edited, replying]);
  const drawnRows = useRef<OrgThread[] | null>(null);
  const all = useMemo(() => replyRows(heldRows(state.threads, edited, drawnRows.current), replying, drawnRows.current), [state.threads, edited, replying]);
  useLayoutEffect(() => { drawnRows.current = all; }, [all]);
  // Every card a stay holds, greyed or live after news: kept in the group and at the place it was drawn in, whatever its row says (turn-groups.ts).
  const placedKey = heldIds(greyed).join('\n');
  const placed = useMemo(() => new Set(placedKey ? placedKey.split('\n') : []), [placedKey]);
  const backKey = backIds(greyed).join('\n');
  const back = useMemo(() => new Set(backKey ? backKey.split('\n') : []), [backKey]);
  // Bumped when a merged record's minute in Pending triage ends (below), so the lists are made again.
  const [tick, setTick] = useState(0);
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  // Each list newest change first (useThreadLists.ts); threads_feed_stable holds what he sees still.
  const stable = useExperimental('threads_feed_stable');
  const keysBelow = useKeysBelow();
  // The card he replies on keeps the list it is drawn in as he begins (thread-reply-held.ts repliedIn).
  const drawnHidden = useRef<readonly OrgThread[]>(NO_THREADS);
  const replied = useMemo(() => repliedIn(replying, drawnHidden.current), [replying]);
  const { open: openAll, listedIds, forHimIds, hidden: hiddenAll, snoozed: snoozedAll, clock, triage: triageAll, triageIds, triageNext } = useThreadLists(all, now, tick, [useLiveIdsKey(true), replied.listed].filter(Boolean).join(' '), replied.below, replying.filter((t) => !!state.failureOf?.(t.id)).map((t) => t.id).join(' '));
  useLayoutEffect(() => { drawnHidden.current = hiddenAll; }, [hiddenAll]);
  // The clock the ages on its cards read (card-clock.tsx): the first reading of each minute, so no other draw of the list draws them.
  const minute = useRef(clock);
  if (!sameMinute(minute.current, clock)) minute.current = clock;
  const ages = minute.current;
  const closedAll = useMemo(() => { const l = (all ?? []).filter((t) => !!t.closed && !triageIds.has(t.id)); return orderedForHim(l); }, [all, triageIds]);
  // What this page drew in Pending triage: a merged record keeps that place only for one that was there.
  useEffect(() => { noteInTriage(triageAll.filter((t) => !t.closed).map((t) => t.id)); }, [triageAll]);
  // A merged record leaves Pending triage at its minute's end, not at the page's next minute tick.
  useEffect(() => {
    if (triageNext === null) return;
    const id = window.setTimeout(() => setTick((n) => n + 1), Math.max(0, triageNext - Date.now()) + 50);
    return () => window.clearTimeout(id);
  }, [triageNext]);
  // What he decides and what he reads under one head, Needs you (drawnGroups).
  // A card a stay holds keeps the group and place it was drawn in till the stay ends (stay-places.ts).
  const drawnPlaces = useRef<DrawnPlaces | null>(null);
  const allGroups = useTurnGroups(useMemo(() => (byState ? holdWritten(holdStayPlaces(drawnGroups(groupThreads((all ?? []).filter((t) => !triageIds.has(t.id)), clock, working, backing)), drawnPlaces.current, greyed.stays), drawnPlaces.current, writing) : null), [byState, all, clock, triageIds, working, backing, greyed.stays, writing]), all, placed, back, shown, greyed);
  useLayoutEffect(() => { drawnPlaces.current = allGroups ? placesIn(allGroups) : null; }, [allGroups]);
  // The cards that still need him: the one number the filter's chips, the group heads and the tab read.
  const needs = useNeedsHim({ node: owner?.id, place, rows: given.threads, groups: allGroups, stays: greyed.stays, listed: listedIds, triage: triageIds, shared, now: clock });
  // The filter by where they came from (ThreadOriginFilter.tsx), once a task below has a thread here:
  // every list shows the pick's threads, read after the lists are made, so no card changes its group.
  // Its chips count the cards that still need him (thread-needs-him.ts: the tab's number, the bar's cards), a greyed one left out;
  // with the sweep off, the cards drawn for him (forHimInList), as before.
  const byPlace = useExperimental('threads_by_place'), fromTasks = useThreadOrigin(foldNode, byPlace ? null : all, needs ?? forHimIds);
  // By VP, project and leader in its place (threads_by_place, ThreadPlaces.tsx): the same reading, chosen level by level.
  const places = useThreadPlaces(foldNode, name, placeViewer(owner), all, needs ?? forHimIds), seat = usePlacesSeat(rootRef, !!places);
  const origin = places ?? fromTasks;
  const { open, hidden, snoozed, closed, triage } = useMemo(() => ({
    open: origin.only(openAll), hidden: origin.only(hiddenAll), snoozed: origin.only(snoozedAll), closed: origin.only(closedAll), triage: origin.only(triageAll),
  }), [origin, openAll, hiddenAll, snoozedAll, closedAll, triageAll]);
  // Task pills outside the text blocks (an answer's About line) open the task, as they do in the
  // chat. Every block of text opens its own paths from its own writer and keeps the click; a path
  // that still reached the list has no writer to name, so it is refused, never opened on a guess.
  const listFile = useAgentFileOpener(THREAD_LIST_SOURCE);
  const onEntityClick = useEntityClickHandler(undefined, listFile.onFileOpen, listFile.fileHost, listFile.fileSessionId, listFile.refusesAll);
  const snoozedIds = useMemo(() => new Set(snoozedAll.map((t) => t.id)), [snoozedAll]);
  // A chat message's thread line asked for one of these (thread-focus.ts): its section opens, and
  // it is brought into view and marked a moment.
  // List or Tree (threads_cards_tree, with threads_layers): the tree stands in place of the cards (thread-cards-tree.tsx).
  const cardsTree = useCardsTree(foldNode, owner?.id, all, rootRef, place);
  // The list came with its Card view on: no key of his opened it.
  const cameAsCard = useRef(!!cardsTree.one);
  if (!cardsTree.one) cameAsCard.current = false;
  // A thread link to a card of this list goes to that card (experiment threads_ref_cards).
  useThreadLinkInList(rootRef, owner?.id, all);
  // Words he left on a thread closed since (words-not-sent.tsx); Card says them in its foot.
  const leftUnsent = useLeftUnsent(cardsTree.one ? null : all, `${owner?.id ?? ''}/${cardsTree.time || (cardsTree.tree ? 'tree' : 'list')}`);
  const inGroups = useMemo(() => (allGroups ? origin.onlyGroups(allGroups) : null), [allGroups, origin]);
  // Time (threads_time_view, ThreadTimeList.tsx): every thread in one plain list, newest first, no group and no fold line;
  // By conversation draws a list of its own, so there no card is held here.
  const { time } = cardsTree, lightList = useLightCard();
  const byTime = useMemo(() => (time ? origin.only(time === 'thread' ? threadsByTime(all ?? [], clock) : inTime(all ?? [], clock, lightList)) : null), [time, all, clock, origin, lightList]);
  const turn = useTimeTurn(rootRef, time), since = useDrawnSince(time || (cardsTree.tree ? 'tree' : 'list'));
  // Approvals waiting on the cards below the open ones: the lines that would say nothing below is
  // for him say they wait instead (waitingWords).
  const waiting = useWaitingApprovals(all, tasks);
  // A card goes under the line only once the server says nothing on it is left for him: his presses, and the card drawn as at them, are no word on it.
  const leftOf = (t: OrgThread): boolean => !greyed.stays.has(t.id) || leftOnPress(given.threads?.find((x) => x.id === t.id && x.owner?.task_id === t.owner?.task_id) ?? t, []).his;
  // By thread, what is for him, and the rest under one line (time-for-him.ts): the needs him number's cards and those his words hold; one he pressed in this visit stays where it is.
  // One put aside is under the line unless that number has it, a task below's too.
  const { top: timeTop, rest: timeRest, open: restOpen, setOpen: openRest } = useForHim(`${foldNode}/${origin.pick}/${time ?? ''}`, turn.n, time === 'thread' ? byTime! : NO_THREADS, threadId, (t) => waiting.has(t.id) || writing.some((x) => x.id === t.id) || (((!!t.owner && !snoozedIds.has(t.id)) || (needs ?? forHimIds).has(t.id)) && leftOf(t)));
  const timeFolds = time ? { ...folds, hidden: { open: restOpen, set: openRest } } : folds;
  const below = time ? { ...NO_LISTS, hidden: timeRest } : { snoozed, hidden, closed };
  const groups = time ? null : inGroups;
  const timeList = useRef<TimeListHandle>(null);
  // On the Tree every card is its row: nothing of it is drawn open.
  // A card the node takes from where he reads it stays, saying where it went (threads_ack_stays with
  // the close motion: leave-motion-stay.ts), in place of the "Moved to" line (thread-moves.ts). With threads_keys_below
  // no copy is drawn (useLeaveMotion.ts), so the line says it.
  const staysOn = useExperimental('threads_ack_stays');
  const motionOn = useExperimental('threads_close_motion'), stays = staysOn && motionOn;
  // What happened is read from the node's rows as the server has them (`given`), never a card drawn as at his press.
  const went = useWentOf(stays && groups ? groups : null, given.threads, (id, g) => { if (g && !shown.has(g)) openFold(g, true); if (owner) askThreadFocus(owner.id, id); }, (id) => (greyed.stays.has(id) ? endOf(greyed, id) ?? undefined : undefined));
  // A card that leaves fades and the cards below glide up (threads_close_motion):
  // before the hold below, so its scroll keeper sees the card still in its place in this commit.
  // Its key is what the root shows, the node and the view: the Tree in place of the cards is another
  // thing shown, so the run ends with every node it kept (a card that stays as its line, the group
  // around one) and the Tree is drawn alone; the List he comes back to is the one React draws then.
  useLeaveMotion(rootRef, `${foldNode} ${cardsTree.tree ? 'tree' : 'list'} ${cardsTree.one ? 'card' : time ?? ''}`, 'early', went);
  // The empty line's pane narrows by a mark, looked for once the card that leaves is back in its place, and before the hold reads.
  const emptyLine = useThreadsEmptyMark();
  // While he reads, the cards hold their order and the one he reads its place; with threads_feed_stable every card in view (useThreadsHold.ts).
  // In the Tree no card waits behind the feed's dot: its hold is off there (`rows`), and `hold.feed` is null.
  const plain = time ? timeTop : open;
  const hold = useThreadsHold(rootRef, plain, groups, stable ? { shown, flat: { ...below, folds: timeFolds }, forHim: (t) => serverShows(t, listedIds.has(t.id)), rows: cardsTree.tree || time === 'conversation', never: time === 'conversation', alone: !!cardsTree.one, stays: placed, order: time ? `time ${turn.n}` : '' } : null);
  // The flat list's snoozed and in-progress lists opened for a card on them: this visit only, never
  // his kept show-this choice (those change only by his own click).
  // The fold or the list a thread is drawn in opens for this visit (plain state, never kept).
  const revealCard = useLeanCallback((t: OrgThread) => {
    if (triageIds.has(t.id)) { openList('triage', true); return; }
    if (allGroups) {
      const g = THREAD_GROUPS.find((x) => allGroups[x].some((y) => y.id === t.id));
      if (g && !shown.has(g)) openFold(g, true, false);
      return;
    }
    if (snoozedIds.has(t.id)) openList('snoozed', true);
    else if (hiddenAll.some((x) => x.id === t.id)) openList('hidden', true);
  }, [allGroups, openFold, snoozedIds, hiddenAll, foldNode, triageIds]);
  // The record the last jump was for: a thread moved to a task below keeps a pointer here under the same id as its record from below.
  const jumped = useRef<{ id: string; owner: string | undefined } | null>(null);
  // A jump to a card makes it show: a thread line's ask (every view of the node takes it), the sweep's own (this list alone).
  const showCard = (t: OrgThread, jump?: object, stop?: string) => {
    // The record a jump is for (`jump`: where it asked, thread-focus.ts; the sweep shows a card of its own and names none): its
    // card alone is marked (a thread moved to a task below is drawn twice under one id, `card` below).
    if (jump) jumped.current = { id: t.id, owner: t.owner?.task_id };
    // Time shows it where it is; one it does not have (merged away; put aside, By conversation) the List does.
    const timed = !!byTime?.some((x) => x.id === t.id);
    if (timed && time === 'conversation' && timeList.current?.show(t.id, stop)) return;
    // On the Tree: the cards come back, so the asked one can show.
    if (!timed || time !== 'thread') cardsTree.toList();
    else if (timeRest.some((x) => x.id === t.id)) openRest(true);
    // Waiting at its place (threads_feed_stable): a jump to it lands it.
    hold.feed?.land([t.id]);
    // The filter leaves it out: every thread shows again, so the asked one can.
    if (!origin.shows(t)) origin.showOne(t);
    // In a folded group: it opens, so the card can be brought into view.
    if (allGroups || triageIds.has(t.id)) { revealCard(t); return; }
    if (t.closed) openList('closed', true);
    else if (snoozedIds.has(t.id)) openList('snoozed', true);
    else if (hiddenAll.some((x) => x.id === t.id)) openList('hidden', true);
  };
  const focused = useFocusedThread(owner?.id, all, rootRef, showCard, undefined, served.went);
  // A thread whose work waits on his approval opens where it is folded, once per approval, so the
  // approval on its card is in sight; folded again by him, it stays folded (ThreadApprovals.tsx).
  useRevealApprovalThreads(foldNode, all, tasks, revealCard);
  // Nothing in either view: one empty line (ThreadsEmpty). A new topic starts from the Org list's
  // Topics heading or a task's menu, never here: a topic is not a thread, so
  // the Threads view has no "+ New topic".
  // A thread whose words its session writes now, out of sight where the list keeps it (in progress, a
  // fold not opened): drawn at the top while it is written (threads_card_stream, card-stream.ts).
  // Through the list's own hold: while he reads nothing comes to the top or leaves it (card-stream-model.ts nextLift).
  // With threads_feed_stable nothing is lifted: a card stays in its group (its head's dot says it changed).
  const liftedIds = useLiftedLive((id) => {
    const t = (all ?? []).find((x) => x.id === id);
    if (stable) return true;
    if (!t || t.closed) return true;
    if (triageIds.has(t.id)) return folds.triage.open;
    if (allGroups) { const g = THREAD_GROUPS.find((x) => allGroups[x].some((y) => y.id === t.id)); return !!g && shown.has(g); }
    if (forHimIds.has(t.id)) return true;
    return snoozedIds.has(t.id) ? folds.snoozed.open : folds.hidden.open;
  }, hold.reading);
  const lifted = useMemo(() => liftedIds.flatMap((id) => (all ?? []).filter((t) => t.id === id)), [liftedIds, all]);
  // A card drawn in Pending triage keeps how it showed, and one an approval waits on is never folded away (thread-fold-default.ts),
  // nor one his press holds in its stay (`stay`: his answered approval no longer waits, the card would fold under his click;
  // the card reads its press from the store its data-ack-stay reads, never from this list's `greyed`).
  const cardsState = useCardsState(state);
  // `found`: drawn again over the list by its search (threads-found.tsx), outside the list: never focused, not `inList`.
  const card = (t: OrgThread, copy?: WatchingCopy, found = false, alone = false) => <ListThreadItem key={t.id} foldable={!alone} t={t} all={all ?? []} shared={shared} tasks={tasks} working={workingFor(t)} state={cardsState} onFollowUp={onFollowUp} name={name} now={clock} snoozed={snoozedIds.has(t.id)} owner={owner} focused={focused === t.id && !copy && !found && (jumped.current?.id !== t.id || jumped.current.owner === t.owner?.task_id)} listed={listedIds.has(t.id)} foldPlace={{ triage: triageIds.has(t.id), approval: waiting.has(t.id), stay: true }} inList={!found} {...(copy ? { copy } : {})} />;
  // A folded group's dot: only a card the server shows him counts (thread-group-folds.ts serverShows).
  // A card greyed whole is filed on the server already: no news; one drawn live in its stay is (ack-stay.ts newsShows).
  // The sweep (threads_sweep, useThreadSweep.ts): the count of the cards he has not seen, the jump to the next and the keys on it; its count is the left of the list's bar row (ThreadListBar.tsx).
  const [timeNeeds, setTimeNeeds] = useState<TimeNeeds | null>(null);
  const sweep = useThreadSweep({ time: timeNeeds, part: places && places.pick !== 'all' ? { all: (needs ?? forHimIds).size, where: seat.column ? null : whereWords(places) || null } : null, node: owner?.id, root: rootRef, rows: given.threads, groups: time ? inGroups : hold.groups, stays: greyed.stays, listed: listedIds, triage: triageIds, shared, now: clock, reveal: (t, stop) => showCard(t, undefined, stop), failureOf: given.failureOf, subscribeFailures: given.subscribeLeft });
  const newsOf = (g: FoldName, list: readonly OrgThread[]) => groupHasNews(g, list, clock, (t) => newsShows(greyed, t.id) && serverShows(t, listedIds.has(t.id)));
  // Watching: his watched threads, each also drawn in its own group below (a thread of a task
  // below is watched in that task's own Threads, never from here).
  const watching = useMemo(() => watchingOf(origin.only((all ?? []).filter((t) => !t.owner))), [all, origin]);
  const watchBar = useWatchBar();
  // From the rows as the server has them: one held in its place here after it was merged away (useAckStay.tsx) has left the bar.
  const inBar = useWatchedThreads(owner?.id, watchBar, { threads: given.threads, update: state.update });
  const watches = useMemo(() => (watchBar ? { ids: inBar.ids, update: inBar.update } : null), [watchBar, inBar.ids, inBar.update]);
  // Its folded line's dot says what the bar's say, never a second thing for the same threads.
  const watchingList = all !== null && (
    <OrgThreadsWatching threads={watching} card={(t, copy) => card(t, copy)} onReorder={writeWatchOrder(state)} {...(folds.watching ? { fold: folds.watching, news: watchBar ? watching.some(hasWatchNews) : newsOf('watching', watching) } : {})} />
  );
  // Pending triage: after the cards for him (Needs you, then the results) and before In progress, in
  // both layouts, since what needs an answer comes first and work under way last; with every
  // group folding (threads_fold_by_state), last, his unfiled messages inside its fold.
  const triageGroup = all !== null && (triage.length > 0 || !!pending)
    ? <ThreadTriageGroup count={triage.length} cards={triage} pending={pending} open={folds.triage.open} onOpen={folds.triage.set} {...(folds.foldsOn ? { inside: { pending: Children.count(pending), news: newsOf('triage', triage) } } : {})}>{triage.map((t) => card(t))}</ThreadTriageGroup>
    : null;
  // The lists as drawn, every one from the hold (the one place that derives them: thread-cards-tree.tsx useDrawnLists).
  // The List draws the held lists as they are; the Tree the same held lists with each family together, so no row moves under his pointer either.
  const drawn = useDrawnLists(cardsTree, hold, THREAD_GROUPS, below);
  const flatDrawn = drawn.flat;
  // His choice stands the list at its start, once its rows are the chosen ones: a card of the old rows taken for the first would hold him in the middle.
  const chose = useRef(false);
  const onPlaces: OnPlaces = (next) => {
    if (!places) return;
    // Chosen in every view; only the ones that hold new cards back have some to land (the Tree and By conversation have no feed).
    const brought = places.choose(next);
    hold.feed?.land(brought);
    chose.current = pickOf(next) !== places.pick;
  };
  useLayoutEffect(() => { if (chose.current) listToTop(rootRef.current); chose.current = false; }, [origin.pick]);
  const nonePlaced = !!places && places.pick !== 'all' && all !== null && !all.some((t) => !t.closed && places.shows(t));
  const waitingHidden = waitingOn(flatDrawn.hidden, waiting);
  const waitingBelow = waitingHidden + waitingOn(flatDrawn.snoozed, waiting);
  return provide(
    <WatchesContext.Provider value={watches}>
    <CardClockContext.Provider value={ages}>
    <div ref={rootRef} className={`org-threads${stable ? ' is-feed-stable' : ''}${keysBelow ? ' is-keys-below-list' : ''}${time ? ' is-by-time' : ''}${seat.column ? ' has-places' : ''}${nonePlaced ? ' is-none-placed' : ''}`} data-testid="org-threads" data-threads-node={owner?.id} {...sweep.rootProps} onClick={onEntityClick} {...hold.handlers}>
      {places && seat.column && <PlacesColumn node={foldNode} p={places} onPlaces={onPlaces} />}
      {/* The feed's layer is out of the layout; before the bar, so the bar (the list's first row: the sweep's count at its left, the list's keys at its right) is drawn over its dots (thread-list-bar.css). */}
      <FeedLayer root={rootRef} feed={hold.feed} sections={hold.sections} noTop={!!time} />
      {time === 'thread' && all !== null && <ThreadNews key={`${owner?.id ?? ''}/${origin.pick}`} name={`${owner?.id ?? ''}/${origin.pick}`} threads={[...flatDrawn.open, ...flatDrawn.hidden].filter((t) => !hold.feed?.waiting.has(t.id))} root={rootRef} onGo={turn.toTop} forHim={(t) => !snoozedIds.has(t.id) && serverShows(t, listedIds.has(t.id))} />}
      {/* The list's ONE bar row, drawn here with what Organize hands it (threads_organize; off, no key): the Organize key in the row's keys, after List / Tree. Under the row, the panel of an Organize run. */}
      <ThreadOrganize node={owner?.id} bar={(key) => <ThreadListBar sweep={sweep} three={cardsTree.timeOn} {...(watchBar && owner ? { watch: <ThreadWatchBar node={owner.id} threads={inBar.threads} update={inBar.update} />, watching: inBar.threads.length > 0 } : {})} filter={places && <PlacesKey node={foldNode} p={places} seat={seat} onPlaces={onPlaces} />} line={cardsTree.wayKey} lineKey={cardsTree.wayMenu}>{cardsTree.key}{key}</ThreadListBar>} />
      {state.error && <p className="org-thread-error" data-testid="org-threads-error">{state.error}</p>}
      {all === null && !state.error && <LoadingState size="section" title="Loading threads…" />}
      {leftUnsent.length > 0 && owner && <LeftWords of={leftUnsent} onOpen={(t) => askThreadFocus(owner.id, t.id)} />}
      {/* His pick draws at once the cards it brings back (an empty list read as nothing); a new card held behind the feed's dot stays there (thread-origin.ts pickBrings). */}
      {fromTasks.choices && <ThreadOriginFilter choices={fromTasks.choices} counts={time !== 'conversation'} pick={fromTasks.pick} onPick={(p) => { hold.feed?.land(pickBrings(all ?? [], fromTasks.pick, p)); fromTasks.setPick(p); }} />}
      {/* The Tree is these same lists, each family together, every card as its row (thread-cards-tree.tsx TreeFrame). There, no Watching and no card lifted to the top: one row per thread, in its own group. */}
      <DrawnSinceContext.Provider value={since}><InTimeContext.Provider value={turn.visit}><ByTimeContext.Provider value={time ? clock : null}>
      {time === 'conversation' && all !== null && byTime && <ConversationList key={`${owner?.id ?? ''}/${origin.pick}`} name={`${owner?.id ?? ''}/${origin.pick}`} threads={byTime} root={rootRef} waiting={waitingOn(byTime, waiting)} onNeeds={setTimeNeeds} handle={timeList} from={cardsTree.readAt} shared={shared} owner={owner} state={cardsState} onFollowUp={onFollowUp} tasks={tasks} now={clock} whole={(t) => card(t)} toCard={(t, from) => { cardsTree.toList(from); if (owner) askThreadFocus(owner.id, t.id); }} />}
      {cardsTree.one && all !== null && <OneCardGuard key={`${owner?.id ?? ''}/${origin.pick}`} toList={() => cardsTree.toList()}>{(guard, n) => <OneCardView key={n} guard={guard} way={cardsTree.one!} wayKey={cardsTree.oneKey} threads={open} every={all} served={given.threads ?? all} opened={!cameAsCard.current} root={rootRef} owner={owner} shared={shared} state={cardsState} onFollowUp={onFollowUp} tasks={tasks} now={clock} whole={(t) => card(t, undefined, false, true)} toCard={(t) => { cardsTree.toList(); if (owner) askThreadFocus(owner.id, t.id, t.owner ? { owner: t.owner.task_id } : {}); }} toList={() => cardsTree.toList()} />}</OneCardGuard>}
      {time !== 'conversation' && !cardsTree.one && all !== null && inTree(cardsTree.tree ? { treeRef: cardsTree.treeRef, nav: cardsTree.nav, name, families: drawn.families, hint: all.length > 0 } : null, <>
      {!cardsTree.tree && !time && lifted.length > 0 && <ul className="org-thread-list" {...COVER_LIST_PROPS} data-testid="org-thread-list-live" data-show="live">{lifted.map((t) => card(t))}</ul>}
      {drawn.groups && <OrgThreadsByState triage={triageGroup} emptyLine={emptyLine} movesStay={went && !keysBelow ? (m) => staysForMove(m.id, m.from, went) : undefined} movesSaid={went ? (m) => moveLineSaid(went(m.id, m.from)) : undefined} noMoveLines={cardsTree.tree} watching={cardsTree.tree ? null : watchingList} groups={drawn.groups} relatives={drawn.families?.relative} needs={needs} shown={shown} foldsOn={folds.foldsOn} newsOf={newsOf} onOpen={openFold} feed={hold.feed} card={(t) => card(t)} name={name} owner={owner} epoch={state.catchUp ?? 0} {...(owner ? { onShowThread: (id: string) => askThreadFocus(owner.id, id) } : {})} />}
      {!groups && all !== null && (
        <OrgThreadsFlat folds={timeFolds} emptyLine={emptyLine} inTime={!!time} asideHidden={time ? flatDrawn.hidden.filter((t) => snoozedIds.has(t.id)).length : 0} name={name} card={card} feed={hold.feed} watching={cardsTree.tree || time ? null : watchingList} triage={time ? null : triageGroup} open={flatDrawn.open} hidden={flatDrawn.hidden} snoozed={flatDrawn.snoozed} closed={flatDrawn.closed}
          empty={!flatDrawn.open.length && !lifted.length && !triage.length && !pending} waitingHidden={waitingHidden} waitingBelow={waitingBelow} />
      )}
      </>)}
      </ByTimeContext.Provider></InTimeContext.Provider></DrawnSinceContext.Provider>
      {places && all !== null && <PlacesFoot p={places} empty={nonePlaced} onPlaces={onPlaces} />}
    </div>
    <ThreadsFound node={owner?.id} threads={all} card={(t) => card(t, undefined, true)} onClick={onEntityClick} />
    </CardClockContext.Provider>
    </WatchesContext.Provider>
  );
}
