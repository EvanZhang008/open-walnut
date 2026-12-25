/**
 * The time on a thread's one line in the Time view: the order goes by it, so every row says it, a card of
 * a task below among conversations too (an open card's is in its head: thread-time.css). Its own context, so the clock redraws the times
 * alone, never a row.
 */
import { createContext, useContext } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { wordsAt } from './thread-time-model';
import { fullTime, timeAgo } from '@/utils/time';

/** Now (ms) in the Time view; null in every other view, whose lines say no time. */
export const ByTimeContext = createContext<number | null>(null);

/** One visit of the Time view: the read threads he opened in it, and the cards drawn in it so far. */
export interface TimeVisit { opened: Set<string>; drawn: Set<string> }
export const newVisit = (): TimeVisit => ({ opened: new Set(), drawn: new Set() });

/** A card is in the Time view: its head says the time it stands at, and one he has read starts as its line each time he
 * comes to the view (thread-fold.tsx). Null in every other view. Apart from the clock, so a tick draws no card. */
export const InTimeContext = createContext<TimeVisit | null>(null);

export function FoldedTime({ t }: { t: OrgThread }) {
  const now = useContext(ByTimeContext);
  if (now === null) return null;
  const at = wordsAt(t);
  return <span className="thread-time-when" title={fullTime(at)} data-testid="org-thread-folded-time">{timeAgo(at, { now })}</span>;
}
