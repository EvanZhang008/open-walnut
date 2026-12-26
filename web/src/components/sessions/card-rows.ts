/**
 * The saved rows of a chat whose card no fold takes (kept-cards.ts): a turn's newest card of each thread, and every older one
 * but those the server says he is through with and copies of a later one. What is not known stays: the threads not read yet, a
 * thread this chat does not hold, words no reply of it keeps. One he reads here stays where it is until the chat is opened
 * again: nothing folds under his eyes, his own press included.
 */
import { useMemo } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { SessionHistoryMessage } from '@/types/session';
import { partKept, rowThreadsOf } from './chat-thread-card-model';
import { threadNow } from './hidden-card-lines-model';
import type { cardRowsOf } from './kept-cards';
import { useThreadsOf, type HostThread } from './reply-thread-line';

/** When a row was written, and when its turn's end filed it where it is the turn's last reply (ReplyThread.turnAt). */
export const rowTimes = (m: SessionHistoryMessage): { at?: string; turnAt?: string | undefined } => ({ ...(m.timestamp ? { at: m.timestamp } : {}), turnAt: rowThreadsOf(m).find((e) => e.turnAt)?.turnAt });

/** A reply's id without its part (`msg~2`), as the live stream names it. */
const replyIdOf = (m: SessionHistoryMessage | undefined) => m?.msgId?.split('~')[0];

type Older = ReturnType<typeof cardRowsOf>['older'];
/** Of the older cards (cardRowsOf), the rows of those a fold takes: `copies` of a later card, one reply of the node, and those he is through with (`handled`). `read`: the threads were. Pure. */
export function olderFolded(older: Older, messages: readonly SessionHistoryMessage[], threads: readonly HostThread[] | null): { read: boolean; copies: number[]; handled: number[] } {
  const copies: number[] = [], handled: number[] = [];
  for (const c of older) {
    const m = messages[c.key];
    const id = threads && m && threadNow(c.thread, threads, undefined, rowThreadsOf(m).map((e) => e.id)).thread.id;
    const t = id ? threads.find((x) => x.id === id) as OrgThread | undefined : undefined;
    const kept = t && partKept(t, c.words, c.span);
    // The same words again are a copy where the thread keeps one reply for both, or the later one's alone: two turns' are two replies.
    const copy = kept ? c.again.some((y) => partKept(t, y.words, y.span)?.id === kept.id) : c.oneTurn;
    if (copy) copies.push(c.key); else if (kept?.handled) handled.push(c.key);
  }
  return { read: !!threads, copies, handled };
}

/** `stay`: the replies whose card this view had out of the fold, the live stream's own among them; the rows it keeps join it. */
export function useCardRows(cards: ReturnType<typeof cardRowsOf>, messages: readonly SessionHistoryMessage[], stay: Set<string>): ReadonlySet<number> {
  const folded = useThreadsOf((threads) => olderFolded(cards.older, messages, threads), [cards, messages]);
  return useMemo(() => {
    const copies = new Set(folded.copies), handled = new Set(folded.handled);
    const stays = (g: number) => { const id = replyIdOf(messages[g]); return !!id && stay.has(id); };
    const rows = new Set([...cards.newest, ...cards.older.map((c) => c.key).filter((g) => !copies.has(g) && (!handled.has(g) || stays(g)))]);
    if (folded.read) for (const g of rows) { const id = replyIdOf(messages[g]); if (id) stay.add(id); }
    return rows;
  }, [cards, folded, messages, stay]);
}
