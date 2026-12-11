/**
 * One updater per Walnut server, whichever of its host names asks.
 *
 * Two host names can reach one Walnut server (an SSH row and the row the same machine joined the
 * host network as: sameDaemonHosts). Each name's connection decides that server's update on its own
 * path, and each kept its own clocks: the busy clock (daemon-busy-retry.ts) and the overdue clock
 * (daemon-update-behind.ts) went by the host name. 2026-12-10, 20:30Z to 02:22Z: the server refused
 * every plain swap as busy, and its two names took turns at it (18 tries over SSH, 15 over the host
 * network, about one every 10 minutes): each name's busy clock grew on its own refusals only, so the
 * server was asked twice as often as one updater asks, and each refused try also held the other name
 * for its settle window ("its update there was just refused"), a second reason said for the same wait.
 *
 * So every clock of an update goes by the server, not the name: `updateServerName` is the first of
 * its names in sort order, the same answer from either side. The names are read with no I/O: the links
 * up on the same process now (DaemonConnection.daemonNamesKnownNow) and the snapshot of the aliases
 * recorded as one machine (daemon-twins.ts daemonTwinsOfNow), so the answer holds while one link is
 * down. A refusal for busy noted by one name holds every name on the one busy clock, and the claim of
 * that try is freed at once (daemon-update-claim.ts 'busy'): the other name waits for the server, with
 * the server's reason, never for the other name. Only a try really under way holds the other name.
 *
 * `noteUpdateLate`: an update still put off once the host has been behind for UPDATE_LATE_MS says so
 * in one warn line, at most every UPDATE_LATE_EVERY_MS per server: why now, since when, and when the
 * overdue path goes over the work (or that a walnut file build alone is never forced).
 * Guard: tests/providers/daemon-update-one-server.test.ts.
 */
import { daemonTwinsOfNow, LOCAL_HOST_ALIAS } from '../core/hosts/daemon-twins.js'
import { log } from '../logging/index.js'
import { DAEMON_UPDATE_BEHIND_MAX_MS } from './daemon-update-behind.js'

/**
 * The one name the update clocks of `host`'s Walnut server go by: the first in sort order of `host`,
 * the other names whose links are up on the same process (`live`) and the names recorded as the same
 * machine. This Mac's own key is left out: its server is updated by local-daemon.ts on its own clocks.
 */
export function updateServerName(host: string, live: readonly string[] = []): string {
  return updateServerNames(host, live)[0]
}

/**
 * Every name of `host`'s Walnut server, its one name (updateServerName) first, then the others in sort
 * order. The clocks read the others' rows too (acp-upgrade-hold.ts carryHoldClock): a clock kept under
 * another name while the names were not all known (a leader just started and the twins not read yet,
 * one link down) goes on under the one name, so the answer may change without a clock starting over.
 */
export function updateServerNames(host: string, live: readonly string[] = []): string[] {
  if (host === LOCAL_HOST_ALIAS) return [host]
  const names = new Set([host])
  for (const name of [...live, ...daemonTwinsOfNow(host)]) if (name !== LOCAL_HOST_ALIAS) names.add(name)
  return [...names].sort()
}


/** Behind this long, a postponement is late: said at warn (noteUpdateLate). */
export const UPDATE_LATE_MS = 60 * 60_000
/** A late update is said again at most this often per server, whatever its reasons in between. */
export const UPDATE_LATE_EVERY_MS = 30 * 60_000

const lateSaid = new Map<string, number>()

export interface LateUpdate {
  /** The host name whose path put it off now. */
  host: string
  /** How long the host has been behind (daemon-update-behind.ts behindMs); 0 when it is not. */
  behindMs: number
  /** Another daemon version is due (the overdue path can go over the work), not a walnut file build alone. */
  forces: boolean
  /** Overdue now: the update already goes over the work (a postponement then is a hold of its own). */
  overdue: boolean
  /** Why this try was put off, as its postpone line says it. */
  reason: string
  expected: string
  running: string
}

/** One warn line for an update put off past UPDATE_LATE_MS, at most every UPDATE_LATE_EVERY_MS per server. True when said. */
export function noteUpdateLate(server: string, u: LateUpdate, now: number = Date.now()): boolean {
  if (u.behindMs < UPDATE_LATE_MS) {
    lateSaid.delete(server)
    return false
  }
  const last = lateSaid.get(server)
  if (last !== undefined && now - last < UPDATE_LATE_EVERY_MS) return false
  lateSaid.set(server, now)
  const goesOver = u.overdue ? 'now: it is overdue and goes over the work that held it'
    : u.forces ? `at ${new Date(now + Math.max(0, DAEMON_UPDATE_BEHIND_MAX_MS - u.behindMs)).toISOString()}, when it is ${Math.round(DAEMON_UPDATE_BEHIND_MAX_MS / 3_600_000)} h behind`
      : 'never by itself: a walnut file build alone is not forced; it goes once the host is free, or when asked (host_daemon_update)'
  log.session.warn('DaemonConnection: a host\'s Walnut server update is late', {
    server, host: u.host, behindMin: Math.round(u.behindMs / 60_000), heldBy: u.reason.slice(0, 300), goesOver,
    expected: u.expected, running: u.running || '(missing)',
  })
  return true
}

/** Tests only. */
export function resetUpdateLateForTest(): void {
  lateSaid.clear()
}
