/**
 * Cloud chat-turn relay — "the phone's chat runs on the PRIMARY".
 *
 * A chat turn is answered by a `claude` CLI session (the conversation's lane),
 * which needs a local session runner and the CLI itself. A cloud replica has
 * neither, so a turn the phone sends there cannot run there: it has to RUN on the
 * box that owns the lane session.
 *
 * ── Transport: two lanes that already exist, zero daemon changes ─────────────
 *
 *   uplink   replica → `session.control` bridge RPC (action 'server.chat.turn')
 *            → primary's daemon → primary's walnut server. The daemon forwards
 *            the action string OPAQUELY (it executes nothing itself), so a new
 *            action needs no daemon protocol change, no allowlist entry, and no
 *            daemon redeploy — the same property the Wave-1 lifecycle family
 *            relies on. An old primary answers "Unknown control action", which
 *            the shared ladder classifies as needs_upgrade → we degrade.
 *
 *   downlink primary → `mobile-event` command → its daemon → /bridge → the
 *            replica's bridge-registry → events-v1 → this module → the phone's
 *            conversation SSE channel. Also opaque in `kind`, so also no daemon
 *            change. The inner event name is re-validated here against a fixed
 *            allowlist: a buggy or compromised sender must never be able to
 *            inject arbitrary SSE event names into a phone.
 *
 * ── Why the uplink does NOT await the turn ───────────────────────────────────
 *
 * The daemon's control-relay budget is 45s; a real chat turn runs for minutes.
 * So the uplink is ACCEPT-ONLY: the primary validates, starts the turn, and
 * answers in milliseconds. The answer and every delta come back asynchronously
 * on the downlink. That also means a bridge flap mid-turn costs frames, not the
 * turn — and the answer is still persisted on the primary regardless.
 *
 * ── Where history is persisted: THE PRIMARY, exactly once ────────────────────
 *
 * The primary runs the ordinary `runApiV1Turn`, which already persists the user
 * message and the answer into `conversations/<agent>/<conv>.json` — the file
 * git-sync treats the Mac as the source of truth for. The replica persists
 * NOTHING for a relayed turn and only forwards frames. Two writers would mean
 * two copies of every message once git-sync converged. The cost of that choice
 * is honest eventual consistency: right after a relayed turn the replica's
 * GET /messages still serves its own (lagging) copy, so a phone that reloads
 * inside the sync window can briefly miss the just-finished turn. The live SSE
 * stream carries it, so this is only visible on a hard reload.
 *
 * A conversation created ON the replica is not in the primary's index yet. That
 * is fine: the primary writes the conversation FILE (readStore mints a fresh
 * store) and `touchConversation` no-ops on the missing index row; the row
 * itself arrives from the replica by git-sync (last-writer-wins on _index.json).
 *
 * ── Image attachments: bytes take the image lane, the RPC carries paths ──────
 *
 * An image turn relays too, but its bytes NEVER enter the control RPC: base64 in
 * a 45s RPC is exactly the oversized-frame failure mode that closes the shared
 * bridge socket (1009) and kills every in-flight request with it. Instead the
 * replica stages each picture on the primary through the narrow, already-
 * allowlisted `image.save` daemon command — the same lane a phone's SESSION
 * attachment uses — and puts only the returned host PATHS in the RPC payload
 * (~60 bytes each). The primary adopts those staged files into its own image
 * store and runs its ordinary image orchestration from there.
 *
 * ── When the relay cannot be used ────────────────────────────────────────────
 *
 * Bridge down, primary's server down, old primary, relay error, or ANY image
 * that could not be staged (too large for `image.save`, a daemon predating it, a
 * save error) all report `unavailable`, with `provablyUnsent` saying whether the
 * turn provably never reached the primary. Only a provable non-delivery may be
 * answered by the companion itself (routes/cloud-chat-fallback.ts, when the
 * companion is an execution host); everything else ends the turn with an SSE
 * `error` (see runApiV1TurnRouted), because a turn the primary might be running
 * must not get a second answer from this box.
 *
 * Image failures are all-or-nothing on purpose: a turn that answered a picture
 * question from a partially-staged attachment set would be confidently wrong,
 * which is worse than telling the user the primary is out of reach.
 */

import { CLOUD_MODE } from '../../constants.js'
import { emitSse as emitChannelSse } from '../sse-channels.js'
import { fitsImageSaveLimits, maxImagesPerMessage, type ImagePayload } from './images.js'
import { claimChatSend, priorChatSend, validChatMessageId } from './chat-send-once.js'
import { log } from '../../logging/index.js'

/** Box-level relay actions carry no real session id (same as routines/files). */
const SERVER_RELAY_SID = '__server__'

/** The `mobile-event` kind carrying one chat-turn SSE frame. */
export const CHAT_TURN_FRAME_KIND = 'chat-turn-frame'

/**
 * SSE event names a relayed turn may produce. Everything the frozen v1 chat
 * contract defines for a turn, and nothing else — this is the injection gate on
 * the replica, so keep it exhaustive and closed.
 */
const RELAYABLE_EVENTS = new Set([
  'queued', 'message-start', 'text-delta', 'thinking', 'tool', 'tool-result',
  'message-end', 'error', 'message-late',
])

/** Frames that END a turn — they settle the replica's in-flight bookkeeping. */
const TERMINAL_EVENTS = new Set(['message-end', 'error'])

