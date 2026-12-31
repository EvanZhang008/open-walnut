/**
 * A settled reply drawn as the server filed it. Where the server reads a card line with a wrong part without that part and files
 * the words above it on the thread's card, while the chat reads the line as the live card and the phone do (refused whole), those
 * words would stand twice, plain in the chat and on the card. The record decides, never the page: only where the row's own record
 * of what its turn wrote (its `thread` and `wrote` entries, src/core/org/turn-wrote.ts) names a thread the chat drew no card of is
 * the reply cut as the server cut it (CARD_FILED_READ, chat-cards-held.ts chatCardsFiled), and only cards of threads so named are
 * taken. Anything else: as the chat read it, so no words are lost. While the reply streams nothing here applies. Pure.
 */
import { chatCardsFiled, type SharedChatCards } from './chat-cards-held';

/** The reply's pieces as the server filed it, where the threads its row's record names (`record`) say so (above); else `chat` itself. */
export function recordedPieces(written: string, chat: SharedChatCards | null, record: readonly string[]): SharedChatCards | null {
  const drawn = new Set((chat?.pieces ?? []).flatMap((p) => (p.kind === 'card' ? [p.thread, ...(p.joined ?? [])] : [])));
  const named = new Set(record.filter((id) => !drawn.has(id)));
  if (!named.size) return chat;
  const server = chatCardsFiled(written);
  const more = (server?.pieces ?? []).flatMap((p) => (p.kind === 'card' && !drawn.has(p.thread) ? [p.thread] : []));
  // Every card the server's cut adds is of a thread the record names, and it adds one at least.
  return server && more.length && more.every((id) => named.has(id)) ? server : chat;
}
