/**
 * What a lighter card keeps of his presses while they can be taken back: which answers a press named, that its foot had a key for
 * several, that it had "Reply to thread...". The press itself is kept outside the card (ack-stay-store.tsx) and outlives it: he goes from
 * By conversation to the List and back, the answer is still grey, and what the card knew of the press had gone with the card, its Undo
 * and its foot too (2026-12-28). So it is kept here, by name, as long as a press on the thread stands; a card drawn with none starts anew.
 */
import { useContext, useEffect, useRef, type MutableRefObject } from 'react';
import { AckStaysStoreContext, useAckStaysOf } from './ack-stay-store';

/** Per list, as its presses are. */
const KEPT = new WeakMap<object, Map<string, MutableRefObject<unknown>>>();
const keptIn = (store: object): Map<string, MutableRefObject<unknown>> => { let m = KEPT.get(store); if (!m) KEPT.set(store, (m = new Map())); return m; };

/** A ref that a card drawn again finds as it left it, while a press of his on `threadId` stands. `name`: what it is of; none: this drawing's alone. */
export function useKeptByPress<T>(threadId: string, name: string | undefined, first: T): MutableRefObject<T> {
  const store = useContext(AckStaysStoreContext), stands = useAckStaysOf((m) => m.stays.has(threadId));
  const key = name === undefined ? undefined : `${threadId}\n${name}`, own = useRef<MutableRefObject<T> | null>(null);
  own.current ??= (stands && key !== undefined && (keptIn(store).get(key) as MutableRefObject<T> | undefined)) || { current: first };
  const ref = own.current;
  useEffect(() => {
    if (key === undefined) return;
    // Its press taken back or let go: nothing for the next drawing to find.
    if (stands) keptIn(store).set(key, ref); else if (keptIn(store).get(key) === ref) keptIn(store).delete(key);
  }, [store, key, stands, ref]);
  return ref;
}