/**
 * A stalled turn's late answer (lane-turn-late.ts): the only frames a replica
 * accepts for a turn it no longer has in flight, and only while it watches that
 * turn (lateWatch below).
 */
const LATE_EVENTS = new Set(['message-late', 'message-end'])

/**
 * How long a replica keeps listening for a stalled turn's answer after the stall
 * notice. The primary gives up at LANE_LATE_ANSWER_MAX_MS (60 minutes,
 * core/sessions/lane-turn.ts); five more cover a slow filing. A literal rather
 * than an import, because that module pulls the whole lane stack in.
 */
const LATE_WATCH_MS = 65 * 60_000

/** Cap on stalled turns a replica watches at once; the oldest goes first. */
const LATE_WATCH_MAX = 64

/**
 * Liveness-only frame: rearms the replica's watchdog and is NEVER fanned out.
 *
 * It exists because a relayed turn can legitimately emit nothing for a long
 * time: `runApiV1Turn` goes through the per-agent queue (concurrency 1, shared
 * with the web console's WS chat and cron), so the turn can sit QUEUED for
 * minutes before its first frame, and a single long tool call is silent too.
 * Without a keepalive the watchdog would report a healthy turn as dead.
 */
const KEEPALIVE_EVENT = '__keepalive'

/** Keepalive cadence on the primary — well inside RELAY_FRAME_SILENCE_MS. */
const KEEPALIVE_INTERVAL_MS = 60_000

/**
 * The engine label on the accept reply and on the terminal SSE frame.
 *
 * One value, because a chat turn has one engine: the conversation's `claude` lane
 * session. Kept on the wire rather than dropped because it is part of the frozen
 * v1 frame shape (docs/reference/api-v1.md) and a client is allowed to read it.
 */
const PRIMARY_ENGINE_LABEL = 'claude-code'

/**
 * No-frame watchdog on the replica. The primary always ends a turn with a
 * terminal frame, so this only fires when the primary or the bridge vanished
 * mid-turn. Without it the phone's composer would stay locked forever.
 * Generous on purpose: a single tool call can legitimately run for minutes
 * without emitting text.
 */
const RELAY_FRAME_SILENCE_MS = 300_000

/** Accept-only uplink budget: the primary answers in milliseconds. */
const RELAY_ACCEPT_TIMEOUT_MS = 30_000

/** The primary's daemon, which owns the image staging lane. Same alias the
 *  control relay targets — the primary's server is the box running the turn. */
const PRIMARY_BRIDGE_ALIAS = '__local__'

/** One `image.save` round trip: up to ~14MB of base64 over the bridge WS. Same
 *  budget the session-send image lane uses (session-stream-v1.ts). */
const IMAGE_STAGE_TIMEOUT_MS = 30_000

// ─── Replica side: uplink + in-flight bookkeeping ───────────────────────────

interface InFlightRelay {
  turnId: string
  /** Engine the PRIMARY reported it would run this turn on (telemetry only). */
  engine: string
  timer: ReturnType<typeof setTimeout>
  /** Resolved on the terminal frame (or the watchdog) — see awaitRelayedTurn. */
  settle: () => void
}

/** Relayed turns this replica is waiting on downlink frames for. */
const inFlight = new Map<string, InFlightRelay>()

/**
 * Relayed turns that stalled while their lane kept running, keyed by
 * conversation + turn. The stall notice ended the turn's in-flight entry (the
 * phone may send its next message, exactly as it may against the primary), but
 * the answer can still come, so its frames are let through until then.
 */
interface LateWatch { conversationId: string; turnId: string; engine: string; expiresAt: number }
const lateWatch = new Map<string, LateWatch>()

const lateKey = (conversationId: string, turnId: string): string => JSON.stringify([conversationId, turnId])

export type RelayStartOutcome =
  /**
   * The primary took the turn; frames will arrive on the downlink. `duplicate`:
   * the primary already had this message (its `messageId`) or this turnId, and
   * started nothing; `turnId` is then the turn it runs or ran, and `running` says
   * whether its frames are still to come (false: the turn is over there, and
   * `settled` has already resolved).
   */
  | {
      kind: 'accepted'; engine: string; settled: Promise<void>
      turnId: string; duplicate: boolean; running: boolean
    }
  /** The primary already has a turn running on this conversation. */
  | { kind: 'turn_active'; message: string }
  /**
   * Relay unusable. `provablyUnsent` is true only when the turn cannot have
   * reached the primary: nothing went on the wire (the relay layer's `notSent`),
   * or the primary answered that it does not know the action (needs_upgrade). A
   * timeout after the send, a domain refusal, or a staging failure is false.
   */
  | { kind: 'unavailable'; reason: string; provablyUnsent: boolean }

/**
 * Stage one turn's images on the PRIMARY through the daemon's narrow
 * `image.save` command, returning the host paths to put in the RPC payload.
 *
 * All-or-nothing: any refusal (oversized, unsupported mediaType, a daemon
 * predating `image.save`, a host write error, bridge down) returns null and the
 * caller degrades the WHOLE turn to the local loop. Partial staging is never
 * reported as success — see the header note on why a half-attached picture set
 * is worse than an honest fallback.
 */
