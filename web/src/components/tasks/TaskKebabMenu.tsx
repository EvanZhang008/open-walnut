/**
 * TaskKebabMenu — "⋮" dropdown menu for task row actions.
 *
 * Consolidates: source badge, external link, details, priority, star, pin
 * into a single kebab button to reduce visual noise per task row.
 */

import { EmptyState } from '@/components/common/EmptyState';
import { useState, useRef, useEffect, useCallback, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Task, TaskPriority } from '@open-walnut/core';
import { shownTier, type FocusTier } from '@/api/focus';
import * as ICONS from '../common/Icons';
import { DisclosureChevron } from '@/components/controls';
import { useFocusBarContextSafe } from '@/contexts/FocusBarContext';
import { useTaskUndo } from '@/undo/TaskUndoContext';
import { useProjectRegistry } from '@/hooks/useProjectRegistry';
import { useShowPriority } from '@/hooks/useShowPriority';
import { DatePicker, formatDateDisplay, formatStartDateDisplay } from '../common/DatePicker';
import { snoozeWhenWords } from '../common/date-time-pick';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { SnoozeUntilEvent, WAIT_UNTIL_ICON } from './TaskStatusControl';
import { TaskMenuRows } from './TaskMenuRows';
import { AgentMemoryPanel } from '@/components/org/AgentMemoryPanel';
import { useOrgRulesDialog } from '@/components/org/OrgRulesDialog';
import type { DraftTaskField } from '@/components/sessions/draft-column';
import { ICON_MORE } from '@/components/common/Icons';
import { projectDisplayName, projectGroupKey } from '@/utils/project-display';
import { rowAnchorOf, scrollMovedRow, type RowAnchor } from '@/utils/cursor-menu-scroll';
import { PinShortcutChoices, PinTierButton, type PinChoice } from './PinShortcutChoices';
import { MicInput } from '@/components/common/BoxMic';
import { badge, priorityTone } from '@/components/common/badge';

type TaskListProjection = Task & {
  /** Precomputed by fields=list because that projection intentionally omits ext. */
  has_synced?: boolean;
  /** Legacy MS To-Do sync marker retained for pre-ext task records. */
  ms_todo_id?: string;
};

interface TaskKebabMenuProps {
  task: TaskListProjection;
  isFocused: boolean;
  /** Whether the detail pane is actually visible (not just focused/selected). */
  isDetailOpen?: boolean;
  isPinned: boolean;
  pinnedTier?: FocusTier;
  isDone: boolean;
  onExpandDetail?: (task: Task) => void;
  onClearFocus?: () => void;
  onSetPriority?: (id: string, priority: string) => void;
  onPinTask?: (id: string) => void | Promise<boolean | void>;
  onUnpinTask?: (id: string) => void;
  onSetTier?: (id: string, tier: FocusTier) => void;
  /** Accepted for call-site compatibility; the menu no longer has an
   *  open-session row (clicking the task row opens its session). */
  onOpenSession?: (sessionId: string) => void;
  /** Launch a session FOR this task (reusing it). Only rendered when the task
   *  owns no session yet; a task with a session is opened by clicking its row. */
  onStartSession?: (task: Task) => void;
  onSetDate?: (id: string, date: string | null) => void;
  onSetStartDate?: (id: string, date: string | null) => void;
  /** Promote a subtask to top-level (remove parent_task_id). Only shown when task has a parent. */
  onUnparent?: (id: string) => void;
  /** Move task up one slot among its siblings. Pass undefined when task is already first. */
  onMoveUp?: (id: string) => void;
  onMoveDown?: (id: string) => void;
  /** Remove this task from its virtual group. Only shown when task.group_id is set. */
  onUngroup?: (id: string) => void;
  /** True when this task's group is hidden from the Focus area — enables "Unhide group". */
  isGroupHidden?: boolean;
  /** Unhide this task's group back into the Focus area. Only shown when isGroupHidden. */
  onUnhideGroup?: (groupId: string) => void;
  /** Enter multi-select mode with this task picked (to group several tasks). Only on list rows. */
  onStartSelect?: (id: string) => void;
  /** Move this task to another project ('' = Inbox). Renders the "Move to project" section. */
  onMoveToProject?: (id: string, project: string) => void;
  onDelete?: (id: string) => void;
  /** Set the status from the menu's Status row (falls back to the board store). */
  onSetPhase?: (id: string, phase: string) => void;
}

