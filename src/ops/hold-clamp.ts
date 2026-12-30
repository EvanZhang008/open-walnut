/**
 * A wait a call asks for (`wait_ms`) cut to what its caller still waits for the answer.
 *
 * A call relayed by a host's daemon is answered within its caller's own wait (the MCP server's 60 s,
 * the CLI's 90 s: gateway-request.ts), whatever attempt of the relay carries the answer back
 * (gateway-answer.ts answers an attempt asked again with the first one's answer). A hold asked for
 * past that wait ended as `hub_timeout` by construction: task_move takes wait_ms up to 180 s, and its
 * caller stopped waiting at 60. So the executor cuts such a wait to the caller's wait less
 * HOLD_ANSWER_MARGIN_MS, and the op answers what it has then (its own "still moving" answer) with a
 * note that says so. An op whose route already ends its holds at the caller's deadline
 * (WalnutOp.holdsToAnswerBy) keeps its wait as asked; a call whose caller's wait is not known (one
 * over HTTP, an older daemon) too.
 */
import type { WalnutOp } from './registry.js'
import { defaultWaitMs } from './wait-args.js'

/*
 * Why two budgets: a route that holds by itself (holdsToAnswerBy) stops at its self-call's answer-by,
 * the relay attempt's 20 s less the way back, because it was built to answer within one attempt. A
 * wait_ms the executor cuts goes to the caller's whole wait (60 s less HOLD_ANSWER_MARGIN_MS, 55 s):
 * those routes never read a deadline, the daemon asks the relay again after each 20 s attempt, and
 * the server answers the attempt asked again with the first one's answer (gateway-answer.ts), so an
 * answer at 55 s still reaches its caller.
 */

/** Left of the caller's wait for the answer to get back (the route, the relay, the tunnel, the daemon). */
export const HOLD_ANSWER_MARGIN_MS = 5_000

export interface HoldCut { askedMs: number; waitMs: number }

/** The args with `wait_ms` cut to what the caller still waits, and what was cut; the args as they are when nothing is. */
export function clampHold(op: Pick<WalnutOp, 'name' | 'input' | 'holdsToAnswerBy'>, args: Record<string, unknown>, callerWaitsUntil: number | undefined, now: number): { args: Record<string, unknown>; cut?: HoldCut } {
  if (op.holdsToAnswerBy || callerWaitsUntil === undefined || !Number.isFinite(callerWaitsUntil) || !op.input.wait_ms) return { args }
  // A call that names no wait_ms gets the op's default one (wait-args.ts), cut the same way.
  const asked = args.wait_ms === undefined ? defaultWaitMs(op, args) : args.wait_ms
  if (typeof asked !== 'number' || !Number.isFinite(asked)) return { args }
  const left = Math.max(0, Math.floor(callerWaitsUntil - now - HOLD_ANSWER_MARGIN_MS))
  if (asked <= left) return { args }
  return { args: { ...args, wait_ms: left }, cut: { askedMs: asked, waitMs: left } }
}

/**
 * What the answer says of a cut wait: a read is called again to wait more, a write says how to follow it (waitCutNext).
 * `tookMs`: how long the call really took. One that answered before the cut wait ran out was not cut short: nothing is
 * said (a move done in 31 s once read "waited 83s", the wait it was allowed, and "it goes on by itself").
 */
export function holdCutNote(op: Pick<WalnutOp, 'tags' | 'waitCutNext'>, cut: HoldCut, tookMs: number): string | undefined {
  if (tookMs < cut.waitMs) return undefined
  const waited = `It waited ${Math.round(tookMs / 1000)}s of the ${Math.round(cut.askedMs / 1000)}s wait_ms asked: its caller stops waiting for this answer then.`
  if (op.tags.readonly) return `${waited} This is what it had; call it again to wait more.`
  return `${waited} ${op.waitCutNext ?? 'It goes on by itself; the answer says where it stands.'}`
}
