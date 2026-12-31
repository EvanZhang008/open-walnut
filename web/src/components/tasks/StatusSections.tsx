/**
 * StatusSections: the home task panel's status headings and the rows under the
 * ones the panel draws itself (Watching, Needs you, Waiting, Completed). Working
 * is the view's own list (tiers, Recent, projects), so TodoPanel draws only its
 * heading from here. The model (which task goes where, order) is status-sections.ts; when a
 * section opens and folds is section-fold-rule.ts, read through useFoldStore by the drawer.
 *
 * The rows are plain cards: no drag, since a section's order is the state's own
 * (latest activity, soonest wake, latest completion), not a place the user keeps. Watching is
 * the one list the user orders: its rows drag (WatchingRows), in a DndContext of their own,
 * outside the tiers'.
 */
import { memo, useCallback, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useMinuteNow } from '@/utils/minute-clock';
import { useRevealOnMount } from '@/utils/reveal';
import { DndContext, closestCenter, useSensor, useSensors, type DragEndEvent, type DraggableAttributes, type DraggableSyntheticListeners } from '@dnd-kit/core';
import { PointerSensor } from '@/utils/dnd-pointer-sensor';
import { useSortable, verticalListSortingStrategy, type AnimateLayoutChanges, defaultAnimateLayoutChanges } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { SameOrderSortableContext } from '@/components/common/SameOrderSortableContext';
import type { Task } from '@open-walnut/core';
import type { FocusTier } from '@/api/focus';
import { isBuiltinTier } from '@/api/focus';
import { useTaskCircle } from '@/hooks/useSessionStatus';
import { taskNeedsAction, taskUserState } from '@/utils/session-status';
import { fullTime, timeAgo } from '@/utils/time';
import * as ICONS from '../common/Icons';
import { AgentText } from '../common/AgentText';
import { DisclosureChevron } from '@/components/controls';
import { taskTextSource } from '@/utils/agent-text-source';
import { TaskKebabMenu } from './TaskKebabMenu';
import { TaskStartButton } from './TaskStartButton';
import { useInlineTitleEdit } from './useInlineTitleEdit';
import { SubtaskPill } from './SubtaskPill';
import { LeaderPill } from './LeaderPill';
import { PrPill } from './PrPill';
import { watchablePrUrls } from '../../../../src/core/pull-requests/model';
import { AwaySyncMark } from './AwaySyncMark';
import { PhoneRowExtras } from './PhoneRowExtras';
import { RowProjectName } from './RowProjectName';
import { isPhoneLayout, phonePhaseAttrs } from './phone-row-behavior';
import { formatWaitUntil } from './TaskStatusControl';
import { formatStartDateDisplay } from '../common/DatePicker';
import { checksBackWords, parkClockWords, snoozeWhenWords, untilWords } from '../common/date-time-pick';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { recentActivityTime, recentActivityTitle } from './recent-activity-time';
import {
  STATUS_SECTION_BATCH,
  STATUS_SECTION_LABELS,
  statusFoldTooltip,
  type StatusSectionKey,
  type StatusSectionsModel,
  needsLine,
  notStartedReason,
  watchReorder,
  waitingReason,
  waitingHover,
  backgroundNeedsCount,
} from './status-sections';
import { ApprovalRows, usePendingApprovals } from '../approvals/ApprovalRow';
import { FOLD_KEY_ATTR } from './section-fold-rule';
import { useTaskStatusLines } from './useTaskStatusLines';
import { limitedLine, limitTimeWords } from '@open-walnut/user-status';
import { LimitLine, LimitTag, TaskLimitPill, useLimitNow } from './limit-row';
import { LIMIT_HEAD, limitOwnWords, type LimitRowLine } from './limit-row-words';
import { TaskFallbackTag } from './fallback-row';
import { FoldBackButton, FoldSummaryLine, FoldTree, type WorkerFoldCtl } from './WorkerFoldTree';
import { stateSectionKey } from './worker-fold';
import '@/styles/status-sections.css';
import { RowAsks } from '@/components/actions/RowAsks';
import { useRowHasAsks } from '@/components/actions/useRowCards';
import { askCardThreadOf, ownLineIsItem } from '@open-walnut/user-status';
import { projectGroupKey } from '@/utils/project-display';
import { FilterOverrideReasons, type FilterOverrideReasonsProps } from './TodoFilterEmpty';
import { ListMoreRow } from '@/components/common/ListMoreRow';

export const SECTION_ICONS: Record<StatusSectionKey, ReactNode> = {
  watching: ICONS.ICON_EYE,
  needs: ICONS.ICON_ATTENTION,
  working: ICONS.ICON_PHASE_IN_PROGRESS,
  waiting: ICONS.ICON_PHASE_WAITING,
  notstarted: ICONS.ICON_NOT_STARTED,
  background: ICONS.ICON_BACKGROUND,
  done: ICONS.ICON_PHASE_COMPLETE,
};

