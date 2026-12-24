/**
 * Session cache — module-level singleton that tracks history + streaming state
 * for all visited sessions. Global WS listeners accumulate events for tracked
 * sessions in the background so switching back is instant (0ms from cache).
 *
 * Import this module to auto-register the listeners (runs once at import time).
 */

// WHY global listeners? React hooks unmount when user navigates away from a session.
// Without a global accumulator, WS events for background sessions are lost.
// The server already broadcasts ALL session events to all clients — we just
// stop discarding events for non-current sessions and accumulate them here.

import { wsClient } from '@/api/ws';
import { serverClockNow } from '@/utils/server-clock';
import { toolResultFailed } from '@/api/chat';
import { sessionErrorTellsPerson } from '../../../src/core/sessions/session-error-told';
import {
  applyMainTextDelta,
  appendMainThinking,
  bornAtOf,
  carryBornAt,
  noteBornAt,
  takeSnapshotBirths,
  appendLaneText,
  appendLaneThinking,
  appendToolCall,
  findToolCall,
  backfillToolResult,
  appendSystemBlock,
  appendUserLineBlock, markReplyStays,
  appendPermissionBlock,
  resolvePermissionBlock,
  flushMainTextBuffer,
  flushMainTextForInterrupt,
  lastMainLaneText,
  lastMainLaneIndex,
  type StreamingBlock,
} from '@/stream/stream-reducer';
import type { SessionHistoryMessage } from '@/types/session';
import { fetchSessionHistory, HISTORY_TAIL_LIMIT } from '@/api/sessions';
import { ApiError } from '@/api/client';
import { isComingBackCode } from '@/api/files';
import { promoteCompletedBlocks, buildIdOnlyEvidence, type DeltaEvidence } from './promote-blocks';
import { getFinishedAgentIds } from './finished-agents-store';
import { noteSentBack } from '@/stream/sent-back';
import { computeHistoryAnchor, collectUnsettledIds } from '@/hooks/history-anchor';
import { planDeltaMerge, foldFullPayload, boundaryAfterFold, boundaryAfterDelta, earlierAfterFold, earlierAfterDelta, initialTextAfter, keptOverUnreadSources } from '@/hooks/history-merge';
import type { HistoryGap } from '@/hooks/history-gap';
import { recordFlight, trimStreamEvent } from '@/stream/flight-recorder';
import { tracePhase } from '@/utils/main-thread-tracer';
import { runWhenVisible } from '@/utils/page-visibility';
import { idbSetHistory, idbDeleteHistory } from './history-idb';
import { forgetWrittenRead } from './written-replies-kept';
import { forgetWrittenAnswers } from './written-answers';
import { log } from '@/utils/log';
import { registerPageVital } from '@/utils/page-vitals';
import { retainedKB } from '@/utils/retained-size';

const MAX_CACHED = 20;
/**
 * Messages the history cache may hold across all sessions. The count bound alone let a few
 * whole whale histories (3,000+ messages each, after "Load earlier") sit in memory long after
 * their columns closed. 8,000 is 20 sessions of the 400-message tail a column loads; the
 * session just written is always kept, however long it is.
 */
export const MAX_CACHED_MESSAGES = 8_000;

// ── History cache (LRU via Map insertion order) ──────────────────────────────

export interface CachedHistory {
  messages: SessionHistoryMessage[];
  forkBoundaryIndex?: number;
  /** The fork's earlier part is in its source: `messages` begins where the fork does (api/sessions.ts). */
  earlierInSource?: boolean;
  msgCount: number;
  /** Messages hidden BEFORE messages[0] (lazy tail load — msgCount counts them).
   *  Undefined/0 = full history. Must ride every cache write or the delta
   *  length-guard sees a mismatched count space and rebuilds forever. */
  baseOffset?: number;
  /** The session's TRUE first user message (server-computed from the full
   *  parse). messages[0] here may be mid-conversation (tail slice) — the pinned
   *  "Initial Prompt" bubble must come from this field, never from the head. */
  initialUserText?: string;
  /** Stretches missing from inside `messages` (history-gap.ts). */
  gaps?: HistoryGap[];
}

const historyCache = new Map<string, CachedHistory>();

/** Messages held by the history cache, all sessions together. */
export function historyCacheMessageCount(): number {
  let n = 0;
  for (const h of historyCache.values()) n += h.messages.length;
  return n;
}
registerPageVital('historySessions', () => historyCache.size);
registerPageVital('historyMsgs', historyCacheMessageCount);
// How much text each store holds (utils/retained-size.ts), so one that keeps growing names itself.
registerPageVital('historyKB', () => retainedKB([...historyCache.values()]));
registerPageVital('streamSessions', () => streamStates.size);
registerPageVital('streamBlocks', () => { let n = 0; for (const s of streamStates.values()) n += s.blocks.length; return n; });
registerPageVital('streamKB', () => retainedKB([...streamStates.values()]));
registerPageVital('subagentKB', () => retainedKB([...subagentCache.values()]));

