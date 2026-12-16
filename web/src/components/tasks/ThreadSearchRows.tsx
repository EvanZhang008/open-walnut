/**
 * The Home task panel's thread hits (experiment threads_search), drawn while its Threads filter is
 * on: one row per thread in the search rows' own look (styles/todo-search.css), its title, then
 * `#n · <agent> · ● Closed` (the thread's state as its card draws it: ThreadState, a dot and a word;
 * Needs you its red dot alone, the row's one signal), then the words that
 * matched, the searched words marked in the title and the snippet (HighlightedTitle, the one search
 * mark). The row starts at its own padding: no empty column where a task row has its circle.
 * A click opens the thread
 * where threads open from every link (components/org/open-thread.ts): the agent's Threads, the
 * thread scrolled to and marked; the request it found is named too, so the new Threads screen
 * (threads_request_view) opens the thread's page at that request (the cards' list opens the thread's
 * card). An agent's own Threads view draws the same rows for another agent's hit, and on the new
 * Threads screen for every hit, opening one of its own in place (org/ThreadsViewSearch.tsx); its
 * cards list draws a hit of its own as that thread's card (org/threads-found.tsx).
 */
import { useMemo } from 'react';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { HighlightedTitle } from '@/components/common/HighlightedText';
import { useOpenThread } from '@/components/org/open-thread';
import { useTasksContextSafe } from '@/contexts/TasksContext';
import { plainSnippet } from '@/utils/plain-snippet';
import { GROUP_DOT, type ThreadBadge } from '@/components/org/thread-badge';
import { ThreadState } from '@/components/org/ThreadState';
import { THREAD_META_SEP, matchWordsOf, threadHitKey, threadMetaParts, threadStateWord, type ThreadHitRow } from './thread-search-hits';
import '@/styles/org-threads.css';
import '@/styles/todo-search.css';

/** The agent of each thread row: the task whose Threads hold it, by its live name in the task list. */
export function useThreadAgentNames(rows: readonly Pick<ThreadHitRow, 'node'>[] | null): ReadonlyMap<string, string> {
  const tasks = useTasksContextSafe()?.tasks;
  return useMemo(() => {
    const nodes = new Set((rows ?? []).map((r) => r.node));
    const out = new Map<string, string>();
    for (const t of tasks ?? []) if (nodes.has(t.id)) out.set(t.id, orgDisplayTitle(t));
    return out;
  }, [rows, tasks]);
}

/**
 * The thread request failed, said in place with a Retry: Home's Threads filter and the phone's
 * Threads group. Only Home has a Threads filter to turn off, so only its hint offers that.
 */
export function ThreadSearchFailed({ canTurnOff = false, onRetry }: { canTurnOff?: boolean; onRetry?: () => void }) {
  return (
    <UnavailableState
      testId="thread-search-failed"
      title="Thread search did not answer"
      hint={canTurnOff ? 'Try again, or turn Threads off to see tasks.' : 'Try again.'}
      onRetry={onRetry}
    />
  );
}

/**
 * The quiet last line under a full list of thread hits when the search found more than it shows
 * (the count above says "20+"): Home's Threads filter and the phone's Threads group.
 */
export function ThreadSearchMore({ shown }: { shown: number }) {
  return <div className="thread-search-more" data-testid="thread-search-more">{`Showing the first ${shown} threads. Add words to narrow the search.`}</div>;
}

/**
 * Where a hit's thread stands, only as far as the page knows it: its card's badge where the page
 * draws the thread's card too (`states`: an agent's Threads view), else the thread's own Closed (the
 * thread record's flag the hit carries: all Home and the phone know), else nothing. Never the matched
 * request's Done: the thread may still be open (2026-12-09 review). A wrong state is worse than none.
 */
export function threadHitBadge(row: ThreadHitRow, states?: ReadonlyMap<string, ThreadBadge>): ThreadBadge | undefined {
  const card = states?.get(threadHitKey(row));
  if (card) return card;
  const word = threadStateWord(row);
  return word ? { group: 'done', label: word, dot: GROUP_DOT.done } : undefined;
}

export function ThreadSearchRows({ rows, more = false, query, failed = false, onRetry, onOpen, onClearSearch, states }: {
  rows: readonly ThreadHitRow[] | null;
  /** More threads match than `rows` holds: a last line says the list shows the first ones. */
  more?: boolean;
  query: string;
  /** The thread request failed: said here with a Retry, never left on "Searching threads". */
  failed?: boolean;
  onRetry?: () => void;
  /** A row's click; left out, the thread opens where it is kept (open-thread.ts), as on Home. */
  onOpen?: (row: ThreadHitRow) => void;
  /** An agent's own Threads view (ThreadsViewSearch.tsx): no Threads filter to turn off, and its
   *  empty answer offers Clear search instead. */
  onClearSearch?: () => void;
  /** Where each thread stands as its card says it (threadHitKey to its badge): a screen that draws
   *  the thread's card too (an agent's Threads view). Left out, or a thread not in it: threadHitBadge. */
  states?: ReadonlyMap<string, ThreadBadge>;
}) {
  const openThread = useOpenThread();
  const agentName = useThreadAgentNames(rows);
  const inView = !!onClearSearch;

  if (failed && rows === null) {
    return <ThreadSearchFailed canTurnOff={!inView} onRetry={onRetry} />;
  }
  if (rows === null) return <LoadingState testId="thread-search-pending" title="Searching threads…" />;
  if (rows.length === 0) {
    return inView
      ? <EmptyState testId="thread-search-empty" title={<>No threads match &lsquo;{query.trim()}&rsquo;</>} action={{ label: 'Clear search', onClick: onClearSearch, testId: 'thread-search-clear' }} />
      : <EmptyState testId="thread-search-empty" title={<>No threads match &lsquo;{query.trim()}&rsquo;</>} hint="Try other words, or turn Threads off to see tasks." />;
  }
  const words = matchWordsOf(query);
  return (
    <div className="todo-search-results" data-testid="thread-search-results">
      {rows.map((r) => {
        const { where } = threadMetaParts(r, agentName.get(r.node));
        const state = threadHitBadge(r, states);
        const snippet = plainSnippet(r.snippet);
        const open = () => (onOpen ? onOpen(r) : openThread(r.node, r.threadId, undefined, r.req !== undefined ? { no: r.req } : {}));
        return (
          <div
            key={threadHitKey(r)}
            className="todo-panel-item thread-search-row"
            role="button"
            tabIndex={0}
            data-peek-row=""
            data-thread-hit={r.threadId}
            data-node={r.node}
            onClick={open}
            // A button's keys: Enter and Space open it (Space would scroll the hits).
            onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); open(); } }}
          >
            <span className="todo-row-pill" aria-hidden="true" />
            <div className="todo-item-content">
              <span className="todo-item-title wn-title" data-thread-hit-title=""><HighlightedTitle text={r.title} query={query} tokens={words} /></span>
              {(where || state) && (
                <div className="todo-search-meta-row">
                  {where && <span className="todo-search-context-pill">{where}</span>}
                  {where && state && <span className="todo-search-context-pill thread-search-sep" aria-hidden="true">{THREAD_META_SEP}</span>}
                  {state && <span className="todo-search-context-pill thread-search-state"><ThreadState badge={state} signal /></span>}
                </div>
              )}
              {snippet && <div className="thread-search-snippet"><HighlightedTitle text={snippet} query={query} tokens={words} /></div>}
            </div>
          </div>
        );
      })}
      {more && <ThreadSearchMore shown={rows.length} />}
    </div>
  );
}
