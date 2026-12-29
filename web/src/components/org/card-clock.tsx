/**
 * What a Threads card reads of the clock, in two kinds, so a minute draws only what it changes (2026-12-28:
 * each whole minute drew half of the user's 42 cards and the reply field in each, about a second of the
 * page, for the times of messages no card says and the ages of a few heads):
 *
 *   its words           an age ("5m ago", `Ago`) and the line that says what is late (card-late.tsx) draw
 *                       themselves from the list's clock, by the row their card draws: the card is not drawn for them
 *   a limit it passed   (put aside no more, a day closed, Pending triage's end, a message let go) draws the card:
 *                       `clockRules` asks the card's own rules, never the times its record holds
 *
 * A time said as a day and a clock ("yesterday 9:40 PM") moves at midnight alone, which draws every card
 * (thread-item-same.ts sameClock). A reader of the clock left out of these goes stale on a kept card:
 * tests/web/thread-cards-minute.test.ts draws each list anew at the same time and compares, for what its made-up threads draw.
 */
import { createContext, useContext } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { cardMessages } from '@open-walnut/thread-view';
import type { WorkingTasks } from '@open-walnut/thread-groups';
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

/** What the card's rules read besides the clock. `node`: the task that may back its thread (backingNode). */
export interface RuleReads { listed: boolean; node: string | undefined; shared: ReadonlySet<string> | undefined; working: WorkingTasks | undefined }

let worked = 0;
/** For tests: how many times the rules were worked out since this module loaded. */
export const clockRulesWorked = (): number => worked;

/** Everything the card's rules make of the clock at `now`: its group and word, the messages it holds back till checked, the next snooze to end. */
export function clockRules(t: OrgThread, { listed, node, shared, working }: RuleReads, now: number): string {
  worked++;
  return JSON.stringify([threadBadge(t, listed, now, working, node, shared), cardMessages(t, now).length, nextSnoozeEnd([t], now)]);
}