function historyCacheSet(sid: string, data: CachedHistory): void {
  // Delete first so re-insert moves it to the end (most-recently-used)
  historyCache.delete(sid);
  historyCache.set(sid, data);
  // Least recently used out first, never the one just written, until both bounds hold.
  let held = historyCacheMessageCount();
  for (const [key, entry] of historyCache) {
    if ((historyCache.size <= MAX_CACHED && held <= MAX_CACHED_MESSAGES) || key === sid) break;
    historyCache.delete(key);
    held -= entry.messages.length;
  }
  // Write-through to the reload-surviving tier (debounced, fire-and-forget):
  // every history consumer funnels here, so IndexedDB stays as fresh as the
  // memory cache without any consumer knowing it exists.
  idbSetHistory(sid, data);
}

export function getHistoryCache(sid: string): CachedHistory | undefined {
  return historyCache.get(sid);
}

export function setHistoryCache(sid: string, data: CachedHistory): void {
  const cursorBefore = historyCache.get(sid)?.msgCount;
  historyCacheSet(sid, data);
  // The open chat's read stands in for this cache's own at a turn's end (readsTurnEnds): the
  // stream blocks it proves absorbed go here, as the background delta's would. Without this the
  // stream state of a chat kept open only grew (2026-12-13, task 9bceb9f2, review of d7ddd88323).
  if (!turnEndReaders.has(sid) || !streamStates.get(sid)?.blocks.length) return;
  // The rows past the cursor the cache held are this write's new ones (the background delta's
  // rows): an earlier page loaded in front moves no cursor and brings none. A first write has no
  // cursor to go by, and proves blocks by id only.
  const added = cursorBefore === undefined ? 0 : Math.max(0, data.msgCount - cursorBefore);
  gcAbsorbedBlocks(sid, added ? data.messages.slice(-added) : [], buildIdOnlyEvidence(data.messages));
}

/**
 * Drop ONE session's client-side caches — history (memory + IndexedDB), the
 * streaming block state, and the replies as written its last chat read
 * (written-replies-kept.ts). Called after an in-place rewind: the transcript was
 * truncated under the same session id, so every cached copy is now stale and
 * would otherwise shadow the shorter history (or re-render absorbed streaming
 * blocks whose evidence was cut away) on the next mount.
 */
export function clearSessionCaches(sid: string): void {
  historyCache.delete(sid);
  streamStates.delete(sid);
  forgetWrittenRead(sid);
  forgetWrittenAnswers(sid);
  void idbDeleteHistory(sid);
}

// ── Streaming state cache ────────────────────────────────────────────────────

export interface StreamState {
  /** APPEND-ONLY — reconciliation never deletes blocks; the render filter
   *  (stream/render-filter.ts) hides absorbed ones at render time. Physical
   *  removal is clearStreamState (all-or-nothing), so indices stay stable. */
  blocks: StreamingBlock[];
  textBuffer: string;
  isStreaming: boolean;
  /** MERGE boundary (not a deletion cursor): blocks[0..completedLen) belong to
   *  finished turns — the next turn's deltas must open new blocks, never
   *  rewrite these (stream-reducer liveness rule). */
  completedLen: number;
  /** Main-lane deltas of ONE kind and ONE message not folded into `blocks` yet
   *  (see bufferMainDelta). Never read it directly: every reader goes through
   *  settled(), which folds it in first. */
  pending?: PendingDelta;
}

/** A run of consecutive main-lane deltas of one kind and one msgId. Folding the
 *  run in one step gives the same blocks as folding each delta (the reducer only
 *  ever merges a same-kind, same-message delta into the block the previous one
 *  wrote), so the cache does that once per run instead of once per delta. */
interface PendingDelta {
  kind: 'text' | 'thinking';
  msgId: string | undefined;
  text: string;
  /** When the run's first delta came (serverClockNow): the birth of a block the fold opens. */
  at: number;
}

/** Server snapshot returned by the `session:stream-subscribe` RPC — the single
 *  declaration (useSessionStream imports it; keep in sync with the server's
 *  SessionStreamBuffer.snapshot()). */
