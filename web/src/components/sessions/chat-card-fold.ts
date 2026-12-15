/**
 * An older chat card of a thread whose words a newer write replaced folds to one row once the newer card
 * is drawn below it (experiment threads_chat_cards; chat-thread-card.tsx). 2026-12-15, the user, paraphrased:
 * why is the same card there twice. A session wrote one decision's summary twice in two turns; the chat
 * drew a whole card at each, both headed "Needs you", both with Reply, and he answered on the older one.
 * The owner's decision (the approved design: a correction folds under Earlier): such a card draws as ONE
 * compact grey row, the light row's look (chat-thread-card-light.tsx): the thread's title, "Updated" and
 * the "Latest reply" link to the newest card. No state head, no Reply, no Acknowledge. A click on the row
 * opens its old words below it, read only and greyed; a second click closes them. Only the newest card of
 * a thread in the chat asks him anything.
 *
 * "A newer card drawn below" is read from the cards the chat draws (DrawnCards, one store per chat history),
 * never from the rows that wrote the thread (cardTimesOf counts a turn that wrote it with no card), and
 * counts only once that card has its own end line: while it still streams, the older card keeps its whole
 * look, so it changes once, never back and forth. A card whose Reply row is open never folds: his words
 * typed there would leave with the row.
 */
import { createContext, useLayoutEffect, useState } from 'react';
import type { PartFoot } from './chat-thread-card-model';

/**
 * The standings whose words a newer write of the thread replaced (their foot line says "Updated · Latest
 * reply": PART_FOOTS): the ones that fold once a newer card of the thread is drawn below. Every standing is
 * placed, so a new one fails the type check until someone decides. Guard: tests/web/chat-card-fold.test.ts
 * (every standing that links to the latest reply is here).
 */
export const FOLDS: Record<PartFoot, boolean> = { ack: false, read: false, replaced: true, updated: true, kept: false, missing: false };

/** A card the chat draws: the thread it is of now (followed through a merge), its row's time (ms; a row still streaming is the chat's newest), and whether its end line came. */
export interface DrawnCard { thread: string; at: number; closed: boolean }

/** The time a card's row stands at among the chat's cards: a row still streaming is below every saved one. Pure. */
export function drawnAtOf(rowAt: string, streaming: boolean): number {
  return streaming ? Number.POSITIVE_INFINITY : Date.parse(rowAt);
}

/** Whether a card of `own.thread` with its end line is drawn below `own` (a later row). Pure. */
export function newerCardDrawn(cards: Iterable<DrawnCard>, own: { thread: string; at: number }): boolean {
  if (Number.isNaN(own.at)) return false;
  for (const c of cards) if (c.thread === own.thread && c.closed && c.at > own.at) return true;
  return false;
}

/** Whether the card of standing `foot` folds: words a newer write replaced, a newer card drawn below, and no Reply row of his open on it. Pure. */
export function cardFolds(foot: PartFoot | null | undefined, newer: boolean, replying: boolean): boolean {
  return !!foot && FOLDS[foot] && newer && !replying;
}

/**
 * What a card draws of the parts that ask him something. A folded card draws none of them: no state head
 * (its state word and dot), no Reply, no Acknowledge; its words only once he opens the row. The card reads
 * these, so no part that asks can show on a card that is not its thread's newest. Pure.
 */
export interface CardAsks { head: boolean; reply: boolean; ack: boolean; words: 'shown' | 'on-open' }
export function cardAsksOf(folded: boolean): CardAsks {
  return folded ? { head: false, reply: false, ack: false, words: 'on-open' } : { head: true, reply: true, ack: true, words: 'shown' };
}

/** The chat's drawn cards, by card (its thread and row): each card puts itself here and hears when another changes. */
export interface DrawnCards {
  set(key: string, card: DrawnCard | null): void;
  subscribe(fn: () => void): () => void;
  cards(): Iterable<DrawnCard>;
}

export function drawnCardsStore(): DrawnCards {
  const map = new Map<string, DrawnCard>();
  const fns = new Set<() => void>();
  return {
    set(key, card) {
      const was = map.get(key);
      if (card ? !!was && was.thread === card.thread && was.at === card.at && was.closed === card.closed : !was) return;
      if (card) map.set(key, card); else map.delete(key);
      for (const fn of [...fns]) fn();
    },
    subscribe(fn) { fns.add(fn); return () => { fns.delete(fn); }; },
    cards: () => map.values(),
  };
}

/** The chat history's drawn cards (SessionChatHistory); none: no card folds (a chat drawn elsewhere looks as before). */
export const DrawnCardsContext = createContext<DrawnCards | null>(null);

/**
 * Puts this card in the chat's drawn cards and says whether a newer card of its thread with its end line is
 * drawn below. Both run in layout effects, so a card that a newer one folds is folded before the browser
 * paints the commit that drew them (no frame of the whole card, no jump). `card` null: drawn nowhere (a
 * thread the chat cannot read here).
 */
export function useNewerCardDrawn(store: DrawnCards | null, key: string, card: DrawnCard | null): boolean {
  const thread = card?.thread;
  const at = card?.at ?? Number.NaN;
  const closed = !!card?.closed;
  const [newer, setNewer] = useState(() => (store && thread ? newerCardDrawn(store.cards(), { thread, at }) : false));
  useLayoutEffect(() => {
    if (!store || !thread) { setNewer(false); return undefined; }
    const check = () => setNewer(newerCardDrawn(store.cards(), { thread, at }));
    const off = store.subscribe(check);
    check();
    return off;
  }, [store, thread, at]);
  useLayoutEffect(() => {
    if (!store) return undefined;
    store.set(key, thread ? { thread, at, closed } : null);
    return undefined;
  }, [store, key, thread, at, closed]);
  useLayoutEffect(() => () => { store?.set(key, null); }, [store, key]);
  return newer;
}
