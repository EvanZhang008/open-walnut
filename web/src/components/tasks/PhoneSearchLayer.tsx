/**
 * The phone's search (spec 4.7 Search, C76). Focusing the home search box opens
 * this full-screen layer (`search`, a history entry): one 16 px search field
 * under the bar, `Cancel` in the bar's right slot (the only way out: no Back
 * beside it, N26), and the results of the
 * existing search APIs grouped as Tasks / Threads / Sessions / Notes (rows 48 px; Threads only
 * with the experiment threads_search, one row per request, opening the thread where it is kept). A
 * session result opens its own layer above this one, so Back comes back to the
 * results; a task opens on Home as every task reference does (useOpenTask); a
 * note opens the Notes page. It stands in for the
 * desktop's Cmd+Shift+O session finder, which a phone has no way to reach.
 */
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { apiGet } from '@/api/client';
import { searchNotesHybrid, type SearchResult as NoteHit } from '@/api/notes-v2';
import { askUntilAnswered, type NotesNoAnswer } from '@/api/notes-index-state';
import { NotesNoAnswerRow } from '@/components/notes/NotesNoAnswerRow';
import { noteHitLabel } from '../../../../src/core/note-hit-label';
import { usePhoneOverlay } from '@/hooks/usePhoneOverlayHistory';
import { log } from '@/utils/log';
import { LinkAnswer, tasksInAnswer } from '@/components/artifacts/LinkAnswer';
import { mentionsOf, type LinkSearchAnswer } from '@/hooks/useTaskSearch';
import { useOpenTask } from '@/hooks/useOpenTask';
import { SearchField } from '@/components/common/SearchField';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useOpenThread } from '@/components/org/open-thread';
import { threadMetaLine, type ServerThreadRef, type ThreadHitRow } from './thread-search-hits';
import { searchThreadRows } from '@/api/thread-search';
import { queryTerms, serverRowShowsQuery } from './search-relevance';
import type { LinkFound } from '../../../../src/core/link-tags';
import { ThreadSearchFailed, ThreadSearchMore, useThreadAgentNames } from './ThreadSearchRows';
import { plainSnippet } from '@/utils/plain-snippet';
import { dropFocus } from '@/utils/composer-caret-keep';

const DEBOUNCE_MS = 250;
const TIMEOUT_MS = 10_000;

export interface ServerHit {
  type: 'task' | 'session' | 'memory' | 'thread';
  title: string;
  snippet?: string;
  taskId?: string;
  sessionId?: string;
  isAutoExpanded?: boolean;
  /** A thread row (src/core/search/thread-docs.ts ThreadHit). */
  thread?: ServerThreadRef;
}

export interface SearchGroups {
  tasks: { taskId: string; title: string; snippet?: string }[];
  /** One row per thread (its best request), drawn with the Home panel's second line (threadMetaLine). */
  threads: ThreadHitRow[];
  sessions: { sessionId: string; taskId?: string; title: string; snippet?: string }[];
  /** `title` is the note's file name; `meta` its folder and, when it differs, its own title. */
  notes: { path: string; title: string; meta?: string; snippet?: string }[];
}

/** Server rows to the groups: one row per task, one per session; threads come from their own request. */
export function groupSearchHits(server: readonly ServerHit[], notes: readonly NoteHit[], threads: readonly ThreadHitRow[] = []): SearchGroups {
  const tasks: SearchGroups['tasks'] = [];
  const sessions: SearchGroups['sessions'] = [];
  const seenTasks = new Set<string>();
  const seenSessions = new Set<string>();
  for (const h of server) {
    if (h.isAutoExpanded) continue;
    if (h.type === 'task' && h.taskId && !seenTasks.has(h.taskId)) {
      seenTasks.add(h.taskId);
      tasks.push({ taskId: h.taskId, title: h.title, snippet: h.snippet });
    } else if (h.type === 'session' && h.sessionId && !seenSessions.has(h.sessionId)) {
      seenSessions.add(h.sessionId);
      sessions.push({ sessionId: h.sessionId, taskId: h.taskId, title: h.title, snippet: h.snippet });
    }
  }
  const seenNotes = new Set<string>();
  const noteRows: SearchGroups['notes'] = [];
  for (const n of notes) {
    if (!n.path || seenNotes.has(n.path)) continue;
    seenNotes.add(n.path);
    const label = noteHitLabel(n);
    const meta = [label.folder, label.title].filter(Boolean).join(' · ');
    noteRows.push({ path: n.path, title: label.name, ...(meta ? { meta } : {}), snippet: n.snippet });
  }
  return { tasks, threads: [...threads], sessions, notes: noteRows };
}