export interface StreamSnapshot {
  blocks: StreamingBlock[];
  isStreaming: boolean;
  /** Server-authoritative count of leading blocks that belong to finished turns.
   *  MUST be preferred over deriving from isStreaming: a snapshot taken between
   *  the next turn's markStreaming and its first delta carries the PREVIOUS
   *  turn's blocks with isStreaming=true — deriving mislabels them "live". */
  completedLen?: number;
  /** Each block's birth on the server's clock, by index (null: none). See the server's
   *  StreamSnapshot.births; taken by stream-reducer.ts takeSnapshotBirths. */
  births?: Array<number | null>;
  /** Monotonic server-side mutation counter for this session's buffer
   *  (0 = no buffer). Seq-based adoption compares this against the
   *  last-applied seq instead of guessing freshness from block lengths. */
  seq?: number;
  /** The server heard the last turn end and nothing since (src/web/session-stream-buffer.ts). */
  turnOver?: true;
}

const streamStates = new Map<string, StreamState>();
const trackedSessions = new Set<string>();

/** Start tracking a session — global WS listeners will accumulate its events. */
export function trackSession(sid: string): void {
  trackedSessions.add(sid);
  // LRU eviction: if over limit, drop the oldest tracked session
  if (trackedSessions.size > MAX_CACHED) {
    const oldest = trackedSessions.values().next().value;
    if (oldest) {
      trackedSessions.delete(oldest);
      streamStates.delete(oldest);
      historyCache.delete(oldest);
    }
  }
}

export function getStreamState(sid: string): StreamState | undefined {
  const state = streamStates.get(sid);
  if (state) settle(state);
  return state;
}

export function clearStreamState(sid: string): void {
  streamStates.delete(sid);
}

/** Seed the streaming cache from a server snapshot (stream-subscribe RPC). */
export function initStreamState(
  sid: string,
  blocks: StreamingBlock[],
  isStreaming: boolean,
  completedLen?: number,
): void {
  // Reconstruct textBuffer from the last MAIN-lane text block so future
  // text-delta events append correctly (textBuffer must equal that block's
  // content for continuity). Subagent-lane blocks (parentToolUseId set) never
  // participate in the main accumulator.
  // Live-turn blocks only: a finished turn's final text must never seed the
  // accumulator, or the next turn's first delta appends to the OLD answer
  // (inc-1786678797966 — one block rendering "<previous answer><new answer>").
  const boundary = completedLen ?? (isStreaming ? 0 : blocks.length);
  const lastText = lastMainLaneText(blocks, boundary);
  streamStates.set(sid, {
    // Each copy keeps its block's birth; one with none takes the one this cache noted (carryBornAt).
    blocks: carryBornAt(streamStates.get(sid)?.blocks, blocks.map((b) => noteBornAt({ ...b }, bornAtOf(b)))),
    textBuffer: lastText ? lastText.content : '',
    isStreaming,
    // Prefer the server-authoritative boundary (snapshot.completedLen): a
    // snapshot taken between the next turn's markStreaming and its first delta
    // holds the PREVIOUS turn's blocks with isStreaming=true — deriving from
    // isStreaming would mislabel them "live". Legacy fallback keeps the old rule.
    completedLen: boundary,
  });
}

/**
 * GC absorbed blocks (single-timeline model): the cache is a background
 * accumulator — nothing renders from here directly, so it can safely drop
 * blocks PROVEN absorbed by persisted history (same evidence rules as the
 * render filter; kept blocks re-attempt on the next delta). This bounds memory
 * for background sessions and keeps cache hits small; correctness never
 * depends on it. An empty delta with no fullEvidence proves nothing → no-op.
 */
function gcAbsorbedBlocks(sid: string, delta: SessionHistoryMessage[], fullEvidence?: DeltaEvidence): void {
  const state = streamStates.get(sid);
  if (state) settle(state);
  if (!state || state.blocks.length === 0) return;
  // Live-tail guard (mirrors render-filter): while streaming, the last
  // main-lane block is still accumulating — a partial-content/known-msgId
  // match against history must not GC it mid-accumulation.
  const liveTail = state.isStreaming ? lastMainLaneIndex(state.blocks) : -1;
  const boundary = liveTail >= 0 ? liveTail : state.blocks.length;
  // Orphan finished-agent ids (nested agents with no history row) — same
  // evidence the render filter uses; fetchSessionHistory already unioned this
  // session's server-reported ids into the store before we got here.
  const { kept, removed } = promoteCompletedBlocks(state.blocks, delta, boundary, fullEvidence, getFinishedAgentIds(sid));
  if (removed === 0) return;
  if (kept.length === 0 && !state.isStreaming) {
    streamStates.delete(sid);
    return;
  }
  const keptRefs = new Set(kept);
  const removedBefore = state.blocks.slice(0, state.completedLen).filter((b) => !keptRefs.has(b)).length;
  state.blocks = kept;
  // Shift the merge boundary by the blocks removed BEFORE it only: id evidence
  // (a retry notice's raw copies included) can absorb live-turn blocks, and
  // counting those would re-open finished blocks to merging (TURN LIVENESS).
  state.completedLen = Math.max(0, state.completedLen - removedBefore);
}

