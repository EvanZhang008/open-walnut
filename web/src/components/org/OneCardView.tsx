/**
 * The Card view of a Threads list (experiment threads_card_view): one thing at a time, filling the pane.
 * It opens on the first thing that needs him; his press on it (an option, Acknowledge, a reply, Snooze)
 * brings the next one before the next paint. Two ways, his choice kept (thread-cards-tree.tsx CardWay):
 *
 *   request   one Request with what is new in it, as Time by conversation draws it (ThreadTimeList.tsx TimeItem)
 *   thread    a thread's whole card, as the List draws it, until nothing on it is his any more
 *
 * Nothing here is another drawing of a thread or another way to answer: the parts are the list's own,
 * inside the list's own stay (useAckStay.tsx), so a letter, a Board choice, a task's question, a voice,
 * an Undo and a write that did not go are what they are in the List. What needs him is the one rule the
 * list's red dots go by (time-needs.ts needsHimIn).
 *
 * Which one is on show is card-queue.ts: only his own press changes it. What comes meanwhile goes last, and
 * more words on the thread he is on are said over the card. One closed or answered elsewhere stays as he saw it,
 * greyed and out of use, till he steps on.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { EmptyState } from '@/components/common/EmptyState';
import { ICON_ARROW_DOWN, ICON_ARROW_UP, ICON_CHEVRON_LEFT, ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { answersDecision, choseWordOf, DECISION_BOX, NO_BOXES, type AckStays, type Stay } from './ack-stay';
import { ACK_WORD, CHOSE_WORD, REPLIED_WORD, choseWord } from './stay-words';
import { AckStaysStoreContext, NO_LIST, useAckStaysList, useAckStaysNow, useAckStaysOf } from './ack-stay-store';
import { ackWaits, decisionWaits, undoAck } from './ack-grace';
import { voicesOnWay } from './voice-sent';
import { ackFiled, didWord, LeftWords, OneCardDid, saysNow, UnheardVoices, type Did, type PressOn } from './OneCardFoot';
import { GaveContext, InCardView, LeavesOpen } from './held-press';
import { isOn, labelOf, leftAfter, leftByReply, optionsOn, pickedOn, questionAt, type OnQuestion } from './one-card-question';
import { comesBack, dealtWith, goOn, openQueue, placeOf, rest, stepTo, takeIn, takenBack, type CardQueue, type QueuedThread } from './card-queue';
import { useLightCard } from './light-card';
import { keepNames, thingsOf, threadKey, type Shown } from './one-card-things';
import { CAME_MS } from './just-came';
import { decidedOptionsOf, pressable, SWEEP_ANSWER_KEYS, SWEEP_BOX_KEYS, SWEEP_CARD_KEYS, sweepOptionsOf } from './thread-sweep-frame';
import { begunIn, cardKeysOf, markCardKeys, pinnedOver, unopenedIn, unseenAbove, type CardKeys } from './one-card-keys';
import { CardVisitContext, stoodIn, type CardVisit } from './request-folds';
import { TimeItem, factsOf, greyedIn, pressedAck } from './ThreadTimeList';
import { asksAnew } from './thread-decided';
import { useKeysBelow } from './keys-below';
import { boxesIn, byConversation, withAnswered, type Conversation } from './thread-time-model';
import type { CardWay } from './thread-cards-tree';
import type { OnFollowUp } from './thread-follow-up-send';
import { AckUndoContext } from './useAckStay';
import type { ServedStatus5 } from './conversation-status';
import { needsHim5 } from '../../../../src/core/org/thread-status5';
import { NEWS_SHOWN, NewsLaterOf, useNewsLaterIn } from './useNewsLater';
import { useReplacedLaterIn } from './replaced-words-later';
import { ANSWER_FILED_MS, type OrgThreadsState } from './useOrgThreads';
import { inputPressedAt } from '@/utils/input-time';
import { COVER_LIST_PROPS } from './leave-motion-names';
import { hadAtPress, keepUnread, newsUnseen, UNSEEN } from './had-on-screen';
import { OWN_KEYS } from '@/utils/focus-unless-typing';
import { besideBox, type AskedRow } from './kept-question';
import type { SentInPlace } from './sent-in-place';
import { CrashProbe } from '@/components/common/RegionErrorBoundary';
import { SkippedCards, type CardGuard } from './OneCardGuard';
import { asksStill, newestAll, newestIn, newestOn, newestSaid, pinUnderWords, stoodFor, waitsStill, writesIn } from './one-card-still';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { cardDraftKey, unsentInto, unsentOn } from './thread-box-draft';
import { MicSeatsContext } from '@/voice/mic-seats';
import { SendsVoiceNow } from '@/voice/said-now';
import { useCardVoice } from './card-voice';
import { claimHold, heldBefore, heldOver, heldPick, heldThreads, heldUntil, keptWrites, notSentSince, onKeptChange, takeBackHeld, unheardWrites, wordsOn, writesOn } from '@/api/kept-writes';
import { pageShortcutBlocked } from '@/utils/page-shortcut';
import { isImeKey } from '@/utils/ime-key';
import { HoldsHisField } from './HoldsHisField';
import { isResting } from './open-reply';
import { frameLater } from '@/utils/frame-later';
import { foundGone } from '@/utils/found-gone';
import { snapshotOf, storedView, viewKey, writeView } from '@/utils/view-memory';
import { REQUEST_VIEW_PAGE } from './request-view-model';
import '@/styles/thread-time.css';
import '@/styles/one-card-view.css';
import { foldOver } from './view-place-parts';
import { pickFiled } from './pick-change';
import { tellKeeperOf } from '@/hooks/scroll-jump';
import { jumpTo } from '@/hooks/scroll-jump';

/** A key pressed on the view, or with the focus nowhere. */
type CardPress = Pick<globalThis.KeyboardEvent, 'key' | 'target' | 'defaultPrevented' | 'repeat' | 'metaKey' | 'ctrlKey' | 'altKey' | 'timeStamp' | 'preventDefault' | 'stopPropagation'> & { nativeEvent?: globalThis.KeyboardEvent };
/** How long the keys of a card his answer brought do nothing: the second of two quick presses was made for the one before. */
const SETTLE_MS = 400;
/** What he did on a card shows on it within this. */
const ACTED_MS = 1500;
/** A scroll within this of his wheel, finger or key is his. */
const HAND_MS = 400;
/** How long a line he opened by Back has to draw what it holds. */
const UNFOLD_FRAMES = 60;
/** What of an answer stands over its key before that key is pinned at the foot: the fade and one line whole. */
const FIRST_LINE_PX = 64;
/** How long a question that came at an Enter keeps from the next one: a calm reader of short answers presses about once a second, and what comes has to be read first. */
const READ_MS = 1500;
/** The least room the view takes, however short the pane. */
const MIN_PX = 200;
/** A part he did by words of his that greyed no box. */
const WORDS = 'words';
/** His answer to a question kept open beside a thread's own: which (questionKey), what the foot says of it, and the wait of an Acknowledge that can be taken back (ack-grace.ts). */
interface Gave { ask: string; word: string; grace?: string; /** It goes as words of his do, and is counted with them (kept-writes.ts wordsOn). */ counts: boolean }
/** The room under its foot. */
const END_PX = 8;

interface Props {
  /** What it shows at a time, and the switch of it. */
  way: CardWay; wayKey: ReactNode;
  /** The threads his view lists, in the list's order; the filter's pick among them. */
  threads: readonly OrgThread[];
  /** He opened it here by its key; else the list came with it. */
  opened: boolean;
  /** Every thread of the node: one he dealt with here has left his view, and he may come back to it. */
  every: readonly OrgThread[];
  /** Every thread as the server has it now: in `every` one with a press of his stands as at that press. */
  served: readonly OrgThread[];
  root: RefObject<HTMLElement | null>;
  owner: Task | undefined; shared: ReadonlySet<string>; state: OrgThreadsState; onFollowUp: OnFollowUp | undefined;
  tasks: readonly Task[]; now: number;
  /** A thread's whole card, never folded. */
  whole: (t: OrgThread) => ReactNode;
  /** Leaves for the thread's card in the List. */
  toCard: (t: OrgThread) => void;
  /** What waits in the other views; said when nothing here is his. */
  toList: () => void;
  /** What holds a card that cannot be drawn. */
  guard: CardGuard;
}

/** What his press on it is undone by: the box it greyed. */
const ackOf = (m: AckStays, c: Conversation): string | undefined => boxesIn(c).map((b) => (b.kind === 'decision' ? DECISION_BOX : b.ack?.id ?? pressedAck(m, c, b)?.id)).filter(Boolean).pop();