async function stageImagesOnPrimary(
  rawImages: ImagePayload[],
  conversationId: string,
  turnId: string,
): Promise<string[] | null> {
  // Count cap first — cheap, and the REST route already clamps to the same
  // number, so a longer list means a caller that bypassed it.
  if (rawImages.length > maxImagesPerMessage()) {
    log.web.info('chat-turn relay: too many images to stage — the turn cannot be relayed', {
      conversationId, turnId, count: rawImages.length,
    })
    return null
  }

  // Compress BEFORE measuring and before the wire: a raw phone screenshot is
  // several MB of base64 on the socket every other RPC shares, and the daemon
  // would refuse anything over its cap outright. Same clamp the primary applies
  // to a locally-attached image, just done here so the bytes that travel are the
  // bytes that get stored.
  let images: ImagePayload[]
  try {
    const { compressImagesInMemory } = await import('./images.js')
    images = await compressImagesInMemory(rawImages)
  } catch (err) {
    log.web.info('chat-turn relay: image compression failed — the turn cannot be relayed', {
      conversationId, turnId, error: err instanceof Error ? err.message : String(err),
    })
    return null
  }

  const oversized = images.find((img) => !fitsImageSaveLimits(img.data))
  if (oversized) {
    // compressForApi gives up rather than throwing on formats sharp can't read
    // (or a GIF that stays huge), so a post-compression check is still needed.
    log.web.info('chat-turn relay: an image exceeds the image.save limits — the turn cannot be relayed', {
      conversationId, turnId, base64Length: oversized.data.length,
    })
    return null
  }

  const { bridgeRequest } = await import('../ws/bridge-registry.js')
  const paths: string[] = []
  for (const img of images) {
    let saved: Record<string, unknown>
    try {
      saved = await bridgeRequest(
        PRIMARY_BRIDGE_ALIAS,
        'image.save',
        { data: img.data, mediaType: img.mediaType },
        IMAGE_STAGE_TIMEOUT_MS,
      )
    } catch (err) {
      // Bridge offline / request timeout. Nothing to clean up: the daemon stages
      // into its own /tmp dir, and an orphaned staged file is only a few
      // kilobytes on a path that gets reaped with the rest of the daemon tree.
      log.web.info('chat-turn relay: image staging transport failed — the turn cannot be relayed', {
        conversationId, turnId, error: err instanceof Error ? err.message : String(err),
      })
      return null
    }
    if (saved.ok === true && typeof saved.path === 'string') {
      paths.push(saved.path)
      continue
    }
    log.web.info('chat-turn relay: the primary refused an image — the turn cannot be relayed', {
      conversationId, turnId, reason: String(saved.error ?? 'unknown'),
    })
    return null
  }
  log.web.info('chat-turn relay: images staged on the primary', {
    conversationId, turnId, count: paths.length,
  })
  return paths
}

/**
 * Ask the primary to run one chat turn. Never throws: every failure comes back
 * as `unavailable` so the caller can end the turn with an error instead.
 *
 * Resolves as soon as the primary ACCEPTS. `settled` resolves later, when the
 * turn's terminal frame arrives (or the watchdog fires) — await it to hold a
 * per-conversation turn guard for the turn's real duration.
 *
 * `images` (optional) are staged on the primary FIRST and travel as host paths;
 * their bytes never enter the control RPC. A staging failure degrades the whole
 * turn (`unavailable`) rather than relaying a text-only version of it.
 */
