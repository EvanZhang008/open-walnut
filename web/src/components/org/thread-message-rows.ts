/**
 * One row per message of a thread card, the seed of stage 3 ("#n · who · state"; 2026-12-21, the user:
 * "find a generic way, not an infinite fix"): who wrote what a box says ('ai': words for him; 'him': only
 * his messages, an opener he wrote too), and what it asks ('decide': its choices; 'read': AI words he has
 * not acted on, its Acknowledge; null: nothing). A box says its state only by what it asks: the state word
 * is the card's head's. A box with nothing of its own (no words but the title or Description, none of
 * his, nothing handed on) is not drawn; the head's origin line says who opened it, the card's own
 * Acknowledge reads it. An answer he has not read is always drawn with its Acknowledge, whatever it
 * repeats. Every boxed card reads it (OrgThreads.tsx, PoppedThreadCard.tsx: the card's own Acknowledge
 * too, saysToHim); "Acknowledge n replies" counts what it leaves an `ack`. Guard: tests/web/card-message-rows.test.ts. Pure.
 */
import { bodyWithoutTitle } from './thread-tldr';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

/** What the card draws itself, which a row never says again. */
export interface CardWords { title: string | null | undefined; description?: string | null; ids?: (text: string) => string; hisOpener?: boolean }

export type RowWho = 'ai' | 'him';
export type RowAsks = 'decide' | 'read' | null;
export interface MessageRow { who: RowWho; asks: RowAsks; drawn: boolean }

type RowBox = Pick<CardBox, 'kind' | 'text' | 'ack' | 'live' | 'messages' | 'handedTo'>;

/** The words a row says of its own: none when they are only the card's title, its Description (both as drawn, ids out) or ids. */
export function ownWordsOf(text: string | null | undefined, card: CardWords): string {
  const drawn = card.ids ?? flat;
  const said = flat(drawn(bodyWithoutTitle(text ?? '', card.title)));
  return said && said !== flat(drawn(card.description ?? '')) ? said : '';
}

/** An answer he has not read whose words are only the title: drawn whole, title included, never an Acknowledge over nothing. */
export function keepsTitle(b: Pick<CardBox, 'kind' | 'text' | 'ack'>, title: string | null | undefined): boolean {
  return !!b.ack && b.kind !== 'opener' && !!b.text?.trim() && !bodyWithoutTitle(b.text, title).trim();
}

/** One box as a row of the card. */
export function messageRowOf(b: RowBox, card: CardWords): MessageRow {
  if (b.kind === 'decision') return { who: 'ai', asks: 'decide', drawn: true };
  // An answer he has not read is never hidden, whatever it repeats (review r2, M1): only an opener adds nothing,
  // and a key over no words at all is none.
  const unread = !!b.ack && b.kind !== 'opener' && !!b.text?.trim();
  const words = !!b.live || unread || !!ownWordsOf(b.text, card);
  // His: an opener he wrote, or his messages with no words for him under them.
  const his = (b.kind === 'opener' && !!card.hisOpener) || (!words && b.messages.length > 0);
  return { who: his ? 'him' : 'ai', asks: !his && words && b.ack ? 'read' : null, drawn: words || b.messages.length > 0 || !!b.handedTo?.length };
}

/** Some row of the card is the AI's (drawn or said by the head): the card's own Acknowledge has words to read. */
export function saysToHim(boxes: Pick<CardBoxes, 'decision' | 'open' | 'earlier'>, card: CardWords): boolean {
  return [boxes.decision, ...boxes.open, ...boxes.earlier].some((b) => !!b && messageRowOf(b, card).who === 'ai');
}

/** The card's boxes as its rows draw them: a row not drawn is gone, a row that asks no read has no Acknowledge. */
export function messageRowsOf<B extends CardBoxes>(boxes: B, card: CardWords): B {
  let changed = false;
  const rows = (xs: B['open']): B['open'] => xs.flatMap((b) => {
    const r = messageRowOf(b, card);
    if (!r.drawn) { changed = true; return []; }
    if (b.ack && r.asks !== 'read') { changed = true; return [{ ...b, ack: null }]; }
    return [b];
  });
  const open = rows(boxes.open);
  const earlier = rows(boxes.earlier);
  return changed ? { ...boxes, open, earlier } : boxes;
}
