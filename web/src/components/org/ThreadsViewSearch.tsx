/**
 * Search inside an agent's Threads view (experiment threads_search), in three parts every view that
 * draws the Threads list with a bar mounts (guard: tests/web/threads-view-search-guard.test.ts):
 *
 *   ThreadsSearchRow   the one search field (SearchField, as Home's) across its line. Off a phone
 *                      layout it always shows, one line under the view's bar, and never takes the
 *                      focus by itself (2026-12-16, the user: "the search bar should always show at
 *                      the top"). With the
 *                      hits the head line is under it: what was found in Home's words ("3 threads",
 *                      "5 threads, 2 in other agents"), a scope cut said plainly, and the family's
 *                      on/off key All agents (as Home's Threads key). On a phone it opens from the
 *                      key, at its full height, and takes the bar's own row (`is-phone`: the bar
 *                      gives way to that field alone, never to the always-shown one in a narrow
 *                      window that is no phone)
 *   ThreadsSearchKey   a phone's way to the field: the bar's icon key with the magnifier ("Search
 *                      threads"); pressed again it puts the focus back in a field holding words (one
 *                      stray press never loses them), and closes an empty one. Not drawn where the
 *                      field always shows
 *   ThreadsSearchHost  around the view's scroller: while the field holds words the hits cover the
 *                      list, which is kept as it was beneath. Where the cards list draws, they
 *                      cover it once the first answer came (till then the list stays his, and the
 *                      field's ring says a request runs); each hit this view holds is its real
 *                      thread card, in the answer's order, the searched words marked on it
 *                      (threads-found.tsx, drawn by the list into this layer's slot), and another
 *                      agent's hit is a row under "Other agents". On the new screen
 *                      (threads_request_view) every hit is a row in Home's look (ThreadSearchRows)
 *
 * State and request: useThreadsViewSearch.ts. Esc clears the words; on an empty field it leaves the
 * field (off a phone), or closes it and gives focus back to the key (on a phone).
 */
import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { FitButton } from '@/components/common/HeaderFit';
import { ICON_CHEVRON_LEFT, ICON_SEARCH } from '@/components/common/Icons';
import { SearchField } from '@/components/common/SearchField';
import { useCutListFade } from '@/hooks/useMoreBelow';
import { ThreadSearchMore, ThreadSearchRows } from '@/components/tasks/ThreadSearchRows';
import { ThreadsFoundContext, type ThreadsFoundSlot } from './threads-found';
import type { ThreadsViewSearch } from './useThreadsViewSearch';
import '@/styles/threads-view-search.css';

/** A phone's key in the bar. `className`: the variant of the keys beside it (the Org rail's are small and quiet). */
export function ThreadsSearchKey({ search, className }: { search: ThreadsViewSearch; className?: string }) {
  if (!search.on || search.always) return null;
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
  /** Esc, or the clear key, on a field with no words: nothing to close where it always shows. */
  const leave = (field: HTMLInputElement | null) => (search.always ? field?.blur() : search.close());
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (search.query) search.setQuery('');
    else leave(e.currentTarget);
  };
  // The always-shown field is one line; the hits' head line comes with the hits (`search.head`). A
  // phone's opens at its full height, so nothing above the list moves while he types.
  const { head } = search;
  return (
    // `is-phone`: the field the phone's key opened, which takes the bar's row (threads-view-search.css).
    <div className={search.always ? 'threads-search-row' : 'threads-search-row is-phone'} data-testid="threads-search-row">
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
        // Where the field always shows, its clear key comes with the words (an empty one closes nothing).
        showClear={!search.always}
        clearLabel={search.query ? 'Clear search (Esc)' : 'Close search (Esc)'}
        clearTestId="threads-search-clear"
        onClear={() => (search.query ? search.setQuery('') : leave(search.fieldRef.current))}
      />
      {head && (
        <div className="threads-search-head" data-testid="threads-search-head">
          {/* No count for no hits: the empty state under the field already says so. */}
          <span className="threads-search-count" data-testid="threads-search-count" aria-live="polite">{search.countLine}</span>
          {search.fromHit && (
            <button type="button" className="btn btn-ghost btn-sm threads-search-back" data-testid="threads-search-back" onClick={search.backToHits}>
              <span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>Results
            </button>
          )}
          {/* The family's on/off key, the one Home's search row uses for Threads (FilterBar.tsx). */}
          <button type="button" className="btn btn-round" aria-pressed={search.allAgents} data-testid="threads-search-all"
            title="Search the threads of every agent" onClick={() => search.setAllAgents(!search.allAgents)}>
            <span>All agents</span>
          </button>
        </div>
      )}
      {head && search.scopeNote && <div className="threads-search-note" data-testid="threads-search-note">{search.scopeNote}</div>}
    </div>
  );
}

