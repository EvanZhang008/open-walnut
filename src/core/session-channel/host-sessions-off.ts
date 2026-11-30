/**
 * Does a host's `host_runs_sessions_off` (host-api.ts HOST_SESSIONS_OFF), heard on the second ask
 * about one session (providers/host-handover.ts askHostOwns), say the host holds none of it? Not
 * always:
 *
 *   a plain daemon      the host's daemon says in its hello, on a live link, that it is a plain
 *                       daemon (not a host's one Walnut service): it runs no session side, nothing on
 *                       it judges a session, and the leader runs its sessions as it runs any plain
 *                       daemon's. Holds none (2026-11-30: a host rolled back to a plain daemon refused
 *                       every line of its sessions for good).
 *   a one-service host  its door is up before its session side starts (server.ts startHostSessions)
 *                       and after its stop drops it, so every start and restart answers off for a few
 *                       seconds while its runtime still runs the CLIs its rows say it judges. Taken
 *                       back then, the host comes back judging the CLI the leader adopted: two judges
 *                       of one CLI. Holds none only once off has lasted OFF_LASTS_MS for THAT session,
 *                       over OFF_LASTS_ASKS asks of it, with no answer of the host's session routes
 *                       between (any such answer, for any session, ends every window of the host:
 *                       hostSessionsAnswered, from leader-side.ts), and its runtime runs no CLI of
 *                       the session (the rule of host-handover.ts hostVerdict).
 *   anything else       no live link, or a hello that names a Walnut service this Walnut cannot place
 *                       yet (another Walnut's, or its own under a home leader.configure has not said):
 *                       read as a one-service host.
 *
 * Lines that wait on such a host past OFF_LASTS_MS (its CLI still runs there, or nobody can say)
 * are offered again on the send path's clock, and a Walnut Health item per session says so.
 */
import { healthConditions, hostLabel } from '../notifications/health-items.js'

/** How long a one-service host answers off for one session before it counts as having no session side. */
export const OFF_LASTS_MS = 60_000
/** Asks of that session that heard it over that time (several, never one long-held answer). */
export const OFF_LASTS_ASKS = 3
/** Off heard after this long without an ask is a new window, not the old one going on. */
export const OFF_WINDOW_STALE_MS = 15 * 60_000

/** `host\nsid` -> when its off answers began, the asks that heard it, and the last one. */
const heard = new Map<string, { host: string; sid: string; since: number; asks: number; last: number }>()
const keyOf = (host: string, sid: string): string => `${host}\n${sid}`

/** What the host's hello says: false a plain daemon, true or null (no live link, not placed) anything else. */
type ServesProbe = (host: string) => Promise<boolean | null>
const servesNow: ServesProbe = async (host) => (await import('../../providers/daemon-connection.js')).servesThisWalnutNow(host)
let probe: ServesProbe = servesNow

const waiting = healthConditions('host-sessions-off')
const raised = new Set<string>()
const healthKey = (host: string, sid: string): string => `host-sessions-off:${host}:${sid}`

function settle(key: string): void {
  const w = heard.get(key)
  heard.delete(key)
  if (!w) return
  const hk = healthKey(w.host, w.sid)
  if (raised.delete(hk)) void waiting.recover(hk)
}

/**
 * `host` answered off to an ask about `sid`: does that say it holds none of it?
 * `cliRuns` asks its runtime whether the session's CLI runs (host-handover.ts cliOnHost).
 */
export async function offHoldsNone(host: string, sid: string, cliRuns: () => Promise<boolean | null>, now: number = Date.now()): Promise<boolean> {
  const key = keyOf(host, sid)
  if ((await probe(host).catch(() => null)) === false) { settle(key); return true }
  const prev = heard.get(key)
  const w = prev && now - prev.last < OFF_WINDOW_STALE_MS ? prev : { host, sid, since: now, asks: 0, last: now }
  w.asks++
  w.last = now
  heard.set(key, w)
  if (now - w.since < OFF_LASTS_MS || w.asks < OFF_LASTS_ASKS) return false
  const runs = await cliRuns().catch(() => null)
  if (runs === false) { settle(key); return true }
  // It lasts, and its CLI runs there (or nobody says): its lines wait, and the user sees why.
  const hk = healthKey(host, sid)
  raised.add(hk)
  void waiting.raise(hk, async () => {
    const label = await hostLabel(host)
    const why = runs ? `its CLI still runs on ${label}` : `${label} does not say whether its CLI runs`
    return {
      kind: 'operation-error', severity: 'warning', category: 'Sessions', host, sessionId: sid,
      title: `Messages to a session on ${label} wait`,
      body: `${label} has run no Walnut session service for this session for over a minute, and ${why}, so Walnut does not run it here too: its messages wait and are offered again until ${label} answers.`,
      detail: `${host} answered that its session routes are not up for ${sid} since ${new Date(w.since).toISOString()} (${w.asks} asks); its runtime says the CLI runs: ${String(runs)}`,
      dedupKey: hk, recoveryKey: hk,
    }
  })
  return false
}

/** `host`'s session routes answered something other than off (a send, a call, an interrupt, a read): every off window of it is over. */
export function hostSessionsAnswered(host: string): void {
  for (const [key, w] of [...heard]) if (w.host === host) settle(key)
}

/** Tests only: what the host's hello says (null: no live link), and a clean slate. */
export function _setHostServesProbeForTesting(fn: ServesProbe | null): void {
  probe = fn ?? servesNow
}
export function _resetHostSessionsOffForTesting(): void {
  heard.clear()
  raised.clear()
  waiting.reset()
  probe = servesNow
}
