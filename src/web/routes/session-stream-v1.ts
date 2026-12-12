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
import { readTailWindowPage, tailReadOf, TAIL_STATUS_MS, type TailRead, type TailWant } from '../../core/sessions/transcript-tail-window.js'
import type { HostTranscriptPage, HostPageAnswer } from '../../core/session-channel/companion-host-rows.js'
import { log } from '../../logging/index.js'
import { drawnBefore } from '../../core/sessions/caught-up.js'
import { STEP_TRANSLATE_WAIT_MS } from '../../core/sessions/step-translate.js'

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

// ─── Cloud fresh transcript: the host's own page, else raw jsonl over the bridge → slim tail ──
// (the tail's page: core/sessions/transcript-tail-window.ts; its parse: transcript-from-jsonl.ts)

/**
 * What a fresh read of the session's host gave: the transcript, or why not. `rich`: the session's
 * host built the page with the Mac's builder, so its rows carry the fields a rich read asked for
 * (the stream file's tail is a slim build of its own and never does). `missed` only when a live
 * read was asked of a host and did not come: the daemon refused it, the request failed or timed
 * out (`slow_source`), the host's bridge is down while the session runs or idles, or every window
 * read was cut and held no row of a conversation that has some (`beyond_scan`). The copy the
 * caller serves then says it is the copy (api-v1.ts degradedMark). No `missed` where no live read
 * applies: a session the companion runs itself (its CLI is here, no bridge), an engine whose stream
 * is not keyed by the session id (the read answers no lines), a stopped session (its copy is the
 * whole of it), no host resolved. `emptyWindow` (with `beyond_scan`): the window's own answer, no
 * rows and `truncated`, for a caller that has no copy to serve in its place. `host_page`: an older
 * page of a session whose pages its host builds did not come from that host this time; no other
 * source is read for it (see buildTranscriptViaBridge), the caller says the page is not here now.
 */
export type BridgeTranscriptRead =
  | { ok: true; transcript: Record<string, unknown>; rich?: true }
  | { ok: false; why: 'refused' | 'failed' | 'timeout' | 'offline' | 'companion_owned' | 'no_lines' | 'beyond_scan' | 'stopped' | 'no_host' | 'host_page'; missed?: 'slow_source' | 'source_failed'; emptyWindow?: Record<string, unknown> }

/**
 * The page a phone asks for: the route's `since`, `visible` and `before` (what the tail window
 * grows to), and `rich`, `ids` and `beforeId`, which only a page the host builds can honour.
 */
export interface BridgePageWant extends TailWant { rich?: boolean; ids?: boolean; beforeId?: string }

/** How long one tail window's bridge read may take. */
const TAIL_WINDOW_READ_MS = 10_000
/** A window is given up this long before the read's budget ends, so the page of the windows read still answers inside it. */
const TAIL_ANSWER_MARGIN_MS = 250

/** The daemon answered the read with a refusal (an older daemon's `not_owner`, an unknown sid). */
class ReadRefusedError extends Error {}

/**
 * The longest a fresh read of a session's host may take here, its two reads together: the host's
 * page (HOST_TRANSCRIPT_MS at most, once per host and window: companion-host-rows.ts), then the
 * tail's growing read for what the budget has left. Past it the copy answers, marked
 * `slow_source`, and a read that still runs is kept for the next poll. 2026-12-11 review: a host's
 * page (8 s) and a bridge read after such a relay added up past the phone's timeout.
 */
export const FRESH_VIA_HOST_BUDGET_MS = 18_000
let freshBudgetMs = FRESH_VIA_HOST_BUDGET_MS
/** Tests: a shorter budget for a fresh read of a session's host (null: the default). */
export function _setFreshViaHostBudgetMsForTesting(ms: number | null): void { freshBudgetMs = ms ?? FRESH_VIA_HOST_BUDGET_MS }

