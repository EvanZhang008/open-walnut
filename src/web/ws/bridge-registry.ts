/**
 * Cloud-side registry of daemon bridges (WALNUT_CLOUD_MODE only).
 *
 * Each execution host's daemon dials wss://<cloud>/bridge (see the bridge
 * section in src/providers/daemon-standalone.ts) and speaks its native RPC
 * protocol over the socket: we send `{id, cmd, ...}` frames, it answers
 * `{id, ok, ...}` and pushes `{ev, ...}` events — this side is effectively a
 * DaemonConnection minus SSH. The phone endpoints in
 * routes/session-stream-v1.ts proxy through bridgeRequest()/attachSession().
 *
 * Single-connection-per-host semantics: a new authenticated dial for the same
 * hostAlias REPLACES the old socket (close code 4000) — the daemon's redial
 * loop guarantees eventual convergence, and two live sockets for one host
 * would double every jsonl event.
 *
 * Two data planes, two freshness classes: this bridge is REAL-TIME (send/
 * stream/launch relay), while session *metadata* (lists, host resolution,
 * transcript tails) rides the git-synced projection, which lags 1–3 min —
 * see the LATENCY CONTRACT in src/core/session-projection.ts. Anything the
 * replica does THROUGH this bridge (e.g. a session launch) must be seeded
 * locally (src/core/sessions/launch-seed.ts) rather than waiting for the
 * projection to echo it back (a missing seed means repeated 404s on
 * every just-launched session).
 */

import net from 'node:net'
import type { Duplex } from 'node:stream'
import type { WebSocket } from '#ws'
import { createStreamEndpoint, spliceStream, type StreamEndpoint } from '../../lib/link-stream.js'
import { getSelfApiRoot } from '../../lib/self-api-root.js'
import { emitSse, noteSseGap, sseConnCount } from '../sse-channels.js'
import { toolDetail, toolInputPreview, toolResultPreview, toolResultText } from '../../core/tool-summary.js'
import { cliErrorRowText } from '../../core/sessions/cli-error-reply.js'
import { bridgeLineTaken } from './bridge-line-taken.js'
import { LiveReplyHold } from '../../lib/reply-language-live.js'
import { liveHoldScript } from '../../core/reply-language-gate-setting.js'
import { log } from '../../logging/index.js'
import { noteSessionContentChanged } from './bridge-read-history.js'
import {
  REPLICA_CHUNK_BYTES, createChunkAssembler, newBridgeWireStats, noteFrameIn, noteFrameOut, logBridgeHostClosed,
  type BridgeWireStats, type ChunkAssembler,
} from './bridge-wire.js'
import { eventLoopP99Ms } from '../../core/event-loop-monitor.js'
import { onCredentialsRevoked } from '../../core/device-auth.js'
import { noteTurnGoesOn, noteWordsSent } from '../../core/leader/stopped-turns.js'
import { assertFrameFits } from '../../providers/daemon-frame-cap.js'
import { hasCapability } from '../../core/capabilities.js'
import { WITNESS_RELAY_PURPOSE } from '../../lib/leader-relay-names.js'
import { DRAIN_SWAP_WINDOW_MS, paramsAfter, resendThroughSwap, waitHostLink, wakeHostLink } from '../../providers/daemon-drain-resend.js'
import {
  sessionChannelKey, scheduleOfflineAnnouncement, cancelOfflineAnnouncement, offlineAnnouncementPending,
  markAnnouncedOffline, announceOnline, forgetPresence, clearBridgePresence,
} from './bridge-presence.js'