export const TIER_OPTIONS: { value: FocusTier; label: string; icon: ReactNode }[] = [
  { value: 'focus', label: 'Focus', icon: ICONS.ICON_TIER_FOCUS },
  { value: 'satellite', label: 'Satellite', icon: ICONS.ICON_TIER_SATELLITE },
];

// Parked (`wait`) is retired and offered on no menu: a task still stored there reads as
// Satellite (`shownTier` in api/focus.ts).
export const TIER_COLORS: Record<FocusTier, string> = {
  focus: 'var(--accent)',
  satellite: 'var(--tier-satellite, #5856d6)',
};

const PRIORITY_OPTIONS: { value: TaskPriority; icon: string; label: string }[] = [
  { value: 'immediate', icon: '!!', label: 'Immediate' },
  { value: 'important', icon: '!', label: 'Important' },
  { value: 'backlog', icon: '~', label: 'Backlog' },
  { value: 'none', icon: '--', label: 'None' },
];

/**
 * One date field as a collapsed menu row: "Start: Fri" / "Due" with a chevron,
 * and the inline calendar only once the row is clicked. Two always-open
 * calendars used to take ~60% of the menu's height, so every other action sat
 * below the fold on a laptop screen; a date is set far less often than a task
 * is opened, pinned or moved. The menu re-measures itself when the calendar
 * appears (useMenuPlacement observes children), so expanding never clips.
 */
export function KebabDateRow({ label, date, display, onChange, extra, testId, className, icon, withTime }: {
  label: string;
  date: string | undefined | null;
  /** Human form of `date` for the collapsed row; empty when no date is set. */
  display: string;
  onChange: (date: string | null) => void;
  /** Shown under the calendar when open (Snooze until's "Something happens…"). */
  extra?: ReactNode;
  testId?: string;
  className?: string;
  /** Leading icon; the calendar by default. */
  icon?: ReactNode;
  /** The calendar offers the snooze times: "Tomorrow 8 AM / 12 PM / 6 PM" and an hour field
   *  (a start date: Snooze until). */
  withTime?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`task-kebab-date${className ? ` ${className}` : ''}${open ? ' open' : ''}`} data-testid={testId}>
      <button
        type="button"
        className="task-kebab-item task-kebab-date-toggle"
        aria-expanded={open}
        data-choice-exempt="a menu row that opens its sub-rows in place, with the shared DisclosureChevron"
        title={display ? `${label}: ${display}` : undefined}
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
      >
        <span className="task-kebab-icon">{icon ?? ICONS.ICON_CALENDAR}</span>
        <span className="task-kebab-date-label">
          {label}{display ? <>: <b>{display}</b></> : ''}
        </span>
        <DisclosureChevron open={open} />
      </button>
      {open && <DatePicker date={date} onChange={onChange} inline withTime={withTime} />}
      {open && extra}
    </div>
  );
}

/** What a task is snoozed until now: its start date while still to come, and the
 *  watch (an armed trigger) a Waiting task waits on. Empty when neither. */
export function snoozeDisplay(task: Pick<Task, 'start_date' | 'phase' | 'user_status'>): string {
  const start = task.start_date ? formatStartDateDisplay(task.start_date) : '';
  // A timed snooze says its hour ("tomorrow 3:30 PM"), a date-only one its day words as before.
  const time = start && start !== 'Started' ? (snoozeWhenWords(task.start_date!) ?? start) : '';
  const on = task.phase === 'WAITING' ? task.user_status?.waitingOn ?? '' : '';
  const watch = /^A watch:\s*/i.test(on) ? on.replace(/^A watch:\s*/i, '') : '';
  return [time, watch].filter(Boolean).join(' · ');
}

/**
 * The task menu's first action row (2026-11-02, the user: "snooze until should be
 * top ... as it is so important", "can be time and action"): one click opens both
 * kinds of snooze, until a time (the presets and the calendar, the task's start
 * date) and until something happens (the task's session arms a trigger). The
 * closed row reads what is set now. Dates keeps Start and Due as plain dates.
 */
