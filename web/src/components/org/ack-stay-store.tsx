/**
 * The greyed cards of a list, read per card: a card draws again only when what it reads of them
 * changed, never on another card's press (2026-12-16: his Acknowledge on one card drew every card of
 * the Threads pane, the greyed set being one context value every card read). Each door below reads one
 * card's part: useAckStaysOf a primitive of it, useAckStaysFor the card's own record (with its own end
 * and its own presses), kept the same object till that part changes. No door
 * hands a card the whole set (2026-12-17 review: the whole-set door drew every reader at any press).
 *
 * The list (useAckStay.tsx) keeps its set here, one store per list and the only copy of it (staysModel): the
 * list draws its rows from it and the cards read their part of it. His press is told to the cards first, so the
 * frame after it draws the card he pressed and nothing else; the list (its counts, its groups, the write) comes
 * once that frame is painted (2026-12-25: the whole list drew before the card did). EVERY part of a card that reads the set reads it from this store: its row attributes
 * (useAckStayAttrs), its labels, keys, fold and boxes (useAckStaysFor, useAckStaysOf). One source, so no
 * commit draws one part of a card's grey without the others (2026-12-17: the stay label read the
 * list's context, new one commit before the card's data-ack-stay; in that commit the label's 42 px
 * slot stood in the card's flow, the scroll keeper read the taller card and the list scrolled 50 px;
 * the same review: the fold a list passed as a prop from its set). Only what is drawn with the list's
 * rows (a group's count, the lines of cards that left) reads AckStayContext, the set those rows were
 * drawn with, and no prop carries that set into a card (tests/web/ack-stay-one-source.test.ts).
 * Outside a list: none greyed.
 */
import { createContext, useContext, useMemo, useRef, useSyncExternalStore } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { writeAfterPaint } from '@/utils/write-after-paint';
import { NO_STAYS, cardGreyed, type AckStays, type Stay } from './ack-stay';
import { endOf, ownPress } from './ack-stay-ends';

export interface AckStaysStore { get: () => AckStays; subscribe: (fn: () => void) => () => void }

/** Outside a list. */
export const NO_LIST: AckStaysStore = { get: () => NO_STAYS, subscribe: () => () => {} };
export const AckStaysStoreContext = createContext<AckStaysStore>(NO_LIST);

/** A list's greyed set with what it is of: the node it shows, and the read whose taken cards it greyed (`left`: useAckStay.tsx). */
export interface StaysHeld { key: string; m: AckStays; left?: OrgThread[] | null }

/** Where one list keeps its greyed set. Every reader of it, the list and its cards, reads this. */
export interface StaysModel {
  /** What the list draws from (`get`), told when it is to draw again (`asked`: a count, a new one each time). `drew`: what it drew. A settle
   *  it drew already moves `get` alone: read as the store's own value, that drew the whole list once more after each answer (2026-12-29). */
  held: { get: () => StaysHeld; asked: () => number; drew: (h: StaysHeld) => void; subscribe: (fn: () => void) => () => void };
  /** What the cards read their part of. */
  cards: AckStaysStore;
  /** The set as it is now, for a handler. */
  latest: { readonly current: AckStays };
  /** The set as the page last drew it, for an act on all he sees (his Clear all): a press made in the same turn is not on it yet. */
  drawn: { readonly current: AckStays };
  /** Any change but his press: the cards and the list draw it in one commit. */
  set: (change: (h: StaysHeld) => StaysHeld) => void;
  /** His press: its card draws it in the frame after it, the list once that frame is painted. */
  press: (change: (h: StaysHeld) => StaysHeld) => void;
  /** Runs `act` (the write of that press) once its frame is painted, in the same turn as the list hears of the press. */
  afterPress: <T>(act: () => Promise<T>) => Promise<T>;
  /** What the list's render made of `from` (news ended a grey, another node is shown): kept, the cards told, the list asked to draw again only with `again`. */
  settled: (from: StaysHeld, to: StaysHeld, again: boolean) => void;
}

