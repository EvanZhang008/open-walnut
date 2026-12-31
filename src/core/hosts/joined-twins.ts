/**
 * A machine found in ~/.ssh/config that has joined the host network since: one machine, so
 * Remote Hosts lists it once. Listing both the joined row (Connected) and the found row from
 * ~/.ssh/config (`box-one 192.0.2.10 · Not connected`) shows the same machine twice, and the
 * one that is not connected reads as a join that failed.
 *
 * Only the list leaves the found row out (GET /api/hosts/net names it, the Remote Hosts
 * editor skips it and still saves it): its sessions, its server and its settings are the
 * user's, and config.yaml keeps it as it was.
 *
 * The same machine when the found row's HostName is
 *  - an address the joined machine itself reported at its last sighting (`net.where` `self`,
 *    its own network interfaces, net-seen.ts): a private one or an IPv6 one, never a public
 *    IPv4 (the machines behind one home router share it), loopback or link-local, and never
 *    an address two machines reported;
 *  - or a name that is one joined machine's name, bare or with a local-network suffix
 *    (`box-one`, `box-one.local`, `.lan`, `.home`, `.localdomain`, `.home.arpa`),
 *    never a name under someone's domain: `dev.corp.example.com` is not the joined "dev".
 * Only a joined row that can be used counts: enabled, while the host network is on
 * (`net.enabled`). A user who turns it off, or disables the joined row, gets the found row
 * back everywhere.
 * The match is read live, from what the machine reports now, and never written down: an address
 * match can be an accident (a laptop on a cafe network takes the address a Linux box has behind a
 * VPN), and a remembered one could hide that box for good (found-host-offer.ts).
 * A found row whose alias is a joined machine's never got in (config-manager.ts).
 */
import { isIP } from 'node:net'
import { whereOf } from '../net/net-where.js'
import { foundHostWaits } from './found-hosts.js'
import { notOfferedStands, type OfferRow } from './found-host-offer.js'
import { daemonTwins, type NetSwitch, type TwinRows } from './daemon-twins.js'
import { ownHostRowsOf, type OwnRowConfig } from './own-host-row.js'
import { isPodRow } from '../pods/rows.js'

type HostRows = Record<string, { hostname?: unknown; discovered?: unknown; transport?: unknown; endpoint?: unknown; label?: unknown; enabled?: unknown } | undefined>

/** What may follow a machine's own name and still name that machine on a home network. */
const LOCAL_SUFFIX = /^(?:local|lan|home|localdomain|home\.arpa)$/

/** The address of an `ip:port` or `[ip]:port`, lowercased. */
function ipOf(socket: string): string {
  const m = /^\[([^\]]+)\]:\d+$/.exec(socket) ?? /^([^:]+):\d+$/.exec(socket)
  return (m ? m[1] : socket).toLowerCase()
}

/** An address that names one machine: private IPv4, or IPv6 that is not loopback or link-local. */
function namesOneMachine(ip: string): boolean {
  if (isIP(ip) === 6) return ip !== '::1' && !/^fe[89ab][0-9a-f]:/.test(ip)
  const [a, b] = ip.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
}

/**
 * Each alias that is another name of a machine the person uses, with that machine's alias: a
 * found row of a joined machine (below), and an alias whose daemon confirmed it is the same
 * process as another one's (daemon-twins.ts: `box-two` found in ~/.ssh/config and `box-one` on
 * the host network are one daemon, so `box-two` reads as `box-one`). One machine, one host.
 */
export function joinedTwins(hosts: HostRows, net: unknown): Array<{ alias: string; joined: string }> {
  const to = new Map(foundJoinedTwins(hosts, net).map((t) => [t.alias, t.joined]))
  for (const t of daemonTwins(hosts as TwinRows, net as NetSwitch)) if (!to.has(t.alias)) to.set(t.alias, t.joined)
  // Each to the machine's own name, however many names lead there (a found row of a joined row that is a daemon's other alias).
  const end = (alias: string): string => {
    const seen = new Set([alias])
    let at = alias
    for (let next = to.get(at); next && !seen.has(next); next = to.get(at)) { seen.add(next); at = next }
    return at
  }
  return [...to.keys()].map((alias) => ({ alias, joined: end(alias) })).filter((t) => t.joined !== t.alias)
}

/**
 * Only a found row of a joined machine read as that machine: for a call that names one host's
 * link (host_exec, host_copy). Another alias of one daemon reaches the same daemon over its own
 * link, so the name a call gives is kept (with the host network off, the SSH link of `box-two`
 * works and the host-network row does not).
 */
export function foundTwinAliasOf(hosts: HostRows, net: unknown): <A extends string | null | undefined>(alias: A) => A | string {
  const to = new Map(foundJoinedTwins(hosts, net).map((t) => [t.alias, t.joined]))
  return (alias) => (alias && to.get(alias)) || alias
}

