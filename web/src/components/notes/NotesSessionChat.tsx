import { useState, useEffect, useCallback, useRef, type ReactNode } from 'react';
import { SessionChatHistory } from '@/components/sessions/SessionChatHistory';
import { ChatInput } from '@/components/chat/ChatInput';
import { useSessionSend } from '@/hooks/useSessionSend';
import { useSlashCommands } from '@/hooks/useSlashCommands';
import { useEvent } from '@/hooks/useWebSocket';
import { fetchSession, fetchSessionsForTask } from '@/api/sessions';
import type { ImageAttachment } from '@/api/chat';
import type { SessionRecord } from '@/types/session';
import { log } from '@/utils/log';
import { visibleInterval } from '@/utils/page-visibility';
import { UnavailableState } from '@/components/common/EmptyState';
import { keptChatKey, useKeptChatScrollers } from '@/components/common/KeptBox';

/**
 * NotesSessionChat — the PENDING shell for a REAL Claude Code session launched
 * from the /notes tree (quick-start task → SESSION_START → `claude -p` spawn
 * with the user's whole config: MCP servers, skills, ~/.claude, permissions).
 *
 * It renders only while the quick-start task hasn't linked to a sessionId yet;
 * the moment it resolves it flushes anything the user typed to the server
 * queue and hands off via onResolved — NotesPage then swaps in the REAL
 * <SessionPanel> (the exact home-page session UI: title, Fork/Changed/Files/
 * Terminal chips, model badge, tool cards), whose useSessionSend rehydrates
 * the just-flushed messages from the disk queue.
 *
 * PERCEIVED-INSTANT START: the CLI takes seconds to spawn, so the pane never
 * shows a bare spinner. From the first paint it renders the full chat shell —
 * a live "Starting…" badge and an ENABLED input. The session is spawned with
 * an EMPTY message (init only — no auto first turn); anything typed before it
 * links is queued locally and flushed on adoption (task:updated event, with a
 * fast poll as fallback). The sessionId/onGone props remain for the rare
 * direct-render fallback but NotesPage no longer uses them.
 */

const RESOLVE_POLL_MS = 400;
const RESOLVE_TIMEOUT_MS = 60_000;

interface QueuedLocal {
  id: number;
  text: string;
  images?: ImageAttachment[];
}

interface NotesSessionChatProps {
  /** Pending mode: quick-start task whose session hasn't linked yet.
   *  May arrive AFTER mount (the pane renders before the HTTP round-trip). */
  taskId?: string;
  /** Active mode: known session (restored from a previous visit). */
  sessionId?: string;
  /** Called once the pending task resolves to a real sessionId (persist it). */
  onResolved?: (sessionId: string) => void;
  /** Called when the session turns out to be gone (restore failed) or the user ends it. */
  onGone?: () => void;
  /** The pane's mode tabs (Assistant / Claude Code), rendered in the header. */
  headerLeft?: ReactNode;
}

