/**
 * SideQuestionDrawer — the "btw" PILL (inline next to the mode pill) opening a
 * FLOATING POPOVER that holds a multi-THREAD mini-chat.
 *
 * Each side thread is a HIDDEN FORK of this coding session: its own session id,
 * its own transcript, its own streaming answers. The main conversation never sees
 * them, so a tangent ("why is this test flaky?") costs the main thread nothing —
 * and when it produces something worth keeping, the thread can be injected into
 * the composer or promoted into a task.
 *
 * Layout: header · thread chips row (+ New) · the ACTIVE thread's conversation ·
 * per-thread actions · one composer (new thread / follow-up) · a collapsed
 * "Earlier quick questions" section for the pre-thread one-shot entries
 * (read-only, promote still works through the old API).
 *
 * The composer is the app's REAL `ChatInput`, not a bare text field: a side thread
 * is a full session, so it deserves dictation, image attach, the "@" file palette,
 * multi-line editing and its own permission-mode pill. The pill acts on the THREAD
 * session (or, before one exists, on the mode the next thread will be created in).
 *
 * Two things worth knowing before editing:
 *  - The drawer is mounted TWICE per SessionPanel (main mode bar + plan popover),
 *    so ALL thread state lives in the shared module store
 *    (`stores/side-threads.ts`), and so does the "which instance is open" claim:
 *    only one popover may be open app-wide, which is also what guarantees we
 *    never mount two `useSessionStream`s for one thread session id.
 *  - The thread body is just `SessionChatHistory` (the precedent is
 *    `popout/PopoutSession.tsx`): it owns its own stream subscription, history,
 *    absorption and working indicator. ONLY the active thread is mounted — it is
 *    the heaviest subtree in the app.
 */
import { ArrowUpRightIcon } from '@/components/common/PhoneIcons';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { AgentText } from '@/components/common/AgentText';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { RegionErrorBoundary } from '@/components/common/RegionErrorBoundary';
import { SESSION_MODE_LABELS } from '@open-walnut/core';
import type { SessionEffort, SessionOutputMode } from '@open-walnut/core';
import { ChatInput } from '@/components/chat/ChatInput';
import { ComposerModelPill } from '@/components/sessions/ComposerModelPill';
import { OutputModePill } from '@/components/sessions/OutputModePill';
import { PermissionModeMenu } from '@/components/sessions/PermissionModeMenu';
import { SessionChatHistory } from '@/components/sessions/SessionChatHistory';
import { SessionNotesBar, SessionNotesPill, useSessionNote } from '@/components/sessions/SessionNotes';
import { useEnabledModes } from '@/hooks/useEnabledModes';
import { useFullscreen } from '@/hooks/useFullscreen';
import { useHidesHighlights } from '@/hooks/useHidesHighlights';
import { UNDER_SHEET_ATTR, useSheetMark } from '@/hooks/useSheetMark';
import { ThreadArchiveIcon } from './ThreadIcons';
import { ICON_ARROW_RIGHT, ICON_CHECK, ICON_COLLAPSE, ICON_EXPAND, ICON_PLUS, ICON_TRASH, ICON_CROSS, ICON_UNDO } from '@/components/common/Icons';
import { useEngineCatalog } from '@/hooks/useEngineCatalog';
import { useLaunchBubble, useSessionSend } from '@/hooks/useSessionSend';
import { useSessionSettings, useSessionStatus } from '@/hooks/useSessionStatus';
import { applySessionSettings, clearSessionSettings } from '@/stores/session-status-store';
import { useEvent } from '@/hooks/useWebSocket';
import { engineCaps } from '@/utils/engine-capabilities';
import { log } from '@/utils/log';
import { useConfirm } from '@/hooks/useConfirm';
import { PROCESS_COLORS, PROCESS_LABELS } from '@/utils/session-status';
import type { ImageAttachment } from '@/api/chat';
import { ApiError } from '@/api/client';
import { fetchSession, fetchSessionHistory, updateSession } from '@/api/sessions';
import { promoteSideQuestion, type SideQuestion } from '@/api/sideQuestions';
import { requestSideThreadDigest, type SideThread } from '@/api/sideThreads';
import { PlanContentContext } from '@/contexts/PlanContentContext';
import { SessionPinsContext, type SessionPinsApi } from '@/contexts/SessionPinsContext';
import { SessionThreadsContext, NO_THREADS } from '@/contexts/SessionThreadsContext';
import { SessionRewindContext, type SessionRewindApi } from '@/contexts/SessionRewindContext';
import type { ProcessStatus, SessionEngine, SessionMode, SessionRecord } from '@/types/session';
import {
  PENDING_PROMOTE,
  PENDING_THREAD_PREFIX,
  activeSideThreads,
  archivedSideThreads,
  isSideThreadReadOnly,
  clearSideThreadsError,
  createSideThreadOptimistic,
  formatSideThreadDigestForComposer,
  deleteSideThreadOptimistic,
  findSideThread,
  formatSideThreadForComposer,
  getOpenDrawerInstance,
  getSideThreadsState,
  prewarmSideThread,
  promoteSideThreadOptimistic,
  readSideThreadDigest,
  refreshSideThreads,
  setActiveSideThread,
  setOpenDrawerInstance,
  setSideThreadArchivedOptimistic,
  setSideThreadsError,
  sideThreadLabel,
  sideThreadsBadgeCount,
  subscribeSideThreads,
  updateLegacySideQuestions,
  applySideThreadTitle,
} from '@/stores/side-threads';
import { SIDE_CHAT_LABEL, SIDE_CHAT_TITLE } from '@/components/chat/composer-words';
import { SELECTION_BAR_LAYERS } from './selection-bar-layers';
import { Chip, ChipGroup, DisclosureButton } from '@/components/controls';
import '@/styles/header-fit.css';
import { hasActiveModalOverlay } from '@/hooks/useModalOverlay';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useLineClose } from '@/utils/notice-dismiss';

interface SideQuestionDrawerProps {
  /** The PARENT Claude session id. Drawer is disabled until the session has one. */
  sessionId: string | undefined;
  /** Parent engine / cwd / host — forwarded to the thread's SessionChatHistory so
   *  tool rendering, file links and image paths resolve the same as the main chat. */
  engine?: SessionEngine;
  cwd?: string;
  host?: string;
  /** The PARENT's permission mode — what a thread inherits at fork time, so it is
   *  also the mode pill's value until the thread's own record is read. */
  parentMode?: string;
  /** The PARENT's model / effort / reply style. A fork inherits all three, so these
   *  are what the pills must SHOW before the thread exists — anything else would
   *  invite the user to "fix" a value that is already correct. Picking a different
   *  one is an explicit override carried into the create request. */
  parentModel?: string;
  parentEffort?: SessionEffort;
  parentOutputMode?: SessionOutputMode;
  /** Drop text into the MAIN composer (SessionPanel's prefill driver). */
  onInjectToComposer?: (text: string) => void;
  /** The panel's own sheet place (useSheetPlace): the drawer's full screen is kept as a place inside it. */
  sheetAt?: string;
}

