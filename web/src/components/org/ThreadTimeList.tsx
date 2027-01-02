/**
 * The Time view's own parts (experiment threads_time_view; thread-time-model.ts says what it shows):
 * the conversations' list. By thread needs no list of its own: it is the list's cards in one plain
 * order (OrgThreads.tsx). The switch of the two is in the bar row (thread-cards-tree.tsx).
 *
 * A conversation is drawn by the card's own parts: its box (ThreadCardBoxes, given that one box), its
 * decision (ThreadDecisionOnly), his words (Bubble). So its Reply, its Acknowledge with its Undo and
 * its choices are the card's, and what he does here shows on the card. One with nothing for him is a
 * grey line; the ones he opens are open for this visit only. The ones that have nothing for him as he comes are
 * under one line at the end (time-for-him.ts).
 *
 * Nothing he looks at moves, at the very top too: a new conversation goes in above (`placed`), the list's
 * own keeper holds the item he looks at (useThreadsHold.ts), and one red dot at the top says there is
 * something new he has not had in view. What he sends himself shows at once where he wrote it, and is an
 * item of its own once there is more on it.
 */
import { useReplacedLaterIn } from './replaced-words-later';
import { NewsLaterOf, newsPlaceOf, useNewsLaterIn } from './useNewsLater';
import { LongAnswersOf, useLongAnswers } from './long-answer';
import { NewsKey } from './thread-light-news';
import { Fragment, memo, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import { decidesHere, snoozedNow } from '@open-walnut/thread-view';
import { backingNode, threadGroupOf, type ThreadGroup } from '@open-walnut/thread-groups';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { CardBox } from './thread-card-boxes-model';
import { DisclosureButton } from '@/components/controls';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { useHeldState } from '@/hooks/held-state';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useExperimental } from '@/hooks/useExperimental';
import { resolveTaskSessionId } from '@/utils/session-status';
import { fullTime, timeAgo } from '@/utils/time';
import { countRenderOf } from '@/utils/render-count';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { keepAt, placeInList, type Place } from '@/hooks/scroll-jump';
import { FOCUS_MARK_MS, THREAD_ITEM, bringUnderBar } from './thread-focus';
import { ThreadSweepFoot, sweepFrameAttrs } from './thread-sweep-frame';
import { COVER_LIST_PROPS } from './leave-motion-names';
import { Bubble } from './thread-bubble';
import { standingIn } from './decision-answer';
import { boxHoldsUnread } from './request-pieces';
import { ThreadDecisionOnly, decidesAs, decisionOf } from './ThreadDecisionOnly';
import { DECISION_BOX, answersDecision, boxGreyed, cardGreyed, type AckStays } from './ack-stay';
import { asksAnew } from './thread-decided';
import { useKeysBelow } from './keys-below';
import { LIGHT_CARD, useLightCard } from './light-card';
import { useAckStaysNow, useAckStaysOf } from './ack-stay-store';
import { useAtWork } from './at-work-hooks';
import { BoxAloneContext } from './stay-label';
import { onClearAll, onMinuteOver } from './ack-stay-release';
import { onLeaving } from './fold-as-he-leaves';
import { MIC_AT_WORK } from './stay-writing';
import { heldAgain } from './drawn-open';
import { FOLDS_BY_ITSELF, HeldProvider, doneOpen, useCameBack, useHeld, useStandsDone } from './request-folds';
import { AckStayDrawnContext } from './useAckStay';
import { WordsAtEnd, sendsFrom, type BoxReplyTo } from './thread-box-reply';
import { decisionOf as askedOf, firstWords } from './card-field-target';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { cardDraftKey, goneWords, leftReplies, strayWords, wroteAnswer } from './thread-box-draft';
import { asAsked, askedNow, besideBox, gaveTo, questionNameOf } from './kept-question';
import { DecisionAloneContext } from './card-field-slot';
import { boxComes, restsWith } from './waits-on';
import { NewsDot, atListTop, listToTop, useNews } from './thread-news';
import { placeInView } from './thread-fold';
import { ThreadCardId, useLeaveCard } from './useLeaveCard';
import { boxesIn, byConversation, placed, requestOf, restOf, withBoxes, withAnswered, withPicks, withoutStanding, type CardFacts, type Conversation, type Placed, type Stood } from './thread-time-model';
import { quietTitle } from '@/components/approvals/thread-approvals';
import { filedAs, type SentInPlace } from './sent-in-place';
import { LIGHT_RESTS, LIGHT_REST_WORDS, restWords, useForHim } from './time-for-him';
import { HandledLine, firstRows, handledRows, heldIn, isHandled, wroteIn, type Row } from './time-handled';
import { LightFrom, LightLine, useLightConversation, type FieldHere } from './thread-light-conversation';
import { needsHimIn, timeNeeds, useSayNeeds, type TimeNeeds } from './time-needs';
import type { OrgThreadsState } from './useOrgThreads';
import type { OnFollowUp } from './thread-follow-up-send';
import '@/styles/thread-time.css';
import '@/styles/thread-light-time.css';

/** How many are drawn first, and how many more each time their end comes near. */
const STEP = 20;
/** The end is near: this far under the view (px). */
const NEAR = 800;
/** More words than any line holds: the line cuts them itself. */
const WORDS = 40;
const ITEM = '[data-testid="thread-time-item"]';
const NONE: readonly Stood[] = [];

