/**
 * POST /api/notifications/:id/actions/:n: the person presses the `call` button at index n of a notification (an id, or
 * the dedupKey of a live entry). The server runs it from the record it holds (core/notifications/call-buttons.ts): written
 * here, its path on NOTIFICATION_CALL_PATHS, its args the record's own. The request supplies nothing but the caller's
 * `user_words` (an agent's proof that the person said so, which the target itself checks).
 */
import type { NextFunction, Request, Response } from 'express'
import type { NotificationCallPath } from '../../lib/notification-call-paths.js'
import { findNotificationByIdOrKey } from '../../core/notifications/store.js'
import { callButtonOf } from '../../core/notifications/call-buttons.js'
import { answerSendLedgerReset, type ResetAnswer } from './send-ledger-reset.js'

/** What each allowed path runs: typed over the allowlist, so a path added there needs its handler here. */
const HANDLERS: Record<NotificationCallPath, (req: Request, args: Record<string, unknown>) => Promise<ResetAnswer>> = {
  '/api/plugin-runtime/send-ledger/reset': (req, args) => answerSendLedgerReset(req, args),
}

const REFUSALS = {
  no_notification: [404, 'No such notification'],
  no_such_button: [404, 'This notification has no such button'],
  not_a_call_button: [400, 'This button does not call Walnut'],
  not_written_here: [403, 'This notification did not come from this Walnut, so its button is not run'],
  path_not_allowed: [403, 'This button names something Walnut does not run from a notification'],
  expired: [409, 'This button is out of date'],
} as const

export async function runNotificationCallAction(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const record = await findNotificationByIdOrKey(String(req.params.id ?? ''))
    const call = callButtonOf(record ?? undefined, Number(req.params.n))
    if ('refusal' in call) {
      const [status, error] = REFUSALS[call.refusal]
      res.status(status).json({ error, code: call.refusal })
      return
    }
    const words = (req.body as { user_words?: unknown } | undefined)?.user_words
    const answer = await HANDLERS[call.path](req, { ...call.args, ...(typeof words === 'string' ? { user_words: words } : {}) })
    res.status(answer.status).json(answer.json)
  } catch (err) {
    next(err)
  }
}
