/**
 * How long an op's call to this server's own API waits, when the op runs for a caller whose
 * deadline is known (a relayed call: src/lib/answer-by.ts, receivedAt + the hub timeout).
 *
 * 2026-12-04: while a deploy's build starved the server, its self-calls gave up at the executor's
 * 10 s (REQUEST_TIMEOUT_MS) although the relay that asked waited 20 s, and each came back
 * `hub_timeout` ("the Walnut server's own call to its API got no answer") with half the caller's
 * time unused. So a self-call never gives up before its caller does: its deadline is at least what
 * the caller still waits, less SELF_CALL_ANSWER_MARGIN_MS for the answer to get back. A read keeps
 * READ_RETRY_RESERVE_MS of that for one more try (readRetryMs): running it again changes nothing.
 * The op's own `timeoutMs` stays the floor, and with no caller deadline (a CLI over HTTP) it is all.
 */
import { CLIENT_HOLD_MAX_MS } from '../lib/answer-by.js'

/** Left of the caller's deadline for the self-call's answer to get back to it (route, relay, daemon). */
export const SELF_CALL_ANSWER_MARGIN_MS = 2_000
/** What a read's first try leaves of the caller's time for its one more try. */
export const READ_RETRY_RESERVE_MS = 6_000
/** A read whose first try timed out goes once more only with this much of the caller's time left. */
export const READ_RETRY_MIN_MS = 4_000

/** What the self-call may wait of its caller's time (never past the HTTP client's own hold), or undefined with no deadline. */
export function selfCallLeftMs(answerBy: number | undefined, now: number): number | undefined {
  if (answerBy === undefined || !Number.isFinite(answerBy)) return undefined
  return Math.min(CLIENT_HOLD_MAX_MS, answerBy - now - SELF_CALL_ANSWER_MARGIN_MS)
}

/** The self-call's deadline: the op's own, raised to what its caller still waits (a read keeps its reserve). */
export function selfCallTimeoutMs(opMs: number, read: boolean, answerBy: number | undefined, now: number): number {
  const left = selfCallLeftMs(answerBy, now)
  if (left === undefined) return opMs
  return Math.max(opMs, read ? left - READ_RETRY_RESERVE_MS : left)
}

/** How long a read's one more try may wait after its first timed out, or null: no time for it, or no deadline. */
export function readRetryMs(answerBy: number | undefined, now: number): number | null {
  const left = selfCallLeftMs(answerBy, now)
  return left !== undefined && left >= READ_RETRY_MIN_MS ? left : null
}
