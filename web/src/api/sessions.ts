import { INITIAL_HISTORY_TURNS } from '@open-walnut/history-turn-window';
import { chatReadsWritten, writtenReadSent } from '@/cache/written-answers';
import { apiGet, apiPatch, apiPost, apiPut, ApiError, type FetchLane } from './client';
import { isComingBackAnswer } from './coming-back-codes';
import { SharedReads } from './shared-read';
import { readSessionRecord, type SessionRecordReadOptions } from './session-record-read';
import type { SessionSummary, SessionRecord, SessionEffort, SessionModelCatalogEntry, SessionEngine, SessionCronMetadata, Task } from '@open-walnut/core';
import type { ImageAttachment } from './chat';
import type { SessionHistoryMessage } from '@/types/session';
import type { RowLine } from '../../../src/core/org/row-lines';
import { log } from '@/utils/log';
import { foundGone, foundThere } from '@/utils/found-gone';
import { noteFullReadCut } from '@/utils/session-open-latency';
import { personHasPressed, personWaits } from '@/utils/press-served';
import type { HostStatus } from './hosts';
import { serverRoleNow } from './server-role';
import { getAllHostStatus } from '@/hooks/useHostStatus';
import { NO_PREWARM_KINDS, isConnectingPhaseWire, type HostGateBody, type HostGateCode } from '@open-walnut/host-problem';
import { isPlaceholderColumnId } from '@/utils/column-ids';
import { recordFinishedAgentIds } from '@/cache/finished-agents-store';
import {
  seedSessionStatus,
  seedTaskSessionStatuses,
  sessionStatusStore,
} from '@/stores/session-status-store';
import { registerSessionTitle } from '@/stores/entity-label-store';
import { patchSessionMentionTitle } from '@/stores/session-mention-index';
import { getEngineCatalog } from '@/hooks/useEngineCatalog';
import { engineEntry, type LaunchEngine } from '@/utils/engines';
import { wsClient } from './ws';
import { knownFallbackEngine } from './engine-fallback';
import { seedLaunchPrompt } from '@/components/sessions/launch-prompt-seed';
import {
  catalogCwd,
  clearEngineModelCatalogCache,
  getEngineModelCacheGeneration,
  getFreshEngineModelCatalog,
  recordEngineModelCatalog,
  shouldInvalidateEngineCatalog,
  type EngineModelCatalog,
} from './engine-model-cache';
import {
  createWorkingDirsCache,
  hostsToPrewarm,
  type ConfiguredHost,
  type FoundHost,
  type WorkingDirEntry,
  type WorkingDirsResult,
} from './working-dirs-cache';

export type { ConfiguredHost, FoundHost, WorkingDirEntry, WorkingDirsResult } from './working-dirs-cache';
export { getCachedEngineModelCatalog, getEngineModelCacheGeneration, subscribeEngineModelCache } from './engine-model-cache';

wsClient.onEvent('config:changed', (event) => {
  if (shouldInvalidateEngineCatalog(event)) clearEngineModelCatalogCache();
});

/** Opportunistic <session-ref/> pill-title seeding: there is no client-side
 *  all-sessions store, so any fetched record's title is registered here and
 *  unresolved pills keep their label fallback. The "@" palette's cached index is
 *  patched from the same choke point — it has a 30s TTL, so a title it holds
 *  would otherwise stay wrong for up to half a minute after a rename. */
function seedSessionTitle(session: { claudeSessionId?: string; title?: string } | null | undefined): void {
  if (!session?.claudeSessionId) return;
  registerSessionTitle(session.claudeSessionId, session.title);
  if (session.title) patchSessionMentionTitle(session.claudeSessionId, session.title);
}

/**
 * Rename a session (no linked task) OPTIMISTICALLY: the `<session-ref/>` pills
 * and the "@" palette show the new title in the same frame, and the PATCH only
 * confirms. Registering just the response meant a stalled server left the
 * header renamed while every pill kept the old title.
 */
export async function renameSession(
  sessionId: string,
  title: string,
  previousTitle?: string,
): Promise<SessionRecord> {
  registerSessionTitle(sessionId, title);
  patchSessionMentionTitle(sessionId, title);
  try {
    return await updateSession(sessionId, { title });
  } catch (err) {
    if (previousTitle) {
      registerSessionTitle(sessionId, previousTitle);
      patchSessionMentionTitle(sessionId, previousTitle);
    }
    throw err;
  }
}

export async function fetchSessions(): Promise<SessionSummary[]> {
  const res = await apiGet<{ sessions: SessionSummary[] }>('/api/sessions');
  for (const session of res.sessions) seedSessionStatus(session, 'rest:session-list');
  return res.sessions;
}

export async function fetchRecentSessions(limit?: number): Promise<SessionSummary[]> {
  const params = limit ? { limit: String(limit) } : undefined;
  const res = await apiGet<{ sessions: SessionSummary[] }>('/api/sessions/recent', params);
  for (const session of res.sessions) seedSessionStatus(session, 'rest:session-list');
  return res.sessions;
}

/** Server-side session search (title / task title / cwd / host) over the FULL
 *  list — the client never holds all sessions, so filtering happens in the
 *  /recent route's ?q= handler. Empty q = plain recent list. */
export async function searchSessions(q: string, limit = 30): Promise<SessionRecord[]> {
  const params: Record<string, string> = { limit: String(limit) };
  if (q.trim()) params.q = q.trim();
  const res = await apiGet<{ sessions: SessionRecord[] }>('/api/sessions/recent', params);
  for (const session of res.sessions) {
    seedSessionStatus(session, 'rest:session-list');
    seedSessionTitle(session);
    rememberRecord(session.claudeSessionId, session);
  }
  return res.sessions;
}

export async function fetchSessionSummaries(limit?: number): Promise<SessionSummary[]> {
  const params = limit ? { limit: String(limit) } : undefined;
  const res = await apiGet<{ summaries: SessionSummary[] }>('/api/sessions/summaries', params);
  return res.summaries;
}

const STATUS_HYDRATION_BATCH_SIZE = 100;

/** The sessions a task's status pills read: its slots plus its newest historical id. */
export function taskSessionIds(tasks: Iterable<Task>): string[] {
  const ids = new Set<string>();
  for (const task of tasks) {
    if (task.session_id) ids.add(task.session_id);
    if (task.plan_session_id) ids.add(task.plan_session_id);
    if (task.exec_session_id) ids.add(task.exec_session_id);
    const historicalIds = task.session_ids ?? [];
    const latestHistoricalId = historicalIds[historicalIds.length - 1];
    if (latestHistoricalId) ids.add(latestHistoricalId);
  }
  return [...ids];
}

/**
 * Whether a task list load hydrates this task's sessions. A board holds
 * thousands of finished tasks (4,792 sessions against 164 of open tasks,
 * 2026-09-29), and hydrating them all was 48 serial requests on every load. A
 * finished task keeps the status its list payload seeded, live events still
 * update it, and opening it hydrates it (hydrateTaskSessionStatuses).
 */
export function isTaskOpenForStatus(task: Pick<Task, 'phase' | 'status'>): boolean {
  return task.phase !== 'COMPLETE' && task.status !== 'done';
}

/** taskSessionIds over the open tasks only (see isTaskOpenForStatus). */
export function openTaskSessionIds(tasks: Iterable<Task>): string[] {
  const open: Task[] = [];
  for (const task of tasks) if (isTaskOpenForStatus(task)) open.push(task);
  return taskSessionIds(open);
}

/** Hydrate these tasks' sessions now, finished tasks included (a task being opened). */
export function hydrateTaskSessionStatuses(tasks: Iterable<Task>): Promise<void> {
  return hydrateSessionStatuses(taskSessionIds(tasks));
}

// Sessions whose status a hydration batch answered since this page loaded (the kanban lays its
// cards out only once its team's statuses are this fresh, N5).
const hydratedSessions = new Set<string>();

/** True once a status hydration answered for this session in this page. */
export function sessionStatusHydrated(sessionId: string): boolean {
  return hydratedSessions.has(sessionId);
}

export async function hydrateSessionStatuses(sessionIds: Iterable<string>): Promise<void> {
  const uniqueIds = [...new Set(sessionIds)]
    .filter((sessionId) => sessionId && !isPlaceholderColumnId(sessionId));
  for (let index = 0; index < uniqueIds.length; index += STATUS_HYDRATION_BATCH_SIZE) {
    const ids = uniqueIds.slice(index, index + STATUS_HYDRATION_BATCH_SIZE);
    const cronGeneration = sessionStatusStore.getCronRequestGeneration();
    const startedAt = performance.now();
    try {
      const res = await apiGet<{ statuses: Record<string, unknown>; cron?: Record<string, SessionCronMetadata> }>(
        '/api/sessions/status',
        { ids: ids.join(',') },
      );
      const snapshots = Object.values(res.statuses ?? {});
      const accepted = sessionStatusStore.applyVersionedBatch(snapshots, 'rest:session-list');
      for (const id of ids) hydratedSessions.add(id);
      log.info('session-status', 'status batch hydrated', {
        requested: ids.length,
        received: snapshots.length,
        accepted,
        elapsedMs: Math.round(performance.now() - startedAt),
      });
      if (cronGeneration === sessionStatusStore.getCronRequestGeneration()) {
        for (const metadata of Object.values(res.cron ?? {})) sessionStatusStore.applyCron(metadata, 'rest:session-list');
      }
    } catch (error) {
      // Mixed-version servers may not expose the hydration endpoint yet. The
      // task payload's legacy status remains available as a fallback.
      log.warn('session-status', 'task status hydration failed', {
        sessionIds: ids,
        error: String(error),
      });
    }
  }
}

// Re-export from canonical types
export type { SessionHistoryMessage } from '@/types/session';

