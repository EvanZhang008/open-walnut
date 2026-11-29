/**
 * The leader's half of daemon commands over a host's door (session-channel/door-daemon.ts holds the
 * wire, the one allowlist and the host's half). A host that dialed this leader's door and has no
 * daemon link up gets a DoorDaemonLink: its `send` carries an allowlisted command over the dialed
 * socket's call frames (host-door.ts dialedHostCall) to `/host-api/daemon/<command>`, and any other
 * command throws DoorDaemonRefusal `needs_daemon_link` before anything leaves. It reports the
 * capabilities the host's daemon advertised (the host's `/host-api/daemon/capabilities` answer), so a
 * caller's `hasCapability` reads as on a daemon link.
 *
 * Who uses it: the features that are one daemon command each, through their usual entry, after their
 * own gate (the user's grant, the host's hard stop, the caps): host_exec and its reads, stops and list
 * (host-exec.ts dial), host_http and host_mcp (the same dial), and the facts probe
 * (transfer/daemon-transfer-client.ts, for `host.facts`). Every other feature keeps `link(host)`.
 *
 * The door is used only when all hold: the experiment `door_daemon_calls` is on, the host is one
 * Walnut may reach (link.ts dialRefusal: not removed, not turned off, not a found host waiting for the
 * yes), no daemon link to it is up, a door socket of it is linked, and its service serves the prefix
 * (an older service, or one with the experiment off, answers 403 not_callable: the caller goes on to
 * `link(host)` as before). Each call carries this leader's standing; it sends nothing while this
 * machine may not act (its outward doors closed) or is not the holder its current record names (the
 * machine handing over), and the host checks the same again.
 */
import type { DaemonCommandResult } from '../../providers/daemon-connection.js'
import { DEFAULT_TIMEOUT_MS, DOOR_DAEMON_CAPABILITIES, doorDaemonCallsOn, doorDaemonPath, isDoorDaemonCommand, type DoorStanding } from '../session-channel/door-daemon.js'

type DoorCall = (method: string, path: string, body: unknown, timeoutMs: number) => Promise<{ status: number; body: unknown }>

/** What the leader waits past a command's own deadline for the host's answer (the host's grace and the way back). */
export const DOOR_REPLY_MARGIN_MS = 5_000
/** The capabilities call: one round trip on a linked socket. */
const CAPS_MS = 5_000
/** A host's capabilities are asked again after this long (a daemon that updated names new ones). */
const CAPS_TTL_MS = 30_000

export type DoorRefusalCode = 'needs_daemon_link' | 'not_permit_holder' | 'host_not_serving'

/** A command the door does not carry, or a caller the door does not answer: nothing ran on the host (409: the state refuses it). */
export class DoorDaemonRefusal extends Error {
  readonly status = 409
  constructor(public host: string, public code: DoorRefusalCode, message: string) {
    super(message)
    this.name = 'DoorDaemonRefusal'
  }
}

/** This leader's standing toward `host` now, as a call sends it, or null when the leader side is not on. */
type StandingSource = (host: string) => Promise<{ standing: DoorStanding; acts: boolean } | null>

async function standingNow(host: string): Promise<{ standing: DoorStanding; acts: boolean } | null> {
  const [{ leaderStandingOf }, { outwardDoorsOpen }] = await Promise.all([import('../session-channel/leader-boot.js'), import('../leader/switch/doors.js')])
  const s = leaderStandingOf(host)
  if (!s || !s.self) return null
  return { standing: { machine: s.self, holder: s.holder, ...s.pair }, acts: outwardDoorsOpen() }
}

let standingOf: StandingSource = standingNow

/** Tests: where the standing comes from (null: the running leader side's). */
export function _setDoorStandingForTesting(fn: StandingSource | null): void {
  standingOf = fn ?? standingNow
  capsSeen.clear()
}

/** The standing a call carries, or the refusal that sends nothing. */
async function callerStanding(host: string): Promise<DoorStanding> {
  const s = await standingOf(host)
  if (!s) throw new DoorDaemonRefusal(host, 'not_permit_holder', `Walnut cannot use ${host}'s door now: this server is not leading`)
  if (!s.acts || s.standing.machine !== s.standing.holder) {
    throw new DoorDaemonRefusal(host, 'not_permit_holder', `Walnut sends no command through ${host}'s door: this machine does not hold the write permission now${s.standing.machine !== s.standing.holder ? ` (it is handed to ${s.standing.holder})` : ''}`)
  }
  return s.standing
}

/** Each host's capabilities as its door last said them. */
const capsSeen = new Map<string, { set: ReadonlySet<string>; at: number }>()

/** A daemon link over a host's door: `send` for allowlisted commands only. */
export class DoorDaemonLink {
  readonly via = 'door' as const
  readonly connected = true
  readonly capabilitiesKnown = true
  /** No task directory root through the door: a feature that would read a file there (keep's pointer) takes its fallback. */
  readonly taskDirRoot: string | null = null

  constructor(readonly host: string, private readonly caps: ReadonlySet<string>, private readonly call: DoorCall) {}

  hasCapability(cap: string): boolean { return this.caps.has(cap) }
  capabilityList(): readonly string[] { return [...this.caps] }