/** How much of a thread transcript "Inject full" pulls. */
const INJECT_TAIL = 200;

/** How long "Inject summary" waits for the thread's own summary turn. Generous:
 *  the thread's cache is warm and the reply is short, but a long aside on a slow
 *  host still has to be READ before it can be summarized. */
const DIGEST_TIMEOUT_MS = 90_000;

/** The turn-end event fires BEFORE the transcript flush lands, and it fires for
 *  ANY turn on that session, so the summary is found by polling until the deadline
 *  rather than by trusting the first read after the first result. Measured on a
 *  live session: that first read returned the PREVIOUS answer, which is exactly
 *  the "confident wrong answer" failure — the wrong text in the main chat. */
const DIGEST_READ_INTERVAL_MS = 800;

/** Widened to string keys: a mode id that is enabled but not in the registry must
 *  still render (its raw id), never crash the pill. Same read SessionPanel does. */
const MODE_LABELS: Record<string, string> = SESSION_MODE_LABELS;

/**
 * The drawer renders INSIDE SessionPanel's providers, which are bound to the
 * PARENT session — so a pin/rewind button on a THREAD row would act on the
 * parent's transcript. Neutralise all three for the thread body: a side thread
 * has no pins, no rewind and no plan of its own.
 */
const NO_REWIND: SessionRewindApi = { available: false, request: () => {} };
// A side thread has no session record of its own to PATCH, so pinning is off here
// — `canPinQuote: false` is what keeps the selection pill from offering it.
const NO_PINS: SessionPinsApi = {
  pins: [], isPinned: () => false, toggle: () => {}, pinQuote: () => {}, unpin: () => {},
  canPinQuote: false,
};

/** Live dot for one thread session — its own subscription, so a chip updates
 *  without re-rendering the whole drawer. */
function ThreadStatusDot({ threadSessionId }: { threadSessionId: string }) {
  const status = useSessionStatus(threadSessionId || null);
  const ps = status?.process_status as ProcessStatus | undefined;
  const color = ps ? PROCESS_COLORS[ps] : 'var(--fg-muted)';
  const label = ps ? PROCESS_LABELS[ps] : 'Starting…';
  return (
    <span
      className={`side-thread-dot${ps === 'running' ? ' is-running' : ''}`}
      style={{ background: color }}
      title={label}
    />
  );
}

/** The drawer keeps its own crash (its render, its hooks, the thread it shows): a small
 *  error with Retry where btw sits, and the main composer and conversation stay. */
export function SideQuestionDrawer(props: SideQuestionDrawerProps) {
  return (
    <RegionErrorBoundary region="side-threads" compact ids={{ sessionId: props.sessionId }}>
      <SideQuestionDrawerBody {...props} />
    </RegionErrorBoundary>
  );
}

