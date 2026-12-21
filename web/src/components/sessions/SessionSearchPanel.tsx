/**
 * SessionSearchPanel — search-and-open for sessions on the home page (the ONLY
 * session surface). A compact trigger button sits at the top of the sessions
 * area; opening it shows a search input + result list. Typing queries the
 * server (`GET /api/sessions/recent?q=` — the full session list lives server-
 * side, the client never holds it), and clicking a result opens that session
 * as a home-page column.
 *
 * Keyboard: the input autofocuses on open; ArrowUp/Down move the selection,
 * Enter opens it, Escape clears the query first and closes when already empty.
 */
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { EmptyState } from '@/components/common/EmptyState';
import { searchSessions } from '@/api/sessions';
import type { SessionRecord } from '@open-walnut/core';
import { ICON_SEARCH } from '@/components/common/Icons';
import { timeAgo } from '@/utils/time';
import { log } from '@/utils/log';
import { useHostDisplayLabels } from '@/hooks/useHostDisplayLabel';
import { useLabelReader } from '@/hooks/useEntityLabels';
import { sessionRecordTitle } from '@/stores/entity-label-store';
import { MicInput } from '@/components/common/BoxMic';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { useMoreBelow } from '@/hooks/useMoreBelow';
import '@/styles/pick-and-nav.css';

interface SessionSearchPanelProps {
  open: boolean;
  onClose: () => void;
  onOpenSession: (sessionId: string) => void;
}

const DEBOUNCE_MS = 250;

/** The recent list this page last fetched: an open draws it in its first frame while it refreshes. */
let lastRecent: SessionRecord[] | null = null;
const RECENT_LIMIT = 30;

/**
 * Read the recent list once, before the finder is first opened (Home calls it at load), so even
 * the first open draws its list in its first frame instead of an empty box that grows when it lands.
 */
export function warmSessionSearch(): void {
  if (lastRecent) return;
  searchSessions('', RECENT_LIMIT)
    .then((sessions) => { if (!lastRecent) lastRecent = sessions; })
    .catch(() => { /* the finder reads it itself when it opens */ });
}

export function SessionSearchPanel({ open, onClose, onOpenSession }: SessionSearchPanelProps) {
  // A search hit is named by its owning task once the label store knows it (CEO, Quick question).
  const labels = useLabelReader();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SessionRecord[]>(() => lastRecent ?? []);
  const [loading, setLoading] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const hostName = useHostDisplayLabels();
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  // Rows past the list's foot fade it, as every capped overlay list does (overlay-family.css).
  const more = useMoreBelow(resultsRef, [open, results.length]);
  // Monotonic request id — a stale slow response must not clobber a newer one.
  const requestSeq = useRef(0);

  // Fetch (debounced). Empty query still fetches: shows the recent list.
  useEffect(() => {
    if (!open) return;
    setLoading(true);
    const seq = ++requestSeq.current;
    const t = setTimeout(() => {
      searchSessions(query, RECENT_LIMIT)
        .then((sessions) => {
          if (seq !== requestSeq.current) return;
          if (!query) lastRecent = sessions;
          setResults(sessions);
          setSelectedIdx(0);
          setLoading(false);
        })
        .catch((err) => {
          if (seq !== requestSeq.current) return;
          log.warn('session-search', 'search failed', { error: String(err) });
          setResults([]);
          setLoading(false);
        });
    }, query ? DEBOUNCE_MS : 0);
    return () => clearTimeout(t);
  }, [open, query]);

  // Autofocus + reset on open, before the frame paints: the caret is in the box in the first frame.
  useLayoutEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
      if (lastRecent) setResults(lastRecent);
      // The input is mounted by the commit this effect follows; the rAF covers one that is not yet.
      if (inputRef.current) inputRef.current.focus();
      else requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  // One layer of the overlay stack: Escape clears the query first and closes when it is empty,
  // and a press outside closes it (that press still does what it was pressed for).
  useOverlayLayer({
    open,
    refs: [panelRef],
    trapFocus: false,
    passOutsideClick: true,
    onEscape: () => {
      if (!query) return false;
      setQuery('');
      return true;
    },
    onClose,
  });

  const openResult = useCallback((sid: string) => {
    onOpenSession(sid);
    onClose();
  }, [onOpenSession, onClose]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      // Zero results: keep 0, don't let `length - 1` drive selectedIdx to -1.
      setSelectedIdx((i) => Math.min(i + 1, Math.max(results.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && results[selectedIdx]) {
      e.preventDefault();
      openResult(results[selectedIdx].claudeSessionId);
    }
  }, [results, selectedIdx, openResult]);

  if (!open) return null;

  return (
    <div className="session-search-panel wn-overlay" ref={panelRef}>
      <div className="session-search-input-row">
        <span className="session-search-icon">{ICON_SEARCH}</span>
        <MicInput fieldClassName="mic-field-grow" data-no-draft="search"
          ref={inputRef}
          type="text"
          className="session-search-input"
          placeholder="Search sessions — title, task, path, host…"
          value={query}
          setText={setQuery}
          onKeyDown={handleKeyDown}
          aria-label="Search sessions"
        />
        {/* A refresh behind a list already on screen is silent; the spinner says "wait" only when
            there is nothing to read yet or the list is for an older query. */}
        <span className="session-search-spinner-slot" aria-hidden="true">
          {loading && (results.length === 0 || query !== '') && <span className="wn-spinner todo-search-spinner" />}
        </span>
      </div>
      <div className="session-search-results" role="listbox" ref={resultsRef} data-more={more ? 'true' : undefined}>
        {!loading && results.length === 0 && (
          query
            ? <EmptyState size="row" role="presentation" title={`No sessions match ‘${query}’`} action={{ label: 'Clear search', onClick: () => setQuery('') }} />
            : <EmptyState size="row" role="presentation" title="No sessions yet" />
        )}
        {results.map((s, i) => (
          <button
            key={s.claudeSessionId}
            role="option"
            aria-selected={i === selectedIdx}
            // aria-selected is the row the arrows are on (a browse list): the shared highlight fill only.
            className="session-search-result wn-pick-row"
            data-pick="browse"
            data-active={i === selectedIdx ? 'true' : undefined}
            onClick={() => openResult(s.claudeSessionId)}
            onMouseEnter={() => setSelectedIdx(i)}
          >
            <span className={`session-search-dot status-${s.process_status}`} aria-hidden="true" />
            <span className="session-search-title wn-title">
              {labels.read(() => sessionRecordTitle(s)) || s.cwd?.split('/').pop() || s.claudeSessionId.slice(0, 8)}
            </span>
            {/* The folder's own name (the full path is the tooltip), then when: the time never
                ellipsizes away behind a long path. */}
            <span className="session-search-meta" title={s.cwd || undefined}>
              {s.host && <span className="session-search-host">{hostName(s.host)} · </span>}
              {s.cwd && <span className="session-search-folder">{s.cwd.split('/').filter(Boolean).pop()}</span>}
              {s.cwd && <span className="session-search-sep"> · </span>}
              <span className="session-search-time">{timeAgo(s.lastActiveAt)}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
