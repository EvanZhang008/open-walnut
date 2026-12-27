/**
 * Go to one row of a session's chat and mark it a moment: the chat's "my messages" list
 * (SessionPanel.tsx), the chat's own expand-to-message (SessionChatHistory.tsx) and a thread card's
 * Show in chat (components/org/thread-chat-jump.ts) all do it this one way.
 */

import type { SessionHistoryMessage } from '@/types/session';

/** The class that marks a row a moment (globals.css), and for how long. */
export const ROW_HIGHLIGHT = 'user-messages-highlight';
export const ROW_HIGHLIGHT_MS = 1500;

/** Mark the row a jump goes to a moment (the jump scrolls: components/sessions/jump-landing.ts). */
export function markChatRow(row: Element): void {
  row.classList.add(ROW_HIGHLIGHT);
  window.setTimeout(() => row.classList.remove(ROW_HIGHLIGHT), ROW_HIGHLIGHT_MS);
}

/**
 * Show row `index` of the chat `history` (its `.session-history`). The chat does it, drawn or not
 * (SessionChatHistory.tsx jumpToRow): it alone can leave its live end, which it goes back to otherwise.
 */
export function showChatRow(history: Element, index: number): void {
  history.dispatchEvent(new CustomEvent<RowAsk>('expand-to-message', { detail: { messageIndex: index }, bubbles: false }));
}

/** What the chat is asked: a row of the history it holds, or one to look for in a history still to load. */
export type RowAsk = { messageIndex: number } | { find: (rows: readonly SessionHistoryMessage[]) => number | null; missing: () => void };

/**
 * The same for a chat with no rows yet: it goes to the row `find` gives once its history lands (any act of his before
 * that ends it), and says `missing` when the whole of it does not hold one.
 */
export function showChatRowOnceLoaded(history: Element, find: (rows: readonly SessionHistoryMessage[]) => number | null, missing: () => void): void {
  history.dispatchEvent(new CustomEvent<RowAsk>('expand-to-message', { detail: { find, missing }, bubbles: false }));
}
