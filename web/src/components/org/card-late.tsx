/**
 * The line of a card that says what is late on it ("No reply from Garden \u00b7 last activity 1h ago", core/org/thread-view.ts
 * overdueParts): it draws itself from the list's clock, so neither its coming nor its age draws the card (card-clock.tsx).
 * By the row the card draws: one with news waiting behind its head's key (useNewsLater.ts) keeps an older row than the list's.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { overdueParts, threadDeadline } from '@open-walnut/thread-view';
import { handedWorkOf } from '@open-walnut/thread-groups';
import { timeAgo } from '@/utils/time';
import { CardClockContext } from './card-clock';
import { useStayHeld } from './ConversationStatus';

/** Its parts a line each, so what is held is one value; null: nothing is late. */
function overdueWords(t: OrgThread, tasks: readonly Task[], name: string, now: number): string | null {
  return overdueParts(t, name, now, (iso) => timeAgo(iso, { now }), threadDeadline(t, tasks, now), handedWorkOf(tasks))?.join('\n') ?? null;
}

const LateContext = createContext<string | null>(null);

/**
 * Around the card, for its line's two places (`LateLine`). A question handed on to a task that works keeps no clock: the
 * card's row alone says where it is (thread-view.ts threadOverdue). `off`: the card is closed or put aside.
 */
export function LateWords({ t, tasks, name, now, off, light, children }: { t: OrgThread; tasks: readonly Task[]; name: string; now: number; off: boolean; light: boolean; children: ReactNode }) {
  const list = useContext(CardClockContext);
  const words = off ? null : overdueWords(t, tasks, name, list ?? now);
  // Under his own press none comes in: his answer to a question of yesterday's grew the lighter card by a line (2026-12-28).
  const held = useStayHeld(t.id, words);
  return <LateContext.Provider value={light ? held : words}>{children}</LateContext.Provider>;
}

/** On a narrow card "Nothing new \u00b7 3 days ago", one line for three (2026-12-28), and what its latest line opens has it whole. */
function LightOverdue({ parts: [what, whose, since, woke] }: { parts: readonly string[] }) {
  return <>{what}<span className="light-wide">{whose}</span><span className="light-narrow" aria-hidden="true">{' \u00b7 '}</span>{since}<span className="light-wide">{woke}</span></>;
}

/** The line itself; `whole`: in the lighter card's details, for a narrow card. */
export function LateLine({ light = false, whole = false }: { light?: boolean; whole?: boolean }) {
  const late = useContext(LateContext);
  if (!late) return null;
  if (whole) return <p className="thread-light-line light-narrow" data-testid="org-thread-overdue-whole">{late.replaceAll('\n', '')}</p>;
  return <p className="org-thread-overdue" data-testid="org-thread-overdue">{light ? <LightOverdue parts={late.split('\n')} /> : late.replaceAll('\n', '')}</p>;
}
