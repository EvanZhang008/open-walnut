/**
 * One thread's part of a reply, drawn in the chat as that thread's card (experiment threads_chat_cards;
 * the reply reads as the cards it answered, the card shows the basic
 * information, its parent and its status, and Acknowledge can be pressed right there).
 *
 * The Threads list's own parts, never a second style: its head is the card's state (ThreadState,
 * threadBadge) and the thread's title, which opens the thread where a thread line under a reply
 * opens it (useOpenReplyThread: followed to where it is now through a merge or a move, threadNow);
 * then the card's Parent line (ThreadParentLine); then the part's words, drawn by the chat's own
 * renderer; then the foot of a box of the card: the Acknowledge of the answer this part is
 * (chat-thread-card-model.ts partAnswerOf), the same write as on the Threads list, so both agree at
 * once. After his press the card is greyed in place with the stay's label ("Acknowledged", Undo:
 * stay-label.tsx StayLabel), never moved or taken away; his Undo takes that one press back. The
 * title and the Parent link only go somewhere, so they stay live on the greyed card ([data-stay-live]),
 * as do the links in its words (the words renderer marks its own root live: utils/stay-live.ts).
 * A press the server did not take comes off, the shared words saying why (thread-write-failure.tsx).
 * Every card of a finished row says where it stands, so no card is left without a foot: its
 * Acknowledge; greyed once read, by his press here, in the Threads list or another way, after a reload
 * too ("Acknowledged" where his Acknowledge read it, else "Read"). A card with nothing to press and
 * nothing read (kept, or updated since: PartFoot) draws one quiet line instead
 * (chat-thread-card-model.ts PART_FOOTS): its words, and where newer words or the thread are.
 * While it is white that line has an Acknowledge too (a white card always has
 * one): the card's seen mark (src/core/org/card-seen.ts, chat-card-seen.ts), which greys this card
 * alone in place ("Acknowledged", Undo for SEEN_UNDO_MS) and reads no box, closes nothing and changes
 * nothing of the thread; the line's words and link stay, its seat keeping the label's room so a press
 * moves nothing. The mark names the card by ids (the thread it is now, this reply row's message id),
 * and counts only where the card has no box to read (chat-thread-card-grey.ts SEEN_BY `mark`): on an
 * `ack` card the box's read decides, and his Acknowledge there writes the box's read and the mark, so
 * the card stays grey once newer words replace its box.
 *
 * A finished part that only says the work goes on is a light card (lightPartOf), from the part's own
 * end line on: the same frame, its content one compact row (chat-thread-card-light.tsx), no Acknowledge,
 * greyed (chat-thread-card-grey.ts: the card's colour says only whether he has looked at it, and it asks
 * nothing of him), its quiet word saying so ("No action needed"); its status word says the work goes on.
 *
 * His Reply greys every kind of card in place (2026-12-14; chat-thread-card-grey.ts cardGreyOf): the
 * stay's look and the Threads list's word for a card his typed reply greyed ("Replied"), its Acknowledge
 * gone with its room kept, the Reply key still live for a second Reply, from the moment the server took
 * his words, read from the stored thread after that (the same after a reload).
 *
 * The head reads the thread's store, never the reply's end line: a reply still written shows the frame and
 * its title from its opening line on, and the thread's state and line once the turn's end stored it (they
 * are the reply before's until then). A full card's end line changes nothing above its words
 * (chat-thread-cards.spec.ts). A light card's end line keeps the frame's top and the head; the padding
 * narrows and the words move up into the head's row, so the card gets shorter from its bottom. Its keys
 * come when the whole reply finished, in a seat the row kept, so neither its height nor its top moves
 * (chat-thread-card-light.spec.ts measures both).
 *
 * A card folds to one grey row once a newer card of its thread that says the same again is drawn below it
 * with its end line (chat-card-fold.ts, 2026-12-15 and 2026-12-23): the light row's look with
 * the title, "Updated" and Latest reply, no state head, no Reply, no Acknowledge; a click on the row
 * opens its old words below it, read only, and a second click closes them.
 */
import { type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ReplyThread } from '@open-walnut/reply-thread';
import { cardView, replyIsCardIn, sharedAnswers } from '@open-walnut/thread-view';
import type { ChatPiece } from '../../../../src/lib/card-chat-pieces';
import type { CardTag } from '../../../../src/lib/card-tag';
import type { OrgThread } from '@/api/org-threads';
import { RichMarkdown } from '@/components/chat/RichBlocks';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useExperimental, useExperimentalFlags } from '@/hooks/useExperimental';
import { useAfter } from '@/hooks/useAfter';
import { useMinuteNow } from '@/utils/minute-clock';
import { stripQuestionTag } from '@/utils/question-tag';
import { stripTurnMarker } from '@/utils/turn-end-marker';
import { log } from '@/utils/log';
import { THREAD_GONE_HINT } from '@/utils/thread-link-facts';
import { useOrgThreads } from '@/components/org/useOrgThreads';
import { threadBadge } from '@/components/org/thread-badge';
import { questionsDrawn } from '@/components/org/kept-question';
import { useAtWork } from '@/components/org/at-work-hooks';
import { ThreadState, wordInRoom } from '@/components/org/ThreadState';
import { EARLIER_WORD, noActOfHis } from '@/components/org/decision-ended';
import { ACK_WORD, choseWord, stateWordOf } from '@/components/org/stay-words';
import type { BoxSays } from './thread-refs-context';
import { TaskChips } from '@/components/org/ThreadTaskChips';
import { useWordsEdit, WordsField, WordsPencil } from '@/components/org/thread-words-edit';
import { CardHeadName, ConversationWord, LineRoom, useCardNames, useConversations, useHeadBadge, useHeadLine, useHeadStatus } from '@/components/org/ConversationStatus';
import { CardChoiceSaid, CardHeadStatus, CardReplyKey, MESSAGE_KEYS } from '@/components/org/message-keys';
import { useHadOnScreen } from '@/components/org/had-on-screen';
import { boxStatusOf, onMessage, STATUS_LOOK } from '@/components/org/conversation-status';
import { CardIdWordsOf } from '@/components/org/card-id-words';
import { bodyWithoutHead, bodyWithoutTitle, drawnOnChatCard, sameWords } from '@/components/org/thread-tldr';
import { ChatCardDescription, useChatCardDescription } from '@/components/org/thread-description-row';
import { askPutBy, decidedOn } from '@/components/org/request-decided';
import { asAsked, asksNamed, questionNameOf } from '@/components/org/kept-question';
import { lastDecided } from '../../../../src/core/org/thread-line-over';
import { pickLabelOf } from '../../../../src/core/org/thread-repick';
import { offersDecision } from '@/components/org/thread-cards-tree-model';
import { ThreadParentLine } from '@/components/org/ThreadParentLine';
import { StayLabel } from '@/components/org/stay-label';
import { ChatUndelivered, LostChoice, LostChoiceContext, lostWord, useLostChoice } from '@/components/org/undelivered-answers';
import { ackAnswersPatch } from '@/components/org/thread-card-ack';
import { ApiError } from '@/api/api-error';
import { filedPress } from '@/components/org/useAckStay';
import { ReplyThreadContext, useOpenReplyThread } from './reply-thread-line';
import { threadNow } from './hidden-card-lines-model';
import { useThreadElsewhere } from './thread-elsewhere';
import { CHANGED_WORDS, CardWriteFailure, KEPT_WORDS, NOT_SAVED_WORDS, failureOfPatch, failureWords, undoGone, type WriteFailure } from '@/components/org/thread-write-failure';
import { AWAY_FOOTS, GONE_TITLE, PART_FOOTS, UPDATED_WORDS, awayFootOf, elsewhereWord, chatPresses, lightBadgeOf, filedOn, lightPartOf, lineBeforeReply, partStandingOf, pressKey, pressNames, seenRowOf, pressUndoOf, type ChatPress, type PartAnswer } from './chat-thread-card-model';
import { NOTHING_WORD, answeredItsAsk, keepsReply, saidKeysOf } from './chat-card-stored-reply';
import { CHAT_CARD_ROWS, CardFoot, FootRoom, FootStanding } from './chat-thread-card-foot';
import { LightRowTail } from './chat-thread-card-light';
import { replyTargetOf } from './chat-card-reply-model';
import { answeredAskAmong } from '@/components/org/box-reply-ref';
import { ChatCardHoldContext, ChatOwnWordsContext, useCardReply } from './chat-card-reply';
import { CHOSE_BEFORE_MS, SEEN_BY, answeredWord, cardAckOf, cardGreyOf, chosenOn, greyedHead, headOverChoice } from './chat-thread-card-grey';
import { useAskHeld, useNoteAsking } from './chat-card-ask-held';
import { CHOSEN_LOOK_MAX, askedHere, chosenHere, chosenLook, saysItsQuestion } from './chat-card-chosen';
import { DecidedOnCard } from './chat-card-decided';
import { lostChoiceOf, takenBackOf } from '@/components/org/lost-choice';
import { markCardSeenHere, unmarkCardSeenHere, useCardSeenMarks, useCardSeenSince } from './chat-card-seen';
import { HUMAN_BY, SEEN_UNDO_MS, seenMarkOf, type CardRef } from '../../../../src/core/org/card-seen';
import { STAY_GREYED } from '@/utils/stay-live';
import { DrawnCardsContext, TurnRunningContext, cardAsksOf, cardFolds, drawnAtOf, severalAsked, foldsUnder, newerSpeaks, pressHolds, usePutDrawnCard, useReplyStay, useThreadCardsHeard } from './chat-card-fold';
import { useRowDisclosure } from './row-disclosure';
import { LIGHT_CARD, useLightCard } from '@/components/org/light-card';
import { DoneKey, HandledRow, LighterChatCard, lighterSaysOf, useFieldWaits } from './chat-card-lighter';
import { RowsAway, doneHereAt, doneNow, fieldHolds, rowsOnCards, useHandledFold } from './chat-card-handled';
import { askedOf } from './chat-card-request';
import { cardRowOf, rowOver, saysOnly } from './chat-card-reply-model';
import '@/styles/thread-reply-entries.css';
import '@/styles/thread-card-boxes.css';
import '@/styles/org-threads.css';
import '@/styles/thread-ack-stay.css';
import '@/styles/chat-thread-card.css';

