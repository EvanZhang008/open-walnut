/**
 * The shared shape of the Threads report routes that read on the leader (thread-benchmark-v1.ts,
 * thread-note-count-v1.ts): a read answers within READ_DEADLINE_MS or 503 busy, a run holds its
 * answer at most RUN_HOLD_MS (sooner when its caller stops waiting sooner), and a replica answers
 * 503 primary_only (threads live on the leader).
 */
import type { Request, Response } from 'express'
import { followerName } from '../../core/server-role.js'
import { RouteError } from './board-v1.js'
import { sendV1Error } from './v1-control-relay.js'
import { sendOwnAnswer } from '../middleware/coded-refusal-answer.js'
import { ANSWER_BY_HEADER, parseAnswerBy } from '../../lib/answer-by.js'

export const READ_DEADLINE_MS = 5_000
/**
 * How long a run holds its answer. Under the bound of the op call that asks for it (ops/executor.ts
 * REQUEST_TIMEOUT_MS): the first run in real use made one model call of 11 s, the route held for 90 s,
 * and the op answered hub_timeout although the pass ended a second later (2026-11-25).
 */
export const RUN_HOLD_MS = 8_000
/** Left for the answer's way back to a caller that said when it stops waiting. */
const ANSWER_MARGIN_MS = 1_000

/** The hold of this request: RUN_HOLD_MS, cut to what its caller still waits (lib/answer-by.ts). */
export function runHoldMs(req: Request, now = Date.now()): number {
  const by = parseAnswerBy(req.get(ANSWER_BY_HEADER), now)
  return by === undefined ? RUN_HOLD_MS : Math.max(0, Math.min(RUN_HOLD_MS, by - now - ANSWER_MARGIN_MS))
}
export const TIMED_OUT = Symbol('timed-out')

export function within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), ms); timer.unref?.() })])
    .finally(() => clearTimeout(timer))
}

export function fail(req: Request, res: Response, err: unknown): void {
  if (err instanceof RouteError) { sendV1Error(res, err.status, err.code, err.message); return }
  // A run tells the node, which can be a session on another host: a link that failed says so.
  if (sendOwnAnswer(req, res, err)) return
  sendV1Error(res, 500, 'internal', err instanceof Error ? err.message : String(err))
}

export const primaryOnly = (res: Response) => sendV1Error(res, 503, 'primary_only', `${followerName()} could not reach your Mac just now.`)
