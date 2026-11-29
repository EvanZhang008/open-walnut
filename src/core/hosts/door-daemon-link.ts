/**
 * The leader's half of daemon commands over a host's door (session-channel/door-daemon.ts holds the
 * wire, the one allowlist and the host's half). A host that dialed this leader's door and has no
 * daemon link up gets a DoorDaemonLink: its `send` carries an allowlisted command over the socket the
 * host dialed (host-door.ts dialedHostCall, looked up again at every send: a host that dialed again
 * is reached on its new socket) to `/host-api/daemon/<command>`. It reports the capabilities and the
 * task directory root the host's daemon told (the host's `/host-api/daemon/capabilities` answer), so
 * a caller's `hasCapability` and keep's pointer read work as on a daemon link.
 *
 * Who uses it: the features that are one daemon command each, through their usual entry, after their
 * own gate (the user's grant, the host's hard stop, the caps): host_exec and its reads, stops and list
 * (host-exec.ts dial), host_http and host_mcp (the same dial), and the facts probe
 * (transfer/daemon-transfer-client.ts, for `host.facts`). Every other feature keeps `link(host)`.
 *
 * The door is used only when all hold: the experiment `door_daemon_calls` is on here (asked again
 * at every send; each call says so to the host, whose service follows that word when it has no config
 * copy of its own, as the old machine's service after a switch has none), the host is one Walnut may
 * reach (link.ts dialRefusal: not removed, not turned off, not a found host waiting for the yes), no
 * daemon link to it is up, a door socket of it is linked, this machine may act and holds the write
 * permission (its standing, which every call carries), and the host's service answers the
 * capabilities call. Every host that runs sessions dials its leader's door, so a leader that just
 * restarted, or a daemon link that is reconnecting, meets the door first.
 *
 * The door is an added way, so wherever it cannot be used the answer is exactly today's: the command
 * goes on `link(host)` as it did before the door (viaLink), and a door that would refuse sends nothing:
 *   - at the dial: this machine's standing does not let it use the door (its outward doors closed, or
 *     its record names another holder: the machine handing over), or the capabilities call failed,
 *     timed out or was not served (an older service, the experiment off there, no daemon link on the
 *     host, a standing it refused): the caller gets `link(host)`;
 *   - at the send: the request is not one the door carries, the experiment is off here now, the
 *     standing does not let it, no door socket is linked now, the frame could not be sent
 *     (HostRequestNotSent), or the host answered 403 not_callable or not_permit_holder, or 503
 *     no_daemon_link: the same command goes on `link(host)`, once.
 * Never after the host may have run it (a 504, a 502, no answer, the socket closed while it waited):
 * that throws as a lost daemon link does, so nothing runs twice. Today's daemon link has no standing
 * check, so falling back to it takes away nothing that was there.
 */
import type { DaemonCommandResult, DaemonConnection } from '../../providers/daemon-connection.js'
import { markLinkFailure } from '../../providers/link-failure.js'
import { HostRequestNotSent, requestNotSent } from '../session-channel/leader-links.js'
import { DEFAULT_TIMEOUT_MS, DOOR_DAEMON_CAPABILITIES, doorCarries, doorDaemonCallsOn, doorDaemonPath, taskDirRootOf, within, type DoorStanding } from '../session-channel/door-daemon.js'
import { log } from '../../logging/index.js'

type DoorCall = (method: string, path: string, body: unknown, timeoutMs: number) => Promise<{ status: number; body: unknown }>
type DoorAnswer = { status: number; body: unknown }

/** What the leader waits past a command's own deadline for the host's answer (the host's grace and the way back). */
export const DOOR_REPLY_MARGIN_MS = 5_000
/** The capabilities call: one round trip on a linked socket. */
const CAPS_MS = 5_000
let capsMs = CAPS_MS
/** A host's capabilities are asked again after this long (a daemon that updated names new ones). */
const CAPS_TTL_MS = 30_000
/** The longest a send whose door carried nothing waits for `link(host)` (host-exec.ts DIAL_MS). */
const VIA_LINK_DIAL_MS = 15_000

/** This leader's standing toward `host` now, as a call sends it, or null when the leader side is not on. */
type StandingSource = (host: string) => Promise<{ standing: DoorStanding; acts: boolean } | null>

async function standingNow(host: string): Promise<{ standing: DoorStanding; acts: boolean } | null> {
  const [{ leaderStandingOf }, { outwardDoorsOpen }] = await Promise.all([import('../session-channel/leader-boot.js'), import('../leader/switch/doors.js')])
  const s = leaderStandingOf(host)
  if (!s || !s.self) return null
  return { standing: { machine: s.self, holder: s.holder, ...s.pair }, acts: outwardDoorsOpen() }
}