export function StatusSectionHeading({ sectionKey, count, open, onToggle, more, limited = 0, asks = 0 }: {
  sectionKey: StatusSectionKey;
  count: number;
  /** Background: its tasks that ask the user something. They stay in Background, a dot on the
   *  heading says so (2026-11-11: never pulled out into Needs you). */
  asks?: number;
  /** Rows a usage limit stopped (Walnut continues them at the reset): named on the heading, so a
   *  folded Waiting still says a limit stopped work. */
  limited?: number;
  /** More not counted yet (the unloaded archive under a chip): the count reads "N+". */
  more?: boolean;
  open: boolean;
  onToggle: (key: StatusSectionKey) => void;
}) {
  const label = STATUS_SECTION_LABELS[sectionKey];
  return (
    <div className={`navigation-heading navigation-heading-divider todo-pinned-header status-section-heading status-section-${sectionKey}`} data-testid={`status-section-${sectionKey}`}>
      <button
        type="button"
        className="navigation-heading-open"
        aria-expanded={open}
        title={statusFoldTooltip(sectionKey, open)}
        onClick={() => onToggle(sectionKey)}
      >
        {/* Each section's own mark (an eye, a red ring, an hourglass...), so Watching and
            Waiting never read alike (until 2026-10-31 the two were easy to confuse). */}
        <span className="status-section-heading-icon" aria-hidden="true">{SECTION_ICONS[sectionKey]}</span>
        <span className="navigation-label">{label}</span>
        <span className="navigation-heading-count status-section-count" data-testid={`status-section-${sectionKey}-count`}>{count}{more ? '+' : ''}</span>
        {asks > 0 && (
          <span className="status-section-asks-dot" data-testid={`status-section-${sectionKey}-asks`} role="img"
            aria-label={`${asks} need${asks === 1 ? 's' : ''} you`}
            title={`${asks} ${asks === 1 ? 'task here asks' : 'tasks here ask'} you something. ${asks === 1 ? 'It stays' : 'They stay'} in Background.`} />
        )}
        {limited > 0 && (
          <span className="status-section-limited" data-testid={`status-section-${sectionKey}-limited`}
            title={`${limited} ${limited === 1 ? 'task' : 'tasks'} a usage limit stopped; Walnut continues ${limited === 1 ? 'it' : 'them'} at the reset`}>
            · {limited} limited
          </span>
        )}
        <span className="navigation-heading-rule" aria-hidden="true" />
        <DisclosureChevron open={open} className="navigation-chevron" />
      </button>
    </div>
  );
}

