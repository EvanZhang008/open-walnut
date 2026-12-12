/**
 * Telling a session on a host this box leads the answer to its led ask (core/approvals/led-state.ts).
 *
 * This box runs no sessions and holds no session store of its own: a note for a session goes to the
 * host's Walnut server through the lead (`leader.deliver`, as the backup gateway delivers a peer's
 * text, backup-gateway.ts), at the lead's epoch. A host that no longer honours that epoch refuses
 * it (the Mac took the host back): nothing was delivered, the lead is dropped here as the gateway
 * drops it, and the caller gives the telling back so the Mac tells the session.
 *
 * One note, never two: the host does not tell a second note of the same answer apart from the
 * first (it writes what it is handed; the Mac's own send carries no id the host would know the
 * note by). So the telling is given back only when it is certain that nothing was written:
 * `not_delivered`. A send whose answer never came (a timeout, a link that broke meanwhile, a
 * failure the host did not name) is `unknown`: the note may be in the session, and the caller
 * keeps the telling, so the session hears the answer at most once.
 */
const DELIVER_TIMEOUT_MS = 15_000

/** What became of a note handed to a led session: see the header. */
export type LedDelivery = 'delivered' | 'not_delivered' | 'unknown'

/**
 * The host's refusals that say it wrote nothing: the lead is no longer honoured, or it has no such
 * running session, or it would not take the call (providers/offline-host-core.ts deliverFromLeader,
 * leader-core.ts fence), or its journal is full (`queue_full`, answered before anything is written).
 * Its `internal` ("delivery failed") is not one: the write was tried.
 */
const NOTHING_WRITTEN = new Set(['stale_epoch', 'not_leader', 'not_found', 'not_running', 'refused', 'bad_request', 'queue_full'])

/** Whether this box leads `host` (its bridge alias) right now, by its own view. */
export async function leadsHost(host: string): Promise<boolean> {
  const { getBackupLeader } = await import('./backup-leader.js')
  return !!(await getBackupLeader())?.leadFor(host)
}

/**
 * Hand `text` to the session `sessionId` on `host`, as it is. `delivered` only when the host's
 * Walnut server said it delivered it; `not_delivered` only when nothing was written for certain
 * (see the header). `messageId` names the note in the host's own record of what it delivered.
 */
export async function deliverToLedSession(host: string, sessionId: string, text: string, messageId: string): Promise<LedDelivery> {
  const { getBackupLeader } = await import('./backup-leader.js')
  const leader = await getBackupLeader()
  const lead = leader?.leadFor(host)
  if (!leader || !lead) return 'not_delivered'
  // A session its host judges takes its messages through that host, never leader.deliver behind it.
  const { directToDaemonAllowed } = await import('../session-channel/host-judged-direct.js')
  if (!(await directToDaemonAllowed(sessionId, 'leader.deliver'))) return 'not_delivered'
  const { bridgeRequest, BridgeOfflineError } = await import('../../web/ws/bridge-registry.js')
  try {
    const reply = await bridgeRequest(host, 'leader.deliver', {
      walnutId: lead.walnutId, epoch: lead.epoch, delivery: { kind: 'text', toSid: sessionId, text, messageId },
    }, DELIVER_TIMEOUT_MS)
    if (reply.ok === true) return 'delivered'
    const kind = String(reply.errorKind ?? '')
    if (kind === 'stale_epoch' || kind === 'not_leader') leader.lostHost(host, kind)
    return NOTHING_WRITTEN.has(kind) ? 'not_delivered' : 'unknown'
  } catch (err) {
    // No link to the host at all: the frame never left. Anything else (no answer in time, the link closed under it) may have been written.
    return err instanceof BridgeOfflineError ? 'not_delivered' : 'unknown'
  }
}
