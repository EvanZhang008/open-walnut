/**
 * The host network's relay choice (docs/reference/host-network.md, "Choosing the relay"):
 * `own` (the relay on the user's companion), `public` (iroh's public relays, run by n0),
 * `none` (direct only), and the checks that keep a change from cutting a machine off.
 */
import { socketAddr } from '../../providers/net-config-core.js'

export const RELAY_CHOICES = ['own', 'public', 'none'] as const
export type RelayChoice = (typeof RELAY_CHOICES)[number]

/**
 * n0's public relays, as `iroh::defaults::prod` names them in the iroh that walnut-net
 * builds with (PUBLIC_RELAYS_IROH, native/walnut-net/Cargo.toml): the relays a walnut-net
 * on `public` is homed on. A newer iroh may add one; tests/core/net/relay-choice.test.ts
 * fails when the iroh version moves, so the list is read again from that version.
 */
export const PUBLIC_RELAYS: readonly string[] = [
  'https://use1-1.relay.n0.iroh.link./',
  'https://usw1-1.relay.n0.iroh.link./',
  'https://euc1-1.relay.n0.iroh.link./',
  'https://aps1-1.relay.n0.iroh.link./',
]
export const PUBLIC_RELAYS_IROH = '1.4.1'

/** The relays this Mac is on with `choice`: the companion's for own, n0's for public, none for none. */
export function relaysOfChoice(choice: RelayChoice, companionRelays: readonly string[]): string[] {
  if (choice === 'own') return [...companionRelays]
  return choice === 'public' ? [...PUBLIC_RELAYS] : []
}

/**
 * The relay in use. A paired companion always means its relay: the machines that join
 * through it come up on it, so another choice would leave each new one unreachable.
 * Without one, public relays only for someone who picked them (2026-12-26, the user: a
 * service other people run is used only when explicitly turned on), else none.
 *
 * `enabled` with no pick is a network an older Walnut turned on, when public relays were the
 * default: its machines are linked through them now, so it stays there. This version writes a
 * pick with the switch (net-mac.ts setEnabled), so no new network reads that way.
 */
export function relayChoice(net: { enabled?: unknown; relay?: unknown } | null | undefined, companion: boolean): RelayChoice {
  if (companion) return 'own'
  if (net?.relay === undefined) return net?.enabled === undefined ? 'none' : 'public'
  return net.relay === 'public' ? 'public' : 'none'
}

/** In the error (hosts/net-link.ts) of a machine not reached while the host network uses no relay: its hint then says where to turn one on (hosts/host-status.ts). */
export const NO_RELAY_WORDS = 'no relay is in use'

/** The choice a running walnut-net is on, from its status (`relayMode`). */
export function choiceOfMode(mode: unknown): RelayChoice | null {
  if (mode === 'custom') return 'own'
  return mode === 'public' || mode === 'none' ? mode : null
}

/** The direct address this Mac reaches a machine at, from its walnut-net's link (`Ip(1.2.3.4:5)`). */
export function directAddr(link: unknown): string | null {
  const paths = (link as { paths?: Array<{ kind?: string; addr?: string; selected?: boolean }> } | null | undefined)?.paths ?? []
  const p = paths.find((x) => x.selected && x.kind === 'direct') ?? paths.find((x) => x.kind === 'direct')
  const m = /^Ip\((.+)\)$/.exec(p?.addr ?? '')
  return m && socketAddr(m[1]) ? m[1] : null
}

export interface MachineLink {
  /** Its key in `hosts` (the name is its label). */
  host?: string
  name: string
  /** Reached now, and how. */
  connected: boolean
  path?: string
  /** The address this Mac reaches it at (directAddr). */
  at?: string | null
  /** The addresses it listens on, as it says. */
  own: string[]
}

/**
 * The machines No relay would cut off: each one this Mac reaches now through a relay,
 * or directly but at an address the machine does not have (a router in between, which
 * the relay helped it through). Told to drop its relay, such a machine could never be
 * reached again to be told otherwise. One that is away is not told, so it is safe.
 */
export function cutOffByNoRelay(machines: MachineLink[]): string[] {
  return needRelay(machines).map((m) => m.name)
}

/** The same machines, whole. */
export function needRelay(machines: MachineLink[]): MachineLink[] {
  return machines.filter((m) => m.connected && !(m.path === 'direct' && m.at && m.own.includes(m.at)))
}
