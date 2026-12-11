/**
 * Which answer of a thread a reply's part in the chat is (experiment threads_chat_cards,
 * chat-thread-card.tsx), and his presses on it. Pure but for the press store.
 *
 * The store files a reply's part as the answer under a message of his on the thread, at the reply
 * row's own time (core/org/thread-answers.ts; reply-thread-index.ts reads it back by that time). So
 * the card's answer is the box of the thread's card (thread-card-boxes-model.ts boxesOfCard, the
 * Threads list's own boxes) whose answer was written at the row's time; a turn whose words for the
 * thread came over several messages is filed at one of them, so the box whose answer begins with
 * the part's words is it too. Its Acknowledge is that box's, the very same write: none when the box
 * is read already or the answer was replaced or is gone.
 */
import { cardView } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { boxesOfCard } from '@/components/org/thread-card-boxes-model';

/** The answer a part is on its thread's card: what its Acknowledge sends (null: nothing to acknowledge), and its box. */
export interface PartAnswer { box: string; ack: { id: string; at: string } | null }

/** Words compared by their start, as the reply index finds an answer's row. */
const HEAD_CHARS = 80;
const head = (text: string) => text.replace(/\s+/gu, ' ').trim().slice(0, HEAD_CHARS);

/** The box of `t`'s card that holds the part written at `rowAt` with these words, or null. Pure. */
export function partAnswerOf(t: OrgThread, shared: ReadonlySet<string>, now: number, rowAt: string, words: string): PartAnswer | null {
  const card = cardView(t, shared, { reply: true });
  const boxes = boxesOfCard(t, card, shared, false, now);
  const all = [...boxes.open.map((b) => ({ b, open: true })), ...boxes.earlier.map((b) => ({ b, open: false }))];
  const said = head(words);
  const hit = all.find(({ b }) => !!rowAt && b.exchange?.answer?.at === rowAt)
    ?? (said ? all.find(({ b }) => !!b.text && head(b.text) === said) : undefined);
  if (!hit) return null;
  return { box: hit.b.key, ack: hit.open ? hit.b.ack : null };
}

/** His press of a chat card's Acknowledge, until his Undo: what it read, and the server's record of it (its Undo names it). */
export interface ChatPress { ack: { id: string; at: string }; undoAt?: string }

const presses = new Map<string, ChatPress>();
const listeners = new Set<() => void>();
const tell = () => { for (const fn of [...listeners]) fn(); };

/** One card in the chat: its thread and its reply row. */
export const pressKey = (thread: string, row: string): string => `${thread}\n${row}`;

export const chatPresses = {
  subscribe(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
  get(key: string): ChatPress | undefined { return presses.get(key); },
  set(key: string, p: ChatPress | undefined): void {
    if (p) presses.set(key, p); else presses.delete(key);
    tell();
  },
};
