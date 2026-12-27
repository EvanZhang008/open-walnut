/**
 * "Show in chat" on a thread card's box (threads_card_boxes, thread-card-boxes.tsx): his message, as
 * the chat of the session it went to draws it. A thread message keeps no link to its chat row, so the
 * row is found the way he would: among the user messages of that session's history (already loaded
 * on this page, session-cache.ts), the one the server's own match takes for his message (thread-row-words.ts
 * rowMatches: Walnut's hints, envelopes and framing peeled off both sides, his pictures compared;
 * exactly his words, never a prefix; review round 2, R2-2) and whose time is nearest his message's. Only the chat of the panel the card sits in moves, else one on screen.
 * It then scrolls to the row and marks it a moment (utils/chat-row-jump.ts, the one way every chat jump does it).
 *
 * That chat is not always on screen: on a phone the Threads lie over it, and Threads only puts it away. A row
 * of a box that is not drawn cannot be scrolled to, so the page is asked to show the chat first
 * (thread-chat-beside.ts) and the jump is made once it is drawn. The same at every width: only whether the
 * chat is on screen is asked.
 *
 * When no chat on screen holds that message it says so (false); the card then tells him where he
 * clicked (thread-card-boxes.tsx, the panel's own toast). A chat with no rows yet (a page just loaded, its
 * saved copy or its server still to answer) does not hold it YET: the chat is asked to go there once they
 * land (2026-12-27, WebKit: the first press said the message could not be found, and nothing moved).
 */
import { getHistoryCache } from '@/cache/session-cache';
import { rowMatches, type ThreadVia } from '@open-walnut/thread-row-words';
import type { SessionHistoryMessage } from '@/types/session';
import { showChatRow, showChatRowOnceLoaded } from '@/utils/chat-row-jump';
import { log } from '@/utils/log';
import type { BringChat } from './thread-chat-beside';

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

/** Frames a chat asked for has to be drawn in: far more than the page's switch takes. */
const SHOWN_WITHIN_FRAMES = 120;

/** Runs `then` once `el` is drawn: at once when it is, else in the frame that draws it. */
function onceDrawn(el: Element, then: () => void, frames = SHOWN_WITHIN_FRAMES): void {
  if (onScreen(el)) then();
  else if (frames > 0) requestAnimationFrame(() => onceDrawn(el, then, frames - 1));
  else log.warn('thread-chat-jump', 'the chat asked for was never drawn');
}

/** The chat of session `sid` a jump goes to: the panel `from` sits in, drawn or not, else one drawn on screen. */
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

/** The row of his message in the chat of session `sid` as this page holds it. */
function rowOf(sid: string, m: FiledWords): number | null {
  const messages = getHistoryCache(sid)?.messages;
  return messages ? chatIndexOf(messages, m) : null;
}

/**
 * Go to his message in the chat of session `sid`, which `bring` puts on screen when it is not. False when it cannot: then
 * nothing moved. `missing`: told later, when the rows that were still to load do not hold it either.
 */
export function showInChat(sid: string | null | undefined, m: FiledWords, from: Element | null, bring: BringChat | null, missing: () => void): boolean {
  if (!sid || (getHistoryCache(sid) && rowOf(sid, m) === null)) return false;
  const history = chatHistoryFor(sid, from);
  if (!history) return false;
  if (!onScreen(history)) {
    if (!bring) return false;
    bring();
  }
  // The row is looked up again as it is gone to: the chat may have taken rows while it came.
  onceDrawn(history, () => {
    const index = rowOf(sid, m);
    if (index !== null) showChatRow(history, index);
    else showChatRowOnceLoaded(history, (rows) => chatIndexOf(rows, m), missing);
  });
  return true;
}
