/**
 * Which of a leader's links a relayed `walnut` call rides, judged by what each link said lately.
 * Imported by daemon-standalone.ts (the process manager) and gateway-identity-core.ts; pure, every
 * fact comes in as an argument.
 *
 * A leader's server can hold several links to this host at once: its main link, its bulk channel,
 * and after a sleep a new link beside the one it had before, which the host's sshd keeps open with
 * nobody behind it for minutes. 2026-12-17 03:09Z: the Mac took the lead back over its old link,
 * a task_send went out on that link, which then said nothing more; a new link of the same server
 * run came up 3 s later and was never used, so the caller heard hub_timeout while the Mac ran the
 * call 8.6 s after and its answer was lost on the old link.
 *
 *   linkTier                the tiers pickTrustedClient sorts the leader's links by (fresh: heard
 *                           within a beat and a bit; suspect: past that; quiet: three beats silent);
 *                           the gateway's pick reads them too: a fresh send passes over a suspect
 *                           link for a fresh link of the same server run (gateway-identity-core.ts)
 *   relayMovesOffSilentLink a relay in flight on a link that has said nothing since it went goes
 *                           again on a link of the same run that has (the leader runs a relay it is
 *                           sent twice once, by daemon instance and relay id, on any of its links:
 *                           core/peers/gateway-answer.ts serveRelayedCall)
 *
 * "Said nothing since it went" is the rule a read already follows when its leader goes silent
 * under it (gateway-core.ts heardSince, passesSilentLeader): one rule for both.
 */
import { heardSince, passesSilentLeader } from './gateway-core.js'

export type LinkTier = 'fresh' | 'suspect' | 'quiet'

/**
 * A link's tier by when it was last heard. One that was never heard counts as heard now (a link that
 * just opened). The keepalive pings every link once a beat and a live server answers at once, so a
 * link silent past `freshMs` missed a beat it should have answered.
 */
export function linkTier(lastHeardAt: number | undefined, now: number, freshMs: number, quietMs: number): LinkTier {
  const silentMs = now - (typeof lastHeardAt === 'number' ? lastHeardAt : now)
  if (silentMs > quietMs) return 'quiet'
  return silentMs <= freshMs ? 'fresh' : 'suspect'
}

/**
 * Where a relay in flight goes again now, or null. Cheap first: it went on a link that has said
 * nothing since (passesSilentLeader) and has time left for an attempt; only then is `next` asked
 * (relayResendTarget, the same server run for a write), which goes when it is another link and was
 * heard since the relay went.
 */
export function relayMovesOffSilentLink<S>(
  o: { sentOn: S; sentAt: number | undefined; sentOnHeardAt: number | undefined; leftMs: number; minMs: number },
  next: () => { link: S; heardAt: number | undefined } | null,
): S | null {
  if (o.sentAt === undefined || o.leftMs < o.minMs || !passesSilentLeader(o.sentAt, o.sentOnHeardAt)) return null
  const n = next()
  return n && n.link !== o.sentOn && heardSince(n.heardAt, o.sentAt) ? n.link : null
}