interface PendingRequest {
  resolve: (data: Record<string, unknown>) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

interface BridgeConn {
  ws: WebSocket
  hostAlias: string
  deviceName: string
  order: number
  scope?: 'status-only'
  stillValid?: () => Promise<boolean>
  validating?: boolean
  version?: string
  instanceId?: string
  since: number
  cmdCounter: number
  pending: Map<number, PendingRequest>
  /** Sessions this conn has sent an `attach` for (idempotence guard). */
  attachSent: Set<string>
  /** Phone-only cursor: a raw attach's catch-up must not replay into phone SSE. */
  phoneOffsets: Map<string, number>
  lastInbound: number
  /** Per-socket counters for the close log (bridge-wire.ts). */
  stats: BridgeWireStats
  /** Reassembles `{ev:'chunk'}` frames from a paced daemon uplink. */
  chunks: ChunkAssembler
  /** Streams a server on that host opened to this companion (stream-relay-v1). */
  streams: StreamEndpoint
  /** What the daemon's hello said it does for the companion ('bridge-stream-v1'); empty for an older daemon. */
  capabilities: readonly string[]
}

/**
 * A host server's browser reaching this companion through its daemon
 * (docs/plan/walnut-servers-everywhere.md, "One kind of link"): into this
 * server's own port, which trusts no loopback caller here (cloud mode), and the
 * request carries X-Forwarded-For besides.
 *
 * One purpose goes elsewhere: a witness relay stream ('witness-relay', core/leader/switch/witness-relay.ts), a stream
 * the host's service parks here so a caller of this box's witness door reaches that host's witness door. Only while
 * this box opens the witness door (capability witness-door); never into this server's port.
 */
function bridgeStreams(ws: WebSocket, hostAlias: string): StreamEndpoint {
  return createStreamEndpoint({
    send: (frame) => { ws.send(JSON.stringify(frame)) },
    accept: (info) => {
      if (info.from === 'follower' && info.purpose === WITNESS_RELAY_PURPOSE) {
        if (!hasCapability('witness-door')) return null
        return (stream) => { void import('../../core/leader/switch/witness-relay.js').then((m) => m.relayHub().park(hostAlias, stream), () => stream.destroy()) }
      }
      const root = getSelfApiRoot()
      if (info.from !== 'follower' || !root) return null
      const port = Number(new URL(root).port)
      return (stream) => {
        log.ws.debug('bridge: a host server stream', { hostAlias, sid: info.sid })
        spliceStream(stream, net.connect(port, '127.0.0.1'))
      }
    },
  })
}

/** The primary box's daemon always registers under this alias (see
 *  cloud-bridge-config.ts bridgeDeviceName: 'bridge-local' → '__local__'). */
const PRIMARY_ALIAS = '__local__'
/** Close code for "replaced by a newer connection from the same host". */
const CLOSE_REPLACED = 4000
/** Close code for a hello whose hostAlias doesn't match the token identity. */
const CLOSE_UNAUTHORIZED = 4001
const DEFAULT_TIMEOUT_MS = 15_000
// A live idle link carries a frame each way about every 15s: the daemon sends
// a bridge-ping after 15s with nothing heard, and each one starts an exchange
// (the marker, our ping RPC, its reply). 75s is several of those missed.
// scripts/bridge-monitor/fake-bridge.mjs models this sweep; classify.test.ts keeps them equal.
const SILENCE_MS = 75_000
const SILENCE_SWEEP_MS = 30_000

const bridges = new Map<string, BridgeConn>()

export type BridgeSessionEventHandler = (event: Record<string, unknown>, rawFrame?: string, frameBytes?: number) => void
const sessionEventHandlers = new Map<string, Map<string, Set<BridgeSessionEventHandler>>>()
const RAW_SESSION_EVENTS = new Set(['jsonl', 'exit', 'session_state', 'snapshot', 'stderr_tail'])

/** Session-scoped native events, independent of phone SSE interest. No attach or detach side effects. */
export function addBridgeSessionEventHandler(host: string, sid: string, handler: BridgeSessionEventHandler): () => void {
  let sessions = sessionEventHandlers.get(host)
  if (!sessions) { sessions = new Map(); sessionEventHandlers.set(host, sessions) }
  let handlers = sessions.get(sid)
  if (!handlers) { handlers = new Set(); sessions.set(sid, handlers) }
  const bucket = handlers
  const hostBucket = sessions
  bucket.add(handler)
  return () => {
    bucket.delete(handler)
    if (bucket.size === 0 && hostBucket.get(sid) === bucket) hostBucket.delete(sid)
    if (hostBucket.size === 0 && sessionEventHandlers.get(host) === hostBucket) sessionEventHandlers.delete(host)
  }
}

function deliverSessionEvent(host: string, sid: string, event: Record<string, unknown>, rawFrame?: string): void {
  const handlers = sessionEventHandlers.get(host)?.get(sid)
  if (!handlers) return
  // Native bytes already exist, including reassembled frames. Count once, not
  // once per reader, and never serialize the same large event for fan-out.
  const frameBytes = rawFrame === undefined ? undefined : Buffer.byteLength(rawFrame)
  for (const handler of [...handlers]) {
    try { handler(event, rawFrame, frameBytes) } catch { log.ws.warn('bridge: session event handler failed', { hostAlias: host, sessionId: sid }) }
  }
}

function sessionsBridgeOffline(host: string): void {
  const sessions = sessionEventHandlers.get(host)
  if (!sessions) return
  for (const sid of [...sessions.keys()]) deliverSessionEvent(host, sid, { ev: 'bridge-offline', sid })
}
/** Sockets that connected but haven't sent their hello yet. */
interface PendingHello {
  deviceName: string
  order: number
  scope?: 'status-only'
  timer: NodeJS.Timeout
  stats: BridgeWireStats
  stillValid?: () => Promise<boolean>
  verifying?: boolean
  queued: string[]
  queuedBytes: number
}
const preHello = new Map<WebSocket, PendingHello>()
let bridgeOrder = 0
/**
 * Durable phone interest per host. `attachSent` is per-SOCKET idempotence and
 * dies with the conn — when a bridge redials, the new conn must re-attach
 * every session that still has live SSE consumers, or those phones stay on
 * "bridge-offline" forever (the bridge-online event went to an empty set).
 */
const hostInterest = new Map<string, Set<string>>()
/**
 * Callers parked in waitForBridge(), per host alias. A routine bridge teardown
 * re-registers within seconds (the daemon's own redial loop), so a request that
 * lands inside that hole can wait for the redial instead of failing — see
 * relayLaunchAction in routes/session-launch-v1.ts. Waiters are woken by
 * registerBridge and are removed on BOTH settle paths (wake and timeout).
 */
const bridgeWaiters = new Map<string, Set<(connected: boolean) => void>>()
/**
 * When each alias's bridge was last seen to GO AWAY (epoch ms). Written where
 * the conn leaves the map, cleared by a successful re-registration, so the value
 * is always the LATEST loss of a link this process actually had — never an
 * invented duration on a freshly restarted replica.
 *
 * Exists because "no live bridge" alone is not actionable: a host in deep sleep
 * wakes only for short windows and can be unreachable for minutes at a time,
 * which without a duration reads exactly like a brief redial hole. Naming the
 * duration is what tells the user to wake the host.
 */
const bridgeLossAt = new Map<string, number>()

let silenceSweepTimer: NodeJS.Timeout | null = null

function ensureSilenceSweep(): void {
  if (silenceSweepTimer) return
  silenceSweepTimer = setInterval(() => {
    const now = Date.now()
    for (const conn of bridges.values()) {
      if (conn.stillValid && !conn.validating) {
        conn.validating = true
        void credentialStillValid(conn.stillValid).then((valid) => {
          conn.validating = false
          if (!valid && bridges.get(conn.hostAlias) === conn) revokeBridge(conn)
        })
      }
      if (now - conn.lastInbound > SILENCE_MS) {
        log.ws.warn('bridge: host silent — dropping', {
          hostAlias: conn.hostAlias, silentMs: now - conn.lastInbound,
        })
        conn.stats.initiator = 'silence'
        try { conn.ws.close() } catch { /* already closed */ }
      }
    }
  }, SILENCE_SWEEP_MS)
  silenceSweepTimer.unref?.()
}

function channelKey(sessionId: string): string {
  return sessionChannelKey(sessionId)
}

/**
 * The CLI's last reported turn state per session (session_state_changed), to
 * find the turn-start EDGE: `requires_action → running` is the same turn
 * resuming after a permission answer, not a new one.
 */
const lastCliState = new Map<string, string>()
function noteCliState(sessionId: string, state: string): string | undefined {
  const prev = lastCliState.get(sessionId)
  lastCliState.delete(sessionId)
  lastCliState.set(sessionId, state)
  while (lastCliState.size > 2_000) lastCliState.delete(lastCliState.keys().next().value as string)
  return prev
}

/**
 * The words a host's session streams to the phone through this bridge, held while they do not read
 * in the user's language (lib/reply-language-live.ts), as the primary's own stream holds them
 * (session-event-sse.ts): a reply the turn-end check sends back, or a progress line in another
 * language, never reaches the phone. Per session, the message being written and its hold.
 */
const MAX_HELD = 500
const held = new Map<string, { hold: LiveReplyHold; msgId?: string }>()
function heldOf(sessionId: string): { hold: LiveReplyHold; msgId?: string } {
  let h = held.get(sessionId)
  if (h) { held.delete(sessionId); held.set(sessionId, h); return h }
  h = { hold: new LiveReplyHold() }
  held.set(sessionId, h)
  while (held.size > MAX_HELD) held.delete(held.keys().next().value as string)
  return h
}
/** A turn starts or ends: what is still held was its reply, and goes out now. */
function releaseHeld(key: string, sessionId: string): void {
  const words = held.get(sessionId)?.hold.next() ?? ''
  if (words) emitSse(key, 'text-delta', { delta: words })
}

/** A tool starts: what is still held was a progress line, dropped when it reads in another language. */
function releaseStep(key: string, sessionId: string): void {
  const words = held.get(sessionId)?.hold.stepEnds(liveHoldScript()) ?? ''
  if (words) emitSse(key, 'text-delta', { delta: words })
}

/** Map a raw daemon jsonl line to phone SSE events (main lane only). */
export function forwardJsonlLine(sessionId: string, line: string): void {
  let parsed: Record<string, unknown>
  try { parsed = JSON.parse(line) } catch { return }
  const key = channelKey(sessionId)
  const type = parsed.type as string

  if (type === 'stream_event') {
    // Live deltas. Subagent deltas arrive via full assistant lines instead,
    // so no parent_tool_use_id filtering is needed on this branch.
    const se = parsed as { event?: { type?: string; message?: { id?: unknown }; content_block?: { type?: string }; delta?: { type?: string; text?: string; thinking?: string } } }
    if (se.event?.type === 'message_start') {
      const id = se.event.message?.id
      heldOf(sessionId).msgId = typeof id === 'string' && id ? id : undefined
      return
    }
    // A tool call begins: the words before it are a progress line, known 1 to 3 s before its whole line comes.
    if (se.event?.type === 'content_block_start' && se.event.content_block?.type === 'tool_use') releaseStep(key, sessionId)
    const delta = se.event?.type === 'content_block_delta' ? se.event.delta : undefined
    if (delta?.type === 'text_delta' && delta.text) {
      const h = heldOf(sessionId)
      const words = h.hold.text(h.msgId, delta.text, liveHoldScript())
      if (words) emitSse(key, 'text-delta', { delta: words })
    }
    else if (delta?.type === 'thinking_delta' && delta.thinking) emitSse(key, 'thinking', { delta: delta.thinking })
    return
  }

  // Any other line is new transcript content: a cached fresh read of this
  // session no longer answers "what does it say now" (bridge-read-history.ts).
  noteSessionContentChanged(sessionId)
  const taken = bridgeLineTaken(sessionId, parsed)
  if (taken) emitSse(key, 'line-taken', taken)

  if (type === 'assistant') {
    // Tool starts only — text already streamed via stream_event deltas, and
    // re-emitting full text blocks here would duplicate it on the phone.
    if (parsed.parent_tool_use_id) return
    // Claude Code's own error reply ("Prompt is too long") is never streamed as deltas: its error
    // line, the frame the primary's own stream sends for it (routes/session-stream-v1.ts).
    const cliError = cliErrorRowText(parsed as Parameters<typeof cliErrorRowText>[0])
    if (cliError) {
      emitSse(key, 'cli-error', { message: cliError })
      return
    }
    const content = (parsed.message as { content?: unknown[] } | undefined)?.content
    if (!Array.isArray(content)) return
    // A tool starts: the words held before it were a progress line, shown unless they read in another language.
    if (content.some((block) => (block as { type?: string }).type === 'tool_use')) releaseStep(key, sessionId)
    for (const block of content) {
      const b = block as { type?: string; id?: string; name?: string; input?: Record<string, unknown> }
      if (b.type === 'tool_use') {
        const detail = toolDetail(b.name ?? '', b.input)
        // Additive, and the same pair the primary box puts on this contract
        // (routes/session-stream-v1.ts): `detail` is the collapsed one-liner, which
        // for Bash prefers `description`, so the command itself only reaches the
        // phone through `inputPreview` (bounded to 2000 chars and masked).
        const inputPreview = toolInputPreview(b.input)
        emitSse(key, 'tool', {
          name: b.name ?? 'unknown', toolUseId: b.id ?? '',
          ...(detail ? { detail } : {}),
          ...(inputPreview ? { inputPreview } : {}),
        })
      }
    }
    return
  }

  if (type === 'user') {
    if (parsed.parent_tool_use_id) return
    // Mobile turn-start marker (appendUserMarker) — the phone already shows
    // its optimistic bubble; other user lines carry tool results.
    if (parsed.subtype === 'walnut-injected') return
    const content = (parsed.message as { content?: unknown[] } | undefined)?.content
    if (!Array.isArray(content)) return
    for (const block of content) {
      const b = block as { type?: string; tool_use_id?: string; content?: unknown }
      if (b.type === 'tool_result') {
        // Additive: the same bounded, masked excerpt (700 chars + an ellipsis) the
        // history row carries, so a finished live row on a replica can show its
        // output before the transcript is read back. Without it the phone's drawer
        // said "No output" for a tool that had output. The `content` field is a
        // string or a block array, hence toolResultText; the FULL text still only
        // travels through the row's `detailRef` read.
        const resultPreview = toolResultPreview(toolResultText(b.content))
        emitSse(key, 'tool-result', {
          toolUseId: b.tool_use_id ?? '',
          ...(resultPreview ? { resultPreview } : {}),
        })
      }
    }
    return
  }

  if (type === 'result') {
    releaseHeld(key, sessionId)
    emitSse(key, 'turn-end', {})
    return
  }

  // The frame the primary's own stream sends while the CLI makes room in its context (session-event-sse.ts).
  // Claude Code repeats the start every 30 s, so a phone that attaches late hears of it too.
  if (type === 'system' && !parsed.parent_tool_use_id && (parsed.subtype === 'compact_boundary' || (parsed.subtype === 'status' && parsed.status === 'compacting'))) {
    emitSse(key, 'compacting', { on: parsed.subtype === 'status' }, { buffer: false })
    return
  }

  if (type === 'system' && parsed.subtype === 'session_state_changed') {
    // The CLI's authoritative turn state (every daemon spawn sets
    // CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1). Without this mapping the
    // phone conversation header froze on whatever status the page attached
    // with — "Idle" through an entire visible turn (2026-08-16): this lane
    // forwarded deltas/tools/results but never a status frame, and the
    // daemon's own `session_state` broadcasts only cover spawn/adopt/death.
    // requires_action = paused mid-turn on a permission prompt — still a
    // live turn (same projection as session-snapshot-apply's waiting→running).
    const state = parsed.state as string | undefined
    const prev = state ? noteCliState(sessionId, state) : undefined
    if (state === 'running' || state === 'requires_action') {
      // A turn STARTS: open a fresh replay window, as the primary's own stream
      // does (routes/session-stream-v1.ts). Without it the replica's window
      // spanned every turn since the channel was created, and a reconnecting
      // phone was replayed all of them.
      if (state === 'running' && prev !== 'running' && prev !== 'requires_action') {
        releaseHeld(key, sessionId)
        noteTurnGoesOn(sessionId)
        emitSse(key, 'turn-start', {}, { reset: true })
      }
      emitSse(key, 'status', { processStatus: 'running' })
    } else if (state === 'idle') {
      emitSse(key, 'status', { processStatus: 'idle' })
    }
    return
  }
}

function handleFrame(conn: BridgeConn, raw: string): void {
  if (conn.scope === 'status-only' && Buffer.byteLength(raw) > 65_536) { revokeBridge(conn); return }
  conn.lastInbound = Date.now()
  let msg: Record<string, unknown>
  try { msg = JSON.parse(raw) } catch { return }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.ev !== undefined && typeof msg.ev !== 'string') return
  if (conn.hostAlias === PRIMARY_ALIAS && primaryBridgeActivityHandlers.size && Date.now() - primaryBridgeActivityAt >= 15_000) {
    primaryBridgeActivityAt = Date.now()
    for (const handler of primaryBridgeActivityHandlers) {
      try { handler() } catch { log.ws.warn('bridge: primary activity handler failed') }
    }
  }

