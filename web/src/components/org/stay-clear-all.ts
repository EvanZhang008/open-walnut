/**
 * His Clear all of a list (threads_ack_clear): the one act behind the key on every greyed card or box
 * (stay-label.tsx) and the first row of the Organize menu (OrganizeClear.tsx; 2026-12-24, the user: one
 * simple key that clears what he has dealt with, so what he works on is left). A card greyed whole leaves
 * the list; the greyed messages of a card that still needs him fold behind its Load earlier. Nothing he
 * has not dealt with is greyed, so nothing unread and no open decision goes. What still waits on the
 * server stays, and so does a card he is writing or dictating in.
 *
 * It only lets go of what the page holds; the server had his presses already. So its Undo (`back`) puts
 * the same greyed cards and messages back where they stood and writes nothing.
 */
import { createContext, useContext, useMemo, useState, type RefObject } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { AckStays } from './ack-stay';
import { clearPast, greyedCount, putBack } from './ack-stay-draw';
import { focusPastClear } from './ack-stay-focus';
import { noteReleased, type StayClear } from './ack-stay-release';
import { holdPastClear } from './keep-past-clear';
import { cardsWithWords } from './stay-writing';

/** The list's Clear all for a key that stands on no card. `ready`: how many cards a press would touch now, read off the page. */
export interface ListClear extends StayClear {
  ready: () => number;
  /** Puts back what the last one took, `n` cards; null with none to put back. */
  back: { n: number; run: () => void } | null;
}

/** Null outside a list that greys, and with the switch off: there is no such act there. */
export const ListClearContext = createContext<ListClear | null>(null);
export const useListClear = (): ListClear | null => useContext(ListClearContext);

/** What a Clear all of `m` lets go (`went`), with the cards of `staying` kept. Pure. */
const goes = (m: AckStays, staying: ReadonlySet<string>) => {
  const c = clearPast(m, staying);
  return { c, went: { ...m, stays: new Map([...m.stays].filter(([id]) => !c.next.stays.has(id))) } satisfies AckStays };
};

type SetModel = (f: (m: AckStays) => AckStays) => void;

/** `out`: the cards whose write is still on its way. `latest`: the model as drawn. `key`: the list; another one shown has nothing to put back. */
export function useClearAll({ on, listKey, m, latest, out, setModel }: { on: boolean; listKey: string; m: AckStays; latest: RefObject<AckStays>; out: RefObject<ReadonlyMap<string, unknown>>; setModel: SetModel }): ListClear | null {
  const [cleared, setCleared] = useState<{ key: string; m: AckStays } | null>(null);
  const staying = useLeanCallback((of: AckStays): Set<string> => new Set([...out.current.keys(), ...cardsWithWords(of.stays.keys())]), []);
  // Read from the model as it stands now. The focus goes on first to a card that stays (the key he pressed
  // may leave). A stay drawn anew since the model he saw (a press made in the same frame) is his newer act: it stays too.
  const run = useLeanCallback((from?: HTMLElement): void => {
    const seen = latest.current;
    const { c, went } = goes(seen, staying(seen));
    if (!went.stays.size) return;
    focusPastClear(from, new Set(c.ids));
    noteReleased(c.ids, c.boxes);
    holdPastClear(from, new Set(c.ids));
    setCleared({ key: listKey, m: went });
    setModel((now) => clearPast(now, new Set([...now.stays].filter(([id, s]) => seen.stays.get(id) !== s || c.next.stays.has(id)).map(([id]) => id))).next);
  }, [listKey]);
  const ready = useLeanCallback((): number => greyedCount(goes(m, staying(m)).went), [m]);
  const undo = useLeanCallback((): void => {
    if (!cleared) return;
    setCleared(null);
    setModel((now) => putBack(now, cleared.m));
  }, [cleared]);
  const n = on ? greyedCount(m) : 0;
  const last = on && cleared?.key === listKey ? greyedCount(cleared.m) : 0;
  return useMemo(() => (on ? { n, run, ready, back: last ? { n: last, run: undo } : null } : null), [on, n, last, run, ready, undo]);
}
