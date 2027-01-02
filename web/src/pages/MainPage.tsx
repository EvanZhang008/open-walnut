import { columnShowing, SESSION_GOES_ON_EVENT, type SessionGoesOn } from '@/utils/open-session';
import { countRender } from '@/utils/render-count';
import { useState, useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMotionHeld } from '@/hooks/useMotionHeld';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { useSameSet } from '@/hooks/useSameSet';
import type { NavigateFunction } from 'react-router-dom';
import type { SessionEffort, SessionEngine, SessionMode, Task } from '@open-walnut/core';
import { getEngineCatalog } from '@/hooks/useEngineCatalog';
import { launchEngineForHost, normalizeEngine } from '@/utils/engines';
import { knownFallbackEngine } from '@/api/engine-fallback';
import { stripEntityRefsToText } from '@/utils/markdown';
import type { ImageAttachment } from '@/api/chat';
import { useEvent } from '@/hooks/useWebSocket';
import { seedDraftComposer, waitUntilPrefix, WAIT_UNTIL_EVENT } from '@/utils/wait-until';
import { CONTENT_NEW_TASK_EVENT, type ContentNewTaskDetail } from '@/utils/content-actions';
import { TasksHeldWhileAway, useStoreTask, useTasksContext, useTasksRefreshing } from '@/contexts/TasksContext';
import { FirstListAfterPaint } from '@/components/tasks/FirstListAfterPaint';
import { backToRow, homeScroller } from '@/utils/self-move-back';
import { useNotificationActions } from '@/contexts/notifications';
import { useFavorites } from '@/hooks/useFavorites';
import { useFocusBarContext } from '@/contexts/FocusBarContext';
import { useOrdering } from '@/hooks/useOrdering';
import { projectLaunchDefaultsNow, resolveProjectName, useProjectRegistry } from '@/hooks/useProjectRegistry';
import { ApiError } from '@/api/api-error';
import { getHostEngineAvailability } from '@/hooks/useHostEngineAvailability';
import { defaultEngineRuns, draftLaunchChoice, draftLaunchPayload, unnamedLaunchIsNotClaude, useGlobalDefaultEngine } from '@/utils/launch-source';
import { projectService } from '@/components/tasks/private-task-model';
import { homeColumnsField, isPhoneLayout, usePhoneLayout } from '@/hooks/usePhoneLayout';
import { releaseHomeTakeoff } from '@/components/org/org-side-columns';
import { orgPlaceHref } from '@/components/org/org-place';
import { isPhoneOverlayOpen } from '@/hooks/usePhoneOverlayHistory';
import { deepLinkBaseUrl, phoneSessionBefore, usePhoneRestore } from '@/hooks/usePhoneRestore';
import { useResizablePanel } from '@/hooks/useResizablePanel';
import { useDragGesture } from '@/hooks/useDragGesture';
import { yieldFullscreen } from '@/hooks/useFullscreen';
import { TodoPanel } from '@/components/tasks/TodoPanel';
import { HomeBoardSheet } from '@/components/tasks/HomeBoardSheet';
import { LS_TAB_KEY } from '@/components/tasks/task-tabs';
import { revealViewOption } from '@/components/tasks/view-dropdown-reveal';
import { RoutinesView } from '@/components/routines/RoutinesView';
import { HomeCompanionPanel } from '@/components/layout/HomeCompanionPanel';
import { TaskDetailModal } from '@/components/tasks/TaskDetailModal';
import { OutsideTaskDetail } from '@/components/tasks/OutsideTaskDetail';
import { SessionPanel } from '@/components/sessions/SessionPanel';
import { shownTaskOf } from '@/components/sessions/panel-task-copy';
import { pureLeaderValue } from '@/components/sessions/pure-leader-choice';
import { PendingSessionPanel } from '@/components/sessions/PendingSessionPanel';
import { seedLaunchPrompt } from '@/components/sessions/launch-prompt-seed';
import { DraftSessionPanel } from '@/components/sessions/DraftSessionPanel';
import { DraftPanelWarmup } from '@/components/sessions/DraftPanelWarmup';
import {
  applyDraftParse, ASK_WALNUT_PROJECT, clearAiFields, draftComposerKey, draftStartMessage, followProjectRegistryChange,
  refreshFolderProject, withDirLaunchMemory, suggestDiff,
  type DraftColumn, type DraftParseInput, type DraftParseKind, type DraftTaskField, type DraftTaskFieldPatch,
  type ProjectDefaultLookup,
} from '@/components/sessions/draft-column';
import {
  applyDraftPathPick, applyDraftTaskFieldEdit, applyTierSeed, enterWalnutDraft, fallbackLaunchMeta, launchMetaFor, leaveWalnutDraft,
  makeTierKnown, rederiveDraftParse, returnFieldToWalnut, revertAiTaskFields,
} from '@/components/sessions/draft-ownership';
import type { QuickStartPath, QuickStartTaskMeta } from '@/components/sessions/SessionPathSelector';
import { SessionSearchPanel, warmSessionSearch } from '@/components/sessions/SessionSearchPanel';
import {
  DEFAULT_META, LEGACY_LAUNCHER_PIN_TIER_KEY, freshLauncherMeta, readLastLaunchPath, rememberLaunchPath,
} from '@/components/sessions/task-meta-constants';
import { TriagePanel } from '@/components/triage/TriagePanel';
import { fetchAskWalnutLaunch, fetchSession, fetchSessionsForTask, fetchWorkingDirs, forkSessionInWalnut, quickStartSession, QuickStartGateError } from '@/api/sessions';
import { fetchProjectDetail, saveProjectMetadata } from '@/api/projects';
import { adoptAgentSearchSession } from '@/api/agentSearch';
import { fetchTask, recordSuggestFeedback, startTaskAsPerson, updateTask, SUGGEST_RULES_VERSION } from '@/api/tasks';
import { resolveOrgContact } from '@/api/org';
import { isBuiltinTier } from '@/api/focus';
import { useHeldState } from '@/hooks/held-state';
import { keepEqual } from '@/utils/keep-equal';
import { fetchConfig, fetchSelfRepair, invalidateSelfRepair, type SelfRepairInfo } from '@/api/config';
import { ContextInspectorPanel } from '@/components/context/ContextInspectorPanel';
import { AskWalnutSlot, MAIN_PICK, showAskInSlot } from '@/components/chat/AskWalnutSlot';
import { agentOfTask, slotAgents } from '@/components/chat/ask-walnut-slot-model';
import { getAgentsSnapshot, loadAgents } from '@/stores/agents-store';
import { log } from '@/utils/log';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { jumpTo } from '@/hooks/scroll-jump';
import { beginSessionOpen } from '@/utils/session-open-latency';
import { primeSessionOpenHistory } from '@/api/session-open-prime';
import { projectGroupKey } from '@/utils/project-display';
import { discardDraft, writeDraft } from '@/utils/drafts';
import { escapeWasConsumedByOthers } from '@/utils/escape-beep-guard';
import { visibleInterval } from '@/utils/page-visibility';
import { useContextInspector } from '@/hooks/useContextInspector';
import { useShowPriorityState } from '@/hooks/useShowPriority';
import { useQuickParseEnabled } from '@/hooks/useQuickParse';
import { addressSessionIds, useUrlSync } from '@/hooks/useUrlSync';
import { MAX_PANELS, useSessionPanelMode, type SessionPanelMode } from '@/hooks/useSessionPanelMode';
import { resolveTaskSessionId, taskOfSession } from '@/utils/session-status';
import { applyStripChange, forgetMinimized, isMinimizedMarked, onTaskbarClose, restoreMinimizedMark } from './sessionTaskbarStore';
import { isRealSessionColumn } from './sessionTaskbar';
import { onMinimizeToTaskbar } from '@/utils/taskbar-minimize';
import { FocusDock } from '@/components/dock/FocusDock';
import { FirstUseSetup, useFirstUseCard } from '@/components/common/FirstUseSetup';
import { FoundHostPrompts } from '@/components/common/FoundHostPrompts';
import { EmptyState } from '@/components/common/EmptyState';
import { firstUseCanStartMain, firstUseNeedsSetup } from '@/utils/first-use';
import type { DraftGateError } from '@/components/sessions/HostGateErrorBar';
import { useSystemHealth } from '@/hooks/useSystemHealth';
import {
  type SessionSlot,
  trimUnlockedToMax,
  fitRestoredColumns,
  mergeUrlColumns,
  realColumnCount,
  addSessionColumn,
  columnDomOrder,
  settleOpenedColumns,
  forceAddSessionColumn,
  withDraftSlots,
  removeSessionColumn,
  replaceSessionColumn,
  columnKey,
  keepColumnKeys,
  settleColumnKeys,
  toggleLockSlot,
  restoreSessionColumn,
  regrowColumns,
  pendingRegrow,
} from './sessionColumns';
import { usePhoneShownColumn } from './phone-shown-column';
import { nextLine, useColumnCompleteClose } from './useColumnCompleteClose';
import { standingColumn } from './task-column';
import { columnOfTask, makeAdvance, type AdvanceInfo, type AdvanceResult } from './advance-after-complete';
import { focusColumnComposer, focusTaskRow, noteKeyboardMove, personMovedSince, useHomeKeyboard } from './useHomeKeyboard';
import { afterStrip } from './after-strip';
import { COLUMN_FADE_MS, columnElement, holdStripAnimation, keepScrollWhileFading, prefersReducedMotion } from './hold-strip-animation';
import { jumpBadgeLabel } from '@/keyboard/shortcuts';
import { isCommand } from '@/keyboard/shortcut-overrides';
import { phaseSnapshot, useTaskUndo } from '@/undo/TaskUndoContext';
import { nextAfterCompleteNow, useNextAfterComplete } from '@/hooks/useNextAfterComplete';
import { needsYouQueue } from '@/components/tasks/next-needs-you';
import '@/styles/keyboard-shortcuts.css';
import '@/styles/header-fit.css';
import { isDraftColumnId, isPendingColumnId, isPlaceholderColumnId, DRAFT_COL_PREFIX } from '@/utils/column-ids';
import { createStripWriter, readColumns, readLayoutField, readString, writeLayoutField, type LayoutField } from '@/utils/layout-record';
import { recordTaskOpened, recentOpenRecorder } from '@/utils/recent-opened';
import { restoreDraftColumns, saveDraftColumns } from '@/components/sessions/draft-column-persist';
import { onOpenProjectSettings } from '@/utils/project-settings-open';
import { useExperimental } from '@/hooks/useExperimental';
import { keptChatKey, useKeptChatScrollers } from '@/components/common/KeptBox';
import { draftProjectStart, leaveForFolderPick, projectStartEligible, projectStartRequest, projectStartRefusalWords, settleProjectStart, startReadsDraftWorkspace, startSourceOf, type ProjectStartRequest } from '@/components/sessions/draft-project-start';
import { sendsFolderProject, stampFolderDetection, withDetectedOwner } from '@/components/sessions/draft-work-in';
import { forgetDraftWhere } from '@/components/sessions/useDraftWhere';
import { forgetDraftPod, podLaunchOf } from '@/components/sessions/draft-pod';
import { LaunchWaitPanel } from '@/components/pods/PodOpeningPanel';
import { knownHomeOf } from '@/utils/home-folder';
import { withHomeFolder } from '@/components/sessions/draft-home-default';
import { withFixWalnutPrev } from '@/components/sessions/draft-fix-walnut';
import { reconcileActiveSession } from '@/stores/active-session';
import { dragFloorPct, homeRowFloorVars, loadColWeights, saveColWeights, resizeAtBoundary, sessionAreaShownPct, todoPanelAloneWidth, todoPanelBasisPx, todoPanelWidth, usersSessionWidth, type QuickQuestionSlot } from './columnSizing';
import { HomeEmptyPane } from './HomeEmptyPane';
import {
  HOME_CHAT_VISIBLE_DEFAULT, LS_HOME_CHAT_VISIBLE_KEY, autoDraftMayTakeFocus, firstDraftDecisionReady, focusHolderOf, homeChatChosenOpen, homeTaskPanelShown, readAskSlotHasContent, readHomeChatVisible, revealOpensDetail, shouldAutoOpenFirstDraft, writeAskSlotHasContent, type TaskPanelAsk,
} from './home-panel-flags';
import { deriveRepairTarget, type WalnutRepairTarget } from './repair-target';
import { useAutoAnimate } from '@formkit/auto-animate/react';
import { columnMotion, reorderOf, slideReorderedColumns } from './session-columns-motion';
import { draftWorkspaceRequest, setDraftWorkspace } from '@/components/workspaces/draft-workspace-store';
import { useCleanupNotices } from '@/components/workspaces/useCleanupNotices';
import { rememberWorkspaceLaunch, waitingStartColumnOf, workspaceLaunchInfo, workspacePendingColumnId, workspacePendingTaskId } from '@/components/workspaces/preparing-columns';
import { taskStartPlace } from '@/components/workspaces/workspace-text';
import { useFocusView } from '@/focus-spaces/useFocusView';
import { FocusColumnCover } from '@/focus-spaces/FocusColumnCover';
import { FocusBanner } from '@/focus-spaces/FocusBanner';
import { ICON_CLOSE } from '@/components/common/Icons';

// The session columns, the focused task and the detail choice are layout record fields
// (utils/layout-record.ts): kept on disk, so a Mac app relaunch (which drops
// sessionStorage) brings back the same strip, pins included. Only the todo list's
// scroll offset stays per tab, in sessionStorage.
const SS_TODO_SCROLL_KEY = 'walnut-home-todo-scroll';
// Panel visibility is a layout preference, so it lives in localStorage (and rides
// the ui-prefs mirror like the other layout keys), NOT sessionStorage: the Mac app
// drops sessionStorage on every relaunch and page-process recycle, which used to
// bring the chat back no matter how the user had left it. The chat starts HIDDEN
// until the user opens it (see home-panel-flags.ts).
const LS_CHAT_VISIBLE_KEY = LS_HOME_CHAT_VISIBLE_KEY;
const LS_TODO_VISIBLE_KEY = 'open-walnut-home-todo-visible';
const LS_ROUTINES_VISIBLE_KEY = 'open-walnut-home-routines-visible';
const LS_CALENDAR_VISIBLE_KEY = 'open-walnut-home-calendar-visible';
const LS_SCRATCHPAD_VISIBLE_KEY = 'open-walnut-home-scratchpad-visible';
/** Write a panel flag only when it changed. The persist effects also run on mount,
 *  and an unconditional write would re-stamp the ui-prefs mirror on every page
 *  load (a PUT + a fresh timestamp that can outrank another device's real change).
 *  A browser that has never toggled the panel keeps no key while the state equals
 *  the default, so it keeps adopting whatever the mirror says. */
function persistPanelFlag(key: string, visible: boolean, defaultVisible: boolean): void {
  const next = String(visible);
  const stored = localStorage.getItem(key);
  if (stored === next || (stored === null && visible === defaultVisible)) return;
  localStorage.setItem(key, next);
}

// Legacy key for migration
const SS_SESSION_KEY_LEGACY = 'open-walnut-home-session-panel';

// ── Session column queue helpers ──
// Pure column-queue operations live in ./sessionColumns.ts so they can be
// unit-tested without React. See that file for the layout invariant rationale.

/** The strip this window keeps (homeColumnsField: a phone has its own). */
const COLUMNS_FIELD: LayoutField = homeColumnsField();

/** Remember which columns a restore brought back (see restoredColumnIdsRef). */
function markRestored(into: Set<string>, ids: readonly string[]): void {
  for (const id of ids) if (!isPlaceholderColumnId(id)) into.add(id);
}

/** Load the saved session columns, with migration from the legacy single-session key. */
function loadSessionColumns(): SessionSlot[] {
  const saved = readColumns(COLUMNS_FIELD);
  if (saved.length > 0) return saved;
  // Migrate from legacy single-session key
  try {
    const legacy = sessionStorage.getItem(SS_SESSION_KEY_LEGACY);
    if (legacy) {
      sessionStorage.removeItem(SS_SESSION_KEY_LEGACY);
      return [{ id: legacy, locked: false }];
    }
  } catch { /* storage off */ }
  return [];
}

/** Optional seeds for a new draft column.
 *
 *  `cwd`/`host` apply verbatim — a draft NO LONGER inherits the last-launch path
 *  (readLastLaunchPath): a fresh "+" opens with no folder chosen, and the
 *  quick-access chips in its launch bar cover the folders the user actually works
 *  in. A sticky path meant every draft silently pointed at wherever the previous
 *  launch happened to be, which is the one thing the chips make unnecessary. */
interface DraftSeed {
  project?: string;
  cwd?: string;
  host?: string | null;
  hostLabel?: string;
  /**
   * Pin tier the new task should land in: a pin-tier group header's "+" (R8).
   *
   * The seed OWNS the tier (`fieldOwner.pinTier = 'seed'`, no ✦): the user clicked
   * that header, so a parse proposing another tier never moves it, and a later
   * More edit still can. It never sets `metaTouched`, which is the per-directory
   * launch-memory switch for model/engine only: latching it here would freeze the
   * model at whatever folder the draft opened on.
   */
  pinTier?: string;
  /** This `cwd` is an explicit PIN (a task's own folder), not a suggestion — a
   *  later async seed (e.g. a project's default dir) must not move it. A
   *  memory-derived cwd deliberately leaves this false: nobody chose it. */
  cwdPinned?: boolean;
  /** Bind the draft to an existing task (task row ▶ Start on a title-only task):
   *  Start reuses that task instead of minting a new one. */
  taskId?: string;
  boundTaskTitle?: string;
  /** The bound task is a project lead: open a plain chat with it (see DraftColumn.orgLead). */
  orgLead?: boolean;
  /** Fork draft (session Fork button): Start calls the fork API on this session
   *  instead of quick-start. Seeded WITH the source's cwd/host/project, all
   *  pinned/final — a fork resumes the source conversation in place. */
  forkOf?: { sessionId: string; title?: string };
  /** Preselect this model (fork: the source session's). Applied like pinTier —
   *  WITHOUT metaTouched, so it reads as a default, not a user edit. */
  model?: string;
  /** Launch intent ("Fix Walnut"): forwarded to quick-start on Start, where it
   *  turns the launch into a repair (server-side briefing + task title/project).
   *  Only ever set together with a pinned `cwd`. */
  intent?: 'fix-walnut';
}

/** Rewrite one draft row. The SAME array when the rewrite is a no-op (the
 *  draft-column writers return the same object then), so a parse that changes
 *  nothing never re-renders the page. */
function mapDraft(prev: DraftColumn[], draftId: string, fn: (d: DraftColumn) => DraftColumn): DraftColumn[] {
  const i = prev.findIndex((d) => d.id === draftId);
  if (i < 0) return prev;
  const next = fn(prev[i]);
  if (next === prev[i]) return prev;
  const out = prev.slice();
  out[i] = next;
  return out;
}

/** Every draft row through `fn`; the SAME array when none changed. */
function mapDrafts(prev: DraftColumn[], fn: (d: DraftColumn) => DraftColumn): DraftColumn[] {
  let out: DraftColumn[] | null = null;
  prev.forEach((d, i) => {
    const next = fn(d);
    if (next !== d) (out ??= prev.slice())[i] = next;
  });
  return out ?? prev;
}

/**
 * Rewrite an existing draft row with a seed: openDraftColumn's reuse of a pristine
 * leftmost draft, and "Fix Walnut" turning the draft it sits on into the repair
 * draft. One rule set for both, so a reused column and a converted one launch alike.
 */
function rebindDraftToSeed(d: DraftColumn, seed: DraftSeed, projectDefault: ProjectDefaultLookup): DraftColumn {
  // The composer is empty, but its debounced 'clear' may not have run
  // yet: take back what the old text decided (AI project, folder, task
  // fields) BEFORE the seed lands, so a stale ✦ never rides the reuse.
  // The same rules as the debounce, so model/engine stay put.
  let next = applyDraftParse(d, {}, projectDefault, { kind: 'clear' });
  // A seeded rebind resets the mode: the seed decides the shape (a
  // fork can't be walnut at all; a task/project seed starts on Start
  // Task like every fresh column, the user re-picks Ask Walnut if that
  // is what they want). On a reuse this is normally unreachable (the toggle
  // marks the draft userTouched, so a seed opens a fresh column instead);
  // "Fix Walnut" from the Ask Walnut tab takes it.
  if (next.walnut) {
    next = leaveWalnutDraft(next);
    delete next.walnut;
  }
  next = { ...next };
  if (seed.project !== undefined) {
    next.project = seed.project;
    // A "+" seed outranks a previous AI guess but NOT the user's own
    // pick; otherwise reusing the column would silently move a project
    // they chose by hand.
    if (d.projectSource !== 'user') next.projectSource = 'seed';
  }
  // Tier seed (pin-tier header "+"): owned by the seed unless the user
  // already picked a tier by hand (see DraftSeed.pinTier). The model
  // seed (fork) is launch memory, so it still yields to metaTouched.
  if (seed.pinTier) next = applyTierSeed(next, seed.pinTier);
  if (seed.model && !d.metaTouched) next.meta = { ...next.meta, model: seed.model };
  if (seed.taskId || seed.forkOf) {
    if (seed.taskId) {
      next.taskId = seed.taskId;
      next.boundTaskTitle = seed.boundTaskTitle;
      // The lead's folder is the lead's and a plain draft's is not the lead's: either way
      // a seed with no folder starts from none (the seed's own folder lands below).
      if (seed.orgLead || next.orgLead) next = withoutDraftFolder(next, seed);
      if (seed.orgLead) next.orgLead = true; else delete next.orgLead;
    }
    // Rebinding as a fork drops any previous task binding (and vice
    // versa via the assignments above): the two are exclusive exits.
    if (seed.forkOf) { next.forkOf = seed.forkOf; delete next.taskId; delete next.boundTaskTitle; delete next.orgLead; }
  } else if (next.orgLead) {
    // A "+" or another unbound seed on a pristine lead chat: it is no longer that chat.
    next = withoutDraftFolder(next, seed);
    delete next.taskId; delete next.boundTaskTitle; delete next.orgLead;
  }
  // The launch TARGET (folder + intent) rides on any seed that carries
  // one, not just a task/fork rebind. "Fix Walnut" is the seed with a
  // folder and no binding: while this branch skipped it, clicking Fix
  // Walnut with a pristine draft leftmost reused that draft and left it a
  // plain "New Session" pointing nowhere: the repair briefing never
  // reached quick-start, and the caller's engine/model reset then hit an
  // ordinary draft. Only a TASK's/fork-source's own folder is a pin; a ▶
  // that fell back to the launch memory hands the folder over as a mere
  // starting point, so a project default may still refine it.
  if (seed.cwd) {
    next.cwd = seed.cwd;
    next.host = seed.host ?? null;
    next.hostLabel = seed.hostLabel;
    next.cwdPinned = seed.cwdPinned === true;
    // The folder this draft now "opened with": a later 'clear' of an AI
    // folder goes back here, not to the pre-seed one.
    next.openedCwd = next.cwd;
    next.openedHost = next.host;
    if (!next.metaTouched) next.meta = withDirLaunchMemory(next.meta, next.cwd, next.host);
  }
  // A seeded rebind rewrites the intent too, in both directions: reusing
  // a pristine repair draft for a project "+" must not keep launching a
  // repair.
  if (seed.intent) next.intent = seed.intent; else delete next.intent;
  // A reused column the seed left with no folder starts in the home, as a fresh one does.
  return withHomeFolder(next);
}

/** A rebind that changes who the draft talks to keeps no folder the seed did not bring. */
function withoutDraftFolder(d: DraftColumn, seed: DraftSeed): DraftColumn {
  if (seed.cwd) return d;
  return { ...d, cwd: '', host: null, hostLabel: undefined, cwdPinned: false, openedCwd: '', openedHost: null };
}

/** The repair draft seed: Walnut's own source, pinned (the target, not a suggestion). */
function repairDraftSeed(target: WalnutRepairTarget): DraftSeed {
  return { cwd: target.dir, host: null, cwdPinned: true, intent: 'fix-walnut' };
}

/**
 * The repair briefing is written for the native CLI, so a repair draft never keeps
 * an explicitly picked engine (they are all ACP-backed), model included, since a
 * set `engine` is by definition non-default. Gated on `intent`: only the row that
 * actually became the repair draft is touched.
 */
function withoutRepairEngine(d: DraftColumn): DraftColumn {
  return d.intent === 'fix-walnut' && d.meta.engine
    ? { ...d, meta: { ...d.meta, engine: undefined, model: undefined } }
    : d;
}

/** What a refused Start brings back: the draft row itself, the composer text, the images. */
interface GatedRestore { draft: DraftColumn; composerText: string; images?: ImageAttachment[] }

/** A start from a project the server refuses for good (400 no-project-source / bad-inputs, 404
 *  unknown-project, 422): the draft comes back instead of a Retry that would fail again. */
const PROJECT_START_REFUSALS: readonly number[] = [400, 404, 422];

/** The server refused a Start because its folder is gone (core quickStartSession, CWD_MISSING_CODE). */
function isCwdMissing(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 400 && !!err.body && typeof err.body === 'object'
    && (err.body as { code?: unknown }).code === 'cwd_missing';
}

/** The one Quick Start failure notification shape — used by both the retry
 *  path and the initial-launch path so the copy/dedup key can't drift apart. */
function quickStartFailedNotification(host: string | null | undefined, cwd: string, errMsg: string) {
  return {
    kind: 'operation-error' as const,
    severity: 'error' as const,
    toastReason: 'failure' as const,
    title: 'Quick Start Failed',
    body: errMsg,
    persistent: true,
    dedupKey: `quick-start:${host ?? '__local__'}:${cwd}:${errMsg}`,
  };
}

/** A task may own several session ids (plan / exec / legacy / the list): true when any passes `has`. */
function taskHasSession(t: Task, has: (sessionId: string) => boolean): boolean {
  return !!((t.session_id && has(t.session_id))
    || (t.exec_session_id && has(t.exec_session_id))
    || (t.plan_session_id && has(t.plan_session_id))
    || t.session_ids?.some(has));
}

/** The task a session belongs to, among the loaded ones. */
function taskIdOfSession(tasks: Iterable<Task>, sessionId: string): string | null {
  for (const t of tasks) if (taskHasSession(t, (s) => s === sessionId)) return t.id;
  return null;
}

/** Session id -> the loaded task owning it, in one pass (a focus's column covers ask per column). */
function sessionTaskMap(tasks: Iterable<Task>): Map<string, Task> {
  const m = new Map<string, Task>();
  for (const t of tasks) {
    for (const sid of [t.session_id, t.exec_session_id, t.plan_session_id, ...(t.session_ids ?? [])]) {
      if (sid && !m.has(sid)) m.set(sid, t);
    }
  }
  return m;
}

/** The task panel's 100% in px, read at grab time: the window less `--home-rail-width`. */
function todoPanelBasis(): number {
  const home = document.querySelector<HTMLElement>('.main-page');
  const rail = home ? parseFloat(getComputedStyle(home).getPropertyValue('--home-rail-width')) : NaN;
  return todoPanelBasisPx(window.innerWidth, rail);
}

interface MainPageProps {
  /** Whether MainPage is currently visible (route is /) */
  visible?: boolean;
  /** Stable ref to navigate function — avoids useNavigate() context dependency */
  navigateRef?: React.RefObject<NavigateFunction>;
}

