import { useState, useCallback, useEffect, useRef, memo, useMemo } from 'react';
import { useDraft } from '@/hooks/useDraft';
import { draftKey } from '@/utils/drafts';
import type { Task } from '@open-walnut/core';
import { resolveTaskSessionId, taskStatusLabel } from '@/utils/session-status';
import { NO_AUTOFILL_PROPS } from '@/utils/no-autofill';
import { MicField, type BoxMicHandle } from '@/components/common/BoxMic';
import { useSendAfterDictation } from '@/hooks/useSendAfterDictation';
import { SessionChatHistory } from '@/components/sessions/SessionChatHistory';
import { ChatInput } from '@/components/chat/ChatInput';
import { useSessionSend } from '@/hooks/useSessionSend';
import { useSlashCommands } from '@/hooks/useSlashCommands';
import { useFullscreen } from '@/hooks/useFullscreen';
import type { ImageAttachment } from '@/api/chat';
import type { UseFocusBarReturn } from '@/hooks/useFocusBar';
import { useTasksContext } from '@/contexts/TasksContext';
import { ICON_CHAT, ICON_PLUS, ICON_CROSS } from '@/components/common/Icons';
import { EmptyState } from '@/components/common/EmptyState';
import { readHomeChatVisible, showHomeChatToggle } from '@/pages/home-panel-flags';
import { useSessionStatus } from '@/hooks/useSessionStatus';
import { useDragGesture } from '@/hooks/useDragGesture';
import '@/styles/header-fit.css';
import { keptChatKey, useKeptChatScrollers } from '@/components/common/KeptBox';

// ── Custom events for Dock ↔ MainPage communication ──

function emitDockActivateTask(taskId: string, sessionId?: string) {
  window.dispatchEvent(new CustomEvent('dock:activate-task', {
    detail: { taskId, sessionId },
  }));
}

function emitDockActivateChat() {
  window.dispatchEvent(new CustomEvent('dock:activate-chat'));
}

// ── Dock height constants ──

const DOCK_HEIGHT_KEY = 'open-walnut-dock-height';
const DOCK_HEIGHT_DEFAULT = 200;
const DOCK_HEIGHT_MIN = 120;
// Cap the dock at 70% of the viewport so it scales with screen size instead of a
// flat pixel ceiling (was 500px — too small on tall displays). Recomputed on each
// read/drag so it tracks window resizes; floored at DOCK_HEIGHT_MIN for safety
// (e.g. tiny windows) and guarded for non-browser/SSR contexts.
function dockHeightMax(): number {
  const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
  return Math.max(DOCK_HEIGHT_MIN, Math.round(vh * 0.7));
}

function readDockHeight(): number {
  try {
    const stored = localStorage.getItem(DOCK_HEIGHT_KEY);
    if (stored) {
      const v = parseInt(stored, 10);
      if (!isNaN(v)) return Math.min(dockHeightMax(), Math.max(DOCK_HEIGHT_MIN, v));
    }
  } catch { /* ignore */ }
  return DOCK_HEIGHT_DEFAULT;
}

// ── DockTaskCard ──

interface DockTaskCardProps {
  task: Task;
  isActive: boolean;
  onActivate: (taskId: string, sessionId?: string) => void;
  onUnpin: (taskId: string) => void;
}

