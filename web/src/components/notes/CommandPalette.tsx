/**
 * Cmd+K global front door for notes (§4.3 / §9.3, P0).
 *
 * A centered overlay (React portal to document.body) mounted from NotesPage
 * with a global keydown listener. It is the single component for:
 *   - Jump to note    — fuzzy subsequence match over GET /list (recents on empty)
 *   - Quick-capture   — ↵ creates a note titled by the query; ⌘↵ creates a
 *                       focused empty/untitled note (0 required decisions)
 *   - Hybrid search   — string + semantic in ONE deduped, labeled list
 *                       (● exact / ◐ both / ○ semantic; exact never below
 *                       semantic; matched span highlighted). The BE already
 *                       dedupes + ranks; we render its order verbatim.
 *
 * Scope caveat (reported in sharedFileTouches): mounted on NotesPage, so the
 * Cmd+K shortcut is active only while the /notes route is mounted. App-wide
 * Cmd+K would require editing MainPage/App.tsx (forbidden), so it is not done.
 *
 * Keyboard contract: ↑/↓ move · ↵ open/run · ⌘↵ create blank · Esc close.
 * Closing mid-capture with typed text asks "discard?" — never silently drops.
 */

import { useState, useEffect, useRef, useCallback, useMemo, type ReactNode } from 'react';
import { stableHtml } from '@/hooks/useStableHtml';
import { createPortal } from 'react-dom';
import { searchNotesHybrid } from '@/api/notes-v2';
import { listNoAnswer, mayOfferNew } from './wiki-link/resolve-wiki-link';
import { useFollowWikiLink } from './wiki-link/useFollowWikiLink';
import { notesListCorpus, renewListAfterScan, useNotesListCorpus } from '@/stores/notes-corpus-store';
import type { NoteListItem, SearchResult, MatchType } from '@/api/notes-v2';
import { askUntilAnswered, type NotesNoAnswer } from '@/api/notes-index-state';
import { NotesNoAnswerRow } from './NotesNoAnswerRow';
import { renderNoteSnippet } from './notes-markdown';
import { HighlightedTitle } from '@/components/common/HighlightedText';
import { jumpNeedles, findQueries } from './jump-target';
import { noteHitLabel, type NoteHitLabel } from '../../../../src/core/note-hit-label';
import { log } from '@/utils/log';
import { MicInput } from '@/components/common/BoxMic';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { EmptyState } from '@/components/common/EmptyState';
import { KeyHints } from '@/components/common/KeyHints';
import '@/styles/pick-and-nav.css';
import { ICON_PAPERCLIP, ICON_PHASE_IN_PROGRESS, ICON_PHASE_TODO, ICON_STATE_DOT } from '@/components/common/Icons';

interface CommandPaletteProps {
  /**
   * Navigate to a note path (SPA — never page.goto). `opts.scrollToText` is set
   * for search hits so the editor jumps to the matched span, not the note top.
   */
  onNavigate: (path: string, opts?: { scrollToText?: string | string[]; findQueries?: string[] }) => void;
  /**
   * Create (and open) a new note. `title` empty = a blank/untitled note with 0
   * required decisions (⌘↵ quick-capture). Returns the created path so the
   * palette can navigate to it.
   */
  onCreate: (title: string) => void;
  /**
   * Preview a binary attachment hit (matchType 'attachment'). Attachments must
   * NOT go through onNavigate — the note loader force-appends .md and 404s.
   */
  onPreviewAttachment?: (path: string, opts?: { findQueries?: string[] }) => void;
}

/** A unified palette row — either a jump-to-note target or a hybrid search hit. */
interface PaletteRow {
  kind: 'note' | 'search' | 'create' | 'create-blank';
  path?: string;
  /** Create rows: the query to capture. Note rows: what noteHitLabel says (file name first). */
  title: string;
  /** Note rows: the label every notes search surface shares (src/core/note-hit-label.ts). */
  label?: NoteHitLabel;
  snippetHtml?: string;
  /** Raw BE snippet (with literal <mark> tags) — source of the jump-to-match text. */
  snippetRaw?: string;
  /** Matched section heading — an exact jump anchor. */
  headingMatch?: string;
  matchType?: MatchType;
}

