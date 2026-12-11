/**
 * /api/v1 session talk endpoints — send text INTO a Claude Code session and
 * stream its output back (mobile app conversation page).
 *
 *   POST /sessions/:id/messages  { text } → 202 { messageId }
 *   GET  /sessions/:id/stream    SSE: snapshot / turn-start / text-delta /
 *        thinking / tool / tool-result / status / turn-end / error /
 *        bridge-offline / bridge-online
 *
 * Primary box (!CLOUD_MODE): direct — sendMessageToSession() for sends (full
 * queue + resume fallback semantics), ONE global bus subscriber with an
 * interest set for streaming.
 *
 * Cloud box: proxied over the daemon bridge (ws/bridge-registry.ts). The
 * session's host comes from core/sessions/cloud-session-host.ts (synced
 * projection first, the primary asked directly when the projection's bounded
 * list does not carry the session). Sends ride the narrow
 * `session.message` relay: daemon → connected walnut server → the SAME
 * durable message queue web sends use (sendMessageToSession + reconnect
 * redelivery), so a daemon/CLI death anywhere mid-flight converts to delayed
 * delivery instead of loss (the 2026-08-13 phone-send data-loss family:
 * the old direct marker→send/bridgeResume sequence had no queue, and a
 * silent daemon death between the steps ate the message while the marker
 * left a ghost user bubble). Old daemons (no session.message) and a
 * primary-down window fall back to the direct sequence — reordered to
 * deliver FIRST and append the transcript marker only after confirmed
 * delivery, so a ghost bubble can no longer outlive its message. No bridge
 * is 503 bridge_offline (retryable); only a genuinely unknown/dead session
 * is 404/409, and "unknown" here means the PRIMARY said so — a primary that
 * cannot be reached is 503 bridge_offline like every other unreachable hop.
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { role } from '../../core/server-role.js'
import { bus } from '../../core/event-bus.js'
import { attachSse, sseConnCount } from '../sse-channels.js'
import { emitSessionEventSse, sessionChannelKey as channelKey, withoutHeldWords } from '../session-event-sse.js'
import { liveHoldScript } from '../../core/reply-language-gate-setting.js'
import { sessionStreamBuffer, budgetSnapshotBlocks } from '../session-stream-buffer.js'
import { resolveCloudSessionHost, PrimaryUnreachableError } from '../../core/sessions/cloud-session-host.js'
import { resolveHostOrAnswer } from './cloud-session-send.js'
import { postSessionMessage, getSessionMessageStatus } from './session-send-v1.js'
import { putLocalUploadChunk, putSessionUploadChunk, uploadChunkBody } from './session-upload-v1.js'
import { parseTailRead, readTailWindowPage, type TailRead, type TailWant } from '../../core/sessions/transcript-tail-window.js'
import { log } from '../../logging/index.js'
import { drawnBefore } from '../../core/sessions/caught-up.js'

export const sessionStreamV1Router = Router()

const SID_RE = /^[A-Za-z0-9_-]+$/

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } })
}

// ─── Interest set: which sessions have (or recently had) live SSE conns ─────
//
// ONE global bus subscriber serves every session stream. Per-connection
// subscribers would fan out every delta N times and leak on abrupt closes
// (the event-loop-starvation incident class). The 30s linger keeps a briefly
// reconnecting phone (app backgrounded → foregrounded) from missing the gap
// between unsubscribe and resubscribe.

const LINGER_MS = 30_000
const interested = new Map<string, {
  conns: number
  linger?: NodeJS.Timeout
  /** Highest statusRevision relayed for this session (see the status case). */
  statusRevision?: number
}>()
let busSubscribed = false
/** Latched by the first cloud-OWNED stream attach — see ensureBusSubscriber. */
let busAllowedOnCloud = false

function addInterest(sessionId: string, allowOnCloud = false): void {
  if (allowOnCloud) busAllowedOnCloud = true
  const entry = interested.get(sessionId) ?? { conns: 0 }
  if (entry.linger) { clearTimeout(entry.linger); entry.linger = undefined }
  entry.conns += 1
  interested.set(sessionId, entry)
  ensureBusSubscriber()
}

function dropInterest(sessionId: string): void {
  const entry = interested.get(sessionId)
  if (!entry) return
  entry.conns = Math.max(0, entry.conns - 1)
  if (entry.conns === 0) {
    if (entry.linger) clearTimeout(entry.linger)
    entry.linger = setTimeout(() => { interested.delete(sessionId) }, LINGER_MS)
    entry.linger.unref?.()
  }
}

/** Test hook: reset interest state between server instances. */
export function resetSessionStreamInterest(): void {
  for (const entry of interested.values()) {
    if (entry.linger) clearTimeout(entry.linger)
  }
  interested.clear()
}