export function OneCardView({ way, wayKey, threads: listed, every, served, opened, root, owner, shared, state, onFollowUp, tasks, now, whole, toCard, toList, guard }: Props) {
  const light = useLightCard(), node = owner?.id ?? '';
  const [did, setDid] = useState<readonly Did[]>(() => leftDid(root, owner?.id));
  // Kept for the List and back: what has not gone yet can still be taken back.
  useEffect(() => { dids.set(root, { node: owner?.id, did }); }, [root, owner?.id, did]);
  // The one he came back to.
  const [backTo, setBackTo] = useState<(Did & { /** Opened from the foot's row of words he left (openLeft). */ left?: true }) | null>(null);
  const drawn = useRef<(Shown & { whole?: true }) | null>(null), onShow = drawn.current ? threadKey(drawn.current.t) : null;
  const inView = useMemo(() => new Set(listed.map(threadKey)), [listed]);
  const given = useMemo(() => {
    const own = new Set([...did, ...(backTo ? [backTo] : [])].map((d) => threadKey(d.was.t)).concat(onShow ?? []));
    const more = every.filter((t) => own.has(threadKey(t)) && !inView.has(threadKey(t)));
    const now1 = more.length ? [...listed, ...more] : listed;
    // One he opens for the words he left on it is drawn as it is now: the list may still hold it as it stood before it was closed.
    const left = backTo?.left ? threadKey(backTo.was.t) : null, is = left && served.find((t) => threadKey(t) === left && t.closed);
    return is ? now1.map((t) => (threadKey(t) === left ? is : t)) : now1;
  }, [listed, every, served, inView, did, backTo, onShow]);
  // What comes to the one he looks at waits behind its "1 new", as in the lists.
  const { threads, news } = useNewsLaterIn(useReplacedLaterIn(given), light);
  const oneCard = useExperimental('threads_one_card'), askThreads = useExperimental('ask_threads'), everyAck = useExperimental('threads_ack_every_card');
  const status = useExperimental('threads_conversation_status'), once = useExperimental('threads_request_response');
  const facts = useMemo(() => factsOf({ owner, shared, oneCard, askThreads }, everyAck, once, status, light), [owner, shared, oneCard, askThreads, everyAck, once, status, light]);
  const made = useMemo(() => new WeakMap<OrgThread, Conversation[]>(), [facts]); // eslint-disable-line react-hooks/exhaustive-deps -- the facts they were made with
  const staysNow = useAckStaysNow(), undo = useContext(AckUndoContext), stayStore = useAckStaysList();
  // A decision he answered here stays an item of its thread, his pick marked, while the list holds his press (as By conversation, ThreadTimeList.tsx).
  const answered = useRef(new Map<string, Conversation>()), beside = useRef(new Set<string>()), keeps = useKeysBelow();
  const holdsPress = useAckStaysOf((m) => (keeps ? [...m.stays].filter(([, s]) => answersDecision(s)).map(([id]) => id).join(' ') : ''));
  const all = useMemo(() => {
    const now1 = byConversation(threads, shared, now, facts, made), { stays } = staysNow();
    return keeps ? withAnswered(now1, answered.current, threads, (c) => answersDecision(stays.get(c.t.id)) && !asksAnew(stays.get(c.t.id), c.t), (id) => stays.has(id), beside.current) : now1;
  }, [threads, shared, now, facts, made, keeps, holdsPress, staysNow]); // eslint-disable-line react-hooks/exhaustive-deps -- `holdsPress`: the part of staysNow() it reads
  const greys = useAckStaysOf((m) => (m.stays.size ? all.filter((c) => greyedIn(m, c) || (!c.b && !!m.stays.get(c.t.id)?.whole)).map((c) => c.id).join('\n') : ''));
  // A card with a press of his stands as it was at that press: what the server says of its thread since tells whether anything there still asks him.
  const settled = useMemo(() => new Set(served.filter((t) => { const s = (t as ServedStatus5).status5; return !!t.closed || (!!s && !needsHim5(s.thread)); }).map(threadKey)), [served]);
  const names = useRef({ way, by: new Map<string, string>(), was: [] as Shown[] });
  const things = useMemo(() => { const greyed = new Set(greys.split('\n')); if (names.current.way !== way) names.current = { way, by: new Map(), was: [] }; return names.current.was = keepNames(thingsOf(all, threads, way, (c) => greyed.has(c.id) || settled.has(threadKey(c.t)), now).map((x) => (x.needs && !inView.has(threadKey(x.t)) ? { ...x, needs: false } : x)), names.current.was, names.current.by); }, [all, threads, way, greys, settled, now, inView]);
  const byId = useMemo(() => new Map(things.map((x) => [x.id, x])), [things]);
  const his = useMemo((): QueuedThread[] => things.filter((x) => x.needs && !guard.skipped.some((y) => y.id === x.id)), [things, guard.skipped]);

  // What stands on one thread, a Request each.
  const parts = useMemo(() => (way === 'request' ? things : thingsOf(all, threads, 'request', (c) => greys.split('\n').includes(c.id) || settled.has(threadKey(c.t)), now)), [way, things, all, threads, greys, settled, now]);
  const ofThread = (t: OrgThread) => parts.filter((x) => threadKey(x.t) === threadKey(t));
  const [queue, setQueue] = useState<CardQueue>(() => {
    // What he answered on a page that ended and has not gone yet is no question any more. What he answered on this one it knows, the other question of the thread among it.
    const held = new Set([...heldBefore(), ...voicesOnWay()]), open = his.filter((x) => !(byId.get(x.id)!.asks && held.has(byId.get(x.id)!.t.id))), was = wasAt(node);
    // Over, and so not lost by the load: unless the server says it needs him still and only this list leaves it out (a filter, a hold).
    const still = was && served.find((t) => threadKey(t) === was.thread), leftOut = !!still && thingsOf(byConversation([still], shared, now, facts, made), [still], way, () => false, now).some((x) => x.id === was!.id && x.needs);
    if (was && !leftOut && !his.some((x) => x.id === was.id)) foundGone(was.id);
    return openQueue(open, open.find((x) => x.id === guard.from)?.id ?? (was && (open.find((x) => x.id === was.id) ?? open.find((x) => threadKey(byId.get(x.id)!.t) === was.thread))?.id));
  });
  // The other way of it is another line of things: it opens at the thread he is on.
  const [shownWay, setShownWay] = useState(way);
  if (shownWay !== way) {
    setShownWay(way);
    const on = drawn.current && threadKey(drawn.current.t);
    setQueue(openQueue(his, on ? his.find((x) => threadKey(byId.get(x.id)!.t) === on)?.id : null));
  }
  // What he dealt with here that the server may list a moment longer (false), or has let go of (true).
  const dealt = useRef<Map<string, { gone: boolean; said: string; /** Answered on a page that ended: what of its thread is still his comes back once that went. */ hold?: string; /** His voice for it is on its way since such a page. */ voice?: true; /** Since when nothing of his on it is on its way. */ idle?: number }>>(null as never), again1 = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const spoken = useRef(voicesOnWay());
  dealt.current ??= new Map(things.filter((x) => x.asks && x.needs && heldBefore().has(x.t.id)).map((x) => [x.id, { gone: false, said: x.said }]));
  // The one on show as he came to it: its thread's stay and what of the thread needed him then, whether it needed him since, what
  // it said he chose, whether he sent words from it, and which of its boxes and words his presses took so far.
  const landed = useRef<{ id: string; stay: Stay | undefined; newest: string; needed: boolean; word: string; sent: boolean; boxes: ReadonlySet<string>; /** The box of his last press that left it here. */ last?: string; words: number; /** How many of it asked him as his words went, till theirs is done with: 0 none. */ wrote: number; /** His answer to a question kept open beside its own, not said yet; those he gave here; and how many of them its words count. */ gave?: Gave; asked: ReadonlySet<string>; counted: ReadonlySet<string>; skip: number; /** The line of a question's box says his answer: what this page had sent on the thread as it came, for a count of it as words that comes later. */ boxed?: number; /** His words went from the Request's Reply, about a question he came back to: the others here are his still. */ besides?: boolean; /** The other option he pressed where his pick stood, till its line is there. */ chose?: { label: string; /** What this page had sent on the thread by then: its line comes once the pick is on its way, for a card that goes before that takes it along. */ sent: number; /** Its words are counted out already. */ skips: boolean }; /** He pressed a key of it that answers or reads. */ acts?: true } | null>(null);
  // His last press, and the one whose answer brought the next one; none once he steps himself.
  const pressedAt = useRef(-Infinity), /** And the question it was on. */ press = useRef<PressOn>({ of: undefined, at: 0 }), /** When he pressed it, which a busy page may come to late. */ hitAt = useRef(-Infinity), dealtAt = useRef(guard.anew ? performance.now() : -Infinity);
  const [, sent] = useReducer((n: number) => n + 1, 0);
  useEffect(() => () => clearTimeout(again1.current), []);
  const at = queue.at, now1 = at ? byId.get(at) : undefined;
  // It asked him and does not any more, by no press of his: it stays as he saw it till he steps on.
  const asked = landed.current?.id === at && landed.current?.needed === true;
  if (now1 && (now1.needs || !asked || drawn.current?.id !== at) && !(drawn.current?.whole && !now1.needs && drawn.current.id === at)) drawn.current = now1;
  // A thread with more than one question, come to while the List still holds it as at an earlier press of his, is drawn as it stands now:
  // that picture has no place for his answer to the other one, nor for one he took back. Not while an answer waits to go: only the picture has it.
  const visit = useRef<{ id: string; live: boolean } | null>(null), several = useRef(new Set<string>()), of = now1?.t ?? (backTo?.id === at ? backTo?.was.t : undefined);
  if (at && of && visit.current?.id !== at) visit.current = { id: at, live: staysNow().stays.has(of.id) && (several.current.has(of.id) || asksSeveral(staysNow().stays.get(of.id)?.row)) && !heldThreads().has(of.id) && !decisionWaits(of.id, undefined) };
  const live = visit.current?.id === at && !!visit.current?.live;
  // One he came back to that is no item of its thread any more: the thread's card, what he chose in it.
  const backs = at && backTo?.id === at && !now1?.needs && (!now1 || backTo.left || live || !staysNow().stays.has(backTo.thread)) && (!now1 || live || drawn.current?.id !== at || drawn.current.whole) ? (live ? served : threads).find((t) => threadKey(t) === threadKey(backTo.was.t)) : undefined;
  if (backs && drawn.current?.t !== backs) drawn.current = { ...backTo!.was, t: backs, needs: false, whole: true };
  const cur = at && drawn.current?.id === at ? drawn.current : undefined;
  guard.shows(cur ? { id: cur.id, name: cur.name, thread: cur.t.id, next: stepTo(queue, 1).at } : null);
  // What stood in it the last time he was on it, for the one he came back to.
  const here = backTo?.id === at ? backTo : null, onIt = useRef<{ at: string; back: Did | null; visit: CardVisit } | null>(null);
  if (at && (onIt.current?.at !== at || (here && onIt.current.back !== here))) {
    const key = `${owner?.id} ${at}`;
    onIt.current = { at, back: here, visit: { helds: new Set(), stood: here ? stoodIn(visits.get(key)) : new Set() } };
    visits.set(key, onIt.current.visit);
  }
  // Kept with the view, so he comes back to it from another tab, another page and a reload.
  const atThread = cur && threadKey(cur.t), atId = cur?.id;
  useLayoutEffect(() => { if (atThread && atId) writeView(AT, node, { thread: atThread, id: atId }); }, [node, atThread, atId]);

  // Drawn again as a write of his ends, so one that did not go is met.
  useSyncExternalStore(onKeptChange, () => did.filter((d) => notSentSince(d.thread, d.at)).map((d) => d.id).join('\n'), () => '');
  useSyncExternalStore(onKeptChange, () => `${wordsOn(cur?.t.id)} ${writesOn(cur?.t.id)}`, () => '');
  const over = useSyncExternalStore(onKeptChange, () => heldOver().join(' '), () => '');
  useLayoutEffect(() => {
    // Answered on a page that ended, and not gone yet: he can still take it back here.
    const again = over.split(' ').flatMap((thread) => things.find((x) => x.asks && x.t.id === thread) ?? []);
    const past = heldBefore();
    for (const x of again) {
      const hold = claimHold(x.t.id);
      if (!hold || did.some((d) => d.hold === hold)) continue;
      if (past.has(x.t.id)) dealt.current.set(x.id, { gone: !x.needs, said: x.said, ...(way === 'thread' ? { hold } : {}) });
      setDid((d) => [...d.filter((p) => p.key !== x.id), { was: x, key: x.id, id: x.id, thread: x.t.id, name: x.name, ack: DECISION_BOX, word: heldPick(hold), at: Date.now(), hold }]);
    }
    // Said on a page that ended, and not words yet: it is on its way, so that question is not put to him again, unless it is not heard.
    for (const thread of spoken.current.splice(0)) {
      const of = things.filter((x) => x.needs && x.t.id === thread), x = of.find((y) => y.asks) ?? (of.length === 1 ? of[0] : undefined);
      if (!x) continue;
      dealt.current.set(x.id, { gone: false, said: x.said, voice: true });
      setDid((d) => [...d.filter((p) => p.key !== x.id), { was: x, key: x.id, id: x.id, thread, name: x.name, sent: true, ...(x.asks ? { asked: true as const } : {}), ack: undefined, word: 'Sent', at: Date.now() }]);
    }
    for (const [id, was] of dealt.current) {
      const x = byId.get(id);
      if (!x?.needs) dealt.current.set(id, { ...was, gone: true });
      // His again: it was let go of and needs him anew, or an agent said something on it since.
      else if (was.gone || x.said !== was.said || (was.hold && heldUntil(was.hold) === null) || (was.voice && x && unheardWrites(x.t.id).length > 0) || asksStill(was, onItsWay(x.t.id), ANSWER_FILED_MS)) dealt.current.delete(id);
    }
    // Looked at once more when the first of them has had its time, for no news may come by then.
    clearTimeout(again1.current);
    const idle = [...dealt.current.values()].flatMap((d) => (d.gone ? [] : d.idle ?? []));
    if (idle.length) again1.current = setTimeout(sent, Math.max(0, Math.min(...idle) + ANSWER_FILED_MS - Date.now()) + 50);
    // What he sent from it did not go: the next one he meets, never in place of the one he is on.
    const failed = did.filter((d) => !d.failed && notSentSince(d.thread, d.at));
    for (const d of failed) dealt.current.delete(d.id);
    if (failed.length) setDid((all) => all.map((d) => (failed.includes(d) ? { ...d, failed: true as const } : d)));
    // Tried again, and it went.
    if (did.some((d) => d.failed && !notSentSince(d.thread, d.at))) setDid((all) => all.map((d) => { if (!d.failed || notSentSince(d.thread, d.at)) return d; const { failed: _went, ...rest } = d; return rest; }));
    const held = new Set(dealt.current.keys());
    let q = failed.filter((d) => byId.has(d.id)).reduce((all, d) => comesBack(all, d.id), queue);
    q = takeIn(q, his, held);
    // A view that opened before its threads were read.
    if (!q.at && !did.length && !again.length && q.ids.length) q = goOn(q);
    if (q.at && again.some((x) => x.id === q.at && past.has(x.t.id))) q = dealtWith(q);
    if (!q.at) landed.current = null;
    if (q.at) {
      const x = byId.get(q.at), t = x?.t ?? cur?.t, stays = staysNow(), stay = t && stays.stays.get(t.id), word = (t && choseWordOf(stays, t.id)) ?? '';
      if (landed.current?.id !== q.at) landed.current = { id: q.at, stay, newest: t ? newestAll(t, x?.c) : '', needed: false, word, sent: false, boxes: stay?.boxes ?? NO_BOXES, words: wordsOn(t?.id), wrote: 0, asked: NO_BOXES, counted: NO_BOXES, skip: 0 };
      const l = landed.current;
      if (x?.needs) l.needed = true;
      // None now, or the one his Undo put back: no new choice of his.
      if (!word || (!l.needed && backTo?.id === q.at && word === backTo.had)) l.word = word;
      // An Undo of his ended it: what comes is no press of his.
      if (!stay) l.stay = undefined;
      // By a thread's words only where it is shown whole: another Request of the same thread was not written on.
      if (l.skip && wordsOn(t?.id) > l.words) { l.words += 1; l.skip -= 1; }
      const words = wordsOn(t?.id), besides = !!l.besides, spoke = (way === 'thread' && words > l.words) || besides;
      // His answer to a question kept open beside its own: he is through once nothing else he sees here is his.
      const gave = l.gave, here = !x ? [] : way === 'thread' ? ofThread(x.t).filter((y) => y.needs) : [x];
      // Each press of his counts once: what goes after that went by none.
      if (here.length > 0 && here.length < l.wrote) l.wrote = 0;
      const pressed = (stay !== l.stay && !stay?.gone) || spoke || l.wrote > 0;
      // Also with an Acknowledge of one of them that waits its moment to go: nothing else here is his, whatever the server holds yet.
      const through = (!!gave || (pressed && l.asked.size > 0)) && (!x?.needs || !here.some((y) => waitsStill(y.c, stay, l.asked)));
      // An agent closed it, or he writes on it: it is out of his line by no press of his, and stays till he steps on.
      const shut = served.find((y) => !!t && threadKey(y) === threadKey(t))?.closed, stands = (!!shut && shut.by !== 'human') || writesIn(bodyRef.current);
      l.gave = undefined;
      // Another pick on a question beside the thread's own is said by that question: one press, one line, or Z has the line with no Undo.
      if (gave) l.chose = undefined;
      if (l.needed && !x?.needs && stands && !through && !l.sent && !spoke) Object.assign(l, { stay, boxes: stay?.boxes ?? NO_BOXES, words, wrote: 0 });
      // One he came back to asks nothing: another pick on it, or words, and he is through again. An answer of his that was filed meanwhile is no press.
      if (l.sent || through || (l.needed ? !x?.needs && pressed && !stands : spoke || (!!l.chose && (pressed || writesOn(t?.id) > l.chose.sent)) || (!!l.acts && !!word && word !== l.word))) {
        const y = x ?? cur!, id = q.at, hold = claimHold(y.t.id), justDid = didBox(stay, l.stay, stay?.boxes ?? NO_BOXES, l.boxes) ?? (stay && !stay.whole ? l.last : undefined), box = justDid ?? stay?.pending?.box ?? stay?.lastBox;
        const wrote = l.sent || spoke || (box ? !!stay?.followed?.has(box) : l.wrote > 0);
        const one = { was: y, press: press.current, key: id, id, thread: y.t.id, name: y.name, ...(wrote ? { sent: true as const } : {}), ...(cur?.asks || (backTo?.id === id && backTo.asked) ? { asked: true as const } : {}), ack: gave ? WORDS : way === 'thread' ? (wrote ? undefined : box) : (wrote ? undefined : justDid) ?? ackOf(stays, y.c), had: l.word, ...(wrote && backTo?.id === id && !!l.word && word === l.word ? { say: 'Sent' } : {}), at: Date.now(), ...(hold ? { hold } : {}), ...(gave ? { say: gave.word, ...(gave.grace ? { grace: gave.grace } : {}) } : {}) };
        dealt.current.set(id, { gone: !x?.needs, said: y.said });
        // The press that ended it may have been said as a part of it a draw before, while the rest still waited: one press, one line, or its Undo leaves the other.
        const part = `${id} ${one.ack ?? (box && stay?.followed?.has(box) ? box : WORDS)}`;
        setDid((d) => [...d.filter((p) => p.key !== id && p.key !== part && !(gave && p.key === `${id} ${gave.ask}`)), { ...(hold ? {} : heldAs(d, part)), ...(gave ? choseBefore(d, `${id} ${gave.ask}`) : {}), ...named(one, stays, l) }]);
        dealtAt.current = pressedAt.current;
        q = dealtWith(q);
      } else if (l.needed && x?.needs) {
        // A part of the one he is on: said at the foot as the last thing he did, with the way back from it, while the rest of it waits.
        const on = stay && !stay.whole ? stay.boxes : NO_BOXES, came = didBox(stay, l.stay, on, l.boxes), left = [...l.boxes].filter((k) => !on.has(k));
        // The card may go at the draw after this one, with no box newly grey: what he pressed is this one then.
        if (came || left.length) Object.assign(l, { boxes: on, stay, last: came });
        if (spoke) { l.words = words; l.wrote = besides ? 0 : Math.max(1, here.length); l.besides = undefined; leaves.current = true; leaveField(); }
        // A reply to another Request of the thread is no part of this one.
        const his = came && (way === 'thread' || !stay?.followed?.has(came)) ? came : l.chose && writesOn(x.t.id) > l.chose.sent ? DECISION_BOX : undefined;
        if (gave) {
          const hold = claimHold(x.t.id);
          setDid((d) => [...d.filter((p) => p.key !== `${x.id} ${gave.ask}`), { was: x, press: press.current, key: `${x.id} ${gave.ask}`, id: x.id, part: true, thread: x.t.id, name: x.name, ack: WORDS, say: gave.word, word: gave.word, ...choseBefore(d, `${x.id} ${gave.ask}`), ...(gave.grace ? { grace: gave.grace } : {}), at: Date.now(), ...(hold ? { hold } : {}) }]);
        } else if (spoke && !besides && !his && l.boxed !== undefined && writesOn(x.t.id) <= l.boxed + 1) {
          // His words to the question grey its box a draw before they are counted: that line says them.
          l.boxed = undefined;
        } else if (his || spoke) {
          const pick = his === DECISION_BOX && !!choseWordOf(stays, x.t.id, his)?.startsWith(CHOSE_WORD);
          l.boxed = his === DECISION_BOX && !spoke ? writesOn(x.t.id) : undefined;
          const hold = claimHold(x.t.id), wrote = (spoke && !pick) || !!stay?.followed?.has(his!);
          const one = { was: x, press: press.current, key: `${x.id} ${his ?? WORDS}`, id: x.id, part: true as const, thread: x.t.id, name: x.name, ...(wrote ? { sent: true as const } : {}), ack: his ?? WORDS, at: Date.now(), ...(hold ? { hold } : {}) };
          setDid((d) => [...d.filter((p) => p.key !== one.key && p.key !== `${x.id} ${WORDS}`), { ...(hold ? {} : heldAs(d, one.key)), ...named(one, stays, l) }]);
        } else if (left.length) {
          // His again (an Undo on the card itself), not only let go of after its minute.
          const live = new Set(ofThread(x.t).flatMap((y) => boxesIn(y.c)).flatMap((b) => (b.kind === 'decision' ? [DECISION_BOX] : b.ack ? [b.ack.id] : [])));
          // What he chose is filed: the picture lets go of it as the thread takes it up, and that is no Undo.
          const stands = (p: Did) => !!p.word?.startsWith(CHOSE_WORD) && pickFiled(rowOf(x.t), (label) => choseWord(label) === p.word);
          const his1 = (p: Did) => p.part && p.id === x.id && live.has(p.ack!) && left.includes(p.ack!) && !stands(p);
          if (did.some(his1)) setDid((d) => d.filter((p) => !his1(p)));
        }
      }
    }
    if (q !== queue) setQueue(q);
  });

  // One dealt with elsewhere, or that he came back to, goes as he steps on.
  const overHere = !!cur && !now1?.needs, elsewhere = overHere && asked;
  const closed = elsewhere && [served.find((t) => threadKey(t) === threadKey(cur.t)), staysNow().stays.get(cur.t.id)?.row, now1?.t, cur.t].some((t) => !!t?.closed);
  // More words on the thread he is on, come since he came to it: said over the card, and brought in sight at his press.
  const fresh = cur && landed.current?.id === at ? ofThread(cur.t).filter((x) => x.needs && !guard.skipped.some((y) => y.id === x.id) && newestIn(x.said) > landed.current!.newest && !dealt.current.has(x.id)) : [];
  // An answer that came into a Request he sees makes no thing of its own: it is news of that one.
  const news1 = !fresh.length && cur && now1?.needs && landed.current?.id === at && (way === 'thread' ? newestOn(cur.t) : newestSaid(now1.c)) > landed.current.newest ? [now1] : fresh;
  // Words he is writing are never taken out of his hands.
  const [wroteOn, setWroteOn] = useState<string | null>(null);
  const step = useLeanCallback((by: 1 | -1) => { dealtAt.current = -Infinity; unfolding.current = null; setOn(null); setQueue((q) => (overHere && (by === 1 || q.ids.length < 2) ? dealtWith(q) : stepTo(q, by))); }, [overHere]);
  // One he was through with that asks him again and stands here: what he did on it before is no last thing of its own.
  const foot = did.filter((d) => !!d.part || d.id !== at || !now1?.needs || !!d.hold), lastDid = foot[foot.length - 1];
  // What waits its ten seconds goes out as he left it: that something was said on it since, or that it was closed, is said beside its Undo.
  const changed = new Set(foot.filter((d) => { const t = served.find((y) => threadKey(y) === threadKey(d.was.t)); return !!t && (newestOn(t) > newestOn(d.was.t) || (!!t.closed && t.closed.by !== 'human' && !d.was.t.closed)); }).map((d) => d.key));
  // An Undo pressed before its press was filed is done once it is.
  const [owed, setOwed] = useState<Did | null>(null), can = useAckStaysOf((m) => !!owed && ackFiled(m, owed));
  useEffect(() => { if (owed && can) { setOwed(null); undo?.(owed.thread, owed.ack); } }, [owed, can, undo]);
  // The question he is on by his own act: back to what he chose, or an answer he took back.
  const [onSet, setOn] = useState<OnQuestion | null>(null), onQ = isOn(onSet, at, did) ? onSet : null;
  // One he comes back to for what he chose there, which went: that comes in sight as soon as the card has it, till he presses something.
  const toPick = useRef<Did | null>(null), forPick = useRef<string | null>(null);
  useEffect(() => { if (onSet && !onQ) setOn(null); }, [onSet, onQ]);
  /** What went by his press before on question `key`: an Undo of the newer one leads to it again. */
  const choseBefore = (all: readonly Did[], key: string): Pick<Did, 'before'> => { const p = all.find((x) => x.key === key), before = p && (p.failed || canUndo(p)) ? p.before : p; return before ? { before } : {}; };
  const canUndo = (d: Did) => (!!d.hold && heldUntil(d.hold) !== null) || (!!d.grace && ackWaits(d.grace)) || decisionWaits(d.thread, d.ack) || ackFiled(staysNow(), d) || (d.word === ACK_WORD && staysNow().stays.has(d.thread));
  /** What he chose of `d` in sight on the card on show, and the numbers its options'. */
  const showPick = (d: Did, atOnce = false): boolean => {
    const body = bodyRef.current, word = saysNow(staysNow(), d);
    if (!body || !word.startsWith(CHOSE_WORD)) return false;
    const its = pickedOn(body, { word, of: d.press?.of });
    if (its) toSee(body, its, false, atOnce);
    return !!its;
  };
  /** His pick stands in a line that folded since: each line over it is opened, and no other. */
  const unfolding = useRef<Did | null>(null);
  const unfoldTo = async (d: Did) => {
    const word = saysNow(staysNow(), d), its = (x: OrgThread) => threadKey(x) === threadKey(d.was.t), t = served.find(its) ?? threads.find(its);
    if (!t || !word.startsWith(CHOSE_WORD)) return;
    unfolding.current = d;
    // A line in a line: the Request's, then the one in it. Each is turned once; what it holds may be drawn some frames later.
    const turned = new Set<string>();
    for (let n = 0; n < UNFOLD_FRAMES; n++) {
      const body = bodyRef.current, line = body && foldOver(body, t, (label) => word === choseWord(label)), key = line?.textContent ?? '';
      if (!body || unfolding.current !== d) return;
      if (line && !turned.has(key)) {
        turned.add(key);
        line.click();
        // Any press on the card ends what he came back for; this one is part of it.
        unfolding.current = d;
        forPick.current = at;
      }
      await new Promise((r) => requestAnimationFrame(r));
      // The line he opened by it holds its place no more: what was in it is where he goes.
      if (!line && turned.size > 0) { tellKeeperOf(body); if (showPick(d, true)) return; }
    }
  };
  // When he last scrolled it himself: by the wheel, a finger or a key of the browser's own.
  const handAt = useRef(-Infinity), byHand = (key?: string) => { if (!key || /^(Page|Home|End|Arrow(Up|Down)| $)/.test(key)) handAt.current = performance.now(); };
  /** Of an answer he took back, its question was brought in sight. */
  const shownOn = useRef<OnQuestion | null>(null);
  const back = useLeanCallback((d: Did) => {
    // A part of the one on show: that part is his again, and he stays where he is.
    const here = d.part && d.id === at;
    dealtAt.current = handAt.current = -Infinity;
    const said = saysNow(staysNow(), d), can = canUndo(d), chose = !can && said.startsWith(CHOSE_WORD), prior = can ? d.before : undefined, stood = prior ? saysNow(staysNow(), prior) : said;
    // He is on that question from here on, whatever the card draws first (one-card-question.ts): what he chose there, or chose before this, or it asks him again.
    setOn((can ? d.press?.of || stood.startsWith(CHOSE_WORD) : chose) ? { at: d.id, why: chose || (prior && stood.startsWith(CHOSE_WORD)) ? 'chose' : 'again', of: d.press?.of, word: stood, since: Date.now() } : null);
    // It went, and the card stays: what he chose comes in sight, and the numbers are its options'.
    if (here && !can) { if (!showPick(d)) void unfoldTo(d); return; }
    // A part of another card that went is taken back by nothing: its line stays, and he is led to what he chose.
    const went = !!d.part && chose;
    if (!went) setDid((all) => all.flatMap((x) => (x.key !== d.key ? [x] : prior ? [prior] : [])));
    // Taken back, what stood before is his choice again; only looked at again, the same option pressed anew is a new one.
    let undone = true;
    if ((d.hold && takeBackHeld(d.hold)) || (d.grace && undoAck(d.grace))) { /* nothing of it went */ } else if (decisionWaits(d.thread, d.ack) || ackFiled(staysNow(), d)) undo?.(d.thread, d.ack);
    else if (d.word === ACK_WORD && staysNow().stays.has(d.thread) && !ackFiled(staysNow(), d)) setOwed(d);
    else undone = false;
    if (here) return;
    dealt.current.delete(d.id);
    landed.current = drawn.current = null;
    toPick.current = chose ? d : null;
    forPick.current = chose ? d.id : null;
    visit.current = null;
    setBackTo(undone ? d : { ...d, had: undefined });
    setQueue((q) => takenBack(q, d.id));
  }, [undo, staysNow, at, did]);
  const threadOf = (id: string) => threads.find((t) => t.id === id), nameOf = (id: string) => threadOf(id)?.title;
  const open = (thread: string) => { const x = things.find((y) => y.t.id === thread); if (x) show(x.id); };
  // Words he left on one that is in the line no more: its whole card, those words in its field.
  const openLeft = (t: OrgThread) => {
    const of = byConversation([t], shared, now, facts, made);
    const boxes = of.flatMap(boxesIn);
    // With no box to reply on, they stand at the closed card's end, where they are kept.
    if (boxes.length || !t.closed) unsentInto(t.id, boxes.map((b) => b.key), of[0] && boxesIn(of[0]).at(-1)?.key);
    const id = threadKey(t);
    landed.current = drawn.current = null;
    setBackTo({ was: { id, t, c: { id, t, b: null } as unknown as Conversation, decides: false, asks: false, needs: false, name: t.title, said: '' }, key: id, id, thread: t.id, name: t.title, ack: undefined, word: '', at: Date.now(), left: true });
    setQueue((q) => takenBack(q, id));
  };
  const show = (id: string) => { dealtAt.current = -Infinity; setQueue((q) => takenBack(q, id)); };

  const viewRef = useRef<HTMLDivElement>(null), bodyRef = useRef<HTMLDivElement>(null);
  // Esc closed an empty Reply (open-reply.tsx restOn), or his words went and the rest of the thread waits: the caret leaves the emptied field, so his keys are the card's again, till he presses a field himself.
  const leaves = useRef(false);
  const leaveField = () => { const on = document.activeElement; if (on && bodyRef.current?.contains(on) && (isResting(on) || (leaves.current && isEmptyField(on)))) bodyRef.current.focus({ preventScroll: true }); };
  const [, seen] = useReducer((n: number) => n + 1, 0);
  // By each of the readings that make it news: with one of them left out it would be news at every draw, and the view drawn without end.
  const passNews = (l: { newest: string }) => { l.newest = [l.newest, newestAll(cur!.t, now1?.c, news1.map((y) => y.said))].sort().pop()!; };
  const showFresh = () => {
    const x = news1[0]!, body = bodyRef.current, l = landed.current, from = l?.newest ?? '';
    // Another thing of the line: it comes next to this one. Else it is on this card, further down.
    if (way === 'request' && x.id !== at) { if (elsewhere) step(1); show(x.id); return; }
    // None of it is drawn: the card holds it back behind the key of its head ("New" of the bar), which draws it and goes to it. It is news till he has had it.
    const head = [...(body?.querySelectorAll<HTMLElement>('[data-said-at]') ?? [])].some((el) => el.dataset.saidAt! > from) ? null : body?.querySelector<HTMLElement>('[data-testid="thread-light-news"]');
    if (head) { head.click(); return; }
    if (l) passNews(l);
    const last = boxesIn(x.c).at(-1)?.key;
    const to = [...(body?.querySelectorAll<HTMLElement>('[data-needs-him][data-said-at]') ?? [])].find((el) => el.dataset.saidAt! > from) ?? body?.querySelector(`[data-entry="${CSS.escape(last ?? '')}"]`) ?? [...(body?.querySelectorAll('[data-needs-him]') ?? [])].pop();
    if (to) toSee(body, to, true);
    seen();
  };
  useFill(viewRef, root);
  const wayWas = useRef<CardWay | null>(null);
  // It comes in sight again (another tab of the pane, another page and back): what his pointer pressed for that has no use of its keys.
  const takeFocus = useLeanCallback(() => { const on = document.activeElement; if (!on || on === document.body || (!on.closest(NOT_LEFT) && !on.matches(':focus-visible') && onlyView(viewRef.current))) bodyRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const el = viewRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let had = el.clientWidth > 0;
    const ro = new ResizeObserver(() => { const has = el.clientWidth > 0; if (has && !had) takeFocus(); had = has; });
    ro.observe(el, { box: 'border-box' });
    return () => ro.disconnect();
  }, [takeFocus]);
  // Each comes at its start, and the focus with it, so his keys act on what he sees: from the card before, from the key that opened
  // this view or its way and the empty field that key left the caret in, never from words he writes elsewhere or the keys he steps with.
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTop = 0;
    pinUnderWords(el);
    // A whole thread that asks him opens at its question, where that is not in sight from the start: what he reads there comes after it.
    if (way === 'thread' && cur?.asks) {
      const row = sweepOptionsOf(el)[0], box = row?.closest('.org-thread-box-choices')?.parentElement ?? row, view = el.getBoundingClientRect();
      // Under the lines that stay pinned over it: the thread's name, and its Request's.
      const over = pinnedOver(el, row) + 12;
      // The row under the pane may come with this one.
      if (row && box && row.getBoundingClientRect().bottom > view.bottom - (belowRef.current ? 0 : 36)) el.scrollTop = Math.max(0, box.getBoundingClientRect().top - view.top - over);
    }
    // Words he began there and has not sent: it opens at them, or they look lost.
    const words = begunIn(el), low = words ? (words.closest('.reply-composer') ?? words).getBoundingClientRect().bottom - el.getBoundingClientRect().bottom : 0;
    if (words && low > -12) el.scrollTop += low + 24;
    if (toPick.current?.id === at) { if (showPick(toPick.current, true)) toPick.current = null; else void unfoldTo(toPick.current); }
    const on = document.activeElement, came = wayWas.current === null, turned = came ? opened && !guard.anew : wayWas.current !== way;
    wayWas.current = way;
    if (!on || on === document.body || el.contains(on) || (root.current?.contains(on) && on.matches('button, [role="radio"]') && !on.matches('.one-card-nav > .btn-icon')) || (turned && isEmptyField(on))) el.focus({ preventScroll: true });
    else if (came) takeFocus();
  }, [at, way]); // eslint-disable-line react-hooks/exhaustive-deps -- as another one comes, never as he acts on this one
  // Something of his further down: his press brings it in sight, so he never looks for it. What he pressed, and what stands around it: the key itself may go with the press.
  const pressedOn = useRef<readonly Element[]>([]), undid = useRef(false), /** When he last did something on it: what he has left comes in sight for that alone. */ actedAt = useRef(-Infinity);
  const pickNow = cur && staysNow().stays.get(cur.t.id)?.word, pickWas = useRef<{ at: string | null; word?: string; n?: number }>({ at: null }), did1 = useAckStaysOf((m) => (cur ? m.stays.get(cur.t.id)?.boxes.size ?? 0 : 0));
  const left = cur && now1?.needs ? greys + (staysNow().stays.get(cur.t.id) ? `${pickNow ?? ''} ${did1} pressed` : '') : '';
  useEffect(() => {
    const body = bodyRef.current, changed = pickWas.current.at === at && !!pickWas.current.word && !!pickNow && pickWas.current.word !== pickNow;
    // Its grey ended by itself: no press.
    const fewer = pickWas.current.at === at && did1 < (pickWas.current.n ?? 0);
    pickWas.current = { at, word: pickNow || undefined, n: did1 };
    // He came back to it for what he chose: that is what he sees.
    // Nor is what the server answers of it later: his pick goes out ten seconds on, and he reads somewhere else by then.
    // Nor for his Undo: what he took back is his again where he pressed it, and nothing leads him on.
    if (!left.endsWith('pressed') || fewer || undid.current || !body || forPick.current === at || performance.now() - actedAt.current > ACTED_MS) return;
    // The next one down from where he pressed, as he reads, a question among them. Only with none left there, one above it, the unseen first.
    const shown = (el: Element) => el.getClientRects().length > 0, answers = [...body.querySelectorAll<HTMLElement>('[data-needs-him]')].filter(shown), asks = sweepOptionsOf(body, false, true).filter((b, i, all) => b.closest('.org-answer-options') !== all[i - 1]?.closest('.org-answer-options'));
    const from = pressedOn.current.find((el) => el.isConnected), after = (el: Element) => (from ? !!(from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) : el.getBoundingClientRect().top >= body.getBoundingClientRect().top + pinnedOver(body, el) - 4);
    const down = changed ? undefined : [...answers, ...asks].filter(after).sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))[0];
    pressedOn.current = [];
    const up = down ? null : unseenAbove(body);
    if (up) { toSee(body, up, true); return; }
    const next = down ?? answers[0] ?? asks[0];
    if (!next) return;
    // He changed his pick: the answer the card stays for comes again from its start, as at his first pick.
    const each = next.closest('[data-each]') ?? next, whole = next.matches('button') ? each : next.closest('.org-thread-box') ?? next, first = each.querySelector('.org-answer-options button') ?? whole.querySelector('.org-answer-options:not(:has([data-chosen])) button');
    // From the start of its Request, where its choices are in sight with it; under a long answer, from its own words.
    const far = !!first && first.getBoundingClientRect().bottom - whole.getBoundingClientRect().top > body.clientHeight * 0.8, box = far || !first ? each : whole;
    if (changed) toSee(body, next, true); else toSee(body, box, !!first && !inSight(body, first));
  }, [left]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each press of his on it
  const onItsWay = (t: string): boolean => heldThreads().has(t) || decisionWaits(t, undefined) || keptWrites().some((w) => w.thread === t && !w.refused && !w.unheard);
  /** His last pick there is on its way, or no read of the thread holds it yet: none can take its place, and the numbers wait for it. */
  const pickOut = (t: OrgThread): boolean => {
    const word = did.filter((d) => d.thread === t.id && !d.failed).map((d) => saysNow(staysNow(), d)).filter((w) => w.startsWith(CHOSE_WORD)).pop(), last = did.filter((d) => d.thread === t.id).pop();
    return !heldThreads().has(t.id) && (keptWrites().some((w) => w.thread === t.id && !w.refused && !w.unheard) || (!!word && !!last && Date.now() - last.at < ANSWER_FILED_MS && !pickFiled(served.find((x) => threadKey(x) === threadKey(t)) ?? t, (label) => choseWord(label) === word)));
  };
  const keysNow = (): (CardKeys & { /** He asked to change a choice that takes no other one now. */ stuck?: boolean }) | null => {
    const body = bodyRef.current;
    // To change a pick: the numbers are that question's till he answers another or steps on.
    if (!body || !cur) return null;
    const his = onQ ? optionsOn(body, onQ) : [];
    const out = pickOut(cur.t);
    // An agent said more since, so that choice takes no other one: the numbers are nobody's then, or the next he presses answers the question beside it.
    const stuck = onQ?.why === 'chose' && his.length > 0 && !out && !his.some(pressable);
    // Its options keep the numbers where they are out of his sight too, brought there by a press for the news: a number leads back to them first.
    const keys = cardKeysOf(body, his.length ? his : !onQ && backTo?.id === at && !now1?.needs ? decidedOptionsOf(body) : [], out, stuck ? 'fixed' : !!onQ && !his.length), says = micRef.current?.sendKey(), spoken = says?.closest('.reply-composer, .answer-box')?.querySelector<HTMLElement>('textarea'), voice = micRef.current?.micOf(spoken ?? keys.words) ?? null;
    // He spoke: Enter sends that, whatever else it would press, and V is the mic of that field.
    return { ...keys, stuck, voice, ...(says ? { enter: { key: says, of: says, closes: false } } : {}) };
  };
  // Each card that comes to him, and each thing he does on one that stays (never a grey that ends by itself, nor what he did on his phone); one he came back to opens no mic.
  const mine = did[did.length - 1];
  const mic = useCardVoice({ body: useLeanCallback(() => bodyRef.current, []), turn: at && !elsewhere && backTo?.id !== at ? `${at} ${mine?.key ?? ''} ${mine?.at ?? ''}` : '', words: () => keysNow()?.words ?? null }), micRef = useRef(mic);
  micRef.current = mic;
  // His Enter before this one: the next of a fast row of them, which read answers or bring a long one on, never closes a question.
  const enterAt = useRef(-Infinity);
  // The question Enter would close now: since when, whether an Enter of his brought it or its end in sight, and whether one showed it to him since (lightUp).
  const closing = useRef<{ of: Element | null; at: number; by: boolean; lit?: boolean }>({ of: null, at: 0, by: false });
  const onKeyDown = (e: CardPress) => {
    const el = e.target as HTMLElement, body = bodyRef.current, at0 = inputPressedAt(e), inRow = at0 - enterAt.current < SETTLE_MS * 2;
    if (e.key === 'Enter') enterAt.current = at0;
    if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || !body) return;
    if (el.closest('textarea, input, select, [contenteditable="true"]')) {
      // Out of the field, his words kept in it: the keys are the card's again.
      if (e.key === 'Escape' && body.contains(el) && !isImeKey(e.nativeEvent ?? (e as unknown as globalThis.KeyboardEvent))) { e.preventDefault(); e.stopPropagation(); body.focus({ preventScroll: true }); }
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); mic.leaving(() => step(e.key === 'ArrowRight' ? 1 : -1)); return; }
    if (e.key.toLowerCase() === 'z') {
      if (lastDid) { e.preventDefault(); mic.leaving(() => back(lastDid)); }
      return;
    }
    const digit = /^[0-9vV]$/.test(e.key), enter = e.key === 'Enter';
    if ((!digit && (!enter || el.closest(PRESSABLE))) || early(e)) return;
    if (enter) hadAtPress(body);
    if (!cur) { if (enter && rest(queue) > 0) { e.preventDefault(); setQueue(goOn); } return; }
    const keys = keysNow()!;
    if (e.key.toLowerCase() === 'v') { if (!elsewhere || mic.now === 'open' || mic.now === 'said') { e.preventDefault(); mic.press(); } return; }
    if (enter && mic.sendKey()) { e.preventDefault(); const { key, target, timeStamp } = e; mic.send(() => onKeyDown({ key, target, timeStamp, defaultPrevented: false, repeat: false, metaKey: false, ctrlKey: false, altKey: false, preventDefault: NOTHING, stopPropagation: NOTHING })); return; }
    // Its own row of the options has the number after theirs on the lighter card, and 0 everywhere.
    if (e.key === '0' || (light && keys.options.length > 0 && Number(e.key) === keys.options.length + 1 && !!keys.words)) {
      if (!keys.words) return;
      e.preventDefault();
      if (!keys.words.matches('textarea')) { keys.words.click(); return; }
      keys.words.focus();
      return;
    }
    if (elsewhere) { if (enter) { e.preventDefault(); if (news1.length) showFresh(); else mic.leaving(() => { step(1); dealtAt.current = inputPressedAt(e); }); } return; }
    if (digit) {
      const key = keys.options[Number(e.key) - 1];
      // The second of two quick presses was for the question of the first, which answered it or only led him to what is new: the numbers are another's by now.
      if (key && press.current.of !== undefined && inputPressedAt(e) - hitAt.current < CAME_MS && questionAt(key) !== press.current.of) { e.preventDefault(); return; }
      if (key) { press.current = { of: questionAt(key), at: Date.now() }; hitAt.current = inputPressedAt(e); }
      if (newsFirst(key)) { e.preventDefault(); return; }
      // An option out of sight comes in sight, and that is all: he never picks what he does not see.
      if (key) { e.preventDefault(); if (!inSight(body, key)) toChoices(key); else key.click(); }
      return;
    }
    // What stands unread over what he sees comes first: its own key may be in sight, and the question he has read is not all there is.
    if (unseenAbove(body)) { e.preventDefault(); toAbove(); return; }
    const x = keys.enter;
    if (!x) {
      const more = unopenedIn(body);
      if (more) { e.preventDefault(); toSee(body, more); }
      return;
    }
    e.preventDefault();
    if (x.closes) {
      // Closing a question picks none of its options, so it is never what a press for something else does. Words he began there come first, and
      // no Enter outside the field sends them or puts him in it, where the next of the row would: they are shown, and 0 goes on with them.
      const begun = begunIn(x.of);
      if (begun) { if (!inSight(body, begun)) toSee(body, begun); lightUp(begun.closest('.reply-composer') ?? begun); return; }
      if (newsFirst()) return;
    }
    // Never what he has not seen: a long one comes on by a page first, and is done with at its end.
    const more = x.of.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom;
    const brings = () => { if (x.closes) Object.assign(closing.current, { at: at0, by: true, lit: false }); };
    if (more > 8) { brings(); actedAt.current = -Infinity; body.scrollBy(0, Math.min(more + 8, body.clientHeight - 72)); return; }
    if (!inSight(body, x.key)) { brings(); toSee(body, x.of); return; }
    // One an Enter brought is shown by the next, once, and closed by the one after: never by a fast row, never dead at a calm pace.
    const c = closing.current;
    if (x.closes && (inRow || (c.by && !c.lit && at0 - c.at < READ_MS))) { c.lit = true; lightUp(x.of.querySelector('.org-answer-options') ?? x.key); return; }
    x.key.click();
  };
  // With the focus nowhere (what held it went) its keys act all the same: he pressed here last, it is the one such view in sight, and
  // the page's own rule for a bare key (page-shortcut.ts) says it is no one else's.
  const pressed = useRef(onKeyDown);
  pressed.current = onKeyDown;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!/^([0-9zZvV]|Enter|ArrowLeft|ArrowRight)$/.test(e.key) || e.target !== document.body || !pressedIn.current || pageShortcutBlocked(e, viewRef.current)) return;
      if (!onlyView(viewRef.current)) return;
      bodyRef.current?.focus({ preventScroll: true });
      pressed.current(e);
    };
    // Its keys are drawn faint while they are not the card's: he writes, or is elsewhere on the page; and Enter while it is a key's he stands on.
    const says = () => {
      const on = document.activeElement, view = viewRef.current, nowhere = !on || on === document.body;
      view?.toggleAttribute('data-keys', nowhere ? pressedIn.current : view.contains(on) && !on!.closest('textarea, input, .wn-input'));
      view?.toggleAttribute('data-on-key', !nowhere && view.contains(on) && !!on!.closest(PRESSABLE));
    };
    const later = frameLater(says);
    // His click on the view's own key while the view stands: he goes on by its keys. On a way of it too, where that key took the focus (the one
    // that is on already among them): an arrow changes the card then, not the way.
    const onClick = (e: Event) => { const x = e.target instanceof Element && root.current?.contains(e.target) ? e.target : null; if (x?.closest('[data-testid="org-threads-view-card"]') || (x?.closest('[data-testid^="org-threads-card-"]') && document.activeElement?.matches('[role="radio"]'))) bodyRef.current?.focus({ preventScroll: true }); };
    says();
    document.addEventListener('click', onClick);
    window.addEventListener('keydown', onKey);
    document.addEventListener('focusin', later); document.addEventListener('focusout', later); document.addEventListener('pointerdown', later);
    return () => { later.cancel(); document.removeEventListener('click', onClick); window.removeEventListener('keydown', onKey); document.removeEventListener('focusin', later); document.removeEventListener('focusout', later); document.removeEventListener('pointerdown', later); };
  }, [root]);
  // Words came on it since he came to it: they are in sight before he closes what stood there, or reads all of it at once.
  // What he has had on his screen by the page's one record of it, or stands there now, he has seen: the press is his answer.
  const newsHere = !elsewhere && news1.some((x) => way === 'thread' || x.id === at);
  const hadNews = () => {
    const l = landed.current, body = bodyRef.current;
    if (!l || !body || newsUnseen(body, l.newest)) return false;
    passNews(l); seen();
    return true;
  };
  // `option`: the choice he presses, which no other question's coming holds back (had-on-screen.ts newsUnseen).
  const newsFirst = (option?: Element | null) => {
    if (!newsHere || hadNews() || (option && landed.current && !newsUnseen(bodyRef.current!, landed.current.newest, option))) return false;
    showFresh();
    return true;
  };
  // Nor does the bar go on saying "1 new" of it: that goes as the one in the card's head does, by the same record.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!newsHere || !body || hadNews()) return undefined;
    const mo = new MutationObserver(() => { if (hadNews()) mo.disconnect(); });
    // What the card held back is drawn by the card alone, and in his sight from the start it is never marked as unseen: that it came in is all there is to hear.
    mo.observe(body, { subtree: true, childList: true, attributes: true, attributeFilter: [UNSEEN] });
    return () => mo.disconnect();
  });
  // The second of two quick presses was made for the card before: no key of the one that just came takes it. By the press, not by when the card came.
  const early = (e: { timeStamp: number }) => { const at = inputPressedAt(e); if (at - dealtAt.current < SETTLE_MS) return true; pressedAt.current = at; toPick.current = forPick.current = unfolding.current = null; return false; };
  // One closed or handled elsewhere that he still writes on keeps its field, and nothing else of it takes a press.
  const outOfUse = (e: { target: EventTarget }) => elsewhere && !(e.target as Element).closest('.wn-input, textarea, .reply-composer, .answer-box, .org-thread-reopen');
  // Every press of the view but one on the field he speaks in: his words are in it before anything else happens.
  const onPress = (e: ReactMouseEvent) => {
    const hit = e.target as Element;
    if (mic.pressing(hit, !outOfUse(e) && !!hit.closest(`.org-answer-options, ${READS_ALL}`))) { e.preventDefault(); e.stopPropagation(); }
  };
  const onClickCapture = (e: ReactMouseEvent) => {
    const hit = e.target as Element;
    // The mic, or its field, opened with the card that came: no press of his.
    if (!e.isTrusted && hit.closest('.mic-btn, .reply-open-plain')) return;
    press.current = { of: questionAt(hit), at: Date.now() };
    // The click a number key makes has the time of that key.
    if (e.isTrusted) hitAt.current = inputPressedAt(e);
    // A press on the card's head, which folds a card of the List, hands the keys back: here the card is all there is.
    if (e.detail && (e.target as Element).closest('.org-thread-head') && !(e.target as Element).closest('button, a, input, textarea')) { e.preventDefault(); e.stopPropagation(); bodyRef.current?.focus({ preventScroll: true }); return; }
    // Another option of a decision he answered on a card that stays: the answer it stays for is unread still.
    const row = !outOfUse(e) && !early(e) ? (e.target as Element).closest('.org-answer-options') : null, other = row?.querySelector('[data-chosen]') ? [...row.querySelectorAll('button:not([data-chosen])')].find((b) => b.contains(e.target as Node)) : undefined, changes = !!other && !!now1?.needs;
    if (landed.current && (row || (e.target as Element).closest(READS_ALL))) landed.current.acts = true;
    if (other && landed.current) { landed.current.chose = { label: labelOf(other), sent: writesOn(cur?.t.id), skips: changes }; }
    keepUnread(changes ? now1!.t.id : null);
    // It goes the way of words, and is none: its line is the pick's, with the wait and the Undo of it.
    if (changes && landed.current) landed.current.skip += 1;
    pressedIn.current = true; if (outOfUse(e) || early(e) || ((e.target as Element).closest(READS_ALL) && newsFirst((e.target as Element).closest('.org-answer-options')))) { e.preventDefault(); e.stopPropagation(); return; }
    // An option is his answer to that one question, whatever else came: it counts, and the new words, unread still, come in sight after it.
    pressedOn.current = ancestorsOf(e.target as Element, bodyRef.current);
    if (row || (e.target as Element).closest(ANSWERS_IT)) actedAt.current = performance.now();
    undid.current = !!(e.target as Element).closest('.thread-ack-stay-key');
  };
  // A key held down is one press: it does not answer the next card.
  const onKeyDownCapture = (e: KeyboardEvent<HTMLElement>) => { leaves.current = false; if (!(e.target as Element).closest('textarea, input, [contenteditable="true"]')) byHand(e.key); if (e.key === 'Enter') { press.current = { of: questionAt(e.target as Element), at: Date.now() }; hitAt.current = inputPressedAt(e); if ((e.target as Element).matches('.org-thread-box-choices textarea')) actedAt.current = performance.now(); } if (e.key === 'Enter' && !e.repeat && elsewhere && outOfUse(e)) { enterAt.current = inputPressedAt(e); e.preventDefault(); e.stopPropagation(); if (news1.length) showFresh(); else { step(1); dealtAt.current = inputPressedAt(e); } } else if ((e.key === 'Enter' || e.key === ' ') && !(e.target as HTMLElement).closest('textarea, input, select, [contenteditable="true"]') && (e.repeat || outOfUse(e) || early(e))) { e.preventDefault(); e.stopPropagation(); } else if (e.key === 'Enter') pressedAt.current = inputPressedAt(e); };
  // Where he was last, by a press or by the focus. The key he pressed left the card with his press: his keys still act on what he sees.
  const pressedIn = useRef(false);
  useEffect(() => { const off = (e: Event) => { pressedIn.current = !!viewRef.current?.contains(e.target as Node); }; for (const on of ['pointerdown', 'focusin']) document.addEventListener(on, off, true); if (viewRef.current?.contains(document.activeElement)) pressedIn.current = true; return () => { for (const on of ['pointerdown', 'focusin']) document.removeEventListener(on, off, true); }; }, []);
  // So does one that goes out of use with the focus in it: the browser drops that focus after this draw, with no word of it.
  useLayoutEffect(() => { const on = document.activeElement; if ((pressedIn.current && on === document.body) || (on !== bodyRef.current && bodyRef.current?.contains(on) && on!.closest('[inert]'))) bodyRef.current!.focus({ preventScroll: true }); });
  // Stepped by the pointer, the keys are the card's; by the keyboard, the arrow's still.
  const stepKey = (by: 1 | -1) => (e: ReactMouseEvent) => { mic.leaving(() => step(by)); if (e.detail) bodyRef.current?.focus({ preventScroll: true }); };
  // What he sends from it: the next one comes at once, his words on their way.
  const stood = useMemo(() => stoodFor(at, landed, sent), [at, sent]), onStood = useLeanCallback((thread: string, s: SentInPlace, on: boolean) => { const l = landed.current; if (on) actedAt.current = performance.now(); if (on && l?.id === at && way === 'request' && cur && leftAfter(rowOf(cur.t), cur.c, s)) { l.besides = true; sent(); } else stood(thread, s, on); }, [stood, at, way, cur, served]);
  // By the thread as it is now: what he looks at may be a picture of it, with the question he answered open in it still.
  const rowOf = (t: OrgThread): OrgThread => served.find((x) => threadKey(x) === threadKey(t)) ?? t;
  const leavesOpen = useLeanCallback((t: OrgThread, about?: string): readonly string[] => leftByReply(rowOf(t), onQ?.why === 'chose' && t.id === cur?.t.id, about), [onQ, cur, served]);
  const onGave = useLeanCallback((thread: string, ask: string, gave: Omit<Gave, 'ask'> | null) => {
    const l = landed.current;
    // It did not go, or he took it back: that question is his again. What of it is counted as his words on the thread is skipped there once.
    if (!gave) setDid((d) => d.filter((p) => !p.key.endsWith(` ${ask}`)));
    if (!l || drawn.current?.t.id !== thread) return;
    if (gave) actedAt.current = performance.now();
    if (gave) { several.current.add(thread); l.gave = { ...gave, ask }; l.asked = new Set(l.asked).add(ask); if (gave.counts && !l.chose?.skips) { l.skip += 1; l.counted = new Set(l.counted).add(ask); } } else if (l.asked.has(ask)) { const less = (of: ReadonlySet<string>) => new Set([...of].filter((k) => k !== ask)); if (l.counted.has(ask)) l.skip = Math.max(0, l.skip - 1); l.asked = less(l.asked); l.counted = less(l.counted); }
    sent();
  }, []);

  // A thread has one field, on the Request he opened it on, else on its first here (as By conversation, ThreadTimeList.tsx).
  const [fieldAt, setFieldAt] = useState<ReadonlyMap<string, string>>(new Map());
  const onField = useLeanCallback((thread: string, id: string | null) => setFieldAt((m) => { const next = new Map(m); if (id) next.set(thread, id); else next.delete(thread); return next; }), []);
  const holds = !!cur && [cur.id, cur.c.id].includes(fieldAt.get(cur.t.id) ?? things.find((x) => x.needs && x.t.id === cur.t.id)?.id ?? cur.id);
  const begun = useSyncExternalStore(onDraftKeys, () => !!cur && draftHolds(cardDraftKey(cur.t.id)), () => false);

  // The choices of a question further down, or the end of an answer whose key already stands at the foot: said over the foot, and brought in sight at his press.
  const [below, setBelow] = useState<'Choices' | 'More' | null>(null);
  // A card longer than the pane keeps a row under it for that, so it lies on nothing and nothing moves as it comes and goes.
  const [longer, setLonger] = useState(false), belowRef = useRef<HTMLDivElement>(null);
  // By the very answer his press just drew, it may be: that one was brought in sight with no such row yet, which then took its last line.
  const brought = useRef<{ el: HTMLElement; at: number } | null>(null);
  useEffect(() => {
    const view = viewRef.current, is = (e: Event) => { brought.current = { el: (e as CustomEvent<HTMLElement>).detail, at: performance.now() }; };
    view?.addEventListener(NEWS_SHOWN, is);
    return () => view?.removeEventListener(NEWS_SHOWN, is);
  }, []);
  useLayoutEffect(() => {
    const was = brought.current, body = bodyRef.current;
    if (!longer || !body || !was?.el.isConnected || performance.now() - was.at > 1000) return;
    if (was.el.getBoundingClientRect().bottom > body.getBoundingClientRect().bottom) jumpTo(was.el, { block: 'nearest', behavior: 'auto' });
  }, [longer]);
  // An answer he has not read begins over what he sees and has not been on his screen (had-on-screen.ts): said in the bar, and there at his press.
  const [above, setAbove] = useState(false);
  // Which way the key Enter presses stands, where it is out of sight: the cap is on the key that leads there.
  const [enterTo, setEnterTo] = useState<'above' | 'below' | null>(null);
  // The question he answered in words takes no choice (thread-repick.ts).
  const [off, setOff] = useState(false);
  // So does the one he came back to change, once an agent said more on it (pick-change.ts).
  const [stuck, setStuck] = useState(false);
  const toAbove = () => { const body = bodyRef.current, el = body && unseenAbove(body); if (el) { toSee(body, el, true); hadAtPress(body!, el); } };
  // How much of the pane his words have over what stays at its foot.
  const room = useRef(0);
  // Its first option: the row that holds them has no box of its own (display: contents).
  const choices = (): Element | null => { const body = bodyRef.current; return (body && (sweepOptionsOf(body, false, true)[0] ?? (backTo?.id === at ? decidedOptionsOf(body)[0] : undefined))) || null; };
  const toChoices = (of?: Element) => {
    const body = bodyRef.current, row = of ?? choices();
    if (body && !of && below === 'More') body.scrollBy(0, Math.max(80, room.current - 48));
    if (!body || !row || (!of && below === 'More')) return;
    const all = (row.closest('.org-thread-box-choices') ?? row).getBoundingClientRect(), view = body.getBoundingClientRect(), over = pinnedOver(body, row) + 12, fits = all.height <= view.height - over - 12, its = fits || !of ? all : row.getBoundingClientRect();
    const by = fits && its.bottom > view.bottom ? its.bottom - view.bottom + 12 : its.top - view.top - Math.max(64, over);
    // More of them than the pane holds, and their first ones before him: the next of them.
    body.scrollBy(0, !of && !fits && by < 8 ? Math.max(80, view.height - 160) : by);
  };
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body && elsewhere) markCardKeys(body, null);
    if (!body || elsewhere) { setBelow(null); setAbove(false); setEnterTo(null); setOff(false); setStuck(false); return undefined; }
    // Read from what stands there now: its rows are drawn anew as he answers.
    const read = () => {
      if (toPick.current?.id === at && showPick(toPick.current, true)) toPick.current = null;
      const its = onQ ? optionsOn(body, onQ) : [];
      if (onQ?.why === 'again' && its[0] && shownOn.current !== onQ) { shownOn.current = onQ; if (!inSight(body, its[0])) toChoices(its[0]); }
      // He scrolled to another question himself: he is on that one.
      if (onQ && performance.now() - handAt.current < HAND_MS && !its.some((b) => inSight(body, b)) && sweepOptionsOf(body, true).some((b) => pressable(b) && inSight(body, b))) setOn(null);
      const end = body.getBoundingClientRect().bottom;
      pinUnderWords(body);
      const keys = keysNow(), enter = keys?.enter, shut = enter?.closes ? enter.of : null;
      const up = unseenAbove(body), named = up || (enter?.closes && begunIn(enter.of)) ? null : enter;
      markCardKeys(body, keys && { ...keys, enter: named ?? null });
      if (closing.current.of !== shut) { const t = performance.now(); closing.current = { of: shut, at: t, by: t - enterAt.current < SETTLE_MS * 2 }; }
      const row = choices(), part = row?.closest('.org-thread-box-choices[data-pins]:not([data-far])')?.getBoundingClientRect().top ?? end;
      let under = false, next = false;
      for (const el of body.querySelectorAll('[data-needs-him]')) { const at = el.getBoundingClientRect(), on = at.height > 0 && at.bottom > end + 8; el.toggleAttribute('data-goes-on', on && end - at.top > (el.querySelector<HTMLElement>(':scope > .org-request-foot')?.offsetHeight ?? 0) + FIRST_LINE_PX); under ||= on; next ||= on && !!row && !el.contains(row); }
      // Under choices that stay at the foot, the words they answer go on (none stand there where the card's title is the question); or an answer he has not read is further down.
      const hid = part < end && (row!.closest('.org-thread-box-choices')!.previousElementSibling?.getBoundingClientRect().bottom ?? -Infinity) > part + 12;
      const top = body.getBoundingClientRect().top, k = named?.key.getBoundingClientRect();
      room.current = part - top;
      setAbove(!!up);
      setEnterTo(up ? 'above' : !k || !k.height ? null : k.top > end - 8 ? 'below' : null);
      const drawn = [...body.querySelectorAll<HTMLButtonElement>('.org-answer-options button')].filter((b) => b.getClientRects().length > 0);
      setStuck(!!keys?.stuck);
      setOff(backTo?.id === at && drawn.length > 0 && !drawn.some(pressable));
      // One of them out of sight is enough: a question whose first choice alone shows reads as if it had but one.
      const last = row && [...row.closest('.org-answer-options')!.querySelectorAll('button')].filter((b) => b.getClientRects().length > 0).pop();
      const far = !!row && (row.getBoundingClientRect().top > end - 32 || (!!last && last.getBoundingClientRect().bottom > end + 2));
      setLonger(body.scrollHeight > body.clientHeight + (belowRef.current?.offsetHeight ?? 0) + 8);
      setBelow(far ? 'Choices' : (row ? hid || next : under) ? 'More' : null);
    };
    read();
    const later = frameLater(read), ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    ro?.observe(body);
    if (body.firstElementChild) ro?.observe(body.firstElementChild);
    // A key of it that comes, goes or is off: what the card's keys act on is read again.
    const mo = new MutationObserver(later);
    mo.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'inert', 'data-ack-stay', 'data-ack-stay-box', 'data-written', 'data-at-work', UNSEEN] });
    body.addEventListener('scroll', later, { passive: true });
    return () => { later.cancel(); ro?.disconnect(); mo.disconnect(); body.removeEventListener('scroll', later); };
  }, [at, way, greys, now1, elsewhere, did.length, backTo, onQ, mic.now]); // eslint-disable-line react-hooks/exhaustive-deps -- `choices` reads what those drew

  // The threads he wrote on here, kept for a reload; what of them is in the line no more is named in the foot. What the foot says of such a
  // thread, or of a voice not heard, comes with the next card: a line more there moves what he reads.
  const [wrote, setWrote] = useState<ReadonlySet<string>>(wroteHere);
  const wroteNow = () => { const id = cur?.t.id; if (id && !wrote.has(id)) setWrote(keepWrote(new Set(wrote).add(id))); };
  const begins = () => { setWroteOn(at); wroteNow(); };
  // Words said, or a picture put there, tell of no typing: what is kept does.
  const held = useSyncExternalStore(onDraftKeys, () => !!cur && unsentOn(cur.t.id).length > 0, () => false);
  useEffect(() => { if (held) wroteNow(); }, [held, at]); // eslint-disable-line react-hooks/exhaustive-deps -- once as words come to stand on the one on show
  const inLine = new Set(queue.ids.map((id) => byId.get(id)?.t.id).concat(cur?.t.id));
  const leftNow = every.filter((t) => wrote.has(t.id) && !inLine.has(t.id)).map((t) => served.find((x) => threadKey(x) === threadKey(t)) ?? t), unheard = unheardWrites().map((x) => x.id);
  const says = useRef<{ at: string | null; left: ReadonlySet<string>; unheard: ReadonlySet<string> } | null>(null);
  if (says.current?.at !== at || !at) says.current = { at, left: new Set(leftNow.map((t) => t.id)), unheard: new Set(unheard) };
  const inList = (w: { id: string; thread?: string }) => says.current!.unheard.has(w.id) || (backTo?.id === at && !!w.thread && w.thread === cur?.t.id);

  const place = placeOf(queue), waits = rest(queue), inWords = off && backTo?.id === at && (backTo.sent || backTo.word === REPLIED_WORD) && !!backTo.asked && !now1?.needs;
  return (
    <div ref={viewRef} className="one-card" data-testid="one-card" data-way={way} data-back={backTo?.id === at && !now1?.needs ? '' : undefined} onKeyDown={onKeyDown} onClickCapture={onPress} onClick={(e) => { const on = document.activeElement; if (on === document.body || (e.detail > 0 && on && e.currentTarget.contains(on) && on.matches('button:not([aria-haspopup])'))) bodyRef.current?.focus({ preventScroll: true }); }}>
      <div className="one-card-nav">
        <button type="button" className="btn btn-icon btn-sm" data-testid="one-card-prev" aria-label="Previous" title={'Previous (\u2190)'} disabled={!place || (place.of < 2 && !overHere)} onClick={stepKey(-1)}>{ICON_CHEVRON_LEFT}</button>
        <span className="one-card-pos" data-testid="one-card-pos" aria-live="polite">{place ? `${place.at} / ${place.of}` : ''}</span>
        {/* Not what the number in the bar counts, which is threads. */}
        {place && <span className="one-card-of">{`${way}${place.of === 1 ? '' : 's'}`}</span>}
        <button type="button" className="btn btn-icon btn-sm" data-testid="one-card-next" aria-label="Next" title={'Next (\u2192)'} disabled={!place || (place.of < 2 && !overHere)} onClick={stepKey(1)}>{ICON_CHEVRON_RIGHT}</button>
        {/* Said where the way's switch stands, so nothing moves for it. */}
        <span className="one-card-way">{elsewhere && news1.length === 0 ? <button type="button" className="btn btn-sm" data-testid="one-card-over" data-cap="enter" onClick={() => step(1)}>{closed ? 'Closed meanwhile' : 'Handled elsewhere'} {'\u00b7'} Next</button>
          : above ? <button type="button" className="btn btn-sm" data-testid="one-card-above" {...(enterTo === 'above' ? { 'data-cap': 'enter' } : {})} onClick={toAbove}>Unread above {ICON_ARROW_UP}</button>
          : news1.length > 0 ? <button type="button" className="btn btn-sm" data-testid="one-card-fresh" onClick={showFresh}>{elsewhere ? 'Changed meanwhile' : `${news1.length} new on this`} {'\u00b7'} Show</button> : wayKey}</span>
      </div>
      <CardVisitContext.Provider value={onIt.current?.visit ?? null}><NewsLaterOf.Provider value={news}><InCardView.Provider value><SendsVoiceNow.Provider value><MicSeatsContext.Provider value={mic.seats}><LeavesOpen.Provider value={leavesOpen}><GaveContext.Provider value={onGave}>
        <div className="one-card-frame"><div ref={bodyRef} className="one-card-body" data-from-start="" data-his={now1?.needs ? '' : undefined} {...{ [OWN_KEYS]: '' }} tabIndex={-1} data-testid="one-card-body" onInput={begins} onFocusCapture={leaveField} onPointerDownCapture={() => { leaves.current = false; }} onWheel={() => byHand()} onTouchMove={() => byHand()} onClickCapture={onClickCapture} onKeyDownCapture={onKeyDownCapture}>
          {cur ? (
            <ul key={cur.id} className={`org-thread-list${way === 'request' ? ' thread-time-list' : ''} one-card-list`} {...COVER_LIST_PROPS} data-mic-bubble-clear="" data-testid="one-card-list" data-thing={cur.id} data-over={elsewhere ? '' : undefined} inert={elsewhere && !held && wroteOn !== at}>
              <CrashProbe region="one-card" ids={{ card: cur.id }} />
              {way === 'thread' || cur.whole || !cur.c.b ? <AckStaysStoreContext.Provider value={live || (backTo?.left && backTo.id === at && cur.t.closed) ? NO_LIST : stayStore}>{whole((live && served.find((t) => threadKey(t) === threadKey(cur.t))) || cur.t)}</AckStaysStoreContext.Provider> : (
                <TimeItem c={cur.c} open folds kept first={false} begins={holds} wrote={begun} fieldAt={holds ? fieldAt.get(cur.t.id) : undefined} onField={onField} onOpen={NOTHING} onStood={onStood} whole={whole} toCard={toCard}
                  owner={owner} shared={shared} state={state} onFollowUp={onFollowUp} tasks={tasks} now={now} />
              )}
            </ul>
          ) : (
            waits > 0 ? <EmptyState size="section" testId="one-card-empty" title={waits + ' new'} action={{ label: 'Open', primary: true, testId: 'one-card-go-on', onClick: () => setQueue(goOn) }} />
              : <EmptyState size="section" testId="one-card-empty" title={guard.skipped.length ? 'Nothing else needs you' : 'Nothing needs you'} action={{ label: 'Back to List', testId: 'one-card-to-list', onClick: toList }} />
          )}
        </div></div><HoldsHisField key={at ?? ''} body={bodyRef} />
      </GaveContext.Provider></LeavesOpen.Provider></MicSeatsContext.Provider></SendsVoiceNow.Provider></InCardView.Provider></NewsLaterOf.Provider></CardVisitContext.Provider>
      {/* His words were the answer, so its choices are off: said where he comes back to choose after all. */}
      {stuck && !inWords && <p className="one-card-note" data-testid="one-card-note">This choice takes no other one now. To change it, name your choice in Reply.</p>}
      {inWords && <p className="one-card-note" data-testid="one-card-note">You answered this in words. To choose after all, name your choice in Reply.</p>}
      {(longer || below) && <div ref={belowRef} className="one-card-below">{below && <button type="button" className="btn btn-sm" data-testid="one-card-below" {...(enterTo === 'below' ? { 'data-cap': 'enter' } : {})} onClick={() => toChoices()}>{below} below {ICON_ARROW_DOWN}</button>}</div>}
      <SkippedCards guard={guard} onOpen={(id) => { const t = every.find((x) => x.id === id); if (t) toCard(t); }} />
      <UnheardVoices key={`voices ${at}`} nameOf={nameOf} threadOf={threadOf} onOpen={open} shows={inList} />
      <LeftWords key={`left ${at}`} of={leftNow.filter((t) => says.current!.left.has(t.id))} onOpen={openLeft} />
      <OneCardDid key={at} did={foot} changed={changed} at={at} onBack={back} threadOf={threadOf} told={inList} />
    </div>
  );
}

