/**
 * /api/v1 events feed (additive) — one SSE stream that pushes slim task +
 * session updates to mobile clients, replacing "poll the projection and hope".
 *
 *   GET /api/v1/events (SSE)
 *     on attach → one `snapshot` frame { sessions: [ProjectedSession],
 *       tasks: [ProjectedTask] } (no SSE id — never disturbs replay)
 *     then live events:
 *       session-upsert  → ProjectedSession (same field names as GET /sessions)
 *       task-upsert     → ProjectedTask    (same shape as GET /tasks rows)
 *       task-delete     → { id }
 *     `: ping` comment every ~25s keeps middleboxes from reaping the socket.
 *
 * Data flow, primary box: ONE module-level bus subscription (lifecycle +
 * status events only — never the per-token streaming deltas) maps each event
 * to an authoritative slim row and fans out to every SSE connection via the
 * shared sse-channels machinery (single channel key). Per-connection bus
 * subscriptions are deliberately avoided — they'd multiply bus fan-out per
 * phone (the busstorm failure mode).
 *
 * Cloud companion (REPLICA): the primary's same subscription ALSO forwards
 * each slim event to its local daemon (`mobile-event` command, trusted
 * clients only), which relays it over the /bridge WS to the cloud box, where
 * bridge-registry hands it to this module → same SSE fan-out. The same lane
 * additionally carries CACHE frames ('projection-upsert'/'transcript-upsert',
 * pushed by core/projection-cache.ts) that are persisted to WALNUT_HOME/cache/
 * and never fanned out, plus CHAT-TURN frames (routes/chat-turn-relay.ts) that
 * are routed to ONE conversation's own SSE channel rather than this feed. The
 * kind allowlist below is the injection gate for all of them. The snapshot frame on cloud comes from the pushed
 * session projection cache (legacy git-synced file as transition fallback) +
 * the local task store. Bridge down / old daemon → the stream degrades to
 * snapshot + heartbeats (no error; the phone's pull paths still work).
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { logRouteError } from './route-error-log.js'
import { accountDoorsGuarded, outwardDoorRefusal } from '../../core/leader/switch/doors.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE, WALNUT_HOME } from '../../constants.js'
import { isFollower } from '../../core/server-role.js'
import { bus, EventNames } from '../../core/event-bus.js'
import { attachSse, emitSse, sseConnCount, type SseAudience } from '../sse-channels.js'
import { ambientTestRun, isTestRunTask, phoneListedTasks, unmarkForTestViewer } from '../../core/test-run.js'
import { CHAT_TURN_FRAME_KIND, handleBridgeChatTurnFrame } from './chat-turn-relay.js'
import { LEADER_HEARTBEAT_KIND } from '../../core/leader/protocol.js'
import { noteCompanionHeard } from '../../core/leader/companion-heard.js'
import { SEND_PATH_READY_KIND } from '../../core/send-path-announce.js'
import { log } from '../../logging/index.js'
import type { Task } from '../../core/types.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { marksOnly } from '../../lib/threads-change.js'
import { armKept, keptWork } from '../../lib/kept-work.js'

export const eventsV1Router = Router()

/** All events-feed connections share one SSE channel. */
const EVENTS_CHANNEL = 'mobile-events'

const BUS_SUBSCRIBER = 'mobile-events-feed'
/** Same lifecycle-only interest set as the projection exporters — NEVER add
 *  the per-token streaming events (text-delta/thinking-delta) here. */
export const FEED_INTEREST = [
  'session:started', 'session:ended', 'session:status-changed',
  'session:result', 'session:error',
  // Pending idle reap — fires at most once per session per idle episode, so it
  // costs one coalesced projection read and keeps the phone's row current right
  // before the CLI goes away.
  'session:will-reap',
  'task:created', 'task:updated', 'task:completed', 'task:deleted',
  // A running task's live action (core/live-activity.ts): already throttled per session at
  // the source, and again per task below (PHONE_ACTIVITY_MS), so it is never per token.
  'session:live-activity',
  // A node's Threads and the inbox change on a person's tap (or an agent's op): one small frame
  // each, so the phone reads them again at once instead of on its next reopen.
  'org-threads:changed', 'human-inbox:letter', 'human-inbox:answered', 'human-inbox:state',
  // The person entered or left a focus space (experiment focus_workspace): the phone reads it again.
  'focus-space:changed',
  // A session's saved messages (Save for later) changed on any device: its phone strip reads again.
  'saved-messages:changed',
  // Pictures of a session on another host that did not load may load now (core/planned-pictures.ts):
  // the phone asks again for the ones it could not get. At most one per session every 2 s at the source.
  'pictures:may-load',
]

