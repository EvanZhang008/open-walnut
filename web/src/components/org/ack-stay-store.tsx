/**
 * The greyed cards of a list, read per card: a card draws again only when what it reads of them
 * changed, never on another card's press (2026-12-16: his Acknowledge on one card drew every card of
 * the Threads pane, the greyed set being one context value every card read). Each door below reads one
 * card's part: useAckStaysOf a primitive of it, useAckStaysFor the card's own record (with the list's
 * timer while it has one, and its own presses), kept the same object till that part changes. No door
 * hands a card the whole set (2026-12-17 review: the whole-set door drew every reader at any press).
 *
 * The list (useAckStay.tsx) puts its set in one store per list, in the layout phase of the commit that
 * made it. EVERY part of a card that reads the set reads it from this store: its row attributes
 * (useAckStayAttrs), its labels, keys, fold and boxes (useAckStaysFor, useAckStaysOf). One source, so no
 * commit draws one part of a card's grey without the others (2026-12-17: the stay label read the
 * list's context, new one commit before the card's data-ack-stay; in that commit the label's 42 px
 * slot stood in the card's flow, the scroll keeper read the taller card and the list scrolled 50 px;
 * the same review: the fold a list passed as a prop from its set). Only what is drawn with the list's
 * rows (a group's count, the lines of cards that left) reads AckStayContext, the set those rows were
 * drawn with, and no prop carries that set into a card (tests/web/ack-stay-one-source.test.ts).
 * Outside a list: none greyed.
 */
import { createContext, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { NO_STAYS, cardGreyed, type AckStays, type Stay } from './ack-stay';

export interface AckStaysStore { get: () => AckStays; subscribe: (fn: () => void) => () => void }

const NONE: AckStaysStore = { get: () => NO_STAYS, subscribe: () => () => {} };
export const AckStaysStoreContext = createContext<AckStaysStore>(NONE);

/** The list's store of its greyed set `m`, told each new set in the layout phase of its commit. */
export function useAckStaysStore(m: AckStays): AckStaysStore {
  const [box] = useState(() => {
    let now = m;
    const subs = new Set<() => void>();
    return {
      store: { get: () => now, subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; } } as AckStaysStore,
      set: (next: AckStays) => { if (next === now) return; now = next; for (const fn of [...subs]) fn(); },
    };
  });
  useLayoutEffect(() => { box.set(m); }, [box, m]);
  return box.store;
}

/** What one card reads of its list's greyed set: `select` returns a primitive, or the card's own record (one object till it changes), so the card draws again only when it changed: never as another card's press moves the list's timer. */
export function useAckStaysOf<T extends string | number | boolean | Stay | null | undefined>(select: (m: AckStays) => T): T {
  const store = useContext(AckStaysStoreContext);
  const read = () => select(store.get());
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The list's greyed set as it is when called, for an effect of what draws the list itself (ThreadTimeList.tsx): a card reads its own part (above, below), and this draws nothing when it changes. */
export function useAckStaysNow(): () => AckStays {
  return useContext(AckStaysStoreContext).get;
}

/** The list the card is drawn in, as a key for what is kept per list (thread-decided.ts): it reads nothing of the set, and draws nothing when it changes. */
export const useAckStaysList = (): AckStaysStore => useContext(AckStaysStoreContext);

/** A press's key in `presses` is the card's id, or its id and the boxes it read (ack-stay.ts pressKey). */
const ownPress = (key: string, id: string): boolean => key === id || key.startsWith(`${id}\n`);

/**
 * The part of the set `m` card `id` reads (every reader of a card's grey reads only its own record:
 * ack-stay.ts cardGreyed, boxGreyed, undoOf and the rest take the card's id): its record, the list's
 * timer while it has one, its own presses. NO_STAYS for a card with none. Pure.
 */
export function cardPartOf(m: AckStays, id: string): AckStays {
  const stay = m.stays.get(id);
  const presses = [...m.presses].filter(([k]) => ownPress(k, id));
  if (!stay && !presses.length) return NO_STAYS;
  return { stays: stay ? new Map([[id, stay]]) : NO_STAYS.stays, deadline: m.deadline, presses: presses.length ? new Map(presses) : NO_STAYS.presses };
}

/** Two parts of card `id` read the same. Pure. */
function samePart(a: AckStays, b: AckStays, id: string): boolean {
  if (a === b) return true;
  if (a.stays.get(id) !== b.stays.get(id) || a.deadline !== b.deadline || a.presses.size !== b.presses.size) return false;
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
  const until = useAckStaysOf((m) => (cardGreyed(m, threadId) ? String(m.deadline) : null));
  const gone = useAckStaysOf((m) => !!m.stays.get(threadId)?.gone);
  return useMemo(() => stayAttrsOf(until, gone), [until, gone]);
}
