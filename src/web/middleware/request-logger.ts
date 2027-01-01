/**
 * Request logging middleware — logs every HTTP request with method, path,
 * status code, duration, and a unique request ID.
 *
 * The request ID is also attached to `req.reqId` so downstream code
 * (route handlers, error handler) can include it in their own log lines,
 * making it possible to correlate all logs from a single request.
 *
 * Example log output:
 *   INF [web] GET /api/tasks → 200 (12ms) { reqId: "a1b2c3", query: { status: "active" } }
 *   ERR [web] POST /api/sessions/start-quick → 500 { reqId: "d4e5f6", ms: 340 }
 *
 * The 5xx line is deliberately SHAPED DIFFERENTLY from the others: it carries no
 * latency and no query string in the message, because it becomes a notification
 * card and the log-error bridge fingerprints the message. See the ERROR-LINE
 * IDENTITY block below: variable parts in the message would produce several
 * cards for one broken endpoint.
 *
 * Two 5xx shapes are exempt: 501 is this codebase's `not_supported_cloud` degradation, a
 * deliberate answer rather than a failure, so it logs at warn and never becomes a
 * card (see the 501 block below); and a response the route marked with
 * `markHandledFailure` (handled-failure.ts) is a failure it expected and already reported
 * to the user in place (a plugin Update refused by the user's own git remote), so it too
 * logs at warn and never becomes a card.
 *
 * A RESPONSE THAT IS NEVER ENDED USED TO LOG NOTHING AT ALL. `finish` fires when
 * `res.end()` has been called; an SSE stream is ended by the client going away, so
 * `attachSse` cleans up on `req`'s close and never ends the response. The effect
 * was that every streaming endpoint in this app — `/api/v1/events`, the session
 * and conversation streams — produced ZERO request-log lines over its whole life,
 * so a feed that opened and died every two seconds was invisible on the server
 * while being plainly visible on the phone. Both `finish` and `close` are hooked
 * now, once-guarded, and the abort path says so (`aborted`).
 */

import type { Request, Response, NextFunction } from 'express'
import crypto from 'node:crypto'
import { log } from '../../logging/index.js'
import { observe } from '../../core/observability/metrics.js'
import { routeLogMessage, routeRecoveryKey } from '../../core/notifications/route-condition.js'
import { createRecoveryTransitionTracker } from '../../core/notifications/recovery-transition.js'
import { isHandledFailure, isLateRead, isRepeatAnswer, isRepeatJudged } from './handled-failure.js'
import { noteRuleRefusal, RULE_REFUSAL_QUIET } from './rule-refusal.js'
import { noteRouteAnswered, noteRouteAway, routeAwayCounted } from './away-repeat.js'
import { isQuietLookupMiss, noteLookupMiss } from './lookup-miss.js'
import { registerBurstContext } from '../../core/observability/memory-ledger.js'
import { noteWireText } from '../../core/observability/wire-text.js'
import { isLongPoll } from '../../core/usage-watch/normalize.js'
import { recordRequestUse } from '../../core/usage-watch/request-record.js'
import { watchStream } from './stream-answer.js'
import { answerName } from './answer-name.js'
import { countedOnMac } from '../v1-forward/counted-on-mac.js'
import { MCP_TOOL_HEADER, noteMcpToolRequest } from '../../core/sessions/loaded-tools.js'
import { isHostUnreachableAnswer, isIndexBuildingAnswer, isKeptCopyAnswer, isServerStopAnswer, watchHostUnreachableAnswer } from './host-unreachable-answer.js'
import { noteSleepSinceLastLook, sleptBetween } from '../../lib/sleep-ledger.js'
import { noteAppRequest } from '../../core/background-turns.js'
import { callerMarkedNotPerson } from '../routes/person-caller.js'
import { callerLogFields } from './caller-log-fields.js'
import { routeShape, runRequest } from './work-memory-routes.js'

// Extend Express Request to carry the request ID
declare global {
  namespace Express {
    interface Request {
      reqId?: string
    }
  }
}

/**
 * A path segment that is an identifier, not part of the route template:
 * UUIDs, hex ids, walnut ids like `mab097cd-a097`, numeric ids. Heuristic:
 * pure number, or ≥8 chars containing ≥2 digits. Route WORDS with a version
 * suffix (`notes-v2`, `search-memory-v1`) have only ONE digit and stay intact;
 * real ids always carry several. Errs toward collapsing — one id per request
 * minting a new metric series is the failure mode this guards against.
 */