function SideQuestionDrawerBody({
  sessionId, engine, cwd, host, parentMode,
  parentModel, parentEffort, parentOutputMode, onInjectToComposer, sheetAt,
}: SideQuestionDrawerProps) {
  const instanceId = useId();
  const getState = useCallback(() => getSideThreadsState(sessionId), [sessionId]);
  const state = useSyncExternalStore(subscribeSideThreads, getState, getState);
  // "This engine can't start side chats": its × hides the line while this drawer is open.
  const forkLine = useLineClose(state.forkUnsupported ? 'unsupported' : null);
  const openInstance = useSyncExternalStore(
    subscribeSideThreads, getOpenDrawerInstance, getOpenDrawerInstance,
  );
  const expanded = openInstance === instanceId;

  const [legacyOpen, setLegacyOpen] = useState(false);
  // The Archived list is collapsed by default — it is a shelf, not part of the
  // working row. Opened automatically when the thread you are viewing lives there.
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [injecting, setInjecting] = useState(false);
  // 'digest' while the thread is writing its own summary — the button says so, and
  // both inject actions stay disabled so a second click can't start a second turn.
  const [digesting, setDigesting] = useState(false);
  const confirmDialog = useConfirm();
  const rootRef = useRef<HTMLDivElement>(null);
  // Focus lands here after a chip is filed: the button the user just pressed
  // unmounts, and browsers drop focus to <body>, which strands keyboard users
  // outside the drawer with no signal that the thread was filed, not deleted.
  const archivedToggleRef = useRef<HTMLButtonElement>(null);
  // The ACTIVE thread's own record — the subject every composer control acts on
  // (permission mode, output mode, model/effort, note). Null while no thread is
  // active or its read is still in flight, in which case the controls fall back to
  // "follow the parent", which is exactly what the fork will do.
  const [threadRecord, setThreadRecord] = useState<SessionRecord | null>(null);
  // Values picked BEFORE a thread exists. They ride the create request, so the
  // very first answer already obeys them (a post-create PATCH would land after
  // the question was asked).
  const [newThreadMode, setNewThreadMode] = useState<SessionMode | null>(null);
  const [newOutputMode, setNewOutputMode] = useState<SessionOutputMode | undefined>(undefined);
  const [newModel, setNewModel] = useState<string | undefined>(undefined);
  const [newEffort, setNewEffort] = useState<SessionEffort | undefined>(undefined);
  const enabledModes = useEnabledModes();
  // Everything a control has already applied to a thread, per THREAD SESSION ID.
  // A pick made while that thread's record read is still in flight would be
  // silently undone when the (pre-pick) read resolves — nothing re-reads
  // afterwards, so the pill would show the old value forever. (What is picked
  // for a thread that does not exist yet is not kept here: it rides its create.)
  // Keyed by sid so one thread's pick can NEVER be replayed onto another.
  const localPatchRef = useRef<Record<string, Partial<SessionRecord>>>({});
  // Follow-ups go straight to the THREAD session id — the same RPC the main
  // composer uses, just a different sid. Passing null keeps the hook from
  // rehydrating a disk queue we don't render.
  const {
    send, stopTurn, optimisticMsgs, clearOptimistic,
    handleMessagesDelivered, handleBatchCompleted, handleBatchFailed,
  } = useSessionSend(null);

  const activeThread = useMemo(
    () => findSideThread(state, state.activeThreadId),
    [state],
  );
  // Filed threads are out of the chip row but never out of reach.
  const liveThreads = useMemo(() => activeSideThreads(state), [state]);
  const archivedThreads = useMemo(() => archivedSideThreads(state), [state]);
  const badgeCount = sideThreadsBadgeCount(state);
  const disabled = !sessionId;

  // ONE send hook serves EVERY thread (keyed on null), so optimistic bubbles
  // from thread A must not follow the user into thread B — drop them on switch
  // (the switched-away thread's echo lands in its transcript regardless).
  const activeThreadSid = activeThread?.threadSessionId ?? null;
  useEffect(() => { clearOptimistic(); }, [activeThreadSid, clearOptimistic]);
  // The question that started the thread, until its CLI has written it (launch-prompts.ts).
  const launchBubble = useLaunchBubble(activeThreadSid);
  const threadBubbles = useMemo(() => (launchBubble.length > 0 ? [...launchBubble, ...optimisticMsgs] : optimisticMsgs), [launchBubble, optimisticMsgs]);
  // Switching threads abandons any summary still being written: its text belongs to
  // the thread the user left, and prefilling the composer with it now would overwrite
  // whatever they typed after moving on.
  useEffect(() => { digestRunRef.current += 1; }, [activeThreadSid]);
  // Viewing a filed thread (a refresh, or another tab set it active) must not leave
  // the shelf collapsed with nothing on screen explaining where the thread came from.
  useEffect(() => {
    if (activeThread?.archivedAt) setArchivedOpen(true);
  }, [activeThread?.archivedAt]);

  // The active thread's OWN record, read once per thread (a pending row has no
  // session id yet, so there is nothing to read and the controls follow the parent).
  useEffect(() => {
    // Cleared UNCONDITIONALLY, before the read: holding the PREVIOUS thread's
    // record while this one loads is how one thread's note ended up being saved
    // onto another (the note editor seeds itself from whatever record is present).
    setThreadRecord(null);
    if (!activeThreadSid) return;
    let alive = true;
    fetchSession(activeThreadSid).then((rec) => {
      if (!alive || !rec) return;
      // Local picks win over a read that was issued before them.
      setThreadRecord({ ...rec, ...localPatchRef.current[activeThreadSid] });
    }).catch((err) => {
      log.warn('sideThreads', 'thread record read failed', {
        sessionId: activeThreadSid, error: err instanceof Error ? err.message : String(err),
      });
    });
    return () => { alive = false; };
  }, [activeThreadSid]);

  /** Optimistic patch of the active thread's record — every control's local apply
   *  and its revert both come through here. */
  const patchThreadRecord = useCallback((patch: Partial<SessionRecord>) => {
    if (activeThreadSid) {
      localPatchRef.current[activeThreadSid] = {
        ...localPatchRef.current[activeThreadSid], ...patch,
      };
    }
    // While the read is in flight there is no record to merge into — the ledger
    // above is what carries the pick, and the read applies it on arrival.
    setThreadRecord((prev) => (prev ? { ...prev, ...patch } : prev));
  }, [activeThreadSid]);

  // Session note — the same control the main composer has, on the THREAD. Before a
  // thread exists there is nothing to annotate, so the pill is simply absent (an
  // empty sid is never written: the pill/bar only render with a live thread).
  const noteState = useSessionNote(activeThreadSid ?? '', threadRecord?.human_note);
  // A side thread is a FORK, so it always runs the parent's engine — the model
  // pill and its picker read the same capability view as the main composer.
  const engineUi = engineCaps(engine, useEngineCatalog());
  const [notesOpen, setNotesOpen] = useState(false);
  useEffect(() => { setNotesOpen(false); }, [activeThreadSid]);

  // Mid-turn state of the ACTIVE thread only — the composer's stop button and
  // queue wording come from it. Per-chip dots keep their own subscriptions.
  const activeThreadStatus = useSessionStatus(activeThreadSid || null);
  const threadStreaming = activeThreadStatus?.process_status === 'running';

  const closeDrawer = useCallback(() => { setOpenDrawerInstance(null); }, []);

  // Full screen as the same pop-up sheet the session panel opens into (2026-11-05,
  // the user: "can also full screen like the outside"): the tab's one full-screen
  // state, kept across a reload as a place inside the panel's own.
  const fullscreenPlace = sheetAt && sessionId ? `side-threads|${sheetAt}` : undefined;
  // `drawn`: the sheet is the open drawer, which a kept full screen opens a render after it starts.
  const { isFullscreen, enterFullscreen, exitFullscreen, fullscreenClass, FullscreenBackdrop } = useFullscreen({ keepAcrossRoutes: true, place: fullscreenPlace, drawn: expanded });
  // Full screen hides the sheet this one opened over (fullscreen-tab.css): the popover says on that
  // sheet that it is over it, ahead of the re-check below.
  // As the tab's full screen stands today no sheet is left around this one when it is drawn: the
  // tab has one full screen (hooks/fullscreen-owner.ts claimFullscreen, whatever was full screen
  // before drops), and this sheet and its session panel both take that one. In the commit that
  // hands full screen from the panel to this sheet the mark is written and taken back: the popover
  // is inside the panel, so the mark's effect runs before the panel's own class is changed (React
  // runs a descendant's insertion effects before it changes an ancestor's element), finds the
  // panel still a sheet and marks it, and the watch of the panel's class takes the mark off a
  // microtask later, before a frame. The rule needs the class too, so nothing is drawn for it.
  // The call stays for what the rule said before it read a mark,
  // `:has(.side-question-popover.open-walnut-fullscreen)` on a sheet, which matched as little: a
  // sheet that keeps a flag of its own around a session panel would be hidden by either.
  const popoverRef = useRef<HTMLDivElement>(null);
  useSheetMark(popoverRef, UNDER_SHEET_ATTR, expanded && fullscreenClass !== '');
  // Full screen hides the rest of the composer row (globals.css): marks painted there re-check.
  useHidesHighlights(isFullscreen && expanded);
  // Closing the drawer ends its full screen; a full screen that comes back with no
  // drawer open (a reload, a return to the page) opens it.
  const wasExpandedRef = useRef(expanded);
  useEffect(() => {
    const was = wasExpandedRef.current;
    wasExpandedRef.current = expanded;
    if (!isFullscreen || expanded) return;
    if (was) exitFullscreen();
    else setOpenDrawerInstance(instanceId);
  }, [expanded, isFullscreen, exitFullscreen, instanceId]);

  const toggleDrawer = useCallback(() => {
    setOpenDrawerInstance(expanded ? null : instanceId);
  }, [expanded, instanceId]);

  // Opening the drawer = refresh the list AND prewarm a standby fork, so the
  // first ask doesn't pay for the spawn. Prewarm is fire-and-forget by contract.
  useEffect(() => {
    if (!expanded || !sessionId) return;
    void refreshSideThreads(sessionId);
    prewarmSideThread(sessionId);
  }, [expanded, sessionId]);

  // The bare input this composer replaced had autoFocus; ChatInput has no such
  // prop, so put the caret in the box by hand. Safe to steal focus: the drawer
  // only opens because the user clicked the pill.
  useEffect(() => {
    if (!expanded) return;
    const raf = requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector<HTMLTextAreaElement>('.side-question-composer textarea')
        ?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [expanded]);

  // Turn-end signal for the digest poll. `session:result` is the honest end-of-turn
  // event (process_status can flap mid-turn) and the drawer already receives it, but
  // it says "a turn ended", NOT "your turn ended" — a queued follow-up or a self-wake
  // fires it too. So it only WAKES the poll early; whether the summary has landed is
  // decided by reading the transcript (see readSideThreadDigest).
  const digestWaiterRef = useRef<{ sid: string; done: () => void } | null>(null);
  useEvent('session:result', useCallback((data: unknown) => {
    const waiter = digestWaiterRef.current;
    if (!waiter) return;
    if ((data as { sessionId?: string })?.sessionId !== waiter.sid) return;
    digestWaiterRef.current = null;
    waiter.done();
  }, []));
  // Bumped whenever the drawer moves on (thread switch, unmount): a digest in flight
  // must not prefill the composer for a thread the user has left.
  const digestRunRef = useRef(0);
  useEffect(() => () => { digestRunRef.current += 1; }, []);

  // The thread's real title is generated in the background (fast model, off the
  // thread's own FIFO), so it lands a second or two after the chip appears.
  useEvent('session:side-thread-renamed', useCallback((data: unknown) => {
    const d = data as { sessionId?: string; threadId?: string; title?: string };
    if (!sessionId || d?.sessionId !== sessionId || !d.threadId || !d.title) return;
    applySideThreadTitle(sessionId, d.threadId, d.title);
  }, [sessionId]));

  // Legacy one-shot entries can still arrive from another tab/route.
  useEvent('session:side-question-done', useCallback((data: unknown) => {
    const d = data as { sessionId?: string; id?: string };
    if (!sessionId || d?.sessionId !== sessionId) return;
    updateLegacySideQuestions(sessionId, (legacy) => (
      legacy.some((q) => q.id === d.id) ? legacy : [...legacy, data as SideQuestion]
    ));
  }, [sessionId]));

  // Close on outside-click / Escape (only the open instance reacts).
  //
  // The composer's own overlays (command palette, "@" mention palette, recents
  // popup, the "+" menu) all render INLINE inside ChatInput's DOM, so they are
  // already inside `rootRef` and the mousedown test covers them. Escape is the
  // one that needs care: a palette answers Escape by closing itself and calling
  // preventDefault, so respecting `defaultPrevented` here is what keeps one
  // Escape from also tearing the whole drawer down.
  useEffect(() => {
    if (!expanded) return;
    const onDoc = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!rootRef.current || !target || rootRef.current.contains(target)) return;
      // The visible trigger lives beside the mounted control, in the same composer.
      if (target.closest('.composer-direct-control[data-add-control="btw"]')
        && target.closest('.chat-input-box') === rootRef.current.closest('.chat-input-box')) return;
      // Popups the thread body opens (Bash output, plan, quote pins) portal to
      // document.body: a click inside them must not read as "outside".
      if (target.closest?.(`.plan-popup-overlay, .quote-pin-popover, .chat-plus-more-flyout[data-composer-scope="side-question"], .permission-mode-menu[data-composer-scope="side-question"], ${SELECTION_BAR_LAYERS}`)) return;
      // Full screen: the backdrop click leaves full screen only (useFullscreen), as the panel's does.
      if (isFullscreen && target.closest?.('.open-walnut-fullscreen-backdrop')) return;
      closeDrawer();
    };
    const onKey = (e: KeyboardEvent) => {
      // Full screen: Escape leaves it first (useFullscreen), the next one closes the drawer.
      if (e.key === 'Escape' && !e.defaultPrevented && !isFullscreen && !hasActiveModalOverlay()) closeDrawer();
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [expanded, closeDrawer, isFullscreen]);

  // ChatInput's contract: resolve false and it puts the text (and images) back in
  // the box. That is the whole failure story here — a failed create rolls its
  // optimistic row away, so nothing else is holding the user's words.
  const submit = useCallback(async (text: string, images?: ImageAttachment[]): Promise<boolean> => {
    const question = text.trim();
    if (!question || !sessionId) return false;
    // A filed thread's process was retired, so a follow-up would cold-resume a fork
    // the user had deliberately put away — invisible in every session list, and past
    // the reach of the thread reapers. The composer is disabled, but a disabled prop
    // is not a guarantee (another tab files the thread while this one holds focus).
    if (isSideThreadReadOnly(activeThread)) {
      log.info('sideThreads', 'follow-up refused — thread is filed/archived', {
        sessionId, threadId: activeThread?.id,
      });
      return false;
    }
    if (activeThread?.threadSessionId) {
      log.info('sideThreads', 'follow-up', {
        sessionId, threadId: activeThread.id, threadSessionId: activeThread.threadSessionId,
      });
      return send(activeThread.threadSessionId, question, images);
    }
    // Model / effort / output mode / mode ride the REQUEST: they shape the spawn argv and
    // the first message, so a post-create PATCH would arrive after the question was
    // already asked on the inherited settings. A mode set that way was worse than late:
    // it reached a CLI that was not up yet, the start's own record of its mode replaced
    // it, and the thread ran in its parent's mode for every turn under a pill that
    // showed the pick (2026-12-25). A mode picked in the pill is sent as picked, the
    // parent's own included: the thread then starts in a mode its start names.
    const created = await createSideThreadOptimistic(sessionId, question, {
      ...(images ? { images } : {}),
      ...(newModel ? { model: newModel } : {}),
      ...(newEffort ? { effort: newEffort } : {}),
      ...(newOutputMode ? { outputMode: newOutputMode } : {}),
      ...(newThreadMode ? { mode: newThreadMode } : {}),
    });
    if (!created) return false;
    setNewThreadMode(null);
    setNewOutputMode(undefined);
    setNewModel(undefined);
    setNewEffort(undefined);
    return true;
  }, [
    sessionId, activeThread, send,
    newThreadMode, newOutputMode, newModel, newEffort,
  ]);

  const startNewThread = useCallback(() => {
    setActiveSideThread(sessionId, null);
    clearSideThreadsError(sessionId);
    prewarmSideThread(sessionId);
  }, [sessionId]);

  /** File a thread away, then hand focus to the shelf it went into. */
  const fileThread = useCallback(async (threadId: string) => {
    await setSideThreadArchivedOptimistic(sessionId, threadId, true);
    archivedToggleRef.current?.focus();
  }, [sessionId]);

  /**
   * The one irreversible action in the drawer, so it asks first. It sits two pixels
   * from Restore on an 18px target, and the whole point of this feature is that a
   * tidy-up click can't destroy the only place a decision was reasoned out.
   */
  const purgeThread = useCallback(async (thread: SideThread) => {
    const ok = await confirmDialog({
      title: `Delete "${sideThreadLabel(thread)}" permanently?`,
      message: 'Its conversation goes away for good. Leaving it in Archived costs nothing.',
      confirmLabel: 'Delete permanently',
      danger: true,
    });
    if (!ok) return;
    await deleteSideThreadOptimistic(sessionId, thread.id);
  }, [sessionId, confirmDialog]);

  // ── Mode pill ──────────────────────────────────────────────────────────────
  // One control, two subjects: with a thread active it switches THAT session's
  // permission mode; before one exists it picks the mode the next thread will be
  // created in. Same cycle as the main composer's pill (useEnabledModes).
  // A thread's mode is read where the main composer's pill reads it, the shared session store
  // (stores/session-status-store.ts): a pick shows at once as its pending mode and gives way to the
  // server's next word on the session. So a pick the thread's CLI did not take, which the server
  // puts back, shows here too (2026-12-25: the pill kept a private copy of the pick and showed
  // Plan for a thread that ran in Default, also after a close and reopen).
  const threadSettings = useSessionSettings(activeThreadSid);
  const threadMode = activeThreadStatus?.mode ?? threadSettings?.mode ?? threadRecord?.mode;
  const pillMode = ((activeThreadSid ? threadMode : newThreadMode)
    ?? parentMode ?? 'default') as SessionMode;
  const nextPillMode = enabledModes[
    (enabledModes.indexOf(pillMode) + 1) % enabledModes.length
  ] ?? pillMode;

  const pickMode = useCallback((next: SessionMode) => {
    if (!activeThreadSid) { setNewThreadMode(next); return; }
    const sid = activeThreadSid;
    applySessionSettings(sid, { mode: next });
    updateSession(sid, { mode: next }).catch((err) => {
      clearSessionSettings(sid, ['mode']);
      log.warn('sideThreads', 'mode change failed', {
        sessionId: sid, mode: next,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, [activeThreadSid]);
  const cycleMode = useCallback(() => pickMode(nextPillMode), [pickMode, nextPillMode]);

  // Inject: flatten the thread's Q&A (TEXT parts only — no tool blocks, no
  // thinking) into the main composer through SessionPanel's prefill driver.
  const injectToComposer = useCallback(async (thread: SideThread) => {
    if (!onInjectToComposer || !thread.threadSessionId) return;
    setInjecting(true);
    try {
      const res = await fetchSessionHistory(thread.threadSessionId, { tail: INJECT_TAIL });
      // A fork's transcript EMBEDS the parent conversation (the CLI copies the
      // resumed prefix); the server marks where the aside starts. Inject only
      // the aside — pasting the parent's own conversation back at itself is
      // the opposite of the feature.
      const all = res.messages ?? [];
      const asideOnly = res.forkBoundaryIndex != null && res.forkBoundaryIndex > 0
        ? all.slice(res.forkBoundaryIndex)
        : all;
      const text = formatSideThreadForComposer(sideThreadLabel(thread), asideOnly);
      onInjectToComposer(text);
      log.info('sideThreads', 'injected into composer', {
        sessionId, threadId: thread.id, chars: text.length,
      });
      closeDrawer();
    } catch (err) {
      log.warn('sideThreads', 'inject failed', {
        sessionId, threadId: thread.id,
        error: err instanceof Error ? err.message : String(err),
      });
      // Surface it — a silently empty composer reads as a dead button.
      setSideThreadsError(sessionId, 'Could not load this side chat, so nothing was added to the message box');
    } finally {
      setInjecting(false);
    }
  }, [onInjectToComposer, sessionId, closeDrawer]);

  /**
   * Inject a SUMMARY instead of the whole aside. The thread writes it itself: it
   * already holds the aside in context, so this is one small incremental turn, and
   * the summary stays visible in the drawer (the request line is hidden server-side)
   * so the user can read it, re-run it, or fall back to the full inject.
   *
   * The composer is prefilled only AFTER the turn ends — a half-streamed summary in
   * the main composer would be worse than no summary at all.
   */
  const injectDigest = useCallback(async (thread: SideThread) => {
    const sid = thread.threadSessionId;
    if (!onInjectToComposer || !sid || !sessionId) return;
    const run = digestRunRef.current + 1;
    digestRunRef.current = run;
    setDigesting(true);
    clearSideThreadsError(sessionId);
    try {
      // Which assistant message is newest BEFORE the request. Everything below is
      // about not confusing it with the summary.
      const readLast = async (): Promise<{ id?: string; text?: string }> => {
        const res = await fetchSessionHistory(sid, { tail: 4 });
        const last = [...(res.messages ?? [])].reverse()
          .find((m) => m.role === 'assistant' && (m.text ?? '').trim());
        return { id: last?.msgId, text: last?.text?.trim() };
      };
      const before = await readLast().catch(() => ({}));
      // The server tells us the first line it demanded of the reply; the drawer
      // accepts nothing else as the summary.
      const { replyMarker } = await requestSideThreadDigest(sessionId, thread.id);
      const outcome = await readSideThreadDigest(replyMarker, before, {
        readLast,
        // Wake on this session's next turn-end, or on the poll interval, whichever
        // comes first — a missed event must never stall the poll.
        waitTick: () => new Promise((resolve) => {
          digestWaiterRef.current = { sid, done: () => resolve(undefined) };
          setTimeout(() => resolve(undefined), DIGEST_READ_INTERVAL_MS);
        }),
        timeoutMs: DIGEST_TIMEOUT_MS,
        cancelled: () => digestRunRef.current !== run,
      });
      digestWaiterRef.current = null;
      // The user moved on (switched threads, closed the panel). Say nothing and
      // touch nothing: prefilling now would overwrite whatever they are doing.
      if (outcome.ok === false && outcome.reason === 'cancelled') return;
      if (outcome.ok === false) {
        setSideThreadsError(sessionId, 'No summary came back. Use Inject full instead');
        return;
      }
      onInjectToComposer(formatSideThreadDigestForComposer(
        sideThreadLabel(thread), outcome.summary,
      ));
      log.info('sideThreads', 'injected summary into composer', {
        sessionId, threadId: thread.id, threadSessionId: sid, chars: outcome.summary.length,
      });
      closeDrawer();
    } catch (err) {
      digestWaiterRef.current = null;
      log.warn('sideThreads', 'digest failed', {
        sessionId, threadId: thread.id,
        error: err instanceof Error ? err.message : String(err),
      });
      // Prefer the server's own words: its 409s say exactly why this thread can't
      // summarize itself (promoted, reaped, waiting on a permission prompt) and a
      // generic "could not summarize" would hide all of it.
      const detail = err instanceof ApiError
        ? (err.body as { error?: string } | undefined)?.error
        : undefined;
      setSideThreadsError(
        sessionId,
        detail || 'Could not summarize this side chat. Use Inject full instead',
      );
    } finally {
      // ALWAYS clear it. Guarding this on "still the current run" left the button
      // stuck on "✦ Summarizing…" forever after the user switched threads (the
      // switch is what abandons the run, so the guard was false exactly then).
      setDigesting(false);
    }
  }, [onInjectToComposer, sessionId, closeDrawer]);

  const promoteLegacy = useCallback(async (id: string) => {
    if (!sessionId) return;
    updateLegacySideQuestions(sessionId, (legacy) => legacy.map(
      (q) => (q.id === id ? { ...q, promotedTaskId: PENDING_PROMOTE } : q),
    ));
    try {
      const { taskId, parentTaskId } = await promoteSideQuestion(sessionId, id);
      updateLegacySideQuestions(sessionId, (legacy) => legacy.map(
        (q) => (q.id === id ? { ...q, promotedTaskId: taskId, promotedAsSubtask: !!parentTaskId } : q),
      ));
    } catch (err) {
      updateLegacySideQuestions(sessionId, (legacy) => legacy.map(
        (q) => (q.id === id && q.promotedTaskId === PENDING_PROMOTE
          ? { ...q, promotedTaskId: undefined } : q),
      ));
      log.warn('sideThreads', 'legacy promote failed', {
        sessionId, id, error: err instanceof Error ? err.message : String(err),
      });
    }
  }, [sessionId]);

  const activeIsPending = !!activeThread && activeThread.id.startsWith(PENDING_THREAD_PREFIX);

  return (
    <div className="side-question-root" ref={rootRef}>
      {/* Pill trigger — sits inline like the mode pill, NOT a full-width bar. */}
      <button
        className={`btn btn-sm btn-ghost side-question-pill${expanded ? ' is-open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={expanded}
        onClick={toggleDrawer}
        // Hovering the pill is the earliest honest signal that an ask is coming —
        // spend it on the fork spawn (throttled + fire-and-forget in the store).
        onMouseEnter={() => { if (sessionId) prewarmSideThread(sessionId); }}
        disabled={disabled}
        title={disabled
          ? 'Available once the session has started'
          : SIDE_CHAT_TITLE}
      >
        <span>{SIDE_CHAT_LABEL}</span>
        {badgeCount > 0 && <span className="badge badge-count side-question-count">{badgeCount}</span>}
      </button>

      {expanded && FullscreenBackdrop}
      {expanded && (
        <div
          ref={popoverRef}
          className={`side-question-popover side-question-popover--threads wn-overlay${fullscreenClass}`}
          // The popover lives INSIDE the main composer's controls row, so a file
          // dropped on the drawer's composer would keep bubbling and attach to the
          // MAIN composer as well. The inner ChatInput has already handled it here.
          onDragOver={(e) => e.stopPropagation()}
          onDragLeave={(e) => e.stopPropagation()}
          onDrop={(e) => e.stopPropagation()}
        >
          <div className="side-question-popover-header" data-fit-header="">
            <span className="side-question-popover-title" data-fit-title="">Side chats</span>
            <span className="side-question-popover-hint" data-fit-sub="">the main session never sees these</span>
            <button
              type="button"
              className="btn btn-icon btn-sm task-action-btn side-question-fullscreen"
              onClick={isFullscreen ? exitFullscreen : enterFullscreen}
              disabled={!fullscreenPlace}
              title={isFullscreen ? 'Collapse back' : 'Expand to full screen'}
              aria-label={isFullscreen ? 'Collapse side chats' : 'Expand side chats to full screen'}
              aria-pressed={isFullscreen}
            >
              {isFullscreen ? ICON_COLLAPSE : ICON_EXPAND}
            </button>
          </div>

          {/* Thread chips — one per LIVE thread, plus "+ New". Filed ones move to
              the Archived shelf below, which is why the × is an archive and not a
              delete: an aside is often the only place a decision was reasoned out.
              With no side chat yet there is no row: asking below is the one next step
              (2026-11-22 UI audit: "+ New" beside the empty state said it twice). */}
          {(liveThreads.length > 0 || archivedThreads.length > 0) && (
          <div className="side-thread-chips">
            {liveThreads.map((t) => {
              const isActive = t.id === state.activeThreadId;
              const pending = t.id.startsWith(PENDING_THREAD_PREFIX);
              return (
                <span key={t.id} className="side-thread-chip-wrap">
                  <Chip
                    className="side-thread-chip"
                    pressed={isActive}
                    onClick={() => setActiveSideThread(sessionId, t.id)}
                    leading={pending
                      ? <span className="wn-spinner wn-spinner-sm" />
                      : <ThreadStatusDot threadSessionId={t.threadSessionId} />}
                    trailing={t.promotedTaskId && (
                      <span
                        className="side-thread-chip-badge"
                        title={t.promotedTaskId === PENDING_PROMOTE ? 'Creating task…' : 'Task created'}
                      >
                        <span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span> task
                      </span>
                    )}
                  >
                    {sideThreadLabel(t)}
                  </Chip>
                  {/* Not rendered for a pending row: there is no server-side thread to
                      file yet, and the id would be the optimistic one. */}
                  {!pending && (
                    <button
                      className="side-thread-chip-archive"
                      onClick={() => void fileThread(t.id)}
                      title="Archive this side chat (kept, and restorable)"
                      aria-label={`Archive side chat: ${sideThreadLabel(t)}`}
                    >{ICON_CROSS}</button>
                  )}
                </span>
              );
            })}
            <Chip
              className="side-thread-chip side-thread-chip-new"
              pressed={state.activeThreadId === null}
              onClick={startNewThread}
              title="Start a new side chat"
            >
              {ICON_PLUS}New
            </Chip>
            {archivedThreads.length > 0 && (
              <DisclosureButton
                ref={archivedToggleRef}
                className="side-thread-chip-archived-toggle"
                onClick={() => setArchivedOpen((v) => !v)}
                title="Side chats you archived: still readable, and restorable"
                expanded={archivedOpen}
                aria-controls={`${instanceId}-archived-shelf`}
              >
                {`Archived (${archivedThreads.length})`}
              </DisclosureButton>
            )}
          </div>
          )}

          {archivedOpen && archivedThreads.length > 0 && (
            <ChipGroup className="side-thread-archived" id={`${instanceId}-archived-shelf`}>
              {archivedThreads.map((t) => (
                <span
                  key={t.id}
                  className={`side-thread-chip-wrap${t.id === state.activeThreadId ? ' is-active' : ''}`}
                >
                  <Chip
                    className="side-thread-chip is-archived is-muted"
                    pressed={t.id === state.activeThreadId}
                    onClick={() => setActiveSideThread(sessionId, t.id)}
                    title={`${sideThreadLabel(t)}: open it (read-only until restored)`}
                    trailing={t.promotedTaskId && <span className="side-thread-chip-badge" title="Task created"><span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span> task</span>}
                  >
                    {sideThreadLabel(t)}
                  </Chip>
                  <button
                    className="side-thread-chip-archive wn-text-icon"
                    onClick={() => void setSideThreadArchivedOptimistic(sessionId, t.id, false)}
                    title="Restore this side chat (it picks up again on your next follow-up)"
                    aria-label={`Restore side chat: ${sideThreadLabel(t)}`}
                  >{ICON_UNDO}</button>
                  <button
                    className="side-thread-chip-archive side-thread-chip-purge"
                    onClick={() => void purgeThread(t)}
                    title="Delete permanently. This cannot be undone"
                    aria-label={`Delete side chat permanently: ${sideThreadLabel(t)}`}
                  >
                    {ICON_TRASH}
                  </button>
                </span>
              ))}
            </ChipGroup>
          )}

          {/* Active thread conversation — the ONLY mounted SessionChatHistory. */}
          {activeThread && activeThread.threadSessionId && !activeIsPending ? (
            <div className="side-thread-body">
              <SessionRewindContext.Provider value={NO_REWIND}>
                <SessionPinsContext.Provider value={NO_PINS}>
                  {/* The drawer sits inside the PARENT session's threads provider.
                      Left connected, this timeline would read the parent's anchors,
                      publish its own tree over the parent's, and in tree mode filter
                      itself by the parent's current thread (writing that key back). */}
                  <SessionThreadsContext.Provider value={NO_THREADS}>
                  <PlanContentContext.Provider value={null}>
                    <SessionChatHistory
                      key={activeThread.threadSessionId}
                      sessionId={activeThread.threadSessionId}
                      engine={engine}
                      sessionCwd={cwd}
                      sessionHost={host}
                      optimisticMessages={threadBubbles}
                      onMessagesDelivered={handleMessagesDelivered}
                      onBatchCompleted={handleBatchCompleted}
                      onBatchFailed={handleBatchFailed}
                    />
                  </PlanContentContext.Provider>
                  </SessionThreadsContext.Provider>
                </SessionPinsContext.Provider>
              </SessionRewindContext.Provider>
            </div>
          ) : activeIsPending ? (
            <LoadingState size="section" title="Starting a side chat…" />
          ) : (
            // "pick a thread above" has to be true: with every thread filed, the
            // chip row is empty and the only pickable threads are in the shelf.
            liveThreads.length === 0 && archivedThreads.length === 0
              ? <EmptyState size="section" testId="side-question-empty" title="No side chats yet"
                  hint="Ask something below: a side chat sees this session, but its answers never enter the main chat." />
              : <EmptyState size="section" testId="side-question-empty" title="New side chat"
                  hint={liveThreads.length === 0 ? 'Ask below, or reopen one from Archived above.' : 'Ask below, or pick one above to follow up.'} />
          )}

          {/* Per-thread actions — only meaningful with a real (confirmed) thread. */}
          {activeThread && !activeIsPending && (
            <div className="side-thread-actions">
              {/* Two ways in, because the right one depends on the aside's LENGTH:
                  the full Q&A when it is short and every word matters, a summary
                  when it is ten turns of debugging the main session would have to
                  re-read. The summary is written by the thread itself. */}
              <button
                aria-busy={injecting ? true : undefined}
                className="btn btn-sm"
                onClick={() => void injectToComposer(activeThread)}
                disabled={injecting || digesting || !onInjectToComposer}
                title="Copy this side chat's whole Q&A into the main message box"
              >
                <ArrowUpRightIcon size={12} /> {injecting ? 'Injecting…' : 'Inject full'}
              </button>
              {/* Refuses to run MID-TURN. Measured why: clicking while the thread was
                  still answering caught that turn's end event, read the answer as
                  if it were the summary, and injected the wrong text — a confident
                  wrong answer, the worst outcome for a paste-into-chat action. */}
              <button
                className="btn btn-sm"
                onClick={() => void injectDigest(activeThread)}
                disabled={injecting || digesting || !onInjectToComposer || activeIsPending
                  || threadStreaming || isSideThreadReadOnly(activeThread) || !!activeThread.promotedTaskId}
                title={threadStreaming
                  ? 'Wait for this side chat to finish answering, then summarize'
                  : isSideThreadReadOnly(activeThread)
                    ? 'This side chat has ended. Use Inject full instead'
                    : activeThread.promotedTaskId
                      ? 'This side chat is a task now. Use Inject full instead'
                      : 'Ask this side chat to summarize itself, then put the summary in the main message box'}
              >
                {digesting ? '✦ Summarizing…' : '✦ Inject summary'}
              </button>
              {activeThread.promotedTaskId === PENDING_PROMOTE ? (
                <span className="side-question-promoted"><span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span> creating…</span>
              ) : activeThread.promotedTaskId ? (
                <span className="side-question-promoted">
                  <span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span> {activeThread.promotedGroupId ? 'task created in folder' : 'task created'}
                </span>
              ) : (
                <button
                  className="btn btn-sm"
                  onClick={() => void promoteSideThreadOptimistic(sessionId, activeThread.id)}
                >
                  <span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_RIGHT}</span> Promote to task
                </button>
              )}
              {/* The default "done with this" action ARCHIVES; permanent delete lives
                  in the Archived shelf, one deliberate step further away. On a thread
                  you already filed, the same slot is the way back — offering "Archive"
                  there would be a no-op button on the one screen it can't apply to. */}
              {activeThread.archivedAt ? (
                <button
                  className="btn btn-sm side-thread-archive-action side-thread-restore"
                  onClick={() => void setSideThreadArchivedOptimistic(sessionId, activeThread.id, false)}
                  title="Restore this side chat so you can follow up again"
                  aria-label="Restore this side chat"
                >
                  <span className="wn-text-icon" aria-hidden="true">{ICON_UNDO}</span> Restore
                </button>
              ) : (
                <button
                  className="btn btn-sm side-thread-archive-action side-thread-delete"
                  onClick={() => void setSideThreadArchivedOptimistic(sessionId, activeThread.id, true)}
                  title="Archive this side chat: kept and restorable, out of the row above"
                  aria-label="Archive this side chat"
                >
                  <span className="wn-text-icon" aria-hidden="true"><ThreadArchiveIcon /></span> Archive
                </button>
              )}
            </div>
          )}

          {forkLine.shown && (
            <div className="side-question-notice">
              This engine can&apos;t start side chats
              <NoticeClose onClose={forkLine.close} label="Hide this line" testId="side-question-notice-close" className="side-question-notice-close" />
            </div>
          )}
          {state.error && <div className="side-question-error">{state.error}</div>}

          {/* One composer: new thread when nothing is active, follow-up otherwise.
              An ARCHIVED thread's session is gone — its transcript is history
              only, so the follow-up input locks rather than silently failing. */}
          <div className="side-question-composer">
            <label className="side-question-composer-label">
              {activeThread
                ? (isSideThreadReadOnly(activeThread)
                  ? `Archived · ${sideThreadLabel(activeThread)}: read only${activeThread.archivedAt ? ' (restore it to follow up)' : ''}`
                  : `Follow up · ${sideThreadLabel(activeThread)}`)
                : 'New side chat'}
            </label>
            <ChatInput
              onSend={(text, images) => submit(text, images)}
              noteSlot={activeThreadSid ? (
                <SessionNotesBar
                  noteState={noteState}
                  expanded={notesOpen}
                  onToggleExpanded={() => setNotesOpen((o) => !o)}
                  onCollapse={() => setNotesOpen(false)}
                />
              ) : undefined}
              placeholder={activeThread ? 'Follow up…' : 'Ask a side question…'}
              disabled={disabled || state.creating || isSideThreadReadOnly(activeThread)}
              showCommands={false}
              enableEntityMention={false}
              mentionCwd={cwd}
              mentionHost={host}
              draftKey={sessionId ? `side-thread-draft:${sessionId}` : undefined}
              drawingTarget={sessionId ? { sessionId } : undefined}
              isStreaming={!!activeThreadSid && threadStreaming}
              onStop={activeThread?.threadSessionId
                ? () => { void stopTurn(activeThread.threadSessionId); }
                : undefined}
              onToggleMode={cycleMode}
              controlsSlot={(
                <div className="session-mode-bar">
                  <PermissionModeMenu
                    mode={pillMode}
                    onPick={pickMode}
                    heading={activeThreadSid ? 'Side chat mode' : 'The new side chat starts in'}
                    title={`${activeThreadSid ? 'Side chat mode' : 'The new side chat starts in'}: ${MODE_LABELS[pillMode] ?? pillMode}. Click to choose a mode; Shift+Tab steps to ${MODE_LABELS[nextPillMode] ?? nextPillMode}`}
                  />
                  {/* Reply style. On a live thread it PATCHes that session like the
                      main composer's pill; before one exists the pick rides the
                      create request, so even the FIRST answer obeys it. */}
                  <OutputModePill
                    {...(activeThreadSid ? { sessionId: activeThreadSid } : { pending: true })}
                    // Unread record ⇒ fall back to the parent's style, which is
                    // what a fork inherits. The config default would be a worse
                    // guess: a thread pinned to markdown under a rich parent
                    // would read "Rich" for the length of the read.
                    mode={(activeThreadSid ? threadRecord?.output_mode : newOutputMode)
                      ?? parentOutputMode}
                    onOptimistic={(output_mode) => {
                      if (activeThreadSid) patchThreadRecord({ output_mode });
                      else setNewOutputMode(output_mode);
                    }}
                    titleSuffix={activeThreadSid
                      ? 'Applies to this side chat'
                      : 'Applies to the next side chat'}
                  />
                  {/* A note annotates something that EXISTS — before the first ask
                      there is no thread to attach one to, so the pill appears with
                      the thread rather than pretending to work. */}
                  {activeThreadSid && (
                    <SessionNotesPill
                      noteState={noteState}
                      expanded={notesOpen}
                      onToggleExpanded={() => setNotesOpen((o) => !o)}
                    />
                  )}
                  {/* Model + effort. On a live thread this is the main composer's
                      control, unchanged. Before one exists it runs PENDING: the
                      pill SHOWS what the fork would inherit from the parent, and a
                      different pick becomes an explicit override on the create
                      request (which costs the parent's warm cache — the fork can no
                      longer reuse the prewarmed standby). NOTE: no "btw" pill here
                      on purpose; a side thread of a side thread is not a feature. */}
                  <ComposerModelPill
                    sessionId={activeThreadSid || undefined}
                    session={activeThreadSid ? threadRecord : undefined}
                    engineUi={engineUi}
                    onOptimistic={patchThreadRecord}
                    {...(activeThreadSid ? {} : {
                      pending: {
                        model: newModel ?? parentModel,
                        effort: newEffort ?? parentEffort,
                        onPick: setNewModel,
                        onPickEffort: setNewEffort,
                        host,
                        cwd,
                        // A fork's "no pick" means INHERIT the parent, which is not
                        // the same thing as the picker's Auto (spawn with no
                        // --model). Offering Auto here would report the same
                        // `undefined` for two different intents, so it is hidden.
                        allowAuto: false,
                      },
                    })}
                    title={activeThreadSid
                      ? 'Applies to this side chat.'
                      : "Applies to the next side chat (it starts with this session's model)."}
                  />
                </div>
              )}
            />
          </div>

          {/* Pre-thread one-shot entries — read-only, promote still works. */}
          {state.legacy.length > 0 && (
            <div className="side-question-legacy">
              <DisclosureButton
                className="side-question-legacy-toggle"
                expanded={legacyOpen}
                onClick={() => setLegacyOpen((v) => !v)}
              >
                Earlier quick questions ({state.legacy.length})
              </DisclosureButton>
              {legacyOpen && (
                <div className="side-question-stack">
                  {state.legacy.map((q) => (
                    <div key={q.id} className="side-question-card">
                      <div className="side-question-card-q">{q.question}</div>
                      <AgentText className="side-question-card-a" sessionId={q.sessionId} unknownSource={!q.sessionId} text={q.answer ?? ''} />
                      <div className="side-question-card-actions">
                        {q.promotedTaskId === PENDING_PROMOTE ? (
                          <span className="side-question-promoted"><span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span> creating…</span>
                        ) : q.promotedTaskId ? (
                          <span className="side-question-promoted">
                            <span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span> {q.promotedAsSubtask ? 'subtask created' : 'task created'}
                          </span>
                        ) : (
                          <button className="btn btn-sm" onClick={() => void promoteLegacy(q.id)}>
                            <span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_RIGHT}</span> Promote to task
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
