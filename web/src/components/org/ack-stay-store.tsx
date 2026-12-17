/**
 * The greyed cards of a list, read per card: a card draws again only when what it reads of them
 * changed, never on another card's press (2026-12-16: his Acknowledge on one card drew every card of
 * the Threads pane, the greyed set being one context value every card read).
 *
 * The list (useAckStay.tsx) puts its set in one store per list, in the layout phase of the commit that
 * made it. EVERY part of a card that reads the set reads it from this store: its row attributes
 * (useAckStayAttrs), its labels, keys, fold and boxes (useAckStays, useAckStaysOf). One source, so no
 * commit draws one part of a card's grey without the others (2026-12-17: the stay label read the
 * list's context, new one commit before the card's data-ack-stay; in that commit the label's 42 px
 * slot stood in the card's flow, the scroll keeper read the taller card and the list scrolled 50 px).
 * Only what is drawn with the list's rows (a group's count, the lines of cards that left) reads
 * AckStayContext, the set those rows were drawn with (tests/web/ack-stay-one-source.test.ts).
 * Outside a list: none greyed.
 */
import { createContext, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { NO_STAYS, cardGreyed, type AckStays } from './ack-stay';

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

/** What one card reads of its list's greyed set: `select` returns a primitive, so the card draws again only when it changed. */
export function useAckStaysOf<T extends string | number | boolean | null | undefined>(select: (m: AckStays) => T): T {
  const store = useContext(AckStaysStoreContext);
  const read = () => select(store.get());
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The whole greyed set, for a part of a card that needs more than a primitive of it (its labels, its boxes' pictures). */
export function useAckStays(): AckStays {
  const store = useContext(AckStaysStoreContext);
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** A card's row attributes of its grey (useAckStay.tsx ackStayAttrs), read per card. */
export function useAckStayAttrs(threadId: string): { 'data-ack-stay'?: ''; 'data-ack-until'?: string } {
  const until = useAckStaysOf((m) => (cardGreyed(m, threadId) ? String(m.deadline) : null));
  return useMemo(() => (until === null ? {} : { 'data-ack-stay': '', 'data-ack-until': until }), [until]);
}
