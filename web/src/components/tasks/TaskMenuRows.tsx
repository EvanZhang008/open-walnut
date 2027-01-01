/**
 * The task half of every task ⋮ menu, defined once so that the sidebar's menu and the
 * session's menu stay the same. The board's row menu
 * (TaskKebabMenu: Home's task panel and its status sections, the Focus cards, the Tasks
 * table) and the session panel's menu (TaskQuickActions) both render THIS list, in this
 * order; tests/web/task-menu-one-definition.test.ts fails on a menu that renders these
 * rows itself.
 *
 * A row differs between the two only where its surface lacks the thing it acts on, and
 * each such row says so below: Start Session (a session menu's task already has one),
 * Select… and the list moves (only a list has a selection and an order), Quote in
 * session (pointless into the task's own session).
 *
 * The list is a big menu (standard.md, "Big menus"): the everyday rows first (snooze, watch,
 * details, Status, Pin to) with no rule between them, then ONE rule and the collapsed groups
 * (Dates, More fields, Move & transfer, Team), then the danger section (Delete task) under its
 * own rule, last. A host that holds more than the task (the session menu) heads this list with
 * the task's name for it (`heading`). tests/web/menu-shape.test.ts and
 * tests/e2e/browser/big-menu-shape.spec.ts keep it so.
 *
 * Every move of the task's work sits under ONE row, Move & transfer, whether it moves
 * the task or its host: its project, its host, a transfer
 * to another engine or host, its place in the list, and the service it syncs to. Team
 * (leading and adopting) is not a move and keeps its own row.
 */
