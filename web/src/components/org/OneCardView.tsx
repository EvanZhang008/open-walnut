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
import { ICON_CHEVRON_LEFT, ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { answersDecision, choseWordOf, undoOf, DECISION_BOX, NO_BOXES, type AckStays, type Stay } from './ack-stay';
import { ACK_WORD } from './stay-words';
import { useAckStaysNow, useAckStaysOf } from './ack-stay-store';
import { decisionWaits } from './ack-grace';
import { didWord, LeftWords, OneCardDid, UnheardVoices, type Did } from './OneCardFoot';
import { PressTwiceContext } from './press-twice';
import { comesBack, dealtWith, goOn, openQueue, placeOf, rest, stepTo, takeIn, takenBack, type CardQueue, type QueuedThread } from './card-queue';
import { useLightCard } from './light-card';
import { thingsOf, threadKey, type Shown } from './one-card-things';
import { decidedOptionsOf, nextReadOf, sweepAckOf, sweepOptionsOf } from './thread-sweep-frame';
import { OpensLines } from './request-folds';
import { TimeItem, factsOf, greyedIn, pressedAck } from './ThreadTimeList';
import { asksAnew } from './thread-decided';
import { useKeysBelow } from './keys-below';
import { boxesIn, byConversation, withAnswered, type Conversation } from './thread-time-model';
import type { CardWay } from './thread-cards-tree';
import type { OnFollowUp } from './thread-follow-up-send';
import { AckUndoContext } from './useAckStay';
import { NewsLaterOf, useNewsLaterIn } from './useNewsLater';
import { useReplacedLaterIn } from './replaced-words-later';
import type { OrgThreadsState } from './useOrgThreads';
import { inputPressedAt } from '@/utils/input-time';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { cardDraftKey } from './thread-box-draft';
import { SendsVoiceNow } from '@/voice/said-now';
import { claimHold, heldOver, heldPick, heldThreads, heldUntil, notSentSince, onKeptChange, takeBackHeld, wordsOn } from '@/api/kept-writes';
import { frameLater } from '@/utils/frame-later';
import '@/styles/thread-time.css';
import '@/styles/one-card-view.css';

/** How long the keys of a card his answer brought do nothing: the second of two quick presses was made for the one before. */
const SETTLE_MS = 400;
/** The least room the view takes, however short the pane. */
const MIN_PX = 200;
/** A part he did by words of his that greyed no box. */
const WORDS = 'words';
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
  root: RefObject<HTMLElement | null>;
  owner: Task | undefined; shared: ReadonlySet<string>; state: OrgThreadsState; onFollowUp: OnFollowUp | undefined;
  tasks: readonly Task[]; now: number;
  /** A thread's whole card, never folded. */
  whole: (t: OrgThread) => ReactNode;
  /** Leaves for the thread's card in the List. */
  toCard: (t: OrgThread) => void;
  /** What waits in the other views; said when nothing here is his. */
  toList: () => void;
}

/** What his press on it is undone by: the box it greyed. */
const ackOf = (m: AckStays, c: Conversation): string | undefined => boxesIn(c).map((b) => (b.kind === 'decision' ? DECISION_BOX : b.ack?.id ?? pressedAck(m, c, b)?.id)).filter(Boolean).pop();

