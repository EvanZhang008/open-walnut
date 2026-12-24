/**
 * The time on a thread's one line in the Time view: the order goes by it, so every row says it, a card of
 * a task below among conversations too (an open card's is in its head: thread-time.css). Its own context, so the clock redraws the times
 * alone, never a row.
 */
import { createContext, useContext } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { changedForHimAt } from '@open-walnut/thread-view';
import { fullTime, timeAgo } from '@/utils/time';

/** Now (ms) in the Time view; null in every other view, whose lines say no time. */
export const ByTimeContext = createContext<number | null>(null);

export function FoldedTime({ t }: { t: OrgThread }) {
  const now = useContext(ByTimeContext);
  if (now === null) return null;
  const at = changedForHimAt(t) || t.updatedAt;
  return <span className="thread-time-when" title={fullTime(at)} data-testid="org-thread-folded-time">{timeAgo(at, { now })}</span>;
}