// ── Global WS listeners (registered once at module load) ─────────────────────

/** Flush accumulated text into the last LIVE main-lane text block (or create
 *  one) — reducer semantics (single copy in stream-reducer.ts). */
function flushText(state: StreamState): void {
  state.blocks = flushMainTextBuffer(state.blocks, state.textBuffer, state.completedLen);
}

/** Flush because a CARD is about to interrupt the text (tool / system /
 *  permission). Unlike flushText this keeps an unfinished markup construct in the
 *  accumulator so it renders whole in the block after the card — see
 *  flushMainTextForInterrupt. Turn-end paths keep using flushText. */
function interruptText(state: StreamState): void {
  const msgId = lastMainLaneText(state.blocks, state.completedLen)?.msgId;
  const { blocks, carry } = flushMainTextForInterrupt(state.blocks, state.textBuffer, msgId, state.completedLen);
  state.blocks = blocks;
  state.textBuffer = carry;
}

function ensureState(sid: string): StreamState {
  let s = streamStates.get(sid);
  if (!s) {
    s = { blocks: [], textBuffer: '', isStreaming: false, completedLen: 0 };
    streamStates.set(sid, s);
  }
  return s;
}

/** Fold the pending delta run into blocks (reducer semantics, one step). */
function settle(state: StreamState): void {
  const p = state.pending;
  if (!p) return;
  state.pending = undefined;
  const opened = state.blocks.length;
  if (p.kind === 'text') {
    const next = applyMainTextDelta(state.blocks, state.textBuffer, p.text, p.msgId, state.completedLen);
    state.blocks = next.blocks;
    state.textBuffer = next.textBuffer;
  } else {
    state.blocks = appendMainThinking(state.blocks, p.text, p.msgId, state.completedLen);
  }
  // A block the fold opened was born at the run's first delta, not at the fold.
  if (state.blocks.length > opened) noteBornAt(state.blocks[state.blocks.length - 1], p.at);
}

/** The session's state with every earlier delta folded in: what every handler
 *  other than a main-lane delta starts from, so events keep their order. */
function settledState(sid: string): StreamState {
  const state = ensureState(sid);
  settle(state);
  return state;
}

/**
 * Buffer a main-lane text or thinking delta. A stream sends 10 to 40 characters
 * per delta, about 20 a second; folding each one copied the whole blocks array
 * and built a new block, and that garbage is what grew a WebKit page's memory
 * while a session streamed (WebKit's allocator keeps the pages a collection
 * frees). Consecutive deltas of the same kind and message only extend one
 * string here; the run is folded once, when anything else happens to the
 * session or anyone reads its state.
 */
function bufferMainDelta(state: StreamState, kind: PendingDelta['kind'], delta: string, msgId: string | undefined): void {
  const p = state.pending;
  if (p && p.kind === kind && p.msgId === msgId) {
    p.text += delta;
    return;
  }
  settle(state);
  state.pending = { kind, msgId, text: delta, at: serverClockNow() };
}

/** Tracks in-flight background fetches to avoid duplicate HTTP requests. */
const inflightBgFetches = new Set<string>();

/**
 * Sessions an open chat on a shown page reads at each turn's end itself (SessionChatHistory's
 * coalesced read, which writes this cache through setHistoryCache, where the stream blocks it
 * proves absorbed are reclaimed): the
 * background delta below would be the same read again. 2026-12-12 (task 9bceb9f2): on a loaded
 * runner a send read its open chat's history three times, this cache's delta at the batch's end
 * beside the chat's own two.
 */
const turnEndReaders = new Map<string, number>();