import type { ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import type { FocusTier } from '@/api/focus';
import * as ICONS from '../common/Icons';
import { getIntegrationMeta, useIntegrations } from '@/hooks/useIntegrations';
import { resolveTaskSessionId } from '@/utils/session-status';
import { useActiveSessionId } from '@/stores/active-session';
import { KebabGroup } from '@/components/sessions/KebabGroup';
import { datesHint } from '@/components/sessions/kebab-dates-hint';
import { MoveToProjectSection, TaskActionMenuItems, TaskSnoozeRow } from './TaskKebabMenu';
import { TaskStatusMenuSection } from './TaskStatusControl';
import { BackgroundMenuItem, WatchMenuItem } from './WatchToggle';
import { QuoteInSessionItem } from './QuoteInSessionItem';
import { TeamMenuItems } from './TeamMenuItems';
import { AddToTopicMenuItem } from '@/components/topics/topic-entry';
import { TaskSyncMenuRows } from './TaskSyncMenuRows';
import { PluginFieldsSection, usePluginTaskFields } from './PluginFieldPicker';
import { MoveHostMenuItems } from '@/components/transfer/MoveHostMenuItems';
import { TransferMenuItem } from '@/components/transfer/TransferMenuItem';
import { WorkspaceMenuSection } from '@/components/workspaces/WorkspaceMenuSection';
import { hasMemoryAndInstructions } from '@/components/org/AgentMemoryPanel';
import { useExperimental } from '@/hooks/useExperimental';
import { useTaskListSelect } from '@/contexts/TasksContext';
import { directorEntry } from './team-menu-model';
import { projectGroupKey } from '@/utils/project-display';
import { MenuHeading } from '@/components/common/MenuHeading';

/** Start Session's play mark, drawn (a ▶︎ glyph reads as a menu arrow). */
const START_ICON = (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><path d="M2 1.2v7.6L8.6 5z" /></svg>
);

/** The list half: what only a task LIST can do with its row. */
export interface TaskMenuListActions {
  onStartSelect?: (id: string) => void;
  onUnparent?: (id: string) => void;
  onMoveUp?: (id: string) => void;
  onMoveDown?: (id: string) => void;
  onUngroup?: (id: string) => void;
  isGroupHidden?: boolean;
  onUnhideGroup?: (groupId: string) => void;
}

export interface TaskMenuRowsProps {
  task: Task & { has_synced?: boolean; ms_todo_id?: string };
  isPinned: boolean;
  pinnedTier?: FocusTier | null;
  /** The host's own reading of done; default the task's phase. */
  isDone?: boolean;
  /** Close the host menu. */
  close: () => void;
  onSetStartDate?: (date: string | null) => void;
  onSetDate?: (date: string | null) => void;
  onSetPhase?: (id: string, phase: string) => void;
  onSetWaitUntil?: (id: string, waitUntil: string) => void;
  onSetPriority?: (priority: string) => void;
  onPinTask?: () => void | Promise<boolean | void>;
  onUnpinTask?: () => void;
  onSetTier?: (tier: FocusTier) => void;
  onMoveToProject?: (project: string) => void;
  /** The task's details: open (or close, when `open`). */
  detail?: { open?: boolean; onToggle: () => void };
  /** Main's, a lead's or a VP's Memory & instructions. */
  onOpenMemory?: () => void;
  /** A Director's ORG rules and memory (none while experiment `org_rules_panel` is off): any Director, at any depth. */
  onOpenOrgRules?: () => void;
  /** A task with no session yet. */
  onStartSession?: () => void;
  list?: TaskMenuListActions;
  onDelete?: () => void;
  /** The phone's short menu: snooze, watch, details, status and pin choices. */
  phoneMenu?: boolean;
  /** Watch is on the surface itself (the session header's eye among its window buttons): no row for it here. */
  watchOutside?: boolean;
  /** The section's name, where the menu holds more than the task (the session menu's "Task"). */
  heading?: string;
}

function Item({ icon, children, onClick, className, testId }: {
  icon: ReactNode; children: ReactNode; onClick: () => void; className?: string; testId?: string;
}) {
  return (
    <button
      type="button"
      className={`task-kebab-item${className ? ` ${className}` : ''}`}
      data-testid={testId}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
    >
      <span className="task-kebab-icon">{icon}</span>
      <span>{children}</span>
    </button>
  );
}

export function TaskMenuRows(p: TaskMenuRowsProps) {
  const { task, close, list } = p;
  const integrations = useIntegrations();
  const activeSessionId = useActiveSessionId();
  const isDone = p.isDone ?? (task.status === 'done' || task.phase === 'COMPLETE');
  const ownSession = resolveTaskSessionId(task);
  const fields = usePluginTaskFields();
  const act = (fn: () => void) => () => { fn(); close(); };
  // Whether it is a Director now: a kept answer from the list, not a read of the whole store.
  const rulesFor = !!p.onOpenOrgRules;
  // A Director's own MEMORY.md opens in Memory & instructions too, behind session_context_layers.
  const directorMemory = useExperimental('session_context_layers') && !!p.onOpenMemory && !hasMemoryAndInstructions(task);
  const isDirector = useTaskListSelect(({ tasks }) => (rulesFor || directorMemory ? !!directorEntry(tasks, task)?.isDirector : false), [rulesFor, directorMemory, task]);

  return (
    <>
      {p.heading && <MenuHeading testId="task-menu-heading">{p.heading}</MenuHeading>}
      {p.onSetStartDate && <TaskSnoozeRow task={task} onSetStartDate={p.onSetStartDate} afterAction={close} />}
      {!p.watchOutside && <WatchMenuItem task={task} afterAction={close} />}
      {/* The phone's short menu has no Move & transfer group, so Background keeps its row there. Transfer has none: with one
          more row the menu no longer fits a small screen, and the message box's + menu offers it (transfer-plus-action.tsx). */}
      {p.phoneMenu && <BackgroundMenuItem task={task} afterAction={close} />}
      {/* A session menu's task already has its session: the row would launch a second one. */}
      {p.onStartSession && !isDone && !ownSession && (
        <Item icon={START_ICON} onClick={act(p.onStartSession)}>Start Session</Item>
      )}
      {p.detail && (
        <Item icon={ICONS.ICON_INFO} onClick={act(p.detail.onToggle)}>
          {p.detail.open ? 'Close task details' : 'Task details'}
        </Item>
      )}
      {p.onOpenMemory && (hasMemoryAndInstructions(task) || (directorMemory && isDirector)) && (
        <Item icon={ICONS.ICON_NOTE} onClick={act(p.onOpenMemory)} testId="kebab-memory-instructions">Memory &amp; instructions</Item>
      )}
      {p.onOpenOrgRules && isDirector && (
        <Item icon={ICONS.ICON_NOTE} onClick={act(p.onOpenOrgRules)} testId="kebab-org-rules">ORG rules &amp; memory…</Item>
      )}
      {/* Quoting a task into its own session hands it what it already is. */}
      {!p.phoneMenu && !(activeSessionId && activeSessionId === ownSession) && <QuoteInSessionItem task={task} onDone={close} />}
      {/* Only a list has a selection to start. */}
      {!p.phoneMenu && list?.onStartSelect && (
        <Item icon={ICONS.ICON_CHECK} onClick={act(() => list.onStartSelect!(task.id))}>Select…</Item>
      )}

      <TaskStatusMenuSection task={task} onSetPhase={p.onSetPhase} onSetWaitUntil={p.onSetWaitUntil} afterAction={close} />

      <TaskActionMenuItems
        task={task}
        part="pin"
        firstLevelPin
        isPinned={p.isPinned}
        pinnedTier={p.pinnedTier}
        isDone={isDone}
        onPinTask={p.onPinTask}
        onUnpinTask={p.onUnpinTask}
        onSetTier={p.onSetTier}
        afterAction={close}
      />

      {/* First level, on a phone too: keeping one task of a synced project to oneself must be found without looking for it. */}
      <TaskSyncMenuRows task={task} afterAction={close} />

      {!p.phoneMenu && (<>
        {/* The collapsed groups, after the one rule: Dates and plugin fields (such as the sprint)
            keep their own groups, separate from Pin to. */}
        <div className="task-kebab-divider" />
        {(p.onSetStartDate || p.onSetDate) && (
          <KebabGroup label="Dates" hint={datesHint(task)} icon={ICONS.ICON_CALENDAR} testId="kebab-group-dates">
            <TaskActionMenuItems
              task={task}
              part="dates"
              isPinned={p.isPinned}
              pinnedTier={p.pinnedTier}
              isDone={isDone}
              onSetDate={p.onSetDate}
              onSetStartDate={p.onSetStartDate}
              afterAction={close}
              startLabel="Start"
            />
          </KebabGroup>
        )}

        {/* Plugin-declared task fields (manifest taskFields), e.g. a tracker's Sprint: only when
            a plugin declares one. The task's details show them too (PluginFieldPills). */}
        {fields.length > 0 && (
          <KebabGroup label="More fields" hint={fields.map((f) => f.label.toLowerCase()).join(' · ')} icon={ICONS.ICON_NOTE} testId="kebab-group-fields">
            <PluginFieldsSection task={task} afterAction={close} />
          </KebabGroup>
        )}

        {/* Priority (only with Settings → Tasks → Show task priority) is its own setting too. */}
        <TaskActionMenuItems task={task} part="priority" isPinned={p.isPinned} isDone={isDone} onSetPriority={p.onSetPriority} afterAction={close} />

        {/* Its hint names the rare rows it took in (Background, Add to topic), so they are found (the UI review, 2026-11-22). */}
        <KebabGroup label="Move & transfer" hint="project · host · background · topic" icon={ICONS.ICON_FOLDER_OUTLINE} testId="kebab-group-move">
          {/* Background: long-running work held at the foot of the list whatever its state, a
              place in the list like the moves below (a rare row: the UI audit, 2026-11-22). */}
          <BackgroundMenuItem task={task} afterAction={close} />
          {p.onMoveToProject && <MoveToProjectSection current={projectGroupKey(task.project)} onMove={p.onMoveToProject} afterAction={close} />}
          <MoveHostMenuItems task={task} afterAction={close} />
          <TransferMenuItem task={task} afterAction={close} />
          {/* A topic (a group chat) is one more place the task shows. */}
          <AddToTopicMenuItem task={task} afterAction={close} />
          <ListMoves task={task} list={list} close={close} />
          {/* Where the task shows in Focus is a place in the list too. */}
          {list?.onUnhideGroup && task.group_id && list.isGroupHidden && (
            <Item icon={ICONS.ICON_EYE} onClick={act(() => list.onUnhideGroup!(task.group_id!))}>Unhide folder in Focus</Item>
          )}
          <TaskSourceRow task={task} integrations={integrations} afterAction={close} />
        </KebabGroup>

        {/* Who works on it. */}
        <TeamMenuItems task={task} afterAction={close} />

        {/* A sync that failed or has not happened yet needs to be seen, outside the group. */}
        <TaskSyncWarning task={task} integrations={integrations} />

        {/* The task's isolated workspace: details, Retry, Remove workspace… */}
        <WorkspaceMenuSection task={task} afterAction={close} />

        {/* The danger section: last, alone under its own rule, and named for what it deletes. */}
        {p.onDelete && (<>
          <div className="task-kebab-divider" />
          <Item icon={ICONS.ICON_TRASH} onClick={act(p.onDelete)} className="task-kebab-item-danger" testId="task-menu-delete">Delete task</Item>
        </>)}
      </>)}
    </>
  );
}

/** The list's own moves (only a list has an order and folders): left out of a parent, up, down, out of a folder. */
function ListMoves({ task, list, close }: { task: Task; list?: TaskMenuListActions; close: () => void }) {
  if (!list) return null;
  const row = (icon: ReactNode, label: string, fn: (id: string) => void) => (
    <Item key={label} icon={icon} onClick={() => { fn(task.id); close(); }}>{label}</Item>
  );
  return (
    <>
      {list.onUnparent && task.parent_task_id && row(ICONS.ICON_ARROW_LEFT, 'Move left', list.onUnparent)}
      {list.onMoveUp && row(ICONS.ICON_ARROW_UP, 'Move up', list.onMoveUp)}
      {list.onMoveDown && row(ICONS.ICON_ARROW_DOWN, 'Move down', list.onMoveDown)}
      {list.onUngroup && task.group_id && row(ICONS.ICON_FOLD_TAKE_OUT, 'Remove from folder', list.onUngroup)}
    </>
  );
}

type IntegrationList = ReturnType<typeof useIntegrations>;
type SourceTask = Task & { has_synced?: boolean; ms_todo_id?: string };

function sourceFacts(task: SourceTask, integrations: IntegrationList) {
  const sourceMeta = task.source ? getIntegrationMeta(integrations, task.source) : undefined;
  const local = task.source === 'local';
  // has_synced is the server-precomputed `!!task.ext?.[task.source]` for the minimal list
  // payload (ext is dropped there); ms_todo_id is the pre-ext marker of that one source.
  const synced = !!task.source && !local && (
    !!task.ext?.[task.source] || !!task.has_synced || (task.source === 'ms-todo' && !!task.ms_todo_id)
  );
  return {
    badge: local ? 'L' : (sourceMeta?.badge ?? task.source?.charAt(0).toUpperCase()),
    name: local ? 'Local' : (sourceMeta?.name ?? task.source ?? 'external'),
    status: task.sync_error ? 'sync error' : synced || local || !task.source ? '' : 'unsynced',
  };
}

/** A source row's icon: one drawn icon like every menu row (a row is one icon and one text,
 *  without a box), red on a sync error. The row's words name the source; its one-letter mark (L, M,
 *  or ! on an error) stays on `data-source-mark` for whoever reads which integration it is. */
function SourceIcon({ task, mark, icon }: { task: Pick<Task, 'sync_error'>; mark?: string; icon: ReactNode }) {
  return (
    <span className={`task-kebab-icon task-source-icon${task.sync_error ? ' is-error' : ''}`} data-source-mark={task.sync_error ? '!' : mark} aria-hidden="true">
      {task.sync_error ? ICONS.ICON_WARNING : icon}
    </span>
  );
}

/** Where the task comes from, inside Move & transfer (its sync trouble is TaskSyncWarning's): "Open in <service> ↗" when it mirrors
 *  a synced item with a link, else the source's name ("Local", the integration's). */
function TaskSourceRow({ task, integrations, afterAction }: { task: SourceTask; integrations: IntegrationList; afterAction: () => void }) {
  if (!task.source && !task.external_url) return null;
  const f = sourceFacts(task, integrations);
  if (!task.external_url) {
    return (
      <div className="task-kebab-item task-kebab-info" data-testid="kebab-source-row">
        <SourceIcon task={task} mark={f.badge} icon={ICONS.ICON_FILE} />
        {/* A broken or pending sync says so on its own first-level row (TaskSyncWarning). */}
        <span>{f.name}</span>
      </div>
    );
  }
  return (
    <a
      className="task-kebab-item task-kebab-info"
      href={task.external_url}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="kebab-source-link"
      onClick={(e) => { e.stopPropagation(); afterAction(); }}
    >
      <SourceIcon task={task} mark={f.badge} icon={ICONS.ICON_NEW_TAB} />
      <span>Open in {f.name}</span>
    </a>
  );
}

/** The one source fact that earns a first-level row: the sync is broken or pending. */
function TaskSyncWarning({ task, integrations }: { task: SourceTask; integrations: IntegrationList }) {
  const f = sourceFacts(task, integrations);
  if (!f.status) return null;
  return (
    <div className="task-kebab-item task-kebab-info" data-testid="kebab-sync-warning">
      <SourceIcon task={task} mark={f.badge} icon={ICONS.ICON_WARNING} />
      <span>{f.name} ({f.status})</span>
    </div>
  );
}
