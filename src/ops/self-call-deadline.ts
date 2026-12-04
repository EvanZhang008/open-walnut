/**
 * How long an op's call to this server's own API waits, when the op runs for a caller whose
 * deadline is known (a relayed call: src/lib/answer-by.ts, receivedAt + the hub timeout).
 *
 * 2026-12-04: while a deploy's build starved the server, its self-calls gave up at the executor's
 * 10 s (REQUEST_TIMEOUT_MS) although the relay that asked waited 20 s, and each came back
 * `hub_timeout` ("the Walnut server's own call to its API got no answer") with half the caller's
 * time unused. So a self-call never gives up before its caller does: its deadline is at least what
 * the caller still waits, less SELF_CALL_ANSWER_MARGIN_MS for the answer to get back. The op's own
 * `timeoutMs` stays the floor while the caller still waits, and with no caller deadline (a CLI over
 * HTTP) it is all. A self-call made once the caller's deadline passed (the next of a handler's
 * calls) waits only SELF_CALL_LATE_MS: nobody waits for its answer.
 *
 * A read is not tried again in here: a slow read cut short and run again only doubles the work of a
 * starved server, and its client sends a lost read again itself (providers/lost-call-follow.ts).
 */
import { CLIENT_HOLD_MAX_MS } from '../lib/answer-by.js'

/** Left of the caller's deadline for the self-call's answer to get back to it (route, relay, daemon). */
export const SELF_CALL_ANSWER_MARGIN_MS = 2_000
/** What a self-call waits once its caller's deadline has passed. */
export const SELF_CALL_LATE_MS = 1_000

/** The self-call's deadline: the op's own, raised to what its caller still waits, and short once that has passed. */
export function selfCallTimeoutMs(opMs: number, answerBy: number | undefined, now: number): number {
  if (answerBy === undefined || !Number.isFinite(answerBy)) return opMs
  const left = Math.min(CLIENT_HOLD_MAX_MS, answerBy - now - SELF_CALL_ANSWER_MARGIN_MS)
  return left <= 0 ? SELF_CALL_LATE_MS : Math.max(opMs, left)
}