const DockTaskCard = memo(function DockTaskCard({ task, isActive, onActivate, onUnpin }: DockTaskCardProps) {
  const keptChat = useKeptChatScrollers();
  const sessionId = resolveTaskSessionId(task);
  const storedStatus = useSessionStatus(sessionId);
  const effectiveStatus = storedStatus ?? task.session_status;
  const isStreaming = effectiveStatus?.process_status === 'running';

  // Scroll the card into view when it becomes active (e.g. just added to Focus),
  // so the user sees where the task landed even if the dock scrolls horizontally.
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isActive) cardRef.current?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  }, [isActive]);

  // Red highlight while the task is UNREAD (stored marker, not derived from
  // phase — opening the task clears the marker but leaves the phase alone).
  const unread = Boolean(task.unread);

  const handleClick = useCallback(() => {
    if (isActive) {
      emitDockActivateChat();
    } else {
      onActivate(task.id, sessionId ?? undefined);
    }
  }, [task.id, sessionId, onActivate, isActive]);

  const handleUnpin = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onUnpin(task.id);
  }, [task.id, onUnpin]);

  // Reuse the same send hook as SessionPanel — optimistic messages + delivery tracking
  const { optimisticMsgs, send, handleMessagesDelivered, handleBatchCompleted } = useSessionSend(sessionId);

  // CSS-promotion fullscreen (same instance, no remount)
  const { isFullscreen, enterFullscreen, exitFullscreen, fullscreenClass, FullscreenBackdrop } = useFullscreen();

  // Slash command autocomplete (same as SessionPanel)
  const { items: slashCommands, search: searchSlashCommands } = useSlashCommands();

  const handleSend = useCallback((text: string, images?: ImageAttachment[]) => {
    if (!sessionId || !text.trim()) return;
    send(sessionId, text.trim(), images);
  }, [sessionId, send]);

  return (<>
    {FullscreenBackdrop}
    <div
      ref={cardRef}
      className={`dock-task-card${isActive ? ' dock-task-active' : ''}${unread ? ' dock-task-unread' : ''}${fullscreenClass}`}
      data-task-id={task.id}
      onClick={(e) => { if (!isFullscreen && (e.target === e.currentTarget || (e.target as HTMLElement).closest('.dock-task-header'))) handleClick(); }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); handleClick(); } }}
    >
      {/* The header is the row that expands on hover; the card also holds the chat. */}
      <div className="dock-task-header" data-peek-row="" data-fit-header="">
        <span className={`dock-task-title wn-title${task.walnut_agent ? ' walnut-task-title' : ''}`} data-fit-title="">{task.title}</span>
        <span className={`dock-task-phase-badge${unread ? ' dock-task-phase-unread' : ''}${isStreaming ? ' dock-task-phase-streaming' : ''}`}>
          {/* The task's own status in the user's words (taskStatusLabel). */}
          {taskStatusLabel(task)}
        </span>
        {sessionId && (
          <button
            className="dock-task-expand"
            onClick={(e) => { e.stopPropagation(); isFullscreen ? exitFullscreen() : enterFullscreen(); }}
            title={isFullscreen ? 'Collapse back' : 'Expand session'}
            aria-label={isFullscreen ? 'Collapse session' : 'Expand session to full screen'}
          >
            {isFullscreen ? (
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="4 14 4 10 0 10" />
                <polyline points="12 2 12 6 16 6" />
                <line x1="0" y1="10" x2="5" y2="5" />
                <line x1="16" y1="6" x2="11" y2="11" />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="10 2 14 2 14 6" />
                <polyline points="6 14 2 14 2 10" />
                <line x1="14" y1="2" x2="9" y2="7" />
                <line x1="2" y1="14" x2="7" y2="9" />
              </svg>
            )}
          </button>
        )}
        {/* Fullscreen turns the card into an overlay: its X dismisses the overlay,
            it does not unpin the task underneath (same rule as SessionPanel). */}
        <button
          className="dock-task-unpin"
          onClick={isFullscreen ? (e) => { e.stopPropagation(); exitFullscreen(); } : handleUnpin}
          title={isFullscreen ? 'Exit full screen' : 'Unpin from Focus Dock'}
          aria-label={isFullscreen ? 'Exit full screen' : 'Unpin task'}
        >{ICON_CROSS}</button>
      </div>
      <div className="dock-task-body">
        {sessionId ? (
          <SessionChatHistory
            key={keptChatKey(keptChat, sessionId)}
            {...(keptChat ? { remountKey: sessionId } : {})}
            sessionId={sessionId}
            engine={effectiveStatus?.engine}
            optimisticMessages={optimisticMsgs}
            onMessagesDelivered={handleMessagesDelivered}
            onBatchCompleted={handleBatchCompleted}
          />
        ) : (
          <EmptyState size="row" title="No active session on this task" />
        )}
      </div>
      {sessionId && (
        <div className="dock-task-input" onClick={(e) => e.stopPropagation()}>
          <ChatInput
            onSend={handleSend}
            fileTarget={{ sessionId }}
            placeholder=""
            label="Send a message to this session"
            sessionCommands={slashCommands}
            searchSessionCommands={searchSlashCommands}
            draftKey={`draft:session:${sessionId}`}
          />
        </div>
      )}
    </div>
  </>);
});

