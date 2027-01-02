import { countRender, countRenderOf } from '@/utils/render-count';
import { LoadingState } from '@/components/common/EmptyState';
import { useCoalescedRefresh } from '@/hooks/useCoalescedRefresh';
import { modalCovers, useModalOverlay } from '@/hooks/useModalOverlay';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { useShownReadLane } from '@/hooks/useShownReadLane';
import { sameJson } from '@/utils/same-json';
import { useState, useContext, useEffect, useLayoutEffect, useCallback, useRef, useMemo, lazy, Suspense, type ReactNode, type MouseEvent as ReactMouseEvent, type MutableRefObject, type CSSProperties, memo } from 'react';
import { useHeldState } from '@/hooks/held-state';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { useResetOnChange } from '@/hooks/useResetOnChange';
import { RegionErrorBoundary } from '@/components/common/RegionErrorBoundary';
import { isShown, RouteShownSignalContext, whileShown } from '@/contexts/RouteShownContext';
import { stableHtml } from '@/hooks/useStableHtml';
import { PauseGlyphIcon, PlayGlyphIcon, WarningTriangleIcon } from '@/components/common/PhoneIcons';
import { ContextFullBanner } from './ContextFullBanner';
import { turnOnItsWay } from './send-acceptance';
import { needsContextRecovery } from '@/utils/context-full';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { copyTextDeferred } from '@/utils/clipboard';
import { SessionChatHistory } from './SessionChatHistory';
import { KeptBox, keptChatKey, useKeptChain, useKeptChatScrollers } from '@/components/common/KeptBox';
import { PANEL_CHAIN, type KeptPanel } from './kept-chat';
import { SessionSupervisionBar, useSessionSupervision } from './SessionSupervisionBar';
import { CronPill } from './CronPill';
import { TriggerPill } from '@/components/routines/TriggerPill';
import { WatchButton } from '@/components/tasks/WatchToggle';
import { SubtaskPill } from '@/components/tasks/SubtaskPill';
import { SessionTags } from './SessionTags';
import { LeaderPill } from '@/components/tasks/LeaderPill';
import { PrPill } from '@/components/tasks/PrPill';
import { CronJobsCard } from './CronJobsCard';
import { stopNeedsConfirm, stopSupervisedSession } from '@/stores/session-supervision-store';
import { SessionNotesPill, SessionNotesBar, useSessionNote } from './SessionNotes';
import { OutputModePill } from './OutputModePill';
import { useSessionPins } from '@/hooks/useSessionPins';
import { SessionPinsContext } from '@/contexts/SessionPinsContext';
import { SessionCommentsContext, type SessionCommentsApi } from '@/contexts/SessionCommentsContext';
import { useSessionComments } from '@/hooks/useSessionComments';
import { composeForSend, DOC_COMMENTS_HINT, HINT_CONTEXT_STORE_TIMEOUT_MS } from '@/utils/passage-comments';
import { dropPendingHint, hasPendingHint, hasPendingHintsSource, setPendingHints } from '@/utils/pending-hints';
import { apiPost } from '@/api/client';
import { PendingCommentsTray } from './PendingCommentsTray';
import { usePanelThreads } from '@/hooks/useSessionThreads';
import { SessionThreadsContext } from '@/contexts/SessionThreadsContext';
import { releaseSelectionHold, requestSelectionHold } from '@/utils/selection-hold';
import { useLatestUpdateEntry } from './useLatestUpdateEntry';
import { showChatRow } from '@/utils/chat-row-jump';
import { ThreadToastProvider } from './ThreadPanelToast';
import { ThreadToastBridge } from './ThreadStackFrame';
import { ThreadModePill } from './ThreadModePill';
import { useChatCardsView } from './chat-cards-mode';
import { ThreadTreeDrawer } from './ThreadTreeDrawer';
import { SessionRewindContext, type SessionRewindApi } from '@/contexts/SessionRewindContext';
import { SessionRewindDialog } from './SessionRewindDialog';
import { SessionBudgetStatus, SessionUsageDialog } from './SessionUsageDialog';
import { SessionUsageOpenContext, useSessionBudgetUsage } from '@/hooks/useSessionBudgetUsage';
import { useClickedPathOpener, locateClickedPath, missingPathLine, type ClickedPathTarget } from '@/hooks/useClickedPathOpener';
import { sessionScope } from '@/utils/file-view-state';
import { SessionCodeView } from './SessionCodeView';
import { SessionWebView, activeLocalPort, type WebViewRequest } from './SessionWebView';
import { SessionServersChip } from './SessionServersChip';
import { useSessionServers } from '@/hooks/useSessionServers';
import { classifyServiceHref, consoleCanEmbedServices, primeKnownServiceHosts } from '@/utils/service-link';
import { sessionGitStore, useSessionGitGlance } from '@/stores/session-git-store';
import { changedChipTitle } from '@/utils/git-glance-text';
import '@/styles/git-glance.css';
import { KANBAN_COLLAPSE_CHAT_BELOW } from '@/components/board/kanban/kanban-contract';
import { MenuCaret } from '@/components/controls';

/**
 * The split view's panes, each loaded the first time it opens: the editors, the terminal and the
 * Board weigh about 1.5 MB, and a session panel that only chats (the browser side panel, a
 * pop-out) never opens most of them (popout/popout-views.ts). The console has most of them loaded
 * by its other pages already.
 */
const SessionFileExplorer = lazy(() => import('./SessionFileExplorer').then((m) => ({ default: m.SessionFileExplorer })));
const SessionTerminal = lazy(() => import('./SessionTerminal').then((m) => ({ default: m.SessionTerminal })));
/** The views the terminal docks under, by the name its "Show with ..." button says. */
const DOCK_VIEW_LABEL: Partial<Record<SessionSplitView, string>> = { changed: 'Changed', files: 'Files', web: 'Web' };
const SessionChangedTab = lazy(() => import('./SessionChangedTab').then((m) => ({ default: m.SessionChangedTab })));
const SessionInboxPane = lazy(() => import('@/components/inbox/SessionInboxPane').then((m) => ({ default: m.SessionInboxPane })));
const TaskBoardPane = lazy(() => import('@/components/board/TaskBoardPane').then((m) => ({ default: m.TaskBoardPane })));
const SessionThreadsPane = lazy(() => import('./SessionThreadsPane').then((m) => ({ default: m.SessionThreadsPane })));
const ThreadsOnlyView = lazy(() => import('./ThreadsOnlyView').then((m) => ({ default: m.ThreadsOnlyView })));
import { useSessionLetters } from '@/hooks/useSessionLetters';
import {
  consumeSessionInboxLink, SESSION_INBOX_LINK_EVENT,
} from '@/components/inbox/session-inbox-link';
import { buildPassagePrefill, buildSelectionPrefill, buildTerminalPrefill, displayPathForPrefill } from './diffPrefill';
import { TerminalDock } from './TerminalDock';
import { TerminalUnavailableView } from './HostFeatureUnavailable';
import type { TerminalPathLink } from './terminal-links';
import type { SessionSplitView } from './sessionSplitView';
import { ICON_INFO, ICON_ROBOT, ICON_EXPAND, ICON_COLLAPSE, ICON_CLOSE, ICON_LOCATE, ICON_EYE, ICON_LOCK, ICON_UNLOCK, ICON_PANEL_RIGHT, ICON_PANEL_RIGHT_FILLED, ICON_TERMINAL, ICON_REFRESH, ICON_SKIP_FORWARD } from '../common/Icons';
import { FitButton, HeaderFitMore, useHeaderFit } from '@/components/common/HeaderFit';
import { openPopout } from '@/popout/openPopout';
import { locateTaskOnHome } from '@/utils/open-session';
import { UserMessagesSummary } from './UserMessagesSummary';
import { typedUserText } from '@open-walnut/history-injected-banner';
// PlanPreviewSection replaced by inline plan popover in meta bar
import { ChatInput } from '@/components/chat/ChatInput';
import { SavedStrip } from '@/components/chat/SavedStrip';
import { useSavedMessages } from '@/hooks/useSavedMessages';
import { keepCommandFirst } from '@/components/chat/leading-command';
import { placePrefill, type PrefillMode } from '@/components/chat/prefill-place';
import { SideQuestionDrawer } from '@/components/sessions/SideQuestionDrawer';
import { SESSION_NOTE_LABEL, SIDE_CHAT_LABEL } from '@/components/chat/composer-words';
import { useLabelReader } from '@/hooks/useEntityLabels';
import { useAgentFileOpener, useSessionTextRender } from '@/hooks/useAgentFileOpener';
import { useEntityClickHandler } from '@/hooks/useEntityClickHandler';
import { useOpenTask } from '@/hooks/useOpenTask';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { renderMarkdownWithRefs } from '@/utils/markdown';
import { useSessionSend } from '@/hooks/useSessionSend';
import { useQueuedEditRescue, withOpenEdits } from '@/hooks/useQueuedEditRescue';
import { onFollowedSend, takeFollowedArrival } from '@/hooks/followed-send';
import { handedBackByRow, handedBackOf, type QueuedCancelledWire } from '@/hooks/handed-back';
import { useGivenBack } from '@/hooks/useGivenBack';
import type { ComposerAttachment } from '@/components/common/composer-attachments';
import { useSlashCommands } from '@/hooks/useSlashCommands';
import { useSessionHistory } from '@/hooks/useSessionHistory';
import { observeSessionOpen } from '@/utils/session-open-latency';
import type { ImageAttachment } from '@/api/chat';
import { settleConfirmedDrafts, shownDraft, writeDraft, type DraftOrigin } from '@/utils/drafts';
import { followDraft } from '@/utils/followed-draft';
import { useEvent } from '@/hooks/useWebSocket';
import { fetchSession, peekSessionRecord, keepSessionRecord, executePlanContinue, executePlanSession, restartSession, recheckSession, investigateSession, type ContinueInNewFolderResult } from '@/api/sessions';
import { FolderGoneBanner } from './FolderGoneBanner';
import { SessionActionStrip } from '@/components/actions/SessionActionStrip';
import { ChatUndelivered, noteThrown, useUndelivered } from '@/components/org/undelivered-answers';
import { unseenBelow } from '@/components/org/had-on-screen';
import { useCardOver } from '@/components/org/card-over-chat';
import { SessionBrowserChip } from './SessionBrowserChip';
import { useBrowserView } from './useBrowserView';
import { UsageLimitBanner, UsageLimitContinuedNote, useContinuingAfterLimit } from './UsageLimitBanner';
import { EngineFallbackBanner, showsEngineFallback } from './EngineFallbackBanner';
import { useFallbackModels } from '@/components/settings/sections/FallbackEngineRow';
import { LaunchSourceNote } from './LaunchSourceNote';
import { EngineMark } from './ModelPicker';
import { engineName } from '@/components/settings/sections/DefaultEngineRow';
import { launchSourceRows, sessionLaunchFrom } from '@/utils/launch-source';
import { formatModelName } from '@/utils/model-name';
import { isFolderGoneReason } from '@/utils/folder-gone';
import { terminalPrewarm } from '@/api/terminal';
import { log } from '@/utils/log';
import { traceInteraction } from '@/utils/interaction-timer';
import { clearSessionCaches } from '@/cache/session-cache';
import { runWhenVisible } from '@/utils/page-visibility';
import { buildInvestigationClip } from '@/utils/investigation-clipboard';
import { fetchTask, updateTask } from '@/api/tasks';
import { readTaskRecord, taskViewState } from './task-view-state';
import { TaskViewWaiting } from './TaskViewWaiting';
import { EditableSessionTitle } from './EditableSessionTitle';
import { useFocusBarActions, useTaskPinTier } from '@/contexts/FocusBarContext';
import { useStoreTask, useTaskStoreActions } from '@/contexts/TasksContext';
import type { FocusTier } from '@/api/focus';
import { fullTime, timeAgo } from '@/utils/time';
import { SessionForkButton } from './SessionForkButton';
import { HEADER_TOOL_CLASS, headerPlanFacts, headerTaskPresence, recordGateReason, TASK_SLOT_IDS, TASK_SLOT_SPACER } from './header-record-gate';
import { useTaskControlSlot } from './useTaskControlSlot';
import { useBoardTab } from './useBoardTab';
import { copyAfterTaskEvent, noteShownTask, panelTaskCopy } from './panel-task-copy';
import { SessionKebabSection, type SessionViewItemsProps } from './SessionKebabSection';
import { SessionMenuOpen } from './SessionMenuOpen';
import { PinnedSessionFacts } from './SessionMetaFacts';
import { ComposerModelPill } from './ComposerModelPill';
import { useCompactContext, useIdleCompacting } from './CompactContext';
import { factsFromHistory } from './compact-offer';
import { ComposerControlsBar, type ComposerControl, type ComposerControlsBarHandle } from '@/components/chat/ComposerControlsBar';
import { SESSION_MODE_LABELS } from '@open-walnut/core';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { TaskQuickActions } from './TaskQuickActions';
import { TransferLinks } from '../transfer/TransferLinks';
import { transferPlusAction } from '../transfer/transfer-plus-action';
import { useCanOpenTransfer } from '../transfer/transfer-events';
import { usePhoneBarSlot, usePhoneLayerWithBar, scrollToLatestTurnStart } from './phone-session-layer';
import { isPhoneLayout, usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useSheetInHost } from '@/hooks/useSheetInHost';
import { useHomeTaskTitleForSession } from '@/components/tasks/phone-row-behavior';
import { PhoneSessionHeaderRows } from './PhoneSessionHeaderRows';
import { createPortal } from 'react-dom';
import { phoneSessionLabel } from '@/utils/phone-session-label';
import { usePendingCardTool } from '@/hooks/usePendingCardTool';
import '@/styles/phone-session.css';
import { useFullscreen, useSheetPlace } from '@/hooks/useFullscreen';
import { SheetWidthEdges } from './SheetWidthEdges';
import { fullscreenPlace } from '@/hooks/fullscreen-owner';
import { usePanelView, TERMINAL_DOCK_VIEWS, withPanelApp, withPanelAppDoc } from './panel-view';
import { SessionPluginAppPane, useSessionPaneApps } from './SessionPluginAppPane';
import { SESSION_APP_OPEN_EVENT, sessionAppOpenRequest } from './session-app-open';
import { useResizablePanel } from '@/hooks/useResizablePanel';
import { useHeightVar } from '@/hooks/useHeightVar';
import { useSessionPlan } from '@/hooks/useSessionPlan';
import { PlanContentContext } from '@/contexts/PlanContentContext';
import { SessionRetryButton } from './SessionRetryButton';
import type { SessionPassageComment, SessionRecord, SessionThreadMeta, TaskPhase } from '@/types/session';
import { useEnabledModes } from '@/hooks/useEnabledModes';
import { getErrorSuggestion } from '@/utils/error-suggestions';
import { SessionHostDownBanner, SessionHostErrorText, useSessionHostHasProblem } from './SessionHostErrorBar';
import { ErrorSuggestionLink } from '@/components/common/ErrorSuggestionLink';
import { useResolvedSessionRecord, useSessionSettings, useSessionStatus } from '@/hooks/useSessionStatus';
import { ComposerThreadPill } from './ComposerThreadPill';
import { useHostStatusOf } from '@/hooks/useHostStatus';
import type { HostStatus } from '@/api/hosts';
import { applySessionSettings, sessionReplaced } from '@/stores/session-status-store';
import { changeSessionMode } from '@/components/sessions/session-mode-change';
import { useSessionControls } from '@/hooks/useSessionControls';
import { useEngineCatalog } from '@/hooks/useEngineCatalog';
import { useEngineSettingsEntry } from './useEngineSettingsEntry';
import { engineCaps } from '@/utils/engine-capabilities';
import { EngineSwitchLine, leavingNote, useEngineSwitchPick, STOPS_TURN } from './EngineSwitch';
import type { SessionEffort } from '@open-walnut/core';
import { minimizeHandler } from './panel-minimize';
import { FileOpenHostContext, markFileOpenHost, type FileOpenHost } from '@/utils/file-open-host';
import type { OpenFileRequest } from '@/utils/open-anywhere';
import { infraStopCause } from '../../../../src/core/session-error-kind';
import { taskNeedsAction, taskUserState } from '@/utils/session-status';
import { nextSessionControlValue, SessionControlPills, sessionModeLabel } from './SessionControlPills';
import { PermissionModeMenu } from './PermissionModeMenu';
import { useNotificationActions } from '@/contexts/notifications';
import { useConfirm } from '@/hooks/useConfirm';
import { setActiveSession } from '@/stores/active-session';
import { markDeniedByMessage } from '@/stores/permission-request-store';
import { useTaskUndo } from '@/undo/TaskUndoContext';
import { PodWakingLine, usePodLineSaysWhy } from '@/components/pods/PodWakingLine';
import { COMPOSER_FOCUS_EVENT, COMPOSER_INSERT_EVENT, leadStoredDraft, sessionDraftKey, type ComposerFocusDetail, type ComposerInsertDetail } from '@/utils/composer-insert';
import { ROOT_THREAD_KEY } from '@/utils/thread-tree';
import { startsWithWaitUntil, waitUntilPrefix, WAIT_UNTIL_LABEL, WAIT_UNTIL_TITLE } from '@/utils/wait-until';
import { WAIT_UNTIL_ICON } from '@/components/tasks/TaskStatusControl';
import { WaitingChip } from '@/components/tasks/WaitingChip';
import { useTriggerPickerEntry } from './useTriggerPickerEntry';
import { MacAwayComposer } from '@/components/layout/AwayLine';
import { useMacSessionAway } from '@/hooks/useLeaderPresence';
import { leaderText } from '@/api/leader-presence';
import type { PlusMenuAction } from '@/components/chat/plus-menu-actions';
import { useMainQuickPlusActions } from '@/components/org/useMainQuickPlusActions';
import { SessionHeaderMoreMenu, SessionHeaderToolRow } from './SessionHeaderMore';
import type { ArtifactsInMenu } from './SessionArtifactsRow';
import { SessionHeaderLabels, type LabelsInMenu, type LabelsOpener } from './SessionHeaderLabels';
import { titleRowBandProps, useTitleRowTight } from './useTitleRowTight';
import { NoticeToken, PanelNotice } from './PanelNotice';
import { useSessionPanelCloses } from './session-panel-closes';
import { autoDenialWords } from './auto-denial-words';
import '@/styles/session-header-fit.css';
import '@/styles/session-plain-chat.css';
import '@/styles/session-scroll-glass.css';
import { IslandHostContext, type IslandHost } from '@/components/chat/island-host';
import { MessageAboutContext } from './message-about';
import { ReplyThreadContext, type ReplyThreadHost } from './reply-thread-line';
import { noteChatReadsWritten } from '@/cache/written-answers';
import { ChatCardReplyRow } from './chat-card-reply-row';
import { ThreadRefCard } from '@/components/org/ThreadRefCard';
import { backingNode } from '@open-walnut/thread-groups';
import { keepsThreads, threadsLeader } from '@open-walnut/keeps-threads';
import { dropSavedColumn } from '@/utils/layout-record';
import { useTreeSplit } from '@/hooks/useTreeSplit';
import { answeringPages, paneColumns, type NavRetarget } from '@/utils/tree-split-state';
import { siblingRows } from '@/utils/tree-sibling';
import { TreeSplitDivider } from './TreeSplitDivider';
import { TreeSiblingDivider } from './TreeSiblingDivider';
import { ThreadPathBar } from './ThreadPathBar';
import { TreeSplitLeft } from './TreeSplitLeft';
import { SessionReaderPane } from './SessionReaderPane';
import { SessionReaderContext } from './reader-split';
import { useReaderSplit } from './useReaderSplit';
import { experimentalOn, useExperimental, useThreadsKnown, useThreadsOn } from '@/hooks/useExperimental';
import { writeAfterPaint } from '@/utils/write-after-paint';
import { useVoiceConversation } from '@/hooks/useVoiceConversation';
import { useVoiceElsewhere, useVoiceEndsWithExperiment } from '@/hooks/useVoiceElsewhere';
import { VoiceKeys, VoiceReadingLine, VoiceNotice, VoiceTalkButton } from './VoiceConversationBar';
import { placeKeyOf } from './reading-place';
import { TreeHalfContext, type TreeHalf } from './tree-half-context';
import { pathBarHeading, pathBarLevelItems, pathBarSegments } from './tree-path-model';
import { createTimelineShare } from './timeline-share';
import { workspaceOf } from '@/components/workspaces/workspace-text';
import { ShortcutHint } from '@/keyboard/ShortcutHint';
import { usePureLeaderRow } from './use-pure-leader-row';
import { THREADS_SWITCH_PATH, askThreadsView, setTaskThreads, setTaskThreadsMode, takeThreadsViewAsk, threadsKeptBy, threadsModeChoice, threadsModeOf, threadsOffered, threadsPickEffect, useThreadsViewAskTick, type ThreadsPick } from './session-threads-model';
import { noteOnlySend } from './threads-only-sends';
import type { PlusMenuChoice } from '@/components/chat/plus-menu-actions';
import { orgThreadsNow } from '@/components/org/useOrgThreads';
import { ThreadsChip } from './ThreadsChip';
import { ThreadsOfChat } from './threads-of-chat';
import '@/components/org/done-kind-switch';
import '@/styles/session-threads.css';
import { recordVisit } from '@/api/page-visits';
import { MinimizeKey } from './MinimizeKey';
import { modelFromStatusEvent, newModelBackfill, type ModelBackfill } from './model-backfill';

/**
 * Below this viewport width a split view opens with the chat column collapsed:
 * the content pane and the 280px-floor chat column don't both fit, and half a
 * letter is worse than one click on "show chat".
 */
const SPLIT_MIN_WIDTH = 900;

/**
 * Below this window width a file and the chat do not both fit: the phone layout shows one of
 * them (its width in usePhoneLayout.ts), and a frame that is no phone but as narrow (the browser
 * extension's side panel) has no room for two either.
 */
const FILE_BESIDE_MIN_WIDTH = 769;

/**
 * The Board pane's width once its view opens with the chat beside it: the panel
 * goes full screen (96vw, `.open-walnut-fullscreen.is-changed-open`) and the chat
 * column takes `chatPct`% of it, at least 280px, plus the 1px divider.
 */
/** The Changed view (a file tree beside a diff) opens without the chat when the chat would leave it
 *  narrower than this: the width two code columns need (SessionDiffView's AUTO_SPLIT_MIN_W). */
const CHANGED_COLLAPSE_CHAT_BELOW = 720;
function boardPaneWidthWithChat(windowWidth: number, chatPct: number): number {
  const panel = windowWidth * 0.96;
  return panel - Math.max(280, (panel * chatPct) / 100) - 1;
}
/** How long a hidden (kept-alive) VS Code view survives before it is unmounted. */
const CODE_VIEW_HIDDEN_TTL_MS = 10 * 60_000;
/** No comments waiting on a page (one array, so a page's memo holds). */
const NO_COMMENTS: SessionPassageComment[] = [];
/** Keys that are not typing, so pressing one alone never marks the task read. */
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn', 'OS']);

interface SessionPanelErrorBoundaryProps {
  sessionId: string;
  /** What "Close panel" does after a crash: a column closes itself, the embedded
   *  slot hides itself. Absent = no recovery button. */
  onClose?: (sessionId: string) => void;
  /** A COLUMN's close also drops the persisted home column layout, so the crash
   *  is not restored on the next load. An embedded panel is not in that layout
   *  and must leave it alone (its Close would otherwise wipe the user's unrelated
   *  session columns). */
  clearsColumnLayout: boolean;
  children: ReactNode;
}

/** The whole panel's crash stays in its column, with Retry (RegionErrorBoundary). */
function SessionPanelErrorBoundary({ sessionId, onClose, clearsColumnLayout, children }: SessionPanelErrorBoundaryProps) {
  return (
    <RegionErrorBoundary
      region="session-panel"
      ids={{ sessionId }}
      resetKey={sessionId}
      className="session-panel"
      message="Something went wrong loading this session."
      // The column's × (NoticeClose): only this column leaves the saved strip; the other columns and the pins stay.
      {...(onClose ? {
        closeLabel: 'Close panel',
        onClose: () => {
          if (clearsColumnLayout) { dropSavedColumn('homeColumns', sessionId); dropSavedColumn('phoneColumns', sessionId); }
          onClose(sessionId);
        },
      } : {})}
    >
      {children}
    </RegionErrorBoundary>
  );
}

/** The plan dialog's Escape, scroll lock and nesting: the shared modal hook, mounted while the dialog is. */
function PlanModalEscape({ onClose }: { onClose: () => void }) {
  useModalOverlay(onClose);
  return null;
}

/** Plan markdown in the popover, rendered and opened as its writer's (the panel's own, or the from-plan source). */
function PlanPopoverContent({ content, writerSessionId, cwd, sessionId, sessionHost, onSessionClick, onFileOpen }: {
  content: string;
  writerSessionId: string;
  cwd?: string;
  sessionId: string;
  sessionHost?: string;
  onSessionClick?: (sessionId: string) => void;
  onFileOpen?: (path: string, line?: number) => void;
}) {
  const foreign = writerSessionId !== sessionId;
  const own = useSessionTextRender({ sessionId, sessionHost, sessionCwd: cwd });
  const writer = useAgentFileOpener(foreign ? { sessionId: writerSessionId } : undefined);
  const render = foreign ? writer.render : own;
  const labels = useLabelReader();
  const html = useMemo(
    () => labels.read(() => renderMarkdownWithRefs(content, render.cwd, render.host, render.images ? undefined : { inlineImages: false })),
    [content, render.cwd, render.host, render.images, labels],
  );
  // Own plan: the panel's opener; another writer's: strictly that writer's machine.
  const onClick = useEntityClickHandler(
    onSessionClick,
    foreign ? writer.onFileOpen : onFileOpen,
    foreign ? writer.fileHost : sessionHost,
    foreign ? writer.fileSessionId : sessionId,
    foreign ? writer.refusesAll : undefined,
  );
  return (
    <div
      className="markdown-body"
      onClick={onClick}
      dangerouslySetInnerHTML={stableHtml(html)}
    />
  );
}

/** A just-launched session's record lands when the daemon confirms the spawn.
 *  Poll a 404 for ~15s (local ≈1s, remote SSH can be 10s+) before giving up. */
const MISSING_SESSION_RETRIES = 30;
const MISSING_SESSION_RETRY_MS = 500;

/**
 * Connectivity recheck claim — ONE request per session per open, shared by every
 * panel instance. The same session can be mounted in two columns and React can
 * remount a panel (StrictMode double-invoke, column reshuffle), so the guard has
 * to live outside the component; the cooldown is what still allows a genuine
 * later re-open to ask again.
 */
const RECHECK_COOLDOWN_MS = 60_000;
const recheckClaimedAt = new Map<string, number>();

function claimRecheckSlot(sessionId: string): boolean {
  const now = Date.now();
  if (now - (recheckClaimedAt.get(sessionId) ?? 0) < RECHECK_COOLDOWN_MS) return false;
  // Bounded: a tab left open for days must not keep an entry per session ever seen.
  if (recheckClaimedAt.size > 200) {
    for (const [sid, at] of recheckClaimedAt) {
      if (now - at > RECHECK_COOLDOWN_MS) recheckClaimedAt.delete(sid);
    }
  }
  recheckClaimedAt.set(sessionId, now);
  return true;
}

/** Why the host cannot open a terminal now (its status frame's `terminal: false`), or null. */
function terminalBlockedWhyOf(status: HostStatus | undefined): string | null {
  return status?.terminal === false ? (status.terminalWhy ?? 'This host cannot open a terminal right now') : null;
}

interface SessionPanelProps {
  sessionId: string;
  /**
   * Where the panel is hosted (`home-column`, `ask-slot`, `org-node`, `plugin:<id>`, ...).
   * With the session it names the panel's place (useSheetPlace): its view (panel-view.ts) and
   * the tab's full screen are kept per place, so a panel that mounts again shows what it showed.
   */
  viewPlace: string;
  /** Stable close handler — receives the sessionId so the parent can identify
   *  which panel to close (a column removes itself; the embedded slot hides
   *  itself). Optional: without it the header renders no × and no recovery
   *  Close. */
  onClose?: (sessionId: string) => void;
  /**
   * The id came back from a saved layout or the address (a reload, a restart, a Demo reset),
   * not from a click. When it resolves to no session, the panel calls this and draws nothing,
   * so the host closes it, instead of the "Session not found" card a link to a gone session
   * gets: a saved column whose session is gone is not news to show (D05).
   */
  onRestoredGone?: (sessionId: string) => void;
  /**
   * Rendered INSIDE another surface (the home page's Ask Walnut slot) rather than
   * as a session column. The panel behaves exactly like a column's — close (the
   * host decides what closing means: the slot hides itself), popout, fullscreen,
   * and the kebab's Locate all stay. The ONE control hidden is lock: it pins a panel within the
   * column rotation, and there is no rotation here.
   */
  embedded?: boolean;
  /**
   * Rendered inside another surface (an Org node's card). A nested column has no split and no
   * fullscreen of its own: the view chips, expand and popout are hidden, a view
   * request opens the task in its own column, a file opens in a new tab beside this
   * session's chat (a subagent's pane: beside the chat it is drawn in), and the × means
   * Back (onClose).
   */
  inset?: boolean;
  /**
   * Rendered at the start of the TITLE row, before the phase icon: the one spot
   * the host surface may put its own control (the Ask Walnut slot's ≡ session
   * switcher). The title row, not the chips row: the title ellipsizes to make
   * room, whereas the chips row wraps, and a leading button there pushed the
   * time-ago onto its own line in a narrow slot. Hidden in fullscreen, where the
   * panel is an overlay and a drawer opened from it would land behind it.
   */
  headerLeading?: ReactNode;
  /** Put the caret in the composer once, on mount: a host that opened this panel for someone about
   *  to type (an Ask drawer in Ask mode). */
  focusComposer?: boolean;
  /** Open the Inbox tab each time this turns to a new non-zero value: a host that sends the user to
   *  this session's letter (the Org page's Answer). Unlike the window-wide deep link, no other panel
   *  of the session hears it (a hidden Home column would go fullscreen over the page). */
  inboxRequest?: number;
  /** The host's own way to put a file beside this chat (its Threads, Brief and Board stand next to the
   *  panel, not in it): filled with the panel's opener while it is mounted. */
  fileHostRef?: MutableRefObject<FileOpenHost | null>;
  /** A file to show beside the chat once, as the panel's session is known (a pop-out opened for it). */
  initialFile?: OpenFileRequest;
  /** Whether this panel is locked — pinned to the rightmost region, not evicted by new sessions. */
  locked?: boolean;
  /** Toggle the lock state. Parent re-orders slots so locked panels sit on the right. */
  onToggleLock?: (sessionId: string) => void;
  /** Minimize to the app's taskbar, for a host that takes the panel away itself (Home's
   *  columns leave the strip). Every other panel minimizes by default (minimizeHandler):
   *  the session joins the taskbar and the panel closes when its host gave a close. */
  onMinimize?: (sessionId: string) => void;
  /** The person completed this panel's task from its header (the ring or the status menu). The
   *  home page's column answers by closing itself. Not called while the panel is fullscreen. */
  onTaskCompleted?: (sessionId: string, info: { taskId: string; from: TaskPhase; title?: string }) => void;
  /** The kebab's Locate row: find this panel's task in the task panel. Its session is
   *  already on screen, so unlike a task link (useOpenTask) it must not open (and so reorder)
   *  any column. Absent: an inset panel opens its task's column, any other finds it on Home. */
  onLocateTask?: (taskId: string) => void;
  /** Open the task's full-screen detail modal (shared with the home task panel). */
  onOpenTaskDetail?: (taskId: string) => void;
  onSessionClick?: (sessionId: string) => void;
  /** Called when "Clear Context & Execute" creates a new session — receives (oldId, newId). */
  onSessionReplaced?: (oldSessionId: string, newSessionId: string) => void;
  /** Fork opens a pre-bound draft column (the shared "+" surface) — this is
   *  MainPage's openDraftColumn, narrowed to the fork seed shape. */
  onOpenForkDraft?: (seed: {
    forkOf: { sessionId: string; title?: string };
    cwd: string; host: string | null; hostLabel?: string;
    project?: string; model?: string; cwdPinned: true;
  }) => void;
  /** Phone layout: this panel is the one open over the home screen, so it is a
   *  phone layer ('session:<id>') whose bar is the top bar (phone-session-layer). */
  phoneLayer?: boolean;
  /** Phone deep link on first load: back from the layer lands here (C26). */
  phoneDeepLinkBaseUrl?: string;
  /** Phone: the host surface is the layer (the Ask Walnut slot's 'chat'); the
   *  panel only hides its header and puts its kebab into that layer's bar. */
  phoneHostSlot?: string;
  /** The host draws this panel's header (the Org page's node header), so the
   *  header stays one line: the panel's own two header rows take no room, and its status
   *  badge, its wait and its kebab are drawn into this element instead, the kebab led by the header's
   *  view rows (Changed, Files, Terminal, Board, Plan). Not on a phone layer, which has its own bar. */
  headerSlot?: HTMLElement | null;
  /** With headerSlot: the kebab's Board row opens the host's Board instead of this panel's own. */
  onHostBoard?: () => void;
  /** With headerSlot: the state pills (the wait, Trigger, the team, the Threads view key) are the kebab's
   *  first row instead of the header line's, so a narrow host keeps only the kebab at its right (the Org
   *  node under 640 px). */
  headerPillsInMenu?: boolean;
  /** What an empty conversation says instead of "No conversation history found" (a router's page: why it is empty). */
  emptyHistory?: ReactNode;
  /** The host shows this task's Threads beside the chat (the Org page's side bar): the top of the chat
   *  draws none of them again, as with its own Threads view open. */
  threadsBeside?: boolean;
  /** Whether the conversation has anything to show, once its history has answered (SessionChatHistory). */
  onHistoryShown?: (hasContent: boolean) => void;
  /**
   * A plain chat (the browser side panel's Ask, about the page the person is on): the
   * conversation and a composer, nothing of a coding session. No header (the host has its
   * own), no mode, model or "+" session controls, no slash commands, no unread tint on the
   * composer, and the live turn reads "Walnut is thinking…". Every other host leaves it off.
   */
  plainChat?: boolean;
  /** A host's pill in the composer, above the text (the side panel's page selection that goes
   *  with the next message). A question thread's own target pill wins over it. */
  composerPill?: ReactNode;
  /** In plain chat: the host's controls in the composer's bottom row, after its "+" (the side
   *  panel's page and Act in tab chips). */
  composerBar?: ReactNode;
}

/** Whether the engine draws ::-webkit-scrollbar, whose track margins are what keep the
 *  2026-09-18 rule ("the scroll bar must not run on below it and make people think there is more")
 *  while the chat runs on under its glass chrome (session-scroll-glass.css). Firefox has no track
 *  margin: there the thumb would run on under the composer and the header, so the
 *  chat_glass_edges experiment stays off and the chat keeps its in-flow layout. */
const TRACK_MARGINS = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('selector(::-webkit-scrollbar)');

/**
 * The panel, following its session when another replaces it (an engine switch, a rewind, a
 * plan run, a prefix id): a host that follows passes `onSessionReplaced` and shows the new id
 * itself; for every other host (a plugin page, a drawer, the Org page) the panel shows the new
 * session by itself. Otherwise the host would keep drawing the replaced session with its engines
 * locked, and the switch would look undone.
 */