export function MainPage({ visible = true, navigateRef }: MainPageProps) {
  countRender('MainPage');
  const { health, loading: healthLoading } = useSystemHealth();
  const { notify, dismissToast } = useNotificationActions();
  const { tasks, loading, error: tasksError, refetch: refetchTasks, completedHidden, toggleComplete, setPhase, create, update, reorder, moveTask, reparentTask, deleteTask, batchSetPhase, batchDelete, bakeOrder, showOperationError, taskGroups, hiddenGroups, folderMeta, groupTasks, addToGroup, ungroupTasks, renameGroup, setGroupHidden, createFolder, deleteFolder, setFolderParent, moveFolderToProject } = useTasksContext();
  // A completed task's workspace cleanup says when its script runs and whether the workspace went.
  useCleanupNotices(tasks);
  // A focus space shows only its tasks on Home (experiment focus_workspace; null = no focus).
  const focusView = useFocusView();
  const focusTasks = useMemo(() => (focusView ? focusView.filter(tasks) : tasks), [focusView, tasks]);
  // The panel shows only the focus, and its order writes (reorder, bakeOrder) still cover the
  // whole project and the whole store: the store merges the order of the rows a surface drew into
  // its own list, so the rows a focus hides keep their places, and so do the rows a list held
  // while he types does not show yet (useTasks.ts reorder; before review r2 R2-2 this page merged,
  // and only in a focus).
  // Session id -> its task, built once per task list for the column covers below.
  const sessionTasks = useMemo(() => (focusView ? sessionTaskMap(tasks) : null), [focusView, tasks]);
  const favorites = useFavorites();
  const focusBar = useFocusBarContext();
  const pinnedTaskIdSet = useMemo(() => new Set(focusBar.pinnedIds), [focusBar.pinnedIds]);
  const focusTaskIdSet = useMemo(() => new Set(focusBar.focusIds), [focusBar.focusIds]);
  const customTierIdSets = useMemo(() => {
    const map: Record<string, Set<string>> = {};
    for (const [tid, ids] of Object.entries(focusBar.customTierIds)) map[tid] = new Set(ids);
    return map;
  }, [focusBar.customTierIds]);
  // Display label for a tier value (a built-in's board label, custom id → its label).
  const projectRegistry = useProjectRegistry();
  // config.defaults.engine, for a draft launch's "names Claude Code" rule (utils/launch-source.ts).
  const globalEngine = useGlobalDefaultEngine();
  const globalEngineRef = useRef(globalEngine);
  globalEngineRef.current = globalEngine;
  const { projectByCwd, projectDefaults } = projectRegistry;
  // Start from a project (experiment): the Start reads the flag and the picked project's source live.
  const projectFirstOn = useExperimental('project_first_start');
  const keptChat = useKeptChatScrollers();
  const keptChatRef = useRef(keptChat);
  keptChatRef.current = keptChat;
  const projectStartRef = useRef({ on: projectFirstOn, rows: projectRegistry.rows });
  projectStartRef.current = { on: projectFirstOn, rows: projectRegistry.rows };
  const ordering = useOrdering();
  // Configured task defaults (platform/project) for quick-add capture. Fetched once;
  // refreshed on config:changed. Quick-add ("Add to Focus") routes to these instead of
  // inheriting the active tab's (possibly provider-claimed) project/source.
  // An answer equal to the held one keeps it and is no call at all: every config change re-reads
  // it, a new object drew the whole page again, and React keeps a call that changes nothing in
  // the page's queue (web/src/hooks/held-state.ts).
  const [taskDefaults, , setTaskDefaults] = useHeldState<{ platform?: string; project?: string }>({}, keepEqual);
  const takeTaskDefaults = useLeanCallback((c: Awaited<ReturnType<typeof fetchConfig>>) => {
    setTaskDefaults({ platform: c.defaults?.platform, project: c.defaults?.project });
  }, []);
  useEffect(() => {
    let alive = true;
    fetchConfig()
      .then((c) => { if (alive) takeTaskDefaults(c); })
      .catch(() => { /* defaults stay empty — falls back to local/Inbox below */ });
    return () => { alive = false; };
  }, [takeTaskDefaults]);
  useEvent('config:changed', () => {
    fetchConfig().then(takeTaskDefaults).catch(() => {});
  });
  // WHICH task is focused. The rendered row comes from the shared store below —
  // this state only remembers the selection (and answers for a row the list does
  // not carry yet, e.g. a task created a tick ago).
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const storeFocusedTask = useStoreTask(selectedTask?.id);
  // One truth for the focused row: reading the store directly means an optimistic
  // mutation reaches the detail modal and the chat task context in the same frame,
  // whatever the mutator touched. The old code MIRRORED the row into state gated
  // on `updated_at`, so a mutator that doesn't bump it (moveTask) left the mirror
  // showing the previous project indefinitely.
  const focusedTask = storeFocusedTask ?? selectedTask;
  const setFocusedTask = setSelectedTask;
  // Whether the full-screen task detail stays closed for the focused task. In memory only:
  // the detail is a passing overlay, never part of what a load restores.
  const [suppressDetail, setSuppressDetail] = useState(false);
  /**
   * Focus a task a load brings back (the URL's `?task=` at load, the saved layout) WITHOUT
   * its full-screen detail. Until 2026-10-31 a restart could cover Home with a task
   * detail: the URL keeps the focused task, and every reload,
   * deploy reload and page-process recycle reopened its detail over Home. The focus (the row,
   * the URL) is restored; opening the detail is the user's own click.
   */
  const restoreFocus = useLeanCallback((task: Task) => {
    setFocusedTask(task);
    setSuppressDetail(true);
  }, [setFocusedTask]);
  // Nonce that increments on every focus action — forces re-scroll even for same task
  const [focusNonce, setFocusNonce] = useState(0);
  // Locate scope for the current focus action. 'pinned' = only scroll/expand the
  // Pinned region (tier quick-adds — the new card is already visible in its tier);
  // 'all' additionally switches the TASKS project tab to the task's project.
  // Tier quick-adds routed to the capture project used to switch the tab to e.g.
  // "Personal", filtering the whole task list down to 1 — read as "all my tasks
  // disappeared". 'locate' is 'all' asked from OUTSIDE the task panel (a session
  // panel's Locate, a chat or scratchpad task link), which also picks the panel's view.
  const [focusScope, setFocusScope] = useState<'all' | 'pinned' | 'locate' | 'created'>('all');
  // Which task + session the Ask Walnut slot is showing. The slot owns the
  // selection; MainPage only mirrors it, because the context inspector has to
  // describe the session actually on screen.
  const [askSlotSelection, setAskSlotSelection] = useState<{ taskId: string | null; sessionId: string | null }>(
    { taskId: null, sessionId: null },
  );
  // Context inspector, pointed at the selected Ask Walnut session (the legacy
  // agentId/conversationId form stays on the route for other callers).
  const inspector = useContextInspector(undefined, undefined, askSlotSelection.sessionId ?? undefined);
  // Whether the slot's conversation has anything to read, as the slot last reported it (it says
  // nothing while it loads): an empty one keeps the smaller share beside the columns. A page load
  // starts from this browser's last answer, so the columns do not move once the slot has loaded.
  const [askSlotHasContent, setAskSlotHasContent] = useState(() => readAskSlotHasContent(localStorage));
  const handleAskSlotContent = useLeanCallback((has: boolean) => setAskSlotHasContent(has), []);

  // Chat panel visibility: toggle via the Focus Dock "Walnut" cell or the Sidebar
  // "Ask Walnut" toggle. Hidden until the user opens it.
  const [chatVisible, setChatVisible] = useState<boolean>(
    () => readHomeChatVisible(localStorage)
  );
  // Ref mirror for the []-dep handlers (openDraftColumn, the dock toggle).
  const chatVisibleRef = useRef(chatVisible);
  chatVisibleRef.current = chatVisible;
  // The draft column that BORROWED the main chat's spot: a "+" while the chat is
  // open hides the chat for the draft's lifetime (the draft takes its place)
  // instead of stacking a column beside it. The borrow ends with the draft:
  // every draft exit funnels through forgetDraft, which gives the chat back on a
  // ✕ close iff this ref names that draft, and leaves it closed on a launch (the
  // new session is what the user asked to see). EXPLICITLY re-opening the chat (sidebar/dock
  // toggle) while borrowed CANCELS the borrow: the user clearly wants both, so
  // the draft demotes to a plain extra column and closing it later must not
  // touch the chat again.
  const chatBorrowedByDraftRef = useRef<string | null>(null);

  // Todo panel visibility — toggle via Sidebar toggle button
  const [todoVisible, setTodoVisible] = useState<boolean>(
    () => localStorage.getItem(LS_TODO_VISIBLE_KEY) !== 'false'
  );
  // On a phone the task panel IS the home screen (the chat and every column open
  // over it full screen), so it shows whatever the synced desktop flag says: a
  // panel hidden on the desktop used to leave the phone an empty page.
  const phoneLayout = usePhoneLayout();

  // Routines panel visibility — hidden by default, toggle via Sidebar
  const [routinesVisible, setRoutinesVisible] = useState<boolean>(
    () => localStorage.getItem(LS_ROUTINES_VISIBLE_KEY) === 'true'
  );

  // Calendar day-agenda panel — hidden by default, toggle via Sidebar
  const [calendarVisible, setCalendarVisible] = useState<boolean>(
    () => localStorage.getItem(LS_CALENDAR_VISIBLE_KEY) === 'true'
  );

  // The scratchpad, beside the agenda in the same column: hidden by default, toggled from the Sidebar
  const [scratchpadVisible, setScratchpadVisible] = useState<boolean>(
    () => localStorage.getItem(LS_SCRATCHPAD_VISIBLE_KEY) === 'true'
  );

  // Closing a companion pane hands focus back to the rail toggle that opens it.
  const closeCompanionPane = useLeanCallback((setVisible: (visible: boolean) => void, toggle: string) => {
    setVisible(false);
    requestAnimationFrame(() => {
      const opener = document.querySelector<HTMLButtonElement>(`[data-testid="${toggle}"]`);
      if (opener?.getClientRects().length) opener.focus();
      else document.querySelector<HTMLButtonElement>('.app-task-panel-toggle')?.focus();
    });
  }, []);
  const closeCompanion = useLeanCallback(() => closeCompanionPane(setCalendarVisible, 'sidebar-toggle-calendar'), [closeCompanionPane]);
  const closeScratchpad = useLeanCallback(() => closeCompanionPane(setScratchpadVisible, 'sidebar-toggle-scratchpad'), [closeCompanionPane]);

  // New-session drafts whose composer still holds words come back in their
  // slots (draft-column-persist.ts); read once, before either list's first render.
  const [restoredDrafts] = useState(() => restoreDraftColumns((id) => ({
    id, cwd: '', host: null, openedCwd: '', openedHost: null, meta: freshLauncherMeta(),
  })).map(withHomeFolder));
  // Columns that came back from the saved layout or the address rather than a click: one
  // whose session is gone closes itself (handleRestoredGone) instead of a "Session not found"
  // card; a reset Demo or a deleted session left it there, not the user (D05).
  const restoredColumnIdsRef = useRef(new Set<string>());
  // Session columns state — up to 2 sessions displayed side by side
  // The saved strip is every window's (the last one to write it wins), so this window's own columns are the ones its
  // address names, from the first frame: applied only with the tasks (below), a reload showed another window's task
  // for the seconds they took to load.
  const savedStripRef = useRef<SessionSlot[]>([]);
  const [sessionColumns, setSessionColumnsState] = useState<SessionSlot[]>(() => {
    const saved = loadSessionColumns();
    savedStripRef.current = saved;
    markRestored(restoredColumnIdsRef.current, saved.map((s) => s.id));
    const named = addressSessionIds();
    return restoredDrafts.reduce((cols, d) => forceAddSessionColumn(cols, d.id), named.length ? mergeUrlColumns(named, saved) : saved);
  });
  // Every strip set here keeps one React key per column, never two alike (settleColumnKeys).
  // With the experiment stable_chat_scrollers on, a column also keeps its key whatever wrote the
  // strip, and the column a session left is taken by the one that came in at its place
  // (keepColumnKeys), so the chat's scroll box in it stays.
  const setSessionColumns: Dispatch<SetStateAction<SessionSlot[]>> = useLeanCallback((next: SetStateAction<SessionSlot[]>) => {
    setSessionColumnsState(prev => {
      const strip = typeof next === 'function' ? next(prev) : next;
      if (strip === prev) return prev;
      return settleColumnKeys(keptChatRef.current ? keepColumnKeys(prev, strip) : strip);
    });
  }, []);

  // ── The taskbar (pages/sessionTaskbarStore.ts, drawn by the app shell on every page) ──
  // Its chips are only the sessions the user minimized (handleMinimizeSession, the one
  // writer of minimizedIdsRef here, or a Minimize on any other panel); any other real
  // session that leaves the strip (×, a sixth open, a lower panel count) goes to its
  // Recent end, except a minimized one opened back: pushed out, it returns to the chips,
  // and only a close (noteUserClose) sends it to Recent. A desktop strip only: the phone's
  // one-at-a-time strip has no taskbar.
  const minimizedIdsRef = useRef(new Set<string>());
  // Columns the user closed (×, a completed task's close, a restored one that was gone), read
  // only by the regrow below. Written only by noteUserClose.
  const closedColumnIdsRef = useRef(new Set<string>());
  /** The user closed this column: it never comes back by a widen (pendingRegrow), and a
   *  minimized session loses its mark (it goes to Recent, not back to the chips). Every user
   *  close of a real column on this strip goes through here (tests/web/session-taskbar-minimized-mark.test.ts). */
  const noteUserClose = useLeanCallback((sessionId: string) => {
    closedColumnIdsRef.current.add(sessionId);
    forgetMinimized(sessionId);
  }, []);
  // The columns the last capacity shrink closed, for the regrow (regrowColumns). One the user
  // closed or minimized since, or that came back on the strip some other way, is the user's
  // again, and never comes back by a widen (pendingRegrow).
  const resizeClosedRef = useRef<SessionSlot[]>([]);
  const stripBeforeRef = useRef(sessionColumns);
  useEffect(() => {
    const before = stripBeforeRef.current;
    stripBeforeRef.current = sessionColumns;
    const minimized = minimizedIdsRef.current;
    minimizedIdsRef.current = new Set();
    const closed = closedColumnIdsRef.current;
    closedColumnIdsRef.current = new Set();
    // Before the phone return: the phone strip has no taskbar, but its closes count the same.
    resizeClosedRef.current = pendingRegrow(resizeClosedRef.current, sessionColumns, new Set([...closed, ...minimized]));
    if (before === sessionColumns || phoneLayout) return;
    applyStripChange(before, sessionColumns, minimized);
  }, [sessionColumns, phoneLayout]);
  // A chip or Recent session the bar's x closed is the user's close too: a widen never brings it back.
  useEffect(() => onTaskbarClose((sessionId) => {
    resizeClosedRef.current = pendingRegrow(resizeClosedRef.current, [], new Set([sessionId]));
  }), []);
  const handleMinimizeSession = useLeanCallback((sessionId: string) => {
    minimizedIdsRef.current.add(sessionId);
    setSessionColumns(prev => removeSessionColumn(prev, sessionId));
  }, []);
  // A Minimize on a panel elsewhere (the Org page, the Ask slot) of a session this strip
  // also shows: the column leaves the strip, as its own Minimize would take it.
  useEffect(() => onMinimizeToTaskbar((sessionId) => {
    if (phoneLayout) return;
    if (sessionColumnsRef.current.some(c => c.id === sessionId)) handleMinimizeSession(sessionId);
  }), [phoneLayout, handleMinimizeSession]);

  // Triage panel state — shares the first column slot with sessions
  const [triagePanelOpen, setTriagePanelOpen] = useState(false);
  // Home never draws nothing (home-panel-flags.ts): with nothing else open, the task panel shows.
  const todoShown = homeTaskPanelShown(todoVisible, phoneLayout, {
    chat: chatVisible, columns: sessionColumns.length, triage: triagePanelOpen,
    calendar: calendarVisible, scratchpad: scratchpadVisible, routines: routinesVisible,
  });
  // Drawn on an empty Home, the panel keeps its flag: hidden stays hidden, so the next column
  // opened takes its place again (home-panel-flags.ts, TASK_PANEL_ASKS).
  const todoShownRef = useCommittedRef(todoShown);
  // THE one place the task panel opens besides its own toggle: the person asked for something
  // that lives in it. A phone always draws the panel, so it never writes the flag its other
  // windows adopt.
  const showTaskPanel = useLeanCallback((_ask: TaskPanelAsk) => {
    if (!phoneLayout) setTodoVisible(true);
  }, [phoneLayout]);

  // ── Draft session columns ("+" → an empty column, zero network) ──
  // The DraftColumn rows are the ONLY home of a draft's cwd/host/project/meta;
  // sessionColumns just carries the `draft:` id that keys the strip slot. Both
  // must be mutated together (open / close / Start).
  const [draftColumns, setDraftColumns] = useState<DraftColumn[]>(() => restoredDrafts);
  // Each live draft's row is kept beside its words; a closed or started draft's row goes.
  const keptDraftRowsRef = useRef(new Set(restoredDrafts.map(d => d.id)));
  useEffect(() => { saveDraftColumns(draftColumns, keptDraftRowsRef.current); }, [draftColumns]);
  // The experiment turned off: a draft standing on a project's source goes back to its own folder,
  // so the folder row it shows again is never the source's checkout.
  useEffect(() => {
    if (projectFirstOn) return;
    setDraftColumns(prev => mapDrafts(prev, (d) => settleProjectStart(d, d, { active: false, source: null })));
  }, [projectFirstOn]);
  // Ref mirror so handlers can read the current drafts synchronously without
  // being re-created on every draft edit (same pattern as sessionColumnsRef).
  const draftColumnsRef = useRef(draftColumns);
  // A Start the host refused (409): the draft came back, and its bar says why.
  const [draftGateErrors, setDraftGateErrors] = useState<Record<string, DraftGateError>>({});
  const [draftRestoreImages, setDraftRestoreImages] = useState<Record<string, ImageAttachment[]>>({});
  const clearDraftGateError = useLeanCallback((draftId: string) => {
    setDraftGateErrors(prev => {
      if (!(draftId in prev)) return prev;
      const next = { ...prev };
      delete next[draftId];
      return next;
    });
  }, []);
  draftColumnsRef.current = draftColumns;
  // Monotonic suffix: two "+" clicks inside the same millisecond would otherwise
  // mint the SAME id, and forceAddSessionColumn would treat the second as "move
  // the existing column" — one visible column for two drafts.
  const draftSeqRef = useRef(0);
  // Tasks with a ▶ Start launch currently in flight (see handleStartSessionForTask).
  const startingTaskIdsRef = useRef(new Set<string>());
  // Which draft should take the caret. A bump (new id, or the same id again via
  // the anti-spam valve) re-runs DraftSessionPanel's focus effect.
  const [focusDraftId, setFocusDraftId] = useState<string | null>(null);
  const draftById = useMemo(() => new Map(draftColumns.map(d => [d.id, d])), [draftColumns]);
  // Stable handle for the mount-time window listeners below (they run with `[]`
  // deps and must not capture the first render's callback).
  const openDraftColumnRef = useRef<(seed?: DraftSeed) => string>(() => '');
  // Same reason as above: the mount-time `session-launcher:open` listener needs the
  // project-seeded route (a /tasks group header "+" arrives through that event).
  const openLauncherForProjectRef = useRef<(project: string) => void>(() => {});

  const sessionOpenersRef = useRef(new Map<string, HTMLElement>());
  const pendingSessionFocusRef = useRef<{
    opener?: HTMLElement;
    taskId?: string;
  } | null>(null);
  // auto-animate attaches to the sessions container and slides a reordered column
  // with the FLIP technique — same feel as a drag-drop settle, without the jank of
  // View Transitions snapshotting live chat content at the wrong scale. A column that
  // opens or closes does not move at all (columnMotion: the New task draft is whole in
  // its first frame).
  const [sessionsAreaAutoAnimateRef, setSessionsAreaAnimate] = useAutoAnimate<HTMLDivElement>(columnMotion);

  // Active project tab — mirrors TodoPanel's tab for URL sync (may be a tab
  // sentinel: INBOX_TAB). Initialized from the SAME localStorage key
  // TodoPanel writes, imported rather than re-spelled: this used to read
  // 'open-walnut-todo-active-tab' while TodoPanel wrote 'walnut-todo-active-tab',
  // so the initial URL never reflected the restored tab.
  const [activeProject, setActiveProject] = useState<string | undefined>(() => {
    try { return localStorage.getItem(LS_TAB_KEY) ?? undefined; } catch { return undefined; }
  });
  // String[] projection for URL sync (doesn't need lock state — URL carries ids only).
  const sessionColumnIds = useMemo(() => sessionColumns.map(c => c.id), [sessionColumns]);
  const needsFirstSetup = firstUseNeedsSetup(tasks, completedHidden, health, loading || healthLoading);
  // The welcome card (FirstUseSetup) leads the Ask slot while setup is needed. With the slot closed
  // (the rail's Ask Walnut toggle, the slot's ×) it stays on Home at the top of the task panel
  // (home-first-use-card.ts): closing the slot used to take the card away and leave an empty page
  // (2026-11-11 review, F4). Host and Claude Code alerts are never cards on the page: they are
  // notifications (the bell panel's problem rows and a top toast, HostProblemToasts), so no chat,
  // session or task column carries one. It must not cover the quick chat panel, so it is unified
  // into the notification bar as a regular notification (decided 2026-11-16).
  // Its × (useFirstUseCard) makes it no card at all, in either place, until the setup step changes.
  const { place: welcomeIn, close: closeWelcome } = useFirstUseCard(needsFirstSetup, chatVisible, todoShown, health, loading || healthLoading);
  const tasksBanner = useMemo(() => (
    <>
      {todoShown && <FoundHostPrompts />}
      {welcomeIn === 'tasks' && <div className="first-use-in-tasks" data-testid="first-use-in-tasks"><FirstUseSetup health={health} loading={healthLoading} onClose={closeWelcome} /></div>}
    </>
  ), [todoShown, welcomeIn, health, healthLoading, closeWelcome]);
  // "The current session" (stores/active-session.ts) must stay inside the open
  // strip: a closed column stops being the target, an empty strip has none.
  useEffect(() => { reconcileActiveSession(sessionColumnIds); }, [sessionColumnIds]);
  const urlSync = useUrlSync({
    focusedTaskId: focusedTask?.id,
    sessionColumns: sessionColumnIds,
    activeProject,
    visible,
  });

  const triageOpenRef = useRef(triagePanelOpen);
  triageOpenRef.current = triagePanelOpen;
  // Task ID for filtered triage panel (null = show all)
  const [triageTaskId, setTriageTaskId] = useState<string | null>(null);

  // Measure session area container width for auto mode (ResizeObserver)
  const contentRowRef = useRef<HTMLDivElement>(null);
  const [sessionAreaWidth, setSessionAreaWidth] = useState(0);
  useEffect(() => {
    const el = contentRowRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setSessionAreaWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Session panel mode (1 / 2 / auto) — controls how many sessions shown side by side
  const { mode: panelMode, setMode: setPanelMode, effectiveMaxPanels, loaded: panelModeLoaded } = useSessionPanelMode(sessionAreaWidth);
  const maxPanelsRef = useRef(effectiveMaxPanels);
  maxPanelsRef.current = effectiveMaxPanels;
  const panelModeRef = useRef(panelMode);
  panelModeRef.current = panelMode;
  const panelModeLoadedRef = useRef(panelModeLoaded);
  panelModeLoadedRef.current = panelModeLoaded;

  // How many columns are placeholders (`draft:`/`pending:`) right now. Only used
  // to RE-KEY the eviction effect below — see the license note there.
  const placeholderCount = useMemo(
    () => sessionColumns.reduce((n, s) => n + (isPlaceholderColumnId(s.id) ? 1 : 0), 0),
    [sessionColumns],
  );

  // Auto-evict excess session columns when effectiveMaxPanels shrinks (e.g. auto mode + window resize).
  // Gated on `panelModeLoaded`: until the config fetch settles the hook reports the
  // '2' DEFAULT, and evicting on that would silently drop a 3rd restored column
  // (saved layout/deep link) before the user's real '3' arrives — eviction is
  // one-way, so the column never comes back.
  //
  // OVERFLOW LICENSE: "+" inserts unconditionally (forceAddSessionColumn), and
  // placeholders are EXTRA in trimUnlockedToMax — they neither count toward max
  // nor get evicted, so the strip legitimately sits above max while a
  // draft/pending column is open and the REAL columns behave exactly as if it
  // weren't there (a draft never competes with them for a slot). `placeholderCount` in
  // the deps is what makes the license SELF-EXPIRING: draft→pending keeps the
  // count (still free), while pending→real converts the free column into a
  // budget-counting one — this re-run is the trim that resolves the overflow.
  // Count, not the array: a mere reorder/lock toggle must not re-fire an
  // eviction.
  //
  // The RISING edge is still skipped: with placeholders outside the budget the
  // trim would be a no-op there anyway, but skipping keeps a simultaneous
  // real-overflow race from evicting on the exact commit the user pressed "+".
  //
  // The FALLING edge (a placeholder became real, or a draft closed) is an OPEN
  // (`settleOpenedColumns`): the lock grant applies and the count follows, exactly
  // as for a pill click, and it never drops the session that just became real
  // (2026-11-03: with every panel pinned, a task started from a draft lost its own
  // column). Like addSessionColumn it evicts AT MOST ONE column: the floor is the
  // strip of the previous commit. A strip can sit over budget since an unlock
  // (unlocking closes nothing), and a Start from a draft there must cost one panel
  // for the one it adds, never two. A capacity change (count, resize, config
  // settling) still trims all the way to the budget.
  const trimGuardRef = useRef({ placeholders: placeholderCount, max: effectiveMaxPanels, loaded: panelModeLoaded });
  const prevColumnsRef = useRef(sessionColumns);
  useEffect(() => {
    const prev = trimGuardRef.current;
    trimGuardRef.current = { placeholders: placeholderCount, max: effectiveMaxPanels, loaded: panelModeLoaded };
    if (!panelModeLoaded) return;
    // A placeholder appeared and nothing else changed → license granted, hands off.
    // (A simultaneous max change still trims: that's a real capacity shrink.)
    if (placeholderCount > prev.placeholders && effectiveMaxPanels === prev.max) return;
    const licenseExpiry = placeholderCount < prev.placeholders && effectiveMaxPanels === prev.max && prev.loaded;
    if (licenseExpiry) {
      const before = prevColumnsRef.current;
      const settled = settleOpenedColumns(sessionColumns, before, triageOpenRef.current, effectiveMaxPanels);
      setSessionColumns(prev2 => settleOpenedColumns(prev2, before, triageOpenRef.current, effectiveMaxPanels));
      followGrownStrip(realColumnCount(before), realColumnCount(settled));
      return;
    }
    // A capacity change only: what a shrink closed comes back when the room does (regrowColumns).
    const capacityMoved = prev.loaded && effectiveMaxPanels !== prev.max;
    const max = triageOpenRef.current ? effectiveMaxPanels - 1 : effectiveMaxPanels;
    if (capacityMoved && effectiveMaxPanels < prev.max) {
      const trimmed = trimUnlockedToMax(sessionColumns, max);
      const gone = sessionColumns.filter(c => isRealSessionColumn(c.id) && !trimmed.includes(c));
      resizeClosedRef.current = [...gone, ...resizeClosedRef.current.filter(c => !gone.some(g => g.id === c.id))];
    }
    // A close not yet seen by the strip effect (its column was off the strip) counts too.
    const back = capacityMoved && effectiveMaxPanels > prev.max
      ? pendingRegrow(resizeClosedRef.current, sessionColumns, closedColumnIdsRef.current) : [];
    setSessionColumns(prev2 => {
      // The bare count: the strip is the setting (a grant writes the setting at
      // once, see followGrownStrip), and a lowered count takes the free column
      // even when every other panel is pinned. Pins themselves are never cut.
      const trimmed = trimUnlockedToMax(prev2, max);
      return back.length ? regrowColumns(trimmed, back, max) : trimmed;
    });
    if (back.length) resizeClosedRef.current = [];
  // Keyed on the count, not the array (see above); followGrownStrip reads refs only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveMaxPanels, panelModeLoaded, placeholderCount]);
  // After the trim effect (declaration order), every commit: the strip it reads
  // next time is the one from BEFORE the commit that fires it.
  useEffect(() => { prevColumnsRef.current = sessionColumns; });

  // Session finder — search existing sessions by title/task/cwd/host and open
  // one as a column. Toggled by ⌘⇧O.
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  // Where a repair runs (repair-target.ts): Walnut's own source, or on an npm
  // install the clone a first repair makes. null = no repair possible here (cloud
  // replica, no git), and then every Fix Walnut entry hides. Fetched
  // once; the API layer shares the answer for the page lifetime.
  const [selfRepairInfo, setSelfRepairInfo] = useState<SelfRepairInfo | null>(null);
  useEffect(() => { void fetchSelfRepair().then(setSelfRepairInfo); }, []);
  const walnutRepairTarget = useMemo(() => deriveRepairTarget(selfRepairInfo), [selfRepairInfo]);
  // Warm the working-dirs module cache ONCE, so that by the time a draft column
  // opens, its recent-folder chips and its per-directory launch memory can be read
  // SYNCHRONOUSLY (peekWorkingDirs) — the draft-OPEN path itself is contractually
  // network-free, so a cold cache there means "no chips", never "fetch now".
  //
  // Fired on mount rather than on a timer, deliberately: it must land inside the
  // page's initial load window. A deferred fetch could otherwise be issued
  // moments AFTER load settles — i.e. exactly while a user (or the zero-network
  // acceptance spec) is watching the "+" click, where a working-dirs request is
  // indistinguishable from the draft path fetching. This is one small GET, not the
  // per-host SSH fan-out that `prewarmWorkingDirs` still keeps behind a real open.
  // Fire-and-forget; the API layer dedupes and caches for the page lifetime.
  useEffect(() => { void fetchWorkingDirs().catch(() => { /* offline → chips stay hidden */ }); }, []);
  // The agent list the Ask Walnut slot draws its asks from, warmed the same way: a chat opened
  // later shows its asks in its first frame instead of "Loading your asks…" (2026-11-04).
  useEffect(() => { void loadAgents(); }, []);
  // The session finder's recent list, the same way: its first open is whole in its first frame.
  useEffect(() => { warmSessionSearch(); }, []);

  // One task out of its group: one function for the whole life of the page (the task list is memo'd).
  const ungroupTask = useLeanCallback((taskId: string) => ungroupTasks([taskId]), [ungroupTasks]);

  // Set of session IDs currently open in columns — for active pill indicators
  // Same members, same object (useSameSet): the task list behind it is memo'd on it.
  const openSessionIdSet = useSameSet(useMemo(() => new Set(sessionColumns.map(c => c.id)), [sessionColumns]));

  // Reverse map: task IDs whose session is currently open on the home page, so the
  // Pinned/Recent cards can highlight them. A task may own several session IDs
  // (plan/exec/legacy/array) — highlight if ANY of them is an open column.
  const openSessionTaskIds = useSameSet(useMemo(() => {
    const ids = new Set<string>();
    if (openSessionIdSet.size === 0) return ids;
    const open = (s: string) => openSessionIdSet.has(s);
    for (const t of tasks) if (taskHasSession(t, open)) ids.add(t.id);
    return ids;
  }, [tasks, openSessionIdSet]));

  // Task lookup map for resolving task IDs to names in tool call UI
  const taskMap = useMemo(() => new Map(tasks.map(t => [t.id, t])), [tasks]);
  // Ref for taskMap — allows callbacks to read the latest without re-creating
  const taskMapRef = useCommittedRef(taskMap);

  // Resizable panels
  // A drag's px are a share of the window less the rail, the room todoPanelWidth sizes it in.
  const todoPanel = useResizablePanel('open-walnut-todo-width', 25, 'left', { basis: todoPanelBasis });
  // Nothing open beside the task panel (only the empty pane): the panel takes the room first, with
  // a width of its own for this layout, so a drag here never moves the width beside a session.
  const homeRowEmpty = !phoneLayout && !chatVisible && sessionColumns.length === 0 && !triagePanelOpen;
  const todoAloneLayout = homeRowEmpty && !calendarVisible && !scratchpadVisible;
  const todoAlone = useResizablePanel('open-walnut-todo-width-alone', 50, 'left', {
    basis: todoPanelBasis,
    // A drag starts from the width that shows (the grown one), never from the stored default.
    measure: () => {
      const el = todoAlone.panelRef.current;
      return el ? (el.getBoundingClientRect().width / todoPanelBasis()) * 100 : null;
    },
  });
  const todoResize = todoAloneLayout ? todoAlone : todoPanel;
  const todoWidth = todoAloneLayout
    ? todoPanelAloneWidth(todoAlone.dragged ? todoAlone.pct : null, todoPanel.pct)
    : todoPanelWidth(todoPanel.pct);
  // The collapsed panel's endless animations held: it is drawn at no width (utils/hidden-motion.ts).
  useMotionHeld(todoPanel.panelRef, !todoShown);
  // Both widths' hooks hold the panel (their drags mark it resizing, and the alone one measures it).
  const todoPanelCombinedRef = useLeanCallback((el: HTMLDivElement | null) => {
    (todoPanel.panelRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
    (todoAlone.panelRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
  }, [todoPanel.panelRef, todoAlone.panelRef]);
  // The session area's width is derived (sessionAreaShown below); a drag starts from what shows.
  const sessionAreaShownRef = useRef<number | null>(null);
  // Its `${pct}%` is a share of the content row beside the task panel (basis 'parent'), not the window.
  const sessionPanel = useResizablePanel('walnut-session-panel-width-v2', 35, 'right', { measure: () => sessionAreaShownRef.current, basis: 'parent' });

  // Merge sessionPanel.panelRef (for width resize observer) with auto-animate's
  // callback ref on the sessions container. Must be stable — a new function
  // identity on every render would remount the container and wipe animations,
  // and in React 18 a changing ref callback re-runs with null then the element,
  // which has caused infinite loops in the past.
  const sessionsAreaCombinedRef = useLeanCallback((el: HTMLDivElement | null) => {
    (sessionPanel.panelRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
    sessionsAreaAutoAnimateRef(el);
  }, [sessionPanel.panelRef, sessionsAreaAutoAnimateRef]);
  // Off its route the strip animates nothing and tracks no column's place: a disabled parent reads
  // nothing (web/patches, auto-animate), and its reads behind the page in front each laid out the
  // whole page while that page drew (on a heavy page that forced layout dominates a Home to Org
  // switch, app-responsiveness-budget.spec.ts). Back on Home it reads them again.
  // A hold (holdStripAnimation) ends by turning it on: Home shown during one leaves that to it.
  const shownRef = useCommittedRef(visible);
  const holdingRef = useRef(false);
  const setStripAnimate = useLeanCallback((on: boolean) => {
    holdingRef.current = !on;
    setSessionsAreaAnimate(on && shownRef.current);
  }, [setSessionsAreaAnimate, shownRef]);
  useEffect(() => {
    if (visible && holdingRef.current) return;
    setSessionsAreaAnimate(visible);
  }, [visible, setSessionsAreaAnimate]);
  const holdSessionsAreaAnimation = useLeanCallback(() => {
    holdStripAnimation(setStripAnimate, sessionPanel.panelRef.current as HTMLElement | null);
  }, [setStripAnimate, sessionPanel.panelRef]);

  // Column widths: one WEIGHT per column, summing to 100. This replaced a single
  // `colSplitPct` scalar (col 0 = pct%, "the rest" = 100-pct% each) that only made
  // sense for exactly 2 columns — with 3 it handed every non-first column the same
  // remainder and the strip summed past 100%. See ./columnSizing.ts.
  const [colWeights, setColWeights] = useState<number[]>(() => loadColWeights(1, localStorage));
  const colWeightsRef = useRef(colWeights);
  colWeightsRef.current = colWeights;

  // Column split drag. Persists on release only — it used to write localStorage
  // from a `useEffect` keyed on the per-frame value, i.e. a synchronous disk write
  // on every mousemove. Pointer capture (useDragGesture) keeps the drag alive when
  // the cursor crosses a session column's HTML-preview iframe.
  //
  // ONE gesture instance serves every divider (hooks can't be called in a loop):
  // the handle records which boundary it is into `dragBoundaryRef` on pointerdown,
  // before delegating. Deltas are applied to the weights captured at grab time, so
  // a drag is never a running sum of per-frame deltas.
  const dragBoundaryRef = useRef(0);
  const colSplitStartRef = useRef<{ weights: number[]; width: number }>({ weights: [], width: 1 });
  const { onPointerDown: colSplitPointerDown } = useDragGesture({
    cursor: 'col-resize',
    onStart: () => {
      const el = sessionPanel.panelRef.current;
      colSplitStartRef.current = {
        weights: colWeightsRef.current,
        // The content box: the columns' shares and their CSS floor are of it, not of the border.
        width: el?.clientWidth || el?.getBoundingClientRect().width || 1,
      };
      el?.classList.add('resizing');
    },
    onMove: ({ dx }) => {
      const { weights, width } = colSplitStartRef.current;
      // Held at the width CSS draws a column at least: under it the flexbox moves every other column.
      colWeightsRef.current = resizeAtBoundary(weights, dragBoundaryRef.current, (dx / width) * 100, dragFloorPct(weights.length, width));
      setColWeights(colWeightsRef.current);
    },
    onEnd: () => {
      sessionPanel.panelRef.current?.classList.remove('resizing');
      saveColWeights(colWeightsRef.current, localStorage);
    },
  });
  const colSplitHandleProps = useLeanCallback((boundary: number) => ({
    onPointerDown: (e: React.PointerEvent) => {
      dragBoundaryRef.current = boundary;
      colSplitPointerDown(e);
    },
  }), [colSplitPointerDown]);

  // Every column open counts, a tabbed one too, so tabbed sessions still get their width.
  const colCount = sessionColumns.length + (triagePanelOpen ? 1 : 0);
  // The session area's width, from the layout as it is now (sessionAreaShownPct): the user's
  // dragged width as he left it, else the graduated width for these columns, capped beside the
  // Quick question slot. Nothing writes it, so every order of opening and a reload agree.
  // The share is sampled from the slot's answer only when the row itself changes (a column opens
  // or closes, Quick question is shown or hidden): a report that comes while the same columns stay
  // open (the slot's history loading, a passing state on a deep link, a switch inside the slot)
  // never moves them under the pointer (2026-11-23: the columns jumped 138 px once the history
  // loaded). The sample is what the next page load starts from.
  const shareKey = `${colCount}|${chatVisible}`;
  const [shareSample, setShareSample] = useState(() => ({ key: shareKey, has: askSlotHasContent }));
  if (shareSample.key !== shareKey) setShareSample({ key: shareKey, has: askSlotHasContent });
  useEffect(() => { writeAskSlotHasContent(localStorage, shareSample.has); }, [shareSample.has]);
  const askSlot: QuickQuestionSlot = !chatVisible || phoneLayout ? 'closed' : shareSample.has ? 'shown' : 'empty';
  const sessionAreaShown = sessionAreaShownPct(usersSessionWidth(sessionPanel), colCount, askSlot);
  sessionAreaShownRef.current = sessionAreaShown;
  // Every column keeps a floor; a short row takes the room from the session area's share, then
  // from the side bars (columnSizing.ts homeRowFloorVars). The numbers are set on each box whose
  // rule reads them (the row, Quick question, the session area, every column), never inherited
  // (globals.css "Floors"): inherited, a new column restyled every box of every chat.
  const homeRowFloor = homeRowFloorVars({
    columns: colCount, chatShown: askSlot !== 'closed', phone: phoneLayout,
    sideBars: (calendarVisible ? 1 : 0) + (scratchpadVisible ? 1 : 0), todoWidth: todoShown ? todoWidth : null,
  }) as React.CSSProperties | undefined;

  // Swap in the layout saved for THIS column count. Layouts are stored per count,
  // so opening a 3rd panel doesn't destroy the 2-column split the user tuned —
  // closing it restores the old one verbatim instead of leaving a stretched guess.
  useEffect(() => {
    setColWeights(prev => (prev.length === colCount ? prev : loadColWeights(colCount, localStorage)));
  }, [colCount]);

  // Weights ACTUALLY rendered. Derived rather than read straight from state so the
  // weight count can never disagree with the column count for even one frame — the
  // effect above lands a tick later, and a mismatch would size N columns with N∓1
  // weights. Cheap: the common in-sync path returns the state array untouched.
  const renderWeights = useMemo(
    () => (colWeights.length === colCount ? colWeights : loadColWeights(colCount, localStorage)),
    [colWeights, colCount],
  );

  // On phones only ONE column is displayed (`.is-mobile-active`; every sibling is parked): the
  // one opened last, whatever its place on the strip (phone-shown-column.ts).
  const phoneShown = usePhoneShownColumn(sessionColumns, phoneSessionBefore);
  const mobileActiveIdx = phoneShown.index;
  // The columns keep their order in the document and stand where layout puts them (flex `order`,
  // sessionColumns.ts columnDomOrder): a change of sides moves no element, so no scroll box in a
  // column ever leaves the document and starts at its top again. With no child changed there is
  // nothing for auto-animate to play, so the slide of a change of sides is played here.
  const shownColumnKeys = sessionColumns.map(columnKey);
  const columnDomRef = useRef<readonly string[]>([]);
  const columnDom = columnDomOrder(columnDomRef.current, shownColumnKeys);
  const shownColumnKeysRef = useRef<readonly string[]>(shownColumnKeys);
  useLayoutEffect(() => {
    columnDomRef.current = columnDom;
    const from = reorderOf(shownColumnKeysRef.current, shownColumnKeys);
    shownColumnKeysRef.current = shownColumnKeys;
    if (!from || phoneLayout || !shownRef.current || holdingRef.current || prefersReducedMotion()) return;
    slideReorderedColumns(sessionColumns.map((c) => columnElement(c.id)), from);
  });

  // Drop the focus when the task leaves the list (deleted elsewhere). Keeping the
  // row itself in sync is no longer this effect's job — `focusedTask` reads the
  // store, so there is nothing to mirror.
  useEffect(() => {
    if (!selectedTask) return;
    if (!tasks.some((t) => t.id === selectedTask.id)) setFocusedTask(null);
  }, [tasks, selectedTask, setFocusedTask]);

  // Restore state once tasks have loaded — URL params take priority over the saved layout.
  // Also handles popstate events (browser back/forward) that arrive after initial load.
  // Asked only while an address names a task: the list's read flag draws nothing otherwise.
  const tasksRefreshing = useTasksRefreshing(!!urlSync.pending);
  const restoredTaskRef = useRef(false);
  useEffect(() => {
    // Apply URL pending state (initial load or popstate)
    if (urlSync.pending) {
      const p = urlSync.pending;
      const task = p.taskId ? tasks.find(t => t.id === p.taskId) : undefined;
      if (p.taskId && !task && (loading || tasksRefreshing || tasksError)) {
        // A transient list failure is not evidence that the deep-linked task is
        // gone. Keep both pending state and the browser URL for the retry.
        return;
      }

      restoredTaskRef.current = true;
      if (p.taskId && task) {
        // A load brings the focus back without the detail; Back/Forward is the user's own
        // step back to where the detail was open (a Time page's Back, say), and reopens it.
        if (p.fromLoad) restoreFocus(task);
        else setFocusedTask(task);
      }
      if (p.sessionIds.length > 0) {
        // URL carries ids only: locks come from the saved strip, and a pin the URL does
        // not name stays open (a deep link or Back never closes a locked column).
        // Same rationale as the visibility restore below: don't truncate a deep
        // link against the pre-config default panel count.
        // A load's strip as it was kept: this page has written its own over it since.
        const saved = p.fromLoad ? savedStripRef.current : loadSessionColumns();
        const cols = mergeUrlColumns(p.sessionIds, saved);
        // A reload's address repeats the saved strip: those columns are restores. An id only the
        // address names is a link someone opened, which keeps the "Session not found" card, and so
        // does every column of a Back/Forward: the user opened those in this page's life.
        if (p.fromLoad) markRestored(restoredColumnIdsRef.current, saved.map((s) => s.id));
        const fitted = panelModeLoadedRef.current ? fitRestoredColumns(cols, maxPanelsRef.current) : cols;
        // The URL never names a new-session draft: one kept with its words keeps its slot.
        setSessionColumns(prev => withDraftSlots(fitted, prev.filter(s => isDraftColumnId(s.id)).map(s => s.id)));
      }
      if (p.project !== null) setActiveProject(p.project);
      urlSync.clearPending();
      return;
    }

    // No URL params — fallback to the saved layout (once)
    if (loading || restoredTaskRef.current) return;
    restoredTaskRef.current = true;
    const savedTaskId = readString('homeFocusedTask');
    if (savedTaskId && !focusedTask) {
      const task = tasks.find((t) => t.id === savedTaskId);
      if (task) restoreFocus(task);
    }
  }, [loading, tasksRefreshing, tasksError, tasks, focusedTask, urlSync.pending, urlSync.clearPending, restoreFocus]);

  // Restore state from the saved layout when returning from another page.
  // This is a defensive safety net: if React state was somehow lost while hidden,
  // re-read the saved layout when becoming visible again.
  const prevVisibleRef = useRef(visible);
  useEffect(() => {
    const wasHidden = !prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!visible || !wasHidden) return;
    // Becoming visible — check if state needs restoration
    if (!focusedTask && tasks.length > 0) {
      const savedTaskId = readString('homeFocusedTask');
      if (savedTaskId) {
        const task = tasks.find((t) => t.id === savedTaskId);
        if (task) restoreFocus(task);
      }
    }
    if (sessionColumns.length === 0) {
      // Not marked restored: these are columns the user opened in this page's life, so a gone
      // one keeps its "Session not found" card (only the first load's columns close quietly).
      const restored = loadSessionColumns();
      // Truncate only once the real panel setting is known — see the eviction
      // effect. Restoring un-truncated is safe: that effect trims as soon as the
      // config settles, whereas truncating early loses a column permanently.
      const drafts = draftColumnsRef.current.map(d => d.id);
      if (restored.length > 0 || drafts.length > 0) {
        setSessionColumns(withDraftSlots(panelModeLoadedRef.current ? fitRestoredColumns(restored, maxPanelsRef.current) : restored, drafts));
      }
    }
    // visible/tasks/focusedTask/sessionColumns are intentional — this effect only fires
    // when the page becomes visible again, not on every sessionColumns tick.
  }, [visible, tasks, focusedTask, sessionColumns]);

  // Persist focusedTask.id
  // Guard: don't clear until restore has run, otherwise the initial null state
  // wipes the saved value before it can be read back.
  useEffect(() => {
    if (focusedTask?.id) writeLayoutField('homeFocusedTask', focusedTask.id);
    else if (restoredTaskRef.current) writeLayoutField('homeFocusedTask', null);
  }, [focusedTask?.id]);

  // Only real session ids are kept (draft:/pending: placeholders resolve to nothing
  // after a reload; writeColumns leaves them out).
  const [writeStrip] = useState(() => createStripWriter(COLUMNS_FIELD));
  useEffect(() => { writeStrip(sessionColumns); }, [sessionColumns, writeStrip]);

  // Persist chatVisible + broadcast to FocusDock / Sidebar
  useEffect(() => {
    // Persist the user's PREFERENCE, not the borrow: a draft hiding the chat is
    // transient (drafts don't survive a reload), so a reload must bring the chat
    // back rather than leave it hidden with no draft to give it back. The
    // broadcast stays the ACTUAL state so the sidebar/dock toggles read true.
    // The default is HIDDEN, so an explicit open stores 'true' (and survives a
    // reload) while a browser that never touched it keeps no key.
    persistPanelFlag(LS_CHAT_VISIBLE_KEY, chatBorrowedByDraftRef.current ? true : chatVisible, HOME_CHAT_VISIBLE_DEFAULT);
    window.dispatchEvent(new CustomEvent('main:chat-visible', { detail: { visible: chatVisible } }));
  }, [chatVisible]);

  // Persist todoVisible + broadcast to Sidebar
  useEffect(() => {
    persistPanelFlag(LS_TODO_VISIBLE_KEY, todoVisible, true);
    window.dispatchEvent(new CustomEvent('main:todo-visible', { detail: { visible: todoVisible } }));
  }, [todoVisible]);

  // Persist routinesVisible + broadcast to Sidebar
  useEffect(() => {
    persistPanelFlag(LS_ROUTINES_VISIBLE_KEY, routinesVisible, false);
    window.dispatchEvent(new CustomEvent('main:routines-visible', { detail: { visible: routinesVisible } }));
  }, [routinesVisible]);

  useEffect(() => {
    persistPanelFlag(LS_CALENDAR_VISIBLE_KEY, calendarVisible, false);
    window.dispatchEvent(new CustomEvent('main:calendar-visible', { detail: { visible: calendarVisible } }));
  }, [calendarVisible]);

  useEffect(() => {
    persistPanelFlag(LS_SCRATCHPAD_VISIBLE_KEY, scratchpadVisible, false);
    window.dispatchEvent(new CustomEvent('main:scratchpad-visible', { detail: { visible: scratchpadVisible } }));
  }, [scratchpadVisible]);

  // ── Listen for FocusDock events ──
  useEffect(() => {
    const handleDockTask = (e: Event) => {
      const { taskId, sessionId, scope } = (e as CustomEvent).detail as { taskId: string; sessionId?: string; scope?: 'all' | 'pinned' };
      const task = taskMapRef.current.get(taskId);
      // Nonce bump marks this as a user locate action — TodoPanel only
      // auto-expands collapsed sections for those (never on refresh restore).
      // In a hidden panel only the selection moves: no tab, fold or scroll in a list nobody sees.
      if (task) {
        recordTaskOpened(task.id);
        if (todoShownRef.current) { setFocusScope(scope ?? 'all'); setFocusNonce((n) => n + 1); }
        setFocusedTask(task);
      }
      if (sessionId) openSessionOrToast(sessionId);
    };
    const handleDockChat = () => {
      // Toggle main chat panel visibility. Turning it ON while a draft has
      // borrowed its spot is an EXPLICIT ask for both — cancel the borrow, so
      // closing that draft later leaves the chat where the user put it.
      const opening = !chatVisibleRef.current;
      if (opening) chatBorrowedByDraftRef.current = null;
      setChatVisible(prev => !prev);
    };
    // `/session` (src/commands/session.ts) — one verb "New": grow a draft column
    // instead of opening the chat-anchored picker. Via the ref because this
    // listener is installed once (`[]` deps) and must not capture a stale
    // callback. Note: the picker still exists for the fix-walnut / chat pill
    // flows; this entry just no longer routes through it.
    //
    // A `project` in the detail is the CROSS-PAGE project "+" (the /tasks group
    // header, via openDraftSessionOnHome): route it through the same handler the
    // home panel's header uses, so the folder-patching half of the seed comes along
    // instead of just the pill.
    const handleSessionLauncher = (e: Event) => {
      const project = (e as CustomEvent<{ project?: string } | undefined>).detail?.project;
      if (project) openLauncherForProjectRef.current(project);
      else openDraftColumnRef.current();
    };
    // The /task slash command. The draft column is the ONE place a task is
    // created (its "Save as task" is the no-session path).
    const handleTaskComposer = () => { openDraftColumnRef.current(); };
    // "Snooze until something happens" on a task with no session (utils/wait-until.ts): a draft
    // bound to the task, its composer started with the words, so the first
    // message starts the session whose AI sets the wait up.
    const handleWaitUntil = (e: Event) => {
      const task = (e as CustomEvent<{ task?: Task }>).detail?.task;
      if (!task) return;
      const place = taskStartPlace(task);
      const draftId = openDraftColumnRef.current({
        project: task.project || undefined,
        taskId: task.id, boundTaskTitle: task.title,
        ...(place.cwd ? { cwd: place.cwd, host: place.host, cwdPinned: true } : {}),
      });
      if (draftId) seedDraftComposer(draftId, waitUntilPrefix(), draftComposerKey(draftId));
    };
    // "New task" on a piece of content (utils/content-actions.ts): a fresh draft, its composer
    // started with the content's title and context. Nothing exists until the user sends it.
    const handleContentNewTask = (e: Event) => {
      const text = (e as CustomEvent<ContentNewTaskDetail>).detail?.text;
      if (!text) return;
      const draftId = openDraftColumnRef.current();
      if (draftId) seedDraftComposer(draftId, text, draftComposerKey(draftId));
    };
    const handleToggleTodo = (e: Event) => {
      if (document.activeElement?.closest('#home-task-navigation')) document.querySelector<HTMLButtonElement>('.app-task-panel-toggle')?.focus();
      // The panel's own Hide button says which way (`visible: false`): drawn on an empty Home
      // with its flag hidden, a plain toggle would turn the flag on. Nothing can say `true` here.
      const hide = (e as CustomEvent<{ visible?: boolean } | undefined>).detail?.visible === false;
      setTodoVisible(prev => !hide && !prev);
    };
    const handleToggleRoutines = () => setRoutinesVisible(prev => !prev);
    const handleToggleCalendar = () => setCalendarVisible(prev => !prev);
    const handleToggleScratchpad = () => setScratchpadVisible(prev => !prev);
    // openSessionOnHome (utils/open-session.ts) — deep links (e.g. notification
    // cards) open the session as a home-page column instead of /sessions.
    const handleOpenSession = (e: Event) => {
      const { sessionId, inPlaceOf, taskId, standingOnly } = (e as CustomEvent).detail as { sessionId?: string; inPlaceOf?: string; taskId?: string; standingOnly?: boolean };
      if (!sessionId) return;
      // A session that goes on from one on the strip has its column already: that column's own panel
      // goes on to it where it stands, with what is typed there, once its reader is ready
      // (EngineSwitch goOnTo). Which one it is: task-column.ts.
      if (inPlaceOf) {
        const at = standingColumn(sessionColumnsRef.current, taskId ? taskMapRef.current.get(taskId) : undefined, sessionId, inPlaceOf);
        if (at) {
          if (!standingOnly) phoneShown.opened(at.id);
          if (at.goesOn) window.dispatchEvent(new CustomEvent<SessionGoesOn>(SESSION_GOES_ON_EVENT, { detail: { from: at.id, to: sessionId } }));
          return;
        }
        if (standingOnly) return;
      }
      openSessionOrToast(sessionId);
    };
    window.addEventListener('dock:activate-task', handleDockTask);
    window.addEventListener('dock:activate-chat', handleDockChat);
    window.addEventListener('session-launcher:open', handleSessionLauncher);
    window.addEventListener('task-composer:open', handleTaskComposer);
    window.addEventListener(WAIT_UNTIL_EVENT, handleWaitUntil);
    window.addEventListener(CONTENT_NEW_TASK_EVENT, handleContentNewTask);
    window.addEventListener('sidebar:toggle-todo', handleToggleTodo);
    window.addEventListener('sidebar:toggle-routines', handleToggleRoutines);
    window.addEventListener('sidebar:toggle-calendar', handleToggleCalendar);
    window.addEventListener('sidebar:toggle-scratchpad', handleToggleScratchpad);
    window.addEventListener('main:open-session', handleOpenSession);
    // A project's settings pane lives in the task panel: show the panel (TodoPanel opens the pane).
    const offProjectSettings = onOpenProjectSettings(() => showTaskPanel('project-settings'));
    return () => {
      offProjectSettings();
      window.removeEventListener('dock:activate-task', handleDockTask);
      window.removeEventListener('dock:activate-chat', handleDockChat);
      window.removeEventListener('session-launcher:open', handleSessionLauncher);
      window.removeEventListener('task-composer:open', handleTaskComposer);
      window.removeEventListener(WAIT_UNTIL_EVENT, handleWaitUntil);
      window.removeEventListener(CONTENT_NEW_TASK_EVENT, handleContentNewTask);
      window.removeEventListener('sidebar:toggle-todo', handleToggleTodo);
      window.removeEventListener('sidebar:toggle-routines', handleToggleRoutines);
      window.removeEventListener('sidebar:toggle-calendar', handleToggleCalendar);
      window.removeEventListener('sidebar:toggle-scratchpad', handleToggleScratchpad);
      window.removeEventListener('main:open-session', handleOpenSession);
    };
  }, []);

  // Persist & restore todo panel scroll position (once after initial load), run by the panel's
  // FirstListAfterPaint after the commit that hands it its loaded list.
  const restoredScrollRef = useRef(false);
  const keepTodoScroll = useLeanCallback((): (() => void) | undefined => {
    const el = document.querySelector('#home-task-navigation .home-navigation-scroll') as HTMLElement | null;
    if (!el) return undefined;
    // Restore saved scroll position (once)
    if (!restoredScrollRef.current) {
      restoredScrollRef.current = true;
      const saved = Number(sessionStorage.getItem(SS_TODO_SCROLL_KEY));
      if (saved > 0) requestAnimationFrame(() => {
        const target = homeScroller(el);
        // After a load of the page's own, the row he read: the pixels show another once a task came in above it.
        const row = backToRow('home', target);
        if (row === 'back' || row === 'short') return;
        // The list's scroll keeper is told (keeper-box-scrolls-marked.test.ts).
        markProgrammaticScroll(target);
        target.scrollTop = saved;
      });
    }
    // Save on scroll (debounced)
    let timer: ReturnType<typeof setTimeout>;
    const onScroll = (event: Event) => {
      if (!(event.target instanceof HTMLElement)) return;
      const top = event.target.scrollTop;
      clearTimeout(timer);
      timer = setTimeout(() => sessionStorage.setItem(SS_TODO_SCROLL_KEY, String(top)), 150);
    };
    el.addEventListener('scroll', onScroll, { passive: true, capture: true });
    return () => { el.removeEventListener('scroll', onScroll, true); clearTimeout(timer); };
  }, []);

  // Session columns ref — lets handlers peek at current state synchronously
  // (e.g. to decide whether a new-session request should toast instead of commit).
  const sessionColumnsRef = useRef(sessionColumns);
  sessionColumnsRef.current = sessionColumns;

  // ── Draft column handlers ──

  /**
   * "+" → a new empty session column, RIGHT NOW.
   *
   * Synchronous and network-free by contract (hard requirement of the design):
   * cwd/host come from the seed only, task meta from the sticky launcher
   * defaults. Nothing is created server-side — the draft is 0 bytes until Start.
   * Returns the draft id so callers can patch it asynchronously.
   *
   * NO STICKY PATH: an unseeded draft opens with cwd '' — the neutral state the
   * rest of the app already models (the pill reads "Choose folder…", and a Start
   * with no cwd opens the folder picker rather than launching somewhere
   * arbitrary; there is no "default cwd" anywhere in the launch path — quick-start
   * rejects a missing one). The launch bar's quick-access chips are what make the
   * common folders one click away, which is why inheriting the previous launch's
   * path is no longer worth the surprise of a draft silently pointing elsewhere.
   */
  /** The registry's project defaults, read LIVE by the []-dep draft handlers
   *  (applyDraftParse's folder-follows-project lookup). No fetch. */
  const projectDefaultsRef = useRef(projectDefaults);
  projectDefaultsRef.current = projectDefaults;
  const draftProjectDefault = useLeanCallback(
    (name: string) => projectDefaultsRef.current.get(name.trim().toLowerCase()),
    [],
  );

  const openDraftColumn = useLeanCallback((seed?: DraftSeed): string => {
    // Every exit below puts a draft in front of the user (new or refocused), and a
    // fullscreen panel — the Fork chip lives in one — would cover it (useFullscreen).
    yieldFullscreen(seed?.forkOf ? 'fork-draft' : 'draft-column');
    // Anti-spam valve: repeated "+" on an untouched empty draft just refocuses it
    // instead of stacking another. Only the LEFTMOST column counts — drafts are
    // PINNED to the far left (sessionColumns.ts insertLeftmost: real inserts land
    // beside a draft, never in front), so an open draft is reliably at index 0.
    const leftmost = sessionColumnsRef.current[0];
    const leftmostDraft = leftmost && isDraftColumnId(leftmost.id)
      ? draftColumnsRef.current.find(d => d.id === leftmost.id)
      : undefined;
    // A SEEDED open (task ▶ Start, fork, project "+") rewrites the reused
    // draft's folder/project/binding. The rule (user-stated): a draft the user
    // has EDITED BY HAND — folder pick, project pick, any meta edit, or typed
    // text (checked below) — must never be overridden; the seed opens its own
    // fresh column instead. A draft only SEEDS have written (e.g. bound by a
    // previous task ▶) is fair game: picking a new task rebinds it rather than
    // leaving the stale binding there forever. `userTouched` (not `cwdPinned`/
    // `taskId`, which seeds also set) is exactly that by-hand distinction. An
    // UNSEEDED "+" overrides nothing, so it may still refocus a touched-but-
    // empty draft.
    if (leftmostDraft && !(seed && leftmostDraft.userTouched)) {
      // "Untouched" is read off the LIVE textarea first, with the persisted draft
      // as the fallback. localStorage alone would lie for 300ms after a keystroke
      // (ChatInput's save is debounced), and inside that window a "+" would refuse
      // to open a second column and instead bounce the caret back into text the
      // user had already started.
      const textarea = document.querySelector<HTMLTextAreaElement>(
        `[data-draft-id="${CSS.escape(leftmostDraft.id)}"] .chat-input-textarea`,
      );
      let composed = textarea?.value ?? '';
      if (!composed && !textarea) {
        try { composed = localStorage.getItem(draftComposerKey(leftmostDraft.id)) ?? ''; } catch { /* storage off → treat as empty */ }
      }
      if (!composed.trim()) {
        // Refocus IMPERATIVELY, not via focusDraftId: the panel's focus effect is
        // keyed on `autoFocus`, and re-setting the same id is a no-op React
        // (batched null→id collapses, and an unchanged value can't flip a bool
        // prop). Scoped by data-draft-id so it lands in THIS column even with
        // several drafts open. At once when the textarea is on the page (it is, beside a draft on
        // screen): a frame later the caret showed one frame after the click.
        if (textarea) textarea.focus();
        else requestAnimationFrame(() => {
          document.querySelector<HTMLTextAreaElement>(
            `[data-draft-id="${CSS.escape(leftmostDraft.id)}"] .chat-input-textarea`,
          )?.focus();
        });
        // Seeds still apply — "+ Add session" on a project must land its project
        // on the draft the user is looking at, not silently do nothing. A BOUND
        // seed (task ▶ Start) additionally rebinds the reused column, cwd
        // included: a task carrying its own folder outranks the memory the draft
        // opened on, and dropping the binding here would launch a second task.
        // A seed only reaches this block on a PRISTINE draft (leftmostTouched
        // gated above) — the per-field guards below are belt-and-braces.
        if (seed) {
          setDraftColumns(prev => mapDraft(prev, leftmostDraft.id, d => rebindDraftToSeed(d, seed, draftProjectDefault)));
        }
        return leftmostDraft.id;
      }
    }

    const id = `${DRAFT_COL_PREFIX}${Date.now()}-${draftSeqRef.current++}`;
    // The folder comes from the SEED (a task's own cwd, or a project's default
    // patched in asynchronously), else the HOME folder (draft-home-default.ts,
    // 2026-11-11: New task defaults to home). Never a guess: the "most recently used
    // folder" fallback stays gone (2026-09-02: a pill that is right only some of the
    // time reads as the tool guessing wrong), and no project is pre-picked.
    const pinnedSeed = !!(seed?.cwd && seed.cwdPinned);
    const cwd = seed?.cwd ?? '';
    const host = seed?.cwd ? (seed.host ?? null) : null;
    const hostLabel = seed?.cwd ? seed.hostLabel : undefined;
    setDraftColumns(prev => [
      ...prev,
      withHomeFolder({
        id, cwd, host,
        ...(hostLabel ? { hostLabel } : {}),
        // 'seed' (not 'user'): a project "+" pre-fills the pill, but the user
        // hasn't chosen anything yet. Both are FINAL against the AI backfill —
        // the distinction exists so a future rule can tell them apart.
        ...(seed?.project ? { project: seed.project, projectSource: 'seed' as const } : {}),
        ...(seed?.taskId ? { taskId: seed.taskId, boundTaskTitle: seed.boundTaskTitle } : {}),
        ...(seed?.taskId && seed.orgLead ? { orgLead: true } : {}),
        ...(seed?.forkOf ? { forkOf: seed.forkOf } : {}),
        ...(seed?.intent ? { intent: seed.intent } : {}),
        ...(pinnedSeed ? { cwdPinned: true } : {}),
        // Where a 'clear' sends an AI folder back to ('' = none).
        openedCwd: cwd, openedHost: host,
        // A tier "+" seed OWNS the tier: no ✦, and no parse moves it.
        ...(seed?.pinTier ? { fieldOwner: { pinTier: 'seed' as const } } : {}),
        // Per-directory launch memory, applied at OPEN time: the bar shows the
        // model/engine this folder actually launches with, instead of "Auto" that
        // silently becomes something else at Start. metaTouched is false here by
        // construction, so there is no user pick to overwrite. Synchronous (module
        // cache only) — a cold cache just leaves the launcher defaults. A tier/model
        // seed rides on top WITHOUT metaTouched (see DraftSeed.pinTier/model).
        meta: {
          ...withDirLaunchMemory(freshLauncherMeta(), cwd, host),
          ...(seed?.pinTier ? { pinTier: seed.pinTier } : {}),
          ...(seed?.model ? { model: seed.model } : {}),
        },
      }),
    ]);
    setSessionColumns(prev => forceAddSessionColumn(prev, id));
    setFocusDraftId(id);
    // BORROW the main chat's spot when it is open: the user is composing NEW
    // work, so the draft takes the chat's place instead of stacking a column
    // beside it. The chat comes back
    // when this draft leaves (forgetDraft) — or immediately if the user re-opens
    // it by hand, which cancels the borrow (see chatBorrowedByDraftRef). Chat
    // already hidden → nothing to borrow; the draft is a plain extra column.
    // Only a NEW draft borrows: the refocus valve above never touches the chat,
    // so a cancelled borrow stays cancelled across repeated "+".
    if (chatVisibleRef.current) {
      chatBorrowedByDraftRef.current = id;
      setChatVisible(false);
    }
    return id;
    // Stable identity (refs only, no state deps) — TodoPanel is React.memo'd and
    // takes this as a prop; a new arrow per render would re-render the task list
    // on every draft keystroke.
  }, [draftProjectDefault]);
  openDraftColumnRef.current = openDraftColumn;

  // First open of an EMPTY board: one "New task" draft column, the same one the
  // toolbar's New task opens, so a new user lands on the place a task is made
  // instead of an empty list (rules in shouldAutoOpenFirstDraft). Decided ONCE per
  // page load, the first time the board is settled: a board that empties later
  // never grows a column by itself. A reload decides again, and drafts never
  // survive one, so that is still one column, not two.
  const firstDraftDecidedRef = useRef(false);
  useEffect(() => {
    if (firstDraftDecidedRef.current) return;
    const input = {
      visible, tasksLoading: loading, tasksError: !!tasksError, urlPending: !!urlSync.pending,
      taskCount: tasks.filter(t => !t.org_role).length, completedHidden,
      columnCount: sessionColumns.length, draftCount: draftColumns.length,
      chatChosen: homeChatChosenOpen(localStorage, chatVisible), narrowLayout: isPhoneLayout(),
    };
    if (!firstDraftDecisionReady(input)) return;
    firstDraftDecidedRef.current = true;
    if (!shouldAutoOpenFirstDraft(input)) return;
    // Opened for the user, not by them: it takes the caret only when nothing else holds
    // it (a field, a focused control, an open menu or dialog; autoDraftMayTakeFocus).
    const holder = focusHolderOf(document);
    const takeFocus = autoDraftMayTakeFocus(holder);
    const draftId = openDraftColumn();
    if (!takeFocus) setFocusDraftId(prev => (prev === draftId ? null : prev));
    log.info('home', 'opened a first draft on an empty board', { draftId, takeFocus, active: holder.active, overlayOpen: holder.overlayOpen });
  }, [visible, loading, tasksError, urlSync.pending, tasks, completedHidden, sessionColumns.length, draftColumns.length, chatVisible, openDraftColumn]);

  /** Drop a draft's client-side state: the row, its persisted composer text and
   *  its focus claim. The strip SLOT is handled by the caller, because the two
   *  exits differ there — closing removes the column, Start morphs it into the
   *  `pending:` one. */
  const forgetDraft = useLeanCallback((draftId: string, exit: 'close' | 'launch') => {
    setDraftColumns(prev => prev.filter(d => d.id !== draftId));
    setFocusDraftId(prev => (prev === draftId ? null : prev));
    discardDraft(draftComposerKey(draftId));
    forgetDraftWhere(draftId);
    forgetDraftPod(draftId);
    // The borrow ends with the draft (both exits funnel here, so it can never
    // outlive it); a borrow the user already cancelled (ref cleared on explicit
    // re-open) is left alone. A ✕ gives the main chat its spot back: nothing was
    // made. A launch does not: the new session is what the user asked to see, and
    // Main coming back beside it read as a panel opening by itself (seen 2026-11-10
    // when starting from New Task). The
    // chat stays closed, also across a reload, until the user opens it.
    if (chatBorrowedByDraftRef.current === draftId) {
      chatBorrowedByDraftRef.current = null;
      if (exit === 'close') setChatVisible(true);
      else persistPanelFlag(LS_CHAT_VISIBLE_KEY, false, HOME_CHAT_VISIBLE_DEFAULT);
    }
  }, []);

  /** Discard a draft: column + row + persisted composer text. Close = no trace. */
  const closeDraftColumn = useLeanCallback((draftId: string) => {
    setSessionColumns(prev => removeSessionColumn(prev, draftId));
    forgetDraft(draftId, 'close');
  }, [forgetDraft]);

  /** Ref mirror of `projectForDir` (defined below, on the registry's projectByCwd)
   *  and of the registry's name check, so the []-dep handleDraftPathChange reads
   *  the LIVE registry, not a mount-time snapshot — same pattern as
   *  projectDefaultsRef. */
  const projectForDirRef = useRef<(cwd: string) => string>(() => '');
  const projectTakenRef = useRef<(name: string) => boolean>(() => false);

  /**
   * A cwd/host pick landed on this draft (folder picker, or a quick folder chip).
   *
   * model / engine come VERBATIM from `meta`: every caller has already resolved
   * the launch-memory question for the directory it hands over (re-resolving here
   * would restore the folder's model over the user's explicit Auto on the pill).
   * `metaTouched` STICKS once they diverge from the picked directory's memory
   * (launchDivergesFromDirMemory), the only thing that can mean "the user chose
   * this". Task fields are rebased per field (applyDraftPathPick): only what the
   * picker changed becomes the user's (it hands the row's fields back as they were).
   *
   * The PROJECT follows the folder in the same write ("a folder is a project"):
   * projectForFolderPick owns the rules (never over a 'user'/'seed' pick, never on
   * bound/fork drafts), so the quick chips and the full picker behave identically.
   */
  const handleDraftPathChange = useLeanCallback((
    draftId: string, path: QuickStartPath, meta: QuickStartTaskMeta, openedMeta?: QuickStartTaskMeta,
  ) => {
    // Task fields rebase per field against `openedMeta` (applyDraftPathPick), so a
    // parse that landed while the picker was open survives, and a quick folder
    // chip (no `openedMeta`) takes only model/engine from its render-time meta.
    setDraftColumns(prev => mapDraft(prev, draftId, (d) => {
      // With the Work in pill, a folder under a project's code belongs to that project
      // (detectProjectForFolder), unless the person picked the project himself.
      const forDir = withDetectedOwner(projectForDirRef.current, d, path.host, { ...projectStartRef.current, home: knownHomeOf(path.host) });
      // A folder picked by hand: this draft no longer starts from a project's code source (with
      // the Work in pill, whoever put it there: a pick, a project "+" seed, the parse).
      const workIn = projectStartRef.current.on && projectStartEligible(d);
      // The folder found the project whose code it is: recorded now, so Start reads the draft only.
      return stampFolderDetection(
        leaveForFolderPick(applyDraftPathPick(d, path, meta, openedMeta, forDir, projectTakenRef.current), workIn),
        { ...projectStartRef.current, home: knownHomeOf(path.host) },
      );
    }));
  }, []);

  /** A project-first write on a draft row (the Work in pill: a project pick, the host, the value chips, "Keep this folder"). */
  const handleDraftRowUpdate = useLeanCallback((draftId: string, update: (d: DraftColumn) => DraftColumn) => {
    setDraftColumns(prev => mapDraft(prev, draftId, update));
  }, []);

  /** Project pill / quick-access chip → an EXPLICIT project choice. `projectSource:
   *  'user'` is what makes it final: the background parse (handleDraftAiParse) will
   *  never write over it again, however the sentence changes. */
  const handleDraftProjectChange = useLeanCallback((draftId: string, picked: string) => {
    // A draft says '' for the Inbox (its "no project" pick), however the pick named it.
    const project = projectGroupKey(picked);
    setDraftColumns(prev => prev.map(d => (d.id === draftId
      ? { ...clearAiFields(d, ['project']), project, projectSource: 'user' as const, userTouched: true }
      : d)));
  }, []);

  /**
   * A background parse of a draft's composer text landed (R9), with its kind.
   *
   * What it MAY write is `applyDraftParse`'s rule, not this handler's: project
   * only while unclaimed; tier / priority / dates per field unless someone owns
   * the field; a revert only on a 'trailing' or 'clear' parse whose owning leg
   * answered; priority not at all while `ui.show_priority` is off or unknown; and
   * NO authority flag latched (an AI value must not masquerade as a user pick, or
   * it would switch off per-directory launch memory). Registry lookup only, no
   * fetch. The inputs ride refs so this stays a []-dep callback.
   */
  const priorityVisible = useShowPriorityState();
  const tierKnown = useMemo(
    () => makeTierKnown(focusBar.customTiers, focusBar.customTiersLoaded),
    [focusBar.customTiers, focusBar.customTiersLoaded],
  );
  const draftParseOptsRef = useRef({ tierKnown, priorityVisible });
  draftParseOptsRef.current = { tierKnown, priorityVisible };
  const handleDraftAiParse = useLeanCallback((draftId: string, parse: DraftParseInput, kind: DraftParseKind) => {
    setDraftColumns(prev => mapDraft(prev, draftId, (d) => {
      const { on, rows } = projectStartRef.current;
      const active = on && projectStartEligible(d) && d.fromProject !== false;
      if (!active) return applyDraftParse(d, parse, draftProjectDefault, { ...draftParseOptsRef.current, kind });
      // Project first: a project with a code source starts from it, so the parse never moves the
      // folder to its default one; settleProjectStart puts the draft on the source (or back off it).
      const sourceOf = (name: string | undefined) => startSourceOf(rows, name, resolveProjectName).source;
      const next = applyDraftParse(d, parse, (name) => (sourceOf(name) ? undefined : draftProjectDefault(name)), { ...draftParseOptsRef.current, kind });
      if (next === d) return d;
      return settleProjectStart(d, next, { active, source: sourceOf(next.project), home: next.project ? draftProjectDefault(next.project) : undefined });
    }));
  }, [draftProjectDefault]);

  /** More / a decision chip edited task fields: those fields become the user's
   *  (no ✦, final against the AI). Never `metaTouched`: that is model/engine
   *  launch memory only, so a folder picked afterwards still brings its model. */
  const handleDraftTaskFieldChange = useLeanCallback((draftId: string, patch: DraftTaskFieldPatch) => {
    setDraftColumns(prev => mapDraft(prev, draftId, (d) => applyDraftTaskFieldEdit(d, patch)));
  }, []);

  /** "Use Walnut's pick": the field goes back to the AI, ✦ included. */
  const handleDraftReturnFieldToWalnut = useLeanCallback((draftId: string, field: DraftTaskField) => {
    setDraftColumns(prev => mapDraft(prev, draftId, (d) => returnFieldToWalnut(d, field)));
  }, []);

  // Visibility changes re-derive or revert AI task fields on every open draft,
  // so a chip never shows a decision the product hides, and one appears the
  // moment it becomes showable (no keystroke needed). Same-object no-ops.
  const lastPriorityVisibleRef = useRef(priorityVisible);
  const lastCustomTiersLoadedRef = useRef(focusBar.customTiersLoaded);
  useEffect(() => {
    const wasVisible = lastPriorityVisibleRef.current;
    const tiersWereLoaded = lastCustomTiersLoadedRef.current;
    lastPriorityVisibleRef.current = priorityVisible;
    lastCustomTiersLoadedRef.current = focusBar.customTiersLoaded;
    const becameVisible = priorityVisible === true && wasVisible !== true;
    const tiersLoaded = focusBar.customTiersLoaded && !tiersWereLoaded;
    if (priorityVisible === false && wasVisible === true) {
      // Hidden now: an AI priority must not ride a Start unseen. A manual one stays.
      setDraftColumns(prev => mapDrafts(prev, (d) => revertAiTaskFields(d, ['priority'])));
    }
    if (becameVisible || tiersLoaded) {
      const opts = { tierKnown, priorityVisible };
      setDraftColumns(prev => mapDrafts(prev, (d) => rederiveDraftParse(d, draftProjectDefault, opts)));
    }
  }, [priorityVisible, focusBar.customTiersLoaded, tierKnown, draftProjectDefault]);

  // Turning quick-parse off with the composer "+" switch opts out of automatic
  // decisions, so earlier AI task fields must not ride the Start. Manually set
  // and seed values stay; project/cwd stay (the text that justified them is
  // still there, and no parse will change them now).
  const quickParseOn = useQuickParseEnabled();
  const lastQuickParseOnRef = useRef(quickParseOn);
  useEffect(() => {
    const was = lastQuickParseOnRef.current;
    lastQuickParseOnRef.current = quickParseOn;
    if (was && !quickParseOn) setDraftColumns(prev => mapDrafts(prev, (d) => revertAiTaskFields(d)));
  }, [quickParseOn]);

  /** Which registry project OWNS this folder (its `default_cwd`), so a draft's
   *  folder pick sets folder + project in one gesture. '' = no project declares
   *  it — projectForFolderPick then names a new project after the folder, made
   *  unique against the registry (see its doc). Reads the already-loaded
   *  registry — no fetch, which the draft path requires. */
  const projectForDir = useLeanCallback(
    (cwd: string) => projectByCwd.get(cwd.replace(/\/+$/, '')) ?? '',
    [projectByCwd],
  );
  projectForDirRef.current = projectForDir;
  projectTakenRef.current = projectRegistry.isKnownProject;
  // A folder-set project follows the registry, so the pill says what Start does.
  // Not before the registry loaded: an empty one would rename every owned folder's pill.
  useEffect(() => {
    if (!projectRegistry.loaded) return;
    setDraftColumns(prev => mapDrafts(prev, (d) => {
      const ctx = { ...projectStartRef.current, home: knownHomeOf(d.host) };
      return stampFolderDetection(refreshFolderProject(d, withDetectedOwner(projectForDir, d, d.host, ctx), projectRegistry.isKnownProject), ctx);
    }));
  }, [projectForDir, projectRegistry.isKnownProject, projectRegistry.loaded]);

  /** Registry membership for the launch bar's "new" badge — reports everything as
   *  known until the registry has actually LOADED, so a seeded draft rendered in
   *  that window can't flash "new" on a project that exists. */
  const isKnownProjectLoaded = useLeanCallback(
    (name: string) => !projectRegistry.loaded || projectRegistry.isKnownProject(name),
    [projectRegistry.loaded, projectRegistry.isKnownProject],
  );

  /** A model / engine edit from the draft composer's model pill. Task fields no
   *  longer come through here (More writes them via handleDraftTaskFieldChange,
   *  per-field ownership). Every route in is a USER action, so this is the one
   *  place that flips `metaTouched`: from then on the row's model/engine are
   *  authoritative and per-directory launch memory stops overwriting them (same
   *  contract as SessionPathSelector's `launchTouchedRef`). */
  const handleDraftMetaChange = useLeanCallback((
    draftId: string,
    updater: (m: QuickStartTaskMeta) => QuickStartTaskMeta,
    opts?: { touched?: boolean },
  ) => {
    setDraftColumns(prev => prev.map(d => (d.id === draftId
      ? { ...d, meta: updater(d.meta), metaTouched: opts?.touched ?? true, userTouched: true }
      : d)));
  }, []);

  /** The composer's mode pill: the permission mode the session starts in. A
   *  user edit (`userTouched`), but NOT `metaTouched`: that latch is the folder's
   *  model/engine memory, and a mode pick must leave it following the folder. */
  const handleDraftModeChange = useLeanCallback((draftId: string, mode: SessionMode) => {
    setDraftColumns(prev => prev.map(d => (d.id === draftId
      ? { ...d, meta: { ...d.meta, mode, modeBeforePlan: undefined }, userTouched: true }
      : d)));
  }, []);

  /**
   * Start Task ⇄ Ask Walnut tab switch on a draft column.
   *
   * Entering walnut mode SEEDS the row with the facts the launch will carry
   * (project ASK_WALNUT_PROJECT, tier Focus unless a user or seed owns it) so every downstream reader — the
   * "Save as task" exit, the launch itself — sees one consistent row.
   * `projectSource: 'seed'` (not 'user'): switching back must be able to undo
   * it, and the AI backfill is disabled in walnut mode anyway. Leaving restores
   * only what the seed wrote and the user hasn't since touched.
   */
  const handleDraftWalnutToggle = useLeanCallback((draftId: string, walnut: boolean) => {
    if (walnut) {
      // Ask Walnut's own launch memory (the model last picked FOR an Ask Walnut
      // session — at a draft launch or in a running session's picker): seed the
      // pill with it so it shows what the launch will carry, the same way a
      // folder chip carries that folder's lastLaunch. Fetched, not cached: a
      // pick made in a running session a minute ago must show up now. Display
      // only — the SERVER applies the memory to a launch that names no model,
      // so a launch that beats this fetch still lands on it (and can't clear
      // it: only the pill's Auto row, sent as 'default', does). The guards keep
      // a late landing from overriding a model set since the switch (`undefined`
      // = untouched; the Auto row leaves 'default'), a draft that left walnut
      // mode, or a second seed.
      fetchAskWalnutLaunch().then((mem) => {
        if (!mem.model) return;
        setDraftColumns(prev => prev.map(d => (
          d.id === draftId && d.walnut && d.meta.model === undefined && d.walnutPrev?.seededModel === undefined
            ? { ...d, meta: { ...d.meta, model: mem.model }, walnutPrev: { ...d.walnutPrev, seededModel: mem.model } }
            : d
        )));
      }).catch(() => { /* pill stays on Auto */ });
    }
    // The pure halves (draft-ownership.ts): entering reverts every AI-owned task
    // field (walnut mode runs no parse, so none may ride the Ask unseen) and
    // stashes only owned values; leaving restores the stash and the text is
    // re-parsed, so the AI chips come back.
    setDraftColumns(prev => mapDraft(prev, draftId, walnut ? enterWalnutDraft : leaveWalnutDraft));
  }, []);

  // A launcher column remembers its project for as long as the tab lives, so a
  // project deleted or renamed anywhere else (this tab, another tab, the CLI, the
  // phone) leaves the pill pointing at a name that no longer exists. Launching
  // with it is a WRITE the server now refuses — following the event keeps the
  // pill honest instead of promising a destination the task won't reach.
  useEvent('project:deleted', (data: unknown) => {
    const name = ((data ?? {}) as { name?: string }).name?.trim();
    if (!name) return;
    setDraftColumns(prev => prev.map(d => {
      const patch = followProjectRegistryChange(d, { kind: 'deleted', name });
      return patch ? { ...d, ...patch } : d;
    }));
  });
  useEvent('project:renamed', (data: unknown) => {
    const { from, to } = (data ?? {}) as { from?: string; to?: string };
    if (!from?.trim() || !to?.trim()) return;
    setDraftColumns(prev => prev.map(d => {
      const patch = followProjectRegistryChange(d, { kind: 'renamed', from, to });
      return patch ? { ...d, ...patch } : d;
    }));
  });

  // Drafts without words were swept by restoreDraftColumns at mount; one with
  // words came back as a column, so no draft text is thrown away on a load.
  useEffect(() => {
    try {
      // The launcher's retired sticky-tier pref. Swept here rather than left to
      // rot: it is an `open-walnut-` key, so ui-prefs-sync mirrors it, and a value
      // nothing reads would keep syncing between browsers forever. Guarded on
      // EXISTENCE because removeItem is patched to queue a synced deletion — an
      // unconditional call would PUT a fresh tombstone on every page load.
      if (localStorage.getItem(LEGACY_LAUNCHER_PIN_TIER_KEY) !== null) {
        localStorage.removeItem(LEGACY_LAUNCHER_PIN_TIER_KEY);
      }
    } catch { /* storage disabled — nothing to sweep */ }
  }, []);

  // An open grew the strip past the user's count: shared by every open path (a pill
  // click here, a placeholder becoming a real session in the trim effect).
  const followGrownStrip = useLeanCallback((realBefore: number, realAfter: number) => {
    // The strip just grew past the user's count (every panel was pinned, so the
    // open took the lock grant). The count FOLLOWS: the setting becomes the new
    // width, so every picker (kebab, view menu, Settings) shows the number of
    // panels on screen, and going back down is the user's own pick (a picker
    // showing a lower number than the strip has panels is misleading). Say so,
    // with the picker one click away: the task panel's view menu beside New task,
    // right next to the strip it governs (Settings is too many steps from it).
    // The one-in-one-out reuse of that slot is not growth and stays quiet.
    const count = triageOpenRef.current ? maxPanelsRef.current - 1 : maxPanelsRef.current;
    if (realAfter > realBefore && realAfter > count) {
      // Triage holds one slot of the setting, so the setting is one above the sessions.
      const newCount = Math.min(realAfter + (triageOpenRef.current ? 1 : 0), MAX_PANELS);
      // Past the ceiling (an overflow column kept by settleOpenedColumns) there is no higher count.
      if (newCount <= maxPanelsRef.current) return;
      const before = panelModeRef.current === 'auto' ? `Auto (${maxPanelsRef.current})` : String(maxPanelsRef.current);
      setPanelMode(String(newCount) as SessionPanelMode);
      // Keep the notice to two short lines: the old and new panel counts, and a
      // button that opens the setting.
      notify({
        kind: 'hint',
        toastReason: 'out-of-sight', severity: 'info',
        title: `Panels auto-increased from ${before} to ${newCount}`,
        body: `All ${count} were pinned, so the new session needed its own.`,
        dedupKey: 'session-panels-grant',
        persistent: false,
        action: { label: 'See your setting', kind: 'callback' },
        onAction: () => {
          // The menu lives in the task panel: bring that panel back if it is hidden
          // or covered, and come home if the user wandered off while the toast was up.
          showTaskPanel('panel-setting');
          yieldFullscreen('adjust-panels');
          if (window.location.pathname !== '/') navigateRef?.current?.('/');
          revealViewOption('session-panels');
        },
      });
    }
  }, [notify, navigateRef, setPanelMode, showTaskPanel]);

  // ── Session column handlers ──
  const [fadingColumns, setFadingColumns] = useState<ReadonlySet<string>>(() => new Set());
  const fadeTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** A column still fading (handleCloseSession `fade`) stops fading and its pending removal
   *  is dropped: it was swapped out in place, or an Undo brought it back. */
  const endFade = useLeanCallback((sessionId: string) => {
    const timer = fadeTimersRef.current.get(sessionId);
    if (timer === undefined) return;
    clearTimeout(timer);
    fadeTimersRef.current.delete(sessionId);
    setFadingColumns((prev) => { if (!prev.has(sessionId)) return prev; const next = new Set(prev); next.delete(sessionId); return next; });
  }, []);
  useEffect(() => () => { for (const timer of fadeTimersRef.current.values()) clearTimeout(timer); }, []);
  // Clicking a session pill always opens/moves to rightmost — use close button to dismiss.
  // Single path for "open a session, with toast if fully locked" — shared by pill
  // clicks, dock events, chat session-link clicks.
  const openSessionOrToast = useLeanCallback((sessionId: string, opts?: { restore?: boolean }) => {
    const current = sessionColumnsRef.current;
    // Its task's column is on its way to it and waits for a reader: asked for now, it goes on there (a second column would show the task twice).
    const waits = columnShowing(current, sessionId);
    if (waits && waits !== sessionId) {
      phoneShown.opened(waits);
      yieldFullscreen('open-session');
      window.dispatchEvent(new CustomEvent<SessionGoesOn>(SESSION_GOES_ON_EVENT, { detail: { from: waits, to: sessionId, now: true } }));
      return;
    }
    const next = addSessionColumn(current, sessionId, triageOpenRef.current, maxPanelsRef.current);
    if (next === current && !current.some(c => c.id === sessionId)) {
      // Pins below the ceiling grow the strip instead (panelBudget), so a refusal
      // is either the hard ceiling or a 1-panel strip whose slot triage holds.
      const pins = current.filter(c => c.locked).length;
      showOperationError(pins >= MAX_PANELS
        ? `All ${MAX_PANELS} session panels are locked. Unlock or close one to open another session.`
        : 'No session slot is free. Close the triage panel or raise the panel count.'); // empty-state-ok: an error toast
      return;
    }
    // A fullscreen panel would cover the column this opens (useFullscreen explains).
    // After the lock check: a refused open changes nothing on screen, so it must
    // not collapse the view the user is in either.
    // The session a phone shows from here on, also when its column is on the strip already.
    phoneShown.opened(sessionId);
    beginSessionOpen(sessionId, opts?.restore ? 'restore' : 'home-column');
    primeSessionOpenHistory(sessionId);
    yieldFullscreen('open-session');
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      sessionOpenersRef.current.set(sessionId, active);
    }
    setSessionColumns(next);
    followGrownStrip(realColumnCount(current), realColumnCount(next));
    // An open for the Recent tab (utils/recent-opened.ts); a load putting back the columns it had is not one.
    if (!opts?.restore) recordTaskOpened(taskIdOfSession(taskMapRef.current.values(), sessionId));
  }, [showOperationError, followGrownStrip]);
  // For the launch resolvers below (stable callbacks): a resolved session with no
  // column of its own to morph is a plain open, with the same grant and toast.
  const openSessionOrToastRef = useRef(openSessionOrToast);
  openSessionOrToastRef.current = openSessionOrToast;

  // ── The org (pages/OrgPage.tsx): a page of its own; the drawer's link goes there ──
  const openOrg = useLeanCallback(() => {
    const go = () => navigateRef?.current?.(orgPlaceHref());
    // On a phone the asks drawer closes through history.back(), which lands a moment later, and
    // a push made before it lands is undone by it (usePhoneOverlayHistory.ts): go once it has.
    if (!isPhoneLayout() || !isPhoneOverlayOpen('asks')) { go(); return; }
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      window.removeEventListener('popstate', once);
      setTimeout(go, 0);
    };
    window.addEventListener('popstate', once);
    setTimeout(once, 1500);
  }, [navigateRef]);
  /** Talk to an org node: Main in the chat slot; any other task in its session, or a composer bound to it. */
  const chatWithOrgNode = useLeanCallback(async (taskId: string) => {
    if (taskId === 'main') {
      showAskInSlot(MAIN_PICK);
      setChatVisible(true);
      return;
    }
    // A lead made a moment ago is not in the store yet.
    let task: Task | undefined = taskMapRef.current.get(taskId);
    if (!task) task = await fetchTask(taskId).catch(() => undefined) as Task | undefined;
    if (!task) { showOperationError('That task is gone.'); return; }
    const sessionId = resolveTaskSessionId(task);
    if (sessionId) { openSessionOrToast(sessionId); return; }
    if (task.org_role === 'lead') {
      // A lead runs where its project's tasks start, so the chat opens with that folder
      // (the server's read-only launch plan, host included) instead of "pick a folder".
      const launch = (await resolveOrgContact(task.id).catch(() => undefined))?.launch;
      openDraftColumnRef.current({
        project: task.project || undefined,
        taskId: task.id, boundTaskTitle: task.title, orgLead: true,
        ...(launch ? { cwd: launch.cwd, host: launch.host, cwdPinned: true } : {}),
      });
      return;
    }
    const place = taskStartPlace(task);
    openDraftColumnRef.current({
      project: task.project || undefined,
      taskId: task.id, boundTaskTitle: task.title,
      ...(place.cwd ? { cwd: place.cwd, host: place.host, cwdPinned: true } : {}),
    });
  }, [openSessionOrToast, showOperationError]);
  // The org page starts a chat with a node that has no session yet through here
  // (OrgPage navigates home in the same tick), so it opens like the chart's Chat did.
  useEffect(() => {
    const chat = (e: Event) => {
      const taskId = (e as CustomEvent<{ taskId?: string }>).detail?.taskId;
      if (taskId) void chatWithOrgNode(taskId);
    };
    window.addEventListener('org:chat', chat);
    return () => window.removeEventListener('org:chat', chat);
  }, [chatWithOrgNode]);

  const handleToggleSession = openSessionOrToast;

  // Phone: a deep link (/?s1=<id>) opens its session as a layer whose back lands
  // on home (C26); a reload puts the open session, its message and the home
  // list's scroll back where they were (C80).
  const [phoneDeepLinkBase] = useState(() => deepLinkBaseUrl(window.location.href));
  usePhoneRestore({
    ready: !loading,
    // Open means on screen: a column parked behind another one is opened again (and shown).
    isSessionOpen: phoneShown.shows,
    openSession: (sid) => openSessionOrToast(sid, { restore: true }),
  });

  // ⌘⇧O (the session.find command, keyboard/commands.ts) opens the session finder from
  // anywhere on the home page (no mouse needed). Plain ⌘K stays with the task search (TodoSearchBar) — don't
  // collide. Shortcut choice: ⌘⇧K is Firefox's Web Console, ⌘J is Chrome's
  // Downloads, ⌘⇧S is Firefox's screenshot — ⌘⇧O is free in this app (only
  // ⌘K / ⌘E / ⌘S are taken) and browsers let pages intercept it. Gated on
  // `visible`: MainPage stays mounted behind other routes, where the shortcut
  // must not silently toggle a hidden overlay.
  useEffect(() => {
    if (!visible) return;
    const handler = (e: KeyboardEvent) => {
      if (isCommand(e, 'session.find')) {
        // Match the file's other shortcut guards: never hijack the combo while
        // the user is typing in an input/textarea/contentEditable.
        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || (active as HTMLElement).isContentEditable)) return;
        e.preventDefault();
        setSessionSearchOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [visible]);

  // ⌘⇧Enter (the session.new command) opens a new draft session column — the keyboard twin of "+".
  // NOT ⌘N / ⌘⇧N: those are reserved by the browser (new window / new private
  // window) and cannot be preventDefault'd from a page, so binding them would
  // "work" in tests and silently lose to the browser for real users. Same
  // input-focus guard and `visible` gate as the ⌘⇧O listener above.
  useEffect(() => {
    if (!visible) return;
    const handler = (e: KeyboardEvent) => {
      if (isCommand(e, 'session.new')) {
        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || (active as HTMLElement).isContentEditable)) return;
        e.preventDefault();
        openDraftColumnRef.current();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [visible]);

  // `keepFocus`: the caller puts the caret somewhere itself (an Undo going back to its column).
  // `fade`: the column fades where it stands, then leaves with the strip's animation held, so
  // its neighbours widen after it rather than under it (a completion's close; the strip's own
  // exit drew the column at its old width over neighbours already at their new one).
  const handleCloseSession = useLeanCallback((sessionId: string, opts?: { keepFocus?: boolean; fade?: boolean }) => {
    const opener = sessionOpenersRef.current.get(sessionId);
    sessionOpenersRef.current.delete(sessionId);
    const task = taskOfSession(taskMapRef.current.values(), sessionId);
    pendingSessionFocusRef.current = opts?.keepFocus ? null : {
      opener,
      taskId: task?.id,
    };
    noteUserClose(sessionId);
    restoredColumnIdsRef.current.delete(sessionId);
    const fade = !!opts?.fade && !!columnElement(sessionId);
    if (fade && !prefersReducedMotion()) {
      endFade(sessionId);
      setFadingColumns((prev) => new Set(prev).add(sessionId));
      fadeTimersRef.current.set(sessionId, setTimeout(() => {
        fadeTimersRef.current.delete(sessionId);
        holdSessionsAreaAnimation();
        setSessionColumns(prev => removeSessionColumn(prev, sessionId));
        setFadingColumns((prev) => { const next = new Set(prev); next.delete(sessionId); return next; });
      }, COLUMN_FADE_MS));
      return;
    }
    if (fade) holdSessionsAreaAnimation(); else keepScrollWhileFading(sessionId);
    // A close is no Minimize: the session goes to the taskbar's Recent end, never its chips.
    setSessionColumns(prev => removeSessionColumn(prev, sessionId));
  }, [holdSessionsAreaAnimation, endFade]);

  // A restored column whose session no longer exists: gone quietly, focus left where it is.
  const handleRestoredGone = useLeanCallback((sessionId: string) => {
    if (!restoredColumnIdsRef.current.delete(sessionId)) return;
    noteUserClose(sessionId);
    setSessionColumns(prev => removeSessionColumn(prev, sessionId));
  }, []);

  // Completing a task from its column's header closes the column, with an Undo, and goes
  // on to the next task that needs the person (advanceRef, set below with the locate it uses).
  const taskUndo = useTaskUndo();
  useNextAfterComplete(); // loads the Settings switch the advance reads (nextAfterCompleteNow)
  const advanceRef = useRef<((info: AdvanceInfo) => AdvanceResult | null) | null>(null);
  const locateTaskRef = useRef<(taskId: string) => void>(() => {});
  /** The list's selection follows a column the caret was moved to (a jump, a completion's
   *  neighbour), without opening a detail or a fold. Set below, where the selection lives. */
  const followColumnInListRef = useRef<(columnId: string) => void>(() => {});
  /** The column the keys act on (useHomeKeyboard's `current`), for handlers set up before it. */
  const currentColumnRef = useRef<string | null>(null);
  const columnComplete = useColumnCompleteClose({
    sessionColumns,
    setSessionColumns,
    tasks,
    setPhase,
    closeColumn: handleCloseSession,
    openSession: openSessionOrToast,
    undo: taskUndo,
    advance: (info) => advanceRef.current?.(info) ?? null,
    focusColumn: (sid) => { focusColumnComposer(sid); followColumnInListRef.current(sid); },
    movedSince: personMovedSince,
    locateTask: (taskId) => locateTaskRef.current(taskId),
    triageOpenRef,
    maxPanelsRef,
  });
  // The × on a column: a completion's pending close gives way to the person's own close.
  const handleClosePanel = useLeanCallback((sessionId: string) => {
    columnComplete.release(sessionId);
    handleCloseSession(sessionId);
  }, [columnComplete.release, handleCloseSession]);

  useEffect(() => {
    const pending = pendingSessionFocusRef.current;
    if (!pending) return;
    pendingSessionFocusRef.current = null;
    const frame = requestAnimationFrame(() => {
      const fallback = pending.taskId
        ? [...document.querySelectorAll<HTMLElement>(
          `[data-task-id="${CSS.escape(pending.taskId)}"]`,
        )].find((element) => element.getClientRects().length > 0)
        : null;
      const target = pending.opener?.isConnected ? pending.opener : fallback;
      target?.focus({ preventScroll: true });
      // Phone: back puts the home exactly where it was (C34); the row is on
      // screen already, and nudging it out from under the stuck headings moved it.
      // His close, its row brought into view for him: the keepers above it are told (jumpTo).
      if (!isPhoneLayout() && target) jumpTo(target, { block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [sessionColumns]);

  useEffect(() => {
    if (sessionColumns.length === 0 || !isPhoneLayout()) return;
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(
        '.main-page-session-column.is-mobile-active .session-panel-close',
      )?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [sessionColumns]);

  // Lock toggle — reorders slot; slideReorderedColumns plays the slide.
  const handleToggleLockSession = useLeanCallback((sessionId: string) => {
    // A lock (or unlock) made on Home again ends an Org page's taking-off of it (org-side-columns).
    releaseHomeTakeoff(sessionId);
    setSessionColumns(prev => toggleLockSlot(prev, sessionId));
  }, []);

  // Per-column session-replaced handler factory (plan→exec transitions)
  const handleSessionReplaced = useLeanCallback((oldId: string, newId: string) => {
    setSessionColumns(prev => replaceSessionColumn(prev, oldId, newId));
  }, []);

  // Auto-switch session panel when "Clear Context & Execute" creates a new exec session
  useEvent('session:status-changed', (data: unknown) => {
    const d = data as {
      sessionId?: string;
      previousSessionId?: string;
      fromPlanSessionId?: string;
      status?: { sessionId?: string };
    };
    const nextSessionId = d.status?.sessionId ?? d.sessionId;
    const previousSessionId = d.previousSessionId ?? d.fromPlanSessionId;
    if (previousSessionId && nextSessionId) {
      setSessionColumns(prev =>
        prev.some(c => c.id === previousSessionId)
          ? replaceSessionColumn(prev, previousSessionId, nextSessionId)
          : prev
      );
    }
  });

  // ── Quick Start retry handler ──
  const handleQuickStartRetry = useLeanCallback(() => {
    const meta = pendingQuickStartMetaRef.current;
    // Empty string is a VALID message (todo-launcher path-first launch spawns
    // the CLI with no first turn) — only bail when there's no meta at all.
    if (!meta || typeof meta.message !== 'string') return;

    // Clear the httpError so panel goes back to spinner
    pendingQuickStartMetaRef.current = { ...meta, httpError: undefined };

    quickStartSession({
      cwd: meta.cwd,
      host: meta.host,
      message: meta.message,
      taskId: meta.realTaskId, // reuse existing task if we have one
      ...(meta.walnutAgent ? { walnutAgent: true } : {}),
      ...(meta.mode ? { mode: meta.mode } : {}),
      ...(meta.engine ? { engine: meta.engine } : {}),
      ...(meta.model ? { model: meta.model } : {}),
      ...(meta.effort ? { effort: meta.effort } : {}),
      ...(meta.intent ? { intent: meta.intent } : {}),
      ...(meta.images?.length ? { images: meta.images } : {}),
      ...(meta.taskMeta ? { taskMeta: meta.taskMeta } : {}),
      ...(meta.workspace ? { workspace: meta.workspace } : {}),
      // A start from a project names a host only when the person picked one for it (the project's own otherwise).
      ...(meta.fromProject ? { fromProject: true, project: meta.fromProject.project, host: meta.fromProject.host, workspaceInputs: meta.fromProject.workspaceInputs } : {}),
      ...(meta.pod ? { ...meta.pod, fromProject: undefined, workspaceInputs: undefined, workspace: undefined } : {}),
    }).then((result) => {
      // Update refs with (possibly new) taskId
      if (pendingQuickStartRef.current) {
        pendingQuickStartRef.current = result.taskId;
      }
      // The host makes the task's workspace first: the launch waits in a column of its own, as a first Start does.
      if (result.preparing || result.opening_pod || result.queued || result.workspaceError) {
        if (pendingQuickStartRef.current === result.taskId) pendingQuickStartRef.current = null;
        if (pendingQuickStartMetaRef.current?.id === meta.id) pendingQuickStartMetaRef.current = null;
        rememberWorkspaceLaunch(result.taskId, { task: result.task as never, message: meta.message ?? '', error: result.workspaceError, ...(result.opening_pod || result.queued ? { queued: true } : {}) });
        setSessionColumns(prev => replaceSessionColumn(prev, meta.id, workspacePendingColumnId(result.taskId)));
        return;
      }
      if (pendingQuickStartMetaRef.current?.id === meta.id) {
        pendingQuickStartMetaRef.current = { ...pendingQuickStartMetaRef.current, realTaskId: result.taskId, httpError: undefined };
      }
    }).catch((err) => {
      const errMsg = err instanceof Error ? err.message : String(err);
      // A host refusal (409) created nothing and would refuse a second Retry
      // too: the panel says why, with no Retry and no failure notification.
      const gated = err instanceof QuickStartGateError;
      if (pendingQuickStartMetaRef.current?.id === meta.id) {
        pendingQuickStartMetaRef.current = { ...pendingQuickStartMetaRef.current, httpError: errMsg, ...(gated ? { gated: true } : {}) };
      }
      setSessionColumns(prev => [...prev]); // force re-render (identity change)
      if (!gated) notify(quickStartFailedNotification(meta.host, meta.cwd, errMsg));
    });
  }, [notify]);

  // ── Triage panel handlers ──
  const handleOpenTriageForTask = useLeanCallback((taskId: string) => {
    setTriagePanelOpen(true);
    setTriageTaskId(taskId);
    // Triage consumes one slot — evict unlocked slots first, keep locked.
    setSessionColumns(prev => trimUnlockedToMax(prev, maxPanelsRef.current - 1));
  }, []);

  const handleCloseTriage = useLeanCallback(() => {
    setTriagePanelOpen(false);
    setTriageTaskId(null);
  }, []);

  // Quick-start: track pending taskId, auto-open session panel when it starts
  const pendingQuickStartRef = useRef<string | null>(null);
  // Metadata for the pending session panel (cwd, host, etc.)
  const pendingQuickStartMetaRef = useRef<{ id: string; cwd: string; host?: string; hostLabel?: string; realTaskId?: string; message?: string; httpError?: string; walnutAgent?: boolean; gated?: boolean; mode?: SessionMode; engine?: SessionEngine; model?: string; effort?: SessionEffort; fromProject?: ProjectStartRequest; intent?: 'fix-walnut'; images?: ImageAttachment[]; taskMeta?: Parameters<typeof quickStartSession>[0]['taskMeta']; workspace?: Parameters<typeof quickStartSession>[0]['workspace']; pod?: ReturnType<typeof podLaunchOf> } | null>(null);

  // Fork: pending panel metadata (same pattern as quick-start)
  const pendingForkMetaRef = useRef<{ id: string; cwd: string; host?: string; realTaskId?: string; httpError?: string } | null>(null);
  const pendingForkTaskRef = useRef<string | null>(null);
  // Fallback poll canceller for pending columns (used by promoteToRealSession
  // below and armed by the effect further down; declared here so both can see
  // it). Holds visibleInterval's cancel fn — hidden tabs skip poll ticks.
  const pendingPollRef = useRef<(() => void) | null>(null);

  // Swap a `pending:*` placeholder column for its real session id and clear the
  // pending bookkeeping, so the event/poll fallbacks can't fire a second swap.
  //
  // The server now pre-assigns session ids (CLI `--session-id`), so this runs on
  // the quick-start / fork HTTP response — before the CLI has even finished
  // booting. SessionPanel is fine mounting "early": its metadata fetch already
  // retries transient failures, and the record is written at spawn confirmation.
  const promoteToRealSession = useLeanCallback((pendingColId: string, sessionId: string, taskId?: string) => {
    if (pendingQuickStartMetaRef.current?.id === pendingColId) {
      // The pending column showed the message; the real panel's first frame must too.
      const launched = pendingQuickStartMetaRef.current.message;
      if (launched) seedLaunchPrompt(sessionId, launched);
      pendingQuickStartMetaRef.current = null;
      pendingQuickStartRef.current = null;
    }
    if (pendingForkMetaRef.current?.id === pendingColId) {
      pendingForkMetaRef.current = null;
      pendingForkTaskRef.current = null;
    }
    if (pendingPollRef.current) { pendingPollRef.current(); pendingPollRef.current = null; }
    setSessionColumns(prev => replaceSessionColumn(prev, pendingColId, sessionId));
    log.info('session', 'promoted pending column to real session', { sessionId, taskId });
  }, []);

  // TodoPanel toolbar "+" — one verb "New": grow an empty draft session column.
  // No popover, no tabs, no network; the draft's own composer row covers what the
  // old Session|Task tab pair did ("◌ Save as task" is the Task half).
  const handleToolbarOpenLauncher = useLeanCallback(() => {
    openDraftColumn();
  }, [openDraftColumn]);

  // Project header "+ → Add session": open the draft IMMEDIATELY with the project
  // pill pre-filled, then patch in the project's default cwd/host when the detail
  // fetch lands. Opening first is the point — the old flow awaited the fetch
  // before showing anything, which is exactly the delay this design removes.
  const handleOpenLauncherForProject = useLeanCallback((project: string) => {
    const draftId = openDraftColumn({ project });
    // Project first (experiment): a project with a code source puts the draft on its source and
    // host now (settleProjectStart, as a pick does); its folder is not one to patch in.
    const { on, rows } = projectStartRef.current;
    const source = on ? startSourceOf(rows, project, resolveProjectName).source : null;
    if (source) {
      setDraftColumns(prev => mapDraft(prev, draftId, (d) => settleProjectStart(d, d, { active: projectStartEligible(d), source })));
      return;
    }
    fetchProjectDetail(project).then((detail) => {
      const cwd = detail.metadata?.default_cwd;
      if (!cwd) return;
      setDraftColumns(prev => prev.map(d => {
        // Only patch while this draft is still open AND the user hasn't picked a
        // path themselves — a late async seed must never move a chosen folder.
        if (d.id !== draftId || d.cwdPinned) return d;
        const host = detail.metadata?.default_host ?? null;
        return {
          ...d, cwd, host, hostLabel: undefined,
          // The launch bar now SHOWS the model/engine, so a cwd move has to move
          // them with it (unless the user already edited them) — otherwise the bar
          // would keep displaying the previous folder's remembered model while the
          // launch used this one's.
          meta: d.metaTouched ? d.meta : withDirLaunchMemory(d.meta, cwd, host),
        };
      }));
    }).catch(() => { /* no defaults → the draft keeps the launch-memory path */ });
  }, [openDraftColumn]);
  openLauncherForProjectRef.current = handleOpenLauncherForProject;

  // Pin-tier header "+" (R8) — the same one-click-to-a-draft gesture as a project
  // header's "+", with the tier pre-selected instead of the project. Network-free:
  // a tier is a local value, so there is nothing to fetch (contrast the project
  // path above, which patches in a default_cwd when its detail lands).
  const handleOpenLauncherForTier = useLeanCallback((tier: string) => {
    openDraftColumn({ pinTier: tier });
  }, [openDraftColumn]);

  // "Fix Walnut" (the drawer entry) → a DRAFT COLUMN pre-armed on Walnut's own checkout
  // (server-authoritative), carrying the repair intent. The user only describes
  // what's broken; `handleDraftStart` forwards `intent` to quick-start, which is
  // what makes the server wrap the message in its repair briefing.
  //
  // A draft column rather than the old chat-anchored Quick Start bar: the chat
  // spot now belongs to the Ask Walnut slot, and openDraftColumn already borrows
  // that spot (chatBorrowedByDraftRef) so the repair composer gets the room a
  // launcher needs and hands it back on close.
  //
  // The target is `walnutRepairTarget`: on an npm install that is the clone the
  // first Start makes, so those installs get the entry too.
  const walnutRepairTargetRef = useRef(walnutRepairTarget);
  walnutRepairTargetRef.current = walnutRepairTarget;
  const handleFixWalnut = useLeanCallback(() => {
    const target = walnutRepairTargetRef.current;
    if (!target) return; // the entry is hidden when null; belt-and-braces
    // `cwdPinned`: the checkout is the target, not a suggestion — no async seed
    // (a project default) may move it.
    const draftId = openDraftColumn(repairDraftSeed(target));
    // openDraftColumn applies the directory's launch MEMORY to the row (a fresh
    // column, or a pristine leftmost draft it reused); withoutRepairEngine drops a
    // remembered engine from it. Cleared right after the open rather than
    // special-cased inside it. `metaTouched` is false here by construction (a seed
    // never latches it), so there is no user pick to overwrite.
    //
    // Gated on `intent` as well as the id: the row must be the one that ACTUALLY
    // became the repair draft. A refused reuse (a hand-edited draft leftmost) hands
    // back a different id, and wiping a bystander's engine/model would be a silent
    // edit of a draft the user configured.
    setDraftColumns(prev => mapDraft(prev, draftId, withoutRepairEngine));
  }, [openDraftColumn]);

  // "Fix Walnut" quick action on a plain draft: THIS draft becomes the repair
  // draft, through the same rewrite a reused column gets (rebindDraftToSeed) and
  // the same engine rule as the drawer's entry. The chip shows only while the
  // composer is empty and only when a target exists.
  const handleCustomizeWalnut = useLeanCallback((draftId: string) => {
    const target = walnutRepairTargetRef.current;
    if (!target) return;
    log.info('home', 'draft turned into a Walnut repair draft', {
      draftId, dir: target.dir, cloneNeeded: target.cloneNeeded,
    });
    setDraftColumns(prev => mapDraft(prev, draftId,
      d => withFixWalnutPrev(d, withoutRepairEngine(rebindDraftToSeed(d, repairDraftSeed(target), draftProjectDefault)))));
  }, [draftProjectDefault]);

  // Auto-open session panel when a quick-start or fork session resolves.
  // Strategy: listen to task:updated events (fires after linkSession persists the
  // session record). Also poll as fallback in case the WS event is missed.
  const openPendingSession = useLeanCallback((data: unknown) => {
    const d = data as Record<string, unknown>;
    const task = d.task as { id?: string; exec_session_id?: string; plan_session_id?: string } | undefined;
    if (!task?.id) return;
    const sessionId = task.exec_session_id ?? task.plan_session_id;
    if (!sessionId) return;

    // Check quick-start pending
    if (pendingQuickStartRef.current && task.id === pendingQuickStartRef.current) {
      const pendingMeta = pendingQuickStartMetaRef.current;
      pendingQuickStartRef.current = null;
      pendingQuickStartMetaRef.current = null;
      if (pendingPollRef.current) { pendingPollRef.current(); pendingPollRef.current = null; }
      if (pendingMeta) {
        setSessionColumns(prev => replaceSessionColumn(prev, pendingMeta.id, sessionId));
      } else {
        openSessionOrToastRef.current(sessionId);
      }
      return;
    }

    // Check fork pending
    if (pendingForkTaskRef.current && task.id === pendingForkTaskRef.current) {
      const meta = pendingForkMetaRef.current;
      pendingForkTaskRef.current = null;
      pendingForkMetaRef.current = null;
      if (pendingPollRef.current) { pendingPollRef.current(); pendingPollRef.current = null; }
      if (meta) {
        setSessionColumns(prev => replaceSessionColumn(prev, meta.id, sessionId));
      } else {
        openSessionOrToastRef.current(sessionId);
      }
      return;
    }
  }, []);
  useEvent('task:updated', openPendingSession);

  // Fallback poll: if WS events are missed, poll for the session ID every 2s
  useEffect(() => {
    return () => { pendingPollRef.current?.(); };
  }, []);
  // Start polling when a pending column exists. Deliberately PENDING-only: a
  // `draft:` column has no in-flight launch to resolve, so polling for it would
  // be a 2s timer with nothing to find.
  useEffect(() => {
    const hasPending = sessionColumns.some(s => isPendingColumnId(s.id));
    if (!hasPending || pendingPollRef.current) return;
    pendingPollRef.current = visibleInterval(async () => {
      // Try quick-start pending
      const qsTaskId = pendingQuickStartRef.current;
      if (qsTaskId && !qsTaskId.startsWith('pending-')) {
        try {
          const sessions = await fetchSessionsForTask(qsTaskId);
          const active = sessions.find(s => s.claudeSessionId);
          if (active) {
            const pendingMeta = pendingQuickStartMetaRef.current;
            pendingQuickStartRef.current = null;
            pendingQuickStartMetaRef.current = null;
            pendingPollRef.current!();
            pendingPollRef.current = null;
            if (pendingMeta) {
              setSessionColumns(prev => replaceSessionColumn(prev, pendingMeta.id, active.claudeSessionId));
            } else {
              openSessionOrToastRef.current(active.claudeSessionId);
            }
            return;
          }
        } catch { /* retry on next tick */ }
      }
      // Try fork pending
      const forkTaskId = pendingForkTaskRef.current;
      if (forkTaskId) {
        try {
          const sessions = await fetchSessionsForTask(forkTaskId);
          const active = sessions.find(s => s.claudeSessionId);
          if (active) {
            const meta = pendingForkMetaRef.current;
            pendingForkTaskRef.current = null;
            pendingForkMetaRef.current = null;
            pendingPollRef.current!();
            pendingPollRef.current = null;
            if (meta) {
              setSessionColumns(prev => replaceSessionColumn(prev, meta.id, active.claudeSessionId));
            } else {
              openSessionOrToastRef.current(active.claudeSessionId);
            }
            return;
          }
        } catch { /* retry on next tick */ }
      }
    }, 2000);
  }, [sessionColumns]);

  // ── Fork pending handlers ──
  const handleForkPending = useLeanCallback((cwd: string, host?: string, opts?: { columnId?: string }) => {
    const pendingColId = `pending:fork-${Date.now()}`;
    pendingForkMetaRef.current = { id: pendingColId, cwd, host };
    // From a fork DRAFT the column morphs in place (same one-commit swap Start
    // does for quick-start drafts); the button path inserts a new column.
    setSessionColumns(prev => (opts?.columnId
      ? replaceSessionColumn(prev, opts.columnId, pendingColId)
      : addSessionColumn(prev, pendingColId, triageOpenRef.current, maxPanelsRef.current)));
  }, []);

  const handleForkResolved = useLeanCallback((taskId: string, sessionId?: string) => {
    // The fork route pre-assigns the new session's id, so the response already
    // knows it — swap straight to the real panel instead of showing "Forking
    // session..." until task:updated / the poll lands.
    const pendingColId = pendingForkMetaRef.current?.id;
    if (sessionId && pendingColId) {
      promoteToRealSession(pendingColId, sessionId, taskId);
      return;
    }
    // Store the real taskId so WS events + polling can resolve the pending panel
    pendingForkTaskRef.current = taskId;
    if (pendingForkMetaRef.current) {
      pendingForkMetaRef.current = { ...pendingForkMetaRef.current, realTaskId: taskId };
    }
  }, [promoteToRealSession]);

  /** Session panel "Fork" → a pre-bound fork DRAFT column (the shared "+"
   *  surface). Folder/host/project ride in pinned; the model is a changeable
   *  preselect. The composer, slash palette and AI backfill all come free. */
  const handleOpenForkDraft = useLeanCallback((seed: {
    forkOf: { sessionId: string; title?: string };
    cwd: string; host: string | null; hostLabel?: string;
    project?: string; model?: string; cwdPinned: true;
  }) => {
    openDraftColumn(seed);
  }, [openDraftColumn]);

  const handleForkFailed = useLeanCallback((errorMessage?: string) => {
    if (pendingForkMetaRef.current) {
      pendingForkMetaRef.current = {
        ...pendingForkMetaRef.current,
        httpError: errorMessage || 'Fork failed',
      };
      setSessionColumns(prev => [...prev]); // force re-render (identity change)
    }
  }, []);

  // Handle session click from chat: focus the associated task + open session column
  const handleSessionClick = useLeanCallback(async (sessionId: string) => {
    const recordOpen = recentOpenRecorder();
    const detailOpen = !!focusedTask && !suppressDetail;
    openSessionOrToast(sessionId);
    // Fetch session to find its associated task
    try {
      const session = await fetchSession(sessionId);
      if (session?.taskId) {
        const task = taskMapRef.current.get(session.taskId);
        // User locate action — bump nonce so TodoPanel auto-expands to it.
        if (task) {
          recordOpen(task.id); setFocusScope('all'); setFocusedTask(task); setFocusNonce((n) => n + 1);
          // The session's panel is what was asked for: the task's full-screen detail never opens over it (one already open stays).
          if (!detailOpen) setSuppressDetail(true);
        }
      }
    } catch { /* non-critical */ }
  }, [openSessionOrToast]);

  // `pinnedTier: null` = explicitly NOT pinned (a draft whose tier the user
  // unpinned): sent as `pinned: false`, because a create that says nothing is
  // pinned to Satellite by the server (newTaskPinDefault).
  const handleCreate = useLeanCallback(async (input: { title: string; priority: string; project?: string; description?: string; due_date?: string; start_date?: string; end_date?: string; pinnedTier?: string | null; capture?: boolean; local?: boolean; pure_leader?: boolean }) => {
    const tier = input.pinnedTier;
    // Quick-capture ("Add to <tier>…" inline rows, Focus Dock) routes to the user's
    // configured Default Platform + Project instead of the active tab's project — so a
    // capture made while viewing a provider-claimed tab (e.g. an MS To-Do project) still
    // lands in the fast local Inbox unless the user changed the default. An unset default
    // project ('' / undefined) IS Inbox — never substitute a literal group name. The main
    // Quick Add form (explicit project picker) is NOT a capture and keeps its choice.
    const captureProject = taskDefaults.project ?? '';
    const captureSource = taskDefaults.platform || 'local';
    // The tier rides the CREATE's own store write (pinned + focus_tier + bottom
    // pin_order, see addTask). It used to be a follow-up (`commitPin`: pin, then
    // tier, then reorder) that ran after the create returned, so a page closed
    // in between, or one failed request, left the task in the server's pin
    // default, Satellite — invisible while Satellite was also the launcher
    // default, a wrong tier now that new tasks land in Focus. The follow-up is
    // gone entirely: every one of its writes is now a no-op, and it armed one
    // more update-echo guard than echoes came back, which swallowed the next
    // genuine task:updated (the asyncPush ext/sync backfill) for 5s.
    //
    // A tier the registry no longer knows (a custom tier deleted in another
    // client since this one loaded it) is sent as a bare pin: the create then
    // lands in Satellite, the same degrade the Start path applies
    // (quick-start.ts), instead of the 400 resolveNewTaskTier would answer. A retired
    // tier (Parked) is not a built-in any more, so it degrades to Satellite the same way.
    const tierKnown = !!tier && (isBuiltinTier(tier) || focusBar.customTiers.some((t) => t.id === tier));
    const task = await create(
      {
        title: input.title,
        priority: input.priority,
        project: input.capture ? captureProject : input.project,
        // Long-form body (a draft column's "Save as task": everything
        // after the first line). Passed straight through — POST /api/tasks → addTask.
        description: input.description,
        due_date: input.due_date,
        start_date: input.start_date,
        end_date: input.end_date,
        ...(input.capture ? { source: captureSource } : {}),
        // Local by the creator's choice (the draft's Sync chip): never sent to the project's service.
        ...(input.local ? { source: 'local' } : {}),
        ...(typeof input.pure_leader === 'boolean' ? { pure_leader: input.pure_leader } : {}),
        ...(tier ? { pinned: true, ...(tierKnown ? { focus_tier: tier } : {}) } : tier === null ? { pinned: false } : {}),
      },
      tier
        ? {
            onOptimistic: (tempId) => focusBar.addLocalPin(tempId, tier),
            // The server row arrives already pinned in `tier`; this only moves the
            // local pin bookkeeping from the temp id to the real one.
            onReconcile: (tempId, realId) => focusBar.replaceLocalPinId(tempId, realId),
            onError: (tempId) => focusBar.removeLocalPin(tempId),
          }
        : undefined,
    );
    try {
      if (tier && task?.id) {
        // Locate the task in the PINNED region only. The new card already renders in
        // its tier (optimistic pin), so scroll there — but do NOT let TodoPanel switch
        // the TASKS project tab: a capture routes to the default capture project
        // (e.g. Personal), and switching to it filters the list below down to almost
        // nothing, which looks like data loss. Set focus directly from the returned
        // task object — dispatching the dock event alone is unreliable because the
        // task may not be in the local map yet (arrives via WS).
        setFocusScope('pinned');
        setFocusedTask(task);
        setFocusNonce((n) => n + 1);
        setSuppressDetail(true); // quick-add scrolls to the card; never pops the detail panel
        window.dispatchEvent(new CustomEvent('dock:activate-task', { detail: { taskId: task.id, scope: 'pinned' } }));
      }
    } catch (err) {
      console.warn('Quick add post-create side-effect failed', err);
    }
    return task;
  }, [create, focusBar, taskDefaults]);

  // Inline "+" in the Focus Dock — create a task and pin it straight to the Focus tier.
  // capture:true routes it to the configured Default Platform/Project (fast local Inbox
  // by default) rather than the active tab.
  const handleQuickAddToFocus = useLeanCallback(async (title: string) => {
    await handleCreate({ title, priority: 'none', pinnedTier: 'focus', capture: true });
  }, [handleCreate]);

  // Read the current focus without re-creating callbacks on every focus change
  // (that would defeat React.memo on TodoPanel). Used by the Esc handler and the
  // "focused task went away" effects below.
  const focusedTaskRef = useRef(focusedTask);
  focusedTaskRef.current = focusedTask;
  const handleFocusTask = useLeanCallback((task: Task, opts?: { openDetail?: boolean; fromOutside?: boolean; quiet?: boolean }) => {
    recordTaskOpened(task.id);
    // Always focus (never toggle off) — unfocusing is done via detail panel close / Esc.
    // Increment nonce so TodoPanel re-scrolls even when the same task is re-clicked.
    // `quiet` (the panel is hidden): the selection alone, so no tab, fold or scroll moves in a
    // list nobody sees.
    if (!opts?.quiet) {
      setFocusScope(opts?.fromOutside ? 'locate' : 'all'); // explicit user locate — full behavior incl. tab switch
      setFocusNonce(n => n + 1);
    }
    setFocusedTask(task);
    setSuppressDetail(opts?.openDetail === false); // Auto-clears on next direct click (opts is undefined → false)
    // THE read event: opening a task marks it read. Deliberately NOT gated on
    // "is this a new focus" — a task can go unread again while it is still the
    // focused one (the agent finishes another turn), and under the old
    // !isRefocus gate re-clicking it left the dot stuck on forever. Guarded on
    // task.unread so a read task issues no write at all.
    if (task.unread) {
      update(task.id, { unread: false });
    }
  }, [update]);

  // Locate only: select + scroll the task panel, never touch the session columns. A session
  // panel's Locate button uses this: its session is already on screen, and reopening it moved
  // the panel to the left edge of its region.
  const handleLocateTaskById = useLeanCallback((taskId: string) => {
    const task = taskMapRef.current.get(taskId);
    if (!task) return;
    // A locate into a hidden task panel, or under a fullscreen sheet, would select and scroll a
    // row nobody can see.
    showTaskPanel('locate');
    yieldFullscreen('locate-task');
    handleFocusTask(task, { openDetail: false, fromOutside: true });
  }, [handleFocusTask, showTaskPanel]);

  // The list follows a task the page went to without a Locate: a task link, the next task after
  // a completion, an Undo. The panel stays as the person left it (TASK_PANEL_ASKS): shown, the
  // row is selected and scrolled to as a locate does; hidden, only the selection moves.
  const followTaskInList = useLeanCallback((taskId: string) => {
    const task = taskMapRef.current.get(taskId);
    if (!task) return;
    const shown = todoShownRef.current;
    if (shown) yieldFullscreen('locate-task');
    handleFocusTask(task, { openDetail: false, fromOutside: true, quiet: !shown });
  }, [handleFocusTask]);

  // `locateTaskOnHome` (utils/open-session.ts): a session panel off Home asked to be found. Its task
  // may be seconds old and not in this page's list yet (an ask started from Mail), so the locate is
  // held until the task arrives, for a bounded while, rather than dropped on the first miss. The panel
  // the person was reading is not on Home, so its session opens here too: an ask in the chat slot,
  // where every ask lives, anything else in a session column.
  // `openSession` (a task link from the Inbox, `openTaskHere`): open the task's own session too, as a
  // click on its row does. `openDetail` (a "Details" off Home, `openTaskHere(..., { detail: true })`)
  // opens the task's details popup over it too. `detailOnly` (a session menu's Details on Home,
  // handleOpenTaskDetailById): open the details popup and nothing else, no locate, no session.
  // `locate` (locateTaskOnHome: a Locate or "Find on Home" pressed off Home): the task panel opens
  // for it. Without it (a task link, openTaskHere) the panel stays as the person left it.
  type PendingLocate = { recordOpen?: (id: string) => void; taskId: string; sessionId?: string; openSession?: boolean; openDetail?: boolean; detailOnly?: boolean; locate?: boolean; until: number; reading?: true };
  const pendingLocateRef = useRef<PendingLocate | null>(null);
  // A task the list does not carry (finished over a week ago, a plugin's own, an id prefix) opens
  // in its details popup over Home (OutsideTaskDetail): there is no task page to send it to.
  const [outsideTask, setOutsideTask] = useState<Task | null>(null);
  // Every task on screen in this window right now: a session column (a new-session draft bound
  // to the task too), the chat slot's ask, the full-screen detail (a listed task's or one from
  // outside the list). The Recent tab greys these out: the list is for finding the others.
  const shownTaskIds = [
    focusedTask && !suppressDetail ? focusedTask.id : null,
    chatVisible ? askSlotSelection.taskId : null,
    outsideTask?.id ?? null,
    ...sessionColumns.map((c) => draftById.get(c.id)?.taskId ?? null),
  ].filter((id): id is string => !!id).join(',');
  const openInWindowTaskIds = useSameSet(useMemo(() => {
    if (!shownTaskIds) return openSessionTaskIds;
    const ids = new Set(openSessionTaskIds);
    for (const id of shownTaskIds.split(',')) ids.add(id);
    return ids;
  }, [openSessionTaskIds, shownTaskIds]));
  const loadingRef = useCommittedRef(loading);
  const sessionToOpen = (task: Task, sessionId?: string, openSession?: boolean) =>
    sessionId ?? (openSession ? resolveTaskSessionId(task) ?? undefined : undefined);
  // A task's session on Home. The slot's own rule (`agentOfTask` over the agents it lists): a task it
  // would not show goes to a column rather than to a slot that would drop the selection.
  const openTaskSession = useLeanCallback((task: Task, sessionId: string) => {
    if (agentOfTask(task, slotAgents(getAgentsSnapshot().agents))) {
      showAskInSlot(task.id);
      setChatVisible(true);
    } else {
      openSessionOrToast(sessionId);
    }
  }, [openSessionOrToast]);
  // A new draft's Quick chat "Recent chats" chip: that chat, in the Ask Walnut slot.
  const openRecentAsk = useLeanCallback((taskId: string) => {
    showAskInSlot(taskId);
    setChatVisible(true);
    log.info('draft', 'quick chat: a recent chat opened from the draft', { taskId });
  }, []);
  const revealOnHome = useLeanCallback((task: Task, sessionId?: string, openDetail?: boolean, locate?: boolean) => {
    if (sessionId) openTaskSession(task, sessionId);
    // Whatever details popup was open goes, since a task-ref click only leads to that session on
    // Home: the focused task's through the locate below, which suppresses its detail, and one from
    // outside the list here.
    if (!openDetail) setOutsideTask(null);
    if (locate) handleLocateTaskById(task.id); else followTaskInList(task.id);
    // No session to open and no row on screen (a finished task has none in the panel's views; a
    // hidden panel shows none): the details popup opens instead of a selection nobody can see.
    if (revealOpensDetail({ openDetail: !!openDetail, hasSession: !!sessionId, done: task.status === 'done', rowOnScreen: !!locate || todoShownRef.current })) {
      yieldFullscreen('locate-task'); // the popup would open under a full-screen column
      setSuppressDetail(false);
    }
  }, [handleLocateTaskById, followTaskInList, openTaskSession]);
  // The full-screen task detail for a listed task, touching neither the session columns nor the locate.
  const openDetailOf = useLeanCallback((task: Task) => {
    recordTaskOpened(task.id);
    setFocusScope('all');
    setFocusedTask(task);
    setFocusNonce(n => n + 1);
    setSuppressDetail(false);
  }, []);
  const revealPending = useLeanCallback((task: Task, pending: PendingLocate) => {
    pending.recordOpen?.(task.id);
    if (pending.detailOnly) openDetailOf(task);
    else revealOnHome(task, sessionToOpen(task, pending.sessionId, pending.openSession), pending.openDetail, pending.locate);
  }, [openDetailOf, revealOnHome]);
  // The list has loaded and does not carry the task: read it. The server resolves an id prefix, so
  // the list may carry it after all; a task seconds old (an ask started from Mail) may still be on
  // its way to the list, so it gets a short while to arrive before it opens on its own.
  const revealFetched = useLeanCallback(async (pending: PendingLocate) => {
    const reading: PendingLocate = { ...pending, reading: true };
    pendingLocateRef.current = reading;
    const full = await fetchTask(pending.taskId).catch(() => null);
    // A newer locate replaced this one, or the list caught up with it meanwhile.
    if (pendingLocateRef.current !== reading) return;
    if (!full) { pendingLocateRef.current = null; showOperationError('That task is gone.'); return; }
    const listed = taskMapRef.current.get(full.id);
    if (listed) {
      pendingLocateRef.current = null;
      revealPending(listed, pending);
      return;
    }
    const showOutside = () => {
      pendingLocateRef.current = null;
      pending.recordOpen?.(full.id);
      // A task-ref click on a task the list does not carry still opens its session, and only that;
      // the details popup is for one with no session, or a "Details" asked for by name.
      const sid = pending.detailOnly || pending.openDetail ? undefined : sessionToOpen(full as Task, pending.sessionId, pending.openSession);
      if (sid) { openTaskSession(full as Task, sid); return; }
      yieldFullscreen('locate-task');
      setOutsideTask(full as Task);
    };
    // Only a task made in the last minute may still be on its way to the list; any other opens now.
    const fresh = !!full.created_at && Date.now() - Date.parse(full.created_at) < 60_000 && full.status !== 'done';
    if (!fresh) { showOutside(); return; }
    const waiting: PendingLocate = { ...reading, taskId: full.id, until: Date.now() + 3_000 };
    pendingLocateRef.current = waiting;
    setTimeout(() => { if (pendingLocateRef.current === waiting) showOutside(); }, 3_000);
  }, [revealPending, showOperationError, openTaskSession]);
  const revealFetchedRef = useRef(revealFetched);
  revealFetchedRef.current = revealFetched;
  useEffect(() => {
    const handleLocate = (e: Event) => {
      const { taskId, sessionId, openSession, openDetail, locate } = (e as CustomEvent).detail as { taskId?: string; sessionId?: string; openSession?: boolean; openDetail?: boolean; locate?: boolean };
      if (!taskId) return;
      const task = taskMapRef.current.get(taskId);
      if (task) {
        pendingLocateRef.current = null;
        revealOnHome(task, sessionToOpen(task, sessionId, openSession), openDetail, locate);
        return;
      }
      // Held while the list loads (a cold deep link: the clock is generous, a phone over the tunnel
      // can take long), then read by id.
      const pending: PendingLocate = { recordOpen: recentOpenRecorder(), taskId, ...(sessionId ? { sessionId } : {}), ...(openSession ? { openSession } : {}), ...(openDetail ? { openDetail } : {}), ...(locate ? { locate } : {}), until: Date.now() + 60_000 };
      pendingLocateRef.current = pending;
      if (!loadingRef.current) void revealFetched(pending);
    };
    window.addEventListener('main:locate-task', handleLocate);
    return () => window.removeEventListener('main:locate-task', handleLocate);
  }, [revealOnHome, revealFetched]);
  useEffect(() => {
    const pending = pendingLocateRef.current;
    if (!pending) return;
    if (Date.now() > pending.until) { pendingLocateRef.current = null; return; }
    const task = taskMap.get(pending.taskId);
    if (task) {
      pendingLocateRef.current = null;
      revealPending(task, pending);
      return;
    }
    // The list finished loading without it: read it, once.
    if (!loading && !pending.reading) void revealFetched(pending);
  }, [taskMap, loading, revealPending, revealFetched]);

  const handleClearFocus = useLeanCallback(() => {
    setFocusedTask(null);
    setSuppressDetail(false);
  }, []);

  // Open the full-screen task detail modal for a taskId (used by the Session panel
  // kebab "Details"). Unlike a task-ref click (openTaskHere) this OPENS the detail (no
  // suppressDetail) and does not touch the session panel rotation. The menu reads the
  // session's own task, so Details can be tapped before Home's list has it (a cold deep
  // link on a slow link) or for a task the list never carries: held like a locate and
  // opened when the list has it, else read by id into the details popup (OutsideTaskDetail).
  const handleOpenTaskDetailById = useLeanCallback((taskId: string) => {
    const task = taskMapRef.current.get(taskId);
    if (task) { openDetailOf(task); return; }
    const pending: PendingLocate = { recordOpen: recentOpenRecorder(), taskId, detailOnly: true, until: Date.now() + 60_000 };
    pendingLocateRef.current = pending;
    // Through a ref, so this stays stable for the memoized SessionPanel that takes it.
    if (!loadingRef.current) void revealFetchedRef.current(pending);
  }, [openDetailOf]);

  // Escape key unfocuses the current task (since clicking no longer toggles off)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // escapeWasConsumedByOthers, not defaultPrevented: the beep guard's
      // window-bubble listener is registered before this one and prevents every
      // unclaimed Escape, so the raw flag cannot tell a real handler's claim
      // apart from beep suppression.
      if (e.key === 'Escape' && focusedTaskRef.current && !escapeWasConsumedByOthers(e)) {
        // Don't unfocus if a modal/dialog/popover is open (they handle Escape themselves)
        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || (active as HTMLElement).isContentEditable)) return;
        // An open menu takes this Escape for itself (it listens later on the same window).
        if (document.querySelector('.wn-context-menu')) return;
        setFocusedTask(null);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // The list's complete / reopen, snooze, pin and delete take an Undo (undo/TaskUndoContext.tsx).
  const handleComplete = useLeanCallback((id: string, drawnDone: boolean) => {
    const task = taskMapRef.current.get(id);
    if (task && task.status !== 'done' && focusedTaskRef.current?.id === id) setFocusedTask(null);
    if (taskUndo) taskUndo.toggleComplete(id, drawnDone); else toggleComplete(id, drawnDone);
  }, [toggleComplete, taskUndo]);

  const handleSetPhase = useLeanCallback((id: string, phase: string) => {
    if (phase === 'COMPLETE' && focusedTaskRef.current?.id === id) setFocusedTask(null);
    if (taskUndo) taskUndo.setPhase(id, phase); else setPhase(id, phase);
  }, [setPhase, taskUndo]);

  const handleDeleteTask = useLeanCallback((id: string) => {
    if (focusedTaskRef.current?.id === id) setFocusedTask(null);
    if (taskUndo) taskUndo.deleteTask(id); else void deleteTask(id);
  }, [deleteTask, taskUndo]);

  // A deleted task's open column goes with it (from any menu that deletes), and its Undo puts
  // the column back where it stood.
  useEffect(() => taskUndo?.onDelete((id) => {
    const task = taskMapRef.current.get(id);
    if (!task) return;
    const cols = sessionColumnsRef.current;
    const index = cols.findIndex((c) => c.id === task.session_id || c.id === task.exec_session_id
      || c.id === task.plan_session_id || task.session_ids?.includes(c.id));
    if (index < 0) return;
    const slot = cols[index];
    // Deleted from the column the person was in: the caret goes on to its neighbour, as after a
    // completion, and the Undo brings it back into the restored box. From anywhere else (the
    // list's menu), the caret stays where the person is.
    const caretCol = document.activeElement?.closest?.('.main-page-session-column[data-column-id]')?.getAttribute('data-column-id');
    const wasCurrent = currentColumnRef.current === slot.id || caretCol === slot.id;
    const at = performance.now();
    const marked = isMinimizedMarked(slot.id);
    handleCloseSession(slot.id, { keepFocus: true });
    const neighbour = cols[index + 1]?.id ?? cols[index - 1]?.id;
    let cancelMove = () => {};
    if (wasCurrent && neighbour) {
      cancelMove = afterStrip(() => !sessionColumnsRef.current.some((c) => c.id === slot.id), () => {
        if (personMovedSince(at)) return;
        focusColumnComposer(neighbour);
        followColumnInListRef.current(neighbour);
      });
    }
    return (why) => {
      cancelMove();
      // A minimized session's mark, which the close took away, comes back with it.
      if (marked) restoreMinimizedMark(slot.id);
      if (sessionColumnsRef.current.some((c) => c.id === slot.id)) return;
      setSessionColumns((prev) => restoreSessionColumn(prev, slot, index, triageOpenRef.current, maxPanelsRef.current));
      // A refusal seconds later puts the column back but leaves the caret where the person is.
      if (wasCurrent && why === 'undo') { focusColumnComposer(slot.id); followColumnInListRef.current(slot.id); }
    };
  }), [taskUndo, handleCloseSession]);

  const handlePinTask = useLeanCallback((id: string) => { void (taskUndo ?? focusBar).pin(id); }, [taskUndo, focusBar]);
  const handleUnpinTask = useLeanCallback((id: string) => { void (taskUndo ?? focusBar).unpin(id); }, [taskUndo, focusBar]);
  const handleSetTier = useLeanCallback(
    (id: string, tier: Parameters<typeof focusBar.setTier>[1], order?: string[]) => (taskUndo ?? focusBar).setTier(id, tier, order),
    [taskUndo, focusBar],
  );

  // Next task that needs the person, after `taskId` was completed: its column takes the caret
  // when it is already on the strip, else its row in the list does. A completion never opens a
  // column (advance-after-complete.ts): the one completed goes, and nothing takes its place.
  locateTaskRef.current = followTaskInList;
  advanceRef.current ??= makeAdvance({
    enabled: nextAfterCompleteNow,
    tasks: () => [...taskMapRef.current.values()],
    strip: () => sessionColumnsRef.current,
    afterStrip,
    focusColumn: focusColumnComposer,
    focusRow: focusTaskRow,
    rowShown: () => todoShownRef.current,
    locateTask: (id) => locateTaskRef.current(id),
    movedSince: personMovedSince,
    noteMove: noteKeyboardMove,
    dropPendingFocus: () => { pendingSessionFocusRef.current = null; },
    now: () => performance.now(),
  });

  /** The task a column shows: the list's row, else, before the board's first list has come (a
   *  slow load), the column's own copy (`unlisted`), as its header's Complete reads it. */
  const columnTaskOf = useLeanCallback((columnId: string): { task: Task; unlisted?: true } | undefined => {
    const listed = taskOfSession(taskMapRef.current.values(), columnId);
    if (listed) return { task: listed };
    const shown = loadingRef.current ? shownTaskOf(columnId) : undefined;
    return shown ? { task: shown, unlisted: true } : undefined;
  }, []);

  // mod+shift+D in a column: what its header's Complete does (close it, Undo, go on).
  // `given`: the task, when the caller knows it (the list's selection), not read off the column.
  const completeColumnTask = useLeanCallback((columnId: string, given?: Task): boolean => {
    const found = given ? { task: given } : columnTaskOf(columnId);
    const task = found?.task;
    if (!task || task.status === 'done' || task.phase === 'COMPLETE') return false;
    if (focusedTaskRef.current?.id === task.id) setFocusedTask(null);
    // A row the list does not hold yet: the store holds the new phase over it when the list
    // brings it, and the toast takes the column's title (useColumnCompleteClose).
    columnComplete.onTaskCompleted(columnId, { taskId: task.id, from: task.phase, ...(found?.unlisted ? { title: task.title } : {}) });
    setPhase(task.id, 'COMPLETE', found?.unlisted ? { row: task } : undefined);
    return true;
  }, [columnComplete.onTaskCompleted, setPhase, columnTaskOf]);

  /** How long after a list completion a refusal still takes its advance back. */
  const REFUSAL_TAKES_BACK_MS = 8000;
  // mod+shift+D with no column in hand: the task selected in the list. A task whose session is
  // open in a column takes that column's road (it closes, and the caret goes on); else its Undo
  // also takes the caret back to it.
  const completeSelectedTask = useLeanCallback((): boolean => {
    const task = focusedTaskRef.current ? taskMapRef.current.get(focusedTaskRef.current.id) : undefined;
    if (!task || task.status === 'done' || task.phase === 'COMPLETE') return false;
    const ownColumn = columnOfTask(task, sessionColumnsRef.current);
    if (ownColumn) return completeColumnTask(ownColumn.id, task);
    // A selection in a hidden list, with no column showing it: nothing the person sees to complete.
    if (!todoShownRef.current) return false;
    const queueBefore = needsYouQueue([...taskMapRef.current.values()]).map((t) => t.id);
    const before = phaseSnapshot(task);
    setFocusedTask(null);
    const write = setPhase(task.id, 'COMPLETE');
    const at = performance.now();
    const advanced = advanceRef.current?.({ taskId: task.id, sessionId: '', queueBefore }) ?? null;
    const takeBack = (withSelection: boolean) => {
      advanced?.cancel();
      if (withSelection) followTaskInList(task.id);
    };
    const undo = () => {
      const cur = taskMapRef.current.get(task.id);
      if (!cur || cur.phase === 'COMPLETE') void taskUndo?.restorePhase(task.id, before);
      takeBack(true);
    };
    const body = [task.title, advanced ? nextLine(advanced) : ''].filter(Boolean).join('  \u00b7  ');
    if (taskUndo) {
      const withdraw = taskUndo.push({
        key: `phase:${task.id}`, result: 'hidden', title: 'Task completed', body, undo,
        revive: { kind: 'phase', data: { id: task.id, nowDone: true, before } },
      });
      // Refused: no Undo is left, and the advance made for it goes too, unless the person moved
      // on since (a click, a jump, typing) or it is long past: then it is theirs.
      void write.then((ok) => {
        if (ok) return;
        withdraw();
        if (!personMovedSince(at) && performance.now() - at < REFUSAL_TAKES_BACK_MS) takeBack(true);
      });
    }
    return true;
  }, [setPhase, taskUndo, followTaskInList, completeColumnTask]);

  followColumnInListRef.current = (columnId) => {
    const task = taskOfSession(taskMapRef.current.values(), columnId);
    if (!task || focusedTaskRef.current?.id === task.id) return;
    setSuppressDetail(true);
    setFocusedTask(task); // the list follows a column already open: no new open for Recent
  };
  const { jumpHints, env: keyEnv, current: currentColumn } = useHomeKeyboard({
    visible: visible && !phoneLayout,
    columnsRef: sessionColumnsRef,
    completeColumn: completeColumnTask,
    completeSelected: completeSelectedTask,
    columnTaskDone: (columnId) => { const t = columnTaskOf(columnId)?.task; return !!t && (t.status === 'done' || t.phase === 'COMPLETE'); },
    hint: (message, ms = 3000) => notify({ kind: 'hint', severity: 'info', toastReason: 'failure', title: message, dedupKey: `keyboard-hint:${message}`, persistent: false, durationMs: ms }),
    // One current task: the list follows the column the keys went to. Quietly: no detail, no
    // column moved, and no locate (focusNonce unchanged), so a fold the person closed stays
    // closed and the list scrolls only to a row it already draws.
    onJump: (columnId) => followColumnInListRef.current(columnId),
  });
  currentColumnRef.current = currentColumn;

  // Batch complete/reopen from the multi-select bar. Mirrors handleSetPhase's detail-pane
  // cleanup: completing the focused task must drop the detail pane, and in a batch the
  // focused task can be ANY member of the selection.
  const handleBatchSetPhase = useLeanCallback((ids: string[], phase: string) => {
    const focusedId = focusedTaskRef.current?.id;
    if (phase === 'COMPLETE' && focusedId && ids.includes(focusedId)) setFocusedTask(null);
    return batchSetPhase(ids, phase);
  }, [batchSetPhase]);

  // Batch delete — a deleted task must not stay in the detail pane (it would render
  // a task that no longer exists). Same cleanup as complete, applied to any member.
  const handleBatchDelete = useLeanCallback((ids: string[], opts?: { force?: boolean }) => {
    const focusedId = focusedTaskRef.current?.id;
    if (focusedId && ids.includes(focusedId)) setFocusedTask(null);
    return batchDelete(ids, opts);
  }, [batchDelete]);

  const handleSetPriority = useLeanCallback((id: string, priority: string) => {
    update(id, { priority });
  }, [update]);

  const handleSetDate = useLeanCallback((id: string, date: string | null) => {
    update(id, { due_date: date ?? '' });
  }, [update]);

  const handleSetStartDate = useLeanCallback((id: string, date: string | null) => {
    if (taskUndo) taskUndo.setStartDate(id, date); else update(id, { start_date: date ?? '' });
  }, [update, taskUndo]);

  const handleUpdate = useLeanCallback((id: string, updates: { title?: string }) => {
    update(id, updates);
  }, [update]);

  // The draft column's "Save as task" (a task with no session): create, then locate the new
  // row. No toast: the row is on screen and marked (the UI standard's toast rule); mod+z takes
  // the create back.
  const handleQuickTaskCreate = useLeanCallback(async (input: Parameters<typeof handleCreate>[0]) => {
    const created = await handleCreate(input);
    // Select + scroll to the new row, which also puts the late AI backfill (title cleanup, due
    // badge) where the user is already looking. A hidden panel stays hidden (TASK_PANEL_ASKS):
    // the task then lands out of sight, so its toast is shown, with its Undo ("where did it go?").
    const shown = todoShownRef.current;
    if (!input.pinnedTier) {
      // Pinned creates already locate via handleCreate's dock:activate-task
      // path (scope 'pinned'); calling handleFocusTask here would clobber
      // that scope back to 'all'.
      handleFocusTask(created, { openDetail: false, quiet: !shown });
      // A create here, not a locate: the panel marks it if the filters hide it (5.11).
      if (shown) setFocusScope('created');
    }
    taskUndo?.push({
      key: `create:${created.id}`, result: shown ? 'visible' : 'hidden', title: 'Task created', body: created.title,
      // Through the store, so the row, the dock card and every task-ref pill drop
      // the task in the same frame instead of waiting for the task:deleted echo.
      // Only while it is still the task just made: one that got a session since is kept.
      undo: () => {
        const cur = taskMapRef.current.get(created.id);
        if (cur?.session_id) return false;
        void deleteTask(created.id);
        return true;
      },
    });
    return created;
  }, [handleCreate, handleFocusTask, taskUndo, deleteTask]);

  /**
   * The server refused a draft's Start and created nothing: the host (409 host_not_ready /
   * host_unreachable / host_off / host_removed, the gate bar says why), or a start from a project
   * that will fail again (PROJECT_START_REFUSALS, the source row says the server's words). The
   * pending column goes and the SAME draft comes back in the same slot with its text, host,
   * folder, model, images and meta; no 'Quick Start Failed' notification.
   */
  const restoreRefusedDraft = useLeanCallback((pendingColId: string, restore: GatedRestore, err: QuickStartGateError | { message: string; body?: unknown }) => {
    const { draft, composerText, images } = restore;
    // Written BEFORE the commit: ChatInput reads its text at mount.
    writeDraft(draftComposerKey(draft.id), composerText);
    if (pendingQuickStartMetaRef.current?.id === pendingColId) pendingQuickStartMetaRef.current = null;
    pendingQuickStartRef.current = null;
    setDraftColumns(prev => (prev.some(d => d.id === draft.id) ? prev : [...prev, draft]));
    setSessionColumns(prev => {
      const back = replaceSessionColumn(prev, pendingColId, draft.id);
      return back !== prev ? back : forceAddSessionColumn(prev, draft.id);
    });
    if (err instanceof QuickStartGateError) setDraftGateErrors(prev => ({ ...prev, [draft.id]: { code: err.code, body: err.body, at: Date.now() } }));
    else setDraftWorkspace(draft.id, { startError: projectStartRefusalWords(err) });
    setDraftRestoreImages(prev => {
      if (!images?.length) { if (!(draft.id in prev)) return prev; const n = { ...prev }; delete n[draft.id]; return n; }
      return { ...prev, [draft.id]: images };
    });
    setFocusDraftId(draft.id);
    if (err instanceof QuickStartGateError) {
      log.info('quick-start', 'start refused by the host gate; draft restored', {
        draftId: draft.id, host: err.body.host, code: err.code, kind: err.body.kind,
      });
    } else {
      log.info('quick-start', 'start from a project refused; draft restored', { draftId: draft.id, project: draft.project, error: err.message });
    }
  }, []);

  // Core quick-start launcher — creates the pending session column and fires the
  // API call. Deliberately does NOT touch chat state/visibility: the todo-panel
  // "+" entry point starts sessions while the chat column stays hidden (the CLI
  // spawns with an empty first message and idles on stdin).
  const launchQuickStart = useLeanCallback((
    qsp: QuickStartPath,
    metaSnapshot: QuickStartTaskMeta | null,
    text: string,
    images?: ImageAttachment[],
    project?: string,
    opts?: {
      /** Existing column to MORPH into the pending column (a `draft:` id) instead
       *  of inserting a new one — keeps the draft's index and lock state. */
      columnId?: string;
      /** Reuse this task instead of letting the server create one (task ▶ Start). */
      taskId?: string;
      /** `project` was DERIVED from the picked folder (projectSource 'folder') —
       *  tells the server to stamp a newly created project row with this folder
       *  as its default_cwd. Only the folder-derived path may claim that. */
      projectFromFolder?: boolean;
      /** "Ask Walnut": the server owns the cwd and spawns with the Personal AI
       *  profile — engine forced native, no launch-path memory written. */
      walnutAgent?: boolean;
      /** The draft to bring back when the host refuses the Start (409). */
      restore?: GatedRestore;
      /** "Start anyway": skip the outdated / not-signed-in gate. */
      overrideReadiness?: boolean;
      /** Isolated workspace: the task is filed now, its session starts once the host made it. */
      workspace?: { provider: string; inputs: Record<string, unknown> } | { auto: true };
      /** The user picked Claude Code over a default that is not (utils/launch-source.ts
       *  draftLaunchPayload): the launch names it, or the server would start that default. */
      namesClaude?: boolean;
      /** The engine the server will pick for a launch that names none (the project's): no
       *  client-owned session id for one whose provider issues its own. */
      expectEngine?: SessionEngine;
      /** The pair named is the folder's last pick (utils/launch-source.ts draftLaunchChoice). */
      fromFolder?: boolean;
      /** Start from the project's code source: the server resolves the folder and the workspace. */
      fromProject?: ProjectStartRequest;
      /** It runs in a Kubernetes pod of its own (draft-pod.ts): this replaces the folder, the host and the workspace. */
      pod?: ReturnType<typeof podLaunchOf>;
    },
  ) => {
      // Set pending ref BEFORE the async call so WS events that arrive
      // during the HTTP round-trip can still match via taskId. With a real
      // taskId in hand (▶ Start on an existing task) that IS the match key —
      // the server won't mint a new one to swap in later.
      const tempTaskId = `pending-${Date.now()}`;
      pendingQuickStartRef.current = opts?.taskId ?? tempTaskId;

      // Immediately open a pending session column for instant visual feedback.
      // Morph in place when a draft asked for it; otherwise force-insert.
      // forceAddSessionColumn, NOT addSessionColumn: the old insert silently
      // returned `prev` when every panel was locked, so the launch proceeded into
      // a column that never existed (invisible session, no error). There is no
      // rejection path left, hence no toast.
      const pendingColId = `pending:${tempTaskId}`;
      setSessionColumns(prev => {
        if (opts?.columnId) {
          const morphed = replaceSessionColumn(prev, opts.columnId, pendingColId);
          if (morphed !== prev) return morphed;   // draft column found → morphed in place
        }
        return forceAddSessionColumn(prev, pendingColId);
      });
      // Store pending metadata for rendering. `realTaskId` is seeded up front for
      // the reuse case so the error banner + Retry (which reuses the task rather
      // than creating a second one) work before the HTTP response lands.
      pendingQuickStartMetaRef.current = {
        id: pendingColId,
        cwd: qsp.cwd,
        host: qsp.host ?? undefined,
        hostLabel: qsp.hostLabel ?? undefined,
        message: text,
        ...(opts?.taskId ? { realTaskId: opts.taskId } : {}),
        // Retry must replay the walnut flag: an Ask Walnut launch has cwd '',
        // which the server 400s ("cwd is required") without it — a dead end.
        ...(opts?.walnutAgent ? { walnutAgent: true } : {}),
        // And the permission mode: a Plan launch retried as the default (Bypass)
        // would run with full trust the user had just declined.
        ...(metaSnapshot?.mode ? { mode: metaSnapshot.mode } : {}),
        // Retry starts from the project again, never in the source's folder itself.
        ...(opts?.fromProject ? { fromProject: opts.fromProject } : {}),
        ...(opts?.pod ? { pod: opts.pod } : {}),
        // And a Fix Walnut launch stays one: without the intent a retry would skip the clone of
        // Walnut's source and lose the repair briefing.
        ...(qsp.intent ? { intent: qsp.intent } : {}),
      };

      // `pinTier: null` — NOT undefined — is how an explicit "don't pin this"
      // reaches the server: undefined is dropped by JSON.stringify, and the
      // fix-walnut branch treats an absent pinTier as "client didn't choose" and
      // applies its own default tier. Without the null, unpinning inside a
      // fix-walnut re-edit was silently overridden back to the server default.
      const taskMeta = metaSnapshot ? {
        unread: metaSnapshot.unread,
        priority: metaSnapshot.priority,
        pinTier: metaSnapshot.pinTier ?? null,
        ...(metaSnapshot.dueDate ? { due_date: metaSnapshot.dueDate } : {}),
        ...(metaSnapshot.startDate ? { start_date: metaSnapshot.startDate } : {}),
        ...(metaSnapshot.endDate ? { end_date: metaSnapshot.endDate } : {}),
        ...(metaSnapshot.sync ? { sync: metaSnapshot.sync } : {}),
        // The draft's Pure leader row (pure-leader-choice.ts): only once picked, and never for an ask
        // (a pick before the draft became one stays in its meta, the row hidden).
        ...(metaSnapshot.pureLeader && !opts?.walnutAgent ? { pure_leader: pureLeaderValue(metaSnapshot.pureLeader) } : {}),
      } : undefined;
      // ACP engines are local-only: if the user picked one and then confirmed a
      // remote-host path (the toggle disables but meta keeps the stale value),
      // fall back to the default engine instead of letting the server reject the
      // quick-start. ONE rule, shared with the toggle and the draft model pill.
      // Ask Walnut forces the native engine outright — the Personal AI profile
      // rides the CLI's system-prompt flags, which ACP engines have no channel for.
      const engine = opts?.walnutAgent
        ? undefined
        : launchEngineForHost(metaSnapshot?.engine, qsp.host, getEngineCatalog());
      // Model is a session arg, not task metadata. undefined = Auto (let the
      // CLI/config default decide) — only forwarded when the user picks one,
      // AND only when the engine that will actually launch is the one the
      // model was picked under: the downgrades above (remote host, Ask
      // Walnut) silently change the engine, and catalogs don't overlap (an
      // opencode id must not ride a claude launch as --model).
      // Ask Walnut pins the pill to claude (the toggle cleared any other
      // engine's model, and the picker locks other providers), so a model on a
      // walnut draft was necessarily picked under claude — a stale meta.engine
      // left by an earlier folder's launch memory must not drop it here.
      const pickedUnder = opts?.walnutAgent ? 'claude' : (normalizeEngine(metaSnapshot?.engine) ?? 'claude');
      const model = pickedUnder === (engine ?? 'claude') ? metaSnapshot?.model : undefined;
      // The permission mode the composer's pill showed. Only when picked: an
      // untouched pill reads the launch default, which the server applies to a
      // launch that names no mode, so the payload stays as it always was.
      const mode = metaSnapshot?.mode;
      // The effort the picker's Effort column showed: a Claude Code flag, so only when that engine
      // launches (the server drops it for any other engine too). Absent = the CLI's own setting.
      const effort = (engine ?? 'claude') === 'claude' ? metaSnapshot?.effort : undefined;
      const sentEngine: SessionEngine | undefined = !engine && opts?.namesClaude && !opts?.walnutAgent ? 'claude' : engine;
      // Retry replays the pair as it was sent: silence would let a project's default replace a pick.
      if (pendingQuickStartMetaRef.current?.id === pendingColId && !opts?.walnutAgent) {
        pendingQuickStartMetaRef.current = {
          ...pendingQuickStartMetaRef.current,
          ...(sentEngine ? { engine: sentEngine } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}),
          // The screenshots and task fields too: a retry is the same launch, not a poorer one.
          ...(images?.length ? { images } : {}), ...(taskMeta ? { taskMeta } : {}),
          // And its isolated workspace: a retry never runs in the folder itself instead.
          ...(opts?.workspace ? { workspace: opts.workspace } : {}),
        };
      }

      const settled = quickStartSession({
        cwd: qsp.cwd,
        ...(qsp.cwdChosen ? { cwdChosen: true } : {}),
        host: qsp.host ?? undefined,
        message: text,
        images,
        taskMeta,
        model,
        ...(mode ? { mode } : {}),
        ...(effort ? { effort } : {}),
        engine: sentEngine,
        ...(opts?.expectEngine && !engine ? { expectEngine: opts.expectEngine } : {}),
        ...(opts?.fromFolder && (sentEngine || model) ? { fromFolder: true } : {}),
        project,
        projectFromFolder: opts?.projectFromFolder,
        intent: qsp.intent,
        createCwd: qsp.createCwd,
        taskId: opts?.taskId,
        ...(opts?.walnutAgent ? { walnutAgent: true } : {}),
        ...(opts?.overrideReadiness ? { overrideReadiness: true } : {}),
        ...(opts?.workspace ? { workspace: opts.workspace } : {}),
        // A start from a project names a host only when the person picked one for it (the project's
        // own otherwise): this replaces the draft's host above, absent included.
        ...(opts?.fromProject ? { fromProject: true, project: opts.fromProject.project, host: opts.fromProject.host, workspaceInputs: opts.fromProject.workspaceInputs } : {}),
        ...(opts?.pod ? { ...opts.pod, fromProject: undefined, workspaceInputs: undefined, workspace: undefined } : {}),
      }).then((result) => {
        // Update ref with real taskId (WS events use this to match)
        if (pendingQuickStartRef.current === tempTaskId) {
          pendingQuickStartRef.current = result.taskId;
        }
        // The host is making the task's isolated workspace: this launch waits in a
        // column of its own (WorkspacePreparingPanel), freeing the one in-flight slot.
        if (result.preparing || result.opening_pod || result.queued || result.workspaceError) {
          if (pendingQuickStartRef.current === result.taskId) pendingQuickStartRef.current = null;
          if (pendingQuickStartMetaRef.current?.id === pendingColId) pendingQuickStartMetaRef.current = null;
          rememberWorkspaceLaunch(result.taskId, { task: result.task as never, message: text, error: result.workspaceError, ...(result.opening_pod || result.queued ? { queued: true } : {}) });
          setSessionColumns(prev => replaceSessionColumn(prev, pendingColId, workspacePendingColumnId(result.taskId)));
          void fetchWorkingDirs().catch(() => { /* chips stay hidden until the next launch */ });
          return;
        }
        // Store real taskId so PendingSessionPanel can match error events
        if (pendingQuickStartMetaRef.current?.id === pendingColId) {
          pendingQuickStartMetaRef.current = { ...pendingQuickStartMetaRef.current, realTaskId: result.taskId };
        }
        // Native starts return the session id up front (server pre-assigns it and
        // passes it to the CLI as --session-id). Swap the placeholder for the real
        // panel NOW rather than waiting on task:updated / the 2s poll — that wait
        // was the multi-second "starting session…" spinner. An engine whose
        // provider issues its own id (every ACP engine) omits sessionId, so those
        // keep the event/poll path below.
        if (result.sessionId) {
          promoteToRealSession(pendingColId, result.sessionId, result.taskId);
        }
        // RE-WARM the working-dirs cache this launch just invalidated (a new
        // session = a new/updated path entry, so quickStartSession drops it).
        // Without this the cache stays cold for the rest of the page's life and
        // every later draft loses its recent-folder chips + per-directory launch
        // memory — both of which read the cache SYNCHRONOUSLY and never fetch.
        // Fired here, well before any draft opens, so the open path stays
        // network-free; failure just leaves the chips hidden.
        void fetchWorkingDirs().catch(() => { /* chips stay hidden until the next launch */ });
        // A repair Start with no checkout cloned one: the shared answer still says
        // "not on this computer yet", so drop it and read where the source is now.
        if (qsp.intent === 'fix-walnut' && walnutRepairTargetRef.current?.cloneNeeded) {
          invalidateSelfRepair();
          void fetchSelfRepair().then(setSelfRepairInfo);
        }
        // No Personal AI notification here anymore. Title AND project are both
        // server-side now: the session-auto-title hook titles from the
        // user's first message (CLI generate_session_title), and quick-start
        // fires a fast-model organizer (session-organize.ts) for placement.
        // The old "[Quick Start] …move the task" chat message woke the MAIN
        // agent (full model + context) for a one-field decision on every
        // launch — deliberately removed; don't reintroduce it.
      }).catch((err) => {
        if (err instanceof QuickStartGateError) {
          if (opts?.restore) { restoreRefusedDraft(pendingColId, opts.restore, err); return; }
          // No draft to bring back: the pending panel says why, with no Retry
          // (it would only be refused again) and no failure notification.
          if (pendingQuickStartMetaRef.current?.id === pendingColId) {
            pendingQuickStartMetaRef.current = { ...pendingQuickStartMetaRef.current, httpError: err.message, gated: true };
          }
          setSessionColumns(prev => [...prev]);
          return;
        }
        // A start from a project the server refused for good (no source any more, an unknown
        // project, inputs it rejects): a Retry would only fail again, so the same draft comes back
        // with the server's words, nothing having been made.
        if (opts?.fromProject && opts.restore && err instanceof ApiError && PROJECT_START_REFUSALS.includes(err.status)) {
          restoreRefusedDraft(pendingColId, opts.restore, { message: err.message, body: err.body });
          return;
        }
        // The folder is gone (400 cwd_missing): nothing was made, so the same draft comes back with
        // the server's words (the v6 draft shows them under its row; the older one by a notice).
        if (isCwdMissing(err)) {
          if (opts?.restore) {
            restoreRefusedDraft(pendingColId, opts.restore, { message: err.message, body: err.body });
            if (!projectStartRef.current.on) notify({ ...quickStartFailedNotification(qsp.host, qsp.cwd, err.message), title: 'Folder is gone' });
            return;
          }
          // No draft to bring back: the pending panel says why, with no Retry (it would be refused again).
          if (pendingQuickStartMetaRef.current?.id === pendingColId) {
            pendingQuickStartMetaRef.current = { ...pendingQuickStartMetaRef.current, httpError: err.message, gated: true };
          }
          setSessionColumns(prev => [...prev]);
          return;
        }
        // Keep the pending column visible with error — user can Retry from panel
        const errMsg = err instanceof Error ? err.message : String(err);
        if (pendingQuickStartMetaRef.current?.id === pendingColId) {
          pendingQuickStartMetaRef.current = { ...pendingQuickStartMetaRef.current, httpError: errMsg };
        }
        // Force re-render by updating sessionColumns in-place (identity change)
        setSessionColumns(prev => [...prev]);
        notify(quickStartFailedNotification(qsp.host, qsp.cwd, errMsg));
      });

      // THE single write point of the launch memory — every entry point funnels
      // through here. Still read by ▶ Start on a task with no folder of its own
      // (the only remaining reader; a plain "+" draft is deliberately
      // path-neutral). Written on dispatch (not on success): the intent is what
      // matters, and a failed launch still tells us where they were aiming.
      // Ask Walnut writes nothing — its empty cwd is a server fact, not an aim.
      // A start from a project names no folder of the person's: its source folder is not one to remember.
      if (!opts?.walnutAgent && !opts?.fromProject) {
        rememberLaunchPath({ cwd: qsp.cwd, host: qsp.host ?? null, ...(qsp.hostLabel ? { hostLabel: qsp.hostLabel } : {}) });
      }

      // For ▶ Start's in-flight latch: the launch is only "settled" once the HTTP
      // round-trip lands (both branches above already handled their own effects —
      // this resolves either way and never rejects).
      return settled.then(() => undefined, () => undefined);
  }, [notify, restoreRefusedDraft]);

  // ── Draft column → session / task ──

  /**
   * A send from a draft column (its arrow / Enter). Returns a PROMISE always (never a bare `false`):
   * ChatInput restores the composer only for a promise resolving false — a sync
   * false takes its other branch and CLEARS the persisted draft, losing the text.
   */
  const handleDraftStart = useLeanCallback(async (
    draftId: string, text: string, images?: ImageAttachment[], startOpts?: { overrideReadiness?: boolean },
  ): Promise<boolean> => {
    const draft = draftColumnsRef.current.find(d => d.id === draftId);
    // Gone (double-send, closed mid-flight): report success so ChatInput doesn't
    // resurrect text into a composer that no longer exists.
    if (!draft) return true;
    // null: a lead's chat with nothing to say. Keep the column as it is.
    const message = draftStartMessage(draft, text, !!images?.length);
    if (message === null) return false;
    // A new Start replaces the last refusal (a repeat refusal brings a fresh bar).
    clearDraftGateError(draftId);
    const { tierKnown: knownTier } = draftParseOptsRef.current;
    // ASK WALNUT draft: no folder to require — the server owns the cwd
    // (WALNUT_HOME) and spawns with the Personal AI profile. Same one-commit
    // morph (draft: → pending:) as a normal launch; project/tier were seeded on
    // the row when the tab was switched (handleDraftWalnutToggle).
    // A BOUND draft (task-row ▶) can be a walnut draft too — the tabs render on
    // it — and then the launch is an Ask Walnut session ON that task: `taskId`
    // rides along so the server reuses the task (its existingTaskId branch)
    // instead of minting an "Ask Walnut" one, the project stays the task's own,
    // and an empty composer sends the title, exactly as the coding Start does.
    // Guarded on !forkOf: a walnut draft can't become a fork (the toggle marks
    // it userTouched, and openDraftColumn's rebind clears the walnut fields) —
    // but if state ever diverges, the fork must win or it would silently not fork.
    if (draft.walnut && !draft.forkOf) {
      forgetDraft(draftId, 'launch');
      const bound = draft.taskId;
      launchQuickStart(
        { cwd: '', host: null },
        launchMetaFor(draft, knownTier),
        text.trim() || (bound ? draft.boundTaskTitle ?? '' : ''),
        images,
        bound ? draft.project || undefined : draft.project || ASK_WALNUT_PROJECT,
        { columnId: draftId, walnutAgent: true, ...(bound ? { taskId: bound } : {}) },
      );
      return true;
    }
    // Start from a project (experiment): the picked project's code source, no folder of its own.
    // The same decision the row showed (draftProjectStart), a rename followed.
    const projectStart = draftProjectStart(draft, {
      flagOn: projectStartRef.current.on, eligible: projectStartEligible(draft), rows: projectStartRef.current.rows, resolve: resolveProjectName,
    });
    const fromProject = projectStart.mode === 'source' ? projectStartRequest(draft, projectStart) : null;
    if (fromProject && 'error' in fromProject) {
      setDraftWorkspace(draftId, { startError: fromProject.error });
      return false;
    }
    if (!draft.cwd && !fromProject) {
      // No folder yet → ask for one and keep the text. The panel self-guards this
      // case before ever calling us; this is the belt-and-braces path (state
      // divergence), so drive the picker through the nonce rather than dead-ending.
      setDraftColumns(prev => prev.map(d => (d.id === draftId ? { ...d, openPickerNonce: (d.openPickerNonce ?? 0) + 1 } : d)));
      return false;
    }
    // FORK draft: Start continues the source conversation via the fork API
    // instead of quick-start. Same one-commit morph (draft: → pending:fork-…)
    // and the same pending/promote machinery the Fork button already uses.
    if (draft.forkOf) {
      const src = draft.forkOf.sessionId;
      forgetDraft(draftId, 'launch');
      handleForkPending(draft.cwd, draft.host ?? undefined, { columnId: draftId });
      forkSessionInWalnut(src, {
        ...(text.trim() ? { message: text.trim() } : {}),
        ...(images?.length ? { images } : {}),
        // Only pass a model the user actually chose over the seeded default —
        // the fork inherits the source session's model server-side otherwise.
        ...(draft.metaTouched && draft.meta.model ? { model: draft.meta.model } : {}),
      }).then((result) => {
        handleForkResolved(result.taskId, result.sessionId);
      }).catch((err) => {
        handleForkFailed(err instanceof Error ? err.message : 'Fork failed');
      });
      return true;
    }
    // `message` (draftStartMessage, above): a BOUND draft with an empty composer
    // still has something to say, the task's own title.
    // What the background parse suggested vs. what this launch actually carries.
    // Recorded BEFORE forgetDraft (the row is the only place the suggestions live)
    // and deliberately not awaited (see recordSuggestFeedback). Tagged with the
    // rules generation so the server never blends it with pre-chip records.
    recordSuggestFeedback({
      surface: 'draft-session',
      entries: suggestDiff(draft, { tierKnown: knownTier }),
      textLen: message.length,
      rules: SUGGEST_RULES_VERSION,
    });
    // Isolated workspace (off by default). On but not ready (no provider, a
    // required field empty): the Start waits and the row says why.
    // A start from a project makes its workspace from the source: the draft's own choice is not read.
    // A folder start under the Work in pill isolates exactly as it does without it (the defaults, More's switch).
    const pod = podLaunchOf(draftId);
    const wsRequest = !pod && startReadsDraftWorkspace(projectStart) ? draftWorkspaceRequest(draftId) : null;
    // The detection was recorded on the draft when its folder set the project (stampFolderDetection).
    const sendFolderProject = sendsFolderProject(draft, projectStartRef.current.on);
    if (wsRequest && 'error' in wsRequest) {
      setDraftWorkspace(draftId, { startError: wsRequest.error });
      return false;
    }
    // ONE commit: the strip slot morphs draft:→pending: (inside launchQuickStart)
    // while the draft row + its composer key disappear. Splitting these would
    // render either a `pending:` column still holding a DraftSessionPanel, or a
    // draft row with no column — both flash visibly.
    // The engine, model and mode this launch names, by its project's launch defaults
    // (utils/launch-source.ts, the chain the draft's pills showed).
    const launchDefaults = draft.walnut ? {} : projectLaunchDefaultsNow(draft.intent === 'fix-walnut' ? 'Walnut' : draft.project);
    const launchChoice = (() => {
      const choice = draftLaunchChoice(draft, launchDefaults, globalEngineRef.current, (e) => defaultEngineRuns(e, draft.host, getEngineCatalog(), getHostEngineAvailability(draft.host)));
      return { choice, sent: draftLaunchPayload(choice, draft.meta, unnamedLaunchIsNotClaude(launchDefaults, globalEngineRef.current)) };
    })();
    forgetDraft(draftId, 'launch');
    launchQuickStart(
      // createCwd must ride along: the picker's "Create folder & start" row
      // confirms a path that does not exist yet, and only this flag makes
      // quick-start mkdir it before spawning. `intent` likewise: it is what turns
      // the launch into a repair (server-side briefing + task title/project).
      {
        cwd: draft.cwd, host: draft.host, hostLabel: draft.hostLabel,
        ...(draft.createCwd ? { createCwd: true } : {}),
        // Picked in this draft's folder picker, and still the folder it launches in.
        ...(draft.chosenCwd && draft.chosenCwd === draft.cwd ? { cwdChosen: true } : {}),
        ...(draft.intent ? { intent: draft.intent } : {}),
      },
      // A tier the app knows is gone (deleted custom tier) launches as Focus,
      // the same value the ledger records as chosen.
      // A model the folder only remembered gives way to the fallback engine (the draft said so).
      // What the project's launch defaults decide is left to the server (draftLaunchPayload).
      fallbackLaunchMeta(draft, { ...launchMetaFor(draft, knownTier), engine: launchChoice.sent.engine === 'claude' ? undefined : launchChoice.sent.engine, model: launchChoice.sent.model, mode: launchChoice.sent.mode },
        knownFallbackEngine(draft.host, launchChoice.choice.from.engine === 'project' ? launchChoice.choice.project : undefined),
        !!launchEngineForHost(launchChoice.sent.engine, draft.host, getEngineCatalog()) || launchChoice.sent.engine === 'claude'),
      message,
      images,
      draft.project || undefined,
      // `taskId` on a bound draft REUSES that task (server's existingTaskId
      // branch) instead of minting a second one for the same work.
      {
        columnId: draftId,
        ...(draft.taskId ? { taskId: draft.taskId } : {}),
        // Folder-derived project → the server may stamp a NEW row's default_cwd; never a project
        // found by its code in this folder (sendsFolderProject).
        ...(sendFolderProject ? { projectFromFolder: true } : {}),
        // A host refusal (409), or a start from a project refused for good, brings this very draft back.
        restore: { draft, composerText: text, ...(images?.length ? { images } : {}) },
        ...(startOpts?.overrideReadiness ? { overrideReadiness: true } : {}),
        ...(wsRequest ? { workspace: wsRequest } : {}),
        ...(launchChoice.sent.engine === 'claude' ? { namesClaude: true } : {}),
        ...(launchChoice.choice.from.engine === 'project' ? { expectEngine: launchChoice.choice.engine ?? 'claude' } : {}),
        ...(launchChoice.choice.from.model === 'folder' ? { fromFolder: true } : {}),
        ...(fromProject ? { fromProject } : {}),
        ...(pod ? { pod } : {}),
      },
    );
    return true;
  }, [forgetDraft, launchQuickStart, handleForkPending, handleForkResolved, handleForkFailed, clearDraftGateError]);

  /** "◌ Save as task": the composed text becomes a task, no session. First
   *  line = title, the rest = description. Images are dropped (text-only by design). */
  const handleDraftSaveAsTask = useLeanCallback(async (draftId: string, text: string) => {
    const draft = draftColumnsRef.current.find(d => d.id === draftId);
    const [firstLine, ...rest] = text.split('\n');
    // A task title is plain text: a reference the composer put on the first line
    // ("@[Fix login]" in the box, a <task-ref/> tag here) becomes its label.
    const title = stripEntityRefsToText(firstLine).trim();
    if (!title) return;   // button is disabled on empty, but a whitespace-only body can still reach here
    const description = rest.join('\n').trim();
    const { tierKnown: knownTier } = draftParseOptsRef.current;
    const meta = draft ? launchMetaFor(draft, knownTier) : undefined;
    // A project named after the draft's folder that this create makes becomes that
    // folder's, as quick-start stamps it for a Start; unstamped, the next pick of
    // the folder would find the name taken and name a second project after it.
    const folderProject = draft?.projectSource === 'folder' && draft.project && draft.cwd
      && !projectTakenRef.current(draft.project) ? draft.project : '';
    // Same ledger as Start: the task exit carries the same suggested pills, so its
    // accuracy is measured the same way (surface tells the two apart).
    if (draft) {
      recordSuggestFeedback({
        surface: 'draft-task',
        entries: suggestDiff(draft, { tierKnown: knownTier }),
        textLen: text.length,
        rules: SUGGEST_RULES_VERSION,
      });
    }
    // Optimistic: the column vanishes on click, before the POST. handleQuickTaskCreate
    // owns the outcome UI (toast + Undo, or the shared operation-error banner).
    closeDraftColumn(draftId);
    let created: Awaited<ReturnType<typeof handleQuickTaskCreate>>;
    try {
      created = await handleQuickTaskCreate({
        title,
        // The launch bar's meta applies to the TASK exit too: tier, priority and
        // dates were picked (or ✦-suggested) for this work item, not for the
        // session transport. Same fields quick-start would have written.
        priority: meta?.priority ?? 'none',
        ...(draft?.project ? { project: draft.project } : {}),
        ...(description ? { description } : {}),
        // No tier on the launch meta = the user unpinned it (a fresh draft holds
        // the default Focus): say so, or the server files it in Satellite.
        ...(meta ? { pinnedTier: meta.pinTier ?? null } : {}),
        ...(meta?.dueDate ? { due_date: meta.dueDate } : {}),
        ...(meta?.startDate ? { start_date: meta.startDate } : {}),
        ...(meta?.endDate ? { end_date: meta.endDate } : {}),
        // The draft's Sync chip: in a project that syncs, Local unless the user picked its service.
        local: meta?.sync !== 'project' && !!projectService(draft?.project, projectRegistry.sourceByName),
        // The draft's Pure leader row: On or Off rides the create; Auto is no value.
        ...(meta?.pureLeader === 'on' || meta?.pureLeader === 'off' ? { pure_leader: meta.pureLeader === 'on' } : {}),
      });
    } catch {
      // The create rejected (useTasks already showed the operation-error banner and
      // rolled its optimistic row back). Put the column BACK with the text intact —
      // an optimistic close must never be the reason a user's writing disappears.
      // Same id on purpose: it's timestamped so it can't collide, and remounting
      // under it makes ChatInput's mount-time draft read restore the text. The key
      // is written BEFORE the state commit for exactly that reason.
      if (draft) {
        writeDraft(draftComposerKey(draft.id), text);
        setDraftColumns(prev => (prev.some(d => d.id === draft.id) ? prev : [...prev, draft]));
        setSessionColumns(prev => forceAddSessionColumn(prev, draft.id));
        setFocusDraftId(draft.id);
      }
      return;
    }
    if (folderProject && draft) {
      // Only a project still without a folder: another window may have made the
      // name for its own folder since this registry snapshot, and that folder stays.
      fetchProjectDetail(folderProject).then((detail) => (detail.metadata?.default_cwd ? undefined : saveProjectMetadata(folderProject, {
        default_cwd: draft.cwd.replace(/\/+$/, '') || draft.cwd,
        ...(draft.host ? { default_host: draft.host } : {}),
      }))).catch((err) => {
        log.warn('draft', 'create task for later: folder project stamp failed', {
          project: folderProject, cwd: draft.cwd, error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    // `Starts unread` rides a PATCH after the create (the POST contract has no
    // unread). A failure is logged, never rolled back: the task exists, and a
    // retry would mint a second one.
    if (meta?.unread) {
      updateTask(created.id, { unread: true }).catch((err) => {
        log.warn('draft', 'create task for later: unread PATCH failed', {
          taskId: created.id, error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }, [closeDraftColumn, handleQuickTaskCreate, projectRegistry.sourceByName]);

  /**
   * "▶ Start" on a task row — one click from a task to a working session.
   *
   * Four outcomes, in priority order:
   *  1. The task already HAS a session → just show it (never launch a second one).
   *  2. No cwd known anywhere → open a draft column seeded with the task's project
   *     so the user picks a folder; the ▶ is intentionally not a dead end.
   *  3. TITLE-ONLY task → open a BOUND draft instead of launching. A bare title is
   *     not a brief: launching straight away spends a session on "do this thing"
   *     with no context, so the user gets a composer (pre-pointed at the task's
   *     folder/project, headed "for: <title>") to write the actual instruction.
   *     The draft carries `taskId`, so Start reuses this task rather than minting
   *     a second one — and an empty composer falls back to the title, i.e. the old
   *     behavior is still one keystroke away.
   *  4. Task WITH a description → launch directly, reusing THIS task (`taskId`),
   *     with title + description as the first message. The brief already exists.
   */
  const handleStartSessionForTask = useLeanCallback(async (task: Task) => {
    // Starting a session on a task (its ▶) is opening it, for the Recent tab.
    recordTaskOpened(task.id);
    // A start that waits for the task's workspace (it is being made, or its setup
    // failed and waits for the person): show that launch's column again, before
    // any older session of the task.
    const waiting = waitingStartColumnOf(task);
    if (waiting) { openSessionOrToast(waiting); return; }
    const existing = resolveTaskSessionId(task);
    if (existing) { openSessionOrToast(existing); return; }
    // A ready workspace is where its task's sessions run, on its own host; else its folder, on the
    // host it was recorded with (a task moved to another host starts there): the draft says so.
    const { cwd: taskCwd, host: taskHost } = taskStartPlace(task);

    // In-flight latch. `resolveTaskSessionId` above can't gate a SECOND click:
    // the task's session_id only lands after the launch round-trips (~270ms
    // measured), well inside a double-click, and each unguarded pass spawned a
    // real duplicate CLI session burning tokens against the same brief. The
    // draft paths below don't strictly need it (openDraftColumn has its own
    // refocus valve) but they clear it on their synchronous exit anyway —
    // cheaper than proving which branch a given task takes before latching.
    if (startingTaskIdsRef.current.has(task.id)) return;
    startingTaskIdsRef.current.add(task.id);
    let unlatchDeferred = false;
    try {
      // An earlier start of it did not run and named settings, or a host with no folder
      // (core/sessions/kept-start.ts): the server starts it with them. The last folder used here
      // is on another machine, and this page's launch would name none of those settings.
      if (task.start_choices || (!taskCwd && task.start_host)) {
        const started = await startTaskAsPerson(task.id).catch((err) => { showOperationError(err); return null; });
        if (started?.sessionId) openSessionOrToast(started.sessionId);
        return;
      }
      const last = readLastLaunchPath();
      const cwd = taskCwd || last?.cwd;
      if (!cwd) {
        openDraftColumn({
          project: task.project || undefined,
          taskId: task.id, boundTaskTitle: task.title,
        });
        return;
      }

      // The home list payload (`fields=list`) DROPS description and keeps only the
      // `has_description` flag, so the full task has to be fetched to build the
      // first message. Best-effort: a failed fetch still launches with the title.
      // Typed as optional even though core Task declares `description: string` —
      // that projection genuinely omits the field at runtime.
      let description: string | undefined = task.description;
      if (!description && (task as { has_description?: boolean }).has_description) {
        const full = await fetchTask(task.id).catch(() => null);
        description = full?.description;
      }

      // Title-only → hand the user a bound draft, don't launch. Read AFTER the lazy
      // fetch above so a list-payload row (description dropped, `has_description`
      // true) isn't mistaken for title-only.
      if (!description?.trim()) {
        openDraftColumn({
          project: task.project || undefined,
          taskId: task.id, boundTaskTitle: task.title,
          // A task's own cwd is a PIN; otherwise the folder this ▶ would have
          // launched in (`cwd`, resolved from the launch memory above) rides along
          // as a mere starting point (no pin — a project default may still refine
          // it). Spelled out HERE rather than inherited from openDraftColumn, which
          // is deliberately path-neutral now: a plain "+" must not inherit the last
          // launch, but a ▶ that already decided it has somewhere to run should hand
          // the bound draft that same folder.
          ...(taskCwd
            ? { cwd: taskCwd, host: taskHost, cwdPinned: true }
            : { cwd, host: last?.host ?? null, ...(last?.hostLabel ? { hostLabel: last.hostLabel } : {}) }),
        });
        return;
      }

      const message = `${task.title}\n\n${description}`;

      // Host rides ONLY with a memory-derived cwd. A task carrying its own cwd is
      // pinned to that path — pairing it with the last remembered host would launch
      // a local folder on whatever remote box was used last.
      const fromMemory = !taskCwd;
      // Awaited so the latch holds through the whole HTTP round-trip — the
      // window in which a second click still sees a session-less task.
      await launchQuickStart(
        {
          cwd,
          host: fromMemory ? (last?.host ?? null) : taskHost,
          ...(fromMemory && last?.hostLabel ? { hostLabel: last.hostLabel } : {}),
        },
        freshLauncherMeta(),
        message,
        undefined,
        task.project || undefined,
        { taskId: task.id },
      );
      // HTTP settling is NOT the end of the race: `task.session_id` only reaches
      // this row via the task:updated broadcast, so `resolveTaskSessionId` at the
      // top still answers null for a beat after the await. Hold the latch a few
      // seconds longer — long past any broadcast, short enough that a genuinely
      // failed launch (whose notification the user just read) can be retried.
      unlatchDeferred = true;
      setTimeout(() => startingTaskIdsRef.current.delete(task.id), 5000);
    } finally {
      if (!unlatchDeferred) startingTaskIdsRef.current.delete(task.id);
    }
  }, [launchQuickStart, openDraftColumn, openSessionOrToast]);

  /**
   * ✦ AI search card → "Open as session": ONE click continues the search as a
   * conversation, in a session column.
   *
   * The card's lane is not a bespoke API call — it is a `claude -p` session
   * whose transcript already holds the question, the searches and the answer
   * (src/core/task-search-agent.ts → micro-claude). So this REOPENS that
   * session; nothing is re-run and a follow-up resumes it. Only when there is
   * none to reopen does it start a fresh Ask Walnut session on the briefing the
   * card built — the same launch a walnut draft's Start performs
   * (handleDraftStart), minus the composer: Focus tier + no model, so the server
   * applies the Ask Walnut launch memory.
   *
   * The in-flight latch lives HERE, not in the button: the card unmounts as soon
   * as the search box is cleared, so its disabled state is gone the moment the
   * user retypes the query — while this ref survives, and a launch is exactly the
   * kind of thing that must not happen twice (same shape as startingTaskIdsRef
   * for ▶ Start).
   */
  const searchSessionLaunchingRef = useRef(false);
  const handleOpenSearchSession = useLeanCallback(async (
    message: string,
    query: string,
    opts: { search: boolean; progressId?: string },
  ): Promise<void> => {
    if (searchSessionLaunchingRef.current) {
      // A press swallowed by the latch used to be a silent no-op — nothing on
      // screen, while the earlier press was still resolving (its adopt request
      // may legitimately take tens of seconds). Say so, or the button reads as
      // broken.
      showOperationError('Still opening the previous search — one moment.');
      return;
    }
    searchSessionLaunchingRef.current = true;
    try {
      // FIRST CHOICE: reopen the session the ✦ lane already ran this search in.
      // That lane is a real claude session — the question, the searches and the
      // answer are in its transcript — so adopting it means the user lands in a
      // conversation that is already done and types a follow-up, instead of
      // waiting for a second agent to redo the same work.
      // Adoption is idempotent server-side, so pressing this twice reopens the
      // same session rather than forking the conversation.
      const adopted = await adoptAgentSearchSession(query, opts);
      if (adopted) {
        openSessionOrToast(adopted.sessionId);
        return;
      }
      // FALLBACK — no session to reopen (lane off, its run failed, or it aged
      // out of the server's map): start one on the briefing the card built.
      await launchQuickStart(
        { cwd: '', host: null },
        { ...freshLauncherMeta(), pinTier: 'focus', model: undefined },
        message,
        undefined,
        ASK_WALNUT_PROJECT,
        { walnutAgent: true },
      );
    } finally {
      searchSessionLaunchingRef.current = false;
    }
  }, [launchQuickStart, openSessionOrToast, showOperationError]);

  return (
    <>
    <div
      className={`main-page${sessionColumns.length > 0 ? ' has-mobile-session' : ''}`}
      style={{ position: 'relative' }}
    >

      {/* Todo Panel (LEFT — collapsible via Sidebar toggle) */}
      <div
        ref={todoPanelCombinedRef}
        id="home-task-navigation"
        inert={!todoShown}
        className={`main-page-todo${todoShown ? '' : ' collapsed'}`}
        style={todoShown ? { width: todoWidth } : undefined}
      >
        <FocusBanner />
        {/* Collapsed, its first list comes after the first screen (FirstListAfterPaint); its list held
            while Home is away (TasksHeldWhileAway: why only the list). */}
        <FirstListAfterPaint list={{ tasks: focusTasks, loading, loadError: tasksError, taskGroups, hiddenGroups, folderMeta }} shown={todoShown} onDrawn={keepTodoScroll}>{(first) => (
        <TasksHeldWhileAway list={first}>{(held) => (
        <TodoPanel
          tasks={held.tasks}
          loading={held.loading}
          loadError={held.loadError}
          onRetryLoad={refetchTasks}
          onComplete={handleComplete}
          onSetPhase={handleSetPhase}
          onCreate={handleCreate}
          onUpdate={handleUpdate}
          onDelete={handleDeleteTask}
          onBatchSetPhase={handleBatchSetPhase}
          onBatchDelete={handleBatchDelete}
          onSetPriority={handleSetPriority}
          onSetDate={handleSetDate}
          onSetStartDate={handleSetStartDate}
          onFocusTask={handleFocusTask}
          onClearFocus={handleClearFocus}
          focusedTaskId={focusedTask?.id}
          focusNonce={focusNonce}
          focusScope={focusScope}
          favorites={favorites}
          ordering={ordering}
          onReorder={reorder}
          onMoveTask={moveTask}
          onReparentTask={reparentTask}
          onBakeOrder={bakeOrder}
          taskGroups={held.taskGroups}
          hiddenGroups={held.hiddenGroups}
          folderMeta={held.folderMeta}
          onGroupTasks={groupTasks}
          onAddToGroup={addToGroup}
          onUngroupTask={ungroupTask}
          onUngroupTasks={ungroupTasks}
          onRenameGroup={renameGroup}
          onSetGroupHidden={setGroupHidden}
          onCreateFolder={createFolder}
          onDeleteFolder={deleteFolder}
          onMoveFolderToProject={moveFolderToProject}
          onSetFolderParent={setFolderParent}
          onOpenSession={handleToggleSession}
          onStartSession={handleStartSessionForTask}
          openSessionTaskIds={openSessionTaskIds}
          openInWindowTaskIds={openInWindowTaskIds}
          onOpenTriageForTask={handleOpenTriageForTask}
          onPinTask={handlePinTask}
          onUnpinTask={handleUnpinTask}
          onReorderPinned={focusBar.reorder}
          onSetTier={handleSetTier}
          pinnedTaskIds={pinnedTaskIdSet}
          focusTaskIds={focusTaskIdSet}
          customTiers={focusBar.customTiers}
          customTiersLoaded={focusBar.customTiersLoaded}
          customTierIds={customTierIdSets}
          suppressDetail={suppressDetail}
          onOperationError={showOperationError}
          externalProject={activeProject}
          onProjectChange={setActiveProject}
          onOpenLauncher={handleToolbarOpenLauncher}
          onOpenLauncherForProject={handleOpenLauncherForProject}
          onOpenLauncherForTier={handleOpenLauncherForTier}
          onOpenSearchSession={handleOpenSearchSession}
          banner={tasksBanner}
        />)}</TasksHeldWhileAway>)}</FirstListAfterPaint>
        {/* The todo-anchored launcher popover (Session | Task tabs) is GONE — the
            toolbar "+" now grows a draft session column in the sessions strip
            instead of dropping a popover here. The chat-anchored instances of
            both components remain (fix-walnut + the chat "+" pills). */}
      </div>

      <HomeBoardSheet />
      {/* The first Cmd+N after a load runs the new-task panel cold: warm it once when idle. */}
      {visible && <DraftPanelWarmup />}

      {/* Todo Resize Handle — only shown when todo is visible */}
      {todoShown && <div className="todo-resize-handle" {...todoResize.handleProps} />}

      {/* The day agenda and the scratchpad open right of the task panel, as the
          first of the columns beside it, neither at the far right nor left of
          the tasks. A narrow window overlays it from the same edge. */}
      {/* Phone (C49, spec 5.1): the desktop-only panes neither mount nor fetch
          (the panel loads the scratchpad on mount); their saved flags stay as
          the desktop left them. */}
      {!phoneLayout && (
        <HomeCompanionPanel
          calendarOpen={calendarVisible}
          scratchpadOpen={scratchpadVisible}
          onCloseCalendar={closeCompanion}
          onCloseScratchpad={closeScratchpad}
          tasks={tasks}
          focusedTaskId={focusedTask?.id}
          overlayLeft={todoShown ? todoWidth : undefined}
        />
      )}

      {/* Routines Panel (slide-out, toggled via Sidebar) */}
      {routinesVisible && !phoneLayout && (
        <div className="main-page-routines">
          <div className="routines-panel-header" data-fit-header="">
            <span className="routines-panel-title" data-fit-title="">Routines</span>
            <button
              className="btn btn-icon btn-sm"
              onClick={() => setRoutinesVisible(false)}
              aria-label="Close routines"
              title="Close routines"
            >{ICON_CLOSE}</button>
          </div>
          <div className="routines-panel-body">
            <RoutinesView compact />
          </div>
        </div>
      )}

      {/* Right column: Chat + Sessions + FocusDock */}
      <div className="main-page-right" style={homeRowFloor}>
      <div className="main-page-content-row" ref={contentRowRef}>

      {/* THE CHAT SPOT IS AN ASK WALNUT SESSION VIEW (P1 of "remove the main
          agent"): no lane conversation, no in-process chat engine — the regular
          SessionPanel for the selected Ask Walnut task, plus a ≡ drawer on its
          title row to switch asks. Its × collapses the spot (the Sidebar / Focus
          Dock toggle brings it back), and it is still lent to a draft column while
          one is open (chatBorrowedByDraftRef). */}
      {/* The wrapper stays mounted in BOTH states (borrow/mobile CSS and the Focus
          Dock spec measure `.main-page-chat`'s width), but the SLOT only mounts
          while the chat is open: collapsed means flex:0 + opacity:0, not
          display:none, so an always-mounted slot kept a whole live SessionPanel
          (its history fetch, its WS subscriptions, its streaming re-renders)
          running behind a zero-width invisible box. The selection lives in
          the layout record, so the remount restores the same ask. */}
      <div className={`main-page-chat${chatVisible ? '' : ' collapsed'}`} style={homeRowFloor}>
        {chatVisible && (
        <AskWalnutSlot
          phoneOpen={phoneLayout && chatVisible}
          tasks={tasks}
          // First-load flag, so the slot doesn't read the store's empty starting
          // list as "no asks yet" and flash its composer on every page load.
          tasksLoading={loading}
          setupReady={!healthLoading && firstUseCanStartMain(health)}
          setup={welcomeIn === 'slot' ? <FirstUseSetup health={health} loading={healthLoading} onClose={closeWelcome} /> : undefined}
          inspectorOpen={inspector.isOpen}
          onToggleInspector={inspector.toggle}
          {...(walnutRepairTarget ? { onFixWalnut: handleFixWalnut } : {})}
          onCloseChat={() => setChatVisible(false)}
          onOpenOrg={openOrg}
          // The inspector describes the session actually on screen.
          onSelectionChange={setAskSlotSelection}
          onContentChange={handleAskSlotContent}
          onLocateTask={handleLocateTaskById}
          onOpenTaskDetail={handleOpenTaskDetailById}
          onSessionClick={handleSessionClick}
          onSessionReplaced={handleSessionReplaced}
          onOpenForkDraft={handleOpenForkDraft}
          inspectorPanel={inspector.isOpen ? (
            /* No ask selected = nothing to describe. The inspector used to GET
               /api/context with no params here, which answered for the configured
               default lane — a different conversation's launch config presented as
               this slot's. */
            inspector.noSubject ? (
              <div className="context-inspector context-inspector-empty">
                <div className="context-inspector-header">
                  <span className="context-inspector-title">Agent Context Inspector</span>
                </div>
                <EmptyState title="No ask selected" hint="Select an ask to inspect its launch context." />
              </div>
            ) : (
              <ContextInspectorPanel
                data={inspector.data}
                loading={inspector.loading}
                error={inspector.error}
                onRefresh={inspector.refresh}
              />
            )
          ) : null}
        />
        )}
      </div>

      {/* Sessions Area Resize Handle — only when chat is visible: with chat
          collapsed the sessions area is flex:1 (fills the row), so this handle
          can't resize anything and would just double the todo↔sessions gutter. */}
      {chatVisible && (sessionColumns.length > 0 || triagePanelOpen) && (
        <div className="session-resize-handle" {...sessionPanel.handleProps} />
      )}

      {/* Sessions Area — triage (first slot) + session columns.
          Combined ref: sessionPanel.panelRef (width resize observer) + auto-animate
          (a column that stays slides when another opens or closes; a change of sides
          alone is slideReorderedColumns). */}
      <div
        ref={sessionsAreaCombinedRef}
        className={`main-page-sessions-area${sessionColumns.length === 0 && !triagePanelOpen ? ' collapsed' : ''}`}
        style={sessionColumns.length > 0 || triagePanelOpen ? { ...homeRowFloor, width: `${sessionAreaShown}%` } : homeRowFloor}
      >
        {triagePanelOpen && (
          <div
            className="main-page-session-column"
            key="__triage__"
            style={colCount >= 2 ? { ...homeRowFloor, flex: `0 1 ${renderWeights[0] ?? 0}%` } : homeRowFloor}
          >
            <TriagePanel
              onClose={handleCloseTriage}
              taskId={triageTaskId ?? undefined}
              onSessionClick={handleSessionClick}
            />
          </div>
        )}
        {/* A column is keyed by columnKey(slot), which an in-place id swap (a prefix
            adopting its full id, pending -> real, draft -> launch, plan -> exec) keeps:
            the column element stays, so auto-animate never plays the swap as a
            remove + insert under a click. The panel inside is keyed by the id, so it
            still remounts for its new session (tests/web/session-column-key.test.ts);
            with the experiment stable_chat_scrollers on it stays, and keys its own body
            by the id instead, so the chat's scroll box stays the same element.
            The columns are listed in their document order (columnDom), which a change of
            sides never changes, and each stands at its place on screen by its flex `order`
            (twice its index; the dividers take the odd numbers between): React moves a
            keyed child by taking it out of the document, which puts every scroll box in
            it back at its top. */}
        {/* Divider b trades width between the columns at b and b + 1 on screen, whichever those are. */}
        {Array.from({ length: Math.max(0, colCount - 1) }, (_, boundary) => (
          phoneLayout && boundary + 1 !== mobileActiveIdx + (triagePanelOpen ? 1 : 0) ? null : (
            <div key={`split:${boundary}`} className="session-col-resize-handle" style={{ order: boundary * 2 + 1 }} {...colSplitHandleProps(boundary)} />
          )
        ))}
        {columnDom.map((colKey) => {
          const idx = shownColumnKeys.indexOf(colKey);
          const slot = sessionColumns[idx];
          const sid = slot.id;
          const isDraft = isDraftColumnId(sid);
          const draft = isDraft ? draftById.get(sid) : undefined;
          const isPending = isPendingColumnId(sid);
          const qsMeta = isPending ? pendingQuickStartMetaRef.current : null;
          const forkMeta = isPending ? pendingForkMetaRef.current : null;
          const pendingMeta = (qsMeta?.id === sid ? qsMeta : null) ?? (forkMeta?.id === sid ? forkMeta : null);
          const isForkPending = forkMeta?.id === sid;
          // Column widths: one weight per column (summing to 100). A single column
          // stays on the CSS default (flex:1) so it fills the strip. A weight may shrink:
          // a column dragged under its floor (globals.css) takes the room from the others.
          const colIdx = idx + (triagePanelOpen ? 1 : 0);
          const colStyle: React.CSSProperties = colCount >= 2
            ? { ...homeRowFloor, flex: `0 1 ${renderWeights[colIdx] ?? 0}%` }
            : { ...homeRowFloor };
          // Its place on screen (the dividers take the odd numbers between).
          const colOrder = colIdx * 2;
          // Phone: only the open column is on screen, so only it mounts (and fetches).
          if (phoneLayout && idx !== mobileActiveIdx) {
            return <div key={colKey} className="main-page-session-column" data-column-id={sid} data-phone-parked="true" style={{ order: colOrder }} />;
          }
          return (
            <div
              key={colKey}
              className={`main-page-session-column${slot.locked ? ' is-locked' : ''}${idx === mobileActiveIdx ? ' is-mobile-active' : ''}${currentColumn === sid ? ' is-current' : ''}${fadingColumns.has(sid) ? ' is-closing' : ''}`}
              data-column-id={sid}
              style={{ ...colStyle, order: colOrder }}
            >
              {jumpHints && idx < 9 && (
                <JumpBadge
                  label={jumpBadgeLabel(idx + 1, keyEnv)}
                  // The last column is also mod+9's, as in a browser's tabs.
                  alsoLast={idx > 0 && idx < 8 && idx === sessionColumns.length - 1 ? jumpBadgeLabel(9, keyEnv) : undefined}
                />
              )}
              {focusView && sessionTasks && !isDraft && !isPending && (() => {
                const colTask = sessionTasks.get(sid);
                return colTask && !focusView.inScope(colTask.id)
                  ? <FocusColumnCover active={focusView.active} title={colTask.title} />
                  : null;
              })()}
              {isDraft ? (
                // A `draft:` id resolves to NOTHING server-side, so it must never
                // reach SessionPanel (which would fetch it and render "session not
                // found"). Missing row = the draft was just consumed/closed while
                // the column lingers for a tick → render nothing, not a fallback.
                draft ? (
                  <DraftSessionPanel key={sid}
                    draft={draft}
                    autoFocus={sid === focusDraftId}
                    onStart={handleDraftStart}
                    onSaveAsTask={handleDraftSaveAsTask}
                    onClose={closeDraftColumn}
                    phoneLayer={phoneLayout && idx === mobileActiveIdx}
                    onPathChange={handleDraftPathChange}
                    onProjectChange={handleDraftProjectChange}
                    // Start from a project (experiment project_first_start): the row's own writes.
                    onProjectStart={handleDraftRowUpdate}
                    onMetaChange={handleDraftMetaChange}
                    onModeChange={handleDraftModeChange}
                    // "new" badge on a project the launch will auto-create.
                    isKnownProject={isKnownProjectLoaded}
                    // Back-fills the launch pills from what the user types (R9).
                    onAiParse={handleDraftAiParse}
                    // Start Task ⇄ Ask Walnut tab switch. A lead's column is a chat with that lead.
                    onWalnutToggle={draft.orgLead ? undefined : handleDraftWalnutToggle}
                    // More + decision chips (the panel passes them on only
                    // where a plain draft shows them).
                    onTaskFieldChange={handleDraftTaskFieldChange}
                    onReturnFieldToWalnut={handleDraftReturnFieldToWalnut}
                    gateError={draftGateErrors[sid]}
                    onGateErrorClear={clearDraftGateError}
                    restoreImages={draftRestoreImages[sid]}
                    // "Fix Walnut" quick action + where a repair draft runs.
                    onCustomizeWalnut={walnutRepairTarget ? handleCustomizeWalnut : undefined}
                    onOpenAsk={openRecentAsk}
                    repairTarget={walnutRepairTarget}
                  />
                ) : null
              ) : workspacePendingTaskId(sid) ? (
                <LaunchWaitPanel key={sid}
                  queued={workspaceLaunchInfo(workspacePendingTaskId(sid)!).queued}
                  taskId={workspacePendingTaskId(sid)!}
                  initialTask={workspaceLaunchInfo(workspacePendingTaskId(sid)!).task}
                  message={workspaceLaunchInfo(workspacePendingTaskId(sid)!).message}
                  launchError={workspaceLaunchInfo(workspacePendingTaskId(sid)!).error}
                  onClose={() => handleCloseSession(sid)}
                  onSessionReady={(sessionId) => setSessionColumns(prev => replaceSessionColumn(prev, sid, sessionId))}
                />
              ) : isPending && pendingMeta ? (
                <PendingSessionPanel key={sid}
                  taskId={sid}
                  realTaskId={'realTaskId' in pendingMeta ? (pendingMeta as { realTaskId?: string }).realTaskId : undefined}
                  cwd={pendingMeta.cwd}
                  host={pendingMeta.host}
                  hostLabel={'hostLabel' in pendingMeta ? (pendingMeta as { hostLabel?: string }).hostLabel : undefined}
                  label={isForkPending ? 'Forking session…' : undefined}
                  message={'message' in pendingMeta ? (pendingMeta as { message?: string }).message : undefined}
                  initialError={'httpError' in pendingMeta ? (pendingMeta as { httpError?: string }).httpError : undefined}
                  onRetry={!isForkPending && !('gated' in pendingMeta && pendingMeta.gated) ? handleQuickStartRetry : undefined}
                  onClose={() => handleCloseSession(sid)}
                />
              ) : (
                <SessionPanel key={keptChatKey(keptChat, sid)}
                  sessionId={sid}
                  viewPlace="home-column"
                  locked={slot.locked}
                  onToggleLock={handleToggleLockSession}
                  onMinimize={phoneLayout ? undefined : handleMinimizeSession}
                  onTaskCompleted={columnComplete.onTaskCompleted}
                  onClose={handleClosePanel}
                  {...(restoredColumnIdsRef.current.has(sid) ? { onRestoredGone: handleRestoredGone } : {})}
                  onLocateTask={handleLocateTaskById}
                  onOpenTaskDetail={handleOpenTaskDetailById}
              onSessionClick={handleSessionClick}
                  onSessionReplaced={handleSessionReplaced}
                  onOpenForkDraft={handleOpenForkDraft}
                  phoneLayer={phoneLayout && idx === mobileActiveIdx}
                  phoneDeepLinkBaseUrl={phoneDeepLinkBase}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Nothing open beside the task panel: the room says what it is for and the next step,
          never a blank two thirds of the window. */}
      {homeRowEmpty && (
        <HomeEmptyPane onNewTask={handleToolbarOpenLauncher} />
      )}

      </div>{/* end .main-page-content-row */}

      {/* FocusDock — inside right column, below chat+sessions */}
      {focusBar.visible && <FocusDock focusBar={focusBar} onQuickAddToFocus={handleQuickAddToFocus} />}

      </div>{/* end .main-page-right */}

      {/* Full-screen task detail — shared by TodoPanel clicks AND the Session panel
          kebab "Task detail" item (both drive focusedTask). suppressDetail (set by
          openDetail:false focus calls, e.g. locating a task) keeps it closed. */}
      {!focusedTask && outsideTask && (
        <OutsideTaskDetail
          key={outsideTask.id}
          task={outsideTask}
          onClose={() => setOutsideTask(null)}
        />
      )}
      {focusedTask && !suppressDetail && (
        <TaskDetailModal
          task={focusedTask}
          allTasks={tasks}
          onClose={handleClearFocus}
          onOpenTriageForTask={handleOpenTriageForTask}
        />
      )}

      {/* Session finder — page-level overlay so ⌘⇧O works even with the chat
          column collapsed. Opens the picked session as a home column. */}
      <SessionSearchPanel
        open={sessionSearchOpen}
        onClose={() => setSessionSearchOpen(false)}
        onOpenSession={handleToggleSession}
      />

    </div>
    </>
  );
}

/** A column's number while the jump modifier is held: just under its header (whose rows are
 *  all buttons), at the top of the transcript, for the moment the key is held. */
function JumpBadge({ label, alsoLast }: { label: string; alsoLast?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    const column = ref.current?.parentElement;
    const header = column?.querySelector<HTMLElement>('.session-panel-header');
    setTop(column && header ? header.getBoundingClientRect().bottom - column.getBoundingClientRect().top + 6 : 6);
  }, []);
  return (
    <div ref={ref} className="session-jump-badge" aria-hidden="true" style={top === null ? { visibility: 'hidden' } : { top }}>
      <kbd>{label}</kbd>
      {alsoLast && <kbd className="session-jump-badge-last">{alsoLast}</kbd>}
    </div>
  );
}
