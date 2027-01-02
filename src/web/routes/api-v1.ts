/**
 * /api/v1 — frozen REST+SSE facade for mobile clients (iOS app).
 *
 * Design goals:
 * - FROZEN CONTRACT: additive-only changes; see docs/reference/api-v1.md.
 * - Reuses the exact same per-agent turn queue as the WebSocket chat
 *   (enqueueAgentTurn('general', …)) so a REST turn and a WS turn on the same
 *   conversation can never interleave — one serialization path, not two.
 * - SSE streaming with a per-conversation ring buffer of the CURRENT turn's
 *   events (monotonic seq ids) so late joiners and reconnects (Last-Event-ID)
 *   replay what they missed.
 * - Notes endpoints reuse the notes-v2 service helpers (path safety, hashing,
 *   id stamping, index reconcile) — same vault semantics, simpler shapes.
 * - Errors: { error: { code, message } } + proper HTTP status.
 *
 * Auth is inherited from the global /api authMiddleware (device Bearer tokens
 * in cloud mode, LAN bypass otherwise). This router implements none.
 */

import { projectOrInbox } from '../../core/inbox-project.js'
import { INSTRUCTION_HOOK_PARTS_MAX } from '../../core/sessions/instruction-hook-parts.js'
import { WORDS_HOOK_PARTS_MAX } from '../../core/sessions/user-words-readback.js'
import { MORE_HOOK_PARTS_MAX } from '../../core/sessions/restatement-parts.js'
import { offLanguageStepTexts, stepMissesScript, withoutOffLanguageStepRows } from '../../lib/reply-language-live.js'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import { translatedStep, translateSteps, STEP_TRANSLATE_WAIT_MS } from '../../core/sessions/step-translate.js'
import { liveHoldScript, primeLiveHoldScript } from '../../core/reply-language-gate-setting.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { NeedsLeaderError } from '../../core/replication/needs-leader.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { markLateRead } from '../middleware/handled-failure.js'
import { logRouteError } from './route-error-log.js'
import { replicaNotesReads } from '../../replica/notes-routes.js'
import { companionNoteWrites } from '../../replica/companion-note-writes.js'
import type { MessageParam } from '../../model/model.js'
import type { ProjectedTranscriptMessage } from '../../core/session-projection.js'
import { ASIDE_ROLE } from '../../core/sessions/said-aloud-row.js'
import { TASK_ROLES, VALID_PRIORITIES, isTaskRole, type ChatEntry, type TaskPhase, type TaskPriority } from '../../core/types.js'
import { focusTierMatches } from '../../core/task-query.js'
import { parseSearchPromptMessage } from '../../core/task-search-transcript.js'
import { VALID_PHASES } from '../../core/phase.js'
import { CLOUD_MODE } from '../../constants.js'
import * as chatHistory from '../../core/chat-history.js'
import { answerJoin, closeJoin, joinedReceiptOf, offerJoin, openJoin, PERSON_TURN_SOURCE, type JoinOffer } from './api-v1-join.js'
import { listConversations, createConversation } from '../../core/conversations.js'
import { followerKind, isCompanion, isFollower, runsSessions } from '../../core/server-role.js'
import { hasCapability } from '../../core/capabilities.js'
import { serverFacts } from '../server-facts.js'
import { enqueueAgentTurn, getQueueStatus } from '../agent-turn-queue.js'
import { broadcastEvent } from '../ws/handler.js'
import { bus, EventNames } from '../../core/event-bus.js'
import { getLastSyncAtAsync } from '../../integrations/git-sync.js'
import { setDeviceInfo } from '../../core/device-auth.js'
import { computeContentHash } from '../../utils/file-ops.js'
import { parseFrontmatter, readId, withNoteId } from '../../core/parse-frontmatter.js'
import {
  toolDetail, toolResultPreview, toolResultText, toolInputPreview, thinkingLine, thinkingExcerpt,
} from '../../core/tool-summary.js'
import { scheduleNotesIndexUpdate } from '../../core/notes-indexer.js'
import {
  ensureIndexBootstrap,
  ensureNotesDir,
  getWildcardPath,
  MAX_NOTE_SIZE,
} from './notes-v2.js'
import { assertLockedNoteDelete } from '../../core/notes/locked-note-moves.js'
import { LockedNoteError, assertFileNotLocked, assertNotLockedText, noteForReader } from '../../core/notes/locked-note.js'
import { isPersonInOwnWindow, noSessionIsPerson } from './person-caller.js'
import { keepStoreWork } from '../../lib/kept-work.js'
import { callerSidHeader, callerSidOrOutside } from './changed-by.js'
import { namesSession } from '../../core/plugins/plugin-caller.js'
import { isNotesExtrasPath, noteRelOf, resolveNotePath } from '../../core/notes/note-paths.js'
import { getNotesTree, invalidateNotesTree } from '../../core/notes-tree.js'
import { emitSse as emitChannelSse, attachSse, closeAllSseChannels } from '../sse-channels.js'
import { armLateMirror, mirrorRelayedChatFrame, relayChatTurnToPrimary } from './chat-turn-relay.js'
import {
  chatMessageIdOf, claimChatSend, priorChatSend, type ChatSendOutcome, type ClaimedChatSend,
} from './chat-send-once.js'
import {
  PRIMARY_UNREACHABLE_MESSAGE, cloudTurnRows, mergeRowsByTime, mergeCloudRowsIntoRelayedPage, cloudChatCapability,
} from './cloud-chat-fallback.js'
import { checkImagePayloads, isImageAttachError, processAndSaveImages, buildImageAnnotation, buildSessionImageContext, type ImagePayload } from './images.js'
import { stripEntityRefs } from '../../utils/entity-refs.js'
import { withUserFileLock } from '../../utils/user-file-lock.js'
import { log } from '../../logging/index.js'
import { HOST_RECONNECTING } from '../../core/hosts/remote-read-bound.js'
import { keptOnThatMachine, sendSessionReadFailed, sessionHostAway } from './session-read-failed.js'
import { nameAnswersHere } from '../middleware/answer-name.js'

export const apiV1Router = Router()
// A middleware below may answer before the route: real use names it as that route (answer-name.ts).
apiV1Router.use(nameAnswersHere())
// The reads that leave out progress lines in another language (withoutOffLanguageStepRows,
// stepMissesScript) know the user's script before their first row: a first read after a restart
// would otherwise draw them all, and the phone keeps what it read.
apiV1Router.use((req: Request, _res: Response, next: NextFunction) => {
  if (req.method !== 'GET' || !/\/(?:transcript|messages)(?:\/|$)/.test(req.path)) { next(); return }
  primeLiveHoldScript().then(() => next(), () => next())
})
// A host replica reads its notes from the daemon's copy (WP6); a pass-through on the Mac and the companion.
apiV1Router.use(replicaNotesReads('v1'))
// The companion's own note saves go into its journal once its notes copy is held (stage 4c).
apiV1Router.use(companionNoteWrites('v1'))

/** Default agent when the client doesn't pass ?agentId= (frozen v1 behavior). */
const DEFAULT_AGENT_ID = 'general'

/**
 * Resolve the agentId for a request (additive: absent → 'general'). Returns
 * null for a malformed id; existence is checked by the caller against the
 * console-agent registry.
 */
function requestAgentId(req: Request): string | null {
  const raw = (typeof req.query.agentId === 'string' && req.query.agentId)
    || (typeof req.body?.agentId === 'string' && req.body.agentId)
    || DEFAULT_AGENT_ID
  return AGENT_ID_RE.test(raw) ? raw : null
}

/** The agent-id shape this router accepts. Shared with the relay handler, which
 *  must not accept an input the direct route would refuse. */
const AGENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

/** 404-checked console-agent lookup — non-console agents are invisible to v1. */
async function consoleAgentExists(agentId: string): Promise<boolean> {
  if (agentId === DEFAULT_AGENT_ID) return true
  const { getConsoleAgent } = await import('../../core/agent-registry.js')
  return !!(await getConsoleAgent(agentId))
}

// ── Error shape helper — frozen: { error: { code, message } } ──

function sendError(res: Response, status: number, code: string, message: string, extra?: Record<string, unknown>): void {
  res.status(status).json({ error: { code, message }, ...(extra ?? {}) })
}

/** Express 5 types params as string | string[] once a router has *wildcard routes. */
function paramStr(v: string | string[] | undefined): string {
  if (Array.isArray(v)) return v.join('/')
  return v ?? ''
}

// ── Router-level middleware: version marker on every v1 response ──

apiV1Router.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Walnut-API', '1')
  next()
})

// ── Version (moved to core/version.ts so the bug-report bundler can share it) ──

import { getVersion } from '../../core/version.js'

// ─── POST /api/v1/devices/self ─────────────────────────────────────────────

/**
 * A paired client reports its own hardware/app identity so the console can show
 * "iPhone17,1 · iOS 26.1" instead of just the name typed at pairing time.
 *
 * The device is identified by its BEARER TOKEN (req.deviceName, set by
 * authMiddleware) — never by a name in the body, which would let any paired
 * device overwrite another's record.
 *
 * Clients call this on every launch, which makes it the backfill path too:
 * phones paired before this endpoint existed populate themselves on next open.
 * Trusted-LAN requests carry no device identity, so there is nothing to attach
 * the report to — those get 400 rather than a silent no-op.
 */
apiV1Router.post('/devices/self', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const deviceName = (req as Request & { deviceName?: string }).deviceName
    if (!deviceName) {
      res.status(400).json({ error: 'This endpoint requires a device Bearer token' })
      return
    }
    const body = (req.body ?? {}) as Record<string, unknown>
    // The record the token matched, looked up again inside the locked write: a
    // re-pair of this name since the middleware ran makes this a 404, never a
    // report on the new pairing.
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : ''
    const updated = await setDeviceInfo({ token: bearer }, {
      model: body.model as string | undefined,
      os: body.os as string | undefined,
      deviceName: body.deviceName as string | undefined,
      appVersion: body.appVersion as string | undefined,
    })
    if (!updated) {
      res.status(404).json({ error: 'Device not found' })
      return
    }
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
})

// ─── GET /api/v1/status ────────────────────────────────────────────────────

/**
 * The v1 features this server offers beyond the frozen base, by name, so a
 * client gates a feature on the server it is talking to instead of on its own
 * build. 'asks' = this server can serve GET /api/v1/asks. On a REPLICA that
 * means it relays the list; it promises nothing about the primary behind it.
 * Whether New chat can LAUNCH an ask is the `launch` field of the /asks answer,
 * which the primary computes itself. 'host-exec-pinned-v1' = this server serves
 * POST /api/v1/host-exec/grants/:id/exec (a run under one named grant, rechecked
 * before it is sent); a REPLICA answers it 404 leader_only like every host_exec route.
 * 'thread-ack-by-name' = the user's Acknowledge may name one reply (`ack_replies` of a thread's PATCH), and
 * reads that one alone; the phone draws a key by each unread reply only then (ios OrgThreadItems).
 * 'thread-ack-by-reply' = the same, the reply named by its id in `ack_answers`: what the phone builds up to
 * 357 ask for. Without it they draw one answer of each message, its key off the old `readAt` and its words
 * off `status5`, so a card can say "Needs you" with no key. Both names are the server's for good.
 */
const V1_CAPABILITIES: readonly string[] = ['asks', 'host-exec-pinned-v1', 'thread-ack-by-name', 'thread-ack-by-reply']

apiV1Router.get('/status', async (_req: Request, res: Response) => {
  // mode: LIVE = talking to the leader (the Mac); REPLICA = a replica answering
  // from its copies (the cloud companion, or a host replica while the Mac is away:
  // while the Mac answers, a host replica forwards this read to it).
  // Per-session talk capability is signalled by bridgeHosts (additive) on a box
  // daemons dial into, so it can still relay sends/streams for hosts listed there.
  let lastSyncAt: string | null = null
  // The ASYNC twin: the phone polls this route, and the sync variant spawns two
  // blocking `git` children whenever its 30s cache is cold — one of those freezes
  // every other route with it. Bounded (LAST_SYNC_DEADLINE_MS): a slow git answers the last value known.
  try { lastSyncAt = await getLastSyncAtAsync() } catch { /* git unavailable — omit */ }
  const bridgeDoor = hasCapability('bridge-door')
  const execCap = hasCapability('cloud-exec')
  let bridgeHostsList: Array<{ hostAlias: string; since: number }> | undefined
  if (bridgeDoor) {
    try {
      const { bridgeHosts } = await import('../ws/bridge-registry.js')
      bridgeHostsList = bridgeHosts().map((b) => ({ hostAlias: b.hostAlias, since: b.since }))
    } catch { /* registry unavailable — omit */ }
  }
  // Can this box RUN sessions itself (cloud.exec), and if not, why? A feature
  // that is off because nobody configured it and one that is off because its
  // config is unusable are different problems, and only the box knows which.
  // Read whenever the box has either door it decides (cloud exec, the daemon tunnel).
  let exec: Record<string, unknown> | undefined
  if (bridgeDoor || execCap) {
    try {
      const { cloudExecStatus } = await import('../../core/cloud-exec.js')
      const { getConfig } = await import('../../core/config-manager.js')
      exec = cloudExecStatus(await getConfig(), execCap) as unknown as Record<string, unknown>
    } catch { /* config unreadable — omit rather than claim a posture */ }
  }
  const cloudExec = execCap ? exec : undefined
  // Can the paired Mac host its own sessions here through /daemon-tunnel? The
  // key's PRESENCE is the capability (an older build lacks the route), and
  // `enabled` follows the same operator switch as cloud exec. The Mac reads it
  // to show or grey its "Cloud" host (core/hosts/cloud-box-probe.ts).
  const daemonTunnel = bridgeDoor
    ? (exec
      ? { enabled: exec.enabled === true, ...(exec.enabled === true ? {} : { reason: exec.reason }) }
      : { enabled: false, reason: 'config_unreadable' })
    : undefined
  // Could this box answer a text chat turn itself when the leader is provably
  // unreachable? The fallback's own predicate (cloudChatCapability), so what the
  // phone is told and what a turn then does cannot disagree.
  let cloudChat: 'available' | 'unavailable' | undefined
  if (execCap) {
    try {
      cloudChat = (await cloudChatCapability()).kind === 'run' ? 'available' : 'unavailable'
    } catch { /* cannot tell: omit rather than guess */ }
  }
  res.json({
    mode: isFollower() ? 'REPLICA' : 'LIVE',
    cloud: isCompanion(),
    version: getVersion(),
    serverTime: new Date().toISOString(),
    capabilities: V1_CAPABILITIES,
    // What this server is, so a client stops inferring it from `cloud` and `mode` (additive).
    ...serverFacts(),
    ...(lastSyncAt ? { lastSyncAt } : {}),
    ...(bridgeHostsList ? { bridgeHosts: bridgeHostsList } : {}),
    ...(cloudExec ? { cloudExec } : {}),
    ...(daemonTunnel ? { daemonTunnel } : {}),
    ...(cloudChat ? { cloudChat } : {}),
  })
})

// GET /api/v1/canary — "would a phone send work right now, and if not, why?"
// Evaluates the exact gates a real send passes (disk-guard 507, bridge
// sockets, banked queue) — see core/send-path-canary.ts. `?fresh=1` forces an
// immediate re-poll instead of the last timer tick. Additive; REPLICA-only
// content (a LIVE box answers healthy with a note).
apiV1Router.get('/canary', async (req: Request, res: Response) => {
  if (!hasCapability('cloud-exec')) {
    res.json({ healthy: true, note: 'primary box — sends are local, no relay path to monitor' })
    return
  }
  const { getSendPathCanaryState } = await import('../../core/send-path-canary.js')
  const { getCanaryHandle } = await import('../server.js')
  const handle = getCanaryHandle()
  const state = req.query.fresh === '1' && handle ? await handle.poll() : getSendPathCanaryState()
  res.status(state.healthy ? 200 : 503).json(state)
})

// ─── Agents (additive) ─────────────────────────────────────────────────────

// GET /api/v1/agents — console agents the mobile client can chat with.
apiV1Router.get('/agents', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { getConsoleAgents } = await import('../../core/agent-registry.js')
    const agents = await getConsoleAgents()
    res.json(agents.map((a) => ({
      id: a.id,
      name: a.name,
      ...(a.description ? { description: a.description } : {}),
      isMain: a.id === DEFAULT_AGENT_ID,
    })))
  } catch (err) {
    next(err)
  }
})

// ─── Conversations ─────────────────────────────────────────────────────────

// GET /api/v1/conversations?limit=&agentId= — most-recent first
apiV1Router.get('/conversations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const agentId = requestAgentId(req)
    if (!agentId || !(await consoleAgentExists(agentId))) {
      sendError(res, 404, 'not_found', `Agent not found: ${req.query.agentId}`)
      return
    }
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50))
    // The chat list turned off for this replica: the Mac's alone (the forward takes it while it answers).
    await (await import('../../core/replication/kinds/gate.js')).assertCopyKept('conversations')
    // On the companion a chat it answered while the Mac was away moves up (stage 3e).
    const list = followerKind() === 'companion'
      ? await (await import('../../core/companion-chat-turns.js')).withCompanionTurnTimes(agentId, await listConversations(agentId))
      : await listConversations(agentId)
    const sorted = [...list].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
    // Legacy stored titles can be a machine banner ("[Current: Sun, Jun 7…]")
    // derived before the title heuristic learned to skip them — treat those
    // as untitled rather than serving garbage to the client.
    const isBannerTitle = (t: string) => /^\[[^\]]*\]$/.test(t.trim())
    res.json(sorted.slice(0, limit).map((c) => ({
      id: c.id,
      ...(c.title && !isBannerTitle(c.title) ? { title: c.title } : {}),
      updatedAt: c.lastMessageAt,
      messageCount: c.messageCount,
      // The ask this chat is (sessions/lane-ask-link.ts): the client lists it
      // with the asks, and keeps the chats without one apart.
      ...(c.askTaskId ? { askTaskId: c.askTaskId } : {}),
    })))
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/conversations — create a new conversation { title?, agentId? }
apiV1Router.post('/conversations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const agentId = requestAgentId(req)
    if (!agentId || !(await consoleAgentExists(agentId))) {
      sendError(res, 404, 'not_found', `Agent not found: ${req.body?.agentId}`)
      return
    }
    const title = typeof req.body?.title === 'string' ? req.body.title : undefined
    const meta = await createConversation(agentId, title)
    res.status(201).json({ id: meta.id })
  } catch (err) {
    next(err)
  }
})

/** 404-checked conversation lookup shared by the message/stream endpoints. */
async function conversationExists(agentId: string, conversationId: string): Promise<boolean> {
  if (!/^conv-[A-Za-z0-9-]+$/.test(conversationId)) return false
  const list = await listConversations(agentId)
  return list.some((c) => c.id === conversationId)
}

// ── Message normalization (mobile-friendly flat shape) ──
//
// The kind-row caps (collapsed line ≤160, expanded excerpts ≤2000) live in ONE
// place, core/tool-summary.ts, because THREE surfaces build these rows and the
// documented caps have to be the same number in all of them.

export interface ApiV1Message {
  id: string
  /** A user row (additive): the emoji the agent put on it in place of words that only say it was received (lib/card-react.ts). */
  reactions?: Array<{ emoji: string; at: string }>
  /** 'aside': what the session said aloud beside a running step (said-aloud-row.ts). */
  role: 'user' | 'assistant' | 'aside'
  text: string
  createdAt?: string
  kind?: 'tool' | 'thinking' | 'notification'
  /** notification provenance, e.g. 'session-error' | 'cron' — drives card styling. */
  source?: string
  /** kind:'tool' only (additive) — one-line input summary, e.g. "ls docs/". */
  detail?: string
  /** kind:'tool' only (additive) — clipped tool output for the expanded card. */
  resultPreview?: string
  /** kind:'tool' only (additive) — the tool INPUT for the expanded card's Input
   *  section (`key: value` lines, ≤2000 chars, secrets masked). `detail` stays
   *  the collapsed ≤160 one-liner, so a Bash command that `detail` never carried
   *  (it prefers `description`) is reachable here. */
  inputPreview?: string
  /** kind:'thinking' only (additive) — fuller reasoning excerpt (≤2000 chars)
   *  for the expanded card; `text` stays the collapsed ≤160 line. */
  thinkingText?: string
  /** kind:'tool' on a Task/Agent row only (additive) — the delegated subagent's
   *  label, so the phone can say WHICH agent a delegation belongs to. */
  agent?: string
  /** kind:'tool' only (additive) — the call's result came back `is_error`. The
   *  phone folds consecutive tool rows into one "Ran 3 commands ›" line and
   *  counts these for its "N failed" badge, as the web console does. Absent =
   *  succeeded, including on a server that predates the field. */
  isError?: true
  /** kind:'tool' | kind:'thinking' (additive) — opaque handle on this row's FULL
   *  text (`GET /api/v1/activity/detail?ref=…`), present only when the excerpts
   *  above had to cut something. See core/activity-detail.ts for the identity
   *  scheme and why a row's position could not be it. Rows read out of the
   *  chat-history STORE (legacy in-process-agent turns) carry none: the store has
   *  no per-entry id to address, and the current engine writes every turn into a
   *  CLI session, so this only affects conversations that predate it. */
  detailRef?: string
  /** Additive, and TRUE only while this row's turn is still running (see
   *  {@link stampInFlight}). The phone's watchdog refetches this list when the
   *  stream goes quiet and used to read "an assistant row after my message" as
   *  "the turn is over", which a lane transcript makes false: the model's
   *  intermediate text ("I will run the first command...") lands as a row mid-turn.
   *  Absent means "not in flight", including on a server that predates the field. */
  inFlight?: true
  /** Additive, on an assistant TEXT row only: the cloud companion answered this
   *  turn while the primary was unreachable (an adopted turn here, a banked one
   *  on the companion, see cloudTurnRows). Absent for a primary-answered row. */
  answeredBy?: 'cloud'
  /** Additive (2026-10), on a USER row only: the `messageId` the client sent this
   *  message under (POST .../messages), so it can give its own pending or failed
   *  copy up for this row by id, whatever order the row and the POST's answer
   *  arrive in. Absent on a message sent without one (another surface, an older
   *  client) and on an older server. */
  messageId?: string
}

/**
 * UI-only notification categories hidden from the mobile feed by default —
 * mirrors the web console: background diagnostics and runtime errors do not
 * belong in the conversation timeline. Errors live in Notifications.
 */
// NOTE: 'session-error'/'agent-error' entries are dropped EARLIER by
// chatHistory.isNotificationOnlyError() in normalizeEntries — they never
// reach this set, so don't list them here.
export const HIDDEN_NOTIFICATION_SOURCES: ReadonlySet<string> = new Set([
  'triage',
  'session',
  'subagent',
  'heartbeat',
])

/**
 * Every source the conversation archive holds is in HIDDEN_NOTIFICATION_SOURCES
 * (tests/core/chat-archive.test.ts), so the readers here skip reading it back:
 * the entries they number would be the same.
 */
const NO_ARCHIVE = { archived: false } as const

/**
 * Drop machine banners prefixed onto user turns before the real message:
 * closed context blocks ("[Task Context]…[/Task Context]") and standalone
 * bracketed lines ("[Current: Sun, Jun 7…]", "[Pending Cron Notifications]").
 * Same policy as the console title derivation (src/core/conversations.ts).
 */
function stripLeadingBanners(text: string): string {
  let t = text
  const closeIdx = t.lastIndexOf('[/')
  if (closeIdx !== -1) {
    const after = t.slice(closeIdx)
    const nl = after.indexOf('\n')
    if (nl !== -1) t = after.slice(nl)
  }
  const lines = t.split('\n')
  let start = 0
  while (start < lines.length) {
    const s = lines[start].trim()
    if (s.length === 0 || /^\[[^\]]*\]$/.test(s)) { start++; continue }
    break
  }
  return lines.slice(start).join('\n').trim()
}

/**
 * A user turn as the phone should read it.
 *
 * The ✦ AI search's prompt is machine text too — Walnut's question plus a ~2.5KB
 * seed-row dump — and it reaches a conversation because the search's session is
 * adoptable ("Open as session"). The console folds it into a disclosure row; the
 * phone has no room for one, so it shows the QUESTION. Same parser as the console
 * (core/task-search-transcript), so the two surfaces cannot disagree about what
 * that message is.
 */
function userTurnText(raw: string): string {
  return parseSearchPromptMessage(raw)?.query ?? stripLeadingBanners(raw)
}

/**
 * Flatten chat entries into simple mobile messages. Assistant entries expand
 * in block order: thinking → kind:'thinking', tool_use → kind:'tool', and all
 * text blocks of one entry join into a single plain assistant message.
 * Tool-result-only user entries are skipped (they ride with the tool call).
 * UI-tagged notification entries become kind:'notification' + source (rendered
 * as cards); background diagnostics and errors are dropped entirely, matching
 * the web console and leaving errors to the notification API.
 * ids are positional ("m<index>") — stable for a given read, used as the
 * `before` cursor. Compaction can rewrite history, so treat cursors as
 * ephemeral: on a cursor miss, re-fetch from the tail.
 */
export function normalizeEntries(entries: ChatEntry[]): ApiV1Message[] {
  const out: ApiV1Message[] = []
  // Progress lines with no translation yet, asked for together once the rows are built (core/sessions/step-translate.ts).
  const untranslated: string[] = []
  const push = (m: Omit<ApiV1Message, 'id'>) => {
    out.push({ id: `m${out.length}`, ...m })
  }

  // Pre-scan tool_result carriers (user entries skipped below) so tool rows
  // can carry a clipped output preview alongside the input summary, and say
  // when the call failed.
  const resultsById = new Map<string, string>()
  const errorIds = new Set<string>()
  for (const entry of entries) {
    if (entry.role !== 'user' || !Array.isArray(entry.content)) continue
    for (const block of entry.content as Array<Record<string, unknown>>) {
      if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const text = toolResultText(block.content)
        if (text) resultsById.set(block.tool_use_id, text)
        if (block.is_error === true) errorIds.add(block.tool_use_id)
      }
    }
  }

  for (const entry of entries) {
    const createdAt = entry.timestamp
    // Legacy runtime errors may be either ui-tagged cards or ai-tagged
    // synthetic responses. Neither belongs in the conversation feed.
    if (chatHistory.isNotificationOnlyError(entry)) continue
    // Machine-generated Quick Start banners ("[Quick Start] Session created…
    // Please update the task…") are agent instructions, not conversation —
    // the web console hides them entirely (ChatMessage.tsx); so do we. They
    // appear BOTH as ui echoes and as ai-tagged user turns. New launches no
    // longer send this message (titling + placement moved server-side,
    // 2026-07-31) — the filter stays for replaying OLD chat history.
    if (entry.role === 'user' && entry.source === 'quick-start') continue
    if (entry.tag === 'ui') {
      if (entry.notification && entry.source && HIDDEN_NOTIFICATION_SOURCES.has(entry.source)) continue
      const raw = typeof entry.content === 'string' ? entry.content : ''
      const text = stripEntityRefs(raw)
      if (!text) continue
      // System-generated notifications render as cards; plain ui echoes stay
      // ordinary bubbles.
      if (entry.notification || entry.source) {
        push({ role: entry.role, text, createdAt, kind: 'notification', source: entry.source ?? 'notification' })
      } else {
        push({ role: entry.role, text, createdAt })
      }
      continue
    }
    if (entry.role === 'user') {
      if (!chatHistory.isLogicalMessage(entry)) continue // tool_result carrier
      let text = entry.displayText ?? ''
      if (!text) {
        if (typeof entry.content === 'string') text = entry.content
        else if (Array.isArray(entry.content)) {
          text = (entry.content as Array<{ type: string; text?: string }>)
            .filter((b) => b.type === 'text' && b.text)
            .map((b) => b.text!)
            .join('')
        }
      }
      // The CLI writes this marker on any AbortController fire (incl. idle
      // reaps) — a user bubble would misattribute it. Card, like the web.
      if (text.trim() === '[Request interrupted by user]') {
        push({ role: 'user', text: 'Turn interrupted', createdAt, kind: 'notification', source: 'interrupt' })
        continue
      }
      text = userTurnText(text)
      if (text) push({ role: 'user', text: stripEntityRefs(text), createdAt, ...(entry.messageId ? { messageId: entry.messageId } : {}) })
      continue
    }
    // assistant
    const answeredBy = cloudAnsweredBy(entry)
    if (typeof entry.content === 'string') {
      if (entry.content) push({ role: 'assistant', text: stripEntityRefs(entry.content), createdAt, ...answeredBy })
      continue
    }
    if (!Array.isArray(entry.content)) continue
    // One API message is thinking, then text, then the tool calls it ends on, and
    // that is the order the rows keep: the text is pushed BEFORE the tool rows
    // (the same order buildSessionTranscript produces), so a client folding
    // consecutive tool rows into one line sees "Let me check…" above the calls it
    // announces rather than below them, splitting the run.
    const blocks = entry.content as Array<Record<string, unknown>>
    const textParts: string[] = []
    for (const block of blocks) {
      if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
        // Same two fields the lane branch produces (see laneTranscriptToApiV1):
        // the two sources must look identical to the client, which is why the
        // collapsed line comes from the shared thinkingLine and not shortText.
        const excerpt = thinkingExcerpt(block.thinking)
        push({
          role: 'assistant', text: thinkingLine(block.thinking), createdAt, kind: 'thinking',
          ...(excerpt ? { thinkingText: excerpt } : {}),
        })
      } else if (block.type === 'text' && typeof block.text === 'string' && block.text) {
        textParts.push(block.text)
      }
    }
    // A progress line (its message goes on to tool calls) in another language than the user's Reply
    // language is no row (lib/reply-language-live.ts stepMissesScript).
    // It shows translated when a translation is kept (core/sessions/step-translate.ts; one is started for the next read).
    const said = textParts.join('')
    const step = blocks.some((b) => b.type === 'tool_use') && stepMissesScript(said, liveHoldScript())
    const zh = step ? translatedStep(said) : undefined
    if (step && zh === undefined) untranslated.push(said)
    if (textParts.length > 0 && (!step || zh)) {
      push({ role: 'assistant', text: stripEntityRefs(zh ?? said), createdAt, ...answeredBy })
    }
    for (const block of blocks) {
      if (block.type !== 'tool_use' || typeof block.name !== 'string') continue
      const detail = toolDetail(block.name, block.input as Record<string, unknown> | undefined)
      const inputPreview = toolInputPreview(block.input as Record<string, unknown> | undefined)
      const result = typeof block.id === 'string' ? resultsById.get(block.id) : undefined
      const isError = typeof block.id === 'string' && errorIds.has(block.id)
      push({
        role: 'assistant', text: block.name, createdAt, kind: 'tool',
        ...(detail ? { detail } : {}),
        ...(inputPreview ? { inputPreview } : {}),
        ...(result ? { resultPreview: toolResultPreview(result) } : {}),
        ...(isError ? { isError: true as const } : {}),
      })
    }
  }
  if (untranslated.length) void translateSteps(untranslated, 0).catch(() => {})
  return out
}

/**
 * `{ answeredBy: 'cloud' }` for an answer the cloud companion gave: adopted into
 * this store, or (a synced copy on the companion) stamped with its lane's engine.
 */
function cloudAnsweredBy(entry: ChatEntry): { answeredBy?: 'cloud' } {
  const engine = chatHistory.entryEngine(entry)
  return chatHistory.isAdoptedCloudEntry(entry) || engine?.startsWith(chatHistory.CLOUD_ENGINE_PREFIX)
    ? { answeredBy: 'cloud' }
    : {}
}

/**
 * The window one /messages read answers with: cut everything at/after the
 * `before` cursor, then keep the most recent `limit` messages, oldest-first.
 * The client pages back by passing the first message's id as `before`.
 *
 * Positional ids ("m<index>") make this the cursor space, so BOTH sources this
 * route can serve (chat history, lane transcript) must go through this one
 * function — the iOS ChatStore derives `hasOlder` from `count >= pageSize` and
 * would double or skip a page if the two branches paged differently.
 */
/**
 * Mark the rows of the turn that is running RIGHT NOW on this conversation.
 *
 * The client half of the contract: the phone's turn watchdog refetches this list
 * when the SSE channel has been quiet for 30s (an ordinary `sleep 45` does it) and
 * decided the turn was over as soon as it saw an assistant text row after the
 * user's message. On a lane conversation that verdict is wrong, because the
 * transcript carries the model's INTERMEDIATE text: the phone cleared its live
 * state, unlocked the composer, and re-rendered the still-running tool from this
 * list, where a tool that has not returned yet has no `resultPreview`. So a
 * finished-looking row said "No output".
 *
 * The boundary is the LAST user row: everything after it is this turn's own
 * output, and the user row itself is not marked (it is the phone's own message,
 * already delivered). A conversation with no user row at all stamps nothing:
 * without the boundary there is no honest way to say which rows belong to the
 * running turn, and the client's heuristic needs the same anchor.
 *
 * Runs BEFORE paging, on the whole list, so a page is stamped identically no
 * matter which window of it the phone asked for.
 */