export function OneCardView({ way, wayKey, threads: listed, every, opened, root, owner, shared, state, onFollowUp, tasks, now, whole, toCard, toList }: Props) {
  const light = useLightCard();
  const [did, setDid] = useState<readonly Did[]>(() => leftDid(root, owner?.id));
  // Kept for the List and back: what has not gone yet can still be taken back.
  useEffect(() => { dids.set(root, { node: owner?.id, did }); }, [root, owner?.id, did]);
  // The one he came back to.
  const [backTo, setBackTo] = useState<Did | null>(null);
  const drawn = useRef<(Shown & { whole?: true }) | null>(null), onShow = drawn.current ? threadKey(drawn.current.t) : null;
  const inView = useMemo(() => new Set(listed.map(threadKey)), [listed]);
  const given = useMemo(() => {
    const own = new Set([...did, ...(backTo ? [backTo] : [])].map((d) => threadKey(d.was.t)).concat(onShow ?? []));
    const more = every.filter((t) => own.has(threadKey(t)) && !inView.has(threadKey(t)));
    return more.length ? [...listed, ...more] : listed;
  }, [listed, every, inView, did, backTo, onShow]);
  // What comes to the one he looks at waits behind its "1 new", as in the lists.
  const { threads, news } = useNewsLaterIn(useReplacedLaterIn(given), light);
  const oneCard = useExperimental('threads_one_card'), askThreads = useExperimental('ask_threads'), everyAck = useExperimental('threads_ack_every_card');
  const status = useExperimental('threads_conversation_status'), once = useExperimental('threads_request_response');
  const facts = useMemo(() => factsOf({ owner, shared, oneCard, askThreads }, everyAck, once, status, light), [owner, shared, oneCard, askThreads, everyAck, once, status, light]);
  const made = useMemo(() => new WeakMap<OrgThread, Conversation[]>(), [facts]); // eslint-disable-line react-hooks/exhaustive-deps -- the facts they were made with
  const staysNow = useAckStaysNow(), undo = useContext(AckUndoContext);
  // A decision he answered here stays an item of its thread, his pick marked, while the list holds his press (as By conversation, ThreadTimeList.tsx).
  const answered = useRef(new Map<string, Conversation>()), beside = useRef(new Set<string>()), keeps = useKeysBelow();
  const holdsPress = useAckStaysOf((m) => (keeps ? [...m.stays].filter(([, s]) => answersDecision(s)).map(([id]) => id).join(' ') : ''));
  const all = useMemo(() => {
    const now1 = byConversation(threads, shared, now, facts, made), { stays } = staysNow();
    return keeps ? withAnswered(now1, answered.current, threads, (c) => answersDecision(stays.get(c.t.id)) && !asksAnew(stays.get(c.t.id), c.t), (id) => stays.has(id), beside.current) : now1;
  }, [threads, shared, now, facts, made, keeps, holdsPress, staysNow]); // eslint-disable-line react-hooks/exhaustive-deps -- `holdsPress`: the part of staysNow() it reads
  const greys = useAckStaysOf((m) => (m.stays.size ? all.filter((c) => greyedIn(m, c) || (!c.b && !!m.stays.get(c.t.id)?.whole)).map((c) => c.id).join('\n') : ''));
  const things = useMemo(() => { const greyed = new Set(greys.split('\n')); return thingsOf(all, threads, way, (c) => greyed.has(c.id), now).map((x) => (x.needs && !inView.has(threadKey(x.t)) ? { ...x, needs: false } : x)); }, [all, threads, way, greys, now, inView]);
  const byId = useMemo(() => new Map(things.map((x) => [x.id, x])), [things]);
  const his = useMemo((): QueuedThread[] => things.filter((x) => x.needs), [things]);

  // What stands on one thread, a Request each.
  const parts = useMemo(() => (way === 'request' ? things : thingsOf(all, threads, 'request', (c) => greys.split('\n').includes(c.id), now)), [way, things, all, threads, greys, now]);
  const ofThread = (t: OrgThread) => parts.filter((x) => threadKey(x.t) === threadKey(t));
  const [queue, setQueue] = useState<CardQueue>(() => {
    // What he answered on a page that ended and has not gone yet is no question any more.
    const held = heldThreads(), open = his.filter((x) => !(byId.get(x.id)!.asks && held.has(byId.get(x.id)!.t.id))), was = last.get(root);
    return openQueue(open, was && (open.find((x) => x.id === was.id) ?? open.find((x) => threadKey(byId.get(x.id)!.t) === was.thread))?.id);
  });
  // The other way of it is another line of things: it opens at the thread he is on.
  const [shownWay, setShownWay] = useState(way);
  if (shownWay !== way) {
    setShownWay(way);
    const on = last.get(root)?.thread;
    setQueue(openQueue(his, on ? his.find((x) => threadKey(byId.get(x.id)!.t) === on)?.id : null));
  }
  // What he dealt with here that the server may list a moment longer (false), or has let go of (true).
  const dealt = useRef<Map<string, { gone: boolean; said: string; /** Answered on a page that ended: what of its thread is still his comes back once that went. */ hold?: string }>>(null as never);
  dealt.current ??= new Map(things.filter((x) => x.asks && x.needs && heldThreads().has(x.t.id)).map((x) => [x.id, { gone: false, said: x.said }]));
  // The one on show as he came to it: its thread's stay and what of the thread needed him then, whether it needed him since, what
  // it said he chose, whether he sent words from it, and which of its boxes and words his presses took so far.
  const landed = useRef<{ id: string; stay: Stay | undefined; with: ReadonlyMap<string, string>; needed: boolean; word: string; sent: boolean; boxes: ReadonlySet<string>; words: number; wrote: boolean } | null>(null);
  // His last press, and the one whose answer brought the next one; none once he steps himself.
  const pressedAt = useRef(-Infinity), dealtAt = useRef(-Infinity);
  const [, sent] = useReducer((n: number) => n + 1, 0);
  const at = queue.at, now1 = at ? byId.get(at) : undefined;
  // It asked him and does not any more, by no press of his: it stays as he saw it till he steps on.
  const asked = landed.current?.id === at && landed.current?.needed === true;
  if (now1 && (now1.needs || !asked || drawn.current?.id !== at) && !(drawn.current?.whole && !now1.needs && drawn.current.id === at)) drawn.current = now1;
  // One he came back to that is no item of its thread any more: the thread's card, what he chose in it.
  const backs = at && backTo?.id === at && !now1?.needs && (!now1 || !staysNow().stays.has(backTo.thread)) && (drawn.current?.id !== at || drawn.current.whole) ? threads.find((t) => threadKey(t) === threadKey(backTo.was.t)) : undefined;
  if (backs && drawn.current?.t !== backs) drawn.current = { ...backTo!.was, t: backs, needs: false, whole: true };
  const cur = at && drawn.current?.id === at ? drawn.current : undefined;
  if (cur) last.set(root, { thread: threadKey(cur.t), id: cur.id });

  // Drawn again as a write of his ends, so one that did not go is met.
  useSyncExternalStore(onKeptChange, () => did.filter((d) => notSentSince(d.thread, d.at)).map((d) => d.id).join('\n'), () => '');
  useSyncExternalStore(onKeptChange, () => wordsOn(cur?.t.id), () => 0);
  const over = useSyncExternalStore(onKeptChange, () => heldOver().join(' '), () => '');
  useLayoutEffect(() => {
    // Answered on a page that ended, and not gone yet: he can still take it back here.
    const again = over.split(' ').flatMap((thread) => things.find((x) => x.asks && x.t.id === thread) ?? []);
    for (const x of again) {
      const hold = claimHold(x.t.id);
      if (!hold) continue;
      dealt.current.set(x.id, { gone: !x.needs, said: x.said, ...(way === 'thread' ? { hold } : {}) });
      setDid((d) => [...d.filter((p) => p.key !== x.id), { was: x, key: x.id, id: x.id, thread: x.t.id, name: x.name, ack: DECISION_BOX, word: heldPick(hold), at: Date.now(), hold }]);
    }
    for (const [id, was] of dealt.current) {
      const x = byId.get(id);
      if (!x?.needs) dealt.current.set(id, { ...was, gone: true });
      // His again: it was let go of and needs him anew, or an agent said something on it since.
      else if (was.gone || x.said !== was.said || (was.hold && heldUntil(was.hold) === null)) dealt.current.delete(id);
    }
    // What he sent from it did not go: the next one he meets, never in place of the one he is on.
    const failed = did.filter((d) => !d.failed && notSentSince(d.thread, d.at));
    for (const d of failed) dealt.current.delete(d.id);
    if (failed.length) setDid((all) => all.map((d) => (failed.includes(d) ? { ...d, failed: true as const } : d)));
    const held = new Set(dealt.current.keys());
    let q = failed.filter((d) => byId.has(d.id)).reduce((all, d) => comesBack(all, d.id), queue);
    q = takeIn(q, his, held);
    // A view that opened before its threads were read.
    if (!q.at && !did.length && !again.length && q.ids.length) q = goOn(q);
    if (q.at && again.some((x) => x.id === q.at)) q = dealtWith(q);
    if (!q.at) landed.current = null;
    if (q.at) {
      const x = byId.get(q.at), t = x?.t ?? cur?.t, stays = staysNow(), stay = t && stays.stays.get(t.id), word = (t && choseWordOf(stays, t.id)) ?? '';
      if (landed.current?.id !== q.at) landed.current = { id: q.at, stay, with: new Map(t ? ofThread(t).map((y) => [y.id, y.said]) : []), needed: false, word, sent: false, boxes: stay?.boxes ?? NO_BOXES, words: wordsOn(t?.id), wrote: false };
      const l = landed.current;
      if (x?.needs) l.needed = true;
      // None now, or the one his Undo put back: no new choice of his.
      if (!word || (!l.needed && backTo?.id === q.at && word === backTo.had)) l.word = word;
      // An Undo of his ended it: what comes is no press of his.
      if (!stay) l.stay = undefined;
      // By a thread's words only where it is shown whole: another Request of the same thread was not written on.
      const words = wordsOn(t?.id), spoke = way === 'thread' && words > l.words, pressed = (stay !== l.stay && !stay?.gone) || spoke || l.wrote;
      // One he came back to asks nothing: another pick on it, or words, and he is through again.
      if (l.sent || (l.needed ? !x?.needs && pressed : spoke || (!!word && word !== l.word))) {
        const y = x ?? cur!, id = q.at, hold = claimHold(y.t.id), box = lastOf(stay?.boxes ?? NO_BOXES, l.boxes) ?? stay?.pending?.box ?? stay?.lastBox;
        const wrote = l.sent || spoke || (box ? !!stay?.followed?.has(box) : l.wrote);
        const one = { was: y, key: id, id, thread: y.t.id, name: y.name, ...(wrote ? { sent: true as const } : {}), ack: way === 'thread' ? (wrote ? undefined : box) : ackOf(stays, y.c), had: l.word, at: Date.now(), ...(hold ? { hold } : {}) };
        dealt.current.set(id, { gone: !x?.needs, said: y.said });
        // What he did on it before that is said by this one, but for what has not gone yet: that keeps its own Undo.
        setDid((d) => [...d.filter((p) => p.id !== id || (p.key !== id && !!p.hold && heldUntil(p.hold) !== null)), { ...one, word: didWord(stays, one) }]);
        dealtAt.current = pressedAt.current;
        q = dealtWith(q);
      } else if (l.needed && x?.needs) {
        // A part of the one he is on: said at the foot as the last thing he did, with the way back from it, while the rest of it waits.
        const on = stay && !stay.whole ? stay.boxes : NO_BOXES, came = lastOf(on, l.boxes), left = [...l.boxes].filter((k) => !on.has(k));
        if (came || left.length) l.boxes = on;
        if (spoke) { l.words = words; l.wrote = true; leaves.current = true; leaveField(); }
        if (came || spoke) {
          const hold = claimHold(x.t.id), wrote = spoke || !!stay?.followed?.has(came!);
          const one = { was: x, key: `${x.id} ${came ?? WORDS}`, id: x.id, part: true as const, thread: x.t.id, name: x.name, ...(wrote ? { sent: true as const } : {}), ack: came ?? WORDS, at: Date.now(), ...(hold ? { hold } : {}) };
          setDid((d) => [...d.filter((p) => p.key !== one.key && p.key !== `${x.id} ${WORDS}`), { ...one, word: didWord(stays, one) }]);
        } else if (left.length) {
          // His again (an Undo on the card itself), not only let go of after its minute.
          const live = new Set(ofThread(x.t).flatMap((y) => boxesIn(y.c)).flatMap((b) => (b.kind === 'decision' ? [DECISION_BOX] : b.ack ? [b.ack.id] : [])));
          setDid((d) => (d.some((p) => p.part && p.id === x.id && live.has(p.ack!) && left.includes(p.ack!)) ? d.filter((p) => !(p.part && p.id === x.id && live.has(p.ack!) && left.includes(p.ack!))) : d));
        }
      }
    }
    if (q !== queue) setQueue(q);
  });

  // One dealt with elsewhere, or that he came back to, goes as he steps on.
  const overHere = !!cur && !now1?.needs, elsewhere = overHere && asked;
  const closed = elsewhere && !!(every.find((t) => threadKey(t) === threadKey(cur.t)) ?? staysNow().stays.get(cur.t.id)?.row)?.closed;
  // More words on the thread he is on, come since he came to it: said over the card, and brought in sight at his press.
  const fresh = cur && landed.current?.id === at ? ofThread(cur.t).filter((x) => x.needs && x.said !== landed.current!.with.get(x.id) && !dealt.current.has(x.id)) : [];
  // Words he is writing are never taken out of his hands.
  const [wroteOn, setWroteOn] = useState<string | null>(null);
  const step = useLeanCallback((by: 1 | -1) => { dealtAt.current = -Infinity; setQueue((q) => (overHere && (by === 1 || q.ids.length < 2) ? dealtWith(q) : stepTo(q, by))); }, [overHere]);
  const lastDid = did[did.length - 1];
  // An Undo pressed before its press was filed is done once it is.
  const [owed, setOwed] = useState<Did | null>(null), can = useAckStaysOf((m) => !!owed && !!undoOf(m, owed.thread, owed.ack, true));
  useEffect(() => { if (owed && can) { setOwed(null); undo?.(owed.thread, owed.ack); } }, [owed, can, undo]);
  const back = useLeanCallback((d: Did) => {
    // A part of the one on show: that part is his again, and he stays where he is.
    const here = d.part && d.id === at;
    dealtAt.current = -Infinity;
    setDid((all) => all.filter((x) => (here ? x.key !== d.key : x.id !== d.id || (x.key !== d.key && !!x.hold && heldUntil(x.hold) !== null))));
    if (!here) {
      dealt.current.delete(d.id);
      landed.current = drawn.current = null;
      setBackTo(d);
    }
    if (d.hold && takeBackHeld(d.hold)) { /* nothing of it went */ } else if (decisionWaits(d.thread, d.ack) || undoOf(staysNow(), d.thread, d.ack, true)) undo?.(d.thread, d.ack);
    else if (d.word === ACK_WORD && staysNow().stays.has(d.thread) && !undoOf(staysNow(), d.thread, d.ack, true)) setOwed(d);
    if (!here) setQueue((q) => takenBack(q, d.id));
  }, [undo, staysNow, at]);
  const nameOf = (id: string) => threads.find((t) => t.id === id)?.title;
  const open = (thread: string) => { const x = things.find((y) => y.t.id === thread); if (x) show(x.id); };
  const show = (id: string) => { dealtAt.current = -Infinity; setQueue((q) => takenBack(q, id)); };

  const viewRef = useRef<HTMLDivElement>(null), bodyRef = useRef<HTMLDivElement>(null);
  // His words went and the rest of the thread waits: the caret leaves the emptied field, so his keys are the card's again, till he presses a field himself.
  const leaves = useRef(false);
  const leaveField = () => { const on = document.activeElement; if (leaves.current && on && bodyRef.current?.contains(on) && isEmptyField(on)) bodyRef.current.focus({ preventScroll: true }); };
  const [, seen] = useReducer((n: number) => n + 1, 0);
  const showFresh = () => {
    const x = fresh[0]!, body = bodyRef.current, l = landed.current;
    // Another thing of the line: it comes next to this one. Else it is on this card, further down.
    if (way === 'request' && x.id !== at) { if (elsewhere) step(1); show(x.id); return; }
    if (l) l.with = new Map([...l.with, ...fresh.map((y) => [y.id, y.said] as const)]);
    const last = boxesIn(x.c).at(-1)?.key;
    toSee(body, body?.querySelector(`[data-entry="${CSS.escape(last ?? '')}"]`) ?? [...(body?.querySelectorAll('[data-needs-him]') ?? [])].pop());
    seen();
  };
  useFill(viewRef, root);
  const wayWas = useRef<CardWay | null>(null);
  // Each comes at its start, and the focus with it, so his keys act on what he sees: from the card before, from the key that opened
  // this view or its way and the empty field that key left the caret in, never from words he writes elsewhere or the keys he steps with.
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTop = 0;
    const on = document.activeElement, turned = wayWas.current === null ? opened : wayWas.current !== way;
    wayWas.current = way;
    if (!on || on === document.body || el.contains(on) || (root.current?.contains(on) && on.matches('button, [role="radio"]') && !on.matches('.one-card-nav > .btn-icon')) || (turned && isEmptyField(on))) el.focus({ preventScroll: true });
  }, [at, way]); // eslint-disable-line react-hooks/exhaustive-deps -- as another one comes, never as he acts on this one
  // A whole thread with something of his further down: his press brings it in sight, so he never looks for it.
  const left = cur && way === 'thread' && now1?.needs ? greys + (staysNow().stays.get(cur.t.id) ? 'pressed' : '') : '';
  useEffect(() => {
    const body = bodyRef.current;
    if (!left.endsWith('pressed') || !body) return;
    const next = [...body.querySelectorAll<HTMLElement>('[data-needs-him]')].find((el) => el.getClientRects().length > 0);
    if (!next) return;
    toSee(body, next.closest('.org-thread-box') ?? next);
  }, [left]);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const el = e.target as HTMLElement;
    if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || el.closest('textarea, input, select, [contenteditable="true"]')) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); step(e.key === 'ArrowRight' ? 1 : -1); return; }
    if (e.key.toLowerCase() === 'z') {
      if (lastDid) { e.preventDefault(); back(lastDid); }
      return;
    }
    const body = bodyRef.current, digit = /^[1-9]$/.test(e.key) ? Number(e.key) : 0;
    if (!body || (!digit && (e.key !== 'Enter' || el.closest('button, a'))) || early(e)) return;
    if (elsewhere) { if (!digit) { e.preventDefault(); if (fresh.length) showFresh(); else step(1); } return; }
    // One he came back to, to change it: the numbers are its options too.
    if (digit && newsFirst()) { e.preventDefault(); return; }
    if (!digit) {
      const next = nextReadOf(body);
      if (next) {
        e.preventDefault();
        // Never what he has not seen: a long one comes on by a page first, and is read at its end.
        const more = next.answer.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom;
        if (more > 8) body.scrollBy(0, Math.min(more + 8, body.clientHeight - 72)); else next.key.click();
        return;
      }
    }
    const key = digit ? (backTo?.id === at && !now1?.needs ? decidedOptionsOf(body) : sweepOptionsOf(body))[digit - 1] : sweepAckOf(body)?.keys[0];
    if (key) { e.preventDefault(); key.click(); }
  };
  // Words came on a whole thread since he came to it: they are in sight before he answers what stood there.
  const newsFirst = () => { if (way !== 'thread' || !fresh.length || elsewhere) return false; showFresh(); return true; };
  // The second of two quick presses was made for the card before: no key of the one that just came takes it. By the press, not by when the card came.
  const early = (e: { timeStamp: number }) => { const at = inputPressedAt(e); if (at - dealtAt.current < SETTLE_MS) return true; pressedAt.current = at; return false; };
  // One closed or handled elsewhere that he still writes on keeps its field, and nothing else of it takes a press.
  const outOfUse = (e: { target: EventTarget }) => elsewhere && !(e.target as Element).closest('.wn-input, textarea, .reply-composer, .answer-box, .org-thread-reopen');
  const onClickCapture = (e: ReactMouseEvent) => { pressedIn.current = true; if (outOfUse(e) || early(e) || ((e.target as Element).closest('.org-answer-options') && newsFirst())) { e.preventDefault(); e.stopPropagation(); } };
  // A key held down is one press: it neither answers the next card nor confirms the first of two.
  const onKeyDownCapture = (e: KeyboardEvent<HTMLElement>) => { leaves.current = false; if ((e.key === 'Enter' || e.key === ' ') && !(e.target as HTMLElement).closest('textarea, input, select, [contenteditable="true"]') && (e.repeat || outOfUse(e) || early(e))) { e.preventDefault(); e.stopPropagation(); } else if (e.key === 'Enter') pressedAt.current = inputPressedAt(e); };
  // The key he pressed left the card with his press: his keys still act on what he sees.
  const pressedIn = useRef(false);
  useEffect(() => { const off = (e: Event) => { pressedIn.current = !!viewRef.current?.contains(e.target as Node); }; document.addEventListener('pointerdown', off, true); return () => document.removeEventListener('pointerdown', off, true); }, []);
  useLayoutEffect(() => { if (pressedIn.current && document.activeElement === document.body) bodyRef.current?.focus({ preventScroll: true }); });
  // Stepped by the pointer, the keys are the card's; by the keyboard, the arrow's still.
  const stepKey = (by: 1 | -1) => (e: ReactMouseEvent) => { step(by); if (e.detail) bodyRef.current?.focus({ preventScroll: true }); };
  // What he sends from it: the next one comes at once, his words on their way.
  const onStood = useLeanCallback((thread: string, _s: unknown, on: boolean) => { const l = landed.current; if (on && l && byId.get(l.id)?.t.id === thread) { l.sent = true; sent(); } }, [byId]);

  // A thread has one field, on the Request he opened it on, else on its first here (as By conversation, ThreadTimeList.tsx).
  const [fieldAt, setFieldAt] = useState<ReadonlyMap<string, string>>(new Map());
  const onField = useLeanCallback((thread: string, id: string | null) => setFieldAt((m) => { const next = new Map(m); if (id) next.set(thread, id); else next.delete(thread); return next; }), []);
  const holds = !!cur && (fieldAt.get(cur.t.id) ?? things.find((x) => x.needs && x.t.id === cur.t.id)?.id ?? cur.id) === cur.id;
  const begun = useSyncExternalStore(onDraftKeys, () => !!cur && draftHolds(cardDraftKey(cur.t.id)), () => false);

  const place = placeOf(queue), waits = rest(queue);
  return (
    <div ref={viewRef} className="one-card" data-testid="one-card" data-way={way} data-back={backTo?.id === at && !now1?.needs ? '' : undefined} onKeyDown={onKeyDown} onClick={() => { if (document.activeElement === document.body) bodyRef.current?.focus({ preventScroll: true }); }}>
      <div className="one-card-nav">
        <button type="button" className="btn btn-icon btn-sm" data-testid="one-card-prev" aria-label="Previous" disabled={!place || (place.of < 2 && !overHere)} onClick={stepKey(-1)}>{ICON_CHEVRON_LEFT}</button>
        <span className="one-card-pos" data-testid="one-card-pos" aria-live="polite">{place ? `${place.at} / ${place.of}` : ''}</span>
        <button type="button" className="btn btn-icon btn-sm" data-testid="one-card-next" aria-label="Next" disabled={!place || (place.of < 2 && !overHere)} onClick={stepKey(1)}>{ICON_CHEVRON_RIGHT}</button>
        {/* Said where the way's switch stands, so nothing moves for it. */}
        <span className="one-card-way">{elsewhere && fresh.length === 0 ? <button type="button" className="btn btn-sm" data-testid="one-card-over" onClick={() => step(1)}>{closed ? 'Closed meanwhile' : 'Handled elsewhere'} {'\u00b7'} Next</button>
          : fresh.length > 0 ? <button type="button" className="btn btn-sm" data-testid="one-card-fresh" onClick={showFresh}>{elsewhere ? 'Changed meanwhile' : `${fresh.length} new on this`} {'\u00b7'} Show</button> : wayKey}</span>
      </div>
      <OpensLines.Provider value={(way === 'thread' || !!cur?.whole) && !!at && backTo?.id === at}><NewsLaterOf.Provider value={news}><PressTwiceContext.Provider value><SendsVoiceNow.Provider value>
        <div ref={bodyRef} className="one-card-body" tabIndex={-1} data-testid="one-card-body" onInput={() => setWroteOn(at)} onFocusCapture={leaveField} onPointerDownCapture={() => { leaves.current = false; }} onClickCapture={onClickCapture} onKeyDownCapture={onKeyDownCapture}>
          {cur ? (
            <ul key={cur.id} className={`org-thread-list${way === 'request' ? ' thread-time-list' : ''} one-card-list`} data-testid="one-card-list" data-thing={cur.id} data-over={elsewhere ? '' : undefined} inert={elsewhere && !begun && wroteOn !== at}>
              {way === 'thread' || !cur.c.b || cur.whole ? whole(cur.t) : (
                <TimeItem c={cur.c} open kept first={false} begins={holds} wrote={begun} fieldAt={holds ? fieldAt.get(cur.t.id) : undefined} onField={onField} onOpen={NOTHING} onStood={onStood} whole={whole} toCard={toCard}
                  owner={owner} shared={shared} state={state} onFollowUp={onFollowUp} tasks={tasks} now={now} />
              )}
            </ul>
          ) : (
            waits > 0 ? <EmptyState size="section" testId="one-card-empty" title={waits + ' new'} action={{ label: 'Open', primary: true, testId: 'one-card-go-on', onClick: () => setQueue(goOn) }} />
              : <EmptyState size="section" testId="one-card-empty" title="Nothing needs you" action={{ label: 'Back to List', testId: 'one-card-to-list', onClick: toList }} />
          )}
        </div>
      </SendsVoiceNow.Provider></PressTwiceContext.Provider></NewsLaterOf.Provider></OpensLines.Provider>
      <UnheardVoices nameOf={nameOf} onOpen={open} />
      <LeftWords every={every} at={cur?.t.id} onOpen={toCard} />
      <OneCardDid key={at} did={did} at={at} onBack={back} />
    </div>
  );
}

