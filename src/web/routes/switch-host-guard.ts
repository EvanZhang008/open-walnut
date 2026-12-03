/**
 * The routes' half of what the switchable leader needs of the hosts:
 *
 * - while a leader switch runs from this home (core/leader/switch/switch-host-needs.ts), a write that would change, turn
 *   off or remove a host it needs answers 409 switch_needs_host until the switch ends;
 * - while config.yaml `standby.host` names a host, it holds the standby copy: turning it or its Walnut off and removing
 *   it answer 409 standby_host until the copy is stopped (core/leader/switch/standby-stop.ts: the takeover off, a read
 *   back that shows none will start, then the copies stop);
 * - this machine's own host row (the one `leader_switch.machines` names it by, host_key else id) is what the next main
 *   Walnut reaches this machine by after a switch: removing it or turning it off answers 409 own_host_row. Editing its
 *   hostname, user or port stays allowed (Settings folds the row into This Mac, web/.../leader/own-host-fold.ts).
 *
 * The paired Cloud companion's row (`__cloudbox__`, which getConfig adds and no page writes) is never one of them: its
 * link is not Remote Hosts' to change. With the experiment switchable_leader off nothing of the switch loads and nothing
 * is refused.
 */
import { WALNUT_HOME } from '../../constants.js'

export interface HostCutRefusal { code: 'switch_needs_host' | 'standby_host' | 'own_host_row'; error: string; field: string }

type Rows = Record<string, { hostname?: unknown; enabled?: unknown; label?: unknown } | null | undefined>

async function guardsNow(hosts?: Rows) {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
  const config = await getConfig()
  if (!experimentalEnabled(config.experimental, 'switchable_leader')) return null
  const [m, { withoutCloudBoxHost }] = await Promise.all([import('../../core/leader/switch/switch-host-needs.js'), import('../../core/hosts/cloud-box-host.js')])
  const now = await m.switchHostNeedsNow(WALNUT_HOME, hosts ?? (config.hosts ?? {}) as Rows, config.experimental)
  const standby = config.standby as { host?: unknown; dir?: unknown } | undefined
  const standbyHost = standby && typeof standby.host === 'string' && standby.dir ? standby.host : null
  return { m, now, standbyHost, withoutCloudBoxHost, switchSection: config.leader_switch }
}

function standbyRefusal(alias: string): HostCutRefusal {
  return { code: 'standby_host', error: `${alias} holds your standby copy: stop the standby copy first (${alias}'s Details, Stop...).`, field: `hosts.${alias}` }
}

function ownRowRefusal(alias: string, row?: Rows[string]): HostCutRefusal {
  return {
    code: 'own_host_row', field: `hosts.${alias}`,
    error: `${typeof row?.label === 'string' && row.label.trim() ? row.label.trim() : alias} is this machine's own row: the next main Walnut reaches this machine by it after a switch. It stays while leader_switch names this machine.`,
  }
}

/**
 * The key of this machine's own host row among `hosts` (core/leader/switch/own-host-row.ts, the one rule: its host_key's
 * row, else its id's), or null. Read from the config already in memory: no file read on a hosts write.
 */
async function ownHostRowKey(section: unknown, hosts: Rows): Promise<string | null> {
  const { ownHostRowsOf } = await import('../../core/leader/switch/own-host-row.js')
  // guardsNow already found the experiment on.
  return ownHostRowsOf({ leader_switch: section, hosts }, { withFlagOff: true })[0] ?? null
}

/** Removing the row `alias` (a machine of the host network, DELETE /machines/:host) when it is this machine's own row, with the experiment on. */
export async function ownHostRowRemovalRefusal(alias: string): Promise<HostCutRefusal | null> {
  const { getConfig } = await import('../../core/config-manager.js')
  const hosts = ((await getConfig()).hosts ?? {}) as Rows
  const g = await guardsNow(hosts)
  if (!g) return null
  return (await ownHostRowKey(g.switchSection, hosts)) === alias ? ownRowRefusal(alias, hosts[alias]) : null
}

/**
 * Turning off or removing host `alias` (its row, or the Walnut it runs there) while a running switch needs it or it
 * holds the copy; `standby: false` for an act only a running switch holds (its tunnel, revoking its door).
 */
export async function hostCutRefusal(alias: string, o: { standby?: boolean; then?: string } = {}): Promise<HostCutRefusal | null> {
  const g = await guardsNow()
  if (!g) return null
  const why = g.now ? g.m.switchNeedsRefusal(g.now, alias) : null
  if (why) return { code: 'switch_needs_host', error: o.then ? `${why} ${o.then}` : why, field: `hosts.${alias}` }
  return o.standby !== false && g.standbyHost === alias ? standbyRefusal(alias) : null
}

/** A change of the host network's relay while a running switch needs any host: it could cut a link the switch uses. */
export async function relayChangeRefusal(): Promise<HostCutRefusal | null> {
  const g = await guardsNow()
  if (!g?.now || Object.keys(g.now.needs).length === 0) return null
  const to = g.now.toHost ? ` to ${g.now.toHost}` : ''
  return { code: 'switch_needs_host', error: `The host network's relay waits for the switch${to} to end: a change could cut a link the switch needs.`, field: 'relay' }
}

/**
 * A `hosts` write that changes or drops a row a running switch needs, or drops or turns off the standby copy's host:
 * `current` the section as stored, `next` as the write would leave it. A row sent back as it is passes.
 */
export async function hostsWriteRefusal(current: Rows, next: Rows): Promise<HostCutRefusal | null> {
  const g = await guardsNow(current)
  if (!g) return null
  current = g.withoutCloudBoxHost(current) ?? {}
  next = g.withoutCloudBoxHost(next) ?? {}
  for (const alias of Object.keys(g.now?.needs ?? {})) {
    if (g.m.sameHostRow(current[alias], next[alias])) continue
    const why = g.now ? g.m.switchNeedsRefusal(g.now, alias) : null
    if (why) return { code: 'switch_needs_host', error: why, field: `hosts.${alias}` }
  }
  const own = await ownHostRowKey(g.switchSection, current)
  if (own && current[own] && (!next[own] || (next[own]?.enabled === false && current[own]?.enabled !== false))) return ownRowRefusal(own, current[own])
  const s = g.standbyHost
  if (s && current[s] && (!next[s] || (next[s]?.enabled === false && current[s]?.enabled !== false))) return standbyRefusal(s)
  return null
}