/** The row callbacks a section card needs: the same handlers TodoPanel gives its own rows. */
export interface SectionRowHandlers {
  focusedTaskId?: string | null;
  /** Rows the Limited summary just led to, marked a moment. */
  limitFlash?: ReadonlySet<string>;
  /** Task id -> the state its usage-limit wait was last announced in (`gone` when it closed), so a
   *  row turns to Continuing the moment a continue goes in, before its stored status catches up. */
  limitLive?: ReadonlyMap<string, string>;
  suppressDetail?: boolean;
  openSessionTaskIds?: Set<string>;
  isPinned: (id: string) => boolean;
  tierOf: (id: string) => FocusTier | undefined;
  tierLabel: (tier: FocusTier) => string;
  /** The panel's view: a tier tab names the tier already, so its cards draw no tier glyph. */
  viewSection?: string;
  /** Flat's two-line rows (the project and its tags above the title); elsewhere one line. */
  twoLine?: boolean;
  isVanishing: (task: Task) => boolean;
  onClick: (task: Task, e?: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => void;
  onSetPhase?: (id: string, phase: string) => void;
  /** Rename from the row (double-click the title), as on every other task row. */
  onUpdateTitle?: (id: string, title: string) => void;
  onSetPriority?: (id: string, priority: string) => void;
  onSetDate?: (id: string, date: string | null) => void;
  onSetStartDate?: (id: string, date: string | null) => void;
  onPinTask?: (id: string) => void;
  onUnpinTask?: (id: string) => void;
  onSetTier?: (id: string, tier: FocusTier) => void;
  onExpandDetail?: (task: Task) => void;
  onClearFocus?: () => void;
  onOpenSession?: (sessionId: string) => void;
  onStartSession?: (task: Task) => void;
  onMoveToProject?: (taskId: string, project: string) => void;
  onDelete?: (id: string) => void;
  /** A click on a row's project name: show every task of that project (project-jump.ts). */
  onFilterProject?: (project: string) => void;
  /** Fetch rows not loaded yet (the completed archive), asked by "Show more". */
  onLoadMore?: () => void;
  /** Watching's drag: the `watched_at` writes that put a row where it was dropped (watchReorder). */
  onReorderWatching?: (writes: { id: string; watched_at: string }[]) => void;
  /** Flat's worker fold (worker-fold.ts): the teams leaders carry, and the words that move them. */
  fold?: WorkerFoldCtl;
  /** The one row Flat draws past the chips (a locate, a task just made: spec 5.12) and why:
   *  the line goes on that row, under its title (Flat's rows are always two-line). */
  filterOverride?: FilterOverrideReasonsProps & { id: string };
}

/** A Watching row's drag: the sortable's node, its moving style and its pointer listeners. */
interface RowDrag {
  setNodeRef: (node: HTMLElement | null) => void;
  style: CSSProperties;
  attributes: DraggableAttributes;
  listeners: DraggableSyntheticListeners;
  isDragging: boolean;
}

const SectionCard = memo(function SectionCard({ task, sectionKey: drawnIn, handlers, twoLine, drag }: { task: Task; sectionKey: StatusSectionKey; handlers: SectionRowHandlers; twoLine: boolean; drag?: RowDrag }) {
  // A leader drawn for its team outside its own section reads as its own state, not the section's.
  const fold = handlers.fold;
  const team = fold?.trees.get(task.id);
  const quiet = !!fold?.quiet.has(task.id);
  const movedFrom = fold?.movedFrom.get(task.id) as StatusSectionKey | undefined;
  const sectionKey: StatusSectionKey = movedFrom ?? (quiet ? stateSectionKey(task) : drawnIn);
  const circleClass = useTaskCircle(task);
  const [showStatusLines] = useTaskStatusLines();
  // On a phone a title tap opens the row, as on a list row (phone-row-behavior.ts).
  const edit = useInlineTitleEdit(task, handlers.onUpdateTitle, { doubleClick: !isPhoneLayout() });
  const isDone = task.status === 'done' || task.phase === 'COMPLETE';
  // What it asks, line by line with its answers (RowAsks): its Needs you line would say the same.
  // None while the lists show rows only (Display: Show thread cards), so that line comes back.
  const asks = useRowHasAsks(task, isDone);
  const needsAction = taskNeedsAction(task);
  const unread = !isDone && Boolean(task.unread);
  const isFocused = handlers.focusedTaskId === task.id;
  const isPinned = handlers.isPinned(task.id);
  const tier = isPinned ? handlers.tierOf(task.id) : undefined;
  const activity = recentActivityTime(task, 'updated');
  const ago = timeAgo(isDone && task.completed_at ? task.completed_at : activity.at);
  const vanishing = handlers.isVanishing(task);
  // Under Waiting / snoozed: the date the shared status says it sleeps until (its own start
  // date or an ancestor's); a task the server has not derived yet reads its own start date.
  const snoozeDate = sectionKey !== 'waiting' ? ''
    : task.user_status ? task.user_status.snoozed?.until ?? ''
    : task.phase !== 'WAITING' ? task.start_date ?? '' : '';
  // A timed snooze says its hour ("tomorrow 3:30 PM"), a date-only one its day words.
  const snoozedUntil = snoozeDate ? (snoozeWhenWords(snoozeDate) ?? formatStartDateDisplay(snoozeDate)) : '';
  // Under Waiting / snoozed: why it waits (not started, stopped, a watch, ...). Under Needs you:
  // what to do with it, then what it asks or has to read, all on a single third line.
  // Background holds every state: a row there that asks the user says what, as under Needs you.
  const need = isDone || (sectionKey !== 'needs' && sectionKey !== 'background') ? null : needsLine(task);
  const limitNow = useLimitNow(task.user_status?.limit);
  // Its continue went in (or the wait closed) and the stored status has not caught up yet.
  const liveState = handlers.limitLive?.get(task.id);
  const continuingNow = !isDone && !!task.user_status?.limit && (liveState === 'resumed' || liveState === 'gone');
  const limitWaitLine = sectionKey === 'waiting' && !isDone ? (continuingNow ? 'Continuing · now' : limitedLine(task.user_status, limitNow)) : null;
  // A waiting row turned off reads off at once, before it moves under Needs you.
  const limitWaitOwn = limitWaitLine && !continuingNow && liveState === 'off' ? limitOwnWords(task, '', limitNow, liveState) : null;
  const limitOwn: LimitRowLine | null = need ? (continuingNow ? { tag: 'Continuing', text: 'now' } : limitOwnWords(task, need.text ?? '', limitNow, liveState)) : null;
  const reasonText = isDone ? '' : limitWaitOwn ? `${limitWaitOwn.tag} ${limitWaitOwn.text}`
    : sectionKey === 'waiting' ? limitWaitLine ?? waitingReason(task, formatWaitUntil)
    : sectionKey === 'notstarted' ? notStartedReason(task)
    : limitOwn ? `${limitOwn.tag} ${limitOwn.text}`
    : need ? [[need.label, need.text].filter(Boolean).join(': '), need.more].filter(Boolean).join(' ') : '';
  // Flat: the sentence of what it waits on is a third line under the title, so the top line
  // keeps only the project, its tags and the wake time (a sentence there would cut the top line
  // short). "Snoozed" is a label, not a sentence: it stays up top, no third line.
  const reasonBelow = twoLine && reasonText !== '' && reasonText !== 'Snoozed';
  const override = handlers.filterOverride?.id === task.id ? handlers.filterOverride : undefined;
  const overrideLine = override ? <FilterOverrideReasons reasons={override.reasons} created={override.created} onShow={override.onShow} /> : null;
  const reason = !showStatusLines && reasonText !== 'Snoozed' ? null : need ? (
    <span className={`status-card-reason status-card-needs-line${reasonBelow ? ' status-card-wait-line' : ''}`} data-testid="status-card-needs-line" data-category={need.category} title={reasonText}>
      {limitOwn ? null : <span className={`needs-category needs-category-${need.category}`}>{need.label}{need.text || limitOwn ? ':' : ''}</span>}
      {/* A usage-limit wait that is the user's: a tag saying why, then when it resets, on one
          line (status-sections.css). Else an agent's words (its ask, what it left to read): a path,
          link, task or letter in it opens that thing alone; AgentText keeps the click and Enter off the row. */}
      {limitOwn ? (
        <LimitLine line={limitOwn} className="needs-line-text" />
      ) : need.text ? <AgentText compact inline className="needs-line-text" {...taskTextSource(task, 'needs')} text={need.text} /> : null}
      {need.more && !limitOwn ? <span className="needs-line-more" data-testid="status-card-needs-more">{need.more}</span> : null}
      {need.category === 'close' && handlers.onSetPhase ? (
        <button
          type="button"
          className="btn btn-link needs-close-btn"
          data-testid="needs-close"
          title="Mark it complete"
          onClick={(e) => { e.stopPropagation(); handlers.onSetPhase?.(task.id, 'COMPLETE'); }}
          onKeyDown={(e) => e.stopPropagation()}
        >Close</button>
      ) : null}
    </span>
  ) : reasonText ? (
    limitWaitOwn || (limitWaitLine && LIMIT_HEAD.test(reasonText)) ? (
      // "Limited" wears the session banner's tag, so a limit stop stands out among the waits.
      <LimitLine
        line={limitWaitOwn ?? { tag: reasonText.match(LIMIT_HEAD)![1], text: reasonText.replace(LIMIT_HEAD, '') }}
        className={`status-card-reason${reasonBelow ? ' status-card-wait-line' : ''}`}
        data-testid="status-card-reason"
        title={sectionKey === 'waiting' ? waitingHover(task, formatWaitUntil) : reasonText}
      />
    ) : (
      <AgentText compact inline {...taskTextSource(task, 'waiting')} className={`status-card-reason${reasonBelow ? ' status-card-wait-line' : ''}`} testId="status-card-reason" title={sectionKey === 'waiting' ? waitingHover(task, formatWaitUntil) : reasonText} text={reasonText} />
    )
  ) : null;
  // The same rename as every task row: double-click the title (useInlineTitleEdit).
  const title = (
    <span
      {...edit.titleProps}
      className={`todo-pinned-title wn-title${edit.isEditing ? ' editing' : ''}${task.walnut_agent ? ' walnut-task-title' : ''}`}
      onClick={edit.isEditing ? (e) => e.stopPropagation() : undefined}
    >{orgDisplayTitle(task)}</span>
  );
  const pills = (
    <>
      <TaskFallbackTag task={task} />
      <SubtaskPill task={task} />
      {/* A leader carrying its team says it on the line below: no Leader pill beside it. */}
      {team ? null : <LeaderPill task={task} />}
      <PrPill task={task} />
      <AwaySyncMark item={task} />
    </>
  );
  // A row a usage limit holds says its reset on its own line, so its time slot stays empty (its
  // clock is Walnut's continue, a minute after the reset).
  const wake = snoozedUntil ? (
    <span className="badge badge-long todo-item-due-pill todo-item-start-pill" title={`Snoozed ${untilWords(snoozedUntil)}`}><span>{untilWords(snoozedUntil)}</span></span>
  ) : task.user_status?.limit && !isDone ? (
    // With the status sentences hidden (Display), the limit still shows: the pill a By project row
    // wears; with them shown, the sentence says it.
    showStatusLines ? null : <TaskLimitPill task={task} />
  ) : task.phase === 'WAITING' && task.wait_until && !isDone ? (
    <span
      className="badge badge-long todo-item-due-pill todo-item-wait-pill"
      data-testid="task-row-wait-until"
      title={`${!twoLine && reasonText ? `${reasonText}. ` : ''}${taskUserState(task) === 'working'
        ? `Working; it ${checksBackWords(formatWaitUntil(task.wait_until))}, or sooner when something happens`
        : `Waiting ${untilWords(formatWaitUntil(task.wait_until))}, or until something happens first`}`}
    >
      {/* One line (a project's folds) is narrow: a time today needs no "Today", the title keeps the room. */}
      <span>{parkClockWords(taskUserState(task) === 'working', twoLine ? formatWaitUntil(task.wait_until) : formatWaitUntil(task.wait_until).replace(/^today /, ''))}</span>
    </span>
  ) : null;
  // Its Needs you line is one of those items, or its own thread's card, or the thread holding its ask
  // (ask_threads): the block says it. A failure or a person's own mark is no item, so its line stays.
  const shownReason = asks && need && (ownLineIsItem(task.user_status) || !!askCardThreadOf(task.user_status)) ? null : reason;
  const alsoWorking = !isDone && task.user_status?.working ? <span className="status-card-also-working" data-testid="status-card-also-working">Working</span> : null;
  const inlineReason = twoLine || (wake && !need && reasonText !== 'Snoozed') ? null : shownReason;
  const agoEl = ago ? (
    <span className="todo-recent-ago" title={isDone && task.completed_at ? `Completed ${fullTime(task.completed_at)}` : recentActivityTitle(activity)}>{ago}</span>
  ) : null;
  const card = (
    <div
      ref={drag?.setNodeRef}
      style={drag?.style}
      // Renaming: a press in the title edits text, it never drags the row.
      {...(edit.isEditing ? undefined : drag?.listeners)}
      aria-roledescription={drag ? drag.attributes['aria-roledescription'] : undefined}
      data-peek-row="" data-task-id={task.id}
      data-dragging={drag?.isDragging ? '1' : undefined}
      data-fold-quiet={quiet ? '1' : undefined}
      className={`todo-pinned-card status-section-card${quiet ? ' status-card-fold-quiet' : ''}${team ? ' status-card-fold-host' : ''}${drag ? ' status-card-draggable' : ''}${drag?.isDragging ? ' is-dragging' : ''}${handlers.limitFlash?.has(task.id) ? ' is-limit-flash' : ''}${twoLine ? ' status-card-two-line' : inlineReason ? ' status-card-reason-inline' : ''}${isFocused ? ' todo-pinned-card-active' : ''}${needsAction ? ' todo-pinned-card-needs-action' : ''}${handlers.openSessionTaskIds?.has(task.id) ? ' todo-pinned-card-session-open' : ''}${isDone ? ' todo-pinned-card-done' : ''}${vanishing ? ' todo-card-vanishing' : ''}`}
      onClick={(e) => {
        if (edit.isEditing) return;
        if ((e.target as HTMLElement).closest('.pinned-phase-picker')) return;
        handlers.onClick(task, e);
      }}
      role="button"
      // Named by its task alone: from its contents the name would also carry its buttons'
      // ("Mark complete … More actions"), the same as the menu button inside it.
      aria-label={orgDisplayTitle(task)}
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' && !edit.isEditing) { e.preventDefault(); handlers.onClick(task); } }}
    >
      {tier && tier !== handlers.viewSection && (
        <span
          className={`todo-recent-tier-dot todo-tier-icon-${isBuiltinTier(tier) ? tier : 'custom'}`}
          title={`Pinned in ${handlers.tierLabel(tier)}`}
        >
          {ICONS.tierIcon(tier)}
        </span>
      )}
      {unread ? (
        // Under Waiting / snoozed and Not started the unread dot is quiet: nothing there asks the user to act.
        <span className={`task-unread-dot${sectionKey === 'waiting' || sectionKey === 'notstarted' ? ' task-unread-dot-quiet' : ''}`} role="img" aria-label="Unread: agent output you haven't seen" title="Unread: click to open and mark read" />
      ) : needsAction && !isDone && (
        <span className="task-unread-dot task-attention-dot" role="img" aria-label="Needs your action" title="Needs your action" />
      )}
      {!isDone && <PhoneRowExtras task={task} needsAction={needsAction} />}
      <button
        className={`task-phase-icon-btn pinned-phase-picker ${circleClass}`}
        {...phonePhaseAttrs()}
        onClick={(e) => {
          e.stopPropagation();
          handlers.onSetPhase?.(task.id, isDone ? 'TODO' : 'COMPLETE');
        }}
        aria-label={isDone ? 'Reopen' : 'Mark complete'}
        title={isDone ? 'Done: click to reopen' : snoozeDate ? 'Snoozed: click to complete'
          : sectionKey === 'waiting' ? 'Waiting: click to complete'
          : sectionKey === 'notstarted' ? 'Not started: click to complete' : 'Click to complete'}
        data-row-mark={isDone ? 'done' : sectionKey === 'waiting' ? (snoozeDate ? 'snoozed' : 'waiting') : sectionKey === 'notstarted' ? 'not-started' : need ? (taskUserState(task) === 'read' ? 'needs-read' : `needs-${need.category}`) : 'open'}
      >
        {ICONS.sectionRowIcon(sectionKey, isDone, task.phase, !!snoozeDate, taskUserState(task))}
      </button>
      {twoLine ? (
        // Flat: a small line with the project, its tags and the time, then the title alone,
        // then (a Waiting row) what it waits on.
        <span className="status-card-body">
          {/* A row with a pull request: pr-pill.css gives its pill the line when the line is short. */}
          <span className={`status-card-meta${watchablePrUrls(task.tags).length ? ' status-card-meta-pr' : ''}`}>
            <RowProjectName project={projectGroupKey(task.project)} className="status-card-project" onFilter={handlers.onFilterProject} />
            {pills}
            {alsoWorking}
            {reasonBelow ? null : shownReason}
            {wake}
            <span className="status-card-meta-fill" />
            {/* A Waiting row's time is when it wakes, as in the one-line rows. */}
            {wake ? null : agoEl}
          </span>
          {title}
          {reasonBelow ? shownReason : null}
          {overrideLine}
          {team && fold ? <FoldSummaryLine host={task} entries={team} ctl={fold} /> : null}
        </span>
      ) : (
        // One line (a project's folds): with a wake time beside it, the sentence of what it waits
        // on would be squeezed to a sliver, so it moves into that time's tooltip.
        <>
          {title}
          {pills}
          {alsoWorking}
          {team && fold ? <FoldSummaryLine host={task} entries={team} ctl={fold} /> : null}
          {inlineReason}
          {wake ?? agoEl}
        </>
      )}
      {fold && task.parent_task_id ? <FoldBackButton task={task} ctl={fold} /> : null}
      <TaskStartButton task={task} isDone={isDone} onStartSession={handlers.onStartSession} />
      <TaskKebabMenu
        task={task}
        isFocused={isFocused}
        isDetailOpen={isFocused && !handlers.suppressDetail}
        isPinned={isPinned}
        pinnedTier={tier}
        isDone={isDone}
        onExpandDetail={handlers.onExpandDetail}
        onClearFocus={handlers.onClearFocus}
        onSetPriority={handlers.onSetPriority}
        onSetDate={handlers.onSetDate}
        onSetStartDate={handlers.onSetStartDate}
        onPinTask={handlers.onPinTask}
        onUnpinTask={handlers.onUnpinTask}
        onSetTier={handlers.onSetTier}
        onOpenSession={handlers.onOpenSession}
        onStartSession={handlers.onStartSession}
        onMoveToProject={handlers.onMoveToProject}
        onDelete={handlers.onDelete}
        onSetPhase={handlers.onSetPhase}
      />
    </div>
  );
  // The asks go right under the row, never inside it: the row is a button, and a box to type in or
  // its own buttons cannot live in one (a screen reader reads a button's insides as its name only).
  const below = asks ? <div className="status-card-actions-below" data-asks-for={task.id}><RowAsks task={task} /></div> : null;
  if (!team || !fold || !fold.isOpen(task.id)) return below ? <>{card}{below}</> : card;
  return (
    <>
      {card}
      {below}
      <FoldTree host={task} entries={team} ctl={fold} focusedTaskId={handlers.focusedTaskId} onOpen={(t) => handlers.onClick(t)} twoLine={twoLine} />
    </>
  );
});

/** Where the focused task is drawn in these rows: its own row, or the leader's row whose tree holds it. */
function focusRowAt(tasks: readonly Task[], handlers: SectionRowHandlers): number {
  const id = handlers.focusedTaskId;
  if (!id) return -1;
  const own = tasks.findIndex((t) => t.id === id);
  if (own >= 0 || !handlers.fold) return own;
  for (const [hostId, entries] of handlers.fold.trees) {
    if (entries.some((e) => e.task.id === id)) return tasks.findIndex((t) => t.id === hostId);
  }
  return -1;
}

/**
 * One section's rows, then a "Show more" row. Flat (the panel's sections) draws each
 * row in two lines, its project on the small top line; a project's own fold (By
 * project) draws one-line rows, since the project heading above names it already.
 */
export function SectionRows({ sectionKey, tasks, total, handlers, archiveLeft, inProject = false, reveal = false, onRevealed }: {
  sectionKey: StatusSectionKey;
  tasks: readonly Task[];
  /** The section's full count (Completed includes tasks not loaded yet). */
  total: number;
  handlers: SectionRowHandlers;
  /** Completed only: older tasks not loaded and not counted (a chip narrows the view). */
  archiveLeft?: boolean;
  /** The rows sit under their project's heading (a By project fold). */
  inProject?: boolean;
  /** Just opened by its heading: the rows slide down into place once (utils/reveal.ts). */
  reveal?: boolean;
  onRevealed?: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useRevealOnMount(listRef, reveal, onRevealed);
  const [asked, setAsked] = useState(false);
  const [shown, setShown] = useState(STATUS_SECTION_BATCH);
  // A located (focused) row past the batch grows the batch to it, so Locate can scroll
  // there; the rows stay when the focus moves on (set during render: React redraws at once).
  const focusAt = focusRowAt(tasks, handlers);
  if (focusAt >= shown) setShown(Math.ceil((focusAt + 1) / STATUS_SECTION_BATCH) * STATUS_SECTION_BATCH);
  const head = tasks.slice(0, shown);
  const more = Math.max(0, total - head.length);
  // Every loaded row is out: the rest is the archive, fetched only now (not on open).
  const unloaded = head.length >= tasks.length;
  const twoLine = !inProject && !!handlers.twoLine;
  const reorder = sectionKey === 'watching' ? handlers.onReorderWatching : undefined;
  return (
    <div ref={listRef} className="todo-pinned-list status-section-list" data-testid={`status-section-${sectionKey}-rows`}>
      {reorder
        ? <WatchingRows rows={head} all={tasks} handlers={handlers} twoLine={twoLine} onReorder={reorder} />
        : head.map((task) => <SectionCard key={task.id} task={task} sectionKey={sectionKey} handlers={handlers} twoLine={twoLine} />)}
      {more > 0 && (
        <ListMoreRow
          data-testid={`status-section-${sectionKey}-more`}
          disabled={unloaded && !handlers.onLoadMore}
          onClick={() => { if (unloaded) handlers.onLoadMore?.(); setShown(shown + STATUS_SECTION_BATCH); }}
        >
          {`Show ${Math.min(more, STATUS_SECTION_BATCH)} more`}
        </ListMoreRow>
      )}
      {archiveLeft && handlers.onLoadMore && (
        <ListMoreRow
          data-testid={`status-section-${sectionKey}-older`}
          aria-busy={asked || undefined}
          disabled={asked}
          onClick={() => { setAsked(true); handlers.onLoadMore?.(); }}
        >
          {asked ? 'Loading older completed tasks…' : 'Show older completed tasks'}{/* empty-state-ok: button label */}
        </ListMoreRow>
      )}
    </div>
  );
}

/** The tasks a usage limit stopped (Waiting, or Needs you once auto-continue is off), and the
 *  section to open to show them. */
export function limitedTasksOf(model: StatusSectionsModel): { waiting: Task[]; needs: Task[] } {
  return { waiting: model.waiting.filter((t) => t.user_status?.limit), needs: model.needs.filter((t) => t.user_status?.limit) };
}

/** One strip over the sections while a usage limit holds sessions: on a long Home its rows sit far
 *  down. Each count leads to its own rows (the section opens, the first comes into view, all are
 *  marked a moment): the waiting ones under Waiting, the ones turned off under Needs you. */
export function LimitedSummary({ model, onShow }: { model: StatusSectionsModel; onShow: (key: StatusSectionKey, taskIds: string[]) => void }) {
  const { waiting, needs } = limitedTasksOf(model);
  const n = waiting.length + needs.length;
  // The next reset moves with the clock, not with the task list: read the minute clock.
  const now = useMinuteNow(n > 0);
  if (n === 0) return null;
  const next = [...waiting, ...needs].map((t) => t.user_status?.limit?.resetsAt).filter((iso): iso is string => !!iso && Date.parse(iso) > now).sort()[0];
  const parts: Array<{ key: StatusSectionKey; tasks: Task[]; words: string }> = [
    ...(waiting.length ? [{ key: 'waiting' as const, tasks: waiting, words: `${waiting.length} waiting` }] : []),
    ...(needs.length ? [{ key: 'needs' as const, tasks: needs, words: `${needs.length} need${needs.length === 1 ? 's' : ''} you` }] : []),
  ];
  return (
    <div className="status-limit-summary" data-testid="status-limit-summary" role="group"
      aria-label={`Limited: ${parts.map((p) => p.words).join(', ')}${next ? `, next reset ${limitTimeWords(next, now)}` : ''}`}
      title={`${n} ${n === 1 ? 'session' : 'sessions'} stopped by a usage limit`}>
      <LimitTag tag="Limited" />
      {/* Two lines, always: the counts, then the next reset, so it reads the same at every width. */}
      <span className="status-limit-summary-text">
        <span className="status-limit-summary-counts">
          {parts.map((p, i) => (
            <span key={p.key}>{i > 0 ? ' · ' : ''}<button type="button" className="status-limit-summary-part" data-testid={`status-limit-summary-${p.key}`}
              title={`Show ${p.words === '1 waiting' ? 'it' : 'them'}: under ${p.key === 'waiting' ? 'Waiting' : 'Needs you'}`}
              onClick={() => onShow(p.key, p.tasks.map((t) => t.id))}>{p.words}</button></span>
          ))}
        </span>
        {next ? <span className="status-limit-summary-when">Next reset {limitTimeWords(next, now)}</span> : null}
      </span>
    </div>
  );
}

/** A pointer drag, never a touch: on a phone a finger on a row scrolls the list. */
class WatchPointerSensor extends PointerSensor {
  static activators: typeof PointerSensor.activators = PointerSensor.activators.map((activator) => ({
    ...activator,
    handler: (event, options) => event.nativeEvent.pointerType !== 'touch' && activator.handler(event, options),
  }));
}
const WATCH_DRAG = { activationConstraint: { distance: 5 } };
// A row that was just dropped takes its place at once, with no slide back from where it started.
const noAnimateAfterDrag: AnimateLayoutChanges = (args) => (args.isSorting || args.wasDragging ? false : defaultAnimateLayoutChanges(args));

const SortableWatchCard = memo(function SortableWatchCard({ task, handlers, twoLine }: { task: Task; handlers: SectionRowHandlers; twoLine: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, animateLayoutChanges: noAnimateAfterDrag });
  const drag = useMemo<RowDrag>(() => ({
    setNodeRef, attributes, listeners, isDragging,
    style: { transform: CSS.Transform.toString(transform), transition, ...(isDragging ? { zIndex: 2, position: 'relative' as const } : {}) },
  }), [setNodeRef, attributes, listeners, isDragging, transform, transition]);
  return <SectionCard task={task} sectionKey="watching" handlers={handlers} twoLine={twoLine} drag={drag} />;
});

/** Watching's rows, in the order the user drags them to (watchReorder writes it to the tasks).
 *  `rows` are the ones shown, `all` the whole section (they start alike), so a drop is placed
 *  among the rows behind "Show more" too. */
function WatchingRows({ rows, all, handlers, twoLine, onReorder }: { rows: readonly Task[]; all: readonly Task[]; handlers: SectionRowHandlers; twoLine: boolean; onReorder: NonNullable<SectionRowHandlers['onReorderWatching']> }) {
  const sensors = useSensors(useSensor(WatchPointerSensor, WATCH_DRAG));
  const ids = useMemo(() => rows.map((t) => t.id), [rows]);
  const onDragEnd = useCallback((e: DragEndEvent) => {
    const to = e.over ? ids.indexOf(String(e.over.id)) : -1;
    if (to < 0 || String(e.active.id) === String(e.over?.id)) return;
    const writes = watchReorder(all, String(e.active.id), to, Date.now());
    if (writes.length) onReorder(writes);
  }, [ids, all, onReorder]);
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SameOrderSortableContext items={ids} strategy={verticalListSortingStrategy}>
        {rows.map((task) => <SortableWatchCard key={task.id} task={task} handlers={handlers} twoLine={twoLine} />)}
      </SameOrderSortableContext>
    </DndContext>
  );
}