/** The frames a phone refetches on: `threads-changed` {task_id}, `inbox-changed` {},
 *  `focus-changed` {} (2026-11-21), `saved-changed` {session_id} (2026-12-02) and
 *  `pictures-may-load` {session_id} (2026-12-12). Additive: an older phone skips a frame it
 *  does not know. */
const REFETCH_KINDS = new Set(['threads-changed', 'inbox-changed', 'focus-changed', 'saved-changed', 'pictures-may-load'])

/** The phone hears a task's live action at most this often (a turn's end goes at once). */
const PHONE_ACTIVITY_MS = 15_000
const phoneActivity = new Map<string, { at: number; timer?: NodeJS.Timeout; latest: unknown }>()

/** `task-activity` {task_id, activity | null}: an additive frame an older phone skips. */
function emitTaskActivity(taskId: string, activity: unknown): void {
  const now = Date.now()
  const slot = phoneActivity.get(taskId) ?? { at: 0, latest: null }
  slot.latest = activity
  phoneActivity.set(taskId, slot)
  const send = () => {
    if (slot.timer) { clearTimeout(slot.timer); slot.timer = undefined }
    slot.at = Date.now()
    emitFeedEvent('task-activity', { task_id: taskId, activity: slot.latest ?? null })
    if (slot.latest == null) phoneActivity.delete(taskId)
  }
  if (activity == null || now - slot.at >= PHONE_ACTIVITY_MS) { send(); return }
  if (slot.timer) return
  slot.timer = setTimeout(send, slot.at + PHONE_ACTIVITY_MS - now)
  slot.timer.unref?.()
}

// ── Slim-row mapping (authoritative reads, best-effort) ─────────────────────

async function projectSessionRow(sessionId: string): Promise<Record<string, unknown> | null> {
  const { getSessionByClaudeId, isListableSession } = await import('../../core/session-tracker.js')
  const { projectSession } = await import('../../core/session-projection.js')
  const record = await getSessionByClaudeId(sessionId)
  // Same visibility rule as buildSessionProjection: no environment sessions, no
  // lane-bound ones (they back a UI conversation surface, not a listed session).
  if (!record || record.archived || !isListableSession(record)) return null
  let task: Task | undefined
  let labels: ReadonlyMap<string, string> | undefined
  if (record.taskId) {
    const { getTask, listFolderLabels } = await import('../../core/task-manager.js')
    task = await getTask(record.taskId).catch(() => undefined)
    // Folder label only when the task is in a folder, so an event for a
    // folder-less task pays no extra query. Same row shape GET /sessions ships:
    // an update must not arrive missing a field the list row carried.
    if (task?.group_id) labels = await listFolderLabels().catch(() => undefined)
  }
  // The host's label too (same reason): only a remote session reads the config.
  const hostLabels = record.host
    ? await (await import('../../core/session-projection.js')).configuredHostLabels()
    : undefined
  const ownRows = record.host ? await (await import('../../core/session-projection.js')).ownRowsOfConfig() : undefined
  return projectSession(record, task, labels, hostLabels, ownRows) as unknown as Record<string, unknown>
}

/** Push one slim event to all local SSE subscribers.
 *  `buffer: false`: this channel must NOT keep a replay ring — every
 *  connection gets a fresh snapshot on attach, and replaying pre-snapshot
 *  history would overwrite that newer snapshot on the phone (completed tasks
 *  flipping back to todo, ended sessions showing running).
 *  `hiddenWrite`: the `task-delete` a write of a hidden task becomes (a plugin's own, or a test
 *  task to people). A connection hears that once until it is shown the task again (`once` /
 *  `clears`, sse-channels.ts): 2026-12-17 one PATCH of a test task (the route's task:updated and
 *  the user-status pass's) sent each person's stream two. A real deletion, and every frame the
 *  bridge brings a companion, always goes out and clears the mark: a mark gone stale (an upsert
 *  the connection missed) must never swallow a delete that removes a row. */