/** The caller reads `sid` at each turn's end until it calls the release. */
export function readsTurnEnds(sid: string): () => void {
  turnEndReaders.set(sid, (turnEndReaders.get(sid) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const n = (turnEndReaders.get(sid) ?? 1) - 1;
    if (n > 0) turnEndReaders.set(sid, n); else turnEndReaders.delete(sid);
  };
}

function registerGlobalListeners(): void {
  // Every session event is flight-recorded BEFORE its handler runs — the ring
  // buffer is the replay input for tests/web/chat-lab/ when the render-filter
  // tripwire fires (see flight-recorder.ts).
  function onSessionEvent(name: string, cb: (data: unknown) => void): void {
    wsClient.onEvent(name, (data: unknown) => {
      const sid = (data as { sessionId?: string })?.sessionId;
      if (sid && trackedSessions.has(sid)) recordFlight(sid, name, trimStreamEvent(data));
      cb(data);
    });
  }

  // ── a reply sent back for its language: every chat of the session hides it (stream/sent-back.ts) ──
  onSessionEvent('session:reply-sent-back', noteSentBack);

  // ── text-delta ──
  onSessionEvent('session:text-delta', (data: unknown) => {
    const { sessionId: sid, delta, msgId, parentToolUseId, subagentType, taskDescription } = data as {
      sessionId: string;
      delta: string;
      msgId?: string;
      parentToolUseId?: string;
      subagentType?: string;
      taskDescription?: string;
    };
    if (!sid || !trackedSessions.has(sid)) return;
    const state = ensureState(sid);
    state.isStreaming = true;

    // Subagent lane: merge into this lane's own block; never touches the main
    // textBuffer (interleaved subagent lines must not split main text).
    if (parentToolUseId) {
      settle(state);
      state.blocks = appendLaneText(state.blocks, { delta, msgId, parentToolUseId, subagentType, taskDescription });
      return;
    }

    // Main lane: buffered; settle() advances blocks + textBuffer in lockstep
    // (reducer semantics: merge grows the buffer, a new block restarts it).
    bufferMainDelta(state, 'text', delta, msgId);
  });

  // ── tool-use ──
  onSessionEvent('session:tool-use', (data: unknown) => {
    const { sessionId: sid, toolName, toolUseId, input, planContent, parentToolUseId, subagentType, taskDescription, msgId } =
      data as {
        sessionId: string;
        toolName: string;
        toolUseId: string;
        input?: Record<string, unknown>;
        planContent?: string;
        parentToolUseId?: string;
        subagentType?: string;
        taskDescription?: string;
        msgId?: string;
      };
    if (!sid || !trackedSessions.has(sid)) return;
    const state = settledState(sid);
    state.isStreaming = true;
    // Main-lane tool call interrupts main text flow; a subagent tool call
    // (parentToolUseId set) lives in its own lane and must not cut main text.
    // A tool call the blocks already hold (a replay) is no interruption: its text stays whole.
    if (!parentToolUseId && !findToolCall(state.blocks, toolUseId)) {
      interruptText(state);
    }
    state.blocks = appendToolCall(state.blocks, {
      toolUseId, toolName, input, planContent, parentToolUseId, subagentType, taskDescription, msgId,
    });
  });

  // ── tool-result ──
  onSessionEvent('session:tool-result', (data: unknown) => {
    const { sessionId: sid, toolUseId, result, isError } = data as {
      sessionId: string;
      toolUseId: string;
      result: string;
      /** The transcript's is_error, when the emitter sends it (api/chat.ts toolResultFailed). */
      isError?: boolean;
    };
    if (!sid || !trackedSessions.has(sid)) return;
    const state = settledState(sid);
    state.blocks = backfillToolResult(state.blocks, toolUseId, result, toolResultFailed(result, isError));
  });

  // ── user-line (Claude Code took a user line here; see stream-reducer) ──
  onSessionEvent('session:user-line', (data: unknown) => {
    const { sessionId: sid, uuid, rowIds } = data as { sessionId: string; uuid: string; rowIds?: string[] };
    if (!sid || !uuid || !trackedSessions.has(sid)) return;
    const state = settledState(sid);
    interruptText(state);
    state.blocks = appendUserLineBlock(state.blocks, uuid, rowIds);
  });

  // ── reply-held (a Stop hook's note sent the turn on past this reply: it stays an answer) ──
  onSessionEvent('session:reply-held', (data: unknown) => {
    const { sessionId: sid, msgId, wholeAgain } = data as { sessionId: string; msgId: string; wholeAgain?: true };
    if (!sid || !msgId || !trackedSessions.has(sid)) return;
    const state = settledState(sid);
    // Written again whole (a retry of a reply cut off): the new one takes no unfinished tag of this one.
    if (wholeAgain) { flushText(state); state.textBuffer = ''; } else interruptText(state);
    state.blocks = markReplyStays(state.blocks, msgId);
  });

  // ── system-event ──
  onSessionEvent('session:system-event', (data: unknown) => {
    const { sessionId: sid, variant, message, detail, progress, uuid, cliError } = data as {
      sessionId: string;
      variant: 'compact' | 'error' | 'info';
      message: string;
      detail?: string;
      progress?: boolean;
      uuid?: string;
      cliError?: true;
    };
    if (!sid || !trackedSessions.has(sid)) return;
    const state = settledState(sid);
    interruptText(state);
    state.blocks = appendSystemBlock(state.blocks, { variant, message, detail, progress, uuid, ...(cliError ? { cliError } : {}) });
  });

  // ── permission request/resolved ──
  onSessionEvent('session:permission-request', (data: unknown) => {
    const { sessionId: sid, requestId, toolName, input, reason, acpOptions, toolUseId } = data as {
      sessionId: string;
      requestId: string;
      toolName: string;
      input?: Record<string, unknown>;
      reason?: string;
      acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>;
      toolUseId?: string;
    };
    if (!sid || !requestId || !toolName || !trackedSessions.has(sid)) return;
    const state = settledState(sid);
    interruptText(state);
    state.blocks = appendPermissionBlock(state.blocks, {
      requestId, toolName, input, reason, acpOptions, toolUseId,
    });
  });

  onSessionEvent('session:permission-resolved', (data: unknown) => {
    const { sessionId: sid, requestId, allowed } = data as {
      sessionId: string;
      requestId: string;
      allowed: boolean;
    };
    if (!sid || !requestId || !trackedSessions.has(sid)) return;
    const state = settledState(sid);
    state.blocks = resolvePermissionBlock(state.blocks, requestId, allowed);
  });

  // ── thinking-delta ──
  onSessionEvent('session:thinking-delta', (data: unknown) => {
    const { sessionId: sid, delta, msgId, parentToolUseId } = data as {
      sessionId: string; delta: string; msgId?: string; parentToolUseId?: string;
    };
    if (!sid || !trackedSessions.has(sid)) return;
    const state = ensureState(sid);
    state.isStreaming = true;

    // Subagent lane — same isolation rule as text-delta above.
    if (parentToolUseId) {
      settle(state);
      state.blocks = appendLaneThinking(state.blocks, { delta, msgId, parentToolUseId });
      return;
    }

    bufferMainDelta(state, 'thinking', delta, msgId);
  });

  // ── unknown-event (surface as info system block so no event is silently lost) ──
  onSessionEvent('session:unknown-event', (data: unknown) => {
    const { sessionId: sid, scope, eventType, snippet } = data as {
      sessionId: string; scope: string; eventType: string; snippet: string;
    };
    if (!sid || !trackedSessions.has(sid)) return;
    const state = settledState(sid);
    state.blocks = appendSystemBlock(state.blocks, {
      variant: 'info', message: `Unknown Claude event: ${scope}:${eventType}`, detail: snippet,
    });
  });

  // ── result (streaming done, turn finished successfully) ──
  onSessionEvent('session:result', (data: unknown) => {
    const { sessionId: sid } = data as { sessionId: string };
    if (!sid || !trackedSessions.has(sid)) return;
    const state = settledState(sid);
    flushText(state);
    // Mark streaming done but preserve blocks — hidden/GC'd only once history
    // absorbs them (non-destructive single-timeline model).
    state.isStreaming = false;
    state.textBuffer = '';
    // Merge boundary: everything present now belongs to the completed turn.
    state.completedLen = state.blocks.length;
  });

  // ── error (streaming done with error) ──
  onSessionEvent('session:error', (data: unknown) => {
    const { sessionId: sid, error, retryAt, saidOnMessage } = data as {
      sessionId: string;
      error?: string;
      retryAt?: string;
      /** The parked message's own row says it, with Retry: no second error row. */
      saidOnMessage?: boolean;
    };
    if (!sid || !trackedSessions.has(sid)) return;
    // Waiting on a clock (the host did not answer in time): no turn ran, no error row.
    if (retryAt) return;
    const state = settledState(sid);
    flushText(state);
    state.isStreaming = false;
    state.textBuffer = '';
    if (error && !saidOnMessage && sessionErrorTellsPerson(data)) {
      const detail =
        error.length > 500 ? error.slice(0, 500) + '\u2026' : error;
      state.blocks = appendSystemBlock(state.blocks, { variant: 'error', message: 'Session error', detail });
    }
    state.completedLen = state.blocks.length; // error ends the turn
  });

  // Shared delta refresh — used by batch-completed AND the reconnect sweep.
  // Delta fetch: ask only for messages after what we've cached. The response is
  // the absorption evidence — a few KB, not the full 6.4MB payload. If the archive
  // hasn't flushed yet the delta is empty and gcAbsorbedBlocks is a safe no-op
  // (blocks stay, retried on the next batch-completed / when the column opens).
  function deltaRefreshHistory(sid: string): Promise<void> {
    if (inflightBgFetches.has(sid)) return Promise.resolve();
    inflightBgFetches.add(sid);
    const cached = historyCache.get(sid);
    const since = cached?.msgCount ?? 0;
    // Identity anchor + unsettled re-ask — the SAME request shape as
    // useSessionHistory. This path used to send a bare count, which is exactly
    // the lossy contract that dropped the newest messages on whale sessions
    // (inc-1785993576822) and froze mid-flight Agent rows (inc-1785965937858).
    const anchor = computeHistoryAnchor(cached?.messages ?? []);
    const reviseIds = collectUnsettledIds(cached?.messages ?? []);
    return fetchSessionHistory(sid, {
      since,
      anchorMsgId: anchor.anchorMsgId,
      anchorTail: anchor.anchorTail,
      reviseIds,
      // Bounds the declined-delta fall-through (full payload) — see useSessionHistory.
      tail: HISTORY_TAIL_LIMIT,
    })
      .then((r) => tracePhase(`bg-delta-merge:${sid.substring(0, 8)}(+${r.messages.length})`, () => {
        // The host is not reachable now (no rows, no cursor): as a failed read, the next sweep retries.
        if (r.stale) return;
        // Fold via the SHARED merge planner (history-merge.ts) — same function
        // as useSessionHistory, so the two mirrors can't drift apart again.
        const plan = r.delta && cached
          ? planDeltaMerge(cached.messages, r, cached.msgCount, { baseOffset: cached.baseOffset ?? 0 })
          : undefined;

        // GC streaming blocks proven present in history (memory bound for
        // background sessions — correctness lives in the render filter).
        // Evidence prefers the MERGED array (revisions folded in) — a late
        // bgTaskFinished revision must free its lane blocks THIS round, not the
        // next. Fallback: cached prefix + delta (rebuild pending / no cache).
        const evBase = plan?.kind === 'merged'
          ? plan.messages
          : [...(cached?.messages ?? []), ...r.messages];
        gcAbsorbedBlocks(sid, r.messages, buildIdOnlyEvidence(evBase));

        if (plan && cached) {
          if (plan.kind === 'rebuild') {
            log.warn('session-cache', `bg delta inconsistent for ${sid.substring(0, 8)} — rebuilding (${plan.reason})`);
            fetchSessionHistory(sid, { tail: HISTORY_TAIL_LIMIT })
              .then((full) => {
                // Still down (a stale answer, the kept copy or nothing): keep what the cache holds.
                if (full.stale) return;
                // A windowed tail must not drop the older pages the cache already holds.
                const now = historyCache.get(sid) ?? cached;
                // Nor an answer that could not read a fork's sources a copy that holds what it inherited:
                // such an answer only adds the fork's new rows below it, and one this copy cannot
                // place is a read that failed.
                full = keptOverUnreadSources(full, now);
                if (full.stale) return;
                const folded = foldFullPayload(now.messages, full, { acrossGap: true, gaps: now.gaps, heldBoundary: now.forkBoundaryIndex });
                historyCacheSet(sid, {
                  messages: folded.messages,
                  forkBoundaryIndex: boundaryAfterFold(full.forkBoundaryIndex, folded.kept, now.forkBoundaryIndex),
                  earlierInSource: earlierAfterFold(full, folded.kept, !!now.earlierInSource),
                  msgCount: folded.cursor,
                  baseOffset: Math.max(0, folded.cursor - folded.messages.length),
                  initialUserText: initialTextAfter(full, cached?.initialUserText),
                  gaps: folded.gaps,
                });
              })
              .catch(() => { /* keep current cache; next turn retries */ });
          } else if (plan.kind === 'merged') {
            historyCacheSet(sid, {
              messages: plan.messages,
              forkBoundaryIndex: boundaryAfterDelta(r, plan.messages.length, cached.forkBoundaryIndex),
              earlierInSource: earlierAfterDelta(r, !!cached.earlierInSource),
              msgCount: plan.cursor,
              baseOffset: cached.baseOffset ?? 0,
              initialUserText: initialTextAfter(r, cached.initialUserText),
              gaps: cached.gaps,
            });
            log.info('session-cache', `bg delta for ${sid.substring(0, 8)}: +${r.messages.length} → ${plan.messages.length}`);
          } else {
            // unchanged — still record the advanced cursor (empty delta).
            historyCacheSet(sid, { ...cached, msgCount: plan.cursor });
          }
        } else {
          // Full payload (no cache yet, or since out of range → rebuild).
          // May be tail-sliced: cursor counts the messages we did NOT receive.
          const now = historyCache.get(sid) ?? cached;
          // The copy kept stays when it holds what a fork inherited and this answer could not read its
          // sources: such an answer only adds the fork's new rows below it, and one this copy cannot
          // place is a read that failed (the next sweep asks again).
          r = keptOverUnreadSources(r, now);
          if (r.stale) return;
          const folded = foldFullPayload(now?.messages ?? [], r, { acrossGap: true, gaps: now?.gaps, heldBoundary: now?.forkBoundaryIndex });
          historyCacheSet(sid, {
            messages: folded.messages,
            forkBoundaryIndex: boundaryAfterFold(r.forkBoundaryIndex, folded.kept, now?.forkBoundaryIndex),
            earlierInSource: earlierAfterFold(r, folded.kept, !!now?.earlierInSource),
            msgCount: folded.cursor,
            baseOffset: Math.max(0, folded.cursor - folded.messages.length),
            initialUserText: initialTextAfter(r, cached?.initialUserText),
            gaps: folded.gaps,
          });
          log.info('session-cache', `bg-updated history for ${sid.substring(0, 8)}`, { msgCount: r.messages.length });
        }
      }))
      .catch((err) => {
        // The session's host (or Walnut) is coming back: the next turn retries,
        // and an outage of hours must not read as a flood of warnings.
        const away = err instanceof ApiError && isComingBackCode((err.body as { code?: string } | undefined)?.code);
        log[away ? 'info' : 'warn']('session-cache', 'bg history fetch failed', { sid, error: String(err) });
      })
      .finally(() => inflightBgFetches.delete(sid));
  }

  // ── batch-completed (turn wrote to JSONL, streaming blocks are now history) ──
  // Hidden tabs defer the delta fetch until shown (one catch-up per session):
  // every open tab receives every turn's batch-completed, so N background tabs
  // used to multiply each turn into N delta fetches against the shared
  // 6-connections-per-origin pool.
  onSessionEvent('session:batch-completed', (data: unknown) => {
    const sid = (data as { sessionId?: string })?.sessionId;
    if (!sid || !trackedSessions.has(sid)) return;
    runWhenVisible(`session-cache:delta:${sid}`, () => { if (!turnEndReaders.has(sid)) void deltaRefreshHistory(sid); });
  });

  // ── WS reconnect — refresh all tracked sessions ──
  // Debounced: WS can flap (disconnect→connect within seconds); refreshing up to
  // 20 sessions per flap starves the main thread. Coalesce rapid reconnects.
  // Hidden tabs defer the whole sweep until shown — a server restart reconnects
  // EVERY tab at once; only the visible one should refresh immediately.
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  wsClient.onEvent('_ws:reconnected', () => {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      runWhenVisible('session-cache:reconnect-sweep', () => { void refreshAllOnReconnect(); });
    }, 1_000);
  });

  async function refreshAllOnReconnect(): Promise<void> {
    log.info(
      'session-cache',
      `ws reconnected, refreshing ${trackedSessions.size} sessions`,
    );
    for (const sid of trackedSessions) {
      // Re-subscribe to get server snapshot for streaming sessions
      wsClient
        .sendRpc('session:stream-subscribe', { sessionId: sid })
        .then((snapshot: unknown) => {
          const snap = snapshot as StreamSnapshot | null;
          if (!snap) return;
          takeSnapshotBirths(snap.blocks, snap.births);
          initStreamState(sid, snap.blocks, snap.isStreaming, snap.completedLen);
        })
        .catch(() => {});
    }
    // History refresh: SEQUENTIAL delta fetches, not a parallel full-fetch burst.
    // The old code fired N full (multi-MB) fetches at once — decoding them
    // back-to-back was a measured 40-60s main-thread freeze (Window A,
    // starvation report 2026-07-15). Delta + one-at-a-time keeps each turn small;
    // the length-mismatch guard inside deltaRefreshHistory still rebuilds any
    // session whose cached prefix diverged during the disconnect.
    for (const sid of trackedSessions) {
      await deltaRefreshHistory(sid).catch(() => {});
    }
  }
}

