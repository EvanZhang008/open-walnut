/**
 * A 5xx the route EXPECTED and already reported to the user is not an endpoint incident.
 *
 * `POST .../linked/update` answers 502 when the user's own git remote refuses the fetch and
 * 504 when git outruns its deadline. The status is honest (an upstream failed), and the row
 * in Apps already says so in one sentence with a Details fold. But the request
 * logger turns every 5xx except 501 into a red incident card plus an inbox notification with
 * an "Ask AI to fix" button, for a condition Walnut cannot fix (N3-1). One place says it: the
 * row. A route that has handled its failure marks the response with this header and the
 * logger treats it like a 4xx: in the request log at warn, never a card.
 *
 * A header rather than `res.locals` so the same contract holds through a proxy or a bridge
 * relay, and so a test can read it off the response.
 */
import type { Request, Response } from 'express'
import { createHash } from 'node:crypto'
import { noteFinalAnswer, noteRuleRefusal, RULE_WARNS_PER_HOUR } from '../../core/hosts/repeat-answers.js'
import { HOST_AWAY_CODES } from './host-unreachable-answer.js'
import { isExpectedRefusal } from '../../core/hosts/host-exec-target.js'
import { countBusyCall } from '../../core/hosts/busy-count.js'
import { requestOrigin } from './request-origin.js'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import { RUN_ID_FIELDS } from '../../providers/host-exec-run-id.js'

export const HANDLED_FAILURE_HEADER = 'x-walnut-handled-failure'

export function markHandledFailure(res: Response): Response {
  res.setHeader(HANDLED_FAILURE_HEADER, '1')
  return res
}

/** True when the route said the failure is its own designed answer (see markHandledFailure). */
export function isHandledFailure(res: Pick<Response, 'getHeader'>): boolean {
  return res.getHeader(HANDLED_FAILURE_HEADER) === '1'
}

/**
 * A 4xx that repeats an answer the same caller already got for the same thing (a poll loop reading a
 * job the host does not hold: host-exec-jobs.ts unknownJob) logs at info, not warn: the first one is
 * the signal, and one stale id should be one warn line, not one per poll (2026-11-22: a session's
 * loop of 404 reads rang the log-spike alarm). The response itself is unchanged.
 */
export const REPEAT_ANSWER_HEADER = 'x-walnut-repeat-answer'

export function markRepeatAnswer(res: Response): Response {
  res.setHeader(REPEAT_ANSWER_HEADER, '1')
  return res
}

/**
 * The route counted this answer's repeats itself (a host call's refusal: markHostRefusalRepeat, keyed
 * by its host), so the request logger's own count for a host-away answer (away-repeat.ts) stays out.
 */
const REPEAT_JUDGED = Symbol('walnut.repeatJudged')
export function markRepeatJudged(res: Response): void {
  (res as Response & { [REPEAT_JUDGED]?: true })[REPEAT_JUDGED] = true
}
export function isRepeatJudged(res: Response): boolean {
  return (res as Response & { [REPEAT_JUDGED]?: true })[REPEAT_JUDGED] === true
}

/** True when the route said this answer repeats one the caller already had (see markRepeatAnswer). */
export function isRepeatAnswer(res: Pick<Response, 'getHeader'>): boolean {
  return res.getHeader(REPEAT_ANSWER_HEADER) === '1'
}

/** Mark the response as a repeat when the answer's data counts earlier ones (core/hosts/repeat-answers.ts). */
export function markRepeatAnswerIf(res: Response, data: Record<string, unknown>): void {
  if (typeof data.repeats === 'number' && data.repeats > 0) markRepeatAnswer(res)
}

/** Who asked, as far as a repeat count tells callers apart: the calling session, else its kind, else where from. */
export function callerOf(req: Pick<Request, 'headers'> & { socket?: { remoteAddress?: string; localPort?: number } }): string {
  return header(req, 'x-walnut-caller-sid') || header(req, CALLER_KIND_HEADER) || requestOrigin(req)
}

/** The route's path, without its query. */
export function routeOf(req: Pick<Request, 'originalUrl' | 'url'>): string {
  return String(req.originalUrl ?? req.url ?? '').split('?')[0]!
}

function header(req: Pick<Request, 'headers'>, name: string): string {
  const raw = req.headers[name]
  const v = Array.isArray(raw) ? raw[0] : raw
  return typeof v === 'string' ? v.trim().slice(0, 120) : ''
}

/**
 * Body fields that differ on every call of the same request: the run id the walnut CLI picks for
 * each call of a run op (host_exec's job_id, host_copy's copy_id; a poll loop sends a new one each
 * time, for the same request). Read from the one table the clients mint them by, so a new run op
 * is left out here by itself. 2026-12-15: only job_id was listed, and a session's shell loop that
 * asked host_copy every 4 s for a .done file not yet written got 404 source_missing as a warn line
 * each, until the log-spike alarm rang.
 */
const PER_CALL_FIELDS = RUN_ID_FIELDS