function stampInFlight(rows: ApiV1Message[], conversationId: string): ApiV1Message[] {
  // `activeTurns` covers a turn that is running OR still queued behind another
  // one, which is exactly the window in which "is it over?" must answer no.
  const turnId = activeTurns.get(conversationId)
  if (turnId === undefined) return rows
  const boundary = inFlightBoundary(rows, activeTurnMessageIds.get(conversationId), turnId)
  if (boundary === -1 || boundary === rows.length - 1) return rows
  return rows.map((row, i) => (i > boundary ? { ...row, inFlight: true as const } : row))
}

/**
 * The row the running turn answers: its own user row, found by the client's id for
 * it, else the last user row. A message sent into the lane while the turn runs (the
 * phone's mid-turn send, the web's) is a user row INSIDE the turn: taken as the
 * boundary, it left the turn's tool and text rows above it unmarked, and with
 * nothing after it yet it marked nothing, so the phone's watchdog read a running
 * turn as over. Exported for tests.
 */
export function inFlightBoundary(
  rows: ReadonlyArray<Pick<ApiV1Message, 'role' | 'messageId'>>,
  own: { turnId: string; messageId: string } | undefined,
  turnId: string,
): number {
  if (own && own.turnId === turnId) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].role === 'user' && rows[i].messageId === own.messageId) return i
    }
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].role === 'user') return i
  }
  return -1
}

/**
 * One page of a conversation's rows, stamped with the in-flight marker.
 *
 * `conversationId` is a required parameter rather than something the callers stamp
 * themselves: this is the ONE function both read paths go through (the local GET
 * handler and the primary's `server.chat.messages` relay answer), so a phone
 * reading through a cloud replica gets byte-identical rows. Two call sites doing
 * it by hand is how one of them silently stops.
 */
function pageApiV1Messages(
  all: ApiV1Message[],
  limit: number,
  before: string | undefined,
  conversationId: string,
  /** The id number of `all[0]` (the companion's copy holds the newest rows only). */
  offset = 0,
): ApiV1Message[] {
  let windowed = stampInFlight(all, conversationId)
  if (before) {
    const idx = Number(before.replace(/^m/, ''))
    if (Number.isFinite(idx)) windowed = windowed.slice(0, Math.max(0, idx - offset))
  }
  return windowed.slice(-limit)
}

// ── Lane-bound conversations: the CLI sessions own the transcript ──
//
// A Personal AI turn sent from the WEB console runs inside a lane-bound `claude`
// CLI session, and that session's JSONL — not Walnut's chat-history store — is
// where the FULL transcript lands (tools, thinking, every assistant block). The
// store is not empty for such a conversation, though: both lane senders write a
// COMPAT COPY of each turn into it — the eager user row before the turn starts
// (chat.ts:894, api-v1.ts:1521) and the final answer after it ends (chat.ts:1058,
// runApiV1LaneTurn). So the real invariant is:
//
//   chat-history holds a compat COPY of lane turns; the prefix cutoff and the
//   leading-row dedupe below exist to render each turn exactly ONCE.
//
// The index's `messageCount` is a send counter bumped by touchLaneConversation,
// not a row count: the phone opened one of these and got `[]` next to "11
// messages" (measured on a live box: 24 of 64 non-empty conversations) until this
// route learned to read the lane.
//
// The conversation is assembled APPEND-ONLY, in this exact order:
//
//   [chat-history rows older than where lane content BEGINS] ++ [lane #1 transcript]
//   ++ [lane #2 transcript] ++ …          (lane sessions ordered by started_at)
//
// Three things this shape buys, each of which a simpler design lost:
//
//  1. STABLE POSITIONAL IDS. `m<n>` is an index, and the iOS client pages back
//     with `before=<the oldest id it holds>` and inserts the reply WITHOUT
//     deduping (ChatStore.loadOlder). Every segment above is closed and ordered,
//     and new content can only be appended at the END, so `m<n>` keeps meaning
//     the same message across builds. The earlier version read only the newest
//     lane and only its last 100 rows — a sliding window, in which one new turn
//     re-pointed every id and "load older" handed the phone rows it was already
//     showing. That is also why the lane transcript is read with `full: true`.
//  2. THE HISTORY BEFORE THE FIRST LANE. A conversation that predates the lane
//     engine has real chat-history rows; they are included by TIME, not merged,
//     so no row can ever appear twice.
//  3. THE HISTORY BEFORE A LANE BREAK. A `--resume` that fails with "No
//     conversation found" auto-archives the record (claude-code-session.ts) and
//     the next turn mints a fresh lane, so reading only the live lane silently
//     dropped every turn before the break. ALL lane sessions are read, archived
//     included (session-tracker.listSessionsByLane).
//
// Why the two sources cannot simply be merged by timestamp: a phone turn runs in
// the lane too and ALSO persists a copy to chat-history (runApiV1LaneTurn), so an
// interleave would render those turns twice; and a row that lands late would
// insert in the middle, shifting every id after it. The time gate at the start of
// the first CONTRIBUTING lane segment is the one cut that both de-duplicates and
// stays append-only (why "contributing": see the cutoff note in the assembly).
//
// A time gate alone is NOT enough, which is what `dropLeadingOverlap` is for: the
// eager user row is persisted BEFORE createSessionRecord stamps the lane's
// startedAt, so the very first message of every lane conversation is older than
// the cutoff, is kept in the prefix, AND is the first row of the CLI's own
// transcript — it rendered twice on every lane conversation, on both surfaces.
// The fix is in the assembler rather than at the two write sites because weeks of
// such rows are already on disk.
//
// ── Residuals (known, declared, not engineered around) ──
// All three are id shifts, and an id shift only reaches the user when it happens
// BETWEEN an open and a scroll-up: `before=<oldest id held>` is resolved against
// whatever the list is at that moment, so a shift makes "load older" re-serve or
// skip rows. A shift between two full opens is invisible.
//  R1. A segment that threw in the read below is skipped; when it later becomes
//      readable it both re-cuts the prefix and prepends rows, so every id moves.
//      The "+∞ when nothing contributed" rule is itself such a discontinuity: the
//      first transcript row to land flips the cutoff from +∞ to finite, which can
//      drop prefix rows and renumber from m0.
//  R2. An in-place rewind (getInPlaceRewinds, core/session-history.ts) deletes
//      rows out of the MIDDLE of a segment, so everything after the rewind point
//      shifts down. Nothing positional can survive that.
//  R3. A JSONL over the reader's 4 MB ceiling degrades to a bounded sliding
//      window, so the oldest rows of a whale lane are not addressable at all.
// Fixing any of them properly means a content-addressed cursor, i.e. a change to
// the frozen v1 contract.

/** Budget for the whole assembly — it can touch daemon-owned JSONLs. */
const LANE_TRANSCRIPT_DEADLINE_MS = 5_000

/** A cancellable timeout — Promise.race never cancels its loser on its own. */
function deadline(ms: number): { promise: Promise<'timeout'>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  const promise = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), ms) })
  return { promise, cancel: () => { if (timer) clearTimeout(timer) } }
}

/**
 * Budget for the transcript route's inline build of one session, which reads its
 * JSONL through the host's daemon (a remote host rides the tunnel). Past it the
 * read answers 503 instead of pinning the connection; the build keeps running and
 * warms the history cache for the retry. `WALNUT_TRANSCRIPT_READ_DEADLINE_MS`
 * overrides it (tests).
 */
const TRANSCRIPT_READ_DEADLINE_MS = 10_000
/** A stale archive is still an answer, so refreshing it may cost the reader less. */
const STALE_REFRESH_DEADLINE_MS = 3_000
/**
 * Budget for a live read the caller asked for (fresh, rich, a page). An agent's
 * task_history gives up after 10 s (the hub's own call timeout), and a cold 4 MB
 * tail of a whale transcript on a remote host once took about 106 s over a
 * 40 KB/s link (2026-11-12 16:00Z: 16 of 77 tasks read hub_timeout on every try).
 * Past it the route answers from the exported copy, marked `degraded` with its age,
 * and the build keeps running: it keeps its tail window (history-tail-window.ts, the
 * `poll` read), so the next read moves only what was appended, and a retry meanwhile
 * joins the same transfer (DaemonFileReader.shareRead) instead of starting another.
 */
const FRESH_READ_DEADLINE_MS = 5_000

/** What a fresh read that missed its deadline says about the copy served instead. */
export function degradedMark(exportedAt: unknown, reason: 'slow_source' | 'source_failed', now = Date.now()): {
  reason: 'slow_source' | 'source_failed'; savedAt: string | null; ageSeconds: number | null
} {
  const at = typeof exportedAt === 'string' ? Date.parse(exportedAt) : NaN
  return {
    reason,
    savedAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
    ageSeconds: Number.isFinite(at) ? Math.max(0, Math.round((now - at) / 1000)) : null,
  }
}

/**
 * sid → the lastActiveAt a stale archive's refresh came back empty, failed or
 * timed out for (a slow host counts too: the sweep re-freezes it in the background).
 * The archive is served as it is until the session moves again, so a session
 * whose JSONL is gone (or whose host is away) is not re-read on every open.
 */
const staleRefreshMissed = new Map<string, string>()
const STALE_REFRESH_MISSED_MAX = 5_000

/**
 * A build within its deadline. A call that names its session (`caller`, x-walnut-caller-sid, or `automation`)
 * builds in one of that caller's slots of the place that builds (`where`: the session's host when its own
 * Walnut server builds the page; core/transcript-build-slots.ts); a slot that comes too late is 'busy',
 * never a build. `onFailed` hears why a build threw: its answer says so (session-read-failed.ts).
 */
async function buildTranscriptWithin<T>(build: () => Promise<T>, budgetMs: number, caller: { id: string; where?: string } | undefined, onFailed: (err: unknown) => void): Promise<T | 'timeout' | 'busy' | 'failed'> {
  const ms = Number(process.env.WALNUT_TRANSCRIPT_READ_DEADLINE_MS) || budgetMs
  const giveUpAt = Date.now() + ms
  const { withTranscriptBuildSlot, SlotExpiredError } = await import('../../core/transcript-build-slots.js')
  const clock = deadline(Math.max(0, giveUpAt - Date.now()))
  // 'busy': no slot came in time and nothing was built (a slow source is 'timeout').
  const work = withTranscriptBuildSlot(caller?.id, giveUpAt, build, Date.now, caller?.where)
    .catch((err) => {
      if (err instanceof SlotExpiredError) return 'busy' as const
      onFailed(err)
      return 'failed' as const
    })
  try {
    return await Promise.race([work, clock.promise])
  } finally {
    clock.cancel()
  }
}

/**
 * Degradation warns on this route are per-POLL, and the phone re-reads the open
 * conversation every 15s (its turn watchdog) — so an unthrottled warn turns one
 * unreachable lane into ~5,700 identical log lines a day. Throttled per
 * (reason, agent, conversation) with the same 10-minute cooldown the conversation
 * index's duplicate warn uses: a cooldown rather than a latch, so a condition
 * that is still broken an hour later still says so.
 */
const DEGRADE_WARN_COOLDOWN_MS = 10 * 60 * 1000
const lastDegradeWarn = new Map<string, number>()

function warnOncePerConversation(
  reason: string,
  agentId: string,
  conversationId: string,
  emit: () => void,
): void {
  const key = `${reason}|${agentId}|${conversationId}`
  const at = lastDegradeWarn.get(key)
  if (at !== undefined && Date.now() - at < DEGRADE_WARN_COOLDOWN_MS) return
  lastDegradeWarn.set(key, Date.now())
  emit()
}

/** Spawn-grace window for a just-seeded record — see isPreSpawnSession. */
const SPAWN_GRACE_MS = 2 * 60 * 1000

/**
 * "The record exists but the CLI was never up, so there is nothing to read yet."
 *
 * Older or stop-requested reservations may retain awaiting_spawn after launch; PID/output evidence keeps their transcript readable.
 *
 * Why the grace window: the persist that records pid/outputFile can fail (logged
 * as CRITICAL in claude-code-session) with the CLI alive and writing JSONL — an
 * unbounded short-circuit would mask that real transcript forever. After the
 * window callers fall through to the real read paths; the health monitor's orphan
 * sweep also flips a truly dead pid-less row to 'stopped' on the same clock
 * (ORPHAN_GRACE_MS), so a wedged record stops matching either way.
 */
function isPreSpawnSession(record: {
  status_reason?: string
  pid?: number | null
  outputFile?: string
  process_status?: string
  last_status_change?: string
  startedAt?: string
}): boolean {
  return record.status_reason === 'awaiting_spawn'
    && record.pid == null
    && !record.outputFile
    && record.process_status === 'idle' // seed value; a died-before-spawn record is 'stopped'
    && Date.now() - new Date(record.last_status_change ?? record.startedAt ?? 0).getTime() < SPAWN_GRACE_MS
}

/**
 * Map lane transcript rows onto the frozen mobile shape, WITHOUT ids (the
 * assembly stamps those once, over the whole list — see assembleLaneConversation).
 *
 * Content policy matches the chat-history branch (normalizeEntries) so the two
 * sources look the same to the client: entity refs resolve to their labels,
 * machine banners come off user turns, and the CLI's abort marker renders as a
 * card rather than a user bubble that misattributes an idle reap to the human.
 * What it does NOT do is clip or cap: the rows arrive from
 * buildSessionTranscript(…, { full: true }), so a long answer reaches the phone
 * whole, exactly as the chat-history branch delivers one.
 */
function laneTranscriptToApiV1(rows: ProjectedTranscriptMessage[]): Array<Omit<ApiV1Message, 'id'>> {
  const out: Array<Omit<ApiV1Message, 'id'>> = []
  // A progress line in another language than the user's Reply language shows translated, or is no row
  // (lib/reply-language-live.ts, core/sessions/step-translate.ts: one not translated yet is, for the next read).
  const script = liveHoldScript()
  const untranslated = offLanguageStepTexts(rows, script).filter((t) => translatedStep(t) === undefined)
  if (untranslated.length) void translateSteps(untranslated, 0).catch(() => {})
  for (const row of withoutOffLanguageStepRows(rows, script, translatedStep)) {
    const role = row.role === 'user' || row.role === ASIDE_ROLE ? row.role : 'assistant'
    const createdAt = row.timestamp
    const raw = row.text ?? ''
    // kind rows carry a tool name / a thinking excerpt, not prose — pass through.
    if (row.kind) {
      out.push({
        role, text: raw, ...(createdAt ? { createdAt } : {}),
        kind: row.kind,
        ...(row.detail ? { detail: row.detail } : {}),
        ...(row.inputPreview ? { inputPreview: row.inputPreview } : {}),
        ...(row.resultPreview ? { resultPreview: row.resultPreview } : {}),
        ...(row.thinkingText ? { thinkingText: row.thinkingText } : {}),
        // The lane read builds with `full: true` (which implies `rich`), so its
        // clipped rows carry the drawer's handle on the text they cut. Dropping it
        // here would leave the chat surface with excerpt-only drawers while the
        // session surface expanded — the two-surfaces-disagree shape this batch
        // exists to end.
        ...(row.detailRef ? { detailRef: row.detailRef } : {}),
        // The projection has carried `agent` since Task/Agent rows learned their
        // subagent label; this mapping dropped it, so the phone could never say
        // which agent a delegation belonged to even though it decodes the field.
        ...(row.agent ? { agent: row.agent } : {}),
        ...(row.isError ? { isError: true as const } : {}),
      })
      continue
    }
    // Claude Code's own error reply ("Claude Code: Prompt is too long") is no answer of the
    // model's: a card, the way this mapping draws the abort marker below (source 'cli-error').
    if (row.cliError && raw.trim()) {
      out.push({
        role: 'assistant', text: raw.trim(),
        ...(createdAt ? { createdAt } : {}), kind: 'notification', source: 'cli-error',
      })
      continue
    }
    // The CLI writes this marker on any AbortController fire (incl. idle reaps) —
    // a user bubble would misattribute it. Card, like the chat-history branch.
    if (role === 'user' && raw.trim() === '[Request interrupted by user]') {
      out.push({
        role: 'user', text: 'Turn interrupted',
        ...(createdAt ? { createdAt } : {}), kind: 'notification', source: 'interrupt',
      })
      continue
    }
    const text = stripEntityRefs(role === 'user' ? userTurnText(raw) : raw)
    if (!text) continue
    out.push({ role, text, ...(createdAt ? { createdAt } : {}), ...(role === 'user' && row.reactions ? { reactions: row.reactions } : {}) })
  }
  return out
}

/**
 * Stamp positional ids and guarantee every row carries `createdAt`.
 *
 * `createdAt` is NON-OPTIONAL in the iOS model (Models.swift `ChatMessage`), and
 * the response is decoded as one array — so a single row missing the key fails
 * the whole decode and the conversation renders EMPTY. A transcript row can
 * legitimately have no usable timestamp (a hand-written or truncated JSONL line),
 * so the value is carried forward from the previous row, falling back to the
 * assembly time. Never omitted.
 */
function stampApiV1Ids(rows: Array<Omit<ApiV1Message, 'id'>>, fallbackAt: string): ApiV1Message[] {
  let last = fallbackAt
  return rows.map((row, i) => {
    const createdAt = row.createdAt || last
    last = createdAt
    return { ...row, id: `m${i}`, createdAt }
  })
}

/**
 * The whole lane-bound conversation, oldest first, or null when this box cannot
 * answer (no lane session at all, or the read blew its budget) — in which case
 * the caller serves chat history as it always did.
 *
 * An EMPTY array is a real answer, not a fallback signal: a conversation whose
 * lane exists but has not spawned yet genuinely has nothing after its pre-lane
 * prefix, and returning null there would serve chat-history rows that the lane
 * will render again the moment it comes up (the duplicate-render bug).
 *
 * Assembly order and why it is append-only: see the block comment above.
 */
async function laneMessagesForConversation(
  agentId: string,
  conversationId: string,
  /** Filled with the chat-history entries this very assembly was built from. */
  snapshot?: { entries?: ChatEntry[] },
  /** `failed` is set when the lane exists but could not be read (an error, the budget):
   *  a null that is not "no lane" (the companion's copy keeps what it holds then). */
  out?: { failed?: boolean },
): Promise<ApiV1Message[] | null> {
  // A REPLICA has no registry of the primary's lane sessions (session records are
  // machine-local) and no way to reach the JSONL, so it must never try to answer
  // this question locally — it relays the whole read instead
  // (relayMessagesToPrimary). Structural guard, not just a caller convention: a
  // replica answering here would report "no lane" for every web-sent
  // conversation, which is exactly the empty-history bug.
  if (isFollower()) return null
  const bail = deadline(LANE_TRANSCRIPT_DEADLINE_MS)
  try {
    const { personalAiLaneKey } = await import('../../core/sessions/personal-ai-lane.js')
    const { listSessionsByLane } = await import('../../core/session-tracker.js')
    // Archived rows INCLUDED and oldest-first: a lane that lost its CLI
    // conversation is archived, and its turns are the older half of this chat.
    const records = await listSessionsByLane(personalAiLaneKey(agentId, conversationId))
    if (records.length === 0) return null
    const outcome = await Promise.race([
      assembleLaneConversation(agentId, conversationId, records, snapshot),
      bail.promise,
    ])
    if (outcome === 'timeout') {
      if (out) out.failed = true
      warnOncePerConversation('lane-timeout', agentId, conversationId, () => {
        log.web.warn('api-v1 messages: lane assembly timed out — serving chat history', {
          agentId, conversationId, lanes: records.length, budgetMs: LANE_TRANSCRIPT_DEADLINE_MS,
        })
      })
      return null
    }
    return outcome
  } catch (err) {
    if (out) out.failed = true
    warnOncePerConversation('lane-unavailable', agentId, conversationId, () => {
      log.web.warn('api-v1 messages: lane transcript unavailable — serving chat history', {
        agentId, conversationId, error: err instanceof Error ? err.message : String(err),
      })
    })
    return null
  } finally {
    bail.cancel()
  }
}

/**
 * The part of a chat that came before one of its lane sessions: the older lane
 * segments and the chat history ahead of them, in the phone's own assembly. A
 * session panel shows only its session's transcript, so a chat promoted to an ask
 * whose main session is a later one (an old phone chat, a lane re-minted after
 * an archive) opened on the Mac with its whole history missing.
 *
 * null = not a chat lane session, or a replica (it cannot say). 'degraded' = this
 * box could not answer in time: the client asks again rather than keep nothing
 * (live: the first read of a cold chat took the whole 5 s budget, the next 1 s).
 */
async function chatEarlierThanSession(
  sessionId: string,
): Promise<{ agentId: string; conversationId: string; messages: ApiV1Message[] } | 'degraded' | null> {
  if (isFollower()) return null
  const { getSessionByClaudeId, listSessionsByLane } = await import('../../core/session-tracker.js')
  const { parseLaneKey } = await import('../../core/sessions/personal-ai-lane.js')
  const record = await getSessionByClaudeId(sessionId)
  const chat = parseLaneKey(record?.lane)
  const at = Date.parse(record?.startedAt ?? '')
  if (!record || !chat || !Number.isFinite(at)) return null
  const bail = deadline(LANE_TRANSCRIPT_DEADLINE_MS)
  try {
    // The session's own first rows, read alongside the rest and awaited only
    // when no older segment follows the prefix. A warm session that never ran a
    // turn may have no transcript at all: then there is nothing to repeat.
    const head: Promise<Array<Omit<ApiV1Message, 'id'>>> = isPreSpawnSession(record)
      ? Promise.resolve([])
      : import('../../core/session-projection.js')
        .then(({ buildSessionTranscript }) => buildSessionTranscript(sessionId, { full: true }))
        .then((t) => laneTranscriptToApiV1(t.messages), () => [])
    const assemble = async (): Promise<ApiV1Message[]> => {
      const records = await listSessionsByLane(record.lane!)
      // Cleared before this session started: nothing earlier survives.
      if (!afterLastClear(records).records.some((r) => r.claudeSessionId === sessionId)) return []
      return assembleLaneConversation(chat.agentId, chat.conversationId, records, undefined, { at, head })
    }
    const outcome = await Promise.race([assemble(), bail.promise])
    if (outcome === 'timeout') return 'degraded'
    return { ...chat, messages: outcome }
  } catch (err) {
    log.web.warn('api-v1 chat-earlier: could not assemble the earlier part of the chat', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    })
    return 'degraded'
  } finally {
    bail.cancel()
  }
}

/**
 * Rows of `entries` inside (`floor`, `cutoff`) — the conversation's pre-lane prefix.
 * `floor` is the "Clear conversation" boundary (0 when the chat was never cleared).
 */
function chatHistoryPrefix(
  entries: ChatEntry[],
  cutoff: number,
  floor: number,
): Array<Omit<ApiV1Message, 'id'>> {
  return normalizeEntries(entries)
    .filter((m) => {
      const at = m.createdAt ? Date.parse(m.createdAt) : NaN
      if (!Number.isFinite(at)) {
        // No parseable timestamp = legacy row with nothing to place it by. Keep it
        // as pre-lane (dropping it loses real conversation, and every writer since
        // the store's v2 shape stamps a timestamp, so this is the migration tail)
        // — UNLESS the chat was cleared, in which case an unplaceable row cannot
        // be shown to have survived the clear, and "forget this" wins over "show
        // everything".
        return floor === 0
      }
      return at > floor && at < cutoff
    })
    .map(({ id: _id, ...rest }) => rest)
}

/** True when two rows are the same message seen through two writers. */
function sameRow(a: Omit<ApiV1Message, 'id'>, b: Omit<ApiV1Message, 'id'>): boolean {
  // Timestamps deliberately ignored: the two copies are minted seconds apart by
  // different writers, which is the whole reason a time-based cut cannot see them.
  // `kind` rows (tool/thinking) exist only in the transcript, so they can never be
  // half of a duplicate pair.
  if (a.kind || b.kind) return false
  return a.role === b.role && a.text.trim() === b.text.trim()
}

/**
 * Drop the prefix rows that the first lane segment repeats verbatim at its head.
 *
 * Why this exists: the eager `chatHistory.addUserMessage` on both lane senders
 * (api-v1.ts:1521, chat.ts:894) runs BEFORE createSessionRecord stamps the lane's
 * startedAt, so the first user message of every lane conversation lands on the
 * pre-lane side of the cutoff — and the CLI, spawned WITH that same text, writes
 * it as the first row of its transcript. Result before this: the opening message
 * of every lane conversation rendered twice, on the phone and in the console.
 *
 * Matched on (role, trimmed text), longest run first, so a genuine multi-row
 * overlap collapses too; in production the run is exactly one row.
 */
function dropLeadingOverlap(
  prefix: Array<Omit<ApiV1Message, 'id'>>,
  laneRows: Array<Omit<ApiV1Message, 'id'>>,
): Array<Omit<ApiV1Message, 'id'>> {
  for (let m = Math.min(prefix.length, laneRows.length); m > 0; m--) {
    const tail = prefix.slice(-m)
    if (tail.every((row, i) => sameRow(row, laneRows[i]))) return prefix.slice(0, prefix.length - m)
  }
  return prefix
}

/**
 * "Clear conversation" wipes chat-history and archives the lane with
 * `archive_reason: 'chat_cleared'` — but never touches the CLI's JSONL, so a
 * reader that takes every lane record serves the cleared transcript straight back.
 * Everything at or before the NEWEST cleared record is dropped here.
 *
 * Only this one reason is honoured, and that is deliberate:
 *  - `chat_cleared` (personal-ai-lane.archiveLaneForConversation, both clear
 *    routes) is the user saying "forget this". Drop it.
 *  - `remote_conversation_lost` (claude-code-session.ts) is a `--resume` that
 *    failed and re-minted the lane. Those turns really happened and the user never
 *    asked to lose them — this is exactly the history the old single-lane read was
 *    dropping, so it MUST stay included.
 *  - every other reason on a lane record ('retry', a rewind's message, a manual
 *    session_archive) means "this session continues elsewhere", not "forget it".
 * deleteConversation is not a hazard of this kind: it removes the conversation
 * file and its index row, so there is no id left to open.
 */
const LANE_CLEARED_REASON = 'chat_cleared'

interface LaneSegmentRecord {
  claudeSessionId: string
  startedAt: string
  lastActiveAt?: string
  archived?: boolean
  archive_reason?: string
}

function afterLastClear(records: LaneSegmentRecord[]): { records: LaneSegmentRecord[]; floor: number } {
  let cut = -1
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i].archive_reason === LANE_CLEARED_REASON) { cut = i; break }
  }
  if (cut < 0) return { records, floor: 0 }
  // The archive stamps NO timestamp of its own (updateSessionRecord writes only
  // archived/archive_reason), so the clear's instant is not recorded anywhere. The
  // latest instant the dropped records can vouch for is the best available floor,
  // and it is sound in the normal case because `chatHistory.clear` empties the
  // store synchronously before the archive — a row after this floor can only be
  // post-clear content.
  let floor = 0
  for (const dropped of records.slice(0, cut + 1)) {
    for (const stamp of [dropped.startedAt, dropped.lastActiveAt]) {
      const at = stamp ? Date.parse(stamp) : NaN
      if (Number.isFinite(at) && at > floor) floor = at
    }
  }
  return { records: records.slice(cut + 1), floor }
}

/**
 * Where an assembly stops: everything BEFORE one session of the lane (the part of
 * the chat a session panel on that session cannot show, chatEarlierThanSession).
 * `head` is that session's own first rows, which the prefix must not repeat: a read
 * started up front and awaited only when no older segment follows the prefix.
 */
interface AssemblyUntil {
  at: number
  head: Promise<Array<Omit<ApiV1Message, 'id'>>>
}