export async function relayChatTurnToPrimary(
  agentId: string,
  conversationId: string,
  text: string,
  turnId: string,
  images: ImagePayload[] = [],
  /** The client's id for this message (chat-send-once.ts). It rides the relay so
   *  the PRIMARY can answer a message it already took once, whichever box the
   *  earlier attempt reached. */
  messageId?: string,
  /** The words are not the person's (send-sent-by.ts routeSource): the primary files them as an agent's. */
  fromAgent = false,
): Promise<RelayStartOutcome> {
  if (!CLOUD_MODE) return { kind: 'unavailable', reason: 'not a cloud replica', provablyUnsent: false }
  if (inFlight.has(conversationId)) {
    return { kind: 'turn_active', message: 'A relayed turn is already active on this conversation' }
  }

  // Staging runs BEFORE the in-flight registration: it is plain I/O with no
  // downlink frames to lose, and a fallback here must leave no bookkeeping
  // behind (the local loop will run this same turnId).
  let imagePaths: string[] = []
  if (images.length > 0) {
    const staged = await stageImagesOnPrimary(images, conversationId, turnId)
    if (staged === null) {
      // The turn itself never went out, but some pictures may have: image turns
      // are not answered locally anyway (cloud-chat-fallback.ts), so claim
      // nothing stronger than the facts.
      return { kind: 'unavailable', reason: 'image staging on the primary failed', provablyUnsent: false }
    }
    imagePaths = staged
  }

  // Register BEFORE the RPC, not after the accept. The primary arms its frame
  // mirror before starting the turn, so its first frame ('queued'/
  // 'message-start') can be in the air while we are still awaiting the accept
  // reply — and handleBridgeChatTurnFrame drops frames for conversations it
  // isn't tracking. Registering first makes that window impossible; the entry
  // is removed again on every failure path below. `engine` is provisional until
  // the accept reply names it.
  let settleFn: () => void = () => {}
  const settled = new Promise<void>((resolve) => { settleFn = resolve })
  const timer = setTimeout(() => onRelaySilence(conversationId, turnId), RELAY_FRAME_SILENCE_MS)
  timer.unref?.()
  const entry: InFlightRelay = { turnId, engine: 'unknown', timer, settle: settleFn }
  inFlight.set(conversationId, entry)

  let outcome: { ok: true; result: Record<string, unknown> } | { ok: false; failure: { kind: string; message: string; notSent?: boolean } }
  try {
    const { callPrimaryControl } = await import('./v1-control-relay.js')
    outcome = await callPrimaryControl(
      'server.chat.turn' as never,
      SERVER_RELAY_SID,
      {
        agentId, conversationId, text, turnId,
        // Omitted entirely for a text turn, so the payload an OLD primary sees
        // is byte-identical to the pre-image one.
        ...(imagePaths.length > 0 ? { imagePaths } : {}),
        // Same rule: absent when the client sent none. An old primary ignores it
        // and dedupes by turnId alone, which a retry of an unsure relay keeps.
        ...(messageId ? { messageId } : {}),
        // Same rule: only for words that are not the person's. An old primary ignores it.
        ...(fromAgent ? { sentBy: 'agent' } : {}),
      },
      RELAY_ACCEPT_TIMEOUT_MS,
    )
  } catch (err) {
    // The relay module itself failed to load / dispatch. Degrade, never throw.
    // callPrimaryControl never throws by contract, so a throw here comes from
    // BEFORE the send (the module load): nothing reached the wire.
    clearInFlight(conversationId, turnId)
    return { kind: 'unavailable', reason: err instanceof Error ? err.message : String(err), provablyUnsent: true }
  }

  if (!outcome.ok) {
    clearInFlight(conversationId, turnId)
    const provablyUnsent = relayFailureProvablyUnsent(outcome.failure)
    log.web.info('chat-turn relay unavailable', {
      conversationId, turnId, agentId, failureKind: outcome.failure.kind, reason: outcome.failure.message,
      provablyUnsent,
    })
    return { kind: 'unavailable', reason: `${outcome.failure.kind}: ${outcome.failure.message}`, provablyUnsent }
  }

  const result = outcome.result
  if (result.accepted !== true) {
    clearInFlight(conversationId, turnId)
    // The primary answered but refused. 'turn_active' is a real 409 for the
    // phone; anything else is safer treated as "relay can't serve this turn".
    if (result.reason === 'turn_active') {
      return { kind: 'turn_active', message: String(result.message ?? 'A turn is already active on this conversation') }
    }
    // A domain refusal: the primary saw the turn and declined it, so this box
    // must not answer it either.
    return { kind: 'unavailable', reason: String(result.reason ?? result.message ?? 'primary refused the turn'), provablyUnsent: false }
  }

  const engine = typeof result.engine === 'string' && result.engine ? result.engine : 'unknown'
  // A terminal frame can already have settled (and removed) this entry on a very
  // fast turn — only stamp the engine while the entry is still ours.
  if (inFlight.get(conversationId) === entry) entry.engine = engine

  const duplicate = result.duplicate === true
  if (duplicate) {
    // The primary had this message already. It names the turn it runs (or ran)
    // under; an older primary that deduped by turnId names none, and its turn may
    // still be running, so it is waited for as before (`running` absent = true).
    const theirs = typeof result.turnId === 'string' && result.turnId ? result.turnId : turnId
    const running = result.running !== false
    if (!running) {
      // Over there already: no frame is coming for it, so nothing is waited for.
      clearInFlight(conversationId, turnId)
    } else if (theirs !== turnId && inFlight.get(conversationId) === entry) {
      // Its frames ride the primary's turnId: listen for that one (and rearm the
      // watchdog, whose first timer named the turnId this box minted).
      entry.turnId = theirs
      rearmWatchdog(conversationId, entry)
    }
    log.web.info('chat-turn relay: the primary already had this message', {
      conversationId, turnId, agentId, primaryTurnId: theirs, running,
      ...(messageId ? { messageId } : {}),
    })
    return { kind: 'accepted', engine, settled, turnId: theirs, duplicate: true, running }
  }

  log.web.info('chat-turn relayed to the primary', { conversationId, turnId, agentId, engine })
  return { kind: 'accepted', engine, settled, turnId, duplicate: false, running: true }
}

/**
 * Did this relay failure provably leave the turn undelivered?
 *
 *  - `needs_upgrade`: the primary's daemon or server answered that it does not
 *    know the command/action, so nothing ran.
 *  - `bridge_offline` with `notSent: true`: the relay layer proved nothing reached
 *    the wire (no bridge even after its short reconnect grace, or the primary's
 *    daemon reported no primary server connected).
 *
 * Everything else, notably a `bridge_offline` WITHOUT `notSent` (a timeout or a
 * socket that died after the send), is ambiguous. `notSent` is the additive
 * RelayFailure field (v1-control-relay.ts), read structurally so that anything
 * other than an explicit `true` counts as "might have been delivered".
 */
export function relayFailureProvablyUnsent(failure: { kind: string; notSent?: unknown }): boolean {
  if (failure.kind === 'needs_upgrade') return true
  return failure.kind === 'bridge_offline' && failure.notSent === true
}

/** Watchdog: the primary went silent mid-turn — unlock the phone's composer. */
function onRelaySilence(conversationId: string, turnId: string): void {
  const entry = inFlight.get(conversationId)
  if (!entry || entry.turnId !== turnId) return
  log.web.error('chat-turn relay went silent — reporting a turn error', {
    conversationId, turnId, silenceMs: RELAY_FRAME_SILENCE_MS,
  })
  clearInFlight(conversationId, turnId)
  emitChannelSse(conversationId, 'error', {
    message: 'The primary box stopped responding during this turn — the answer may still be in its history.',
  })
}

