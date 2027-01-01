/**
 * useTaskSearch: debounced search hook for the TODO panel.
 * Any non-empty query triggers debounced server-side search. With `threads` (experiment
 * threads_search) the same pause also asks for thread rows, in a request of their own, so the
 * task lane's page and order are exactly what they are without it.
 */

import { useState, useRef, useCallback, useEffect } from 'react';
import { apiGet } from '@/api/client';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { taskIdsFromSearchResults } from '@/components/tasks/search-results';
import type { LinkFound } from '../../../src/core/link-tags';
import { queryTerms, serverRowShowsQuery } from '@/components/tasks/search-relevance';
import type { ThreadHitRow } from '@/components/tasks/thread-search-hits';
import { searchThreadRows, type ThreadSearchAnswer } from '@/api/thread-search';

/** What a search that is one link or its number says first: who made it, and the tasks that only name it. */
export interface LinkSearchAnswer { links: LinkFound[]; mentions: Array<{ taskId: string; title: string; words?: string }> }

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

/** The tasks whose words name the link, beside those the record holds; one line each. */
export function mentionsOf(links: readonly LinkFound[], hits: readonly { taskId?: string; title?: string; snippet?: string; matchField?: string; coveredTermHits?: number }[], terms: ReturnType<typeof queryTerms>): LinkSearchAnswer['mentions'] {
  const named = new Set(links.flatMap((l) => [l.made_by, ...(l.also_changed_by ?? []), ...(l.linked_on ?? [])]).flatMap((h) => (h ? [h.id] : [])));
  const out = new Map<string, LinkSearchAnswer['mentions'][number]>();
  for (const hit of hits) {
    if (!hit.taskId || named.has(hit.taskId) || out.has(hit.taskId) || !serverRowShowsQuery(hit, terms)) continue;
    out.set(hit.taskId, { taskId: hit.taskId, title: hit.title ?? '', ...(hit.snippet ? { words: hit.snippet } : {}) });
  }
  return [...out.values()].slice(0, 10);
}

export interface UseTaskSearchReturn {
  query: string;
  setQuery: (q: string) => void;
  results: TaskSearchResult[] | null; // null = no active search
  /** Set when the search is one link (a review's URL or number); null for any other. */
  linkAnswer: LinkSearchAnswer | null;
  /** One row per thread found (only when asked with `threads`); null until the answer lands. */
  threadResults: ThreadHitRow[] | null;
  /** More threads match than `threadResults` holds (the screen says "20+"). */
  threadsMore: boolean;
  /** The thread request failed (a timeout, an error, an older server that refuses the type). */
  threadsFailed: boolean;
  /** Ask for the thread rows of the current query again. */
  retryThreads: () => void;
  isSearching: boolean;
  clearSearch: () => void;
}

// Update query/generation immediately on every keystroke, but wait before the
// HTTP request. Debouncing in the input component left a window where an
// older response could be accepted under newly typed text.
//
// Two-lane timing: the QUICK lane (client-side
// title/project/tag substring matching in TodoPanel) reacts to every keystroke
// at deferred render priority, so typing gets instant feedback with no HTTP
// involved. This debounce gates only the SERVER (semantic) lane, which refines
// the quick results when typing pauses: firing it faster than a typing
// pause just wastes requests and churns the list mid-word.
/** The pause before the server request: Home and an agent's Threads view (org/useThreadsViewSearch.ts). */
export const SEARCH_DEBOUNCE_MS = 500;

export function useTaskSearch(opts: { threads?: boolean } = {}): UseTaskSearchReturn {
  const [query, setQueryState] = useState('');
  const [results, setResults] = useState<TaskSearchResult[] | null>(null);
  const [linkAnswer, setLinkAnswer] = useState<LinkSearchAnswer | null>(null);
  const [threadAnswer, setThreadAnswer] = useState<ThreadSearchAnswer | null>(null);
  const [threadsFailed, setThreadsFailed] = useState(false);
  const threadAbortRef = useRef<AbortController | null>(null);
  const queryRef = useRef('');
  // Read when the pause ends, so setQuery stays one stable function.
  const threadsRef = useRef(!!opts.threads);
  threadsRef.current = !!opts.threads;
  const [isSearching, setIsSearching] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestGenerationRef = useRef(0);

  /** The thread request of `q` (its own, so a failure or a slow answer leaves the task rows as they are). */
  const fetchThreads = useLeanCallback((q: string, generation: number) => {
    threadAbortRef.current?.abort();
    const controller = new AbortController();
    threadAbortRef.current = controller;
    setThreadsFailed(false);
    searchThreadRows(q, { signal: controller.signal }).then((answer) => {
      if (controller.signal.aborted || generation !== requestGenerationRef.current) return;
      setThreadAnswer(answer);
    }, () => {
      if (controller.signal.aborted || generation !== requestGenerationRef.current) return;
      // Said in place with a Retry (ThreadSearchRows), never left on "Searching threads".
      setThreadsFailed(true);
    });
  }, []);

  const stopThreads = useLeanCallback(() => {
    threadAbortRef.current?.abort();
    threadAbortRef.current = null;
    setThreadsFailed(false);
  }, []);

  const retryThreads = useLeanCallback(() => {
    const q = queryRef.current.trim();
    if (!q || !threadsRef.current) return;
    setThreadAnswer(null);
    fetchThreads(q, requestGenerationRef.current);
  }, [fetchThreads]);

  const clearSearch = useCallback(() => {
    requestGenerationRef.current++;
    queryRef.current = '';
    setQueryState('');
    setResults(null);
    setLinkAnswer(null);
    setThreadAnswer(null);
    stopThreads();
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
  }, [stopThreads]);

  const setQuery = useCallback((q: string) => {
    const generation = ++requestGenerationRef.current;
    queryRef.current = q;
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

    setThreadAnswer(null);
    stopThreads();
    if (!q.trim()) {
      setResults(null);
      setLinkAnswer(null);
      setIsSearching(false);
      return;
    }

    // Clear stale server results immediately so the UI falls back to client-side
    // substring/reference matches in TodoPanel while the debounced request is in
    // flight. Without this, the old query's results linger and the list looks stale.
    setResults(null);
    setLinkAnswer(null);

    // Debounced server-side search runs in the background and merges in when ready.
    setIsSearching(true);

    debounceRef.current = setTimeout(async () => {
      debounceRef.current = null;
      const controller = new AbortController();
      abortRef.current = controller;
      if (threadsRef.current) fetchThreads(q.trim(), generation);

      try {
        const params: Record<string, string> = {
          q: q.trim(),
          types: 'task,session',
          // Use extra merged depth to reduce task-result dilution after adding
          // the session lane. The final UI still caps the rendered task list.
          limit: '80',
        };
        const res = await apiGet<{ results: ServerSearchItem[]; links?: LinkFound[] }>(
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

        setLinkAnswer(res.links ? { links: res.links, mentions: mentionsOf(res.links, res.results, terms) } : null);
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
    }, SEARCH_DEBOUNCE_MS);
  }, [fetchThreads, stopThreads]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (abortRef.current) abortRef.current.abort();
      threadAbortRef.current?.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  return { query, setQuery, results, linkAnswer, threadResults: threadAnswer?.rows ?? null, threadsMore: threadAnswer?.more ?? false, threadsFailed, retryThreads, isSearching, clearSearch };
}