let standingOf: StandingSource = standingNow

/** Tests: where the standing comes from (null: the running leader side's), and how long the capabilities call waits. */
export function _setDoorStandingForTesting(fn: StandingSource | null, o: { capsMs?: number } = {}): void {
  standingOf = fn ?? standingNow
  capsMs = o.capsMs ?? CAPS_MS
  capsSeen.clear()
}

/** The standing a call carries, or why this machine sends nothing through the door now. */
async function callerStanding(host: string): Promise<{ standing: DoorStanding } | { why: string }> {
  const s = await standingOf(host)
  if (!s) return { why: 'this server is not leading' }
  if (!s.acts) return { why: 'this machine may not act now (its outward doors are closed)' }
  if (s.standing.machine !== s.standing.holder) return { why: `this machine does not hold the write permission now (it is handed to ${s.standing.holder})` }
  return { standing: s.standing }
}

/** The socket `host` dialed into this door now, as a call, or null when none is linked. */
async function doorCall(host: string): Promise<DoorCall | null> {
  return (await import('../session-channel/host-door.js')).dialedHostCall(host)
}

/** Each host's capabilities and task directory root as its door last said them. */
const capsSeen = new Map<string, { set: ReadonlySet<string>; taskDirRoot: string | null; at: number }>()

/** A daemon link over a host's door: `send` for the requests the door carries, every other one on `link(host)`. */
export class DoorDaemonLink {
  readonly via = 'door' as const
  readonly connected = true
  readonly capabilitiesKnown = true

  constructor(readonly host: string, private readonly caps: ReadonlySet<string>, readonly taskDirRoot: string | null) {}

  hasCapability(cap: string): boolean { return this.caps.has(cap) }
  capabilityList(): readonly string[] { return [...this.caps] }

