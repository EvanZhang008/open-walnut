import { withoutCredentials } from '../../../src/core/credential-text';
import { useState, useCallback, useRef, useEffect, type MutableRefObject } from 'react';
import { useEvent } from './useWebSocket';
import { useLeanCallback } from './useLeanCallback';
import { wsClient } from '@/api/ws';
import { mintOpId } from '@/api/op-id';
import { withSendTestRun } from '@/api/test-run';
import { buildImageRefsPayload } from '@/api/image-upload';
import { spillOversizedText } from '@/api/paste-spill';
import { perf } from '@/utils/perf-logger';
import { runWhenVisible } from '@/utils/page-visibility';
import { log } from '@/utils/log';
import {
  fetchChatHistory, clearChatHistory, fetchChatStats,
  isToolResultError,
  type ChatEntry, type ChatStats,
  type ThinkingBlock, type ToolCallBlock, type TextBlock, type ImageBlock, type MessageBlock,
  type ImageAttachment,
} from '@/api/chat';
import type { StreamingBlock } from './useSessionStream';
import { mergeAdjacentErrors, type WithErrorCount } from './mergeAdjacentErrors';
import { useNotificationActions } from '@/contexts/notifications';
import { holdUnsavedWork } from '@/utils/unsaved-work';
import { endRun, withUnsettled, serverKeptSend } from './chat-unsettled';
import { postSystemNotice } from '@/contexts/notifications/system-notice';

const PAGE_SIZE = 100;

// Re-export block types for components that import from this file
export type { ThinkingBlock, ToolCallBlock, TextBlock, ImageBlock, MessageBlock, ImageAttachment };
// Re-exported so chat pages get the merge helper from the same module as ChatMessage.
export { mergeAdjacentErrors };

let messageKeyCounter = 0;
function nextMessageKey(): string {
  return `msg-${++messageKeyCounter}`;
}

export interface ChatMessage {
  /** Stable unique key for React list rendering (survives prepend/append) */
  key: string;
  role: 'user' | 'assistant';
  content: string;
  blocks?: MessageBlock[];
  images?: ImageAttachment[];
  taskContext?: TaskContext;
  timestamp?: string;
  source?: 'cron' | 'triage' | 'session' | 'session-error' | 'agent-error' | 'subagent' | 'compaction' | 'compacting' | 'heartbeat' | 'quick-start' | 'quick-start-echo';
  cronJobName?: string;
  notification?: boolean;
  queued?: boolean;
  queueId?: number;
  /** Its send is out and not settled: a reload of the list from the server keeps this bubble. */
  sending?: boolean;
  /**
   * A queued message that went out after the turn and was refused (its pictures could not go, an
   * offline socket, a 500): the reason. The bubble keeps the words and pictures and offers Retry
   * (retryFailedMessage); its composer was emptied when it was queued, so this is the only place
   * left that still holds the message.
   */
  failed?: string;
  /**
   * The server's turn id (uuid) — the one id that is the SAME while the turn
   * streams and after a reload, because it rides both the live `agent:*` events
   * and the persisted history entry. `key` cannot do this job: it is a
   * per-page-load counter, so every reload renumbers it.
   *
   * Used as the `<suggest>` card scope (ChatMessage's `cardScope` prop). Absent
   * for turns nothing stamps (cron/heartbeat, mobile-initiated), where cards fall
   * back to the older text-derived key — consistently on both sides.
   */
  turnId?: string;
}

export interface TaskContext {
  id: string;
  title: string;
  /** Project name. '' = Inbox (the task has no project). */
  project: string;
  status: string;
  phase?: string;
  priority?: string;
  due_date?: string;
  source?: string;
  description: string;
  summary: string;
  note: string;
  conversation_log?: string;
  created_at?: string;
  plan_session_id?: string;
  plan_session_status?: { process_status: string; activity?: string; provider?: string };
  exec_session_id?: string;
  exec_session_status?: { process_status: string; activity?: string; provider?: string };
  subtasks?: { id: string; title: string; done: boolean }[];
}

/** Build a rich task reference: [id|Project / Title] or [id|Title] (Inbox), falling back to [id]. */
function buildTaskRef(id: string, title?: string, project?: string): string {
  if (!title) return `[${id}]`;
  const label = project ? `${project} / ${title}` : title;
  return `[${id}|${label}]`;
}

/**
 * Parse Anthropic ContentBlock[] from an AI entry into MessageBlock[] for rendering.
 * Pairs tool_use blocks with subsequent tool_result blocks by ID.
 */
function parseContentBlocks(content: unknown): { text: string; blocks: MessageBlock[] } {
  if (typeof content === 'string') {
    return { text: content, blocks: content ? [{ type: 'text', content }] : [] };
  }
  if (!Array.isArray(content)) {
    return { text: '', blocks: [] };
  }

  const blocks: MessageBlock[] = [];
  const toolUseIndex = new Map<string, number>();
  let text = '';

  for (const block of content) {
    if (block.type === 'thinking' && block.thinking?.trim()) {
      // Trim check: providers can persist signature-only thinking blocks whose
      // text is empty/whitespace — never render those as expandable rows.
      blocks.push({ type: 'thinking', content: block.thinking });
    } else if (block.type === 'text' && block.text) {
      blocks.push({ type: 'text', content: block.text });
      text += block.text;
    } else if (block.type === 'tool_use') {
      const idx = blocks.length;
      blocks.push({
        type: 'tool_call',
        name: block.name,
        input: block.input,
        status: 'done',
      });
      if (block.id) toolUseIndex.set(block.id, idx);
    } else if (block.type === 'tool_result' && block.tool_use_id) {
      const idx = toolUseIndex.get(block.tool_use_id);
      if (idx !== undefined && blocks[idx]?.type === 'tool_call') {
        const raw = typeof block.content === 'string'
          ? block.content
          : JSON.stringify(block.content);
        const tb = blocks[idx] as ToolCallBlock;
        tb.result = raw;
        if (isToolResultError(raw)) tb.status = 'error';
      }
    } else if (block.type === 'image') {
      // Path-based images (new format): { type: 'image', path: '...', media_type: '...' }
      if (block.path) {
        const filename = block.path.split('/').pop() ?? '';
        blocks.push({
          type: 'image',
          mediaType: block.media_type ?? 'image/png',
          data: '',
          url: `/api/images/${filename}`,
        });
      } else {
        // Legacy base64 images: { type: 'image', source: { data, media_type } }
        blocks.push({
          type: 'image',
          mediaType: block.source?.media_type ?? 'image/png',
          data: block.source?.data ?? '',
        });
      }
    }
  }

  return { text, blocks };
}

