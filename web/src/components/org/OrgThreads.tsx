/**
 * Threads: the user's own requests to an Org node (Main, a VP, a lead), one thread per subject,
 * beside the Task and Brief views (2026-11-01, the user: "every user request becomes a thread ...
 * I can acknowledge, or do follow up actions"; "if my multiple ask is about the same thread, add
 * it below that thread"). Walnut files every message he sends the node and puts the node's chat
 * reply under it (src/core/org/thread-answers.ts); the node keeps each thread's title and state.
 *
 * A card is kept short (2026-11-01, the user: "the purpose is to keep the thread extremely
 * concise ... I replied from the first one to the ninth, so why still show the first to the
 * eighth?"): its title, the node's summary (latest first, a sentence or two of background; Walnut's
 * own line from the latest answer until the node writes one, 2026-11-08: "no summary at all ... I
 * should not need to open it"), and
 * only the node's answers he has not reacted to that the summary did not supersede (2026-11-07: a
 * card showed the new summary and the older answer under it), each folded to a few lines with a Show
 * more / Show less toggle on the answer itself ("I have to click the corner text ... outrageous"). What he
 * already knew (src/core/org/thread-view.ts) is gone from the card; the whole conversation opens
 * from a toggle in the card body, numbered, with Split out on each message.
 *
 * A thread with nothing for him is out of sight (2026-11-01, the user: "if it is just assigned no
 * need to tell me, or doing, unless there are some update ... thread pending, which is auto hide
 * like closed"; then "if i reply to a thread, it shoud go out of the thread immediately instead of
 * just show working"): only needs and answered show (src/core/org/thread-view.ts shownToHim); his
 * reply makes a thread working, so it leaves at once, and a working thread stays out even with the
 * node's chat answer on it (2026-11-07, the user: the real reply comes about 20 s later, "before it
 * replies, what is the use?"). One the node let sit too long comes back with a line saying so
 * (thread-view.ts threadOverdue; Walnut wakes the node first, thread-recheck.ts). A summary already naming a task keeps no
 * second chip for it, and one reply that covered several threads stays off every card.
 *
 *   a card     state, where it came from (thread-origin.ts), time, title; the summary; its tasks the summary does not name; the answers
 *              still news folded behind "N new answers"; Conversation (N messages); Acknowledge, Follow up (a message filed
 *              under it). His own messages still waiting for an answer are not echoed back on the
 *              card (2026-11-01, the user, after a Follow up showed "Not answered yet: <his words>":
 *              "you definitely haven't answered ... you don't need to put it in this thread");
 *              they read in the conversation.
 *   its ask    a thread holding its task's own ask (core/org/thread-report-ask.ts) reads Needs you
 *              and its card is that ask (the one ask card, actions/AskCard.tsx, answered on the
 *              thread), its own summary under it
 *   Watching   the ones he (or the node) watches, a group of their own at the top (OrgThreadsWatching),
 *              each one ALSO in its own group, wearing the eye there (2026-11-23, the user: a watch is
 *              "its own category ... at the same time it is in Watching", like a task's watch); he
 *              drags them into his order, and a watch moves nothing else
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
import { countRender } from '@/utils/render-count';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMinuteNow } from '@/utils/minute-clock';
import { OrgThreadsWatching, type WatchingCopy } from './OrgThreadsWatching';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { Task } from '@open-walnut/core';
import { cardMessages, cardView, exchangesOf, hasUnreadReply, isInterim, messagesOnEntries, forHimInList, listedForHim, orderedForHim, overdueLine, replyIsCardIn, threadDeadline, sharedAnswers, snoozedNow, watchedNow, watchingOf, type SummaryLine, type ThreadExchange } from '@open-walnut/thread-view';
import { ICON_EYE, ICON_EYE_FILLED } from '@/components/common/Icons';
import { DisclosureButton } from '@/components/controls';
import { renderMarkdownWithRefs } from '@/utils/markdown';
import { useEntityLabelsVersion } from '@/hooks/useEntityLabels';
import { AgentText } from '@/components/common/AgentText';
import { useEntityClickHandler } from '@/hooks/useEntityClickHandler';
import { useAgentFileOpener } from '@/hooks/useAgentFileOpener';
import { THREAD_LIST_SOURCE, threadAnswerSource, threadOpenerSource, threadStandInSource, threadSummarySource } from './thread-text-source';
import { fullTime, timeAgo } from '@/utils/time';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { useExperimental, useExperimentalFlags } from '@/hooks/useExperimental';
import type { OrgThread, OrgThreadMessage, OrgThreadPatch } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';
import type { AnswerSettle } from './OrgInlineAnswer';
import { titleSaysQuestion } from './thread-ask-model';
import { SnoozedUntil } from './OrgThreadSnooze';
import { threadBadge } from './thread-badge';
import { AtWorkProvider, useAtWork, useWorkingTasksOf } from './at-work-hooks';
import { ORIGIN_ALL, fromOrigin, threadOrigin } from './thread-origin';
import { ThreadOriginFilter, useThreadOrigin } from './ThreadOriginFilter';
import { ThreadState } from './ThreadState';
import { ThreadIdMark } from './ThreadIdMark';
import { PoppedThreadCard } from './PoppedThreadCard';
import { inPendingTriage, noteInTriage, triageMergeEnds, wasInTriage } from './thread-triage';
import { entryAcks, showsAcknowledge } from './thread-card-actions';
import { ThreadTriageGroup } from './ThreadTriageGroup';
import { TopicThreadBadge } from '@/components/topics/TopicThreadBadge';
import { ThreadLetterAnswer, answersLetter } from './ThreadLetterAnswer';
import { ThreadChoiceAnswer, answersChoice } from './ThreadChoiceAnswer';
import { askThreadFocus, useFocusedThread } from './thread-focus';
import { AskCard } from '@/components/actions/ActionNeeded';
import { AskCardFrame } from '@/components/actions/AskCard';
import { NoticeClose } from '@/components/common/NoticeClose';
import { THREAD_CLOSE_LABEL, ThreadFoldedItem, useThreadFold } from './thread-fold';
import type { FoldPlace } from './thread-fold-default';
import { closedReason, type Writers } from './closed-reason';
import { MergedThreadRow } from './MergedThreadRow';
import { Answer, CardWords } from './thread-card-text';
import { AskedIn, FollowUp, NeedsAnswer, ThreadTools, type OnFollowUp } from './thread-card-answer';
import { FOLDED_GROUPS, backingNode, THREAD_GROUPS, ackCardLine, backFromKnown, doneKind, doneKindCounts, drawnGroups, groupThreads, handedWorkOf, inAcknowledged, isKnown, type ThreadGroup } from '@open-walnut/thread-groups';
import { ThreadParentLine } from './ThreadParentLine';
import { ThreadLayersContext, useThreadLayersValue } from './thread-layers-context';
import { useDoneKindSwitches } from './done-kind-switch';
import { TaskChips } from './ThreadTaskChips';
import { ThreadApprovals, useRevealApprovalThreads, useWaitingApprovals } from '@/components/approvals/ThreadApprovals';
import { quietTitle, waitingOn, waitingWords } from '@/components/approvals/thread-approvals';
import { KnownBlock } from './ThreadKnown';
import { OrgThreadsByState, ThreadsEmpty } from './OrgThreadsByState';
import { useThreadsHold } from './useThreadsHold';
import { useLeaveMotion } from './useLeaveMotion';
import { ThreadCardId, useLeaveCard, useLeftNow } from './useLeaveCard';
import { useOpenAtNewest } from '@/utils/open-at-newest';
import { ThreadDupRecord } from './ThreadDupRecord';
import { AnswerIsDescription, ThreadLatest, ThreadYouAsked } from './thread-reply-card';
import { ThreadReplyBody } from './thread-reply-body';
import { firstAsk, latestLine, openCardLatest } from './thread-reply-card-model';
import { ackSeenOfEntry, ThreadMessageRow, ThreadReplyLive, fromLabel } from './thread-reply-entries';
import { answerIsDescription } from '../../../../src/core/org/thread-reply-view';
import { useCardStreamSession, useLiftedLive, useLiveFor } from './card-stream';
import '@/styles/org-threads.css';
import '@/styles/notice-card.css';

/** No fold opened: how every node's Threads come up. */
const NO_FOLDS: ReadonlySet<ThreadGroup> = new Set();
import { EmptyState, LoadingState } from '@/components/common/EmptyState';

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
/** The folded line of a card's news: "1 new answer", "2 new answers", "1 new post", "3 new". */
function newLine(xs: readonly ThreadExchange<OrgThreadMessage>[]): string {
  const posts = xs.filter((x) => x.opener).length;
  const n = xs.length;
  if (!posts) return `${n} new ${n === 1 ? 'answer' : 'answers'}`;
  if (posts === n) return `${n} new ${n === 1 ? 'post' : 'posts'}`;
  return `${n} new`;
}
/** How much of his words the line above an answer quotes. */
const QUOTE_WORDS = 72;