/** The assembly itself (see the block comment). Ordered, append-only, renumbered once. */
async function assembleLaneConversation(
  agentId: string,
  conversationId: string,
  allRecords: LaneSegmentRecord[],
  snapshot?: { entries?: ChatEntry[] },
  until?: AssemblyUntil,
): Promise<ApiV1Message[]> {
  const { buildSessionTranscript } = await import('../../core/session-projection.js')

  // Anything the user cleared is gone, JSONL or not (see afterLastClear).
  const { records, floor } = afterLastClear(allRecords)

  // ── Lane segments first, oldest session first ──
  // Read before the prefix because WHERE the prefix ends is decided by where lane
  // content actually begins (see the cutoff note below), not by which records exist.
  const laneRows: Array<Omit<ApiV1Message, 'id'>> = []
  let cutoff = until ? until.at : Number.POSITIVE_INFINITY
  for (const record of records) {
    if (until && !(Date.parse(record.startedAt) < until.at)) continue
    // Same short-circuit GET /sessions/:id/transcript takes, for the same reason:
    // the phone polls this route, and a scan for a JSONL that cannot exist yet
    // costs a daemon round trip per poll.
    if (isPreSpawnSession(record as Parameters<typeof isPreSpawnSession>[0])) continue
    try {
      // full: no 100-row tail and no text clipping — this consumer pages to the
      // conversation's start and must not lose the tail of a long answer.
      const transcript = await buildSessionTranscript(record.claudeSessionId, { full: true })
      const mapped = laneTranscriptToApiV1(transcript.messages)
      if (mapped.length === 0) continue
      // The record's creation time is strictly before any row its CLI can write,
      // so it is the safe cut. If it is unreadable, fall back to this segment's
      // own earliest row — derived from the same bytes, so it cannot drift.
      let at = Date.parse(record.startedAt)
      if (!Number.isFinite(at)) {
        at = Math.min(...mapped.map((m) => (m.createdAt ? Date.parse(m.createdAt) : NaN))
          .filter((n) => Number.isFinite(n)))
      }
      if (Number.isFinite(at) && at < cutoff) cutoff = at
      laneRows.push(...mapped)
    } catch (err) {
      // One unreadable segment (purged JSONL, host unreachable) must not blank the
      // rest of the conversation. It leaves a HOLE, which shifts the ids after it
      // — unavoidable, and far better than serving nothing.
      warnOncePerConversation('lane-segment', agentId, conversationId, () => {
        log.web.warn('api-v1 messages: a lane segment could not be read — serving the rest', {
          agentId, conversationId, sessionId: record.claudeSessionId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
  }

  // ── Then the prefix: chat history from BEFORE lane content begins ──
  // The cutoff is the start of the first lane session that actually CONTRIBUTED
  // rows, not merely the first record that exists. Two cases it has to get right,
  // and both are about not losing real conversation:
  //  - a lane minted seconds ago whose CLI has not written a transcript yet: no
  //    lane content exists, so nothing can be duplicated, so the phone's own
  //    chat-history copies ARE the conversation (cutoff stays +∞);
  //  - an archived segment whose JSONL is gone: its era's chat-history copies fill
  //    part of the hole instead of being cut away with it.
  // A cutoff of +∞ is NOT "throw the assembly away and serve chat history" — that
  // switch discarded a non-empty assembly's ids on the strength of one failed read.
  // Here there is simply no lane content, and one rule ("history before lane
  // content, then lane content") produces both answers.
  const { messages: entries } = await chatHistory.getDisplayEntries(
    1, Number.MAX_SAFE_INTEGER, agentId, conversationId, NO_ARCHIVE,
  )
  if (snapshot) snapshot.entries = entries
  // …minus the rows the first segment repeats verbatim (the eager user message).
  // With no older segment, the segment that follows the prefix is the one the
  // assembly stops at.
  const next = laneRows.length > 0 || !until ? laneRows : await until.head
  const rows = dropLeadingOverlap(chatHistoryPrefix(entries, cutoff, floor), next)
  // Turns the cloud companion answered while this box was unreachable are rows
  // of THIS conversation that no lane transcript will ever contain (the Mac lane
  // only receives them as a stripped catch-up banner on its next turn). Past the
  // cutoff the prefix drops them, so they are slotted into the lane rows by time.
  // Adoption inserts rows mid-list at most once per turn, the same id-shift class
  // as residual R1 above.
  const adopted = adoptedCloudRows(entries, cutoff, floor)
    .filter((row) => !until || Date.parse(row.createdAt ?? '') < until.at)
  // A copy the prefix still shows stands for itself (its row carries the id).
  const shown = new Set(rows.map((row) => row.messageId).filter((id): id is string => !!id))
  rows.push(...mergeRowsByTime(stampLaneMessageIds(laneRows, entries, floor, shown), adopted))
  return stampApiV1Ids(rows, new Date().toISOString())
}

/** How far a lane row's time may sit BEFORE its compat copy's and still be that
 *  message: the two are stamped by different writers, and a lane on another host
 *  stamps with that host's clock. */
const LANE_ID_CLOCK_SLACK_MS = 2 * 60_000

/**
 * Put each phone message's `messageId` on the lane row that IS that message.
 *
 * A lane row comes from the CLI's own transcript, which knows nothing of the id.
 * The id is on the message's compat copy in chat history (runApiV1Turn writes it
 * before the CLI is handed the text, so the copy is older than the row). Each copy
 * that carries an id takes the FIRST user row of the same words, not taken by
 * another copy, that is no older than the copy; only when there is none, the last
 * such row inside the clock slack before it (a lane on a host whose clock runs
 * behind). Lane rows are in delivery order, so an identical earlier message is not
 * taken, and two copies of the same words take one row each. A copy with no row
 * yet (the CLI has not written it) names nothing, and the client keeps its own
 * copy until it does. Whatever row a copy takes, the server HAS that message: the
 * worst a wrong pick can do is let the client's copy give way to an identical row.
 * Exported for tests.
 */
export function stampLaneMessageIds(
  laneRows: Array<Omit<ApiV1Message, 'id'>>,
  entries: ChatEntry[],
  floor = 0,
  /** Ids a row outside the lane rows already carries (the pre-lane prefix). */
  shown: ReadonlySet<string> = new Set(),
): Array<Omit<ApiV1Message, 'id'>> {
  const copies = entries.filter((e) => e.role === 'user' && e.tag === 'ai' && e.messageId
    && !shown.has(e.messageId) && Date.parse(e.timestamp) > floor)
  if (copies.length === 0) return laneRows
  const out = laneRows.map((row) => ({ ...row }))
  const taken = new Set<number>()
  for (const copy of copies) {
    const words = normalizeEntries([copy])[0]?.text?.trim()
    const at = Date.parse(copy.timestamp)
    if (!words || !Number.isFinite(at)) continue
    const same = (row: Omit<ApiV1Message, 'id'>, i: number): boolean =>
      !taken.has(i) && row.role === 'user' && !row.kind && row.text.trim() === words
    let idx = out.findIndex((row, i) => same(row, i) && Date.parse(row.createdAt ?? '') >= at)
    if (idx === -1) {
      for (let i = out.length - 1; i >= 0; i--) {
        const rowAt = Date.parse(out[i].createdAt ?? '')
        if (same(out[i], i) && rowAt < at && rowAt >= at - LANE_ID_CLOCK_SLACK_MS) { idx = i; break }
      }
    }
    if (idx === -1) continue
    taken.add(idx)
    out[idx].messageId = copy.messageId
  }
  return out
}

/** Adopted cloud-companion rows at or after the lane cutoff (see the assembly). */
function adoptedCloudRows(
  entries: ChatEntry[],
  cutoff: number,
  floor: number,
): Array<Omit<ApiV1Message, 'id'>> {
  if (!Number.isFinite(cutoff)) return [] // no lane content: the prefix holds them all
  const adopted = entries.filter((e) => {
    if (!chatHistory.isAdoptedCloudEntry(e)) return false
    const at = Date.parse(e.timestamp)
    return Number.isFinite(at) && at >= cutoff && at > floor
  })
  return normalizeEntries(adopted).map(({ id: _id, ...rest }) => rest)
}

// ── The REPLICA's half: relay the whole read to the primary ──
//
// The phone is paired to the cloud companion, so "serve chat history locally"
// meant every web-sent conversation opened empty THERE too — the box the user's
// phone actually talks to. This is the same box-level control action shape the
// push registry and the human inbox use (`server.*`, host '__local__',
// sessionId '__server__', see core/push/relay.ts): the primary answers with the
// SAME handler code its own route runs, already paged, and this box hands the
// body back untouched. Deliberately NOT a lane-aware bridge lookup — a replica
// cannot resolve a lane session's host at all (the projection excludes lane
// records), so the only honest owner of the answer is the primary.
//
// Nothing is persisted here: this is a read, and the primary stays the single
// writer for a relayed conversation.

/**
 * Relay budget. It must exceed the primary's OWN transcript bound
 * (LANE_TRANSCRIPT_DEADLINE_MS) or this timer wins the race and the phone gets
 * chat history for a conversation whose lane the primary was about to read
 * successfully — the inner deadline is the one that should degrade, not this one.
 */
const MESSAGES_RELAY_TIMEOUT_MS = LANE_TRANSCRIPT_DEADLINE_MS + 3_000

/**
 * One page of this conversation's messages as the PRIMARY sees it, or null when
 * this box has to answer for itself (bridge down/timeout, a primary that predates
 * the action, a malformed reply, or a conversation the primary has never heard of
 * — a phone-created one that has not been relayed yet, whose history really is
 * local here).
 */
async function relayMessagesToPrimary(
  agentId: string,
  conversationId: string,
  limit: number,
  before: string | undefined,
  /** turnIds this box banked for the conversation (cloud-chat-outbox.ts). The
   *  primary answers which of them it has adopted already. */
  pendingTurnIds: string[] = [],
): Promise<{ messages: ApiV1Message[]; adoptedTurnIds: string[] } | null> {
  const { callPrimaryControl } = await import('./v1-control-relay.js')
  const outcome = await callPrimaryControl(
    'server.chat.messages',
    '__server__',
    {
      agentId, conversationId, limit,
      ...(before !== undefined ? { before } : {}),
      ...(pendingTurnIds.length > 0 ? { pendingTurnIds } : {}),
    },
    MESSAGES_RELAY_TIMEOUT_MS,
  )
  if (!outcome.ok) {
    // git-sync mirrors the conversation files here, so the local read is a real
    // (if possibly stale, and empty for a lane conversation) answer — better than
    // an error on the surface the phone opens first. When it turns out to be empty
    // for a conversation the index says has messages, the route answers 503
    // instead of a false empty (see the handler).
    warnOncePerConversation('relay-failed', agentId, conversationId, () => {
      log.web.warn('api-v1 messages: relay to the primary failed — serving this box\'s chat history', {
        agentId, conversationId, failureKind: outcome.failure.kind, reason: outcome.failure.message,
      })
    })
    return null
  }
  const result = outcome.result
  if (!Array.isArray(result.messages)) {
    warnOncePerConversation('relay-malformed', agentId, conversationId, () => {
      log.web.warn('api-v1 messages: malformed relay reply — serving this box\'s chat history', {
        agentId, conversationId,
      })
    })
    return null
  }
  if (result.known === false) {
    // The primary has no lane AND no index row for this conversation, so its
    // empty answer describes nothing. Local history is the real one.
    warnOncePerConversation('relay-unknown-conv', agentId, conversationId, () => {
      log.web.info('api-v1 messages: the primary does not know this conversation — serving local chat history', {
        agentId, conversationId,
      })
    })
    return null
  }
  // Absent on a primary that predates the field: then it cannot have adopted
  // anything either (it does not know `server.chat.adopt`), so empty is exact.
  const adoptedTurnIds = Array.isArray(result.adoptedTurnIds)
    ? result.adoptedTurnIds.filter((id): id is string => typeof id === 'string')
    : []
  return { messages: result.messages as ApiV1Message[], adoptedTurnIds }
}

/**
 * PRIMARY side of `server.chat.messages` — the same read the local route does,
 * paged, plus the two facts the replica needs to decide whether this answer is
 * meaningful: which source it came from, and whether this box knows the
 * conversation at all.
 *
 * Both ids are validated with the ROUTE's own patterns: the relay must not accept
 * inputs the direct route would refuse (same rule as `server.search` in
 * session-controls.ts). A rejected id answers `known: false`, which sends the
 * replica back to its own history rather than reporting an empty conversation.
 */
export async function handlePrimaryChatMessagesRelay(
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const agentId = typeof params.agentId === 'string' && params.agentId ? params.agentId : DEFAULT_AGENT_ID
  const conversationId = typeof params.conversationId === 'string' ? params.conversationId : ''
  const limit = Math.max(1, Math.min(200, Number(params.limit) || 50))
  const before = typeof params.before === 'string' ? params.before : undefined
  if (!AGENT_ID_RE.test(agentId) || !/^conv-[A-Za-z0-9-]+$/.test(conversationId)) {
    return { messages: [], source: 'chat-history', known: false }
  }
  // Which of the replica's banked cloud turns this box already holds, so the
  // replica shows each exactly once (additive; only read when it asked).
  // Answered from the SAME entries the page is built from, never a separate
  // read: an adoption committing between two reads would put a turn in the page
  // but not in this list, and the replica would then show it twice.
  const pending = Array.isArray(params.pendingTurnIds)
    ? [...new Set(params.pendingTurnIds.filter((id): id is string => typeof id === 'string'))].slice(0, 200)
    : []
  const adoptedIn = (entries: ChatEntry[] | undefined): { adoptedTurnIds?: string[] } => {
    if (pending.length === 0) return {}
    const present = new Set((entries ?? []).map((e) => e.turnId).filter((id): id is string => !!id))
    return { adoptedTurnIds: pending.filter((id) => present.has(id)) }
  }
  const snapshot: { entries?: ChatEntry[] } = {}
  const laneMessages = await laneMessagesForConversation(agentId, conversationId, snapshot)
  if (laneMessages) {
    return {
      messages: pageApiV1Messages(laneMessages, limit, before, conversationId),
      source: 'lane', known: true, ...adoptedIn(snapshot.entries),
    }
  }
  const known = (await listConversations(agentId)).some((c) => c.id === conversationId)
  if (!known) {
    // No page to contradict: a plain read is exact here.
    const adopted = pending.length > 0
      ? { adoptedTurnIds: await chatHistory.listAdoptedTurnIds(agentId, conversationId, pending) }
      : {}
    return { messages: [], source: 'chat-history', known: false, ...adopted }
  }
  const { messages: entries } = await chatHistory.getDisplayEntries(
    1, Number.MAX_SAFE_INTEGER, agentId, conversationId, NO_ARCHIVE,
  )
  return {
    messages: pageApiV1Messages(normalizeEntries(entries), limit, before, conversationId),
    source: 'chat-history',
    known: true,
    ...adoptedIn(entries),
  }
}

/**
 * PRIMARY: one conversation's whole message list as the phone reads it (the list
 * `server.chat.messages` pages, ids m0 and up), for the cloud companion's copy of it
 * (core/replication/kinds/conversation-bodies.ts), with the turn ids of the cloud
 * turns this box adopted into it (the companion shows a turn it answered until its
 * copy names it). Null when this box cannot say now (the lane exists but its read
 * failed or ran out of time): the copy keeps what it holds.
 */
export async function conversationMessagesForCopy(
  agentId: string,
  conversationId: string,
): Promise<{ messages: ApiV1Message[]; adoptedTurnIds: string[]; summary?: { summary: string; summaryAt?: string } } | null> {
  const adoptedIn = (entries: ChatEntry[] | undefined): string[] => [...new Set((entries ?? [])
    .filter((e) => chatHistory.isAdoptedCloudEntry(e) && !!e.turnId).map((e) => e.turnId as string))]
  // 4d: the compaction summary the companion's chat lane seeds with (chat-history.ts
  // collectSeedTurns), with the newest turn time it covers: those rows are left out there.
  const summaryOf = async (entries: ChatEntry[] | undefined): Promise<{ summary?: { summary: string; summaryAt?: string } }> => {
    const summary = await chatHistory.getCompactionSummary(agentId, conversationId).catch(() => null)
    if (typeof summary !== 'string' || !summary.trim()) return {}
    let summaryAt = ''
    for (const e of entries ?? []) if (e.compacted && typeof e.timestamp === 'string' && e.timestamp > summaryAt) summaryAt = e.timestamp
    return { summary: { summary, ...(summaryAt ? { summaryAt } : {}) } }
  }
  const snapshot: { entries?: ChatEntry[] } = {}
  const lane: { failed?: boolean } = {}
  const laneMessages = await laneMessagesForConversation(agentId, conversationId, snapshot, lane)
  if (lane.failed) return null
  if (laneMessages) return { messages: laneMessages, adoptedTurnIds: adoptedIn(snapshot.entries), ...(await summaryOf(snapshot.entries)) }
  const { messages: entries } = await chatHistory.getDisplayEntries(1, Number.MAX_SAFE_INTEGER, agentId, conversationId, NO_ARCHIVE)
  return { messages: normalizeEntries(entries), adoptedTurnIds: adoptedIn(entries), ...(await summaryOf(entries)) }
}

// GET /api/v1/conversations/:id/messages?limit=50&before=<cursor>&agentId=
apiV1Router.get('/conversations/:id/messages', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const agentId = requestAgentId(req)
    if (!agentId || !(await consoleAgentExists(agentId))) {
      sendError(res, 404, 'not_found', `Agent not found: ${req.query.agentId}`)
      return
    }
    const conversationId = paramStr(req.params.id)
    // A chat's messages turned off for this replica (with or without its list): this box's
    // list is not the Mac's, so a chat it lacks is not "not found" (kinds/gate.ts).
    const gate = await import('../../core/replication/kinds/gate.js')
    const bodiesOff = gate.keepsCopies('conversation-bodies') && await gate.copyKindOff('conversation-bodies')
    if (!bodiesOff && !(await conversationExists(agentId, conversationId))) {
      sendError(res, 404, 'not_found', `Conversation not found: ${conversationId}`)
      return
    }
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50))
    const before = typeof req.query.before === 'string' ? req.query.before : undefined
    // Turns this companion answered itself that the primary may not hold yet (its
    // outbox, its journal's `chat-turn` records, the ones acked but not in the copy
    // yet: companion-chat-turns.ts). They exist nowhere else until adopted, so every
    // read on this box merges them, once each.
    const banked = CLOUD_MODE
      ? await (await import('../../core/companion-chat-turns.js')).companionBankedTurns({ agentId, conversationId })
      : []
    if (CLOUD_MODE) {
      // The reply is ALREADY a page — do not re-page it here; the cursor space
      // belongs to the primary, which is the box that read the source.
      const relayed = await relayMessagesToPrimary(
        agentId, conversationId, limit, before, banked.map((e) => e.turnId),
      )
      if (relayed) {
        const adopted = new Set(relayed.adoptedTurnIds)
        const unadopted = banked.filter((e) => !adopted.has(e.turnId))
        // Only a TAIL page: banked turns are the newest thing the phone did, and
        // merging them into an older page too would show them twice.
        res.json(before || unadopted.length === 0
          ? relayed.messages
          : mergeCloudRowsIntoRelayedPage(relayed.messages, cloudTurnRows(unadopted)))
        return
      }
      // The Mac's copy of this conversation, once held (stage 3e, companion-conversations.ts):
      // its own rows and ids, the lane's turns included, which git's chat history lacks.
      const copied = await (await import('../../core/companion-conversations.js')).copiedConversation(agentId, conversationId)
      const beforeIdx = before ? Number(before.replace(/^m/, '')) : NaN
      // An older page the copy holds whole (a short one would tell the phone there is no more).
      if (copied && (!before || !Number.isFinite(beforeIdx) || copied.start === 0 || beforeIdx - limit >= copied.start)) {
        const { COPY_AS_OF_HEADER } = await import('../../core/replication/kinds/gate.js')
        res.setHeader(COPY_AS_OF_HEADER, String(copied.asOf))
        const page = pageApiV1Messages(copied.messages as unknown as ApiV1Message[], limit, before, conversationId, copied.start)
        const unadopted = banked.filter((e) => !copied.adoptedTurnIds.has(e.turnId))
        res.json(before || unadopted.length === 0 ? page : mergeCloudRowsIntoRelayedPage(page, cloudTurnRows(unadopted)))
        return
      }
      if (copied) {
        // Older than the copy holds: only the Mac has those rows, and git's ids are not its.
        sendError(res, 503, 'primary_unreachable', 'Your primary box is unreachable, so the older part of this conversation could not be loaded yet', { retry: true })
        return
      }
      // No copy of this conversation (stage 4d): git's chat history is never read here,
      // since git sync stops writing this box. A chat with no message on the Mac (one made
      // here) is this box's own turns; any other needs the Mac. A 200 that left the Mac's
      // turns out would make the phone REPLACE its rows with it (ChatStore.loadMessages);
      // on the 503 it keeps what it has and retries.
      const meta = (await listConversations(agentId)).find((c) => c.id === conversationId)
      // Not one this box made, and the Mac's messages are not kept here: the Mac's alone.
      if (bodiesOff && !meta) throw new NeedsLeaderError('not_kept_here', 'This chat is kept only on your Mac.')
      if ((meta?.messageCount ?? 0) > 0) {
        sendError(res, 503, 'primary_unreachable',
          before ? 'Your primary box is unreachable, so the older part of this conversation could not be loaded yet' : 'Your primary box is unreachable, so this conversation could not be loaded yet',
          { retry: true })
        return
      }
      // Only a tail page: nothing older than this box's own turns exists.
      res.json(before ? [] : pageApiV1Messages(stampApiV1Ids(cloudTurnRows(banked), new Date().toISOString()), limit, undefined, conversationId))
      return
    } else {
      // A lane-bound conversation's transcript belongs to its CLI sessions, so its
      // chat-history file is empty by design — read the lane, not [].
      const laneMessages = await laneMessagesForConversation(agentId, conversationId)
      if (laneMessages) {
        res.json(pageApiV1Messages(laneMessages, limit, before, conversationId))
        return
      }
    }
    const { messages: entries } = await chatHistory.getDisplayEntries(
      1, Number.MAX_SAFE_INTEGER, agentId, conversationId, NO_ARCHIVE,
    )
    res.json(pageApiV1Messages(normalizeEntries(entries), limit, before, conversationId))
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/sessions/:id/chat-earlier[?tail=N]
// What the chat this lane session belongs to said before the session started, in
// the phone's message shape. A degraded answer is an empty list marked
// `degraded`, never an error: the panel shows the session alone and asks again.
// `tail` (1..200): only the last N text rows (tool, thinking and notice rows left
// out), with `more: true` when older rows were left out; a reader of the latest
// words (the browser extension's ask rows) takes 4 rows of a chat that may hold
// hundreds. Without it the answer is the whole part, as before.
apiV1Router.get('/sessions/:id/chat-earlier', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tail = chatEarlierTail(req.query.tail)
    const earlier = await chatEarlierThanSession(paramStr(req.params.id))
    if (earlier === 'degraded') { res.json({ messages: [], degraded: true }); return }
    if (!earlier || tail === null) { res.json(earlier ?? { messages: [] }); return }
    res.json({ ...earlier, ...tailTextRows(earlier.messages, tail) })
  } catch (err) {
    next(err)
  }
})

/** `?tail=` as a row count (1..200), or null when absent or not a number. */
export function chatEarlierTail(raw: unknown): number | null {
  const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 200) : null
}

/** The last `n` text rows (no `kind`) of `rows`, and whether older rows were left out. Pure. */
export function tailTextRows<T extends { kind?: string }>(rows: readonly T[], n: number): { messages: T[]; more: boolean } {
  const text = rows.filter((m) => !m.kind)
  return { messages: text.slice(-n), more: text.length > n }
}

// ─── SSE stream: per-conversation ring buffer + replay ────────────────────
// Machinery lives in ../sse-channels.ts (shared with session streams). The
// conversation channel resets its replay window on 'message-start' (a new
// turn); seq stays monotonic across turns.

/** The two frames that END a turn: after either one the client treats it as over. */
const TURN_TERMINAL_EVENTS = new Set(['message-end', 'error'])

function emitSse(conversationId: string, event: string, data: unknown): void {
  // Release the turn BEFORE its terminal frame goes out, never after. iOS reacts to
  // `message-end` by refetching GET /messages, and the release used to happen in the
  // POST handler's `.finally()`, i.e. after the frame: the refetch that the frame
  // triggered still saw `inFlight` rows for a turn the client had just been told was
  // finished. The `.finally()` release stays as the backstop for a turn that dies
  // without emitting one.
  //
  // A terminal frame that NAMES a turn releases only that turn. A stalled turn's
  // late `message-end` (lane-turn-late.ts) can arrive while a later turn is already
  // running here, and an unconditional delete would unlock that later turn: a
  // third POST would then join it instead of answering 409.
  if (TURN_TERMINAL_EVENTS.has(event)) {
    const named = (data as { turnId?: unknown } | null)?.turnId
    if (typeof named !== 'string' || activeTurns.get(conversationId) === named) activeTurns.delete(conversationId)
  }
  emitChannelSse(conversationId, event, data, { reset: event === 'message-start' })
  // Primary box only, and only while a CLOUD-RELAYED turn is armed on this
  // conversation (one Map lookup otherwise): mirror the frame down the bridge
  // so the phone attached to the replica sees the same live stream a phone
  // attached here does. See routes/chat-turn-relay.ts.
  mirrorRelayedChatFrame(conversationId, event, data)
}

/** Close all live SSE connections (server shutdown / tests). */
export function closeApiV1Streams(): void {
  closeAllSseChannels()
}

// ── No recovery emitter lives here, deliberately ──
// A turn recovered from disk (core/sessions/lane-orphan-recovery.ts) must NEVER
// be announced with this channel's terminal frames. `emitSse` passes every frame
// to mirrorRelayedChatFrame, which used to re-stamp it with whichever turnId was
// armed, so a `message-end` carrying an OLD answer settled the LIVE relayed turn
// on the replica (it now drops a frame naming an unarmed turn instead). And
// iOS's `message-end` handler ignores turnId altogether and
// finalizes whatever is streaming. The recovery path emits an advisory bus event
// instead (RECOVERED_TURN_EVENT); clients read the adopted message from the
// store like any other history. Do not add an SSE emit back here.

// GET /api/v1/conversations/:id/stream?agentId=
apiV1Router.get('/conversations/:id/stream', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const agentId = requestAgentId(req)
    if (!agentId || !(await consoleAgentExists(agentId))) {
      sendError(res, 404, 'not_found', `Agent not found: ${req.query.agentId}`)
      return
    }
    const conversationId = paramStr(req.params.id)
    if (!(await conversationExists(agentId, conversationId))) {
      sendError(res, 404, 'not_found', `Conversation not found: ${conversationId}`)
      return
    }
    attachSse(conversationId, req, res)
  } catch (err) {
    next(err)
  }
})

// ─── POST message → agent turn (shared queue with WS chat) ────────────────

/** REST-initiated turns currently running or queued, keyed by conversation. */
const activeTurns = new Map<string, string>()
/** The client's id for the message each of those turns answers (stampInFlight's
 *  boundary). Read only while its turnId is the conversation's active one, so an
 *  entry a finished turn left behind means nothing; one per conversation. */
const activeTurnMessageIds = new Map<string, { turnId: string; messageId: string }>()

/** Register a REST-initiated turn, with the client's id for its message when it has one. */
function noteActiveTurn(conversationId: string, turnId: string, messageId: string | undefined): void {
  activeTurns.set(conversationId, turnId)
  if (messageId) activeTurnMessageIds.set(conversationId, { turnId, messageId })
  else activeTurnMessageIds.delete(conversationId)
}

// ── Image attachments (additive) ──
// Frozen-contract note: `images` is optional. Absent → identical to today.
// Mirrors the WS chat pipeline (chat.ts): every entry is checked here
// (images.ts checkImagePayloads, at most 5) so we can decide "empty text is OK
// because an image is present" before doing the disk I/O, and so a picture that
// cannot go refuses the turn with a 400 instead of being left out of it.

/**
 * One turn's image attachments as they travel through the engine router.
 *
 * `savedImages`/`imageContentBlocks` are the on-disk + model-facing forms the
 * turn path consumes. `images` keeps the ORIGINAL request payloads, which only
 * the cloud relay needs: the primary has to receive bytes to stage, and a
 * replica-local file path is meaningless there. On a replica the two saved
 * fields start EMPTY and are filled in only if the turn falls back locally.
 */
interface TurnImageData {
  savedImages: Array<{ filePath: string; filename: string; mediaType: string }>
  imageContentBlocks: unknown[] | null
  images?: ImagePayload[]
}

/**
 * Replace base64 image blocks in a user message with lightweight path-based
 * blocks for persistence. Mirror of the private helper in chat.ts (that file
 * is off-limits to this change) — only the first user message carries images.
 */
function replaceImagesWithPaths(
  msgs: MessageParam[],
  savedImages: Array<{ filePath: string; filename: string; mediaType: string }>,
): MessageParam[] {
  if (savedImages.length === 0) return msgs
  return msgs.map((msg) => {
    const { role, content } = msg as { role: string; content: unknown }
    if (role !== 'user' || !Array.isArray(content)) return msg
    if (!(content as Array<{ type: string }>).some((b) => b.type === 'image')) return msg
    let imageIdx = 0
    const newContent = (content as Array<Record<string, unknown>>).map((block) => {
      if (block.type === 'image' && imageIdx < savedImages.length) {
        const saved = savedImages[imageIdx++]
        return { type: 'image', path: saved.filePath, media_type: saved.mediaType }
      }
      return block
    })
    return { role, content: newContent } as unknown as MessageParam
  })
}