function rearmWatchdog(conversationId: string, entry: InFlightRelay): void {
  clearTimeout(entry.timer)
  entry.timer = setTimeout(() => onRelaySilence(conversationId, entry.turnId), RELAY_FRAME_SILENCE_MS)
  entry.timer.unref?.()
}

function clearInFlight(conversationId: string, turnId: string): void {
  const entry = inFlight.get(conversationId)
  if (!entry || entry.turnId !== turnId) return
  clearTimeout(entry.timer)
  inFlight.delete(conversationId)
  entry.settle()
}

/**
 * Replica: one downlink frame arrived. Validates it, resets the watchdog, and
 * fans it out on the conversation's SSE channel — the exact channel and the
 * exact `reset`-on-message-start semantics the local path uses (api-v1.ts).
 *
 * Frames for a conversation this replica is not tracking are DROPPED: they are
 * either a turn started from the web console on the Mac (which no phone here
 * asked for) or a late frame from a turn we already gave up on. The exception is
 * a turn whose stall notice said its lane is still running: its `message-late`
 * and `message-end` still reach the phone (lateWatch).
 */
export function handleBridgeChatTurnFrame(data: unknown): void {
  const d = (data ?? {}) as {
    conversationId?: unknown; turnId?: unknown; event?: unknown; data?: unknown
  }
  const conversationId = typeof d.conversationId === 'string' ? d.conversationId : ''
  const turnId = typeof d.turnId === 'string' ? d.turnId : ''
  const event = typeof d.event === 'string' ? d.event : ''
  if (!conversationId || !event) return
  if (event !== KEEPALIVE_EVENT && !RELAYABLE_EVENTS.has(event)) return

  const entry = inFlight.get(conversationId)
  if (!entry || (turnId && entry.turnId !== turnId)) {
    // Not the turn in flight here. The one exception is a stalled turn's late
    // answer, which arrives after its notice already ended the turn on this side.
    if (turnId && LATE_EVENTS.has(event)) fanOutLateFrame(conversationId, turnId, event, d.data)
    return
  }

  if (event === KEEPALIVE_EVENT) {
    // Proof of life for a turn that is queued or inside a long tool call.
    // Never fanned out — it is not part of the frozen v1 SSE contract.
    rearmWatchdog(conversationId, entry)
    return
  }

  let payload = d.data
  if (TERMINAL_EVENTS.has(event)) {
    // Stamp the engine that actually answered (additive; old clients ignore it).
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      payload = { ...(payload as Record<string, unknown>), engine: entry.engine }
    }
  } else {
    // Any non-terminal frame proves the primary is alive — rearm the watchdog.
    rearmWatchdog(conversationId, entry)
  }

  emitChannelSse(conversationId, event, payload ?? {}, { reset: event === 'message-start' })

  if (TERMINAL_EVENTS.has(event)) {
    // The stall notice (`laneStillRunning`, api-v1.ts) ends the turn's guard here
    // but not the turn: keep listening for its answer. Dropping the late frames
    // is what left a relayed phone showing the notice with the answer on disk.
    if (event === 'error' && isStillRunningNotice(d.data)) watchLateAnswer(conversationId, entry.turnId, entry.engine)
    clearInFlight(conversationId, entry.turnId)
  }
}

function isStillRunningNotice(data: unknown): boolean {
  return !!data && typeof data === 'object' && (data as { laneStillRunning?: unknown }).laneStillRunning === true
}

function watchLateAnswer(conversationId: string, turnId: string, engine: string): void {
  const now = Date.now()
  for (const [key, watch] of lateWatch) if (watch.expiresAt <= now) lateWatch.delete(key)
  const key = lateKey(conversationId, turnId)
  lateWatch.delete(key)
  lateWatch.set(key, { conversationId, turnId, engine, expiresAt: now + LATE_WATCH_MS })
  while (lateWatch.size > LATE_WATCH_MAX) {
    const oldest = lateWatch.keys().next().value
    if (oldest === undefined) break
    lateWatch.delete(oldest)
  }
  log.web.info('chat-turn relay: turn stalled with its lane running, watching for the late answer', {
    conversationId, turnId, watchMs: LATE_WATCH_MS,
  })
}

/** Fan out one late frame for a watched turn; `message-end` ends the watch. */
function fanOutLateFrame(conversationId: string, turnId: string, event: string, data: unknown): void {
  const key = lateKey(conversationId, turnId)
  const watch = lateWatch.get(key)
  if (!watch) return
  if (watch.expiresAt <= Date.now()) {
    lateWatch.delete(key)
    return
  }
  let payload: unknown = data ?? {}
  if (event === 'message-end' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    payload = { ...(payload as Record<string, unknown>), engine: watch.engine }
  }
  // Never a replay reset: the conversation may be streaming a later turn now.
  emitChannelSse(conversationId, event, payload)
  if (event === 'message-end') {
    lateWatch.delete(key)
    log.web.info('chat-turn relay: late answer delivered to the phone channel', { conversationId, turnId })
  }
}

/** Tests / shutdown: drop all relay bookkeeping. */
export function resetChatTurnRelayState(): void {
  for (const [conversationId, entry] of [...inFlight]) {
    clearTimeout(entry.timer)
    inFlight.delete(conversationId)
    entry.settle()
  }
  primaryTurns.clear()
  recentTurnIds.clear()
  mirroring.clear()
  lateWatch.clear()
  lateMirroring.clear()
}

