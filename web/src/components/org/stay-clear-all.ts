/**
 * Clear all of a list (threads_ack_clear): the one act behind the key on every greyed card or box
 * (stay-label.tsx) and the first row of the Organize menu (OrganizeClear.tsx). It clears what is dealt
 * with, so only open work is left. A card greyed whole leaves the list; the greyed messages of a card
 * that still needs the user fold behind its Load earlier. Only what is dealt with is greyed, so nothing
 * unread and no open decision goes. A card the user is writing or dictating in stays, and only the box
 * with the unsent words stands open on it. Then every card folds what is done with, pressed in this visit
 * or not (foldAll): what was read earlier, on another device, or opened by hand is grey too, so the key
 * must act on it. A card whose write is still on its way goes the moment it is answered: the key shows
 * from the press on, so a press on it must never be lost.
 *
 * It only lets go of what the page holds; the server has the presses already. So its Undo (`back`) puts
 * the same greyed cards and messages back where they stood and writes nothing.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { saveOwedWords } from '@/utils/drafts';
import { greysSome, type AckStays } from './ack-stay';
import { backCount, clearPast, greyedCount, putBack } from './ack-stay-draw';
import { focusPastClear } from './ack-stay-focus';
import { DONE_IN, DONE_OPEN, foldAll, noteBack, noteCleared, type StayClear } from './ack-stay-release';
import { drawnAtClear, keepAtClear } from './drawn-open';
import { sendAcksNow } from './ack-grace';
import { greysTillHeLeaves, type GreysStay } from './fold-as-he-leaves';
import { CLEAR_ROWS, holdPastClear } from './keep-past-clear';
import { MIC_AT_WORK, cardsWithWords, writesUnder } from './stay-writing';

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
const but = (m: AckStays, staying: ReadonlySet<string>): AckStays => ({ ...m, stays: new Map([...m.stays].filter(([id]) => !staying.has(id))) });

/** The cards on the page, but those of `stays`, with something he is done with standing open that a press folds: a box with his words not sent stays, and what he says goes with its field, so a card with a mic at work is left as it is. */
function cardsOpen(stays: ReadonlyMap<string, unknown>): number {
  if (typeof document === 'undefined') return 0;
  const ids = [...document.querySelectorAll<HTMLElement>(`[${DONE_OPEN}], [${DONE_IN}]`)].flatMap((x) => {
    const card = x.closest<HTMLElement>(CLEAR_ROWS), id = card?.dataset.threadId;
    return card && id && !stays.has(id) && !card.querySelector(MIC_AT_WORK) && !(x.hasAttribute(DONE_OPEN) && writesUnder(x, card)) ? [id] : [];
  });
  return new Set(ids).size;
}

type SetModel = (f: (m: AckStays) => AckStays) => void;
/** One press of his that waits: the cards whose write is not answered yet, and the key he pressed with the card it stood on. */
interface Waits { ids: Set<string>; from: HTMLElement | undefined; row: HTMLElement | undefined }

export interface ClearAll {
  clear: ListClear | null;
  /** A write of his on the card `id` is on its way, till the end this returns runs, once. A newer act of his on a card that waits to go keeps it. */
  pressOut: (id: string) => () => void;
  /** One of those is not answered yet. */
  isOut: (id: string) => boolean;
}

