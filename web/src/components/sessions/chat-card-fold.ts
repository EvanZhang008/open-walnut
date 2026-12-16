/**
 * In one chat, one thread shows ONE live card: the newest drawn. Every older card of the same thread folds
 * to one row once that newer card is drawn below it (experiment threads_chat_cards; chat-thread-card.tsx).
 * 2026-12-14/15, the user, paraphrased: why is the same card there twice. A session wrote one decision's
 * summary twice (in two turns, or again in the same turn after a Stop hook refused its first reply); the
 * chat drew a whole card at each, both headed "Needs you", both with Reply and Acknowledge, and he answered
 * on the older one. The owner's decision (the approved design: a correction folds under Earlier): such a
 * card draws as ONE compact grey row, the light row's look (chat-thread-card-light.tsx): the thread's
 * title, "Updated" and the "Latest reply" link to the newest card. No state head, no Reply, no
 * Acknowledge. A click on the row opens its old words below it, read only and greyed; a second click
 * closes them. Only the newest card of a thread in the chat asks him anything: a decision is asked once.
 *
 * Folding goes by place, never by the card's standing: a card folds whatever made it (a hook-refused
 * reply and its rewrite, two replies, a write a newer one replaced, a light row). 2026-12-16: QA found two
 * white cards of one decision with an Acknowledge each, both still holding the open box (standing `ack`),
 * which a fold by standing (replaced, updated only) left whole.
 *
 * What the folded cards asked moves to the live card (liveStandingOf, foldedAcksOf): the live card that
 * found no box of its own takes the box of an older card with the very same words (a reply written again:
 * the store filed it once, at the first row's time, so the rewrite's row reads it as filed before it), and
 * its Acknowledge reads the open boxes of the cards folded under it too, so nothing he could acknowledge
 * goes out of his reach.
 *
 * "A newer card drawn below" is read from the cards the chat draws (DrawnCards, one store per chat history),
 * never from the rows that wrote the thread (cardTimesOf counts a turn that wrote it with no card), and
 * counts only once that card has its own end line: while it still streams, the older card keeps its whole
 * look, so it changes once, never back and forth. A card whose Reply row is open never folds: his words
 * typed there would leave with the row.
 */
import { createContext, useLayoutEffect, useState } from 'react';
import type { PartStanding } from './chat-thread-card-model';

/** A box's Acknowledge: what it reads (the box's ack id and the time of the words he saw). */
export interface AckRef { id: string; at: string }

/**
 * A card the chat draws: the thread it is of now (followed through a merge), its row's time (ms; a row
 * still streaming is the chat's newest), whether its end line came, its words as drawn, and its own
 * standing on the thread (partStandingOf, before any take-over; null: none yet).
 */
export interface DrawnCard { thread: string; at: number; closed: boolean; words?: string; standing?: PartStanding | null }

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

/** The finished cards of `own.thread` drawn above `own` (earlier rows), oldest first: the ones folded under it. Pure. */
export function olderCardsOf(cards: Iterable<DrawnCard>, own: { thread: string; at: number }): DrawnCard[] {
  if (Number.isNaN(own.at)) return [];
  const out: DrawnCard[] = [];
  for (const c of cards) if (c.thread === own.thread && c.closed && Number.isFinite(c.at) && c.at < own.at) out.push(c);
  return out.sort((x, y) => x.at - y.at);
}

/** Whether a card folds: a newer card of its thread is drawn below, and no Reply row of his is open on it. Its standing does not matter. Pure. */
export function cardFolds(newer: boolean, replying: boolean): boolean {
  return newer && !replying;
}

const flat = (text: string | undefined) => (text ?? '').replace(/\s+/gu, ' ').trim();

/**
 * The live card's standing: its own while it found a box of the thread (`answer`); else, when an older
 * card of the thread drawn above holds the very same words and found one, that card's (the same reply
 * written again: a Stop hook refused the first and the session wrote it once more; the store filed the
 * answer once, at the first row's time). Words that differ never take another card's box: an Acknowledge
 * reads only the words this card draws or a card folded under it drew. Pure.
 */
export function liveStandingOf(own: PartStanding | null, words: string, older: readonly DrawnCard[]): PartStanding | null {
  if (!own?.foot || own.answer) return own;
  const said = flat(words);
  if (!said) return own;
  for (let i = older.length - 1; i >= 0; i--) {
    const c = older[i]!;
    if (c.standing?.answer && c.standing.foot && flat(c.words) === said) return c.standing;
  }
  return own;
}