/** Rows a section holds in the model, and the count its heading shows. */
export function sectionRowsOf(model: StatusSectionsModel, key: StatusSectionKey): { tasks: Task[]; count: number } {
  switch (key) {
    case 'watching': return { tasks: model.watching, count: model.watching.length };
    case 'needs': return { tasks: model.needs, count: model.needs.length };
    case 'waiting': return { tasks: model.waiting, count: model.waiting.length };
    case 'notstarted': return { tasks: model.notstarted, count: model.notstarted.length };
    case 'background': return { tasks: model.background, count: model.background.length };
    case 'done': return { tasks: model.done, count: model.done.length + model.doneUnloaded };
    default: return { tasks: model.working, count: model.workingCount };
  }
}

/**
 * Approvals a script waits on (`walnut approve`) are drawn first in Needs you: they need the
 * person as much as any task there. 'with-needs': the section the panel already draws; 'alone':
 * the panel does not draw Needs you (By project keeps those tasks in its list), so a Needs you
 * section holding only the approvals joins the run while one waits. The approvals show even
 * when the person folded Needs you (its tasks stay folded): each one blocks a script, for minutes.
 */
export type NeedsApprovals = 'with-needs' | 'alone';

/** A run of sections the panel draws itself; an empty one draws nothing. */
export function StatusSectionGroup({ keys, model, open, onToggle, handlers, approvals }: {
  keys: readonly StatusSectionKey[];
  model: StatusSectionsModel;
  open: Record<StatusSectionKey, boolean>;
  onToggle: (key: StatusSectionKey) => void;
  handlers: SectionRowHandlers;
  approvals?: NeedsApprovals;
}) {
  const pending = usePendingApprovals();
  // An approval its task's row shows with its buttons (Action needed) is not counted again in the
  // one line; a folded Needs you still counts every one.
  const onRows = useMemo(() => {
    if (!open.needs) return new Set<string>();
    return new Set(sectionRowsOf(model, 'needs').tasks.flatMap((t) => (t.user_status?.actions ?? []).filter((i) => i.kind === 'approval').map((i) => i.id)));
  }, [model, open.needs]);
  const waiting = approvals ? pending.filter((p) => !onRows.has(p.id)) : [];
  // The section its heading just opened: its rows slide down into place, once.
  const [revealing, setRevealing] = useState<StatusSectionKey | null>(null);
  const toggle = (key: StatusSectionKey) => {
    setRevealing(open[key] ? null : key);
    onToggle(key);
  };
  const alone = approvals === 'alone' && !keys.includes('needs');
  const shownKeys: readonly StatusSectionKey[] = alone && waiting.length > 0
    ? (keys[0] === 'watching' ? ['watching', 'needs', ...keys.slice(1)] : ['needs', ...keys])
    : keys;
  return (
    <>
      {shownKeys.map((key) => {
        const rows = sectionRowsOf(model, key);
        const extra = key === 'needs' && waiting.length > 0;
        const tasks = extra && alone ? [] : rows.tasks;
        const taskCount = extra && alone ? 0 : rows.count;
        const count = taskCount + (extra ? waiting.length : 0);
        // Every section has its heading, Needs you included (2026-10-31: its rows ran on
        // under Watching's heading and read as Watching's).
        // Completed with older tasks still unloaded stays reachable, even at 0 loaded.
        const archiveLeft = key === 'done' && model.archiveLeft;
        if (count === 0 && !archiveLeft) return null;
        return (
          <section key={key} className={`status-section status-section-block-${key}`} aria-label={STATUS_SECTION_LABELS[key]} {...{ [FOLD_KEY_ATTR]: key }}>
            <StatusSectionHeading sectionKey={key} count={count} open={open[key]} onToggle={toggle} more={archiveLeft}
              limited={key === 'waiting' ? tasks.filter((t) => limitedLine(t.user_status)).length : 0}
              asks={key === 'background' ? backgroundNeedsCount(tasks) : 0} />
            {/* A folded Needs you still shows its approvals: a script is blocked on each, for minutes. */}
            {extra && <ApprovalRows list={waiting} variant="home" />}
            {open[key] && (taskCount > 0 || archiveLeft) && <SectionRows sectionKey={key} tasks={tasks} total={taskCount} handlers={handlers} archiveLeft={archiveLeft}
              reveal={revealing === key} onRevealed={() => setRevealing(null)} />}
          </section>
        );
      })}
    </>
  );
}
