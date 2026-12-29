/**
 * In one chat, an older card of a thread folds under a newer card of the same thread drawn below it when
 * the newer one says the same again (experiment threads_chat_cards;
 * chat-thread-card.tsx). 2026-12-14/15, the user, paraphrased: why is the same card there twice. A session
 * wrote one decision's summary twice (in two turns, or again in the same turn after a Stop hook refused its
 * first reply); the chat drew a whole card at each, both headed "Needs you", both with Reply and
 * Acknowledge, and he answered on the older one. The approved design (a correction folds under Earlier):
 * such a card draws as ONE compact grey row, the light row's look (chat-thread-card-light.tsx): the
 * thread's title, "Updated" and the "Latest reply" link to the newest card. No state head, no Reply, no
 * Acknowledge. A click on the row opens its old words below it, read only and greyed; a second click
 * closes them.
 *
 * The user's rule (2026-12-23): only his Acknowledge on a card may fold it, and then only as a duplicate, a card
 * whose very words a newer card shows. A new reply on the same thread never folds the one before it, read or
 * not (he looked back at what he had asked, and the answer under it was one grey row), and what he has not
 * acknowledged never folds, the same words again too. The newer of two with the same words takes the open
 * box over (liveStandingOf; the store filed the reply once, at the first row's time, so the rewrite's row
 * reads it as filed before it), so his Acknowledge on either greys both. Every other older card stays where
 * it is with its own words and keys, grey once he read it. A card's Acknowledge reads only what that card
 * shows (its own box, or the identical one it took over), never a folded card's box.
 *
 * "A newer card drawn below" is read from the cards the chat draws (DrawnCards, one store per chat history),
 * never from the rows that wrote the thread (cardTimesOf counts a turn that wrote it with no card), and
 * counts only once that card has its own end line: while it still streams, the older card keeps its whole
 * look, so it changes once, never back and forth. A card whose Reply row is open never folds: his words
 * typed there would leave with the row. Nor does a card while his Acknowledge on it can still be undone
 * (pressHolds): the press greys it in place, with its Undo, through a reload too. Nor while his Reply's stay
 * on it runs (useReplyStay: from his Enter there to his next press outside it). A newer card that leaves the chat (its row windowed out) gives the
 * older card its whole look back, white if it is unseen: kept so on purpose (review r1 item 7), the chat
 * then draws no newer card of the thread for it to fold under.
 */
