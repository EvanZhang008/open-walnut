/**
 * The chat's cards while a reply's end line still streams in (chat-cards.tsx draws them): the model half of the one
 * place the web client cuts a reply for its cards (tests/web/chat-cards-reader-guard.test.ts). Pure.
 */
import { chatCardPieces, chatCards, foldCardPieces, replyMerges, type ChatCards, type ChatPiece } from '../../../../src/lib/card-chat-pieces';
import { heldEndLine } from '../../../../src/lib/card-held-line';

/**
 * The reply's pieces as the chat draws them (chatCards), the part of an end line still written already its card once
 * the line written so far reads as a card line of its thread (src/lib/card-held-line.ts), not closed yet, so a line
 * that closes as it read changes nothing above the words. A part the held line makes no card of is drawn as
 * chatCards draws it: a line that cannot read so far keeps its words plain. Pure.
 */
export function chatCardsWhileWritten(raw: string, streaming: boolean, listHidden = false): ChatCards | null {
  const held = streaming ? heldEndLine(raw) : null;
  if (!held) return chatCards(raw, streaming, listHidden);
  const pieces = chatCardPieces(held.text, true, listHidden);
  const last = pieces?.[pieces.length - 1];
  // The line read in its place is the reply's last: its part, when it makes a card, is the last piece.
  if (!pieces || last?.kind !== 'card' || last.thread !== held.thread) return chatCards(raw, streaming, listHidden);
  const writing: ChatPiece = { kind: 'card', thread: last.thread, text: last.text, closed: false };
  return foldCardPieces([...pieces.slice(0, -1), writing], replyMerges(raw, true));
}