/** The phone gives one request this long. */
export const PHONE_REQUEST_TIMEOUT_MS = 30_000
/**
 * One phone read, whatever was asked before the host, has read by this: the phone's 30 s, less the
 * wait for translations the answer may still take after the read (STEP_TRANSLATE_WAIT_MS), less
 * 2 s. So a newest page is 10 s of relay to the Mac + 15.5 s of the host + 2.5 s = 28 s, an older
 * one 20 + 5.5 + 2.5 (2026-12-12 review: the budget was 28 s with the 2.5 s on top, 30.5 s).
 */
export const PHONE_READ_BUDGET_MS = PHONE_REQUEST_TIMEOUT_MS - 2_000 - STEP_TRANSLATE_WAIT_MS
/** The least a read of the host is worth starting for: with less left it is not asked at all. */
const FRESH_VIA_HOST_LEAST_MS = 2_000

/**
 * What a read of the session's host may take, `spentMs` into the phone's request: the budget, or
 * what PHONE_READ_BUDGET_MS has left after what ran before it (the relay to the Mac). 0: less than
 * FRESH_VIA_HOST_LEAST_MS is left and the host is not read (the least was a floor before, 2 s more
 * for a request that had none left).
 */
export function freshReadBudgetMs(spentMs: number): number {
  const left = PHONE_READ_BUDGET_MS - spentMs
  return left < FRESH_VIA_HOST_LEAST_MS ? 0 : Math.min(freshBudgetMs, left)
}

/**
 * A fresh SessionTranscript of a session on a host, read from that host, two ways:
 *
 *   the host's page    every page of a session a linked host runs and judges, the newest and the
 *                      older ones (`before`): its host builds it with the Mac's own builder from
 *                      the CLI's own transcript and answers the rows (companion-host-rows.ts
 *                      transcriptViaHost, at most 512 KB, under its own deadline), so the rows,
 *                      their order, their cursors and `truncated` are the Mac's (no row has a
 *                      `thread`: the host keeps none). One build per session and page, shared and
 *                      reused like the tail read below, on the listener link's own permits. A host
 *                      that gave no page for a reason of its own is not asked again for a while
 *   the stream's tail  every page of every other session (no linked host, a host older than the
 *                      call or with its session side off, a session the host refuses), and the
 *                      newest page a host that builds pages did not give this time: the session's
 *                      live jsonl over the daemon bridge (read-history RPC), in a tail window that
 *                      grows until it holds the page asked for
 *                      (core/sessions/transcript-tail-window.ts), each window bounded by the bridge
 *                      request's own deadline and by what the budget has left. A session its host's
 *                      own server runs is read too: the daemon judges a read by the Walnut of the
 *                      session's latest spawn (daemon-cloud-bridge.ts bridgeReadsSession). Main
 *                      lane only, mirroring buildSessionTranscript's shape. Each window is asked
 *                      `lean`: its bytes are lines the parser reads, the host scanning back over
 *                      the token deltas between them (providers/stream-lean-tail-core.ts); a host
 *                      older than that answers its file's raw tail. A newest page whose windows
 *                      were cut and hold no row is no answer (`beyond_scan`): the copy is served,
 *                      marked. An older page the largest window does not reach answers `no_lines`
 *
 * An older page a host that builds pages did not give this time (its deadline, a build that
 * threw, the 45 s it is not asked after it gave none) is NOT read from the tail: `host_page`, and
 * the route says 503 "retry". The phone asked with the cursor of a row the host built, and the
 * tail is another builder, whose rows take their times from the stream file's lines: filed against
 * the host's cursor its page can repeat a row or leave one out where the two meet (2026-12-12
 * review: one row was in neither page). A retry cannot. A newest page has no such edge.
 *
 * 2026-12-11: the tail alone answered a busy session with its last two minutes (12 rows of token
 * deltas' worth) marked whole, and the phone dropped the rows it had.
 */