export const SessionPanel = memo(function SessionPanel(props: SessionPanelProps) {
  const { sessionId, onSessionReplaced } = props;
  const [followed, setFollowed] = useState<{ from: string; to: string } | null>(null);
  // A host that switches sessions forgets the follow, as a panel built again for each did (a kept
  // panel, experiment stable_chat_scrollers, outlives the switch): back on the first session it
  // shows that session, not the one it once followed.
  const keptOn = useKeptChatScrollers();
  const [followedFor, setFollowedFor] = useState(sessionId);
  if (followedFor !== sessionId) { setFollowedFor(sessionId); if (followed && keptOn) setFollowed(null); }
  const shown = followed?.from === sessionId ? followed.to : sessionId;
  const replaced = useCallback((oldId: string, newId: string) => {
    if (onSessionReplaced) { onSessionReplaced(oldId, newId); return; }
    log.info('session-panel', 'following the replacing session (the host does not)', { sessionId: oldId, newSessionId: newId, hostSessionId: sessionId });
    setFollowed({ from: sessionId, to: newId });
  }, [onSessionReplaced, sessionId]);
  // Page use and real use count each session shown in a Home column (src/core/page-places.ts PAGE_PARTS);
  // the other places a chat shows (Ask Walnut, Notes, Org, a popout) are their own pages' use.
  const homeColumn = props.viewPlace === 'home-column';
  useEffect(() => { if (homeColumn) recordVisit('part:session-panel'); }, [sessionId, homeColumn]);
  // Experiment stable_chat_scrollers: the host keeps this panel across a switch (keptChatKey), the
  // body is keyed by the host's session here instead (all of its state fresh, as before), and draws
  // into elements this panel keeps, so the timeline's scroll box stays the same element. Keyed by
  // the host's id, not the followed one: a replacement the panel follows stays in place, as before.
  const keptChain = useKeptChain(keptOn, PANEL_CHAIN);
  return <SessionPanelBody key={keptChain ? sessionId : undefined} {...props} sessionId={shown} onSessionReplaced={replaced} keptChain={keptChain} />;
});

/** The composer controls a plain chat (the browser side panel) shows: the mode and the model pill (its effort inside). */
const PLAIN_CHAT_CONTROLS: ReadonlySet<string> = new Set(['mode', 'model']);
/** The composer controls the "+" menu lists; the note's own while there is no note. Fixed lists: a new one at each
 *  draw of the panel would draw its message box too (components/chat/steady-props.ts). */
const ADD_MENU_IDS = ['output', 'btw', 'note'], ADD_MENU_IDS_NOTED = ['output', 'btw'];

/**
 * The title a replaced session's panel showed, by the session that replaced it: the new session's
 * panel names its task with it while its record loads, not "Untitled session" (2026-11-09 review:
 * after an engine switch the bar read "Untitled session" for a moment). Module-level: a host may
 * mount a new panel for the new id.
 */
const carriedTitles = new Map<string, string>();

/** How long a chat waits for the rest of a burst of events before it re-reads its record. */
const RECORD_REREAD_COALESCE_MS = 250;
/** A record reread waits for the page to show while it rests (hidden_page_rests). */
const RECORD_READ_RESTS = () => experimentalOn('hidden_page_rests');

/** How a panel's read of its session's record stands, with the session it is about. */
type RecordRead = { sid: string; state: 'reading' | 'read' | 'failed' };
/** The standing held when the one set says the same of the same session. */
const sameRecordReadKept = (held: RecordRead, next: RecordRead): RecordRead => (held.sid === next.sid && held.state === next.state ? held : next);