  async send(cmd: string, params: Record<string, unknown> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<DaemonCommandResult> {
    if (!isDoorDaemonCommand(cmd)) {
      throw new DoorDaemonRefusal(this.host, 'needs_daemon_link', `${cmd} needs the daemon link to ${this.host}; through its door Walnut sends only host_exec, host_http, host_mcp and the facts check`)
    }
    const standing = await callerStanding(this.host)
    const r = await this.call('POST', doorDaemonPath(cmd), { params, timeoutMs, standing }, timeoutMs + DOOR_REPLY_MARGIN_MS)
    return replyOf(this.host, cmd, r)
  }
}

/** A 403 of the host's door: a caller it does not answer now, or a command it does not carry. */
function doorRefusal(host: string, cmd: string, body: { error?: unknown; why?: unknown }): DoorDaemonRefusal {
  if (body.error === 'not_permit_holder') return new DoorDaemonRefusal(host, 'not_permit_holder', `${host} answers no command from this machine now: ${typeof body.why === 'string' ? body.why : 'it does not hold the write permission'}`)
  return new DoorDaemonRefusal(host, 'host_not_serving', `${host}'s Walnut service does not take ${cmd} through its door (an older version, or door_daemon_calls is off there)`)
}

/**
 * The host's answer as the daemon's reply: 200 is the reply as it came; a refusal before anything ran
 * there (400, 409 HOME_HANDED_OVER) is a reply with `ok: false`, as the daemon's own refusals are; a
 * door that does not carry it (403) throws DoorDaemonRefusal; no answer from the daemon (5xx) throws
 * with the host's words, as a lost link does.
 */
function replyOf(host: string, cmd: string, r: { status: number; body: unknown }): DaemonCommandResult {
  const body = (r.body && typeof r.body === 'object' && !Array.isArray(r.body) ? r.body : {}) as Record<string, unknown>
  if (r.status === 200) return body as DaemonCommandResult
  const error = typeof body.error === 'string' ? body.error : `status ${r.status}`
  if (r.status === 403) {
    capsSeen.delete(host)
    throw doorRefusal(host, cmd, body)
  }
  if (r.status >= 400 && r.status < 500 && body.ok === false) {
    const code = typeof body.code === 'string' ? body.code : 'bad_request'
    return { ...body, ok: false, error: typeof body.error === 'string' ? body.error : `${cmd} refused`, code } as DaemonCommandResult
  }
  throw new Error(`${host}'s door: ${error}`)
}

/**
 * The door link of `host`, or null when it is not one to use now (see the header). Throws when this
 * machine may not act or the host's service answers for its daemon that it cannot (no link, no
 * answer): no other way reaches a door host's daemon.
 */
export async function doorDaemonLink(host: string): Promise<DoorDaemonLink | null> {
  if (!host || host === '__local__' || host === 'local') return null
  const { dialedHostCall } = await import('../session-channel/host-door.js')
  const call = dialedHostCall(host)
  if (!call || !(await doorDaemonCallsOn())) return null
  // The dial gate, as link() asks it: the door never reaches a host Walnut would not dial.
  const [{ getConfig }, { dialRefusal }] = await Promise.all([import('../config-manager.js'), import('./link.js')])
  const hosts = (await getConfig()).hosts ?? {}
  if (!Object.hasOwn(hosts, host) || dialRefusal(hosts[host])) return null
  // Refused here, at the dial, before the feature goes on: nothing is sent from a machine that may not act.
  const standing = await callerStanding(host)
  const known = capsSeen.get(host)
  if (known && Date.now() - known.at < CAPS_TTL_MS) return new DoorDaemonLink(host, known.set, call)
  const r = await call('POST', doorDaemonPath(DOOR_DAEMON_CAPABILITIES), { standing }, CAPS_MS)
  const body = (r.body ?? {}) as { error?: unknown; why?: unknown; capabilities?: unknown }
  // Not served there (an older service, or the experiment off there): the caller goes on as before.
  if (r.status === 403 && body.error === 'not_callable') return null
  if (r.status === 403) throw doorRefusal(host, DOOR_DAEMON_CAPABILITIES, body)
  if (r.status !== 200 || !Array.isArray(body.capabilities)) throw new Error(`${host}'s door: ${typeof body.error === 'string' ? body.error : `status ${r.status}`}`)
  const set = new Set(body.capabilities.filter((c): c is string => typeof c === 'string'))
  capsSeen.set(host, { set, at: Date.now() })
  return new DoorDaemonLink(host, set, call)
}

/** The door link of `host` when no daemon link to it is up (doorDaemonLink), else null. */
export async function doorWhenNoDaemonLink(host: string): Promise<DoorDaemonLink | null> {
  if (!host || host === '__local__' || host === 'local') return null
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js')
  if (getConnectedDaemonConnection(host)) return null
  return doorDaemonLink(host)
}

/**
 * The link a one-command feature sends on (host-exec.ts dial): the daemon link when it is up,
 * the host's door when it is not and the door carries the feature, else `link(host)` as before.
 */
export async function linkOrDoor(host: string): Promise<import('../../providers/daemon-connection.js').DaemonConnection | DoorDaemonLink> {
  const door = await doorWhenNoDaemonLink(host)
  if (door) return door
  return (await import('./link.js')).link(host)
}

export function isDoorDaemonLink(conn: unknown): conn is DoorDaemonLink {
  return conn instanceof DoorDaemonLink
}
