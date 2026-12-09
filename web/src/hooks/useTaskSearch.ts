/**
 * useTaskSearch: debounced search hook for the TODO panel.
 * Any non-empty query triggers debounced server-side search. With `threads` (experiment
 * threads_search) the same pause also asks for thread rows, in a request of their own, so the
 * task lane's page and order are exactly what they are without it.
 */

import { useState, useRef, useCallback, useEffect } from 'react';
import { apiGet } from '@/api/client';
import { taskIdsFromSearchResults } from '@/components/tasks/search-results';
import { queryTerms, serverRowShowsQuery } from '@/components/tasks/search-relevance';
import { threadRowsOf, type ServerThreadRow, type ThreadHitRow } from '@/components/tasks/thread-search-hits';

export interface TaskSearchResult {
  taskId: string;
  /** Some row for this task shows the query in its own title or snippet; the
   *  panel folds tasks without that evidence into "Related". */
  showsQuery: boolean;
}

interface ServerSearchItem {
  taskId?: string;
  title?: string;
  snippet?: string;
  matchField?: string;
  coveredTermHits?: number;
}

export interface UseTaskSearchReturn {
  query: string;
  setQuery: (q: string) => void;
  results: TaskSearchResult[] | null; // null = no active search
  /** One row per thread found (only when asked with `threads`); null until the answer lands. */
  threadResults: ThreadHitRow[] | null;
  isSearching: boolean;
  clearSearch: () => void;
}

// Update query/generation immediately on every keystroke, but wait before the
// HTTP request. Debouncing in the input component left a window where an
// older response could be accepted under newly typed text.
//
// Two-lane timing (2026-08-26, user request): the QUICK lane (client-side
// title/project/tag substring matching in TodoPanel) reacts to every keystroke
// at deferred render priority, so typing gets instant feedback with no HTTP
// involved. This debounce gates only the SERVER (semantic) lane, which refines
// the quick results when the user pauses — firing it faster than a typing
// pause just wastes requests and churns the list mid-word.
const DEBOUNCE_MS = 500;
/** Thread rows asked for: one screen of them, a row per thread. */
const THREAD_LIMIT = '20';

export function useTaskSearch(opts: { threads?: boolean } = {}): UseTaskSearchReturn {
  const [query, setQueryState] = useState('');
  const [results, setResults] = useState<TaskSearchResult[] | null>(null);
  const [threadResults, setThreadResults] = useState<ThreadHitRow[] | null>(null);
  // Read when the pause ends, so setQuery stays one stable function.
  const threadsRef = useRef(!!opts.threads);
  threadsRef.current = !!opts.threads;
  const [isSearching, setIsSearching] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestGenerationRef = useRef(0);

  const clearSearch = useCallback(() => {
    requestGenerationRef.current++;
    setQueryState('');
    setResults(null);
    setThreadResults(null);
    setIsSearching(false);
    if (abortRef.current) {
      // Server-side search does not expose computation cancellation, so this only
      // stops the browser from waiting. The generation check below is the correctness
      // guard when an older server computation still finishes later.
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }, []);

  const setQuery = useCallback((q: string) => {
    const generation = ++requestGenerationRef.current;
    setQueryState(q);

    if (abortRef.current) {
      // Server-side search does not expose computation cancellation, so this only
      // stops the browser from waiting. The generation check below is the correctness
      // guard when an older server computation still finishes later.
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }

    setThreadResults(null);
    if (!q.trim()) {
      setResults(null);
      setIsSearching(false);
      return;
    }

    // Clear stale server results immediately so the UI falls back to client-side
    // substring/reference matches in TodoPanel while the debounced request is in
    // flight. Without this, the old query's results linger and the list looks stale.
    setResults(null);

    // Debounced server-side search runs in the background and merges in when ready.
    setIsSearching(true);

    debounceRef.current = setTimeout(async () => {
      debounceRef.current = null;
      const controller = new AbortController();
      abortRef.current = controller;
      if (threadsRef.current) {
        // Its own request: a failure or a slow answer here leaves the task rows as they are.
        apiGet<{ results: ServerThreadRow[] }>(
          '/api/search',
          { q: q.trim(), types: 'thread', limit: THREAD_LIMIT },
          { signal: controller.signal, timeoutMs: 30_000 },
        ).then((res) => {
          if (controller.signal.aborted || generation !== requestGenerationRef.current) return;
          setThreadResults(threadRowsOf(res.results ?? []));
        }, () => { /* no thread rows: the Threads filter stays hidden */ });
      }

      try {
        const params: Record<string, string> = {
          q: q.trim(),
          types: 'task,session',
          // Use extra merged depth to reduce task-result dilution after adding
          // the session lane. The final UI still caps the rendered task list.
          limit: '80',
        };
        const res = await apiGet<{ results: ServerSearchItem[] }>(
          '/api/search',
          params,
          { signal: controller.signal, timeoutMs: 30_000 },
        );

        if (
          controller.signal.aborted
          || generation !== requestGenerationRef.current
        ) return;

        // A task can arrive as several rows (its own hit plus its sessions'); any
        // one of them showing the query is evidence for the task.
        const terms = queryTerms(q);
        const showsQuery = new Set<string>();
        for (const item of res.results) {
          if (item.taskId && serverRowShowsQuery(item, terms)) showsQuery.add(item.taskId);
        }
        const taskResults = taskIdsFromSearchResults(res.results)
          .map((taskId) => ({ taskId, showsQuery: showsQuery.has(taskId) }));

        setResults(taskResults);
      } catch (err) {
        if (
          controller.signal.aborted
          || generation !== requestGenerationRef.current
          || (err instanceof DOMException && err.name === 'AbortError')
        ) return;
        // On error, clear results (graceful degradation)
        setResults(null);
      } finally {
        if (
          generation === requestGenerationRef.current
          && !controller.signal.aborted
        ) {
          setIsSearching(false);
        }
        if (abortRef.current === controller) abortRef.current = null;
      }
    }, DEBOUNCE_MS);
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (abortRef.current) abortRef.current.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  return { query, setQuery, results, threadResults, isSearching, clearSearch };
}