export async function buildTranscriptViaBridge(sessionId: string, want: BridgePageWant = {}, withinMs = freshBudgetMs): Promise<BridgeTranscriptRead> {
  // Nothing left of the phone's wait (freshReadBudgetMs): the host is not read at all.
  if (withinMs <= 0) return { ok: false, why: 'timeout', missed: 'slow_source' }
  const answerBy = Date.now() + withinMs
  const viaHost = await hostBuiltTranscript(sessionId, {
    rich: want.rich === true,
    ...(want.ids ? { ids: true } : {}),
    ...(want.since ? { since: want.since } : {}),
    ...(want.visible ? { visible: want.visible } : {}),
    ...(want.before ? { before: want.before, ...(want.beforeId ? { beforeId: want.beforeId } : {}) } : {}),
  }, answerBy)
  if (typeof viaHost === 'object') return { ok: true, transcript: viaHost, ...(want.rich ? { rich: true as const } : {}) }
  if (want.before !== undefined && viaHost === 'missed') return { ok: false, why: 'host_page', missed: 'slow_source' }
  const seen = { stopped: false }
  const { withDeadline } = await import('../../lib/with-deadline.js')
  // A read goes on past the deadline and is kept (ws/bridge-read-history.ts): the next poll gets it.
  return withDeadline(tailTranscript(sessionId, want, seen, answerBy), Math.max(1, answerBy - Date.now()), (): BridgeTranscriptRead => (
    seen.stopped ? { ok: false, why: 'stopped' } : { ok: false, why: 'timeout', missed: 'slow_source' }))
}

/**
 * The page `want` asks for from the tail of the session's stream file, over its host's bridge,
 * answered by `answerBy`. `seen.stopped`: the session is known stopped (its copy is never marked).
 */
async function tailTranscript(sessionId: string, want: TailWant, seen: { stopped: boolean }, answerBy: number): Promise<BridgeTranscriptRead> {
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
  seen.stopped = stopped
  const { bridgeForHost, BridgeTimeoutError } = await import('../ws/bridge-registry.js')
  if (!bridgeForHost(host).connected) return live ? { ok: false, why: 'offline', missed: 'source_failed' } : { ok: false, why: stopped ? 'stopped' : 'offline' }
  // One read per session however many phones (or retries) ask at once, reused
  // while nothing new reached the session (ws/bridge-read-history.ts). A refusal
  // throws, so it is shared with joiners but never reused.
  const [{ coalescedSessionRead }, { withDeadline }] = await Promise.all([import('../ws/bridge-read-history.js'), import('../../lib/with-deadline.js')])
  try {
    // One read per window size, shared by every caller asking that size while nothing changed.
    // This caller waits for a window no longer than its budget has left: the read goes on for the
    // next poll, and the page is answered from the windows already read (readTailWindowPage).
    const read = (tailBytes: number): Promise<TailRead | null> => {
      const left = answerBy - TAIL_ANSWER_MARGIN_MS - Date.now()
      if (left <= 0) return Promise.reject(new BridgeTimeoutError('the read\'s budget ended before this window'))
      const window = coalescedSessionRead(host, sessionId, () => readTailViaBridge(host, sessionId, tailBytes), `${sessionId}\u0000tail:${tailBytes}`)
      return withDeadline(window, left, () => { throw new BridgeTimeoutError('the read\'s budget ended on this window') })
    }
    const transcript = await readTailWindowPage(sessionId, want, read)
    if (!transcript) return { ok: false, why: 'no_lines' }
    // A newest page with no row, from a window that was cut: the conversation's lines are before
    // it (a lean scan that met only token deltas within its bound, a raw tail that is all deltas).
    // Not "no lines", and not an answer either: a phone that got an empty page, or the copy
    // unmarked, took it for the conversation and dropped the rows it held (2026-12-11 review).
    if (want.before === undefined && transcript.truncated && transcript.messages.length === 0) {
      if (stopped) return { ok: false, why: 'stopped' }
      return { ok: false, why: 'beyond_scan', missed: 'source_failed', emptyWindow: transcript as unknown as Record<string, unknown> }
    }
    return { ok: true, transcript: transcript as unknown as Record<string, unknown> }
  } catch (err) {
    if (stopped) return { ok: false, why: 'stopped' }
    if (err instanceof BridgeTimeoutError) return { ok: false, why: 'timeout', missed: 'slow_source' }
    return { ok: false, why: err instanceof ReadRefusedError ? 'refused' : 'failed', missed: 'source_failed' }
  }
}