const ID_SEGMENT_RE = /^(?=(?:.*\d){2}).{8,}$|^\d+$/

/** Paths that are polled frequently — log at debug level instead of info. */
const QUIET_PREFIXES = [
  '/api/browser-logs',
  // The Browser view's picture stream: a few requests a second while someone watches.
  '/api/v1/browser/view/push',
  '/api/v1/browser/view/frame',
]

function isQuietPath(path: string): boolean {
  return QUIET_PREFIXES.some((p) => path.startsWith(p))
}

/**
 * A 5xx that reports a DEPENDENCY, not this endpoint: 502 (upstream answered
 * badly), 503 (a host, the primary or a service is unavailable), 504 (upstream
 * timed out), 507 (the disk-full write guard). See the request-record comment.
 */
const DEPENDENCY_STATUSES = new Set([501, 502, 503, 504, 507])
export function isDependencyStatus(status: number): boolean {
  return DEPENDENCY_STATUSES.has(status)
}

// ── Route recovery (an endpoint that fails and then works again) ───────────────
//
// A 5xx log becomes an error card keyed `route:<METHOD> <path>`; the card is
// retired the next time that same endpoint answers <500. This middleware cannot
// import the notification store (server.ts owns it, and importing server.ts from
// a middleware would be a cycle), so the signal is INJECTED at startup — same
// seam shape the disk/backup success points use.

type RecoveryPublisher = (keys: string[]) => void
let publishRouteRecovery: RecoveryPublisher | null = null

/**
 * Wire the recovery signal (server.ts, at startup). Null clears it.
 *
 * Also resets the failing-route memory: a fresh server has observed nothing, and
 * a leftover "failing" entry from a previous in-process server (tests start
 * several) would make the first healthy response of the new one fire a bogus
 * recovery.
 */
export function setRouteRecoveryPublisher(publish: RecoveryPublisher | null): void {
  publishRouteRecovery = publish
  routeHealth.reset()
}

/**
 * Which routes are currently failing. ONLY failing routes are ever inserted:
 * `observe()` on a healthy request would put an entry in this map for every
 * route the box serves, forever, to remember something that can never fire. So
 * the healthy branch pre-checks `isFailing` (a Map.get) and does nothing else —
 * which is the whole cost on the hot path for the overwhelming majority of
 * requests.
 */
const routeHealth = createRecoveryTransitionTracker()

/**
 * Mark routes failing WITHOUT a request: the unresolved `route:` cards in the
 * store at boot. The memory above is in-process, so a restart emptied it, and
 * every card published before the restart lost its recovery signal for good: the
 * first healthy response found nothing failing and published nothing. On a box
 * that redeploys several times a day that was most of the Errors rail. Called
 * by server.ts after setRouteRecoveryPublisher (which resets); keys are stored
 * as given, so the caller passes them in today's normalization.
 */
export function seedFailingRoutes(keys: string[]): void {
  for (const key of keys) if (key.startsWith('route:')) routeHealth.observe(key, true)
}

/** Tests: inspect/clear the failing-route memory without a server. */
export function _resetRouteHealthForTest(): void {
  routeHealth.reset()
}

/** An answer this big names its caller in the log line (ua, address, Walnut headers). */
export const BIG_ANSWER_BYTES = 8 * 1024 * 1024

/**
 * Sanitize query params for logging — redact anything that looks sensitive.
 */
function safeQuery(query: Record<string, unknown>): Record<string, unknown> | undefined {
  const keys = Object.keys(query)
  if (keys.length === 0) return undefined
  const safe: Record<string, unknown> = {}
  for (const k of keys) {
    const lower = k.toLowerCase()
    if (lower.includes('key') || lower.includes('token') || lower.includes('secret') || lower.includes('password')) {
      safe[k] = '[REDACTED]'
    } else {
      safe[k] = query[k]
    }
  }
  return safe
}

/**
 * Express middleware: log every API request with timing + request ID.
 */
