/**
 * A message sent from an earlier session of a task, which the server gave to the task's current one. The
 * panel goes on to that session, and draws the message there from its first frame until the chat has it:
 * the queue read shows a message only until the engine takes it, and an engine that is slow to answer
 * writes it into its history long after.
 *
 * Short-lived, as the launch's own seed is (launch-prompt-seed.ts): it only bridges the panel's change of
 * session and a mount right after it.
 */
import type { OptimisticMessage } from '@/components/sessions/SessionChatHistory';

const TTL_MS = 60_000;
const sent = new Map<string, { bubbles: OptimisticMessage[]; until: number; shown: boolean }>();
/** The chats open now, by session: an earlier session opened with `Open` may stand beside the current one. */
const open = new Map<string, Set<(bubble: OptimisticMessage) => void>>();

/** Hands the chat of `sessionId` what is sent to it from an earlier session while it is open. Returns the way out. */
export function onFollowedSend(sessionId: string, take: (bubble: OptimisticMessage) => void): () => void {
  const takers = open.get(sessionId) ?? new Set();
  open.set(sessionId, takers.add(take));
  return () => { takers.delete(take); if (!takers.size) open.delete(sessionId); };
}

/** `bubble`, sent from an earlier session, belongs in `sessionId`'s chat: in the one that is open, or the one the panel opens next. */
export function noteFollowedSend(sessionId: string, bubble: OptimisticMessage, now = Date.now()): void {
  const takers = open.get(sessionId);
  if (takers) { for (const take of takers) take(bubble); return; }
  for (const [sid, s] of sent) if (s.until <= now) sent.delete(sid);
  const before = sent.get(sessionId)?.bubbles.filter((b) => b.queueId !== bubble.queueId) ?? [];
  sent.set(sessionId, { bubbles: [...before, bubble], until: now + TTL_MS, shown: false });
}

/** What a panel opening on `sessionId` draws before its queue answers. */
export function followedSends(sessionId: string, now = Date.now()): OptimisticMessage[] {
  const s = sent.get(sessionId);
  return s && s.until > now ? s.bubbles : [];
}

/** The ids are in the chat's history now, or gone: a later mount draws them from there. */
export function followedSendSettled(ids: readonly string[]): void {
  for (const [sid, s] of sent) {
    const left = s.bubbles.filter((b) => !ids.includes(b.queueId));
    if (!left.length) sent.delete(sid);
    else if (left.length < s.bubbles.length) sent.set(sid, { ...s, bubbles: left });
  }
}

/** Whether the chat of `sessionId` is to open at such a message, at its end: true once. */
export function takeFollowedArrival(sessionId: string, now = Date.now()): boolean {
  const s = sent.get(sessionId);
  if (!s || s.until <= now || s.shown) return false;
  s.shown = true;
  return true;
}