/**
 * The page of `sessionId` as its host builds it, or why there is none (companion-host-rows.ts
 * HostPageAnswer; `tail` also when no linked host stands for the session). A host that gave none
 * for a reason of its own is not asked (hostNoPageWhy); an answer about the one session is reused
 * for the read cache's few seconds like a page. The wait is the page's one deadline at most, the
 * wait for a permit included, and never past `answerBy`: a later page is kept for the next poll.
 */
async function hostBuiltTranscript(sessionId: string, page: HostTranscriptPage, answerBy: number): Promise<HostPageAnswer> {
  const { hostReadable } = await import('../../core/session-channel/companion-host-ops.js')
  const readable = await hostReadable(sessionId).catch(() => null)
  if (!readable) return 'tail'
  const [{ transcriptViaHost, hostNoPageWhy, hostBuildsNoPages, hostTranscriptWaitMs }, { coalescedSessionRead, listenerPermits, HOST_PAGES_PER_HOST }, { withDeadline }] = await Promise.all([
    import('../../core/session-channel/companion-host-rows.js'), import('../ws/bridge-read-history.js'), import('../../lib/with-deadline.js'),
  ])
  const alias = readable.t.alias
  const lately = hostNoPageWhy(alias)
  if (lately) return hostBuildsNoPages(lately) ? 'tail' : 'missed'
  const waitMs = Math.min(hostTranscriptWaitMs(), answerBy - Date.now())
  if (waitMs <= 0) return 'missed'
  const key = `${sessionId}|host-page|${page.rich ? 1 : 0}|${page.ids ? 1 : 0}|${page.since ?? ''}|${page.visible ?? ''}|${page.before ?? ''}|${page.beforeId ?? ''}`
  // On the listener link's own permits: a page that hangs never takes a bridge read's.
  const built = coalescedSessionRead(listenerPermits(alias), sessionId, () => transcriptViaHost(readable.t, page), key, HOST_PAGES_PER_HOST).catch((): HostPageAnswer => 'missed')
  return withDeadline(built, waitMs, (): HostPageAnswer => 'missed')
}

/**
 * One tail window of the stream file, parsed (the read cache keeps the rows, never the window's
 * megabytes of text), or null when it answered no lines (a stream keyed by another id, or none
 * yet). `lean`: the window holds the lines the parser reads, not the token deltas between them (an
 * older host ignores it and answers the raw tail). A host from before `cut` whose window is short
 * is asked the file's size (transcript-tail-window.ts tailReadOf).
 */
async function readTailViaBridge(host: string, sessionId: string, tailBytes: number): Promise<TailRead | null> {
  const { bridgeRequest } = await import('../ws/bridge-registry.js')
  // Each window is bounded on its own, inside the page's TAIL_READ_BUDGET_MS, so a growing read
  // answers well within the phone's 30 s request timeout.
  const res = await bridgeRequest(host, 'read-history', { sid: sessionId, tailBytes, lean: true }, TAIL_WINDOW_READ_MS)
  if (res.ok !== true) throw new ReadRefusedError(typeof res.error === 'string' ? res.error : 'read-history refused')
  if (typeof res.main !== 'string') return null
  return tailReadOf(res, tailBytes, () => bridgeRequest(host, 'status', { sid: sessionId }, TAIL_STATUS_MS))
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
