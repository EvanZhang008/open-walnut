/**
 * `host_http`: a task's session makes one HTTP request FROM another host (the
 * user, 2026-10-31: "a web service ... we can call it directly"), so it reaches a
 * service only that machine can: a dev server on its localhost, a service on its
 * network. The request itself is the host's daemon's (src/providers/host-http-core.ts);
 * this file is the gate, the same as host_exec's (host-exec.ts): a task's session
 * only, never its own host (its own curl), under the user's grant for this task on
 * this host, at most 4 at once per task (a request past that waits for a place,
 * place-line.ts, as long as placeWaitMs says), and a body that looks like a credential
 * line by line is hidden before it leaves this server. From a session on another
 * host a request gets about 12 s (its gateway gives up at 20 s).
 */
import { log } from '../../logging/index.js'
import { HostExecError, heardMark, heardSince, hostLostError, assertStillGranted, budgetLeft, callerOf, dial, grantFor, redact, targetHost, type Caller } from './host-exec.js'
import { ownerSaid, placeOwner } from './host-exec-slots.js'
import { placeLine, waitedSaid } from './place-line.js'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import { ORIGIN_HEADER, hostOrigin } from '../../lib/caller-origin.js'
import { CALLER_HEADER } from '../../lib/caller-name.js'
import { isLoopbackName } from '../../web/middleware/local-trust.js'

export const MAX_REQUESTS_PER_TASK = 4
const DEFAULT_MS = 30_000
const MAX_MS = 5 * 60_000

/** The longest a request waits for one of its caller's places. */
const PLACE_WAIT_MS = 20_000

/**
 * How long a request may wait for its place. A read takes up to half of the time the call has. Any
 * other request keeps the time it asked for: sent with less, it could be cut off after the service
 * took it, and its agent would send it twice, where a refusal sent nothing.
 */
function placeWaitMs(method: string, wantedMs: number, budgetMs: number): number {
  const spare = budgetMs - 6_000
  return Math.min(PLACE_WAIT_MS, method === 'GET' || method === 'HEAD' ? spare / 2 : spare - wantedMs)
}

const running = new Map<string, number>()
const places = placeLine()

export interface HttpParams {
  host: string
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  body_base64?: string
  timeout_ms?: number
}

const CALLER_SID_HEADER = 'x-walnut-caller-sid'
/** Walnut's own server runs on this host: a request there can reach its routes. */
const SERVER_HOST = '__local__'
/** Walnut's own marks of who calls: only Walnut writes them, never the agent's request. */
const WALNUT_MARK = /^x-walnut-(caller(-|$)|origin$)/i

function isLoopbackUrl(url: string | undefined): boolean {
  try { return !!url && isLoopbackName(new URL(url).hostname) } catch { return false }
}

/**
 * The headers a request goes out with. A request can reach a Walnut server (on the host it runs on,
 * by loopback or a LAN name; on a host where an old leader's console door still answers), where a
 * call with no caller mark reads as the person at his own window (web/routes/person-caller.ts) and
 * passes every person-only route: his Slack console's post, an approval's answer (2026-11-28 review:
 * a task on another host posted through POST /api/plugins/slack/messages this way, past the approval
 * letter). So every request drops the Walnut marks the agent wrote and carries Walnut's own:
 *   - to the server's host, the calling session's id and its own host as origin, so it reads exactly
 *     as that session's op call does (ops/executor.ts); a call with no session (a trigger check's)
 *     reads as an automation;
 *   - to any other host, only that it is an automation: no session id for an outside service.
 */
export function outgoingHeaders(
  params: Pick<HttpParams, 'headers'> & { url?: string }, host: string, caller: Pick<Caller, 'sid' | 'host'>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(params.headers ?? {})) if (!WALNUT_MARK.test(k)) out[k] = v
  if (host === SERVER_HOST && caller.sid) {
    out[CALLER_SID_HEADER] = caller.sid
    out[ORIGIN_HEADER] = hostOrigin(caller.host)
  } else {
    out[CALLER_KIND_HEADER] = 'automation'
  }
  // Which program sent it, for this server's request log (lib/caller-name.ts): only to this machine's own
  // address, never to an outside service.
  if (host === SERVER_HOST && isLoopbackUrl(params.url)) out[CALLER_HEADER] = 'host-http'
  return out
}

