/**
 * Puts each `/api/` request in the scope of the app it came from (`x-walnut-client`, or the iPhone
 * app's user agent), so a person's send says which app it came from (core/sessions/sent-from.ts).
 */
import type { RequestHandler } from 'express'
import { sendClientOf, withSendClient } from '../../core/sessions/sent-from.js'

export const sendClientMiddleware: RequestHandler = (req, res, next) => {
  // An event stream stays open for the page's life and sends nobody's words.
  const client = String(req.headers.accept ?? '').includes('text/event-stream') ? undefined : sendClientOf(req.headers)
  if (!client) { next(); return }
  // Only while the request is open: work it leaves armed (a timer) is not the request's.
  let open = true
  const end = () => { open = false }
  res.once('finish', end)
  res.once('close', end)
  withSendClient(client, () => next(), () => open)
}
