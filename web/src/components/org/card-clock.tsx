/**
 * What a Threads card reads of the clock, in two kinds, so a minute draws only what it changes (2026-12-28:
 * each whole minute drew half of the user's 42 cards and the reply field in each, about a second of the
 * page, for the times of messages no card says and the ages of a few heads):
 *
 *   an age ("5m ago")   draws itself (`Ago`), from the list's clock alone: its card is not drawn for it
 *   a limit it passed   (put aside no more, a late reply, a day closed, Pending triage's end, a deadline near)
 *                       draws the card: `clockRules` asks the card's own rules, never the times its record holds
 *
 * A time said as a day and a clock ("yesterday 9:40 PM") moves at midnight alone, which draws every card
 * (thread-item-same.ts sameClock). A card that reads the clock any other way is caught by
 * tests/web/thread-pane-one-card-draws.test.ts, which draws each list anew at the same time and compares.
 */
import { createContext, useContext } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { cardMessages, overdueParts, threadDeadline } from '@open-walnut/thread-view';
import { backingNode, handedWorkOf, type WorkingTasks } from '@open-walnut/thread-groups';
import { timeAgo } from '@/utils/time';
import { threadBadge } from './thread-badge';
import { nextSnoozeEnd } from './thread-drawn-now';

/** The minute of the list the card stands in (OrgThreads); null outside a list, where a card's own `now` says it. */
export const CardClockContext = createContext<number | null>(null);

/** How long ago `at` was, moved by the list's clock with no draw of the card around it. */
export function Ago({ at, now }: { at: string; now: number }) {
  const list = useContext(CardClockContext);
  return <>{timeAgo(at, { now: list ?? now })}</>;
}

/** What is late on the card, its parts a line each, so what is held is one value; null: nothing. */
export function overdueWords(t: OrgThread, tasks: readonly Task[], name: string, now: number): string | null {
  return overdueParts(t, name, now, (iso) => timeAgo(iso, { now }), threadDeadline(t, tasks, now), handedWorkOf(tasks))?.join('\n') ?? null;
}

interface Read { t: OrgThread; tasks: readonly Task[]; name: string; shared: ReadonlySet<string>; listed?: boolean; owner: Task | undefined; working?: WorkingTasks | null }

/** Everything the card's rules make of the clock at `now`: its group and word, what is late, the messages it holds back till checked, the next snooze to end. */
export function clockRules({ t, tasks, name, shared, listed = true, owner, working }: Read, now: number): string {
  return JSON.stringify([
    threadBadge(t, listed, now, working ?? undefined, backingNode(owner), t.owner ? undefined : shared),
    overdueWords(t, tasks, name, now), cardMessages(t, now).length, nextSnoozeEnd([t], now),
  ]);
}
