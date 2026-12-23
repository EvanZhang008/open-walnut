/**
 * Which chats have a thread's card floating over them now (TopThreadRow): the chat's own composer steps back
 * while one does, and says where its words go, so the card's field is plainly the one that answers the card
 * (2026-12-23, a reader who had not seen it: two fields at once, one of them not saying whose it is).
 */
import { useSyncExternalStore } from 'react';

/** How many cards float over each session's chat (it may be open twice). */
const over = new Map<string, number>();
const heard = new Set<() => void>();
const subscribe = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
const add = (sessionId: string, by: 1 | -1) => {
  over.set(sessionId, (over.get(sessionId) ?? 0) + by);
  if (!over.get(sessionId)) over.delete(sessionId);
  for (const f of [...heard]) f();
};

/** A card floats over the chat until the answer is called. */
export function holdCardOver(sessionId: string): () => void {
  add(sessionId, 1);
  return () => add(sessionId, -1);
}

export const useCardOver = (sessionId: string): boolean => useSyncExternalStore(subscribe, () => over.has(sessionId), () => false);
