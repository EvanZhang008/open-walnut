/**
 * The rows of the new leader's config that name this machine (the old leader of a switch). One machine may have
 * several (an SSH row and the host network's, a found twin), and the new leader's host-server manager acts only
 * through the one its daemon goes by (hosts/daemon-twins.ts daemonKeeperAlias): the others are "another name" there
 * (host-server/manager.ts). So every step of the switch reads them alike:
 *
 *   - the preflight refuses when the keeper, or a row that could become it (daemon-twins.ts usable), turns this
 *     machine's Walnut off (old-machine-service.ts); a row the person turned off as a host is never acted through;
 *   - the host service the handover leaves here carries the keeper's label (host-follow-steps.ts), as the manager
 *     sends it, and the ticket names the keeper, under which the promotion keeps that service (promote.ts);
 *   - at run time the manager finds that record under any alias of the daemon and keeps it under the keeper.
 *
 * A row names this machine when it is the one machine-facts.ts keeps for it (its network id's row under any name, else
 * the row under its host key), or its daemon's last hello gave this machine's id (same-daemon-record.ts).
 */
import { netRows } from '../../net/net-rows.js'
import { daemonKeeperAlias, rowLabel, usable, type NetSwitch, type TwinRows } from '../../hosts/daemon-twins.js'

/**
 * The old machine's row in `hosts`, as the new leader will hold it: the one for its network id (under any name) when
 * it is on a host network, else the one under its key; null: none (the promotion writes one, machine-facts.ts).
 */
export function oldMachineRow(hosts: Record<string, unknown>, key: string, endpoint?: string | null): { key: string; byEndpoint: boolean } | null {
  const id = endpoint?.toLowerCase()
  const byEndpoint = id ? netRows(hosts as Record<string, Record<string, unknown>>).find(([, h]) => h.endpoint.toLowerCase() === id)?.[0] : undefined
  if (byEndpoint) return { key: byEndpoint, byEndpoint: true }
  const own = Object.hasOwn(hosts, key) ? hosts[key] : undefined
  return own && typeof own === 'object' ? { key, byEndpoint: false } : null
}

export interface OldMachineRows {
  /** Every row that names this machine, sorted. */
  keys: string[]
  /** The one its daemon goes by, the row the new leader's manager acts through. */
  keeper: string
  /** The keeper first, then each other row that could become it (usable now): the rows the manager may act through. */
  candidates: string[]
}

/** The rows of `hosts` that name this machine (`byMachineId`: the aliases whose hello gave its id); null: none yet. */
export function oldMachineRowsOf(hosts: Record<string, unknown>, key: string, o: { endpoint?: string | null; byMachineId?: readonly string[]; net?: NetSwitch } = {}): OldMachineRows | null {
  const kept = oldMachineRow(hosts, key, o.endpoint)
  const isRow = (a: string) => Object.hasOwn(hosts, a) && !!hosts[a] && typeof hosts[a] === 'object'
  const keys = [...new Set([...(kept ? [kept.key] : []), ...(o.byMachineId ?? []).filter(isRow)])].sort()
  if (!keys.length) return null
  const rows = hosts as TwinRows
  const keeper = daemonKeeperAlias(keys, rows, o.net)
  return { keys, keeper, candidates: [keeper, ...keys.filter((k) => k !== keeper && usable(rows[k], o.net))] }
}

/** This machine's rows in this server's config now (the config a switch copies), with that config's host rows. */
export async function oldMachineRowsNow(hostKey: string): Promise<{ rows: OldMachineRows | null; hosts: Record<string, unknown>; config: import('../../types.js').Config }> {
  const [{ getConfig }, { ownNetEndpoint }, { readMachineId }, { aliasesOfMachine }] = await Promise.all([
    import('../../config-manager.js'), import('./old-machine-reach.js'), import('../../machine-id.js'), import('../../hosts/same-daemon-record.js'),
  ])
  const config = await getConfig()
  const hosts = (config.hosts ?? {}) as Record<string, unknown>
  const id = await readMachineId().catch(() => null)
  const byMachineId = id ? await aliasesOfMachine(config, id).catch(() => []) : []
  return { rows: oldMachineRowsOf(hosts, hostKey, { endpoint: await ownNetEndpoint(), byMachineId, net: (config.net ?? null) as NetSwitch }), hosts, config }
}

/** The row the new leader's manager will act through for this machine and the label it gives it (its key: none yet). */
export async function oldMachineKeeperNow(hostKey: string): Promise<{ rowKey: string; label: string }> {
  const { rows, hosts } = await oldMachineRowsNow(hostKey)
  const rowKey = rows?.keeper ?? hostKey
  return { rowKey, label: rowLabel(hosts as TwinRows, rowKey) }
}