/**
 * Convert ChatEntry[] from the server into ChatMessage[] for rendering.
 * Groups consecutive AI entries so tool_use (assistant) and tool_result (user)
 * are paired into a single assistant message with rich blocks.
 */
function chatEntriesToMessages(entries: ChatEntry[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  let i = 0;

  while (i < entries.length) {
    const entry = entries[i];

    if (entry.tag === 'ui') {
      // UI entries → render as-is
      const content = typeof entry.content === 'string' ? entry.content : '';
      messages.push({
        key: nextMessageKey(),
        role: entry.role,
        content,
        timestamp: entry.timestamp,
        source: entry.source,
        cronJobName: entry.cronJobName,
        notification: entry.notification,
      });
      i++;
      continue;
    }

    // AI user entry → render as user message
    if (entry.role === 'user') {
      // Skip tool_result-only user messages — they're paired with the preceding assistant
      if (Array.isArray(entry.content) && entry.content.every(
        (b: { type: string }) => b.type === 'tool_result',
      )) {
        i++;
        continue;
      }
      // Skip system-initiated user prompts (cron/heartbeat/subagent) —
      // these are the agent prompt entries that duplicate the UI notification.
      // Exception: source:'triage' and 'quick-start' user entries are the unified display.
      if (entry.source && entry.source !== 'compaction' && entry.source !== 'compacting' && entry.source !== 'triage' && entry.source !== 'quick-start') {
        i++;
        continue;
      }
      const displayContent = entry.displayText
        ?? (typeof entry.content === 'string' ? entry.content : '');

      // Extract images from content blocks for display
      let entryImages: ImageAttachment[] | undefined;
      if (Array.isArray(entry.content)) {
        const imgBlocks = entry.content.filter(
          (b: { type: string }) => b.type === 'image',
        );
        if (imgBlocks.length > 0) {
          entryImages = imgBlocks.map((b: { source?: { media_type?: string; data?: string }; path?: string; media_type?: string }) => {
            // Path-based images (new format)
            if (b.path) {
              const filename = (b.path as string).split('/').pop() ?? '';
              return {
                data: '',
                mediaType: b.media_type ?? 'image/png',
                name: 'uploaded-image',
                url: `/api/images/${filename}`,
              };
            }
            // Legacy base64 images
            return {
              data: b.source?.data ?? '',
              mediaType: b.source?.media_type ?? 'image/png',
              name: 'uploaded-image',
            };
          });
        }
      }

      messages.push({
        key: nextMessageKey(),
        role: 'user',
        content: displayContent,
        images: entryImages,
        timestamp: entry.timestamp,
        source: entry.source,
      });
      i++;
      continue;
    }

    // AI assistant entry: collect this + any following tool_result user entries
    // to build a complete assistant message with paired tool blocks.
    // IMPORTANT: never merge across source boundaries — a heartbeat turn must
    // not swallow entries from a subsequent user-chat turn (or vice-versa).
    const turnEntries: ChatEntry[] = [entry];
    let j = i + 1;
    while (j < entries.length) {
      const next = entries[j];
      if (next.tag !== 'ai') break;
      if (next.source !== entry.source) break; // don't merge across source boundaries
      // tool_result user messages belong to this turn
      if (next.role === 'user' && Array.isArray(next.content) && next.content.some(
        (b: { type: string }) => b.type === 'tool_result',
      )) {
        turnEntries.push(next);
        j++;
        // After tool_result, there may be another assistant response (multi-round tool use)
        if (j < entries.length && entries[j].tag === 'ai' && entries[j].role === 'assistant'
            && entries[j].source === entry.source) {
          turnEntries.push(entries[j]);
          j++;
        }
        continue;
      }
      break;
    }

    // Parse all turn entries together
    const allBlocks: unknown[] = [];
    for (const te of turnEntries) {
      if (Array.isArray(te.content)) {
        allBlocks.push(...te.content);
      }
    }
    const { text, blocks } = parseContentBlocks(allBlocks);

    messages.push({
      key: nextMessageKey(),
      role: 'assistant',
      content: text,
      blocks: blocks.length > 0 ? blocks : undefined,
      timestamp: entry.timestamp,
      source: entry.source,
      notification: entry.notification,
      // From the LEADING assistant entry: one turn = one displayed message here,
      // and that entry is where addAIMessages stamps the turn id.
      turnId: entry.turnId,
    });
    i = j;
  }

  return messages;
}

interface ToolActivity {
  name: string;
  status: 'running' | 'done';
}

/** Error entries carry a repeat count once merged, so the row can read "×6". */
export type MergedErrorMessage = WithErrorCount<ChatMessage>;

/**
 * What became of one `sendMessage` call.
 *
 * `sent` means the server accepted it, `failed` means it never went out (an offline socket, a 500, an
 * attachment upload that died), `queued` means a turn is in flight and it goes out when that one ends,
 * and `dropped` means the queue was already full.
 */
export type ChatSendOutcome = 'sent' | 'queued' | 'dropped' | 'failed';

export const MAX_QUEUE_SIZE = 10;
interface QueuedChatSend { id: number; text: string; taskContext?: TaskContext; images?: ImageAttachment[]; mode?: 'plan'; planModeFirst?: boolean; planModeOff?: boolean }

interface UseChatReturn {
  messages: ChatMessage[];
  isStreaming: boolean;
  isCompacting: boolean;
  toolActivity: ToolActivity | null;
  isLoading: boolean;
  stats: ChatStats | null;
  queueCount: number;
  hasMore: boolean;
  isLoadingOlder: boolean;
  /** Ref set to true right before older messages are prepended.
   *  Pass to ChatPanel so it can distinguish prepend from append for scroll preservation. */
  prependedRef: MutableRefObject<boolean>;
  /**
   * Send, and SAY WHAT HAPPENED. It used to answer `void` and swallow its RPC's promise, so a caller
   * could not tell a delivered message from one that died on an offline socket: the hook put a
   * notification on screen and told the caller nothing. The Ask-object drawer needs the difference,
   * because it spends a once-per-question latch on the send (`PluginChatView`).
   *
   * `queued` is not a delivery: the message goes out when the current turn ends, and a failure then is
   * reported the same way as any other queued send (a notification), not through this promise.
   */
  sendMessage: (text: string, taskContext?: TaskContext, images?: ImageAttachment[], source?: string, mode?: 'plan', planModeFirst?: boolean, planModeOff?: boolean) => Promise<ChatSendOutcome>;
  clearMessages: () => void;
  addLocalMessage: (content: string, source?: ChatMessage['source']) => void;
  stopGeneration: () => void;
  cancelQueuedMessage: (queueId: number) => void;
  /** Send a failed queued message again (ChatMessage.failed): queued behind a running turn, else at once. */
  retryFailedMessage: (queueId: number) => void;
  clearQueue: () => void;
  loadOlderMessages: () => void;
}

/** Force-close any tool_call blocks still in 'calling' state (safety net for turn completion). */
function closeStaleToolCalls(prev: ChatMessage[], finalStatus: 'done' | 'error' = 'done'): ChatMessage[] {
  let changed = false;
  const updated = prev.map((msg) => {
    if (msg.role !== 'assistant' || !msg.blocks) return msg;
    const hasStale = msg.blocks.some(b => b.type === 'tool_call' && b.status === 'calling');
    if (!hasStale) return msg;
    changed = true;
    return {
      ...msg,
      blocks: msg.blocks.map(b =>
        b.type === 'tool_call' && b.status === 'calling'
          ? { ...b, status: finalStatus }
          : b
      ),
    };
  });
  return changed ? updated : prev;
}

/** Helper: update the last assistant message's blocks, or create one.
 *  When `currentSource` is provided, only appends to the last assistant if its
 *  source matches — otherwise creates a new message. This prevents heartbeat/cron
 *  streaming from merging into a preceding chat message (or vice-versa). */
function upsertLastAssistant(
  prev: ChatMessage[],
  updater: (blocks: MessageBlock[], content: string) => { blocks: MessageBlock[]; content: string },
  currentSource?: ChatMessage['source'],
  turnId?: string,
): ChatMessage[] {
  const last = prev[prev.length - 1];
  // Only append to existing assistant if source matches
  const sourceMatch = currentSource === undefined
    ? !last?.source   // no source given → only match messages without source
    : last?.source === currentSource;
  if (last && last.role === 'assistant' && sourceMatch) {
    const { blocks, content } = updater(last.blocks ?? [], last.content);
    // Fill the turn id in only if it is still missing. A card's receipt key is
    // derived from it, so the value a message was BORN with must never change
    // under a card the user can already click.
    return [...prev.slice(0, -1), { ...last, content, blocks, ...(last.turnId ? {} : turnId ? { turnId } : {}) }];
  }
  const { blocks, content } = updater([], '');
  return [...prev, {
    key: nextMessageKey(), role: 'assistant', content, blocks,
    timestamp: new Date().toISOString(),
    ...(currentSource ? { source: currentSource } : {}),
    ...(turnId ? { turnId } : {}),
  }];
}

export function useChat(agentId: string = 'general', conversationId: string | null = null): UseChatReturn {
  const { notify } = useNotificationActions();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [toolActivity, setToolActivity] = useState<ToolActivity | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  /**
   * The conversation whose history has actually been read, which is NOT the same question as `isLoading`.
   *
   * `isLoading` answers "is a fetch in flight", and it is false in two very different situations: nothing is
   * loading because the history is here, and nothing is loading because no conversation was named yet. A
   * caller that acts on `!isLoading` cannot tell them apart, and the difference cost a real turn: the Ask
   * drawer mounts with `conversationId === null` (which settles into not-loading), the id arrives one render
   * later, and an effect reading the previous render's `false` sent its first message BEFORE the history
   * effect ran — then that fetch resolved and replaced the transcript with the server's copy, which did not
   * have the just-sent turn in it yet. The reader watched Walnut answer a question that was no longer on
   * screen. Reported as "the preset never shows up" on 2026-09-21.
   *
   * So a conversation whose history has not settled reads as LOADING, whatever the fetch flag says, and that
   * verdict does not depend on which effect React happens to run first.
   */
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [stats, setStats] = useState<ChatStats | null>(null);
  const [queueCount, setQueueCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const prependedRef = useRef(false);
  const nextPageRef = useRef(2);
  // Queue for messages sent while AI is streaming
  const queueIdCounter = useRef(0);
  const queueRef = useRef<QueuedChatSend[]>([]);
  /** The last send's refusal, for the queued bubble it failed (drainOrStop). */
  const lastSendErrorRef = useRef<string>('');
  // Track whether an RPC is in flight (to know when to drain)
  const rpcInFlightRef = useRef(false);
  // Timer ID for delayed drain after errors (cleared on queue reset / unmount)
  const drainTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // State refs for use in stable callbacks (avoids deps on isStreaming)
  const isStreamingRef = useRef(false);
  // Track the current agent turn's source so streaming handlers can separate heartbeat/cron/chat
  const currentSourceRef = useRef<ChatMessage['source'] | undefined>(undefined);
  // The server's id for the turn now streaming, learned from its own events (the
  // `chat` RPC cannot supply it — that promise resolves only AFTER the turn).
  // Stamped onto the optimistic assistant message so a `<suggest>` card keyed on
  // it survives the reload that replaces the message with the stored one.
  const currentTurnIdRef = useRef<string | undefined>(undefined);
  // Forward ref for sendRpc to break circular dependency with drainOrStop
  const sendRpcRef = useRef<UseChatReturn['sendMessage'] | undefined>(undefined);

  // Keep refs in sync with state
  isStreamingRef.current = isStreaming;

  // Keep agentId + conversationId in refs for stable callbacks
  const agentIdRef = useRef(agentId);
  agentIdRef.current = agentId;
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;

  // Fetch real conversation stats from server
  const refreshStats = useCallback(() => {
    fetchChatStats(agentIdRef.current, conversationIdRef.current ?? undefined).then(setStats).catch(() => {});
  }, []);

  // Load chat history from server on mount + on agentId/conversationId change.
  // conversationId is null until useConversations resolves the active id — wait
  // for it (render empty, not stuck loading) rather than fetch a bogus path.
  useEffect(() => {
    let cancelled = false;
    if (conversationId === null) {
      // No conversation selected yet — clear any previous agent's messages and
      // settle into an empty, non-loading state until the active id arrives.
      setMessages([]);
      setHasMore(false);
      nextPageRef.current = 2;
      setIsLoading(false);
      return () => { cancelled = true; };
    }
    setIsLoading(true);
    const endHistory = perf.start('chat:history');
    fetchChatHistory(1, PAGE_SIZE, agentId, conversationId)
      .then((resp) => {
        if (cancelled) return;
        endHistory(`${resp.messages.length} entries`);
        setMessages(chatEntriesToMessages(resp.messages));
        setHasMore(resp.pagination.hasMore);
        nextPageRef.current = 2;
      })
      .catch(() => {
        endHistory('error');
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
          // Settled, however it went: a failed read is still the end of "we have not looked yet", and a
          // caller waiting to send its first turn must not wait for ever on a server that answered 500.
          setLoadedFor(conversationId);
          const endStats = perf.start('chat:stats');
          fetchChatStats(agentId, conversationId).then((s) => { endStats(); setStats(s); }).catch(() => endStats('error'));
        }
      });
    return () => { cancelled = true; };
  }, [agentId, conversationId]);

  // A queued message, or a failed one with its Retry, lives in this page only: no reload of Walnut's own drops it.
  const heldSends = useLeanCallback(() => (messages.some((m) => m.queued || (m.failed && m.queueId != null))
    ? { what: 'A chat message not sent yet', where: '', lostOn: 'both' as const } : null), []);
  useEffect(() => holdUnsavedWork(heldSends), [heldSends]);

  // Helper: check if a streaming event belongs to this agent AND conversation.
  // Streaming events (text-delta/thinking/tool-*/response/error/history-updated/
  // compacting/compacted) all carry conversationId now — require both to match so
  // a background turn in another conversation can't bleed into this view.
  const isMine = useCallback((data: unknown): boolean => {
    const d = data as Record<string, unknown>;
    const eventAgentId = (d?.agentId as string | undefined) || 'general';
    if (eventAgentId !== agentIdRef.current) return false;
    const eventConvId = d?.conversationId as string | undefined;
    // Tolerate legacy events with no conversationId (treat as matching the active one).
    if (eventConvId === undefined) return true;
    return eventConvId === conversationIdRef.current;
  }, []);

  /** Latch this turn's server id from whichever of its events arrives first. */
  const noteTurnId = useCallback((data: unknown): string | undefined => {
    const t = (data as { turnId?: unknown } | undefined)?.turnId;
    if (typeof t === 'string' && t) currentTurnIdRef.current = t;
    return currentTurnIdRef.current;
  }, []);

  // Handle thinking blocks — insert before non-thinking blocks so thinking always renders first
  useEvent('agent:thinking', (data) => {
    if (!isMine(data)) return;
    const { text } = data as { text: string };
    // Some providers emit thinking blocks that carry only a signature (empty or
    // whitespace-only text) — those must not create an expandable-but-blank row.
    if (!text || !text.trim()) return;
    flushTextDelta();
    const src = currentSourceRef.current;
    const turnId = noteTurnId(data);
    setMessages((prev) =>
      upsertLastAssistant(prev, (blocks, content) => {
        // Find the insertion point: after existing thinking blocks, before everything else
        const firstNonThinking = blocks.findIndex((b) => b.type !== 'thinking');
        const insertAt = firstNonThinking === -1 ? blocks.length : firstNonThinking;
        const updated = [...blocks];
        updated.splice(insertAt, 0, { type: 'thinking', content: text });
        return { blocks: updated, content };
      }, src, turnId),
    );
  });

  // Handle streaming text deltas — batch via rAF to coalesce ~100 tokens/sec into ~60 renders/sec
  const textDeltaBuffer = useRef('');
  // The turn the buffered text belongs to, latched when the buffer starts.
  const textDeltaTurn = useRef<string | undefined>(undefined);
  const textDeltaRaf = useRef<number | null>(null);

  // Cancel pending rAF on unmount to avoid setState on unmounted component
  useEffect(() => {
    return () => {
      if (textDeltaRaf.current !== null) {
        cancelAnimationFrame(textDeltaRaf.current);
        textDeltaRaf.current = null;
      }
    };
  }, []);

  // Apply the buffered text now. Every handler that appends a block or a
  // message, or ends the turn, calls this first: text still waiting for its
  // frame when a tool call arrives in the same frame (or while the tab is
  // hidden and rAF is paused) otherwise lands AFTER that tool call and merges
  // into the next round's text block.
  const flushTextDelta = useCallback(() => {
    if (textDeltaRaf.current !== null) {
      cancelAnimationFrame(textDeltaRaf.current);
      textDeltaRaf.current = null;
    }
    const accumulated = textDeltaBuffer.current;
    textDeltaBuffer.current = '';
    if (!accumulated) return;

    const src = currentSourceRef.current;
    const turnId = textDeltaTurn.current;
    setMessages((prev) =>
      upsertLastAssistant(prev, (blocks, content) => {
        const last = blocks[blocks.length - 1];
        if (last && last.type === 'text') {
          return {
            blocks: [...blocks.slice(0, -1), { type: 'text', content: last.content + accumulated }],
            content: content + accumulated,
          };
        }
        return {
          blocks: [...blocks, { type: 'text', content: accumulated }],
          content: content + accumulated,
        };
      }, src, turnId),
    );
  }, []);

  useEvent('agent:text-delta', (data) => {
    if (!isMine(data)) return;
    const { delta, sessionId, source } = data as { delta: string; sessionId?: string; source?: string };
    if (sessionId) return;

    // Track the source of the current agent turn (heartbeat, cron, triage, etc.)
    if (source && !currentSourceRef.current) {
      currentSourceRef.current = source as ChatMessage['source'];
    }

    const turnId = noteTurnId(data);
    if (!textDeltaBuffer.current) textDeltaTurn.current = turnId;
    textDeltaBuffer.current += delta;

    if (textDeltaRaf.current === null) {
      textDeltaRaf.current = requestAnimationFrame(() => {
        textDeltaRaf.current = null;
        flushTextDelta();
      });
    }
  });

  // Handle tool call start
  useEvent('agent:tool-call', (data) => {
    if (!isMine(data)) return;
    flushTextDelta();
    const { toolName, input, toolUseId } = data as { toolName: string; input: Record<string, unknown>; toolUseId?: string };
    const src = currentSourceRef.current;
    const turnId = noteTurnId(data);
    setMessages((prev) => {
      // DUP-DEBUG: detect duplicate agent tool_call rendering. Mirror of the
      // session:tool-use guard in useSessionStream — same UI symptom, different
      // event source (main agent vs session).
      if (toolUseId) {
        for (const m of prev) {
          if (m.role !== 'assistant' || !m.blocks) continue;
          const dup = m.blocks.find((b) => b.type === 'tool_call' && b.toolUseId === toolUseId);
          if (dup) {
            log.warn('frontend', 'agent:tool-call DUPLICATE — toolUseId already in blocks', {
              toolUseId, toolName,
              existingStatus: dup.type === 'tool_call' ? dup.status : undefined,
            });
            break;
          }
        }
      }
      return upsertLastAssistant(prev, (blocks, content) => ({
        blocks: [...blocks, { type: 'tool_call', name: toolName, toolUseId, input, status: 'calling' }],
        content,
      }), src, turnId);
    });

    // A system notification when the agent asks a question, through the one exit for notices
    // outside the window (quiet holds it; the session shows the question as usual).
    if (toolName === 'user_ask') {
      const questions = input?.questions as Array<{ question?: string }> | undefined
      const firstQ = questions?.[0]?.question ?? 'The agent has a question for you'
      postSystemNotice({
        title: 'Agent has a question',
        // A desktop notification never shows a code or a password (src/core/credential-text.ts).
        body: withoutCredentials(firstQ).slice(0, 120),
        tag: `open-walnut-question-${toolUseId ?? Date.now()}`,
      })
    }
  });

  // Handle tool result — match by unique toolUseId for deterministic pairing.
  // Searches all messages (not just last) because sourced messages can interleave.
  useEvent('agent:tool-result', (data) => {
    if (!isMine(data)) return;
    const { toolName, result, toolUseId } = data as { toolName: string; result: string; toolUseId?: string };
    setMessages((prev) => {
      const updated = [...prev];
      for (let msgIdx = updated.length - 1; msgIdx >= 0; msgIdx--) {
        const msg = updated[msgIdx];
        if (msg.role !== 'assistant' || !msg.blocks) continue;
        const blocks = msg.blocks;
        for (let i = blocks.length - 1; i >= 0; i--) {
          const b = blocks[i];
          if (b.type !== 'tool_call' || b.status !== 'calling') continue;
          // Match by unique ID when available, fall back to name
          const match = toolUseId ? b.toolUseId === toolUseId : b.name === toolName;
          if (match) {
            const newBlocks = [...blocks];
            newBlocks[i] = { ...b, status: isToolResultError(result) ? 'error' : 'done', result };
            updated[msgIdx] = { ...msg, blocks: newBlocks };
            return updated;
          }
        }
      }
      return prev;
    });
  });

  // Handle tool activity indicators (keep transient spinner, skip session events)
  useEvent('agent:tool-activity', (data) => {
    if (!isMine(data)) return;
    const activity = data as ToolActivity & { sessionId?: string };
    if (activity.sessionId) return;
    setToolActivity(activity.status === 'done' ? null : activity);
  });

  // Handle inline subagent streaming — append blocks to the matching create_subagent tool call
  useEvent('agent:subagent-stream', (data) => {
    if (!isMine(data)) return;
    const { toolUseId, block } = data as { toolUseId: string; block: StreamingBlock };
    setMessages((prev) => {
      // Search backwards for the tool_call with matching toolUseId
      for (let msgIdx = prev.length - 1; msgIdx >= 0; msgIdx--) {
        const msg = prev[msgIdx];
        if (msg.role !== 'assistant' || !msg.blocks) continue;
        for (let i = msg.blocks.length - 1; i >= 0; i--) {
          const b = msg.blocks[i];
          if (b.type !== 'tool_call' || b.toolUseId !== toolUseId) continue;
          // Found matching tool call — append stream block
          const tcBlock = b as ToolCallBlock;
          const existingBlocks = tcBlock.streamBlocks ?? [];
          // Merge tool results with existing tool_calls by toolUseId
          let newStreamBlocks: StreamingBlock[];
          if (block.type === 'tool_call' && block.result !== undefined && !block.name) {
            // This is a tool result — merge with existing tool_call
            const targetIdx = existingBlocks.findIndex(
              (sb) => sb.type === 'tool_call' && sb.toolUseId === block.toolUseId,
            );
            if (targetIdx >= 0) {
              newStreamBlocks = [...existingBlocks];
              const existing = newStreamBlocks[targetIdx] as StreamingBlock & { type: 'tool_call' };
              newStreamBlocks[targetIdx] = {
                ...existing,
                result: block.result,
                status: isToolResultError(block.result) ? 'error' : 'done',
              };
            } else {
              newStreamBlocks = [...existingBlocks, block];
            }
          } else {
            newStreamBlocks = [...existingBlocks, block];
          }
          const newBlocks = [...msg.blocks];
          newBlocks[i] = { ...tcBlock, streamBlocks: newStreamBlocks };
          const updated = [...prev];
          updated[msgIdx] = { ...msg, blocks: newBlocks };
          return updated;
        }
      }
      return prev; // no matching tool call found
    });
  });

  // Handle final complete response
  useEvent('agent:response', (data) => {
    if (!isMine(data)) return;
    flushTextDelta();
    const { source, stats: piggybacked } = (data ?? {}) as { source?: string; stats?: ChatStats };
    setToolActivity(null);
    if (piggybacked) {
      setStats(piggybacked);
    } else {
      refreshStats();
    }

    // Safety net: force-close any stale 'calling' tool blocks (turn is complete)
    setMessages((prev) => closeStaleToolCalls(prev, 'done'));

    // Retroactively tag the streaming assistant message with its source
    // (heartbeat/cron/triage text-deltas may create the message before source is known)
    if (source) {
      const typedSource = source as ChatMessage['source'];
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant' && !last.source) {
          return [...prev.slice(0, -1), { ...last, source: typedSource }];
        }
        return prev;
      });
    }

    // Clear source + turn refs — this turn is complete
    currentSourceRef.current = undefined;
    currentTurnIdRef.current = undefined;

    // If RPC is in flight, .then() will call drainOrStop when it resolves.
    // If no RPC (cron/triage), drain or stop now.
    if (!rpcInFlightRef.current) {
      drainOrStop();
    }
  });

  // Handle cron chat messages — show scheduled job triggers in chat (General only)
  useEvent('cron:chat-message', (data) => {
    if (agentIdRef.current !== 'general') return;
    flushTextDelta();
    const { content, jobName, timestamp, agentWillRespond } = data as {
      content: string; jobName: string; timestamp: string; agentWillRespond?: boolean;
    };
    setMessages((prev) => [
      ...prev,
      {
        key: nextMessageKey(),
        role: 'user',
        content,
        timestamp,
        source: 'cron',
        cronJobName: jobName,
      },
    ]);
    // Only show streaming indicator when agent will actually respond (wakeMode 'now')
    if (agentWillRespond) {
      setIsStreaming(true);
    }
  });

  // Handle session results — show completed session output in chat (General only)
  useEvent('session:result', (data) => {
    if (agentIdRef.current !== 'general') return;
    flushTextDelta();
    const { result: last, answerBefore, taskId: eventTaskId, isError,
            taskTitle, taskProject } = data as {
      result?: string; answerBefore?: string[]; taskId?: string; sessionId?: string; isError?: boolean;
      taskTitle?: string; taskProject?: string;
    };
    if (!last || isError) return;
    // The turn's whole answer: a reply it had ended on before a Stop hook's note, then what it added.
    const result = [...(answerBefore ?? []), last].join('\n\n');
    const prefix = '**Session Result**';
    const taskRef = eventTaskId ? buildTaskRef(eventTaskId, taskTitle, taskProject) : null;
    const content = taskRef
      ? `${prefix} (${taskRef}):\n\n${result}`
      : `${prefix}:\n\n${result}`;
    setMessages((prev) => [...prev, {
      key: nextMessageKey(),
      role: 'assistant', content, blocks: [{ type: 'text', content }],
      source: 'session',
      notification: true,
    }]);
  });

  // Handle chat:history-updated — server pushes compact notifications (triage, subagent)
  useEvent('chat:history-updated', (data) => {
    if (!isMine(data)) return;
    flushTextDelta();
    const { entry } = data as {
      entry?: { role: 'user' | 'assistant'; content: string; source?: string; notification?: boolean; taskId?: string; timestamp?: string };
    };
    if (!entry || !entry.content) return;
    setMessages((prev) => [...prev, {
      key: nextMessageKey(),
      role: entry.role,
      content: entry.content,
      timestamp: entry.timestamp,
      source: entry.source as ChatMessage['source'],
      notification: entry.notification,
    }]);
  });

  // Re-fetch chat history on WebSocket reconnect.
  // During disconnect, the agent may have completed or the user refreshed mid-processing.
  // Without this, main chat shows stale React state (session chat already has this).
  // Hidden tabs defer the fetches until shown (reconnect hits every open tab at once).
  useEvent('_ws:reconnected', () => {
    runWhenVisible('use-chat:reconnect', () => {
      fetchChatHistory(1, PAGE_SIZE, agentIdRef.current, conversationIdRef.current ?? undefined)
        .then((resp) => {
          // What the server does not have yet stays: a send on its way, a queued or a failed one.
          setMessages((prev) => withUnsettled(chatEntriesToMessages(resp.messages), prev));
          setHasMore(resp.pagination.hasMore);
          nextPageRef.current = 2;
        })
        .catch(() => {});
      refreshStats();
    });
    // Reset streaming state — the turn may have completed during disconnect
    setIsStreaming(false);
    setToolActivity(null);
  });

  // Handle errors — don't clear queue; after a delay, drain remaining queued messages
  useEvent('agent:error', (data) => {
    if (!isMine(data)) return;
    flushTextDelta();
    setToolActivity(null);

    // Safety net: force-close stale 'calling' blocks (tool may have succeeded, result was lost)
    setMessages((prev) => closeStaleToolCalls(prev, 'done'));

    // The error text itself arrives as a durable `chat:history-updated` entry
    // (source 'agent-error') which renders as a collapsed row; the toaster
    // subscribes to this event separately. Keep queue processing independent so
    // one failed turn does not strand later messages.
    if (queueRef.current.length > 0) {
      drainTimerRef.current = setTimeout(() => { drainTimerRef.current = null; drainOrStop(); }, 1500);
    } else {
      setIsStreaming(false);
    }
  });

  // Handle compaction lifecycle
  useEvent('chat:compacting', (data) => {
    if (!isMine(data)) return;
    flushTextDelta();
    setIsCompacting(true);
    // Insert a placeholder message at the current position in chat.
    // New messages sent during compaction appear BELOW this spinner.
    setMessages((prev) => [...prev, {
      key: nextMessageKey(),
      role: 'assistant',
      content: 'Compacting conversation history…',
      source: 'compacting' as ChatMessage['source'],
      notification: true,
      timestamp: new Date().toISOString(),
    }]);
  });

  useEvent('chat:compacted', (data) => {
    if (!isMine(data)) return;
    setIsCompacting(false);
    const { divider } = data as { divider?: string };
    // Only reset pagination when actual compaction occurred (has divider).
    // A no-op compaction (empty payload) should not discard scroll-back state.
    if (divider) {
      refreshStats();
      setHasMore(false);
      nextPageRef.current = 2;
    }
    // Replace the compacting placeholder with the final divider (or remove it)
    setMessages((prev) => {
      const without = prev.filter((m) => m.source !== 'compacting');
      if (divider) {
        // Count non-compacting messages before the placeholder to find the
        // correct insertion index in the filtered array (avoids off-by-one
        // since `without` has one fewer element than `prev`).
        const placeholderIdx = prev.findIndex((m) => m.source === 'compacting');
        const insertIdx = placeholderIdx >= 0
          ? prev.slice(0, placeholderIdx).filter((m) => m.source !== 'compacting').length
          : without.length;
        const dividerMsg: ChatMessage = {
          key: nextMessageKey(),
          role: 'assistant',
          content: divider,
          source: 'compaction' as ChatMessage['source'],
          notification: true,
          timestamp: new Date().toISOString(),
        };
        return [...without.slice(0, insertIdx), dividerMsg, ...without.slice(insertIdx)];
      }
      return without;
    });
  });

  /** Clear all queued messages from state and ref */
  const clearQueue = useCallback(() => {
    if (drainTimerRef.current) { clearTimeout(drainTimerRef.current); drainTimerRef.current = null; }
    queueRef.current = [];
    setQueueCount(0);
    setMessages((prev) => prev.filter((m) => !m.queued));
  }, []);

  /** Cancel a single queued message by its queueId */
  const cancelQueuedMessage = useCallback((queueId: number) => {
    queueRef.current = queueRef.current.filter((item) => item.id !== queueId);
    setQueueCount(queueRef.current.length);
    setMessages((prev) => prev.filter((m) => !(m.queued && m.queueId === queueId)));
  }, []);

  /** A queued send that was refused: its bubble says why and keeps what it carries for Retry. */
  const failedSendsRef = useRef(new Map<number, QueuedChatSend>());
  const markQueuedFailed = useLeanCallback((send: QueuedChatSend, reason: string) => {
    failedSendsRef.current.set(send.id, send);
    setMessages((prev) => prev.map((m) => (m.queueId === send.id && m.role === 'user' ? { ...m, queued: false, sending: undefined, failed: reason || 'Send failed' } : m)));
  }, []);

  /** A send settled: its bubble (found by `mine`) is no longer on its way. */
  const settleBubble = useLeanCallback((mine: (m: ChatMessage) => boolean, failed?: string) => {
    setMessages((prev) => prev.map((m) => (m.role === 'user' && m.sending && mine(m) ? { ...m, sending: undefined, ...(failed ? { failed } : {}) } : m)));
  }, []);

  /** Drain the next queued message, or set isStreaming=false if queue is empty */
  const drainOrStop = useCallback(() => {
    if (queueRef.current.length > 0) {
      const next = queueRef.current.shift()!;
      setQueueCount(queueRef.current.length);
      // Remove queued badge from the first matching message (by queueId)
      setMessages((prev) => {
        let found = false;
        return prev.map((m) => {
          if (!found && m.queued && m.queueId === next.id) {
            found = true;
            return { ...m, queued: false, sending: true };
          }
          return m;
        });
      });
      void sendRpcRef.current?.(next.text, next.taskContext, next.images, undefined, next.mode, next.planModeFirst, next.planModeOff)
        .then((outcome) => { if (outcome === 'failed') markQueuedFailed(next, lastSendErrorRef.current); else settleBubble((m) => m.queueId === next.id); });
    } else {
      setIsStreaming(false);
    }
  }, [markQueuedFailed, settleBubble]);

  /** Sends the server has not said it wrote down yet, by the id each carries. */
  const awaitingAcceptRef = useRef(new Map<string, () => void>());
  useEvent('chat:accepted', (data) => { awaitingAcceptRef.current.get((data as { sendId?: string })?.sendId ?? '')?.(); });

  const saidBefore = useLeanCallback((text: string) => endRun(messages, text), []);

  /**
   * Send a message via RPC (not queued). Answers `sent` or `failed` when its turn ends; never
   * rejects. `onAccepted`: the server wrote the message down, long before that.
   */
  const sendRpc = useCallback((text: string, taskContext?: TaskContext, images?: ImageAttachment[], source?: string, mode?: 'plan', planModeFirst?: boolean, planModeOff?: boolean, onAccepted?: () => void): Promise<'sent' | 'failed'> => {
    setIsStreaming(true);
    rpcInFlightRef.current = true;
    // User-initiated chat — clear source so streaming goes into an unsourced assistant message
    currentSourceRef.current = undefined;

    const currentAgentId = agentIdRef.current;
    // Capture the conversation alongside the agent: the RPC may settle after
    // the user switches conversation, and the catch below must attribute the
    // failure to the conversation the message was SENT to, not the live one.
    const currentConversationId = conversationIdRef.current;
    const payload: Record<string, unknown> = { message: text, agentId: currentAgentId };
    if (currentConversationId) {
      payload.conversationId = currentConversationId;
    }
    if (taskContext) {
      payload.taskContext = taskContext;
    }
    if (source) {
      payload.source = source;
    }
    if (mode === 'plan') {
      payload.mode = mode;
      if (planModeFirst) payload.planModeFirst = true;
    } else if (planModeOff) {
      payload.planModeOff = true;
    }

    // Attachments upload over HTTP first, then the RPC carries only refs —
    // base64 on a WS frame trips the 4MB cap and `ws` closes the socket (1009).
    // See api/image-upload.ts. Oversized pastes spill to disk the same way
    // (paste-spill.ts). Either failing lands in the same catch below.
    const sentAt = Date.now();
    let accepted = false;
    const sendId = mintOpId();
    awaitingAcceptRef.current.set(sendId, () => { accepted = true; onAccepted?.(); });
    const before = saidBefore(text); // read before this send's bubble is drawn as sent
    let sentText = text;
    return Promise.all([buildImageRefsPayload(images), spillOversizedText(text)])
      .then(([imagePayload, finalText]) => {
        sentText = finalText;
        return wsClient.sendRpc('chat', withSendTestRun({ ...payload, sendId, message: finalText, ...imagePayload }));
      })
      // Cut by a restart: the server writes the message down before its turn runs, so it may have
      // it. Asked once it is back; a message it has is sent, and never given back to be sent twice.
      .catch(async (e: Error) => {
        if (e.message !== 'WebSocket disconnected') throw e; // api/ws.ts: any other failure never went out
        if (accepted) return;
        const kept = await serverKeptSend(
          () => fetchChatHistory(1, PAGE_SIZE, currentAgentId, currentConversationId ?? undefined).then((r) => chatEntriesToMessages(r.messages)),
          sentText, sentAt, before,
        );
        if (!kept) throw e;
      })
      .then((): 'sent' => {
        rpcInFlightRef.current = false;
        drainOrStop();
        return 'sent';
      })
      .catch((e: Error): 'failed' => {
        rpcInFlightRef.current = false;
        lastSendErrorRef.current = e.message;
        notify({
          kind: 'operation-error',
          toastReason: 'failure', severity: 'error',
          title: 'Chat Error',
          body: e.message,
          persistent: true,
          dedupKey: `chat-rpc:${currentAgentId}:${currentConversationId ?? 'unknown'}:${e.message}`,
        });
        // Don't clear queue on RPC error — drain remaining after delay
        if (queueRef.current.length > 0) {
          drainTimerRef.current = setTimeout(() => { drainTimerRef.current = null; drainOrStop(); }, 1500);
        } else {
          setIsStreaming(false);
        }
        return 'failed';
      })
      .finally(() => { awaitingAcceptRef.current.delete(sendId); });
  }, [drainOrStop, notify]);
  sendRpcRef.current = sendRpc;

  const sendMessage = useCallback(async (text: string, taskContext?: TaskContext, images?: ImageAttachment[], source?: string, mode?: 'plan', planModeFirst?: boolean, planModeOff?: boolean): Promise<ChatSendOutcome> => {
    // The streamed text goes in before the bubble, never after it.
    flushTextDelta();
    if (isStreamingRef.current) {
      if (queueRef.current.length >= MAX_QUEUE_SIZE) return 'dropped';
      const queueId = ++queueIdCounter.current;
      const userMsg: ChatMessage = {
        key: nextMessageKey(),
        role: 'user', content: text, taskContext, images,
        timestamp: new Date().toISOString(), queued: true, queueId,
        ...(source ? { source: source as ChatMessage['source'] } : {}),
      };
      setMessages((prev) => [...prev, userMsg]);
      queueRef.current.push({ id: queueId, text, taskContext, images, mode, planModeFirst, planModeOff });
      setQueueCount(queueRef.current.length);
      return 'queued';
    }

    // Immediate send
    const userMsg: ChatMessage = {
      key: nextMessageKey(), role: 'user', content: text, taskContext, images,
      timestamp: new Date().toISOString(), sending: true,
      ...(source ? { source: source as ChatMessage['source'] } : {}),
    };
    // A failed send whose words went back to the box (no Retry of its own) goes once he sends again.
    setMessages((prev) => [...prev.filter((m) => !m.failed || m.queueId != null), userMsg]);
    // Sent once the server has it, not when the turn ends: until this answers, the box keeps the words
    // as its draft, and a reload during the answer would show them in the chat and in the box.
    const outcome = await new Promise<'sent' | 'failed'>((settle) => {
      void sendRpc(text, taskContext, images, source, mode, planModeFirst, planModeOff, () => settle('sent')).then(settle);
    });
    settleBubble((m) => m.key === userMsg.key, outcome === 'failed' ? lastSendErrorRef.current || 'Send failed' : undefined);
    return outcome;
  }, [sendRpc, flushTextDelta, settleBubble]);

  const retryFailedMessage = useLeanCallback((queueId: number) => {
    const send = failedSendsRef.current.get(queueId);
    if (!send) return;
    failedSendsRef.current.delete(queueId);
    if (isStreamingRef.current) {
      queueRef.current.push(send);
      setQueueCount(queueRef.current.length);
      setMessages((prev) => prev.map((m) => (m.queueId === queueId && m.role === 'user' ? { ...m, failed: undefined, queued: true } : m)));
      return;
    }
    setMessages((prev) => prev.map((m) => (m.queueId === queueId && m.role === 'user' ? { ...m, failed: undefined, sending: true } : m)));
    void sendRpc(send.text, send.taskContext, send.images, undefined, send.mode, send.planModeFirst, send.planModeOff)
      .then((outcome) => { if (outcome === 'failed') markQueuedFailed(send, lastSendErrorRef.current); else settleBubble((m) => m.queueId === queueId); });
  }, [sendRpc, markQueuedFailed, settleBubble]);

  const clearMessages = useCallback(() => {
    flushTextDelta();
    clearChatHistory(agentIdRef.current, conversationIdRef.current ?? undefined).catch(() => {});
    clearQueue();
    setMessages([]);
    setHasMore(false);
    nextPageRef.current = 2;
  }, [clearQueue, flushTextDelta]);

  const addLocalMessage = useCallback((content: string, source?: ChatMessage['source']) => {
    flushTextDelta();
    setMessages((prev) => [...prev, {
      key: nextMessageKey(),
      role: 'assistant',
      content,
      blocks: [{ type: 'text', content }],
      source,
      timestamp: new Date().toISOString(),
    }]);
  }, [flushTextDelta]);

  const stopGeneration = useCallback(() => {
    clearQueue();
    const stopPayload: Record<string, unknown> = { agentId: agentIdRef.current };
    if (conversationIdRef.current) stopPayload.conversationId = conversationIdRef.current;
    wsClient.sendRpc('chat:stop', stopPayload).catch(() => {});
  }, [clearQueue]);

  const loadOlderMessages = useCallback(() => {
    if (isLoadingOlder || !hasMore) return;
    setIsLoadingOlder(true);
    const page = nextPageRef.current;
    fetchChatHistory(page, PAGE_SIZE, agentIdRef.current, conversationIdRef.current ?? undefined)
      .then((resp) => {
        const older = chatEntriesToMessages(resp.messages);
        // Signal ChatPanel that we're prepending so it preserves scroll position
        prependedRef.current = true;
        setMessages((prev) => [...older, ...prev]);
        setHasMore(resp.pagination.hasMore);
        nextPageRef.current = page + 1;
      })
      .catch(() => {})
      .finally(() => setIsLoadingOlder(false));
  }, [isLoadingOlder, hasMore]);

  // A named conversation whose history has not settled counts as loading (see `loadedFor`). Without the
  // second clause a caller can act on the render where the id has arrived and the fetch has not started.
  const loading = isLoading || (conversationId !== null && loadedFor !== conversationId);

  return { messages, isStreaming, isCompacting, toolActivity, isLoading: loading, stats, queueCount, hasMore, isLoadingOlder, prependedRef, sendMessage, clearMessages, addLocalMessage, stopGeneration, cancelQueuedMessage, retryFailedMessage, clearQueue, loadOlderMessages };
}
