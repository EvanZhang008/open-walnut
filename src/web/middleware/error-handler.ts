/**
 * Express error handling middleware.
 */

import type { Request, Response, NextFunction } from 'express'
import { log } from '../../logging/index.js'
import { routeLogMessage, routeRecoveryKey } from '../../core/notifications/route-condition.js'
import { NEEDS_LEADER_HEADERS, isNeedsLeaderError, needsLeaderBody, shouldLogNeedsLeader } from '../../core/replication/needs-leader.js'
import { isTaskSyncError } from '../../core/task-sync-error.js'
import { markHandledFailure } from './handled-failure.js'
import { notReadyNow, sendLinkFailure } from './link-failure-answer.js'
import { HOST_RECONNECTING, HostReconnectingError } from '../../core/hosts/remote-read-bound.js'
import { sendCodedRefusal } from './coded-refusal-answer.js'
import { idRefErrorStatus } from '../../lib/id-ref.js'
import { noteFrozenWriteError } from '../../core/task-cache-rows.js'

/**
 * 404 handler for unknown API routes.
 * Must be mounted after all route handlers.
 */
export function notFoundHandler(req: Request, res: Response, _next: NextFunction): void {
  res.status(404).json({ error: `Not found: ${req.method} ${req.originalUrl}` })
}

/**
 * Catch-all error handler.
 * Must be the last middleware mounted on the app.
 */
export function errorHandler(err: Error, req: Request, res: Response, _next: NextFunction): void {
  // A read route that changed a frozen cached task in place (core/task-cache-rows.ts): the named
  // line with the line that did it, then the 500 below as for any error.
  noteFrozenWriteError(err, `route ${req.method} ${req.baseUrl}${req.route?.path ?? ''}`)
  // A host replica's write to a store it only holds a copy of (core/replication/needs-leader.ts):
  // the same answer the dispatcher gives a needs-leader row, and not a card (nothing is broken).
  if (isNeedsLeaderError(err)) {
    if (shouldLogNeedsLeader(err.why)) log.web.warn('a request on this replica needs the Mac', { reqId: req.reqId, url: req.originalUrl, why: err.why })
    res.status(503).set(NEEDS_LEADER_HEADERS).json(needsLeaderBody(err.why, err.message))
    return
  }
  // A host that did not answer, or whose link dropped mid-command: 503 or 504, a
  // warn line and no card, whichever route sent the command (link-failure-answer.ts).
  if (sendLinkFailure(req, res, err)) return
  // A request bound's own degraded answer (remote-read-bound.ts: "Reconnecting to <host>") that a
  // route passed on: the same designed 503, in its words, never a 500 that reads as the route's own
  // failure (2026-12-09). The v1 routes answer it in their frozen shape before it gets here.
  if (err instanceof HostReconnectingError && !req.originalUrl.startsWith('/api/v1/')) {
    if (res.headersSent) { res.end(); return }
    markHandledFailure(res).status(503).json({ error: err.message, code: HOST_RECONNECTING })
    return
  }
  // The notes index is being built, or this server stops: a designed 503 under its own code.
  if (notReadyNow(err)) {
    if (res.headersSent) { res.end(); return }
    markHandledFailure(res).status(err.status).json(req.originalUrl.startsWith('/api/v1/')
      ? { error: { code: err.code, message: err.message } }
      : { error: err.message, code: err.code })
    return
  }
  // A refusal with its own status and code (a plugin's content rule, a state that refuses the
  // write): answered by them in the route's own error shape, whichever router it came through.
  if (sendCodedRefusal(req, res, err)) return
  const message = err.message || 'Internal server error'
  // An id lookup that names several tasks, or none, is the caller's to fix (src/lib/id-ref.ts).
  const status = (err as { status?: number }).status ?? idRefErrorStatus(message) ?? 500

  // Same normalization as the request logger, and for the same reason: this
  // log.error becomes a notification card, and the bridge fingerprints the
  // MESSAGE — so a raw originalUrl (query string, entity ids) mints a new card per
  // request for one broken route. The exception text stays in the meta (see
  // `detail` below), outside the bridge's dedup allowlist, so two different root
  // causes on one endpoint still fold into one card that shows the LATEST cause
  // (one condition = one row).
  //
  // 5xx only gets a key: a 4xx here (a route throwing a 400/404) is a client
  // problem, and there is no "this endpoint recovered" to signal.
  //
  // `status` is deliberately NOT in the meta any more. It IS in the bridge's dedup
  // allowlist, and a thrown 5xx is logged TWICE — here, and again by the request
  // logger when the response finishes. With `status` on only one of them the two
  // hashed differently and one broken route produced two cards side by side. The
  // message already states the status, so nothing is lost from the log file.
  //
  // Only a 5xx is logged at error (= becomes a card). A thrown 4xx used to take
  // the same level, which contradicted the request logger's rule for the same
  // status and minted the live feed's `POST /api/browser-logs → 400 ×11`: every
  // one was the body parser's `request aborted` (a client that hung up while the
  // event loop was stalled), a condition with nothing for the user to act on.
  // An aborted body goes further down to debug: the client is gone, and the
  // request logger never saw the request (the parser runs before it).
  //
  // The exception text rides as `detail`: `message` would overwrite the line's
  // own message in the log file (the writer spreads meta over it), and `error`
  // is in the bridge's dedup allowlist, which would split one broken endpoint
  // into a card per distinct exception text.
  const aborted = (err as { type?: string }).type === 'request.aborted'
  const meta = {
    reqId: req.reqId,
    detail: message,
    url: req.originalUrl,
    ...(aborted ? { type: 'request.aborted' } : {}),
    // A failed request is logged, never carded by itself (routes/route-error-log.ts).
    ...(status >= 500 ? { stack: err.stack, recoveryKey: routeRecoveryKey(req.method, req.originalUrl), skipNotify: true } : {}),
  }
  const line = routeLogMessage(req.method, req.originalUrl, status)
  // A task change whose sync push failed is already carded at the source, keyed
  // to its plugin (task-manager.ts, route-error-log.ts): this 500 is a handled
  // failure, logged at warn, never a `route:` card.
  const syncFailure = isTaskSyncError(err)
  if (syncFailure && !res.headersSent) markHandledFailure(res)
  if (status >= 500 && !syncFailure) log.web.error(line, meta)
  else if (aborted) log.web.debug(line, meta)
  else log.web.warn(line, syncFailure ? { reqId: meta.reqId, detail: meta.detail, url: meta.url, pluginId: err.pluginId } : meta)

  res.status(status).json({
    error: message,
    // A stack helps only for a server fault: a 4xx is the caller's to fix and says so in `error`.
    ...(status >= 500 && process.env.NODE_ENV !== 'production' && { details: err.stack }),
  })
}
