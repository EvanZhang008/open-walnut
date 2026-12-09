/**
 * The thread search request (experiment threads_search), one for every screen that shows thread
 * hits: Home's Threads filter (useTaskSearch), the phone search's Threads group (PhoneSearchLayer)
 * and an agent's own Threads view (org/useThreadsViewSearch.ts). Always a request of its own, never a type added to the task and session
 * request: thread rows then never take the places of task or session rows on that page, a companion
 * forwards only this request to the Mac, and an older Mac that refuses the type fails only this one.
 *
 * The server answers one row per request of a thread; a screen shows one row per thread. So it asks
 * for a few rows per thread it shows and cuts after grouping: a thread with many matching requests
 * neither hides other threads nor makes the count short.
 */
import { apiGet } from './client';
import { THREAD_ROWS_SHOWN, moreThreadsThanShown, threadRowsOf, type ServerThreadRow, type ThreadHitRow } from '@/components/tasks/thread-search-hits';

export { THREAD_ROWS_SHOWN };
/** Request rows asked for each thread row shown, so the cut falls after grouping. */
const REQUEST_ROWS_PER_THREAD = 3;
const THREAD_SEARCH_TIMEOUT_MS = 30_000;

/** Request rows of a full screen; the request asks for one more, so a full answer says more exist. */
const REQUEST_ROWS = THREAD_ROWS_SHOWN * REQUEST_ROWS_PER_THREAD;

/**
 * The query string of the thread request: thread rows alone. `within`: one Threads view's scope (its
 * node, and `<node>/<thread>` for each thread of a task below it lists), applied on the server.
 */
export function threadSearchParams(q: string, within?: readonly string[]): Record<string, string> {
  return { q: q.trim(), types: 'thread', limit: String(REQUEST_ROWS + 1), ...(within ? { within: within.join(',') } : {}) };
}

/** The threads a screen shows, and whether the server found more than it shows. */
export interface ThreadSearchAnswer {
  rows: ThreadHitRow[];
  /** More threads may match than `rows` holds (moreThreadsThanShown: only with a full screen of
   *  them): the screen says "20+" and that it shows the first 20. */
  more: boolean;
}

/** One row per thread, at most THREAD_ROWS_SHOWN; rejects when the request fails (the caller says so in place). */
export async function searchThreadRows(q: string, opts: { signal?: AbortSignal; timeoutMs?: number; within?: readonly string[] } = {}): Promise<ThreadSearchAnswer> {
  const res = await apiGet<{ results?: ServerThreadRow[] }>('/api/search', threadSearchParams(q, opts.within), {
    signal: opts.signal, timeoutMs: opts.timeoutMs ?? THREAD_SEARCH_TIMEOUT_MS,
  });
  const server = res.results ?? [];
  const all = threadRowsOf(server);
  const rows = all.slice(0, THREAD_ROWS_SHOWN);
  // Counted after grouping: more threads than a screen, or the server cut its answer (it had the one
  // row more it was asked for) under a full screen of threads.
  return { rows, more: moreThreadsThanShown(rows.length, all.length > THREAD_ROWS_SHOWN || server.length > REQUEST_ROWS) };
}