export function TaskSnoozeRow({ task, onSetStartDate, afterAction }: {
  task: Task;
  onSetStartDate: (date: string | null) => void;
  afterAction: () => void;
}) {
  if (task.phase === 'COMPLETE' || task.status === 'done') return null;
  const display = snoozeDisplay(task);
  return (
    <KebabDateRow
      label={display ? 'Snoozed until' : 'Snooze until'}
      testId="task-snooze-row"
      className="task-snooze-row"
      icon={WAIT_UNTIL_ICON}
      withTime
      date={task.start_date}
      display={display}
      onChange={(date) => { onSetStartDate(date); afterAction(); }}
      extra={<SnoozeUntilEvent task={task} afterAction={afterAction} />}
    />
  );
}

/** "Use Walnut's pick: <label>": hands one draft field back to the AI. */
function WalnutPickRow({ pick, afterAction }: {
  pick: { label: string; onPick: () => void } | undefined;
  afterAction: () => void;
}) {
  if (!pick) return null;
  return (
    <button
      type="button"
      className="task-kebab-item task-kebab-walnut-pick"
      onClick={(e) => { e.stopPropagation(); pick.onPick(); afterAction(); }}
    >
      <span className="task-kebab-icon" aria-hidden="true">{ICONS.ICON_SPARKLE}</span>
      <span>Use Walnut's pick: {pick.label}</span>
    </button>
  );
}

/**
 * Shared pin-to-tier / set-priority / set-date blocks — the SAME panel rows the
 * per-task kebab shows, reused by the session panel's kebab (TaskQuickActions)
 * and the multi-select "Group ▸" batch dropdown so there is one definition of
 * these actions (no drift). In batch mode `task` is null: there is no single
 * current value to highlight, so every option renders un-selected and the
 * callback fans out across the caller's selection.
 *
 * The highlighted tier pill unpins on a second click. First-level task menus draw
 * their pin choices as PinShortcutChoices (one row: the user's shortcuts, the other
 * tiers behind More; no Parked, no Unpin) with the same pick handler. Priority renders only when Settings says so
 * (`ui.show_priority`, off by default). Dates are collapsed rows (KebabDateRow).
 * The draft menu opts into a few differences through optional props (see the
 * prop docs); the board kebab passes none of them and keeps this behavior.
 */
