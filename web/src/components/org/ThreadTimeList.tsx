/**
 * The Time view's own parts (experiment threads_time_view; thread-time-model.ts says what it shows):
 * the conversations' list. By thread needs no list of its own: it is the list's cards in one plain
 * order (OrgThreads.tsx). The switch of the two is in the bar row (thread-cards-tree.tsx).
 *
 * A conversation is drawn by the card's own parts: its box (ThreadCardBoxes, given that one box), its
 * decision (ThreadDecisionOnly), his words (Bubble). So its Reply, its Acknowledge with its Undo and
 * its choices are the card's, and what he does here shows on the card. One with nothing for him is a
 * grey line; the ones he opens are open for this visit only.
 *
 * Nothing he looks at moves, at the very top too: a new conversation goes in above (`placed`), the list's
 * own keeper holds the item he looks at (useThreadsHold.ts), and one red dot at the top says there is
 * something new he has not had in view. What he sends himself shows at once under the conversation he
 * wrote it from.
 */
import { memo, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { useHeldState } from '@/hooks/held-state';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useExperimental } from '@/hooks/useExperimental';
import { resolveTaskSessionId } from '@/utils/session-status';
import { fullTime, timeAgo } from '@/utils/time';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { jumpTo, keepAt, tellKeeperOf } from '@/hooks/scroll-jump';
import { FOCUS_MARK_MS, bringUnderBar } from './thread-focus';
import { listTopOf } from './shows-new-at-top';
import { PLACES_MAX } from './thread-cards-tree-model';
import { ThreadCardBoxes } from './thread-card-boxes';
import { COVER_LIST_PROPS } from './leave-motion-names';
import { Bubble } from './thread-bubble';
import { ThreadDecisionOnly, decidesAs, decisionOf } from './ThreadDecisionOnly';
import { boxGreyed, cardGreyed, type AckStays } from './ack-stay';
import { useAckStaysNow, useAckStaysOf } from './ack-stay-store';
import { BoxAloneContext } from './stay-label';
import { releasedAt, releasedBoxAt } from './ack-stay-release';
import { AckStayDrawnContext } from './useAckStay';
import { replyFromBox, type BoxReplyTo } from './thread-box-reply';
import { decisionOf as askedOf, firstWords } from './card-field-target';
import { DecisionAloneContext } from './card-field-slot';
import { TopDot } from './FeedDots';
import { viewOf } from './useFeedHold';
import { placeInView } from './thread-fold';
import { ThreadCardId, useLeaveCard } from './useLeaveCard';
import { byConversation, placed, type CardFacts, type Conversation, type Placed, type Sent } from './thread-time-model';
import type { OrgThreadsState } from './useOrgThreads';
import type { OnFollowUp } from './thread-follow-up-send';
import '@/styles/thread-time.css';

/** How many are drawn first, and how many more each time their end comes near. */
const STEP = 20;
/** The end is near: this far under the view (px). */
const NEAR = 800;
/** For this long after he sent words, they are brought into sight as they show (ms). */
const JUST_SENT = 5_000;
/** Less of its top than this in the view is not its head yet (px). */
const HEAD = 40;
/** More words than any line holds: the line cuts them itself. */
const WORDS = 40;
const ITEM = '[data-testid="thread-time-item"]';

/** He has had it in view: its head, or half of it (of the view, for a longer one). Its foot alone under the bar row says nothing of it. */
const hadIn = (r: DOMRect, view: { top: number; bottom: number }): boolean =>
  (r.top >= view.top - 1 && r.top < view.bottom - HEAD)
  || Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top) >= Math.min(r.height, view.bottom - view.top) / 2;

interface ItemProps {
  /** `kept`: it was drawn whole before he was done with it, so it stays whole, greyed (useKept). */
  c: Conversation; open: boolean; kept: boolean; onOpen: (id: string, open: boolean) => void;
  owner: Task | undefined; shared: ReadonlySet<string>; state: OrgThreadsState; onFollowUp: OnFollowUp | undefined;
  tasks: readonly Task[]; now: number; toCard: (t: OrgThread) => void;
  /** Words of his went from this conversation. */
  onWrote: (c: Conversation, text: string, went: Promise<boolean>) => Promise<boolean>;
}