/** Wraps the view's own scroller (its first child); the hits cover it while the field holds words.
 *  With the experiment off it is not there at all: the view's scroller sits where it always did.
 *  `cut`: the pane's height cuts the hits as it cuts the list under them (the Org rail above a chat):
 *  their foot fades while hits are below it (useCutListFade). */
export function ThreadsSearchHost({ search, children, cut = false }: { search: ThreadsViewSearch; children: ReactNode; cut?: boolean }) {
  /** Where the list draws its found cards: the layer's slot, while it shows cards. */
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const cards = search.on && search.showHits ? search.found?.cards ?? null : null;
  const query = cards ? search.answerQuery : '';
  // The same value across keystrokes (an answer's hits and its words): typing draws the field, never the list.
  const found = useMemo<ThreadsFoundSlot>(() => ({ slot, rows: cards, query }), [slot, cards, query]);
  if (!search.on) return <>{children}</>;
  return (
    <div className={`threads-search-host${search.showHits ? ' is-covered' : ''}`} ref={search.hostRef}>
      <ThreadsFoundContext.Provider value={found}>{children}</ThreadsFoundContext.Provider>
      {search.showHits && (search.asCards ? <FoundLayer search={search} slotRef={setSlot} cut={cut} /> : <RowsLayer search={search} cut={cut} />)}
    </div>
  );
}

/** The hits as rows, over the view's own list. */
function RowsLayer({ search, cut }: { search: ThreadsViewSearch; cut: boolean }) {
  const fade = useCutListFade<HTMLDivElement>(cut);
  return (
    <div ref={fade.ref} className="threads-search-layer" data-testid="threads-search-layer" {...fade.more}>
      <ThreadSearchRows rows={search.answer?.rows ?? null} more={search.answer?.more ?? false} query={search.answerQuery}
        failed={search.failed} onRetry={search.retry} onOpen={search.openHit} onClearSearch={() => search.setQuery('')} states={search.states} />
    </div>
  );
}

/**
 * The hits where the cards list draws: this view's own as their thread cards (the list draws them
 * into the slot, threads-found.tsx), then other agents' as rows that open where they are kept.
 * Pending, failed and no match are the rows' own states.
 */
function FoundLayer({ search, slotRef, cut }: { search: ThreadsViewSearch; slotRef: (el: HTMLElement | null) => void; cut: boolean }) {
  const { found } = search;
  const clear = () => search.setQuery('');
  const fade = useCutListFade<HTMLDivElement>(cut);
  return (
    <div ref={fade.ref} className="threads-search-layer is-cards" data-testid="threads-search-layer" {...fade.more}>
      {!found || !search.count ? (
        <div className="threads-found-rows">
          <ThreadSearchRows rows={found ? [] : null} query={search.answerQuery} failed={search.failed} onRetry={search.retry} onClearSearch={clear} />
        </div>
      ) : (<>
        {/* The list's own root class: the found cards take the list's room and gaps (org-threads.css). */}
        {found.cards.length > 0 && <div className="org-threads threads-found" data-testid="threads-found" ref={slotRef} />}
        {found.others.length > 0 && (
          <div className="threads-found-rows" data-testid="threads-found-others">
            <h3 className="org-thread-group-head">Other agents</h3>
            <ThreadSearchRows rows={found.others} query={search.answerQuery} onOpen={search.openHit} onClearSearch={clear} />
          </div>
        )}
        {search.more && <div className="threads-found-rows"><ThreadSearchMore shown={search.count} /></div>}
      </>)}
    </div>
  );
}
