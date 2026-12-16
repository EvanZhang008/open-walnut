/**
 * The greyed cards of a list (AckStayContext) read per card: a card draws again only when what it
 * reads of them changed, never on another card's press (2026-12-16: his Acknowledge on one card drew
 * every card of the Threads pane, the greyed set being one context value every card read).
 *
 * The list (useAckStay.tsx) puts its set in one store per list, in the layout phase of the commit that
 * made it; a card reads its own part with a selector (useAckStaysOf), which returns a primitive. A
 * part that needs the whole set (the card's stay label) is its own small component that reads the
 * context, so only it draws again. Outside a list: none greyed, as AckStayContext's default.
 */
import { createContext, use, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { NO_STAYS, cardGreyed, type AckStays } from './ack-stay';
import { AckStayContext } from './useAckStay';
import { AckStayLabel } from './stay-label';
import type { Writers } from './closed-reason';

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

/** What one card reads of its list's greyed set: `select` returns a primitive. */
export function useAckStaysOf<T extends string | number | boolean | null | undefined>(select: (m: AckStays) => T): T {
  const store = useContext(AckStaysStoreContext);
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}

/** A card's row attributes of its grey (useAckStay.tsx ackStayAttrs), read per card. */
export function useAckStayAttrs(threadId: string): { 'data-ack-stay'?: ''; 'data-ack-until'?: string } {
  const until = useAckStaysOf((m) => (cardGreyed(m, threadId) ? String(m.deadline) : null));
  return useMemo(() => (until === null ? {} : { 'data-ack-stay': '', 'data-ack-until': until }), [until]);
}

/** The card's stay label, reading the whole greyed set itself (so its card does not). */
export function CardStayLabel({ threadId, writers }: { threadId: string; writers?: Writers }) {
  return <AckStayLabel m={use(AckStayContext)} threadId={threadId} {...(writers ? { writers } : {})} />;
}
