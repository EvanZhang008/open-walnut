/**
 * Bring one row of a session's chat into view and mark it a moment: the chat's "my messages" list
 * (SessionPanel.tsx), the chat's own expand-to-message (SessionChatHistory.tsx) and a thread card's
 * Show in chat (components/org/thread-chat-jump.ts) all do it this one way.
 */

import { jumpBlock } from './chat-room';

/** The class that marks a row a moment (globals.css), and for how long. */
export const ROW_HIGHLIGHT = 'user-messages-highlight';
export const ROW_HIGHLIGHT_MS = 1500;

/** Scroll `row` into its chat's room (chat-room.ts: its middle, or the row's start at its top) and mark it a moment. */
export function flashChatRow(row: Element): void {
  row.scrollIntoView({ behavior: 'smooth', block: jumpBlock(row) });
  row.classList.add(ROW_HIGHLIGHT);
  window.setTimeout(() => row.classList.remove(ROW_HIGHLIGHT), ROW_HIGHLIGHT_MS);
}

/**
 * Show row `index` of the chat `history` (its `.session-history`): at once when drawn, else the chat
 * brings it in first (cut off above its window) and shows it then.
 */
export function showChatRow(history: Element, index: number): void {
  const row = history.querySelector(`[data-msg-index="${index}"]`);
  if (row) flashChatRow(row);
  else history.dispatchEvent(new CustomEvent('expand-to-message', { detail: { messageIndex: index }, bubbles: false }));
}
