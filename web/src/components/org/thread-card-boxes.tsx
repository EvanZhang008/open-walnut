/**
 * A thread card's body as a stack of boxes (experiment threads_card_boxes): each part of a thread is
 * its own boxed card inside that thread, and each follow-up holds only a question and its answer, so
 * the parts stay easy to tell apart. The one body every surface draws
 * with the switch on: the node's own cards (OrgThreads.tsx ThreadCard: the Threads pane, Threads
 * only, a lead's Threads, a task row's card, the card above a chat) and a thread of a task below
 * (PoppedThreadCard.tsx). Which boxes is thread-card-boxes-model.ts.
 *
 * On a light grey ground, oldest first, one box per follow-up of the user: the message as the chat's own
 * grey bubble on the right (a click shows that message in the chat, thread-chat-jump.ts), the answer
 * whole under it in the reply box (rich text as the chat draws it), its time, and at the bottom right
 * its own Acknowledge (a real answer he has not acknowledged) and its "..." menu (Show in chat, Split
 * out). No number, no "You asked", no "Follow up" tag, no "Still waiting" row, nothing folded and
 * nothing scrolling inside. Under the boxes one "Earlier · N" row opens the boxes he acknowledged,
 * white, with their menu and no Acknowledge; opening it marks nothing read. A summary a newer one
 * replaced is never inside a box: a box draws his messages, one answer,
 * its keys and its time line only (tests/web/thread-card-box-parts-guard.test.ts). The earlier note
 * a write carried is never a box of its own, read or not: it is one entry behind Earlier,
 * with the one unread dot while its summary is unread on an open card (the summary's
 * box reads both), its time line "before <time>"; the folded Earlier row then carries that dot after
 * its count, and the compact card's one line that opens the card whole carries it too (
 * a thread that holds one thing shows one box; a signal is one plain dot, one per thing).
 *
 * Each box carries what the close motion reads (leave-motion-parts.ts ENTRY_ROWS: `data-entry` and
 * `data-ack-id`, the id its Acknowledge sends), so a box he acknowledges leaves as a card does.
 * Holding words for him are read by an act of his alone (his next message on the card, an Acknowledge), never by being on
 * screen. With threads_holding_ack in force they carry their own Acknowledge, and the time line says the work goes on (boxFootOf).
 * The words being written (threads_card_stream) are in the box the stored answer takes: the card hands
 * these boxes the thread with that answer filed as the store files it (card-live-thread.ts), so its box
 * is built and drawn as the stored one, in its place; only its words, its time line's word and the room
 * of its Acknowledge are the live ones (card-live-words.tsx), and only its words read the stream, so a
 * delta redraws them alone. Once the stored card takes their place (storedTookOver) the same box draws
 * the stored answer in the same commit.
 *
 * With threads_conversation_status on (a formal thread: title, TLDR, Description, then its
 * conversations; 2026-12-18) the conversations read as a chat, ONE time line oldest at the top: a box
 * he read sits among the others by when it was asked (white, no Acknowledge), and only the read ones
 * older than every box shown hide behind the chat's "Load earlier" at the top (timeLineOf; review r1,
 * P1). His press shows them above, the boxes shown keep their place on screen, and the same control
 * stays, turned, as "Hide earlier": its press folds them again, the boxes shown kept in place the same
 * way, his focus on it both ways (2026-12-21: every fold on a card closes as it opens). The
 * Description row above the ground is the one the card decided
 * (thread-description.ts cardDescriptionOf, handed in), its box never behind Earlier too. The card above
 * a chat keeps today's look.
 *
 * With threads_compact on, the open boxes a stored compact still names are drawn as ONE box, in the
 * place of the newest of them (ThreadCompactBox.tsx; which boxes: thread-compact-model.ts). The boxes
 * themselves are unchanged: the card's own "Acknowledge n replies" and the stay read them as before.
 */
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import { cardView, hisOpener, type CardView } from '@open-walnut/thread-view';
import { choicesAsked } from '../../../../src/core/org/thread-ask-choices';
import { REPLY_SNOOZE, type OrgThread, type OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { fullTime } from '@/utils/time';
import { markUnread, ThreadCardId, type CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import { bubblesOf, CardEarlierOpen, clock } from './thread-card-text';
import { Bubble } from './thread-bubble';
import { sourceOf } from './thread-reply-entries';
import { useOpenerFrom, useOtherWriter } from './thread-opener-from';
import { DECISION_HEAD, openerHeadOf } from './thread-box-head';
import { fromThreads } from './thread-merged-show';
import { HandedTo } from './thread-handed-to';
import { threadAnswerSource, threadOpenerSource, threadSummarySource } from './thread-text-source';
import { CardBoxMenu, menuPlaceOf, type BoxSnooze } from './thread-card-box-menu';
import { useBoxReply, type BoxReplyTo } from './thread-box-reply';
import { BoxLine } from './thread-box-line';
import { showInChat } from './thread-chat-jump';
import { useThreadToast } from '@/components/sessions/ThreadPanelToast';
import { useBringChat } from './thread-chat-beside';
import { installHoverTip } from '@/components/common/hover-tip';
import { LiveRoom, LiveWhen, REPLY_ROOM, RowWords } from './card-live-words';
import { liveBoxes } from './card-live-thread';
import { AckStayDrawnContext, useChoiceHeld, useStayClear } from './useAckStay';
import { useAckStaysList, useAckStaysOf } from './ack-stay-store';
import { AtPressRoot, BoxAloneContext, DecisionStayLabel, StayLabel, useBoxStay } from './stay-label'; import { RingSeat } from './stay-ring';
import { ENTRY_ROWS } from './leave-motion-names';
import { DECISION_BOX, ackedStay, asideOf, placeOnly, pressTook, type Stay } from './ack-stay';
import { boxElements, elementOf, withStayPictures } from './thread-box-pictures';
import { heldAboveOf, holdAbove } from './thread-box-held-above';
import { boxReplyDraftKey, moveReply, replyStands } from './thread-box-draft';
import { unsentIn } from './unsent-in';
import { asAsked, askingsOf, boxesAsking, overOf } from './kept-question';
import { CardFieldSlotContext } from './card-field-slot';
import { sentFromIn } from '@/utils/composer-caret-keep';
import { boxFootOf, boxesInTimeOrder, compactCountsOf, compactLineOf, decisionUnder, doneLineOf, readsWithOf, earlierName, earlierNew, earlierNewTitle, loadEarlierName, readByCard, timeLineOf, type CardBox, type CardBoxes } from './thread-card-boxes-model';
import { DecisionBox, type DecisionParts } from './thread-decision-box';
import { EarlierVersions } from './EarlierVersions';
import { earlierAsksOf, questionNameOf } from '../../../../src/core/org/ask-earlier';
import { ChangePickContext } from './decided-parts';
import { pickPlaceOn } from './pick-change';
import { hadTo, type AsBegun } from './words-begun';
import { askedUnder } from '../../../../src/core/org/kept-served';
import { UnpickContext } from './pick-undo';
import { eachOf } from './request-each';
import { useBoxesInSight } from './thread-card-boxes-sight';
import { useKeysBelow, useKeysFoot } from './keys-below';
import { CardAside, CardChoiceSaid, CardHeadStatus, MESSAGE_KEYS } from './message-keys';
import { drawnRun, useDrawingOf, endsDrawing, firstDrawn, endPictures, foldsOf, HANDLED, heldAgain, pictureOver, useDrawnOpen, type FirstDrawn } from './drawn-open';
import { CardWriteFailure } from './thread-write-failure';
import { ackAnswersPatch } from './thread-card-ack';
import { ThreadCompactBox } from './ThreadCompactBox';
import { openWithFold } from './thread-compact-model';
import { MoreResponses, MoreWords } from './request-updates';
import { MessagesOver, RequestAsked, type Heads } from './RequestCard';
import { KeptRequestRow } from './request-row-kept';
import { standingIn } from './decision-answer';
import { besideOwn, ownWords } from './request-more-answers';
import { atWorkOn, boxComes } from './waits-on';
import { boxHoldsUnread, didIn, lineWordIn, putOff } from './request-pieces';
import { asksNamed, boxStands, boxWants, linedWhole, sentStands, standsHere, useLinedEnd } from './request-stands';
import { acksOf, requestBoxes } from './request-one-answer';
import { withOlderOf } from './request-older-words';
import { isWord } from './request-reactions';
import { ALL_SEAT, doneOpen, useStandsDone, RunLine, lostIn, requestLine, requestsName, requestsSay, useCameBack, useFoldAway, useHeld, useLines, usePinnedName, HeldProvider, LinesProvider } from './request-folds';
import { askedFirst, headOfBox, inAskedOrder, looseHead, cardHeads, onlyDrawnIn, runOfBox, runsOf, sameRequests } from './request-runs';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useThreadCompact } from './useThreadCompact';
import { ChoiceStatus, ConversationWord, ConversationWordKept, useCardNames, useConversations, useStayHeld } from './ConversationStatus';
import { STATUS_LOOK, boxSnoozeOf, boxSnoozeSoon, cardBoxStatus, doneBox, greyBox, needsHimBy, onMessage, quietBox, restsBox } from './conversation-status';
import { besideDecided } from './beside-decided';
import { askedAgain, asksOf, isPast, besidePictures, placeDecided, replyKeyOf, type Decided, type LastDrawn, type Placed } from './thread-decided';
import { STAY_GREYED } from '@/utils/stay-live';
import { ACK_WORD, REPLIED_WORD } from './stay-words';
import { keepsTitle } from './thread-message-rows';
import { ownDescriptionOf, type ThreadDescription } from './thread-description';
import { ThreadDescriptionRow } from './thread-description-row';
import { rowMissingText } from '@/utils/chat-row-jump';
import { keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import '@/styles/thread-card-boxes.css';
import '@/styles/thread-keys-below.css';
import { BoxLast } from './box-last';
import { useLightCard } from './light-card';
import { useAskedAgain } from './useNewsLater';
import { ReadTogether } from './thread-light-answer';
import { LongAnswersOf, useLongAnswers } from './long-answer';
import { useHadOnScreen } from './had-on-screen';
import { asksAs } from './EachResponse';
import { HandledKey, LightFoot, pressesOn, type LightFootParts } from './thread-light-foot';
import { LightTime, SentTime } from './thread-light-words';
import { namesOut } from './thread-light-presses';
import { asksAlone, asRequest, homeOf, withSaid } from './light-request';
import { sameAsked } from './same-ask';
import { useSends, type SentInPlace } from './sent-in-place';
import { useTableEdges } from './table-edges';

type Box = CardBox<OrgThreadMessage>;
/** A box as the card draws it: `earlier`, one he read. */
type Line = { b: Box; earlier: boolean };

/** From a card (`from`) to his message in the chat of the session that answered it, else the card's own; said where he clicked when it cannot. */
function useToHis(chatSid: string | null | undefined, from: RefObject<Element | null>) {
  const toast = useThreadToast(), bringChat = useBringChat();
  return {
    beside: !!bringChat,
    toHis: (m: OrgThreadMessage, b?: Box) => showInChat(b?.exchange?.answer?.sid ?? chatSid, m, from.current, bringChat,
      (why) => toast.show({ text: rowMissingText(why), toastReason: 'failure', ms: 4000 })),
  };
}

function sourceOfBox(b: Box, t: OrgThread) {
  // The node's earlier update: the card's summary, written by its node.
  if (b.history) return threadSummarySource(t);
  if (b.entry) return sourceOf(b.entry, t);
  if (b.kind === 'opener' && t.opener) return threadOpenerSource(t.opener);
  if (b.exchange?.answer) return threadAnswerSource(b.exchange.answer);
  return threadSummarySource(t);
}

interface BoxProps {
  b: Box; t: OrgThread; now: number; state: OrgThreadsState; leave: CardLeave; tasks: readonly Task[];
  /** The task the card is of (the one below a popped card, else the one that keeps it): a box never names it again. */
  cardTask: string | undefined;
  /** A box he read (behind Earlier, or on a formal thread in its place on the time line): white, no Acknowledge. */
  earlier: boolean; chatSid: string | null;
  /** Its own status (ConversationWord), in its head row; none: no word. */
  status: ReactNode;
  /** threads_keys_below: he has done his part on it (conversation-status.ts greyBox), so it is grey. */
  grey: boolean;
  /** What takes his Reply from a box (thread-box-reply.tsx); none: no Reply key. */
  reply: BoxReplyTo | null;
  /** What its menu puts aside or brings back; none: no such row. */
  snooze: BoxSnooze | null;
}

/** `to`, what he sends from it under a decision on the lighter card standing with its time in front, and that nobody replied. At module level, so it holds no render (useLeanCallback.ts). */
const saysWhen = (to: BoxReplyTo, t: OrgThread, now: number): BoxReplyTo => ({ ...to, lead: (s) => <SentTime s={s} t={t} now={now} /> });

/** What he did on the decision, said on its box: by the stay while his answer holds it, by the picture of it (`past`, thread-decided.ts) after. */
function DecisionLabel({ threadId, past, place }: { threadId: string; past: Decided | undefined; place: 'start' | 'end' }) {
  const clear = useStayClear(!!past);
  if (!past) return <DecisionStayLabel threadId={threadId} place={place} />;
  return <StayLabel on scope={ENTRY_ROWS} place={place} word={past.word} clear={clear} final />;
}

/**
 * The decision's box (thread-decision-box.tsx): the card's parts, its description the box's own words
 * when the card gives none, his messages first when the decision answers one of them. Its quiet head
 * (DECISION_HEAD) only when nothing else in it says what it decides.
 */
function DecisionRow({ b, over: his, words: drawWords, t: live, at, parts: partsNow, onShow, status, grey, reply, snooze, now, heads, tasks, leave }: Pick<BoxProps, 'b' | 't' | 'status' | 'grey' | 'reply' | 'snooze' | 'now' | 'tasks' | 'leave'> & { words: (b: Box) => ReactNode; parts: DecisionParts; onShow: ((m: OrgThreadMessage) => void) | null;
  /** The thread's Requests (threads_request_response): the one it decides is named over his words. */
  heads: Heads | null;
  /** The words of his it answers. On the lighter card a press on them opens them, so its menu has the way to the chat. */
  over?: OrgThreadMessage | undefined;
  /** Where it stands on the card: one he answered is drawn from the thread he answered (thread-decided.ts), greyed by itself once the thread is past it. */
  at?: Placed;
}) {
  const t = at?.decided?.row ?? live, parts = at?.decided?.parts ?? partsNow, light = useLightCard();
  const decided = isPast(at) ? at?.decided : undefined;
  // The card's words for the decision (its held ask's description: the node's summary), else the box's own.
  const own = !parts.description?.trim();
  const words = own ? b.text : heads ? withOlderOf(parts.description!, b.text) : parts.description;
  const source = own ? sourceOfBox(b, t) : threadSummarySource(t);
  // Its own words the answer being written (card-live-thread.ts): the stream's, through the one words component.
  const said = words || (own && b.live) ? <RowWords t={t} text={words ?? ''} source={source} live={own && !!b.live} /> : null;
  // What it said before it was put again, one press behind its words, with them wherever they are drawn.
  const versions = useMemo(() => earlierAsksOf(asAsked(t)), [t]), askings = useMemo(() => askingsOf(live, t), [live, t]), stood = useRef({ versions, askings });
  // None while it waits on him: his own answer is the last of its options.
  const answered = !!useChoiceHeld(t.id) || !!at?.decided;
  // From his press on it stands as he answered it: a line of earlier ones that came with words he has not seen yet pushed his pick down. Those words come under it once the card has them (news-later.ts).
  if (!answered) stood.current = { versions, askings };
  const had = stood.current, since = light && answered && own ? askings.filter((r) => !had.askings.some((x) => questionNameOf(x) === questionNameOf(r))).at(-1) : undefined;
  const description = had.versions.length || since ? <>{said}{had.versions.length > 0 && <EarlierVersions versions={had.versions} now={now} />}{since && <RowWords t={live} text={since.text} source={threadAnswerSource({ text: since.text, at: since.at, ...(since.sid ? { sid: since.sid } : {}), ...(since.host ? { host: since.host } : {}) })} />}</> : said;
  // On an old card (closed or acknowledged) a message of his that is only the title draws no bubble while the box says more (bubblesOf).
  const leads = bubblesOf(standingIn(b), t, !!parts.question || !!description);
  // The picture is of the decision: what was said on the way to it, the user's sentence included, takes the current status, or one acknowledged since would still say "Needs you".
  const nowT = t === live ? t : { ...t, status5: (live as { status5?: unknown }).status5 } as OrgThread;
  // His short words on what it answered stand after it, not with his question.
  const after = heads && b.more ? leads.filter(isWord) : [];
  const lead = !leads.length ? null : heads ? <RequestAsked bubbles={after.length ? leads.filter((m) => !after.includes(m)) : leads} heads={heads} t={nowT} now={now} onShow={onShow} /> : leads.map((m) => <Bubble key={m.id} m={m} t={t} onShow={onShow} />);
  // What it answered him before it asked (request-more-answers.ts).
  const more = b.more ? besideOwn(b) : null;
  const answers = !more ? null : heads ? <MessagesOver b={b} t={nowT} now={now} tasks={tasks} words={drawWords} leave={leave} heads={heads} onShow={onShow} his={after} bubble={(m) => <RequestAsked bubbles={[m]} heads={heads} t={nowT} now={now} onShow={onShow} />} /> : <MoreResponses list={[...more.before, ...more.after]} t={t} now={now} words={drawWords} />;
  // In a Request they are its own row over the decision, with the user's words: a choice greys the decision and none of them, since an unread answer greyed with it would lose its Acknowledge.
  const over = heads && answers ? <li className="org-thread-box is-request is-answer" data-testid="org-thread-said-before" {...(grey && !boxHoldsUnread(t, b, () => false) ? { 'data-grey': '' } : {})}><div className="org-request-asked">{lead}{answers}</div></li> : null;
  const says = !!parts.question || !!description || !!lead;
  // His choice on it, held greyed for the stay: the box alone (an answer still unread on the card), or the whole card.
  const { attrs } = useBoxStay(t.id, DECISION_BOX);
  // A card another's write took holds no choice of his in its field: its label stands over the choices (stay-label.tsx GoneLabel).
  const { stayInField, ...open } = parts;
  const gone = useAckStaysOf((all) => !!all.stays.get(t.id)?.gone), put = stayInField && (gone || decided) ? open : parts;
  // Words under one the thread is past are a reply here, never the answer to a question asked since.
  const under = useMemo(() => decisionUnder(live, t), [live, t]);
  const stands = overOf(t), later = useAskedAgain(t.id, b.at), again = stands ?? later, askedAgain = answered ? null : again;
  // Its words are the question's, whatever the thread asks next. Those of an earlier version, kept by the box, are drawn in it as it waits and are its own from his press on.
  const asks = useRef(''), asked = useRef<string | undefined>(undefined);
  if (!answered || !asks.current) { asks.current = replyKeyOf(live); asked.current = askedUnder(live)?.r.id; }
  const replyKey = at?.decided ? replyKeyOf(at.decided.row) : asks.current;
  // Answered, its Reply is on that question, by name: the one it asked him while it waited, for the thread may ask another by now.
  const onAsk = !answered ? undefined : at?.decided ? askedUnder(at.decided.row)?.r.id : asked.current;
  const box: Box & Pick<AsBegun, 'onAsk'> = { ...b, key: replyKey, ...(onAsk ? { onAsk } : {}), ...(under ? { under } : {}), ...(decided ? { kind: 'answer' as const } : {}) };
  const replies = useMemo(() => (reply && light ? saysWhen(reply, live, now) : reply), [reply, light, live, now]);
  const taken = useBoxReply(live, box, replies, answered ? [box] : [box, { ...box, key: DECISION_BOX }]);
  const draft = boxReplyDraftKey(t.id, replyKey);
  useLayoutEffect(() => replyStands(draft), [draft]);
  useEffect(() => { if (answered && b.key === DECISION_BOX) moveReply(boxReplyDraftKey(t.id, DECISION_BOX), draft); }, [answered, b.key, t.id, draft]);
  // He answered in its own field, which greys with it: what he types on with is a reply here, in a field that stands ready before his next key.
  const root = useRef<HTMLLIElement>(null), { standReady } = taken, cardAside = useContext(CardAside), aside = !!cardAside || !!snooze?.waits;
  // What it asks him, a question it keeps open too, whose time the thread itself has no more.
  const asking = asAsked(t);
  // With it he has the node's words it says and those that only said it again, which no other box draws.
  useHadOnScreen(root, answered || askedAgain || !asking.needsAt ? null : { ...asksAs(asking), also: [...(b.text?.trim() ? [{ id: b.ackId, at: b.at }] : []), ...(b.saysToo ?? [])] });
  useLayoutEffect(() => { const from = answered && sentFromIn(root.current); if (from) standReady?.(from); }, [answered, standReady]);
  const below = useKeysBelow(), place = below ? 'end' : 'start';
  // His answer leaves nothing to put aside: the menu's key stays in its place, off, so his Reply beside it stands.
  const hadMenu = useStayHeld(t.id, menuPlaceOf(snooze)), toChat = light && his && onShow ? () => onShow(his) : null;
  const stay = { attrs: decided ? { ...STAY_GREYED, ...doneOpen(true) } : { ...greyAttr(grey), ...attrs }, label: <DecisionLabel threadId={t.id} past={decided} place={place} /> };
  // Another option is his pick while the agent has written nothing since, on the greyed card too.
  const pickTo = useContext(ChangePickContext), picked = at?.decided?.pick, to = picked && pickTo ? pickPlaceOn(live, t) : null;
  // `when`: the time the decision was put to him (`at`), or its task's report said more under it since (`saidAt`), never his message's it answers (`asked`: 2026-12-24).
  // One tree, answered or not: his words in its Reply and his focus in them outlive the moment the thread moves on.
  return <>{over}<DecisionBox aside={aside} threadId={t.id} root={root} saidAt={b.saidAt ?? b.at ?? undefined} askedAgain={askedAgain} writesOn={!!stands} reply={{ ...taken, key: answered ? taken.key : taken.key && REPLY_ROOM, field: answered || taken.keeps ? taken.field : null }} menu={snooze || hadMenu || toChat ? <CardBoxMenu label="More for this decision" onShow={toChat} snooze={snooze} off={snooze || toChat ? null : hadMenu} {...(toChat ? { live: true } : {})} /> : null} parts={answered || gone ? { ...put, whileWaits: undefined } : put} description={description} lead={over ? null : answers ? <>{lead}{answers}</> : lead} label={says || heads ? null : DECISION_HEAD} when={light && !answered && snooze?.waits ? status : !(b.saidAt ?? b.at) ? undefined : light ? <LightTime at={b.saidAt ?? b.at} now={now} /> : clock(b.saidAt ?? b.at, now)} status={status} stay={stay} decided={at?.decided && { past: !!decided, typed: at.decided.typed, ...(at.decided.pick ? { pick: at.decided.pick } : {}), ...(to ? { change: (label) => leave.words('choice', label, () => pickTo!(to, label, picked), 0, hadTo(t)), ...(to.goesOut ? { goesOut: to.goesOut } : {}) } : {}) }} /></>;
}


/**
 * The unread dot of what a folded Earlier holds that he has not read: the ONE piece every row that
 * draws it uses (Load earlier, Earlier, the compact card's line). No word beside it (a signal is one
 * plain dot); what it means is its hover title (earlierNewTitle), as the folded card's dot says it
 * (thread-fold.tsx). The row's own name says the number to a screen reader, so the dot is hidden from it.
 */
const greyAttr = (grey: boolean): Record<`data-${string}`, string> => (grey ? { 'data-grey': '' } : {});

function EarlierNew({ n }: { n: number }) {
  return <i className="task-unread-dot org-thread-earlier-unread" aria-hidden="true" title={earlierNewTitle(n)} data-testid="org-thread-earlier-unread" />;
}
function CardBoxRow({ b, t, now, state, leave, tasks, earlier, chatSid, status, grey, cardTask, reply: to, snooze, readsWith, choseOf, fold }: BoxProps & { /** The choices of a decision he made that a box draws under its words. */ choseOf: (b: Box) => Box['chose']; /** Its way back to one line (thread-box-line.tsx). */ fold?: ReactNode; /** threads_keys_below: the earlier update the newest one carries is read with it, by the same Acknowledge. */ readsWith?: Box['ack'] }) {
  const ref = useRef<HTMLLIElement>(null);
  const reply = useBoxReply(t, b, to);
  // Where a first post came from, when that is not the card's own task (thread-box-head.ts); another task's message has its writer's name at its time.
  const from = useOpenerFrom(t.opener), wrote = useOtherWriter(t.reply_by, cardTask), label = b.kind === 'opener' ? openerHeadOf(t.opener, from, cardTask) : null, writer = b.kind === 'update' && !b.history ? wrote : null;
  const ack = (!earlier ? b.ack : null) ?? readsWith ?? null;
  // Its answer is the one being written (card-live-thread.ts): the stream's words, the room of its Acknowledge.
  const live = !!b.live;
  // Acknowledged while the card stays for him (threads_ack_stays): greyed in place until its minute is over. With no card around it
  // (Time by conversation) it still knows the name his press was made by once the server says it is read: its Undo is by that name.
  const alone = useContext(BoxAloneContext);
  const pressed = useStayHeld(t.id, ack);
  const stands = ack ?? (alone ? pressed : null);
  const stay = useBoxStay(t.id, stands?.id, stands?.at);
  const { beside, toHis } = useToHis(chatSid, ref);
  // Words that only hold his question have no Acknowledge, and are his to read all the same.
  const reads = ack ?? b.seen;
  useHadOnScreen(ref, reads && !live && !earlier ? { thread: t.id, ids: [reads.id], ...(b.also ? { also: b.also.map((a) => a.id) } : {}), at: reads.at ?? b.at } : null);
  const show = (m: OrgThreadMessage | undefined) => { if (m) toHis(m, b); };
  const his = b.messages[b.messages.length - 1], toChat = beside && !!his;
  // His messages it draws (bubblesOf).
  const bubbles = bubblesOf(reply.stands?.length ? b.messages.filter((m) => !reply.stands!.includes(m)) : b.messages, t, !!b.text?.trim() || live);
  const own = ownWords(b);
  const { before, after } = besideOwn(b);
  const otherWords = (x: Box) => <RowWords t={t} text={x.text!} source={sourceOfBox(x, t)} decided={x.decided} chose={choseOf(x)} askOf={x.askOf} over={x.over} />;
  // Behind Earlier a message of his waits for nothing (one the agent marked as asking nothing, a question answered since): its time alone.
  // The carried earlier note has no time of its own: when it was, before the summary it sits under (review round 2 of 2026-12-06, F2).
  const foot = boxFootOf(b, { earlier, state: t.state, word: !!status }, (at) => clock(at, now));
  // Alone in an item whose head says its time (the Time view): its foot says only what the head does not.
  const timed = !alone || !!b.before;
  // threads_keys_below: its status beside its keys at its foot.
  const below = useKeysBelow();
  // Read by his answer to the card's decision: its Acknowledge goes, and its room stays while he looks at the card.
  const ackRoom = useStayHeld(t.id, !!ack && !live) && below;
  const hadMenu = useStayHeld(t.id, menuPlaceOf(snooze));
  // One he is through with, whenever that was: its menu brings it back.
  const read = below && !stay.on ? eachOf(t, b, own) : null;
  const onUnread = read?.unread ? () => markUnread(leave, read.unread!, read.own!.id) : null;
  return (
    <li ref={ref} className={`org-thread-box is-${b.kind}${earlier ? ' is-earlier' : ''}`} data-testid="org-thread-entry" data-kind={b.kind} data-entry={b.key} data-at={b.asked ?? b.at ?? undefined} data-said-at={b.at ?? undefined} data-ack-id={ack ? b.ackId : undefined} data-merged-from={fromThreads([b])} {...greyAttr(grey)} {...stay.attrs}>
      <AtPressRoot scope={ENTRY_ROWS}>
      {fold}
      {(label || (status && !below) || (b.unread && b.history && !grey)) && (
        <div className="org-thread-box-label" data-testid="org-thread-entry-head">
          {/* Its own status first (threads_conversation_status), then the quiet head of the node's own words. */}
          {!below && status}
          {label}
          {/* Not read yet (the carried note while its summary is unread): the one unread dot every list uses. */}
          {b.unread && !grey && <i className="task-unread-dot org-thread-box-unread" role="img" aria-label="Not read yet" title="Not read yet" data-testid="org-thread-entry-unread" />}
        </div>
      )}
      {/* On an old card a message of his that is only the title the head draws: no bubble while the box says more (bubblesOf). */}
      {bubbles.map((m) => <Bubble key={m.id} m={m} t={t} onShow={beside ? show : null} />)}
      {/* An opener he wrote is drawn as he wrote it; an unread answer that is only the title is drawn whole (thread-message-rows.ts). */}
      {/* Its other stored answers (request-more-answers.ts), on a message that heads no Request. */}
      {before.length > 0 && <MoreWords list={before} t={t} now={now} words={otherWords} />}
      {b.text || live ? <RowWords t={t} text={own.text ?? ''} source={sourceOfBox(own, t)} live={live} decided={own.decided} chose={choseOf(own)} askOf={own.askOf} over={own.over} his={b.kind === 'opener' && hisOpener(t.opener)} whole={keepsTitle({ ...own, ack }, t.title)} /> : null}
      {after.length > 0 && <MoreWords list={after} t={t} now={now} words={otherWords} />}
      {b.handedTo && <div className="org-thread-box-handed"><HandedTo ids={b.handedTo} tasks={tasks} /></div>}
      {below && <BoxLast />}
      <div className="org-thread-entry-meta" data-replies={reply.key ? '' : undefined}>
        {below && status}{below && status && (stands ?? pressed) && <RingSeat threadId={t.id} name={(stands ?? pressed)!.id} />}
        {(timed || b.shared || writer) && <span className="org-thread-entry-by" title={b.at ? fullTime(b.at) : undefined}>
          {writer && `${writer}${timed ? ' \u00b7 ' : ''}`}
          {timed && <LiveWhen t={t} live={live}>{foot}</LiveWhen>}
          {b.shared ? `${timed ? ' · one' : 'One'} reply to this and another thread` : ''}
        </span>}
        <span className="org-thread-box-end">
          {/* This box's own Acknowledge, or its Mark unread, that did not go, and why (thread-write-failure.tsx). */}
          {(ack ? !live : onUnread) && <CardWriteFailure failure={leave.failure} box={ack?.id ?? read!.own!.id} />}
          {reply.key}
          {stay.label}
          {(ack ? live : ackRoom && !stay.label) && <LiveRoom ack>Acknowledge</LiveRoom>}
          {ack && !live && <button type="button" className={MESSAGE_KEYS.ack} data-testid="org-thread-entry-ack" onClick={() => void leave.patch(ackAnswersPatch(acksOf({ ack, also: b.also })), ack.id)}>Acknowledge</button>}
          {/* An update with no message of his has nothing to show in the chat. */}
          {!b.history && !b.part && (toChat || snooze || onUnread || hadMenu) && <CardBoxMenu label="More for this message" onShow={toChat ? () => show(his) : null} snooze={snooze} onUnread={onUnread} off={!toChat && !snooze && !onUnread ? hadMenu : null} />}
        </span>
      </div>
      {reply.field}
      </AtPressRoot>
    </li>
  );
}

/** Whether an element's top is inside its scroller's view (the window's when nothing scrolls it). */
function inView(el: HTMLElement): boolean {
  const top = el.getBoundingClientRect().top;
  const view = scrollerOf(el)?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
  return top >= view.top && top < view.bottom;
}

const NONE_SENT: readonly SentInPlace[] = [];
const NO_BOXES: CardBoxes<OrgThreadMessage> = { decision: null, open: [], earlier: [] };
/** Its replies have no id yet: the menu's key keeps its place (boxSnoozeSoon). */
const NOT_YET: BoxSnooze = { waits: false, soon: true, onSelect: () => {} };
const NO_SHARED: ReadonlySet<string> = new Set();

/**
 * A boxed card's own Acknowledge, kept while no box carries one (cardAckKept): the box's Acknowledge
 * (its class), placed in the card's answer row after the box and before Snooze, never a row of its own
 * (review round 2, state K). Both card kinds draw it; the patch is theirs.
 */
export function CardBoxFootAck({ onAck, room = false }: { onAck: () => void; room?: boolean }) {
  return (
    <span className="org-thread-foot-ack">
      {/* While a reply is written into the card its press would read an answer not stored yet: its room (card-live-words.tsx). */}
      {room
        ? <LiveRoom ack>Acknowledge</LiveRoom>
        : <button type="button" className={MESSAGE_KEYS.ack} data-testid="org-thread-ack" onClick={onAck}>Acknowledge</button>}
    </span>
  );
}

/**
 * The card's boxes, worked out once for every caller of one card (its footer asks cardAckKept of
 * them); none without a card view. `cardReads`: the card's own Acknowledge reads them all (readByCard).
 */
export function useCardBoxes(t: OrgThread, card: CardView<OrgThreadMessage> | null, shared: ReadonlySet<string>, decision: boolean | 'after', now: number, cardReads = false): CardBoxes<OrgThreadMessage> {
  return useMemo(() => {
    if (!card) return NO_BOXES;
    const b = boxesAsking(t, card, shared, decision, now);
    // The answer being written is a typed live box (card-live-thread.ts), never its build words.
    return liveBoxes(cardReads ? readByCard(b) : b);
  }, [t, card, shared, decision, now, cardReads]);
}

/** The one box a compact card draws (threads_request_response): the newest that holds something for him (its head says Needs you, so it is in sight), else the newest. */
const newestForHim = (boxes: readonly Box[]): Box => [...boxes].reverse().find((b) => b.kind === 'decision' || (!!b.ack && !b.live)) ?? boxes[boxes.length - 1]!;

/** The open boxes with the ones his press greyed drawn as they stood at it (withStayPictures). */
function picturedBoxes(open: CardBox<OrgThreadMessage>[], stay: Stay | undefined, decided: boolean, now: number, asRequests: boolean): CardBox<OrgThreadMessage>[] {
  return withStayPictures(open, stay, () => {
    const then = boxesAsking(stay!.row, cardView(stay!.row, NO_SHARED, { reply: true }), NO_SHARED, decided, now);
    return (asRequests ? requestBoxes(then, stay!.row) : then).open;
  });
}

interface CardBoxesProps {
  t: OrgThread;
  /** The card's boxes (useCardBoxes). */
  boxes: CardBoxes<OrgThreadMessage>;
  now: number; state: OrgThreadsState; leave: CardLeave;
  tasks?: readonly Task[];
  /** The decision box's parts (thread-decision-box.tsx): its question, description, choices and own field. */
  decision?: DecisionParts;
  /** Drawn compact (the card above a chat): the newest box, and a line that opens the card whole (compactLineOf). */
  compact?: { onShowAll: () => void };
  /** The session his messages went to, where Show in chat looks first. */
  chatSid?: string | null;
  /** Drawn in a Threads list (OrgThreads.tsx `inList`): his press on its decision holds the boxes above the box he pressed in (thread-box-held-above.ts). */
  holds?: boolean;
  /** For a stored compact (threads_compact, useThreadCompact.ts): the task that keeps this thread, which the card's menu calls the server with. */
  node?: string;
  /**
   * The card's Description (thread-description.ts cardDescriptionOf), decided once by the card, which
   * hands its words to its head too (so its TLDR is none of its sentences); drawn on a formal thread only.
   */
  description: ThreadDescription | null;
  /** The card around these boxes draws the description row itself (a chat card): none here, nor its Add key. */
  describedAbove?: true;
  /** The decision by itself, with no Request around it: the place says what it is of (a chat card). */
  decisionAlone?: boolean;
  /** No box of it is one line: what stands around it folds it already (ThreadTimeList.tsx). */
  unfolded?: boolean;
  /**
   * The card waits on his decision, as the card itself says it: the one value its own "Acknowledge n
   * replies" reads too (CardAckAll.tsx), so a combined box knows whether that key is drawn. Never
   * worked out here from the boxes: a card may wait on his decision with no decision box.
   */
  decides: boolean;
  /** What takes his Reply from any of its boxes (threads_box_input; thread-box-reply.tsx); none: no Reply key. */
  reply?: BoxReplyTo | null;
  /** The lighter card's foot (thread-light-foot.tsx), drawn under its Requests with the line of what he is through with. */
  foot?: LightFootParts | undefined;
  /** What he sent from the card now (card-field-slot.ts). */
  sent?: readonly SentInPlace[];
}

/** A card's boxes on their grey ground. */
export function ThreadCardBoxes(props: CardBoxesProps) {
  return <BoxesGround {...props} />;
}

function BoxesGround({ t, boxes, description: described, now, state, leave, tasks = [], decision: parts, compact, chatSid = null, holds = false, node, decides, describedAbove, unfolded, decisionAlone, reply = null, sent = NONE_SENT, foot }: CardBoxesProps) {
  const earlierId = useId();
  const groundRef = useRef<HTMLDivElement>(null);
  // The bubble's "Show this message in the chat" is the app's own hover tip (data-hover-tip).
  useEffect(installHoverTip, []);
  // Opened for one look: a card drawn again starts with them folded (as the conversation's fold). Kept by
  // the card when it draws a head (CardEarlierOpen: its head line counts them only while they show).
  const own = useState(false);
  const [earlierOpen, setEarlierOpen] = useContext(CardEarlierOpen) ?? own;
  // A formal thread (threads_conversation_status; the card above a chat keeps its one bounded room as
  // before): the Description row the card decided above the conversations, folded, and Earlier at the conversations' top as the chat's Load earlier.
  const formal = useCardNames() && !compact;
  // threads_request_response: each question of his is one card, a Request with its Responses (RequestCard.tsx); not on the one box above a chat.
  // On the lighter card that one box is a Request as in the list, with the same parts.
  const below = useKeysBelow(), lighter = useLightCard();
  const stacked = useExperimental('threads_request_response');
  const asRequests = stacked && below && (!compact || lighter);
  const heads = useMemo(() => (asRequests ? cardHeads(t) : null), [asRequests, t]);
  // A decision is a message of the Request it was asked in (light-request.ts), by the thread as it asked it. It is a message with choices, so a Request that says "Needs you" must hold it: in a separate box below, the Request would show the status without the message that explains it.
  const joins = !decisionAlone;
  const askedAs = (b: Box): OrgThread => placeOf(b)?.decided?.row ?? t;
  // A compact card has no drawing that keeps it (drawn-open.ts): put again under another message, its question stays in the Request he reads it in, with his scroll and his caret.
  const stoodIn = useRef<{ asking: NonNullable<Box['asking']>; home: string } | null>(null);
  const homeOn = (b: Box): string | undefined => {
    const home = joins ? homeOf(heads, askedAs(b), b) : undefined, was = stoodIn.current;
    if (!compact || home === undefined || !b.asking) return home;
    const kept = was && sameAsked(was.asking, b.asking) && heads!.has(was.home) ? was.home : home;
    stoodIn.current = { asking: b.asking, home: kept };
    return kept;
  };
  const description = formal ? described : null;
  // Loading earlier ones above, or folding them again, keeps what he reads where it was (WebKit has no
  // scroll anchoring, and the list's keeper holds whole cards, not a box inside one): the first open
  // box's top is read at his press, and the list's scroller moves by its drift, down as they open and
  // up as they fold: a scroll of his own press, so the keeper is told first (tellKeepers: it lets go
  // and picks again at this scroll) and the write is marked. Told after it instead (tellKeepersMoved),
  // the keeper held the card too and the boxes moved twice the drift (2026-12-18, measured: 355 px).
  // The control he pressed stays, the same element, so his focus stays on it (review r1, P2: never on the page).
  // Folding with the open boxes out of view (he scrolled up past the loaded ones to reach the control),
  // the control is what is held instead: he stays where he pressed, not on boxes he was not reading.
  const keep = useRef<{ el: HTMLElement; at: Place } | null>(null);
  const foldEarlier = (e: MouseEvent<HTMLButtonElement>) => {
    const open = groundRef.current?.querySelector<HTMLElement>(':scope > ol.org-thread-boxes:not(.is-earlier)') ?? null;
    // By status the open boxes and the earlier ones are one list (below): what is held is the first one that shows either way.
    const first = whole ? (open?.children[earlierOpen ? runsIn(whole.all).findIndex((run) => run.some((x) => x.b === shown[0]?.b)) : 0] as HTMLElement | undefined) ?? null : open?.childElementCount ? open : null;
    // No open box at all (every one behind it, their list drawn empty), or folding with them out of view: the control is held.
    const el = first && (!earlierOpen || inView(first)) ? first : e.currentTarget;
    keep.current = { el, at: placeInList(el) };
    setEarlierOpen(!earlierOpen);
  };
  useLayoutEffect(() => {
    const k = keep.current;
    keep.current = null;
    if (k?.el.isConnected) keepAt(k.el, k.at);
  }, [earlierOpen]);
  // A box he acknowledged, filed anew since, stays greyed as he saw it beside its new words (thread-box-pictures.ts).
  const stay = useAckStaysOf((all) => all.stays.get(t.id));
  const decided = !!boxes.decision;
  const pictured = useMemo(() => picturedBoxes(boxes.open, stay, decided, now, asRequests), [boxes.open, stay, decided, now, asRequests]);
  const elements = useState(boxElements)[0], elementKey = elementOf(pictured, elements);
  // The replies a stored compact names are one box in the place of the newest of them (threads_compact): the others are drawn inside it.
  const combined = useThreadCompact(t, pictured, { ground: groundRef, ...(node ? { node } : {}) });
  // Combined, his questions would be one card: a Request keeps its own.
  const fold = heads && combined?.parts.some((b) => b.messages.length) ? null : combined;
  const boxed = useMemo(() => openWithFold(pictured, fold), [pictured, fold]);
  // Compact: one box alone, the newest he has not read, else the newest; the others counted (the replies inside a combined box are no boxes of their own).
  const newestOnly = !!compact && boxes.open.length - (pictured.length - boxed.length) > 1;
  const open = newestOnly ? [stacked ? newestForHim(boxed) : boxed[boxed.length - 1]!] : boxed;
  // Its boxes with their own Acknowledge, compact or not, told to its list: his choice on its decision greys the card whole only with none (useAckStay.tsx hold).
  const noteDrawn = useContext(AckStayDrawnContext);
  // An answer still written is no answer to read yet (card-live-thread.ts): never counted.
  const acks = useMemo(() => pictured.flatMap((b) => (b.ack && !b.live ? [b.ack] : [])), [pictured]);
  useLayoutEffect(() => {
    if (!noteDrawn) return undefined;
    noteDrawn(t.id, acks);
    return () => noteDrawn(t.id, null, acks);
  }, [noteDrawn, t.id, acks]);
  // Counted as before the read holding boxes went behind Earlier (compactCountsOf): the same line for the same card.
  const counts = compactCountsOf({ open: boxed, earlier: boxes.earlier }, open.length);
  const { beside, toHis: showHis } = useToHis(chatSid, groundRef);
  // Each box's own status (cardBoxStatus): none with the switch off, or on a thread with no request data the server served no status for.
  const conv = useConversations(t);
  const readsWith = (b: Box) => (below ? readsWithOf(boxes, b) ?? undefined : undefined);
  const headSays = useContext(CardHeadStatus), choiceSaid = useContext(CardChoiceSaid);
  const aside = asideOf(stay, t, now);
  // A message his press greyed (its box, or the card whole) keeps its own status word: the server's of it now, its greyed key no longer one to read it by.
  // The decision's box only by his own answer to it (`said`): a card greyed whole by another press leaves its decision standing.
  const stayGreys = useMemo(() => (stay && !placeOnly(stay) ? pressTook(stay) : null), [stay]);
  // `kept`: with no word left, the room of the one it had at his press (ConversationWordKept).
  const wordOf = (b: Box, earlier = false, kept = !!stay && b.kind !== 'decision'): ReactNode => {
    if (choiceSaid && b.kind === 'decision') return <ChoiceStatus kept={choiceSaid} />;
    // The picture of the decision he answered says that he did, whatever came beside it since (2026-12-25: the result's own "Needs you" stood at the foot of the choice he had made).
    // Words of his that settled nothing leave the question his to read or to decide, as the server says of it: then that word stands.
    const past = b.kind === 'decision' ? placed?.find((x) => x.b === b)?.decided : undefined;
    const did = !!past && asksOf(past).every((id) => (conv?.of?.status5.messages?.[id] ?? 'acknowledged') === 'acknowledged');
    const greys = did ? (k: { id: string; at: string }) => k.id === DECISION_BOX || !!stayGreys?.(k) : stayGreys;
    // Acknowledged, nothing chosen: no "Replied", at his press nor once more came beside it (decision-ack.ts).
    const acked = (!!stay && ackedStay(stay)) || past?.word === ACK_WORD;
    const own = onMessage(conv && cardBoxStatus(conv, boxes, b, { earlier, below, ...(greys ? { greyed: greys } : {}), ...(acked ? { acked } : {}) }));
    // On one that is gone the word is hidden where it stood, its room kept (thread-ack-stay.css), so the card stays as tall.
    const s = aside === 'later' && own && needsHimBy(own.status) ? { status: 'wait' as const } : own;
    const said = s && (s.until || STATUS_LOOK[s.status].word !== headSays) ? s : null;
    if (below && (said || (conv && kept))) return <ConversationWordKept id={t.id} s={said} now={now} brief={lighter} {...(lighter && b.kind === 'decision' ? { after: REPLIED_WORD, choice: true } : {})} />;
    return said ? <ConversationWord {...said} now={now} /> : null;
  };
  // threads_keys_below: what the menu of a message, or of a Request over all its Responses, puts aside or brings back: exactly what makes it say so.
  const snoozeOf = (run: Line[]): BoxSnooze | null => {
    const at: Line[] = conv && below ? run : [];
    const s = conv && boxSnoozeOf(conv, boxes, at);
    if (!s) return conv && boxSnoozeSoon(conv, boxes, at) ? NOT_YET : null;
    const put = (until: string | null) => void leave.patch({ snooze_replies: s.items.map(({ id, words: drawn }) => (until ? { id, for: until, words: drawn } : { id, for: null })) }, s.box);
    return { waits: s.waits, onSelect: () => put(s.waits ? null : REPLY_SNOOZE), ...(lighter ? { later: put } : {}) };
  };
  const folds = below && !compact && !unfolded;
  const drawing = useDrawingOf(t.id);
  useDrawnOpen(folds ? drawing : '');
  useSends(t.id);
  let first: FirstDrawn | null = null;
  // threads_request_response: what he is done with is one line in its place (request-folds.tsx), never behind Load earlier.
  const inPlace = folds && !!heads;
  // With a foot, all of it is behind that foot's one line, which opens under it (thread-light-foot.tsx).
  const atFoot = inPlace && !!foot;
  // What he turned in this drawing (drawn-open.ts); a card with none of its own (an item of By conversation has its item's) has one till his Clear all, and then the one after it (`anew`).
  const itsHeld = useHeld(), alone = itsHeld.anew ?? itsHeld;
  // The answers whose Undo is at this foot: also those a foot of the other view read together, before he came to this one.
  const list = useAckStaysList(), [readAsDrawn] = useState<ReadonlySet<string>>(() => (foot ? namesOut(pressesOn(list.get(), t, [...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier])) : new Set()));
  const together = useRef(readAsDrawn), long = useLongAnswers(t);
  const [, drawAgain] = useReducer((n: number) => n + 1, 0);
  const lines = useLines(), pickHere = useContext(ChangePickContext), unpickHere = useContext(UnpickContext);
  useFoldAway(drawing, groundRef, !compact && (inPlace || !!unfolded), folds ? undefined : { ends: () => !!alone.open, anew: () => { const was = itsHeld.anew; itsHeld.anew = heldAgain(); return () => { itsHeld.anew = was; }; } });
  const onFreed = useLeanCallback((pictures: readonly object[]) => { endPictures(drawing, pictures); drawAgain(); }, [drawing]);
  usePinnedName(groundRef, !!heads, !!stay);
  useTableEdges(groundRef);
  const quietOf = (b: Box, earlier: boolean): boolean => folds && quietBox(conv, boxes, b, earlier) && !!first?.lines.has(b.key);
  // One his press greyed in this visit is drawn as at the press, key and all: he is done with it all the same, once no other
  // answer in it is his to read (2026-12-25: "Acknowledged" stood at the name of a Request with two unread).
  const pressed = (b: Box): boolean => inPlace && !!b.ack && !!stayGreys && acksOf(b).every(stayGreys) && !boxHoldsUnread(t, b, stayGreys);
  // By the one status of its messages: one whose decision waits, in a box of its own or not, needs him and is in no fold (conversation-status.ts servedBoxStatus).
  const quiet = (b: Box, earlier: boolean): boolean => (conv ? quietBox(conv, boxes, b, earlier) || pressed(b) || (inPlace && restsBox(conv, boxes, b, earlier)) : earlier);
  const throughWith = ({ b, earlier }: Line): boolean => (conv ? doneBox(conv, boxes, b, earlier) : earlier);
  const greyOf = (b: Box, earlier: boolean): boolean => {
    return below && !b.live && (conv ? greyBox(conv, boxes, b, earlier) : earlier);
  };
  // A Response that says only the title says it: there is a row for it, read or not.
  // While his answer's own picture stands on the card (thread-decided.ts), the choices are in it, once.
  const labelsOf = (cs: ReadonlyArray<{ label: string }>) => cs.map((c) => c.label).join('\n');
  const choseOf = (b: Box): Box['chose'] => (b.chose && placed?.some((x) => !!x.decided && labelsOf(choicesAsked(x.decided.row)?.choices ?? []) === labelsOf(b.chose!.options)) ? undefined : b.chose);
  const words = (b: Box) => <RowWords t={t} text={b.text ?? ''} source={sourceOfBox(b, t)} live={!!b.live} decided={b.decided} chose={choseOf(b)} askOf={b.askOf} over={b.over} whole={keepsTitle({ ...b, ack: b.ack ?? { id: b.ackId, at: b.at } }, t.title)} />;
  const placeOf = (b: Box) => placed?.find((x) => x.b === b);
  const row = (b: Box, earlier = false, within = false) => (b.kind === 'decision'
    ? <DecisionRow words={words} key={placeOf(b)?.place ?? b.key} b={within ? asksAlone(b) : b} over={b.messages[b.messages.length - 1]} t={t} at={placeOf(b)} parts={parts ?? {}} onShow={beside ? (m) => showHis(m) : null} status={wordOf(b, false, isPast(placeOf(b)))} grey={greyOf(b, false)} reply={reply} snooze={snoozeOf([{ b, earlier: false }])} now={now} heads={heads} tasks={tasks} leave={leave} />
    : fold && !earlier && !b.part && b.key === fold.key ? (
    <ThreadCompactBox key={b.key} status={conv?.of ? wordOf(fold.parts[0]!) : null} fold={fold} t={t} now={now} leave={leave} tasks={tasks} card={{ boxes, compact: !!compact, decides, noKey: !!parts?.data?.['data-ask-id'] || !!(t.letter && t.owner) }} words={(x, text) => <RowWords t={t} text={text} source={sourceOfBox(x, t)} />} onShow={beside ? showHis : null} reply={reply} />
  ) : (
    <BoxLine key={elementKey(b)} b={b} t={t} now={now} quiet={quietOf(b, earlier)} status={wordOf(b, earlier)}>{(fold) => <CardBoxRow choseOf={choseOf} b={b} t={t} now={now} state={state} leave={leave} tasks={tasks} earlier={earlier} chatSid={chatSid} status={wordOf(b, earlier)} grey={greyOf(b, earlier)} cardTask={t.owner?.task_id ?? node} reply={reply} snooze={snoozeOf([{ b, earlier }])} readsWith={b.readBy ? undefined : readsWith(b)} fold={fold} />}</BoxLine>
  ));
  // Its Requests: the boxes of one question are one card, in the place of the first of them, by what the card says of each now (drawn-open.ts keeps it while he looks).
  const drawnKey = (b: Box): string => (heads && (joins || b.kind !== 'decision') ? drawnRun(drawing, b) : undefined) ?? runOfBox(heads, b, homeOn(b));
  // Words of his that ask nothing are of another Request once an agent says so, and stay in this one till the next drawing: it is not named by them.
  const leaves = (b: Box): boolean => b.messages.length > 0 && b.messages.every((m) => m.asksNothing) && runOfBox(heads, b) !== drawnKey(b);
  let one: ReadonlyMap<string, string> = new Map();
  const runKey = (b: Box): string => { const k = drawnKey(b); return one.get(k) ?? k; };
  let runs = new Map<string, Line[]>();
  let before = boxes.earlier;
  const readRuns = () => { const line = [...drawn.map((b) => ({ b, earlier: false })), ...before.map((b) => ({ b, earlier: true }))]; one = heads ? sameRequests(heads, runsOf(line, drawnKey).map((run) => ({ key: drawnKey(run[0]!.b), of: run.map((x) => x.b).filter((b) => !leaves(b)) }))) : one; runs = new Map(heads ? runsOf(line, runKey).map((run) => [runKey(run[0]!.b), run]) : []); };
  const mates = (b: Box): Line[] => runs.get(runKey(b)) ?? [];
  /** A decision he answered here: his answer is his part on it. */
  const rowOf = (b: Box): OrgThread | undefined => placeOf(b)?.decided?.row, did = (b: Box): boolean => !!placeOf(b)?.decided;
  const asksAs = (b: Box): string[] => asksNamed(placeOf(b)?.decided?.row ?? t);
  const offOf = (b: Box): string | undefined => { if (did(b)) return undefined; if (b.kind !== 'decision') return putOff(t, b); const s = conv && cardBoxStatus(conv, boxes, b, { earlier: false, below }); return s?.status === 'wait' ? s.until ?? '' : undefined; };
  // THE rule of what stands open is request-stands.ts: a Request with nothing open in it is a line, and what he was through with in front of him stands for its minute.
  const doneRun = (all: Line[]): boolean => inPlace && all.every(({ b, earlier }) => (b.kind === 'decision' ? did(b) || offOf(b) !== undefined : !boxWants(turns, t, b, stayGreys)));
  const drawnDone = (all: Line[]): boolean => doneRun(all) && !sentStands(turns, all, sent) && !all.some(({ b }) => (b.kind === 'decision' ? standsHere(turns, [placeOf(b)?.place ?? b.key, ...asksAs(b)]) : boxStands(turns, t, b)));
  /** The same, noted as drawn in a line: what waits in it stays there while he looks. */
  const restsInLine = (all: Line[]): boolean => { const is = drawnDone(all); if (is) linedWhole(turns, all.map((x) => x.b)); return is; };
  /** Its result is still to come: nobody answered him, or it is at work, here or with whom it was handed to. */
  const comes = (all: Line[]): boolean => !t.closed && (all.some(({ b, earlier }) => b.kind !== 'decision' && (boxComes(t, tasks)(b) || (!b.messages.length && !!conv && cardBoxStatus(conv, boxes, b, { earlier, below })?.status === 'wip')))
    || all.some(({ b }) => { const h = headOfBox(heads, b); return !!h?.n && atWorkOn(t, tasks)(h.id); }));
  const request = (all: Line[], shown = false, atEnd = false) => {
    // His answer to a decision in it is his part on that.
    const asks = all.filter((x) => x.b.kind === 'decision'), run = asks.length ? all.filter((x) => x.b.kind !== 'decision') : all;
    const inside = asks.length ? asks.map(({ b }) => ({ key: placeOf(b)?.place ?? b.key, at: b.at, waits: !did(b), aside: offOf(b) !== undefined, names: asksAs(b), picture: placeOf(b)?.decided?.row, of: placeOf(b)?.decided?.row ?? t, node: row(b, false, true) })) : undefined;
    // One he put off asks nothing till its time: with nothing else open its Request is a line that says until when, the first to come back.
    const back = [...run].reverse(), done = doneRun(all), rests = restsInLine(all), off = rests ? all.flatMap((x) => offOf(x.b) ?? []).sort()[0] : undefined;
    // The one that asks something of him says the Request's word, the newest with a key first.
    const { b, earlier } = back.find((x) => !x.earlier && !!x.b.ack) ?? back.find((x) => { const s = conv && cardBoxStatus(conv, boxes, x.b, { earlier: x.earlier, below }); return !!s && needsHimBy(s.status); }) ?? back.find((x) => ownWords(x.b).answered ?? x.b.more?.some((r) => r.answered)) ?? back.find((x) => !!x.b.decided) ?? back[0]!;
    // Nothing was said to him in it and it waits for nothing: no word, never "Acknowledged" over nothing (2026-12-26).
    const none = run.every((x) => x.b.waits === false && !x.b.text?.trim() && !x.b.live && !x.b.more?.length && !x.b.handedTo) && !!conv && cardBoxStatus(conv, boxes, b, { earlier, below })?.status === 'acknowledged';
    const status = off !== undefined ? <ConversationWordKept id={t.id} s={{ status: 'wait', ...(off ? { until: off } : {}) }} now={now} brief={lighter} /> : none ? null : wordOf(b, earlier), s = conv && cardBoxStatus(conv, boxes, b, { earlier, below, ...(stayGreys ? { greyed: stayGreys } : {}) }), asksHim = !aside && !!s && needsHimBy(s.status);
    // One card, so grey only when he has done his part on every message in it (greyBox), and then it is one he is done with.
    const grey = run.every((x) => greyOf(x.b, x.earlier)) && asks.every(({ b }) => did(b));
    // Its answer stands in another card and is read there: this one greys with that card's press.
    const readWith = run.some((x) => x.b.ack) ? null : run.map((x) => readsWith(x.b)).find(Boolean) ?? null;
    // Named by what is its own (`leaves`): the Request it is drawn as, before words an agent has given another one since.
    const its = run.filter((x) => !leaves(x.b)), own = (its.find((x) => headOfBox(heads, x.b)?.id === runKey(b)) ?? its[0])?.b, named = own ?? { key: run[0]!.b.key, messages: [] };
    const made = [boxes, conv, chatSid, run.map((x) => (x.b.chose && !choseOf(x.b) ? 'pictured' : '')).join()];
    return <KeptRequestRow made={made} key={runKey(b)} id={runKey(b)} fromFoot={sent} rests={rests} done={done} atEnd={atEnd} run={run} heads={heads!} h={headOfBox(heads, named) ?? (own && heads!.get(runKey(run[run.length - 1]!.b))) ?? looseHead(named)} t={t} now={now} state={state} leave={leave} tasks={tasks} status={status} asksHim={asksHim} grey={grey} readWith={readWith} words={words} onShow={showHis} reply={reply} snooze={snoozeOf(run)} inside={inside} laid={shown && ((atFoot && handled.length === 1) || (rests && !heads!.get(runKey(run[0]!.b))?.n))} comes={comes(all)} onFreed={onFreed} />;
  };
  const runsIn = (line: Line[]): Line[][] => (heads ? inAskedOrder(runsOf(joins ? withSaid(line, heads, askedAs, t) : line, runKey), (run) => (run.every((x) => !!x.b.card) ? askedFirst(t, headOfBox(heads, run[0]!.b)) : undefined), (b) => b.kind !== 'decision' && !b.card && onlyDrawnIn(t, b, () => false), lighter).map((run) => (joins ? asRequest(run, runKey(run[0]!.b)) : run)) : line.map((x) => [x]));
  // Everything but a decision by itself in a place that says what it is of, and the updates put together in one box, is drawn as a Request, in one or not.
  const isRequest = ([{ b, earlier }]: Line[]): boolean => !!heads && b!.kind !== 'decision' && !(fold && !earlier && !b!.part && b!.key === fold.key);
  // He is through with all of it, as the card was drawn, and wrote nothing in it he did not send: one with others like it. A
  // question of his with no answer is none: "Requests 1 to 2, Acknowledged" stood over it, and nothing said it still waits (2026-12-26).
  const rested = (run: Line[]): boolean => inPlace && isRequest(run) && drawnDone(run) && run.every((x) => offOf(x.b) === undefined) && run.every((x) => x.b.kind === 'decision' || throughWith(x) || pressed(x.b)) && !unsentIn(t, run.map((x) => x.b), rowOf).length;
  const handled: Line[][] = [];
  /** What the Requests of `runs` are known by in the card, for the line they share. */
  const known = (runs: readonly Line[][]): string[] => runs.flatMap((x) => [headOfBox(heads, x[0]!.b)?.id ?? '', ...x.map((y) => y.b.key)]).filter(Boolean);
  const rows = (line: Line[]): ReactNode[] => {
    const out: ReactNode[] = [], runs = runsIn(line);
    // What he is done with, side by side, is one line where it stands, however many Requests; open, they stand after it.
    const lineKey = (key: string) => `thread-run\n${t.id}\n${key}`;
    const behind = inPlace ? foldsOf(drawing, runs.map((run) => ({ key: runKey(run[0]!.b), rests: rested(run), comes: comes(run) })), (line) => (atFoot ? handledOpen : lines.value.isOpen(lineKey(line))), (key) => lines.value.isOpen(requestLine(t.id, key)), atFoot) : null;
    const lineOf = (run: Line[]) => behind?.get(runKey(run[0]!.b));
    const said = new Set<string>();
    for (const run of runs) {
      const fold = lineOf(run);
      if (fold !== undefined) linedWhole(turns, run.map((x) => x.b));
      if (fold === HANDLED) { handled.push(run); continue; }
      if (fold !== undefined && !said.has(fold)) {
        said.add(fold);
        const those = runs.filter((x) => lineOf(x) === fold), numbers = those.flatMap((x) => headOfBox(heads, x[0]!.b)?.n || []);
        out.push(<RunLine key={`fold/${fold}`} id={lineKey(fold)} word={lineWordIn(t, those.flat().map((x) => x.b))} holds={those.length} names={requestsName(numbers)} lost={lostIn(those.flat().flatMap((x) => didIn(t, x.b)))} from={fromThreads(those.flat().map((x) => x.b))} within={known(those)} />);
      }
      if (fold !== undefined && !lines.value.isOpen(lineKey(fold))) continue;
      out.push(isRequest(run) ? request(run, fold !== undefined, run === runs[runs.length - 1]) : row(run[0]!.b, run[0]!.earlier));
    }
    return out;
  };
  // Compact: its newest answer in sight once per card, answer or page; a fade while more is below (thread-card-boxes-sight.ts).
  const newest = open[open.length - 1];
  useBoxesInSight(groundRef, !!compact, t.id, `${newest?.key ?? ''}\n${newest?.at ?? ''}`);
  // The decision box, with the card's parts; a surface that gives it none draws it only where it has words.
  const decision = boxes.decision && (parts || boxes.decision.text) ? boxes.decision : null;
  // Every box in time order, the decision among them by when it was asked (B3); while his press on the
  // decision holds the card drawn live, nothing new above the box he pressed in (thread-box-held-above.ts):
  // in a Threads list only, never compact (its newest box alone, by design).
  const inTime = boxesInTimeOrder({ decision, open });
  // Its picture is read off the drawing before the stay's (what he saw at his press), then kept per press.
  const lastDrawn = useRef<Box[] | null>(null);
  const held = holdAbove(inTime, holds && !compact ? heldAboveOf(stay, inTime, lastDrawn.current, decision?.key) : null);
  lastDrawn.current = held;
  // threads_keys_below: a decision he answered stays where it was, as it was, while a stay holds the card (thread-decided.ts).
  const drawnAs = useId(), card = useContext(ThreadCardId) ?? drawnAs;
  const lastPlaced = useRef<LastDrawn | null>(null);
  // Each answer's own key by what the card holds of it through his stay (useConversations), as every other box's.
  const asHeld = conv?.of ? { ...t, status5: conv.of.status5 } as OrgThread : t;
  // One the thread is past is a picture for the drawing he answered it in; the next one says it as the thread does. Asked again, its question is open in that place.
  const over = new Set<object>(), anew = folds && endsDrawing(drawing);
  const placed = below && (!compact || lighter) ? placeDecided(list, card, asHeld, stay, held, parts ?? {}, lastPlaced.current, (d) => { const is = askedAgain(asHeld, d.row) || (anew ? !!lastPlaced.current : pictureOver(drawing, d.row)); if (is) over.add(d.row); return is; }) : null;
  // Read words behind the drawn boxes that a decision he answered here says already (thread-decided.ts) come up with the page drawn anew, never beside it.
  const pictures = placed?.flatMap((x) => x.decided ?? []) ?? [];
  before = (placed ? besidePictures(placed, boxes.earlier, asHeld) : boxes.earlier).flatMap((b) => (pictures.length ? besideDecided(b, pictures, asHeld) : b));
  lastPlaced.current = placed && { placed, earlier: before, parts: parts ?? {} };
  const drawn = placed ? placed.map((x) => x.b) : held;
  // The card's one field files a reply under the box he sees (review r2 finding 5): the boxes as drawn, in a list, never compact.
  const fieldSlot = useContext(CardFieldSlotContext);
  useKeysFoot(groundRef, useKeysBelow());
  if (fieldSlot) fieldSlot.drawn.current = compact ? null : held;
  useLayoutEffect(() => { if (fieldSlot) fieldSlot.ground.current = groundRef.current; });
  // threads_keys_below: the status word says what hides, whatever the message is (doneLineOf). His decision and words he
  // is writing under a message stay in view (opened, they are in view anyway, and the control that folds them stays); so does what he has in front of him: it goes only as the card is drawn anew
  // (drawn-open.ts). An item shown alone (the Time view) hides nothing.
  // Before it: a formal thread's ONE time line (timeLineOf), only its read boxes older than every box shown behind Load
  // earlier; elsewhere every read box is behind Earlier, under the drawn ones.
  const byStatus = below && !compact;
  const doneAlone = (b: Box, earlier: boolean): boolean => !unfolded && b.kind !== 'decision' && throughWith({ b, earlier }) && (earlierOpen || !unsentIn(t, [b]).length);
  // A Request hides whole or not at all.
  const done = (b: Box, earlier: boolean): boolean => doneAlone(b, earlier) && mates(b).every((x) => doneAlone(x.b, x.earlier));
  if (folds) first = firstDrawn(drawing, { open: drawn, earlier: before }, quiet, () => { readRuns(); return doneLineOf(drawn, before, done).hidden.map((b) => b.key); }, (b) => runOfBox(heads, b, homeOn(b)), inPlace, (b) => onlyDrawnIn(t, b, () => false));
  readRuns();
  if (first && over.size) first.over = over;
  const turns = first?.held ?? alone;
  useCameBack(turns);
  lines.value.held = turns;
  // What was in a line as the drawing began is noted by now (request-stands.ts waitsInLine).
  useEffect(() => { turns.linedShut = true; });
  useLinedEnd(t.id, turns, groundRef, drawAgain);
  if (placed?.some(isPast)) turns.open = true;
  useStandsDone(!!placed?.some(isPast));
  // What he is through with starts as one line, also where the card holds nothing else: all of it was drawn on every such card (up to 49,740 characters for 306).
  const handledOpen = turns.turns.get(HANDLED) ?? false;
  if (handledOpen) turns.open = true;
  const stays = (b: Box): boolean => !!first && !first.past.has(b.key);
  const whole = byStatus ? doneLineOf(drawn, before, done, (b) => stays(b) || mates(b).some((x) => stays(x.b))) : null;
  const { hidden, shown } = whole ?? (formal ? timeLineOf(drawn, before) : { hidden: before, shown: drawn.map((b) => ({ b, earlier: false })) });
  // Open, by status, each earlier one stands in its place by time, in the ONE list: a box whose standing changes while he
  // looks (words begun in its Reply, an answer) is never made anew in another list, its field and focus with it.
  const above = whole ? [] : hidden;
  const inLine = whole && (earlierOpen || inPlace) ? whole.all : shown;
  // What Earlier holds that he has not read (the carried earlier note while its summary is unread); by status, none is.
  const fresh = whole && conv ? 0 : earlierNew({ earlier: hidden });
  // The dot stays one plain dot (UI rule 17); pointed at, its row says what it means, since a plain dot does not explain itself.
  const dotSays = fresh > 0 && !earlierOpen ? `${fresh} here you have not read` : undefined;
  // A formal thread's Load earlier sits above the box he pressed: while his stay holds the card it is
  // drawn only if it was at his press (useStayHeld). What his press read is behind it now (the old words
  // of a box the stay draws greyed as he saw them), and a row coming in would push that box down
  // by the row's height. The stay ends: the row as the line says.
  const atTop = formal || byStatus;
  const topRowAtPress = useStayHeld(t.id, hidden.length > 0);
  const earlierRow = hidden.length > 0 && !compact && !inPlace && (!atTop || topRowAtPress);
  // Compact: no Earlier row; one line that opens the card whole counts the other boxes and carries the dot.
  const line = compact ? compactLineOf(counts.others, counts.earlier, fresh, newestOnly && open[0] !== boxed[boxed.length - 1]) : null;
  const descriptionRow = !describedAbove && (description || ((formal || below) && !compact && !ownDescriptionOf(t))) ? <ThreadDescriptionRow t={t} state={state} node={node} description={description} source={threadSummarySource(t)} /> : null;
  if (!drawn.length && !before.length && !foot) return descriptionRow;
  // Its room is there from the start: the key comes with the first he is done with, under his own press. A decision is in a Request from the start
  // too: with room only for the other boxes, a reply under it, and then his own sentence, moved it by the row (2026-12-29).
  // Drawn alone, it is no Request, nor is a box beside it that holds only his answer to it.
  const all = inPlace && !atFoot && inLine.some((x) => (x.b.kind === 'decision' ? joins : (joins || !pictures.length || standingIn(x.b).length > 0) && !!headOfBox(heads, x.b))) ? lines.key || <></> : null;
  const main = rows(inLine), through = handled.flat(), throughWord = lineWordIn(t, through.map((x) => x.b));
  // Open, that line has the key that turns every line, for each Request in it is one.
  const turnsAll = handledOpen && handled.length > 1;
  lines.value.keyShown = !atFoot || turnsAll;
  // What he is through with is one line at the card's top, and opens there to one line for each Request of it, the only one whole (thread-light-foot.tsx).
  const handledRow = foot && !compact && handled.length > 0 ? <div className="light-handled-row">
    {<HandledKey word={throughWord} holds={handled.length} says={requestsSay(through.flatMap((x) => didIn(t, x.b)), throughWord)} open={handledOpen} onTurn={() => { turns.turns.set(HANDLED, !handledOpen); turns.open = true; drawAgain(); }} from={fromThreads(through.map((x) => x.b))} within={known(handled)} />}
    {turnsAll && lines.key}
  </div> : null, footRow = foot && !compact ? <LightFoot {...foot} field={main.length > 1 ? 'new' : main.length || (handledOpen && handled.length === 1) ? 'none' : 'plain'} /> : null, handledList = handledRow && handledOpen && <ol className="org-thread-boxes light-handled" data-testid="org-thread-handled-list">{handled.map((run) => (isRequest(run) ? request(run, true) : row(run[0]!.b, run[0]!.earlier)))}</ol>;
  return (<CardAside.Provider value={aside}><LinesProvider value={lines.value}><HeldProvider value={turns}><ChangePickContext.Provider value={reply?.pick ?? pickHere}><UnpickContext.Provider value={(reply ? reply.unpick : unpickHere) ?? null}><ReadTogether.Provider value={foot ? together : null}><LongAnswersOf.Provider value={joins ? long : null}>
    {descriptionRow}
    <div ref={groundRef} className={['org-thread-boxes-ground', (decision || drawn.some((b) => b.kind === 'decision')) && 'has-decision', placed?.some((x) => x.decided) && 'is-answered', heads && 'is-requests', stacked && 'is-stacked'].filter(Boolean).join(' ')} data-testid="org-thread-boxes" {...(formal ? { 'data-formal': '' } : {})}>
      {all && <div className="org-request-all-row">{lines.key || ALL_SEAT}</div>}
      {/* Load earlier at the top while earlier ones are hidden (the chat's words), the card's own fold
          control, its count and unread dot as the Earlier row's; while they show, the same control turned,
          "Hide earlier", and the dot the entry's alone (one signal per thing). */}
      {atTop && earlierRow && (
        <div className="org-thread-boxes-earlier-row is-top">
          <DisclosureButton expanded={earlierOpen} className="org-thread-toggle" data-testid="org-thread-history" aria-controls={earlierId} aria-label={loadEarlierName(earlierOpen, hidden.length, fresh)} title={dotSays} onClick={foldEarlier}>
            {earlierOpen ? 'Hide earlier' : 'Load earlier'} {'\u00b7'} <span key={`${hidden.length}-${fresh}`}><span data-testid="org-thread-count">{hidden.length}</span>{fresh > 0 && !earlierOpen && <EarlierNew n={fresh} />}</span>
          </DisclosureButton>
        </div>
      )}
      {/* The earlier ones show above the rest of the line (oldest at the top); without a line, under the Earlier row. */}
      {atTop && earlierRow && earlierOpen && above.length > 0 && <ol id={earlierId} className="org-thread-boxes is-earlier" data-testid="org-thread-earlier-boxes">{rows(above.map((b) => ({ b, earlier: true })))}</ol>}
      {line && (
        <DisclosureButton expanded={false} className="org-thread-toggle" data-testid="org-thread-earlier-answers" title="Open the card whole, every answer in asking order" aria-label={line.label} onClick={compact!.onShowAll}>
          {line.text}{line.dot && <EarlierNew n={fresh} />}
        </DisclosureButton>
      )}
      {handledRow}{handledList}
      <ol className="org-thread-boxes" {...(whole && earlierOpen ? { id: earlierId } : {})}>
        {main}
      </ol>
      {/* Its count is a row of its own per number (key): what his own Acknowledge changes in it is a row
          drawn and one taken away, which the close motion holds until his copy leaves the flow (leave-own-rows.ts). */}
      {!atTop && earlierRow && (
        <div className="org-thread-boxes-earlier-row">
          <DisclosureButton expanded={earlierOpen} className="org-thread-toggle" data-testid="org-thread-history" aria-controls={earlierId} aria-label={earlierName(hidden.length, fresh)} title={dotSays} onClick={() => setEarlierOpen(!earlierOpen)}>
            {/* The count and its unread dot are one row per pair of numbers: his Acknowledge takes the old one away whole.
                Open, the dot is the entry's alone (one signal per thing); the name says it either way. */}
            Earlier {'·'} <span key={`${hidden.length}-${fresh}`}><span data-testid="org-thread-count">{hidden.length}</span>{fresh > 0 && !earlierOpen && <EarlierNew n={fresh} />}</span>
          </DisclosureButton>
        </div>
      )}
      {!atTop && earlierRow && earlierOpen && <ol id={earlierId} className="org-thread-boxes is-earlier" data-testid="org-thread-earlier-boxes">{rows(hidden.map((b) => ({ b, earlier: true })))}</ol>}
      {footRow}
    </div>
  </LongAnswersOf.Provider></ReadTogether.Provider></UnpickContext.Provider></ChangePickContext.Provider></HeldProvider></LinesProvider></CardAside.Provider>);
}