/** What an item that is no card of a task below is handed for `whole`: it asks for none. */
const NO_CARD = (): null => null;
const itemId = (c: Conversation): string => c.id;
/** `ids` but those `gone` names; the very same set when it names none of them, so holding it again draws nothing. */
const without = (ids: ReadonlySet<string>, gone: (id: string) => boolean): ReadonlySet<string> => {
  const left = [...ids].filter((id) => !gone(id));
  return left.length === ids.size ? ids : new Set(left);
};
/** The List's own group of a thread, by its one reader; asked once a thread. Made here, so what it keeps is these values and no draw of the list. */
const groupReader = (now: number, atWork: ReturnType<typeof useAtWork>, node: ReturnType<typeof backingNode>, shared: ReadonlySet<string>): (t: OrgThread) => ThreadGroup => {
  const by = new Map<OrgThread, ThreadGroup>();
  return (t) => by.get(t) ?? by.set(t, threadGroupOf(t, true, now, atWork, node, shared)).get(t)!;
};
const asksHere = (t: OrgThread): boolean => decidesHere(asAsked(t));
/** He wrote words for a question the thread asks no more, and has not sent them: its first item shows them, so it is no line and under none. */
const leftWords = (t: OrgThread): boolean => {
  if (leftReplies(t.id).length) return true;
  if (!wroteAnswer(t.id)) return false;
  const asked = askedNow(t, asksHere(t)).map(askedOf);
  return goneWords(t.id, asked).length > 0 || strayWords(t.id, asked).length > 0;
};

interface ItemProps {
  /** `kept`: it was drawn whole before he was done with it, so it stays whole, greyed (keptOf). */
  c: Conversation; open: boolean; kept: boolean; onOpen: (id: string, open: boolean) => void;
  owner: Task | undefined; shared: ReadonlySet<string>; state: OrgThreadsState; onFollowUp: OnFollowUp | undefined;
  tasks: readonly Task[]; now: number; toCard: (t: OrgThread, from?: { id: string; key: Element | null }) => void;
  /** What he sent from an item of `thread` stands where he wrote it (`on`), or no longer. */
  onStood: (thread: string, s: SentInPlace, on: boolean) => void;
}
/** The lighter card's: whether its thread's one field is in this one (thread-light-reply.tsx). */
interface FieldProps { /** Behind its thread's one line of handled ones, which names the thread. */ behind?: boolean; fieldAt: string | undefined; onField: (thread: string, id: string | null) => void; /** It shows the words he began for the thread. */ begins: boolean; wrote: boolean }

/** What a read one says on its line: its Request's title; in one with none, what he said, or the reply to nothing of his. */
function ReadLine({ c, onOpen, now }: Pick<ItemProps, 'c' | 'onOpen' | 'now'>) {
  const b = boxesIn(c)[0];
  const words = c.title ?? (b?.messages[0]?.text || b?.text);
  return (
    <DisclosureButton expanded={false} block className="thread-time-line" data-testid="thread-time-line" onClick={() => onOpen(c.id, true)}
      trailing={<span className="thread-time-when" title={fullTime(c.at)}>{timeAgo(c.at, { now })}</span>}>
      <span className="thread-time-line-name">{c.t.title}</span>
      {words && firstWords(words, WORDS) !== firstWords(c.t.title, WORDS) && <span className="thread-time-line-words">{firstWords(words, WORDS)}</span>}
    </DisclosureButton>
  );
}