export function TaskActionMenuItems({
  task, isPinned, pinnedTier, isDone, batchMode,
  onSetPriority, onPinTask, onPinWithTier, onUnpinTask, onSetTier, onSetDate, onSetStartDate, afterAction,
  formatDate, showPriorityLabels, litClickAccepts, tierHeading, walnutPick, startLabel, part, firstLevelPin,
}: {
  /** Single task (kebab) — null in batch mode. Only the fields the rows READ are
   *  required, so a draft column can hand in its launch meta (the task that
   *  Start will create) shaped like a task — see DraftTaskMenu. */
  task: (Pick<Task, 'priority' | 'start_date' | 'due_date'> & Partial<Pick<Task, 'id'>>) | null;
  isPinned: boolean;
  /** null = explicitly not pinned (nothing lit, like undefined). */
  pinnedTier?: FocusTier | null;
  isDone: boolean;
  /** Batch mode: tier button calls onSetTier(tier) directly (caller fans out pin+tier per task). */
  batchMode?: boolean;
  onSetPriority?: (priority: string) => void;
  onPinTask?: () => void | Promise<boolean | void>;
  /** Pin directly into a tier for a draft's launch metadata. Real task menus
   *  use the focus store's atomic write through the undoable action. */
  onPinWithTier?: (tier: FocusTier) => void;
  onUnpinTask?: () => void;
  onSetTier?: (tier: FocusTier) => void;
  onSetDate?: (date: string | null) => void;
  onSetStartDate?: (date: string | null) => void;
  /** Close the menu after an action fires. */
  afterAction: () => void;
  // The props below are the DRAFT menu's (DraftTaskMenuPopover). Absent, every
  // row behaves exactly as on the board kebab.
  /** Collapsed Start / Due row text. Default: the board's relative format. */
  formatDate?: (iso: string, kind: 'start' | 'due') => string;
  /** Priority buttons read icon + label ("!! Immediate"), not the icon alone. */
  showPriorityLabels?: boolean;
  /** Clicking the lit priority re-sends the same value (accept it). The lit
   *  tier always unpins on a second click, draft menu included: that click IS
   *  "don't pin" (2026-09-25: a separate "Don't pin" button read as clutter). */
  litClickAccepts?: boolean;
  /** Tier block heading instead of "Pinned" / "Pin to". */
  tierHeading?: string;
  /** Per field, a trailing "Use Walnut's pick: <label>" row. */
  walnutPick?: Partial<Record<DraftTaskField, { label: string; onPick: () => void }>>;
  /** The Start row's label. A real task's menu draws its snooze as its own first
   *  row (TaskSnoozeRow), so its Start row is a plain "Start"; the draft and batch
   *  menus keep the default, which also says what a future start does. */
  startLabel?: string;
  /** One half only: the session ⋮ menu draws Pin (and Priority) on its first level
   *  and the dates inside its Dates group. Absent, both halves (the board kebab). */
  part?: 'pin' | 'dates' | 'priority';
  /** First-level pin choices (PinShortcutChoices): the user's shortcuts on one row, every
   *  other tier behind More; the lit tier unpins on a second click. */
  firstLevelPin?: boolean;
}) {
  // Custom tiers append after the built-ins. Safe hook: kebabs also render on
  // isolated surfaces (tests, popouts) that may sit outside the FocusBarProvider.
  const focusBar = useFocusBarContextSafe();
  const customTiers = focusBar?.customTiers ?? [];
  const undo = useTaskUndo();
  const showPriority = useShowPriority();
  const tierOptions: PinChoice[] = [
    ...TIER_OPTIONS,
    ...customTiers.map((ct) => ({ value: ct.id, label: ct.label, icon: ICONS.ICON_TIER_CUSTOM })),
  ].map((t) => ({ ...t, color: TIER_COLORS[t.value] ?? 'var(--tier-custom)' }));
  // A task still stored in a retired tier (Parked) lights Satellite, so its second click unpins.
  const currentTier = !batchMode && isPinned && pinnedTier ? shownTier(pinnedTier) : null;
  // What a tier pick does, defined once for the legacy row (draft, batch) and the first-level
  // choices (PinShortcutChoices: its strip and its More flyout).
  const chooseTier = (value: FocusTier, isCurrent: boolean) => {
    if (batchMode) {
      // Caller fans out pin+tier across the whole selection.
      onSetTier?.(value);
    } else if (firstLevelPin && task?.id && focusBar) {
      const id = task.id;
      if (isCurrent) onUnpinTask?.();
      else void (undo ? undo.pinToTier(id, value) : focusBar.setTierBulk([id], value));
    } else if (isPinned) {
      // The lit pill is the pin itself: click it again to unpin.
      if (isCurrent) onUnpinTask?.();
      else onSetTier?.(value);
    } else if (onPinWithTier) {
      onPinWithTier(value);
    } else {
      // A slow pin must finish before its tier write, not after a guessed delay.
      void Promise.resolve(onPinTask?.()).then((accepted) => {
        if (accepted !== false) onSetTier?.(value);
      }).catch(() => {});
    }
    afterAction();
  };
  return (
    <>
      {/* Pin / Tier */}
      {part !== 'dates' && part !== 'priority' && (batchMode ? !!onSetTier : !isDone && (onPinTask || onPinWithTier || isPinned)) && (
        <>
          {/* A first-level Pin row sits among the everyday rows, with no rule of its own. */}
          {!firstLevelPin && <div className="task-kebab-divider" />}
          {firstLevelPin ? (
            <PinShortcutChoices choices={tierOptions} current={currentTier} onChoose={chooseTier} />
          ) : (
            <div className="task-kebab-tier">
              <span className="task-kebab-tier-label">{tierHeading ?? (!batchMode && isPinned ? 'Pinned' : 'Pin to')}</span>
              <div className="task-kebab-tier-options">
                {tierOptions.map((t) => (
                  <PinTierButton
                    key={t.value}
                    choice={t}
                    isCurrent={currentTier === t.value}
                    onClick={() => chooseTier(t.value, currentTier === t.value)}
                  />
                ))}
              </div>
            </div>
          )}
          <WalnutPickRow pick={walnutPick?.pinTier} afterAction={afterAction} />
        </>
      )}

      {/* Priority (hidden unless Settings → Tasks → Show task priority) */}
      {part !== 'dates' && !firstLevelPin && onSetPriority && showPriority && (
        <>
          {/* Asked for alone (the task menu's groups), it is one row among them: no rule. */}
          {part !== 'priority' && <div className="task-kebab-divider" />}
          <div className="task-kebab-priority">
            <span className="task-kebab-priority-label">Priority</span>
            <div className="task-kebab-priority-options">
              {PRIORITY_OPTIONS.map((p) => (
                <button
                  key={p.value}
                  className={`${badge(priorityTone(p.value))}${task && task.priority === p.value ? ' badge-active' : ''}`}
                  title={p.label}
                  aria-pressed={showPriorityLabels ? (!!task && task.priority === p.value) : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!task || p.value !== task.priority || litClickAccepts) onSetPriority(p.value);
                    afterAction();
                  }}
                >
                  <span>{showPriorityLabels ? `${p.icon} ${p.label}` : p.icon}</span>
                </button>
              ))}
            </div>
          </div>
          <WalnutPickRow pick={walnutPick?.priority} afterAction={afterAction} />
        </>
      )}

      {/* Start (when to begin; drives the Now view's deferral) and Due (the
          deadline): collapsed rows, calendar on click. */}
      {part !== 'pin' && part !== 'priority' && (<>
      {(onSetStartDate || onSetDate) && <div className="task-kebab-divider" />}
      {onSetStartDate && (
        <KebabDateRow
          // The default also says what a future start DOES: it hides the task from
          // Now until then.
          label={startLabel ?? 'Start / Snooze until'}
          testId={startLabel ? 'task-start-row' : 'task-snooze-row'}
          className={startLabel ? undefined : 'task-snooze-row'}
          withTime
          date={task?.start_date}
          display={task?.start_date ? (formatDate ? formatDate(task.start_date, 'start') : formatStartDateDisplay(task.start_date)) : ''}
          onChange={(date) => { onSetStartDate(date); afterAction(); }}
        />
      )}
      {onSetStartDate && <WalnutPickRow pick={walnutPick?.startDate} afterAction={afterAction} />}
      {onSetDate && (
        <KebabDateRow
          label="Due"
          date={task?.due_date}
          display={task?.due_date ? (formatDate ? formatDate(task.due_date, 'due') : formatDateDisplay(task.due_date)) : ''}
          onChange={(date) => { onSetDate(date); afterAction(); }}
        />
      )}
      {onSetDate && <WalnutPickRow pick={walnutPick?.dueDate} afterAction={afterAction} />}
      </>)}
    </>
  );
}