/** What a read one says on its line: what he said, or the reply to nothing of his. */
function ReadLine({ c, onOpen, now }: Pick<ItemProps, 'c' | 'onOpen' | 'now'>) {
  const words = c.b?.messages[0]?.text || c.b?.text;
  return (
    <DisclosureButton expanded={false} block className="thread-time-line" data-testid="thread-time-line" onClick={() => onOpen(c.id, true)}
      trailing={<span className="thread-time-when" title={fullTime(c.at)}>{timeAgo(c.at, { now })}</span>}>
      <span className="thread-time-line-name">{c.t.title}</span>
      {words && <span className="thread-time-line-words">{firstWords(words, WORDS)}</span>}
    </DisclosureButton>
  );
}

function OpenItem({ c, onOpen, owner, shared, state, onFollowUp: send, tasks, now, toCard, onWrote, kept, greyed }: ItemProps & { greyed: boolean }) {
  const { t } = c;
  const b = c.b!;
  const leave = useLeaveCard(state, t.id);
  const onFollowUp: OnFollowUp | undefined = send && ((id, text, ...rest) => onWrote(c, text, send(id, text, ...rest)));
  const inputOn = useExperimental('threads_box_input') && !!onFollowUp;
  // On a closed thread too: his words there open it again (thread-box-reply.tsx boxReplyRef names no box then).
  const reply: BoxReplyTo | null = inputOn ? { owner, send: (box, text, images) => replyFromBox(leave, t, box, text, (ref) => onFollowUp!(t.id, text, images, ref)) } : null;
  // A read one waits for nothing: its time alone at its foot.
  const boxes = useMemo(() => ({ decision: null, open: [c.read ? { ...b, waits: false as const } : b], earlier: [] }), [b, c.read]);
  const decision = b.kind === 'decision';
  const alone = useMemo(() => ({ id: t.id, decision: askedOf(t) }), [t]);
  return (<>
    <div className="thread-time-head" data-fit-header="" data-fit-top="">
      {!c.read && !c.his && !greyed ? <i className={`task-unread-dot${b.kind === 'decision' ? '' : ' is-read'}`} aria-hidden="true" title="Not read yet" data-testid="thread-time-unread" />
        // Red for a decision, grey for words to read, as the status under it says (ThreadState.tsx). Its room stays: with it gone the name took another line than before, and what is under it moved.
        : kept && !c.his && <i className="task-unread-dot is-gone" aria-hidden="true" />}
      {(c.read || greyed) && !kept && <DisclosureButton expanded className="thread-time-fold" data-testid="thread-time-fold" aria-label="Show less" title="Show less" onClick={() => onOpen(c.id, false)} />}
      <span className="thread-time-name wn-title" data-fit-title=""><button type="button" className="btn btn-link btn-link-title" data-testid="thread-time-card" title="Go to its card in the list" onClick={() => toCard(t)}>{t.title}</button></span>
      <span className="thread-time-when" data-fit-sub="" title={fullTime(c.at)}>{timeAgo(c.at, { now })}</span>
    </div>
    {decision
      ? (<>
        {b.messages.map((m) => <Bubble key={m.id} m={m} t={t} onShow={null} />)}
        <DecisionAloneContext.Provider value={alone}><ThreadDecisionOnly t={t} owner={owner} shared={shared} state={state} onFollowUp={onFollowUp!} now={now} tasks={tasks} said="" /></DecisionAloneContext.Provider>
      </>)
      : <ThreadCardBoxes t={t} boxes={boxes} now={now} state={state} leave={leave} tasks={tasks} description={null} describedAbove unfolded toCard={() => toCard(t)} decides={false} reply={reply} chatSid={owner ? resolveTaskSessionId(owner) : null} {...(owner ? { node: owner.id } : {})} />}
  </>);
}

