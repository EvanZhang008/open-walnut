/**
 * The one place a host link's loss is counted for the health monitor's "Host link keeps
 * dropping" alarm (`host.link.lost`, core/health-monitor/alarms.ts).
 *
 * The alarm is for losses nobody planned. A loss is logged either way, and left out of the count
 * (with why) when it was planned:
 *   - 'server-stopping': this server closed it on its own way out. A deploy or an update stops
 *     the server, and on the Mac the server's in-process daemon holds the host network
 *     (walnut-net), so every host it reaches goes down with it. Counting these would make a
 *     healthy host read as broken after a few deploys.
 *   - 'after-signal': the link had not answered since this Mac woke or its network changed (the
 *     recheck after a signal found it gone). The cause is the Mac's sleep or network loss, not the
 *     host. Counted once for the machine instead, under `host.links_cut`
 *     (core/hosts/links-cut-count.ts), so repeated sleeps can still raise an alarm.
 *   - 'ending': this Walnut is stopping or deleting that machine itself (a pod put to sleep or closed,
 *     core/hosts/planned-link-end.ts), and the link goes down with it.
 *   - the daemon was replaced: an update swaps the daemon process, and it can be started under
 *     another name of the same host (its SSH name). A loss while any name of the daemon holds an update claim
 *     (daemon-update-claim.ts) is held, not counted ('held-for-update'), and judged when the link is
 *     back (judgeHeldLoss): a new daemon process there was the update's swap; the same one means the
 *     update did not swap it (a cut upload, a refused try), and the loss counts then. A claim alone
 *     says too little: it covers the whole upload, and a link cut during it is a real fault.
 */
import { count } from '../core/observability/metrics.js'
import { isServerStopping } from '../core/server-stopping.js'
import { LINKS_CUT_METRIC, ONE_CUT_MS, noteLinksCut } from '../core/hosts/links-cut-count.js'
import { noteLinkLost } from '../core/hosts/links-lost-together.js'
import { linkEndPlanned } from '../core/hosts/planned-link-end.js'
import { log } from '../logging/index.js'
import { hostWokeWithin } from './daemon-reconnect-cause.js'

export const LINK_LOST_METRIC = 'host.link.lost'
/** The warn of a loss held for an update that was not the update's. */
export const LOST_IN_UPDATE_LOG_LINE = 'host link lost during an update that did not replace its Walnut server'

/** The close of a link this server holds: at warn exactly when its loss is counted here (daemon-connection.ts). */
export const LINK_CLOSED_LOG_LINE = 'DaemonConnection: WebSocket closed'

/** Many hosts' links lost at once: one cut of what they share (core/hosts/links-lost-together.ts). */
export const LOST_TOGETHER_LOG_LINE = 'host links lost together'

export type LinkLossNotCounted = 'server-stopping' | 'ending' | 'after-signal' | 'held-for-update'

/** What the link knew when it was lost. */
export interface LinkLossFacts {
  /** The name whose update of this link's daemon is under way or just went through, or null. */
  updatedBy?: string | null
  /** The link had not answered since this Mac's latest wake or network change. */
  afterSignal?: boolean
}

/** A loss held during a daemon update until its link is back. */
export interface HeldLinkLoss {
  /** The name whose update claim was held at the loss. */
  by: string
  /** The daemon process the link was up on when it was lost (null: unknown, so it counts). */
  instance: string | null
}

/** Why a loss is not counted now, or null when it was counted. 'held-for-update': judgeHeldLoss decides later. */
export function countLinkLost(host: string, facts: LinkLossFacts = {}): LinkLossNotCounted | null {
  if (isServerStopping()) return 'server-stopping'
  if (linkEndPlanned(host)) return 'ending'
  if (facts.afterSignal) {
    // Not this host's fault, and still told when it goes on and on (alarms host.asleep, host.network_flaps).
    void noteLinksCut(hostWokeWithin(ONE_CUT_MS)).catch((err) => log.session.warn('links cut count failed', { error: err instanceof Error ? err.message : String(err) }))
    return 'after-signal'
  }
  if (facts.updatedBy) return 'held-for-update'
  count(LINK_LOST_METRIC, 1, { host })
  // Not from judgeHeldLoss: it hears of a loss when the link is back, which says nothing of what went down together.
  const together = noteLinkLost(host)
  if (together !== null) {
    count(LINKS_CUT_METRIC, 1, { cause: 'together' })
    log.session.warn(LOST_TOGETHER_LOG_LINE, { hosts: together, lastHost: host })
  }
  return null
}

/**
 * The link of a held loss is back on daemon process `now` (null: it never came back, judged at its
 * next loss or when its connection is let go): true when a new process serves it (the update's
 * swap, not counted), false when it is a real loss, counted unless this server is stopping (a
 * stop lets every connection go, and the next server starts fresh).
 */
export function judgeHeldLoss(host: string, held: HeldLinkLoss, now: string | null): boolean {
  if (held.instance !== null && now !== null && held.instance !== now) return true
  if (!isServerStopping() && !linkEndPlanned(host)) {
    count(LINK_LOST_METRIC, 1, { host })
    // The close itself was logged at info, as the update's: this is where a real loss warns.
    log.session.warn(LOST_IN_UPDATE_LOG_LINE, { host, updatedBy: held.by })
  }
  return false
}
