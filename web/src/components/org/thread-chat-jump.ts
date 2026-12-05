/**
 * "Show in chat" on a thread card's box (threads_card_boxes, thread-card-boxes.tsx): his message, as
 * the chat of the session it went to draws it. A thread message keeps no link to its chat row, so the
 * row is found the way he would: among the user messages of that session's history (already loaded
 * on this page, session-cache.ts), the one whose typed words are his and whose time is nearest his
 * message's. The chat on screen then scrolls to it and marks it a moment (the same path the chat's
 * own "my messages" list uses: SessionPanel.tsx handleMessageClick, expand-to-message).
 *
 * When that chat is not on this screen, or its history holds no such message, it says so (false)
 * and the card brings its own box into view instead.
 */
import { getHistoryCache } from '@/cache/session-cache';
import { typedUserText } from '@open-walnut/history-injected-banner';
import type { SessionHistoryMessage } from '@/types/session';

/** A chat row this far from his message's time is not it. */
export const CHAT_ROW_NEAR_MS = 10 * 60_000;
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The index of his message in a session's history: his words, nearest in time. Pure. */
export function chatIndexOf(messages: readonly Pick<SessionHistoryMessage, 'role' | 'text' | 'timestamp'>[], m: { text: string; at: string }): number | null {
  const words = flat(m.text);
  if (!words) return null;
  const at = Date.parse(m.at);
  let best: { i: number; d: number } | null = null;
  messages.forEach((row, i) => {
    if (row.role !== 'user') return;
    const typed = flat(typedUserText(row.text));
    // The chat may hold a longer row (his words with a picture's line): his words begin it or are it.
    if (!typed || !(typed === words || typed.startsWith(words) || words.startsWith(typed))) return;
    const d = Number.isFinite(at) ? Math.abs(Date.parse(row.timestamp) - at) : 0;
    if (!Number.isFinite(d) || d > CHAT_ROW_NEAR_MS) return;
    if (!best || d < best.d) best = { i, d };
  });
  return best ? (best as { i: number }).i : null;
}

/** Scroll the chat of session `sid` on this screen to his message. False when it cannot. */
export function showInChat(sid: string | null | undefined, m: { text: string; at: string }): boolean {
  if (!sid) return false;
  const messages = getHistoryCache(sid)?.messages;
  const index = messages ? chatIndexOf(messages, m) : null;
  if (index === null) return false;
  const container = document.querySelector(`.session-panel[data-session-id="${CSS.escape(sid)}"] .session-history`);
  if (!container) return false;
  const target = container.querySelector(`[data-msg-index="${index}"]`);
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.add('user-messages-highlight');
    window.setTimeout(() => target.classList.remove('user-messages-highlight'), 1500);
  } else {
    // Cut off above the chat's window: the chat brings it in first (SessionChatHistory expand-to-message).
    container.dispatchEvent(new CustomEvent('expand-to-message', { detail: { messageIndex: index }, bubbles: false }));
  }
  return true;
}