/** A list's model, `first` its set at the start. Built here, so it holds no render of the list (useLeanCallback.ts).
 *  `kept`: told the set at his press, before any frame: a card taken down in that frame comes back greyed (AckStayOpts.keep). */
export function staysModel(first: StaysHeld, kept?: (m: AckStays) => void): StaysModel {
  let now = first, drawn = first.m, listDrew = first, asked = 0;
  // React draws a change told in this turn before a microtask asked for after it.
  const noteDrawn = () => queueMicrotask(() => { drawn = now.m; });
  const cards = new Set<() => void>(), lists = new Set<() => void>();
  const tell = (whom: Set<() => void>) => { for (const fn of [...whom]) fn(); };
  const askList = () => { if (listDrew !== now) asked++; tell(lists); };
  const change = (f: (h: StaysHeld) => StaysHeld): boolean => {
    const next = f(now);
    if (next.key === now.key && next.m === now.m && next.left === now.left) return false;
    now = next;
    tell(cards);
    noteDrawn();
    return true;
  };
  let acts: Array<() => void> | null = null;
  const soon = (act?: () => void) => {
    if (acts) { if (act) acts.push(act); return; }
    acts = act ? [act] : [];
    writeAfterPaint(() => { const due = acts ?? []; acts = null; for (const fn of due) fn(); askList(); });
  };
  const listen = (whom: Set<() => void>) => (fn: () => void) => { whom.add(fn); return () => { whom.delete(fn); }; };
  return {
    held: { get: () => now, asked: () => asked, drew: (h) => { listDrew = h; }, subscribe: listen(lists) },
    cards: { get: () => now.m, subscribe: listen(cards) },
    latest: { get current() { return now.m; } },
    drawn: { get current() { return drawn; } },
    set: (f) => { if (change(f)) askList(); },
    press: (f) => { if (change(f)) { kept?.(now.m); soon(); } },
    afterPress: (act) => new Promise((done) => soon(() => done(act()))),
    settled: (from, to, again) => {
      if (now !== from) return;
      const news = now.m !== to.m;
      now = to;
      if (news) { tell(cards); noteDrawn(); }
      if (again) askList(); else listDrew = to;
    },
  };
}

/** What one card reads of its list's greyed set: `select` returns a primitive, or the card's own record (one object till what a card draws of it changes), so the card draws again only when it changed: never at another card's press. */
export function useAckStaysOf<T extends string | number | boolean | Stay | null | undefined>(select: (m: AckStays) => T): T {
  const store = useContext(AckStaysStoreContext);
  const kept = useRef<T | undefined>(undefined);
  const read = (): T => { const next = select(store.get()), last = kept.current; return (kept.current = isStay(last) && isStay(next) && sameStay(last, next) ? last : next); };
  return useSyncExternalStore(store.subscribe, read, read);
}

/** Whether his press on a card's last box, or his Undo, is still out: the card is drawn as at that press then (ack-stay-draw.ts rowDrawn). */
export const pressOut = (m: AckStays, id: string): boolean => { const s = m.stays.get(id); return !!s && (!!s.pending || !!s.undoOut); };

/**
 * A fact kept beside the rows (cards-read.ts, queued-now.ts) as card `id` draws it: `now`, and while his press is out as it
 * was at the press, as the card's row is, so the two are never of different moments. `now` null: the card does not
 * read it now, and `read` says what it is should a press need it.
 */
export function useAtPress<V>(id: string, now: { v: V } | null, read: () => V): { v: V } | null {
  const out = useAckStaysOf((m) => pressOut(m, id));
  const last = useRef<{ now: { v: V } | null; atPress: { v: V } | null }>({ now: null, atPress: null });
  last.current = out ? { ...last.current, atPress: last.current.atPress ?? last.current.now ?? { v: read() } } : { now, atPress: null };
  return last.current.atPress ?? now;
}

