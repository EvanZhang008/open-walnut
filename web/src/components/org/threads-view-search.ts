/**
 * Search inside an agent's Threads view (experiment threads_search; 2026-12-09, the user asked to
 * search an agent's threads without leaving its view). Pure model: which threads the view searches,
 * whether a hit is one of them, which hits the view draws as their thread's card, what its count
 * line says, the shape of what the view keeps, and whether its field shows (always, off a phone
 * layout).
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

/**
 * The thread of this view a hit found: the node's own, or one of a task below under that task (as
 * hitListedHere reads it). None for another agent's hit, and for one whose thread the view no longer
 * holds (deleted since the index read it).
 */
export function threadOfHit<T extends Pick<OrgThread, 'id' | 'owner'>>(row: Pick<ThreadHitRow, 'node' | 'threadId'>, node: string, threads: readonly T[] | null): T | undefined {
  return (threads ?? []).find((t) => t.id === row.threadId && (t.owner?.task_id ?? node) === row.node);
}

/** The hits of an answer as the cards list draws them, each list in the answer's order (its rank). */
export interface FoundHits {
  /** Hits whose thread this view holds: drawn as that thread's card. */
  cards: ThreadHitRow[];
  /** Hits of other agents (All agents): rows that open where they are kept. */
  others: ThreadHitRow[];
}

/**
 * Which hits become cards and which stay rows (2026-12-16, the user: "keep the card, only show the
 * relevant ones, and have a rank"). A hit listed here whose thread the view does not hold is in
 * neither: there is no card to draw for it, and a row would open nothing.
 */
export function foundHitsOf(rows: readonly ThreadHitRow[], node: string, threads: readonly Pick<OrgThread, 'id' | 'owner'>[] | null): FoundHits {
  const cards: ThreadHitRow[] = [];
  const others: ThreadHitRow[] = [];
  for (const r of rows) {
    if (threadOfHit(r, node, threads)) cards.push(r);
    else if (!hitListedHere(r, node, threads)) others.push(r);
  }
  return { cards, others };
}

/**
 * The hits' count line, in Home's words: how many threads the hits show, a plus when the answer says
 * more match than it holds (its own `more`, never a count taken after a hit was left out), and how
 * many of them other agents keep ("5 threads, 2 in other agents"). Nothing for no hit: the empty
 * state under the field says so.
 */
export function foundCountLine(shown: number, others: number, more: boolean): string {
  if (shown <= 0) return '';
  const threads = `${shown}${more ? '+' : ''} ${shown === 1 ? 'thread' : 'threads'}`;
  return others > 0 ? `${threads}, ${others} in other agents` : threads;
}

/** What a view keeps of its search (a page view per node, view-memory.ts): open or not, the words, All agents. */
export interface ThreadsViewSearchKept {
  open: boolean;
  q: string;
  all: boolean;
}

export const THREADS_SEARCH_CLOSED: ThreadsViewSearchKept = { open: false, q: '', all: false };

/**
 * The field shows: always off a phone layout (2026-12-16, the user: "the search bar should always
 * show at the top"), on a phone once its key opened it. Every step of the search reads this, never
 * `open` itself (threads-search-place.ts searchStepOf).
 */
export const searchFieldOpen = (k: ThreadsViewSearchKept, phone: boolean): boolean => k.open || !phone;

/**
 * The search kept as its words change. Off a phone the words alone say whether a search is on: with
 * words it is kept open, so a window resized to a phone's width keeps it; emptied, it is kept closed
 * and All agents goes with it (its key shows only beside words, and the next search starts in this
 * view). All agents carries over only from a search that already held words: one kept on over an
 * empty field (a phone's, before the window grew) starts the next search in this view too. On a
 * phone the field stays as its key left it.
 */
export function keptWithWords(k: ThreadsViewSearchKept, q: string, phone: boolean): ThreadsViewSearchKept {
  if (phone) return { ...k, q };
  const words = !!q.trim();
  return { open: words, q, all: words && k.all && !!k.q.trim() };
}

export function isThreadsSearchKept(v: unknown): v is ThreadsViewSearchKept {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.open === 'boolean' && typeof o.q === 'string' && o.q.length <= 500 && typeof o.all === 'boolean';
}