export async function httpOnHost(params: HttpParams, callerSid: string | undefined, gone?: AbortSignal): Promise<Record<string, unknown>> {
  const t0 = Date.now()
  if (typeof params.url !== 'string' || !/^https?:\/\//i.test(params.url)) throw new HostExecError('url must be an absolute http:// or https:// address', 400, 'bad_request')
  const caller = await callerOf(callerSid)
  const host = await targetHost(String(params.host ?? ''), caller, 'make the request with your own tools (curl)')
  const method = (params.method || 'GET').toUpperCase()
  const preview = `${method} ${params.url}`.slice(0, 1500)
  const grantId = await grantFor(caller, host, preview)
  // Counted per caller (placeOwner): a trigger's check has its own, apart from its task's sessions.
  const owner = placeOwner(caller)
  const wanted = Math.min(typeof params.timeout_ms === 'number' && params.timeout_ms > 0 ? params.timeout_ms : DEFAULT_MS, MAX_MS)
  // Counted before the dial, so requests that arrive together cannot all pass the cap.
  const got = await places.wait({
    full: () => (running.get(owner) ?? 0) >= MAX_REQUESTS_PER_TASK ? 'http-task' as const : null,
    take: () => { running.set(owner, (running.get(owner) ?? 0) + 1) },
    maxMs: placeWaitMs(method, wanted, budgetLeft(caller, t0)), ...(gone ? { gone } : {}),
  })
  if ('left' in got) throw new HostExecError('The call was gone before a place came free; nothing was sent.', 499, 'caller_gone')
  if ('full' in got) {
    throw new HostExecError(`${ownerSaid(caller)} already has ${MAX_REQUESTS_PER_TASK} requests running on other hosts, ${waitedSaid(got.waitedMs)}; nothing was sent. Send it again when one has ended.`, 429, 'busy', { cap: got.full })
  }
  let reply: Record<string, unknown>
  let used = grantId
  // The link and what it had heard when the request went: a timeout on a link that still hears its host is a slow answer.
  let sent: { conn: unknown; heard: number | null } | null = null
  try {
    const left = budgetLeft(caller, t0) - 3_000
    const timeoutMs = Math.min(wanted, left - 2_000)
    if (timeoutMs < 1_000) throw new HostExecError(`${host} answered too slowly to send the request in time; nothing was sent. Try again.`, 503, 'host_offline')
    const headers = outgoingHeaders(params, host, caller)
    const conn = await dial(host, left - timeoutMs, 'host-http-v1', 'make web requests')
    // The dial took time: a revoke or the host's stop since the grant sends nothing.
    used = await assertStillGranted(caller.taskId, host, grantId)
    // Nor does a dial that waited for the link (its grace after a wake, a hold) past what the caller
    // has left: it has given up, and a send now would be a second request it never reads (as
    // host_exec's and host_mcp's starts check). The request's own time shrinks to what is left.
    const sendMs = Math.min(timeoutMs, budgetLeft(caller, t0) - 5_000)
    if (sendMs < 1_000) throw new HostExecError(`${host} answered too slowly to send the request in time; nothing was sent. Try again.`, 503, 'host_offline')
    sent = { conn, heard: heardMark(conn) }
    reply = await conn.send('http.request', {
      url: params.url, method, headers,
      ...(typeof params.body === 'string' ? { body: params.body } : {}), ...(typeof params.body_base64 === 'string' ? { bodyBase64: params.body_base64 } : {}),
      timeoutMs: sendMs,
    }, sendMs + 3_000) as Record<string, unknown>
  } catch (err) {
    if (err instanceof HostExecError) throw err
    throw hostLostError(host, err, { tail: '; the request may have been sent.', ...(sent ? { linked: heardSince(sent.conn, sent.heard) } : {}) })
  } finally {
    const n = (running.get(owner) ?? 1) - 1
    if (n > 0) running.set(owner, n)
    else running.delete(owner)
    places.freed()
  }
  if (reply.ok !== true) {
    const code = typeof reply.code === 'string' ? reply.code : 'host_failed'
    throw new HostExecError(typeof reply.error === 'string' ? reply.error.replace(/^http\.request failed: /, '') : 'the host could not make the request',
      code === 'bad_request' ? 400 : code === 'timeout' ? 504 : 502, code)
  }
  void import('./exec-grants.js').then((g) => g.noteRun(used, preview))
  const headers = (reply.headers ?? {}) as Record<string, string>
  const headerText = await redact(Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n'))
  const safeHeaders: Record<string, string> = {}
  headerText.text.split('\n').forEach((line, i) => {
    const k = Object.keys(headers)[i]
    if (k) safeHeaders[k] = line.startsWith('[Walnut hid') ? '[hidden by Walnut: it looks like a credential]' : headers[k]
  })
  const body = typeof reply.body === 'string' ? await redact(reply.body) : null
  const redacted = headerText.redacted + (body?.redacted ?? 0)
  const out: Record<string, unknown> = {
    host, url: reply.url, status: reply.status, statusText: reply.statusText, headers: safeHeaders, contentType: reply.contentType,
    ...(body ? { body: body.text } : { bodyBase64: reply.bodyBase64 }),
    bodyBytes: reply.bodyBytes, truncated: reply.truncated === true, ms: reply.ms, ...(redacted ? { redactedLines: redacted } : {}),
  }
  log.session.info('host http', {
    taskId: caller.taskId, fromHost: caller.host, host, method, url: params.url.slice(0, 300), status: reply.status,
    bytes: reply.bodyBytes, ms: Date.now() - t0, redacted,
  })
  return out
}

/** Tests: forget the in-flight counts. */
export function resetHostHttpForTest(): void {
  running.clear()
}