function OpenItem({ c, onOpen, owner, shared, state, onFollowUp, tasks, now, toCard, onStood, kept, greyed, first, fieldAt, onField, begins, wrote }: ItemProps & FieldProps & { greyed: boolean; first: boolean }) {
  const { t } = c, answers = useLongAnswers(t, false);
  const b = c.b!;
  const leave = useLeaveCard(state, t.id);
  const inputOn = useExperimental('threads_box_input') && !!onFollowUp;
  // On a closed thread too: his words there open it again and read the message he wrote them on (box-reply-ref.ts).
  const reply: BoxReplyTo | null = inputOn ? { owner, stays: true, stood: (s, on) => onStood(t.id, s, on), ...sendsFrom(leave, t, (text, images, box, press) => onFollowUp!(t.id, text, images, box, undefined, undefined, press)) } : null;
  // Every box of its Request, drawn as the card draws one; a read one waits for nothing: its time alone at its foot.
  const boxes = useMemo(() => ({ decision: null, open: boxesIn(c).filter((x) => x.kind !== 'decision').map((x) => (c.read ? { ...x, waits: false as const } : x)), earlier: [] }), [c]);
  // A decision stands in its Request, also where that holds nothing else; one of no Request stands by itself. All else is drawn
  // the one way, with a question in it or none: one that comes, or goes, keeps the field he writes in (question-seats.ts).
  const asked = b.kind === 'decision', inRequest = useMemo(() => !asked || !!c.run || !!requestOf(c), [asked, c]);
  // One kept whole folds by its Clear all, and by this once that is gone.
  const folds = kept ? c.read && !greyed : c.read || greyed;
  const light = useLightCard(), asks = asked && asksHere(t) && !c.past && !c.read;
  const field: FieldHere = { open: fieldAt === c.id, onOpen: (on) => onField(t.id, on ? c.id : null), begins, wrote };
  const lighter = useLightConversation({ c, boxes, owner, leave, now, onFollowUp, reply, field, decides: asks }), foot = light ? lighter.foot : undefined;
  return (<LongAnswersOf.Provider value={answers}>
    {light ? <LightFrom c={c} state={state} owner={owner} now={now} leave={leave} greyed={greyed} onCard={(key) => toCard(t, { id: c.id, key: key.closest(ITEM) })} onFold={folds ? () => onOpen(c.id, false) : null} reply={lighter.openReply} />
    : <div className="thread-time-head" data-fit-header="" data-fit-top="">
      {/* Red, as the status under it says (ThreadState.tsx). */}
      {needsHimIn(c, greyed) && <i className="task-unread-dot" aria-hidden="true" title="Not read yet" data-testid="thread-time-unread" />}
      {folds && <DisclosureButton expanded className="thread-time-fold" data-testid="thread-time-fold" aria-label="Show less" title="Show less" onClick={() => onOpen(c.id, false)} />}
      <span className="thread-time-name wn-title" data-fit-title=""><button type="button" className="btn btn-link btn-link-title" data-testid="thread-time-card" title="Go to its card in the list" onClick={(e) => toCard(t, { id: c.id, key: e.currentTarget.closest(ITEM) })}>{t.title}</button></span>
      <NewsKey thread={t.id} />
      <span className="thread-time-when" data-fit-sub="" title={fullTime(c.at)}>{timeAgo(c.at, { now })}</span>
    </div>}
    {!inRequest && standingIn(b).map((m) => <Bubble key={m.id} m={m} t={t} onShow={null} />)}
    <DecisionAloneContext.Provider value={true}><ThreadDecisionOnly t={t} owner={owner} shared={shared} state={state} onFollowUp={onFollowUp!} now={now} tasks={tasks} said="" answered={c.past || c.read} reply={reply} {...(inRequest ? { beside: boxes.open } : {})} {...(foot ? { foot } : {})} {...(asked ? {} : { asksNone: true, ...(owner ? { chatSid: resolveTaskSessionId(owner) } : {}) })} /></DecisionAloneContext.Provider>
    {first && <WordsAtEnd t={t} asks={asksHere(t)} boxes={null} to={reply} />}
  </LongAnswersOf.Provider>);
}

/**
 * The Acknowledge he pressed on one that is read by it now, while the list holds his press: its box has none any more, and
 * drawn with none it was taken for words filed anew since, his words and the answer twice in it (2026-12-25, 127 px taller
 * at his press). None on words that came after what he saw.
 */
export function pressedAck(m: AckStays, c: Conversation, b: CardBox<OrgThreadMessage> | null = c.b): { id: string; at: string } | undefined {
  const s = m.stays.get(c.t.id);
  if (!b || b.ack || b.kind === 'decision' || !s || s.whole) return undefined;
  for (const id of [b.ackId, ...b.messages.map((x) => x.id)]) {
    const at = s.boxes.has(id) ? s.seen?.get(id) : undefined;
    if (at !== undefined && at >= b.at) return { id, at };
  }
  return undefined;
}

/** Greyed at his press, its Undo on it: read already, though drawn as it stood. One that asks him another thing since is not: only what he answered is grey in it. */
export const greyedIn = (m: AckStays, c: Conversation): boolean => !!c.b && (cardGreyed(m, c.t.id) || (c.b.kind === 'decision' ? boxGreyed(m, c.t.id, DECISION_BOX) && !asksAnew(m.stays.get(c.t.id), c.t) && !asksBeside(m, c) && boxesIn(c).every((b) => b.kind === 'decision' || !boxHoldsUnread(c.t, b, (k) => boxGreyed(m, c.t.id, k.id, k.at))) : pressedAll(m, c) && !asksBeside(m, c)));
/** An older question stands open in it beside the one he answered: he answered the newer first, and that one is his still. */
function asksBeside(m: AckStays, c: Conversation): boolean {
  const row = m.stays.get(c.t.id)?.row, own = row ? besideBox(row, true).filter(({ r }) => !gaveTo(row, r) && !gaveTo(c.t, r)) : [];
  return own.length > 0 && boxesIn(c).some((b) => own.some(({ r, under }) => b.messages.some((x) => x.id === under) || [b, ...(b.more ?? [])].some((x) => x.askOf === questionNameOf(r))));
}
/** Every box of it he pressed, with no message in it still his (the box's mark is the name of one of them), and none of the rest waits: a sentence of his with no reply yet leaves its Request open. */
function pressedAll(m: AckStays, c: Conversation): boolean {
  const boxes = boxesIn(c), did = (b: CardBox<OrgThreadMessage>): boolean => { const a = b.ack ?? pressedAck(m, c, b); return boxGreyed(m, c.t.id, a?.id, a?.at) && !boxHoldsUnread(c.t, b, (k) => boxGreyed(m, c.t.id, k.id, k.at)); };
  return boxes.some(did) && boxes.every((b) => did(b) || (!b.ack && b.waits === false) || (!b.ack && b.kind !== 'waiting'));
}

/** One he is through with is a line, but while it is what he had in front of him. */
const isLine = (c: Conversation, at: { light: boolean; greyed: boolean; open: boolean; kept: boolean; first: boolean }): boolean => (c.read || at.greyed) && !at.open && !at.kept && !(at.first && leftWords(c.t)) && !wroteIn(c, at.first);

