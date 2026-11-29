/**
 * Every way a configured host is connected (a row's `transport`), by its own name, with one line on
 * how this machine reaches it: the words a surface says about a host's connection come from here,
 * and the connection guards (tests/core/hosts/every-feature-every-connection.test.ts,
 * tests/web/terminal/terminal-every-host-kind.test.ts) read every transport from the source and fail
 * for one missing here.
 *
 * A door row (`transport: door`) is the old leader's machine after a switch, behind a router and on no
 * host network (leader/switch/machine-facts.ts writes its row): it dials this Walnut's door, and
 * nothing here dials it. Every feature that needs a link of Walnut's own to it (a terminal, VS Code, a
 * copy, a file read, anything link() serves) answers the one sentence below instead (DoorOnlyHostError,
 * a coded refusal and a `no-link` failure), while the features the door carries reach it whenever it
 * is dialed in (door-daemon-link.ts: host_exec, host_http, host_mcp, the facts probe; the session
 * channel, session-channel/host-door.ts).
 *
 * No runtime imports: link.ts, host-status.ts, the SSH transport (session-io.ts) and the pool
 * (daemon-connection.ts) all load it.
 */
import type { Config } from '../types.js'

/** Every `transport` a config row may name. */
export type HostTransport = NonNullable<NonNullable<Config['hosts']>[string]['transport']>

/** The `transport` value of a row reached only through its door. */
export const DOOR_TRANSPORT = 'door'

/** Each transport's name (beside a remote file, terminal or editor) and how this machine reaches it. */
export const HOST_TRANSPORT_WORDS = {
  ssh: { name: 'SSH', how: 'reached over SSH by its hostname' },
  net: { name: 'Host network', how: 'reached through the host network by its network id' },
  door: { name: 'Dials in', how: 'reached only through its door: it dials in to this Walnut, and Walnut has no link of its own to it' },
} as const satisfies Record<HostTransport, { name: string; how: string }>

const DOOR_HOSTNAME_SUFFIX = '.walnut-door.invalid'

/** A door row's hostname: never resolves (`.invalid`), so an older Walnut or a replica, which read the row as an SSH host, fail at once. */
export function doorHostname(alias: string): string {
  return `${alias}${DOOR_HOSTNAME_SUFFIX}`
}

/**
 * Is this config row a host reached only through its door? Also a row that kept the door's hostname
 * and lost its transport (an editor or an older Walnut that wrote the row back without the field):
 * that name is never dialled either. Never the cloud box: it is reached through its companion,
 * whatever its row says.
 */
export function reachedOnlyThroughDoor(def: { transport?: unknown; hostname?: unknown; cloud_box?: unknown } | null | undefined): boolean {
  return !!def && def.cloud_box !== true && (def.transport === DOOR_TRANSPORT || (typeof def.hostname === 'string' && def.hostname.endsWith(DOOR_HOSTNAME_SUFFIX)))
}

/**
 * The one sentence for a door host, `what` saying what that means for the feature asked
 * ("a terminal cannot open there"). Every surface says it in these words.
 */
export function doorOnlySentence(label: string, what?: string): string {
  return `${label} is ${HOST_TRANSPORT_WORDS.door.how}${what ? `, so ${what}` : ''}`
}

/**
 * A feature that needs a link of Walnut's own to a door host: refused before anything is dialled. A
 * coded refusal (409 `host_door_only`, its sentence as the answer: lib/coded-refusal.ts), so every
 * door of Walnut says it in these words instead of "not connected, try again"; the link layer also
 * tags it a `no-link` failure (nothing reached the host), so a caller that waits out an absent host
 * reads it so.
 */
export class DoorOnlyHostError extends Error {
  readonly status = 409
  readonly code = 'host_door_only'
  constructor(public host: string, what?: string, label = host) {
    super(doorOnlySentence(label, what))
    this.name = 'DoorOnlyHostError'
  }
}

/**
 * A door host's status line (host-status.ts phaseLabel: its row, the overview's list, host_list): one short
 * line, the door sentence and what to do being its Details' (web/src/utils/host-display-label.ts doorDetail).
 * `open`: this Walnut's door lets hosts dial in now (it is open while a host runs its own sessions).
 */
export function doorStateLine(label: string, d: { linked: boolean; open: boolean }): string {
  if (d.linked) return `Connected through its door: ${label} dialed in to this Walnut`
  return d.open ? `Not dialed in: it dials in while Walnut runs on ${label}` : 'Not dialed in: this Walnut\'s door is closed'
}

let dialedIn: (host: string) => boolean = () => false

/**
 * Is `host` dialed in to this Walnut's door now (a socket of its host key linked)? host-door.ts tells
 * (setDoorDialedIn, when it loads); before it loads no socket can be linked, so false. What a door
 * host's status says (host-status.ts): connected through its door, or not dialed in now.
 */
export function doorDialedIn(host: string): boolean {
  return dialedIn(host)
}

/** host-door.ts: how to read its linked sockets. */
export function setDoorDialedIn(fn: (host: string) => boolean): void {
  dialedIn = fn
}

/** The alias a door target's hostname names (doorHostname), else the hostname itself. */
export function doorAliasOf(hostname: string): string {
  return hostname.endsWith(DOOR_HOSTNAME_SUFFIX) ? hostname.slice(0, -DOOR_HOSTNAME_SUFFIX.length) : hostname
}
