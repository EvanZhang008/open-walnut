/**
 * A thread card's body as a stack of boxes (experiment threads_card_boxes; 2026-12-05, the user's
 * pick of option 1: "different parts must be different cards, boxed, inside the same thread"; "every
 * follow-up has a question I asked and its answer, that is all"). The one body every surface draws
 * with the switch on: the node's own cards (OrgThreads.tsx ThreadCard: the Threads pane, Threads
 * only, a lead's Threads, a task row's card, the card above a chat) and a thread of a task below
 * (PoppedThreadCard.tsx). Which boxes is thread-card-boxes-model.ts.
 *
 * On a light grey ground, oldest first, one box per follow-up of his: his words as the chat's own
 * grey bubble on the right (a click shows that message in the chat, thread-chat-jump.ts), the answer
 * whole under it in the reply box (rich text as the chat draws it), its time, and at the bottom right
 * its own Acknowledge (a real answer he has not acknowledged) and its "..." menu (Show in chat, Split
 * out). No number, no "You asked", no "Follow up" tag, no "Still waiting" row, nothing folded and
 * nothing scrolling inside. Under the boxes one "Earlier · N" row opens the boxes he acknowledged,
 * white, with their menu and no Acknowledge; opening it marks nothing read. A summary a newer one
 * replaced ("<name>'s earlier update") is never inside a box: a box draws his messages, one answer,
 * its keys and its time line only (tests/web/thread-card-box-parts-guard.test.ts). The earlier note
 * a write carried is never a box of its own, read or not: it is one entry behind Earlier, "<name>'s
 * earlier update" with the one unread dot while its summary is unread on an open card (the summary's
 * box reads both), its time line "before <time>"; the folded Earlier row then carries that dot after
 * its count, and the compact card's one line that opens the card whole carries it too (2026-12-06:
 * a thread that holds one thing shows one box; a signal is one plain dot, one per thing).
 *
 * Each box carries what the close motion reads (leave-motion-parts.ts ENTRY_ROWS: `data-entry` and
 * `data-ack-id`, the id its Acknowledge sends), so a box he acknowledges leaves as a card does.
 * Holding words for him are marked seen once the box was in front of him long enough to read them,
 * when it is no longer (thread-seen-write.ts): the same write as their Acknowledge, which they no
 * longer have; never under automation, and a failed write shows him nothing. With threads_holding_ack
 * in force they carry their own Acknowledge instead, and the time line says the work goes on (boxFootOf).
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
 * P1). His press shows them above, the boxes shown keep their place on screen, and his focus goes to
 * the first one loaded (P2). The Description row above the ground is the one the card decided
 * (thread-description.ts cardDescriptionOf, handed in), its box never behind Earlier too. The card above
 * a chat keeps today's look.
 *
 * With threads_compact on, the open boxes a stored compact still names are drawn as ONE box, in the
 * place of the newest of them (ThreadCompactBox.tsx; which boxes: thread-compact-model.ts). The boxes
 * themselves are unchanged: the card's own "Acknowledge n replies" and the stay read them as before.
 */
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import { cardView, readMsFor, type CardView } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { fullTime } from '@/utils/time';
import type { CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import { bubblesOf, CardEarlierOpen, clock } from './thread-card-text';
import { Bubble } from './thread-bubble';
import { sourceOf } from './thread-reply-entries';
import { useOpenerFrom } from './thread-opener-from';
import { HandedTo } from './thread-handed-to';
import { threadAnswerSource, threadOpenerSource, threadSummarySource } from './thread-text-source';
import { CardBoxMenu } from './thread-card-box-menu';
import { showInChat } from './thread-chat-jump';
import { writeSeen, useSeenOnScreen } from './thread-seen-write';
import { useThreadToast } from '@/components/sessions/ThreadPanelToast';
import { useChatBeside } from './thread-chat-beside';
import { installHoverTip } from '@/components/common/hover-tip';
import { LiveRoom, LiveWhen, RowWords } from './card-live-words';
import { liveBoxes } from './card-live-thread';
import { AckStayDrawnContext, useCardGreyed } from './useAckStay';
import { useAckStaysFor } from './ack-stay-store';
import { AtPressRoot, DecisionStayLabel, useBoxStay } from './stay-label';
import { ENTRY_ROWS } from './leave-motion-names';
import { DECISION_BOX } from './ack-stay';
import { withStayPictures } from './thread-box-pictures';
import { STAY_LIVE } from '@/utils/stay-live';
import { heldAboveOf, holdAbove } from './thread-box-held-above';
import { boxFootOf, inputBoxes, openerFirst, boxQuestionName, boxRefOf, boxesInTimeOrder, boxesOfCard, compactCountsOf, compactLineOf, earlierName, earlierNew, cardDraftBox, readByCard, splitItemsOf, timeLineOf, type CardBox, type CardBoxes } from './thread-card-boxes-model';
import { DecisionBox, type DecisionParts } from './thread-decision-box';
import { FollowUp, type OnFollowUp } from './thread-card-answer';
import { boxFieldDrawn, cardDraftKey, carryCardDraft, moveBoxDraftToCard } from './thread-box-draft';
import { subscribeDraft } from '@/utils/drafts';
import { useBoxesInSight } from './thread-card-boxes-sight';
import { CardWriteFailure } from './thread-write-failure';
import { ackAnswersPatch } from './thread-card-ack';
import { ThreadCompactBox } from './ThreadCompactBox';
import { openWithFold } from './thread-compact-model';
import { useThreadCompact } from './useThreadCompact';
import { ConversationWord, useCardNames, useConversations, useStayHeld } from './ConversationStatus';
import { withDescription, type ThreadDescription } from './thread-description';
import { ThreadDescriptionRow } from './thread-description-row';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { scrollerOf, tellKeepers } from '@/hooks/scroll-jump';
import { boxStatusOf } from './conversation-status';
import type { RequestStatus } from '../../../../src/core/org/thread-requests';
import '@/styles/thread-card-boxes.css';

type Box = CardBox<OrgThreadMessage>;

/** Said where he clicked when the chat on screen holds no row of his message (the panel's toast, as useThreadLanding's jump). */
export const CHAT_ROW_GONE_TEXT = "Couldn't find this message in the chat.";

function sourceOfBox(b: Box, t: OrgThread) {
  // The node's earlier update: the card's summary, written by its node.
  if (b.history) return threadSummarySource(t);
  if (b.entry) return sourceOf(b.entry, t);
  if (b.kind === 'opener' && t.opener) return threadOpenerSource(t.opener);
  if (b.exchange?.answer) return threadAnswerSource(b.exchange.answer);
  return threadSummarySource(t);
}

/** The quiet head of a box of the node's own words. */
function labelOf(b: Box, t: OrgThread, name: string, from: string | null): string | null {
  // A summary a newer one replaced (thread-card-boxes-model.ts historyOf); its time line says when it was.
  if (b.history) return `${name}'s earlier update`;
  if (b.kind === 'update') return `${name}'s update`;
  if (b.kind === 'opener' && from) return `${name} opened this · ${from}`;
  return null;
}

/**
 * The boxes' own Follow up fields (threads_box_input): where the words go, and whose session they reach.
 * `drew`: told after each drawing whether any box drew its field (inputBoxes over the boxes as drawn),
 * with `of`, the card's word for the boxes it gave (so a word for boxes gone by is none); `null` once the
 * boxes are gone. The card keeps its own field exactly when none did (OrgThreads.tsx).
 */
export interface BoxFollow { owner: Task | undefined; onFollowUp: NonNullable<OnFollowUp>; of?: string; drew?: (word: { of: string; drew: boolean } | null) => void }

interface BoxProps {
  b: Box; t: OrgThread; name: string; now: number; state: OrgThreadsState; leave: CardLeave; tasks: readonly Task[];
  /** A box he read (behind Earlier, or on a formal thread in its place on the time line): white, no Acknowledge, focusable by script. */
  earlier: boolean; chatSid: string | null;
  /** Its conversation's own status (threads_conversation_status), in its head row; none: no word. */
  status?: RequestStatus | null;
  /** Its own Follow up field, given only to the box that draws the card's one (inputBoxes, applied by its ground); `carry`: that box. */
  follow?: BoxFollow & { carry: boolean };
}

/**
 * A live box's own Follow up field (threads_box_input): the card's composer, slim, its words kept
 * per box (thread-box-draft.ts; the card's one field's words move into its newest box), named by the
 * question it follows. A send names this box (boxRefOf) and reads it as its Acknowledge would
 * (useLeaveCard.ts boxWords). In a greyed box (or card) it stays where it was, on the grey ground, and
 * stays a field he can type and send in (the task owner, 2026-12-18, from the user's words of 12-08:
 * after he acknowledges a card he can still reply to it): the grey is a layer, never inert over it, so
 * it is marked live (utils/stay-live.ts) and the stay's pointer and keyboard rules leave it be. A send
 * from it is a Follow up as on a white box (useAckStay.tsx heard).
 */
function BoxField({ b, t, leave, follow, greyed }: { b: Box; t: OrgThread; leave: CardLeave; follow: BoxFollow & { carry: boolean }; greyed: boolean }) {
  // Before its composer first reads its draft: the card's one field's words, into the newest box.
  useState(() => { if (follow.carry) carryCardDraft(t.id, b.key); return null; });
  // While drawn, the newest box takes the card's words when they come: those another box's field handed on as it went.
  useEffect(() => (follow.carry ? subscribeDraft(cardDraftKey(t.id), () => carryCardDraft(t.id, b.key)) : undefined), [follow.carry, t.id, b.key]);
  // Gone while its card stays (the report flipped under his typing): its words go on to the field that remains.
  // After the commit, so its composer's own last save (ChatInput's unmount flush) is in; a card that went takes nothing.
  const root = useRef<HTMLDivElement>(null);
  // Counted while drawn: a field of this box drawn again (a remount) keeps its words (moveBoxDraftToCard).
  useLayoutEffect(() => boxFieldDrawn(t.id, b.key), [t.id, b.key]);
  useEffect(() => {
    const card = root.current?.closest('[data-testid="org-thread"]');
    return () => { queueMicrotask(() => { if (card?.isConnected) moveBoxDraftToCard(t.id, b.key); }); };
  }, [t.id, b.key]);
  const ref = boxRefOf(b);
  return (
    <div ref={root} className="org-thread-box-field" {...STAY_LIVE} {...(greyed ? { 'data-greyed': '' } : {})}>
      <FollowUp threadId={t.id} title={t.title} owner={follow.owner} box={{ key: b.key, name: boxQuestionName(b) }} held={greyed}
        onSend={(text, images) => leave.boxWords({ re: ref.re, seen: b.ack, key: b.key }, text, () => follow.onFollowUp(t.id, text, images, ref))} />
    </div>
  );
}

/**
 * The decision's box (thread-decision-box.tsx): the card's parts, its description the box's own words
 * when the card gives none, his messages first when the decision answers one of them. Its quiet head
 * "<name> asks" only when nothing else in it says what it decides.
 */
function DecisionRow({ b, t, name, parts, onShow, status }: { b: Box; t: OrgThread; name: string; parts: DecisionParts; onShow: ((m: OrgThreadMessage) => void) | null; status?: RequestStatus | null }) {
  // The card's words for the decision (its held ask's description: the node's summary), else the box's own.
  const own = !parts.description?.trim();
  const words = own ? b.text : parts.description;
  const source = own ? sourceOfBox(b, t) : threadSummarySource(t);
  // Its own words the answer being written (card-live-thread.ts): the stream's, through the one words component.
  const description = words || (own && b.live) ? <RowWords t={t} text={words ?? ''} source={source} live={own && !!b.live} /> : null;
  // On an old card (closed or acknowledged) a message of his that is only the title draws no bubble while the box says more (bubblesOf).
  const leads = bubblesOf(b.messages, t, !!parts.question || !!description);
  const lead = leads.length ? leads.map((m) => <Bubble key={m.id} m={m} t={t} onShow={onShow} />) : null;
  const says = !!parts.question || !!description || !!lead;
  // His choice on it, held greyed for the stay: the box alone (an answer still unread on the card), or the whole card.
  const { attrs } = useBoxStay(t.id, DECISION_BOX);
  return <DecisionBox parts={parts} description={description} lead={lead} label={says ? null : `${name} asks`} {...(status ? { status: <ConversationWord status={status} /> } : {})} stay={{ attrs, label: <DecisionStayLabel threadId={t.id} /> }} />;
}

function CardBoxRow({ b, t, name, now, state, leave, tasks, earlier, chatSid, follow, status }: BoxProps) {
  const ref = useRef<HTMLLIElement>(null);
  const label = labelOf(b, t, name, useOpenerFrom(t.opener));
  const ack = !earlier ? b.ack : null;
  // Its answer is the one being written (card-live-thread.ts): the stream's words, the room of its Acknowledge.
  const live = !!b.live;
  // Acknowledged while the card stays for him (threads_ack_stays): greyed in place until the list's timer.
  const stay = useBoxStay(t.id, ack?.id, ack?.at);
  const cardStay = useCardGreyed(t.id);
  const toast = useThreadToast();
  const beside = useChatBeside();
  // Holding words for him: seen once in front of him for as long as reading them takes (thread-view.ts readMsFor).
  const seen = !earlier && !live ? b.seen : undefined;
  const mark = seen ? { key: `${t.id}\n${seen.id}\n${seen.at}`, value: seen } : null;
  useSeenOnScreen(ref, mark, readMsFor(seen?.text), (v) => {
    void writeSeen(`${t.id}\n${v.id}\n${v.at}`, () => state.update(t.id, ackAnswersPatch([v]), undefined, { quiet: true, ...(t.owner ? { owner: t.owner.task_id } : {}) }), { threadId: t.id, messageId: v.id });
  });
  const show = (m: OrgThreadMessage | undefined) => {
    // The session that answered his messages here, else the card's own.
    if (m && showInChat(b.exchange?.answer?.sid ?? chatSid, m, ref.current)) return;
    toast.show({ text: CHAT_ROW_GONE_TEXT, toastReason: 'failure', ms: 4000 });
  };
  const his = b.messages[b.messages.length - 1];
  // His messages it draws (bubblesOf): its Split menu lists only these, never one not drawn.
  const bubbles = bubblesOf(b.messages, t, !!b.text?.trim() || live);
  const splits = (t.messages.length > 1 || !!t.opener) && !t.closed
    ? splitItemsOf({ messages: [...bubbles] }).map((x) => ({ key: x.id, label: x.label, onSelect: () => void state.split(t.id, x.id) }))
    : [];
  // Behind Earlier a message of his waits for nothing (a plain reaction, a question answered since): its time alone.
  // The carried earlier note has no time of its own: when it was, before the summary it sits under (review round 2 of 2026-12-06, F2).
  const foot = boxFootOf(b, { earlier, state: t.state }, (at) => clock(at, now));
  return (
    <li ref={ref} className={`org-thread-box is-${b.kind}${earlier ? ' is-earlier' : ''}`} {...(earlier ? { tabIndex: -1 } : {})} data-testid="org-thread-entry" data-kind={b.kind} data-entry={b.key} data-at={b.asked ?? b.at ?? undefined} data-ack-id={ack ? b.ackId : undefined} {...(b.seen ? { 'data-seen-pending': '' } : {})} {...stay.attrs}>
      <AtPressRoot scope={ENTRY_ROWS}>
      {(label || status) && (
        <div className="org-thread-box-label" data-testid="org-thread-entry-head">
          {/* Its conversation's status first (threads_conversation_status), then the quiet head of the node's own words. */}
          {status && <ConversationWord status={status} />}
          {label}
          {/* Not read yet (the carried note while its summary is unread): the one unread dot every list uses. */}
          {b.unread && <i className="task-unread-dot org-thread-box-unread" role="img" aria-label="Not read yet" title="Not read yet" data-testid="org-thread-entry-unread" />}
        </div>
      )}
      {/* On an old card a message of his that is only the title the head draws: no bubble while the box says more (bubblesOf). */}
      {bubbles.map((m) => <Bubble key={m.id} m={m} t={t} onShow={beside ? show : null} />)}
      {b.text || live ? <RowWords t={t} text={b.text ?? ''} source={sourceOfBox(b, t)} live={live} /> : null}
      {b.handedTo && <div className="org-thread-box-handed"><HandedTo ids={b.handedTo} tasks={tasks} /></div>}
      {/* Its own Follow up field, above its time line: Tab goes the field, then its Acknowledge and its menu. */}
      {follow && <BoxField b={b} t={t} leave={leave} follow={follow} greyed={stay.on || cardStay} />}
      <div className="org-thread-entry-meta">
        <span className="org-thread-entry-by" title={b.at ? fullTime(b.at) : undefined}>
          <LiveWhen t={t} live={live}>{foot}</LiveWhen>
          {b.shared ? ' · one reply to this and another thread' : ''}
        </span>
        <span className="org-thread-box-end">
          {/* This box's own Acknowledge that did not go, and why (thread-write-failure.tsx). */}
          {ack && !live && <CardWriteFailure failure={leave.failure} box={ack.id} />}
          {stay.label}
          {ack && live && <LiveRoom ack>Acknowledge</LiveRoom>}
          {ack && !live && <button type="button" className="btn btn-sm org-thread-entry-ack" data-testid="org-thread-entry-ack" onClick={() => void leave.patch(ackAnswersPatch([ack]), ack.id)}>Acknowledge</button>}
          {!b.history && !b.part && (beside || splits.length > 0) && <CardBoxMenu label={his ? 'More for this message' : 'More for this update'} onShow={beside ? () => show(his) : null} splits={splits} />}
        </span>
      </div>
      </AtPressRoot>
    </li>
  );
}

const NO_BOXES: CardBoxes<OrgThreadMessage> = { decision: null, open: [], earlier: [] };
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
        : <button type="button" className="btn btn-sm org-thread-entry-ack" data-testid="org-thread-ack" onClick={onAck}>Acknowledge</button>}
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
    const b = boxesOfCard(t, card, shared, decision, now);
    // The answer being written is a typed live box (card-live-thread.ts), never its build words.
    return liveBoxes(cardReads ? readByCard(b) : b);
  }, [t, card, shared, decision, now, cardReads]);
}

