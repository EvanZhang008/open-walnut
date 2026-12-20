/**
 * Puts each `/api/` request in the scope of the app it came from (`x-walnut-client`, or the iPhone
 * app's user agent), so a person's send says which app it came from (core/sessions/sent-from.ts).
 */
import type { RequestHandler } from 'express'
import { sendClientOf, withSendClient } from '../../core/sessions/sent-from.js'
import type { RequestLike } from './local-trust.js'
import { requestOrigin } from './request-origin.js'
import { isLocalOrigin } from '../../lib/caller-origin.js'
import { isFollower } from '../../core/server-role.js'

/**
 * A request this leader's own machine made (loopback, no tunnel, no proxy): where the Mac app's native
 * calls come from, with the same agent string as the iPhone app's (local-person-proof.ts). A replica
 * runs on no one's Mac.
 */
export function ownLoopback(req: RequestLike): boolean {
  // The caller-origin rule (local-guard-origin-ratchet): a loopback self-call made for someone off this Mac is not it.
  return !isFollower() && isLocalOrigin(requestOrigin(req))
}

export const sendClientMiddleware: RequestHandler = (req, res, next) => {
  // An event stream stays open for the page's life and sends nobody's words.
  const client = String(req.headers.accept ?? '').includes('text/event-stream') ? undefined : sendClientOf(req.headers, undefined, { loopback: ownLoopback(req) })
  if (!client) { next(); return }
  // Only while the request is open: work it leaves armed (a timer) is not the request's.
  let open = true
  const end = () => { open = false }
  res.once('finish', end)
  res.once('close', end)
  withSendClient(client, () => next(), () => open)
}