// ─── Primary side: accept a relayed turn, mirror its frames downlink ─────────

/** Conversations with a relayed turn running here right now. */
const primaryTurns = new Map<string, string>()

/**
 * Recently accepted turnIds, so a replayed relay (lost accept reply, phone
 * retry) cannot run the same turn twice. Bounded FIFO — a chat turn is minutes
 * at most, and a duplicate that old is not a retry.
 */
const recentTurnIds = new Set<string>()
const RECENT_TURN_MAX = 200

function rememberTurnId(turnId: string): void {
  recentTurnIds.add(turnId)
  if (recentTurnIds.size > RECENT_TURN_MAX) {
    const oldest = recentTurnIds.values().next().value
    if (oldest !== undefined) recentTurnIds.delete(oldest)
  }
}

/**
 * Relayed turns accepted here and not yet settled.
 *
 * Read by the deploy-drain probe (`GET /api/deploy/active-turns`) IN ADDITION to
 * the agent turn queue: this map is set the moment a relay is accepted, while the
 * queue only counts the turn once the detached runner has awaited its dynamic
 * import — a window in which a committed phone turn is invisible to the queue,
 * and killing the server inside it strands exactly the answer we are protecting.
 */
export function activeRelayedTurnCount(): number {
  return primaryTurns.size
}

/** Replica: the relayed turn this box follows on the conversation, if any (chat-join-relay.ts). */
export function followedRelayTurnId(conversationId: string): string | undefined {
  return inFlight.get(conversationId)?.turnId
}

/** conversationId → turnId for turns whose SSE frames must be mirrored down. */
const mirroring = new Map<string, string>()

/**
 * events-v1, loaded once and shared. Dynamic (it imports this module back), and
 * memoized because the mirror sits on the per-delta hot path and two frames are
 * often mirrored in one tick (a late answer's `message-late` + `message-end`):
 * under vitest's module mocker, two concurrent imports of a mocked module can
 * resolve to different instances, and one frame then skipped the mock.
 */
let eventsV1: Promise<typeof import('./events-v1.js')> | undefined
const loadEventsV1 = (): Promise<typeof import('./events-v1.js')> =>
  (eventsV1 ??= import('./events-v1.js').catch((err: unknown) => { eventsV1 = undefined; throw err }))

/**
 * conversationId → relayed turns that stalled while their lane kept running.
 * `mirroring` is disarmed when the turn function returns at the stall, but the
 * late answer comes after that: a frame whose payload names one of these turns
 * still goes down, under that turn's id. Emptied by armLateMirror once the late
 * watch ends, which the lane bounds at LANE_LATE_ANSWER_MAX_MS.
 */
const lateMirroring = new Map<string, Set<string>>()

/**
 * Primary: keep mirroring a stalled relayed turn's late frames until `done`
 * settles (followLateAnswer's promise). Must be called while the turn is still
 * armed in `mirroring`, i.e. before the turn function returns; a no-op for a
 * turn that was not relayed.
 */
export function armLateMirror(conversationId: string, turnId: string, done: Promise<unknown>): void {
  if (mirroring.get(conversationId) !== turnId) return
  let turns = lateMirroring.get(conversationId)
  if (!turns) {
    turns = new Set()
    lateMirroring.set(conversationId, turns)
  }
  turns.add(turnId)
  const disarm = (): void => {
    const current = lateMirroring.get(conversationId)
    if (!current) return
    current.delete(turnId)
    if (current.size === 0) lateMirroring.delete(conversationId)
  }
  void done.then(disarm, disarm)
}

/**
 * Primary: mirror one local SSE frame down the bridge lane, for conversations
 * whose turn was relayed from the cloud. A no-op (one Map lookup) for every
 * ordinary turn, so this is safe to call from the hot emit path.
 *
 * A frame whose payload names a turn other than the armed one is never sent
 * under the armed turn's id: that is how a late `message-end` of an earlier,
 * unrelayed turn (a phone that was on the Mac directly, then moved to the
 * replica) would end the live relayed turn on the replica, which then drops that
 * turn's real frames. Such a frame rides its own id while its late answer is
 * armed (armLateMirror) and is dropped otherwise.
 */
export function mirrorRelayedChatFrame(conversationId: string, event: string, data: unknown): void {
  let turnId = mirroring.get(conversationId)
  const named = (data as { turnId?: unknown } | null)?.turnId
  if (typeof named === 'string' && named !== turnId) {
    if (!lateMirroring.get(conversationId)?.has(named)) return
    turnId = named
  }
  if (turnId === undefined) return
  if (event !== KEEPALIVE_EVENT && !RELAYABLE_EVENTS.has(event)) return
  void (async () => {
    try {
      const { forwardMobileEventToBridge } = await loadEventsV1()
      await forwardMobileEventToBridge(CHAT_TURN_FRAME_KIND, { conversationId, turnId, event, data })
    } catch (err) {
      // Best-effort by design: a dropped delta costs a repaint, and the answer
      // is persisted here regardless. The replica's watchdog covers a total
      // downlink loss.
      log.web.debug('chat-turn frame mirror failed', {
        conversationId, turnId, event, error: err instanceof Error ? err.message : String(err),
      })
    }
  })()
}

