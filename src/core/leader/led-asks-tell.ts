/**
 * Telling a session on a host this box leads the answer to its led ask (core/approvals/led-state.ts).
 *
 * This box runs no sessions and holds no session store of its own: a note for a session goes to the
 * host's Walnut server through the lead (`leader.deliver`, as the backup gateway delivers a peer's
 * text, backup-gateway.ts), at the lead's epoch. A host that no longer honours that epoch refuses
 * it (the Mac took the host back): nothing was delivered, the lead is dropped here as the gateway
 * drops it, and the caller gives the telling back so the Mac tells the session.
 */
const DELIVER_TIMEOUT_MS = 15_000

/** Whether this box leads `host` (its bridge alias) right now, by its own view. */
export async function leadsHost(host: string): Promise<boolean> {
  const { getBackupLeader } = await import('./backup-leader.js')
  return !!(await getBackupLeader())?.leadFor(host)
}

/**
 * Hand `text` to the session `sessionId` on `host`, as it is. True only when the host's Walnut
 * server said it delivered it. `messageId` names the note, so a resend is written once.
 */
export async function deliverToLedSession(host: string, sessionId: string, text: string, messageId: string): Promise<boolean> {
  const { getBackupLeader } = await import('./backup-leader.js')
  const leader = await getBackupLeader()
  const lead = leader?.leadFor(host)
  if (!leader || !lead) return false
  // A session its host judges takes its messages through that host, never leader.deliver behind it.
  const { directToDaemonAllowed } = await import('../session-channel/host-judged-direct.js')
  if (!(await directToDaemonAllowed(sessionId, 'leader.deliver'))) return false
  const { bridgeRequest } = await import('../../web/ws/bridge-registry.js')
  try {
    const reply = await bridgeRequest(host, 'leader.deliver', {
      walnutId: lead.walnutId, epoch: lead.epoch, delivery: { kind: 'text', toSid: sessionId, text, messageId },
    }, DELIVER_TIMEOUT_MS)
    if (reply.ok === true) return true
    const kind = String(reply.errorKind ?? '')
    if (kind === 'stale_epoch' || kind === 'not_leader') leader.lostHost(host, kind)
    return false
  } catch {
    return false
  }
}
