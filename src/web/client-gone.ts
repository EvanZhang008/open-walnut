/**
 * End the answer of a request whose client went away before it (a live draft the page dropped, a tab
 * closed on a slow summary). Nobody reads it; it says the handler is over.
 *
 * A handler that only returned left its write's op id running for good (middleware/op-id.ts), so the
 * next stop waited its full second for it, sent the new server no `released`, and wrote it down as cut
 * by the restart: 31 of the 32 writes "cut" on 2026-12-22 and 23 were live drafts dropped minutes to
 * hours before. Guard: tests/web/middleware/op-id-client-gone.test.ts.
 */
import type { Response } from 'express'

/**
 * The status of an answer nobody waited for: never kept under the op id, so a resend of it runs. Set also
 * after the headers went out (a spoken answer cut short), where only the op id's record reads it.
 */
export const CLIENT_GONE_STATUS = 499

export function endForGoneClient(res: Response): void {
  if (res.writableEnded) return
  res.statusCode = CLIENT_GONE_STATUS
  res.end()
}