/** Folds kept per task: the names of the ones he opened (a group id, or the flat list's hidden, snoozed, closed). */
export interface FoldMemory { opened: ReadonlySet<string>; set: (name: string, open: boolean) => void }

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
  /** The Brief is off (experiment brief_off): every thread in its state's group (OrgThreadsByState). */
  byState?: boolean;
  /** Threads only: his messages not filed yet, drawn first in Pending triage (ThreadsOnlyView). */
  pending?: ReactNode;
  /** Threads only: the folds he opened on this task, kept for it alone (ThreadsOnlyView); left out, each view's own rule below. */
  foldMemory?: FoldMemory;
}

/** Held since his Acknowledge (its card says what holds it): no ask of a task (askedIn) or a task's thread below. */
const knownHere = (t: OrgThread): boolean => !t.askedIn && !t.owner && isKnown(t);

/** Why it is closed, in the words every closed row uses (closed-reason.ts), and when. */
function closedWords(t: OrgThread, w: Writers, now: number): string {
  return `${closedReason(t, w)} \u00b7 ${timeAgo(t.closed!.at, { now })}`;
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

function Exchange({ x, t, name, state, now, shared, description }: { x: ThreadExchange<OrgThreadMessage>; t: OrgThread; name: string; state: OrgThreadsState; now: number; shared: boolean; description?: string | null }) {
  const closed = !!t.closed;
  if (x.opener && t.opener) {
    const from = fromLabel(x.opener);
    return (
      <li className="org-thread-exchange is-opener" data-testid="org-thread-exchange" data-n={0} data-known={x.known ? 'true' : 'false'}>
        <Answer text={x.opener.text} at={x.opener.at} by={`${name} opened this · ${from}`} known={x.known} now={now} testId="org-thread-opener" source={threadOpenerSource(t.opener)} />
      </li>
    );
  }
  // Holding words on a thread whose result is in (heldOpen false): an earlier exchange, muted, no news.
  const held = isInterim(x);
  return (
    <li className={`org-thread-exchange${held ? ' is-held' : ''}`} data-testid="org-thread-exchange" data-n={x.n} data-known={x.known ? 'true' : 'false'} {...(held ? { 'data-held': '' } : {})}>
      {x.messages.map((m, i) => <ThreadMessageRow key={m.id} m={m} n={x.n + i} t={t} state={state} />)}
      {x.answer && description && answerIsDescription(x.answer.text, description, false) ? (
        // threads_reply_is_card: the description above is this answer, so its words are not drawn twice.
        // Only the same words: a reply that holds the description and more (its part for another thread) reads whole here.
        <AnswerIsDescription by={name} at={x.answer.at} now={now} />
      ) : x.answer ? (
        <Answer text={x.answer.text} about={x.answer.about} at={x.answer.at} by={held ? `${name} \u00b7 while on it` : shared ? `${name} \u00b7 one reply to this and another thread` : name} known={x.known || held} now={now} source={threadAnswerSource(x.answer)} />
      ) : (
        <EmptyState size="row" title={closed ? 'No answer' : `${name} has not answered yet`} testId="org-thread-unanswered" />
      )}
    </li>
  );
}

/** A held ask drawn outside the Threads view (ThreadAskCard): its answer predicted on the click, and the list's own tools left of its Snooze. */
export interface HeldAskSlot { onAnswer?: (id: string, said?: string) => AnswerSettle; tools?: ReactNode }

function ThreadCard({ t, all, shared, tasks, state, onFollowUp, name, now, snoozed, owner, focused, listed, onReadWhole, copy, foldable, askSlot, compact, foldPlace }: {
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
  compact?: { onShowAll: () => void };
  /** Where the list draws it, for the fold its word starts with (thread-fold-default.ts). */
  foldPlace?: FoldPlace;
}) {
  /** The whole conversation shown, in place of what the card keeps. */
  const [open, setOpen] = useState(false);
  // Opened, it shows its newest message (in its own box above the chat, else brought into view in the list).
  const conversationRef = useRef<HTMLOListElement>(null);
  // Opened from the You asked line (threads_reply_is_card): at that message, else at the newest.
  const [openAt, setOpenAt] = useState<string | null>(null);
  useOpenAtNewest(conversationRef, open, openAt);
  /** The answers he has not seen, unfolded under the summary (folded by default). */
  const [unfolded, setUnfolded] = useState(false);
  const closed = !!t.closed;
  const watched = watchedNow(t);
  const domId = `${t.id}${copy ? '-watching' : ''}`;
  // Every control below that takes the card out of his sight goes through this one path (useLeaveCard.ts).
  const leave = useLeaveCard(state, t.id);
  // The one card (experiment threads_one_card, core/org/one-card.ts); off, the card as before it.
  const oneCard = useExperimental('threads_one_card');
  // A task's question is a thread (experiment ask_threads): its held ask is drawn as under the one card.
  const askThreads = useExperimental('ask_threads');
  const holds = oneCard || askThreads;
  // A reply is its thread's reply (experiment threads_reply_tag): the stand-in note says less (standInNote).
  const replyTag = useExperimental('threads_reply_tag');
  // The reply is the card (experiment threads_reply_is_card, thread-reply-card.tsx): two titles and the reply whole.
  // In force as the server reads it: only with card lines and one matter on too (thread-reply-view.ts replyIsCardIn).
  const replyCard = replyIsCardIn(useExperimentalFlags());
  // Its decision is asked in a task (core/org/thread-task-ask.ts): the card says where, not Needs you.
  const asked = !closed && !!t.askedIn;
  const letter = answersLetter(t);
  // It holds a Board choice (experiment brief_off): the card IS that choice, answered on its Board.
  const choice = !closed && answersChoice(t);
  // It holds the task's own ask (core/org/thread-report-ask.ts): the card IS that ask, with its box.
  const held = holds && !closed && !asked ? t.heldAsk : undefined;
  // Any kind of item: the task's ask, a question or a prompt its session waits on (taskAskNow).
  const heldItem = held ? owner?.user_status?.actions?.find((i) => i.id === held.id && !i.snoozedUntil) : undefined;
  // It waits on him: the one ask card's answer row (its choices, the box, Snooze), never Acknowledge,
  // which is for a card that asks no choice (2026-11-20, the user: "Acknowledge is for when I do not
  // need to make any choice").
  const needs = (oneCard || !!held) && !closed && !asked && t.state === 'needs';
  // He acknowledged it (core/org/thread-known.ts): in Acknowledged the card says the AI is deciding;
  // placed, where it went and why, and what it waits on in place of its summary.
  // His Acknowledge covers what was on the card then: a reply written after it is his to read, so the
  // card draws it with its own Acknowledge and the word of its state, never as held since (S1).
  const replyAfterAck = knownHere(t) && hasUnreadReply(t, {}, now);
  const known = knownHere(t) && !replyAfterAck;
  const deciding = known && inAcknowledged(t);
  const ackSays = !asked && !t.owner && !replyAfterAck ? ackCardLine(t) : null;
  const back = backFromKnown(t);
  // Its word and dot are its group's (core/org/thread-groups.ts), the one it is drawn in (thread-badge.ts).
  const badge = threadBadge(t, listed, now, useAtWork(), backingNode(owner));
  const origin = threadOrigin(t, name);
  // In a bound room a click on its title reads it whole elsewhere (onReadWhole); in a list, it unfolds in place.
  // In Watching, one line that opens the card in place, so a few watched threads never push Needs you down.
  const [copyOpen, setCopyOpen] = useState(false);
  const folded = !!copy && !copyOpen;
  const toggleOpen = () => { setOpenAt(null); setOpen(!open); };
  const onHead = () => (copy ? setCopyOpen(!copyOpen) : onReadWhole ? onReadWhole() : toggleOpen());
  // With the switch on the summary is the description, whole, and the answer it is is not among the new answers again.
  const card = useMemo(() => cardView(t, shared, replyCard ? { reply: true } : undefined), [t, shared, replyCard]);
  const desc = replyCard && card.summary.whole ? card.summary : null;
  const latest = replyCard ? latestLine(t, desc) : null;
  const headLatest = replyCard ? openCardLatest(t, desc) : null;
  // Phase 2: the card is its unread entries, oldest first, each answer whole (thread-reply-entries.tsx).
  const entries = useMemo(() => (replyCard && !asked && !held && !known ? card.entries ?? [] : []), [card, replyCard, asked, held, known]);
  // His messages on holding words only: drawn among the entries as still waiting, never one to acknowledge.
  const holding = useMemo(() => (replyCard && !asked && !held && !known ? card.waiting.filter(isInterim) : []), [card, replyCard, asked, held, known]);
  const drawn = entries.length > 0 || holding.length > 0;
  // What the card's Acknowledge sends: with a question on holding words, the answers drawn (an entry of
  // his message among them), so the card stays; else every entry when there are several, or the close.
  const ackPatch: OrgThreadPatch | null = holding.length
    ? (entries.some((e) => e.ackId) ? { ack_answers: entries.map(ackSeenOfEntry) } : null)
    : entries.length > 1 ? { ack_answers: entries.map(ackSeenOfEntry) } : { close: 'acked' };
  // The card's own Acknowledge is drawn (the actions row below): an entry's key is then the quiet one.
  const cardAck = !needs && !choice && !closed && !letter && !known && showsAcknowledge(t) && !!ackPatch;
  const onEntries = useMemo(() => new Set([...messagesOnEntries(entries), ...holding.flatMap((x) => x.messages.map((m) => m.id))]), [entries, holding]);
  // The words its session writes for it now (threads_card_stream, card-stream.ts), until the stored card holds them.
  const liveNow = useLiveFor(t);
  const liveSid = useCardStreamSession();
  const live = liveNow && !closed ? liveNow : null;
  const hisFirstAsk = replyCard ? firstAsk(t) : null;
  // His first message drawn in an entry needs no line pointing at it.
  const hisFirst = hisFirstAsk && !onEntries.has(hisFirstAsk.id) ? hisFirstAsk : null;
  // The "You asked" line above the card's words: the live entry never draws his message a second time.
  const youAsked = replyCard && hisFirst && !asked && !held && !known ? hisFirst : null;
  const unread = card.unread;
  const standIn = card.summary.from && card.summary.from !== 'none' ? standInNote(card.summary.from, name, replyTag) : null;
  // It sat too long with nothing from the node: the card says so (core/org/thread-view.ts threadOverdue).
  const quietAck = doneKindCounts() && doneKind(t);
  // A question handed on to a task that works keeps no clock: the card's row alone says where it is (thread-view.ts threadOverdue).
  const handedWork = useMemo(() => handedWorkOf(tasks), [tasks]);
  const overdue = closed || snoozed ? null : overdueLine(t, name, now, (iso) => timeAgo(iso, { now }), threadDeadline(t, tasks, now), handedWork);
  // The tasks the summary already shows as pills get no second chip (the renderer resolves them
  // from the task labels, so it is read again when one arrives, with the summary itself).
  const labels = useEntityLabelsVersion();
  const chips = useMemo(() => {
    if (!t.tasks?.length) return [];
    const named = new Set([...renderMarkdownWithRefs((desc ? desc.text : t.reply) ?? '').matchAll(/data-task-id="([^"]+)"/g)].map((m) => m[1]));
    // A task a handed-on row shows as its chip is named there, once (thread-reply-entries.tsx HandedTo).
    for (const x of holding) for (const id of x.answer?.handedTo ?? []) named.add(id);
    return t.tasks.filter((id) => !named.has(id) && id !== t.askedIn?.task);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `labels` is the renderer's own input
  }, [t.tasks, t.reply, desc, t.askedIn?.task, labels, holding]);
  const everyExchange = useMemo(() => exchangesOf(t), [t]);
  // With entries drawn the conversation folds only what they do not show (Earlier).
  const exchanges = useMemo(() => (drawn ? everyExchange.filter((x) => (x.opener ? !entries.some((e) => e.kind === 'opener') : !x.messages.some((m) => onEntries.has(m.id)))) : everyExchange), [everyExchange, drawn, entries, onEntries]);
  const follows = t.follows ? all.find((x) => x.id === t.follows) : undefined;
  // A message joined only for its timing is not on the card until the node checked it (thread-view.ts uncheckedJoin).
  const onCard = cardMessages(t);
  const last = onCard[onCard.length - 1] ?? t.opener;
  const count = drawn ? exchanges.reduce((n, x) => n + (x.opener ? 1 : x.messages.length), 0) : onCard.length + (t.opener ? 1 : 0);
  // With entries drawn, the answers he acknowledged one by one are in Earlier: its line says so (U6), so a gap in the numbers reads.
  const acked = drawn ? exchanges.filter((x) => !x.opener && x.messages.some((m) => m.readAt)).length : 0;
  const quote = (x: ThreadExchange<OrgThreadMessage>) => `\u201c${oneLine(x.messages.map((m) => m.text || 'A picture').join(' / '), QUOTE_WORDS)}\u201d`;
  const from = fromLabel;
  // Its × (a Watching copy's folds it back to its line): the card stays as it is, one line here.
  // Opened from a chat's thread link (focused), a folded card opens so its focus mark shows.
  // With threads_fold_by_state a card starts folded by its word, its line saying when a reply waits unread.
  const fold = useThreadFold(t, badge, foldable && !copy, { focused, place: foldPlace });
  if (fold.folded) return <ThreadFoldedItem t={t} badge={badge} onShow={fold.show} latest={latest?.text} unread={fold.byState && hasUnreadReply(t, {}, now)} byDefault={fold.byDefault} writing={!!live?.writing} />;
  const close = (copy ? (copyOpen ? () => setCopyOpen(false) : undefined) : foldable ? fold.fold : undefined);
  return (
    <li ref={copy?.setNodeRef} style={copy?.style} className={`org-thread${closed ? ' is-closed' : ''}${open ? ' is-open' : ''}${snoozed ? ' is-snoozed' : ''}${watched ? ' is-watched' : ''}${copy?.dragging ? ' is-dragging' : ''}${focused ? ' is-focused' : ''}${known ? ' is-known' : ''}${close ? ' has-close' : ''}`} data-testid="org-thread" data-thread-id={t.id} data-focused={focused ? 'true' : undefined} data-state={closed ? 'closed' : t.state} data-group={badge.group} data-acked-at-work={known ? 'true' : undefined} data-back-from-known={back ? 'true' : undefined} data-snoozed={snoozed ? 'true' : undefined} data-watched={watched ? 'true' : undefined} data-copy={copy ? 'watching' : undefined} data-folded={folded ? 'true' : undefined} data-asked-in={asked ? t.askedIn!.task : undefined} data-held-ask={held ? held.id : undefined}>
      {copy && (
        // A handle, not a button of the family: dnd-kit gives it its role and keyboard focus.
        <span className="org-thread-grip" data-testid="org-thread-watch-grip" aria-label={`Drag "${t.title}" to reorder Watching`} title="Drag to reorder" {...copy.grip}>
          <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="3" r="1.2" /><circle cx="7" cy="3" r="1.2" /><circle cx="3" cy="7" r="1.2" /><circle cx="7" cy="7" r="1.2" /><circle cx="3" cy="11" r="1.2" /><circle cx="7" cy="11" r="1.2" /></svg>
        </span>
      )}
      {close && <NoticeClose onClose={close} label={THREAD_CLOSE_LABEL} testId="org-thread-close" className="org-thread-close" />}
      <button type="button" className="org-thread-head" data-peek-row="" aria-expanded={copy ? copyOpen : open} aria-controls={copy ? undefined : `${domId}-conversation`} data-testid="org-thread-head" onClick={onHead}>
        <ThreadState badge={badge} />
        <span className="org-thread-meta">
          {/* Its own group's copy says it is also in Watching; the Watching copy needs no word for it. */}
          {watched && !copy && (<>
            <span className="org-thread-watch" data-testid="org-thread-watched" title={t.watched!.by === 'human' ? 'You watch this thread: it is also in Watching' : `${name} watches this thread: it is also in Watching`}>
              {ICON_EYE_FILLED}<span className="org-thread-watch-who">{t.watched!.by === 'human' ? 'Watching' : `Watched by ${name}`}</span>
            </span>{' \u00b7 '}
          </>)}
          {/* Where it came from, on every card: this task's own (his message, or its agent opened it), or a task below (thread-origin.ts). */}
          <span className="org-thread-from" data-testid="org-thread-from" data-origin={origin.from} title={origin.hover}>{origin.words}</span>{' \u00b7 '}
          {back && <span className="org-thread-back" data-testid="org-thread-back-from-known" title="You acknowledged it while its work ran; it came back with something new">New since you acknowledged{' \u00b7 '}</span>}
          {known
            ? <span className="org-thread-time" data-testid="org-thread-time" title={fullTime(t.ackedAt)}>You acknowledged {'\u00b7'} {timeAgo(t.ackedAt!, { now })}</span>
            : <span className="org-thread-time" data-testid="org-thread-time" title={fullTime(last?.at ?? t.updatedAt)}>{timeAgo(last?.at ?? t.updatedAt, { now })}</span>}
        </span>
        <span className="org-thread-title" data-testid="org-thread-title">{t.title}</span>
        {/* Only a latest line of its own: the description's first sentence would stand right above itself (the folded row keeps it). */}
        {headLatest && <ThreadLatest text={headLatest.text} from={headLatest.from} />}
      </button>
      {/* Its id (developer switch), beside the head, never inside it: the jump is its own control. */}
      <ThreadIdMark id={t.id} node={owner?.id} />
      {/* In Watching a card is one line (its state, title and time) until a click opens it in place. */}
      {!folded && (<>
      <TopicThreadBadge threadId={t.id} />
      {/* The thread it hangs under (threads_layers): one quiet line, its title a link to that card. */}
      <ThreadParentLine t={t} all={all} state={state} node={owner?.id} />
      {snoozed && t.snoozed && <SnoozedUntil until={t.snoozed.until} now={now} />}
      {follows && <p className="org-thread-follows">Asks again about “{follows.title}”</p>}
      {/* It came here with its work from another node (core/org/thread-follow.ts), or left for one. */}
      {!closed && t.movedFrom && <p className="org-thread-follows" data-testid="org-thread-moved-from" title={t.movedFrom.why}>Moved here from {t.movedFrom.title}{t.movedFrom.why ? `: ${t.movedFrom.why}` : ''}</p>}
      {closed && t.movedTo && <p className="org-thread-follows" data-testid="org-thread-moved-to" title={t.movedTo.why}>Moved to {t.movedTo.title}{t.movedTo.why ? `: ${t.movedTo.why}` : ''}</p>}
      {ackSays && <p className="org-thread-follows org-thread-ack-line" data-testid="org-thread-ack-line" data-deciding={deciding ? 'true' : undefined}>{ackSays}</p>}
      {overdue && <p className="org-thread-overdue" data-testid="org-thread-overdue">{overdue}</p>}
      {asked && <AskedIn a={t.askedIn!} />}
      {held && (
        <div className="org-thread-held-ask" data-testid="org-thread-held-ask" data-ask-id={held.id}>
          {/* Its status a step behind (no item yet): the question in the agent's own rendering until it comes. */}
          {heldItem && owner
            ? <AskCard task={owner} item={heldItem} threadId={t.id} {...(titleSaysQuestion(t.title, heldItem.summary) ? { questionAbove: true } : {})} onAnswer={(id, said) => { const gone = leave.answer(said); const settle = askSlot?.onAnswer?.(id, said); return (f) => { gone(f); settle?.(f); }; }} {...(askSlot?.tools ? { tools: askSlot.tools } : {})} />
            : <CardWords testId="org-thread-held-question"><AgentText text={titleSaysQuestion(t.title, held.ask) ? held.more?.trim() || held.ask : held.more?.trim() ? `${held.ask}\n\n${held.more}` : held.ask} compact shortLinks {...threadSummarySource(t)} /></CardWords>}
          {held.reply && <CardWords testId="org-thread-reply"><AgentText text={held.reply} compact pictures shortLinks {...threadSummarySource(t)} /></CardWords>}
        </div>
      )}
      {known && !deciding && <KnownBlock t={t} tasks={tasks} name={name} />}
      {youAsked && <ThreadYouAsked ask={youAsked} now={now} onOpen={(id) => { setOpenAt(id); setOpen(true); }} />}
      {replyCard && (drawn || (desc && !asked && !held && !known)) ? (
        // The body every card draws the same (thread-reply-body.tsx): its entries, or its description.
        <ThreadReplyBody t={t} entries={entries} holding={holding} desc={desc} name={name} now={now} state={state} leave={leave} ackEach={entryAcks(t, { entries: entries.length, holding: holding.length, needs })} cardAck={cardAck} decision={needs} tasks={tasks} {...(compact ? { compact } : {})} />
      ) : !asked && !held && !known && (card.summary.by === 'node'
        ? (<>
          {/* The summary opens on the machine of the session that last wrote it, never the node's current one. */}
          <CardWords testId="org-thread-reply"><AgentText text={card.summary.text} compact pictures shortLinks {...threadSummarySource(t)} /></CardWords>
          {/* His message came after it: it says so until the node rewrites it (core/org/thread-view.ts summaryBehindHim). */}
          {card.summary.stale && <span className="org-thread-stand-in-note" data-testid="org-thread-summary-stale">Written before your latest message; {name} has not updated it yet</span>}
        </>)
        : (<>
          {/* No summary from the node yet: Walnut's own line, so the card never needs the conversation opened (2026-11-08).
              Its words being written stand in its place (below): never "has not answered yet" above them. */}
          {!live && <CardWords testId="org-thread-reply" className="is-stand-in" data={{ 'data-by': 'walnut' }}>
            {card.summary.from === 'none'
              ? <p>{name} has not answered yet</p>
              : <AgentText text={card.summary.text} compact pictures shortLinks {...threadStandInSource(t, card.summary)} />}
          </CardWords>}
          {standIn && !live && <span className="org-thread-stand-in-note" data-testid="org-thread-stand-in">{standIn}</span>}
        </>))}
      {replyCard && live && <ThreadReplyLive t={t} {...(liveSid ? { sid: liveSid } : {})} drawn={youAsked ? new Set([...onEntries, youAsked.id]) : onEntries} state={state} />}
      {chips.length > 0 && !known && <TaskChips ids={chips} tasks={tasks} />}
      {/* An approval its work waits on: answered here or in the corner, either takes it off both (ThreadApprovals.tsx).
          Once, on the card in its own group: never again on its copy in Watching. */}
      {!copy && <ThreadApprovals t={t} all={all} tasks={tasks} />}
      {/* The card is its title and summary: the new answers fold behind one line until a click
          (2026-11-08, the user: "the history should all be collapsed unless I click to expand"). */}
      {!drawn && !open && unread.length > 0 && (
        <DisclosureButton expanded={unfolded} className="org-thread-toggle" data-testid="org-thread-unread-toggle" onClick={() => setUnfolded(!unfolded)}>
          {newLine(unread)}
        </DisclosureButton>
      )}
      {!drawn && !open && unfolded && unread.length > 0 && (
        <ol className="org-thread-unread" data-testid="org-thread-unread">
          {unread.map((x) => (
            <li key={x.messages[0]?.id ?? 'opener'} className="org-thread-exchange" data-testid="org-thread-exchange" data-n={x.n} data-known="false">
              {x.opener && t.opener
                ? <Answer text={x.opener.text} at={x.opener.at} by={`${name} opened this \u00b7 ${from(x.opener)}`} known={false} now={now} testId="org-thread-opener" source={threadOpenerSource(t.opener)} />
                : <Answer text={x.answer!.text} about={x.answer!.about} at={x.answer!.at} by={name} known={false} now={now} re={quote(x)} source={threadAnswerSource(x.answer!)} />}
            </li>
          ))}
        </ol>
      )}
      {/* Compact above a chat with its "N earlier answers" line, which opens the card whole: the fold
          gives way to the answer's lines (thread-reply-entries.tsx; 2026-12-03 review). */}
      {count > 0 && !(compact && entries.length > 1) && (
        <DisclosureButton expanded={open} className="org-thread-toggle" data-testid="org-thread-history" aria-controls={`${domId}-conversation`} onClick={toggleOpen}>
          {drawn ? (open ? 'Hide earlier' : 'Earlier') : open ? 'Hide the conversation' : 'Conversation'} · <span data-testid="org-thread-count">{count} {count === 1 ? 'message' : 'messages'}</span>{acked > 0 && <span data-testid="org-thread-count-acked">{`, ${acked} acknowledged`}</span>}
        </DisclosureButton>
      )}
      {open && (
        <ol ref={conversationRef} id={`${domId}-conversation`} className="org-thread-conversation" data-testid="org-thread-messages">
          {exchanges.map((x) => <Exchange key={x.messages[0]?.id ?? 'opener'} x={x} t={t} name={name} state={state} now={now} shared={x.messages.some((m) => shared.has(m.id))} description={drawn ? null : desc?.text} />)}
        </ol>
      )}
      {/* Off (threads_one_card): the letter's buttons and box below the conversation, as before. */}
      {!oneCard && letter && <ThreadLetterAnswer t={t} leave={leave} />}
      {/* Its answer comes last, after its tasks and its conversation, as on every card (2026-11-21, the
          user's pick of ten whole-card designs: "2 is good").
          It holds a decision letter: the letter's buttons and box answer it, here and in the inbox at
          once, in the one ask card's row. */}
      {oneCard && letter && !heldItem && <AskCardFrame testId="org-thread-letter-card" className="org-thread-ask" answer={<ThreadLetterAnswer t={t} leave={leave} />} tools={<ThreadTools t={t} snoozed={snoozed} state={state} watched={watched} />} />}
      {choice && !letter && <AskCardFrame testId="org-thread-choice-card" className="org-thread-ask" answer={<ThreadChoiceAnswer t={t} leave={leave} />} tools={<ThreadTools t={t} snoozed={snoozed} state={state} watched={watched} />} />}
      {needs && !heldItem && !letter && !choice && <NeedsAnswer t={t} owner={owner} onFollowUp={onFollowUp} snoozed={snoozed} state={state} watched={watched} />}
      {/* A card waiting on him answers in the ask card's row just above (its own box and Snooze, or the
          held ask's): none of them twice, and no Acknowledge. */}
      {/* The ask card's own answer row (actions/ask-card.css), so every card's buttons, box, Snooze
          and Watch eye look and sit the same (2026-11-21, the user: "I lkike P1 button, not the stupid ugly
          current snooze or ack, also why they arenot even con sistent"): its buttons first, the box
          under them, Snooze and the Watch eye at the right of the box's line. */}
      {needs || choice ? null : (
        <div className="ask-card-answer org-thread-actions">
          {closed ? (<>
            <span className="org-thread-closed" data-testid="org-thread-closed">{closedWords(t, { name, node: owner?.id, tasks }, now)}</span>
            <button type="button" className="btn btn-sm" data-testid="org-thread-reopen" onClick={() => void state.update(t.id, { reopen: true })}>Reopen</button>
          </>) : (<>
            {/* Acknowledged already: the AI places it (core/org/thread-known.ts), no second button. */}
            {/* A done thread (thread-done-kind.ts) asks nothing of him: its Acknowledge is the quiet one. */}
            {/* Only a card whose result is in (thread-card-actions.ts): one still on its way has Follow up alone. */}
            {/* A question of his still on holding words keeps the card open (review round 3, M3): Acknowledge reads the answers drawn, never closes. */}
            {cardAck && showsAcknowledge(t) && ackPatch && <button type="button" className={quietAck ? 'btn btn-sm' : 'btn btn-sm btn-primary'} {...(quietAck ? {} : { 'data-primary': '' })} data-testid="org-thread-ack" onClick={() => void leave.patch(ackPatch)}>{entries.length > 1 ? `Acknowledge all \u00b7 ${entries.length}` : 'Acknowledge'}</button>}
            {onFollowUp && !letter ? (
              <FollowUp threadId={t.id} title={t.title} owner={owner} failure={leave.failure} onSend={(text, images) => leave.words('follow-up', text, () => onFollowUp(t.id, text, images))} />
            ) : null}
            <span className="ask-card-tools"><ThreadTools t={t} snoozed={snoozed} state={state} watched={watched} /></span>
          </>)}
        </div>
      )}
      </>)}
    </li>
  );
}

/** One thread of his list as every surface draws it: a thread of a task below is the ask card
 *  (PoppedThreadCard), the node's own the thread card. The Threads view and the top of the chat
 *  (TopThread) both draw through this, so one thread reads the same in both. */
export function ThreadItem({ t, all, shared, tasks, state, onFollowUp, name, now, snoozed, owner, focused = false, listed = true, onReadWhole, copy, foldable = true, askSlot, compact, foldPlace }: {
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
  compact?: { onShowAll: () => void };
  /** Where the list draws it (Pending triage, an approval waiting on it): its fold's start (thread-fold-default.ts). */
  foldPlace?: FoldPlace;
}) {
  // The card he just took away himself (useLeaveCard.ts) goes in this frame; its other cards with the lists, a frame later.
  const cardId = useId();
  if (useLeftNow(state, t.id, cardId)) return null;
  // A merged thread's record: one quiet line with where it went, nothing to act on (MergedThreadRow.tsx).
  if (t.closed && t.mergedInto) return <MergedThreadRow t={t} node={owner?.id} backing={backingNode(owner)} name={name} tasks={tasks} now={now} listed={listed} foldable={foldable} />;
  return (
    <ThreadCardId.Provider value={cardId}>
      {t.owner && owner
        ? <PoppedThreadCard node={owner.id} backing={backingNode(owner)} name={name} t={t} state={state} tasks={tasks} now={now} snoozed={snoozed} listed={listed} foldable={foldable} focused={focused} {...(foldPlace ? { foldPlace } : {})} approvals={<ThreadApprovals t={t} all={all} tasks={tasks} />} />
        : <ThreadCard t={t} all={all} shared={shared} tasks={tasks} state={state} onFollowUp={onFollowUp} name={name} now={now} snoozed={snoozed} owner={owner} focused={focused} listed={listed} foldable={foldable} {...(onReadWhole ? { onReadWhole } : {})} {...(copy ? { copy } : {})} {...(askSlot ? { askSlot } : {})} {...(compact ? { compact } : {})} {...(foldPlace ? { foldPlace } : {})} />}
    </ThreadCardId.Provider>
  );
}

export function OrgThreads({ name, owner, state, tasks, onFollowUp, now: nowGiven, byState = false, pending, foldMemory }: Props) {
  countRender('OrgThreads');
  // Its own minute while it shows threads, so a minute draws this list, never the node around it.
  const ownNow = useMinuteNow(nowGiven === undefined && !!state.threads?.length);
  const now = nowGiven ?? ownNow;
  // Whether the week's closed threads are open stays as it was left (utils/view-memory.ts).
  const [keptClosed, setKeptClosed] = usePageView('org', 'threads.showClosed', false, isBoolean);
  const [keptHidden, setKeptHidden] = usePageView('org', 'threads.showInProgress', false, isBoolean);
  const [keptSnoozed, setKeptSnoozed] = usePageView('org', 'threads.showSnoozed', false, isBoolean);
  // Threads only keeps each task's own folds, closed at first (2026-12-01, the user: "the inprogress
  // shoud be defalt be closed", then "they should be independt, also the same status shoudl be
  // remmebeded next time I open same layout"): foldMemory. Every other view keeps one choice for all.
  const kept = (name: string, own: boolean) => (foldMemory ? foldMemory.opened.has(name) : own);
  const showClosed = kept('closed', keptClosed);
  const showHidden = kept('hidden', keptHidden);
  const showSnoozed = kept('snoozed', keptSnoozed);
  const setShowClosed = (v: boolean) => (foldMemory ? foldMemory.set('closed', v) : setKeptClosed(v));
  const setShowHidden = (v: boolean) => (foldMemory ? foldMemory.set('hidden', v) : setKeptHidden(v));
  const setShowSnoozed = (v: boolean) => (foldMemory ? foldMemory.set('snoozed', v) : setKeptSnoozed(v));
  // The folds he opened (OrgThreadsByState): plain state of this view on this node, never kept, so
  // coming back (another node, the pane closed, a reload) shows them folded again; in Threads only
  // the ones he opened are kept for the task (foldMemory).
  const foldNode = owner?.id ?? name;
  const [folds, setFolds] = useState<{ node: string; opened: ReadonlySet<ThreadGroup> }>({ node: foldNode, opened: NO_FOLDS });
  // Another node shown in this same view: its folds start folded (and A, B, A folds A again).
  if (folds.node !== foldNode) setFolds({ node: foldNode, opened: NO_FOLDS });
  // The lists a card brought into view opened for this visit only (never kept): a focus, an approval.
  type Visit = { node: string; hidden: boolean; snoozed: boolean; closed: boolean; finished: boolean; triage: boolean };
  const NO_VISIT = { hidden: false, snoozed: false, closed: false, finished: false, triage: false };
  const [listsOpen, setListsOpen] = useState<Visit>({ node: foldNode, ...NO_VISIT });
  if (listsOpen.node !== foldNode) setListsOpen({ node: foldNode, ...NO_VISIT });
  const visit = listsOpen.node === foldNode ? listsOpen : { node: foldNode, ...NO_VISIT };
  const hiddenOpen = showHidden || visit.hidden;
  const snoozedOpen = showSnoozed || visit.snoozed;
  const closedOpen = showClosed || visit.closed;
  const openList = (which: keyof typeof NO_VISIT, on: boolean) => setListsOpen((l) => (l.node === foldNode && l[which] === on ? l : { ...(l.node === foldNode ? l : { ...NO_VISIT }), node: foldNode, [which]: on }));
  // The finished threads' own Done group (threads_done_group) keeps whether he opened it, folded at first.
  const [keptDone, setKeptDone] = usePageView('org', 'threads.showDone', false, isBoolean);
  // Pending triage, folded at first like In progress (ThreadTriageGroup); his click is kept.
  const [keptTriage, setKeptTriage] = usePageView('org', 'threads.showTriage', false, isBoolean);
  const triageOpen = kept('triage', keptTriage) || visit.triage;
  const setTriageOpen = (v: boolean) => (foldMemory ? foldMemory.set('triage', v) : setKeptTriage(v));
  const doneOpen = kept('finished', keptDone) || visit.finished;
  const setDoneOpen = (v: boolean) => (foldMemory ? foldMemory.set('finished', v) : setKeptDone(v));
  const doneKinds = useDoneKindSwitches();
  // The tasks he reads as Working now: a thread of one of them is drawn In progress, not Waiting (threads_working_by_task).
  const working = useWorkingTasksOf(tasks);
  // The node that may back its own threads: not an org lead, which only its tasks back (thread-at-work.ts backingNode).
  const backing = backingNode(owner);
  const visitFolds = folds.node === foldNode ? folds.opened : NO_FOLDS;
  const memo = foldMemory?.opened;
  const shownFolds = useMemo<ReadonlySet<ThreadGroup>>(() => (memo?.size ? new Set([...visitFolds, ...FOLDED_GROUPS.filter((g) => memo.has(g))]) : visitFolds), [visitFolds, memo]);
  const opened = useMemo(() => (doneOpen ? new Set([...shownFolds, 'finished' as const]) : shownFolds), [doneOpen, shownFolds]);
  /** `keep`: his own click (kept in Threads only); a card brought into view opens its fold for this visit only. */
  const openFold = useLeanCallback((g: ThreadGroup, open: boolean, keep = true) => {
    if (g === 'finished') {
      // His click is kept; a reveal opens it for this visit only; a close closes both.
      if (keep || !open) setDoneOpen(open);
      openList('finished', open && !keep);
      return;
    }
    if (foldMemory && (keep || !open)) foldMemory.set(g, open);
    setFolds((f) => {
      const was = f.node === foldNode ? f.opened : NO_FOLDS;
      if (f.node === foldNode && was.has(g) === open) return f;
      const next = new Set(was);
      if (open) next.add(g); else next.delete(g);
      return { node: foldNode, opened: next };
    });
  }, [foldNode, foldMemory]);
  const all = state.threads;
  const needsFirst = useExperimental('top_thread');
  // Bumped when a merged record's minute in Pending triage ends (below), so the lists are made again.
  const [tick, setTick] = useState(0);
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const { open: openAll, listedIds, forHimIds, hidden: hiddenAll, snoozed: snoozedAll, clock, triage: triageAll, triageIds, triageNext } = useMemo(() => {
    // The page's clock ticks once a minute; the re-read at a snooze's end (useOrgThreads) must not wait for it.
    const at = Math.max(now, Date.now());
    const list = all ?? [];
    // The list the header and the tab count (thread-view.ts listedForHim), so they agree.
    const listed = listedForHim(list, at);
    // A card from below listed only while his reply is on its way goes with the ones in progress (forHimInList).
    const forHim = forHimInList(listed, at);
    const shownSet = new Set(forHim);
    // Waiting for the agent to place it (thread-triage.ts): its own group, after the cards for him and before In progress.
    // Joined to another just now: its merged record stays in that place a minute (MERGED_SHOWN_MS).
    const mergedEnds = list.filter((t) => wasInTriage(t.id)).map((t) => triageMergeEnds(t, list)).filter((x): x is number => x !== null && x > at);
    // His Acknowledge the AI has not placed yet waits there as well, saying it was acknowledged (ackAwaitsPlace).
    const triage = orderedForHim(list.filter((t) => !snoozedNow(t, at) && !shownSet.has(t) && inPendingTriage(t, list, at)));
    const inTriage = new Set(triage);
    return {
      clock: at, triage, triageIds: new Set(triage.map((t) => t.id)), triageNext: mergedEnds.length ? Math.min(...mergedEnds) : null,
      // Newest change first (as the server sorts them); a watch moves nothing here. Under
      // top_thread the ones that need him lead the rest, the order the top of the chat steps in.
      open: orderedForHim(forHim, { needsFirst }),
      listedIds: new Set(listed.map((t) => t.id)),
      forHimIds: new Set(forHim.map((t) => t.id)),
      hidden: orderedForHim(list.filter((t) => !t.closed && !snoozedNow(t, at) && !shownSet.has(t) && !inTriage.has(t))),
      snoozed: list.filter((t) => snoozedNow(t, at)).sort((a, b) => a.snoozed!.until.localeCompare(b.snoozed!.until)),
    };
  }, [all, now, needsFirst, tick]);
  const closedAll = useMemo(() => (all ?? []).filter((t) => !!t.closed && !triageIds.has(t.id)), [all, triageIds]);
  // What this page drew in Pending triage: a merged record keeps that place only for one that was there.
  useEffect(() => { noteInTriage(triageAll.filter((t) => !t.closed).map((t) => t.id)); }, [triageAll]);
  // A merged record leaves Pending triage at its minute's end, not at the page's next minute tick.
  useEffect(() => {
    if (triageNext === null) return;
    const id = window.setTimeout(() => setTick((n) => n + 1), Math.max(0, triageNext - Date.now()) + 50);
    return () => window.clearTimeout(id);
  }, [triageNext]);
  // The filter by where they came from (ThreadOriginFilter.tsx), once a task below has a thread here:
  // every list shows the pick's threads, read after the lists are made, so no card changes its group.
  // Its chips count the cards drawn for him (forHimInList), as the list above them shows.
  const origin = useThreadOrigin(foldNode, all, forHimIds);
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
  const rootRef = useRef<HTMLDivElement>(null);
  // The finished kind in its own folded group, or inside Done (drawnGroups), as its switches say.
  const allGroups = useMemo(() => (byState ? drawnGroups(groupThreads((all ?? []).filter((t) => !triageIds.has(t.id)), clock, working, backing)) : null), [byState, all, clock, triageIds, doneKinds.counts, doneKinds.group, working, backing]);
  const groups = useMemo(() => (allGroups ? origin.onlyGroups(allGroups) : null), [allGroups, origin]);
  // A card that leaves fades as a grey box and the cards below glide up (threads_close_motion):
  // before the hold below, so its scroll keeper sees the card still in its place in this commit.
  useLeaveMotion(rootRef, foldNode, 'early');
  // While he reads, the cards hold their order and the one he reads its place (useThreadsHold.ts).
  const hold = useThreadsHold(rootRef, open, groups);
  // The flat list's snoozed and in-progress lists opened for a card on them: this visit only, never
  // his kept show-this choice (those change only by his own click).
  // The fold or the list a thread is drawn in opens for this visit (plain state, never kept).
  const revealCard = useLeanCallback((t: OrgThread) => {
    if (triageIds.has(t.id)) { openList('triage', true); return; }
    if (allGroups) {
      const g = THREAD_GROUPS.find((x) => allGroups[x].some((y) => y.id === t.id));
      if (g && FOLDED_GROUPS.includes(g)) openFold(g, true, false);
      return;
    }
    if (snoozedIds.has(t.id)) openList('snoozed', true);
    else if (hiddenAll.some((x) => x.id === t.id)) openList('hidden', true);
  }, [allGroups, openFold, snoozedIds, hiddenAll, foldNode, triageIds]);
  const focused = useFocusedThread(owner?.id, all, rootRef, (t) => {
    // The filter leaves it out: every thread shows again, so the asked one can.
    if (!fromOrigin(t, origin.pick)) origin.setPick(ORIGIN_ALL);
    // In a folded group: it opens, so the card can be brought into view.
    if (allGroups || triageIds.has(t.id)) { revealCard(t); return; }
    if (t.closed) openList('closed', true);
    else if (snoozedIds.has(t.id)) openList('snoozed', true);
    else if (hiddenAll.some((x) => x.id === t.id)) openList('hidden', true);
  });
  // A thread whose work waits on his approval opens where it is folded, once per approval, so the
  // approval on its card is in sight; folded again by him, it stays folded (ThreadApprovals.tsx).
  useRevealApprovalThreads(foldNode, all, tasks, revealCard);
  // Approvals waiting on the cards below the open ones: the lines that would say nothing below is
  // for him say they wait instead (waitingWords).
  const waiting = useWaitingApprovals(all, tasks);
  const waitingHidden = waitingOn(hidden, waiting);
  const waitingBelow = waitingHidden + waitingOn(snoozed, waiting);
  // Nothing in either view: one empty line (ThreadsEmpty). A new topic starts from the Org list's
  // Topics heading or a task's menu, never here: a topic is not a thread (2026-11-23, the user, on
  // "+ New topic" in the Threads view: "Topic is topic").
  // A thread whose words its session writes now, out of sight where the list keeps it (in progress, a
  // fold not opened): drawn at the top while it is written (threads_card_stream, card-stream.ts).
  // Through the list's own hold: while he reads nothing comes to the top or leaves it (card-stream-model.ts nextLift).
  const liftedIds = useLiftedLive((id) => {
    const t = (all ?? []).find((x) => x.id === id);
    if (!t || t.closed) return true;
    if (triageIds.has(t.id)) return triageOpen;
    if (allGroups) { const g = THREAD_GROUPS.find((x) => allGroups[x].some((y) => y.id === t.id)); return !!g && (!FOLDED_GROUPS.includes(g) || opened.has(g)); }
    if (forHimIds.has(t.id)) return true;
    return snoozedIds.has(t.id) ? snoozedOpen : hiddenOpen;
  }, hold.reading);
  const lifted = useMemo(() => liftedIds.flatMap((id) => (all ?? []).filter((t) => t.id === id)), [liftedIds, all]);
  const nothing = all !== null && !state.error && !lifted.length && !triage.length && !pending && (groups ? !THREAD_GROUPS.some((g) => groups[g].length > 0) : !open.length && !hidden.length && !snoozed.length);
  // A card drawn in Pending triage keeps how it showed, and one an approval waits on is never folded away (thread-fold-default.ts).
  const card = (t: OrgThread, copy?: WatchingCopy) => <ThreadItem key={t.id} t={t} all={all ?? []} shared={shared} tasks={tasks} state={state} onFollowUp={onFollowUp} name={name} now={clock} snoozed={snoozedIds.has(t.id)} owner={owner} focused={focused === t.id && !copy} listed={listedIds.has(t.id)} foldPlace={{ triage: triageIds.has(t.id), approval: waiting.has(t.id) }} {...(copy ? { copy } : {})} />;
  // Threads under a parent (threads_layers): what the card menu's Move under... reads. Every thread is its own card in its own list.
  const layers = useThreadLayersValue(all, state);
  // Watching: his watched threads, each also drawn in its own group below (a thread of a task
  // below is watched in that task's own Threads, never from here).
  const watching = useMemo(() => watchingOf(origin.only((all ?? []).filter((t) => !t.owner))), [all, origin]);
  const watchingList = all !== null && (
    <OrgThreadsWatching threads={watching} card={(t, copy) => card(t, copy)} onReorder={(writes) => { for (const w of writes) void state.update(w.id, { watch_at: w.watch_at }); }} />
  );
  // Pending triage: after the cards for him (Needs you, then the results) and before In progress, in
  // both layouts (2026-12-03, the user: "should be after the need before inprogress").
  const triageGroup = all !== null && (triage.length > 0 || !!pending)
    ? <ThreadTriageGroup count={triage.length} pending={pending} open={triageOpen} onOpen={(v) => { openList('triage', v); setTriageOpen(v); }}>{triage.map((t) => card(t))}</ThreadTriageGroup>
    : null;
  return (
    <ThreadLayersContext.Provider value={layers}>
    <AtWorkProvider value={working}>
    <div ref={rootRef} className="org-threads" data-testid="org-threads" onClick={onEntityClick} {...hold.handlers}>
      {state.error && <p className="org-thread-error" data-testid="org-threads-error">{state.error}</p>}
      {all === null && !state.error && <LoadingState size="section" title="Loading threads…" />}
      {origin.choices && <ThreadOriginFilter choices={origin.choices} pick={origin.pick} onPick={origin.setPick} />}
      {lifted.length > 0 && <ul className="org-thread-list" data-testid="org-thread-list-live" data-show="live">{lifted.map((t) => card(t))}</ul>}
      {hold.groups && all !== null && <OrgThreadsByState triage={triageGroup} watching={watchingList} groups={hold.groups} opened={opened} onOpen={openFold} card={(t) => card(t)} name={name} owner={owner} epoch={state.catchUp ?? 0} {...(owner ? { onShowThread: (id: string) => askThreadFocus(owner.id, id) } : {})} />}
      {!groups && (<>
      {watchingList}
      {all !== null && !open.length && !lifted.length && !triage.length && !pending && (hidden.length || snoozed.length
        ? <EmptyState size="section" title={quietTitle(waitingBelow)} hint={`${hidden.length ? `${name} is on the ones below; each` : 'Each snoozed one below'} comes back here when there is news.`} testId="org-threads-empty" />
            : <ThreadsEmpty />)}
      {!!open.length && <ul className="org-thread-list" data-testid="org-thread-list" data-show="open">{hold.open.map((t) => card(t))}</ul>}
      {triageGroup}
      {snoozed.length > 0 && (
        <DisclosureButton expanded={snoozedOpen} className="org-threads-closed-toggle" data-testid="org-threads-snoozed" onClick={() => { openList('snoozed', !snoozedOpen); setShowSnoozed(!snoozedOpen); }}>
          {snoozed.length} snoozed
        </DisclosureButton>
      )}
      {snoozedOpen && snoozed.length > 0 && <ul className="org-thread-list" data-testid="org-thread-list-snoozed" data-show="snoozed">{snoozed.map((t) => card(t))}</ul>}
      {hidden.length > 0 && (
        <DisclosureButton expanded={hiddenOpen} className="org-threads-closed-toggle" data-testid="org-threads-hidden" onClick={() => { openList('hidden', !hiddenOpen); setShowHidden(!hiddenOpen); }}>
          {hidden.length} in progress, {waitingHidden ? waitingWords(waitingHidden) : 'nothing for you'}
        </DisclosureButton>
      )}
      {hiddenOpen && hidden.length > 0 && <ul className="org-thread-list" data-testid="org-thread-list-hidden" data-show="hidden">{hidden.map((t) => card(t))}</ul>}
      {closed.length > 0 && (
        <DisclosureButton expanded={closedOpen} className="org-threads-closed-toggle" data-testid="org-threads-closed" onClick={() => { openList('closed', !closedOpen); setShowClosed(!closedOpen); }}>
          {closed.length} closed this week
        </DisclosureButton>
      )}
      {closedOpen && closed.length > 0 && <ul className="org-thread-list" data-testid="org-thread-list-closed" data-show="closed">{closed.map((t) => card(t))}</ul>}
      </>)}
      <ThreadDupRecord node={owner?.id} name={name} threads={all} now={clock} />
    </div>
    </AtWorkProvider>
    </ThreadLayersContext.Provider>
  );
}