function fanOut(event: string, data: unknown, audience: SseAudience = 'all', hiddenWrite = false): void {
  const id = event === 'task-delete' || event === 'task-upsert' ? (data as { id?: unknown } | null)?.id : undefined
  const mark = typeof id === 'string' ? `task-gone:${id}` : undefined
  const told = mark === undefined ? {} : hiddenWrite && event === 'task-delete' ? { once: mark } : { clears: mark }
  emitSse(EVENTS_CHANNEL, event, data, { buffer: false, audience, ...told })
}

/**
 * Forward one slim event to the LOCAL daemon so its /bridge socket relays it
 * to the cloud companion (which fans out to phones connected there).
 * Fire-and-forget and gated: never dials, and skips daemons that predate the
 * `mobile-event` command (the cloud feed just degrades to snapshot+poll).
 */
function forwardToBridge(event: string, data: unknown): void {
  void forwardMobileEventToBridge(event, data).catch((err) => {
    // Non-fatal by design — the snapshot frame heals any gap.
    log.web.debug('mobile-events: bridge forward failed', {
      event, error: err instanceof Error ? err.message : String(err),
    })
  })
}

/**
 * Awaitable single-frame push down the SAME `mobile-event` lane (the leader only:
 * a replica never pushes frames as if it were the Mac, whatever daemon link it has).
 * Split out of forwardToBridge so other producers on this box can push their own
 * frame kinds through the one transport that already exists (chat-turn-relay's
 * downlink) and see whether it landed. Resolves false when there is no lane
 * (no daemon, or one predating `mobile-event`) rather than throwing — an absent
 * downlink is a normal, degradable state, not an error.
 */
export async function forwardMobileEventToBridge(kind: string, data: unknown): Promise<boolean> {
  if (isFollower()) return false
  // The outward door: a server without the write permission pushes no frame (no lane, as above).
  if (accountDoorsGuarded() && outwardDoorRefusal('companion-upload', `mobile-event:${kind}`)) return false
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js')
  const conn = getConnectedDaemonConnection('__local__')
  if (!conn || !conn.hasCapability('mobile-event')) return false
  // `home`: this Walnut's own bridge link on a daemon several Walnuts share.
  noteCompanionHeard(await conn.send('mobile-event', { kind, data, home: WALNUT_HOME }))
  return true
}

/** `audience`: a test task's frames (src/core/test-run.ts) go to a test run's own phone only; the
 *  companion's phones are people's, so the bridge never carries those. */
function emitFeedEvent(event: string, data: unknown, audience: SseAudience = 'all', hiddenWrite = false): void {
  fanOut(event, data, audience, hiddenWrite)
  if (!isFollower() && audience !== 'test-viewers') forwardToBridge(event, bridgeCopy(event, data))
}

/**
 * A row's live action (`live_activity`) stays off the bridge: a companion older than
 * `task-activity` would fan the row out but drop every later frame, so its phones would show
 * a frozen first state (and, five minutes on, a false "No tool call"). A companion that knows
 * the frame gets the line from the frames alone.
 */
function bridgeCopy(event: string, data: unknown): unknown {
  if (event !== 'task-upsert' || !data || typeof data !== 'object' || !('live_activity' in data)) return data
  const { live_activity: _live, ...rest } = data as Record<string, unknown>
  return rest
}

/**
 * True when someone can consume a feed event right now: a local SSE
 * subscriber, or (the leader only) a bridge-connected daemon that relays to the
 * cloud companion. When false, the projection read behind a session-upsert is
 * pure waste — the next snapshot covers any gap.
 */
async function hasFeedConsumers(): Promise<boolean> {
  if (sseConnCount(EVENTS_CHANNEL) > 0) return true
  if (isFollower()) return false
  try {
    const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js')
    const conn = getConnectedDaemonConnection('__local__')
    return conn != null && conn.hasCapability('mobile-event')
  } catch {
    return false
  }
}