export interface SessionHistoryResult {
  messages: SessionHistoryMessage[];
  /** First-paint source for latency records; absent on older servers. */
  firstPaintSource?: 'snapshot' | 'ready' | 'preview';
  snapshot?: string;
  /** Prefix rows whose CONTENT changed after we synced them — upsert by msgId, do
   *  NOT append. An Agent/Task row gains `bgTaskFinished` from a task-notification
   *  the CLI writes long after the row itself (74s in the measured incident), and a
   *  tool row gains its `result` late. Without applying these, the client's prefix
   *  is frozen mid-flight and the agent's lane blocks never get absorption proof —
   *  a phantom Agent box sits at the bottom of the timeline (inc-1785965937858). */
  revisedMessages?: SessionHistoryMessage[];
  /** A delta's thread lines for rows already held (reply_turn_threads, src/core/org/row-lines.ts). */
  rowLines?: RowLine[];
  /** The first held row whose turn that delta placed whole (src/core/org/row-lines.ts applyRowLines). */
  rowLinesFrom?: string;
  forkBoundaryIndex?: number;
  /** Given when these rows begin where the fork does and bring none of its source's (server:
   *  core/sessions/fork-prefix.ts sourceHoldsEarlier). Never beside a `forkBoundaryIndex`.
   *  true: an earlier part is in the source and cannot be read from here (EarlierInSourceLine);
   *  false: there is none, the fork holds the whole conversation; absent: not such an answer. */
  earlierInSource?: boolean;
  /** A fork's source whose transcript holds what is above the first of these rows: the next older
   *  page is asked of it (fetchSessionHistoryBefore `from`). Only on a whole list, never a tail of one. */
  olderFrom?: string;
  /** A fork's sources could not be read now (their host away, the history storage not answering):
   *  these are the fork's own rows alone, and this is why, in words for the person
   *  (HistoryNotReadable `earlier`). Never beside `forkBoundaryIndex` or `earlierInSource`, and the
   *  answer names no first message: a reader that holds an answer which says one of those keeps
   *  it (hooks/history-merge.ts keptOverUnreadSources). */
  earlierNotReadable?: string;
  /** The session this one was forked from (its rows come first in a whole read). */
  forkedFromSessionId?: string;
  /** Orphan finished-agent toolUseIds (inc-1786496042099): nested background
   *  agents proven STOPPED by a canonical <task-notification>, whose tool_use
   *  row never reaches the canonical JSONL (it exists only in the daemon
   *  stream) — so no history row can ever carry the id. Rides OUTSIDE the
   *  messages array (cursor space unchanged); the render filter counts these
   *  as finished-parent lane evidence. Omitted when empty. */
  finishedAgentIds?: string[];
  /** Combined-message count at the source of truth = the cursor for the NEXT delta fetch. */
  cursor?: number;
  /** True when `messages` is an incremental slice (since was honored); false/undefined = full payload. */
  delta?: boolean;
  /** True when the live read failed and the server served its last good parse
   *  (SSH down / daemon timeout). Render it, but show a degraded banner and do
   *  NOT advance the delta cursor off it. */
  stale?: boolean;
  /** Human-readable reason for `stale` (the underlying read error). */
  staleReason?: string;
  /** The read is still arriving from the host (a slow link that answers) and
   *  goes on there: keep what is shown and ask again at once, which joins it.
   *  `from` is the host's label. Comes with `stale`. */
  loading?: { from: string };
  /** Set when session exists but history file is unavailable (remote unreachable, file deleted). */
  historyUnavailable?: string;
  /** True when the payload came from a BOUNDED window read (whale transcript /
   *  cold tail-bounded read): `total` is the window length, not the source's
   *  message count, so olderHidden can't be computed from it — but older
   *  messages DO exist; show an uncounted "Load earlier" affordance. */
  windowed?: boolean;
  /** The server answered from the page it fetched before the click, with no ask of the chat's host. */
  held?: boolean;
  /** With `held`: the mark of the ask the server made of that host for the question that follows; sent back with it. */
  heldAsk?: string;
  /** The session's TRUE first user message (server computes it from the full
   *  parse before tail-slicing). The pinned "Initial Prompt" bubble must use
   *  this, never the head of the tail-sliced window. Absent on deltas and on
   *  windowed/degraded payloads where the server doesn't hold the real head. */
  initialUserText?: string;
  /** Message count at the SOURCE (before any `?tail=` slice). Lets a payload
   *  that carries no `cursor` (the Phase-1 streams read) still tell the UI that
   *  older messages exist, so the "Load earlier" affordance and the pinned
   *  initial prompt render in the FIRST paint instead of appearing above the
   *  reader a second later and shoving the conversation down. */
  total?: number;
}

/** Lazy history: first load fetches only the last N messages (server `?tail=`).
 *  Older messages backfill on demand ("Show earlier" past what we hold). */
export const HISTORY_TAIL_LIMIT = 400;

// ── Identical-request coalescing ─────────────────────────────────────────────
// The same history request routinely fires more than once at the same moment:
// SessionPanel and SessionChatHistory each mount a useSessionHistory for the
// SAME session (two full fetches per open), and a turn's batch-completed
// triggers both the hook's delta and session-cache's background delta (two
// identical ?since= requests, observed as pairs in the prod log). One in-flight
// request per exact shape serves every concurrent caller. The underlying fetch
// aborts only when EVERY subscriber has aborted — an aborted subscriber simply
// stops caring (callers already guard with `cancelled` flags), it must not
// kill the request for the others.
// The shared-read rules (shared-read.ts): an aborted subscriber still gets the answer, the
// request is cancelled once the last one left (after the commit), and a caller the person waits
// on raises the read's claim to the kept connection while it waits. The claim stays when that
// caller leaves: the chat's other reader of the same screen still waits on it.
const inflightHistory = new SharedReads<SessionHistoryResult>({ joinSent: true, keepClaims: true });

// A read asked for because the session moved on (its turn ended, a notice rewrote a
// row, it erred) never joins a read that started before that event: the older read
// answers with the server's state from before it, and nothing asks again. The turn's
// end read joined the read its stream end had started a moment earlier, so the final
// row never reached history (2026-11-02, codex-stream-retry on 8 of 10 CI runs).
// Each such event starts a new epoch for its session; only reads of one epoch join.
// The bump runs as a wildcard listener, which the socket calls before every named
// listener, so every caller reacting to the event already asks in the new epoch.
const HISTORY_MOVING_EVENTS = new Set(['session:batch-completed', 'session:result', 'session:error', 'session:system-event']);
const historyEpochs = new Map<string, number>();
let historyEpochAll = 0;

export function noteSessionHistoryMoved(sessionId?: string): void {
  if (!sessionId) { historyEpochAll += 1; return; }
  historyEpochs.set(sessionId, (historyEpochs.get(sessionId) ?? 0) + 1);
}

wsClient.subscribeAll((name, data) => {
  if (name === '_ws:reconnected') { noteSessionHistoryMoved(); return; }
  if (!HISTORY_MOVING_EVENTS.has(name)) return;
  const sid = (data as { sessionId?: unknown } | null)?.sessionId;
  if (typeof sid === 'string' && sid) noteSessionHistoryMoved(sid);
});

export async function fetchSessionHistory(
  sessionId: string,
  opts?: {
    source?: 'streams'; signal?: AbortSignal; since?: number;
    /** Identity of the newest uniquely-identified message we hold (+ rows after it).
     *  The server slices after THAT message rather than after `since` messages —
     *  see web/src/hooks/history-anchor.ts. */
    anchorMsgId?: string; anchorTail?: number;
    /** msgIds we hold an UNSETTLED copy of and want re-served (see collectUnsettledIds). */
    reviseIds?: string[];
    /** A delta that also carries the thread lines of the rows we hold (`rowLines`, experiment
     *  reply_turn_threads): only the read a turn's thread write causes asks (useTurnWroteRefresh.ts).
     *  `wide`: a change moved where lines point (a merge, a move, a close): every held row in reach. */
    rowLines?: boolean | 'wide';
    /** Lazy load: only the last N messages (server-side slice — the response's
     *  `cursor`/`total` stay in the FULL count space, so deltas keep working).
     *  A whale session (3000+ msgs) shrinks from a multi-MB transfer + a 25s
     *  render freeze to a ~100KB tail. */
    tail?: number;
    turns?: number;
    /** The person is waiting on this read (the first screen of the chat they opened, or its full
     *  read): it takes the connection kept for such a read (api/client.ts INTERACTIVE_RESERVED), a
     *  full read goes beside them all (FetchLane.beside). */
    interactive?: boolean;
    /** The raw view's read: assistant rows also carry `rawText`, the reply as the session wrote it
     *  (the server leaves it off every other read). */
    raw?: boolean;
    /** False: hand back a still-loading answer (`loading`) as it is; the caller joins it itself
     *  (useSessionHistory's fetchJoiningLoad, which shows the loading line meanwhile). */
    joinLoading?: boolean;
    /** The caller shows a loading answer's rows (it has less of its own to show): a server holding
     *  a copy answers it within a moment (COPY_HELD_READ_MS) and the fresh rows on the next ask. */
    copyOk?: boolean;
    /** The caller drops a stale answer's rows (it shows a copy already and asks only for a fresh read):
     *  the server sends none with one. */
    rowsHeld?: boolean;
    /** A chat's open: a server holding the chat's page, proven to be its host's still, answers it with
     *  no ask of the host and says so (`held`); the caller asks for what is new at once. */
    heldOk?: boolean;
    /** That question (`since`): the host itself answers it, not what the server heard of it moments ago. */
    fromHost?: boolean;
    /** With `fromHost`: the held answer's `heldAsk`. */
    ahead?: string;
  },
): Promise<SessionHistoryResult> {
  // A full read still arriving answers `loading` within a few seconds (the server's request
  // ceiling, `loadingOk=1`) and goes on there: asking again joins it, so every caller gets the rows.
  if (opts?.joinLoading === false || opts?.since !== undefined || opts?.source) return fetchSessionHistoryOnce(sessionId, opts);
  const startedAt = Date.now();
  for (;;) {
    const askedAt = Date.now();
    const result = await fetchSessionHistoryOnce(sessionId, opts);
    if (!result.loading || opts?.signal?.aborted || Date.now() - startedAt >= HISTORY_LOADING_JOIN_BUDGET_MS) return result;
    const gap = HISTORY_LOADING_JOIN_GAP_MS - (Date.now() - askedAt);
    if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
  }
}

/** How long still-loading answers are joined before the last one is handed back (stale). The server
 *  answers each ask within a few seconds (a minute before 2026-12-01), so the bound is time, not a count. */
export const HISTORY_LOADING_JOIN_BUDGET_MS = 10 * 60_000;
/** A still-loading answer that came back faster than this waits out the rest before asking again. */
export const HISTORY_LOADING_JOIN_GAP_MS = 1_000;

async function fetchSessionHistoryOnce(
  sessionId: string,
  opts?: Parameters<typeof fetchSessionHistory>[1],
): Promise<SessionHistoryResult> {
  const params: Record<string, string> = {};
  if (opts?.source) {
    params.source = opts.source;
    // Opt in explicitly; older callers asking for complete turns keep that contract.
    if (opts.source === 'streams') params.screen = '1';
  }
  if (opts?.tail !== undefined && Number.isFinite(opts.tail)) params.tail = String(opts.tail);
  const turns = opts?.turns ?? (opts?.tail && opts.since === undefined ? INITIAL_HISTORY_TURNS : undefined);
  if (turns !== undefined) params.turns = String(turns);
  // Delta mode: ask only for messages after the client's cursor. Server returns a
  // small slice (usually 1-5 messages) + the new cursor. Empty slice = archive
  // hasn't caught up yet (turn not flushed); caller keeps streaming blocks & retries.
  if (opts?.since !== undefined) {
    params.since = String(opts.since);
    // A delta while the host is not reachable now answers 200 `stale` with no rows
    // (the caller keeps its cursor and re-reads in full), not a 503.
    params.staleOk = '1';
    // A delta cut while the host still sends answers that 200 with `loading` (not a 503):
    // the caller joins the full read on it, as it did on the 503.
    params.loadingDeltaOk = '1';
  }
  if (opts?.anchorMsgId) {
    params.anchorMsgId = opts.anchorMsgId;
    params.anchorTail = String(opts.anchorTail ?? 0);
  }
  if (opts?.raw) params.raw = '1';
  // A chat's open (its first screen, its whole read) brings the replies as written with the rows when
  // the chat reads them, for its reader of them alone (cache/written-answers.ts). `written`
  // names such a read: a `raw` one without it is the reader's own, or the raw view's.
  else if (opts?.since === undefined && (opts?.tail ?? 0) >= HISTORY_TAIL_LIMIT && chatReadsWritten(sessionId)) { params.raw = '1'; params.written = '1'; }
  if (opts?.reviseIds && opts.reviseIds.length > 0) params.revise = opts.reviseIds.join(',');
  if (opts?.rowLines && opts.since !== undefined) params.lines = opts.rowLines === 'wide' ? 'wide' : '1';
  // This client takes a read still arriving as `loading` (a full read joins it, a delta's 503
  // `loading` rebuilds in full): the server answers it by its request ceiling instead of holding it.
  if (!opts?.source) params.loadingOk = '1';
  // This client pages on into a fork's source (`olderFrom`, then `from`): the server reads a source too
  // long to read whole at the fork point for it. A page that does not say so keeps the older answer.
  if (!opts?.source) params.olderFromOk = '1';
  if (opts?.copyOk && !opts.source && opts.since === undefined) params.copyOk = '1';
  if (opts?.rowsHeld && !opts.source && opts.since === undefined) params.rowsHeld = '1';
  if (opts?.heldOk && !opts.source && opts.since === undefined) params.heldOk = '1';
  if (opts?.fromHost && opts.since !== undefined) { params.fromHost = '1'; if (opts.ahead) params.ahead = opts.ahead; }

  const epoch = `${historyEpochAll}.${historyEpochs.get(sessionId) ?? 0}`;
  const key = `${sessionId}#${epoch}?${new URLSearchParams(params).toString()}`;
  return inflightHistory.read(
    key,
    (signal, lane) => fetchSessionHistoryRaw(sessionId, params, opts?.source, opts?.tail, signal, lane),
    { lane: historyLane(opts), signal: opts?.signal },
  );
}

