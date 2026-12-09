/**
 * The Home task panel's thread hits (experiment threads_search), drawn while its Threads filter is
 * on: one row per thread in the search rows' own look (styles/todo-search.css), its title, then
 * `#n · <agent>` and a quiet Closed or Done, then the words that matched. A click opens the thread
 * where threads open from every link (components/org/open-thread.ts): the agent's Threads, the
 * thread scrolled to and marked. That opener takes a thread, not a request, so the click lands on
 * the thread, not on the request inside it.
 */
import { useMemo } from 'react';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { useOpenThread } from '@/components/org/open-thread';
import { useTasksContextSafe } from '@/contexts/TasksContext';
import { plainSnippet } from '@/utils/plain-snippet';
import { threadStateWord, type ThreadHitRow } from './thread-search-hits';

export function ThreadSearchRows({ rows, query }: { rows: readonly ThreadHitRow[] | null; query: string }) {
  const openThread = useOpenThread();
  const tasks = useTasksContextSafe()?.tasks;
  // The agent is the task whose Threads hold the thread: its live name from the task list.
  const agentName = useMemo(() => {
    const nodes = new Set((rows ?? []).map((r) => r.node));
    const out = new Map<string, string>();
    for (const t of tasks ?? []) if (nodes.has(t.id)) out.set(t.id, orgDisplayTitle(t));
    return out;
  }, [rows, tasks]);

  if (rows === null) return <LoadingState testId="thread-search-pending" title="Searching threads…" />;
  if (rows.length === 0) {
    return <EmptyState testId="thread-search-empty" title={<>No threads match &lsquo;{query.trim()}&rsquo;</>} hint="Try other words, or turn Threads off to see tasks." />;
  }
  return (
    <div className="todo-search-results" data-testid="thread-search-results">
      {rows.map((r) => {
        const where = [typeof r.req === 'number' ? `#${r.req}` : '', agentName.get(r.node) ?? ''].filter(Boolean).join(' · ');
        const state = threadStateWord(r);
        const snippet = plainSnippet(r.snippet);
        const open = () => openThread(r.node, r.threadId);
        return (
          <div
            key={`${r.node}/${r.threadId}`}
            className="todo-panel-item thread-search-row"
            role="button"
            tabIndex={0}
            data-peek-row=""
            data-thread-hit={r.threadId}
            data-node={r.node}
            onClick={open}
            onKeyDown={(e) => { if (e.key === 'Enter') open(); }}
          >
            <span className="todo-row-pill" aria-hidden="true" />
            <div className="todo-item-content">
              <span className="todo-item-title wn-title">{r.title}</span>
              {(where || state) && (
                <div className="todo-search-meta-row">
                  {where && <span className="todo-search-context-pill" title={where}>{where}</span>}
                  {state && <span className="todo-search-context-pill thread-search-state">{state}</span>}
                </div>
              )}
              {snippet && <div className="thread-search-snippet">{snippet}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
