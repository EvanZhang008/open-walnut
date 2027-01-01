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
 * ping unanswered, or had been away for longer than that. Nor is a phone message to a session of this
 * machine: the companion hands those to other machines alone.
 *
 * A send a host held while nobody led, and offered to the companion with no clear answer, comes here the
 * same way (relay-fates.ts asOffered), whatever machine its target runs on.
 */
import { log } from '../logging/index.js'
import type { QueuedMessage } from '../core/session-queue-store.js'
import { relayedAtOf, waitedForAnotherRoad, wasOffered } from '../core/relay-fates.js'
import { DoorOnlyHostError } from '../core/hosts/host-transports.js'
import { linkWithin } from '../core/hosts/link-within.js'
import { getConnectedDaemonConnection } from './daemon-connection.js'
import { linkFailureKind } from './link-failure.js'

const ASK_TIMEOUT_MS = 10_000
/** How long after an unanswered question the rows are tried again, and how often before they go as any row does. */
export const ASK_AGAIN_MS = 5_000
const ASK_TRIES_MAX = 24
/** How long one look waits for a dial; the dial goes on in the pool, and the next look finds its link. */
const LINK_LOOK_MS = 1_000

const unanswered = new Map<string, number>()

const keyOf = (host: string | null | undefined): string => (!host || host === '__local__' ? '__local__' : host)

/**
 * The link to ask over, dialled when it is not up. `away`: there is none now and one may come. `none`: none will that
 * could be asked (a host reached through its door alone, switched off, or known no more), and the rows go as any do.
 */
async function askLink(key: string): Promise<NonNullable<ReturnType<typeof getConnectedDaemonConnection>> | 'away' | 'none'> {
  const up = getConnectedDaemonConnection(key)
  if (up) return up
  try { return await linkWithin(key, LINK_LOOK_MS) } catch (err) {
    return linkFailureKind(err) !== null && !(err instanceof DoorOnlyHostError) ? 'away' : 'none'
  }
}

const askingAgain = new Set<string>()
/**
 * The rows of a session whose host did not say go out again later: once its link is up, when it was away. Until then
 * none is taken only to be put back. One wait a session; it ends too when no row waits any more.
 */
export function askAgainLater(sessionId: string, host: string | null | undefined, rowsWait: () => Promise<boolean>, deliver: () => void): void {
  if (askingAgain.has(sessionId)) return
  askingAgain.add(sessionId)
  const later = (): void => { setTimeout(() => { void look() }, ASK_AGAIN_MS).unref?.() }
  const look = async (): Promise<void> => {
    if (await rowsWait().catch(() => false) && await askLink(keyOf(host)) === 'away') return later()
    askingAgain.delete(sessionId)
    deliver()
  }
  later()
}

/** The rows among `rows` another road may have carried to the session's host already. */
export function mayBeOnHost(rows: readonly QueuedMessage[], now = Date.now()): QueuedMessage[] {
  return rows.filter((m) => {
    const at = relayedAtOf(m.id)
    return at !== undefined && waitedForAnotherRoad(at, now)
  })
}

/**
 * The ids of `rows` the session's host has already. Null: it did not say, and the rows wait and are
 * asked about again (askAgainLater), at most ASK_TRIES_MAX times. With no link to it nothing was asked, which is no
 * try: they wait for the link. Each is a line of its own (relay-fates.ts goesAlone), so one that goes after the last
 * try is still known to its host by its uuid.
 */
export async function takenOnHost(sessionId: string, host: string | null | undefined, rows: readonly QueuedMessage[]): Promise<string[] | null> {
  const key = keyOf(host)
  const here = key === '__local__'
  const ask = mayBeOnHost(rows).filter((m) => !here || wasOffered(m.id))
  if (ask.length === 0) return []
  const link = await askLink(key)
  if (link === 'away') return null
  const conn = link === 'none' ? null : link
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
