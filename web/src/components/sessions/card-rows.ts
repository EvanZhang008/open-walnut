/**
 * The saved rows of a chat whose card no fold takes (kept-cards.ts): a turn's newest card of each thread, and every older one
 * he has something to read or decide on, by the server's status of its reply. One he reads here stays where it is until the
 * chat is opened again: nothing folds under his eyes, his own press included.
 */
import { useMemo } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { SessionHistoryMessage } from '@/types/session';
import { partNeedsHim, rowThreadsOf } from './chat-thread-card-model';
import { threadNow } from './hidden-card-lines-model';
import type { cardRowsOf } from './kept-cards';
import { useThreadsOf, type HostThread } from './reply-thread-line';

/** The row's entry of a thread, by its id now or as the reply named it: when its turn filed the part (chat-thread-card.tsx). */
const turnAtOf = (m: SessionHistoryMessage, ids: readonly string[]) => rowThreadsOf(m).find((e) => ids.includes(e.id))?.turnAt;

/** Which turn a row's part of `thread` belongs to: the time its turn filed it, the row's own where it ended the turn. */
export const partTurnOf = (m: SessionHistoryMessage) => (thread: string): string => String(Date.parse(turnAtOf(m, [thread]) ?? m.timestamp ?? ''));

/** A reply's id without its part (`msg~2`), as the live stream names it. */
const replyIdOf = (m: SessionHistoryMessage | undefined) => m?.msgId?.split('~')[0];

/** Of the older cards (cardRowsOf), the rows of those that hold something he has not read or decided. A thread this chat does not hold says nothing. Pure. */
export function olderNeedingHim(older: ReturnType<typeof cardRowsOf>['older'], messages: readonly SessionHistoryMessage[], threads: readonly HostThread[] | null): number[] {
  if (!threads) return [];
  return older.flatMap(({ key, thread, words }) => {
    const m = messages[key];
    if (!m) return [];
    const id = threadNow(thread, threads, undefined, rowThreadsOf(m).map((e) => e.id)).thread.id;
    const t = threads.find((x) => x.id === id) as OrgThread | undefined;
    return t && partNeedsHim(t, words, [turnAtOf(m, [id, thread]), m.timestamp]) ? [key] : [];
  });
}

/** `stay`: the replies whose card this view had out of the fold, the live stream's own among them; the rows it keeps join it. */
export function useCardRows(cards: ReturnType<typeof cardRowsOf>, messages: readonly SessionHistoryMessage[], stay: Set<string>): ReadonlySet<number> {
  const needsHim = useThreadsOf((threads) => olderNeedingHim(cards.older, messages, threads), [cards, messages]);
  return useMemo(() => {
    const rows = new Set([...cards.newest, ...needsHim]);
    for (const { key } of cards.older) { const id = replyIdOf(messages[key]); if (id && stay.has(id)) rows.add(key); }
    for (const g of rows) { const id = replyIdOf(messages[g]); if (id) stay.add(id); }
    return rows;
  }, [cards, needsHim, messages, stay]);
}
