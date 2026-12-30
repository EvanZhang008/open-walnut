/**
 * The leader's half of "a session's own host is the witness of what it took".
 *
 * While the Mac has no way to take a phone message, the companion hands it to the machine the session
 * runs on and waits for nobody (core/leader/mac-heard.ts macCannotTake). A relay of the same message
 * may already have been on its way to the Mac: read off a socket once it wakes, or queued a moment
 * before it slept. So a relayed row that did not go out at once is asked about on that machine
 * before it is written: a message whose delivery marker is in the session's stream there went in
 * already, and is settled here as delivered instead of running twice.
 *
 * Only before this server's first write of the row (core/relay-fates.ts noteRelayedHandOut): after it, a
 * marker on the host can be this server's own, of a line no CLI ever took.
 *
 * A row sent moments ago is not asked about: the companion passes the Mac by only after it left a
 * ping unanswered, or had been away for longer than that.
 */
import { log } from '../logging/index.js'
import type { QueuedMessage } from '../core/session-queue-store.js'
import { relayedAtOf } from '../core/relay-fates.js'
import { MAC_PROBE_AFTER_MS } from '../core/leader/mac-heard.js'
import { getConnectedDaemonConnection } from './daemon-connection.js'

const ASK_TIMEOUT_MS = 10_000
/** How long after an unanswered question the rows are tried again, and how often before they go as any row does. */
export const ASK_AGAIN_MS = 5_000
const ASK_TRIES_MAX = 24

const unanswered = new Map<string, number>()

/** The rows among `rows` another road may have carried to the session's host already. */
export function mayBeOnHost(rows: readonly QueuedMessage[], now = Date.now()): QueuedMessage[] {
  return rows.filter((m) => {
    const at = relayedAtOf(m.id)
    return at !== undefined && now - at > MAC_PROBE_AFTER_MS
  })
}

/**
 * The ids of `rows` the session's host has already. Null: it did not say, and the rows wait and are
 * asked about again (ASK_AGAIN_MS), at most ASK_TRIES_MAX times.
 */
export async function takenOnHost(sessionId: string, host: string | null | undefined, rows: readonly QueuedMessage[]): Promise<string[] | null> {
  if (!host || host === '__local__') return []
  const ask = mayBeOnHost(rows)
  if (ask.length === 0) return []
  const conn = getConnectedDaemonConnection(host)
  if (conn && !conn.hasCapability('marker-find-v1')) return []
  try {
    const r = await conn?.send('markers.find', { sid: sessionId, ids: ask.map((m) => m.id) }, ASK_TIMEOUT_MS)
    if (r?.ok === true && Array.isArray(r.found)) {
      unanswered.delete(sessionId)
      const found = new Set(r.found as unknown[])
      const ids = ask.filter((m) => found.has(m.id)).map((m) => m.id)
      if (ids.length > 0) log.session.info('a relayed message is on the session\'s host already; not sent again', { sessionId, host, messageIds: ids })
      return ids
    }
  } catch (err) {
    log.session.info('could not ask the session\'s host about a relayed message', { sessionId, host, error: err instanceof Error ? err.message : String(err) })
  }
  const tries = (unanswered.get(sessionId) ?? 0) + 1
  unanswered.set(sessionId, tries)
  if (tries < ASK_TRIES_MAX) return null
  unanswered.delete(sessionId)
  log.session.warn('the session\'s host never said whether it has a relayed message; it goes as any message does', { sessionId, host, messageIds: ask.map((m) => m.id) })
  return []
}
