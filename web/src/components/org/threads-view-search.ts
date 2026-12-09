/**
 * Search inside an agent's Threads view (experiment threads_search; 2026-12-09, the user asked to
 * search an agent's threads without leaving its view). Pure model: which threads the view searches,
 * whether a hit is one of them, and the shape of what the view keeps.
 *
 * The scope is exactly what the view lists under its "All" filter (ThreadOriginFilter): the node's
 * own threads (closed and done ones too) and each thread of a task below it that the view lists
 * (core/org/thread-popup.ts: carrying `owner`). It is sent as `within=` (web/src/api/thread-search.ts)
 * and applied on the server, never by filtering every agent's hits here.
 */
import type { OrgThread } from '@/api/org-threads';
import type { ThreadSearchAnswer } from '@/api/thread-search';
import { moreThreadsThanShown, type ThreadHitRow } from '@/components/tasks/thread-search-hits';

/** The most items the route takes in one scope (src/core/search/thread-docs.ts THREAD_SCOPE_MAX). */
export const THREADS_VIEW_SCOPE_MAX = 200;

/**
 * The view's scope: its node, then `<task below>/<thread>` for each thread of a task below it lists,
 * in one order whatever order the list is in (a thread popping to the top asks nothing new). Past the
 * route's cap, the node alone: the route would refuse the whole scope, and the node's own threads
 * are still this view's (a thread of a task below is then found with All agents).
 */
export function threadsViewScope(node: string, threads: readonly Pick<OrgThread, 'id' | 'owner'>[] | null): string[] {
  return threadsViewScopeOf(node, threads).scope;
}

/** The scope, and whether it was cut to the node alone (the view then says so over its hits). */
export function threadsViewScopeOf(node: string, threads: readonly Pick<OrgThread, 'id' | 'owner'>[] | null): { scope: string[]; cut: boolean } {
  const below = new Set<string>();
  for (const t of threads ?? []) {
    if (t.owner?.task_id) below.add(`${t.owner.task_id}/${t.id}`);
  }
  below.delete(node);
  if (below.size + 1 > THREADS_VIEW_SCOPE_MAX) return { scope: [node], cut: true };
  return { scope: [node, ...[...below].sort()], cut: false };
}

/**
 * The hits' head line: where the search looks, in plain words, only where the field's own words
 * (its placeholder) no longer say it: a scope cut to the node alone (past the route's cap).
 */
export function threadsScopeNote(allAgents: boolean, cut: boolean): string {
  if (allAgents || !cut) return '';
  // Results are threads, so the note names threads, never tasks (2026-12-09 review).
  return "Searching this agent's threads only. Turn on All agents to include its subtasks' threads.";
}

/**
 * The answer of a request scoped to this view, with only the rows the view lists: a server that does
 * not know `within` (an older one behind a newer page) answers every agent's threads, which must not
 * read as this view's.
 */
export function keepListedHere(answer: ThreadSearchAnswer, node: string, threads: readonly Pick<OrgThread, 'id' | 'owner'>[] | null): ThreadSearchAnswer {
  const rows = answer.rows.filter((r) => hitListedHere(r, node, threads));
  return rows.length === answer.rows.length ? answer : { rows, more: moreThreadsThanShown(rows.length, answer.more) };
}

/** Whether a hit is listed in this view (its node's own, or a thread of a task below it the view lists). */
export function hitListedHere(row: Pick<ThreadHitRow, 'node' | 'threadId'>, node: string, threads: readonly Pick<OrgThread, 'id' | 'owner'>[] | null): boolean {
  if (row.node === node) return true;
  return (threads ?? []).some((t) => t.id === row.threadId && t.owner?.task_id === row.node);
}

/** What a view keeps of its search (a page view per node, view-memory.ts): open or not, the words, All agents. */
export interface ThreadsViewSearchKept {
  open: boolean;
  q: string;
  all: boolean;
}

export const THREADS_SEARCH_CLOSED: ThreadsViewSearchKept = { open: false, q: '', all: false };

export function isThreadsSearchKept(v: unknown): v is ThreadsViewSearchKept {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.open === 'boolean' && typeof o.q === 'string' && o.q.length <= 500 && typeof o.all === 'boolean';
}