/** The request as a repeat count compares it: its body without the per-call fields, hashed. */
function requestPrint(body: unknown): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return ''
  const kept = Object.entries(body as Record<string, unknown>).filter(([k]) => !PER_CALL_FIELDS.has(k)).sort(([a], [b]) => a.localeCompare(b))
  return createHash('sha1').update(JSON.stringify(kept)).digest('hex').slice(0, 16)
}

/**
 * The mark for a host route's refusal (host_exec, host_mcp_call, host_http, host_copy). Three kinds:
 *  - an answer whose own place counts its repeats (an unknown job or copy: `data.repeats`, above);
 *  - a 429 busy, "no slot free, nothing ran": a full cap is one condition for each caller and host,
 *    whichever call meets it, so one warn per caller, host and cap each clock hour (busyKey). A busy call
 *    asked again by the host's gateway under its op id, a new run of the land link relay under a new
 *    job id each time, and a new command of a session all meet the same full cap. 2026-11-23 (eight
 *    waiting calls, resent under their op ids: 92 warn lines), 2026-12-06 (two calls under their own
 *    run ids: 39) and 2026-12-11 (clouddev's eight places full at load 90: 33 calls from the Mac's
 *    CLI in an hour, each a new call that waited 20 s) each rang the log-spike alarm. The cap refusal's own info line names who
 *    held the places (host-exec.ts takeSlot), and every busy refusal is counted here, once per
 *    call, for the host.busy alarm (core/hosts/busy-count.ts; a caller's own pace apart, host.busy.paced), so this quieting hides nothing from Health. Any other 429 stays a warn each;
 *  - any other refusal (may_prompt, makes_sound, cwd_missing, a grant refusal...): Walnut decided it
 *    from the request alone, so the same caller sending the same request (its body, less the run id
 *    each call picks) gets the same answer. 2026-11-30: a session's wait loop on another Mac asked
 *    host_exec every minute to look at a file in ~/Downloads, a folder macOS guards; each call was
 *    refused may_prompt, a warn line each, until the log-spike alarm rang. A loop whose request changes
 *    each round is the same stuck caller, so one caller's refusals by one rule (route, code, hosts) are
 *    at most RULE_WARNS_PER_HOUR warn lines each clock hour, whatever each asked. 2026-12-22: a
 *    session's script copied a new file name off the Mac every minute, refused user_data_copy each
 *    round, 30 warn lines in an hour.
 *  - a host away or slow (a code in HOST_AWAY_CODES; slow: `answerLate`, host-exec-target.ts
 *    hostLostError): the host's condition, not its caller's, so one warn per host and kind each clock
 *    hour, whoever asks and whatever was answered in between (hostConditionKey). A lost link is also
 *    counted by the host.link and host.down alarms; for a slow host this hourly line is the signal.
 *    One held read of many that ran out, and a pod that rests, are no such condition (host-exec-target.ts
 *    isExpectedRefusal): info.
 *    2026-12-30: one host's link went slow and back several times under eleven callers polling jobs
 *    there; counted per caller and forgotten at each success, that was 36 warn lines in an hour and
 *    the log-spike alarm rang.
 * The first answer is the signal (warn); its repeats within the hour log at info and carry
 * `repeats` (the refusals of it before this one), so a loop reading its answer can tell it is stuck.
 */
export function markHostRefusalRepeat(req: HostCallRequest, res: Response, err: { status?: number; code: string; data: Record<string, unknown> }): void {
  markRepeatJudged(res)
  if (typeof err.data.repeats === 'number') { markRepeatAnswerIf(res, err.data); return }
  if (HOST_AWAY_CODES.has(err.code)) {
    if (isExpectedRefusal(err)) { markRepeatAnswer(res); return }
    if (noteFinalAnswer(hostConditionKey(req, err.data.answerLate === true ? 'late' : err.code)) > 0) markRepeatAnswer(res)
    return
  }
  if (err.code === 'busy') {
    const cap = typeof err.data.cap === 'string' && err.data.cap ? err.data.cap : 'unnamed'
    // A long run or a wait at its caller's own full places is that caller's pace, not a place it
    // was owed (host-exec-slots.ts ownPace): counted apart, so the alarm reads only the calls a cap should have served.
    countBusyCall(hostOfCall(req), cap, busyCallId(req), Date.now(), err.data.ownPace === true)
    const repeats = noteFinalAnswer(busyKey(req, cap))
    if (repeats > 0) { err.data.repeats = repeats; markRepeatAnswer(res) }
    return
  }
  if (err.status === 429) return
  const repeats = noteFinalAnswer(`refusal\u0000${req.method} ${req.path}\u0000${callerOf(req)}\u0000${err.code}\u0000${requestPrint(req.body)}`)
  if (repeats > 0) { err.data.repeats = repeats; markRepeatAnswer(res); return }
  const others = noteRuleRefusal(ruleKey(req, err.code))
  if (others >= RULE_WARNS_PER_HOUR) { err.data.repeats = others; markRepeatAnswer(res) }
}