/** The open boxes the cards folded under the live card asked him to acknowledge, besides its own (`own`), once each, oldest first. Pure. */
export function foldedAcksOf(own: AckRef | null, older: readonly DrawnCard[]): AckRef[] {
  const out: AckRef[] = [];
  const ids = new Set(own ? [own.id] : []);
  for (const c of older) {
    const a = c.standing?.foot === 'ack' ? c.standing.answer?.ack : null;
    if (a && !ids.has(a.id)) { ids.add(a.id); out.push(a); }
  }
  return out;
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

/** One string for what a drawn card says to the others: equal strings, nothing to tell. */
function sigOf(c: DrawnCard): string {
  const s = c.standing;
  const a = s?.answer;
  return [c.thread, c.at, c.closed, flat(c.words), s?.foot ?? '', s?.how ?? '', s?.filedAt ?? '', a?.box ?? '', a?.ackId ?? '', a?.ack?.id ?? '', a?.ack?.at ?? ''].join('\n');
}

/** The chat's drawn cards, by card (its thread and row): each card puts itself here and hears when another changes. */
export interface DrawnCards {
  set(key: string, card: DrawnCard | null): void;
  subscribe(fn: () => void): () => void;
  cards(): Iterable<DrawnCard>;
}

export function drawnCardsStore(): DrawnCards {
  const map = new Map<string, { card: DrawnCard; sig: string }>();
  const fns = new Set<() => void>();
  return {
    set(key, card) {
      const was = map.get(key);
      const sig = card ? sigOf(card) : '';
      if (card ? was?.sig === sig : !was) return;
      if (card) map.set(key, { card, sig }); else map.delete(key);
      for (const fn of [...fns]) fn();
    },
    subscribe(fn) { fns.add(fn); return () => { fns.delete(fn); }; },
    cards: () => [...map.values()].map((x) => x.card),
  };
}

/** The chat history's drawn cards (SessionChatHistory); none: no card folds (a chat drawn elsewhere looks as before). */
export const DrawnCardsContext = createContext<DrawnCards | null>(null);

/** What a card hears of its thread's other cards in the chat: a newer one is drawn below (it folds), and the older ones above (folded under it). */
export interface ThreadCardsDrawn { newer: boolean; older: readonly DrawnCard[] }
const NONE: ThreadCardsDrawn = { newer: false, older: [] };

function drawnOf(store: DrawnCards, own: { thread: string; at: number }): ThreadCardsDrawn {
  const cards = [...store.cards()];
  const newer = newerCardDrawn(cards, own);
  // A folded card takes nothing over, so it reads no older cards.
  return { newer, older: newer ? [] : olderCardsOf(cards, own) };
}

const sameDrawn = (a: ThreadCardsDrawn, b: ThreadCardsDrawn): boolean =>
  a.newer === b.newer && a.older.length === b.older.length && a.older.every((c, i) => sigOf(c) === sigOf(b.older[i]!));

/**
 * Puts this card in the chat's drawn cards and says what it hears of its thread's other cards there. Both
 * run in layout effects, so a card that a newer one folds is folded before the browser paints the commit
 * that drew them (no frame of the whole card, no jump). `card` null: drawn nowhere (a thread the chat
 * cannot read here).
 */
export function useThreadCardsDrawn(store: DrawnCards | null, key: string, card: DrawnCard | null): ThreadCardsDrawn {
  const thread = card?.thread;
  const at = card?.at ?? Number.NaN;
  const closed = !!card?.closed;
  const [heard, setHeard] = useState<ThreadCardsDrawn>(() => (store && thread ? drawnOf(store, { thread, at }) : NONE));
  useLayoutEffect(() => {
    if (!store || !thread) { setHeard(NONE); return undefined; }
    const check = () => setHeard((was) => { const next = drawnOf(store, { thread, at }); return sameDrawn(was, next) ? was : next; });
    const off = store.subscribe(check);
    check();
    return off;
  }, [store, thread, at]);
  const words = card?.words;
  const standing = card?.standing;
  useLayoutEffect(() => {
    if (!store) return undefined;
    store.set(key, thread ? { thread, at, closed, words, standing } : null);
    return undefined;
  }, [store, key, thread, at, closed, words, standing]);
  useLayoutEffect(() => () => { store?.set(key, null); }, [store, key]);
  return heard;
}

/** Whether a newer card of the thread with its end line is drawn below (useThreadCardsDrawn's `newer`). */
export function useNewerCardDrawn(store: DrawnCards | null, key: string, card: DrawnCard | null): boolean {
  return useThreadCardsDrawn(store, key, card).newer;
}