// ── session:* coalescing (P1-1) ─────────────────────────────────────────────
//
// A busy turn emits session:status-changed many times per second; each one
// used to cost a SQLite read + projection + SSE/bridge frame. Coalesce per
// sessionId: the FIRST event in a window arms a timer, later ones ride it,
// and the single projection at fire time reads the authoritative record — by
// definition the latest state, so "keep only the last" comes for free. The
// bridge forward shares the same coalesced emit.
const SESSION_UPSERT_COALESCE_MS = 250
/** Each session's coalesced upsert, by what cancels it while it waits. Kept work (src/lib/kept-work.ts):
 *  its projection reads the session and task stores, so a test's end cancels one still waiting and
 *  waits out one running. */
const pendingSessionUpserts = new Map<string, () => void>()
const sessionUpsertWork = keptWork('feedSessionUpsert')

/** A projected session row whose task a plugin keeps to its own view. */
function hiddenSessionRow(row: unknown, hidden: ReadonlySet<string>): boolean {
  const taskId = (row as { task_id?: unknown } | null)?.task_id
  return typeof taskId === 'string' && hidden.has(taskId)
}

function scheduleSessionUpsert(sessionId: string): void {
  if (pendingSessionUpserts.has(sessionId)) return
  pendingSessionUpserts.set(sessionId, armKept(sessionUpsertWork, SESSION_UPSERT_COALESCE_MS, async () => {
    pendingSessionUpserts.delete(sessionId)
    // No local subscribers and no bridge relay → skip the read entirely.
    if (!(await hasFeedConsumers())) return
    const row = await projectSessionRow(sessionId)
    if (!row) return
    // A plugin's own task's session (Task.plugin_only) never reaches the phone's list; a test
    // task's reaches a test run's own phone only.
    const { pluginOnlyTaskIdsListed } = await import('../../core/leader/host-started.js')
    if (!hiddenSessionRow(row, await pluginOnlyTaskIdsListed())) emitFeedEvent('session-upsert', row)
    else if (!hiddenSessionRow(row, await pluginOnlyTaskIdsListed({ testViewer: true }))) emitFeedEvent('session-upsert', row, 'test-viewers')
  }, () => pendingSessionUpserts.delete(sessionId)))
}

function clearPendingSessionUpserts(): void {
  for (const cancel of [...pendingSessionUpserts.values()]) cancel()
  pendingSessionUpserts.clear()
}

// ── Bus subscription (primary box) ──────────────────────────────────────────

async function handleBusEvent(name: string, data: unknown): Promise<void> {
  if (name === EventNames.SESSION_LIVE_ACTIVITY) {
    const d = (data ?? {}) as { taskId?: string | null; activity?: unknown; taskActivity?: unknown }
    // The task's own line (its newest running session's), so one session's end never clears another's.
    if (d.taskId) emitTaskActivity(d.taskId, ('taskActivity' in d ? d.taskActivity : d.activity) ?? null)
    return
  }
  if (name === EventNames.ORG_THREADS_CHANGED) {
    const taskId = (data as { taskId?: unknown } | null)?.taskId
    // A turn's marks only (lib/threads-change.ts): the phone reads no mark, its threads stay as they are.
    if (typeof taskId === 'string' && taskId && !marksOnly(data)) emitFeedEvent('threads-changed', { task_id: taskId })
    return
  }
  if (name.startsWith('human-inbox:')) {
    emitFeedEvent('inbox-changed', {})
    return
  }
  if (name === EventNames.FOCUS_SPACE_CHANGED) {
    emitFeedEvent('focus-changed', {})
    return
  }
  if (name === EventNames.SAVED_MESSAGES_CHANGED) {
    const sessionId = (data as { sessionId?: unknown } | null)?.sessionId
    if (typeof sessionId === 'string' && sessionId) emitFeedEvent('saved-changed', { session_id: sessionId })
    return
  }
  if (name === EventNames.PICTURES_MAY_LOAD) {
    // Whichever machine the session's panel asks: the phone asks this server by the session alone.
    const sessionId = (data as { sessionId?: unknown } | null)?.sessionId
    if (typeof sessionId === 'string' && sessionId) emitFeedEvent('pictures-may-load', { session_id: sessionId })
    return
  }
  if (name.startsWith('task:')) {
    const d = (data ?? {}) as { task?: Task | null; id?: string }
    if (name === EventNames.TASK_DELETED) {
      const id = d.id ?? d.task?.id
      if (id) emitFeedEvent('task-delete', { id })
      return
    }
    // TASK_UPDATED bulk signals carry { task: null } — nothing to project.
    if (!d.task || !d.task.id) return
    const { projectTask } = await import('../../core/task-projection.js')
    const { withLiveActivity } = await import('../../core/sessions/live-activity-registry.js')
    // A plugin's own task leaves the phone, also when it became one after the phone saw it; a
    // test task stays on a test run's own phone, unmarked (core/test-run.ts).
    if (d.task.plugin_only) {
      const test = isTestRunTask(d.task)
      emitFeedEvent('task-delete', { id: d.task.id }, test ? 'people' : 'all', true)
      if (test) emitFeedEvent('task-upsert', withLiveActivity(projectTask(unmarkForTestViewer(d.task))), 'test-viewers')
      return
    }
    emitFeedEvent('task-upsert', withLiveActivity(projectTask(d.task)))
    return
  }
  // session:* — re-read the authoritative record (event payloads vary by
  // emitter; the tracker row is the single truth). Coalesced per sessionId —
  // rapid status flaps produce ONE projection read + frame per window.
  const sessionId = (data as { sessionId?: string } | undefined)?.sessionId
  if (!sessionId) return
  scheduleSessionUpsert(sessionId)
}