// ── ChatDockItem ──

interface ChatDockItemProps {
  isActive: boolean;
}

const ChatDockItem = memo(function ChatDockItem({ isActive }: ChatDockItemProps) {
  return (
    <div
      className={`dock-chat-item${isActive ? ' dock-chat-active' : ''}`}
      onClick={emitDockActivateChat}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); emitDockActivateChat(); } }}
      title="Quick question"
      aria-label="Quick question"
    >
      <span className="dock-chat-icon">{ICON_CHAT}</span>
      {/* The dock cell is 56px wide, so the label is the short form; the title
          attribute carries the full name. */}
      <span className="dock-chat-label">Question</span>
      {isActive && <span className="dock-chat-active-dot" />}
    </div>
  );
});

// ── DockQuickAdd — inline "+" to add a task straight into the Focus tier ──

interface DockQuickAddProps {
  onAdd: (title: string) => Promise<void>;
}

const DockQuickAdd = memo(function DockQuickAdd({ onAdd }: DockQuickAddProps) {
  // The title is kept until the task is added or the box is cleared with Esc; kept words open the box.
  const draft = useDraft(draftKey('quick-task', 'focus-dock'));
  const { text: title, setText: setTitle } = draft;
  const [open, setOpen] = useState(() => !!draft.text);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const mic = useRef<BoxMicHandle | null>(null);

  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);

  const submitNow = useCallback(async () => {
    const t = title.trim();
    if (!t || busy) return;
    mic.current?.clear();
    setBusy(true);
    try {
      const sentKey = draft.key;
      await onAdd(t);
      draft.clear(sentKey);
      setOpen(false);
    } catch {
      // onAdd rethrows after reporting the failure (useTasks.create → onOpError →
      // toast). Swallow it here so the gate's un-awaited call
      // doesn't surface as an [unhandledrejection]; the form stays open with the
      // title intact so the user can retry.
    } finally {
      setBusy(false);
    }
  }, [title, busy, onAdd, draft]);
  // Enter waits for a title still being dictated, then adds it.
  const gate = useSendAfterDictation([mic], () => void submitNow(), draft.key);

  if (!open) {
    return (
      <button
        className="btn btn-icon dock-quick-add-btn"
        onClick={() => setOpen(true)}
        title="Add a task to Focus"
        aria-label="Add a task to Focus"
      >
        {ICON_PLUS}
      </button>
    );
  }

  return (
    <div className="dock-quick-add-form">
      <MicField inline fieldClassName="dock-quick-add-field" boxRef={inputRef} text={title} setText={setTitle} handleRef={mic} target={draft.key} disabled={busy}>
        <input
          ref={inputRef}
          type="text"
          data-draft-key={draft.key ?? undefined}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Add to Focus…"
          aria-label="New focus task title"
          {...NO_AUTOFILL_PROPS}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); gate.send(); }
            if (e.key === 'Escape') { draft.clear(); setOpen(false); }
          }}
          // An empty box closes when the person leaves it, never while its title is being dictated.
          onBlur={() => { if (!title.trim() && !mic.current?.busy()) setOpen(false); }}
        />
      </MicField>
    </div>
  );
});

// ── FocusDock (container) ──

interface FocusDockProps {
  focusBar: UseFocusBarReturn;
  onQuickAddToFocus?: (title: string) => Promise<void>;
}

const FOCUS_DOCK_MAX_VISIBLE = 3;