export function isEmptyGroups(g: SearchGroups): boolean {
  return g.tasks.length === 0 && g.threads.length === 0 && g.sessions.length === 0 && g.notes.length === 0;
}

type Phase = 'idle' | 'loading' | 'done' | 'failed';
/** The thread request's own state: its group is drawn when it lands, and a failure is said in place. */
type ThreadsPhase = 'off' | 'loading' | 'done' | 'failed';

const NO_GROUPS: SearchGroups = { tasks: [], threads: [], sessions: [], notes: [] };

/** A request's rows: undefined while it is out, null when it failed. */
type Landed<T> = T[] | null | undefined;

/**
 * The layer's three requests, each drawn when it lands: tasks and sessions, notes, and threads (a
 * request of its own, api/thread-search.ts). A slow or failed thread request never blanks or delays
 * the other groups; its failure shows Home's "did not answer" line with a Retry that asks again.
 */
function useSearch(query: string, withThreads: boolean): {
  phase: Phase; linkAnswer: LinkSearchAnswer | null; groups: SearchGroups; notesNoAnswer: NotesNoAnswer | null; threadsPhase: ThreadsPhase; threadsMore: boolean; pending: boolean; retryThreads: () => void;
} {
  const [server, setServer] = useState<Landed<ServerHit>>(undefined);
  const [linkAnswer, setLinkAnswer] = useState<LinkSearchAnswer | null>(null);
  const [notes, setNotes] = useState<Landed<NoteHit>>(undefined);
  /** Why the notes request has no rows to give; it asks again by itself until it has. */
  const [notesNoAnswer, setNotesNoAnswer] = useState<NotesNoAnswer | null>(null);
  const [threads, setThreads] = useState<Landed<ThreadHitRow>>(undefined);
  const [threadsMore, setThreadsMore] = useState(false);
  const [threadsTry, setThreadsTry] = useState(0);
  const q = query.trim();
  useEffect(() => {
    setServer(undefined);
    setLinkAnswer(null);
    setNotes(undefined);
    setNotesNoAnswer(null);
    if (!q) return undefined;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      // The UI's verbose rows (taskId, sessionId, snippet), as the desktop list
      // reads them: `slim=1` is the machine shape (id + ref) and its 2 s
      // semantic wait, which this parser does not read.
      void apiGet<{ results: ServerHit[]; links?: LinkFound[] }>('/api/search', { q, types: 'task,session', limit: '40' }, { signal: ac.signal, timeoutMs: TIMEOUT_MS })
        .then((r) => { if (r.links && !ac.signal.aborted) setLinkAnswer({ links: r.links, mentions: mentionsOf(r.links, r.results ?? [], queryTerms(q)) }); return r.results ?? []; })
        .catch((err) => { if (!ac.signal.aborted) log.warn('phone-search', 'task search failed', { error: String(err) }); return null; })
        .then((rows) => { if (!ac.signal.aborted) setServer(rows); });
      void askUntilAnswered(() => searchNotesHybrid(q, { limit: 10, signal: ac.signal }), {
        signal: ac.signal,
        onNoAnswer: (why, err) => {
          if (why !== 'indexing') log.warn('phone-search', 'notes search failed', { error: String(err) });
          setNotes(why === 'indexing' ? [] : null);
          setNotesNoAnswer(why);
        },
      })
        .then((r) => { if (!ac.signal.aborted) { setNotes(r.results ?? []); setNotesNoAnswer(null); } })
        .catch(() => { /* other words, or closed */ });
    }, DEBOUNCE_MS);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [q]);
  useEffect(() => {
    setThreads(undefined);
    setThreadsMore(false);
    if (!q || !withThreads) return undefined;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      void searchThreadRows(q, { signal: ac.signal, timeoutMs: TIMEOUT_MS })
        .catch((err) => { if (!ac.signal.aborted) log.warn('phone-search', 'thread search failed', { error: String(err) }); return null; })
        .then((answer) => {
          if (ac.signal.aborted) return;
          setThreads(answer ? answer.rows : null);
          setThreadsMore(!!answer?.more);
        });
    }, threadsTry > 0 ? 0 : DEBOUNCE_MS);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [q, withThreads, threadsTry]);
  const retryThreads = useLeanCallback(() => setThreadsTry((n) => n + 1), []);
  const groups = useMemo(
    () => (q ? groupSearchHits(server ?? [], notes ?? [], threads ?? []) : NO_GROUPS),
    [q, server, notes, threads],
  );
  const threadsPhase: ThreadsPhase = !withThreads || !q ? 'off' : threads === undefined ? 'loading' : threads === null ? 'failed' : 'done';
  // Done once any group has landed; failed only when every request asked has failed.
  const phase: Phase = !q ? 'idle'
    : server === null && notes === null && (!withThreads || threads === null) ? 'failed'
      : server === undefined && notes === undefined && (!withThreads || threads === undefined) ? 'loading'
        : 'done';
  const pending = !!q && (server === undefined || notes === undefined || threadsPhase === 'loading');
  return { phase, linkAnswer, groups, notesNoAnswer, threadsPhase, threadsMore, pending, retryThreads };
}

