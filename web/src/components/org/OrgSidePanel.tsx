/**
 * The Org page's side panel: a session named in a chat, a taskbar chip, or Answer on another
 * task's letter opens here, so the user stays on the Org page. A task clicked anywhere on
 * the page opens here too (useOpenTask, 2026-11-15). A task with a session shows that session (the same embedded SessionPanel
 * as the Ask Walnut slot, with its own close, popout and fullscreen), and a Home button
 * opens it on home instead. A task with no session shows what it is and how to start one.
 * Minimize (the panel's default) puts the session on the taskbar and closes the panel. On a
 * wide window a panel carries a lock: a locked panel stays beside the page while the next
 * task opens next to it (org-side-columns.ts), and it is still there after a restart.
 */
import { countRender } from '@/utils/render-count';
import { memo, useEffect, useMemo, useState } from 'react';
import { useStoreTask, useTaskListSelect } from '@/contexts/TasksContext';
import { useOrgRulesDialog } from './OrgRulesDialog';
import { directorEntry } from '@/components/tasks/team-menu-model';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useNavigate } from 'react-router-dom';
import type { Task } from '@open-walnut/core';
import { fetchTask } from '@/api/tasks';
import { ApiError } from '@/api/api-error';
import { SessionPanel } from '@/components/sessions/SessionPanel';
import { ICON_LOCK, ICON_UNLOCK, ICON_CLOSE } from '@/components/common/Icons';
import '@/styles/header-fit.css';
import { locateTaskOnHome, openSessionOnHome } from '@/utils/open-session';
import { resolveTaskSessionId } from '@/utils/session-status';
import { projectDisplayName } from '@/utils/project-display';
import { keptChatKey, useKeptChatScrollers } from '@/components/common/KeptBox';

/** What the panel shows: a task (its session, when it has one) or one session by id. */
export type OrgSideTarget = { kind: 'task'; id: string } | { kind: 'session'; id: string };

/** `?open=` on the Org page: `task:<id>` or `session:<id>`. */
export function parseSideTarget(raw: string | null): OrgSideTarget | null {
  if (!raw) return null;
  const at = raw.indexOf(':');
  const kind = raw.slice(0, at);
  const id = raw.slice(at + 1);
  if (!id || (kind !== 'task' && kind !== 'session')) return null;
  return { kind, id };
}

export function sideTargetParam(t: OrgSideTarget): string {
  return `${t.kind}:${t.id}`;
}

interface Props {
  /** What it shows, as the strip names it (`task:<id>`, `session:<id>`, parseSideTarget): a string,
   *  so a memo'd panel stays put, and what the callbacks below are handed, so the page passes one
   *  function for every panel. */
  panelId: string;
  onClose: (panelId: string) => void;
  onOpenSession: (sessionId: string) => void;
  /** Start a chat with a task that has none: a composer bound to it on home. */
  onStartChat: (taskId: string) => void;
  /** Open the session on its Inbox tab (a letter's Answer), once per new value. */
  inboxRequest?: number;
  /** Whether the panel is pinned beside the page; with onToggleLock, its header shows the lock. */
  locked?: boolean;
  onToggleLock?: (panelId: string) => void;
  /** The panel came back from the saved strip or place, not a click: a gone session closes it (SessionPanel onRestoredGone). */
  onRestoredGone?: (panelId: string) => void;
}

const HOME_ICON = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" />
  </svg>
);

/** Drawn again only when its own task, session or props change: it reads its one task from the
 *  store (useStoreTask), never the whole list, so another task's status write leaves it and its
 *  chat as they are (2026-11-23: the chat beside the Org page drew on every task update). */
