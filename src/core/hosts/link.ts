/**
 * The link to a host: the one way a feature reaches another machine's daemon
 * whatever route joins the two: direct SSH, or a relay that the host itself
 * dials out to.
 *
 * A feature asks `link(host)` by name and gets the pooled daemon connection;
 * it never builds an SSH target, spawns `ssh`, or knows which way the bytes go.
 * Which way is the link's business: today this Mac's own daemon over loopback
 * (`__local__`), a host replica's own follower link (replica/self-host.ts, inside
 * getDaemonConnection), or the SSH tunnel; the companion relay, where a host
 * dials out and nothing dials it, comes as one more route behind the same call.
 *
 * `linkTarget` is the one place a host's config becomes a transport target.
 * Before it, ~25 call sites each built their own `{hostname, user, port}`, some
 * without `shell_setup`, and the pool keeps the target of whichever caller
 * dialled first, so a host's daemon could be deployed without its shell setup
 * depending on which panel was opened first.
 *
 * The link is also the one dial gate (drill round 4, R4-1): a host the person removed, turned off,
 * or a host found in ~/.ssh/config still waiting for the person's yes is never dialled from here.
 * Before it, only a host missing from config was refused (linkTarget), so a removed host that
 * ~/.ssh/config also names came back as a found row and every background caller (a session's
 * status question, its history read, a turn snapshot, a host probe) dialled it again: two seconds
 * after a Remove the leader was back on another Walnut's shared daemon, pushing its host slice,
 * triggers and replica there. The person's own Connect (host-connect-action.ts) asks the same
 * `dialRefusal` first.
 *
 * The leading machine's own row (hosts/own-host-row.ts) is the one row this machine never dials: after a leader
 * switch the new leader's config keeps `hosts.<its own host_key>` for the switch back, and `link()` answers it with this
 * machine's own daemon (`__local__`), as for any work addressed to it (a project's default host, a session's host, a
 * trigger's): no ssh, no pooled link under the row's name, no refusal. `dialRefusal` stays the row's own wish (off, or
 * waiting for a yes); the own row is not one of those. See this-machine-row.ts for the callers that skip it.
 *
 * Ratchets: tests/core/hosts/link-ratchet.test.ts fails when a file outside the transports dials a
 * daemon with an SSH target of its own or spawns ssh; tests/core/hosts/link-dial-gate.test.ts fails
 * when a dial entry point skips the gate.
 */
import type { SshTarget } from '../../providers/session-io.js'
import type { DaemonConnection } from '../../providers/daemon-connection.js'
import type { Config } from '../types.js'
import { markLinkFailure } from '../../providers/link-failure.js'
import { DRAIN_RESEND_MAX_MS } from '../../providers/daemon-drain-resend.js'
import { POD_ASLEEP } from '../pods/asleep-words.js'
import { foundHostWaits, type FoundFlags } from './found-hosts.js'
import { DoorOnlyHostError, doorHostname, reachedOnlyThroughDoor } from './host-transports.js'
import { isOwnHostRow } from './own-host-row.js'

// A row reached only through its door (`transport: door`, host-transports.ts): link() refuses it before
// any dial, and its target (linkTarget) names its door and nothing to dial. dialRefusal lets it through:
// it is one of the hosts Walnut reaches, over the door alone.
export { DOOR_TRANSPORT, DoorOnlyHostError, doorHostname, reachedOnlyThroughDoor } from './host-transports.js'

const LOCAL_LINK = '__local__'

/** Why Walnut does not dial a host: not in config, turned off, or found and waiting for the yes. */
export type HostRefusal = 'unknown' | 'off' | 'waiting'

const REFUSAL_WORDS: Record<HostRefusal, (host: string) => string> = {
  unknown: (host) => `Unknown host: ${host}`,
  off: (host) => `${host} is turned off in Settings > Remote Hosts: Walnut does not connect to it`,
  waiting: (host) => `${host} was found in ~/.ssh/config and waits for a yes on Remote Hosts: Walnut does not connect to it`,
}

/** Every reason, for tests that walk them all. */
export const HOST_REFUSALS = Object.keys(REFUSAL_WORDS) as HostRefusal[]

