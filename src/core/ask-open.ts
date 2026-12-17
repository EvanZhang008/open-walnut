/**
 * The decisions waiting on him now, anywhere in the org, as the lookup of ask-repeat.ts reads them
 * (experiment asks_once_across_org; 2026-12-16: one question about a restart stood in four places
 * of other teams at once). A later task asking the same is told where it is asked already, and
 * leaves it to that place.
 *
 *  - a card in needs on a node's Threads (openOn): open, here, not snoozed, with the question it
 *    asks (thread-view.ts threadAskText, else its title); never a letter's or a Board choice's card
 *    (their own doors hold those), a pointer to another task's ask, or a card moved or merged away;
 *  - a task's own question on his Needs you (openStatusAsks): its report's ask while its status
 *    shows it as the session's own.
 * Each is a HisAnswer with `open` set and nothing chosen. The asks of the writer's own tree and team
 * are left out by the lookup: same-ask-tree.ts refuses and folds those already. Pure.
 */
import type { Task } from './types.js';
import type { OrgThread } from './org/threads-model.js';
import type { HisAnswer } from './ask-repeat.js';
import { snoozedNow, threadAskText } from './org/thread-view.js';

/** The id an open ask is known by in the lookup: it has no answered decision yet. */
export const OPEN_ASK = 'open';

/** The cards of `node` waiting on him now, each with the question it asks. Pure. */
export function openOn(node: string, threads: readonly OrgThread[], nowMs = Date.now()): HisAnswer[] {
  const out: HisAnswer[] = [];
  for (const t of threads) {
    if (t.state !== 'needs' || t.closed || t.letter || t.choice || t.askOwner || t.movedTo || t.mergedInto || snoozedNow(t as never, nowMs)) continue;
    const ask = threadAskText(t) ?? t.title;
    if (!ask?.trim()) continue;
    out.push({
      node, threadId: t.id, title: t.title, ask, decision: OPEN_ASK, certain: false, chose: '', open: true,
      at: t.needsAt ?? t.updatedAt ?? t.createdAt, tasks: [...new Set([node, ...(t.tasks ?? [])])],
    });
  }
  return out;
}

/** The questions tasks ask on his Needs you themselves (no card needed), each under its task. Pure. */
export function openStatusAsks(everything: readonly Task[]): HisAnswer[] {
  const out: HisAnswer[] = [];
  for (const t of everything) {
    const s = t.user_status;
    const r = t.status_report;
    if (t.phase === 'COMPLETE' || s?.state !== 'needs' || s.source !== 'session' || r?.state !== 'needs' || !r.ask?.trim()) continue;
    out.push({ node: t.id, threadId: '', title: t.title, ask: r.ask, decision: OPEN_ASK, certain: false, chose: '', open: true, at: r.ask_since ?? r.at, tasks: [t.id] });
  }
  return out;
}