// Auto-register on import
registerGlobalListeners();

// ── Subagent content cache (lazy-loaded when a transcript is read) ──────────
// No invalidation on batch-completed: subagent content is expected to be complete
// by the time a finished agent's transcript is opened in the Background tasks panel
// (a running agent reads its live lane from the stream buffer, not this cache).
// A page reload clears the cache if fresher data is needed.

const MAX_SUBAGENT_CACHED = 50;
const subagentCache = new Map<string, SessionHistoryMessage[]>();

function subagentKey(sid: string, agentId: string): string {
  return `${sid}:${agentId}`;
}

export function getSubagentCache(sid: string, agentId: string): SessionHistoryMessage[] | undefined {
  return subagentCache.get(subagentKey(sid, agentId));
}

export function setSubagentCache(sid: string, agentId: string, msgs: SessionHistoryMessage[]): void {
  const key = subagentKey(sid, agentId);
  subagentCache.delete(key); // re-insert for LRU ordering
  subagentCache.set(key, msgs);
  if (subagentCache.size > MAX_SUBAGENT_CACHED) {
    const oldest = subagentCache.keys().next().value;
    if (oldest) subagentCache.delete(oldest);
  }
}

/** Reset all internal state — for tests only. */
export function __resetForTesting(): void {
  historyCache.clear();
  forgetWrittenRead();
  streamStates.clear();
  trackedSessions.clear();
  inflightBgFetches.clear();
  turnEndReaders.clear();
  subagentCache.clear();
}
