/**
 * A request whose host link failed is answered as the host's trouble, never a 500.
 *
 * A daemon command that got no answer in time, or whose connection closed before
 * the host answered, says nothing about the route that sent it: the host is busy,
 * swapping its daemon, or behind a tunnel that is reconnecting. 2026-11-03: every
 * open session panel polls `GET /api/sessions/:id/supervision`, a clouddev daemon
 * swap and two tunnel drops timed its 5 s `cron.supervision` out, and each one
 * reached the error handler as a 500, which the request logger turns into a red
 * "This API endpoint is failing" card (217 of them in a day).
 *
 * The answer (both dependency statuses in request-logger.ts, so never a card):
 *  - 503 `host_reconnecting` for a read, and for a command that never reached the
 *    host (`no-link`): nothing happened, try again;
 *  - 504 `host_no_answer` for a write whose command went out (`lost`, `no-answer`):
 *    it may have run there, so a client must not take it for "not sent" (the phone
 *    reads a 503 as not arrived, `LetterReplyFailure.swift`).
 * `detail` keeps the link's own words (a refused sign-in, a failed deploy), which a
 * lasting failure needs; the message stays plain.
 *
 * The app error handler answers it; every v1 router funnel hands such an error on
 * to it (`handsToAppErrorHandler`), as it does a needs-leader refusal, and a route
 * wrapper with no `next` answers it itself (`sendLinkFailure`).
 * Ratchet: tests/web/link-failure-answer.test.ts.
 */

import type { Request, Response } from 'express'
import { linkFailureKind, type LinkFailureKind } from '../../providers/link-failure.js'
import { saysHostAway } from '../../core/hosts/remote-read-error.js'
import { linkFailureAnswerOf, type LinkFailureAnswer } from '../../core/hosts/link-answer.js'
import { isNeedsLeaderError } from '../../core/replication/needs-leader.js'
import { NotesIndexNotReadyError } from '../../core/notes-index-errors.js'
import { ServerStoppingError } from '../../core/server-stopping.js'
import { codedRefusalOf } from '../../lib/coded-refusal.js'
import { log } from '../../logging/index.js'
import { routeLogMessage } from '../../core/notifications/route-condition.js'
import { noteRouteAway } from './away-repeat.js'

export type { LinkFailureAnswer }

/**
 * The link failure `err` is: its tag, or `lost` for an untagged error that says its host is away
 * (saysHostAway: a reader's `unreachable` error). Such an error does not prove its request never
 * left, so a write answers "may have gone through" (504), a read the 503 every host outage is.
 * 2026-12-09: such errors reached a 5xx that read as Walnut's own failure.
 */
export function hostAwayKind(err: unknown): LinkFailureKind | null {
  return linkFailureKind(err) ?? (saysHostAway(err) ? 'lost' : null)
}

/** The answer for a host link failure, or null when `err` is the work's own error. */
export function linkFailureAnswer(err: unknown, method = 'GET'): LinkFailureAnswer | null {
  const kind = hostAwayKind(err)
  return kind ? linkFailureAnswerOf(kind, method) : null
}

/**
 * True for an error a router's own funnel passes on (`next(err)`) for the app error handler to
 * answer: a needs-leader refusal, a host link failure, and a refusal with its own status and code
 * (coded-refusal-answer.ts), which is never the funnel's 500; and this server's own "not now" (notReadyNow).
 */
export function handsToAppErrorHandler(err: unknown): boolean {
  return isNeedsLeaderError(err) || hostAwayKind(err) !== null || codedRefusalOf(err) !== null || notReadyNow(err)
}

/**
 * This server's own designed 503s, each with its code: the notes index is being built or could not be,
 * and work this server's stop cut short. What went wrong is logged where it did.
 */
export function notReadyNow(err: unknown): err is NotesIndexNotReadyError | ServerStoppingError {
  return err instanceof NotesIndexNotReadyError || err instanceof ServerStoppingError
}

/** Answer a host link failure (true), or leave `err` to the caller (false). */
export function sendLinkFailure(req: Request, res: Response, err: unknown): boolean {
  if ((err as { status?: unknown } | null)?.status !== undefined) return false
  const link = linkFailureAnswer(err, req.method)
  if (!link) return false
  const detail = err instanceof Error ? err.message : String(err)
  // A poll through one outage is one warn line per caller and route; its repeats are info (away-repeat.ts).
  const repeats = noteRouteAway(req)
  const meta = { reqId: req.reqId, detail, url: req.originalUrl, link: link.kind, ...(repeats > 0 ? { repeats } : {}) }
  if (repeats > 0) log.web.info(routeLogMessage(req.method, req.originalUrl, link.status), meta)
  else log.web.warn(routeLogMessage(req.method, req.originalUrl, link.status), meta)
  if (res.headersSent) { res.end(); return true }
  const v1 = req.originalUrl.startsWith('/api/v1/')
  res.status(link.status).json(v1
    ? { error: { code: link.code, message: link.message, detail } }
    : { error: link.message, code: link.code, detail })
  return true
}
