/**
 * Inline detail pane for ONE project registry row (`task_projects`).
 *
 * Project is the single grouping layer, so this is the only detail pane. The Inbox is a
 * project too (`Inbox`, src/core/inbox-project.ts): its pane shows and edits its settings,
 * but it is never deleted and has no summary of its own, so those two sections are hidden.
 *
 * Counts render immediately from the already-loaded `tasks` prop; the registry row
 * (source / settings / AI summary / memory) arrives from GET /api/projects/:name/metadata.
 *
 * NAME / CLAIM / Working Dir / Host come from the shared project registry store
 * whenever it has the row, so an edit here reaches every other surface in the same
 * frame (the draft column's folder pill, `projectForDir`, the pickers) and a rename
 * from the group header kebab retitles this pane instead of stranding it on a name
 * that no longer exists. `project` is the name the HOST captured when it opened the
 * pane; the store resolves it forward through any rename since.
 */

import { EmptyState } from '@/components/common/EmptyState';
import { useState, useEffect, useMemo, useCallback, type CSSProperties } from 'react';
import { INBOX_PROJECT, isInboxProject, projectOrInbox, type Task } from '@open-walnut/core';
import { useIntegrations, getIntegrationMeta } from '../../hooks/useIntegrations';
import { useConfirm } from '@/hooks/useConfirm';
import { useProjectEntry, patchProjectLocal, removeProjectLocal } from '@/hooks/useProjectRegistry';
import { useTasksContextSafe } from '@/contexts/TasksContext';
import {
  fetchProjectDetail,
  saveProjectMetadata,
  regenerateProjectSummary,
  deleteProject,
  type ProjectMetadata,
} from '@/api/projects';
import { ProjectTrackingBlock } from './ProjectTrackingBlock';
import { projectDisplayName } from '@/utils/project-display';
import { ProjectScriptsDialog, scriptRoles } from '@/components/workspaces/ProjectScriptsDialog';
import type { ProjectScript } from '@/api/workspaces';
import { AgentText } from '@/components/common/AgentText';
import { ProjectLaunchDefaults } from './ProjectLaunchDefaults';
import { ProjectCodeSource } from './ProjectCodeSource';
import { useExperimental } from '@/hooks/useExperimental';
import { ICON_CLOSE, ICON_REFRESH } from '@/components/common/Icons';

interface ProjectDetailPaneProps {
  /** The project's name; the Inbox's is `Inbox` ('' reads as the Inbox too). */
  project: string;
  tasks: Task[];
  onClose: () => void;
  style?: CSSProperties;
}

