/**
 * Ends when the caller stops waiting (the response closed before it was sent), so a call that
 * waits for a place on a host never takes it and runs later for nobody.
 */
import type { Response } from 'express'

export function callerGone(res: Response): AbortSignal {
  const gone = new AbortController()
  res.on('close', () => { if (!res.writableFinished) gone.abort() })
  return gone.signal
}