// ─── Bus → SSE mapping (primary box) ────────────────────────────────────────
//
// The mapping itself is session-event-sse.ts (the companion's listener of a host's
// sessions says the host's facts through the same one).

function ensureBusSubscriber(): void {
  // CLOUD_MODE normally has no local session events to map (they arrive from the
  // bridge as pre-mapped SSE frames). A cloud-exec companion DOES run sessions
  // locally, so the subscriber is needed there — `allowOnCloud` is passed only
  // from the cloud-owned branch, never from the relay branch, so a relay-only box
  // keeps its zero-subscriber behavior.
  if (busSubscribed || (CLOUD_MODE && !busAllowedOnCloud)) return
  busSubscribed = true
  // Read the user's script now, so the first reply a phone streams is held to it (session-event-sse.ts).
  liveHoldScript()
  bus.subscribe('session-sse', async (event) => {
    // A line read again after a restart is never streamed to a phone again (core/sessions/caught-up.ts).
    if (drawnBefore(event, { keepsReplays: true })) return
    const d = event.data as Record<string, unknown>
    const sid = typeof d.sessionId === 'string' ? d.sessionId : undefined
    if (!sid || !interested.has(sid)) return
    if (event.name === 'session:status-changed') {
      if (typeof d.process_status !== 'string' || !d.process_status) return
      // Every status event is a whole record stamped with its statusRevision,
      // and two writers' events can reach the bus out of order (the runner's
      // echo of an older record landing after the snapshot's newer one). The
      // web console drops the older one by revision; the phone's frame has no
      // revision to sort by, so the older one is dropped here.
      const entry = interested.get(sid)
      const rev = typeof d.statusRevision === 'number' ? d.statusRevision : undefined
      if (entry && rev !== undefined) {
        if (entry.statusRevision !== undefined && rev < entry.statusRevision) return
        entry.statusRevision = rev
      }
    }
    await emitSessionEventSse(sid, event.name, d, event.source)
  }, { global: true, interest: ['session:'] })
}

// ─── Cloud path: session → host lookup + bridge send sequence ───────────────

// Host lookup lives in core/sessions/cloud-session-host.ts: own registry →
// projection → launch seed → ask the PRIMARY over the existing `detail` control
// relay. Every cloud branch below goes through it, because the projection is a
// bounded LIST projection ("what to show") and was being used as an EXISTENCE
// oracle ("does it exist") — existence is the primary's to answer. A session
// stopped for more than STOPPED_RETENTION_DAYS is not in the list, and the send
// answered its own local 404 for a session the primary knew about.
//
// The send itself (relay, hold, direct path, deadline): cloud-session-send.ts.

// ─── Cloud fresh transcript: raw jsonl over the bridge → slim tail ──────────
// (the parse: core/sessions/transcript-from-jsonl.ts)

/**
 * What a fresh read over the bridge gave: the transcript, or why not. `missed` only when a live
 * read was asked of a host and did not come: the daemon refused it, the request failed or timed
 * out (`slow_source`), or the host's bridge is down while the session runs or idles. The copy the
 * caller serves then says it is the copy (api-v1.ts degradedMark). No `missed` where no live read
 * applies: a session the companion runs itself (its CLI is here, no bridge), an engine whose stream
 * is not keyed by the session id (the read answers no lines), a stopped session (its copy is the
 * whole of it), no host resolved.
 */
export type BridgeTranscriptRead =
  | { ok: true; transcript: Record<string, unknown> }
  | { ok: false; why: 'refused' | 'failed' | 'timeout' | 'offline' | 'companion_owned' | 'no_lines' | 'stopped' | 'no_host'; missed?: 'slow_source' | 'source_failed' }

/** How long one tail window's bridge read may take. */
const TAIL_WINDOW_READ_MS = 10_000

/** The daemon answered the read with a refusal (an older daemon's `not_owner`, an unknown sid). */
class ReadRefusedError extends Error {}

/**
 * Build a SessionTranscript-shaped payload by reading the session's live jsonl over the daemon
 * bridge (read-history RPC), bounded by the bridge request's own deadline. A session its host's own
 * server runs is read too: the daemon judges a read by the Walnut of the session's latest spawn
 * (daemon-cloud-bridge.ts bridgeReadsSession). Main lane only, mirroring buildSessionTranscript's shape.
 *
 * `want` is the page asked for (the route's `since`, `visible` and `before`): the tail window grows
 * until it holds that page (core/sessions/transcript-tail-window.ts). An older page the largest
 * window does not reach answers `no_lines`.
 */