  // A paced daemon splits big frames once we asked it to (bridge.peer): the
  // joined parts are the original frame.
  if (conn.scope === 'status-only' && msg.ev && msg.ev !== 'bridge-ping') {
    revokeBridge(conn)
    return
  }
  if (msg.ev === 'chunk') {
    const whole = conn.chunks.accept(msg)
    if (whole !== null) handleFrame(conn, whole)
    return
  }

  // RPC response — settle the pending request.
  if (typeof msg.id === 'number' && conn.pending.has(msg.id)) {
    const req = conn.pending.get(msg.id)!
    conn.pending.delete(msg.id)
    clearTimeout(req.timer)
    req.resolve(msg)
    return
  }

  const ev = msg.ev as string | undefined
  if (!ev) return

  // Reassembled native records only. A raw reader never enrolls a phone SSE channel.
  if (typeof msg.sid === 'string' && RAW_SESSION_EVENTS.has(ev) && bridges.get(conn.hostAlias) === conn) {
    deliverSessionEvent(conn.hostAlias, msg.sid, msg, raw)
  }

  if (ev.startsWith('stream-')) {
    conn.streams.handle(msg)
    return
  }

  if (ev === 'bridge-ping') {
    // Answer with a real RPC ping. The daemon tears the link down 45 to 50s
    // after the last INBOUND frame (BRIDGE_WATCHDOG in daemon-core.ts). With no
    // phone activity the only traffic used to be its own pings, which we
    // silently ate, so every bridge flapped on a ~90s cycle (dial, silence,
    // teardown, redial). Any frame feeds its liveness clock; `ping` is a no-op
    // command every daemon understands. On a busy link these answers are the
    // only frames it hears, which is why it sends a marker after every chunk.
    // Echoing `seq` confirms every byte the daemon wrote before this marker,
    // which is what paces its uplink (bridge-uplink-core.ts); an older daemon
    // ignores the field.
    const ackParams = typeof msg.seq === 'number' ? { ackSeq: msg.seq } : {}
    bridgeRequest(conn.hostAlias, 'ping', ackParams).catch(() => { /* redial path handles it */ })
    return
  }