// ── Cloud: a phone's picture whose host was off the bridge ───────────────────

/** Per host: the sessions whose phone asked for a picture while that host had not answered
 *  (media-v1.ts). They are told once, when the host's bridge is back. */
const awayPictureSessions = new Map<string, Set<string>>()
const MAX_AWAY_PICTURE_SESSIONS = 500

export function notePictureHostAway(host: string, sessionId: string): void {
  let sessions = awayPictureSessions.get(host)
  if (!sessions) awayPictureSessions.set(host, sessions = new Set())
  if (sessions.size < MAX_AWAY_PICTURE_SESSIONS) sessions.add(sessionId)
}

/** `host`'s bridge is back: the phones ask again for the pictures of its sessions that did not load. */
export function tellPicturesMayLoadOnBridge(host: string): void {
  const sessions = awayPictureSessions.get(host)
  if (!sessions) return
  awayPictureSessions.delete(host)
  for (const sessionId of sessions) fanOut('pictures-may-load', { session_id: sessionId })
}

// ── Cloud inbound (bridge → this box) ───────────────────────────────────────

/** Persist a pushed projection/transcript payload into the local cache
 *  (WALNUT_HOME/cache/…) — these are CACHE frames, not feed events, so they
 *  must NEVER fan out to phone SSE. A tasks projection additionally triggers
 *  the outbox's projection import (mtime-gated internally) so the replica's
 *  sqlite learns Mac-side tasks without waiting for a git pull. */
function handleBridgeCacheFrame(kind: 'projection-upsert' | 'transcript-upsert', data: unknown): void {
  void applyBridgeCacheFrame(kind, data).catch((err: unknown) => {
    log.web.warn('mobile-events: cache frame write failed', {
      kind, error: err instanceof Error ? err.message : String(err),
    })
  })
}

/**
 * The awaitable cache write behind both lanes: a `mobile-event` frame off the
 * bridge, and POST /bridge/ingest (routes/bridge-ingest.ts), which answers only
 * once the file is written. False = malformed payload, nothing written; throws
 * when the write itself fails. The task import that follows a tasks projection
 * runs after, never inside the answer: it is store-wide work, and the pusher
 * only needs to know the copy landed.
 */
export async function applyBridgeCacheFrame(
  kind: 'projection-upsert' | 'transcript-upsert',
  data: unknown,
): Promise<boolean> {
  const cache = await import('../../core/projection-cache.js')
  if (kind === 'projection-upsert') {
    const d = data as { which?: unknown; data?: unknown } | null
    if (!d || (d.which !== 'sessions' && d.which !== 'tasks') || d.data == null) return false
    await cache.writeProjectionCache(d.which, d.data)
    if (d.which === 'tasks') {
      void import('../../core/task-outbox.js')
        .then(({ importProjectionOnCloud }) => importProjectionOnCloud())
        .catch((err: unknown) => {
          log.web.warn('mobile-events: projection import failed', {
            error: err instanceof Error ? err.message : String(err),
          })
        })
    }
    return true
  }
  const d = data as { sid?: unknown; data?: unknown } | null
  if (!d || typeof d.sid !== 'string' || !/^[A-Za-z0-9_-]+$/.test(d.sid) || d.data == null) return false
  await cache.writeTranscriptCache(d.sid, d.data)
  return true
}

