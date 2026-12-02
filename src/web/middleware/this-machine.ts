/**
 * Who a request comes from, for a key that only this machine may press: a caller on this machine (the person or a
 * session it runs), or the person alone. Read from the request's headers and socket only (request-origin.ts), so the
 * server's routes (expose.ts re-exports these) and the handed-over standby's bare listener (handed-over.ts) use one rule.
 */
import type { IncomingHttpHeaders } from 'node:http'
import { isFollower } from '../../core/server-role.js'
import { isLocalOrigin } from '../../lib/caller-origin.js'
import { requestOrigin } from './request-origin.js'

interface CallerLike {
  socket?: { remoteAddress?: string; localPort?: number }
  headers: IncomingHttpHeaders
}

/**
 * A caller on this machine, the person or a session it runs: for a button that changes no setting and grants nothing,
 * only redoes what the person chose (a Retry). A paired device, a session on another host and a replica stay out.
 */
export function isOnThisMachine(req: CallerLike): boolean {
  if (isFollower()) return false
  return isLocalOrigin(requestOrigin(req))
}

/** The person at this machine, not a paired device and not a session acting for one. */
export function isPersonAtThisMachine(req: CallerLike): boolean {
  return !req.headers['x-walnut-caller-sid'] && isOnThisMachine(req)
}