export async function buildTranscriptViaBridge(sessionId: string, want: TailWant = {}): Promise<BridgeTranscriptRead> {
  // A session outside the projection's retention window resolves through the
  // primary; an unreachable primary is just another "no live read available
  // right now", and this caller already degrades to the synced file.
  const resolved = await resolveCloudSessionHost(sessionId).catch((err: unknown) => {
    if (err instanceof PrimaryUnreachableError) return null
    throw err
  })
  const host = resolved?.host
  if (!host) return { ok: false, why: 'no_host' }
  const { cloudOwnedHostAlias } = await import('../../core/cloud-owned-session.js')
  if (host === cloudOwnedHostAlias) return { ok: false, why: 'companion_owned' }
  const status = resolved.processStatus
  const live = status === 'running' || status === 'idle'
  // A stopped session is still read (its last turn may be newer than the copy), never marked.
  const stopped = !!status && !live
  const { bridgeForHost, BridgeTimeoutError } = await import('../ws/bridge-registry.js')
  if (!bridgeForHost(host).connected) return live ? { ok: false, why: 'offline', missed: 'source_failed' } : { ok: false, why: stopped ? 'stopped' : 'offline' }
  // One read per session however many phones (or retries) ask at once, reused
  // while nothing new reached the session (ws/bridge-read-history.ts). A refusal
  // throws, so it is shared with joiners but never reused.
  const { coalescedSessionRead } = await import('../ws/bridge-read-history.js')
  try {
    // One read per window size, shared by every caller asking that size while nothing changed.
    const read = (tailBytes: number): Promise<TailRead | null> =>
      coalescedSessionRead(host, sessionId, () => readTailViaBridge(host, sessionId, tailBytes), `${sessionId}\u0000tail:${tailBytes}`)
    const transcript = await readTailWindowPage(sessionId, want, read)
    return transcript ? { ok: true, transcript: transcript as unknown as Record<string, unknown> } : { ok: false, why: 'no_lines' }
  } catch (err) {
    if (stopped) return { ok: false, why: 'stopped' }
    if (err instanceof BridgeTimeoutError) return { ok: false, why: 'timeout', missed: 'slow_source' }
    return { ok: false, why: err instanceof ReadRefusedError ? 'refused' : 'failed', missed: 'source_failed' }
  }
}

/**
 * One tail window of the stream file, parsed (the read cache keeps the rows, never the window's
 * megabytes of text), or null when it answered no lines (a stream keyed by another id, none yet, or
 * a newest line larger than the window).
 */
async function readTailViaBridge(host: string, sessionId: string, tailBytes: number): Promise<TailRead | null> {
  const { bridgeRequest } = await import('../ws/bridge-registry.js')
  // Each window is bounded on its own, inside the page's TAIL_READ_BUDGET_MS, so a growing read
  // answers well within the phone's 30 s request timeout.
  const res = await bridgeRequest(host, 'read-history', { sid: sessionId, tailBytes }, TAIL_WINDOW_READ_MS)
  if (res.ok !== true) throw new ReadRefusedError(typeof res.error === 'string' ? res.error : 'read-history refused')
  if (typeof res.main !== 'string') return null
  // Empty and cut: the newest line is larger than the window, so a larger one holds rows.
  if (res.main === '') return res.cut === true ? { rows: [], cut: true } : null
  return parseTailRead(res.main, typeof res.cut === 'boolean' ? res.cut : undefined, tailBytes)
}

// ─── POST /sessions/:id/messages and GET /sessions/:id/messages/:messageId ──
//
// The send endpoints live in session-send-v1.ts (the cloud half in
// cloud-session-send.ts); they stay on this router, so the API is unchanged.

sessionStreamV1Router.post('/sessions/:id/messages', postSessionMessage)
sessionStreamV1Router.get('/sessions/:id/messages/:messageId', getSessionMessageStatus)
// One chunk of a file attached from a phone (session-upload-v1.ts).
sessionStreamV1Router.put('/sessions/:id/uploads/:uploadId', uploadChunkBody, putSessionUploadChunk)
// The same for a file with no session yet: it lands on this machine (session-upload-v1.ts).
sessionStreamV1Router.put('/uploads/:uploadId', uploadChunkBody, putLocalUploadChunk)

// ─── GET /sessions/:id/stream ───────────────────────────────────────────────

