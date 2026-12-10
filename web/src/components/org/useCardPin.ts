/**
 * A card he is busy on stays in the list it is drawn in (request-view-model.ts requestCards `pin`).
 * A request draws its cards in two lists: those in sight and its "n read replies" fold. A card moves
 * between them when it is read or when the stay that kept it ends, and React mounts it anew there,
 * dropping what lives in it: his open Reply box, a Branch out on its way and its line. So while he is
 * busy on a card (an open, unsent field, a Branch out not yet settled, an answer he is changing) the
 * card is pinned where it was when he began; it goes where its reads say once he sends or closes it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { CardPlace } from './request-view-model';

/** One pinned card: the list it stays in and the names of the replies it stands for. */
export interface CardPinEntry { at: CardPlace; names: readonly string[] }

/** What a card is handed: the list it is drawn in now, and the request's setter. */
export interface CardPin { at: CardPlace; set: (key: string, pin: CardPinEntry | null) => void }

/** The request's pins: the setter its cards call, and the reply names pinned to each list (for requestCards). */
export function useRequestPins(): { set: CardPin['set']; byName: ReadonlyMap<string, CardPlace> } {
  const [pins, setPins] = useState<ReadonlyMap<string, CardPinEntry>>(() => new Map());
  const set: CardPin['set'] = useLeanCallback((key: string, pin: CardPinEntry | null) => setPins((m) => {
    const was = m.get(key);
    if (!pin ? !was : was && was.at === pin.at && was.names.join() === pin.names.join()) return m;
    const next = new Map(m);
    if (pin) next.set(key, pin); else next.delete(key);
    return next;
  }), []);
  const byName = useMemo(() => new Map([...pins.values()].flatMap((p) => p.names.map((n) => [n, p.at] as const))), [pins]);
  return { set, byName };
}

/**
 * Pins the card `key` (its replies `names`) in the list it is drawn in from the moment `busy` turns
 * true, and lets go when it turns false or the card is no longer drawn (he closed the fold).
 */
export function useCardPin(busy: boolean, key: string, names: readonly string[], pin: CardPin | undefined): void {
  const now = useRef({ names, pin });
  now.current = { names, pin };
  // The list is read when he begins, never after: a pinned card stays put.
  useEffect(() => { const { pin: p, names: n } = now.current; p?.set(key, busy ? { at: p.at, names: n } : null); }, [busy, key]);
  useEffect(() => () => now.current.pin?.set(key, null), [key]);
}