export function FocusDock({ focusBar, onQuickAddToFocus }: FocusDockProps) {
  const { unpin, focusIds, pinnedIds } = focusBar;
  // Resolve tasks from TasksContext directly (FocusBarContext no longer triggers
  // on task data changes — only on ID changes — to prevent double-trigger cascade).
  const { tasks } = useTasksContext();
  const taskMap = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  // Show Focus tier tasks (max 3) in the dock — semantically correct: dock = current focus.
  // Falls back to first 3 pinned if no focus tasks set (backward compat).
  const pinnedTasks = useMemo(() => {
    const ids = focusIds.length > 0 ? focusIds : pinnedIds;
    return ids
      .map((id) => taskMap.get(id))
      // Pin membership now survives completion (2026-08-26) — the dock is
      // "current focus", so completed pins are display-filtered here.
      .filter((t): t is Task => !!t && t.status !== 'done' && t.phase !== 'COMPLETE')
      .slice(0, FOCUS_DOCK_MAX_VISIBLE);
  }, [focusIds, pinnedIds, taskMap]);

  // Self-manage active state by listening to custom events
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  // Track main chat panel visibility (toggled via the Ask Walnut cell). The same
  // reader MainPage uses, so the dock starts in step after a relaunch.
  const [chatVisible, setChatVisible] = useState<boolean>(
    () => readHomeChatVisible(localStorage)
  );
  // The chat cell is absent until the spot has been opened once (home-panel-flags.ts).
  const [chatCellShown, setChatCellShown] = useState<boolean>(
    () => showHomeChatToggle(localStorage, readHomeChatVisible(localStorage))
  );

  useEffect(() => {
    const onTask = (e: Event) => {
      const { taskId } = (e as CustomEvent).detail as { taskId: string };
      setActiveTaskId(taskId);
    };
    const onChat = () => setActiveTaskId(null);
    const onChatVisibility = (e: Event) => {
      const { visible } = (e as CustomEvent).detail as { visible: boolean };
      setChatVisible(visible);
      if (visible) setChatCellShown(true);
    };
    window.addEventListener('dock:activate-task', onTask);
    window.addEventListener('dock:activate-chat', onChat);
    window.addEventListener('main:chat-visible', onChatVisibility);
    return () => {
      window.removeEventListener('dock:activate-task', onTask);
      window.removeEventListener('dock:activate-chat', onChat);
      window.removeEventListener('main:chat-visible', onChatVisibility);
    };
  }, []);

  // Resizable dock height — all refs for stable drag closure
  const [dockHeight, setDockHeight] = useState(readDockHeight);
  const dockHeightRef = useRef(dockHeight);
  dockHeightRef.current = dockHeight;
  const startHeightRef = useRef(dockHeight);

  // Re-clamp to the 70%-of-viewport cap when the window shrinks, so a height saved
  // on a large window doesn't overflow a smaller one. (Persisted value is untouched —
  // only the live height is clamped, so it restores if the window grows back.)
  useEffect(() => {
    const onResize = () => {
      const max = dockHeightMax();
      if (dockHeightRef.current > max) setDockHeight(max);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const { onPointerDown: resizePointerDown } = useDragGesture({
    cursor: 'row-resize',
    onStart: () => { startHeightRef.current = dockHeightRef.current; },
    // Dock grows upward, so an upward drag (negative dy) increases the height.
    // Cap at 70% of the viewport (dockHeightMax) rather than a fixed pixel max.
    onMove: ({ dy }) => {
      dockHeightRef.current = Math.min(dockHeightMax(), Math.max(DOCK_HEIGHT_MIN, startHeightRef.current - dy));
      setDockHeight(dockHeightRef.current);
    },
    onEnd: () => {
      try { localStorage.setItem(DOCK_HEIGHT_KEY, String(dockHeightRef.current)); } catch { /* ignore */ }
    },
  });

  const hasPinnedTasks = pinnedTasks.length > 0;

  return (
    <div
      className={`focus-dock${hasPinnedTasks ? '' : ' focus-dock-empty'}`}
      style={hasPinnedTasks ? { height: dockHeight } : undefined}
    >
      {hasPinnedTasks && (
        <div className="dock-resize-handle" onPointerDown={resizePointerDown} />
      )}
      <div className="dock-content">
        {chatCellShown && <ChatDockItem isActive={chatVisible} />}
        {chatCellShown && hasPinnedTasks && <div className="dock-divider" />}
        {pinnedTasks.map((task) => (
          <DockTaskCard
            key={task.id}
            task={task}
            isActive={activeTaskId === task.id}
            onActivate={emitDockActivateTask}
            onUnpin={unpin}
          />
        ))}
        {onQuickAddToFocus && <DockQuickAdd onAdd={onQuickAddToFocus} />}
      </div>
    </div>
  );
}