/**
 * What the ordinary turn path needs to run an image turn — the exact shape
 * `processAndSaveImages` returns, so a relayed turn is indistinguishable from a
 * locally-attached one downstream.
 */
type RelayedImageData = {
  savedImages: Array<{ filePath: string; filename: string; mediaType: string }>
  imageContentBlocks: unknown[] | null
}

export interface PrimaryChatTurnOutcome {
  accepted: boolean
  turnId: string
  /** Engine this box will actually run the turn on ('claude-code'|'walnut-agent'). */
  engine?: string
  reason?: string
  message?: string
  /** True when the turnId (or the message id) was already accepted: an idempotent
   *  replay, not an error. `turnId` is then the turn this box runs or ran. */
  duplicate?: boolean
  /** On a duplicate: the turn is still running here, so its frames are still
   *  being mirrored down. Absent on an older primary. */
  running?: boolean
  /** A `join` relay: the message went into the running turn `turnId`, on the lane
   *  session `sessionId` (chat-join-relay.ts). Absent from an older primary. */
  joined?: boolean
  sessionId?: string
}

/**
 * Primary: accept ONE relayed chat turn (`session.control` action
 * 'server.chat.turn'). Starts the turn and returns immediately — the daemon's
 * 45s relay budget cannot cover a real turn, and the answer rides the downlink.
 *
 * Deliberately runs the ORDINARY `runApiV1Turn`: it delivers into this box's own
 * lane session for the conversation, owns persistence, and owns the SSE contract.
 * There is no second turn implementation to keep in sync.
 *
 * `imagePaths` (optional) name files the replica staged on THIS box through the
 * daemon's `image.save`. They are adopted (validated → re-compressed → saved
 * into this box's own image store) BEFORE the accept, so a bad or vanished
 * attachment is a REFUSAL the replica reports as an error, never a turn that
 * silently answers a picture question without the picture.
 */
export async function handlePrimaryChatTurnRelay(
  params: Record<string, unknown>,
): Promise<PrimaryChatTurnOutcome> {
  const agentId = typeof params.agentId === 'string' && params.agentId ? params.agentId : 'general'
  const conversationId = typeof params.conversationId === 'string' ? params.conversationId : ''
  const text = typeof params.text === 'string' ? params.text : ''
  const turnId = typeof params.turnId === 'string' ? params.turnId : ''
  const imagePaths = Array.isArray(params.imagePaths) ? params.imagePaths : []
  // The client's id for the message (chat-send-once.ts), absent from an older
  // replica. THIS box is the authority on whether the message ran.
  const messageId = validChatMessageId(params.messageId)

  if (!conversationId || !turnId) {
    return { accepted: false, turnId, reason: 'bad_request', message: 'conversationId and turnId are required' }
  }
  // Same rule as the REST route: an image-bearing turn may carry empty text
  // ("what is this?" is the picture itself). Text-only still requires text.
  if (text.trim().length === 0 && imagePaths.length === 0) {
    return { accepted: false, turnId, reason: 'bad_request', message: 'text (non-empty string) is required' }
  }
  // A message for the running turn: it goes into that turn or is refused, never a turn of its own.
  if (params.join === true) {
    const { handlePrimaryChatJoin } = await import('./chat-join-relay.js')
    return handlePrimaryChatJoin(agentId, conversationId, text, turnId, messageId, imagePaths.length > 0)
  }
  const replay = replayOf(agentId, conversationId, turnId, messageId)
  if (replay) return replay
  if (primaryTurns.has(conversationId)) {
    return {
      accepted: false, turnId, reason: 'turn_active',
      message: 'A turn is already active on this conversation',
    }
  }

  // Adopt the staged pictures before committing to the turn. Deliberately ahead
  // of rememberTurnId: a refusal must leave this box exactly as it was, so the
  // replica's local-loop fallback runs the same turnId without tripping the
  // duplicate guard on a later retry.
  let imageData: RelayedImageData | undefined
  if (imagePaths.length > 0) {
    const { adoptRelayedImagePaths } = await import('./images.js')
    const adopted = await adoptRelayedImagePaths(imagePaths)
    if (!adopted) {
      log.web.warn('chat-turn relay refused — staged images unusable', {
        conversationId, turnId, agentId, count: imagePaths.length,
      })
      return {
        accepted: false, turnId, reason: 'images_unavailable',
        message: 'The relayed image attachments could not be read on this box',
      }
    }
    imageData = adopted
  }

  // Materialize the index row for a replica-created conversation NOW, on this
  // box, instead of waiting for git-sync to deliver it. The old "the row
  // arrives by git-sync LWW" plan lost the row whenever both boxes touched
  // _index.json inside one sync window (whole-file LWW keeps ONE side) — the
  // conversation file survived everywhere but every list/read 404'd. With the
  // row written here too, both sides of any index merge carry it.
  const { ensureConversationRow } = await import('../../core/conversations.js')
  await ensureConversationRow(agentId, conversationId, text)

  // The awaits above let a twin of this relay (the replica retrying an unsure
  // one) or a direct POST of the same message in: checked again, then taken with
  // no await in between.
  const raced = replayOf(agentId, conversationId, turnId, messageId)
  if (raced) return raced
  if (primaryTurns.has(conversationId)) {
    return {
      accepted: false, turnId, reason: 'turn_active',
      message: 'A turn is already active on this conversation',
    }
  }

  const engine = PRIMARY_ENGINE_LABEL
  rememberTurnId(turnId)
  // The message id is this turn's now, on this box: a later relay of it, or the
  // phone POSTing it here directly, is answered once.
  if (messageId) claimChatSend(agentId, conversationId, messageId, turnId).started()
  primaryTurns.set(conversationId, turnId)
  // Arm the mirror BEFORE the turn starts so its very first frame
  // ('queued'/'message-start') is forwarded, not lost to a late registration.
  mirroring.set(conversationId, turnId)

  log.web.info('chat-turn relay accepted from the cloud replica', {
    conversationId, turnId, agentId, engine, messageLength: text.length,
    imageCount: imageData?.savedImages.length ?? 0,
  })

  // Proof-of-life while the turn produces no frames of its own: it can sit in
  // the per-agent queue behind another turn for minutes, and a single long tool
  // call is silent too — either would trip the replica's watchdog.
  const keepalive = setInterval(() => {
    mirrorRelayedChatFrame(conversationId, KEEPALIVE_EVENT, null)
  }, KEEPALIVE_INTERVAL_MS)
  keepalive.unref?.()

  void (async () => {
    try {
      const [{ runRelayedApiV1Turn }, { PERSON_TURN_SOURCE }] = await Promise.all([import('./api-v1.js'), import('./api-v1-join.js')])
      // An older replica names nobody: its paired device's, as before.
      await runRelayedApiV1Turn(agentId, conversationId, text, turnId, imageData, messageId, params.sentBy === 'agent' ? 'api-agent' : PERSON_TURN_SOURCE)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.web.error('relayed chat turn failed on the primary', { conversationId, turnId, agentId, error: message })
      // runApiV1Turn persists+emits its own errors; this covers a throw BEFORE
      // any frame was emitted, which would otherwise leave the phone hanging
      // until its watchdog. Emitted through the mirror while it is still armed.
      mirrorRelayedChatFrame(conversationId, 'error', { message })
    } finally {
      clearInterval(keepalive)
      if (mirroring.get(conversationId) === turnId) mirroring.delete(conversationId)
      if (primaryTurns.get(conversationId) === turnId) primaryTurns.delete(conversationId)
    }
  })()

  return { accepted: true, turnId, engine }
}