/** Called by bridge-registry when a `mobile-event` frame arrives from the
 *  primary's daemon. Feed kinds fan out verbatim (shape is already slim);
 *  cache kinds are persisted to disk only. */
export function handleBridgeMobileEvent(kind: unknown, data: unknown): void {
  if (typeof kind !== 'string' || !kind) return
  // Projection/transcript pushes → local cache, never the SSE feed.
  if (kind === 'projection-upsert' || kind === 'transcript-upsert') {
    handleBridgeCacheFrame(kind, data)
    return
  }
  // The primary is alive (core/leader/): never a phone event. Only the
  // primary's own bridge reaches this handler (bridge-registry.ts).
  if (kind === LEADER_HEARTBEAT_KIND) {
    void import('../../core/leader/backup-leader.js')
      .then((m) => m.getBackupLeader())
      .then((leader) => leader?.noteHeartbeat((data ?? {}) as Record<string, unknown>))
      .catch(() => { /* the next heartbeat lands */ })
    return
  }
  // Chat-turn frames belong to ONE conversation's own SSE channel, not this
  // feed — the relay module owns their validation, watchdog and fan-out.
  if (kind === CHAT_TURN_FRAME_KIND) {
    handleBridgeChatTurnFrame(data)
    return
  }
  // The Mac reached a host's daemon (or its own) again: drain the phone sends
  // held for that host now (core/send-path-announce.ts). Never fanned out.
  if (kind === SEND_PATH_READY_KIND) {
    const host = (data as { host?: unknown } | null)?.host
    if (typeof host === 'string' && host) {
      void import('../../core/send-queue.js').then((q) => q.noteSendPathReady(host)).catch(() => {})
    }
    return
  }
  // Only the three known event kinds — a compromised/buggy sender must not
  // inject arbitrary SSE event names into phones.
  if (kind !== 'session-upsert' && kind !== 'task-upsert' && kind !== 'task-delete' && kind !== 'task-activity' && !REFETCH_KINDS.has(kind)) return
  fanOut(kind, data)
  // Echo the authoritative status onto the session's OWN conversation channel
  // (same `status` frame the primary's stream route emits). This is the only
  // status lane that covers EVERY engine on the cloud box: the jsonl tail
  // carries session_state_changed for claude CLIs, but an ACP/codex session
  // has no tailable <sid>.jsonl, so without this echo its conversation header
  // froze on whatever it attached with ("Idle" through a visible turn,
  // 2026-08-16). Guarded by live-subscriber count so idle sessions don't
  // allocate ring-buffer channels on every upsert.
  if (kind === 'session-upsert') {
    const row = data as { id?: unknown; process_status?: unknown } | null
    if (row && typeof row.id === 'string' && typeof row.process_status === 'string' && row.process_status) {
      const channel = `session:${row.id}`
      if (sseConnCount(channel) > 0) {
        emitSse(channel, 'status', { processStatus: row.process_status })
      }
    }
  }
}

// ── Lifecycle (wired from server.ts) ────────────────────────────────────────

let started = false
let stopBridgeBack: (() => void) | null = null

export function startMobileEventsFeed(): { stop: () => void } {
  if (started) return { stop: stopMobileEventsFeed }
  started = true
  if (CLOUD_MODE) {
    // Cloud: session events arrive from the bridge (registered sink below),
    // not the local bus — but the replica's own task writes DO emit task:*
    // locally, so subscribe for those; a phone talking to the cloud sees its
    // own mutations instantly instead of waiting for the primary's echo.
    bus.subscribe(BUS_SUBSCRIBER, (event) => {
      void handleBusEvent(event.name, event.data).catch(() => {})
    }, { global: true, interest: ['task:created', 'task:updated', 'task:completed', 'task:deleted'] })
    // Optional-chained + caught: tests mock bridge-registry at its module
    // seam and may not stub this export; the feed must not crash startup.
    void (async () => {
      try {
        const { setMobileEventHandler, addBridgeConnectedHandler } = await import('../ws/bridge-registry.js')
        setMobileEventHandler?.(handleBridgeMobileEvent)
        stopBridgeBack = addBridgeConnectedHandler?.(tellPicturesMayLoadOnBridge) ?? null
      } catch { /* bridge registry unavailable — feed degrades to snapshot */ }
    })()
  } else {
    bus.subscribe(BUS_SUBSCRIBER, (event) => {
      void handleBusEvent(event.name, event.data).catch(() => {})
    }, { global: true, interest: FEED_INTEREST })
  }
  return { stop: stopMobileEventsFeed }
}

