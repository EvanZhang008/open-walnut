/**
 * The thread search request (experiment threads_search), one for every screen that shows thread
 * hits: Home's Threads filter (useTaskSearch) and the phone search's Threads group
 * (PhoneSearchLayer). Always a request of its own, never a type added to the task and session
 * request: thread rows then never take the places of task or session rows on that page, a companion
 * forwards only this request to the Mac, and an older Mac that refuses the type fails only this one.
 *
 * The server answers one row per request of a thread; a screen shows one row per thread. So it asks
 * for a few rows per thread it shows and cuts after grouping: a thread with many matching requests
 * neither hides other threads nor makes the count short.
 */
import { apiGet } from './client';
import { threadRowsOf, type ServerThreadRow, type ThreadHitRow } from '@/components/tasks/thread-search-hits';

/** Thread rows a screen shows: one screen of them. */
export const THREAD_ROWS_SHOWN = 20;
/** Request rows asked for each thread row shown, so the cut falls after grouping. */
const REQUEST_ROWS_PER_THREAD = 3;
const THREAD_SEARCH_TIMEOUT_MS = 30_000;

/** The query string of the thread request: thread rows alone. */
export function threadSearchParams(q: string): Record<string, string> {
  return { q: q.trim(), types: 'thread', limit: String(THREAD_ROWS_SHOWN * REQUEST_ROWS_PER_THREAD) };
}

/** One row per thread, at most THREAD_ROWS_SHOWN; rejects when the request fails (the caller says so in place). */
export async function searchThreadRows(q: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<ThreadHitRow[]> {
  const res = await apiGet<{ results?: ServerThreadRow[] }>('/api/search', threadSearchParams(q), {
    signal: opts.signal, timeoutMs: opts.timeoutMs ?? THREAD_SEARCH_TIMEOUT_MS,
  });
  return threadRowsOf(res.results ?? []).slice(0, THREAD_ROWS_SHOWN);
}