/** Greyed at his press, its Undo on it: read already, though drawn as it stood. */
const greyedIn = (m: AckStays, c: Conversation): boolean => !!c.b && (cardGreyed(m, c.t.id) || boxGreyed(m, c.t.id, c.b.ack?.id, c.b.ack?.at));

const Item = memo(function Item(p: ItemProps & { whole: (t: OrgThread) => ReactNode }) {
  const { c, open } = p;
  // What its menu says of a call is kept by this item (useThreadCompact.ts), as by a card.
  const cardId = useId();
  const greyed = useAckStaysOf((m) => greyedIn(m, c));
  // A thread of a task below is its one card, as in the List.
  if (!c.b) return <>{p.whole(c.t)}</>;
  // Done with: one line, but while it is what he had in front of him.
  const line = (c.read || greyed) && !open && !p.kept;
  return (
    <li className={`thread-time-item${c.read ? ' is-read' : ''}${line ? ' is-line' : greyed ? ' is-greyed' : c.read && p.kept ? ' is-greyed is-kept' : ''}`} data-testid="thread-time-item" data-thread-id={c.t.id} data-group={c.id} data-kind={c.b.kind}>
      {line ? <ReadLine c={c} onOpen={p.onOpen} now={p.now} /> : <BoxAloneContext.Provider value={true}><AckStayDrawnContext.Provider value={null}><ThreadCardId.Provider value={cardId}><OpenItem {...p} greyed={greyed} /></ThreadCardId.Provider></AckStayDrawnContext.Provider></BoxAloneContext.Provider>}
    </li>
  );
});

/**
 * What was drawn whole (`whole`) stays whole while he is here, whoever read it and however long ago (a
 * card's own rule: drawn-open.ts): folded under his eyes it moved what he reads. It is a line at his
 * Clear all, or the next time he comes. Says whether `c` is one such.
 */
function useKept(whole: RefObject<Map<string, string | undefined>>): (c: Conversation) => boolean {
  // Where the grey has an end of its own (no Clear all: ack-stay.ts), a release at that end is the clock's, never his.
  const ends = useAckStaysOf((m) => m.deadline);
  const until = useRef<number | null>(null);
  if (ends !== null) until.current = ends;
  return (c) => {
    if (c.read && whole.current.has(c.id)) {
      // Its Acknowledge as it was drawn: a read one has none any more.
      const ack = whole.current.get(c.id);
      const letGo = releasedAt([c.t.id]) !== null || (!!ack && releasedBoxAt(c.t.id, ack) !== null);
      if (letGo && (until.current === null || Date.now() < until.current - 1_000)) whole.current.delete(c.id);
    }
    return whole.current.has(c.id);
  };
}

/** Each list as last drawn, for as long as the page lives (thread-cards-tree-model.ts keeps his place the same way): its order, what he sent from it, when each one's words for him came, and which he has not had in view. */
interface Left { place: Placed; sent: Sent[]; news: ReadonlyMap<string, string>; unseen: ReadonlySet<string> }
const leftIn = new Map<string, Left>();
const keepLeft = (list: string, left: Left): void => {
  leftIn.delete(list);
  leftIn.set(list, left);
  if (leftIn.size > PLACES_MAX) leftIn.delete(leftIn.keys().next().value!);
};

export interface TimeListHandle { /** Brings a thread's newest conversation for him into view; false: it has none here. */ show: (threadId: string) => boolean }

/** What the model asks of a card here. */
const factsOf = (a: Parameters<typeof decisionOf>[1], everyAck: boolean, once: boolean): CardFacts => ({ everyAck, once, decision: (t) => { const d = decisionOf(t, a); return { stored: d.stored, decides: decidesAs(d.kind) }; } });