/** Each found row that is a joined machine, with that machine's alias. */
function foundJoinedTwins(hosts: HostRows, net: unknown): Array<{ alias: string; joined: string }> {
  if (!net || typeof net !== 'object' || (net as { enabled?: unknown }).enabled !== true) return []
  const joined = Object.entries(hosts).filter(([, h]) => h?.transport === 'net' && typeof h.endpoint === 'string' && h.enabled !== false) as Array<[string, NonNullable<HostRows[string]>]>
  if (joined.length === 0) return []
  // The found rows and the one address or name each could match by. Only those are looked for: with a pod
  // per task, every read of the pairs walked each machine's addresses for no found row at all.
  const found: Array<{ alias: string; by: 'address' | 'name'; key: string }> = []
  for (const [alias, h] of Object.entries(hosts)) {
    if (!h || h.discovered !== true || h.transport === 'net' || typeof h.hostname !== 'string') continue
    const name = h.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
    const dot = name.indexOf('.')
    if (isIP(name)) found.push({ alias, by: 'address', key: name })
    else if (dot < 0 || LOCAL_SUFFIX.test(name.slice(dot + 1))) found.push({ alias, by: 'name', key: dot < 0 ? name : name.slice(0, dot) })
  }
  if (found.length === 0) return []
  const wanted = new Set(found.map((f) => f.key))
  const where = found.some((f) => f.by === 'address') ? whereOf(net) : {}
  // Each address and each name with the machines that have it; one held by two names neither.
  const at = new Map<string, Set<string>>()
  const named = new Map<string, Set<string>>()
  const add = (m: Map<string, Set<string>>, k: string, alias: string) => { if (!m.has(k)) m.set(k, new Set()); m.get(k)!.add(alias) }
  for (const [alias, h] of joined) {
    for (const s of where[h.endpoint as string]?.self ?? []) {
      const ip = ipOf(s)
      if (wanted.has(ip) && namesOneMachine(ip)) add(at, ip, alias)
    }
    for (const n of new Set([alias, typeof h.label === 'string' ? h.label : ''])) if (n && wanted.has(n.toLowerCase())) add(named, n.toLowerCase(), alias)
  }
  const out: Array<{ alias: string; joined: string }> = []
  for (const { alias, by, key } of found) {
    const seen = (by === 'address' ? at : named).get(key)
    if (seen?.size === 1) out.push({ alias, joined: [...seen][0] })
  }
  return out
}

/**
 * The hosts a person picks from (a session's host, Quick Start, the phone's launcher, a
 * transfer): the enabled rows, each machine once (a found twin of a joined machine left
 * out), and not the leading machine's own row: `config` is the config the rows came from, and every
 * caller gives it (it is required; tests/core/hosts/link-ratchet.test.ts). Every place that lists hosts for a choice
 * takes them from here; a new one that does not is caught by tests/core/hosts/joined-twins-pickers.test.ts.
 */
export function pickableHosts<T extends { enabled?: unknown }>(hosts: Record<string, T | undefined>, net: unknown, config: OwnRowConfig): Array<[string, T]> {
  const twins = new Set(joinedTwins(hosts as HostRows, net).map((t) => t.alias))
  // Not the leading machine's own row (hosts/own-host-row.ts): it is this machine, already offered as This Mac,
  // and a part that goes through the list to reach each host (usage, loads, plugin jobs) would count this machine twice.
  //
  const own = ownHostRowsOf(config)
  // Nor a task's own pod or a pod backend's controller (core/pods/rows.ts): no machine anyone picks.
  return Object.entries(hosts).filter((e): e is [string, T] => !!e[1] && e[1].enabled !== false && !twins.has(e[0]) && !own.includes(e[0]) && !isPodRow(e[1] as { pod?: unknown }))
}

/**
 * The found hosts still waiting for the person's yes (found-hosts.ts `foundHostWaits`), each
 * machine once: what a picker offers to add next to its live hosts, so that the new task
 * panel lists a found host even before it is connected. They are off, so
 * pickableHosts leaves them out and nothing dials them; the picker only offers Connect.
 */
export function foundPickableHosts<T extends { enabled?: unknown; discovered?: unknown; connect?: unknown }>(
  hosts: Record<string, T | undefined>, net: unknown,
): Array<[string, T]> {
  const twins = new Set(joinedTwins(hosts as HostRows, net).map((t) => t.alias))
  // Nor one Walnut learned it cannot set up over SSH (found-host-offer.ts).
  return Object.entries(hosts).filter((e): e is [string, T] => !!e[1] && foundHostWaits(e[1]) && !twins.has(e[0])
    && !notOfferedStands(e[1] as OfferRow))
}

/**
 * A found twin's alias read as its joined machine's, every other alias as it is: what was
 * recorded under the ~/.ssh/config row (a folder used there) belongs to the machine the
 * pickers list.
 */
export function joinedAliasOf(hosts: HostRows, net: unknown): <A extends string | null | undefined>(alias: A) => A | string {
  const to = new Map(joinedTwins(hosts, net).map((t) => [t.alias, t.joined]))
  return (alias) => (alias && to.get(alias)) || alias
}