/** A host Walnut does not reach. One name for every reason, so a caller that stops on an unknown host stops on these too. */
export class UnknownHostError extends Error {
  constructor(public host: string, public why: HostRefusal = 'unknown', words?: string) {
    super(words ?? REFUSAL_WORDS[why](host))
    this.name = 'UnknownHostError'
  }
}

/**
 * The dial gate's rule for one config row: null when Walnut may dial it. A found host waiting for the
 * person's yes reads as off anyway (found-hosts.ts applyFoundHostAnswers); it is named first so its
 * words say where the yes is given.
 */
export function dialRefusal(def: (FoundFlags & { enabled?: unknown }) | null | undefined): Exclude<HostRefusal, 'unknown'> | null {
  if (!def) return null
  if (foundHostWaits(def)) return 'waiting'
  if (def.enabled === false) return 'off'
  return null
}

function isLocal(host: string | undefined | null): boolean {
  return !host || host === LOCAL_LINK || host === 'local'
}

/**
 * The names `link(name)` would dial: this machine, its own row, and each row of config that is on and not reached only
 * through its door. A background pass that takes host names from session records asks this first: a record outlives its
 * host, so a host removed in Settings came back from its old sessions and failed as unknown on every pass (2026-12-24).
 */
export async function reachableHosts(names: Iterable<string>, config: Config): Promise<string[]> {
  const { isSelfHost } = await import('../../replica/self-host.js')
  const rows = config.hosts ?? {}
  return [...new Set(names)].filter((name) => {
    if (isLocal(name) || isSelfHost(name)) return true
    const def = Object.hasOwn(rows, name) ? rows[name] : undefined
    return !!def && (isOwnHostRow(config, name) || (!dialRefusal(def) && !reachedOnlyThroughDoor(def)))
  })
}

/** Why `link(host)` would refuse `host` before any dial (UnknownHostError), or null when it would not. */
export async function refusalOf(host: string, config: Config): Promise<HostRefusal | null> {
  const { isSelfHost } = await import('../../replica/self-host.js')
  if (isLocal(host) || isSelfHost(host)) return null
  const rows = config.hosts ?? {}
  const def = Object.hasOwn(rows, host) ? rows[host] : undefined
  if (!def) return 'unknown'
  return isOwnHostRow(config, host) ? null : dialRefusal(def)
}

/** The transport target for a host, from config: the only place one is built. */
export function linkTarget(host: string, config: Pick<Config, 'hosts'>): SshTarget {
  if (isLocal(host)) return { hostname: LOCAL_LINK }
  // hasOwn, not `hosts[host]`: `__proto__` / `constructor` are truthy lookups.
  const hosts = config.hosts ?? {}
  const def = (Object.hasOwn(hosts, host) ? hosts[host] : undefined) as (NonNullable<Config['hosts']>[string] & { ssh?: unknown }) | undefined
  if (!def) throw new UnknownHostError(host)
  // `ssh` is an older spelling of hostname some configs still carry; with neither,
  // the alias itself (an ~/.ssh/config Host entry resolves it), as most callers did.
  const hostname = def.hostname || (typeof def.ssh === 'string' && def.ssh ? def.ssh : host)
  // A door host: a target that names its door and nothing to dial. The pool (daemon-connection.ts) and the
  // SSH destination (session-io.ts sshDestination) refuse it too, so its placeholder hostname is never dialled.
  if (reachedOnlyThroughDoor(def)) return { hostname: doorHostname(host), via: 'door' }
  // A machine on the host network: no SSH target at all, only its network id.
  if (def.transport === 'net') {
    return {
      hostname, via: 'net',
      ...(typeof def.endpoint === 'string' ? { endpoint: def.endpoint.toLowerCase() } : {}),
      // Its sessions run the host's shell_setup too (each start carries it: start-shell-setup-v1).
      ...(def.shell_setup ? { shell_setup: def.shell_setup } : {}),
    }
  }
  // A found host is keyed by its ~/.ssh/config alias; only a plain token, never read as an ssh option.
  const sshAlias = def.discovered === true && /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(host) ? host : undefined
  return {
    hostname,
    ...(sshAlias ? { sshAlias } : {}),
    ...(def.user ? { user: def.user } : {}),
    ...(def.port ? { port: def.port } : {}),
    ...(def.shell_setup ? { shell_setup: def.shell_setup } : {}),
  }
}

