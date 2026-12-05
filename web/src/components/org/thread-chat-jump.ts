/**
 * "Show in chat" on a thread card's box (threads_card_boxes, thread-card-boxes.tsx): his message, as
 * the chat of the session it went to draws it. A thread message keeps no link to its chat row, so the
 * row is found the way he would: among the user messages of that session's history (already loaded
 * on this page, session-cache.ts), the one the server's own match takes for his message (thread-row-words.ts
 * rowMatches: Walnut's hints, envelopes and framing peeled off both sides, his pictures compared;
 * exactly his words, never a prefix; review round 2, R2-2) and whose time is nearest his message's. Only the chat he is looking at moves: the panel the card sits in, else one on screen,
 * never a hidden surface. It then scrolls to the row and marks it a moment (utils/chat-row-jump.ts,
 * the one way every chat jump does it).
 *
 * When no chat on screen holds that message it says so (false); the card then tells him where he
 * clicked (thread-card-boxes.tsx, the panel's own toast).
 */
import { getHistoryCache } from '@/cache/session-cache';
import { rowMatches, type ThreadVia } from '@open-walnut/thread-row-words';
import type { SessionHistoryMessage } from '@/types/session';
import { showChatRow } from '@/utils/chat-row-jump';

/** A chat row this far from his message's time is not it. */
export const CHAT_ROW_NEAR_MS = 10 * 60_000;

/** What the match reads of his filed message. */
export interface FiledWords { text: string; at: string; images?: string[]; via?: ThreadVia }

/** The index of his message in a session's history: the row the server's match takes for it, nearest in time. Pure. */
export function chatIndexOf(messages: readonly Pick<SessionHistoryMessage, 'role' | 'text' | 'timestamp' | 'rawText'>[], m: FiledWords): number | null {
  const at = Date.parse(m.at);
  // No time to tell two rows of the same words apart: not found.
  if (!Number.isFinite(at)) return null;
  let best: { i: number; d: number } | null = null;
  messages.forEach((row, i) => {
    // The row as the model got it (its hints with it): the match peels Walnut's additions itself.
    if (!rowMatches({ role: row.role, text: row.rawText ?? row.text, timestamp: row.timestamp }, m)) return;
    const d = Math.abs(Date.parse(row.timestamp) - at);
    if (!Number.isFinite(d) || d > CHAT_ROW_NEAR_MS) return;
    if (!best || d < best.d) best = { i, d };
  });
  return best ? (best as { i: number }).i : null;
}

const onScreen = (el: Element): boolean => el.getClientRects().length > 0;

/** The chat of session `sid` he is looking at: the panel `from` sits in, else one drawn on screen. */
export function chatHistoryFor(sid: string, from?: Element | null): Element | null {
  const sel = `.session-panel[data-session-id="${CSS.escape(sid)}"]`;
  const own = from?.closest(sel)?.querySelector('.session-history');
  if (own) return own;
  for (const panel of Array.from(document.querySelectorAll(sel))) {
    const history = panel.querySelector('.session-history');
    if (history && onScreen(panel)) return history;
  }
  return null;
}

/** Scroll the chat of session `sid` he is looking at to his message. False when it cannot. */
export function showInChat(sid: string | null | undefined, m: FiledWords, from?: Element | null): boolean {
  if (!sid) return false;
  const messages = getHistoryCache(sid)?.messages;
  const index = messages ? chatIndexOf(messages, m) : null;
  if (index === null) return false;
  const history = chatHistoryFor(sid, from);
  if (!history) return false;
  showChatRow(history, index);
  return true;
}
