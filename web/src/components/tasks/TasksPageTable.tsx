import { EmptyState } from '@/components/common/EmptyState';
import { useCallback, useEffect, useMemo, useRef, useState, Fragment, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { fullTime } from '@/utils/time';
import { MicField, type BoxMicHandle, MicInput } from '@/components/common/BoxMic';
import { useSendAfterDictation } from '@/hooks/useSendAfterDictation';
import { useDraft } from '@/hooks/useDraft';
import { draftKey, readDraft, writeDraft } from '@/utils/drafts';
import { useNavigate } from 'react-router-dom';
import type { Task, TaskPriority } from '@open-walnut/core';
import { taskMovedAt } from '@open-walnut/task-query';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { useShowPriority } from '@/hooks/useShowPriority';
import { createPortal } from 'react-dom';
import { DatePicker, isOverdue } from '../common/DatePicker';
import { ProjectSourceBadge } from './ProjectSourceBadge';
import { useProjectRegistry } from '@/hooks/useProjectRegistry';
import { TaskSessionPill } from './SessionPill';
import { SyncIndicator, type TaskListProjection } from './TaskCard';
import { TaskKebabMenu } from './TaskKebabMenu';
import { ProjectKebabMenu, ProjectPlusMenu, type ProjectMenuExtra } from './ProjectHeaderMenus';
import { openSessionOnHome, openDraftSessionOnHome } from '@/utils/open-session';
import { sortTasks, groupTasksByProject, type TpSort, type TpSortKey } from './tasks-page-sort';
import { ROW_H, GROUP_H, GHOST_H, WINDOW_MIN_ITEMS } from './tasks-table-window';
import { useTableWindow } from './useTableWindow';
import {
  TP_DEFAULT_COLUMNS, visibleColumns, gridTemplate, formatTableTime,
  type TpColumnDef, type TpColumnId,
} from './tasks-table-columns';
import { TasksColumnsMenu } from './TasksColumnsMenu';
import { TagChip } from './TagChip';
import { useShownTags } from './TaskTagPills';
import { useTagDisplay } from '@/stores/tag-display-store';
import { taskNeedsAction, taskStatusLabel, taskUserState } from '@/utils/session-status';
import { useTaskCircle } from '@/hooks/useSessionStatus';
import { useMinuteValue } from '@/utils/minute-clock';
import * as ICONS from '../common/Icons';
import '@/styles/walnut-agent.css';
import '@/styles/header-fit.css';
import { useOpenTask } from '@/hooks/useOpenTask';
import { projectDisplayName, projectGroupKey } from '@/utils/project-display';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { DisclosureChevron } from '@/components/controls';

interface TasksPageTableProps {
  tasks: Task[];
  /** null = All Tasks (renders the PROJECT column), '' = Inbox, else a project name. */
  activeProject: string | null;
  /** lowercased project name → provider source, for the PROJECT column badges. */
  sourceByName: Map<string, string>;
  /** `drawnDone`: what the pressed ring showed. */
  onToggleComplete: (id: string, drawnDone: boolean) => void;
  onDelete: (id: string) => void;
  onCreate: (title: string, project?: string) => void | Promise<void>;
  /** Inline cell edits (priority / due / project move) — TasksContext.update. */
  onUpdate: (id: string, updates: { priority?: string; due_date?: string | null; start_date?: string | null; project?: string }) => void;
  /** lowercased favorite project names — group-header kebab state. */
  favoriteByName: Set<string>;
  onToggleFavorite: (project: string) => void;
  /** A project menu rename/delete landed — host refreshes registry/selection. */
  onProjectChanged: (kind: 'rename' | 'delete', project: string, newName?: string) => void;
  /** Extra rows for each project's ⋮ menu, the same as the rail's (Ask Main about this project). */
  projectMenuExtras?: (project: string) => ProjectMenuExtra[];
  /** Column sort — null = server/manual order. Lifted so the toolbar can show it. */
  sort: TpSort | null;
  /** Optional columns to draw after Title (see tasks-table-columns.ts). Defaults to
   *  the shipped layout. Project/Priority are additionally gated by scope. */
  columns?: readonly TpColumnId[];
  /** Present = render the column chooser in the header; absent = fixed columns. */
  onColumnsChange?: (next: TpColumnId[]) => void;
  onSortChange: (sort: TpSort | null) => void;
  /** Group-by-project (All Tasks view only). */
  grouped: boolean;
  /** Collapsed project keys ('' = Inbox) — lifted for Collapse/Expand all. */
  collapsed: Set<string>;
  onToggleGroup: (project: string) => void;
  projectOrder: string[];
}

/** One entry in the flattened render list — the scroller's children, in order. */
type TableItem =
  | { kind: 'group'; key: string; h: number; project: string; tasks: Task[]; collapsed: boolean }
  | { kind: 'row'; key: string; h: number; task: Task }
  | { kind: 'ghost'; key: string; h: number; project: string | undefined; keySuffix: string };

const PRIORITY_META: Record<string, { dot: string; labelCls: string; label: string }> = {
  immediate: { dot: 'p0', labelCls: ' lp0', label: 'P0 · urgent' },
  important: { dot: 'p1', labelCls: ' lp1', label: 'P1 · high' },
  backlog: { dot: 'p2', labelCls: '', label: 'P2 · normal' },
};

const PRIORITY_PICK: { value: TaskPriority; label: string; dot?: string }[] = [
  { value: 'immediate', label: 'P0 · urgent', dot: 'p0' },
  { value: 'important', label: 'P1 · high', dot: 'p1' },
  { value: 'backlog', label: 'P2 · normal', dot: 'p2' },
  { value: 'none', label: 'None' },
];

/** Inline priority cell — click opens a portalled picker (useMenuPlacement). */
function PriorityCell({ task, onUpdate }: { task: Task; onUpdate: TasksPageTableProps['onUpdate'] }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(open, btnRef, menuRef, { onAnchorLost: () => setOpen(false) });

  useOverlayLayer({ passOutsideClick: true, open, refs: [menuRef, btnRef], onClose: () => setOpen(false) });

  const pri = PRIORITY_META[task.priority];
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="btn btn-sm btn-ghost tp-cell-edit-btn"
        title="Set priority"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
      >
        {pri ? (
          <span className={`tp-cell-pri${pri.labelCls}`}>
            <span className={`tp-p-dot ${pri.dot}`} />
            {pri.label}
          </span>
        ) : (
          <span className="tp-cell-empty">–</span>
        )}
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="tp-pri-popover wn-overlay wn-menu"
          role="listbox"
          aria-label="Priority"
          style={menuPlacementStyle(placement)}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {PRIORITY_PICK.map((p) => (
            <button
              key={p.value}
              type="button"
              role="option"
              aria-selected={task.priority === p.value}
              className="tp-pri-opt wn-pick-row"
              onClick={() => { onUpdate(task.id, { priority: p.value }); setOpen(false); }}
            >
              {p.dot ? <span className={`tp-p-dot ${p.dot}`} /> : <span className="tp-p-dot none" />}
              {p.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * Inline project cell — click opens a portalled project picker (move task).
 *
 * `projectNames` is a PROP, read once by the table. This cell renders once per
 * row and the list is not virtualized, so calling useProjectRegistry() here
 * subscribed the registry per row (and, before the store existed, issued one
 * `GET /api/projects` per visible row through the 6-slot fetch gate). Same rule as
 * TaskKebabMenu: one registry read per surface, not per row.
 */
function ProjectCell({ task, sourceByName, projectNames, onUpdate }: {
  task: Task;
  sourceByName: Map<string, string>;
  projectNames: string[];
  onUpdate: TasksPageTableProps['onUpdate'];
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(open, btnRef, menuRef, { minHeight: 160, onAnchorLost: () => setOpen(false) });
  const project = projectGroupKey(task.project);

  useEffect(() => { if (open) setFilter(''); }, [open]);
  useOverlayLayer({ passOutsideClick: true, open, refs: [menuRef, btnRef], onClose: () => setOpen(false) });

  // The task's own project may be missing from the registry (race, legacy
  // data) — include it so the list always shows the true current value.
  const options = project && !projectNames.includes(project)
    ? [...projectNames, project].sort((a, b) => a.localeCompare(b))
    : projectNames;
  const q = filter.trim().toLowerCase();
  const shown = q ? options.filter((n) => n.toLowerCase().includes(q)) : options;

  const pick = (name: string) => {
    if (name !== project) onUpdate(task.id, { project: name });
    setOpen(false);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="btn btn-sm btn-ghost tp-cell-edit-btn"
        title="Move to project"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
      >
        <span className="badge tp-proj-pill">
          <span className="wn-glyph">{project ? ICONS.ICON_FOLDER : ICONS.ICON_INBOX}</span>
          <span className="tp-proj-name">{projectDisplayName(project)}</span>
          <ProjectSourceBadge source={project ? sourceByName.get(project.toLowerCase()) : undefined} />
        </span>
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="tp-proj-popover wn-overlay wn-menu"
          style={menuPlacementStyle(placement)}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {options.length > 6 && (
            <MicInput fieldClassName="tp-proj-filter-field mic-field-compact" data-no-draft="search"
              className="tp-proj-filter is-sm"
              placeholder="Filter projects…"
              value={filter}
              setText={setFilter}
              autoFocus
            />
          )}
          {/* The options are a listbox of their own: the filter field above is not one of them. */}
          <div className="tp-opt-list" role="listbox" aria-label="Project">
            {(!q || 'inbox'.includes(q)) && (
              <button type="button" role="option" aria-selected={project === ''} className="tp-pri-opt wn-pick-row" onClick={() => pick('')}>
                <span className="wn-glyph">{ICONS.ICON_INBOX}</span> Inbox
              </button>
            )}
            {shown.map((name) => (
              <button
                key={name}
                type="button"
                role="option"
                aria-selected={project === name}
                className="tp-pri-opt wn-pick-row"
                onClick={() => pick(name)}
              >
                <span className="wn-glyph">{ICONS.ICON_FOLDER}</span> {projectDisplayName(name)}
              </button>
            ))}
          </div>
          {q && shown.length === 0 && <EmptyState size="row" title="No matching project" />}
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * The row's open ↔ Completed toggle — the SAME circle the home list draws
 * (useTaskCircle: grey = no session, blue = session attached, pulsing = running,
 * green check = done), so a task reads the same on both surfaces. A component,
 * not a branch of `row()`, because the colour subscribes to live session status.
 */
/** The tags the display rules show (hidden ones stay in the tag editor only). */
function TagsCell({ colId, task }: { colId: string; task: Task }) {
  const shown = useShownTags(task.tags, task);
  const { compiled } = useTagDisplay();
  return (
    <span data-col={colId} className="tp-cell-tags" title={shown.join(', ')}>
      {shown.length === 0
        ? <span className="tp-cell-empty">–</span>
        : shown.map((tag) => <TagChip key={tag} tag={tag} inline valueOnly={compiled.valueOnly(tag)} href={compiled.linkFor(tag)} />)}
    </span>
  );
}

function RowCircle({ task, onToggleComplete }: { task: Task; onToggleComplete: (id: string, drawnDone: boolean) => void }) {
  const circleClass = useTaskCircle(task);
  const isDone = task.status === 'done';
  return (
    <button
      type="button"
      className={`tp-status-circle task-phase-icon-btn ${circleClass}`}
      title={isDone ? 'Done — click to reopen' : 'Click to complete'}
      aria-label={isDone ? 'Reopen' : 'Mark complete'}
      onClick={(e) => { e.stopPropagation(); onToggleComplete(task.id, isDone); }}
    >
      {ICONS.binaryPhaseIcon(isDone, task.phase, taskUserState(task))}
    </button>
  );
}

/** Column header cell — click cycles asc → desc → off; no key = plain label. */
function Th({ label, k, sort, onSortChange }: {
  label: string;
  k?: TpSortKey;
  sort: TpSort | null;
  onSortChange: (s: TpSort | null) => void;
}) {
  if (!k) return <span className="tp-th tp-th-static">{label}</span>;
  const active = sort?.key === k;
  const cycle = () => {
    if (!active) onSortChange({ key: k, dir: 'asc' });
    else if (sort!.dir === 'asc') onSortChange({ key: k, dir: 'desc' });
    else onSortChange(null);
  };
  return (
    <button
      type="button"
      className="tp-th"
      aria-pressed={active}
      aria-label={active ? `${label}, sorted ${sort!.dir === 'asc' ? 'ascending' : 'descending'}` : undefined}
      onClick={cycle}
      title={`Sort by ${label}`}
    >
      {label}
      {active && <span className="tp-th-arrow" data-dir={sort!.dir} aria-hidden="true">{ICONS.ICON_CHEVRON_DOWN}</span>}
    </button>
  );
}

/** Dense Asana-style task table: sticky sortable header, inline-editable cells,
 *  optional project grouping with per-group ghost add rows. */
export function TasksPageTable({
  tasks,
  activeProject,
  sourceByName,
  onToggleComplete,
  onDelete,
  onCreate,
  onUpdate,
  favoriteByName,
  onToggleFavorite,
  onProjectChanged,
  projectMenuExtras,
  sort,
  onSortChange,
  columns = TP_DEFAULT_COLUMNS,
  onColumnsChange,
  grouped,
  collapsed,
  onToggleGroup,
  projectOrder,
}: TasksPageTableProps) {
  const navigate = useNavigate();
  // ONE registry read for the whole table (see ProjectCell).
  const { projectNames } = useProjectRegistry();
  const openTask = useOpenTask();
  // The row menu's "Details": the task on Home with its details popup open.
  const openTaskDetail = (taskId: string) => openTask(taskId, { detail: true });
  const isAll = activeProject === null;
  const showGroups = isAll && grouped;
  const showPriority = useShowPriority();
  // ONE list drives the header cells, the row cells AND the grid tracks (as a CSS
  // variable on the scroller), so a cell/track mismatch cannot happen: dropping a
  // column drops all three at once.
  const scope = useMemo(() => ({ isAll, showPriority }), [isAll, showPriority]);
  const visible = useMemo(() => visibleColumns(columns, scope), [columns, scope]);
  const gridStyle = useMemo(
    () => ({ '--tp-cols': gridTemplate(visible) }) as React.CSSProperties,
    [visible],
  );
  // Relative times ("3h ago") move with the minute clock in their own cell (TableTimeCell), so a
  // minute draws only the cells whose words change, never the whole table (minute-clock.ts).

  // ── ghost add-row state (keyed by group so only one ghost is editing) ──
  const [addingIn, setAddingIn] = useState<string | null>(null);
  // Each group's ghost row keeps its own half-typed title until it is created or cleared with Esc.
  const ghostDraft = useDraft(addingIn === null ? null : draftKey('quick-task', 'tasks-table', addingIn));
  const { text: draft, setText: setDraft } = ghostDraft;
  const ghostKeyRef = useRef(ghostDraft.key);
  ghostKeyRef.current = ghostDraft.key;
  const inputRef = useRef<HTMLInputElement>(null);
  const ghostMic = useRef<BoxMicHandle | null>(null);
  // The group the Enter was pressed in: the create may wait for a title still being dictated.
  const ghostProject = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (addingIn !== null) inputRef.current?.focus();
  }, [addingIn]);

  const createGhostNow = () => {
    const title = draft.trim();
    if (!title) return;
    const project = ghostProject.current;
    const sentKey = ghostDraft.key;
    ghostMic.current?.clear();
    setDraft('');
    // A refused create puts the title back in its own group's draft, unless
    // something new was typed there meanwhile.
    void Promise.resolve(onCreate(title, project)).catch(() => {
      if (sentKey === ghostKeyRef.current) setDraft((cur) => cur || title);
      else if (sentKey && !readDraft(sentKey)) writeDraft(sentKey, title);
    });
    inputRef.current?.focus(); // re-arm for rapid entry
  };
  // Enter waits for a title still being dictated; another group's row never takes that wait.
  const ghostGate = useSendAfterDictation([ghostMic], createGhostNow, ghostDraft.key);

  const handleGhostKey = (e: KeyboardEvent<HTMLInputElement>, project: string | undefined) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      ghostDraft.clear();
      setAddingIn(null);
    } else if (e.key === 'Enter') {
      ghostProject.current = project;
      ghostGate.send();
    }
  };

  // Its pages delete through the Undo stack (useUndoableTaskActions): held, with an Undo toast,
  // so no confirm, as from a row's menu on Home.
  const confirmDelete = useCallback(async (task: Task) => {
    onDelete(task.id);
  }, [onDelete]);

  const handleDelete = useCallback((e: MouseEvent, task: Task) => {
    e.stopPropagation();
    void confirmDelete(task);
  }, [confirmDelete]);

  const openSession = useCallback((sessionId: string) => {
    openSessionOnHome(sessionId, navigate);
  }, [navigate]);

  // Group-header "+" — sessions live ONLY on the home columns, so /tasks can't open
  // one in place. Same bridge the session pills use one line up: dispatch, then
  // navigate home where MainPage (always mounted) has already grown the draft.
  const openDraftForProject = useCallback((project: string) => {
    openDraftSessionOnHome(project, navigate);
  }, [navigate]);

  const sorted = useMemo(() => sortTasks(tasks, sort), [tasks, sort]);
  const groups = useMemo(
    () => (showGroups ? groupTasksByProject(sorted, projectOrder) : null),
    [showGroups, sorted, projectOrder],
  );

  const ghostRow = (project: string | undefined, keySuffix: string) => {
    const scopeLabel = project === undefined
      ? (isAll || activeProject === '' ? 'Inbox' : projectDisplayName(activeProject))
      : projectDisplayName(project);
    const ghostKey = `ghost:${keySuffix}`;
    const editing = addingIn === ghostKey;
    return (
      <div
        key={ghostKey}
        className={`tp-ghost${editing ? ' editing' : ''}`}
        data-testid="tasks-ghost-row"
        onClick={() => { if (!editing) setAddingIn(ghostKey); }}
      >
        <span className="tp-cell-title">
          <span className="tp-gplus wn-text-icon">{ICONS.ICON_PLUS}</span>
          {editing ? (
            <MicField inline fieldClassName="tp-ghost-field mic-field-compact" boxRef={inputRef} text={draft} setText={setDraft} handleRef={ghostMic} target={ghostDraft.key}>
              <input
                ref={inputRef}
                className="tp-ghost-input"
                data-draft-key={ghostDraft.key ?? undefined}
                placeholder="Task title"
                title="Enter creates the task, Esc closes the row"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => handleGhostKey(e, project)}
                // Leaving the row closes it, but a title being dictated keeps it open for its words.
                onBlur={() => { if (!ghostMic.current?.busy()) setAddingIn(null); }}
              />
            </MicField>
          ) : (
            <span className="tp-ghost-text">New task… ({scopeLabel})</span>
          )}
        </span>
      </div>
    );
  };

  const row = (t: Task) => {
    return (
      <div key={t.id} className={`tp-row${t.status === 'done' ? ' done' : ''}`} data-peek-row="" data-task-id={t.id} data-win-key={t.id}>
        <span className="tp-cell-title">
          {/* Same two red marks as the home list, in the row's left gutter: a solid
              dot = unread agent output (clears when the task is opened), a hollow
              ring = the task is at NEED_ACTION and waits on the human. */}
          {t.status !== 'done' && (t.unread ? (
            <span className="task-unread-dot" role="img" aria-label="Unread — agent output you haven't seen" title="Unread — click to open and mark read" />
          ) : taskNeedsAction(t) && (
            <span className="task-unread-dot task-attention-dot" role="img" aria-label="Needs your action" title="Needs your action" />
          ))}
          <RowCircle task={t} onToggleComplete={onToggleComplete} />
          <button
            type="button"
            className={`tp-row-title wn-title${t.walnut_agent ? ' walnut-task-title' : ''}`}
            onClick={() => openTask(t.id)}
          >
            {orgDisplayTitle(t)}
          </button>
          <SyncIndicator task={t as TaskListProjection} />
          {/* hover quick actions — delete / kebab. Session opens via its pill. */}
          <span className="tp-row-acts">
            <button
              type="button"
              className="btn btn-icon btn-sm btn-danger"
              title="Delete task"
              onClick={(e) => void handleDelete(e, t)}
            >
              {ICONS.ICON_TRASH}
            </button>
            {/* Shared task menu — the ⋮ button AND the row's right-click (it
                self-attaches to the [data-task-id] ancestor, replacing the
                browser context menu — same one-menu-two-paths pattern as the
                home panel rows). Only HEAD-stable props are passed. */}
            <TaskKebabMenu
              task={t}
              isFocused={false}
              isPinned={false}
              isDone={t.status === 'done'}
              onExpandDetail={(task) => openTaskDetail(task.id)}
              onSetPriority={(id, p) => onUpdate(id, { priority: p })}
              onOpenSession={openSession}
              onSetDate={(id, d) => onUpdate(id, { due_date: d ?? '' })}
              // `?? ''` is the clear convention the store understands (task-manager
              // does `updates.start_date || undefined`); forwarding the picker's raw
              // null stored a null instead of deleting the field, and diverged from
              // MainPage's handleSetStartDate + this menu's own due-date handler.
              onSetStartDate={(id, d) => onUpdate(id, { start_date: d ?? '' })}
              onDelete={() => void confirmDelete(t)}
            />
          </span>
        </span>
        {visible.map((col) => cell(col, t))}
      </div>
    );
  };

  /** One optional-column cell. Wrapped so each column owns exactly one grid track. */
  const cell = (col: TpColumnDef, t: Task): ReactNode => {
    switch (col.id) {
      case 'priority':
        return <span key={col.id} data-col={col.id}><PriorityCell task={t} onUpdate={onUpdate} /></span>;
      case 'phase':
        return (
          <span key={col.id} data-col={col.id} className={`tp-cell-phase ph-${t.phase.toLowerCase()}`}>
            {taskStatusLabel(t)}
          </span>
        );
      case 'due':
        return (
          <span key={col.id} data-col={col.id} className={`tp-cell-due${isOverdue(t.due_date) && t.status !== 'done' ? ' overdue' : ''}`}>
            {/* DatePicker popover handles flip/clamp; trigger inherits cell style */}
            <span className="tp-due-picker" onClick={(e) => e.stopPropagation()}>
              <DatePicker
                date={t.due_date}
                onChange={(d) => onUpdate(t.id, { due_date: d ?? '' })}
                ghostWhenEmpty
              />
            </span>
          </span>
        );
      case 'start':
        return (
          <span key={col.id} data-col={col.id} className="tp-cell-due">
            <span className="tp-due-picker" onClick={(e) => e.stopPropagation()}>
              <DatePicker
                date={t.start_date}
                onChange={(d) => onUpdate(t.id, { start_date: d ?? '' })}
                label="Start"
                ghostWhenEmpty
              />
            </span>
          </span>
        );
      case 'session':
        return (
          <span key={col.id} data-col={col.id} className="tp-cell-session">
            {/* Shared pill — same status text/classes as every other surface
                (specs assert .task-session-pill contains Running/Idle here).
                Clickable: one click opens the session on the home columns. */}
            <TaskSessionPill task={t} onOpenSession={openSession} />
          </span>
        );
      case 'project':
        return (
          <span key={col.id} data-col={col.id}>
            <ProjectCell task={t} sourceByName={sourceByName} projectNames={projectNames} onUpdate={onUpdate} />
          </span>
        );
      case 'tags':
        return <TagsCell key={col.id} colId={col.id} task={t} />;
      case 'created':
      case 'updated':
      case 'completed': {
        const iso = col.id === 'created' ? t.created_at : col.id === 'updated' ? taskMovedAt(t) : t.completed_at;
        return <TableTimeCell key={col.id} colId={col.id} iso={iso} />;
      }
    }
  };

  const groupHeader = (project: string, groupTasks: Task[], isCollapsed: boolean) => {
      return (
        <Fragment key={`grp:${project || '·inbox·'}`}>
          <div
            className={`tp-group-header${isCollapsed ? ' closed' : ''}`}
            data-win-key={`grp:${project || '·inbox·'}`} data-fit-header=""
            data-testid="tasks-group-header"
            data-project={project}
            data-group-project={project}
            onClick={() => onToggleGroup(project)}
          >
            <DisclosureChevron open={!isCollapsed} className="tp-group-chevron" />
            <span className="tp-group-icon wn-glyph">{project ? ICONS.ICON_FOLDER : ICONS.ICON_INBOX}</span>
            <span className="tp-group-name wn-title" data-fit-title="">{projectDisplayName(project)}</span>
            {project && <ProjectSourceBadge source={sourceByName.get(project.toLowerCase())} />}
            <span className="tp-group-count">{groupTasks.length}</span>
            {/* One-click "+" → a draft session in this project, the same control (and
                the same aria-label) as the home panel's project header. Named
                projects only, for the same reason as the kebab below: the launch
                seeds the project's default folder and Inbox has no registry row.
                Wrapped so the hover-reveal CSS can address it alongside the kebab. */}
            {project && (
              <span className="tp-group-plus-wrap">
                <ProjectPlusMenu project={project} onAddSession={openDraftForProject} />
              </span>
            )}
            {/* Same project menu as the rail (⋮ + right-click). Inbox has no
                registry row to rename/delete, so named projects only. */}
            {project && (
              <ProjectKebabMenu
                project={project}
                isFavorite={favoriteByName.has(project.toLowerCase())}
                onToggleFavorite={onToggleFavorite}
                onChanged={onProjectChanged}
                rowSelector="[data-group-project]"
                wrapClassName="tp-group-kebab-wrap"
                btnClassName="btn btn-icon btn-sm"
                {...(projectMenuExtras ? { extraItems: projectMenuExtras(project) } : {})}
              />
            )}
          </div>
        </Fragment>
      );
  };

  // ── flatten to the scroller's actual child sequence ──
  // Grouped mode already produced a FLAT run of children (header, rows, ghost, next
  // header, …) because each group was a Fragment. Making that list explicit is what
  // lets a window be a slice: item heights are known (a row's once measured), so offsets are arithmetic.
  const { items, groupAt } = useMemo(() => {
    const out: TableItem[] = [];
    // Which group header each item belongs to. Needed because `.tp-group-header` is
    // `position: sticky` — see the pinned header in the windowed branch below.
    const owner: number[] = [];
    if (groups) {
      for (const { project, tasks: groupTasks } of groups) {
        const isCollapsed = collapsed.has(project);
        const head = out.length;
        out.push({
          kind: 'group', key: `grp:${project || '·inbox·'}`, h: GROUP_H,
          project, tasks: groupTasks, collapsed: isCollapsed,
        });
        owner.push(head);
        if (isCollapsed) continue;
        for (const t of groupTasks) { out.push({ kind: 'row', key: t.id, h: ROW_H, task: t }); owner.push(head); }
        out.push({
          kind: 'ghost', key: `ghost:${project || '·inbox·'}`, h: GHOST_H,
          project, keySuffix: project || '·inbox·',
        });
        owner.push(head);
      }
    } else {
      out.push({ kind: 'ghost', key: 'ghost:top', h: GHOST_H, project: undefined, keySuffix: 'top' });
      owner.push(-1);
      for (const t of sorted) { out.push({ kind: 'row', key: t.id, h: ROW_H, task: t }); owner.push(-1); }
    }
    return { items: out, groupAt: owner };
  }, [groups, collapsed, sorted]);

  const windowed = items.length > WINDOW_MIN_ITEMS;
  const scrollRef = useRef<HTMLDivElement>(null);
  // Prefix sums: offsets[i] is item i's top edge, and the last entry is the total.
  const { offsets, range: [winStart, winEnd] } = useTableWindow(scrollRef, items, windowed);

  const renderItem = (it: TableItem): ReactNode => {
    if (it.kind === 'group') return groupHeader(it.project, it.tasks, it.collapsed);
    if (it.kind === 'row') return row(it.task);
    return ghostRow(it.project, it.keySuffix);
  };

  let body: ReactNode;
  if (groups && groups.length === 0) {
    body = <EmptyState title="No tasks here yet" hint={'Use "New task" to create one.'} />;
  } else if (!groups && sorted.length === 0) {
    body = (
      <>
        {ghostRow(undefined, 'top')}
        <EmptyState title="No tasks here yet" hint={'Use the "New task…" row above, or the New task key.'} />
      </>
    );
  } else if (!windowed) {
    body = items.map(renderItem);
  } else {
    // Spacers stand in for the items that are not rendered, so the scrollbar and every
    // scroll offset stay exactly what they would be with the whole list present.
    const from = Math.max(0, Math.min(winStart, items.length - 1));
    const to = Math.max(from, Math.min(winEnd, items.length - 1));
    // A sticky element that isn't in the DOM can't stick. `.tp-group-header` is
    // `position: sticky; top: 32px`, so once you scroll more than OVERSCAN rows into a
    // project its header leaves the slice and the pinned project name silently
    // disappears — measured: at scrollTop 40000 there was no header in the document at
    // all, so the table told you nothing about which project you were reading. Every
    // row was still correct, which is exactly why a speed-only check passes this.
    // Fix: when the covering header is above the window, render it as the FIRST child
    // (so a real header later in DOM order paints over it, matching how these headers
    // already replace each other) and take its height out of the leading spacer, which
    // keeps the total height and every offset unchanged.
    const headIdx = groupAt[from] ?? -1;
    const pinned = headIdx >= 0 && headIdx < from ? items[headIdx] : null;
    body = (
      <>
        {pinned && renderItem(pinned)}
        <div style={{ height: offsets[from] - (pinned ? offsets[headIdx + 1] - offsets[headIdx] : 0) }} aria-hidden="true" />
        {items.slice(from, to + 1).map(renderItem)}
        <div style={{ height: offsets[items.length] - offsets[to + 1] }} aria-hidden="true" />
      </>
    );
  }

  return (
    <div className="tp-table-scroll" data-testid="tasks-table" ref={scrollRef} style={gridStyle}>
      <div className="tp-thead">
        <Th label="Title" k="title" sort={sort} onSortChange={onSortChange} />
        {visible.map((col) => (
          <Th key={col.id} label={col.label} k={col.sortKey} sort={sort} onSortChange={onSortChange} />
        ))}
        {onColumnsChange && (
          <TasksColumnsMenu columns={columns} scope={scope} onChange={onColumnsChange} />
        )}
      </div>
      {body}
    </div>
  );
}

/** A timestamp cell ("3h ago", then a date): its own minute clock, so it alone draws when its words change. */
function TableTimeCell({ colId, iso }: { colId: string; iso: string | undefined | null }) {
  const text = useMinuteValue((now) => formatTableTime(iso, now));
  return (
    <span data-col={colId} className="tp-cell-time" title={fullTime(iso)}>
      {text || <span className="tp-cell-empty">–</span>}
    </span>
  );
}