/** `drawn`: the model as the page last drew it, never a press made since. `key`: the list; another one shown has nothing to put back. */
export function useClearAll({ on, listKey, m, drawn, setModel }: { on: boolean; listKey: string; m: AckStays; drawn: { readonly current: AckStays }; setModel: SetModel }): ClearAll {
  const [cleared, setCleared] = useState<{ key: string; m: AckStays } | null>(null);
  // His writes still on their way, by card (his press, his choice, his Undo, his Reopen): let go now, such a card would leave and come back.
  const out = useRef(new Map<string, number>());
  const waits = useRef<Waits | null>(null);
  const [, setAnswered] = useState(0);
  const pressOut = useLeanCallback((id: string): (() => void) => {
    out.current.set(id, (out.current.get(id) ?? 0) + 1);
    waits.current?.ids.delete(id);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const n = (out.current.get(id) ?? 1) - 1;
      if (n > 0) out.current.set(id, n); else out.current.delete(id);
      if (waits.current?.ids.has(id)) setAnswered((x) => x + 1);
    };
  }, []);
  const isOut = useLeanCallback((id: string): boolean => out.current.has(id), []);
  // The focus goes on first to a card that stays (the key he pressed may leave). A stay drawn anew since the model he saw
  // (a press made in the same frame) is his newer act: it stays too. `more`: what a press before let go is the same Clear all.
  const letGo = useLeanCallback((seen: AckStays, staying: ReadonlySet<string>, from: HTMLElement | undefined, more: boolean): void => {
    const { c, went } = goes(seen, staying);
    if (!went.stays.size) return;
    focusPastClear(from, new Set(c.ids));
    keepAtClear(went.stays.keys(), more);
    noteCleared(went.stays.keys(), c.ids, c.boxes);
    holdPastClear(from, new Set(c.ids));
    setCleared((was) => ({ key: listKey, m: more && was?.key === listKey ? { ...went, stays: new Map([...was.m.stays, ...went.stays]), presses: new Map([...was.m.presses, ...went.presses]) } : went }));
    setModel((now) => clearPast(now, new Set([...now.stays].filter(([id, s]) => seen.stays.get(id) !== s || c.next.stays.has(id)).map(([id]) => id))).next);
  }, [listKey]);
  const run = useLeanCallback((from?: HTMLElement): void => {
    // He puts them away: no Undo of his is left to wait for.
    sendAcksNow();
    // What keeps its place for his words asks the drafts (unsent-in.ts), which a field writes a moment after his last key.
    saveOwedWords();
    const seen = drawn.current;
    const writes = cardsWithWords(seen.stays.keys());
    const later = [...seen.stays].filter(([id, s]) => !writes.has(id) && (out.current.has(id) || s.pending)).map(([id]) => id);
    waits.current = later.length ? { ids: new Set(later), from, row: from?.closest<HTMLElement>(CLEAR_ROWS) ?? undefined } : null;
    const staying = new Set([...writes, ...later]);
    if (!goes(seen, staying).went.stays.size) holdPastClear(from, new Set());
    letGo(seen, staying, from, false);
    if (later.length) keepAtClear(later, true);
    foldAll();
  }, [letGo]);
  // As he leaves the page all of it goes, as at a reload, and with no Undo of its own: he pressed nothing. What he writes in stays, and so does one whose write is on its way.
  useEffect(() => {
    const going = ({ but, his }: GreysStay) => { const seen = drawn.current; return goes(seen, new Set([...but, ...cardsWithWords(seen.stays.keys()), ...[...seen.stays].filter(([id, s]) => (his && !s.gone) || out.current.has(id) || s.pending).map(([id]) => id)])); };
    return on ? greysTillHeLeaves({ any: (stay) => going(stay).went.stays.size > 0, letGo: (stay) => {
      const { c, went } = going(stay);
      noteCleared(went.stays.keys(), c.ids, c.boxes);
      setModel((now) => clearPast(now, new Set([...now.stays].filter(([id]) => !went.stays.has(id)).map(([id]) => id))).next);
    } }) : undefined;
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps -- refs, and the list's own setter
  // Those that waited, once nothing of his on them is on its way: with nothing of them greyed any more (refused, or news that needs him) they stay.
  useLayoutEffect(() => {
    const w = waits.current;
    const due = w ? [...w.ids].filter((id) => !out.current.has(id) && !m.stays.get(id)?.pending) : [];
    if (!w || !due.length) return;
    for (const id of due) w.ids.delete(id);
    if (!w.ids.size) waits.current = null;
    const writes = cardsWithWords(due);
    const now = new Set(due.filter((id) => !writes.has(id) && m.stays.has(id) && greysSome(m.stays.get(id)!)));
    // The answer may have drawn the key anew: the card it stood on says where he pressed.
    letGo(m, new Set([...m.stays.keys()].filter((id) => !now.has(id))), [w.from, w.row].find((el) => el?.isConnected), true);
  });
  // Beside them, the cards with something he is done with standing open.
  const ready = useLeanCallback((): number => { const left = but(m, cardsWithWords(m.stays.keys())); return greyedCount(left) + cardsOpen(left.stays); }, [m]);
  const undo = useLeanCallback((): void => {
    if (!cleared) return;
    waits.current = null;
    setCleared(null);
    // A card he pressed again since keeps that newer act, as putBack does.
    const back = [...cleared.m.stays.keys()].filter((id) => !m.stays.has(id));
    noteBack(back);
    drawnAtClear(back);
    setModel((now) => putBack(now, cleared.m, Date.now()));
  }, [cleared, m]);
  const n = on ? greyedCount(m) : 0;
  const last = on && cleared?.key === listKey ? backCount(cleared.m) : 0;
  const clear = useMemo(() => (on ? { n, run, ready, back: last ? { n: last, run: undo } : null } : null), [on, n, last, run, ready, undo]);
  return { clear, pressOut, isOut };
}