import { SEEN_UNDO_MS } from '../../../../src/core/org/card-seen';
import { createContext, useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import type { PartStanding } from './chat-thread-card-model';

/**
 * A card the chat draws: the thread it is of now (followed through a merge), its row's time (ms; a row
 * still streaming is the chat's newest), when that row began (`since`: a streaming one's too), whether its end line came, its words as drawn, and its standing
 * on the thread as it draws it (after any take-over, liveStandingOf; null: none yet).
 */
export interface DrawnCard { thread: string; at: number; since?: number; closed: boolean; words?: string; standing?: PartStanding | null; /** One quiet row that asks nothing (lightPartOf). */ light?: boolean; /** The question its own end line asks. */ ask?: string }

/** The time a card's row stands at among the chat's cards: a row still streaming is below every saved one. Pure. */
export function drawnAtOf(rowAt: string, streaming: boolean): number {
  return streaming ? Number.POSITIVE_INFINITY : Date.parse(rowAt);
}

/** The finished cards of `own.thread` drawn below `own` (later rows), oldest first. Pure. */
export function newerCardsOf(cards: Iterable<DrawnCard>, own: { thread: string; at: number }): DrawnCard[] {
  if (Number.isNaN(own.at)) return [];
  const out: DrawnCard[] = [];
  for (const c of cards) if (c.thread === own.thread && c.closed && c.at > own.at) out.push(c);
  return out.sort((x, y) => x.at - y.at);
}

/**
 * Whether a newer card of its thread (`newer`) says the thread's state from here on, and this one only what it said then. One still
 * being written that asks nothing does not, on a card that put its question to him here (`asksHim`): what he answered is on the thread
 * once that reply is filed, so the choices left the card he read and what he chose came a moment later (2026-12-29: 233 px down, 223 back). Pure.
 */
export const newerSpeaks = (newer: readonly DrawnCard[], asksHim: boolean): boolean =>
  newer.some((c) => !c.light && !(asksHim && c.at === Number.POSITIVE_INFINITY && !c.ask));

/** Whether a card of `own.thread` with its end line is drawn below `own` (a later row). Pure. */
export function newerCardDrawn(cards: Iterable<DrawnCard>, own: { thread: string; at: number }): boolean {
  return newerCardsOf(cards, own).length > 0;
}

/** The finished cards of `own.thread` drawn above `own` (earlier rows), oldest first. Pure. */
export function olderCardsOf(cards: Iterable<DrawnCard>, own: { thread: string; at: number }): DrawnCard[] {
  if (Number.isNaN(own.at)) return [];
  const out: DrawnCard[] = [];
  for (const c of cards) if (c.thread === own.thread && c.closed && Number.isFinite(c.at) && c.at < own.at) out.push(c);
  return out.sort((x, y) => x.at - y.at);
}

const flat = (text: string | undefined) => (text ?? '').replace(/\s+/gu, ' ').trim();
/** Two cards show the very same words. Pure. */
export const sameWords = (a: string | undefined, b: string | undefined): boolean => !!flat(a) && flat(a) === flat(b);

/** When this page opened (epoch ms): what folds is decided by what stood then, so nothing folds under his eyes. */
export const PAGE_AT = typeof performance === 'undefined' ? 0 : performance.timeOrigin;

/**
 * Whether a card folds under a newer card of its thread drawn below (`newer`): only once he pressed Acknowledge on
 * it (`ackedAt`: his mark on this very card), and only as a duplicate, where one of them shows its very words.
 * Both stood when the page opened, his Undo over by then: a press greys the card in place, and the page never
 * moves by itself after it (2026-12-23, the user, paraphrased: a press is a press, greyed, the page stays
 * static, or he cannot find where he was). What he has not acknowledged
 * stays whole, a duplicate too, and a card never folds for being older (2026-12-23, the user, paraphrased:
 * why does a card I have not read fold; only my Acknowledge may fold one). Pure.
 */
export function foldsUnder(own: { ackedAt: string | null; words: string }, newer: readonly DrawnCard[], pageAt = PAGE_AT): boolean {
  return !!own.ackedAt && Date.parse(own.ackedAt) + SEEN_UNDO_MS < pageAt && newer.some((n) => n.at < pageAt && sameWords(n.words, own.words));
}

/**
 * Whether his Acknowledge on this card holds its whole look: the press still on its way to the server, or its
 * Undo in reach (`undo`: pressUndoOf, after a reload too). His press greys the card in place and offers its
 * Undo; a fold would take both away the moment the press read its box (it then holds nothing open). So a card
 * he pressed folds only once that Undo is out of reach, on a reload or not, and never back. 2026-12-17: an
 * older card he pressed, with a card of a thread merged into its own below, folded on the reload and lost its
 * Undo and its "Acknowledged" (chat-thread-card-foot.spec.ts). Pure.
 */
export function pressHolds(press: { undoAt?: string } | undefined, undo: object | null | undefined): boolean {
  return !!undo || (!!press && !press.undoAt);
}

/**
 * His Reply's stay on a card: the send it began at (his Enter there on this page: PendingReply.at) and
 * whether his next press outside the card ended it. The owner's rule (2026-12-18): a press never moves
 * anything, so a card he replied on keeps its place and its whole greyed look, "Replied" showing, while
 * the answer's card of its thread lands below; only his next press or key outside the card ends the stay,
 * as in the Threads list, and then it folds if the answer's card says the same again (foldsUnder). Nothing of it is stored: a reload
 * draws the card as any older card (chat-thread-card-grey-now.spec.ts; chat-thread-card-reply.spec.ts).
 */
export interface ReplyStay { from: string | null; over: boolean }
export const NO_REPLY_STAY: ReplyStay = { from: null, over: false };

/** The stay after this render: a send from the card other than the one it holds (`goingAt`, his Enter) begins a new one; else as it was. Pure. */
export function replyStayOf(was: ReplyStay, goingAt: string | null | undefined): ReplyStay {
  return goingAt && goingAt !== was.from ? { from: goingAt, over: false } : was;
}

/** Whether his Reply's stay holds the card whole: begun on this page and not ended. Pure. */
export const replyHolds = (s: ReplyStay): boolean => s.from !== null && !s.over;

/** Whether an input on `target` ends the stay of `card`: it landed outside the card. Pure. */
export function endsStay(card: { contains(n: Node | null): boolean } | null, target: EventTarget | null): boolean {
  return !!card && !card.contains(target as Node | null);
}

/** His Reply's stay on the card `card` (replyStayOf), ended by his next pointer press or key outside it: whether it holds the card whole. */
export function useReplyStay(goingAt: string | null | undefined, card: RefObject<HTMLElement | null>): boolean {
  const [stay, setStay] = useState<ReplyStay>(NO_REPLY_STAY);
  const now = replyStayOf(stay, goingAt);
  // Derived from the last render (React's "information from previous renders").
  if (now !== stay) setStay(now);
  const live = replyHolds(now);
  const from = now.from;
  useEffect(() => {
    const doc = live ? card.current?.ownerDocument : null;
    if (!doc) return undefined;
    const end = (e: Event) => { if (endsStay(card.current, e.target)) setStay((s) => (s.from === from ? { from, over: true } : s)); };
    doc.addEventListener('pointerdown', end, true);
    doc.addEventListener('keydown', end, true);
    return () => { doc.removeEventListener('pointerdown', end, true); doc.removeEventListener('keydown', end, true); };
  }, [live, from, card]);
  return live;
}

/** Whether a card folds: it folds under a newer card (foldsUnder), and nothing of his holds it whole or did on this page (its Reply row open, pressHolds, useReplyStay). Pure. */
export function cardFolds(under: boolean, held: boolean): boolean {
  return under && !held;
}

/**
 * A card's standing as it draws it: its own while it found a box of the thread (`answer`); else, when an
 * older card of the thread drawn above holds the very same words and found one, that card's (the same
 * reply written again: a Stop hook refused the first and the session wrote it once more; the store filed
 * the answer once, at the first row's time). Words that differ never take another card's box: an
 * Acknowledge reads only the words this card draws. Pure.
 */
export function liveStandingOf(own: PartStanding | null, words: string, older: readonly DrawnCard[]): PartStanding | null {
  if (!own?.foot || own.answer) return own;
  for (let i = older.length - 1; i >= 0; i--) {
    const c = older[i]!;
    if (c.standing?.answer && c.standing.foot && sameWords(c.words, words)) return c.standing;
  }
  return own;
}

/**
 * What a card draws of the parts that ask him something. A folded card draws none of them: no state head
 * (its state word and dot), no Reply, no Acknowledge; its words only once he opens the row. The card reads
 * these, so no part that asks can show on a folded card. `decides`: it asks him the thread's decision, and
 * that alone, with the decision's own field (chat-thread-card.tsx). Pure.
 */
export interface CardAsks { head: boolean; reply: boolean; ack: boolean; words: 'shown' | 'on-open' }
export function cardAsksOf(folded: boolean, decides = false): CardAsks {
  return folded ? { head: false, reply: false, ack: false, words: 'on-open' } : { head: true, reply: !decides, ack: !decides, words: 'shown' };
}

/** One string for what a drawn card says to the others: equal strings, nothing to tell. */
function sigOf(c: DrawnCard): string {
  const s = c.standing;
  const a = s?.answer;
  return [c.thread, c.at, c.since ?? '', c.closed, !!c.light, c.ask ?? '', flat(c.words), s?.foot ?? '', s?.how ?? '', s?.filedAt ?? '', a?.box ?? '', a?.ackId ?? '', a?.ack?.id ?? '', a?.ack?.at ?? ''].join('\n');
}

/**
 * The chat's drawn cards, by card (its thread and row), kept per thread: a card hears only of its own
 * thread's cards (review r1 item 6: a streaming card's words wake no card of another thread).
 */
export interface DrawnCards {
  set(key: string, card: DrawnCard | null): void;
  subscribe(thread: string, fn: () => void): () => void;
  cards(thread: string): DrawnCard[];
}

export function drawnCardsStore(): DrawnCards {
  const byThread = new Map<string, Map<string, { card: DrawnCard; sig: string }>>();
  const threadOf = new Map<string, string>();
  const fns = new Map<string, Set<() => void>>();
  const tell = (thread: string) => { for (const fn of [...(fns.get(thread) ?? [])]) fn(); };
  return {
    set(key, card) {
      const was = threadOf.get(key);
      const sig = card ? sigOf(card) : '';
      if (card && was === card.thread && byThread.get(was)?.get(key)?.sig === sig) return;
      if (!card && was === undefined) return;
      if (was !== undefined) {
        const m = byThread.get(was)!;
        m.delete(key);
        if (!m.size) byThread.delete(was);
        threadOf.delete(key);
      }
      if (card) {
        const m = byThread.get(card.thread) ?? new Map<string, { card: DrawnCard; sig: string }>();
        m.set(key, { card, sig });
        byThread.set(card.thread, m);
        threadOf.set(key, card.thread);
      }
      if (was !== undefined && was !== card?.thread) tell(was);
      if (card) tell(card.thread);
    },
    subscribe(thread, fn) {
      const set = fns.get(thread) ?? new Set<() => void>();
      set.add(fn);
      fns.set(thread, set);
      return () => { set.delete(fn); if (!set.size) fns.delete(thread); };
    },
    cards: (thread) => [...(byThread.get(thread)?.values() ?? [])].map((x) => x.card),
  };
}

/** The chat history's drawn cards (SessionChatHistory); none: no card folds (a chat drawn elsewhere looks as before). */
export const DrawnCardsContext = createContext<DrawnCards | null>(null);

/** While a turn runs, the saved rows of the newest turn, by message id (SessionChatHistory); null: no turn runs. */
export const TurnRunningContext = createContext<ReadonlySet<string> | null>(null);

/** What a card hears of its thread's other finished cards in the chat: the newer ones below, and the older ones above. */
export interface ThreadCardsDrawn { newer: readonly DrawnCard[]; older: readonly DrawnCard[] }
const NONE: ThreadCardsDrawn = { newer: [], older: [] };

const drawnOf = (store: DrawnCards, own: { thread: string; at: number }): ThreadCardsDrawn => {
  const cards = store.cards(own.thread);
  return { newer: newerCardsOf(cards, own), older: olderCardsOf(cards, own) };
};

const sameList = (a: readonly DrawnCard[], b: readonly DrawnCard[]) => a.length === b.length && a.every((c, i) => sigOf(c) === sigOf(b[i]!));
const sameDrawn = (a: ThreadCardsDrawn, b: ThreadCardsDrawn): boolean => sameList(a.newer, b.newer) && sameList(a.older, b.older);

/**
 * What a card at `at` of `thread` hears of its thread's other finished cards in the chat, read again when
 * one of them changes. A layout effect, so a card that a newer one folds is folded before the browser
 * paints the commit that drew them (no frame of the whole card, no jump). `thread` undefined: none.
 */
export function useThreadCardsHeard(store: DrawnCards | null, thread: string | undefined, at: number): ThreadCardsDrawn {
  const [heard, setHeard] = useState<ThreadCardsDrawn>(() => (store && thread ? drawnOf(store, { thread, at }) : NONE));
  useLayoutEffect(() => {
    if (!store || !thread) { setHeard(NONE); return undefined; }
    const check = () => setHeard((was) => { const next = drawnOf(store, { thread, at }); return sameDrawn(was, next) ? was : next; });
    const off = store.subscribe(thread, check);
    check();
    return off;
  }, [store, thread, at]);
  return heard;
}

/**
 * Puts this card in the chat's drawn cards (a layout effect, as useThreadCardsHeard) and takes it out when
 * it leaves. `card` null: drawn nowhere (a thread the chat cannot read here). A card's standing depends
 * only on the cards above it, so what it puts here never comes back to change it.
 */
export function usePutDrawnCard(store: DrawnCards | null, key: string, card: DrawnCard | null): void {
  const thread = card?.thread;
  const at = card?.at ?? Number.NaN;
  const since = card?.since;
  const closed = !!card?.closed;
  const words = card?.words;
  const standing = card?.standing;
  const light = !!card?.light;
  const ask = card?.ask;
  useLayoutEffect(() => {
    if (!store) return undefined;
    store.set(key, thread ? { thread, at, ...(since === undefined ? {} : { since }), closed, words, standing, light, ...(ask ? { ask } : {}) } : null);
    return undefined;
  }, [store, key, thread, at, since, closed, words, standing, light, ask]);
  useLayoutEffect(() => () => { store?.set(key, null); }, [store, key]);
}

/** Both at once, the card put as given: what a card hears of its thread's others, and itself put among them. */
export function useThreadCardsDrawn(store: DrawnCards | null, key: string, card: DrawnCard | null): ThreadCardsDrawn {
  const heard = useThreadCardsHeard(store, card?.thread, card?.at ?? Number.NaN);
  usePutDrawnCard(store, key, card);
  return heard;
}

/** Whether a newer card of the thread with its end line is drawn below (useThreadCardsDrawn's `newer`, any). */
export function useNewerCardDrawn(store: DrawnCards | null, key: string, card: DrawnCard | null): boolean {
  return useThreadCardsDrawn(store, key, card).newer.length > 0;
}