/** Requests not answered yet, for the memory ledger's burst line (memory-ledger.ts). */
const inFlight = new Map<string, { method: string; path: string; start: number }>()
registerBurstContext('requests', () => {
  // Newest first: a burst is built by what started in the last minutes, and open
  // streams (SSE, long polls) would otherwise fill the list. Older ones are counted.
  const now = Date.now()
  const all = [...inFlight.values()].map((r) => ({ route: `${r.method} ${r.path}`, ageMs: now - r.start }))
  const recent = all.filter((r) => r.ageMs < 5 * 60_000).sort((a, b) => a.ageMs - b.ageMs)
  return { recent: recent.slice(0, 25), recentCount: recent.length, olderCount: all.length - recent.length }
})

/** Requests answered in the last RECENT_MS, for the same line: what was busy just before. */
const RECENT_MS = 2 * 60_000
const recentDone: Array<{ at: number; key: string; ms: number; inBytes: number; outBytes: number }> = []
function noteDone(key: string, ms: number, inBytes: number, outBytes: number): void {
  const now = Date.now()
  recentDone.push({ at: now, key, ms, inBytes, outBytes })
  while (recentDone.length > 0 && now - recentDone[0]!.at > RECENT_MS) recentDone.shift()
  if (recentDone.length > 20_000) recentDone.splice(0, recentDone.length - 20_000)
}
registerBurstContext('recentRequests', () => {
  const now = Date.now()
  const by = new Map<string, { n: number; ms: number; inMB: number; outMB: number }>()
  for (const r of recentDone) {
    if (now - r.at > RECENT_MS) continue
    const row = by.get(r.key) ?? { n: 0, ms: 0, inMB: 0, outMB: 0 }
    row.n += 1; row.ms += r.ms; row.inMB += r.inBytes / 1048576; row.outMB += r.outBytes / 1048576
    by.set(r.key, row)
  }
  return [...by].map(([route, r]) => ({ route, n: r.n, ms: r.ms, inMB: Math.round(r.inMB * 10) / 10, outMB: Math.round(r.outMB * 10) / 10 }))
    .sort((a, b) => b.outMB + b.inMB - (a.outMB + a.inMB) || b.ms - a.ms).slice(0, 15)
})

/**
 * A request the person waits on (the app, a page): after a wake the background jobs' turns wait
 * until these go quiet (core/background-turns.ts). Not one its caller marks as not the person (a
 * session's id or a caller kind, the rule the person routes share: web/routes/person-caller.ts),
 * nor an MCP tool's call (on a busy Mac the agents never go quiet and would hold every turn its
 * longest wait), a host's own call, an event stream, a long poll or a liveness ping.
 */