/**
 * A history read's claim to a connection, when the person waits on it: a first screen's to the kept
 * one, a full read's to one beside the slots (FetchLane.beside). Said whoever asks: a person's open
 * may join a full read that already waits for no one, and only that open's claim is added then. With
 * no one waiting on it, `beside` says nothing. Asked each time the line looks: a full read of the
 * page's load that still waits goes ahead once the load's chats show (press-served.ts personWaits).
 */
function historyLane(opts: Parameters<typeof fetchSessionHistory>[1]): FetchLane {
  if (opts?.source) return { interactive: opts.interactive === true };
  const hadPressed = personHasPressed();
  return { get interactive() { return opts?.interactive === true && personWaits(hadPressed); }, beside: true };
}

async function fetchSessionHistoryRaw(
  sessionId: string,
  params: Record<string, string>,
  source: 'streams' | undefined,
  tail: number | undefined,
  signal: AbortSignal,
  lane?: FetchLane,
): Promise<SessionHistoryResult> {
  // Remote sessions + fork chains can be slow on first load (SSH pulls multi-MB JSONL
  // serially over a slow or proxied link). Streams path is local-only and fast; full path
  // may be slow, and a very large session (>10MB JSONL, chunked fs.readRange server-side,
  // 120s server ceiling) can legitimately exceed 60s; aborting client-side wastes the
  // transfer and re-requests from zero. Tail-sliced requests get a tighter ceiling: the
  // response is bounded, and one unbounded fetch pinning a browser lane for 150s starves
  // everything else on the shared 6-connection pool (other requests, such as STT, can
  // then time out while the server is idle).
  // A tail read on a slow link that answers is cut by the server at 60s plus at
  // most a probe ("Still loading", remote-read-bound.ts): the client waits
  // longer than that, or it would cut the answer it waits for.
  const timeoutMs = source === 'streams' ? 15_000 : (tail ? 90_000 : 150_000);
  const written = params.written ? writtenReadSent(sessionId) : undefined;
  const res = await apiGet<{
    messages: SessionHistoryMessage[];
    revisedMessages?: SessionHistoryMessage[];
    rowLines?: RowLine[];
    rowLinesFrom?: string;
    forkBoundaryIndex?: number;
    earlierInSource?: boolean;
    olderFrom?: unknown;
    earlierNotReadable?: unknown;
    finishedAgentIds?: string[];
    cursor?: number;
    delta?: boolean;
    stale?: boolean;
    staleReason?: string;
    loading?: { from?: unknown };
    historyUnavailable?: string;
    firstPaintSource?: 'snapshot' | 'ready' | 'preview';
    snapshot?: string;
    windowed?: boolean;
    held?: boolean;
    heldAsk?: string;
    initialUserText?: string;
    total?: number;
  }>(
    `/api/sessions/${sessionId}/history`, params, { signal, timeoutMs, atOnce: personWaits(), onCut: () => noteFullReadCut(sessionId), ...(lane ? { lane } : {}) },
  ).catch((err: unknown) => { written?.([], 'stopgap'); throw err; });
  // The only way out of an answer with the written text: from here on its rows are any read's rows.
  const messages = written ? written(res.messages ?? [], res.stale || res.loading ? 'stopgap' : source ? 'screen' : 'current') : res.messages;
  if (res.historyUnavailable) {
    throw new Error(`HISTORY_UNAVAILABLE:${res.historyUnavailable}`);
  }
  // Flight-record what THIS client received (request shape + response shape,
  // no content) — the replay input for the chat lab when a tripwire fires.
  try {
    const { recordFlight } = await import('@/stream/flight-recorder');
    recordFlight(sessionId, 'history:fetch', {
      since: params.since !== undefined ? Number(params.since) : undefined,
      anchor: params.anchorMsgId,
      revise: params.revise ? params.revise.split(',').length : 0,
      delta: res.delta ?? false, got: res.messages.length,
      revised: res.revisedMessages?.length ?? 0, cursor: res.cursor,
    });
  } catch { /* recorder is diagnostics-only — never block the fetch */ }
  // Union orphan finished-agent ids into the per-session store — the ONE choke
  // point every history consumer flows through (useSessionHistory, the
  // session-cache background refresh, the stale retry loop), so nested-agent
  // absorption proof reaches the render filter no matter which path fetched.
  recordFinishedAgentIds(sessionId, res.finishedAgentIds);
  return {
    messages,
    revisedMessages: res.revisedMessages,
    ...(res.rowLines?.length ? { rowLines: res.rowLines } : {}),
    ...(res.rowLinesFrom ? { rowLinesFrom: res.rowLinesFrom } : {}),
    forkBoundaryIndex: res.forkBoundaryIndex,
    ...(res.earlierInSource !== undefined ? { earlierInSource: res.earlierInSource } : {}),
    ...(typeof res.olderFrom === 'string' && res.olderFrom ? { olderFrom: res.olderFrom } : {}),
    ...(typeof res.earlierNotReadable === 'string' && res.earlierNotReadable ? { earlierNotReadable: res.earlierNotReadable } : {}),
    finishedAgentIds: res.finishedAgentIds,
    cursor: res.cursor,
    delta: res.delta,
    stale: res.stale,
    staleReason: res.staleReason,
    ...(typeof res.loading?.from === 'string' ? { loading: { from: res.loading.from } } : {}),
    windowed: res.windowed,
    ...(res.held ? { held: true, heldAsk: res.heldAsk } : {}),
    firstPaintSource: res.firstPaintSource,
    snapshot: res.snapshot,
    initialUserText: res.initialUserText,
    total: res.total,
  };
}

/** Where a page's rows begin in the transcript file (`epoch`: which incarnation of the file). */
export interface HistoryFileStart { byte: number; epoch: string }

export interface SessionHistoryPage {
  /** Rows strictly older than the `before` row, oldest first. */
  messages: SessionHistoryMessage[];
  /** Where these rows begin in the file, when the server cut the page there: passed back with the
   *  next older page (as `held`), which then reads only the bytes before it. Absent from an older
   *  server, and from a page cut by time. */
  windowStart?: HistoryFileStart;
  /** The first bytes of the transcript were read: nothing older exists. */
  reachedStart: boolean;
  /** Set when this session's older history cannot be paged (a journal, a rewound
   *  transcript): the caller must stop offering "Load earlier". */
  unavailable?: string;
  /** A fork's page that reached the start of its own transcript carries its ancestors
   *  above it: the index of the fork's first own row in `messages`. */
  forkBoundaryIndex?: number;
  /** That page begins where the fork does with nothing of its source above it: the three values of
   *  SessionHistoryResult's. */
  earlierInSource?: boolean;
  /** The source whose transcript holds what is above this page's first row (SessionHistoryResult's):
   *  the next older page is asked of it. Absent: the session's own transcript, or nothing. */
  olderFrom?: string;
}

/** A page's windowStart as a server answered it: a whole byte, and the file's epoch. */
function validFileStart(v: unknown): v is HistoryFileStart {
  const s = v as Partial<HistoryFileStart> | undefined;
  return !!s && Number.isSafeInteger(s.byte) && s.byte! >= 0 && typeof s.epoch === 'string' && s.epoch.length > 0;
}

/** How long one older page may take, joins of a page still arriving included. */
const OLDER_PAGE_TIMEOUT_MS = 90_000;

/** One page of history older than `before` (ISO timestamp of the oldest row held),
 *  for a transcript past the full read's byte ceiling. User-initiated, so a slow
 *  remote read is allowed its time; the server bounds it to a few 4 MB windows.
 *  `beforeId` (that row's msgId) lets the server end the page at the row's place in the
 *  file, not at its stamp: a row before it stamped later is still older. `raw`: the page's
 *  assistant rows also carry `rawText`, the reply as written (the chat's written replies,
 *  components/sessions/written-replies.tsx, read the rows an older page brought this way).
 *  `held`: where the rows held from that row on begin in the file (the windowStart of the page
 *  that brought it, heldStartFor): the server reads only before it. An older server ignores it.
 *  `from`: the session whose transcript the page is read from: this one, or the source of a fork
 *  that the answer holding that row named (`olderFrom`). Sent by "Load earlier" alone: with it the
 *  server reads a fork's sources at the fork point and says where the page above is; without it
 *  the page is of this session's own transcript, answered as before. */
export async function fetchSessionHistoryBefore(
  sessionId: string,
  before: string,
  beforeId?: string,
  signal?: AbortSignal,
  opts?: { raw?: boolean; deadlineMs?: number; held?: HistoryFileStart; from?: string },
): Promise<SessionHistoryPage> {
  // `loadingOk`: a page still arriving from its host answers `loading` within a few seconds and the
  // read goes on there; asking again joins it, until the page's own 90 s (or `deadlineMs`) are up.
  const startedAt = Date.now();
  const deadline = opts?.deadlineMs ?? OLDER_PAGE_TIMEOUT_MS;
  for (;;) {
    const askedAt = Date.now();
    const res = await apiGet<SessionHistoryPage & { loading?: { from?: unknown } }>(
      `/api/sessions/${sessionId}/history`, {
        before, ...(beforeId ? { beforeId } : {}), turns: '20', loadingOk: '1', ...(opts?.raw ? { raw: '1' } : {}),
        ...(opts?.held ? { heldByte: String(opts.held.byte), heldEpoch: opts.held.epoch } : {}),
        ...(opts?.from ? { from: opts.from } : {}),
      },
      { signal, timeoutMs: Math.max(5_000, deadline - (Date.now() - startedAt)) },
    );
    if (res.loading) {
      // Still arriving when the page's time is up: a failed page (the reader may ask again), never an empty one.
      if (signal?.aborted || Date.now() - startedAt >= deadline) throw new Error('The older turns are still loading. Try again.');
      const gap = 1_000 - (Date.now() - askedAt);
      if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
      continue;
    }
    return {
      messages: res.messages ?? [], reachedStart: !!res.reachedStart, unavailable: res.unavailable, forkBoundaryIndex: res.forkBoundaryIndex,
      ...(res.earlierInSource !== undefined ? { earlierInSource: res.earlierInSource } : {}),
      ...(typeof res.olderFrom === 'string' && res.olderFrom ? { olderFrom: res.olderFrom } : {}),
      ...(validFileStart(res.windowStart) ? { windowStart: res.windowStart } : {}),
    };
  }
}

/** One row of the whole transcript holding a find query (GET /:id/find). */
export interface SessionFindMatch {
  /** The row's key in the timeline (`msgId`, else `walnutMessageId`). */
  id: string;
  role: 'user' | 'assistant';
  timestamp: string;
  count: number;
}

export interface SessionFindResult {
  /** Oldest first. */
  matches: SessionFindMatch[];
  total: number;
  capped: boolean;
  /** Only part of a very long transcript could be read. */
  partial?: boolean;
}

/** Find `query` in the session's whole transcript, rows not loaded here included.
 *  A server without the route (an older one) answers 404: the caller treats that
 *  as "nothing beyond the page". */
export async function findInSessionHistory(
  sessionId: string,
  query: string,
  caseSensitive: boolean,
  signal?: AbortSignal,
): Promise<SessionFindResult> {
  const res = await apiGet<SessionFindResult>(
    `/api/sessions/${encodeURIComponent(sessionId)}/find`,
    { q: query, ...(caseSensitive ? { case: '1' } : {}) },
    { signal, timeoutMs: 60_000, quietStatuses: [404] },
  );
  return { matches: Array.isArray(res.matches) ? res.matches : [], total: res.total ?? 0, capped: !!res.capped, partial: !!res.partial };
}