/**
 * The project OPTION LIST — a portalled flyout of every registry project plus
 * Inbox, anchored to whatever trigger the owner passes. Split out of
 * MoveToProjectSection so any surface needing "pick a project" (kebab, batch
 * dropdown, a composer's project pill) reuses ONE definition of the list, its
 * placement and its guards.
 *
 * A custom option list, NOT a native <select>: the OS popup clashed with the
 * app's menu styling, and on macOS it swallows the pointerup so dnd-kit saw a
 * held-down pointer and started dragging the row after the pick. Options come
 * from the project REGISTRY (not the loaded tasks) so EMPTY projects are valid
 * targets; the registry fetch happens when this component MOUNTS (i.e. per open
 * menu), not per open flyout and not per task row.
 *
 * It is a PORTALLED flyout placed by useMenuPlacement, NOT an inline expansion:
 * inlining it grew the parent menu past the viewport (the registry can be 30+
 * projects). The flyout gets the same flip/clamp/scroll treatment as every other
 * menu, and the parent menu's height never changes. Host menus' outside-click /
 * scroll closers must exempt `.task-kebab-project-flyout` — it is intentionally
 * outside their menu ref.
 */
export function ProjectPickerFlyout({ open, anchorRef, anchorPoint, align, current: currentName, onPick, onClose, preferSide }: {
  open: boolean;
  /** The trigger the flyout is placed against. Ignored when `anchorPoint` is set. */
  anchorRef: RefObject<HTMLElement | null>;
  /**
   * Anchor at a viewport POINT instead of a trigger element — used by the folder
   * right-click menu, whose "Move to project…" row has already closed the menu it
   * came from, so there is no element left to hang the flyout on. Must be
   * referentially stable (keep it in state): useMenuPlacement takes it as a dep.
   */
  anchorPoint?: { x: number; y: number } | null;
  /** Horizontal alignment (see useMenuPlacement). Default 'right', as for a kebab. */
  align?: 'right' | 'left' | 'center';
  /** Current project ('' or `Inbox` = the Inbox), shown with a ✓. null = no single current value. */
  current: string | null;
  onPick: (project: string) => void;
  /** Dismiss request. Fired right after every `onPick` (so a host that stays
   *  mounted — e.g. a composer pill — doesn't have to close itself) and when the
   *  anchor is lost (trigger unmounted / hidden while the flyout was open). */
  onClose: () => void;
  /** Side to prefer when both fit (default 'down'). The draft launch bar passes
   *  'up' so this flyout matches its folder picker — one row, one direction. */
  preferSide?: 'up' | 'down';
}) {
  const { projectNames } = useProjectRegistry();
  const [filter, setFilter] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  // The Inbox is its own fixed row (''): a task saying `Inbox` ticks it, and never adds a second.
  const current = currentName === null ? null : projectGroupKey(currentName);
  const placement = useMenuPlacement(open, anchorRef, listRef, {
    minHeight: 160,
    preferSide,
    anchorPoint,
    align,
    onAnchorLost: onClose,
  });
  if (!open) return null;
  // The task's own project may be missing from the registry (race, legacy data) —
  // include it so the list always shows the true current value.
  const options = current && !projectNames.includes(current)
    ? [...projectNames, current].sort((a, b) => a.localeCompare(b))
    : projectNames;
  const q = filter.trim().toLowerCase();
  const shown = q
    ? options.filter((n) => n.toLowerCase().includes(q) || projectDisplayName(n).toLowerCase().includes(q))
    : options;
  const optionRow = (name: string, label?: string) => (
    <button
      key={name || '·inbox·'}
      className="task-kebab-project-opt wn-pick-row"
      aria-current={current === name ? 'true' : undefined}
      onClick={(e) => { e.stopPropagation(); onPick(name); onClose(); }}
    >
      <span className="task-kebab-project-opt-name wn-title">{label ?? projectDisplayName(name)}</span>
    </button>
  );
  return createPortal(
    <div
      ref={listRef}
      className="task-kebab-project-flyout wn-overlay wn-menu"
      style={menuPlacementStyle(placement)}
      onClick={(e) => e.stopPropagation()}
      // Same drag guard as the parent menu: portal events bubble through the
      // React tree to the sortable row, arming dnd-kit's PointerSensor.
      onPointerDown={(e) => e.stopPropagation()}
    >
      {options.length > 6 && (
        <MicInput fieldClassName="task-kebab-project-filter-field mic-field-compact" data-no-draft="search"
          className="task-kebab-project-filter is-sm"
          placeholder="Filter projects…"
          value={filter}
          setText={setFilter}
          autoFocus
        />
      )}
      {(!q || 'inbox'.includes(q)) && optionRow('', 'Inbox')}
      {shown.map((name) => optionRow(name))}
      {q && shown.length === 0 && (
        <EmptyState size="row" title="No matching project" />
      )}
    </div>,
    document.body,
  );
}

