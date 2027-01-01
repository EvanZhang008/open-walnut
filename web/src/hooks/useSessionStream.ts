import { useState, useCallback, useRef, useEffect, useLayoutEffect } from 'react';
import { isFolderGoneReason } from '@/utils/folder-gone';
import { sessionErrorTellsPerson } from '../../../src/core/sessions/session-error-told';
import { useEvent } from './useWebSocket';
import { usePageHidden } from './usePageHidden';
import { useLeanCallback } from './useLeanCallback';
import { useExperimental } from './useExperimental';
import { pageRests } from '@/utils/page-rests';
import { wsClient, type ConnectionState } from '@/api/ws';
import { toolResultFailed } from '@/api/chat';
import { log } from '@/utils/log';
import {
  trackSession,
  getStreamState,
  clearStreamState,
  initStreamState,
  type StreamSnapshot,
} from '@/cache/session-cache';
import { shouldAdoptSnapshot } from '@/cache/snapshot-adoption';
import {
  writeMainText,
  flushMainTextForInterrupt,
  appendMainThinking,
  foldCarriedThinking,
  appendLaneText,
  appendLaneThinking,
  appendToolCall,
  backfillToolResult,
  findToolCall,
  appendSystemBlock,
  appendUserLineBlock, markReplyStays,
  appendPermissionBlock,
  resolvePermissionBlock,
  isPendingPermissionBlock,
  lastMainLaneText,
  accumulatorAfterSnapshot,
  bornAtOf,
  noteBornAt,
  takeSnapshotBirths,
  type StreamingBlock,
  type StreamingPermissionBlock,
} from '@/stream/stream-reducer';
import { serverClockNow } from '@/utils/server-clock';
import { splitPendingMarkup } from '@open-walnut/pending-markup';
import { useSessionStatusOf } from './useSessionStatus';
import { seedSessionStatus, sessionStatusStore, type StoredSessionStatus } from '@/stores/session-status-store';
import { readSessionRecord, type SessionRecordAnswer } from '@/api/session-record-read';
import { ApiError } from '@/api/api-error';
import { restoredBlocks } from './stream-restore';
import { keptEmpty } from '@/utils/same-json';

// Block types + accumulation semantics live in stream-reducer — the SINGLE copy
// shared with session-cache (formerly three divergent mirrors). Re-exported so
// existing `import type { … } from '@/hooks/useSessionStream'` sites keep working.
export type {
  StreamingBlock,
  StreamingTextBlock,
  StreamingToolCallBlock,
  StreamingSystemBlock,
  StreamingPermissionBlock,
  StreamingThinkingBlock,
} from '@/stream/stream-reducer';

export interface UseSessionStreamReturn {
  /** Blocks accumulated during the current streaming session. APPEND-ONLY:
   *  reconciliation never deletes from this array — the render filter
   *  (stream/render-filter.ts) HIDES blocks proven absorbed by history.
   *  Physical removal happens only via resetIfAbsorbed() / session switch
   *  (all-or-nothing), so block INDICES are stable render identities. */
  blocks: StreamingBlock[];
  /** Whether there's an active stream running */
  isStreaming: boolean;
  /** Turn boundary: blocks[0..completedLen) belong to FINISHED turns. The
   *  render filter needs it so its live-tail guard never protects a previous
   *  turn's retained final block (inc-1786664172811: resubscribe-after-send
   *  adopts the old-turn snapshot with isStreaming already true → the old
   *  ending message double-rendered under the new bubble). Every mutation of
   *  this value is accompanied by a setBlocks/setIsStreaming in the same
   *  commit, so reading it at render time is always fresh. */
  completedLen: number;
  /** Counts the times the page showed again and took up what streamed in while it was hidden; it moves in the render that has those blocks. */
  takenUp: number;
  /** Memory reclamation: full reset iff EVERY block is hidden (absorbed by
   *  history) and no turn is live. All-or-nothing keeps indices stable — no
   *  partial deletion, no anchor shifting, no ordering sensitivity. The caller
   *  (SessionChatHistory) holds the hidden set; passing hiddenCount here keeps
   *  the evidence check at the layer that computed it. Returns true if reset. */
  resetIfAbsorbed: (hiddenCount: number) => boolean;
}

/** Streaming-text UI flush interval. Each flush re-renders the accumulated
 *  turn text through a full markdown parse, so per-frame (16ms) flushing was
 *  the app's dominant main-thread load during multi-column streaming. 150ms
 *  keeps prose visibly "live" while cutting that work ~10×. Semantic
 *  boundaries (tool-use, result, message switch) still flush synchronously. */
const TEXT_FLUSH_INTERVAL_MS = 150;

/**
 * What seeds the text accumulator when a stream snapshot is adopted, to be called inside the
 * setBlocks updater that adopts it. React runs that updater at its next render, not when it is
 * queued, so a flag set in it and read right after setBlocks read false: the accumulator was
 * never seeded, and the reply's next delta wrote only itself over the text a column opened on
 * (2026-11-10: a column opened mid-reply lost the reply's head until the saved row came). Runs
 * once (StrictMode calls an updater twice). Not covered: a text flush queued between the
 * snapshot's arrival and that render carries the accumulator of before the seed; the open
 * message heals at its next flush.
 */
function seedOnAdopt(
  acc: { buffer: { current: string }; msgId: { current: string | undefined }; cut: { current: number } },
  snapshot: StreamSnapshot,
  snapCompletedLen: number,
  alsoCache?: string,
): () => void {
  const atSnapshot = { buffer: acc.buffer.current, msgId: acc.msgId.current };
  const cutAt = acc.cut.current;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    // Seed ONLY from the live turn (index >= completedLen). Seeding from a finished turn's final
    // text made the next turn's first delta append to the OLD answer (inc-1786678797966: one
    // block rendering "<whole previous answer><new answer>").
    const next = accumulatorAfterSnapshot({
      blocks: snapshot.blocks, completedLen: snapCompletedLen, atSnapshot,
      now: { buffer: acc.buffer.current, msgId: acc.msgId.current }, cut: acc.cut.current !== cutAt,
    });
    if (next) { acc.buffer.current = next.buffer; acc.msgId.current = next.msgId; }
    // Seed the global cache with the server snapshot for correction, with the text that came
    // after it in its live block. A cut accumulator leaves the cache as its listener built it.
    if (!alsoCache || !next) return;
    const last = lastMainLaneText(snapshot.blocks, snapCompletedLen);
    const blocks = last && last.msgId === next.msgId && last.content !== next.buffer
      ? snapshot.blocks.map((b) => (b === last ? noteBornAt({ ...last, content: next.buffer }, bornAtOf(last)) : b))
      : snapshot.blocks;
    initStreamState(alsoCache, blocks, snapshot.isStreaming, snapshot.completedLen);
  };
}