const SEARCH_DEBOUNCE_MS = 120;
const RECENTS_KEY = 'open-walnut-notes-recents';
const MAX_RECENTS = 8;

/** A jump row for one note of the vault list. */
function noteRow(n: NoteListItem): PaletteRow {
  return { kind: 'note', path: n.path, title: n.title || n.name, label: noteHitLabel({ path: n.path, title: n.title || n.name }) };
}

/** Vault-relative path → display basename without the .md extension. */
function basenameNoExt(p: string): string {
  const base = p.split('/').pop() ?? p;
  return base.replace(/\.md$/, '');
}

/** Subsequence fuzzy match (every char of q appears in order). Lower = better. */
function fuzzyScore(q: string, text: string): number | null {
  if (!q) return 0;
  let ti = 0;
  let score = 0;
  let last = -1;
  for (const qc of q) {
    let found = -1;
    for (let i = ti; i < text.length; i++) {
      if (text[i] === qc) { found = i; break; }
    }
    if (found === -1) return null;
    if (last >= 0) score += found - last - 1;
    score += found;
    last = found;
    ti = found + 1;
  }
  return score;
}

/** Plain-language badge + glyph for a hybrid match type (§9.2 trust legend). */
function matchBadge(t: MatchType | undefined): { glyph: ReactNode; label: string; cls: string; accent?: boolean } | null {
  if (t === 'exact') return { glyph: ICON_STATE_DOT, label: 'exact match', cls: 'exact', accent: true };
  if (t === 'both') return { glyph: ICON_PHASE_IN_PROGRESS, label: 'exact + related', cls: 'both', accent: true };
  if (t === 'semantic') return { glyph: ICON_PHASE_TODO, label: 'related', cls: 'semantic' };
  if (t === 'attachment') return { glyph: ICON_PAPERCLIP, label: 'in attachment', cls: 'attachment' };   // an OCR or PDF text hit
  return null;
}

export function readRecents(): string[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}