apiV1Router.post('/conversations/:id/messages', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const agentId = requestAgentId(req)
    if (!agentId || !(await consoleAgentExists(agentId))) {
      sendError(res, 404, 'not_found', `Agent not found: ${req.body?.agentId}`)
      return
    }
    const conversationId = paramStr(req.params.id)
    if (!(await conversationExists(agentId, conversationId))) {
      sendError(res, 404, 'not_found', `Conversation not found: ${conversationId}`)
      return
    }
    // Additive: `images` allows an otherwise-empty text turn. Old clients that
    // send no images keep the exact 400-on-empty-text behavior.
    let images: ImagePayload[]
    try {
      images = checkImagePayloads(req.body?.images)
    } catch (err) {
      if (!isImageAttachError(err)) throw err
      sendError(res, err.status, err.code, err.message)
      return
    }
    const rawText = req.body?.text
    const { frameStartText, framingCallerOf } = await import('../../core/sessions/send-frame.js')
    const { startRouteSource } = await import('../../core/sessions/send-sent-by.js')
    const callerSid = req.get('x-walnut-caller-sid')?.trim() || undefined
    const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
    const caller = callerSid ? await getSessionByClaudeId(callerSid).catch(() => null) : null
    const text = frameStartText(typeof rawText === 'string' ? rawText : '', {
      source: startRouteSource('api-v1', req), callerSid,
      ...(caller ? { caller: await framingCallerOf(caller) } : {}),
    })
    if (text.trim().length === 0 && images.length === 0) {
      sendError(res, 400, 'bad_request', 'text (non-empty string) is required')
      return
    }
    // A repeat of a message this box already took (the client's `messageId`, the
    // same on every attempt): its first 202 again, and no second turn. Ahead of the
    // 409 below, because the repeat usually arrives while that very turn runs, and a
    // 409 would tell the client its message was not taken (chat-send-once.ts).
    // A repeat of a claim still in the air waits for it, within one budget for the
    // whole POST (REPEAT_WAIT_MS). The last read is SYNCHRONOUS with the claim
    // below (no await in between on this path), so two repeats freed by one
    // outcome can never both take the id.
    const messageId = chatMessageIdOf(req.body)
    const repeatDeadline = Date.now() + REPEAT_WAIT_MS
    // Decided now, while the request is open: the turn runs after the 202, and a session's, a script's,
    // an automated browser's or a test run's message stays an agent's there (send-sent-by.ts routeSource).
    const source = (await import('../../core/sessions/send-sent-by.js')).routeSource(PERSON_TURN_SOURCE, req)
    /** The turnId of an unsure relay of this message, which this POST relays again. */
    let unsureTurnId: string | undefined
    if (messageId) {
      let step = repeatStep(res, agentId, conversationId, messageId)
      while (step.kind === 'wait') {
        if (!(await claimSettles(step.outcome, repeatDeadline))) {
          answerRepeatStillWaiting(res, agentId, conversationId, messageId)
          return
        }
        step = repeatStep(res, agentId, conversationId, messageId)
      }
      if (step.kind === 'answered') return
      unsureTurnId = step.unsureTurnId
    }
    if (activeTurns.has(conversationId)) {
      // A client that asks to send into the running turn (api-v1-join.ts). Every
      // other request, and one the turn cannot take now, gets the 409 it always got.
      const running = activeTurns.get(conversationId)
      // Only the person's message, into only a turn he started (openJoin).
      if (req.body?.join === true && source === PERSON_TURN_SOURCE && images.length === 0 && messageId && running
        && await answerJoin(res, agentId, conversationId, running, text, messageId)) return
      sendError(res, 409, 'turn_active', 'A turn is already active on this conversation')
      return
    }

    // Save + compress images OUTSIDE the queue (disk I/O) — same as chat.ts, so
    // the per-agent queue isn't held during uploads.
    //
    // A CLOUD REPLICA saves NOTHING here: the turn is about to be relayed, and
    // the primary is the single owner of both the bytes and the history for a
    // relayed turn (a file on this box also means nothing over there). A relay it
    // cannot use ends the turn with an error, so there is nothing to save later.
    let imageData: TurnImageData | undefined
    if (images.length > 0) {
      imageData = { savedImages: [], imageContentBlocks: null, images }
      if (!CLOUD_MODE) {
        const processed = await processAndSaveImages(images)
        if (processed) imageData = { ...processed, images }
      }
      // The save awaited: a repeat of this message, or another message, may have
      // taken the conversation meanwhile. Checked again, then the id is claimed
      // with no await in between, so two POSTs of one message never both start a
      // turn (and a save that throws has claimed nothing).
      if (messageId) {
        let step = repeatStep(res, agentId, conversationId, messageId)
        while (step.kind === 'wait') {
          if (!(await claimSettles(step.outcome, repeatDeadline))) {
            answerRepeatStillWaiting(res, agentId, conversationId, messageId)
            return
          }
          step = repeatStep(res, agentId, conversationId, messageId)
        }
        if (step.kind === 'answered') return
        unsureTurnId = step.unsureTurnId
      }
      if (activeTurns.has(conversationId)) {
        sendError(res, 409, 'turn_active', 'A turn is already active on this conversation')
        return
      }
    }

    // A retry of an unsure relay goes out again under that relay's turnId, so the
    // primary's own turnId dedupe catches it too (an older primary has only that).
    const turnId = unsureTurnId ?? crypto.randomUUID()
    // On this box's own engine the turn starts now, so the id is remembered now. A
    // relayed turn has started only once the primary accepted it (or the companion
    // answers it itself); until then the id is only claimed, and a relay that fails
    // or is refused gives it back, or keeps it unsure (runApiV1TurnRouted).
    const claim = messageId ? claimChatSend(agentId, conversationId, messageId, turnId) : undefined
    if (!CLOUD_MODE) claim?.started()
    noteActiveTurn(conversationId, turnId, messageId)
    log.web.info('api-v1 message accepted', {
      conversationId, turnId, agentId, messageLength: text.length, imageCount: images.length,
      ...(messageId ? { messageId } : {}),
      ...(unsureTurnId ? { retryOfUnsureRelay: true } : {}),
    })

    // Additive SSE event: if another turn currently holds the agent queue
    // (possibly a long one on a DIFFERENT conversation), this turn will wait.
    // Without a signal the client sees dead air between 202 and message-start
    // and reads it as a freeze. `queued` is fired only when a wait is certain.
    const qs = getQueueStatus(agentId)
    if (qs.active > 0 || qs.queued > 0) {
      emitSse(conversationId, 'queued', { turnId, position: qs.queued + 1 })
    }

    // How this POST is answered. Normally at once: 202, and the turn's fate rides
    // the SSE stream. A retry of an UNSURE relay instead waits for the primary's
    // answer to it (inside what is left of REPEAT_WAIT_MS), because only that
    // answer says whether the message is a duplicate there, and a client told
    // `duplicate: true` settles at once instead of waiting for frames that may
    // never come. Whoever decides first owns the answer (`decided`).
    let decided = false
    let deliverStart: (answer: TurnStartAnswer) => void = () => {}
    const startAnswer = new Promise<TurnStartAnswer>((resolve) => { deliverStart = resolve })
    const reportStart = (answer: TurnStartAnswer): boolean => {
      if (decided) return false
      decided = true
      deliverStart(answer)
      return true
    }
    const waitForStart = CLOUD_MODE && unsureTurnId !== undefined

    // Fire the turn through the SAME per-agent queue the WS chat uses — one
    // serialization path. The 202 returns immediately; progress streams on SSE.
    // On a CLOUD REPLICA the turn is relayed to the primary, which is the only
    // box that can run it — see routes/chat-turn-relay.ts.
    if (!waitForStart) decided = true
    void runApiV1TurnRouted(agentId, conversationId, text, turnId, imageData, claim, {
      messageId, retryOfUnsure: unsureTurnId !== undefined, reportStart, source,
    })
      .catch((err) => {
        log.web.error('api-v1 turn failed', {
          conversationId, turnId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
      .finally(() => {
        // A turn that ended without ever starting (a throw before the relay
        // answered) gives its id back; after started() or unsure() the claim
        // ignores it.
        giveBack(conversationId, turnId, claim)
        reportStart({ kind: 'unreachable', message: PRIMARY_UNREACHABLE_FALLBACK })
      })

    if (!waitForStart) {
      res.status(202).json({ turnId })
      return
    }
    const left = Math.max(0, repeatDeadline - Date.now())
    const first = await Promise.race([
      startAnswer,
      new Promise<null>((resolve) => { setTimeout(() => resolve(null), left).unref?.() }),
    ])
    if (first === null && !decided) {
      // The primary has not answered in time: the 202 goes now, as for a first
      // POST, and the outcome rides the SSE stream (runApiV1TurnRouted).
      decided = true
      res.status(202).json({ turnId })
      return
    }
    answerStart(res, first ?? await startAnswer)
  } catch (err) {
    next(err)
  }
})

/** Primary: a replica relays a message for the conversation's running turn, which
 *  may be a relayed turn or one a client started here (chat-join-relay.ts). */
export function offerJoinToRunningTurn(
  agentId: string, conversationId: string, text: string, messageId: string,
): JoinOffer | null {
  const turnId = activeTurns.get(conversationId)
  return turnId ? offerJoin(agentId, conversationId, turnId, text, messageId) : null
}

/** What became of a turn's start, for a POST that waits for it (a retry of an
 *  unsure relay). */
type TurnStartAnswer =
  | { kind: 'started'; turnId: string; duplicate: boolean }
  | { kind: 'turn_active'; message: string }
  | { kind: 'unreachable'; message: string }

const PRIMARY_UNREACHABLE_FALLBACK = 'Your primary box could not be reached, so this message was not sent yet'

function answerStart(res: Response, answer: TurnStartAnswer): void {
  if (answer.kind === 'started') {
    res.status(202).json({ turnId: answer.turnId, ...(answer.duplicate ? { duplicate: true } : {}) })
  } else if (answer.kind === 'turn_active') {
    sendError(res, 409, 'turn_active', answer.message)
  } else {
    sendError(res, 503, 'primary_unreachable', answer.message, { retry: true })
  }
}

/**
 * Turn router for one accepted REST turn.
 *
 * On the PRIMARY this is just runApiV1Turn. On a CLOUD REPLICA the turn is handed
 * to the primary, which owns the conversation's lane and its history. When the
 * relay PROVES the turn never reached the primary and this companion is an
 * execution host, the companion answers it on its own lane instead
 * (routes/cloud-chat-fallback.ts) and banks it in a non-git outbox for the
 * primary to adopt later. Any other relay failure ends the turn with the SSE
 * `error` frame the phone already unlocks its composer on, and nothing is
 * written here (the replica never writes the conversation file).
 *
 * IMAGE turns relay too, but their bytes take a different lane: the ORIGINAL
 * base64 payloads (not this box's saved paths, which mean nothing over there)
 * are staged on the primary via the daemon's narrow `image.save`, and only the
 * returned host paths ride the control RPC — base64 in a 45s RPC is the
 * oversized-frame failure mode that closes the shared bridge socket. An image
 * that will not stage takes the whole turn down the same unreachable path: a
 * "what is this?" answered without the picture would be confidently wrong.
 */
async function runApiV1TurnRouted(
  agentId: string,
  conversationId: string,
  text: string,
  turnId: string,
  imageData: TurnImageData | undefined,
  /** The message id's claim (chat-send-once.ts): `started` once the turn runs
   *  somewhere, `dropped` on every path where it provably never did, `unsure`
   *  where the primary may have it. */
  claim: ClaimedChatSend | undefined,
  send: {
    /** The client's id for the message: it rides the relay to the primary. */
    messageId?: string
    /** This POST relays again a message whose last relay may have reached the
     *  primary: the companion must not answer it itself, and a failure keeps the
     *  id unsure. */
    retryOfUnsure: boolean
    /** Hand the start's outcome to a POST still waiting to answer. True when it
     *  took it (the POST answers by it, so no SSE error is sent as well). */
    reportStart: (answer: TurnStartAnswer) => boolean
    /** The send source the route decided (`api-v1` for the person: send-sent-by.ts routeSource). */
    source: string
  },
): Promise<void> {
  if (!CLOUD_MODE) {
    await runApiV1Turn(agentId, conversationId, text, turnId, imageData, send.messageId, send.source)
    return
  }
  const report = (answer: TurnStartAnswer): boolean => send.reportStart(answer)

  const outcome = await relayChatTurnToPrimary(
    agentId, conversationId, text, turnId, imageData?.images ?? [], send.messageId,
    send.source !== PERSON_TURN_SOURCE,
  )

  if (outcome.kind === 'accepted') {
    // Under the primary's turnId when it already had the message: a repeat here
    // is then answered with the turn the primary runs (or ran).
    claim?.started(outcome.turnId)
    const answered = report({ kind: 'started', turnId: outcome.turnId, duplicate: outcome.duplicate })
    if (outcome.duplicate && !outcome.running && !answered) {
      // The client was told 202 for a turn the primary had already finished: no
      // frame is coming for it, so the turn ends here, and the client reads the
      // conversation for its answer (a `message-end` with no text).
      emitSse(conversationId, 'message-end', { turnId })
    }
    // The primary owns this turn end to end: it runs the engine, persists the
    // user message AND the answer, and streams every frame back down the bridge
    // (handleBridgeChatTurnFrame fans them out on this conversation's channel).
    // This box persists NOTHING — two writers would double every message once
    // git-sync converged. Awaiting `settled` keeps the POST handler's 409 guard
    // held for the turn's real duration, exactly as the local path does.
    await outcome.settled
    return
  }

  if (outcome.kind === 'turn_active') {
    log.web.warn('api-v1 turn rejected — the primary already has a turn on this conversation', {
      conversationId, turnId, agentId,
    })
    // The message never ran: its retry must (the order gate r6, HIGH-3). A primary
    // that had it would have answered `duplicate`, not this. Given back, with the
    // conversation, before the error frame, so a retry the frame prompts (or one
    // already waiting on this claim) finds both free.
    giveBack(conversationId, turnId, claim)
    if (!report({ kind: 'turn_active', message: outcome.message })) {
      emitSse(conversationId, 'error', { message: outcome.message })
    }
    return
  }

  // Unavailable. The companion may answer only a turn that provably never
  // reached the primary; see cloud-chat-fallback.ts for the full rule. A retry of
  // an unsure relay never qualifies, whatever this relay did: the one before it
  // may have reached the primary.
  const provablyUnsent = outcome.provablyUnsent && !send.retryOfUnsure
  const { decideCloudFallback, runCloudFallbackTurn } = await import('./cloud-chat-fallback.js')
  const decision = await decideCloudFallback({
    provablyUnsent,
    hasImages: (imageData?.images?.length ?? 0) > 0,
  })
  if (decision.kind === 'run') {
    log.web.warn('api-v1 turn: the primary provably did not receive it, answering on the cloud companion', {
      conversationId, turnId, agentId, reason: outcome.reason,
    })
    claim?.started()
    report({ kind: 'started', turnId, duplicate: false })
    await runCloudFallbackTurn({
      agentId, conversationId, text, turnId, cwd: decision.cwd, sentAs: send.source,
      emit: (event, data) => emitSse(conversationId, event, data),
    })
    return
  }
  log.web.warn('api-v1 turn refused — the replica cannot reach the primary', {
    conversationId, turnId, agentId, reason: outcome.reason, fallback: decision.reason,
    provablyUnsent,
  })
  if (provablyUnsent) {
    // Same as turn_active: nothing ran, so the retry after this error must.
    giveBack(conversationId, turnId, claim)
  } else {
    // The primary may be running it (no accept came back, the bridge died after
    // the send): the id stays, unsure, so the retry is relayed again under the
    // same turnId and messageId and the primary answers it once (send-once gate
    // r1, MEDIUM-1).
    keepUnsure(conversationId, turnId, claim)
  }
  if (!report({ kind: 'unreachable', message: decision.message })) {
    emitSse(conversationId, 'error', { message: decision.message })
  }
}

/** A turn that will not run: free the conversation, then the message id. In that
 *  order, because a repeat waiting on the claim goes on at once and would read a
 *  conversation still held as busy (a 409 for a message nothing runs). */
function giveBack(conversationId: string, turnId: string, claim?: ClaimedChatSend): void {
  if (activeTurns.get(conversationId) === turnId) activeTurns.delete(conversationId)
  claim?.dropped()
}

/** A relay that may have reached the primary: free the conversation (nothing runs
 *  HERE), and keep the message id with its turnId for the retry. Same order as
 *  giveBack, for the same reason. */
function keepUnsure(conversationId: string, turnId: string, claim?: ClaimedChatSend): void {
  if (activeTurns.get(conversationId) === turnId) activeTurns.delete(conversationId)
  claim?.unsure()
}

/**
 * How long a POST may wait on this box before it is answered: a repeat waiting for
 * a claimed send's relay, and a retry of an unsure relay waiting for the primary's
 * answer to it. 20 s, because the phone gives a request 30 s
 * (`timeoutIntervalForRequest` in ios-native/Walnut/API/WalnutAPI.swift) and the
 * answer still has to get back over a mobile link: past that point the phone has
 * given up, shows the message as not sent, and the answer goes to a closed socket
 * (send-once gate r1, LOW-2). A repeat still waiting then is told the
 * conversation is busy, which is the truth; a retry still waiting gets its 202 and
 * the outcome rides the SSE stream, as a first POST's does.
 */
const REPEAT_WAIT_MS = 20_000

type RepeatStep =
  | { kind: 'answered' }
  | { kind: 'wait'; outcome: Promise<ChatSendOutcome> }
  | { kind: 'go'; unsureTurnId?: string }

/**
 * One SYNCHRONOUS look at what this box knows of a repeat (chat-send-once.ts): a
 * send whose turn started gets its first 202 again with `duplicate: true` (and
 * this POST is answered); a send still being relayed is waited for (`wait`, the
 * caller looks again once it settles, so a second repeat waits on the claim the
 * first one makes next, send-once gate r1 LOW-1); none, or one given back, lets
 * this POST go on as the message's next attempt, and an unsure one names the
 * turnId to relay it again under.
 */
function repeatStep(res: Response, agentId: string, conversationId: string, messageId: string): RepeatStep {
  const prior = priorChatSend(agentId, conversationId, messageId)
  if (!prior) return { kind: 'go' }
  if (prior.state === 'claimed') return { kind: 'wait', outcome: prior.outcome }
  if (prior.state === 'unsure') return { kind: 'go', unsureTurnId: prior.turnId }
  log.web.info('api-v1 message repeat answered once', {
    conversationId, turnId: prior.turnId, agentId, messageId,
    active: activeTurns.get(conversationId) === prior.turnId,
  })
  // A message that went into a running turn says so again (api-v1-join.ts).
  res.status(202).json({ turnId: prior.turnId, duplicate: true, ...joinedReceiptOf(agentId, conversationId, messageId) })
  return { kind: 'answered' }
}

/** Wait for a claim to settle until `deadline`. False: it is still open then. */
async function claimSettles(outcome: Promise<ChatSendOutcome>, deadline: number): Promise<boolean> {
  const left = deadline - Date.now()
  if (left <= 0) return false
  const waited = await Promise.race([
    outcome,
    new Promise<'waiting'>((resolve) => { setTimeout(() => resolve('waiting'), left).unref?.() }),
  ])
  return waited !== 'waiting'
}

function answerRepeatStillWaiting(res: Response, agentId: string, conversationId: string, messageId: string): void {
  log.web.info('api-v1 message repeat while its relay is still unanswered', { conversationId, agentId, messageId })
  sendError(res, 409, 'turn_active', 'A turn is already active on this conversation')
}

/**
 * Entry point for a chat turn RELAYED here from a cloud replica (the primary
 * side of routes/chat-turn-relay.ts). Deliberately the ordinary turn path: this
 * box owns the lane session, persistence, and the SSE contract, so there is no
 * second turn implementation to keep in sync.
 */
export async function runRelayedApiV1Turn(
  agentId: string,
  conversationId: string,
  text: string,
  turnId: string,
  /** Images the replica staged on this box, already adopted into THIS box's
   *  image store by the relay (adoptRelayedImagePaths). Same shape a local
   *  attachment produces, so the turn path needs no relay-specific branch. */
  imageData: {
    savedImages: Array<{ filePath: string; filename: string; mediaType: string }>
    imageContentBlocks: unknown[] | null
  } | undefined,
  /** The client's id for the message, carried by the relay (chat-send-once.ts). */
  messageId: string | undefined,
  /** Who sent it, as the replica judged its request (chat-turn-relay.ts). */
  source: string,
): Promise<void> {
  // Register in `activeTurns` like the local POST path does. chat-turn-relay.ts
  // keeps its OWN map (`primaryTurns`) for its duplicate/turn_active gates, and
  // that map is invisible to the read side: without this line a replica-initiated
  // turn ran on this box with nothing marking its rows in flight, which is the one
  // topology where the phone reads its rows THROUGH this box. Released in the
  // `finally` below, plus early by the terminal frame (see emitSse).
  noteActiveTurn(conversationId, turnId, messageId)
  try {
    await runApiV1Turn(agentId, conversationId, text, turnId, imageData, messageId, source)
  } finally {
    if (activeTurns.get(conversationId) === turnId) activeTurns.delete(conversationId)
  }
}

/**
 * Persist + publish a failed turn: the disk entry, the SSE `error` the mobile
 * client unlocks its composer on, and the two WS broadcasts the web console
 * needs (live error card + agent:error). One helper so the prelude catch and the
 * lane turn below cannot drift into two different failure shapes.
 */
async function persistAndEmitTurnError(
  agentId: string,
  conversationId: string,
  errMsg: string,
  /** The user's own text, when the caller knows the turn may have died BEFORE
   *  the eager persist. See `rescueUserMessage`. */
  rescue?: { text: string; turnId: string; messageId?: string },
): Promise<void> {
  if (rescue) await rescueUserMessage(agentId, conversationId, rescue.text, rescue.turnId, rescue.messageId)
  await chatHistory.addAIMessages(
    [{ role: 'assistant', content: [{ type: 'text', text: `[Error: ${errMsg}]` }] }] as MessageParam[],
    { source: 'agent-error', agentId, conversationId },
  ).catch(() => { /* best-effort */ })
  emitSse(conversationId, 'error', { message: errMsg })
  // Mirror the WS path: push the error entry live, not disk-only (see chat.ts).
  broadcastEvent(EventNames.CHAT_HISTORY_UPDATED, {
    entry: {
      role: 'assistant',
      content: `[Error: ${errMsg}]`,
      source: 'agent-error',
      notification: true,
      timestamp: new Date().toISOString(),
    },
    agentId,
    conversationId,
  })
  broadcastEvent(EventNames.AGENT_ERROR, { error: errMsg, agentId, conversationId })
}

/**
 * The error ROW only, for a turn whose terminal SSE frame already went out (a
 * stall notice): a second `error` frame could land on the phone's NEXT turn.
 */
async function persistTurnErrorRow(agentId: string, conversationId: string, errMsg: string): Promise<void> {
  await chatHistory.addAIMessages(
    [{ role: 'assistant', content: [{ type: 'text', text: `[Error: ${errMsg}]` }] }] as MessageParam[],
    { source: 'agent-error', agentId, conversationId },
  ).catch(() => { /* best-effort */ })
  broadcastEvent(EventNames.CHAT_HISTORY_UPDATED, {
    entry: {
      role: 'assistant', content: `[Error: ${errMsg}]`, source: 'agent-error',
      notification: true, timestamp: new Date().toISOString(),
    },
    agentId,
    conversationId,
  })
}

/**
 * Write the user's message if the turn died before the eager persist did.
 *
 * A turn normally persists the user message early precisely so it survives a
 * mid-turn crash. But everything between "the turn was accepted" and that
 * persist — engine resolution, the console-agent profile load, the history read
 * — can still throw, and then the message is gone: the conversation file is left
 * with `entries: []` while the phone shows the bubble it typed and an error
 * under it. Refreshing makes the bubble vanish, so the user's words are lost
 * with no way to retry them (observed 2026-08-27 23:03 on a relayed turn: the
 * conversation file carried 134 bytes and an empty `entries` array).
 *
 * Idempotent by turnId: the ordinary path already wrote this message, so a
 * second copy would double it. Best-effort — an error handler must never throw.
 */
async function rescueUserMessage(
  agentId: string,
  conversationId: string,
  text: string,
  turnId: string,
  messageId?: string,
): Promise<void> {
  try {
    // `onlyIfTurnAbsent` does the check INSIDE chat-history's write lock — a
    // read here followed by a write would race the ordinary persist and could
    // double the message (see chat-history.addUserMessage).
    await chatHistory.addUserMessage(text, {
      displayText: text, turnId, agentId, conversationId, onlyIfTurnAbsent: true,
      ...(messageId ? { messageId } : {}),
    })
  } catch (err) {
    // The store itself is what refused the write — which is also one of the
    // things that can crash a prelude (a corrupt conversation file makes the
    // history read throw, and then the rescue's own write throws the same way).
    // Say so with the text INCLUDED, so the words exist in the log even when
    // they cannot exist on disk. A log line is a poor place for a user's message
    // and still better than nowhere.
    log.web.error('api-v1: could not rescue the user message of a failed turn', {
      conversationId, turnId, agentId,
      error: err instanceof Error ? err.message : String(err),
      lostText: text,
    })
  }
}

/**
 * Run one REST turn on the conversation's Personal AI lane and keep the frozen
 * SSE contract.
 *
 * Why this exists at all, when chat.ts's lane turn is fire-and-forget: the web
 * client subscribes to the LANE SESSION's own stream, so the RPC there can return
 * the moment the message is delivered. The mobile client has exactly one channel —
 * this conversation's SSE — and unlocks its composer on `message-end`. So a lane
 * turn fired from mobile has to be AWAITED and translated back onto that channel:
 *
 *   - `session:text-delta` for the lane session → SSE `text-delta`. This is what
 *     feeds the client's inactivity watchdog and paints the live bubble during a
 *     multi-minute turn; the SSE channel's own 25s comment ping is transport-level
 *     only and carries no event.
 *   - `session:tool-use` → SSE `tool`, `session:tool-result` → SSE `tool-result`,
 *     `session:thinking-delta` → SSE `thinking`. Relaying only text is what made a
 *     lane turn look like a blinking "Thinking…" with no tool ever named: the
 *     client's activity line is driven by these frames and it had none, so a
 *     five-minute turn of real work was indistinguishable from a hang.
 *   - turn answer → SSE `message-end` + a normal assistant entry on disk.
 *   - dead CLI / failed send / stall with the CLI gone → SSE `error` + the
 *     failure persisted on disk.
 *   - stall with the CLI still running → SSE `error` (the notice, with
 *     `laneStillRunning`) but NO row; the late answer is filed under this turn
 *     when it lands, then SSE `message-late` + `message-end` for this turn.
 */
async function runApiV1LaneTurn(
  agentId: string,
  conversationId: string,
  message: string,
  turnId: string,
  source: string,
): Promise<void> {
  const { runLaneTurn } = await import('../../core/sessions/lane-turn.js')
  const { subscribeLaneTurnFrames } = await import('./lane-turn-sse.js')

  // Live relay (routes/lane-turn-sse.ts, shared with the cloud companion's own
  // fallback turn so both emit the same frames under the same rules). Subscribed
  // BEFORE the lane resolves; the onSessionId hook binds it, so no delta of this
  // turn can slip through the gap.
  let laneSessionId: string | null = null
  const relay = subscribeLaneTurnFrames(
    `api-v1-lane-relay-${turnId}`,
    (event, data) => emitSse(conversationId, event, data),
  )
  /** The chat-history copies of the messages sent into this turn (api-v1-join.ts). */
  const joinedRows: Promise<unknown>[] = []

  try {
    const turn = await runLaneTurn(agentId, conversationId, message, {
      source,
      onSessionId: (sid) => { laneSessionId = sid; relay.setSessionId(sid) },
      // The lane is still busy with an earlier turn that stalled: this one waits
      // for it (lane-turn-gate.ts). Say so, or the wait reads as a hang.
      onQueued: () => emitSse(conversationId, 'queued', { turnId, position: 1 }),
      onJoinable: (joiner) => {
        if (laneSessionId) openJoin({ agentId, conversationId, turnId, laneSessionId, joiner, rows: joinedRows, source })
      },
    })
    closeJoin(conversationId, turnId)
    const { sessionId, resultText } = turn
    // A message sent into the turn has its row before the answer that covers it.
    await Promise.allSettled(joinedRows)

    // The turn is over: hand the client the reasoning tail BEFORE any terminal
    // frame, then stop relaying.
    relay.settle()

    if (resultText === null) {
      // runLaneTurn degrades instead of rejecting (a dead CLI, a stalled stream,
      // a failed send). The client must be told or its composer stays locked.
      const { LANE_STALL_NOTICE, laneFailureMessage, followLateAnswer } = await import('./lane-turn-late.js')
      if (turn.laneStillRunning && turn.lateResult) {
        // Stalled but the CLI still runs: SHOW the notice, persist nothing, and
        // file the late answer under THIS turn when it lands (lane-turn-late.ts).
        log.web.warn('api-v1 lane turn stalled with the lane still running', { conversationId, turnId, agentId, sessionId })
        // `laneStillRunning` tells a cloud replica relaying this turn that the
        // notice is not the end of it: it keeps listening for the late frames
        // (chat-turn-relay.ts, lateWatch). Clients ignore the extra fields.
        emitSse(conversationId, 'error', { message: LANE_STALL_NOTICE, turnId, laneStillRunning: true })
        broadcastEvent(EventNames.AGENT_ERROR, { error: LANE_STALL_NOTICE, agentId, conversationId })
        const lateDone = followLateAnswer({
          agentId, conversationId, turnId, laneSessionId: sessionId, late: turn.lateResult,
          emitSse: (event, data) => {
            emitSse(conversationId, event, data)
            // The late `message-end` ends THIS turn, and an app that predates
            // `message-late` cannot tell it from the end of the turn it is
            // streaming now. If a later turn is live here, announce it again so it
            // does not look finished until its own frames arrive.
            if (event !== 'message-end') return
            const current = activeTurns.get(conversationId)
            if (current && current !== turnId) emitSse(conversationId, 'message-start', { turnId: current })
          },
          onGiveUp: (errMsg) => persistTurnErrorRow(agentId, conversationId, errMsg),
        })
        // A relayed turn's mirror is disarmed when this function returns; keep a
        // path open for this turn's late frames until the late watch ends.
        armLateMirror(conversationId, turnId, lateDone)
        return
      }
      const errMsg = laneFailureMessage(turn.failure)
      // A message that never reached the CLI is the delivery path failing (error);
      // a stall on a turn the CLI did receive is a warning. The session key lets
      // the lane's next clean turn retire the card. undefined = not known.
      const delivered = turn.failure === 'stalled' ? !turn.undelivered
        : turn.failure === 'send-failed' || turn.failure === 'busy' ? false : undefined
      const failMeta = {
        conversationId, turnId, agentId, sessionId, failure: turn.failure, delivered,
        ...(sessionId ? { recoveryKey: `session:${sessionId}` } : {}),
      }
      if (delivered === true) log.web.warn('api-v1 lane turn failed', failMeta)
      else log.web.error('api-v1 lane turn failed', failMeta)
      await persistAndEmitTurnError(agentId, conversationId, errMsg)
      return
    }

    // Persist the answer as an ORDINARY assistant message. Deliberate duplication
    // with the lane session's own transcript: mobile has no session-stream
    // surface, so GET /messages is the only place the phone can read the answer
    // back after a reload.
    await chatHistory.addAIMessages(
      [{ role: 'assistant', content: [{ type: 'text', text: resultText }] }] as MessageParam[],
      // Stamp WHICH lane answered. The catch-up detector reads this to tell a turn
      // this lane never saw from one of its own, and it is the only provenance
      // that survives on disk.
      {
        agentId,
        conversationId,
        ...(laneSessionId ? { engine: chatHistory.laneEngineLabel(laneSessionId) } : {}),
      },
    )

    // Strip entity refs so the frame's text matches GET /messages byte-wise.
    // A client that dedups its provisional bubble against canonical rows
    // breaks when the two texts differ (2026-08-23: an SSE ring replay after
    // reconnect re-materialized the previous reply as a permanent duplicate).
    emitSse(conversationId, 'message-end', { turnId, fullText: stripEntityRefs(resultText) })
    // source:'session' marks a lane turn: the context inspector must not refetch
    // per-turn stats the lane never fed.
    broadcastEvent(EventNames.AGENT_RESPONSE, { text: resultText, agentId, conversationId, source: 'session' })
    log.web.info('api-v1 lane turn completed', {
      conversationId, turnId, agentId, sessionId, resultLength: resultText.length,
    })
  } catch (err) {
    closeJoin(conversationId, turnId)
    // getOrCreateLaneSession can still throw (no config, record write failure) —
    // without this the client would only learn of it from its own watchdog.
    relay.settle()
    const errMsg = err instanceof Error ? err.message : String(err)
    log.web.error('api-v1 lane turn error', { conversationId, turnId, agentId, error: errMsg })
    await persistAndEmitTurnError(agentId, conversationId, errMsg)
  } finally {
    closeJoin(conversationId, turnId)
    relay.dispose()
  }
}

/**
 * Run one REST-initiated turn. Mirrors the canonical WS chat flow
 * (src/web/routes/chat.ts) minus web-only extras: enqueue → eager-persist user
 * msg → deliver into the conversation's lane session → persist the answer.
 * Emits SSE events AND the same WS broadcast events, so the web UI mirrors
 * turns fired from mobile.
 */
async function runApiV1Turn(
  agentId: string,
  conversationId: string,
  text: string,
  turnId: string,
  imageData: {
    savedImages: Array<{ filePath: string; filename: string; mediaType: string }>
    imageContentBlocks: unknown[] | null
  } | undefined,
  /** The client's id for the message: written on its row, so the client can tell
   *  its own message apart from an identical one (GET .../messages `messageId`). */
  messageId: string | undefined,
  /** Who sent it, as the route decided (`api-v1` for a person). */
  source: string,
): Promise<void> {
  await enqueueAgentTurn(agentId, 'api-v1', async () => {
    let userContent: string | unknown[]
    let savedImages: Array<{ filePath: string; filename: string; mediaType: string }>
    // Everything from here to `message-start` is the PRELUDE, and it needs its own
    // catch. It used to have none, so a throw in any of it — a lazy import, the
    // image rewrite, the eager persist itself — escaped the queue callback
    // entirely: the error handler never ran, and the user's message was simply
    // GONE (the conversation file left at `entries: []`) while the phone showed
    // its own bubble plus an error it could not retry. Observed 2026-08-27 23:03
    // on a relayed turn.
    try {
    // Build the user content: images (if any) become base64 content blocks
    // followed by a text block prefixed with the <attached-images> annotation.
    // Persist the path-based form so chat-history.json stays small (base64 →
    // { type:'image', path } refs).
    savedImages = imageData?.savedImages ?? []
    const imageContentBlocks = imageData?.imageContentBlocks ?? null
    userContent = text
    if (imageContentBlocks) {
      const blocks = [...imageContentBlocks]
      blocks.push({ type: 'text', text: buildImageAnnotation(savedImages) + text })
      userContent = blocks
    }

    // Eager persist: the user message survives crashes mid-turn.
    const userContentForPersist: string | unknown[] = savedImages.length > 0 && Array.isArray(userContent)
      ? (replaceImagesWithPaths(
          [{ role: 'user', content: userContent } as MessageParam],
          savedImages,
        )[0] as { content: unknown[] }).content
      : userContent
    await chatHistory.addUserMessage(userContentForPersist, {
      displayText: text,
      turnId,
      agentId,
      conversationId,
      ...(messageId ? { messageId } : {}),
    })
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      log.web.error('api-v1 turn failed before it started', {
        conversationId, turnId, agentId, error: errMsg,
        ...(err instanceof Error && err.stack ? { stack: err.stack } : {}),
      })
      // `rescue` writes the user's text, since the persist above is exactly what
      // may not have run. `message-start` was never emitted, so the client sees
      // one terminal `error` frame — enough to unlock its composer.
      await persistAndEmitTurnError(agentId, conversationId, errMsg, { text, turnId, messageId })
      return
    }

    emitSse(conversationId, 'message-start', { turnId })

    // The turn runs in the conversation's lane session. EVERY console agent rides
    // it (per-agent persona via consoleAgentProfile — see
    // personal-ai-lane.resolveLane), mirroring chat.ts. The POST handler's
    // `activeTurns` entry is released in its `.finally()`, i.e. when the promise
    // this callback belongs to settles: awaiting the lane turn here means the 409
    // guard covers it for its whole duration, with no second bookkeeping path to
    // keep in sync.
    //
    // The CLI takes plain text on stdin, not content blocks — images ride as
    // readable file paths (the shape session chat uses), never base64.
    const { readsAsPerson, frameAsWalnut } = await import('../../core/sessions/send-frame.js')
    const annotated = savedImages.length > 0 ? buildSessionImageContext(savedImages) + text : text
    const sessionMessage = !readsAsPerson(text) && readsAsPerson(annotated)
      ? frameAsWalnut(annotated, 'forwarded-message') : annotated
    await runApiV1LaneTurn(agentId, conversationId, sessionMessage, turnId, source)
  })
}

// ─── Tasks ─────────────────────────────────────────────────────────────────

// Real ISO-8601 only: YYYY-MM-DD or a full datetime. Bare Date.parse is
// too lax — it accepts junk like '12345' (parsed as a year) AND silently
// rolls calendar-invalid dates over ('2030-02-30' → Mar 2). Regex gates
// the shape; the round-trip check catches rollover: parse the date part
// as UTC and require the re-serialized day to match. Shared by POST /tasks
// and PATCH /tasks/:id.
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/
function isValidIsoDate(s: string): boolean {
  if (!ISO_DATE_RE.test(s) || Number.isNaN(Date.parse(s))) return false
  // Round-trip the DATE PART in UTC (a date-only string parses as UTC
  // midnight; for datetimes the calendar day must survive re-serialization
  // of its own date component regardless of the time/offset suffix).
  const datePart = s.slice(0, 10)
  return new Date(`${datePart}T00:00:00Z`).toISOString().slice(0, 10) === datePart
}

// The calendar date pair (start_date/end_date) shares ONE gate across POST and
// PATCH: an ISO-8601 value passes isValidIsoDate, and '' or null is the explicit
// "no value" marker. '' mirrors due_date's established clear input; null is
// accepted too because a calendar client that models "no date" as null would
// otherwise get a 400 it can't act on. due_date's own gate is deliberately
// untouched (frozen contract) — it keeps rejecting null.
function isClearMarker(v: unknown): boolean {
  return v === '' || v === null
}
/** Exported for the validation-matrix unit test (tests/web/routes/api-v1-task-dates.test.ts). */
export function isDateFieldValid(v: unknown): boolean {
  return isClearMarker(v) || (typeof v === 'string' && isValidIsoDate(v))
}
/** Clear markers normalize to '', the clear input updateTask/addTask understand. */
function normalizeDateField(v: unknown): string {
  return isClearMarker(v) ? '' : (v as string)
}

/**
 * Coherence of the working block, checked against the EFFECTIVE final state
 * (request values overlaid on the stored row) rather than the request alone.
 * end_date is the END of a start_date block, so two shapes are junk and get a
 * 400: an end with no start (PATCH end_date onto a task with no start_date),
 * and an end that precedes its start. Returns the error message or null.
 */
export function validateDateWindow(start: string | undefined, end: string | undefined): string | null {
  if (!end) return null
  if (!start) return 'end_date requires a start_date (it is the end of a start_date working block)'
  if (Date.parse(end) < Date.parse(start)) return 'end_date must be greater than or equal to start_date'
  return null
}

// GET /api/v1/tasks — slim task list for mobile.
// Primary box: exports a fresh projection from SQLite and serves that.
// Cloud box: builds the same shape from the replica's OWN task store (which
// the projection import seeds and every replica-local write updates), so a
// phone edit is visible on the very next list fetch — serving only the pushed
// projection file made every write appear to REVERT until the outbox→primary→
// projection round trip landed (minutes; unbounded with the Mac asleep). The
// pushed projection still rides along as a bootstrap/coverage overlay: rows
// the local store doesn't know yet (first 5s after boot, import races) are
// appended, minus anything with a queued local delete.
apiV1Router.get('/tasks', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { readTaskProjection, exportTaskProjection, buildTaskProjection } = await import('../../core/task-projection.js')
    let projection = null
    if (!CLOUD_MODE) {
      // Live box — refresh the projection inline (cheap: one SELECT + write).
      await exportTaskProjection().catch(() => { /* serve last good file below */ })
      projection = await readTaskProjection()
    } else {
      const [local, synced] = await Promise.all([
        buildTaskProjection().catch(() => null),
        readTaskProjection(),
      ])
      if (local && local.tasks.length > 0) {
        const seen = new Set(local.tasks.map((t) => t.id))
        let extras = (synced?.tasks ?? []).filter((t) => !seen.has(t.id))
        if (extras.length > 0) {
          // Rows only the synced projection has: keep them UNLESS this replica
          // deleted them (tombstone, or a still-queued delete op after a
          // restart wiped the in-memory tombstones) — the projection-lag echo
          // must never resurrect a phone-side delete in the response.
          const tq = await import('../../core/task-queue.js')
          const queuedDeletes = new Set(
            (await tq.listQueuedOps()).filter((o) => o.type === 'delete').map((o) => (o as { id: string }).id),
          )
          extras = extras.filter((t) => !tq.hasDeleteTombstone(t.id) && !queuedDeletes.has(t.id))
        }
        // syncedAt keeps its provenance meaning (when the MAC's data last
        // arrived) — the locally-built envelope's exportedAt is "now" and
        // would hide real staleness while the Mac is asleep.
        projection = {
          ...local,
          ...(synced?.exportedAt ? { exportedAt: synced.exportedAt } : {}),
          tasks: [...local.tasks, ...extras],
        }
      } else {
        // Empty/unavailable local store (fresh boot, pre-seed) — the pushed
        // projection is the only truth we have.
        projection = synced ?? local
      }
    }
    if (!projection) {
      sendError(res, 503, 'unavailable', 'Task projection not synced yet')
      return
    }
    // A plugin's own tasks (Task.plugin_only) are in no list the phone shows.
    // A running task's live action rides the row (core/live-activity.ts; additive, in memory).
    const { withLiveActivityAll } = await import('../../core/sessions/live-activity-registry.js')
    // A test task shows to a test run's own phone, unmarked (core/test-run.ts).
    const { phoneListedTasks } = await import('../../core/test-run.js')
    // A task a host this companion leads made by itself, until the primary has it (core/leader/host-started.ts).
    const made = await (await import('./host-started-tasks-v1.js')).hostStartedRows(projection.tasks)
    let tasks = withLiveActivityAll(phoneListedTasks([...projection.tasks, ...made]))
    const status = typeof req.query.status === 'string' ? req.query.status : undefined
    if (status) tasks = tasks.filter((t) => t.status === status)
    // Additive filters (Wave 1): project ('' or `Inbox` = the Inbox, which a row says
    // either way; case-insensitive like the registry), tag (exact), q (substring on title,
    // case-insensitive).
    if (typeof req.query.project === 'string') {
      const p = projectOrInbox(req.query.project).toLowerCase()
      tasks = tasks.filter((t) => projectOrInbox(t.project).toLowerCase() === p)
    }
    if (typeof req.query.tag === 'string' && req.query.tag) {
      // In stored form (`garden` is `label:garden`); a `created:` / `updated:` day matches the
      // task's own dates.
      const { effectiveTags, isDerivedTag, normalizeTag } = await import('../../core/tag-model.js')
      const tag = normalizeTag(req.query.tag, { derived: true }) ?? req.query.tag
      const derived = isDerivedTag(tag)
      tasks = tasks.filter((t) => (derived ? effectiveTags(t) : t.tags ?? []).includes(tag))
    }
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const q = req.query.q.trim().toLowerCase()
      tasks = tasks.filter((t) => t.title.toLowerCase().includes(q))
    }
    // Additive working-set filters — same semantics as GET /api/tasks:
    // pinned equality; focus_tier matches pinned rows only, with 'satellite'
    // meaning "pinned with no stored tier"; working_set = the whole pinned
    // board sorted by pin_order.
    if (typeof req.query.pinned === 'string' && req.query.pinned) {
      if (req.query.pinned !== 'true' && req.query.pinned !== 'false') {
        sendError(res, 400, 'bad_request', 'pinned must be "true" or "false"')
        return
      }
      const want = req.query.pinned === 'true'
      tasks = tasks.filter((t) => Boolean(t.pinned) === want)
    }
    if (typeof req.query.focus_tier === 'string' && req.query.focus_tier) {
      const tiers = req.query.focus_tier.split(',').map((s) => s.trim()).filter(Boolean)
      // Shared predicate with GET /api/tasks (focusTierMatches in
      // task-query.ts) so the two surfaces can't drift on what 'satellite'
      // means. The projection carries the registered custom tiers.
      const customTierIds = new Set((projection.custom_tiers ?? []).map((c) => c.id))
      tasks = tasks.filter((t) =>
        Boolean(t.pinned) && focusTierMatches(t.focus_tier, tiers, customTierIds))
    }
    if (typeof req.query.working_set === 'string' && req.query.working_set) {
      if (req.query.working_set !== 'true' && req.query.working_set !== 'false') {
        sendError(res, 400, 'bad_request', 'working_set must be "true" or "false"')
        return
      }
      if (req.query.working_set === 'true') {
        // Mirror GET /api/tasks: working_set IS pinned=true, so an explicit
        // pinned=false alongside it is a caller bug, not a filter to override.
        if (req.query.pinned === 'false') {
          sendError(res, 400, 'bad_request', 'working_set implies pinned=true and cannot combine with pinned=false')
          return
        }
        tasks = tasks
          .filter((t) => t.pinned)
          .sort((a, b) => (typeof a.pin_order === 'number' ? a.pin_order : Number.POSITIVE_INFINITY)
            - (typeof b.pin_order === 'number' ? b.pin_order : Number.POSITIVE_INFINITY))
      }
    }
    // The projection is project-only (v2): `project` is the single grouping
    // field, with NO `category` alias. The iOS app — v1's only consumer —
    // decodes `project` and ships in the same release as this projection.
    res.json({ tasks, syncedAt: projection.exportedAt })
  } catch (err) {
    next(err)
  }
})

