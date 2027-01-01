import { countRender } from '@/utils/render-count';
import { matchParentRef, refNamesId } from '../../../../src/lib/id-ref';
import { useState, useMemo, useEffect, useLayoutEffect, useRef, memo, startTransition, type ComponentProps, type CSSProperties, type Dispatch, type SetStateAction, type DragEvent as ReactDragEvent, type ReactNode } from 'react';
import { MicField, MicInput, type BoxMicHandle } from '@/components/common/BoxMic';
import { useSendAfterDictation } from '@/hooks/useSendAfterDictation';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { sameOrder, useSameSet } from '@/hooks/useSameSet';
import { useDeferredQuery } from '@/hooks/useDeferredQuery';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { useScrollAnchor } from '@/hooks/useScrollAnchor';
import { useRowsStillUnderBar } from './useRowsStillUnderBar';
import { manualMoved, orderToDraw } from './draw-order';
import { useDraft } from '@/hooks/useDraft';
import { useIntegrations } from '@/hooks/useIntegrations';
import { draftKey } from '@/utils/drafts';
import { createPortal } from 'react-dom';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { INBOX_PROJECT, isInboxProject, type Task as CoreTask } from '@open-walnut/core';
import type { BatchTaskOutcome } from '@/api/tasks';
import { useEvent } from '@/hooks/useWebSocket';
import { useConfirm, usePrompt } from '@/hooks/useConfirm';
import { useNotificationActions } from '@/contexts/notifications';
import { useHeldReleases, useTaskStoreActions, useTasksContextSafe } from '@/contexts/TasksContext';
import { useFocusBarContextSafe } from '@/contexts/FocusBarContext';
import { useTaskUndo } from '@/undo/TaskUndoContext';
import { useWatchReorder } from './WatchToggle';
import { fullTime, timeAgo } from '@/utils/time';
import { scrollLog } from '@/utils/scroll-debug';
import { landOnRow } from '@/utils/scroll-land';
import { completeToggleTitle, resolveTaskSessionId, phasePickerChoices, taskNeedsAction, taskUserState } from '@/utils/session-status';
import { isPhoneLayout, phoneOpenKeepsList, phonePhaseAttrs, phoneRowFocusOpts, phoneTitleTapOpens, usePhoneHomeList } from './phone-row-behavior';
import { PhoneNeedsYouStrip } from './PhoneNeedsYouStrip';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { PhoneRowExtras } from './PhoneRowExtras';
import type { UseFavoritesReturn } from '@/hooks/useFavorites';
import type { UseOrderingReturn } from '@/hooks/useOrdering';
import * as ICONS from '../common/Icons';
import { EmptyState, LoadingState, UnavailableState } from '../common/EmptyState';
import type { TaskPriority } from '@open-walnut/core';
import { isHiddenFromTaskLists, orgDisplayTitle } from '@open-walnut/org-tree';
import { priorityRank } from '@open-walnut/task-query';
import { TodoSearchBar } from './TodoSearchBar';
import { NavigationHeading, NavigationSection, NavigationSections } from './NavigationSections';
import { useRecentOpenedTasks } from './useRecentOpenedTasks';
import { footerStatusScope } from './footer-scope';
import type { ContextMenuItem } from '@/components/common/ContextMenu';
import { TAB_BAR_HIDDEN_TABS_KEY, TASK_SHORTCUTS_KEY, useNavigationList, useNavigationPreference } from '@/hooks/useNavigationPreference';
import { AgentSearchPanel } from './AgentSearchPanel';
import { NewLauncherButton } from './NewLauncherButton';
import { TierPlusButton } from './ProjectHeaderMenus';
import { TierSeparatorRow, SortableTierSeparatorRow } from './TierSeparatorRow';
import {
  anchorsForSlot,
  isSeparatorId,
  newSeparatorId,
  placeSeparators,
  projectAnchorsForSlot,
  reanchorSeparatorsAfterMove,
  removeSeparator,
  snapSlotOutOfGroup,
  syncSeparatorAnchorsFromArr,
  upsertSeparator,
  withSeparatorSentinels,
  type SeparatorMode,
  type TierSeparator,
} from './tier-separators';
import { TaskStartButton } from './TaskStartButton';
import { CronPill } from '@/components/sessions/CronPill';
import { tierLabelOf } from '@/components/sessions/task-meta-constants';
import { TriggerPill } from '@/components/routines/TriggerPill';
import { TaskLimitPill } from './limit-row';
import { TaskFallbackTag } from './fallback-row';
import { ImportedPill } from '@/components/tasks/ImportedPill';
import { WorkspacePill } from '@/components/workspaces/WorkspacePill';
import { waitingStartColumnOf } from '@/components/workspaces/preparing-columns';
import { TaskTagPills } from '@/components/tasks/TaskTagPills';
import { SubtaskPill } from './SubtaskPill';
import { LeaderPill } from './LeaderPill';
import { PrPill } from './PrPill';
import { watchablePrUrls } from '../../../../src/core/pull-requests/model';
import { AwaySyncMark } from './AwaySyncMark';
import { countSubtasksByParent, resolveParentRef, withSubtaskContext } from './task-tree-index';
import { ProjectSourceBadge } from './ProjectSourceBadge';
import { useProjectRegistry } from '@/hooks/useProjectRegistry';
import { useShowPriority } from '@/hooks/useShowPriority';
import { createProject } from '@/api/projects';
import { ProjectSourcePicker } from './ProjectSourcePicker';
import { log } from '@/utils/log';
import {
  mapServerTaskSearchResults,
  taskReferenceMatchField,
} from './search-results';
import { arrangeSearchResults, taskMatchesCeoName, taskMatchesLiterally } from './search-relevance';
import { taskMatchesDateTag } from './date-tag-search';
import '@/styles/todo-search.css';
import '@/styles/row-pill-fit.css';
import '@/styles/toolbar-fit.css';
import { useToolbarFit } from '@/hooks/useToolbarFit';
import { HeaderFitMore } from '@/components/common/HeaderFit';
import { useTaskSearch } from '@/hooks/useTaskSearch';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  useSensor,
  useSensors,
  useDroppable,
  closestCenter,
  type DragStartEvent,
  type DragOverEvent,
  type DragEndEvent,
  type DragCancelEvent,
  type DraggableAttributes,
  type DraggableSyntheticListeners,
  type CollisionDetection,
  type DroppableContainer,
  type Modifier,
} from '@dnd-kit/core';
import { PointerSensor } from '@/utils/dnd-pointer-sensor';
import {
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
  defaultAnimateLayoutChanges,
  type AnimateLayoutChanges,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { SameOrderSortableContext } from '@/components/common/SameOrderSortableContext';
import { dragBus } from '@/utils/drag-bus';
import { observeRowFit } from '@/utils/row-fit';
import { observeMetaLineFit } from '@/utils/meta-line-fit';
import { TaskKebabMenu } from './TaskKebabMenu';
import { formatWaitUntil } from './TaskStatusControl';
import { checksBackWords, parkClockWords, untilWords } from '../common/date-time-pick';
import { TaskBatchMenu } from './TaskBatchMenu';
import { type SortBy, type GroupBy } from './ViewDropdown';
import {
  SORT_VALUES, commonValue, groupOfTierMode, keepPinOrder, orderLists,
  parseTierSorts, tierModeOfGroup, type TierViewMode,
} from './list-order';
import { FilterBar } from './FilterBar';
import { DisplayButton } from './DisplayMenu';
import type { DisplayMenuProps, FilterBarController, FilterDim, FilterOrigin, FilterState } from './filter-bar-types';
import { OPEN_PHASES, hasAllOpen, isDefaultStatus } from './filter-bar-model';
import { buildFilterEvalContext, dimPasses, hiddenByReasons, hiddenByText, passesChips, viewRuleOptions, type FilterEvalContext } from './filter-predicate';
import { useHomeFilters, useArchiveFetch, useCreatedOutsideToast } from './useHomeFilters';
import { archiveNarrowed, footerScope } from './TodoFilterFooter';
import { LimitedSummary, StatusSectionGroup, sectionRowsOf, type SectionRowHandlers } from './StatusSections';
import { RowAsks } from '@/components/actions/RowAsks';
import { useRowHasAsks } from '@/components/actions/useRowCards';
import { SearchAskLine } from './SearchAskLine';
import { ProjectStatusFolds, useProjectFolds } from './PanelDesignParts';
import { bottomStatusSections, foldTasksByProject, leftoverFoldProjects, projectFoldKey, usePanelDesign, type ProjectFoldTasks } from './panel-design';
import { FOLD_PANEL_ATTR, statusSectionFoldKind, statusSectionsOpen } from './section-fold-rule';
import { firstVisitFoldAll, firstVisitFolds } from './first-visit-folds';
import { parentsToAutoOpen, recordAutoOpened } from './auto-open-parents';
import { useFoldStore } from './useFoldStore';
import {
  LS_JUMP_SECTIONS_KEY, LS_STATUS_SECTIONS_KEY, STATUS_SECTION_ORDER, buildStatusSections, drawnSectionOf, isBackground, isWatched, stateSectionNoNeeds, stateSectionOf, type DrawnSectionKey, type StatusSectionKey, type StatusSectionsModel,
} from './status-sections';
import { EXIT_GRACE_MS, graceClosedSince, inCompletionGrace, inParkingGrace, newDrawnStates, noteDrawnStates } from './exit-grace';
import { WORKER_FOLD_KEEP, foldHostOf, foldLeaderOf, foldSections, useWorkerFold, withId, type FoldedSections, type WorkerFoldView } from './worker-fold';
import type { WorkerFoldCtl } from './WorkerFoldTree';
import { isProjectJump, projectJumpHolds, projectJumpSection, startProjectJump, type ProjectJump } from './project-jump';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { useExperimental } from '@/hooks/useExperimental';
import { ThreadSearchRows } from './ThreadSearchRows';
import { LinkAnswer, tasksInAnswer } from '@/components/artifacts/LinkAnswer';
import { TodoProjectsMiniBar } from './TodoProjectsMiniBar';
import { TodoFilterEmpty, TodoListEmpty, FilterOverrideReasons, OffViewNote, isJustCreated, type ShownPastFilters } from './TodoFilterEmpty';
import { staleDonePinIds } from './pin-search-fold';
import { orderPinnedTier } from '@/utils/pinned-tier-order';
import { foldedId, isFoldedAt, pruneFolds, readFolds, saveFolds, toggleFold, unfold } from './place-folds';
import { ancestorHeadings, buildFolderParents, folderAncestors, folderDepth, nestFolderUnits } from './folder-tree';
import { ancestorChain, foldersHolding, fromPanelGesture, locatePlaceSig, type LocateHold } from './locate-hold';
import { keepHeldRowInView } from './locate-hold-in-view';
import { markProgrammaticScroll, SMOOTH_SCROLL_MS } from '@/utils/programmatic-scroll';
import { laterWhenNotTyping } from '@/utils/typing-now';
import { jumpTo } from '@/hooks/scroll-jump';
import { TaskDatePills } from './TaskDatePills';
import { useVerticalSplitter } from '@/hooks/useVerticalSplitter';
import { useFoldAnchor } from '@/hooks/useFoldAnchor';
import { useResizableHeight } from '@/hooks/useResizableHeight';
import { ProjectDetailPane } from './ProjectDetailPane';
import { onOpenProjectSettings } from '@/utils/project-settings-open';
import { SortableTierCard, TierDropZone, GroupChip } from './FocusSatelliteCards';
import { useFolderContextMenu } from './FolderContextMenu';
import { PROJECT_SORT_OPTIONS, useProjectContextMenu } from './ProjectContextMenu';
import { TierProjectLabelRow } from './TierProjectLabel';
import {
  groupSortableId, parseGroupSentinelGid, isGroupSentinel, taskIdsOnly, withGroupSentinels,
  pruneOrphanSentinels, intoFolderId, isIntoFolderId, parseIntoFolderId, folderWithin,
  isTierLabelId, tierLabelId, tierLabelProject, withProjectLabels, runProjectOf, pruneTierLabels,
  slotFits, cardLanding, folderChains, withoutChainedChips, chainedParents, type SlotRules,
} from './tier-group-sentinels';
import { inferTierDropProject, resolveMoveMigration, sourceDisplayName } from './task-move-project';
import { fadeThenLeave } from './grace-fade';
import { TodoSectionTabs, TODO_SECTIONS, type TodoSection } from './TodoSectionTabs';
import { DEFAULT_HIDDEN_TABS, allViews, tabBarTabs } from './tab-bar-model';
import { FLAT_BATCH_KEY, FRESH_BATCH, LIST_BATCH, cutListBatch, isPastBatch, type ListBatchState } from './list-batch';
import { BUILTIN_TIERS, isBuiltinTier, isRetiredTier, type FocusTier, type CustomTierDef } from '@/api/focus';
import { useInlineTitleEdit } from './useInlineTitleEdit';
// Every fold chevron is the shared icon-only DisclosureButton (`.collapse-chevron` places it).
import { DisclosureButton, DisclosureChevron } from '@/components/controls';
import { useTaskCircle } from '@/hooks/useSessionStatus';
import { openTaskHere } from '@/utils/open-session';
import { projectDisplayName, projectGroupKey, projectIdentity, taskProjectLabel } from '@/utils/project-display';
import { badge, priorityTone } from '@/components/common/badge';
import { ListMoreRow } from '@/components/common/ListMoreRow';
import '@/styles/header-fit.css';

type Task = CoreTask & {
  has_description?: boolean;
  has_summary?: boolean;
  has_ext?: boolean;
  has_note?: boolean;
  is_blocked?: boolean;
};

/** A tier view (Focus, Satellite or a custom tier). */
function isTierSection(s: string): boolean {
  return s === 'focus' || s === 'satellite' || s.startsWith('ct_');
}

/** Inline split-pane target. Project is the single grouping layer, so 'project' is
 *  the only kind; the Inbox's pane is named `Inbox` (its settings, no rename or delete). */
type DetailTarget =
  | { type: 'project'; project: string }
  | null;

interface TodoPanelProps {
  tasks: Task[];
  loading: boolean;
  /** The list's last load failed (useTasks' error): an empty list then says so, with Retry. */
  loadError?: string | null;
  onRetryLoad?: () => void;
  /** A toggle. `drawnDone`: what the row showed when it was pressed (the store's toggleComplete). */
  onComplete: (id: string, drawnDone: boolean) => void;
  onSetPhase?: (id: string, phase: string) => void;
  onCreate: (input: { title: string; priority: string; project?: string; pinnedTier?: FocusTier; capture?: boolean }) => Promise<Task | unknown>;
  onUpdate?: (id: string, updates: { title?: string }) => void;
  onDelete?: (id: string) => void;
  /** Multi-select batch ops — ONE round-trip for the whole selection (a fan-out over
   *  onSetPhase/onDelete would rewrite the store N times and flicker the list row by
   *  row). Resolve with the per-task failures so the bar can warn. */
  onBatchSetPhase?: (ids: string[], phase: string) => Promise<BatchTaskOutcome[]>;
  onBatchDelete?: (ids: string[], opts?: { force?: boolean }) => Promise<BatchTaskOutcome[]>;
  onSetPriority?: (id: string, priority: string) => void;
  onFocusTask?: (task: Task, opts?: { openDetail?: boolean }) => void;
  onClearFocus?: () => void;
  focusedTaskId?: string;
  /** Increments on every focus action — forces re-scroll even for same task */
  focusNonce?: number;
  /** Locate scope for the current focus action. 'pinned' (tier quick-adds) scrolls
   *  the Pinned region only — no TASKS tab switch, no project expansion.
   *  'all' (default) = full locate incl. tab switch. 'locate' = 'all' asked from outside
   *  the panel, which also moves the panel to the task's tier tab or to All. */
  focusScope?: 'all' | 'pinned' | 'locate' | 'created';
  favorites?: UseFavoritesReturn;
  ordering?: UseOrderingReturn;
  /** `project` is '' for Inbox. */
  onReorder?: (project: string, taskIds: string[]) => void;
  onMoveTask?: (taskId: string, project: string, insertNearTaskId?: string) => void;
  onReparentTask?: (taskId: string, newParentId: string | null, opts?: { insertAfterId?: string }) => void;
  /** Called when switching to manual sort — baker freezes current displayed order into the store. */
  onBakeOrder?: (orderedIds: string[]) => void;
  onOpenSession?: (sessionId: string) => void;
  /** One-click "▶ Start": launch a session FOR this task (reusing it, never
   *  creating a second one). Only offered for tasks that don't already own a
   *  session — those get the open-session affordances instead. */
  onStartSession?: (task: Task) => void;
  onOpenTriageForTask?: (taskId: string) => void;
  onPinTask?: (taskId: string) => void;
  onUnpinTask?: (taskId: string) => void;
  onReorderPinned?: (newIds: string[]) => void | Promise<void>;
  onSetTier?: (taskId: string, tier: FocusTier, newPinnedOrder?: string[]) => void | Promise<void>;
  onSetDate?: (taskId: string, date: string | null) => void;
  onSetStartDate?: (taskId: string, date: string | null) => void;
  pinnedTaskIds?: Set<string>;
  /** Focus members. Satellite is every other pin outside a custom tier, so a pin stored in the
   *  retired Parked tier (`wait`, RETIRED_TIERS) draws there. */
  focusTaskIds?: Set<string>;
  /** User-defined tier registry (Settings → Focus Tiers), registry order. */
  customTiers?: CustomTierDef[];
  /** False until the registry's first fetch resolves — gates stale-tab self-heal. */
  customTiersLoaded?: boolean;
  /** Per custom-tier-id membership sets (mirrors focusTaskIds). */
  customTierIds?: Record<string, Set<string>>;
  /** When true, suppress opening the detail panel for the focused task (e.g. chat task-ref clicks). */
  suppressDetail?: boolean;
  /**
   * The tab bar is always on (the browser extension's first page, where the panel is the only list
   * and has no sidebar): the person's "Show tab bar" choice is Home's, not this panel's.
   */
  tabBarAlways?: boolean;
  /** Set of task IDs whose session is open on the home page — highlights their cards. */
  openSessionTaskIds?: Set<string>;
  /** Every task open in this window (a session column, the chat slot's ask, a full-screen detail): Recent greys them. */
  openInWindowTaskIds?: Set<string>;
  // operationError VALUE is surfaced globally via the unified notification toaster
  // (AppShell), so TodoPanel only needs the report callback, not the value.
  onOperationError?: (msg: string) => void;
  /** Externally-set project (e.g. from URL deep link). When it changes from undefined to a value, the tab switches. */
  externalProject?: string;
  /** Fires whenever the active project tab changes (for URL sync). */
  onProjectChange?: (project: string) => void;
  /** Toolbar "+" — opens the todo-anchored launcher popover (Session | Task
   *  tabs, Session default) rendered by MainPage inside the task panel. */
  onOpenLauncher?: () => void;
  /** Project header "+": open a draft session column seeded with this project
   *  (path prefilled from the project's default cwd/host). */
  onOpenLauncherForProject?: (project: string) => void;
  /** Pin-tier header "+": open a draft session column with `meta.pinTier` preset
   *  to this tier (built-in name or a `ct_*` custom tier id). */
  onOpenLauncherForTier?: (tier: string) => void;
  /** ✦ AI search card's "Open as session": continue `query` as a conversation.
   *  MainPage reopens the session the lane ran the search in, or (no such
   *  session) starts an Ask Walnut session on `message`, the search briefing.
   *  Settles when the round-trip lands. */
  onOpenSearchSession?: (
    message: string,
    query: string,
    opts: { search: boolean; progressId?: string },
  ) => Promise<void> | void;
  /** Virtual-group name registry: group_id → label. */
  taskGroups?: Record<string, string>;
  /** Group ids hidden from the Focus (pinned) area — their cards are skipped there. */
  hiddenGroups?: Set<string>;
  /** Create a virtual group from ≥2 task ids (label AI-generated if omitted). */
  onGroupTasks?: (taskIds: string[], label?: string, opts?: { moveInto?: string }) => void;
  /** Add task(s) to an existing group — used when dragging a task onto a grouped one. */
  onAddToGroup?: (groupId: string, taskIds: string[], opts?: { moveInto?: string; after?: PromiseLike<unknown> }) => void;
  /** Remove a single task from its virtual group. */
  onUngroupTask?: (taskId: string) => void;
  /** Remove several tasks from their group(s) in one call (used to dissolve a whole cluster). */
  onUngroupTasks?: (taskIds: string[]) => void;
  /** Rename a virtual group. */
  onRenameGroup?: (groupId: string, label: string) => void;
  /** Show/hide a group in the Focus (pinned) area (membership untouched). */
  onSetGroupHidden?: (groupId: string, hidden: boolean) => void;
  /** Folder metadata: group_id → owning project / parent / member count. Drives
   *  empty-folder rows (a created-but-unfilled folder must render) and the
   *  per-project scoping of folder rows. */
  folderMeta?: Record<string, { project: string; parent_id?: string; memberCount: number }>;
  /** Create an EMPTY folder under a project ('' = Inbox). */
  onCreateFolder?: (label: string, project: string, parentId?: string) => void;
  /** Delete a folder: members fall back to the project in place. */
  onDeleteFolder?: (groupId: string) => void;
  /** Move a folder to another project ('' = Inbox): subfolders + members travel
   *  with it. May resolve false (server refused, or a move for this folder is
   *  already in flight), which the panel needs to know before it registers the
   *  destination project locally. */
  onMoveFolderToProject?: (groupId: string, project: string) => void | Promise<boolean>;
  /** Nest a folder under another (null = make it top-level); the pinned tiers' chip
   *  drop uses it. Same-project only, as the server rules. */
  onSetFolderParent?: (groupId: string, parentId: string | null) => void;
  /** What Home adds to the panel (its found computers' Connect / Not now, the welcome card),
   *  placed right under the toolbar, outside every scroll container: never under the notice stack
   *  at the bottom left. */
  banner?: ReactNode;
}


/**
 * Freeze a derived value while `frozen` is true: returns the last value computed
 * while NOT frozen. Invariant #5 of the pinned-drag stability contract (see the
 * drag-freeze comment above handlePinnedDragStart): during a pinned drag the
 * DndContext subtree's render model must be immune to EXTERNAL store churn
 * (task:updated WS echoes, refetches, last_session_update touches) \u2014 otherwise
 * cards remount/re-sort mid-drag, dnd-kit's useRect sees a new element identity
 * every commit, and its layout-effect setState loops into React #185. The
 * previous invariants (8ac5bb7) froze only the tier ORDER refs; every new
 * derived layer added downstream (visibleTaskIds filter, recentTasks sort)
 * silently escaped the freeze \u2014 this hook freezes at the model level instead.
 */
function useFrozenWhile<T>(value: T, frozen: boolean): T {
  const ref = useRef(value);
  if (!frozen) ref.current = value;
  return ref.current;
}

// Shared empty set for the tierGraceUnion fast path — one identity so memos
// keyed on the result don't churn. Never mutate.
const EMPTY_ID_SET: Set<string> = new Set<string>();

/** Where a tier sits, for the drag-start scroll anchor: its box, not its heading, which can be
 *  stuck to the top and stay put while the rows above it grow. */
function anchorTop(el: Element): number {
  return (el.closest('.todo-pinned-subgroup') ?? el).getBoundingClientRect().top;
}

/** The top band of a folder chip that still reads "insert above the folder" rather
 *  than "into it" (the rest of the row, and anything below its text, is "into"). */
const FOLDER_CHIP_ABOVE_BAND = 0.3;
/** How long a Limited summary count marks the rows it led to, and holds the first at the top. */
const LIMIT_FLASH_MS = 1800;

/** A tier's slot rules (slotFits) by its SortableContext id, which is the tier id;
 *  null for any other list (Recent). */
type SlotRulesFor = (tier: string) => SlotRules | null;

type SortableSlot = { containerId: string; index: number; items: string[] };
const sortableSlot = (data: { current?: unknown } | undefined): SortableSlot | undefined =>
  (data?.current as { sortable?: SortableSlot } | undefined)?.sortable;

/**
 * The frame dnd-kit draws when `over` is named: `over`'s list with the dragged row at its
 * slot. Same list: the row takes `over`'s index. Another tier: handlePinnedDragOver's
 * insert, right above `over` (a folder chip or line goes above the chips a folder's first
 * row sits under; a card goes exactly there, which may be inside the folder). null for
 * anything that is not a tier row (a drop zone, Recent).
 */
function slotFrame(activeId: string, over: Pick<DroppableContainer, 'id' | 'data'>, rulesFor: SlotRulesFor): { arr: string[]; at: number; tier: string; rules: SlotRules } | null {
  const target = sortableSlot(over.data);
  const rules = target ? rulesFor(target.containerId) : null;
  if (!target || !rules) return null;
  const from = target.items.indexOf(activeId);
  if (from !== -1) return { arr: arrayMove(target.items, from, target.index), at: target.index, tier: target.containerId, rules };
  const arr = [...target.items];
  let at = arr.indexOf(String(over.id));
  if (at === -1) return null;
  if (!rules.pinnedCard?.(activeId)) while (at > 0 && isGroupSentinel(arr[at - 1])) at--;
  arr.splice(at, 0, activeId);
  return { arr, at, tier: target.containerId, rules };
}

/** A card pinned on the board when the drag started (every tier shares the predicate). */
const isBoardCard = (rulesFor: SlotRulesFor | null, id: string): boolean => !!rulesFor?.('focus')?.pinnedCard?.(id);

/** Would naming `over` leave the dragged row where the tier keeps it? A board card fits
 *  anywhere its slot can file it (cardLanding); a folder, a line or a card from Recent
 *  only where the clustering keeps it (slotFits). */
function overFits(activeId: string, over: DroppableContainer, rulesFor: SlotRulesFor): boolean {
  const frame = slotFrame(activeId, over, rulesFor);
  if (!frame) return true;
  return frame.rules.pinnedCard?.(activeId)
    ? cardLanding(frame.arr, frame.at, frame.rules).fits
    : slotFits(frame.arr, frame.at, frame.rules);
}

/**
 * The chips' rule for the status sections and the By project folds. Date at its default
 * ("Available now") only puts a task that has not started yet under Waiting / snoozed; any
 * other Date is the user's chip and narrows every section. Module level, so the two
 * predicates hold only `ctx`, not the render of the panel that asked for them.
 */
function sectionRulesFor(ctx: FilterEvalContext): { passes: (t: Task) => boolean; snoozed?: (t: Task) => boolean } {
  const dateDefault = ctx.state.date === 'now';
  // The same rule the "Hidden by" reasons read (viewRuleOptions), so the two cannot drift.
  const rule = viewRuleOptions(ctx, 'sections');
  return {
    passes: (t) => passesChips(t, ctx, rule),
    snoozed: dateDefault ? (t) => !dimPasses(t, 'date', ctx) : undefined,
  };
}

/**
 * The worker fold's controller (WorkerFoldTree.tsx). Module level, so its handlers hold only
 * these inputs, never the render of the panel that built it (useLeanCallback.ts).
 */
function makeWorkerFoldCtl({ workerFolds, workerFold, setWorkerFold, tasks, shownSectionModel, openStatusSection }: {
  workerFolds: FoldedSections<StatusSectionKey>;
  workerFold: WorkerFoldView;
  setWorkerFold: Dispatch<SetStateAction<WorkerFoldView>>;
  tasks: Task[];
  shownSectionModel: StatusSectionsModel;
  openStatusSection: (key: StatusSectionKey) => void;
}): WorkerFoldCtl {
  // A team down to its last level: a worker shown as a row carries its own workers in a tree of its own.
  const teamOf = (hostId: string): string[] => {
    const out: string[] = [];
    const seen = new Set<string>([hostId]);
    const walk = (id: string) => {
      for (const e of workerFolds.trees.get(id) ?? []) {
        if (seen.has(e.task.id)) continue;
        seen.add(e.task.id);
        out.push(e.task.id);
        walk(e.task.id);
      }
    };
    walk(hostId);
    return out;
  };
  // A worker shown as a row is drawn in its own section, which may be folded: open it, so the
  // row the user asked for is on screen.
  const openSectionsOf = (ids: readonly string[]) => {
    const want = new Set(ids);
    for (const k of STATUS_SECTION_ORDER) {
      if (sectionRowsOf(shownSectionModel, k).tasks.some((t) => want.has(t.id))) openStatusSection(k);
    }
  };
  return {
    trees: workerFolds.trees,
    quiet: workerFolds.quiet,
    movedFrom: workerFolds.movedFrom,
    isOpen: (id) => workerFold.open.includes(id),
    toggleOpen: (id) => setWorkerFold((v) => ({ ...v, open: withId(v.open, id, !v.open.includes(id)) })),
    separate: (id, on) => {
      setWorkerFold((v) => ({ ...v, separate: withId(v.separate, id, on) }));
      if (on) openSectionsOf([id]);
    },
    // The whole team, every level: each leader in it shows (or folds) its own workers too.
    showTeam: (id, on) => { if (on) openSectionsOf(teamOf(id)); setWorkerFold((v) => {
      const team = teamOf(id);
      const all = new Set([id, ...team]);
      const teams = on ? [...all].reduce((l, x) => withId(l, x, true), v.teams) : v.teams.filter((x) => !all.has(x));
      return { ...v, teams, separate: on ? v.separate : v.separate.filter((x) => !all.has(x)) };
    }); },
    foldBackOf: (t) => {
      const leader = foldLeaderOf(tasks, t);
      if (!leader) return null;
      const team = workerFold.teams.includes(leader.id);
      return team || workerFold.separate.includes(t.id) ? { leader, team } : null;
    },
  };
}

/** One row's Move up: swap it with `prevId` in its group's full order. */
interface MoveUpSwap { prevId: string; fullGroupTasks: Task[]; project: string }

/** Takes the ref, not a reader closure: a closure made in the component would keep the render that made it. */
function makePinnedCollision(rulesRef: { readonly current: SlotRulesFor | null }): CollisionDetection {
  return (args) => {
    const point = args.pointerCoordinates;
    const activeId = String(args.active.id);
    const rules = rulesRef.current;
    const fits = (container: DroppableContainer) => !rules || overFits(activeId, container, rules);
    const hit = (container: DroppableContainer) => [{ id: container.id, data: { droppableContainer: container, value: 0 } }];
    if (point) {
      const under = document.elementFromPoint(point.x, point.y);
      if (under?.closest('.todo-unpin-zone')) return [];
      for (const container of args.droppableContainers) {
        if (!String(container.id).endsWith('-header-drop-zone')) continue;
        const rect = container.node.current?.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0 && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom) {
          return hit(container);
        }
      }
      // A folder's row is a POINTER target, like the tier headings, read off its measured
      // rect (the layout dnd-kit sorts in; the row's SORTABLE rect, which dnd-kit
      // re-measures when a row crosses into its tier, never the `into:` twin's). Its top
      // band means "a slot above the folder"; the rest means "into it":
      //  - for a dragged FOLDER (and a card from Recent), the row's `into:` droppable,
      //    which is not a sortable item, so the list stays at rest and the row alone
      //    lights up. A folder never takes itself or one of its subfolders;
      //  - for a card on the board, the slot right under the row, the folder's first
      //    place: the gap opens there and the row lights (cardLanding), and the list
      //    never goes back to rest under a moving card (that made it flick between its
      //    own place and the slot it was pointed at).
      // A heading stuck over the rows (the section or tier one) covers them: no row
      // under it is a target.
      const activeFolder = isGroupSentinel(activeId) ? parseGroupSentinelGid(activeId) : null;
      const boardCard = isBoardCard(rules, activeId);
      const find = (id: string | undefined) => (id === undefined ? undefined : args.droppableContainers.find((c) => String(c.id) === id));
      const pointerTargets = !isSeparatorId(activeId) && !under?.closest('.navigation-heading');
      for (const container of pointerTargets ? args.droppableContainers : []) {
        const cid = String(container.id);
        if (!isIntoFolderId(cid)) continue;
        const { groupId, tier } = parseIntoFolderId(cid);
        // (A chain row's target is its deepest folder, which a dragged chain row holds.)
        if (activeFolder ? folderWithin(groupId, activeFolder, rules?.(tier)?.parentOf) : !boardCard && groupId === rules?.(tier)?.folderOf(activeId)) continue;
        // The row's sortable id: its own folder's chip, the top folder's for a chain row.
        const rowId = (container.data.current as { rowId?: string } | undefined)?.rowId ?? groupSortableId(groupId, tier);
        const rect = args.droppableRects.get(rowId) ?? container.rect.current;
        if (!rect || rect.width <= 0 || rect.height <= 0) continue;
        if (point.x < rect.left || point.x > rect.left + rect.width || point.y < rect.top || point.y > rect.top + rect.height) continue;
        // dnd-kit puts the dragged row where the row it names was: below it when the
        // dragged row comes from above, above it otherwise (a row from another tier is
        // inserted above it). So each slot names a different row by direction.
        const chip = find(rowId);
        const slot = chip ? sortableSlot(chip.data) : undefined;
        const at = slot ? slot.items.indexOf(activeId) : -1;
        const fromAbove = !!slot && at !== -1 && at < slot.index;
        if (point.y >= rect.top + Math.max(6, rect.height * FOLDER_CHIP_ABOVE_BAND)) {
          if (!boardCard) return hit(container);
          // Under the row: the row itself from above, its next row otherwise.
          let below = fromAbove ? chip : undefined;
          for (let k = (slot?.index ?? 0) + 1; !below && slot && k < slot.items.length; k++) below = find(slot.items[k]);
          below ??= chip;
          if (below && fits(below)) return hit(below);
          break;
        }
        // Above the row: the row before it from above (the dragged row itself when it
        // already sits there: no move), the row itself otherwise.
        const above = fromAbove && slot ? find(slot.items[slot.index - 1]) : chip;
        if (above && fits(above)) return hit(above);
        break;
      }
    }
    // The closest row whose slot the drop can honour (overFits): a slot opens only
    // where the drop keeps what lands there, so the preview is the result. None nearby
    // = the dragged row stays where it is.
    const centered = closestCenter({
      ...args,
      droppableContainers: args.droppableContainers.filter((container) => {
        const id = String(container.id);
        return !id.endsWith('-header-drop-zone') && !isIntoFolderId(id);
      }),
    });
    // A tier's own drop zone is the whole list, so its center sits among the rows, and a
    // card whose center is between two rows could rank it first: the drop then named the
    // tier, not the row the preview had opened, and a move into that row's project was
    // lost (2026-11-03, CI: task-move-project). With rows in the tier it only catches what
    // no row takes; an empty tier keeps it as its one target.
    const tierHasRows = (tier: string) => args.droppableContainers.some((c) => String(c.id) !== activeId && sortableSlot(c.data)?.containerId === tier);
    const isFallbackZone = (collision: (typeof centered)[number]) => {
      const id = String(collision.id);
      return id.endsWith('-drop-zone') && tierHasRows(id.slice(0, -'-drop-zone'.length));
    };
    const ranked = [...centered.filter((c) => !isFallbackZone(c)), ...centered.filter(isFallbackZone)];
    // The search stays in the project run the pointer is in (the nearest row's run):
    // a card aimed between two folders slides to the end of its own run's loose cards,
    // it never jumps into whichever other project happens to have a legal slot closer.
    const containerOf = (collision: (typeof ranked)[number]) =>
      (collision.data as { droppableContainer?: DroppableContainer } | undefined)?.droppableContainer;
    const runOf = (container: DroppableContainer): string | null => {
      const slot = sortableSlot(container.data);
      if (!slot) return null;
      for (let i = slot.index; i >= 0; i--) if (isTierLabelId(slot.items[i])) return `${slot.containerId}|${slot.items[i]}`;
      return `${slot.containerId}|`;
    };
    const nearest = ranked[0] ? containerOf(ranked[0]) : undefined;
    const nearestRun = nearest ? runOf(nearest) : null;
    for (const collision of ranked) {
      const container = containerOf(collision);
      if (!container) return [collision];
      const run = runOf(container);
      if (nearestRun !== null && run !== null && run !== nearestRun) continue;
      if (fits(container)) return [collision];
    }
    return ranked.filter((collision) => String(collision.id) === activeId);
  };
}

class TaskPointerSensor extends PointerSensor {
  static activators: typeof PointerSensor.activators = PointerSensor.activators.map(activator => ({
    ...activator,
    handler: (event, options) => event.nativeEvent.pointerType !== 'touch' && activator.handler(event, options),
  }));
}

/** Human label for a tier value: a built-in's board label (a retired one reads Satellite), a
 *  custom id (`ct_*`) resolved through the registry. Same rule as MainPage.tierLabel. */
function tierDisplayLabel(tier: string, customTiers?: CustomTierDef[]): string {
  return tierLabelOf(tier, customTiers);
}

// Action icons: imported from shared Icons.tsx via ICONS.*

// ── LocalStorage persistence helpers ──

const LS_COLLAPSED_SECTIONS_KEY = 'walnut-todo-collapsed-sections';
const LS_EXPANDED_PARENTS_KEY = 'walnut-todo-expanded-parents';
/** The parents the load-time auto-expand opened once already: it never opens them again. */
const LS_AUTO_OPENED_PARENTS_KEY = 'walnut-todo-auto-opened-parents';
/** Project runs in the pinned tiers, folded per (tier, project): place-folds.ts. */
const LS_RUN_FOLDS_KEY = 'walnut-todo-tier-run-folds';
const LS_LEGACY_RUN_FOLDS_KEY = 'walnut-todo-collapsed-projs';
/** Folders, folded per (tier or LIST_PLACE, folder id). */
const LS_FOLDER_FOLDS_KEY = 'open-walnut-folder-folds';
const LS_LEGACY_FOLDER_FOLDS_KEY = 'open-walnut-collapsed-folders';
/** The Projects list's place in the folder fold record. */
const LIST_PLACE = 'list';
// LS_FILTERS_COLLAPSED_KEY removed — filters now inside ViewDropdown
const LS_SORT_KEY = 'walnut-todo-sortBy';
/** The rows the Home list's scroll anchoring holds: task rows and cards, never a sticky heading. */
const HOME_LIST_ROWS = '.todo-panel-item[data-task-id], .todo-pinned-card[data-task-id], .status-section-card[data-task-id]';
/** Per-project task order, `{ [project]: SortBy }`; a project absent here follows LS_SORT_KEY. */
const LS_PROJECT_SORT_KEY = 'walnut-todo-project-sort';
const LS_GROUP_KEY = 'walnut-todo-groupBy';
const LS_SECTION_KEY = 'walnut-todo-active-section';

function readSetFromStorage(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr);
    }
  } catch { /* ignore */ }
  return new Set();
}

function persistSet(key: string, set: Set<string>) {
  try { localStorage.setItem(key, JSON.stringify([...set])); } catch { /* ignore */ }
}

/** The Projects list remembers the projects the user OPENED; every other one, a project
 *  that appears later included, starts folded. The key is new on purpose: the one before
 *  it was converted from an older "folded ones" record whose default was open, so it
 *  marked nearly every project opened (seen 2026-09-23), and projects nobody had
 *  opened showed unfolded. The retired keys are dropped on read. */
const LS_LIST_OPEN_PROJS_KEY = 'walnut-todo-list-opened';
const RETIRED_LIST_FOLD_KEYS = ['walnut-todo-list-open-projs', 'walnut-todo-list-collapsed-projs'];

function readListOpen(): Set<string> {
  try {
    for (const key of RETIRED_LIST_FOLD_KEYS) if (localStorage.getItem(key) !== null) localStorage.removeItem(key);
  } catch { /* Storage off: the first-visit folds. */ }
  return readSetFromStorage(LS_LIST_OPEN_PROJS_KEY);
}

function saveListOpen(open: Set<string>): Set<string> {
  persistSet(LS_LIST_OPEN_PROJS_KEY, open);
  return open;
}

function readSection(): TodoSection {
  try {
    const v = localStorage.getItem(LS_SECTION_KEY);
    // Custom tier tabs persist by id. A stale id (tier deleted elsewhere) is
    // accepted here — the stale-tab effect in TodoPanel switches back to
    // 'focus' once the registry loads and the id isn't in it.
    if (v && ((TODO_SECTIONS as readonly string[]).includes(v) || v.startsWith('ct_'))) return v as TodoSection;
    // The retired Parked tab (and Backlog before it): their tasks draw in Satellite now,
    // so that is where the view goes too, and the kept choice says so from now on.
    if (v && isRetiredTier(v)) { persistSection('satellite'); return 'satellite'; }
  } catch { /* ignore */ }
  return 'all';
}

/** The task's row is drawn in the panel's current view (not folded away): opening it needs no tab switch. */
function rowShownInPanel(taskId: string): boolean {
  const id = window.CSS.escape(taskId);
  // A folded worker's line in its leader's tree counts as drawn (WorkerFoldTree.tsx).
  // Every copy counts: a task can be drawn twice (its Pinned card in a shut folder, its row in
  // Projects as a parent), and only the first one may be the folded one.
  const els = document.querySelectorAll(`.todo-panel [data-task-id="${id}"], .todo-panel [data-fold-task-id="${id}"]`);
  return [...els].some((el) => el.getClientRects().length > 0);
}

function persistSection(section: TodoSection) {
  try { localStorage.setItem(LS_SECTION_KEY, section); } catch { /* ignore */ }
}

/**
 * Per-tier view mode for the pinned tabs:
 *  - 'project' (default): pin order re-clustered into project runs with folder
 *    labels (clusterTierByProject).
 *  - 'custom': the user's raw pin order, no project clustering, no labels.
 * The two underlying orders are SEPARATE persisted stores — pin order lives in
 * the focus store, project order in ordering.projects — so flipping the mode
 * only changes which one drives the render; neither is rewritten. Keyed by tier
 * id ('focus' | ... | ct_*); 'walnut-todo-' prefix rides ui-prefs-sync.
 */
const LS_TIER_VIEW_KEY = 'walnut-todo-tier-view-modes';

function readTierViewModes(): Record<string, TierViewMode> {
  try {
    const raw = localStorage.getItem(LS_TIER_VIEW_KEY);
    if (raw) {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const out: Record<string, TierViewMode> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (v === 'project' || v === 'custom') out[k] = v;
      }
      return out;
    }
  } catch { /* ignore */ }
  return {};
}

function persistTierViewModes(modes: Record<string, TierViewMode>) {
  try { localStorage.setItem(LS_TIER_VIEW_KEY, JSON.stringify(modes)); } catch { /* ignore */ }
}

// Per-tier task sort (the Display menu's Sort in a tier view), keyed like the view
// modes; absent = Manual, the tier's pin order. 'walnut-todo-' prefix rides ui-prefs-sync.
const LS_TIER_SORT_KEY = 'walnut-todo-tier-sorts';

function readTierSorts(): Record<string, SortBy> {
  try { return parseTierSorts(localStorage.getItem(LS_TIER_SORT_KEY)); } catch { return {}; }
}

function persistTierSorts(sorts: Record<string, SortBy>) {
  try { localStorage.setItem(LS_TIER_SORT_KEY, JSON.stringify(sorts)); } catch { /* ignore */ }
}

// Disable layout animation for items that were just dragged to prevent
// the "flash" where both old and new position are briefly visible.
const noAnimateAfterDrag: AnimateLayoutChanges = (args) => {
  const { isSorting, wasDragging } = args;
  if (isSorting || wasDragging) return false;
  return defaultAnimateLayoutChanges(args);
};

// ── SortableTaskItem ──

interface SortableTaskItemProps {
  task: Task;
  isFocused: boolean;
  isDetailOpen?: boolean;
  isRecentlyDone?: boolean;
  /** True when the completion grace period will end in the item being hidden — plays the fade+collapse exit animation. */
  isVanishing?: boolean;
  /** True when a drag over this task's RIGHT indent zone would nest it as a subtask. */
  isNestTarget?: boolean;
  /** True when a drag over this task's LEFT zone would group the two together. */
  isGroupTarget?: boolean;
  depth?: number;               // Nesting depth (0 = top-level, 1 = child, 2 = grandchild, etc.)
  childCount?: number;
  isExpanded?: boolean;           // Whether children are visible (only for parents)
  /** Toggle children visibility. Takes the task id so call sites can pass ONE
   *  stable callback instead of a per-row lambda (per-row lambdas defeat the
   *  memo() wrapper and re-render every mounted row on each panel render). */
  onToggleExpand?: (taskId: string) => void;
  /** Receives the task + mouse event so callers can detect Cmd/Ctrl/Shift
   *  multi-select. Task-first for the same stable-callback reason as above. */
  onClick: (task: Task, e?: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => void;
  /** True when this task is part of the current multi-select set (group-building). */
  isSelected?: boolean;
  /** When true, the panel is in explicit select mode: show a leading checkbox and a
   *  plain click toggles selection (no navigation). */
  selectMode?: boolean;
  /** Toggle this task in/out of the multi-selection (checkbox + select-mode clicks). */
  onSelectToggle?: (taskId: string) => void;
  /** Enter multi-select mode with this task picked (kebab "Select…" entry). */
  onStartSelect?: (taskId: string) => void;
  onSetPhase: (id: string, phase: string) => void;
  onDelete?: (id: string) => void;
  onSetPriority?: (id: string, priority: string) => void;
  onUpdateTitle?: (id: string, title: string) => void;
  onOpenSession?: (sessionId: string) => void;
  /** One-click ▶ — launch a session for this task (see TaskStartButton). */
  onStartSession?: (task: Task) => void;
  onExpandDetail?: (task: Task) => void;
  onClearFocus?: () => void;
  onPinTask?: (taskId: string) => void;
  onUnpinTask?: (taskId: string) => void;
  onSetTier?: (taskId: string, tier: FocusTier, newPinnedOrder?: string[]) => void;
  onSetDate?: (taskId: string, date: string | null) => void;
  onSetStartDate?: (taskId: string, date: string | null) => void;
  onUnparent?: (taskId: string) => void;  // Remove parent_task_id (promote to top-level)
  onMoveUp?: (taskId: string) => void;    // Swap with previous sibling
  onMoveToProject?: (taskId: string, project: string) => void;  // Kebab "Project" select
  isPinned?: boolean;
  pinnedTier?: FocusTier;
  searchContext?: string; // Project label shown at the end of a search / flat-list row
  /** Search rows only: the tier a pinned hit lives in, as a pill (search is one flat list). */
  searchTierLabel?: string;
  /** A search result: what it asks folds to one line under it (SearchAskLine). */
  foldAsks?: boolean;
  filterOverrideReason?: ReactNode;  // Why this task is outside current filters (focus override)
  isFadingOverride?: boolean;     // Task is fading out after focus moved away
  /** Virtual-group rendering: present when this task is part of a multi-member group. */
  groupInfo?: GroupRenderInfo;
  onRenameGroup?: (groupId: string, currentLabel: string) => void;  // Rename the whole group
  onUngroupTask?: (taskId: string) => void;                          // Remove this task from its group
  onDissolveGroup?: (groupId: string) => void;                       // Ungroup ALL members (dissolve the cluster)
  isGroupHidden?: boolean;                                           // This task's group is hidden from Focus
  onUnhideGroup?: (groupId: string) => void;                         // Restore a Focus-hidden group
  /** Folder collapse (main list): true = this row is inside a folded folder (its
   *  own, or an ANCESTOR task's), so hide it. The header row above the lead stays
   *  visible and carries the chevron. */
  folderCollapsed?: boolean;
  /** Stable toggle (takes the group id): its presence renders the chevron. */
  onToggleFolder?: (groupId: string) => void;
  /** The folder's owning project ('' = Inbox), resolved by the ONE precedence rule
   *  (folderOwnerProject) at the call site. Only read for a lead row's header. */
  folderProject?: string;
  /** Folder right-click "Move to project…" moves the whole folder, not this task. */
  onMoveFolderToProject?: (groupId: string, project: string) => void;
}

/** Per-task folder render metadata (computed in TodoPanel, consumed by SortableTaskItem). */
interface GroupRenderInfo {
  groupId: string;
  label: string;
  isLead: boolean;   // first member in sorted order — the folder header row goes here
  isLast: boolean;   // last member — the rail stops here
  count: number;     // displayed member count (shown on the header row)
  /** Folder depth (folder-tree.ts): 0 at the top of its project, 1 for a subfolder. */
  depth?: number;
  /** On the lead: ancestor folders with no row of their own above it, whose
   *  headings it draws first (root first). */
  heads?: FolderHeadInfo[];
  /** Main list only, filled per fold state: an ANCESTOR folder is folded, so this
   *  folder's own heading hides with it. */
  headerHidden?: boolean;
}

/** An ancestor heading a lead row draws above its own folder's. */
interface FolderHeadInfo {
  groupId: string;
  label: string;
  depth: number;
  /** Main list only, filled per fold state. */
  collapsed?: boolean;
  hidden?: boolean;
}

/**
 * The nesting half of a folder's render info: its depth, and on each lead row the
 * ancestor headings it has to draw (folder-tree.ts). Mutates `map` in place; a
 * no-op when no folder nests.
 */
function addFolderNesting(
  map: Map<string, GroupRenderInfo>,
  displayed: Task[],
  labels: Record<string, string> | undefined,
  parentOf: Map<string, string>,
): void {
  if (parentOf.size === 0) return;
  const heads = ancestorHeadings(displayed.map((t) => t.group_id || undefined), parentOf);
  displayed.forEach((t, i) => {
    const info = map.get(t.id);
    if (!info) return;
    info.depth = folderDepth(info.groupId, parentOf);
    const missing = heads.get(i);
    if (info.isLead && missing) {
      info.heads = missing.map((id) => ({ groupId: id, label: labels?.[id] ?? '', depth: folderDepth(id, parentOf) }));
    }
  });
}

// The pinned tiers' order (group + project clustering) lives in
// '@/utils/pinned-tier-order', shared with the phone's Swift twin.

/** Case-insensitive project identity, the registry's rule; '' and 'Inbox' are both the Inbox. */
function sameProjectKey(a: string | undefined, b: string | undefined): boolean {
  return projectIdentity(a) === projectIdentity(b);
}


/**
 * Per-tier virtual-group render metadata: taskId → { groupId, label, isLead, isLast }.
 * Mirrors the main list's groupRenderMap but scoped to a single tier's displayed
 * tasks (already clustered). A group renders its chip/box down to a SINGLE member
 * (a 1-member group is valid — it acts like a tag and stays visible until the user
 * dissolves it). For a lone member isLead and isLast both hold → chip on top +
 * rounded bottom = a complete one-card box. `displayed` must be in clustered order.
 */
function buildTierGroupMeta(displayed: Task[], labels?: Record<string, string>, parentOf?: Map<string, string>): Map<string, GroupRenderInfo> {
  const map = new Map<string, GroupRenderInfo>();
  const counts = new Map<string, number>();
  for (const t of displayed) if (t.group_id) counts.set(t.group_id, (counts.get(t.group_id) ?? 0) + 1);
  const firstSeen = new Set<string>();
  const lastIdxByGroup = new Map<string, number>();
  displayed.forEach((t, i) => { if (t.group_id && (counts.get(t.group_id) ?? 0) >= 1) lastIdxByGroup.set(t.group_id, i); });
  displayed.forEach((t, i) => {
    const gid = t.group_id;
    if (!gid || (counts.get(gid) ?? 0) < 1) return;
    const isLead = !firstSeen.has(gid);
    if (isLead) firstSeen.add(gid);
    map.set(t.id, {
      groupId: gid,
      label: labels?.[gid] ?? '',
      isLead,
      isLast: lastIdxByGroup.get(gid) === i,
      count: counts.get(gid) ?? 0,
    });
  });
  if (parentOf) addFolderNesting(map, displayed, labels, parentOf);
  return map;
}

/**
 * ONE precedence rule for "which project owns this folder", used by every surface
 * that draws a folder row (the pinned tier's chip, the main list's header row).
 *
 * The `folderMeta` record is authoritative, but it arrives on its OWN fetch and
 * can lag, so a MEMBER task's project is the fallback (a folder's members are
 * always in its project). Both normalizations here were bugs before: an Inbox
 * member (`project: ''`) is a KNOWN answer, not a missing one, and `undefined` is
 * reserved for "nothing knows yet" so the menu can say exactly that.
 */
function folderOwnerProject(
  meta: { project: string } | undefined,
  member: Task | undefined,
): string | undefined {
  if (meta) return projectGroupKey(meta.project);
  return member ? projectGroupKey(member.project) : undefined;
}

/**
 * What a tier chip needs to know about a folder, in ONE pass over the pinned map:
 * any member (the project fallback above) and how many PINNED members it has.
 * Two fixes encoded here: the old `[...map.values()].find(...)` copied the whole
 * map per chip, and the count is deliberately tier-local like the lead-member
 * branch's `gi.count`, because `folderMeta.memberCount` counts members this tier
 * cannot see and made the badge JUMP the moment a drag handed the chip over to
 * the sentinel.
 */
function pinnedFolderFacts(gid: string, pinned: Map<string, Task>): { member?: Task; count: number } {
  let member: Task | undefined;
  let count = 0;
  for (const t of pinned.values()) {
    if (t.group_id !== gid) continue;
    if (!member) member = t;
    count++;
  }
  return { member, count };
}

/**
 * Folder header row (main list) — names the whole folder above its lead member.
 * V2 tree look: chevron (collapse) + hollow folder icon + name + count; the
 * member rows indent under a rail. Stays visible when collapsed.
 *
 * Its OWN component rather than inline JSX in SortableTaskItem for one reason:
 * the right-click menu needs hooks, and inlining them would mount four extra
 * hooks on every one of the ~6k task rows instead of only the lead members.
 */
function FolderHeaderRow({ groupId, label, count, project, depth, folderDepth: nestDepth = 0, collapsed, hidden, onToggleCollapse, onRename, onMoveToProject, onDelete }: {
  groupId: string;
  label: string;
  count: number;
  /** Owning project ('' = Inbox) — the current value the picker ticks. */
  project: string;
  /** The lead row's SUBTASK depth (a folder member's subtask indents its header). */
  depth: number;
  /** How deep the FOLDER sits in the folder tree (0 = top of its project). */
  folderDepth?: number;
  collapsed?: boolean;
  /** An ancestor folder is folded: hidden (display:none) with its contents. */
  hidden?: boolean;
  onToggleCollapse?: (groupId: string) => void;
  onRename?: (groupId: string, currentLabel: string) => void;
  onMoveToProject?: (groupId: string, project: string) => void;
  onDelete?: (groupId: string) => void;
}) {
  const folderMenu = useFolderContextMenu({
    onRename,
    onToggleCollapse,
    onMoveToProject,
    onDelete,
  });
  return (
    <>
      <div
        className={`task-group-chip${onToggleCollapse ? ' task-group-chip-clickable' : ''}${hidden ? ' task-folder-collapsed' : ''}`}
        style={{
          ...(nestDepth > 0 ? { '--folder-depth': nestDepth } as CSSProperties : {}),
          ...(depth > 0 ? { marginLeft: `calc(${14 + depth * 22}px + var(--folder-depth, 0) * 16px)` } : {}),
        }}
        data-group-id={groupId}
        data-folder-depth={nestDepth || undefined}
        title={onToggleCollapse
          ? `Folder: click to ${collapsed ? 'expand' : 'collapse'}`
          : 'Folder — independent tasks kept together inside this project'}
        // Click ANYWHERE on the row, the name included, folds/unfolds. Only the
        // chevron and the "···" menu button stopPropagation.
        onClick={() => onToggleCollapse?.(groupId)}
        onContextMenu={(e) => folderMenu.open(e, { groupId, label, project, collapsed })}
      >
        {onToggleCollapse && (
          <DisclosureButton
            className="collapse-chevron"
            expanded={!collapsed}
            onClick={(e) => { e.stopPropagation(); onToggleCollapse(groupId); }}
            title={collapsed ? `Expand ${count} task(s)` : 'Collapse folder'}
            aria-label={collapsed ? 'Expand folder' : 'Collapse folder'}
          />
        )}
        <span className="task-group-chip-icon" aria-hidden="true">
          {ICONS.ICON_FOLDER_OUTLINE}
        </span>
        <span className="task-group-chip-label">{label}</span>
        {/* ONE rule for the badge, shared with the tier chip: draw it only when
            there is something to count (a "0" badge names no members). */}
        {count > 0 && <span className="task-group-chip-count" aria-hidden="true">{count}</span>}
        {(onRename || onDelete || onMoveToProject) && (
          <button
            type="button"
            className="btn btn-icon btn-sm navigation-more task-group-chip-more"
            aria-haspopup="menu"
            aria-expanded={folderMenu.openGroupId !== null}
            aria-label={`${label} folder menu`}
            title="Folder actions"
            onClick={(e) => folderMenu.openFrom(e, { groupId, label, project, collapsed })}
          >
            {ICONS.ICON_MORE}
          </button>
        )}
      </div>
      {/* Sibling, not child — see the note in FolderContextMenu.tsx. */}
      {folderMenu.node}
    </>
  );
}

// memo: with ~6k tasks the mounted-row count is what turns every panel render
// into a main-thread block. All props are stable references (useCallback
// handlers, per-task objects reused by the useTasks identity-preserving merge),
// so shallow compare skips unchanged rows.
// The sortable half of a list row. Every useSortable consumer re-renders whenever the
// drag context changes (a drag starting, the pointer crossing a row), so this wrapper
// stays thin and hands the body only values that change for THIS row. With a thousand
// rows open, re-rendering each body on a project drag froze the drag's first frame.
const SortableTaskItem = memo(function SortableTaskItem(props: SortableTaskItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.task.id,
    data: { type: 'task' },
    animateLayoutChanges: noAnimateAfterDrag,
    // Drop off while the row is hidden by a collapsed folder. dnd-kit measures every
    // ENABLED droppable, and a display:none node's getBoundingClientRect is all zeros,
    // so a hidden row would stay in the collision candidates with its centre at the
    // viewport origin: dragging toward the top-left corner would file the task into the
    // collapsed folder. The id still stays in the SortableContext, which is what keeps
    // dnd-kit's indices from shifting. (A row hidden by a folded PROJECT is unmounted
    // here, so it never registers at all.)
    disabled: { draggable: false, droppable: !!props.folderCollapsed },
  });
  return (
    <TaskRowBody
      {...props}
      sortableRef={setNodeRef}
      sortableTransform={CSS.Transform.toString(transform)}
      sortableTransition={transition}
      isDragging={isDragging}
      dragAttributes={attributes}
      dragListeners={listeners}
    />
  );
});

interface TaskRowBodyProps extends SortableTaskItemProps {
  sortableRef: (node: HTMLElement | null) => void;
  sortableTransform: string | undefined;
  sortableTransition: string | undefined;
  isDragging: boolean;
  dragAttributes: DraggableAttributes;
  dragListeners: DraggableSyntheticListeners;
}

const TaskRowBody = memo(function TaskRowBody({ task, isFocused, isDetailOpen, isRecentlyDone, isVanishing, isNestTarget, isGroupTarget, depth = 0, childCount, isExpanded, onToggleExpand, onClick, isSelected, selectMode, onSelectToggle, onStartSelect, onSetPhase, onDelete, onSetPriority, onUpdateTitle, onOpenSession, onStartSession, onExpandDetail, onClearFocus, onPinTask, onUnpinTask, onSetTier, onSetDate, onSetStartDate, onUnparent, onMoveUp, onMoveToProject, isPinned, pinnedTier, searchContext, searchTierLabel, foldAsks, filterOverrideReason, isFadingOverride, groupInfo, onRenameGroup, onUngroupTask, onDissolveGroup, isGroupHidden, onUnhideGroup, folderCollapsed, onToggleFolder, folderProject, onMoveFolderToProject, sortableRef, sortableTransform, sortableTransition, isDragging, dragAttributes: attributes, dragListeners: listeners }: TaskRowBodyProps) {
  countRender('TaskRowBody');
  // Live circle: error red / waiting red-pulse / running green-pulse.
  const circleClass = useTaskCircle(task);
  const setNodeRef = sortableRef;

  const style: CSSProperties = {
    transform: sortableTransform,
    transition: sortableTransition,
    opacity: isDragging ? 0 : undefined,
    // Subtasks indent: 22px = phase-icon(18px) + gap(4px), aligns with parent's first letter
    ...(depth > 0 ? { marginLeft: `${depth * 22}px` } : {}),
    // A subfolder's members step in under its heading (CSS reads --folder-depth).
    ...(groupInfo?.depth ? { '--folder-depth': groupInfo.depth } as CSSProperties : {}),
  };

  const isDone = task.status === 'done' || task.phase === 'COMPLETE';
  // Its asks under it, unless the lists show rows only (Display: Show thread cards).
  const rowAsks = useRowHasAsks(task, isDone);
  // Red row tint = "needs human action" (phase-driven, survives opening the
  // task). The unread DOT below is the open-to-clear marker. Same split as the
  // pinned/focus cards — the list rows must flag handed-back work too.
  const needsAction = taskNeedsAction(task);

  const className = [
    'todo-panel-item',
    needsAction ? 'todo-panel-item-needs-action' : '',
    isDone ? 'todo-panel-item-done' : '',
    isRecentlyDone ? 'todo-panel-item-recently-done' : '',
    isVanishing ? 'todo-panel-item-vanishing' : '',
    isFocused ? 'task-focused' : '',
    filterOverrideReason ? 'task-filter-override' : '',
    isFadingOverride ? 'task-filter-override-fading' : '',
    isNestTarget ? 'todo-panel-item-nest-target' : '',
    isGroupTarget ? 'todo-panel-item-group-target' : '',
    groupInfo ? 'task-grouped' : '',
    groupInfo?.isLead ? 'task-group-lead' : '',
    groupInfo?.isLast ? 'task-group-last' : '',
    // NOT gated on groupInfo: a member's SUBTASK has no group_id of its own, and
    // it must hide with the folder that holds its parent (see isRowFolderCollapsed).
    folderCollapsed ? 'task-folder-collapsed' : '',
    isSelected ? 'task-multi-selected' : '',
  ].filter(Boolean).join(' ');

  // Inline title editing: the one rename every task row shares (useInlineTitleEdit); here a
  // click on the title of the focused row starts it too.
  const { isEditing, titleProps, startEdit } = useInlineTitleEdit(task, onUpdateTitle, { doubleClick: !selectMode && !isPhoneLayout() });

  // Deps hold `task` itself, not `task.id`: the click hands the task on, and a
  // copy from before its session started opens nothing
  // (tests/web/stale-object-closure-ratchet.test.ts).
  const handleTitleClick = useLeanCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    // Select mode: a click on the title toggles selection (never edits/navigates).
    if (selectMode) { onSelectToggle?.(task.id); return; }
    // Modifier-click on the title must still toggle multi-selection (the title is
    // the natural click target) — forward the event so the row handler sees the
    // metaKey/ctrlKey/shiftKey instead of treating it as a plain focus click.
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      onClick(task, e);
      return;
    }
    // First click on an unfocused task → focus it (open detail panel).
    // Only enter editing mode when task is already focused.
    if (phoneTitleTapOpens(isFocused)) {
      onClick(task);
      return;
    }
    startEdit(e);
  }, [isFocused, onClick, startEdit, selectMode, onSelectToggle, task]);


  // Disable DnD listeners & sortable attributes while editing to prevent
  // drag from hijacking text selection and focus inside the contentEditable
  const activeAttributes = isEditing ? {} : attributes;
  const activeListeners = isEditing ? {} : listeners;
  // Where a search / flat-list hit lives (the row's second line, row-pills.css).
  const hasSearchMeta = !!(searchContext || (searchTierLabel && pinnedTier));

  return (
    <>
    {/* Ancestor folders with no row of their own above this one: their headings
        first, so a subfolder never sits indented under a name that is not there. */}
    {groupInfo?.isLead && groupInfo.heads?.map((head) => (
      <FolderHeaderRow
        key={head.groupId}
        groupId={head.groupId}
        label={head.label}
        count={0}
        project={folderProject ?? projectGroupKey(task.project)}
        depth={depth}
        folderDepth={head.depth}
        collapsed={head.collapsed}
        hidden={head.hidden}
        onToggleCollapse={onToggleFolder}
        onRename={onRenameGroup}
        onMoveToProject={onMoveFolderToProject}
        onDelete={onDissolveGroup}
      />
    ))}
    {/* Folder header row — only above the lead member; names the whole folder. */}
    {groupInfo?.isLead && (
      <FolderHeaderRow
        groupId={groupInfo.groupId}
        label={groupInfo.label}
        count={groupInfo.count}
        // folderProject is the resolved owner (folderMeta first); the lead task's
        // own project is the fallback for surfaces that don't pass it.
        project={folderProject ?? projectGroupKey(task.project)}
        depth={depth}
        folderDepth={groupInfo.depth}
        hidden={groupInfo.headerHidden}
        collapsed={folderCollapsed}
        onToggleCollapse={onToggleFolder}
        onRename={onRenameGroup}
        onMoveToProject={onMoveFolderToProject}
        onDelete={onDissolveGroup}
      />
    )}
    <div
      ref={setNodeRef}
      style={style}
      className={className}
      data-peek-row="" data-task-id={task.id}
      data-group-id={groupInfo?.groupId}
      onClick={(e) => {
        if (isEditing) return;
        // Select mode: a plain click anywhere toggles selection (no navigation/edit).
        if (selectMode) { onSelectToggle?.(task.id); return; }
        // Title has its own click handler (focus first, edit on second click)
        if ((e.target as HTMLElement).closest('.todo-item-title')) return;
        onClick(task, e);
      }}
      onKeyDown={(e) => { if (e.key === 'Enter' && !isEditing) onClick(task); }}
      {...activeAttributes}
      {...activeListeners}
    >
      {/* Highlight layer (A1 gutter): state backgrounds paint on this inset pill
          (starts 14px in), NOT on the row itself — content-visibility's paint
          containment clips anything outside the row's padding box, so the unread
          dot must stay INSIDE the row while the highlight starts after it. */}
      <span className="todo-row-pill" aria-hidden="true" />
      {/* Select-mode checkbox — explicit multi-select affordance (leading the row). */}
      {selectMode && (
        <button
          className={`todo-item-select-checkbox${isSelected ? ' checked' : ''}`}
          onClick={(e) => { e.stopPropagation(); onSelectToggle?.(task.id); }}
          role="checkbox"
          aria-checked={!!isSelected}
          aria-label={isSelected ? 'Deselect task' : 'Select task'}
          title={isSelected ? 'Deselect' : 'Select'}
        >
          {isSelected ? ICONS.ICON_CHECK : null}
        </button>
      )}

      {/* Chevron — absolutely positioned in left padding area (only for parent tasks) */}
      {(childCount ?? 0) > 0 && (
        <DisclosureButton
          className="collapse-chevron"
          expanded={!!isExpanded}
          title={isExpanded ? 'Collapse child tasks' : `Expand ${childCount} child task(s)`}
          onClick={(e) => { e.stopPropagation(); onToggleExpand?.(task.id); }}
        />
      )}

      {/* — content area: single-line [attention] [phase] [title] [badges] [⋮] — */}
      <div className="todo-item-content" data-search-meta={hasSearchMeta || undefined}>
        <div className="todo-item-title-row">
          {/* Unread dot — leftmost, keeps everything on one line. Clears when the
              user opens the task (MainPage.handleFocusTask marks it read). */}
          {!isDone && (task.unread ? (
            <span className="task-unread-dot" role="img" aria-label="Unread: agent output you haven't seen" title="Unread: click to open and mark read" />
          ) : needsAction && (
            <span className="task-unread-dot task-attention-dot" role="img" aria-label="Needs your action" title="Needs your action" />
          ))}
          <PhoneRowExtras task={task} needsAction={needsAction} childCount={childCount} isExpanded={isExpanded} onToggleExpand={onToggleExpand} />
          {/* Phase icon — one click toggles open ↔ Completed (an hourglass while Waiting) */}
          <button
            className={`task-phase-icon-btn ${circleClass}`}
            {...phonePhaseAttrs()}
            onClick={(e) => {
              e.stopPropagation();
              onSetPhase(task.id, isDone ? 'TODO' : 'COMPLETE');
            }}
            aria-label={isDone ? 'Reopen' : 'Mark complete'}
            title={completeToggleTitle(task, isDone)}
          >
            {ICONS.binaryPhaseIcon(isDone, task.phase, taskUserState(task))}
          </button>
          <span
            {...titleProps}
            className={`todo-item-title wn-title${isEditing ? ' editing' : ''}${task.walnut_agent ? ' walnut-task-title' : ''}${watchablePrUrls(task.tags).length ? ' todo-item-title-own-line' : ''}`}
            onClick={isEditing ? (e) => e.stopPropagation() : handleTitleClick}
          >
            {orgDisplayTitle(task)}
          </span>
          <CronPill sessionId={resolveTaskSessionId(task)} />
          <TriggerPill taskId={task.id} />
          <ImportedPill task={task} />
          <WorkspacePill task={task} />
          <PrPill task={task} />
          <TaskTagPills task={task} />
          <SubtaskPill task={task} />
          <LeaderPill task={task} />
          <AwaySyncMark item={task} />
          {/* Info pills + kebab — same line as title, no second row */}
          {/* Start and due pills read the minute clock themselves (TaskDatePills). */}
          <TaskDatePills startDate={task.start_date} dueDate={task.due_date} />
          {/* A usage limit holds it: the Flat view's Limited words, and its reset is the row's time. */}
          <TaskLimitPill task={task} />
          {/* It started on the fallback engine: the Flat view's Fallback tag (fallback-row.tsx). */}
          <TaskFallbackTag task={task} />
          {task.phase === 'WAITING' && task.wait_until && !task.user_status?.limit && (
            <span
              className="badge badge-long todo-item-due-pill todo-item-wait-pill"
              data-testid="task-row-wait-until"
              title={taskUserState(task) === 'working'
                ? `Working; it ${checksBackWords(formatWaitUntil(task.wait_until))}, or sooner when something happens`
                : `Waiting ${untilWords(formatWaitUntil(task.wait_until))}, or until something happens first`}
            >
              <span>{parkClockWords(taskUserState(task) === 'working', formatWaitUntil(task.wait_until))}</span>
            </span>
          )}
          {!!task.is_blocked && !isDone && (
            <span className="badge badge-warning task-blocked-badge" title="Blocked by dependencies">
              blocked
            </span>
          )}
          {isDone && task.completed_at && (
            <span className="task-completed-time">{timeAgo(task.completed_at)}</span>
          )}
          {/* One-click ▶ Start — hover-revealed, before the kebab */}
          <TaskStartButton task={task} isDone={isDone} onStartSession={onStartSession} />
          {/* Kebab menu — all actions consolidated */}
          <TaskKebabMenu
            task={task}
            isFocused={isFocused}
            isDetailOpen={isDetailOpen}
            isPinned={!!isPinned}
            pinnedTier={pinnedTier}
            isDone={isDone}
            onExpandDetail={onExpandDetail}
            onClearFocus={onClearFocus}
            onSetPriority={onSetPriority}
            onPinTask={onPinTask}
            onUnpinTask={onUnpinTask}
            onSetTier={onSetTier}
            onOpenSession={onOpenSession}
            onStartSession={onStartSession}
            onSetDate={onSetDate}
            onSetStartDate={onSetStartDate}
            onUnparent={onUnparent}
            onMoveUp={onMoveUp}
            onMoveToProject={onMoveToProject}
            onUngroup={onUngroupTask}
            isGroupHidden={isGroupHidden}
            onUnhideGroup={onUnhideGroup}
            onStartSelect={onStartSelect}
            onDelete={onDelete}
            onSetPhase={onSetPhase}
          />
        </div>
        {/* Where a search / flat-list hit lives, on its own line so the title keeps the row */}
        {hasSearchMeta && (
          <div className="todo-search-meta-row">
            {searchTierLabel && pinnedTier && (
              <span className={`${badge(pinnedTier === 'focus' ? 'accent' : 'neutral')} todo-search-tier-pill todo-search-tier-${isBuiltinTier(pinnedTier) ? pinnedTier : 'custom'}`} title={`Pinned in ${searchTierLabel}`}>
                <span>{searchTierLabel}</span>
              </span>
            )}
            {searchContext && (
              <span className="todo-search-context-pill">
                {searchContext}
              </span>
            )}
          </div>
        )}
        {/* Why the task is outside the current filters (focus override, spec 5.12). */}
        {filterOverrideReason}
      </div>
    </div>
    {/* What it asks of the user, its own thread's card and each item with its answer and its own
        Snooze (RowAsks): under the row, never inside it, as the row is a button and a box to type in
        cannot live in one. A search list folds the items to one line (SearchAskLine), so the
        results still scan; there a thread's ask is the row's own line. */}
    {foldAsks
      ? (!isDone && task.user_status?.actions?.length ? <div className="todo-row-actions-below" data-asks-for={task.id}><SearchAskLine task={task} /></div> : null)
      : (rowAsks ? <div className="todo-row-actions-below" data-asks-for={task.id}><RowAsks task={task} /></div> : null)}
    </>
  );
});

// ── Static task item for DragOverlay ──

function TaskItemOverlay({ task }: { task: Task }) {
  const showPriority = useShowPriority();
  return (
    <div className="todo-panel-item drag-overlay-item">
      <div className="todo-item-content">
        <span className={`todo-item-title wn-title${task.walnut_agent ? ' walnut-task-title' : ''}`}>{orgDisplayTitle(task)}</span>
      </div>
      {showPriority && (
        <span className={badge(priorityTone(task.priority))}><span>{task.priority === 'immediate' ? '!!' : task.priority === 'important' ? '!' : task.priority === 'backlog' ? '~' : '--'}</span></span>
      )}
    </div>
  );
}

// ── SortableGroupItem (for project group drag) ──
// Dragged item: collapsed (height 0). Other items: shift via transform to show a gap.

interface SortableGroupItemProps {
  id: string;
  children: (props: { dragHandleProps: Record<string, unknown> }) => React.ReactNode;
}

function SortableGroupItem({ id, children }: SortableGroupItemProps) {
  countRender('SortableGroupItem');
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, data: { type: 'project-group' } });

  const style: CSSProperties = isDragging
    ? { opacity: 0, pointerEvents: 'none' }
    : { transform: CSS.Transform.toString(transform), transition };
  // The same object while dnd-kit keeps both (each is its memo): the project header is a memo.
  const dragHandleProps = useMemo(() => ({ ...attributes, ...listeners }), [attributes, listeners]);

  return (
    <div ref={setNodeRef} style={style}>
      {children({ dragHandleProps })}
    </div>
  );
}

// ── DroppableHeader (drop zone for cross-group task moves) ──

interface DroppableHeaderProps {
  id: string;
  /** '' = Inbox. */
  project: string;
  disabled: boolean;
  children: (props: { isOver: boolean; setNodeRef: (node: HTMLElement | null) => void }) => React.ReactNode;
}

function DroppableHeader({ id, project, disabled, children }: DroppableHeaderProps) {
  const { isOver, setNodeRef } = useDroppable({
    id,
    data: { type: 'header-drop', project },
    disabled,
  });
  return <>{children({ isOver, setNodeRef })}</>;
}

// ── ProjectGroup (one project of the grouped list) ──
// Its drag group, its header, and its rows when it is unfolded, as a memo: a draw of the task
// panel that left the project as it was draws none of it. A folded project's `rows` is null, so
// only what its header shows draws it again; an unfolded one's rows come with each draw of the
// panel (every row a memo of its own, SortableTaskItem). Before, every draw of the panel drew
// every project's group and header: 72 of each on the user's page weight for a server frame about
// one task of a folded project (2026-12-20, tests/e2e/browser/todo-panel-draws.spec.ts).
// Its handlers are useLeanCallback with no deps: every identity runs the latest committed
// render's function, so a handler whose deps changed (the Home filters on a task write, the folds
// on a task link) would hand all 72 a new prop and draw them for nothing. The header is a memo of
// its own too, with the drag handle's props kept while dnd-kit keeps them (SortableGroupItem): an
// unfolded project's rows come anew with each draw, and its header need not draw with them.
type ProjectGroupProps = Omit<ComponentProps<typeof ProjectHeaderRow>, 'dragHandleProps'> & { rows: ReactNode };
const ProjectGroup = memo(function ProjectGroup({ rows, ...header }: ProjectGroupProps) {
  return (
    <SortableGroupItem id={`proj:${header.project}`}>
      {({ dragHandleProps }: { dragHandleProps: Record<string, unknown> }) => (
        <div className="todo-group-project">
          <ProjectHeaderRow {...header} dragHandleProps={dragHandleProps} />
          {rows}
        </div>
      )}
    </SortableGroupItem>
  );
});

// ── Project header row (main list) — names one project group, folds it, and
// carries the project actions ──
//
// Its OWN component rather than inline JSX in the grouped list for the reason
// FolderHeaderRow is: the right-click menu needs hooks, and the menu node has to
// be a SIBLING of the row (see ProjectContextMenu.tsx) — one hook instance per
// rendered header is the only shape that gives both without duplicating the node.
//
// The row body folds the project, exactly like a folder row. Everything else on
// the row stops its own click, and that IS the mechanism (no target sniffing):
// the NAME opens the detail pane, the chevron folds, the star favorites, and the
// "+"/kebab open their menus.
const ProjectHeaderRow = memo(function ProjectHeaderRow({
  project, taskCount, collapsed, source, droppableDisabled, dragHandleProps,
  isFavorite, onToggleFavorite, onToggleCollapse, onViewDetails, onAddTask, onAddFolder, onAddSession,
  onMoveUp, onMoveDown, sort, onSetSort, onFilterToProject,
}: {
  /** '' = Inbox. */
  project: string;
  taskCount: number;
  /** "Filter to this project" (spec 6.8). */
  onFilterToProject?: (project: string) => void;
  /** How this project's tasks are ordered, and the menu rows that change it. */
  sort?: SortBy;
  onSetSort?: (project: string, sort: SortBy) => void;
  collapsed: boolean;
  /** Provider that claims this project ('ms-todo', …), for the badge. */
  source?: string;
  /** No task drag in flight — the header is only a drop target during one. */
  droppableDisabled: boolean;
  /** dnd-kit activator for PROJECT reordering (SortableGroupItem). */
  dragHandleProps: Record<string, unknown>;
  isFavorite?: boolean;
  onToggleFavorite?: (project: string) => void;
  onToggleCollapse: (project: string) => void;
  onViewDetails: (project: string) => void;
  onAddTask: (project: string) => void;
  onAddFolder?: (project: string) => void;
  onAddSession?: (project: string) => void;
  /** Trade slots with the neighbouring project in the shared project order. */
  onMoveUp?: (project: string) => void;
  onMoveDown?: (project: string) => void;
}) {
  countRender('ProjectHeaderRow');
  const projectMenu = useProjectContextMenu({
    onToggleCollapse,
    onNewTask: onAddTask,
    onNewFolder: onAddFolder,
    onNewSession: onAddSession,
    onToggleFavorite,
    onViewDetails,
    onMoveUp,
    onMoveDown,
    onSetSort,
    onFilterToProject,
  });
  return (
    <>
      <DroppableHeader id={`hdr-proj:${project}`} project={project} disabled={droppableDisabled}>
        {({ isOver: isHeaderOver, setNodeRef: setHeaderRef }) => (
          <div
            ref={setHeaderRef}
            className={`todo-group-project-header${isHeaderOver ? ' header-drop-active' : ''}`}
            data-fit-header=""
            {...dragHandleProps}
            title={`Project: click to ${collapsed ? 'expand' : 'collapse'}`}
            // dnd-kit swallows the click once its 5px activation fired, so a real
            // project drag can never also fold the group.
            onClick={() => onToggleCollapse(project)}
            onContextMenu={(e) => projectMenu.open(e, { project, collapsed, favorite: isFavorite, sort })}
          >
            <div className="todo-group-header-controls">
              {/* pointerdown too, not just click: the row carries dragHandleProps and
                  the mouse sensor arms at 5px, so a slip on this 13px glyph starts a
                  project reorder and dnd-kit then swallows the click: the user asked
                  to fold and got a reorder instead. The ··· below guards the same way. */}
              <DisclosureButton className="collapse-chevron" expanded={!collapsed} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onToggleCollapse(project); }} title="Collapse/Expand" />
              {/* The name FOLDS the project, like every other pixel of this row —
                  one row, one meaning. Details moved to the ··· / right-click menu:
                  a name that navigated away was the surprise, since the row around
                  it folded and nothing said which half did what.
                  stopPropagation anyway: the row's own onClick would toggle a second
                  time on the same click and cancel this one out. */}
              <button
                className="todo-group-name-btn"
                onClick={(e) => { e.stopPropagation(); onToggleCollapse(project); }}
                title={`${projectDisplayName(project)}: click to ${collapsed ? 'expand' : 'collapse'}`}
              >
                {/* SOLID icon + kind-tag = project (folders inside use the hollow icon + indent). */}
                <span className="todo-group-project-icon">{ICONS.ICON_FOLDER_SOLID}</span>
                <span className="todo-group-project-name wn-title" data-fit-title="">{projectDisplayName(project)}</span>
              </button>
              {/* Tag / badge / count sit on the ROW, not inside the name button, and
                  that placement is the feature: the button is the "open the project
                  pane" target and must stay exactly as wide as the name, while these
                  three (plus the slack after them) are the strip you click to FOLD.
                  Capping the button's width instead was tried first and ellipsised
                  names that fit ("Backend" → "Back…"). PLACEMENT matches the tier's
                  project label (the same three are plain row spans there); the
                  SPACING deliberately does not, this row's 2px gap is tighter than
                  the tier's 5px because the gap also spaces the chevron and name. */}
              <span className="badge project-kind-tag">project</span>
              <ProjectSourceBadge source={source} />
              <span className="todo-group-count text-xs text-muted">{taskCount}</span>
            </div>
            {onToggleFavorite && project && (
              <button
                className="todo-group-fav-btn wn-text-icon"
                // See the chevron above: a 5px slip on the star would arm the row's
                // drag and the click that was meant to favorite gets eaten.
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => { e.stopPropagation(); onToggleFavorite(project); }}
                title={isFavorite ? 'Unfavorite project' : 'Favorite project'}
              >
                {isFavorite ? ICONS.ICON_STAR_FILLED : ICONS.ICON_STAR_EMPTY}
              </button>
            )}
            {/* ONE control, not a "+" and a "⋮": both drew from the same verb list,
                so two glyphs on a dense row only asked the user to guess which half
                held the item they wanted. Same menu a right-click opens.
                The popup portals to <body>, but React events still bubble through the
                component TREE, so a click on the menu's own chrome (the 4px list
                padding, the 8px divider band) would land on the row's fold —
                stopPropagation here, where the menu is a child. The tier's project
                label guards the same way. */}
            <span className="todo-group-header-actions" data-fit-actions="" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="btn btn-icon btn-sm navigation-more"
                aria-label={`${projectDisplayName(project)} menu`}
                aria-haspopup="menu"
                aria-expanded={projectMenu.isOpen}
                // See the chevron above: the row is a dnd-kit activator, so a 5px
                // slip on this glyph would arm a project reorder and eat the click.
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => projectMenu.open(e, { project, collapsed, favorite: isFavorite, sort })}
              >
                {ICONS.ICON_MORE}
              </button>
            </span>
          </div>
        )}
      </DroppableHeader>
      {/* Sibling, not child — see the note in ProjectContextMenu.tsx. */}
      {projectMenu.node}
    </>
  );
});

/** Draws the next batch of a long list (list-batch.ts). */
function ShowMoreRow({ batchKey, hidden, onShowMore }: {
  batchKey: string;
  hidden: number;
  onShowMore: (key: string) => void;
}) {
  return (
    <ListMoreRow
      className="todo-list-show-more"
      title={`${hidden} more ${hidden === 1 ? 'task' : 'tasks'}`}
      onClick={() => onShowMore(batchKey)}
    >
      Show more
    </ListMoreRow>
  );
}

// ── Empty folder row — a created-but-unfilled folder inside a project bucket ──
// Renders where the folder's members will live and is a drop target: dragging a
// same-project task onto it files the task (the folder's first member). Its "···"
// menu matches the member-backed chip so the affordances stay uniform.
export const EMPTY_FOLDER_DROP_PREFIX = 'folder-empty:';

function EmptyFolderRow({ groupId, label, project, onRename, onDelete, onMoveToProject }: {
  groupId: string;
  label: string;
  project: string;
  onRename?: (groupId: string, currentLabel: string) => void;
  onDelete?: (groupId: string) => void;
  onMoveToProject?: (groupId: string, project: string) => void;
}) {
  const { isOver, setNodeRef } = useDroppable({
    id: `${EMPTY_FOLDER_DROP_PREFIX}${groupId}`,
    data: { type: 'empty-folder', groupId, project },
  });
  // No Collapse/Expand row here: an empty folder has nothing to fold away.
  const folderMenu = useFolderContextMenu({ onRename, onMoveToProject, onDelete });
  return (
    <>
    <div
      ref={setNodeRef}
      className={`task-group-chip task-group-chip-empty${isOver ? ' task-group-chip-drop' : ''}`}
      data-group-id={groupId}
      title="Empty folder: drag a task here to file it"
      onContextMenu={(e) => folderMenu.open(e, { groupId, label, project })}
    >
      <span className="task-group-chip-icon" aria-hidden="true">
        {ICONS.ICON_FOLDER_OUTLINE}
      </span>
      <span className="task-group-chip-label">{label}</span>
      <span className="task-group-chip-empty-hint" aria-hidden="true">empty: drag a task here</span>
      {(onRename || onDelete || onMoveToProject) && (
        <button
          type="button"
          className="btn btn-icon btn-sm navigation-more task-group-chip-more"
          aria-haspopup="menu"
          aria-expanded={folderMenu.openGroupId !== null}
          aria-label={`${label} folder menu`}
          title="Folder actions"
          onClick={(e) => folderMenu.openFrom(e, { groupId, label, project })}
        >
          {ICONS.ICON_MORE}
        </button>
      )}
    </div>
    {/* Sibling, not child — see the note in FolderContextMenu.tsx. */}
    {folderMenu.node}
    </>
  );
}

// ── Order-aware sort comparator ──

function orderedSort(items: string[], orderList: string[]): string[] {
  const indexMap = new Map(orderList.map((name, i) => [name, i]));
  return [...items].sort((a, b) => {
    const ai = indexMap.get(a);
    const bi = indexMap.get(b);
    if (ai !== undefined && bi !== undefined) return ai - bi;
    if (ai !== undefined) return -1;
    if (bi !== undefined) return 1;
    return a.localeCompare(b);
  });
}

// ── Sort comparators ──

// SortBy and GroupBy types imported from ViewDropdown

function readSortBy(): SortBy {
  try {
    const v = localStorage.getItem(LS_SORT_KEY);
    if (isSortBy(v)) return v;
  } catch { /* ignore */ }
  // Newest activity first unless the user picked another sort, so live work stays on top.
  return 'updated';
}

function persistSortBy(v: SortBy) {
  try { localStorage.setItem(LS_SORT_KEY, v); } catch { /* ignore */ }
}

function isSortBy(v: unknown): v is SortBy {
  return v === 'manual' || v === 'priority' || v === 'date' || v === 'updated';
}

function readProjectSorts(): Record<string, SortBy> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(LS_PROJECT_SORT_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => isSortBy(v))) as Record<string, SortBy>;
  } catch { return {}; }
}

function persistProjectSorts(v: Record<string, SortBy>) {
  try { localStorage.setItem(LS_PROJECT_SORT_KEY, JSON.stringify(v)); } catch { /* ignore */ }
}

function readGroupBy(): GroupBy {
  try {
    const v = localStorage.getItem(LS_GROUP_KEY);
    // Legacy stored 'category' maps onto the surviving project grouping.
    if (v === 'category' || v === 'project') return 'project';
    if (v === 'none') return v;
  } catch { /* ignore */ }
  return 'project';
}

function persistGroupBy(v: GroupBy) {
  try { localStorage.setItem(LS_GROUP_KEY, v); } catch { /* ignore */ }
}

/** The order each non-Manual sort draws a list in: the Projects list and the tiers alike. */
const TASK_COMPARATORS: Record<Exclude<SortBy, 'manual'>, (a: Task, b: Task) => number> = {
  priority: comparePriority, date: compareDate, updated: compareUpdated,
};

/** Sort tasks by priority (Immediate → Important → Backlog → None), then by created_at descending within same priority */
function comparePriority(a: Task, b: Task): number {
  // Walnut's one native order (task-query's priorityRank); unknown values share none's place.
  const none = priorityRank('none');
  const pa = Math.min(priorityRank(a.priority), none);
  const pb = Math.min(priorityRank(b.priority), none);
  if (pa !== pb) return pa - pb;
  // Same priority: newest first
  return compareDate(a, b);
}

/** Each task object's parsed times. A sort compares every task about log2(n) times, and
 *  each comparison parsed both dates again, on every task update; a task object is replaced
 *  on change and never edited, so its times are read once. */
const taskTimes = new WeakMap<Task, { created: number; updated: number }>();
function timesOf(t: Task): { created: number; updated: number } {
  let v = taskTimes.get(t);
  if (!v) {
    v = { created: t.created_at ? new Date(t.created_at).getTime() : 0, updated: t.updated_at ? new Date(t.updated_at).getTime() : 0 };
    taskTimes.set(t, v);
  }
  return v;
}

/** Sort tasks by created_at descending (newest first) */
function compareDate(a: Task, b: Task): number {
  return timesOf(b).created - timesOf(a).created; // newest first
}

/** Sort tasks by updated_at descending (most recently modified first) */
function compareUpdated(a: Task, b: Task): number {
  return timesOf(b).updated - timesOf(a).updated; // most recently updated first
}

// ── Type-aware collision detection ──
// Only considers droppable items of the same type as the active drag item.
// This prevents project-group drags from colliding with task cards.

const typeAwareCollision: CollisionDetection = (args) => {
  const activeType = (args.active.data?.current as { type?: string })?.type ?? 'task';

  const filtered = args.droppableContainers.filter((container) => {
    const cType = (container.data?.current as { type?: string })?.type ?? 'task';

    // Tasks can collide with all tasks (cross-group), header drop zones, and
    // empty-folder rows (dropping files the task as the folder's first member).
    if (activeType === 'task') {
      return cType === 'task' || cType === 'header-drop' || cType === 'empty-folder';
    }

    // Project group drags: same-type only. Project groups are GLOBALLY sortable
    // now (flat ordering) — there is no parent-scope constraint left.
    return cType === activeType;
  });

  if (filtered.length === 0) return [];
  // A project header can be stuck to the top of the list, and dnd-kit moves the boxes it took
  // at the drag's start with the scroll, so a stuck header's box drifts down over the rows it
  // covers. Like the tier headings (pinnedCollision), a header takes a drop only where it is
  // now, under the pointer.
  const point = args.pointerCoordinates;
  if (activeType === 'task' && point) {
    const isHeader = (container: (typeof filtered)[number]) => (container.data?.current as { type?: string })?.type === 'header-drop';
    for (const container of filtered) {
      if (!isHeader(container)) continue;
      const rect = container.node.current?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0 && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom) {
        return [{ id: container.id, data: { droppableContainer: container, value: 0 } }];
      }
    }
    const rows = filtered.filter(container => !isHeader(container));
    return rows.length ? closestCenter({ ...args, droppableContainers: rows }) : [];
  }
  return closestCenter({ ...args, droppableContainers: filtered });
};

// ── Modifier: snap overlay to cursor for group drags ──
// The drag handle is small but the sortable element is the full-width header,
// so the default overlay position can be far from the cursor. This modifier
// adjusts the overlay so its top-left is near the initial click point.

const snapToCursor: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  if (!activatorEvent || !draggingNodeRect) return transform;
  const event = activatorEvent as PointerEvent;
  if (!event.clientX) return transform;
  const offsetX = event.clientX - draggingNodeRect.left - 16;
  const offsetY = event.clientY - draggingNodeRect.top - 12;
  return { ...transform, x: transform.x + offsetX, y: transform.y + offsetY };
};

// ── Modifier: the pinned tiers' ghost rides BESIDE the pointer, not under it ──
// A full-width card ghost under the pointer hides the very row the drop goes to,
// and the folder chip's "into" highlight is the whole point of aiming at it. The
// compact ghost (.todo-pinned-card-dragging) sits just right of and below the
// pointer, so the row under the pointer stays readable. Overlay-only: the
// collision rect still follows the dragged node.
const ghostBesideCursor: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  if (!activatorEvent || !draggingNodeRect) return transform;
  const event = activatorEvent as PointerEvent;
  if (typeof event.clientX !== 'number') return transform;
  const offsetX = event.clientX - draggingNodeRect.left + 14;
  const offsetY = event.clientY - draggingNodeRect.top + 10;
  return { ...transform, x: transform.x + offsetX, y: transform.y + offsetY };
};

// ── Live pointer tracker for drop-intent detection ──────────────────────────
// dnd-kit's DragOverEvent does NOT carry the live cursor position (only the
// activatorEvent at drag START). To decide whether a drop on a task card means
// "join its group" (left side) vs "become its subtask" (right indent zone) vs
// "reorder" (gap), we need where the pointer is RIGHT NOW. A single passive
// window pointermove listener (installed on drag start, removed on end) keeps the
// latest coords in a module ref the drag handlers read. Module-level (not React
// state) so it never triggers a re-render — the React #185 loop guard the DnD
// code is littered with depends on dragOver NOT churning state.
/** Height of the unpin strip that overlays the bottom of the pinned area during a
 *  card drag. Deep enough to be an easy target, shallow enough that the tier rows
 *  it covers are still readable while aiming. */
const UNPIN_ZONE_H = 46;

const livePointer = { x: 0, y: 0 };
function trackPointer(e: PointerEvent) { livePointer.x = e.clientX; livePointer.y = e.clientY; }

// left 2/3 of a card = group zone, right 1/3 = subtask (indent) zone.
export const GROUP_ZONE_RATIO = 2 / 3;

/**
 * Pure threshold: given the cursor's horizontal fraction within a card (0 = left
 * edge, 1 = right edge), return the drop intent. `frac >= GROUP_ZONE_RATIO` (right
 * indent zone) → 'subtask', else → 'group'. Out-of-range/NaN falls back to 'group'
 * (the safe default — grouping is non-destructive and works in every surface).
 * Exported for unit testing the zone boundary.
 */
export function classifyDropFraction(frac: number): 'group' | 'subtask' {
  if (!Number.isFinite(frac)) return 'group';
  return frac >= GROUP_ZONE_RATIO ? 'subtask' : 'group';
}

/**
 * Classify a drop on a task card by the live pointer's horizontal position within
 * it. Caller decides whether 'subtask' is allowed (Main list yes, Pin tiers no —
 * they have no subtasks). Falls back to 'group' if the card rect can't be measured.
 */
function classifyDropOnCard(cardEl: Element | null): 'group' | 'subtask' {
  if (!cardEl) return 'group';
  const r = cardEl.getBoundingClientRect();
  if (r.width <= 0) return 'group';
  return classifyDropFraction((livePointer.x - r.left) / r.width);
}

const RECENT_VISIBLE_MAX = 3;

/** Shared empty separator list — a fresh `[]` per render would invalidate
 *  renderTierItems' memo and re-render every tier card on every render. */
const NO_SEPARATORS: TierSeparator[] = [];

// ── TierNavigationGroup — ONE pinned tier (built-in or custom) as a navigation
// section. This is the single definition: the four built-ins used to be four
// hand-copied JSX blocks and the customs a near-identical component, so every
// affordance had to be added five times (and drifted: Satellite alone skipped its
// drop zone in the stacked view).
//
// The header is a NavigationHeading, so the row IS the reorder handle, the chevron
// IS the collapse control, and every tier verb lives in its ··· / right-click menu.
// It reads as the status sections' divider row (name, count, a line). No grip and no
// per-tier resize handle: the All view is one scroller now, so a per-tier maxHeight
// would carve a second scrollbar out of it.
function TierNavigationGroup({ def, isAll, folded, collapsed, onToggle, visibleIds, taskCount, children, isEmpty, onAdd, onAddSession, onAddTask, onAddSeparator, dropProps, addOpenSignal, onAddSignalConsumed, viewMode, onChangeViewMode, sortBy, onChangeSort, anchorPaused }: {
  /** `id` + `label` of the tier — the four built-ins pass a synthetic def. */
  def: CustomTierDef;
  /** In a stacked view (All or Pinned): the tier draws its heading and takes header drops. */
  isAll: boolean;
  /** 5.10: the only tier with tasks on a board that never picked a tier: no heading. */
  /** Chevron-folded in the stacked view (content hidden). */
  folded: boolean;
  /** Raw collapsed-set membership (chevron direction). */
  collapsed: boolean;
  onToggle: (id: string) => void;
  /** Sortable ids for this tier's SortableContext (mirrors visibleFocusIds etc.). */
  visibleIds: string[];
  /** The tasks the tier holds, for its heading's count. */
  taskCount: number;
  children: ReactNode;
  isEmpty: boolean;
  onAdd: (title: string) => Promise<unknown> | void;
  /** Menu "New task with session" → a draft session pinned to this tier. */
  onAddSession?: (tier: string) => void;
  /** Menu "New task" → open this tier's inline add row. */
  onAddTask?: (tier: string) => void;
  /** Menu → drop a divider line at the top of this tier. */
  onAddSeparator?: (tier: string) => void;
  /** Native-drag handlers so a dragged separator can land in this tier. */
  dropProps?: { onDragOver: (e: ReactDragEvent<HTMLDivElement>) => void; onDrop: (e: ReactDragEvent<HTMLDivElement>) => void };
  addOpenSignal?: number;
  onAddSignalConsumed?: () => void;
  /** Per-tier view mode, offered as two menu rows (the solo tab keeps its bar). */
  viewMode?: TierViewMode;
  onChangeViewMode?: (tier: string, mode: TierViewMode) => void;
  /** The tier's own sort, offered as pick-one rows like the Projects heading's. */
  sortBy?: SortBy;
  onChangeSort?: (tier: string, sort: SortBy) => void;
  /** A drag is live: its rows ride transforms, so the list's scroll keeper waits. */
  anchorPaused?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${def.id}-header-drop-zone`, disabled: !isAll });
  // The tier's own list scrolls in a view of its own: it holds its rows like the main list.
  const listRef = useRef<HTMLDivElement | null>(null);
  useScrollAnchor(listRef, HOME_LIST_ROWS, !!anchorPaused);
  const actions: ContextMenuItem[] = [
    {
      key: 'new-task',
      label: 'New task',
      when: !!onAddTask,
      // Unfold FIRST: the inline add row lives inside the folded subtree, so the
      // signal would land on an unmounted InlineAdd and the click would do nothing.
      onSelect: () => { if (folded) onToggle(def.id); onAddTask?.(def.id); },
    },
    { key: 'new-session', label: 'New task with session', when: !!onAddSession, onSelect: () => onAddSession?.(def.id) },
    { key: 'new-separator', label: 'Add separator', when: !!onAddSeparator, onSelect: () => onAddSeparator?.(def.id) },
    { divider: true },
    { key: 'collapse', label: folded ? `Expand ${def.label}` : `Collapse ${def.label}`, onSelect: () => onToggle(def.id) },
    { divider: true },
    // The tier's Group and Sort, the same pick-one groups the Projects heading has (and
    // what the Display menu sets in this tier's own view).
    { key: 'organize', label: 'Organize', section: true, when: !!onChangeViewMode },
    { key: 'mode-project', label: 'By project', when: !!onChangeViewMode, checked: viewMode === 'project', onSelect: () => onChangeViewMode?.(def.id, 'project') },
    { key: 'mode-custom', label: 'In one list', when: !!onChangeViewMode, checked: viewMode === 'custom', onSelect: () => onChangeViewMode?.(def.id, 'custom') },
    { key: 'sort', label: 'Sort by', section: true, when: !!onChangeSort },
    ...PROJECT_SORT_OPTIONS.map(([value, label]) => ({
      key: `sort-${value}`, label, when: !!onChangeSort, checked: sortBy === value, onSelect: () => onChangeSort?.(def.id, value),
    })),
  ];
  return (
    <div className="todo-pinned-subgroup">
      {isAll && (
        <div ref={setNodeRef} className={`todo-pinned-subgroup-heading${isOver ? ' navigation-drop-target' : ''}`}>
        <NavigationHeading
          id={def.id}
          label={def.label}
          className="todo-pinned-sublabel"
          icon={<span className={`todo-tier-icon-${isBuiltinTier(def.id) ? def.id : 'custom'}`}>{ICONS.tierIcon(def.id)}</span>}
          // The status sections' divider row, "Focus (3) ---- >" (since 2026-10-31): tier
          // headings, the regular Focus included, share that look so each section stands out.
          divider={{ count: taskCount }}
          collapsed={collapsed}
          onClick={() => onToggle(def.id)}
          actions={actions}
        />
        </div>
      )}
      {!folded && (
        <SameOrderSortableContext id={def.id} items={visibleIds} strategy={verticalListSortingStrategy}>
          {/* `todo-pinned-list` rides on TierDropZone, as it did for three of the
              four built-ins — Satellite's copy was the odd one out. */}
          <div ref={listRef} className="todo-pinned-list-scroll" {...dropProps}>
            <TierDropZone id={`${def.id}-drop-zone`} isEmpty={isEmpty}>
              {children}
            </TierDropZone>
            {/* No standing "+ Add to Focus…" row under a tier that holds tasks (removed
                2026-10-29); the tier's "+" → New task still opens it in place. An empty
                tier keeps it: it is that tier's only way in. */}
            <InlineAdd draftId={`tier:${def.id}`} label={`Add to ${def.label}…`} onAdd={onAdd} openSignal={addOpenSignal} onOpenSignalConsumed={onAddSignalConsumed} hideClosed={!isEmpty} />
          </div>
        </SameOrderSortableContext>
      )}
    </div>
  );
}

// ── InlineAdd — "+" row at the bottom of a tier or project group to add a task
// directly into that context. Reuses the parent onCreate (optimistic + tier-correct path).
// `openSignal`: bump to force-open + focus from outside (project header "+ → Add task"). ──
function InlineAdd({ onAdd, draftId, label = 'Add to Focus…', openSignal, onOpenSignalConsumed, hideClosed }: { onAdd: (title: string) => void | Promise<unknown>; draftId: string; label?: string; openSignal?: number; onOpenSignalConsumed?: () => void; /** Draw nothing until opened (the tier's "+" → New task opens it). */ hideClosed?: boolean }) {
  // A title typed here stays until it is added or cleared with Esc (one draft per
  // add row, named by its place: labels repeat across tiers); kept words open the row.
  const draft = useDraft(draftKey('quick-task', 'todo', draftId));
  const { text: value, setText: setValue } = draft;
  const [open, setOpen] = useState(() => !!draft.text);
  const inputRef = useRef<HTMLInputElement>(null);
  const mic = useRef<BoxMicHandle | null>(null);

  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);
  useEffect(() => {
    if (openSignal !== undefined && openSignal > 0) {
      setOpen(true);
      // Focus after this render commits the input (the open-effect above only
      // fires on open's false→true edge; a re-signal while already open needs
      // an explicit refocus).
      requestAnimationFrame(() => inputRef.current?.focus());
      // Consume-once: the parent clears the signal so a REMOUNT of this row
      // (collapse/expand toggles the group subtree) doesn't replay it and pop
      // the input open after the user already Escaped out.
      onOpenSignalConsumed?.();
    }
  }, [openSignal, onOpenSignalConsumed]);

  const submitNow = () => {
    const title = value.trim();
    if (!title) { setOpen(false); return; }
    mic.current?.clear();
    // Clear optimistically (rapid multi-add is the common case) but PUT THE TEXT
    // BACK if the create rejects. onAdd is async and useTasks.create() rethrows
    // after reporting, so an unawaited call here both lost the user's typing and
    // produced an [unhandledrejection] in the console — the create failed, the
    // optimistic row rolled back, and the row just vanished with the title gone.
    setValue('');
    Promise.resolve(onAdd(title)).catch(() => {
      setValue(title);
      setOpen(true);
      inputRef.current?.focus();
    });
    // Keep open for rapid multi-add; input stays focused.
  };
  // Enter waits for a title still being dictated, then adds it.
  const gate = useSendAfterDictation([mic], submitNow, draft.key);

  if (!open) {
    if (hideClosed) return null;
    return (
      <button type="button" className="focus-inline-add-trigger" onClick={() => setOpen(true)} title={label}>
        <span className="focus-inline-add-plus" aria-hidden="true">{ICONS.ICON_PLUS}</span>
        <span>{label}</span>
      </button>
    );
  }

  return (
    <div className="focus-inline-add">
      <MicField inline fieldClassName="mic-field-compact" boxRef={inputRef} text={value} setText={setValue} handleRef={mic} target={draft.key}>
        <input
          ref={inputRef}
          type="text"
          className="is-sm"
          data-draft-key={draft.key ?? undefined}
          value={value}
          placeholder="Task title"
          title="Enter adds the task, Esc closes the row"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') { e.preventDefault(); gate.send(); }
            if (e.key === 'Escape') { e.preventDefault(); draft.clear(); setOpen(false); }
          }}
          // An empty row closes when the person leaves it, never while its title is being dictated.
          onBlur={() => { if (!value.trim() && !mic.current?.busy()) setOpen(false); }}
        />
      </MicField>
    </div>
  );
}

// ── NewProjectRow: the project name entry at the very bottom of the grouped list.
// Opened from the Projects heading's "New project..." menu item and mounted only
// while it is open (a permanent dashed "New Project" button used to be the one
// visible control on an empty board, which read as "make a project first").
// Visually separated from task rows (hairline + dashed outline, folder icon):
// this creates a CONTAINER, not a task. On create the caller re-renders the
// group list; the row itself never moves (it's static DOM below the groups), so
// no scroll compensation is needed here: the new empty group appears above it.
// Esc, a blur with no name, and a successful create all end it via `onClose`. ──
function NewProjectRow({ onCreated, onError, onClose }: { onCreated: (name: string) => void; onError?: (msg: string) => void; onClose: () => void }) {
  // The name is kept until the project is made or the row is cancelled with Esc.
  const draft = useDraft(draftKey('new-project', 'todo'));
  const { text: value, setText: setValue } = draft;
  const [source, setSource] = useState('local');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Mounted = asked for (the menu item), so the caret goes straight into the name.
  // focus() also scrolls the row into view at the bottom of a long list.
  useEffect(() => { inputRef.current?.focus(); }, []);

  const submit = async () => {
    const name = value.trim();
    if (!name || busy) return;
    setBusy(true);
    try {
      const sentKey = draft.key;
      const res = await createProject(name, source === 'local' ? undefined : source);
      draft.clear(sentKey);
      onClose();
      onCreated(res.name); // canonical spelling from the server (NOCASE registry)
    } catch (err) {
      // Keep the input open with the text so the user can fix the name (e.g.
      // path separators are rejected by the registry gate) — and TELL the user
      // why via the panel's operation-error toast, not just a silent log.
      const msg = err instanceof Error ? err.message : String(err);
      log.warn('todo', 'create project failed', { name, error: msg });
      onError?.(`Create project failed: ${msg}`);
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="todo-new-project-wrap">
      <div className="todo-new-project-input-row">
        <span className="todo-new-project-icon">{ICONS.ICON_FOLDER}</span>
        <MicInput
          ref={inputRef}
          type="text"
          fieldClassName="mic-field-grow mic-field-compact"
          data-draft-key={draft.key ?? undefined}
          value={value}
          disabled={busy}
          aria-label="New project name"
          placeholder="Project name"
          title="Enter creates the project, Esc closes the row"
          setText={setValue}
          // Enter creates once a name still being dictated is in (the box's send gate).
          onEnter={() => void submit()}
          target={draft.key}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape') { e.preventDefault(); draft.clear(); onClose(); }
          }}
          onBlur={() => { if (!value.trim()) onClose(); }}
        />
      </div>
      {/* provider claim — default Local; chips preventDefault pointerdown so a
          pick doesn't blur-cancel the empty input */}
      <ProjectSourcePicker value={source} onChange={setSource} />
    </div>
  );
}

interface RecentCardProps {
  task: Task;
  isFocused: boolean;
  /** Completion grace period is ending in removal — play the fade+collapse exit. */
  isVanishing?: boolean;
  isSessionOpen?: boolean;
  /** Open in this window right now (a column, the chat slot, a detail): drawn greyed. */
  isOpenInWindow?: boolean;
  isDetailOpen?: boolean;
  onClick?: (task: Task) => void;
  onPinTask?: (taskId: string) => void;
  onUnpinTask?: (taskId: string) => void;
  isPinned?: boolean;
  pinnedTier?: FocusTier;
  /** Resolved display label when pinnedTier is a custom id. */
  pinnedTierLabel?: string;
  onSetPriority?: (id: string, priority: string) => void;
  onSetDate?: (id: string, date: string | null) => void;
  onSetStartDate?: (id: string, date: string | null) => void;
  onSetTier?: (id: string, tier: FocusTier) => void;
  onExpandDetail?: (task: Task) => void;
  onClearFocus?: () => void;
  onOpenSession?: (sessionId: string) => void;
  /** One-click ▶ — launch a session for this task (see TaskStartButton). */
  onStartSession?: (task: Task) => void;
  onSetPhase?: (id: string, phase: string) => void;
  onUpdateTitle?: (id: string, title: string) => void;
  onDelete?: (id: string) => void;
  /** Move this task to another project ('' = Inbox) — kebab "Project" select. */
  onMoveToProject?: (taskId: string, project: string) => void;
  /** When the person last opened it (ISO): the row's "5m ago", the clock the list ranks by. */
  openedAt?: string;
}

/** A Recent row's time tooltip: "Opened" and the full local date. */
function openedTitle(at: string | undefined): string {
  const when = fullTime(at);
  return when ? `Last used ${when}` : '';
}

// ── SortableRecentCard — a draggable row of the Recent list, with its kebab menu ──

function SortableRecentCard({ task, isFocused, isVanishing, isSessionOpen, isOpenInWindow, isDetailOpen, onClick, onPinTask, onUnpinTask, isPinned, pinnedTier, pinnedTierLabel, onSetPriority, onSetDate, onSetStartDate, onSetTier, onExpandDetail, onClearFocus, onOpenSession, onStartSession, onSetPhase, onUpdateTitle, onDelete, onMoveToProject, openedAt }: RecentCardProps) {
  // Live circle: error red / waiting red-pulse / running green-pulse.
  const circleClass = useTaskCircle(task);
  // Static cards: done (tiers filter them out — a drag would silently vanish) and
  // pinned (already placed in a tier; that tier card is the draggable one). Static
  // cards register under a NAMESPACED sortable id — the raw task.id is already
  // registered by the tier's card in this same DndContext, and duplicate ids make
  // dnd-kit's registry clobber the tier card's node.
  const isDoneStatic = task.status === 'done' || task.phase === 'COMPLETE';
  const isStatic = isDoneStatic || !!isPinned;
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: isStatic ? `recent-static:${task.id}` : task.id, data: { source: 'recent' }, disabled: isStatic });

  // Editable title: the one rename every task row shares (useInlineTitleEdit).
  const { isEditing, titleProps } = useInlineTitleEdit(task, onUpdateTitle);

  const isDone = task.status === 'done' || task.phase === 'COMPLETE';
  // Two red affordances (2026-08-14): the row TINT follows the phase — a task at
  // NEED_ACTION stays red until the human acts (opening it
  // is not acting). The DOT follows the stored unread marker and clears on open.
  const needsAction = taskNeedsAction(task);
  const unread = !isDone && Boolean(task.unread);
  // The row shows the clock the list ranks by: when the person opened it.
  const ago = openedAt ? timeAgo(openedAt) : '';

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: transition ?? undefined,
    opacity: isDragging ? 0.5 : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-peek-row="" data-task-id={task.id}
      className={`todo-pinned-card${isFocused ? ' todo-pinned-card-active' : ''}${needsAction ? ' todo-pinned-card-needs-action' : ''}${isSessionOpen ? ' todo-pinned-card-session-open' : ''}${isOpenInWindow ? ' todo-recent-card-open' : ''}${isDone ? ' todo-pinned-card-done' : ''}${isVanishing ? ' todo-card-vanishing' : ''}`}
      onClick={(e) => {
        if (isEditing) return;
        if ((e.target as HTMLElement).closest('.pinned-phase-picker')) return;
        onClick?.(task);
      }}
      // A+B drag: whole card activates (5px distance keeps click-to-open);
      // gutter grip is a hover hint. Spread FIRST so role/Enter below win.
      {...(isStatic || isEditing ? {} : { ...attributes, ...listeners })}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' && !isEditing) { e.preventDefault(); onClick?.(task); } }}
    >
      {/* No drag grip: the WHOLE card is the drag handle (the listeners above), so a
          decorative gutter glyph only claimed width and suggested a second target
          that never existed. Pinned cards still show their tier dot below \u2014
          "already placed" at a glance. */}
      {isPinned && pinnedTier && (
        <span
          className={`todo-recent-tier-dot todo-tier-icon-${isBuiltinTier(pinnedTier) ? pinnedTier : 'custom'}`}
          title={`Pinned \u2014 ${pinnedTierLabel ?? (pinnedTier === 'focus' ? 'Focus' : 'Satellite')}`}
        >
          {ICONS.tierIcon(pinnedTier)}
        </span>
      )}
      {/* Unread dot — the tinted background alone was too subtle on a dense
          pinned strip, and the user asked for the dot on these cards too. */}
      {unread ? (
        <span className="task-unread-dot" role="img" aria-label="Unread: agent output you haven't seen" title="Unread: click to open and mark read" />
      ) : needsAction && !isDone && (
        <span className="task-unread-dot task-attention-dot" role="img" aria-label="Needs your action" title="Needs your action" />
      )}
      {!isDone && <PhoneRowExtras task={task} needsAction={needsAction} />}
      {/* Phase icon — one click toggles open ↔ Completed */}
      <button
        className={`task-phase-icon-btn pinned-phase-picker ${circleClass}`}
        {...phonePhaseAttrs()}
        onClick={(e) => {
          e.stopPropagation();
          onSetPhase?.(task.id, isDone ? 'TODO' : 'COMPLETE');
        }}
        aria-label={isDone ? 'Reopen' : 'Mark complete'}
        title={completeToggleTitle(task, isDone)}
      >
        {ICONS.binaryPhaseIcon(isDone, task.phase, taskUserState(task))}
      </button>
      {/* Editable title */}
      <span
        {...titleProps}
        className={`todo-pinned-title wn-title${isEditing ? ' editing' : ''}${task.walnut_agent ? ' walnut-task-title' : ''}`}
        onClick={isEditing ? (e) => e.stopPropagation() : undefined}
      >
        {orgDisplayTitle(task)}
      </span>
      <SubtaskPill task={task} />
      <LeaderPill task={task} />
      <PrPill task={task} />
      <AwaySyncMark item={task} />
      {ago && <span className="todo-recent-ago" title={openedTitle(openedAt)}>{ago}</span>}
      {/* One-click ▶ Start — hover-revealed, before the kebab */}
      <TaskStartButton task={task} isDone={isDone} onStartSession={onStartSession} />
      <TaskKebabMenu
        task={task}
        isFocused={isFocused}
        isDetailOpen={isDetailOpen}
        isPinned={!!isPinned}
        pinnedTier={pinnedTier}
        isDone={isDone}
        onExpandDetail={onExpandDetail}
        onClearFocus={onClearFocus}
        onSetPriority={onSetPriority}
        onSetDate={onSetDate}
        onSetStartDate={onSetStartDate}
        onPinTask={onPinTask}
        onUnpinTask={onUnpinTask}
        onSetTier={onSetTier}
        onOpenSession={onOpenSession}
        onStartSession={onStartSession}
        onMoveToProject={onMoveToProject}
        onDelete={onDelete}
        onSetPhase={onSetPhase}
      />
    </div>
  );
}

// ── TodoPanel ──

export const TodoPanel = memo(function TodoPanel({ tasks: rawTasks, loading, loadError, onRetryLoad, onComplete, onSetPhase, onCreate, onUpdate, onDelete, onBatchSetPhase, onBatchDelete, onSetPriority, onFocusTask, onClearFocus, focusedTaskId, focusNonce, focusScope, favorites, ordering, onReorder, onMoveTask, onReparentTask, onBakeOrder, onOpenSession, onStartSession, onOpenTriageForTask, onPinTask, onUnpinTask, onReorderPinned, onSetTier: onSetTierProp, onSetDate, onSetStartDate, pinnedTaskIds, focusTaskIds, customTiers: customTiersLive, customTiersLoaded, customTierIds, suppressDetail, tabBarAlways = false, openSessionTaskIds, openInWindowTaskIds, onOperationError, externalProject, onProjectChange, onOpenLauncher, onOpenLauncherForProject, onOpenLauncherForTier, onOpenSearchSession, taskGroups, hiddenGroups, onGroupTasks, onAddToGroup, onUngroupTask, onUngroupTasks, onRenameGroup, onSetGroupHidden, folderMeta, onCreateFolder, onDeleteFolder, onMoveFolderToProject, onSetFolderParent, banner }: TodoPanelProps) {
  countRender('TodoPanel');
  const pinUndo = useTaskUndo();
  const pinBar = useFocusBarContextSafe();
  // The search keeps a readable width: New task and Display fold to icons first (useToolbarFit.ts).
  // A phone types in its full-screen search layer, never in this field: its row keeps the
  // fixed fold in phone-pages.css.
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const phoneToolbar = usePhoneLayout();
  useToolbarFit(toolbarRef, {
    inputSelector: '.todo-search-input', typingSelector: '.todo-search-clear',
    enabled: !phoneToolbar,
  });
  const pinIntoTier = useLeanCallback((id: string, tier: FocusTier, order?: string[]) => {
    if (!pinBar) return;
    void (async () => {
      if (pinUndo) await pinUndo.pinToTier(id, tier);
      else await pinBar.setTierBulk([id], tier);
      if (order) await pinBar.reorder(order);
    })();
  }, [pinUndo, pinBar]);
  // TEMP drag-flash trace — remove after diagnosis
  const __renderCountRef = useRef(0);
  __renderCountRef.current += 1;
  scrollLog('drag-trace-TodoPanel-render', { n: __renderCountRef.current, tasks: rawTasks.length });
  // A phone's host card follows the work that needs you, inside the list (N2-13, N2-15).
  const bannerInList = usePhoneLayout();
  // threads_search: the same search finds threads too, shown under the Threads filter (ThreadSearchRows).
  const threadSearchOn = useExperimental('threads_search');
  const { query: searchQuery, setQuery: setSearchQuery, results: searchResults, linkAnswer: foundLinks, threadResults, threadsMore, threadsFailed, retryThreads, isSearching, clearSearch } = useTaskSearch({ threads: threadSearchOn });
  // artifacts_shown: a search that is one link says first who made it; the tasks it names are not listed again.
  const artifactsShown = useExperimental('artifacts_shown');
  const linkAnswer = artifactsShown ? foundLinks : null;
  const linkAnswered = !!linkAnswer?.links.length;
  const inLinkAnswer = useMemo(() => tasksInAnswer(linkAnswer), [linkAnswer]);
  const [searchReset, setSearchReset] = useState(0);
  // The empty answer's Clear search empties the field too (the bar keeps its own draft of the text).
  const clearSearchField = useLeanCallback(() => { clearSearch(); setSearchReset((version) => version + 1); }, [clearSearch]);
  // An emptied search leaves search mode at once (hooks/useDeferredQuery.ts).
  const deferredSearchQuery = useDeferredQuery(searchQuery);
  const isSearchMode = deferredSearchQuery.trim().length > 0;
  // Org conversations stay off the board, but an explicit search must find them.
  const tasks = useMemo(() => rawTasks.filter((t) => !t.title.startsWith('.metadata')
    && (!isHiddenFromTaskLists(t) || (isSearchMode && !!t.org_role && !t.plugin_only))), [rawTasks, isSearchMode]);
  // Every task id this panel holds: a parent reference that is one of them names that task alone,
  // even where a filtered list left it out (src/lib/id-ref.ts matchParentRef).
  // Same ids, same set (useSameSet): the sort order is rebuilt on it, and a task update that
  // adds or drops no task must not read as new sort settings (an immediate re-sort and a second draw).
  const knownTaskIds = useSameSet(useMemo(() => new Set(rawTasks.map((t) => t.id)), [rawTasks]));
  // Always-current task list for drag closures (drag handlers freeze their deps).
  const tasksRef = useCommittedRef<Task[]>(tasks);
  // Reads no router location (useStableNavigate.ts): the router's own useNavigate ran this body,
  // 600-odd hooks, on every move of the URL, a ?node= pick on /org included, though Home holds its
  // location while away (HeldRouteLocation.tsx). Every path given here is absolute ('/').
  const navigate = useStableNavigate();
  const prompt = usePrompt();
  const confirm = useConfirm();
  // The focus-override effect (above the filter memos, deliberately not re-run
  // on filter changes) reads the board predicate through this ref, published
  // from a layout effect below, never during render.
  const passesBoardRef = useRef<(t: Task) => boolean>(() => true);
  /** Shows a task a status section or a project fold draws (opening it for a locate) and
   *  says which one does ('section': a flat status section, 'fold': a project's fold, false:
   *  neither); published below, read by the focus effect above the memos. */
  const revealInSectionRef = useRef<(t: Task, locate: boolean) => 'section' | 'fold' | false>(() => false);
  /** Whether a tier draws a task's row now (its visible ids), published below the memos: a
   *  locate opens a tier and its project run only when the row is in it. */
  const tierDrawsRef = useRef<(taskId: string, tier: string) => boolean>(() => true);
  /** The last focus handled, and whether the user asked for it (a page-load restore did not). */
  const focusLocateRef = useRef<{ id: string; locate: boolean } | null>(null);
  const onSetTier = onSetTierProp;
  const [sortBy, setSortBy] = useState<SortBy>(readSortBy);
  // A project's own order (its right-click "Sort tasks by"); the rest follow sortBy.
  // Only the By-project list reads it: "In one list" has one order for everything.
  const [projectSorts, setProjectSorts] = useState<Record<string, SortBy>>(readProjectSorts);
  // Ephemeral toast shown when a manual action (drag / move up / move left)
  // auto-switches the sort mode to 'manual'. Routed through the unified toaster
  // (kind:'sort', non-persistent, 3s lifetime) — no local toast state needed.
  const { notify } = useNotificationActions();
  const showSortToast = useLeanCallback((msg: string) => {
    notify({ kind: 'sort', toastReason: 'out-of-sight', severity: 'info', title: 'Sort', body: msg, persistent: false, dedupKey: 'sort' });
  }, [notify]);
  const [groupBy, setGroupBy] = useState<GroupBy>(readGroupBy);
  const sortForProject = useLeanCallback((project: string): SortBy =>
    (groupBy === 'project' ? projectSorts[project] : undefined) ?? sortBy, [groupBy, projectSorts, sortBy]);
  // One project's order. Picking the order every other project has just drops its own.
  const setProjectSort = useLeanCallback((project: string, v: SortBy) => {
    setProjectSorts((prev) => {
      const next = { ...prev };
      if (v === sortBy) delete next[project]; else next[project] = v;
      persistProjectSorts(next);
      return next;
    });
  }, []);
  // Every project at once (the Projects heading, the filter menu): per-project choices go.
  const setSortForAll = useLeanCallback((v: SortBy) => {
    setSortBy(v); persistSortBy(v);
    setProjectSorts({}); persistProjectSorts({});
  }, []);

  // Focus override: when a focused task would be hidden by filters, store its ID here
  // instead of clearing filters. The filtered useMemo exempts this task from all filter checks.
  // When focus moves away, the task fades out (fadingOverrideRef) before being removed.
  const focusOverrideRef = useRef<string | null>(null);
  const fadingOverrideRef = useRef<string | null>(null);
  // The override a creation started (5.11), not a locate: only it gets the pill and toast.
  const createdOverrideRef = useRef<string | null>(null);
  // The way to drop the timer that ends the fade. The end waits for his typing
  // (laterWhenNotTyping): the row has faded to nothing by then, so nothing is seen to wait.
  const fadingTimerRef = useRef<(() => void) | null>(null);
  const [_overrideTick, setOverrideTick] = useState(0);
  const clearFocusOverride = useLeanCallback(() => {
    if (focusOverrideRef.current) {
      const fadingId = focusOverrideRef.current;
      focusOverrideRef.current = null;
      // Start fade-out: keep in list briefly with fading style
      fadingOverrideRef.current = fadingId;
      setOverrideTick(n => n + 1);
      fadingTimerRef.current?.();
      fadingTimerRef.current = laterWhenNotTyping(() => {
        fadingOverrideRef.current = null;
        fadingTimerRef.current = null;
        setOverrideTick(n => n + 1);
      }, 600); // 600ms — must match CSS .task-filter-override-fading animation duration
    } else if (fadingOverrideRef.current) {
      // Cancel in-progress fade immediately (e.g. when filter changes during fade)
      if (fadingTimerRef.current) { fadingTimerRef.current(); fadingTimerRef.current = null; }
      fadingOverrideRef.current = null;
      setOverrideTick(n => n + 1);
    }
  }, []);

  // Cleanup fadingTimerRef on unmount
  useEffect(() => {
    return () => { fadingTimerRef.current?.(); };
  }, []);

  // Filter state (both internal models, spec D5) lives in useHomeFilters. Its `clock` moves when the
  // minute clock moves a task in or out of the filter (a deferred task's start arriving), so the list
  // is worked out again then; a minute that changes nothing draws nothing (minute-clock.ts).
  const homeFilters = useHomeFilters({
    tasks, loading, projectOrder: ordering?.projectOrder, externalProject, onProjectChange, clearFocusOverride,
  });
  const filterClock = homeFilters.clock;
  const filterState = homeFilters.state;
  // A Status pick holding every open phase (the default, or Open plus Waiting or
  // Complete) is drawn as status sections (status-sections.ts): the list keeps the
  // open phases and the sections hold the rest, so the board reads Open only. A pick
  // narrower than Open shows exactly what it names. A search reads the pick as it is.
  const statusOnSections = hasAllOpen(filterState.status);
  const showCompleted = homeFilters.showCompleted && !statusOnSections;
  const filterEvalCtx = homeFilters.evalCtx;
  const statusWidened = statusOnSections && !isDefaultStatus(filterState.status);
  const boardEvalCtx = useMemo(
    () => (statusWidened ? buildFilterEvalContext(tasks, { ...filterState, status: [...OPEN_PHASES] }) : filterEvalCtx),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filterEvalCtx carries the time window's tick
    [statusWidened, filterEvalCtx],
  );
  const waitingRevealed = !statusOnSections && filterState.status.includes('WAITING');
  // Which layout organizes the panel (panel-design.ts): Flat or By project.
  const [panelDesign, setPanelDesign] = usePanelDesign();
  /** The list's hiding rule for a task on hold; pins and Recent read it too. Under the
   *  status sections a task Waiting draws (Flat: every task whose user status is Waiting;
   *  By project: a parked one, or a snoozed one while Date reads "Available now", in its
   *  project's fold) is never in a list too. */
  const hiddenAsWaiting = useLeanCallback(
    // A parked task whose own work goes on (its build, its test run) is Working, and one with a result
    // to read is To read: they stay (2026-11-02).
    (t: Task): boolean => (t.phase === 'WAITING' && !waitingRevealed && stateSectionOf(t) !== 'working' && taskUserState(t) !== 'read')
      || (statusOnSections && (panelDesign === 'status' ? stateSectionOf(t)
        : stateSectionNoNeeds(t, filterEvalCtx.state.date === 'now' ? (x) => !dimPasses(x, 'date', filterEvalCtx) : undefined)) === 'waiting'),
    [waitingRevealed, statusOnSections, panelDesign, filterEvalCtx],
  );

  // Registry projects (incl. zero-task ones) + provider source for the badges.
  const projectRegistry = useProjectRegistry();
  // Plugin names for the move dialogs ("Microsoft To-Do", not "ms-todo").
  const integrations = useIntegrations();
  // Project header "+ → Add task": open that group's ghost add row (the group's
  // own inline editor — creation stays physically IN the group, so "where does
  // it land" needs no explanation). Nonce so re-clicks re-open after an Escape.
  const [headerAddSignal, setHeaderAddSignal] = useState<{ project: string; nonce: number } | null>(null);
  /** Unfold a project, for callers about to reveal something INSIDE it — a ghost
   *  row (or any other row) under a folded project is a dead click. Shared by the
   *  main list's add row and the pinned tiers' per-run add row. With a `tier`, only
   *  that tier's run opens and the Projects list is left alone (a list project opens
   *  only when the user acts on it there); without one, only the list's project opens,
   *  never a run in a tier above it. */
  const expandProject = useLeanCallback((project: string, opts?: { tier?: string }) => {
    const tier = opts?.tier;
    if (tier === undefined) {
      setListOpen(prev => prev.has(project) ? prev : saveListOpen(new Set(prev).add(project)));
      return;
    }
    setRunFolds((prev) => {
      const next = unfold(prev, project, tier, allTierKeysRef.current);
      if (next !== prev) saveFolds(LS_RUN_FOLDS_KEY, next);
      return next;
    });
  }, []);
  const handleHeaderAddTask = useLeanCallback((project: string) => {
    expandProject(project);
    setHeaderAddSignal((prev) => ({ project, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);
  // Consume-once acknowledgment from the target InlineAdd (see its effect).
  const clearHeaderAddSignal = useLeanCallback(() => setHeaderAddSignal(null), []);
  // Stored choices win; a first visit keeps every region folded. (Parked is retired and its
  // tasks draw in Satellite, so a stored 'wait' entry folds nothing.)
  const firstSectionsVisit = useRef<boolean | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => {
    try {
      firstSectionsVisit.current = localStorage.getItem(LS_COLLAPSED_SECTIONS_KEY) === null;
    } catch { firstSectionsVisit.current = true; }
    if (firstSectionsVisit.current) return firstVisitFoldAll((customTiersLive ?? []).map(t => t.id));
    return readSetFromStorage(LS_COLLAPSED_SECTIONS_KEY);
  });
  // The first visit's folds are decided once the first load is in (first-visit-folds.ts): an
  // empty board keeps its regions open, so the first task the person makes is on screen.
  const firstVisitDecided = useRef(false);
  useEffect(() => {
    if (loading || !customTiersLoaded || firstVisitDecided.current) return;
    firstVisitDecided.current = true;
    let stored = true;
    try { stored = localStorage.getItem(LS_COLLAPSED_SECTIONS_KEY) !== null; } catch { /* storage disabled */ }
    if (stored) return;
    const next = firstVisitFolds(tasks.length, (customTiersLive ?? []).map(t => t.id));
    persistSet(LS_COLLAPSED_SECTIONS_KEY, next);
    setCollapsedSections(next);
  }, [loading, customTiersLoaded, tasks.length, customTiersLive]);
  // True while a search query is active (assigned during render below). A live
  // search force-expands every region, so chevron clicks are ignored — otherwise
  // a click on a visually-open header would silently flip the PERSISTED collapse
  // state with zero visible effect until the query is cleared.
  const isSearchModeRef = useRef(false);
  const toggleSection = useLeanCallback((id: string) => {
    if (isSearchModeRef.current || jumpLiveRef.current) return;
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      persistSet(LS_COLLAPSED_SECTIONS_KEY, next);
      return next;
    });
  }, []);
  // Prune localStorage orphans of DELETED custom tiers once the registry is
  // known: collapsed-section entries and per-tier resize heights (the latter
  // matter doubly — ui-prefs-sync mirrors `open-walnut-*` keys to the server,
  // so orphans would replicate to every browser forever).
  useEffect(() => {
    if (!customTiersLoaded) return;
    const live = new Set((customTiersLive ?? []).map((t) => t.id));
    setCollapsedSections((prev) => {
      const stale = [...prev].filter((id) => id.startsWith('ct_') && !live.has(id));
      if (stale.length === 0) return prev;
      const next = new Set(prev);
      for (const id of stale) next.delete(id);
      persistSet(LS_COLLAPSED_SECTIONS_KEY, next);
      return next;
    });
    try {
      const HEIGHT_PREFIX = 'open-walnut-focus-tier-height-ct_';
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key?.startsWith(HEIGHT_PREFIX) && !live.has(key.slice('open-walnut-focus-tier-height-'.length))) {
          localStorage.removeItem(key);
        }
      }
    } catch { /* storage disabled */ }
  }, [customTiersLoaded, customTiersLive]);

  // ── Section tabs ──
  // Which of Focus / Satellite / a custom tier / Recent / Tasks / Notes owns the panel
  // right now ('all' = the legacy stacked view, kept for cross-tier drag).
  // `collapsedSections` is still the *within-a-view* chevron state; these two are
  // independent — in single-section mode the region renders regardless of its
  // collapse flag (a tab you just picked must never show up already folded).
  const [activeSection, setActiveSection] = useState<TodoSection>(readSection);
  const [storedQuickViews, setQuickViews] = useNavigationPreference(TASK_SHORTCUTS_KEY);
  const quickViews = tabBarAlways || storedQuickViews;
  const [tabBarHidden] = useNavigationList(TAB_BAR_HIDDEN_TABS_KEY, DEFAULT_HIDDEN_TABS);
  // Read by the locate effect, whose deps deliberately leave out view state.
  const tabBarRef = useRef({ shown: quickViews, hidden: tabBarHidden });
  tabBarRef.current = { shown: quickViews, hidden: tabBarHidden };
  // Per-tier view mode (project clustering vs raw pin order) — see TierViewMode.
  const [tierViewModes, setTierViewModes] = useState<Record<string, TierViewMode>>(readTierViewModes);
  const tierViewMode = useLeanCallback(
    (tier: string): TierViewMode => tierViewModes[tier] ?? 'project',
    [tierViewModes],
  );
  const setTierViewMode = useLeanCallback((tier: string, mode: TierViewMode) => {
    setTierViewModes((prev) => {
      const next = { ...prev, [tier]: mode };
      persistTierViewModes(next);
      return next;
    });
  }, []);
  // Per-tier task sort: Manual (pin order) unless the Display menu picked another.
  const [tierSorts, setTierSorts] = useState<Record<string, SortBy>>(readTierSorts);
  const tierSort = useLeanCallback((tier: string): SortBy => tierSorts[tier] ?? 'manual', [tierSorts]);
  const setTierSort = useLeanCallback((tier: string, v: SortBy) => {
    setTierSorts((prev) => {
      if ((prev[tier] ?? 'manual') === v) return prev;
      const next = { ...prev };
      if (v === 'manual') delete next[tier]; else next[tier] = v;
      persistTierSorts(next);
      return next;
    });
  }, []);
  // Read by the drag-end handler, whose deps leave the sort out.
  const tierSortRef = useRef(tierSort);
  tierSortRef.current = tierSort;
  // Ephemeral view override while a search query is active. Search defaults to the
  // stacked All view (every region shows its matches at once); picking a tab during
  // a search narrows the view WITHOUT touching the persisted tab, so clearing the
  // query drops back to wherever the user was before searching.
  const [searchSection, setSearchSection] = useState<TodoSection | null>(null);
  // A click on a row's project name (project-jump.ts): the Project filter takes that project and
  // the tab it came from shows all of it there, every status section open, without writing the
  // saved tab or folds, so clearing the Project chip puts the view back as it was. Kept like a view.
  const [projectJump, setProjectJump] = usePageView<ProjectJump | null>('home', 'projectJump', null, isProjectJump);
  // The sections inside a jump open and fold by the one fold rule too, in a store of their own:
  // every section open when a jump starts, then the same clock (Working, Waiting / snoozed and
  // Completed fold after 60 s with no action in the panel) and the user's own folds.
  const jumpLive = projectJumpHolds(projectJump, filterState.projects);
  const jumpFolds = useFoldStore(LS_JUMP_SECTIONS_KEY, statusSectionFoldKind, undefined, jumpLive);
  const openJumpFolds = jumpFolds.setOpen;
  const keepPickedTab = (section: TodoSection) => { startTransition(() => setActiveSection(section)); persistSection(section); };
  const jumpLiveRef = useRef(jumpLive);
  jumpLiveRef.current = jumpLive;
  const jumpPicked = projectJump?.section ?? null;
  useEffect(() => {
    if (!projectJump || jumpLive) return;
    setProjectJump(null);
    // A tab the user picked inside the jump is theirs: ending the jump keeps it (the panel never
    // moves them back by itself); with none picked, the tab is the one the click came from.
    if (jumpPicked) keepPickedTab(jumpPicked as TodoSection);
  }, [projectJump, jumpLive, jumpPicked, setProjectJump]);
  const filterStateRef = useRef(filterState);
  filterStateRef.current = filterState;
  const applyFilters = homeFilters.apply;
  const jumpToProject = useLeanCallback((project: string) => {
    log.info('todo-panel', 'project jump', { project });
    const state = filterStateRef.current;
    setProjectJump((prev) => startProjectJump(project, projectJumpHolds(prev, state.projects) ? prev : null));
    for (const key of STATUS_SECTION_ORDER) openJumpFolds(key, true);
    applyFilters({ ...state, projects: [project] }, 'board');
  }, [applyFilters, setProjectJump, openJumpFolds]);
  // Mirror in a ref: the focus/locate effect reads the current section but must NOT
  // list it as a dependency (a tab switch would re-run the whole locate pass).
  // Holds the EFFECTIVE section (assigned after search-view resolution below).
  const activeSectionRef = useRef<TodoSection>(activeSection);
  const handleSectionChange = useLeanCallback((section: TodoSection) => {
    if (isSearchModeRef.current) { setSearchSection(section); return; }
    // A tab picked inside a project jump stays the jump's: the saved tab is what clearing returns to.
    if (jumpLiveRef.current) { setProjectJump((prev) => (prev ? { ...prev, section } : prev)); return; }
    // startTransition: switching into a big section (Tasks/All = thousands of
    // mounted rows) is a multi-second render. Time-slice it so the click never
    // freezes the page — typing/scrolling stay responsive while rows mount.
    startTransition(() => setActiveSection(section));
    persistSection(section);
  }, [setProjectJump]);
  // Self-heal a stale custom-tier tab: if the active tab is a deleted tier's id
  // (registry loaded, id absent), fall back to Focus instead of an empty panel.
  // MUST wait for customTiersLoaded: the registry starts as [] while the fetch is
  // in flight, and healing against that empty snapshot would reset (and
  // persistSection-overwrite) the user's ct_* tab on every single page load.
  // Heals BOTH tab states directly (not via handleSectionChange, whose search-mode
  // branch would divert the persisted-tab heal into the ephemeral override and
  // leave the deleted ct_* id to resurface as an empty panel after the search).
  // A retired tier's tab (Parked's `wait`, from a jump or a view kept before it was retired)
  // goes to Satellite, where its tasks draw, without waiting for the registry.
  useEffect(() => {
    if (isRetiredTier(activeSection)) { setActiveSection('satellite'); persistSection('satellite'); }
    if (isRetiredTier(searchSection)) setSearchSection('satellite');
    if (isRetiredTier(projectJump?.section)) setProjectJump((prev) => (prev ? { ...prev, section: 'satellite' } : prev));
    if (!customTiersLoaded || !customTiersLive) return;
    const isDeleted = (s: TodoSection | null) =>
      !!s && s.startsWith('ct_') && !customTiersLive.some((t) => t.id === s);
    if (isDeleted(activeSection)) { setActiveSection('focus'); persistSection('focus'); }
    if (isDeleted(searchSection)) setSearchSection('focus');
    if (isDeleted(projectJump?.section ?? null)) setProjectJump((prev) => (prev ? { ...prev, section: null } : prev));
  }, [activeSection, searchSection, projectJump?.section, setProjectJump, customTiersLive, customTiersLoaded]);
  // The pinned tiers' project runs, folded per (tier, project).
  const [runFolds, setRunFolds] = useState<ReadonlySet<string>>(() => readFolds(LS_RUN_FOLDS_KEY, LS_LEGACY_RUN_FOLDS_KEY));
  // Every tier key; allTierKeys is computed further down, and splitting an every-tier
  // fold (place-folds.ts) needs it inside callbacks declared before it.
  const allTierKeysRef = useRef<readonly string[]>([]);
  const [listOpen, setListOpen] = useState<Set<string>>(readListOpen);
  // Projects a locate opened for this visit only. Nothing but a click on the project
  // saves it open, so a reload folds these back.
  const [revealedProjects, setRevealedProjects] = useState<Set<string>>(() => new Set());
  // How many rows each open project draws before its "Show more" row (list-batch.ts).
  // Per visit: folding a project resets it.
  const [listBatch, setListBatch] = useState<Map<string, ListBatchState>>(() => new Map());
  // Tracks which parent tasks the user has EXPANDED (default = all collapsed)
  const [expandedParents, setExpandedParents] = useState<Set<string>>(() => readSetFromStorage(LS_EXPANDED_PARENTS_KEY));
  // Auto-expand parents with active (non-completed) children on initial load, ONCE per parent.
  // Handles edge case: fork created while page was closed (task:created WS never received).
  // A parent this has opened before is recorded (LS_AUTO_OPENED_PARENTS_KEY), so a parent the
  // user folded stays folded across every later reload: the opening is never applied again
  // after the user's choice (2026-11-10 review; tests/web/home-folds-kept.test.ts).
  const didAutoExpandRef = useRef(false);
  useEffect(() => {
    if (loading || tasks.length === 0 || didAutoExpandRef.current) return;
    didAutoExpandRef.current = true;
    const opened = readSetFromStorage(LS_AUTO_OPENED_PARENTS_KEY);
    // A browser an older build ran (its expanded parents saved, no record yet) keeps the folds it
    // shows now: every parent counts as opened once already.
    let noRecord = false, older = false;
    try {
      noRecord = localStorage.getItem(LS_AUTO_OPENED_PARENTS_KEY) === null;
      older = noRecord && localStorage.getItem(LS_EXPANDED_PARENTS_KEY) !== null;
    } catch { /* storage off */ }
    const candidates = parentsToAutoOpen(tasks, expandedParents, opened);
    const parentsToExpand = older ? [] : candidates;
    // Bounded by size, never by the loaded tasks (they leave out archived ones: recordAutoOpened).
    const kept = recordAutoOpened(opened, candidates);
    if (noRecord || kept !== opened) persistSet(LS_AUTO_OPENED_PARENTS_KEY, new Set(kept));
    if (parentsToExpand.length === 0) return;
    setExpandedParents((prev) => {
      const next = new Set(prev);
      for (const id of parentsToExpand) next.add(id);
      persistSet(LS_EXPANDED_PARENTS_KEY, next);
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- run once after initial load
  }, [loading, tasks]);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [activeDragType, setActiveDragType] = useState<string | null>(null);
  // Position-based drop intent (replaces the old dwell-to-nest timer): while a task
  // is dragged OVER another task card, the pointer's horizontal position decides the
  // intent and we highlight the target accordingly —
  //   • cursor in the LEFT ~2/3 of the card → `groupTargetId` lit ("join its group")
  //   • cursor in the RIGHT ~1/3 indent zone → `nestTargetId` lit ("become subtask",
  //     Main list only; Pin tiers have no subtasks so they always read as group)
  // Only one is ever set at a time. A ref mirrors the current over-target so rapid
  // onDragOver events that don't change the (target, intent) pair skip setState
  // (React #185 guard — dragOver must not churn SortableContext-affecting state).
  const [nestTargetId, setNestTargetId] = useState<string | null>(null);
  const [groupTargetId, setGroupTargetId] = useState<string | null>(null);
  // Pinned tiers: the folder chip the drag is aimed INTO (`into:<gid>:<tier>`, set
  // from dnd-kit's `over`, which is exact for this pointer-decided target).
  const [folderTargetId, setFolderTargetId] = useState<string | null>(null);
  // Collapse-on-drag bookkeeping: when a whole group is dragged, its member ids in the
  // frozen tier refs are collapsed to a single sentinel (= the chip's id) so the group
  // becomes ONE atomic sortable unit and the strategy pushes siblings aside / opens a
  // slot exactly like a task drag. We remember the sentinel id + the ordered members it
  // stands for (the folder's own cards and every subfolder's, pre-order) so drag
  // end/cancel can expand it back to the real member ids.
  const collapsedGroupRef = useRef<{ sentinel: string; gid: string; members: string[] } | null>(null);
  // ref holds `${overId}:${intent}` of the last applied highlight, to dedupe.
  const dropIntentRef = useRef<string | null>(null);
  // Remove the live-pointer listener if the panel unmounts mid-drag (prevents a
  // leaked window listener on route change during a drag).
  useEffect(() => () => { window.removeEventListener('pointermove', trackPointer); }, []);
  const [detailTarget, setDetailTarget] = useState<DetailTarget>(null);

  // Vertical splitter for list/detail ratio
  const { ratio: detailRatio, containerRef: splitterContainerRef, handleProps: splitterHandleProps, isResizing: splitterResizing } = useVerticalSplitter();
  // A fold keeps its clicked row in place; only the rows below it move.
  useFoldAnchor(splitterContainerRef);
  // GONE (deliberately): the PINNED-vs-list splitter and the four per-tier resize
  // handles. The stacked view is ONE scroller now, so a ratio between the two
  // regions and a maxHeight per tier both carved private scrollboxes out of it —
  // which is exactly what made a tier's cards unreachable without three nested
  // scrolls. `open-walnut-todo-pinned-ratio` and `open-walnut-focus-tier-height-*`
  // are left in storage untouched; nothing reads them.
  //
  // Recent keeps its handle — it is a capped feed, not a stacked tier (before it
  // was hard-capped at ~3 rows, RECENT_VISIBLE_MAX * 30, with no way to pull it
  // taller).
  // (RECENT_VISIBLE_MAX * 30) with no way to pull it taller.
  const recentResize = useResizableHeight('open-walnut-focus-tier-height-recent', { min: 60, max: 1200 });

  // ── Section-tab view resolution ──
  // Search defaults to the All view, where every match lands in ONE flat ranked
  // list (a pinned hit carries its tier as a pill; the tier regions step aside),
  // so the best hit is first no matter where it lives. Tabs stay usable during a
  // search via the ephemeral
  // `searchSection` override; the persisted tab is untouched, so clearing the query
  // restores the pre-search view. Recent is the exception: a search typed there narrows the
  // Recent list itself (finding what was opened is what the tab is for).
  isSearchModeRef.current = isSearchMode;
  const rawSection: TodoSection = isSearchMode ? (searchSection ?? (activeSection === 'recent' ? 'recent' : 'all')) : jumpLive ? projectJumpSection(projectJump, activeSection) : activeSection;
  // The home Filter has no Pinned dimension (spec 3.2), so the view is the section.
  const effectiveSection: TodoSection = rawSection;

  activeSectionRef.current = effectiveSection;
  // Drop the ephemeral override when the query is cleared, so the next search
  // starts from the All default again.
  useEffect(() => {
    if (!isSearchMode && searchSection !== null) setSearchSection(null);
  }, [isSearchMode, searchSection]);
  const isAll = effectiveSection === 'all';
  // The Pinned view is the All view's tier stack without the project list: the tiers
  // keep their headings, folds and cross-tier drag, so everything that is "stacked"
  // behaviour keys off this, and only the list itself keys off `isAll`.
  const isPinnedView = effectiveSection === 'pinned';
  const isStacked = isAll || isPinnedView;
  /** True when `section` should be mounted: either we're in a stacked view that holds it or it IS the active tab. */
  const showSection = useLeanCallback(
    (section: TodoSection) => (isAll && section !== 'recent')
      || (isPinnedView && isTierSection(section))
      || effectiveSection === section,
    [isAll, isPinnedView, effectiveSection],
  );
  /** Within the active view, is this region folded? Only a stacked view honors
   *  chevrons — and a live search ignores them entirely (a hit hidden inside a
   *  folded region would read as "search found nothing"). The persisted collapse
   *  state is untouched; clearing the query folds things back. */
  const isFolded = useLeanCallback(
    (id: string) => isStacked && !isSearchMode && !jumpLive && collapsedSections.has(id),
    [isStacked, isSearchMode, jumpLive, collapsedSections],
  );
  /** Chevron direction — must track the CONTENT (isFolded), not the raw collapsed
   *  set, or a search's force-expand would show open regions with "collapsed" arrows. */
  const chevronCollapsed = useLeanCallback(
    (id: string) => !isSearchMode && !jumpLive && collapsedSections.has(id),
    [isSearchMode, jumpLive, collapsedSections],
  );

  // Track previous focusedTaskId to detect new focus (not re-renders)
  const prevFocusedRef = useRef<string | undefined>(undefined);
  // Track whether the focused task was already handled (prevents re-running on unrelated tasks changes)
  const focusHandledRef = useRef(false);
  // Track previous focusNonce to detect re-focus on same task
  const prevNonceRef = useRef(focusNonce ?? 0);
  // The off-view note's button asks for the locate again on the tab it opened (its folds too).
  const [relocateTick, setRelocateTick] = useState(0);
  const prevRelocateRef = useRef(0);
  // True while a user-initiated locate (nonce bump) is waiting to be handled —
  // survives the task-not-loaded-yet retry. Page-load restores never set it.
  const pendingLocateRef = useRef(false);
  // A locate from outside the panel holds its task on screen while it moves (locate-hold.ts):
  // the held task and its last place, when the person last touched the panel, and the tick the
  // place watcher below bumps when the held task's place changed.
  const locateHoldRef = useRef<LocateHold | null>(null);
  const pendingHoldRef = useRef(false);
  const panelGestureAtRef = useRef(0);
  const [holdMoveTick, setHoldMoveTick] = useState(0);
  const prevHoldMoveTickRef = useRef(0);
  /** Where the panel draws a task, as a string (locatePlaceSig); published below the memos. */
  const placeSigRef = useRef<(t: Task) => string>(() => '');
  /** Opens every collapsed parent and folded folder above a task; published below the memos. */
  const revealAncestorsRef = useRef<(t: Task) => void>(() => {});
  const endLocateHold = useLeanCallback(() => {
    locateHoldRef.current = null;
    panelGestureAtRef.current = performance.now();
  }, []);
  // RAF handle for cancellation on unmount / new focus
  const scrollRafRef = useRef<number>(0);

  // When set, a useEffect watching `tasks` scrolls this task into view after
  // the next render. Used to preserve scroll position after reparent / move-up
  // triggers a refetch (otherwise the list jumps to top).
  const scrollAfterReparentRef = useRef<string | null>(null);

  // Pulse a card so a "locate" jump (e.g. session panel → task) is visible:
  // scrolling alone leaves the user unsure which card was the target, especially
  // when several pinned cards look alike. Re-triggers cleanly on repeat locates.
  const flashCard = useLeanCallback((el: Element) => {
    el.classList.remove('todo-card-locate-flash');
    void (el as HTMLElement).offsetWidth; // reflow so the animation restarts
    el.classList.add('todo-card-locate-flash');
    setTimeout(() => el.classList.remove('todo-card-locate-flash'), 1500);
  }, []);

  // Scroll to a task by ID inside .todo-panel-list.
  // Uses double-RAF + retry to wait for React commit + browser paint + layout settle
  // after state changes (expand/filter-clear, detail panel open).
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrollToTask = useLeanCallback((taskId: string) => {
    cancelAnimationFrame(scrollRafRef.current);
    clearTimeout(scrollTimerRef.current);
    scrollLog('focus-scroll-start', { taskId: taskId.substring(0, 12) });

    const doScroll = (flash = false) => {
      const listContainer = document.querySelector('.todo-panel-list');
      if (!listContainer) {
        scrollLog('focus-scroll-MISS', { reason: 'no-list-container' });
        return;
      }
      const el = listContainer.querySelector(`[data-task-id="${window.CSS.escape(taskId)}"]`)
        ?? listContainer.querySelector(`[data-fold-task-id="${window.CSS.escape(taskId)}"]`);
      if (!el) {
        scrollLog('focus-scroll-MISS', { reason: 'element-not-found', taskId: taskId.substring(0, 12) });
        return;
      }
      const scroller = listContainer.closest('.home-navigation-scroll.is-stacked') ?? listContainer;
      const elRect = el.getBoundingClientRect();
      const containerRect = scroller.getBoundingClientRect();
      // The stuck headings cover the scroller's top; the row's scroll margin says how much.
      const covered = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
      const outOfView = elRect.top < containerRect.top + covered || elRect.bottom > containerRect.bottom;
      if (outOfView) {
        const elTopInContainer = elRect.top - containerRect.top + scroller.scrollTop;
        markProgrammaticScroll(scroller);
        scroller.scrollTop = elTopInContainer - Math.max(containerRect.height / 3, covered);
        scrollLog('focus-scroll-done', { taskId, scrollTo: Math.round(scroller.scrollTop) });
      } else {
        scrollLog('focus-scroll-skip', { reason: 'already-visible', taskId: taskId.substring(0, 12) });
      }
      if (flash) flashCard(el);
    };

    // Phase 1: double-RAF (React commit + paint) — handles expand/filter DOM changes
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = requestAnimationFrame(() => {
        doScroll(true);
        // Phase 2: re-scroll after 150ms to handle layout shifts from the detail
        // panel opening (flex ratio change on .todo-panel-list). No CSS transition
        // is involved — the flex change is instant — but React may batch the
        // focusedTask state update (which controls the flex style) separately from
        // the focusedTaskId update that triggers this effect. 150ms is generous
        // enough to cover any batched re-renders on slow machines.
        scrollTimerRef.current = setTimeout(() => {
          scrollLog('focus-scroll-phase2', { taskId: taskId.substring(0, 12) });
          doScroll();
        }, 150);
      });
    });
  }, [flashCard]);

  /** scrollIntoView({block:'nearest'}) that also counts a card under the stuck headings, or under
   *  the list's bottom scroll padding, as out of view. The card's scroll margin is how much the headings cover; Chromium ignores it for a card
   *  that is already on screen, and would leave it hidden under them. */
  const revealBelowHeadings = useLeanCallback((el: Element) => {
    // A smooth scroll sends scroll events for its whole run (a held locate must not read them as the person's).
    // Marked with the card: the box scrolled below is one around it, and the last branch's
    // scrollIntoView moves only boxes around it.
    markProgrammaticScroll(el, SMOOTH_SCROLL_MS);
    const covered = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
    let scroller = el.parentElement;
    while (scroller && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) scroller = scroller.parentElement;
    const box = scroller?.getBoundingClientRect();
    const top = scroller && box ? el.getBoundingClientRect().top - box.top : covered;
    const under = scroller && box ? el.getBoundingClientRect().bottom - (box.bottom - (parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0)) : 0;
    if (scroller && top < covered) scroller.scrollBy({ top: top - covered, behavior: 'smooth' });
    else if (scroller && under > 0) scroller.scrollBy({ top: Math.min(under + 8, top - covered), behavior: 'smooth' });
    else el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, []);

  // Scroll a pinned task into view inside the top Pinned region (Focus/Satellite/custom tiers).
  // Separate from scrollToTask (which targets the lower .todo-panel-list) so the PIN region
  // jumps + highlights too — not just the list below. Double-RAF waits for tier re-render.
  const pinnedScrollRafRef = useRef<number>(0);
  const pinnedScrollTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrollToPinnedTask = useLeanCallback((taskId: string) => {
    cancelAnimationFrame(pinnedScrollRafRef.current);
    clearTimeout(pinnedScrollTimerRef.current);
    const tryScroll = () => {
      // The pinned tiers, or a status section's card (Watching, Needs you, Waiting, Completed).
      const sel = `[data-task-id="${window.CSS.escape(taskId)}"]`;
      const el = document.querySelector('.todo-pinned-wrapper')?.querySelector(sel)
        ?? document.querySelector(`.status-section-list ${sel}`)
        // A worker folded into its leader: its line in the leader's tree (WorkerFoldTree.tsx).
        ?? document.querySelector(`.status-section-list [data-fold-task-id="${window.CSS.escape(taskId)}"]`);
      // A card hidden by a folded project run (.tier-project-collapsed) or a collapsed
      // folder is still IN the DOM, so the query finds it while scrollIntoView and the
      // flash are both no-ops. getClientRects() is empty for display:none, so treat
      // that as not-found and let the 150ms retry pick the card up once the unfold
      // (see the focus effect) has committed.
      if (el && el.getClientRects().length > 0) { revealBelowHeadings(el); flashCard(el); return true; }
      return false;
    };
    pinnedScrollRafRef.current = requestAnimationFrame(() => {
      pinnedScrollRafRef.current = requestAnimationFrame(() => {
        // Retry at 150ms: expanding a collapsed pinned section/tier (see focus
        // effect) mounts the card one render later, so the first double-RAF may
        // fire before it exists in the DOM.
        if (!tryScroll()) pinnedScrollTimerRef.current = setTimeout(tryScroll, 150);
      });
    });
  }, [flashCard, revealBelowHeadings]);

  // Cleanup RAF + timer on unmount
  useEffect(() => {
    return () => { cancelAnimationFrame(scrollRafRef.current); clearTimeout(scrollTimerRef.current); cancelAnimationFrame(pinnedScrollRafRef.current); clearTimeout(pinnedScrollTimerRef.current); };
  }, []);

  // Scroll the just-moved task back into view after reparent / move-up causes
  // the tasks array to refresh. Watches `tasks` so it fires after the refetch
  // completes and React has re-rendered the new positions.
  useEffect(() => {
    const taskId = scrollAfterReparentRef.current;
    if (!taskId) return;
    scrollAfterReparentRef.current = null;
    scrollToTask(taskId);
  }, [tasks, scrollToTask]);

  // A task opened from outside that the tab the user is on does not draw: the note that says so.
  // Set only once the row is still not drawn after the folds the locate opened have rendered.
  const [offView, setOffView] = useState<{ taskId: string; from: TodoSection; target: TodoSection } | null>(null);
  const noteOffView = useLeanCallback((taskId: string, from: TodoSection, target: TodoSection) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!rowShownInPanel(taskId)) setOffView({ taskId, from, target });
    }));
  }, []);

  // Expand groups and scroll to the task when focusedTaskId changes (never the tab: noteOffView)
  useEffect(() => {
    if (!focusedTaskId) {
      prevFocusedRef.current = focusedTaskId;
      focusHandledRef.current = false;
      locateHoldRef.current = null;
      clearFocusOverride();
      return;
    }
    const isNewFocus = focusedTaskId !== prevFocusedRef.current;
    const nonceChanged = (focusNonce ?? 0) !== prevNonceRef.current || relocateTick !== prevRelocateRef.current;
    prevNonceRef.current = focusNonce ?? 0;
    prevRelocateRef.current = relocateTick;
    // The held task moved (the place watcher below): show it again where it is drawn now.
    const holdMoved = holdMoveTick !== prevHoldMoveTickRef.current;
    prevHoldMoveTickRef.current = holdMoveTick;
    if (locateHoldRef.current && locateHoldRef.current.id !== focusedTaskId) locateHoldRef.current = null;
    const followMove = holdMoved && locateHoldRef.current?.id === focusedTaskId;
    if (!isNewFocus && !nonceChanged && !followMove && focusHandledRef.current) return; // already handled
    prevFocusedRef.current = focusedTaskId;

    // Only an explicit user locate action (task click, dock activate, session
    // click, quick-add) bumps focusNonce. A page-load restore (sessionStorage /
    // URL param) re-fires this effect with the nonce unchanged — it must NOT
    // switch tabs or un-collapse sections the user collapsed, or every refresh
    // would re-expand (and re-persist) them. The ref survives the task-not-in-
    // list-yet retry, where the effect re-runs with the nonce already consumed.
    if (nonceChanged || followMove) {
      pendingLocateRef.current = true;
      // Decided now, not when the task arrives: a locate asked from outside the panel holds its
      // task even when the task reaches this list seconds later.
      pendingHoldRef.current = followMove || !fromPanelGesture(performance.now(), panelGestureAtRef.current);
    }
    // A page-load restore (a new focus with no nonce) never holds: the person's folds stay.
    if (isNewFocus && !nonceChanged) locateHoldRef.current = null;

    const task = tasks.find((t) => t.id === focusedTaskId);
    if (!task) {
      scrollLog('focus-effect-SKIP', { taskId: focusedTaskId.substring(0, 12), reason: 'task-not-in-list' });
      return; // task not yet in list (e.g. waiting for WebSocket) — will retry when tasks update
    }
    focusHandledRef.current = true;
    const isUserLocate = pendingLocateRef.current;
    pendingLocateRef.current = false;
    focusLocateRef.current = { id: focusedTaskId, locate: isUserLocate };
    // A phone opens the row as a layer: the list keeps the place the thumb left (N2-01).
    if (phoneOpenKeepsList(focusScope)) { locateHoldRef.current = null; return; }
    // A locate asked from outside the panel holds its task on screen while it moves; one asked
    // by a click in the panel does not (the row was in view, and the person steers from there).
    let searchCleared = false;
    if (isUserLocate) {
      locateHoldRef.current = pendingHoldRef.current ? { id: focusedTaskId, sig: placeSigRef.current(task) } : null;
      pendingHoldRef.current = false;
      // An external task link must reveal its row, not leave it behind the previous search.
      if (searchQuery.trim() && focusScope === 'locate') {
        clearSearch();
        setSearchReset((version) => version + 1);
        searchCleared = true;
      }
    }
    // 'pinned' scope (tier quick-adds): the new card is already visible in its tier —
    // scroll the Pinned region only. Switching the TASKS tab to the capture project
    // filtered the list below down to ~1 task and read as data loss.
    const pinnedOnly = focusScope === 'pinned';
    scrollLog('focus-effect-run', { taskId: focusedTaskId.substring(0, 12), isNewFocus, proj: task.project, scope: focusScope ?? 'all' });

    // `proj` is the GROUP key ('' = Inbox). A Project chip that excludes it is
    // never switched away: the focus override below keeps the task on screen and
    // names the chip that hides it (spec 5.12).
    const proj = projectGroupKey(task.project);
    // A row the panel already draws (a click on it, a link to a row on screen) needs no fold
    // opened: the person's folds stay as they left them, and nothing above the row grows under
    // the pointer (opening a completed task must not unfold its folded project run in Pinned, which
    // would push the list down). Only a row nothing draws is revealed,
    // and only in the place that draws it (locate-fold-writes.test.ts).
    // A row the search results draw is no proof: the search clears just above, and the list it
    // goes back to may hold the row under a fold (without a reveal, a subtask opened from a details
    // popup over a search would land on a list with nothing selected on screen).
    const reveal = isUserLocate && (searchCleared || !rowShownInPanel(focusedTaskId));
    // A task a status section (or a project fold) draws is on screen there: it opens for a locate.
    const drawnInSection = revealInSectionRef.current(task, reveal);
    // A flat status section draws the row on its own: no list project, parent or folder holds it.
    const inStatusSection = drawnInSection === 'section';
    if (reveal && !pinnedOnly && !inStatusSection) {
      setRevealedProjects(prev => prev.has(proj) ? prev : new Set(prev).add(proj));
    }
    // Every collapsed parent above it (a grandchild hides under any collapsed ancestor, not
    // only its parent; temporary, not persisted) and every folder fold holding it or them.
    if (reveal && !inStatusSection) revealAncestorsRef.current(task);

    // Focus override: instead of clearing filters, temporarily inject the task
    // into the filtered list. It fades out when focus moves away. The SAME board
    // predicate the list uses (read via a ref: this effect's deps deliberately
    // don't include filter state), so "would the list hide this?" cannot drift.
    const wouldBeHidden = !drawnInSection && !passesBoardRef.current(task);
    // A row the list draws (not pinned, no section holds it) hides when the whole list is folded
    // under its Tasks heading in the stacked view: open it, as the tier block below opens a tier.
    if (reveal && !pinnedOnly && !drawnInSection && !pinnedTaskIds?.has(focusedTaskId) && collapsedSections.has('tasks')) {
      setCollapsedSections((prev) => {
        if (!prev.has('tasks')) return prev;
        const next = new Set(prev);
        next.delete('tasks');
        persistSet(LS_COLLAPSED_SECTIONS_KEY, next);
        return next;
      });
    }
    // 5.11: a task just created (a tier quick-add, Save as task) that the chips
    // hide keeps the override too, so it stays on screen with its pill.
    // 'created' = the draft's Save as task (F07): its task gets the pill too.
    const keepCreated = wouldBeHidden && (pinnedOnly || focusScope === 'created') && isJustCreated(task.created_at);

    if (wouldBeHidden && (!pinnedOnly || keepCreated)) {
      // Cancel any in-progress fade-out from a previous override
      if (fadingTimerRef.current) { fadingTimerRef.current(); fadingTimerRef.current = null; }
      fadingOverrideRef.current = null;
      focusOverrideRef.current = focusedTaskId;
      createdOverrideRef.current = keepCreated ? focusedTaskId : null;
      setOverrideTick(n => n + 1);
    } else if (focusOverrideRef.current) {
      // Task is visible normally — clear stale override
      focusOverrideRef.current = null;
      setOverrideTick(n => n + 1);
    }

    // If the focused task is pinned, expand the Pinned section AND its tier subgroup
    // before scrolling — a collapsed section/tier keeps the card out of the DOM, so
    // scrollToPinnedTask would silently find nothing and never jump there.
    // User-locate only: the refresh restore path must respect collapsed state.
    if (isUserLocate && pinnedTaskIds?.has(focusedTaskId)) {
      // A tier's project runs FOLD (rows kept in the DOM, display:none) instead of
      // unmounting, so a folded run is the third way the card can be unreachable, and
      // the silent one, because the query above still finds the node. Unfold it.
      // Runs on the pinnedOnly path too (the block at the top of this effect that
      // unfolds projects is gated on !pinnedOnly, which is exactly the tier quick-add
      // case); expanding only touches the fold, never the tab, so the "pinnedOnly must
      // not switch tabs" rule stays intact. Only the task's own tier opens (below).
      let tierKey = focusTaskIds?.has(focusedTaskId) ? 'focus' : 'satellite';
      if (tierKey === 'satellite' && customTierIds) {
        for (const [tid, ids] of Object.entries(customTierIds)) {
          if (ids.has(focusedTaskId)) { tierKey = tid; break; }
        }
      }
      // Its tier and run open only when the tier draws the row (or will: the focus override puts a
      // hidden row back in it, and a tier quick-add's new card is there): a completed pin is drawn
      // in Completed, never in its tier, and opening the tier showed nothing but moved the list.
      const tierShowsIt = pinnedOnly || wouldBeHidden || tierDrawsRef.current(focusedTaskId, tierKey);
      if (reveal && tierShowsIt) expandProject(proj, { tier: tierKey });
      if (reveal && tierShowsIt && (collapsedSections.has('pinned') || collapsedSections.has(tierKey))) {
        setCollapsedSections((prev) => {
          const next = new Set(prev);
          next.delete('pinned');
          next.delete(tierKey);
          persistSet(LS_COLLAPSED_SECTIONS_KEY, next);
          return next;
        });
      }
      // Section tabs make "unmounted" a second way the target can be missing: a locate into
      // Satellite while the Focus tab is showing would scroll to nothing. The panel never changes
      // the tab by itself, so a locate leaves the user in the group they are in and going to All
      // stays their choice: the stacked view, Pinned, the Tasks list
      // and the task's own tier tab show it; any other tab keeps the user where they are and
      // says where the task is, with a button to go there (its tier's tab when the bar has
      // it, else All, which shows every tier and the list).
      const cur = activeSectionRef.current;
      const shows = cur === 'all' || cur === 'pinned' || cur === 'tasks' || cur === tierKey;
      if (!shows && !(focusScope !== 'locate' && rowShownInPanel(focusedTaskId))) {
        const bar = tabBarRef.current;
        noteOffView(focusedTaskId, cur, bar.shown && !bar.hidden.includes(tierKey) ? tierKey : 'all');
      }
    } else if (isUserLocate && !pinnedOnly && activeSectionRef.current !== 'all' && activeSectionRef.current !== 'tasks'
      && !(focusScope !== 'locate' && rowShownInPanel(focusedTaskId))) {
      // A task in no tier only shows in the list, and All is the view with the list in it.
      noteOffView(focusedTaskId, activeSectionRef.current, 'all');
    }

    // Scroll to the focused task after state changes (expand/filter) have flushed to DOM.
    // scrollToTask uses double-RAF + retry to wait for React commit + browser paint.
    // pinned scope skips the main-list scroll — the tab wasn't switched, so the task
    // may not even be in the list below; only the Pinned region jump applies.
    if (!pinnedOnly || keepCreated) scrollToTask(focusedTaskId);
    // Also jump the top Pinned region (no-op if the task isn't pinned — the DOM
    // query simply finds nothing). Keeps the PIN row in sync with the list below.
    scrollToPinnedTask(focusedTaskId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedTaskId, focusNonce, tasks, favorites, holdMoveTick, relocateTick]);

  // Auto-expand parent when a child task is created (via WS event)
  // Persist to localStorage so expansion survives page refresh (fork subtask bug fix)
  const taskStore = useTaskStoreActions();
  useEvent('task:created', (data) => {
    const { task } = data as { task: { id: string; parent_task_id?: string } };
    if (!task?.parent_task_id || task.parent_task_id === task.id) return;
    // From every row the store holds: the list drawn here is held while Home is away
    // (TasksHeldWhileAway) and, like the store's rows on screen, while he types
    // (useHeldWhileTyping.ts), and a parent made meanwhile is in neither: its child then sat under
    // a closed parent (review r1). Else resolve the full parent ID (it may be a prefix).
    const stored = taskStore?.storedTasks() ?? tasks;
    const parentTask = stored.find((t) => t.id === task.parent_task_id) ?? matchParentRef(stored, task) ?? matchParentRef(tasks, task);
    if (parentTask) {
      setExpandedParents((prev) => {
        if (prev.has(parentTask.id)) return prev;
        const next = new Set(prev);
        next.add(parentTask.id);
        persistSet(LS_EXPANDED_PARENTS_KEY, next);
        return next;
      });
    }
  });

  // ── Completion grace period (3s "done, then vanish") ──
  // Declared BEFORE every task-visibility memo below (pinned tiers, Recent, the main
  // list): each of those filters drops done tasks, so they ALL must consult the grace
  // window or a completed task disappears instantly in that surface.
  //
  // The window is SHARED, not per-task: completing another task while earlier ones
  // are still in grace pushes ONE deadline forward (latest completion + GRACE_MS) and
  // the whole in-grace batch exits together at that deadline. Per-task timers made
  // rows vanish one by one under the user's cursor while they were still checking off
  // the rest of the list. Timeline per batch: rows sit still (green tint) until
  // deadline − 600ms, fade out over 450ms, then unmount together at the deadline
  // (150ms slack so the exit animation finishes BEFORE the rows unmount — otherwise
  // the removal still reads as a pop).
  const GRACE_MS = EXIT_GRACE_MS;
  const EXIT_ANIM_MS = 450;
  const EXIT_SLACK_MS = 150;
  // When this render ran: the batch effect below compares against it to catch a
  // window that was open while the memos ran but closed before the effect did.
  const graceRenderAt = Date.now();
  const recentlyCompletedRef = useRef<Set<string>>(new Set());
  // A task just set to Waiting leaves the list the same way (it is hidden by
  // default): same batch deadline, same fade, keyed on phase_changed_at the way
  // completion is keyed on completed_at. Shares the timers below.
  const recentlyParkedRef = useRef<Set<string>>(new Set());
  // What this page has drawn (exit-grace.ts): only a task it drew open, or not parked, has a grace
  // when it leaves. One already done or parked when the page first had it is drawn where it
  // belongs at once (2026-12-18: a task parked just before the page opened was held as Working in
  // its tier, so the first All view counted Waiting short). Noted by the batch effect below.
  const drawnRef = useRef(newDrawnStates());
  const graceDeadlineRef = useRef(0);
  // The way to drop the batch's two steps (the fade, then the rows' leaving: grace-fade.ts). Due
  // while he types, both wait for his typing to end, as the rest of the list does, and the rows
  // leave only once the fade has played.
  const graceTimersRef = useRef<(() => void) | null>(null);
  const [recentTick, setRecentTick] = useState(0);
  // True only during the batch's final fade window — gates the exit-animation class
  // so a held row doesn't start (and finish) its CSS exit long before the shared
  // deadline when a later completion extended it.
  const [graceExiting, setGraceExiting] = useState(false);

  /** True while `completed_at` is inside the grace window. Checked INLINE during
   *  render (not only via recentlyCompletedRef): the ref is populated by an effect
   *  AFTER the completion render commits, so without this the optimistic-complete
   *  render would hide the row for one frame (or forever — the memos don't re-run on
   *  ref writes). completed_at-based, so it needs no state at all. */
  const isInCompletionGrace = useLeanCallback((t: Task): boolean => inCompletionGrace(t, drawnRef.current, Date.now()), []);

  /** A done task is still rendered while it's inside the grace window. */
  const keepWhileCompleting = useLeanCallback(
    (t: Task): boolean => recentlyCompletedRef.current.has(t.id) || isInCompletionGrace(t),
    [isInCompletionGrace],
  );

  /** The Waiting twin: a task whose phase_changed_at is inside the window (the
   *  optimistic write stamps it, the server echo carries its own), or one the
   *  batch effect already holds. Only a WAITING task ever qualifies. */
  const isInParkingGrace = useLeanCallback((t: Task): boolean => inParkingGrace(t, drawnRef.current, Date.now()), []);
  const keepWhileParking = useLeanCallback(
    (t: Task): boolean => t.phase === 'WAITING' && (recentlyParkedRef.current.has(t.id) || isInParkingGrace(t)),
    [isInParkingGrace],
  );

  /** (Re)arm the two shared batch timers against the current deadline. Called on
   *  every deadline extension — a batch mid-fade snaps back to fully visible and
   *  holds again, which is exactly the "wait for the latest one" contract. */
  const armGraceTimers = useLeanCallback(() => {
    graceTimersRef.current?.();
    setGraceExiting(false);
    graceTimersRef.current = fadeThenLeave(graceDeadlineRef.current - Date.now(), EXIT_ANIM_MS + EXIT_SLACK_MS, () => {
      setGraceExiting(true);
    }, () => {
      recentlyCompletedRef.current.clear();
      recentlyParkedRef.current.clear();
      graceDeadlineRef.current = 0;
      graceTimersRef.current = null;
      setGraceExiting(false);
      setRecentTick((n) => n + 1);
    });
  }, []);

  useEffect(() => {
    let extended = false;
    // A window that closed between the render and this effect: the render's memos
    // drew the task inline (isIn*Grace) and no timer is armed to redraw it, so it
    // stayed on the board. A heavy first mount makes that gap a second or more
    // (a task parked just before the page loaded stuck in its Focus tier).
    let closedSinceRender = false;
    const now = Date.now();
    for (const task of tasks) {
      // A row already held whose server echo stamps it later than the optimistic write
      // did moves the batch's deadline to that stamp: else the clear runs while the row
      // still reads as inside its window (isIn*Grace), and nothing redraws it after
      // (2026-10-31: a parked card stayed under Working until another task changed).
      if (task.status === 'done' && task.completed_at && recentlyCompletedRef.current.has(task.id)) {
        const until = new Date(task.completed_at).getTime() + GRACE_MS;
        if (until > graceDeadlineRef.current && until - Date.now() < GRACE_MS * 2) { graceDeadlineRef.current = until; extended = true; }
      }
      // Only a task this page drew open joins the batch (exit-grace.ts): one done when the page first had it has nothing to fade.
      if (task.status === 'done' && task.completed_at && !recentlyCompletedRef.current.has(task.id)) {
        const completedAt = new Date(task.completed_at).getTime();
        if (inCompletionGrace(task, drawnRef.current, now)) {
          recentlyCompletedRef.current.add(task.id);
          // ONE shared deadline for the whole batch: latest completion + GRACE_MS.
          graceDeadlineRef.current = Math.max(graceDeadlineRef.current, completedAt + GRACE_MS);
          extended = true;
        } else if (drawnRef.current.open.has(task.id) && graceClosedSince(completedAt, graceRenderAt, now)) closedSinceRender = true;
      }
      // A task just parked joins the same batch (it is about to leave the list too): only one this page drew before it was parked.
      if (task.phase === 'WAITING' && task.phase_changed_at) {
        const parkedAt = new Date(task.phase_changed_at).getTime();
        if (recentlyParkedRef.current.has(task.id)) {
          const until = parkedAt + GRACE_MS;
          if (until > graceDeadlineRef.current && until - now < GRACE_MS * 2) { graceDeadlineRef.current = until; extended = true; }
        } else if (inParkingGrace(task, drawnRef.current, now)) {
          recentlyParkedRef.current.add(task.id);
          graceDeadlineRef.current = Math.max(graceDeadlineRef.current, parkedAt + GRACE_MS);
          extended = true;
        } else if (drawnRef.current.unparked.has(task.id) && graceClosedSince(parkedAt, graceRenderAt, now)) closedSinceRender = true;
      }
    }
    // Reopened tasks leave the batch immediately (they're visible again anyway).
    let removed = false;
    for (const taskId of recentlyCompletedRef.current) {
      const task = tasks.find((t) => t.id === taskId);
      if (!task || task.status !== 'done') {
        recentlyCompletedRef.current.delete(taskId);
        removed = true;
      }
    }
    for (const taskId of recentlyParkedRef.current) {
      const task = tasks.find((t) => t.id === taskId);
      if (!task || task.phase !== 'WAITING') {
        recentlyParkedRef.current.delete(taskId);
        removed = true;
      }
    }
    if (extended) armGraceTimers();
    else if (removed && recentlyCompletedRef.current.size === 0 && recentlyParkedRef.current.size === 0) {
      // Batch emptied by reopens — disarm so the stale timers don't flash graceExiting.
      graceTimersRef.current?.();
      graceTimersRef.current = null;
      graceDeadlineRef.current = 0;
      setGraceExiting(false);
    }
    // What this commit drew, for the next change's grace (exit-grace.ts).
    noteDrawnStates(drawnRef.current, tasks);
    // Trigger re-render so the filters re-run with the new grace entries
    if (extended || removed || closedSinceRender) setRecentTick((n) => n + 1);
    // graceRenderAt is this render's own clock reading; the effect runs once per tasks change.
  }, [tasks, armGraceTimers]);

  // Cleanup shared timers on unmount
  useEffect(() => () => { graceTimersRef.current?.(); }, []);

  // ── Sticky pin membership during the grace window ──
  // HISTORICAL SHIM, now a fallback: completing a task used to AUTO-UNPIN it
  // server-side and getPinnedTasks() filtered done tasks, so the card was
  // yanked out of the tier dataset before the grace filters ever saw it. Both
  // behaviors were removed 2026-08-26 (completed pins now stay in their tier),
  // so on a current server this snapshot is a no-op. It stays as cover for the
  // transition (stale replicas / older servers still emitting the unpin).
  const lastPinStateRef = useRef<Map<string, { pinned: boolean; tier: string }>>(new Map());
  useEffect(() => {
    for (const t of tasks) {
      // Snapshot only while OPEN — once done, the entry must stay frozen at its
      // pre-completion value (the server has already dropped it from the sets).
      if (t.status !== 'done' && t.phase !== 'COMPLETE') {
        let tier = 'satellite';
        if (focusTaskIds?.has(t.id)) tier = 'focus';
        else if (customTierIds) {
          for (const [tid, ids] of Object.entries(customTierIds)) {
            if (ids.has(t.id)) { tier = tid; break; }
          }
        }
        lastPinStateRef.current.set(t.id, {
          pinned: pinnedTaskIds?.has(t.id) ?? false,
          tier,
        });
      }
    }
  }, [tasks, pinnedTaskIds, focusTaskIds, customTierIds]);

  // Active pinned-drag id — declared BEFORE every pinned render-model memo below so
  // they can freeze on it (useFrozenWhile) while a drag is live.
  const [activeDragPinnedId, setActiveDragPinnedId] = useState<string | null>(null);
  const isPinnedDragActive = activeDragPinnedId !== null;
  // The All view mounts empty tiers only while a pinned drag is live, so the rows
  // above the dragged card grow at the gesture's start and shrink at its end. The
  // list scrolls by the same amount so the anchor stays under the pointer.
  const scrollAnchorRef = useRef<{ selector: string; top: number } | null>(null);
  const holdScrollAnchor = useLeanCallback((selector: string) => {
    const el = document.querySelector(selector);
    scrollAnchorRef.current = el ? { selector, top: anchorTop(el) } : null;
  }, []);
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor) return;
    scrollAnchorRef.current = null;
    const el = document.querySelector(anchor.selector);
    const scroller = el?.closest('.home-navigation-scroll');
    if (!el || !scroller) return;
    const delta = anchorTop(el) - anchor.top;
    if (Math.abs(delta) >= 1) { markProgrammaticScroll(scroller); scroller.scrollTop += delta; }
  }, [activeDragPinnedId]);
  // The tier REGISTRY freezes too: a cross-client tier create/delete mid-drag
  // (config:changed{focus_tiers} → refetch) would otherwise swap DROP_ZONE_TIERS,
  // unmount a TierNavigationGroup's SortableContext inside the active DndContext,
  // and desync dragEnd's snapshot (snap.tiers has no entry for a tier born
  // mid-drag) — the same churn class useFrozenWhile exists to stop.
  const customTiers = useFrozenWhile(customTiersLive, isPinnedDragActive);

  /** Pinned-membership set widened to include tasks still inside the grace window. */
  const pinnedIdsWithGrace = useMemo(() => {
    const out = new Set(pinnedTaskIds ?? []);
    for (const t of tasks) {
      if (keepWhileCompleting(t) && lastPinStateRef.current.get(t.id)?.pinned) out.add(t.id);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recentTick re-runs when a grace window opens/closes
  }, [tasks, keepWhileCompleting, pinnedTaskIds, recentTick]);

  // ONE pass over tasks collecting every tier's in-grace ids — this feeds all
  // 2+N tier sets below. The per-tier variant used to rescan the full task list
  // per tier (O(tasks × tiers)); with custom tiers that multiplied the panel's
  // hottest recompute path by the registry size.
  const graceAdditions = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const t of tasks) {
      if (!keepWhileCompleting(t)) continue;
      const st = lastPinStateRef.current.get(t.id);
      if (!st?.pinned) continue;
      const arr = map.get(st.tier);
      if (arr) arr.push(t.id); else map.set(st.tier, [t.id]);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recentTick re-runs when a grace window opens/closes
  }, [tasks, keepWhileCompleting, recentTick]);

  /** Per-tier membership set widened to include tasks still inside the grace window.
   *  Grace is empty almost always — the fast path returns `live` unchanged (stable
   *  identity, no allocation; callers treat these sets as read-only). */
  const tierGraceUnion = useLeanCallback((live: Set<string> | undefined, tierKey: string): Set<string> => {
    const extra = graceAdditions.get(tierKey);
    if (!extra || extra.length === 0) return live ?? EMPTY_ID_SET;
    const out = new Set(live ?? []);
    for (const id of extra) out.add(id);
    return out;
  }, [graceAdditions]);

  const focusIdsWithGrace = useMemo(() => tierGraceUnion(focusTaskIds, 'focus'), [tierGraceUnion, focusTaskIds, recentTick]);
  // Custom tiers: one grace-widened membership set per registered tier id.
  const customIdsWithGrace = useMemo(() => {
    const map: Record<string, Set<string>> = {};
    for (const def of customTiers ?? []) {
      map[def.id] = tierGraceUnion(customTierIds?.[def.id], def.id);
    }
    return map;
  }, [tierGraceUnion, customTiers, customTierIds, recentTick]);
  // Union of every custom tier's members — the satellite bucket excludes these.
  const customMemberIds = useMemo(() => {
    const s = new Set<string>();
    for (const ids of Object.values(customIdsWithGrace)) for (const id of ids) s.add(id);
    return s;
  }, [customIdsWithGrace]);

  // Resolve pinned task IDs to Task objects for the pinned section
  // Filter out completed tasks (status=done or phase=COMPLETE) for display, and
  // members of a HIDDEN group — hiding collapses the whole cluster out of the Focus
  // area (membership untouched; unhide via a member's kebab / the /tasks page). This
  // single filter propagates to every tier + clustering + drag for free.
  // FROZEN during a pinned drag: external churn must not add/remove/replace pinned
  // Task objects mid-drag (cards would remount → dnd-kit useRect loop → React #185).
  // Completed pins keep their MEMBERSHIP (completion no longer unpins,
  // 2026-08-26) but the tier only DISPLAYS them during search: a query match
  // in Focus/Satellite must surface even when the task is done, while the
  // everyday tier view stays clutter-free (grace still covers the completion
  // animation there).
  // A Waiting pin keeps its tier but is not DRAWN there by default either (the
  // same rule as the list: hiddenAsWaiting, plus the parking grace so a card set
  // to Waiting from its menu fades out instead of popping).
  // "Show completed" reveals a tier's done pins in the tier itself, so the
  // footer's per-view completed count on a tier tab has something to show.
  const pinnedTasksLive = useMemo(() => {
    if (pinnedIdsWithGrace.size === 0) return [];
    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    // The task shown past the chips (a locate, 5.12) keeps its card in its tier whatever its state,
    // when a chip really hides it there (the rule its tier's folds read): the Waiting or Completed
    // fold that would draw it is then one the chips hide too. One no chip hides stays in its fold.
    const overrideIds = new Set([focusOverrideRef.current, fadingOverrideRef.current].filter(Boolean));
    const keptPastChips = (t: Task) => overrideIds.has(t.id)
      && !passesChips(t, filterEvalCtx, viewRuleOptions(filterEvalCtx, statusOnSections ? 'sections' : 'board'));
    return [...pinnedIdsWithGrace]
      .map((id) => taskMap.get(id))
      .filter((t): t is Task => !!t
        && (keptPastChips(t) || ((isSearchMode
          || showCompleted
          || (t.status !== 'done' && t.phase !== 'COMPLETE')
          || keepWhileCompleting(t))
        && (isSearchMode || !hiddenAsWaiting(t) || keepWhileParking(t))))
        && !(t.group_id && hiddenGroups?.has(t.group_id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focusOverrideRef/fadingOverrideRef read via _overrideTick
  }, [tasks, pinnedIdsWithGrace, hiddenGroups, showCompleted, keepWhileCompleting, hiddenAsWaiting, keepWhileParking, recentTick, isSearchMode, _overrideTick, filterEvalCtx, statusOnSections]);
  const pinnedTasks = useFrozenWhile(pinnedTasksLive, isPinnedDragActive);

  // Hidden groups that HAVE pinned members — these were collapsed out of the tiers
  // above, so we surface them as a compact "hidden" strip at the bottom of the Pinned
  // section with an unhide affordance. Without this the user has no in-Focus way to
  // bring a hidden group back (its cards vanish from every tier). Each entry carries
  // the group's label + live member count (for the chip text).
  // FROZEN during a pinned drag (renders chips inside the pinned DndContext and
  // gates its mount condition — see useFrozenWhile).
  const hiddenPinnedGroupsLive = useMemo(() => {
    if (!pinnedTaskIds || pinnedTaskIds.size === 0 || !hiddenGroups || hiddenGroups.size === 0) return [];
    const counts = new Map<string, number>();
    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    for (const id of pinnedTaskIds) {
      const t = taskMap.get(id);
      if (!t || t.status === 'done' || t.phase === 'COMPLETE') continue;
      if (t.group_id && hiddenGroups.has(t.group_id)) {
        counts.set(t.group_id, (counts.get(t.group_id) ?? 0) + 1);
      }
    }
    return [...counts.entries()].map(([groupId, count]) => ({
      groupId,
      count,
      label: taskGroups?.[groupId] ?? 'Hidden group',
    }));
  }, [tasks, pinnedTaskIds, hiddenGroups, taskGroups]);
  const hiddenPinnedGroups = useFrozenWhile(hiddenPinnedGroupsLive, isPinnedDragActive);

  // Split pinned into Focus / Satellite / custom tiers
  const focusTasksLocal = useMemo(() => {
    if (focusIdsWithGrace.size === 0) return [];
    return pinnedTasks.filter((t) => focusIdsWithGrace.has(t.id));
  }, [pinnedTasks, focusIdsWithGrace]);

  // Satellite = the default bucket: not focus, not in any custom tier (a pin stored in the
  // retired Parked tier included).
  const satelliteTasksLocal = useMemo(() =>
    pinnedTasks.filter((t) => !focusIdsWithGrace.has(t.id) && !customMemberIds.has(t.id)),
  [pinnedTasks, focusIdsWithGrace, customMemberIds]);

  // Per custom tier: registry order defines section order; membership from grace sets.
  const customTasksLocal = useMemo(() => {
    const map: Record<string, Task[]> = {};
    for (const def of customTiers ?? []) {
      const ids = customIdsWithGrace[def.id];
      map[def.id] = ids && ids.size > 0 ? pinnedTasks.filter((t) => ids.has(t.id)) : [];
    }
    return map;
  }, [pinnedTasks, customTiers, customIdsWithGrace]);

  // Helper: resolve a task's current tier
  const getTier = useLeanCallback((taskId: string): FocusTier | undefined => {
    if (!pinnedIdsWithGrace.has(taskId)) return undefined;
    if (focusIdsWithGrace.has(taskId)) return 'focus';
    for (const [tid, ids] of Object.entries(customIdsWithGrace)) {
      if (ids.has(taskId)) return tid;
    }
    return 'satellite';
  }, [pinnedIdsWithGrace, focusIdsWithGrace, customIdsWithGrace]);

  // Recent: the tasks the person opened lately, newest open first, in ONE flat list
  // with no sections (useRecentOpenedTasks). Every
  // state shows, a completed or parked one too: it is what they looked at, and the list is
  // for finding it again. Pinned ones show here too (a tier dot; not draggable, already
  // placed). FROZEN during a pinned drag: it shares the pinned DndContext, and an open
  // landing mid-drag would move or remount cards and feed the useRect #185 loop.
  const recentOpened = useRecentOpenedTasks(tasks, loading, effectiveSection === 'recent');
  const recentTasksLive = recentOpened.tasks;
  const recentTasks = useFrozenWhile(recentTasksLive, isPinnedDragActive);

  // Stable sensor config — inline objects in useSensor destabilize dnd-kit's internal
  // memoization (Object.values({distance:5}) produces new ref each render → sensors
  // re-register on every render → cascading re-renders during drag-end transition).
  const pointerConstraint = useRef({ distance: 5 }).current;
  const pointerOpts = useMemo(() => ({ activationConstraint: pointerConstraint }), [pointerConstraint]);
  const keyboardOpts = useMemo(() => ({ coordinateGetter: sortableKeyboardCoordinates }), []);

  // Keep pointerdown guards on nested controls while leaving touch gestures to scrolling.
  const sensors = useSensors(
    useSensor(TaskPointerSensor, pointerOpts),
    useSensor(KeyboardSensor, keyboardOpts),
  );

  // Sensors for pinned section DnD (separate from main task DnD)
  const pinnedSensors = useSensors(
    useSensor(TaskPointerSensor, pointerOpts),
    useSensor(KeyboardSensor, keyboardOpts),
  );
  // The pinned collision reads each tier's slot rules through a ref (set below, once the
  // task map and the folder tree exist), so its identity never changes mid-drag.
  const slotRulesRef = useRef<SlotRulesFor | null>(null);
  const pinnedCollision = useMemo(() => makePinnedCollision(slotRulesRef), []);

  const pinnedTaskIds_arr = useMemo(() => pinnedTasks.map((t) => t.id), [pinnedTasks]);

  // ── Live cross-container DnD ──
  // During drag, we maintain local overrides of tier arrays so items appear in the
  // target section in real-time. On drop we commit to the server; on cancel we revert.
  //
  // Four invariants prevent React error #185 (Maximum update depth exceeded):
  //  1. RAF-batch all setState in the drag hot path (bumpDragTick via requestAnimationFrame)
  //  2. Freeze tier refs at drag start to isolate from external task updates
  //  3. Never mutate SortableContext items for same-tier moves in onDragOver
  //     (DnD Kit handles visual reorder via CSS transforms; final position resolved in onDragEnd)
  //  4. React.memo on card components to prevent re-render cascades

  // Every tier key in render order: built-ins then registry-ordered customs.
  // Currently only feeds DROP_ZONE_TIERS — drag-start snapshots and the render
  // loop enumerate built-ins + customTiers themselves (they need per-tier data,
  // not just keys). Keep the orders in sync if you reorder either list.
  const allTierKeys = useMemo<FocusTier[]>(
    () => [...BUILTIN_TIERS, ...(customTiers ?? []).map((t) => t.id)],
    [customTiers],
  );
  allTierKeysRef.current = allTierKeys;
  const DROP_ZONE_TIERS = useMemo<Record<string, FocusTier>>(() => {
    const map: Record<string, FocusTier> = {};
    for (const k of allTierKeys) {
      map[`${k}-drop-zone`] = k;
      map[`${k}-header-drop-zone`] = k;
    }
    return map;
  }, [allTierKeys]);

  // Local tier arrays that can be overridden during drag
  // Drag overlay arrays stored as refs (NOT state) to avoid triggering React re-renders
  // during DnD Kit's rapid onDragOver events. A single tick counter forces a re-render
  // when we explicitly want the UI to update (during over + on end).
  // One Map keyed by tier (built-in name or custom id) replaces the old three
  // fixed refs — null = not dragging.
  const dragTierIdsRef = useRef<Map<FocusTier, string[]> | null>(null);
  /**
   * The AIM RECORD: the last row dnd-kit itself named as `over` during the live
   * pinned drag, other than the dragged item (a task card id or a group chip
   * sentinel). null = it never named one.
   *
   * Why a record and not just `event.over` at the drop: dnd-kit routinely reports
   * `over === active` at the END of a real cross-run drag, because the dragged
   * card's preview follows the pointer and the live layout shift can put the
   * pointer back on the dragged card itself. Measured, project-clustered tier,
   * 30px rows: after the gesture task-move-project.spec.ts performs, EVERY row's
   * transform is back to the identity matrix and the release pointer sits inside
   * the dragged card's own at-rest rect — the release instant carries no evidence
   * at all of the run the user aimed at. The row dnd-kit named while they were
   * aiming is the only surviving record of it, and it is the SAME kind of evidence
   * the explicit-`over` path already trusts. See maybeMoveProject.
   */
  const lastNamedOverRef = useRef<string | null>(null);
  const [, setDragTick] = useState(0);
  const dragRafRef = useRef(0);
  const bumpDragTick = useLeanCallback(() => {
    if (dragRafRef.current) return; // already scheduled this frame
    dragRafRef.current = requestAnimationFrame(() => {
      dragRafRef.current = 0;
      setDragTick(n => n + 1);
    });
  }, []);
  // Convenience getter for the current render
  const dragTierIds = dragTierIdsRef.current;

  // Active arrays: use drag overrides when dragging, else the source-of-truth
  // (clustered so grouped pins sit together). MUST be memoized — .map() creates a
  // new array on every render, which makes SortableContext receive new `items` each
  // time → internal re-registration → state update → re-render → infinite loop
  // (React #185) during drag-end.
  //
  // clusterTierByGroup keeps same-group members contiguous within a tier, anchored
  // at the group's first member in the tier's current order. It mirrors the main
  // list's computeSortOrder clustering but flat (tiers have no parent/child nesting).
  // Pure + order-stable → idempotent. We do NOT cluster mid-drag (dragXxxIds present):
  // during a drag the user's live order is authority and clustering would fight it;
  // it re-applies once the drag lands.
  // Project clustering layers on top of group clustering (folder labels render
  // per project run in renderTierItems). Both skip mid-drag for the same reason.
  // In 'custom' view mode a tier SKIPS project clustering entirely — the raw pin
  // order is the render order (group clustering stays: a group must never split).
  // Separator records — read here (early) because clusterForTier below inserts
  // custom-mode lines into the tier id arrays as REAL sortable units. The rest of
  // the separator machinery (drag state, add/delete/rename) lives further down.
  const separators = ordering?.separators ?? NO_SEPARATORS;
  // Folder → parent folder, normalised (folder-tree.ts). Empty on a board where no
  // folder nests, and every nesting pass below is then a no-op.
  const folderParents = useMemo(() => buildFolderParents(folderMeta), [folderMeta]);
  const clusterForTier = useLeanCallback((tier: string, tierTasks: Task[]): string[] => {
    const isCustom = tierViewMode(tier) === 'custom';
    const sort = tierSort(tier);
    const byId = new Map(tierTasks.map((t) => [t.id, t]));
    // A sorted tier reads its cards in the sort's order instead of pin order; the
    // folder and project passes below then work on that order (both are stable).
    const ordered = sort === 'manual' ? tierTasks : [...tierTasks].sort(TASK_COMPARATORS[sort]);
    // Project view sinks folder clusters below the loose tasks (A1); custom view
    // keeps the lead-anchored cluster so the user's hand order stays authoritative.
    const projected = orderPinnedTier(ordered, isCustom ? 'custom' : 'project', ordering?.projectOrder);
    // A subfolder's rows move inside its parent folder's run (pre-order), so the
    // tree draws nested instead of as siblings.
    const nested = nestFolderUnits(projected, (id) => byId.get(id)?.group_id || undefined, folderParents);
    // Chip sentinels go in LAST — see withGroupSentinels for why they must not be
    // visible to the project clustering pass. Ancestor folders with no card here get
    // one too, so every heading on screen is a row the drag can slide and drop on.
    const withChips = withGroupSentinels(nested, tierTasks, tier, folderParents);
    if (!isCustom) {
      // Project labels ride the items too (withProjectLabels), whenever two projects
      // share the tier; which of them are drawn is the visible pass's call.
      const projects = new Set(tierTasks.map((t) => projectGroupKey(t.project)));
      if (projects.size < 2) return withChips;
      return withProjectLabels(withChips, tier, runProjectOf(nested, (id) => byId.get(id), folderParents));
    } // project-mode lines anchor folders → plain DOM rows
    // Custom-mode divider lines ride the items array itself (withSeparatorSentinels):
    // in `items`, the strategy displaces a line with the cards around it, so a card
    // can never visually cross it mid-drag (2026-08-25) and a slot can open above a
    // top-anchored line.
    // Lines divide a hand order: a sorted tier draws none (they stay saved for Manual).
    if (sort !== 'manual') return withChips;
    return withSeparatorSentinels({
      ids: withChips, separators, tier,
      groupOf: (id) => byId.get(id)?.group_id ?? null,
      isTaskId: (id) => byId.has(id),
    });
  }, [tierViewMode, tierSort, ordering?.projectOrder, separators, folderParents]);
  const focusIds_arr = useMemo(() => dragTierIds?.get('focus') ?? clusterForTier('focus', focusTasksLocal), [dragTierIds, focusTasksLocal, clusterForTier]);
  const satelliteIds_arr = useMemo(() => dragTierIds?.get('satellite') ?? clusterForTier('satellite', satelliteTasksLocal), [dragTierIds, satelliteTasksLocal, clusterForTier]);
  const customIds_arr = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const def of customTiers ?? []) {
      const tierTasks = customTasksLocal[def.id] ?? [];
      map[def.id] = dragTierIds?.get(def.id) ?? clusterForTier(def.id, tierTasks);
    }
    return map;
  }, [dragTierIds, customTiers, customTasksLocal, clusterForTier]);

  const pinnedTaskMap = useMemo(() => new Map(pinnedTasks.map((t) => [t.id, t])), [pinnedTasks]);
  // Every task's folder, Recent cards included (they drag onto the tiers too).
  const folderOfTask = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tasks) if (t.group_id) map.set(t.id, t.group_id);
    return map;
  }, [tasks]);
  // Each tier's "A / B" rows (folderChains), published below where they are computed.
  const tierChainsRef = useRef<Map<string, Map<string, string[]>>>(new Map());
  useLayoutEffect(() => {
    const tiers = new Set<string>([...BUILTIN_TIERS, ...(customTiers ?? []).map((d) => d.id)]);
    const folderOf = (id: string) => folderOfTask.get(id);
    const pinnedCard = (id: string) => pinnedTaskMap.has(id);
    slotRulesRef.current = (tier) => tiers.has(tier) ? {
      folderOf, parentOf: folderParents, mode: tierViewMode(tier), pinnedCard,
      leafOf: (gid) => tierChainsRef.current.get(tier)?.get(gid)?.at(-1) ?? gid,
    } : null;
  }, [customTiers, folderOfTask, folderParents, tierViewMode, pinnedTaskMap]);

  // ── Separator persistence + move-time anchor maintenance ── Declared up here
  // (not with the rest of the separator UI far below) because the drag handlers
  // need them directly. persistSeparators is the single write path for every
  // separator mutation.
  const persistSeparators = useLeanCallback((next: TierSeparator[]) => {
    if (!ordering?.saveSeparators) return;
    void ordering.saveSeparators(next).catch((err) => {
      onOperationError?.(err instanceof Error ? err.message : String(err));
    });
  }, [ordering, onOperationError]);

  // Rule 5 (tier-separators.ts): a drag that RELOCATES a card must not tow the
  // divider lines anchored to it. Custom mode only: project-mode lines anchor
  // FOLDERS, which stay put when one card moves.
  const sepReanchor = useLeanCallback((tier: string, beforeIds: string[], movedIds: string[]) => {
    if (tierViewMode(tier) !== 'custom' || tierSortRef.current(tier) !== 'manual') return;
    const next = reanchorSeparatorsAfterMove({
      separators, tier, beforeIds, movedIds,
      groupOf: (id) => pinnedTaskMap.get(id)?.group_id ?? null,
    });
    if (next !== separators) persistSeparators(next);
  }, [tierViewMode, separators, persistSeparators, pinnedTaskMap]);

  /** Rewrite custom-mode line anchors from the FINAL post-drop arrays, one persist
   *  for all affected tiers. With lines living in `items`, the last frame dnd-kit
   *  showed IS the gesture's truth — deriving anchors from it means nothing jumps
   *  after the drop lands. */
  const syncCustomSepAnchors = useLeanCallback((tiers: Array<{ tier: string; arr: string[] }>, movedIds: string[] = []) => {
    let next = separators;
    for (const { tier, arr } of tiers) {
      if (tierViewMode(tier) !== 'custom' || tierSortRef.current(tier) !== 'manual') continue;
      next = syncSeparatorAnchorsFromArr({
        separators: next, tier, finalArr: arr,
        isTaskId: (id) => pinnedTaskMap.has(id),
        groupOf: (id) => pinnedTaskMap.get(id)?.group_id ?? null,
        // Hidden ≠ gone: a line anchored to a card that exists but isn't in this
        // frame (completed pin, collapsed group) renders at a fallback slot — a
        // card move must not write that fallback over the durable anchor.
        isKnownTaskId: (id) => !movedIds.includes(id) && tasksRef.current.some((t) => t.id === id),
      });
    }
    if (next !== separators) persistSeparators(next);
  }, [tierViewMode, separators, persistSeparators, pinnedTaskMap]);

  // Snapshot of original tier arrays at drag start (for revert on cancel)
  // (activeDragPinnedId state lives above the pinned render-model memos — they
  // freeze on it via useFrozenWhile.) Keyed by tier like dragTierIdsRef.
  const dragStartSnapshot = useRef<{ tiers: Map<FocusTier, string[]>; recent?: string[] } | null>(null);
  const activeDragPinnedTask = useMemo(
    () => {
      if (!activeDragPinnedId || isGroupSentinel(activeDragPinnedId)) return null;
      return pinnedTasks.find((t) => t.id === activeDragPinnedId)
        ?? recentTasks.find((t) => t.id === activeDragPinnedId)
        ?? null;
    },
    [activeDragPinnedId, pinnedTasks, recentTasks],
  );

  // When the active drag is a whole-group chip (`group:<gid>:<tier>`), resolve the
  // group's label + member titles so the DragOverlay can render a floating preview
  // that follows the cursor — otherwise dragging a group showed nothing under the
  // pointer and the user couldn't tell where it was going.
  const activeDragGroup = useMemo(() => {
    if (!(activeDragPinnedId && isGroupSentinel(activeDragPinnedId))) return null;
    const gid = parseGroupSentinelGid(activeDragPinnedId);
    // The whole subtree travels: the folder's own cards and its subfolders' cards.
    const members = pinnedTasks.filter((t) => folderWithin(t.group_id, gid, folderParents));
    const label = taskGroups?.[gid] ?? 'Folder';
    if (members.length === 0) return { label, titles: [], count: 0 };
    return { label, titles: members.map((t) => orgDisplayTitle(t)), count: members.length };
  }, [activeDragPinnedId, pinnedTasks, taskGroups, folderParents]);

  // A dragged divider line renders a floating line under the cursor (the in-list
  // row stays as the dimmed slot marker, like a card's).
  const activeDragSep = useMemo(() => {
    if (!(activeDragPinnedId && isSeparatorId(activeDragPinnedId))) return null;
    return separators.find((s) => s.id === activeDragPinnedId) ?? null;
  }, [activeDragPinnedId, separators]);

  // Recent card ids for SortableContext — must mirror SortableRecentCard's id
  // choice exactly: pinned/done cards register namespaced (static, the raw id
  // already belongs to their tier card in this DndContext), others raw.
  const recentStaticId = useLeanCallback((t: Task) =>
    (t.status === 'done' || t.phase === 'COMPLETE' || pinnedTaskIds?.has(t.id)) ? `recent-static:${t.id}` : t.id,
  [pinnedTaskIds]);
  // Only genuinely draggable Recent ids — feeds the drag-start snapshot and
  // pinnedCardIds. A pinned task now ALSO appears in Recent; if its raw id were in
  // snap.recent, dragging its TIER card would be misrouted through the
  // "from Recent" pin+setTier path instead of the normal tier reorder.
  const recentDraggableIds = useMemo(
    () => recentTasks.filter((t) => recentStaticId(t) === t.id).map((t) => t.id),
    [recentTasks, recentStaticId],
  );

  // Set of every real task card id in the pinned area (pinned tiers + Recent).
  // The pinned DnD handlers use this to tell a real card apart from a tier
  // drop-zone id ("tier-*"). MUST be declared before the handlePinned* callbacks:
  // a callback's deps array is evaluated synchronously at render time, so
  // referencing the main-list `taskGroupMap` (declared far below) from there would
  // hit its temporal dead zone and crash the whole panel on first render. It's also
  // more correct here — `taskGroupMap` is the filtered main-list grouping, so a
  // pinned task hidden by an active filter would be missing from it.
  const pinnedCardIds = useMemo(
    () => new Set<string>([...pinnedTaskIds_arr, ...recentDraggableIds]),
    [pinnedTaskIds_arr, recentDraggableIds],
  );

  // Stable fallback for onSetPhase — avoids creating a new arrow function every render
  // which would defeat React.memo on SortableTierCard and other memoized task items.
  // Signature matches onSetPhase (id, phase) but only forwards id to onComplete.
  const setPhaseOrComplete = useLeanCallback(
    (id: string, _phase: string) => onSetPhase ? onSetPhase(id, _phase) : onComplete(id, tasksRef.current.find((t) => t.id === id)?.status === 'done'),
    [onSetPhase, onComplete],
  );

  // Ref indirection ONLY to break a declaration-order cycle: requestMoveTask is
  // defined ~1200 lines below (it needs ensureManualSort), and naming it in this
  // handler's dep array would read a const in its temporal dead zone.
  const requestMoveTaskRef = useRef<typeof requestMoveTask | null>(null);
  const requestFileIntoFolderRef = useRef<typeof requestFileIntoFolder | null>(null);
  const nestFolderRef = useRef<typeof nestFolder | null>(null);
  const requestMoveFolderRef = useRef<typeof requestMoveFolder | null>(null);

  // ── Unpin-by-drag ── `unpinZone` drives the portalled strip (null = no strip),
  // `unpinRectRef` is the same rect for the drop test in a handler that runs after
  // state has been torn down, `unpinHot` is the armed look.
  const pinnedWrapperRef = useRef<HTMLDivElement>(null);
  const unpinRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const [unpinZone, setUnpinZone] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [unpinHot, setUnpinHot] = useState(false);
  // The explicit strip owns its pixels; both the highlight and release use this hit test.
  const overUnpinZone = useLeanCallback((x: number, y: number) => {
    const r = unpinRectRef.current;
    if (!r || x < r.left || x > r.left + r.width || y < r.top || y > r.top + r.height) return false;
    const el = document.elementFromPoint(x, y);
    return el instanceof Element && !!el.closest('.todo-unpin-zone');
  }, []);

  // ── A board card goes where its gap is ── The gap the dragged card opens is
  // the drop: a gap between two of a folder's cards is inside that folder and lights
  // the folder's row (cardLanding), anything else is loose. There is no "join this
  // card" target any more: one that stopped the list while named made the gap flick
  // back and forth over a folder's cards (2026-10-01), and lit the card under the
  // pointer instead of showing where the card would go. A folder row's middle is the
  // gap at the top of that folder, its top band the gap above it (makePinnedCollision).

  // Arm/disarm from the pointer itself rather than from dnd-kit's collisions: the
  // strip is deliberately NOT a droppable, so closestCenter can never award it a
  // drop the user aimed at a card near the bottom of a tier.
  useEffect(() => {
    if (!unpinZone) return;
    let raf = 0;
    let x = 0;
    let y = 0;
    const apply = () => {
      raf = 0;
      const hot = overUnpinZone(x, y);
      setUnpinHot((prev) => (prev === hot ? prev : hot));
    };
    const onMove = (e: PointerEvent) => {
      x = e.clientX; y = e.clientY;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [unpinZone, overUnpinZone]);

  const handlePinnedDragStart = useLeanCallback((event: DragStartEvent) => {
    // Freeze the CLUSTERED order (what's on screen) — not the raw pin order — so the
    // frozen refs match the rendered list and grouped members sit contiguously (a
    // prerequisite for the collapse below). One entry per tier, render order.
    const tierArrays = new Map<FocusTier, string[]>();
    tierArrays.set('focus', clusterForTier('focus', focusTasksLocal));
    tierArrays.set('satellite', clusterForTier('satellite', satelliteTasksLocal));
    for (const def of customTiers ?? []) {
      const tierTasks = customTasksLocal[def.id] ?? [];
      tierArrays.set(def.id, clusterForTier(def.id, tierTasks));
    }
    const rArr = recentDraggableIds;
    dragStartSnapshot.current = { tiers: tierArrays, recent: rArr };
    // Freeze tier state — SortableContext items won't change from external events during drag
    dragTierIdsRef.current = new Map(tierArrays);
    const activeId = event.active.id as string;

    // ── Collapse-on-drag ── When a whole group is grabbed (`group:<gid>:<tier>`),
    // drop that group's member ids out of the frozen refs, leaving its sentinel
    // (already sitting immediately before them — see withGroupSentinels) to stand
    // in for the whole cluster. The group then behaves as one atomic sortable unit:
    // the strategy gives the sentinel a real activeIndex, so sibling cards push
    // away and an empty slot opens — exactly like dragging a task. Members are
    // hidden for the duration (renderTierItems draws the chip alone) and restored
    // on end.
    // A fresh gesture aims at nothing yet (see lastNamedOverRef).
    lastNamedOverRef.current = null;

    collapsedGroupRef.current = null;
    if (isGroupSentinel(activeId)) {
      const gid = parseGroupSentinelGid(activeId);
      // The folder's whole SUBTREE collapses into its chip: its own cards, every
      // subfolder's cards, and the subfolders' chips, in on-screen order (tier render
      // order) so the restored block preserves how the user saw them. A folder with
      // no card in any tier (an ancestor heading) still drags as the one chip.
      const inSubtree = (id: string): boolean => isGroupSentinel(id)
        ? id !== activeId && folderWithin(parseGroupSentinelGid(id), gid, folderParents)
        : folderWithin(pinnedTaskMap.get(id)?.group_id, gid, folderParents);
      const orderedMembers = [...tierArrays.values()].flat().filter((id) => !isGroupSentinel(id) && inSubtree(id));
      const collapse = (arr: string[]): string[] => {
        const out: string[] = [];
        for (const id of arr) {
          // The subtree goes; every other id (this folder's own sentinel and OTHER
          // folders' sentinels included) stays exactly where it is.
          if (!inSubtree(id)) out.push(id);
        }
        return out;
      };
      const collapsedMap = new Map<FocusTier, string[]>();
      for (const [tier, arr] of tierArrays) collapsedMap.set(tier, collapse(arr));
      dragTierIdsRef.current = collapsedMap;
      collapsedGroupRef.current = { sentinel: activeId, gid, members: orderedMembers };
    }

    const sourceTier = [...tierArrays].find(([, ids]) => ids.includes(activeId))?.[0];
    scrollAnchorRef.current = null;
    if (sourceTier) holdScrollAnchor(`#home-task-navigation [data-navigation-id="${window.CSS.escape(sourceTier)}"]`);
    setActiveDragPinnedId(activeId);
    // Reserve the viewport's bottom strip without moving any existing row.
    if (!isGroupSentinel(activeId) && pinnedTaskIds?.has(activeId) && onUnpinTask) {
      const wrapper = pinnedWrapperRef.current;
      const r = wrapper?.getBoundingClientRect();
      const viewport = wrapper?.closest('.home-navigation-scroll')?.getBoundingClientRect();
      const bottom = viewport?.bottom;
      if (r && viewport && bottom !== undefined && viewport.height > UNPIN_ZONE_H * 2) {
        const rect = { left: r.left, top: bottom - UNPIN_ZONE_H, width: r.width, height: UNPIN_ZONE_H };
        unpinRectRef.current = rect;
        setUnpinZone(rect);
      }
    }
    // Track the live cursor: the collision reads a folder row's bands from it, and the
    // drop end reads the tier heading and the unpin strip under it.
    window.addEventListener('pointermove', trackPointer, { passive: true });
    dropIntentRef.current = null;
    // Cross-panel drag: announce single-task drags on the bus so out-of-context
    // targets (calendar side panel) can accept the drop. Group sentinels stay
    // in-panel — a multi-task cluster has no calendar semantics.
    const busTask = pinnedTaskMap.get(activeId)
      ?? tasksRef.current.find((t) => t.id === activeId);
    if (busTask && !isGroupSentinel(activeId)) {
      const pe = event.activatorEvent as PointerEvent | undefined;
      dragBus.begin({ kind: 'task', task: busTask }, pe?.clientX !== undefined ? { x: pe.clientX, y: pe.clientY } : undefined);
    }
  }, [focusTasksLocal, satelliteTasksLocal, customTiers, customTasksLocal, recentDraggableIds, pinnedTaskMap, clusterForTier, pinnedTaskIds, onUnpinTask, holdScrollAnchor, folderParents]);

  // Shared live-drag tier accessors: dragTierIdsRef is the live state during a
  // drag with the frozen snapshot as fallback. `findTierOf` answers "which tier
  // array currently holds this id" across built-ins AND custom tiers.
  const getLiveArr = useLeanCallback((tier: FocusTier): string[] => {
    return dragTierIdsRef.current?.get(tier)
      ?? dragStartSnapshot.current?.tiers.get(tier)
      ?? [];
  }, []);
  const setLiveArr = useLeanCallback((tier: FocusTier, val: string[]) => {
    // COPY-ON-WRITE, not in-place .set(): the render-side memos (focusIds_arr /
    // satelliteIds_arr / customIds_arr) key on this Map's IDENTITY.
    // The old three-ref model replaced each ref's array per write, so bumpDragTick's
    // re-render saw a new identity and recomputed; mutating one long-lived Map kept
    // the identity stable and froze the mid-drag cross-tier preview entirely.
    const base = dragTierIdsRef.current ?? dragStartSnapshot.current?.tiers ?? [];
    const next = new Map(base);
    next.set(tier, val);
    dragTierIdsRef.current = next;
  }, []);
  const findTierOf = useLeanCallback((id: string): FocusTier | undefined => {
    const tiers = dragTierIdsRef.current ?? dragStartSnapshot.current?.tiers;
    if (!tiers) return undefined;
    for (const [tier, arr] of tiers) {
      if (arr.includes(id)) return tier;
    }
    return undefined;
  }, []);

  // Live movement: when hovering over a different tier, move item between arrays
  // Also handles items dragged FROM Recent into a tier zone
  const handlePinnedDragOver = useLeanCallback((event: DragOverEvent) => {
    const { active, over } = event;
    const activeId = active.id as string;
    // The folder a drop would go into lights up (its row): for a folder or a card from
    // Recent, for exactly as long as dnd-kit names that row's pointer-decided `into:`
    // target (nothing else happens for it: no slot opens, no tier array moves, the drop
    // does the filing); for a card on the board, the folder its slot files it into,
    // read off the very frame dnd-kit draws next (slotFrame), so the gap and the lit
    // row always tell the same story. dragOver fires on every change of `over`, which
    // is every change of that frame.
    const intoId = over && isIntoFolderId(String(over.id)) ? String(over.id) : null;
    let lit = intoId;
    const rulesFor = slotRulesRef.current;
    if (!lit && over && rulesFor && isBoardCard(rulesFor, activeId)) {
      const frame = slotFrame(activeId, over, rulesFor);
      const folder = frame ? cardLanding(frame.arr, frame.at, frame.rules).folder : undefined;
      lit = frame && folder ? intoFolderId(folder, frame.tier as FocusTier) : null;
    }
    setFolderTargetId((prev) => (prev === lit ? prev : lit));
    if (!over) return;
    const overId = over.id as string;
    if (intoId) return;
    // A folded destination cannot hold a preview without moving its own header under the pointer.
    if (overId.endsWith('-header-drop-zone')) return;

    // Keep the aim record (lastNamedOverRef) current. FIRST thing in this handler on
    // purpose: every branch below returns early for some drag kind, and the record has
    // to describe the whole gesture regardless of what kind it was. Only ROWS count —
    // a tier drop-zone names a TIER, not a slot inside it, and the dragged item naming
    // itself is dnd-kit saying it has no row to name (which must not erase the last
    // row it did name; that erasure is the whole reason the drop had nothing to read).
    if (overId !== activeId && !DROP_ZONE_TIERS[overId] && !isSeparatorId(overId)) {
      lastNamedOverRef.current = overId;
    }

    // Whole-group drag (chip grip): the active id is the `group:<gid>:<tier>` sentinel,
    // now a real sortable unit in the tier refs (collapsed at drag start). Same-tier
    // reordering is handled automatically by verticalListSortingStrategy (siblings
    // shift, an empty slot opens — just like a task). Here we only move the sentinel
    // BETWEEN tiers so the slot opens in the hovered tier. Never light a per-card
    // "join group" target for a group drag. Clear any stale single-card highlight.
    if (isGroupSentinel(activeId)) {
      if (!dragStartSnapshot.current) return;
      // Target tier from the hovered drop-zone or the tier the over-card lives in now.
      const targetTier: FocusTier | undefined = DROP_ZONE_TIERS[overId] ?? findTierOf(overId);
      if (!targetTier || activeId === overId) return;
      const currentTier: FocusTier = findTierOf(activeId) ?? 'satellite';
      if (currentTier === targetTier) return; // same tier — strategy handles the visual
      const addAt = (arr: string[], ovId: string) => {
        let idx = arr.indexOf(ovId);
        if (idx === -1) return [...arr, activeId];
        // Above the chips a folder's first row sits under, like a card (overFits
        // judged this very slot).
        while (idx > 0 && isGroupSentinel(arr[idx - 1])) idx--;
        const copy = [...arr];
        copy.splice(idx, 0, activeId);
        return copy;
      };
      setLiveArr(currentTier, getLiveArr(currentTier).filter((id) => id !== activeId));
      setLiveArr(targetTier, addAt(getLiveArr(targetTier), overId));
      bumpDragTick();
      return;
    }

    // Divider-line drag: same shape as the group-sentinel branch — the strategy
    // handles the same-tier visual, here we only move the id BETWEEN tiers so the
    // slot opens where the pointer is. A line may only land in another CUSTOM
    // tier (project-mode lines anchor folders, a different coordinate system).
    if (isSeparatorId(activeId)) {
      if (!dragStartSnapshot.current) return;
      const targetTier: FocusTier | undefined = DROP_ZONE_TIERS[overId] ?? findTierOf(overId);
      if (!targetTier || activeId === overId) return;
      if (tierViewMode(targetTier) !== 'custom') return;
      const currentTier: FocusTier | undefined = findTierOf(activeId);
      if (!currentTier || currentTier === targetTier) return;
      const addAt = (arr: string[], ovId: string) => {
        let idx = arr.indexOf(ovId);
        if (idx === -1) return [...arr, activeId];
        // Landing on a group's first member: insert ABOVE its chip sentinel(s) (a
        // nested folder has its ancestors' chips right above its own), not between
        // chip and member — pruneOrphanSentinels wants the chip heading its run,
        // and lines draw above chips anyway (withSeparatorSentinels).
        while (idx > 0 && isGroupSentinel(arr[idx - 1])) idx--;
        const copy = [...arr];
        copy.splice(idx, 0, activeId);
        return copy;
      };
      setLiveArr(currentTier, getLiveArr(currentTier).filter((id) => id !== activeId));
      setLiveArr(targetTier, addAt(getLiveArr(targetTier), overId));
      bumpDragTick();
      return;
    }

    // Skip when hovering over the dragged item itself — its tier is determined
    // by where we already placed it, not by where it was at drag start.
    // Without this guard, the frozen snapshot says the item belongs to its
    // original tier, causing it to be moved back → collision recalculates →
    // oscillation → React #185 (infinite re-render loop).
    if (activeId === overId) return;

    const snap = dragStartSnapshot.current;
    if (!snap) return;

    // Check if this item came from Recent
    const isFromRecent = snap.recent?.includes(activeId) ?? false;

    // Determine target tier from drop zone or the CURRENT position of the over-card.
    // Use drag refs (live state during drag) with snapshot as fallback.
    // IMPORTANT: only check drag refs, not raw snapshot, for non-drop-zone items —
    // the snapshot is frozen at drag start and doesn't reflect cross-tier moves.
    const targetTier = DROP_ZONE_TIERS[overId] ?? findTierOf(overId);
    if (!targetTier) return;

    // For items from Recent: check if already placed in a tier during this drag
    if (isFromRecent) {
      const currentPlacement = findTierOf(activeId) ?? null;
      if (currentPlacement === targetTier) return;
      const remove = (arr: string[]) => arr.filter((id) => id !== activeId);
      if (currentPlacement) {
        setLiveArr(currentPlacement, remove(getLiveArr(currentPlacement)));
      }
      const targetArr = getLiveArr(targetTier);
      setLiveArr(targetTier, [...remove(targetArr), activeId]);
      bumpDragTick();
      return;
    }

    // Existing pinned-to-pinned cross-tier logic
    // Read directly from refs (live drag state) rather than memoized arrays that close
    // over render-time values. With RAF batching, refs can be mutated multiple times
    // between renders; reading stale tier data would duplicate the item across two
    // tier arrays.
    const currentTier: FocusTier = findTierOf(activeId) ?? 'satellite';
    // Same tier — skip (invariant #3: never mutate SortableContext items for same-tier
    // reorders in onDragOver). DnD Kit handles visual reorder via CSS transforms;
    // final position is resolved in handlePinnedDragEnd using the `over` target.
    // Mutating items here would cause SortableContext to re-register → setState → re-render
    // loop → React #185.
    if (currentTier === targetTier) return;

    // Move activeId from current to target tier arrays
    const remove = (arr: string[]) => arr.filter((id) => id !== activeId);
    const addAt = (arr: string[], ovId: string) => {
      // Right above `over`, the slot overFits judged (slotFrame): a card above a
      // folder's first card lands in that folder, as its first card.
      const idx = arr.indexOf(ovId);
      if (idx === -1) return [...arr, activeId];
      const copy = [...arr];
      copy.splice(idx, 0, activeId);
      return copy;
    };

    setLiveArr(currentTier, remove(getLiveArr(currentTier)));
    setLiveArr(targetTier, addAt(getLiveArr(targetTier), overId));
    bumpDragTick(); // trigger visual update
  }, [bumpDragTick, pinnedCardIds, tasks, DROP_ZONE_TIERS, findTierOf, getLiveArr, setLiveArr, tierViewMode]);

  const clearDragState = useLeanCallback(() => {
    if (dragRafRef.current) { cancelAnimationFrame(dragRafRef.current); dragRafRef.current = 0; }
    dragTierIdsRef.current = null;
    dragStartSnapshot.current = null;
    collapsedGroupRef.current = null;
    // The aim record dies with the gesture. handlePinnedDragEnd captures it BEFORE
    // calling this, next to liveTiers/collapsed and for the same reason.
    lastNamedOverRef.current = null;
    setActiveDragPinnedId(null);
    // Tear down the drop-intent highlight + live-pointer listener started in
    // handlePinnedDragStart.
    window.removeEventListener('pointermove', trackPointer);
    dropIntentRef.current = null;
    setFolderTargetId((prev) => (prev === null ? prev : null));
    unpinRectRef.current = null;
    setUnpinZone(null);
    setUnpinHot(false);
  }, []);

  const handlePinnedDragCancel = useLeanCallback((event: DragCancelEvent) => {
    holdScrollAnchor(`#home-task-navigation .todo-pinned-section [data-task-id="${window.CSS.escape(String(event.active.id))}"]`);
    dragBus.cancel();
    clearDragState();
  }, [clearDragState, holdScrollAnchor]);

  const handlePinnedDragEnd = useLeanCallback((event: DragEndEvent) => {
    holdScrollAnchor(`#home-task-navigation .todo-pinned-section [data-task-id="${window.CSS.escape(String(event.active.id))}"]`);
    // Cross-panel drop first: if a bus target (calendar side panel) consumed
    // the pointer-up, skip ALL in-panel drop semantics — dnd-kit's
    // closestCenter still reports an in-panel `over` even when the pointer is
    // physically outside the panel, and acting on it would reorder/retier.
    if (dragBus.end()) {
      clearDragState();
      return;
    }
    const { active } = event;
    const header = document.elementFromPoint(livePointer.x, livePointer.y)?.closest('[data-navigation-id]');
    const headerId = header?.getAttribute('data-navigation-id');
    const releaseTier = headerId && DROP_ZONE_TIERS[`${headerId}-header-drop-zone`];
    const over = releaseTier ? { id: `${releaseTier}-header-drop-zone` } : event.over;
    const snap = dragStartSnapshot.current;

    // Released on the unpin strip → the card leaves the pinned area, and NOTHING
    // else applies (no retier, no reorder, no group join). Decided from the pointer,
    // for the reason in the effect above; `livePointer` holds the last move, which
    // is where the release happened.
    if (overUnpinZone(livePointer.x, livePointer.y)) {
      const dropped = active.id as string;
      clearDragState();
      if (!isGroupSentinel(dropped)) onUnpinTask?.(dropped);
      return;
    }

    // Capture live tier positions BEFORE clearing — handlePinnedDragOver may have
    // moved the active item cross-tier during drag. We need these to persist the
    // final position when dnd-kit reports over === active (common after cross-tier
    // moves, since the dragged card's center follows the pointer).
    let liveTiers = dragTierIdsRef.current;
    const collapsed = collapsedGroupRef.current;
    // The aim record, captured alongside them and for the same reason: clearDragState
    // is about to null it, and maybeMoveProject below is its only reader.
    const lastNamedOver = lastNamedOverRef.current;

    clearDragState();

    if (!over || !snap) return;
    const activeId = active.id as string;
    const overId = over.id as string;
    const headerTier = overId.endsWith('-header-drop-zone') ? DROP_ZONE_TIERS[overId] : undefined;
    if (headerTier) {
      if (isSeparatorId(activeId) && tierViewMode(headerTier) !== 'custom') return;
      liveTiers = new Map([...liveTiers ?? snap.tiers].map(([tier, ids]) => {
        const remaining = ids.filter(id => id !== activeId);
        return [tier, tier === headerTier ? [...remaining, activeId] : remaining];
      }));
      setCollapsedSections(prev => {
        const next = new Set(prev);
        next.delete(headerTier);
        persistSet(LS_COLLAPSED_SECTIONS_KEY, next);
        return next;
      });
    }

    // Post-clear accessors over the captured maps (getLiveArr/findTierOf read the
    // refs, which clearDragState just nulled).
    const finalArr = (tier: FocusTier): string[] => liveTiers?.get(tier) ?? snap.tiers.get(tier) ?? [];
    const finalTierOf = (id: string): FocusTier | undefined => {
      for (const tier of snap.tiers.keys()) {
        if (finalArr(tier).includes(id)) return tier;
      }
      return undefined;
    };
    const snapTierOf = (id: string): FocusTier | undefined => {
      for (const [tier, arr] of snap.tiers) {
        if (arr.includes(id)) return tier;
      }
      return undefined;
    };
    // Global pinned order = tiers concatenated in render order.
    const globalOrder = (arrOf: (t: FocusTier) => string[]): string[] =>
      [...snap.tiers.keys()].flatMap((t) => arrOf(t));
    // Sorted tiers (list-order.ts): snap.tiers holds what each tier DREW, its sort's
    // order. A drop that moves something inside one sorted tier switches it to Manual,
    // and the order it drew becomes its pin order, so nothing on screen jumps. Every
    // other sorted tier keeps its own pin order through the write: a drop writes every
    // tier, and a sort's order must not replace a hand order nobody touched.
    const pinIndex = new Map(pinnedTaskIds_arr.map((id, i) => [id, i]));
    const persisted = (order: string[], manualTier?: FocusTier): string[] => {
      const keep: Set<string>[] = [];
      for (const tier of snap.tiers.keys()) {
        if (tier === manualTier || tierSortRef.current(tier) === 'manual') continue;
        keep.push(new Set(taskIdsOnly(finalArr(tier))));
      }
      return keep.length ? keepPinOrder(order, keep, pinIndex) : order;
    };
    /** `tier`'s cards in `order` differ from what it drew: the drop moved something there. */
    const movedWithin = (tier: FocusTier, order: string[]): boolean => {
      const before = taskIdsOnly(snap.tiers.get(tier) ?? []);
      const members = new Set(before);
      const after = order.filter((id) => members.has(id));
      return after.length === before.length && after.some((id, i) => id !== before[i]);
    };
    /** A reorder inside `tier`: a sorted tier switches to Manual. Returns the tier the write bakes. */
    const reorderIn = (tier: FocusTier, order: string[]): FocusTier | undefined => {
      if (tierSortRef.current(tier) === 'manual' || !movedWithin(tier, order)) return undefined;
      setTierSort(tier, 'manual');
      showSortToast(`${tierDisplayLabel(tier, customTiers)} switched to Manual order`);
      return tier;
    };
    // A card filed into a folder drawn in `tier` lives there from now on: pinned first
    // when it came from Recent, retiered when it came from another tier. The card
    // teleports into the cluster, so a line anchored to it is freed first (it would
    // ride into the folder with it).
    const landInTier = (id: string, tier: FocusTier) => {
      const fromTier = snapTierOf(id);
      if (fromTier) sepReanchor(fromTier, taskIdsOnly(snap.tiers.get(fromTier) ?? []), [id]);
      if (snap.recent?.includes(id)) {
        pinIntoTier(id, tier);
      } else if (fromTier && fromTier !== tier) {
        onSetTier?.(id, tier);
      }
    };

    // ── Released on a folder chip ("into this folder") ── The one drop that is
    // decided by the pointer alone (pinnedCollision), so nothing about slots or tier
    // arrays applies: a folder chip is nested under it (its cards move to the tier the
    // chip is drawn in, because that is where the user put it down), and a card from
    // Recent is filed into it (from another project through requestFileIntoFolder's
    // confirm) and pinned there. Only once that went through: a cancelled confirm
    // leaves everything where it was. A card on the board never gets here: its slot
    // says which folder it goes into (cardLanding, below).
    if (isIntoFolderId(overId)) {
      if (isSeparatorId(activeId)) return;
      const { groupId: intoGid, tier: intoTier } = parseIntoFolderId(overId);
      if (isGroupSentinel(activeId)) {
        const members = collapsed?.members ?? [];
        const fromTier = members.length > 0 ? snapTierOf(members[0]) : undefined;
        void nestFolderRef.current?.(parseGroupSentinelGid(activeId), intoGid).then((nested) => {
          if (!nested || !fromTier || fromTier === intoTier) return;
          sepReanchor(fromTier, taskIdsOnly(snap.tiers.get(fromTier) ?? []), members);
          for (const mid of members) onSetTier?.(mid, intoTier);
        });
        return;
      }
      const activeTask = tasks.find((t) => t.id === activeId);
      const fileInto = requestFileIntoFolderRef.current;
      if (!activeTask || activeTask.group_id === intoGid || !fileInto) return;
      const project = folderMeta?.[intoGid]?.project ?? tasks.find((t) => t.group_id === intoGid)?.project ?? activeTask.project ?? '';
      fileInto(activeId, { groupId: intoGid, project })
        .then((filed) => { if (filed) landInTier(activeId, intoTier); })
        .catch((err) => { onOperationError?.(err instanceof Error ? err.message : 'Move failed'); });
      return;
    }

    // The project run a slot of `arr` belongs to: the nearest DRAWN label above it.
    // `arr` can hold labels the filters hid (the full tier array), and a hidden label
    // must never answer for a slot the user saw under another one.
    const drawnItems = new Set((active.data.current?.sortable as { items?: string[] } | undefined)?.items ?? []);
    const runAbove = (arr: string[], index: number, tier?: FocusTier): string | null => {
      const ownPrefix = tier !== undefined ? tierLabelId(tier, '') : null;
      for (let i = index; i >= 0; i--) {
        const id = arr[i];
        if (!isTierLabelId(id) || (ownPrefix !== null && !id.startsWith(ownPrefix))) continue;
        if (drawnItems.size === 0 || drawnItems.has(id)) return tierLabelProject(id);
      }
      return null;
    };

    // Rule 5 (tier-separators.ts): a drag that RELOCATES a card must not tow the
    // divider lines anchored to it — re-anchor them to the neighbours that stay,
    // resolved against the PRE-drag render order. Every path below that persists
    // a move (reorder, retier, group join/leave) calls this first.
    const reanchorSeps = (tier: FocusTier | undefined, movedIds: string[]) => {
      if (!tier) return;
      sepReanchor(tier, taskIdsOnly(snap.tiers.get(tier) ?? []), movedIds);
    };

    // ── Divider-line drag (custom mode) ── The line is a real sortable unit;
    // dragOver may have moved it cross-tier, and a same-tier drop onto another
    // row means "take its slot" (mirrors the card reorder). Nothing but the
    // separator record changes — no pin order is persisted for a line move.
    if (isSeparatorId(activeId)) {
      const sep = separators.find((s) => s.id === activeId);
      if (!sep) return;
      // Landing tier = whichever live array holds the line now. A non-custom
      // tier can't take it (its lines anchor folders, not cards) — dragOver
      // refuses those moves, this is the belt to that suspender.
      let tier: FocusTier = finalTierOf(activeId) ?? (sep.tier as FocusTier);
      if (tierViewMode(tier) !== 'custom') tier = sep.tier as FocusTier;
      const arr = [...finalArr(tier)];
      if (overId !== activeId && !DROP_ZONE_TIERS[overId]) {
        const ai = arr.indexOf(activeId);
        const oi = arr.indexOf(overId);
        if (ai !== -1 && oi !== -1 && ai !== oi) {
          arr.splice(ai, 1);
          arr.splice(oi, 0, activeId);
        }
      }
      // Retier first (a cross-tier landing changes the record's tier), THEN derive
      // anchors from the final array — one persist for both. forceId: the user
      // dragged THIS line, so its gesture always wins over a hidden stored anchor;
      // the tier's other lines still get the hidden-anchor protection.
      const next = syncSeparatorAnchorsFromArr({
        separators: tier === sep.tier ? separators : upsertSeparator(separators, { ...sep, tier }),
        tier, finalArr: arr,
        isTaskId: (id) => pinnedTaskMap.has(id),
        groupOf: (id) => pinnedTaskMap.get(id)?.group_id ?? null,
        isKnownTaskId: (id) => tasksRef.current.some((t) => t.id === id),
        forceId: sep.id,
      });
      if (next !== separators) persistSeparators(next);
      return;
    }

    // In a project-clustered tier view, a drop that lands inside ANOTHER project's
    // run means "move to that project" — without this the reorder persists but the
    // project cluster pass snaps the card straight back (the reported no-op).
    //
    // THREE kinds of evidence, in strict precedence order, because they are not
    // equally trustworthy and mixing them up silently corrupted data twice:
    //
    //  1. The row dnd-kit names as `over` at the drop. The dragged card took that
    //     row's slot, so it is in that run even when the slot sits at a run boundary
    //     where the neighbour walk would read the previous folder instead.
    //  2. The AIM RECORD (`lastNamedOver`): the last row dnd-kit named DURING the
    //     gesture. Needed because `over` collapses back onto the dragged card at the
    //     end of a real cross-run drag (the preview follows the pointer, the live
    //     layout shift then puts the pointer back on the dragged card, and dnd-kit
    //     reports it as its own `over`). Same kind of evidence as 1, just the last
    //     moment it existed. A gesture that never named another row — a twitch, a
    //     sideways slip — records nothing, and NOTHING is the correct answer there.
    //  3. The landing SLOT in `tierIds` (inferTierDropProject). Evidence ONLY when
    //     dragOver really spliced the card into that array, i.e. a cross-tier drop or
    //     an explicit-over reorder. For a same-tier self-drop the array is still the
    //     AT-REST order (invariant #3 above: same-tier drags never mutate it), so the
    //     walk just re-reads where the card already lived and `prev` wins — which for
    //     the FIRST card of a run answers "the run ABOVE you". That is how a 12px
    //     twitch and a 40px sideways slip used to reproject a task with no visible
    //     gesture at all. Both are ratcheted in project-collapse-menu.spec.ts.
    //
    // `evidence: 'none'` for Recent-origin drops: dragOver APPENDS a Recent card at
    // the tier's end regardless of where the pointer hovers, so its landing position
    // is an artifact and only an explicit over-card carries intent.
    let projectMoveRequested = false;
    // Set by the landing check below: a card reordered among its own folder's rows, and
    // a card going into another folder (whose project is then the card's).
    let staysInOwnFolder = false;
    let fileTo: string | undefined;
    const maybeMoveProject = (
      tier: FocusTier,
      tierIds: string[],
      evidence: 'none' | 'aim' | 'aim+slot' = 'aim+slot',
    ) => {
      // A drag that CROSSES tiers is a tier-assignment gesture, full stop: the card
      // moved because the user wanted it in another tier, and the run it happens to
      // land in on the way is not a request to reproject it. (Recent-origin cards
      // have no snap tier at all, so they take this branch too — pinning a card is
      // not a project move either.) Checked FIRST, before the mode gate, because it
      // holds for every kind of evidence below.
      if (snapTierOf(activeId) !== tier) return;
      if (tierViewMode(tier) !== 'project') return;
      // A tier drop-zone names a TIER, not a slot inside it — dragOver merely
      // appended the card to the tier's end, so the neighbour walk below would
      // read "last run in the tier" out of an artifact and silently reproject a
      // pure tier-assignment gesture. Tier moves never change projects.
      if (DROP_ZONE_TIERS[overId]) return;
      const activeTask = tasks.find((t) => t.id === activeId);
      if (!activeTask) return;
      // Still in its folder = still in the folder's run, whatever project the card
      // itself says (a folder's rows are drawn under its first card's label). Into
      // another folder = into that folder's project, which the filing does.
      if (staysInOwnFolder || fileTo) return;
      const projectOf = (id: string) => {
        const t = pinnedTaskMap.get(id) ?? tasks.find((x) => x.id === id);
        return t ? projectGroupKey(t.project) : undefined;
      };
      // Only when ≥2 distinct project runs are visible (mirrors renderTierItems'
      // showFolders gate) — with a single invisible folder the gesture is plain
      // reorder. Like showFolders, count PINNED cards only: a Recent-origin card
      // mid-drop isn't pinned yet and must not make a folderless tier pass the
      // gate by bringing its own project along.
      const distinct = new Set<string>();
      for (const id of tierIds) {
        const t = pinnedTaskMap.get(id);
        if (t) distinct.add(projectGroupKey(t.project));
      }
      if (distinct.size < 2) return;
      // One named ROW → the project of the run it sits in. A chip stands in for its
      // whole group, so resolve it from the id right AFTER the sentinel in this tier
      // (its first member here) — a global tasks.find could hit a member parked in
      // another tier or a mixed-project group's far member. Scoped to `tierIds` on
      // purpose: a row the tier being dropped into does not hold cannot answer for it,
      // which is also what keeps a stale aim record from another tier out.
      const runProjectOfRow = (rowId: string): string | null => {
        if (!isGroupSentinel(rowId)) {
          return tierIds.includes(rowId) ? (projectOf(rowId) ?? null) : null;
        }
        const si = tierIds.indexOf(rowId);
        if (si === -1) return null;
        for (let i = si + 1; i < tierIds.length; i++) {
          if (tierIds[i] === activeId || isGroupSentinel(tierIds[i])) continue;
          return projectOf(tierIds[i]) ?? null;
        }
        return null;
      };
      let landed: string | null = null;
      if (tierIds.some(isTierLabelId)) {
        // Labelled tier: the labels ride the items, so the run a slot belongs to is
        // simply the nearest label above it, exactly what the user saw mid-drag.
        const runAt = (index: number) => runAbove(tierIds, index);
        if (evidence === 'aim+slot') {
          // The array was spliced at the landing slot: where the card sits IS the answer.
          landed = runAt(tierIds.indexOf(activeId));
        } else if (evidence === 'aim' && lastNamedOver !== null) {
          // At-rest array, so read the row the user aimed at. Aimed at a label, the
          // direction decides the side, as dnd-kit's own slot did: from above, the
          // card went below the label (into that run); from below, above it.
          const row = tierIds.indexOf(lastNamedOver);
          if (row !== -1) {
            landed = isTierLabelId(lastNamedOver) && tierIds.indexOf(activeId) > row ? runAt(row - 1) : runAt(row);
          }
        }
      } else {
        if (overId !== activeId) landed = runProjectOfRow(overId);
        // Evidence 2 — the aim record. Reached when dnd-kit had no row to name at the
        // drop, which is the normal end of a same-tier cross-run drag, not an edge case.
        if (landed === null && evidence !== 'none' && lastNamedOver !== null) {
          landed = runProjectOfRow(lastNamedOver);
        }
        // Evidence 3 — the landing slot, only where the array was really spliced.
        if (landed === null && evidence === 'aim+slot') landed = inferTierDropProject(tierIds, activeId, projectOf);
      }
      if (landed === null || sameProjectKey(landed, activeTask.project)) return;
      const requestMove = requestMoveTaskRef.current;
      if (!requestMove) return;
      // Fire-and-forget by design: the confirm (if any) resolves after this
      // handler returns, and a CANCEL leaves the already-persisted pin reorder
      // in place — the project cluster pass snaps the card back visually, at
      // the cost of a silently changed raw pin index (visible only if the tier
      // later switches to custom view). Accepted residue. A card leaving a folder
      // stays in it on a cancel too: the drop did not happen.
      projectMoveRequested = true;
      requestMove(activeId, landed).catch((err) => {
        onOperationError?.(err instanceof Error ? err.message : 'Move failed');
      });
    };

    // ── Whole-folder drag (chip) ── The active id is the `group:<gid>:<tier>`
    // sentinel that stood in for the collapsed subtree. Its FINAL tier is simply the
    // tier ref that now holds it (dragOver moved it cross-tier; same-tier position was
    // reflected by the strategy's slot). Expand the sentinel back to the ordered
    // members at its landing spot, retier any member whose tier changed, and persist.
    // A same-tier drop inside ANOTHER project's run moves the folder to that project
    // (a folder belongs to one project, so the old "a group can span projects" scope
    // cut no longer applies); without it the project clustering snapped the folder
    // straight back to where it came from.
    if (isGroupSentinel(activeId)) {
      if (!collapsed || collapsed.members.length === 0) return;
      const orderedMembers = collapsed.members;
      const memberSet = new Set(orderedMembers);

      // The sentinel's final tier = whichever live ref contains it.
      const overTier: FocusTier = finalTierOf(activeId) ?? 'satellite';

      const gid = collapsed.gid;
      const ownProject = projectGroupKey(folderMeta?.[gid]?.project ?? pinnedTaskMap.get(orderedMembers[0])?.project);
      const sameTier = snapTierOf(activeId) === overTier;

      // Live global order (sentinel present once, members already collapsed out).
      const liveGlobal = globalOrder(finalArr);

      // A drop onto a real row. Same tier: the slot dnd-kit previewed, i.e. the
      // dragged item takes that row's index (below it when coming from above, above
      // it when coming from below), the same splice the card reorder does. Before,
      // the folder always went ABOVE the row, one slot short of the preview whenever
      // it was dragged down. Cross tier: dragOver already put it right above the row.
      let ordered = liveGlobal;
      if (overId !== activeId && !DROP_ZONE_TIERS[overId] && !memberSet.has(overId) && liveGlobal.includes(overId)) {
        if (sameTier) {
          const ai = liveGlobal.indexOf(activeId);
          const oi = liveGlobal.indexOf(overId);
          ordered = [...liveGlobal];
          ordered.splice(ai, 1);
          ordered.splice(oi, 0, activeId);
        } else {
          ordered = liveGlobal.filter((id) => id !== activeId);
          ordered.splice(ordered.indexOf(overId), 0, activeId);
        }
      }

      // A same-tier drop in ANOTHER project's run (the label above the slot names it)
      // moves the folder to that project. A gesture that ended where it began moves
      // nothing, and an aimed-at label decides its side by direction, like a card's.
      if (sameTier && !headerTier && tierViewMode(overTier) === 'project') {
        let landed: string | null = null;
        if (overId !== activeId) {
          landed = runAbove(ordered, ordered.indexOf(activeId), overTier);
        } else {
          const netDrop = Math.hypot(event.delta?.x ?? 0, event.delta?.y ?? 0);
          const aim = netDrop >= (active.rect.current.initial?.height ?? 30) / 2 ? lastNamedOver : null;
          const row = aim !== null ? liveGlobal.indexOf(aim) : -1;
          if (row !== -1 && aim !== null) {
            landed = isTierLabelId(aim) && liveGlobal.indexOf(activeId) > row
              ? runAbove(liveGlobal, row - 1, overTier)
              : runAbove(liveGlobal, row, overTier);
          }
        }
        if (landed !== null && !sameProjectKey(landed, ownProject)) {
          void requestMoveFolderRef.current?.(gid, landed);
        }
      }

      // Retier members whose ORIGINAL tier differs from the drop tier.
      for (const mid of orderedMembers) {
        const cur: FocusTier = snapTierOf(mid) ?? 'satellite';
        if (cur !== overTier) onSetTier?.(mid, overTier);
      }

      // Expand: swap the sentinel for the ordered member block; drop any stray member.
      // Other groups' sentinels ride along in `ordered` — taskIdsOnly drops them.
      const newOrder = ordered.flatMap((id) => id === activeId ? orderedMembers : (memberSet.has(id) ? [] : [id]));
      // Lines anchored to a member move with the BAND, not the block.
      reanchorSeps(snapTierOf(orderedMembers[0]), orderedMembers);
      const folderOrder = taskIdsOnly(newOrder);
      onReorderPinned?.(persisted(folderOrder, sameTier ? reorderIn(overTier, folderOrder) : undefined));
      return;
    }

    // Check if item came from Recent section
    const isFromRecent = snap.recent?.includes(activeId) ?? false;

    // ── Which folder the card lands in ── Read off the frame the user saw, by the rule
    // the collision and the lit row used (cardLanding): the landing tier's drawn rows
    // with the card at its slot. A tier heading or a drop zone means the tier's end,
    // loose. Then FALL THROUGH to the tier-move / reorder logic, which writes where the
    // card sits. A card from Recent is only pinned (its slot is an artifact, see
    // maybeMoveProject); one on its folder's chip went through `into:` above.
    if (!isFromRecent && pinnedTaskMap.has(activeId)) {
      const own = pinnedTaskMap.get(activeId)?.group_id || undefined;
      const landing = ((): string | undefined | null => {
        if (headerTier || DROP_ZONE_TIERS[overId]) return undefined;
        const origin = snapTierOf(activeId);
        const tier = overId === activeId ? finalTierOf(activeId) : (snapTierOf(overId) ?? finalTierOf(activeId));
        const rules = tier ? slotRulesRef.current?.(tier) : null;
        if (!tier || !rules) return null;
        const sortable = active.data.current?.sortable as { containerId?: string; items?: string[] } | undefined;
        const drawn = sortable?.containerId === tier && sortable.items ? sortable.items : null;
        let arr = tier === origin && drawn ? [...drawn] : [...finalArr(tier)];
        const ai = arr.indexOf(activeId);
        const oi = overId === activeId ? -1 : arr.indexOf(overId);
        if (ai !== -1 && oi !== -1 && ai !== oi) arr = arrayMove(arr, ai, oi);
        if (drawn) { const seen = new Set(drawn); arr = arr.filter((id) => id === activeId || seen.has(id)); }
        const at = arr.indexOf(activeId);
        return at === -1 ? null : cardLanding(arr, at, rules).folder;
      })();
      // null = no frame to read: the card keeps its folder.
      staysInOwnFolder = !!own && (landing === own || landing === null);
      if (landing && landing !== own) fileTo = landing;
      if (own && landing === undefined && onUngroupTask) {
        // Out of its folder, loose. Once the handler has run (the tier-move / reorder
        // logic below repositions the card), unless it also moved the card to another
        // project: that move takes it out of the folder server-side, and a separate
        // ungroup refetches the list, which could be answered before the move was
        // written and drew the card back in its old project for a second or two.
        queueMicrotask(() => { if (!projectMoveRequested) onUngroupTask(activeId); });
      }
    }
    // A card going into ANOTHER folder is filed there (requestFileIntoFolder: a folder
    // of another project asks first, and Cancel changes nothing) and its place is
    // written in the same breath, the same render when nothing asks, so it never shows
    // first in the folder before it moves to where it was dropped.
    const commit = (persist: () => unknown) => {
      const fileInto = requestFileIntoFolderRef.current;
      if (!fileTo || !fileInto) { persist(); return; }
      const project = folderMeta?.[fileTo]?.project ?? tasks.find((t) => t.group_id === fileTo)?.project ?? '';
      fileInto(activeId, { groupId: fileTo, project }, persist)
        .catch((err) => { onOperationError?.(err instanceof Error ? err.message : 'Move failed'); });
    };

    // Build global pinned order from live tier refs, optionally adjusting the
    // active item's position within a tier to match the final drop target. The tier
    // arrays carry group chip sentinels (they're real SortableContext items) — they
    // take part in the splice so a drop ONTO a chip lands above that group, then
    // taskIdsOnly strips them from what gets persisted.
    const buildOrderFromRefs = (adjustInTier?: FocusTier) => {
      const arrs = new Map<FocusTier, string[]>();
      for (const tier of snap.tiers.keys()) arrs.set(tier, [...finalArr(tier)]);
      if (adjustInTier && activeId !== overId) {
        const arr = arrs.get(adjustInTier) ?? [];
        const ai = arr.indexOf(activeId);
        const oi = arr.indexOf(overId);
        if (ai !== -1 && oi !== -1 && ai !== oi) {
          arr.splice(ai, 1);
          arr.splice(oi, 0, activeId);
        }
      }
      return taskIdsOnly([...arrs.values()].flat());
    };

    // When over === active, collision detected the dragged card itself (its center
    // follows the pointer). handlePinnedDragOver may have moved it cross-tier —
    // check live refs to persist that move.
    if (activeId === overId) {
      const currentTier = finalTierOf(activeId);
      if (isFromRecent) {
        if (currentTier) {
          const order = persisted(buildOrderFromRefs());
          pinIntoTier(activeId, currentTier, order);
          maybeMoveProject(currentTier, finalArr(currentTier), /* evidence */ 'none');
        }
      } else {
        const origTier: FocusTier = snapTierOf(activeId) ?? 'satellite';
        if (currentTier && origTier !== currentTier) {
          commit(() => {
            // Lines live in the tier arrays now — their post-move anchors are read
            // straight off the final frames (both tiers), not rule-5-walked.
            syncCustomSepAnchors([
              { tier: origTier, arr: finalArr(origTier) },
              { tier: currentTier, arr: finalArr(currentTier) },
            ], [activeId]);
            return onSetTier?.(activeId, currentTier, persisted(buildOrderFromRefs()));
          });
        } else if (fileTo) {
          commit(() => {});
        }
        // dnd-kit had no row to name at the drop (`over` is the dragged card, whose
        // centre follows the pointer). TWO independent questions decide what may be
        // read here, and conflating them is what shipped the bug twice:
        //
        // WHETHER anything at all: the dragged node's net translation. A gesture that
        // ends where it began is not a request to move anything — that covers the 12px
        // twitch (TRAVELS 24px, NETS 0) and, just as importantly, an aim at another run
        // followed by a change of mind, where the aim record below IS populated and must
        // be vetoed. Half a row is the cutoff: a drop that changed nothing about where
        // the card sits cannot have been a request to change its project.
        //
        // WHAT is read: never the at-rest array for a SAME-tier drop. `finalArr` is
        // still the order the tier had before the gesture (invariant #3: same-tier drags
        // never mutate it), so the neighbour walk re-reads where the card already lived,
        // and for the FIRST card of a run `prev` answers "the run ABOVE you". Net
        // displacement cannot see that, because it only ever decided WHETHER: 40px of
        // purely HORIZONTAL slip clears half a row while telling you nothing about which
        // vertically-stacked run you are in, and the walk then reprojected the task
        // backwards (ratcheted: "a sideways slip on the first card of a project run").
        // So a same-tier self-drop gets 'aim' only — the row dnd-kit named while the
        // user was aiming, or nothing. A CROSS-tier self-drop keeps 'aim+slot': dragOver
        // really did splice the card into the destination array, so its neighbours are
        // genuine evidence of the run it landed in.
        const netDrop = Math.hypot(event.delta?.x ?? 0, event.delta?.y ?? 0);
        const halfRow = (active.rect.current.initial?.height ?? 40) / 2;
        if (currentTier) {
          const retiered = origTier !== currentTier;
          maybeMoveProject(
            currentTier, finalArr(currentTier),
            /* evidence */ !retiered && netDrop < halfRow ? 'none' : (retiered ? 'aim+slot' : 'aim'),
          );
        }
      }
      return;
    }

    if (isFromRecent) {
      // Target tier: explicit drop-zone → over-card's tier → where dragOver last
      // placed the dragged card (see the pinned-to-pinned note below).
      const targetTier = DROP_ZONE_TIERS[overId] ?? snapTierOf(overId) ?? finalTierOf(activeId);
      if (!targetTier) return;
      // Pin and select the target tier together, then persist its dropped order.
      const order = persisted(buildOrderFromRefs());
      pinIntoTier(activeId, targetTier, order);
      maybeMoveProject(targetTier, finalArr(targetTier), /* evidence */ 'none');
      return;
    }

    // Existing pinned-to-pinned logic
    const origTier: FocusTier = snapTierOf(activeId) ?? 'satellite';
    // Over-target resolution: explicit drop-zone → the over-card's tier → where
    // dragOver last placed the dragged card. The third leg matters for small
    // targets: over an EMPTY tier's low zone, the release collision can land on
    // a non-tier element just below (e.g. a Recent card) even though the live
    // preview already moved the card into the tier — without the finalTierOf
    // fallback that move silently reverted on drop (mirrors the self-drop branch).
    const targetTier = DROP_ZONE_TIERS[overId] ?? snapTierOf(overId) ?? finalTierOf(activeId) ?? 'satellite';

    if (origTier !== targetTier || headerTier) {
      // Replicate the tier array buildOrderFromRefs persists (same ai/oi splice) so
      // the landing slot can be read. A tiny duplication on purpose: buildOrderFromRefs
      // flattens every tier and strips sentinels, and inference needs one tier's ids
      // WITH its sentinels.
      const arr = [...finalArr(targetTier)];
      const ai = arr.indexOf(activeId);
      const oi = arr.indexOf(overId);
      if (ai !== -1 && oi !== -1 && ai !== oi) {
        arr.splice(ai, 1);
        arr.splice(oi, 0, activeId);
      }
      commit(() => {
        // Lines in both tiers re-anchor to the final frames (the origin lost a card,
        // the target gained one at the landing slot). The origin filter covers the
        // no-hover drop where dragOver never moved the card out of its live array.
        syncCustomSepAnchors([
          { tier: origTier, arr: finalArr(origTier).filter((id) => id !== activeId) },
          { tier: targetTier, arr },
        ], [activeId]);
        const order = buildOrderFromRefs(targetTier);
        return origTier !== targetTier
          ? onSetTier?.(activeId, targetTier, persisted(order))
          : onReorderPinned?.(persisted(order, reorderIn(targetTier, order)));
      });
      maybeMoveProject(targetTier, arr);
      return;
    }

    // Same-container reorder. DnD Kit exposes the rendered subset; replace only
    // those slots so a filter cannot silently move hidden pins.
    const visibleIds = (active.data.current?.sortable as { items?: string[] } | undefined)?.items;
    if (!visibleIds) return;
    const oldIndex = visibleIds.indexOf(activeId);
    const newIndex = visibleIds.indexOf(overId);
    if (oldIndex === -1 || newIndex === -1) return;
    const reorderedVisible = [...visibleIds];
    reorderedVisible.splice(oldIndex, 1);
    reorderedVisible.splice(newIndex, 0, activeId);

    const completeTier = snap.tiers.get(origTier) ?? [];
    const visibleSet = new Set(visibleIds);
    let visibleIndex = 0;
    const reorderedTier = completeTier.map((id) =>
      visibleSet.has(id) ? reorderedVisible[visibleIndex++] : id
    );
    const newOrder = [...snap.tiers.keys()].flatMap((tier) =>
      tier === origTier ? reorderedTier : (snap.tiers.get(tier) ?? [])
    );
    maybeMoveProject(origTier, reorderedTier);
    commit(() => {
      // Anchors from the final frame: a card that pushed a line aside really is on
      // the other side of it now (the strategy's preview was the truth).
      syncCustomSepAnchors([{ tier: origTier, arr: reorderedTier }]);
      const order = taskIdsOnly(newOrder);
      return onReorderPinned?.(persisted(order, reorderIn(origTier, order)));
    });
  }, [holdScrollAnchor, pinnedTaskIds_arr, onReorderPinned, onSetTier, pinIntoTier, clearDragState, folderMeta, onUngroupTask, onUnpinTask, overUnpinZone, pinnedCardIds, tasks, DROP_ZONE_TIERS, tierViewMode, pinnedTaskMap, onOperationError, separators, persistSeparators, sepReanchor, syncCustomSepAnchors, setTierSort, showSortToast, customTiers]);

  /** Every live project group key: real project names + '' when Inbox exists. */
  // Same projects, same set: the prune below runs on a project appearing or leaving, never on
  // every task update (each one set two states for nothing and drew the panel a second time).
  const liveGroupKeys = useSameSet(useMemo(() => {
    const keys = new Set<string>();
    for (const t of tasks) keys.add(projectGroupKey(t.project));
    return keys;
  }, [tasks]));

  // Prune orphaned collapse keys (same self-heal shape as the ct_* prune above).
  // Two sources of orphans: keys for projects that were renamed/deleted, and
  // pre-refactor `Category/Project` composite keys that nothing ever cleaned up.
  // They're not just dead weight — `allCollapsed` requires EVERY live group key
  // to be present, and "collapse all" writes only live keys, so a stored orphan
  // was harmless there, but a stale '' (Inbox) key kept Inbox folded even after
  // its tasks moved away and it stopped rendering a header to un-collapse.
  useEffect(() => {
    if (loading || tasks.length === 0) return;
    setRunFolds((prev) => {
      const next = pruneFolds(prev, (key) => liveGroupKeys.has(foldedId(key)));
      if (next !== prev) saveFolds(LS_RUN_FOLDS_KEY, next);
      return next;
    });
    // The list's own set too: an opened name left behind by a rename would open a
    // later project that reuses it.
    setListOpen((prev) => {
      const stale = [...prev].filter((k) => !liveGroupKeys.has(k));
      if (stale.length === 0) return prev;
      const next = new Set(prev);
      for (const k of stale) next.delete(k);
      return saveListOpen(next);
    });
  }, [loading, tasks.length, liveGroupKeys]);

  // ── The ONE board predicate (spec 4.6, 5.6, 5.7) ──
  //
  // Every surface (the list, the pin area, tier views, Recent, search, counts,
  // the footer and the focus-override reasons) asks filter-predicate's
  // passesChips, so a chip means the same thing in every view (D10). What stays
  // local is the completion / parking grace: a row just completed or set to
  // Waiting stays for its exit animation before the Status rule takes it out.
  // ── Status sections (status-sections.ts) ──
  // With the Status rule covering every open phase, the view draws its tasks under status
  // headings: Watching and Needs you on top (drawn by StatusSections, so the list
  // below leaves them out), the list itself as Working, Waiting and Completed
  // folded under it. A Status pick narrower than Open shows exactly what it names,
  // with no sections; a watched task stays on top either way. A search ranks
  // everything in one list. Recent is one flat list of what was opened, with no sections.
  const isRecentView = effectiveSection === 'recent';
  const sectionsActive = !isSearchMode && statusOnSections && !isRecentView;
  /** Flat draws Needs you as its own section; By project keeps those rows in the list. */
  const needsSection = sectionsActive && panelDesign === 'status';
  // Open and fold by the one fold rule (section-fold-rule.ts): Watching and Needs you keep the
  // user's choice, the rest fold by default and fold again 60 s after the user's last action in the panel.
  const sectionFolds = useFoldStore(LS_STATUS_SECTIONS_KEY, statusSectionFoldKind, undefined, !jumpLive);
  const sectionOpen = useMemo(() => statusSectionsOpen(sectionFolds.store), [sectionFolds.store]);
  const sectionOpenRef = useRef(sectionOpen);
  sectionOpenRef.current = sectionOpen;
  const setSectionFold = sectionFolds.setOpen;
  const setSectionOpenTo = useLeanCallback((key: StatusSectionKey, open: boolean) => setSectionFold(key, open), [setSectionFold]);
  // Inside a project jump the sections fold on the jump's own store, never the saved one.
  const jumpOpen = useMemo(() => statusSectionsOpen(jumpFolds.store), [jumpFolds.store]);
  const shownSectionOpen = jumpLive ? jumpOpen : sectionOpen;
  const toggleJumpFold = jumpFolds.toggle;
  const toggleStatusSection = useLeanCallback((key: StatusSectionKey) => {
    if (jumpLiveRef.current) { toggleJumpFold(key); return; }
    setSectionOpenTo(key, !sectionOpenRef.current[key]);
  }, [setSectionOpenTo, toggleJumpFold]);
  /** Open one section for a locate: the jump's own store while a jump is on, else the saved one. */
  const openStatusSection = useLeanCallback((key: StatusSectionKey) => {
    // An open auto fold still hears it: its time starts again for the row shown.
    if (jumpLiveRef.current) openJumpFolds(key, true);
    else setSectionOpenTo(key, true);
  }, [setSectionOpenTo, openJumpFolds]);
  /** The Limited summary's click: open the section holding them, then bring its heading into view. */
  // A count of the Limited summary: open its section, bring its first row into view and mark its
  // rows a moment (state, so a re-render keeps the mark).
  const [limitFlash, setLimitFlash] = useState<ReadonlySet<string>>(() => new Set());
  // The way to drop the timer that ends the mark. The end waits for his typing (laterWhenNotTyping).
  const limitFlashTimer = useRef<(() => void) | null>(null);
  const limitLanding = useRef<(() => void) | null>(null);
  const showLimitedSection = useLeanCallback((key: StatusSectionKey, taskIds: string[]) => {
    openStatusSection(key);
    setLimitFlash(new Set(taskIds));
    limitFlashTimer.current?.();
    limitFlashTimer.current = laterWhenNotTyping(() => setLimitFlash(new Set()), LIMIT_FLASH_MS);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      // One landing at a time: two clicks within these frames would otherwise leave the first holding.
      limitLanding.current?.();
      limitLanding.current = null;
      // The topmost of the rows on screen in the section it opened, whatever order the ids came in:
      // scrolling to a lower one would push the rows above it out of view. Only that section's rows:
      // a row of the same task elsewhere (Watching, or the section it moved to) is not one it led to.
      const firstLed = () => taskIds
        .map((id) => document.querySelector<HTMLElement>(`[data-testid="status-section-${key}-rows"] .status-section-card[data-task-id="${window.CSS.escape(id)}"]`))
        .filter((el): el is HTMLElement => !!el)
        .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))[0] ?? null;
      const first = firstLed();
      // None of them drawn: to the section's heading, his own scroll done for him (the keepers told).
      if (!first) { const heading = document.querySelector(`[data-testid="status-section-${key}"]`); if (heading) jumpTo(heading, { block: 'start', behavior: 'smooth' }); return; }
      // To the top, just under the stuck headings (the card's scroll margin), held there while the
      // rows are marked: the rows it led to come first in what the user sees, never mid-list under
      // unrelated ones. Not a smooth scroll: on a busy Home a row landing above ends one partway (the
      // list's scroll anchor corrects for it), and the jump stopped rows short (CI 2026-11-18). Any
      // input of the user's ends the hold at once. When the held row leaves (another session's task
      // continued or went), the hold moves to the next of the rows it led to, which takes its place.
      limitLanding.current = landOnRow(first, { focus: false, settleMs: LIMIT_FLASH_MS, topPx: parseFloat(getComputedStyle(first).scrollMarginTop) || 0, follow: firstLed });
    }));
  }, [openStatusSection]);
  useEffect(() => () => { limitFlashTimer.current?.(); limitLanding.current?.(); }, []);
  // Each task's usage-limit wait as last announced (one subscription for the whole list): a row
  // turns to Continuing the moment its continue goes in, before its stored status is derived again.
  const [limitLive, setLimitLive] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEvent('session:usage-limit', (data) => {
    const d = data as { taskId?: string; usageLimit?: { state?: string } | null } | null;
    if (!d?.taskId || !('usageLimit' in d)) return;
    const state = d.usageLimit?.state ?? 'gone';
    setLimitLive((prev) => (prev.get(d.taskId!) === state ? prev : new Map(prev).set(d.taskId!, state)));
  });
  /** The section each task was drawn in last render: one completed or parked from a
   *  section stays there through its exit grace instead of popping into the list. */
  const lastPlaceRef = useRef<Map<string, DrawnSectionKey>>(new Map());
  /** The completed archive, fetched once a Completed section's "Show more" runs past the loaded rows. */
  const [archiveAsked, setArchiveAsked] = useState(false);
  const askArchive = useLeanCallback(() => setArchiveAsked(true), []);
  const heldInGrace = useLeanCallback(
    (t: Task) => keepWhileCompleting(t) || keepWhileParking(t),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recentTick re-runs the grace check
    [keepWhileCompleting, keepWhileParking, recentTick],
  );
  /** Drawn by a status section (Watching, Needs you, Background, or one it holds through its exit grace), so the list leaves it out. */
  const inTopSection = useLeanCallback((t: Task): boolean => {
    if (isSearchMode) return false;
    if (isWatched(t)) return true;
    if (!sectionsActive) return false;
    // Background draws its open tasks whatever their state (status-sections.ts isBackground).
    if (isBackground(t)) return true;
    return (needsSection && (taskNeedsAction(t) || stateSectionOf(t) === 'needs')) || (lastPlaceRef.current.has(t.id) && heldInGrace(t));
  }, [isSearchMode, sectionsActive, needsSection, heldInGrace]);

  const passesBoard = useLeanCallback((t: Task): boolean => {
    if (inTopSection(t)) return false;
    if (sectionsActive && hiddenAsWaiting(t) && !keepWhileParking(t)) return false;
    if (passesChips(t, boardEvalCtx)) return true;
    return (keepWhileCompleting(t) || keepWhileParking(t)) && passesChips(t, boardEvalCtx, { except: 'status' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recentTick re-runs the grace check
  }, [boardEvalCtx, keepWhileCompleting, keepWhileParking, recentTick, inTopSection, sectionsActive, hiddenAsWaiting]);

  // Publish the predicate for the focus-override effect OUTSIDE render. A layout
  // effect, NOT useEffect: the consumer is a passive effect declared EARLIER in
  // this component, and passive effects run in declaration order, so a passive
  // publish would hand it the PREVIOUS commit's predicate (measured: that made
  // pinned-drag-storm.spec.ts fail every run via a React #185 loop).
  useLayoutEffect(() => { passesBoardRef.current = passesBoard; }, [passesBoard]);

  const filterResult = useMemo(() => {
    // SYNC: the focus effect's wouldBeHidden reads the same passesBoard.
    const overrideIds = new Set([focusOverrideRef.current, fadingOverrideRef.current]);
    const matchedList = tasks.filter((t) => overrideIds.has(t.id) || passesBoard(t));
    // matchedIds: the REAL hits, the focus-override row excluded (4.6).
    const matchedIds = new Set<string>();
    for (const t of matchedList) if (!overrideIds.has(t.id) || passesBoard(t)) matchedIds.add(t.id);
    // contextIds: descendants pulled in for HIERARCHY CONTEXT only. They are
    // RENDERED but are not hits: only the completed and Waiting hiding applies.
    // A subtask a status section draws above stays there, not under its parent here.
    const result = withSubtaskContext(tasks, matchedList, (t) =>
      (showCompleted || t.status !== 'done' || keepWhileCompleting(t))
      && (!hiddenAsWaiting(t) || keepWhileParking(t))
      && !inTopSection(t));
    return { list: result, matchedIds };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focusOverrideRef/fadingOverrideRef read via _overrideTick
  }, [tasks, showCompleted, passesBoard, hiddenAsWaiting, keepWhileParking, keepWhileCompleting, filterClock, _overrideTick, recentTick, inTopSection]);

  // Read here, not further down: the dedupe memo below is the first consumer.
  const filterOverrideId = focusOverrideRef.current;
  const fadingOverrideId = fadingOverrideRef.current;
  /** Real hits only: what counts report. */
  const matchedIds = filterResult.matchedIds;

  // Whether a completed task will actually disappear after the grace period:
  // drives the exit animation (search keeps completed rows, so none there).
  const completedWillHide = !showCompleted && !isSearchMode;
  // The Waiting twin, and one answer for every row: "is this row on its way out?"
  const waitingWillHide = !waitingRevealed && !isSearchMode;
  const isRowVanishing = useLeanCallback((t: Task): boolean => graceExiting && (
    (recentlyCompletedRef.current.has(t.id) && completedWillHide)
    || (recentlyParkedRef.current.has(t.id) && waitingWillHide)
  ), [graceExiting, completedWillHide, waitingWillHide]);

  // The list arrives with a recent window of completed tasks (useTasks); the
  // first view that shows completed rows loads the rest of the archive once.
  const tasksStore = useTasksContextSafe();
  // An open Completed section shows the archive too (its count already includes it).
  const wantsCompletedArchive = showCompleted || isSearchMode
    || (!sectionsActive && filterState.status.includes('COMPLETE'))
    || (sectionsActive && archiveAsked);
  const archiveLoading = useArchiveFetch(wantsCompletedArchive, tasksStore);

  // Focus-override reasons in the chips' own words (5.12), one Show per reason.
  const overrideReasonTaskId = filterOverrideId || fadingOverrideId;
  const filterOverrideReasons = useMemo(() => {
    if (!overrideReasonTaskId) return undefined;
    const task = tasks.find((t) => t.id === overrideReasonTaskId);
    if (!task) return undefined;
    // The reasons read the rule of the list that draws the row (viewRuleOptions): a search shows
    // every task past the defaults nobody chose, and the status sections draw every phase, so
    // neither names a chip that does not hide the task there (a clicked hit, a Waiting task).
    const reasons = isSearchMode
      ? hiddenByReasons(task, filterEvalCtx, homeFilters.lists, viewRuleOptions(filterEvalCtx, 'search'))
      : sectionsActive
        ? hiddenByReasons(task, filterEvalCtx, homeFilters.lists, viewRuleOptions(filterEvalCtx, 'sections'))
        : hiddenByReasons(task, boardEvalCtx, homeFilters.lists);
    if (reasons.length === 0) return undefined;
    return { task, reasons };
  }, [overrideReasonTaskId, tasks, isSearchMode, sectionsActive, filterEvalCtx, boardEvalCtx, homeFilters.lists]);
  // A locate of a task someone else just made shows the reasons; only a creation here gets the pill.
  const overrideCreated = !!filterOverrideReasons && createdOverrideRef.current === filterOverrideReasons.task.id
    && isJustCreated(filterOverrideReasons.task.created_at);
  const { showTask } = homeFilters;
  // Show widens the chip, then locates the task again where the wider list draws it: that opens
  // the fold or section holding it and scrolls to it, so the row stays in view (it may move, as a
  // row past the chips leads its section and a hit takes its place in it).
  // The override goes at once (no fade): while it still drew the row, the locate would take the
  // row for one on screen and leave the fold the wider list puts it in shut. A reason left (two
  // chips hid it) brings the override back with that reason alone.
  // One way in for every Show (the row's line, the created-outside toast). A search draws the hit
  // itself, and a row fading out belongs to a task no longer open: neither locates again.
  const showPastChips = useLeanCallback((task: Task, dims: readonly FilterDim[], origin: FilterOrigin) => {
    showTask(task, dims, origin);
    if (isSearchMode || task.id !== focusedTaskId) return;
    if (fadingTimerRef.current) { fadingTimerRef.current(); fadingTimerRef.current = null; }
    focusOverrideRef.current = null;
    fadingOverrideRef.current = null;
    setOverrideTick((n) => n + 1);
    startTransition(() => setRelocateTick((n) => n + 1));
  }, [showTask, isSearchMode, focusedTaskId]);
  const showOverrideDim = useLeanCallback((dim: FilterDim) => {
    if (filterOverrideReasons) showPastChips(filterOverrideReasons.task, [dim], 'override');
  }, [filterOverrideReasons, showPastChips]);
  const filterOverrideNode = filterOverrideReasons
    ? <FilterOverrideReasons reasons={filterOverrideReasons.reasons} created={overrideCreated} onShow={showOverrideDim} />
    : undefined;
  useCreatedOutsideToast(overrideCreated ? filterOverrideReasons : undefined, showPastChips);

  // --- Search filtering: search spans the WHOLE task set ---
  // Search honors every chip the user added and bypasses only the defaults
  // nobody chose (Status open, Date Available now; spec 5.7, D11): typing a
  // title you know exists must find it, and the Date default hides any task
  // whose start date is still in the future.
  const searchMatches = useMemo(() => {
    if (!isSearchMode) return filterResult.list;

    const eligibleTasks = tasks.filter((t) => passesChips(t, filterEvalCtx, { bypassDefaults: true }));
    const lowerQuery = deferredSearchQuery.trim().toLowerCase();
    // Keep the urgent pass on small metadata fields; descriptions and summaries can
    // contain enough text to block an input frame across a large task collection.
    // `created:…` / `updated:…` name the task's own dates, which are never stored as tags.
    const metadataMatches = eligibleTasks.filter((t) => taskMatchesLiterally(t, lowerQuery) || taskMatchesDateTag(t, lowerQuery))
      .sort((a, b) => Number(taskMatchesCeoName(b, lowerQuery)) - Number(taskMatchesCeoName(a, lowerQuery)));

    if (!searchResults) {
      const metadataTaskIds = new Set(metadataMatches.map((task) => task.id));
      return [
        ...metadataMatches,
        ...eligibleTasks.filter((task) =>
          !metadataTaskIds.has(task.id)
          && taskReferenceMatchField(task, deferredSearchQuery) !== null
        ),
      ];
    }

    // Direct metadata matches (literal substring of what the user typed) rank BEFORE
    // the semantic pass: the search service caps its global candidate pool before these
    // client-only filters run, so an appended exact-title hit could land past the
    // slice(0,40) render cap and never mount. Metadata-first also matches the
    // no-server fallback above, so arriving semantic results refine the tail instead
    // of reshuffling the head. Reference ownership remains server-authoritative
    // because local session fields can be stale.
    //
    // No open-before-done partition on top:
    // order is pure relevance rank, so a completed task that IS the best match
    // ranks above barely-relevant open ones. Live work stays competitive via
    // the server's completedLivenessPenalty (core/search.ts):
    // stale completed matches sink within their coverage tier, strong exact
    // matches are structurally exempt.
    const serverMatches = mapServerTaskSearchResults(
      eligibleTasks,
      searchResults.map((result) => result.taskId),
    );
    const metadataTaskIds = new Set(metadataMatches.map((task) => task.id));
    return [
      ...metadataMatches,
      ...serverMatches.filter((task) => !metadataTaskIds.has(task.id)),
    ].filter((task) => !inLinkAnswer.has(task.id));
  }, [tasks, filterResult.list, isSearchMode, deferredSearchQuery, searchResults, filterEvalCtx, inLinkAnswer]);

  // Completed results (search only): a finished task must be findable by its own
  // title (hiding an exact title match with nothing on screen saying so reads as
  // a missing task), but a broad query must not bury live work under
  // strikethrough history. So up to three completed title hits show inline after
  // the open ones, other completed hits that show the query wait behind
  // "Completed (N)", and loose ones behind the "✓ Done N" chip, which reveals
  // everything in PURE relevance order. Both reveals are
  // per-search. See arrangeSearchResults in search-relevance.ts.
  // Tasks completed THIS session keep their grace slot in the open list so
  // checking a box in search results doesn't rip the row out from under the
  // cursor (same recentlyCompleted grace the plain list uses).
  const searchOpenMatches = useMemo(
    () => searchMatches.filter((t) => t.status !== 'done' || recentlyCompletedRef.current.has(t.id)),
    [searchMatches],
  );
  const [showDoneResults, setShowDoneResults] = useState(false);
  // Include Complete lives in the filter row and only while Status is default (5.7).
  const statusIsDefault = isDefaultStatus(filterState.status);
  useEffect(() => {
    if (!isSearchMode) setShowDoneResults(false);
  }, [isSearchMode]);

  // Server hits that don't show the query in their own text fold into one
  // "Related (N)" row; a quick-lane hit never folds.
  const [showRelatedResults, setShowRelatedResults] = useState(false);
  const [showCompletedResults, setShowCompletedResults] = useState(false);
  useEffect(() => { setShowRelatedResults(false); setShowCompletedResults(false); }, [deferredSearchQuery]);
  // The server hits that show the query in their own text (the rest fold under Related).
  const searchEvidenced = useMemo(
    () => new Set(searchResults?.filter((result) => result.showsQuery).map((result) => result.taskId)),
    [searchResults],
  );
  const searchSplit = useMemo(() => {
    if (!isSearchMode) return { primary: searchOpenMatches, completed: [] as Task[], related: [] as Task[], looseDone: 0 };
    const lowerQuery = deferredSearchQuery.trim().toLowerCase();
    const openIds = new Set(searchOpenMatches.map((task) => task.id));
    const evidenced = searchEvidenced;
    const isLiteral = (task: Task) => taskMatchesLiterally(task, lowerQuery) || taskMatchesDateTag(task, lowerQuery);
    return arrangeSearchResults(searchMatches, {
      isOpen: (task) => openIds.has(task.id),
      isLiteral,
      // Before the server answers, every match is a literal hit or an exact reference.
      showsQuery: (task) => !searchResults || isLiteral(task) || evidenced.has(task.id),
      titlePosition: (task) => {
        const at = task.title.toLowerCase().indexOf(lowerQuery);
        return at < 0 ? Infinity : at;
      },
      completedAt: (task) => task.completed_at,
    }, showDoneResults || !statusIsDefault, linkAnswered);
  }, [linkAnswered, searchOpenMatches, searchMatches, showDoneResults, statusIsDefault, isSearchMode, searchResults, searchEvidenced, deferredSearchQuery]);
  // Include Complete (C56) counts every completed hit of the search, inline,
  // folded or loose: it is the one switch that brings them all in rank order.
  const searchDoneCount = isSearchMode ? searchMatches.length - searchOpenMatches.length : 0;

  // Counts and cross-section visibility use the complete match set, but the main
  // list mounts a bounded number of rows so neither search phase can stall typing.
  const searchFiltered = useMemo(
    () => searchSplit.primary.slice(0, 40),
    [searchSplit],
  );
  const searchCompletedRows = useMemo(
    () => (showCompletedResults ? searchSplit.completed.slice(0, 40) : []),
    [searchSplit, showCompletedResults],
  );
  const searchRelatedRows = useMemo(
    () => (showRelatedResults ? searchSplit.related.slice(0, 40) : []),
    [searchSplit, showRelatedResults],
  );

  // Count of search results (for display) — counts what the list SHOWS; the
  // Done chip and the Completed / Related rows carry the hidden remainder.
  const searchResultCount = isSearchMode
    ? searchSplit.primary.length
      + (showCompletedResults ? searchSplit.completed.length : 0)
      + (showRelatedResults ? searchSplit.related.length : 0)
    : null;

  // Pinned membership and ordering stay based on the complete tier arrays. Filters only
  // constrain the rendered IDs so hidden cards keep their stable pin position.
  //
  // The same board predicate as the list, so a Project chip scopes the pin area,
  // Pinned, the tier views and Recent too (spec D10, 4.3).
  // FROZEN during a pinned drag: this membership set derives from the live
  // `tasks` array, so external churn (WS echoes / refetches) would otherwise
  // change the SortableContext items / remount cards mid-drag (→ React #185 via
  // dnd-kit useRect). Tier ORDER is separately frozen by the drag ref
  // (dragTierIdsRef) — freezing membership here completes the invariant.
  // The focus-override task (a locate, or a task created under the chips, 5.11)
  // stays in its tier too, so a Pinned or tier view keeps it on screen with its
  // reasons; it is never a hit, so the counts below leave it out (4.6).
  const overrideOnlyIds = useMemo(() => {
    const ids = new Set<string>();
    for (const id of [filterOverrideId, fadingOverrideId]) {
      const t = id ? tasks.find((x) => x.id === id) : undefined;
      if (t && !passesBoard(t)) ids.add(t.id);
    }
    return ids;
  }, [filterOverrideId, fadingOverrideId, tasks, passesBoard]);
  const visibleTaskIdsLive = useMemo(
    () => new Set(
      (isSearchMode ? searchMatches : tasks.filter((t) => overrideOnlyIds.has(t.id) || passesBoard(t))).map((task) => task.id),
    ),
    [tasks, isSearchMode, searchMatches, passesBoard, overrideOnlyIds],
  );
  const visibleTaskIds = useFrozenWhile(visibleTaskIdsLive, isPinnedDragActive);
  // ONE source for every tier consumer below (tier id lists, display arrays, tab
  // badges, section mount conditions); the All list dedupes against it.
  const tierVisibleTaskIds = visibleTaskIds;
  const [showStaleDonePins, setShowStaleDonePins] = useState(false);
  useEffect(() => {
    if (!isSearchMode) setShowStaleDonePins(false);
  }, [isSearchMode]);
  // Stale-done-pin folding (search only): the tiers directly show a done pin
  // only while its completion is fresh (≤30d); older matches fold into a
  // one-line count so a broad query's first screen isn't a wall of
  // strikethrough history. They stay findable in the ranked list below.
  const staleDoneIds = useMemo(
    () => (isSearchMode ? staleDonePinIds(pinnedTasks) : EMPTY_ID_SET),
    [isSearchMode, pinnedTasks],
  );
  const staleDonePinMatchCount = useMemo(() => {
    if (!isSearchMode) return 0;
    let n = 0;
    for (const id of staleDoneIds) if (tierVisibleTaskIds.has(id)) n += 1;
    return n;
  }, [isSearchMode, staleDoneIds, tierVisibleTaskIds]);
  const tierDisplayTaskIds = useMemo(() => {
    if (!isSearchMode || showStaleDonePins || staleDonePinMatchCount === 0) return tierVisibleTaskIds;
    const next = new Set(tierVisibleTaskIds);
    for (const id of staleDoneIds) next.delete(id);
    return next;
  }, [isSearchMode, showStaleDonePins, staleDonePinMatchCount, tierVisibleTaskIds, staleDoneIds]);
  const displayedPinIds = useMemo(
    () => new Set(pinnedTasks.filter(task => tierDisplayTaskIds.has(task.id)).map(task => task.id)),
    [pinnedTasks, tierDisplayTaskIds],
  );
  const dedupePinned = isAll && !isSearchMode;
  const filtered = useMemo(() => {
    const list = filterResult.list;
    if (!dedupePinned || displayedPinIds.size === 0) return list;
    const keep = new Set<string>();
    const dropped: Task[] = [];
    const listIds = new Set(list.map((task) => task.id));
    for (const task of list) {
      if (displayedPinIds.has(task.id)) dropped.push(task);
      else keep.add(task.id);
    }
    // Retained children still need their pinned ancestors in the project list.
    let added = true;
    while (added) {
      added = false;
      for (const task of list) {
        if (!keep.has(task.id) || !task.parent_task_id) continue;
        for (const parent of dropped) {
          if (keep.has(parent.id) || !refNamesId(task.parent_task_id, parent.id, listIds.has(task.parent_task_id), task.id)) continue;
          keep.add(parent.id);
          added = true;
        }
      }
    }
    return list.filter(task => keep.has(task.id));
  }, [filterResult.list, dedupePinned, displayedPinIds]);
  // The filter chips leave Recent alone (it lists what was opened, whatever its state); a
  // search narrows it to the hits that show the query (its title or fields, or a server hit
  // quoting it), never the loosely Related ones: Recent is for finding the one task. Any state
  // counts, and a row read in by id outside the board list matches on its own text.
  const visibleRecentTasks = useMemo(() => {
    if (!isSearchMode) return recentTasks;
    const lowerQuery = deferredSearchQuery.trim().toLowerCase();
    return recentTasks.filter((task) => taskMatchesLiterally(task, lowerQuery)
      || taskMatchesDateTag(task, lowerQuery) || (searchEvidenced.has(task.id) && visibleTaskIds.has(task.id)));
  }, [recentTasks, visibleTaskIds, isSearchMode, deferredSearchQuery, searchEvidenced]);
  const visibleRecentIds = useMemo(
    () => visibleRecentTasks.map(recentStaticId),
    [recentStaticId, visibleRecentTasks],
  );
  // Projects with a visible card per tier, AT REST (frozen for a pinned drag): which
  // project labels a tier draws. Frozen so a label never comes or goes under a live
  // drag, the way the old plain-DOM labels read their set from tierIdsAtRest.
  const labelProjectsLive = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const add = (tier: string, arr: string[]) => {
      const set = new Set<string>();
      for (const id of arr) {
        if (!tierDisplayTaskIds.has(id)) continue;
        const t = pinnedTaskMap.get(id);
        if (t) set.add(projectGroupKey(t.project));
      }
      map.set(tier, set);
    };
    add('focus', focusIds_arr); add('satellite', satelliteIds_arr);
    for (const def of customTiers ?? []) add(def.id, customIds_arr[def.id] ?? []);
    return map;
  }, [focusIds_arr, satelliteIds_arr, customIds_arr, customTiers, tierDisplayTaskIds, pinnedTaskMap]);
  const labelProjects = useFrozenWhile(labelProjectsLive, isPinnedDragActive);
  // A tier's rows that pass the filters, plus the chips, lines and labels that still
  // head something visible.
  const shownTierIds = useLeanCallback((arr: string[], tier: string) => pruneTierLabels(
    pruneOrphanSentinels(
      arr.filter((id) => isGroupSentinel(id) || isSeparatorId(id) || isTierLabelId(id) || tierDisplayTaskIds.has(id)),
      pinnedTaskMap, activeDragPinnedId, folderParents,
    ),
    labelProjects.get(tier),
  ), [tierDisplayTaskIds, pinnedTaskMap, activeDragPinnedId, folderParents, labelProjects]);
  // Folder chains drawn as one "A / B" row per tier (folderChains), AT REST: frozen for
  // a pinned drag like the labels, so no heading splits or merges under the pointer
  // (collapse-on-drag takes a dragged folder's rows out of the arrays mid-gesture).
  const tierChainsLive = useMemo(() => {
    const map = new Map<string, Map<string, string[]>>();
    if (folderParents.size === 0) return map;
    const folderOf = (id: string) => pinnedTaskMap.get(id)?.group_id || undefined;
    const add = (tier: string, arr: string[]) => {
      const chains = folderChains(shownTierIds(arr, tier), folderOf, folderParents);
      if (chains.size > 0) map.set(tier, chains);
    };
    add('focus', focusIds_arr); add('satellite', satelliteIds_arr);
    for (const def of customTiers ?? []) add(def.id, customIds_arr[def.id] ?? []);
    return map;
  }, [focusIds_arr, satelliteIds_arr, customIds_arr, customTiers, shownTierIds, pinnedTaskMap, folderParents]);
  const tierChains = useFrozenWhile(tierChainsLive, isPinnedDragActive);
  useLayoutEffect(() => { tierChainsRef.current = tierChains; }, [tierChains]);
  // A tier's sortable ids as drawn: a chain's row is its top folder's chip alone.
  const visibleTierIds = useLeanCallback(
    (arr: string[], tier: string) => withoutChainedChips(shownTierIds(arr, tier), tierChains.get(tier)),
    [shownTierIds, tierChains],
  );
  const visibleFocusIds = useMemo(() => visibleTierIds(focusIds_arr, 'focus'), [focusIds_arr, visibleTierIds]);
  const visibleSatelliteIds = useMemo(() => visibleTierIds(satelliteIds_arr, 'satellite'), [satelliteIds_arr, visibleTierIds]);
  // Per-custom-tier render model: visible ids + display tasks + group meta in one
  // memo (the built-ins keep their separate memos; a custom tier bundles them
  // because the set of tiers itself is dynamic).
  const customTierRender = useMemo(() => {
    const map: Record<string, { visibleIds: string[]; display: Task[]; groupMeta: Map<string, GroupRenderInfo> }> = {};
    for (const def of customTiers ?? []) {
      const visibleIds = visibleTierIds(customIds_arr[def.id] ?? [], def.id);
      const display = visibleIds.map((id) => pinnedTaskMap.get(id)).filter((task): task is Task => !!task);
      map[def.id] = { visibleIds, display, groupMeta: buildTierGroupMeta(display, taskGroups, chainedParents(folderParents, tierChains.get(def.id))) };
    }
    return map;
  }, [customTiers, customIds_arr, visibleTierIds, pinnedTaskMap, taskGroups, folderParents, tierChains]);
  // tier id → its visible render ids, for logic that must work for ANY tier
  // (separator placement) instead of naming the built-ins.
  const tierIdsByTier = useMemo(() => {
    const map = new Map<string, string[]>();
    map.set('focus', visibleFocusIds);
    map.set('satellite', visibleSatelliteIds);
    for (const def of customTiers ?? []) map.set(def.id, customTierRender[def.id]?.visibleIds ?? []);
    return map;
  }, [visibleFocusIds, visibleSatelliteIds, customTiers, customTierRender]);
  // The same map, frozen for the duration of a pinned drag. renderTierItems derives
  // the project label set (and its per-project counts) from HERE, never from the
  // arrays it walks: collapse-on-drag REMOVES a dragged folder's member ids from every
  // tier array, so a tier whose second project lives entirely inside that folder drops
  // to ONE distinct project mid-drag → showFolders goes false → every folded run in the
  // tier un-hides, injecting rows under the pointer after dnd-kit already measured its
  // rects, and the labels the drag is supposed to keep disappear.
  // Freezing (the same isPinnedDragActive signal foldersInert reads) is smaller than
  // rebuilding an at-rest cluster inside the callback, and it also keeps the count
  // badges still: one gesture, one label set, exactly like the inert labels promise.
  const tierIdsAtRest = useFrozenWhile(tierIdsByTier, isPinnedDragActive);
  tierDrawsRef.current = (taskId, tier) => tierIdsByTier.get(tier)?.includes(taskId) ?? false;
  const focusTasksDisplay = useMemo(
    () => visibleFocusIds.map((id) => pinnedTaskMap.get(id)).filter((task): task is Task => !!task),
    [pinnedTaskMap, visibleFocusIds],
  );
  const satelliteTasksDisplay = useMemo(
    () => visibleSatelliteIds.map((id) => pinnedTaskMap.get(id)).filter((task): task is Task => !!task),
    [pinnedTaskMap, visibleSatelliteIds],
  );
  const focusGroupMeta = useMemo(
    () => buildTierGroupMeta(focusTasksDisplay, taskGroups, chainedParents(folderParents, tierChains.get('focus'))),
    [focusTasksDisplay, taskGroups, folderParents, tierChains],
  );
  const satelliteGroupMeta = useMemo(
    () => buildTierGroupMeta(satelliteTasksDisplay, taskGroups, chainedParents(folderParents, tierChains.get('satellite'))),
    [satelliteTasksDisplay, taskGroups, folderParents, tierChains],
  );

  // --- Parent-anchored sort with child grouping ---
  // Produces a sorted ID order where children always follow their parent.
  const computeSortOrder = useLeanCallback((items: Task[]): string[] => {
    // Partition tasks into top-level (+ orphans) vs children-of-visible-parent
    const topLevel: Task[] = [];
    const childrenOf = new Map<string, Task[]>();

    // Build a prefix→fullId lookup so parent_task_id (short prefix) resolves to the actual parent
    const byId = new Map(items.map((t) => [t.id, t]));
    // Never the task itself, and never a stand-in for a known parent this list left out.
    const resolveParent = (task: Task): string | undefined =>
      matchParentRef(items, task, { knownIds: knownTaskIds })?.id;

    for (const task of items) {
      if (!task.parent_task_id) {
        topLevel.push(task);
        continue;
      }
      // parent_task_id may be a short prefix (e.g. "00000001"), so resolve via prefix match.
      // Nesting stays inside one project: a subtask filed into another project
      // is a top-level row there (the list buckets rows by project below, so
      // nesting it would move it under the parent's project header).
      const parentFullId = resolveParent(task);
      const parentTask = parentFullId ? byId.get(parentFullId) : undefined;
      if (parentFullId && parentTask && sameProjectKey(parentTask.project, task.project)) {
        let siblings = childrenOf.get(parentFullId);
        if (!siblings) { siblings = []; childrenOf.set(parentFullId, siblings); }
        siblings.push(task);
      } else {
        // Orphan: parent not in filtered set — render as top-level
        topLevel.push(task);
      }
    }

    // Manual mode: keep store order as-is. Priority/date/updated: re-sort siblings.
    // Each project sorts by its own order; projects are drawn in the project order
    // (grouped below), so how their runs interleave here does not matter.
    const sortRun = (run: Task[], mode: SortBy) => { if (mode !== 'manual') run.sort(TASK_COMPARATORS[mode] ?? compareDate); };
    if (groupBy === 'project') {
      const runs = new Map<string, Task[]>();
      for (const task of topLevel) {
        const key = projectGroupKey(task.project);
        const run = runs.get(key);
        if (run) run.push(task); else runs.set(key, [task]);
      }
      topLevel.length = 0;
      for (const [project, run] of runs) { sortRun(run, sortForProject(project)); topLevel.push(...run); }
      for (const children of childrenOf.values()) sortRun(children, sortForProject(projectGroupKey(children[0]?.project)));
    } else {
      sortRun(topLevel, sortBy);
      for (const children of childrenOf.values()) sortRun(children, sortBy);
    }

    // Virtual-group clustering: top-level members sharing a group_id are kept
    // contiguous, anchored at the group's LEAD (the first member in sorted
    // topLevel order). The lead keeps its natural sort position; the other
    // members are pulled up right after it. Only top-level tasks cluster —
    // a grouped task that is also someone's child stays under its parent.
    const groupTopMembers = new Map<string, Task[]>();
    for (const task of topLevel) {
      if (task.group_id) {
        let arr = groupTopMembers.get(task.group_id);
        if (!arr) { arr = []; groupTopMembers.set(task.group_id, arr); }
        arr.push(task);
      }
    }
    const emittedGroups = new Set<string>();

    // Recursive interleave: parent → children → grandchildren
    const order: string[] = [];
    const visited = new Set<string>();
    function emitWithChildren(task: Task) {
      if (visited.has(task.id)) return; // cycle guard
      visited.add(task.id);
      order.push(task.id);
      const children = childrenOf.get(task.id);
      if (children) for (const child of children) emitWithChildren(child);
    }
    // A1 ordering: loose tasks first, folder clusters sink AFTER them. The
    // main list buckets this order by project, so within every project the
    // loose tasks render on top and folders collect at the bottom.
    for (const task of topLevel) {
      if (visited.has(task.id) || task.group_id) continue;
      emitWithChildren(task);
    }
    const clustered: Task[] = [];
    for (const task of topLevel) {
      if (visited.has(task.id) || !task.group_id) continue;
      // Group lead: take the whole cluster contiguously, then mark it done so
      // later members are skipped in place.
      if (emittedGroups.has(task.group_id)) continue;
      emittedGroups.add(task.group_id);
      clustered.push(...(groupTopMembers.get(task.group_id) ?? [task]));
    }
    // A subfolder's cluster goes inside its parent folder's (pre-order).
    for (const m of nestFolderUnits(clustered, (t) => t.group_id || undefined, folderParents)) emitWithChildren(m);
    return order;
  }, [sortBy, groupBy, sortForProject, folderParents, knownTaskIds]);

  // --- Debounced sort order ---
  // Badge/data updates instantly (always use latest `filtered` task objects).
  // Only the POSITION (sort order) is debounced by 3s on reorder-only changes.
  const [sortOrder, setSortOrder] = useState<string[]>(() => computeSortOrder(filtered));
  // The sort settings the current order was computed with (computeSortOrder is rebuilt
  // exactly when sortBy, groupBy or a project's own order changes). The ref is the effect's;
  // the state is the render's, which draws the new order before the effect takes it.
  // Both hold a plain token per computeSortOrder, never the function itself: a function kept
  // in state captures the render that made it, and that render's own `sortedWith` held the
  // function before it, so every rebuild (each task update rebuilds it) kept every earlier
  // render alive with its whole task list (2026-11-11: about 0.8 MB per task update, the
  // Mac app's page grew from 0.7 to 2.4 GB in 20 minutes). tests/web/no-closure-in-state.test.ts
  const sortSettings = useMemo(() => ({}), [computeSortOrder]);
  const sortSettingsRef = useRef(sortSettings);
  const [sortedWith, setSortedWith] = useState(sortSettings);
  const sortedWithRef = useRef(sortedWith);
  sortedWithRef.current = sortedWith;
  const prevFilteredIdsRef = useRef<Set<string>>(new Set(filtered.map((t) => t.id)));
  // Equality check for sort order — prevents no-op re-renders when task data changes
  // but the sorted order is identical (e.g. focus_tier change doesn't affect sort position).
  // The order drawn now, for the effect below: a set to the same order still drew the panel again.
  const sortOrderRef = useRef(sortOrder);
  sortOrderRef.current = sortOrder;
  const stableSortUpdate = useLeanCallback((newOrder: string[]) => {
    if (sameOrder(sortOrderRef.current, newOrder)) return;
    setSortOrder(prev => (sameOrder(prev, newOrder) ? prev : newOrder));
  }, []);

  // The order the tasks sort to now. The effect below decides when `sortOrder` takes it; the
  // render draws it at once for every change the effect takes at once (orderToDraw).
  const liveOrder = useMemo(() => computeSortOrder(filtered), [computeSortOrder, filtered]);
  // Manual order: store order IS the truth, so a change among manually ordered
  // tasks (a drag, Move up) lands at once. Projects can mix modes, hence the projection.
  const manualIds = useMemo(
    () => new Set(filtered.filter((t) => sortForProject(projectGroupKey(t.project)) === 'manual').map((t) => t.id)),
    [filtered, sortForProject],
  );

  // A list held while Home was away, let go once it shows (TasksHeldWhileAway): its new order lands
  // with it, as it would have while away, never 3 s later under the pointer.
  const heldReleases = useHeldReleases();
  const releasesRef = useRef(heldReleases);
  // The release the drawn order took, as `sortedWith` is for the settings: the render that brings
  // a released list draws its new order, before the effect below takes it (review r1).
  const [orderedAt, setOrderedAt] = useState(heldReleases);
  useEffect(() => {
    const newOrder = liveOrder;

    // Sort settings changed, structural change (IDs added/removed) or a held list let go: flush immediately
    const currIds = new Set(filtered.map((t) => t.id));
    const prevIds = prevFilteredIdsRef.current;
    const structural = currIds.size !== prevIds.size || !filtered.every((t) => prevIds.has(t.id));
    const released = releasesRef.current !== heldReleases;
    releasesRef.current = heldReleases;
    if (released) setOrderedAt(heldReleases);
    if (sortSettingsRef.current !== sortSettings || structural || released) {
      sortSettingsRef.current = sortSettings;
      if (sortedWithRef.current !== sortSettings) setSortedWith(sortSettings);
      prevFilteredIdsRef.current = currIds;
      stableSortUpdate(newOrder);
      return;
    }
    prevFilteredIdsRef.current = currIds;

    // A stray debounced re-sort must never override the user's drag result.
    if (manualIds.size > 0 && manualMoved(sortOrderRef.current, newOrder, manualIds)) setSortOrder((prev) => (manualMoved(prev, newOrder, manualIds) ? newOrder : prev));

    // Same set of tasks, just reordered (e.g. priority change): debounce 3s. Never between two of
    // his keys: a list held for his typing is let go a second after his last key, and its new
    // order, due 3 s after that, drew the whole list inside his next burst (laterWhenNotTyping).
    return laterWhenNotTyping(() => stableSortUpdate(newOrder), 3000);
  }, [filtered, liveOrder, sortSettings, manualIds, stableSortUpdate, heldReleases]);

  // --- Combine: latest task data arranged in deferred sort order ---
  // This ensures badges/fields update INSTANTLY while position delays.
  const sortedLive = useMemo(() => {
    const taskById = new Map(filtered.map((t) => [t.id, t]));
    const result: Task[] = [];
    const emitted = new Set<string>();
    // Emit tasks in deferred sort order (stale position), using fresh task objects, or in the live
    // order for a change the list takes at once: new sort settings, a task that arrived or left,
    // a manual reorder (see orderToDraw).
    const order = orderToDraw(sortOrder, liveOrder, { settingsChanged: sortedWith !== sortSettings || orderedAt !== heldReleases, manual: manualIds });
    for (const id of order) {
      const task = taskById.get(id);
      if (task) { result.push(task); emitted.add(id); }
    }
    // A task the order leaves out (a parent cycle) is still drawn, last.
    for (const task of filtered) {
      if (!emitted.has(task.id)) result.push(task);
    }
    return result;
  }, [filtered, sortOrder, liveOrder, sortedWith, sortSettings, manualIds, orderedAt, heldReleases]);
  const sorted = usePhoneHomeList(sortedLive, tasks);

  // Projects created THIS session via the bottom "New Project" row. They have
  // zero tasks so the task-derived grouping below wouldn't show them — surface
  // them as empty groups (with their ghost add row ready) so creation lands
  // exactly where the user is looking. Deliberately session-local: OLD empty
  // registry projects stay hidden (the panel is a work list, not a registry
  // browser — the /tasks rail shows the full registry).
  const [freshProjects, setFreshProjects] = useState<string[]>([]);
  // The bottom name-entry row is mounted only while this is set (the Projects
  // heading's "New project..." sets it; the row's Esc / empty blur / create clears it).
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const closeNewProject = useLeanCallback(() => setNewProjectOpen(false), []);
  // Prune against the registry: a fresh project later renamed/deleted (kebab)
  // must not resurrect as a phantom empty group. Only after the first fetch
  // resolves — pruning against a still-empty registry would wipe a name the
  // very refresh() that follows createProject is about to confirm.
  const registryLoaded = projectRegistry.loaded;
  const isKnownProject = projectRegistry.isKnownProject;
  useEffect(() => {
    if (!registryLoaded) return;
    setFreshProjects((prev) => {
      const kept = prev.filter((p) => isKnownProject(p));
      return kept.length === prev.length ? prev : kept;
    });
  }, [registryLoaded, isKnownProject]);

  /**
   * Moving a folder to another project, wrapped so the DESTINATION gets a bucket.
   *
   * `grouped` below only builds a project group for projects that own a displayed
   * task (plus freshProjects), so a folder moved into a project with no visible
   * tasks (an empty folder, or members the current filters hide) had nowhere to
   * render and simply vanished from the panel until the next reload. Registering
   * the destination through the SAME mechanism the New Project row uses keeps the
   * folder on screen, in its new home.
   *
   * Two guards: the Inbox ('' or 'Inbox') is skipped, since freshProjects holding it would
   * duplicate the Inbox bucket the memo appends by itself; and registration waits
   * for the server's answer, so a refused (or duplicate, in-flight) move leaves no
   * phantom empty group behind.
   */
  const requestMoveFolder = useLeanCallback(async (groupId: string, project: string): Promise<boolean> => {
    if (!onMoveFolderToProject) return false;
    // The move takes the folder's whole subtree, so it migrates every synced card in
    // it whose provider the destination does not share: ONE confirm for all of them,
    // fail-closed while the registry is unloaded (the rule requestMoveTask follows).
    const moving = tasks.filter((t) => folderWithin(t.group_id, groupId, folderParents) && !sameProjectKey(t.project, project));
    const migrating = moving.filter(
      (t) => resolveMoveMigration(t.source, project, projectRegistry.sourceByName).migrates
        || (!projectRegistry.loaded && (t.source ?? 'local') !== 'local'),
    ).length;
    if (migrating > 0) {
      const ok = await confirm({
        title: 'Move across providers?',
        message: `${migrating} of the ${moving.length} tasks in “${taskGroups?.[groupId] ?? 'this folder'}” leave the service they sync to and become local tasks in “${projectDisplayName(project)}”: nothing is sent to another service until you choose Sync on a task. Their original tasks will be archived (renamed “[Moved]” and marked complete).`,
        confirmLabel: 'Move',
      });
      if (!ok) return false;
    }
    const accepted = await Promise.resolve(onMoveFolderToProject(groupId, project));
    if (accepted === false) return false;
    if (migrating > 0) projectRegistry.refresh();
    if (!isInboxProject(project)) setFreshProjects((prev) => (prev.includes(project) ? prev : [...prev, project]));
    return true;
  }, [onMoveFolderToProject, tasks, folderParents, taskGroups, projectRegistry.sourceByName, projectRegistry.loaded, projectRegistry.refresh, confirm]);
  useLayoutEffect(() => { requestMoveFolderRef.current = requestMoveFolder; }, [requestMoveFolder]);
  const handleMoveFolderToProject = useLeanCallback((groupId: string, project: string) => {
    void requestMoveFolder(groupId, project);
  // Not keyed on the task list (a lean callback runs the latest committed render's, tasks
  // included): a new identity on every task update drew every row of the list again (2026-11-23).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Flat project groups (skipped in flat mode). '' = Inbox, rendered last so the
  // named projects (the meaningful grouping) lead the list.
  const grouped = useMemo(() => {
    if (groupBy === 'none') return [];
    const map = new Map<string, Task[]>();
    for (const task of sorted) {
      const proj = projectGroupKey(task.project);
      if (!map.has(proj)) map.set(proj, []);
      map.get(proj)!.push(task);
    }
    // Freshly created empty projects (case-insensitive match against real groups).
    const lower = new Set(Array.from(map.keys(), (k) => k.toLowerCase()));
    const freshEmpty: string[] = [];
    for (const fp of freshProjects) {
      if (isInboxProject(fp)) continue; // the Inbox's group is '' and is appended below
      if (!lower.has(fp.toLowerCase())) { map.set(fp, []); lower.add(fp.toLowerCase()); freshEmpty.push(fp); }
    }
    const freshSet = new Set(freshEmpty);
    const named = orderedSort(
      Array.from(map.keys()).filter((p) => p !== '' && !freshSet.has(p)),
      ordering?.projectOrder ?? [],
    );
    // Fresh empty groups pin to the END (just above Inbox / the New Project row):
    // the group must appear where the user just typed the name, not jump away to
    // its alphabetical slot. Once it has tasks it leaves freshEmpty and sorts
    // normally on the next mount.
    const order = map.has('') ? [...named, ...freshEmpty, ''] : [...named, ...freshEmpty];
    return order.map((project) => ({ project, tasks: map.get(project)! }));
  }, [sorted, groupBy, ordering?.projectOrder, freshProjects]);

  // Child task maps: parentId → count, set of child task IDs, and child→parent mapping
  // Only tasks whose parent is VISIBLE in the current list are treated as children.
  // Orphans (parent hidden/completed/filtered out) render as normal top-level tasks.
  // True child count from the FULL task list (unfiltered) — used for chevron + "N sub" badge
  // so the user always sees that children exist, even when they're filtered out.
  const trueChildCountMap = useMemo(() => countSubtasksByParent(tasks), [tasks]);

  const { childTaskIds, childParentMap, depthMap } = useMemo(() => {
    const childIds = new Set<string>();
    const parentMap = new Map<string, string>(); // childId → parentFullId
    for (const task of sorted) {
      if (task.parent_task_id) {
        // Find parent — match by prefix (parent_task_id may be a short prefix)
        const parentId = task.parent_task_id;
        const parent = resolveParentRef(sorted, parentId, task, knownTaskIds);
        // Same project only, as computeSortOrder nests: a cross-project subtask
        // is a top-level row in its own project, never indented or folded away.
        if (parent && sameProjectKey(parent.project, task.project)) {
          childIds.add(task.id);
          parentMap.set(task.id, parent.id);
        }
        // If parent not visible (or in another project) → orphan: no childIds entry, renders as top-level
      }
    }
    // Compute depth for each task by walking the parent chain (supports unlimited nesting)
    const depths = new Map<string, number>();
    const MAX_DEPTH = 10; // Safety cap against unexpected cycles
    // A chain that loops (bad data) stops where it closes: the walk marks each id before it
    // recurses, so it can never call itself without end (2026-11-04: a self-parent overflowed it).
    const walking = new Set<string>();
    const getDepth = (id: string): number => {
      if (depths.has(id)) return depths.get(id)!;
      if (walking.has(id)) return 0;
      walking.add(id);
      const pid = parentMap.get(id);
      const d = pid ? Math.min(getDepth(pid) + 1, MAX_DEPTH) : 0;
      walking.delete(id);
      depths.set(id, d);
      return d;
    };
    for (const task of sorted) getDepth(task.id);
    return { childTaskIds: childIds, childParentMap: parentMap, depthMap: depths };
  }, [sorted, knownTaskIds]);

  // Virtual-group render metadata: taskId → { groupId, label, isLead, isLast }.
  // computeSortOrder already clusters group members contiguously, so we just walk
  // `sorted` and mark the first occurrence of each group as the lead (chip + top
  // rounding) and the last as the tail (bottom rounding). A group renders down to a
  // SINGLE member — a 1-member group is valid (acts like a tag) and stays boxed
  // until the user dissolves it; a lone member is both lead and last (chip on top +
  // rounded bottom = a complete one-card box).
  // Empty folders per project (lower-cased key): registry entries with zero live
  // members. They have no task rows to anchor a chip to, so the bucket renders
  // them as standalone droppable rows. Live membership beats the (possibly
  // stale) fetched memberCount — a just-emptied folder shows up immediately.
  const emptyFoldersByProject = useMemo(() => {
    const map = new Map<string, Array<{ groupId: string; label: string }>>();
    if (!folderMeta) return map;
    const liveMembership = new Set<string>();
    for (const t of tasks) if (t.group_id) liveMembership.add(t.group_id);
    for (const [gid, meta] of Object.entries(folderMeta)) {
      if (liveMembership.has(gid)) continue;
      const key = projectGroupKey(meta.project).toLowerCase();
      let arr = map.get(key);
      if (!arr) { arr = []; map.set(key, arr); }
      arr.push({ groupId: gid, label: taskGroups?.[gid] ?? gid });
    }
    return map;
  }, [folderMeta, taskGroups, tasks]);

  const groupRenderMap = useMemo(() => {
    const map = new Map<string, GroupRenderInfo>();
    // Count members per group from the *displayed* set (`sorted`), not the full task
    // list. A group boxes with ≥1 *visible* member. computeSortOrder clusters members
    // contiguously, so counting occurrences in `sorted` == counting contiguous visible
    // members.
    const counts = new Map<string, number>();
    for (const t of sorted) if (t.group_id) counts.set(t.group_id, (counts.get(t.group_id) ?? 0) + 1);
    const firstSeen = new Set<string>();
    const lastIdxByGroup = new Map<string, number>();
    sorted.forEach((t, i) => { if (t.group_id && (counts.get(t.group_id) ?? 0) >= 1) lastIdxByGroup.set(t.group_id, i); });
    sorted.forEach((t, i) => {
      const gid = t.group_id;
      if (!gid || (counts.get(gid) ?? 0) < 1) return;
      const isLead = !firstSeen.has(gid);
      if (isLead) firstSeen.add(gid);
      map.set(t.id, {
        groupId: gid,
        label: taskGroups?.[gid] ?? '',
        isLead,
        isLast: lastIdxByGroup.get(gid) === i,
        count: counts.get(gid) ?? 0,
      });
    });
    addFolderNesting(map, sorted, taskGroups, folderParents);
    return map;
  }, [sorted, taskGroups, folderParents]);

  // Folder folds. Each tier and the Projects list fold a folder on their own
  // (place-folds.ts), so a folder shown in two places never folds the copy above
  // the click. Persisted so a fold survives reloads. The folder header row stays
  // and carries the chevron; member rows get .task-folder-collapsed (display:none)
  // so dnd ids stay mounted.
  const [folderFolds, setFolderFolds] = useState<ReadonlySet<string>>(() => readFolds(LS_FOLDER_FOLDS_KEY, LS_LEGACY_FOLDER_FOLDS_KEY));
  // Prune on write: the set is otherwise append-only, so every folder the user
  // ever folded and later DELETED stays in localStorage for good. Skipped until a
  // registry has actually loaded, or the first toggle after a cold boot (empty
  // registries) would wipe every remembered fold.
  const foldersKnown = useMemo(
    () => new Set([...Object.keys(taskGroups ?? {}), ...Object.keys(folderMeta ?? {})]),
    [taskGroups, folderMeta],
  );
  const toggleFolder = useLeanCallback((place: string, groupId: string) => {
    setFolderFolds((prev) => {
      const kept = foldersKnown.size > 0
        ? pruneFolds(prev, (key) => foldedId(key) === groupId || foldersKnown.has(foldedId(key)))
        : prev;
      const next = toggleFold(kept, place, groupId, [...allTierKeysRef.current, LIST_PLACE]);
      saveFolds(LS_FOLDER_FOLDS_KEY, next);
      return next;
    });
  }, [foldersKnown]);
  const toggleListFolder = useLeanCallback((groupId: string) => toggleFolder(LIST_PLACE, groupId), [toggleFolder]);

  // taskId → its folder id, for the ancestor walk below. Built from `sorted` (the
  // rows actually drawn), the same source the folder header/collapse logic uses.
  const groupIdByTaskId = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of sorted) if (t.group_id) m.set(t.id, t.group_id);
    return m;
  }, [sorted]);

  /**
   * Is this row inside a folded folder? Its OWN folder, or the folder of any
   * ANCESTOR task. The second half is the fix: a folder member's SUBTASK carries
   * no group_id, so checking `task.group_id` alone kept subtask rows drawn under a
   * parent row the fold had already hidden. Same parent-chain walk as
   * isChildHidden below, with the same depth cap guarding a cycle.
   */
  const isRowFolderCollapsed = useLeanCallback((taskId: string) => {
    if (folderFolds.size === 0) return false;
    let currentId: string | undefined = taskId;
    for (let hops = 0; currentId && hops <= 10; hops++) {
      const gid = groupIdByTaskId.get(currentId);
      // Its folder, or any folder ABOVE it in the folder tree.
      if (gid && (isFoldedAt(folderFolds, LIST_PLACE, gid)
        || folderAncestors(gid, folderParents).some((a) => isFoldedAt(folderFolds, LIST_PLACE, a)))) return true;
      currentId = childParentMap.get(currentId);
    }
    return false;
  }, [folderFolds, groupIdByTaskId, childParentMap, folderParents]);

  // The fold state on top of groupRenderMap for the main list's headings: a
  // folder's heading hides when an ANCESTOR folder is folded, while the folded
  // folder's own heading stays as the way back. Only nested leads get a new
  // object, so a flat board hands every row the very same groupInfo as before.
  const listGroupInfo = useMemo(() => {
    if (folderParents.size === 0) return groupRenderMap;
    const folded = (gid: string) => isFoldedAt(folderFolds, LIST_PLACE, gid);
    const underFold = (gid: string) => folderAncestors(gid, folderParents).some(folded);
    const map = new Map(groupRenderMap);
    for (const [id, info] of groupRenderMap) {
      if (!info.isLead || (!info.depth && !info.heads)) continue;
      map.set(id, {
        ...info,
        headerHidden: underFold(info.groupId),
        ...(info.heads ? { heads: info.heads.map((h) => ({ ...h, collapsed: folded(h.groupId), hidden: underFold(h.groupId) })) } : {}),
      });
    }
    return map;
  }, [groupRenderMap, folderFolds, folderParents]);

  // Determine if a child task should be hidden (any ancestor is collapsed, walks full chain)
  const isChildHidden = useLeanCallback((taskId: string) => {
    let currentId: string | undefined = taskId;
    while (currentId) {
      const parentId = childParentMap.get(currentId);
      if (!parentId) return false; // reached a root task
      if (!expandedParents.has(parentId)) return true; // ancestor collapsed
      currentId = parentId;
    }
    return false;
  }, [childParentMap, expandedParents]);

  // Full (unfiltered) per-project task lists — so a task reorder sends ALL ids to
  // the backend, not just the ones currently passing the filters. '' = Inbox.
  const fullGrouped = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      const proj = projectGroupKey(task.project);
      if (!map.has(proj)) map.set(proj, []);
      map.get(proj)!.push(task);
    }
    return map;
  }, [tasks]);

  // taskId → its project ('' = Inbox) for drag end.
  const taskGroupMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of grouped) for (const t of g.tasks) m.set(t.id, g.project);
    return m;
  }, [grouped]);

  // A tier's project label row folds that tier's run only, so the rows above the
  // click never move. The main list keeps its own record (`listOpen`, folded by
  // default). Both survive a reload. useCallback because the tier render pass
  // depends on it.
  const toggleRun = useLeanCallback((tier: string, project: string) => {
    setRunFolds((prev) => {
      const next = toggleFold(prev, tier, project, allTierKeysRef.current);
      saveFolds(LS_RUN_FOLDS_KEY, next);
      return next;
    });
  }, []);

  // Toggle child task visibility for a parent task (default: collapsed)
  const toggleParentExpand = useLeanCallback((parentId: string) => {
    setExpandedParents((prev) => {
      const next = new Set(prev);
      if (next.has(parentId)) next.delete(parentId);
      else next.add(parentId);
      persistSet(LS_EXPANDED_PARENTS_KEY, next);
      return next;
    });
  }, []);

  const isParentExpanded = useLeanCallback((parentId: string) => {
    return expandedParents.has(parentId);
  }, [expandedParents]);

  // Collapse all / expand all — collapse keys are plain project names ('' = Inbox)
  const allGroupKeys = useMemo(() => grouped.map((g) => g.project), [grouped]);

  // A query's hits must be on screen, so while one is active every project group
  // starts open and folds only for that query; the saved fold set is untouched.
  const queryActive = homeFilters.chips.some((c) => c.dim !== 'date');
  const [queryFoldedProjects, setQueryFoldedProjects] = useState<Set<string>>(() => new Set());
  useEffect(() => { if (!queryActive) setQueryFoldedProjects(new Set()); }, [queryActive]);
  const isListProjectCollapsed = useLeanCallback(
    (project: string) => queryActive ? queryFoldedProjects.has(project)
      : !listOpen.has(project) && !revealedProjects.has(project),
    [queryActive, queryFoldedProjects, listOpen, revealedProjects],
  );
  // A locate opens what hides its row from above (the focus effect calls it): its project's fold
  // for the active query, every collapsed parent up the chain (isChildHidden walks the whole
  // chain, so one open parent is not enough), and every folded folder holding the row or one of
  // those parents, where the row is drawn: its tier when pinned, the list when the list draws it.
  // Parents open for this visit only (a chevron click is what saves them); a folder opens the way
  // its own chevron would. Every fold a row can hide in is listed in
  // tests/web/locate-reveal-ratchet.test.ts with the call here that opens it.
  revealAncestorsRef.current = (task: Task) => {
    const proj = projectGroupKey(task.project);
    if (queryFoldedProjects.has(proj)) setQueryFoldedProjects((prev) => {
      const next = new Set(prev);
      next.delete(proj);
      return next;
    });
    const all = tasksRef.current;
    const byId = (id: string) => (id === task.id ? task : all.find((t) => t.id === id));
    const parentOf = (id: string) => {
      const t = byId(id);
      if (!t?.parent_task_id) return undefined;
      const p = resolveParentRef(all, t.parent_task_id, t);
      // The list nests a subtask only under a parent in its own project (computeSortOrder).
      return p && sameProjectKey(p.project, t.project) ? p.id : undefined;
    };
    const ancestors = ancestorChain(task.id, parentOf);
    const closed = ancestors.filter((id) => !expandedParents.has(id));
    if (closed.length > 0) setExpandedParents((prev) => {
      const next = new Set(prev);
      for (const id of closed) next.add(id);
      return next;
    });
    const folders = foldersHolding([task.id, ...ancestors], (id) => byId(id)?.group_id ?? undefined, (gid) => folderAncestors(gid, folderParents));
    if (folders.length === 0) return;
    const pinned = !!pinnedTaskIds?.has(task.id);
    const places = [
      ...(pinned ? [getTier(task.id) ?? 'satellite'] : []),
      ...(!pinned || activeSectionRef.current === 'tasks' ? [LIST_PLACE] : []),
    ];
    setFolderFolds((prev) => {
      let next: ReadonlySet<string> = prev;
      for (const place of places) for (const gid of folders) next = unfold(next, gid, place, [...allTierKeysRef.current, LIST_PLACE]);
      if (next !== prev) saveFolds(LS_FOLDER_FOLDS_KEY, next);
      return next;
    });
  };

  const toggleListProject = useLeanCallback((project: string) => {
    if (queryActive) {
      setQueryFoldedProjects(prev => {
        const next = new Set(prev);
        if (next.has(project)) next.delete(project); else next.add(project);
        return next;
      });
      return;
    }
    const shown = !isListProjectCollapsed(project);
    if (shown) setListBatch(prev => { if (!prev.has(project)) return prev; const next = new Map(prev); next.delete(project); return next; });
    setRevealedProjects(prev => { if (!prev.has(project)) return prev; const next = new Set(prev); next.delete(project); return next; });
    setListOpen(prev => {
      const next = new Set(prev);
      if (shown) next.delete(project); else next.add(project);
      return saveListOpen(next);
    });
  }, []);

  const allCollapsed = liveGroupKeys.size > 0 &&
    [...liveGroupKeys].every(project => isListProjectCollapsed(project));

  const handleCollapseExpandAll = useLeanCallback(() => {
    if (queryActive) { setQueryFoldedProjects(new Set<string>(allCollapsed ? [] : liveGroupKeys)); return; }
    setRevealedProjects(new Set());
    setListBatch(new Map());
    setListOpen(saveListOpen(new Set<string>(allCollapsed ? liveGroupKeys : [])));
    if (!allCollapsed) {
      setExpandedParents(new Set());
      persistSet(LS_EXPANDED_PARENTS_KEY, new Set());
    }
  }, [queryActive, allCollapsed, liveGroupKeys]);

  // Row batching (list-batch.ts). A folded folder's members stay drawn but unseen, so
  // they don't use up the batch; the "In one list" view batches under FLAT_BATCH_KEY.
  const countsTowardBatch = useLeanCallback(
    (task: Task) => !isRowFolderCollapsed(task.id) || !!groupRenderMap.get(task.id)?.isLead,
    [isRowFolderCollapsed, groupRenderMap],
  );
  const cutRows = (key: string, rows: Task[]) => {
    const state = listBatch.get(key) ?? FRESH_BATCH;
    return cutListBatch(rows, state.limit, id => id === focusedTaskId || state.kept.has(id), countsTowardBatch);
  };
  const showMoreRows = useLeanCallback((key: string) => {
    setListBatch(prev => {
      const state = prev.get(key) ?? FRESH_BATCH;
      return new Map(prev).set(key, { ...state, limit: state.limit + LIST_BATCH });
    });
  }, []);
  // The cut always draws the focused row; this keeps a row focused past the batch drawn
  // after focus moves on, so the list doesn't reshape under the next click.
  useEffect(() => {
    if (!focusedTaskId) return;
    const key = groupBy === 'none' ? FLAT_BATCH_KEY : taskGroupMap.get(focusedTaskId);
    if (key === undefined) return;
    const rows = (groupBy === 'none' ? sorted : grouped.find(g => g.project === key)?.tasks ?? [])
      .filter(t => !isChildHidden(t.id));
    const state = listBatch.get(key) ?? FRESH_BATCH;
    if (state.kept.has(focusedTaskId) || !isPastBatch(rows, state.limit, focusedTaskId, countsTowardBatch)) return;
    setListBatch(prev => {
      const current = prev.get(key) ?? FRESH_BATCH;
      return new Map(prev).set(key, { ...current, kept: new Set(current.kept).add(focusedTaskId) });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a focus change keeps a row
  }, [focusedTaskId]);

  // ── Mini-bar "Running (n)" — tasks whose linked session is actively running.
  // Cycles through them on repeated clicks (focus-scroll each in turn).
  const runningTaskIds = useMemo(() => {
    const ids: string[] = [];
    for (const t of rawTasks) {
      if (t.status === 'done') continue;
      const status = t.session_status?.process_status
        ?? t.exec_session_status?.process_status
        ?? t.plan_session_status?.process_status;
      if (status === 'running') ids.push(t.id);
    }
    return ids;
  }, [rawTasks]);

  const runningJumpCursor = useRef(0);
  const jumpToNextRunning = useLeanCallback(() => {
    if (runningTaskIds.length === 0) return;
    const idx = runningJumpCursor.current % runningTaskIds.length;
    runningJumpCursor.current = idx + 1;
    const id = runningTaskIds[idx];
    // Same entry point a task-ref click uses (expands groups, switches tab,
    // scrolls + flashes); plain scroll as fallback.
    const task = rawTasks.find((t) => t.id === id);
    if (task && onFocusTask) onFocusTask(task, { openDetail: false });
    else scrollToTask(id);
  }, [runningTaskIds, rawTasks, onFocusTask, scrollToTask]);

  const handleDragStart = useLeanCallback((event: DragStartEvent) => {
    const id = String(event.active.id);
    setActiveDragId(id);
    const type = (event.active.data?.current as { type?: string })?.type ?? 'task';
    setActiveDragType(type);
    // Start tracking the live cursor so handleDragOver/End can read horizontal
    // position within the over-card (group vs subtask vs reorder).
    window.addEventListener('pointermove', trackPointer, { passive: true });
    dropIntentRef.current = null;
    setNestTargetId(null);
    setGroupTargetId(null);
    // Cross-panel drag: single task cards ride the bus (calendar side panel
    // accepts them); project-group headers stay in-panel.
    if (type === 'task') {
      const busTask = tasksRef.current.find((t) => t.id === id);
      if (busTask) {
        const pe = event.activatorEvent as PointerEvent | undefined;
        dragBus.begin({ kind: 'task', task: busTask }, pe?.clientX !== undefined ? { x: pe.clientX, y: pe.clientY } : undefined);
      }
    }
  }, []);

  /** Clear all drop-intent highlights + stop pointer tracking — on drag end/cancel. */
  const clearDropIntent = useLeanCallback(() => {
    window.removeEventListener('pointermove', trackPointer);
    dropIntentRef.current = null;
    setNestTargetId((prev) => (prev === null ? prev : null));
    setGroupTargetId((prev) => (prev === null ? prev : null));
  }, []);

  /** Main-list drag cancel: also retract the cross-panel bus announcement. */
  const handleMainDragCancel = useLeanCallback(() => {
    dragBus.cancel();
    clearDropIntent();
  }, [clearDropIntent]);

  const handleDragOver = useLeanCallback((event: DragOverEvent) => {
    const activeType = (event.active.data?.current as { type?: string })?.type ?? 'task';
    // Drop-intent highlighting only applies to task drags (not project group drags).
    if (activeType !== 'task') { clearDropIntent(); return; }

    const activeId = String(event.active.id);
    const overId = event.over?.id ? String(event.over.id) : null;

    // Only over another task card — not headers, not the dragged task itself.
    if (!overId || overId === activeId || !taskGroupMap.has(overId)) {
      if (dropIntentRef.current !== null) clearDropIntent();
      return;
    }

    // Prevent cycle: target can't be the dragged task or any of its descendants.
    let walk: string | undefined = overId;
    for (let i = 0; i < 32 && walk; i++) {
      if (walk === activeId) { if (dropIntentRef.current !== null) clearDropIntent(); return; }
      walk = childParentMap.get(walk);
    }

    // Classify by the live cursor's horizontal position within the over-card:
    // right indent zone → subtask (Main only), else → group. The Pin/Focus tiers
    // have their own DnD handler (handlePinnedDragOver); this one is the Main list,
    // which supports subtasks, so both intents are live here.
    const cardEl = document.querySelector(`.todo-panel-item[data-task-id="${overId}"]`);
    let intent = classifyDropOnCard(cardEl); // 'group' | 'subtask'

    // ── Grouped-member exemption ── If the dragged task is ALREADY in a group, a
    // group-zone hover must NEVER light "join group". A member being dragged has only
    // two valid outcomes: drop on a same-group neighbor → intra-group reorder; drop
    // anywhere else → pull OUT of the group (handled at drag end). Lighting the group
    // target while dragging a grouped member is exactly what caused the reported bug:
    // groupTasks() has ABSORB semantics, so "grouping" a member with an outside card
    // merged the member's WHOLE group plus the target into a new group instead of just
    // popping the member out. Suppress the highlight; a right-zone subtask nest is
    // still allowed (that's a reparent, independent of grouping).
    // The one exception: a card of ANOTHER folder. Dropping there moves the member
    // into that folder (addToGroup re-files it), never merges two folders.
    const activeGroup = tasks.find((t) => t.id === activeId)?.group_id;
    const overGroup = tasks.find((t) => t.id === overId)?.group_id;
    if (intent === 'group' && activeGroup && (!overGroup || overGroup === activeGroup)) {
      if (dropIntentRef.current !== null) clearDropIntent();
      return;
    }

    // "subtask" onto the active task's CURRENT parent is a confusing no-op — fall
    // back to 'group' there (drop-on-own-parent = unparent still works at drag end).
    const activeParentId = childParentMap.get(activeId);
    if (intent === 'subtask' && activeParentId && activeParentId === overId) intent = 'group';

    const key = `${overId}:${intent}`;
    if (dropIntentRef.current === key) return; // same target+intent — no state churn
    dropIntentRef.current = key;
    if (intent === 'subtask') {
      setGroupTargetId((prev) => (prev === null ? prev : null));
      setNestTargetId(overId);
    } else {
      setNestTargetId((prev) => (prev === null ? prev : null));
      setGroupTargetId(overId);
    }
  }, [taskGroupMap, childParentMap, clearDropIntent, tasks]);

  // Auto-switch to manual sort on a manual action (drag reorder / Move up /
  // Move left). If a priority/date/updated sort is active, the manual change
  // would immediately be overridden by re-sort, so switch to manual and show a
  // toast that explains the change.
  //
  // Before switching, bake the current displayed `sortOrder` into the tasks
  // store so manual mode renders the SAME order that was on screen. Without
  // this step the entire list re-shuffles from priority/date order to raw store
  // order, so rows visibly jump and the moved task is hard to find.
  //
  // In the By-project list only the project the action happened in switches: every
  // project keeps its own order.
  const ensureManualSort = useLeanCallback((project?: string) => {
    if (groupBy === 'project' && project !== undefined) {
      if (sortForProject(project) === 'manual') return;
      if (onBakeOrder && sortOrder.length > 0) onBakeOrder(sortOrder);
      setProjectSort(project, 'manual');
      showSortToast(`${projectDisplayName(project)} switched to Manual order`);
      return;
    }
    if (sortBy !== 'manual') {
      if (onBakeOrder && sortOrder.length > 0) onBakeOrder(sortOrder);
      setSortBy('manual');
      persistSortBy('manual');
      showSortToast('Switched to Manual sort');
    }
  }, [groupBy, sortBy, sortForProject, setProjectSort, sortOrder, onBakeOrder, showSortToast]);

  // Cross-project move with a cross-provider gate: when the destination project is
  // claimed by a DIFFERENT provider (or a new one, which is created local), the backend
  // takes the task off its service (old remote twin archived as "[Moved]" + completed;
  // into another service's project it stays local until someone chooses Sync), which
  // is destructive enough to confirm first.
  // Same-provider (and local→provider folder-only) moves go straight through, and
  // are answered at once rather than as a promise: a drop that moves a card into
  // another project's folder then lands in the drop's own render, instead of drawing
  // the card back where it came from for a frame while the answer resolves.
  type MoveGate = { ok: boolean; migrates: boolean };
  const confirmProjectMove = useLeanCallback((taskId: string, project: string): MoveGate | Promise<MoveGate> => {
    const task = tasks.find((t) => t.id === taskId);
    const mig = resolveMoveMigration(task?.source, project, projectRegistry.sourceByName);
    // Fail CLOSED while the registry hasn't loaded: with an empty sourceByName
    // every target reads "unknown → no migration", which would silently skip the
    // destructive confirm for provider tasks. Local tasks never migrate, so only
    // provider-sourced ones need the conservative ask.
    const claimUnknown = !projectRegistry.loaded && mig.from !== 'local';
    if (!mig.migrates && !claimUnknown) return { ok: true, migrates: false };
    const fromName = sourceDisplayName(mig.from, integrations);
    return confirm({
      title: 'Move across providers?',
      message: mig.migrates
        ? mig.held
          ? `“${task ? orgDisplayTitle(task) : taskId}” leaves ${fromName} and stays a local task in “${projectDisplayName(project)}”: nothing is sent to ${sourceDisplayName(mig.to, integrations)} until you choose Sync to ${sourceDisplayName(mig.to, integrations)} on it. The original ${fromName} task will be archived (renamed “[Moved]” and marked complete).`
          : `“${task ? orgDisplayTitle(task) : taskId}” leaves ${fromName} and becomes a local task in “${projectDisplayName(project)}”. The original ${fromName} task will be archived (renamed “[Moved]” and marked complete). Its ${fromName} subtasks become local too.`
        : `“${task ? orgDisplayTitle(task) : taskId}” is a ${fromName} task and “${projectDisplayName(project)}” may belong to a different provider (the project list hasn't loaded). If it does, the original ${fromName} task will be archived (renamed “[Moved]” and marked complete).`,
      confirmLabel: 'Move',
    }).then((ok) => ({ ok, migrates: mig.migrates }));
  }, [tasks, projectRegistry.sourceByName, projectRegistry.loaded, confirm, integrations]);

  const requestMoveTask = useLeanCallback(async (
    taskId: string,
    project: string,
    opts?: { insertNearTaskId?: string; ensureSort?: boolean },
  ): Promise<boolean> => {
    if (!onMoveTask) return false;
    const { ok, migrates } = await confirmProjectMove(taskId, project);
    if (!ok) return false;
    // Only a CONFIRMED move switches the list to manual sort — a cancelled one must
    // leave the user's sort mode alone.
    if (opts?.ensureSort) ensureManualSort(project);
    onMoveTask(taskId, project, opts?.insertNearTaskId);
    // A migration rewrites the destination project's claim server-side without a
    // project:created event, so the registry snapshot goes stale — refresh it or
    // the NEXT move's confirm decision can be wrong in either direction.
    if (migrates) projectRegistry.refresh();
    return true;
  }, [onMoveTask, confirmProjectMove, projectRegistry.refresh, ensureManualSort]);
  // Published for handlePinnedDragEnd, which is declared above this point. Layout
  // effect, not a render-phase write: this component uses startTransition, and a
  // discarded concurrent render must not leave its abandoned closure in the ref.
  useLayoutEffect(() => { requestMoveTaskRef.current = requestMoveTask; }, [requestMoveTask]);

  // A drop into a folder: `into` is the folder, or a loose card to start one
  // with. A folder belongs to one project, so a task from another project moves
  // into it as it joins, behind the same cross-provider confirm as any move.
  // `place` is the write that puts the card where it was dropped (its pin order). It
  // runs with the filing, synchronously when nothing asks first, so both land in one
  // render, and its request goes out FIRST: the filing waits for it, so the list the
  // filing then refetches already holds that order.
  const requestFileIntoFolder = useLeanCallback(async (
    taskId: string,
    into: { groupId: string; project: string } | { withTaskId: string; project: string },
    place?: () => unknown,
  ): Promise<boolean> => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return false;
    const moving = !sameProjectKey(task.project, into.project);
    let migrates = false;
    if (moving) {
      const asked = confirmProjectMove(taskId, into.project);
      const gate = asked instanceof Promise ? await asked : asked;
      if (!gate.ok) return false;
      migrates = gate.migrates;
    }
    const opts = moving ? { moveInto: into.project } : undefined;
    const placed = place ? Promise.resolve(place()) : undefined;
    if ('groupId' in into) onAddToGroup?.(into.groupId, [taskId], { ...opts, after: placed });
    else onGroupTasks?.([into.withTaskId, taskId], undefined, opts);
    if (migrates) projectRegistry.refresh();
    return true;
  }, [tasks, confirmProjectMove, onAddToGroup, onGroupTasks, projectRegistry.refresh]);
  useLayoutEffect(() => { requestFileIntoFolderRef.current = requestFileIntoFolder; }, [requestFileIntoFolder]);

  /**
   * A folder chip dropped on another folder's chip nests it there (the whole subtree
   * moves with it). A folder belongs to one project, so a folder from another project
   * first moves into the target's project (its members too, through
   * moveFolderToProject) and nests once that landed. Into itself or into one of its
   * own descendants is nothing; depth is the server's call and comes back as an error.
   */
  const nestFolder = useLeanCallback(async (groupId: string, intoGroupId: string): Promise<boolean> => {
    if (!onSetFolderParent || groupId === intoGroupId) return false;
    if (folderWithin(intoGroupId, groupId, folderParents)) return false;
    const own = folderMeta?.[groupId];
    const target = folderMeta?.[intoGroupId];
    if (!own || !target) return false;
    if (own.parent_id === intoGroupId) return false;
    if (!sameProjectKey(own.project, target.project) && !(await requestMoveFolder(groupId, target.project))) return false;
    onSetFolderParent(groupId, intoGroupId);
    return true;
  }, [onSetFolderParent, requestMoveFolder, folderMeta, folderParents]);
  useLayoutEffect(() => { nestFolderRef.current = nestFolder; }, [nestFolder]);

  const handleDragEnd = useLeanCallback((event: DragEndEvent) => {
    // Cross-panel drop first (calendar side panel via the drag bus). When a bus
    // target consumed the drop, every in-panel semantic (group/nest/reorder)
    // must be skipped — dnd-kit's collision detection still reports an
    // in-panel `over` while the pointer is physically over another panel.
    const busHandled = dragBus.end();
    // Capture the drop intent BEFORE clearing. Position-based (set in handleDragOver
    // from the cursor's horizontal position over the target card):
    //   • nestTarget  → dropped in the right indent zone → nest as subtask
    //   • groupTarget → dropped in the left zone of a card → join/create a group
    const dwellNest = nestTargetId;
    const groupDrop = groupTargetId;
    setActiveDragId(null);
    setActiveDragType(null);
    clearDropIntent();
    if (busHandled) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    // ── Drag-into-group (Main list) ── A left-zone drop on a foldered task card
    // joins its folder. This takes precedence over reparent/reorder (which run for
    // every other drop). A folder belongs to one project, so a card from another
    // project moves into the target's project as it joins (requestFileIntoFolder).
    // A member of another folder moves over (addToGroup re-files it, nothing merges).
    // GUARD: a grouped member dropped on a LOOSE card must NOT group-merge (groupTasks
    // ABSORBS the member's whole group + the target — the reported bug); it falls
    // through to the drag-OUT block below.
    if (groupDrop && String(over.id) === groupDrop && groupDrop !== String(active.id)) {
      const activeId = String(active.id);
      const overTask = tasks.find((t) => t.id === groupDrop);
      const activeTask = tasks.find((t) => t.id === activeId);
      // Only a FOLDERED card is a join target here. Unlike the pinned tiers, the
      // main list has no middle-band test (every hovered card lights), so a drop
      // on a loose card must stay a reorder; making a folder of two loose tasks
      // is the pinned tiers' and multi-select's job.
      if (overTask?.group_id && activeTask && activeTask.group_id !== overTask.group_id && onAddToGroup) {
        const project = folderMeta?.[overTask.group_id]?.project ?? overTask.project ?? '';
        requestFileIntoFolder(activeId, { groupId: overTask.group_id, project }).catch((err) => {
          onOperationError?.(err instanceof Error ? err.message : 'Move failed');
        });
        return;
      }
    }

    // ── Drag OUT of a group ── The dragged task is a group member, this drop is NOT
    // a "join group" action (those return above), and it landed somewhere that is
    // NOT a same-group member (a header, the gap, or an unrelated task — same-group
    // hovers are exempted in dragOver so they never light the group target). That
    // means the user is pulling the member OUT of its cluster: clear its group_id,
    // then FALL THROUGH to the normal reorder/reparent/move below so it also lands
    // where it was dropped. Without this a grouped member can't leave by dragging —
    // clusterByGroup keeps snapping it back into the contiguous cluster.
    if (onUngroupTask) {
      const activeId = String(active.id);
      const activeTask = tasks.find((t) => t.id === activeId);
      const overTask = tasks.find((t) => t.id === String(over.id));
      if (activeTask?.group_id && activeTask.group_id !== overTask?.group_id) {
        onUngroupTask(activeId);
        // fall through — the reorder/reparent/move logic below repositions it
      }
    }

    const activeType = (active.data?.current as { type?: string })?.type ?? 'task';

    // Project group reorder (collision is type-aware, so over.id is always proj:*).
    // Project groups are globally sortable — one flat `ordering.projects` list.
    // Inbox ('') is pinned last by the grouped memo and never enters the order.
    if (activeType === 'project-group' && ordering) {
      const overId = String(over.id);
      if (!overId.startsWith('proj:')) return;
      const activeProj = String(active.id).slice(5); // strip 'proj:'
      const targetProj = overId.slice(5);
      if (targetProj === activeProj) return;
      // '' = Inbox. It is pinned last by the `grouped` memo and never enters
      // `ordering.projects`, so it is neither draggable nor a drop target —
      // dropping onto its header is an explicit no-op, not a missed case.
      if (activeProj === '' || targetProj === '') return;
      const projNames = grouped.map((g) => g.project).filter((p) => p !== '');
      const oldIndex = projNames.indexOf(activeProj);
      const newIndex = projNames.indexOf(targetProj);
      if (oldIndex === -1 || newIndex === -1) return;
      const newOrder = [...projNames];
      newOrder.splice(oldIndex, 1);
      newOrder.splice(newIndex, 0, activeProj);
      ordering.reorderProjects(newOrder);
      return;
    }

    // Task reorder or cross-group move
    const activeId = String(active.id);
    const overId = String(over.id);
    const activeTaskProject = taskGroupMap.get(activeId);
    if (activeTaskProject === undefined) return;

    // Determine the target project: from a task card or from a header drop zone
    let targetProject: string;
    let insertNearTaskId: string | undefined;

    // Dropped on an EMPTY folder row → file the task as its first member. A
    // task from another project moves into the folder's project as it joins,
    // the same as a drop onto a member card.
    if (overId.startsWith(EMPTY_FOLDER_DROP_PREFIX)) {
      const folderData = over.data?.current as { groupId?: string; project?: string } | undefined;
      if (folderData?.groupId && onAddToGroup) {
        requestFileIntoFolder(activeId, { groupId: folderData.groupId, project: folderData.project ?? '' }).catch((err) => {
          onOperationError?.(err instanceof Error ? err.message : 'Move failed');
        });
      }
      return;
    }

    if (taskGroupMap.has(overId)) {
      // Dropped on a task
      targetProject = taskGroupMap.get(overId)!;
      insertNearTaskId = overId;
    } else if (overId.startsWith('hdr-proj:')) {
      // Dropped on a header. `project` is '' for Inbox, so check presence, not truthiness.
      const overData = over.data?.current as { project?: string } | undefined;
      if (overData?.project === undefined) return;
      targetProject = overData.project;
      insertNearTaskId = undefined; // append to end
    } else {
      return;
    }

    // ── Reparent detection ──
    // When dragging a task, check if the drop target implies a parent change.
    // Rules (prioritized so "drag out of parent" is always reachable):
    //   - Drop on own parent or own sibling (if dragged is a subtask) → unparent
    //     (most intuitive "drag out" gesture — otherwise every nearby target
    //     would just re-nest the task under the same parent)
    //   - Drop on another child task (not same parent) → adopt that parent
    //   - Drop on a parent task (has children, not own parent) → become its child
    //   - Drop on a header → unparent
    //   - Drop on a regular top-level task (no children, no parent) → unparent
    const activeTask = sorted.find((t) => t.id === activeId);
    if (activeTask && onReparentTask) {
      // Resolve the dragged task's current parent (full id) up-front so we can
      // detect "drop on own parent/sibling" as an unparent gesture.
      const currentParentFullId = activeTask.parent_task_id
        ? (matchParentRef(sorted, activeTask, { knownIds: knownTaskIds })?.id ?? null)
        : null;

      let newParentId: string | null = null;
      if (insertNearTaskId) {
        const targetTask = sorted.find((t) => t.id === insertNearTaskId);
        if (targetTask) {
          // Apple Reminders–style explicit nest: user dwelled on this task
          // long enough to light the nest ring. Force nest regardless of
          // the usual heuristics (parent vs sibling vs plain target).
          if (dwellNest && dwellNest === targetTask.id) {
            newParentId = targetTask.id;
          } else {
            const targetParent = childParentMap.get(targetTask.id) ?? null;
            if (currentParentFullId && (
                targetTask.id === currentParentFullId ||
                targetParent === currentParentFullId
              )) {
              // Dropped on own parent or own sibling → user wants OUT. Unparent.
              newParentId = null;
            } else if (targetParent) {
              // Target is someone else's child → adopt that parent
              newParentId = targetParent;
            } else if ((trueChildCountMap.get(targetTask.id) ?? 0) > 0) {
              // Target is a different parent (has children) → become its child
              newParentId = targetTask.id;
            }
            // else: target is a plain top-level task → newParentId stays null (unparent)
          }
        }
      }
      // Dropped on header: newParentId stays null (unparent)

      // Prevent cycles: don't allow reparenting to self or to a descendant
      if (newParentId === activeId) return;
      let walkId: string | undefined = newParentId ?? undefined;
      while (walkId) {
        const nextParent = childParentMap.get(walkId);
        if (nextParent === activeId) return; // would create a cycle
        walkId = nextParent;
      }

      // Already resolved above as currentParentFullId
      const currentParentId = currentParentFullId;

      if (newParentId !== currentParentId) {
        // Auto-expand new parent so the moved task is visible
        if (newParentId) {
          setExpandedParents((prev) => {
            if (prev.has(newParentId!)) return prev;
            const next = new Set(prev);
            next.add(newParentId!);
            return next;
          });
        }
        // Preserve scroll position: mark the moved task so the post-refetch
        // useEffect scrolls it back into view (otherwise list jumps to top).
        scrollAfterReparentRef.current = activeId;
        ensureManualSort(activeTaskProject);
        // Pass the drag drop target so reparent places the task where the
        // user actually dropped it — not some arbitrary fallback position.
        onReparentTask(activeId, newParentId, insertNearTaskId ? { insertAfterId: insertNearTaskId } : undefined);
        return;
      }
    }

    if (activeTaskProject === targetProject) {
      // Same project: existing reorder logic
      if (!onReorder) return;
      if (!insertNearTaskId) return; // dropped on own header, nothing to do
      ensureManualSort(activeTaskProject);

      const project = activeTaskProject;
      const visibleTasks = grouped.find((g) => g.project === project)?.tasks;
      if (!visibleTasks) return;

      const visibleIds = visibleTasks.map((t) => t.id);
      const oldIndex = visibleIds.indexOf(activeId);
      const newIndex = visibleIds.indexOf(insertNearTaskId);
      if (oldIndex === -1 || newIndex === -1) return;

      const newVisibleIds = [...visibleIds];
      newVisibleIds.splice(oldIndex, 1);
      newVisibleIds.splice(newIndex, 0, activeId);

      // Get the FULL (unfiltered) task list so the backend gets all IDs
      const fullTasks = fullGrouped.get(project);
      if (!fullTasks) return;

      // Merge reordered visible tasks back into the full list,
      // preserving positions of hidden (e.g. completed) tasks
      const fullIds = fullTasks.map((t) => t.id);
      const visibleSet = new Set(visibleIds);
      const result: string[] = [];
      let vi = 0;
      for (const id of fullIds) {
        if (visibleSet.has(id)) {
          result.push(newVisibleIds[vi++]);
        } else {
          result.push(id);
        }
      }

      onReorder(project, result);
    } else {
      // Cross-project move (may pop a cross-provider confirm before it lands).
      requestMoveTask(activeId, targetProject, { insertNearTaskId, ensureSort: true }).catch((err) => {
        onOperationError?.(err instanceof Error ? err.message : 'Move failed');
      });
    }
  }, [onReorder, onReparentTask, ordering, taskGroupMap, grouped, fullGrouped, sorted, childParentMap, trueChildCountMap, ensureManualSort, requestMoveTask, nestTargetId, groupTargetId, clearDropIntent, tasks, onAddToGroup, onGroupTasks, onOperationError, requestFileIntoFolder, folderMeta, knownTaskIds]);

  // Kebab "Move left" — promote subtask to top-level via onReparentTask(id, null).
  // Also primes scroll restoration so the task stays visible after refetch.
  const handleUnparent = useLeanCallback((taskId: string) => {
    if (!onReparentTask) return;
    ensureManualSort(projectGroupKey(tasks.find((t) => t.id === taskId)?.project));
    scrollAfterReparentRef.current = taskId;
    onReparentTask(taskId, null);
  // Not keyed on the task list (a lean callback runs the latest committed render's, tasks
  // included): a new identity on every task update drew every row of the list again (2026-11-23).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onReparentTask]);

  // Kebab "Project" select — same mutation as dragging the task onto another
  // project group, minus the drag (no insertNearTaskId: append to the target).
  const handleMoveToProject = useLeanCallback((taskId: string, project: string) => {
    requestMoveTask(taskId, project).catch((err) => {
      onOperationError?.(err instanceof Error ? err.message : 'Move failed');
    });
  // Not keyed on the task list (a lean callback runs the latest committed render's, tasks
  // included): a new identity on every task update drew every row of the list again (2026-11-23).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onOperationError]);

  // Group chip click → rename the group via the app's own prompt dialog (never the
  // browser-native prompt). Cancel/empty/unchanged keeps the name.
  const handleRenameGroup = useLeanCallback(async (groupId: string, currentLabel: string) => {
    if (!onRenameGroup) return;
    const next = await prompt({ title: 'Rename group', defaultValue: currentLabel, confirmLabel: 'Rename' });
    if (next == null) return; // cancelled or left empty
    const trimmed = next.trim();
    if (!trimmed || trimmed === currentLabel) return;
    onRenameGroup(groupId, trimmed);
  }, [onRenameGroup, prompt]);

  // Folder chip ✕ → DELETE the folder. Consequence-free by design: member tasks
  // fall back to the project in place and are never deleted (folders are no
  // longer auto-pruned server-side, so ungrouping members would leave an empty
  // shell — delete is the real inverse of creating a folder). Falls back to
  // ungroup-all for a consumer that wired the old callbacks only.
  const handleDissolveGroup = useLeanCallback((groupId: string) => {
    if (onDeleteFolder) { onDeleteFolder(groupId); return; }
    const memberIds = tasks.filter((t) => t.group_id === groupId).map((t) => t.id);
    if (memberIds.length === 0) return;
    if (onUngroupTasks) onUngroupTasks(memberIds);
    else if (onUngroupTask) memberIds.forEach((id) => onUngroupTask(id));
  // Not keyed on the task list (a lean callback runs the latest committed render's, tasks
  // included): a new identity on every task update drew every row of the list again (2026-11-23).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onDeleteFolder, onUngroupTasks, onUngroupTask]);

  // "+ → New folder" on a project header: prompt a name, create it empty.
  const handleCreateFolder = useLeanCallback(async (project: string) => {
    if (!onCreateFolder) return;
    const name = await prompt({ title: 'New folder', placeholder: 'Folder name', confirmLabel: 'Create' });
    const trimmed = name?.trim();
    if (!trimmed) return;
    // Unfold first, like handleHeaderAddTask: the new folder's row lives inside the
    // project's rows (the main list unmounts them while folded, the tiers hide them),
    // so creating into a folded project would produce no visible row at all. After the
    // prompt, not before: a cancelled prompt must not move the fold.
    expandProject(project);
    onCreateFolder(trimmed, project);
  }, []);

  // Group chip ⊘ → hide the whole cluster from the Focus area. Unlike dissolve this
  // keeps the group + membership intact — only the pinned rendering collapses it.
  // Unhide from a member's kebab ("Unhide group") or the /tasks page.
  const handleHideGroup = useLeanCallback((groupId: string) => {
    onSetGroupHidden?.(groupId, true);
  }, [onSetGroupHidden]);

  // Kebab "Unhide group in Focus" → restore a Focus-hidden group.
  const handleUnhideGroup = useLeanCallback((groupId: string) => {
    onSetGroupHidden?.(groupId, false);
  }, [onSetGroupHidden]);

  // Kebab "Move up" — map of taskId → the swap with the previous sibling in its
  // group. Siblings are grouped by parent_task_id so child tasks only move among
  // their own siblings. Tasks that are already first among their siblings have no
  // entry (button auto-hides). Plain data, no closure per row: a closure made here
  // would keep the render that built the map alive (useLeanCallback.ts).
  const moveUpMap = useMemo((): Map<string, MoveUpSwap> => {
    const map = new Map<string, MoveUpSwap>();
    if (!onReorder) return map;

    const processGroup = (groupTasks: Task[], fullGroupTasks: Task[], project: string) => {
      // Group visible tasks by sibling-key (parent_task_id, resolved to full id)
      const siblingGroups = new Map<string, Task[]>();
      for (const t of groupTasks) {
        const parentKey = t.parent_task_id
          ? (matchParentRef(groupTasks, t, { knownIds: knownTaskIds })?.id ?? `__orphan:${t.parent_task_id}`)
          : '__root__';
        if (!siblingGroups.has(parentKey)) siblingGroups.set(parentKey, []);
        siblingGroups.get(parentKey)!.push(t);
      }
      for (const siblings of siblingGroups.values()) {
        for (let i = 1; i < siblings.length; i++) {
          map.set(siblings[i].id, { prevId: siblings[i - 1].id, fullGroupTasks, project });
        }
      }
    };

    for (const { project, tasks: projTasks } of grouped) {
      const fullTasks = fullGrouped.get(project);
      if (fullTasks) processGroup(projTasks, fullTasks, project);
    }
    return map;
  }, [grouped, fullGrouped, onReorder, knownTaskIds]);

  // Stable move-up dispatcher: the map above rebuilds on every tasks change, and
  // a handler per row gave every row a new onMoveUp identity per render, defeating
  // the row memo() list-wide. Rows get this ONE function (eligibility still
  // decided per row via moveUpMap.has).
  // useLayoutEffect, not a render-phase write: this component renders inside
  // startTransition, where React may discard or replay a render — a ref
  // mutated during render can then hold a map from a thrown-away tree.
  const moveUpMapRef = useRef(moveUpMap);
  useLayoutEffect(() => { moveUpMapRef.current = moveUpMap; }, [moveUpMap]);
  const handleMoveUpById = useLeanCallback((taskId: string) => {
    const swap = moveUpMapRef.current.get(taskId);
    if (!swap || !onReorder) return;
    // Work on the FULL (unfiltered) order so hidden tasks keep their slots
    const fullIds = swap.fullGroupTasks.map((t) => t.id);
    const a = fullIds.indexOf(taskId);
    const b = fullIds.indexOf(swap.prevId);
    if (a === -1 || b === -1) return;
    const newOrder = [...fullIds];
    [newOrder[a], newOrder[b]] = [newOrder[b], newOrder[a]];
    ensureManualSort(swap.project);
    scrollAfterReparentRef.current = taskId;
    onReorder(swap.project, newOrder);
  }, []);

  const draggedTask = activeDragId ? sorted.find((t) => t.id === activeDragId) : null;

  // User-controlled collapse only — no auto-collapse during drag.
  // `project` = the plain project name ('' = Inbox).
  const isRunCollapsed = useLeanCallback((tier: string, project: string) => {
    return isFoldedAt(runFolds, tier, project);
  }, [runFolds]);

  // Click task row (or pinned card) = select + scroll + open session (if any). Never open detail panel.
  // Pinned cards and list rows share identical behavior — single handler, one alias.
  // Multi-select for grouping: Cmd/Ctrl-click (or Shift-click) toggles a task
  // into the selection instead of opening it. A plain click clears the selection
  // and behaves normally. ≥2 same-scope selected tasks reveal a "Group" action bar.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Explicit select mode (toolbar "Select" toggle): every row shows a checkbox and a
  // plain click toggles selection. The modifier-click path keeps working independently.
  const [selectMode, setSelectMode] = useState(false);

  const onSelectToggle = useLeanCallback((taskId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId); else next.add(taskId);
      return next;
    });
  }, []);

  // Kebab "Select…" entry — enter select mode with this task already picked.
  const onStartSelect = useLeanCallback((taskId: string) => {
    setSelectMode(true);
    setSelectedIds(new Set([taskId]));
  }, []);

  const exitSelectMode = useLeanCallback(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
  }, []);

  // A press on one of this list's own rows (Cmd/Ctrl/Shift builds a selection): Home's own list,
  // not a task reference elsewhere, so it focuses the row in place (onFocusTask).
  const handleRowPress = useLeanCallback((task: Task, e?: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => {
    if (e && (e.metaKey || e.ctrlKey || e.shiftKey)) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(task.id)) next.delete(task.id); else next.add(task.id);
        return next;
      });
      return; // don't open/focus while building a selection
    }
    if (selectedIds.size > 0) setSelectedIds(new Set()); // plain click clears selection
    // A start waiting for the task's workspace (its setup failed, say) shows that column first.
    const sid = waitingStartColumnOf(task) ?? resolveTaskSessionId(task);
    if (sid) onOpenSession?.(sid);
    // Always scroll to position; suppress detail panel (ⓘ button is the only way to open detail)
    onFocusTask?.(task, phoneRowFocusOpts(sid));
  }, [onFocusTask, onOpenSession, selectedIds]);


  // Resolve the current selection to actual tasks. Grouping has NO scope rule
  // anymore — any ≥2 tasks can be grouped regardless of project (a group
  // is a pure visual cluster). `canGroup` is therefore just "≥2 selected"; it
  // drives the floating action bar's Group enabled/disabled state.
  const selectionInfo = useMemo(() => {
    const picked = tasks.filter((t) => selectedIds.has(t.id));
    // doneCount drives which lifecycle rows the batch menu offers: all-done hides
    // "Complete", none-done hides "Reopen", a mix shows both with counts.
    const doneCount = picked.filter((t) => t.status === 'done' || t.phase === 'COMPLETE').length;
    return { tasks: picked, canGroup: picked.length >= 2, doneCount };
  }, [tasks, selectedIds]);

  const handleGroupSelected = useLeanCallback(() => {
    if (!onGroupTasks || selectionInfo.tasks.length < 2) return;
    onGroupTasks(selectionInfo.tasks.map((t) => t.id));
    exitSelectMode();
  }, [onGroupTasks, selectionInfo, exitSelectMode]);

  // Batch operations from the "Group ▾" side dropdown — apply one action to every
  // selected task, then exit select mode (the action is the user's intent, done).
  const batchSetPriority = useLeanCallback((priority: string) => {
    selectionInfo.tasks.forEach((t) => { if (t.priority !== priority) onSetPriority?.(t.id, priority); });
    exitSelectMode();
  }, [selectionInfo, onSetPriority, exitSelectMode]);

  const batchSetDate = useLeanCallback((date: string | null) => {
    selectionInfo.tasks.forEach((t) => onSetDate?.(t.id, date));
    exitSelectMode();
  }, [selectionInfo, onSetDate, exitSelectMode]);

  const batchSetStartDate = useLeanCallback((date: string | null) => {
    selectionInfo.tasks.forEach((t) => onSetStartDate?.(t.id, date));
    exitSelectMode();
  }, [selectionInfo, onSetStartDate, exitSelectMode]);

  /** Report what a batch op could NOT do. Successes are silent — the rows already
   *  moved. Two distinct outcomes, worded honestly:
   *   - rejected (active children / active session / gone) → "Could not <verb> N"
   *   - `syncOnly` (applied locally, external push failed) → "<verb>d, but N not synced"
   *  Conflating them told the user their tasks weren't completed when they were. */
  const reportBatchFailures = useLeanCallback((outcomes: BatchTaskOutcome[], verb: string) => {
    if (outcomes.length === 0) return;
    const rejected = outcomes.filter((o) => !o.syncOnly);
    const syncOnly = outcomes.filter((o) => o.syncOnly);
    if (rejected.length > 0) {
      notify({
        kind: 'sort',
        toastReason: 'failure', severity: 'warning',
        title: `Could not ${verb} ${rejected.length} task${rejected.length === 1 ? '' : 's'}`,
        body: rejected[0].error ?? undefined,
        persistent: false,
        dedupKey: `batch-${verb}`,
      });
    }
    if (syncOnly.length > 0) {
      notify({
        kind: 'sort',
        toastReason: 'failure', severity: 'warning',
        title: `${syncOnly.length} task${syncOnly.length === 1 ? '' : 's'} not synced externally`,
        body: syncOnly[0].error ?? undefined,
        persistent: false,
        dedupKey: `batch-${verb}-sync`,
      });
    }
  }, [notify]);

  const batchSetPhase = useLeanCallback(async (phase: string) => {
    const ids = selectionInfo.tasks.map((t) => t.id);
    if (ids.length === 0) return;
    exitSelectMode();
    if (onBatchSetPhase) {
      reportBatchFailures(await onBatchSetPhase(ids, phase), phase === 'COMPLETE' ? 'complete' : 'reopen');
      return;
    }
    // Fallback for a consumer that wires onSetPhase but not the batch prop.
    ids.forEach((id) => setPhaseOrComplete(id, phase));
  }, [selectionInfo, onBatchSetPhase, setPhaseOrComplete, exitSelectMode, reportBatchFailures]);

  const batchDelete = useLeanCallback(async () => {
    const picked = selectionInfo.tasks;
    if (picked.length === 0) return;
    const ok = await confirm({
      title: picked.length === 1
        ? `Delete “${orgDisplayTitle(picked[0])}”?`
        : `Delete ${picked.length} tasks?`,
      message: 'This cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    const ids = picked.map((t) => t.id);
    exitSelectMode();
    if (onBatchDelete) {
      reportBatchFailures(await onBatchDelete(ids), 'delete');
      return;
    }
    ids.forEach((id) => onDelete?.(id));
  }, [selectionInfo, confirm, onBatchDelete, onDelete, exitSelectMode, reportBatchFailures]);

  const batchPinToTier = useLeanCallback((tier: FocusTier) => {
    // New pins and their tier share one write; existing pins only change tier.
    selectionInfo.tasks.forEach((t) => {
      const alreadyPinned = pinnedTaskIds?.has(t.id);
      if (alreadyPinned) {
        onSetTier?.(t.id, tier);
      } else {
        pinIntoTier(t.id, tier);
      }
    });
    exitSelectMode();
  }, [selectionInfo, pinnedTaskIds, pinIntoTier, onSetTier, exitSelectMode]);

  const batchMoveToProject = useLeanCallback(async (project: string) => {
    if (!onMoveTask) return; // never confirm a destructive move we then can't perform
    const moving = selectionInfo.tasks.filter((t) => !sameProjectKey(t.project, project));
    // ONE confirm for the whole batch when any member crosses a provider boundary —
    // per-task requestMoveTask would stack a dialog per task. Same fail-closed rule
    // as requestMoveTask: an unloaded registry must not read as "nothing migrates".
    const migrating = moving.filter(
      (t) => resolveMoveMigration(t.source, project, projectRegistry.sourceByName).migrates
        || (!projectRegistry.loaded && (t.source ?? 'local') !== 'local'),
    ).length;
    if (migrating > 0) {
      const ok = await confirm({
        title: 'Move across providers?',
        message: `${migrating} of the ${moving.length} tasks being moved cross a provider boundary. Their original tasks will be archived (renamed “[Moved]” and marked complete).`,
        confirmLabel: 'Move',
      });
      if (!ok) return; // keep the selection so the user can adjust it
    }
    moving.forEach((t) => onMoveTask(t.id, project));
    exitSelectMode();
  }, [selectionInfo, projectRegistry.sourceByName, projectRegistry.loaded, confirm, onMoveTask, exitSelectMode]);

  const handlePinnedCardClick = handleRowPress;
  // A Recent row the board list does not carry (finished long ago, opened from search) opens
  // the way any task link does, by id: Home reads it and opens its session, or its details
  // when it has none; its "Details" asks for the details by name.
  const openUnlistedTask = useLeanCallback((task: Task) => { openTaskHere(task.id, navigate); }, [navigate]);
  const openUnlistedDetail = useLeanCallback((task: Task) => { openTaskHere(task.id, navigate, { detail: true }); }, [navigate]);

  const handleExpandDetail = useLeanCallback((task: Task) => {
    setDetailTarget(null);
    onFocusTask ? onFocusTask(task) : openTaskHere(task.id, navigate);
  }, [onFocusTask, navigate]);
  // A row opened from Recent keeps its place while the list is on screen (useRecentOpenedTasks).
  const { hold: holdRecentRow, outside: recentOutside } = recentOpened;
  // Recent is for opening what you looked at: a row with no session to open (a finished task,
  // one never started) opens its details instead of only being selected.
  const handleRecentRowClick = useLeanCallback((task: Task, e?: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => {
    holdRecentRow(task.id);
    if (recentOutside.has(task.id)) { openUnlistedTask(task); return; }
    if (!resolveTaskSessionId(task) && !(e && (e.metaKey || e.ctrlKey || e.shiftKey))) { handleExpandDetail(task); return; }
    handlePinnedCardClick(task, e);
  }, [holdRecentRow, recentOutside, openUnlistedTask, handlePinnedCardClick, handleExpandDetail]);
  const handleRecentExpandDetail = useLeanCallback((task: Task) => {
    holdRecentRow(task.id);
    (recentOutside.has(task.id) ? openUnlistedDetail : handleExpandDetail)(task);
  }, [holdRecentRow, recentOutside, openUnlistedDetail, handleExpandDetail]);
  const handleRecentStartSession = useLeanCallback((task: Task) => {
    holdRecentRow(task.id);
    onStartSession?.(task);
  }, [holdRecentRow, onStartSession]);

  const showProjectDetail = useLeanCallback((project: string) => {
    // The Inbox's group key is ''; its pane reads and saves the Inbox's own settings.
    setDetailTarget({ type: 'project', project: isInboxProject(project) ? INBOX_PROJECT : project });
    onClearFocus?.();
  }, []);
  // "Set up source…" in a draft's project picker opens this pane (utils/project-settings-open.ts).
  useEffect(() => onOpenProjectSettings(showProjectDetail), [showProjectDetail]);

  const handleUpdateTitle = useLeanCallback((id: string, title: string) => {
    if (onUpdate) onUpdate(id, { title });
  }, [onUpdate]);

  // ── Project label drag-reorder (Pinned tiers) ── Native HTML5 DnD on the
  // folder labels, deliberately OUTSIDE dnd-kit: labels never enter a
  // SortableContext (React #185 history), and drag events don't collide with
  // dnd-kit's mouse sensor. Dropping label A onto label B moves A's project
  // before B in the global `ordering.projects` list — the same list the Tasks
  // tab groups and the /tasks rail use, so all surfaces re-order together.
  const [labelDragProj, setLabelDragProj] = useState<string | null>(null);
  const [labelDropProj, setLabelDropProj] = useState<string | null>(null);
  const handleLabelDrop = useLeanCallback((active: string, target: string, visibleOrder: readonly string[]) => {
    setLabelDragProj(null);
    setLabelDropProj(null);
    // '' (Inbox) is a legal drag participant: it has no registry row, but its
    // POSITION among the tier's project runs is still user-arrangeable, so it
    // rides ordering.projects as the empty string.
    if (!ordering || active === target) return;
    const current = ordering.projectOrder ?? [];
    // Visible projects (this panel's grouped view order) supply names missing
    // from the explicit order — including '' when Inbox tasks exist.
    const visible: string[] = [];
    const seen = new Set<string>();
    for (const t of tasks) {
      const p = projectGroupKey(t.project);
      if (!seen.has(p.toLowerCase())) { seen.add(p.toLowerCase()); visible.push(p); }
    }
    const lower = new Set(current.map((n) => n.toLowerCase()));
    const merged = [...current];
    for (const p of visible) {
      if (!lower.has(p.toLowerCase())) { merged.push(p); lower.add(p.toLowerCase()); }
    }
    const from = merged.findIndex((n) => n.toLowerCase() === active.toLowerCase());
    const to = merged.findIndex((n) => n.toLowerCase() === target.toLowerCase());
    if (from === -1 || to === -1 || from === to) return;
    const next = [...merged];
    const [moved] = next.splice(from, 1);
    const below = visibleOrder.indexOf(active) < visibleOrder.indexOf(target);
    const targetIndex = next.findIndex(name => name.toLowerCase() === target.toLowerCase());
    next.splice(targetIndex + (below ? 1 : 0), 0, moved);
    // Reported, never swallowed: this is also what the menu's Move up / Move down
    // call, and a rejected reorder there would otherwise be an unhandled rejection
    // plus a row that silently snapped back.
    ordering.reorderProjects(next).catch((err) => {
      onOperationError?.(err instanceof Error ? err.message : 'Reorder failed');
    });
  }, [ordering, tasks, onOperationError]);

  /** Menu "Move up" / "Move down" for a project row — the keyboard/touch route to
   *  what dragging a label does. The caller passes the sequence IT draws (the main
   *  list's group order, or one tier's project runs), so "up" always means the row
   *  the user can see above this one; the swap itself is handleLabelDrop, so there
   *  is still exactly one place that writes `ordering.projectOrder`. */
  const moveProjectBy = useLeanCallback((seq: readonly string[], project: string, delta: -1 | 1) => {
    const index = seq.indexOf(project);
    if (index === -1) return;
    const target = seq[index + delta];
    if (target === undefined) return;
    handleLabelDrop(project, target, seq);
  }, [handleLabelDrop]);
  // The grouped list's neighbours, in the order it draws: one identity each, so a project's row
  // (ProjectGroup, a memo) is not drawn again for a new function.
  // useFavorites' toggle is a useCallback on the starred set: one star would hand all 72 project
  // headers a new prop.
  const toggleFavoriteProject = useLeanCallback((project: string) => { void favorites?.toggleFavoriteProject(project); }, []);
  const moveListProjectUp = useLeanCallback((project: string) => moveProjectBy(allGroupKeys, project, -1), []);
  const moveListProjectDown = useLeanCallback((project: string) => moveProjectBy(allGroupKeys, project, 1), []);

  // ── Separators (divider lines / headings inside a tier) ── Two lives:
  //
  //  • CUSTOM mode: the line is a REAL dnd-kit sortable unit — its id rides the
  //    tier's items (withSeparatorSentinels in clusterForTier), so cards yield
  //    around it during drags and it can be dragged itself. The persist logic
  //    lives with the drag handlers far above (syncCustomSepAnchors).
  //
  //  • PROJECT mode: PLAIN DOM + native HTML5 drag (same call the folder labels
  //    make): folders aren't sortable units, so the line between them can't be
  //    one either. sepDrag/sepPreview/sepDropAt below serve ONLY this mode.
  //
  // Position is stored as the ids of the rows ABOVE and BELOW the line, so a
  // reorder or a completed neighbour moves the line with its band instead of
  // stranding it at a dead index (see tier-separators.ts). `separators` and
  // persistSeparators are declared up next to clusterForTier.
  const [sepDrag, setSepDrag] = useState<string | null>(null);
  // Live drop target while dragging — rendered as the line's real position, so
  // the preview IS the frame that gets committed on drop.
  const [sepPreview, setSepPreview] = useState<TierSeparator | null>(null);
  const clearSepDrag = useLeanCallback(() => { setSepDrag(null); setSepPreview(null); }, []);

  const sepModeFor = useLeanCallback((tier: string): SeparatorMode =>
    (tierViewMode(tier) === 'custom' ? 'custom' : 'project'), [tierViewMode]);

  /** Resolve a pointer position inside a tier list into a separator placement.
   *  Rows are read from the DOM: what the user SEES is the only honest source for
   *  "which two rows did I drop between". */
  const sepDropAt = useLeanCallback((container: HTMLElement, tier: string, clientY: number): Omit<TierSeparator, 'id'> | null => {
    // A project fold's cards (By project) are not tier rows: a line never anchors to one.
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-task-id]:not(.status-section-card)'))
      .map((el) => ({ el, id: el.dataset.taskId ?? '' }))
      .filter((r) => r.id);
    if (rows.length === 0) return null;
    const mode = sepModeFor(tier);

    if (mode === 'project') {
      // A folder is ONE unit here, so the only legal spots are the boundaries
      // BETWEEN folders — never between a folder's label and its own cards. Each
      // run's vertical middle picks the side: drop in a folder's top half and the
      // line lands above it, bottom half and it lands below (= above the next).
      const runs: string[] = [];
      const span = new Map<string, { top: number; bottom: number }>();
      for (const r of rows) {
        const proj = projectGroupKey(pinnedTaskMap.get(r.id)?.project);
        const rect = r.el.getBoundingClientRect();
        const seen = span.get(proj);
        if (seen) {
          seen.top = Math.min(seen.top, rect.top);
          seen.bottom = Math.max(seen.bottom, rect.bottom);
        } else {
          span.set(proj, { top: rect.top, bottom: rect.bottom });
          runs.push(proj);
        }
      }
      if (runs.length < 2) return null; // one folder = no boundary to sit on
      let slot = runs.length;
      for (let i = 0; i < runs.length; i++) {
        const s = span.get(runs[i])!;
        if (clientY < s.top + (s.bottom - s.top) / 2) { slot = i; break; }
      }
      // Clamped inside the list: a line above the first folder or below the last
      // divides nothing, so a drag to either extreme snaps to the nearest real
      // boundary instead of parking somewhere with no meaning.
      slot = Math.min(Math.max(slot, 1), runs.length - 1);
      return { tier, mode, ...projectAnchorsForSlot(runs, slot) };
    }

    // Custom order: cards are the unit. First row whose vertical middle is below
    // the pointer; past the last row the slot is the end of the list.
    const ids = rows.map((r) => r.id);
    let idx = ids.length;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].el.getBoundingClientRect();
      if (clientY < r.top + r.height / 2) { idx = i; break; }
    }
    // A group is one unit here too, so a drop inside a cluster snaps below it. Done
    // on the SLOT (not just at render time) so the stored anchors are already
    // outside the group — otherwise the line's position would depend on the snap
    // forever and would jump the day that group dissolves.
    idx = snapSlotOutOfGroup(ids, idx, (id) => pinnedTaskMap.get(id)?.group_id ?? null);
    return { tier, mode, ...anchorsForSlot(ids, idx) };
  }, [sepModeFor, pinnedTaskMap]);

  /** DnD props for a tier's list container — accepts a dragged separator line. */
  const sepDropProps = useLeanCallback((tier: string) => ({
    onDragOver: (e: ReactDragEvent<HTMLDivElement>) => {
      if (!sepDrag) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const spot = sepDropAt(e.currentTarget, tier, e.clientY);
      if (spot) setSepPreview({ id: sepDrag, ...spot });
    },
    onDrop: (e: ReactDragEvent<HTMLDivElement>) => {
      const id = e.dataTransfer.getData('text/walnut-separator') || sepDrag;
      if (!id) return;
      e.preventDefault();
      const spot = sepDropAt(e.currentTarget, tier, e.clientY);
      clearSepDrag();
      if (!spot) return;
      persistSeparators(upsertSeparator(separators, { id, ...spot }));
    },
  }), [sepDrag, sepDropAt, clearSepDrag, persistSeparators, separators]);

  /** "Add separator" from a header "+". An empty list gets no line — it would have
   *  nothing to divide and nowhere to render, and a control that silently does
   *  nothing visible is worse than none. */
  const addSeparator = useLeanCallback((tier: string, project?: string) => {
    const mode = sepModeFor(tier);
    const tierIds = (tierIdsByTier.get(tier) ?? []).filter((id) => pinnedTaskMap.has(id));
    if (tierIds.length === 0) {
      onOperationError?.('Nothing to separate here yet: add a task first.');
      return;
    }
    const add = (sep: Omit<TierSeparator, 'id'>) =>
      persistSeparators([...separators, { id: newSeparatorId(), ...sep }]);

    if (mode === 'project') {
      const runs: string[] = [];
      for (const id of tierIds) {
        const p = projectGroupKey(pinnedTaskMap.get(id)?.project);
        if (!runs.includes(p)) runs.push(p);
      }
      // One folder means no boundary between folders. Say which mode does divide
      // inside a folder instead of failing silently.
      if (runs.length < 2) {
        onOperationError?.('Only one folder in this tier: "By project" puts a line BETWEEN folders. Set its Group to Flat to divide inside one.');
        return;
      }
      // The line goes on the side of the clicked folder that HAS a neighbour:
      // below by default ("end the band after this folder"), above when it is the
      // last one. Either way it divides something, which a line at the very top or
      // bottom of the tier would not. A tier-level "+" has no folder, so it takes
      // the first boundary and the user drags from there.
      const idx = project !== undefined ? runs.indexOf(project) : 0;
      const slot = idx === -1 ? 1 : Math.min(idx + 1, runs.length - 1);
      add({ tier, mode, ...projectAnchorsForSlot(runs, slot) });
      return;
    }
    // Custom order: land at the TOP of the list, so it appears right where the
    // click was and can be dragged down from there.
    add({ tier, mode, ...anchorsForSlot(tierIds, 0) });
  }, [sepModeFor, tierIdsByTier, pinnedTaskMap, persistSeparators, separators, onOperationError]);

  const deleteSeparator = useLeanCallback((id: string) => {
    persistSeparators(removeSeparator(separators, id));
  }, [persistSeparators, separators]);

  /** Name (or clear the name of) a line — a named line renders as a section
   *  heading. Empty text removes the field so the record stays a plain line. */
  const renameSeparator = useLeanCallback((id: string, label: string) => {
    const sep = separators.find((s) => s.id === id);
    if (!sep || (sep.label ?? '') === label) return;
    const next = { ...sep };
    if (label) next.label = label; else delete next.label;
    persistSeparators(upsertSeparator(separators, next));
  }, [persistSeparators, separators]);

  // ── "+ → New task" targets ── The header "+" doesn't create a titled task by
  // itself; it opens the inline add row in the scope that was clicked (tier
  // bottom, or the end of one project run). Nonce-keyed so clicking "+" again
  // re-focuses an already-open row.
  const [tierAddSignal, setTierAddSignal] = useState<{ tier: string; nonce: number } | null>(null);
  const [runAddSignal, setRunAddSignal] = useState<{ tier: string; project: string; nonce: number } | null>(null);
  const addTaskToTier = useLeanCallback((tier: string) => {
    setTierAddSignal({ tier, nonce: Date.now() });
  }, []);
  const addTaskToRun = useLeanCallback((tier: string, project: string) => {
    // The ghost row is rendered INSIDE the project's run, so a folded project
    // would hide the very row this click asked for. Unfold first.
    expandProject(project, { tier });
    setRunAddSignal({ tier, project, nonce: Date.now() });
  }, [expandProject]);
  const tierAddOpenSignal = useLeanCallback((tier: string) =>
    (tierAddSignal?.tier === tier ? tierAddSignal.nonce : undefined), [tierAddSignal]);
  const consumeTierAddSignal = useLeanCallback(() => setTierAddSignal(null), []);
  /** The inline add row for ONE project run inside a tier. Mounted only while that
   *  run is the "+"-picked target — the tier's own bottom row covers the default
   *  case, and a permanent ghost row per project would triple the list's chrome.
   *  Consuming the signal zeroes the nonce instead of unmounting: dropping the row
   *  the moment it opens would eat the click that asked for it. */
  const reorderWatching = useWatchReorder();
  // The row predicates are lean callbacks, not arrows in the memo: an arrow made there keeps the
  // render that built the handlers alive (useLeanCallback.ts).
  const isPinnedRow = useLeanCallback((id: string) => !!pinnedTaskIds?.has(id), [pinnedTaskIds]);
  const tierLabelOf = useLeanCallback((tier: FocusTier) => tierDisplayLabel(tier, customTiers), [customTiers]);
  // A watched task stays under Watching when it completes: it never fades out.
  const isSectionRowVanishing = useLeanCallback((t: Task) => graceExiting && heldInGrace(t) && !isWatched(t), [graceExiting, heldInGrace]);
  const sectionRowHandlers = useMemo<SectionRowHandlers>(() => ({
    focusedTaskId,
    limitFlash,
    limitLive,
    suppressDetail,
    openSessionTaskIds,
    isPinned: isPinnedRow,
    tierOf: getTier,
    viewSection: effectiveSection,
    tierLabel: tierLabelOf,
    twoLine: needsSection && effectiveSection !== 'recent' && effectiveSection !== 'tasks',
    isVanishing: isSectionRowVanishing,
    onLoadMore: askArchive,
    onClick: handleRowPress,
    onSetPhase: setPhaseOrComplete,
    onUpdateTitle: onUpdate ? handleUpdateTitle : undefined,
    onSetPriority,
    onSetDate,
    onSetStartDate,
    onPinTask,
    onUnpinTask,
    onSetTier,
    onExpandDetail: handleExpandDetail,
    onClearFocus,
    onOpenSession,
    onStartSession,
    onMoveToProject: onMoveTask ? handleMoveToProject : undefined,
    onDelete,
    onFilterProject: jumpToProject,
    // Watching is the user's own order: its rows drag (watchReorder).
    onReorderWatching: isSearchMode ? undefined : reorderWatching,
  }), [isSearchMode, reorderWatching, focusedTaskId, limitFlash, limitLive, suppressDetail, openSessionTaskIds, isPinnedRow, getTier, effectiveSection, needsSection, tierLabelOf, isSectionRowVanishing, askArchive, handleRowPress, setPhaseOrComplete, onUpdate, handleUpdateTitle, onSetPriority, onSetDate, onSetStartDate, onPinTask, onUnpinTask, onSetTier, handleExpandDetail, onClearFocus, onOpenSession, onStartSession, onMoveTask, handleMoveToProject, onDelete, jumpToProject]);
  // The By project design (panel-design.ts): each region's waiting and completed tasks
  // by project, drawn as folds at the end of the project. A tier region holds its own
  // pins; the list holds the rest (the pins too, outside the stacked view).
  const projectFoldsOn = sectionsActive && panelDesign === 'project';
  const [openProjectFolds, toggleProjectFold] = useProjectFolds();
  // Each region's own tasks: a tier its pins, the list the rest (and the pins outside
  // the stacked view), for the per-project counts and folds of its project headings.
  const regionTasks = useMemo(() => {
    const regions = new Map<string, Task[]>();
    if (!sectionsActive) return regions;
    const list: Task[] = [];
    for (const t of tasks) {
      const pinned = !!pinnedTaskIds?.has(t.id) && !(t.group_id && hiddenGroups?.has(t.group_id));
      if (pinned) {
        const tier = getTier(t.id) ?? 'satellite';
        const arr = regions.get(tier);
        if (arr) arr.push(t); else regions.set(tier, [t]);
      }
      if (!pinned || !dedupePinned) list.push(t);
    }
    regions.set('list', list);
    return regions;
  }, [sectionsActive, tasks, pinnedTaskIds, hiddenGroups, getTier, dedupePinned]);
  const regionRules = useMemo(() => sectionRulesFor(filterEvalCtx), [filterEvalCtx]);
  const foldRegions = useMemo(() => {
    const regions = new Map<string, Map<string, ProjectFoldTasks>>();
    if (!projectFoldsOn) return regions;
    for (const [region, arr] of regionTasks) regions.set(region, foldTasksByProject(arr, regionRules.passes, regionRules.snoozed));
    return regions;
  }, [projectFoldsOn, regionTasks, regionRules]);
  const projectFoldsFor = useLeanCallback((region: string, project: string, label?: boolean) => (
    <ProjectStatusFolds key={`folds:${region}:${project}`} region={region} project={project}
      tasks={foldRegions.get(region)?.get(project)} open={openProjectFolds} onToggle={toggleProjectFold}
      handlers={sectionRowHandlers} label={label} />
  ), [foldRegions, openProjectFolds, toggleProjectFold, sectionRowHandlers]);
  const runAddRow = useLeanCallback((tier: string, project: string) => (
    <InlineAdd
      key={`runadd:${tier}:${project}`}
      draftId={`run:${tier}:${project}`}
      label={`Add to ${projectDisplayName(project)}…`}
      openSignal={runAddSignal?.tier === tier && runAddSignal.project === project ? runAddSignal.nonce : undefined}
      onOpenSignalConsumed={() => setRunAddSignal((s) => (s ? { ...s, nonce: 0 } : s))}
      onAdd={(title) => onCreate({ title, priority: 'none', project: project || undefined, pinnedTier: tier as FocusTier })}
    />
  ), [runAddSignal, onCreate]);

  // Render one tier's items from its ID array (NOT its Task array): a `group:*`
  // sentinel id — present only while that group is being dragged (the drag start
  // collapses its member run to this single id) — has no Task in the map, so we must
  // walk ids and branch. For a real task id we emit the standalone group chip just
  // before the group's LEAD member (static header at rest); the sentinel emits the
  // chip alone (it IS the whole cluster mid-drag). The chip's key is stable across
  // both states (`group:<gid>:<tier>`) so React keeps the same drag node through the
  // idle→collapsed handoff — dnd-kit's active node must not remount mid-drag.
  const movePinnedRow = useLeanCallback((taskId: string, neighborId: string, tier: FocusTier) => {
    let next = [...pinnedTaskIds ?? []];
    if (tierSort(tier) !== 'manual') {
      // A sorted tier draws no hand order to swap in: the order it shows becomes its
      // pin order, the move is made there, and the tier switches to Manual.
      const shown = taskIdsOnly(tierIdsAtRest.get(tier) ?? []);
      const members = new Set(shown);
      let k = 0;
      next = next.map((id) => (members.has(id) ? shown[k++] ?? id : id));
      setTierSort(tier, 'manual');
      showSortToast(`${tierDisplayLabel(tier, customTiers)} switched to Manual order`);
    }
    const from = next.indexOf(taskId), to = next.indexOf(neighborId);
    if (from < 0 || to < 0) return;
    [next[from], next[to]] = [next[to], next[from]];
    onReorderPinned?.(next);
  }, [pinnedTaskIds, onReorderPinned, tierSort, setTierSort, tierIdsAtRest, showSortToast, customTiers]);
  const renderTierItems = useLeanCallback((ids: string[], tier: FocusTier, groupMeta: Map<string, GroupRenderInfo>) => {
    const out: ReactNode[] = [];
    // Project labels — a slim row above each project run (ids are pre-clustered by
    // project). Each one is a `tierproj:` sentinel IN the ids (withProjectLabels), so
    // dnd-kit displaces it with its run and the slot a drag opens is drawn under the
    // project it really lands in. Present only in 'project' view mode and when two or
    // more projects have a visible card here (pruneTierLabels) — a single label
    // (incl. a lone "Inbox") separates nothing and is pure noise.
    const distinctProjects = new Set<string>();
    // Cards this project has in this tier (the label's count badge). Tier-local like
    // the folder chip's badge: counting cards this tier does not hold would make the
    // number jump for no visible reason. Deliberately NOT "visible rows": a card hidden
    // by a collapsed FOLDER still counts, and the full count above a FOLDED run is the
    // point, that number is what tells you what is behind the fold.
    const projectRowCount = new Map<string, number>();
    // The AT-REST ids, not the array being walked (see tierIdsAtRest): mid-drag `ids`
    // is missing a dragged folder's members, which can silently drop this tier under
    // the 2-project label threshold and pop every folded run open under the pointer.
    for (const id of tierIdsAtRest.get(tier) ?? ids) {
      const t = pinnedTaskMap.get(id);
      if (!t) continue;
      const p = projectGroupKey(t.project);
      distinctProjects.add(p);
      projectRowCount.set(p, (projectRowCount.get(p) ?? 0) + 1);
    }
    // 'custom' view mode = raw pin order: no project runs exist, so no labels.
    // Labels STAY during a card drag (hiding them collapsed the tier into a
    // disorienting flat list mid-drag, seen 2026-08-13) but render INERT: no drag
    // handle, no "+", no hover — read-only separators until the drop lands.
    const showFolders = ids.some(isTierLabelId);
    const foldersInert = isPinnedDragActive;
    /**
     * Is this project's run folded shut right now?
     *
     * A folded run is HIDDEN (display:none via .tier-project-collapsed), never
     * unmounted: its ids stay in this tier's SortableContext, and dropping them
     * would shift dnd-kit's indices under a live drag. Gated on `showFolders`
     * because the label row is the ONLY way back — hiding a run in a tier that
     * draws no label (single project, or 'custom' view mode) would be a one-way
     * door: the fold outlives the label (it is saved, and a second project can
     * leave the tier).
     */
    const runHidden = (p: string) => showFolders && isRunCollapsed(tier, p);
    // Folders fold per tier. A folder under a folded ANCESTOR hides with it, chip
    // and cards (display:none, ids stay in the SortableContext); the folded
    // folder's own chip stays as the way back.
    const folded = (gid: string) => isFoldedAt(folderFolds, tier, gid);
    const underFold = (gid: string) => folderParents.size > 0 && folderAncestors(gid, folderParents).some(folded);
    // Project run sequence (first-seen order) — decides which SIDE of the target
    // the drop indicator draws on. handleLabelDrop's splice means the dragged
    // project takes the target's slot: dragging UP lands before the target
    // (line above), dragging DOWN lands after it (line below).
    const projSeq: string[] = [];
    for (const p of distinctProjects) projSeq.push(p);
    const dropSide = (targetProj: string): 'above' | 'below' =>
      // null check, not truthiness — '' (Inbox) is a legal dragged project.
      labelDragProj !== null && projSeq.indexOf(labelDragProj) > projSeq.indexOf(targetProj) ? 'above' : 'below';

    // Divider lines. CUSTOM mode: the lines are already IN `ids` as sortable
    // sentinels (clusterForTier) — the walk below renders them in place, and
    // placeSeparators must not run or every line would draw twice. PROJECT mode:
    // native-drag placement, with the live drag preview substituted for the
    // stored entry so what the user sees mid-drag is literally what gets saved.
    const sepMode: SeparatorMode = tierViewMode(tier) === 'custom' ? 'custom' : 'project';
    const sorted = tierSort(tier) !== 'manual';
    const sepList = sorted ? NO_SEPARATORS : sepPreview ? upsertSeparator(separators, sepPreview) : separators;
    const sepPlacement = sepMode === 'project' ? placeSeparators({
      ids,
      projectOf: (id) => { const t = pinnedTaskMap.get(id); return t ? projectGroupKey(t.project) : null; },
      // A group is one unit: without this a line anchored to a card that later
      // joined a cluster ends up between two members and splits it.
      groupOf: (id) => pinnedTaskMap.get(id)?.group_id ?? null,
      tier,
      mode: sepMode,
      separators: sepList,
    }) : null;
    const sepRow = (sep: TierSeparator) => (
      <TierSeparatorRow key={sep.id} id={sep.id} label={sep.label} inert={isPinnedDragActive}
        isDragging={sepDrag === sep.id}
        onDragStart={setSepDrag} onDragEnd={clearSepDrag} onDelete={deleteSeparator}
        onRename={renameSeparator} />
    );
    // A tier whose visible rows are all filtered away draws no lines: nothing to
    // divide (mirrors placeSeparators' empty-tier rule for the sentinel path).
    const anyTaskVisible = ids.some((id) => pinnedTaskMap.has(id));

    let prevProject: string | null = null;
    const foldsShown = new Set<string>();
    const closeRunFolds = (p: string) => {
      if (foldsShown.has(p) || runHidden(p)) return;
      foldsShown.add(p);
      out.push(projectFoldsFor(tier, p));
    };
    // A drag preview can split one project's run in two. Each project's lines and
    // add row go out once, and a repeated label needs its own key: a duplicate key
    // leaves an orphaned label in the DOM after the drop.
    const runsSeen = new Map<string, number>();
    let runAddShown = false;
    /**
     * The rows that open a project's run (its lines, its label) and close the one
     * before it (that run's inline "add task" row), emitted the first time a row of
     * `proj` is walked. Both a folder chip and a card can be that first row, so both
     * branches below go through here.
     */
    const enterRun = (proj: string, labelId?: string) => {
      if (proj === prevProject && !labelId) return;
      // Leaving a project run: its inline "add task" row belongs to the run above,
      // so it goes out BEFORE the next folder label.
      if (sepMode === 'project' && prevProject !== null) {
        // runHidden gate: the signal is nonce-independent, so folding the project
        // AFTER opening the row would otherwise leave an "Add to X…" row floating
        // under a shut label, and typing in it would create a task into a run the
        // user cannot see.
        if (!runAddShown && runAddSignal?.tier === tier && runAddSignal.project === prevProject && !runHidden(prevProject)) {
          out.push(runAddRow(tier, prevProject));
          runAddShown = true;
        }
        // By project design: the run's folded waiting and completed rows close it.
        if (projectFoldsOn && prevProject !== proj) closeRunFolds(prevProject);
      }
      const runIndex = runsSeen.get(proj) ?? 0;
      runsSeen.set(proj, runIndex + 1);
      // A line placed between folders draws ABOVE this folder's label, outside the
      // folder entirely — a folder is one unit in this mode, and a line between a
      // label and its own cards would read as a split folder, not a band boundary.
      if (sepPlacement && runIndex === 0) {
        for (const sep of sepPlacement.aboveProject.get(proj) ?? []) out.push(sepRow(sep));
      }
      if (labelId) {
        out.push(
          <TierProjectLabelRow
            key={labelId}
            sortableId={labelId}
            project={proj}
            count={projectRowCount.get(proj) ?? 0}
            collapsed={isRunCollapsed(tier, proj)}
            inert={foldersInert}
            dropIndicator={labelDropProj === proj && labelDragProj !== proj ? dropSide(proj) : null}
            // The project-reorder drag stays HERE, next to `ordering.projects`.
            // Inbox ('') drags too — its slot rides that list as the empty string.
            // '' is falsy, so every gate below checks against null (the "no drag"
            // sentinel), never truthiness.
            dragProps={{
              draggable: !foldersInert,
              onDragStart: (e) => {
                e.dataTransfer.setData('text/walnut-project', proj);
                e.dataTransfer.effectAllowed = 'move';
                setLabelDragProj(proj);
              },
              onDragEnd: () => { setLabelDragProj(null); setLabelDropProj(null); },
              onDragOver: (e) => {
                if (labelDragProj !== null && labelDragProj !== proj) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setLabelDropProj(proj);
                }
              },
              onDragLeave: () => { if (labelDropProj === proj) setLabelDropProj(null); },
              onDrop: (e) => {
                e.preventDefault();
                // getData returns '' both for "no payload" AND for an Inbox drag —
                // labelDragProj (state) disambiguates; null means no live drag.
                const fromData = e.dataTransfer.getData('text/walnut-project');
                const active = fromData !== '' ? fromData : labelDragProj;
                if (active !== null) handleLabelDrop(active, proj, projSeq);
              },
            }}
            onToggleCollapse={(p) => toggleRun(tier, p)}
            onAddTask={(p) => addTaskToRun(tier, p)}
            onAddSeparator={sorted ? undefined : (p) => addSeparator(tier, p)}
            onAddFolder={onCreateFolder ? handleCreateFolder : undefined}
            // Named projects only: a launch seeds the project's default folder and
            // Inbox has no registry row to carry one.
            onAddSession={proj && onOpenLauncherForProject ? onOpenLauncherForProject : undefined}
            isFavorite={favorites?.isProjectFavorite(proj)}
            onToggleFavorite={favorites?.toggleFavoriteProject}
            onViewDetails={showProjectDetail}
            // Neighbours = this tier's own run sequence, the same list the drag's
            // drop-side calculation uses, so the menu and the drag agree on "above".
            onMoveUp={(p) => moveProjectBy(projSeq, p, -1)}
            onMoveDown={(p) => moveProjectBy(projSeq, p, 1)}
          />
        );
      }
      prevProject = proj;
    };
    /** The folder chip for `gid`, drawn by whichever branch meets the folder first. */
    // A folder holding only one subfolder here draws with it as ONE row, "A / B"
    // (folderChains): the row drags as A, takes drops into B, and folds the pair.
    const chains = tierChains.get(tier);
    const drawnParents = chainedParents(folderParents, chains);
    // The dragged card's gap is indented where the card lands: in the folder lit for it
    // in this tier, or out in the loose column.
    const into = folderTargetId ? parseIntoFolderId(folderTargetId) : null;
    const dragLandingDepth = into && into.tier === tier ? folderDepth(into.groupId, drawnParents) : null;
    const chipFor = (gid: string, project: string | undefined, count: number) => {
      const chain = chains?.get(gid);
      const leaf = chain ? chain[chain.length - 1] : gid;
      return (
        <GroupChip key={groupSortableId(gid, tier)} groupId={gid} tier={tier}
          label={taskGroups?.[leaf] ?? ''}
          path={chain?.slice(0, -1).map((g) => ({ groupId: g, label: taskGroups?.[g] ?? '' }))}
          leafId={chain ? leaf : undefined}
          project={project}
          showProjectPrefix={!showFolders}
          count={chain ? ids.filter((id) => pinnedTaskMap.get(id)?.group_id === leaf).length : count}
          depth={folderDepth(gid, drawnParents)}
          collapsed={chain ? chain.some(folded) : folded(gid)}
          // The RUN's project decides, not the folder's registry project: this chip is
          // drawn inside the bucket its members cluster into, and that bucket is what
          // the label row folds. `prevProject` IS that bucket (enterRun just set it).
          projectCollapsed={(prevProject !== null ? runHidden(prevProject) : false) || underFold(gid)}
          inert={foldersInert}
          isDropTarget={folderTargetId === intoFolderId(leaf, tier)}
          // A chain folds as one: shut any of it, and the row opens it all again.
          onToggleCollapse={chain
            ? () => { const shut = chain.filter(folded); for (const g of shut.length > 0 ? shut : [gid]) toggleFolder(tier, g); }
            : (id) => toggleFolder(tier, id)}
          onMoveToProject={handleMoveFolderToProject}
          onRename={handleRenameGroup}
          onDissolve={handleDissolveGroup} onHide={handleHideGroup} />
      );
    };
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (isSeparatorId(id)) {
        // Custom-mode line: a real sortable unit — the strategy moves it with the
        // rows around it, so it can never be visually crossed mid-drag.
        const sep = separators.find((s) => s.id === id);
        if (sep && anyTaskVisible) {
          out.push(
            <SortableTierSeparatorRow key={id} id={id} tier={tier} label={sep.label}
              onDelete={deleteSeparator} onRename={renameSeparator} />
          );
        }
        continue;
      }
      if (isTierLabelId(id)) {
        enterRun(tierLabelProject(id), id);
        continue;
      }
      if (isGroupSentinel(id)) {
        // A sentinel sits immediately before its member run (withGroupSentinels).
        // When the run follows at rest, the LEAD MEMBER branch below emits the chip,
        // so it lands after that row's folder label / separator lines — the placement
        // those two features were written around. The sentinel draws the chip itself
        // when no run follows: an ANCESTOR folder with no card of its own in this
        // tier (its heading, a real sortable row like every other), or the folder
        // being dragged, whose subtree is collapsed away so the chip IS the whole
        // cluster. Same key in both states, so React keeps one chip instance and
        // dnd-kit's active node never remounts mid-drag.
        const gid = parseGroupSentinelGid(id);
        const next = ids[i + 1];
        const runFollows = next !== undefined && !isGroupSentinel(next)
          && pinnedTaskMap.get(next)?.group_id === gid;
        if (runFollows) continue;
        // One pass for both facts this chip needs (owning project + member count),
        // and ONE precedence rule shared with the lead-member branch below.
        const facts = pinnedFolderFacts(gid, pinnedTaskMap);
        const project = folderOwnerProject(folderMeta?.[gid], facts.member);
        // Without labels the folder's own project opens its run: with no card of its
        // own here, this chip can be the first row of the project in this tier.
        if (!showFolders && project !== undefined) enterRun(project);
        out.push(chipFor(gid, project, facts.count));
        continue;
      }
      const task = pinnedTaskMap.get(id);
      if (!task) continue;
      const proj = projectGroupKey(task.project);
      // With labels, the label sentinel opened this run; a card a cross-tier drag
      // dropped into another project's run is drawn in THAT run, where it will land.
      if (!showFolders) enterRun(proj);
      const gi = groupMeta.get(id);
      // A chained folder's row is its chain's top chip (the sentinel branch).
      if (gi?.isLead && !(chains && [...chains.values()].some((c) => c.indexOf(gi.groupId) > 0))) {
        // Same precedence rule as the sentinel branch; the lead member IS the
        // fallback here, so this never renders an unknown project.
        out.push(chipFor(gi.groupId, folderOwnerProject(folderMeta?.[gi.groupId], task), gi.count));
      }
      out.push(
        <SortableTierCard key={task.id} task={task} tier={tier} isFocused={focusedTaskId === task.id}
          isVanishing={graceExiting && (keepWhileCompleting(task) || (keepWhileParking(task) && waitingWillHide))}
          isSessionOpen={openSessionTaskIds?.has(task.id) ?? false}
          isDetailOpen={focusedTaskId === task.id && !suppressDetail}
          onClick={handlePinnedCardClick} onSetTier={onSetTier} onUnpinTask={onUnpinTask}
          onPinTask={onPinTask} onSetPriority={onSetPriority} onSetDate={onSetDate} onSetStartDate={onSetStartDate}
          onExpandDetail={handleExpandDetail} onClearFocus={onClearFocus} onOpenSession={onOpenSession}
          onStartSession={onStartSession}
          onSetPhase={setPhaseOrComplete} onUpdateTitle={onUpdate ? handleUpdateTitle : undefined}
          onDelete={onDelete} onMoveToProject={onMoveTask ? handleMoveToProject : undefined}
          groupInfo={gi} folderCollapsed={!!(gi && (folded(gi.groupId) || underFold(gi.groupId)))}
          projectCollapsed={runHidden(showFolders && prevProject !== null ? prevProject : proj)}
          selectMode={selectMode}
          isSelected={selectedIds.has(task.id)} onSelectToggle={onSelectToggle}
          onMoveUp={i > 0 && sameProjectKey(pinnedTaskMap.get(ids[i - 1])?.project, task.project) && pinnedTaskMap.get(ids[i - 1])?.group_id === task.group_id ? () => movePinnedRow(task.id, ids[i - 1], tier) : undefined}
          onMoveDown={i < ids.length - 1 && sameProjectKey(pinnedTaskMap.get(ids[i + 1])?.project, task.project) && pinnedTaskMap.get(ids[i + 1])?.group_id === task.group_id ? () => movePinnedRow(task.id, ids[i + 1], tier) : undefined}
          onStartSelect={onStartSelect} isGroupTarget={groupTargetId === task.id} landingDepth={task.id === activeDragPinnedId ? dragLandingDepth : undefined}
          filterOverrideReason={task.id === filterOverrideId || task.id === fadingOverrideId ? filterOverrideNode : undefined} />
      );
    }
    // Project-mode lines whose neighbours are all gone end up here, at the bottom
    // of the tier: the user placed them, only their neighbourhood moved on. Then
    // the last run's inline "add task" row.
    if (sepPlacement) for (const sep of sepPlacement.tail) out.push(sepRow(sep));
    const lastScope = prevProject ?? '';
    // Same runHidden gate as the mid-list push above.
    if (sepMode === 'project' && !runAddShown && runAddSignal?.tier === tier && runAddSignal.project === lastScope && !runHidden(lastScope)) {
      out.push(runAddRow(tier, lastScope));
    }
    // By project design: the last run's folds, then the projects with only waiting
    // tasks in this tier, each under its own name. In one list (no runs) every
    // project's folds go at the end.
    const region = projectFoldsOn ? foldRegions.get(tier) : undefined;
    if (region) {
      if (sepMode === 'project' && prevProject !== null) closeRunFolds(prevProject);
      const drawnRuns = sepMode === 'project' ? new Set(runsSeen.keys()) : new Set<string>();
      for (const p of leftoverFoldProjects(region, drawnRuns)) out.push(projectFoldsFor(tier, p, true));
    }
    return out;
  }, [filterOverrideId, fadingOverrideId, filterOverrideNode, movePinnedRow, tierIdsAtRest, pinnedTaskMap, taskGroups, folderMeta, folderFolds, toggleFolder, handleMoveFolderToProject, focusedTaskId, openSessionTaskIds, suppressDetail, handlePinnedCardClick, onSetTier, onUnpinTask, onPinTask, onSetPriority, onSetDate, handleExpandDetail, onClearFocus, onOpenSession, onStartSession, setPhaseOrComplete, onUpdate, handleUpdateTitle, onDelete, onMoveTask, handleMoveToProject, selectMode, selectedIds, onSelectToggle, onStartSelect, groupTargetId, handleRenameGroup, handleDissolveGroup, handleHideGroup, keepWhileCompleting, keepWhileParking, waitingWillHide, recentTick, graceExiting, isPinnedDragActive, labelDragProj, labelDropProj, handleLabelDrop, tierViewMode, onOpenLauncherForProject, separators, sepPreview, sepDrag, setSepDrag, clearSepDrag, deleteSeparator, renameSeparator, addSeparator, addTaskToRun, runAddRow, runAddSignal, isRunCollapsed, toggleRun, favorites, showProjectDetail, onCreateFolder, handleCreateFolder, moveProjectBy, folderParents, folderTargetId, tierChains, activeDragPinnedId, tierSort, projectFoldsOn, foldRegions, projectFoldsFor, sectionsActive]);

  // The regular task list gets its own PINNED/RECENT-style collapsible bar.
  // Outside the stacked view the Tasks tab IS the list — it can't be folded away.
  // A live search also unfolds it (matching isFolded): hits must never hide
  // behind a chevron the user folded before searching.
  // The Threads filter of a search (threads_search), kept as the panel's view: on, the list holds the
  // threads found instead of tasks, in every view (Recent too: no tier or Recent row beside them). Offered once a thread is found, and kept while it is on.
  const [threadsPicked, setThreadsPicked] = usePageView<boolean>('home', 'searchThreads', false, isBoolean);
  const toggleThreads = useLeanCallback(() => setThreadsPicked((v) => !v), [setThreadsPicked]);
  const threadsOffered = isSearchMode && threadSearchOn && (threadsPicked || (threadResults?.length ?? 0) > 0);
  const threadsShown = threadsOffered && threadsPicked;
  const tasksCollapsed = isAll && !isSearchMode && collapsedSections.has('tasks');
  const tasksVisible = showSection('tasks') || threadsShown;
  // The project name row lives in the grouped list: when that list goes away
  // (folded, flat, a search), the request ends with it instead of popping back
  // with the caret on the next unfold.
  const newProjectRowHost = tasksVisible && !tasksCollapsed && !isSearchMode && groupBy !== 'none';
  useEffect(() => { if (!newProjectRowHost) setNewProjectOpen(false); }, [newProjectRowHost]);
  // "Collapse all" for the Pinned heading's menu: folds every tier at once.
  const allTiersFolded = allTierKeys.every((tier) => collapsedSections.has(tier));
  const setAllTiersFolded = (fold: boolean) => {
    if (isSearchModeRef.current) return;
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      for (const tier of allTierKeys) { if (fold) next.add(tier); else next.delete(tier); }
      persistSet(LS_COLLAPSED_SECTIONS_KEY, next);
      return next;
    });
  };
  // Any pinned tier showing? Drives whether the pinned wrapper mounts at all.
  // R3-02: a phone's first load paints only the spinner, nothing tappable that
  // the Needs-you strip and the rows would then push down under the thumb. Until
  // the first list lands, whatever rows the list holds: a task written meanwhile
  // reaches it as an event first, and that one row used to open this gate, so the
  // tier rows painted around it and the list then put the strip above them.
  const phoneFirstLoad = bannerInList && loading;
  const anyTierVisible = !threadsShown && (showSection('focus') || showSection('satellite')
    || (customTiers ?? []).some((t) => showSection(t.id)));
  const recentVisible = !threadsShown && showSection('recent');
  // Section counts for the tab badges. `focus`/`satellite`/`recent`
  // come from the already-computed display arrays, so the badges track exactly what
  // the tab would render (incl. project/filter scoping).
  const hits = (list: readonly Task[]) => (overrideOnlyIds.size === 0 ? list.length
    : list.reduce((n, t) => n + (overrideOnlyIds.has(t.id) ? 0 : 1), 0));
  // The tasks Watching and Needs you draw above the list still count for their tab:
  // a badge reads the view's open work, wherever on the panel it is drawn.
  const topSectionHits = useMemo(() => {
    const byTier = new Map<string, number>();
    let total = 0;
    if (isSearchMode) return { byTier, total };
    for (const t of tasks) {
      if (!inTopSection(t) || !passesChips(t, boardEvalCtx)) continue;
      total += 1;
      if (!pinnedTaskIds?.has(t.id) || (t.group_id && hiddenGroups?.has(t.group_id))) continue;
      const tier = getTier(t.id);
      if (tier) byTier.set(tier, (byTier.get(tier) ?? 0) + 1);
    }
    return { byTier, total };
  }, [isSearchMode, tasks, inTopSection, boardEvalCtx, pinnedTaskIds, hiddenGroups, getTier]);
  const tierHits = (tier: string, list: readonly Task[]) => hits(list) + (topSectionHits.byTier.get(tier) ?? 0);
  const sectionCounts: Partial<Record<TodoSection, number>> = {
    focus: tierHits('focus', focusTasksDisplay),
    satellite: tierHits('satellite', satelliteTasksDisplay),
    recent: hits(visibleRecentTasks),
    // Real hits only: descendant CONTEXT rows never inflate the badge. A search
    // counts the rows it draws (folded Completed / Related rows wait), F06.
    tasks: isSearchMode ? (searchResultCount ?? 0) : matchedIds.size + topSectionHits.total,
  };
  for (const def of customTiers ?? []) {
    sectionCounts[def.id] = tierHits(def.id, customTierRender[def.id]?.display ?? []);
  }
  sectionCounts.pinned = (sectionCounts.focus ?? 0) + (sectionCounts.satellite ?? 0)
    + (customTiers ?? []).reduce((sum, def) => sum + (sectionCounts[def.id] ?? 0), 0);
  // WAITING pins a tier holds but hides by default: a tier with only those keeps its tab
  // under "Hide empty tabs" (the footer's "N waiting hidden" needs the tab to be
  // reachable). Completed pins do not count; they accumulate forever.
  const sectionHeldCounts = useMemo((): Partial<Record<TodoSection, number>> => {
    if (waitingRevealed || isSearchMode) return {};
    const held: Partial<Record<TodoSection, number>> = {};
    const parked = tasks.filter((t) => t.phase === 'WAITING' && pinnedTaskIds?.has(t.id) && !(t.group_id && hiddenGroups?.has(t.group_id)));
    if (parked.length === 0) return held;
    const tierSets: Array<[TodoSection, Set<string> | undefined]> = [
      ['focus', focusTaskIds],
      ...Object.entries(customTierIds ?? {}),
    ];
    for (const t of parked) {
      const tier = tierSets.find(([, ids]) => ids?.has(t.id))?.[0] ?? 'satellite';
      held[tier] = (held[tier] ?? 0) + 1;
    }
    return held;
  }, [tasks, waitingRevealed, isSearchMode, pinnedTaskIds, focusTaskIds, customTierIds, hiddenGroups]);
  // One count for the filter row, every tab badge and the hit rows (4.6): real
  // hits only (no focus-override row, no descendant context rows). All counts
  // the list hits, which already hold every pin that passes the chips.
  sectionCounts.all = isSearchMode ? (searchResultCount ?? 0) : matchedIds.size + topSectionHits.total;
  // A search on Recent counts the Recent rows it leaves, not the all-task hits.
  const filterCount = loading ? null
    : isSearchMode ? (effectiveSection === 'recent' ? visibleRecentTasks.length : (searchResultCount ?? 0))
    : (sectionCounts[effectiveSection] ?? 0);
  const toggleIncludeComplete = useLeanCallback(() => setShowDoneResults((v) => !v), []);
  // The view name rides in the filter row whenever no tab shows it: the bar is
  // hidden, or the view is Projects, which the bar never draws (F36).
  const viewItemLabel = (!quickViews || effectiveSection === 'tasks') && effectiveSection !== 'all'
    ? (allViews(customTiers ?? []).find((v) => v.id === effectiveSection)?.label ?? effectiveSection)
    : null;
  // The note on a task opened from outside that this tab does not draw (noteOffView): it lasts
  // while that task stays open on this tab; its button is the one way it changes the tab.
  const offViewTask = offView && offView.taskId === focusedTaskId && offView.from === effectiveSection && !isSearchMode
    ? tasks.find((t) => t.id === offView.taskId) : undefined;
  const tabName = (id: string) => tabBarTabs(customTiers).find((t) => t.id === id)?.label ?? tierDisplayLabel(id, customTiers);
  const offViewNote = offView && offViewTask ? (
    <OffViewNote
      title={orgDisplayTitle(offViewTask)}
      here={tabName(offView.from)}
      there={tabName(offView.target)}
      onShow={() => {
        const { taskId, target } = offView;
        log.info('todo-panel', 'off-view show', { taskId, target });
        setOffView(null);
        handleSectionChange(target);
        // The full locate again on that tab: it opens the fold holding the task and scrolls to it.
        // In a transition like the tab change, so it renders with the new tab, never before it.
        startTransition(() => setRelocateTick((n) => n + 1));
      }}
      onDismiss={() => setOffView(null)}
    />
  ) : null;
  const openFilterDisplay = useLeanCallback(() => homeFilters.setMenuOpen(true), [homeFilters]);
  const filterBar = useMemo<FilterBarController>(() => ({
    state: homeFilters.state, lists: homeFilters.lists, chips: homeFilters.chips, facets: homeFilters.facets,
    recent: homeFilters.recent, apply: homeFilters.apply, clearAll: homeFilters.clearAll,
    menuOpen: homeFilters.menuOpen, setMenuOpen: homeFilters.setMenuOpen, setChipMenuOpen: homeFilters.setChipMenuOpen,
    buttonRef: homeFilters.buttonRef, rowRef: homeFilters.rowRef, listScrollRef: homeFilters.listScrollRef,
    count: filterCount,
    archiveLoading,
    search: {
      active: isSearchMode,
      lead: effectiveSection === 'recent' ? 'In recent tasks' : null,
      // Recent lists every state already: the chip would switch nothing there.
      includeComplete: isSearchMode && statusIsDefault && searchDoneCount > 0 && effectiveSection !== 'recent'
        ? { count: searchDoneCount, on: showDoneResults, toggle: toggleIncludeComplete }
        : null,
      threads: threadsOffered ? { count: threadResults?.length ?? null, more: threadsMore, on: threadsShown, toggle: toggleThreads } : null,
    },
    viewItem: viewItemLabel ? { label: viewItemLabel } : null,
    openDisplay: openFilterDisplay,
  }), [homeFilters, openFilterDisplay, filterCount, archiveLoading, isSearchMode, effectiveSection, statusIsDefault, searchDoneCount, showDoneResults, toggleIncludeComplete, viewItemLabel, threadsOffered, threadsShown, threadResults, threadsMore, toggleThreads]);
  const footerTasks = useMemo(() => footerScope(tasks, effectiveSection, {
    pinned: pinnedTaskIds, focus: focusTaskIds, custom: customTierIds,
  }), [tasks, effectiveSection, pinnedTaskIds, focusTaskIds, customTierIds]);
  // The status sections of this view: its own tasks (a tier's members, the pins, every
  // task), less the folders hidden from the tiers, by the chips with Status let go.
  const sectionScope = useMemo(() => {
    const tierView = effectiveSection !== 'all' && effectiveSection !== 'tasks' && effectiveSection !== 'recent';
    if (!tierView || !hiddenGroups || hiddenGroups.size === 0) return footerTasks;
    return footerTasks.filter((t) => !(t.group_id && hiddenGroups.has(t.group_id)));
  }, [footerTasks, effectiveSection, hiddenGroups]);
  const baseSectionModel = useMemo(() => {
    const { passes, snoozed } = regionRules;
    const lastPlace = lastPlaceRef.current;
    return buildStatusSections({
      scope: isSearchMode ? [] : sectionScope,
      statesActive: sectionsActive,
      passes,
      snoozed,
      archiveHidden: tasksStore?.completedHidden ?? 0,
      // The archive belongs in the count only on the whole board, with no chip that
      // the unloaded rows could fail (the old footer's rule, TodoFilterFooter.footerCounts).
      archiveCounts: footerTasks === tasks && !archiveNarrowed(filterEvalCtx),
      // Under a chip (a project, a priority) some of it may still belong: offered, not counted.
      archiveOffered: footerTasks === tasks && archiveNarrowed(filterEvalCtx),
      // A row in its exit grace stays where it was drawn. Needs you is a section only in
      // Flat; elsewhere those rows stay in the list unless parked or snoozed.
      placeOf: (t) => (heldInGrace(t) ? (lastPlace.get(t.id) ?? 'working')
        : !needsSection ? stateSectionNoNeeds(t, snoozed) : undefined),
      // Flat folds the tasks nobody started on their own, out of Waiting / snoozed.
      splitNotStarted: needsSection,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recentTick re-runs the grace check
  }, [sectionsActive, needsSection, sectionScope, isSearchMode, tasks, filterEvalCtx, regionRules, tasksStore?.completedHidden, footerTasks, heldInGrace, recentTick]);
  /**
   * Flat: the view's own list (tiers, projects) is not drawn; Working is a section.
   * Recent and Projects keep their lists: their order is what they are for.
   */
  const flatSections = needsSection && effectiveSection !== 'recent' && effectiveSection !== 'tasks';
  // A task shown past the chips (5.12: a locate, a task just made) leads the section of
  // its state in Flat, the way the list draws it in place; its reasons show on that row
  // (flatOverride below), and a locate opens that section for it.
  const overrideSection = useMemo((): DrawnSectionKey | null => {
    const t = filterOverrideReasons?.task;
    if (!flatSections || !t) return null;
    // Only a task this view holds (a tier tab its members): one in another tier or in none is not
    // hidden by a chip here, and the locate says where it is instead (the off-view note).
    if (!sectionScope.some((x) => x.id === t.id)) return null;
    const m = baseSectionModel;
    if ([m.watching, m.needs, m.working, m.waiting, m.notstarted, m.background, m.done].some((rows) => rows.some((x) => x.id === t.id))) return null;
    return isBackground(t) ? 'background' : drawnSectionOf(t, regionRules.snoozed);
  }, [baseSectionModel, flatSections, filterOverrideReasons, regionRules, sectionScope]);
  const shownSectionModel = useMemo(() => {
    const t = filterOverrideReasons?.task;
    if (!t || !overrideSection) return baseSectionModel;
    const m = baseSectionModel;
    const next = { ...m, [overrideSection]: [t, ...m[overrideSection]] };
    return overrideSection === 'working' ? { ...next, workingCount: m.workingCount + 1 } : next;
  }, [baseSectionModel, overrideSection, filterOverrideReasons]);
  const overrideId = overrideSection ? filterOverrideReasons?.task.id : undefined;
  // Workers fold into their leaders (worker-fold.ts), in
  // Flat's own sections only: Recent and Projects draw a list beside them the fold cannot place.
  // A task shown past the chips stays a row of its own.
  const [workerFold, setWorkerFold] = useWorkerFold();
  const foldView = useMemo(
    () => (overrideId ? { ...workerFold, separate: withId(workerFold.separate, overrideId, true) } : workerFold),
    [workerFold, overrideId],
  );
  const workerFolds = useMemo(() => {
    if (!flatSections || !foldView.fold) return null;
    const m = shownSectionModel;
    return foldSections<StatusSectionKey>(tasks, STATUS_SECTION_ORDER.map((k) => [k, sectionRowsOf(m, k).tasks] as const), foldView, WORKER_FOLD_KEEP);
  }, [flatSections, foldView, shownSectionModel, tasks]);
  const sectionModel = useMemo(() => {
    const m = shownSectionModel;
    if (!workerFolds) return m;
    const r = workerFolds.rows;
    return { ...m, ...r, workingCount: Math.max(0, m.workingCount + r.working.length - m.working.length) };
  }, [shownSectionModel, workerFolds]);
  const workerFoldCtl = useMemo<WorkerFoldCtl | undefined>(
    () => (workerFolds ? makeWorkerFoldCtl({ workerFolds, workerFold, setWorkerFold, tasks, shownSectionModel, openStatusSection }) : undefined),
    [workerFolds, workerFold, setWorkerFold, tasks, shownSectionModel, openStatusSection],
  );
  useEffect(() => {
    // Only for a locate: a page-load restore never opens (and saves) a section the user folded.
    const asked = focusLocateRef.current?.id === overrideId && focusLocateRef.current?.locate;
    if (overrideSection && overrideId && asked) openStatusSection(overrideSection);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per task shown, not on every open toggle
  }, [overrideId, overrideSection]);
  // Flat draws every section itself, Working too; elsewhere the list is Working.
  const sectionsTop: readonly StatusSectionKey[] = flatSections ? ['watching', 'needs', 'working'] : needsSection ? ['watching', 'needs'] : ['watching'];
  // Waiting / snoozed and Completed fold at the bottom (By project: Completed only).
  const sectionsBottom: readonly StatusSectionKey[] = !sectionsActive ? [] : bottomStatusSections(panelDesign, effectiveSection);
  // Out of its project's run, a By project Completed row names its project, as Flat's do.
  // Flat draws the reasons on the row it put in a section past the chips (overrideSection), under
  // its title. A row its sections hold anyway (a located Waiting task in Waiting) is no override:
  // it gets no line, which would say a task in plain view is hidden.
  // Keyed by the reasons' words, not the task object: a task update or a socket echo would
  // otherwise give every section card new handlers while a located row shows.
  const flatOverrideKey = overrideId && filterOverrideReasons ? `${overrideId}|${overrideCreated}|${hiddenByText(filterOverrideReasons.reasons)}` : '';
  const flatOverrideReasons = filterOverrideReasons?.reasons;
  const flatOverride = useMemo(
    () => (overrideId && flatOverrideReasons
      ? { id: overrideId, reasons: flatOverrideReasons, created: overrideCreated, onShow: showOverrideDim }
      : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key holds the id, the reasons' words and created
    [flatOverrideKey, showOverrideDim],
  );
  const flatRowHandlers = useMemo(
    () => (workerFoldCtl || flatOverride ? { ...sectionRowHandlers, fold: workerFoldCtl, filterOverride: flatOverride } : sectionRowHandlers),
    [sectionRowHandlers, workerFoldCtl, flatOverride],
  );
  const bottomRowHandlers = useMemo(
    () => (projectFoldsOn && effectiveSection !== 'recent' ? { ...flatRowHandlers, twoLine: true } : flatRowHandlers),
    [projectFoldsOn, effectiveSection, flatRowHandlers],
  );
  // Publish where each task is drawn, after the commit that drew it.
  useLayoutEffect(() => {
    const drawn = new Set<StatusSectionKey>([...sectionsTop, ...sectionsBottom]);
    const place = new Map<string, StatusSectionKey>();
    const graceAt = new Map<string, DrawnSectionKey>();
    for (const key of STATUS_SECTION_ORDER) {
      if (!drawn.has(key)) continue;
      for (const t of sectionRowsOf(sectionModel, key).tasks) {
        place.set(t.id, key);
        if (key !== 'watching' && key !== 'working') graceAt.set(t.id, key);
      }
    }
    lastPlaceRef.current = graceAt;
    revealInSectionRef.current = (t, locate) => {
      // A row only the focus override put in a section is not drawn there by the board: saying
      // so would clear the override that draws it (a held locate runs this again, see locate-hold.ts).
      const key = t.id === overrideId ? undefined : place.get(t.id);
      if (key) {
        if (locate) openStatusSection(key);
        return 'section';
      }
      // A folded worker is drawn in its leader's tree: a locate opens that section and the tree.
      const host = workerFolds && foldHostOf(tasks, t, foldView);
      const hostKey = host && workerFolds.trees.get(host.id)?.some((e) => e.task.id === t.id) ? place.get(host.id) : undefined;
      if (host && hostKey) {
        if (locate) {
          openStatusSection(hostKey);
          if (!workerFold.open.includes(host.id)) setWorkerFold((v) => ({ ...v, open: withId(v.open, host.id, true) }));
        }
        // Drawn by its leader's section: no list project or parent holds it.
        return 'section';
      }
      // By project: a waiting task sits in its project's fold.
      if (projectFoldsOn && !isWatched(t) && !isBackground(t)) {
        const region = pinnedTaskIds?.has(t.id) && effectiveSection !== 'tasks' ? (getTier(t.id) ?? 'satellite') : 'list';
        if (stateSectionNoNeeds(t, regionRules.snoozed) === 'waiting' && foldRegions.get(region)?.get(projectGroupKey(t.project))?.waiting.some((x) => x.id === t.id)) {
          const fold = projectFoldKey(region, projectGroupKey(t.project), 'waiting');
          if (locate && !openProjectFolds.has(fold)) toggleProjectFold(fold);
          return 'fold';
        }
      }
      return false;
    };
  }, [sectionModel, workerFolds, foldView, workerFold.open, setWorkerFold, tasks, overrideId, sectionsTop.join(), sectionsBottom.join(), projectFoldsOn, regionRules, pinnedTaskIds, effectiveSection, getTier, foldRegions, openProjectFolds, toggleProjectFold, setSectionOpenTo]);
  // Where a held locate's task is drawn, as a string (locate-hold.ts): from the task and the
  // board's own predicate, never from the drawn rows, which the locate itself changes.
  placeSigRef.current = (t: Task) => locatePlaceSig(t, {
    tier: getTier(t.id) ?? null,
    passes: passesBoardRef.current(t),
    held: heldInGrace(t),
  });
  // The held task moved (its status, tier, project, folder, parent, or a chip now hides it): run
  // the locate again, so its new place opens and the panel scrolls there. Every commit, cheap:
  // nothing to do unless a hold is on. Declared after the publishers above, so it reads this
  // commit's predicate and places.
  useEffect(() => {
    const hold = locateHoldRef.current;
    if (!hold || hold.id !== focusedTaskId) return;
    const t = tasksRef.current.find((x) => x.id === hold.id);
    if (!t) return;
    const sig = placeSigRef.current(t);
    if (sig === hold.sig) return;
    hold.sig = sig;
    setHoldMoveTick((n) => n + 1);
  });
  /** Some section draws rows of this view, so an empty list under Working is no "No tasks in this view". */
  const sectionRowsDrawn = sectionModel.watching.length + sectionModel.needs.length + sectionModel.waiting.length
    + sectionModel.notstarted.length + sectionModel.background.length + sectionModel.done.length + sectionModel.doneUnloaded > 0;
  // 5.3: chips are set and nothing matches: say so, with one way back. The count holds the list's
  // hits and the top sections; a match the folds at the bottom hold (Waiting, Not started,
  // Background, Completed, a project's Waiting fold) is a match too, and the empty state would
  // hide it (2026-11-25: a Waiting task let in by Show vanished behind "No tasks match"). The
  // task shown past the chips is not a match: the state stays, as one line that says why the row
  // is there (emptyBeside below).
  // Only the folds this view draws: a tier tab its own tier, Pinned every tier, Projects the list.
  const viewFoldRegions = effectiveSection === 'all' ? [...foldRegions.keys()]
    : effectiveSection === 'pinned' ? [...foldRegions.keys()].filter((k) => k !== 'list')
    : effectiveSection === 'tasks' ? ['list'] : [effectiveSection];
  const foldsHoldMatch = baseSectionModel.waiting.length + baseSectionModel.notstarted.length
    + baseSectionModel.background.length + baseSectionModel.done.length > 0
    || (projectFoldsOn && viewFoldRegions.some((k) => [...(foldRegions.get(k)?.values() ?? [])].some((f) => f.waiting.length > 0)));
  const showFilterEmpty = !isSearchMode && filterCount === 0 && homeFilters.chips.length > 0 && !foldsHoldMatch;
  // A task shown past the chips whose row this view really draws (a tier card, a list row, a
  // section row; not one folded away or sent to the off-view note): every empty state then says
  // one line beside it, never "nothing here" over a row (2026-11-29). Read from the drawn panel,
  // as the locate does, before paint; only while such a task exists, so it costs nothing else.
  const [overrideRowDrawn, setOverrideRowDrawn] = useState(false);
  useLayoutEffect(() => {
    const drawn = !isSearchMode && overrideOnlyIds.size > 0 && [...overrideOnlyIds].some(rowShownInPanel);
    // Only on a change: this runs after every commit, and a setter called with the value it
    // already holds still draws the panel again about every other commit (20 status writes
    // drew it 30 times; tests/web/every-commit-effect-setter-ratchet.test.ts).
    if (drawn !== overrideRowDrawn) setOverrideRowDrawn(drawn);
  });
  const emptyBeside: ShownPastFilters | undefined = overrideRowDrawn ? (overrideCreated ? 'created' : 'opened') : undefined;
  // A stable ref callback: an inline one is detached (set to null) on every commit,
  // which left FilterBar's scroll keeper reading a null list scroller.
  const listScrollRef = homeFilters.listScrollRef;
  const stopRowFit = useRef<(() => void) | null>(null);
  const setListScrollEl = useLeanCallback((el: HTMLDivElement | null) => {
    listScrollRef.current = el;
    stopRowFit.current?.();
    if (el) {
      const stopFit = observeRowFit(el);
      const stopLines = observeMetaLineFit(el);
      // A held locate's row stays in view while rows land above it (locate-hold-in-view.ts).
      const stopHeld = keepHeldRowInView(el, () => locateHoldRef.current?.id ?? null, () => { locateHoldRef.current = null; });
      stopRowFit.current = () => { stopFit(); stopLines(); stopHeld(); };
    } else stopRowFit.current = null;
  }, [listScrollRef]);
  // The row a person reads stays in place when tasks arrive or leave above it, in WebKit (the Mac
  // app) too, which has no CSS scroll anchoring. One box scrolls the stacked views; in the others
  // the list itself, the pinned region or a tier's or Recent's own list does (each tier's is
  // TierNavigationGroup's). home-navigation.css turns the native anchoring off on all of them.
  // Not during a drag.
  const panelListRef = useRef<HTMLDivElement | null>(null);
  const recentListRef = useRef<HTMLDivElement | null>(null);
  const dragging = activeDragId !== null || activeDragPinnedId !== null;
  useScrollAnchor(listScrollRef, HOME_LIST_ROWS, dragging);
  useScrollAnchor(panelListRef, HOME_LIST_ROWS, dragging);
  useScrollAnchor(pinnedWrapperRef, HOME_LIST_ROWS, dragging);
  useScrollAnchor(recentListRef, HOME_LIST_ROWS, dragging);
  // The multi-select bar under the toolbar comes and goes above these boxes: they scroll by its
  // height, so no row moves under the pointer between two Cmd/Ctrl-clicks.
  const selectionBarShown = !!onGroupTasks && (selectMode || selectionInfo.tasks.length >= 2);
  const selectionBarRef = useRef<HTMLDivElement | null>(null);
  useRowsStillUnderBar(selectionBarRef, selectionBarShown, [listScrollRef, panelListRef, pinnedWrapperRef, recentListRef]);
  // 6.8: the project heading's "Filter to this project" replaces the Project set.
  const filterToProject = useLeanCallback(
    (project: string) => homeFilters.apply({ ...homeFilters.state, projects: [project] }, 'board'),
    [],
  );
  /**
   * One tier's render model, for the section loop below. A pure LOOKUP over the
   * memos that already exist (three per built-in, one bundle per custom) — no
   * computation moves here, so the drag snapshots and the frozen at-rest maps keep
   * reading exactly the arrays they did when each tier had its own hand-written JSX.
   * null = a tier id with no registry entry (a deleted custom tier mid-refresh).
   */
  const tierSectionModel = (tier: FocusTier): {
    def: CustomTierDef;
    visibleIds: string[];
    display: Task[];
    groupMeta: Map<string, GroupRenderInfo>;
  } | null => {
    switch (tier) {
      case 'focus': return { def: { id: 'focus', label: 'Focus' }, visibleIds: visibleFocusIds, display: focusTasksDisplay, groupMeta: focusGroupMeta };
      case 'satellite': return { def: { id: 'satellite', label: 'Satellite' }, visibleIds: visibleSatelliteIds, display: satelliteTasksDisplay, groupMeta: satelliteGroupMeta };
      default: {
        const def = (customTiers ?? []).find((d) => d.id === tier);
        const render = customTierRender[tier];
        if (!def || !render) return null;
        return { def, visibleIds: render.visibleIds, display: render.display, groupMeta: render.groupMeta };
      }
    }
  };
  // A stacked view draws a built-in tier only once it holds a task, so a first visit is
  // not a wall of empty headings; with nothing drawn the Pinned heading stays over one
  // line that says so (2026-10-01: the section must be there to be learned, the tiers
  // under it need not). A custom tier always draws: the user just made it and needs its
  // add row. Every tier mounts while a pinned card is dragged, so an empty one can still
  // take the drop; a single-tier view always draws its tier.
  // F25: under an active chip an empty custom tier steps aside too (no heading over nothing).
  // By project: a tier whose only tasks here are waiting still draws, for their folds.
  const tierHiddenWhenEmpty = (tier: FocusTier, model: { display: unknown[] }) =>
    isStacked && !isPinnedDragActive && (isBuiltinTier(tier) || homeFilters.chips.length > 0) && model.display.length === 0
    && !(projectFoldsOn && (foldRegions.get(tier)?.size ?? 0) > 0);
  // Every tier that holds pins draws its heading, also on a new user's board
  // (until 2026-11-12 tier names stayed off a board until a tier was picked, so a
  // new board showed only Pinned, with no sign of the Focus and Satellite tiers).
  const tiersWithTasks = allTierKeys.filter((tier) => showSection(tier) && (tierSectionModel(tier)?.display.length ?? 0) > 0);
  const anyTierDrawn = allTierKeys.some((tier) => {
    const model = tierSectionModel(tier);
    return !!model && !tierHiddenWhenEmpty(tier, model);
  });

  // Sort and Group act on the view's own list (list-order.ts): All and Projects the
  // Projects list, Pinned every tier, a tier view its tier, Recent its feed. A search
  // ranks by match instead.
  const listOrderApplies = (effectiveSection === 'all' || effectiveSection === 'tasks') && !isSearchMode;
  const displayOrder = ((): DisplayMenuProps['order'] => {
    // Pinned reads the tiers it draws; a pick writes every tier it holds.
    const drawnTiers = tiersWithTasks.length > 0 ? tiersWithTasks : allTierKeys;
    const reads = orderLists(effectiveSection, drawnTiers);
    const writes = orderLists(effectiveSection, allTierKeys);
    const sorts: SortBy[] = [
      ...reads.tiers.map(tierSort),
      ...(reads.projects ? [sortBy] : []),
    ];
    const groups: GroupBy[] = [
      ...reads.tiers.map((t) => groupOfTierMode(tierViewMode(t))),
      ...(reads.projects ? [groupBy] : []),
    ];
    return {
      sort: commonValue(sorts),
      sortChoices: SORT_VALUES,
      onSort: (v: SortBy) => {
        for (const t of writes.tiers) setTierSort(t, v);
        if (writes.projects) setSortForAll(v);
      },
      projectSortCount: reads.projects ? Object.keys(projectSorts).length : 0,
      group: commonValue(groups),
      onGroup: (v: GroupBy) => {
        for (const t of writes.tiers) setTierViewMode(t, tierModeOfGroup(v));
        if (writes.projects) { setGroupBy(v); persistGroupBy(v); }
      },
      note: isSearchMode ? 'Search ranks by match' : reads.recent ? 'Last used by you first' : null,
    };
  })();
  // The Pinned heading sets every tier's Group and Sort at once, as Pinned's Display rows
  // do. A new board draws its pins with no tier heading, so this is All's way to order them.
  const pinnedReads = tiersWithTasks.length > 0 ? tiersWithTasks : allTierKeys;
  const pinnedGroup = commonValue(pinnedReads.map((t) => groupOfTierMode(tierViewMode(t))));
  const pinnedSort = commonValue(pinnedReads.map(tierSort));
  // One toolbar button: the menu's open state and anchor are the filter controller's.
  const displayProps: DisplayMenuProps = {
    open: homeFilters.menuOpen,
    onOpenChange: homeFilters.setMenuOpen,
    buttonRef: homeFilters.buttonRef,
    section: effectiveSection,
    onSectionChange: (id: string) => handleSectionChange(id as TodoSection),
    customTiers: customTiers ?? [],
    quickViews,
    // A switch: the menu stays open both ways, so the bar is seen coming and going.
    onQuickViewsChange: (next: boolean) => setQuickViews(next),
    viewTitleHint: viewItemLabel,
    order: displayOrder,
    allCollapsed,
    onCollapseExpandAll: handleCollapseExpandAll,
    // The layout (panel-design.ts) leads the Group row, beside the list's own grouping.
    // Only in the views it organizes: Recent and Projects draw their own list in either
    // layout, and a narrow Status pick or a search draws the plain list, so their Group
    // row is the list's.
    layout: sectionsActive && effectiveSection !== 'recent' && effectiveSection !== 'tasks' ? panelDesign : undefined,
    onLayoutChange: setPanelDesign,
    // F05: only in the views whose list has project groups for the action to fold
    // (All and Projects, with at least one project). Under Flat it still sets the
    // folds the By project list opens with.
    showCollapse: !flatSections && listOrderApplies && liveGroupKeys.size > 0,
  };

  const tierSectionActive = isTierSection(effectiveSection) && !isSearchMode;
  // A single-tier view names its tier and keeps the tier's "+" (the All view's
  // tier headings carry the same control). View modes live in the Display menu.
  // On a phone it rides at the top of the list and scrolls away with it (R3-03).
  const tierSoloHeading = tierSectionActive ? (
        <div className="tier-solo-heading" data-testid="tier-view-bar">
          <span className={`navigation-icon todo-tier-icon-${isBuiltinTier(effectiveSection) ? effectiveSection : 'custom'}`} aria-hidden="true">{ICONS.tierIcon(effectiveSection)}</span>
          <span className="tier-solo-heading-label">{tierDisplayLabel(effectiveSection, customTiers)}</span>
          <TierPlusButton
            tier={effectiveSection}
            label={tierDisplayLabel(effectiveSection, customTiers)}
            onAddSession={onOpenLauncherForTier}
            onAddTask={addTaskToTier}
            onAddSeparator={!flatSections && tierSort(effectiveSection) === 'manual' ? addSeparator : undefined}
          />
        </div>
  ) : null;

  return (
    <div className={`todo-panel${splitterResizing ? ' splitter-resizing' : ''}${activeDragPinnedId ? ' is-task-dragging' : ''}`} ref={splitterContainerRef}
      {...{ [FOLD_PANEL_ATTR]: '' }}
      // The one narrow side list where a cut-off row widens on hover (utils/truncation-peek-find.ts).
      data-peek-zone=""
      // The person steers the panel from here on: a held locate lets go (locate-hold.ts). React
      // events bubble through portals, so a row menu or a fold menu counts as the panel too.
      onPointerDownCapture={endLocateHold} onKeyDownCapture={endLocateHold}
      onWheelCapture={endLocateHold} onTouchStartCapture={endLocateHold}>
      <div className="fb-toolbar-scope">
      <div className="todo-panel-toolbar page-search-row" ref={toolbarRef}>
        <TodoSearchBar
          query={searchQuery}
          resetVersion={searchReset}
          onQueryChange={setSearchQuery}
          onClear={clearSearch}
          isSearching={isSearching}
        />
        {onOpenLauncher && <NewLauncherButton onOpen={onOpenLauncher} />}
        <DisplayButton {...displayProps} filters={filterBar} />
        {/* A panel too narrow for the field and every button puts New task and Board into More
            (HeaderFit.tsx); Display (its menu opens from it) and Hide stay. */}
        <button type="button" className="todo-panel-board btn btn-icon btn-ghost" aria-label="Open task board" title="Board" data-fit-button="2" onClick={() => window.dispatchEvent(new Event('home:open-board'))}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"><rect x="1.5" y="2" width="13" height="12" rx="2" /><path d="M6 2v12M10 2v12" /></svg>
        </button>
        <HeaderFitMore testId="todo-panel-more" />
        <button
          type="button"
          className="todo-panel-hide btn btn-icon btn-ghost"
          tabIndex={0}
          aria-label="Hide task panel"
          title="Hide task panel"
          onClick={() => {
            // Says which way: on an empty Home the panel is drawn with its flag already hidden.
            window.dispatchEvent(new CustomEvent('sidebar:toggle-todo', { detail: { visible: false } }));
            requestAnimationFrame(() => document.querySelector<HTMLElement>('.app-task-panel-toggle')?.focus({ preventScroll: true }));
          }}
        >
          {ICONS.ICON_SIDE_PANEL}
        </button>
      </div>
      </div>

      {/* What Home adds to the panel (its found computers' Connect / Not now, the welcome card),
          right under the toolbar, outside every scroll container: the notice stack sits at the
          bottom left, so nothing up here is ever under it (2026-11-16: as a footer under the list,
          the host connect card covered a found computer's Not now). */}
      {banner}

      {/* Multi-select action bar, right under the toolbar (2026-11-16: as a footer under the list,
          the notice stack at the bottom left covered Group, the batch verbs and Cancel). Shown in
          explicit select mode, or whenever ≥2 tasks
          are selected (incl. the Cmd/Ctrl-click path). "Group" is enabled once ≥2 tasks
          are picked (no project scope rule). "Cancel" abandons the selection and
          leaves select mode (it used to be a confusing "Done"). */}
      {selectionBarShown && (
        <div className="task-selection-bar" ref={selectionBarRef}>
          <span className="task-selection-count">
            {selectionInfo.tasks.length > 0
              ? `${selectionInfo.tasks.length} selected`
              : 'Select tasks to group'}
          </span>
          {/* Group split-button + side dropdown of batch actions (reuses the kebab panel). */}
          <TaskBatchMenu
            count={selectionInfo.tasks.length}
            canGroup={selectionInfo.canGroup}
            onGroup={handleGroupSelected}
            onSetPriorityAll={batchSetPriority}
            onPinAllToTier={batchPinToTier}
            onSetDateAll={batchSetDate}
            onSetStartDateAll={batchSetStartDate}
            onMoveAllToProject={batchMoveToProject}
            onCompleteAll={() => batchSetPhase('COMPLETE')}
            onReopenAll={() => batchSetPhase('TODO')}
            doneCount={selectionInfo.doneCount}
            onDeleteAll={batchDelete}
          />
          <button
            className="btn btn-sm btn-ghost task-selection-clear-btn"
            onClick={() => (selectMode ? exitSelectMode() : setSelectedIds(new Set()))}
          >
            Cancel
          </button>
        </div>
      )}

      {/* ✦ AI lane: an in-process agent searches tasks AND session transcripts,
          streaming its progress live. Anchored here — directly under the search
          bar, OUTSIDE every scroll container — so it is always visible at the
          very top while searching, wherever the list is scrolled. */}
      {isSearchMode && (
        <AgentSearchPanel
          query={searchQuery}
          {...(onOpenSearchSession ? { onOpenSession: onOpenSearchSession } : {})}
        />
      )}

      {!bannerInList && tierSoloHeading}

      {quickViews && <TodoSectionTabs
        active={effectiveSection}
        onChange={handleSectionChange}
        counts={sectionCounts}
        heldCounts={sectionHeldCounts}
        countsReady={!loading}
        countScope={{ search: isSearchMode, waitingLeftOut: !isSearchMode && !waitingRevealed }}
        customTiers={customTiers}
        fixed={tabBarAlways}
        wide={tabBarAlways}
      />}

      {/* The filter row sits right above the list it narrows, below the tier heading
          and the tab bar; opening Display adds nothing here (FilterBar.tsx). */}
      <div className="fb-row-scope">
        <FilterBar controller={filterBar} />
      </div>
      {offViewNote}

      {/* Projects view only: Running and Collapse/Expand (spec 5.6). */}
      {quickViews && !isSearchMode && effectiveSection === 'tasks' && (
        <TodoProjectsMiniBar
          runningCount={runningTaskIds.length}
          onJumpRunning={jumpToNextRunning}
          allCollapsed={allCollapsed}
          onCollapseExpandAll={handleCollapseExpandAll}
        />
      )}

      {showFilterEmpty && <TodoFilterEmpty onClear={homeFilters.clearAll} beside={emptyBeside} />}

      <div ref={setListScrollEl} className={`home-navigation-scroll${isStacked ? ' is-stacked' : ''}${unpinZone ? ' is-unpin-dragging' : ''}${showFilterEmpty && overrideOnlyIds.size === 0 ? ' is-filter-empty' : ''}`}>
      {bannerInList && tierSoloHeading}
      {/* Status sections (status-sections.ts): in Flat every section is drawn here and in
          the group below, with no list; By project draws Watching here, then its list. */}
      {flatSections && tierSectionActive && (
        // The tier's "+" → New task opens this row (the list's own tier row is not drawn).
        <InlineAdd
          draftId={`tier:${effectiveSection}:flat`}
          label={`Add to ${tierDisplayLabel(effectiveSection, customTiers)}…`}
          onAdd={(title) => onCreate({ title, priority: 'none', pinnedTier: effectiveSection, capture: true })}
          openSignal={tierAddOpenSignal(effectiveSection)}
          onOpenSignalConsumed={consumeTierAddSignal}
          // An empty tier keeps its "Add to …" row, as the list's own tier row does.
          hideClosed={sectionRowsDrawn || sectionModel.working.length > 0}
        />
      )}
      {!isSearchMode && !phoneFirstLoad && (
        <LimitedSummary model={sectionModel} onShow={showLimitedSection} />
      )}
      {!isSearchMode && !phoneFirstLoad && !isRecentView && (
        <StatusSectionGroup keys={sectionsTop} model={sectionModel} open={shownSectionOpen} onToggle={toggleStatusSection} handlers={flatRowHandlers} approvals={needsSection ? 'with-needs' : 'alone'} />
      )}
      {!flatSections && (
      <NavigationSections storageKey="walnut-todo-navigation-order">
        <NavigationSection key="pinned" navId="pinned">
      {/* Unified DndContext wrapping both Pinned + Recent — enables drag from Recent to Pin.
          A search in the All view is ONE ranked list (pinned hits carry a tier pill), so
          the tier regions step aside; a single-tier view still searches inside its tier. */}
      {/* The Needs you section above already lists these. */}
      {/* With the first list too (phoneFirstLoad): a strip drawn from a partial one grows above the rows. */}
      {isStacked && !isSearchMode && !needsSection && !phoneFirstLoad && <PhoneNeedsYouStrip tasks={tasks} onOpen={handleRowPress} />}
      {/* R3-02: on a phone the host card and the tier rows wait for the first
          task list, so the Needs-you strip above them lands in the same commit
          instead of pushing painted controls down under the thumb (the spinner
          below holds the place). */}
      {!phoneFirstLoad && !(isSearchMode && isAll) && (anyTierVisible || recentVisible) && (
        <DndContext sensors={pinnedSensors} collisionDetection={pinnedCollision} onDragStart={handlePinnedDragStart} onDragOver={handlePinnedDragOver} onDragEnd={handlePinnedDragEnd} onDragCancel={handlePinnedDragCancel}>
          <div
            ref={pinnedWrapperRef}
            className={`todo-pinned-wrapper${isStacked ? '' : ' todo-pinned-wrapper-solo'}${!isStacked && sectionsActive ? ' todo-pinned-wrapper-sectioned' : ''}${activeDragPinnedId ? ' todo-pinned-wrapper-dragging' : ''}`}
            // Single-section view: this region IS the panel — take all the height.
            // Stacked view: NO forced share. The All view is one scroller now
            // (home-navigation-scroll), so every region is its natural height and
            // the sections scroll past each other; handing out flex ratios here is
            // what used to give each tier its own little scrollbox.
            // With status sections around it, it keeps its natural height and the panel
            // scrolls as one, as All does: a squeezed tier clipped its rows (2026-10-30,
            // opening Waiting / snoozed under a full Focus tier left Working empty).
            style={!isStacked && !sectionsActive ? { flex: '1 1 auto' } : undefined}
          >
          {/* PINNED section — Focus + Satellite + custom tier sub-groups. In a single-tier
              view the "Pinned" wrapper header is dropped (the tab already names the
              tier) and only that tier's subgroup renders. A pinned query condition
              routes every pin through the list, so the tier area steps aside. */}
          {anyTierVisible && (anyTierDrawn || (isStacked && !isSearchMode)) && (
            <div className={`todo-pinned-section${isStacked ? '' : ' todo-pinned-section-solo'}`}>
              {isStacked && (
              <NavigationHeading id="pinned" label="Pinned" className="todo-pinned-header" collapsed={isFolded('pinned')} onClick={() => toggleSection('pinned')}
                count={allTierKeys.reduce((n, tier) => n + (showSection(tier) ? tierSectionModel(tier)?.display.length ?? 0 : 0), 0)}
                actions={[
                  { key: 'organize', label: 'Organize', section: true, when: anyTierDrawn },
                  ...([['project', 'By project'], ['none', 'In one list']] as const).map(([value, label]) => ({
                    key: `group-${value}`, label, checked: pinnedGroup === value, when: anyTierDrawn,
                    onSelect: () => { for (const t of allTierKeys) setTierViewMode(t, tierModeOfGroup(value)); },
                  })),
                  { key: 'sort', label: 'Sort every tier by', section: true, when: anyTierDrawn },
                  ...PROJECT_SORT_OPTIONS.map(([value, label]) => ({
                    key: `sort-${value}`, label, checked: pinnedSort === value, when: anyTierDrawn,
                    onSelect: () => { for (const t of allTierKeys) setTierSort(t, value); },
                  })),
                  { key: 'folds', divider: true, when: anyTierDrawn },
                  ...(anyTierDrawn ? [{ key: 'collapse-all', label: allTiersFolded ? 'Expand all tiers' : 'Collapse all tiers', onSelect: () => setAllTiersFolded(!allTiersFolded) }] : []),
                  { key: 'collapse', label: isFolded('pinned') ? 'Expand Pinned' : 'Collapse Pinned', onSelect: () => toggleSection('pinned') },
                ]} />
              )}
              {/* F34: no "nothing pinned" verdict before the pins have loaded. */}
              {!isFolded('pinned') && !anyTierDrawn && !loading && (
                <EmptyState size="row" testId="todo-pinned-empty" title="Nothing pinned yet" hint="Pin a task from its menu to keep it here." />
              )}
              {!isFolded('pinned') && anyTierDrawn && (
                <NavigationSections storageKey="walnut-todo-tier-order">
                  {allTierKeys.map((tier) => {
                    if (!showSection(tier)) return null;
                    const model = tierSectionModel(tier);
                    if (!model) return null;
                    if (tierHiddenWhenEmpty(tier, model)) return null;
                    return (
                      <NavigationSection key={tier} navId={tier}>
                        <TierNavigationGroup
                          def={model.def}
                          isAll={isStacked}
                          folded={isFolded(tier)}
                          collapsed={chevronCollapsed(tier)}
                          onToggle={toggleSection}
                          visibleIds={model.visibleIds}
                          // The rows under it, less one shown only past the chips (the tab's count skips it too).
                          taskCount={model.display.reduce((n, t) => (overrideOnlyIds.has(t.id) ? n : n + 1), 0)}
                          isEmpty={model.display.length === 0}
                          // capture:true → the configured Default Platform/Project (fast
                          // local Inbox by default). Deliberately NO onFocusTask:
                          // handleCreate already locates the new card with scope 'pinned',
                          // and onFocusTask would reset that to 'all' and switch the TASKS
                          // tab to the capture project — the "all my tasks disappeared" bug.
                          onAdd={(title) => onCreate({ title, priority: 'none', pinnedTier: tier, capture: true })}
                          onAddSession={onOpenLauncherForTier}
                          onAddTask={addTaskToTier}
                          onAddSeparator={tierSort(tier) === 'manual' ? addSeparator : undefined}
                          dropProps={sepDropProps(tier)}
                          addOpenSignal={tierAddOpenSignal(tier)}
                          onAddSignalConsumed={consumeTierAddSignal}
                          viewMode={tierViewMode(tier)}
                          onChangeViewMode={setTierViewMode}
                          sortBy={tierSort(tier)}
                          onChangeSort={setTierSort}
                          anchorPaused={dragging}
                        >
                          {renderTierItems(model.visibleIds, tier, model.groupMeta)}
                        </TierNavigationGroup>
                      </NavigationSection>
                    );
                  })}
                </NavigationSections>
              )}
            </div>
          )}

          {/* Stale-done fold — search only: pins completed >30d ago that match the
              query fold into this one line instead of flooding the tiers with
              strikethrough history. Expand shows them in place; the ranked task
              list below always carries them regardless. */}
          {anyTierVisible && isSearchMode && staleDonePinMatchCount > 0 && (
            <button
              type="button"
              className="todo-pinned-stale-fold"
              onClick={() => setShowStaleDonePins((v) => !v)}
              title={showStaleDonePins
                ? 'Hide completed matches older than 30 days'
                : 'Show them in their pinned positions'}
            >
              {ICONS.ICON_CHECK}
              {showStaleDonePins
                ? `Hide ${staleDonePinMatchCount} older completed`
                : `${staleDonePinMatchCount} older completed match${staleDonePinMatchCount === 1 ? '' : 'es'} hidden`}
            </button>
          )}

          {/* Hidden-groups strip — compact chips for groups collapsed out of the tiers
              above, each with an unhide (⊙) affordance. Rendered as a sibling of the
              Pinned section so it shows even when every pinned task is in a hidden
              group (pinnedTasks would be empty then). This is the in-Focus way back —
              without it a hidden group's cards vanish with no local restore point.
              Tier tabs only — unhiding puts cards back into a tier, so the strip
              belongs with the tiers, not with Recent. */}
          {anyTierVisible && hiddenPinnedGroups.length > 0 && (
            <div className="todo-pinned-hidden-strip">
              {hiddenPinnedGroups.map((g) => (
                <button
                  key={g.groupId}
                  className="btn btn-sm btn-ghost"
                  onClick={() => handleUnhideGroup(g.groupId)}
                  title={`Unhide "${g.label}" (${g.count} task${g.count === 1 ? '' : 's'}) back into Focus`}
                >
                  <span className="todo-pinned-hidden-chip-icon wn-text-icon" aria-hidden="true">{ICONS.ICON_EYE_OFF}</span>
                  <span className="todo-pinned-hidden-chip-label">{g.label}</span>
                  <span className="badge badge-count todo-pinned-hidden-chip-count">{g.count}</span>
                </button>
              ))}
            </div>
          )}

          {/* Recent tasks section — draggable cards, drop on Pinned tiers to pin.
              When expanded it flex-grows to fill the wrapper's leftover space (no
              dead gap above TASKS); the list scrolls once items exceed that space. */}
          {/* Nothing opened yet (a new install, a cleared browser): say what the list is for. */}
          {recentVisible && recentTasks.length === 0 && !loading && !isSearchMode && (
            <EmptyState size="row" testId="todo-recent-empty" title="No recent tasks yet" hint="Tasks you create, open or write in show up here, newest first." />
          )}
          {/* A search on Recent that no opened task matches (a typo, a task never opened): say so,
              with the way to the same search over every task. */}
          {recentVisible && effectiveSection === 'recent' && isSearchMode && visibleRecentTasks.length === 0 && !loading && (
            <EmptyState
              testId="todo-recent-search-empty"
              icon={ICONS.ICON_SEARCH}
              title="No task you opened matches"
              action={{ label: 'Search all tasks', onClick: () => setSearchSection('all') }}
            />
          )}
          {recentVisible && visibleRecentTasks.length > 0 && (
            <div className={`todo-pinned-section${!isFolded('recent') ? ' todo-pinned-section-recent' : ''}${isAll ? '' : ' todo-pinned-section-solo'}`}>
              {isAll && (
              <div className="todo-pinned-header" onClick={() => toggleSection('recent')} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') toggleSection('recent'); }} style={{ cursor: 'pointer' }}>
                <DisclosureChevron open={!chevronCollapsed('recent')} />
                <span className="todo-pinned-label">Recent</span>
                <span className="badge badge-count todo-pinned-count">{visibleRecentTasks.length}</span>
              </div>
              )}
              {!isFolded('recent') && (
                <SameOrderSortableContext items={visibleRecentIds} strategy={verticalListSortingStrategy}>
                  {/* Undragged: flex-grow fills the wrapper's leftover space (no dead gap
                      above TASKS), with a ~3-row min so it stays compact when there's
                      little room. Once dragged, an explicit maxHeight pins the height and
                      the list scrolls past it (persisted via recentResize). The solo tab
                      ignores the dragged cap — that height was picked for the cramped
                      stack and would strand empty space below. */}
                  <div
                    ref={recentListRef}
                    className="todo-pinned-list todo-pinned-list-scroll todo-pinned-list-recent"
                    style={isAll && recentResize.height != null
                      ? { maxHeight: recentResize.height, flex: 'none' }
                      : { minHeight: RECENT_VISIBLE_MAX * 30 }}
                  >
                    {visibleRecentTasks.map((task) => (
                      <SortableRecentCard
                        key={task.id}
                        task={task}
                        isFocused={focusedTaskId === task.id}
                        isVanishing={graceExiting && ((keepWhileCompleting(task) && !showCompleted) || (keepWhileParking(task) && waitingWillHide))}
                        isSessionOpen={openSessionTaskIds?.has(task.id) ?? false}
                        isOpenInWindow={openInWindowTaskIds?.has(task.id) ?? false}
                        isDetailOpen={focusedTaskId === task.id && !suppressDetail}
                        onClick={handleRecentRowClick}
                        onPinTask={onPinTask}
                        onUnpinTask={onUnpinTask}
                        isPinned={pinnedTaskIds?.has(task.id)}
                        pinnedTier={getTier(task.id)}
                        pinnedTierLabel={(() => { const t = getTier(task.id); return t ? (customTiers?.find((d) => d.id === t)?.label) : undefined; })()}
                        onSetPriority={onSetPriority}
                        onSetDate={onSetDate}
                        onSetStartDate={onSetStartDate}
                                    onSetTier={onSetTier}
                        onExpandDetail={handleRecentExpandDetail}
                        onClearFocus={onClearFocus}
                        onOpenSession={onOpenSession ? (sid) => { holdRecentRow(task.id); onOpenSession(sid); } : undefined}
                        onStartSession={onStartSession ? handleRecentStartSession : undefined}
                        onSetPhase={setPhaseOrComplete}
                        onUpdateTitle={onUpdate ? handleUpdateTitle : undefined}
                        onMoveToProject={onMoveTask ? handleMoveToProject : undefined}
                        onDelete={onDelete}
                        openedAt={recentOpened.openedAt.get(task.id)}
                      />
                    ))}
                  </div>
                  {isAll && (
                  <div
                    className={`todo-tier-resize-handle${recentResize.isDragging ? ' dragging' : ''}`}
                    onPointerDown={(e) => recentResize.handlePointerDown(e, e.currentTarget.previousElementSibling as HTMLElement | null)}
                    title="Drag to resize Recent"
                  />
                  )}
                </SameOrderSortableContext>
              )}
            </div>
          )}

          </div>
          {unpinZone && createPortal(
            <div
              className={`todo-unpin-zone${unpinHot ? ' todo-unpin-zone-hot' : ''}`}
              data-testid="unpin-drop-zone"
              style={{ left: unpinZone.left, top: unpinZone.top, width: unpinZone.width, height: unpinZone.height }}
            >
              <span className="todo-unpin-zone-icon wn-text-icon" aria-hidden="true">{ICONS.ICON_ARROW_DOWN}</span>
              <span>{unpinHot ? 'Release to unpin' : 'Drop here to unpin'}</span>
            </div>,
            document.body,
          )}
          {/* The preview must not mask the real drop target. */}
          <DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }} modifiers={activeDragSep ? undefined : [ghostBesideCursor]}>
            {/* dnd-kit measures the overlay's only child as the collision rect, so the
                compact ghost sits in a frame the size of the dragged row: a narrower
                rect skewed closestCenter's 2D distance toward the narrower folder rows
                (a lit card, then a drop on the folder chip above it). */}
            {activeDragPinnedTask && (
              <div className="todo-pinned-drag-frame">
                <div className="todo-pinned-card todo-pinned-card-dragging">
                  <span className={`todo-pinned-title wn-title${activeDragPinnedTask.walnut_agent ? ' walnut-task-title' : ''}`}>{orgDisplayTitle(activeDragPinnedTask)}</span>
                </div>
              </div>
            )}
            {/* Whole-folder drag: a stacked preview naming the folder + its cards (the
                subfolders' too) so the cursor always carries a visible payload while
                moving a cluster. */}
            {activeDragGroup && (
              <div className="todo-pinned-drag-frame">
                <div className="todo-pinned-group-drag-preview">
                  <div className="todo-pinned-group-drag-header">
                    <span className="task-group-chip-icon" aria-hidden="true">{ICONS.ICON_FOLDER_OUTLINE}</span>
                    <span className="todo-pinned-group-drag-label">{activeDragGroup.label}</span>
                    {activeDragGroup.count > 0 && <span className="todo-pinned-group-drag-count">{activeDragGroup.count}</span>}
                  </div>
                  {activeDragGroup.titles.slice(0, 3).map((t, i) => (
                    <div key={i} className="todo-pinned-group-drag-row">{t}</div>
                  ))}
                  {activeDragGroup.titles.length > 3 && (
                    <div className="todo-pinned-group-drag-more">+{activeDragGroup.titles.length - 3} more</div>
                  )}
                </div>
              </div>
            )}
            {/* Divider-line drag: the cursor carries the line (+ heading text). */}
            {activeDragSep && (
              <div className={`tier-separator tier-separator-overlay${activeDragSep.label ? ' tier-separator-named' : ''}`}>
                {activeDragSep.label ? <span className="tier-separator-label">{activeDragSep.label}</span> : null}
                <span className="tier-separator-line" />
              </div>
            )}
          </DragOverlay>
        </DndContext>
      )}

      </NavigationSection>
      <NavigationSection key="tasks" navId="tasks">
      {/* One box for the heading and its list, so a stuck Projects heading lets go where
          the list ends. Outside the stacked view it is display:contents, and the list
          stays the flex child that scrolls. */}
      <div className="todo-tasks-section">

      {/* TASKS header bar — the stacked view's collapsible affordance, matching
          PINNED / RECENT / Notes. The Tasks TAB doesn't get one: the tab strip
          already labels the region, and folding the only visible section away
          would leave an empty panel with no way back except another tab. */}
      {isAll && !isSearchMode && !phoneFirstLoad && (
      <NavigationHeading id="tasks" label="Projects" className="todo-pinned-header todo-tasks-header" collapsed={tasksCollapsed} onClick={() => toggleSection('tasks')}
        count={sorted.length}
        actions={[
          { key: 'organize', label: 'Organize', section: true },
          ...([['project', 'By project'], ['none', 'In one list']] as const).map(([value, label]) => ({
            key: `group-${value}`, label, checked: groupBy === value,
            onSelect: () => { setGroupBy(value); persistGroupBy(value); },
          })),
          // Sets every project at once; a project's own right-click menu sets just that one.
          { key: 'sort', label: groupBy === 'project' ? 'Sort every project by' : 'Sort by', section: true },
          ...PROJECT_SORT_OPTIONS.map(([value, label]) => ({
            key: `sort-${value}`, label, checked: sortBy === value,
            onSelect: () => setSortForAll(value),
          })),
          { key: 'folds', divider: true },
          { key: 'collapse-all', label: allCollapsed ? 'Expand all projects' : 'Collapse all projects', onSelect: handleCollapseExpandAll, when: groupBy === 'project' },
          { key: 'collapse', label: tasksCollapsed ? 'Expand Projects' : 'Collapse Projects', onSelect: () => toggleSection('tasks') },
          // Container creation, kept off the list itself: the row it opens lives at the
          // bottom of the grouped list, so a folded Projects section unfolds first.
          { key: 'new-project-divider', divider: true, when: groupBy !== 'none' },
          { key: 'new-project', label: 'New project…', when: groupBy !== 'none', onSelect: () => {
            if (tasksCollapsed) toggleSection('tasks');
            setNewProjectOpen(true);
          } },
        ]} />
      )}

      {/* No pinned/list flex share any more (see the pinned wrapper): the stacked
          view scrolls as ONE column, so the list is simply as tall as it is. The
          detail pane still splits, because that IS two panes side by side. */}
      {tasksVisible && !tasksCollapsed && (
      <div ref={panelListRef} className="todo-panel-list" style={detailTarget ? { flex: `${1 - detailRatio} 1 0%` } : undefined}>
        {loading && (
          <LoadingState testId="todo-loading" title="Loading tasks…" />
        )}
        {!loading && threadsShown && <ThreadSearchRows rows={threadResults} more={threadsMore} query={deferredSearchQuery} failed={threadsFailed} onRetry={retryThreads} />}
        {!loading && isSearchMode && !threadsShown && linkAnswer && <LinkAnswer answer={linkAnswer} query={deferredSearchQuery} />}
        {!loading && isSearchMode && !threadsShown && !linkAnswer?.links.length && searchFiltered.length === 0 && !(loadError && tasks.length === 0) && (
          /* While the server pass is still in flight, "no matches yet" is a
             pending state, not an answer: declaring "No tasks match" early
             reads as a (wrong) final verdict for queries with no literal title hit. */
          isSearching
            ? <LoadingState testId="todo-search-pending" title="Searching tasks…" />
            : (
              <EmptyState
                testId="todo-search-empty"
                icon={ICONS.ICON_SEARCH}
                title={<>{searchDoneCount > 0 ? 'No open tasks match' : 'No tasks match'} &lsquo;{deferredSearchQuery}&rsquo;</>}
                hint={searchDoneCount > 0 ? undefined : 'Try other words, or clear the search to see every task.'}
                // The inline mirror of the Done chip, so the answer is where the user already looks.
                action={searchDoneCount > 0
                  ? { label: `Show ${searchDoneCount} completed result${searchDoneCount === 1 ? '' : 's'}`, onClick: () => setShowDoneResults(true), testId: 'todo-search-done-reveal' }
                  : { label: 'Clear search', onClick: clearSearchField, testId: 'todo-search-clear' }}
                secondaryAction={searchDoneCount > 0 ? { label: 'Clear search', onClick: clearSearchField, testId: 'todo-search-clear' } : undefined}
              />
            )
        )}
        {/* An EMPTY board (no task at all, not a filter's empty answer) says what
            to do first, and that no project is needed before it. A board whose
            tasks are all elsewhere (pinned above, filtered out) keeps the plain
            line. A project just made from the menu draws its own empty group. */}
        {!loading && loadError && tasks.length === 0 && (
          <UnavailableState testId="todo-load-error" title="Couldn't load tasks" hint="Your board could not be read. Retry in a moment." detail={loadError} onRetry={onRetryLoad} />
        )}
        {!loading && !loadError && !isSearchMode && filtered.length === 0 && tasks.length === 0 && freshProjects.length === 0 && (
          <EmptyState size="pane" testId="todo-empty-board" title="No tasks yet" hint="Start with New task above. Projects are created for you as you go." />
        )}
        {/* F35: a list emptied only because its tasks sit in Pinned above says nothing. */}
        {!loading && !isSearchMode && filtered.length === 0 && filterResult.list.length === 0 && tasks.length > 0 && !showFilterEmpty && !sectionRowsDrawn && (
          <TodoListEmpty beside={emptyBeside} />
        )}
        {/* Search mode: ONE flat ranked list (no tier, project or parent grouping: a
            hit tucked under a folded parent would read as "not found", and nesting
            would move a literal hit after it was shown). Literal hits lead, server
            hits append, the loose tail folds behind the Related row. */}
        {!loading && isSearchMode && !threadsShown && searchFiltered.length + searchSplit.completed.length + searchSplit.related.length > 0 && (
          <div className="todo-search-results">
            {(() => {
              const renderSearchRows = (rows: Task[]) => {
                return rows.map((task) => {
                  const tier = pinnedTaskIds?.has(task.id) ? getTier(task.id) : undefined;
                  return (
                    <SortableTaskItem
                      key={task.id}
                      task={task}
                      isFocused={focusedTaskId === task.id}
                      isDetailOpen={focusedTaskId === task.id && !suppressDetail}
                      isRecentlyDone={recentlyCompletedRef.current.has(task.id)}
                      isVanishing={isRowVanishing(task)}
                      isNestTarget={nestTargetId === task.id} isGroupTarget={groupTargetId === task.id}
                      onClick={handleRowPress}
                      isSelected={selectedIds.has(task.id)}
                      selectMode={selectMode}
                      onSelectToggle={onSelectToggle}
                      onStartSelect={onStartSelect}
                      onSetPhase={setPhaseOrComplete}
                      onDelete={onDelete}
                      onSetPriority={onSetPriority}
                      onSetDate={onSetDate}
                      onSetStartDate={onSetStartDate}
                      onUpdateTitle={onUpdate ? handleUpdateTitle : undefined}
                      onOpenSession={onOpenSession}
                      onStartSession={onStartSession}
                      onExpandDetail={handleExpandDetail}
                      onClearFocus={onClearFocus}
                      onPinTask={onPinTask}
                      onUnpinTask={onUnpinTask}
                      onSetTier={onSetTier}
                      onUnparent={onReparentTask ? handleUnparent : undefined}
                      onMoveUp={moveUpMap.has(task.id) ? handleMoveUpById : undefined}
                      onMoveToProject={onMoveTask ? handleMoveToProject : undefined}
                      isPinned={pinnedTaskIds?.has(task.id)}
                      pinnedTier={getTier(task.id)}
                      searchContext={taskProjectLabel(task)}
                      searchTierLabel={tier ? tierDisplayLabel(tier, customTiers) : undefined}
                      foldAsks
                      filterOverrideReason={(task.id === filterOverrideId || task.id === fadingOverrideId) ? filterOverrideNode : undefined}
                      isFadingOverride={fadingOverrideId === task.id}
                    />
                  );
                });
              };
              const renderFold = (kind: 'completed' | 'related', label: string, count: number, expanded: boolean, toggle: () => void, what: string) => count > 0 && (
                <DisclosureButton
                  block
                  className={`todo-search-fold-toggle todo-search-${kind}-toggle`}
                  expanded={expanded}
                  title={`${expanded ? 'Hide' : 'Show'} ${what}`}
                  onClick={toggle}
                >
                  {label} ({count})
                </DisclosureButton>
              );
              return (
                <>
                  {renderSearchRows(searchFiltered)}
                  {renderFold('completed', 'Completed', searchSplit.completed.length, showCompletedResults, () => setShowCompletedResults((v) => !v), 'more completed tasks that match')}
                  {searchCompletedRows.length > 0 && renderSearchRows(searchCompletedRows)}
                  {renderFold('related', 'Related', searchSplit.related.length, showRelatedResults, () => setShowRelatedResults((v) => !v), 'loosely related results')}
                  {searchRelatedRows.length > 0 && renderSearchRows(searchRelatedRows)}
                </>
              );
            })()}
          </div>
        )}
        {/* Flat mode: ungrouped list sorted by selected sort option */}
        {!loading && !isSearchMode && groupBy === 'none' && sorted.length > 0 && (
          <div className="todo-flat-results">
            {(() => {
            const batch = cutRows(FLAT_BATCH_KEY, sorted.filter((t) => !isChildHidden(t.id)));
            const row = (task: Task) => (
                <SortableTaskItem
                  key={task.id}
                  task={task}
                  isFocused={focusedTaskId === task.id}
                  isDetailOpen={focusedTaskId === task.id && !suppressDetail}
                  isRecentlyDone={recentlyCompletedRef.current.has(task.id)}
                  isVanishing={isRowVanishing(task)}
                  isNestTarget={nestTargetId === task.id} isGroupTarget={groupTargetId === task.id}
                  depth={depthMap.get(task.id) ?? 0}
                  childCount={trueChildCountMap.get(task.id)}
                  isExpanded={expandedParents.has(task.id)}
                  onToggleExpand={toggleParentExpand}
                  onClick={handleRowPress}
                  isSelected={selectedIds.has(task.id)}
                  selectMode={selectMode}
                  onSelectToggle={onSelectToggle}
                  onStartSelect={onStartSelect}
                  onSetPhase={setPhaseOrComplete}
                        onDelete={onDelete}
                  onSetPriority={onSetPriority}
                  onSetDate={onSetDate}
                  onSetStartDate={onSetStartDate}
                  onUpdateTitle={onUpdate ? handleUpdateTitle : undefined}
                  onOpenSession={onOpenSession}
                  onStartSession={onStartSession}
                  onExpandDetail={handleExpandDetail}
                  onClearFocus={onClearFocus}
                  onPinTask={onPinTask}
                  onUnpinTask={onUnpinTask}
                  onUnparent={onReparentTask ? handleUnparent : undefined}
                  onMoveUp={moveUpMap.has(task.id) ? handleMoveUpById : undefined}
                  onMoveToProject={onMoveTask ? handleMoveToProject : undefined}
                  isPinned={pinnedTaskIds?.has(task.id)}
                  searchContext={taskProjectLabel(task)}
                  filterOverrideReason={(task.id === filterOverrideId || task.id === fadingOverrideId) ? filterOverrideNode : undefined}
                  isFadingOverride={fadingOverrideId === task.id}
                  groupInfo={listGroupInfo.get(task.id)}
                  onRenameGroup={handleRenameGroup}
                  onUngroupTask={onUngroupTask}
                  isGroupHidden={!!(task.group_id && hiddenGroups?.has(task.group_id))}
                  onUnhideGroup={handleUnhideGroup}
                  onDissolveGroup={handleDissolveGroup}
                  // Flat mode folds exactly like the grouped list: ONE collapse
                  // set, shared by every list mode.
                  folderCollapsed={isRowFolderCollapsed(task.id)}
                  onToggleFolder={toggleListFolder}
                  folderProject={task.group_id ? folderOwnerProject(folderMeta?.[task.group_id], task) : undefined}
                  onMoveFolderToProject={handleMoveFolderToProject}
                />
            );
            return (<>
            {batch.head.map(row)}
            {batch.hidden > 0 && <ShowMoreRow batchKey={FLAT_BATCH_KEY} hidden={batch.hidden} onShowMore={showMoreRows} />}
            {batch.tail.map(row)}
            {projectFoldsOn && leftoverFoldProjects(foldRegions.get('list') ?? new Map(), new Set()).map((p) => projectFoldsFor('list', p, true))}
            </>);
            })()}
          </div>
        )}
        {/* Normal mode: grouped hierarchy */}
        {!loading && !isSearchMode && groupBy !== 'none' && (
          <DndContext
            sensors={sensors}
            collisionDetection={typeAwareCollision}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragEnd={handleDragEnd}
            onDragCancel={handleMainDragCancel}
          >
            <SameOrderSortableContext items={grouped.map((g) => `proj:${g.project}`)} strategy={verticalListSortingStrategy}>
              {grouped.map(({ project, tasks: projTasks }) => {
                const collapsed = isListProjectCollapsed(project);
                return (
                <ProjectGroup
                  key={`proj:${project}`}
                  project={project}
                  taskCount={projTasks.length}
                  collapsed={collapsed}
                  source={projectRegistry.sourceByName.get(project.toLowerCase())}
                  droppableDisabled={activeDragType !== 'task'}
                  isFavorite={favorites?.isProjectFavorite(project)}
                  onToggleFavorite={favorites ? toggleFavoriteProject : undefined}
                  onToggleCollapse={toggleListProject}
                  onViewDetails={showProjectDetail}
                  // handleHeaderAddTask, not a raw signal write: it unfolds the
                  // project first, so the ghost row can never open inside a group
                  // whose rows are unmounted.
                  onAddTask={handleHeaderAddTask}
                  onAddFolder={onCreateFolder ? handleCreateFolder : undefined}
                  onAddSession={onOpenLauncherForProject}
                  // Neighbours from the order this list DRAWS, so "up" is the
                  // header directly above — not a slot in the stored order that
                  // may hold a project with no tasks in view.
                  onMoveUp={moveListProjectUp}
                  onMoveDown={moveListProjectDown}
                  sort={sortForProject(project)}
                  onSetSort={setProjectSort}
                  onFilterToProject={filterToProject}
                  rows={collapsed ? null : (() => {
                        const batch = cutRows(project, projTasks.filter((t) => !isChildHidden(t.id)));
                        const row = (task: Task) => (
                              <SortableTaskItem
                                key={task.id}
                                task={task}
                                isFocused={focusedTaskId === task.id}
                                isDetailOpen={focusedTaskId === task.id && !suppressDetail}
                                isRecentlyDone={recentlyCompletedRef.current.has(task.id)}
                                isVanishing={isRowVanishing(task)}
                                isNestTarget={nestTargetId === task.id} isGroupTarget={groupTargetId === task.id}
                                depth={depthMap.get(task.id) ?? 0}
                                childCount={trueChildCountMap.get(task.id)}
                                isExpanded={expandedParents.has(task.id)}
                                onToggleExpand={toggleParentExpand}
                                onClick={handleRowPress}
                                isSelected={selectedIds.has(task.id)}
                                selectMode={selectMode}
                                onSelectToggle={onSelectToggle}
                                onStartSelect={onStartSelect}
                                onSetPhase={setPhaseOrComplete}
                                                    onDelete={onDelete}
                                onSetPriority={onSetPriority}
                                onSetDate={onSetDate}
                                onSetStartDate={onSetStartDate}
                                onUpdateTitle={onUpdate ? handleUpdateTitle : undefined}
                                onOpenSession={onOpenSession}
                                onStartSession={onStartSession}
                                onExpandDetail={handleExpandDetail}
                                onClearFocus={onClearFocus}
                                onPinTask={onPinTask}
                                onUnpinTask={onUnpinTask}
                                onSetTier={onSetTier}
                                onUnparent={onReparentTask ? handleUnparent : undefined}
                                onMoveUp={moveUpMap.has(task.id) ? handleMoveUpById : undefined}
                                onMoveToProject={onMoveTask ? handleMoveToProject : undefined}
                                isPinned={pinnedTaskIds?.has(task.id)}
                                pinnedTier={getTier(task.id)}
                                filterOverrideReason={(task.id === filterOverrideId || task.id === fadingOverrideId) ? filterOverrideNode : undefined}
                                isFadingOverride={fadingOverrideId === task.id}
                                groupInfo={listGroupInfo.get(task.id)}
                                onRenameGroup={handleRenameGroup}
                                onUngroupTask={onUngroupTask}
                                isGroupHidden={!!(task.group_id && hiddenGroups?.has(task.group_id))}
                                onUnhideGroup={handleUnhideGroup}
                                onDissolveGroup={handleDissolveGroup}
                                folderCollapsed={isRowFolderCollapsed(task.id)}
                                onToggleFolder={toggleListFolder}
                                folderProject={task.group_id ? folderOwnerProject(folderMeta?.[task.group_id], task) : undefined}
                                onMoveFolderToProject={handleMoveFolderToProject}
                              />
                        );
                        return (
                        <SameOrderSortableContext items={batch.head.concat(batch.tail).map((t) => t.id)} strategy={verticalListSortingStrategy}>
                          {batch.head.map(row)}
                          {batch.hidden > 0 && <ShowMoreRow batchKey={project} hidden={batch.hidden} onShowMore={showMoreRows} />}
                          {batch.tail.map(row)}
                          {projectFoldsOn && projectFoldsFor('list', project)}
                          {(emptyFoldersByProject.get((project || '').toLowerCase()) ?? []).map((f) => (
                            <EmptyFolderRow
                              key={f.groupId}
                              groupId={f.groupId}
                              label={f.label}
                              project={project}
                              onRename={handleRenameGroup}
                              onDelete={onDeleteFolder ? handleDissolveGroup : undefined}
                              onMoveToProject={handleMoveFolderToProject}
                            />
                          ))}
                          <InlineAdd
                            draftId={`project:${project}`}
                            label={`Add to ${projectDisplayName(project)}\u2026`}
                            openSignal={headerAddSignal?.project === project ? headerAddSignal.nonce : undefined}
                            onOpenSignalConsumed={clearHeaderAddSignal}
                            onAdd={async (title) => {
                              const result = await onCreate({ title, priority: 'none', project: project || undefined });
                              const newTask = result as Task | undefined;
                              // openDetail:false — quick-add just scrolls to the new card; don't pop the detail panel.
                              if (newTask?.id) onFocusTask?.(newTask, { openDetail: false });
                            }}
                          />
                        </SameOrderSortableContext>
                        );
                      })()}
                />
                );
              })}
            </SameOrderSortableContext>
            {/* By project design: projects with only waiting tasks here. */}
            {projectFoldsOn && leftoverFoldProjects(foldRegions.get('list') ?? new Map(), new Set(grouped.map((g) => g.project)))
              .map((p) => projectFoldsFor('list', p, true))}

            <DragOverlay
              modifiers={activeDragType === 'project-group' ? [snapToCursor] : undefined}
            >
              {activeDragType === 'project-group' && activeDragId ? (
                <div className="drag-overlay-group">
                  {projectDisplayName(activeDragId.slice(5))}
                </div>
              ) : draggedTask ? (
                <TaskItemOverlay task={draggedTask} />
              ) : null}
            </DragOverlay>

            {/* Container creation, clearly apart from task rows (hairline + dashed
                outline), mounted only while "New project…" asked for it. The new
                empty group appears directly above this row (see freshProjects in
                the grouped memo). */}
            {newProjectOpen && <NewProjectRow
              onError={onOperationError}
              onClose={closeNewProject}
              onCreated={(name) => {
                setFreshProjects((prev) => (prev.includes(name) ? prev : [...prev, name]));
                projectRegistry.refresh();
                // Open the new group's ghost add row so the very next keystroke
                // is the first task's title.
                handleHeaderAddTask(name);
              }}
            />}
          </DndContext>
        )}
      </div>
      )}
      </div>

      </NavigationSection>
      </NavigationSections>
      )}
      {sectionsBottom.length > 0 && !phoneFirstLoad && (
        <StatusSectionGroup keys={sectionsBottom} model={sectionModel} open={shownSectionOpen} onToggle={toggleStatusSection} handlers={bottomRowHandlers} />
      )}
      {/* Flat draws no list, so its empty states are here. */}
      {flatSections && loading && (
        <LoadingState testId="todo-loading" title="Loading tasks…" />
      )}
      {flatSections && !loading && !phoneFirstLoad && !sectionRowsDrawn && !sectionModel.archiveLeft && sectionModel.workingCount === 0 && !showFilterEmpty && (
        loadError && tasks.length === 0 ? (
          <UnavailableState testId="todo-load-error" title="Couldn't load tasks" hint="Your board could not be read. Retry in a moment." detail={loadError} onRetry={onRetryLoad} />
        ) : tasks.length === 0 ? (
          <EmptyState size="pane" testId="todo-empty-board" title="No tasks yet" hint="Start with New task above. Projects are created for you as you go." />
        ) : (
          <TodoListEmpty beside={emptyBeside} />
        )
      )}
      </div>

      {/* Detail pane: the project registry row (inline split-pane). Task detail now
          opens in a full-screen modal hosted by MainPage, not inline here. */}
      {detailTarget && <div className="todo-detail-splitter" {...splitterHandleProps} />}
      {detailTarget?.type === 'project' && (
        <ProjectDetailPane
          project={detailTarget.project}
          tasks={tasks}
          onClose={() => setDetailTarget(null)}
          style={{ flex: `${detailRatio} 1 0%` }}
        />
      )}

      {/* operationError is surfaced globally via the unified notification toaster (AppShell). */}
      {/* The old bottom "Quick add task..." bar is gone (2026-08-09): a creation
          input detached from the list couldn't answer "which project does this
          land in". Creation now lives IN the list — each group's ghost add row
          (title-aligned) — plus the header "+" composer for richer input. */}
    </div>
  );
});