/** One subagent's transcript rows. A big one is its newest part (`windowed`), built on its host;
 *  `pending` means the host is still building it: ask again shortly. */
export interface SubagentHistory {
  messages: SessionHistoryMessage[];
  windowed?: true;
  total?: number;
  pending?: true;
}

export async function fetchSubagentHistory(
  sessionId: string,
  agentId: string,
  opts?: { workflow?: boolean },
): Promise<SubagentHistory> {
  const params = opts?.workflow ? { workflow: '1' } : undefined;
  return apiGet<SubagentHistory>(
    `/api/sessions/${sessionId}/subagent/${encodeURIComponent(agentId)}/history`,
    params,
  );
}

/** Not known yet whether a workflow ran (the session's host is reconnecting, or the request failed): ask again. */
export const WORKFLOW_NOT_KNOWN_YET = 'not-known-yet';

/** Persisted dynamic-workflow progress, reconstructed from the on-disk run manifest.
 *  Returns null when the session never ran a workflow (204), WORKFLOW_NOT_KNOWN_YET while
 *  its host cannot say or the request failed. Lets the panel survive page reload after the live in-memory state is gone. */
export async function fetchWorkflowProgress(sessionId: string): Promise<WorkflowProgressSnapshot | null | typeof WORKFLOW_NOT_KNOWN_YET> {
  try {
    // apiGet yields `undefined` on a 204 (no workflow ran) — coalesce to null to honor the signature.
    // Low priority: a reconstruction for a panel the user has not opened yet (the
    // server walks the run manifest; 3.8s on a loaded reload, 2026-09-23).
    return (await apiGet<WorkflowProgressSnapshot>(`/api/sessions/${sessionId}/workflow`, undefined, { priority: 'low' })) ?? null;
  } catch (err) {
    if (err instanceof ApiError && isComingBackAnswer(err.status, err.body)) return WORKFLOW_NOT_KNOWN_YET;
    // A real failure (500 / timeout / malformed JSON) is NOT the same as "no
    // workflow ran" (204 → null above): nothing was said of the workflow, so what is
    // shown stays and the panel asks again, a bounded number of times. Warn so a
    // persistent backend bug doesn't masquerade as an empty panel.
    log.warn('workflow', 'failed to fetch persisted workflow progress', { sessionId, error: String(err) });
    return WORKFLOW_NOT_KNOWN_YET;
  }
}

/** Mirrors the backend SessionBackgroundTasksPayload (web keeps its own copy). */
export interface WorkflowProgressSnapshot {
  sessionId: string;
  /** The last panel the session's host gave, while it is out: ask again. */
  stale?: true;
  foregroundActive?: boolean;
  workflowName?: string;
  workflowDescription?: string;
  scriptSource?: string;
  inFlight: number;
  tasks: unknown[];
  phases: { index: number; title: string }[];
  agents: {
    agentId: string; index: number; label?: string; phaseIndex?: number; phaseTitle?: string;
    model?: string; status: string; promptPreview?: string; resultPreview?: string;
    tokens?: number; toolCalls?: number; durationMs?: number; startedAt?: number;
  }[];
}

export async function updateSession(sessionId: string, updates: { title?: string; human_note?: string; /** The hash of the note `human_note` was made from: another one there is a 409 with it. */ expectedHash?: string; archived?: boolean; archive_reason?: string; mode?: string; output_mode?: import('@open-walnut/core').SessionOutputMode; pinned_messages?: import('@/types/session').SessionPinnedMessage[]; thread_anchors?: import('@/types/session').SessionThreadAnchor[]; thread_meta?: import('@/types/session').SessionThreadMetaPatch[]; passage_comments?: import('@/types/session').SessionPassageComment[] }): Promise<SessionRecord> {
  const res = await apiPatch<{ session: SessionRecord }>(`/api/sessions/${sessionId}`, updates);
  seedSessionStatus(res.session, 'rest:session');
  seedSessionTitle(res.session);
  return res.session;
}

export async function fetchSessionsForTask(taskId: string): Promise<SessionRecord[]> {
  const res = await apiGet<{ sessions: SessionRecord[] }>(`/api/sessions/task/${taskId}`);
  for (const session of res.sessions) {
    seedSessionStatus(session, 'rest:session-list');
    seedSessionTitle(session);
  }
  return res.sessions;
}

/** Where a sent message is now (the delivery ledger's state: core/sessions/delivery-ledger.ts), or null when it is not known. */
export async function fetchDeliveryState(messageId: string): Promise<{ state: string; why?: string } | null> {
  try {
    const res = await apiGet<{ messages?: { id: string; state: string; steps?: { step: string; why?: string }[] }[] }>(
      `/api/delivery?id=${encodeURIComponent(messageId)}`, undefined, { timeoutMs: 10_000 },
    );
    const m = res.messages?.find((x) => x.id === messageId);
    if (!m) return null;
    const why = [...(m.steps ?? [])].reverse().find((s) => s.step === m.state)?.why;
    return { state: m.state, ...(why ? { why } : {}) };
  } catch (err) {
    log.warn('session', 'delivery state read failed', { messageId, error: String(err) });
    return null;
  }
}

const requestAskers = new Map<string, Promise<string | null>>();

/**
 * The session that asked a request (`rq-…`), for a reply card whose tool output
 * no longer names it. One GET per id per page: an asker never changes, so a found
 * row and a 404 (pruned or unknown) are both kept; a failed fetch is forgotten,
 * so a later mount may try again.
 */
export function fetchRequestAsker(requestId: string): Promise<string | null> {
  let pending = requestAskers.get(requestId);
  if (!pending) {
    pending = apiGet<{ request?: { fromSessionId?: unknown } }>(
      `/api/v1/requests/${encodeURIComponent(requestId)}`, undefined, { timeoutMs: 10_000, quietStatuses: [404] },
    ).then((res) => {
      const sid = res?.request?.fromSessionId;
      return typeof sid === 'string' && sid ? sid : null;
    }).catch((err) => {
      if (!(err instanceof ApiError && err.status === 404)) {
        requestAskers.delete(requestId);
        log.warn('session', 'request asker lookup failed', { requestId, error: String(err) });
      }
      return null;
    });
    requestAskers.set(requestId, pending);
  }
  return pending;
}

/** Test seam: forget every looked-up asker. */
export function _clearRequestAskers(): void {
  requestAskers.clear();
}

/**
 * Fetch one session record. Returns null ONLY when the session genuinely does
 * not exist (404). Any other failure (network, timeout, empty-body parse error)
 * THROWS — callers must not treat a transient fetch failure as "session gone".
 * The old blanket `catch { return null }` turned a browser-cache 304 race into
 * "Untitled session" panels (inc-1784686852150 / inc-1784752220440).
 */
/**
 * The last record fetched for each session this page asked about, newest last. A panel that opens
 * a session again draws its header and kebab from it in its first frame, and its own fetch brings it
 * current. Without it, a session already fetched showed a delay on reopening (2026-11-04).
 */
const lastRecords = new Map<string, SessionRecord>();
const LAST_RECORDS_MAX = 200;

function rememberRecord(id: string, record: SessionRecord): void {
  for (const key of new Set([id, record.claudeSessionId])) {
    if (!key) continue;
    lastRecords.delete(key);
    lastRecords.set(key, record);
  }
  while (lastRecords.size > LAST_RECORDS_MAX) lastRecords.delete(lastRecords.keys().next().value as string);
}

/**
 * A panel's own newer copy of a record (a live event patched it): kept for the next open, but only
 * over the entry a fetch made for this id, so a record never lands under another session's id.
 */
export function keepSessionRecord(sessionId: string, record: { claudeSessionId: string }): void {
  const known = lastRecords.get(sessionId);
  // The panel holds the web's view of the same record fetchSession returned.
  if (known && known !== record && known.claudeSessionId === record.claudeSessionId) rememberRecord(sessionId, record as unknown as SessionRecord);
}

/** The record `fetchSession` last returned for this id on this page, or null. Never a request. */
export function peekSessionRecord(sessionId: string): SessionRecord | null {
  return lastRecords.get(sessionId) ?? null;
}

/**
 * The session's record, through the one shared read of it (session-record-read.ts). `lane`: the
 * read a shown chat's open makes takes the connection kept for what the person waits on, as its
 * first-screen history does (api/client.ts INTERACTIVE_RESERVED). The record draws the header, the
 * mode and model and the note band over those rows; left in the shared queue it came up to 0.7 s
 * after them behind the boot's reads (2026-11-17), so the note band and the title popped in under
 * a chat already drawn. `signal`: the caller stops waiting (a panel that moved to another session).
 * Every caller gets an answer from a request sent after its call (the shared read joins only one
 * not sent yet): a reread after a status change or a turn's end, and a read-then-write such as
 * the thread anchors, never get state from before it. So the cron generation taken here at the
 * call is older than the answer, and a cron request made since still wins.
 */
export async function fetchSession(sessionId: string, opts?: Pick<SessionRecordReadOptions, 'lane' | 'signal'>): Promise<SessionRecord | null> {
  const cronGeneration = sessionStatusStore.getCronRequestGeneration();
  try {
    const res = await readSessionRecord(sessionId, opts);
    if (res.cron && cronGeneration === sessionStatusStore.getCronRequestGeneration()) sessionStatusStore.applyCron(res.cron, 'rest:session');
    seedSessionStatus(res.session, 'rest:session');
    seedSessionTitle(res.session);
    rememberRecord(sessionId, res.session);
    foundThere(sessionId);
    return res.session;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) { lastRecords.delete(sessionId); foundGone(sessionId); return null; }
    // The caller stopped waiting (its signal): nothing failed.
    if (err instanceof DOMException && err.name === 'AbortError' && opts?.signal?.aborted) throw err;
    log.warn('session', 'fetchSession failed (transient — NOT treating as missing)', {
      sessionId,
      error: String(err),
    });
    throw err;
  }
}

export async function fetchSessionVscodeUri(sessionId: string): Promise<string> {
  const res = await apiGet<{ uri: string }>(`/api/sessions/${sessionId}/vscode-uri`);
  return res.uri;
}

export interface VscodeEmbedInfo {
  /** Browser-loadable URL (127.0.0.1 — local code-server or the SSH tunnel end). */
  url: string;
  /** Instance identity — changes when code-server restarts (stale-iframe detection). */
  token: string;
  open: { kind: 'workspace' | 'folder'; path: string };
  host: string;
  codeServerVersion?: string;
}

/**
 * Ensure a code-server exists for this session's host and return the iframe
 * URL. First call on a host may download ~100MB (install), so the timeout is
 * generous; pass install=false to probe without installing.
 */
export async function ensureSessionVscodeEmbed(sessionId: string, opts?: { install?: boolean }): Promise<VscodeEmbedInfo> {
  const qs = opts?.install === false ? '?install=false' : '';
  return apiPost<VscodeEmbedInfo>(`/api/sessions/${sessionId}/vscode-embed${qs}`, {}, { timeoutMs: 150_000 });
}

/** A service URL a session printed, resolved to something this browser can iframe. */
export interface ServicePreviewInfo {
  /** The URL as the session wrote it (normalized). */
  requestedUrl: string;
  /** Browser-loadable: the URL itself for a local service, the SSH tunnel end otherwise. */
  url: string;
  via: 'local' | 'tunnel';
  /** Host alias serving it, `__local__` for this machine. */
  host: string;
  remotePort: number;
  localPort: number;
  /** False when the page forbids framing (X-Frame-Options / frame-ancestors). */
  embeddable: boolean;
  embedBlockedBy?: 'x-frame-options' | 'frame-ancestors' | 'certificate';
  reachability: 'ok' | 'slow';
}

