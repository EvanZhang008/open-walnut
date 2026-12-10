/**
 * Search inside an agent's Threads view (experiment threads_search), in three parts every view that
 * draws the Threads list with a bar mounts (guard: tests/web/threads-view-search-guard.test.ts):
 *
 *   ThreadsSearchKey   the bar's icon key with the magnifier ("Search threads"); nothing else of the
 *                      view changes until it is pressed; pressed again it puts the focus back in a
 *                      field holding words (one stray press never loses them), and closes an empty one
 *   ThreadsSearchRow   under the bar while open: the one search field (SearchField, as Home's) across
 *                      its line, and under it the hits' head line: what was found in Home's words
 *                      ("3 threads"), a scope cut said plainly, and the family's on/off key All
 *                      agents (as Home's Threads key). It opens at its full height, so nothing above
 *                      the list moves while he types; on a phone it takes the bar's own row
 *   ThreadsSearchHost  around the view's scroller: while the field holds words the hits cover the
 *                      list in Home's row look (ThreadSearchRows), the list kept as it was beneath
 *
 * State and request: useThreadsViewSearch.ts. Esc, or the clear key, on an empty field closes it and
 * gives focus back to the key.
 */
import type { KeyboardEvent, ReactNode } from 'react';
import { FitButton } from '@/components/common/HeaderFit';
import { ICON_CHEVRON_LEFT, ICON_SEARCH } from '@/components/common/Icons';
import { SearchField } from '@/components/common/SearchField';
import { ThreadSearchRows } from '@/components/tasks/ThreadSearchRows';
import { foundThreadsWords } from '@/components/tasks/thread-search-hits';
import type { ThreadsViewSearch } from './useThreadsViewSearch';
import '@/styles/threads-view-search.css';

/** The bar's key. `className`: the variant of the keys beside it (the Org rail's are small and quiet). */
export function ThreadsSearchKey({ search, className }: { search: ThreadsViewSearch; className?: string }) {
  if (!search.on) return null;
  return (
    <FitButton iconOnly keep icon={ICON_SEARCH} label="Search threads" className={`threads-search-key${className ? ` ${className}` : ''}`}
      ref={search.keyRef} aria-expanded={search.open} data-testid="threads-search-key"
      onClick={() => pressSearchKey(search)} />
  );
}

/** The magnifier pressed: opens the field; open, it puts the focus back in it while it holds words, and closes it empty. */
export function pressSearchKey(search: Pick<ThreadsViewSearch, 'open' | 'query' | 'fieldRef' | 'openField' | 'close'>): void {
  if (!search.open) search.openField();
  else if (search.query.trim()) search.fieldRef.current?.focus({ preventScroll: true });
  else search.close();
}

export function ThreadsSearchRow({ search }: { search: ThreadsViewSearch }) {
  if (!search.on || !search.open) return null;
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (search.query) search.setQuery('');
    else search.close();
  };
  // No count for no hits: the empty state under the field already says so.
  const count = search.query.trim() && search.answer?.rows.length ? foundThreadsWords(search.answer.rows.length, search.answer.more) : '';
  return (
    <div className="threads-search-row" data-testid="threads-search-row">
      <SearchField small fieldClassName="threads-search-field" data-no-draft="search"
        ref={search.fieldRef}
        type="search"
        enterKeyHint="search"
        placeholder={search.allAgents ? "Search every agent's threads" : 'Search these threads'}
        aria-label="Search threads"
        autoComplete="off"
        spellCheck={false}
        value={search.query}
        setText={search.setQuery}
        onKeyDown={onKeyDown}
        busy={search.busy}
        showClear
        clearLabel={search.query ? 'Clear search (Esc)' : 'Close search (Esc)'}
        clearTestId="threads-search-clear"
        onClear={() => (search.query ? search.setQuery('') : search.close())}
      />
      <div className="threads-search-head" data-testid="threads-search-head">
        <span className="threads-search-count" data-testid="threads-search-count" aria-live="polite">{count}</span>
        {search.fromHit && (
          <button type="button" className="btn btn-ghost btn-sm threads-search-back" data-testid="threads-search-back" onClick={search.backToHits}>
            {ICON_CHEVRON_LEFT}<span>Results</span>
          </button>
        )}
        {/* The family's on/off key, the one Home's search row uses for Threads (FilterBar.tsx). */}
        <button type="button" className="btn btn-round" aria-pressed={search.allAgents} data-testid="threads-search-all"
          title="Search the threads of every agent" onClick={() => search.setAllAgents(!search.allAgents)}>
          <span>All agents</span>
        </button>
      </div>
      {search.scopeNote && <div className="threads-search-note" data-testid="threads-search-note">{search.scopeNote}</div>}
    </div>
  );
}

/** Wraps the view's own scroller (its first child); the hits cover it while the field holds words.
 *  With the experiment off it is not there at all: the view's scroller sits where it always did. */
export function ThreadsSearchHost({ search, children }: { search: ThreadsViewSearch; children: ReactNode }) {
  if (!search.on) return <>{children}</>;
  return (
    <div className="threads-search-host" ref={search.hostRef}>
      {children}
      {search.showHits && (
        <div className="threads-search-layer" data-testid="threads-search-layer">
          <ThreadSearchRows rows={search.answer?.rows ?? null} more={search.answer?.more ?? false} query={search.answerQuery}
            failed={search.failed} onRetry={search.retry} onOpen={search.openHit} onClearSearch={() => search.setQuery('')} states={search.states} />
        </div>
      )}
    </div>
  );
}
