/**
 * The routes' half of what the switchable leader needs of the hosts:
 *
 * - while a leader switch runs from this home (core/leader/switch/switch-host-needs.ts), a write that would change, turn
 *   off or remove a host it needs answers 409 switch_needs_host until the switch ends;
 * - while config.yaml `standby.host` names a host, it holds the standby copy: turning it or its Walnut off and removing
 *   it answer 409 standby_host until the copy is stopped (core/leader/switch/standby-stop.ts: the takeover off, a read
 *   back that shows none will start, then the copies stop).
 *
 * The paired Cloud companion's row (`__cloudbox__`, which getConfig adds and no page writes) is never one of them: its
 * link is not Remote Hosts' to change. With the experiment switchable_leader off nothing of the switch loads and nothing
 * is refused.
 */
import { WALNUT_HOME } from '../../constants.js'

export interface HostCutRefusal { code: 'switch_needs_host' | 'standby_host'; error: string; field: string }

type Rows = Record<string, { hostname?: unknown; enabled?: unknown } | null | undefined>

async function guardsNow(hosts?: Rows) {
  const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../../core/config-manager.js'), import('../../core/experimental.js')])
  const config = await getConfig()
  if (!experimentalEnabled(config.experimental, 'switchable_leader')) return null
  const [m, { withoutCloudBoxHost }] = await Promise.all([import('../../core/leader/switch/switch-host-needs.js'), import('../../core/hosts/cloud-box-host.js')])
  const now = await m.switchHostNeedsNow(WALNUT_HOME, hosts ?? (config.hosts ?? {}) as Rows, config.experimental)
  const standby = config.standby as { host?: unknown; dir?: unknown } | undefined
  const standbyHost = standby && typeof standby.host === 'string' && standby.dir ? standby.host : null
  return { m, now, standbyHost, withoutCloudBoxHost }
}

function standbyRefusal(alias: string): HostCutRefusal {
  return { code: 'standby_host', error: `${alias} holds your standby copy: stop the standby copy first (${alias}'s Details, Stop...).`, field: `hosts.${alias}` }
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
  const s = g.standbyHost
  if (s && current[s] && (!next[s] || (next[s]?.enabled === false && current[s]?.enabled !== false))) return standbyRefusal(s)
  return null
}