export function NotesSessionChat({ taskId, sessionId: knownSessionId, onResolved, onGone, headerLeft }: NotesSessionChatProps) {
  const keptChat = useKeptChatScrollers();
  const [sessionId, setSessionId] = useState<string | null>(knownSessionId ?? null);
  const [session, setSession] = useState<SessionRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  // Messages typed before the session linked — flushed on adoption.
  const [localQueue, setLocalQueue] = useState<QueuedLocal[]>([]);
  const localIdRef = useRef(0);

  const { optimisticMsgs, send, handleMessagesDelivered, handleBatchCompleted, handleBatchFailed, retryFailed, dismissFailed, handleEditQueued, handleDeleteQueued, queueSync } = useSessionSend(sessionId, { autoResend: true });
  const {
    items: slashCommands, search: searchSlashCommands, onPaletteOpen: onSlashPaletteOpen, status: slashCommandsStatus,
  } = useSlashCommands(session?.cwd, session?.host, sessionId ?? undefined);

  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;
  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;

  // Queue mirror + adoption guard live in refs: adoption must flush BEFORE
  // notifying the parent (which may unmount this pane for the full
  // SessionPanel the moment onResolved fires), and none of it can run inside
  // a setState updater (StrictMode double-invokes updaters → double sends).
  const localQueueRef = useRef<QueuedLocal[]>([]);
  localQueueRef.current = localQueue;
  const adoptedRef = useRef(Boolean(knownSessionId));

  const adoptSessionId = useCallback((sid: string) => {
    if (adoptedRef.current) return;
    adoptedRef.current = true;
    // Flush queued messages BEFORE notifying the parent: onResolved swaps this
    // shell for the full SessionPanel, whose useSessionSend rehydrates its
    // optimistic bubbles from the server disk queue on mount — so the sends
    // must land server-side first or the swap races the rehydrate.
    const queued = localQueueRef.current;
    localQueueRef.current = [];
    setLocalQueue([]);
    setSessionId(sid);
    if (queued.length > 0) {
      void Promise.all(queued.map((m) => send(sid, m.text, m.images)))
        .finally(() => onResolvedRef.current?.(sid));
    } else {
      onResolvedRef.current?.(sid);
    }
  }, [send]);

  // ── Pending resolution: WS event (primary) + fast poll (fallback) + timeout ──
  useEvent('task:updated', (data: unknown) => {
    if (!taskId || sessionId) return;
    const d = data as { task?: { id?: string; exec_session_id?: string; plan_session_id?: string } };
    if (d.task?.id !== taskId) return;
    const sid = d.task.exec_session_id ?? d.task.plan_session_id;
    if (sid) adoptSessionId(sid);
  });

  useEffect(() => {
    if (!taskId || sessionId) return;
    let cancelled = false;
    const startedAt = Date.now();
    // visibleInterval: 400ms resolve poll must not run in a hidden tab.
    const cancel = visibleInterval(async () => {
      if (Date.now() - startedAt > RESOLVE_TIMEOUT_MS) {
        cancel();
        if (!cancelled) setError('Session timed out — Claude CLI may not be available.');
        return;
      }
      try {
        const sessions = await fetchSessionsForTask(taskId);
        const active = sessions.find(s => s.claudeSessionId && !s.archived);
        if (active && !cancelled) {
          cancel();
          adoptSessionId(active.claudeSessionId);
        }
      } catch { /* retry on next tick */ }
    }, RESOLVE_POLL_MS);
    return () => { cancelled = true; cancel(); };
  }, [taskId, sessionId, adoptSessionId]);

  // Surface spawn failures for the pending task instead of spinning forever.
  useEvent('session:error', (data: unknown) => {
    if (!taskId || sessionId) return;
    const d = data as { taskId?: string; error?: string };
    if (d.taskId === taskId) setError(d.error || 'Session failed to start');
  });

  // ── Session metadata (cwd for image-path resolution + restore validation) ──
  useEffect(() => {
    if (!sessionId) { setSession(null); return; }
    let cancelled = false;
    fetchSession(sessionId).then((s) => {
      if (cancelled) return;
      if (!s || s.archived) {
        // Restored a stale id — the session is gone; fall back to the assistant.
        log.info('notes', 'NotesSessionChat: restored session is gone', { sessionId });
        onGoneRef.current?.();
        return;
      }
      setSession(s);
    }).catch(() => { /* transient; history fetch has its own retry */ });
    return () => { cancelled = true; };
  }, [sessionId]);

  const handleSend = useCallback((text: string, images?: ImageAttachment[]) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (sessionId) {
      send(sessionId, trimmed, images);
    } else {
      // Session still linking — queue locally, flushed on adoption.
      setLocalQueue((q) => [...q, { id: ++localIdRef.current, text: trimmed, images }]);
    }
  }, [sessionId, send]);

  // Adapt the hook's (sessionId, …) signatures to the history's per-session callbacks.
  const handleEdit = useCallback((queueId: string, newText: string) => {
    if (sessionId) handleEditQueued(sessionId, queueId, newText);
  }, [sessionId, handleEditQueued]);
  const handleDelete = useCallback((queueId: string) => {
    if (sessionId) handleDeleteQueued(sessionId, queueId);
  }, [sessionId, handleDeleteQueued]);
  const handleRetry = useCallback((queueId: string) => {
    if (sessionId) retryFailed(queueId, sessionId);
  }, [sessionId, retryFailed]);

  const pending = !sessionId && !error;
  const badge = error ? 'Error'
    : pending ? 'Starting…'
    : isStreaming ? 'Running'
    : (session?.process_status === 'error' ? 'Error' : 'Live');

  return (
    <div className="notes-chat notes-session-chat">
      <div className="notes-chat-header">
        {headerLeft}
        <span className={`notes-session-chat-badge${pending ? ' pending' : ''}`} title={session?.cwd}>
          {pending && <span className="spinner" style={{ width: 10, height: 10, borderWidth: 1.5, display: 'inline-block', marginRight: 5, verticalAlign: '-1px' }} />}
          {badge}
        </span>
      </div>

      <div className="notes-session-chat-body">
        {error ? (
          <UnavailableState
            size="pane"
            title={error}
            hint="Verify that the Claude CLI is installed, then start a new session from the notes tree."
            testId="notes-chat-error"
          />
        ) : pending ? (
          /* Optimistic shell — full chat look from the first paint. No kickoff
             turn is sent: the CLI spawns + inits (MCP/skills) and idles. */
          <div className="session-history notes-session-chat-pending">
            {localQueue.map((m) => (
              <div key={m.id} className="session-msg session-msg-user">
                <div className="session-msg-header">
                  <span className="session-msg-queued-badge">Queued</span>
                </div>
                <div className="session-msg-content">
                  <div className="markdown-body">{m.text}</div>
                </div>
              </div>
            ))}
            <div className="notes-session-chat-starting-row">
              <span className="spinner" style={{ width: 13, height: 13, borderWidth: 2, display: 'inline-block' }} />
              <span>Claude Code is starting — messages you send now are queued.</span>
            </div>
          </div>
        ) : (
          <SessionChatHistory
            key={keptChatKey(keptChat, sessionId!)}
            {...(keptChat ? { remountKey: sessionId! } : {})}
            sessionId={sessionId!}
            engine={session?.engine}
            sessionCwd={session?.cwd}
            sessionHost={session?.host}
            optimisticMessages={optimisticMsgs}
            queueSync={queueSync}
            onMessagesDelivered={handleMessagesDelivered}
            onBatchCompleted={handleBatchCompleted}
            onBatchFailed={handleBatchFailed}
            onEditQueued={handleEdit}
            onDeleteQueued={handleDelete}
            onRetryFailed={handleRetry}
            onDismissFailed={dismissFailed}
            onStreamingChange={setIsStreaming}
          />
        )}
      </div>

      {!error && (
        <div className="notes-chat-input">
          <ChatInput
            onSend={handleSend}
            isStreaming={isStreaming}
            showCommands={false}
            sessionCommands={slashCommands}
            searchSessionCommands={searchSlashCommands}
            onSessionCommandsPaletteOpen={onSlashPaletteOpen}
            sessionCommandsStatus={slashCommandsStatus}
            placeholder={pending ? 'Type now — sent when the session is ready…' : ''}
            label="Message Claude Code"
            draftKey={`draft:notes-cc${sessionId ? `:${sessionId}` : ''}`}
            mentionCwd={session?.cwd}
            mentionHost={session?.host}
          />
        </div>
      )}
    </div>
  );
}
