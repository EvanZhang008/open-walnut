/**
 * What a host replica's lease counts from (plugins/backend-handover-gate.ts has the leader's side of the
 * rule; replica/plugin-backends.ts runs this side): the leader's reach as the daemon's follower view
 * reports it (`primaryConnected`, `primaryHeardAgoMs`), never this server's own link to that daemon,
 * which stays up while the daemon's tunnel to the leader is cut. And a count of the views that arrived
 * while the leader was heard, so a plugin the lease stopped starts again only from the leader's own
 * current spec, never from the one the daemon cached before the link broke.
 */
import type { FollowerLink } from '../core/link/follower-link.js'
import { leaderHeard } from './presence.js'

export interface LeaderLease {
  /** The leader was heard lately. */
  heard(): boolean
  /**
   * The wall time (ms) the leader last spoke, as the daemon's view says it (the view's time minus how long ago it heard the
   * leader), or null with no usable view. The lease counts from it: a silent cut (no close sent) leaves the daemon
   * calling its tunnel connected until the quiet window ends, and the look that found it so is not when the leader spoke;
   * and a server that starts while the leader is away counts from it, not from its own start. A daemon that has not heard
   * the leader since it started itself (a machine restart) says nothing: its age counts from its own start.
   */
  heardAt(): number | null
  /** How many views were taken while the leader was heard, ever. */
  viewSeq(): number
  stop(): void
}

export function createLeaderLease(link: Pick<FollowerLink, 'view' | 'on'>, now: () => number = Date.now): LeaderLease {
  let seq = 0
  const heard = () => leaderHeard({ view: link.view(), now: now() })
  const off = link.on('view', () => { if (heard()) seq += 1 })
  const heardAt = (): number | null => {
    const view = link.view()
    const v = view?.view
    return view && v && typeof v.primaryHeardAgoMs === 'number' && v.heardSinceBoot !== false ? view.at - v.primaryHeardAgoMs : null
  }
  return { heard, heardAt, viewSeq: () => seq, stop: () => { if (typeof off === 'function') off() } }
}