export function isAppRequest(req: Pick<Request, 'originalUrl' | 'headers'> & { body?: unknown }): boolean {
  const url = req.originalUrl ?? ''
  if (!url.startsWith('/api/') || isLongPoll(url, req.body)) return false
  if (/^\/api\/(?:v1\/)?health(?:[?#]|$)/.test(url)) return false
  if (callerMarkedNotPerson(req) || req.headers[MCP_TOOL_HEADER]) return false
  if (String(req.headers.accept ?? '').includes('text/event-stream')) return false
  const origin = req.headers['x-walnut-origin']
  return !(typeof origin === 'string' && origin.startsWith('host:'))
}

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  // A request an earlier mount already logs (a host replica mounts this before
  // its away routes, server.ts) gets one line, not two.
  if (req.reqId) {
    next()
    return
  }

  // A 503 saying its host is not reachable now is real use's `unreachable`, not a server error.
  if (req.originalUrl.startsWith('/api/')) watchHostUnreachableAnswer(res)

  // Assign a short request ID (8 hex chars — enough for local correlation)
  const reqId = crypto.randomBytes(4).toString('hex')
  req.reqId = reqId
  // Echo it to the client so browser-side logs (e.g. the api client's JSON
  // parse-failure forensics) can name the exact server request they observed —
  // without this, concurrent duplicate GETs to the same URL are unpairable.
  res.setHeader('X-Request-Id', reqId)

  // A request's time is its time awake: the clocks are looked at first, so a sleep that ended just
  // before this request (the event-loop probe had not looked yet) is told from one inside it.
  noteSleepSinceLastLook()
  const start = Date.now()
  // Who sent it (caller-log-fields.ts), read now: a client that hangs up takes its address with it.
  const caller = callerLogFields(req)
  const streamed = watchStream(res, start)
  inFlight.set(reqId, { method: req.method, path: (req.originalUrl ?? '').split('?')[0] ?? '', start })
  // Ended in record(): while it is in flight the forced collection waits (core/observability/gc-nudge-gate.ts).
  const appRequestEnded = isAppRequest(req) ? noteAppRequest() : null
  // A compressed answer has no content-length: the socket's own count says what went out
  // (one request at a time on an HTTP/1.1 connection).
  const wroteBefore = req.socket?.bytesWritten ?? 0

  // Exactly one line per request, whichever way the response ends. `finish` is
  // the ordinary path; `close` also fires for a response nobody ever ended (an
  // SSE stream) or one the client abandoned mid-flight, and it fires AFTER
  // `finish` for a normal response — hence the guard rather than one listener.
  let logged = false

  const record = (aborted: boolean) => {
    if (logged) return
    logged = true
    appRequestEnded?.()
    const entry = inFlight.get(reqId)
    inFlight.delete(reqId)
    // A REQUEST'S TIME IS ITS TIME AWAKE. The wall clock counts the Mac's sleep: 2026-12-12 a history
    // read that began 01:36:25Z, about 3 s before the Mac slept, logged `→ 200 (334776ms)` at the wake, of
    // which 330,556 ms were sleep (the page saw 4,287 ms). The line, the http.request histogram and the
    // recent-requests burst context take the awake time and the line says `sleptMs`; real use is told
    // the sleep it held (usage-watch/record.ts recordHttp) so its own measure is never taken twice.
    const end = Date.now()
    const sleptMs = sleptBetween(start, end)
    const duration = Math.max(0, end - start - sleptMs)
    if (entry) {
      noteDone(`${entry.method} ${routeShape(entry.path)}`, duration,
        Number(req.headers['content-length'] ?? 0) || 0, Math.max(0, (req.socket?.bytesWritten ?? 0) - wroteBefore))
    }
    const status = res.statusCode
    const method = req.method
    const url = req.originalUrl

    // Who sent it, on every line (caller-log-fields.ts): a program's own name, an app's, else `unnamed` and its trace.
    const meta: Record<string, unknown> = { reqId, ...caller }
    if (aborted) {
      // The connection went away instead of the response ending. For a stream
      // that is the NORMAL end (the client closed the feed) and `ms` is the
      // stream's lifetime; for an ordinary request it means the client hung up
      // before we answered, and `sent` says whether it got any of it.
      meta.aborted = true
      meta.sent = res.headersSent
    }
    if (sleptMs > 0) meta.sleptMs = sleptMs

    // Include query params for GET requests (helps debug "wrong data" issues)
    const q = safeQuery(req.query as Record<string, unknown>)
    if (q) meta.query = q

    // Include content-length for POST/PUT/PATCH
    if (['POST', 'PUT', 'PATCH'].includes(method)) {
      const cl = req.headers['content-length']
      if (cl) meta.bodyBytes = Number(cl)
    }

    // Response body size when known (compression streams are chunked → absent).
    // A 200 with respBytes:0 or a surprise 304 is the cache-race fingerprint
    // behind "Untitled session" (inc-1784686852150) — keep this visible.
    const respCl = res.getHeader('content-length')
    if (respCl !== undefined) meta.respBytes = Number(respCl)
    // An answer written in pieces counts its own (task-rows-answer.ts).
    else if (typeof res.locals?.answerBytes === 'number') meta.respBytes = res.locals.answerBytes
    // A 304 can only come from conditional-request handling; record what the
    // client sent so we can tell browser-cache revalidation from proxies.
    if (status === 304 && req.headers['if-none-match']) {
      meta.ifNoneMatch = String(req.headers['if-none-match'])
    }
    // The companion's forward (web/v1-forward/): on the Mac a forwarded call
    // carries the lowered origin it runs under; on the companion, which box answered.
    const origin = req.headers['x-walnut-origin']
    if (typeof origin === 'string' && origin) meta.origin = origin.slice(0, 64)
    const answeredBy = res.getHeader('x-walnut-answered-by')
    if (typeof answeredBy === 'string') meta.answeredBy = answeredBy
    // A write's op id (one per user action): grep it from the browser to the Mac's drain.
    // On a host replica, who answered: `replica` is an away answer (a journaled write).
    const opId = req.headers['x-walnut-op-id']
    if (typeof opId === 'string' && opId && method !== 'GET' && method !== 'HEAD') meta.opId = opId.slice(0, 80)
    // Who wrote: a test window's label and the client, so an unexpected write
    // (such as a changed synced preference) can be traced to its source.
    // A big answer names who asked, GET included: an unfiltered GET /api/tasks can be very large,
    // and a client that repeats it can only be found if the log line identifies it.
    if ((method === 'GET' || method === 'HEAD') && typeof meta.respBytes === 'number' && meta.respBytes >= BIG_ANSWER_BYTES) {
      const ua = req.headers['user-agent']
      meta.ua = typeof ua === 'string' && ua ? ua.slice(0, 160) : '(none)'
      meta.from = String(req.socket?.remoteAddress ?? '(in process)').slice(0, 64)
      const walnutHeaders = Object.keys(req.headers).filter((h) => h.startsWith('x-walnut-')).sort()
      if (walnutHeaders.length) meta.walnutHeaders = walnutHeaders.join(',').slice(0, 200)
    }
    if (method !== 'GET' && method !== 'HEAD') {
      const testRun = req.headers['x-walnut-test-run']
      if (typeof testRun === 'string' && testRun) meta.testRun = testRun.slice(0, 60)
      const ua = req.headers['user-agent']
      if (typeof ua === 'string' && ua) meta.ua = ua.slice(0, 160)
    }
    const answeredVia = res.getHeader('x-walnut-answered-via')
    if (typeof answeredVia === 'string') meta.answeredVia = answeredVia

    const line = `${method} ${url} → ${status} (${duration}ms)`

    // Metric: one histogram per route TEMPLATE. Raw paths carry ids (UUIDs,
    // task ids, session ids) which would explode label cardinality — replace
    // any id-looking segment with ':id' before truncating to three segments.
    // NB: derived from originalUrl, NOT req.path — inside res.on('finish') the
    // router has already rewritten req.path (mount-prefix stripping), which
    // produced garbage labels like '/:id/history' with no subsystem segment.
    const fullPath = url.split('?')[0]
    const routeGroup = fullPath
      .split('/')
      .map((seg) => (ID_SEGMENT_RE.test(seg) ? ':id' : seg))
      .slice(0, 4) // '', 'api', '<subsystem>', '<action-or-:id>'
      .join('/') || fullPath
    // A STREAM'S DURATION IS NOT A LATENCY. An SSE feed held open for four hours
    // would land a 14,400,000ms sample in the histogram every dashboard reads as
    // "this route is slow", so a stream's lifetime gets its own series and the
    // latency series keeps meaning what it says.
    // A streamed answer (NDJSON lines, an audio stream: stream-answer.ts) is timed to its first
    // piece, the moment its caller learned how the request went; a feed (SSE) is a wait.
    const stream = streamed.kind()
    const isStream = stream !== null
    if (isStream) meta.stream = true
    const firstPieceWallMs = stream === 'answer' ? streamed.firstPieceMs() : null
    const firstPieceSleptMs = firstPieceWallMs !== null && sleptMs > 0 ? sleptBetween(start, start + firstPieceWallMs) : 0
    const firstPieceMs = firstPieceWallMs === null ? null : Math.max(0, firstPieceWallMs - firstPieceSleptMs)
    if (firstPieceMs !== null) meta.firstPieceMs = firstPieceMs
    // A 503 that says the machine its answer lives on is away: a reader of this log tells it from
    // a failure of the route by this field (a count of `→ 5xx` lines took a day of them for 190
    // server errors of one polled plugin route, 2026-11-28).
    if (isHostUnreachableAnswer(res)) meta.hostAway = true
    // A host-away answer (or a link failure's 504) its caller already had from this route in this
    // outage: info, not a warn line per poll (away-repeat.ts). sendLinkFailure counted its own already;
    // a host call's refusal is counted by its host (markHostRefusalRepeat).
    const awayRepeats = routeAwayCounted(req) ?? (isHostUnreachableAnswer(res) && !isRepeatJudged(res) ? noteRouteAway(req) : undefined)
    if (awayRepeats) meta.repeats = awayRepeats
    // An agent's read of an id Walnut does not hold: a sweep of many ids is a few warn lines per route (lookup-miss.ts).
    const misses = status === 404 && !aborted && !isRepeatAnswer(res) ? noteLookupMiss(req, routeShape(fullPath)) : undefined
    // A rule's refusal of a write, telling the caller what to change: info for its first few (rule-refusal.ts).
    const ruleRefusals = status >= 400 && status < 500 ? noteRuleRefusal(req, res) : undefined
    const quietRefusal = ruleRefusals !== undefined && ruleRefusals <= RULE_REFUSAL_QUIET
    if (ruleRefusals !== undefined && ruleRefusals > 1) meta.ruleRefusals = ruleRefusals
    if (misses) meta.misses = misses
    if (isServerStopAnswer(res)) meta.serverStop = true
    // A session's MCP tool call, for the line its next compaction reads (core/sessions/loaded-tools.ts).
    if (req.headers[MCP_TOOL_HEADER]) noteMcpToolRequest(req.headers)
    // Real use (core/usage-watch): a request from a browser, the phone (direct or through the cloud
    // relay), a plugin or another client, under the route template Express matched. An op's own call
    // to the API (ops/executor.ts OP_CALL_HEADER) is counted under its tool instead; a test run's
    // requests stay out. On the companion, an answer the Mac gave (or a call the Mac ran and whose
    // answer did not come back) is the Mac's to count: it ran the route (v1-forward/counted-on-mac.ts).
    if (fullPath.startsWith('/api/') && !req.headers['x-walnut-op-call'] && !req.headers['x-walnut-test-run'] && !countedOnMac(res)) {
      // A client that left before any answer was sent is a hang-up, not a wait: past the slow line its
      // route held it (usage-watch/record.ts recordHttp). One that left an answer under way (a video
      // seeking, a cancelled download) stays a wait.
      // A streamed answer is timed to its first piece even when its caller left after it; a caller
      // that left before it is a hang-up, as one that left before any answer of an ordinary request.
      const noPiece = stream === 'answer' && firstPieceMs === null
      recordRequestUse(req.method, { originalUrl: req.originalUrl, ...answerName(req, res) }, status, firstPieceMs ?? duration, { sleptMs: firstPieceMs !== null ? firstPieceSleptMs : sleptMs, waits: stream === 'feed' || isLongPoll(url, req.body) || (aborted && res.headersSent && stream !== 'answer'), hungUp: aborted && (!res.headersSent || noPiece), hostUnreachable: isHostUnreachableAnswer(res) || isIndexBuildingAnswer(res) })
    }
    // The body for the wire meter (core/observability/wire-text.ts): its content-length, else (a
    // compressed answer) what the socket wrote, which undercounts the text by the compression. A feed's
    // lifetime of events is not one body.
    if (stream !== 'feed') {
      const bodyBytes = Number(res.getHeader('content-length')) || Math.max(0, (req.socket?.bytesWritten ?? 0) - wroteBefore)
      if (bodyBytes > 0) noteWireText('http-out', `${method} ${routeGroup}`, bodyBytes)
    }
    // A feed's lifetime has its own series; a streamed answer's latency is its first piece.
    observe(stream === 'feed' ? 'http.sse' : 'http.request', stream === 'answer' ? (firstPieceMs ?? duration) : duration, {
      route: routeGroup,
      method,
      status: String(Math.floor(status / 100) * 100), // 200/300/400/500 buckets
    })

    // ── 501 IS A DESIGNED ANSWER, NOT A FAILURE ───────────────────────────────
    // In this codebase 501 is returned for exactly one thing: `not_supported_cloud`
    // degradation on a cloud-replica instance (search-memory-v1, console-v1,
    // console-extras-v1, projects-v1, task-extras-v1, library-v1, …). The route
    // WORKS — it is answering honestly that this capability lives on the primary
    // box. Logging it as an error minted red cards for normal replica behavior,
    // and those cards then rode git-sync into the primary's feed, where the
    // condition they describe cannot even exist. So a 501 logs at WARN (still in
    // the request log, never a notification) and is treated like a 4xx: the
    // endpoint responded, which also counts as recovery for a route that HAD been
    // throwing. Every other 5xx keeps the error path below, unless the route marked
    // the response as a failure it expected and already reported to the user
    // (handled-failure.ts: a plugin Update refused by the user's own remote answers
    // 502 with the row saying why; that is not an endpoint incident either).
    //
    // ── 502 / 503 / 504 / 507 ARE ANSWERS ABOUT A DEPENDENCY ────────────────
    // Nothing in this codebase reaches those statuses by accident: every one is
    // a route saying, on purpose, that something it depends on is not available
    // (a host's daemon link, the primary behind the bridge, a plugin's upstream
    // service, the data disk at its watermark). The dependency's own producer
    // reports that outage once, with a cause the Errors pane can group and a
    // recovery signal that retires it. The route card said it a second time,
    // keyed to the URL, so a `GET /api/v1/human-inbox/<id> → 503` from two days
    // ago sat red after the host had long reconnected. One outage, one card:
    // these log at warn like a 4xx, and like a 501 they count as the endpoint
    // answering. A 500 (or any other 5xx) is still the endpoint's own failure.
    if (status >= 500 && !isDependencyStatus(status) && !isHandledFailure(res)) {
      // ── ERROR-LINE IDENTITY (the nine-cards bug) ────────────────────────────
      // log.error routes into the notification center, and the bridge's dedup
      // fingerprint is the MESSAGE. `${url}` carries the query string and
      // `(${duration}ms)` changes on literally every request, so one broken
      // endpoint minted a brand-new card per occurrence: the live feed held NINE
      // unresolved `GET/PUT /api/ui-prefs → 500` cards for a single condition,
      // none of them foldable and none retirable.
      //
      // So the 5xx message is normalized and latency-free, and everything that
      // varies moves into the meta — which the bridge's DEDUP_META_KEYS
      // allowlist ('error', 'code', 'sessionId', …) deliberately excludes, so
      // `ms`/`query`/`reqId` can't split the record either.
      //
      // 4xx and below keep the raw, fully detailed line: they log at warn/info,
      // never reach the sink, and their per-request detail is what makes the
      // request log useful. Only the notification path needs stable identity.
      const key = routeRecoveryKey(method, url)
      // A failed request is logged, never carded by itself (routes/route-error-log.ts).
      log.web.error(routeLogMessage(method, url, status), {
        ...meta, ms: duration, url, recoveryKey: key, skipNotify: true,
      })
      routeHealth.observe(key, true)
    } else {
      // 4xx, the designed 501 and the dependency statuses all land on warn:
      // visible when reading the log, invisible to the notification sink (which
      // only receives error level).
      // A 4xx the route marked as the same answer again (a poll of a gone job) is info: one warn per cause.
      // So is a 503 saying its host is away that its route marked as a repeat (a poll through an outage).
      // So is a page that ran out of its time again under one condition (markLateRead).
      // A 503 for work this server's own stop cut short is info: the stop is logged once (`SERVER EXIT`).
      // So is a 503 saying the notes are still being indexed, which the page asks again until they are.
      // So is a host-away answer (or a link failure's 504) repeated to the same caller by the same route.
      // So is an agent's 404 read past its first few on one route (a sweep of ids: lookup-miss.ts).
      // So is a rule's refusal of a write, past which the same caller refused the same way again warns (rule-refusal.ts).
      if (status >= 400 && !quietRefusal && !((status < 500 || isHostUnreachableAnswer(res) || isLateRead(res)) && isRepeatAnswer(res)) && !(awayRepeats && awayRepeats > 0) && !isQuietLookupMiss(misses) && !isServerStopAnswer(res) && !isIndexBuildingAnswer(res)) log.web.warn(line, meta)
      else if (isQuietPath(req.path)) log.web.debug(line, meta)
      else log.web.info(line, meta)
      // Recovery edge: this endpoint answered. A 4xx (or a designed 501, or a
      // dependency status) counts as recovered — the condition the card described
      // was "this endpoint is throwing", and a 404, a 400, a 503 or a
      // not_supported_cloud means the route is reachable and reasoning again.
      // isFailing() first so a healthy box never allocates: the tracker only
      // holds routes that have actually failed (see routeHealth above).
      //
      // `answered` is the guard the abort path needs: a client that hung up before
      // we sent anything did NOT prove the endpoint works, and `statusCode` cannot
      // say so on its own — it reads 200 by default whether or not we ever used it.
      // Retiring a route's error card on that would clear a red card for a route
      // that is still broken, which is worse than leaving it up.
      const answered = !aborted || res.headersSent
      if (answered && status < 400 && !isKeptCopyAnswer(res)) noteRouteAnswered(req)
      const key = routeRecoveryKey(method, url)
      if (answered && publishRouteRecovery && routeHealth.isFailing(key)) {
        routeHealth.forget(key)
        publishRouteRecovery([key])
      }
    }
  }

  res.on('finish', () => record(false))
  res.on('close', () => record(true))

  // Past every body parser: the route's own synchronous part is measured from here (work-memory-routes.ts).
  runRequest(req, next)
}