export function ConversationList({ threads, root, handle, from, name, ...item }: Omit<ItemProps, 'c' | 'open' | 'kept' | 'onOpen' | 'onWrote'> & {
  threads: readonly OrgThread[]; root: RefObject<HTMLElement | null>; handle: Ref<TimeListHandle>; /** The conversation he read as he left this view: drawn to at once when he is back. */ from?: string; /** Which list this is: its node, and what of it he picked to see. */ name: string; whole: (t: OrgThread) => ReactNode;
}) {
  const { shared, now, owner } = item;
  const listRef = useRef<HTMLUListElement>(null);
  // The read ones he opened, this visit only.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [, setTurn] = useState(0);
  // Each thread's conversations, made again only for a thread that changed (new facts start them afresh).
  const oneCard = useExperimental('threads_one_card');
  const askThreads = useExperimental('ask_threads');
  const everyAck = useExperimental('threads_ack_every_card');
  const once = useExperimental('threads_request_response');
  const facts = useMemo(() => factsOf({ owner, shared, oneCard, askThreads }, everyAck, once), [everyAck, once, owner, shared, oneCard, askThreads]);
  const made = useMemo(() => new WeakMap<OrgThread, Conversation[]>(), [facts]); // eslint-disable-line react-hooks/exhaustive-deps -- the facts they were made with
  const list = useMemo(() => byConversation(threads, shared, now, facts, made), [threads, shared, now, facts, made]);
  // Back at what he read: the list as he left it, or what he had just written stood at the top and took him there.
  const [left] = useState(() => (from ? leftIn.get(name) : undefined));
  // What he sent from here since he was last at the top: each shows under the conversation he wrote it in.
  const sent = useRef<Sent[]>(left?.sent ?? []);
  const onWrote = useLeanCallback((c: Conversation, text: string, went: Promise<boolean>) => {
    const at = Date.now();
    sent.current = [...sent.current, { under: c.id, thread: c.t.id, text, at }];
    // Not sent: nothing of it comes, and his next words are not these.
    return went.then((ok) => { if (!ok) sent.current = sent.current.filter((s) => s.at !== at || s.text !== text); return ok; });
  }, []);
  const was = useRef<Placed | null>(left?.place ?? null);
  const place = placed(was.current, list, sent.current);
  const [count, countNow, setCount] = useHeldState(() => STEP + Math.max(0, from ? place.order.indexOf(from) : 0));
  const byId = useMemo(() => new Map(list.map((c) => [c.id, c])), [list]);
  const drawn = place.order.slice(0, count + place.added).map((id) => byId.get(id)!);
  const more = place.order.length > drawn.length;
  // What is new to him since the order was made (a conversation that came in, a reply to words of his, newer words in one he had), until he has had it in view.
  const seen = useRef<ReadonlyMap<string, string> | null>(left?.news ?? null);
  const [unseen, unseenNow, setUnseen] = useHeldState<ReadonlySet<string>>(() => left?.unseen ?? new Set<string>(), (held, next) => (held.size === next.size && [...next].every((id) => held.has(id)) ? held : next));
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = new Map(list.map((c) => [c.id, c.said]));
    const news = before ? list.filter((c) => !c.read && !c.his && before.get(c.id) !== c.said).map((c) => c.id) : [];
    setUnseen(new Set([...unseenNow.current, ...news]));
  }, [list]);
  const whole = useRef(new Map<string, string | undefined>());
  const kept = useKept(whole);
  const staysNow = useAckStaysNow();
  const itemOf = (id: string) => listRef.current?.querySelector<HTMLElement>(`${ITEM}[data-group="${CSS.escape(id)}"]`) ?? null;

  useLayoutEffect(() => {
    was.current = place;
    for (const c of drawn) if (!c.read && !greyedIn(staysNow(), c)) whole.current.set(c.id, c.b?.ack?.id);
    if (!sent.current.length) return;
    // His own words, just sent: in sight as they show, and again as the server's copy takes that place (the list's keeper
    // holds what is above them). Words a card's stay kept back come later: he reads on.
    const fresh = place.shown.find((id, i) => id && sent.current[i]!.id !== id && Date.now() - sent.current[i]!.at < JUST_SENT);
    const el = fresh && itemOf(fresh);
    if (el) jumpTo(el, { block: 'nearest' });
    sent.current = sent.current.map((s, i) => ({ ...s, ...(place.shown[i] ? { id: place.shown[i] } : {}) }));
  });
  useLayoutEffect(() => keepLeft(name, { place, sent: sent.current, news: seen.current ?? new Map(), unseen: unseenNow.current }));
  // Each time he comes back to the page (Home stays mounted behind the others) the read ones are lines again.
  const shown = useContext(RouteShownSignalContext);
  useEffect(() => shown?.watch((on) => {
    if (on) return;
    whole.current.clear();
    setOpened(new Set());
    // Left at the top: by the time again when he is back.
    if (listTopOf(root.current).atTop) { was.current = null; setUnseen(new Set()); }
  }), [shown, root]);
  // One he has in view is new no more. Near the end more is drawn, until there is no more.
  const total = place.order.length;
  useEffect(() => {
    const box = scrollBoxOf(root.current);
    if (!box) return undefined;
    const read = () => {
      if (!box.clientHeight || !root.current) return;
      const view = viewOf(root.current);
      setUnseen(new Set([...unseenNow.current].filter((id) => { const r = itemOf(id)?.getBoundingClientRect(); return byId.has(id) && !(r && hadIn(r, view)); })));
      if (box.scrollHeight - box.clientHeight - box.scrollTop < NEAR && countNow.current < total) setCount(count + STEP);
    };
    read();
    box.addEventListener('scroll', read, { passive: true });
    // Shown again, or taller than what is drawn: its end is near with no scroll of his.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    // Its border box: the keeper's room in it is a padding (useScrollAnchor.ts), which shows nothing again.
    ro?.observe(box, { box: 'border-box' });
    return () => { ro?.disconnect(); box.removeEventListener('scroll', read); };
  }, [root, count, total, byId, unseen]); // eslint-disable-line react-hooks/exhaustive-deps -- itemOf reads the list's element alone

  // The dot pressed: every conversation by its time again, from the top.
  const toTop = () => {
    was.current = null;
    whole.current.clear();
    sent.current = [];
    setUnseen(new Set());
    setTurn((n) => n + 1);
    const box = scrollBoxOf(root.current);
    if (box) tellKeeperOf(box);
    if (box) { markProgrammaticScroll(box); box.scrollTop = 0; }
  };
  // What he opens or folds stays where he pressed it; what he pointed at before does not hold the list then.
  const pressed = useRef<{ id: string; top: number } | null>(null);
  useLayoutEffect(() => {
    const p = pressed.current, el = p && itemOf(p.id);
    pressed.current = null;
    if (el) keepAt(el, p!.top);
  }, [opened]);
  const onOpen = useLeanCallback((id: string, open: boolean) => { const el = itemOf(id); pressed.current = el ? { id, top: placeInView(el) } : null; setOpened((s) => { const next = new Set(s); if (open) next.add(id); else next.delete(id); return next; }); }, []);

  // A jump to a thread from outside (the count's next, a chat's thread line): its newest conversation for him, marked a moment.
  const [goal, setGoal] = useState<string | null>(null);
  useImperativeHandle(handle, () => ({
    show: (threadId) => {
      const mine = list.filter((c) => c.t.id === threadId);
      const c = mine.find((x) => x.b?.kind === 'decision') ?? mine.find((x) => !x.read && !x.his) ?? mine[0];
      if (!c) return false;
      const at = place.order.indexOf(c.id);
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

  if (!list.length) return <EmptyState size="section" title="No conversations yet" />;
  return (<>
    {unseen.size > 0 && <div className="thread-feed-layer" data-feed-layer=""><TopDot root={root} id={[...unseen][0]!} onGo={toTop} /></div>}
    <ul ref={listRef} className="org-thread-list thread-time-list" {...COVER_LIST_PROPS} data-testid="thread-time-list">
      {drawn.map((c) => <Item key={c.id} c={c} open={opened.has(c.id)} kept={!opened.has(c.id) && kept(c)} onOpen={onOpen} onWrote={onWrote} {...item} />)}
    </ul>
    {more && <LoadingState size="section" title="Loading earlier" className="thread-time-end" testId="thread-time-end" />}
  </>);
}