  if (ev === 'jsonl') {
    const sid = msg.sid as string | undefined
    const line = msg.line as string | undefined
    if (sid && line && conn.attachSent.has(sid)) {
      // Raw catch-up rides the same daemon socket. Versioned lines already seen
      // by the phone stay out of its replay buffer; new live lines still arrive.
      const v = msg.v
      if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) {
        if (v <= (conn.phoneOffsets.get(sid) ?? -1)) return
        conn.phoneOffsets.set(sid, v)
      }
      forwardJsonlLine(sid, line)
    }
    return
  }

  if (ev === 'session_state') {
    const sid = msg.sid as string | undefined
    const state = msg.state as string | undefined
    if (sid && conn.attachSent.has(sid)) {
      emitSse(channelKey(sid), 'status', { processStatus: state === 'dead' ? 'stopped' : 'running' })
      if (state === 'running') {
        // 'running' means the daemon (re)spawned this CLI (cmdStart --resume /
        // adopt). The daemon subscribes only the SPAWN CALLER's ws to the new
        // session's watcher — and an attach made while the CLI was DEAD never
        // created a subscriber at all (cmdAttach's `if (alive)` gate), though
        // it still answered ok and we marked attachSent. Either way this
        // bridge is not in the new subscribers set, so every jsonl line of
        // the resumed turn fans out ONLY to the primary walnut server: the
        // phone sits on a healthy-looking SSE stream and never renders the
        // reply it asked for (2026-08-23 dogfood — cold-resume turn invisible
        // until the app reloads history). Re-attach to join the new watcher.
        // Direct bridgeRequest, NOT bridgeAttachSession: attachSent must stay
        // set (its gate drops jsonl frames), and daemon-side addSubscriber is
        // a Set add — a redundant re-attach costs nothing.
        void bridgeRequest(conn.hostAlias, 'attach', {
          sid, fromOffset: Number.MAX_SAFE_INTEGER,
        }).then((res) => {
          if (res.ok !== true) {
            log.ws.warn('bridge: re-attach on respawn refused', {
              hostAlias: conn.hostAlias, sessionId: sid, error: String(res.error ?? 'unknown'),
            })
          } else if (bridges.get(conn.hostAlias) === conn && conn.attachSent.has(sid)) {
            notePhoneOffset(conn, sid, res)
          }
        }).catch((err: unknown) => {
          log.ws.warn('bridge: re-attach on respawn failed', {
            hostAlias: conn.hostAlias, sessionId: sid,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      }
    }
    return
  }

  if (ev === 'feature-request') {
    if (conn.hostAlias !== PRIMARY_ALIAS || !featureRequestHandler) return
    const source = conn
    void featureRequestHandler(msg.frame).then((result) => {
      if (bridges.get(PRIMARY_ALIAS) !== source) return
      return bridgeRequest(PRIMARY_ALIAS, 'feature.result', { requestId: msg.requestId, result })
    }).catch(() => {})
    return
  }

  if (ev === 'gateway-request') {
    // A host's daemon hands the companion a call its own copy cannot answer,
    // while the companion leads that host (core/leader/backup-gateway.ts). The
    // daemon only sends this when it granted this companion the lead; the
    // handler checks the epoch again. Never the primary's own daemon.
    if (conn.hostAlias === PRIMARY_ALIAS || !gatewayRequestHandler) return
    gatewayRequestHandler(conn.hostAlias, msg)
    return
  }

  if (ev === 'mobile-event') {
    // Slim mobile events feed frame relayed from the primary's daemon
    // (events-v1). Only frames from the primary's own bridge are trusted —
    // a remote exec host's daemon has no business feeding the task/session
    // list. handleBridgeMobileEvent re-validates the kind allowlist.
    if (conn.hostAlias !== '__local__') return
    if (mobileEventHandler) mobileEventHandler(msg.kind, msg.data)
    return
  }
}

/**
 * Cloud-side sink for `mobile-event` frames (registered by events-v1 at
 * startup). Kept as a callback so this transport module never imports the
 * route layer.
 */
let featureRequestHandler: ((frame: unknown) => Promise<unknown>) | null = null
export function setFeatureRequestHandler(handler: typeof featureRequestHandler): void { featureRequestHandler = handler }

let mobileEventHandler: ((kind: unknown, data: unknown) => void) | null = null

export function setMobileEventHandler(handler: ((kind: unknown, data: unknown) => void) | null): void {
  mobileEventHandler = handler
}

/**
 * Cloud-side sink for `gateway-request` frames a host's daemon sends while this
 * companion leads it (registered at startup by the backup leader). Same
 * callback shape and reason as mobileEventHandler. Must not throw.
 */
let gatewayRequestHandler: ((hostAlias: string, frame: Record<string, unknown>) => void) | null = null

export function setGatewayRequestHandler(handler: ((hostAlias: string, frame: Record<string, unknown>) => void) | null): void {
  gatewayRequestHandler = handler
}

/**
 * Cloud-side "the primary's bridge just (re)connected" hook, fired after each
 * successful hello for the PRIMARY alias. Same callback shape and rationale as
 * mobileEventHandler above: this transport module must not reach into core/ or
 * the route layer. Phase 4's offline task-op queue hangs on it so a banked op
 * reaches the Mac the moment the link is back instead of waiting out the 60s
 * sweep. Handlers must be non-throwing and fire-and-forget.
 */
let primaryBridgeConnectedHandler: (() => void) | null = null

export function setPrimaryBridgeConnectedHandler(handler: (() => void) | null): void {
  primaryBridgeConnectedHandler = handler
}

/** Additive multi-handler variant of the hook above — the single-slot setter
 *  is kept for its existing consumer (task-queue) and tests; new drain hooks
 *  (control-queue) register here so they don't clobber each other. Returns an
 *  unhook function. */
const primaryBridgeConnectedHandlers = new Set<() => void>()
const primaryBridgeActivityHandlers = new Set<() => void>()
let primaryBridgeActivityAt = 0

export function addPrimaryBridgeActivityHandler(handler: () => void): () => void {
  primaryBridgeActivityHandlers.add(handler)
  return () => primaryBridgeActivityHandlers.delete(handler)
}

export function addPrimaryBridgeConnectedHandler(handler: () => void): () => void {
  primaryBridgeConnectedHandlers.add(handler)
  return () => primaryBridgeConnectedHandlers.delete(handler)
}

/** Same hook for ANY host's bridge (the primary's included), with the alias that
 *  connected. A phone send held while a remote host was off the bridge drains on
 *  that host's return, not only on the primary's (core/send-queue.ts). */
const hostBridgeConnectedHandlers = new Set<(hostAlias: string) => void>()

export function addBridgeConnectedHandler(handler: (hostAlias: string) => void): () => void {
  hostBridgeConnectedHandlers.add(handler)
  return () => hostBridgeConnectedHandlers.delete(handler)
}

/**
 * Wire an authenticated /bridge socket. Registration completes when the
 * daemon's hello arrives (carries the hostAlias).
 */
let stopRevokeWatch: (() => void) | null = null

async function credentialStillValid(check: () => Promise<boolean>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      check(),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), 5_000) }),
    ])
  } catch {
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function revokeBridge(conn: BridgeConn): void {
  conn.stats.initiator = 'none'
  dropBridge(conn, 'credential revoked')
  try { conn.ws.close(CLOSE_UNAUTHORIZED, 'credential revoked') } catch { /* already closed */ }
}

function watchBridgeRevocations(): void {
  stopRevokeWatch ??= onCredentialsRevoked((names) => {
    const affected = [
      ...[...preHello].filter(([, waiting]) => names.includes(waiting.deviceName)).map(([ws, waiting]) => ({ ws, check: waiting.stillValid })),
      ...[...bridges.values()].filter((conn) => names.includes(conn.deviceName)).map((conn) => ({ ws: conn.ws, check: conn.stillValid })),
    ]
    for (const { ws, check } of affected) {
      const closeRevoked = (valid: boolean): void => {
        if (valid) return
        const waiting = preHello.get(ws)
        if (waiting) { clearTimeout(waiting.timer); preHello.delete(ws) }
        const conn = findConn(ws)
        if (conn) revokeBridge(conn)
        else try { ws.close(CLOSE_UNAUTHORIZED, 'credential revoked') } catch { /* already closed */ }
      }
      // A delayed name notification must not revoke a new token of that name.
      if (check) void credentialStillValid(check).then(closeRevoked)
      else closeRevoked(false)
    }
  })
}

export function attachBridge(ws: WebSocket, deviceName: string, meta?: { clientIp?: string | null; stillValid: () => Promise<boolean>; scope?: 'status-only' }): void {
  watchBridgeRevocations()
  ensureSilenceSweep()
  const stats = newBridgeWireStats(meta?.clientIp ?? null)
  // A daemon that never says hello is holding a slot — drop it.
  const helloTimer = setTimeout(() => {
    preHello.delete(ws)
    stats.initiator = 'hello-timeout'
    try { ws.close() } catch { /* already closed */ }
  }, 10_000)
  preHello.set(ws, { deviceName, order: ++bridgeOrder, timer: helloTimer, stats, stillValid: meta?.stillValid, scope: meta?.scope, queued: [], queuedBytes: 0 })

  ws.on('message', (data) => {
    const raw = data.toString()
    noteFrameIn(stats, Buffer.isBuffer(data) ? data.length : Buffer.byteLength(raw))

    const waiting = preHello.get(ws)
    if (waiting) {
      if (waiting.scope === 'status-only' && Buffer.byteLength(raw) > 65_536) {
        clearTimeout(waiting.timer)
        preHello.delete(ws)
        try { ws.close(1009, 'status frame too large') } catch { /* already closed */ }
        return
      }
      if (waiting.verifying) {
        waiting.queuedBytes += Buffer.byteLength(raw)
        if (waiting.queued.length >= 64 || waiting.queuedBytes > 1_048_576) {
          clearTimeout(waiting.timer)
          preHello.delete(ws)
          try { ws.close(1009, 'hello buffer full') } catch { /* already closed */ }
        } else {
          waiting.queued.push(raw)
        }
        return
      }
      let msg: Record<string, unknown>
      try { msg = JSON.parse(raw) } catch { return }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return
      if (msg.ev !== 'hello' || typeof msg.hostAlias !== 'string') return
      const finishHello = (valid: boolean): void => {
        if (preHello.get(ws) !== waiting) return
        clearTimeout(waiting.timer)
        preHello.delete(ws)
        if (!valid || ws.readyState !== undefined && ws.readyState !== 1) {
          try { ws.close(CLOSE_UNAUTHORIZED, 'credential revoked') } catch { /* already closed */ }
          return
        }
        registerBridge(ws, waiting.deviceName, msg, waiting.stats, waiting.stillValid, waiting.order, waiting.scope)
        const conn = findConn(ws)
        if (conn) for (const queued of waiting.queued) {
          if (findConn(ws) !== conn) break
          handleFrame(conn, queued)
        }
      }
      if (waiting.stillValid) {
        waiting.verifying = true
        void credentialStillValid(waiting.stillValid).then(finishHello)
      } else {
        finishHello(true)
      }
      return
    }

    const conn = findConn(ws)
    if (conn) handleFrame(conn, raw)
  })

  ws.on('close', (code: number, reason: Buffer) => {
    const waiting = preHello.get(ws)
    if (waiting) { clearTimeout(waiting.timer); preHello.delete(ws) }
    const conn = findConn(ws)
    // Counted BEFORE dropBridge rejects them: how many requests the close cut off.
    logBridgeHostClosed(stats, {
      hostAlias: conn?.hostAlias ?? null,
      code,
      reason: reason?.toString() ?? '',
      pendingRpcs: conn?.pending.size ?? 0,
      loopP99Ms: eventLoopP99Ms(),
    })
    if (conn) dropBridge(conn, 'socket closed')
  })

  // close always follows; keep what the error said for the close line.
  ws.on('error', (err: Error) => { stats.wsError = (err?.message ?? String(err)).slice(0, 200) })
}

function findConn(ws: WebSocket): BridgeConn | null {
  for (const conn of bridges.values()) {
    if (conn.ws === ws) return conn
  }
  return null
}

/**
 * A machine token is minted per host as `bridge-<alias>` (see
 * cloud-bridge-config.ts `bridgeDeviceName`; '__local__' → 'local'). The
 * bridge socket's authenticated device name is therefore the ONLY identity the
 * cloud can trust — the `hostAlias` in the hello frame is attacker-choosable.
 * Requiring them to match binds each token to its host, so a leaked/reused
 * machine token can't register as (and evict / MITM) a different host.
 */
function tokenBoundAlias(deviceName: string): string {
  const alias = deviceName.startsWith('bridge-') ? deviceName.slice('bridge-'.length) : deviceName
  return alias === 'local' ? '__local__' : alias
}

function registerBridge(ws: WebSocket, deviceName: string, hello: Record<string, unknown>, stats: BridgeWireStats, stillValid: (() => Promise<boolean>) | undefined, order: number, scope?: 'status-only'): void {
  const hostAlias = hello.hostAlias as string
  if (typeof hello.connId === 'string') stats.connId = hello.connId.slice(0, 80)
  stats.hostAlias = hostAlias.slice(0, 120)
  const boundAlias = tokenBoundAlias(deviceName)
  if (hostAlias !== boundAlias || scope === 'status-only' && hostAlias === PRIMARY_ALIAS) {
    // Token identity and claimed host disagree — impersonation attempt (or a
    // misconfigured daemon). Refuse rather than let it take the host's slot.
    log.ws.warn('bridge: hello hostAlias does not match token identity — rejecting', {
      claimedHostAlias: hostAlias, tokenAlias: boundAlias, deviceName,
    })
    stats.initiator = 'none'
    try { ws.close(CLOSE_UNAUTHORIZED, 'hostAlias/token mismatch') } catch { /* already closed */ }
    return
  }
  const existing = bridges.get(hostAlias)
  if (existing && existing.order > order) {
    stats.initiator = 'replaced'
    try { ws.close(CLOSE_REPLACED, 'superseded') } catch { /* already closed */ }
    return
  }
  if (existing) {
    log.ws.info('bridge: replacing existing connection', { hostAlias })
    existing.stats.initiator = 'replaced'
    try { existing.ws.close(CLOSE_REPLACED, 'replaced') } catch { /* already closed */ }
    dropBridge(existing, 'replaced')
  }
  const conn: BridgeConn = {
    ws,
    hostAlias,
    deviceName,
    order,
    scope,
    stillValid,
    version: hello.version as string | undefined,
    instanceId: hello.instanceId as string | undefined,
    since: Date.now(),
    cmdCounter: 0,
    pending: new Map(),
    attachSent: new Set(),
    phoneOffsets: new Map(),
    lastInbound: Date.now(),
    stats,
    chunks: createChunkAssembler(),
    streams: bridgeStreams(ws, hostAlias),
    capabilities: Array.isArray(hello.capabilities) ? hello.capabilities.filter((c): c is string => typeof c === 'string').slice(0, 32) : [],
  }
  bridges.set(hostAlias, conn)
  // The link is back: this host has no outage to report until it drops again.
  bridgeLossAt.delete(hostAlias)
  // A redial inside the grace window: the phones were never told it was gone.
  cancelOfflineAnnouncement(hostAlias)
  // Wake anything parked on this host's reconnect BEFORE the slower re-attach
  // work below: the waiter only needs the conn to be registered, and its
  // continuation runs as a microtask, so it can never observe a half-built map.
  wakeBridgeWaiters(hostAlias)
  log.ws.info('bridge: host connected', {
    hostAlias, deviceName, version: conn.version,
    sids: Array.isArray(hello.sids) ? hello.sids.length : 0,
    connId: stats.connId,
  })
  // A paced daemon (hello.uplink) may cut big frames for us: say how big.
  if (scope !== 'status-only' && hello.uplink === 1) {
    void bridgeRequest(hostAlias, 'bridge.peer', { chunkBytes: REPLICA_CHUNK_BYTES }).catch(() => { /* frames stay whole */ })
  }
  // Re-attach sessions that still have live phone SSE consumers, THEN tell
  // the phones that were told it was gone that it is back. Interest survives
  // the socket (see hostInterest); without this, a redial left every open
  // conversation on "offline" until the user backed out and reopened it.
  if (scope !== 'status-only') void reattachInterestedSessions(conn)
  // Anything that banked work during the outage gets a chance to drain now
  // (Phase 4's task-op queue). Guarded: a throwing handler must not abort the
  // registration that just succeeded.
  if (hostAlias === PRIMARY_ALIAS) {
    for (const handler of [primaryBridgeConnectedHandler, ...primaryBridgeConnectedHandlers]) {
      if (!handler) continue
      try {
        handler()
      } catch (err) {
        log.ws.warn('bridge: primary-connected handler threw', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }
  for (const handler of hostBridgeConnectedHandlers) {
    try {
      handler(hostAlias)
    } catch (err) {
      log.ws.warn('bridge: host-connected handler threw', {
        hostAlias, error: err instanceof Error ? err.message : String(err),
      })
    }
  }
}

/** Resolve every waiter parked on this alias. Never wakes another alias. */
function wakeBridgeWaiters(hostAlias: string): void {
  // A daemon answers again: requests waiting out a swap go to it (daemon-drain-resend.ts).
  bridgeDrainSeenAt.delete(hostAlias)
  wakeHostLink(`bridge:${hostAlias}`)
  const waiters = bridgeWaiters.get(hostAlias)
  if (!waiters) return
  bridgeWaiters.delete(hostAlias)
  for (const wake of [...waiters]) wake(true)
}

async function reattachInterestedSessions(conn: BridgeConn): Promise<void> {
  const interested = hostInterest.get(conn.hostAlias)
  if (!interested) return
  for (const sid of [...interested]) {
    if (sseConnCount(channelKey(sid)) === 0) { interested.delete(sid); continue }
    try {
      await bridgeAttachSession(conn.hostAlias, sid)
      // It reads on from the end: what the host wrote while the bridge was away never came here.
      noteSseGap(channelKey(sid))
      announceOnline(conn.hostAlias, sid)
    } catch (err) {
      // Attach failed but the socket is still up (per-session refusal — ACP
      // journal / dead CLI — or a transient RPC timeout): the BRIDGE is back
      // regardless, and sends/polling work — tell the phone. Only a socket
      // that died again leaves the page offline (the next redial retries).
      if (bridges.get(conn.hostAlias) === conn) {
        announceOnline(conn.hostAlias, sid)
      }
      log.ws.warn('bridge: re-attach after redial failed', {
        hostAlias: conn.hostAlias, sessionId: sid,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
}

function dropBridge(conn: BridgeConn, reason: string): void {
  // Only drop if this exact conn is still registered (replace races).
  const wasRegistered = bridges.get(conn.hostAlias) === conn
  if (wasRegistered) {
    bridges.delete(conn.hostAlias)
    heardBefore.set(conn.hostAlias, conn.lastInbound)
    // Stamp the loss for lastBridgeLossAt(). A 'replaced' drop stamps too and is
    // cleared by the registration that replaced it a moment later, so a redial
    // never reads as an outage.
    bridgeLossAt.set(conn.hostAlias, Date.now())
    // Raw readers reconnect and attach from their own cursor, even on replacement.
    // A late close from the old socket must not disconnect readers of the new one.
    sessionsBridgeOffline(conn.hostAlias)
  }
  for (const [, req] of conn.pending) {
    clearTimeout(req.timer)
    req.reject(new BridgeLostError())
  }
  conn.pending.clear()
  conn.chunks.clear()
  conn.streams.closeAll('the host\'s bridge closed')
  // Tell the phones only if the host STAYS gone (bridge-presence.ts). A
  // replacement is already connected, and a shutdown is not the host's news.
  if (wasRegistered && reason !== 'replaced' && reason !== 'shutdown') {
    const host = conn.hostAlias
    const attached = [...conn.attachSent]
    scheduleOfflineAnnouncement(host, {
      isConnected: () => bridges.has(host),
      interested: () => new Set([...attached, ...(hostInterest.get(host) ?? [])]),
    })
  }
  log.ws.info('bridge: host disconnected', { hostAlias: conn.hostAlias, reason })
}

// ─── Public API (used by routes/session-stream-v1.ts + status) ─────────────

// ── Streams the companion opens through a host's daemon ('bridge-stream-v1', replica plan WP13) ──

/** Whether the host's daemon said, in its bridge hello, that it does `cap`. */
export function bridgeHasCapability(hostAlias: string, cap: string): boolean {
  return bridges.get(hostAlias)?.capabilities.includes(cap) ?? false
}

/** When the host's bridge last sent a frame (ms epoch), or null with no bridge (core/link/bridge-link.ts heard()). */
export function bridgeLastInbound(hostAlias: string): number | null {
  return bridges.get(hostAlias)?.lastInbound ?? null
}

/** Each host's last inbound byte on the bridge it lost: one number per host. */
const heardBefore = new Map<string, number>()
/** When anything last came from this host's bridge, the live one or the one it lost. Null: not since this server started. */
export function bridgeHeardAt(hostAlias: string): number | null {
  return bridgeLastInbound(hostAlias) ?? heardBefore.get(hostAlias) ?? null
}

/** A byte stream to `to` through the host's daemon (its bridge socket); rejects when the host has no bridge. */
export function openBridgeStream(hostAlias: string, to: 'primary', purpose?: string): Promise<Duplex> {
  const conn = bridges.get(hostAlias)
  if (!conn) return Promise.reject(new Error(`no bridge from ${hostAlias}`))
  return conn.streams.open(to, purpose ? { purpose } : {})
}

export function bridgeForHost(hostAlias: string): { connected: boolean } {
  return { connected: bridges.has(hostAlias) }
}

/**
 * What a phone opening a stream should be told: 'connected'; 'grace' (the
 * bridge just dropped and has not been announced gone, so say online and let
 * the announcement reach this page if it comes); or 'offline'.
 */
export function bridgePhoneState(hostAlias: string): 'connected' | 'grace' | 'offline' {
  if (bridges.has(hostAlias)) return 'connected'
  return offlineAnnouncementPending(hostAlias) ? 'grace' : 'offline'
}

/**
 * A phone opened a stream while the host had no bridge. Record its interest so
 * the redial re-attaches it; when its attach frame said offline, it is owed a
 * `bridge-online` on that redial.
 */
export function noteStreamWithoutBridge(hostAlias: string, sessionId: string, told: 'online' | 'offline'): void {
  let interested = hostInterest.get(hostAlias)
  if (!interested) { interested = new Set(); hostInterest.set(hostAlias, interested) }
  interested.add(sessionId)
  if (told === 'offline') markAnnouncedOffline(hostAlias, sessionId)
}

/**
 * Wait until a bridge for `hostAlias` is registered. Resolves true the moment
 * one is (immediately when it already was), false when `timeoutMs` elapses
 * first. Never rejects: "did the link come back" is the whole answer.
 *
 * This exists because a bridge hole is usually momentary — a teardown plus the
 * daemon's redial is a couple of seconds — while the requests riding it (a
 * mobile session launch) have nothing to fall back on and used to fail hard the
 * instant bridgeRequest found no socket.
 */
export function waitForBridge(hostAlias: string, timeoutMs: number): Promise<boolean> {
  if (bridges.has(hostAlias)) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    let settled = false
    let waiters = bridgeWaiters.get(hostAlias)
    if (!waiters) { waiters = new Set(); bridgeWaiters.set(hostAlias, waiters) }
    const holder = waiters
    const settle = (connected: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      holder.delete(settle)
      // Only drop the bucket if it is still OURS: a wake already replaced the
      // map entry, and a later waiter may have installed a fresh set since.
      if (holder.size === 0 && bridgeWaiters.get(hostAlias) === holder) bridgeWaiters.delete(hostAlias)
      resolve(connected)
    }
    const timer = setTimeout(() => settle(false), timeoutMs)
    timer.unref?.()
    holder.add(settle)
  })
}

/**
 * Epoch ms of the most recent moment this process lost the bridge for
 * `hostAlias`, or null when there is nothing honest to report: the bridge is
 * live, or this process never had it (a replica that just restarted knows
 * nothing about how long the host has been down, and must not guess).
 */
export function lastBridgeLossAt(hostAlias: string): number | null {
  return bridgeLossAt.get(hostAlias) ?? null
}

export function bridgeHosts(opts: { executionOnly?: boolean } = {}): Array<{ hostAlias: string; since: number; version?: string }> {
  return [...bridges.values()].filter((c) => !opts.executionOnly || c.scope !== 'status-only').map((c) => ({
    hostAlias: c.hostAlias, since: c.since, version: c.version,
  }))
}

export class BridgeOfflineError extends Error {
  constructor(hostAlias: string) { super(`No live bridge for host: ${hostAlias}`) }
}

/** No answer came within the request's deadline (the same words as before, for callers that read them). */
export class BridgeTimeoutError extends Error {}

/** The bridge closed while a request on it waited for its answer. */
export class BridgeLostError extends Error {
  constructor() { super('bridge disconnected') }
}

/**
 * The daemon ANSWERED an attach RPC with an error — the bridge transport is
 * healthy; only THIS session has no tailable stream on that host (dead CLI,
 * or an ACP/codex session whose journal is keyed by its runtimeId rather than
 * the walnut sid). Callers must not classify this as host-unreachable: doing
 * so painted "Mac unreachable — read-only" on one session while its neighbors
 * streamed fine over the same bridge (2026-08-16), and read-only wrongly
 * bricked the composer even though the durable send relay works.
 */
export class BridgeAttachRefusedError extends Error {
  constructor(hostAlias: string, sessionId: string, reason: string) {
    super(`attach refused by ${hostAlias} for ${sessionId}: ${reason}`)
  }
}

/** When each host's daemon last refused a bridge command because it is shutting down. */
const bridgeDrainSeenAt = new Map<string, number>()

/**
 * A daemon swap is invisible through the bridge too: a command the old daemon refused while it
 * drains, or one the swap left without a bridge, is sent again once the new daemon dials in.
 */
function throughSwap(hostAlias: string, cmd: string, timeoutMs: number, once: (budget: number, spent: number) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  // A bridge still listed while its socket closes is no link to send on (its 'close' has not run yet).
  const open = () => { const conn = bridges.get(hostAlias); return !!conn && (conn.ws.readyState === undefined || conn.ws.readyState === 1) }
  // resend-holds: passed on: each caller of throughSwap sends its params through paramsAfter.
  return resendThroughSwap(cmd, {
    once,
    failure: (err) => (err instanceof BridgeOfflineError ? 'no-link' : err instanceof BridgeLostError ? 'lost' : null),
    swapUnderway: () => Date.now() - (bridgeDrainSeenAt.get(hostAlias) ?? 0) < DRAIN_SWAP_WINDOW_MS,
    noteRefusal: () => { bridgeDrainSeenAt.set(hostAlias, Date.now()) },
    waitLink: (ms, fresh) => waitHostLink(`bridge:${hostAlias}`, ms, fresh ? () => false : open),
    onWait: (why) => log.ws.info('bridge: a request waits out a daemon swap', { hostAlias, cmd, why }),
  }, timeoutMs)
}

/** Send one RPC to a host's daemon and await its `{id, ...}` response. */
export function bridgeRequest(
  hostAlias: string,
  cmd: string,
  params: Record<string, unknown> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  noteWordsSent(cmd, params)
  return throughSwap(hostAlias, cmd, timeoutMs, (budget, spent) => bridgeRequestOnce(hostAlias, cmd, paramsAfter(cmd, params, spent), budget))
}

function bridgeRequestOnce(
  hostAlias: string,
  cmd: string,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const conn = bridges.get(hostAlias)
  if (!conn) return Promise.reject(new BridgeOfflineError(hostAlias))
  if (conn.scope === 'status-only') {
    if (cmd !== 'ping' && cmd !== 'status') return Promise.reject(new Error('Status-only bridge refuses this command'))
    const allowed = cmd === 'ping' ? ['nonce', 'ackSeq'] : ['nonce']
    if (Object.keys(params).some((key) => !allowed.includes(key))) return Promise.reject(new Error('Status-only bridge refuses these parameters'))
  }
  const id = ++conn.cmdCounter
  return dispatchBridgeRequest(conn, id, cmd, JSON.stringify({ id, cmd, ...params }), timeoutMs)
}

/**
 * Internal, worker-prepared send parameters (lib/cloud-session-payload.ts).
 * The worker constructs a field allowlist, never caller-supplied id/cmd keys.
 * No JSON parse or large stringify is allowed on this dispatch path.
 */
export function bridgeRequestPrepared(
  hostAlias: string,
  cmd: 'send',
  encodedParams: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  // resend-holds: none: a prepared `send`, which holds nothing on the daemon (HELD_FOR_FIELDS).
  return throughSwap(hostAlias, cmd, timeoutMs, (budget) => bridgeRequestPreparedOnce(hostAlias, cmd, encodedParams, budget))
}

function bridgeRequestPreparedOnce(
  hostAlias: string,
  cmd: 'send',
  encodedParams: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const conn = bridges.get(hostAlias)
  if (!conn || conn.ws.readyState !== undefined && conn.ws.readyState !== 1) return Promise.reject(new BridgeOfflineError(hostAlias))
  if (conn.scope === 'status-only') return Promise.reject(new Error('Status-only bridge refuses this command'))
  if (cmd !== 'send' || !encodedParams.startsWith('{') || !encodedParams.endsWith('}')) {
    return Promise.reject(new Error('Invalid prepared bridge parameters'))
  }
  const id = ++conn.cmdCounter
  const frame = `{"id":${id},"cmd":"send",${encodedParams.slice(1)}`
  return dispatchBridgeRequest(conn, id, cmd, frame, timeoutMs)
}

function dispatchBridgeRequest(conn: BridgeConn, id: number, cmd: string, frame: string, timeoutMs: number): Promise<Record<string, unknown>> {
  // A frame over the daemon's cap closes its bridge socket: refused before a byte goes.
  try { assertFrameFits(frame, `the ${cmd} command`, conn.hostAlias) } catch (err) { return Promise.reject(err) }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      conn.pending.delete(id)
      reject(new BridgeTimeoutError(`bridge request timed out: ${cmd} → ${conn.hostAlias}`))
    }, timeoutMs)
    conn.pending.set(id, { resolve, reject, timer })
    try {
      conn.ws.send(frame)
      noteFrameOut(conn.stats, Buffer.byteLength(frame))
    } catch (err) {
      conn.pending.delete(id)
      clearTimeout(timer)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/**
 * Ensure the daemon streams a session's jsonl over this bridge (idempotent).
 * fromOffset MAX_SAFE_INTEGER = future-only; the phone's initial state comes
 * from the transcript fetch, so no byte replay is needed here.
 */
export async function bridgeAttachSession(hostAlias: string, sessionId: string): Promise<void> {
  let interested = hostInterest.get(hostAlias)
  if (!interested) { interested = new Set(); hostInterest.set(hostAlias, interested) }
  interested.add(sessionId)
  const conn = bridges.get(hostAlias)
  if (!conn) throw new BridgeOfflineError(hostAlias)
  if (conn.attachSent.has(sessionId)) return
  const res = await bridgeRequest(hostAlias, 'attach', {
    sid: sessionId, fromOffset: Number.MAX_SAFE_INTEGER,
  })
  // A settled { ok: false } reply is a per-SESSION refusal (e.g. "session not
  // found" for an ACP/codex sid whose journal lives under its runtimeId) — the
  // transport round-tripped fine. Distinguish it from BridgeOfflineError /
  // request-timeout so callers don't report a healthy host as unreachable.
  if (res.ok !== true) {
    throw new BridgeAttachRefusedError(hostAlias, sessionId, String(res.error ?? 'unknown'))
  }
  if (bridges.get(hostAlias) !== conn) throw new BridgeOfflineError(hostAlias)
  notePhoneOffset(conn, sessionId, res)
  conn.attachSent.add(sessionId)
}

function notePhoneOffset(conn: BridgeConn, sid: string, res: Record<string, unknown>): void {
  const offset = res.currentOffset ?? res.offset
  if (typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0) {
    conn.phoneOffsets.set(sid, Math.max(conn.phoneOffsets.get(sid) ?? 0, offset))
  }
}

/** Interest bookkeeping: the last phone SSE consumer for a session left. */
export function bridgeDetachSession(hostAlias: string, sessionId: string): void {
  // The daemon has no unsubscribe-per-sid RPC; dropping our interest flag
  // stops the SSE forwarding, and the daemon-side subscription dies with the
  // socket. Cheap and correct for a single-digit session count.
  bridges.get(hostAlias)?.attachSent.delete(sessionId)
  bridges.get(hostAlias)?.phoneOffsets.delete(sessionId)
  hostInterest.get(hostAlias)?.delete(sessionId)
  forgetPresence(hostAlias, sessionId)
}

/** Tests / shutdown: close everything. */
export function closeAllBridges(): void {
  for (const conn of [...bridges.values()]) {
    conn.stats.initiator = 'none'
    try { conn.ws.close() } catch { /* already closed */ }
    dropBridge(conn, 'shutdown')
  }
  for (const [ws, waiting] of preHello) {
    clearTimeout(waiting.timer)
    waiting.stats.initiator = 'none'
    try { ws.close() } catch { /* already closed */ }
  }
  preHello.clear()
  clearBridgePresence()
  lastCliState.clear()
  if (silenceSweepTimer) { clearInterval(silenceSweepTimer); silenceSweepTimer = null }
  stopRevokeWatch?.()
  stopRevokeWatch = null
}
