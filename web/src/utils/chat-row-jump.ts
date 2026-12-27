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

/**
 * Why a chat cannot go to a row: its whole history does not hold it (`gone`), or part of that history could not be read, so
 * nobody knows (`unread`), or the chat holds the row and never drew it (`undrawn`). `left`: he went somewhere else in the
 * chat before its row was loaded (told to the find bar).
 */
export type RowMissing = 'gone' | 'unread' | 'undrawn' | 'left';
/** What he is told then, in the panel's own toast: by the card he pressed in, else by the chat (SessionChatHistory.tsx beginJump). */
export function rowMissingText(why: RowMissing): string {
  if (why === 'gone') return "Couldn't find this message in the chat.";
  if (why === 'undrawn') return "Couldn't show this message in the chat.";
  return "Couldn't load the earlier part of the chat to find this message.";
}
/** The place of the row looked for among the rows a chat holds; null when it is not among them. */
export type FindRow = (rows: readonly SessionHistoryMessage[]) => number | null;
/** What the chat is asked: a row of the history it holds, or one to look for, in the older part it has not loaded too. */
export type RowAsk = { messageIndex: number } | { find: FindRow; missing: (why: RowMissing) => void };

/**
 * The same for a row to look for: the chat goes to the one `find` gives, once it is drawn and its history (the first rows,
 * or the older ones it loads for this) holds it; any act of his before that ends it. Only the chat knows what it has not
 * loaded, so it alone says `missing`. False when it said so at once: then nothing will move.
 */
export function findChatRow(history: Element, find: FindRow, missing: (why: RowMissing) => void): boolean {
  let said = false;
  const detail: RowAsk = { find, missing: (why) => { said = true; missing(why); } };
  const taken = !history.dispatchEvent(new CustomEvent<RowAsk>('expand-to-message', { detail, bubbles: false, cancelable: true }));
  if (!taken && !said) missing('gone');
  return taken;
}