sessionStreamV1Router.get('/sessions/:id/stream', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = String(req.params.id ?? '')
    if (!SID_RE.test(sessionId)) {
      sendError(res, 400, 'bad_request', 'Invalid session id')
      return
    }

    // Cloud-owned session: its CLI is on THIS box, so its stream comes from the
    // local event bus exactly like on the primary — there is no bridge to attach
    // (a self-bridge would loop our own frames back at us). Falls through below.
    const ownedLocally = CLOUD_MODE
      ? (await (await import('../../core/cloud-owned-session.js')).cloudOwnedSession(sessionId)) !== null
      : false

    if (CLOUD_MODE && !ownedLocally) {
      // A session its host judges, its host linked to this companion: the host's own facts and
      // flow say this stream (core/session-channel/companion-listener.ts), never the daemon's
      // jsonl tail around its judge.
      const listened = await (await import('../../core/session-channel/companion-host-ops.js')).streamedByListener(sessionId)
      if (listened) {
        const processStatus = listened.processStatus
        attachSse(channelKey(sessionId), req, res, {
          onAttach: (write) => { write('bridge-online', {}); if (processStatus) write('status', { processStatus }) },
        })
        return
      }
      // Cloud path: attach the daemon's jsonl stream over the bridge, then
      // hook this response onto the session's SSE channel. Whether the bridge
      // is up or not the response is 200 — the client keys off the
      // bridge-online/offline events (single code path, falls back to polling).
      const resolved = await resolveHostOrAnswer(res, sessionId)
      if (!resolved) return
      const host = resolved.host
      const {
        bridgeAttachSession, bridgeDetachSession, bridgeForHost, bridgePhoneState, noteStreamWithoutBridge,
      } = await import('../ws/bridge-registry.js')
      const phoneState = bridgePhoneState(host)
      let online = phoneState !== 'offline'
      if (phoneState === 'connected') {
        try {
          await bridgeAttachSession(host, sessionId)
        } catch (err) {
          // An attach failure is NOT proof the host is down — only the bridge
          // socket's absence is. Two failure shapes land here with a healthy
          // socket: (a) per-session refusal — an ACP/codex session's journal is
          // keyed by its runtimeId, so the daemon tailer finds no <sid>.jsonl
          // and answers ok:false; (b) a transient attach RPC timeout on a busy
          // daemon. Both used to flip this page to bridge-offline, painting
          // "Mac unreachable — read-only" on ONE healthy session while its
          // neighbors streamed over the same bridge (2026-08-16, twice: a
          // codex session and a plain claude session). Sends still work via
          // the durable relay and transcripts via the poll, so stay ONLINE
          // whenever the socket survives; only a genuinely absent bridge
          // reports offline. Cost of the tradeoff: a live tail may be missing
          // (no status/delta frames) — the phone's polling covers that.
          online = bridgeForHost(host).connected
          log.web.info('session stream: bridge attach failed', {
            sessionId, host, stillOnline: online,
            reason: err instanceof Error ? err.message : String(err),
          })
        }
      }
      if (phoneState !== 'connected' || !online) {
        // No socket to attach through (or it died mid-attach). The redial
        // re-attaches this page, and one told offline is owed a `bridge-online`
        // then. Inside the grace window a routine redial hole is not news
        // (ws/bridge-presence.ts).
        noteStreamWithoutBridge(host, sessionId, online ? 'online' : 'offline')
      }
      const isOnline = online
      attachSse(channelKey(sessionId), req, res, {
        onAttach: (write) => write(isOnline ? 'bridge-online' : 'bridge-offline', {}),
        onClose: () => {
          if (sseConnCount(channelKey(sessionId)) === 0) bridgeDetachSession(host, sessionId)
        },
      })
      return
    }

    const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
    const record = await getSessionByClaudeId(sessionId)
    if (!record) {
      sendError(res, 404, 'not_found', `Session not found: ${sessionId}`)
      return
    }

    // Byte-budget the attach frame: the snapshot rides ONE SSE `data:` line
    // and the phone hard-caps a line at 4MB — an unbounded whale-turn
    // snapshot livelocked the client in a reconnect→same-snapshot loop
    // (audit IO-3). The phone renders only the newest ~96K chars anyway.
    // Without the words of a reply the stream holds for its language (session-event-sse.ts).
    const snapshot = withoutHeldWords(sessionId, budgetSnapshotBlocks(sessionStreamBuffer.getSnapshot(sessionId)))
    // ownedLocally is the ONLY thing that unlatches the bus subscriber on a
    // cloud box: we have already proved this session's CLI is here.
    addInterest(sessionId, ownedLocally)
    attachSse(channelKey(sessionId), req, res, {
      onAttach: (write) => {
        write('snapshot', {
          blocks: snapshot.blocks,
          isStreaming: snapshot.isStreaming,
          completedLen: snapshot.completedLen,
          processStatus: record.process_status ?? '',
        })
      },
      onClose: () => {
        dropInterest(sessionId)
        log.web.debug('session stream closed', { sessionId, remaining: sseConnCount(channelKey(sessionId)) })
      },
    })
    // The phone opened Main's or a lead's chat: a stale Brief gets its one refresh turn
    // (core/sessions/brief-refresh.ts; any other session answers not_org_node at once).
    if (role() === 'leader' && record.taskId) {
      const taskId = record.taskId
      void import('../../core/sessions/brief-refresh.js').then((m) => m.requestBriefRefresh(taskId, 'phone')).catch(() => {})
    }
  } catch (err) {
    next(err)
  }
})