interface CardBoxesProps {
  t: OrgThread;
  /** The card's boxes (useCardBoxes). */
  boxes: CardBoxes<OrgThreadMessage>;
  name: string; now: number; state: OrgThreadsState; leave: CardLeave;
  tasks?: readonly Task[];
  /** The decision box's parts (thread-decision-box.tsx): its question, description, choices and own field. */
  decision?: DecisionParts;
  /** Drawn compact (the card above a chat): the newest box, and a line that opens the card whole (compactLineOf). */
  compact?: { onShowAll: () => void };
  /** The session his messages went to, where Show in chat looks first. */
  chatSid?: string | null;
  /** The card's one Follow up field drawn in a box (threads_box_input): the newest live one; none beside a decision box (inputBoxes). */
  follow?: BoxFollow;
  /** Drawn in a Threads list (OrgThreads.tsx `inList`): his press on its decision holds the boxes above the box he pressed in (thread-box-held-above.ts). */
  holds?: boolean;
  /** For a stored compact (threads_compact, useThreadCompact.ts): the task that keeps this thread, which the card's menu calls the server with. */
  node?: string;
  /**
   * The card's Description (thread-description.ts cardDescriptionOf), decided once by the card, which
   * hands its words to its head too (so its TLDR is none of its sentences); drawn on a formal thread only.
   */
  description: ThreadDescription | null;
  /**
   * The card waits on his decision, as the card itself says it: the one value its own "Acknowledge n
   * replies" reads too (CardAckAll.tsx), so a combined box knows whether that key is drawn. Never
   * worked out here from the boxes: a card may wait on his decision with no decision box.
   */
  decides: boolean;
}