/**
 * Subscribe to session streaming events for a specific session.
 *
 * On mount / sessionId change:
 *  1. Sends `session:stream-subscribe` RPC to the server
 *  2. Server returns a snapshot of the current buffer (catch-up)
 *  3. Incremental events arrive via broadcast; client filters by sessionId
 */
const processStatusOf = (status: StoredSessionStatus | null) => status?.process_status;

/**
 * What the subscribe effect would take from the page's own copy of the stream, for the first draw.
 * None where that effect takes none: no connection yet, or a resting page. The session's status says
 * whether a turn runs, as the status effect has it: a copy heard no end of a turn that was stopped.
 */
function streamAtMount(sessionId: string | null, processStatus: string | undefined) {
  const held = sessionId && wsClient.state === 'connected' && !pageRests() ? getStreamState(sessionId) : undefined;
  if (!held) return undefined;
  const over = !!processStatus && processStatus !== 'running';
  const text = lastMainLaneText(held.blocks, held.completedLen);
  return {
    blocks: held.blocks, isStreaming: held.isStreaming && !over, completedLen: over ? held.blocks.length : held.completedLen,
    textBuffer: text ? held.textBuffer : '', textMsgId: text?.msgId,
  };
}

export function useSessionStream(sessionId: string | null): UseSessionStreamReturn {
  // Only its process status: a status write that changes something else draws no chat.
  const processStatusNow = useSessionStatusOf(sessionId, processStatusOf);
  // The live reply the page holds is in the chat's FIRST draw, as its rows are (useSessionHistory.ts).
  // Taken by the subscribe effect alone it came one commit after them, and what a chat decides once, on
  // the draw that first shows its rows, read a running reply as none yet and then as one that had just
  // arrived: a phone opened such a chat at its end. The effect still adopts the copy (events may have
  // come since): the same blocks change nothing. tests/web/stream-first-draw.test.ts.
  const [first] = useState(() => ({ held: streamAtMount(sessionId, processStatusNow) }));
  const [blocks, setBlocks] = useState<StreamingBlock[]>(() => first.held?.blocks ?? []);
  const [isStreaming, setIsStreaming] = useState(() => !!first.held?.isStreaming);
  const streamBuffer = useRef(first.held?.textBuffer ?? '');
  /** Counts every cut, clear and message boundary of the accumulator (seedOnAdopt). */
  const textCut = useRef(0);
  // pendingThinking holds only deltas not yet flushed to setBlocks; it is the
  // timer-coalescing buffer, NOT the source of truth for any thinking block. The
  // committed text lives inside the last thinking block in setBlocks. Cleared
  // every flush, so a later thinking segment (after text/tool interrupts) can
  // never carry forward text from an earlier segment.
  const pendingThinking = useRef('');
  const thinkingDeltaRaf = useRef<number | null>(null);
  // msgId of the thinking segment currently accumulating (see currentTextMsgId).
  const currentThinkingMsgId = useRef<string | undefined>(undefined);
  /** Forget reasoning still waiting for its flush — a session switch must not
   *  land the old session's tail in the new session's blocks. */
  const dropPendingThinking = useCallback(() => {
    if (thinkingDeltaRaf.current !== null) {
      clearTimeout(thinkingDeltaRaf.current);
      thinkingDeltaRaf.current = null;
    }
    pendingThinking.current = '';
    currentThinkingMsgId.current = undefined;
  }, []);
  /** Take the buffered reasoning out of the buffer (and cancel its timer). */
  const takePendingThinking = useCallback((): { text: string; msgId: string | undefined } | null => {
    if (thinkingDeltaRaf.current !== null) {
      clearTimeout(thinkingDeltaRaf.current);
      thinkingDeltaRaf.current = null;
    }
    const text = pendingThinking.current;
    if (!text) return null;
    pendingThinking.current = '';
    return { text, msgId: currentThinkingMsgId.current };
  }, []);
  /** Apply buffered thinking synchronously and cancel the timer. Called at every
   *  boundary that appends a block after the reasoning (a main-lane tool call,
   *  prose, a card) and at turn end — always AFTER the pending text flush, since
   *  text still buffered is older than reasoning still buffered (the thinking
   *  handler lands pending prose before it buffers). Without it the tool_call
   *  the reasoning led to landed FIRST whenever the CLI emitted both within one
   *  frame (it writes them as one assistant line), and the reasoning's tail
   *  became a fragment block AFTER its own call — or, at turn end, after the
   *  completed-turn boundary, where it read as the next turn's thinking. */
  const flushPendingThinking = useCallback(() => {
    const taken = takePendingThinking();
    if (!taken) return;
    setBlocks((prev) => appendMainThinking(prev, taken.text, taken.msgId, completedLen.current));
  }, [takePendingThinking]);
  const activeSessionId = useRef<string | null>(sessionId);
  const resubscribePending = useRef(false);
  const safetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Turn boundary: blocks[0..completedLen) belong to turns that already emitted
  // session:result/session:error. This is a MERGE boundary only — the next
  // turn's deltas must never rewrite a finished turn's final block (see
  // stream-reducer liveness rule). It no longer drives any deletion.
  const completedLen = useRef(first.held?.completedLen ?? 0);
  // Server buffer seq recorded at the last adopted snapshot (Phase 1 seq-based
  // adoption). null = never adopted for this session / pre-seq server.
  const lastAdoptedSeq = useRef<number | null>(null);
  // Ref mirrors so resetIfAbsorbed (a stable callback) can read current state
  // synchronously. useLayoutEffect (not useEffect): callers invoke it from
  // their own useLayoutEffect, and this hook's effects flush first within
  // the same commit — useEffect would be one paint stale.
  const isStreamingRef = useRef(isStreaming);
  useLayoutEffect(() => { isStreamingRef.current = isStreaming; }, [isStreaming]);
  const blocksLenRef = useRef(blocks.length);
  useLayoutEffect(() => { blocksLenRef.current = blocks.length; restoring.current = false; }, [blocks]);

  // A resting page draws no stream (experiment hidden_page_rests; 2026-12-12: a hidden Mac app page
  // drew every delta of each working chat, about 1,700 history draws an hour a chat, and grew past
  // 2 GB). While it rests the handlers below stand aside (pageRests), the session cache's own
  // listeners keep the session's blocks (session-cache.ts), and the page shown again takes them up
  // in the subscribe effect. Off, every path is as before.
  const restsOn = useExperimental('hidden_page_rests');
  const hiddenNow = usePageHidden(restsOn);
  const pageHidden = restsOn && hiddenNow;
  /** A restore from the cache is queued and not drawn yet: no reset may act on the blocks before it. */
  const restoring = useRef(false);
  /** The session this hook last subscribed to on the connection it has now (null: none, or the socket dropped since). */
  const subscribedTo = useRef<string | null>(null);
  /** Stood aside while hidden and not taken up again yet: the blocks drawn are older than the cache's. */
  const stoodAside = useRef(false);
  const processStatusRef = useRef(processStatusNow);
  processStatusRef.current = processStatusNow;

  // Track WS connection state to re-subscribe on reconnect
  const [wsConnected, setWsConnected] = useState(wsClient.state === 'connected');
  useEffect(() => {
    const onStateChange = (state: ConnectionState) => setWsConnected(state === 'connected');
    wsClient.onConnectionChange(onStateChange);
    return () => { wsClient.offConnectionChange(onStateChange); };
  }, []);

  // The blocks as last rendered (the pending prompts a resync knows, a tool call a replay names).
  const blocksNowRef = useRef(blocks);
  blocksNowRef.current = blocks;
  // It is the panel's own record read (session-record-read.ts): one request per session for both,
  // through the connection gate. It joins only a read not sent yet, so the answer postdates the
  // subscribe it follows and the resync's "already pending" set. A resync is the person back in
  // front (C62's 2 s budget): it takes the kept connection, and lets go of it (and of the read)
  // once the stream moves to another session or unmounts.
  const recordReadLetGo = useRef<{ sessionId: string; controller: AbortController } | null>(null);
  const letGoRecordRead = useRef((): void => {
    recordReadLetGo.current?.controller.abort();
    recordReadLetGo.current = null;
  }).current;
  useEffect(() => letGoRecordRead, [letGoRecordRead]);
  const refetchPendingRef = useRef((sessionId: string, knownAtStart: Set<string> | null): void => {
    if (recordReadLetGo.current?.sessionId !== sessionId) {
      letGoRecordRead();
      recordReadLetGo.current = { sessionId, controller: new AbortController() };
    }
    const signal = recordReadLetGo.current!.controller.signal;
    readSessionRecord(sessionId, { signal, ...(knownAtStart ? { lane: { interactive: true } } : {}) })
      // A refused answer (a 404 for a session that is gone) reads as "nothing pending", as before.
      .catch((err: unknown) => { if (err instanceof ApiError) return null; throw err; })
      .then((data: SessionRecordAnswer | null) => {
        if (activeSessionId.current !== sessionId) return;
        if (data?.session) seedSessionStatus(data.session, 'rest:session');
        const perms = data?.pendingPermissions ?? [];
        // Zombie sweep is only safe when NO turn is running: mid-turn, a fresh
        // permission may ride the WS ahead of this REST response and would be
        // wrongly retired. When the session is settled, permissions can't be
        // in flight — an unknown pending card is authoritatively dead (worker
        // died / auto-cancelled while we were away; its permission-resolved
        // event never reached us, so it would stay clickable forever and 404).
        const settled = (data?.session as { process_status?: string } | undefined)?.process_status !== 'running';
        // A resync (C62): a card that was already pending when this fetch went out
        // and that the server no longer lists was answered elsewhere, mid-turn too.
        const retire = (b: StreamingPermissionBlock) => settled || (knownAtStart?.has(b.requestId) ?? false);
        setBlocks(prev => {
          const serverIds = new Set(perms.map(p => p.requestId));
          const existingIds = new Set(prev.filter(b => b.type === 'permission').map(b => (b as StreamingPermissionBlock).requestId));
          const isZombie = (b: typeof prev[number]): b is StreamingPermissionBlock =>
            isPendingPermissionBlock(b) && !serverIds.has(b.requestId) && retire(b);
          const hasZombie = prev.some(isZombie);
          const next: typeof prev = hasZombie
            ? prev.map(b => (isZombie(b) ? noteBornAt({ ...b, status: 'denied' as const }, bornAtOf(b)) : b))
            : prev;
          const newBlocks = perms
            .filter(p => !existingIds.has(p.requestId))
            .map(p => ({ type: 'permission' as const, requestId: p.requestId, toolName: p.toolName ?? 'unknown', input: p.input, reason: p.reason, acpOptions: p.acpOptions, ...(p.toolUseId ? { toolUseId: p.toolUseId } : {}) }))
            .map(b => noteBornAt(b, serverClockNow()));
          if (newBlocks.length === 0) return hasZombie ? next : prev;
          return [...next, ...newBlocks];
        });
      })
      .catch(() => {});
  });

  // Back in front (usePhoneResync): the early `_ws:reconnected` comes before the
  // dead socket is replaced. Reread the open session's prompts then, so a prompt
  // answered on another device leaves within the 2 s budget (C62), not after the
  // 3 s ping deadline and the reconnect.
  useEvent('_ws:reconnected', (data) => {
    // Events may have been lost on the way: the next subscribe asks the server, hidden or not.
    subscribedTo.current = null;
    const sid = activeSessionId.current;
    // Only a resync's events (a plain reconnect reruns the subscribe effect itself).
    if (!sid || !(data as { resync?: string } | undefined)?.resync) return;
    const known = new Set(blocksNowRef.current.filter(isPendingPermissionBlock).map((b) => b.requestId));
    refetchPendingRef.current(sid, known);
  });

  /** The session's blocks from the page's own copy. True when it holds other blocks than those drawn. */
  const takeCopy = useLeanCallback((sid: string, cached: NonNullable<ReturnType<typeof getStreamState>>): boolean => {
    log.info('stream', `cache hit: blocks=${cached.blocks.length} isStreaming=${cached.isStreaming}`, { sessionId: sid });
    // The blocks on screen when the cache holds the same ones and the same turn boundary (a
    // reconnect's restore): nothing draws. Read now, not in the updater: the cache's listeners
    // go on replacing its blocks, and an event the hook also queued would land twice.
    const cachedBlocks = cached.blocks;
    const sameBoundary = completedLen.current === cached.completedLen;
    setBlocks((prev) => restoredBlocks(prev, cachedBlocks, sameBoundary));
    // Until it is drawn (the blocks' layout effect), unless it keeps the blocks on screen.
    const other = restoredBlocks(blocksNowRef.current, cachedBlocks, sameBoundary) !== blocksNowRef.current;
    restoring.current = restsOn && other;
    setIsStreaming(cached.isStreaming);
    const cachedText = lastMainLaneText(cached.blocks, cached.completedLen);
    streamBuffer.current = cachedText ? cached.textBuffer : '';
    currentTextMsgId.current = cachedText?.msgId;
    completedLen.current = cached.completedLen;
    return other;
  }, [restsOn]);

  // The page shows again: what streamed in meanwhile is drawn before its first frame. Set in a layout effect it is
  // drawn in the same task as the flip; set in the effect below, in a later one, and a frame painted between the two
  // showed the chat without the reply. That effect still runs, finds these blocks drawn and does the rest.
  const [takenUp, setTakenUp] = useState(0);
  useLayoutEffect(() => {
    if (pageHidden || !stoodAside.current || !sessionId || !wsConnected || subscribedTo.current !== sessionId) return;
    const cached = getStreamState(sessionId);
    if (!cached || cached.blocks.length < blocksNowRef.current.length || !takeCopy(sessionId, cached)) return;
    const ps = processStatusRef.current;
    if (ps && ps !== 'running') setIsStreaming(false);
    setTakenUp((n) => n + 1);
  }, [pageHidden, sessionId, wsConnected, takeCopy]);

  // Subscribe to backend stream buffer when sessionId changes OR WS reconnects
  useEffect(() => {
    // A session switch forgets the old session's unflushed reasoning; a
    // reconnect on the same session lands it (it is still this session's).
    const switched = activeSessionId.current !== sessionId;
    if (switched) { dropPendingThinking(); letGoRecordRead(); }
    else flushPendingThinking();
    activeSessionId.current = sessionId;
    first.held = undefined;

    // A dropped socket loses events the cache never saw: the next subscribe asks the server.
    if (!wsConnected || !sessionId) subscribedTo.current = null;
    if (sessionId && pageHidden) {
      // Resting: the cache goes on taking this session's events, and showing the page runs this again.
      trackSession(sessionId);
      stoodAside.current = true;
      // Moved to another session while resting: the old one's blocks are not this one's.
      if (switched) {
        completedLen.current = 0;
        setBlocks(keptEmpty);
        setIsStreaming(false);
        streamBuffer.current = '';
        currentTextMsgId.current = undefined;
        lastAdoptedSeq.current = null;
      }
      return;
    }
    if (!sessionId || !wsConnected) {
      if (!sessionId) {
        setBlocks(keptEmpty);
        setIsStreaming(false);
        streamBuffer.current = '';
        currentTextMsgId.current = undefined;
        lastAdoptedSeq.current = null;
      }
      return;
    }

    // Track session so global cache listeners accumulate its events in the background
    trackSession(sessionId);

    // Show cached state instantly (0ms), then correct from server snapshot below.
    // The cache may be stale (missed events during WS disconnect), so the RPC
    // subscribe always runs as authoritative correction.
    const cached = getStreamState(sessionId);
    // The page shown again on the same connection: the cache saw every event this hook let pass
    // while hidden, so its state is the session's and no server read is needed. A cache shorter
    // than the blocks drawn (a snapshot only this hook adopted, an evicted entry) is not: the
    // blocks stay and the server's snapshot corrects them.
    const again = restsOn && subscribedTo.current === sessionId;
    const usable = !!cached && (!again || cached.blocks.length >= blocksNowRef.current.length);
    const showOnly = again && usable;
    stoodAside.current = false;
    if (cached && usable) {
      takeCopy(sessionId, cached);
    } else if (!again) {
      setBlocks(keptEmpty);
      setIsStreaming(false);
      streamBuffer.current = '';
      currentTextMsgId.current = undefined;
      completedLen.current = 0;
    }
    if (showOnly) {
      // The cache's turn state follows results and errors only: the status says the rest (a turn
      // stopped with no result, one started with no delta yet), as its own effect does when live.
      const ps = processStatusRef.current;
      if (ps === 'running') doResubscribe(sessionId);
      else if (ps) setIsStreaming(false);
      // A prompt the server let go of with no event: read the pending ones, only when one shows.
      if (cached!.blocks.some(isPendingPermissionBlock)) refetchPendingRef.current(sessionId, null);
      return;
    }
    // Session switch OR reconnect: the server buffer may be a new generation —
    // forget the adopted seq so the next snapshot falls back to legacy rules.
    lastAdoptedSeq.current = null;
    // TTFT markers are per-session-per-turn; a switch invalidates both.
    sawFirstTextDelta.current = false;
    sawFirstTextFlush.current = false;

    // Always subscribe to get server snapshot for correction (background).
    //
    // Non-regressive merge: this useEffect re-runs on WS reconnect too, and the
    // server snapshot may lag behind live events that have already been applied
    // to blocks/isStreaming via the incremental WS handlers. Clobbering them
    // here caused the "1. 2. 3 → restart 1. 2. 3" replay bug: reattachWatcher
    // on reconnect made daemon catch-up push bytes through the delta pipeline
    // into blocks, then this snapshot fired a moment later with older/shorter
    // state and overwrote the in-progress turn.
    //
    // Rules (mirrored from doResubscribe below):
    //   - blocks:      only overwrite if we currently have none (initial load)
    //   - isStreaming: only promote false→true (never regress a live turn)
    wsClient.sendRpc<StreamSnapshot>('session:stream-subscribe', { sessionId })
      .then((snapshot) => {
        // Guard: session may have changed during the async RPC
        if (activeSessionId.current !== sessionId) return;
        subscribedTo.current = sessionId;
        if (!snapshot) return;
        takeSnapshotBirths(snapshot.blocks, snapshot.births);
        log.info('stream', `subscribe snapshot: blocks=${snapshot.blocks.length} isStreaming=${snapshot.isStreaming}`, { sessionId });
        // Snapshot's own boundary, computed BEFORE the deferred updater runs
        // (see doResubscribe for why reading the ref synchronously is wrong).
        const snapCompletedLen = snapshot.completedLen
          ?? (snapshot.isStreaming ? 0 : snapshot.blocks.length);
        // Reasoning still buffered: folded into the local blocks when the snapshot
        // is not adopted, and onto the snapshot only when it does not already end
        // with it (a delta broadcast after the server took the snapshot).
        const carried = takePendingThinking();
        const seed = seedOnAdopt({ buffer: streamBuffer, msgId: currentTextMsgId, cut: textCut }, snapshot, snapCompletedLen, sessionId);
        // Decided once per state: StrictMode calls an updater twice, and the first call's own
        // lastAdoptedSeq write would make the second refuse what the first adopted and seeded.
        let decided: { prev: StreamingBlock[]; adopt: boolean } | undefined;
        setBlocks((prev) => {
          // Adoption rules live in shouldAdoptSnapshot (pure, unit-tested) —
          // both failure directions have shipped as production bugs: adopting
          // an EMPTY snapshot wiped evidence-kept blocks ("reply visible while
          // streaming, gone when done", inc-1783357192826); never adopting
          // left stale finished-turn duplicates next to history forever.
          const adopt = decided?.prev === prev ? decided.adopt : shouldAdoptSnapshot({
            prevLen: prev.length,
            snapshotLen: snapshot.blocks.length,
            snapshotIsStreaming: snapshot.isStreaming,
            localIsStreaming: isStreamingRef.current,
            snapshotSeq: snapshot.seq,
            lastAdoptedSeq: lastAdoptedSeq.current ?? undefined,
          });
          decided = { prev, adopt };
          if (!adopt) return carried ? appendMainThinking(prev, carried.text, carried.msgId, completedLen.current) : prev;
          if (snapshot.seq != null) lastAdoptedSeq.current = snapshot.seq;
          // Server-authoritative boundary when present (see StreamSnapshot doc);
          // legacy fallback: finished turn → all completed, live turn → none.
          const sameBoundary = completedLen.current === snapCompletedLen;
          completedLen.current = snapCompletedLen;
          seed();
          // The same blocks as on screen (an idle chat's empty answer on every reconnect) keep them.
          return restoredBlocks(prev, foldCarriedThinking(snapshot.blocks, carried, snapCompletedLen) as StreamingBlock[], sameBoundary);
        });
        setIsStreaming((prev) => (snapshot.isStreaming && !prev) ? true : prev);
      })
      .catch(() => {
        // Subscription failed — stay with current state (cache or empty)
      });

    // Fallback: fetch pending permissions from REST (covers cases where buffer was pruned)
    refetchPendingRef.current(sessionId, null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, wsConnected, pageHidden]);

  // ── Re-fetch snapshot on session:status-changed → in_progress ──
  // When a session transitions to in_progress (e.g., after WS reconnect or
  // timing edge case), re-fetch the snapshot to catch up on any missed events.

  const doResubscribe = useCallback((sid: string) => {
    if (resubscribePending.current) return; // avoid duplicate RPCs
    resubscribePending.current = true;

    wsClient.sendRpc<StreamSnapshot>('session:stream-subscribe', { sessionId: sid })
      .then((snapshot) => {
        resubscribePending.current = false;
        if (activeSessionId.current !== sid) return;
        if (snapshot) {
          takeSnapshotBirths(snapshot.blocks, snapshot.births);
          // Snapshot's own boundary, computed BEFORE the updater runs: React
          // defers setBlocks callbacks, so anything reading completedLen.current
          // synchronously below would otherwise see the PREVIOUS turn's value.
          const snapCompletedLen = snapshot.completedLen
            ?? (snapshot.isStreaming ? 0 : snapshot.blocks.length);
          // Only apply snapshot if we don't already have streaming data
          // (avoid clobbering blocks from incremental events that arrived in between)
          // Same rule as the subscribe effect (foldCarriedThinking).
          const carried = takePendingThinking();
          const seed = seedOnAdopt({ buffer: streamBuffer, msgId: currentTextMsgId, cut: textCut }, snapshot, snapCompletedLen);
          setBlocks((prev) => {
            if (prev.length > 0) return carried ? appendMainThinking(prev, carried.text, carried.msgId, completedLen.current) : prev;
            const sameBoundary = completedLen.current === snapCompletedLen;
            completedLen.current = snapCompletedLen;
            if (snapshot.seq != null) lastAdoptedSeq.current = snapshot.seq;
            // Skipped when the snapshot is NOT adopted: local blocks (and their accumulator) are
            // newer, so overwriting the buffer would drop in-flight text.
            seed();
            // The same blocks as on screen (an idle chat's empty answer on every reconnect) keep them.
            return restoredBlocks(prev, foldCarriedThinking(snapshot.blocks, carried, snapCompletedLen) as StreamingBlock[], sameBoundary);
          });
          // Non-regressive sync: snapshot only allowed to promote isStreaming false→true.
          // Rationale: a stale server-side buffer (cleared 2s after previous session:result)
          // returns isStreaming=false even while a new turn is live; unconditional sync
          // would flip the active stream to 'done' and trigger the downstream defensive
          // clear, wiping live blocks.  Termination of a turn now relies solely on real
          // events: session:result / session:error / session:status-changed backstop.
          setIsStreaming((prev) => {
            if (snapshot.isStreaming && !prev) {
              log.info('stream', `resubscribe snapshot → isStreaming false→true`, { sessionId: sid });
              return true;
            }
            if (!snapshot.isStreaming && prev) {
              log.info('stream', `resubscribe snapshot stale (prev=true, snap=false) — ignoring`, { sessionId: sid });
            }
            return prev;
          });
        }
      })
      .catch(() => {
        resubscribePending.current = false;
      });
  }, []);

  // Cancel safety timer when isStreaming becomes true or sessionId changes
  useEffect(() => {
    if (isStreaming && safetyTimerRef.current) {
      clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }
  }, [isStreaming]);

  useEffect(() => {
    return () => {
      if (safetyTimerRef.current) {
        clearTimeout(safetyTimerRef.current);
        safetyTimerRef.current = null;
      }
    };
  }, [sessionId]);

  // ── Incremental updates (broadcast to all clients; filtered by sessionId client-side) ──

  // Handle text deltas — coalesced on a timer (see TEXT_FLUSH_INTERVAL_MS below).
  // Historic name kept (textDeltaRaf) — it used to be a rAF handle; now a timeout id.
  const textDeltaRaf = useRef<number | null>(null);
  // ── TTFT forensics (inc-1786665503510 "text renders only at the very end") ──
  // Per-turn one-shot markers: arrival of the FIRST main-lane text delta over
  // the WS, and the FIRST flush of text into React state (≈ first paint).
  // Together with the server's "first text emit of turn" line they attribute a
  // felt stall to a layer: server emitted early + browser arrived late = WS/
  // event-bus lag; arrived early + flushed late = render-side coalescing bug;
  // all three late together = the model genuinely produced text late (today's
  // proven case: Bedrock TTFB + text block last in the turn). Reset on the
  // false→true isStreaming edge (new turn) and on session switch.
  const sawFirstTextDelta = useRef(false);
  const sawFirstTextFlush = useRef(false);
  // msgId of the message currently accumulating in streamBuffer. ACP-dialect
  // boundary rule: when an incoming delta carries a DIFFERENT msgId, the
  // previous message is complete — flush it and start a fresh block. Stamped
  // onto the block so promotion can match it against history by id.
  const currentTextMsgId = useRef<string | undefined>(first.held?.textMsgId);

  /** Flush any pending rAF text update synchronously, then cancel the frame.
   *  Called before streamBuffer is cleared (tool-use, result, error, session switch)
   *  to prevent data loss from the race: delta→rAF queued→buffer cleared→rAF fires with empty. */
  const flushPendingTextRaf = useCallback(() => {
    if (textDeltaRaf.current !== null) {
      clearTimeout(textDeltaRaf.current);
      textDeltaRaf.current = null;

      // Apply buffered text synchronously. Merge/new-block/liveness rules live
      // in the reducer (single copy): merge only into a LIVE main-lane text
      // block of the SAME message.
      const accumulated = streamBuffer.current;
      const msgId = currentTextMsgId.current;
      if (accumulated) {
        if (!sawFirstTextFlush.current) {
          sawFirstTextFlush.current = true;
          log.info('stream', 'first text flush to blocks (sync)', { sessionId: activeSessionId.current });
        }
        setBlocks((prev) => writeMainText(prev, accumulated, msgId, completedLen.current));
      }
    }
  }, []);

  /** Flush for a CARD that interrupts the text (tool / system / permission), and
   *  set the accumulator to what must be carried into the block after the card:
   *  an unfinished tag belongs to the text that finishes it, never to the text
   *  before the card (inc-1788209680147 — see flushMainTextForInterrupt).
   *  Replaces the old `flushPendingTextRaf(); streamBuffer.current = ''` pair at
   *  those call sites; turn-end paths keep clearing outright. */
  const interruptPendingText = useCallback(() => {
    textCut.current++;
    if (textDeltaRaf.current !== null) {
      clearTimeout(textDeltaRaf.current);
      textDeltaRaf.current = null;
    }
    const accumulated = streamBuffer.current;
    if (!accumulated) return;
    const msgId = currentTextMsgId.current;
    // The split is a pure function of the buffer, so computing it here (for the
    // accumulator) and again inside the updater (for the blocks) cannot disagree.
    streamBuffer.current = splitPendingMarkup(accumulated).pending;
    if (!sawFirstTextFlush.current && accumulated !== streamBuffer.current) {
      sawFirstTextFlush.current = true;
      log.info('stream', 'first text flush to blocks (interrupt)', { sessionId: activeSessionId.current });
    }
    setBlocks((prev) => flushMainTextForInterrupt(prev, accumulated, msgId, completedLen.current).blocks);
  }, []);

  // Status events are reduced before React listeners run. This effect consumes
  // the accepted store value, so stale REST and equal-revision conflicts cannot
  // stop a live stream.
  useEffect(() => {
    const processStatus = processStatusNow;
    if (!sessionId || !processStatus) return;

    if (processStatus !== 'running') {
      flushPendingTextRaf();
      flushPendingThinking();
      setIsStreaming((previous) => {
        if (previous) {
          log.info('stream', `status-store ps=${processStatus} → isStreaming true→false`, {
            sessionId,
            revision: sessionStatusStore.getStatus(sessionId)?.statusRevision,
          });
        }
        return false;
      });
      // Every block so far is complete: the drawn ones now (the ref), and the ones a flush above
      // just queued once React runs the updater (it returns its input, so it draws nothing).
      completedLen.current = Math.max(completedLen.current, blocksLenRef.current);
      setBlocks((previous) => {
        completedLen.current = Math.max(completedLen.current, previous.length);
        return previous;
      });
      return;
    }

    // Resting: a turn starting is the cache's to follow; showing the page restores it (no read then).
    if (pageRests()) return;
    doResubscribe(sessionId);
    if (safetyTimerRef.current) clearTimeout(safetyTimerRef.current);
    safetyTimerRef.current = setTimeout(() => {
      safetyTimerRef.current = null;
      if (activeSessionId.current !== sessionId) return;
      // Read off the ref: a setter called to read the state leaves its call in the queue (useSetOnChange.ts).
      if (isStreamingRef.current) return;
      resubscribePending.current = false;
      doResubscribe(sessionId);
    }, 3000);
  }, [sessionId, processStatusNow, doResubscribe, flushPendingTextRaf]);

  // Cancel pending flushes on unmount to avoid setState on unmounted component
  useEffect(() => {
    return () => {
      if (textDeltaRaf.current !== null) {
        clearTimeout(textDeltaRaf.current);
        textDeltaRaf.current = null;
      }
      dropPendingThinking();
    };
  }, [dropPendingThinking]);

  useEvent('session:text-delta', (data) => {
    const { sessionId: sid, delta, msgId, parentToolUseId, subagentType, taskDescription } = data as {
      sessionId: string; delta: string; taskId: string; msgId?: string; parentToolUseId?: string;
      subagentType?: string; taskDescription?: string;
    };
    if (!sessionId || sid !== sessionId || pageRests()) return; // defensive client-side check

    setIsStreaming((prev) => {
      if (!prev) log.info('stream', 'text-delta → isStreaming false→true', { sessionId: sid });
      return true;
    });

    // TTFT: first main-lane text delta ARRIVAL at the browser (compare with the
    // server's "first text emit of turn" line — same sessionId, same clock family).
    if (!parentToolUseId && !sawFirstTextDelta.current) {
      sawFirstTextDelta.current = true;
      log.info('stream', 'first text-delta arrived', { sessionId: sid });
    }

    // Subagent lane: the CLI interleaves inline-subagent text into the middle
    // of the main turn's token stream. It must NEVER touch the main rAF
    // accumulator (that's what split main text mid-token) — append/merge
    // directly into this lane's own block. Subagent text arrives as whole
    // message chunks (assistant lines, not token streams), so no rAF coalescing
    // is needed.
    if (parentToolUseId) {
      setBlocks((prev) => appendLaneText(prev, { delta, msgId, parentToolUseId, subagentType, taskDescription }));
      return;
    }

    // Prose follows the reasoning that produced it: land the reasoning first.
    flushPendingThinking();
    // Message boundary: a different msgId means the previous message finished —
    // flush its pending rAF content, then restart the accumulator for the new one.
    if (msgId && currentTextMsgId.current && msgId !== currentTextMsgId.current) {
      flushPendingTextRaf();
      textCut.current++;
      streamBuffer.current = '';
    }
    if (msgId) currentTextMsgId.current = msgId;
    streamBuffer.current += delta;

    if (textDeltaRaf.current === null) {
      // Coalesce to ~6 updates/sec, not 60. Every flush re-parses the WHOLE
      // accumulated turn text as markdown (StreamingTextBlock), so at rAF rate
      // a long answer costs a full marked() parse of tens of KB per frame —
      // measured as the dominant main-thread load with 2-3 session columns
      // streaming (the 2026-08-03 "everything times out at exactly 15s" jam:
      // fetch callbacks starved behind render work). 150ms is imperceptible
      // for reading prose; flushPendingTextRaf still forces synchronous
      // catch-up at every semantic boundary (tool-use, result, msg switch).
      textDeltaRaf.current = window.setTimeout(() => {
        textDeltaRaf.current = null;
        const accumulated = streamBuffer.current;
        const accMsgId = currentTextMsgId.current;
        if (accumulated && !sawFirstTextFlush.current) {
          sawFirstTextFlush.current = true;
          log.info('stream', 'first text flush to blocks', { sessionId: activeSessionId.current });
        }
        setBlocks((prev) => writeMainText(prev, accumulated, accMsgId, completedLen.current));
      }, TEXT_FLUSH_INTERVAL_MS);
    }
  });

  // Handle tool use events
  useEvent('session:tool-use', (data) => {
    const { sessionId: sid, toolName, toolUseId, input, planContent, parentToolUseId, subagentType, taskDescription, msgId } = data as {
      sessionId: string; toolName: string; toolUseId: string;
      input?: Record<string, unknown>; taskId: string; planContent?: string; parentToolUseId?: string;
      subagentType?: string; taskDescription?: string; msgId?: string;
    };
    if (!sessionId || sid !== sessionId || pageRests()) return;

    setIsStreaming(true);
    // A MAIN-lane tool call interrupts the main text flow — flush and reset the
    // accumulator, and land the reasoning that led to this call before the call
    // itself. A subagent tool call (parentToolUseId set) lives in its own lane
    // and must NOT cut the main turn's text mid-token.
    if (!parentToolUseId && !findToolCall(blocksNowRef.current, toolUseId)) {
      interruptPendingText();
      flushPendingThinking();
    }

    setBlocks((prev) => {
      // The same toolUseId again (a replay) folds into the block it names
      // (appendToolCall), never a second panel; the WARN says where it came from.
      const existing = findToolCall(prev, toolUseId);
      if (existing) {
        log.warn('frontend', 'session:tool-use DUPLICATE — toolUseId already in blocks', {
          sessionId: sid, toolUseId, toolName,
          existingStatus: existing.status,
          totalBlocks: prev.length,
        });
      }
      return appendToolCall(prev, { toolUseId, toolName, input, planContent, parentToolUseId, subagentType, taskDescription, msgId });
    });
  });

  // Handle tool result events
  useEvent('session:tool-result', (data) => {
    const { sessionId: sid, toolUseId, result, isError } = data as {
      sessionId: string; toolUseId: string; result: string; taskId: string; isError?: boolean;
    };
    if (!sessionId || sid !== sessionId || pageRests()) return;

    setBlocks((prev) => backfillToolResult(prev, toolUseId, result, toolResultFailed(result, isError)));
  });

  useEvent('session:thinking-delta', (data) => {
    const { sessionId: sid, delta, msgId, parentToolUseId } = data as {
      sessionId: string; delta: string; msgId?: string; parentToolUseId?: string;
    };
    if (!sessionId || sid !== sessionId || pageRests()) return;

    setIsStreaming(true);

    // Subagent lane — same isolation rule as text-delta (whole-message chunks,
    // no rAF coalescing needed).
    if (parentToolUseId) {
      setBlocks((prev) => appendLaneThinking(prev, { delta, msgId, parentToolUseId }));
      return;
    }

    // Reasoning interrupts prose the way a card does: prose still buffered is
    // an earlier message's, so land it now — otherwise its next flush finds a
    // thinking tail, cannot merge, and pushes the whole text again as a
    // duplicate block. Only an unfinished tag rides across.
    interruptPendingText();
    // Message boundary (same rule as text): a different msgId means the previous
    // message's reasoning is complete — land it under ITS id before buffering
    // the new message's first delta.
    if (msgId && currentThinkingMsgId.current && msgId !== currentThinkingMsgId.current) {
      flushPendingThinking();
    }
    if (msgId) currentThinkingMsgId.current = msgId;
    pendingThinking.current += delta;

    // Coalesced on the text timer, not per frame: a stream sends a thinking
    // delta about every 50 ms, so a frame-rate flush re-rendered the column for
    // nearly every delta (reasoning is folded by default; nothing on screen
    // needs it sooner). Boundaries still land it synchronously (flushPendingThinking).
    if (thinkingDeltaRaf.current === null) {
      thinkingDeltaRaf.current = window.setTimeout(() => {
        thinkingDeltaRaf.current = null;
        const incoming = pendingThinking.current;
        const accMsgId = currentThinkingMsgId.current;
        pendingThinking.current = '';
        if (!incoming) return;
        setBlocks((prev) => appendMainThinking(prev, incoming, accMsgId, completedLen.current));
      }, TEXT_FLUSH_INTERVAL_MS);
    }
  });

  // ── Unknown-event catch-all: surface as an info system block so new CLI
  //    event types never silently disappear from the UI. ──
  useEvent('session:unknown-event', (data) => {
    const { sessionId: sid, scope, eventType, snippet } = data as {
      sessionId: string; scope: string; eventType: string; snippet: string;
    };
    if (!sessionId || sid !== sessionId || pageRests()) return;

    // A card: same boundary rule as session:system-event below.
    interruptPendingText();
    flushPendingThinking();
    setBlocks((prev) => appendSystemBlock(prev, {
      variant: 'info', message: `Unknown Claude event: ${scope}:${eventType}`, detail: snippet,
    }));
  });

  // Handle system events (compact, error, info notifications)
  useEvent('session:system-event', (data) => {
    const { sessionId: sid, variant, message, detail, progress, uuid, cliError } = data as {
      sessionId: string; variant: 'compact' | 'error' | 'info'; message: string;
      detail?: string; progress?: boolean; uuid?: string; cliError?: true;
    };
    if (!sessionId || sid !== sessionId || pageRests()) return;

    // Don't set isStreaming — system events are notifications, not active text streaming.
    interruptPendingText();
    flushPendingThinking();

    setBlocks((prev) => appendSystemBlock(prev, { variant, message, detail, progress, uuid, ...(cliError ? { cliError } : {}) }));
  });

  // Claude Code took a user line here: a marker block (renders nothing; the chat
  // places that message at it, web/src/stream/chat-order.ts). The text before it is
  // flushed first, so the marker lands after every word the model wrote before.
  useEvent('session:user-line', (data) => {
    const { sessionId: sid, uuid, rowIds } = data as { sessionId: string; uuid: string; rowIds?: string[] };
    if (!sessionId || sid !== sessionId || pageRests() || !uuid) return;
    interruptPendingText();
    flushPendingThinking();
    setBlocks((prev) => appendUserLineBlock(prev, uuid, rowIds));
  });

  // A Stop hook's note sent the turn on past the reply it had ended on: that reply stays an answer.
  useEvent('session:reply-held', (data) => {
    const { sessionId: sid, msgId, wholeAgain } = data as { sessionId: string; msgId: string; wholeAgain?: true };
    if (!sessionId || sid !== sessionId || pageRests() || !msgId) return;
    if (wholeAgain) {
      // Written again whole (a retry of a reply cut off): the new one takes no unfinished tag of this one.
      flushPendingTextRaf();
      textCut.current++;
      streamBuffer.current = '';
      currentTextMsgId.current = undefined;
    } else {
      interruptPendingText();
    }
    setBlocks((prev) => markReplyStays(prev, msgId));
  });

  // Handle permission request events (control_request from Claude Code)
  useEvent('session:permission-request', (data) => {
    const { sessionId: sid, requestId, toolName, input, reason, acpOptions, toolUseId } = data as {
      sessionId: string; requestId: string; toolName: string;
      input?: Record<string, unknown>; reason?: string; toolUseId?: string;
      acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>;
    };
    if (!sessionId || sid !== sessionId || pageRests()) return;

    // Dedup against what is actually RENDERED, not the grow-only
    // seenPermissionIds set. That set outlives the blocks it guards: a server
    // restart wipes the stream buffer, the reconnect snapshot (no permission
    // block) evicts the card, and every 60s re-emit then bounced off the stale
    // id — the card never came back and the session sat on "working…" until a
    // new message auto-denied it (reported 2026-08-16, 2145s stuck).
    // Presence-in-blocks makes the periodic re-emit the self-heal path.
    // interruptPendingText nests its own setBlocks, so flush OUTSIDE the updater;
    // the extra flush on a duplicate re-emit is harmless (it's a no-op between
    // text deltas of a blocked turn).
    interruptPendingText();
    flushPendingThinking();
    setBlocks(prev => appendPermissionBlock(prev, {
      requestId, toolName, input, reason, acpOptions, toolUseId,
    }));
  });

  // Handle permission resolved events (update block status from pending → allowed/denied)
  useEvent('session:permission-resolved', (data) => {
    const { sessionId: sid, requestId, allowed } = data as {
      sessionId: string; requestId: string; allowed: boolean;
    };
    if (!sessionId || sid !== sessionId || pageRests()) return;
    setBlocks(prev => resolvePermissionBlock(prev, requestId, allowed));
  });

  // Handle session result (streaming done). NOTE: session:batch-completed for
  // the same turn reliably arrives BEFORE this event (server bus fans out
  // synchronously in subscription order; the result re-emit awaits task
  // enrichment) — nothing here may assume result-first ordering.
  useEvent('session:result', (data) => {
    const { sessionId: sid } = data as { sessionId: string };
    if (!sessionId || sid !== sessionId || pageRests()) return;

    // Flush any pending text and reasoning before clearing — prevents last-frame
    // data loss, and keeps a reasoning tail on THIS side of the merge boundary.
    flushPendingTextRaf();
    flushPendingThinking();
    setIsStreaming((prev) => {
      log.info('stream', `session:result → isStreaming ${prev}→false`, { sessionId: sid });
      return false;
    });
    setBlocks((prev) => {
      // Merge boundary: everything present now belongs to the completed turn.
      // The next turn's deltas must open new blocks, never rewrite these.
      // Nothing is deleted here — the render filter hides blocks once history
      // absorbs them (non-destructive single-timeline model).
      completedLen.current = prev.length;
      log.info('stream', `session:result blocks=${prev.length} (kept; hidden on absorption)`, { sessionId: sid });
      return prev;
    });
    textCut.current++;
    streamBuffer.current = '';
    // TTFT markers are per-turn — re-arm for the next turn.
    sawFirstTextDelta.current = false;
    sawFirstTextFlush.current = false;
  });

  // Handle session error (streaming done with error)
  useEvent('session:error', (data) => {
    const { sessionId: sid, error, retryAt, saidOnMessage } = data as { sessionId: string; error?: string; retryAt?: string; saidOnMessage?: boolean };
    if (!sessionId || sid !== sessionId || pageRests()) return;
    // A send the host did not answer in time waits on a clock: no turn ran or ended,
    // and its bubble says why it waits (session:delivery-held), not an error row.
    if (retryAt) return;

    flushPendingTextRaf();
    flushPendingThinking();
    setIsStreaming(false);
    textCut.current++;
    streamBuffer.current = '';
    // TTFT markers are per-turn — error ends the turn.
    sawFirstTextDelta.current = false;
    sawFirstTextFlush.current = false;

    // Show the error inline in the session chat timeline. A gone folder is said once, by
    // the panel's banner and the message's own row (FolderGoneBanner), with the way on.
    // A message the error parked says it on its own row, with Retry (saidOnMessage): said once.
    // The exit of a process a person's Stop ended (endedByPerson) ends the turn with no error row.
    if (error && !isFolderGoneReason(error) && !saidOnMessage && sessionErrorTellsPerson(data)) {
      const detail = error.length > 500 ? error.slice(0, 500) + '…' : error;
      setBlocks((prev) => {
        const next = appendSystemBlock(prev, { variant: 'error', message: 'Session error', detail });
        completedLen.current = next.length; // error ends the turn
        return next;
      });
    } else {
      setBlocks((prev) => {
        completedLen.current = prev.length;
        return prev;
      });
    }
  });

  // Memory reclamation (single-timeline model): the render filter has proven
  // EVERY block absorbed by history — the array renders nothing, so dropping it
  // has zero visual effect. All-or-nothing by design: partial deletion is what
  // made the old model ordering-sensitive (shifted anchors, stale boundaries).
  // hiddenCount comes from the caller's computeRenderFilter result; comparing
  // against the CURRENT length guards against a block appended after that
  // computation (then count < length → no-op, retried next render).
  const resetIfAbsorbed = useCallback((hiddenCount: number): boolean => {
    // Hidden, the blocks drawn are not the session's (the cache holds the newer ones); just shown,
    // the restore of the newer ones is not drawn yet: a reset now would drop what the cache holds.
    if (isStreamingRef.current || pageRests() || stoodAside.current || restoring.current) return false;
    if (blocksLenRef.current === 0 || hiddenCount < blocksLenRef.current) return false;
    log.info('stream', `resetIfAbsorbed: all ${blocksLenRef.current} blocks absorbed → reset`, { sessionId: activeSessionId.current });
    setBlocks([]);
    blocksLenRef.current = 0;
    completedLen.current = 0;
    textCut.current++;
    streamBuffer.current = '';
    currentTextMsgId.current = undefined;
    if (activeSessionId.current) clearStreamState(activeSessionId.current);
    return true;
  }, []);

  return { blocks, isStreaming, completedLen: completedLen.current, resetIfAbsorbed, takenUp };
}