/**
 * Resolve a `host:port` URL for the Web view. Remote hosts get an SSH forward
 * (reused across calls); the server bounds the whole call at 30s.
 */
export async function resolveSessionServicePreview(sessionId: string, url: string, signal?: AbortSignal): Promise<ServicePreviewInfo> {
  // 422/502/504 are designed answers (not a known host / nothing listening /
  // host too slow) the Web view renders as a card, so they stay out of the
  // client error audit.
  return apiPost<ServicePreviewInfo>(`/api/sessions/${sessionId}/service-preview`, { url }, {
    timeoutMs: 40_000,
    quietStatuses: [400, 422, 502, 504],
    signal,
  });
}

/**
 * How long a model or effort pick waits for its answer. A session its host runs is asked on that
 * host, and the server waits up to a minute for it (host-judged-controls.ts
 * PICK_ON_HOST_TIMEOUT_MS): the default 15 s gave up first, put the pill back and said "timed
 * out" while the host went on to keep the pick.
 */
const PICK_WAIT_MS = 70_000;

/**
 * Change a session's reasoning effort. Backend delivers it live via an
 * apply_flag_settings control_request (no respawn) when the CLI is running, then
 * READS BACK the CLI's true effort via get_settings (the ACK alone can't be
 * trusted — the CLI silently overrides via env or downgrades unsupported levels).
 * Always persists the requested level (for cold --resume fallback).
 *
 * Returns:
 *  - `effort`: the requested level (echoed).
 *  - `appliedLive`: the control_request reached a live CLI process.
 *  - `effectiveEffort`: what the CLI ACTUALLY uses now (undefined if not live /
 *    old CLI that can't answer get_settings).
 *  - `overridden`: true when effectiveEffort ≠ requested (env override / downgrade)
 *    — the caller should surface this so the user knows it didn't fully take.
 * Throws on 4xx (invalid level / model can't do it).
 */
export async function setSessionEffort(
  sessionId: string,
  effort: SessionEffort,
): Promise<{ effort: string; appliedLive: boolean; effectiveEffort?: SessionEffort; overridden?: boolean }> {
  return apiPost(`/api/sessions/${sessionId}/effort`, { effort }, { timeoutMs: PICK_WAIT_MS });
}

/**
 * Change a session's model mid-session — same mechanism as setSessionEffort:
 * apply_flag_settings control_request on the live CLI (NO respawn, the running
 * turn is untouched; the NEXT turn uses the new model) + persisted cliModel for
 * cold-resume. Replaces the old empty-message session:send respawn path.
 *
 * Returns:
 *  - `model`: the requested picker alias (echoed, e.g. 'sonnet-1m').
 *  - `cliModel`: the CLI --model value persisted (e.g. 'sonnet[1m]').
 *  - `appliedLive`: the control_request reached a live CLI process.
 *  - `effectiveModel`: the CLI's true runtime model from the get_settings
 *    read-back (undefined if not live / old CLI). Full ID, e.g.
 *    "us.anthropic.claude-sonnet-4-6[1m]".
 * Throws on 4xx (unknown model alias / session not found).
 */
export async function setSessionModel(
  sessionId: string,
  model: string,
): Promise<{ model: string; cliModel: string; appliedLive: boolean; effectiveModel?: string }> {
  return apiPost(`/api/sessions/${sessionId}/model`, { model }, { timeoutMs: PICK_WAIT_MS });
}

/**
 * Stop ONE background task (agent, shell command or workflow) of a session; the
 * turn and the other tasks keep running. `stopped:false` = it had already ended.
 * The ledger row turns `stopped` through the usual live event, not this reply.
 * Throws ApiError: 404 no such task in the session, 409 not running / CLI refused.
 */
export async function stopBackgroundTask(
  sessionId: string,
  taskId: string,
): Promise<{ sessionId: string; taskId: string; stopped: boolean; status: string }> {
  return apiPost(`/api/v1/sessions/${encodeURIComponent(sessionId)}/background-tasks/${encodeURIComponent(taskId)}/stop`, {}, { timeoutMs: 20_000 });
}

/** A model row an ACP provider advertised at session start. */
export interface CodexModelInfo {
  modelId: string;
  name: string;
  description?: string;
  groupId?: string;
  groupName?: string;
}

/** The per-session ACP model catalog. Engine-generic on the server (it asks
 *  whichever ACP provider backs the session), so every ACP engine reads it. */
export async function fetchCodexModelCatalog(
  sessionId: string,
): Promise<{ models: CodexModelInfo[]; currentModelId?: string; source: 'acp' }> {
  return apiGet(`/api/sessions/${sessionId}/model-catalog`);
}

export async function setCodexSessionModel(
  sessionId: string,
  model: string,
): Promise<{ applied: true; model: string }> {
  return apiPost(`/api/sessions/${sessionId}/model`, { model }, { timeoutMs: PICK_WAIT_MS });
}

/** Catalog reads on their way, one per engine, cwd, refresh and cache generation. */
const engineCatalogReads = new Map<string, { read: Promise<EngineModelCatalog>; timeoutMs: number }>();

/** The ENGINE's model catalog for a DRAFT (no session exists yet): the server
 *  runs a cached one-shot adapter probe. 502 (adapter not answering — missing
 *  credentials / not installed) rejects with the adapter's own words.
 *  Callers that ask while a read of the same catalog is on its way share it:
 *  the picker, the draft's prefetch, the pill's model name and the fallback
 *  line all ask as a draft opens, and each used to send its own request. */
export async function fetchEngineModelCatalog(
  engine: string,
  cwd?: string,
  opts?: { refresh?: boolean; timeoutMs?: number },
): Promise<EngineModelCatalog> {
  cwd = catalogCwd(cwd);
  const cached = opts?.refresh ? null : getFreshEngineModelCatalog(engine, cwd);
  if (cached) return cached;
  const timeoutMs = opts?.timeoutMs ?? 20_000;
  const key = JSON.stringify([engine, cwd ?? null, !!opts?.refresh, getEngineModelCacheGeneration()]);
  const onItsWay = engineCatalogReads.get(key);
  if (onItsWay && onItsWay.timeoutMs >= timeoutMs) return onItsWay.read;
  if (onItsWay) {
    // A shorter read is on its way (the prefetch gives up after 4s): its answer is ours too,
    // and only when it gave up does this caller ask again with its own, longer wait.
    try { return await onItsWay.read; } catch { /* read again below */ }
    const fresh = opts?.refresh ? null : getFreshEngineModelCatalog(engine, cwd);
    if (fresh) return fresh;
  }
  const read = readEngineModelCatalog(engine, cwd, opts?.refresh === true, timeoutMs);
  engineCatalogReads.set(key, { read, timeoutMs });
  const done = () => { if (engineCatalogReads.get(key)?.read === read) engineCatalogReads.delete(key); };
  read.then(done, done);
  return read;
}

async function readEngineModelCatalog(engine: string, cwd: string | undefined, refresh: boolean, timeoutMs: number): Promise<EngineModelCatalog> {
  const requestGeneration = getEngineModelCacheGeneration();
  const params = new URLSearchParams();
  if (cwd) params.set('cwd', cwd);
  // Retry after a probe failure: busts the server's cached failure entry.
  if (refresh) params.set('refresh', '1');
  const qs = params.toString();
  // 20s default: must OUTLIVE the server's 15s probe deadline — with the
  // browser's default 15s the fetch aborts ("signal timed out") right as the
  // server is composing its honest error (or its answer), and the picker
  // loses the adapter's words. Prefetch callers pass a SHORT timeout instead:
  // aborting client-side frees the connection slot while the server-side
  // probe runs on and still lands in the cache.
  const catalog = await apiGet<EngineModelCatalog>(`/api/engines/${encodeURIComponent(engine)}/models${qs ? `?${qs}` : ''}`, undefined, { timeoutMs });
  if (requestGeneration !== getEngineModelCacheGeneration()) {
    throw new Error('Engine configuration changed while loading models. Try again.');
  }
  recordEngineModelCatalog(engine, cwd, catalog, requestGeneration);
  return catalog;
}

export interface SessionControlOption {
  value: string;
  name: string;
  description?: string;
}

export interface SessionControl {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: 'select';
  currentValue: string;
  options: SessionControlOption[];
}

export interface SessionControlsResponse {
  engine: SessionEngine;
  controls: SessionControl[];
}

export async function fetchSessionControls(sessionId: string): Promise<SessionControlsResponse> {
  return apiGet(`/api/sessions/${sessionId}/controls`);
}

export async function postSessionControl(
  sessionId: string,
  id: string,
  value: string,
): Promise<SessionControlsResponse> {
  return apiPost(`/api/sessions/${sessionId}/controls`, { id, value });
}

/** LIVE runtime settings pulled straight from the CLI (get_settings), paired with
 *  Walnut's requested values. `live:false` ⇒ CLI unreachable; applied is null and
 *  callers should fall back to requested/record values without claiming truth. */
export interface SessionLiveSettings {
  live: boolean;
  requested: { model?: string; effort?: SessionEffort; mode?: string };
  applied: { model: string | null; effort: string | null; mode: string | null } | null;
  effective: { effortLevel: SessionEffort | null } | null;
  /** Present only when fetched with details=true (the picker's collapsed
   *  "Live details" section). Each field degrades to null independently. */
  details?: {
    /** get_context_usage — the CLI's own per-category breakdown (same source as
     *  /context). NB maxTokens is the AUTO-COMPACT window (env clamps applied),
     *  NOT the model's max, and in 2.1.240 rawMaxTokens is literally the same
     *  variable. Use `windows.modelMax` for the denominator the badge shows. */
    contextUsage: {
      categories: Array<{ name: string; tokens: number }>;
      totalTokens: number | null;
      maxTokens: number | null;
      percentage: number | null;
      /** The model's window before the auto-compact clamp (CLI 2.1.2xx+). */
      rawMaxTokens?: number | null;
      /** 'env' | 'settings' | 'clientdata' | 'model-default' — what set the
       *  window. Shown in the panel so a surprising denominator explains
       *  itself instead of looking like a Walnut miscount. */
      autocompactSource?: string | null;
    } | null;
    /** get_usage → session block: total_cost_usd, model_usage per model, … */
    usage: {
      total_cost_usd?: number;
      total_api_duration_ms?: number;
      total_lines_added?: number;
      total_lines_removed?: number;
      model_usage?: Record<string, {
        inputTokens?: number; outputTokens?: number;
        cacheReadInputTokens?: number; cacheCreationInputTokens?: number;
        costUSD?: number; contextWindow?: number;
      }>;
    } | null;
    binaryVersion: { version?: string; buildTime?: string } | null;
    /** The windows Walnut resolved: `modelMax` is the context% denominator (the
     *  model's absolute max), `autoCompactAt` is where this session compacts
     *  when a setting puts that below the model's limit. */
    windows?: { modelMax: number | null; autoCompactAt: number | null; estimate?: boolean; source?: string } | null;
  };
}

export async function fetchSessionLiveSettings(sessionId: string, opts?: { details?: boolean }): Promise<SessionLiveSettings> {
  // details pull waits on the CLI's get_context_usage, which tokenizes the whole
  // tool surface — measured 16s on a large remote session. Give it 60s (server
  // side bounds each read at 45s); the basic pull keeps the default 15s.
  return apiGet(`/api/sessions/${sessionId}/settings${opts?.details ? '?details=1' : ''}`,
    undefined, opts?.details ? { timeoutMs: 60_000 } : undefined);
}

/** The session's TRUE selectable model catalog (GET /:id/models).
 *  source:'cli'      → rows straight from the CLI's initialize response (values
 *                      are full provider IDs — send them verbatim to setSessionModel).
 *  source:'fallback' → static SESSION_MODELS registry in catalog shape (values
 *                      are legacy alias ids) — old CLI or unreachable session. */