export const OrgSidePanel = memo(function OrgSidePanel({ panelId, onClose, onOpenSession, onStartChat, inboxRequest, locked, onToggleLock, onRestoredGone }: Props) {
  const keptChat = useKeptChatScrollers();
  countRender('OrgSidePanel');
  const navigate = useNavigate();
  const target = useMemo(() => parseSideTarget(panelId) ?? { kind: 'session' as const, id: panelId }, [panelId]);
  const stored = useStoreTask(target.kind === 'task' ? target.id : null) ?? undefined;
  // A task the store does not hold (a completed one, say) is read once.
  const [fetched, setFetched] = useState<{ id: string; task: Task | null } | null>(null);
  useEffect(() => {
    if (target.kind !== 'task' || stored) return;
    let live = true;
    fetchTask(target.id)
      .then((t) => { if (live) setFetched({ id: target.id, task: t as Task }); })
      .catch((err: unknown) => {
        if (!live) return;
        setFetched({ id: target.id, task: null });
        // A restored panel (a pin, a node's kept free panel) whose task was deleted closes itself, as
        // a session's does; a failed read (offline, a deploy) keeps it, saying the task is gone.
        if (err instanceof ApiError && err.status === 404) onRestoredGone?.(panelId);
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per task; the close is the latest
  }, [target.kind, target.id, stored]);
  const task = stored ?? (fetched?.id === target.id ? fetched.task ?? undefined : undefined);
  const loading = target.kind === 'task' && !stored && fetched?.id !== target.id;
  const sessionId = target.kind === 'session' ? target.id : task ? resolveTaskSessionId(task) : null;
  // One identity each for the chat (SessionPanel is memo'd: a new function drew it and its history).
  const close = useLeanCallback(() => onClose(panelId), []);
  const toggleLock = useLeanCallback(() => onToggleLock?.(panelId), []);
  const restoredGone = useLeanCallback(() => onRestoredGone?.(panelId), []);
  const locate = useLeanCallback((id: string) => locateTaskOnHome(id, navigate, sessionId ? { sessionId } : undefined), []);
  const homeButton = useMemo(() => (sessionId ? (
    <button
      type="button"
      className="org-side-home"
      data-testid="org-side-home"
      title="Open on Home"
      aria-label="Open on Home"
      onClick={() => openSessionOnHome(sessionId, navigate)}
    >
      {HOME_ICON}
    </button>
  ) : null), [sessionId, navigate]);

  // A Director's ORG rules (experiment `org_rules_panel`): a kept yes or no from the list, so another
  // task's write does not draw this panel again.
  const rules = useOrgRulesDialog();
  const rulesOn = !!rules.openRules;
  const isDirector = useTaskListSelect(({ tasks }) => (rulesOn && task ? !!directorEntry(tasks, task)?.isDirector : false), [rulesOn, task]);

  if (sessionId) {
    return (
      <aside className={`org-side${locked ? ' is-locked' : ''}`} data-testid="org-side" data-session-id={sessionId} data-target={sideTargetParam(target)} aria-label="Opened task">
        <SessionPanel
          key={keptChatKey(keptChat, sessionId)}
          sessionId={sessionId}
          viewPlace="org-side"
          embedded
          {...(inboxRequest ? { inboxRequest } : {})}
          {...(onToggleLock ? { locked: !!locked, onToggleLock: toggleLock } : {})}
          onClose={close}
          {...(onRestoredGone ? { onRestoredGone: restoredGone } : {})}
          headerLeading={homeButton}
          onSessionClick={onOpenSession}
          onLocateTask={locate}
        />
      </aside>
    );
  }

  return (
    <aside className={`org-side org-side-card${locked ? ' is-locked' : ''}`} data-testid="org-side" data-target={sideTargetParam(target)} aria-label="Opened task">
      <header className="org-side-card-head" data-fit-header="" data-fit-top="">
        <h3 className="org-side-card-title" data-fit-title="" data-testid="org-side-title">
          {loading ? 'Loading…' : task ? task.title : 'That task is gone.'}{/* empty-state-ok: the card's heading while its task loads */}
        </h3>
        {onToggleLock && (
          <button
            type="button"
            className="btn btn-icon btn-sm org-side-lock"
            data-testid="org-side-lock"
            aria-pressed={!!locked}
            aria-label={locked ? 'Unlock panel' : 'Lock panel beside the page'}
            title={locked ? 'Unlock: the next task opened replaces this panel' : 'Lock: the next task opens next to this panel'}
            onClick={toggleLock}
          >
            {locked ? ICON_LOCK : ICON_UNLOCK}
          </button>
        )}
        <button type="button" className="btn btn-icon btn-sm org-side-close" data-testid="org-side-close" aria-label="Close" title="Close" onClick={close}>{ICON_CLOSE}</button>
      </header>
      {task && (
        <div className="org-side-card-body">
          <p className="org-muted">{[projectDisplayName(task.project), task.phase.replace(/_/g, ' ').toLowerCase()].join(' · ')}</p>
          {task.description && <p className="org-side-card-desc">{task.description}</p>}
          <p className="org-muted">No session yet.</p>{/* empty-state-ok: one fact line in a filled task card, above its Start a chat button */}
          <div className="org-side-card-actions">
            <button type="button" className="btn btn-sm btn-primary" data-testid="org-side-start" onClick={() => onStartChat(task.id)}>Start a chat</button>
            <button type="button" className="btn btn-sm" data-testid="org-side-find" onClick={() => locateTaskOnHome(task.id, navigate)}>Find on Home</button>
            {/* A Director with no chat yet has no chat menu: its lists open from here. */}
            {rules.openRules && isDirector && (
              <button type="button" className="btn btn-sm" data-testid="org-side-rules" onClick={() => rules.openRules?.(task.id, task.title)}>ORG rules &amp; memory</button>
            )}
          </div>
        </div>
      )}
      {rules.dialog}
    </aside>
  );
});