// POST /api/v1/tasks — quick task creation from mobile (additive).
// Same creation path as the web quick-add (addTask in task-manager): project
// defaults to config default / Inbox, a missing project registry row is
// auto-created, source resolution is identical. Answers 201 with the created
// task in the slim ProjectedTask shape GET /tasks serves.
//
// Works on BOTH boxes. A REPLICA has a real local task store (the projection
// import seeds it — task-outbox.ts importProjectionOnCloud), and the
// TASK_CREATED emit below is what the cloud outbox subscriber (server.ts)
// listens for to dispatch the op to the primary (bridge RPC, offline queue
// fallback — core/task-queue.ts). GET /api/v1/tasks on a replica serves the
// LOCAL store (projection as overlay), so the new task is visible on the
// very next list read — no round-trip wait.
apiV1Router.post('/tasks', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { title, project, priority, due_date: dueDate, start_date: startDate,
      end_date: endDate, description, pinned, focus_tier: focusTier, group_id: groupId,
      launch_cwd: launchCwd, launch_host: launchHost, user_words: userWords, idempotency_key: idempotencyKey, tags,
      local, director: directorRaw, pure_leader: pureLeaderRaw, role } = (req.body ?? {}) as {
      role?: unknown
      local?: unknown
      director?: unknown
      pure_leader?: unknown
      title?: unknown
      project?: unknown
      user_words?: unknown
      priority?: unknown
      due_date?: unknown
      start_date?: unknown
      end_date?: unknown
      description?: unknown
      pinned?: unknown
      focus_tier?: unknown
      group_id?: unknown
      launch_cwd?: unknown
      launch_host?: unknown
      idempotency_key?: unknown
      tags?: unknown
    }
    if (tags !== undefined && (!Array.isArray(tags) || tags.some(value => typeof value !== 'string'))) {
      sendError(res, 400, 'bad_request', 'tags must be an array of strings'); return
    }
    // A program's run a plugin runs (2026-11-21; core/sessions/plugin-run.ts): the walnut:plugin-run
    // tag in `tags`. Only a program's own call (isProgramCall: a plugin's job or its server half) may put
    // it on; a server or a host from before it stores it as a plain tag, and a host's away create journals it too.
    const { PLUGIN_RUN_TAG } = await import('../../core/types.js')
    const programRun = Array.isArray(tags) && (tags as string[]).some((t) => t.trim() === PLUGIN_RUN_TAG)
    if (programRun) {
      const rawCaller = req.headers['x-walnut-caller-sid']
      const rawPluginId = req.headers['x-walnut-plugin-id']
      const { programRunRefusal } = await import('../../core/sessions/plugin-run.js')
      const refused = await programRunRefusal({ sid: Array.isArray(rawCaller) ? rawCaller[0] : rawCaller, pluginId: Array.isArray(rawPluginId) ? rawPluginId[0] : rawPluginId })
      if (refused) { sendError(res, 400, 'bad_request', refused); return }
    }
    // local (additive, 2026-11-01): true makes the task private (core/private-tasks/birth.ts): out of any
    // outside service, and marked so whether or not its project syncs; false or absent = the project's source, after its check.
    if (local !== undefined && typeof local !== 'boolean') {
      sendError(res, 400, 'bad_request', 'local must be a boolean'); return
    }
    // director (additive, 2026-11-20): born a Director ('yes') or not ('no'); 'auto' / null store nothing.
    const { parseDirectorInput } = await import('../../core/task-director.js')
    const directorParse = parseDirectorInput(directorRaw)
    if (!directorParse.ok) { sendError(res, 400, 'bad_request', directorParse.error); return }
    const director = directorParse.value === 'yes' || directorParse.value === 'no' ? directorParse.value : undefined
    // pure_leader (additive, 2026-12-12; task_create): Task.pure_leader, true On, false Off; null or left out is Auto.
    if (pureLeaderRaw !== undefined && pureLeaderRaw !== null && typeof pureLeaderRaw !== 'boolean') {
      sendError(res, 400, 'bad_request', 'pure_leader must be true, false or null'); return
    }
    // role (additive, 2026-12-30; task_create): Task.role, what the new subtask is to its parent.
    if (role !== undefined && !isTaskRole(role)) { sendError(res, 400, 'bad_request', `role must be one of: ${TASK_ROLES.join(', ')}`); return }
    const { addTaskIdempotently, createPayloadOf, validateIdempotencyKey, TaskCreateConflict } = await import('../../core/task-create-idempotency.js')
    if (idempotencyKey !== undefined) {
      try { validateIdempotencyKey(idempotencyKey) }
      catch (error) { sendError(res, 400, 'bad_request', String(error)); return }
    }
    if (typeof title !== 'string' || !title.trim()) {
      sendError(res, 400, 'bad_request', 'title must be a non-empty string')
      return
    }
    if (title.length > 500) {
      sendError(res, 400, 'bad_request', 'title too long (max 500 chars)')
      return
    }
    if (project !== undefined && typeof project !== 'string') {
      sendError(res, 400, 'bad_request', 'project must be a string')
      return
    }
    if (priority !== undefined
        && !(typeof priority === 'string' && (VALID_PRIORITIES as readonly string[]).includes(priority))) {
      sendError(res, 400, 'bad_request', `priority must be one of: ${VALID_PRIORITIES.join(', ')}`)
      return
    }
    if (dueDate !== undefined && !(typeof dueDate === 'string' && isValidIsoDate(dueDate))) {
      sendError(res, 400, 'bad_request', 'due_date must be an ISO-8601 date string (YYYY-MM-DD or full datetime)')
      return
    }
    // Calendar dates (additive, 2026-08): the pair that gives a task a block on
    // the calendar surfaces. '' / null are accepted as "not set" so a client can
    // send the whole shape unconditionally.
    if (startDate !== undefined && !isDateFieldValid(startDate)) {
      sendError(res, 400, 'bad_request', 'start_date must be an ISO-8601 date string (YYYY-MM-DD or full datetime), or "" / null for none')
      return
    }
    if (endDate !== undefined && !isDateFieldValid(endDate)) {
      sendError(res, 400, 'bad_request', 'end_date must be an ISO-8601 date string (YYYY-MM-DD or full datetime), or "" / null for none')
      return
    }
    const windowError = validateDateWindow(
      startDate === undefined ? undefined : normalizeDateField(startDate) || undefined,
      endDate === undefined ? undefined : normalizeDateField(endDate) || undefined,
    )
    if (windowError) {
      sendError(res, 400, 'bad_request', windowError)
      return
    }
    if (description !== undefined && typeof description !== 'string') {
      sendError(res, 400, 'bad_request', 'description must be a string')
      return
    }
    if (pinned !== undefined && typeof pinned !== 'boolean') {
      sendError(res, 400, 'bad_request', 'pinned must be a boolean')
      return
    }
    // focus_tier (additive, 2026-08): which pin tier the task is BORN into, in
    // the same store write as the pin. Built-ins 'focus' | 'satellite' |
    // 'wait', or a registered custom tier id ('ct_*'); '' means "not
    // specified". addTask (resolveNewTaskTier) owns the value rules — an
    // unknown tier is a 400, never a silent Satellite fall-through, 'satellite'
    // normalizes to pinned-with-no-stored-tier, and the retired 'backlog' lands
    // in 'wait'.
    // null joins '' as "not specified" so a client can send its whole create
    // shape unconditionally (same tolerance the date fields have).
    if (focusTier !== undefined && focusTier !== null && typeof focusTier !== 'string') {
      sendError(res, 400, 'bad_request', 'focus_tier must be a string ("" / null = not specified)')
      return
    }
    // group_id (additive, 2026-09): the folder the task is born in. '' = no
    // folder, on purpose; omitted = the calling task's folder (see below).
    if (groupId !== undefined && !(typeof groupId === 'string' && (groupId === '' || /^[A-Za-z0-9_-]{1,64}$/.test(groupId)))) {
      sendError(res, 400, 'bad_request', 'group_id must be a folder id (g_...) or "" for no folder')
      return
    }
    // Folders are local-only structure the replica does not hold (see the
    // /tasks/groups routes): filing into one is a primary-box write.
    if (CLOUD_MODE && typeof groupId === 'string' && groupId) {
      sendError(res, 501, 'not_supported_cloud', 'Folders live on the primary box only; create the task without group_id')
      return
    }
    // launch_cwd / launch_host (additive, 2026-09): where the task_create op was
    // told to START the task. Hints only, never stored as-is: they decide which
    // cwd the task records, so a start from the board later cannot pair one
    // machine's path with another machine (caller-placement.ts createTimeCwd).
    if (launchCwd !== undefined && !(typeof launchCwd === 'string' && launchCwd.startsWith('/'))) {
      sendError(res, 400, 'bad_request', 'launch_cwd must be an absolute path')
      return
    }
    if (launchHost !== undefined && typeof launchHost !== 'string') {
      sendError(res, 400, 'bad_request', 'launch_host must be a string')
      return
    }

    const { addTask, getTask, ProjectSourceConflictError, InvalidFocusTierError } =
      await import('../../core/task-manager.js')
    const { projectTask } = await import('../../core/task-projection.js')
    // Work created from INSIDE a task lands beside it: the caller's project and
    // folder (a new folder when it has none, a subfolder of it when the folder
    // also holds other work), unless the body names another
    // place, and it is the caller's subtask wherever it lands. Only a worker
    // session is placed from; a Personal AI ask gets the parent link alone, and
    // the phone and the web UI send no caller and keep the old defaults.
    const { resolveCallerPlacement, decidePlacement, createTimeFolder } =
      await import('../../core/sessions/caller-placement.js')
    const rawSid = req.headers['x-walnut-caller-sid']
    // A plugin whose manifest keeps its tasks to its own view (taskVisibility "plugin")
    // creates through walnut.ops.call, which names the plugin in x-walnut-plugin-id (older
    // calls only as the caller sid `plugin:<id>`), for a person and a session alike.
    const { pluginOnlyForCaller } = await import('../../core/plugins/plugin-task-visibility.js')
    const rawPlugin = req.headers['x-walnut-plugin-id']
    const pluginOnly = pluginOnlyForCaller(Array.isArray(rawSid) ? rawSid[0] : rawSid, Array.isArray(rawPlugin) ? rawPlugin[0] : rawPlugin)
    // Such a task is the plugin's, not the calling session's: no parent, folder or tier from it.
    const caller = pluginOnly
      ? { kind: 'unknown' as const }
      : await resolveCallerPlacement(callerSidOrOutside(req))
        .catch(() => ({ kind: 'unknown' as const }))
    const placementReq = {
      ...(typeof project === 'string' ? { project } : {}),
      ...(typeof groupId === 'string' ? { group_id: groupId } : {}),
      ...(typeof launchCwd === 'string' ? { launch_cwd: launchCwd } : {}),
      ...(typeof launchHost === 'string' ? { launch_host: launchHost } : {}),
    }
    const decision = decidePlacement(placementReq, caller)
    // The create rules by caller, shared with the offline drain (create-rules.ts): a
    // worker naming a project that syncs outside quotes the user's words for it, a session's depth cap, an ask's project, the board tier (a worker's own, else pinned
    // by default), and a session's long title cut to its head (the long form becomes the
    // description when there was none) and refined in the background.
    const { applyCreateRules, placeBesideCaller, ProjectElsewhereError } = await import('../../core/sessions/create-rules.js')
    let rules: Awaited<ReturnType<typeof applyCreateRules>>
    try {
      rules = await applyCreateRules({
        title, description: description as string | undefined, pinned, focus_tier: focusTier,
        ...(typeof project === 'string' ? { project } : {}), user_words: userWords,
      }, caller, decision)
    } catch (err) {
      if (err instanceof ProjectElsewhereError) {
        sendError(res, err.statusCode, err.code, err.message, err.details)
        return
      }
      const { SubtaskLimitError } = await import('../../core/sessions/subtask-limits.js')
      if (!(err instanceof SubtaskLimitError)) throw err
      sendError(res, err.statusCode, err.code, err.message)
      return
    }
    // A session's create is told the related open tasks with its answer (related-open-tasks.ts),
    // read before the create so the new task is not among them. Never holds the create.
    const { relatedOpenTasks, RELATED_HINT } = await import('../../core/sessions/related-open-tasks.js')
    const related = await relatedOpenTasks({
      caller, decision, title, description: rules.description,
      ...(typeof idempotencyKey === 'string' ? { idempotentId: (await import('../../core/task-create-idempotency.js')).taskIdForKey(idempotencyKey) } : {}),
    })
    const fingerprintBody = createPayloadOf((req.body ?? {}) as Record<string, unknown>)
    const stampedFolder = await createTimeFolder(placementReq, caller, decision).catch(() => undefined)
    const { requestCaller } = await import('../../core/sessions/request-caller.js')
    // A replica's create (a host's own server, the companion) owns nothing: only the leader stamps it.
    const programCaller = isFollower() ? undefined : requestCaller(req).callerProgram
    const programOwner = programCaller ? (await import('../../core/program-owner.js')).ownerStamp(programCaller) : undefined
    const { refineShortTitle } = await import('../../core/sessions/task-title-brake.js')
    const finalTitle = rules.title
    const titleShortenedFrom = rules.titleShortenedFrom
    const finalDescription = rules.description
    try {
      // asyncPush like the web create path: the client renders the task
      // immediately, so don't block the response on an external sync push.
      const createInput = {
        title: finalTitle,
        ...(Array.isArray(tags) ? { tags: tags as string[] } : {}),
        ...(programRun ? { program_run: true } : {}),
        ...(decision.project !== undefined ? { project: decision.project } : {}),
        ...(stampedFolder ?? {}),
        ...(priority !== undefined ? { priority: priority as TaskPriority } : {}),
        ...(dueDate !== undefined ? { due_date: dueDate } : {}),
        // addTask drops falsy dates, so a clear marker on CREATE is simply "no
        // date" — no need for a separate branch.
        ...(startDate !== undefined ? { start_date: normalizeDateField(startDate) } : {}),
        ...(endDate !== undefined ? { end_date: normalizeDateField(endDate) } : {}),
        ...(finalDescription !== undefined ? { description: finalDescription } : {}),
        ...(pluginOnly ? { plugin_only: pluginOnly } : {}),
        ...(local === true ? { source: 'local' as const, private_asked: true } : {}),
        ...(director ? { director } : {}),
        ...(typeof pureLeaderRaw === 'boolean' ? { pure_leader: pureLeaderRaw } : {}),
        ...(role ? { role } : {}),
        // An outside program that named its sender key owns what it creates (core/program-owner.ts):
        // read off the request's credential, never the body; a replay that reuses a task changes nothing.
        ...(programOwner ? { program_owner: programOwner } : {}),
        asyncPush: true,
      }
      // Human/AI create surface (phone Quick Add, `walnut add`, the task_create
      // op): lands on the board in Satellite unless the caller passed an
      // explicit `pinned` (see newTaskPinDefault), or a worker's tier is inherited.
      let tierInput: { pinned: boolean; focus_tier?: string } = rules.tier
      let tierWarning: string | undefined
      let folderWarning: string | undefined
      let parentWarning: string | undefined
      // A session's task is its subtask wherever it lands (see caller-placement).
      let parentInput: { parent_task_id?: string } = decision.parentTaskId ? { parent_task_id: decision.parentTaskId } : {}
      let reused = false
      const add = async (folder: { group_id?: string }): Promise<Awaited<ReturnType<typeof addTask>>['task']> => {
        try {
          const result = await addTaskIdempotently({ ...createInput, ...tierInput, ...parentInput, ...folder }, idempotencyKey as string | undefined, fingerprintBody)
          reused = result.reused
          return result.task
        } catch (err) {
          // An INHERITED custom tier deleted since the caller was read: a tier
          // the body never named must not fail the create; Satellite instead.
          if (rules.tierInherited && rules.tier.focus_tier && tierInput.focus_tier && err instanceof InvalidFocusTierError) {
            tierWarning = err.message
            tierInput = { pinned: true }
            return add(folder)
          }
          // The caller's task deleted since it was read: file the work anyway,
          // just not as a subtask of something that no longer exists.
          if (!parentInput.parent_task_id || !(err instanceof Error && /^Parent task not found/.test(err.message))) throw err
          parentWarning = err.message
          parentInput = {}
          return add(folder)
        }
      }
      // Only a folder the body NAMED rides the create. The caller's folder is
      // decided after it, under the store lock (placeBesideCaller below), so a
      // folder that vanished since the caller was read can never fail a create.
      const created = await add(decision.group_id ? { group_id: decision.group_id } : {})
      if (reused) { res.json({ task: projectTask(created), reused: true }); return }
      let task = created
      let folderCreated = false
      let folderLabel = decision.group_id && caller.kind === 'worker' && decision.group_id === caller.task.group_id
        ? caller.task.group_label : undefined
      // A subtask: nests when the caller's folder holds other work too.
      const placed = await placeBesideCaller(decision, caller, created, 'api-v1')
      if (placed) {
        folderCreated = placed.created
        folderLabel = placed.label
        folderWarning = placed.error
        // Re-read so TASK_CREATED and the response carry the folder the grouping wrote.
        if (placed.groupId) task = await getTask(created.id).catch(() => created)
      }
      if (task.group_id && !folderLabel) {
        const { listFolderLabels } = await import('../../core/task-manager.js')
        folderLabel = (await listFolderLabels().catch(() => new Map<string, string>())).get(task.group_id)
      }
      // The caller's OTHER open subtasks: a subtask owns an area, so a session
      // filing more work sees the team it already leads, and work that belongs
      // to one of those areas goes there with task_send (2026-10-01: a leader
      // opened a fourth task for its third one's follow-up).
      const team = decision.parentTaskId && task.parent_task_id === decision.parentTaskId
        ? await (await import('../../core/sessions/open-items.js'))
          .listOpenSubtasks(task.parent_task_id, { exclude: task.id, max: 10 })
          .catch(() => undefined)
        : undefined
      log.web.info('task created via api-v1', {
        taskId: task.id, project: task.project, groupId: task.group_id,
        ...(decision.inheritedFrom ? { placedBeside: decision.inheritedFrom, folderCreated } : {}),
        ...(task.parent_task_id ? { parentTaskId: task.parent_task_id } : {}),
        ...(titleShortenedFrom ? { titleCutFrom: titleShortenedFrom.length } : {}),
      })
      // On the companion (no folders) a worker's subtask in its own project names the session,
      // so the Mac files it beside the parent's folder when it takes the create.
      const fromWorker = !isCompanion() ? {}
        : decision.placeBesideCaller && caller.kind === 'worker' && task.parent_task_id === caller.task.id ? { callerSid: caller.session.id }
        // A session this box knows nothing of made it: whose subtask it is, and how private that one, is not known here.
        : caller.kind === 'unknown' && !pluginOnly && namesSession(callerSidHeader(req)) ? { makerUnknown: true } : {}
      await (await import('../../core/recent-task-touch.js')).recordRecentTaskTouch(task.id, (await import('../../core/sessions/send-sent-by.js')).routeSource('mobile', req), task.created_at)
      bus.emit(EventNames.TASK_CREATED, { task, ...fromWorker, ...((await import('../../core/sessions/send-sent-by.js')).routeSource('mobile', req) === 'mobile' ? { humanTouchAt: task.created_at } : {}) }, ['web-ui'], { source: 'api-v1' })
      if (titleShortenedFrom) {
        void refineShortTitle(task.id, finalTitle, titleShortenedFrom,
          description !== undefined ? description as string : undefined)
      }
      // One of the creator's Threads goes with the work it handed on (core/org/thread-follow.ts).
      const threadArg = typeof (req.body as { thread?: unknown } | undefined)?.thread === 'string' ? String((req.body as { thread: string }).thread).trim() : ''
      const { handOffThread } = await import('../../core/org/thread-handoff-run.js')
      const threadHandoff = threadArg
        ? await handOffThread({ callerSid: Array.isArray(rawSid) ? rawSid[0] : rawSid, target: task.id, threadId: threadArg })
        : null
      // Project-only projection, same as GET /tasks (see the note there).
      // `placement` (additive) says where the task landed and why, because the
      // projection carries no folder.
      res.status(201).json({
        ...(threadHandoff ? { thread_handoff: threadHandoff } : {}),
        task: projectTask(task),
        ...(related.length ? { related, related_hint: RELATED_HINT } : {}),
        placement: {
          project: task.project ?? '',
          ...(task.group_id ? { group_id: task.group_id } : {}),
          ...(task.group_id && folderLabel ? { group_label: folderLabel } : {}),
          folder_created: folderCreated,
          ...(decision.inheritedFrom ? { inherited_from: decision.inheritedFrom } : {}),
          ...(task.parent_task_id ? { parent_task_id: task.parent_task_id } : {}),
          ...(task.cwd ? { cwd: task.cwd } : {}),
          // The board tier taken from the caller: a tier id, 'satellite', or
          // 'unpinned'. Absent when the body chose, or nothing was inherited.
          ...(rules.tierInherited && !tierWarning ? { tier: !task.pinned ? 'unpinned' : task.focus_tier || 'satellite' } : {}),
          // The long title the session sent, when the brake cut it (the
          // response's task.title is the cut; the board refines it shortly).
          ...(titleShortenedFrom ? { title_shortened_from: titleShortenedFrom } : {}),
          // The caller's other open subtasks, most recently touched first (at
          // most 10; `more_open_subtasks` counts the rest). Absent when none.
          ...(team && team.subtasks.length > 0 ? {
            open_subtasks: team.subtasks,
            ...(team.more > 0 ? { more_open_subtasks: team.more } : {}),
          } : {}),
          ...(folderWarning || parentWarning || tierWarning ? {
            warning: [
              folderWarning ? `The task was created but could not be put in a folder: ${folderWarning}` : '',
              parentWarning ? `The task was created but not as a subtask: ${parentWarning}` : '',
              tierWarning ? `The task was created in Satellite, not your tier: ${tierWarning}` : '',
            ].filter(Boolean).join(' '),
          } : {}),
        },
      })
    } catch (err) {
      if (err instanceof TaskCreateConflict) { sendError(res, 409, err.code, err.message); return }
      if (err instanceof ProjectSourceConflictError) {
        sendError(res, 409, 'conflict', err.message)
        return
      }
      if (err instanceof InvalidFocusTierError) {
        sendError(res, 400, 'bad_request', err.message)
        return
      }
      // addTask's folder guard (unknown folder, or a folder of another project).
      if (decision.group_id && err instanceof Error && /^Folder "/.test(err.message)) {
        sendError(res, 400, 'bad_request', err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// PATCH /api/v1/tasks/:id — update task fields from mobile (additive).
// Allowed fields: { status?, phase?, wait_until?, priority?, due_date?, start_date?, end_date?,
// project?, title?, description?, tags?, unread? }. `expectedHash?`: the description this one was made
// from; another one there now is a 409 with it, and nothing of the PATCH is written (core/text-version.ts).
// Same core path as the web PATCH (updateTask with source 'api' + asyncPush) so
// hooks/emits/terminal-phase-guard semantics are identical — updateTask emits
// TASK_UPDATED internally, which on a REPLICA also feeds the task outbox (the
// op file rides git-sync back to the primary; see task-outbox.ts). Answers 200
// with the slim ProjectedTask shape GET /tasks serves.
//
// Works on BOTH boxes: a REPLICA has a real local task store (projection
// import seeds it — NEVER 503 here), and the response is the locally-updated
// row served optimistically while the outbox round-trips.
const V1_TASK_STATUSES = new Set(['todo', 'in_progress', 'done'])

apiV1Router.patch('/tasks/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = paramStr(req.params.id)
    // PATCH /v1/tasks/reorder lives in task-v1.ts (mounted after this router);
    // without this forward the :id param would swallow it as a task id. Task
    // ids are hex-ish and can never be the literal word "reorder".
    if (id === 'reorder') { next(); return }
    const { status, phase, wait_until: waitUntilRaw, priority, due_date: dueDate, start_date: startDate, end_date: endDateRaw,
      project, title, description, tags,
      unread, parent_task_id: parentTaskId, watched_at: watchedAt, background_at: backgroundAt, threads_on: threadsOn,
      threads_only: threadsOnly, director: directorRaw, expectedHash } = (req.body ?? {}) as {
      status?: unknown
      phase?: unknown
      wait_until?: unknown
      priority?: unknown
      due_date?: unknown
      start_date?: unknown
      end_date?: unknown
      project?: unknown
      title?: unknown
      description?: unknown
      tags?: unknown
      unread?: unknown
      parent_task_id?: unknown
      watched_at?: unknown
      background_at?: unknown
      threads_on?: unknown
      threads_only?: unknown
      director?: unknown
      expectedHash?: unknown
    }
    // Reassignable: clearing start_date cascades an end_date clear (below).
    let endDate = endDateRaw

    if (status !== undefined && !(typeof status === 'string' && V1_TASK_STATUSES.has(status))) {
      sendError(res, 400, 'bad_request', 'status must be one of: todo, in_progress, done')
      return
    }
    if (phase !== undefined && !(typeof phase === 'string' && VALID_PHASES.has(phase))) {
      sendError(res, 400, 'bad_request', `phase must be one of: ${[...VALID_PHASES].join(', ')}`)
      return
    }
    if (status !== undefined && phase !== undefined) {
      sendError(res, 400, 'bad_request', 'provide status or phase, not both')
      return
    }
    // wait_until is the clock on a WAITING task: it rides with phase=WAITING, or
    // onto a task already in that phase (checked against the row below). Left
    // out on the move into WAITING, the store sets DEFAULT_WAIT_HOURS out; "" / null
    // asks for no clock at all. A duration from now ("6h", "3d") is accepted as
    // well, the same spelling trigger_create takes.
    let waitUntil = waitUntilRaw
    if (typeof waitUntil === 'string' && /^\d+(?:\.\d+)?\s*(ms|s|m|h|d)$/i.test(waitUntil.trim())) {
      try {
        waitUntil = (await import('../../core/task-wait-clock.js')).parseWaitUntil(waitUntil)
      } catch (err) {
        sendError(res, 400, 'bad_request', err instanceof Error ? err.message : String(err))
        return
      }
    }
    if (waitUntil !== undefined && !isDateFieldValid(waitUntil)) {
      sendError(res, 400, 'bad_request', 'wait_until must be an ISO-8601 datetime, or "" / null to clear')
      return
    }
    if (waitUntil !== undefined && normalizeDateField(waitUntil) && phase !== undefined && phase !== 'WAITING') {
      sendError(res, 400, 'bad_request', 'wait_until only applies with phase=WAITING')
      return
    }
    if (priority !== undefined
        && !(typeof priority === 'string' && (VALID_PRIORITIES as readonly string[]).includes(priority))) {
      sendError(res, 400, 'bad_request', `priority must be one of: ${VALID_PRIORITIES.join(', ')}`)
      return
    }
    // '' or null = explicit clear, the same two markers start_date and end_date take.
    if (dueDate !== undefined && !isDateFieldValid(dueDate)) {
      sendError(res, 400, 'bad_request', 'due_date must be an ISO-8601 date string (YYYY-MM-DD or full datetime), or "" / null to clear')
      return
    }
    if (project !== undefined && typeof project !== 'string') {
      sendError(res, 400, 'bad_request', 'project must be a string ("" = Inbox)')
      return
    }
    if (title !== undefined && !(typeof title === 'string' && title.trim())) {
      sendError(res, 400, 'bad_request', 'title must be a non-empty string')
      return
    }
    if (typeof title === 'string' && title.length > 500) {
      sendError(res, 400, 'bad_request', 'title too long (max 500 chars)')
      return
    }
    if (description !== undefined && typeof description !== 'string') {
      sendError(res, 400, 'bad_request', 'description must be a string')
      return
    }
    // Additive (Wave 1): start_date (same clear-with-'' semantics as due_date)
    // and tags (full replace — mirrors updateTask's set_tags). end_date joined
    // in 2026-08 for the calendar surfaces; both accept null as a clear marker
    // alongside '' (see isClearMarker). Cross-field coherence (end needs a
    // start, end >= start) is checked below against the EFFECTIVE row, since a
    // PATCH may set only one half of the pair.
    if (startDate !== undefined && !isDateFieldValid(startDate)) {
      sendError(res, 400, 'bad_request', 'start_date must be an ISO-8601 date string (YYYY-MM-DD or full datetime), or "" / null to clear')
      return
    }
    if (endDate !== undefined && !isDateFieldValid(endDate)) {
      sendError(res, 400, 'bad_request', 'end_date must be an ISO-8601 date string (YYYY-MM-DD or full datetime), or "" / null to clear')
      return
    }
    if (tags !== undefined && !(Array.isArray(tags) && tags.every((t) => typeof t === 'string'))) {
      sendError(res, 400, 'bad_request', 'tags must be an array of strings')
      return
    }
    // Read marker: the phone marks a task read after showing its output.
    if (unread !== undefined && typeof unread !== 'boolean') {
      sendError(res, 400, 'bad_request', 'unread must be a boolean')
      return
    }
    // Watch (additive, 2026-10): when the user started watching; "" / null stops.
    if (watchedAt !== undefined && !isDateFieldValid(watchedAt)) {
      sendError(res, 400, 'bad_request', 'watched_at must be an ISO-8601 datetime (when the user started watching), or "" / null to stop watching')
      return
    }
    // Background (additive, 2026-11): when the task was put in the list's Background group; "" / null takes it out.
    if (backgroundAt !== undefined && !isDateFieldValid(backgroundAt)) {
      sendError(res, 400, 'bad_request', 'background_at must be an ISO-8601 datetime (when the task was put in Background), or "" / null to take it out')
      return
    }
    // Threads (additive, 2026-11): the user's switch for a task's Threads (src/core/org/keeps-threads.ts).
    if (threadsOn !== undefined && typeof threadsOn !== 'boolean') {
      sendError(res, 400, 'bad_request', 'threads_on must be a boolean')
      return
    }
    // Threads only (additive, 2026-12-01, experiment threads_modes): true sets it, false or null
    // clears it (Task.threads_only; the web route takes the same, src/web/routes/tasks.ts).
    if (threadsOnly !== undefined && threadsOnly !== null && typeof threadsOnly !== 'boolean') {
      sendError(res, 400, 'bad_request', 'threads_only must be a boolean, or null to clear it')
      return
    }
    // Director (additive, 2026-11-20): Task.director, 'auto' / null = the default (core/task-director.ts).
    const { parseDirectorInput, directorRefusal, OrgNodeDirectorError } = await import('../../core/task-director.js')
    const directorParse = parseDirectorInput(directorRaw)
    if (!directorParse.ok) {
      sendError(res, 400, 'bad_request', directorParse.error)
      return
    }
    const director = directorParse.value
    // Adopt / release (additive, 2026-10): the leader's task id makes this task
    // its worker (subtask); "" releases it. Checked against the board below.
    if (parentTaskId !== undefined && typeof parentTaskId !== 'string') {
      sendError(res, 400, 'bad_request', 'parent_task_id must be a task id, or "" to release the task from its leader')
      return
    }
    // The task outbox carries no parent link back to the primary, so a replica
    // would show a leader the primary never hears of.
    if (CLOUD_MODE && parentTaskId !== undefined) {
      sendError(res, 501, 'not_supported_cloud', 'Leaders and workers are set on the primary box only')
      return
    }
    // Nor these (core/leader/primary-task-fields.ts).
    const primaryOnly = (await import('../../core/leader/primary-task-fields.js')).updateRefusalHere(req.body)
    if (primaryOnly) { sendError(res, 501, 'not_supported_cloud', primaryOnly); return }
    // pinned / focus_tier: the pinned board's own write, applied after the fields
    // below. They used to be dropped with a 200 (task-pin-patch.ts).
    const { parsePinPatch, checkPinPatch, applyPinPatch } = await import('./task-pin-patch.js')
    const pinParse = parsePinPatch(req.body as Record<string, unknown> | undefined)
    if (!pinParse.ok) {
      sendError(res, pinParse.status, 'bad_request', pinParse.error)
      return
    }
    const pinPatch = pinParse.patch
    if (status === undefined && phase === undefined && waitUntil === undefined && priority === undefined && dueDate === undefined
        && startDate === undefined && endDate === undefined && project === undefined && title === undefined
        && description === undefined && tags === undefined && unread === undefined && parentTaskId === undefined
        && watchedAt === undefined && backgroundAt === undefined && threadsOn === undefined && threadsOnly === undefined && director === undefined && !pinPatch) {
      sendError(res, 400, 'bad_request', 'at least one updatable field is required (status/phase/wait_until/priority/due_date/start_date/end_date/project/title/description/tags/unread/watched_at/background_at/threads_on/threads_only/director/parent_task_id/pinned/focus_tier)')
      return
    }
    if (waitUntil !== undefined && normalizeDateField(waitUntil) && phase === undefined) {
      const current = await (await import('../../core/task-manager.js')).getTask(id).catch(() => undefined)
      if (current && current.phase !== 'WAITING') {
        const { isMainAgentTask, MAIN_STAYS_ACTIVE, MAIN_STAYS_ACTIVE_NOTE } = await import('../../core/org/main-stays-active.js')
        if (isMainAgentTask(current)) {
          sendError(res, 400, MAIN_STAYS_ACTIVE, `${MAIN_STAYS_ACTIVE_NOTE} It takes no wait_until.`)
          return
        }
        sendError(res, 400, 'bad_request', 'wait_until only applies to a WAITING task; send phase=WAITING with it')
        return
      }
    }

    const tm = await import('../../core/task-manager.js')
    const { projectTask } = await import('../../core/task-projection.js')
    // Window coherence on the EFFECTIVE row: a PATCH touching one half of the
    // pair must be judged against the stored other half, otherwise
    // `{ end_date: <before the stored start> }` would sail through. Only read
    // the row when a date field is actually in play (one extra read on a
    // date PATCH, none on any other). A resolution failure here is left to the
    // mutation below, which owns the 404/400-ambiguous mapping.
    if (startDate !== undefined || endDate !== undefined) {
      const current = await tm.getTask(id).catch(() => undefined)
      if (current) {
        const effectiveStart = startDate !== undefined
          ? (normalizeDateField(startDate) || undefined) : current.start_date
        const effectiveEnd = endDate !== undefined
          ? (normalizeDateField(endDate) || undefined) : current.end_date
        // Clearing the start also clears a now-orphaned end (rather than 400ing
        // a legitimate "remove this task from the calendar" intent).
        if (startDate !== undefined && !effectiveStart && effectiveEnd && endDate === undefined) {
          endDate = ''
        } else {
          const windowError = validateDateWindow(effectiveStart, effectiveEnd)
          if (windowError) {
            sendError(res, 400, 'bad_request', windowError)
            return
          }
        }
      }
    }
    // Adopt or release, judged BEFORE anything is written: the description write
    // below lands first, so a refusal here must mean nothing changed. updateTask
    // checks the link again under its write lock (a race is mapped below).
    type TaskRow = import('../../core/types.js').Task
    let parentLink: { current: TaskRow; leader?: TaskRow; previous?: string } | undefined
    if (typeof parentTaskId === 'string') {
      let current: TaskRow
      try {
        current = await tm.getTask(id)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (/No task found matching/i.test(msg)) { sendError(res, 404, 'not_found', `Task not found: ${id}`); return }
        if (/Ambiguous ID prefix/i.test(msg)) { sendError(res, 400, 'bad_request', msg); return }
        throw err
      }
      const asked = parentTaskId.trim()
      const previous = current.parent_task_id || undefined
      if (!asked) {
        parentLink = { current, previous }
      } else {
        let leader: TaskRow
        try {
          leader = await tm.getTask(asked)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (/No task found matching/i.test(msg)) {
            sendError(res, 404, 'parent_not_found', `Parent task not found: ${asked}`)
            return
          }
          if (/Ambiguous ID prefix/i.test(msg)) {
            sendError(res, 400, 'bad_request', `Ambiguous parent_task_id prefix "${asked}": give more of the id`)
            return
          }
          throw err
        }
        if (leader.id === current.id) {
          sendError(res, 400, 'self_parent', 'A task cannot be its own leader: parent_task_id names the task itself')
          return
        }
        const { hasAncestor, assertAdoptionDepth, SubtaskLimitError } = await import('../../core/sessions/subtask-limits.js')
        if (await hasAncestor(leader.id, current.id)) {
          sendError(res, 409, 'circular_parent',
            `"${leader.title}" (${leader.id}) is itself a subtask of "${current.title}" (${current.id}), so it cannot lead it`)
          return
        }
        if (leader.id !== previous) {
          // Only a session is braked (subtask-limits.ts); the human never is.
          const { resolveCallerPlacement } = await import('../../core/sessions/caller-placement.js')
          const caller = await resolveCallerPlacement(callerSidOrOutside(req))
            .catch(() => ({ kind: 'unknown' as const }))
          if (caller.kind === 'worker' || caller.kind === 'ask') {
            try {
              await assertAdoptionDepth(leader.id, current.id, { parentTitle: leader.title, taskTitle: current.title })
            } catch (err) {
              if (!(err instanceof SubtaskLimitError)) throw err
              sendError(res, err.statusCode, err.code, err.message)
              return
            }
          }
        }
        parentLink = { current, leader, previous }
      }
    }
    // An org node takes no Director choice: refused here, before the description write below.
    if (director === 'yes' || director === 'no') {
      const current = parentLink?.current ?? await tm.getTask(id).catch(() => undefined)
      const refusal = current ? directorRefusal(current, director) : undefined
      if (refusal) {
        sendError(res, refusal.statusCode, refusal.code, refusal.message)
        return
      }
    }
    // The pin preconditions are judged here too, before the first write below.
    let pinTarget: TaskRow | undefined
    if (pinPatch) {
      try {
        pinTarget = await tm.getTask(id)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (/No task found matching/i.test(msg)) { sendError(res, 404, 'not_found', `Task not found: ${id}`); return }
        if (/Ambiguous ID prefix/i.test(msg)) { sendError(res, 400, 'bad_request', msg); return }
        throw err
      }
      const refusal = await checkPinPatch(pinTarget, pinPatch, phase === 'COMPLETE' || status === 'done')
      if (refusal) {
        sendError(res, refusal.status, refusal.status === 409 ? 'conflict' : 'bad_request', refusal.error)
        return
      }
    }
    // A session moving a worker into a project that syncs outside, or one that syncs itself, needs the
    // user's words naming the project it goes to, as a create does (caller-placement.ts workerMoveRefusal).
    if (typeof project === 'string') {
      const rawSid = req.headers['x-walnut-caller-sid']
      const callerSid = (Array.isArray(rawSid) ? rawSid[0] : rawSid)?.trim()
      if (callerSid) {
        const moved = parentLink?.current ?? await tm.getTask(id).catch(() => undefined)
        if (moved) {
          const { workerMoveRefusal, resolveCallerPlacement } = await import('../../core/sessions/caller-placement.js')
          const caller = await resolveCallerPlacement(callerSid).catch(() => ({ kind: 'unknown' as const }))
          const refusal = await workerMoveRefusal({
            task: moved, project, caller, userWords: (req.body as { user_words?: unknown } | undefined)?.user_words,
            ...(parentLink ? { parentTaskId: parentLink.leader?.id ?? '' } : {}),
          })
          if (refusal) {
            sendError(res, 409, 'project_elsewhere', refusal)
            return
          }
        }
      }
    }
    // Re-sending the link a task already has (or releasing one that has none)
    // writes nothing and tells nobody.
    const parentChanged = parentLink !== undefined && parentLink.leader?.id !== parentLink.previous
    // A session renaming a task to a long title meets the same brake as a
    // create (task-title-brake.ts); the caller is looked up only for a long one.
    let patchTitle = typeof title === 'string' ? title.trim() : undefined
    let titleShortenedFrom: string | undefined
    if (patchTitle !== undefined) {
      const { needsShortening, heuristicShortTitle } = await import('../../core/sessions/task-title-brake.js')
      if (needsShortening(patchTitle)) {
        const { resolveCallerPlacement } = await import('../../core/sessions/caller-placement.js')
        const rawSid = req.headers['x-walnut-caller-sid']
        const caller = await resolveCallerPlacement(Array.isArray(rawSid) ? rawSid[0] : rawSid)
          .catch(() => ({ kind: 'unknown' as const }))
        if ('session' in caller) {
          titleShortenedFrom = patchTitle
          patchTitle = heuristicShortTitle(patchTitle)
        }
      }
    }
    // A phase write to COMPLETE closes the task as surely as POST /complete does: a session closing
    // ANOTHER task meets the same in-use and unfinished-work check (core/sessions/complete-in-use.ts).
    let owedSettle: import('../../core/sessions/owed-to-user.js').CloseSettle | undefined
    if (phase === 'COMPLETE' || status === 'done') {
      const rawSid = req.headers['x-walnut-caller-sid']
      const actor = (Array.isArray(rawSid) ? rawSid[0] : rawSid)?.trim() || undefined
      if (actor) {
        const b = (req.body ?? {}) as Record<string, unknown>
        const { admitCompleteOfOther } = await import('../../core/sessions/complete-in-use.js')
        const admit = await admitCompleteOfOther(id, actor, { force: b.force === true, reason: typeof b.reason === 'string' ? b.reason : undefined })
        if (!admit.ok) { sendError(res, 409, 'task_in_use', admit.message, { reasons: admit.reasons }); return }
      }
      // A session's close of a task that still holds something for the user keeps it open
      // (core/sessions/owed-to-user.ts).
      const { admitSessionClose } = await import('../../core/sessions/owed-to-user.js')
      const closeBody = (req.body ?? {}) as Record<string, unknown>
      const owed = await admitSessionClose(id, actor, { force: closeBody.force === true, reason: typeof closeBody.reason === 'string' ? closeBody.reason : undefined, userWords: typeof closeBody.user_words === 'string' ? closeBody.user_words : undefined })
      if (!owed.ok) { sendError(res, 409, owed.code, owed.message, { items: owed.items }); return }
      owedSettle = owed.settle
      // COMPLETE is verified: a standing Partial ends with it, as on POST /complete.
      const { isPartial } = await import('../../core/peers/structured-reply.js')
      const before = await tm.getTask(id).catch(() => null)
      if (!owed.settle && before && before.phase !== 'COMPLETE' && isPartial(before.result_report)) {
        const { noteResultReport } = await import('../../core/sessions/session-send-core.js')
        const raw = req.headers['x-walnut-caller-sid']
        const actorSid = (Array.isArray(raw) ? raw[0] : raw)?.trim() || undefined
        const { resolveCaller } = await import('../../core/sessions/session-send-core.js')
        const caller = actorSid ? await resolveCaller(actorSid).catch(() => null) : null
        const known = caller?.kind === 'session' && caller.record.taskId ? caller.record : null
        const { resultWriterOf } = await import('../../core/peers/structured-reply.js')
        await noteResultReport(before.id, { via: 'complete', ...resultWriterOf(actorSid, known?.taskId ?? undefined, known?.claudeSessionId) }, null, { emit: false })
      }
    }
    // Another task moving a task that asks the user off NEED_ACTION reads his words there first
    // (core/sessions/user-spoke.ts).
    let userSaid: import('../../core/sessions/user-spoke.js').UserSaid | undefined
    {
      const rawSid = req.headers['x-walnut-caller-sid']
      const { admitPhaseByOther } = await import('../../core/sessions/user-spoke.js')
      const check = await admitPhaseByOther(id, (Array.isArray(rawSid) ? rawSid[0] : rawSid)?.trim() || undefined, phase, (req.body as { user_words?: unknown } | undefined)?.user_words)
      if (check?.refusal) { sendError(res, 409, 'user_spoke_since', check.refusal); return }
      userSaid = check?.said
    }
    // A session parks a task only on a wait outside Walnut and the user (core/sessions/outside-wait.ts).
    if (phase === 'WAITING') {
      const rawSid = req.headers['x-walnut-caller-sid']
      const actor = (Array.isArray(rawSid) ? rawSid[0] : rawSid)?.trim() || undefined
      if (actor) {
        const { admitSessionPark } = await import('../../core/sessions/outside-wait.js')
        const admit = await admitSessionPark(id, actor, (req.body as { waiting_on?: unknown } | undefined)?.waiting_on,
          parentChanged ? parentLink?.leader?.id : undefined)
        if (!admit.ok) { sendError(res, 409, admit.code, admit.message); return }
      }
    }
    try {
      let updated
      const patch = {
        ...(status !== undefined ? { status: status as import('../../core/types.js').TaskStatus } : {}),
        ...(phase !== undefined ? { phase: phase as TaskPhase } : {}),
        ...(waitUntil !== undefined ? { wait_until: normalizeDateField(waitUntil) } : {}),
        ...(priority !== undefined ? { priority: priority as TaskPriority } : {}),
        ...(dueDate !== undefined ? { due_date: normalizeDateField(dueDate) } : {}),
        // updateTask treats '' as the clear, so a null marker rides as ''.
        ...(startDate !== undefined ? { start_date: normalizeDateField(startDate) } : {}),
        ...(endDate !== undefined ? { end_date: normalizeDateField(endDate) } : {}),
        ...(project !== undefined ? { project: project as string } : {}),
        ...(patchTitle !== undefined ? { title: patchTitle } : {}),
        ...(tags !== undefined ? { set_tags: tags as string[] } : {}),
        ...(unread !== undefined ? { unread: unread as boolean } : {}),
        ...(watchedAt !== undefined ? { watched_at: normalizeDateField(watchedAt) } : {}),
        ...(backgroundAt !== undefined ? { background_at: normalizeDateField(backgroundAt) } : {}),
        ...(threadsOn !== undefined ? { threads_on: threadsOn as boolean } : {}),
        ...(threadsOnly !== undefined ? { threads_only: threadsOnly as boolean | null } : {}),
        ...(director !== undefined ? { director } : {}),
        // '' = release (updateTask's clear); otherwise the resolved full id.
        ...(parentChanged ? { parent_task_id: parentLink?.leader?.id ?? '' } : {}),
      }
      // description FIRST (not atomic with the main patch — two separate
      // writes). Ordering rationale: updateDescription resolves the same task
      // id and runs plugin content validation, so its likeliest failures
      // (not found / validation) reject BEFORE the main patch touches
      // anything — the error response then truthfully means "nothing was
      // applied", instead of a 500 that silently half-applied the patch.
      if (description !== undefined) {
        // description is not an UpdateTaskInput field — it has its own setter
        // (plugin content validation + push + TASK_UPDATED emit).
        const { versionJudgedHere } = await import('../../core/companion-bases.js')
        const result = await tm.updateDescription(id, description as string, await versionJudgedHere(id, 'description', expectedHash))
        updated = result.task
      }
      if (Object.keys(patch).length > 0) {
        // The acting session rides on the phase event, so a notice this change
        // causes can skip its own author (a leader completing its worker).
        const rawActor = req.headers['x-walnut-caller-sid']
        const actorSid = (Array.isArray(rawActor) ? rawActor[0] : rawActor)?.trim() || undefined
        // A settle of the user's items rides with the close and is put back if it fails (owed-to-user.ts).
        const { closeWithSettle } = await import('../../core/sessions/owed-to-user.js')
        const result = await closeWithSettle(owedSettle, null, () => tm.updateTask(id, patch, { source: 'api', asyncPush: true, ...(actorSid ? { actorSid } : noSessionIsPerson(req) ? { byPerson: true } : {}) }))
        updated = result.task
        if (patch.phase === 'NEED_ACTION') {
          // A person's NEED_ACTION is their own ask (core/sessions/person-needs.ts).
          const { markPersonNeeds } = await import('../../core/sessions/person-needs.js')
          await markPersonNeeds([result.task.id], patch.phase, actorSid)
        }
      }
      if (pinPatch && pinTarget) {
        await applyPinPatch(updated ?? pinTarget, pinPatch)
        updated = await tm.getTask(pinTarget.id)
      }
      // A parent link that was already in place was the only field: nothing to write.
      if (!updated && parentLink) updated = parentLink.current
      if (!updated) {
        // Unreachable given the "at least one field" validation above, but
        // never let a non-null assertion turn a logic slip into a crash.
        sendError(res, 500, 'internal', 'update produced no task row')
        return
      }
      // `placement` (additive): the leader link this PATCH changed. '' = released.
      let placement: {
        parent_task_id: string; parent_title?: string; previous_parent_task_id?: string; previous_parent_title?: string
      } | undefined
      if (parentChanged && parentLink) {
        const { leader, previous } = parentLink
        const previousTitle = previous ? (await tm.getTask(previous).catch(() => undefined))?.title : undefined
        placement = {
          parent_task_id: leader?.id ?? '',
          ...(leader ? { parent_title: leader.title } : {}),
          ...(previous ? { previous_parent_task_id: previous } : {}),
          ...(previousTitle ? { previous_parent_title: previousTitle } : {}),
        }
        // Tell the task's own live session who leads it now. Best effort, off the response path.
        const rawSid = req.headers['x-walnut-caller-sid']
        const callerSid = Array.isArray(rawSid) ? rawSid[0] : rawSid
        const noticeTask = { id: updated.id, title: updated.title, phase: updated.phase }
        const noticeLeader = leader ? { id: leader.id, title: leader.title } : previous ? { id: previous, title: previousTitle } : undefined
        if (noticeLeader) {
          void import('../../core/sessions/adopt-notice.js')
            .then(({ notifyAdoptedTask }) => notifyAdoptedTask({
              kind: leader ? 'adopted' : 'released', task: noticeTask, leader: noticeLeader, callerSid,
            }))
            .catch((err) => log.web.warn('adopt notice could not be sent', {
              taskId: noticeTask.id, error: err instanceof Error ? err.message : String(err),
            }))
        }
      }
      log.web.info('task updated via api-v1', {
        taskId: updated.id, fields: Object.keys(req.body ?? {}),
        ...(titleShortenedFrom ? { titleCutFrom: titleShortenedFrom.length } : {}),
        ...(placement ? { parentTaskId: placement.parent_task_id, previousParentTaskId: placement.previous_parent_task_id } : {}),
      })
      if (titleShortenedFrom && patchTitle !== undefined) {
        const { refineShortTitle } = await import('../../core/sessions/task-title-brake.js')
        void refineShortTitle(updated.id, patchTitle, titleShortenedFrom)
      }
      // `phase_ignored` (additive): a park the main agent's task does not take
      // (org/main-stays-active.ts). The rest of the patch was applied.
      const { isMainAgentTask, MAIN_STAYS_ACTIVE, MAIN_STAYS_ACTIVE_NOTE } = await import('../../core/org/main-stays-active.js')
      // ...or one a task asking the user does not take (user-ask-park.ts).
      const { ASKS_USER_PARK, ASKS_USER_PARK_NOTE, asksUserNow } = await import('../../core/user-ask-park.js')
      const ignoredWhy = phase !== 'WAITING' || updated.phase === 'WAITING' ? undefined
        : isMainAgentTask(updated) ? { reason: MAIN_STAYS_ACTIVE, message: MAIN_STAYS_ACTIVE_NOTE }
        : asksUserNow(updated) ? { reason: ASKS_USER_PARK, message: ASKS_USER_PARK_NOTE }
        : undefined
      const phaseIgnored = ignoredWhy && { phase: 'WAITING', ...ignoredWhy }
      // `title_shortened_from` (additive): the long title the session sent.
      // A session reads in the answer how the task runs (`execution`), as task_get says it.
      const [asked] = callerSidOrOutside(req) ? await (await import('./tasks.js')).enrichTasksWithSessionStatus([updated]) : []
      const runs = asked && (await import('../../ops/task-execution.js')).executionFieldsOf(asked as unknown as Record<string, unknown>)
      res.json({
        task: { ...projectTask(updated), ...runs },
        ...(description !== undefined ? { contentHash: computeContentHash(updated.description ?? '') } : {}),
        ...(userSaid ? { userSaid } : {}),
        ...(titleShortenedFrom ? { title_shortened_from: titleShortenedFrom } : {}),
        ...(placement ? { placement } : {}),
        ...(phaseIgnored ? { phase_ignored: phaseIgnored } : {}),
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const { TextMovedError } = await import('../../core/text-version.js')
      if (err instanceof TextMovedError) {
        const { code, ...now } = err.answer
        sendError(res, 409, code, msg, now)
        return
      }
      // The leader link, when it changed between the check above and the write.
      if (/^Parent task not found/.test(msg)) {
        sendError(res, 404, 'parent_not_found', msg)
        return
      }
      if (/^Ambiguous parent_task_id prefix/.test(msg)) {
        sendError(res, 400, 'bad_request', msg)
        return
      }
      if (/cannot be its own parent/.test(msg)) {
        sendError(res, 400, 'self_parent', msg)
        return
      }
      if (/^Circular reference/.test(msg)) {
        sendError(res, 409, 'circular_parent', msg)
        return
      }
      if (/No task found matching/i.test(msg)) {
        sendError(res, 404, 'not_found', `Task not found: ${id}`)
        return
      }
      if (/Ambiguous ID prefix/i.test(msg)) {
        sendError(res, 400, 'bad_request', msg)
        return
      }
      if (err instanceof tm.ProjectSourceConflictError) {
        sendError(res, 409, 'conflict', msg)
        return
      }
      if (err instanceof tm.InvalidProjectNameError) {
        sendError(res, 400, 'bad_request', msg)
        return
      }
      // The org node check under the write lock (a role set since the check above).
      if (err instanceof OrgNodeDirectorError) {
        sendError(res, err.statusCode, err.code, msg)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/me — who is calling, and where it stands (additive, 2026-09).
//
// The caller is the `x-walnut-caller-sid` header the ops executor stamps. The
// answer is what every "near me" default keys on: `kind` says whether Walnut
// places work from this caller (`worker`) or not (`ask` = a Personal AI
// conversation, `human` = no session id, `external` = an id Walnut does not
// know, `untracked` = a session with no task, `unknown` = a replica, which has
// no session registry to ask). Cheap by design: a registry lookup and one task
// read, no projection export, so a list can ask it before every query.
apiV1Router.get('/me', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { resolveCallerPlacement } = await import('../../core/sessions/caller-placement.js')
    const rawSid = req.headers['x-walnut-caller-sid']
    const me = await resolveCallerPlacement(Array.isArray(rawSid) ? rawSid[0] : rawSid)
    // A paired device (a phone, a signed-in browser) learns which device record
    // is its own, so its settings can mark that row and offer to sign it out.
    const deviceName = (req as Request & { deviceName?: string }).deviceName
    res.json(deviceName ? { ...me, device: { name: deviceName } } : me)
  } catch (err) {
    next(err)
  }
})

/** Each Stop-hook check's deadline: the hook allows five seconds for all of them. */
const STOP_CHECKS_MS = 4_000
/** What is open, by its deadline: under the CLI's 10 s timeout for open_items. */
const OPEN_ITEMS_MS = 8_000
const openItemsLateText = (full: boolean) => `Walnut could not read what is still open for your task in time (the server is busy). ${full ? 'Try open_items again in a minute.' : 'Call open_items with full=true to read it.'}`

// GET /api/v1/me/open — what is still open for the calling session's task:
// unfinished subtasks and pending reply requests both ways, plus the `text`
// block a session reads after its context is compacted (core/sessions/open-items.ts).
// Empty lists and text '' for a caller with no task. Registry + store reads only.
apiV1Router.get('/me/open', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawSid = req.headers['x-walnut-caller-sid']
    // The Stop hook asks only whether a request it holds is still unanswered (unanswered-at-stop.ts).
    // It also names an Ask here question whose answer is not inside its tag (ask-unanswered.ts),
    // from the thread ids the hook read in the session's transcript.
    if (req.query.hook === 'stop') {
      const sid = Array.isArray(rawSid) ? rawSid[0] : rawSid
      const { unansweredAtStop } = await import('../../core/sessions/unanswered-at-stop.js')
      const { askUnansweredAtStop } = await import('../../core/sessions/ask-unanswered.js')
      // And the user's messages in the task's own chat it has owed a while (user-asks.ts).
      const { owedAtStop } = await import('../../core/sessions/user-asks.js')
      // And the reply's card lines: one missing or unread goes back
      // now (org/reply-card-stop.ts; `last_lines` is the reply's last lines as the hook read them).
      // Beside the other checks, never before them: it may take three seconds, and the hook has five for all.
      const { cardLinesAtStop } = await import('../../core/org/reply-card-stop.js')
      // And a reply with no word in his language goes back to be written again; its note is hidden
      // from every chat (sessions/reply-language-stop.ts, `reply_lang` the hook's two counts).
      const { replyLanguageAtStop } = await import('../../core/sessions/reply-language-stop.js')
      // A held reply leaves the user's live chat before the hook hears it, so before its rewrite
      // streams (sessions/reply-sent-back.ts; in memory, quick).
      const { sendReplyBackLive, heldReplyCandidate } = await import('../../core/sessions/reply-sent-back.js')
      // And a turn that took the user's own words and ends on the agent-ack line alone goes back to
      // answer him (sessions/ack-on-person.ts).
      const { ackOnPersonAtStop } = await import('../../core/sessions/ack-on-person.js')
      // The reply the checks judge, as the stream has it now: a late answer takes nothing newer.
      const candidate = await heldReplyCandidate(sid)
      // A stop that follows a hold (`again`, the hook's stop_hook_active): this check alone, so no
      // other check holds a turn twice; `again` in
      // the answer tells the hook this server knew the field.
      if (req.query.again === 'true') {
        const language = await replyLanguageAtStop(sid, req.query.reply_lang, { again: true, live: candidate?.text })
        if (language && !language.kept && sid) await sendReplyBackLive(sid, candidate?.msgId)
        res.json({ stop: language ? { reason: language.reason, again: true } : null })
        return
      }
      // Every check here is classified in tests/core/org/stop-checks-guard.test.ts: with the tag on,
      // none sends a turn back for something a card line can say.
      // Each within its deadline: a check still running then holds nothing this stop, so the hook gets
      // an answer before its own timeout loses all of them (core/sessions/hook-checks-within.ts).
      const { checksWithin } = await import('../../core/sessions/hook-checks-within.js')
      const { values: { requests, asks, owed, cards, language, ack } } = await checksWithin('open items at stop', {
        requests: () => unansweredAtStop(sid),
        asks: () => askUnansweredAtStop(sid, { asked: req.query.asked, answered: req.query.answered }),
        owed: () => owedAtStop(sid),
        cards: () => cardLinesAtStop(sid, req.query.last_lines),
        language: () => replyLanguageAtStop(sid, req.query.reply_lang, { live: candidate?.text }),
        ack: () => ackOnPersonAtStop(sid),
      }, STOP_CHECKS_MS)
      if (language && !language.kept && sid) await sendReplyBackLive(sid, candidate?.msgId)
      // The hidden note goes first: its mark keeps the whole line out of every chat.
      const reason = [language?.reason, ack?.reason, requests?.reason, asks?.reason, owed?.reason, cards?.reason].filter(Boolean).join('\n\n')
      const threads = cards?.reason ? cards.threads : []
      res.json({ stop: reason ? {
        reason, ...(requests ? { requests: requests.requests } : {}), ...(asks ? { asks: asks.asks } : {}), ...(owed ? { owedUser: owed.asks } : {}),
        ...(threads.length ? { threads } : {}),
      } : null })
      // The turn goes on past this reply, which stays in the chat: its decision is his to make now, not at the turn's end.
      if (reason && sid && cards?.waits && (!language || language.kept)) {
        const { askHeldDecisions } = await import('../../core/org/reply-held-decision.js')
        void askHeldDecisions({ sid, reply: candidate?.text, waits: cards.waits })
      }
      return
    }
    const { collectOpenItems, readWordsForCaller } = await import('../../core/sessions/open-items.js')
    if (typeof req.query.words === 'string') {
      // `words`: the caller tells this answer from an older server's, which knows no `words` and sends the open list.
      res.json({ words: req.query.words, text: await readWordsForCaller(Array.isArray(rawSid) ? rawSid[0] : rawSid, req.query.words) })
      return
    }
    // `parts`: the session has compaction hooks of the instructions' own; `part`/`of`: one of them asks.
    const count = (v: unknown, max = INSTRUCTION_HOOK_PARTS_MAX) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= max ? n : undefined }
    const afterCompaction = req.query.hook === 'compact'
    const { checksWithin } = await import('../../core/sessions/hook-checks-within.js')
    const { values: { open } } = await checksWithin('open items', {
      open: () => collectOpenItems(Array.isArray(rawSid) ? rawSid[0] : rawSid, Date.now(), {
        afterCompaction: afterCompaction || req.query.full === 'true',
        full: req.query.full === 'true',
        ...(afterCompaction ? { parts: count(req.query.parts), part: count(req.query.part), of: count(req.query.of),
          wordsParts: count(req.query.words_parts, WORDS_HOOK_PARTS_MAX), wordsPart: count(req.query.words_part, WORDS_HOOK_PARTS_MAX), wordsOf: count(req.query.words_of, WORDS_HOOK_PARTS_MAX),
          moreParts: count(req.query.more_parts, MORE_HOOK_PARTS_MAX), morePart: count(req.query.more_part, MORE_HOOK_PARTS_MAX), moreOf: count(req.query.more_of, MORE_HOOK_PARTS_MAX) } : {}),
      }),
    }, OPEN_ITEMS_MS)
    // What it carries of his words is told only once it is out: a late or broken answer leaves them due with the next message.
    const delivered = open?.delivered
    if (delivered && req.method === 'GET') res.once('finish', () => { void keepStoreWork(delivered()).catch(() => {}) })
    // Late: an answer the caller can use before its own 10 s timeout, saying where the whole one is.
    res.json(open ?? { subtasks: [], moreSubtasks: 0, waitingOn: [], askedOfYou: [], late: true, text: openItemsLateText(req.query.full === 'true') })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/me/task-dir: the calling session's task directory on the host it
// runs on (core/sessions/task-dir-place.ts), made when missing. A session spawned
// before its daemon knew task directories has no $WALNUT_TASK_DIR; this is its way
// to one. 404 for a caller with no task, 409 for a host whose daemon is too old.
apiV1Router.get('/me/task-dir', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { resolveCallerPlacement } = await import('../../core/sessions/caller-placement.js')
    const { ensureTaskDirOnHost } = await import('../../core/sessions/task-dir-place.js')
    const rawSid = req.headers['x-walnut-caller-sid']
    const me = await resolveCallerPlacement(Array.isArray(rawSid) ? rawSid[0] : rawSid)
    if (me.kind !== 'worker' && me.kind !== 'ask') {
      res.status(404).json({ error: 'no task: only a task session has a task directory' })
      return
    }
    const out = await ensureTaskDirOnHost(me.task.id, me.session.host)
    if ('error' in out) { res.status(out.status).json({ error: out.error }); return }
    res.json({ ...out, taskId: me.task.id })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/me/app-state: what plugin Apps share about the calling session's
// task (core/sessions/app-state.ts), whole. Messages into the session already
// carry what changed; this is the full read, and it counts as told.
apiV1Router.get('/me/app-state', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { readAppState } = await import('../../core/sessions/app-state.js')
    const rawSid = req.headers['x-walnut-caller-sid']
    res.json(await readAppState(Array.isArray(rawSid) ? rawSid[0] : rawSid))
  } catch (err) {
    next(err)
  }
})

/** How far GET /sessions looks, nearest ring first. */
type SessionScope = 'folder' | 'project' | 'all'

/** One string field off a projected row, whichever half of the cloud union it
 *  came from (own rows are untyped records). '' = absent. */
function rowField(row: unknown, key: string): string {
  const v = (row as Record<string, unknown> | null | undefined)?.[key]
  return typeof v === 'string' ? v : ''
}

/**
 * Where the CALLING session stands, as one projected row (`you`).
 *
 * The caller is normally in its own list, so the cheap answer is a lookup. It is
 * not always: a lane-bound conversation session, an environment session
 * (triage/cron/hook) and a row a projection budget dropped are all real callers
 * that the list itself excludes, and telling one of them "you are nowhere" would
 * make the folder/project rings unusable from exactly the sessions that want
 * them. The registry still knows, so fall back to it — on the primary only, since
 * a cloud replica has no session registry to consult.
 */
async function resolveCallerSessionRow(
  sid: string,
  rows: ReadonlyArray<{ id: string }>,
): Promise<Record<string, unknown> | null> {
  const listed = rows.find((r) => r.id === sid)
  if (listed) return listed as unknown as Record<string, unknown>
  if (CLOUD_MODE) return null
  const { resolveCaller } = await import('../../core/sessions/session-send-core.js')
  const caller = await resolveCaller(sid).catch(() => null)
  if (caller?.kind !== 'session') return null
  const { projectSession, configuredHostLabels, ownRowsOfConfig } = await import('../../core/session-projection.js')
  const { getTask, listFolderLabels } = await import('../../core/task-manager.js')
  const task = caller.record.taskId
    ? await getTask(caller.record.taskId).catch(() => undefined)
    : undefined
  const labels = await listFolderLabels().catch(() => new Map<string, string>())
  return projectSession(caller.record, task, labels, await configuredHostLabels(), await ownRowsOfConfig()) as unknown as Record<string, unknown>
}

// GET /api/v1/sessions — slim session list for mobile (read-only, additive).
// Same projection pattern as /tasks: primary refreshes inline, cloud serves
// the git-synced sessions/projection.json. Opening/steering a session from
// the companion is Phase 2 (reverse-WS bridge to the primary).
//
// `scope` + `you` (additive 2026-09-10) answer "which sessions are NEAR me".
// An agent that cannot find the session it should talk to reaches for its
// harness's own cross-session messaging instead, so the list has to be able to
// narrow itself: `scope=folder` is the sessions whose task sits in the caller's
// folder, `scope=project` the same project, `all` (the default, so every
// existing client is untouched) the whole list. The caller is identified by the
// `x-walnut-caller-sid` header the ops executor stamps from WALNUT_SESSION_ID.
apiV1Router.get('/sessions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { readSessionProjectionWithAsOf, exportSessionProjection } = await import('../../core/session-projection.js')
    if (!CLOUD_MODE) {
      await exportSessionProjection().catch(() => { /* serve last good file below */ })
    }
    // The companion builds the list from its copy of the Mac's sessions once it is
    // held (stage 2c, core/companion-sessions.ts); else the pushed projection.
    const read = await readSessionProjectionWithAsOf()
    const { copyAsOf } = read
    if (copyAsOf !== null) res.setHeader('x-walnut-copy-as-of', String(copyAsOf))
    // Sessions turned off for the companion, the Mac away: the box's own sessions only, never
    // the Mac's from the projection it keeps for routing (4f; replica/away-kind-reads.ts marks
    // the answer partial).
    const heldBack = await (await import('../../replica/away-kind-reads.js')).companionHoldsSessionsBack()
    const projection = heldBack ? null : read.projection
    // Sessions THIS cloud box owns (cloud.exec) never enter the Mac-authored
    // projection — the exporter is primary-only and that file must keep exactly
    // ONE writer (no content clock: two writers would let git-sync's commit-time
    // LWW replace the whole list). So the union happens HERE, at read time,
    // on the box that holds both halves. Own rows are re-tagged to the cloud host
    // alias by unionOwnedSessions: their stored host is '', which downstream
    // means "the primary box" and would route their sends to the wrong machine.
    let ownRows: Array<Record<string, unknown> & { id: string }> = []
    if (hasCapability('cloud-exec')) {
      try {
        const { cloudExecActive } = await import('../../core/cloud-owned-session.js')
        if (await cloudExecActive()) {
          const { buildSessionProjection } = await import('../../core/session-projection.js')
          ownRows = (await buildSessionProjection()).sessions as unknown as typeof ownRows
        }
      } catch (err) {
        // A failed own-session read degrades to the projection-only list rather
        // than 500ing a read-only endpoint the phone polls.
        log.web.warn('cloud exec: own session list unavailable', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    // The rows hosts that judge their own sessions told this server over its listener door
    // (session-channel/companion-host-ops.ts): none but where that door is open (the bridge-door capability).
    const listened = await import('../../core/session-channel/companion-host-ops.js')
    if (!projection && ownRows.length === 0 && !heldBack && !listened.anyListenedRows()) {
      sendError(res, 503, 'unavailable', 'Session projection not synced yet')
      return
    }
    const { unionOwnedSessions } = await import('../../core/cloud-exec.js')
    const union = unionOwnedSessions(projection?.sessions ?? [], ownRows)
    const all = await listened.joinListenedRows(union) as typeof union

    const asked = typeof req.query.scope === 'string' && req.query.scope ? req.query.scope : 'all'
    if (asked !== 'all' && asked !== 'project' && asked !== 'folder') {
      sendError(res, 400, 'bad_request', `Unknown scope "${asked}": use folder, project, or all`)
      return
    }
    // Resolved against the UNFILTERED list: `you` is orientation, not a result
    // row, so a `status` the caller itself does not match must not erase it.
    const rawSid = req.headers['x-walnut-caller-sid']
    const callerSid = (Array.isArray(rawSid) ? rawSid[0] : rawSid ?? '').trim()
    const you = callerSid ? await resolveCallerSessionRow(callerSid, all) : null

    // The sessions of a plugin's own tasks (Task.plugin_only) live in that plugin's view:
    // not the phone's list, not an agent's session_list.
    const { ambientTestRun } = await import('../../core/test-run.js')
    const hiddenTasks = await (await import('../../core/leader/host-started.js')).pluginOnlyTaskIdsListed({ testViewer: ambientTestRun() !== undefined })
    let sessions = hiddenTasks.size > 0
      ? all.filter((s) => { const taskId = (s as { task_id?: unknown }).task_id; return !(typeof taskId === 'string' && hiddenTasks.has(taskId)) })
      : all
    const status = typeof req.query.status === 'string' ? req.query.status : undefined
    if (status) sessions = sessions.filter((s) => (s as { process_status?: string }).process_status === status)
    if (asked !== 'all' && !you) {
      // A caller Walnut cannot place gets an error, never a silently unfiltered
      // list: "here is everything" read as "here is your folder" is the confident
      // wrong answer this feature exists to remove.
      sendError(res, 400, 'bad_request',
        `scope=${asked} needs a session caller: this request carries no session id Walnut recognises `
        + '(x-walnut-caller-sid), so there is no folder or project to measure from. Call it with scope=all.')
      return
    }
    // A caller whose task sits in no folder has nothing narrower than its
    // project, so the folder ring degrades to the project one instead of
    // answering "no sessions" to a question that had an answer. `scope` in the
    // response is therefore the ring actually APPLIED, not the one asked for.
    const youGroup = rowField(you, 'group_id')
    const scope: SessionScope = asked === 'folder' && !youGroup ? 'project' : asked
    if (you && scope !== 'all') {
      // A session row of an Inbox task may say '' (made before the Inbox was a project) or `Inbox`.
      const youProject = projectOrInbox(rowField(you, 'project')).toLowerCase()
      sessions = sessions.filter((s) => scope === 'folder'
        ? rowField(s, 'group_id') === youGroup
        : projectOrInbox(rowField(s, 'project')).toLowerCase() === youProject)
    }
    res.json({
      sessions,
      ...(you ? { you } : {}),
      scope,
      syncedAt: projection?.exportedAt ?? new Date().toISOString(),
    })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/sessions/:id/transcript?fresh=1&rich=1 — the "open session"
// payload: a slim transcript tail. Default: the sweep-exported file (synced to
// the cloud companion). `fresh=1` (additive) makes the PRIMARY box read the
// session's history right now — this powers the mobile live session view, which
// polls with fresh=1 while open; sweeps alone are 60s-throttled. Cloud boxes
// have no disk/SSH access to sessions and always serve the synced file.
//
// `rich=1` (additive) adds the expanded-card fields (`inputPreview`,
// `thinkingText`, `detailRef`) to the rows. The sweep and the bridge push stay
// slim because neither passes the option; `rich` gates only those fields, so it
// can never move the tail slice or `truncated`.
//
// Every read this route BUILDS (fresh, rich, a page, the cold-start inline build)
// is answered right now and never pushed, so its text rows clip at the live
// budget (16K prose, 48K markup) rather than the pushed tail's 4K: at 4K a long
// reply the phone had watched stream in was cut to its head plus "…" by the
// turn-end refetch (core/sessions/transcript-clip.ts). Only a read served from the
// sweep file keeps 4K.
//
// A RICH REQUEST IS NEVER ANSWERED WITH SLIM ROWS. That is a fix, not a
// simplification, and the version it replaces is worth stating because the
// reasoning sounded right: `rich=1` used to decorate only a tail this route
// BUILT, so a request that hit the sweep-exported file answered without the
// fields — the sweep writes the slim shape and cannot carry them. Measured on a
// live box, the same URL modulo `fresh` answered `?rich=1` with 0 of 102 rows
// carrying `thinkingText` and `?fresh=1&rich=1` with 39 of 106. Whether a
// client's drawer had any content at all therefore depended on cache warmth,
// which is not a behaviour anyone can code against: it sent a careful reviewer
// off to file two defects about fields the primary "does not produce".
//
// So on the primary, `rich=1` implies the same live build `fresh=1` does. What
// that costs, exactly: the phone never asks for one, because it drops `rich`
// unless it is already sending `fresh` (WalnutAPI.sessionTranscriptPath) — its
// two-phase open still opens on a plain disk read. And the build itself is 3.1ms
// p50 under the reader's 4 MB ceiling; the real cost is a remote session's daemon
// read, which `fresh=1` was already paying on the very next call.
//
// Two paths still cannot produce the fields — a build that throws (unreachable
// session, so the exported file is served instead) and a cloud replica, whose
// bridge builder is a separate slim implementation. Neither may lie about it, so
// the response carries `rich: true|false` saying whether these rows actually have
// the fields. A client reads that instead of inferring from cache warmth.
//
// PAGING (additive, 2026-10): `before=<ISO timestamp>` answers the page of rows
// strictly older than the oldest one the client holds, `visible=<n>` extends
// the slice back until it holds n rows a reader sees as text, and
// `since=<ISO timestamp>` extends it back to the newest row the client holds so
// a refetch always overlaps it (see BuildTranscriptOptions). Pages are built on
// the primary only, and a rich answer built that way says `pageable: true`
// (beside `rich`, so a default answer stays exactly the builder's output), which
// is how a client knows it may ask for an older page. A replica relays a rich or
// `before` read to the primary and answers with its build
// (session-transcript-relay.ts). A `before` read is NEVER answered from the
// exported file, which serves the newest tail: a client prepending that as
// "older" rows would duplicate the conversation. When the primary cannot answer
// it, the replica reads the session's file on its host over the bridge in a
// window that grows until it holds rows strictly older than `before`
// (transcript-tail-window.ts), and only past its largest window says 503.
// A page of a session a linked host runs and judges is asked of that host first,
// the newest and every older one, which builds it as the primary does
// (session-stream-v1.ts buildTranscriptViaBridge): one builder's rows and cursors.
// An older page that host does not give in time is a 503 to retry, never the
// file's tail in its place (its rows and times are another builder's).
apiV1Router.get('/sessions/:id/transcript', async (req: Request, res: Response, next: NextFunction) => {
  try {
    /** When this read began: what ran before a read of the session's host counts toward the phone's one wait. */
    const readBeganAt = Date.now()
    const { readSessionTranscript, exportSessionTranscripts, buildSessionTranscript, TRANSCRIPT_VISIBLE_MAX } = await import('../../core/session-projection.js')
    const { isTranscriptCursor: isTime, isTranscriptRowId, markSinceFromRows } = await import('./session-transcript-relay.js')
    const sessionId = paramStr(req.params.id)
    /** The primary holds the session, this box only copies: false on the primary, and for a session the companion runs itself. */
    const relayed = await (await import('./v1-control-relay.js')).relaysToPrimary(sessionId)
    const wantFresh = req.query.fresh === '1'
    const wantRich = req.query.rich === '1'
    // A session's own call (an agent's task_history) builds in that session's slots; the app's never waits.
    const callerId = req.get('x-walnut-caller-sid')?.trim()
      || (req.get(CALLER_KIND_HEADER) === 'automation' ? 'automation' : undefined)
    const transcriptCaller: { id: string; where?: string } | undefined = callerId ? { id: callerId } : undefined
    /** The session's host, for the answer of a page that came too late. */
    let sessionHost: string | undefined
    const rawBefore = typeof req.query.before === 'string' ? req.query.before : undefined
    if (rawBefore !== undefined && !isTime(rawBefore)) {
      sendError(res, 400, 'invalid_before', 'before must be an ISO-8601 timestamp')
      return
    }
    const rawSince = typeof req.query.since === 'string' ? req.query.since : undefined
    if (rawSince !== undefined && !isTime(rawSince)) {
      sendError(res, 400, 'invalid_since', 'since must be an ISO-8601 timestamp')
      return
    }
    const rawVisible = typeof req.query.visible === 'string' ? Number(req.query.visible) : undefined
    const visible = rawVisible !== undefined && Number.isInteger(rawVisible) && rawVisible > 0
      ? Math.min(rawVisible, TRANSCRIPT_VISIBLE_MAX)
      : undefined
    // The place of the row the page ends before (BuildTranscriptOptions.beforeId), with `before` only.
    const rawBeforeId = typeof req.query.beforeId === 'string' ? req.query.beforeId : undefined
    if (rawBeforeId !== undefined && (rawBefore === undefined || !isTranscriptRowId(rawBeforeId))) {
      sendError(res, 400, 'invalid_before_id', 'beforeId is a row id (msgId) and goes with before')
      return
    }
    const wantIds = req.query.ids === '1'
    // Passed to BOTH inline builds below, so a tail is never rich on one path and
    // slim on the other. `{ rich: false }` is the bare buildSessionTranscript
    // (sessionId) both sites called before, except that `live` clips text at the
    // live budget: `rich` gates only the two fields, never the tail slice or
    // `truncated`.
    //
    // ONE build per request, and that is load-bearing rather than tidy. The first
    // version of this route got the fields by ALSO building with `{ full: true }`
    // and harvesting from it, because `full` was the only flag that produced them.
    // Measured end to end over HTTP (n=40, session JSONLs): fine under the
    // reader's 4 MB ceiling (3.1 → 5.2 ms p50, zero extra reads — the mtime parse
    // cache serves the second call), but OVER it the reads double (19.9 → 29.7 ms
    // p50, 3.99 → 7.98 MiB per request) because readSessionHistoryTailWindow
    // deliberately writes no cache entry. Those are DAEMON reads, so on a remote
    // host it ships the same 4 MB across the tunnel twice per phone refetch.
    // `rich` exists so this route never has to do that; keep it at one build.
    const buildOpts = {
      rich: wantRich,
      live: true,
      ...(wantIds ? { ids: true } : {}),
      ...(rawBefore ? { before: rawBefore } : {}),
      ...(rawBeforeId ? { beforeId: rawBeforeId } : {}),
      ...(visible ? { visible } : {}),
      ...(rawSince ? { since: rawSince } : {}),
      // Each message whole, not clipped at the phone's row bound. Only a build on this box honours it: a page read
      // through another one keeps the bound its frames need.
      ...(req.query.whole === '1' ? { wholeText: true } : {}),
    }
    // Same safe-id alphabet readSessionTranscript enforces (ids land in filenames).
    const safeId = /^[A-Za-z0-9_-]+$/.test(sessionId)
    /**
     * Answer, saying whether these rows carry the rich fields.
     *
     * The flag rides ONLY a rich request, which keeps the default answer
     * byte-for-byte what the bare builder produces (a property this route's tests
     * pin, and the thing that makes the sweep, the bridge push and this read one
     * shape). A client that did not ask has nothing to learn from it.
     */
    const send = (body: object, rich: boolean, pageable: boolean): void => {
      // Only a pageable answer is built with the cursors; any copy says from its rows whether it reaches `since`.
      if (rawSince && !pageable) body = markSinceFromRows(body as { messages?: unknown; sinceReached?: boolean }, rawSince)
      res.json(wantRich ? { ...body, rich, ...(pageable ? { pageable: true } : {}) } : body)
    }
    const answer = (body: object, rich: boolean, pageable = false): void => {
      // Progress lines in another language than the user's Reply language are no row of the phone's
      // as written (lib/reply-language-live.ts stepMissesScript): his setting names the progress lines
      // too. Each shows translated (core/sessions/step-translate.ts, waited for at most
      // STEP_TRANSLATE_WAIT_MS), or not at all. A session's own read (task_history, which names its
      // caller) keeps them as written: an agent reads the whole record.
      const rows = (body as { messages?: unknown }).messages
      const script = liveHoldScript()
      if (!Array.isArray(rows) || !script || req.get('x-walnut-caller-sid')) { send(body, rich, pageable); return }
      const typed = rows as Array<{ role: string; text: string; kind?: string }>
      const texts = offLanguageStepTexts(typed, script)
      if (texts.length === 0) { send(body, rich, pageable); return }
      void translateSteps(texts, STEP_TRANSLATE_WAIT_MS)
        .catch(() => new Map<string, string>())
        .then((got) => send({ ...body, messages: withoutOffLanguageStepRows(typed, script, (t) => got.get(t) ?? translatedStep(t)) }, rich, pageable))
        .catch(next)
    }
    // Just-created session (record seeded, CLI not spawned yet — no pid, no
    // outputFile): there is nothing to read, so answer 200-empty immediately.
    // Without this, the non-fresh read 404s AND triggers a pointless full
    // transcript sweep (~350ms), and fresh=1 burns ~400ms scanning for a JSONL
    // that doesn't exist — the mobile app polls this exact window right after
    // POST /sessions. The predicate (and the reasoning behind each of its
    // conditions) lives in isPreSpawnSession, shared with the lane read above.
    // For a session the primary holds there is no record here to consult, so the window
    // is answered further down (the launch seed).
    if (!relayed && safeId) {
      const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
      const record = await getSessionByClaudeId(sessionId)
      sessionHost = record?.host || undefined
      if (transcriptCaller && sessionHost) {
        // The host builds only the pages of sessions it judges (host-history-reads.ts viaJudgingHost).
        const { readGoesToHost } = await import('../../core/sessions/host-history-reads.js')
        if (await readGoesToHost(sessionId, sessionHost, [])) transcriptCaller.where = sessionHost
      }
      if (record && isPreSpawnSession(record)) {
        // Keep this shape in sync with buildSessionTranscript's SessionTranscript
        // output — the iOS client decodes it strictly. `rich: true` on an empty
        // list is not a claim about fields; it says no row is missing them.
        answer({ version: 1, sessionId, exportedAt: new Date().toISOString(), truncated: false, messages: [] }, true)
        return
      }
    }
    if (relayed && (wantRich || rawBefore !== undefined)) {
      if (!safeId) {
        sendError(res, 404, 'not_found', `No transcript for session: ${sessionId}`)
        return
      }
      // The phone reads the replica, but only the primary can build a page (and the
      // rich fields): relay, and answer with the primary's own build.
      // A session its host judges is not asked of a Mac that is away or slow (hostRunSkipsMac): the
      // newest page then comes from below at once (a fresh read from the host's bridge, else the
      // copy). An older page, which only the Mac builds, says why it is not here: at once for a Mac
      // that is away or announced a restart; a Mac only suspected (one cheap read unanswered) is
      // still asked, since nothing else can answer it.
      const [{ relayTranscriptToPrimary }, { hostRunSkipsMac }] = await Promise.all([import('./session-transcript-relay.js'), import('../../core/session-channel/companion-host-ops.js')])
      const macIs = await hostRunSkipsMac(sessionId)
      const skipsMac = macIs !== null && (rawBefore === undefined || macIs !== 'suspect') ? macIs : null
      const viaMac: import('./session-transcript-relay.js').RelayedTranscript = skipsMac
        ? { ok: false, reason: `the session's host judges it and the Mac is ${skipsMac === 'away' ? 'away' : 'not answering'}` }
        : await relayTranscriptToPrimary(sessionId, {
          rich: wantRich,
          ...(wantIds ? { ids: true } : {}),
          ...(rawBefore ? { before: rawBefore } : {}),
          ...(rawBeforeId ? { beforeId: rawBeforeId } : {}),
          ...(rawSince ? { since: rawSince } : {}),
          ...(visible ? { visible } : {}),
        })
      // An empty newest page is not an answer the replica can trust over its own
      // copies (the primary builds empty for a session whose JSONL is gone, and
      // the synced file may still hold it), so it falls through below.
      const rows = viaMac.ok ? viaMac.body.messages as unknown[] : []
      if (viaMac.ok && (rawBefore !== undefined || rows.length > 0)) {
        answer(viaMac.body, wantRich, true)
        return
      }
      if (rawBefore !== undefined) {
        // The session's host builds the older page as it built the newest (the same rows and
        // cursors); for a session whose pages no host builds, its own file on its host holds the
        // older rows too: a page its tail reaches is answered from there (rows strictly older
        // than `before`, so nothing is prepended twice).
        if (wantFresh) {
          const { buildTranscriptViaBridge, freshReadBudgetMs } = await import('./session-stream-v1.js')
          const older = await buildTranscriptViaBridge(sessionId, {
            rich: wantRich,
            ...(wantIds ? { ids: true } : {}),
            before: rawBefore,
            ...(rawBeforeId ? { beforeId: rawBeforeId } : {}),
            ...(visible ? { visible } : {}),
          }, freshReadBudgetMs(Date.now() - readBeganAt)).catch(() => null)
          if (older?.ok) {
            answer(older.transcript, older.rich === true, true)
            return
          }
          if (older?.why === 'host_page') {
            // The host that builds this session's pages gave none this time: a retry asks it again.
            res.status(503).json({ error: { code: 'page_unavailable', message: 'This session\'s machine did not give the older messages in time; retry shortly', retryAfter: 1 } })
            return
          }
        }
        // The Mac answered and could not read the session: never "the Mac cannot be reached", which
        // sends the reader to look at a Mac that is fine. Its machine away is said in that machine's name.
        const answered = viaMac.ok ? undefined : viaMac.answered
        if (answered) {
          if (answered.code === HOST_RECONNECTING) sendError(res, 503, HOST_RECONNECTING, keptOnThatMachine(answered.message))
          else sendError(res, 503, 'page_unavailable', 'The session could not be read right now')
          return
        }
        // The Mac may be heard already and not lead this session's host yet: "cannot be reached" was not true then.
        sendError(res, 503, 'page_unavailable', skipsMac === 'away'
          ? 'Older messages are read from the Mac, which is away or not connected to this session\'s machine yet'
          : skipsMac
            ? 'Older messages are read from the Mac, which is not answering right now; retry shortly'
            : 'Older messages are read from the Mac, which cannot be reached right now')
        return
      }
    }
    /** Why this read's build threw, for the answer that says it could not be read. */
    let failedWith: unknown
    const noteFailed = (err: unknown): void => { failedWith = err ?? new Error('unknown read failure') }
    if (rawBefore !== undefined) {
      if (!safeId) {
        sendError(res, 404, 'not_found', `No transcript for session: ${sessionId}`)
        return
      }
      // An older page has no saved copy to fall back to: past the deadline it says so in time.
      // The build goes on and is kept for the retry, which joins it (transcript-page-share.ts).
      const share = await import('../../core/transcript-page-share.js')
      // A page being built or kept is joined, which builds nothing: it takes no slot.
      const joins = share.pageIsSettled(rawBefore) && share.pageHeld(share.pageKey(sessionId, { ...buildOpts }))
      const page = await buildTranscriptWithin(() => buildSessionTranscript(sessionId, buildOpts), share.pageDeadlineMs(req.query.wait, FRESH_READ_DEADLINE_MS), joins ? undefined : transcriptCaller, noteFailed)
      // retryAfter marks the miss a retry can fix: the build goes on (a failed one is not kept); a
      // read that got no slot built nothing, and its retry asks for one again.
      if (page === 'timeout' || page === 'busy') {
        markLateRead(req, res, sessionHost, page)
        // 'busy': never started, for the slots were taken; said so, so an agent reads fewer at once.
        const message = page === 'busy'
          ? 'This read did not start in time: it waited behind other transcript reads running now. Read fewer at once, and retry shortly'
          : 'The session could not be read in time; retry shortly'
        res.status(503).json({ error: { code: 'page_unavailable', message, retryAfter: 1 } })
      } else if (page === 'failed') await sendSessionReadFailed(res, sessionId, failedWith, { code: 'page_unavailable', message: 'The session could not be read right now' })
      else answer(page, wantRich, true)
      return
    }
    // `fresh=1` ASKS for a live read; `rich=1` NEEDS one, because the exported file
    // is written in the slim shape and can never carry the fields. Answering a rich
    // request from it is what made the response depend on cache warmth.
    /** Set when the fresh/rich build below ran, so the fallback never builds twice. */
    let builtOnce = false
    /** The fresh/rich build threw: the session's host or file could not be read now. */
    let freshFailed = false
    /** The fresh read asked for missed its deadline or failed: the copy served instead says so. */
    let freshMissed: 'slow_source' | 'source_failed' | undefined
    /** A window of the session's stream file that was cut and held no row: answered only where there is no copy to serve. */
    let freshEmptyWindow: Record<string, unknown> | undefined
    if ((wantFresh || wantRich) && !relayed && safeId) {
      builtOnce = true
      const built = await buildTranscriptWithin(() => buildSessionTranscript(sessionId, buildOpts), FRESH_READ_DEADLINE_MS, transcriptCaller, noteFailed)
      if (built === 'timeout' || built === 'busy' || built === 'failed') {
        // Unreachable session or a slow host: fall back to the exported file, marked.
        freshFailed = true
        if (wantFresh) freshMissed = built === 'failed' ? 'source_failed' : 'slow_source'
      } else if (wantFresh || built.messages.length > 0) {
        // A rich request must never cost the caller the ARCHIVE. The builder answers
        // an EMPTY transcript rather than throwing for a session it cannot read (a
        // stopped one whose JSONL is gone), and for those the exported file is the
        // only copy of the conversation left. `fresh=1` keeps its existing meaning —
        // the caller asked for live, and empty is live — but the build that `rich=1`
        // implies falls through to the file, which then answers `rich: false`.
        answer(built, wantRich, true)
        return
      }
    }
    if (wantFresh && relayed && safeId) {
      // Cloud fresh path: the session's host builds the page where it runs and judges
      // the session; else read the live jsonl over the daemon bridge, bounded by the
      // bridge request's own deadline (a slow host's read still lands) and by the read's
      // whole budget (session-stream-v1.ts FRESH_VIA_HOST_BUDGET_MS). Falls back to
      // the git-synced file when it gives nothing, and a copy served for a live read
      // that was asked of a host and did not come says it is the copy, as on the
      // primary: a phone must never take it for the fresh rows and drop a reply it
      // just showed (2026-12-08). Where no live read applies, the copy is unmarked.
      const { buildTranscriptViaBridge, freshReadBudgetMs } = await import('./session-stream-v1.js')
      // The page asked for (`since`, `visible`): the host builds that page, and the tail window
      // grows until it holds it, so the answer reaches back to what the phone holds
      // (core/sessions/transcript-tail-window.ts). `rich` and `ids` are the host's page's only.
      const viaBridge = await buildTranscriptViaBridge(sessionId, {
        rich: wantRich,
        ...(wantIds ? { ids: true } : {}),
        ...(rawSince ? { since: rawSince } : {}),
        ...(visible ? { visible } : {}),
      }, freshReadBudgetMs(Date.now() - readBeganAt)).catch(() => null)
      if (viaBridge?.ok) {
        // A page the session's host built is the Mac's own build, but for the `thread` of
        // a row, which a host cannot say: `rich` as asked.
        // A replica's bridge builder is a separate slim implementation, so a rich
        // request gets a truthful `rich: false` there rather than a silent slim
        // answer. The row's `detailRef` is what the drawer falls back to (the
        // detail read relays to the primary), and absent that, the excerpt.
        // Either pages: an older page is relayed to the Mac, or read from the session's file (above).
        answer(viaBridge.transcript, viaBridge.rich === true, true)
        return
      }
      freshMissed = viaBridge?.missed
      freshEmptyWindow = viaBridge?.emptyWindow
    }
    let transcript = await readSessionTranscript(sessionId)
    /** The sweep file is slim by definition; only an inline build can be rich. */
    let builtRich = false
    if (!relayed && safeId) {
      // Primary box: the sweep may simply not have run yet, for a live session or
      // for one that just ended (a leader reads its subtask's result the moment it
      // completes, and this read 404'd). Build just THIS session inline (one read)
      // and kick the full sweep in the background — awaiting the sweep here meant
      // one iOS poll waited out N serial daemon reads.
      //
      // A stopped session's exported tail is its archive, but one written before
      // the session ended lacks its last turn (archivePredatesEnd), so that one is
      // rebuilt too. A stopped session's build counts only with rows in it:
      // buildSessionTranscript answers EMPTY (not an error) for a session whose
      // JSONL is gone, so an empty build keeps the archive, and with no archive the
      // v1 contract keeps unknown ids AND dead sessions with nothing to read at 404.
      const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
      const { archivePredatesEnd } = await import('../../core/session-projection.js')
      const record = await getSessionByClaudeId(sessionId)
      const alive = record?.process_status === 'running' || record?.process_status === 'idle'
      //
      // A copy with no rows is no copy: the sweep can pass a session in the moment before its first
      // line is on disk, and that copy then answered for it until the next sweep, or for good once
      // it had stopped. It is read again now, and answers only when there is still nothing.
      const stale = !!transcript && !!record
        && (transcript.messages.length === 0 || (!alive && archivePredatesEnd(transcript, record.lastActiveAt)))
        && staleRefreshMissed.get(sessionId) !== record.lastActiveAt
      if (record && !transcript && freshFailed) {
        // The fresh/rich read (the phone's first page) of a known session whose host
        // cannot be read now, with no exported copy to fall back to: the same answer
        // the plain read gives, never 404, which a client reads as "no transcript".
        if (failedWith !== undefined) await sendSessionReadFailed(res, sessionId, failedWith, { code: 'transcript_unavailable', message: 'The session could not be read right now; retry shortly' })
        else sendError(res, 503, 'transcript_unavailable', 'The session could not be read in time; retry shortly')
        return
      }
      if (record && (!transcript || stale) && !builtOnce) {
        const built = await buildTranscriptWithin(
          () => buildSessionTranscript(sessionId, buildOpts),
          stale ? STALE_REFRESH_DEADLINE_MS : TRANSCRIPT_READ_DEADLINE_MS,
          transcriptCaller,
          noteFailed,
        )
        // No slot in time ('busy') says nothing of the session: the app's next open may refresh it.
        if (stale && built !== 'busy' && (typeof built === 'string' || built.messages.length === 0)) {
          if (staleRefreshMissed.size >= STALE_REFRESH_MISSED_MAX) staleRefreshMissed.clear()
          staleRefreshMissed.set(sessionId, record.lastActiveAt)
        }
        if ((built === 'timeout' || built === 'busy' || built === 'failed') && !transcript) {
          // A known session that could not be read now is not "no transcript".
          if (built === 'failed') await sendSessionReadFailed(res, sessionId, failedWith, { code: 'transcript_unavailable', message: 'The session could not be read right now; retry shortly' })
          else sendError(res, 503, 'transcript_unavailable', 'The session could not be read in time; retry shortly')
          return
        }
        if (built !== 'timeout' && built !== 'busy' && built !== 'failed' && (alive || built.messages.length > 0)) {
          transcript = built
          builtRich = wantRich
        }
      }
      // The export is the primary's alone: the companion's own sessions never enter it (core/cloud-owned-session.ts).
      if ((!transcript || stale) && runsSessions()) exportSessionTranscripts().catch(() => { /* background; throttled internally */ })
    }
    if (!transcript && relayed && safeId) {
      // Replica just launched this session itself (launch-seed hit): the
      // synced transcript file and the projection both lag the launch by
      // minutes, and the bridge jsonl may not exist yet either. Serve the
      // same 200-empty the primary serves for its awaiting_spawn window —
      // a 404 here made the phone's just-opened conversation view error out
      // on a perfectly healthy session (2026-08-07).
      const { getLaunchSeed } = await import('../../core/sessions/launch-seed.js')
      if (getLaunchSeed(sessionId)) {
        answer({ version: 1, sessionId, exportedAt: new Date().toISOString(), truncated: false, messages: [] }, true)
        return
      }
    }
    if (!transcript && freshEmptyWindow) {
      // No copy to serve in its place: the window's own answer, no rows and `truncated`.
      answer(freshEmptyWindow, false)
      return
    }
    if (!transcript && safeId) {
      const [{ fromOwnMachine }, { startedOnOwnMachine }] = await Promise.all([import('../../replica/companion-own-reads.js'), import('../../core/leader/own-started.js')])
      const startedHere = await startedOnOwnMachine(sessionId)
      if (startedHere || await fromOwnMachine(req)) {
        // Asked by a session on this box's own machine, or of a session started there, with no copy here:
        // a session that runs there is read from its own stream (a fresh read did already). One that runs
        // elsewhere is the primary's to read: "no transcript" would say it has none.
        const { buildTranscriptViaBridge, freshReadBudgetMs } = await import('./session-stream-v1.js')
        const own = wantFresh ? null : await buildTranscriptViaBridge(sessionId, {
          rich: wantRich, ...(wantIds ? { ids: true } : {}), ...(rawSince ? { since: rawSince } : {}), ...(visible ? { visible } : {}),
        }, freshReadBudgetMs(Date.now() - readBeganAt)).catch(() => null)
        if (own?.ok) { answer(own.transcript, own.rich === true, true); return }
        if (startedHere) { sendError(res, 503, 'transcript_unavailable', 'The session could not be read right now; retry shortly'); return }
        const { NeedsLeaderError } = await import('../../core/replication/needs-leader.js')
        throw new NeedsLeaderError('session_on_mac', 'This conversation is not in the copy here and its session\'s machine did not give it; your Mac reads it.')
      }
    }
    if (!transcript) {
      sendError(res, 404, 'not_found', `No transcript for session: ${sessionId}`)
      return
    }
    // A fresh read that missed its deadline says the rows are the saved copy, and how old.
    if (freshMissed) {
      answer({ ...transcript, degraded: degradedMark(transcript.exportedAt, freshMissed) }, false)
      return
    }
    // An inline build here is the same primary read the fresh path makes, so it pages too.
    answer(transcript, builtRich, builtRich)
  } catch (err) {
    next(err)
  }
})

// ─── GET /api/v1/activity/detail?ref=…&part=…&offset=… (additive) ───────────
//
// The whole text behind ONE expanded `kind:'tool'` / `kind:'thinking'` row, on
// demand. The rows themselves stay excerpts on both list reads
// (`/sessions/:id/transcript`, `/conversations/:id/messages`) because they ride a
// ~100-row page a phone refetches at every turn end — inlining full reasoning
// blocks measured ~150KB per read, per turn, over cellular. A drawer that opens
// to "see everything" is one tap, once, so it fetches instead.
//
// `ref` is the row's own `detailRef` and nothing else: it names a session, a
// message id, and the slot inside that message (core/activity-detail.ts explains
// why those three survive a re-read and why a row's position does not). No agent
// or conversation id is needed, which is what lets ONE route serve both surfaces.
//
// Degradation, in the order a client meets them, and one of them is deliberately
// NOT a 404: `410 detail_gone` says the row can no longer be resolved (rewound,
// compacted, or aged out of a whale's bounded read window). 404 on this path can
// only mean "this server has no such route", i.e. a box older than this feature —
// and those two need different client behaviour (hide the affordance vs. tell the
// user the text is gone), which a shared 404 would make indistinguishable, since an
// unknown route answers 404 with a DIFFERENT body shape nobody should have to sniff.
// The rest: 400 for a ref this box did not mint, 503 when the source could not be
// read in time. All of them leave the client on the excerpt it already has.
//
// THIS ROUTE NEVER ANSWERS 404. Keep it that way.
const ACTIVITY_DETAIL_DEADLINE_MS = 10_000
/** The read can cross the bridge to the primary; give it the local budget + slack. */
const ACTIVITY_DETAIL_RELAY_TIMEOUT_MS = ACTIVITY_DETAIL_DEADLINE_MS + 5_000

/** Query → resolver options, or an error message for a 400. */
function parseActivityDetailQuery(
  query: Request['query'],
): { part?: 'reasoning' | 'input' | 'result'; offset: number } | string {
  const partRaw = typeof query.part === 'string' ? query.part : ''
  if (partRaw && partRaw !== 'reasoning' && partRaw !== 'input' && partRaw !== 'result') {
    return `Unknown part: ${partRaw} (expected reasoning, input or result)`
  }
  const part = partRaw ? partRaw as 'reasoning' | 'input' | 'result' : undefined
  if (query.offset === undefined) return { ...(part ? { part } : {}), offset: 0 }
  const offset = Number(query.offset)
  if (!Number.isSafeInteger(offset) || offset < 0) return 'offset must be a non-negative integer'
  // A paging read must say WHICH section it is paging: the same offset means a
  // different place in a tool row's input than in its result, and answering both
  // from one cursor would silently interleave two streams.
  if (!part) return 'offset requires part=reasoning|input|result'
  return { part, offset }
}

apiV1Router.get('/activity/detail', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { parseActivityRef, resolveActivityDetail } = await import('../../core/activity-detail.js')
    const ref = parseActivityRef(typeof req.query.ref === 'string' ? req.query.ref : '')
    if (!ref) {
      sendError(res, 400, 'bad_request', 'ref must be a row detailRef minted by this server')
      return
    }
    const opts = parseActivityDetailQuery(req.query)
    if (typeof opts === 'string') {
      sendError(res, 400, 'bad_request', opts)
      return
    }
    if (await (await import('./v1-control-relay.js')).relaysToPrimary(ref.sessionId)) {
      // A replica has no session record and no way to reach the JSONL, exactly as
      // for the lane message read — so it relays rather than inventing an answer.
      // An older primary that does not know the action answers needs_upgrade,
      // which lands here as 503: retryable, and the client keeps its excerpt.
      const { callPrimaryControl } = await import('./v1-control-relay.js')
      const outcome = await callPrimaryControl(
        'server.activity.detail', '__server__',
        { ref: typeof req.query.ref === 'string' ? req.query.ref : '', ...opts },
        ACTIVITY_DETAIL_RELAY_TIMEOUT_MS,
      )
      if (!outcome.ok) {
        // The Mac answered: its session's machine away is said in that machine's name, as above.
        const { failure } = outcome
        if (failure.kind === 'error' && failure.code === HOST_RECONNECTING) sendError(res, 503, HOST_RECONNECTING, keptOnThatMachine(failure.message))
        else if (failure.kind === 'error') sendError(res, 503, 'unavailable', 'The session transcript could not be read — try again')
        else sendError(res, 503, 'unavailable', `The primary could not be reached: ${failure.kind}`)
        return
      }
      if (outcome.result.found !== true) {
        sendError(res, 410, 'detail_gone', 'This row is no longer in the session transcript')
        return
      }
      res.json(outcome.result.detail)
      return
    }
    const bail = deadline(ACTIVITY_DETAIL_DEADLINE_MS)
    try {
      // A read that THROWS is a reachability failure, not a server fault: the host is
      // unknown or its daemon is down, and the honest answer is the same 503 a timeout
      // gets (retryable, client keeps its excerpt). A 500 told the client "this server
      // is broken" for a session that is merely unreachable — the errno-as-answer
      // mistake this codebase has a rule against. A host away says so; any other
      // failure is logged at error level, so a genuine bug in the resolver is still
      // loud for us rather than hidden behind the 503.
      let detail: Awaited<ReturnType<typeof resolveActivityDetail>> | 'timeout'
      try {
        detail = await Promise.race([resolveActivityDetail(ref, opts), bail.promise])
      } catch (err) {
        await sendSessionReadFailed(res, ref.sessionId, err, { code: 'unavailable', message: 'The session transcript could not be read — try again', level: 'error' })
        return
      }
      if (detail === 'timeout') {
        sendError(res, 503, 'unavailable', 'Reading the session transcript timed out — try again')
        return
      }
      if (!detail) {
        sendError(res, 410, 'detail_gone', 'This row is no longer in the session transcript')
        return
      }
      res.json(detail)
    } finally {
      bail.cancel()
    }
  } catch (err) {
    next(err)
  }
})

/**
 * PRIMARY side of `server.activity.detail` — the same resolve the local route
 * does, so the two boxes can never answer one drawer differently.
 *
 * `found: false` rather than a thrown error: a missing row is an ordinary outcome
 * (the transcript was rewound or compacted) and the replica has to tell it apart
 * from "the relay failed", which is the difference between the client dropping the
 * fetch and retrying it.
 */
export async function handlePrimaryActivityDetailRelay(
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { parseActivityRef, resolveActivityDetail } = await import('../../core/activity-detail.js')
  const ref = parseActivityRef(typeof params.ref === 'string' ? params.ref : '')
  if (!ref) return { found: false }
  const part = params.part === 'reasoning' || params.part === 'input' || params.part === 'result'
    ? params.part
    : undefined
  const offset = Number.isSafeInteger(params.offset) && (params.offset as number) >= 0
    ? params.offset as number
    : 0
  const detail = await resolveActivityDetail(ref, { ...(part ? { part } : {}), offset })
    .catch(async (err: unknown) => { throw await sessionHostAway(ref.sessionId, err) ?? err })
  return detail ? { found: true, detail: detail as unknown as Record<string, unknown> } : { found: false }
}

// ─── Client logs (additive) — mobile apps upload diagnostic logs ───────────
//
// TestFlight builds can't be attached to with a debugger; this lets the app
// push its structured log buffer so issues can be diagnosed server-side.
// Files land in PHONE_LOG_DIR/<device>-<day>.log as JSON lines: the kept log dir
// (~/.local/state/open-walnut/logs/ios-client, src/lib/kept-log-dir.ts), which a reboot does
// not empty. /tmp/open-walnut/ios-client is a link to it.
//
// The iOS app runs in FULL-DUMP mode (every level, every subsystem, batched
// every ~45s, gzipped), so this route is a firehose by design and the caps
// below are the only thing bounding it. Two consequences worth knowing:
//
//  - Bodies arrive `Content-Encoding: gzip`. express.json() inflates those
//    transparently, so nothing here needs to change — but the size limit that
//    matters is the DECOMPRESSED one (express.json({ limit: '15mb' })).
//  - Any line from the `freeze` / `crash` subsystem is an INCIDENT: it raises a
//    bus event + a deduped notification so it surfaces on the console bell
//    instead of waiting for someone to grep the file (see
//    core/notifications/client-incidents.ts). Ingest still succeeds if that
//    fails — losing the client's log to a bell failure would be worse.

// DERIVED FROM the constants, never hardcoded. A literal /tmp/open-walnut/ios-client path
// escaped the per-worker runtime-dir isolation (tests/setup/runtime-dir-isolation.ts
// redirects WALNUT_DAEMON_DIR, and with it LOG_DIR and KEPT_LOG_DIR), so every ingest test
// appended its fixtures to the PRODUCTION forensics dir. The reader
// (core/observability/bug-report.ts) uses the same PHONE_LOG_DIR.
const CLIENT_LOG_MAX_LINES = 5000
/** Per device+day rotate guard. Full-dump traffic is ~2-6 MB/day gzipped-on-wire
 *  but lands expanded on disk, so this holds several heavy days. */
const CLIENT_LOG_MAX_FILE_BYTES = 64 * 1024 * 1024

apiV1Router.post('/client-logs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const device = typeof req.body?.device === 'string' ? req.body.device : 'unknown'
    const appVersion = typeof req.body?.appVersion === 'string' ? req.body.appVersion : ''
    const os = typeof req.body?.os === 'string' ? req.body.os : ''
    const lines = Array.isArray(req.body?.lines) ? req.body.lines : null
    if (!lines || lines.length === 0) {
      sendError(res, 400, 'bad_request', 'lines (non-empty array) is required')
      return
    }
    // Sanitize the device name into a safe filename fragment.
    const safeDevice = device.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40) || 'unknown'
    const day = new Date().toISOString().slice(0, 10)
    // Made once, with what an older release left in the scratch dir moved in (kept-logs.ts).
    const { keptLogFolder } = await import('../../core/observability/kept-logs.js')
    const { KEPT_LOG_KINDS } = await import('../../lib/kept-log-dir.js')
    const dir = await keptLogFolder(KEPT_LOG_KINDS.phone)
    const file = path.join(dir, `${safeDevice}-${day}.log`)
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    try {
      const stat = await fsp.stat(file)
      if (stat.size > CLIENT_LOG_MAX_FILE_BYTES) {
        sendError(res, 413, 'too_large', 'Log file quota for this device/day exhausted')
        return
      }
    } catch { /* file doesn't exist yet — fine */ }

    const accepted = lines.slice(0, CLIENT_LOG_MAX_LINES)
    const raw = accepted
      .map((l: unknown) => JSON.stringify({
        device, appVersion, os,
        ...(typeof l === 'object' && l !== null ? l : { message: String(l) }),
      }))
      .join('\n') + '\n'
    // Phone builds that predate token tags log a slice of their push token; it never reaches disk.
    const { registeredTokens } = await import('../../core/push/registry.js')
    const { scrubDeviceTokens } = await import('../../core/push/send.js')
    const out = scrubDeviceTokens(raw, await registeredTokens())
    // Persist BEFORE flagging: the file is the source of truth for forensics,
    // and a notification pointing at a line that failed to land is a lie.
    await fsp.appendFile(file, out, 'utf-8')
    log.web.info('api-v1 client logs received', { device: safeDevice, count: accepted.length, appVersion })
    res.json({ ok: true, received: accepted.length })

    // After the response — incident flagging must never add latency to the
    // phone's upload (a slow ack shrinks the OS background-task budget the
    // critical freeze upload depends on).
    const structured = accepted.filter(
      (l: unknown): l is Record<string, unknown> => typeof l === 'object' && l !== null,
    )
    if (structured.length > 0) {
      const { flagClientIncidents } = await import('../../core/notifications/client-incidents.js')
      flagClientIncidents(safeDevice, structured, { broadcast: broadcastEvent }).catch((err) => {
        log.web.warn('api-v1 client incident flagging failed', {
          device: safeDevice, error: err instanceof Error ? err.message : String(err),
        })
      })
    }
  } catch (err) {
    next(err)
  }
})

// ─── Notes (thin adapters over the notes-v2 vault semantics) ───────────────

// GET /api/v1/notes — file tree
apiV1Router.get('/notes', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    ensureIndexBootstrap()
    await ensureNotesDir()
    const snap = await getNotesTree()
    res.type('application/json').send(snap.json)
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/notes/content/*path — read note
apiV1Router.get('/notes/content/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const notePath = getWildcardPath(req)
    if (!notePath) { sendError(res, 400, 'bad_request', 'path required'); return }
    const fullPath = resolveNotePath(notePath)
    if (!fullPath) { sendError(res, 400, 'bad_request', 'invalid path'); return }
    const filePath = fullPath.endsWith('.md') ? fullPath : fullPath + '.md'

    let content: string
    let updatedAt: string
    try {
      const snapshot = await withUserFileLock(filePath, async () => {
        const content = await fsp.readFile(filePath, 'utf-8')
        const stat = await fsp.stat(filePath)
        return { content, updatedAt: stat.mtime.toISOString() }
      })
      content = snapshot.content
      updatedAt = snapshot.updatedAt
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        sendError(res, 404, 'not_found', 'Note not found')
        return
      }
      throw err
    }
    // A locked note answers its stub, never the ciphertext, and a hidden note its frontmatter and
    // stub, to every caller (docs/reference/locked-notes.md): its text is the Notes page's alone.
    const { content: shown, ...kind } = noteForReader(content)
    res.json({ content: shown, contentHash: computeContentHash(content), updatedAt, ...kind })
  } catch (err) {
    next(err)
  }
})

/** A LockedNoteError as the note routes' answer; false for any other error. */
function sentLockedNoteError(res: Response, err: unknown): boolean {
  if (!(err instanceof LockedNoteError)) return false
  sendError(res, err.status, err.code, err.message)
  return true
}

/**
 * Shared write path for PUT (update) and POST (create). Stamps a frontmatter
 * id at create time (same invariant as notes-v2 — the returned contentHash
 * always reflects the bytes on disk) and fires the NOTES_UPDATED reconcile.
 */
async function writeNote(filePath: string, notePath: string, content: string, by: { person?: boolean } = {}): Promise<{ contentHash: string; updatedAt: string }> {
  // A body sent without an id keeps the note's current one (withNoteId).
  let current: string | null = null
  if (!readId(parseFrontmatter(content).data)) {
    try { current = await fsp.readFile(filePath, 'utf-8') } catch { /* a create */ }
  }
  const { content: finalContent } = withNoteId(content, current, noteRelOf(filePath))
  // Only Walnut's Lock writes a locked note's file (docs/reference/locked-notes.md): checked on
  // the bytes that land too, after the id went in (400 locked_note_text).
  assertNotLockedText(finalContent, by)
  await fsp.mkdir(path.dirname(filePath), { recursive: true })
  await fsp.writeFile(filePath, finalContent, 'utf-8')
  const stat = await fsp.stat(filePath)
  const contentHash = computeContentHash(finalContent)
  const normalizedPath = notePath.replace(/\.md$/, '')
  // source format `notes/{path}` is a shared contract with files-tools.ts / useNoteContent.ts
  bus.emit(EventNames.NOTES_UPDATED, { source: `notes/${normalizedPath}`, contentHash }, ['web-ui'])
  scheduleNotesIndexUpdate(noteRelOf(filePath))
  return { contentHash, updatedAt: stat.mtime.toISOString() }
}

// PUT /api/v1/notes/content/*path — update with optimistic locking
apiV1Router.put('/notes/content/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    ensureIndexBootstrap()
    const notePath = getWildcardPath(req)
    if (!notePath) { sendError(res, 400, 'bad_request', 'path required'); return }
    const { content, expectedHash } = req.body ?? {}
    if (typeof content !== 'string') {
      sendError(res, 400, 'bad_request', 'content (string) is required')
      return
    }
    if (content.length > MAX_NOTE_SIZE) {
      sendError(res, 413, 'too_large', `Content too large (max ${MAX_NOTE_SIZE} bytes)`)
      return
    }
    const fullPath = resolveNotePath(notePath)
    if (!fullPath) { sendError(res, 400, 'bad_request', 'invalid path'); return }
    const filePath = fullPath.endsWith('.md') ? fullPath : fullPath + '.md'

    // Optimistic locking: on mismatch return the server's copy so the client
    // can merge locally without a second round trip.
    //
    // The compare and the write share ONE file lock: the same withUserFileLock the
    // notes-v2 PUT takes, so an agent write and a browser write are mutually
    // exclusive too. A compare-and-set whose check and write are not atomic is
    // not a compare-and-set: three concurrent note_edit calls each read the same
    // hash, each passed the check, and each wrote, so two edits answered 200 and
    // then vanished (found by tests/integration/tracking-note-ops.test.ts).
    // Only Walnut's Lock writes a locked note's file (docs/reference/locked-notes.md).
    assertNotLockedText(content)
    const outcome = await withUserFileLock(filePath, async (): Promise<
      | { kind: 'conflict'; serverHash: string; serverContent: string }
      | { kind: 'locked'; code: string; message: string }
      | { kind: 'written'; contentHash: string; updatedAt: string }
    > => {
      // A locked note is written only through its own route (core/notes/locked-note-store.ts), a hidden one only on the Notes page.
      try { await assertFileNotLocked(filePath, 'be changed here') } catch (err) {
        if (err instanceof LockedNoteError) return { kind: 'locked', code: err.code, message: err.message }
        throw err
      }
      if (typeof expectedHash === 'string' && expectedHash) {
        try {
          const serverContent = await fsp.readFile(filePath, 'utf-8')
          const serverHash = computeContentHash(serverContent)
          if (serverHash !== expectedHash) return { kind: 'conflict', serverHash, serverContent }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
          // File doesn't exist — no conflict possible.
        }
      }
      return { kind: 'written', ...(await writeNote(filePath, notePath, content)) }
    })
    if (outcome.kind === 'locked') {
      sendError(res, 423, outcome.code, outcome.message)
      return
    }
    if (outcome.kind === 'conflict') {
      sendError(res, 409, 'conflict', 'Note was modified externally', {
        serverHash: outcome.serverHash,
        serverContent: outcome.serverContent,
      })
      return
    }
    const { contentHash, updatedAt } = outcome
    log.memory.info('Note updated via api-v1', { path: notePath, size: content.length })
    res.json({ contentHash, updatedAt })
  } catch (err) {
    if (sentLockedNoteError(res, err)) return
    next(err)
  }
})

// POST /api/v1/notes — create a new note { path, content? }
apiV1Router.post('/notes', async (req: Request, res: Response, next: NextFunction) => {
  try {
    ensureIndexBootstrap()
    const { path: notePath, content } = req.body ?? {}
    if (typeof notePath !== 'string' || !notePath) {
      sendError(res, 400, 'bad_request', 'path (string) is required')
      return
    }
    if (content !== undefined && typeof content !== 'string') {
      sendError(res, 400, 'bad_request', 'content must be a string')
      return
    }
    const body = typeof content === 'string' ? content : ''
    if (body.length > MAX_NOTE_SIZE) {
      sendError(res, 413, 'too_large', `Content too large (max ${MAX_NOTE_SIZE} bytes)`)
      return
    }
    const fullPath = resolveNotePath(notePath)
    if (!fullPath) { sendError(res, 400, 'bad_request', 'invalid path'); return }
    const filePath = fullPath.endsWith('.md') ? fullPath : fullPath + '.md'
    // A new note is never a locked note's file, made up or copied (docs/reference/locked-notes.md).
    // The person's own window may keep a hidden note's text beside it (hidden too), as its PUT may.
    const by = { person: isPersonInOwnWindow(req) }
    assertNotLockedText(body, by)

    // Create-only: never silently overwrite (use PUT for updates). Under the same
    // lock as the PUT, so "does it exist" and "write it" cannot straddle another
    // writer — two racing creates would otherwise both pass the stat and the
    // loser's bytes would replace a note that already existed.
    const created = await withUserFileLock(filePath, async (): Promise<{ contentHash: string; updatedAt: string } | null> => {
      try {
        await fsp.stat(filePath)
        return null
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
      return writeNote(filePath, notePath, body, by)
    })
    if (!created) {
      sendError(res, 409, 'conflict', 'Note already exists')
      return
    }
    // A new file changes the tree (as the v2 PUT's create does): the next read is never stale.
    invalidateNotesTree()
    const { contentHash, updatedAt } = created
    log.memory.info('Note created via api-v1', { path: notePath })
    res.status(201).json({ path: noteRelOf(filePath), contentHash, updatedAt })
  } catch (err) {
    if (sentLockedNoteError(res, err)) return
    next(err)
  }
})

// DELETE /api/v1/notes/*path — delete note. The attachment and folder deletes
// (`/notes/attachment/*`, `/notes/folder/*`, notes-extras-v1.ts, mounted after this
// router) pass on: this route caught them before, answered 404, and deleted a note
// at `folder/<x>.md` when one existed.
apiV1Router.delete('/notes/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const notePath = getWildcardPath(req)
    if (notePath && isNotesExtrasPath(notePath)) { next(); return }
    ensureIndexBootstrap()
    if (!notePath) { sendError(res, 400, 'bad_request', 'path required'); return }
    const fullPath = resolveNotePath(notePath)
    if (!fullPath) { sendError(res, 400, 'bad_request', 'invalid path'); return }
    const filePath = fullPath.endsWith('.md') ? fullPath : fullPath + '.md'
    // A locked or hidden note is the person's to delete: an agent's delete is refused (deleting data).
    try { await assertLockedNoteDelete(filePath, { person: isPersonInOwnWindow(req) }) } catch (err) {
      if (sentLockedNoteError(res, err)) return
      throw err
    }

    try {
      await fsp.unlink(filePath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        sendError(res, 404, 'not_found', 'Note not found')
        return
      }
      throw err
    }
    scheduleNotesIndexUpdate(noteRelOf(filePath))
    log.memory.info('Note deleted via api-v1', { path: notePath })
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
})

// ─── Human inbox (letters from agents to the human) ────────────────────────
// Its own router file, mounted here rather than in server.ts: the whole
// /api/v1/human-inbox family is one feature, and this keeps the mount next to
// the rest of the v1 surface it is additive to.

import { humanInboxV1Router } from './human-inbox-v1.js'
import { humanInboxItemsV1Router } from './human-inbox-items-v1.js'

apiV1Router.use(humanInboxItemsV1Router)
apiV1Router.use(humanInboxV1Router)


import { routerV1Router } from './router-v1.js'
apiV1Router.use(routerV1Router)

// Inbox Triage's standing routing rules (core/triage/routing-rules.ts): one feature, mounted here.
import { triageRulesV1Router } from './triage-rules-v1.js'

apiV1Router.use(triageRulesV1Router)

// ─── Action cards (one clicked registry op) ────────────────────────────────
// Same reason as above: /api/v1/actions/* is one feature, mounted next to the
// v1 surface it is additive to.

import { actionsV1Router } from './actions-v1.js'

apiV1Router.use(actionsV1Router)

// ─── Time tracking (the phone banks human time into the shared store) ──────
// Same reason as above, plus one of its own: it must sit behind the SAME device
// auth as the rest of /api/v1, and mounting it here makes that structural.

import { timeV1Router } from './time-v1.js'

apiV1Router.use(timeV1Router)

// --- Offline conflicts (the full entries a drain's conflict letter links to) ---
// Read only; the letter body is capped, the values are kept in full here.

import { offlineConflictsV1Router } from './offline-conflicts-v1.js'

apiV1Router.use(offlineConflictsV1Router)

// --- Feature-node connection journal (read only; the companion answers it itself) ---

import { featureNodesV1Router } from './feature-nodes-v1.js'

apiV1Router.use(featureNodesV1Router)

// ─── Apple Health (the phone uploads HealthKit data to the primary) ────────
// Same device auth as the rest of /api/v1; a replica relays every call.

import { healthV1Router } from './health-v1.js'

apiV1Router.use(healthV1Router)

// ─── Places (the visits the phone records once the user turns Places on) ───
// Same device auth as the rest of /api/v1; a replica relays every call.

import { placesV1Router } from './places-v1.js'

apiV1Router.use(placesV1Router)

// ─── Instance identity + routes (tailnet / LAN / cloud direct access) ──────
// /instance is public (auth.ts PUBLIC_GET_PATHS); /routes needs the device token.

import { instanceRoutesV1Router } from './instance-routes-v1.js'

apiV1Router.use(instanceRoutesV1Router)

// ─── Router-level error handler: frozen error shape ────────────────────────

apiV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  const message = err instanceof Error ? err.message : String(err)
  // A sync plugin's content rule refused the text (task-manager.ts ContentValidationError): the
  // caller's input, answered 422 with the plugin's reason so the writer can fix it, never a 500
  // that reads as a server fault (2026-11-26: a refused description came back "internal").
  if (err instanceof Error && err.name === 'ContentValidationError' && !res.headersSent) {
    sendError(res, 422, 'content_rejected', message)
    return
  }
  logRouteError(err, 'api-v1 unhandled error', res)
  if (res.headersSent) { res.end(); return }
  sendError(res, 500, 'internal', message)
})