/** What the chat's renderer needs to draw words (SessionMessage's own props for RichMarkdown). */
export interface ChatWordsProps { cwd?: string | undefined; host?: string | undefined; inlineImages?: boolean | undefined }

/** The card's own frame: its greyed state is read by the stay's styles and its label's quiet scope. */
export { CHAT_CARD_ROWS };
const UNKNOWN_TITLE = 'A thread';
/** A part no reply records: his words that name a reply are never under it. */
const NO_REPLIES: NonNullable<PartAnswer['replies']> = [];
/** A `kept` card with a newer one below: its line never says the thread's state now. */
const PAST_LINE = { kind: 'line', words: UPDATED_WORDS, link: 'latest' } as const;
/** A finished part of a reply whose turn goes on: its line is stored when the turn ends, and its keys come with it. */
const GOING_LINE = { kind: 'line', words: 'Still working on this reply. Its buttons come when it ends.', link: null } as const;
/** Said only once it lasts: most turns end within this of their last words. */
const GOING_AFTER_MS = 4_000;

const NO_LATER: readonly undefined[] = [];

export function ChatThreadCard({ piece, rowAt, rowId, nth, headElsewhere, later = NO_LATER, rowThreads, rowCards, rowStreaming, scope, streaming, md }: {
  piece: Extract<ChatPiece, { kind: 'card' }>;
  /** The reply row's time: an answer read from the row is filed at it. */
  rowAt: string;
  /** The reply row's own id (its message id): the card's seen mark names it (absent: its time does). */
  rowId?: string | undefined;
  /** Its place among the row's cards of its thread (rowPlacesOf). */
  nth: number;
  headElsewhere: boolean;
  /** The lines of the row's later cards of its thread (rowPlacesOf). */
  later?: readonly (CardTag | undefined)[];
  /** The row's thread entries as served (`thread`, `wrote`): the one of this thread names the replies its turn filed the part as (ReplyThread.replies). */
  rowThreads?: readonly ReplyThread[] | undefined;
  /** The threads the row draws full cards for, by the ids it names: a card whose thread was merged into one of them leaves its decision to that card. */
  rowCards?: string | undefined;
  /** The reply row is still written: its time is the client's and its answer still grows, so no Acknowledge yet. */
  rowStreaming: boolean;
  /** The words' scope for the renderer (one per piece of the row). */
  scope: string;
  /** The reply is still written: its last words may hold the start of a tag. */
  streaming: boolean;
  md: ChatWordsProps;
}) {
  const host = useContext(ReplyThreadContext);
  const chatState = useOrgThreads(host?.chat, !!host);
  const chatThreads = chatState.threads;
  const now = useMinuteNow();
  const working = useAtWork();
  const open = useOpenReplyThread();
  // A line kept apart with no title follows its card's record only to a card of this row.
  const rowKey = rowThreads?.map((e) => e.id).join(' ') ?? '';
  const where = useMemo(() => threadNow(piece.thread, chatThreads, piece.tag, rowKey ? rowKey.split(' ') : undefined), [piece.thread, piece.tag, chatThreads, rowKey]);
  // Another task's thread is read from that task's list and written to it (`holder`): the card that says "Need you to
  // read" or "decide" has the key for it, whoever holds the thread.
  // The row's entry for this thread, by its id now or as the part named it: which replies its turn filed the part as, and when.
  const filedSig = JSON.stringify(filedOn(rowThreads, where.thread.id, piece.thread));
  const filed = useMemo(() => JSON.parse(filedSig) as ReturnType<typeof filedOn>, [filedSig]);
  // Its reply went to another thread with a split of this one: the card goes with it.
  const split = useMemo(() => {
    const ids = [...(filed.replies ?? []), ...(filed.beside ?? [])], its = chatThreads?.find((x) => x.id === where.thread.id);
    const to = ids.length && its && !keepsReply(its, ids) ? chatThreads!.find((x) => keepsReply(x, ids)) : undefined;
    return to && { id: to.id, title: to.title };
  }, [filed, where, chatThreads]);
  const { at, there, mine, all: thereAll, backing: thereBacking, state: thereState, below } = useThreadElsewhere(host?.chat, split ?? where.thread);
  const here: OrgThread | undefined = !at.node && !at.gone && !at.away ? chatThreads?.find((x) => x.id === at.id) ?? mine : undefined;
  const t = here ?? there;
  const elsewhereNow = !here && !!there;
  const [holder, state, threads, backing] = elsewhereNow ? [at.node, thereState, thereAll, thereBacking] : [host?.chat, chatState, chatThreads, host?.backing];
  // Its seen marks are kept by the task whose thread it is: one of a task below, listed in this chat (`t.owner`), is not this chat's.
  const marksAt = t?.owner?.task_id ?? holder;
  const shared = useMemo(() => sharedAnswers(threads ?? []), [threads]);
  // The description its thread's card draws, its time: the head's line reads its `latest` by it, as the Threads list does (freshLatest).
  const names = useCardNames(), replyCard = replyIsCardIn(useExperimentalFlags());
  const headDesc = useMemo(() => { if (!names || !replyCard || !here) return null; const s = cardView(here, shared, { reply: true }).summary; return s.whole ? s : null; }, [names, replyCard, here, shared]);
  const words = useMemo(() => stripTurnMarker(stripQuestionTag(piece.text), streaming), [piece.text, streaming]);
  // Its thread's Description, decided once for its head and its row (thread-description-row.tsx).
  const description = useChatCardDescription(here);
  // Its turn still runs: a row that streams, or one a read in the middle of the turn (a reload, a reconnect)
  // brought saved, its part not filed yet (`filed`: only the turn's end writes it). The store may hold no box of it
  // before that end, so none found says nothing.
  const running = useContext(TurnRunningContext);
  const inTurn = rowStreaming || (filedSig === '{}' && !!rowId && !!running?.has(rowId));
  const byReply = useExperimental('threads_request_response');
  const lighter = useLightCard();
  // The thread's other cards in this chat (chat-card-fold.ts). Of those below, a standing reads which replies they are alone, so what a card puts there never comes back to it.
  const drawn = useContext(DrawnCardsContext);
  const drawnAt = drawnAtOf(rowAt, rowStreaming);
  const cardsDrawn = useThreadCardsHeard(drawn, t ? at.id : undefined, drawnAt);
  const row = useMemo(() => ({ at: rowAt, id: rowId, streaming: rowStreaming, ...filed }), [rowAt, rowId, rowStreaming, filed]);
  const saidKeys = t ? saidKeysOf(t, { ...row, of: piece.tag }).join(' ') : '';
  const belowSays = [...cardsDrawn.newer.flatMap((c) => c.says ?? []), ...(t ? later.map((of) => saidKeysOf(t, { ...row, of }).join(' ')) : [])].join(' ');
  const standing = useMemo(() => {
    const s = t ? partStandingOf(t, shared, now, { ...row, of: piece.tag, below: belowSays.split(' ').filter(Boolean) }, { closed: piece.closed }, byReply) : null;
    return s && inTurn && !s.answer && !s.said ? { answer: null, foot: null } : s;
  }, [t, shared, now, row, inTurn, belowSays, piece.tag, piece.closed, byReply]);
  // By the row's own id, as its seen mark: two replies can carry one time, and his press on one was then a press on both.
  const key = pressKey(piece.thread, rowId || rowAt, nth);
  const cardRef = useRef<HTMLElement>(null);
  // A light card asks nothing of him: never an Acknowledge, and greyed. Light from its own
  // end line on, on a thread the chat reads here (one of another task keeps the foot that says whose it is, `bare`: its part's own state, and no key).
  const bare = !!t && lightPartOf(piece, words, standing), light = bare && !!here;
  usePutDrawnCard(drawn, key, t ? { thread: at.id, at: drawnAt, since: Date.parse(rowAt), closed: piece.closed, words, says: saidKeys, light: bare, ...(piece.tag?.ask ? { ask: piece.tag.ask } : {}) } : null);
  const answer = standing?.answer ?? null;
  const marks = useSyncExternalStore(chatPresses.subscribe, () => chatPresses.get(key));
  const press = marks?.press;
  const failed = marks?.failed;
  const replies = answer?.replies ?? standing?.replies;
  const ack = answer?.ack ?? null;
  const title = t?.title || where.title || piece.tag?.title || (at.gone ? GONE_TITLE : UNKNOWN_TITLE);
  // Its words as drawn under the title, never saying the title again (thread-tldr.ts bodyWithoutTitle).
  // Once he chose, those it said then stay over its decision, and what the turn said on the thread after them stands under it.
  // An answer he took back unread (Discard) ends all that was kept of it: from there the card asks as it did.
  const newerAt = cardsDrawn.newer.filter((c) => !c.light).map((c) => c.at);
  const takenBack = takenBackOf(t, piece.tag?.ask, newerAt);
  const askKey = `${at.id}\n${piece.tag?.ask ?? words}\n${takenBack}`;
  // Only this card's own: the same question asked again later is another card, with words of its own.
  const lookKept = chosenLook.get(askKey);
  const lookThen = lookKept && (lookKept.words ? words.startsWith(lookKept.words) : !words) ? lookKept : undefined;
  const saidThen = lookThen?.words || words;
  const saidSince = words.slice(saidThen.length).trim();
  const shown = bodyWithoutTitle(saidThen, title);
  const merged = at.id !== piece.thread && !at.gone && !split;
  // A light card says its own part's state (lightBadgeOf); a full card the thread's.
  const fullBadge = t ? (bare ? lightBadgeOf(piece.tag) : null) ?? threadBadge(t, true, now, working, backing, shared) : null;
  // threads_conversation_status: a full card's head says the thread's status, and the message this part
  // answers (its box; a decision or words on no box: the filed reply with these words) its own above the
  // words, as in the list; a light card keeps its part's word.
  const conv = useConversations(bare ? undefined : t);
  // With a newer card of its thread below, its head says what it said then, never the thread's state and line
  // now over older words (2026-12-23: a read answer read "Needs you" once the thread asked him something later).
  // So it is too where another card of the same reply says the thread's state (rowPlacesOf).
  // `decided`: it asked here on this page, and stays while it says what he chose, whatever the turn does.
  const decided = useSyncExternalStore(askedHere.subscribe, () => askedHere.has(askKey));
  // The question this card's own message put, whatever else its thread asks by then: another one is never drawn in its place. Where the chat
  // shows several of its thread, each waits on its own card; one alone goes on to the newest card once this one has left his screen.
  const next = cardsDrawn.newer[0], until = next && (Number.isFinite(next.since) ? next.since : next.at);
  const its = useMemo(() => (t && !bare && piece.tag?.ask ? askPutBy(t, piece.tag.ask, until) : undefined), [t, bare, piece.tag?.ask, until]);
  const waits = useMemo(() => (t && its ? asksNamed(t, its) : null), [t, its]), several = severalAsked([piece.tag?.ask, ...cardsDrawn.older.map((c) => c.ask), ...cardsDrawn.newer.map((c) => c.ask)]);
  const asking = waits ?? t, askSeen = useAskHeld(key, asking);
  // Nor while he looks at what it asks (chat-card-ask-held.ts): the card stays as it is till it has left his screen.
  const behind = headElsewhere || (!askSeen && newerSpeaks(cardsDrawn.newer, decided, !!saidKeys)), own = several || !behind ? waits : null, past = behind && !own;
  const badgeNow = useHeadBadge(fullBadge, useHeadStatus(bare ? undefined : t));
  // Until the turn's end stores this part, the thread's state and line are those of the reply before: its head
  // says neither, from its opening line on (2026-12-23: "Need you to read" over a new question, with nothing to
  // press and no word why, for nine minutes while a Stop hook had sent the turn on).
  // Its decision may be stored before that end (the check that sends a turn on writes it first: org/reply-card-stop.ts):
  // once the thread asks this part's own question, the card offers its choices at once.
  const askStored = !!t && piece.closed && piece.tag?.state === 'needs' && offersDecision(t) && sameWords(piece.tag.ask, t.ask)
    && (piece.tag.options ?? []).join('\n') === (t.options ?? []).map((o) => o.label).join('\n');
  const chosen = useSyncExternalStore(chosenHere.subscribe, () => chosenHere.has(askKey));
  const going = !!t && inTurn && !bare && !standing?.foot && !askStored && !decided;
  const goingLong = useAfter(GOING_AFTER_MS, going && piece.closed && !!running);
  const badge = (past || going) && !bare ? null : badgeNow;
  const said = conv ? onMessage(standing?.said ?? (answer ? boxStatusOf(conv, { key: answer.box, ack: answer.ack }) : null)) : null;

  // The card's seen mark (card-seen.ts): by ids, the thread the card names (as the reply named it, so two
  // cards of one row stay two after a later merge) and this reply row (its message id; its time when it has none).
  const seenCard = useMemo<CardRef>(() => ({ thread: piece.thread, row: seenRowOf(rowId, rowAt, nth) }), [piece.thread, rowId, rowAt, nth]);
  // Read again with the threads while a read failed (chat-card-seen.ts).
  const seenMarks = useCardSeenMarks(t ? marksAt : undefined, threads);
  const mark = useMemo(() => (t ? seenMarkOf(seenMarks, seenCard) : null), [t, seenMarks, seenCard]);
  // Drawn before the seen-mark store began (the upgrade that brought it): a card with no box to read counts as seen "Earlier".
  const since = useCardSeenSince(t ? marksAt : undefined);
  const earlier = !!since && Date.parse(rowAt) < Date.parse(since);
  const [markFailed, setMarkFailed] = useState<WriteFailure | null>(null);
  const onMark = useLeanCallback(async () => {
    const chat = marksAt;
    if (!t || !chat) return;
    setMarkFailed(null);
    log.info('chat-thread-card', 'card marked seen in the chat', { taskId: chat, threadId: t.id, row: seenCard.row });
    try { await markCardSeenHere(chat, seenCard); } catch (err) {
      log.warn('chat-thread-card', 'card seen mark not taken', { taskId: chat, threadId: t.id, row: seenCard.row, error: err instanceof Error ? err.message : String(err) });
      setMarkFailed({ how: 'ack', why: failureWords(err) });
    }
  }, [t, marksAt, seenCard]);
  const onUnmark = useLeanCallback(async () => {
    const chat = marksAt;
    if (!t || !chat) return;
    setMarkFailed(null);
    log.info('chat-thread-card', 'card seen mark undone in the chat', { taskId: chat, threadId: t.id, row: seenCard.row });
    try { await unmarkCardSeenHere(chat, seenCard); } catch (err) {
      log.warn('chat-thread-card', 'card seen mark undo not taken', { taskId: chat, threadId: t.id, row: seenCard.row, error: err instanceof Error ? err.message : String(err) });
      setMarkFailed({ how: 'undo', why: failureWords(err) });
    }
  }, [t, marksAt, seenCard]);

  // A press the server did not take is never shown as taken: refused, or read nothing of (skipped as
  // filed anew since he saw it), the grey comes off and the shared words say why beside the key.
  const onAck = useLeanCallback(async () => {
    if (!t || !ack) return;
    // Only what this card shows: its own box (or the identical one it took over), never a folded card's.
    const pressed: ChatPress = { ack, ...(answer?.also ? { also: answer.also } : {}) }, named = pressNames(pressed), ids = named.map((a) => a.id);
    chatPresses.set(key, { press: pressed });
    log.info('chat-thread-card', 'acknowledged in the chat', { taskId: holder ?? '', threadId: t.id, boxId: ack.id });
    // The card's mark goes with the box read, sent at the press (never after the box's save: a reload
    // right after it lost the mark), so the card stays grey once newer words replace this box. While the
    // card is `ack` its box read alone decides (chat-thread-card-grey.ts), so the mark changes nothing until then.
    const chat = marksAt;
    const markLost = (err: unknown) => log.warn('chat-thread-card', 'seen mark beside the box read not written', { taskId: chat ?? '', threadId: t.id, row: seenCard.row, error: err instanceof Error ? err.message : String(err) });
    if (chat) void markCardSeenHere(chat, seenCard, { reply: true }).catch(markLost);
    const heard: { why?: string; unsure?: boolean } = {};
    const ok = await state.update(t.id, ackAnswersPatch(named), undefined, {
      box: ack.id, ...(t.owner ? { owner: t.owner.task_id } : {}),
      // Refused as changed only when its own box was skipped (review r1 item 4).
      skipped: (s) => { if (s.some((x) => x.id === ack.id)) heard.why = CHANGED_WORDS; },
      // No answer (he reloaded, the line dropped) is no refusal: the box may be read, so its mark stays.
      failed: (err) => { heard.why = failureWords(err); heard.unsure = !(err instanceof ApiError) || err.status === 0; },
      waiting: () => { chatPresses.set(key, { press: pressed, failed: { how: 'ack', why: KEPT_WORDS, box: ack.id, said: true } }); },
      saved: (s) => { const f = filedPress(s, ids); const p = chatPresses.get(key)?.press; if (p) chatPresses.set(key, { press: f ? { ...p, undoAt: f.at } : p }); },
    });
    if (!ok || heard.why) {
      log.warn('chat-thread-card', 'acknowledge in the chat not taken', { taskId: holder ?? '', threadId: t.id, boxId: ack.id, skipped: ok });
      chatPresses.set(key, { failed: failureOfPatch(ackAnswersPatch(named), heard.why ?? NOT_SAVED_WORDS, ack.id) });
      // Refused: the box was not read, and its mark comes off too (queued after its own write:
      // chat-card-seen.ts). Skipped as filed anew since he saw it: he did see these words, and the card
      // now has no box to read, so the mark he pressed stays its record (review r2 M2).
      if (!ok && !heard.unsure && chat) void unmarkCardSeenHere(chat, seenCard).catch(markLost);
      // So it is no longer the mark of a press that read the reply.
      else if (ok && chat) void markCardSeenHere(chat, seenCard).catch(markLost);
    }
  }, [t, ack, answer, key, state, holder, marksAt, seenCard]);
  // His press's Undo: the press made here (its server record's time), else, after a reload, the server's
  // record of a press that read this card's box (OrgThread.ackUndo), each only while in reach (SEEN_UNDO_MS).
  const pressUndo = useMemo(() => pressUndoOf(press, standing, t, marks, mark, now), [press, standing, t, marks, mark, now]);
  const onUndo = useLeanCallback(async () => {
    const p = chatPresses.get(key)?.press;
    const u = pressUndo;
    if (!t || !u) return;
    const box = u.boxes[0]!;
    log.info('chat-thread-card', 'acknowledge undone in the chat', { taskId: holder ?? '', threadId: t.id, boxId: box, boxes: u.boxes });
    if (p) chatPresses.set(key, { press: p });
    const heard: { why?: string; gone?: boolean } = {};
    const ok = await state.update(t.id, { unack: { at: u.at, boxes: [...u.boxes] } }, undefined, { box, ...(t.owner ? { owner: t.owner.task_id } : {}), failed: (err) => { heard.why = failureWords(err); heard.gone = undoGone(err); } });
    if (ok) {
      chatPresses.set(key, undefined);
      // The mark his press wrote beside the box read goes with it.
      if (marksAt && seenMarkOf(seenMarks, seenCard)) void unmarkCardSeenHere(marksAt, seenCard).catch((err: unknown) => log.warn('chat-thread-card', 'seen mark beside the box read not taken off', { taskId: marksAt, threadId: t.id, row: seenCard.row, error: err instanceof Error ? err.message : String(err) }));
      return;
    }
    log.warn('chat-thread-card', 'undo in the chat not taken', { taskId: holder ?? '', threadId: t.id, boxId: box });
    // The press stays read; an Undo too late to take back offers no Undo again (a reloaded card's record neither: `gone`).
    const failure: WriteFailure = { how: 'undo', why: heard.why ?? NOT_SAVED_WORDS, box };
    if (p) chatPresses.set(key, { press: heard.gone ? { ack: p.ack, ...(p.also ? { also: p.also } : {}) } : p, failed: failure });
    else chatPresses.set(key, { failed: failure, ...(heard.gone ? { undoGone: true } : {}) });
  }, [t, key, state, holder, marksAt, seenMarks, seenCard, pressUndo]);

  const elsewhere = elsewhereWord(at);
  // Its decision's box says these words, as they were written again since.
  // What he chose, while that stands there: the head says it too, never still "Needs you".
  const [{ says: boxSays, chose, there: choseThere, on: choseOn }, setBox] = useState<BoxSays>({ says: false });
  // Every finished card of a thread the chat reads here takes a Reply (chat-card-reply.tsx), greyed or not.
  // One of another task has its keys only: words to it go from its own card, which the title opens.
  // From his press on, his words there are on the question he picked on, the press still on its way or not; later, on the one its row asked.
  const target = useMemo(() => (here && t && standing?.foot ? replyTargetOf(t, shared, now, answer?.box ?? null, replies, rowAt, choseOn ?? answeredAskAmong(t, (filed.replies ?? []).map((id) => ({ id })))) : null), [here, t, standing?.foot, shared, now, answer?.box, replies, rowAt, choseOn, filed]);
  // It did not reach the agent: the head and the decision's last row say so in place of "Chose ..." (undelivered-answers.tsx).
  // Read off the thread as it is now: the decision's own card holds the row it had at his press.
  const undelivered = useContext(ChatUndelivered);
  const lostNow = t && chose !== undefined ? lostChoiceOf(t, piece.tag?.ask, newerAt, undelivered) : null;
  const lost = useLostChoice(lostNow, chose !== undefined);
  // Its answer, for what his pick or his reply reads (had-on-screen.ts): the chat draws each unread answer on a card of its own.
  const toRead = standing?.foot === 'ack' ? standing.answer : null;
  useHadOnScreen(cardRef, t && toRead ? { thread: t.id, ids: toRead.replies?.length ? toRead.replies.map((r) => r.id) : [toRead.ack?.id], ...(toRead.also ? { also: toRead.also.map((a) => a.id) } : {}), at: [toRead.ack, ...(toRead.also ?? []), ...(toRead.replies ?? [])].flatMap((x) => (x ? [x.at] : [])).sort().at(-1) } : null);
  const [opened, setOpened] = useRowDisclosure(`chat-card-fold\n${piece.thread}\n${seenCard.row}`, false);
  const unfold = useLeanCallback(() => setOpened(true), [setOpened]);
  const reply = useCardReply({ card: cardRef, t: here, threads: chatThreads, chat: host?.chat, field: host?.replyField, target, rowAt, rowId, turnAt: filed.turnAt, box: answer?.box ?? null, replyRefs: replies ?? (byReply ? NO_REPLIES : undefined), cardKey: key, partThread: piece.thread, above: !!rowCards && rowCards.split(' ').pop() !== piece.thread, chose: chose !== undefined, onUnfold: unfold });
  // Folded under a newer card of its thread drawn below that says the same again (chat-card-fold.ts):
  // never while his Reply row is open on it, nor while his Acknowledge on it can still be undone, nor while his Reply's stay on it runs.
  const replyStays = useReplyStay(reply.goingAt, cardRef);
  // Asked again after a Discard, its decision is drawn anew, first shorter: the card keeps its height through it. A chat
  // laid out while it was short was scrolled up by the browser, and nothing scrolled it back (2026-12-24, QA: 122 px).
  const [askedAnew, setAskedAnew] = useState<{ of: string; tall?: number | undefined }>({ of: takenBack });
  if (askedAnew.of !== takenBack) {
    setAskedAnew({ of: takenBack, tall: cardRef.current?.offsetHeight });
    // What the old decision said he chose is no choice on this one: it held the chat at the card, off the end he read at.
    setBox({ says: false });
  }
  useEffect(() => {
    if (askedAnew.tall === undefined) return;
    const timer = setTimeout(() => setAskedAnew(({ of }) => ({ of })), 500);
    return () => clearTimeout(timer);
  }, [askedAnew]);
  // The thread waits on his decision: its newest card here asks it, with the thread card's own question,
  // choices and field (org/ThreadDecisionOnly.tsx), and nothing else ("for you to
  // decide" never stands over an Acknowledge with no choices). Drawn on after his choice, while that says what he chose.
  const Decision = host?.refCard;
  const boxes = useExperimental('threads_card_boxes'), oneCard = useExperimental('threads_one_card');
  const boxed = boxes && oneCard;
  // Merged into another thread: that thread's own card in this reply asks it, else the last one merged into it.
  const cardsHere = rowCards?.split(' ') ?? [];
  const asksLater = at.id !== piece.thread && (cardsHere.includes(at.id) || cardsHere.slice(cardsHere.lastIndexOf(piece.thread) + 1).some((id) => threadNow(id, chatThreads).thread.id === at.id));
  // His answer and the next card can be on the thread at once: what he answered is still said here then, where he read the question.
  const stands = !past || chosen || (decided && !!t && answeredItsAsk(t, { ...row, of: piece.tag }));
  // One that put no question asks the thread's, unless that waits on a card above; one whose own is over asks nothing more, save that very one put again by its task.
  const askNow = t && (t.heldAsk?.ask ?? asAsked(t).ask);
  const othersAsk = !own && (its ? !sameWords(askNow, piece.tag?.ask) : several && !askSeen && cardsDrawn.older.some((c) => !c.light && sameWords(c.ask, askNow)));
  const asksIt = !!t && boxed && !!Decision && !bare && !going && stands && !asksLater && (!!own || !headElsewhere) && (!!its || !othersAsk || chosen);
  const decides = asksIt && !past && !othersAsk && offersDecision(asking!) && !t.askedIn;
  // The message it came in: whether that asked what the thread asks now is read from what the thread stored of it (same-ask.ts).
  const asked = piece.tag && piece.tag.state !== 'needs' ? null : { ...(rowId ? { row: rowId } : {}) };
  useLayoutEffect(() => { if (decides) askedHere.add(askKey); }, [decides, askKey]);
  useNoteAsking(key, cardRef, asking, decides);
  // His choice holds the chat where it stands, as his Reply from a card does: his words, a new row at its end, moved the card he pressed on.
  const holdAtCard = useContext(ChatCardHoldContext);
  const lookNow = useRef({ words, head: lookThen?.head, status: lookThen?.status ?? null });
  const lookIsKept = !!lookThen;
  useLayoutEffect(() => {
    if (chose === undefined) return;
    if (!lookIsKept) { if (chosenLook.size >= CHOSEN_LOOK_MAX) chosenLook.clear(); chosenLook.set(askKey, lookNow.current); }
    if (chosenHere.has(askKey)) return;
    if (!choseThere) holdAtCard?.(true);
    chosenHere.add(askKey);
    doneNow(askKey);
  }, [chose, choseThere, askKey, holdAtCard, lookIsKept]);
  // Nor under a light row of its thread while it asks, or says what he chose.
  // Nor while his words sent from it wait for an answer: what he asked stays in sight till it is answered (2026-12-23).
  // One that asked or was held whole on this page stays whole there: the end of the hold never folds it under his eyes.
  const held = standing?.foot === 'ack' || reply.open || pressHolds(press, pressUndo) || replyStays || reply.waits || (asksIt && (decides || decided));
  const [stayedWhole, setStayedWhole] = useState(false);
  if (held && !stayedWhole) setStayedWhole(true);
  const folded = cardFolds(foldsUnder({ ackedAt: mark?.by === HUMAN_BY ? mark.at : null, words }, cardsDrawn.newer), held || stayedWhole);
  const asks = cardAsksOf(folded && !lighter, decides, chose !== undefined && !lost);
  const toggle = () => { if (!opened || !lighter || !fieldHolds(cardRef.current)) setOpened((o) => !o); };
  // Its head's line (CardHeadName below, the same call), and its words as drawn under it: never opening with that line again (thread-tldr.ts bodyWithoutHead).
  // Its words count only while drawn: a fold shut draws none, so its head keeps its line (review r1 of 2026-12-19, P2).
  const wordsDrawn = folded && !opened ? null : shown;
  const headDrawn = drawnOnChatCard({ words: wordsDrawn, description: !folded && !light ? description?.text : null, questions: asking && decides ? questionsDrawn(asking, !asking.heldAsk, asking.heldAsk?.ask) : [] });
  const lineNow = useHeadLine(t, { drawn: headDrawn, desc: headDesc });
  const lineThen = names && piece.tag?.latest && !sameWords(piece.tag.latest, shown) ? piece.tag.latest : null;
  // One he chose on keeps the line it had at his press, whatever its thread says since; so does one he looks at as it asks: the thread has
  // the next reply's line a moment before that reply's card stands below.
  const lineAsked = useRef<string | null | undefined>(undefined);
  const gavePick = chose !== undefined || chosen, over = gavePick || askSeen;
  // Nor the thread's while that is still the line of the reply before (lineBeforeReply).
  // Nor his pick on another question, on the one he answered.
  const last = its && !own && t ? lastDecided(t) : undefined, saysOther = !!last && questionNameOf(last) !== its && sameWords(lineNow ?? undefined, choseWord(pickLabelOf(last, t!) ?? ''));
  const lineLive = behind || saysOther || going || (lineThen && t && lineBeforeReply(t, rowAt, lineThen)) ? lineThen : lineNow;
  if (!over) lineAsked.current = lineLive;
  const ownLine = over ? (lineAsked.current === undefined ? lineThen : lineAsked.current) : lineLive;
  // The question its decision box asks right below is not its head's line too.
  const askedBelow = decided && asksIt && sameWords(ownLine, asking?.heldAsk?.ask ?? asking?.ask);
  const headLine = askedBelow ? null : ownLine;
  // What he answered on it, as the thread keeps it (chat-card-decided.tsx), once the box he answered in is gone; its own words still to read stay so.
  // Until the next card's row began: one still written has no time of its own among the cards yet, and the card above it took
  // its question for its own at his press, grew by the options and pushed the card he had pressed on down (2026-12-26: 110 px).
  // Another card of its reply holds his decision (rowPlacesOf): one time for both, so neither is above the other, and this one takes no question it did not ask.
  const askedBeside = headElsewhere && !piece.tag?.ask;
  const answered = useMemo(() => (t && !bare && !going && !askedBeside && chose === undefined ? decidedOn(t, piece.tag?.ask, { from: drawnAt - CHOSE_BEFORE_MS, until, asked: [...cardsDrawn.older, ...cardsDrawn.newer].flatMap((c) => c.ask ?? []) }) : undefined), [t, bare, going, askedBeside, chose, piece.tag?.ask, drawnAt, until, cardsDrawn]);
  const drawnWords = useMemo(() => bodyWithoutHead(shown, headLine), [shown, headLine]);
  // Once he answered, the line that asked him leaves the head, its room kept on the card he pressed on, and so does one that says
  // what he chose, which the head's own word says (thread-tldr.ts reads it off his message too). One written since
  // stays, and so does one its words leave to the head alone: the question is said nowhere else then.
  const lineAsks = gavePick || (!!answered && [piece.tag?.ask && piece.tag.latest, answered.ask, answered.ended.pick && choseWord(answered.ended.pick)].some((s) => sameWords(s, headLine)));
  const lineOver = lineAsks && drawnWords === shown;
  // Once he chose, the decision's last row holds the card's Reply beside what he chose: a foot of its own grew the card at his press (2026-12-23, QA).
  const keyInBox = chose !== undefined && asksIt;
  const cardReply = asks.reply ? reply.key : null;
  // How his words sent from it stand: in the decision's last row once he chose, else in the foot.
  const wordsStand = reply.standing;
  const wordsHere = keyInBox ? null : wordsStand;
  const replyKey = keyInBox ? null : cardReply;
  // Greyed in place (chat-thread-card-grey.ts): his Reply on any kind of card, his press here, or a read
  // the store records (his press here or in the Threads list, or read another way), after a reload too.
  const kind = decides ? null : light ? 'light' : t && !bare ? standing?.foot ?? null : null;
  // His answer on it is to the words over it as well, so they grey with it; an answer drawn here that it leaves unread (another Request's) stays, with its key,
  // but one the card below says too (what its turn said after the question): that card has the key.
  const saidBelow = !!saidKeys && saidKeys.split(' ').every((k) => belowSays.split(' ').includes(k));
  const ownUnread = standing?.foot === 'ack' && !(boxSays || saidBelow || saysItsQuestion(t, standing.answer));
  const grey = cardGreyOf(kind, { replied: reply.replied || (keyInBox && !ownUnread) || standing?.how === 'replied' || (!!answered && standing?.foot !== 'ack'), pressed: !!press, read: standing?.foot === 'read', acknowledged: standing?.how === 'acknowledged', mark: mark ?? null, earlier, boxFiledAt: standing?.foot === 'ack' ? standing.filedAt ?? null : null, noBox: !!standing?.noBox, word: standing?.word });
  const greyed = !!grey;
  // The head's word as it read before his press or his choice: the new one takes its room, so the title beside it wraps as it did.
  // One he chose on, drawn anew: as it stood at his press (chosenLook), unless its thread asks him this again.
  const settled = chose !== undefined || (!!lookThen && !decides);
  const [wordWas, setWordWas] = useState(lookThen?.head);
  if (!greyed && !settled && badge && badge.label !== wordWas) setWordWas(badge.label);
  // Done asked him nothing, so his press leaves it: a longer word in its place (Closed) moved the title 8 px.
  const doneHere = press ? pressNames(press) : answer?.ack ? [answer.ack, ...(answer.also ?? [])] : [];
  const headBadge = badge && greyed && wordWas === STATUS_LOOK.done.word && badge.label !== STATUS_LOOK.read.word ? { ...badge, label: wordWas } : badge && (t ? greyedHead(badge, grey, t, doneHere, now) : badge);
  // The message's own status, in the row of its keys as in the list, where the head does not say that very word:
  // the card is one message, so the same word in both was one status said twice (2026-12-23). His choice and his
  // press say theirs in their own places.
  const says = said && !bare && (said.until || !headBadge || STATUS_LOOK[said.status].word !== headBadge.label) ? said : null;
  // Once they do, it leaves its room: the row's keys wrap as they did (a second row gone moved every card below).
  const saidWas = useRef<typeof said>(lookThen?.status ?? null);
  const plain = !greyed && !settled;
  if (plain) saidWas.current = says;
  lookNow.current = { words, head: wordWas, status: saidWas.current };
  const ownStatus = plain
    ? says && <span className="chat-thread-card-status" data-testid="chat-thread-card-conversation"><ConversationWord {...says} now={now} /></span>
    : saidWas.current && <span className="chat-thread-card-status" aria-hidden="true"><ConversationWord {...saidWas.current} now={now} /></span>;
  // The white card's Acknowledge: its box's (`ack`), else its seen mark's, on its quiet line (chat-thread-card-grey.ts SEEN_BY).
  const markAck = cardAckOf(kind, grey) === 'mark';
  // What he chose on it, as his thread keeps it: said after a reload too.
  const kept = answered && greyed ? answeredWord(answered.ended) : greyed && !reply.replied && piece.tag?.state === 'needs' && t ? chosenOn(piece.tag.options, t.messages, drawnAt, until) : undefined;
  const keptLost = useLostChoice(t && kept !== undefined ? lostChoiceOf(t, piece.tag?.ask, newerAt, undelivered) : null, kept !== undefined);
  const greyWord = kept ?? grey?.word;
  // What the head says of his choice: on this page's own, and after a reload where it did not arrive.
  const [headChose, headLost] = chose !== undefined ? [chose, lost] : keptLost ? [kept, keptLost] : answered && greyed ? [kept, null] : [];
  // His choice says nothing of an answer drawn here that it left unread: the head goes on asking for that one. One on another card says so there.
  const overChoice = ownUnread && headChose !== undefined && !headLost && !past ? headOverChoice(badgeNow, t, now) : null;
  // His Undo takes back his Acknowledge only (of the box, else the card's mark, while in reach); a card his Reply greyed has none (a sent reply stays sent).
  const markUndo = !!grey?.byMark && !!mark && !press && now - Date.parse(mark.at) < SEEN_UNDO_MS;
  const undo = grey?.replied ? null : pressUndo ? onUndo : markUndo ? onUnmark : null;
  // After his choice the decision's own row says it: no second word ("Replied", "Read") at the card's foot (2026-12-23, QA: it flashed there and the card grew and shrank).
  const stay = chose !== undefined ? null : keptLost ? <LostChoice lost={keptLost} /> : grey && !grey.labelled && !kept ? <span className="chat-thread-card-light-seen" data-testid="chat-thread-card-seen-word">{grey.word}</span> : <StayLabel on={greyed} scope={CHAT_CARD_ROWS} place="end" clear={null} {...(greyWord ? { word: greyWord } : {})} {...(undo ? { undo: () => void undo() } : {})} />;
  // Nothing to press and nothing read: the standing's quiet line (PART_FOOTS), unless the grey's label stands in the foot.
  const look = standing?.foot ? PART_FOOTS[standing.foot] : null;
  // A thread the chat does not read here (moved, another task's, held by none): whose it is, as a quiet line too.
  // Whose it is, said on the card's foot line with its way there, keys or none.
  const away = !here && chatThreads ? awayFootOf({ at: rowAt, streaming: rowStreaming }, { closed: piece.closed }, at) : null;
  // A box press that did not go leaves a line's card its line (review r2 M2: never a white card with
  // only Reply): the failure words stand in the line's own failure slot.
  const quiet = look?.kind === 'line' ? (past && standing?.foot === 'kept' ? PAST_LINE : look) : null;
  const line = (decides || keyInBox) && !away ? null : goingLong ? GOING_LINE : away ? AWAY_FOOTS[away] : grey?.seat !== 'foot' ? quiet : null;
  // A folded row always links to the newest card of its thread; a light row when newer words exist.
  const latest = folded || (light && look?.kind === 'line' && look.link === 'latest') ? { threadId: at.id, onOpen: () => open(at) } : null;
  // The white card's Acknowledge, its box's: only on a card that asks. Its one answer is AI words he has not
  // read, never hidden for what it repeats (thread-message-rows.ts, review r2 M1).
  const boxAck = asks.ack && !bare ? ack : null;
  // One of another task has its keys on the line that says whose it is, never on a second row.
  const inLine = !!away && !!line;
  // Its box's Acknowledge, kept under the greyed label of that foot; else the card's own seen mark's.
  const boxKey = boxAck || (grey?.seat === 'foot' && grey.labelled) ? <button type="button" className={MESSAGE_KEYS.ack} data-testid="chat-thread-card-ack" onClick={() => void onAck()}>Acknowledge</button> : null;
  // On the card he answered it stands in the decision's last row, beside its Reply, for as long as the words are his to read: live in the greyed box (thread-ack-stay.css [data-needs-him]).
  const footAck = keyInBox ? null : boxKey, keysRow = !inLine && !!footAck, ackInBox = !keyInBox ? null : !greyed ? boxKey && <span data-needs-him="">{boxKey}</span> : press && <StayLabel on scope={CHAT_CARD_ROWS} place="end" clear={null} {...(pressUndo ? { undo: () => void onUndo() } : {})} />;
  const markKey = markAck && asks.ack ? <button type="button" className={MESSAGE_KEYS.ack} data-testid="chat-thread-card-ack" data-seen-mark="" onClick={() => void onMark()}>Acknowledge</button> : null;
  const rowLook = light || (folded && !lighter);
  const rename = useWordsEdit<HTMLButtonElement>();
  const asksHere = decided && asksIt && t && Decision && host?.chat;
  const wordsOf = (text: string, testId: string, at = scope) => <div className="chat-thread-card-words" data-testid={testId}>{text && <RichMarkdown text={text} cwd={md.cwd} host={md.host} inlineImages={md.inlineImages} scope={at} />}</div>;
  const drawLighter = lighter && !rowLook;
  // The card that reads like a chat: folded to one row once he is through with it, and his words it answers over it, where the chat says them not right there.
  const through = !t || (!standing?.foot && !decides) || inTurn || !chatThreads ? null : drawLighter && (folded || (greyed && !keptLost && !lost));
  // One he chose on is known by its question, which outlives the row it was drawn in.
  const doneKey = chosen ? askKey : key;
  // A question that ended with no act of his: its row says how, never that he acknowledged it, and it is no card he was done with before.
  const endedSo = grey && !grey.labelled && !kept ? standing?.word : undefined, unseen = !!endedSo && endedSo !== NOTHING_WORD && !mark && !press;
  // Folded, its row says what every line of such messages does; how it ended is then said at its foot, once it is open.
  const rowSays = endedSo && noActOfHis(standing?.said ?? {}) ? EARLIER_WORD : endedSo;
  const handled = useHandledFold(cardRef, doneKey, through, reply.open || reply.waits || reply.wrote && !!reply.goingAt, unseen);
  const foldNow = () => { if (fieldHolds(cardRef.current)) return; setOpened(false); handled.fold(); };
  const chatWords = useContext(ChatOwnWordsContext);
  const answers = useMemo(() => {
    const id = lighter && t && chatWords ? askedOf(t, { reply: standing?.of, box: answer?.box, asks: decides }) : undefined;
    const m = id ? t!.messages.find((x) => x.id === id) : undefined;
    return m?.text.trim() ? m : undefined;
  }, [lighter, t, chatWords, standing?.of, answer?.box, decides]);
  // The box it is kept in may stand under his reply to it, once that is answered: words of his under the card are not over it too.
  // What stands over the card once it asked him, or as he acts on it, stays: his pick has the thread keep its question anew, and that one may name other words of his.
  // Only while it is the card that asks: as the chat is first drawn each card takes itself for its thread's newest, so `decided` alone holds of an older one too.
  const overIt = useRef<{ read: boolean; m: typeof answers }>({ read: false, m: undefined });
  if (!overIt.current.read || !((decided && asksIt) || gavePick || press)) overIt.current = { read: !!t, m: answers && !reply.mine.has(answers.id) ? answers : undefined };
  const askedM = overIt.current.m;
  const askedRow = askedM && rowOver(chatWords, cardRowOf(rowId, rowAt), [t!.id, askedM.mergedFrom], askedM.text, askedM.at);
  const askedOnCard = useSyncExternalStore(rowsOnCards.subscribe, () => rowsOnCards.has(askedRow));
  // His field: under the card's row; once he picked an option, in the place of the decision's own field, whose room it has, till words of his stand under it.
  const [inChoices, setInChoices] = useState<Element | null>(null), picked = lighter && keyInBox && !reply.wrote;
  useLayoutEffect(() => {
    const group = picked ? cardRef.current?.querySelector('.light-choices') : null;
    setInChoices(group && !group.querySelector('.thread-stay-field[data-held]:not([data-empty])') ? group : null);
  }, [picked]);
  const fieldWaits = useFieldWaits(lighter && keyInBox, reply.writes || reply.wrote);
  const inRow = cardReply && inChoices && createPortal(<div className="light-own-reply chat-lighter-own">{cardReply}</div>, inChoices);
  // The decision the card asks, with the room of its own last row for the card's Reply. The lighter card says the status there alone.
  const decision = asksHere && <CardChoiceSaid.Provider value={lighter && !lost ? chose : undefined}><CardHeadStatus.Provider value={lighter ? undefined : wordWas ?? headBadge?.label}><CardReplyKey.Provider value={lighter ? (greyed || ackInBox || (keyInBox && wordsStand) ? <>{keyInBox && wordsStand}{ackInBox}{greyed && <DoneKey at={doneHereAt(doneKey)} fold={foldNow} word={endedSo} />}</> : null) : (keyInBox && cardReply) || ackInBox ? <>{wordsStand && <FootStanding>{wordsStand}</FootStanding>}{keyInBox && cardReply}{ackInBox}</> : null}><LostChoiceContext.Provider value={lost}><Decision key={takenBack} viewer={host.chat} node={t.owner?.task_id ?? holder!} id={t.id} below={!!t.owner || below} decisionOnly={{ said: saidThen, ...(its && (own || othersAsk) ? { of: its } : {}), keep: askKey, ...(past || othersAsk ? { past: true } : {}), ...(asked ? { asked } : {}), onSays: setBox }} /></LostChoiceContext.Provider></CardReplyKey.Provider></CardHeadStatus.Provider></CardChoiceSaid.Provider>;
  const failure = failed ?? markFailed ? <CardWriteFailure failure={failed ?? markFailed} box={(failed ?? markFailed)?.box} /> : null;
  // data-sends-into (reader-place.ts SENDS_INTO_ATTR): Enter in its Reply field holds the card's top, his words drawn under it.
  // One head row on every card, kept through the end line's arrival: a light card's row is this head with its words and keys after the title.
  return (
    <section ref={cardRef} className={`chat-thread-card${lighter ? ` ${LIGHT_CARD}` : ''}`} style={askedAnew.tall === undefined ? undefined : { minHeight: askedAnew.tall }} data-testid="chat-thread-card" data-thread-id={piece.thread} data-now-id={at.id} data-closed={piece.closed ? 'true' : 'false'} data-foot={away ?? standing?.foot ?? ''}
      data-sends-into="" {...(light && !folded ? { 'data-light': 'true' } : {})} {...(folded && !lighter ? { 'data-folded': opened ? 'open' : 'shut' } : {})} {...(drawLighter && handled.folded ? { 'data-handled': opened ? 'open' : 'shut' } : {})} {...(greyed || folded ? STAY_GREYED : {})}>
      {drawLighter && handled.folded && <HandledRow open={opened} onToggle={toggle} word={rowSays} />}
      {reply.away}
      {/* A row that says more than the words this card answers stays. */}
      {drawLighter && handled.folded && !opened && askedRow && !askedOnCard && saysOnly(chatWords, askedRow, askedM.text) && <RowsAway rows={[{ row: askedRow }]} card={cardRef} onOpen={unfold} />}
      {drawLighter ? (!handled.folded || opened) && (
        // Its thread's line is on its own page here, so its words are whole: none of them left to a head.
        <LighterChatCard t={t} state={here && host ? state : null} title={title} onOpen={host && !at.gone ? () => open(at) : null} merged={merged} writing={rowStreaming || !piece.closed}
          asked={askedRow && !askedOnCard ? undefined : askedM?.id}
          of={{ words: saidThen, at: rowAt, replies, reply: standing?.of, box: answer?.box, asks: decides }}
          body={<>
            {wordsOf(boxSays ? '' : shown, 'chat-thread-card-words')}
            {/* Not beside the box he answered in: as the turn was filed the card had both for one drawing, twice as tall, and what he read jumped. */}
            {answered && t && !decision && <DecidedOnCard t={t} decided={answered} said={[shown]} />}
          </>}
          sent={reply.sent} field={(decides && !keyInBox) || inRow ? null : cardReply} fieldWaits={fieldWaits}
          decision={decision ? <>{decision}{inRow}{saidSince && wordsOf(saidSince, 'chat-thread-card-words-since', `${scope}:since`)}{failure}</> : null}
          foot={{
            ...(keptLost ? { needs: false, says: <LostChoice lost={keptLost} /> as ReactNode } : lighterSaysOf({ greyed: greyed || folded, said, line: line?.kind === 'line' ? line.words ?? badge?.label : null, asks: !!boxAck || !!markKey, now })),
            ...(handled.folded && rowSays !== endedSo ? { says: endedSo } : {}),
            ...(decides && !greyed && chose === undefined ? { needs: true } : {}),
            done: (greyed || folded) && !keptLost && !handled.folded ? { at: doneHereAt(doneKey), fold: foldNow, word: endedSo } : null,
            standing: wordsHere, failure, alone: line === GOING_LINE, mark: !boxAck,
            ask: greyed ? undefined : boxAck ? () => void onAck() : markKey ? () => void onMark() : undefined,
            undo: undo ? () => void undo() : undefined,
            waiting: greyed && !undo && !grey?.replied && (press ? !press.undoAt && !failed : !!grey?.byMark && !!mark && !mark.at),
          }} />
      ) : <>
      {/* A folded card's row opens and closes its old words at a click anywhere on it; its title and Latest reply only go somewhere. */}
      <div className={`chat-thread-card-head${folded ? ' chat-thread-card-fold-row' : ''}`} data-testid={folded ? 'chat-thread-card-fold-row' : light ? 'chat-thread-card-light-row' : 'chat-thread-card-head'} onClick={folded ? toggle : undefined}>
        {asks.head && (overChoice ? <ThreadState badge={overChoice} threadId={at.id} was={wordWas ?? overChoice.label} /> : headChose !== undefined ? <span className="org-thread-state" data-testid="chat-thread-card-chose" data-lost={headLost && ''} title={headLost ? `${lostWord(headLost)}: ${headChose}` : headChose}>{!elsewhere && <i style={{ background: 'currentColor' }} />}{wordInRoom(headLost ? lostWord(headLost) : stateWordOf(headChose), { was: wordWas })}</span> : headBadge ? <ThreadState badge={headBadge} threadId={at.id} was={(greyed ? wordWas : undefined) ?? headBadge.label} /> : elsewhere && <span className="org-thread-state" data-testid="chat-thread-card-elsewhere">{elsewhere}</span>)}
        <span className="chat-thread-card-title">
          {rename.editing && t ? <WordsField t={t} state={state} what="title" onDone={rename.done}>{title}</WordsField> : <button type="button" className={`btn btn-link btn-link-inline${rowLook ? ' btn-link-quiet' : ''}`} data-testid="chat-thread-card-title" data-stay-live="" disabled={!host || !!at.gone}
            title={at.gone ? THREAD_GONE_HINT : 'Open this thread'} onClick={(e) => { e.stopPropagation(); open(at); }}>{title}</button>}
        </span>
        {/* Its title opens the thread, so a full card renames it by the pencil in its corner (thread-words-edit.tsx). */}
        {here && host && !rowLook && <WordsPencil what="title" edit={rename} />}
        {folded
          ? <LightRowTail words={UPDATED_WORDS} latest={latest} replyKey={null} fold={{ open: opened, onToggle: toggle }} />
          : light && <LightRowTail words={drawnWords} latest={latest} replyKey={replyKey} stay={grey?.seat === 'row' && grey.labelled ? stay : null} seenWord={grey?.seat === 'row' && !grey.labelled && !(t && offersDecision(t)) ? grey.word : undefined} />}
      </div>
      {/* Its thread's TLDR under the head, on every card whose thread is read, here or in the task that holds it (threads_conversation_status, amendment 1). */}
      {t && !askedBelow && <CardIdWordsOf id={t.id}>{lineOver ? <LineRoom of={over ? headLine : null} /> : <CardHeadName t={t} drawn={headDrawn} desc={headDesc} line={headLine} />}</CardIdWordsOf>}
      {/* Its thread's Description under the TLDR, folded (thread-description-row.tsx), on a full card only. */}
      {here && !folded && !light && <ChatCardDescription t={here} state={state} node={holder} row={seenCard.row} description={description} />}
      {folded ? opened && <>
        {/* Its old words, read only, greyed with the card; his words sent from it under them. */}
        <div className="chat-thread-card-words" data-testid="chat-thread-card-fold-words">
          {drawnWords && <RichMarkdown text={drawnWords} cwd={md.cwd} host={md.host} inlineImages={md.inlineImages} scope={scope} />}
        </div>
        {answered && t && <DecidedOnCard t={t} decided={answered} said={[drawnWords, lineOver ? null : headLine]} />}
        {reply.sent}
      </> : light ? reply.sent : <>
        {merged && <p className="org-thread-follows" data-testid="chat-thread-card-merged">Merged into this thread</p>}
        {here && threads && <ThreadParentLine t={here} all={threads} state={state} node={holder} liveLink />}
        <div className="chat-thread-card-words" data-testid="chat-thread-card-words">
          {drawnWords && !boxSays && <RichMarkdown text={drawnWords} cwd={md.cwd} host={md.host} inlineImages={md.inlineImages} scope={scope} />}
        </div>
        {here && host && <TaskChips t={here} state={state} node={holder} words={saidSince ? `${drawnWords}\n\n${saidSince}` : drawnWords} />}
        {answered && t && <DecidedOnCard t={t} decided={answered} said={[drawnWords, lineOver ? null : headLine]} />}
        {reply.sent}
        {decision}
        {saidSince && <div className="chat-thread-card-words" data-testid="chat-thread-card-words-since"><RichMarkdown text={saidSince} cwd={md.cwd} host={md.host} inlineImages={md.inlineImages} scope={`${scope}:since`} /></div>}
        {/* The Reply key has a seat on every card that takes one, one place in one row: this foot, else the quiet line, else this foot for it alone. */}
        {(line || keysRow || failed || markFailed || replyKey || ownStatus || wordsHere) && <CardFoot line={keysRow ? null : line} threadId={at.id} onOpen={() => open(at)} state={badge?.label ?? null} status={ownStatus} standing={wordsHere}
          lead={!line && <>
            {/* Over the room of a status that left; beside one he still reads (a follow-up another task filed greys nothing). */}
            {(plain || !wordsHere) && (ownStatus && !plain && footAck && grey?.seat === 'foot' ? <FootRoom status={ownStatus} reply={!!replyKey} /> : ownStatus)}
            {wordsHere && <FootStanding over={plain ? null : ownStatus}>{wordsHere}</FootStanding>}
          </>}
          stay={(keysRow || !line ? grey?.seat === 'foot' : grey?.seat === 'line' || (inLine && grey?.seat === 'foot')) ? stay : null}
          seat={!keysRow && !!line && !!kind && chose === undefined && (SEEN_BY[kind] === 'mark' || (inLine && (kind === 'ack' || kind === 'read')))}
          // A write of his here that did not go, and why, beside the key he pressed (thread-write-failure.tsx).
          failure={failed ?? markFailed ? <CardWriteFailure failure={failed ?? markFailed} box={(failed ?? markFailed)?.box} /> : null}
          ack={keysRow || !line ? footAck : markKey ?? (inLine ? footAck : null)}>{replyKey}</CardFoot>}
        </>}
      </>}
    </section>
  );
}
