/**
 * A write Walnut's own rules refused, with words that tell the caller how to write it again, is an
 * answer, not a failure: the request log takes it at info, until the same caller is refused the same
 * way on the same path more than a few times, which says it is stuck (or the rule misfires): warn.
 *
 * The card rules (a thread's card must read whole, a decision names its kind, an ask repeated says
 * so, a merge goes the older way...) answer 409 or 422 with what to change, and the agent writes
 * again. That is the loop working. At warn, every refusal was a line the log-spike alarm counts, so
 * the alarm rang on how much the agents wrote, not on anything broken (2026-12-18: 30
 * `PATCH /api/v1/tasks/<id>/threads/<id> → 409` lines in one hour as about fifteen tasks handed in
 * their cards at once; the refusal share was 18%, as on the days before).
 *
 * Marked by the error CLASS where a route catches it (every ThreadError, LetterError,
 * ReportChangeError and BriefWriteError at 409 or 422 is a rule's answer, and so are the RouteErrors
 * the Threads and Board wrappers send), never by a shared word list: `stale` or `no_answer` mean
 * other things on other routes. A 400 (a malformed call) and a 404 (a missing thread) keep their warn.
 * Guard: tests/web/rule-refusal.test.ts fails when a route catches one of these classes unmarked.
 *
 * A header rather than `res.locals`, the same contract as handled-failure.ts; its value is the code.
 */
import type { Request, Response } from 'express'
import { callerOf, routeOf } from './handled-failure.js'

export const RULE_REFUSAL_HEADER = 'x-walnut-rule-refusal'

/** Refusals of one caller, on one path, with one code, logged at info before the next one warns. */
export const RULE_REFUSAL_QUIET = 5
const WINDOW_MS = 30 * 60_000
const MAX_KEYS = 2_000

/** Mark a rule's refusal (409 or 422 only; any other status is left as it is). */
export function markRuleRefusal(res: Response, status: number, code: string): void {
  if (status === 409 || status === 422) res.setHeader(RULE_REFUSAL_HEADER, code || 'refused')
}

/** The code a route marked this answer with as a rule's refusal, if it did. */
export function ruleRefusalCode(res: Pick<Response, 'getHeader'>): string | undefined {
  const v = res.getHeader(RULE_REFUSAL_HEADER)
  return typeof v === 'string' && v ? v : undefined
}

const seen = new Map<string, number[]>()

/**
 * How many times in the last half hour this caller got this rule's refusal on this path, this one
 * counted; undefined when the answer is not a marked rule refusal. Over RULE_REFUSAL_QUIET it warns.
 */
export function noteRuleRefusal(
  req: Pick<Request, 'headers' | 'method' | 'originalUrl' | 'url'>,
  res: Pick<Response, 'getHeader'>,
  now = Date.now(),
): number | undefined {
  const code = ruleRefusalCode(res)
  if (!code) return undefined
  const key = `${callerOf(req)} ${req.method} ${routeOf(req)} ${code}`
  const times = (seen.get(key) ?? []).filter((t) => now - t < WINDOW_MS)
  times.push(now)
  // Re-insert so the oldest key is the one dropped at the cap.
  seen.delete(key)
  seen.set(key, times)
  if (seen.size > MAX_KEYS) seen.delete(seen.keys().next().value!)
  return times.length
}

export function resetRuleRefusalsForTest(): void {
  seen.clear()
}