export interface SessionModelCatalog {
  source: 'cli' | 'fallback';
  live: boolean;
  models: SessionModelCatalogEntry[];
  fetchedAt?: string;
}

export async function fetchSessionModelCatalog(
  sessionId: string,
  opts?: { refresh?: boolean },
): Promise<SessionModelCatalog> {
  // Server bounds the CLI initialize read at 10s (it can queue behind a heavy
  // get_context_usage on the CLI's serial control loop) — give the HTTP call 15s.
  return apiGet(`/api/sessions/${sessionId}/models${opts?.refresh ? '?refresh=1' : ''}`,
    undefined, { timeoutMs: 15_000 });
}

export interface SessionPlanResponse {
  content: string;
  planFile?: string;
  sourceSessionId?: string;
}

export async function fetchSessionPlan(sessionId: string): Promise<SessionPlanResponse | null> {
  try {
    return await apiGet<SessionPlanResponse>(`/api/sessions/${sessionId}/plan`);
  } catch {
    return null;
  }
}

export async function executePlanSession(
  sessionId: string,
  opts?: { task_id?: string; working_directory?: string; instructions?: string; mode?: string },
): Promise<{ status: string; planSessionId: string; taskId: string; mode: string; sessionId?: string }> {
  // Backend waits up to 30s for the new session to start; use 45s client timeout to avoid
  // the frontend timing out before the backend can return an error or success.
  return apiPost(`/api/sessions/${sessionId}/execute`, opts ?? {}, { timeoutMs: 45_000 });
}

export async function executePlanContinue(sessionId: string): Promise<{ status: string; sessionId: string }> {
  return apiPost(`/api/sessions/${sessionId}/execute-continue`, {});
}

// ── Quick Start Session ──

// Working dirs are cached for the page's life so the /session popover opens
// instantly (MainPage prefetches on mount) and the draft column can read them
// synchronously. The picker revalidates on every open and on a config change that
// may touch hosts: see working-dirs-cache.ts for why the old forever-cache was not
// enough (a host added in Settings never got a tab until a reload).
const workingDirsCache = createWorkingDirsCache(() =>
  apiGet<{ dirs: WorkingDirEntry[]; hosts?: ConfiguredHost[]; found?: FoundHost[]; localHome?: string }>('/api/sessions/working-dirs')
    .then(res => ({
      dirs: res.dirs, hosts: res.hosts ?? [], found: res.found ?? [],
      ...(typeof res.localHome === 'string' && res.localHome ? { localHome: res.localHome } : {}),
    })));

export function fetchWorkingDirs(): Promise<WorkingDirsResult> { return workingDirsCache.fetch(); }

/** Network answer (joins one in flight); equal to the cached answer = the same object. */
export function revalidateWorkingDirs(): Promise<WorkingDirsResult> { return workingDirsCache.revalidate(); }

/** A new request even when one is in flight: the host list just changed. */
export function refreshWorkingDirs(): Promise<WorkingDirsResult> { return workingDirsCache.refresh(); }

/**
 * After a launch: read the list again now and once more a few seconds later, keeping the cached one
 * on screen meanwhile. The server records the folder when the CLI spawns (recordDirectory, after the
 * quick-start answer), so the first read may still lack it.
 */
const LAUNCH_DIRS_REREAD_MS = 3000;
function refreshWorkingDirsAfterLaunch(): void {
  void refreshWorkingDirs().catch(() => { /* the cached list stays */ });
  setTimeout(() => { void refreshWorkingDirs().catch(() => { /* the cached list stays */ }); }, LAUNCH_DIRS_REREAD_MS);
}

/** Invalidate cache (e.g. after starting a new session) */
export function invalidateWorkingDirsCache(): void { workingDirsCache.invalidate(); }

/** The model/effort the user last picked for an Ask Walnut session — the
 *  Personal-AI counterpart of a folder's `lastLaunch`. `model` is the raw
 *  picker value; absent = Auto. NOT cached: a pick made in a running Ask
 *  Walnut session (its model/effort pill) must show on the very next draft, so
 *  the walnut tab fetches this on every switch. Effort is applied server-side
 *  at launch; the draft only displays the model. */
export async function fetchAskWalnutLaunch(): Promise<{ model?: string; effort?: SessionEffort }> {
  return apiGet('/api/sessions/ask-walnut-launch');
}

/**
 * SYNCHRONOUS peek at the working-dirs cache — `null` until a fetch has landed.
 *
 * For render paths that are contractually network-free (the draft session
 * column's recent-folder chips + its per-directory launch memory): they show
 * what is already known and simply render nothing when the cache is cold. Never
 * triggers a request — callers that want the data warm must have called
 * `fetchWorkingDirs()` earlier (MainPage prefetches once on mount).
 */
export function peekWorkingDirs(): WorkingDirsResult | null { return workingDirsCache.peek(); }

export interface DirListingPending {
  phase: string;
  /** Sentence for the UI ("Uploading the session daemon to X…"). */
  label: string;
  elapsedMs: number;
}

export interface DirListingHostError {
  message: string;
  /**
   * A host-connect-hint kind ('auth', 'timeout', ...), or 'listing' (the host is
   * fine, this folder did not list: EACCES and friends), or 'ephemeral' (a test
   * server that never dials remote hosts).
   */
  kind: string;
  /** What to do next. */
  hint: string;
  /** false = retrying cannot help by itself. Absent on older servers. */
  retryable?: boolean;
}

export interface DirListing {
  dirs: string[];
  parent: string;
  /** false = the listed directory itself doesn't exist (still HTTP 200). */
  exists: boolean;
  /** Remote host still connecting — `dirs` is not known yet, poll again. */
  pending?: DirListingPending;
  /** Remote host connect failed — `dirs` is not known. */
  hostError?: DirListingHostError;
  /** Some entries did not answer (a link into a hung mount): `dirs` may be missing some. */
  incomplete?: DirListingIncomplete;
}

/** The server's "listing incomplete" note; `message` is shown as is. */
export interface DirListingIncomplete {
  unanswered: number;
  message: string;
}

/** The `incomplete` field of a list-dirs answer, or undefined when absent or malformed. */
export function parseDirListingIncomplete(raw: unknown): DirListingIncomplete | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as { unanswered?: unknown; message?: unknown };
  if (typeof r.message !== 'string' || !r.message) return undefined;
  return { unanswered: typeof r.unanswered === 'number' ? r.unanswered : 0, message: r.message };
}

/** How long a remote list-dirs waits for a connecting host before answering `pending`. */
export const LIST_DIRS_PENDING_WAIT_MS = 3000;

export interface ListDirsOpts {
  signal?: AbortSignal;
  /** Server-side wait for a still-connecting host before it answers `pending` (default 3s). */
  waitMs?: number;
  /** How many levels below the prefix to list (the server's default when unset). */
  depth?: number;
}

export async function listDirs(prefix: string, host?: string | null, opts?: ListDirsOpts): Promise<DirListing> {
  const params = new URLSearchParams({ prefix });
  if (opts?.depth !== undefined) params.set('depth', String(opts.depth));
  if (host) {
    params.set('host', host);
    // A first connect to a fresh host installs the daemon (can take a minute):
    // ask for progress after a short wait instead of a 15s hang + 400.
    params.set('pending', '1');
    params.set('wait', String(opts?.waitMs ?? LIST_DIRS_PENDING_WAIT_MS));
  }
  const res = await apiGet<{ dirs: string[]; parent: string; exists?: boolean; pending?: DirListingPending; hostError?: DirListingHostError; incomplete?: unknown }>(
    `/api/sessions/list-dirs?${params}`, undefined, { signal: opts?.signal },
  );
  // Tolerate old servers that don't send `exists` (mixed-version window)
  const listing: DirListing = { dirs: res.dirs, parent: res.parent, exists: res.exists ?? true, pending: res.pending, hostError: res.hostError };
  const incomplete = parseDirListingIncomplete(res.incomplete);
  if (incomplete) listing.incomplete = incomplete;
  return listing;
}

// Client-side listing cache — survives popover close/reopen (module-level, 30s TTL).
// Keyed by host + the RESOLVED parent dir from the server (~ already expanded).
const _liveDirCache = new Map<string, { listing: DirListing; ts: number }>();
const LIVE_DIR_CACHE_TTL = 30_000;

function liveDirCacheKey(host: string | null | undefined, parent: string): string {
  return `${host ?? '__local__'}::${parent}`;
}

/** Cached listDirs. Serves from cache when the request's parent dir was fetched <30s ago. */
export async function listDirsCached(prefix: string, host?: string | null, opts?: ListDirsOpts): Promise<DirListing> {
  // Request-side key uses the raw parent-of-prefix; on response we also store
  // under the server-resolved parent so `~`-prefixed requests hit next time.
  const rawParent = prefix.endsWith('/') ? prefix : prefix.slice(0, prefix.lastIndexOf('/') + 1);
  const key = liveDirCacheKey(host, rawParent);
  const hit = _liveDirCache.get(key);
  if (hit && Date.now() - hit.ts < LIVE_DIR_CACHE_TTL) return hit.listing;
  const listing = await listDirs(prefix, host, opts);
  // A "still connecting" / "connect failed" answer is a moment in time, not a
  // listing: caching it would freeze the picker on that state for 30s. Nor is a
  // partial one cached (the server does not cache it either): the next ask may
  // find the hung mount awake again.
  if (listing.pending || listing.hostError || listing.incomplete) return listing;
  const entry = { listing, ts: Date.now() };
  _liveDirCache.set(key, entry);
  const resolvedKey = liveDirCacheKey(host, listing.parent.endsWith('/') ? listing.parent : listing.parent + '/');
  if (resolvedKey !== key) _liveDirCache.set(resolvedKey, entry);
  return listing;
}

/** Drop the live-dir cache (e.g. after creating a directory). */
export function invalidateLiveDirCache(): void { _liveDirCache.clear(); }

// Pre-warm SSH per host (fire-and-forget) from the most-frequent path per host
// (instead of root /) for a useful cache hit.
//
// IMPORTANT: this used to run as a top-level module-import SIDE EFFECT, firing
// fetchWorkingDirs() + a per-host SSH listDirs on EVERY page that imported this
// module (including non-session pages) during the cold-load fan-out, where it
// raced the browser's ~5 HTTP/1.1 lanes against the home critical-path requests.
// It is now an explicit call made when the session-start UI actually opens.
// Idempotent PER HOST, not per page: a host that first appears in a later answer
// (added in Settings after page load) is warmed then, and the others are not
// warmed again.
const _prewarmedHosts = new Set<string>();

/**
 * Which of the candidate hosts opening the picker may dial (pure, pinned by
 * tests/web/prewarm-targets.test.ts). Never: a host that is off (test server),
 * already connected, already connecting or reconnecting (the picker JOINS that
 * attempt), removed or disabled (not in `configured`), or failed with a kind a
 * redial cannot fix (hardware key taps, agent prompts: NO_PREWARM_KINDS). A
 * replica never dials ssh, and a server whose remotes are all off dials nothing.
 */
export function prewarmTargets(
  hosts: ReadonlyArray<readonly [host: string, cwd: string]>,
  statuses: ReadonlyArray<HostStatus> | ReadonlyMap<string, HostStatus>,
  replica: boolean,
  configured?: ReadonlySet<string>,
): Array<[host: string, cwd: string]> {
  if (replica) return [];
  const byHost = statuses instanceof Map
    ? statuses as ReadonlyMap<string, HostStatus>
    : new Map((statuses as ReadonlyArray<HostStatus>).map((s) => [s.host, s] as const));
  const all = Array.from(byHost.values());
  if (all.length > 0 && all.every((s) => s.phase === 'off')) return [];
  const out: Array<[string, string]> = [];
  for (const [host, cwd] of hosts) {
    if (configured && !configured.has(host)) continue;
    const s = byHost.get(host);
    if (s) {
      if (s.removed || s.phase === 'off' || s.connected) continue;
      if (isConnectingPhaseWire(s.phase)) continue;
      if (s.phase === 'failed' && s.kind && NO_PREWARM_KINDS.includes(s.kind)) continue;
    }
    out.push([host, cwd]);
  }
  return out;
}