/**
 * "Project" row — move the task to another project ('' = Inbox) without dragging.
 * The in-menu trigger; the option list itself is {@link ProjectPickerFlyout}.
 */
export function MoveToProjectSection({ current, onMove, afterAction }: {
  /** Current project ('' = Inbox). null in batch mode — no single current value. */
  current: string | null;
  onMove: (project: string) => void;
  afterAction: () => void;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <div className="task-kebab-divider" />
      <div className="task-kebab-project">
        <span className="task-kebab-icon" aria-hidden="true">{ICONS.ICON_FOLDER_SOLID}</span>
        <span className="task-kebab-project-label">Project</span>
        <button
          ref={btnRef}
          className="task-kebab-project-current" data-active={open ? 'true' : undefined}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
        >
          <span className="task-kebab-project-current-name">
            {current === null ? 'Move to…' : projectDisplayName(current)}
          </span>
          <DisclosureChevron open={open} className="task-kebab-project-caret" />
        </button>
      </div>
      <ProjectPickerFlyout
        open={open}
        anchorRef={btnRef}
        current={current}
        onPick={(name) => {
          // Re-picking the current project is a dismiss, not a move (no server
          // PATCH). Batch mode (current === null) always moves — there is no
          // single current value to compare against.
          if (current === null || projectGroupKey(name) !== projectGroupKey(current)) onMove(name);
          afterAction();
        }}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

/** The menu's own child portals: a press or a scroll in one is inside the menu. */
const KEBAB_CHILD_PORTALS = '.task-kebab-project-flyout, .adopt-worker-flyout, .mic-popover';

export function TaskKebabMenu({ task, isFocused, isDetailOpen, isPinned, pinnedTier, isDone, onExpandDetail, onClearFocus, onSetPriority, onPinTask, onUnpinTask, onSetTier, onStartSession, onSetDate, onSetStartDate, onUnparent, onMoveUp, onMoveDown, onUngroup, isGroupHidden, onUnhideGroup, onStartSelect, onMoveToProject, onDelete, onSetPhase }: TaskKebabMenuProps) {
  const [open, setOpen] = useState(false);
  // Main's, a lead's or a VP's Memory & instructions, opened from the menu.
  const [memoryOpen, setMemoryOpen] = useState(false);
  const orgRules = useOrgRulesDialog();
  /** Set only by the right-click path, which anchors the menu at the cursor. */
  const [cursorAnchor, setCursorAnchor] = useState<{ x: number; y: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => { setOpen(false); setCursorAnchor(null); }, []);
  /** The right-clicked row and where it sat when the menu opened (cursor-menu-scroll.ts). */
  const rowAnchor = useRef<RowAnchor | null>(null);
  // Measured placement + height cap — the menu height is never guessed, so a
  // tall menu in a short window scrolls internally instead of being clipped.
  const menuPos = useMenuPlacement(open, btnRef, menuRef, {
    anchorPoint: cursorAnchor,
    // At the cursor the menu opens rightward from it, as every cursor menu (ContextMenu) does, and
    // flips back only where the window has no room: opened leftward it covered the nav rail
    // (2026-11-22 audit). From the button it hangs under it, its right edge at the button's.
    align: cursorAnchor ? 'left' : 'right',
    // A task row is filtered out from under an open menu often here (the live
    // todo search re-filters as you type); close rather than strand the menu.
    onAnchorLost: closeMenu,
  });

  // Escape and an outside press go through the overlay stack. The Project picker's option list
  // is a separate portal (see MoveToProjectSection): a press inside it is NOT "outside the menu",
  // and it keeps no Esc of its own, so one Esc closes it with the menu. A worker picker (Adopt,
  // Release), the pin flyout and a mic popover are layers on top of this one: each takes its own Esc
  // and the menu stays.
  useOverlayLayer({
    passOutsideClick: true,
    open,
    refs: [menuRef, btnRef],
    exemptSelectors: [KEBAB_CHILD_PORTALS],
    onClose: closeMenu,
  });

  useEffect(() => {
    if (!open) return;
    // Three different scroll cases, deliberately:
    //  1. Inside the menu — the menu scrolls its own overflow now, so this must
    //     NOT dismiss it (that would make the fix unusable).
    //  2. Right-click path (cursorAnchor set) — a cursor anchor is a frozen
    //     viewport point, not an element. Close once a scroll moved the row it
    //     was opened on away from under it; a pane that does not hold the row,
    //     or the late event of the scroll that brought the row into view, moves
    //     nothing and keeps the menu (cursor-menu-scroll.ts).
    //  3. Button path — follow the trigger (useMenuPlacement repositions) and
    //     only close once it truly leaves the viewport. A blanket close-on-scroll
    //     would fire in the SAME tick as the opening click whenever that click
    //     scrolls the row into view, so the menu never appeared at all — the bug
    //     documented in TaskBatchMenu.tsx.
    const handleScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      // Scrolling the Project (or Adopt) flyout's own list is reading, not page scroll.
      if ((e.target as HTMLElement).closest?.(KEBAB_CHILD_PORTALS)) return;
      if (cursorAnchor) { if (scrollMovedRow(rowAnchor.current, e.target)) closeMenu(); return; }
      const r = btnRef.current?.getBoundingClientRect();
      if (r && (r.bottom < 0 || r.top > window.innerHeight)) closeMenu();
    };
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [open, closeMenu, cursorAnchor]);

  // Right-click anywhere on the task row opens this kebab menu at the cursor —
  // the row is an app object, not a document, so the browser context menu is
  // replaced. The row element is found via the [data-task-id] ancestor every
  // task surface (list row, pinned/tier/recent card) already carries.
  useEffect(() => {
    const row = btnRef.current?.closest<HTMLElement>('[data-task-id]');
    if (!row) return;
    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      // Keep the native menu inside text-editing surfaces (inline title edit).
      if (target.isContentEditable) return;
      // Nested/overlapping rows: only the innermost row owns the right-click.
      if (target.closest('[data-task-id]') !== row) return;
      e.preventDefault();
      // Placement (flip, clamp, height cap) is all measured by useMenuPlacement —
      // record only the cursor point it should anchor to.
      rowAnchor.current = rowAnchorOf(row);
      setCursorAnchor({ x: e.clientX, y: e.clientY });
      setOpen(true);
    };
    row.addEventListener('contextmenu', handleContextMenu);
    return () => row.removeEventListener('contextmenu', handleContextMenu);
  }, []);

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    setCursorAnchor(null);   // button path anchors to the button, not a cursor
    setOpen(!open);
  };

  // data-menu-open replaces a `:has(.task-kebab-menu)` CSS check that kept the ⋮
  // visible while its menu was open — the menu is portalled to <body> now, so it
  // is no longer a descendant for :has() to find.
  return (
    <div className="task-kebab-wrapper" data-menu-open={open || undefined}>
      <button
        ref={btnRef}
        className="btn btn-icon btn-sm btn-ghost task-kebab-btn"
        onClick={handleToggle}
        title="More actions"
        aria-label="More actions"
        // The family draws an open menu's key as on (buttons.css), so the row says whose menu is open.
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {ICON_MORE}
      </button>
      {/* Portalled to <body>: `position: fixed` escapes clipping ancestors but
          NOT stacking contexts, so a z-indexed ancestor (a panel header, a
          sticky bar) caps this menu at the ancestor's layer no matter how high
          its own z-index is. See the note in TaskQuickActions.tsx. */}
      {open && createPortal(
        <div
          ref={menuRef}
          className="task-kebab-menu wn-overlay wn-menu"
          style={menuPlacementStyle(menuPos)}
          // The portal target is <body>, but React synthetic events still bubble
          // through the PORTAL to this row's component tree — so a pointerdown
          // inside the menu reached useSortable's activator and started a DRAG of
          // the row once the cursor moved 5px (felt as "picking a project drags
          // the task"). Kill pointerdown here so no menu interaction can arm dnd.
          onPointerDown={(e) => e.stopPropagation()}
        >
          {/* The task's rows: one definition for every task menu (TaskMenuRows). */}
          <TaskMenuRows
            task={task}
            isPinned={isPinned}
            pinnedTier={pinnedTier}
            isDone={isDone}
            close={closeMenu}
            onSetStartDate={onSetStartDate ? (d) => onSetStartDate(task.id, d) : undefined}
            onSetDate={onSetDate ? (d) => onSetDate(task.id, d) : undefined}
            onSetPhase={onSetPhase}
            onSetPriority={onSetPriority ? (pr) => onSetPriority(task.id, pr) : undefined}
            onPinTask={onPinTask ? () => onPinTask(task.id) : undefined}
            onUnpinTask={onUnpinTask ? () => onUnpinTask(task.id) : undefined}
            onSetTier={onSetTier ? (t) => onSetTier(task.id, t) : undefined}
            onMoveToProject={onMoveToProject ? (pr) => onMoveToProject(task.id, pr) : undefined}
            detail={{ open: isDetailOpen, onToggle: () => (isDetailOpen ? onClearFocus?.() : onExpandDetail?.(task)) }}
            onOpenMemory={() => setMemoryOpen(true)}
            onOpenOrgRules={orgRules.openRules ? () => orgRules.openRules?.(task.id, task.title) : undefined}
            onStartSession={onStartSession && !isDone ? () => onStartSession(task) : undefined}
            list={{ onStartSelect, onUnparent, onMoveUp, onMoveDown, onUngroup, isGroupHidden, onUnhideGroup }}
            onDelete={onDelete ? () => onDelete(task.id) : undefined}
          />
        </div>,
        document.body,
      )}
      {memoryOpen && <AgentMemoryPanel task={task} onClose={() => setMemoryOpen(false)} opener={() => btnRef.current} />}
      {orgRules.dialog}
    </div>
  );
}
