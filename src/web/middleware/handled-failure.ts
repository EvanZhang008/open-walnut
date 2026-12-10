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
import { forgetFinalAnswer, noteFinalAnswer } from '../../core/hosts/repeat-answers.js'
import { HOST_AWAY_CODES } from './host-unreachable-answer.js'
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
 * each host_exec call (a poll loop sends a new one each time, for the same command).
 */
const PER_CALL_FIELDS = new Set(['job_id'])

/** The request as a repeat count compares it: its body without the per-call fields, hashed. */
function requestPrint(body: unknown): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return ''
  const kept = Object.entries(body as Record<string, unknown>).filter(([k]) => !PER_CALL_FIELDS.has(k)).sort(([a], [b]) => a.localeCompare(b))
  return createHash('sha1').update(JSON.stringify(kept)).digest('hex').slice(0, 16)
}

/**
 * The mark for a host route's refusal (host_exec, host_mcp_call, host_http, host_copy). Three kinds:
 *  - an answer whose own place counts its repeats (an unknown job or copy: `data.repeats`, above);
 *  - a 429 "no slot free, nothing ran" for an op call that was already refused that way. A busy
 *    call is asked again under its own op id (`x-walnut-op-id`), or under its own run id when it
 *    has one and so no op id (busyCallName): the host's gateway resends it
 *    every few seconds until its time runs out (gateway-core.ts busyRelayAgainMs). 2026-11-23: the
 *    land link relay's runs on clouddev filled its task's four places for ten minutes, and eight
 *    waiting calls logged 92 warn lines until the log-spike alarm rang. A busy call with neither id,
 *    and any other 429, stays a warn each: a slot may be free next time, so a new call is not the
 *    same answer;
 *  - any other refusal (may_prompt, makes_sound, cwd_missing, a grant refusal...): Walnut decided it
 *    from the request alone, so the same caller sending the same request (its body, less the run id
 *    each call picks) gets the same answer. 2026-11-30: a session's wait loop on another Mac asked
 *    host_exec every minute to look at a file in ~/Downloads, a folder macOS guards; each call was
 *    refused may_prompt, a warn line each, until the log-spike alarm rang.
 *  - a host away (a code in HOST_AWAY_CODES, host_offline): one outage is one signal for each caller
 *    and host, whichever of its jobs or methods a call names, until that host answers it again
 *    (noteHostAnswered). 2026-12-01: while the Mac slept, a session's six job reads of clouddev
 *    answered host_offline 31 times in an hour, a warn line each, until the log-spike alarm rang.
 *  - a host slow to answer (`answerLate`, host-exec-target.ts hostLostError): the link stayed up and
 *    the calls between the late ones were answered, so a success does not end it; one warn per caller
 *    and host each clock hour. 2026-12-10: an overloaded clouddev answered one job read in eight too
 *    late, each a first again after the read before it succeeded, 36 warn lines in an hour.
 * The first answer is the signal (warn); its repeats within the hour log at info and carry
 * `repeats` (the refusals of it before this one), so a loop reading its answer can tell it is stuck.
 */
export function markHostRefusalRepeat(req: HostCallRequest, res: Response, err: { status?: number; code: string; data: Record<string, unknown> }): void {
  markRepeatJudged(res)
  if (typeof err.data.repeats === 'number') { markRepeatAnswerIf(res, err.data); return }
  if (HOST_AWAY_CODES.has(err.code)) {
    if (noteFinalAnswer(err.data.answerLate === true ? hostLateKey(req) : hostAwayKey(req)) > 0) markRepeatAnswer(res)
    return
  }
  if (err.code === 'busy' || err.status === 429) {
    const call = err.code === 'busy' ? busyCallName(req) : null
    if (!call) return
    if (noteFinalAnswer(`busy\u0000${req.method} ${req.path}\u0000${call}`) > 0) markRepeatAnswer(res)
    return
  }
  const repeats = noteFinalAnswer(`refusal\u0000${req.method} ${req.path}\u0000${callerOf(req)}\u0000${err.code}\u0000${requestPrint(req.body)}`)
  if (repeats > 0) { err.data.repeats = repeats; markRepeatAnswer(res) }
}

type HostCallRequest = Pick<Request, 'method' | 'path' | 'headers'> & { body?: unknown; params?: Record<string, unknown> }

/**
 * What a busy call's resends share: its op id, else the run id its caller gave it (`job_id`). A
 * host_exec under its own job_id goes with no op id (executor.ts ownRunId, since 2026-12-05), so
 * keyed on the op id alone each resend was a first refusal again: 2026-12-06 two such calls the
 * land link relay sent to clouddev logged 39 warn lines in three minutes and rang the log-spike alarm.
 */
function busyCallName(req: HostCallRequest): string | null {
  const opId = req.headers['x-walnut-op-id']
  if (typeof opId === 'string' && opId) return `op\u0000${opId.slice(0, 80)}`
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {}
  for (const f of RUN_ID_FIELDS) {
    const id = body[f]
    if (typeof id === 'string' && id) return `run\u0000${f}\u0000${id.slice(0, 80)}`
  }
  return null
}

/** The host a host call names: the route's `:host`, else its body's `host`, else its path (a copy names no one host). */
function hostOfCall(req: HostCallRequest): string {
  const named = req.params?.host ?? (req.body && typeof req.body === 'object' ? (req.body as { host?: unknown }).host : undefined)
  return typeof named === 'string' && named.trim() ? named.trim().slice(0, 120) : req.path
}

function hostAwayKey(req: HostCallRequest): string {
  return `away\u0000${hostOfCall(req)}\u0000${callerOf(req)}`
}

/**
 * A slow host's late answers to this caller in this clock hour: never forgotten by an answer between
 * them, and a new hour's first is a warn again, so a host slow all day says so once an hour (review:
 * the repeat window slides from the last answer, which would have kept a day of them at info).
 */
function hostLateKey(req: HostCallRequest, now = Date.now()): string {
  return `late\u0000${hostOfCall(req)}\u0000${callerOf(req)}\u0000${Math.floor(now / 3_600_000)}`
}

/** This caller's call on its host was answered: the host's next away answer is a new outage's first (warn). */
export function noteHostAnswered(req: HostCallRequest): void {
  forgetFinalAnswer(hostAwayKey(req))
}
