/**
 * Per-HOST bookkeeping for the session health monitor's per-session daemon probes.
 *
 * A probe times out because the link to its host stalls (a tunnel dropping and
 * redialing, a host at load 60), not because of the one session it asked about:
 * every other session on that host times out the same way in the same second.
 * Logged per session, one flapping link wrote a warning per session per pull
 * (2026-11-29: 48 lines in ten minutes for one clouddev link, which raised the
 * log-spike alarm). So the monitor keeps one stall EPISODE per host:
 *
 *  - the first timeout of an episode warns (with the host), later ones are debug;
 *  - an answer from that host closes the episode with one info line that says how
 *    long it stalled and how many probes it cost;
 *  - while an episode is open, a caller that can skip work (the snapshot pull)
 *    sends that host one probe per tick instead of one per session.
 *
 * A host that stops answering and is never probed again leaves its episode open;
 * after EPISODE_QUIET_MS without a timeout the next one starts a new episode (and
 * warns again), so a stall days later is never hidden by an old one.
 */
import { log } from '../../logging/index.js'

/** A timeout this long after the episode's last one starts a new episode. */
export const EPISODE_QUIET_MS = 10 * 60 * 1000

interface Episode {
  since: number
  lastAt: number
  timeouts: number
  sessions: Set<string>
  probes: Set<string>
}

const episodes = new Map<string, Episode>()

function hostKey(host: string | null | undefined): string {
  return host || '__local__'
}

/** One probe to `host` outlived its ceiling. */
export function noteProbeTimeout(
  host: string | null | undefined,
  details: { sessionId: string; probe: string; timeoutMs: number; assumed: string },
  now = Date.now(),
): void {
  const key = hostKey(host)
  let ep = episodes.get(key)
  const fresh = !ep || now - ep.lastAt > EPISODE_QUIET_MS
  if (!ep || fresh) {
    ep = { since: now, lastAt: now, timeouts: 0, sessions: new Set(), probes: new Set() }
    episodes.set(key, ep)
  }
  ep.lastAt = now
  ep.timeouts++
  ep.sessions.add(details.sessionId)
  ep.probes.add(details.probe)
  if (fresh) {
    log.session.warn('health monitor: per-session probe timed out — assuming safe default', {
      host: key, ...details,
      note: 'probes to this host log at debug until it answers again',
    })
  } else {
    log.session.debug('health monitor: per-session probe timed out — assuming safe default', {
      host: key, ...details, episodeTimeouts: ep.timeouts,
    })
  }
}

/** A probe to `host` answered in time: its stall, if any, is over. */
export function noteProbeAnswered(host: string | null | undefined, now = Date.now()): void {
  const key = hostKey(host)
  const ep = episodes.get(key)
  if (!ep) return
  episodes.delete(key)
  log.session.info('health monitor: probes to a host answer again', {
    host: key, stalledMs: now - ep.since, timeouts: ep.timeouts,
    sessions: ep.sessions.size, probes: [...ep.probes],
  })
}

/** Whether `host` is in an open stall episode (its last probe timed out, none answered since). */
export function isHostProbeStalled(host: string | null | undefined, now = Date.now()): boolean {
  const ep = episodes.get(hostKey(host))
  return !!ep && now - ep.lastAt <= EPISODE_QUIET_MS
}

/** Tests only: forget every episode. */
export function resetHostProbeStalls(): void {
  episodes.clear()
}
