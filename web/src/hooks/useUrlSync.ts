import { useRef, useEffect, useState, useCallback } from 'react';
import { MAX_PANELS } from '@/hooks/useSessionPanelMode';
import { projectToUrl, projectFromUrl } from '@/components/tasks/task-tabs';
import { isPlaceholderColumnId } from '@/utils/column-ids';
import { getThreadLeaves, subscribeThreadLeaves, threadParamsFor } from '@/utils/thread-stack-persist';
import { isPhoneLayout } from './usePhoneLayout';
import { isPhoneOverlayLanding } from './usePhoneOverlayHistory';

// `?proj=` <-> internal tab id mapping lives in components/tasks/task-tabs.ts,
// next to the sentinel definitions it encodes (and unit-testable without this
// hook's React/DOM deps). The sentinel token is '_'-namespaced so a project
// legitimately NAMED "inbox" stays deep-linkable.

export interface UrlPending {
  taskId: string | null;
  sessionIds: string[];
  /** Active task-panel tab: a project name, the INBOX_TAB sentinel, or null when absent. */
  project: string | null;
  /** Read from the address the page loaded at (a relaunch, a reload, a recycle), not a Back/Forward. */
  fromLoad: boolean;
}

// Session columns ride the URL as s1..sN. Capped at the same ceiling as the panel
// setting so a custom count is fully shareable/reloadable — a lower cap here would
// silently drop the rightmost columns of a 5- or 6-panel layout on refresh. The cap
// also stops a corrupt/hand-edited link asking for unbounded columns; MainPage trims
// to the user's actual panel setting anyway.
const MAX_URL_SESSIONS = MAX_PANELS;
const SESSION_PARAMS = Array.from({ length: MAX_URL_SESSIONS }, (_, i) => `s${i + 1}`);

function parseUrlParams(fromLoad: boolean): UrlPending | null {
  if (window.location.pathname !== '/') return null;
  const sp = new URLSearchParams(window.location.search);
  const task = sp.get('task');
  const proj = sp.get('proj');
  // s1..sN in order. A gap (s1 + s3, only possible by hand-editing) is closed
  // rather than treated as an empty column.
  const sessionIds = SESSION_PARAMS.map(k => sp.get(k)).filter((v): v is string => !!v);
  // Empty params (e.g. ?proj=) are treated as absent
  if (sessionIds.length === 0 && !task && !proj) return null;
  return {
    taskId: task || null,
    sessionIds,
    project: proj ? projectFromUrl(proj) : null,
    fromLoad,
  };
}

/** The session columns the address the page loaded at names, in order. */
export function addressSessionIds(): string[] {
  return parseUrlParams(true)?.sessionIds ?? [];
}

function buildSearch(params: {
  focusedTaskId?: string;
  sessionColumns: string[];
  activeProject?: string;
}): string {
  const sp = new URLSearchParams();
  // Only persist real session IDs (draft:/pending: placeholders resolve to
  // nothing on reload, and a shared link must not carry them).
  const sessions = params.sessionColumns.filter(s => !isPlaceholderColumnId(s));
  sessions.slice(0, MAX_URL_SESSIONS).forEach((id, i) => sp.set(SESSION_PARAMS[i], id));
  // A column on a question page carries its leaf head id beside it (`t<n>`), so a
  // reload lands on the same page (thread-stack-persist.ts).
  for (const [name, head] of threadParamsFor(sessions.slice(0, MAX_URL_SESSIONS), getThreadLeaves())) sp.set(name, head);
  if (params.focusedTaskId) sp.set('task', params.focusedTaskId);
  if (params.activeProject) sp.set('proj', projectToUrl(params.activeProject));
  const str = sp.toString();
  return str ? `?${str}` : '';
}

interface UseUrlSyncOpts {
  focusedTaskId: string | undefined;
  sessionColumns: string[];
  activeProject: string | undefined;
  visible: boolean;
}

export function useUrlSync(opts: UseUrlSyncOpts): {
  pending: UrlPending | null;
  clearPending: () => void;
} {
  const { focusedTaskId, sessionColumns, activeProject, visible } = opts;

  // Parse URL once on first render
  const [pending, setPending] = useState<UrlPending | null>(() => parseUrlParams(true));

  const clearPending = useCallback(() => setPending(null), []);

  // Debounce timer ref
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // State → URL (debounced replaceState). The write reads its inputs from a ref,
  // so a panel moving to another question page (`t<n>` changes) schedules it
  // without a state change: a re-render of MainPage, and with it every column
  // and the task panel, cost each push and pop of a Question stack 10 to 35 ms
  // of main thread for an address bar nobody looks at (C38).
  const live = useRef({ focusedTaskId, sessionColumns, activeProject, visible, pending });
  live.current = { focusedTaskId, sessionColumns, activeProject, visible, pending };
  // `now`: write at once, not after the debounce. A column that opens or closes goes into the
  // address at once, so a reload right after (inside an Undo's window) does not bring back a
  // column that was closed, or drop one that was opened.
  const schedule = useCallback((opts?: { now?: boolean }) => {
    const now = live.current;
    if (!now.visible) return;
    if (window.location.pathname !== '/') return;
    // The URL is the source of truth until MainPage either restores the pending
    // state or conclusively determines that the target no longer exists.
    if (now.pending) return;

    if (timerRef.current) clearTimeout(timerRef.current);
    const write = () => {
      timerRef.current = null;
      // The console may have left Home inside the debounce (a link opened in a
      // plugin's App right after closing the details): writing `/` then would put
      // Home's address on another page's entry.
      if (window.location.pathname !== '/') return;
      const at = live.current;
      // Hidden or pending again inside the debounce: the effect's cleanup used to
      // drop the write then, and still does.
      if (!at.visible || at.pending) return;
      const search = buildSearch(at);
      // Compare against live URL to avoid redundant replaceState calls.
      // This also prevents echo: when we apply URL params → state changes → effect fires,
      // the computed search matches the existing URL, so no write occurs.
      if (search === window.location.search) return;
      // Keep the entry's state: a phone layer's marker (usePhoneOverlayHistory)
      // and react-router's own keys live there, and null would wipe both.
      window.history.replaceState(window.history.state, '', `/${search}`);
    };
    if (opts?.now) write();
    else timerRef.current = setTimeout(write, 300);
  }, []);

  const writtenColumns = useRef<string | null>(null);
  useEffect(() => {
    const ids = sessionColumns.join('\n');
    const changed = writtenColumns.current !== null && writtenColumns.current !== ids;
    writtenColumns.current = ids;
    schedule(changed ? { now: true } : undefined);
  }, [focusedTaskId, sessionColumns, activeProject, visible, pending, schedule]);

  useEffect(() => subscribeThreadLeaves(() => schedule()), [schedule]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  // Popstate listener — browser back/forward (rare on SPA, but handle gracefully)
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (window.location.pathname !== '/') return;
      // C24: on a phone, back and forward move between layers, and each layer's
      // own entry closes it (usePhoneOverlayHistory). The Home entry still
      // carries the `?task=` a row tap wrote, so applying it here reopened the
      // task detail the user had just peeled off with two backs.
      if (isPhoneLayout()) return;
      // The same entry, reached by the layers' own unwind as the window widens past
      // phone width: the page is desktop by then, and applying its `?task=` opened the
      // task detail over the session the user had open. The page stays as it is, and so
      // the address is written again from it: the entry holds the address it had when the
      // first layer opened.
      if (isPhoneOverlayLanding(event)) { schedule({ now: true }); return; }
      const parsed = parseUrlParams(false);
      if (parsed) setPending(parsed);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [schedule]);

  return { pending, clearPending };
}