  async send(cmd: string, params: Record<string, unknown> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<DaemonCommandResult> {
    if (!doorCarries(cmd, params, this.taskDirRoot)) return viaLink(this.host, cmd, params, timeoutMs, 'the door does not carry it')
    if (!(await doorDaemonCallsOn())) return viaLink(this.host, cmd, params, timeoutMs, 'door_daemon_calls is off here now')
    const s = await callerStanding(this.host)
    if ('why' in s) return viaLink(this.host, cmd, params, timeoutMs, s.why)
    const call = await doorCall(this.host)
    if (!call) return viaLink(this.host, cmd, params, timeoutMs, 'no door socket is linked now')
    let r: DoorAnswer
    try {
      r = await call('POST', doorDaemonPath(cmd), { params, timeoutMs, standing: s.standing, enabled: true }, timeoutMs + DOOR_REPLY_MARGIN_MS)
    } catch (err) {
      if (requestNotSent(err)) return viaLink(this.host, cmd, params, timeoutMs, 'the frame was not sent')
      // It left: the host may be running it. As a daemon link lost under a command.
      throw markLinkFailure(err instanceof Error ? err : new Error(String(err)), 'lost')
    }
    const skipped = nothingRan(r)
    if (skipped) {
      capsSeen.delete(this.host)
      return viaLink(this.host, cmd, params, timeoutMs, skipped)
    }
    return replyOf(this.host, cmd, r)
  }
}

const bodyOf = (r: DoorAnswer): Record<string, unknown> =>
  (r.body && typeof r.body === 'object' && !Array.isArray(r.body) ? r.body : {}) as Record<string, unknown>

/**
 * Why the host's answer says nothing ran there and the door is not the way now (403 not_callable: an
 * older service, the experiment off there, a request it does not carry; 403 not_permit_holder: a
 * standing it refused; 503 no_daemon_link), or null.
 */
function nothingRan(r: DoorAnswer): string | null {
  const body = bodyOf(r)
  if (r.status === 403 && body.error === 'not_callable') return 'the host does not serve it through its door'
  if (r.status === 403 && body.error === 'not_permit_holder') return `the host refused this machine's standing (${typeof body.why === 'string' ? body.why : 'not the holder'})`
  if (r.status === 503 && body.error === 'no_daemon_link') return 'the host\'s service has no link to its daemon now'
  return null
}

/**
 * Nothing ran through the door: the command goes on the daemon link, as it did before the door. No
 * link within the dial's time is a request that never left (HostRequestNotSent, `no-link`). No link
 * was up at the dial, so one found here is fresh: host-exec.ts dialOn's quiet-link check has nothing
 * to ask it.
 */
async function viaLink(host: string, cmd: string, params: Record<string, unknown>, timeoutMs: number, why: string): Promise<DaemonCommandResult> {
  log.session.info('door daemon calls: nothing ran through the door; the command goes on the daemon link', { host, command: cmd, why })
  let conn: DaemonConnection | undefined
  try {
    conn = (await within((await import('./link.js')).link(host), Math.max(1, Math.min(timeoutMs, VIA_LINK_DIAL_MS))))?.value
    if (!conn) throw new Error('dial timeout')
  } catch (err) {
    throw markLinkFailure(new HostRequestNotSent(host, err), 'no-link')
  }
  return conn.send(cmd, params, timeoutMs)
}

/**
 * The host's answer as the daemon's reply: 200 is the reply as it came; a refusal before anything ran
 * there (400, 409 HOME_HANDED_OVER) is a reply with `ok: false`, as the daemon's own refusals are;
 * anything else (the daemon did not answer in time, failed, or an answer this side cannot read)
 * throws with the host's words, as a lost link does.
 */
function replyOf(host: string, cmd: string, r: DoorAnswer): DaemonCommandResult {
  const body = bodyOf(r)
  if (r.status === 200) return body as DaemonCommandResult
  if (r.status >= 400 && r.status < 500 && r.status !== 403 && body.ok === false) {
    const code = typeof body.code === 'string' ? body.code : 'bad_request'
    return { ...body, ok: false, error: typeof body.error === 'string' ? body.error : `${cmd} refused`, code } as DaemonCommandResult
  }
  throw markLinkFailure(new Error(`${host}'s door: ${typeof body.error === 'string' ? body.error : `status ${r.status}`}`), 'lost')
}

/** The door link of `host`, or null when it is not one to use now (see the header): the caller then dials `link(host)`. */
export async function doorDaemonLink(host: string): Promise<DoorDaemonLink | null> {
  if (!host || host === '__local__' || host === 'local') return null
  const call = await doorCall(host)
  if (!call || !(await doorDaemonCallsOn())) return null
  // The dial gate, as link() asks it: the door never reaches a host Walnut would not dial.
  const [{ getConfig }, { dialRefusal }] = await Promise.all([import('../config-manager.js'), import('./link.js')])
  const hosts = (await getConfig()).hosts ?? {}
  if (!Object.hasOwn(hosts, host) || dialRefusal(hosts[host])) return null
  // Asked before any frame: a machine that may not act sends nothing through the door, and the caller dials as today.
  const s = await callerStanding(host)
  if ('why' in s) {
    log.session.info('door daemon calls: this machine does not use the door now; the daemon link is dialled instead', { host, why: s.why })
    return null
  }
  const known = capsSeen.get(host)
  if (known && Date.now() - known.at < CAPS_TTL_MS) return new DoorDaemonLink(host, known.set, known.taskDirRoot)
  let r: DoorAnswer
  try {
    r = await call('POST', doorDaemonPath(DOOR_DAEMON_CAPABILITIES), { standing: s.standing, enabled: true }, capsMs)
  } catch (err) {
    log.session.info('door daemon calls: the door did not answer its capabilities; the daemon link is dialled instead', { host, error: err instanceof Error ? err.message : String(err) })
    return null
  }
  const body = bodyOf(r)
  if (r.status !== 200 || !Array.isArray(body.capabilities)) {
    log.session.info('door daemon calls: the door does not serve daemon commands now; the daemon link is dialled instead', { host, status: r.status, error: typeof body.error === 'string' ? body.error : undefined })
    return null
  }
  const set = new Set(body.capabilities.filter((c): c is string => typeof c === 'string'))
  const taskDirRoot = taskDirRootOf(body)
  capsSeen.set(host, { set, taskDirRoot, at: Date.now() })
  return new DoorDaemonLink(host, set, taskDirRoot)
}

/** The door link of `host` when no daemon link to it is up (doorDaemonLink), else null. */
export async function doorWhenNoDaemonLink(host: string): Promise<DoorDaemonLink | null> {
  if (!host || host === '__local__' || host === 'local') return null
  // Cheapest first: a host with no door socket linked never loads the pool here (a cold load is
  // seconds under a test transform, and a transfer's link wait counts it: link-wait-sleep.test.ts).
  if (!(await doorCall(host))) return null
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js')
  if (getConnectedDaemonConnection(host)) return null
  return doorDaemonLink(host)
}

/**
 * The link a one-command feature sends on (host-exec.ts dial): the daemon link when it is up,
 * the host's door when it is not and the door answers, else `link(host)` as before.
 */
export async function linkOrDoor(host: string): Promise<DaemonConnection | DoorDaemonLink> {
  const door = await doorWhenNoDaemonLink(host)
  if (door) return door
  return (await import('./link.js')).link(host)
}

export function isDoorDaemonLink(conn: unknown): conn is DoorDaemonLink {
  return conn instanceof DoorDaemonLink
}