export function prewarmWorkingDirs(result: WorkingDirsResult, opts?: { replica?: boolean }): void {
  const candidates = hostsToPrewarm(result, _prewarmedHosts);
  if (candidates.length === 0) return;
  const configured = Array.isArray(result.hosts) ? new Set(result.hosts.map((h) => h.alias)) : undefined;
  const replicaP = opts?.replica !== undefined ? Promise.resolve(opts.replica) : serverRoleNow().then((r) => r.replica, () => false);
  void replicaP.then((replica) => {
    for (const [host, cwd] of prewarmTargets(candidates, getAllHostStatus(), replica, configured)) {
      if (_prewarmedHosts.has(host)) continue;
      _prewarmedHosts.add(host);
      listDirs(cwd, host).catch(() => {});
    }
  });
}

/**
 * A window that lists hosts was opened: dial, behind it, those of them that are not connected (by the
 * rule above), so the window soon knows which answer. Never waited for; the server keeps a host
 * that just failed from being dialed again at once.
 */
export function redialHosts(hosts: readonly string[]): void {
  if (!hosts.length) return;
  void serverRoleNow().then((r) => r.replica, () => false).then((replica) => {
    for (const [host, cwd] of prewarmTargets(hosts.map((h) => [h, '~/'] as const), getAllHostStatus(), replica)) listDirs(cwd, host).catch(() => {});
  });
}

export interface QuickStartTaskMeta {
  /** Start the new task already marked unread. */
  unread?: boolean;
  priority?: 'immediate' | 'important' | 'backlog' | 'none';
  /** Tier to pin the new task to — a built-in name or a custom tier id (`ct_*`).
   *  `null` = explicitly DON'T pin — distinct from omitted, which lets the server
   *  apply its own default (fix-walnut → Satellite, the same launcher baseline as
   *  a regular quick session). */
  pinTier?: string | null;
  /** Task dates (ISO) — the same trio POST /api/tasks takes; a launch IS a task
   *  create. Snake_case to match the task wire format. */
  due_date?: string;
  start_date?: string;
  end_date?: string;
  /** 'project' sends the new task to its project's outside service (after Walnut's check);
   *  absent or 'local' keeps it local. */
  sync?: 'local' | 'project';
  /** The draft's Pure leader row (Task.pure_leader): true On, false Off, null Auto; left out, no change. */
  pure_leader?: boolean | null;
}

/** The quick-start route's answer. `sessionId` is present when the engine takes a preassigned id
 *  (an ACP engine's provider issues its own and omits it); `continued` when the task already had a
 *  conversation and the message went on in that session (src/web/routes/sessions.ts). */
export type QuickStartResult = { taskId: string; task: unknown; sessionId?: string; continued?: boolean; preparing?: boolean; workspaceError?: string; /** Its own Kubernetes pod opens first; the session starts in it. */ opening_pod?: boolean; /** Kept in the start queue until a machine said whether it started the task already: Start now is on the task. */ queued?: { reason: string } };

export async function quickStartSession(opts: {
  cwd: string;
  /** The person picked `cwd` in the draft's folder picker. Without it the folder is only one the
   *  client filled in (the task's, the last launch's), which a VP or lead does not keep: it runs
   *  in its own task directory (server: sessions/org-own-folder.ts). */
  cwdChosen?: boolean;
  /** A machine, or `pod:<cluster>`: a Kubernetes pod of the task's own (`podFrom`: the machine `cwd` is on). */
  host?: string;
  podFrom?: string;
  message: string;
  model?: string;
  mode?: string;
  /** Reasoning effort for the new session; absent = Claude Code's own setting. */
  effort?: SessionEffort;
  images?: ImageAttachment[];
  taskId?: string; // retry mode: reuse existing task
  taskMeta?: QuickStartTaskMeta;
  /** File the new task under this project (created if unknown). Omitted = Inbox / server default. */
  project?: string;
  /** `project` was derived from the picked folder — a NEWLY created project row
   *  gets that folder stamped as its default_cwd (folder→project memory). */
  projectFromFolder?: boolean;
  /** Launch intent — 'fix-walnut' makes the server wrap the message in a repair briefing. */
  intent?: 'fix-walnut';
  /** "Ask Walnut" launch: the session spawns with the Personal AI profile; the
   *  server owns the cwd (send ''), files the task under project 'Ask Walnut' and
   *  defaults the tier to Focus. Native (claude) engine only. */
  walnutAgent?: boolean;
  /** Which console agent a walnutAgent launch speaks to ('mentor', 'note-agent',
   *  a config-defined id). Absent = Walnut. Picks the persona and the task's
   *  project ("Ask <name>") + agent_id stamp. */
  agentId?: string;
  /** User opted into "create & start": server mkdirs the cwd before starting. */
  createCwd?: boolean;
  /** Coding-agent engine. undefined = the default engine (the project's launch default, else the
   *  global one); any other value is an explicitly picked engine. 'claude' names Claude Code over
   *  a default that is not. */
  engine?: SessionEngine;
  /** Not sent: the engine the server will start a launch that names none on (its project's
   *  default), so no session id is minted for one whose provider issues its own. */
  expectEngine?: SessionEngine;
  /** The engine and model named are the folder's last pick (the draft's launch memory), not one
   *  made in this draft: the task's record of where they came from says so. */
  fromFolder?: boolean;
  /** "Start anyway": skip the outdated / not-signed-in readiness gate (never the hard kinds). */
  overrideReadiness?: boolean;
  /** Isolated workspace (core/workspaces): the server files the task, makes the
   *  workspace on the host, then starts the session in it. The answer says
   *  `preparing` and carries no sessionId. `{ auto: true }`: the default, the server picks
   *  the provider that claims the folder, or none (core/workspaces/launch.ts). */
  workspace?: { provider: string; inputs?: Record<string, unknown> } | { auto: true };
  /** Start from `project`'s code source (server: core/workspaces/project-source.ts): the server
   *  resolves the folder, the host (`host` overrides the project's) and the workspace; `cwd` is
   *  ignored. The answer is usually `preparing`, as for an isolated workspace. */
  fromProject?: boolean;
  /** With `fromProject`: this start's values of the source's inputs (the packages ticked). */
  workspaceInputs?: Record<string, unknown>;
  /** Message hints the first message asks for (`on_request`: the ask drawer's object-context). */
  hints?: Record<string, { arg?: string }>;
  /** A new task with no folder (`cwd` ''): it starts in its own task directory on this machine
   *  (the browser extension's New task, which has no folder picker). */
  ownTaskDir?: boolean;
}): Promise<QuickStartResult> {
  // Convert ImageAttachment[] to the backend ImagePayload format (data + mediaType only)
  const { expectEngine, ...sent } = opts;
  const payload: Record<string, unknown> = { ...sent };
  if (opts.images?.length) {
    payload.images = opts.images.map(img => ({ data: img.data, mediaType: img.mediaType }));
  } else {
    delete payload.images;
  }
  // CLIENT-OWNED session id — only for an engine whose id walnut may preassign
  // (the catalog's idProvisioning; an ACP provider issues its own). The server
  // honors it as the preassigned id, which makes the launch reconcilable even if
  // this HTTP response never arrives: the caller can poll GET /api/sessions/<id>
  // instead of being stuck on a placeholder. This is the root fix for the
  // false-"Failed"-then-duplicate-on-Retry incident (2026-08-03: server 200 in
  // 2.7s, browser AbortSignal fired at 15s under main-thread jam).
  // A launch that names no engine and no model may start on the fallback engine (the server
  // decides; the draft's line read the same answer): no id for one whose provider issues its own,
  // or the server would drop it and a lost answer could not be found by it.
  const fallbackEngine = !opts.engine && !opts.model ? knownFallbackEngine(opts.host, expectEngine ? opts.project : undefined) : undefined;
  const preassignsId = engineEntry(getEngineCatalog(), opts.engine ?? fallbackEngine ?? expectEngine)
    .capabilities.idProvisioning === 'preassigned';
  const clientSessionId = preassignsId && typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID() : undefined;
  if (clientSessionId) payload.sessionId = clientSessionId;
  // 60s, not the 15s default: quick-start spawns a real CLI process (slow under
  // load) AND creates durable state (task + session) — it must not share the
  // lightweight-GET timeout budget. A repair may first CLONE Walnut's source
  // (an npm install, the first time), which the server allows 300s for: the same
  // budget as the notification card's fix (api/notifications.ts).
  const timeoutMs = opts.intent === 'fix-walnut' ? 330_000 : 60_000;
  // Every launch holds its own first message for the panel that opens next (launch-prompt-seed.ts),
  // whichever surface launched it: the server's copy comes one queue read after the panel mounts and
  // is gone once the first turn's result is in, so a launcher that did not seed (the ask drawer, the
  // side panel's Ask) showed no bubble of the person's words when a fast first answer beat that read.
  // A task that already had its conversation took the message into that session (`continued`):
  // its panel shows the line from the session's own queue, so a seed would draw it twice.
  const launched = <R extends { sessionId?: string; continued?: boolean }>(r: R): R => {
    if (r.sessionId && opts.message && !r.continued) seedLaunchPrompt(r.sessionId, opts.message);
    return r;
  };
  try {
    const result = await apiPost<QuickStartResult>('/api/sessions/quick-start', payload, { timeoutMs });
    seedTaskSessionStatuses(result.task, 'rest:task');
    // New session → new path entry: read the list again, keeping the cached one on screen meanwhile.
    // Dropping it (invalidate) left the next New task draft with no folder chips and no launch memory
    // until the picker opened, after a launch from anywhere but Home (2026-11-04).
    refreshWorkingDirsAfterLaunch();
    if (opts.createCwd) invalidateLiveDirCache(); // the dir now exists — stale "missing" entries lie
    return launched(result);
  } catch (err) {
    // Timeout with a client-owned id = UNKNOWN outcome, not failure. The server
    // may well have started the session; reconcile by id before giving up so the
    // pending panel resolves to the live session instead of a false "Failed".
    const isTimeout = err instanceof DOMException && err.name === 'TimeoutError';
    if (isTimeout && clientSessionId) {
      const recovered = await reconcileQuickStart(clientSessionId);
      if (recovered) return launched(recovered);
    }
    throw asQuickStartGateError(err) ?? err;
  }
}

const GATE_CODES: readonly HostGateCode[] = ['host_not_ready', 'host_unreachable', 'host_off', 'host_removed'];

/**
 * Start refused by the host gate (409): nothing was created on the server. The
 * caller restores the draft and shows `body` (headline + hint) instead of a
 * 'Quick Start Failed' notification.
 */
export class QuickStartGateError extends Error {
  readonly status = 409;
  readonly code: HostGateCode;
  readonly body: HostGateBody;
  constructor(body: HostGateBody) {
    super(body.error);
    this.name = 'QuickStartGateError';
    this.code = body.code;
    this.body = body;
  }
}