/**
 * Primary: is this relay a message (or a turn) this box already took? The message
 * id first, because a retry of an unsure relay, or one of a message the phone
 * POSTed here directly, can come under another turnId. Answered with the turn this
 * box runs or ran, and whether it is still running (its frames still mirrored).
 */
function replayOf(
  agentId: string, conversationId: string, turnId: string, messageId: string | undefined,
): PrimaryChatTurnOutcome | null {
  const prior = messageId ? priorChatSend(agentId, conversationId, messageId) : undefined
  const theirs = prior?.state === 'started' ? prior.turnId : recentTurnIds.has(turnId) ? turnId : null
  if (!theirs) return null
  const running = primaryTurns.get(conversationId) === theirs
  log.web.info('chat-turn relay replay deduped', {
    conversationId, turnId, agentId, primaryTurnId: theirs, running,
    by: prior?.state === 'started' ? 'messageId' : 'turnId',
    ...(messageId ? { messageId } : {}),
  })
  return { accepted: true, turnId: theirs, duplicate: true, running, engine: PRIMARY_ENGINE_LABEL }
}

/**
 * Primary: answer "which engine will answer this conversation, and on what lane
 * session" for a REPLICA (`session.control` action 'server.chat.engine').
 *
 * The companion to handlePrimaryChatTurnRelay. A relayed turn runs HERE, so the
 * lane session behind it is a fact about THIS box — a replica answering from its
 * own state described a session that does not exist, and the phone's model pill
 * was therefore either wrong or absent entirely.
 *
 * `ensure: true` mints the lane. Deliberately a PARAMETER rather than always-on:
 * the read side is used by a poll, and a poll must never spawn a CLI.
 */
export async function handlePrimaryChatEngineRelay(
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const agentId = typeof params.agentId === 'string' && params.agentId ? params.agentId : 'general'
  const ensure = params.ensure === true

  // Resolve the conversation on THIS box: a replica may pass an explicit id, or
  // none at all (its "active conversation" is its own bookkeeping, not ours).
  const { getActiveConversationId } = await import('../../core/conversations.js')
  const conversationId = typeof params.conversationId === 'string' && params.conversationId
    ? params.conversationId
    : await getActiveConversationId(agentId)

  const { getSessionByLane, getSessionByClaudeId } = await import('../../core/session-tracker.js')
  const { personalAiLaneKey } = await import('../../core/sessions/personal-ai-lane.js')
  let record = await getSessionByLane(personalAiLaneKey(agentId, conversationId))
  if (!record && ensure) {
    const { getOrCreateLaneSession } = await import('../../core/sessions/personal-ai-lane.js')
    const lane = await getOrCreateLaneSession(agentId, conversationId)
    record = await getSessionByClaudeId(lane.sessionId)
    log.web.info('chat-engine relay minted the lane for a replica', {
      agentId, conversationId, sessionId: lane.sessionId, created: lane.created,
    })
  }
  return {
    engine: 'lane',
    sessionId: record?.claudeSessionId ?? null,
    ...(record?.cwd ? { cwd: record.cwd } : {}),
    // '' on the record means this box, matching ProjectedSession.host.
    ...(record ? { host: record.host ?? '' } : {}),
  }
}