const NOTHING = () => {};
/** The box a press of his greyed since `had`: his choice, where what he read by it greyed too. */
const lastOf = (now: ReadonlySet<string>, had: ReadonlySet<string>): string | undefined => { const came = [...now].filter((k) => !had.has(k)); return came.includes(DECISION_BOX) ? DECISION_BOX : came.pop(); };
/** Brings `el` in sight in the view's middle, where it is not. */
function toSee(body: HTMLElement | null, el: Element | null | undefined): void {
  if (!body || !el) return;
  const at = el.getBoundingClientRect(), view = body.getBoundingClientRect();
  if (at.top > view.bottom - 80 || at.bottom < view.top + 40) body.scrollBy({ top: at.top - view.top - 64, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
/** What he did here before he looked at the List: the last of it, and all that has not gone. */
const dids = new WeakMap<object, { node: string | undefined; did: readonly Did[] }>();
const leftDid = (root: object, node: string | undefined): readonly Did[] => { const was = dids.get(root); return was?.node === node ? was!.did.filter((d, i) => i === was!.did.length - 1 || (d.hold && heldUntil(d.hold) !== null)) : []; };
const isEmptyField = (el: Element): boolean => (el instanceof HTMLTextAreaElement ? !el.value : el instanceof HTMLElement && el.isContentEditable && !el.textContent?.trim());
/** The one he was on in each list, so the view opens at it again, and its other way at its thread. */
const last = new WeakMap<object, { thread: string; id: string }>();

/** The view is as tall as what the pane has left under the list's bar, so only a long answer scrolls, and inside the view. */
function useFill(view: RefObject<HTMLElement | null>, root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = view.current, box = scrollBoxOf(root.current);
    if (!el || !box || typeof ResizeObserver === 'undefined') return undefined;
    const read = () => {
      if (!box.clientHeight) return;
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      // What the list says under it (what his choice of places hides) keeps its room.
      let under = 0;
      for (let n = el.nextElementSibling; n; n = n.nextElementSibling) if (n instanceof HTMLElement && getComputedStyle(n).position !== 'absolute') under += n.offsetHeight;
      const px = Math.max(MIN_PX, Math.floor(box.clientHeight - top - under - END_PX));
      if (el.style.height !== `${px}px`) el.style.height = `${px}px`;
    };
    read();
    const later = frameLater(read), ro = new ResizeObserver(later);
    ro.observe(box);
    for (let up = el.parentElement; up && up !== box; up = up.parentElement) for (const x of up.children) if (!x.contains(el)) ro.observe(x);
    return () => { later.cancel(); ro.disconnect(); };
  }, [view, root]);
}