/** One conversation as this list and the Card view (OneCardView.tsx) draw it. */
export const TimeItem = memo(function TimeItem(p: ItemProps & FieldProps & { whole: (t: OrgThread) => ReactNode; /** Open by no press of his on its line (the Card view): what is handled in it stands as one line, till he opens that. */ folds?: boolean; /** A jump to its thread goes to this one of its conversations. */ first: boolean }) {
  countRenderOf('TimeItem', p.c.id);
  const { open } = p, came = useHeld(), its = useRef({ held: came, line: false });
  const pressed = useAckStaysOf((m) => boxesIn(p.c).map((b) => { const a = pressedAck(m, p.c, b); return a ? `${a.id} ${a.at}` : ''; }).join('\n'));
  const c = useMemo((): Conversation => {
    const acks = pressed.split('\n'), boxes = boxesIn(p.c);
    return (p.c.b && withBoxes(p.c, (b) => { const [id, at] = acks[boxes.indexOf(b)]?.split(' ') ?? []; return id && at ? { ...b, ack: { id, at } } : b; })) || p.c;
  }, [p.c, pressed]);
  const sweeps = useExperimental('threads_sweep');
  const light = useLightCard();
  // What its menu says of a call is kept by this item (useThreadCompact.ts), as by a card.
  const cardId = useId();
  const greyed = useAckStaysOf((m) => greyedIn(m, c));
  const line = !!c.b && isLine(c, { light, greyed, open, kept: p.kept, first: p.first }), doneStands = !!c.b && !line && (c.read || greyed) && (open || p.kept) && !wroteIn(c, p.first);
  useStandsDone(doneStands);
  // Whole again after it was its line, it is drawn anew: by what the drawing before put in a line, a sentence of his that waits stood in none.
  if (!line && its.current.line) its.current.held = heldAgain();
  its.current.line = line;
  const { held } = its.current;
  held.opened = open && !p.folds;
  useCameBack(held);
  // A thread of a task below is its one card, as in the List.
  if (!c.b) return <>{p.whole(c.t)}</>;
  return (
    <li {...doneOpen(doneStands)} className={`thread-time-item${c.read ? ' is-read' : ''}${line ? ' is-line' : greyed || c.read ? ' is-greyed' : ''}${open && !line ? ' is-open' : ''}${light && !line ? ` ${LIGHT_CARD}` : ''}`} data-testid="thread-time-item" data-thread-id={c.t.id} data-group={c.id} data-kind={c.b.kind} {...(p.first ? { [THREAD_ITEM]: '' } : {})} {...sweepFrameAttrs(sweeps && !line)}>
      {line && light ? <LightLine c={c} behind={p.behind} now={p.now} onOpen={() => p.onOpen(c.id, true)} /> : line ? <ReadLine c={c} onOpen={p.onOpen} now={p.now} /> : <BoxAloneContext.Provider value={true}><HeldProvider value={held}><AckStayDrawnContext.Provider value={null}><ThreadCardId.Provider value={cardId}><OpenItem {...p} c={c} greyed={greyed} /></ThreadCardId.Provider></AckStayDrawnContext.Provider></HeldProvider></BoxAloneContext.Provider>}
      <ThreadSweepFoot on={sweeps && !line} />
    </li>
  );
});

/**
 * What was drawn whole (`whole`) stays whole while he is on the page, whoever read it and however long ago (a card's own
 * rule: drawn-open.ts): folded, it moved what he reads, out of his sight too (2026-12-29). It is a line at his Clear all,
 * as he leaves the page, or the next time he comes, opened by him or not (FOLDS_BY_ITSELF). Says whether `c` is one such.
 */
const keptOf = (whole: ReadonlySet<string>, c: Conversation): boolean => whole.has(c.id);

/** The conversation of each thread that a jump to it goes to: its decision, else its newest unread one, else its newest. One he is done with (`done`: greyed at his press, drawn as it stood) waits for nothing. */
function firstsOf(list: readonly Conversation[], done: ReadonlySet<string>): ReadonlyMap<string, Conversation> {
  const rank = (c: Conversation) => (c.read || c.rests || done.has(c.id) ? 0 : c.b?.kind === 'decision' ? 2 : c.his ? 0 : 1);
  const out = new Map<string, Conversation>();
  for (const c of list) { const had = out.get(c.t.id); if (!had || rank(c) > rank(had)) out.set(c.t.id, c); }
  return out;
}

/** All that `c` still waits for was handed to tasks that rest, so its Request says no WIP (waits-on.ts) and neither does the line it goes under. */
const handedAway = (c: Conversation, tasks: Parameters<typeof restsWith>[1]): boolean => { const all = boxesIn(c); return all.some((b) => !!b.handedTo && restsWith(b.handedTo, tasks)) && !all.some(boxComes(c.t, tasks)); };
export interface TimeListHandle { /** Brings a thread's conversation `stop`, else its newest for him, into view; false: it has none here. */ show: (threadId: string, stop?: string) => boolean }

/** What the model asks of a card here. */
export const factsOf = (a: Parameters<typeof decisionOf>[1], everyAck: boolean, once: boolean, status: boolean, aside: boolean): CardFacts => ({ everyAck, once, status, aside, decision: (t) => { const d = decisionOf(t, a); return { stored: d.stored, decides: decidesAs(d.kind) }; } });