type HostCallRequest = Pick<Request, 'method' | 'path' | 'headers'> & { body?: unknown; params?: Record<string, unknown>; route?: { path?: unknown } }

/**
 * What a busy call's resends share, for counting it once: a read of a job, that job (the same caller
 * reading it again at once is the same wait asked again, whatever new op id each read came with;
 * busy-count.ts READ_KEEP_MS counts it again each minute it stays refused); else its
 * op id, else the run or copy id its caller gave it. host_exec's line keeps a relayed refused
 * call's turn for its resend under the same id (host-exec-line.ts). 2026-12-19 04:30Z: one task's
 * loop read one clouddev job 34 times in 7 s, each refused at the job's full waits and each counted
 * as a call, and host.busy{cap=host-side} rang for one wait.
 */
export function busyCallId(req: HostCallRequest): string | undefined {
  const jobId = req.method === 'GET' ? req.params?.jobId : undefined
  if (typeof jobId === 'string' && jobId) return `read\u0000${callerOf(req)}\u0000${jobId.slice(0, 80)}`
  const opId = req.headers['x-walnut-op-id']
  if (typeof opId === 'string' && opId) return `op\u0000${opId.slice(0, 80)}`
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {}
  for (const f of PER_CALL_FIELDS) if (typeof body[f] === 'string' && body[f]) return `run\u0000${String(body[f]).slice(0, 80)}`
  return undefined
}

/** The host a host call names: the route's `:host`, else its body's `host`, else its path (a copy names no one host). */
function hostOfCall(req: HostCallRequest): string {
  const named = req.params?.host ?? (req.body && typeof req.body === 'object' ? (req.body as { host?: unknown }).host : undefined)
  return typeof named === 'string' && named.trim() ? named.trim().slice(0, 120) : req.path
}

/**
 * A host's condition (away, by its code, or `late`) in this clock hour, the same for every caller. A
 * new hour's first is a warn again, so a host away or slow all day says so once an hour (the repeat
 * window alone slides from the last answer and would keep a day of them at info). A copy counts by
 * its two hosts; a read of a copy names none, so it counts by its route, never by the id in its path.
 */
function hostConditionKey(req: HostCallRequest, kind: string, now = Date.now()): string {
  const b = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {}
  const copy = [b.from_host, b.to_host].map((h) => (typeof h === 'string' ? h.trim().slice(0, 120) : ''))
  const named = hostOfCall(req)
  const where = named !== req.path ? named : copy.some(Boolean) ? copy.join('>') : typeof req.route?.path === 'string' ? req.route.path : named
  return `host\u0000${where}\u0000${kind}\u0000${Math.floor(now / 3_600_000)}`
}

/**
 * A full cap this caller met on its host in this clock hour, on this route: never forgotten by a call
 * that got a slot between (a cap full for minutes frees and fills again many times), and a new hour's
 * first is a warn again, as a host's condition (hostConditionKey). Each cap (`data.cap`: the
 * task's own, the host's for work, the host's for waits) is its own signal: a task at its own four
 * does not hide a host full for everyone.
 */
function busyKey(req: HostCallRequest, cap: string, now = Date.now()): string {
  return `busy\u0000${req.method} ${req.path}\u0000${hostOfCall(req)}\u0000${callerOf(req)}\u0000${cap}\u0000${Math.floor(now / 3_600_000)}`
}

/**
 * One rule refusing one caller: the route as its template (a path's job or server id changes per
 * call), the code and the hosts named (a copy names two).
 */
function ruleKey(req: HostCallRequest, code: string): string {
  const b = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {}
  const hosts = [req.params?.host, b.host, b.from_host, b.to_host].map((h) => (typeof h === 'string' ? h.slice(0, 120) : '')).join('>')
  const route = typeof req.route?.path === 'string' ? req.route.path : req.path
  return `${req.method} ${route}\u0000${hosts}\u0000${callerOf(req)}\u0000${code}`
}

/**
 * A read that ran out of its own time and is worth asking again (an older transcript page: its build
 * goes on, or it never got a build slot). An agent reading many sessions of a slow host gets one late
 * page after another, so in a clock hour the first warns and the rest log at info. A source too slow
 * (`timeout`) is its host's condition, counted once for every caller, as hostConditionKey does; a read
 * that never started (`busy`) waited behind reads of its caller, and is counted for that caller.
 */
const LATE_READ = Symbol('walnut.lateRead')
export function markLateRead(req: Pick<Request, 'headers'>, res: Response, host: string | undefined, why: 'timeout' | 'busy', now = Date.now()): void {
  (res as Response & { [LATE_READ]?: true })[LATE_READ] = true
  const who = why === 'busy' ? callerOf(req) : ''
  if (noteFinalAnswer(`late-read\u0000${why}\u0000${host ?? ''}\u0000${who}\u0000${Math.floor(now / 3_600_000)}`) > 0) markRepeatAnswer(res)
}
/** True when the route said this 503 is a read past its own time (markLateRead). */
export function isLateRead(res: Response): boolean {
  return (res as Response & { [LATE_READ]?: true })[LATE_READ] === true
}