/** Record a visited note path at the head of the recents list (deduped). */
export function pushRecent(path: string): void {
  try {
    const next = [path, ...readRecents().filter((p) => p !== path)].slice(0, MAX_RECENTS);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch { /* ignore quota / disabled storage */ }
}

export function CommandPalette({ onNavigate, onCreate, onPreviewAttachment }: CommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const list = useNotesListCorpus(open);
  const { notes } = list;
  const [results, setResults] = useState<SearchResult[]>([]);
  // Server-tokenized query words for token-wise title highlighting.
  const [resultTokens, setResultTokens] = useState<string[]>([]);
  const [degraded, setDegraded] = useState(false);
  /** This replica's copy leaves notes out: the server's sentence, shown above the results. */
  const [partial, setPartial] = useState<string | null>(null);
  /** Why the search has no answer, said in place of "no notes match". */
  const [noAnswer, setNoAnswer] = useState<NotesNoAnswer | null>(null);
  const [searching, setSearching] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const composingRef = useRef(false);

  // ── Global Cmd/Ctrl+K to toggle the palette (§4.3 mount contract) ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Load the note list when opening (fresh — may include newly-created notes).
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setResults([]);
    setNoAnswer(null);
    setSelectedIdx(0);
    if (notesListCorpus.get()) notesListCorpus.scheduleRefresh(0);
    const t = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(t);
  }, [open]);

  // ── Debounced hybrid search ──
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    abortRef.current?.abort();
    if (!q) { setResults([]); setNoAnswer(null); setDegraded(false); setSearching(false); return; }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setSearching(true);
    // ALWAYS string mode: this is a jump-to-note palette (like Notion's Cmd+K),
    // where instant feedback matters more than semantic recall. The semantic leg
    // computes a query embedding (~2s warm, can hang on cold start), which made
    // the palette feel broken — "Searching…" that never settled. String search
    // is sub-30ms over the FTS index and, with prefix-matched tokens, already
    // finds the note ("work datapoint" → "Work … Datapoints"). Full hybrid still
    // backs the /notes full-text search page where recall beats latency.
    const mode = 'string' as const;
    const t = setTimeout(() => {
      askUntilAnswered(() => searchNotesHybrid(q, { mode, limit: 20, signal: ctrl.signal }), {
        signal: ctrl.signal,
        onNoAnswer: (why, err) => {
          if (why !== 'indexing') log.warn('notes', 'Cmd+K hybrid search failed', { error: err instanceof Error ? err.message : String(err) });
          setResults([]);
          setNoAnswer(why);
          setSearching(false);
        },
      })
        .then((res) => {
          if (ctrl.signal.aborted) return;
          setNoAnswer(null);
          setResults(res.results);
          setResultTokens(res.queryTokens ?? []);
          setDegraded(res.degraded === 'semantic-unavailable');
          setPartial(res.partial?.message ?? null);
        })
        .catch(() => { /* other words, or closed */ })
        .finally(() => { if (!ctrl.signal.aborted) setSearching(false); });
    }, SEARCH_DEBOUNCE_MS);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [query, open]);

  // Whether the words may name a new note: no note has them as its title or its file's name.
  const mayMake = useMemo(() => mayOfferNew(query, list), [query, list]);

  // ── Build the unified row list (jump on empty, hybrid + capture on query) ──
  const rows = useMemo<PaletteRow[]>(() => {
    const q = query.trim();
    if (!q) {
      // Empty: recents first, then a blank-capture affordance.
      const recents = readRecents();
      const byPath = new Map(notes.map((n) => [n.path, n]));
      const recentRows: PaletteRow[] = recents
        .map((p) => byPath.get(p))
        .filter((n): n is NoteListItem => !!n)
        .map((n) => noteRow(n));
      const recentPaths = new Set(recentRows.map((r) => r.path));
      const rest: PaletteRow[] = notes
        .filter((n) => !recentPaths.has(n.path))
        .slice(0, 12)
        .map((n) => noteRow(n));
      return [...recentRows, ...rest];
    }

    // With a query: hybrid search results (BE order preserved) + capture rows.
    // `results` deliberately keeps the PREVIOUS query's hits during a refetch
    // (the search effect only overwrites on response), so typing never collapses
    // the list mid-fetch.
    const searchRows: PaletteRow[] = results.map((r) => ({
      kind: 'search' as const,
      path: r.path,
      title: r.title || r.name || basenameNoExt(r.path),
      label: noteHitLabel(r),
      snippetHtml: r.snippet ? renderNoteSnippet(r.snippet) : undefined,
      snippetRaw: r.snippet,
      headingMatch: r.headingMatch,
      matchType: r.matchType,
    }));
    // Capture row only once the search has settled OR below existing results —
    // never as a lone "Create note" flash while the first fetch is in flight, nor when the search has
    // no answer (the notes are being indexed, could not be, or nothing came back): the note may be there.
    const showCreate = mayMake && !noAnswer && (!searching || results.length > 0);
    const captureRows: PaletteRow[] = showCreate
      ? [{ kind: 'create' as const, title: q }]
      : [];
    return [...searchRows, ...captureRows];
  }, [query, notes, mayMake, results, searching, noAnswer]);

  // Reset selection when the row set changes.
  useEffect(() => { setSelectedIdx(0); }, [rows.length, query]);

  // Keep the active row visible.
  useEffect(() => {
    const item = listRef.current?.children[selectedIdx] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx]);

  const close = useCallback(() => {
    // Esc always closes immediately — a search palette never traps the user
    // behind a confirm dialog (Notion-style). Typed text is transient, not a
    // document edit, so there's nothing to "lose".
    setOpen(false);
    setQuery('');
  }, []);

  // Make a note named by the words, as a link to it is followed: a note that has the name after all
  // (it came while the server was down) is opened instead. Until that is known the words stay here.
  const makeOrOpen = useFollowWikiLink({
    list,
    navigate: (path, opts) => {
      if (opts?.mayCreate) onCreate(path.replace(/\.md$/, ''));
      else { pushRecent(path); onNavigate(path); }
      close();
    },
    onAmbiguous: (_name, candidates) => { onNavigate(candidates[0]!.path); close(); },
    onUnknown: renewListAfterScan,
  });

  const runRow = useCallback((row: PaletteRow | undefined) => {
    if (!row) return;
    if (row.kind === 'create') { makeOrOpen(row.title); return; }
    if (row.kind === 'create-blank') {
      onCreate('');
    } else if (row.path) {
      // Attachment hits (OCR/PDF text) open in the PREVIEW pane, never the note
      // loader (which .md-suffixes the path → 404 tab), and never enter recents.
      if (row.matchType === 'attachment' && onPreviewAttachment) {
        onPreviewAttachment(row.path, { findQueries: findQueries({ snippet: row.snippetRaw, query }) });
      } else {
        pushRecent(row.path);
        // Search hits jump to the matched region (ordered candidates: snippet
        // context window → first mark → heading → raw query).
        const scrollToText = row.kind === 'search'
          ? jumpNeedles({ snippet: row.snippetRaw, headingMatch: row.headingMatch, query })
          : [];
        onNavigate(row.path, scrollToText.length
          ? { scrollToText, findQueries: findQueries({ snippet: row.snippetRaw, query }) }
          : undefined);
      }
    }
    setOpen(false);
    setQuery('');
  }, [makeOrOpen, onCreate, onNavigate, onPreviewAttachment, query]);

  const onInputKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (composingRef.current || e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
    // ⌘↵ / Ctrl+↵ — quick-capture a blank/untitled note (0 required decisions).
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onCreate('');
      setOpen(false);
      setQuery('');
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      // ↵ with a query and no rows → create a note titled by the query — but only
      // once the search has SETTLED. Mid-fetch with nothing visible, Enter is a
      // no-op (results may be about to land; don't create a note by surprise), and so it is when the
      // search has no answer: the note may be there.
      if (rows.length === 0) {
        if (!searching && !noAnswer && mayMake) runRow({ kind: 'create', title: query.trim() });
        return;
      }
      runRow(rows[selectedIdx]);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(i + 1, Math.max(0, rows.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(i - 1, 0));
    }
  }, [rows, selectedIdx, query, searching, noAnswer, mayMake, close, runRow, onCreate]);

  if (!open) return null;

  const q = query.trim();
  const showHint = q.length > 0;
  // With no hit either, a list that cannot say "no such note" is said in place of "no notes match".
  const why = q ? noAnswer ?? (rows.length === 0 && !searching ? listNoAnswer(list) : null) : null;

  return createPortal(
    <div className="notes-cmdk-overlay wn-scrim" onMouseDown={close} role="dialog" aria-modal="true" aria-label="Notes command palette">
      <PaletteModal onClose={close} />
      <div className="notes-cmdk wn-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="notes-cmdk-input-row">
          <span className="notes-cmdk-glyph wn-keyboard-only" aria-hidden>{'⌘K'}</span>
          <MicInput fieldClassName="mic-field-grow" data-no-draft="picker"
            ref={inputRef}
            className="notes-cmdk-input"
            type="text"
            value={query}
            placeholder="Jump to a note, or type to search…"
            autoComplete="off"
            spellCheck={false}
            setText={setQuery}
            onKeyDown={onInputKeyDown}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
          />
          {searching && <span className="wn-spinner" aria-hidden />}
        </div>

        {degraded && (
          <div className="notes-cmdk-degraded">Semantic search unavailable — showing exact matches only.</div>
        )}
        {partial && q && (
          <div className="notes-cmdk-degraded" data-testid="notes-cmdk-partial">{partial}</div>
        )}

        <div className="notes-cmdk-list" ref={listRef}>
          {why && <NotesNoAnswerRow why={why} />}
          {rows.length === 0 && !searching && !why && (
            q
              ? <EmptyState size="row" title={<>No notes match “{q}”</>} hint={<>Press <kbd className="wn-key">↵</kbd> to create <strong>{q}</strong>.</>} />
              : <EmptyState size="row" title="No notes yet" hint={<span className="wn-keyboard-only">Press <kbd className="wn-key">⌘↵</kbd> for a blank note.</span>} />
          )}
          {/* First fetch in flight with nothing to keep showing — subtle hint
              instead of a lone "Create note" row flashing on every keystroke. */}
          {rows.length === 0 && searching && !noAnswer && (
            <div className="notes-cmdk-searching" role="status">Searching…</div>
          )}
          {rows.map((row, i) => {
            const badge = matchBadge(row.matchType);
            const isCreate = row.kind === 'create' || row.kind === 'create-blank';
            return (
              <div
                key={row.kind === 'create' ? `__create__${row.title}` : (row.path ?? `r-${i}`)}
                className={`notes-cmdk-item wn-pick-row ${isCreate ? 'notes-cmdk-create' : ''}`}
                data-active={i === selectedIdx ? 'true' : undefined}
                onMouseEnter={() => setSelectedIdx(i)}
                onMouseDown={(e) => { e.preventDefault(); runRow(row); }}
              >
                {isCreate ? (
                  <span className="notes-cmdk-create-label">Create note <strong>{row.title}</strong></span>
                ) : (
                  <>
                    <div className="notes-cmdk-item-head">
                      {badge && (
                        <span className={`badge${badge.accent ? ' badge-accent' : ''} notes-cmdk-badge`} data-match={badge.cls} title={badge.label}>
                          <span className="notes-cmdk-badge-glyph wn-text-icon" aria-hidden>{badge.glyph}</span>
                          <span className="notes-cmdk-badge-label">{badge.label}</span>
                        </span>
                      )}
                      <span className="notes-cmdk-item-title wn-title">
                        {/* The file name leads, then its folder; the note's own title follows
                            when it says something else. Server highlights snippets only —
                            names and titles get a client-side token-wise mark. */}
                        <HighlightedTitle text={row.label?.name ?? row.title} query={q} tokens={resultTokens} />
                      </span>
                      {row.label?.folder && <span className="notes-cmdk-item-path wn-meta">{row.label.folder}</span>}
                    </div>
                    {row.label?.title && (
                      <div className="notes-cmdk-item-note-title wn-title">
                        <HighlightedTitle text={row.label.title} query={q} tokens={resultTokens} />
                      </div>
                    )}
                    {row.snippetHtml && (
                      <div
                        className="notes-cmdk-item-snippet wn-model-html"
                        // Snippet HTML is BE-emitted (matched span in <mark>) and
                        // sanitized by renderNoteSnippet before reaching the DOM.
                        dangerouslySetInnerHTML={stableHtml(row.snippetHtml)}
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>

        <KeyHints className="notes-cmdk-footer" hints={showHint
          ? [['↵', 'open'], ['⌘↵', 'new blank'], ['esc', 'close']]
          : [['↑↓', 'navigate'], ['↵', 'open'], ['⌘↵', 'new blank']]} />
      </div>
    </div>,
    document.body,
  );
}

/** Mounted only while the palette is open: Escape, the shared scroll lock and nesting (useModalOverlay). */
function PaletteModal({ onClose }: { onClose: () => void }) {
  useModalOverlay(onClose);
  return null;
}
