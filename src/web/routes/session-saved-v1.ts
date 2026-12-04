/**
 * /api/v1 saved messages (Save for later): words a person put aside in a session's composer,
 * sent only when the person sends them (core/sessions/saved-messages.ts). Additive to the
 * frozen contract (docs/reference/api-v1.md).
 *
 *   GET    /sessions/:id/saved                         → { items }
 *   POST   /sessions/:id/saved { text, images?, clientId? } → { item }        (clientId: a retry answers the same item)
 *   PATCH  /sessions/:id/saved/:savedId { text, version }   → { item } | 409 changed / sending / gone
 *   DELETE /sessions/:id/saved/:savedId?token=          → { item }   (token: its send was accepted)
 *   POST   /sessions/:id/saved/:savedId/restore         → { item }   (Undo of a delete, within a minute)
 *   POST   /sessions/:id/saved/:savedId/claim { version, token, messageId? } → { item } | 409 (held for one send)
 *   POST   /sessions/:id/saved/:savedId/release { token }        → { item } (its send was refused)
 *
 * A refusal is 409 { error: { code: changed | sending | gone | full }, item? } with the item as it is
 * now, so the client shows the newer version instead of sending the old one. On a replica each call
 * relays to the leader, which owns the store (session-controls.ts 'saved.*').
 */

import { Router, type Request, type Response, type NextFunction } from 'express'
import { isFollower } from '../../core/server-role.js'
import { driveControlRelay, sendRelayReplyError, sendV1Error as sendError } from './v1-control-relay.js'
import { logRouteError } from './route-error-log.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { runSavedAction, SavedMessageInputError, type SavedAction } from '../../core/sessions/saved-messages.js'

export const sessionSavedV1Router = Router()

const SID_RE = /^[A-Za-z0-9_-]{1,128}$/


async function answer(req: Request, res: Response, next: NextFunction, action: SavedAction, params: Record<string, unknown>, okStatus = 200): Promise<void> {
  try {
    const sessionId = String(req.params.id ?? '')
    if (!SID_RE.test(sessionId)) { sendError(res, 400, 'bad_request', 'Invalid session id'); return }
    const p = { ...params, ...(req.params.savedId ? { savedId: String(req.params.savedId) } : {}) }
    let out: Record<string, unknown>
    if (isFollower()) {
      // The leader owns the store: its answer, refusals included, is ours (driveControlRelay answers a failed link).
      const reply = await driveControlRelay(res, action, sessionId, p)
      if (!reply) return
      if (reply.ok !== true || !reply.result || typeof reply.result !== 'object') { sendRelayReplyError(res, reply); return }
      out = reply.result as Record<string, unknown>
    } else out = await runSavedAction(action, sessionId, p)
    const refused = out.refused as { code: string; message: string } | undefined
    if (refused) {
      const status = refused.code === 'invalid' ? 400 : 409
      sendError(res, status, refused.code, refused.message, out.item ? { item: out.item } : undefined)
      return
    }
    res.status(okStatus).json(out)
  } catch (err) {
    if (err instanceof SavedMessageInputError) { sendError(res, 400, 'bad_request', err.message); return }
    next(err)
  }
}

const body = (req: Request): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {})

sessionSavedV1Router.get('/sessions/:id/saved', (req, res, next) => answer(req, res, next, 'saved', {}))
sessionSavedV1Router.post('/sessions/:id/saved', (req, res, next) => {
  const b = body(req)
  return answer(req, res, next, 'saved.add', { text: b.text, images: b.images, clientId: b.clientId }, 201)
})
sessionSavedV1Router.patch('/sessions/:id/saved/:savedId', (req, res, next) => {
  const b = body(req)
  return answer(req, res, next, 'saved.edit', { text: b.text, version: b.version })
})
sessionSavedV1Router.delete('/sessions/:id/saved/:savedId', (req, res, next) =>
  answer(req, res, next, 'saved.delete', typeof req.query.token === 'string' ? { token: req.query.token } : {}))
sessionSavedV1Router.post('/sessions/:id/saved/:savedId/restore', (req, res, next) => answer(req, res, next, 'saved.restore', {}))
sessionSavedV1Router.post('/sessions/:id/saved/:savedId/claim', (req, res, next) => {
  const b = body(req)
  return answer(req, res, next, 'saved.claim', { version: b.version, token: b.token, ...(b.messageId !== undefined ? { messageId: b.messageId } : {}) })
})
sessionSavedV1Router.post('/sessions/:id/saved/:savedId/release', (req, res, next) =>
  answer(req, res, next, 'saved.release', { token: body(req).token }))

sessionSavedV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A replica's needs_leader or a host link that failed: the app's error handler answers it 503.
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 saved messages route error', res)
  if (res.headersSent) { res.end(); return }
  sendError(res, 500, 'internal', 'Internal server error')
})