/** What of a card's record the list alone reads (ack-stay-draw.ts settleStays): that its press was filed, and shown read. No part of a card draws them. */
const LIST_MARKS: ReadonlySet<string> = new Set<keyof Stay>(['filed', 'done']);
const isStay = (x: unknown): x is Stay => typeof x === 'object' && x !== null;
/** Two records of one card draw the same: they differ in the list's own marks at most. Pure. */
export function sameStay(a: Stay | undefined, b: Stay | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof Stay>) if (!LIST_MARKS.has(k) && !Object.is(a[k], b[k])) return false;
  return true;
}

/** The list's greyed set as it is when called, for an effect of what draws the list itself (ThreadTimeList.tsx): a card reads its own part (above, below), and this draws nothing when it changes. */
export function useAckStaysNow(): () => AckStays {
  return useContext(AckStaysStoreContext).get;
}

/** The list the card is drawn in, as a key for what is kept per list (thread-decided.ts): it reads nothing of the set, and draws nothing when it changes. */
export const useAckStaysList = (): AckStaysStore => useContext(AckStaysStoreContext);

/**
 * The part of the set `m` card `id` reads (every reader of a card's grey reads only its own record:
 * ack-stay.ts cardGreyed, boxGreyed, undoOf and the rest take the card's id): its record, its
 * own end (`deadline`), its own presses. NO_STAYS for a card with none. Pure.
 */
export function cardPartOf(m: AckStays, id: string): AckStays {
  const stay = m.stays.get(id);
  const presses = [...m.presses].filter(([k]) => ownPress(k, id));
  if (!stay && !presses.length) return NO_STAYS;
  return { stays: stay ? new Map([[id, stay]]) : NO_STAYS.stays, deadline: endOf(m, id), presses: presses.length ? new Map(presses) : NO_STAYS.presses };
}

/** Two parts of card `id` read the same. Pure. */
function samePart(a: AckStays, b: AckStays, id: string): boolean {
  if (a === b) return true;
  if (!sameStay(a.stays.get(id), b.stays.get(id)) || a.deadline !== b.deadline || a.presses.size !== b.presses.size) return false;
  for (const [k, v] of b.presses) if (a.presses.get(k) !== v) return false;
  return true;
}

/**
 * Card `threadId`'s part of its list's greyed set (cardPartOf), for a part of the card that reads more
 * than a primitive of it (its labels, its boxes' pictures): the same object till that part changes, so
 * another card's press draws nothing here. Read with the helpers of ack-stay.ts for this card's id only.
 */
export function useAckStaysFor(threadId: string): AckStays {
  const store = useContext(AckStaysStoreContext);
  const read = useMemo(() => partReader(store, threadId), [store, threadId]);
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The snapshot reader of card `id`'s part, cached: made here, so it holds no render's scope (tests/web/lean-callback-ratchet.test.ts). */
function partReader(store: AckStaysStore, id: string): () => AckStays {
  let last: AckStays | null = null;
  return () => {
    const next = cardPartOf(store.get(), id);
    if (last && samePart(last, next, id)) return last;
    return (last = next);
  };
}

/** What a greyed card's row carries: when it leaves, and that another's write took it out of the list (gone-stay.ts). */
export interface StayAttrs { 'data-ack-stay'?: ''; 'data-ack-until'?: string; 'data-ack-gone'?: '' }
/** The attributes of a card greyed until `until` (null: not greyed). Pure. */
export const stayAttrsOf = (until: string | null, gone: boolean): StayAttrs => (until === null ? {} : { 'data-ack-stay': '', 'data-ack-until': until, ...(gone ? { 'data-ack-gone': '' } : {}) });

/** A card's row attributes of its grey (useAckStay.tsx ackStayAttrs), read per card. */
export function useAckStayAttrs(threadId: string): StayAttrs {
  const until = useAckStaysOf((m) => (cardGreyed(m, threadId) ? String(endOf(m, threadId)) : null));
  const gone = useAckStaysOf((m) => !!m.stays.get(threadId)?.gone);
  return useMemo(() => stayAttrsOf(until, gone), [until, gone]);
}
