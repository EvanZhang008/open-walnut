/**
 * The one answer of a v1 route whose read of a session's transcript threw.
 *
 * Its host away now (hostAwayAnswer): `503 host_reconnecting` with words that name the machine,
 * which real use counts as unreachable and the request log warns of once an outage per caller and
 * path (middleware/away-repeat.ts). Anything else is the route's own failure: `own`, and the cause
 * goes to the log, for the answer does not carry it.
 *
 * 2026-12-26: a laptop asleep, an agent's script asked 59 older pages of one of its sessions in 41 s.
 * The route dropped the error and said only "could not be read right now", so each page was a warn
 * line of its own, nothing told the caller why, and the log-spike alarm rang.
 * Guard: tests/web/routes/v1-transcript-host-away.test.ts.
 */
import type { Response } from 'express'
import { log } from '../../logging/index.js'
import { HOST_RECONNECTING, hostAwayAnswer, type HostReconnectingError } from '../../core/hosts/remote-read-bound.js'

/** What these routes answer for a read that failed for itself (tests/web/host-away-503-ratchet.test.ts lists each). */
type OwnCode = 'page_unavailable' | 'transcript_unavailable' | 'unavailable'

/** A host away's own sentence ("Reconnecting to <host>"), with what that means for the reader. */
export function keptOnThatMachine(message: string): string {
  return `${message.replace(/\.$/, '')}: this part of the conversation is kept on that machine and can be read once it answers`
}

/** `err` as its session's host being away, in the host's name, or null for the read's own failure. */
export async function sessionHostAway(sessionId: string, err: unknown): Promise<HostReconnectingError | null> {
  const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
  const record = await getSessionByClaudeId(sessionId).catch(() => null)
  const away = await hostAwayAnswer(err, record?.host)
  // The answer names the machine alone; the raw cause (an ssh line, a closed link) is kept here.
  if (away) log.web.info('session transcript read: its host is away', { sessionId, host: away.host, error: err instanceof Error ? err.message : String(err) })
  return away
}

export async function sendSessionReadFailed(
  res: Response,
  sessionId: string,
  err: unknown,
  own: { code: OwnCode; message: string; level?: 'warn' | 'error' },
): Promise<void> {
  const away = await sessionHostAway(sessionId, err)
  if (away) {
    res.status(503).json({ error: { code: HOST_RECONNECTING, message: keptOnThatMachine(away.message) } })
    return
  }
  log.web[own.level ?? 'warn']('session transcript read failed', {
    sessionId, code: own.code, error: err instanceof Error ? err.message : String(err),
  })
  res.status(503).json({ error: { code: own.code, message: own.message } })
}