export interface PhoneSearchLayerProps {
  open: boolean;
  onClose: () => void;
}

export function PhoneSearchLayer({ open, onClose }: PhoneSearchLayerProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const openTask = useOpenTask();
  const afterCloseRef = useRef<(() => void) | null>(null);
  const cancel = useRef<() => void>(() => {});
  const action = useMemo(() => (
    <button type="button" className="phone-search-cancel" onClick={() => cancel.current()}>Cancel</button>
  ), []);
  const layer = usePhoneOverlay({
    id: 'search',
    kind: 'search',
    open,
    bar: { title: 'Search', action },
    onClose: () => {
      dropFocus(inputRef.current);
      onClose();
      const next = afterCloseRef.current;
      afterCloseRef.current = null;
      if (next) setTimeout(next, 0);
    },
  });
  cancel.current = layer.close;
  const withThreads = useExperimental('threads_search');
  const { phase, linkAnswer: foundLinks, groups: allGroups, notesNoAnswer, threadsPhase, threadsMore, pending, retryThreads } = useSearch(open ? query : '', withThreads);
  // artifacts_shown: a search that is one link says first who made it; its tasks are not listed again.
  const artifactsShown = useExperimental('artifacts_shown');
  const linkAnswer = artifactsShown ? foundLinks : null;
  const groups = useMemo(() => {
    const named = tasksInAnswer(linkAnswer);
    if (!linkAnswer?.links.length) return allGroups;
    // The answer is above: a task that only comes near the words is no second one.
    const terms = queryTerms(query.trim());
    return { ...allGroups, tasks: allGroups.tasks.filter((r) => !named.has(r.taskId) && serverRowShowsQuery(r, terms)) };
  }, [allGroups, linkAnswer, query]);
  const openThread = useOpenThread();
  const agentNames = useThreadAgentNames(groups.threads);

  useEffect(() => {
    if (!open) { setQuery(''); return; }
    inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Like a note: leave the search first, then open the task on Home (its session's layer, or
  // its row selected in the list the search covered).
  const openTaskResult = (taskId: string) => {
    dropFocus(inputRef.current);
    afterCloseRef.current = () => openTask(taskId);
    layer.close();
  };

  // Like a task: leave the search first, then open the thread where it is kept (its node's Threads).
  const openThreadResult = (node: string, threadId: string) => {
    dropFocus(inputRef.current);
    afterCloseRef.current = () => openThread(node, threadId);
    layer.close();
  };

  const openSession = useCallback((sessionId: string) => {
    dropFocus(inputRef.current);
    // MainPage opens it as the session layer, above this one.
    window.dispatchEvent(new CustomEvent('main:open-session', { detail: { sessionId } }));
  }, []);

  const openNote = useCallback((path: string) => {
    // A note is a page of its own: leave the search, then go there.
    afterCloseRef.current = () => navigate(`/notes?path=${encodeURIComponent(path)}`);
    layer.close();
  }, [layer, navigate]);

  if (!open) return null;
  // "Searching" while nothing is drawn and a request is still out; empty only once every request
  // asked has answered (a group still out may yet bring rows) and none failed.
  const nothingDrawn = !linkAnswer?.links.length && isEmptyGroups(groups) && threadsPhase !== 'failed' && !notesNoAnswer;
  const searching = phase === 'loading' || (phase === 'done' && nothingDrawn && pending);
  const empty = phase === 'done' && nothingDrawn && !pending;
  return createPortal(
    <div className="phone-search-layer is-phone-layer" role="dialog" aria-label="Search" data-testid="phone-search-layer">
      <form className="phone-search-field" role="search" onSubmit={(e) => { e.preventDefault(); dropFocus(inputRef.current); }}>
        <SearchField data-no-draft="search"
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          className="phone-search-input"
          placeholder={withThreads ? 'Search tasks, threads, sessions and notes' : 'Search tasks, sessions and notes'}
          aria-label="Search tasks, sessions and notes"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          setText={setQuery}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); layer.close(); } }}
          onClear={() => setQuery('')}
        />
      </form>
      <div className="phone-search-results" data-phase={phase}>
        {searching && <LoadingState title="Searching…" />}
        {phase === 'failed' && <UnavailableState title="Search did not answer" hint="Try again." />}
        {empty && <EmptyState testId="phone-search-empty" title={`No matches for “${query.trim()}”`} />}
        {phase === 'done' && linkAnswer && <LinkAnswer answer={linkAnswer} query={query} onLeave={onClose} />}
        {phase === 'done' && groups.tasks.length > 0 && (
          <SearchGroup label="Tasks">
            {groups.tasks.map((r) => (
              <ResultRow key={r.taskId} title={r.title} snippet={r.snippet} onOpen={() => openTaskResult(r.taskId)} />
            ))}
          </SearchGroup>
        )}
        {phase === 'done' && threadsPhase === 'failed' && (
          <SearchGroup label="Threads">
            <ThreadSearchFailed onRetry={retryThreads} />
          </SearchGroup>
        )}
        {phase === 'done' && groups.threads.length > 0 && (
          <SearchGroup label="Threads">
            {groups.threads.map((r) => (
              <ResultRow key={`${r.node}/${r.threadId}`} title={r.title} meta={threadMetaLine(r, agentNames.get(r.node))} snippet={r.snippet} onOpen={() => openThreadResult(r.node, r.threadId)} />
            ))}
            {threadsMore && <ThreadSearchMore shown={groups.threads.length} />}
          </SearchGroup>
        )}
        {phase === 'done' && groups.sessions.length > 0 && (
          <SearchGroup label="Sessions">
            {groups.sessions.map((r) => (
              <ResultRow key={r.sessionId} title={r.title} snippet={r.snippet} onOpen={() => openSession(r.sessionId)} />
            ))}
          </SearchGroup>
        )}
        {phase === 'done' && (groups.notes.length > 0 || notesNoAnswer) && (
          <SearchGroup label="Notes">
            {notesNoAnswer && <NotesNoAnswerRow why={notesNoAnswer} />}
            {groups.notes.map((r) => (
              <ResultRow key={r.path} title={r.title} meta={r.meta} snippet={r.snippet} onOpen={() => openNote(r.path)} />
            ))}
          </SearchGroup>
        )}
      </div>
    </div>,
    document.body,
  );
}

function SearchGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="phone-search-group" aria-label={label}>
      <h2 className="phone-search-group-title">{label}</h2>
      <div className="phone-search-group-rows">{children}</div>
    </section>
  );
}

function ResultRow({ title, meta, snippet, onOpen }: { title: string; meta?: string; snippet?: string; onOpen: () => void }) {
  const words = plainSnippet(snippet);
  return (
    <button type="button" className="phone-search-row" onClick={onOpen}>
      <span className="phone-search-row-title">{plainSnippet(title) || 'Untitled'}</span>
      {meta ? <span className="phone-search-row-meta">{meta}</span> : null}
      {words ? <span className="phone-search-row-snippet">{words}</span> : null}
    </button>
  );
}