export function ConversationList({ threads: given, root, handle, from, name, waiting, onNeeds, ...item }: Omit<ItemProps, 'c' | 'open' | 'kept' | 'onOpen' | 'onStood'> & {
  threads: readonly OrgThread[]; root: RefObject<HTMLElement | null>; handle: Ref<TimeListHandle>; /** The conversation he read as the list left the page: drawn to at once when it is back. */ from?: string; /** Which list this is: its node, and what of it he picked to see. */ name: string; /** Approvals waiting on its threads. */ waiting: number; /** Told which of them need him: the number over the list. */ onNeeds: (n: TimeNeeds | null) => void; whole: (t: OrgThread) => ReactNode;
}) {
  const { shared, now, owner } = item, joined = useLightCard();
  // One function for every draw of the list, which makes its own anew each time: an item handed that one was drawn at each, twice a swipe of his finger.
  const toCard = useLeanCallback(item.toCard, []);
  // What comes to an item he has in sight waits behind its "1 new" (useNewsLater.ts).
  const { threads, news: later } = useNewsLaterIn(useReplacedLaterIn(given), joined);
  // The read ones he opened, this visit only.
  const [opened, openedNow, setOpened] = useHeldState<ReadonlySet<string>>(() => new Set());
  // The conversations of each line of handled ones he opened, this visit only.
  const [spread, spreadNow, setSpread] = useHeldState<ReadonlySet<string>>(() => new Set());
  // Rises as the order is made by the time again.
  const [turn, setTurn] = useState(0);
  // Each thread's conversations, made again only for a thread that changed (new facts start them afresh).
  const oneCard = useExperimental('threads_one_card');
  const askThreads = useExperimental('ask_threads');
  const everyAck = useExperimental('threads_ack_every_card');
  const status = useExperimental('threads_conversation_status');
  const once = useExperimental('threads_request_response');
  const facts = useMemo(() => factsOf({ owner, shared, oneCard, askThreads }, everyAck, once, status, joined), [everyAck, once, status, joined, owner, shared, oneCard, askThreads]);
  const made = useMemo(() => new WeakMap<OrgThread, Conversation[]>(), [facts]); // eslint-disable-line react-hooks/exhaustive-deps -- the facts they were made with
  const staysNow = useAckStaysNow();
  // Those he answered here stay where he answered them while the list holds his press; `holds`: which presses those are, so his Clear all takes them at once.
  const answered = useRef(new Map<string, Conversation>());
  const beside = useRef(new Set<string>());
  const keepsAnswered = useKeysBelow();
  const holds = useAckStaysOf((m) => (keepsAnswered ? [...m.stays].filter(([id, s]) => answersDecision(s) || [...answered.current.values()].some((c) => c.t.id === id)).map(([id]) => id).join(' ') : ''));
  // The order he has in front of him: made by the time as the list comes, and held while he is in it.
  const was = useRef<Placed | null>(null);
  // What he sent stands where he wrote it, and nothing scrolls or comes in under it for it (2026-12-24: an item of its own right
  // under dropped what he read next by 199 px, and by 54 px more at its reply).
  const [stood, setStood] = useState<readonly Stood[]>(NONE);
  // All he sent from an item since the order was made: they stay in his sight once they are an item, whatever he does there next.
  const sent = useRef<{ order: string; from: Stood[] }>({ order: '', from: [] });
  const order = `${name}\n${turn}`;
  const onStood = useLeanCallback((thread: string, s: SentInPlace, on: boolean) => {
    if (on) sent.current = { order, from: [...(sent.current.order === order ? sent.current.from : []), { thread, s }] };
    setStood((p) => (on ? [...p, { thread, s }] : p.filter((x) => x.s !== s)));
  }, [order]);
  const list = useMemo(() => {
    const drawn = new Set(was.current?.order);
    const all = withPicks(byConversation(threads, shared, now, facts, made), (id) => drawn.has(id));
    const { stays } = staysNow();
    const kept = keepsAnswered ? withAnswered(all, answered.current, threads, (c) => answersDecision(stays.get(c.t.id)) && !asksAnew(stays.get(c.t.id), c.t), (id) => stays.has(id), beside.current) : all;
    return withoutStanding(kept, stood, answered.current);
  }, [threads, shared, now, facts, made, keepsAnswered, staysNow, holds, stood]); // eslint-disable-line react-hooks/exhaustive-deps -- `holds`: the part of staysNow() it reads
  // What is for him, and the rest under one line at the end. What he sent from an item stays above as it becomes one.
  // One his press greyed is under it from the next visit on, though the list still holds the press.
  const greys = useAckStaysOf((m) => (m.stays.size ? list.filter((c) => (c.b ? greyedIn(m, c) : cardGreyed(m, c.t.id))).map((c) => c.id).join('\n') : ''));
  const greyed = useMemo(() => new Set(greys.split('\n')), [greys]);
  const sentHere = sent.current.order === order ? sent.current.from : NONE;
  const firsts = useMemo(() => firstsOf(list, greyed), [list, greyed]);
  // Of a thread he put aside: none of it is for him till it is back, and it is under a line of its own (the lighter list alone has them, inTime).
  const aside = (c: Conversation) => snoozedNow(c.t, now);
  const atWork = useAtWork(), groupOf = useMemo(() => groupReader(now, atWork, backingNode(owner), shared), [now, atWork, owner, shared]);
  const { top, rests, setOpen: openRest } = useForHim(name, turn, list, itemId, (c) => (!aside(c) && needsHimIn(c, greyed.has(c.id))) || (firsts.get(c.t.id) === c && leftWords(c.t)) || wroteIn(c, firsts.get(c.t.id) === c) || sentHere.some((x) => x.thread === c.t.id && boxesIn(c).some((b) => b.messages.some((m) => filedAs(x.s, m)))), joined ? LIGHT_RESTS : undefined, joined ? (c) => (aside(c) ? 'wait' : handedAway(c, item.tasks) ? 'done' : restOf(c, groupOf(c.t))) : undefined);
  const place = placed(was.current, top);
  const whole = useRef(new Set<string>());
  // Those he is through with, folded as the List folds them; not on the card of before.
  const rowsOf = (cs: readonly Conversation[]): Row[] => (joined ? handledRows(cs, (c) => { const first = firsts.get(c.t.id) === c; return ((c.read && !c.aside) || greyed.has(c.id)) && !keptOf(whole.current, c) && !(first && leftWords(c.t)) && !wroteIn(c, first); }) : [...cs]);
  const byId = useMemo(() => new Map(list.map((c) => [c.id, c])), [list]);
  // Under each open line, its own in the order he has them.
  const restWas = useRef<ReadonlyMap<string, Placed>>(new Map());
  const ends = rests.map((r) => ({ ...r, place: r.open ? placed(restWas.current.get(r.key) ?? null, r.items) : null }));
  // Told as the page draws them: the number's key goes down the page.
  useSayNeeds(timeNeeds([...place.order.map((id) => byId.get(id)!), ...rests.flatMap((r) => r.items)].filter((c) => !aside(c)), greyed, later ? (c) => { const w = later.waits(c.t.id, { ids: newsPlaceOf(c) }); return { n: w.length, decide: w.filter((x) => x.decides).length }; } : undefined), onNeeds);
  const [count, countNow, setCount] = useHeldState(() => STEP + Math.max(0, from ? place.order.indexOf(from) : 0));
  const rows = firstRows(rowsOf(place.order.map((id) => byId.get(id)!)), count + place.added), drawn = rows.flatMap(heldIn);
  const more = place.order.length > drawn.length;
  // As many as are drawn yet, line by line: the next line comes once the one over it is drawn to its end.
  let room = more ? 0 : count + place.added + ends.reduce((n, r) => n + (r.place?.added ?? 0), 0) - drawn.length, drawnOut = !more;
  const lines = ends.map((r) => {
    const order = r.place?.order ?? [], under = firstRows(rowsOf(order.map((id) => byId.get(id)!)), room), items = under.flatMap(heldIn), shown = drawnOut && r.items.length > 0;
    room -= items.length;
    drawnOut &&= items.length === order.length;
    return { ...r, rows: under, under: items, shown };
  });
  const under = lines.flatMap((r) => r.under);
  const total = place.order.length + ends.reduce((n, r) => n + (r.place?.order.length ?? 0), 0);
  const itemOf = (id: string) => root.current?.querySelector<HTMLElement>(`${ITEM}[data-group="${CSS.escape(id)}"]`) ?? null;
  // What is new to him since the order was made, until he has had it in view (thread-news.tsx).
  const news = useMemo(() => list.map((c) => ({ id: c.id, said: c.said, quiet: c.read || c.his || !!c.rests || snoozedNow(c.t, now) })), [list, now]);
  const { unseen, clear: seenAll } = useNews(name, news, root, '[data-testid="thread-time-item"]', 'data-group', !!from);

  useLayoutEffect(() => {
    was.current = place;
    restWas.current = new Map(ends.flatMap((r) => (r.place ? [[r.key, r.place] as const] : [])));
    for (const c of [...drawn, ...under]) if ((!c.read && !greyedIn(staysNow(), c)) || wroteIn(c, firsts.get(c.t.id) === c)) whole.current.add(c.id);
  });
  // Each time he comes back to the page (Home stays mounted behind the others) the read ones are lines again.
  const shown = useContext(RouteShownSignalContext);
  useEffect(() => shown?.watch((on) => {
    if (on) return;
    whole.current.clear();
    setOpened(new Set());
    setSpread(new Set());
    // Left at the top: by the time again when he is back.
    if (atListTop(root.current)) { was.current = null; setTurn((n) => n + 1); seenAll(); }
  }), [shown, root]);
  // Those he is done with, `ids` of them (none: all, at his Clear all and as he leaves the page), are lines again; what he sees stays where it is.
  const [turnedAway, turnAway] = useState(0), owes = useRef<ReadonlySet<string>>(new Set());
  const foldOut = useLeanCallback((ids?: readonly string[]) => {
    const itemsNow = [...(root.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])], keeps = new Set([...owes.current, ...itemsNow.filter((x) => x.querySelector(MIC_AT_WORK)).map((x) => x.dataset.group ?? '')]);
    const gone = (id: string) => (!ids || ids.includes(id)) && !keeps.has(id);
    for (const id of [...whole.current]) if (gone(id)) whole.current.delete(id);
    if (ids) {
      const box = scrollBoxOf(root.current), view = box?.getBoundingClientRect();
      const el = view && itemsNow.find((x) => { const r = x.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom && !gone(x.dataset.group ?? ''); });
      if (el?.dataset.group) pressed.current = { id: el.dataset.group, at: placeInList(el) };
    }
    setOpened(without(openedNow.current, gone));
    if (!ids) setSpread(without(spreadNow.current, gone));
    turnAway((n) => n + 1);
  }, []);
  useEffect(() => onClearAll(() => foldOut()), [foldOut]);
  // One greyed is its line as its minute is over, in the commit that lets its grey go: never one he opened from its line, nor one whose words
  // of his nobody answered; one with something unread on it is drawn whole again by that same commit (`whole`, above).
  const minuteOf = useRef<readonly Conversation[]>([]);
  minuteOf.current = [...drawn, ...under].filter((c) => c.b && !c.his && greyed.has(c.id));
  useEffect(() => onMinuteOver(({ ids, boxes }) => {
    const threads = new Set([...ids, ...boxes.map(([id]) => id)]);
    for (const c of minuteOf.current) if (threads.has(c.t.id) && !openedNow.current.has(c.id)) whole.current.delete(c.id);
  }), []); // eslint-disable-line react-hooks/exhaustive-deps -- refs
  // Words of his nobody answered are nothing he is done with: their line would not say so (2026-12-28).
  owes.current = new Set([...drawn, ...under].filter((c) => c.his).map((c) => c.id));
  const openDone = useRef('');
  useEffect(() => (root.current ? onLeaving(root.current, { ends: () => !!openDone.current, fold: () => foldOut() }) : undefined), [root, foldOut]);
  const doneOpenNow = [...drawn, ...under].filter((c) => c.b && !c.his && (c.read || greyed.has(c.id)) && (opened.has(c.id) || whole.current.has(c.id))).map((c) => c.id).join('\n');
  openDone.current = doneOpenNow;
  useEffect(() => {
    if (!FOLDS_BY_ITSELF || !doneOpenNow || typeof IntersectionObserver === 'undefined') return undefined;
    const seen = new Set<string>();
    const look = new IntersectionObserver((entries) => {
      const out: string[] = [];
      for (const { target, isIntersecting } of entries) {
        const id = (target as HTMLElement).dataset.group ?? '';
        if (isIntersecting) seen.add(id);
        else if ((seen.delete(id) || !opened.has(id)) && target.isConnected && target.getClientRects().length && !target.contains(document.activeElement)) out.push(id);
      }
      if (out.length) foldOut(out);
    }, { root: scrollBoxOf(root.current), threshold: 0 });
    const ids = new Set(doneOpenNow.split('\n'));
    root.current?.querySelectorAll<HTMLElement>(ITEM).forEach((x) => { if (ids.has(x.dataset.group ?? '')) look.observe(x); });
    return () => look.disconnect();
  }, [doneOpenNow, foldOut, root]); // eslint-disable-line react-hooks/exhaustive-deps -- which are open now is in `doneOpenNow`
  // Near the end more is drawn, until there is no more.
  useEffect(() => {
    const box = scrollBoxOf(root.current);
    if (!box) return undefined;
    const read = () => {
      if (!box.clientHeight || !root.current) return;
      if (box.scrollHeight - box.clientHeight - box.scrollTop < NEAR && countNow.current < total) setCount(count + STEP);
    };
    read();
    box.addEventListener('scroll', read, { passive: true });
    // Shown again, or taller than what is drawn: its end is near with no scroll of his.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    // Its border box: the keeper's room in it is a padding (useScrollAnchor.ts), which shows nothing again.
    ro?.observe(box, { box: 'border-box' });
    return () => { ro?.disconnect(); box.removeEventListener('scroll', read); };
  }, [root, count, total]); // eslint-disable-line react-hooks/exhaustive-deps -- the held count's own

  // The dot pressed: every conversation by its time again, from the top.
  const toTop = () => {
    was.current = null;
    whole.current.clear();
    seenAll();
    setTurn((n) => n + 1);
    listToTop(root.current);
  };
  // What he opens or folds stays where he pressed it; what he pointed at before does not hold the list then.
  const pressed = useRef<{ id: string; at: Place } | null>(null);
  useLayoutEffect(() => {
    const p = pressed.current, el = p && itemOf(p.id);
    pressed.current = null;
    if (el) keepAt(el, p!.at);
  }, [opened, turnedAway]);
  // Always a set of its own: one kept whole is in none, and it is its line again only by the draw this starts.
  const onOpen = useLeanCallback((id: string, open: boolean) => { if (!open) whole.current.delete(id); const el = itemOf(id); pressed.current = el ? { id, at: placeInList(el, placeInView(el)) } : null; const next = new Set(openedNow.current); if (open) next.add(id); else next.delete(id); setOpened(next); }, []);

  // A jump to a thread from outside (the count's next, a chat's thread line): its newest conversation for him, marked a moment.
  const [goal, setGoal] = useState<string | null>(null);
  useImperativeHandle(handle, () => ({
    show: (threadId, stop) => {
      const c = (stop && byId.get(stop)) || firsts.get(threadId);
      if (!c) return false;
      let at = place.order.indexOf(c.id);
      if (at < 0) {
        // Under a line at the end: opened, and drawn as far as it.
        at = place.order.length;
        for (const r of ends) { const i = r.items.indexOf(c); if (i >= 0) { openRest(true, r.key); at += i; break; } at += r.place?.order.length ?? 0; }
      }
      setCount(Math.max(countNow.current, at + STEP));
      if (c.read) onOpen(c.id, true);
      setGoal(c.id);
      return true;
    },
  }));
  useLayoutEffect(() => {
    const el = goal ? itemOf(goal) : null;
    if (!goal || !root.current || !el) return undefined;
    bringUnderBar(root.current, el);
    el.classList.add('is-focused');
    const id = window.setTimeout(() => { el.classList.remove('is-focused'); setGoal(null); }, FOCUS_MARK_MS);
    return () => { window.clearTimeout(id); el.classList.remove('is-focused'); };
  }, [goal, root]);

  const [fieldAt, setFieldAt] = useState<ReadonlyMap<string, string>>(new Map());
  const onField = useLeanCallback((thread: string, id: string | null) => setFieldAt((m) => { const next = new Map(m); if (id) next.set(thread, id); else next.delete(thread); return next; }), []);
  // Words he began for a thread stand in one item of it: where he began them, and once that one is a line, in one that stands whole
  // (2026-12-28: the field went with the item, and his words with it). The thread's first is never a line while it holds them (wroteIn).
  const begun = useSyncExternalStore(onDraftKeys, () => (joined ? [...new Set(list.map((c) => c.t.id))].filter((id) => draftHolds(cardDraftKey(id))).join('\n') : '')), wroteOn = new Set(begun.split('\n'));
  const keeps = (c: Conversation) => !opened.has(c.id) && keptOf(whole.current, c), isFirst = (c: Conversation) => firsts.get(c.t.id) === c;
  const stands = [...drawn, ...under].filter((c) => c.b && !isLine(c, { light: joined, greyed: greyed.has(c.id), open: opened.has(c.id), kept: keeps(c), first: isFirst(c) }));
  const holder = new Map<string, string>();
  for (const [id, c] of firsts) { const own = stands.filter((x) => x.t.id === id); holder.set(id, (own.find((x) => x.id === fieldAt.get(id)) ?? own.find((x) => x === c) ?? own[0] ?? c).id); }
  const drawOne = (c: Conversation, behind = false) => <TimeItem key={c.id} c={c} behind={behind} fieldAt={holder.get(c.t.id) === fieldAt.get(c.t.id) ? fieldAt.get(c.t.id) : undefined} onField={onField} begins={holder.get(c.t.id) === c.id} wrote={wroteOn.has(c.t.id)} open={opened.has(c.id)} kept={keeps(c)} first={isFirst(c)} onOpen={onOpen} onStood={onStood} {...item} toCard={toCard} whole={c.b ? NO_CARD : item.whole} />;
  const draw = (r: Row) => {
    if (!isHandled(r)) return drawOne(r);
    // One of them he opened, or a jump did, is in sight with the line it is behind.
    const open = r.list.some((c) => spread.has(c.id) || opened.has(c.id)), ids = r.list.map((c) => c.id);
    const turn = () => { const mine = (id: string) => ids.includes(id); setSpread(open ? without(spreadNow.current, mine) : new Set([...spreadNow.current, ...ids])); if (open) setOpened(without(openedNow.current, mine)); };
    return <HandledLine key={r.key} h={r} open={open} onTurn={turn} now={now} thread={!open && r.list.includes(firsts.get(r.list[0]!.t.id)!) ? { [THREAD_ITEM]: '' } : {}}>{r.list.map((c) => drawOne(c, true))}</HandledLine>;
  };
  if (!list.length) return <EmptyState size="section" title="No conversations yet" />;
  return (<NewsLaterOf.Provider value={later}>
    <NewsDot list={news} unseen={unseen} root={root} onGo={toTop} />
    {drawn.length > 0
      ? <ul className="org-thread-list thread-time-list" {...COVER_LIST_PROPS} data-testid="thread-time-list">{rows.map(draw)}</ul>
      : <EmptyState size="section" title={quietTitle(waiting)} hint="Each one below comes back here when there is news." testId="thread-time-empty" />}
    {lines.map((r) => r.shown && (<Fragment key={r.key}>
      <DisclosureButton expanded={r.open} className={joined ? 'light-rest thread-light-group' : 'org-threads-closed-toggle'} data-testid={joined ? `thread-time-rest-${r.key}` : 'thread-time-rest'} onClick={() => { if (!r.open) setCount(Math.max(countNow.current, place.order.length + under.length + STEP)); openRest(!r.open, r.key); }}>{joined ? <>{LIGHT_REST_WORDS[r.key]}<span className="thread-light-group-dot" aria-hidden="true">{'\u00b7'}</span>{r.items.length}</> : restWords(r.items.length)}</DisclosureButton>
      {r.under.length > 0 && <ul className="org-thread-list thread-time-list" {...COVER_LIST_PROPS} data-testid="thread-time-list-rest">{r.rows.map(draw)}</ul>}
    </Fragment>))}
    {(more || total > drawn.length + under.length) && <LoadingState size="section" title="Loading earlier" className="thread-time-end" testId="thread-time-end" />}
  </NewsLaterOf.Provider>);
}