const NOTHING = () => {};
/** Where Enter is the key's own that he stands on. */
const PRESSABLE = 'button, a, [role="button"]';
/** Where the focus stays as the view comes in sight: words he may be writing, and what lies over the page. */
const NOT_LEFT = 'iframe, textarea, input, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]';
/** A question that has just come is shown as one: a line stands around each of its choices for a moment. */
const lightUp = (el: Element): void => { el.setAttribute('data-lit', ''); setTimeout(() => el.removeAttribute('data-lit'), 600); };
/** `view` is the one Card view in sight. */
const onlyView = (view: Element | null): boolean => { const shown = [...document.querySelectorAll('.one-card')].filter((v) => v.getClientRects().length > 0); return shown.length === 1 && shown[0] === view; };
/** What ends a question or reads an answer, its options aside. */
const ANSWERS_IT = ['.wn-input-send', ...[...SWEEP_CARD_KEYS, ...SWEEP_BOX_KEYS, ...SWEEP_ANSWER_KEYS, 'org-thread-decision-ack'].map((id) => `[data-testid="${id}"]`)].join(', ');
/** The keys that read more than one answer. */
const READS_ALL = [...SWEEP_CARD_KEYS, ...SWEEP_BOX_KEYS].map((id) => `[data-testid="${id}"]`).join(', ');
const inSight = (body: Element, el: Element): boolean => { const a = el.getBoundingClientRect(), b = body.getBoundingClientRect(); return a.top >= b.top + pinnedOver(body, el) - 2 && a.bottom <= b.bottom + 2; };
const WROTE = 'walnut:one-card-wrote';
const wroteHere = (): ReadonlySet<string> => { try { return new Set((sessionStorage.getItem(WROTE) ?? '').split(' ').filter(Boolean)); } catch { return new Set(); } };
const keepWrote = (ids: ReadonlySet<string>): ReadonlySet<string> => { try { sessionStorage.setItem(WROTE, [...ids].slice(-200).join(' ')); } catch { /* storage off: known till the page ends */ } return ids; };
/** The box a press of his greyed since `had`: his choice, where what he read by it greyed too. */
const lastOf = (now: ReadonlySet<string>, had: ReadonlySet<string>): string | undefined => { const came = [...now].filter((k) => !had.has(k)); return came.includes(DECISION_BOX) ? DECISION_BOX : came.pop(); };
/** He picked another option of the decision whose pick stood. */
const repicked = (now: Stay | null | undefined, was: Stay | null | undefined): boolean => !!now?.word && !!was?.word && now.word !== was.word && now.word.startsWith(CHOSE_WORD) && was.boxes.has(DECISION_BOX) && now.boxes.has(DECISION_BOX);
/** The box he acted on since: another option of the one whose pick stood greys nothing anew, and is what he did all the same. */
const didBox = (now: Stay | null | undefined, was: Stay | null | undefined, boxes: ReadonlySet<string>, had: ReadonlySet<string>): string | undefined => (repicked(now, was) ? DECISION_BOX : lastOf(boxes, had));
/** It asked him another question beside its own, answered since or not. */
const asksSeveral = (t: OrgThread | undefined): boolean => !!t && (!!(t as AskedRow).gave || besideBox(t, true).length > 0);
/** The wait of a press whose line is there already: drawn anew for the same press, it keeps its Undo. */
const heldAs = (did: readonly Did[], key: string): { hold?: string } => { const h = did.find((d) => d.key === key)?.hold; return h && heldUntil(h) !== null ? { hold: h } : {}; };
/** The line of `one`, by what he did: another option pressed where his pick stood is his choice, though it goes the way of words. */
function named(one: Omit<Did, 'word'>, m: AckStays, l: { chose?: { label: string } }): Did {
  const word = one.say ?? didWord(m, one), chose = l.chose?.label, { sent: _s, ...rest } = one;
  l.chose = undefined;
  return chose ? { ...rest, say: choseWord(chose), word: choseWord(chose) } : { ...one, word };
}
/** `el` and each part of `body` it stands in, the nearest first. */
function ancestorsOf(el: Element, body: Element | null): Element[] { const out: Element[] = []; for (let x: Element | null = el; x && x !== body; x = x.parentElement) out.push(x); return out; }
/** Brings `el` in sight under the names pinned over it, where it is not or `always`. */
function toSee(body: HTMLElement | null, el: Element | null | undefined, always = false, atOnce = false): void {
  if (!body || !el) return;
  const at = el.getBoundingClientRect(), view = body.getBoundingClientRect(), top = view.top + pinnedOver(body, el);
  if (always || at.top > view.bottom - 80 || at.bottom < top + 40) body.scrollBy({ top: at.top - top - 12, behavior: atOnce || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
/** The last time he was on each card of this page, by its node and its id. */
const visits = new Map<string, CardVisit>();
/** What he did here before he looked at the List: the last of it, and all that has not gone. */
const dids = new WeakMap<object, { node: string | undefined; did: readonly Did[] }>();
const leftDid = (root: object, node: string | undefined): readonly Did[] => { const was = dids.get(root); return was?.node === node ? was!.did.filter((d, i) => i === was!.did.length - 1 || (d.hold && heldUntil(d.hold) !== null)) : []; };
/** When the newest words of an agent on it were put there; and the newest among those of one thing (one-card-things.ts `said`). */
const isEmptyField = (el: Element): boolean => (el instanceof HTMLTextAreaElement ? !el.value : el instanceof HTMLElement && el.isContentEditable && !el.textContent?.trim());
/** The one he was on in each list, so the view opens at it again, and its other way at its thread. */
interface At { thread: string; id: string }
const isAt = (v: unknown): v is At => typeof (v as At | null)?.thread === 'string' && typeof (v as At).id === 'string';
const AT = viewKey(REQUEST_VIEW_PAGE, 'card-at');
const wasAt = (node: string): At | undefined => storedView(snapshotOf(AT, node), node, isAt);

/** The view is as tall as what the pane has left under the list's bar, so only a long answer scrolls, and inside the view. */
function useFill(view: RefObject<HTMLElement | null>, root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = view.current, box = scrollBoxOf(root.current);
    if (!el || !box || typeof ResizeObserver === 'undefined') return undefined;
    const read = () => {
      if (!box.clientHeight) return;
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      // What the list says under it (what his choice of places hides) keeps its room.
      let last: HTMLElement | null = null;
      for (let n = el.nextElementSibling; n; n = n.nextElementSibling) if (n instanceof HTMLElement && n.offsetHeight && getComputedStyle(n).position !== 'absolute') last = n;
      // To its foot, the gaps between included; the view's own margin is taken out of the distance.
      const under = last ? Math.ceil(last.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom - (Number.parseFloat(el.style.marginBottom) || 0)) : 0;
      // What the boxes round it keep at their foot: over END_PX it made the pane scroll by the rest, and the whole view slid by that.
      let foot = 0;
      for (let up = el.parentElement; up; up = up === box ? null : up.parentElement) foot += Number.parseFloat(getComputedStyle(up).paddingBottom) || 0;
      const into = under ? 0 : Math.max(0, foot - END_PX), px = Math.max(MIN_PX, Math.floor(box.clientHeight - top - under - Math.max(END_PX, foot - into)));
      if (el.style.height !== `${px}px`) el.style.height = `${px}px`;
      if (el.style.marginBottom !== (into ? `${-into}px` : '')) el.style.marginBottom = into ? `${-into}px` : '';
    };
    read();
    const later = frameLater(read), ro = new ResizeObserver(later);
    ro.observe(box);
    const round = () => { for (let up = el.parentElement; up && up !== box; up = up.parentElement) for (const x of up.children) if (!x.contains(el)) ro.observe(x); };
    round();
    // A line that comes under it while it stands (a place he hid gets its first thread), or goes.
    const mo = new MutationObserver(() => { round(); later(); });
    if (el.parentElement) mo.observe(el.parentElement, { childList: true });
    return () => { later.cancel(); ro.disconnect(); mo.disconnect(); };
  }, [view, root]);
}
