/**
 * A send typed outside a session's composer that is a message of its chat all the same (a chat card's
 * Reply: chat-card-reply-row.tsx): the panels that draw the session show it from his Enter on, as the
 * composer's own (useSessionSend: the same bubble, the same answer), so his words stand in the chat
 * once and the card only says how they stand (2026-12-23: they came to the chat a moment later from
 * the queue read, and stood on the card too). It names itself `adopted`: it never moves the chat.
 */
import type { OptimisticMessage } from '@/components/sessions/SessionChatHistory';
import type { SendAck } from '@/api/session-send';

export type ChatRowNews =
  /** Sent: its bubble. */
  | { kind: 'sent'; bubble: OptimisticMessage }
  /** The server took it: its answer. */
  | { kind: 'took'; clientId: string; res: SendAck }
  /** No message of this chat after all (refused: his words are back in the card's field; or it answered a letter, or went to another session). */
  | { kind: 'gone'; clientId: string };

const panels = new Map<string, Set<(news: ChatRowNews) => void>>();

/** Every panel drawing `sessionId` hears it; whether one did. */
export function tellChatRow(sessionId: string, news: ChatRowNews): boolean {
  const drawing = [...(panels.get(sessionId) ?? [])];
  for (const fn of drawing) fn(news);
  return drawing.length > 0;
}

/** A panel drawing `sessionId` listens; the answer stops it. */
export function onChatRow(sessionId: string, fn: (news: ChatRowNews) => void): () => void {
  const set = panels.get(sessionId) ?? new Set();
  panels.set(sessionId, set.add(fn));
  return () => { set.delete(fn); if (!set.size && panels.get(sessionId) === set) panels.delete(sessionId); };
}