/** A card's boxes on their grey ground. */
export function ThreadCardBoxes(props: CardBoxesProps) {
  return <BoxesGround {...props} />;
}

function BoxesGround({ t, boxes: given, description: described, name, now, state, leave, tasks = [], decision: parts, compact, chatSid = null, follow, holds = false, node, decides }: CardBoxesProps) {
  const earlierId = useId();
  const groundRef = useRef<HTMLDivElement>(null);
  // The bubble's "Show this message in the chat" is the app's own hover tip (data-hover-tip).
  useEffect(installHoverTip, []);
  // Opened for one look: a card drawn again starts with them folded (as the conversation's fold). Kept by
  // the card when it draws a head (CardEarlierOpen: its head line counts them only while they show).
  const own = useState(false);
  const [earlierOpen, setEarlierOpen] = useContext(CardEarlierOpen) ?? own;
  // A formal thread (threads_conversation_status; the card above a chat keeps its one bounded room as
  // before): the Description row the card decided above the conversations, folded, a read box saying its
  // words out of Earlier (thread-description.ts withDescription), and Earlier at the conversations' top as the chat's Load earlier.
  const formal = useCardNames() && !compact;
  const { description, boxes } = useMemo(() => (formal ? withDescription(given, described) : { description: null, boxes: given }), [formal, given, described]);
  // Loading earlier ones above keeps what he reads where it was (WebKit has no scroll anchoring, and
  // the list's keeper holds whole cards, not a box inside one): the first open box's top is read at
  // his press, and the list's scroller moves by its drift: a scroll of his own press, so the keeper is
  // told first (tellKeepers: it lets go and picks again at this scroll) and the write is marked. Told
  // after it instead (tellKeepersMoved), the keeper held the card too and the boxes moved twice the
  // drift (2026-12-18, measured: 355 px). The button he pressed is gone then: his focus goes to the
  // first box loaded, never to the page (review r1, P2), without a scroll of its own.
  const keep = useRef<{ el: HTMLElement | null; top: number } | null>(null);
  const loadEarlier = () => {
    const el = groundRef.current?.querySelector<HTMLElement>(':scope > ol.org-thread-boxes:not(.is-earlier)') ?? null;
    keep.current = { el, top: el?.getBoundingClientRect().top ?? 0 };
    setEarlierOpen(true);
  };
  useLayoutEffect(() => {
    const k = keep.current;
    keep.current = null;
    if (!k) return;
    if (k.el?.isConnected) {
      const drift = k.el.getBoundingClientRect().top - k.top;
      const box = scrollerOf(k.el);
      if (box && Math.abs(drift) >= 0.5) { tellKeepers(box); markProgrammaticScroll(box); box.scrollTop += drift; }
    }
    groundRef.current?.querySelector<HTMLElement>(':scope > ol.org-thread-boxes.is-earlier > li')?.focus({ preventScroll: true });
  }, [earlierOpen]);
  // A box he acknowledged, filed anew since, stays greyed as he saw it beside its new words (thread-box-pictures.ts).
  const stay = useAckStaysFor(t.id).stays.get(t.id);
  const decided = !!boxes.decision;
  const pictured = useMemo(() => withStayPictures(boxes.open, stay, () => boxesOfCard(stay!.row, cardView(stay!.row, NO_SHARED, { reply: true }), NO_SHARED, decided, now).open), [boxes.open, stay, decided, now]);
  // The replies a stored compact names are one box in the place of the newest of them (threads_compact): the others are drawn inside it.
  const fold = useThreadCompact(t, pictured, { ground: groundRef, ...(node ? { node } : {}) });
  const boxed = useMemo(() => openWithFold(pictured, fold), [pictured, fold]);
  // Compact: the newest box alone, the others counted (the replies inside a combined box are no boxes of their own).
  const newestOnly = !!compact && boxes.open.length - (pictured.length - boxed.length) > 1;
  const open = newestOnly ? boxed.slice(-1) : boxed;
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
  const beside = useChatBeside();
  const toast = useThreadToast();
  // Each box's conversation status (threads_conversation_status): none with the switch off or no request data.
  const conv = useConversations(t);
  const statusOf = (b: Box) => (conv ? boxStatusOf(conv, b) : null);
  const showHis = (m: OrgThreadMessage) => { if (!showInChat(chatSid, m, groundRef.current)) toast.show({ text: CHAT_ROW_GONE_TEXT, toastReason: 'failure', ms: 4000 }); };
  const row = (b: Box, earlier = false) => (b.kind === 'decision'
    ? <DecisionRow key={b.key} b={b} t={t} name={name} parts={parts ?? {}} onShow={beside ? showHis : null} status={statusOf(b)} />
    : fold && !earlier && !b.part && b.key === fold.key ? (
    <ThreadCompactBox key={b.key} fold={fold} t={t} name={name} now={now} leave={leave} tasks={tasks} card={{ boxes, compact: !!compact, decides }} words={(x, text) => <RowWords t={t} text={text} source={sourceOfBox(x, t)} />} onShow={beside ? showHis : null}
      {...(follow && !earlier && fields.has(b.key) ? { field: (greyed: boolean) => <BoxField b={b} t={t} leave={leave} follow={{ ...follow, carry: b.key === newestField }} greyed={greyed} /> } : {})} />
  ) : (
    <CardBoxRow key={b.key} b={b} t={t} name={name} now={now} state={state} leave={leave} tasks={tasks} earlier={earlier} chatSid={chatSid} status={statusOf(b)}
      {...(follow && !earlier && fields.has(b.key) ? { follow: { ...follow, carry: b.key === newestField } } : {})} />
  ));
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
  const drawn = holdAbove(inTime, holds && !compact ? heldAboveOf(stay, inTime, lastDrawn.current, decision?.key) : null);
  lastDrawn.current = drawn;
  // The box that draws the card's one field: the one rule (inputBoxes) over the boxes as drawn, so the
  // card is told exactly what is on the screen. On a card with a decision box none does: the decision's
  // own field is the card's one (2026-12-19), and its words go there (C3).
  const fieldBoxes = follow ? inputBoxes({ decision, open: drawn }) : [];
  const fields = new Set(fieldBoxes.map((b) => b.key));
  const newestField = follow ? cardDraftBox({ decision: boxes.decision, open: fieldBoxes }) : null;
  const drew = follow?.drew;
  const of = follow?.of ?? '';
  // The decision box's own field counts as the boxes' field: the card then draws none of its own.
  const any = fields.size > 0 || (!!decision && !!parts?.controls);
  useLayoutEffect(() => { drew?.({ of, drew: any }); }, [drew, of, any]);
  useLayoutEffect(() => (drew ? () => drew(null) : undefined), [drew]);
  // A formal thread: ONE time line (timeLineOf), only its read boxes older than every box shown behind
  // Load earlier; elsewhere every read box is behind Earlier, under the drawn ones.
  const { hidden, shown } = formal ? timeLineOf(drawn, boxes.earlier) : { hidden: boxes.earlier, shown: drawn.map((b) => ({ b, earlier: false })) };
  // What Earlier holds that he has not read (the carried earlier note while its summary is unread).
  const fresh = earlierNew({ earlier: hidden });
  // A formal thread's Load earlier sits above the box he pressed: while his stay holds the card it is
  // drawn only if it was at his press (useStayHeld). What his press read is behind it now (the old words
  // of a box the stay draws greyed as he saw them), and a row coming in would push that box down
  // (2026-12-18: 32 px on the leave-stay walks 1, 2 and 5). The stay ends: the row as the line says.
  const topRowAtPress = useStayHeld(t.id, hidden.length > 0);
  const earlierRow = hidden.length > 0 && !compact && (!formal || topRowAtPress);
  // Compact: no Earlier row; one line that opens the card whole counts the other boxes and carries the dot.
  const line = compact ? compactLineOf(counts.others, counts.earlier, fresh) : null;
  const descriptionRow = description ? <ThreadDescriptionRow threadId={t.id} description={description} source={threadSummarySource(t)} /> : null;
  if (!drawn.length && !boxes.earlier.length) return descriptionRow;
  return (<>
    {descriptionRow}
    <div ref={groundRef} className={decision ? 'org-thread-boxes-ground has-decision' : 'org-thread-boxes-ground'} data-testid="org-thread-boxes" {...(formal ? { 'data-formal': '' } : {})}>
      {/* Load earlier at the top while earlier ones are hidden (the chat's words), the card's own fold control, its count and unread dot as the Earlier row's; gone once they show. */}
      {formal && earlierRow && !earlierOpen && (
        <div className="org-thread-boxes-earlier-row is-top">
          <DisclosureButton expanded={false} className="org-thread-toggle" data-testid="org-thread-history" aria-controls={earlierId} aria-label={earlierName(hidden.length, fresh)} onClick={loadEarlier}>
            Load earlier {'\u00b7'} <span key={`${hidden.length}-${fresh}`}><span data-testid="org-thread-count">{hidden.length}</span>{fresh > 0 && <i className="task-unread-dot org-thread-earlier-unread" aria-hidden="true" data-testid="org-thread-earlier-unread" />}</span>
          </DisclosureButton>
        </div>
      )}
      {/* On a formal thread the earlier ones show above the rest of the line (oldest at the top); else under the Earlier row. */}
      {formal && earlierRow && earlierOpen && <ol id={earlierId} className="org-thread-boxes is-earlier" data-testid="org-thread-earlier-boxes">{hidden.map((b) => row(b, true))}</ol>}
      {line && (
        <DisclosureButton expanded={false} className="org-thread-toggle" data-testid="org-thread-earlier-answers" title="Open the card whole, every answer in asking order" aria-label={line.label} onClick={compact!.onShowAll}>
          {line.text}{line.dot && <i className="task-unread-dot org-thread-earlier-unread" aria-hidden="true" data-testid="org-thread-earlier-unread" />}
        </DisclosureButton>
      )}
      <ol className="org-thread-boxes">
        {shown.map(({ b, earlier }) => row(b, earlier))}
      </ol>
      {/* Its count is a row of its own per number (key): what his own Acknowledge changes in it is a row
          drawn and one taken away, which the close motion holds until his copy leaves the flow (leave-own-rows.ts). */}
      {!formal && earlierRow && (
        <div className="org-thread-boxes-earlier-row">
          <DisclosureButton expanded={earlierOpen} className="org-thread-toggle" data-testid="org-thread-history" aria-controls={earlierId} aria-label={earlierName(boxes.earlier.length, fresh)} onClick={() => setEarlierOpen(!earlierOpen)}>
            {/* The count and its unread dot are one row per pair of numbers: his Acknowledge takes the old one away whole.
                Open, the dot is the entry's alone (one signal per thing); the name says it either way. */}
            Earlier {'·'} <span key={`${boxes.earlier.length}-${fresh}`}><span data-testid="org-thread-count">{boxes.earlier.length}</span>{fresh > 0 && !earlierOpen && <i className="task-unread-dot org-thread-earlier-unread" aria-hidden="true" data-testid="org-thread-earlier-unread" />}</span>
          </DisclosureButton>
        </div>
      )}
      {!formal && earlierRow && earlierOpen && <ol id={earlierId} className="org-thread-boxes is-earlier" data-testid="org-thread-earlier-boxes">{openerFirst(boxes.earlier).map((b) => row(b, true))}</ol>}
    </div>
  </>);
}