// getConfig reads and parses config.yaml on every call, and a file reader asks for
// its link once per read: a remote host's target (or its refusal) is reused for a few
// seconds. A host that leaves Settings forgets it at once (host-link-end.ts), and so does a
// person's Connect (host-connect-action.ts).
const TARGET_TTL_MS = 5_000
const targets = new Map<string, { target: SshTarget; refusal: HostRefusal | null; door: boolean; own: boolean; label: string; asleep: boolean; at: number }>()

/**
 * The target `link(host)` dials, or `'own'` when the row is this machine itself (hosts/own-host-row.ts isOwnHostRow):
 * the leader's own row a switch left in its config is no remote host. Decided first: a row that is this machine is never
 * "waiting for a yes" or "off" for the daemon over ssh, there is none.
 */
async function remoteTarget(key: string): Promise<SshTarget | 'own'> {
  let hit = targets.get(key)
  if (!hit || Date.now() - hit.at >= TARGET_TTL_MS) {
    const { getConfig } = await import('../config-manager.js')
    const config = await getConfig({ view: true })
    const hosts = config.hosts ?? {}
    const def = Object.hasOwn(hosts, key) ? hosts[key] : undefined
    const own = !!def && isOwnHostRow(config, key)
    const target = own ? { hostname: LOCAL_LINK } : linkTarget(key, config)
    const refusal = own ? null : dialRefusal(def)
    hit = { target, refusal, door: !own && reachedOnlyThroughDoor(def), own, label: typeof def?.label === 'string' && def.label ? def.label : key, asleep: refusal === 'off' && !!def?.pod && !def.pod.controller, at: Date.now() }
    targets.set(key, hit)
  }
  if (hit.own) return 'own'
  // Nobody turned a pod off: its row is off while it sleeps (pods/host.ts setPodRowOn).
  if (hit.asleep) throw new UnknownHostError(key, 'off', POD_ASLEEP)
  if (hit.refusal) throw new UnknownHostError(key, hit.refusal)
  if (hit.door) throw markLinkFailure(new DoorOnlyHostError(key, undefined, hit.label), 'no-link')
  return hit.target
}

/**
 * The pooled daemon connection to `host`, dialled if it is not up. Rejects with a link failure when no
 * route answers, and with UnknownHostError, before any dial, for a host Walnut does not reach (dialRefusal);
 * a host reached only through its door rejects with DoorOnlyHostError (a `no-link` failure), before any dial.
 *
 * `waitOutSwap`: a session's start or attach (remote-session-manager.ts, acp-session.ts). While a
 * swap of the host's Walnut server is under way it waits for the link to the new one
 * (waitOutHostSwap, at most DRAIN_RESEND_MAX_MS; a start is asynchronous to its caller) before it
 * is taken, as the session's commands wait in send: taken in the gap, the start failed at once.
 * Every other caller keeps its own deadline and gets the gap's answer now; the pool keeps the link
 * in its swap whoever asks (getDaemonConnectionOrThrow).
 */
export async function link(host: string, o: { waitOutSwap?: boolean } = {}): Promise<DaemonConnection> {
  const key = isLocal(host) ? LOCAL_LINK : host
  const [dc, { isSelfHost }] = await Promise.all([
    import('../../providers/daemon-connection.js'), import('../../replica/self-host.js'),
  ])
  // This machine's own daemon, over loopback: no config to read.
  if (key === LOCAL_LINK) return dc.getDaemonConnection(key, { hostname: LOCAL_LINK })
  // A host replica reaches its own host through its follower link (getDaemonConnection
  // answers that before any target is read), and its config copy may not list itself.
  if (isSelfHost(key)) return dc.getDaemonConnection(key, { hostname: key })
  const target = await remoteTarget(key)
  // The leader's own row: this machine's own daemon, the way `__local__` is reached. No ssh, no second pooled link.
  if (target === 'own') return dc.getDaemonConnection(LOCAL_LINK, { hostname: LOCAL_LINK })
  if (o.waitOutSwap) await dc.waitOutHostSwap(key, DRAIN_RESEND_MAX_MS, target)
  return dc.getDaemonConnection(key, target)
}

/** A transport change must not redial the alias using a cached SSH target. */
export function forgetLinkTarget(host: string): void {
  targets.delete(host)
}

/** Tests: forget the cached targets. */
export function resetLinkTargetsForTest(): void {
  targets.clear()
}
