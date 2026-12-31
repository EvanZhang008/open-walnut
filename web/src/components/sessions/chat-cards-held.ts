/**
 * The chat's cards while a reply's end line still streams in (chat-cards.tsx draws them): the model half of the one
 * place the web client cuts a reply for its cards (tests/web/chat-cards-reader-guard.test.ts). Pure.
 */
import { chatCardPieces, chatCards, foldCardPieces, replyMerges, type ChatPiece } from '../../../../src/lib/card-chat-pieces';
import { heldEndLine } from '../../../../src/lib/card-held-line';
import { BoundedCache } from '../../../../src/lib/bounded-cache';
import { CARD_FILED_READ } from '../../../../src/lib/card-stream';

/**
 * A reply's pieces as every caller gets them: to be read, not changed. One object serves each row with that text and
 * the scan of which rows hold a card, so a write by one of them would show in all.
 */
export interface SharedChatCards { readonly pieces: readonly Readonly<ChatPiece>[]; readonly tail: number }

/**
 * A whole reply's pieces, kept by its text: the row that draws them and the scan of which rows hold a card
 * (kept-cards.ts) ask for the same reply in one draw, and reading it is most of what either does. The bound
 * suits the rows a few open chats draw; its characters are those of the replies as written, the keys: the pieces kept
 * with them are not counted.
 */
const wholeReplies = new BoundedCache<SharedChatCards | null>(1_000, 1_000_000);

/**
 * The reply's pieces as the chat draws them (chatCards), the part of an end line still written already its card once
 * the line written so far reads as a card line of its thread (src/lib/card-held-line.ts), not closed yet, so a line
 * that closes as it read changes nothing above the words. A part the held line makes no card of is drawn as
 * chatCards draws it: a line that cannot read so far keeps its words plain. Pure.
 */
export function chatCardsWhileWritten(raw: string, streaming: boolean): SharedChatCards | null {
  if (!streaming) {
    const known = wholeReplies.get(raw);
    if (known !== undefined) return known;
    const cards = chatCards(raw, false);
    wholeReplies.set(raw, cards);
    return cards;
  }
  const held = heldEndLine(raw);
  if (!held) return chatCards(raw, streaming);
  const pieces = chatCardPieces(held.text, true);
  const last = pieces?.[pieces.length - 1];
  // The line read in its place is the reply's last: its part, when it makes a card, is the last piece.
  if (!pieces || last?.kind !== 'card' || last.thread !== held.thread) return chatCards(raw, streaming);
  const writing: ChatPiece = { kind: 'card', thread: last.thread, text: last.text, closed: false };
  return foldCardPieces([...pieces.slice(0, -1), writing], replyMerges(raw, true));
}

/** The server's cut of a whole reply (CARD_FILED_READ: a line with a wrong part read without it), kept by its text as wholeReplies is. */
const filedReplies = new BoundedCache<SharedChatCards | null>(500, 500_000);

/** A settled reply cut as the server cut it, for the rows whose record says it filed them so (chat-cards-recorded.ts). Pure. */
export function chatCardsFiled(raw: string): SharedChatCards | null {
  const known = filedReplies.get(raw);
  if (known !== undefined) return known;
  const cards = chatCards(raw, false, CARD_FILED_READ);
  filedReplies.set(raw, cards);
  return cards;
}
