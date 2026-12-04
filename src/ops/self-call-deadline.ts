/**
 * How long an op's call to this server's own API waits, when the op runs for a caller whose
 * deadline is known (a relayed call: src/lib/answer-by.ts, receivedAt + the hub timeout).
 *
 * 2026-12-04: while a deploy's build starved the server, its self-calls gave up at the executor's
 * 10 s (REQUEST_TIMEOUT_MS) although the relay that asked waited 20 s, and each came back
 * `hub_timeout` ("the Walnut server's own call to its API got no answer") with half the caller's
 * time unused. So a self-call never gives up before its caller does: its deadline is at least what
 * the caller still waits, less SELF_CALL_ANSWER_MARGIN_MS for the answer to get back. The op's own
 * `timeoutMs` stays the floor, and with no caller deadline (a CLI over HTTP) it is all.
 *
 * Two deadlines name the caller's wait. The ambient answer-by is the relay ATTEMPT's (receivedAt +
 * 20 s), but the daemon asks the same run again after each attempt and gets its first answer, so
 * the caller itself waits until `callerWaitsUntil` (60 s for MCP, 90 s for the CLI). A self-call
 * waits to the later of the two. Only once the caller's own wait has passed does a self-call (the
 * next row of a bulk op) wait SELF_CALL_LATE_MS: nobody reads its answer. A passed attempt alone
 * never shortens one (2026-12-04 review: bulk rows after about 18 s got 1 s and were lost).
 *
 * A read is not tried again in here: a slow read cut short and run again only doubles the work of a
 * starved server, and its client sends a lost read again itself (providers/lost-call-follow.ts).
 */
import { CLIENT_HOLD_MAX_MS } from '../lib/answer-by.js'

/** Left of the caller's deadline for the self-call's answer to get back to it (route, relay, daemon). */
export const SELF_CALL_ANSWER_MARGIN_MS = 2_000
/** What a self-call waits once its caller's deadline has passed. */
export const SELF_CALL_LATE_MS = 1_000

const known = (t: number | undefined): t is number => t !== undefined && Number.isFinite(t)

/** The self-call's deadline: the op's own, raised to what its caller still waits, and short once that has passed. */
export function selfCallTimeoutMs(opMs: number, answerBy: number | undefined, callerWaitsUntil: number | undefined, now: number): number {
  const until = Math.max(known(answerBy) ? answerBy : -Infinity, known(callerWaitsUntil) ? callerWaitsUntil : -Infinity)
  if (until === -Infinity) return opMs
  const left = Math.min(CLIENT_HOLD_MAX_MS, until - now - SELF_CALL_ANSWER_MARGIN_MS)
  if (left > 0) return Math.max(opMs, left)
  return known(callerWaitsUntil) ? SELF_CALL_LATE_MS : opMs
}