export function ProjectDetailPane({ project, tasks, onClose, style }: ProjectDetailPaneProps) {
  const integrations = useIntegrations();
  const [metadata, setMetadata] = useState<ProjectMetadata>({});
  const [memorySummary, setMemorySummary] = useState<string | null>(null);
  // Canonical spelling + claim come from the registry, which is the authority on
  // both (a task's `source` can lag a claim change). The shared store wins when it
  // has the row; these two are the pre-load / unregistered fallback.
  const [detailSource, setDetailSource] = useState('local');
  const [detailName, setDetailName] = useState(project);
  const [editingField, setEditingField] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [summaryRefreshing, setSummaryRefreshing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [scriptsOpen, setScriptsOpen] = useState(false);
  const confirm = useConfirm();
  const tasksStore = useTasksContextSafe();
  const { name: entryName, row } = useProjectEntry(projectOrInbox(project));
  const isInbox = isInboxProject(entryName);
  const projectFirst = useExperimental('project_first_start');

  const displayName = row?.name ?? detailName;
  // API calls keep `displayName`.
  const shownName = projectDisplayName(displayName);
  const source = row?.source ?? detailSource;

  /** Current value of an editable setting — the store's row when it has one. */
  const settingValue = useCallback((field: string): string => {
    if (row && field === 'default_cwd') return row.defaultCwd ?? '';
    if (row && field === 'default_host') return row.defaultHost ?? '';
    return (metadata as Record<string, string>)[field] ?? '';
  }, [row, metadata]);

  const refreshSummary = useCallback(async () => {
    setSummaryRefreshing(true);
    try {
      const data = await regenerateProjectSummary(entryName);
      setMetadata((prev) => ({
        ...prev,
        summary: data.summary ?? undefined,
        summary_task_count: data.summary_task_count ?? undefined,
      }));
    } catch { /* keep the old summary */ } finally {
      setSummaryRefreshing(false);
    }
  }, [entryName]);

  // Counts from the loaded task list. Project identity is case-insensitive server-side,
  // so compare that way here too or a differently-cased task would go uncounted.
  const counts = useMemo(() => {
    // The Inbox's tasks may still say '' (an older row): projectOrInbox names them both.
    const key = projectOrInbox(entryName).toLowerCase();
    const result = { todo: 0, active: 0, done: 0, total: 0 };
    for (const t of tasks) {
      if (projectOrInbox(t.project).toLowerCase() !== key) continue;
      if (t.phase === 'TODO') result.todo++;
      else if (t.phase === 'COMPLETE') result.done++;
      else result.active++;
      result.total++;
    }
    return result;
  }, [tasks, entryName]);

  // Keyed on the RESOLVED name: a rename while the pane is open re-fetches the
  // summary/memory under the new name instead of 404-ing on the old one.
  useEffect(() => {
    let cancelled = false;
    setDetailName(entryName);
    fetchProjectDetail(entryName)
      .then((detail) => {
        if (cancelled) return;
        setMetadata(detail.metadata ?? {});
        setMemorySummary(detail.memorySummary ?? null);
        setDetailSource(detail.source ?? 'local');
        if (detail.name) setDetailName(detail.name);
      })
      .catch(() => { /* non-critical — counts above still render */ });
    return () => { cancelled = true; };
  }, [entryName]);

  const startEdit = useCallback((field: string, currentValue: string) => {
    setEditingField(field);
    setEditValue(currentValue);
  }, []);

  // Delete the project. Local claim = row drop, tasks → Inbox (reversible-ish:
  // the data survives). Provider claim = the ?remote=1 CASCADE — the plugin
  // deletes the remote container itself (MS To-Do: the list), which is
  // IRREVERSIBLE, so the confirm copy spells out the provider-specific effect.
  const handleDelete = useCallback(async () => {
    const isClaimed = source !== 'local';
    const ok = await confirm({
      title: `Delete project “${shownName}”?`,
      message: isClaimed
        ? `This project is synced with ${source}. Deleting it ALSO DELETES the remote container (e.g. the MS To-Do list) — this cannot be undone. Local tasks are kept and move to the Inbox.`
        : `Its ${counts.total} task${counts.total === 1 ? '' : 's'} move to the Inbox (nothing is deleted).`,
      confirmLabel: isClaimed ? 'Delete here + remote' : 'Delete project',
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    setDeleteError(null);
    // Drop the row from the shared registry now — the pickers and badges on the
    // other surfaces must not keep offering a project that is being deleted.
    const settleRegistry = removeProjectLocal(displayName);
    // Only a LOCAL claim has a knowable destination (Inbox); a cascade can land
    // its tasks in the plugin's fallback project instead, so let the refetch say.
    // The rows the store holds now (liveTasks), not the list on screen: that one waits while he
    // types, and the one this handler was made with is older still. A task the server moved out
    // of the project meanwhile was put in the Inbox here, where nothing would put it right.
    const moved = !isClaimed && tasksStore
      ? tasksStore.liveTasks().filter((t) => (t.project ?? '').toLowerCase() === entryName.toLowerCase())
      : [];
    // Held until the delete answers, so a list read another writer starts meanwhile
    // does not draw the rows back under the project being deleted.
    const settleMoved = moved.length > 0
      ? tasksStore?.patchTasksLocal(Object.fromEntries(moved.map((t) => [t.id, { project: INBOX_PROJECT }])), { pending: true })
      : undefined;
    try {
      await deleteProject(displayName, isClaimed ? { remote: true } : undefined);
      settleRegistry(true);
      settleMoved?.();
      onClose(); // row is gone — the task list refreshes via the task:updated broadcast
    } catch (err) {
      settleRegistry(false);
      settleMoved?.();
      // Each row goes back to ITS OWN spelling (project identity is case-insensitive,
      // so two tasks in one project can legitimately differ in case).
      if (moved.length > 0) {
        tasksStore?.patchTasksLocal(Object.fromEntries(moved.map((t) => [t.id, { project: t.project }])));
      }
      // Surface inline: 409 = plugin lacks the cascade hook; 502 = the remote
      // call failed (auth expired…) with local state untouched — retryable.
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  }, [confirm, displayName, shownName, entryName, source, counts.total, onClose, tasksStore]);

  const saveEdit = useCallback(async (field: string) => {
    setEditingField(null);
    const newValue = editValue.trim();
    const oldValue = settingValue(field);
    if (newValue === oldValue) return;

    // Optimistic — locally AND in the shared registry store, because the folder a
    // project runs in is read by surfaces that never see this pane (the draft
    // column's folder pill, projectForDir). Waiting for the PUT left them on the
    // old path until a reload.
    setMetadata((prev) => ({ ...prev, [field]: newValue || undefined }));
    const patch = field === 'default_cwd' ? { defaultCwd: newValue || null }
      : field === 'default_host' ? { defaultHost: newValue || null }
        : null;
    const settleRegistry = patch ? patchProjectLocal(entryName, patch) : null;
    try {
      // Clearing sends null, NOT undefined: JSON.stringify DROPS undefined
      // properties, so the PUT body would be `{}` and the merge a no-op — the
      // old value came straight back and the field appeared to revert itself.
      const merged = await saveProjectMetadata(entryName, { [field]: newValue || null });
      setMetadata(merged);
      settleRegistry?.(true);
    } catch {
      // Revert on failure
      setMetadata((prev) => ({ ...prev, [field]: oldValue || undefined }));
      settleRegistry?.(false);
    }
  }, [editValue, settingValue, entryName]);

  return (
    <div className="todo-detail-pane project-detail-pane" style={style}>
      <div className="todo-detail-header">
        <span className="todo-detail-project">{shownName}</span>
        {(() => {
          const meta = getIntegrationMeta(integrations, source);
          return meta ? (
            <span className="badge detail-source-badge"><span>{meta.name}</span></span>
          ) : (
            <span className="badge detail-source-badge"><span>{source}</span></span>
          );
        })()}
        <button type="button" className="btn btn-icon btn-sm todo-detail-close" onClick={onClose} title="Close">{ICON_CLOSE}</button>
      </div>

      {/* Settings section */}
      <div className="detail-section">
        <div className="detail-section-title">Settings</div>

        <div className="detail-setting-row">
          <span className="detail-setting-label">Working Dir</span>
          {editingField === 'default_cwd' ? (
            <input data-no-draft="autosave"
              className="detail-setting-input is-sm"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={() => saveEdit('default_cwd')}
              onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') saveEdit('default_cwd'); if (e.key === 'Escape') setEditingField(null); }}
              autoFocus
            />
          ) : (
            <span
              className="detail-setting-value"
              onClick={() => startEdit('default_cwd', settingValue('default_cwd'))}
              title="Click to edit"
            >
              {settingValue('default_cwd') || <span className="text-muted">not set</span>}
            </span>
          )}
        </div>

        <div className="detail-setting-row">
          <span className="detail-setting-label">Host</span>
          {editingField === 'default_host' ? (
            <input data-no-draft="autosave"
              className="detail-setting-input is-sm"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={() => saveEdit('default_host')}
              onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') saveEdit('default_host'); if (e.key === 'Escape') setEditingField(null); }}
              autoFocus
            />
          ) : (
            <span
              className="detail-setting-value"
              onClick={() => startEdit('default_host', settingValue('default_host'))}
              title="Click to edit"
            >
              {settingValue('default_host') || <span className="text-muted">local</span>}
            </span>
          )}
        </div>

        {/* The engine, model and permission mode its new tasks start on. */}
        <ProjectLaunchDefaults project={entryName} row={row} />

        {/* MS To-Do alias: a migrated project keeps pushing to its old remote list. */}
        {metadata.remote_list && metadata.remote_list !== displayName && (
          <div className="detail-setting-row">
            <span className="detail-setting-label">Remote List</span>
            <span className="detail-setting-value text-muted">{metadata.remote_list}</span>
          </div>
        )}
      </div>

      {/* Where a new task gets its code (experiment project_first_start). */}
      {projectFirst && <ProjectCodeSource project={entryName} metadata={metadata} row={row} onSaved={setMetadata} />}

      {/* Project scripts (src/core/workspaces/scripts.ts): the saved list here, the
          editor (with the repository's walnut.json beside it) in a dialog. */}
      <div className="detail-section" data-testid="project-scripts-section">
        <div className="detail-section-title">
          Scripts
          <button className="project-scripts-edit" onClick={() => setScriptsOpen(true)} title="Add or edit this project's scripts" data-testid="project-scripts-edit">
            Edit
          </button>
        </div>
        {(() => {
          const list = Array.isArray(metadata.scripts) ? (metadata.scripts as ProjectScript[]) : [];
          if (!list.length) {
            return <EmptyState title="No scripts yet" hint="Add the commands this project's sessions run (tests, a dev server, a setup for new workspaces)." />;
          }
          return (
            <div className="project-scripts-mini">
              {list.map((sc) => (
                <div key={sc.id} className="project-scripts-mini-row" title={sc.command}>
                  <span className="project-scripts-name">{sc.name}</span>
                  {scriptRoles(sc).map((r) => <span key={r} className="badge project-scripts-role"><span>{r}</span></span>)}
                  <code className="project-scripts-command">{sc.command}</code>
                </div>
              ))}
            </div>
          );
        })()}
      </div>
      {scriptsOpen && (
        <ProjectScriptsDialog
          project={displayName}
          onClose={() => setScriptsOpen(false)}
          onSaved={(scripts) => setMetadata((m) => ({ ...m, scripts }))}
        />
      )}

      {/* Task statistics */}
      <div className="detail-section">
        <div className="detail-section-title">Tasks</div>
        <div className="detail-stat-grid">
          <div className="detail-stat-item">
            <span className="detail-stat-number">{counts.todo}</span>
            <span className="detail-stat-label">Todo</span>
          </div>
          <div className="detail-stat-item">
            <span className="detail-stat-number">{counts.active}</span>
            <span className="detail-stat-label">Active</span>
          </div>
          <div className="detail-stat-item">
            <span className="detail-stat-number">{counts.done}</span>
            <span className="detail-stat-label">Done</span>
          </div>
        </div>
      </div>

      {/* AI project summary (project-summary.ts, refreshed at task-count thresholds). The
          Inbox holds whatever has no other home, so it has none. */}
      {!isInbox && <div className="detail-section">
        <div className="detail-section-title">
          About
          <button
            className="detail-summary-refresh wn-text-icon"
            onClick={refreshSummary}
            disabled={summaryRefreshing}
            aria-busy={summaryRefreshing || undefined}
            title="Regenerate the AI summary from the current task list"
          >
            {summaryRefreshing ? '…' : ICON_REFRESH}
          </button>
        </div>
        {metadata.summary
          ? <AgentText compact unknownSource className="detail-memory-text" text={metadata.summary} />
          : <EmptyState title="No summary yet" hint="It is written automatically as tasks accumulate, or regenerate it with the key beside About." />}
      </div>}

      {/* Tracking note — the project's living status note in the vault. Absent
          entirely until something sets metadata.tracking_note. */}
      <ProjectTrackingBlock notePath={metadata.tracking_note} />

      {/* Memory summary — memory/projects/<project>/MEMORY.md header */}
      {memorySummary && (
        <div className="detail-section">
          <div className="detail-section-title">Memory</div>
          <p className="detail-memory-text">{memorySummary}</p>
        </div>
      )}

      {/* Delete — tasks always survive (they move to Inbox / the provider's
          fallback); what's destroyed is the grouping row and, for a synced
          project, the REMOTE container. */}
      {/* The Inbox is never deleted: it is where every other project's tasks fall back to. */}
      {!isInbox && <div className="detail-section project-danger-section">
        <button
          aria-busy={deleting ? true : undefined}
          className="btn btn-sm btn-danger"
          onClick={handleDelete}
          disabled={deleting}
        >
          {deleting ? 'Deleting…' : 'Delete Project'}
        </button>
        {source !== 'local' && (
          <p className="project-delete-hint">
            Synced with {source} — also removes the remote container. Tasks move to the Inbox.
          </p>
        )}
        {deleteError && <p className="project-delete-error">{deleteError}</p>}
      </div>}
    </div>
  );
}