const SessionPanelBody = memo(function SessionPanelBody({ keptChain, sessionId, viewPlace, onClose, onRestoredGone, embedded, inset, headerLeading, focusComposer, inboxRequest, locked, onToggleLock, onMinimize, onTaskCompleted, onLocateTask, onOpenTaskDetail, onSessionClick, onSessionReplaced: onSessionReplacedProp, onOpenForkDraft, phoneLayer, phoneDeepLinkBaseUrl, phoneHostSlot, headerSlot, onHostBoard, headerPillsInMenu = false, plainChat, composerPill, composerBar, emptyHistory, threadsBeside = false, onHistoryShown, fileHostRef, initialFile }: SessionPanelProps & { keptChain?: KeptPanel | null }) {
  countRender('SessionPanelBody');
  // And by host (`SessionPanelBody@org-node`): a spec can tell the Org node's chat from Home's;
  // and by the chat it shows (`SessionPanelBody@home-column/<session>`): one column from the next.
  countRenderOf('SessionPanelBody', viewPlace);
  countRenderOf('SessionPanelBody', `${viewPlace}/${sessionId}`);
  // One place decides what "close this panel" means, so every exit (the header
  // button, the error boundary, the missing-session card) goes through the same
  // owner callback.
  const closePanel = useCallback((id: string) => { onClose?.(id); }, [onClose]);
  // Every replacement goes through here: the new session's panel keeps this one's title meanwhile.
  const shownTitle = useRef<string | null>(null);
  const onSessionReplaced = useMemo(() => (onSessionReplacedProp ? (oldId: string, newId: string) => {
    if (shownTitle.current && newId !== oldId) {
      carriedTitles.set(newId, shownTitle.current);
      if (carriedTitles.size > 20) carriedTitles.delete(carriedTitles.keys().next().value!);
    }
    followDraft(sessionDraftKey(oldId), sessionDraftKey(newId));
    onSessionReplacedProp(oldId, newId);
  } : undefined), [onSessionReplacedProp]);
  // The navigator alone, and the notifications' actions alone: neither draws this body for a move
  // of the URL or for a toast raised anywhere (tests/web/session-panel-draws.test.ts).
  const navigate = useStableNavigate();
  const openTask = useOpenTask();
  const { notify } = useNotificationActions();
  const confirmDialog = useConfirm();
  const enabledModes = useEnabledModes();
  // A session this page fetched before draws from that copy in the first frame (peekSessionRecord);
  // the fetch below brings it current.
  const [sessionRecord, setSession] = useState<SessionRecord | null>(() => peekSessionRecord(sessionId));
  // Event re-reads of the record (status, result, error, reconnect): a send brings several within
  // half a second, each was a read and a redraw (2026-11-16: four a send). One read
  // for a burst, one more if an event lands while it is out, and an unchanged record keeps its object.
  const recordSidRef = useCommittedRef(sessionId);
  const recordHeldRef = useCommittedRef(sessionRecord);
  const rereadRecord = useCoalescedRefresh(async () => {
    const sid = recordSidRef.current;
    // Replaced while the read waited (a Codex thread that failed to load got a new one, and its
    // old record is deleted): the panel moves to the new id and reads that itself; the old id
    // would only answer 404.
    if (sessionReplaced(sid)) return;
    const s = await fetchSession(sid);
    // Nothing is set for a record the panel already holds: an updater that hands back its own state still draws the panel once (a body of over a thousand hooks) to learn it.
    if (s && sid === recordSidRef.current && !sameJson(recordHeldRef.current, s)) setSession((prev) => (sameJson(prev, s) ? prev : s));
    // A resting page reads it once, when shown (useCoalescedRefresh shownOnly).
  }, RECORD_REREAD_COALESCE_MS, { shownOnly: RECORD_READ_RESTS }).request;
  const session = useResolvedSessionRecord(sessionRecord);
  // A host replica with the Mac away: a session that runs on the Mac (or another host) cannot be written to.
  const macSessionAway = useMacSessionAway(session);
  // The host line explains a known host problem; the generic suggestion then stays quiet.
  const hostHasProblem = useSessionHostHasProblem(session?.host);
  const podLineSaysWhy = usePodLineSaysWhy(session?.taskId, session?.host);
  const liveStatus = useSessionStatus(sessionId);
  // Key the open state by session: a replacement cannot inherit an old budget edit.
  const [usageDialogSession, setUsageDialogSession] = useState<string | null>(null);
  const usageDialogVisible = usageDialogSession === sessionId;
  const budgetUsage = useSessionBudgetUsage(sessionId, usageDialogVisible);
  const openUsageDialog = useCallback(() => {
    // The menu row disappears on open; give the dialog a durable focus return target.
    panelRef.current?.querySelector<HTMLButtonElement>('.task-kebab-btn')?.focus({ preventScroll: true });
    setUsageDialogSession(sessionId);
  }, [sessionId]);
  const closeUsageDialog = useCallback(() => setUsageDialogSession(null), []);
  // The picker's cost block opens the same dialog ("Set budget").
  const openUsageFor = useCallback((sid: string) => { if (sid === sessionId) openUsageDialog(); }, [sessionId, openUsageDialog]);
  useResetOnChange(sessionId, () => { setUsageDialogSession(null); });
  const pendingPermission = liveStatus?.pendingPermissionTool === undefined
    ? session?.pendingPermission
    : liveStatus.pendingPermissionTool === null
      ? undefined
      : sessionRecord?.statusRevision === liveStatus.statusRevision && sessionRecord.pendingPermission
        ? sessionRecord.pendingPermission
        : { toolName: liveStatus.pendingPermissionTool };
  // Every engine-shaped decision in this panel (rewind, mode surface, model
  // pane, model backfill) reads this capability view — never the engine id.
  const engineCatalog = useEngineCatalog();
  const engineUi = engineCaps(session?.engine, engineCatalog);
  const { controls: sessionControls, setControl: setSessionControlRaw } = useSessionControls(
    sessionId,
    session?.engine,
  );
  // A mode picked in this panel's controls (an engine with its own modes): the model picker's
  // "where these come from" reads it as the task's own before the record says so.
  const [modePickedFor, setModePickedFor] = useState<string | null>(null);
  const setSessionControl = useCallback((id: string, value: string) => {
    if (id === 'mode') setModePickedFor(sessionId);
    return setSessionControlRaw(id, value);
  }, [setSessionControlRaw, sessionId]);
  const [loading, setLoading] = useSetOnChange(() => !peekSessionRecord(sessionId));
  // Live patches (thread meta, title) go into that copy too, so the next open is not a step behind.
  useEffect(() => { if (sessionRecord) keepSessionRecord(sessionId, sessionRecord); }, [sessionId, sessionRecord]);
  // Set once the ~15s retry window closes on a 404 — the id resolves to nothing.
  const [missing, setMissing] = useSetOnChange(false);
  const onRestoredGoneRef = useRef(onRestoredGone);
  onRestoredGoneRef.current = onRestoredGone;
  // A restored column whose session is gone closes itself (the host's onRestoredGone).
  useEffect(() => {
    if (!missing || !onRestoredGoneRef.current) return;
    log.info('session-panel', 'restored session is gone: closing its panel', { sessionId });
    onRestoredGoneRef.current(sessionId);
  }, [missing, sessionId]);
  const { optimisticMsgs, composerError: sendError, redirectedTo, send, interruptSend, stopTurn, retryFailed, dismissFailed, handleMessagesDelivered, handleBatchCompleted, handleBatchFailed, handleDeliveryWaiting, handleEditQueued, handleDeleteQueued, addExternalQueued, queueSync, settleShownInHistory } = useSessionSend(sessionId, { autoResend: true });
  useQueuedEditRescue();
  // Only the read's failure reaches the timeline, as a stable object: a read that changes nothing re-renders nothing.
  const queueSyncError = queueSync.error;
  const queueSyncProp = useMemo(() => (queueSyncError ? { error: queueSyncError } : undefined), [queueSyncError]);
  // A message sent here went to the session an engine switch put in this one's place: show that one.
  useEffect(() => {
    if (redirectedTo && redirectedTo !== sessionId) onSessionReplaced?.(sessionId, redirectedTo);
  }, [redirectedTo, sessionId, onSessionReplaced]);
  // isStreaming is bubbled up from the single useSessionStream instance that lives
  // inside SessionChatHistory (via onStreamingChange). We used to mount a second
  // hook instance here, which doubled stream-subscribe RPCs and produced two
  // parallel defensive-clear paths that could wipe live stream blocks.
  const [isStreaming, setIsStreaming] = useSetOnChange(false);
  const [answered, setAnswered] = useSetOnChange(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Track latest sessionId so async callbacks can detect navigation
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  // Slash command autocomplete for session input. Keyed on the session id: the
  // list is what THIS session's CLI advertised in its init line (decorated with
  // descriptions), so a remote host's skills come from the CLI running there —
  // never from a Walnut re-discovery over SSH, and never the Mac's local ones.
  const {
    items: slashCommands, search: searchSlashCommands, refresh: refreshSlashCommands,
    status: slashCommandsStatus, onPaletteOpen: onSlashPaletteOpen,
  } = useSlashCommands(session?.cwd, session?.host, sessionId || undefined, !missing);

  // `/model` from the composer opens the model pill's picker — the pill owns the
  // open state, so this bumps the nonce it watches.
  const [modelPickerRequest, setModelPickerRequest] = useState(0);
  // The last request a pill opened for. Kept here, not in the pill: the pill
  // mounts only once the record has loaded, and `/model` can come before that.
  const modelPickerServed = useRef(0);
  // CSS-promotion fullscreen (same instance, no remount)
  // Full screen of the tab: it stays across a trip to another page (useFullscreen), and
  // is kept as this panel's place, so the panel showing it after a remount is full screen again.
  const sheetAt = useSheetPlace(viewPlace, sessionId);
  const { isFullscreen, shownFullscreen, fullscreenInPage, enterFullscreen, exitFullscreen, fullscreenClass, FullscreenBackdrop } = useFullscreen({ keepAcrossRoutes: true, place: sheetAt, phoneLayer: !!(phoneLayer || phoneHostSlot) });
  // What the panel shows beside its chat, kept for this place (panel-view.ts).
  const panelView = usePanelView(sheetAt);
  const { activeView, setActiveView, fileViewTarget: keptFileTarget, setFileViewTarget, webRequest, setWebRequest, inboxLetterId, setInboxLetterId, terminalDock, setTerminalDock, panelApp, setPanelApp } = panelView;
  // A file a click opened before this panel mounted is not a click now: the explorer reopens
  // what was read last (it keeps that itself, and the user may have browsed on), so the kept
  // target only roots it on another host. A click in this mount gets a new nonce.
  const mountedTarget = useRef({ at: sheetAt, nonce: keptFileTarget?.nonce ?? null });
  if (mountedTarget.current.at !== sheetAt) mountedTarget.current = { at: sheetAt, nonce: keptFileTarget?.nonce ?? null };
  const fileViewTarget = keptFileTarget && (keptFileTarget.onHost || keptFileTarget.nonce !== mountedTarget.current.nonce) ? keptFileTarget : null;
  const chatHiddenRef = useRef(panelView.chatHidden);
  chatHiddenRef.current = panelView.chatHidden;
  // A fullscreen panel is an overlay over its column: closing the column behind it would
  // show the person nothing, so the host hears about completions only from the normal view.
  const completedInColumn = useMemo(
    () => (onTaskCompleted && !shownFullscreen
      ? (info: { taskId: string; from: TaskPhase; title?: string }) => onTaskCompleted(sessionId, info)
      : undefined),
    [onTaskCompleted, shownFullscreen, sessionId],
  );


  // G4 liquid glass: the header overlays the chat column (position: absolute)
  // so content scrolls UNDER it; the scroll area pads its top by the measured
  // height (a CSS var on the panel root, it varies with chip-row wrap). With
  // the chat_glass_edges experiment on (glassChat), the composer is measured the
  // same way below (--sp-composer-h): the transcript runs on under its glass and
  // its scrollbar stops at it (session-scroll-glass.css). Off, the composer is
  // not measured and the scroller ends where it starts.
  const panelRef = useRef<HTMLDivElement>(null);
  // Laid out in the page row while it shows, never on the window (useSheetInHost: a fixed sheet's
  // split leaked the chat's old tiles in the Mac app).
  const sheetOnPhone = usePhoneLayout();
  const sheetInHost = fullscreenInPage && !sheetOnPhone;
  useSheetInHost(panelRef, sheetInHost);
  // Where this panel's fits are kept for the next time it is drawn (kept-fit.ts): its session on
  // this place, an inset its own; the page is added by the store.
  const fitPlace = inset ? `${viewPlace}:inset` : viewPlace;
  const keptAs = `${sessionId}:${fitPlace}`;
  const glassHeaderRef = useHeightVar(panelRef, '--sp-header-h', undefined, true, keptAs);
  // Experiment chat_glass_edges: the chat scrolls on behind glass chrome at both ends. Never on a
  // phone layer, whose composer stays in flow above its keyboard, and only in an engine with
  // ::-webkit-scrollbar (TRACK_MARGINS).
  const glassChatOn = useExperimental('chat_glass_edges');
  const glassChat = glassChatOn && TRACK_MARGINS && !(phoneLayer || phoneHostSlot);
  // A narrow column keeps the tool row on one line: its items
  // leave by priority (window buttons into the kebab, view chips into a "..."
  // menu). Hidden items stay mounted under data-hidden="true"; the menu proxies to
  // them. The title row has nothing to fold: its labels are one control already.
  const toolRowRef = useRef<HTMLDivElement>(null);
  // A narrow title row puts its labels on a line under the title (useTitleRowTight.ts), and
  // its Watch pill draws the eye alone. A wrapped title gives the row its first line band, so
  // the labels and the kebab line up with the title's first line.
  const [titleRowRef, titleRowTight, titleRowBand, titleRowSlim] = useTitleRowTight();
  // Fork and Board (and the kebab's Locate) need the session's task. Whether they exist is decided
  // on the first frame from what this page already knows (the status store, which
  // every list naming the session seeds); a session known to have no task gets
  // none of them, one with a task gets them in place, disabled until the record
  // lands. Only a session nothing here has named yet waits with all three drawn.
  const taskPresence = headerTaskPresence(session, liveStatus);
  // Once drawn, their places stay while this panel shows this session: a later
  // "no task" turns them into spacers (taskControlSlot), never removes them from
  // under a click. A panel that replaces this one for the same session (a prefix
  // adopting the full id) starts from what this one drew (handOverTaskSlots).
  const { slot: taskSlot, handOver: handOverTaskSlots } = useTaskControlSlot(sessionId, taskPresence);
  const boardWaitReason = recordGateReason('The Board', session, loading);
  // Board is a lead's tab: only a task with open subtasks gets it, a Board kept
  // from a finished team does not count (board-tab-model.ts). The status store names the task before the record.
  // An inset column draws no split views, so it never asks.
  const leadTab = useBoardTab(inset ? undefined : (session?.taskId ?? liveStatus?.taskId));
  // A Board opened while the task led stays, tab and view, until the user leaves it: the
  // last subtask finishing (or one finishing just before the next is made) never takes the
  // team's last state from under the reader. A Board view restored for a task that does not
  // lead is not held, and closes below.
  const boardHeld = useRef<{ sessionId: string; held: boolean }>({ sessionId, held: false });
  if (boardHeld.current.sessionId !== sessionId || activeView !== 'board') boardHeld.current = { sessionId, held: false };
  else if (leadTab === 'shown') boardHeld.current.held = true;
  const boardTab = boardHeld.current.held ? 'shown' : leadTab;
  // Whether this panel drew the live chip for this session: only then does a later
  // "no task" leave its place as a spacer (taskControlSlot).
  const boardDrawn = useRef<{ sessionId: string; drawn: boolean }>({ sessionId, drawn: false });
  if (boardDrawn.current.sessionId !== sessionId) boardDrawn.current = { sessionId, drawn: false };
  const boardChipLive = taskSlot === 'live' && boardTab === 'shown';
  if (boardChipLive) boardDrawn.current.drawn = true;
  const locateWaitReason = recordGateReason('Locate', session, loading);

  const handleControlCommand = useCallback((command: string) => {
    if (command === 'model') {
      // The model picker is the main conversation's (Tree Mode): with no page of
      // Main on screen, Main comes into view first, and its composer opens it.
      if (!fullComposerShownRef.current) threadsForInsert.current.stack.api.popTo(ROOT_THREAD_KEY, 'model');
      setModelPickerRequest((n) => n + 1);
    }
  }, []);
  /** A composer with the "+" menu, mode and model is on screen (ownComposerLight). */
  const fullComposerShownRef = useRef(true);

  // The record's own id, not the prop: a deep link may address the session by a
  // unique PREFIX, and the shared store is keyed by the canonical provider id
  // every other surface resolves.
  const settingsSessionId = sessionRecord?.claudeSessionId ?? sessionId;

  // Optimistic / reverted record patches from the composer's model pill (it owns
  // the switch calls). They land in the SHARED session-settings store, not in
  // this panel's private copy: the same session can also be showing in the chat
  // lane composer and in the task detail rows, and a private patch left them on
  // the old value until each happened to refetch.
  const applyModelPillPatch = useCallback((patch: Partial<SessionRecord>) => {
    applySessionSettings(settingsSessionId, patch);
  }, [settingsSessionId]);

  // Permission-mode writes go through the same store. A private optimistic patch
  // here was doubly wrong: invisible (resolveSessionRecordStatus overwrites
  // `mode` from the status store, so `setSession({...session, mode})` never
  // showed) AND unshared, so the pill sat still until the PATCH — which also
  // reaches the live CLI — came back.
  // A change the server refused goes back there and is said (session-mode-change.ts).
  const setModeOptimistic = useCallback((nextMode: SessionRecord['mode']) => {
    changeSessionMode(settingsSessionId, nextMode, notify, 'session-panel');
  }, [settingsSessionId, notify]);

  const openEngineRef = useRef(session?.engine);
  const measuredMountRef = useRef<string | null>(null);
  openEngineRef.current = session?.engine;
  // Whether this panel's page shows (an open left for another page is timed to that moment; its reads wait for it).
  const shownSignal = useContext(RouteShownSignalContext);
  // Start the mount clock before passive history reads, including cache restoration.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const firstMount = measuredMountRef.current !== sessionId;
    measuredMountRef.current = sessionId;
    return observeSessionOpen(panel, sessionId, () => openEngineRef.current ?? 'unknown', firstMount, shownSignal);
  }, [sessionId, shownSignal]);

  const modeSwitchSession = useRef(settingsSessionId);
  modeSwitchSession.current = settingsSessionId;
  const [modeSwitchError, setModeSwitchError] = useState<string>();
  const [modeSwitchBusy, setModeSwitchBusy] = useState(false);
  const askAfterAutoDenial = async () => {
    setModeSwitchBusy(true); setModeSwitchError(undefined);
    try {
      await apiPost('/api/engines/claude/recover-permission', { sessionId: settingsSessionId }, { timeoutMs: 25000 });
      applySessionSettings(settingsSessionId, { mode: 'default' });
      if (modeSwitchSession.current === settingsSessionId) setSession(prev => prev ? { ...prev, autoPermissionDenial: null } : prev);
    } catch (err) { if (modeSwitchSession.current === settingsSessionId) setModeSwitchError(err instanceof Error ? err.message : String(err)); }
    finally { if (modeSwitchSession.current === settingsSessionId) setModeSwitchBusy(false); }
  };
  useResetOnChange(settingsSessionId, () => { setModeSwitchError(undefined); setModeSwitchBusy(false); });

  // Fetch messages for the UserMessagesSummary. A column of the hidden home page waits to be
  // shown for its full read (SessionChatHistory reads the same, through the same request).
  // The page's shown signal, watched without a draw: the context's value would run this body for
  // every trip to another page and back, in every column of the hidden home page.
  const {
    messages: historyMessages, loading: historyLoading,
    phase2Pending: historyPhase2Pending, olderHidden: historyOlderHidden,
    olderWindowed: historyOlderWindowed, initialUserText: historyInitialUserText, earlierInSource: historyEarlierInSource,
  } = useSessionHistory(sessionId, 0, shownSignal);
  // A refused send that history shows the server took after all: its restored draft goes.
  useEffect(() => { if (!historyLoading) settleConfirmedDrafts(sessionId, historyMessages); }, [sessionId, historyMessages, historyLoading]);
  // A send whose acknowledgement was lost reads as failed until history shows its
  // line: then it was delivered, and its Retry would only ask for it again.
  useEffect(() => { if (!historyLoading) settleShownInHistory(historyMessages); }, [historyMessages, historyLoading, settleShownInHistory]);
  // The pinned "Initial Prompt" bubble: prefer the server-computed TRUE first
  // user message. historyMessages is a lazy TAIL — its first user row can be
  // mid-conversation (the collapse-mode bubble used to show a recent message as
  // the "Initial Prompt"). Fall back to the window head ONLY when we provably
  // hold the full history (nothing hidden before messages[0], none of it in a fork's source, fetch settled).
  // Never for a fork: its rows begin with a line it queued or with its copy, so only the server's answer
  // names its conversation's first message, and an empty text there means it has none to name.
  const forkedSession = !!session?.forkedFromSessionId;
  const initialPromptText = historyInitialUserText
    ?? (!forkedSession && !historyPhase2Pending && historyOlderHidden === 0 && !historyOlderWindowed && !historyEarlierInSource
      ? historyMessages.find(m => m.role === 'user')?.text
      : undefined);

  // Plan content for plan chip and execute buttons
  // Before the record, what the status store knows (headerPlanFacts): Plan is drawn from the first frame.
  const { hasPlan, isFromPlan, planMode } = headerPlanFacts(session, liveStatus);
  // mode === 'plan' covers sessions still actively planning — planCompleted is only set after the plan tool call finishes,
  // so without this the Plan chip would be hidden during active planning.
  const shouldFetchPlan = hasPlan || isFromPlan || planMode;
  const { plan, loading: planLoading, refresh: planRefresh } = useSessionPlan(sessionId || undefined, shouldFetchPlan);
  // Plan chip visibility is gated on whether a plan actually EXISTS — not on mode.
  // A bypass session that produced a plan (planCompleted / from-plan) still shows it;
  // a plan-mode session that hasn't produced one yet shows it once the content loads.
  const hasPlanContent = hasPlan || isFromPlan || !!plan?.content;

  // Last assistant message that carries a model — the composer pill's fallback
  // for the context percent when no live usage event has landed yet.
  const lastAssistant = !historyLoading && historyMessages.length > 0
    ? [...historyMessages].reverse().find(m => m.role === 'assistant' && m.model)
    : undefined;

  // Scroll-to-message handler for UserMessagesSummary
  const handleMessageClick = useCallback((messageIndex: number) => {
    const container = bodyRef.current?.querySelector('.session-history');
    if (container) showChatRow(container, messageIndex);
  }, []);

  // The linked task. The shared task store is the truth inside this browser:
  // a rename or phase flip made on the board, in this header, or in the detail
  // pane lands in that store synchronously, so this header changes in the same
  // frame as every other surface instead of waiting for the REST round-trip
  // and its WS echo (which, on a stalled server, arrived seconds later while
  // the board still showed the old title). The private REST copy below is only
  // the fallback for a task the list does not carry, and the donor of the heavy
  // fields (`ext`) the minimal list payload drops.
  const [fetchedTask, setFetchedTask] = useState<import('@open-walnut/core').Task | null>(null);
  // How this mount's own reads stand, for a view that draws from the task (task-view-state.ts):
  // the session's record (a kept copy is shown meanwhile, and may be a step behind), and the
  // task's own record. Retry there reads again the one that failed.
  // Each is kept with the session (or task) it is about: a panel that moves to another session
  // reads `reading` until that one's own read answers.
  const [recordReadOf, , setRecordRead] = useHeldState<RecordRead>({ sid: sessionId, state: 'reading' }, sameRecordReadKept);
  const recordRead = recordReadOf.sid === sessionId ? recordReadOf.state : 'reading';
  const [taskReadOf, setTaskRead] = useState<{ id: string; state: 'reading' | 'failed' | 'gone' }>({ id: '', state: 'reading' });
  const [recordReadRound, setRecordReadRound] = useState(0);
  const [taskReadRound, setTaskReadRound] = useState(0);
  const storeTask = useStoreTask(session?.taskId);
  // Writers and a row lookup only: the whole list would draw this panel again for every task's update.
  const taskStore = useTaskStoreActions();
  // The pop-out window's mark-read request in flight (it has no task store).
  const readRequestRef = useRef<string | null>(null);
  // The REST copy stands only for the task the session still names (the resolved record's, which a
  // live status updates before any refetch): panelTaskCopy.
  const linkedTaskId = session?.taskId;
  const sessionTask = useMemo(
    () => panelTaskCopy(storeTask, fetchedTask, linkedTaskId),
    [storeTask, fetchedTask, linkedTaskId],
  );
  // The task's own record (title, pin state, what the board's list leaves out), read as soon as
  // the session names its task and tried again when it fails: a read that failed once used to
  // leave the panel without its task for good when the list had not brought it either.
  useEffect(() => {
    if (!linkedTaskId) return;
    setTaskRead({ id: linkedTaskId, state: 'reading' });
    return readTaskRecord(
      () => fetchTask(linkedTaskId),
      (t) => setFetchedTask(t),
      (err, gone) => {
        log.warn('session-panel', gone ? 'task record read: no such task' : 'task record read failed after retries', { sessionId, taskId: linkedTaskId, error: String(err) });
        setTaskRead({ id: linkedTaskId, state: gone ? 'gone' : 'failed' });
      },
    );
  }, [sessionId, linkedTaskId, taskReadRound]);
  const taskRead = sessionTask ? 'read' : taskReadOf.id === linkedTaskId ? taskReadOf.state : 'reading';
  // The keys acting on this column read it while the board's first list is still on the way.
  useEffect(() => noteShownTask(sessionId, sessionTask), [sessionId, sessionTask]);
  // A leader's Threads (SessionThreadsPane): offered in the ⋮ menu, off until the user turns them
  // on there; once on, a Threads chip beside Board opens them (Task.threads_on).
  const threadsEveryTask = useExperimental('task_threads');
  // Threads as a whole (the experiment threads): off, no menu offers them and nothing here keeps them.
  const threadsAsWhole = useThreadsOn();
  const threadsKnown = useThreadsKnown();
  const threadsMenu = !inset && taskSlot === 'live' && threadsOffered(sessionTask, boardTab === 'shown', threadsEveryTask, threadsAsWhole);
  // What the task says, whether or not the header can show it yet (the view kept over a reload).
  const threadsKept = threadsKeptBy(sessionTask, threadsEveryTask);
  // What can show beside this chat: those, and Main's and a lead's own, which the Org page lists too (no chip
  // here: a Show all or a thread's title opens them in this column, never the Org page in its place).
  const ownKeeps = threadsKept || (!!sessionTask?.org_role && keepsThreads(sessionTask));
  // Read while they are on, for the pane and the chip's count of threads with something for him.
  // Not while the turn-on is on its way: the list shows it first, and a read then is refused.
  const [threadsSaving, setThreadsSaving] = useState(false);
  // The + menu's Threads row (experiment threads_modes): Off, On or Threads only, for any task
  // but a router; Threads only makes this page the task's threads (ThreadsOnlyView). Main and a
  // lead keep theirs on the Org page: Only shows them here instead, and On adds no view.
  const threadsModes = useExperimental('threads_modes');
  // A click or a key marks the column read a frame after it is handled (markReadSoon).
  const leaveAtOnce = useExperimental('threads_leave_at_once');
  const readSoonRef = useRef(false);
  const leaderNode = threadsLeader(sessionTask);
  const threadsChoice = threadsModes && !inset && taskSlot === 'live' && !!sessionTask && (!sessionTask.org_role || leaderNode);
  const threadsMode = threadsModeOf(sessionTask, threadsEveryTask, threadsModes);
  const threadsReadable = (threadsKept || (leaderNode && threadsModes && threadsMode === 'only')) && !threadsSaving;
  // Not read by this panel's own body: a read of the threads (a send opens one, files its delivery,
  // and the node titles it) would draw the panel and its whole chat each time. What shows them reads
  // them itself: the chip (ThreadsChip), the thread lines (ThreadsOfChat), the panes.
  const threadsOnly = threadsChoice && threadsMode === 'only' && threadsReadable;
  const [onlyChat, setOnlyChat] = useState<{ sid: string; shown: boolean }>({ sid: sessionId, shown: false });
  const onlyChatShown = threadsOnly && onlyChat.sid === sessionId && onlyChat.shown;
  const showOnlyChat = useLeanCallback((shown: boolean) => setOnlyChat({ sid: sessionId, shown }), [sessionId]);
  const [onlyNarrow, setOnlyNarrow] = useState(false);
  // The Threads are on screen beside the chat, so the top over the chat draws none of them again (SessionActionStrip
  // `threadsOpen`): the Org page's side bar, the Threads view, and Threads only with the chat shown beside its list
  // (2026-12-27: a press on a card's title in that chat opened the card in the list and once more over the chat).
  const threadsListed = !!threadsBeside || activeView === 'threads' || (threadsOnly && !onlyNarrow);
  // Threads only's search key (threads_search) sits on the tool row, or on a phone in the top bar
  // before the kebab (the tool row is not drawn there); ThreadsOnlyView draws it in the slot.
  const [onlySearchSlot, setOnlySearchSlot] = useState<HTMLSpanElement | null>(null);
  const [onlyPhoneSearchSlot, setOnlyPhoneSearchSlot] = useState<HTMLSpanElement | null>(null);
  const threadsOn = (threadsMenu || threadsChoice) && threadsKept && !threadsOnly;
  // Set while the menu's turn-on is on its way to the task (the view opens before the row shows it).
  const threadsOpening = useRef(false);
  // What a Threads or Board view kept for this place does while its task is not in hand: its
  // pane, a state that says what it waits for, or it closes (task-view-state.ts). Never nothing.
  const taskView = taskViewState({
    view: activeView,
    record: recordRead,
    namesTask: !!linkedTaskId,
    task: taskRead,
    threadsKept: ownKeeps || threadsOpening.current,
    threadsKnown,
  });
  // Retry reads again what failed: the task's own record, or the conversation's when that names no task yet.
  const taskViewFailed = taskView === 'failed' ? (linkedTaskId ? 'task' as const : 'record' as const) : null;
  const readTaskViewAgain = useLeanCallback(() => {
    if (linkedTaskId) setTaskReadRound((n) => n + 1);
    else setRecordReadRound((n) => n + 1);
  }, [linkedTaskId]);
  // The session ran in its task's workspace and that was removed: the terminal's folder is gone.
  const terminalFolderGone = useMemo(() => {
    const ws = workspaceOf(sessionTask as never);
    const cwd = session?.cwd;
    return !!ws && ws.state === 'removed' && !!ws.root && !!cwd && (cwd === ws.root || cwd.startsWith(`${ws.root}/`));
  }, [sessionTask, session?.cwd]);
  // Main reads as the CEO and a project's lead as its VP (display only).
  const taskTitle = sessionTask ? orgDisplayTitle(sessionTask) : null;
  // Another engine picked in the model picker: the next message switches the task to it.
  // Set where the composer's hand-back is made, further down.
  const handBackRef = useRef<(back: QueuedCancelledWire) => void>(() => {});
  const engineSwitch = useEngineSwitchPick({ sessionId, session, task: sessionTask, catalog: engineCatalog, onSessionReplaced, onHandBack: (back) => handBackRef.current(back) });
  // Where this session's engine, model and mode came from (the task's record of its last new
  // start, utils/launch-source.ts), in the model picker. A value changed since reads as the task's.
  // Only on that start's session, the task's current one: an older session started otherwise. A
  // task event names no session_id (only a full read does), so only a different one hides it.
  // An ACP engine's models by their names in the note (its catalog's list).
  const noteModels = useFallbackModels(engineUi.isAcp ? engineUi.id : null);
  const pillSettings = useSessionSettings(settingsSessionId);
  const pillModel = pillSettings?.model;
  const launchSource = sessionTask?.launch_source && session?.taskId === sessionTask.id
    && (!sessionTask.session_id || sessionTask.session_id === sessionId)
    ? sessionTask.launch_source : null;
  const launchSourceNote = useMemo(() => {
    if (!launchSource || !session) return undefined;
    // The claude CLI's model: one just picked in this browser's pill (the shared settings overlay,
    // before any refetch), else the record's --model value (absent = its default; the server
    // writes it on a switch). An ACP engine reports its model either way, so it is compared only
    // against a start that named one.
    const cliModel = pillModel || session.cliModel;
    // Before the CLI names its model, the one the start asked for.
    const nowModel = (engineUi.isAcp ? session.acpModel : cliModel) || launchSource.started?.model;
    const acp = session as { acpConfig?: Record<string, string>; acpStartMode?: string };
    // An ACP model is someone's pick once it is on the record's acpConfig (only a pick writes it)
    // or just picked in this browser's pill; before that it is the engine's own default.
    const acpModelPicked = !!pillSettings?.acpModel || !!acp.acpConfig?.model;
    const compared = engineUi.isAcp ? (launchSource.started?.model || acpModelPicked ? session.acpModel : undefined) : cliModel;
    const startFrom = sessionLaunchFrom(launchSource, {
      engine: engineUi.id, model: compared,
      mode: engineUi.configModes ? launchSource.started?.mode : session.mode, modeChosen: !engineUi.configModes && !!session.modeChosen,
    });
    // An engine with its own modes: its approval preset and, on Codex, its plan collaboration
    // mode. The start writes its own preset to acpConfig.mode (and as acpStartMode): only another
    // one, or a preset picked here just now, or plan turned on or off since, is the task's own.
    const startedMode = launchSource.started?.mode ?? session.mode;
    const modeControl = engineUi.configModes ? sessionControls.find((c) => c.id === 'mode') : undefined;
    const planControl = engineUi.configModes ? sessionControls.find((c) => c.id === 'collaboration_mode') : undefined;
    const planOn = planControl ? planControl.currentValue === 'plan' : startedMode === 'plan';
    // The live preset against the start's: one picked back to the start's is no pick (before a
    // reload as after). A record from before acpStartMode has only this panel's pick to go on.
    const presetNow = modeControl?.currentValue ?? acp.acpConfig?.mode;
    const presetPicked = acp.acpStartMode ? !!presetNow && presetNow !== acp.acpStartMode : modePickedFor === sessionId;
    const pickedMode = engineUi.configModes && (presetPicked || planOn !== (startedMode === 'plan'));
    const from = pickedMode ? { ...startFrom, mode: 'task' as const } : startFrom;
    // One name for one mode: Walnut's (as the draft said) with the preset the mode pill shows.
    const preset = modeControl ? sessionModeLabel(modeControl) : undefined;
    const walnutLabel = (SESSION_MODE_LABELS as Record<string, string>)[pickedMode ? (planOn ? 'plan' : '') : startedMode];
    const liveModeLabel = !preset ? undefined : walnutLabel && walnutLabel !== preset ? `${walnutLabel} (${preset})` : preset;
    const rows = launchSourceRows(from, {
      engineName: engineName(engineUi.displayName),
      ...(nowModel ? { modelName: noteModels.options.find((o) => o.value === nowModel)?.label || formatModelName(nowModel) || nowModel } : {}),
      mode: engineUi.configModes ? startedMode : session.mode,
      ...(liveModeLabel ? { modeLabel: liveModeLabel } : {}),
      showMode: true, project: launchSource.project,
    });
    return <LaunchSourceNote rows={rows} project={launchSource.project} />;
  }, [launchSource, session, pillModel, pillSettings, engineUi, noteModels.options, sessionControls, modePickedFor, sessionId]);
  // The fallback-engine note this panel closed (its `at`), hidden before the task's update arrives.
  const [fallbackGone, setFallbackGone] = useState<string | null>(null);

  // Pin state — read from the shared Focus Bar store (single source of truth,
  // same data every other surface renders). Mutations go through the shared
  // optimistic handlers, so a pin/tier/complete here updates the Homepage
  // pinned tiers in the same frame — no private fetch, no config:changed poll.
  // This task's pin alone, not the bar's whole value: another task pinned, or the tier list
  // changed, does not run this body (FocusBarContext.tsx useTaskPinTier).
  const pinnedTier: FocusTier | undefined = useTaskPinTier(session?.taskId);
  const pinned = pinnedTier !== undefined;

  // Through the undoable actions (an Undo toast and mod+z), as the task list's are.
  const taskUndo = useTaskUndo();
  const focusBarActions = useFocusBarActions();
  const pinActions = taskUndo ?? focusBarActions;
  const handlePinTask = useCallback((id: string) => {
    pinActions.pin(id).catch((err) => console.error('Pin failed:', err));
  }, [pinActions]);

  const handleUnpinTask = useCallback((id: string) => {
    pinActions.unpin(id).catch((err) => console.error('Unpin failed:', err));
  }, [pinActions]);

  const handleSetTier = useCallback((id: string, tier: FocusTier) => {
    pinActions.setTier(id, tier).catch((err) => console.error('Set tier failed:', err));
  }, [pinActions]);

  // Fetch session metadata. A shown chat's record read takes the kept connection with its first
  // screen (fetchSession's lane): the header, the mode and the note band draw from it. A panel
  // that moves on lets go of it (`signal`), so a stale read never holds the kept connection.
  const recordReadLane = useShownReadLane(shownSignal, sessionId);
  useEffect(() => {
    let cancelled = false;
    const letGo = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const known = peekSessionRecord(sessionId);
    setSession(known);
    setLoading(!known);
    setMissing(false);
    setFetchedTask(null);
    setRecordRead({ sid: sessionId, state: 'reading' });
    const load = (attempt: number) => {
      fetchSession(sessionId, { lane: recordReadLane(), signal: letGo.signal }).then((s) => {
        if (!cancelled) {
          // 404 (s === null) is EXPECTED briefly on a freshly launched session:
          // quick-start/fork pre-assign the CLI session id and return it in the
          // HTTP response, so this panel mounts BEFORE the record is persisted
          // (persist happens once the daemon confirms the spawn — ~1s locally,
          // longer over SSH). Treat "not there yet" as retryable, otherwise the
          // panel settles permanently into an empty "Untitled session" header.
          // A genuinely deleted session just costs a few silent retries first.
          // A restored id waits as long as a launch does: a reload right after a remote launch
          // restores an id whose record the daemon has not confirmed yet, and closing it sooner
          // would drop a session that is on its way (the close is quiet, so nobody would know).
          if (s === null && attempt < MISSING_SESSION_RETRIES) {
            retryTimer = setTimeout(() => { if (!cancelled) load(attempt + 1); }, MISSING_SESSION_RETRY_MS);
            return;
          }
          // Retries exhausted on a 404: this id does not resolve. Say so instead
          // of settling into an indistinguishable empty "Untitled session" header
          // — a dead column otherwise re-runs this 30-retry loop on every reload
          // and reads as "new sessions are broken".
          if (s === null) setMissing(true);
          setRecordRead({ sid: sessionId, state: s ? 'read' : 'failed' });
          // The server accepts a unique id PREFIX (the UI displays only 8 chars,
          // so prefixes reach us via deep links). Adopt the canonical id so the
          // column — and the WS stream/RPCs keyed off it — use the full id from
          // here on, instead of re-resolving a prefix on every request.
          if (s?.claudeSessionId && s.claudeSessionId !== sessionId) {
            log.info('session-panel', 'adopting canonical session id from prefix', {
              requestedId: sessionId, sessionId: s.claudeSessionId,
            });
            // The host replaces this panel by one under the full id: it starts from what this one drew.
            if (onSessionReplaced) handOverTaskSlots(s.claudeSessionId);
            onSessionReplaced?.(sessionId, s.claudeSessionId);
          }
          setSession(s);
          setLoading(false);
          // Prewarm the remote terminal transport (ssh ControlMaster + dtach) so a
          // later Terminal click is ~0.2s instead of ~2.5s. Fire-and-forget; the
          // server no-ops for local sessions. Cheap, idempotent, self-expires.
          if (s?.host) {
            terminalPrewarm(sessionId).catch(() => { /* best-effort; open will still work */ });
          }
        }
      }).catch((err) => {
        if (cancelled) return;
        // Transient failure (fetchSession only throws for non-404) — the record
        // exists, this request lost a race. Retry instead of settling into the
        // "Untitled session" header (inc-1784686852150 / inc-1784752220440).
        if (attempt < 3) {
          log.warn('session-panel', 'session metadata fetch failed — retrying', {
            sessionId, attempt, error: String(err),
          });
          retryTimer = setTimeout(() => { if (!cancelled) load(attempt + 1); }, 500 * (attempt + 1));
        } else {
          log.error('session-panel', 'session metadata fetch failed after retries', {
            sessionId, error: String(err),
          });
          setLoading(false);
          setRecordRead({ sid: sessionId, state: 'failed' });
        }
      });
    };
    load(0);
    return () => { cancelled = true; letGo.abort(); if (retryTimer) clearTimeout(retryTimer); };
  }, [sessionId, recordReadLane, recordReadRound]);

  // A task the store does not hold (a plugin's own task, Task.plugin_only, opened in its
  // plugin's view): the REST copy follows the task's own events instead.
  const followTaskEvent = useCallback((data: unknown) => {
    const t = (data as { task?: import('@open-walnut/core').Task | null } | undefined)?.task;
    if (!t || storeTask || t.id !== linkedTaskId) return;
    setFetchedTask((prev) => (prev && prev.id === t.id ? { ...prev, ...t } : t));
  }, [storeTask, linkedTaskId]);
  useEvent('task:updated', followTaskEvent);
  useEvent('task:completed', followTaskEvent);

  const modelBackfill = useRef<ModelBackfill | null>(null);
  useEvent('session:status-changed', (data) => {
    const d = data as { sessionId?: string; threadMeta?: SessionThreadMeta[] };
    if (d.sessionId === sessionId) {
      // The server named a question or filled in its takeaway: the event carries the stored list, adopt it in place (the
      // record is refetched only on result, error and reconnect).
      if (Array.isArray(d.threadMeta)) {
        const meta = d.threadMeta;
        setSession(prev => prev ? { ...prev, threadMeta: meta } : prev);
      }
      // A record held without a model (a quick start, before the CLI's init wrote it) takes the
      // model the event carries; only an older host's event, which has no model field, reads the
      // record again, bounded (model-backfill.ts). ACP engines report theirs as acpModel (the
      // record's `model` stays empty by design): no reread for them.
      const forModel = modelFromStatusEvent(modelBackfill.current ??= newModelBackfill(), sessionId, session, data);
      const model = forModel.record?.model;
      if (model && !session?.model) setSession((prev) => (prev && !prev.model ? { ...prev, model } : prev));
      if (forModel.reread && !engineUi.isAcp) rereadRecord();
    }
  });

  // Keep the fallback copy in sync with real-time task events. When the store
  // carries the row this is redundant (the store applies the same events); it
  // matters for a task the list does not have.
  const copyFromTaskEvent = (data: unknown) => {
    const d = data as { task?: import('@open-walnut/core').Task };
    if (!d.task || !session?.taskId || d.task.id !== session.taskId) return;
    const next = copyAfterTaskEvent(fetchedTask, d.task, !!storeTask);
    if (next !== fetchedTask) setFetchedTask(next);
  };
  useEvent('task:updated', copyFromTaskEvent);
  useEvent('task:completed', copyFromTaskEvent);

  useEvent('session:result', (data) => {
    const d = data as { sessionId?: string };
    if (d.sessionId === sessionId) {
      rereadRecord();
    }
  });

  useEvent('session:error', (data) => {
    const d = data as { sessionId?: string };
    if (d.sessionId === sessionId) {
      rereadRecord();
    }
  });

  // The usage-limit wait moved (server sessions/usage-limit-wait.ts): it is written after the
  // turn's result, so the refetch above can miss it; the event carries the stored wait.
  useEvent('session:usage-limit', (data) => {
    const d = data as { sessionId?: string; usageLimit?: SessionRecord['usageLimit'] | null; continued?: SessionRecord['usageLimitContinued'] | null };
    if (d.sessionId !== sessionId) return;
    setSession(prev => prev ? {
      ...prev, usageLimit: d.usageLimit ?? undefined,
      ...('continued' in d ? { usageLimitContinued: d.continued ?? undefined } : {}),
    } : prev);
  });

  // Applied-settings read-back (server pulled the CLI's get_settings). This is the
  // ONLY live delivery path for effectiveEffort: the panel fetches the record once
  // at mount, but the session-start read-back lands ~1.5s LATER, so without this
  // the composer's effort pill kept showing its default guess ('High') while the
  // picker — which live-pulls on open — showed the truth ('X-High'). Same event
  // also carries the true model, keeping the pill's model text honest after an
  // out-of-band switch.
  useEvent('session:settings-applied', (data) => {
    const d = data as {
      sessionId?: string;
      effectiveEffort?: import('@open-walnut/core').SessionEffort | null;
      requestedEffort?: import('@open-walnut/core').SessionEffort | null;
      model?: string;
      autoPermissionDenial?: SessionRecord['autoPermissionDenial'];
    };
    if (d.sessionId !== sessionId) return;
    setSession(prev => prev ? {
      ...prev,
      // null = "CLI reports no effort set" ⇒ clear the stale value so the badge
      // falls back to the documented API default instead of a dead reading.
      ...('effectiveEffort' in d ? { effectiveEffort: d.effectiveEffort ?? undefined } : {}),
      ...('autoPermissionDenial' in d ? { autoPermissionDenial: d.autoPermissionDenial } : {}),
      ...(d.requestedEffort ? { effort: d.requestedEffort } : {}),
      ...(d.model ? { model: d.model } : {}),
    } : prev);
  });

  // Re-fetch session state on WebSocket reconnect.
  // Events during disconnect (e.g. session:status-changed, session:result) are lost;
  // without this, the UI can show stale "Resuming session..." indefinitely.
  // Typical trigger: a `dev:prod` server restart drops the WS connection briefly.
  useEvent('_ws:reconnected', () => {
    if (sessionId) {
      // Hidden tabs defer until shown — every open tab reconnects at once on a
      // server restart; only the visible one should hit the API immediately.
      runWhenVisible(`session-panel:reconnect:${sessionId}`, () => {
        rereadRecord();
      });
    }
  });

  // Execute plan buttons state
  const [executing, setExecuting] = useState(false);
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [executeStarted, setExecuteStarted] = useState(false);

  // Action chip toggle state
  const [planPopoverOpen, setPlanPopoverOpen] = useState(false);
  const planHeadRef = useHeaderFit();
  const [notesOpen, setNotesOpen] = useState(false);
  // Shared note state feeding both the pill (empty) and the bar (has note)
  const noteState = useSessionNote(sessionId, session?.human_note, undefined, !!session);
  // Pinned messages (the timeline outline) + the rewind entry point. Both reach
  // the memoized transcript rows through context, never props.
  const pinsApi = useSessionPins(sessionId, session?.pinnedMessages);
  // Quotes and comments on passages: marked in the timeline, listed above the
  // composer, and sent with its next message (utils/passage-comments.ts).
  const commentsStore = useSessionComments(sessionId, session?.passageComments, !!session);
  // ── Questions (conversation threads): wired by usePanelThreads below. The
  // composer's text and focus feed the stack's Esc rule and its draft flush.
  const composerTextRef = useRef('');
  const composerWrapRef = useRef<HTMLDivElement>(null);
  useHeightVar(panelRef, '--sp-composer-h', composerWrapRef, glassChat, keptAs, '.session-panel-body, .session-panel-body .session-history');
  const composerControlsRef = useRef<ComposerControlsBarHandle>(null);
  const planComposerControlsRef = useRef<ComposerControlsBarHandle>(null);
  const composerProbe = useMemo(() => ({
    focused: () => {
      const el = document.activeElement;
      return !!el && !!composerWrapRef.current?.contains(el) && el.tagName === 'TEXTAREA';
    },
    text: () => {
      // An EMPTY live box wins over the mirror: ChatInput writes the mirror in a
      // passive effect, so an Esc pressed right after Enter could still read the
      // sent words and refuse to pop (seen under machine load). A reference sits
      // in the box as its `@[label]` token, so an empty box is an empty draft.
      const wrap = composerWrapRef.current;
      const box = wrap?.querySelector<HTMLTextAreaElement>('textarea.chat-input-textarea');
      if (box && box.value.trim() === '') return '';
      return composerTextRef.current;
    },
  }), []);
  const handleComposerValue = useCallback((text: string) => { composerTextRef.current = text; }, []);
  // Tree Mode's split screen has a composer per page: Esc reads the one that
  // holds the focus, so words typed in a page left of the panel's keep it too.
  const sideComposerOf = useCallback((el: Element | null): HTMLTextAreaElement | null => {
    if (!(el instanceof HTMLTextAreaElement) || !panelRef.current?.contains(el)) return null;
    return el.closest('.tree-split-input') ? el : null;
  }, []);
  const escapeProbe = useMemo(() => ({
    focused: () => composerProbe.focused() || !!sideComposerOf(document.activeElement),
    text: () => sideComposerOf(document.activeElement)?.value ?? composerProbe.text(),
  }), [composerProbe, sideComposerOf]);
  /** Cmd+[ / Cmd+]: filled by useTreeSplit below (the stack registers the keys first). */
  const pairMoveRef = useRef<((dir: -1 | 1) => boolean) | null>(null);
  const onPairMove = useCallback((dir: -1 | 1) => pairMoveRef.current?.(dir) ?? false, []);
  /** A navigation while pages sit side by side: filled by useTreeSplit below. */
  const retargetRef = useRef<((toPath: readonly string[], via: string) => NavRetarget | null) | null>(null);
  const retargetNav = useCallback((toPath: readonly string[], via: string) => retargetRef.current?.(toPath, via) ?? null, []);
  const followPathRef = useRef<((path: readonly string[]) => void) | null>(null);
  const followPath = useLeanCallback((path: readonly string[]) => followPathRef.current?.(path), []);
  // Focus-only composer request (Ask about a passage / Ask here). Separate from
  // prefillNonce on purpose: the quote must NOT be written into the draft — it
  // rides the chip and is composed at send time — so the user's typed text stays.
  const [composerFocusNonce, setComposerFocusNonce] = useState(0);
  /** Focus requests that should ALSO bring the timeline down to the composer. Split
   *  from the focus counter above because one caller must not: see the option. */
  const [composerScrollNonce, setComposerScrollNonce] = useState(0);
  const sendKeepsPlaceOn = useExperimental('chat_send_keeps_place');
  // Words sent from an earlier session brought the panel here, or came into this open chat: it goes to them, as after any send.
  useEffect(() => {
    const toEnd = () => setComposerScrollNonce((n) => n + 1);
    if (takeFollowedArrival(sessionId)) toEnd();
    return onFollowedSend(sessionId, toEnd);
  }, [sessionId]);
  const requestComposerFocus = useCallback((opts?: { keepTimelinePosition?: boolean }) => {
    setComposerFocusNonce((n) => n + 1);
    // `keepTimelinePosition` — the caller just TRAVELLED somewhere in the transcript
    // (an outline row jump) and the composer focus is only the second half of that
    // click. Without this the focus dragged the timeline to the bottom one frame
    // after the jump landed, so a map row looked like it always went to the newest
    // message — the exact symptom reported on 2026-09-04.
    if (!opts?.keepTimelinePosition) setComposerScrollNonce((n) => n + 1);
    // REVEAL the composer first: while the chat column is collapsed it is
    // `display:none` and focus() lands on <body>, losing every keystroke (same
    // trap as handleSelectCode).
    autoCollapsed.current = false;
    setChatCollapsed(false);
  }, []);
  /** Whether the chat column is hidden right now (a ref: the prefill paths below read it without a stale closure). */
  const chatCollapsedRef = useRef(false);
  /** Text goes into the composer (a quote, a rewound prompt): show the chat column. A column that
   *  was hidden (`display:none`, scrollTop may be 0 when it comes back) is taken to its end, also
   *  with experiment chat_send_keeps_place on, where the prefill itself no longer moves the chat.
   *  `always`: the timeline remounts anyway (a rewind). */
  const revealChatForPrefill = useLeanCallback((always?: boolean) => {
    if (always || chatCollapsedRef.current) setComposerScrollNonce((n) => n + 1);
    autoCollapsed.current = false;
    setChatCollapsed(false);
  }, []);
  // Once per mount, and without moving the timeline: the panel lands where it always lands.
  const composerFocusedOnMount = useRef(false);
  useEffect(() => {
    if (!focusComposer || composerFocusedOnMount.current) return;
    composerFocusedOnMount.current = true;
    requestComposerFocus({ keepTimelinePosition: true });
  }, [focusComposer, requestComposerFocus]);
  const focusComposerKeep = useCallback(() => requestComposerFocus({ keepTimelinePosition: true }), [requestComposerFocus]);
  const threads = usePanelThreads({
    sessionId,
    serverAnchors: session?.threadAnchors,
    serverMeta: session?.threadMeta,
    pins: pinsApi.pins,
    panelRef,
    place: fitPlace,
    // An anchor is only meaningful where the engine persists the uuid we
    // pre-assign for the user line (the stream-json contract); ACP does not.
    canAsk: !!sessionId && !engineUi.isAcp,
    recordToCome: !session,
    send,
    interruptSend,
    composer: composerProbe,
    escapeProbe,
    onPairMove,
    retarget: retargetNav,
    onPath: followPath,
    focusComposer: focusComposerKeep,
  });
  const threadsApi = threads.api;
  const threadTree = threadsApi.tree;
  // Tree Mode's split screen (design 4, the path bar): useTreeSplit.
  const chatColRef = useRef<HTMLDivElement | null>(null);
  const derivedAnswered = threadsApi.derived.answeredAt;
  const answeredAtOf = useCallback((key: string) => derivedAnswered.get(key), [derivedAnswered]);
  const treeSplit = useTreeSplit({
    sessionId,
    tree: threadTree,
    hiddenKeys: threadsApi.hiddenKeys,
    metaIndex: threadsApi.metaIndex,
    stack: threads.stack.api,
    stackMode: threads.stack.enabled,
    record: panelView.treeSplit,
    setRecord: panelView.setTreeSplit,
    panelRef,
    chatColRef,
    markViewed: threadsApi.markViewed,
    answeredAtOf,
    // Back to the passage a page was asked about, on a page on screen: it lands there again.
    onFocusPane: (key, via) => focusPaneRef.current(key, true, via === 'quote-head'),
  });
  pairMoveRef.current = treeSplit.moveBy;
  retargetRef.current = treeSplit.retarget;
  followPathRef.current = treeSplit.followPath;
  // The panel's timeline publishes, the pages left of it read (timeline-share.ts).
  const timelineShare = useMemo(() => createTimelineShare(), [sessionId]);
  const treeLeftShown = treeSplit.splitShown;
  /** The pages left of the panel's own, left to right. */
  const sidePaneKeys = treeLeftShown ? treeSplit.paneKeys.slice(0, -1) : [];
  /** Each page's sibling box (tree-sibling.ts), left to right; the last is above the panel's own page. */
  const treeSiblings = treeSplit.siblings;
  const lastColumn = treeSiblings.length - 1;
  const treeSibling = treeSiblings[lastColumn]?.partner ?? null;
  const anyTreeSibling = treeSiblings.some((x) => x.partner);
  /** The chat column is Tree Mode's grid: pages side by side, or a sibling above a page. */
  const treeGrid = treeLeftShown || anyTreeSibling;
  // A move to a page already on screen: it flashes and its composer takes the
  // focus; the panel's own page asks for its composer as a click on it would.
  const [paneFocus, setPaneFocus] = useState<{ key: string; n: number; flash: boolean; land: boolean } | null>(null);
  const focusPaneRef = useRef<(key: string, flash?: boolean, land?: boolean) => void>(() => {});
  focusPaneRef.current = (key: string, flash = true, land = false) => {
    setPaneFocus((prev) => ({ key, n: (prev?.n ?? 0) + 1, flash, land }));
    if (key === threads.stack.api.currentKey) focusComposerKeep();
  };
  const pathSegments = useMemo(
    () => pathBarSegments(treeSplit.trail, treeSplit.roles, threadTree, threadsApi.metaIndex, treeSplit.labels),
    [treeSplit.trail, treeSplit.roles, threadTree, threadsApi.metaIndex, treeSplit.labels],
  );
  const pathLevelItems = useCallback((j: number) => pathBarLevelItems(threadTree, treeSplit.trail, j, {
    hidden: threadsApi.hiddenKeys, index: threadsApi.metaIndex, live: threadsApi.derived.live,
    unread: threadsApi.unreadKeys, labels: treeSplit.labels,
  }), [threadTree, treeSplit.trail, treeSplit.labels, threadsApi.hiddenKeys, threadsApi.metaIndex, threadsApi.derived.live, threadsApi.unreadKeys]);
  const pathHeading = useCallback((j: number) => pathBarHeading(treeSplit.trail, j, treeSplit.labels), [treeSplit.trail, treeSplit.labels]);
  const { closePane: closeTreePane, openSplit: openTreeSplit } = treeSplit;
  const rightKeyNow = treeSplit.rightKey;
  const closeRightHalf = useCallback(() => closeTreePane(rightKeyNow), [closeTreePane, rightKeyNow]);
  const rightNumber = treeSplit.labels.get(treeSplit.rightKey);
  // What the panel's own timeline is in the split: the right page, or (one page,
  // with room for two) the page whose row offers Split.
  const { showSibling: showTreeSiblingAt } = treeSplit;
  const rightSiblingClosed = treeSiblings[lastColumn]?.closed === true;
  const showRightSibling = useLeanCallback(() => showTreeSiblingAt(lastColumn), [showTreeSiblingAt, lastColumn]);
  const showTreeSibling = rightSiblingClosed ? showRightSibling : undefined;
  const rightHalf = useMemo<TreeHalf | null>(() => {
    const sib = showTreeSibling ? { onShowSibling: showTreeSibling } : {};
    if (treeLeftShown) return { side: 'R', ...(rightNumber ? { number: rightNumber } : {}), onClose: closeRightHalf, ...sib };
    if (treeSplit.barShown && treeSplit.wide && treeSplit.shownIndex >= 1) return { side: 'only', onSplit: openTreeSplit, ...sib };
    if (showTreeSibling) return { side: 'only', ...sib };
    return null;
  }, [treeLeftShown, rightNumber, closeRightHalf, treeSplit.barShown, treeSplit.wide, treeSplit.shownIndex, openTreeSplit, showTreeSibling]);
  // Tree Mode: a comment waits on the page it was made on (its question's head
  // id), in that page's composer; one whose question is gone or hidden waits on Main.
  const treeMode = threads.stack.enabled;
  const treeModeRef = useRef(treeMode);
  treeModeRef.current = treeMode;
  const keyOfHead = useMemo(() => new Map(threadTree.threads.map((n) => [n.headId, n.key] as const)), [threadTree]);
  const hiddenThreadKeys = threadsApi.hiddenKeys;
  const commentPageOf = useCallback((c: SessionPassageComment): string => {
    const key = c.thread ? keyOfHead.get(c.thread) : undefined;
    return key !== undefined && !hiddenThreadKeys.has(key) ? key : ROOT_THREAD_KEY;
  }, [keyOfHead, hiddenThreadKeys]);
  const pendingCommentsOf = useCallback((page: string) => (treeMode
    ? commentsStore.pending.filter((c) => commentPageOf(c) === page)
    : commentsStore.pending), [treeMode, commentsStore.pending, commentPageOf]);
  const ownPendingComments = useMemo(
    () => pendingCommentsOf(treeMode ? threads.stack.api.currentKey : ROOT_THREAD_KEY),
    [pendingCommentsOf, treeMode, threads.stack.api.currentKey],
  );
  // The pages beside the panel's own: left of it, and the siblings above the pages.
  const besideKeys = [...sidePaneKeys, ...treeSiblings.flatMap((x) => (x.partner ? [x.partner.key] : []))];
  const sidePaneSig = besideKeys.join('\n');
  const sidePending = useMemo(
    () => new Map(besideKeys.map((k) => [k, pendingCommentsOf(k)] as const)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read through its signature
    [sidePaneSig, pendingCommentsOf],
  );
  const openComposerTarget = useCallback((key: string) => threadsApi.requestCard(key, 'composer-chip'), [threadsApi]);
  // × lets go of the quoted question only: an open card stays (opening one never set it).
  const clearQuote = threadsApi.clearQuote;
  const clearComposerTarget = useCallback(() => {
    clearQuote('composer-chip');
    focusComposerKeep();
  }, [clearQuote, focusComposerKeep]);

  /**
   * Dictated text is about to take focus in the composer, which collapses the page's
   * selection. If the timeline's quote pill is up on a passage, ask it to HOLD: the
   * passage stays painted and Copy / Pin / Ask keep working after the selection is
   * gone (QuotePinSelectionBar, "HOLDING").
   *
   * The selection never becomes the composer's thread anchor by itself: a reader may
   * select a word while reading and then dictate about something else, and an inferred
   * anchor would file that turn under the wrong reply with the word quoted above it.
   * A selection is not a request; the pill's Ask is. So nothing is inferred here: the
   * passage stays reachable, and the chip appears only when the user presses Ask.
   *
   * Runs once, when the FINAL text is about to take focus (not at the mic press, not
   * at a live draft): that is the one write that collapses the selection, and so the
   * last moment the pill can still read it. Sent from the panel root: the pill
   * answers for the timeline this panel contains.
   */
  const holdDictationSelection = useCallback(() => {
    if (requestSelectionHold(panelRef.current)) {
      log.info('session', 'dictation landed with a passage selected; the quote pill holds it', { sessionId });
    }
  }, [sessionId]);

  const [rewindTarget, setRewindTarget] = useState<{ msgId: string; label?: string } | null>(null);
  // Bumped after an IN-PLACE rewind: the transcript was truncated under the
  // same session id, so the timeline (SessionChatHistory) is remounted via its
  // key to rebuild history + streaming state from scratch. Client caches are
  // cleared first (see onRewound) so the remount's initial load can't adopt the
  // pre-rewind copy.
  const [rewindEpoch, setRewindEpoch] = useState(0);
  /**
   * Rewind is a TIME operation, and in the node view that is easy to forget: the
   * screen shows one thread, so "drops the 12 messages after it" reads as twelve
   * messages of THIS thread. Count how many of them are in other threads and let
   * the dialog say so. Only asked while the node view is on (the timeline already
   * shows every thread the rewind would touch) and only over rows this browser has
   * loaded — an approximation of the server's count, which is why the dialog caps
   * it at that number.
   */
  const rewindOtherThreads = useMemo(() => {
    if (!threads.stack.enabled || !rewindTarget) return 0;
    const rowIdOf = (m: { msgId?: string; walnutMessageId?: string }) => m.msgId ?? m.walnutMessageId;
    const at = historyMessages.findIndex((m) => rowIdOf(m) === rewindTarget.msgId);
    if (at < 0) return 0;
    const targetKey = threadTree.byRow.get(rewindTarget.msgId)?.key;
    if (targetKey === undefined) return 0;
    let other = 0;
    for (let i = at + 1; i < historyMessages.length; i++) {
      const id = rowIdOf(historyMessages[i]);
      const key = id ? threadTree.byRow.get(id)?.key : undefined;
      if (key !== undefined && key !== targetKey) other++;
    }
    return other;
  }, [threads.stack.enabled, rewindTarget, historyMessages, threadTree]);
  const rewindApi = useMemo<SessionRewindApi>(() => ({
    // Rewind needs the engine's own checkpointing (--resume-session-at +
    // rewind_files); engines without it hide the button instead of failing on
    // click. Capability, not a vendor check.
    available: !!sessionId && engineUi.rewind,
    request: (msgId, label) => setRewindTarget({ msgId, ...(label ? { label } : {}) }),
  }), [sessionId, engineUi.rewind]);
  const [messagesOpen, setMessagesOpen] = useState(false);
  // Changed / Files / Terminal all share ONE full-screen split: [ left panel | chat ].
  // null = none open. Opening any view promotes the panel to fullscreen. It is kept
  // for this place with the panel's view (usePanelView above).
  const splitOpen = activeView !== null;
  // Every host offers the Terminal tab, whatever the connection, so a missing terminal
  // is explained rather than hidden. A host whose daemon cannot open
  // one yet (its status frame's terminal: false) keeps the tab: the tab then says
  // why and how to fix it (TerminalUnavailableView), and opens no pty.
  const terminalBlockedWhy = useHostStatusOf(session?.host, terminalBlockedWhyOf);
  // An open panel asks first: its repos are re-read ahead of the rows', so the Changed
  // chip's tooltip has the session's git state without the tab.
  useEffect(() => { if (sessionId) void sessionGitStore.refresh(sessionId); }, [sessionId]);
  const {
    unreadCount: letterUnread, decisionCount: letterDecisions, attentionCount: letterAttention,
  } = useSessionLetters(sessionId);
  // The letter open IN the tab (inboxLetterId, kept with the panel's view). Owned
  // here, not in the pane, so hopping to the Files tab and back returns to the
  // letter instead of the list.
  // ChatInput prefill driver — selecting code in the diff drops a prompt into the
  // existing input (no new chat, no fork; goes to the main agent via normal send).
  // No caller here hands a prefill in the mode that replaces: what he typed stays
  // in the box, whatever is put beside it (prefill-place.ts).
  const [prefillText, setPrefillText] = useState<string | undefined>(undefined);
  const [prefillNonce, setPrefillNonce] = useState(0);
  const [prefillMode, setPrefillMode] = useState<PrefillMode>('replace');
  const [attachmentsBack, setAttachmentsBack] = useState<readonly ComposerAttachment[] | undefined>(undefined);
  // An answer he took back and then gave elsewhere: its words leave the box they came back to.
  const noteGivenBack = useGivenBack(sessionId);
  const handleSelectCode = useCallback((filePath: string, line: number | undefined, code: string) => {
    // The Changed tab already hands a repo-relative path; the Files tab browses the
    // whole filesystem and hands an absolute one. Shorten against the session cwd so
    // a quote reads the same from either surface (a path outside the cwd stays absolute).
    setPrefillText(buildSelectionPrefill(displayPathForPrefill(filePath, session?.cwd), line, code));
    // After what is typed, as its own paragraph ('attach', as a terminal block): the
    // caret lands after its colon, and a sentence already begun is still above it.
    setPrefillMode('attach');
    setPrefillNonce((n) => n + 1);
    // REVEAL the composer first: while the chat column is collapsed it is
    // `display:none`, so ChatInput's focus() lands on <body> and every keystroke
    // the user then types is LOST. Asking about a selection means going to the chat.
    // Reveal is the USER's choice, so it outlives a tab hop (applyOpenCollapse).
    revealChatForPrefill();
  }, [session?.cwd, revealChatForPrefill]);
  // "Inject to chat" from a side thread → the SAME prefill driver as a code
  // selection, with one difference: it KEEPS what the user has already typed and
  // puts the injected block in front of it. The summary variant takes a model turn
  // to arrive and the user is free to keep typing while it runs, so a replace would
  // eat both their sentence and its saved draft. Reveal must happen in this batch —
  // a collapsed chat column is `display:none`, so ChatInput's focus() would land on
  // <body> and eat the user's next keystrokes (same trap as handleSelectCode).
  const handleInjectFromThread = useCallback((text: string) => {
    setPrefillText(text);
    setPrefillMode('keep-draft');
    setPrefillNonce((n) => n + 1);
    revealChatForPrefill();
  }, [revealChatForPrefill]);
  // A terminal selection's "Add to chat": the output goes in as a block AFTER what
  // is typed ('attach'), so several blocks read in the order added and nothing is
  // sent. Reveals the chat like a code selection does (same display:none trap).
  const handleTerminalAddToChat = useCallback((text: string, source: string) => {
    setPrefillText(buildTerminalPrefill(text, source));
    setPrefillMode('attach');
    setPrefillNonce((n) => n + 1);
    revealChatForPrefill();
    log.info('session-panel', 'terminal selection added to the composer', { sessionId, source, chars: text.length });
  }, [sessionId, revealChatForPrefill]);
  // "Quote in session" from a task row elsewhere on the page: append the pill to
  // whatever is typed (a quote joins the sentence in progress, it does not lead
  // it), reveal, focus. Marking the event handled tells the sender the text has
  // a live home; otherwise it parks the text in the persisted draft instead.
  const threadsForInsert = useRef(threads);
  threadsForInsert.current = threads;
  const engineIsAcp = engineUi.isAcp;
  const engineIsAcpRef = useRef(engineIsAcp);
  engineIsAcpRef.current = engineIsAcp;
  useEffect(() => {
    const onInsert = (e: Event) => {
      const detail = (e as CustomEvent<ComposerInsertDetail>).detail;
      if (!detail || detail.sessionId !== sessionId || detail.handled) return;
      if (detail.within && !(panelRef.current && detail.within.contains(panelRef.current))) return;
      detail.handled = true;
      const rootKey = sessionDraftKey(sessionId);
      // "Snooze until something happens" names its skill as a Claude Code
      // command; an ACP engine gets the plain sentence (utils/wait-until.ts).
      const waitLead = detail.mode === 'lead' && startsWithWaitUntil(detail.text);
      const text = waitLead ? waitUntilPrefix({ acp: engineIsAcpRef.current }) : detail.text;
      const draftLeads = waitLead
        ? startsWithWaitUntil(composerTextRef.current)
        : composerTextRef.current.trimStart().startsWith(text.trimEnd());
      if (detail.mode === 'lead' && threadsForInsert.current.draftKey !== rootKey) {
        // A question page's composer posts into the question. A lead is for the
        // session itself: write it into the session's own draft and go back to
        // it (ChatInput reloads the draft on the key change).
        try { leadStoredDraft(rootKey, text); } catch { /* storage unavailable */ }
        const t = threadsForInsert.current;
        if (t.api.viewMode === 'linear') {
          t.api.clearQuote('insert', { keepDraft: true });
          setComposerFocusNonce((n) => n + 1);
        } else {
          t.stack.api.popTo(ROOT_THREAD_KEY, 'insert');
          // Main may stay a page beside the panel's own (Tree Mode keeps its
          // pages): its composer takes the focus then, never the question's.
          requestAnimationFrame(() => {
            if (threadsForInsert.current.stack.api.currentKey === ROOT_THREAD_KEY) setComposerFocusNonce((n) => n + 1);
            else focusPaneRef.current(ROOT_THREAD_KEY, false);
          });
        }
      } else if (detail.mode === 'lead' && draftLeads) {
        // A lead the draft already starts with (the same row clicked twice) only refocuses.
        setComposerFocusNonce((n) => n + 1);
      } else {
        setPrefillText(text);
        setPrefillMode(detail.mode === 'lead' ? 'keep-draft' : 'append');
        setPrefillNonce((n) => n + 1);
      }
      revealChatForPrefill();
      setActiveSession(sessionId);
    };
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert);
    return () => window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert);
  }, [sessionId, revealChatForPrefill]);
  // A keyboard jump to this column (pages/useHomeKeyboard.ts): the caret goes into its
  // composer, revealed first when the chat is collapsed, and the timeline stays put.
  useEffect(() => {
    const onFocus = (e: Event) => {
      const detail = (e as CustomEvent<ComposerFocusDetail>).detail;
      if (!detail || detail.sessionId !== sessionId || detail.handled) return;
      if (detail.within && !(panelRef.current && detail.within.contains(panelRef.current))) return;
      detail.handled = true;
      requestComposerFocus({ keepTimelinePosition: true });
      setActiveSession(sessionId);
    };
    window.addEventListener(COMPOSER_FOCUS_EVENT, onFocus);
    return () => window.removeEventListener(COMPOSER_FOCUS_EVENT, onFocus);
  }, [sessionId, requestComposerFocus]);
  // The transcript pill's "Quote" and "Comment" (beside "Ask here"): the passage,
  // with the user's comment under it, goes into the MAIN conversation's composer as
  // a quote. Nothing is sent: the user collects as many as they like and sends them
  // as one message, in the order added ('stack', prefill-place.ts). On a question
  // (its page, or the composer's target in Conversation Mode) the panel goes back
  // to the main conversation first; that question keeps its own draft.
  const quoteInChat = useCallback((passage: string, comment?: string) => {
    const t = threadsForInsert.current;
    // Conversation Mode: let go of the quoted question. Tree Mode stays where the
    // reader is: the quote goes into the composer of the page on screen.
    if (t.draftKey !== sessionDraftKey(sessionId) && t.api.viewMode === 'linear') {
      t.api.clearQuote('quote-in-chat', { keepDraft: true });
    }
    setPrefillText(buildPassagePrefill(passage, comment));
    setPrefillMode('stack');
    setPrefillNonce((n) => n + 1);
    revealChatForPrefill();
  }, [sessionId, revealChatForPrefill]);
  // The pill's Quote / Comment on a passage with a message id: kept as a comment on
  // its words (listed above the composer), never as text in the box. Same trip back
  // to the main conversation as above, since that is the composer that sends it;
  // the timeline stays where the user is reading.
  const addPassageComment = commentsStore.add;
  // A doc comment's row opens its doc (the Files tab); set once handleFileOpen exists below.
  const openDocRef = useRef<(path: string) => void>(() => {});
  const commentsApi = useMemo<SessionCommentsApi>(() => ({
    comments: commentsStore.comments,
    update: commentsStore.update,
    remove: commentsStore.remove,
    requestJump: (id, opts) => {
      const c = commentsStore.comments.find((x) => x.id === id);
      if (c?.doc) openDocRef.current(c.doc.path);
      commentsStore.requestJump(id, opts);
    },
    jump: commentsStore.jump,
    canComment: commentsStore.canComment,
    add: ({ pageKey, ...input }) => {
      // A doc comment is written beside its passage: the reader stays in the doc.
      if (input.doc) { addPassageComment(input); return; }
      const t = threadsForInsert.current;
      // Tree Mode: the comment stays on the page it was made on, in the view the
      // reader is in (never a trip back to Main, never another
      // page, so commenting does not lose the reader's place), and goes with that
      // page's next message. Conversation Mode lets go of the quoted question.
      if (t.api.viewMode === 'stack') {
        const head = pageKey ? t.api.tree.byKey.get(pageKey)?.headId : undefined;
        addPassageComment({ ...input, ...(head ? { thread: head } : {}) });
      } else {
        if (t.draftKey !== sessionDraftKey(sessionId)) t.api.clearQuote('quote-in-chat', { keepDraft: true });
        addPassageComment(input);
      }
      autoCollapsed.current = false;
      setChatCollapsed(false);
      // A phone keeps its keyboard down while the user marks more passages. A
      // comment made on a page left of the panel's own focuses that page's composer.
      if (!phoneLayer) {
        if (t.api.viewMode === 'stack' && pageKey !== undefined && pageKey !== t.stack.api.currentKey) focusPaneRef.current(pageKey, false);
        else setComposerFocusNonce((n) => n + 1);
      }
    },
  }), [commentsStore.comments, commentsStore.update, commentsStore.remove, commentsStore.requestJump, commentsStore.jump, commentsStore.canComment, addPassageComment, sessionId, phoneLayer]);
  // A tray row's Edit: show its passage and open its card with the words in the editor.
  const requestCommentJump = commentsStore.requestJump;
  const editPendingComment = useCallback(
    (id: string, origin: { x: number; y: number }) => requestCommentJump(id, { edit: true, origin }),
    [requestCommentJump],
  );
  // Messages the CLI had queued behind the turn that a Stop dropped: like Esc in
  // Claude Code, they go back into the input as he sent them (hooks/handed-back.ts),
  // ahead of anything typed since, and the "Delivered" bubbles go, since the model never saw them.
  const handBack = useLeanCallback((d: QueuedCancelledWire) => {
    d = withOpenEdits(d);
    const bubbleOf = (id: string) => optimisticMsgs.find((m) => m.queueId === id), back = handedBackOf(d, bubbleOf);
    noteGivenBack(threadsForInsert.current.draftKey, handedBackByRow(d, bubbleOf).map((r) => ({ row: r.row, text: r.text, files: r.attachments.map((a) => a.id) })));
    for (const id of d.messageIds ?? []) dismissFailed(id);
    log.info('session-panel', 'queued messages returned to the composer', { sessionId, messageIds: d.messageIds });
    if (back.attachments.length > 0) setAttachmentsBack((held) => [...(held ?? []), ...back.attachments]);
    if (!back.text) return;
    setPrefillText(back.text);
    setPrefillMode('handed-back');
    setPrefillNonce((n) => n + 1);
  }, [optimisticMsgs, noteGivenBack, dismissFailed, sessionId]);
  handBackRef.current = handBack;
  useEvent('session:queued-cancelled', (data) => {
    const d = data as QueuedCancelledWire;
    if (d.sessionId === sessionId && Array.isArray(d.messageIds)) handBack(d);
  });
  // A line comment from the diff → send straight to this session's main agent.
  const handleDiffComment = useCallback((message: string) => {
    void send(sessionId, message);
    return true;
  }, [send, sessionId]);
  // The Board tab's "Ask for a board" goes out through the composer's own send
  // path (optimistic bubble, queueing, retry), like a diff comment.
  const handleBoardSend = useCallback((text: string) => send(sessionId, text), [send, sessionId]);
  // Chat column in the split: resizable width (% of the split, its containing box) + collapse.
  // Fresh storage key (v3): re-baseline everyone at the new default. The middle
  // content pane (file preview / diff) is the priority — chat is a side column.
  const chatPanel = useResizablePanel('open-walnut-split-chat-w3', 30, 'right', { basis: 'parent' });
  // The chat column: the resizable width measures it while a view sits beside it,
  // Tree Mode's split measures it always (useTreeSplit).
  const chatPanelRef = chatPanel.panelRef as MutableRefObject<HTMLDivElement | null>;
  const chatColCallbackRef = useCallback((el: HTMLDivElement | null) => {
    chatColRef.current = el;
    if (splitOpen) chatPanelRef.current = el;
  }, [splitOpen, chatPanelRef]);
  // A chat the user hid comes back hidden (panelView.chatHidden); one the window hid does not.
  const [chatCollapsed, setChatCollapsed] = useState(() => panelView.chatHidden);
  chatCollapsedRef.current = chatCollapsed;
  // Was the collapse the WINDOW's decision (too narrow for both columns) or the
  // user's? An automatic collapse belongs to the view that asked for it, so
  // switching tabs drops it; a hand-hidden chat sticks until the user says
  // otherwise. Every user-driven toggle goes through collapseChat.
  const autoCollapsed = useRef(false);
  const collapseChat = useCallback((collapsed: boolean) => {
    autoCollapsed.current = false;
    setChatCollapsed(collapsed);
  }, []);
  /** A thread card's press on his words (thread-chat-beside.ts): the bar's Show chat. */
  const bringChat = useLeanCallback(() => collapseChat(false), []);
  // The kebab's Locate (and an inset panel's view request): the host's own find when it gave
  // one; else a nested column, whose session is not on screen as a column, opens it as one,
  // and any other panel finds its task on Home.
  const locateOwnTask = useLeanCallback((taskId: string) => {
    if (onLocateTask) onLocateTask(taskId);
    else if (inset) openTask(taskId, { sessionId });
    else locateTaskOnHome(taskId, navigate, { sessionId });
  }, [onLocateTask, inset, openTask, sessionId, navigate]);
  // Opening a view decides the chat column's fate: below the split floor the Inbox
  // tab opens on the letter alone (the chat column has a 280px floor, and half a
  // letter is worse than one click on "show chat"); any other view clears a
  // collapse that was automatic so a tab hop can't silently lose the chat.
  // The Board opens on the board alone when the chat would leave it under 480px
  // (the kanban's floor): the same automatic collapse, undone by the board's own
  // `Show chat` button, after which this panel never collapses the chat for the
  // Board again (the user's choice wins).
  // The Changed view follows the same rule below CHANGED_COLLAPSE_CHAT_BELOW (a
  // tree and a diff squeezed beside the chat wrap every code line), with its own
  // "the user showed the chat" memory.
  const boardChatRevealed = useRef(false);
  const changedChatRevealed = useRef(false);
  /** The Changed view's width beside the chat: measured from the split when a view is open in it, else estimated
   *  from the window. The split is a box when closed too (the chat's whole column), so its class tells, not its width. */
  const changedPaneWidthWithChat = useCallback((): number => {
    const split = panelRef.current?.querySelector<HTMLElement>('.session-panel-split');
    const chat = chatColRef.current;
    if (split && split.classList.contains('is-changed-open') && split.clientWidth > 0) {
      const chatW = chat && chat.clientWidth > 0 ? chat.clientWidth : Math.max(280, (split.clientWidth * chatPanel.pct) / 100);
      return split.clientWidth - chatW;
    }
    return boardPaneWidthWithChat(window.innerWidth, chatPanel.pct);
  }, [chatPanel.pct]);
  const applyOpenCollapse = useCallback((view: SessionSplitView) => {
    // A phone shows the view OR the chat (the view's `Chat` toggle), never both.
    if (isPhoneLayout() || (view === 'inbox' && window.innerWidth < SPLIT_MIN_WIDTH)) {
      autoCollapsed.current = true;
      setChatCollapsed(true);
      return;
    }
    if (view === 'board' && !boardChatRevealed.current && boardPaneWidthWithChat(window.innerWidth, chatPanel.pct) < KANBAN_COLLAPSE_CHAT_BELOW) {
      autoCollapsed.current = true;
      setChatCollapsed(true);
      log.info('session-panel', 'board opened with the chat collapsed', { sessionId, windowWidth: window.innerWidth });
      return;
    }
    if (view === 'changed' && !changedChatRevealed.current && changedPaneWidthWithChat() < CHANGED_COLLAPSE_CHAT_BELOW) {
      autoCollapsed.current = true;
      setChatCollapsed(true);
      log.info('session-panel', 'changed opened with the chat collapsed', { sessionId, windowWidth: window.innerWidth });
      return;
    }
    if (autoCollapsed.current) { autoCollapsed.current = false; setChatCollapsed(false); }
  }, [chatPanel.pct, sessionId, changedPaneWidthWithChat]);
  const revealChatForBoard = useCallback(() => {
    boardChatRevealed.current = true;
    collapseChat(false);
  }, [collapseChat]);
  // File-path click target for the Files split view. When set, the explorer roots
  // at the clicked file (backend lists its parent + preselects it, VS Code style)
  // instead of the session cwd. Cleared when the split closes / view switches.
  // `onHost`: the file lives on another host than the session's (absent = the session's).
  // `missing`: no host has it; the tree shows the session's cwd with that one line.
  // Toggle a split view: same view → close (exit fullscreen); other/none → open it.
  //
  // Exception kept: Files opened via a file-path click (fileViewTarget set) — the
  // chip's first click re-roots the explorer to the host's home so you can browse
  // the whole tree, the second closes. The re-root no longer loses your place: the
  // explorer's memory is scope-keyed, so the same file stays open and the tree
  // expands to it under the new root (that loss WAS the reported bug).
  /** The session whose chat's Show all brought this panel to full screen for its Threads: the pane's own Close takes it back (closeThreadsPane), its tab never does. */
  const sheetForThreads = useRef<string | null>(null);
  useEffect(() => { if (!isFullscreen) sheetForThreads.current = null; }, [isFullscreen]);
  const toggleView = useCallback((view: SessionSplitView) => {
    if (inset) {
      // A nested column has no split: a view (the kebab's Inbox / Code / Web) opens
      // with the task in its own column, the Locate path.
      const taskId = session?.taskId;
      log.info('session-panel', 'inset view request opens the task', { sessionId, view, taskId: taskId ?? '' });
      if (!taskId) return;
      locateOwnTask(taskId);
      return;
    }
    const rerooting = view === 'files' && fileViewTarget !== null && activeView === 'files';
    setFileViewTarget(null);
    if (rerooting) return; // Keep the selected file while returning the tree to host home.
    // `next` is computed from this render's activeView (already a dependency)
    // rather than inside the updater: the side effects below are not pure, and
    // StrictMode double-invokes an updater.
    const next = activeView === view ? null : view;
    traceInteraction(next ? `view-open:${next}` : `view-close:${view}`, { sessionId });
    setActiveView(next);
    // Phone: the view is a layer under the top bar (its Back closes it), never a
    // full-screen promotion over that bar.
    // A second click on the open view's tab closes that view and stays full
    // screen, back on the chat: the tab toggles its view, not the full screen;
    // X, Esc and the backdrop still leave full screen.
    if (next) { if (!isPhoneLayout()) enterFullscreen(); applyOpenCollapse(next); } else { collapseChat(false); }
    sheetForThreads.current = null;
  }, [enterFullscreen, fileViewTarget, activeView, applyOpenCollapse, collapseChat, inset, session?.taskId, sessionId, locateOwnTask]);
  // Open a view, never close it: every way that asks for one rather than toggling its tab (a link
  // to one of this task's threads, the menu's turn-on, Threads On, the chat's own thread line, an App
  // a plugin opens, the Code view). A view this panel's place kept from an earlier visit reads as open
  // but is not on screen until the panel is full screen, and the guard below closes a view out of full
  // screen: asked then, it claims full screen as an open does (2026-12-16, a walk on the deployed
  // build: a link to another task's thread, whose chat reopened with its Threads kept from before,
  // opened the chat and no card in 2 of 6 rounds). The chat shown over an open view (a phone's Chat
  // toggle) gives way to it again. tests/web/session-view-open-never-toggles.test.ts.
  const showView = useLeanCallback((view: SessionSplitView) => {
    // A panel on a page that is away never takes full screen from the one on screen.
    if (!isShown(shownSignal)) return;
    if (activeView !== view) { toggleView(view); return; }
    if (inset) return;
    if (!isPhoneLayout() && fullscreenPlace() !== sheetAt) enterFullscreen();
    applyOpenCollapse(view);
  }, [activeView, toggleView, inset, shownSignal, sheetAt, enterFullscreen, applyOpenCollapse]);
  // Threads only: the page is the task's Threads, so what covers them gives way: a split view kept
  // from before (closed outright: a Files toggle with a file in it only re-roots its tree), and the
  // chat where it takes a narrow column (a wide one shows it beside the list).
  const showThreadsView = useLeanCallback(() => {
    if (!threadsOnly) { showView('threads'); return; }
    if (activeView) { setFileViewTarget(null); setActiveView(null); collapseChat(false); }
    if (onlyNarrow) showOnlyChat(false);
  }, [threadsOnly, activeView, onlyNarrow, setFileViewTarget, setActiveView, collapseChat, showOnlyChat, showView]);

  // The App view (a plugin App's session pane, SessionPluginAppPane): `key` is the App's
  // registry key. The menu's row toggles like every view row (the same App again closes it);
  // a request from elsewhere (openSessionApp, with a document) only opens. The pane takes the
  // focus once per such open, never when a kept view brings it back on a reload.
  const appFocusWanted = useRef(false);
  const takeAppFocus = useLeanCallback(() => {
    const wanted = appFocusWanted.current;
    appFocusWanted.current = false;
    return wanted;
  }, []);
  const openAppView = useLeanCallback((key: string, opts?: { documentPath?: string; toggle?: boolean }) => {
    if (opts?.toggle && activeView === 'app' && panelApp?.key === key) { toggleView('app'); return; }
    setPanelApp((prev) => (opts?.documentPath ? withPanelAppDoc(prev, key, opts.documentPath) : withPanelApp(prev, key)));
    log.info('session-panel', 'app view open', { sessionId, appKey: key, withDocument: !!opts?.documentPath });
    // Focus goes to an App that opens, never to one already open (the focus frame runs on a new App).
    if (activeView !== 'app') appFocusWanted.current = true;
    showView('app');
  }, [activeView, panelApp?.key, setPanelApp, toggleView, showView, sessionId]);
  const setAppDocument = useLeanCallback((key: string, path: string | null) => {
    setPanelApp((prev) => withPanelAppDoc(prev, key, path));
  }, [setPanelApp]);
  const paneApps = useSessionPaneApps();
  const keptPaneApp = !inset && panelApp?.key ? paneApps.find((app) => app.key === panelApp.key) ?? null : null;
  const openAppViewRef = useRef(openAppView);
  openAppViewRef.current = openAppView;
  useEffect(() => {
    if (inset) return;
    const onOpen = (event: Event) => {
      const request = sessionAppOpenRequest(event);
      if (!request || request.sessionId !== sessionId) return;
      // Taken: the caller hears that a panel opened it.
      event.preventDefault();
      openAppViewRef.current(request.appKey, request.documentPath ? { documentPath: request.documentPath } : undefined);
    };
    window.addEventListener(SESSION_APP_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(SESSION_APP_OPEN_EVENT, onOpen);
  }, [inset, sessionId]);

  // The menu's Threads row: turns them on first when they are off, then opens them.
  const openThreads = useLeanCallback(async () => {
    const taskId = sessionTask?.id;
    if (!taskId) return;
    // On already: the row opens or closes the view, as every view row does.
    if (threadsKept) { toggleView('threads'); return; }
    setThreadsSaving(true);
    const saved = await setTaskThreads(taskId, true, taskStore);
    setThreadsSaving(false);
    if (!saved) return;
    threadsOpening.current = true;
    showThreadsView();
  }, [sessionTask?.id, threadsKept, taskStore, showThreadsView, toggleView]);
  const turnOffThreads = useLeanCallback(async () => {
    const taskId = sessionTask?.id;
    // From Threads only, Off clears it too (setTaskThreadsMode).
    if (taskId) await (threadsOnly ? setTaskThreadsMode(taskId, 'off', taskStore) : setTaskThreads(taskId, false, taskStore));
  }, [sessionTask?.id, taskStore, threadsOnly]);
  // The menu's Threads rows, the same on the desktop's Open group and the phone's rows.
  const threadsMenuRows = threadsMenu || threadsOnly ? {
    on: threadsOn || threadsOnly, onOpen: () => void openThreads(), onTurnOff: () => void turnOffThreads(),
    ...(threadsOnly ? { only: { chatShown: onlyChatShown, onShowChat: () => showOnlyChat(!onlyChatShown) } } : {}),
  // Threads are off as a whole for a task he had them on for: its row says so and opens the switch (never a silent loss).
  } : !threadsAsWhole && !inset && taskSlot === 'live' && !sessionTask?.org_role && sessionTask?.threads_on === true ? {
    on: false, off: true as const, onOpen: () => navigate(THREADS_SWITCH_PATH), onTurnOff: () => {},
  } : undefined;
  // The + menu's Threads row: picking keeps its flyout open, so he sees the page change under it.
  // One pick at a time: a second while the first saves is dropped.
  const modeSaving = useRef(false);
  // On opens the Threads view beside the chat, as the ⋮ menu's row does, once the task reads On
  // (a save outside the task list shows only with the task's next event); Off and Only close it
  // (the effects that follow the task's switch).
  const openThreadsOnOn = useRef(false);
  // "On, as cards" (threads_chat_cards): Threads On plus this task's chat choice, kept per task (chat-cards-mode.ts).
  const chatCardsOffered = useExperimental('threads_chat_cards');
  const [chatCardsView, pickChatCards] = useChatCardsView(sessionTask?.id ?? '');
  // With Threads modes off the row still holds the chat's two readings where the task keeps Threads.
  const cardsRow = !threadsChoice && chatCardsOffered && !inset && taskSlot === 'live' && !!sessionTask && threadsMode === 'on';
  const pickThreadsMode = useLeanCallback(async (pick: ThreadsPick) => {
    const taskId = sessionTask?.id;
    if (!taskId || modeSaving.current) return;
    const { save: mode, cards } = threadsPickEffect(threadsMode, pick);
    if (!mode) { if (cards !== undefined) pickChatCards(cards); return; }
    modeSaving.current = true;
    setThreadsSaving(true);
    const saved = await setTaskThreadsMode(taskId, mode, taskStore);
    setThreadsSaving(false);
    modeSaving.current = false;
    // The chat's choice goes with the mode it was picked with: a save that did not go keeps the old one.
    if (saved && cards !== undefined) pickChatCards(cards);
    openThreadsOnOn.current = saved && mode === 'on' && !leaderNode;
  }, [sessionTask?.id, taskStore, leaderNode, threadsMode, pickChatCards]);
  useEffect(() => {
    if (!openThreadsOnOn.current || threadsMode !== 'on' || threadsSaving) return;
    openThreadsOnOn.current = false;
    showThreadsView();
  }, [threadsMode, threadsSaving, showThreadsView]);
  // The + menu's Pure leader row (pure-leader-choice.ts): beside Threads, whatever its Threads are.
  const pureLeaderRow = usePureLeaderRow(sessionTask, !inset && taskSlot === 'live', taskStore);
  const plusChoices = useMemo<PlusMenuChoice[] | undefined>(() => {
    const rows = [
      ...(threadsChoice ? [threadsModeChoice(threadsMode, pickThreadsMode, chatCardsOffered ? chatCardsView : null)]
        : cardsRow ? [threadsModeChoice('on', pickThreadsMode, chatCardsView, false)] : []),
      ...(pureLeaderRow ? [pureLeaderRow] : []),
    ];
    return rows.length ? rows : undefined;
  }, [threadsChoice, cardsRow, threadsMode, pickThreadsMode, chatCardsOffered, chatCardsView, pureLeaderRow]);
  // The chat's thread lines (reply-thread-line.tsx) open this task's own Threads: the Threads view
  // beside the chat, Main's and a lead's too. Inside a node of the Org page (its chat) the node's own
  // host stands.
  const outerReplyHost = useContext(ReplyThreadContext);
  // The host and its opener go by what they read of the task (its id, whether it
  // keeps threads, the node that backs them), never the task: a write of it (a status line) is a new
  // object, and a new host drew every bubble of the chat again (tests/web/reply-host-stable.test.ts).
  const ownId = sessionTask?.id;
  const ownBacking = backingNode(sessionTask);
  // The chat's view is read when it runs (a lean callback runs the latest committed draw), never a
  // dependency: one made again on each switch to Threads and back made a new host, and every bubble
  // of the chat drew again on the click (tests/web/reply-host-stable.test.ts).
  // A nested panel has no split view: its task opens in its own column, which takes the ask.
  const showOwnThreads = useLeanCallback(() => {
    if (inset && ownId) askThreadsView(ownId);
    // Show all from a chat in its column: closed again, it is that column (2026-12-23). A view he opened by
    // its own tab leaves full screen only by his X (toggleView).
    const fromColumn = !inset && !isPhoneLayout() && fullscreenPlace() !== sheetAt;
    showThreadsView();
    if (fromColumn) sheetForThreads.current = sessionId;
  }, [inset, ownId, sheetAt, sessionId]);
  const closeThreadsPane = useLeanCallback(() => {
    const fromColumn = sheetForThreads.current === sessionId;
    toggleView('threads');
    if (fromColumn) exitFullscreen();
  }, [sessionId, toggleView, exitFullscreen]);
  const replyHost = useMemo<ReplyThreadHost | null>(() => {
    if (!ownId) return null;
    if (outerReplyHost?.chat === ownId) return outerReplyHost;
    if (ownKeeps) return { chat: ownId, showOwn: showOwnThreads, backing: ownBacking, replyField: ChatCardReplyRow, refCard: ThreadRefCard };
    return null;
  }, [ownId, outerReplyHost, ownKeeps, ownBacking, showOwnThreads]);
  // A task that keeps no Threads has no cards: its chat's opens need not bring its replies as written.
  useLayoutEffect(() => { if (ownId && !replyHost) noteChatReadsWritten(sessionId, false); }, [ownId, replyHost, sessionId]);
  // A link asked for this task's Threads (a thread push): open them once the task shows them on.
  // The ask is taken first, so one already answered (the view is up) never reopens it later.
  const threadsAskTick = useThreadsViewAskTick();
  // Only the task's own live chat on screen takes it: one kept mounted on a page that is away (Home
  // while the Org page shows), or an older chat of the task in another column, would open its Threads
  // where the link did not, and the panel the link opens would find no ask.
  useEffect(() => {
    // The task's current chat: an older one of it (an engine switch kept it) is not where the link opens.
    const current = sessionTask?.session_id ? sessionTask.session_id === sessionId : taskSlot === 'live';
    if (!ownKeeps || inset || !current) return;
    // While its page is on show, and again each time it comes back (after that commit, as an
    // effect of it ran).
    return whileShown(shownSignal, () => {
      if (!takeThreadsViewAsk(sessionTask?.id)) return;
      log.info('session-panel', 'threads view opened by a link', { sessionId, taskId: sessionTask?.id ?? '' });
      showThreadsView();
    }, { afterCommit: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownKeeps, inset, shownSignal, taskSlot, sessionTask?.id, sessionTask?.session_id, showThreadsView, sessionId, threadsAskTick]);
  // Threads off (turned off here, on another surface or by an agent, or a view kept over a reload
  // after that) close their view back to the chat; not while the menu's turn-on is on its way.
  useEffect(() => {
    if (threadsOnly && activeView === 'threads') { toggleView('threads'); return; }
    if (ownKeeps) { threadsOpening.current = false; return; }
    // Not before the page knows whether Threads are on at all (a first load reads them off until
    // its config answers), nor before the task is in hand: until then the view says what it waits for.
    if (activeView !== 'threads' || threadsOpening.current || taskView !== 'closes') return;
    log.info('session-panel', 'threads view closed: threads are off', { sessionId, taskId: sessionTask?.id ?? '' });
    toggleView('threads');
  }, [activeView, ownKeeps, threadsOnly, sessionTask, toggleView, sessionId, taskView]);
  // A Board view open for a task that does not lead (one restored from an earlier visit)
  // closes back to the chat instead of leaving a pane behind a tab that is gone. One the
  // user opened while the task led is held above (boardHeld) until they leave it.
  useEffect(() => {
    if (activeView !== 'board') return;
    // A session with no task has no Board either (its record is read: task-view-state.ts).
    if (taskView !== 'closes' && (boardTab !== 'hidden' || !session?.taskId)) return;
    log.info('session-panel', 'board view closed: the task no longer leads', { sessionId, taskId: session?.taskId ?? '' });
    toggleView('board');
  }, [activeView, boardTab, toggleView, sessionId, session?.taskId, taskView]);
  // Keep-alive for the Code view: once opened, it stays MOUNTED (css-hidden)
  // for the panel's lifetime. Unmounting destroys the iframe, and remounting
  // reboots the whole VS Code workbench (seconds, worse over a tunnel) — the
  // "switching back takes forever" report. display:none does not reload an
  // iframe; moving it in the DOM does, so the hidden container never moves.
  const [codeViewMounted, setCodeViewMounted] = useState(false);
  useEffect(() => {
    if (activeView === 'code') setCodeViewMounted(true);
  }, [activeView]);
  // ...but not FOREVER. display:none drops the iframe's renderer, not the VS
  // Code document inside it: its editor/terminal scrollers keep their tiled
  // compositing layers (measured in the system WKWebView at 2500×1400@2x:
  // +180MB of IOSurfaces per hidden workbench that never came back). A day of
  // columns that each once opened Code is how the Mac app's WebContent reached
  // 2.7GB of layer memory and 17s main-thread freezes on a swapping machine.
  // Keep the fast switch-back for a working session; release a workbench
  // nobody has looked at for a while (reopening reboots it, seconds).
  useEffect(() => {
    if (!codeViewMounted || activeView === 'code') return;
    const timer = setTimeout(() => {
      setCodeViewMounted(false);
      log.info('session-panel', 'code view released after idle', { sessionId, idleMs: CODE_VIEW_HIDDEN_TTL_MS });
    }, CODE_VIEW_HIDDEN_TTL_MS);
    return () => clearTimeout(timer);
  }, [codeViewMounted, activeView, sessionId]);
  // Clicking a file path in the chat opens it in the SAME split layout as
  // Changed/Files/Terminal — file explorer + preview on the left, the live chat
  // in the resizable right column (replaces the old full-screen FileViewer modal).
  // EVERY file type goes here, vault notes included: a click must never navigate
  // the app away from the session (that jump was reverted 2026-08-09). Notes get
  // an explicit "Open in Notes" button in the preview toolbar / right-click menu.
  // `endLine`: the last line of a range reference (`x.go:31-34`), flashed with `line`.
  // The path is looked up first (useClickedPathOpener): a session on one host often
  // names a file on another, which then opens from the host that has it.
  const outerFileHost = useContext(FileOpenHostContext);
  const openLocatedFile = useCallback((t: ClickedPathTarget, anywhere = false) => {
    traceInteraction('view-open:files-from-path', { sessionId });
    // From the click, the path's lookup included: what the user waits through.
    if (t.clickedAt !== undefined) traceInteraction('file-open', { sessionId, locateMs: Math.round(performance.now() - t.clickedAt) }, {}, t.clickedAt);
    const { path, line, endLine, term } = t;
    // A nested column has no Files split. A subagent's pane belongs to the chat around it, which
    // takes the file; a task opened on a Board shows it in a tab of its own with that task's chat
    // beside it, so the Board and this chat stay put.
    if (inset) {
      const at = { path, ...(t.host ? { host: t.host } : {}), ...(line ? { line } : {}), ...(endLine ? { endLine } : {}) };
      if (plainChat && outerFileHost?.(at)) return;
      openPopout('session', { id: sessionId, host: session?.host, cwd: session?.cwd, file: path, fileHost: t.host ?? '__local__', line, endLine });
      return;
    }
    // The plan's popup covers the split: it gives way to the file its words named. Its box holds the
    // chat's own draft, so nothing typed there goes with it.
    setPlanPopoverOpen(false);
    // A new nonce every time: the same path again still lands on it (the explorer
    // resets on it) after the reader browsed to another file in the tree.
    setFileViewTarget((prev) => t.missing
      ? { path: session?.cwd ?? '~', nonce: (prev?.nonce ?? 0) + 1, missing: missingPathLine(path, t.missing.checked, anywhere, t.missing.unreachable) }
      : { path, line, endLine, term, nonce: (prev?.nonce ?? 0) + 1, ...(t.elsewhere ? { onHost: { host: t.host } } : {}) });
    setActiveView('files');
    // Phone: the view is a layer under the top bar (its Back closes it), never a full-screen sheet over that bar.
    // The chat a Board or Changed view put away for its own width comes back beside the file.
    if (!isPhoneLayout()) { enterFullscreen(); applyOpenCollapse('files'); }
  }, [enterFullscreen, applyOpenCollapse, inset, plainChat, outerFileHost, session?.host, session?.cwd, sessionId, setActiveView, setFileViewTarget]);
  const handleFileOpen = useClickedPathOpener(openLocatedFile, { host: session?.host ?? undefined, cwd: session?.cwd ?? undefined, sessionId });
  openDocRef.current = (path) => handleFileOpen(path);
  // A path clicked in the terminal opens in Files with the terminal docked under
  // it, so the output that named the file stays in view (one frame: no reconnect).
  const terminalOnPhone = usePhoneLayout();
  const terminalDockAllowed = !inset && !terminalOnPhone;
  // A path no host has (a typo, a file the command has not written yet) says so
  // in the terminal and leaves the view as it was.
  const [terminalPathMissing, setTerminalPathMissing] = useState<{ text: string; nonce: number } | null>(null);
  // The height the docked terminals need (stacked panes): the dock grows to it.
  const [terminalWantPx, setTerminalWantPx] = useState(0);
  // The next places to try for a relative path when the one tried is missing
  // (the shell's directory, its repository root, the session's directory).
  const terminalFallback = useRef<string[]>([]);
  // The path as the terminal printed it: the missing note names it (the places tried were several).
  const terminalPrinted = useRef<string | null>(null);
  const openTerminalPathRef = useRef<(path: string, line?: number) => void>(() => {});
  const openTerminalTarget = useCallback((t: ClickedPathTarget) => {
    const next = terminalFallback.current.shift();
    if (t.missing && next) { openTerminalPathRef.current(next, t.line); return; }
    terminalFallback.current = [];
    if (t.missing) {
      const text = missingPathLine(terminalPrinted.current ?? t.path, t.missing.checked);
      setTerminalPathMissing((prev) => ({ text, nonce: (prev?.nonce ?? 0) + 1 }));
      return;
    }
    setTerminalPathMissing(null);
    if (terminalDockAllowed) setTerminalDock((d) => (d.on ? d : { ...d, on: true }));
    openLocatedFile(t);
  }, [openLocatedFile, setTerminalDock, terminalDockAllowed]);
  const openTerminalPath = useClickedPathOpener(openTerminalTarget, { host: session?.host ?? undefined, cwd: session?.cwd ?? undefined, sessionId });
  openTerminalPathRef.current = openTerminalPath;
  const handleTerminalPath = useCallback((link: TerminalPathLink) => {
    traceInteraction('view-open:files-from-terminal', { sessionId });
    terminalFallback.current = [...(link.fallbackPaths ?? [])];
    terminalPrinted.current = link.printed ?? null;
    openTerminalPath(link.path, link.line);
  }, [openTerminalPath, sessionId]);
  // The terminal docked under Changed / Files / Web: the dock remembers the view
  // it was last under, so "Show with Changed" from the Terminal view goes back there.
  const lastDockView = useRef<SessionSplitView>('changed');
  if (activeView && TERMINAL_DOCK_VIEWS.includes(activeView)) lastDockView.current = activeView;
  const dockViewLabel = DOCK_VIEW_LABEL[lastDockView.current] ?? 'Changed';
  const dockTerminal = useCallback(() => {
    const view = lastDockView.current;
    traceInteraction('terminal-dock:on', { sessionId, view });
    setTerminalDock((d) => ({ ...d, on: true }));
    setActiveView(view);
    applyOpenCollapse(view);
  }, [applyOpenCollapse, sessionId, setActiveView, setTerminalDock]);
  const undockTerminal = useCallback(() => {
    traceInteraction('terminal-dock:off', { sessionId });
    setTerminalDock((d) => ({ ...d, on: false }));
  }, [sessionId, setTerminalDock]);
  const maximizeTerminal = useCallback(() => {
    traceInteraction('view-open:terminal', { sessionId });
    setActiveView('terminal');
    applyOpenCollapse('terminal');
  }, [applyOpenCollapse, sessionId, setActiveView]);
  const resizeTerminalDock = useCallback((px: number) => setTerminalDock((d) => ({ ...d, px })), [setTerminalDock]);
  const terminalDocked = !terminalBlockedWhy && terminalDockAllowed && terminalDock.on && !!activeView && TERMINAL_DOCK_VIEWS.includes(activeView);
  const terminalShown = activeView === 'terminal' || terminalDocked;

  // A host:port service the session started (a dev server, a report page) opens
  // in the Web split view instead of a browser tab: remote ports come through an
  // SSH forward the server sets up, so "localhost:8080 on the dev box" just works.
  // The request carries a nonce so clicking the same link again reloads it.
  const openWebView = useCallback((url: string) => {
    traceInteraction('view-open:web-from-link', { sessionId });
    setFileViewTarget(null);
    setWebRequest((prev) => ({ url, nonce: (prev?.nonce ?? 0) + 1 }));
    setActiveView('web');
    applyOpenCollapse('web');
    // Phone: the view is a layer under the top bar (its Back closes it), as toggleView opens one.
    if (!isPhoneLayout()) enterFullscreen();
    log.info('session-web', 'service link opened in panel', { sessionId, url });
  }, [enterFullscreen, applyOpenCollapse, sessionId, setActiveView, setFileViewTarget, setWebRequest]);
  useEffect(() => { primeKnownServiceHosts(); }, []);
  // The servers this session started, listed in the Web view: asked only while it is open.
  // Slowly while the panel shows (the menu's count starts from it), every few seconds in the Web view.
  const webServers = useSessionServers(sessionId, { enabled: !inset && !missing, fast: activeView === 'web' });
  // The task's tabs in the person's browser, read once for the header pill and the phone's.
  const browserView = useBrowserView(!inset && !plainChat ? session?.taskId : undefined);
  // The page the Web view shows, by its port: the title row's server card marks it.
  const webShownPort = activeView === 'web' && webRequest?.url ? activeLocalPort(webRequest.url) : null;
  // Click delegation for the whole chat column: any rendered anchor (markdown
  // autolink, model-written HTML, tool output) whose href is a service. A plain
  // web link, a modified click (⌘/Ctrl/Shift/middle = "give me a real tab"), or a
  // click something inside already handled keeps the browser's own behavior.
  const handleServiceLinkClick = useCallback((e: ReactMouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    // An inset panel has no Web split: it keeps the browser's own.
    if (inset) return;
    const anchor = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || anchor.hasAttribute('data-native-link')) return;
    if (!consoleCanEmbedServices()) return;
    const url = classifyServiceHref(anchor.getAttribute('href') ?? '', {
      sessionHost: session?.host,
      sessionHostname: session?.hostname,
    });
    if (!url) return;
    e.preventDefault();
    openWebView(url);
  }, [openWebView, session?.host, session?.hostname, inset]);

  // "Engine settings" row in the composer's "+" menu and the popover it opens;
  // ChatInput only renders the generic action row, this hook owns the feature.
  const engineSettingsEntry = useEngineSettingsEntry({ sessionId, session, engineUi, onOpenPath: handleFileOpen });
  // "Snooze until something happens…" leads the root composer's "+" menu actions:
  // it starts the message, the user says what the task waits for, and this
  // session's AI sets the trigger up (utils/wait-until.ts). Not on a question page, whose composer
  // posts into the question rather than to the session's task.
  const onQuestionPage = !!threads.composerPlaceholder;
  // "Add a trigger…": a plugin's ready-made trigger armed here, or words for this session's AI.
  const prefillLead = useCallback((text: string) => {
    setPrefillText(text);
    setPrefillMode('keep-draft');
    setPrefillNonce((n) => n + 1);
  }, []);
  const triggerPicker = useTriggerPickerEntry({
    sessionId, taskId: session?.taskId, acp: engineIsAcp, enabled: !onQuestionPage, onPrefill: prefillLead,
  });
  // "Latest update": the session's recap (Overall / Latest), on demand instead of
  // a card above the composer. It leads the list: it is about this session, not an action.
  const latestUpdate = useLatestUpdateEntry({ sessionId, session });
  const transferAvailable = useCanOpenTransfer();
  const composerPlusActions = useMemo<PlusMenuAction[] | undefined>(() => {
    const lead = latestUpdate.action ? [latestUpdate.action] : [];
    // "Transfer harness/host…" sits under "Engine settings": both are about where this work runs.
    const transfer = transferAvailable ? transferPlusAction(session?.taskId) : null;
    const rest = [
      ...(triggerPicker.action ? [triggerPicker.action] : []),
      ...(engineSettingsEntry.plusMenuActions ?? []),
      ...(transfer ? [transfer] : []),
    ];
    if (!session?.taskId || onQuestionPage) {
      const own = engineSettingsEntry.plusMenuActions;
      return lead.length || own ? [...lead, ...(own ?? [])] : undefined;
    }
    const waitUntil: PlusMenuAction = {
      id: 'wait-until',
      level: 'menu',
      label: WAIT_UNTIL_LABEL,
      title: WAIT_UNTIL_TITLE,
      icon: WAIT_UNTIL_ICON,
      onSelect: () => {
        if (startsWithWaitUntil(composerTextRef.current)) {
          setComposerFocusNonce((n) => n + 1);
          return;
        }
        setPrefillText(waitUntilPrefix({ acp: engineIsAcp }));
        setPrefillMode('keep-draft');
        setPrefillNonce((n) => n + 1);
      },
    };
    return [...lead, waitUntil, ...rest];
  }, [engineSettingsEntry.plusMenuActions, triggerPicker.action, latestUpdate.action, session?.taskId, onQuestionPage, engineIsAcp, transferAvailable]);

  // Open the Inbox tab (optionally on one letter) — the arrival half of the
  // `/sessions?id=…&tab=inbox&letter=…` deep link.
  //
  // The split engages only when there is room for both columns: a letter needs
  // real width to read, and the chat column has a 280px floor, so a narrow
  // window lands on the letter alone (its show-chat toggle sits in the bar).
  const openInboxTab = useCallback((letterId?: string) => {
    setFileViewTarget(null);
    setInboxLetterId(letterId ?? null);
    setActiveView('inbox');
    applyOpenCollapse('inbox');
    enterFullscreen();
    log.info('inbox', 'session inbox tab opened', { sessionId, letterId: letterId ?? '' });
  }, [enterFullscreen, sessionId, applyOpenCollapse]);

  // A path in anything drawn in this panel (a letter, a thread card, a tool result, the Threads and
  // Board views, a link in a file already open) opens where every path in the chat's own text does:
  // the Files split, the chat beside it. No surface of a chat may cover the chat with the app's
  // viewer (utils/file-open-host.ts). A late lookup opens nothing once the person moved on: to a
  // newer file, another view, another letter or another session.
  const hostFileSeq = useRef(0);
  useLayoutEffect(() => () => { hostFileSeq.current++; }, [sessionId, session?.host, inboxLetterId, activeView]);
  // The file no machine that answered has, while another did not answer: its note offers Try again.
  const [missedFile, setMissedFile] = useState<{ req: OpenFileRequest; path: string } | null>(null);
  const openFileHere = useLeanCallback((req: OpenFileRequest): void => {
    const mine = ++hostFileSeq.current;
    const clickedAt = performance.now();
    const local = !req.host || ['local', '__local__'].includes(req.host);
    const anywhere = !!req.anywhere && !req.sourceOnly && local;
    log.info('file-open', 'path opened beside the chat', { sessionId, path: req.path, host: req.host ?? 'local', anywhere });
    void locateClickedPath(req.path, anywhere
      ? { anywhere, taskId: req.taskId, hintSessions: req.hintSessions }
      : { host: req.host, sourceOnly: req.sourceOnly }, { line: req.line, endLine: req.endLine }).then((located) => {
      if (mine !== hostFileSeq.current) return;
      const panelHost = session?.host && !['local', '__local__'].includes(session.host) ? session.host : undefined;
      openLocatedFile({ ...located, elsewhere: located.host !== panelHost, clickedAt }, anywhere);
      const missed = located.missing?.unreachable?.length ? { req, path: located.path } : null;
      if (missed || missedFile) setMissedFile(missed);
    });
  }, []);
  // What the panel answers a surface that asks it to take a file (utils/file-open-host.ts).
  const takeFile = useLeanCallback((req: OpenFileRequest): boolean => {
    // No room for two: the file would take the place of what named it (a Board and the card open on
    // it, a thread's page) with no way back to it. The app's viewer opens over it, and closes back.
    if (phoneWidth || window.innerWidth < FILE_BESIDE_MIN_WIDTH) return false;
    // Under a dialog the file would open out of sight: the viewer opens over that too. The plan's
    // popup closes instead (openLocatedFile).
    if (!planPopoverOpen && modalCovers(panelRef.current)) return false;
    openFileHere(req);
    return true;
  }, []);
  useLayoutEffect(() => {
    if (!fileHostRef) return;
    fileHostRef.current = takeFile;
    return () => { if (fileHostRef.current === takeFile) fileHostRef.current = null; };
  }, [fileHostRef, takeFile]);
  // `missing`: a panel whose session is gone may draw no root, and draws one once it is found.
  useLayoutEffect(() => (panelRef.current ? markFileOpenHost(panelRef.current, takeFile) : undefined), [takeFile, missing]);
  // A pop-out opened for a file: once, when the session (its host says where the file is) is known.
  const initialFileOpened = useRef(false);
  const sessionKnown = !!session;
  useEffect(() => {
    if (!initialFile || !sessionKnown || initialFileOpened.current) return;
    initialFileOpened.current = true;
    openFileHere(initialFile);
  }, [initialFile, sessionKnown, openFileHere]);
  // planPopoverRef removed — modal uses backdrop click

  // Auto-refresh plan content when modal opens
  useEffect(() => {
    if (planPopoverOpen && shouldFetchPlan) {
      planRefresh();
    }
  }, [planPopoverOpen, shouldFetchPlan, planRefresh]);

  // Listen for PlanCard expand → open the same plan modal
  useEffect(() => {
    const handler = () => setPlanPopoverOpen(true);
    window.addEventListener('open-plan-modal', handler);
    return () => window.removeEventListener('open-plan-modal', handler);
  }, []);

  // Reset execute state when session changes. The split view, its file, service
  // and letter, and full screen are kept per place, and the place names the
  // session: the next session shows its own (a service URL belongs to the session
  // that printed it, whose host decides where the tunnel goes).
  // Full screen and the view are the place's: a panel that moves on to another
  // session (or remounts on one, as the hosts keyed by session do) shows that
  // session's, and the one it left is there again on the way back, until the user
  // leaves full screen, enters it elsewhere or opens a column on Home.
  useResetOnChange(sessionId, () => {
    setExecuting(false);
    setExecuteError(null);
    setExecuteStarted(false);
    setPlanPopoverOpen(false);
    setNotesOpen(false);
    setMessagesOpen(false);
  });
  // The place this panel shows changed (another session, another page of a
  // plugin): the chat comes back as the user left it there, and a view kept
  // there decides the chat's fate the way opening it did. Also on mount.
  const restoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (restoredFor.current === sheetAt) return;
    const first = restoredFor.current === null;
    restoredFor.current = sheetAt;
    if (!first) { autoCollapsed.current = false; setChatCollapsed(chatHiddenRef.current); }
    if (activeView && !chatHiddenRef.current) applyOpenCollapse(activeView);
  }, [sheetAt, activeView, applyOpenCollapse]);
  // The Changed view's panel can settle at its size after the view opened (full screen
  // lands a frame later, the window is resized): it gets the same rule as it opens.
  // Read as state, so a window crossing into or out of the phone layout runs it again.
  const changedOnPhone = usePhoneLayout();
  useEffect(() => {
    if (activeView !== 'changed' || chatCollapsed || changedOnPhone) return;
    const split = panelRef.current?.querySelector<HTMLElement>('.session-panel-split');
    if (!split || typeof ResizeObserver === 'undefined') return;
    const check = () => {
      if (changedChatRevealed.current || chatHiddenRef.current) return;
      if (changedPaneWidthWithChat() >= CHANGED_COLLAPSE_CHAT_BELOW) return;
      autoCollapsed.current = true;
      setChatCollapsed(true);
      log.info('session-panel', 'changed collapsed the chat (too narrow)', { sessionId, width: split.clientWidth });
    };
    // Collapsed on the next frame, never inside the observer's own callback: a layout change
    // there leaves its notifications undelivered (WebKit reports that as a page error).
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(check);
    });
    ro.observe(split);
    return () => { ro.disconnect(); cancelAnimationFrame(frame); };
  }, [activeView, chatCollapsed, changedOnPhone, changedPaneWidthWithChat, sessionId]);
  // The chat the user hid is kept with the view; one the window hid is not.
  // Written only when it moved while the same place showed: a move to another
  // place restores that place's, it never writes this one's onto it.
  const { setChatHidden } = panelView;
  const lastChat = useRef({ at: sheetAt, collapsed: chatCollapsed });
  useEffect(() => {
    const last = lastChat.current;
    lastChat.current = { at: sheetAt, collapsed: chatCollapsed };
    if (last.at !== sheetAt || last.collapsed === chatCollapsed) return;
    setChatHidden(chatCollapsed && !autoCollapsed.current);
  }, [chatCollapsed, sheetAt, setChatHidden]);

  // ── Inbox deep link (`/sessions?id=…&tab=inbox&letter=…`) ──
  // Two arrival paths, because the panel that must react usually does not exist
  // yet when the link is followed: a MOUNTED panel hears the event, a freshly
  // mounted one claims the parked request (session-inbox-link.ts). Declared AFTER
  // the reset effect above deliberately — effects run in declaration order, so a
  // link claimed before the reset would be wiped by it on the same commit.
  //
  // The claim is REMEMBERED per session id, not applied once. Claiming empties the
  // mailbox, but the reset effect above runs AGAIN on any effect replay — React
  // StrictMode double-invokes a newly mounted subtree's effects in dev, and a
  // remount does the same in any build — and its second pass set activeView back
  // to null with the park already gone, so the deep link landed on a plain session
  // column with no tab and no fullscreen. Re-applying from the ref makes the
  // arrival idempotent instead of order-critical.
  const claimedInboxLink = useRef<{ sid: string; letterId?: string; at: number } | null>(null);
  useEffect(() => {
    // An inset panel has no Inbox tab: the link is the session's own column's to claim.
    if (inset) return;
    const remembered = claimedInboxLink.current?.sid === sessionId
      ? claimedInboxLink.current : null;
    const claimed = consumeSessionInboxLink(sessionId) ?? remembered;
    if (claimed) {
      claimedInboxLink.current = {
        sid: sessionId, at: Date.now(), ...(claimed.letterId ? { letterId: claimed.letterId } : {}),
      };
      openInboxTab(claimed.letterId);
    }
    const onLink = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId?: string; letterId?: string }>).detail;
      if (!detail || detail.sessionId !== sessionId) return;
      consumeSessionInboxLink(sessionId); // claim it so a later mount can't re-pop
      claimedInboxLink.current = {
        sid: sessionId, at: Date.now(), ...(detail.letterId ? { letterId: detail.letterId } : {}),
      };
      openInboxTab(detail.letterId);
    };
    window.addEventListener(SESSION_INBOX_LINK_EVENT, onLink);
    return () => window.removeEventListener(SESSION_INBOX_LINK_EVENT, onLink);
  }, [sessionId, openInboxTab, inset]);
  // The host's own request: applied on each new value, and again on an effect replay (StrictMode,
  // a remount), which has just run the reset above. openInboxTab is read from a ref because it
  // changes with the chat's width, and a resize is no request.
  const openInboxTabRef = useRef(openInboxTab);
  openInboxTabRef.current = openInboxTab;
  useEffect(() => {
    if (!inboxRequest || inset) return;
    openInboxTabRef.current();
  }, [inboxRequest, inset]);

  // If the user exits fullscreen (ESC / backdrop, or the `fullscreen:yield` that
  // opening another column fires — useFullscreen.tsx) while a split view is open,
  // close it too so the body returns to the normal single-column chat. The yield
  // and an Inbox deep link for THIS panel can arrive in one tick; open-session.ts
  // orders them so the batch never commits with fullscreen off and the tab open,
  // which is the only way this guard would eat a view a link just asked for.
  //
  // A link followed from another page no longer needs a re-assert here: this
  // panel's full screen survives a route change (useFullscreen keepAcrossRoutes),
  // so the router catching up with the URL is not an exit any more.
  useEffect(() => {
    // A phone never promotes a view to fullscreen: there the view is a layer,
    // and its Back is what closes it. A second panel of the same place (the one
    // full screen holds is the other) leaves the view they share alone.
    if (isFullscreen || !splitOpen || isPhoneLayout() || fullscreenPlace() === sheetAt) return;
    setActiveView(null);
    setFileViewTarget(null);
  }, [isFullscreen, splitOpen, sheetAt, setActiveView, setFileViewTarget]);

  // planCompleted=true means the plan is definitively done — show Execute even if session is still running
  // (SSH FIFO sessions stay alive after plan completion; execution creates a new session anyway).
  // For exec sessions without planCompleted, require the session to be stopped.
  const showExecuteButtons =
    (session?.planCompleted === true || (plan && !planLoading && session?.process_status !== 'running'))
    && session?.process_status !== 'error'
    && !executeStarted;

  const handleExecuteContinue = useCallback(async () => {
    setExecuting(true);
    setExecuteError(null);
    try {
      await executePlanContinue(sessionId);
      setExecuteStarted(true);
    } catch (err) {
      setExecuteError(err instanceof Error ? err.message : String(err));
    } finally {
      setExecuting(false);
    }
  }, [sessionId]);

  const handleClearContextExecute = useCallback(async () => {
    const clickedSessionId = sessionIdRef.current; // snapshot at click time
    setExecuting(true);
    setExecuteError(null);
    try {
      const result = await executePlanSession(sessionId);
      setExecuteStarted(true);
      // Only navigate if user is still viewing the same session
      if (result.sessionId && sessionIdRef.current === clickedSessionId) {
        onSessionReplaced?.(sessionId, result.sessionId);
      }
    } catch (err) {
      setExecuteError(err instanceof Error ? err.message : String(err));
    } finally {
      setExecuting(false);
    }
  }, [sessionId, onSessionReplaced]);

  // Retry — resume path: session auto-recovers via WS status events, nothing to do.
  // Retry — fallback path: listen for task:updated to detect new session linked after retry.
  const retryTaskIdRef = useRef<string | null>(null);
  const handleResuming = useCallback(() => {
    // processNext() emits SESSION_STATUS_CHANGED which updates session state.
    // Error banner clears automatically when errorMessage is cleared.
  }, []);
  const handleRetried = useCallback((taskId: string) => {
    retryTaskIdRef.current = taskId;
  }, []);
  // Its folder was gone and it moved (FolderGoneBanner): the same session reads its new
  // record; a new conversation for the task takes over the way a retry's fresh start does.
  const handleFolderMoved = useCallback((result: ContinueInNewFolderResult) => {
    if (result.status === 'started') handleRetried(result.taskId);
    void rereadRecord();
  }, [rereadRecord, handleRetried]);

  // Opening a session that sits in 'error' re-checks its host immediately.
  // A record can stay frozen on a stale "unable to reach remote host" for hours
  // after the tunnel came back (2026-09-03: two hours, while that same host's
  // files opened fine in the Files tab). The server-side recheck sends nothing to
  // the session and converges the record from the daemon's own snapshot, so the
  // normal session:status-changed event is what updates this UI — there is no
  // parallel status path here. Non-blocking: no spinner over the panel, the
  // content stays interactive, only the banner sentence changes.
  // `for` stamps which session the answer belongs to: this panel can be handed a
  // different sessionId without remounting (prefix adoption, fork replacement),
  // and a previous session's verdict must never label the new one's banner.
  const [recheck, setRecheck] = useState<{
    for: string;
    phase: 'idle' | 'checking' | 'done';
    reachable?: boolean;
    infraClaim?: boolean;
  }>({ for: sessionId, phase: 'idle' });
  const inErrorState = session?.process_status === 'error';
  useEffect(() => {
    if (!inErrorState) return;
    if (!claimRecheckSlot(sessionId)) return;
    let cancelled = false;
    setRecheck({ for: sessionId, phase: 'checking' });
    log.info('session-panel', 'session opened in error — rechecking host connectivity', { sessionId });
    recheckSession(sessionId).then((r) => {
      if (cancelled) return;
      setRecheck({ for: sessionId, phase: 'done', reachable: r.reachable, infraClaim: r.infraClaim });
      log.info('session-panel', 'session recheck answered', {
        sessionId,
        checked: r.checked,
        reachable: r.reachable,
        alive: r.alive ?? null,
        processStatus: r.processStatus,
        reason: r.reason ?? null,
      });
    }).catch((err) => {
      if (cancelled) return;
      setRecheck({ for: sessionId, phase: 'idle' });
      log.warn('session-panel', 'session recheck failed', {
        sessionId, error: err instanceof Error ? err.message : String(err),
      });
    });
    return () => { cancelled = true; };
  }, [sessionId, inErrorState]);
  const [restartBusy, setRestartBusy] = useState(false);
  const handleRestart = useCallback(async () => {
    log.info('session-panel', 'restart button clicked', { sessionId });
    setRestartBusy(true);
    try {
      const result = await restartSession(sessionId);
      log.info('session-panel', 'restart API returned', { sessionId, result });
    } catch (err) {
      log.error('session-panel', 'restart API failed', {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    setRestartBusy(false);
  }, [sessionId]);

  const handleOpenVscodeError = useCallback((error: unknown) => {
    notify({
      kind: 'operation-error',
      toastReason: 'failure', severity: 'error',
      title: 'Could not open VS Code',
      body: error instanceof Error ? error.message : String(error),
      persistent: false,
      dedupKey: `session-vscode:${sessionId}:${Date.now()}`,
      sessionId,
    });
  }, [notify, sessionId]);

  const supervisionSnapshot = useSessionSupervision(sessionId, session?.host, missing);
  const [cronDetailOpen, setCronDetailOpen] = useState(false);
  useResetOnChange(sessionId, () => { setCronDetailOpen(false); });
  const terminateBusy = supervisionSnapshot.writing;
  const handleTerminate = useCallback(async () => {
    log.info('session-panel', 'terminate button clicked', { sessionId });
    try {
      await stopSupervisedSession(sessionId);
    } catch (err) {
      // Only a session that owns scheduled jobs asks before a forced stop; any other refusal is
      // said by the stop's own error line (session-supervision-store.ts stopNeedsConfirm).
      if (stopNeedsConfirm(err)) {
        const proceed = await confirmDialog({
          title: 'Stop session and automatic recovery?',
          message: 'This stops the CLI and disables automatic recovery. Session-only crons stop with it. Directory-shared durable crons may still run in another session; stopping this session does not delete those jobs.',
          confirmLabel: 'Stop session',
          cancelLabel: 'Keep running',
          danger: true,
        });
        if (proceed) {
          try {
            await stopSupervisedSession(sessionId, true);
          } catch (err2) {
            log.error('session-panel', 'forced terminate API failed', {
              sessionId,
              error: err2 instanceof Error ? err2.message : String(err2),
            });
          }
        }
      } else {
        log.error('session-panel', 'terminate API failed', {
          sessionId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }, [sessionId, confirmDialog]);

  // Investigate — freeze an evidence bundle + open a manual incident, then copy
  // every id (session/task/incident/bundle/host) to the clipboard so the human
  // can paste them into a debug session. The chip confirms inline; the timer is
  // cleaned up on unmount / session change.
  const [investigating, setInvestigating] = useState(false);
  const [investigateResult, setInvestigateResult] = useState<{ kind: 'ok'; id: string } | { kind: 'error' } | null>(null);
  const investigateTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => { clearTimeout(investigateTimerRef.current); }, []);
  const handleInvestigate = useCallback(async () => {
    if (investigating) return;
    log.info('session-panel', 'investigate button clicked', { sessionId, taskId: session?.taskId });
    setInvestigating(true);
    setInvestigateResult(null);
    // Kick off capture, then hand the PENDING text promise to the clipboard
    // synchronously — Safari/WKWebView reject a write issued after the await
    // (user-gesture expired), which silently dropped the copy there.
    const capture = investigateSession(sessionId, session?.taskId);
    const clipPromise = capture.then(({ incident }) => buildInvestigationClip({
      sessionId,
      taskId: session?.taskId,
      incidentId: incident.id,
      bundlePath: incident.bundlePath,
      host: session?.host,
    }));
    const copyDone = copyTextDeferred(clipPromise).catch(() => 'failed' as const);
    try {
      const { incident } = await capture;
      log.info('session-panel', 'investigate captured evidence', { sessionId, incidentId: incident.id, bundlePath: incident.bundlePath });
      const copyResult = await copyDone;
      if (copyResult === 'failed') log.warn('session-panel', 'investigate clipboard copy failed', { sessionId, incidentId: incident.id });
      setInvestigateResult({ kind: 'ok', id: incident.id });
      clearTimeout(investigateTimerRef.current);
      investigateTimerRef.current = setTimeout(() => setInvestigateResult(null), 6000);
    } catch (err) {
      log.error('session-panel', 'investigate failed', {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
      setInvestigateResult({ kind: 'error' });
      clearTimeout(investigateTimerRef.current);
      investigateTimerRef.current = setTimeout(() => setInvestigateResult(null), 4000);
    } finally {
      setInvestigating(false);
    }
  }, [investigating, sessionId, session?.taskId, session?.host]);
  useEvent('task:updated', (data: unknown) => {
    const d = data as { task?: { id?: string; exec_session_id?: string; plan_session_id?: string } };
    const t = d.task;
    if (!t?.id || !retryTaskIdRef.current || t.id !== retryTaskIdRef.current) return;
    const newSessionId = t.exec_session_id ?? t.plan_session_id;
    if (newSessionId) {
      retryTaskIdRef.current = null;
      onSessionReplaced?.(sessionId, newSessionId);
    }
  });

  /** One send path for the composer. The question wiring (pre-assigned uuid,
   *  anchor + meta in ONE PATCH, the orientation line) is usePanelThreads'. */
  const threadSend = threads.sendAnchored;
  const sendAnchored = useCallback(async (
    message: string, images: ImageAttachment[] | undefined, interrupt: boolean, targetKey?: string, origin?: DraftOrigin,
  ): Promise<boolean> => {
    // A passage the quote pill held through dictation has served its purpose once
    // the user sends.
    releaseSelectionHold(panelRef.current);
    return threadSend(message, images, interrupt, targetKey, origin);
  }, [threadSend]);

  // Every send goes to THIS session. An "@" reference in the text is a pill the
  // agent receives (plus a server-appended reference card); the composer never
  // routes a message to another session — that is the agent's call.
  // ONE send for a composer, the panel's or the split's left half (`targetKey`,
  // its question): an engine picked for this message starts the task's new
  // session on it, else the question wiring (usePanelThreads' sendAnchored).
  const sendFor = useCallback(async (message: string, images: ImageAttachment[] | undefined, targetKey?: string, origin?: DraftOrigin) => {
    const switchOpts = engineSwitch.sendOptions;
    if (switchOpts) {
      // Taken before the send: the picker this click closes would ask for the same switch once more, without the message.
      const picked = engineSwitch.pick;
      engineSwitch.clear();
      const ok = await send(sessionId, message, images, origin ? { ...switchOpts, draftOrigin: origin } : switchOpts);
      if (ok) engineSwitch.markSent(); else engineSwitch.putBack(picked);
      return ok;
    }
    return sendAnchored(message, images, false, targetKey, origin);
  }, [sendAnchored, send, sessionId, engineSwitch.sendOptions, engineSwitch.pick, engineSwitch.clear, engineSwitch.putBack, engineSwitch.markSent]);
  // Main's quick actions ride its own composer's "+", not a bar of their own.
  // Waiting = deriveDisplayStatus's rule (a live process holds the prompt); a stopped
  // Main with a stale prompt on its record takes a typed message, so it takes these too.
  const promptOpen = (session?.process_status === 'running' || session?.process_status === 'idle') && !!pendingPermission;
  // A person's message answers a Claude prompt with Deny (the server's closesPrompt rule).
  const promptWarning = promptOpen && (session?.engine ?? 'claude') === 'claude'
    ? (pendingPermission?.toolName === 'AskUserQuestion' ? 'Sending a message dismisses the open question' : 'Sending a message denies the open prompt')
    : null;
  const deniedPromptId = promptWarning ? (pendingPermission && 'requestId' in pendingPermission ? pendingPermission.requestId : undefined) : undefined;
  const handleSend = useCallback((message: string, images?: ImageAttachment[], origin?: DraftOrigin) => {
    // Enter (or the send button) to the first frame drawn after it, from the key's own time:
    // the box clears and the message shows in that frame (the send goes on over the socket).
    traceInteraction('send', { sessionId }, {}, (window as { event?: Event }).event?.timeStamp);
    // The message denies the open prompt: its card will say so, not "Denied".
    if (deniedPromptId) markDeniedByMessage(deniedPromptId);
    return sendFor(message, images, undefined, origin);
  }, [sendFor, deniedPromptId, sessionId]);

  // Voice conversation (experimental): a pause sends what was said, with the voice-reply hint,
  // so the answer opens with a short spoken part that is read aloud.
  const voiceOn = useExperimental('voice_conversation');
  // Talking here is reading what stands above, as the first key of a typed message is (markRead below).
  const spokeHereRef = useRef<() => void>(() => {});
  const sendVoice = useLeanCallback((text: string, userUuid?: string) => {
    spokeHereRef.current();
    return send(sessionId, text, undefined, { hints: { 'voice-reply': {} }, ...(userUuid ? { userUuid } : {}) });
  }, [send, sessionId]);
  // Words of a take voice mode did not send on its own go after what is typed, for the person to send or drop.
  const keepVoiceWords = useLeanCallback((text: string) => {
    setPrefillText(text);
    setPrefillMode('append');
    setPrefillNonce((n) => n + 1);
  }, []);
  const voice = useVoiceConversation(sessionId, sendVoice, keepVoiceWords);
  useVoiceEndsWithExperiment(voiceOn, voice);
  // Save for later (experimental): words put aside above the composer, sent only when the person
  // sends them, each exactly as a typed send (useSavedMessages, SavedStrip).
  const saveForLaterOn = useExperimental('chat_save_for_later');
  const savedSendRef = useRef<(text: string, images: ImageAttachment[] | undefined, origin: DraftOrigin) => void | Promise<boolean>>(() => Promise.resolve(false));
  const saved = useSavedMessages(sessionId, saveForLaterOn, (text, images, origin) => savedSendRef.current(text, images, origin));

  const mainQuickActions = useMainQuickPlusActions(
    onQuestionPage ? null : sessionTask,
    promptOpen,
    handleSend,
    macSessionAway ? leaderText('Your Mac is away: sending waits until it is back.') : undefined,
  );
  // Compact without typing /compact: a "+" row. Not on a question page or with an engine switch
  // picked: there the next message goes elsewhere.
  const compactHistoryFacts = useMemo(
    () => (historyLoading ? undefined : factsFromHistory(historyMessages)),
    [historyLoading, historyMessages],
  );
  // Walnut's own idle compaction is quiet: the composer stays as it was (a send, never a Stop), and a
  // message typed meanwhile goes out after it (the CLI runs it as its own turn).
  const idleCompacting = useIdleCompacting(sessionId);
  // An engine that wakes shows no turn for seconds, and Stop keeps its message from starting one.
  const composerStreaming = (isStreaming || (engineIsAcp && turnOnItsWay(optimisticMsgs))) && !idleCompacting;
  const compactContext = useCompactContext({
    sessionId: onQuestionPage || engineSwitch.pick ? undefined : sessionId,
    session,
    acp: engineIsAcp,
    running: isStreaming || session?.process_status === 'running',
    idleCompacting,
    send: handleSend,
    historyFacts: compactHistoryFacts,
  });
  const plusActions = useMemo(() => {
    const base = mainQuickActions.length ? [...(composerPlusActions ?? []), ...mainQuickActions] : composerPlusActions;
    const compactRow = compactContext.plusAction;
    return compactRow && !onQuestionPage && !engineSwitch.pick ? [...(base ?? []), compactRow] : base;
  }, [composerPlusActions, mainQuickActions, compactContext.plusAction, onQuestionPage, engineSwitch.pick]);

  // An html-app island's "Send to AI" (island-host.ts): the session's own send, never
  // anchored to a side thread the composer may have open.
  const islandHost = useMemo<IslandHost>(() => ({
    sessionId,
    sendResult: (text: string) => send(sessionId, text),
  }), [sessionId, send]);

  const handleInterruptSendRaw = useCallback((message: string, images?: ImageAttachment[], origin?: DraftOrigin) => {
    return sendAnchored(message, images, true, undefined, origin);
  }, [sendAnchored]);

  // The main composer's sends carry the pending quotes and comments: each quote with
  // its comment, in the order added, ahead of the typed words. Only an ACCEPTED send
  // turns them into marks; a refused one leaves them pending for the next try.
  // The send CLAIMS them at once, so a second send before this one is accepted
  // cannot carry them again. A slash command is a command, not a message: it goes
  // as typed and the comments wait.
  // Tree Mode: each page's composer carries only the comments made on that page
  // (`pageOf` names it at send time; null outside Tree Mode: all of them).
  const claimComments = commentsStore.claim;
  const settleComments = commentsStore.settle;
  const commentPageOfRef = useRef(commentPageOf);
  commentPageOfRef.current = commentPageOf;
  const withComments = useCallback((
    sendFn: (message: string, images?: ImageAttachment[], origin?: DraftOrigin) => Promise<boolean>,
    pageOf: () => string | null,
  ) => async (message: string, images?: ImageAttachment[], origin?: DraftOrigin): Promise<boolean> => {
    if (message.trimStart().startsWith('/')) return sendFn(message, images, origin);
    const page = pageOf();
    const carried = claimComments(page === null ? undefined : (c) => commentPageOfRef.current(c) === page);
    if (carried.length === 0) return sendFn(message, images, origin);
    const ids = carried.map((c) => c.id);
    log.info('session-panel', 'sending with passage comments', { sessionId, count: carried.length, page: page === null ? null : page === ROOT_THREAD_KEY ? 'main' : 'question' });
    let ok = false;
    try {
      // Doc comments' paths and how to answer them ride the send as a hint, for the model
      // only (passage-comments.ts composeForSend); inline when this session's next send
      // already carries an object context of another surface, which a second would replace.
      // The store is capped (HINT_CONTEXT_STORE_TIMEOUT_MS): past it, or refused, the comments go inline.
      const composed = await composeForSend(carried, message,
        async (name, text) => {
          const r = await apiPost<{ id?: unknown }>('/api/v1/hints/context', { name, text }, { timeoutMs: HINT_CONTEXT_STORE_TIMEOUT_MS, quietStatuses: [503] });
          return typeof r?.id === 'string' ? r.id : '';
        },
        { inline: hasPendingHintsSource(sessionId) || hasPendingHint(sessionId, DOC_COMMENTS_HINT) });
      if (composed.hints) setPendingHints(sessionId, composed.hints);
      try {
        ok = await sendFn(composed.text, images, origin);
      } finally {
        // A send that did not go leaves no hint of its own for the next one.
        if (!ok && composed.hints) for (const [kind, h] of Object.entries(composed.hints)) dropPendingHint(sessionId, kind, h.arg);
      }
    } finally {
      settleComments(ids, ok);
    }
    return ok;
  }, [sessionId, claimComments, settleComments]);
  const ownCommentPage = useCallback(() => (treeModeRef.current ? threadsForInsert.current.stack.api.currentKey : null), []);
  const handleComposerSend = useMemo(() => withComments(handleSend, ownCommentPage), [withComments, handleSend, ownCommentPage]);
  const handleInterruptSend = useMemo(() => withComments(handleInterruptSendRaw, ownCommentPage), [withComments, handleInterruptSendRaw, ownCommentPage]);
  // Threads only: the box files by subject exactly as the chat's does, and the bubble flies to wherever
  // Walnut filed it. It never names a thread: a decision card is answered only by its own controls
  // (plain typing is never an answer to a thread; tests/web/thread-send-explicit-guard.test.ts).
  const noteOnly = useLeanCallback(<R extends Promise<boolean> | void>(message: string, sent: R): R => {
    // A command is not a request: Walnut files it under nothing (core/org/thread-capture.ts).
    if (message.trimStart().startsWith('/')) return sent;
    const box = composerWrapRef.current?.getBoundingClientRect();
    noteOnlySend({
      sessionId, text: message, at: Date.now(), known: new Set((orgThreadsNow(sessionTask?.id) ?? []).map((t) => t.id)),
      from: box ? { left: box.left, top: box.top, width: box.width } : null,
    }, sent);
    return sent;
  }, [sessionId, sessionTask?.id]);
  const sendFromOnly = useLeanCallback((message: string, images?: ImageAttachment[], origin?: DraftOrigin) => {
    return noteOnly(message, handleComposerSend(message, images, origin));
  }, [noteOnly, handleComposerSend]);
  // A saved message goes as a plain send: never with the page's pending quotes (withComments).
  savedSendRef.current = (message: string, images: ImageAttachment[] | undefined, origin: DraftOrigin) => {
    const sent = handleSend(message, images, origin);
    return threadsOnly ? noteOnly(message, sent) : sent;
  };
  const interruptFromOnly = useLeanCallback((message: string, images?: ImageAttachment[], origin?: DraftOrigin) => {
    return noteOnly(message, handleInterruptSend(message, images, origin));
  }, [noteOnly, handleInterruptSend]);
  // A page left of the panel's own: the same rules into ITS question.
  const sideSend = useCallback((key: string, message: string, images?: ImageAttachment[], origin?: DraftOrigin) => (
    withComments((m, im, o) => sendFor(m, im, key, o), () => key)(message, images, origin)
  ), [withComments, sendFor]);
  const sideInterruptSend = useCallback((key: string, message: string, images?: ImageAttachment[], origin?: DraftOrigin) => (
    withComments((m, im, o) => sendAnchored(m, im, true, key, o), () => key)(message, images, origin)
  ), [withComments, sendAnchored]);

  const handleStopTurn = useCallback(() => {
    void stopTurn(sessionId);
  }, [sessionId, stopTurn]);
  // The composer's stop in voice mode: the stopped turn's answer is not read aloud either.
  const stopVoiceAware = useLeanCallback(() => {
    if (voice.open) voice.stoppedRun();
    handleStopTurn();
  }, [voice.open, voice.stoppedRun, handleStopTurn]);

  const handleEdit = useCallback((queueId: string, newText: string) => {
    handleEditQueued(sessionId, queueId, newText);
  }, [sessionId, handleEditQueued]);

  const handleDelete = useCallback((queueId: string) => {
    noteThrown(queueId);
    handleDeleteQueued(sessionId, queueId);
  }, [sessionId, handleDeleteQueued]);

  const handleRetry = useCallback((queueId: string) => {
    retryFailed(queueId, sessionId);
  }, [sessionId, retryFailed]);

  const undelivered = useUndelivered(optimisticMsgs, { onRetry: handleRetry, onDelete: handleDelete });
  const cardOver = useCardOver(sessionId);

  // The chat column's box: its width beside a view, and Tree Mode's columns, one per page
  // (tree-split.css lays the pages out by them).
  const chatColWidth = splitOpen && !chatCollapsed ? chatPanel.width : undefined;
  const treePanes = treeLeftShown ? treeSplit.paneKeys.length : treeGrid ? 1 : 0;
  const siblingTop = anyTreeSibling ? siblingRows(treeSplit.siblingShare).top : undefined;
  const chatColStyle = useMemo<CSSProperties | undefined>(() => {
    if (chatColWidth === undefined && !treePanes) return undefined;
    return {
      ...(chatColWidth !== undefined ? { width: chatColWidth, flex: `0 0 ${chatColWidth}` } : {}),
      ...(treePanes ? { ['--tree-cols' as string]: paneColumns(treePanes, treeSplit.bounds) } : {}),
      ...(siblingTop ? { ['--tree-sibling-top' as string]: siblingTop } : {}),
    } as CSSProperties;
  }, [chatColWidth, treePanes, siblingTop, treeSplit.bounds]);
  // A move to the panel's own page while pages sit side by side: it flashes.
  useEffect(() => {
    if (!paneFocus?.flash || paneFocus.key !== threads.stack.api.currentKey || !treeGrid) return;
    bodyRef.current?.animate?.(
      [{ boxShadow: 'inset 0 0 0 2px var(--accent)' }, { boxShadow: 'inset 0 0 0 2px transparent' }],
      { duration: 700, easing: 'ease-out' },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per move
  }, [paneFocus?.n]);
  const ps = session?.process_status;
  // A continue after the usage limit just went in: its turn is starting, not ended.
  const continuingAfterLimit = useContinuingAfterLimit(session?.usageLimitContinued, ps, session?.errorMessage);
  // Each notice of this panel closes with its × until what it says changes (session-panel-closes.ts).
  // Only read for an ended session: a walk of the whole history on every render costs.
  // This panel's own rows are read once, as it opens: a session opened at its start holds only its
  // first line here for good, so the chat, which reads every turn's end, says whether an answer
  // came (2026-12-27: finished Codex sessions read as "returned empty").
  const returnedEmpty = (ps === 'stopped' || ps === 'error') && !answered
    && historyMessages.some(m => m.role === 'user')
    && !historyMessages.some(m => m.role === 'assistant' || m.reactions?.length)
    // A turn whose only output is an error row (a failed native command) is not
    // empty: its error is already on screen, and a restart would not fix it.
    && !historyMessages.some(m => m.role === 'system' && m.systemVariant === 'error');
  const closes = useSessionPanelCloses(sessionId, {
    session,
    provedReachable: recheck.for === sessionId && recheck.phase === 'done' && recheck.reachable === true && recheck.infraClaim === true,
    historyLoading,
    returnedEmpty,
  });
  // Phase is forwarded to SessionChatHistory for resume detection logic,
  // not for UI display in this panel.
  const taskPhase = (sessionTask?.phase ?? 'TODO') as TaskPhase;

  // The split's left half's timeline props: one object while they hold (TreeSplitLeft is memo).
  const leftHistory = useMemo(() => ({
    sessionId,
    engine: session?.engine,
    phase: taskPhase,
    initialPrompt: initialPromptText,
    sessionCwd: session?.cwd,
    sessionHost: session?.host,
    chatLane: !!session?.lane?.startsWith('chat:'),
    forkSourceId: session?.forkedFromSessionId,
    optimisticMessages: optimisticMsgs,
    queueSync: queueSyncProp,
    onEditQueued: handleEdit,
    onDeleteQueued: handleDelete,
    onRetryFailed: handleRetry,
    folderGoneHistory: session?.cwdGone?.history,
    wentOn: session?.wentOn,
    folderGoneBanner: !!session?.cwdGone && !session.archived,
    onDismissFailed: dismissFailed,
    onSessionClick,
    onFileOpen: handleFileOpen,
    onQuoteInChat: quoteInChat,
    readTimeline: timelineShare,
  }), [sessionId, session?.engine, taskPhase, initialPromptText, session?.cwd, session?.host, session?.lane, session?.forkedFromSessionId, optimisticMsgs, queueSyncProp,
    handleEdit, handleDelete, handleRetry, session?.cwdGone?.history, session?.wentOn, session?.archived, dismissFailed, onSessionClick,
    handleFileOpen, quoteInChat, timelineShare]);

  // Shift+Tab in a composer: the session's next mode.
  const toggleSessionMode = session ? () => {
    if (engineUi.configModes) {
      const control = sessionControls.find((candidate) => candidate.id === 'mode');
      const next = nextSessionControlValue(control);
      if (control && next) void setSessionControl(control.id, next);
      return;
    }
    const cur = session.mode || 'default';
    setModeOptimistic(
      enabledModes[(enabledModes.indexOf(cur) + 1) % enabledModes.length]!,
    );
  } : undefined;
  // Tree Mode: only the main conversation's composer carries the "+" menu, the
  // mode and the model; every other page has just voice and send. On a question's page
  // the panel's own composer is the light one, and Main's page beside it, when
  // it is on screen, gets the full one.
  const ownComposerLight = treeMode && threads.stack.api.currentKey !== ROOT_THREAD_KEY;
  // Tree Mode's pages side by side: only the page a turn answers offers Stop;
  // every other page's composer sends (its message waits for the turn).
  const streamPages = useMemo(
    () => (treeGrid ? answeringPages(composerStreaming, threadsApi.derived.live) : null),
    [treeGrid, composerStreaming, threadsApi.derived.live],
  );
  const pageStreaming = (key: string): boolean => (treeGrid ? !!streamPages?.has(key) : composerStreaming);

  // Header content — prefer the linked task title; fall back to session metadata.
  const sessionFallbackTitle = session?.title || session?.description || session?.slug || null;
  const headerTitle = (session?.taskId ? taskTitle : null) || sessionFallbackTitle;
  // Voice open while its keys in this composer are not what the person sees: a card says so (voice/voice-elsewhere.ts).
  // "Back to session" on that card: a chat hidden beside a file view, the changes or the board shows again, as the bar's own Show chat does.
  const showChatForVoice = useLeanCallback(() => {
    if (!chatCollapsedRef.current) return;
    boardChatRevealed.current = true;
    changedChatRevealed.current = true;
    collapseChat(false);
  }, [collapseChat]);
  const voiceKeysRef = useVoiceElsewhere(voice, shownSignal, { sessionId, taskId: session?.taskId, title: headerTitle, inColumn: viewPlace === 'home-column', panel: panelRef, showChat: showChatForVoice });
  const activityAge = shownFullscreen && session?.lastActiveAt ? timeAgo(session.lastActiveAt).replace(/ ago$/, '') : '';
  const activityTimeTitle = activityAge ? `Last active: ${fullTime(session!.lastActiveAt!)}` : '';

  // With its writer: a from-plan session shows another session's plan.
  const planContentValue = useMemo(
    () => (plan?.content ? { content: plan.content, writerSessionId: plan.sourceSessionId || sessionId } : null),
    [plan?.content, plan?.sourceSessionId, sessionId],
  );

  // A session whose record is gone (404) still opened from a task row: the bar
  // names that task, not "Untitled session" (N29).
  const fallbackTaskTitle = useHomeTaskTitleForSession(sessionId, !!phoneLayer && !headerTitle);
  // The replaced session's title, until this session's own record names its task.
  const carriedTitle = headerTitle ? null : carriedTitles.get(sessionId) ?? null;
  shownTitle.current = headerTitle || carriedTitle;
  // The bar and the timeline agree: a card waiting in the timeline names the bar (N2-10).
  const phoneCardTool = usePendingCardTool(sessionId, !!phoneLayer);
  // The home row's task, while the record that names it is still on its way.
  const phoneEarlyTask = useStoreTask(phoneLayer && !session ? liveStatus?.taskId : null);
  // Ask Walnut embeds this panel without a phone layer; on a phone its composer
  // takes the same one-line placeholder (N2-32).
  const phoneWidth = usePhoneLayout();
  const minimize = minimizeHandler({ onMinimize, onClose, phone: phoneWidth || !!phoneLayer, viewPlace, inset: !!inset });
  // An open view is laid out by the layout it is in now, not only by the one it opened
  // in: crossing into or out of the phone layout re-decides what opening decided
  // (onViewClick): full screen on a wide window, and the chat's fate. A Board opened at
  // 1280px kept its chat beside it at 520px, covering the kanban (board-kanban-round4
  // screens, 2026-10-31). Every isPhoneLayout() read here is listed in
  // tests/web/session-panel-phone-layout-ratchet.test.ts.
  const wasPhoneWidth = useRef(phoneWidth);
  useEffect(() => {
    if (wasPhoneWidth.current === phoneWidth) return;
    wasPhoneWidth.current = phoneWidth;
    if (!activeView) return;
    if (!phoneWidth && !isFullscreen) {
      // Full screen is one state of the tab (fullscreen-owner.ts): a panel the
      // user is not on never takes it from the one that holds it; its view closes.
      if (fullscreenPlace() !== null) { setActiveView(null); setFileViewTarget(null); return; }
      enterFullscreen();
    }
    applyOpenCollapse(activeView);
  }, [phoneWidth, activeView, applyOpenCollapse, isFullscreen, enterFullscreen]);
  const readingSplitOn = useExperimental('chat_reading_split');
  // The chat's reading split (reader-split.tsx): a desktop panel's own chat, never
  // in Tree Mode (its pages are its own split, and the pane must not follow the
  // panel to another page), a phone or the browser side panel's plain chat.
  const reader = useReaderSplit({
    sessionId,
    offered: readingSplitOn && !treeMode && !phoneLayer && !phoneWidth && !plainChat && !inset && !!session && !treeGrid && !treeSplit.barShown,
    record: panelView.readerSplit,
    setRecord: panelView.setReaderSplit,
    bodyRef,
    colRef: chatColRef,
    pageKey: placeKeyOf(threads.stack.enabled, threads.stack.api.currentKey),
    onOpenedOnRow: requestComposerFocus,
  });
  const { open: openReader } = reader;
  const sendInSplit = useCallback(() => openReader(), [openReader]);
  // Phone: the open column is a layer whose bar is the top bar (one bar, C64).
  const phoneTitle = headerTitle || carriedTitle || fallbackTaskTitle || 'Untitled session';
  const phoneSubtitle = phoneSessionLabel({
    // Before the record loads, the status the home row read (N2-10), never a default Stopped.
    process_status: ps ?? liveStatus?.process_status ?? null,
    pendingPermissionTool: pendingPermission?.toolName ?? null,
    cardTool: phoneCardTool.tool,
    missing: missing || phoneCardTool.gone,
    taskNeedsYou: (() => { const t = session ? sessionTask : phoneEarlyTask; return !!t && taskNeedsAction(t); })(),
    loading: loading && !session,
  });
  const toLatestTurn = () => scrollToLatestTurnStart(document.querySelector<HTMLElement>(`.session-panel[data-session-id="${CSS.escape(sessionId)}"]`));
  const phoneBar = usePhoneLayerWithBar({
    id: `session:${sessionId}`,
    kind: 'session',
    active: !!phoneLayer,
    title: phoneTitle,
    subtitle: phoneSubtitle,
    onClose: () => closePanel(sessionId),
    // A resize to desktop keeps the column open (the session is not closed by a breakpoint).
    keepOnBreakpoint: true,
    onTitleTap: toLatestTurn,
    deepLinkBaseUrl: phoneDeepLinkBaseUrl,
  });
  const phoneClose = phoneBar.close;
  const hostSlot = usePhoneBarSlot(phoneHostSlot ?? '');
  // An open view (Board, Files, Changed...) is a layer over the session's chat.
  const phoneViewerId = activeView === 'board' ? `board:${session?.taskId ?? sessionId}` : `viewer:${activeView ?? 'none'}:${sessionId}`;
  usePhoneLayerWithBar({
    id: phoneViewerId,
    kind: activeView === 'board' ? 'board' : 'viewer',
    active: !!(phoneLayer || phoneHostSlot) && !!activeView,
    title: activeView ? activeView.charAt(0).toUpperCase() + activeView.slice(1) : '',
    withAction: false,
    // The open view survives a resize to desktop; only a back or a close ends it.
    keepOnBreakpoint: true,
    // Above the session's own layer, or the host's (the Ask slot's chat).
    parentId: phoneLayer ? `session:${sessionId}` : phoneHostSlot,
    onClose: () => { setActiveView(null); collapseChat(false); },
  });
  const onPhoneLayer = !!(phoneLayer || phoneHostSlot);
  // The chat shown over the Threads (a press on his words in a card, Show chat) is the layer opened last:
  // Back is the Threads again, where he left them, never the page under both.
  const chatOverThreads = usePhoneLayerWithBar({
    id: `chat-over-threads:${sessionId}`,
    kind: 'viewer',
    active: onPhoneLayer && (activeView ? activeView === 'threads' && !chatCollapsed : onlyChatShown && onlyNarrow),
    title: phoneTitle,
    subtitle: phoneSubtitle,
    withAction: !!phoneLayer,
    keepOnBreakpoint: true,
    onTitleTap: toLatestTurn,
    parentId: activeView ? phoneViewerId : phoneLayer ? `session:${sessionId}` : phoneHostSlot,
    onClose: () => showThreadsView(),
  });
  // Where the kebab goes on a phone: this panel's own bar, or its host's.
  const kebabSlot = phoneLayer ? chatOverThreads.slot ?? phoneBar.slot : (phoneHostSlot && phoneBar.phone ? hostSlot : null);
  // A host that draws the header (headerSlot): the badge and the kebab go there, the full desktop menu.
  // Not in fullscreen: the panel is an overlay then, over the host too, and needs its own header to come back.
  const hostHeader = !kebabSlot && !(phoneLayer || phoneHostSlot) && !!headerSlot && !shownFullscreen;
  // The host's header line keeps only the labels and the kebab, to stay short
  // (the Org node): Watch, Locate, Minimize and the Tags list are the kebab's first rows
  // (SessionMenuOpen headerKeys), and the tags' list opens under the kebab.
  const [hostTagCount, setHostTagCount] = useState(0);
  const hostTagsOpener = useRef<LabelsOpener | null>(null);
  const hostTagsAnchor = useLeanCallback(() => headerSlot?.querySelector<HTMLElement>('.task-kebab-btn') ?? headerSlot ?? null, [headerSlot]);
  const hostTagsInMenu = useMemo<LabelsInMenu>(() => ({ anchor: hostTagsAnchor, handle: hostTagsOpener, onCount: setHostTagCount }), [hostTagsAnchor]);
  // The panel's own header: the kebab reads the count as it opens, so no tag draws the panel again.
  const artifactsShown = useExperimental('artifacts_shown');
  const ownTagCount = useRef(0);
  const ownTagsAnchor = useLeanCallback(() => (kebabSlot ?? panelRef.current?.querySelector('.session-panel-header'))?.querySelector<HTMLElement>('.task-kebab-btn') ?? null, [kebabSlot]);
  const ownTagsCounted = useLeanCallback((n: number) => { ownTagCount.current = n; }, []);
  const ownTagsFromMenu = useMemo<LabelsInMenu>(() => ({ anchor: ownTagsAnchor, handle: hostTagsOpener, onCount: ownTagsCounted }), [ownTagsAnchor, ownTagsCounted]);
  // The session's link tags (threads, docs, CRs), folded behind one control
  // (SessionHeaderLabels.tsx) and counted there.
  const headerTags = sessionTask
    ? <SessionTags task={sessionTask} onOpenPath={handleFileOpen} pathHost={session?.host ?? undefined} />
    : null;
  // Every other label stays on the row, seen at a glance; only the link tags
  // fold: the wait,
  // Embedded, Cron, Trigger, then the team pills. A narrow header draws each as its letter.
  // Locate: the crosshair among the window buttons at the top right, in reach without
  // opening the kebab. It needs the task, like Fork: drawn disabled with
  // the reason while the record that names it is on its way, a spacer once drawn if the task goes.
  const locateLabel = onLocateTask ? 'Locate task' : 'Find on Home';
  const locateWhy = locateWaitReason ?? (session?.taskId ? null : 'Locate becomes available once the session has loaded');
  // Drawn inside the tool row, which says whether the fit sent it to "..." (`toolHid`), like every
  // other row item: a key the row hid must say so on its own element, or it stays drawn beside its
  // menu row (in a narrow column, Locate both on the row and in "...").
  type ToolHid = (id: string) => 'true' | 'false';
  const locateButton = (toolHid: ToolHid) => taskSlot === 'absent' ? null : taskSlot === 'spacer'
    ? <button type="button" className="btn btn-icon btn-ghost task-action-btn session-panel-locate" data-header-id="locate" data-hidden={toolHid('locate')} {...TASK_SLOT_SPACER}>{ICON_LOCATE}</button>
    : (
      <button
        type="button"
        className="btn btn-icon btn-ghost task-action-btn session-panel-locate"
        data-header-id="locate"
        data-hidden={toolHid('locate')}
        data-testid="session-locate-btn"
        disabled={!!locateWhy}
        title={locateWhy ?? locateLabel}
        aria-label={locateLabel}
        onClick={() => { const taskId = session?.taskId; if (taskId) locateOwnTask(taskId); }}
      >
        {ICON_LOCATE}
      </button>
    );
  // Watch: the eye beside Locate, lit while the task is watched, so the label row
  // needs no Watching pill. The kebab drops its row.
  const watchButton = (toolHid: ToolHid) => taskSlot === 'absent' ? null : taskSlot === 'live' && sessionTask
    ? <WatchButton task={sessionTask} small={false} className="task-action-btn session-panel-watch" headerId="watch" testId="session-watch-btn" headerHidden={toolHid('watch')} />
    : <button type="button" className="btn btn-icon btn-ghost task-action-btn task-watch-btn session-panel-watch" data-header-id="watch" data-hidden={toolHid('watch')} {...TASK_SLOT_SPACER}>{ICON_EYE}</button>;
  const headerPills = (
    <>
      <WaitingChip task={sessionTask} />
      {/* What the session holds live (its servers, its browser tabs) is a pill here and only here,
          its details in the pill's popover; never a card in the chat
          (tests/web/live-resources-header-only-guard.test.ts). */}
      {!inset && <SessionServersChip servers={webServers} activePort={webShownPort} onOpen={(s) => openWebView(s.url)} />}
      {!inset && !plainChat && session?.taskId && <SessionBrowserChip taskId={session.taskId} view={browserView} />}
      {session?.provider === 'embedded' && (
        <span className="badge badge-accent session-panel-badge session-panel-embedded-badge" data-header-pill="embedded" data-short="E">
          <span>{ICON_ROBOT}</span><span className="task-pill-long"> Embedded</span>
        </span>
      )}
      <CronPill sessionId={sessionId} expanded={cronDetailOpen} onClick={() => setCronDetailOpen((open) => !open)} />
      <TriggerPill taskId={session?.taskId} />
      {sessionTask && <PrPill task={sessionTask} />}
      {/* The team, as on the task rows: Worker lists this task's leader and its fellow
          workers, Leader lists its subtasks. A Personal AI ask is never a board row, so its
          session header is the one place an ask that split work off shows it. */}
      {sessionTask && <SubtaskPill task={sessionTask} />}
      {sessionTask && <LeaderPill task={sessionTask} />}
    </>
  );
  // A host's header (headerSlot) draws these on its line, or, narrow, as the kebab's first row.
  const hostPills = (
    <>
      {threads.hasQuestions && (
        <ThreadModePill
          viewMode={threadsApi.viewMode}
          narrow
          onToggle={() => threadsApi.setViewMode(threadsApi.viewMode === 'linear' ? 'stack' : 'linear')}
        />
      )}
      {headerPills}
    </>
  );

  // The id resolved to nothing after the full retry window. Say so explicitly:
  // the previous behaviour rendered an ordinary empty panel, indistinguishable
  // from a slow load, and the column stayed in sessionStorage so every reload
  // replayed the retry loop — which reads as "sessions are broken".
  if (missing && onRestoredGone) return null;
  if (missing) {
    return (
      <KeptBox keep={keptChain?.root} className="session-panel" data-session-id={sessionId} data-session-missing="true">
        <div className="session-panel-missing">
          <p className="session-panel-missing-title">Session not found</p>
          <p className="session-panel-missing-body">
            No session matches <code>{sessionId}</code>. It may have been deleted, or the
            link used a partial id that no longer resolves.
          </p>
          {/* Only where the host gave the panel a close (a column closes itself;
              the embedded slot hides itself). */}
          {onClose && (
            <button className="btn btn-sm btn-primary" onClick={() => closePanel(sessionId)}>
              Close panel
            </button>
          )}
        </div>
      </KeptBox>
    );
  }

  /**
   * The composer's controls, as ONE list both composers render (the panel's own
   * and the plan popover's). Priority is what leaves the row first when the
   * column is narrow. What stays longest comes first here: mode last, then model,
   * then reply style, then the side-thread drawer, then the note pill. The two
   * that open a surface anchored to themselves are flagged `anchored`, so a menu
   * row pins them onto the row before clicking (see ComposerControlsBar).
   */
  const composerControls = (opts: { openNonce?: number } = {}): ComposerControl[] => {
    if (!session) return [];
    // An engine picked for the next message: the pill shows and edits that pick.
    const switchPick = engineSwitch.pick;
    const switchPending = switchPick ? {
      model: switchPick.model,
      effort: switchPick.effort as SessionEffort | undefined,
      onPick: (model: string | undefined) => engineSwitch.setPick((p) => (p ? { ...p, model } : p)),
      onPickEffort: (effort: SessionEffort) => engineSwitch.setPick((p) => (p ? { ...p, effort } : p)),
      host: session.host,
      cwd: session.cwd,
    } : undefined;
    // Labels come from the ONE mode registry (core/types.ts) so a mode added
    // there shows a real label instead of its raw id ('dontAsk'). planCompleted
    // is a separate flag meaning "plan was produced" and must not lock the toggle.
    const MODE_LABELS: Record<string, string> = SESSION_MODE_LABELS;
    const currentMode = session.mode || 'default';
    const currentIdx = enabledModes.indexOf(currentMode);
    const nextMode = enabledModes[(currentIdx + 1) % enabledModes.length]!;
    const label = MODE_LABELS[currentMode] ?? currentMode;
    return [
      {
        id: 'mode',
        name: 'Permission mode',
        priority: 1,
        // Its pill opens a menu placed against it, so the overflow row pins it first.
        anchored: true,
        node: engineUi.configModes ? (
          <SessionControlPills
            controls={sessionControls}
            setControl={setSessionControl}
            engineName={engineUi.displayName}
            showThoughtLevel={false}
          />
        ) : (
          <PermissionModeMenu
            mode={currentMode as NonNullable<SessionRecord['mode']>}
            label={label}
            onPick={setModeOptimistic}
            title={`Permission mode: ${label}. Click to choose a mode; Shift+Tab in the box steps to ${MODE_LABELS[nextMode] ?? nextMode}`}
          />
        ),
      },
      {
        id: 'model',
        name: 'Model',
        priority: 2,
        anchored: true,
        node: (
          <ComposerModelPill
            sessionId={switchPick ? undefined : sessionId}
            session={session}
            engineUi={switchPick ? engineCaps(switchPick.engine, engineCatalog) : engineUi}
            onOptimistic={applyModelPillPatch}
            fallbackAssistant={switchPick ? undefined : lastAssistant}
            openNonce={opts.openNonce}
            openServedRef={opts.openNonce !== undefined ? modelPickerServed : undefined}
            controls={!switchPick && engineUi.isAcp ? sessionControls : undefined}
            onControl={!switchPick && engineUi.isAcp ? setSessionControl : undefined}
            pending={switchPending}
            title={switchPick ? 'Switches this task when you close the picker.' : undefined}
            onProviderSwitch={engineSwitch.enabled ? engineSwitch.onProviderSwitch : undefined}
            railPickActive={!switchPick && !!engineSwitch.leaving}
            providerLockReason={engineSwitch.enabled ? engineSwitch.providerLockReason : undefined}
            onPickerClose={engineSwitch.enabled ? engineSwitch.commit : undefined}
            onPickerCancel={engineSwitch.enabled ? engineSwitch.clear : undefined}
            pickerNote={switchPick ? `Closing the picker switches this task to ${engineCaps(switchPick.engine, engineCatalog).displayName} with this conversation${session?.process_status === 'running' ? `, and ${STOPS_TURN}` : ''}.` : engineSwitch.leaving ? leavingNote(engineSwitch.leaving, engineCaps(engineSwitch.leaving.engine, engineCatalog).displayName, engineUi.displayName) : undefined}
            sourceNote={switchPick ? undefined : launchSourceNote}
          />
        ),
      },
      {
        id: 'output',
        name: 'Reply style',
        priority: 3,
        inAddMenu: true,
        node: (
          <OutputModePill
            sessionId={session.claudeSessionId}
            mode={session.output_mode}
            onOptimistic={(output_mode) => applySessionSettings(settingsSessionId, { output_mode })}
          />
        ),
      },
      {
        id: 'btw',
        name: SIDE_CHAT_LABEL,
        priority: 4,
        inAddMenu: true,
        node: (
          <SideQuestionDrawer
            sessionId={session.claudeSessionId}
            engine={session.engine}
            cwd={session.cwd}
            host={session.host}
            parentMode={session.mode}
            parentModel={session.model}
            parentEffort={session.effectiveEffort ?? session.effort}
            parentOutputMode={session.output_mode}
            onInjectToComposer={handleInjectFromThread}
            sheetAt={sheetAt}
          />
        ),
      },
      {
        id: 'note',
        name: SESSION_NOTE_LABEL,
        priority: 5,
        inAddMenu: true,
        node: (
          <SessionNotesPill
            noteState={noteState}
            expanded={notesOpen}
            onToggleExpanded={() => setNotesOpen(o => !o)}
          />
        ),
      },
    ];
  };
  const planComposerControls = session ? composerControls() : [];
  fullComposerShownRef.current = !ownComposerLight || sidePaneKeys.includes(ROOT_THREAD_KEY);
  // Main's page beside a question's: the panel's full composer controls (see ownComposerLight).
  const mainFullComposer = session && !plainChat && ownComposerLight ? {
    controlsSlot: <ComposerControlsBar className="session-mode-bar" sessionId={sessionId} controls={composerControls({ openNonce: modelPickerRequest })} handleRef={composerControlsRef} />,
    addMenuControls: { handleRef: composerControlsRef, ids: noteState.hasNote ? ADD_MENU_IDS_NOTED : ADD_MENU_IDS },
    plusMenuActions: plusActions,
    ...(toggleSessionMode ? { onToggleMode: toggleSessionMode } : {}),
  } : undefined;

  // The agent handed this back (turn ended, errored, or waits on a decision).
  const needsAction = !!sessionTask && taskNeedsAction(sessionTask);
  // Read as the menu opens: the row to the task's links and tags, where the header draws no control for them.
  const artifactsInMenu = (): ArtifactsInMenu | undefined => {
    const count = hostHeader ? hostTagCount : ownTagCount.current;
    return artifactsShown && sessionTask && hostTagsOpener.current && (kebabSlot || !count) ? { count, onOpen: () => hostTagsOpener.current?.open(!count) } : undefined;
  };
  // The session's kebab. On a phone it lives in the top bar's right slot (a portal,
  // so it keeps this tree), led by the header's own row-1 actions (C64).
  // What opens beside the chat and what moves the panel: the menu's Open and Window rows
  // (SessionMenuOpen), the same on a Home column, an Org node and a pop-out.
  // Built only while the menu is open: the Msgs count is a pass over every user turn.
  const renderMenuOpen = (close: () => void) => {
    const menuViews: SessionViewItemsProps = {
      sessionId,
      activeView,
      onToggleView: toggleView,
      unreadCount: letterUnread,
      decisionCount: letterDecisions,
      attentionCount: letterAttention,
      notesOpen,
      onToggleNotes: () => setNotesOpen(o => !o),
      messagesOpen,
      onToggleMessages: () => setMessagesOpen(o => !o),
      // typedUserText: a turn that was only a machine block Walnut prepended is not one of
      // "my messages", so it must not be counted here either — the list below drops it.
      msgCount: historyMessages.filter(m => m.role === 'user' && typedUserText(m.text).trim()).length,
      onOpenUsage: openUsageDialog,
    };
    return (
    <SessionMenuOpen
      close={close}
      views={menuViews}
      inset={inset}
      board={onHostBoard ? 'live' : boardChipLive ? (boardWaitReason ? 'waiting' : 'live') : 'none'}
      onBoard={onHostBoard}
      terminal={!inset}
      onPlan={hasPlanContent || showExecuteButtons ? () => setPlanPopoverOpen(true) : undefined}
      apps={inset ? undefined : { keptKey: panelApp?.key ?? null, onOpen: (key) => openAppView(key, { toggle: true }) }}
      threads={threadsMenuRows}
      onPopout={inset ? undefined : () => openPopout('session', { id: sessionId, host: session?.host, cwd: session?.cwd })}
      onFullscreen={inset || phoneWidth ? undefined : (shownFullscreen ? exitFullscreen : enterFullscreen)}
      fullscreenLabel={shownFullscreen ? 'Exit full screen' : 'Full screen'}
      {...(hostHeader && headerPillsInMenu ? { headerPills: hostPills } : {})}
      artifacts={artifactsInMenu()}
      headerKeys={hostHeader ? {
        ...(taskSlot === 'live' && sessionTask ? { watch: sessionTask } : {}),
        ...(taskSlot === 'live' ? { locate: { label: locateLabel, why: locateWhy, onLocate: () => { const taskId = session?.taskId; if (taskId) locateOwnTask(taskId); } } } : {}),
        ...(minimize ? { onMinimize: () => minimize(sessionId) } : {}),
        tags: { count: hostTagCount, onOpen: (fromKeyboard: boolean) => hostTagsOpener.current?.open(fromKeyboard) },
      } : undefined}
    />
    );
  };
  const renderSessionKebab = (phoneRows?: (close: () => void) => ReactNode) => (
    <TaskQuickActions
      taskId={session?.taskId}
      task={session?.taskId ? sessionTask : null}
      isPinned={pinned}
      pinnedTier={pinnedTier}
      onPinTask={handlePinTask}
      onUnpinTask={handleUnpinTask}
      onSetTier={handleSetTier}
      onOpenTaskDetail={onOpenTaskDetail}
      onCompleted={completedInColumn}
      slot="kebab"
      // The header shows Watch (the eye among the window buttons); a phone draws no header, so its menu keeps the row.
      watchOutside={!phoneRows && !!sessionTask}
      // Right-clicking the panel header opens this same menu at the
      // cursor: the header is the session's object, so its actions
      // belong to the gesture people already try there.
      contextMenuScope=".session-panel-header"
      // Open, Window and the Panels switch lead the menu (SessionMenuOpen).
      // A phone gets the short list (N12): its own rows, Task detail and status.
      // Panel columns, new tabs, editors and directory copies mean nothing there.
      phoneMenu={!!phoneRows}
      leadingSection={(close) => phoneRows ? phoneRows(close) : renderMenuOpen(close)}
      extraSection={phoneRows ? undefined : (close) => (
        <SessionKebabSection
          sessionId={sessionId}
          taskId={session?.taskId}
          cwd={session?.cwd}
          cwdGone={!!session?.cwdGone}
          host={session?.host}
          hostname={session?.hostname}
          archived={session?.archived}
          startedAt={session?.startedAt}
          lastActiveAt={session?.lastActiveAt}
          onRestart={handleRestart}
          restartBusy={restartBusy}
          onTerminate={handleTerminate}
          terminateBusy={terminateBusy}
          onInvestigate={handleInvestigate}
          investigating={investigating}
          investigateResult={investigateResult}
          onOpenVscodeError={handleOpenVscodeError}
          onOpenCodeView={() => showView('code')}
          onAfterAction={close}
        />
      )}
    />
  );
  // Agent output the user has not looked at yet: task.unread, the same red dot
  // the task list shows. Here it is a dot before the title and a red composer,
  // so a finished column reads as ready at a glance without the visual weight
  // of a full red frame. The first click or keystroke in this window marks it
  // read, as opening the task row does. Focus alone never
  // does: a window coming back to the front refocuses the composer by itself.
  const unread = !!sessionTask?.unread && sessionTask.status !== 'done' && sessionTask.phase !== 'COMPLETE';
  const markRead = () => {
    const taskId = sessionTask?.id;
    if (!unread || !taskId) return;
    // A reply's card under his view, never on his screen: what he does higher up is no reading of it.
    if (unseenBelow(panelRef.current?.querySelector('.session-history') ?? null)) return;
    if (taskStore?.has(taskId)) {
      void taskStore.update(taskId, { unread: false });
      return;
    }
    if (readRequestRef.current === taskId) return;
    readRequestRef.current = taskId;
    updateTask(taskId, { unread: false })
      .then((task) => setFetchedTask(task))
      .catch((err) => log.warn('session-panel', 'mark read failed', { sessionId, taskId, error: String(err) }))
      .finally(() => { readRequestRef.current = null; });
  };
  // Marking it read redraws the task's row everywhere: with threads_leave_at_once a frame after the
  // click or key is handled, so what he did on a thread card (Enter, a button) shows in that frame.
  const markReadSoon = () => {
    if (!leaveAtOnce) { markRead(); return; }
    // One mark per frame, however many keys: the ones typed meanwhile find it queued.
    if (!unread || readSoonRef.current) return;
    readSoonRef.current = true;
    writeAfterPaint(() => { readSoonRef.current = false; markRead(); });
  };
  spokeHereRef.current = markReadSoon;

  return (
    <FileOpenHostContext.Provider value={takeFile}>
    <ReplyThreadContext.Provider value={replyHost}>
    <ThreadsOfChat taskId={ownKeeps || threadsReadable ? sessionTask?.id : undefined} reads={threadsReadable}>
    <SessionUsageOpenContext.Provider value={openUsageFor}>
    <PlanContentContext.Provider value={planContentValue}>
    <SessionPinsContext.Provider value={pinsApi}>
    <SessionCommentsContext.Provider value={commentsApi}>
    <SessionThreadsContext.Provider value={threadsApi}>
    <SessionRewindContext.Provider value={rewindApi}>
    <SessionPanelErrorBoundary sessionId={sessionId} clearsColumnLayout={!embedded} {...(onClose ? { onClose: closePanel } : {})}>
      {FullscreenBackdrop}
      {usageDialogVisible && (
        <SessionUsageDialog key={sessionId} sessionId={sessionId} title={headerTitle} usage={budgetUsage} onClose={closeUsageDialog} />
      )}
      {rewindTarget && (
        <SessionRewindDialog
          sessionId={sessionId}
          msgId={rewindTarget.msgId}
          {...(rewindTarget.label ? { label: rewindTarget.label } : {})}
          {...(rewindOtherThreads > 0 ? { otherThreadsDropped: rewindOtherThreads } : {})}
          onClose={() => setRewindTarget(null)}
          onRewound={(result) => {
            setRewindTarget(null);
            // In-place (default): same session id, truncated transcript. Drop
            // the client caches (memory + IDB history, streaming blocks) so the
            // remounted timeline rebuilds from the shorter server history with
            // no stale flash, then bump the key to remount.
            if (result.mode !== 'fork' && result.sessionId === sessionId) {
              log.info('session-panel', 'session rewound in place — remounting timeline', {
                sessionId, filesRestored: !!result.files?.canRewind,
                restoredChars: result.restoredPrompt?.length ?? 0,
              });
              clearSessionCaches(sessionId);
              setRewindEpoch((e) => e + 1);
              // The rewound message comes BACK to the composer to edit and
              // resend — the whole point of a rewind, and what the CLI's own
              // /rewind does. rewindEpoch only remounts the timeline, so the
              // composer is alive to receive this. What he had typed there stays,
              // above the message ('restore'): 2026-12-25, it replaced a half-typed draft.
              if (result.restoredPrompt) {
                setPrefillText(result.restoredPrompt);
                setPrefillMode('restore');
                setPrefillNonce((n) => n + 1);
                revealChatForPrefill(true);
              }
              return;
            }
            // Fork: the new session's composer has not mounted yet, so hand the
            // message over through the draft key it reads on mount, after what he
            // had typed in this session's box (the column shows the copy from here
            // on; this session keeps its own draft too).
            // (Storage off: the copy just opens with an empty box.)
            if (result.restoredPrompt) {
              const typed = shownDraft(sessionDraftKey(sessionId));
              writeDraft(sessionDraftKey(result.sessionId), placePrefill('restore', typed, result.restoredPrompt).text);
            }
            // Fork: the rewound session is a NEW id continuing the same task, so
            // the column swaps onto it (no second panel for the same work). The
            // shorter transcript + restored code is the receipt; no toast.
            log.info('session-panel', 'rewound session replaces this column', {
              sessionId, rewoundId: result.sessionId, filesRestored: !!result.files?.canRewind,
            });
            onSessionReplaced?.(sessionId, result.sessionId);
          }}
        />
      )}
      {/* is-changed-open must sit on the SAME element as open-walnut-fullscreen
          (the .session-panel root) so the `.open-walnut-fullscreen.is-changed-open`
          rule that drops the 1400px cap actually matches — otherwise the split
          view stays guttered at 1400px in this slide-out. */}
      <ThreadToastProvider panelRef={panelRef} composerRef={composerWrapRef}>
      <KeptBox
        keep={keptChain?.root}
        className={`session-panel${fullscreenClass}${splitOpen ? ' is-changed-open' : ''}${unread && !plainChat ? ' session-panel-unread' : ''}${inset ? ' session-panel-inset' : ''}${plainChat ? ' is-plain-chat' : ''}${(phoneLayer || phoneHostSlot) && phoneBar.phone ? ' is-phone-layer' : ''}${hostHeader ? ' has-host-header' : ''}${glassChat ? ' is-glass-chat' : ''}${glassChat && treeSplit.barShown && !treeGrid && !splitOpen ? ' has-glass-bar' : ''}`}
        data-session-id={sessionId}
        // Rendered with the full-screen class in one commit (useSheetInHost: never a layout without it).
        data-sheet-in-host={sheetInHost ? '' : undefined}
        ref={panelRef}
        // The panel the user last pointed into is "the current session" for
        // actions taken outside any panel (a task row's "Quote in session").
        onPointerDownCapture={() => { setActiveSession(sessionId); markReadSoon(); }}
        onFocusCapture={() => setActiveSession(sessionId)}
        // Typing counts as reading; a bare modifier or a shortcut chord does not.
        onKeyDownCapture={(e) => { if (!e.metaKey && !e.ctrlKey && !MODIFIER_KEYS.has(e.key)) markReadSoon(); }}
      >
        {/* needs-action: same red tint + same rule (taskNeedsAction) as the pin
            area's cards, so "the agent handed this back" reads identically on
            both surfaces. Independent of the walnut amber TITLE — background is
            the state highlight, text color is the origin marker. */}
        <div
          className={`session-panel-header${needsAction ? ' session-panel-header-needs-action' : ''}`}
          ref={glassHeaderRef}
        >
          {/* Two-row header, and the split is deliberate (2026-07-27):
              ROW 1 = tool chips (Fork / Changed / Files / Board / Terminal / Plan) + time
                      + EVERY icon button (minimize / lock / popout / expand / close).
                      The row holds still while the session record loads: the chips that
                      need the session's task (Fork, Board) exist or not from the
                      first frame, by what the page already knows of the task
                      (headerTaskPresence), and wait disabled for the record only while it
                      loads. A session known to have no task never shows them; once
                      drawn, a later "no task" keeps their places as spacers. A chip only
                      some sessions have (Plan) goes after the ones all have, and is the
                      first host chip to fold into "..." (useSessionHeaderFit.ts).
                      A Fork chip that appears after Files is painted would push
                      Changed onto Files' spot, so a click aimed at Files would open Changed
                      (tests/e2e/browser/session-header-chips-hold-place.spec.ts).
              ROW 2 = the TITLE on its own full-width line. Only two things may
                      share it: the folded labels control and the ⋮ kebab.
              If the title shared one row with the icon buttons and the
              status pill, a normal 3-column layout would collapse it to ~105px
              (a few characters). Anything new belongs in row 1 or the kebab, never
              next to the title. Open-in-VS-Code lives in the kebab only. */}
          {/* ROW 1 — tool chips + time on the left, window controls pinned right.
              Session id / SSH host / Open-in-VS-Code all live in the ⋮ kebab. */}
          <SessionHeaderToolRow rowRef={toolRowRef} sessionId={sessionId} place={fitPlace}>{({ hid, inMore }) => <>
            <div className="session-meta-row-2-chips">
            <span className="session-header-item" data-header-id="fork" data-hidden={hid('fork')}>
              <SessionForkButton
                sessionId={sessionId}
                session={session}
                loading={loading}
                slot={taskSlot}
                sourceTitle={headerTitle}
                onOpenForkDraft={onOpenForkDraft}
              />
            </span>
            {/* The split views need the whole panel: an inset column has none. */}
            {!inset && (
              <>
                <ChangedChip sessionId={sessionId} active={activeView === 'changed'} hidden={hid('changed')} onToggle={toggleView} />
                <button
                  type="button"
                  className={HEADER_TOOL_CLASS}
                  aria-pressed={activeView === 'files'}
                  onClick={() => toggleView('files')}
                  title="Browse the session working directory, full-screen alongside the chat"
                  data-header-id="files"
                  data-hidden={hid('files')}
                >
                  Files
                </button>
                <button
                  type="button"
                  className={`${HEADER_TOOL_CLASS}${terminalBlockedWhy ? ' session-header-tool-unavailable' : ''}`}
                  aria-pressed={activeView === 'terminal'}
                  onClick={() => toggleView('terminal')}
                  title={terminalBlockedWhy ? `${terminalBlockedWhy}. Open to see how to fix it.` : 'Open a terminal in the session working directory, full-screen alongside the chat'}
                  data-header-id="terminal"
                  data-hidden={hid('terminal')}
                  data-unavailable={terminalBlockedWhy ? '' : undefined}
                >
                  Terminal
                </button>
                {/* Board needs the task, like Fork, and only a lead's task has one
                    worth opening (useBoardTab): absent otherwise. It comes AFTER the
                    chips every session has, like Plan below: whether a task leads may
                    be known only once the task list or the owner read lands, and a chip
                    that appears late in front of Terminal pushes it under a click.
                    Drawn, it is disabled until the record lands; a spacer once drawn
                    if the task goes. */}
                {taskSlot === 'spacer' && boardDrawn.current.drawn && (
                  <button type="button" className={HEADER_TOOL_CLASS} data-header-id="board" data-hidden={hid('board')} {...TASK_SLOT_SPACER}>
                    Board
                  </button>
                )}
                {boardChipLive && (
                  <button
                    type="button"
                    className={HEADER_TOOL_CLASS}
                    aria-pressed={activeView === 'board'}
                    onClick={() => { if (!boardWaitReason) toggleView('board'); }}
                    disabled={!!boardWaitReason}
                    title={boardWaitReason ?? "The task's Board: the page its leader keeps, with a thread and a mark per section, beside the chat"}
                    data-testid="session-board-chip"
                    data-header-id="board"
                    data-hidden={hid('board')}
                  >
                    Board
                  </button>
                )}
                {threadsOn && (
                  <ThreadsChip taskId={threadsReadable ? sessionTask?.id : undefined} pressed={activeView === 'threads'} hidden={hid('threads')} onPress={() => toggleView('threads')} />
                )}
                {/* The App this session opened beside its chat (Drawing): its tab, like Files, from
                    the first open on (kept per session and place); the ⋮ menu's row opens it first. */}
                {keptPaneApp && (
                  <button
                    type="button"
                    className={HEADER_TOOL_CLASS}
                    aria-pressed={activeView === 'app'}
                    onClick={() => openAppView(keptPaneApp.key, { toggle: true })}
                    title={`${keptPaneApp.title} beside the chat`}
                    data-testid="session-app-chip"
                    data-app-key={keptPaneApp.key}
                    data-header-id="app"
                    data-header-name={keptPaneApp.title}
                    data-hidden={hid('app')}
                  >
                    {keptPaneApp.title}
                  </button>
                )}
              </>
            )}
            {/* Threads only: the view's search key (ThreadsOnlyView fills this slot while its list is
                drawn and the experiment is on), a tool of the page the threads are. */}
            {threadsOnly && !(onlyChatShown && onlyNarrow) && (
              <span className="session-header-item" data-header-id="search" data-hidden={hid('search')} ref={setOnlySearchSlot} />
            )}
            {/* Plan & Execute: shown whenever a plan actually exists (regardless of
                mode), or there's something executable. It comes AFTER the chips every
                session has: whether there is a plan is known only once the record (and
                then the plan) has loaded, and a chip that appears late in front of Fork,
                Changed and Files pushes them right under a click on its way to them. */}
            {(hasPlanContent || showExecuteButtons) && (
              <>
                <button
                  type="button"
                  className={HEADER_TOOL_CLASS}
                  aria-pressed={planPopoverOpen}
                  onClick={() => setPlanPopoverOpen(o => !o)}
                  title="Plan & Execute"
                  aria-haspopup="dialog"
                  aria-expanded={planPopoverOpen}
                  data-header-id="plan"
                  data-hidden={hid('plan')}
                >
                  Plan <MenuCaret />
                </button>
                {planPopoverOpen && (
                  <div className="plan-popup-overlay wn-scrim" onClick={() => setPlanPopoverOpen(false)}>
                    <PlanModalEscape onClose={() => setPlanPopoverOpen(false)} />
                    <div className="plan-popup-container wn-dialog" role="dialog" aria-modal="true" aria-label="Plan" onClick={e => e.stopPropagation()}>
                      {/* On the header rule (HeaderFit.tsx): "from" gives way, then the tools fold; Execute stays. */}
                      <div className="plan-popup-header wn-dialog-head plan-popup-header--tools" ref={planHeadRef} data-fit-header="">
                        <span className="plan-popup-title" data-fit-title="">{plan?.planFile?.split('/').pop() ?? 'Plan'}</span>
                        {isFromPlan && plan?.sourceSessionId && (
                          <span data-fit-sub="" style={{ fontSize: '11px', fontWeight: 400, color: 'var(--fg-muted)' }}>
                            from{' '}
                            <a
                              href={`/sessions?id=${plan.sourceSessionId}`}
                              style={{ color: 'var(--accent)' }}
                              onClick={(e) => { e.preventDefault(); navigate(`/sessions?id=${plan.sourceSessionId}`); setPlanPopoverOpen(false); }}
                            >
                              {plan.sourceSessionId.slice(0, 12)}…
                            </a>
                          </span>
                        )}
                        <div className="plan-popup-header-actions" data-fit-actions="">
                          {showExecuteButtons && (
                            <>
                              <button aria-busy={executing ? true : undefined} className="btn btn-sm btn-primary execute-plan-btn" onClick={handleExecuteContinue} disabled={executing}>
                                {executing ? 'Starting\u2026' : <><PlayGlyphIcon size={10} /> Execute</>}
                              </button>
                              <FitButton icon={ICON_SKIP_FORWARD} label="Clear Context & Execute" onClick={handleClearContextExecute} disabled={executing} />
                            </>
                          )}
                          {executeStarted && <span style={{ fontSize: '11px', color: 'var(--success)' }}>Started</span>}
                          {executeError && <span style={{ fontSize: '11px', color: 'var(--error)' }}>{executeError}</span>}
                          <FitButton icon={ICON_REFRESH} label="Refresh" title="Refresh plan content" onClick={(e) => { e.stopPropagation(); void planRefresh(); }} />
                          <HeaderFitMore testId="plan-popup-more" />
                        </div>
                        <button className="btn btn-icon plan-popup-close wn-dialog-close" onClick={() => setPlanPopoverOpen(false)} aria-label="Close">{ICON_CLOSE}</button>
                      </div>
                      <div className="plan-popup-body">
                        {planLoading && !plan && (
                          <LoadingState size="section" title="Loading the plan…" />
                        )}
                        {plan?.content && (
                          <PlanPopoverContent content={plan.content} writerSessionId={plan.sourceSessionId || sessionId} cwd={session?.cwd} sessionId={sessionId} sessionHost={session?.host} onSessionClick={onSessionClick} onFileOpen={handleFileOpen} />
                        )}
                      </div>
                      <div className="plan-popup-input">
          <ChatInput
            // Any file goes to this session's host (api/file-upload.ts).
            fileTarget={{ sessionId }}
            drawingTarget={{ taskId: session?.taskId ?? liveStatus?.taskId ?? undefined, sessionId }}
            // Same rule in the plan popup's composer: dictation keeps the passage.
            onDictationInsert={holdDictationSelection}
            // The session's own draft: the words follow between this box and the panel's composer.
            draftKey={threads.draftKey}
            promptRecallKey={sessionId}
            sendBlocked={macSessionAway}
            plusMenuActions={engineSettingsEntry.plusMenuActions}
            addMenuControls={{ handleRef: planComposerControlsRef, ids: noteState.hasNote ? ADD_MENU_IDS_NOTED : ADD_MENU_IDS }}
            controlsSlot={session ? (
              <ComposerControlsBar className="session-mode-bar" sessionId={sessionId} controls={planComposerControls} handleRef={planComposerControlsRef} />
            ) : undefined}
                          onSend={handleSend}
                          onInterruptSend={handleInterruptSendRaw}
                          onStop={handleStopTurn}
                          isStreaming={composerStreaming}
                          placeholder="Send a message while viewing plan…"
                          showCommands={false}
                          onToggleMode={session ? () => {
                            if (engineUi.configModes) {
                              const control = sessionControls.find((candidate) => candidate.id === 'mode');
                              const next = nextSessionControlValue(control);
                              if (control && next) void setSessionControl(control.id, next);
                              return;
                            }
                            const cur = session.mode || 'default';
                            setModeOptimistic(
                              enabledModes[(enabledModes.indexOf(cur) + 1) % enabledModes.length]!,
                            );
                          } : undefined}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
            {/* This row's width is very precious: it holds only the host's own tools, and
                every new chip pushes them into "...". Do not add more here. Plugins
                (walnut.ui.slot 'session.meta') and any other fact about the session go
                in the ⋮ menu (SessionMetaFacts.tsx). The one exception is a fact the USER
                pinned from its row in that menu ("Header", off by default): it shows here
                as a chip and is the first to move into "...". A time chip follows
                the same rule: opt-in, never here by default. */}
            <PinnedSessionFacts sessionId={sessionId} taskId={session?.taskId} hid={hid}
              webOpen={activeView === 'web'} onOpenWeb={inset ? undefined : () => toggleView('web')} />
            {/* The chips the row had no room for, as a menu; renders nothing while all fit. */}
            <SessionHeaderMoreMenu rowRef={toolRowRef} ids={inMore} spacerIds={taskSlot === 'spacer' ? TASK_SLOT_IDS : undefined} />
            {activityAge && (
              <time className="session-panel-time" dateTime={session?.lastActiveAt} title={activityTimeTitle} data-header-id="time" data-hidden={hid('time')}>
                {activityAge}
              </time>
            )}
            </div>{/* .session-meta-row-2-chips */}
            <div className="session-panel-window-controls">
              {/* Open in new tab is the kebab's Window row only, which
                  leaves this row's width to the other controls. */}
              {/* Watch and Locate lead the row, in reach without opening
                  the kebab; like Lock, Expand and Close they stay at
                  every width, and so does Minimize between them. */}
              {watchButton(hid)}
              {locateButton(hid)}
              {minimize && !shownFullscreen && (
                <MinimizeKey sessionId={sessionId} hidden={hid('minimize')} onMinimize={() => minimize(sessionId)} />
              )}
              {/* Lock shows wherever the host keeps a strip to pin within (Home's
                  columns, the Org page's side panels, a plugin that asked). The Ask
                  Walnut slot has no strip and passes no onToggleLock. */}
              {onToggleLock && (
                <button
                  className={`btn btn-icon btn-ghost task-action-btn session-panel-lock${locked ? ' is-locked' : ''}`}
                  data-header-id="lock"
                  data-hidden={hid('lock')}
                  onClick={() => onToggleLock(sessionId)}
                  title={locked ? 'Unlock — panel will rejoin the rotation' : 'Lock to the right — panel stays when new sessions open'}
                  aria-label={locked ? 'Unlock session panel' : 'Lock session panel to the right'}
                  aria-pressed={locked}
                >
                  {locked ? ICON_LOCK : ICON_UNLOCK}
                </button>
              )}
              {!inset && (
                <button
                  className="btn btn-icon btn-ghost task-action-btn session-panel-expand"
                  data-header-id="expand"
                  data-hidden={hid('expand')}
                  onClick={shownFullscreen ? exitFullscreen : enterFullscreen}
                  title={shownFullscreen ? 'Collapse back' : 'Expand to full screen'}
                  aria-label={shownFullscreen ? 'Collapse session' : 'Expand session to full screen'}
                >
                  {shownFullscreen ? ICON_COLLAPSE : ICON_EXPAND}
                </button>
              )}
              {/* In fullscreen the panel reads as an overlay, so its X dismisses the
                  overlay (same path as Escape / backdrop click) and never destroys
                  the column underneath. Closing the column needs the normal view. */}
              {(onClose || shownFullscreen) && (
                <button
                  className="btn btn-icon btn-ghost task-action-btn btn-danger session-panel-close"
                  data-header-id="close"
                  data-hidden={hid('close')}
                  onClick={shownFullscreen ? exitFullscreen : () => closePanel(sessionId)}
                  title={shownFullscreen ? 'Exit full screen' : inset ? 'Close this tab (the task keeps running)' : 'Close session panel'}
                  aria-label={shownFullscreen ? 'Exit full screen' : inset ? 'Close this tab' : 'Close session panel'}
                >
                  {ICON_CLOSE}
                  {!shownFullscreen && <ShortcutHint command="session.close" />}
                </button>
              )}
            </div>
          </>}</SessionHeaderToolRow>

          {/* ROW 2 — the title gets the whole line; only the folded labels and the
              kebab sit beside it (plus the host's one leading control, when
              embedded). Every window/tool icon button lives on row 1. */}
          {/* data-kebab-row: the row draws the kebab once the session has loaded, so it keeps the kebab
              key's height while it loads too (globals.css): the transcript pads by the header's height,
              and a row that grew under a message already on screen moved it down. */}
          <div className="session-panel-header-top" ref={titleRowRef} data-header-fit={titleRowTight ? 'tight' : undefined} {...titleRowBandProps(titleRowBand)}
            data-kebab-row={sessionId && !kebabSlot && !hostHeader ? '' : undefined}>
            {headerLeading && !shownFullscreen && (
              <div className="session-panel-header-leading">{headerLeading}</div>
            )}
            <div className="session-panel-title-area">
              {/* Same two states as the task list: a solid dot while the output is
                  unread, a hollow ring once it is read but the task still needs
                  the user (cleared by a reply or by completing the task). */}
              {(unread || needsAction) && (
                <span
                  className={`task-unread-dot session-panel-unread-dot${unread ? '' : ' session-panel-attention-dot'}`}
                  role="img"
                  aria-label={unread ? "Unread: agent output you haven't seen" : 'Needs your action'}
                  title={unread ? 'Unread: click this window to mark it read' : 'Needs your action'}
                />
              )}
              {!loading && session?.taskId && (
                <TaskQuickActions
                  taskId={session.taskId}
                  task={sessionTask}
                  slot="phase"
                  compact
                  onCompleted={completedInColumn}
                />
              )}
              {/* Which engine runs it: the model picker's own mark, small; a slim row gives its room to the title. */}
              {!loading && session && !titleRowSlim && <EngineMark engine={engineUi.id} name={engineName(engineUi.displayName)} className="session-panel-engine-mark" />}
              {headerTitle
                ? <EditableSessionTitle
                    sessionId={sessionId}
                    taskId={session?.taskId}
                    title={headerTitle}
                    // Same amber as the task lists — one marker, every surface.
                    className={`session-panel-title wn-title${sessionTask?.walnut_agent ? ' walnut-task-title' : ''}`}
                  />
                : carriedTitle
                  ? <span className="session-panel-title wn-title">{carriedTitle}</span>
                  : <span className="session-panel-title wn-title text-muted">{loading ? 'Opening the session…' : 'Untitled session'}</span>
              }
            </div>
            {/* The one question control up here: the mode pill (Tree Mode /
                Conversation Mode). Counts and the list live in the sidebar. */}
            {threads.hasQuestions && (
              <div className="thread-mode-pill-slot">
                <ThreadModePill
                  viewMode={threadsApi.viewMode}
                  narrow={threads.stack.panelWidth > 0 && threads.stack.panelWidth < 560}
                  onToggle={() => threadsApi.setViewMode(threadsApi.viewMode === 'linear' ? 'stack' : 'linear')}
                />
              </div>
            )}
            <div className="session-panel-title-meta">
              {/* Beside the title: the state pills (headerPills), the link tags folded into one
                  control to keep the row quiet, and the kebab.
                  The run status (Running, Idle) is in the task detail, never here. Nothing else
                  joins this row: tests/web/session-header-labels-guard.test.ts. */}
              {!loading && !hostHeader && headerPills}
              {!loading && !hostHeader && <SessionHeaderLabels fromMenu={ownTagsFromMenu}>{headerTags}</SessionHeaderLabels>}
              {loading && <span className="badge session-panel-badge">Loading…</span> /* empty-state-ok: header badge beside the title */}
              {!loading && sessionId && !kebabSlot && !hostHeader && renderSessionKebab()}
              {/* The host's header (headerSlot): the same pills and the kebab; the folded link tags,
                  Watch, Locate and Minimize are the kebab's first rows (hostTagsInMenu, headerKeys). */}
              {!loading && hostHeader && headerSlot && createPortal(
                <>
                  {!headerPillsInMenu && hostPills}
                  {/* This panel's own header is hidden under the host's; its tags list stays
                      mounted (hidden) so the menu's Tags row can count and open it. */}
                  <SessionHeaderLabels inMenu={hostTagsInMenu}>{headerTags}</SessionHeaderLabels>
                  {sessionId && renderSessionKebab()}
                </>,
                headerSlot,
                'host-header',
              )}
              {/* A phone draws its own top bar (no title row): the wait rides in its
                  action slot, before the kebab, and a tap shows its details. */}
              {/* Threads only on a phone: the view's search key, first in the bar's slot (threads-view-search.css). */}
              {!loading && kebabSlot && threadsOnly && !(onlyChatShown && onlyNarrow) && createPortal(
                <span className="threads-only-search-slot" ref={setOnlyPhoneSearchSlot} />, kebabSlot, 'threads-search')}
              {!loading && kebabSlot && createPortal(<WaitingChip task={sessionTask} compact />, kebabSlot, 'waiting-chip')}
              {/* And a linked pull request's state, the one way a phone opens its card (a row's
                  pills are labels there). */}
              {!loading && kebabSlot && sessionTask && createPortal(<PrPill task={sessionTask} compact />, kebabSlot, 'pr-pill')}
              {!loading && kebabSlot && !inset && createPortal(
                <SessionServersChip servers={webServers} activePort={webShownPort} onOpen={(s) => openWebView(s.url)} compact />,
                kebabSlot, 'web-chip')}
              {!loading && kebabSlot && !inset && !plainChat && session?.taskId && createPortal(
                <SessionBrowserChip taskId={session.taskId} view={browserView} compact />,
                kebabSlot, 'browser-chip')}
              {!loading && sessionId && kebabSlot && createPortal(renderSessionKebab((close) => (
                <PhoneSessionHeaderRows
                  sessionId={sessionId}
                  close={close}
                  activeView={activeView}
                  onToggleView={toggleView}
                  board={boardChipLive ? (boardWaitReason ? 'waiting' : 'live') : 'none'}
                  threads={threadsMenuRows}
                  terminal={!inset}
                  artifacts={artifactsInMenu()}
                  plan={!!(hasPlanContent || showExecuteButtons)}
                  onPlan={() => setPlanPopoverOpen(true)}
                  onCloseSession={onClose ? phoneClose : undefined}
                />
              )), kebabSlot)}
            </div>
          </div>
        </div>

        {messagesOpen && (
          <div className="session-action-panel">
            <UserMessagesSummary
              messages={historyMessages}
              loading={historyLoading}
              onMessageClick={handleMessageClick}
            />
          </div>
        )}
        {session?.cwdGone && !session.archived && !closes.folderGone.hidden && (
          <FolderGoneBanner sessionId={sessionId} cwdGone={session.cwdGone} onDone={handleFolderMoved} onClose={closes.folderGone.dismiss} />
        )}
        {sessionTask?.engine_fallback && fallbackGone !== sessionTask.engine_fallback.at && session?.taskId === sessionTask.id
          && !session.lane && !session.archive_reason?.startsWith('engine_switched:')
          && showsEngineFallback(sessionTask.engine_fallback, session.engine, session.archived) && (
          <EngineFallbackBanner taskId={sessionTask.id} sessionId={sessionId} note={sessionTask.engine_fallback}
            runsOn={{ id: session.acpModel, name: session.acpModelName }}
            onGone={() => setFallbackGone(sessionTask.engine_fallback?.at ?? null)} />
        )}
        {(ps === 'error' || ps === 'stopped') && !session?.cwdGone && session && needsContextRecovery({ ...session, process_status: ps }) && (
          <ContextFullBanner sessionId={sessionId} session={session} onResuming={handleResuming} />
        )}
        {session?.usageLimit && !session.archived && !session.cwdGone && ps !== 'running'
          && !(session.usageLimit.state === 'resumed' && ps !== 'error') && (
          <UsageLimitBanner sessionId={sessionId} usageLimit={session.usageLimit}
            onChange={(next) => setSession(prev => prev ? { ...prev, usageLimit: next ?? undefined } : prev)} />
        )}
        {session?.usageLimitContinued && !session.usageLimit && !session.archived && !session.cwdGone && (
          <UsageLimitContinuedNote sessionId={sessionId} note={session.usageLimitContinued}
            onDismiss={() => setSession(prev => prev ? { ...prev, usageLimitContinued: undefined } : prev)} />
        )}
        {ps === 'error' && !(podLineSaysWhy && infraStopCause({ processStatus: ps, errorKind: session?.errorKind, errorReason: session?.status_reason }) === 'host') && !session?.cwdGone && !session?.usageLimit && !continuingAfterLimit && !(session && needsContextRecovery({ ...session, process_status: ps })) && (() => {
          // Render even with NO errorMessage. An error the backend couldn't label
          // used to render nothing at all \u2014 the user got a red "Error" pill and
          // zero explanation, with the Retry button (which lives in this banner)
          // also hidden, so the session looked permanently bricked
          // (inc-1787439819342). A blank diagnosis is still worth a sentence and
          // a Retry.
          // Host-neutral on purpose: this same sentence shows for a session on
          // THIS machine, where "re-checks the host" is meaningless and made a
          // routine local auto-stop read as a network fault (2026-09-03).
          const errorText = session?.errorMessage
            || 'Session ended and no cause was recorded. The button below re-checks whether it is still running; your conversation is kept.';
          // Coupling: 'Connection lost' is set by session-health-monitor when daemon unreachable.
          // 'Reconnecting' activity is set by the same monitor's recovery loop.
          const isReconnecting = !!session?.errorMessage?.includes('Connection lost')
            && !!session.activity?.includes('Reconnecting');
          // Honesty rule: the recorded cause blames the substrate ("unable to
          // reach remote host") but the recheck just talked to that host, so the
          // sentence on screen is no longer true. Say what IS true \u2014 the process
          // is not running and typing resumes it. `infraClaim` is the server's
          // structural classification (session-error-kind), never a prose match.
          const mine = recheck.for === sessionId;
          const checking = mine && recheck.phase === 'checking';
          const provedReachable = mine && recheck.phase === 'done'
            && recheck.reachable === true && recheck.infraClaim === true;
          // Spinning amber = work in flight; neutral grey = a settled, non-alarming
          // fact. A proved-reachable host is the second kind, so it must NOT reuse
          // the spinner variant.
          const spinning = isReconnecting || checking;
          const calm = spinning || provedReachable;
          // A local session's reachability is trivially true, so saying "X is
          // reachable" about this machine is noise. Local gets only the half of
          // the sentence that carries information.
          const isRemote = !!session?.host;
          const hostLabel = session?.hostname || session?.host || '';
          const bannerText = checking
            ? 'Checking connection\u2026'
            : isReconnecting ? 'Reconnecting to remote host…' : errorText;
          // Reachable and stopped: the way on is the composer under this notice, so the
          // notice says that and offers no button that would say something else
          // (a Reconnect button beside "Send a message to resume it" would be two
          // different answers to one fact).
          // A plain chat (the browser side panel's Ask) shows no notice of the process being
          // stopped or of the check itself: its composer resumes it, and the words are Walnut's
          // internals there. A real error still shows, with Retry.
          if (plainChat && (checking || provedReachable)) return null;
          if (closes.error.hidden) return null;
          const reachableText = (
            <>
              {isRemote && <><NoticeToken text={hostLabel} /> is reachable, and </>}
              {isRemote ? "this session's" : "This session's"} process is not running. Send a message to resume it.
            </>
          );
          return (
            <PanelNotice
              className={`session-error-banner${spinning ? ' session-error-banner--reconnecting' : provedReachable ? ' session-error-banner--idle' : ''}`}
              icon={spinning ? <span className="wn-spinner panel-notice-wait" /> : provedReachable ? ICON_INFO : <WarningTriangleIcon size={14} />}
              actions={provedReachable ? null : <SessionRetryButton sessionId={sessionId} host={session?.host} onRetried={handleRetried} onResuming={handleResuming} onFolderGone={rereadRecord} />}
              onClose={closes.error.dismiss}
              closeLabel="Hide this banner until it says something new"
              closeTestId="session-error-close"
            >
              {isRemote && session?.host && !checking && !provedReachable
                ? <SessionHostErrorText host={session.host} label={hostLabel} reconnecting={isReconnecting} fallback={bannerText} />
                : <span className="session-error-banner-text">{provedReachable ? reachableText : bannerText}</span>}
              {!calm && session?.errorMessage && (() => {
                const sug = getErrorSuggestion(session.errorMessage, { host: session.host, provider: session.provider, hostProblem: hostHasProblem });
                return sug ? <ErrorSuggestionLink {...sug} /> : null;
              })()}
            </PanelNotice>
          );
        })()}
        {ps !== 'error' && !podLineSaysWhy && session?.host && !session.archived && !session.cwdGone && (
          <SessionHostDownBanner host={session.host} label={session.hostname || session.host} />
        )}
        {ps === 'stopped' && session?.errorMessage && (() => {
          // Idle-timeout reclaim is routine housekeeping, not a failure — the health
          // monitor stops CLI processes after N idle minutes to free memory, and the
          // conversation resumes losslessly via --resume. Showing it as a red Error
          // banner scared users into thinking the session broke (2026-08-10).
          const idle = session.errorMessage.match(/^No output for (\d+) min$/i);
          if (!idle || closes.idle.hidden) return null;
          // Routine, and the way on is the composer: no button beside it to say otherwise.
          return (
            <PanelNotice className="session-error-banner session-error-banner--idle" icon={<PauseGlyphIcon size={14} />}
              onClose={closes.idle.dismiss} closeTestId="session-idle-close">
              <span className="session-error-banner-text">
                Auto-stopped after {idle[1]} min idle. The conversation is kept: send a message to resume it.
              </span>
              {(() => {
                const sug = getErrorSuggestion(session.errorMessage!, { host: session.host, provider: session.provider });
                return sug ? <ErrorSuggestionLink {...sug} /> : null;
              })()}
            </PanelNotice>
          );
        })()}
        {!historyLoading && (ps === 'stopped' || ps === 'error') && !session?.archived
          && returnedEmpty && !closes.empty.hidden && (
          <PanelNotice
            className="session-error-banner session-error-banner--warning"
            icon={<WarningTriangleIcon size={14} />}
            actions={(
              <button aria-busy={restartBusy ? true : undefined} className="btn btn-sm btn-primary session-retry-btn" onClick={handleRestart} disabled={restartBusy}>
                {restartBusy ? 'Restarting…' : 'Restart'}
              </button>
            )}
            onClose={closes.empty.dismiss}
            closeTestId="session-empty-close"
          >
            <span className="session-error-banner-text panel-notice-prose">Session returned empty: {engineName(engineUi.displayName)} may have run into a problem.</span>
          </PanelNotice>
        )}
        {session?.mode === 'auto' && session.autoPermissionDenial && !closes.denial.hidden && (
          <PanelNotice className="session-error-banner session-error-banner--warning" icon={<WarningTriangleIcon size={14} />}
            onClose={closes.denial.dismiss} closeTestId="auto-permission-denial-close"
            actions={<button aria-busy={modeSwitchBusy ? true : undefined} className="btn btn-sm btn-primary session-retry-btn" onClick={() => void askAfterAutoDenial()} disabled={modeSwitchBusy}>
              {modeSwitchBusy ? 'Switching…' : 'Switch to asking'}
            </button>}>
            <span className="session-error-banner-text panel-notice-prose" data-testid="auto-permission-denial">
              {autoDenialWords(session.autoPermissionDenial)} Switch to asking, then retry the action.
              {modeSwitchError && <span role="alert"> {modeSwitchError}</span>}
            </span>
          </PanelNotice>
        )}
        {/* Split container: when a view (Changed/Files/Terminal) is open, becomes
            [ left panel | chat ] as a flex row; when closed it is a plain column box
            the size of the chat (globals.css). The chat subtree below NEVER changes
            shape — same JSX, same position — so SessionChatHistory's WS/stream stays
            mounted (no remount). */}
        <ChatUndelivered.Provider value={undelivered}>
        <KeptBox keep={keptChain?.split} className={`session-panel-split${splitOpen ? ' is-changed-open' : ''}${splitOpen && chatCollapsed ? ' is-chat-collapsed' : ''}`}>
          {(() => {
            // Chat toggle while the chat is COLLAPSED: parks at the far right
            // of the left view's toolbar, so the (now full-width) bar keeps
            // both layout controls at its two corners. While the chat is open
            // the toggle lives in the chat column's own bar segment below.
            const chatBarSlot = chatCollapsed && activeView === 'board' ? (
              <button
                type="button"
                className="btn btn-sm btn-ghost sfe-btn session-chat-collapse-btn kanban-show-chat"
                data-testid="kanban-show-chat"
                onClick={revealChatForBoard}
                title="Show the chat beside the board"
                aria-expanded={false}
              >{phoneBar.phone ? 'Chat' : 'Show chat'}</button>
            ) : chatCollapsed && activeView === 'changed' && autoCollapsed.current && !phoneBar.phone ? (
              <button
                type="button"
                className="btn btn-sm btn-ghost sfe-btn session-chat-collapse-btn session-diff-show-chat"
                onClick={() => { changedChatRevealed.current = true; collapseChat(false); }}
                title="Show the chat beside the changes"
                aria-expanded={false}
              >Show chat</button>
            ) : chatCollapsed ? (
              <button
                type="button"
                data-choice-exempt="layout tool button with a panel glyph that shows or hides a pane, not a disclosure row"
                className="btn btn-icon btn-ghost sfe-btn session-chat-collapse-btn"
                onClick={() => collapseChat(false)}
                title="Show chat"
                aria-label="Show chat"
                aria-expanded={false}
              >{ICON_PANEL_RIGHT}</button>
            ) : null;
            // Changed / Files / Web: a Terminal toggle beside the chat toggle
            // docks the terminal under the view (tests next to the diff).
            const dockToggle = !terminalBlockedWhy && terminalDockAllowed && activeView && TERMINAL_DOCK_VIEWS.includes(activeView) ? (
              <button
                type="button"
                className="btn btn-sm btn-ghost sfe-btn session-terminal-dock-toggle"
                onClick={terminalDocked ? undockTerminal : () => setTerminalDock((d) => ({ ...d, on: true }))}
                aria-pressed={terminalDocked}
                // Its name stays when a narrow file bar draws it as the icon alone (file-doc-bar.css).
                aria-label="Terminal"
                // At the file bar's last step it folds into ⋯ as a Terminal row (FileContentView BAR_STEPS).
                data-bar-foldable=""
                title={terminalDocked ? 'Hide the terminal (it keeps running)' : `Show the terminal under ${DOCK_VIEW_LABEL[activeView] ?? 'this view'}`}
                data-testid="terminal-dock-toggle"
              >{ICON_TERMINAL}<span className="sfe-btn-label">Terminal</span></button>
            ) : null;
            const dockBarSlot = dockToggle ? <>{dockToggle}{chatBarSlot}</> : chatBarSlot;
            return (
              <>
                {splitOpen && sessionId && activeView !== 'code' && (
                  // data-time-view: which part of the panel had the input (time tracking).
                  <div className="session-panel-diff-col" data-time-view={activeView ?? undefined}>
                    {/* While a view's code is on its way the column says so under the view's own bar (TaskViewWaiting).
                        Keyed by the view: a switch to a view whose code is not here yet starts a new boundary,
                        so the view it leaves goes at once. Unkeyed, React kept the old view mounted under
                        display:none beside the loading bar, and its bar's keys (the dock's Terminal key) were
                        in the page twice (2026-12-19, terminal-multi.spec.ts; guard:
                        tests/web/suspense-stale-copy-guard.test.ts). */}
                    <Suspense fallback={activeView && activeView !== 'terminal' ? <TaskViewWaiting view={activeView} waitsFor="code" barRightSlot={dockBarSlot} /> : null} key={activeView ?? ''}>
                    {activeView === 'changed' && (
                      <SessionChangedTab sessionId={sessionId} sessionCwd={session?.cwd} sessionHost={session?.host} onSelectCode={handleSelectCode} onComment={handleDiffComment} barRightSlot={dockBarSlot} onOpenFile={handleFileOpen} />
                    )}
                    {activeView === 'files' && (
                      <SessionFileExplorer
                        cwd={fileViewTarget?.path ?? '~'}
                        host={fileViewTarget?.onHost ? fileViewTarget.onHost.host : session?.host}
                        // The session's transcript and its changed repos are on its own host.
                        sessionId={fileViewTarget?.onHost ? undefined : sessionId}
                        onHostNote={fileViewTarget?.onHost ? { host: fileViewTarget.onHost.host, sessionHost: session?.host ?? undefined } : undefined}
                        missingNote={fileViewTarget?.missing}
                        onMissingRetry={missedFile && fileViewTarget?.missing?.includes(missedFile.path) ? () => { openFileHere(missedFile.req); } : undefined}
                        initialLine={fileViewTarget?.line}
                        initialEndLine={fileViewTarget?.endLine}
                        initialTerm={fileViewTarget?.term}
                        openNonce={fileViewTarget?.nonce}
                        // ONE memory key for both ways in, and one PER SESSION. `cwd`
                        // above differs per entry (chat file click → the file's parent
                        // dir; Files chip → session cwd), so a root-keyed "last file
                        // read" never matched across them. Keyed on the session id, not
                        // the cwd: sessions are fully isolated, and two sessions in the
                        // same repo share a cwd — that leaked one's open file into the
                        // other. The session id is unique by construction.
                        memoryScope={sessionScope(sessionId)}
                        // Same sink the Changed tab uses — a quote from a whole file and
                        // a quote from a diff compose the identical prefill.
                        onSelectCode={handleSelectCode}
                        barRightSlot={dockBarSlot}
                        // A phone file layer sits on the Files view's layer.
                        phoneParentId={phoneLayer || phoneHostSlot ? phoneViewerId : undefined}
                      />
                    )}
                    {/* Inbox: this session's letters, reader in place. Same split
                        as its peers, so chat-left + letter-right is free. */}
                    {activeView === 'web' && (
                      <SessionWebView
                        sessionId={sessionId}
                        host={session?.host}
                        request={webRequest}
                        onNavigate={openWebView}
                        barRightSlot={dockBarSlot}
                        servers={webServers}
                      />
                    )}
                    {activeView === 'inbox' && (
                      <SessionInboxPane
                        sessionId={sessionId}
                        openLetterId={inboxLetterId}
                        onOpenLetter={setInboxLetterId}
                        onOpenFile={openFileHere}
                        barRightSlot={chatBarSlot}
                      />
                    )}
                    {activeView === 'app' && (
                      <SessionPluginAppPane
                        sessionId={sessionId}
                        taskId={session?.taskId ?? undefined}
                        cwd={session?.cwd ?? undefined}
                        host={session?.host ?? undefined}
                        paneId={sheetAt}
                        record={panelApp}
                        onPickApp={(key) => openAppView(key)}
                        onDocumentPathChange={setAppDocument}
                        onClose={() => toggleView('app')}
                        takeFocus={takeAppFocus}
                        barRightSlot={chatBarSlot}
                      />
                    )}
                    {/* Board: the page the task's leader keeps. A task chip on it opens
                        that task on Home, as every task link does (useOpenTask). */}
                    {activeView === 'threads' && taskView === 'draws' && sessionTask && (
                      <SessionThreadsPane
                        task={sessionTask}
                        sessionId={sessionId}
                        barRightSlot={chatBarSlot}
                        onShowChat={bringChat}
                        {...(threadsKept ? {} : { onClose: closeThreadsPane })}
                      />
                    )}
                    {/* Threads or Board kept for this place while the task is not in hand: what the
                        column waits for, or that the read failed, never an empty column. */}
                    {(activeView === 'threads' || activeView === 'board') && (taskView === 'waits' || taskView === 'failed') && (
                      <TaskViewWaiting view={activeView} failed={taskViewFailed} onRetry={readTaskViewAgain} barRightSlot={chatBarSlot} />
                    )}
                    {activeView === 'board' && session?.taskId && (
                      <TaskBoardPane
                        taskId={session.taskId}
                        barRightSlot={chatBarSlot}
                        onSendToSession={handleBoardSend}
                        renderSession={(cardSessionId, opts) => (
                          <InsetSessionPanel
                            key={keptChatKey(!!keptChain, cardSessionId)}
                            sessionId={cardSessionId}
                            viewPlace={`${viewPlace}:board`}
                            embedded
                            inset
                            onClose={opts.onClose}
                            onSessionClick={onSessionClick}
                            onOpenTaskDetail={onOpenTaskDetail}
                            onOpenForkDraft={onOpenForkDraft}
                          />
                        )}
                      />
                    )}
                    </Suspense>
                    {/* The terminals: the whole column (Terminal), or docked under
                        Changed / Files / Web. One element at one place for both, so a
                        switch between them keeps every terminal mounted; in a Suspense
                        of its own, so a view above loading its code (a lazy Files)
                        never hides the terminals and drops their screens. */}
                    {terminalShown && terminalBlockedWhy && (
                      <TerminalUnavailableView host={session?.host} why={terminalBlockedWhy} barRightSlot={chatBarSlot} />
                    )}
                    {terminalShown && !terminalBlockedWhy && (
                      <Suspense fallback={terminalDocked ? null : <TaskViewWaiting view="terminal" waitsFor="code" barRightSlot={chatBarSlot} />}>
                      <TerminalDock docked={terminalDocked} px={terminalDock.px} wantPx={terminalWantPx} onResized={resizeTerminalDock}>
                        <SessionTerminal
                          // Its layout belongs to one session: a panel that moves to
                          // another (an engine switch) starts from that one's layout.
                          key={sessionId}
                          sessionId={sessionId}
                          label={session?.cwd ?? session?.host ?? 'Terminal'}
                          host={session?.host}
                          onClose={terminalDocked ? undockTerminal : () => toggleView('terminal')}
                          embedded
                          barRightSlot={terminalDocked ? undefined : chatBarSlot}
                          compact={terminalOnPhone}
                          dock={terminalDockAllowed ? {
                            docked: terminalDocked,
                            viewLabel: terminalDocked ? (DOCK_VIEW_LABEL[activeView!] ?? dockViewLabel) : dockViewLabel,
                            onDock: dockTerminal,
                            onUndock: undockTerminal,
                            onMaximize: maximizeTerminal,
                          } : undefined}
                          onAddToChat={handleTerminalAddToChat}
                          onOpenPath={handleTerminalPath}
                          pathNotice={terminalPathMissing}
                          onDismissPathNotice={() => setTerminalPathMissing(null)}
                          onDockWant={setTerminalWantPx}
                          folderGone={terminalFolderGone}
                        />
                      </TerminalDock>
                      </Suspense>
                    )}
                  </div>
                )}
                {/* Code view keep-alive: once opened it stays MOUNTED for the
                    panel's lifetime, css-hidden when another view (or none) is
                    active. Unmounting kills the iframe and remounting reboots
                    the whole VS Code workbench — seconds each switch-back.
                    display:none does not reload an iframe; REPARENTING does,
                    which is why this is its own stable sibling rather than a
                    child of the conditional diff-col above. */}
                {codeViewMounted && sessionId && (
                  <div className={`session-panel-diff-col session-panel-code-col${activeView === 'code' ? '' : ' session-panel-code-col-hidden'}`} data-time-view="code">
                    <SessionCodeView
                      sessionId={sessionId}
                      host={session?.host}
                      barRightSlot={chatBarSlot}
                    />
                  </div>
                )}
              </>
            );
          })()}
          {splitOpen && !chatCollapsed && (
            <div className="session-panel-chat-resize" {...chatPanel.handleProps} title="Drag to resize chat" />
          )}
          <KeptBox
            keep={keptChain?.chatCol}
            className={`session-panel-chat-col${threadsOnly ? ` is-threads-only${onlyChatShown ? ' is-only-chat' : ''}${onlyNarrow ? ' is-only-narrow' : ''}` : ''}${treeSplit.barShown ? ' has-tree-bar' : ''}${treeGrid ? ' is-tree-split' : ''}${anyTreeSibling ? ' has-tree-sibling' : ''}${treeSibling ? ' has-right-sibling' : ''}${reader.colClass}`}
            data-time-view="chat"
            onClick={handleServiceLinkClick}
            ref={chatColCallbackRef}
            style={reader.colVars ? { ...chatColStyle, ...reader.colVars } : chatColStyle}
          >
            {/* The chat's own segment of the full-width bar: the left view's
                toolbar + this strip read as ONE bar split by the column divider,
                with the two layout toggles at the bar's two corners. */}
            {splitOpen && !chatCollapsed && (() => {
              const hideChat = (
                <button
                  type="button"
                  data-choice-exempt="layout tool button with a panel glyph that shows or hides a pane, not a disclosure row"
                  className="btn btn-icon btn-ghost sfe-btn session-chat-collapse-btn"
                  onClick={() => collapseChat(true)}
                  title="Hide chat"
                  aria-label="Hide chat"
                  aria-expanded
                >{ICON_PANEL_RIGHT_FILLED}</button>
              );
              return (
                <div className="session-chat-bar">
                  <span className="session-chat-bar-title">Chat</span>
                  {hideChat}
                </div>
              );
            })()}
            {treeSplit.barShown && (
              <ThreadPathBar
                segments={pathSegments}
                split={treeLeftShown}
                narrow={treeSplit.narrowBar}
                onSegment={treeSplit.goToSegment}
                levelItems={pathLevelItems}
                levelHeading={pathHeading}
                onPick={treeSplit.pickAtLevel}
              />
            )}
            {sidePaneKeys.length > 0 && (
              <IslandHostContext.Provider value={islandHost}>
              <MessageAboutContext.Provider value={sessionTask?.org_role === 'main' || sessionTask?.org_role === 'lead'}>
              {sidePaneKeys.map((key, i) => (
                <TreeSplitLeft
                  // By place, not by question: a slide of the pages keeps each
                  // timeline and lands it on its new page (as Cmd+[ always did).
                  key={`side-${i}`}
                  column={i + 1}
                  side={i === 0 ? 'L' : 'M'}
                  underSibling={!!treeSiblings[i]?.partner}
                  {...(treeSiblings[i]?.closed ? { onShowSibling: showTreeSiblingAt, siblingColumn: i } : {})}
                  historyKey={`${sessionId}:${rewindEpoch}:side-${i}`}
                  history={leftHistory}
                  leftKey={key}
                  rightKey={treeSplit.paneKeys[i + 1]}
                  {...(treeSplit.labels.get(key) ? { number: treeSplit.labels.get(key) } : {})}
                  onClose={closeTreePane}
                  mentionCwd={session?.cwd}
                  mentionHost={session?.host}
                  onSendFor={sideSend}
                  onInterruptSendFor={sideInterruptSend}
                  onStop={handleStopTurn}
                  isStreaming={pageStreaming(key)}
                  sendBlocked={macSessionAway}
                  pendingComments={sidePending.get(key) ?? NO_COMMENTS}
                  onJumpComment={commentsStore.requestJump}
                  onRemoveComment={commentsStore.remove}
                  focusSeq={paneFocus?.key === key ? paneFocus.n : 0}
                  flash={paneFocus?.key === key && paneFocus.flash}
                  landSeq={paneFocus?.key === key && paneFocus.land ? paneFocus.n : 0}
                  {...(key === ROOT_THREAD_KEY && mainFullComposer ? { fullComposer: mainFullComposer } : {})}
                />
              ))}
              </MessageAboutContext.Provider>
              </IslandHostContext.Provider>
            )}
            {treeSplit.bounds.map((share, i) => (
              <TreeSplitDivider key={`divider-${i}`} index={i} panes={treePanes} share={share} onShare={treeSplit.setBound} />
            ))}
            {anyTreeSibling && (
              <IslandHostContext.Provider value={islandHost}>
              <MessageAboutContext.Provider value={sessionTask?.org_role === 'main' || sessionTask?.org_role === 'lead'}>
                {treeSiblings.map(({ partner }, i) => {
                  if (!partner) return null;
                  const below = treeSplit.paneKeys[i];
                  const right = i === lastColumn;
                  return (
                    <TreeSplitLeft
                      // By place too: the right column's box keeps the key it always had.
                      key={right ? 'sibling' : `sibling-${i}`}
                      column={i + 1}
                      side="S"
                      siblingOf={right ? 'R' : i === 0 ? 'L' : 'M'}
                      siblingColumn={i}
                      historyKey={`${sessionId}:${rewindEpoch}:${right ? 'sibling' : `sibling-${i}`}`}
                      history={leftHistory}
                      leftKey={partner.key}
                      rightKey={below}
                      {...(treeSplit.labels.get(partner.key) ? { number: treeSplit.labels.get(partner.key) } : {})}
                      where={`${partner.before ? 'Previous' : 'Next'} \u00b7 ${partner.position} of ${partner.count}`}
                      onSwapAt={treeSplit.swapSibling}
                      onCloseAt={treeSplit.closeSibling}
                      divider={(
                        <TreeSiblingDivider
                          share={treeSplit.siblingShare}
                          onShare={treeSplit.setSiblingShare}
                          onSwap={treeSplit.swapSibling}
                          column={i}
                          pageRef={bodyRef}
                        />
                      )}
                      mentionCwd={session?.cwd}
                      mentionHost={session?.host}
                      onSendFor={sideSend}
                      onInterruptSendFor={sideInterruptSend}
                      onStop={handleStopTurn}
                      isStreaming={pageStreaming(partner.key)}
                      sendBlocked={macSessionAway}
                      pendingComments={sidePending.get(partner.key) ?? NO_COMMENTS}
                      onJumpComment={commentsStore.requestJump}
                      onRemoveComment={commentsStore.remove}
                      focusSeq={paneFocus?.key === partner.key ? paneFocus.n : 0}
                      flash={paneFocus?.key === partner.key && paneFocus.flash}
                      landSeq={0}
                    />
                  );
                })}
              </MessageAboutContext.Provider>
              </IslandHostContext.Provider>
            )}
            {reader.paneReady && (
              <>
                <IslandHostContext.Provider value={islandHost}>
                <MessageAboutContext.Provider value={sessionTask?.org_role === 'main' || sessionTask?.org_role === 'lead'}>
                  <SessionReaderPane
                    history={leftHistory}
                    historyKey={`${sessionId}:${rewindEpoch}:reader:${reader.land}`}
                    orient={reader.orient}
                    canSide={reader.canSide}
                    onOrient={reader.setOrient}
                    onClose={reader.close}
                    takeLanding={reader.takeLanding}
                  />
                </MessageAboutContext.Provider>
                </IslandHostContext.Provider>
                <div
                  className="session-reader-divider"
                  data-testid="session-reader-divider"
                  role="separator"
                  aria-orientation={reader.orient === 'side' ? 'vertical' : 'horizontal'}
                  title="Drag to resize, double-click to split in half"
                  {...reader.divider}
                />
              </>
            )}
        {/* (The Threads-only view has no bar of its own: while its code loads, the loading state stands in its place, under the header.) */}
        {threadsOnly && sessionTask && (
          <Suspense fallback={<div className="threads-only-view" data-testid="threads-only-loading"><LoadingState size="pane" title="Loading Threads…" /></div>}>
            <ThreadsOnlyView key={sessionId} task={sessionTask} sessionId={sessionId} chatShown={onlyChatShown} barBack={chatOverThreads.phone && onPhoneLayer} onShowChat={showOnlyChat} onNarrow={setOnlyNarrow} searchKeySlot={kebabSlot ? onlyPhoneSearchSlot : onlySearchSlot} />
          </Suspense>
        )}
        <KeptBox keep={keptChain?.body} className="session-panel-body" ref={bodyRef}>
          {/* What its task asks the user, right under the title bar (experiment action_needed_everywhere):
              the body's first flow child, so the glass header's offset rule places it. With
              chat_glass_edges on it comes last of these rows instead (below). */}
          {!glassChat && session?.taskId && sessionTask?.id === session.taskId && <SessionActionStrip task={sessionTask} sessionId={sessionId} undelivered={undelivered} threadsOpen={threadsListed} />}
          {/* A transferred task names the other end in one quiet line (the header row is precious). */}
          <TransferLinks task={sessionTask} className="xfer-links-panel" testId="session-transfer-links" />
          {/* A phone says one plain sentence for a session that is gone (N29). */}
          {!(phoneLayer && !loading && !session) && (
            <SessionSupervisionBar sid={sessionId} snapshot={supervisionSnapshot} replacing={engineSwitch.server?.state === 'switching' || engineSwitch.server?.state === 'done'} onRetryStop={handleTerminate} archived={session?.archived} />
          )}
          <CronJobsCard sid={sessionId} snapshot={supervisionSnapshot} open={cronDetailOpen} onClose={() => setCronDetailOpen(false)} archived={session?.archived} />
          {/* With chat_glass_edges on, the strip is the last of the rows above the timeline: alone (the
              usual case) it is the body's first child and floats on glass over the timeline's top
              (session-scroll-glass.css); under another row it sits in flow below it. */}
          {glassChat && session?.taskId && sessionTask?.id === session.taskId && <SessionActionStrip task={sessionTask} sessionId={sessionId} undelivered={undelivered} threadsOpen={threadsListed} float />}
          <IslandHostContext.Provider value={islandHost}>
          <MessageAboutContext.Provider value={sessionTask?.org_role === 'main' || sessionTask?.org_role === 'lead'}>
          <TreeHalfContext.Provider value={rightHalf}>
          <SessionReaderContext.Provider value={reader.api}>
          <SessionChatHistory
            // With the panel's kept elements the history outlives a rewind too: its own render is
            // keyed inside (remountKey), into the same scroll box.
            key={keptChatKey(!!keptChain, `${sessionId}:${rewindEpoch}`)}
            {...(keptChain ? { kept: keptChain, remountKey: `${sessionId}:${rewindEpoch}` } : {})}
            sessionId={sessionId}
            emptyHistory={emptyHistory}
            {...(onHistoryShown ? { onHistoryShown } : {})}
            publishTimeline={treeGrid || reader.shown ? timelineShare : undefined}
            engine={session?.engine}
            phase={taskPhase}
            initialPrompt={initialPromptText}
            sessionCwd={session?.cwd}
            sessionHost={session?.host}
            machineAway={podLineSaysWhy}
            fullscreen={shownFullscreen}
            chatLane={!!session?.lane?.startsWith('chat:')}
            earlierSessionsTaskId={(session?.engineSwitch || session?.resumedBySwitch) && session.taskId ? session.taskId : undefined}
            earlierSessionsAt={session?.resumedBySwitch?.at ?? session?.engineSwitch?.at}
            // On its way to another engine, what waits here waits for that one: the line over the message box names it.
            leaving={!!engineSwitch.sending || !!engineSwitch.waiting?.length || engineSwitch.server?.state === 'pending' || engineSwitch.server?.state === 'switching'}
            onOpenEarlierSession={onSessionClick}
            forkSourceId={session?.forkedFromSessionId}
            optimisticMessages={optimisticMsgs}
            queueSync={queueSyncProp}
            onMessagesDelivered={handleMessagesDelivered}
            onBatchCompleted={handleBatchCompleted}
            onBatchFailed={handleBatchFailed}
            onDeliveryWaiting={handleDeliveryWaiting}
            onEditQueued={handleEdit}
            onDeleteQueued={handleDelete}
            onAgentQueued={addExternalQueued}
            onRetryFailed={handleRetry}
            onFolderMoved={handleFolderMoved}
            folderGoneHistory={session?.cwdGone?.history}
            wentOn={session?.wentOn}
            folderGoneBanner={!!session?.cwdGone && !session.archived}
            onDismissFailed={dismissFailed}
            onSessionClick={onSessionClick}
            onFileOpen={handleFileOpen}
            onStreamingChange={setIsStreaming}
            onReadingUpChange={engineSwitch.onReadingUp}
            onAnswerShown={setAnswered}
            // Same nonce that drives the prefill: asking about a selection must
            // also SHOW the end of the conversation, or the composer fills in
            // while the timeline still sits wherever the user last scrolled.
            // The thread-anchor path (focus, no prefill) is the same intent, so
            // both counters feed it — their sum still only ever moves forward. An
            // outline row's focus is deliberately NOT in this sum (see
            // requestComposerFocus): it just jumped somewhere.
            // Experiment chat_send_keeps_place: a quote put in the composer is the user discussing the
            // point he reads, so the prefill leaves the chat where it is (the focus counter still counts).
            scrollToBottomNonce={sendKeepsPlaceOn ? composerScrollNonce : prefillNonce + composerScrollNonce}
            onRequestComposerFocus={requestComposerFocus}
            onQuoteInChat={quoteInChat}
            {...(plainChat ? { workingText: 'Walnut is thinking…' } : {})}
          />
          </SessionReaderContext.Provider>
          </TreeHalfContext.Provider>
          </MessageAboutContext.Provider>
          </IslandHostContext.Provider>
        </KeptBox>

        <div className="session-panel-input" ref={composerWrapRef} {...(cardOver ? { 'data-card-over': '' } : {})}>
          {sendError && !isFolderGoneReason(sendError) && (
            <div className="text-xs" style={{ color: 'var(--error)', padding: '4px 12px' }}>
              {sendError}
            </div>
          )}
          {/* The recap (Overall / Latest) is no longer drawn here: it opens from
              the "+" menu's "Latest update" (useLatestUpdateEntry), 2026-10-26. */}
          <EngineSwitchLine
            pick={engineSwitch.pick}
            server={engineSwitch.server}
            waiting={engineSwitch.waiting}
            opening={engineSwitch.opening}
            ready={engineSwitch.ready}
            readyOn={engineSwitch.readyOn}
            earlierOf={engineSwitch.earlierOf}
            sessionId={sessionId}
            engine={session?.engine}
            onGoOn={engineSwitch.goOn}
            asked={engineSwitch.asked}
            onHandBack={handBack}
            refused={engineSwitch.refused}
            sending={engineSwitch.sending}
            catalog={engineCatalog}
            taskId={session?.taskId}
            onUndo={engineSwitch.clear}
          />
          <PodWakingLine taskId={session?.taskId} host={session?.host} />
          <SessionBudgetStatus data={budgetUsage.data} onOpen={openUsageDialog} />
          {/* A host replica's console with the Mac away: a session the Mac runs gets
              the line, and its composer stays mounted with the send controls hidden,
              so a presence flip never takes what is being typed. */}
          {/* Said while typing too, not only in the empty box's placeholder: sending answers the open prompt. */}
          {promptWarning && !(phoneLayer || phoneWidth) && (
            <div className="composer-prompt-warning" data-testid="composer-prompt-warning">{promptWarning}</div>
          )}
          {voice.micError && !voice.open && (
            <div className="composer-prompt-warning" role="alert" data-testid="voice-mic-error">{voice.micError}</div>
          )}
          {(voice.open || voice.asides.length > 0) && <VoiceNotice voice={voice} />}
          {macSessionAway && <MacAwayComposer />}
          <PendingCommentsTray
            pending={ownPendingComments}
            onJump={commentsStore.requestJump}
            onEdit={editPendingComment}
            onRemove={commentsStore.remove}
          />
          <ChatInput
            sendBlocked={macSessionAway}
            sendSlot={voiceOn && !plainChat && !ownComposerLight && !macSessionAway
              ? (voice.open ? <VoiceKeys voice={voice} keysRef={voiceKeysRef} /> : <VoiceTalkButton onClick={voice.start} keysRef={voiceKeysRef} />)
              : undefined}
            // Voice conversation: what is being said stands in the box while it is heard, and the
            // passage being read aloud stands right over the box (it belongs to the voice keys in it).
            voiceText={voice.open ? voice.liveText : null}
            overBoxSlot={voice.open ? <VoiceReadingLine voice={voice} /> : undefined}
            // Any file goes to this session's host (api/file-upload.ts).
            fileTarget={{ sessionId }}
            drawingTarget={{ taskId: session?.taskId ?? liveStatus?.taskId ?? undefined, sessionId }}
            focusNonce={composerFocusNonce}
            promptRecallKey={plainChat ? undefined : sessionId}
            // Dictating into this box takes focus and so collapses the page's
            // selection: let the quote pill hold the passage first (holdDictationSelection).
            onDictationInsert={holdDictationSelection}
            controlsSlot={session && !plainChat ? (
              <ComposerControlsBar className="session-mode-bar" sessionId={sessionId} controls={composerControls({ openNonce: modelPickerRequest })} handleRef={composerControlsRef} />
            ) : plainChat ? (
              // The browser side panel's chat: its own chips, then the same mode and model (with its
              // effort) pills as every session's composer, so both can be
              // chosen here too; the rest (reply style, side thread, note) stays out of it.
              <>
                {composerBar}
                {session && (
                  <ComposerControlsBar
                    className="session-mode-bar is-plain-chat-pickers"
                    sessionId={sessionId}
                    controls={composerControls({ openNonce: modelPickerRequest }).filter((c) => PLAIN_CHAT_CONTROLS.has(c.id))}
                    handleRef={composerControlsRef}
                  />
                )}
              </>
            ) : undefined}
            addMenuControls={plainChat ? undefined : { handleRef: composerControlsRef, ids: noteState.hasNote ? ADD_MENU_IDS_NOTED : ADD_MENU_IDS }}
            // The note is the composer card's top band, always shown once a note exists
            // (and while composing a new one from the pill or the kebab).
            noteSlot={<SessionNotesBar
              noteState={noteState}
              expanded={notesOpen}
              onToggleExpanded={() => setNotesOpen(o => !o)}
              onCollapse={() => setNotesOpen(false)}
            />}
            contextPill={threads.composerTarget ? (
              <ComposerThreadPill target={threads.composerTarget} onOpen={openComposerTarget} onClear={clearComposerTarget} />
            ) : composerPill}
            onSend={threadsOnly ? sendFromOnly : handleComposerSend}
            onInterruptSend={threadsOnly ? interruptFromOnly : handleInterruptSend}
            {...(reader.api && !reader.shown ? { onSendInSplit: sendInSplit } : {})}
            {...(saveForLaterOn && session && !plainChat ? {
              onSaveForLater: saved.save,
              savedSlot: <SavedStrip sessionId={sessionId} saved={saved} />,
            } : {})}
            // Pending quotes and comments are a message by themselves.
            allowEmptySend={ownPendingComments.length > 0}
            onStop={stopVoiceAware}
            isStreaming={pageStreaming(threads.stack.api.currentKey)}
            // Phone: the Waiting line folds away with the keyboard up (N2-06), so its words ride here.
            placeholder={plainChat ? 'Ask a follow-up…' : threadsOnly ? 'Filed by subject' : threads.composerPlaceholder ?? (phoneLayer || phoneWidth
              ? (unread ? 'New reply above, not read yet' : sessionTask && taskUserState(sessionTask) === 'waiting' ? 'Message: moves it to Working' : 'Message')
              // A desktop says it in the line above the box (composer-prompt-warning), once.
              // The red box of an unread reply says what it means (input-box.css). Otherwise the
              // box is empty: a long hint there is only clutter.
              : cardOver ? (unread ? 'Message the chat (new reply above, not read yet)' : 'Message the chat') : unread ? 'New reply above, not read yet' : '')}
            label="Send a message to this session"
            onValueChange={handleComposerValue}
            showCommands={false}
            {...(plainChat ? {} : {
              sessionCommands: slashCommands,
              searchSessionCommands: searchSlashCommands,
              onRefreshSessionCommands: refreshSlashCommands,
              onSessionCommandsPaletteOpen: onSlashPaletteOpen,
              sessionCommandsStatus: slashCommandsStatus,
              onControlCommand: handleControlCommand,
              mentionCwd: session?.cwd,
              mentionHost: session?.host,
              plusMenuActions: plusActions,
              ...(plusChoices ? { plusMenuChoices: plusChoices } : {}),
              enableEntityMention: true,
            })}
            sessionMentionSelfId={sessionId}
            // Per page: the root keeps `draft:session:<id>` (old drafts survive),
            // a question page and a pending Ask each have their own.
            draftKey={threads.draftKey}
            draftKeptOnReload={threads.draftKeptOnReload}
            prefillText={prefillText}
            prefillNonce={prefillNonce}
            prefillMode={prefillMode}
            attachmentsBack={attachmentsBack}
            onToggleMode={toggleSessionMode}
            // Tree Mode, a question's page: the text box, the mic and send only;
            // the "+" menu, Bypass and the model are the main conversation's.
            light={ownComposerLight}
          />
        </div>
          </KeptBox>{/* .session-panel-chat-col */}
        </KeptBox>{/* .session-panel-split */}
        </ChatUndelivered.Provider>
        {engineSettingsEntry.popover}
        {triggerPicker.popover}
        {latestUpdate.popover}
        {/* The questions drawer: an overlay inside this panel (never widens or
            pads the transcript), for a session with questions. */}
        {threads.hasQuestions && threadsApi.actions && (
          <ThreadTreeDrawer
            sessionId={sessionId}
            panelRef={panelRef}
            tree={threadTree}
            index={threadsApi.metaIndex}
            meta={threads.meta}
            pins={pinsApi.pins}
            pinsApi={pinsApi}
            live={threadsApi.derived.live}
            drafts={threads.stack.api.drafts}
            {...(threads.stack.api.pending ? { pending: threads.stack.api.pending } : {})}
            currentKey={threadsApi.currentThreadKey}
            unreadKeys={threadsApi.unreadKeys}
            answeredAt={threadsApi.derived.answeredAt}
            mode={threads.stack.drawer.mode}
            setMode={threads.stack.drawer.setMode}
            revealNonce={threads.stack.drawer.revealNonce}
            showHidden={threads.stack.drawer.showHidden}
            setShowHidden={threads.stack.drawer.setShowHidden}
            hiddenCount={threads.hiddenCount}
            actions={threadsApi.actions}
            onNavigate={(key, via) => {
              // Conversation Mode: the row is the composer's target and the
              // timeline goes to its first turn, the view stays. Tree Mode: its page.
              if (threadsApi.viewMode === 'linear') { threadsApi.requestHeadJump(key); return; }
              threads.stack.api.pushTo(key, via);
            }}
            onJumpPin={(pinKey, threadKey) => threadsApi.requestPinJump(pinKey, threadKey)}
            {...(threads.stack.drawer.filter ? { initialFilter: threads.stack.drawer.filter } : {})}
          />
        )}
        <ThreadToastBridge apiRef={threads.toastRef} />
        {/* Full screen on a desktop window: its side edges drag it wider or narrower, with or without a split open (a phone-width window keeps its own width). */}
        {shownFullscreen && !phoneWidth && !(phoneLayer || phoneHostSlot) && <SheetWidthEdges panelRef={panelRef} holdMargin={!splitOpen && !reader.shown && !treeGrid} wide={activeView === 'app'} />}
      </KeptBox>
      </ThreadToastProvider>
    </SessionPanelErrorBoundary>
    </SessionRewindContext.Provider>
    </SessionThreadsContext.Provider>
    </SessionCommentsContext.Provider>
    </SessionPinsContext.Provider>
    </PlanContentContext.Provider>
    </SessionUsageOpenContext.Provider>
    </ThreadsOfChat>
    </ReplyThreadContext.Provider>
    </FileOpenHostContext.Provider>
  );
});

/** The memoized panel, for the one place a panel renders a panel (a task opened
 *  beside a Board): inside SessionPanel's body its name is the bare function. */
function InsetSessionPanel(props: SessionPanelProps) {
  return <SessionPanel {...props} />;
}

/**
 * The Changed chip with its git tooltip, and no count on it: a large number beside it is
 * noise in the header. Its own component: a git reading re-renders the chip, not
 * the panel (whose header refits its row on every render).
 */
const ChangedChip = memo(function ChangedChip({ sessionId, active, hidden, onToggle }: {
  sessionId: string;
  active: boolean;
  hidden: string;
  onToggle: (view: 'changed') => void;
}) {
  const gitGlance = useSessionGitGlance(sessionId);
  return (
    <button
      type="button"
      className={HEADER_TOOL_CLASS}
      aria-pressed={active}
      onClick={() => onToggle('changed')}
      title={changedChipTitle(gitGlance)}
      data-header-id="changed"
      data-hidden={hidden}
      data-testid="session-changed-chip"
    >
      Changed
    </button>
  );
});