/** The gate error for a 409 with a host gate code, else null (every other error is unchanged). */
export function asQuickStartGateError(err: unknown): QuickStartGateError | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const b = err.body as Partial<HostGateBody> | null | undefined;
  if (!b || typeof b !== 'object' || !GATE_CODES.includes(b.code as HostGateCode)) return null;
  const headline = typeof b.headline === 'string' && b.headline ? b.headline : (typeof b.error === 'string' ? b.error : err.message);
  return new QuickStartGateError({
    error: typeof b.error === 'string' && b.error ? b.error : headline,
    code: b.code as HostGateCode,
    ...(typeof b.kind === 'string' ? { kind: b.kind } : {}),
    host: typeof b.host === 'string' ? b.host : '',
    headline,
    hint: typeof b.hint === 'string' ? b.hint : '',
    ...(b.allowOverride === true ? { allowOverride: true as const } : {}),
  });
}

/** After a quick-start response was lost (client timeout), check whether the
 *  server actually created the session. A few short polls cover the case where
 *  the POST is still mid-flight server-side when our timeout fired. */
async function reconcileQuickStart(sessionId: string): Promise<{ taskId: string; task: unknown; sessionId: string } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 2000));
    try {
      // Response envelope: { session: { taskId }, pendingPermissions }.
      const res = await apiGet<{ session?: { taskId?: string } }>(`/api/sessions/${sessionId}`, undefined, { timeoutMs: 10_000 });
      const taskId = res?.session?.taskId;
      if (taskId) {
        log.info('sessions', 'quick-start response lost but session exists — reconciled by client id', { sessionId, taskId });
        const task = await apiGet<unknown>(`/api/tasks/${taskId}`, undefined, { timeoutMs: 10_000 }).catch(() => null);
        if (task) seedTaskSessionStatuses(task, 'rest:task');
        refreshWorkingDirsAfterLaunch();
        return { taskId, task, sessionId };
      }
    } catch { /* not there (yet) — retry */ }
  }
  return null;
}

/** Reconnect a failed session. NEVER sends message text: 'resuming' means the
 *  user's own queued message was re-sent, 'resumable' means the record was
 *  cleared and typing is what resumes the work, 'pending' is the archive+new
 *  fallback for a conversation that never reached disk. */
export async function retrySession(sessionId: string): Promise<
  { status: 'reconnected'; sessionId: string } |
  { status: 'resumable'; sessionId: string } |
  { status: 'resuming'; sessionId: string } |
  { status: 'pending'; taskId: string; oldSessionId: string } |
  { status: 'folder_gone'; sessionId: string; cwdGone: NonNullable<SessionRecord['cwdGone']> }
> {
  // A remote session's retry first dials its host (up to 20s server-side), past the 15s default.
  return apiPost(`/api/sessions/${sessionId}/retry`, {}, { timeoutMs: 30_000 });
}

/** Mirrors ContinueResult in src/core/sessions/folder-gone.ts. */
export type ContinueInNewFolderResult =
  | { status: 'continued'; sessionId: string; cwd: string; from: string; history: 'kept'; sent: number }
  | { status: 'started'; oldSessionId: string; taskId: string; cwd: string; from: string; history: 'fresh'; carried: number };

/** The session's folder is gone: continue it in its task's own directory (the old folder is never recreated). */
export async function continueInNewFolder(sessionId: string): Promise<ContinueInNewFolderResult> {
  return apiPost(`/api/sessions/${sessionId}/continue-in-new-folder`, {}, { timeoutMs: 30_000 });
}

export type UsageLimitAction = 'continue' | 'off' | 'auto' | 'dismiss';

/** The session's usage limit stopped it: continue now, or turn the auto-continue at the reset off or on
 *  (POST /api/sessions/:id/usage-limit, server core/sessions/usage-limit-wait.ts). */
export async function usageLimitAction(sessionId: string, action: UsageLimitAction): Promise<{ ok: true; usageLimit: NonNullable<SessionRecord['usageLimit']> | null }> {
  return apiPost(`/api/sessions/${sessionId}/usage-limit`, { action }, { timeoutMs: 20_000 });
}

/** Mirrors RecheckResult in src/core/sessions/session-lifecycle.ts. */
export interface SessionRecheck {
  sessionId: string;
  checked: boolean;
  reachable: boolean;
  alive?: boolean;
  processStatus: 'running' | 'idle' | 'stopped' | 'error';
  /** The recorded cause is structurally an infra claim (server-side
   *  classification — the client never pattern-matches error prose). */
  infraClaim: boolean;
  reason?: 'terminal_error' | 'archived' | 'no_pooled_connection' | 'timeout'
    | 'rpc_failed' | 'no_snapshot';
}

/** Ask the server to re-check this session against its host NOW and reconcile
 *  the record from the daemon's snapshot. Sends nothing to the session. The
 *  server bounds its own daemon RPC, so this is a short request by construction. */
export async function recheckSession(sessionId: string): Promise<SessionRecheck> {
  return apiPost(`/api/sessions/${sessionId}/recheck`, {}, { timeoutMs: 10_000 });
}

export async function restartSession(sessionId: string): Promise<
  { status: 'restarted'; sessionId: string; pendingMessages?: number }
> {
  return apiPost(`/api/sessions/${sessionId}/restart`, {});
}

export interface SessionSupervision {
  available: boolean;
  /** The host did not answer this read: the last state it confirmed. */
  stale?: boolean;
  startup: 'boot' | 'login' | 'on-demand' | 'service' | 'unavailable';
  stopRequest: SessionRecord['stopRequest'] | null;
  supervision: {
    enabled: boolean;
    state: 'watching' | 'restarting' | 'checking' | 'disabled' | 'inactive' | 'blocked';
    reason: string | null;
    generation: number;
    retryAt: number | null;
    updatedAt: number;
  } | null;
}

export function fetchSessionSupervision(sessionId: string): Promise<SessionSupervision> {
  return apiGet(`/api/sessions/${encodeURIComponent(sessionId)}/supervision`, undefined, { timeoutMs: 8000 });
}

export function setSessionSupervision(sessionId: string, enabled: boolean): Promise<SessionSupervision> {
  return apiPut(`/api/sessions/${encodeURIComponent(sessionId)}/supervision`, { enabled });
}

// The stop intent reaches disk first; return terminated only after the host confirms. 'pending'
// with stopRequest.refused: the host will not stop it, and stopRequest.error says why.
export async function terminateSession(sessionId: string, opts?: { force?: boolean }): Promise<
  { status: 'terminated' | 'pending'; sessionId: string; stopRequest?: { refused?: true; error?: string } }
> {
  return apiPost(`/api/sessions/${sessionId}/terminate`, { force: opts?.force === true });
}

/** Answer a live CLI permission prompt.
 *  `answers` is AskUserQuestion-only: question text → the chosen option label (or
 *  the user's free-text). The server merges it into the tool's `answers` input, so
 *  the model receives the real answers instead of an empty set. */
/** The person's answers to this session's tool prompts, by the call each gated (SessionRecord.promptAnswerLines). */
export async function fetchPermissionDecisions(sessionId: string): Promise<Array<{ toolUseId: string; line: string }>> {
  const res = await apiGet<{ decisions?: Array<{ toolUseId: string; line: string }> }>(`/api/sessions/${sessionId}/permission-decisions`);
  return Array.isArray(res.decisions) ? res.decisions : [];
}

export async function respondToPermission(
  sessionId: string,
  requestId: string,
  allow: boolean,
  message?: string,
  optionId?: string,
  answers?: Record<string, string>,
  pictures?: { imageRefs?: unknown; images?: unknown },
): Promise<{ status: string; requestId: string; allow: boolean }> {
  // The answers' pictures go in the same request: the server puts them in the same tool result.
  return apiPost(`/api/sessions/${sessionId}/permission`, { requestId, allow, message, optionId, answers, ...pictures });
}

export async function forkSessionInWalnut(
  sessionId: string,
  opts?: { child_title?: string; message?: string; model?: string; images?: ImageAttachment[] },
): Promise<{ status: string; sourceSessionId: string; sessionId: string; taskId: string; childTaskCreated?: boolean }> {
  const { images, ...rest } = opts ?? {};
  const body: Record<string, unknown> = { create_child_task: true, ...rest };
  // Convert ImageAttachment[] → backend ImagePayload (data + mediaType only).
  if (images?.length) {
    body.images = images.map(img => ({ data: img.data, mediaType: img.mediaType }));
  }
  return apiPost(`/api/sessions/${sessionId}/fork`, body);
}

// ── Rewind ──

/** What a rewind WOULD do (server dry run). Mirrors RewindPreview in
 *  src/core/sessions/session-rewind.ts. */
export interface RewindPreview {
  canRewind: boolean;
  error?: string;
  filesChanged?: string[];
  insertions?: number;
  deletions?: number;
  messageUuid: string;
  messageLabel?: string;
  /** Messages leaving the conversation, the target INCLUDED (a rewind goes back
   *  to just before it was sent, and its text returns to the composer). */
  droppedMessages: number;
  /** The target's text, which the composer restores for editing. */
  restoredPrompt?: string;
  filesUnavailableReason?: 'session_not_live' | 'engine_unsupported';
}

export interface RewindResult {
  status: 'rewound';
  /** 'in-place' rewound THIS session (sessionId === sourceSessionId); 'fork'
   *  continued under a new id. Absent on servers older than the field. */
  mode?: 'in-place' | 'fork';
  sourceSessionId: string;
  sessionId: string;
  taskId?: string;
  title: string;
  host?: string;
  files?: { canRewind: boolean; error?: string; filesChanged?: string[]; insertions?: number; deletions?: number; skippedReason?: string };
  /** The rewound message's text — the composer restores it so the human can edit
   *  and resend (mirrors the CLI's own /rewind). */
  restoredPrompt?: string;
  sourceArchived: boolean;
}

/** Dry run — shows the blast radius, changes nothing. */
export async function previewRewind(sessionId: string, messageUuid: string): Promise<RewindPreview> {
  const res = await apiPost<{ preview: RewindPreview }>(`/api/sessions/${sessionId}/rewind`, {
    message_uuid: messageUuid, dry_run: true,
  });
  return res.preview;
}

/**
 * How long the page waits for a rewind's answer. It stops the session's CLI, records the cut and
 * starts the CLI again, on the session's own host when a host runs it: the server waits for that
 * host up to three minutes (host-judged-controls.ts REWIND_ON_HOST_TIMEOUT_MS). A page that gave up
 * sooner said "failed" over a rewind that then went through.
 */
const REWIND_WAIT_MS = 200_000;

/** Commit the rewind: optional file restore, then a rewound continuation session. */
export async function rewindSession(
  sessionId: string,
  messageUuid: string,
  opts?: { mode?: 'in-place' | 'fork'; restoreFiles?: boolean; keepSource?: boolean; message?: string },
): Promise<RewindResult> {
  return apiPost(`/api/sessions/${sessionId}/rewind`, {
    message_uuid: messageUuid,
    ...(opts?.mode ? { mode: opts.mode } : {}),
    ...(opts?.restoreFiles !== undefined ? { restore_files: opts.restoreFiles } : {}),
    ...(opts?.keepSource !== undefined ? { keep_source: opts.keepSource } : {}),
    ...(opts?.message !== undefined ? { message: opts.message } : {}),
  }, { timeoutMs: REWIND_WAIT_MS });
}

// ── Forensic Observability ──

/** Minimal incident shape the UI needs back from the Investigate button. */
export interface Incident {
  id: string;
  sessionId: string;
  taskId?: string;
  trigger: 'invariant' | 'manual' | 'canary' | 'client';
  label: string;
  summary: string;
  severity: 'warn' | 'error';
  status: 'open' | 'investigating' | 'resolved' | 'dismissed';
  bundlePath?: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * Investigate a session — freezes an all-layer evidence bundle and opens a
 * manual incident. `sessionId` is the claudeSessionId; pass the linked taskId
 * when available so the incident is filed against the right task.
 */
export async function investigateSession(
  sessionId: string,
  taskId?: string,
): Promise<{ incident: Incident }> {
  return apiPost('/api/incidents/investigate', { sessionId, ...(taskId ? { taskId } : {}) });
}