export function stopMobileEventsFeed(): void {
  if (!started) return
  started = false
  bus.unsubscribe(BUS_SUBSCRIBER)
  clearPendingSessionUpserts()
  if (CLOUD_MODE) {
    void (async () => {
      try {
        const { setMobileEventHandler } = await import('../ws/bridge-registry.js')
        setMobileEventHandler?.(null)
      } catch { /* already torn down */ }
      stopBridgeBack?.()
      stopBridgeBack = null
    })()
  }
}

// ── Snapshot builders ───────────────────────────────────────────────────────

async function buildSnapshot(): Promise<{ sessions: unknown[]; tasks: unknown[] }> {
  // Built inside the subscriber's request: a test run's own phone sees test tasks (core/test-run.ts).
  const testViewer = ambientTestRun() !== undefined
  let sessions: unknown[] = []
  let tasks: unknown[] = []
  try {
    if (CLOUD_MODE) {
      // Sessions: the projection from the box's copy of the Mac's sessions once
      // held (stage 2c), else the bridge-pushed projection cache (legacy
      // git-synced file as transition fallback).
      const { readSessionProjection } = await import('../../core/session-projection.js')
      sessions = (await readSessionProjection())?.sessions ?? []
      // Sessions turned off for the box, the Mac away: none of the Mac's are shown (4f).
      if (await (await import('../../replica/away-kind-reads.js')).companionHoldsSessionsBack()) sessions = []
      // The rows hosts that judge their own sessions told this box (session-channel/companion-host-ops.ts).
      sessions = await (await import('../../core/session-channel/companion-host-ops.js')).joinListenedRows(sessions as Array<{ id: string }>)
    } else {
      const { buildSessionProjection } = await import('../../core/session-projection.js')
      sessions = (await buildSessionProjection()).sessions
    }
    // The sessions of a plugin's own tasks (Task.plugin_only) live in that plugin's view; a test
    // task's show to a test run's own phone (core/test-run.ts).
    const hidden = await (await import('../../core/leader/host-started.js')).pluginOnlyTaskIdsListed({ testViewer })
    if (hidden.size > 0) sessions = sessions.filter((s) => !hiddenSessionRow(s, hidden))
  } catch (err) {
    log.web.warn('mobile-events: session snapshot failed', {
      error: err instanceof Error ? err.message : String(err),
    })
  }
  try {
    // Tasks: both boxes have a real local task store.
    const { buildTaskProjection } = await import('../../core/task-projection.js')
    const { withLiveActivityAll } = await import('../../core/sessions/live-activity-registry.js')
    tasks = withLiveActivityAll(phoneListedTasks((await buildTaskProjection()).tasks, testViewer))
  } catch (err) {
    log.web.warn('mobile-events: task snapshot failed', {
      error: err instanceof Error ? err.message : String(err),
    })
  }
  return { sessions, tasks }
}

// ── Route ───────────────────────────────────────────────────────────────────

// GET /api/v1/events — the live feed. Auth rides the standard /api/v1
// middleware; this handler only attaches the SSE subscriber.
eventsV1Router.get('/events', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const snapshot = await buildSnapshot()
    // replay: false — the snapshot above IS the state; ring replay would
    // deliver stale pre-snapshot events on top of it (P0-2/P0-3).
    attachSse(EVENTS_CHANNEL, _req, res, {
      onAttach: (write) => write('snapshot', snapshot),
      replay: false,
      testViewer: ambientTestRun() !== undefined,
    })
  } catch (err) {
    next(err)
  }
})

// Router-level error funnel — frozen error shape (same as the other v1 routers).
eventsV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 events error', res)
  if (res.headersSent) { res.end(); return }
  res.status(500).json({ error: { code: 'internal', message: 'Internal server error' } })
})
