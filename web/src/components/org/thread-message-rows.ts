/**
 * One row per message of a thread card, the seed of stage 3 ("#n · who · state"; 2026-12-21: one rule
 * for every card instead of case-by-case fixes): who wrote what a box says ('ai': words for him; 'him': only
 * his messages, an opener he wrote too), and what it asks ('decide': its choices; 'read': AI words he has
 * not acted on, its Acknowledge; null: nothing). Its status word is conversation-status.ts boxStatusOf's.
 * A box with nothing of its own (no words but the title, or a first post that is the Description; none of his, nothing handed on)
 * is not drawn; the head's origin line says who opened it, the card's own Acknowledge reads it. An
 * answer he has not read is always drawn with its Acknowledge, whatever it repeats. Every boxed card
 * reads it (OrgThreads.tsx, PoppedThreadCard.tsx: the card's own Acknowledge too, saysToHim);
 * "Acknowledge n replies" counts what it leaves an `ack`. Guard: tests/web/card-message-rows.test.ts. Pure.
 */
import { bodyWithoutTitle } from './thread-tldr';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

/** What the card draws itself, which a row never says again. */
export interface CardWords { title: string | null | undefined; description?: string | null; ids?: (text: string) => string; hisOpener?: boolean }

export type RowWho = 'ai' | 'him';
export type RowAsks = 'decide' | 'read' | null;
export interface MessageRow { who: RowWho; asks: RowAsks; drawn: boolean }

type RowBox = Pick<CardBox, 'kind' | 'text' | 'ack' | 'live' | 'messages' | 'handedTo'>;

/** The words a row says of its own: none when they are only the card's title or ids. */
export const ownWordsOf = (text: string | null | undefined, card: CardWords): string =>
  flat((card.ids ?? flat)(bodyWithoutTitle(text ?? '', card.title)));

/** Words he has not read that are only the title (an answer, or a first post that kept its row: messageRowsOf): drawn whole, title included, never an Acknowledge over nothing. */
export function keepsTitle(b: Pick<CardBox, 'kind' | 'text' | 'ack'>, title: string | null | undefined): boolean {
  return !!b.ack && !!b.text?.trim() && !bodyWithoutTitle(b.text, title).trim();
}

/** One box as a row of the card. */
export function messageRowOf(b: RowBox, card: CardWords): MessageRow {
  if (b.kind === 'decision') return { who: 'ai', asks: 'decide', drawn: true };
  // An answer he has not read is never hidden, whatever it repeats (review r2, M1): only an opener adds nothing,
  // and a key over no words at all is none.
  const unread = !!b.ack && b.kind !== 'opener' && !!b.text?.trim();
  // The write that opens a thread stores its description as its first post too: one text in two fields, drawn once.
  const stored = b.kind === 'opener' && !!card.description && b.text?.trim() === card.description.trim();
  const words = !!b.live || unread || (!stored && !!ownWordsOf(b.text, card));
  // His: an opener he wrote, or his messages with no words for him under them.
  const his = (b.kind === 'opener' && !!card.hisOpener) || (!words && b.messages.length > 0);
  return { who: his ? 'him' : 'ai', asks: !his && words && b.ack ? 'read' : null, drawn: words || b.messages.length > 0 || !!b.handedTo?.length };
}

/** Some row of the card is the AI's (drawn or said by the head): the card's own Acknowledge has words to read. */
export function saysToHim(boxes: Pick<CardBoxes, 'decision' | 'open' | 'earlier'>, card: CardWords): boolean {
  return [boxes.decision, ...boxes.open, ...boxes.earlier].some((b) => !!b && messageRowOf(b, card).who === 'ai');
}

/**
 * The card's boxes as its rows draw them: a row not drawn is gone, a row that asks no read has no Acknowledge.
 *
 * Never over words he has not read that nothing else on the card reads (the class "the count holds a
 * card no key can clear": the sweep counts every unread word of the core's one rule, thread-sweep.ts).
 * An unread row of the AI's that says only the title or the Description has no row of its own only
 * while the card's own Acknowledge reads it (`cardKey`: the card draws one, and no other row keeps a
 * key, so it is drawn: cardAckKept). Anywhere else it keeps its row and its key: beside another unread
 * row (one "Acknowledge n replies" then reads both), and on a card with no Acknowledge of its own
 * (still at work, or waiting). Guard: tests/web/thread-sweep-ack-guard.test.ts walks the rows.
 */
export function messageRowsOf<B extends CardBoxes>(boxes: B, card: CardWords, cardKey = false): B {
  const asksRead = (b: B['open'][number]): boolean => !!b.ack && messageRowOf(b, card).asks === 'read';
  const cardReads = cardKey && !boxes.decision?.ack && !boxes.open.some(asksRead);
  let changed = false;
  const rows = (xs: B['open']): B['open'] => xs.flatMap((b) => {
    const r = messageRowOf(b, card);
    // The AI's words he has not read, with nothing else to read them: its row and its key stay.
    if (b.ack && r.who === 'ai' && r.asks !== 'read' && !!b.text?.trim() && !cardReads) return [b];
    if (!r.drawn) { changed = true; return []; }
    if (b.ack && r.asks !== 'read') { changed = true; return [{ ...b, ack: null }]; }
    return [b];
  });
  const open = rows(boxes.open);
  const earlier = rows(boxes.earlier);
  return changed ? { ...boxes, open, earlier } : boxes;
}
